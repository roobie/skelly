import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { checkRerunEvidence, parseRerunEvidence } from '../tools/browser-ci-rerun-evidence.mjs';

const missingEvidence = /no Rerun-Evidence in the final trailer block[\s\S]*incident[\s\S]*job/;
const notActions = /does not affect Actions/;
const excusesNothing = /excuses no failed job/;
const notCovered = /job (\d+) \(job \1\) is not covered/;
const thirteenCovered = /job 13 \(job 13\) is not covered/;
const notAnnotated = /no failure annotation containing the quoted text/;
const noPattern = /matches no runner or service error pattern/;
const notFailed = /not a failed job/;

const rules = {
  runnerErrorPatterns: [{ pattern: 'fixture-runner-fault' }],
  setupStepPatterns: ['^Fixture setup$'],
  ignoredCancellationPatterns: [{ pattern: 'fixture-superseded' }],
  timeoutPatterns: [{ pattern: 'fixture-timeout' }],
  aggregateJobName: 'fixture-aggregate',
};
const fault = 'fixture-runner-fault: the runner went away';
const tree = 'tree-a';
const runAtOtherSha = { id: 7, url: 'https://example.org/runs/7', conclusion: 'failure', treeId: tree };

/**
 * @param {number} id
 * @param {{ step?: string, conclusion?: string, stepConclusion?: string, hour?: number }} [shape] the failing step, the
 *   job's conclusion and the hour (UTC, 2026-12-01) at which it ran
 */
function job(id, { step = 'Fixture test', conclusion = 'failure', stepConclusion = conclusion, hour = 10 } = {}) {
  const at = (/** @type {number} */ minute) => `2026-12-01T${hour}:${minute}:00Z`;
  return {
    id,
    name: `job ${id}`,
    conclusion,
    startedAt: at(10),
    completedAt: at(20),
    steps: [{ name: step, conclusion: stepConclusion }],
  };
}
const setupJob = job(12, { step: 'Fixture setup' });
const testJob = job(13);
const passedJob = job(11, { conclusion: 'success' });

/** @param {number} fromHour @param {number} toHour a window in 2026-12-01 UTC */
const incident = (fromHour, toHour, component = 'Actions') => ({
  components: [{ name: component }],
  // biome-ignore lint/style/useNamingConvention: the status API's field.
  created_at: `2026-12-01T${String(fromHour).padStart(2, '0')}:00:00Z`,
  // biome-ignore lint/style/useNamingConvention: the status API's field.
  resolved_at: `2026-12-01T${String(toHour).padStart(2, '0')}:00:00Z`,
});

/**
 * @param {{
 *   message?: string,
 *   runs?: unknown[],
 *   jobs?: unknown[],
 *   incidents?: Record<string, unknown>,
 *   annotations?: Record<number, string[]>,
 *   testAnnotations?: Record<number, string[]>,
 * }} [scenario]
 */
function check({
  message = 'Retry',
  runs = [runAtOtherSha],
  jobs = [setupJob, passedJob],
  incidents = {},
  annotations = {},
  testAnnotations = {},
} = {}) {
  return checkRerunEvidence({
    head: { message, tree },
    currentRunId: 99,
    rules,
    lookups: {
      completedRuns: async () => /** @type {never} */ (runs),
      jobs: async () => /** @type {never} */ (jobs),
      incident: async (id) => /** @type {never} */ (incidents[id] ?? null),
      annotations: async (jobId) => [
        ...(annotations[jobId] ?? []).map((text) => ({ path: '.github', message: text })),
        ...(testAnnotations[jobId] ?? []).map((text) => ({ path: 'src/example.test.ts', message: text })),
      ],
    },
  });
}
const withEvidence = (/** @type {string[]} */ ...evidence) =>
  `Retry\n\n${evidence.map((line) => `Rerun-Evidence: ${line}`).join('\n')}`;

describe('rerun evidence for a head whose tree already failed CI', () => {
  it('fails without a trailer when an earlier run at another SHA failed on the same tree', async () => {
    await assert.rejects(check(), missingEvidence);
  });

  it('ignores a new tree, a green run, the current run and a run cancelled by a newer push', async () => {
    const superseded = job(14, { conclusion: 'cancelled' });
    const results = await Promise.all([
      check({ runs: [{ ...runAtOtherSha, treeId: 'tree-b' }] }),
      check({ runs: [{ ...runAtOtherSha, conclusion: 'success' }] }),
      check({ runs: [{ ...runAtOtherSha, id: 99 }] }),
      check({
        runs: [{ ...runAtOtherSha, conclusion: 'cancelled' }],
        jobs: [superseded],
        annotations: { 14: ['fixture-superseded'] },
      }),
    ]);
    assert.deepEqual(
      results.map(({ applies }) => applies),
      [false, false, false, false],
    );
  });

  it('counts Rerun-Evidence only in the final trailer block', () => {
    assert.deepEqual(parseRerunEvidence('Rerun-Evidence: incident abc\n\nBody text\n\nCo-Authored-By: A <a@b>'), []);
    assert.deepEqual(parseRerunEvidence('Subject\n\nBody\n\nRerun-Evidence: incident abc\nCo-Authored-By: A <a@b>'), [
      'incident abc',
    ]);
  });

  it('accepts an Actions incident, by URL or id, covering a job that failed in a setup step', async () => {
    const incidents = { abc123: incident(10, 11) };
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
    const incidents = { early: incident(8, 9), pages: incident(10, 11, 'Pages') };
    await assert.rejects(check({ message: withEvidence('incident early'), incidents }), excusesNothing);
    await assert.rejects(check({ message: withEvidence('incident pages'), incidents }), notActions);
  });

  it('does not let an incident excuse a job that failed in an install step of ours', async () => {
    const jobs = [job(13, { step: 'Fixture install' })];
    await assert.rejects(
      check({ message: withEvidence('incident abc123'), incidents: { abc123: incident(10, 11) }, jobs }),
      excusesNothing,
    );
  });

  it('does not let an incident excuse a job that timed out', async () => {
    const jobs = [job(13, { conclusion: 'cancelled' })];
    const annotations = { 13: ['fixture-timeout'] };
    await assert.rejects(
      check({ message: withEvidence('incident abc123'), incidents: { abc123: incident(10, 11) }, jobs, annotations }),
      excusesNothing,
    );
  });

  it('accepts a quote from a failure annotation of an unsuccessful job', async () => {
    const message = withEvidence(`job 13 "${fault}"`);
    assert.equal((await check({ message, jobs: [testJob], annotations: { 13: [fault] } })).applies, true);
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

  it('ignores a test-file annotation, even one that matches a runner pattern', async () => {
    const message = withEvidence(`job 13 "${fault}"`);
    await assert.rejects(check({ message, jobs: [testJob], testAnnotations: { 13: [fault] } }), notAnnotated);
  });

  it('counts a cancelled job that already has a failed step, whatever cancelled it', async () => {
    const cancelledAfterFailure = job(16, { conclusion: 'cancelled', stepConclusion: 'failure' });
    await assert.rejects(
      check({
        runs: [{ ...runAtOtherSha, conclusion: 'cancelled' }],
        jobs: [cancelledAfterFailure],
        annotations: { 16: ['fixture-superseded'] },
      }),
      missingEvidence,
    );
  });

  it('refuses a quote for one failed job while another failed job is uncovered', async () => {
    const message = withEvidence(`job 13 "${fault}"`);
    await assert.rejects(check({ message, jobs: [testJob, setupJob], annotations: { 13: [fault] } }), (error) => {
      assert.match(String(error), notCovered);
      assert.doesNotMatch(String(error), thirteenCovered);
      return true;
    });
  });

  it('accepts two incidents that together cover two failures', async () => {
    const jobs = [setupJob, job(15, { step: 'Fixture setup', hour: 12 })];
    const incidents = { first: incident(10, 11), second: incident(12, 13) };
    const message = withEvidence('incident first', 'incident second');
    assert.equal((await check({ message, jobs, incidents })).applies, true);
    await assert.rejects(check({ message: withEvidence('incident first'), jobs, incidents }), notCovered);
  });
});
