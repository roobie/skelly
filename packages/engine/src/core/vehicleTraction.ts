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
import { mostLoadShares, type RestingWheel, restingLoadShares, standingAtRest } from './vehicleWeight.ts';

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
  /** The road speed at which the gripping wheels turn the engine at its redline, in metres a second. */
  readonly redlineSpeed: number;
  /** The steepest grade it pulls away up from rest, and up every gentler one, as rise over run. */
  readonly startGrade: number;
  /** The steepest grade it keeps climbing once it is rolling, as rise over run. */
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

const sumOf = (indices: readonly number[], of: readonly number[]): number =>
  indices.reduce((total, index) => total + of[index]!, 0);

/**
 * The wheels couplings tie together, as groups of shafts: each shaft the wheels of the legs that every coupling sends
 * the same way. A wheel in no group grips on its own. A coupling nested in another's output locks its own outputs as
 * well, so the group's shafts are the finest its couplings make.
 */
const coupledGroups = ({ drive, wheels }: TractionBuild): readonly (readonly (readonly number[])[])[] => {
  const groupOfLeg = new Map<number, number>();
  const groups: Set<number>[] = [];
  const outputsOfLeg = new Map<number, string[]>();
  drive.couplings.forEach(({ outputs }, coupling) => {
    outputs.forEach((shaftLegs, output) => {
      for (const leg of shaftLegs) {
        outputsOfLeg.set(leg, [...(outputsOfLeg.get(leg) ?? []), `${coupling}.${output}`]);
      }
    });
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
  });
  return groups
    .filter((group) => group.size > 0)
    .map((group) => {
      const shafts = new Map<string, number[]>();
      wheels.forEach(({ leg }, index) => {
        if (leg !== undefined && group.has(leg)) {
          const key = outputsOfLeg.get(leg)!.join(' ');
          shafts.set(key, [...(shafts.get(key) ?? []), index]);
        }
      });
      return [...shafts.values()];
    })
    .filter((shafts) => shafts.length > 0);
};

/**
 * What a group of coupled shafts holds on the ground, `asked` and `grip` per wheel; it pushes what they ask up to that,
 * and the rest spins them. Each shaft's wheels take its torque in fixed parts, so a shaft holds until its weakest wheel
 * lets go, and the coupling moves the rest to the shafts that still hold. Once every shaft has a wheel spinning the
 * coupling has nowhere left to move torque, and each wheel pushes what its own torque and grip give, or what the shafts
 * held at most, whichever is more: a lower bound, since the coupling still evens the spinning shafts out.
 *
 * With `leastAsked`, what each wheel asks at the least where its asks range down from `asked`, it is what the group
 * holds at most anywhere on that range: a shaft holds its most asks by its weakest wheel's grip over its least ask,
 * and without bound where a wheel's ask may fall to nothing.
 */
const groupHolds = (
  shafts: readonly (readonly number[])[],
  asked: readonly number[],
  grip: readonly number[],
  leastAsked: readonly number[] = asked,
): number => {
  const most = shafts.reduce((total, shaft) => {
    const asks = sumOf(shaft, asked);
    const pulling = shaft.filter((index) => asked[index]! > 0);
    if (asks <= 0 || pulling.length === 0) {
      return total + asks;
    }
    if (pulling.some((index) => leastAsked[index]! <= 0)) {
      return Number.POSITIVE_INFINITY;
    }
    return total + asks * Math.min(...pulling.map((index) => grip[index]! / leastAsked[index]!));
  }, 0);
  const alone = shafts.flat().reduce((total, index) => total + Math.min(asked[index]!, grip[index]!), 0);
  return Math.max(most, alone);
};

/** A build's drive and weight as every gear reads them. */
interface Bench {
  readonly build: TractionBuild;
  readonly peakTorque: number;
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
   * How fast the gearbox's output speeds up from rest, as road speed, with `torques` on the wheels: as fast as the
   * build does, and faster where a tyre the torque spins past its grip turns faster than the ground goes by. Over the
   * grades from `low` to `high`, all of which the build keeps climbing, it is a speed-up the output reaches on each of
   * them; on one grade, the speed-up there.
   */
  readonly leastSpinUpOn: (low: number, high: number, torques: readonly number[]) => number;
}

/**
 * Each wheel's load in newtons on the grades from `low` to `high` while the build speeds up along the ground by between
 * `slowest` and `fastest`, none of it backwards: a load no wheel exceeds there, and on one grade at one acceleration the
 * load it carries.
 */
type MostLoads = (low: number, high: number, slowest: number, fastest: number) => readonly number[];

/**
 * The weight a build's wheels carry: by the lever rule among the wheels that stand, leaned back by pull and grade. The
 * lever rule keeps every standing wheel a least share (`vehicleWeight.ts`, `staticLoadShares`), so an axle the lean
 * would lift still grips a little; a build leaned that far is past what its grip and its prediction hold anyway. The
 * weight on the ground is most on the gentlest grade, and the lean grows with the grade and the acceleration, so the
 * centre of mass stays between where the gentlest grade at the least acceleration and the steepest at the most put it
 * (`vehicleWeight.ts`, `mostLoadShares`).
 */
const loadsOf = ({ massKg, centreOfMass, wheels }: TractionBuild, gravity: number): MostLoads => {
  const standing = standingAtRest(wheels);
  const standers = wheels.flatMap((_, index) => (standing[index] ? [index] : []));
  const ground = Math.min(...wheels.map(({ axle, rollingRadiusMetres }) => axle[1] - rollingRadiusMetres));
  const height = centreOfMass[1] - ground;
  const acrossOf = (rise: number): number => 1 / Math.sqrt(1 + rise * rise);
  // Pulling and climbing lean the weight back on the wheels as a moment about the ground would.
  const leanedBy = (rise: number, acceleration: number): Vec3 => {
    const across = acrossOf(rise);
    const back = (height * (acceleration + gravity * rise * across)) / (gravity * across);
    return [centreOfMass[0], centreOfMass[1], centreOfMass[2] - back];
  };
  return (low, high, slowest, fastest) => {
    const weight = massKg * gravity * acrossOf(low);
    const shares = mostLoadShares(
      standers.map((index) => wheels[index]!.axle),
      leanedBy(low, slowest),
      leanedBy(high, fastest),
    );
    return wheels.map((_, index) => (standing[index] ? shares[standers.indexOf(index)]! * weight : 0));
  };
};

const benchOf = (build: TractionBuild, world: TractionWorld): Bench => {
  const { massKg, wheels, drive } = build;
  const { gravity, rollingResistance } = world;
  const { engine, legs } = drive;
  const onLeg = legs.map((_, leg) => wheels.flatMap((wheel, index) => (wheel.leg === leg ? [index] : [])));
  const groups = coupledGroups(build);
  const grouped = new Set(groups.flat(2));
  const standing = standingAtRest(wheels);
  // Rolling holds each standing wheel back by its share of the weight at rest, as the contact models hold its rim, so
  // a wheel spinning past its grip still pushes with all of it.
  const rolling = restingLoadShares(wheels, build.centreOfMass).map((share, index) =>
    standing[index] ? rollingResistance * gravity * share * massKg : 0,
  );
  const lone = wheels.flatMap((_, index) => (grouped.has(index) ? [] : [index]));
  const peakRevs = peakRevsOf(engine);
  const peakTorque = curveAt(engine.torqueCurve, peakRevs);
  const rates = wheels.map(({ rollingRadiusMetres }) => 1 / rollingRadiusMetres);
  const driven = legs.flatMap((leg, index) => (onLeg[index]!.length > 0 ? [{ ...leg, on: onLeg[index]! }] : []));
  const mostLoads = loadsOf(build, gravity);
  const loadsAt: Bench['loadsAt'] = (rise, acceleration) => mostLoads(rise, rise, acceleration, acceleration);
  const outputPerSpeed =
    driven.reduce((sum, { share, finalDrive, on }) => sum + (share * finalDrive * sumOf(on, rates)) / on.length, 0) /
    driven.reduce((sum, { share }) => sum + share, 0);
  const wheelTorques: Bench['wheelTorques'] = (ratio, torque) =>
    wheels.map(({ leg }) =>
      leg === undefined ? 0 : (legs[leg]!.share * legs[leg]!.finalDrive * ratio * torque) / onLeg[leg]!.length,
    );
  /**
   * What each wheel asks of the ground with `torques` at `acceleration`, net of rolling and of spinning itself up with
   * the ground; a wheel that hangs clear does neither.
   */
  const askedOf = (torques: readonly number[], acceleration: number): number[] =>
    // A solid disc takes half its mass's worth of the acceleration.
    wheels.map(
      ({ massKg: wheelKg }, index) =>
        torques[index]! * rates[index]! - (standing[index] ? (wheelKg / 2) * acceleration + rolling[index]! : 0),
    );
  const gripOf = (loads: readonly number[]): number[] =>
    wheels.map(({ tyre }, index) => tyre.longitudinal.friction * loads[index]!);
  const accelerationOn: Bench['accelerationOn'] = (rise, torques, gripped) => {
    const held = (massKg * gravity * rise) / Math.sqrt(1 + rise * rise);
    const pushOf = (acceleration: number): number => {
      const asked = askedOf(torques, acceleration);
      const grip = gripped ? gripOf(loadsAt(rise, acceleration)) : wheels.map(() => Number.POSITIVE_INFINITY);
      return (
        lone.reduce((total, index) => total + Math.min(asked[index]!, grip[index]!), 0) +
        groups.reduce(
          (total, shafts) => total + Math.min(sumOf(shafts.flat(), asked), groupHolds(shafts, asked, grip)),
          0,
        )
      );
    };
    const most = wheels.reduce((sum, _, index) => sum + Math.abs(torques[index]! * rates[index]!), 0) / massKg;
    return largestHeld(
      -gravity * (1 + rollingResistance),
      most,
      (acceleration) => pushOf(acceleration) - held >= massKg * acceleration,
    );
  };
  /**
   * A rim speeds up with the build and, by what its tyre does not pass to the ground over half its mass, past it, so it
   * speeds up the least where the build speeds up the least, the wheel asks the most and the tyre grips the most; a
   * coupled group spins as one, held at most by `groupHolds`. Up a steeper grade the build speeds up the less, as
   * `holdGrade`'s search takes it to, so over a span of grades it speeds up the least on the steepest and asks the least
   * on the gentlest.
   */
  const leastSpinUpOn: Bench['leastSpinUpOn'] = (low, high, torques) => {
    const [fastest, slowest] = [accelerationOn(low, torques, true), accelerationOn(high, torques, true)];
    const [asked, leastAsked] = [askedOf(torques, slowest), askedOf(torques, fastest)];
    const grip = gripOf(mostLoads(low, high, slowest, fastest));
    // A massless wheel with torque to spare spins up at once.
    const spunBy = (spare: number, halfMass: number): number => {
      if (spare <= 0) {
        return 0;
      }
      return halfMass > 0 ? spare / halfMass : Number.POSITIVE_INFINITY;
    };
    const spun = wheels.map(({ massKg: wheelKg }, index) =>
      grouped.has(index) ? 0 : spunBy(asked[index]! - grip[index]!, wheelKg / 2),
    );
    for (const shafts of groups) {
      const group = shafts.flat();
      // A group whose tyres all grip holds what each wheel asks, added in this same order, so rounding leaves it no
      // spare torque to count as wheelspin.
      const spare = sumOf(group, asked) - groupHolds(shafts, asked, grip, leastAsked);
      const halfMass = group.reduce((total, index) => total + wheels[index]!.massKg / 2, 0);
      for (const index of group) {
        spun[index] = spunBy(spare, halfMass);
      }
    }
    return (
      slowest +
      driven.reduce(
        (sum, { share, finalDrive, on }) =>
          sum + (share * finalDrive * on.reduce((total, index) => total + spun[index]! * rates[index]!, 0)) / on.length,
        0,
      ) /
        driven.reduce((sum, { share }) => sum + share, 0) /
        outputPerSpeed
    );
  };
  return {
    build,
    peakTorque,
    outputPerSpeed,
    loadsAt,
    wheelTorques,
    accelerationOn,
    leastSpinUpOn,
  };
};

/** Whether the tyres, not the engine, hold the build to its acceleration on grade `rise` with `torques`. */
const gripBound = ({ accelerationOn }: Bench, rise: number, torques: readonly number[]): boolean =>
  accelerationOn(rise, torques, true) < accelerationOn(rise, torques, false) - GRIP_BOUND;

const gearOf = (bench: Bench, range: DriveRange, rangeRatio: number, gear: number): GearTraction => {
  const { build, peakTorque, outputPerSpeed, loadsAt, wheelTorques, accelerationOn, leastSpinUpOn } = bench;
  const { wheels, drive } = build;
  const { engine, gearbox } = drive;
  const ratio = gearbox.ratios[gear - 1]! * rangeRatio;
  const manual = gearbox.shift === 'manual';
  const atPeak = wheelTorques(ratio, peakTorque);
  const launchAcceleration = accelerationOn(0, atPeak, true);
  const launchLoads = loadsAt(0, launchAcceleration);
  const speedAt = (revs: number): number => revs / (REVS_PER_RADIAN * ratio * outputPerSpeed);
  const idleSpeed = speedAt(engine.idleRevs);
  /**
   * Whether the build keeps climbing grade `rise` at the engine's peak torque. A manual box whose engine the grade lugs
   * down to idle slips its clutch at the peak again until the wheels turn the engine there; it spends its slip only
   * for the moment the wheels turn the engine below idle, and gains it back while they do not.
   */
  const keepsClimbing = (rise: number): boolean => accelerationOn(rise, atPeak, true) >= 0;
  const holdGrade = largestHeld(0, STEEPEST_SEARCHED, keepsClimbing);
  /**
   * The steepest grade a manual box whose clutch may slip for `slipSeconds` pulls away up, and up every gentler one.
   * The clutch must bring the driven wheels to the speed that turns the engine at idle before then, by the build's
   * speed or by tyres the engine spins past their grip. Pulling away up one grade says nothing of a gentler one: the
   * build speeds up less the steeper the grade, but its weight leans from one axle to the other, so its tyres may spin
   * up a grade and not up a gentler one, and their spin may grow more slowly than the build's speed falls. So a span of
   * grades counts as pulled away up only where the output's least speed-up on it is in time; a span short of that is
   * halved, gentler half first, until a grade on it stalls or no double lies between its ends. The least speed-up on a
   * span closes on the speed-up at a grade as the span narrows, so the search settles the grade as finely as
   * `largestHeld` settles its own, and every gentler grade is proven rather than sampled.
   */
  const clutchGrade = (slipSeconds: number): number => {
    const pullsAway = (low: number, high: number): boolean =>
      leastSpinUpOn(low, high, atPeak) * slipSeconds >= idleSpeed;
    /** The steepest grade from `low`, which the build pulls away up, to `high` up to which it pulls away throughout. */
    const steepestFrom = (low: number, high: number): number => {
      if (pullsAway(low, high)) {
        return high;
      }
      const middle = (low + high) / 2;
      if (middle === low || middle === high) {
        return low;
      }
      const reached = steepestFrom(low, middle);
      return reached < middle ? reached : steepestFrom(middle, high);
    };
    return pullsAway(0, 0) ? steepestFrom(0, holdGrade) : 0;
  };
  const startGrade = gearbox.shift === 'manual' ? clutchGrade(gearbox.slipSimSeconds) : holdGrade;
  const gradeability = Math.min(startGrade, holdGrade);
  const clutchBound = manual && startGrade < holdGrade;
  // A climb at its limit pulls with the engine's peak torque, through a slipping clutch while it pulls away or slows.
  const climbLimit = gripBound(bench, gradeability, atPeak) ? 'grip' : 'torque';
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
    redlineSpeed: speedAt(engine.redlineRevs),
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
