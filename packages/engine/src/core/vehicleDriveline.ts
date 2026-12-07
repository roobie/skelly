/**
 * A vehicle's driveline: where the engine's drive goes and what the wheels get of it. The links content gives a build
 * (`drive` on its fittings) say which wheels the engine drives, and the parts' own data (`vehicle.engine`, `gearbox`,
 * `finalDrive`, `split` and `coupled`) say how: an engine's torque curve, the gears an automatic box picks from it, the
 * final drive of each axle, and how a part that divides the drive shares it. A contact model measures how fast each wheel turns; this
 * says what torque each wheel is driven with. It is free of Rapier and uses only exactly rounded arithmetic
 * (`packages/deadvox/docs/decisions/0008-deterministic-world.md`, "Decision").
 */
import type { VehicleEngine, VehicleGearbox } from './schema.ts';
import type { PlacedFitting } from './vehicleBlueprint.ts';
import { restingOn } from './vehicleSuspension.ts';

/** The output of a part with a final drive that goes to the wheels it carries, as against the fittings fed from it. */
const OWN_WHEELS = 'wheels';

type DriveFitting = Pick<
  PlacedFitting,
  'id' | 'supportedBy' | 'engine' | 'gearbox' | 'finalDrive' | 'split' | 'coupled' | 'drive'
>;

/** One part with a final drive that the engine's drive reaches, and what it passes to the wheels it carries. */
export interface DriveLeg {
  readonly fittingId: string;
  /** The share of the gearbox's output torque it receives. */
  readonly share: number;
  readonly finalDrive: number;
  /** The fitting itself and everything resting on it: the wheels it drives are those among them. */
  readonly carries: ReadonlySet<string>;
}

/**
 * The outputs of a part that turns them together, each as the legs its drive reaches by index in `DrivePlan.legs`. A
 * coupled part fed alone from an output of another, directly or through shafts that only carry the drive on, turns
 * with that output, so its outputs are outputs of the one coupling. Two couplings nested instead would work against
 * each other: the outer shares its output's torque by fixed gains, which undoes what the inner passed.
 */
export interface DriveCoupling {
  readonly outputs: readonly (readonly number[])[];
}

/** What drives a build: its engine and gearbox, the legs the gearbox's output reaches, and what couples them. */
export interface DrivePlan {
  readonly engine: VehicleEngine;
  readonly gearbox: VehicleGearbox;
  readonly legs: readonly DriveLeg[];
  /** A coupling inside an output of another comes after it. */
  readonly couplings: readonly DriveCoupling[];
}

/**
 * Where a fitting's legs go among the couplings: the outputs they belong to, and the coupling whose output the fitting
 * is fed alone from. That output is not among `within` yet: a coupled fitting adds its own outputs to the coupling in
 * its place, a fitting that only carries the drive on leaves it to the one it feeds, and any other takes it.
 */
interface DriveReach {
  readonly within: readonly number[][];
  readonly joins?: number[][];
}

/** The fittings fed by each fitting, by its id; a link to a fitting the build lacks feeds nothing. */
const fedBy = (placed: readonly DriveFitting[]): ReadonlyMap<string, readonly DriveFitting[]> => {
  const ids = new Set(placed.map(({ id }) => id));
  const fed = new Map<string, DriveFitting[]>();
  for (const fitting of placed) {
    if (fitting.drive && ids.has(fitting.drive.from)) {
      fed.set(fitting.drive.from, [...(fed.get(fitting.drive.from) ?? []), fitting]);
    }
  }
  return fed;
};

/**
 * What a fitting passes to each fitting it feeds, and to its own wheels if it has a final drive and the drive has been
 * geared by now: by its `split` where it divides the drive, and otherwise equally, which is an open differential. An
 * output nothing is fed from gives its share to the others, as the torque goes where the load is.
 */
const sharesOf = (
  node: DriveFitting,
  fed: readonly DriveFitting[],
  ownsWheels: boolean,
): { readonly own: number; readonly each: ReadonlyMap<DriveFitting, number> } => {
  const onOutput = (output: string) => fed.filter((child) => (child.drive?.output ?? '') === output).length;
  const weightOf = (child: DriveFitting): number =>
    node.split ? (node.split[child.drive?.output ?? ''] ?? 0) / onOutput(child.drive?.output ?? '') : 1;
  const ownWeight = node.split ? (node.split[OWN_WHEELS] ?? 0) : 1;
  const own = ownsWheels ? ownWeight : 0;
  const total = own + fed.reduce((sum, child) => sum + weightOf(child), 0);
  return {
    own: total > 0 ? own / total : 0,
    each: new Map(fed.map((child) => [child, total > 0 ? weightOf(child) / total : 0])),
  };
};

/**
 * The plan for the drive that reaches the wheels, or none when it does not: no engine, no gearbox between the engine
 * and a part with a final drive, or a chain of links a stripped part has broken. The first engine in the build is the
 * one that drives it.
 */
export const drivePlanOf = (placed: readonly DriveFitting[]): DrivePlan | undefined => {
  const engine = placed.find((fitting) => fitting.engine);
  if (!engine) {
    return undefined;
  }
  const fed = fedBy(placed);
  const visited = new Set<string>();
  const legs: DriveLeg[] = [];
  const couplings: number[][][] = [];
  const geared: { box?: VehicleGearbox } = {};
  /** The outputs the legs behind one output of a node belong to: `within`, and a new output of the coupling it makes. */
  const outputIn = (outputs: number[][] | undefined, within: readonly number[][]): readonly number[][] => {
    if (!outputs) {
      return within;
    }
    const legsOf: number[] = [];
    outputs.push(legsOf);
    return [...within, legsOf];
  };
  const newCoupling = (): number[][] => {
    const outputs: number[][] = [];
    couplings.push(outputs);
    return outputs;
  };
  const addLeg = (fittingId: string, share: number, finalDrive: number, reached: readonly number[][]): void => {
    for (const legsOf of reached) {
      legsOf.push(legs.length);
    }
    legs.push({ fittingId, share, finalDrive, carries: new Set([fittingId, ...restingOn(placed, fittingId).any]) });
  };
  /** Where each fitting a node feeds puts its legs, the fittings fed from one output sharing it. */
  const reachesOf = (
    children: readonly DriveFitting[],
    outputs: number[][] | undefined,
    within: readonly number[][],
  ) => {
    const outputOf = ({ drive }: DriveFitting) => drive?.output ?? '';
    const shared = new Map<string, DriveReach>();
    return children.map((child): readonly [DriveFitting, DriveReach] => {
      if (!outputs) {
        return [child, { within }];
      }
      if (children.every((other) => other === child || outputOf(other) !== outputOf(child))) {
        return [child, { within, joins: outputs }];
      }
      const reach = shared.get(outputOf(child)) ?? { within: outputIn(outputs, within) };
      shared.set(outputOf(child), reach);
      return [child, reach];
    });
  };
  /** Gives a node its place among the couplings, and its leg there if its wheels take a share: where its children go. */
  const placeOf = (node: DriveFitting, ownShare: number, children: readonly DriveFitting[], reach: DriveReach) => {
    const outputs = node.coupled ? (reach.joins ?? newCoupling()) : undefined;
    const within = node.coupled ? reach.within : outputIn(reach.joins, reach.within);
    if (ownShare > 0 && node.finalDrive !== undefined) {
      addLeg(node.id, ownShare, node.finalDrive, outputIn(outputs, within));
    }
    return reachesOf(children, outputs, within);
  };
  const walk = (node: DriveFitting, share: number, past: boolean, reach: DriveReach): void => {
    if (visited.has(node.id)) {
      return;
    }
    visited.add(node.id);
    if (!past && node.gearbox) {
      geared.box = node.gearbox;
    }
    const afterGearbox = past || node.gearbox !== undefined;
    const children = fed.get(node.id) ?? [];
    const { own, each } = sharesOf(node, children, afterGearbox && node.finalDrive !== undefined);
    // A node that only carries the drive on has no place of its own: the fitting it feeds stands where it does.
    const carriesOn = !node.coupled && own === 0 && children.length === 1;
    const reaches = carriesOn
      ? children.map((child) => [child, reach] as const)
      : placeOf(node, share * own, children, reach);
    for (const [child, childReach] of reaches) {
      walk(child, share * (each.get(child) ?? 0), afterGearbox, childReach);
    }
  };
  walk(engine, 1, false, { within: [] });
  return geared.box && legs.length > 0
    ? {
        engine: engine.engine!,
        gearbox: geared.box,
        legs,
        couplings: couplings
          .map((outputs) => ({ outputs: outputs.filter((legsOf) => legsOf.length > 0) }))
          .filter(({ outputs }) => outputs.length > 1),
      }
    : undefined;
};

type DriveLinkFitting = Pick<PlacedFitting, 'id' | 'engine' | 'finalDrive' | 'split' | 'drive'>;

/**
 * Why a build's drive links are not sound, by fitting id: a link from no fitting of the build, from a fitting that
 * feeds itself round a loop, naming no output of the part it comes from or an output where the part has none, or a part
 * that feeds fittings and wheels both without saying how it shares between them.
 */
export const driveLinkIssues = (fittings: readonly DriveLinkFitting[]): (readonly [id: string, message: string])[] => {
  const byId = new Map(fittings.map((fitting) => [fitting.id, fitting]));
  const loops = (start: DriveLinkFitting): boolean => {
    for (let at: DriveLinkFitting | undefined = start, steps = 0; at?.drive; steps++) {
      at = byId.get(at.drive.from);
      if (at === start || steps > fittings.length) {
        return true;
      }
    }
    return false;
  };
  const linkIssues = fittings.flatMap((fitting): (readonly [string, string])[] => {
    if (!fitting.drive) {
      return [];
    }
    const { from, output } = fitting.drive;
    const source = byId.get(from);
    if (!source || from === fitting.id) {
      return [[fitting.id, `is driven from "${from}", which is no other fitting`]];
    }
    if (loops(fitting)) {
      return [[fitting.id, 'is driven round a loop']];
    }
    if (source.split && (output === undefined || source.split[output] === undefined)) {
      return [[fitting.id, `must name one of the outputs of "${from}"`]];
    }
    return !source.split && output !== undefined
      ? [[fitting.id, `names an output of "${from}", which has no split`]]
      : [];
  });
  const feeds = new Set(fittings.flatMap(({ drive }) => drive?.from ?? []));
  const unsplit = fittings.flatMap(({ id, finalDrive, split }): (readonly [string, string])[] =>
    feeds.has(id) && finalDrive !== undefined && split?.[OWN_WHEELS] === undefined
      ? [[id, `feeds fittings and its own wheels, so its split needs a "${OWN_WHEELS}" output`]]
      : [],
  );
  // Only wheel ends sharing an axle are divided by an open differential; any other division is the part's to declare.
  const undivided = fittings.flatMap(({ id, split }): (readonly [string, string])[] => {
    const fed = fittings.filter(({ drive }) => drive?.from === id);
    return !split && fed.length > 1 && fed.some(({ finalDrive }) => finalDrive === undefined)
      ? [[id, 'divides the drive between fittings and needs a split to say how']]
      : [];
  });
  return [...linkIssues, ...unsplit, ...undivided];
};

/** The gear a gearbox is in: from the lowest, or in reverse. */
export const REVERSE_GEAR = -1;

/** What the driver asks of the drive: how far the throttle is open, and whether the box is in reverse. */
export interface DriveDemand {
  readonly throttle: number;
  readonly reverse: boolean;
}

/** What the drive did on a step. */
export interface DriveReading {
  readonly gear: number;
  /** The engine's speed, held between idle and the redline. */
  readonly revs: number;
  /** The torque each wheel is driven with, in newton metres, positive towards the nose; a closed throttle brakes. */
  readonly torques: readonly number[];
}

/** Revolutions per minute for one radian a second. */
const REVS_PER_RADIAN = 30 / Math.PI;

/** The torque curve's value at `revs`, held to its ends. */
const curveAt = (curve: VehicleEngine['torqueCurve'], revs: number): number => {
  const next = curve.findIndex(([speed]) => speed >= revs);
  if (next <= 0) {
    return curve[Math.max(0, next)]![1];
  }
  const [[lowRevs, low], [highRevs, high]] = [curve[next - 1]!, curve[next]!];
  return low + ((high - low) * (revs - lowRevs)) / (highRevs - lowRevs);
};

/**
 * An engine through an automatic gearbox, driven by what the wheels do. The engine turns with the driven wheels, but
 * under the throttle never slower than its peak torque, as a slipping clutch lets it, so a car pulls away at full
 * strength. It shifts to the gear that pulls hardest
 * at the wheels, by the engine's torque curve, and holds the gear it is in while no other pulls much harder. Reverse is a
 * gear of the box, so its speed follows from the engine's redline and the reverse ratio, with no limit of its own.
 */
export class Powertrain {
  private readonly plan: DrivePlan;
  private readonly legOf: readonly (number | undefined)[];
  private readonly wheelsOnLeg: readonly number[];
  /** Where the engine turns while the clutch slips under the throttle: at its peak torque. */
  private readonly launchRevs: number;
  private gear = 0;

  /** `legOf` gives, for each wheel, the index in `plan.legs` of the leg that drives it, if any. */
  constructor(plan: DrivePlan, legOf: readonly (number | undefined)[]) {
    this.plan = plan;
    this.launchRevs = plan.engine.torqueCurve.reduce((peak, point) => (point[1] > peak[1] ? point : peak))[0];
    this.legOf = legOf;
    this.wheelsOnLeg = plan.legs.map((_, leg) => legOf.filter((own) => own === leg).length);
  }

  private ratioOf(gear: number): number {
    return gear === REVERSE_GEAR ? this.plan.gearbox.reverseRatio : this.plan.gearbox.ratios[gear]!;
  }

  /**
   * The speed of the gearbox's output, along the nose, from how fast the wheels it drives are turning. Only the wheels
   * `counted` lists turn it, so a gear can be chosen from the wheels on the ground.
   */
  private outputSpeed(speeds: readonly number[], counted: (wheel: number) => boolean = () => true): number | undefined {
    const { legs } = this.plan;
    const sums = legs.map(() => 0);
    const wheels = legs.map(() => 0);
    this.legOf.forEach((leg, wheel) => {
      if (leg !== undefined && counted(wheel)) {
        sums[leg]! += speeds[wheel]!;
        wheels[leg]! += 1;
      }
    });
    let [weighted, shares] = [0, 0];
    legs.forEach(({ share, finalDrive }, leg) => {
      if (wheels[leg]! > 0) {
        weighted += (share * finalDrive * sums[leg]!) / wheels[leg]!;
        shares += share;
      }
    });
    return shares > 0 ? weighted / shares : undefined;
  }

  /** The engine's torque at `revs` with the throttle open, and none past the redline, where it cuts out. */
  private pullAt(revs: number): number {
    const { redlineRevs, torqueCurve } = this.plan.engine;
    return revs > redlineRevs ? 0 : curveAt(torqueCurve, Math.max(revs, this.launchRevs));
  }

  private nextGear({ throttle, reverse }: DriveDemand, speed: number): number {
    if (reverse) {
      return REVERSE_GEAR;
    }
    const { ratios, shiftMargin } = this.plan.gearbox;
    const { idleRevs, redlineRevs } = this.plan.engine;
    const gear = Math.max(this.gear, 0);
    const [highest, revsIn] = [ratios.length - 1, (at: number) => speed * ratios[at]! * REVS_PER_RADIAN];
    if (throttle > 0) {
      const pullIn = (at: number) => this.pullAt(revsIn(at)) * ratios[at]!;
      if (gear < highest && pullIn(gear + 1) > pullIn(gear) * (1 + shiftMargin)) {
        return gear + 1;
      }
      return gear > 0 && pullIn(gear - 1) > pullIn(gear) * (1 + shiftMargin) ? gear - 1 : gear;
    }
    if (gear < highest && revsIn(gear) > redlineRevs) {
      return gear + 1;
    }
    return gear > 0 && revsIn(gear) < idleRevs ? gear - 1 : gear;
  }

  /**
   * One step: the gear it shifts to and the torque at each wheel, given each wheel's speed in radians a second along
   * the nose and its `weight`, how much of the asked drive it takes from -1 to 1 (a track run against the other turns
   * the build). The engine's own braking is not weighted: it holds back whatever way the wheels turn. The engine's
   * revs and its pull follow every wheel, so a wheel spinning in the air races the engine until the redline cuts it out,
   * but the gear is chosen from the wheels `grounded` names, as a transmission that detects wheelspin does, and is
   * held while none is.
   */
  step(
    demand: DriveDemand,
    speeds: readonly number[],
    weights: readonly number[],
    grounded: (wheel: number) => boolean = () => true,
  ): DriveReading {
    const { engine, legs } = this.plan;
    const output = this.outputSpeed(speeds) ?? 0;
    const onGround = this.outputSpeed(speeds, grounded);
    this.gear = onGround === undefined ? this.gear : this.nextGear(demand, Math.abs(onGround));
    const ratio = this.ratioOf(this.gear);
    const raw = Math.abs(output) * ratio * REVS_PER_RADIAN;
    const coupled = Math.min(Math.max(raw, engine.idleRevs), engine.redlineRevs);
    const revs = demand.throttle > 0 ? Math.min(Math.max(coupled, this.launchRevs), engine.redlineRevs) : coupled;
    const drive = demand.throttle * this.pullAt(raw) * ratio * (this.gear === REVERSE_GEAR ? -1 : 1);
    // A slipping clutch passes no braking, so it follows the speed the wheels turn the engine at, not the raised one.
    const rev = (coupled - engine.idleRevs) / (engine.redlineRevs - engine.idleRevs);
    const braking = -Math.sign(output) * (1 - demand.throttle) * engine.brakingNm * rev * ratio;
    return {
      gear: this.gear,
      revs,
      torques: this.legOf.map((leg, wheel) => {
        if (leg === undefined) {
          return 0;
        }
        const { share, finalDrive } = legs[leg]!;
        return (share * finalDrive * (drive * weights[wheel]! + braking)) / this.wheelsOnLeg[leg]!;
      }),
    };
  }
}

/** A wheel a shaft turns, and the torque it takes of a unit of the shaft's. */
interface ShaftWheel {
  readonly wheel: number;
  readonly gain: number;
}

/** The torque a wheel's answer to more drive is measured with, in newton metres. */
const PROBE_NEWTON_METRES = 1;

/** The torques that drive each wheel with what the couplings pass between them added; see `couplingsOf`. */
export type Coupled = (
  torques: readonly number[],
  turned: (wheel: number, driveNewtonMetres: number) => number,
) => readonly number[];

/** A shaft under the torques its wheels have: how fast it ends the step, and how far a unit more torque turns it. */
interface TurningShaft {
  readonly wheels: readonly ShaftWheel[];
  readonly speed: number;
  readonly yielding: number;
}

const measured = (
  wheels: readonly ShaftWheel[],
  torques: readonly number[],
  turned: Parameters<Coupled>[1],
): TurningShaft => {
  let [speed, yielding] = [0, 0];
  for (const { wheel, gain } of wheels) {
    const rate = turned(wheel, torques[wheel]!);
    speed += gain * rate;
    yielding += (gain * gain * (turned(wheel, torques[wheel]! + PROBE_NEWTON_METRES) - rate)) / PROBE_NEWTON_METRES;
  }
  return { wheels, speed, yielding };
};

/** The torque each shaft takes of the others so that they end at one speed, if each yields as measured. */
const passesBetween = (turning: readonly TurningShaft[]): readonly number[] => {
  // A shaft its brakes hold fast yields nothing, so the others come to its speed and it takes what they give up.
  const held = turning.filter(({ yielding }) => yielding <= 0);
  const free = turning.filter(({ yielding }) => yielding > 0);
  const shared =
    held.length > 0
      ? held.reduce((sum, { speed }) => sum + speed, 0) / held.length
      : free.reduce((sum, { speed, yielding }) => sum + speed / yielding, 0) /
        free.reduce((sum, { yielding }) => sum + 1 / yielding, 0);
  const given = free.reduce((sum, { speed, yielding }) => sum + (shared - speed) / yielding, 0);
  return turning.map(({ speed, yielding }) => (yielding > 0 ? (shared - speed) / yielding : -given / held.length));
};

/**
 * The most of the passes a coupling makes. The whole of them would end the shafts at exactly one speed, where rounding
 * alone says which is ahead, so it stops short by less than any speed that matters.
 */
const WHOLE_PASS = 1 - 1 / 4_294_967_296;

/** How many times the share of the passes is halved in the search for one that keeps the shafts in order. */
const PASS_HALVINGS = 8;

/**
 * The share of its passes a coupling makes: all of them where that keeps the shafts in order, and otherwise the most a
 * fixed count of halvings finds that does, or none. The passes are worked out from how each shaft answers at the
 * torque it has, and a tyre or a brake that holds a shaft lets go under enough more, so the shaft would run past the
 * ones that gave to it. Every share it settles on has been tried on the wheels, so the order holds whatever they do.
 */
const shareKept = (keeps: (share: number) => boolean): number => {
  if (keeps(WHOLE_PASS)) {
    return WHOLE_PASS;
  }
  let [share, step] = [0, 1 / 2];
  for (let halving = 0; halving < PASS_HALVINGS; halving++) {
    if (keeps(share + step)) {
      share += step;
    }
    step /= 2;
  }
  return share;
};

/** Adds to `torques` what one coupling passes between its outputs. */
const settle = (outputs: readonly (readonly ShaftWheel[])[], torques: number[], turned: Parameters<Coupled>[1]) => {
  const turning = outputs.map((wheels) => measured(wheels, torques, turned));
  const passes = passesBetween(turning);
  /**
   * Whether, under `tried` of the passes, no shaft they speed up ends the step faster than one they slow down. Torque
   * that goes from a faster shaft to a slower one takes energy out of the two, and only that way round, so passes
   * that keep this order add none, however the wheels answer.
   */
  const keepsOrder = (tried: number): boolean => {
    let [fastestSped, slowestSlowed] = [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY];
    turning.forEach(({ wheels }, at) => {
      const passed = tried * passes[at]!;
      const speed = wheels.reduce(
        (sum, { wheel, gain }) => sum + gain * turned(wheel, torques[wheel]! + gain * passed),
        0,
      );
      fastestSped = passed > 0 ? Math.max(fastestSped, speed) : fastestSped;
      slowestSlowed = passed < 0 ? Math.min(slowestSlowed, speed) : slowestSlowed;
    });
    return fastestSped <= slowestSlowed;
  };
  const share = shareKept(keepsOrder);
  turning.forEach(({ wheels }, at) => {
    for (const { wheel, gain } of wheels) {
      torques[wheel]! += gain * (share * passes[at]!);
    }
  });
};

/**
 * What a build's couplings pass between the wheels, or none when it has no coupling. `legOf` is the powertrain's.
 *
 * It takes the torque the powertrain drives each wheel with and adds what each coupling passes between its outputs: it
 * takes from the output that would run ahead and gives to the ones that would fall behind, so that they end the step
 * at one speed, and sums to nothing on the shaft that feeds them. `turned` is the model's: the speed a wheel ends the
 * step at under a drive torque, with its tyre and brakes at work. Asking it, instead of taking a wheel for its own
 * inertia, is what lets the ground hold a shaft: an axle that grips barely turns faster for more torque, so a coupling
 * gives it what an axle in the air cannot use, and a wheel that races no longer runs the engine away from the wheels
 * that grip. A wheel's answer is measured at the torque it has, so a tyre that lets go under what it is given would
 * not end where it was reckoned to. The passes are therefore tried on the wheels and scaled back until no shaft they
 * speed up ends the step faster than one they slow down, or made not at all; see `shareKept`. The shafts then end
 * short of one speed for that step, and the coupling adds no energy.
 *
 * An output is one shaft: a torque on it reaches each wheel times a gain, by the wheel's leg's share of the output and
 * its final drive, and the same gains make the shaft's speed of the wheels' speeds, as an open differential averages
 * them.
 */
export const couplingsOf = (
  { legs, couplings }: DrivePlan,
  legOf: readonly (number | undefined)[],
): Coupled | undefined => {
  const wheelsOn = (leg: number) => legOf.filter((own) => own === leg).length;
  const shaftOf = (legsOf: readonly number[]): readonly ShaftWheel[] => {
    const driving = legsOf.filter((leg) => wheelsOn(leg) > 0);
    const shares = driving.reduce((sum, leg) => sum + legs[leg]!.share, 0);
    return legOf.flatMap((leg, wheel): ShaftWheel[] =>
      leg !== undefined && driving.includes(leg) && shares > 0
        ? [{ wheel, gain: ((legs[leg]!.share / shares) * legs[leg]!.finalDrive) / wheelsOn(leg) }]
        : [],
    );
  };
  // A coupling inside an output of another goes first, so the outer one meets its outputs already settled.
  const shafts = couplings
    .map(({ outputs }) => outputs.map(shaftOf).filter((wheels) => wheels.length > 0))
    .filter((outputs) => outputs.length > 1)
    .toReversed();
  if (shafts.length === 0) {
    return undefined;
  }
  return (driven, turned) => {
    const torques = [...driven];
    for (const outputs of shafts) {
      settle(outputs, torques, turned);
    }
    return torques;
  };
};
