import process from 'node:process';

/** @import { Browser } from 'playwright' */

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
 * Launches an engine's browser, runs a probe in it and closes it. Each phase is logged as it starts, because a step
 * killed at its bound prints no error: the last phase line names the engine and the phase that stalled.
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
