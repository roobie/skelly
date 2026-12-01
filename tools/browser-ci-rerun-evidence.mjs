import { aggregateJobName, runnerErrorPatterns, setupStepPatterns } from './browser-ci-runner-errors.mjs';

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
/** @typedef {{ rules: Rules, lookups: Lookups }} Context */
/**
 * @typedef {{
 *   runnerErrorPatterns: { pattern: string }[],
 *   setupStepPatterns: string[],
 *   aggregateJobName: string,
 * }} Rules
 */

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
 */
async function excusableByInfrastructure(job, { rules, lookups }) {
  if (job.conclusion === 'cancelled') {
    return true;
  }
  const failing = job.steps.filter((step) => step.conclusion === 'failure');
  const setup = rules.setupStepPatterns.map((pattern) => ({ pattern }));
  if (failing.length > 0 && failing.every((step) => matchesAny(step.name, setup))) {
    return true;
  }
  const annotations = await lookups.annotations(job.id);
  return annotations.some((text) => matchesAny(text, rules.runnerErrorPatterns));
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
 * Every unsuccessful job but the aggregate must be an infrastructure failure that the incident
 * covers in time, so a real test failure beside an incident is not excused.
 * @param {string} cited
 * @param {Job[]} jobs
 * @param {Context} context
 * @returns {Promise<string | null>}
 */
async function incidentProblem(cited, jobs, context) {
  const { rules, lookups } = context;
  const id = incidentEvidence.exec(cited)?.[1];
  const incident = id ? await lookups.incident(id) : null;
  if (!incident) {
    return `incident not found: ${cited}`;
  }
  if (!affectsActions(incident)) {
    return `incident ${id} does not affect Actions`;
  }
  const start = Date.parse(incident.started_at ?? incident.created_at);
  const end = incident.resolved_at ? Date.parse(incident.resolved_at) : Number.POSITIVE_INFINITY;
  const causes = jobs.filter((job) => job.name !== rules.aggregateJobName);
  if (causes.length === 0) {
    return `no failed job besides the aggregate for incident ${id} to excuse`;
  }
  const problems = await Promise.all(
    causes.map(async (job) => {
      if (!(await excusableByInfrastructure(job, context))) {
        return `job ${job.id} failed in a step of ours: an incident cannot excuse it`;
      }
      const overlaps =
        job.startedAt && job.completedAt && Date.parse(job.startedAt) <= end && Date.parse(job.completedAt) >= start;
      return overlaps ? null : `job ${job.id} ran outside incident ${id}'s time window`;
    }),
  );
  return problems.find((problem) => problem !== null) ?? null;
}

/**
 * @param {{ jobId: number, quote: string }} cited
 * @param {Job[]} jobs
 * @param {Context} context
 * @returns {Promise<string | null>}
 */
async function jobProblem({ jobId, quote }, jobs, { rules, lookups }) {
  if (!jobs.some((job) => job.id === jobId)) {
    return `job ${jobId} is not an unsuccessful job of an earlier run at this tree`;
  }
  const annotations = await lookups.annotations(jobId);
  if (!annotations.some((text) => text.includes(quote))) {
    return `job ${jobId} has no failure annotation containing the quoted text`;
  }
  if (!matchesAny(quote, rules.runnerErrorPatterns)) {
    return `quoted text for job ${jobId} matches no runner or service error pattern`;
  }
  return null;
}

/**
 * Gate on the head commit's tree: a completed unsuccessful run of an earlier commit with the same
 * tree (an amend, a revert, an empty commit, a reopen) is a retry of unchanged code, so the head
 * must carry verified `Rerun-Evidence`. A commit that changes the tree matches no earlier run.
 * @param {{
 *   head: { message: string, tree: string },
 *   currentRunId: number,
 *   lookups: Lookups,
 *   rules?: Rules,
 * }} observed
 * @returns {Promise<{ applies: boolean }>}
 */
export async function checkRerunEvidence({
  head,
  currentRunId,
  lookups,
  rules = { runnerErrorPatterns, setupStepPatterns, aggregateJobName },
}) {
  const context = { rules, lookups };
  const runs = (await lookups.completedRuns()).filter(
    (run) => run.id !== currentRunId && run.treeId === head.tree && unsuccessful.has(run.conclusion ?? ''),
  );
  if (runs.length === 0) {
    return { applies: false };
  }
  const trailers = parseRerunEvidence(head.message);
  if (trailers.length === 0) {
    throw new Error(
      `Unsuccessful CI at an earlier commit with this tree (${runs.map((run) => run.url).join(', ')}) ` +
        'and no Rerun-Evidence in the final trailer block. Add one of:\n' +
        `  ${rerunEvidenceSyntax.incident}\n  ${rerunEvidenceSyntax.job}`,
    );
  }
  const jobs = (await Promise.all(runs.map((run) => lookups.jobs(run.id)))).flat();
  const failedJobs = jobs.filter((job) => unsuccessful.has(job.conclusion ?? ''));
  const checked = await Promise.all(
    trailers.map(async (trailer) => {
      const jobMatch = jobEvidence.exec(trailer);
      let problem;
      if (jobMatch) {
        problem = await jobProblem({ jobId: Number(jobMatch[1]), quote: jobMatch[2] ?? '' }, failedJobs, context);
      } else if (incidentEvidence.test(trailer)) {
        problem = await incidentProblem(trailer, failedJobs, context);
      } else {
        problem = `unrecognised evidence (expected "${rerunEvidenceSyntax.incident}" or "${rerunEvidenceSyntax.job}")`;
      }
      return problem ? `Rerun-Evidence: ${trailer}: ${problem}` : null;
    }),
  );
  const problems = checked.filter((problem) => problem !== null);
  if (problems.length > 0) {
    throw new Error(`Invalid Rerun-Evidence:\n${problems.join('\n')}`);
  }
  return { applies: true };
}
