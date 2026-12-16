import { simSeconds } from '@skelly/engine/sim';
import type { DriveInput, DriveReading } from '@skelly/engine/vehicles';
import {
  type DrivePlan,
  type DriveRange,
  type PlacedFitting,
  REVERSE_GEAR,
  suspensionOf,
  type WheelBrake,
} from '@skelly/engine/vehicles';
import { MESH_REACH, type SolidAt } from '@skelly/engine/world';
import { fieldTrace, type Trace } from '../../feasibility/trace.ts';
import type { ImpactApi } from '../../vehicleImpact/groups.ts';
import { type CarModel, laidTrack, type WheelFitting } from './carModel.ts';
import type { SpikeApi } from './contactModel.ts';
import { CONTACT_MODELS, type ContactModelName } from './contactModels.ts';
import { BENCH_GROUND_DECELERATION, BENCH_TUNING, CRAWLING_HEIGHT, personAt, WALKING } from './impactBench.ts';
import { LAP_LIFT_METRES } from './lap.ts';
import { SpikeWorld } from './spikeWorld.ts';
import { SURFACE_KINDS, type SurfaceKind, type TerrainSource } from './terrainSurfaces.ts';

/**
 * The drive spike's contact models replayed from fixed input sequences over block-scale ground, traced every step, so
 * two engines that run the same Rapier build can be compared field by field. The cars and the ground are made here
 * rather than read from content, so the replay loads in a bare page.
 */

const BLOCK_METRES = 0.5;
const GROUND_BLOCK = 10;

type Vec3 = readonly [number, number, number];

/** What the replay stands a person on foot for: the layer's content mass and the standing release distance. */
const PERSON_KG = 80;
const RELEASE_METRES = 0.05;

/** Flat ground with a one-block step and then a row of one-block kerbs across the way along +x, and flat the other way. */
const groundBlock = (x: number): number => {
  if (x >= 16 && x < 28) {
    return GROUND_BLOCK + 1;
  }
  return x >= 40 && x < 72 && x % 8 === 0 ? GROUND_BLOCK + 1 : GROUND_BLOCK;
};

/** Where the ground is solid, as the engine's own rules for a person on foot read it. */
const solidAt: SolidAt = (x, y) => y <= groundBlock(x);

/** The replay's ground block, by runtime id: solid ground that raises slopes. */
const GROUND = 1;
const ground: TerrainSource = {
  blockSize: BLOCK_METRES,
  minBlockY: 0,
  blocks: [{ solid: false }, { solid: true, rampLength: MESH_REACH, slopesFrom: 'any' }],
  blockAt: (x, y, z) => (solidAt(x, y, z) ? GROUND : 0),
  watch: () => () => undefined,
};

const GEARS = { ratios: [3.6, 2.1, 1.4, 1.0, 0.8], reverseRatio: 4.8 };
const TOP_GEAR = GEARS.ratios.length;

/**
 * The same gears shifted by hand. Its clutch may slip only briefly, because the final drive is short enough to pull the
 * car away in top gear within a longer allowance, and the replay must stall.
 */
const MANUAL_GEARBOX: DrivePlan['gearbox'] = {
  shift: 'manual',
  ...GEARS,
  shiftSimSeconds: simSeconds(0.2),
  slipSimSeconds: simSeconds(0.5),
};

/** An engine and a five-speed box of their own, since the replay reads no content; the gears are what it exercises. */
const POWERTRAIN: Pick<DrivePlan, 'engine' | 'gearbox'> & { readonly finalDrive: number } = {
  engine: {
    idleRevs: 800,
    redlineRevs: 6500,
    torqueCurve: [
      [800, 110],
      [2000, 150],
      [4000, 180],
      [5500, 165],
      [6500, 130],
    ],
    brakingNm: 40,
    startSimSeconds: simSeconds(0.5),
    fuel: 'gasoline',
  },
  gearbox: { shift: 'automatic', ...GEARS, shiftMargin: 0.05 },
  // Short, so the car reaches a gear's redline within a few seconds and the replay shifts without a long run.
  finalDrive: 9,
};

/**
 * The drive of a car whose axles after the first each take an equal share, an axle's wheels turning as it does. More
 * than one driven axle turn together, so the replay runs what a coupling passes between them.
 */
const drivePlanFor = (axles: number): DrivePlan => {
  const legs = Array.from({ length: axles - 1 }, (_, leg) => ({
    fittingId: `axle-${leg + 1}`,
    share: 1 / (axles - 1),
    finalDrive: POWERTRAIN.finalDrive,
    carries: new Set<string>(),
  }));
  return {
    engine: POWERTRAIN.engine,
    gearbox: POWERTRAIN.gearbox,
    legs,
    couplings: legs.length > 1 ? [{ outputs: legs.map((_, leg) => [leg]) }] : [],
  };
};

const TYRE: WheelFitting['tyre'] = {
  longitudinal: { friction: 1.05, peakSlip: 0.12, relaxationMetres: 0.3 },
  lateral: { friction: 0.95, peakSlip: 0.14, relaxationMetres: 0.3 },
};

const wheel = (fittingId: string, x: number, z: number, axle: number): WheelFitting => ({
  fittingId,
  axle: [x, 0.32, z],
  rollingRadiusMetres: 0.32,
  widthMetres: 0.2,
  massKg: 20,
  tyre: TYRE,
  spins: true,
  steered: axle === 0,
  leg: axle === 0 ? undefined : axle - 1,
  sprung: true,
});

/** A steered wheel's brake and a driven wheel's, which alone has the handbrake, so the replay's handbrake holds one end. */
const FRONT_BRAKE: WheelBrake = { pedal: 1400, handbrake: 0 };
const REAR_BRAKE: WheelBrake = { pedal: 800, handbrake: 700 };

/** A car of one hull box on wheels at `axleZs`, front first: the first axle steers and the others drive. */
const carOn = (
  axleZs: readonly number[],
  halfLength: number,
  inertiaDiagonal: CarModel['inertiaDiagonal'],
): CarModel => {
  const wheels = axleZs.flatMap((z, index) => [
    wheel(`axle-${index}-left`, 0.75, z, index),
    wheel(`axle-${index}-right`, -0.75, z, index),
  ]);
  const hull = [{ min: [-0.85, 0.35, -halfLength], max: [0.85, 1.4, halfLength] }] as const;
  return {
    massKg: 1200,
    centreOfMass: [0, 0.6, 0],
    inertiaDiagonal,
    hullBoxes: hull,
    boxes: [
      ...hull,
      ...wheels.map(
        ({ axle: [x, y, z] }) => ({ min: [x - 0.1, y - 0.32, z - 0.32], max: [x + 0.1, y + 0.32, z + 0.32] }) as const,
      ),
    ],
    wheels,
    drive: drivePlanFor(axleZs.length),
    beams: [],
    steeringWheels: [],
    bars: [],
    brakes: wheels.map(({ steered }) => (steered ? FRONT_BRAKE : REAR_BRAKE)),
  };
};

/**
 * A build on a track each side, run round the wheels at `axleZs`: every wheel is driven with its side, the build steers
 * by driving the sides apart, and a belt of stations lies between each two wheels of a track.
 */
const trackedOn = (
  axleZs: readonly number[],
  halfLength: number,
  inertiaDiagonal: CarModel['inertiaDiagonal'],
): CarModel => {
  const sides = [1, -1] as const;
  const wheels = sides.flatMap((side) =>
    laidTrack(
      axleZs.map((z, index) => ({
        ...wheel(`track-${side}-wheel-${index}`, 0.75 * side, z, 1),
        trackSide: side,
        sprung: false,
      })),
      200,
    ),
  );
  const hull = [{ min: [-0.85, 0.35, -halfLength], max: [0.85, 1.4, halfLength] }] as const;
  return {
    massKg: 1200,
    centreOfMass: [0, 0.6, 0],
    inertiaDiagonal,
    hullBoxes: hull,
    boxes: [
      ...hull,
      ...wheels.map(
        ({ axle: [x, y, z], rollingRadiusMetres: r }) =>
          ({ min: [x - 0.1, y - r, z - r], max: [x + 0.1, y + r, z + r] }) as const,
      ),
    ],
    wheels,
    drive: drivePlanFor(2),
    beams: [],
    steeringWheels: [],
    bars: [],
    brakes: wheels.map(() => REAR_BRAKE),
  };
};

const SOLID_AXLE = { suspension: { kind: 'solid', articulationMetres: 0.4, springTrackMetres: 1 } } as const;
const ANTI_ROLL_AXLE = {
  antiRoll: { stiffnessNewtonsPerMetre: 20_000, dampingNewtonSimSecondsPerMetre: 1500 },
} as const;

/**
 * A car from `carOn` with its two wheels on each axle resting on one axle part, which couples them as the part says, so
 * the step and the kerbs reach both. `carOn` lays an axle's two wheels side by side.
 */
const onAxleParts = (car: CarModel, axle: Pick<PlacedFitting, 'suspension' | 'antiRoll'>): CarModel => {
  const axleOf = (wheelIndex: number) => `axle-${Math.floor(wheelIndex / 2)}`;
  const fittings = car.wheels.flatMap(({ fittingId }, index) => [
    ...(index % 2 === 0 ? [{ id: axleOf(index), supportedBy: [], ...axle }] : []),
    { id: fittingId!, supportedBy: [axleOf(index)] },
  ]);
  const { beams, bars } = suspensionOf(fittings, car.wheels);
  return { ...car, beams, bars };
};

const WEAVE_TICKS = 180;

/** A triangle wave, because engines round `Math.sin` differently and the input must not be what differs. */
const weave = (tick: number): number => 0.25 * (1 - Math.abs((((4 * tick) / WEAVE_TICKS) % 4) - 2));

const keys = (held: Partial<DriveInput>): DriveInput => ({
  throttle: 0,
  brake: 0,
  steer: 0,
  handbrake: false,
  starter: false,
  ...held,
});

/** The input held on a step, from its number. */
type Drive = (tick: number) => DriveInput;

/**
 * Full throttle with a weave, so a car that reaches the step or the kerbs meets them at an angle and every wheel
 * loads differently. Not every model gets that far; the stage holds each only to moving.
 */
const throttleAndWeave: Drive = (tick) => keys({ throttle: 1, steer: weave(tick) });

// The slowest model needs this long to move the car well clear of its start before the brake.
const BRAKE_FROM_TICK = 240;
const HANDBRAKE_FROM_TICK = 290;
const REVERSE_FROM_TICK = 340;

/** Throttle, then brake, then handbrake, then reverse, weaving throughout, so each of those inputs shapes the trace. */
const brakeHandbrakeReverse: Drive = (tick) => {
  const steer = weave(tick);
  if (tick < BRAKE_FROM_TICK) {
    return keys({ throttle: 1, steer });
  }
  if (tick < HANDBRAKE_FROM_TICK) {
    return keys({ brake: 1, steer });
  }
  if (tick < REVERSE_FROM_TICK) {
    return keys({ handbrake: true, steer });
  }
  return keys({ throttle: 1, steer, ...(tick === REVERSE_FROM_TICK ? { shift: REVERSE_GEAR } : {}) });
};

const GEAR_HELD_UNTIL_TICK = 240;

/** Full throttle through the gears and then off it, so the box shifts up under power and the engine holds the car back. */
const throttleThenLift: Drive = (tick) => keys({ throttle: tick < GEAR_HELD_UNTIL_TICK ? 1 : 0, steer: weave(tick) });

/** The tick the hand-shifted car, stopped, is put in top gear and given full throttle, and the tick its driver turns to the starter. */
const TOP_GEAR_ASK_TICK = 360;
const STARTER_TICK = 450;

/**
 * What the driver of the hand-shifted car does from each tick on: a shift on that tick, and what is held after it. The
 * brake is held well past the stop on every surface, so the car pulls away in top gear from rest and stalls; a car
 * still rolling would keep the engine turning.
 */
const HAND_SHIFTS: readonly (readonly [fromTick: number, shift: number | undefined, held: Partial<DriveInput>])[] = [
  [0, undefined, { throttle: 1 }],
  [90, 2, { throttle: 1 }],
  [150, 3, { throttle: 1 }],
  [210, undefined, { brake: 1 }],
  [TOP_GEAR_ASK_TICK, TOP_GEAR, { throttle: 1 }],
  [STARTER_TICK, undefined, { starter: true }],
  [510, 1, { throttle: 1 }],
];

/**
 * Up through the gears by hand, to a stop, then away in top gear until the engine stalls, a restart and away in first:
 * the shift, the open drive after it, the slipping clutch, the stall and the starter each shape the trace. It runs on
 * the flat, because top gear stalls only a car that stands on its driven wheels: one that stops against the step or
 * across a kerb with a driven wheel lifted or barely loaded spins that wheel through its open differential and keeps
 * the engine running, and one stuck against the step stalls before the ask.
 */
const shiftStallRestart: Drive = (tick) => {
  const [fromTick, shift, held] = HAND_SHIFTS.findLast(([from]) => from <= tick)!;
  return keys({ ...held, steer: weave(tick), ...(tick === fromTick && shift !== undefined ? { shift } : {}) });
};

// The car is down and at rest on the brake before its range is first asked for: a wheel in the air spins up freely.
const LOW_FROM_TICK = 60;
// Soon after the car pulls away, so it is still short of the step, which stops some models' cars.
const RANGE_ASKED_AT_SPEED_TICK = 120;
// Long enough before high is asked for that a car at speed stops on every surface, even where its wheels leave the
// ground over a rise and cannot brake.
const RANGE_BRAKE_FROM_TICK = 200;
const HIGH_FROM_TICK = 330;

/**
 * Into low at rest and away, the other range asked for at speed, then to a stop and away in high: the gearing down, the
 * refused change and the change back each shape the trace.
 */
const lowThenHigh: Drive = (tick) => {
  const asked = [LOW_FROM_TICK, RANGE_ASKED_AT_SPEED_TICK, HIGH_FROM_TICK].includes(tick);
  const braked = tick <= LOW_FROM_TICK || (tick >= RANGE_BRAKE_FROM_TICK && tick <= HIGH_FROM_TICK);
  return keys({
    ...(braked ? { brake: 1 } : { throttle: 1, steer: weave(tick) }),
    ...(asked ? { changeRange: true } : {}),
  });
};

const hatchback = carOn([1.3, -1.3], 2.1, [1874, 2053, 399]);
/** A car whose box its driver shifts. A test that needs a build of its own rather than content's starts from it. */
export const HAND_SHIFTED_CAR: CarModel = { ...hatchback, drive: { ...hatchback.drive!, gearbox: MANUAL_GEARBOX } };
const threeAxle = carOn([2.2, 0, -2.2], 3, [2900, 3100, 650]);
const twoRange: CarModel = { ...threeAxle, drive: { ...threeAxle.drive!, lowRange: 2.5 } };

/** Across the car's path, in blocks, where its wheels run: the wheels stand 0.75 m either side of its middle. */
const WHEEL_PATH_BLOCKS = 1.5;

const TOWARDS_KERBS = Math.PI / 2;
const ON_THE_FLAT = -Math.PI / 2;

/** The ticks over which a replay asks a stopped car away in a gear too high to pull it, which must stall its engine. */
interface LaunchWindow {
  readonly fromTick: number;
  readonly untilTick: number;
}

interface Scenario {
  /** A person standing on the ground in the car's way, in blocks; the car is then replayed through the impact layer. */
  readonly person?: Vec3;
  /** Whether that person crawls, low enough to pass under the hull: only the running gear can meet it. */
  readonly crawling?: boolean;
  /** The car's turn about up at its start: towards the step and the kerbs, or along the flat. */
  readonly yaw: number;
  readonly car: CarModel;
  readonly drive: Drive;
  readonly steps: number;
  readonly launch?: LaunchWindow;
}

/** The cars and drives replayed, by name. */
const SCENARIOS: Readonly<Record<string, Scenario>> = {
  'four-wheel throttle': { yaw: TOWARDS_KERBS, car: hatchback, drive: throttleAndWeave, steps: 360 },
  'four-wheel brake handbrake reverse': {
    yaw: TOWARDS_KERBS,
    car: hatchback,
    drive: brakeHandbrakeReverse,
    steps: 460,
  },
  'four-wheel gear change': { yaw: TOWARDS_KERBS, car: hatchback, drive: throttleThenLift, steps: 420 },
  'four-wheel hand shift stall restart': {
    yaw: ON_THE_FLAT,
    car: HAND_SHIFTED_CAR,
    drive: shiftStallRestart,
    steps: 600,
    launch: { fromTick: TOP_GEAR_ASK_TICK, untilTick: STARTER_TICK },
  },
  'four-wheel throttle into a person': {
    yaw: ON_THE_FLAT,
    car: hatchback,
    drive: throttleAndWeave,
    steps: 360,
    person: [-8, GROUND_BLOCK + 1, 0],
  },
  'four-wheel throttle into a crawler in a wheel path': {
    yaw: ON_THE_FLAT,
    car: hatchback,
    drive: throttleAndWeave,
    steps: 360,
    person: [-8, GROUND_BLOCK + 1, WHEEL_PATH_BLOCKS],
    crawling: true,
  },
  'tracked throttle into a crawler in a track path': {
    yaw: ON_THE_FLAT,
    car: trackedOn([1.3, -1.3], 2.1, [1874, 2053, 399]),
    drive: throttleAndWeave,
    steps: 360,
    person: [-8, GROUND_BLOCK + 1, WHEEL_PATH_BLOCKS],
    crawling: true,
  },
  'three-axle throttle': { yaw: TOWARDS_KERBS, car: threeAxle, drive: throttleAndWeave, steps: 360 },
  'three-axle range change': { yaw: TOWARDS_KERBS, car: twoRange, drive: lowThenHigh, steps: 480 },
  'four-wheel solid axles throttle': {
    yaw: TOWARDS_KERBS,
    car: onAxleParts(hatchback, SOLID_AXLE),
    drive: throttleAndWeave,
    steps: 360,
  },
  'four-wheel anti-roll bars throttle': {
    yaw: TOWARDS_KERBS,
    car: onAxleParts(hatchback, ANTI_ROLL_AXLE),
    drive: throttleAndWeave,
    steps: 360,
  },
};

/**
 * Slower than this, in metres a second, a car only rocks on its springs after its stop. Top gear pulls it away only
 * once its wheels turn the engine at idle, which takes them metres a second faster.
 */
const STANDSTILL_METRES_PER_SECOND = 0.2;

/** How a replay's launch began: its window, and whether the car stood still on every driven wheel as the ask came. */
export interface Launch extends LaunchWindow {
  readonly standing: boolean;
}

/** One scenario on one model and surface: the per-step trace of the car's pose, and the farthest the car got from its start. */
export interface ContactReplay {
  readonly trace: Trace[];
  readonly movedMetres: number;
  /** The gears the car was in, in the order it first used them; empty for a model that reports none. */
  readonly gears: readonly number[];
  /**
   * The range the car was in each time its driver asked for the other, and last the one it ended in. An entry is
   * undefined while the model has read no range: the arcade model reads none before its first powertrain step.
   */
  readonly rangesWhenAsked: readonly (DriveRange | undefined)[];
  /** The first tick the car's engine read stalled on; none if it never stalled. */
  readonly stalledAt: number | undefined;
  /** For a scenario that asks a stopped car away in too high a gear, how that began. */
  readonly launch: Launch | undefined;
  /** How many strikes the impact layer measured; 0 for a replay with no person. */
  readonly strikes: number;
  /** The fittings the strikes landed on, each once; empty for a replay with no person. */
  readonly struckFittings: readonly string[];
}

/** Whether the car stands still with every driven wheel on the ground and pressed onto it, as the contact model left it. */
const standing = (spike: SpikeWorld, car: CarModel): boolean => {
  const poses = spike.wheelPoses();
  const grounded = car.wheels.every(({ leg }, index) => {
    const { inContact, loadNewtons } = poses[index]!;
    // A model that springs no wheel states no load, and its contact is all there is to read.
    return leg === undefined || (inContact && loadNewtons !== 0);
  });
  return grounded && spike.carPose()!.speed < STANDSTILL_METRES_PER_SECOND;
};

/** The Rapier seam as the replays need it: a world's own members, and a person's and the running gear's. */
export type ReplayApi = SpikeApi & ImpactApi;

/** Whether the replay's world has the impact layer; a scenario with a person has it whatever this says. */
export interface ReplayOptions {
  readonly impactLayer?: boolean;
}

/** The scenarios' names, in the order they are replayed. */
export const SCENARIO_NAMES: readonly string[] = Object.keys(SCENARIOS);

/** Where a replay runs: the Rapier seam, the contact model and the surface under it. */
export interface Cell extends ReplayOptions {
  readonly api: ReplayApi;
  readonly contact: ContactModelName;
  readonly surface: SurfaceKind;
}

/** The world a scenario runs in, with its car down and its person, if any, standing. */
const worldOf = (
  { api, contact, surface, impactLayer }: Cell,
  { yaw, car, person, crawling }: Scenario,
): { spike: SpikeWorld; start: { position: Vec3; yaw: number } } => {
  const impact =
    impactLayer || person
      ? {
          api,
          isSolid: solidAt,
          params: WALKING,
          tuning: BENCH_TUNING,
          releaseMetres: RELEASE_METRES,
          groundDeceleration: BENCH_GROUND_DECELERATION,
        }
      : undefined;
  const spike = new SpikeWorld({ api, source: ground, surface, handShifted: true, impact });
  const start = { position: [1, (GROUND_BLOCK + 1) * BLOCK_METRES, 0], yaw } as const;
  spike.addCar(car, start, LAP_LIFT_METRES, CONTACT_MODELS[contact]);
  if (person) {
    spike.impact!.addParticipant(
      'person',
      personAt([...person], [0, 0, 0], crawling ? CRAWLING_HEIGHT : undefined),
      PERSON_KG,
      0,
    );
  }
  return { spike, start };
};

/** A step's trace: the car's pose and drive, and the person's place when there is one. */
const sampled = (tick: number, spike: SpikeWorld, reading: DriveReading | undefined, standsPerson: boolean): Trace =>
  fieldTrace(tick, [
    ['position', { ...spike.carPose()!.position }],
    ['rotation', { ...spike.carPose()!.rotation }],
    ...(standsPerson ? ([['person', { ...onFoot(spike) }]] as const) : []),
    [
      'drive',
      {
        gear: reading?.gear ?? 0,
        revs: reading?.revs ?? 0,
        stalled: reading?.stalled ?? false,
        low: reading?.range === 'low',
      },
    ],
  ]);

const replayOf = (cell: Cell, scenario: Scenario): ContactReplay => {
  const { car, drive, steps, launch, person } = scenario;
  const { spike, start } = worldOf(cell, scenario);
  const trace: Trace[] = [];
  const gears = new Set<number>();
  const rangesWhenAsked: (DriveRange | undefined)[] = [];
  let farthestSquared = 0;
  let stalledAt: number | undefined;
  let launched: Launch | undefined;
  for (let tick = 0; tick < steps; tick++) {
    if (launch && tick === launch.fromTick) {
      launched = { ...launch, standing: standing(spike, car) };
    }
    spike.driveInput = drive(tick);
    if (spike.driveInput.changeRange) {
      rangesWhenAsked.push(spike.driveReading()?.range);
    }
    spike.step();
    const { position } = spike.carPose()!;
    const reading = spike.driveReading();
    if (reading) {
      gears.add(reading.gear);
      if (reading.stalled && stalledAt === undefined) {
        stalledAt = tick;
      }
    }
    const [dx, dz] = [position.x - start.position[0], position.z - start.position[2]];
    farthestSquared = Math.max(farthestSquared, dx * dx + dz * dz);
    trace.push(sampled(tick, spike, reading, person !== undefined));
  }
  rangesWhenAsked.push(spike.driveReading()?.range);
  const strikes = spike.impact?.records.filter(({ kind }) => kind === 'strike') ?? [];
  spike.dispose();
  return {
    trace,
    movedMetres: Math.sqrt(farthestSquared),
    gears: [...gears],
    rangesWhenAsked,
    stalledAt,
    launch: launched,
    strikes: strikes.length,
    struckFittings: [...new Set(strikes.map(({ fittingId }) => fittingId))],
  };
};

/** Where the person stands, in blocks. */
const onFoot = (spike: SpikeWorld): { x: number; y: number; z: number } => {
  const [x, y, z] = spike.impact!.bodyOf('person')!.pos;
  return { x, y, z };
};

/** One scenario on one model and surface, with or without the impact layer's colliders in the world. */
export const replayCell = (cell: Cell, scenario: string): ContactReplay => replayOf(cell, SCENARIOS[scenario]!);

/**
 * Every scenario on every surface under one contact model, keyed `"<scenario> <model> <surface>"`. It takes one model
 * so each model's agreement can be its own bounded browser step.
 */
export function runContactReplay(api: ReplayApi, contact: ContactModelName) {
  const replays: Record<string, ContactReplay> = {};
  for (const [name, scenario] of Object.entries(SCENARIOS)) {
    for (const surface of SURFACE_KINDS) {
      replays[`${name} ${contact} ${surface}`] = replayOf({ api, contact, surface }, scenario);
    }
  }
  return replays;
}
