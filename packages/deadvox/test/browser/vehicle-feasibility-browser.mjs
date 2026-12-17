import process from 'node:process';

/** @import { Browser } from 'playwright' */

/** The shell's code for a process ended by SIGTERM. */
const SIGTERM_EXIT_CODE = 143;

/**
 * @template T
 * @param {string} engine
 * @param {string} phase
 * @param {() => Promise<T>} work
 * @returns {Promise<T>}
 */
async function timedPhase(engine, phase, work) {
  process.stdout.write(`VEHICLE_PHASE ${JSON.stringify({ engine, phase })}\n`);
  const started = performance.now();
  try {
    return await work();
  } finally {
    const milliseconds = Math.round(performance.now() - started);
    process.stdout.write(`VEHICLE_TIMING ${JSON.stringify({ engine, phase, milliseconds })}\n`);
  }
}

/**
 * Ends the stage at once on SIGTERM, the signal a step's `timeout` wrapper sends at its bound. Playwright's own SIGTERM
 * handler only starts a graceful close, which a wedged browser can hold up; exiting instead runs Playwright's exit
 * handler, which kills each browser's detached process group.
 */
export function exitOnTimeout() {
  process.once('SIGTERM', () => process.exit(SIGTERM_EXIT_CODE));
}

/**
 * Launches an engine's browser, runs a probe in it and closes it. Each phase is logged as it starts and as it ends,
 * because a step killed at its bound prints no error. A phase that started without ending is evidence of where the time
 * went; a stall outside the browser phases, as in Node setup or server shutdown, leaves none, so the lines do not
 * always locate it.
 * @template T
 * @param {string} engine
 * @param {() => Promise<Browser>} launch
 * @param {(browser: Browser) => Promise<T>} probe
 * @returns {Promise<T>}
 */
export async function withEngine(engine, launch, probe) {
  const browser = await timedPhase(engine, 'launch', launch);
  try {
    return await timedPhase(engine, 'probe', () => probe(browser));
  } finally {
    await timedPhase(engine, 'close', () => browser.close());
  }
}
