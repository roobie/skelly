// What each build's driveline does from a standing start at full throttle on flat ground: the time to 100 km/h, the top
// speed it reaches and how long it spends in each gear. It reports and asserts only that the run stayed finite, because
// a stage's claim is the change in these figures, not a threshold. See `docs/vehicle-feasibility.md`, "Handling probes".
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { decimalText } from '@skelly/engine/text';
import { type DriveRange, IDLE_INPUT } from '@skelly/engine/vehicles';
import { beforeAll, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import { sweepGroup } from './sweeps.ts';
import { VehicleBench } from './vehicleBench.ts';
import {
  drivesWheels,
  FLAT,
  type ParkedCar,
  parkedCars,
  rangesOf,
  settleInLow,
  sourceOf,
  vehicleTrackRegistry,
} from './vehicleTestSupport.ts';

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
  /** The range the drive ended in. */
  readonly drivenIn: DriveRange;
}

const runOf = (car: ParkedCar, range: DriveRange): Run => {
  const bench = new VehicleBench({ source: sourceOf(FLAT) });
  bench.addCar(car, { placement: { ...car.placement, yaw: 0 }, lift: LIFT_METRES });
  for (let tick = 0; tick < SETTLE_STEPS; tick++) {
    bench.step();
  }
  if (range === 'low') {
    settleInLow(bench);
  }
  bench.driveInput = { ...IDLE_INPUT, throttle: 1 };
  const gearSeconds = new Map<number, number>();
  let secondsTo100: number | undefined;
  let topSpeed = 0;
  for (let tick = 0; tick < RUN_STEPS; tick++) {
    bench.step();
    const { speed } = bench.carPose()!;
    topSpeed = Math.max(topSpeed, speed);
    secondsTo100 ??= speed >= MOTORWAY_SPEED ? (tick + 1) * STEP_SECONDS : undefined;
    const gear = bench.driveReading()?.gear;
    if (gear !== undefined) {
      gearSeconds.set(gear, (gearSeconds.get(gear) ?? 0) + STEP_SECONDS);
    }
  }
  const drivenIn = bench.driveReading()?.range ?? 'high';
  bench.dispose();
  return { secondsTo100, topSpeed, gearSeconds, drivenIn };
};

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

sweepGroup('driveline probe', () => {
  it('reports each driven build’s time to 100 km/h, its top speed and the seconds it spends in each gear', () => {
    const driven = parkedCars(vehicleTrackRegistry()).filter(({ model }) => drivesWheels(model));
    expect(driven.length, 'driven builds').toBeGreaterThan(0);
    const report = [
      '| build | range | 0-100 km/h (s) | top speed (km/h) | seconds in gear |',
      '| --- | --- | --- | --- | --- |',
    ];
    for (const car of driven) {
      for (const range of rangesOf(car)) {
        const { secondsTo100, topSpeed, gearSeconds, drivenIn } = runOf(car, range);
        const cell = `${car.blueprint} | ${range}`;
        expect(Number.isFinite(topSpeed), cell).toBe(true);
        expect(drivenIn, cell).toBe(range);
        const gears = [...gearSeconds]
          .sort(([a], [b]) => a - b)
          .map(([gear, seconds]) => `${gear}: ${decimalText(seconds)}`)
          .join(', ');
        const time = secondsTo100 === undefined ? 'never' : decimalText(secondsTo100);
        report.push(`| ${cell} | ${time} | ${Math.round(topSpeed * 3.6)} | ${gears} |`);
      }
    }
    process.stdout.write(`${report.join('\n')}\n`);
  });
});
