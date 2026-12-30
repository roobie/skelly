import { admitDrive, driveLocksOf, drivePlanOf } from '@skelly/engine/internal/core/vehicleDriveline.ts';
import { sinCosOf } from '@skelly/engine/math';
import { simSeconds } from '@skelly/engine/sim';
import {
  type BodyPose,
  type CarModel,
  type DriveInput,
  type DrivePlan,
  type DriveRange,
  type LockStage,
  type MotionStep,
  NO_OBSTACLES,
  type PlacedFitting,
  REVERSE_GEAR,
  suspensionOf,
  type WheelBrake,
  type WheelFitting,
} from '@skelly/engine/vehicles';
import { MESH_REACH } from '@skelly/engine/world';
import { fieldTrace, type Trace } from '../../src/feasibility/trace.ts';
import type { MotionApi } from '../../src/vehicleMotion/contactModel.ts';
import type { ContactModelName } from '../../src/vehicleMotion/contactModels.ts';
import { createRapierPort } from '../../src/vehicleMotion/rapierPort.ts';
import type { TerrainSource } from '../../src/vehicleMotion/terrainSurfaces.ts';
import { contactModelNamed, hullEnvelopes, madeUpBuild, powertrainFor, stepAsOwner } from './vehicleOnPort.ts';

/**
 * The contact models replayed on the game's port from fixed input sequences over block-scale ground, traced every step,
 * so two engines that run the same Rapier build can be compared field by field. The cars and the ground are made here
 * rather than read from content, so the replay loads in a bare page.
 */

const BLOCK_METRES = 0.5;
const GROUND_BLOCK = 10;
/** How far above the ground each car starts, so that it comes down onto its wheels. */
const START_LIFT_METRES = 0.2;

/** Where the crossed ground has a car stand, in blocks: well off the way every other drive takes. */
const CROSSED_AT = [0, 80] as const;
/** How far below the flat the crossed hollows lie, so a wheel over one hangs clear. */
const HOLLOW_BLOCKS = 2;

/**
 * Whether a column is in one of two hollows, one under a front wheel of a car at `CROSSED_AT` heading +z and one under
 * the rear wheel diagonally across from it.
 */
const inHollow = (x: number, z: number): boolean => {
  const [dx, dz] = [x - CROSSED_AT[0], z - CROSSED_AT[1]];
  return (dx >= 1 && dx <= 2 && dz >= 2 && dz <= 4) || (dx >= -3 && dx <= -2 && dz >= -4 && dz <= -2);
};

/**
 * Flat ground with a one-block step and then a row of one-block kerbs across the way along +x, and flat the other way
 * but for the crossed hollows.
 */
const groundBlock = (x: number, z: number): number => {
  if (inHollow(x, z)) {
    return GROUND_BLOCK - HOLLOW_BLOCKS;
  }
  if (x >= 16 && x < 28) {
    return GROUND_BLOCK + 1;
  }
  return x >= 40 && x < 72 && x % 8 === 0 ? GROUND_BLOCK + 1 : GROUND_BLOCK;
};

/** The replay's ground block, by runtime id: solid ground that raises slopes. */
const GROUND = 1;
const ground: TerrainSource = {
  blockSize: BLOCK_METRES,
  minBlockY: 0,
  blocks: [{ solid: false }, { solid: true, rampLength: MESH_REACH, slopesFrom: 'any' }],
  blockAt: (x, y, z) => (y <= groundBlock(x, z) ? GROUND : 0),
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
const POWERTRAIN: Required<Pick<DrivePlan, 'engine' | 'gearbox'>> & { readonly finalDrive: number } = {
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
    idleLitresPerSimHour: 1,
    litresPerKilowattHour: 0.3,
    startWattHours: 1,
    chargingWatts: 100,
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
    bars: [],
    brakes: wheels.map(({ steered }) => (steered ? FRONT_BRAKE : REAR_BRAKE)),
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

/** The drive of a four-wheel car with a differential its driver locks at the centre and at each axle. */
const lockingDrive = (car: CarModel): CarModel => {
  const { engine, gearbox } = car.drive!;
  const axle = (role: 'front' | 'rear') => ({
    id: role,
    supportedBy: [],
    finalDrive: POWERTRAIN.finalDrive,
    drive: { from: 'case', output: role },
    lockable: { role },
  });
  const fittings = [
    { id: 'engine', supportedBy: [], engine },
    { id: 'gearbox', supportedBy: [], gearbox: gearbox!, drive: { from: 'engine' } },
    {
      id: 'case',
      supportedBy: [],
      drive: { from: 'gearbox' },
      split: { front: 0.5, rear: 0.5 },
      lockable: { role: 'centre' as const },
    },
    axle('front'),
    axle('rear'),
  ];
  const admission = admitDrive(fittings, fittings);
  if (!admission.ok) {
    throw new Error(`Unsound fixture drive: ${JSON.stringify(admission.issues)}`);
  }
  const plan = drivePlanOf(admission.topology)!;
  const wheels = car.wheels.map((fitted) => ({
    ...fitted,
    leg: plan.legs.findIndex(({ fittingId }) => fittingId === (fitted.axle[2] > 0 ? 'front' : 'rear')),
  }));
  const locks = driveLocksOf(
    admission.topology,
    wheels.map(({ leg, axle: [x] }) => ({ leg, end: x > 0 ? ('near' as const) : ('far' as const) })),
  )!;
  return { ...car, wheels, drive: { ...plan, lowRange: 2.5, locks } };
};
/** A four-wheel drive whose every differential its driver locks, for a test that needs one of its own. */
export const LOCKING_CAR: CarModel = lockingDrive(hatchback);

const STALL_FROM_TICK = 90;
const STOP_FROM_TICK = 180;
const LOCK_TICK = 300;
const CLIMB_FROM_TICK = 330;
const RELEASE_TICK = 480;

/**
 * Throttle that open differentials waste on the crossed ground, a stop, the centre and rear locks, throttle again, and
 * a release on the way.
 */
const stallLockAndRelease: Drive = (tick) => {
  if (tick < STALL_FROM_TICK) {
    return keys({ brake: 1, ...(tick === STALL_FROM_TICK - 1 ? { changeRange: true } : {}) });
  }
  if (tick >= STOP_FROM_TICK && tick < CLIMB_FROM_TICK) {
    return keys({ brake: 1, ...(tick === LOCK_TICK || tick === LOCK_TICK + 1 ? { changeLocks: true } : {}) });
  }
  return keys({ throttle: 1, ...(tick === RELEASE_TICK ? { releaseLocks: true } : {}) });
};

const TOWARDS_KERBS = Math.PI / 2;
const ON_THE_FLAT = -Math.PI / 2;

/** The ticks over which a replay asks a stopped car away in a gear too high to pull it, which must stall its engine. */
interface LaunchWindow {
  readonly fromTick: number;
  readonly untilTick: number;
}

interface Scenario {
  /** The car's turn about up at its start: towards the step and the kerbs, or along the flat. */
  readonly yaw: number;
  /** Where the car starts, in blocks east and south, if not where the others do. */
  readonly at?: readonly [number, number];
  readonly car: CarModel;
  readonly drive: Drive;
  readonly steps: number;
  readonly launch?: LaunchWindow;
  /** The tick the car, on the move, takes the shape of another, as when a door of it is opened. */
  readonly reshaped?: { readonly tick: number; readonly to: CarModel };
}

/** The hatchback with a door on one side, the second of its hulls. */
const doored = (door: CarModel['hullBoxes'][number]): CarModel => ({
  ...hatchback,
  hullBoxes: [...hatchback.hullBoxes, door],
});
const DOOR_SHUT = doored({ min: [0.85, 0.15, 0.9], max: [0.95, 1.4, 1.9] });
// Once open it is lower and further out than shut, so the step and kerbs the car drives over reach it.
const DOOR_OPEN = doored({ min: [0.85, 0.02, 0.4], max: [1.9, 1.4, 1.9] });
const DOOR_OPEN_TICK = 60;

/** The replay that opens a door on the way, and the same drive with the door left shut, which it must not repeat. */
export const DOOR_OPENED = 'four-wheel door opened on the way';
export const DOOR_KEPT_SHUT = 'four-wheel door kept shut';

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
  'three-axle throttle': { yaw: TOWARDS_KERBS, car: threeAxle, drive: throttleAndWeave, steps: 360 },
  'three-axle range change': { yaw: TOWARDS_KERBS, car: twoRange, drive: lowThenHigh, steps: 480 },
  'four-wheel solid axles throttle': {
    yaw: TOWARDS_KERBS,
    car: onAxleParts(hatchback, SOLID_AXLE),
    drive: throttleAndWeave,
    steps: 360,
  },
  'four-wheel stall on crossed ground, lock and release': {
    yaw: 0,
    at: CROSSED_AT,
    car: LOCKING_CAR,
    drive: stallLockAndRelease,
    steps: 540,
  },
  [DOOR_OPENED]: {
    yaw: TOWARDS_KERBS,
    car: DOOR_SHUT,
    drive: throttleAndWeave,
    steps: 360,
    reshaped: { tick: DOOR_OPEN_TICK, to: DOOR_OPEN },
  },
  [DOOR_KEPT_SHUT]: { yaw: TOWARDS_KERBS, car: DOOR_SHUT, drive: throttleAndWeave, steps: 360 },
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

/** One scenario on one model: the per-step trace of the car's pose, and the farthest the car got from its start. */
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
  /** The stages of the locks the car was in, one entry for each change; empty for a car with none to lock. */
  readonly locks: readonly LockStage[];
  /** How far from its start the car got before any lock engaged. */
  readonly openMovedMetres: number;
  /** Which wheels spun at the last throttle before any lock engaged, in the car's wheel order. */
  readonly openSpinning: readonly boolean[];
  /** How far the car got from where a lock first engaged while one was in; none of it without a lock. */
  readonly lockedMovedMetres: number;
}

/** Whether the car stands still with every driven wheel on the ground and pressed onto it, as the contact model left it. */
const standing = ({ wheels, velocity: { x, y, z } }: MotionStep, car: CarModel): boolean => {
  const grounded = car.wheels.every(({ leg }, index) => {
    const { inContact, loadNewtons } = wheels[index]!;
    // A model that springs no wheel states no load, and its contact is all there is to read.
    return leg === undefined || (inContact && loadNewtons !== 0);
  });
  return grounded && Math.sqrt(x * x + y * y + z * z) < STANDSTILL_METRES_PER_SECOND;
};

/** A wheel turning faster than this, in radians a second, spins rather than rocks. */
const SPINNING = 1;

/**
 * What a replay notes of its car's locks, step by step: the stages it was in; while none had yet engaged, how far the car
 * got and which wheels the last throttle turned; and how far it got from where one engaged, while one was in.
 */
const lockLog = () => {
  const locks: LockStage[] = [];
  let openMovedMetres = 0;
  let openSpinning: readonly boolean[] = [];
  let engagedAt: { readonly x: number; readonly z: number } | undefined;
  let lockedMovedMetres = 0;
  return {
    note: (
      stage: LockStage | undefined,
      { x, z }: { readonly x: number; readonly z: number },
      fromStartMetres: number,
      wheels: { readonly throttle: number; readonly speeds: readonly number[] },
    ): void => {
      if (stage && stage !== locks.at(-1)) {
        locks.push(stage);
      }
      const locked = stage !== undefined && stage !== 'open';
      if (locked) {
        engagedAt ??= { x, z };
        const [dx, dz] = [x - engagedAt.x, z - engagedAt.z];
        lockedMovedMetres = Math.max(lockedMovedMetres, Math.sqrt(dx * dx + dz * dz));
      } else if (!engagedAt) {
        openMovedMetres = Math.max(openMovedMetres, fromStartMetres);
        if (wheels.throttle > 0) {
          openSpinning = wheels.speeds.map((speed) => Math.abs(speed) > SPINNING);
        }
      }
    },
    read: () => ({ locks, openMovedMetres, openSpinning, lockedMovedMetres }),
  };
};

/** What a replay traces of its car's drive from a step's reading; a model that reads none yet traces stand-ins. */
const driveFields = (reading: MotionStep['reading']) => ({
  gear: reading?.gear ?? 0,
  revs: reading?.revs ?? 0,
  stalled: reading?.stopped ?? false,
  low: reading?.range === 'low',
  locks: reading?.locks ?? '',
});

/** A body upright at `position`, turned by `yaw`; exactly rounded, so every engine starts from the same bits. */
const startPose = ([x, y, z]: readonly [number, number, number], yaw: number): BodyPose => {
  const { sin, cos } = sinCosOf(yaw / 2);
  return { position: { x, y: y + START_LIFT_METRES, z }, rotation: { x: 0, y: sin, z: 0, w: cos } };
};

/** A port carrying the scenario's car at its start, and the change of shape the scenario makes, run before each step. */
const carried = (
  { api, gravity }: { readonly api: MotionApi; readonly gravity: number },
  { yaw, car, reshaped, at = [2, 0] }: Scenario,
  contact: ContactModelName,
) => {
  const start = [at[0] * BLOCK_METRES, (GROUND_BLOCK + 1) * BLOCK_METRES, at[1] * BLOCK_METRES] as const;
  const build = madeUpBuild(car, { position: [...start], yaw });
  // The port reads a build's shape from its instance, so the other shape is another instance of the same build.
  const otherShape = { ...build.vehicle };
  const port = createRapierPort({
    api,
    source: ground,
    gravity,
    contactModel: contactModelNamed(contact),
    envelopes: (of) => hullEnvelopes(of.vehicle === otherShape ? { ...of, car: reshaped!.to } : of),
  });
  port.activate(build, startPose(start, yaw), NO_OBSTACLES);
  const reshapeAt = (tick: number): void => {
    if (tick === reshaped?.tick && port.reshape(build.vehicleId, otherShape)) {
      throw new Error('The car refused its other shape');
    }
  };
  return { port, start, reshapeAt };
};

const replayOf = (
  motion: { readonly api: MotionApi; readonly gravity: number },
  scenario: Scenario,
  contact: ContactModelName,
): ContactReplay => {
  const { car, drive, steps, launch } = scenario;
  const { port, start, reshapeAt } = carried(motion, scenario, contact);
  const powertrain = powertrainFor(car, { running: true });
  let last: MotionStep | undefined;
  const trace: Trace[] = [];
  const gears = new Set<number>();
  const rangesWhenAsked: (DriveRange | undefined)[] = [];
  let farthestSquared = 0;
  let stalledAt: number | undefined;
  let launched: Launch | undefined;
  const locked = lockLog();
  for (let tick = 0; tick < steps; tick++) {
    if (launch && tick === launch.fromTick) {
      launched = { ...launch, standing: standing(last!, car) };
    }
    const input = drive(tick);
    if (input.changeRange) {
      rangesWhenAsked.push(last?.reading?.range);
    }
    reshapeAt(tick);
    last = stepAsOwner(port, powertrain, input);
    const {
      pose: { position, rotation },
      reading,
    } = last;
    if (reading) {
      gears.add(reading.gear);
      // No replay switches its engine off, so a stopped one has stalled.
      if (reading.stopped && stalledAt === undefined) {
        stalledAt = tick;
      }
    }
    const [dx, dz] = [position.x - start[0], position.z - start[2]];
    farthestSquared = Math.max(farthestSquared, dx * dx + dz * dz);
    locked.note(reading?.locks, position, Math.sqrt(dx * dx + dz * dz), {
      throttle: input.throttle,
      speeds: port.wheelSpeeds(),
    });
    trace.push(
      fieldTrace(tick, [
        ['position', { ...position }],
        ['rotation', { ...rotation }],
        ['drive', driveFields(reading)],
      ]),
    );
  }
  rangesWhenAsked.push(last?.reading?.range);
  port.release();
  return {
    trace,
    movedMetres: Math.sqrt(farthestSquared),
    gears: [...gears],
    rangesWhenAsked,
    stalledAt,
    launch: launched,
    ...locked.read(),
  };
};

/**
 * Every scenario under one contact model, keyed `"<scenario> <model>"`. It takes one model so each model's agreement
 * can be its own bounded browser step.
 */
export function runContactReplay(api: MotionApi, gravity: number, contact: ContactModelName) {
  const replays: Record<string, ContactReplay> = {};
  for (const [name, scenario] of Object.entries(SCENARIOS)) {
    replays[`${name} ${contact}`] = replayOf({ api, gravity }, scenario, contact);
  }
  return replays;
}
