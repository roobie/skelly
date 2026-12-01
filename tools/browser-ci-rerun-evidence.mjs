import { runnerErrorPatterns } from './browser-ci-runner-errors.mjs';

/** @typedef {{ id: number, conclusion: string | null, startedAt: string | null, completedAt: string | null }} FailedJob */
/** @typedef {{ id: number, url: string, jobs: FailedJob[] }} FailedRun */
/** @typedef {{ components?: { name: string }[], incident_updates?: { affected_components?: { name: string }[] | null }[], created_at: string, resolved_at: string | null }} Incident */
/** @typedef {{ start: number, end: number }} Window */
/**
 * @typedef {{
 *   failedRuns: (sha: string) => Promise<FailedRun[]>,
 *   incident: (id: string) => Promise<Incident | null>,
 *   jobLog: (jobId: number) => Promise<string>,
 * }} Lookups
 */

/** A trailer line in a commit message; see `rerunEvidenceSyntax`. */
const trailerLine = /^Rerun-Evidence:[ \t]*(.*?)[ \t]*$/gm;
const incidentEvidence = /^incident[ \t]+(?:https:\/\/www\.githubstatus\.com\/incidents\/)?([a-z0-9]+)\/?$/i;
const jobEvidence = /^job[ \t]+(\d+)[ \t]+"(.+)"$/;

export const rerunEvidenceSyntax = {
  incident: 'Rerun-Evidence: incident <githubstatus.com incident URL or id>',
  job: 'Rerun-Evidence: job <job id of a failed job at the parent SHA> "<quoted log line>"',
};

/** @param {string} message */
export function parseRerunEvidence(message) {
  return [...message.matchAll(trailerLine)].map((match) => match[1] ?? '');
}

/**
 * @param {FailedRun[]} runs
 * @returns {Map<number, FailedJob>}
 */
function unsuccessfulJobs(runs) {
  const jobs = new Map();
  for (const run of runs) {
    for (const job of run.jobs) {
      if (job.conclusion !== 'success' && job.conclusion !== 'skipped') {
        jobs.set(job.id, job);
      }
    }
  }
  return jobs;
}

/**
 * @param {Iterable<FailedJob>} jobs
 * @returns {Window | null}
 */
function jobWindow(jobs) {
  const starts = [];
  const ends = [];
  for (const { startedAt, completedAt } of jobs) {
    if (startedAt && completedAt) {
      starts.push(Date.parse(startedAt));
      ends.push(Date.parse(completedAt));
    }
  }
  return starts.length > 0 ? { start: Math.min(...starts), end: Math.max(...ends) } : null;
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
 * @param {Window} window
 * @param {Lookups} lookups
 * @returns {Promise<string | null>} the problem, or null when the incident is valid evidence
 */
async function incidentProblem(cited, window, lookups) {
  const id = incidentEvidence.exec(cited)?.[1];
  const incident = id ? await lookups.incident(id) : null;
  if (!incident) {
    return `incident not found: ${cited}`;
  }
  if (!affectsActions(incident)) {
    return `incident ${id} does not affect Actions`;
  }
  const start = Date.parse(incident.created_at);
  const end = incident.resolved_at ? Date.parse(incident.resolved_at) : Number.POSITIVE_INFINITY;
  if (start > window.end || end < window.start) {
    return `incident ${id} is outside the failed jobs' time window`;
  }
  return null;
}

/**
 * @param {number} jobId
 * @param {string} quote
 * @param {Map<number, FailedJob>} failedJobs
 * @param {Lookups} lookups
 * @returns {Promise<string | null>}
 */
async function jobProblem(jobId, quote, failedJobs, lookups) {
  if (!failedJobs.has(jobId)) {
    return `job ${jobId} is not an unsuccessful job of the parent SHA's run`;
  }
  if (!(await lookups.jobLog(jobId)).includes(quote)) {
    return `job ${jobId} log does not contain the quoted line`;
  }
  if (!runnerErrorPatterns.some(({ pattern }) => new RegExp(pattern, 'i').test(quote))) {
    return `quoted line for job ${jobId} matches no runner or service error pattern`;
  }
  return null;
}

/**
 * Gate for an empty head commit placed on a parent whose CI failed: a same-SHA rerun never
 * counts, so a new commit that changes nothing must carry verified `Rerun-Evidence`.
 * @param {{
 *   head: { message: string, tree: string },
 *   parent: { sha: string, tree: string },
 *   lookups: Lookups,
 * }} commits
 * @returns {Promise<{ applies: boolean }>}
 */
export async function checkRerunEvidence({ head, parent, lookups }) {
  if (head.tree !== parent.tree) {
    return { applies: false };
  }
  const failedRuns = await lookups.failedRuns(parent.sha);
  if (failedRuns.length === 0) {
    return { applies: false };
  }
  const trailers = parseRerunEvidence(head.message);
  if (trailers.length === 0) {
    throw new Error(
      `Empty commit after unsuccessful CI at ${parent.sha} has no Rerun-Evidence. Add one of:\n` +
        `  ${rerunEvidenceSyntax.incident}\n  ${rerunEvidenceSyntax.job}`,
    );
  }
  const failedJobs = unsuccessfulJobs(failedRuns);
  const window = jobWindow(failedJobs.values());
  const checked = await Promise.all(
    trailers.map(async (trailer) => {
      const jobMatch = jobEvidence.exec(trailer);
      let problem;
      if (jobMatch) {
        problem = await jobProblem(Number(jobMatch[1]), jobMatch[2] ?? '', failedJobs, lookups);
      } else if (incidentEvidence.test(trailer)) {
        problem = window
          ? await incidentProblem(trailer, window, lookups)
          : 'the failed jobs have no start and end times to compare with an incident';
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
