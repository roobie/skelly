// The probes the handling stages are judged by, run on whichever contact model is under change: crossed ground, a
// full-lock swerve and one-block rises past 100 km/h, stops with the pedal down, and what a physics step costs on
// many-wheeled builds and beside a parked street. They report numbers and assert none beyond a finite pose, because a stage's claim is the change in these
// figures, not a threshold. See `docs/vehicle-feasibility.md`, "Handling probes".
import { readFileSync } from 'node:fs';
import { availableParallelism, loadavg } from 'node:os';
import process from 'node:process';
import { percentile } from '@skelly/engine/math';
import { countText, decimalText, hundredthsText } from '@skelly/engine/text';
import { Vector3 } from 'three';
import { beforeAll, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { CONTACT_MODELS } from '../src/debug/driveSpike/contactModels.ts';
import { IDLE_INPUT, PARKED_INPUT, type WheelPose } from '../src/debug/driveSpike/driveInput.ts';
import { type CarPose, SpikeWorld, STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';
import type { SurfaceKind } from '../src/debug/driveSpike/terrainSurfaces.ts';
import { axlesOf, GRAVITY } from '../src/debug/driveSpike/vehicleFrame.ts';
import { forwardOf, RideLog, rightOf, upOf } from './driveSpikeRide.ts';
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

// Steady turn: each driven build held at full lock at a steady speed on flat ground, and the sideways acceleration its
// tyres settle at. A road tyre holds about one g across; a model that holds a car through several is giving its tyres
// grip they do not have.
const TURN_SPEED = 15;
/** Seconds of the run-up to the turn and of the turn itself, the last tenth of which the sideways acceleration is read over. */
const TURN_RUN_UP_STEPS = Math.ceil(25 / STEP_SECONDS);
const TURN_STEPS = Math.ceil(4 / STEP_SECONDS);
const TURN_WINDOW_STEPS = Math.ceil(1 / STEP_SECONDS);

/** A body leant further than this from upright is tipping, and its turn is no longer the tyres' steady grip. */
const TURN_LEVEL_UP = 0.95;

/**
 * One build's turn: the mean sideways g over the last window of the turn before the body leans past `TURN_LEVEL_UP`, and
 * whether it ended upright. A build that tips reports the turn before the tip, not the spike of the tip itself.
 */
const steadyTurn = (car: ParkedCar) => {
  const spike = spikeFor(car, FLAT, 0, FAST_RUN_UP_METRES);
  const accelerations: number[] = [];
  let velocity: Vector3 | undefined;
  let lowestUp = 1;
  let locked = false;
  for (let tick = 0; tick < TURN_RUN_UP_STEPS + TURN_STEPS; tick++) {
    const before = spike.carPose()!;
    // Full lock is held once the run-up reaches the speed, not re-decided each step, or the lock flickers with the speed.
    locked ||= tick >= TURN_RUN_UP_STEPS || before.speed >= TURN_SPEED;
    spike.driveInput = { ...IDLE_INPUT, ...cruise(before.speed, TURN_SPEED), steer: locked ? 1 : 0 };
    spike.step();
    const pose = spike.carPose()!;
    const now = new Vector3(pose.velocity.x, pose.velocity.y, pose.velocity.z);
    if (locked && velocity && lowestUp >= TURN_LEVEL_UP) {
      const across = rightOf(pose).setY(0).normalize();
      accelerations.push(now.clone().sub(velocity).dot(across) / (STEP_SECONDS * GRAVITY));
    }
    velocity = now;
    if (locked) {
      lowestUp = Math.min(lowestUp, upOf(pose).y);
    }
  }
  const pose = spike.carPose()!;
  spike.dispose();
  const settled = accelerations.slice(-TURN_WINDOW_STEPS);
  const lateralG = Math.abs(settled.reduce((sum, value) => sum + value, 0) / Math.max(settled.length, 1));
  return { pose, lateralG, upright: lowestUp > 0 };
};

sweepGroup('steady turn probe', () => {
  it('reports the sideways g each driven build settles at in a full-lock turn', () => {
    const cars = [...carsByBlueprint().values()].filter(
      ({ blueprint, model }) => model.drive !== undefined && !blueprint.endsWith('_loaded'),
    );
    expect(cars.length, 'driven builds').toBeGreaterThan(0);
    const report = [
      `Held at full lock after reaching ${TURN_SPEED} m/s on flat ground; the sideways g is the mean over the last ${TURN_WINDOW_STEPS} steps of ${TURN_STEPS} before the body leans past its tip angle; a build that overturns reports the turn before the tip`,
      '| Build | Sideways g | End |',
      '|---|---|---|',
    ];
    for (const car of cars) {
      const { pose, lateralG, upright } = steadyTurn(car);
      report.push(
        `| ${car.blueprint} | ${hundredthsText(lateralG)} | ${upright ? 'upright' : 'overturned, g before the tip'} |`,
      );
      expect(finite(pose), car.blueprint).toBe(true);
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
interface LoadedPair {
  readonly empty: ParkedCar;
  readonly loaded: ParkedCar;
}

const loadedPairs = (cars: ReadonlyMap<string, ParkedCar>): LoadedPair[] =>
  [...cars.values()].flatMap((empty) => {
    const loaded = cars.get(`${empty.blueprint}_loaded`);
    return loaded ? [{ empty, loaded }] : [];
  });

/**
 * Whether the twin's load stands on top of the empty build's hull, as the cars' roof loads do: a top-heavy stress
 * case heavier than any roof is rated for, which says where a build starts to tip rather than how it carries cargo.
 */
const onTheRoof = ({ empty, loaded }: LoadedPair): boolean => {
  const own = new Set(empty.vehicle.fittings.map(({ id }) => id));
  const load = loaded.vehicle.fittings.filter(({ id }) => !own.has(id));
  const hullTop = Math.max(...empty.model.hullBoxes.map(({ max }) => max[1]));
  return load.length > 0 && Math.min(...load.map(({ at }) => at[1])) >= hullTop;
};

/** How far a rigid build leans before its centre of mass passes over the wheels it leans onto. */
interface Stance {
  /** The static roll threshold, in g: the lateral acceleration that lifts its inner wheels, track over twice its height. */
  readonly rollThresholdG: number;
  /** The roll, in radians, at which its centre of mass stands over its outer wheels. */
  readonly rollTip: number;
  /** The pitch, in radians, at which its centre of mass stands over its nearer end axle. */
  readonly pitchTip: number;
}

const stanceOf = ({ model }: ParkedCar): Stance => {
  const axles = axlesOf(model);
  const across = (axle: readonly number[]) => axle.map((index) => model.wheels[index]!.axle[0]);
  const tracks = axles.map((axle) => Math.max(...across(axle)) - Math.min(...across(axle)));
  const track = tracks.reduce((sum, each) => sum + each, 0) / tracks.length;
  const height =
    model.centreOfMass[1] -
    Math.min(...model.wheels.map(({ axle, rollingRadiusMetres }) => axle[1] - rollingRadiusMetres));
  const [front, back] = [axles[0]!, axles.at(-1)!].map((axle) => model.wheels[axle[0]!]!.axle[2]);
  const lever = Math.min(front! - model.centreOfMass[2], model.centreOfMass[2] - back!);
  return {
    rollThresholdG: track / (2 * height),
    rollTip: Math.atan(track / (2 * height)),
    pitchTip: Math.atan(lever / height),
  };
};

/** The lateral acceleration is read as the change in velocity over this many steps, so one step's knock is not a turn. */
const LATERAL_WINDOW_STEPS = Math.ceil(0.1 / STEP_SECONDS);

/**
 * How a build first tipped past its tip angle. A body that left the ground before it tipped was thrown by the ground,
 * not pulled over by its tyres: a launch if it tipped in the air, a landing if it came down first. Only a roll on its
 * wheels is the tyres' doing.
 */
type Tip = 'roll' | 'pitch' | 'launch' | 'landing';

/** Whether most of a build's wheels are off the ground. */
const mostlyOff = (wheels: readonly WheelPose[]): boolean =>
  2 * wheels.filter(({ inContact }) => !inContact).length > wheels.length;

/**
 * The steadiest turn the tyres pull a body through, how long it flew and how it first tipped. Lateral acceleration is read
 * across the body, level, over windows in which at least half its wheels stood on the ground throughout, and only until
 * it first leans past its tip angle: a body in the air or falling is pushed sideways by what its hull strikes, which is
 * no tyre's grip.
 */
class TipWatch {
  peakLateralG = 0;
  tipped: Tip | undefined;
  private readonly velocities: Vector3[] = [];
  private readonly carried: boolean[] = [];
  private readonly stance: Stance;
  private steps = 0;
  private airborneSteps = 0;
  private flown = false;

  constructor(stance: Stance) {
    this.stance = stance;
  }

  /** The share of the steps watched before the tip in which no wheel touched the ground. */
  get airborneShare(): number {
    return this.steps === 0 ? 0 : this.airborneSteps / this.steps;
  }

  step(pose: CarPose, wheels: readonly WheelPose[]): void {
    if (this.tipped) {
      return;
    }
    this.steps += 1;
    this.airborneSteps += wheels.every(({ inContact }) => !inContact) ? 1 : 0;
    const off = mostlyOff(wheels);
    this.readTurn(pose, off);
    this.tipped = this.tipOf(pose, off);
    this.flown ||= off;
  }

  private readTurn(pose: CarPose, off: boolean): void {
    const velocity = new Vector3(pose.velocity.x, pose.velocity.y, pose.velocity.z);
    this.velocities.push(velocity);
    this.carried.push(!off);
    const across = rightOf(pose).setY(0);
    const then = this.velocities.length > LATERAL_WINDOW_STEPS ? this.velocities.shift() : undefined;
    if (this.carried.length > LATERAL_WINDOW_STEPS + 1) {
      this.carried.shift();
    }
    if (then && this.carried.every(Boolean) && across.lengthSq() > 0) {
      const turn = velocity.clone().sub(then).dot(across.normalize()) / (LATERAL_WINDOW_STEPS * STEP_SECONDS);
      this.peakLateralG = Math.max(this.peakLateralG, Math.abs(turn) / GRAVITY);
    }
  }

  private tipOf(pose: CarPose, off: boolean): Tip | undefined {
    const lean = (axis: Vector3) => Math.abs(Math.asin(Math.min(1, Math.max(-1, axis.y))));
    const side = lean(rightOf(pose)) > this.stance.rollTip;
    if (!side && lean(forwardOf(pose)) <= this.stance.pitchTip) {
      return undefined;
    }
    if (off) {
      return 'launch';
    }
    if (this.flown) {
      return 'landing';
    }
    return side ? 'roll' : 'pitch';
  }
}

const swerveSteer = (since: number, firstLock: 1 | -1): number => {
  if (since < SWERVE_STEPS) {
    return firstLock;
  }
  return since < 2 * SWERVE_STEPS ? -firstLock : 0;
};

/** Brings the car to speed, meets the manoeuvre at z = 0 and reads how far the body tipped over the next seconds. */
const manoeuvre = (car: ParkedCar, stance: Stance, { ground }: Manoeuvre, offset: Offset) => {
  const { lateral = 0, along = 0, firstLock } = offset;
  const spike = spikeFor(car, ground, lateral, FAST_RUN_UP_METRES + along);
  const nose = noseOf(car);
  const ride = new RideLog();
  const watch = new TipWatch(stance);
  let arrival: number | undefined;
  let aftermath = 0;
  let lowestUp = 1;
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
      const wheels = spike.wheelPoses();
      ride.step(pose, wheels);
      watch.step(pose, wheels);
      lowestUp = Math.min(lowestUp, upOf(pose).y);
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
    tipped: watch.tipped,
    peakLateralG: watch.peakLateralG,
    row:
      `${end} | ${decimalText((arrival ?? 0) * 3.6)} | ${decimalText(tiltDegrees(lowestUp))}° | ` +
      `${decimalText(ride.steepestRollDegrees)}° | ${hundredthsText(watch.peakLateralG)} | ` +
      `${percentText(watch.airborneShare)} | ${percentText(ride.wheelsOffShare)}`,
  };
};

/** The kinds of overturn the report counts apart, a roll split by whether the turn passed the threshold. */
const OVERTURN_KINDS = [
  'roll past the threshold',
  'roll within the threshold',
  'pitch',
  'launch',
  'landing',
  'no tip read',
] as const;
type OverturnKind = (typeof OVERTURN_KINDS)[number];

/**
 * What tipped an overturned build. Every tyre force acts at its contact, so the turn read across the body is all that
 * rolls it. A roll whose turn passes the static roll threshold lifts a rigid build's inner wheels, so it is physical
 * and kept; one within it was rolled by more than the steady turn. A launch or landing was thrown by the ground, which
 * no roll threshold governs.
 */
const overturnKind = (stance: Stance, { tipped, peakLateralG }: ReturnType<typeof manoeuvre>): OverturnKind => {
  if (tipped !== 'roll') {
    return tipped ?? 'no tip read';
  }
  return peakLateralG > stance.rollThresholdG ? 'roll past the threshold' : 'roll within the threshold';
};

/** Every manoeuvre at every offset for one build, and what tipped each overturn. */
const allManoeuvres = (car: ParkedCar, carriedKg: number) => {
  const stance = stanceOf(car);
  const rows: string[] = [];
  const overturns: string[] = [];
  const kinds: OverturnKind[] = [];
  const blownUp: string[] = [];
  for (const move of MANOEUVRES) {
    for (const offset of move.offsets) {
      const run = manoeuvre(car, stance, move, offset);
      const { pose, row, overturned } = run;
      rows.push(`| ${car.blueprint} | ${countText(Math.round(carriedKg))} | ${move.name} | ${offset.label} | ${row} |`);
      if (overturned) {
        const kind = overturnKind(stance, run);
        kinds.push(kind);
        overturns.push(`${move.name} ${offset.label}: ${kind}`);
      }
      if (!finite(pose)) {
        blownUp.push(`${car.blueprint} ${move.name} ${offset.label}`);
      }
    }
  }
  const summary =
    `- ${car.blueprint}, roll threshold ${hundredthsText(stance.rollThresholdG)} g: ${overturns.length} of ${rows.length}` +
    (overturns.length > 0 ? `; ${overturns.join('; ')}` : '');
  return { rows, summary, kinds, blownUp };
};

/** The rows and overturns of a group of pairs, under its heading, with its overturns counted by kind. */
const groupReport = (heading: string, pairs: readonly LoadedPair[]) => {
  const report = [
    '',
    heading,
    '| Build | Load kg | Manoeuvre | Offset | End | km/h in | Tilt | Roll | Peak lateral g | Airborne | Wheels off |',
    '|---|---|---|---|---|---|---|---|---|---|---|',
  ];
  const summaries: string[] = [];
  const kinds: OverturnKind[] = [];
  const blownUp: string[] = [];
  for (const { empty, loaded } of pairs) {
    for (const car of [empty, loaded]) {
      const run = allManoeuvres(car, car.model.massKg - empty.model.massKg);
      report.push(...run.rows);
      summaries.push(run.summary);
      kinds.push(...run.kinds);
      blownUp.push(...run.blownUp);
    }
  }
  const tally = OVERTURN_KINDS.map((kind) => `${kind} ${countText(kinds.filter((each) => each === kind).length)}`);
  return {
    lines: [...report, '', `Overturns: ${countText(kinds.length)}; ${tally.join(', ')}`, 'By build:', ...summaries],
    blownUp,
  };
};

sweepGroup('overturn at speed probe', () => {
  it('reports how far each pad build, empty and loaded, tips over a full-lock swerve and one-block rises past 100 km/h', () => {
    const pairs = loadedPairs(carsByBlueprint());
    expect(pairs.length, 'a build with a loaded twin').toBeGreaterThan(0);
    const groups = [
      groupReport(
        'Loads on a bed or in a hull',
        pairs.filter((pair) => !onTheRoof(pair)),
      ),
      groupReport('Loads on the roof: a top-heavy stress case, apart from the others', pairs.filter(onTheRoof)),
    ];
    const report = [
      `Target ${FAST_SPEED} m/s on ${SURFACE}; tilt is the most the body's up axis leant from upright, roll the steepest ` +
        `side lean. Peak lateral g is the hardest turn over ${LATERAL_WINDOW_STEPS} steps on at least half the wheels ` +
        'before the body first leant past its tip angle. Airborne is ' +
        'the share of steps before the tip with no wheel down, wheels off the share of wheel-steps off the ground. An ' +
        'overturn names how it first tipped: on its wheels by a roll or a pitch, or in the air (a launch) or after it ' +
        'came down (a landing).',
      ...groups.flatMap(({ lines }) => lines),
    ];
    expect(
      groups.flatMap(({ blownUp }) => blownUp),
      'runs that ended in a non-finite pose',
    ).toEqual([]);
    process.stdout.write(`${report.join('\n')}\n`);
  });
});

// Braking: each build with a loaded twin, empty and loaded, is stopped on flat ground with the pedal down. A brake is
// a torque its part states, so the same brakes stop the heavier twin later, and a build whose brakes hold more than
// its tyres grip stops by its grip instead.
const BRAKE_SPEEDS = [15, 28] as const;
const BRAKE_STEPS_MAX = Math.ceil(30 / STEP_SECONDS);
const STOPPED_SPEED = 0.05;

/** The car's speed over the ground: a body at rest on its springs ends each step with gravity's fall in its velocity. */
const groundSpeed = ({ velocity }: CarPose): number => Math.hypot(velocity.x, velocity.z);

/** The force the build's brakes hold its wheels with at their rims, as a share of its weight. */
const brakeForceG = ({ model }: ParkedCar): number =>
  model.brakes.reduce((sum, { pedal }, index) => sum + pedal / model.wheels[index]!.rollingRadiusMetres, 0) /
  (model.massKg * GRAVITY);

/** One stop: full throttle to `speed` or as near as the build gets, then the pedal down to rest. */
const stop = (car: ParkedCar, speed: number) => {
  const spike = spikeFor(car, FLAT, 0, 0);
  spike.driveInput = { ...IDLE_INPUT, throttle: 1 };
  for (let step = 0; step < RUN_STEPS_MAX && groundSpeed(spike.carPose()!) < speed; step++) {
    spike.step();
  }
  const start = spike.carPose()!;
  spike.driveInput = { ...IDLE_INPUT, brake: 1 };
  for (let step = 0; step < BRAKE_STEPS_MAX && groundSpeed(spike.carPose()!) > STOPPED_SPEED; step++) {
    spike.step();
  }
  const pose = spike.carPose()!;
  spike.dispose();
  const metres = Math.hypot(pose.position.x - start.position.x, pose.position.z - start.position.z);
  return { pose, from: groundSpeed(start), metres };
};

sweepGroup('braking probe', () => {
  it('reports how far each pad build, empty and loaded, takes to stop from two speeds with the pedal down', () => {
    const pairs = loadedPairs(carsByBlueprint());
    expect(pairs.length, 'a build with a loaded twin').toBeGreaterThan(0);
    const report = [
      `Full throttle to each speed on flat ${SURFACE}, then the pedal down to rest. Brakes is the force the parts' brakes ` +
        "hold at the rims as a share of the build's weight; each stop gives the speed it began at, its length and its " +
        'mean deceleration.',
      `| Build | Mass kg | Brakes g | ${BRAKE_SPEEDS.map((speed) => `From ${speed} m/s | Metres | Mean g`).join(' | ')} |`,
      `|---|---|---|${BRAKE_SPEEDS.map(() => '---|---|---|').join('')}`,
    ];
    for (const car of pairs.flatMap(({ empty, loaded }) => [empty, loaded])) {
      const stops = BRAKE_SPEEDS.map((speed) => stop(car, speed));
      const cells = stops.map(
        ({ from, metres }) =>
          `${decimalText(from)} | ${decimalText(metres)} | ${hundredthsText(from ** 2 / (2 * metres * GRAVITY))}`,
      );
      report.push(
        `| ${car.blueprint} | ${countText(Math.round(car.model.massKg))} | ${hundredthsText(brakeForceG(car))} | ${cells.join(' | ')} |`,
      );
      for (const { pose } of stops) {
        expect(finite(pose), car.blueprint).toBe(true);
      }
    }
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
