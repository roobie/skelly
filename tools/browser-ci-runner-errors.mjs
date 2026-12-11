/**
 * Failure-annotation text that names GitHub's runner or service. Case-insensitive; add a line
 * to widen what a job `Rerun-Evidence` may quote. Generic errno or HTTP 5xx text stays out: our
 * own servers and tests print it too, and a test reporter can annotate with a step's own output.
 * @type {{ kind: string, pattern: string }[]}
 */
export const runnerErrorPatterns = [
  { kind: 'runner lost or shut down', pattern: 'runner has received a shutdown signal' },
  { kind: 'runner lost or shut down', pattern: 'runner .{0,80}(is|was) (lost|unavailable|shut ?down)' },
  { kind: 'lost communication with the server', pattern: 'lost communication with the server' },
  { kind: 'job cancelled by GitHub', pattern: '(canceled|cancelled) by github' },
  { kind: 'job cancelled by GitHub', pattern: 'github actions has encountered an internal error' },
  { kind: 'download failure', pattern: 'failed to download (action|archive)' },
  { kind: 'download failure', pattern: 'unable to (resolve|download) action' },
];

/**
 * Step names that run only GitHub's or a third party's code, or a pure download, so a failure
 * there is the infrastructure's. A step that runs our code, such as the root setup, is not here.
 * @type {string[]}
 */
export const setupStepPatterns = [
  '^Set up job$',
  '^Initialize containers$',
  '^Run actions/',
  '^Cache ',
  '^Install (Playwright|expression probe|feasibility agreement) ',
  '^Post ',
  '^Stop containers$',
  '^Complete job$',
];

/**
 * Annotations of a cancelled job that we or the queue caused: a newer push superseding the run,
 * or a person cancelling it. Such a run is no failure to retry.
 * @type {{ pattern: string }[]}
 */
export const ignoredCancellationPatterns = [
  { pattern: 'canceling since a higher priority waiting request' },
  { pattern: 'the run was canceled by @' },
];

/**
 * Annotations of a job that ran out of time: a flake, however the runner was.
 * @type {{ pattern: string }[]}
 */
export const timeoutPatterns = [{ pattern: 'exceeded the maximum execution time' }];

/** The aggregate job fails because other jobs did, so it never counts as a cause. */
export const aggregateJobName = 'check';
