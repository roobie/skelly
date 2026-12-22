import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatWarning, isNearLimit, stepLimits, stepShares } from '../tools/browser-ci-step-time.mjs';

const START = '2026-01-01T00:00:00Z';
const warningNamingCreeping = /^::warning [^:]*::creeping\b/;

/**
 * @param {string} name
 * @param {number} seconds
 * @param {string} [conclusion]
 */
const ranFor = (name, seconds, conclusion = 'success') => ({
  name,
  conclusion,
  startedAt: START,
  completedAt: new Date(Date.parse(START) + seconds * 1000).toISOString(),
});

describe('browser step time share', () => {
  it('warns only for a step past three quarters of its limit', () => {
    const limits = new Map([
      ['creeping', 120],
      ['at the line', 120],
      ['healthy', 120],
    ]);
    const shares = stepShares(limits, [ranFor('creeping', 100), ranFor('at the line', 90), ranFor('healthy', 60)]);
    assert.deepEqual(
      shares.filter(isNearLimit).map(({ name }) => name),
      ['creeping'],
    );
    const [creeping] = shares;
    assert.ok(creeping);
    assert.equal(Math.round(creeping.share * 100), 83);
    assert.match(formatWarning(creeping), warningNamingCreeping);
  });

  it('leaves out steps that were skipped, are still running or have no limit', () => {
    const limits = new Map([
      ['skipped', 60],
      ['running', 60],
    ]);
    const running = { ...ranFor('running', 0), completedAt: null };
    const shares = stepShares(limits, [ranFor('skipped', 59, 'skipped'), running, ranFor('unbounded', 59)]);
    assert.deepEqual(shares, []);
  });

  it('takes each bounded step limit from the workflow definition, under its name in the job record', () => {
    const workflow = {
      jobs: {
        run: {
          steps: [
            { name: 'bounded stage', 'timeout-minutes': 3, run: 'node stage.mjs' },
            { name: 'wrapped only', run: 'timeout 90 node build.mjs' },
            { name: 'unbounded setup', run: 'npm run setup' },
            { 'timeout-minutes': 2, run: 'npm ci\nnpm run lint' },
          ],
        },
      },
    };
    assert.deepEqual(
      [...stepLimits(workflow, 'run')],
      [
        ['bounded stage', 180],
        ['wrapped only', 90],
        ['Run npm ci', 120],
      ],
    );
  });

  it("takes a step's limit from the running job where another job reuses its name", () => {
    const workflow = {
      jobs: {
        short: { steps: [{ name: 'install', 'timeout-minutes': 1, run: 'npm ci' }] },
        long: { steps: [{ name: 'install', 'timeout-minutes': 5, run: 'npm ci' }] },
      },
    };
    assert.equal(stepLimits(workflow, 'short').get('install'), 60);
    assert.equal(stepLimits(workflow, 'long').get('install'), 300);
  });

  it('takes a tighter timeout wrapper on the command as the step limit', () => {
    const workflow = {
      jobs: {
        run: {
          steps: [
            { name: 'wrapped below its minutes', 'timeout-minutes': 1, run: 'timeout 20 node stage.mjs' },
            { name: 'killed after a grace', 'timeout-minutes': 1, run: 'timeout -k 2 18 node stage.mjs' },
            { name: 'wrapped above its minutes', 'timeout-minutes': 1, run: 'timeout 300 node stage.mjs' },
          ],
        },
      },
    };
    assert.deepEqual(
      [...stepLimits(workflow, 'run')],
      [
        ['wrapped below its minutes', 20],
        ['killed after a grace', 20],
        ['wrapped above its minutes', 60],
      ],
    );
  });
});
