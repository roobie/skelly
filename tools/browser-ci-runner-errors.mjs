/**
 * Failure-annotation text that names GitHub's runner or service, or a failed download in a
 * setup step. Case-insensitive; add a line to widen what a job `Rerun-Evidence` may quote.
 * Generic errno or HTTP 5xx text stays out: our own servers and tests print it too.
 * @type {{ kind: string, pattern: string }[]}
 */
export const runnerErrorPatterns = [
  { kind: 'runner lost or shut down', pattern: 'runner has received a shutdown signal' },
  { kind: 'runner lost or shut down', pattern: 'runner .{0,80}(is|was) (lost|unavailable|shut ?down)' },
  { kind: 'lost communication with the server', pattern: 'lost communication with the server' },
  { kind: 'job cancelled by GitHub', pattern: '(canceled|cancelled) by github' },
  { kind: 'job cancelled by GitHub', pattern: 'github actions has encountered an internal error' },
  { kind: 'download failure', pattern: 'failed to download (action|archive|browser|package)' },
  { kind: 'download failure', pattern: 'unable to (resolve|download) action' },
];

/**
 * Step names of a job that run no code of ours: a failure there is the infrastructure's.
 * @type {string[]}
 */
export const setupStepPatterns = ['^Set up job$', '^Run actions/', '^Cache ', '^Install ', '^Post '];

/** The aggregate job fails because other jobs did, so it never counts as a cause. */
export const aggregateJobName = 'check';
