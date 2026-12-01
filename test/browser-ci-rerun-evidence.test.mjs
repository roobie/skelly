import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkRerunEvidence } from '../tools/browser-ci-rerun-evidence.mjs';

const failedRun = {
  id: 7,
  url: 'https://example.org/runs/7',
  jobs: [
    { id: 11, conclusion: 'success', startedAt: '2026-12-01T10:00:00Z', completedAt: '2026-12-01T10:05:00Z' },
    { id: 12, conclusion: 'failure', startedAt: '2026-12-01T10:10:00Z', completedAt: '2026-12-01T10:20:00Z' },
  ],
};
const missingEvidence = /no Rerun-Evidence[\s\S]*Rerun-Evidence: incident[\s\S]*Rerun-Evidence: job/;
const outsideWindow = /outside the failed jobs' time window/;
const notActions = /does not affect Actions/;
const notInLog = /log does not contain the quoted line/;
const noPattern = /matches no runner or service error pattern/;
const passedJob = /not an unsuccessful job/;
const runnerLoss = 'The hosted runner lost communication with the server.';
/** @param {Record<string, unknown>} [overrides] the status API's snake_case fields */
const incident = (overrides = {}) => ({
  ...JSON.parse('{"created_at":"2026-12-01T10:15:00Z","resolved_at":"2026-12-01T11:00:00Z"}'),
  components: [{ name: 'Actions' }],
  ...overrides,
});

/** @param {{ message?: string, failedRuns?: unknown[], incidents?: Record<string, unknown>, log?: string }} [scenario] */
function check({ message = 'Retry', failedRuns = [failedRun], incidents = {}, log = `x\n${runnerLoss}\n` } = {}) {
  return checkRerunEvidence({
    head: { message, tree: 'tree-a' },
    parent: { sha: 'parent', tree: 'tree-a' },
    lookups: {
      failedRuns: async () => /** @type {never} */ (failedRuns),
      incident: async (id) => /** @type {never} */ (incidents[id] ?? null),
      jobLog: async () => log,
    },
  });
}

describe('rerun evidence for an empty commit after failed CI', () => {
  it('fails an empty commit without a trailer and names what is missing', async () => {
    await assert.rejects(check(), missingEvidence);
  });

  it('leaves a commit that changes the tree, or follows green CI, unchecked', async () => {
    const lookups = { failedRuns: async () => [failedRun], incident: async () => null, jobLog: async () => '' };
    const changed = await checkRerunEvidence({
      head: { message: 'Fix', tree: 'tree-b' },
      parent: { sha: 'parent', tree: 'tree-a' },
      lookups,
    });
    assert.equal(changed.applies, false);
    assert.equal((await check({ failedRuns: [] })).applies, false);
  });

  it('accepts an Actions incident, by URL or id, that overlaps the failed job', async () => {
    const incidents = { abc123: incident() };
    const cited = ['abc123', 'https://www.githubstatus.com/incidents/abc123'];
    const results = await Promise.all(
      cited.map((ref) => check({ message: `Retry\n\nRerun-Evidence: incident ${ref}`, incidents })),
    );
    assert.deepEqual(
      results.map(({ applies }) => applies),
      [true, true],
    );
  });

  it('rejects an incident outside the failed job window or not on Actions', async () => {
    const early = incident(JSON.parse('{"created_at":"2026-12-01T08:00:00Z","resolved_at":"2026-12-01T09:00:00Z"}'));
    const pages = incident({ components: [{ name: 'Pages' }] });
    await assert.rejects(check({ message: 'Rerun-Evidence: incident early', incidents: { early } }), outsideWindow);
    await assert.rejects(check({ message: 'Rerun-Evidence: incident pages', incidents: { pages } }), notActions);
  });

  it('accepts a quoted runner-error line found in the log of a failed job', async () => {
    const message = `Retry\n\nRerun-Evidence: job 12 "${runnerLoss}"`;
    assert.equal((await check({ message })).applies, true);
  });

  it('rejects a quote missing from the log, matching no pattern, or from a job that passed', async () => {
    const unquoted = 'Rerun-Evidence: job 12 "The runner has received a shutdown signal."';
    await assert.rejects(check({ message: unquoted }), notInLog);
    const testFailure = 'Rerun-Evidence: job 12 "expected 3 to equal 4"';
    await assert.rejects(check({ message: testFailure, log: 'expected 3 to equal 4' }), noPattern);
    const onPassedJob = `Rerun-Evidence: job 11 "${runnerLoss}"`;
    await assert.rejects(check({ message: onPassedJob }), passedJob);
  });
});
