/**
 * What a build's drive should do by its parts alone, in each range and forward gear: the pull its engine puts on the
 * ground, how hard it pulls away on the level, and the steepest grade it climbs. A contact model that drives the build
 * is held to it by probes (`packages/deadvox/docs/vehicle-feasibility.md`, "Traction probe"), so a handling change that
 * loses or invents drive shows up against the parts rather than against a figure kept from an earlier run.
 *
 * It reads the drive the way `Powertrain` deals it out: each driven wheel's share of the engine's torque is fixed by
 * its leg, and a coupling moves torque to whichever of its outputs grips. A wheel puts on the ground what its torque
 * gives less what spinning it up takes, up to its tyre's friction on the load it carries; the loads are the lever
 * rule's (`vehicleWeight.ts`, `staticLoadShares`) with the weight moved back by the build's own pull and the grade.
 * It is free of Rapier and uses only exactly rounded arithmetic
 * (`packages/deadvox/docs/decisions/0008-deterministic-world.md`, "Decision"): a grade is its rise over its run.
 */
import type { VehicleTyre } from './schema.ts';
import { curveAt, type DrivePlan, type DriveRange, peakRevsOf, REVS_PER_RADIAN } from './vehicleDriveline.ts';
import { SLIP_SPEED_FLOOR } from './vehicleTyres.ts';
import { type RestingWheel, standingAtRest, staticLoadShares } from './vehicleWeight.ts';

type Vec3 = readonly [number, number, number];

/** A wheel as the drive's prediction reads it; a wheel no leg drives only rolls, and is spun up by the ground. */
export interface TractionWheel extends RestingWheel {
  readonly massKg: number;
  readonly tyre: VehicleTyre;
  /** The index in `DrivePlan.legs` of the leg that drives it, if any. */
  readonly leg: number | undefined;
}

/** A build as the prediction reads it, in the vehicle frame: up is +y and the nose points along +z. */
export interface TractionBuild {
  readonly massKg: number;
  readonly centreOfMass: Vec3;
  readonly wheels: readonly TractionWheel[];
  readonly drive: DrivePlan;
}

/** What holds every build back alike, until parts state their own (#2393). */
export interface TractionWorld {
  /** Metres a second squared. */
  readonly gravity: number;
  /** The tyres' rolling resistance, as a share of the weight they carry. */
  readonly rollingResistance: number;
}

/**
 * What stops a build going faster or steeper in a gear: the engine's torque, the tyres' grip, or a manual box's clutch,
 * which stalls the engine when the build cannot reach the speed of idle revs within the slip its box allows.
 */
export type TractionLimit = 'torque' | 'grip' | 'clutch';

/** What the parts say a build does in one range and forward gear. */
export interface GearTraction {
  readonly range: DriveRange;
  /** The forward gear, from one. */
  readonly gear: number;
  /** The engine's peak torque on the ground, in newtons, as every driven wheel's torque over its radius. */
  readonly pullNewtons: number;
  /** The most the driven tyres hold on the level as the build pulls away, in newtons. */
  readonly gripNewtons: number;
  /** The acceleration from rest on the level at full throttle, in metres a second squared. */
  readonly launchAcceleration: number;
  readonly launchLimit: Exclude<TractionLimit, 'clutch'>;
  /** The steepest grade it pulls away up from rest, as rise over run. */
  readonly startGrade: number;
  /** The steepest grade it keeps climbing once its clutch has closed, as rise over run. */
  readonly holdGrade: number;
  /** The steepest grade it climbs, the lower of the two. */
  readonly gradeability: number;
  readonly gradeLimit: TractionLimit;
}

/** Halvings of every search: enough to settle a double. */
const SEARCH_HALVINGS = 64;
/** Grades past this rise over run are walls: no tyre's friction comes near climbing them. */
const STEEPEST_SEARCHED = 16;
/** How far below the ungripped acceleration a gripped one must fall to count as grip-bound, in metres a second squared. */
const GRIP_BOUND = 1e-6;

/** The largest value in `[low, high]` that `holds` accepts, for one that accepts everything below what it accepts. */
const largestHeld = (low: number, high: number, holds: (value: number) => boolean): number => {
  if (!holds(low)) {
    return low;
  }
  if (holds(high)) {
    return high;
  }
  let [held, failed] = [low, high];
  for (let halving = 0; halving < SEARCH_HALVINGS; halving++) {
    const middle = (held + failed) / 2;
    if (holds(middle)) {
      held = middle;
    } else {
      failed = middle;
    }
  }
  return held;
};

/** Groups of wheels a coupling ties together; a wheel in none grips on its own. */
const coupledGroups = ({ drive, wheels }: TractionBuild): readonly (readonly number[])[] => {
  const groupOfLeg = new Map<number, number>();
  const groups: Set<number>[] = [];
  for (const { outputs } of drive.couplings) {
    const legs = outputs.flat();
    const joined = new Set(legs.flatMap((leg) => groupOfLeg.get(leg) ?? []));
    const into = joined.size > 0 ? Math.min(...joined) : groups.push(new Set()) - 1;
    for (const other of joined) {
      for (const leg of groups[other]!) {
        groups[into]!.add(leg);
        groupOfLeg.set(leg, into);
      }
      if (other !== into) {
        groups[other]!.clear();
      }
    }
    for (const leg of legs) {
      groups[into]!.add(leg);
      groupOfLeg.set(leg, into);
    }
  }
  return groups
    .filter((group) => group.size > 0)
    .map((group) => wheels.flatMap(({ leg }, index) => (leg !== undefined && group.has(leg) ? [index] : [])));
};

/** A build's drive and weight as every gear reads them. */
interface Bench {
  readonly build: TractionBuild;
  readonly peakTorque: number;
  /** The least torque the engine gives from idle up to its peak: all a grade may ask of it with the clutch closed. */
  readonly closedTorque: number;
  /** The gearbox's output speed for a metre a second of road speed, as `Powertrain` reads it from the driven wheels. */
  readonly outputPerSpeed: number;
  /** Each wheel's load in newtons on grade `rise` while the build speeds up along the ground by `acceleration`. */
  readonly loadsAt: (rise: number, acceleration: number) => readonly number[];
  /** The torque on each wheel's axle, in newton metres, with `torque` from the engine through `ratio` overall. */
  readonly wheelTorques: (ratio: number, torque: number) => readonly number[];
  /**
   * The steady acceleration along the ground on grade `rise` with `torques` on the wheels: the one at which the
   * ground's push on the tyres, less the grade and rolling, speeds the build up at that rate. Ungripped, the tyres hold
   * whatever the torques ask.
   */
  readonly accelerationOn: (rise: number, torques: readonly number[], gripped: boolean) => number;
  /**
   * The share of the ground's speed by which the driven tyres' surface runs ahead of it on grade `rise` with `torques`
   * at `acceleration`: each tyre slips in proportion to the share of its grip it uses, up to its peak slip
   * (`vehicleTyres.ts`, `tyreForce`).
   */
  readonly slipAt: (rise: number, torques: readonly number[], acceleration: number) => number;
}

/** The weight a build's wheels carry: by the lever rule among the wheels that stand, leaned back by pull and grade. */
const loadsOf = ({ massKg, centreOfMass, wheels }: TractionBuild, gravity: number): Bench['loadsAt'] => {
  const standing = standingAtRest(wheels);
  const standers = wheels.flatMap((_, index) => (standing[index] ? [index] : []));
  const ground = Math.min(...wheels.map(({ axle, rollingRadiusMetres }) => axle[1] - rollingRadiusMetres));
  const height = centreOfMass[1] - ground;
  return (rise, acceleration) => {
    const across = 1 / Math.sqrt(1 + rise * rise);
    const weight = massKg * gravity * across;
    // Pulling and climbing lean the weight back on the wheels as a moment about the ground would.
    const back = (height * (acceleration + gravity * rise * across)) / (gravity * across);
    const shares = staticLoadShares(
      standers.map((index) => wheels[index]!.axle),
      [centreOfMass[0], centreOfMass[1], centreOfMass[2] - back],
    );
    return wheels.map((_, index) => (standing[index] ? shares[standers.indexOf(index)]! * weight : 0));
  };
};

const sumOf = (indices: readonly number[], of: readonly number[]): number =>
  indices.reduce((total, index) => total + of[index]!, 0);

const benchOf = (build: TractionBuild, world: TractionWorld): Bench => {
  const { massKg, wheels, drive } = build;
  const { gravity, rollingResistance } = world;
  const { engine, legs } = drive;
  const onLeg = legs.map((_, leg) => wheels.flatMap((wheel, index) => (wheel.leg === leg ? [index] : [])));
  const groups = coupledGroups(build);
  const grouped = new Set(groups.flat());
  const lone = wheels.flatMap((_, index) => (grouped.has(index) ? [] : [index]));
  const peakRevs = peakRevsOf(engine);
  const peakTorque = curveAt(engine.torqueCurve, peakRevs);
  const between = engine.torqueCurve.filter(([revs]) => revs > engine.idleRevs && revs < peakRevs);
  const rates = wheels.map(({ rollingRadiusMetres }) => 1 / rollingRadiusMetres);
  const driven = legs.flatMap((leg, index) => (onLeg[index]!.length > 0 ? [{ ...leg, on: onLeg[index]! }] : []));
  const loadsAt = loadsOf(build, gravity);
  const wheelTorques: Bench['wheelTorques'] = (ratio, torque) =>
    wheels.map(({ leg }) =>
      leg === undefined ? 0 : (legs[leg]!.share * legs[leg]!.finalDrive * ratio * torque) / onLeg[leg]!.length,
    );
  const drivenWheels = driven.flatMap(({ on }) => on);
  /** What each wheel asks of the ground with `torques` at `acceleration`, net of spinning itself up. */
  const askedOf = (torques: readonly number[], acceleration: number): number[] =>
    // A solid disc takes half its mass's worth of the acceleration.
    wheels.map(({ massKg: wheelKg }, index) => torques[index]! * rates[index]! - (wheelKg / 2) * acceleration);
  const accelerationOn: Bench['accelerationOn'] = (rise, torques, gripped) => {
    const held = (massKg * gravity * (rise + rollingResistance)) / Math.sqrt(1 + rise * rise);
    const pushOf = (acceleration: number): number => {
      const loads = loadsAt(rise, acceleration);
      const asked = askedOf(torques, acceleration);
      const grip = wheels.map(({ tyre }, index) =>
        gripped ? tyre.longitudinal.friction * loads[index]! : Number.POSITIVE_INFINITY,
      );
      return (
        lone.reduce((total, index) => total + Math.min(asked[index]!, grip[index]!), 0) +
        groups.reduce((total, group) => total + Math.min(sumOf(group, asked), sumOf(group, grip)), 0)
      );
    };
    const most = wheels.reduce((sum, _, index) => sum + Math.abs(torques[index]! * rates[index]!), 0) / massKg;
    return largestHeld(
      -gravity * (1 + rollingResistance),
      most,
      (acceleration) => pushOf(acceleration) - held >= massKg * acceleration,
    );
  };
  const slipAt: Bench['slipAt'] = (rise, torques, acceleration) => {
    const loads = loadsAt(rise, acceleration);
    const asked = askedOf(torques, acceleration);
    const slips = drivenWheels.map((index) => {
      const { friction, peakSlip } = wheels[index]!.tyre.longitudinal;
      return peakSlip * Math.min(1, Math.max(0, asked[index]! / (friction * loads[index]!)));
    });
    return slips.reduce((sum, slip) => sum + slip, 0) / slips.length;
  };
  return {
    build,
    peakTorque,
    closedTorque: Math.min(
      curveAt(engine.torqueCurve, engine.idleRevs),
      peakTorque,
      ...between.map(([, torque]) => torque),
    ),
    outputPerSpeed:
      driven.reduce((sum, { share, finalDrive, on }) => sum + (share * finalDrive * sumOf(on, rates)) / on.length, 0) /
      driven.reduce((sum, { share }) => sum + share, 0),
    loadsAt,
    wheelTorques,
    accelerationOn,
    slipAt,
  };
};

/** Whether the tyres, not the engine, hold the build to its acceleration on grade `rise` with `torques`. */
const gripBound = ({ accelerationOn }: Bench, rise: number, torques: readonly number[]): boolean =>
  accelerationOn(rise, torques, true) < accelerationOn(rise, torques, false) - GRIP_BOUND;

/** The steepest grade on which the build still makes headway with `torques` on its wheels. */
const steepestAt = ({ accelerationOn }: Bench, torques: readonly number[]): number =>
  largestHeld(0, STEEPEST_SEARCHED, (rise) => accelerationOn(rise, torques, true) >= 0);

const gearOf = (bench: Bench, range: DriveRange, rangeRatio: number, gear: number): GearTraction => {
  const { build, peakTorque, closedTorque, outputPerSpeed, loadsAt, wheelTorques, accelerationOn, slipAt } = bench;
  const { wheels, drive } = build;
  const { engine, gearbox } = drive;
  const ratio = gearbox.ratios[gear - 1]! * rangeRatio;
  const manual = gearbox.shift === 'manual';
  const atPeak = wheelTorques(ratio, peakTorque);
  const launchAcceleration = accelerationOn(0, atPeak, true);
  const launchLoads = loadsAt(0, launchAcceleration);
  const idleSpeed = engine.idleRevs / (REVS_PER_RADIAN * ratio * outputPerSpeed);
  /**
   * Whether the build pulls away from rest up grade `rise`. A manual box's clutch must have the driven wheels turning
   * the engine at idle before it has slipped too long: tyres the engine spins get there at once, and gripping tyres
   * when the build has reached that speed less the share their surface runs ahead.
   */
  const pullsAway = (rise: number): boolean => {
    const acceleration = accelerationOn(rise, atPeak, true);
    if (!manual || gripBound(bench, rise, atPeak)) {
      return acceleration >= 0;
    }
    const speed = idleSpeed - slipAt(rise, atPeak, acceleration) * Math.max(idleSpeed, SLIP_SPEED_FLOOR);
    return acceleration >= 0 && acceleration * gearbox.slipSimSeconds >= speed;
  };
  const startGrade = largestHeld(0, STEEPEST_SEARCHED, pullsAway);
  const closed = wheelTorques(ratio, manual ? closedTorque : peakTorque);
  const holdGrade = steepestAt(bench, closed);
  const gradeability = Math.min(startGrade, holdGrade);
  const clutchBound = manual && startGrade < holdGrade;
  const climbLimit = gripBound(bench, gradeability, clutchBound ? atPeak : closed) ? 'grip' : 'torque';
  return {
    range,
    gear,
    pullNewtons: wheels.reduce((sum, { rollingRadiusMetres }, wheel) => sum + atPeak[wheel]! / rollingRadiusMetres, 0),
    gripNewtons: wheels.reduce(
      (sum, { tyre, leg }, wheel) => sum + (leg === undefined ? 0 : tyre.longitudinal.friction * launchLoads[wheel]!),
      0,
    ),
    launchAcceleration,
    launchLimit: gripBound(bench, 0, atPeak) ? 'grip' : 'torque',
    startGrade,
    holdGrade,
    gradeability,
    gradeLimit: clutchBound ? 'clutch' : climbLimit,
  };
};

/**
 * The prediction for every range and forward gear of a build's drive, the high range first, or none for a build whose
 * drive reaches no wheel. A build is taken to roll on the wheels that stand at rest: a wheel that hangs clear, as a
 * track's rise to its sprocket does, carries no load and puts its torque nowhere.
 */
export const tractionOf = (build: TractionBuild, world: TractionWorld): GearTraction[] => {
  if (build.wheels.every(({ leg }) => leg === undefined)) {
    return [];
  }
  const bench = benchOf(build, world);
  const { gearbox, lowRange } = build.drive;
  const ranges: (readonly [DriveRange, number])[] = [
    ['high', 1],
    ...(lowRange === undefined ? [] : [['low', lowRange] as const]),
  ];
  return ranges.flatMap(([range, rangeRatio]) =>
    gearbox.ratios.map((_, index) => gearOf(bench, range, rangeRatio, index + 1)),
  );
};
