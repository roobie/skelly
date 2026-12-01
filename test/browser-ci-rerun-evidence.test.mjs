import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkRerunEvidence, parseRerunEvidence } from '../tools/browser-ci-rerun-evidence.mjs';

const missingEvidence = /no Rerun-Evidence in the final trailer block[\s\S]*incident[\s\S]*job/;
const outsideWindow = /outside incident \w+'s time window/;
const notActions = /does not affect Actions/;
const ownStep = /failed in a step of ours/;
const notAnnotated = /no failure annotation containing the quoted text/;
const noPattern = /matches no runner or service error pattern/;
const notFailed = /not an unsuccessful job/;

const rules = {
  runnerErrorPatterns: [{ pattern: 'fixture-runner-fault' }],
  setupStepPatterns: ['^Fixture setup$'],
  aggregateJobName: 'fixture-aggregate',
};
const fault = 'fixture-runner-fault: the runner went away';
const tree = 'tree-a';
const runAtOtherSha = { id: 7, url: 'https://example.org/runs/7', conclusion: 'failure', treeId: tree };

/** @param {number} id @param {string} stepName @param {string} stepConclusion */
const job = (id, stepName, stepConclusion = 'failure') => ({
  id,
  name: `job ${id}`,
  conclusion: stepConclusion === 'success' ? 'success' : 'failure',
  startedAt: '2026-12-01T10:10:00Z',
  completedAt: '2026-12-01T10:20:00Z',
  steps: [{ name: stepName, conclusion: stepConclusion }],
});
const setupJob = job(12, 'Fixture setup');
const testJob = job(13, 'Fixture test');
const passedJob = job(11, 'Fixture setup', 'success');

/** @param {Record<string, unknown>} fields the status API's snake_case fields */
const incident = (fields = {}) => ({
  components: [{ name: 'Actions' }],
  // biome-ignore lint/style/useNamingConvention: the status API's field.
  created_at: '2026-12-01T10:15:00Z',
  // biome-ignore lint/style/useNamingConvention: the status API's field.
  resolved_at: '2026-12-01T11:00:00Z',
  ...fields,
});

/**
 * @param {{
 *   message?: string,
 *   runs?: unknown[],
 *   jobs?: unknown[],
 *   incidents?: Record<string, unknown>,
 *   annotations?: Record<number, string[]>,
 * }} [scenario]
 */
function check({
  message = 'Retry',
  runs = [runAtOtherSha],
  jobs = [setupJob, passedJob],
  incidents = {},
  annotations = {},
} = {}) {
  return checkRerunEvidence({
    head: { message, tree },
    currentRunId: 99,
    rules,
    lookups: {
      completedRuns: async () => /** @type {never} */ (runs),
      jobs: async () => /** @type {never} */ (jobs),
      incident: async (id) => /** @type {never} */ (incidents[id] ?? null),
      annotations: async (jobId) => annotations[jobId] ?? [],
    },
  });
}
const withEvidence = (/** @type {string} */ evidence) => `Retry\n\nRerun-Evidence: ${evidence}`;

describe('rerun evidence for a head whose tree already failed CI', () => {
  it('fails without a trailer when an earlier run at another SHA failed on the same tree', async () => {
    await assert.rejects(check(), missingEvidence);
  });

  it('ignores a new tree, a green run, and the current run', async () => {
    const results = await Promise.all([
      check({ runs: [{ ...runAtOtherSha, treeId: 'tree-b' }] }),
      check({ runs: [{ ...runAtOtherSha, conclusion: 'success' }] }),
      check({ runs: [{ ...runAtOtherSha, id: 99 }] }),
    ]);
    assert.deepEqual(
      results.map(({ applies }) => applies),
      [false, false, false],
    );
  });

  it('counts Rerun-Evidence only in the final trailer block', () => {
    assert.deepEqual(parseRerunEvidence('Rerun-Evidence: incident abc\n\nBody text\n\nCo-Authored-By: A <a@b>'), []);
    assert.deepEqual(parseRerunEvidence('Subject\n\nBody\n\nRerun-Evidence: incident abc\nCo-Authored-By: A <a@b>'), [
      'incident abc',
    ]);
  });

  it('accepts an Actions incident, by URL or id, covering a job that failed in a setup step', async () => {
    const incidents = { abc123: incident() };
    const results = await Promise.all(
      ['abc123', 'https://www.githubstatus.com/incidents/abc123'].map((ref) =>
        check({ message: withEvidence(`incident ${ref}`), incidents }),
      ),
    );
    assert.deepEqual(
      results.map(({ applies }) => applies),
      [true, true],
    );
  });

  it('rejects an incident outside the failed job window or not on Actions', async () => {
    // biome-ignore lint/style/useNamingConvention: the status API's fields.
    const early = incident({ created_at: '2026-12-01T08:00:00Z', resolved_at: '2026-12-01T09:00:00Z' });
    const pages = incident({ components: [{ name: 'Pages' }] });
    await assert.rejects(check({ message: withEvidence('incident early'), incidents: { early } }), outsideWindow);
    await assert.rejects(check({ message: withEvidence('incident pages'), incidents: { pages } }), notActions);
  });

  it('rejects an incident for a job that failed in a test step of ours', async () => {
    const incidents = { abc123: incident() };
    await assert.rejects(
      check({ message: withEvidence('incident abc123'), incidents, jobs: [setupJob, testJob] }),
      ownStep,
    );
  });

  it('accepts a quote from a failure annotation of an unsuccessful job', async () => {
    const annotations = { 13: [fault] };
    const message = withEvidence(`job 13 "${fault}"`);
    assert.equal((await check({ message, jobs: [testJob], annotations })).applies, true);
  });

  it('rejects a quote absent from the annotations, matching no pattern, or from a passed job', async () => {
    const annotations = { 13: [fault, 'expected 3 to equal 4'], 11: [fault] };
    const jobs = [testJob, passedJob];
    await assert.rejects(check({ message: withEvidence('job 13 "never printed"'), jobs, annotations }), notAnnotated);
    await assert.rejects(
      check({ message: withEvidence('job 13 "expected 3 to equal 4"'), jobs, annotations }),
      noPattern,
    );
    await assert.rejects(check({ message: withEvidence(`job 11 "${fault}"`), jobs, annotations }), notFailed);
  });
});
