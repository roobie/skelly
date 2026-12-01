/**
 * Log lines that show GitHub's runner or services failing, not our code. Each entry is a
 * case-insensitive pattern; add a line here to widen what a job-log `Rerun-Evidence` may cite.
 * @type {{ kind: string, pattern: string }[]}
 */
export const runnerErrorPatterns = [
  { kind: 'runner lost or shut down', pattern: 'runner has received a shutdown signal' },
  { kind: 'runner lost or shut down', pattern: 'runner .{0,80}(is|was) (lost|unavailable|shut ?down)' },
  { kind: 'lost communication with the server', pattern: 'lost communication with the server' },
  { kind: 'job cancelled by GitHub', pattern: '(canceled|cancelled) by github' },
  { kind: 'job cancelled by GitHub', pattern: 'github actions has encountered an internal error' },
  { kind: 'fetch failure', pattern: 'failed to download (action|archive)' },
  { kind: 'fetch failure', pattern: 'unable to (resolve|download) action' },
  { kind: 'fetch failure', pattern: '(getaddrinfo|eai_again|econnreset|etimedout|enotfound)' },
  { kind: 'fetch failure', pattern: '(download|fetch)\\w* .{0,120}(http|status( code)?|error:?) 5\\d\\d' },
  { kind: 'fetch failure', pattern: 'http(error)?:? 5\\d\\d' },
];
