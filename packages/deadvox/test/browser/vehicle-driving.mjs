// biome-ignore-all lint/suspicious/noMisplacedAssertion: standalone experiment contract
// biome-ignore-all lint/performance/noAwaitInLoops: engines run serially to avoid competing workloads
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import process from 'node:process';
import { listeningPort } from './stageServer.mjs';
import { withEngine } from './vehicle-feasibility-browser.mjs';

/**
 * @import { Browser } from 'playwright'
 * @import { ViteDevServer } from 'vite'
 * @import { RapierApi } from '../../src/core/rapier.ts'
 * @import * as Driving from '../../src/feasibility/driving.ts'
 * @import * as ContactReplay from '../fixtures/vehicleContactReplay.ts'
 * @import { ContactModelName } from '../../src/vehicleMotion/contactModels.ts'
 * @import * as Trace from '../../src/feasibility/trace.ts'
 * @import * as RawRapier from '../../vendor/rapier-f64/rapier_wasm3d.js'
 */
/** @typedef {ReturnType<typeof Driving.runDriving>} DrivingSuite */
/** @typedef {(result: DrivingSuite[string], scenario: Driving.Scenario, driving: typeof Driving.driving) => void} Behaviour */

/**
 * @param {readonly number[]} values
 * @returns {Driving.Vector}
 */
const vector = (values) => {
  const [x, y, z] = values;
  assert(x !== undefined && y !== undefined && z !== undefined, 'a scenario vector has three components');
  return [x, y, z];
};

/** @type {Readonly<Record<string, Behaviour>>} */
const behaviours = {
  reverses({ properties }, scenario) {
    assert(properties.maximumX > vector(scenario.position)[0], 'climbs slope');
    assert(properties.terminal.velocity[0] < 0, 'reverses on slope');
  },
  falls({ properties }, scenario) {
    assert(properties.outsideEnvelope, 'drop leaves supported envelope');
    assert(properties.terminal.position[1] < vector(scenario.position)[1], 'falls below starting height');
    assert(properties.terminal.velocity[1] < 0, 'continues falling');
  },
  'wall-stop'({ properties }, scenario, driving) {
    const wall = scenario.boxes.reduce((thin, box) => (vector(box.half)[0] < vector(thin.half)[0] ? box : thin));
    const [halfX] = vector(wall.half);
    const [velocityX] = vector(scenario.velocity);
    assert(velocityX / driving.tickHz > halfX * 2, 'wall thinner than tick travel');
    assert(properties.maximumX < vector(wall.centre)[0] - halfX, 'no tunnelling through thin obstacle');
    assert(Math.abs(properties.terminal.velocity[0]) < Math.abs(velocityX), 'normal speed reduced');
  },
  scrape({ properties }, scenario) {
    assert(properties.terminal.position[0] > vector(scenario.position)[0], 'forward travel retained');
    assert(
      Math.abs(properties.terminal.velocity[2]) < Math.abs(vector(scenario.velocity)[2]),
      'inward lateral speed reduced',
    );
  },
};
/** Every replayed car must get at least this far, so a car that never moves cannot agree vacuously. */
const REPLAY_MOVED_METRES = 2;
/** How far from where it locked a car stalled on crossed ground must get to have driven out. */
const CLIMBED_OUT_METRES = 2;
/** A car stalled on crossed ground gets no farther than this before it locks. */
const STALLED_METRES = 0.5;
/**
 * @param {DrivingSuite} baseline
 * @param {typeof Driving.driving} driving
 */
function inspect(baseline, driving) {
  assert(driving.scenarios.length > 0, 'scenario set is not empty');
  const collisionFindings = [];
  for (const scenario of driving.scenarios) {
    const result = baseline[scenario.id];
    assert(result, `missing scenario ${scenario.id}`);
    const { trajectory, properties } = result;
    assert(trajectory.length > 0);
    if (properties.maximumPenetration > driving.penetrationLimit) {
      collisionFindings.push(`${scenario.id}: penetration ${properties.maximumPenetration}`);
    }
    for (const tick of trajectory) {
      assert([...tick.position, ...tick.velocity, tick.penetration].every(Number.isFinite), `${scenario.id}: finite`);
    }
    const behaviour = Object.hasOwn(behaviours, scenario.behaviour) ? behaviours[scenario.behaviour] : undefined;
    assert(behaviour, `unsupported behaviour ${scenario.behaviour}`);
    behaviour(result, scenario, driving);
  }
  return collisionFindings;
}
/**
 * Whether each replayed drive did what its scenario is there to trace.
 * @param {ReturnType<typeof ContactReplay.runContactReplay>} replays
 * @param {Pick<typeof ContactReplay, 'DOOR_OPENED' | 'DOOR_KEPT_SHUT'>} scenarios
 * @param {ContactModelName} contact
 */
function inspectReplays(replays, { DOOR_OPENED, DOOR_KEPT_SHUT }, contact) {
  const traceOf = (/** @type {string} */ scenario) => {
    const trace = replays[`${scenario} ${contact}`]?.trace;
    assert.ok(trace && trace.length > 0, `${scenario} is replayed and traced`);
    return trace;
  };
  // Otherwise the engines would agree on a drive in which the shape taken on the way never told.
  assert.notDeepEqual(traceOf(DOOR_OPENED), traceOf(DOOR_KEPT_SHUT), 'the door opened on the way shapes the trace');
  for (const [cell, replay] of Object.entries(replays)) {
    const { movedMetres, gears, rangesWhenAsked, stalledAt, launch, locks } = replay;
    assert(movedMetres > REPLAY_MOVED_METRES, `${cell}: the replayed car moves (${movedMetres} m)`);
    if (cell.startsWith('four-wheel gear change')) {
      assert(gears.length > 1, `${cell}: the replayed car changes gear (${gears})`);
    }
    if (cell.startsWith('four-wheel hand shift stall restart')) {
      assert(gears.length > 2, `${cell}: the replayed car is shifted by hand (${gears})`);
      // Only a stall that the top-gear ask causes counts: one on the way there would leave the ask with no engine to stall.
      assert(launch?.standing, `${cell}: the replayed car stands on its driven wheels when asked away in top gear`);
      assert(
        stalledAt !== undefined && stalledAt >= launch.fromTick && stalledAt < launch.untilTick,
        `${cell}: the replayed car stalls when asked away in top gear (ticks ${launch.fromTick} to ${launch.untilTick}), not at ${stalledAt}`,
      );
    }
    if (cell.startsWith('four-wheel stall on crossed ground')) {
      assert.deepEqual(locks, ['open', 'centre', 'rear', 'open'], `${cell}: the replayed car locks and releases`);
      // Only the raycast model turns each wheel by itself, so only there does an open drive stall on a hanging wheel.
      if (contact === 'raycast') {
        const { openMovedMetres, openSpinning, lockedMovedMetres } = replay;
        assert(
          openMovedMetres < STALLED_METRES,
          `${cell}: the replayed car stays put with no lock in (${openMovedMetres} m)`,
        );
        // The wheels over the hollows spin, one on each axle and side, and the two on the ground stand.
        assert.deepEqual(openSpinning, [true, false, false, true], `${cell}: the unloaded wheels spin`);
        assert(
          lockedMovedMetres > CLIMBED_OUT_METRES,
          `${cell}: the replayed car gets out while locked (${lockedMovedMetres} m)`,
        );
      }
    }
    // Low when asked at speed, so the ask at rest was taken; still low when next asked at rest, so the one at speed
    // was refused; high at the end. The range at the first ask is left out: a model that holds a standing car still
    // reads none before its first powertrain step.
    if (cell.startsWith('three-axle range change')) {
      assert.deepEqual(
        rangesWhenAsked.slice(1),
        ['low', 'low', 'high'],
        `${cell}: the replayed car changes range only at rest`,
      );
    }
  }
}

/**
 * Loads the vendored Rapier into Node for the probes, returning the API and the WASM bytes it was built from.
 * @param {ViteDevServer} vite
 */
async function nodeRapier(vite) {
  const wasm = await readFile(new URL('../../vendor/rapier-f64/rapier_wasm3d_bg.wasm', import.meta.url));
  const raw = /** @type {typeof RawRapier} */ (await vite.ssrLoadModule('/vendor/rapier-f64/rapier_wasm3d.js'));
  // biome-ignore lint/style/useNamingConvention: wasm-bindgen API
  await raw.default({ module_or_path: wasm });
  const api = /** @type {RapierApi} */ (await vite.ssrLoadModule('/vendor/rapier-f64/rapier.js'));
  return { api, wasm };
}

/**
 * The browser engines a probe compares with Node, each launched in turn.
 * @param {Readonly<Record<string, () => Promise<Browser>>>} engines
 * @param {readonly string[]} selected
 */
function browserLaunches(engines, selected) {
  return (selected.length > 0 ? selected : Object.keys(engines))
    .filter((name) => name !== 'node')
    .map((engine) => {
      const launch = Object.hasOwn(engines, engine) ? engines[engine] : undefined;
      assert(launch, `Unknown engine: ${engine}`);
      return /** @type {const} */ ([engine, launch]);
    });
}

const RAPIER_URLS = { rawUrl: '/vendor/rapier-f64/rapier_wasm3d.js', apiUrl: '/vendor/rapier-f64/rapier.js' };

/**
 * @param {ViteDevServer} vite
 * @param {Readonly<Record<string, () => Promise<Browser>>>} engines
 * @param {readonly string[]} selected
 */
export async function runDrivingProbes(vite, engines, selected) {
  const artifacts = new URL('../../test-results/vehicle-driving/', import.meta.url);
  await mkdir(artifacts, { recursive: true });
  const { api, wasm } = await nodeRapier(vite);
  const { runDriving, driving, traceBits } = /** @type {typeof Driving} */ (
    await vite.ssrLoadModule('/src/feasibility/driving.ts')
  );
  const baseline = runDriving(api);
  const bits = traceBits(baseline);
  assert.deepEqual(traceBits(runDriving(api)), bits, 'Node repeat agrees at every field');
  const collisionFindings = inspect(baseline, driving);
  const identity = {
    wasmSha256: createHash('sha256').update(wasm).digest('hex'),
    scenarioSha256: createHash('sha256').update(JSON.stringify(driving)).digest('hex'),
    sourceSha256: createHash('sha256')
      .update(await readFile(new URL('../../src/feasibility/driving.ts', import.meta.url)))
      .digest('hex'),
  };
  const summary = Object.fromEntries(
    Object.entries(baseline).map(([scenario, result]) => [scenario, result.properties]),
  );
  await writeFile(
    new URL('node.json', artifacts),
    JSON.stringify({ identity, version: process.version, baseline, bits }),
  );
  await writeFile(new URL('summary.json', artifacts), JSON.stringify({ summary, collisionFindings }, null, 2));
  const port = listeningPort(vite);
  for (const [engine, launch] of browserLaunches(engines, selected)) {
    await withEngine(engine, launch, async (browser) => {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${port}/test/browser/vehicle-feasibility.html`);
      /** @type {{ suite: DrivingSuite; bits: ReturnType<typeof Driving.traceBits> }} */
      const result = JSON.parse(
        await page.evaluate(
          async ({ rawUrl, apiUrl, drivingUrl }) => {
            const browserRaw = await import(rawUrl);
            await browserRaw.default();
            const browserApi = await import(apiUrl);
            const module = await import(drivingUrl);
            const suite = module.runDriving(browserApi);
            return JSON.stringify({ suite, bits: module.traceBits(suite) });
          },
          { ...RAPIER_URLS, drivingUrl: '/src/feasibility/driving.ts' },
        ),
      );
      await writeFile(
        new URL(`${engine}.json`, artifacts),
        JSON.stringify({ identity, version: browser.version(), ...result }),
      );
      assert.deepEqual(result.bits, bits, `${engine}: all trajectory fields agree bit-for-bit with Node`);
      process.stdout.write(`${engine} ${browser.version()}: driving trajectories agree bit-for-bit\n`);
      if (engine === 'chromium') {
        await page.goto(`http://127.0.0.1:${port}/src/feasibility/driving.html`);
        await page.waitForFunction(() => document.querySelector('#state')?.textContent?.includes('"tick": 0'));
        await page.locator('#step').click();
        await page.waitForFunction(() => {
          const state = document.querySelector('#state')?.textContent;
          return typeof state === 'string' && JSON.parse(state).tick === 1;
        });
        const shownState = await page.locator('#state').textContent();
        assert(shownState !== null, 'the driving page shows its state');
        const played = JSON.parse(shownState);
        assert(played.rapier.position.every(Number.isFinite));
        await page.locator('#reset').click();
        await page.waitForFunction(() => {
          const state = document.querySelector('#state')?.textContent;
          return typeof state === 'string' && JSON.parse(state).tick === 0;
        });
      }
    });
  }
  process.stdout.write(`${JSON.stringify(summary, null, 2)}\n`);
  process.stdout.write(`${JSON.stringify({ collisionFindings })}\n`);
}

/**
 * Replays the driving scenarios under one contact model in Node twice and in each selected browser, and checks
 * that every replay agrees bit for bit and does what its scenario is there to trace.
 * @param {ViteDevServer} vite
 * @param {Readonly<Record<string, () => Promise<Browser>>>} engines
 * @param {readonly string[]} selected
 * @param {ContactModelName} contact
 */
export async function runContactReplays(vite, engines, selected, contact) {
  const artifacts = new URL('../../test-results/vehicle-contact/', import.meta.url);
  await mkdir(artifacts, { recursive: true });
  const { api } = await nodeRapier(vite);
  const fixture = /** @type {typeof ContactReplay} */ (
    await vite.ssrLoadModule('/test/fixtures/vehicleContactReplay.ts')
  );
  const { runContactReplay } = fixture;
  const { firstDivergence } = /** @type {typeof Trace} */ (await vite.ssrLoadModule('/src/feasibility/trace.ts'));
  // The gravity content states, as the bench's world takes it.
  const tuning = await readFile(new URL('../../../mods/skelly.body/player.json', import.meta.url), 'utf8');
  const gravity = /** @type {number} */ (JSON.parse(tuning).player[0].gravityMetresPerSimSecondSquared);
  const replays = runContactReplay(api, gravity, contact);
  inspectReplays(replays, fixture, contact);
  /** @param {ReturnType<typeof runContactReplay>} other */
  const replayDivergences = (other) =>
    Object.entries(replays).flatMap(([cell, expected]) => {
      const divergence = firstDivergence(expected.trace, other[cell]?.trace ?? []);
      return divergence ? [{ cell, ...divergence }] : [];
    });
  assert.deepEqual(
    replayDivergences(runContactReplay(api, gravity, contact)),
    [],
    `Node repeat of the ${contact} replays agrees`,
  );
  const port = listeningPort(vite);
  for (const [engine, launch] of browserLaunches(engines, selected)) {
    await withEngine(engine, launch, async (browser) => {
      const page = await browser.newPage();
      await page.goto(`http://127.0.0.1:${port}/test/browser/vehicle-feasibility.html`);
      /** @type {ReturnType<typeof ContactReplay.runContactReplay>} */
      const other = JSON.parse(
        await page.evaluate(
          async ({ rawUrl, apiUrl, replayUrl, worldGravity, model }) => {
            const browserRaw = await import(rawUrl);
            await browserRaw.default();
            const browserApi = await import(apiUrl);
            const replay = await import(replayUrl);
            return JSON.stringify(replay.runContactReplay(browserApi, worldGravity, model));
          },
          {
            ...RAPIER_URLS,
            replayUrl: '/test/fixtures/vehicleContactReplay.ts',
            worldGravity: gravity,
            model: contact,
          },
        ),
      );
      await writeFile(
        new URL(`${contact}-${engine}.json`, artifacts),
        JSON.stringify({ version: browser.version(), replays: other }),
      );
      const divergences = replayDivergences(other);
      assert.deepEqual(divergences, [], `${engine}: the ${contact} model's replays agree bit-for-bit with Node`);
      process.stdout.write(`${engine} ${browser.version()}: ${contact} contact replays agree bit-for-bit\n`);
    });
  }
}
