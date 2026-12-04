// What each build's driveline does from a standing start at full throttle on flat ground: the time to 100 km/h, the top
// speed it reaches and how long it spends in each gear. It reports and asserts only that the run stayed finite, because
// a stage's claim is the change in these figures, not a threshold. See `docs/vehicle-feasibility.md`, "Handling probes".
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { decimalText } from '@skelly/engine/text';
import { beforeAll, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { CONTACT_MODELS } from '../src/debug/driveSpike/contactModels.ts';
import { IDLE_INPUT } from '../src/debug/driveSpike/driveInput.ts';
import { SpikeWorld, STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';
import { api, driveSpikeRegistry, FLAT, type ParkedCar, parkedCars, sourceOf } from './driveSpikeSupport.ts';
import { sweepGroup } from './sweeps.ts';

const LIFT_METRES = 0.2;
const SETTLE_STEPS = Math.ceil(1 / STEP_SECONDS);
/** Long enough for a heavy build to reach its top speed, which the probe reads as the highest speed the run reached. */
const RUN_STEPS = Math.ceil(120 / STEP_SECONDS);
const MOTORWAY_SPEED = 100 / 3.6;

interface Run {
  readonly secondsTo100: number | undefined;
  readonly topSpeed: number;
  /** Seconds spent in each gear, by gear. */
  readonly gearSeconds: ReadonlyMap<number, number>;
}

const runOf = (car: ParkedCar): Run => {
  const spike = new SpikeWorld({ api, source: sourceOf(FLAT), surface: 'ramps' });
  spike.addCar(car.model, { ...car.placement, yaw: 0 }, LIFT_METRES, CONTACT_MODELS.raycast);
  for (let tick = 0; tick < SETTLE_STEPS; tick++) {
    spike.step();
  }
  spike.driveInput = { ...IDLE_INPUT, throttle: 1 };
  const gearSeconds = new Map<number, number>();
  let secondsTo100: number | undefined;
  let topSpeed = 0;
  for (let tick = 0; tick < RUN_STEPS; tick++) {
    spike.step();
    const { speed } = spike.carPose()!;
    topSpeed = Math.max(topSpeed, speed);
    secondsTo100 ??= speed >= MOTORWAY_SPEED ? (tick + 1) * STEP_SECONDS : undefined;
    const gear = spike.driveReading()?.gear;
    if (gear !== undefined) {
      gearSeconds.set(gear, (gearSeconds.get(gear) ?? 0) + STEP_SECONDS);
    }
  }
  spike.dispose();
  return { secondsTo100, topSpeed, gearSeconds };
};

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

sweepGroup('driveline probe', () => {
  it('reports each driven build’s time to 100 km/h, its top speed and the seconds it spends in each gear', () => {
    const driven = parkedCars(driveSpikeRegistry()).filter(({ model }) => model.drive !== undefined);
    expect(driven.length, 'driven builds').toBeGreaterThan(0);
    const report = ['| build | 0-100 km/h (s) | top speed (km/h) | seconds in gear |', '| --- | --- | --- | --- |'];
    for (const car of driven) {
      const { secondsTo100, topSpeed, gearSeconds } = runOf(car);
      expect(Number.isFinite(topSpeed), car.blueprint).toBe(true);
      const gears = [...gearSeconds]
        .sort(([a], [b]) => a - b)
        .map(([gear, seconds]) => `${gear + 1}: ${decimalText(seconds)}`)
        .join(', ');
      const time = secondsTo100 === undefined ? 'never' : decimalText(secondsTo100);
      report.push(`| ${car.blueprint} | ${time} | ${Math.round(topSpeed * 3.6)} | ${gears} |`);
    }
    process.stdout.write(`${report.join('\n')}\n`);
  });
});
