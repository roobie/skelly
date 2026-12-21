// The reason is in `docs/browser-ci.md`, "Failure-only stage evidence".
import { describeError, writeEvidence } from './stage-evidence.mjs';

// The bound only has to end a wedged close well inside a stage's CI step; an ordinary close is far shorter.
const STEP_BOUND_MS = 30_000;

/**
 * Runs a stage's teardown steps in order, each under its own time bound. A step that throws or outlasts its bound is
 * reported and the next still runs. It never throws, so a stage's own failure stays the one reported.
 * @param {[name: string, step: () => unknown][]} steps
 * @param {number} [boundMs]
 * @returns {Promise<string[]>} The steps that outlasted their bound and may still hold the process open.
 */
export const boundedTeardown = async (steps, boundMs = STEP_BOUND_MS) => {
  /** @type {string[]} */
  const hung = [];
  for (const [name, step] of steps) {
    /** @type {ReturnType<typeof setTimeout> | undefined} */
    let timer;
    // biome-ignore lint/performance/noAwaitInLoops: steps close in order, the browser before the server it loads from
    const outcome = await Promise.race([
      Promise.resolve()
        .then(step)
        .then(
          () => 'done',
          (error) => {
            writeEvidence(`STAGE_TEARDOWN_FAILURE ${name}: ${describeError(error)}\n`);
            return 'failed';
          },
        ),
      new Promise((resolve) => {
        timer = setTimeout(resolve, boundMs, 'hung');
      }),
    ]);
    clearTimeout(timer);
    if (outcome === 'hung') {
      writeEvidence(`STAGE_TEARDOWN_TIMEOUT ${name} did not finish within ${boundMs} ms\n`);
      hung.push(name);
    }
  }
  return hung;
};
