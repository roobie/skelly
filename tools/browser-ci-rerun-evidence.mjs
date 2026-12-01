import {
  aggregateJobName,
  ignoredCancellationPatterns,
  runnerErrorPatterns,
  setupStepPatterns,
  timeoutPatterns,
} from './browser-ci-runner-errors.mjs';

/** @typedef {{ name: string, conclusion: string | null }} Step */
/** @typedef {{ id: number, name: string, conclusion: string | null, startedAt: string | null, completedAt: string | null, steps: Step[] }} Job */
/** @typedef {{ id: number, url: string, conclusion: string | null, treeId: string }} Run */
/** @typedef {{ components?: { name: string }[], incident_updates?: { affected_components?: { name: string }[] | null }[], started_at?: string | null, created_at: string, resolved_at: string | null }} Incident */
/**
 * @typedef {{
 *   completedRuns: () => Promise<Run[]>,
 *   jobs: (runId: number) => Promise<Job[]>,
 *   incident: (id: string) => Promise<Incident | null>,
 *   annotations: (jobId: number) => Promise<string[]>,
 * }} Lookups
 */
/** @typedef {Omit<Lookups, 'annotations'> & { annotations: (jobId: number) => Promise<{ path: string, message: string }[]> }} ObservedLookups */
/** @typedef {{ rules: Rules, lookups: Lookups }} Context */
/** @typedef {Set<number>} Covered */
/**
 * @typedef {{
 *   runnerErrorPatterns: { pattern: string }[],
 *   setupStepPatterns: string[],
 *   ignoredCancellationPatterns: { pattern: string }[],
 *   timeoutPatterns: { pattern: string }[],
 *   aggregateJobName: string,
 * }} Rules
 */

/** Annotations the runner itself writes carry this path; test output points at a source file. */
const runnerAnnotationPath = '.github';
const unsuccessful = new Set(['failure', 'cancelled', 'timed_out']);
const trailerLine = /^Rerun-Evidence:[ \t]*(.*?)[ \t]*$/;
const paragraphBreak = /\n[ \t]*\n/;
const continuation = /^[ \t]/;
const anyTrailer = /^[A-Za-z][A-Za-z-]*:[ \t]/;
const incidentEvidence = /^incident[ \t]+(?:https:\/\/www\.githubstatus\.com\/incidents\/)?([a-z0-9]+)\/?$/i;
const jobEvidence = /^job[ \t]+(\d+)[ \t]+"(.+)"$/;

export const rerunEvidenceSyntax = {
  incident: 'Rerun-Evidence: incident <githubstatus.com incident URL or id>',
  job: 'Rerun-Evidence: job <job id of an unsuccessful job> "<quoted failure annotation text>"',
};

/**
 * Only the message's final paragraph counts, and only when it is all trailers.
 * @param {string} message
 * @returns {string[]}
 */
export function parseRerunEvidence(message) {
  const paragraphs = message.trim().split(paragraphBreak);
  const lines = paragraphs.length > 1 ? (paragraphs.at(-1) ?? '').split('\n') : [];
  if (!lines.every((line) => anyTrailer.test(line) || continuation.test(line))) {
    return [];
  }
  return lines.flatMap((line) => trailerLine.exec(line)?.[1] ?? []);
}

/**
 * @param {string} text
 * @param {{ pattern: string }[]} patterns
 */
const matchesAny = (text, patterns) => patterns.some(({ pattern }) => new RegExp(pattern, 'i').test(text));

/**
 * @param {Job} job
 * @param {Context} context
 * @returns {Promise<boolean>} whether the job still counts as a failure of ours to retry
 */
async function countsAsFailure(job, { rules, lookups }) {
  if (job.name === rules.aggregateJobName || !unsuccessful.has(job.conclusion ?? '')) {
    return false;
  }
  if (job.conclusion !== 'cancelled' || job.steps.some((step) => step.conclusion === 'failure')) {
    return true;
  }
  const annotations = await lookups.annotations(job.id);
  return !annotations.some((text) => matchesAny(text, rules.ignoredCancellationPatterns));
}

/**
 * @param {Job} job
 * @param {Context} context
 * @returns {Promise<boolean>} whether GitHub, not our own step, caused the job's failure
 */
async function causedByInfrastructure(job, { rules, lookups }) {
  const annotations = await lookups.annotations(job.id);
  if (annotations.some((text) => matchesAny(text, rules.runnerErrorPatterns))) {
    return true;
  }
  const failing = job.steps.filter((step) => step.conclusion === 'failure');
  if (job.conclusion === 'cancelled' && failing.length === 0) {
    return !annotations.some((text) => matchesAny(text, rules.timeoutPatterns));
  }
  const setup = rules.setupStepPatterns.map((pattern) => ({ pattern }));
  return failing.length > 0 && failing.every((step) => matchesAny(step.name, setup));
}

/**
 * @param {Incident} incident
 * @returns {boolean}
 */
function affectsActions(incident) {
  const components = [
    ...(incident.components ?? []),
    ...(incident.incident_updates ?? []).flatMap((update) => update.affected_components ?? []),
  ];
  return components.some(({ name }) => name === 'Actions');
}

/**
 * @param {string} cited
 * @param {Job[]} jobs
 * @param {Context} context
 * @returns {Promise<{ problem: string | null, covered: Covered }>} the jobs this incident excuses
 */
async function incidentCoverage(cited, jobs, context) {
  const id = incidentEvidence.exec(cited)?.[1];
  const incident = id ? await context.lookups.incident(id) : null;
  if (!incident) {
    return { problem: `incident not found: ${cited}`, covered: new Set() };
  }
  if (!affectsActions(incident)) {
    return { problem: `incident ${id} does not affect Actions`, covered: new Set() };
  }
  const start = Date.parse(incident.started_at ?? incident.created_at);
  const end = incident.resolved_at ? Date.parse(incident.resolved_at) : Number.POSITIVE_INFINITY;
  const overlapping = jobs.filter(
    (job) =>
      job.startedAt && job.completedAt && Date.parse(job.startedAt) <= end && Date.parse(job.completedAt) >= start,
  );
  const excused = await Promise.all(overlapping.map((job) => causedByInfrastructure(job, context)));
  const covered = new Set(overlapping.filter((_, index) => excused[index]).map((job) => job.id));
  return { problem: covered.size === 0 ? `incident ${id} excuses no failed job` : null, covered };
}

/**
 * @param {{ jobId: number, quote: string }} cited
 * @param {Job[]} jobs
 * @param {Context} context
 * @returns {Promise<{ problem: string | null, covered: Covered }>}
 */
async function jobCoverage({ jobId, quote }, jobs, { rules, lookups }) {
  const none = new Set();
  if (!jobs.some((job) => job.id === jobId)) {
    return { problem: `job ${jobId} is not a failed job of an earlier run at this tree`, covered: none };
  }
  const annotations = await lookups.annotations(jobId);
  if (!annotations.some((text) => text.includes(quote))) {
    return { problem: `job ${jobId} has no failure annotation containing the quoted text`, covered: none };
  }
  if (!matchesAny(quote, rules.runnerErrorPatterns)) {
    return { problem: `quoted text for job ${jobId} matches no runner or service error pattern`, covered: none };
  }
  return { problem: null, covered: new Set([jobId]) };
}

/**
 * Gate on the head commit's tree: an earlier unsuccessful deadvox run with the same tree (an
 * amend, a revert, an empty commit, a reopen) is a retry of unchanged code, so the head must carry
 * `Rerun-Evidence` that together covers every failed job of those runs.
 * @param {{
 *   head: { message: string, tree: string },
 *   currentRunId: number,
 *   lookups: ObservedLookups,
 *   rules?: Rules,
 * }} observed
 * @returns {Promise<{ applies: boolean }>}
 */
export async function checkRerunEvidence({
  head,
  currentRunId,
  lookups: uncached,
  rules = { runnerErrorPatterns, setupStepPatterns, ignoredCancellationPatterns, timeoutPatterns, aggregateJobName },
}) {
  const annotationLookups = new Map();
  const lookups = {
    ...uncached,
    annotations: (/** @type {number} */ jobId) => {
      if (!annotationLookups.has(jobId)) {
        annotationLookups.set(
          jobId,
          uncached
            .annotations(jobId)
            .then((found) => found.filter(({ path }) => path === runnerAnnotationPath).map(({ message }) => message)),
        );
      }
      return annotationLookups.get(jobId);
    },
  };
  const context = { rules, lookups };
  const runs = (await lookups.completedRuns()).filter(
    (run) => run.id !== currentRunId && run.treeId === head.tree && unsuccessful.has(run.conclusion ?? ''),
  );
  const runJobs = await Promise.all(runs.map((run) => lookups.jobs(run.id)));
  const counting = await Promise.all(
    runJobs.map(async (jobs) => {
      const counts = await Promise.all(jobs.map((job) => countsAsFailure(job, context)));
      return jobs.filter((_, index) => counts[index]);
    }),
  );
  const failedJobs = counting.flat();
  if (failedJobs.length === 0) {
    return { applies: false };
  }
  const trailers = parseRerunEvidence(head.message);
  if (trailers.length === 0) {
    const urls = runs.filter((_, index) => (counting[index]?.length ?? 0) > 0).map((run) => run.url);
    throw new Error(
      `Unsuccessful CI at an earlier commit with this tree (${urls.join(', ')}) ` +
        'and no Rerun-Evidence in the final trailer block. Add one of:\n' +
        `  ${rerunEvidenceSyntax.incident}\n  ${rerunEvidenceSyntax.job}`,
    );
  }
  const coverages = await Promise.all(
    trailers.map((trailer) => {
      const jobMatch = jobEvidence.exec(trailer);
      if (jobMatch) {
        return jobCoverage({ jobId: Number(jobMatch[1]), quote: jobMatch[2] ?? '' }, failedJobs, context);
      }
      if (incidentEvidence.test(trailer)) {
        return incidentCoverage(trailer, failedJobs, context);
      }
      const problem = `unrecognised evidence (expected "${rerunEvidenceSyntax.incident}" or "${rerunEvidenceSyntax.job}")`;
      return Promise.resolve({ problem, covered: new Set() });
    }),
  );
  const problems = coverages.flatMap(({ problem }, index) =>
    problem ? [`Rerun-Evidence: ${trailers[index]}: ${problem}`] : [],
  );
  const covered = new Set(coverages.flatMap(({ covered: jobIds }) => [...jobIds]));
  for (const job of failedJobs.filter(({ id }) => !covered.has(id))) {
    problems.push(`job ${job.id} (${job.name}) is not covered by any Rerun-Evidence`);
  }
  if (problems.length > 0) {
    throw new Error(`Invalid Rerun-Evidence:\n${problems.join('\n')}`);
  }
  return { applies: true };
}
