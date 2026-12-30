/**
 * A vehicle's driveline: where the engine's drive goes and what the wheels get of it. The links content gives a build
 * (`drive` on its fittings) say which wheels the engine drives, and the parts' own data (`vehicle.engine`, `gearbox`,
 * `finalDrive`, `split`, `coupled` and `lowRange`) say how: an engine's torque curve, the gears of the box and who
 * shifts them, the final drive of each axle, how a part that divides the drive shares it, and what a low range gears it
 * down by. A contact model measures how fast each wheel turns; this
 * says what torque each wheel is driven with. It is free of Rapier and uses only exactly rounded arithmetic
 * (`packages/deadvox/docs/decisions/0008-deterministic-world.md`, "Decision").
 */
import type { VehicleDriveLink, VehicleEngine, VehicleGearbox, VehicleLockable, VehicleSplit } from './schema.ts';
import { freezeSnapshot } from './snapshotData.ts';
import type { PlacedFitting } from './vehicleBlueprint.ts';
import { restingOn } from './vehicleSuspension.ts';

/** The output of a part with a final drive that goes to the wheels it carries, as against the fittings fed from it. */
const OWN_WHEELS = 'wheels';

type DriveFitting = Pick<
  PlacedFitting,
  'id' | 'supportedBy' | 'engine' | 'gearbox' | 'finalDrive' | 'split' | 'coupled' | 'lockable' | 'lowRange' | 'drive'
>;

/** The roles of the differentials a driver locks, in the order they are engaged. */
const LOCK_ROLES: readonly VehicleLockable['role'][] = ['centre', 'rear', 'front'];

export const LOCK_STAGES: readonly LockStage[] = ['open', ...LOCK_ROLES];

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

/** A driver's choice of locks: none, or every effective differential of the roles up to the one named. */
export type LockStage = 'open' | VehicleLockable['role'];

/** An end of an axle, by the position of the site its wheel is fitted at; wheels twinned on one end share it. */
export type WheelEnd = 'near' | 'far';

/** The wheels at one end of a leg, which a locked axle turns at the speed of its other end. */
export interface LegEnd {
  readonly leg: number;
  readonly end: WheelEnd;
}

/** What one output of a coupling turns: legs as one shaft, or one end of a leg. */
export type CoupledOutput = readonly number[] | LegEnd;

/** A coupling as a selection of locks makes it, which may turn the two ends of a leg apart. */
export interface SelectedCoupling {
  readonly outputs: readonly CoupledOutput[];
}

/** One stage of a driver's locks: what engaging it joins, and every coupling once it and the stages before it are in. */
export interface LockStep {
  readonly role: VehicleLockable['role'];
  /** Each differential of this role, and the shafts it joins. */
  readonly dividers: readonly { readonly fittingId: string; readonly outputs: readonly CoupledOutput[] }[];
  readonly couplings: readonly SelectedCoupling[];
  /** Every differential of this role has failed, so a driver's press passes the stage by. */
  readonly lost?: true;
}

/** The locks a build offers on the wheels it has: see `driveLocksOf`. */
export interface DriveLocks {
  /** In the order they engage; empty where no differential has wheels on both of the outputs it joins. */
  readonly steps: readonly LockStep[];
  /** What the build comes with locked. */
  readonly factory: LockStage;
  /** Each wheel's end of its axle, indexed like the wheels the locks were made for. */
  readonly ends: readonly (WheelEnd | undefined)[];
}

/** What drives a build: its engine and gearbox, the legs the gearbox's output reaches, and what couples them. */
/** What wear has taken from a drive (`vehicleCondition.ts`). */
export interface DriveWear {
  /** What is left of the engine's torque with the throttle open. */
  readonly torqueScale?: number;
  /** The highest forward gear the box still takes, where that is fewer than it has. */
  readonly topGear?: number;
  /** A failed engine, which the starter does not turn. */
  readonly seized?: true;
}

export interface DrivePlan {
  readonly engine: VehicleEngine;
  /** None on a build with no gearbox, whose engine then drives nothing. */
  readonly gearbox?: VehicleGearbox;
  /** The fitting that holds `gearbox`. */
  readonly gearboxId?: string;
  /** What wear has taken from the engine and the box; absent on a sound drive. */
  readonly condition?: DriveWear;
  /**
   * The ratio the low range gears every leg down by, on a build with a part that offers one. It is one ratio for the
   * whole drive because such a part stands ahead of every leg (`admitDrive`), so a coupling, which works between
   * the legs, is the same in either range.
   */
  readonly lowRange?: number;
  readonly legs: readonly DriveLeg[];
  /** A coupling inside an output of another comes after it. These are the fixed ones, with every lock released. */
  readonly couplings: readonly DriveCoupling[];
  /** On a build with a differential its driver locks, what `driveLocksOf` found its wheels offer. */
  readonly locks?: DriveLocks;
}

/**
 * Where a fitting's legs go among the couplings: the outputs they belong to, and the coupling whose output the fitting
 * is fed alone from. That output is not among `within` yet: a coupled fitting adds its own outputs to the coupling in
 * its place, a fitting that only carries the drive on leaves it to the one it feeds, and any other takes it.
 */
interface DriveReach {
  readonly within: readonly number[][];
  readonly joins?: CoupledOutput[];
}

declare const admitted: unique symbol;

/** A build's fitted drive parts as `admitDrive` admitted them: the only drive `drivePlanOf` reads. */
export type DriveTopology = readonly DriveFitting[] & { readonly [admitted]: true };

/** Where a drive link can be wired: a site of the build, fitted or vacant. */
export interface DriveSite {
  readonly id: string;
  readonly drive?: VehicleDriveLink | undefined;
}

/** Why a build's drive is unsound, by the id of the fitting or site at fault. */
export type DriveIssue = readonly [id: string, message: string];

export type DriveAdmission =
  | { readonly ok: true; readonly topology: DriveTopology }
  | { readonly ok: false; readonly issues: readonly DriveIssue[] };

/** The fittings fed by each fitting, by its id; a link from a vacant site feeds nothing. */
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
  // Admission makes every output named here one the split has (`admitDrive`).
  const onOutput = (output: string) => fed.filter((child) => child.drive!.output === output).length;
  const weightOf = (child: DriveFitting): number =>
    node.split ? node.split[child.drive!.output!]! / onOutput(child.drive!.output!) : 1;
  const ownWeight = (): number => (node.split ? node.split[OWN_WHEELS]! : 1);
  const own = ownsWheels ? ownWeight() : 0;
  const total = own + fed.reduce((sum, child) => sum + weightOf(child), 0);
  return {
    own: total > 0 ? own / total : 0,
    each: new Map(fed.map((child) => [child, total > 0 ? weightOf(child) / total : 0])),
  };
};

/**
 * Whether the drive turns a wheel, `legOf` giving each wheel's leg, if any. The legs alone don't answer it: a build
 * without its front wheels keeps their leg.
 */
export const drivesAWheel = (legOf: readonly (number | undefined)[]): boolean => legOf.some((leg) => leg !== undefined);

/** A differential the walk of a drive met, and the shafts that locking it joins. */
interface Divider {
  readonly fittingId: string;
  readonly role: VehicleLockable['role'];
  readonly locked: boolean;
  readonly outputs: readonly CoupledOutput[];
}

/**
 * The drive from `engine` with the differentials of the fittings in `locked` locked: the legs, which no lock changes,
 * the couplings, and the differentials met on the way.
 */
const walkDrive = (placed: DriveTopology, engine: DriveFitting, locked: ReadonlySet<string>) => {
  const fed = fedBy(placed);
  const legs: DriveLeg[] = [];
  const couplings: CoupledOutput[][] = [];
  const dividers: Divider[] = [];
  const geared: { box?: VehicleGearbox; boxId?: string; lowRange?: number } = {};
  /** The outputs the legs behind one output of a node belong to: `within`, and a new output of the coupling it makes. */
  const outputIn = (outputs: CoupledOutput[] | undefined, within: readonly number[][]): readonly number[][] => {
    if (!outputs) {
      return within;
    }
    const legsOf: number[] = [];
    outputs.push(legsOf);
    return [...within, legsOf];
  };
  const newCoupling = (): CoupledOutput[] => {
    const outputs: CoupledOutput[] = [];
    couplings.push(outputs);
    return outputs;
  };
  const addLeg = (fittingId: string, share: number, finalDrive: number, reached: readonly number[][]): void => {
    for (const legsOf of reached) {
      legsOf.push(legs.length);
    }
    legs.push({ fittingId, share, finalDrive, carries: new Set([fittingId, ...restingOn(placed, fittingId).any]) });
  };
  const endsOf = (leg: number): readonly LegEnd[] => [
    { leg, end: 'near' },
    { leg, end: 'far' },
  ];
  /** Where each fitting a node feeds puts its legs, the fittings fed from one output sharing it. */
  const reachesOf = (
    children: readonly DriveFitting[],
    outputs: CoupledOutput[] | undefined,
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
  /** Whether a node turns the outputs of its split together: it has no differential, or its centre is locked. */
  const turnsOutputs = (node: DriveFitting): boolean =>
    node.coupled === true || (node.lockable?.role === 'centre' && locked.has(node.id));
  /**
   * The leg of an axle locked between its wheel ends. Its ends are outputs of the coupling the axle turns with, so
   * that nothing settles that coupling afterwards on the two ends averaged: of the axle's own where it also turns a
   * through drive, or of the one it is fed alone from. Sharing an output with other legs it is a coupling of its own,
   * inside that output.
   */
  const addLockedLeg = (
    node: DriveFitting,
    ownShare: number,
    reach: DriveReach,
    { outputs, alone }: { outputs: CoupledOutput[] | undefined; alone: boolean },
  ) => {
    const leg = legs.length;
    const joined = outputs ?? (alone ? reach.joins : undefined);
    const within = joined ? reach.within : outputIn(reach.joins, reach.within);
    (joined ?? newCoupling()).push(...endsOf(leg));
    addLeg(node.id, ownShare, node.finalDrive!, within);
    return within;
  };
  /** Gives a node its place among the couplings, and its leg there if its wheels take a share: where its children go. */
  const placeOf = (node: DriveFitting, ownShare: number, children: readonly DriveFitting[], reach: DriveReach) => {
    const turns = turnsOutputs(node);
    const outputs = turns ? (reach.joins ?? newCoupling()) : undefined;
    const drivesOwn = ownShare > 0 && node.finalDrive !== undefined;
    if (drivesOwn && node.lockable && node.lockable.role !== 'centre' && locked.has(node.id)) {
      const within = addLockedLeg(node, ownShare, reach, { outputs, alone: children.length === 0 });
      return reachesOf(children, outputs, within);
    }
    const within = turns ? reach.within : outputIn(reach.joins, reach.within);
    if (drivesOwn) {
      addLeg(node.id, ownShare, node.finalDrive!, outputIn(outputs, within));
    }
    return reachesOf(children, outputs, within);
  };
  /** Takes up what a node gears the drive with: its gears, where no box stands ahead of it, and its low range. */
  const gearBy = (node: DriveFitting, past: boolean): void => {
    if (!past && node.gearbox) {
      geared.box = node.gearbox;
      geared.boxId = node.id;
    }
    if (node.lowRange !== undefined) {
      // Reductions one behind another multiply, as a box with one built in ahead of a two-speed case would.
      geared.lowRange = (geared.lowRange ?? 1) * node.lowRange;
    }
  };
  /** The differential of a lockable node, once the walk has put the legs from `first` on behind it. */
  const dividerOf = (node: DriveFitting, first: number, behind: ReadonlyMap<string, readonly number[]>) => {
    const { role, initiallyLocked } = node.lockable!;
    const own = legs.findIndex(({ fittingId }, leg) => leg >= first && fittingId === node.id);
    let outputs: readonly CoupledOutput[];
    if (role === 'centre') {
      outputs = [...(own < 0 ? [] : [[own]]), ...behind.values()];
    } else {
      outputs = own < 0 ? [] : endsOf(own);
    }
    return { fittingId: node.id, role, locked: initiallyLocked === true, outputs };
  };
  // Admission refuses loops, so the walk from the engine ends.
  const walk = (node: DriveFitting, share: number, past: boolean, reach: DriveReach): void => {
    gearBy(node, past);
    const afterGearbox = past || node.gearbox !== undefined;
    const children = fed.get(node.id) ?? [];
    const { own, each } = sharesOf(node, children, afterGearbox && node.finalDrive !== undefined);
    // A node that only carries the drive on has no place of its own: the fitting it feeds stands where it does.
    const carriesOn = !turnsOutputs(node) && own === 0 && children.length === 1;
    const first = legs.length;
    const reaches = carriesOn
      ? children.map((child) => [child, reach] as const)
      : placeOf(node, share * own, children, reach);
    /** The legs behind each output of this node's split. */
    const behind = new Map<string, number[]>();
    for (const [child, childReach] of reaches) {
      const from = legs.length;
      walk(child, share * each.get(child)!, afterGearbox, childReach);
      const output = child.drive!.output ?? '';
      if (node.lockable) {
        behind.set(output, [...(behind.get(output) ?? []), ...legs.slice(from).map((_, at) => from + at)]);
      }
    }
    if (node.lockable) {
      dividers.push(dividerOf(node, first, behind));
    }
  };
  walk(engine, 1, false, { within: [] });
  const kept: readonly SelectedCoupling[] = couplings
    .map((outputs) => ({ outputs: outputs.filter((output) => 'leg' in output || output.length > 0) }))
    .filter(({ outputs }) => outputs.length > 1);
  return { geared, legs, couplings: kept, dividers };
};

const engineAmong = (placed: DriveTopology): DriveFitting | undefined => placed.find((fitting) => fitting.engine);

/**
 * The plan for a build's engine, or none for a build with no engine; the first engine in the build is the one that
 * drives it. The drive goes as far as parts are fitted: without a gearbox between the engine and a part with a final
 * drive, or past a chain of links a vacant site interrupts, it has no legs.
 */
export const drivePlanOf = (placed: DriveTopology): DrivePlan | undefined => {
  const engine = engineAmong(placed);
  if (!engine) {
    return undefined;
  }
  const { geared, legs, couplings } = walkDrive(placed, engine, new Set());
  return {
    engine: engine.engine!,
    ...(geared.box && { gearbox: geared.box, gearboxId: geared.boxId! }),
    ...(geared.lowRange === undefined ? {} : { lowRange: geared.lowRange }),
    legs,
    // With nothing locked every output is a set of legs.
    couplings: couplings as readonly DriveCoupling[],
  };
};

/** The leg of `plan` that drives the fitting `id`, if any. */
export const legCarrying = (plan: DrivePlan | undefined, id: string): number | undefined => {
  const leg = plan?.legs.findIndex(({ carries }) => carries.has(id));
  return leg === undefined || leg < 0 ? undefined : leg;
};

/** The end of its axle a site's authored position puts a wheel at, if either. */
export const wheelEndOf = (position: string | undefined): WheelEnd | undefined =>
  position === 'near' || position === 'far' ? position : undefined;

/** What the reach of a build's drive reads of a fitting besides its drive data. */
type RunningPart = Pick<PlacedFitting, 'id' | 'supportedBy' | 'capabilities'>;

/**
 * Where a build's admitted drive gets to on the ground: its plan, the road wheels and the track runs it stands on, and
 * the leg that drives each, if any. It reads `parts` alone, so it answers without the build being assembled.
 */
export const driveReachOf = <Part extends RunningPart>(drive: DriveTopology, parts: readonly Part[]) => {
  const plan = drivePlanOf(drive);
  const legOf = (id: string): number | undefined => legCarrying(plan, id);
  const tracks = parts.filter(({ capabilities }) => capabilities.includes('track'));
  // A track wraps what it rests on: its sprocket, its idler and its road wheels.
  const trackOf = new Map(tracks.flatMap((track) => track.supportedBy.map((id) => [id, track] as const)));
  return {
    plan,
    roadWheels: parts.flatMap((part) =>
      !trackOf.has(part.id) && part.capabilities.includes('wheel') ? [{ part, leg: legOf(part.id) }] : [],
    ),
    // The sprocket drives the band, and the band every wheel it runs under, so a run takes the band's leg.
    runs: tracks.flatMap((track) => {
      const wrapped = parts.filter(({ id }) => trackOf.get(id) === track);
      return wrapped.length > 0 ? [{ track, wrapped, leg: legOf(track.id) }] : [];
    }),
  };
};

/** A wheel as the locks read it: the leg that drives it, and the end of its axle it is at. */
export interface LockWheel {
  readonly leg: number | undefined;
  readonly end: WheelEnd | undefined;
}

/**
 * The wheels the locks read, from a build's road wheels and then what runs in its bands. Only a road wheel is at an end
 * of its axle: a band turns everything under it as one, so an axle that drives a band offers no lock.
 */
export const lockWheelsOf = (
  sites: readonly { readonly id: string; readonly site?: { readonly position?: string | undefined } | undefined }[],
  road: readonly { readonly fittingId?: string | undefined; readonly leg: number | undefined }[],
  banded: readonly { readonly leg: number | undefined }[],
): readonly LockWheel[] => [
  ...road.map(({ fittingId, leg }) => ({
    leg,
    end: wheelEndOf(sites.find(({ id }) => id === fittingId)?.site?.position),
  })),
  ...banded.map(({ leg }) => ({ leg, end: undefined })),
];

/** What of a differential the wheels let it join: none unless there are wheels on two of its outputs. */
const effective = (divider: Divider, wheels: readonly LockWheel[]): Divider | undefined => {
  const onLegs = (legsOf: readonly number[]) => wheels.some(({ leg }) => leg !== undefined && legsOf.includes(leg));
  const outputs = divider.outputs.filter((output) =>
    'leg' in output ? wheels.some(({ leg, end }) => leg === output.leg && end === output.end) : onLegs(output),
  );
  // A wheel at neither end of a locked axle would be driven by neither.
  const stray = divider.outputs.some(
    (output) => 'leg' in output && wheels.some(({ leg, end }) => leg === output.leg && end === undefined),
  );
  return outputs.length > 1 && !stray ? { ...divider, outputs } : undefined;
};

/** Whether the drive passes through the part, or is wired on from it. An engine's own part gives it and passes none. */
export const carriesDrive = (fitting: DriveFitting): boolean =>
  [
    fitting.gearbox,
    fitting.finalDrive,
    fitting.split,
    fitting.coupled,
    fitting.lockable,
    fitting.lowRange,
    fitting.drive,
  ].some((value) => value !== undefined && value !== false);

/**
 * `drive` without what the parts in `failed` carry, so nothing is driven through them, whatever they are still wired
 * to. The engine stays, as a failed one is still the build's engine.
 */
export const workingDrive = (drive: DriveTopology, failed: ReadonlySet<string>): DriveTopology =>
  freezeSnapshot(
    drive.map((fitting) =>
      failed.has(fitting.id) && !fitting.engine ? { id: fitting.id, supportedBy: fitting.supportedBy } : fitting,
    ),
  ) as readonly DriveFitting[] as DriveTopology;

/** A drive and its wheels. */
interface Wheeled {
  readonly drive: DriveTopology;
  readonly wheels: readonly LockWheel[];
}

/** The differentials a drive's wheels let it join. */
const dividersOf = ({ drive, wheels }: Wheeled, engine: DriveFitting) =>
  walkDrive(drive, engine, new Set()).dividers.flatMap((divider) => effective(divider, wheels) ?? []);

/**
 * The locks the drive admitted as `placed` offers on `wheels`, or none for a build with no engine or no fitted
 * differential to lock. A stage is offered for each role some differential of which has wheels on two of its outputs,
 * so a build short of a wheel or a shaft skips the role it can no longer lock. `working` is what failed parts leave of
 * the drive: the same stages are offered, so a driver's choice stands, and each joins only what still works.
 */
export const driveLocksOf = (
  placed: DriveTopology,
  wheels: readonly LockWheel[],
  working?: Wheeled,
): DriveLocks | undefined => {
  const engine = engineAmong(placed);
  if (!(engine && placed.some(({ lockable }) => lockable))) {
    return undefined;
  }
  const dividers = dividersOf({ drive: placed, wheels }, engine);
  const roles = LOCK_ROLES.filter((role) => dividers.some((divider) => divider.role === role));
  const now = working ?? { drive: placed, wheels };
  const joined = working ? dividersOf(working, engine) : dividers;
  const whole = new Set(now.drive.flatMap(({ id, lockable }) => (lockable ? [id] : [])));
  const steps = roles.map((role, at): LockStep => {
    const upTo = joined.filter((divider) => roles.indexOf(divider.role) <= at);
    const lost = !dividers.some((divider) => divider.role === role && whole.has(divider.fittingId));
    return {
      role,
      dividers: upTo.filter((divider) => divider.role === role),
      couplings: walkDrive(now.drive, engine, new Set(upTo.map(({ fittingId }) => fittingId))).couplings,
      ...(lost && { lost }),
    };
  });
  const firstOpen = roles.findIndex((role) => dividers.some((divider) => divider.role === role && !divider.locked));
  const locked = firstOpen < 0 ? roles.length : firstOpen;
  return { steps, factory: locked > 0 ? roles[locked - 1]! : 'open', ends: now.wheels.map(({ end }) => end) };
};

/** Whether a split declares `output` itself, so a name an object inherits, such as `constructor`, is none. */
const hasOutput = (split: VehicleSplit | undefined, output: string | undefined): boolean =>
  split !== undefined && output !== undefined && Object.hasOwn(split, output);

/** Why the links wired at `sites` are unsound whatever is fitted: see `admitDrive`. */
const linkIssues = (sites: readonly DriveSite[], fitted: readonly DriveFitting[]): DriveIssue[] => {
  const siteOf = new Map(sites.map((site) => [site.id, site]));
  const miswired = fitted.flatMap(({ id, drive }): DriveIssue[] => {
    const wired = siteOf.get(id)?.drive;
    return wired?.from === drive?.from && wired?.output === drive?.output ? [] : [[id, 'is wired other than its site']];
  });
  const loops = (start: string): boolean => {
    let steps = 0;
    for (let at = siteOf.get(start)?.drive?.from; at !== undefined; at = siteOf.get(at)?.drive?.from) {
      steps += 1;
      if (at === start || steps > sites.length) {
        return true;
      }
    }
    return false;
  };
  const wiring = sites.flatMap(({ id, drive }): DriveIssue[] => {
    if (!drive) {
      return [];
    }
    if (!siteOf.has(drive.from) || drive.from === id) {
      return [[id, `is driven from "${drive.from}", which is no other site`]];
    }
    if (loops(id)) {
      return [[id, 'is driven round a loop']];
    }
    return drive.output === OWN_WHEELS
      ? [[id, `names "${OWN_WHEELS}", which is the part's own wheels and no output to a site`]]
      : [];
  });
  return [...miswired, ...wiring];
};

/** Why the parts fitted at sites whose links are sound cannot carry them: see `admitDrive`. */
const partIssues = (sites: readonly DriveSite[], fitted: readonly DriveFitting[]): DriveIssue[] => {
  const partAt = new Map(fitted.map((fitting) => [fitting.id, fitting]));
  const outputs = sites.flatMap(({ id, drive }): DriveIssue[] => {
    const source = drive && partAt.get(drive.from);
    if (!source) {
      return [];
    }
    if (source.split && !hasOutput(source.split, drive.output)) {
      return [[id, `must name one of the outputs of "${drive.from}"`]];
    }
    return !source.split && drive.output !== undefined
      ? [[id, `names an output of "${drive.from}", which has no split`]]
      : [];
  });
  const feeds = new Set(sites.flatMap(({ drive }) => drive?.from ?? []));
  const unsplit = fitted.flatMap(({ id, finalDrive, split }): DriveIssue[] =>
    finalDrive !== undefined && (split || feeds.has(id)) && !hasOutput(split, OWN_WHEELS)
      ? [[id, `shares the drive with its own wheels, so its split needs a "${OWN_WHEELS}" output`]]
      : [],
  );
  // Only wheel ends sharing an axle are divided by an open differential; any other division is the part's to declare.
  // What a vacant site will hold is unknown, so the parts fitted there now decide.
  const undivided = fitted.flatMap(({ id, split }): DriveIssue[] => {
    const fed = fitted.filter(({ drive }) => drive?.from === id);
    return !split && fed.length > 1 && fed.some(({ finalDrive }) => finalDrive === undefined)
      ? [[id, 'divides the drive between fittings and needs a split to say how']]
      : [];
  });
  /** A fitting and every fitted part its drive comes through, back to where the links end or reach a vacant site. */
  const comesThrough = (fitting: DriveFitting): readonly DriveFitting[] => {
    const through: DriveFitting[] = [];
    for (let at: DriveFitting | undefined = fitting; at; at = at.drive && partAt.get(at.drive.from)) {
      through.push(at);
    }
    return through;
  };
  const drivenThrough = fitted
    .filter(({ finalDrive }) => finalDrive !== undefined)
    .map(comesThrough)
    .filter((through) => through.some(({ engine }) => engine));
  // The plan has one low range for the whole drive, so a part that geared down only the axles behind it would be
  // taken for one that gears them all.
  const passedBy = fitted.flatMap(({ id, lowRange }): DriveIssue[] =>
    lowRange !== undefined && drivenThrough.some((through) => through.every((passed) => passed.id !== id))
      ? [[id, 'has a low range, so every driven axle must take its drive through it']]
      : [],
  );
  return [...outputs, ...unsplit, ...undivided, ...passedBy, ...factoryLockIssues(fitted)];
};

/**
 * One press engages the next role after the ones already locked, so what a build comes with locked must be the first of
 * its roles: a part of each role before a locked one is locked too.
 */
const factoryLockIssues = (fitted: readonly DriveFitting[]): DriveIssue[] => {
  let open: VehicleLockable['role'] | undefined;
  return LOCK_ROLES.flatMap((role): DriveIssue[] => {
    const ofRole = fitted.filter(({ lockable }) => lockable?.role === role);
    if (ofRole.some(({ lockable }) => !lockable!.initiallyLocked)) {
      open ??= role;
    }
    const unlocked = open;
    return unlocked === undefined
      ? []
      : ofRole.flatMap(({ id, lockable }): DriveIssue[] =>
          lockable!.initiallyLocked ? [[id, `comes locked while a ${unlocked} differential comes open`]] : [],
        );
  });
};

/**
 * A fitting's drive data as a copy nothing else holds, frozen through, so a drive stays as it was admitted whatever
 * becomes of the fittings it was read from.
 */
const ownedDrive = ({
  id,
  supportedBy,
  engine,
  gearbox,
  finalDrive,
  split,
  coupled,
  lockable,
  lowRange,
  drive,
}: DriveFitting) =>
  freezeSnapshot(
    structuredClone({
      id,
      supportedBy,
      ...(engine ? { engine } : {}),
      ...(gearbox ? { gearbox } : {}),
      ...(finalDrive === undefined ? {} : { finalDrive }),
      ...(split ? { split } : {}),
      ...(coupled === undefined ? {} : { coupled }),
      ...(lockable ? { lockable } : {}),
      ...(lowRange === undefined ? {} : { lowRange }),
      ...(drive ? { drive } : {}),
    }),
  );

/**
 * The one admission of a build's drive, for a blueprint as it loads and for a live build each time it is made, changed
 * or restored. `sites` are where its links are wired, a blueprint's fittings or a live build's sites, and `fitted` the
 * parts standing at them. A vacant site gives nothing, so a link from it interrupts the drive and is no fault: taking a
 * part off never makes a sound build unsound, and only fitting one can.
 */
export const admitDrive = (sites: readonly DriveSite[], fitted: readonly DriveFitting[]): DriveAdmission => {
  const wiring = linkIssues(sites, fitted);
  // The part rules follow links back towards the engine, which only ends on links that are sound.
  const issues = wiring.length > 0 ? wiring : partIssues(sites, fitted);
  return issues.length > 0
    ? { ok: false, issues }
    : { ok: true, topology: freezeSnapshot(fitted.map(ownedDrive)) as DriveTopology };
};

/** Reverse, as a gear of the box; the forward gears count up from one. */
export const REVERSE_GEAR = -1;
/** No gear: the engine turns free of the wheels. */
export const NEUTRAL_GEAR = 0;

/** Which of its two ranges a drive with a low range is in. */
export type DriveRange = 'high' | 'low';

/** What the driver asks of the drive on one step: how far the throttle is open, and whether the starter is held. */
export interface DriveDemand {
  readonly throttle: number;
  readonly starter: boolean;
}

/** What the drive did on a step. */
export interface DriveReading {
  /** `REVERSE_GEAR`, `NEUTRAL_GEAR`, or a forward gear from one. */
  readonly gear: number;
  /** The engine's speed, between idle and the redline while it runs, and none while it is stopped. */
  readonly revs: number;
  /** Whether the engine is stopped, stalled or switched off, and waits for the starter. */
  readonly stopped: boolean;
  /** The range the drive is in; none on a build with no part that offers a low one. */
  readonly range?: DriveRange;
  /** The driver's locks that are in; none on a build with no differential to lock. */
  readonly locks?: LockStage;
  /**
   * How far the clutch is in, from none while it is out to one while it is closed, so a clutch pedal shows what the
   * clutch that works itself does. A box that shifts itself has no clutch pedal, and reads closed.
   */
  readonly clutchEngagement: number;
  /** The torque each wheel is driven with, in newton metres, positive towards the nose; a closed throttle brakes. */
  readonly torques: readonly number[];
}

/**
 * How a model's wheels answer to the drive: the speed each wheel ends the step at, in radians a second along the nose,
 * if the powertrain drives the wheels with `torques`, with the tyres, the brakes and any couplings at work.
 */
export type DriveAnswer = (torques: readonly number[]) => readonly number[];

/** A build's wheels as a powertrain's step finds them. */
export interface StepWheels {
  /** How fast each wheel turns, in radians a second along the nose. */
  readonly speeds: readonly number[];
  /**
   * How much of the asked drive each wheel takes, from -1 to 1 along the gear's own direction: a track run against the
   * other turns the build. The engine's own braking is not weighted: it holds back whatever way the wheels turn.
   */
  readonly weights: readonly number[];
  /** How the wheels answer to the drive, which the redline holds them to. */
  readonly answer: DriveAnswer;
  /** The wheels an automatic box chooses its gear from; every wheel when left out. */
  readonly grounded?: (wheel: number) => boolean;
}

/** Revolutions per minute for one radian a second. */
export const REVS_PER_RADIAN = 30 / Math.PI;

/** The torque curve's value at `revs`, held to its ends. */
export const curveAt = (curve: VehicleEngine['torqueCurve'], revs: number): number => {
  const next = curve.findIndex(([speed]) => speed >= revs);
  if (next <= 0) {
    return curve[Math.max(0, next)]![1];
  }
  const [[lowRevs, low], [highRevs, high]] = [curve[next - 1]!, curve[next]!];
  return low + ((high - low) * (revs - lowRevs)) / (highRevs - lowRevs);
};

/** How many times a share is halved in the search for the most of it that keeps a bound. */
const SHARE_HALVINGS = 8;

/**
 * The most of a whole that `keeps` a bound: `whole` where that keeps it, and otherwise the most a fixed count of
 * halvings finds that does, or none. Every share above none that it settles on has been tried, so the bound holds
 * there whatever the wheels do.
 */
const shareKept = (keeps: (share: number) => boolean, whole: number): number => {
  if (keeps(whole)) {
    return whole;
  }
  let [share, step] = [0, 1 / 2];
  for (let halving = 0; halving < SHARE_HALVINGS; halving++) {
    if (keeps(share + step)) {
      share += step;
    }
    step /= 2;
  }
  return share;
};

/** Where the engine pulls hardest: the revs of its torque curve's peak. */
export const peakRevsOf = ({ torqueCurve }: VehicleEngine): number =>
  torqueCurve.reduce((peak, point) => (point[1] > peak[1] ? point : peak))[0];

type ManualGearbox = Extract<VehicleGearbox, { shift: 'manual' }>;
type AutomaticGearbox = Extract<VehicleGearbox, { shift: 'automatic' }>;

/** What an automatic box chooses its gear by on one step, from the wheels on the ground. */
interface GearChoice {
  readonly throttle: number;
  /** The gearbox's output speed from the wheels on the ground, or none while none is. */
  readonly onGround: number | undefined;
  /**
   * The net torque a gear would put on the wheels this step at the speed of the wheels on the ground: its drive for
   * the share the limiter would pass it and the engine's braking, never below none.
   */
  readonly pullIn: (gear: number) => number;
}

/** What the engine and the box put on the gearbox's output on one step, before the legs share it out. */
interface Output {
  readonly revs: number;
  /** Newton metres along the gear, which each wheel takes by its weight. */
  readonly drive: number;
  /** Newton metres along the nose, which every wheel takes alike. */
  readonly braking: number;
  /** Whether the pedal is up while the wheels turn the engine above idle, where it is fed no fuel. */
  readonly overrun?: true;
}

/** What a running engine did over one drive step, which the fuel it burns follows from. */
export interface EngineWork {
  readonly revs: number;
  /** The share of the step the engine was fed fuel: none on the overrun, and less than all at the limiter. */
  readonly firing: number;
  /** The torque it gave at the crank over the step, in newton metres, the engine's braking apart. */
  readonly crankNewtonMetres: number;
}

/** The whole of a `Powertrain`'s state between two steps, as plain data: what a save holds of it. */
export interface PowertrainState {
  readonly running: boolean;
  /**
   * How long the starter has been held towards the next start or stop; absent once it has made one, until it is let go.
   */
  readonly starterHeld?: number;
  readonly gear: number;
  readonly low: boolean;
  readonly shifting: number;
  /**
   * How long a manual box's clutch has slipped towards a stall. Counted up, so none is a rested clutch in whatever box
   * is fitted, or in none.
   */
  readonly slipped: number;
  readonly pullingAway: boolean;
  readonly engagement: number;
  /** The driver's locks, where they differ from what the build comes with. */
  readonly locks?: LockStage;
}

/** What asking for the next stage of the locks did: the stage now in, or why nothing changed. */
export type LockChange =
  | { readonly ok: true; readonly stage: LockStage; readonly unchanged?: true }
  | { readonly ok: false; readonly refusal: 'unfitted' | 'incomplete' | 'tooFast' };

/**
 * An engine through a gearbox, driven by what the wheels do. The driver's shifts come in through `shift` and the pedal
 * through `step`, so a shift the box refuses is gone and cannot take hold later by itself.
 *
 * An engine whose drive turns no wheel runs as it does in neutral whatever gear is in, so nothing stalls it. Without a
 * gearbox it is in neutral and the box takes no shift.
 *
 * A stopped engine gives nothing, under either box, until the starter has been held for its start time. Holding the
 * starter that long on a running engine stops it. The starter has to be let go between the two, so a key held on past a
 * start does not stop the engine again. Besides its driver only a stall stops it.
 *
 * An automatic box takes a shift as its selector: reverse, neutral or drive. In drive it shifts to the gear that pulls
 * hardest at the wheels, by the engine's torque curve, and holds the gear it is in while no other pulls much harder.
 * Under the throttle a gear pulls with what the limiter would leave it from the wheels on the ground, its drive for
 * the share of the step it passes less the engine's braking for the rest, so a gear the wheels would race past its
 * redline pulls only what holds them there. That shifts it up as the road's speed reaches the redline, and keeps it
 * from hunting where a grade or a spinning tyre holds the wheels back: the gear below, held at its redline, still pulls
 * what holds them, while the gear above pulls less. Under the throttle its engine never turns slower than its peak
 * torque, so a car pulls away at full strength, and it never stalls.
 *
 * A manual box holds the gear the driver asked for behind a clutch that works itself. A shift leaves the drive open
 * for a moment. While the wheels would turn the engine below its idle the clutch slips: off the throttle it is simply
 * open, so stopping in gear costs nothing, and under the throttle it holds the engine at the revs the pedal asks for,
 * from idle with the pedal barely open to the peak torque with it down, but only for as long as the box allows before
 * the engine stalls. First gear reaches the idle speed long before that and a high
 * gear from a standstill does not.
 *
 * Pulling away, the clutch goes on slipping past idle and closes only once the wheels turn the engine at the revs it
 * is held at, as a driver holds the revs up and lets the clutch in as the wheels catch up. Closed at idle, an engine
 * whose torque there spins the tyres no longer would lug the build up from idle short of its grip. A closed clutch
 * stays closed while the engine lugs down to idle. Closing the throttle, a shift or a change of range ends pulling
 * away, as the driver then lets the clutch in at whatever speed above idle the wheels turn the engine. Holding the
 * revs up past idle risks no stall, so it does not spend the slip the box allows.
 *
 * Either box refuses a gear the wheels would turn the engine backwards in faster than its idle, and a manual box one
 * that would turn it past its redline. Reverse is a gear of the box, so its speed follows from the redline and the
 * reverse ratio, with no limit of its own.
 *
 * The redline holds the engine there, as a rev limiter does: no step's drive takes the wheels past turning the engine
 * at its redline. Where the whole drive would, the step gives the most of it that does not, as the model's wheels
 * answer to it, and none where even none would. A limiter cuts the fuel or the spark many times a step, so over a
 * step it gives the torque that holds the revs at the limit; a drive cut for whole steps would let the wheels race
 * past the redline on one and drop to the road's speed on the next, and a tyre spun at its grip would lose its slip.
 * For the share of the step the fuel is cut, the wheels turn a closed engine at its redline, which drags them by its
 * braking torque, so wheels that would race past the redline even with no drive are held back as an engine holds a
 * car down a hill.
 *
 * A build with a part that offers a low range starts in the high one, and `changeRange` moves it to the other. The low
 * range gears down everything behind the box, so every gear pulls harder and runs out sooner. Its dogs have no
 * synchromesh, so the range changes only near a standstill: while the wheels would turn the engine slower than its idle
 * in first gear of the low range, which is the slowest the build drives with its clutch closed. A change asked for
 * faster than that is refused.
 */
export class Powertrain {
  private readonly plan: DrivePlan;
  private readonly legOf: readonly (number | undefined)[];
  private readonly wheelsOnLeg: readonly number[];
  private readonly drivesWheel: boolean;
  private readonly stepSimSeconds: number;
  /**
   * The revs of the engine's peak torque: an automatic box keeps the engine at least this fast under the throttle, and
   * a manual box's slipping clutch holds it here with the pedal down.
   */
  private readonly launchRevs: number;
  private running: boolean;
  /** See `PowertrainState.starterHeld`. */
  private starterHeld: number | undefined = 0;
  private gear = 1;
  /** Whether the low range is in. */
  private low = false;
  /** The driver's locks that are in. */
  private locked: LockStage;
  /** How much longer a manual box's shift leaves the drive open. */
  private shifting = 0;
  /** See `PowertrainState.slipped`. */
  private slipped = 0;
  /** Whether a manual box's clutch is slipping to pull the build away, until the wheels turn the engine at `heldRevs`. */
  private pullingAway = false;
  /**
   * How far a manual box's clutch was in on the last step it drove a gear through: out at first, as a build starts in
   * gear at a standstill. See `selected` for the clutch at any moment.
   */
  private engagement = 0;
  /**
   * What the engine did on the last drive step, until `takeWork` takes it. A hard-private field, as it is no part of the
   * powertrain's state: what compares two cars by their fields must not see it.
   */
  #work: EngineWork | undefined;

  /**
   * `legOf` gives, for each wheel, the index in `plan.legs` of the leg that drives it, if any. `from` is a saved
   * powertrain's state, or whether the engine of a new one, in first gear, is running.
   */
  constructor(
    plan: DrivePlan,
    legOf: readonly (number | undefined)[],
    timestepSeconds: number,
    from: PowertrainState | Pick<PowertrainState, 'running'> = { running: true },
  ) {
    this.plan = plan;
    this.launchRevs = peakRevsOf(plan.engine);
    this.legOf = legOf;
    this.wheelsOnLeg = plan.legs.map((_, leg) => legOf.filter((own) => own === leg).length);
    this.drivesWheel = drivesAWheel(legOf);
    this.stepSimSeconds = timestepSeconds;
    this.running = from.running;
    this.gear = plan.gearbox ? 1 : NEUTRAL_GEAR;
    if ('gear' in from) {
      this.starterHeld = from.starterHeld;
      // A gearbox changed at rest may have fewer gears than the one left in, or be gone.
      this.gear = plan.gearbox ? Math.min(from.gear, plan.gearbox.ratios.length) : NEUTRAL_GEAR;
      // A gear wear has taken drops out.
      if (this.gearLost(this.gear)) {
        this.gear = NEUTRAL_GEAR;
      }
      this.low = from.low;
      this.shifting = from.shifting;
      this.slipped = from.slipped;
      this.pullingAway = from.pullingAway;
      this.engagement = from.engagement;
    }
    this.locked = ('gear' in from ? from.locks : undefined) ?? plan.locks?.factory ?? 'open';
  }

  state(): PowertrainState {
    const { running, starterHeld, gear, low, shifting, slipped, pullingAway, engagement, locked } = this;
    const { locks } = this.plan;
    return {
      ...(locks && locked !== locks.factory ? { locks: locked } : {}),
      running,
      ...(starterHeld === undefined ? {} : { starterHeld }),
      gear,
      low,
      shifting,
      slipped,
      pullingAway,
      engagement,
    };
  }

  get stopped(): boolean {
    return !this.running;
  }

  /** Whether wear has taken the forward gear `gear` from the box. */
  gearLost(gear: number): boolean {
    const { gearbox, condition } = this.plan;
    return condition?.topGear !== undefined && gear > condition.topGear && gear <= gearbox!.ratios.length;
  }

  /** Whether a request for the forward gear `gear` is refused for wear; a box that shifts itself picks its own. */
  refusesForWear(gear: number): boolean {
    return this.plan.gearbox?.shift === 'manual' && this.gearLost(gear);
  }

  /** What the engine's curve gives at `revs`, less what wear has taken. */
  private curveTorque(revs: number): number {
    const torque = curveAt(this.plan.engine.torqueCurve, revs);
    const scale = this.plan.condition?.torqueScale;
    return scale === undefined ? torque : torque * scale;
  }

  /** What the engine did on the drive step since the last call; undefined when there was none, or it is stopped. */
  takeWork(): EngineWork | undefined {
    const work = this.#work;
    this.#work = undefined;
    return work;
  }

  /**
   * Stops the engine for want of what it runs on, fuel or a part. A starter held through it has to be let go before it
   * cranks again.
   */
  cutOut(): void {
    this.stop();
    this.starterHeld = undefined;
  }

  /** Starts the starter's count again, for a key not held, on a step that does not drive the build. */
  releaseStarter(): void {
    this.starterHeld = 0;
  }

  /** Whether the box is in reverse, so the pedal drives the build astern. */
  get astern(): boolean {
    return this.gear === REVERSE_GEAR;
  }

  /**
   * The gear, the range and the clutch as the drive has them now. A step's reading holds them too, but a shift or a
   * change of range changes them, so a model that does not step a build it holds still shows its driver the change
   * from here.
   */
  get selected(): Pick<DriveReading, 'gear' | 'range' | 'locks' | 'clutchEngagement'> {
    return {
      gear: this.gear,
      ...(this.plan.lowRange === undefined ? {} : { range: this.low ? 'low' : 'high' }),
      ...(this.plan.locks ? { locks: this.locked } : {}),
      clutchEngagement: this.clutchNow(),
    };
  }

  /**
   * How far the clutch is in: in for a box that shifts itself and in neutral, which need it out for nothing; out for a
   * stopped engine, which is started with it out, and while a shift or a change of range opens the drive; and in
   * gear, as far as the last step that drove the gear let it in.
   */
  private clutchNow(): number {
    const { gearbox } = this.plan;
    if (!gearbox || gearbox.shift === 'automatic') {
      return 1;
    }
    if (!this.running) {
      return 0;
    }
    if (this.gear === NEUTRAL_GEAR || !this.drivesWheel) {
      return 1;
    }
    return this.shifting > 0 ? 0 : this.engagement;
  }

  /** Asked only of a gear a box is in. */
  private ratioOf(gear: number): number {
    const gearbox = this.plan.gearbox!;
    return gear === REVERSE_GEAR ? gearbox.reverseRatio : gearbox.ratios[gear - 1]!;
  }

  /** The ratio the range the drive is in gears everything behind the box down by: one in the high range. */
  private get rangeRatio(): number {
    return this.low ? (this.plan.lowRange ?? 1) : 1;
  }

  /**
   * The speed of the gearbox's output, along the nose, from how fast the wheels it drives are turning. Only the wheels
   * `counted` lists turn it, so a gear can be chosen from the wheels on the ground.
   */
  private outputSpeed(speeds: readonly number[], counted: (wheel: number) => boolean = () => true): number | undefined {
    const behind = this.speedBehindRange(speeds, counted);
    return behind === undefined ? undefined : behind * this.rangeRatio;
  }

  /** What `outputSpeed` would be in the high range: the speed of the drive behind the part that gears the range. */
  private speedBehindRange(
    speeds: readonly number[],
    counted: (wheel: number) => boolean = () => true,
  ): number | undefined {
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

  /**
   * The road speed in metres a second, along the nose, that the drive behind the range turning at the wheels' `speeds`
   * stands for: what the driven wheels, of rolling `radii`, would roll the build at without slipping. A speedometer is
   * driven from that shaft, so it shows a spinning or a locked wheel as the gearbox feels it, in either range. None for
   * a build whose drive turns no wheel.
   */
  roadSpeed(speeds: readonly number[], radii: readonly number[]): number | undefined {
    const shaft = this.speedBehindRange(speeds);
    const perMetre = this.speedBehindRange(radii.map((radius) => 1 / radius));
    return shaft === undefined || !perMetre ? undefined : shaft / perMetre;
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
    const { gearbox } = this.plan;
    return gearbox !== undefined && this.shiftIn(gearbox, to, speeds);
  }

  /** Whether the box takes the forward gear `to`; an automatic picks its own, so any asks it to drive forwards. */
  private hasGear({ shift, ratios }: VehicleGearbox, to: number): boolean {
    return (
      Number.isInteger(to) && to >= 1 && (shift === 'automatic' || (to <= ratios.length && !this.refusesForWear(to)))
    );
  }

  /**
   * The gear a box that shifts itself takes drive up in: first, or, where wear has left it too few gears to count on
   * shifting out of first, the lowest one the shaft would not over-rev the engine in. None where every gear would.
   */
  private driveGear(output: number): number | undefined {
    const top = this.plan.condition?.topGear;
    if (top === undefined) {
      return 1;
    }
    for (let gear = 1; gear <= top; gear++) {
      if (this.turningIn(gear, output) <= this.plan.engine.redlineRevs) {
        return gear;
      }
    }
    return undefined;
  }

  private shiftIn(gearbox: VehicleGearbox, to: number, speeds: readonly number[]): boolean {
    const { engine } = this.plan;
    const automatic = gearbox.shift === 'automatic';
    if (to === NEUTRAL_GEAR) {
      this.gear = NEUTRAL_GEAR;
      return true;
    }
    if (to !== REVERSE_GEAR && !this.hasGear(gearbox, to)) {
      return false;
    }
    const forward = this.gear > NEUTRAL_GEAR;
    if (to === this.gear || (automatic && forward && to > NEUTRAL_GEAR)) {
      return true;
    }
    const output = this.outputSpeed(speeds) ?? 0;
    const gear = automatic && to > NEUTRAL_GEAR ? this.driveGear(output) : to;
    if (gear === undefined) {
      return false;
    }
    const turning = this.turningIn(gear, output);
    if (turning < -engine.idleRevs || (!automatic && turning > engine.redlineRevs)) {
      return false;
    }
    this.gear = gear;
    this.shifting = automatic ? 0 : gearbox.shiftSimSeconds;
    this.pullingAway = false;
    return true;
  }

  /**
   * Asks for the other range, given each wheel's speed as `step` takes it. Returns whether the drive took it: a build
   * without a low range has none to change to, and one that rolls faster than a crawl refuses. A manual box leaves the
   * drive open for the change as it does for a shift.
   */
  changeRange(speeds: readonly number[]): boolean {
    const { gearbox, engine, lowRange } = this.plan;
    if (lowRange === undefined || !gearbox) {
      return false;
    }
    const crawling = Math.abs(this.speedBehindRange(speeds) ?? 0) * lowRange * gearbox.ratios[0]! * REVS_PER_RADIAN;
    if (crawling >= engine.idleRevs) {
      return false;
    }
    this.low = !this.low;
    this.shifting = gearbox.shift === 'manual' ? gearbox.shiftSimSeconds : 0;
    this.pullingAway = false;
    return true;
  }

  /** Releases every lock, at any speed. With none in, the selection stays as it was and says so. */
  releaseLocks(): LockChange {
    if (!this.plan.locks) {
      return { ok: false, refusal: 'unfitted' };
    }
    if (this.locked === 'open') {
      return { ok: true, stage: 'open', unchanged: true };
    }
    this.locked = 'open';
    return { ok: true, stage: 'open' };
  }

  /**
   * Asks for the next stage of the driver's locks, given each wheel's speed as `step` takes it: the next role the build
   * can lock is added to those in, and from the last of them every lock is released.
   */
  changeLocks(speeds: readonly number[]): LockChange {
    const { locks } = this.plan;
    if (!locks) {
      return { ok: false, refusal: 'unfitted' };
    }
    const at = locks.steps.findIndex(({ role }) => role === this.locked);
    const next = locks.steps.slice(at + 1).find(({ lost }) => !lost);
    if (!next) {
      return this.locked === 'open' ? { ok: false, refusal: 'incomplete' } : this.releaseLocks();
    }
    const refusal = this.engagementRefusal(next, speeds);
    if (refusal) {
      return { ok: false, refusal };
    }
    this.locked = next.role;
    return { ok: true, stage: next.role };
  }

  /**
   * Why `step` cannot be engaged: its dogs have no synchromesh, so every shaft it joins must turn the engine slower than
   * its idle in first gear of the lowest range. Each shaft is judged by itself, since two wheels racing opposite ways
   * average to none.
   */
  private engagementRefusal({ dividers }: LockStep, speeds: readonly number[]): 'incomplete' | 'tooFast' | undefined {
    const { gearbox, engine, lowRange = 1, legs, locks } = this.plan;
    if (!gearbox) {
      return 'incomplete';
    }
    const shaftOf = shaftsOn(legs, this.legOf, locks!.ends);
    const tooFast = dividers
      .flatMap(({ outputs }) => outputs)
      .some((output) => {
        const speed = shaftOf(output).reduce((sum, { wheel, gain }) => sum + gain * speeds[wheel]!, 0);
        return Math.abs(speed) * lowRange * gearbox.ratios[0]! * REVS_PER_RADIAN >= engine.idleRevs;
      });
    return tooFast ? 'tooFast' : undefined;
  }

  /** The torque an automatic box's engine makes at `revs` with the throttle open: never slower than its peak torque. */
  private torqueAt(revs: number): number {
    return this.curveTorque(Math.max(revs, this.launchRevs));
  }

  /** The speed of an engine the wheels do not turn: it follows the pedal from idle to the redline. */
  private freeRevs(throttle: number): number {
    const { idleRevs, redlineRevs } = this.plan.engine;
    return idleRevs + throttle * (redlineRevs - idleRevs);
  }

  /**
   * The forward gear an automatic box moves to from `gear` at an output `speed` of the wheels on the ground. Under the
   * throttle it weighs each gear by the net torque it would put on the wheels, `pullIn`, the same torque the step
   * passes them, so a part-open throttle weighs the engine's braking as the wheels feel it.
   */
  private nextGear(
    { ratios, shiftMargin }: AutomaticGearbox,
    gear: number,
    speed: number,
    { throttle, pullIn }: GearChoice,
  ): number {
    const { idleRevs, redlineRevs } = this.plan.engine;
    const highest = this.plan.condition?.topGear ?? ratios.length;
    const revsIn = (at: number) => speed * ratios[at - 1]! * REVS_PER_RADIAN;
    if (throttle > 0) {
      const holding = pullIn(gear);
      if (gear < highest && pullIn(gear + 1) > holding * (1 + shiftMargin)) {
        return gear + 1;
      }
      return gear > 1 && pullIn(gear - 1) > holding * (1 + shiftMargin) ? gear - 1 : gear;
    }
    if (gear < highest && revsIn(gear) > redlineRevs) {
      return gear + 1;
    }
    return gear > 1 && revsIn(gear) < idleRevs ? gear - 1 : gear;
  }

  /**
   * An automatic box in gear. The engine's revs and its pull follow every wheel, so a wheel spinning in the air races
   * the engine to the redline, where the limiter holds it, but the gear is chosen from the wheels on the ground, as a
   * transmission that detects wheelspin does, and is held while none is.
   */
  private automatic(gearbox: AutomaticGearbox, output: number, choice: GearChoice): Output {
    if (this.gear > NEUTRAL_GEAR && choice.onGround !== undefined) {
      this.gear = this.nextGear(gearbox, this.gear, Math.abs(choice.onGround), choice);
    }
    return this.automaticIn(this.gear, choice.throttle, output);
  }

  /** What an automatic box in `gear` puts on its output at an output speed of `output`. */
  private automaticIn(gear: number, throttle: number, output: number): Output {
    const { engine } = this.plan;
    const ratio = this.ratioOf(gear);
    const raw = Math.abs(output) * ratio * REVS_PER_RADIAN;
    const coupled = Math.min(Math.max(raw, engine.idleRevs), engine.redlineRevs);
    // A slipping clutch passes no braking, so it follows the speed the wheels turn the engine at, not the raised one.
    const rev = (coupled - engine.idleRevs) / (engine.redlineRevs - engine.idleRevs);
    return {
      revs: throttle > 0 ? Math.min(Math.max(coupled, this.launchRevs), engine.redlineRevs) : coupled,
      drive: throttle * this.torqueAt(raw) * ratio,
      braking: -Math.sign(output) * (1 - throttle) * engine.brakingNm * rev * ratio,
      ...(throttle <= 0 && raw > engine.idleRevs && { overrun: true }),
    };
  }

  /** A manual box in gear with its engine running; it stalls the engine when the clutch has slipped for too long. */
  private manual(gearbox: ManualGearbox, throttle: number, output: number): Output {
    const { engine } = this.plan;
    const turning = this.turningIn(this.gear, output);
    const ratio = this.ratioOf(this.gear);
    this.pullingAway &&= throttle > 0 && turning < this.heldRevs(throttle);
    if (turning >= engine.idleRevs) {
      this.restClutch();
      if (this.pullingAway) {
        return this.slipping(throttle, ratio, turning);
      }
      this.engagement = 1;
      const revs = Math.min(turning, engine.redlineRevs);
      const rev = (revs - engine.idleRevs) / (engine.redlineRevs - engine.idleRevs);
      return {
        revs,
        drive: throttle * this.curveTorque(turning) * ratio,
        braking: -Math.sign(output) * (1 - throttle) * engine.brakingNm * rev * ratio,
        ...(throttle <= 0 && turning > engine.idleRevs && { overrun: true }),
      };
    }
    if (throttle <= 0) {
      // Off the throttle below idle the clutch is out, as a driver stopping in gear holds it.
      this.engagement = 0;
      this.restClutch();
      return { revs: engine.idleRevs, drive: 0, braking: 0 };
    }
    this.slipped += this.stepSimSeconds;
    if (this.slipped >= gearbox.slipSimSeconds) {
      this.stop();
      // The starter, if held, cranks the stalled engine from here.
      this.starterHeld = 0;
      return { revs: 0, drive: 0, braking: 0 };
    }
    this.pullingAway = true;
    return this.slipping(throttle, ratio, turning);
  }

  /** A step on which the clutch does not slip under load gives back that much of the time it has slipped. */
  private restClutch(): void {
    this.slipped = Math.max(0, this.slipped - this.stepSimSeconds);
  }

  /**
   * Where a manual box's slipping clutch holds the engine: from idle with the pedal barely open to its peak torque with
   * it down, as a driver revs no higher than the pull they ask for needs.
   */
  private heldRevs(throttle: number): number {
    return this.launchRevs - (1 - throttle) * (this.launchRevs - this.plan.engine.idleRevs);
  }

  /**
   * A manual box's clutch slipping under the throttle: it holds the engine at `heldRevs` and passes no braking. It is in
   * as far as the wheels, `turning` the engine, have caught up with those revs, as a driver lets it in.
   */
  private slipping(throttle: number, ratio: number, turning: number): Output {
    const revs = this.heldRevs(throttle);
    this.engagement = Math.min(Math.max(turning / revs, 0), 1);
    return { revs, drive: throttle * this.curveTorque(revs) * ratio, braking: 0 };
  }

  private stop(): void {
    this.running = false;
    this.engagement = 0;
    this.pullingAway = false;
  }

  /**
   * One step of the starter key: held for the engine's start time it starts a stopped engine or stops a running one,
   * and letting go starts the count again.
   */
  private turnKey(starter: boolean): void {
    if (!starter) {
      this.releaseStarter();
      return;
    }
    if (this.starterHeld === undefined) {
      return;
    }
    this.starterHeld += this.stepSimSeconds;
    if (this.starterHeld < this.plan.engine.startSimSeconds) {
      return;
    }
    this.starterHeld = undefined;
    if (this.running) {
      this.stop();
    } else if (!this.plan.condition?.seized) {
      this.running = true;
      this.slipped = 0;
    }
  }

  private outputOf({ throttle, starter }: DriveDemand, output: number, ground: Omit<GearChoice, 'throttle'>): Output {
    const { gearbox } = this.plan;
    const wasRunning = this.running;
    this.turnKey(starter);
    if (!this.running) {
      return { revs: 0, drive: 0, braking: 0 };
    }
    // The step that completes a start still drives nothing, and may be the last one a standing car gets.
    if (!wasRunning) {
      return { revs: this.plan.engine.idleRevs, drive: 0, braking: 0 };
    }
    const shifting = this.shifting > 0;
    this.shifting = Math.max(0, this.shifting - this.stepSimSeconds);
    if (shifting) {
      // The step that ends a shift drove no gear, so the clutch is still out until one does.
      this.engagement = 0;
    }
    // Asked before either box is: no clutch slips and stalls an engine that drives nothing, and no automatic holds
    // its pull-away revs.
    if (shifting || this.gear === NEUTRAL_GEAR || !(gearbox && this.drivesWheel)) {
      return { revs: this.freeRevs(throttle), drive: 0, braking: 0 };
    }
    return gearbox.shift === 'manual'
      ? this.manual(gearbox, throttle, output)
      : this.automatic(gearbox, output, { throttle, ...ground });
  }

  /**
   * The share of a step's drive the redline lets through: all of it where `torquesAt` the whole of it leaves the
   * wheels turning the engine no faster than its redline as `answer` has them end the step, otherwise the most of it
   * that does, or none. Only the `counted` wheels turn the engine in `gear`.
   */
  private redlineShare(
    gear: number,
    torquesAt: (share: number) => readonly number[],
    answer: DriveAnswer,
    counted?: (wheel: number) => boolean,
  ): number {
    const { redlineRevs } = this.plan.engine;
    const turningAt = (speeds: readonly number[]) => this.turningIn(gear, this.outputSpeed(speeds, counted) ?? 0);
    return shareKept((share) => turningAt(answer(torquesAt(share))) <= redlineRevs, 1);
  }

  /** One step: the torque at each wheel, given what the driver asks and the `wheels` as the step finds them. */
  step(demand: DriveDemand, { speeds, weights, answer, grounded = () => true }: StepWheels): DriveReading {
    const { legs, engine } = this.plan;
    const output = this.outputSpeed(speeds) ?? 0;
    const { rangeRatio } = this;
    /**
     * Each wheel's torque in `gear` when the limiter passes the share `passed` of the engine's `drive` and `braking`.
     * For the rest of the step it cuts the fuel, and the wheels turn a closed engine at its redline, which drags them.
     */
    const torquesIn = (gear: number, { drive, braking }: Output) => {
      const along = gear === REVERSE_GEAR ? -drive : drive;
      const overrun = drive > 0 ? -Math.sign(output) * engine.brakingNm * this.ratioOf(gear) : 0;
      return (passed: number) =>
        this.legOf.map((leg, wheel) => {
          if (leg === undefined) {
            return 0;
          }
          const { share, finalDrive } = legs[leg]!;
          const net = passed * (along * weights[wheel]! + braking) + (1 - passed) * overrun;
          return (share * finalDrive * rangeRatio * net) / this.wheelsOnLeg[leg]!;
        });
    };
    const onGround = this.outputSpeed(speeds, grounded);
    const pullIn = (gear: number) => {
      const torquesAt = torquesIn(gear, this.automaticIn(gear, demand.throttle, onGround ?? 0));
      const net = torquesAt(this.redlineShare(gear, torquesAt, answer, grounded)).reduce(
        (sum, torque) => sum + torque,
        0,
      );
      return Math.max(0, net);
    };
    const engaged = this.outputOf(demand, output, { onGround, pullIn });
    const torquesAt = torquesIn(this.gear, engaged);
    const through = engaged.drive > 0 ? this.redlineShare(this.gear, torquesAt, answer) : 1;
    const revs = through < 1 ? engine.redlineRevs : engaged.revs;
    this.#work = this.running
      ? {
          revs,
          firing: engaged.overrun ? 0 : through,
          // Only a gear the engine drives through has a drive, so the ratio is one the box holds.
          crankNewtonMetres: engaged.drive > 0 ? (through * engaged.drive) / this.ratioOf(this.gear) : 0,
        }
      : undefined;
    return {
      ...this.selected,
      revs,
      stopped: !this.running,
      torques: torquesAt(through),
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
  const share = shareKept(keepsOrder, WHOLE_PASS);
  turning.forEach(({ wheels }, at) => {
    for (const { wheel, gain } of wheels) {
      torques[wheel]! += gain * (share * passes[at]!);
    }
  });
};

/**
 * The wheels of one output as one shaft, each with its gain; `ends` gives each wheel's end of its axle, which an output
 * of one end of a locked axle needs.
 */
const shaftsOn = (
  legs: readonly DriveLeg[],
  legOf: readonly (number | undefined)[],
  ends: readonly (WheelEnd | undefined)[] = [],
) => {
  const wheelsOn = (leg: number) => legOf.filter((own) => own === leg).length;
  /** One end of a locked axle is a shaft of its own, geared by the axle's final drive. */
  const endShaftOf = ({ leg, end }: LegEnd): readonly ShaftWheel[] => {
    const atEnd = legOf.flatMap((own, wheel) => (own === leg && ends[wheel] === end ? [wheel] : []));
    return atEnd.map((wheel) => ({ wheel, gain: legs[leg]!.finalDrive / atEnd.length }));
  };
  return (output: CoupledOutput): readonly ShaftWheel[] => {
    if ('leg' in output) {
      return endShaftOf(output);
    }
    const driving = output.filter((leg) => wheelsOn(leg) > 0);
    const shares = driving.reduce((sum, leg) => sum + legs[leg]!.share, 0);
    return legOf.flatMap((leg, wheel): ShaftWheel[] =>
      leg !== undefined && driving.includes(leg) && shares > 0
        ? [{ wheel, gain: ((legs[leg]!.share / shares) * legs[leg]!.finalDrive) / wheelsOn(leg) }]
        : [],
    );
  };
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
  { legs, couplings, locks }: Pick<DrivePlan, 'legs' | 'locks'> & { readonly couplings: readonly SelectedCoupling[] },
  legOf: readonly (number | undefined)[],
): Coupled | undefined => {
  const shaftOf = shaftsOn(legs, legOf, locks?.ends);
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

/**
 * `couplingsOf` for every selection of locks a build offers, compiled once: what turns the wheels with `selected` in,
 * where none and `open` are the fixed couplings.
 */
export const selectableCouplingsOf = (
  plan: DrivePlan,
  legOf: readonly (number | undefined)[],
): ((selected: LockStage | undefined) => Coupled | undefined) => {
  const fixed = couplingsOf(plan, legOf);
  const staged = new Map<LockStage, Coupled | undefined>(
    plan.locks?.steps.map(({ role, couplings }) => [
      role,
      couplingsOf({ legs: plan.legs, locks: plan.locks!, couplings }, legOf),
    ]),
  );
  return (selected) => (selected === undefined || selected === 'open' ? fixed : staged.get(selected));
};
