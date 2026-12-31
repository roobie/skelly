/**
 * What a build's drive should do by its parts alone, in each range and forward gear: the pull its engine puts on the
 * ground, how hard it pulls away on the level, and the steepest grade it climbs. A contact model that drives the build
 * is held to it by probes (`packages/deadvox/docs/vehicle-feasibility.md`, "Traction probe"), so a handling change that
 * loses or invents drive shows up against the parts rather than against a figure kept from an earlier run.
 *
 * It reads the drive the way `Powertrain` deals it out: each driven wheel's share of the engine's torque is fixed by
 * its leg, and a coupling moves torque to whichever of its outputs grips. A wheel puts on the ground what its torque
 * gives less what spinning it up takes, up to its tyre's friction on the load it carries, and a track's band does so
 * for all its wheels together (`TractionWheel`, `trackSide`); the loads are the lever
 * rule's (`vehicleWeight.ts`, `staticLoadShares`) with the weight moved back by the build's own pull and the grade.
 * It is free of Rapier and uses only exactly rounded arithmetic
 * (`packages/deadvox/docs/decisions/0008-deterministic-world.md`, "Decision"): a grade is its rise over its run.
 */
import type { VehicleTyre } from './schema.ts';
import {
  type CoupledOutput,
  curveAt,
  type DrivePlan,
  type DriveRange,
  peakRevsOf,
  REVS_PER_RADIAN,
  type SelectedCoupling,
} from './vehicleDriveline.ts';
import { mostLoadShares, type RestingWheel, restingLoadShares, standingAtRest } from './vehicleWeight.ts';

type Vec3 = readonly [number, number, number];

/** A wheel as the drive's prediction reads it; a wheel no leg drives only rolls, and is spun up by the ground. */
export interface TractionWheel extends RestingWheel {
  readonly massKg: number;
  readonly tyre: VehicleTyre;
  /** The index in `DrivePlan.legs` of the leg that drives it, if any. */
  readonly leg: number | undefined;
  /**
   * For a wheel in a track, the track's side of the build; wheels of one side turn with one band. A band turns its
   * wheels as one and passes all their drive to the ground through those of them that stand, each up to its own grip
   * (`vehicleWheel.ts`, `bandStep`).
   */
  readonly trackSide?: number;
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
  /**
   * Whether it pulls away from rest up grade `rise` and keeps climbing, whatever it does up gentler ones: a manual box
   * may stall up a band of grades past `startGrade` and pull away again up steeper ones, on which its tyres spin.
   */
  readonly pullsAwayUp: (rise: number) => boolean;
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
 * The wheels couplings tie together as the build comes, its factory locks engaged, as groups of shafts: each shaft the
 * wheels that every coupling sends the same way. A wheel in no group grips on its own. A coupling nested in another's
 * output locks its own outputs as well, so the group's shafts are the finest its couplings make.
 */
const coupledGroups = ({ drive, wheels }: TractionBuild): readonly (readonly (readonly number[])[])[] => {
  const { locks } = drive;
  const couplings: readonly SelectedCoupling[] =
    locks?.steps.find(({ role }) => role === locks.factory)?.couplings ?? drive.couplings;
  /** Whether `output` turns the wheel at `index`: a locked axle's output is one of its ends. */
  const turns = (output: CoupledOutput, index: number): boolean => {
    const { leg } = wheels[index]!;
    if (leg === undefined) {
      return false;
    }
    return 'leg' in output ? output.leg === leg && locks?.ends[index] === output.end : output.includes(leg);
  };
  const groupOfWheel = new Map<number, number>();
  const groups: Set<number>[] = [];
  const outputsOfWheel = new Map<number, string[]>();
  couplings.forEach(({ outputs }, coupling) => {
    const turned = outputs.map((output) => wheels.flatMap((_, index) => (turns(output, index) ? [index] : [])));
    turned.forEach((shaft, output) => {
      for (const index of shaft) {
        outputsOfWheel.set(index, [...(outputsOfWheel.get(index) ?? []), `${coupling}.${output}`]);
      }
    });
    const members = turned.flat();
    const joined = new Set(members.flatMap((index) => groupOfWheel.get(index) ?? []));
    const into = joined.size > 0 ? Math.min(...joined) : groups.push(new Set()) - 1;
    for (const other of joined) {
      for (const index of groups[other]!) {
        groups[into]!.add(index);
        groupOfWheel.set(index, into);
      }
      if (other !== into) {
        groups[other]!.clear();
      }
    }
    for (const index of members) {
      groups[into]!.add(index);
      groupOfWheel.set(index, into);
    }
  });
  return groups
    .filter((group) => group.size > 0)
    .map((group) => {
      const shafts = new Map<string, number[]>();
      wheels.forEach((_, index) => {
        if (group.has(index)) {
          const key = outputsOfWheel.get(index)!.join(' ');
          shafts.set(key, [...(shafts.get(key) ?? []), index]);
        }
      });
      return [...shafts.values()];
    });
};

/** How far apart, as a share, two coupled shafts' gearing may be and still count as one. */
const GEARING_TIE = 1e-9;

/**
 * Each wheel's push on the ground for a newton metre on its coupled shaft. A torque on the shaft reaches each wheel by
 * its leg's share of the shaft and its final drive, as `couplingsOf` deals it.
 */
const pushesOf = ({ wheels, drive }: TractionBuild, shaft: readonly number[]): number[] => {
  const legsOn = [...new Set(shaft.map((index) => wheels[index]!.leg!))];
  const shares = legsOn.reduce((sum, leg) => sum + drive.legs[leg]!.share, 0);
  return shaft.map((index) => {
    const { leg, rollingRadiusMetres } = wheels[index]!;
    const { share, finalDrive } = drive.legs[leg!]!;
    const onLeg = shaft.filter((other) => wheels[other]!.leg === leg).length;
    return shares > 0 ? (share / shares) * (finalDrive / onLeg / rollingRadiusMetres) : 0;
  });
};

/**
 * A coupled shaft's gearing: its push on the ground for a newton metre on it, which is also its speed for a metre a
 * second of the road's.
 */
const gearingOf = (build: TractionBuild, shaft: readonly number[]): number =>
  pushesOf(build, shaft).reduce((sum, push) => sum + push, 0);

/** Each coupled wheel's part of its shaft's push, the shafts' torque aside, in a group's shafts' order. */
const partsOf = (build: TractionBuild, shafts: readonly (readonly number[])[]): Map<number, number> =>
  new Map(
    shafts.flatMap((shaft) => {
      const pushes = pushesOf(build, shaft);
      const gearing = pushes.reduce((sum, push) => sum + push, 0);
      return shaft.map((index, at) => [index, gearing > 0 ? pushes[at]! / gearing : 0] as const);
    }),
  );

/**
 * Whether a coupling's outputs are geared unlike, so it winds up: it turns them at one speed while their wheels would
 * roll at different ones, and the tyres fight each other. What that leaves the build with is settled by the tyres'
 * slip below their grip and how the build creeps, which the prediction leaves out, so it predicts nothing for it.
 */
const windsUp = (build: TractionBuild): boolean =>
  coupledGroups(build).some((shafts) => {
    const gearings = shafts.map((shaft) => gearingOf(build, shaft));
    return Math.max(...gearings) > Math.min(...gearings) * (1 + GEARING_TIE);
  });

/** A coupled wheel as `groupDrive` reads it. */
interface CoupledWheel {
  /** Its part of its shaft's push, from `partsOf`. */
  readonly part: number;
  /** The push on its shaft at which its tyre lets go: the push it holds, its grip, and its losses, over its part. */
  readonly letsGo: number;
  /** Its spin-up for each newton of shaft push past `letsGo`, as speed at the rim, each second, per its part. */
  readonly spinPer: number;
}

/**
 * The push on one coupled shaft at which its wheels speed up, on average by their parts, `spin` faster than the ground
 * goes by: each wheel past `letsGo` spends the rest of its part on its own rim. A massless wheel spends none, so the
 * shaft takes no more push once it lets go.
 */
const shaftPushAt = (wheels: readonly CoupledWheel[], spin: number): number => {
  const pulling = wheels.filter(({ part }) => part > 0).toSorted((one, other) => one.letsGo - other.letsGo);
  let [push, spun, slope] = [pulling[0]?.letsGo ?? 0, 0, 0];
  for (const [at, { spinPer }] of pulling.entries()) {
    slope += spinPer;
    if (slope === Number.POSITIVE_INFINITY) {
      return push;
    }
    const next = pulling[at + 1]?.letsGo ?? Number.POSITIVE_INFINITY;
    if (spun + slope * (next - push) >= spin) {
      return push + (spin - spun) / slope;
    }
    spun += slope * (next - push);
    push = next;
  }
  return push;
};

/** The spins at which a shaft's next wheel lets go: where its push for a spin bends. */
const shaftBends = (wheels: readonly CoupledWheel[]): number[] => {
  const pulling = wheels.filter(({ part }) => part > 0).toSorted((one, other) => one.letsGo - other.letsGo);
  const bends: number[] = [];
  let [spun, slope] = [0, 0];
  for (const [at, { spinPer }] of pulling.entries()) {
    slope += spinPer;
    const next = pulling[at + 1]?.letsGo;
    if (slope === Number.POSITIVE_INFINITY || next === undefined) {
      break;
    }
    spun += slope * (next - pulling[at]!.letsGo);
    bends.push(spun);
  }
  return bends;
};

/**
 * The spin at which the shafts take `whole` between them, or none where they cannot, as when every shaft's spinning
 * wheel is massless. Each shaft's push grows in straight runs between its bends, so the sum does too.
 */
const spinFor = (read: readonly (readonly CoupledWheel[])[], whole: number): number | undefined => {
  const total = (spin: number) => read.reduce((sum, wheels) => sum + shaftPushAt(wheels, spin), 0);
  const bends = [0, ...new Set(read.flatMap(shaftBends))].toSorted((one, other) => one - other);
  bends.push(bends.at(-1)! + 1);
  let [low, lowTotal] = [0, total(0)];
  for (const high of bends.slice(1)) {
    const highTotal = total(high);
    if (highTotal >= whole) {
      return low + ((whole - lowTotal) * (high - low)) / (highTotal - lowTotal);
    }
    [low, lowTotal] = [high, highTotal];
  }
  // Past the last bend each shaft grows straight on, by what it grew over the last run.
  const [last, before] = [bends.at(-1)!, bends.at(-2)!];
  const rate = (total(last) - total(before)) / (last - before);
  return rate > 0 ? last + (whole - total(last)) / rate : undefined;
};

/** What a group of coupled shafts does with its drive; see `groupDrive`. */
interface GroupDrive {
  /** The push on the ground, in newtons. */
  readonly push: number;
  /** Each wheel's speed-up at the rim beyond the ground's, by index. */
  readonly spin: ReadonlyMap<number, number>;
}

/**
 * What a group of coupled shafts pushes the ground with, from `driven`, each wheel's push from its drive torque alone,
 * `asked`, that less its rolling and its own spin-up, `grip`, and `halfMass`, half each wheel's mass, what its rim
 * spins up against; `parts` is `partsOf`. The coupling's outputs are geared alike (`windsUp`), so moving push between
 * them moves their torque in proportion, and it moves the drive's push, not what is left of it after the losses: a
 * shaft whose share of the drive does not cover its rolling still takes what another cannot hold. Each shaft's wheels
 * take its push in fixed parts, so a shaft holds until its weakest wheel lets go. Once every shaft has a wheel spinning,
 * the coupling turns them at one speed, so the drive settles where the shafts spin up alike, whatever its first split.
 */
const groupDrive = (
  shafts: readonly (readonly number[])[],
  parts: ReadonlyMap<number, number>,
  { driven, asked, grip, halfMass }: Readonly<Record<'driven' | 'asked' | 'grip' | 'halfMass', readonly number[]>>,
): GroupDrive => {
  const all = shafts.flat();
  const lost = (index: number) => driven[index]! - asked[index]!;
  const whole = sumOf(all, driven);
  const losses = all.reduce((total, index) => total + lost(index), 0);
  const read = shafts.map((shaft) =>
    shaft.map((index): CoupledWheel => {
      const part = parts.get(index)!;
      return {
        part,
        letsGo: part > 0 ? (grip[index]! + lost(index)) / part : Number.POSITIVE_INFINITY,
        spinPer: halfMass[index]! > 0 ? (part * part) / halfMass[index]! : Number.POSITIVE_INFINITY,
      };
    }),
  );
  const holds = read.reduce((total, wheels) => total + shaftPushAt(wheels, 0), 0);
  if (whole <= holds) {
    return { push: whole - losses, spin: new Map() };
  }
  // None where the shafts cannot take the drive, as when each spins a massless wheel: they spin without end.
  const spin = spinFor(read, whole) ?? Number.POSITIVE_INFINITY;
  const spins = new Map<number, number>();
  let push = 0;
  shafts.forEach((shaft, at) => {
    const shaftPush = shaftPushAt(read[at]!, spin);
    const free: number[] = [];
    let [freeParts, spun] = [0, 0];
    shaft.forEach((index, wheel) => {
      const { part, letsGo } = read[at]![wheel]!;
      const letGo = part > 0 && shaftPush >= letsGo;
      push += letGo ? grip[index]! : part * shaftPush - lost(index);
      if (letGo && halfMass[index] === 0) {
        free.push(index);
        freeParts += part;
      } else {
        const wheelSpin = letGo ? (part * (shaftPush - letsGo)) / halfMass[index]! : 0;
        spins.set(index, wheelSpin);
        spun += part * wheelSpin;
      }
    });
    // A massless wheel that has let go takes none of the push, so it spins as the shaft's speed asks of it.
    for (const index of free) {
      spins.set(index, Math.max(0, spin - spun) / freeParts);
    }
  });
  return { push, spin: spins };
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
  const sides = [...new Set(wheels.flatMap(({ trackSide }) => (trackSide === undefined ? [] : [trackSide])))];
  const bands = sides.map((side) => wheels.flatMap(({ trackSide }, index) => (trackSide === side ? [index] : [])));
  const bandOf = wheels.map((_, index) => bands.find((members) => members.includes(index)));
  /**
   * Per-wheel `values` with each band's summed onto its first wheel and none left on the others, so a band pushes,
   * grips and spins up as the one wheel it turns as. It holds because a track's sprocket drives its whole band, so
   * every wheel of a band is on one leg and one coupled shaft.
   */
  const pooled = (values: readonly number[]): number[] =>
    values.map((value, index) => {
      const band = bandOf[index];
      if (!band) {
        return value;
      }
      return band[0] === index ? sumOf(band, values) : 0;
    });
  /** Per-wheel `values` read from each band's first wheel for all of its wheels, which turn at one speed. */
  const spread = (values: readonly number[]): number[] =>
    values.map((_, index) => values[bandOf[index]?.[0] ?? index]!);
  const groupParts = groups.map((shafts) => {
    const parts = partsOf(build, shafts);
    const all = pooled(wheels.map((_, index) => parts.get(index) ?? 0));
    return new Map([...parts.keys()].map((index) => [index, all[index]!] as const));
  });
  // Rolling holds each standing wheel back by its share of the weight at rest, as the contact models hold its rim, so
  // a wheel spinning past its grip still pushes with all of it.
  const rolling = restingLoadShares(wheels, build.centreOfMass).map((share, index) =>
    standing[index] ? rollingResistance * gravity * share * massKg : 0,
  );
  const lone = wheels.flatMap((_, index) => (grouped.has(index) ? [] : [index]));
  const peakRevs = peakRevsOf(engine);
  const peakTorque = curveAt(engine.torqueCurve, peakRevs);
  const rates = wheels.map(({ rollingRadiusMetres }) => 1 / rollingRadiusMetres);
  const halfMass = pooled(wheels.map(({ massKg: wheelKg }) => wheelKg / 2));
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
   * the ground, a band's on its first wheel (`pooled`); a lone wheel that hangs clear does neither, and one of a band
   * that hangs clear spins up with its band.
   */
  const askedOf = (torques: readonly number[], acceleration: number): number[] =>
    pooled(
      // A solid disc takes half its mass's worth of the acceleration.
      wheels.map(
        ({ massKg: wheelKg }, index) =>
          torques[index]! * rates[index]! -
          (standing[index] || bandOf[index] ? (wheelKg / 2) * acceleration : 0) -
          rolling[index]!,
      ),
    );
  /** What each wheel's tyre holds on `loads`, a band's on its first wheel (`pooled`). */
  const gripOf = (loads: readonly number[]): number[] =>
    pooled(wheels.map(({ tyre }, index) => tyre.longitudinal.friction * loads[index]!));
  const accelerationOn: Bench['accelerationOn'] = (rise, torques, gripped) => {
    const held = (massKg * gravity * rise) / Math.sqrt(1 + rise * rise);
    const drivePush = pooled(torques.map((torque, index) => torque * rates[index]!));
    const pushOf = (acceleration: number): number => {
      const asked = askedOf(torques, acceleration);
      const grip = gripped ? gripOf(loadsAt(rise, acceleration)) : wheels.map(() => Number.POSITIVE_INFINITY);
      return (
        lone.reduce((total, index) => total + Math.min(asked[index]!, grip[index]!), 0) +
        groups.reduce(
          (total, shafts, at) =>
            total + groupDrive(shafts, groupParts[at]!, { driven: drivePush, asked, grip, halfMass }).push,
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
   * speeds up the least where the build speeds up the least and the tyre grips the most. A coupled group shares its
   * spin out as `groupDrive` settles it, and its shafts speed up the less the more their tyres grip and the slower the
   * build speeds up, since both leave each tyre holding more of the drive. Up a steeper grade the build speeds up the
   * less, as `holdGrade`'s search takes it to, so over a span of grades it speeds up the least on the steepest.
   */
  const leastSpinUpOn: Bench['leastSpinUpOn'] = (low, high, torques) => {
    const [fastest, slowest] = [accelerationOn(low, torques, true), accelerationOn(high, torques, true)];
    const asked = askedOf(torques, slowest);
    const grip = gripOf(mostLoads(low, high, slowest, fastest));
    // A massless wheel with torque to spare spins up at once.
    const spunBy = (spare: number, halfKg: number): number => {
      if (spare <= 0) {
        return 0;
      }
      return halfKg > 0 ? spare / halfKg : Number.POSITIVE_INFINITY;
    };
    const pooledSpin = wheels.map((_, index) =>
      grouped.has(index) ? 0 : spunBy(asked[index]! - grip[index]!, halfMass[index]!),
    );
    const drivePush = pooled(torques.map((torque, index) => torque * rates[index]!));
    groups.forEach((shafts, at) => {
      const { spin } = groupDrive(shafts, groupParts[at]!, { driven: drivePush, asked, grip, halfMass });
      for (const [index, wheelSpin] of spin) {
        pooledSpin[index] = wheelSpin;
      }
    });
    const spun = spread(pooledSpin);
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
  // A build whose drive turns a wheel has a box, and only such a build is predicted (`tractionOf`).
  const { engine } = drive;
  const gearbox = drive.gearbox!;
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
  // On one grade the least speed-up is the speed-up there.
  const pullsAwayUp = (rise: number): boolean =>
    keepsClimbing(rise) &&
    (gearbox.shift !== 'manual' || leastSpinUpOn(rise, rise, atPeak) * gearbox.slipSimSeconds >= idleSpeed);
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
    pullsAwayUp,
  };
};

/**
 * The prediction for every range and forward gear of a build's drive, the high range first, or none for a build whose
 * drive reaches no wheel or whose coupling winds up (`windsUp`). With its outputs geared alike, a coupling that moves
 * push between them moves their torque in proportion, which is how `couplingsOf` moves it. A build is taken to roll on
 * the wheels that stand at rest: a wheel that hangs clear carries no load, and puts its torque nowhere unless a track's
 * band, which a sprocket that hangs clear drives, carries it to the wheels that stand.
 */
export const tractionOf = (build: TractionBuild, world: TractionWorld): GearTraction[] => {
  if (build.wheels.every(({ leg }) => leg === undefined) || windsUp(build)) {
    return [];
  }
  const bench = benchOf(build, world);
  const { gearbox, lowRange } = build.drive;
  const ranges: (readonly [DriveRange, number])[] = [
    ['high', 1],
    ...(lowRange === undefined ? [] : [['low', lowRange] as const]),
  ];
  return ranges.flatMap(([range, rangeRatio]) =>
    gearbox!.ratios.map((_, index) => gearOf(bench, range, rangeRatio, index + 1)),
  );
};
