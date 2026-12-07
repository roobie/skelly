/**
 * A vehicle's driveline: where the engine's drive goes and what the wheels get of it. The links content gives a build
 * (`drive` on its fittings) say which wheels the engine drives, and the parts' own data (`vehicle.engine`, `gearbox`,
 * `finalDrive` and `split`) say how: an engine's torque curve, the gears of the box and who shifts them, the final drive
 * of each axle, and how a part that divides the drive shares it. A contact model measures how fast each wheel turns; this
 * says what torque each wheel is driven with. It is free of Rapier and uses only exactly rounded arithmetic
 * (`packages/deadvox/docs/decisions/0008-deterministic-world.md`, "Decision").
 */
import type { VehicleEngine, VehicleGearbox } from './schema.ts';
import type { PlacedFitting } from './vehicleBlueprint.ts';
import { restingOn } from './vehicleSuspension.ts';

/** The output of a part with a final drive that goes to the wheels it carries, as against the fittings fed from it. */
const OWN_WHEELS = 'wheels';

type DriveFitting = Pick<PlacedFitting, 'id' | 'supportedBy' | 'engine' | 'gearbox' | 'finalDrive' | 'split' | 'drive'>;

/** One part with a final drive that the engine's drive reaches, and what it passes to the wheels it carries. */
export interface DriveLeg {
  readonly fittingId: string;
  /** The share of the gearbox's output torque it receives. */
  readonly share: number;
  readonly finalDrive: number;
  /** The fitting itself and everything resting on it: the wheels it drives are those among them. */
  readonly carries: ReadonlySet<string>;
}

/** What drives a build: its engine and gearbox, and the legs the gearbox's output reaches. */
export interface DrivePlan {
  readonly engine: VehicleEngine;
  readonly gearbox: VehicleGearbox;
  readonly legs: readonly DriveLeg[];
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
  const geared: { box?: VehicleGearbox } = {};
  const walk = (node: DriveFitting, share: number, past: boolean): void => {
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
    if (own > 0 && node.finalDrive !== undefined) {
      legs.push({
        fittingId: node.id,
        share: share * own,
        finalDrive: node.finalDrive,
        carries: new Set([node.id, ...restingOn(placed, node.id).any]),
      });
    }
    for (const child of children) {
      walk(child, share * (each.get(child) ?? 0), afterGearbox);
    }
  };
  walk(engine, 1, false);
  return geared.box && legs.length > 0 ? { engine: engine.engine!, gearbox: geared.box, legs } : undefined;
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

/** Reverse, as a gear of the box; the forward gears count up from one. */
export const REVERSE_GEAR = -1;
/** No gear: the engine turns free of the wheels. */
export const NEUTRAL_GEAR = 0;

/** What the driver asks of the drive on one step: how far the throttle is open, and whether the starter is held. */
export interface DriveDemand {
  readonly throttle: number;
  readonly starter: boolean;
}

/** What the drive did on a step. */
export interface DriveReading {
  /** `REVERSE_GEAR`, `NEUTRAL_GEAR`, or a forward gear from one. */
  readonly gear: number;
  /** The engine's speed, between idle and the redline while it runs, and none once it has stalled. */
  readonly revs: number;
  /** Whether the engine has stalled and waits for the starter. */
  readonly stalled: boolean;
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

type ManualGearbox = Extract<VehicleGearbox, { shift: 'manual' }>;
type AutomaticGearbox = Extract<VehicleGearbox, { shift: 'automatic' }>;

/** What the engine and the box put on the gearbox's output on one step, before the legs share it out. */
interface Output {
  readonly revs: number;
  /** Newton metres along the gear, which each wheel takes by its weight. */
  readonly drive: number;
  /** Newton metres along the nose, which every wheel takes alike. */
  readonly braking: number;
}

/**
 * An engine through a gearbox, driven by what the wheels do. The driver's shifts come in through `shift` and the pedal
 * through `step`, so a shift the box refuses is gone and cannot take hold later by itself.
 *
 * An automatic box takes a shift as its selector: reverse, neutral or drive. In drive it shifts to the gear that pulls
 * hardest at the wheels, by the engine's torque curve, and holds the gear it is in while no other pulls much harder.
 * Under the throttle its engine never turns slower than its peak torque, so a car pulls away at full strength, and it
 * never stalls.
 *
 * A manual box holds the gear the driver asked for behind a clutch that works itself. A shift leaves the drive open
 * for a moment. While the wheels would turn the engine below its idle the clutch slips: off the throttle it is simply
 * open, so stopping in gear costs nothing, and under the throttle it holds the engine at its peak torque, but only for
 * as long as the box allows before the engine stalls. First gear reaches the idle speed long before that and a high
 * gear from a standstill does not. A stalled engine gives nothing until the starter has been held for its start time.
 *
 * Either box refuses a gear the wheels would turn the engine backwards in faster than its idle, and a manual box one
 * that would turn it past its redline. Reverse is a gear of the box, so its speed follows from the redline and the
 * reverse ratio, with no limit of its own.
 */
export class Powertrain {
  private readonly plan: DrivePlan;
  private readonly legOf: readonly (number | undefined)[];
  private readonly wheelsOnLeg: readonly number[];
  private readonly stepSimSeconds: number;
  /** Where the engine turns while the clutch slips under the throttle: at its peak torque. */
  private readonly launchRevs: number;
  private gear = 1;
  /** How much longer a manual box's shift leaves the drive open. */
  private shifting = 0;
  /** How much longer a manual box's clutch may slip under the throttle. */
  private slipLeft: number;
  /** How long the starter has been held on a stalled engine, or undefined while the engine runs. */
  private cranked: number | undefined;

  /**
   * `legOf` gives, for each wheel, the index in `plan.legs` of the leg that drives it, if any. A build starts in first
   * gear with its engine running.
   */
  constructor(plan: DrivePlan, legOf: readonly (number | undefined)[], timestepSeconds: number) {
    this.plan = plan;
    this.launchRevs = plan.engine.torqueCurve.reduce((peak, point) => (point[1] > peak[1] ? point : peak))[0];
    this.legOf = legOf;
    this.wheelsOnLeg = plan.legs.map((_, leg) => legOf.filter((own) => own === leg).length);
    this.stepSimSeconds = timestepSeconds;
    this.slipLeft = plan.gearbox.shift === 'manual' ? plan.gearbox.slipSimSeconds : 0;
  }

  /** Whether the box is in reverse, so the pedal drives the build astern. */
  get astern(): boolean {
    return this.gear === REVERSE_GEAR;
  }

  private ratioOf(gear: number): number {
    return gear === REVERSE_GEAR ? this.plan.gearbox.reverseRatio : this.plan.gearbox.ratios[gear - 1]!;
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

  /** How fast the wheels would turn the engine in `gear`, in revolutions a minute; negative when they turn it backwards. */
  private turningIn(gear: number, output: number): number {
    return (gear === REVERSE_GEAR ? -output : output) * this.ratioOf(gear) * REVS_PER_RADIAN;
  }

  /**
   * Asks the box for a gear: `REVERSE_GEAR`, `NEUTRAL_GEAR` or a forward gear from one, given each wheel's speed as
   * `step` takes it. An automatic box takes any forward gear as drive. Returns whether the box took it.
   */
  shift(to: number, speeds: readonly number[]): boolean {
    const { gearbox, engine } = this.plan;
    const automatic = gearbox.shift === 'automatic';
    if (to === NEUTRAL_GEAR) {
      this.gear = NEUTRAL_GEAR;
      return true;
    }
    if (to !== REVERSE_GEAR && !(Number.isInteger(to) && to >= 1 && (automatic || to <= gearbox.ratios.length))) {
      return false;
    }
    const forward = this.gear > NEUTRAL_GEAR;
    if (to === this.gear || (automatic && forward && to > NEUTRAL_GEAR)) {
      return true;
    }
    const gear = automatic && to > NEUTRAL_GEAR ? 1 : to;
    const turning = this.turningIn(gear, this.outputSpeed(speeds) ?? 0);
    if (turning < -engine.idleRevs || (!automatic && turning > engine.redlineRevs)) {
      return false;
    }
    this.gear = gear;
    this.shifting = automatic ? 0 : gearbox.shiftSimSeconds;
    return true;
  }

  /** The engine's torque at `revs` with the throttle open, and none past the redline, where it cuts out. */
  private pullAt(revs: number): number {
    const { redlineRevs, torqueCurve } = this.plan.engine;
    return revs > redlineRevs ? 0 : curveAt(torqueCurve, Math.max(revs, this.launchRevs));
  }

  /** The speed of an engine the wheels do not turn: it follows the pedal from idle to the redline. */
  private freeRevs(throttle: number): number {
    const { idleRevs, redlineRevs } = this.plan.engine;
    return idleRevs + throttle * (redlineRevs - idleRevs);
  }

  /** The forward gear an automatic box moves to from `gear` at an output `speed`. */
  private nextGear({ ratios, shiftMargin }: AutomaticGearbox, gear: number, throttle: number, speed: number): number {
    const { idleRevs, redlineRevs } = this.plan.engine;
    const [highest, revsIn] = [ratios.length, (at: number) => speed * ratios[at - 1]! * REVS_PER_RADIAN];
    if (throttle > 0) {
      const pullIn = (at: number) => this.pullAt(revsIn(at)) * ratios[at - 1]!;
      if (gear < highest && pullIn(gear + 1) > pullIn(gear) * (1 + shiftMargin)) {
        return gear + 1;
      }
      return gear > 1 && pullIn(gear - 1) > pullIn(gear) * (1 + shiftMargin) ? gear - 1 : gear;
    }
    if (gear < highest && revsIn(gear) > redlineRevs) {
      return gear + 1;
    }
    return gear > 1 && revsIn(gear) < idleRevs ? gear - 1 : gear;
  }

  /**
   * An automatic box in gear. The engine's revs and its pull follow every wheel, so a wheel spinning in the air races
   * the engine until the redline cuts it out, but the gear is chosen from the wheels on the ground, as a transmission
   * that detects wheelspin does, and is held while none is.
   */
  private automatic(gearbox: AutomaticGearbox, throttle: number, output: number, onGround: number | undefined): Output {
    const { engine } = this.plan;
    if (this.gear > NEUTRAL_GEAR && onGround !== undefined) {
      this.gear = this.nextGear(gearbox, this.gear, throttle, Math.abs(onGround));
    }
    const ratio = this.ratioOf(this.gear);
    const raw = Math.abs(output) * ratio * REVS_PER_RADIAN;
    const coupled = Math.min(Math.max(raw, engine.idleRevs), engine.redlineRevs);
    // A slipping clutch passes no braking, so it follows the speed the wheels turn the engine at, not the raised one.
    const rev = (coupled - engine.idleRevs) / (engine.redlineRevs - engine.idleRevs);
    return {
      revs: throttle > 0 ? Math.min(Math.max(coupled, this.launchRevs), engine.redlineRevs) : coupled,
      drive: throttle * this.pullAt(raw) * ratio,
      braking: -Math.sign(output) * (1 - throttle) * engine.brakingNm * rev * ratio,
    };
  }

  /** A manual box in gear with its engine running; it stalls the engine when the clutch has slipped for too long. */
  private manual(gearbox: ManualGearbox, throttle: number, output: number): Output {
    const { engine } = this.plan;
    const turning = this.turningIn(this.gear, output);
    const ratio = this.ratioOf(this.gear);
    if (turning >= engine.idleRevs) {
      this.slipLeft = Math.min(gearbox.slipSimSeconds, this.slipLeft + this.stepSimSeconds);
      const revs = Math.min(turning, engine.redlineRevs);
      const rev = (revs - engine.idleRevs) / (engine.redlineRevs - engine.idleRevs);
      return {
        revs,
        drive: throttle * (turning > engine.redlineRevs ? 0 : curveAt(engine.torqueCurve, turning)) * ratio,
        braking: -Math.sign(output) * (1 - throttle) * engine.brakingNm * rev * ratio,
      };
    }
    if (throttle <= 0) {
      this.slipLeft = Math.min(gearbox.slipSimSeconds, this.slipLeft + this.stepSimSeconds);
      return { revs: engine.idleRevs, drive: 0, braking: 0 };
    }
    this.slipLeft -= this.stepSimSeconds;
    if (this.slipLeft <= 0) {
      this.cranked = 0;
      return { revs: 0, drive: 0, braking: 0 };
    }
    return {
      revs: this.launchRevs,
      drive: throttle * curveAt(engine.torqueCurve, this.launchRevs) * ratio,
      braking: 0,
    };
  }

  /** A stalled engine: the starter turns it for the engine's start time, and letting go starts the count again. */
  private crank(starter: boolean, gearbox: ManualGearbox): void {
    this.cranked = starter ? this.cranked! + this.stepSimSeconds : 0;
    if (this.cranked >= this.plan.engine.startSimSeconds) {
      this.cranked = undefined;
      this.slipLeft = gearbox.slipSimSeconds;
    }
  }

  private outputOf({ throttle, starter }: DriveDemand, output: number, onGround: number | undefined): Output {
    const { gearbox } = this.plan;
    if (gearbox.shift === 'manual' && this.cranked !== undefined) {
      this.crank(starter, gearbox);
      return { revs: 0, drive: 0, braking: 0 };
    }
    const open = this.gear === NEUTRAL_GEAR || this.shifting > 0;
    this.shifting = Math.max(0, this.shifting - this.stepSimSeconds);
    if (open) {
      return { revs: this.freeRevs(throttle), drive: 0, braking: 0 };
    }
    return gearbox.shift === 'manual'
      ? this.manual(gearbox, throttle, output)
      : this.automatic(gearbox, throttle, output, onGround);
  }

  /**
   * One step: the torque at each wheel, given each wheel's speed in radians a second along the nose and its `weight`,
   * how much of the asked drive it takes from -1 to 1 along the gear's own direction (a track run against the other
   * turns the build). The engine's own braking is not weighted: it holds back whatever way the wheels turn. `grounded`
   * names the wheels an automatic box chooses its gear from.
   */
  step(
    demand: DriveDemand,
    speeds: readonly number[],
    weights: readonly number[],
    grounded: (wheel: number) => boolean = () => true,
  ): DriveReading {
    const { legs } = this.plan;
    const { revs, drive, braking } = this.outputOf(
      demand,
      this.outputSpeed(speeds) ?? 0,
      this.outputSpeed(speeds, grounded),
    );
    const along = this.astern ? -drive : drive;
    return {
      gear: this.gear,
      revs,
      stalled: this.cranked !== undefined,
      torques: this.legOf.map((leg, wheel) => {
        if (leg === undefined) {
          return 0;
        }
        const { share, finalDrive } = legs[leg]!;
        return (share * finalDrive * (along * weights[wheel]! + braking)) / this.wheelsOnLeg[leg]!;
      }),
    };
  }
}
