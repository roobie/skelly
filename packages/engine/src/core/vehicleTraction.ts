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
import { type RestingWheel, restingLoadShares, standingAtRest, staticLoadShares } from './vehicleWeight.ts';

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

const sumOf = (indices: readonly number[], of: readonly number[]): number =>
  indices.reduce((total, index) => total + of[index]!, 0);

/**
 * A wheel on a coupled shaft: a torque on the shaft reaches it times `gain`, by its leg's share of the shaft and its
 * final drive, as `couplingsOf` deals it.
 */
interface ShaftWheel {
  readonly index: number;
  readonly gain: number;
}

/**
 * The wheels couplings tie together, as groups of shafts: each shaft the wheels of the legs that every coupling sends
 * the same way. A wheel in no group grips on its own. A coupling nested in another's output locks its own outputs as
 * well, so the group's shafts are the finest its couplings make.
 */
const coupledGroups = ({ drive, wheels }: TractionBuild): readonly (readonly (readonly ShaftWheel[])[])[] => {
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
      return [...shafts.values()].map((shaft) => {
        const legsOn = [...new Set(shaft.map((index) => wheels[index]!.leg!))];
        const shares = legsOn.reduce((sum, leg) => sum + drive.legs[leg]!.share, 0);
        return shaft.map((index): ShaftWheel => {
          const leg = wheels[index]!.leg!;
          const { share, finalDrive } = drive.legs[leg]!;
          const onLeg = shaft.filter((other) => wheels[other]!.leg === leg).length;
          return { index, gain: shares > 0 ? ((share / shares) * finalDrive) / onLeg : 0 };
        });
      });
    })
    .filter((shafts) => shafts.length > 0);
};

/** How near the highest a shaft's push for its torque must be to share the lead of its group. */
const LEAD_TIE = 1e-9;

/** What a group of coupled shafts does with the torque the drive deals it; see `groupDrive`. */
interface GroupDrive {
  /** The push on the ground, in newtons. */
  readonly push: number;
  /** The push the group's torque would add were its tyres to hold, which spins its wheels up instead, in newtons. */
  readonly spare: number;
  /** Each shaft's push for its torque over the leading shaft's: how much faster than the ground its wheels turn. */
  readonly behind: readonly number[];
}

/**
 * Each coupled shaft's torque as the drive deals it, from its wheels' `torques`, and its push for a newton metre on it,
 * from `rates`, each wheel's push for a newton metre on that wheel.
 */
const shaftTorques = (
  shafts: readonly (readonly ShaftWheel[])[],
  torques: readonly number[],
  rates: readonly number[],
) =>
  shafts.map((wheels) => {
    const gains = wheels.reduce((sum, { gain }) => sum + gain, 0);
    return {
      dealt: gains > 0 ? wheels.reduce((sum, { index }) => sum + torques[index]!, 0) / gains : 0,
      perTorque: wheels.reduce((sum, { index, gain }) => sum + gain * rates[index]!, 0),
    };
  });

/** The most a group's torque pushes with, all of it on its leading shafts and nothing lost, in newtons. */
const groupCeiling = (
  shafts: readonly (readonly ShaftWheel[])[],
  torques: readonly number[],
  rates: readonly number[],
): number => {
  const read = shaftTorques(shafts, torques, rates);
  return (
    Math.max(...read.map(({ perTorque }) => perTorque)) * Math.abs(read.reduce((sum, { dealt }) => sum + dealt, 0))
  );
};

/** Per wheel: its drive torque, what it asks of the ground with it, its tyre's grip and its push for a newton metre. */
interface WheelsAsking {
  readonly torques: readonly number[];
  readonly asked: readonly number[];
  readonly grip: readonly number[];
  readonly rates: readonly number[];
}

/**
 * What a group of coupled shafts pushes the ground with, given each wheel's drive `torques`, what it `asked` of the
 * ground with them and its tyre's `grip`, and `rates`, each wheel's push for a newton metre. The coupling keeps the
 * torque that feeds the group, as `couplingsOf` does, and turns its shafts at one speed. A shaft's push for its torque
 * is also its speed for the road's, so the shafts that lead in it set the speed while they grip, and every other shaft
 * is turned faster than its wheels roll, spinning a tyre at its grip. A shaft holds until its weakest wheel lets go,
 * since its wheels take its torque in fixed parts, and the leading shafts take what the others leave. Once they too
 * have a wheel spinning, each wheel pushes what its own torque and grip give, or what the shafts held at most,
 * whichever is more: a lower bound, since the coupling still evens the spinning shafts out.
 */
const groupDrive = (
  shafts: readonly (readonly ShaftWheel[])[],
  { torques, asked, grip, rates }: WheelsAsking,
): GroupDrive => {
  const all = shafts.flat().map(({ index }) => index);
  const whole = sumOf(all, asked);
  const read = shaftTorques(shafts, torques, rates).map(({ dealt, perTorque }, at) => {
    const wheels = shafts[at]!;
    const losses =
      perTorque * dealt -
      sumOf(
        wheels.map(({ index }) => index),
        asked,
      );
    const pulling = wheels.filter(({ gain }) => gain > 0);
    const holds =
      pulling.length === 0
        ? 0
        : Math.min(
            ...pulling.map(
              ({ index, gain }) =>
                (grip[index]! + torques[index]! * rates[index]! - asked[index]!) / (gain * rates[index]!),
            ),
          );
    return { dealt, perTorque, losses, holds };
  });
  const lead = Math.max(...read.map(({ perTorque }) => perTorque));
  const leading = read.map(({ perTorque }) => perTorque >= lead * (1 - LEAD_TIE));
  const behind = read.map(({ perTorque }, at) => (leading[at] || perTorque <= 0 ? 1 : lead / perTorque));
  if (all.every((index) => grip[index] === Number.POSITIVE_INFINITY)) {
    return { push: whole, spare: 0, behind: shafts.map(() => 1) };
  }
  const fed = read.reduce((sum, { dealt }) => sum + dealt, 0);
  const pushAt = (shaft: (typeof read)[number], torque: number) => shaft.perTorque * torque - shaft.losses;
  const left = fed - read.reduce((sum, { holds }, at) => sum + (leading[at] ? 0 : holds), 0);
  const leadHolds = read.reduce((sum, { holds }, at) => sum + (leading[at] ? holds : 0), 0);
  const trailing = read.reduce((sum, shaft, at) => sum + (leading[at] ? 0 : pushAt(shaft, shaft.holds)), 0);
  if (left <= leadHolds) {
    const leadLosses = read.reduce((sum, shaft, at) => sum + (leading[at] ? shaft.losses : 0), 0);
    return { push: trailing + lead * left - leadLosses, spare: 0, behind };
  }
  const most = read.reduce((sum, shaft) => sum + pushAt(shaft, shaft.holds), 0);
  const alone = all.reduce((total, index) => total + Math.min(asked[index]!, grip[index]!), 0);
  const push = Math.max(most, alone);
  const losses = read.reduce((sum, shaft) => sum + shaft.losses, 0);
  return { push, spare: Math.max(0, lead * fed - losses - push), behind };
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
   * How fast the gearbox's output speeds up, as road speed, on grade `rise` with `torques` on the wheels while the build
   * speeds up by `acceleration`: a tyre the torque spins past its grip turns faster than the ground goes by.
   */
  readonly spinUpOn: (rise: number, torques: readonly number[], acceleration: number) => number;
}

/**
 * The weight a build's wheels carry: by the lever rule among the wheels that stand, leaned back by pull and grade. The
 * lever rule keeps every standing wheel a least share (`vehicleWeight.ts`, `staticLoadShares`), so an axle the lean
 * would lift still grips a little; a build leaned that far is past what its grip and its prediction hold anyway.
 */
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

const benchOf = (build: TractionBuild, world: TractionWorld): Bench => {
  const { massKg, wheels, drive } = build;
  const { gravity, rollingResistance } = world;
  const { engine, legs } = drive;
  const onLeg = legs.map((_, leg) => wheels.flatMap((wheel, index) => (wheel.leg === leg ? [index] : [])));
  const groups = coupledGroups(build);
  const grouped = new Set(groups.flat(2).map(({ index }) => index));
  const standing = standingAtRest(wheels);
  // Rolling holds each standing wheel back by its share of the weight at rest, as the contact models hold its rim, so
  // a wheel spinning past its grip still pushes with all of it.
  const rolling = restingLoadShares(wheels, build.centreOfMass).map((share, index) =>
    standing[index] ? rollingResistance * gravity * share * massKg : 0,
  );
  const lone = wheels.flatMap((_, index) => (grouped.has(index) ? [] : [index]));
  const peakRevs = peakRevsOf(engine);
  const peakTorque = curveAt(engine.torqueCurve, peakRevs);
  const between = engine.torqueCurve.filter(([revs]) => revs > engine.idleRevs && revs < peakRevs);
  const rates = wheels.map(({ rollingRadiusMetres }) => 1 / rollingRadiusMetres);
  const driven = legs.flatMap((leg, index) => (onLeg[index]!.length > 0 ? [{ ...leg, on: onLeg[index]! }] : []));
  const loadsAt = loadsOf(build, gravity);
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
  const gripOn = (rise: number, acceleration: number): number[] => {
    const loads = loadsAt(rise, acceleration);
    return wheels.map(({ tyre }, index) => tyre.longitudinal.friction * loads[index]!);
  };
  const accelerationOn: Bench['accelerationOn'] = (rise, torques, gripped) => {
    const held = (massKg * gravity * rise) / Math.sqrt(1 + rise * rise);
    const pushOf = (acceleration: number): number => {
      const asked = askedOf(torques, acceleration);
      const grip = gripped ? gripOn(rise, acceleration) : wheels.map(() => Number.POSITIVE_INFINITY);
      return (
        lone.reduce((total, index) => total + Math.min(asked[index]!, grip[index]!), 0) +
        groups.reduce((total, shafts) => total + groupDrive(shafts, { torques, asked, grip, rates }).push, 0)
      );
    };
    const most =
      (lone.reduce((sum, index) => sum + Math.abs(torques[index]! * rates[index]!), 0) +
        groups.reduce((sum, shafts) => sum + groupCeiling(shafts, torques, rates), 0)) /
      massKg;
    return largestHeld(
      -gravity * (1 + rollingResistance),
      most,
      (acceleration) => pushOf(acceleration) - held >= massKg * acceleration,
    );
  };
  const spinUpOn: Bench['spinUpOn'] = (rise, torques, acceleration) => {
    const asked = askedOf(torques, acceleration);
    const grip = gripOn(rise, acceleration);
    // A solid disc's rim speeds up by what its tyre does not pass to the ground over half its mass; a coupled group
    // spins as one, its trailing shafts' wheels the faster. A massless wheel with torque to spare spins up at once.
    const spunBy = (spare: number, halfMass: number): number => {
      if (spare <= 0) {
        return 0;
      }
      return halfMass > 0 ? spare / halfMass : Number.POSITIVE_INFINITY;
    };
    const surface = wheels.map(({ massKg: wheelKg }, index) =>
      grouped.has(index) ? acceleration : acceleration + spunBy(asked[index]! - grip[index]!, wheelKg / 2),
    );
    for (const shafts of groups) {
      const { spare, behind } = groupDrive(shafts, { torques, asked, grip, rates });
      const halfMass = shafts.flat().reduce((total, { index }) => total + wheels[index]!.massKg / 2, 0);
      shafts.forEach((shaft, at) => {
        for (const { index } of shaft) {
          surface[index] = (acceleration + spunBy(spare, halfMass)) * behind[at]!;
        }
      });
    }
    return (
      driven.reduce(
        (sum, { share, finalDrive, on }) =>
          sum +
          (share * finalDrive * on.reduce((total, index) => total + surface[index]! * rates[index]!, 0)) / on.length,
        0,
      ) /
      driven.reduce((sum, { share }) => sum + share, 0) /
      outputPerSpeed
    );
  };
  return {
    build,
    peakTorque,
    closedTorque: Math.min(
      curveAt(engine.torqueCurve, engine.idleRevs),
      peakTorque,
      ...between.map(([, torque]) => torque),
    ),
    outputPerSpeed,
    loadsAt,
    wheelTorques,
    accelerationOn,
    spinUpOn,
  };
};

/** Whether the tyres, not the engine, hold the build to its acceleration on grade `rise` with `torques`. */
const gripBound = ({ accelerationOn }: Bench, rise: number, torques: readonly number[]): boolean =>
  accelerationOn(rise, torques, true) < accelerationOn(rise, torques, false) - GRIP_BOUND;

const gearOf = (bench: Bench, range: DriveRange, rangeRatio: number, gear: number): GearTraction => {
  const { build, peakTorque, closedTorque, outputPerSpeed, loadsAt, wheelTorques, accelerationOn, spinUpOn } = bench;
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
   * Whether the build pulls away from rest up grade `rise`. A manual box's clutch must bring the driven wheels to the
   * speed that turns the engine at idle before it has slipped too long, by the build's speed or by spinning its tyres.
   */
  const pullsAway = (rise: number): boolean => {
    const acceleration = accelerationOn(rise, atPeak, true);
    return acceleration >= 0 && (!manual || spinUpOn(rise, atPeak, acceleration) * gearbox.slipSimSeconds >= idleSpeed);
  };
  const startGrade = largestHeld(0, STEEPEST_SEARCHED, pullsAway);
  const closed = wheelTorques(ratio, manual ? closedTorque : peakTorque);
  /**
   * Whether the build keeps climbing grade `rise`. A manual box that cannot hold the grade with its clutch closed slows
   * below idle speed, where its clutch slips at the engine's peak torque again; it gains as much slip back as it spends
   * while the closed clutch loses speed no faster than the slipping one gains it.
   */
  const keepsClimbing = (rise: number): boolean =>
    manual
      ? accelerationOn(rise, atPeak, true) + Math.min(0, accelerationOn(rise, closed, true)) >= 0
      : accelerationOn(rise, atPeak, true) >= 0;
  const holdGrade = largestHeld(0, STEEPEST_SEARCHED, keepsClimbing);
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
