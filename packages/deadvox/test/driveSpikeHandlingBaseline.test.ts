// The probes the handling stages are judged by, run on whichever contact model is under change: crossed ground, a
// full-lock swerve and one-block rises past 100 km/h, and what a physics step costs on many-wheeled builds and beside a
// parked street. They report numbers and assert none beyond a finite pose, because a stage's claim is the change in these
// figures, not a threshold. See `docs/vehicle-feasibility.md`, "Handling probes".
import { readFileSync } from 'node:fs';
import { availableParallelism, loadavg } from 'node:os';
import process from 'node:process';
import { percentile } from '@skelly/engine/math';
import { countText, decimalText, hundredthsText } from '@skelly/engine/text';
import { beforeAll, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { CONTACT_MODELS } from '../src/debug/driveSpike/contactModels.ts';
import { IDLE_INPUT, PARKED_INPUT } from '../src/debug/driveSpike/driveInput.ts';
import { type CarPose, SpikeWorld, STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';
import type { SurfaceKind } from '../src/debug/driveSpike/terrainSurfaces.ts';
import { axlesOf, GRAVITY } from '../src/debug/driveSpike/vehicleFrame.ts';
import { RideLog, upOf } from './driveSpikeRide.ts';
import {
  api,
  cruise,
  driveSpikeRegistry,
  FLAT,
  GROUND_BLOCK,
  type Ground,
  type ParkedCar,
  parkedCars,
  sourceOf,
} from './driveSpikeSupport.ts';
import { scale } from './snapshotTestSupport.ts';
import { sweepGroup } from './sweeps.ts';

const BLOCK = scale.blockSize;
const DEGREES = 180 / Math.PI;
const LIFT_METRES = 0.2;
/** The shipped ground surface, whose ramps ease a one-block rise where the block has a ramp length. */
const SURFACE: SurfaceKind = 'ramps';
const CONTACT = CONTACT_MODELS.raycast;
/** The tail of a run is read this long after the manoeuvre, so a car that rolls over late still shows. */
const AFTERMATH_STEPS = Math.ceil(3 / STEP_SECONDS);
const RUN_STEPS_MAX = Math.ceil(90 / STEP_SECONDS);

const raise = (blocks: number): number => GROUND_BLOCK + blocks;
const noseOf = ({ model }: ParkedCar): number => Math.max(...model.hullBoxes.map(({ max }) => max[2]));
const tailOf = ({ model }: ParkedCar): number => Math.min(...model.hullBoxes.map(({ min }) => min[2]));
const tiltDegrees = (minUp: number): number => Math.acos(Math.min(1, Math.max(-1, minUp))) * DEGREES;
const percentText = (share: number): string => `${Math.round(100 * share)}%`;
const finite = ({ position: { x, y, z } }: CarPose): boolean => Number.isFinite(x + y + z);

const carsByBlueprint = (): ReadonlyMap<string, ParkedCar> =>
  new Map(parkedCars(driveSpikeRegistry()).map((car) => [car.blueprint, car]));

const carOf = (cars: ReadonlyMap<string, ParkedCar>, blueprint: string): ParkedCar => {
  const car = cars.get(blueprint);
  if (!car) {
    throw new Error(`The drive spike's content has no ${blueprint} to probe`);
  }
  return car;
};

/** A car set `runUpMetres` before z = 0 at lateral offset `x`, facing +z. */
const spikeFor = (car: ParkedCar, ground: Ground, x: number, runUpMetres: number): SpikeWorld => {
  const spike = new SpikeWorld({ api, source: sourceOf(ground), surface: SURFACE });
  spike.addCar(car.model, { position: [x, car.placement.position[1], -runUpMetres], yaw: 0 }, LIFT_METRES, CONTACT);
  return spike;
};

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

// Crossed ground: the left and right sides rise in alternate cells, so the wheels of a diagonal are up while the other
// diagonal is down, and a build must articulate to keep all of them loaded. A build's axles hang where its suspension
// cannot.
const CROSS_CELL_BLOCKS = 6;
const CROSS_CELLS = 4;
const CROSS_SPEED = 2;
const CROSS_RUN_UP_METRES = 8;
const CROSSED_END_METRES = CROSS_CELLS * CROSS_CELL_BLOCKS * BLOCK;
/** Lateral offsets from the line between the sides, so each build's wheels meet the line at different places. */
const CROSS_OFFSETS = [-0.9, -0.45, 0, 0.45, 0.9] as const;

const crossed: Ground = (x, z) => {
  const cell = Math.floor(z / CROSS_CELL_BLOCKS);
  const raised = z >= 0 && cell < CROSS_CELLS && (cell + (x >= 0 ? 1 : 0)) % 2 === 0;
  return raise(raised ? 1 : 0);
};

/** One slow crossing: for each wheel the share of steps it hung and the least and most of the build's weight it took. */
const cross = (car: ParkedCar, offset: number) => {
  const { model } = car;
  const spike = spikeFor(car, crossed, offset, CROSS_RUN_UP_METRES);
  const axles = axlesOf(model);
  const weight = model.massKg * GRAVITY;
  const [nose, tail] = [noseOf(car), tailOf(car)];
  const hung = model.wheels.map(() => 0);
  const least = model.wheels.map(() => Number.POSITIVE_INFINITY);
  const most = model.wheels.map(() => 0);
  const axleHasWheelOff = axles.map(() => 0);
  const axleHung = axles.map(() => 0);
  let measured = 0;
  let mostWheelsOff = 0;
  let pose = spike.carPose()!;
  for (let tick = 0; tick < RUN_STEPS_MAX && pose.position.z + tail < CROSSED_END_METRES; tick++) {
    spike.driveInput = { ...IDLE_INPUT, ...cruise(pose.speed, CROSS_SPEED) };
    spike.step();
    pose = spike.carPose()!;
    if (pose.position.z + nose < 0) {
      continue;
    }
    const wheels = spike.wheelPoses();
    measured += 1;
    mostWheelsOff = Math.max(mostWheelsOff, wheels.filter(({ inContact }) => !inContact).length);
    wheels.forEach(({ inContact, loadNewtons = 0 }, index) => {
      hung[index]! += inContact ? 0 : 1;
      least[index] = Math.min(least[index]!, loadNewtons / weight);
      most[index] = Math.max(most[index]!, loadNewtons / weight);
    });
    axles.forEach((axle, order) => {
      axleHasWheelOff[order]! += axle.some((index) => !wheels[index]!.inContact) ? 1 : 0;
      axleHung[order]! += axle.every((index) => !wheels[index]!.inContact) ? 1 : 0;
    });
  }
  spike.dispose();
  const share = (count: number) => percentText(count / Math.max(1, measured));
  const wheelText = model.wheels.map(
    ({ fittingId }, index) =>
      `${fittingId ?? index} ${share(hung[index]!)} off, ${percentText(least[index]!)}-${percentText(most[index]!)} of weight`,
  );
  return {
    pose,
    row:
      `${decimalText(offset)} | ${pose.position.z + tail >= CROSSED_END_METRES ? 'crossed' : 'did not cross'} | ` +
      `${countText(mostWheelsOff)} | ${axleHasWheelOff.map(share).join(' / ')} | ${axleHung.map(share).join(' / ')} | ` +
      wheelText.join('; '),
  };
};

/**
 * The matched pairs the crossed-ground probe compares: the 4x4 on its solid axles against its independent twin, and the
 * truck on a tandem bogie against its own axles on equal springs.
 */
const CROSSED_BUILDS = [
  'classic_4x4',
  'classic_4x4_independent',
  'military_cargo_truck_bogie',
  'military_cargo_truck',
] as const;

sweepGroup('crossed ground probe', () => {
  it('reports which axles hang and what each wheel carries on diagonally rising ground, over a set of approach offsets', () => {
    const cars = carsByBlueprint();
    const report = [
      `Cells of ${CROSS_CELL_BLOCKS * BLOCK} m alternate sides one block up, driven at ${CROSS_SPEED} m/s on ${SURFACE}`,
      '| Build | Offset m | End | Most wheels off at once | Steps an axle had a wheel off, front first | Steps an axle hung wholly | Per wheel |',
      '|---|---|---|---|---|---|---|',
    ];
    for (const blueprint of CROSSED_BUILDS) {
      for (const offset of CROSS_OFFSETS) {
        const { pose, row } = cross(carOf(cars, blueprint), offset);
        report.push(`| ${blueprint} | ${row} |`);
        expect(finite(pose), `${blueprint} at ${offset}`).toBe(true);
      }
    }
    process.stdout.write(`${report.join('\n')}\n`);
  });
});

// Overturns at speed: each build, empty and loaded, meets a full-lock swerve and one-block rises past 100 km/h, and the
// probe reports the most its body tipped from upright.
const FAST_SPEED = 28;
const FAST_RUN_UP_METRES = 400;
/** The manoeuvre begins when the nose is this far before z = 0, where the rise is. */
const WATCH_METRES = 8;
const SWERVE_STEPS = Math.ceil(0.5 / STEP_SECONDS);

interface Offset {
  readonly label: string;
  /** Metres across the road from the centre line. */
  readonly lateral?: number;
  /** Metres added to the run-up, so the wheels meet the rise at a different place in a step. */
  readonly along?: number;
  /** Which way the swerve locks first, 1 to the right. */
  readonly firstLock?: 1 | -1;
}

interface Manoeuvre {
  readonly name: string;
  readonly ground: Ground;
  readonly offsets: readonly Offset[];
}

const MANOEUVRES: readonly Manoeuvre[] = [
  {
    name: 'swerve',
    ground: FLAT,
    offsets: [
      { label: 'right first', firstLock: 1 },
      { label: 'left first', firstLock: -1 },
    ],
  },
  {
    name: 'rise across the road',
    ground: (_x, z) => raise(z >= 0 ? 1 : 0),
    offsets: [0, 0.12, 0.24, 0.36].map((along) => ({ label: `${hundredthsText(along)} m`, along })),
  },
  {
    name: 'rise under one side',
    ground: (x, z) => raise(x >= 0 && z >= 0 ? 1 : 0),
    offsets: [-0.6, 0, 0.6].map((lateral) => ({ label: `${decimalText(lateral)} m`, lateral })),
  },
];

/** A build with a loaded twin in the content, which is how the pad's builds carry cargo. */
const loadedPairs = (cars: ReadonlyMap<string, ParkedCar>): { empty: ParkedCar; loaded: ParkedCar }[] =>
  [...cars.values()].flatMap((empty) => {
    const loaded = cars.get(`${empty.blueprint}_loaded`);
    return loaded ? [{ empty, loaded }] : [];
  });

const swerveSteer = (since: number, firstLock: 1 | -1): number => {
  if (since < SWERVE_STEPS) {
    return firstLock;
  }
  return since < 2 * SWERVE_STEPS ? -firstLock : 0;
};

/** Brings the car to speed, meets the manoeuvre at z = 0 and reads how far the body tipped over the next seconds. */
const manoeuvre = (car: ParkedCar, { ground }: Manoeuvre, { lateral = 0, along = 0, firstLock }: Offset) => {
  const spike = spikeFor(car, ground, lateral, FAST_RUN_UP_METRES + along);
  const nose = noseOf(car);
  const ride = new RideLog();
  let arrival: number | undefined;
  let aftermath = 0;
  let lowestUp = 1;
  let fastest = 0;
  for (let tick = 0; tick < RUN_STEPS_MAX && aftermath < AFTERMATH_STEPS; tick++) {
    const before = spike.carPose()!;
    const underway = arrival !== undefined;
    spike.driveInput = {
      ...IDLE_INPUT,
      ...cruise(before.speed, FAST_SPEED),
      steer: underway && firstLock !== undefined ? swerveSteer(aftermath, firstLock) : 0,
    };
    spike.step();
    const pose = spike.carPose()!;
    if (!underway && pose.position.z + nose >= -WATCH_METRES) {
      arrival = before.speed;
    }
    if (arrival !== undefined) {
      aftermath += 1;
      ride.step(pose, spike.wheelPoses());
      lowestUp = Math.min(lowestUp, upOf(pose).y);
      fastest = Math.max(fastest, pose.speed);
    }
  }
  const pose = spike.carPose()!;
  spike.dispose();
  const overturned = lowestUp < 0;
  const outcome = overturned ? 'overturned' : 'upright';
  const end = arrival === undefined ? 'never arrived' : outcome;
  return {
    pose,
    overturned,
    row:
      `${end} | ${decimalText((arrival ?? 0) * 3.6)} | ${decimalText(tiltDegrees(lowestUp))}° | ` +
      `${decimalText(ride.steepestRollDegrees)}° | ${percentText(ride.wheelsOffShare)}`,
  };
};

/** Every manoeuvre at every offset for one build, with how many of them overturned it. */
const allManoeuvres = (car: ParkedCar, carriedKg: number) => {
  const rows: string[] = [];
  const blownUp: string[] = [];
  let overturns = 0;
  for (const move of MANOEUVRES) {
    for (const offset of move.offsets) {
      const { pose, row, overturned } = manoeuvre(car, move, offset);
      rows.push(`| ${car.blueprint} | ${countText(Math.round(carriedKg))} | ${move.name} | ${offset.label} | ${row} |`);
      overturns += overturned ? 1 : 0;
      if (!finite(pose)) {
        blownUp.push(`${car.blueprint} ${move.name} ${offset.label}`);
      }
    }
  }
  return { rows, overturns, blownUp };
};

sweepGroup('overturn at speed probe', () => {
  it('reports how far each pad build, empty and loaded, tips over a full-lock swerve and one-block rises past 100 km/h', () => {
    const pairs = loadedPairs(carsByBlueprint());
    expect(pairs.length, 'a build with a loaded twin').toBeGreaterThan(0);
    const report = [
      `Target ${FAST_SPEED} m/s on ${SURFACE}; tilt is the most the body's up axis leant from upright, roll the steepest side lean`,
      '| Build | Load kg | Manoeuvre | Offset | End | km/h in | Tilt | Roll | Wheels off |',
      '|---|---|---|---|---|---|---|---|---|',
    ];
    const overturns: string[] = [];
    const blownUp: string[] = [];
    for (const { empty, loaded } of pairs) {
      for (const car of [empty, loaded]) {
        const run = allManoeuvres(car, car.model.massKg - empty.model.massKg);
        report.push(...run.rows);
        overturns.push(`- ${car.blueprint}: ${run.overturns} of ${run.rows.length}`);
        blownUp.push(...run.blownUp);
      }
    }
    report.push('', 'Overturns by build:', ...overturns);
    expect(blownUp, 'runs that ended in a non-finite pose').toEqual([]);
    process.stdout.write(`${report.join('\n')}\n`);
  });
});

// Step cost: the contact model's time per physics step on the builds with the most wheels, and the whole step beside a
// street of parked cars once they have fallen asleep. A shared machine's timings say nothing elsewhere, so they are
// printed for the run and never kept.
const MANY_WHEELS = 6;
const COST_SPEED = 8;
const COST_SETTLE_STEPS = Math.ceil(2 / STEP_SECONDS);
const COST_MEASURE_STEPS = Math.ceil(5 / STEP_SECONDS);
const STREET_BUILDS = 20;
const STREET_SETTLE_STEPS = Math.ceil(10 / STEP_SECONDS);
const STREET_SPACING_METRES = 6;
const STREET_COLUMNS = 5;
const STREET_REACH = { halfMetres: 40, belowMetres: 6, aboveMetres: 8 };

const msText = (values: readonly number[]): string => {
  const mean = values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
  return `${mean.toFixed(3)} / ${percentile(values, 0.95).toFixed(3)}`;
};

/** The contact model's and the solver's real time per step while the car cruises, after it has settled. */
const stepCost = (car: ParkedCar) => {
  const spike = spikeFor(car, FLAT, 0, 0);
  const contactMs: number[] = [];
  const solverMs: number[] = [];
  let steps = 0;
  spike.onStepTiming = ({ contactRealMs, solverRealMs }) => {
    if (steps > COST_SETTLE_STEPS) {
      contactMs.push(contactRealMs);
      solverMs.push(solverRealMs);
    }
  };
  for (; steps < COST_SETTLE_STEPS + COST_MEASURE_STEPS; steps++) {
    spike.driveInput = { ...IDLE_INPUT, ...cruise(spike.carPose()!.speed, COST_SPEED) };
    spike.step();
  }
  const pose = spike.carPose()!;
  spike.dispose();
  return { pose, contactMs, solverMs };
};

/** The same, for a parked car beside `street` once the street has settled and slept. */
const streetCost = (car: ParkedCar, street: readonly ParkedCar[]) => {
  const spike = new SpikeWorld({ api, source: sourceOf(FLAT), surface: SURFACE, reach: STREET_REACH });
  const [, ground] = car.placement.position;
  spike.addCar(car.model, { position: [0, ground, 0], yaw: 0 }, LIFT_METRES, CONTACT);
  for (const [index, build] of street.entries()) {
    const x = STREET_SPACING_METRES * ((index % STREET_COLUMNS) - (STREET_COLUMNS - 1) / 2);
    const z = -STREET_SPACING_METRES * (1 + Math.floor(index / STREET_COLUMNS));
    spike.addParked(build.model, { position: [x, ground, z], yaw: 0 }, LIFT_METRES);
  }
  spike.driveInput = PARKED_INPUT;
  const contactMs: number[] = [];
  const solverMs: number[] = [];
  let steps = 0;
  spike.onStepTiming = ({ contactRealMs, solverRealMs }) => {
    if (steps > STREET_SETTLE_STEPS) {
      contactMs.push(contactRealMs);
      solverMs.push(solverRealMs);
    }
  };
  for (; steps < STREET_SETTLE_STEPS + COST_MEASURE_STEPS; steps++) {
    spike.step();
  }
  const asleep = spike.parkedAsleep;
  const pose = spike.carPose()!;
  spike.dispose();
  return { pose, contactMs, solverMs, asleep };
};

sweepGroup('step cost probe', () => {
  it('reports the contact model and solver time per step on many-wheeled builds and beside a parked street', () => {
    const cars = [...carsByBlueprint().values()];
    const reference = carOf(carsByBlueprint(), 'classic_4x4');
    const many = cars.filter(({ model }) => model.wheels.length >= MANY_WHEELS);
    expect(many.length, 'a build with many wheels').toBeGreaterThan(0);
    const wheeled = cars.filter(({ model }) => model.wheels.length > 0);
    const street = Array.from({ length: STREET_BUILDS }, (_, index) => wheeled[index % wheeled.length]!);
    const report = [
      `Host load ${loadavg()[0]!.toFixed(1)} (1 min) on ${availableParallelism()} cores; ms per step, mean / p95`,
      '| Case | Wheels | Contact model | Solver |',
      '|---|---|---|---|',
    ];
    for (const car of [reference, ...many]) {
      const { pose, contactMs, solverMs } = stepCost(car);
      report.push(
        `| ${car.blueprint} cruising | ${countText(car.model.wheels.length)} | ${msText(contactMs)} | ${msText(solverMs)} |`,
      );
      expect(finite(pose), car.blueprint).toBe(true);
    }
    for (const [name, parked] of [
      ['alone', []],
      [`beside ${STREET_BUILDS} parked builds`, street],
    ] as const) {
      const { pose, contactMs, solverMs, asleep } = streetCost(reference, parked);
      report.push(
        `| ${reference.blueprint} parked ${name}, ${countText(asleep)} asleep | ${countText(reference.model.wheels.length)} | ${msText(contactMs)} | ${msText(solverMs)} |`,
      );
      expect(finite(pose), name).toBe(true);
    }
    process.stdout.write(`${report.join('\n')}\n`);
  });
});
