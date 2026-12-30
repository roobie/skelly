import { claimed } from './capabilities.ts';
import { fitIssue } from './cargoSpace.ts';
import { ChangeJournal } from './changeJournal.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { MapEntityStore } from './entities.ts';
import { type Item, type ItemState, restoreItem, snapshotItem } from './items.ts';
import type { LiquidAmount } from './liquids.ts';
import { ID_PATTERN } from './schema/primitives.ts';
import type { VehicleFittingDef } from './schema.ts';
import { freezeSnapshot } from './snapshotData.ts';
import type { Facing } from './templates.ts';
import {
  type PlacedFitting,
  partMoves,
  placedAsBuilt,
  supportProblems,
  vehicleSitesIssues,
} from './vehicleBlueprint.ts';
import {
  admitDrive,
  type CoupledOutput,
  type DriveTopology,
  driveLocksOf,
  driveReachOf,
  LOCK_STAGES,
  lockWheelsOf,
  NEUTRAL_GEAR,
  type PowertrainState,
} from './vehicleDriveline.ts';
import { carriedIssues, copyPose, isRigidPose, type RigidPose } from './vehiclePose.ts';

/** A site's saved service rules: the work an authored site asks for in place of its part's own. */
type VehicleService = NonNullable<VehicleFittingDef['service']>;
/** Which part-provided site a placement is; saved as this reference, never as the text it resolves to. */
export type VehicleSiteRef = NonNullable<VehicleFittingDef['site']>;
export type VehicleWorkPlacement = Pick<VehicleFittingDef, 'at' | 'mirror' | 'supportedBy'>;
export type VehicleWorkTarget = VehicleWorkPlacement & { id: string };

export const sameVehiclePlacement = (a: VehicleWorkPlacement, b: VehicleWorkPlacement): boolean =>
  a.at.every((value, axis) => value === b.at[axis]) &&
  Boolean(a.mirror) === Boolean(b.mirror) &&
  a.supportedBy.length === b.supportedBy.length &&
  a.supportedBy.every((id) => b.supportedBy.includes(id));

export const validVehicleWorkPlacement = (value: unknown): value is VehicleWorkPlacement => {
  if (!value || typeof value !== 'object') {
    return false;
  }
  const placement = value as VehicleWorkPlacement;
  return (
    Array.isArray(placement.at) &&
    placement.at.length === 3 &&
    placement.at.every(Number.isFinite) &&
    (placement.mirror === undefined || placement.mirror === true) &&
    Array.isArray(placement.supportedBy) &&
    placement.supportedBy.every((id) => typeof id === 'string' && id !== '') &&
    new Set(placement.supportedBy).size === placement.supportedBy.length
  );
};

const WORK_TARGET_KEYS: ReadonlySet<string> = new Set(['id', 'at', 'mirror', 'supportedBy']);

/** Whether a site from outside the game can go into a held job: a save takes these fields, ids in its form, and no more. */
export const validVehicleWorkTarget = (value: unknown): value is VehicleWorkTarget => {
  if (!validVehicleWorkPlacement(value)) {
    return false;
  }
  const { id } = value as Partial<VehicleWorkTarget>;
  return (
    typeof id === 'string' &&
    [id, ...value.supportedBy].every((named) => ID_PATTERN.test(named)) &&
    !('mirror' in value && value.mirror === undefined) &&
    Object.keys(value).every((key) => WORK_TARGET_KEYS.has(key))
  );
};

export const copyVehicleWorkPlacement = ({
  at,
  mirror,
  supportedBy,
}: ReadonlyView<VehicleWorkPlacement>): VehicleWorkPlacement => ({
  at: [...at],
  supportedBy: [...supportedBy],
  ...(mirror === undefined ? {} : { mirror }),
});

export type VehiclePlacement = Pick<
  VehicleFittingDef,
  'id' | 'at' | 'mirror' | 'supportedBy' | 'behind' | 'drive' | 'openings' | 'fillers' | 'wayIn'
> & {
  service?: VehicleService | undefined;
  site?: VehicleSiteRef | undefined;
};

/**
 * A site's name, read from the part that provides it, so a reworded pack relabels saved vehicles and an occupant
 * leaving or changing does not rename its site. Factory and scratch sites resolve alike. A pure read: it takes
 * readonly inputs and changes nothing, so naming never materialises part state
 * (`packages/deadvox/docs/decisions/0011-lazy-part-state.md`, "Decision").
 */
export const vehicleSiteName = (registry: Registry, { provider, key, position }: Readonly<VehicleSiteRef>): string => {
  const names = registry.items.get(provider)?.vehicle?.sites?.[key];
  let name = typeof names === 'string' ? names : undefined;
  if (typeof names === 'object' && position !== undefined) {
    name = names[position];
  }
  if (name === undefined) {
    // Content and save validation admit only references that resolve (`vehicleBlueprint.ts`, `vehicleSitesIssues`).
    throw new Error(`Unresolved vehicle site ${provider}/${key}/${position ?? ''}`);
  }
  return name;
};

/**
 * A build's name. A factory build keeps its blueprint's name. Otherwise a build is what it is built on: its one root,
 * a fitting resting on nothing, names it by that part's item name. Several roots take the content's generic name,
 * which stands beneath a player-given name rather than being the final policy. A live build always has a part, so it
 * always has a name. A pure read, as `vehicleSiteName` is.
 */
export const vehicleName = (
  registry: Registry,
  {
    blueprint,
    fittings,
  }: {
    readonly blueprint?: string | undefined;
    readonly fittings: readonly { readonly supportedBy: readonly string[]; readonly item: Pick<Item, 'type'> }[];
  },
): string => {
  if (blueprint !== undefined) {
    return registry.vehicleBlueprints.get(blueprint)!.name;
  }
  const roots = fittings.filter(({ supportedBy }) => supportedBy.length === 0);
  return roots.length === 1
    ? registry.items.get(roots[0]!.item.type)!.name
    : claimed(registry.ui, 'interface')!.screenText.vehicle.assembly;
};
interface VehicleBuild<Node> {
  /**
   * The factory blueprint this build started from, if any. The build stands on its own sites and fittings, so
   * geometry, collision and service never read the blueprint; a scratch-built frame has none.
   */
  readonly blueprint?: string;
  readonly placementKey: string;
  /** World anchor in blocks; fitting offsets stay in metres. */
  readonly origin: Vec3;
  readonly facing: Facing;
  readonly sites: VehiclePlacement[];
  readonly fittings: VehicleFitting<Node>[];
  /** The one part job on this build, running or paused; a fit's spare is inside it, weighing and blocking nothing. */
  readonly work?: Node;
}
/**
 * An occupied site: its part, and whether that part stands open. Open is the fitting's, not the item's, because it is
 * where the part stands on this build; a part taken off leaves its pose behind.
 */
export type VehicleFitting<Node> = VehiclePlacement & { readonly item: Node; readonly open?: true };
/** What a factory build was built from besides its blueprint and pose, so a load can build it again. */
export interface VehicleFactory {
  /** The uid of the first item the build made. Its items follow in the order the build creates them. */
  readonly firstUid: number;
  /** The `vehicleStates` row it was drawn by. What the row takes and wears is drawn again from this, never listed. */
  readonly state?: string;
  /** Parts the row would stand open that the place it was parked had no room to. */
  readonly shut?: readonly string[];
  readonly absent?: readonly string[];
  readonly wear?: Readonly<Record<string, number>>;
  readonly liquids?: Readonly<Record<string, LiquidAmount>>;
  /** The share of its capacity each named battery starts with. */
  readonly charge?: Readonly<Record<string, number>>;
  readonly open?: readonly string[];
}

/** A factory build as it left the factory, kept beside the live one so a save can tell whether anything changed. */
export interface KeptFactory {
  readonly inputs: VehicleFactory;
  readonly build: VehicleBuild<ItemState>;
}

/** A carried build's `CarriedVehicle` as a state holds it, beside the `origin` and `facing` it was placed by. */
interface CarryState {
  readonly pose?: RigidPose;
  /** A save keeps a moving build only as the one its session's motion record names. */
  readonly moving?: true;
  readonly driven?: DrivenState;
}

/** What a build that has been driven keeps of its driving, wherever it is. */
export interface DrivenState {
  /** The handbrake lever, which stays as the last driver left it. */
  readonly handbrake: boolean;
  /** Absent for a build nothing drives, or whose engine nobody has touched. */
  readonly powertrain?: PowertrainState;
  /**
   * The fuel the engine has burnt that no tank has given up yet, below one microlitre
   * (`packages/engine/src/core/vehicleFuel.ts`, `burnFuel`). Absent when it owes nothing.
   */
  readonly fuelRemainder?: number;
  /**
   * The charge the engine has given that no battery has taken yet, below one microjoule
   * (`packages/engine/src/core/vehicleBattery.ts`, `chargeBatteries`). Absent when it owes nothing.
   */
  readonly chargeRemainder?: number;
}

const copyDriven = ({ handbrake, powertrain, fuelRemainder, chargeRemainder }: DrivenState): DrivenState => ({
  handbrake,
  ...(powertrain && { powertrain: { ...powertrain } }),
  ...(fuelRemainder && { fuelRemainder }),
  ...(chargeRemainder && { chargeRemainder }),
});

const belowOne = (remainder: number): boolean => remainder >= 0 && remainder < 1;

const validDriven = ({ handbrake, powertrain, fuelRemainder = 0, chargeRemainder = 0 }: DrivenState): boolean => {
  if (!(belowOne(fuelRemainder) && belowOne(chargeRemainder))) {
    return false;
  }
  if (typeof handbrake !== 'boolean' || !powertrain) {
    return typeof handbrake === 'boolean';
  }
  const { running, starterHeld = 0, gear, low, shifting, slipped, pullingAway, engagement } = powertrain;
  return (
    [running, low, pullingAway].every((flag) => typeof flag === 'boolean') &&
    [starterHeld, shifting, slipped, engagement].every(Number.isFinite) &&
    Number.isInteger(gear) &&
    LOCK_STAGES.includes(powertrain.locks ?? 'open')
  );
};

/**
 * A build as it is saved. A build from a blueprint leaves its sites to the blueprint, and one that still equals what
 * its factory inputs build leaves out its fittings too. A type of its own, so neither form passes for the other.
 */
export type SavedVehicle = Omit<VehicleBuild<ItemState>, 'sites' | 'fittings'> &
  CarryState & {
    readonly factory?: VehicleFactory;
    readonly sites?: VehiclePlacement[];
    readonly fittings?: VehicleFitting<ItemState>[];
  };

export interface VehicleInstancesState {
  nextId: number;
  instances: { id: number; vehicle: VehicleBuild<ItemState> & CarryState }[];
  /** Placement keys of builds that ended, so registering their placement again does not rebuild them. */
  ended: string[];
  /** Ids of the builds that wait for a body to leave before they stand where they are. */
  unsettled: number[];
  /**
   * The parts still swinging to rest, by build and fitting, so a load admits a seat on the same simulation second an
   * uninterrupted session would. A part that has come to rest keeps none.
   */
  swings: { id: number; fittingId: string; swing: PartSwing }[];
}
/** The collection as `VehicleInstances.saveState` writes it. */
export type SavedVehiclesState = Omit<VehicleInstancesState, 'instances'> & {
  instances: { id: number; vehicle: SavedVehicle }[];
};
export type VehicleInstance = VehicleBuild<Item>;

/** A value with no write path by type, which a screen that only reads a build is given. */
export type ReadonlyView<T> = T extends string | number | boolean | undefined
  ? T
  : { readonly [K in keyof T]: ReadonlyView<T[K]> };
export type VehicleView = ReadonlyView<VehicleInstance>;

export const copyVehiclePlacement = ({
  id,
  at,
  mirror,
  supportedBy,
  service,
  site,
  behind,
  drive,
  openings,
  fillers,
  wayIn,
}: VehiclePlacement): VehiclePlacement => ({
  id,
  at: [...at],
  ...(mirror === undefined ? {} : { mirror }),
  ...(site === undefined ? {} : { site: { ...site } }),
  ...(behind === undefined ? {} : { behind }),
  ...(openings === undefined
    ? {}
    : {
        openings: Object.fromEntries(
          Object.entries(openings).map(([port, closures]) => [port, closures === null ? null : [...closures]]),
        ),
      }),
  ...(fillers === undefined ? {} : { fillers: { ...fillers } }),
  ...(wayIn === undefined ? {} : { wayIn: wayIn.map((way) => way.map((step) => ({ ...step }))) }),
  ...(drive === undefined ? {} : { drive: { ...drive } }),
  ...(service === undefined
    ? {}
    : {
        service: {
          mount: service.mount,
          timeGameMinutes: service.timeGameMinutes,
          qualities: { ...service.qualities },
        },
      }),
  supportedBy: [...supportedBy],
});

/** Whether the closure `behind` names is fitted and shut. A missing closure hides nothing. */
export const shutBehind = (vehicle: Pick<VehicleInstance, 'fittings'>, behind: string | undefined): boolean => {
  const closure = behind === undefined ? undefined : vehicle.fittings.find(({ id }) => id === behind);
  return closure !== undefined && !closure.open;
};

/** Whether a fitting is closed away, by the closure it is behind. */
export const shutAway = (vehicle: Pick<VehicleInstance, 'fittings'>, fittingId: string): boolean =>
  shutBehind(vehicle, vehicle.fittings.find(({ id }) => id === fittingId)?.behind);

/** A fitting with its placement copied and its part given as `item`, so a save, a restore and a rebuild keep its pose. */
export const copyVehicleFitting = <From, To>(fitting: VehicleFitting<From>, item: To): VehicleFitting<To> => ({
  ...copyVehiclePlacement(fitting),
  ...(fitting.open ? { open: true } : {}),
  item,
});

const validService = (service: VehiclePlacement['service']): boolean => {
  if (service === undefined) {
    return true;
  }
  return (
    Boolean(service.mount) &&
    Number.isFinite(service.timeGameMinutes) &&
    service.timeGameMinutes > 0 &&
    Object.entries(service.qualities).every(
      ([quality, level]) => Boolean(quality) && Number.isInteger(level) && level >= 1,
    )
  );
};

const validPlacement = (value: VehiclePlacement, ids: Set<string>): boolean =>
  Boolean(value.id) &&
  !ids.has(value.id) &&
  value.at.length === 3 &&
  value.at.every(Number.isFinite) &&
  (value.mirror === undefined || value.mirror) &&
  value.supportedBy.every(Boolean) &&
  new Set(value.supportedBy).size === value.supportedBy.length &&
  (value.behind === undefined || (Boolean(value.behind) && value.behind !== value.id)) &&
  (value.drive === undefined || (Boolean(value.drive.from) && value.drive.output !== '')) &&
  Object.entries(value.openings ?? {}).every(
    ([port, closures]) => Boolean(port) && (closures === null || (closures.length > 0 && closures.every(Boolean))),
  ) &&
  Object.entries(value.fillers ?? {}).every(([port, tank]) => Boolean(port) && (tank === null || Boolean(tank))) &&
  (value.wayIn ?? []).every(
    (way) => way.length > 0 && way.every(({ owner, opening }) => Boolean(owner) && Boolean(opening)),
  ) &&
  validService(value.service);

/**
 * What a site is wired to, which is the site's own and not the work's: a refit keeps it, so a panel taken off and put
 * back shuts its openings and fills its tank again.
 */
export const siteWiring = ({
  behind,
  drive,
  openings,
  fillers,
  wayIn,
}: VehiclePlacement): Pick<VehiclePlacement, 'behind' | 'drive' | 'openings' | 'fillers' | 'wayIn'> => ({
  ...(behind === undefined ? {} : { behind }),
  ...(drive === undefined ? {} : { drive }),
  ...(openings === undefined ? {} : { openings }),
  ...(fillers === undefined ? {} : { fillers }),
  ...(wayIn === undefined ? {} : { wayIn }),
});

/** The fittings a site's own fields name, which must be sites of its build. */
const namedSites = ({ behind, openings, fillers, wayIn }: VehiclePlacement): readonly string[] => [
  ...(behind === undefined ? [] : [behind]),
  ...Object.values(openings ?? {}).flatMap((closures) => closures ?? []),
  ...Object.values(fillers ?? {}).flatMap((tank) => tank ?? []),
  ...(wayIn ?? []).flat().map(({ owner }) => owner),
];

const assertPlacements = (values: readonly VehiclePlacement[]): void => {
  const ids = new Set<string>();
  for (const value of values) {
    if (!validPlacement(value, ids)) {
      throw new Error('Invalid or duplicate vehicle placement');
    }
    ids.add(value.id);
  }
  const issues = supportProblems(values);
  if (issues.length > 0) {
    throw new Error(`Invalid vehicle supports: ${issues.join('; ')}`);
  }
};

const assertSwings = (
  swings: VehicleInstancesState['swings'],
  fitted: (id: number, fittingId: string) => boolean | undefined,
): void => {
  const seen = new Set<string>();
  for (const { id, fittingId, swing } of swings) {
    const key = `${id}:${fittingId}`;
    if (
      seen.has(key) ||
      !fitted(id, fittingId) ||
      ![swing.from, swing.to, swing.startSimSeconds, swing.durationSimSeconds].every(Number.isFinite) ||
      swing.durationSimSeconds <= 0
    ) {
      throw new Error('Invalid part swing');
    }
    seen.add(key);
  }
};

/** A saved record holds what its form calls for, which the checks on a whole state then read. */
const assertSavedForm = ({ blueprint, factory, sites, fittings, work }: SavedVehicle): void => {
  // A build holding a job is changed, so it is never one a load builds again.
  if (work && !fittings) {
    throw new Error('Invalid saved vehicle form');
  }
  const whole =
    blueprint === undefined
      ? factory === undefined && sites !== undefined && fittings !== undefined
      : sites === undefined && (fittings !== undefined || factory !== undefined);
  if (!whole) {
    throw new Error('Invalid saved vehicle form');
  }
};

export const assertVehicleState = (state: VehicleInstancesState | SavedVehiclesState): void => {
  const store = new MapEntityStore<SavedVehicle>();
  store.restore(
    state.instances.map(({ id, vehicle }) => [id, vehicle]),
    state.nextId,
  );
  const ended = new Set(state.ended);
  if (ended.size !== state.ended.length || state.ended.some((key) => !key)) {
    throw new Error('Invalid ended vehicle placement keys');
  }
  if (
    new Set(state.unsettled).size !== state.unsettled.length ||
    state.unsettled.some((id) => store.get(id) === undefined)
  ) {
    throw new Error('Invalid unsettled vehicle ids');
  }
  assertSwings(state.swings, (id, fittingId) => store.get(id)?.fittings?.some((fitting) => fitting.id === fittingId));
  const keys = new Set<string>();
  for (const { vehicle } of state.instances) {
    if (ended.has(vehicle.placementKey)) {
      throw new Error('A live vehicle build reuses an ended placement key');
    }
    if (
      !vehicle.placementKey ||
      vehicle.blueprint === '' ||
      keys.has(vehicle.placementKey) ||
      vehicle.origin.length !== 3 ||
      vehicle.origin.some((v) => !Number.isFinite(v)) ||
      !['n', 'e', 's', 'w'].includes(vehicle.facing) ||
      (vehicle.pose !== undefined && !isRigidPose(vehicle.pose)) ||
      (vehicle.driven !== undefined && !validDriven(vehicle.driven))
    ) {
      throw new Error('Invalid vehicle identity or pose');
    }
    keys.add(vehicle.placementKey);
    assertBuildPlacements(vehicle);
  }
};

const assertBuildPlacements = ({ sites, fittings }: Pick<SavedVehicle, 'sites' | 'fittings'>): void => {
  if (sites) {
    assertPlacements(sites);
    const named = new Set(sites.map(({ id }) => id));
    if (sites.some((site) => namedSites(site).some((other) => !named.has(other)))) {
      throw new Error('A vehicle site names no site of its build');
    }
  }
  if (fittings) {
    assertPlacements(fittings);
    if (fittings.some(({ open }) => open !== undefined && open !== true)) {
      throw new Error('Invalid vehicle fitting pose');
    }
  }
};

/** `movingId` is the build a save's motion record names, which must be the one moving build the save holds. */
export const assertSavedVehicleState = (state: SavedVehiclesState, movingId?: number): void => {
  for (const { id, vehicle } of state.instances) {
    assertSavedForm(vehicle);
    if (vehicle.moving && id !== movingId) {
      throw new Error('A moving vehicle cannot be saved without its motion');
    }
  }
  if (movingId !== undefined && !state.instances.some(({ id, vehicle }) => id === movingId && vehicle.moving)) {
    throw new Error('The saved motion names no moving vehicle');
  }
  assertVehicleState(state);
};

/**
 * Whether a live value equals its kept copy. An absent key and an undefined one are the same, as a save writes
 * neither. Food ages with the clock and a save settles it, so a build holding any is never its factory self.
 */
const sameValue = (live: unknown, kept: unknown): boolean => {
  if (live === kept) {
    return true;
  }
  if (typeof live !== 'object' || typeof kept !== 'object' || live === null || kept === null) {
    return false;
  }
  if (Array.isArray(live)) {
    return Array.isArray(kept) && live.length === kept.length && live.every((value, at) => sameValue(value, kept[at]));
  }
  return sameFields(live as Record<string, unknown>, kept as Record<string, unknown>);
};

const sameFields = (live: Record<string, unknown>, kept: Record<string, unknown>): boolean => {
  const present = (fields: Record<string, unknown>) => Object.keys(fields).filter((key) => fields[key] !== undefined);
  const keys = present(live);
  return (
    keys.length === present(kept).length &&
    keys.every((key) => key !== 'foodExposure' && sameValue(live[key], kept[key]))
  );
};

/** Whether a job on the build is taking out the part at `fittingId`, which stays fitted until the job ends. */
export const underRemoval = (vehicle: Pick<VehicleInstance, 'work'> | undefined, fittingId: string): boolean => {
  const job = vehicle?.work?.work;
  return (
    job?.kind === 'partService' &&
    job.operation === 'remove' &&
    job.site.kind === 'vehicle' &&
    job.site.target.id === fittingId
  );
};

/**
 * Whether the job a build holds is one it can hold: part work on a site it has, or on the add-on its placement names,
 * for a part and time that site takes; a removal's part is still fitted there.
 */
export const holdsOwnJob = (registry: Registry, { sites, fittings, work }: VehicleBuild<ItemState>): boolean => {
  const job = work?.work;
  if (!(job?.kind === 'partService' && job.site.kind === 'vehicle')) {
    return false;
  }
  const { target } = job.site;
  const part = registry.items.get(job.part)?.vehicle;
  const site = sites.find(({ id }) => id === target.id);
  const service = site?.service ?? part?.service;
  if (!(part && service && part.mount === service.mount && job.duration === service.timeGameMinutes)) {
    return false;
  }
  if (site?.service ? !sameVehiclePlacement(site, target) : !part.addon) {
    return false;
  }
  const fitted = fittings.find(({ id }) => id === target.id);
  return job.operation === 'fit' || (fitted?.item.type === job.part && sameVehiclePlacement(fitted, target));
};

/** A plain copy of a build, its items settled to `foodAt` when given. */
const copyBuild = (vehicle: VehicleInstance, foodAt?: number): VehicleBuild<ItemState> => ({
  ...(vehicle.work && { work: snapshotItem(vehicle.work, foodAt) as ItemState }),
  ...(vehicle.blueprint === undefined ? {} : { blueprint: vehicle.blueprint }),
  placementKey: vehicle.placementKey,
  origin: [...vehicle.origin],
  facing: vehicle.facing,
  sites: vehicle.sites.map(copyVehiclePlacement),
  fittings: vehicle.fittings.map((fitting) => copyVehicleFitting(fitting, snapshotItem(fitting.item, foodAt))),
});

export const keepFactory = (inputs: VehicleFactory, build: VehicleInstance): KeptFactory =>
  freezeSnapshot({ inputs, build: copyBuild(build) });

/** Geometry is a projection of the owned item, never a saved second part type or cargo size. */
const projectVehicleFitting = (registry: Registry, fitting: VehicleInstance['fittings'][number]) => {
  const { service: _service, ...placement } = copyVehiclePlacement(fitting);
  return placedAsBuilt(registry, {
    ...placement,
    part: fitting.item.type,
    ...(fitting.item.cargo ? { cargo: [...fitting.item.cargo] } : {}),
  });
};

/** A build's sites under the same rule content is checked by (`vehicleBlueprint.ts`, `vehicleSitesIssues`). */
const assertSites = (registry: Registry, vehicle: Pick<VehicleInstance, 'sites' | 'fittings'>): void => {
  const fitted = new Map(vehicle.fittings.map(({ id, item }) => [id, item.type]));
  const [issue] = vehicleSitesIssues(registry, vehicle.sites, (support) => fitted.get(support));
  if (issue) {
    throw new Error(`Invalid vehicle site ${vehicle.sites[issue[0]]!.id}: ${issue[2]}`);
  }
};

/**
 * A live build's drive, admitted under the rule blueprints load by (`vehicleDriveline.ts`, `admitDrive`): its links are
 * its sites', and `placed` its fittings as they stand. It throws for a drive that is unsound, so `validateBuild` turns
 * such a build away and every build held has one.
 */
export const buildDrive = (
  vehicle: Pick<VehicleInstance, 'sites'>,
  placed: readonly PlacedFitting[],
): DriveTopology => {
  const admission = admitDrive(vehicle.sites, placed);
  if (!admission.ok) {
    throw new Error(`Invalid vehicle drive: ${admission.issues.map(([id, message]) => `${id} ${message}`).join('; ')}`);
  }
  return admission.topology;
};

const lockEquipped = (registry: Registry, { fittings }: Pick<VehicleInstance, 'fittings'>): boolean =>
  fittings.some(({ item }) => registry.items.get(item.type)?.vehicle?.lockable);

/**
 * The stages a build's locks engage in, each with what it is made of (the parts whose differentials it locks, and the
 * shafts they join), and the stage the build comes with.
 */
const lockStagesOf = (registry: Registry, { sites, fittings }: Pick<VehicleInstance, 'sites' | 'fittings'>) => {
  const placed = fittings.map((fitting) => projectVehicleFitting(registry, fitting));
  const topology = buildDrive({ sites }, placed);
  const { plan, roadWheels, runs } = driveReachOf(topology, placed);
  const road = roadWheels.map(({ part, leg }) => ({ fittingId: part.id, leg }));
  const locks = driveLocksOf(topology, lockWheelsOf(sites, road, runs));
  const uids = new Map(fittings.map(({ id, item }) => [id, item.uid]));
  const shaft = (output: CoupledOutput): string =>
    'leg' in output
      ? `${plan!.legs[output.leg]!.fittingId} ${output.end}`
      : output.map((leg) => plan!.legs[leg]!.fittingId).join('+');
  const stages = (locks?.steps ?? []).map(({ role, dividers }) => ({
    role,
    madeOf: dividers
      .map(({ fittingId, outputs }) => `${fittingId}:${uids.get(fittingId)}:${outputs.map(shaft).join()}`)
      .join(';'),
  }));
  return { stages, factory: locks?.factory ?? 'open' };
};

/** A saved choice of locks is one its build offers: no other is quietly turned into one that is. */
const assertLocks = (registry: Registry, build: VehicleInstance, driven: DrivenState | undefined): void => {
  const locked = driven?.powertrain?.locks;
  if (locked === undefined) {
    return;
  }
  const offered =
    lockEquipped(registry, build) &&
    (locked === 'open' || lockStagesOf(registry, build).stages.some(({ role }) => role === locked));
  if (!offered) {
    throw new Error(`Invalid vehicle locks: its build offers no ${locked}`);
  }
};

/** The powertrain of a build nobody has tried to start, for what a change to its parts has to write down. */
const UNTOUCHED: PowertrainState = {
  running: false,
  starterHeld: 0,
  gear: 1,
  low: false,
  shifting: 0,
  slipped: 0,
  pullingAway: false,
  engagement: 0,
};

const validateBuild = (
  registry: Registry,
  vehicle: Pick<VehicleInstance, 'blueprint' | 'sites' | 'fittings'>,
): void => {
  if (vehicle.blueprint !== undefined && !registry.vehicleBlueprints.has(vehicle.blueprint)) {
    throw new Error(`Unknown vehicle blueprint ${vehicle.blueprint}`);
  }
  if (vehicle.fittings.length === 0) {
    throw new Error('A vehicle build with no parts has ended');
  }
  assertSites(registry, vehicle);
  for (const { item } of vehicle.fittings) {
    if (item.count !== 1 || !registry.items.get(item.type)?.vehicle) {
      throw new Error('Invalid fitted vehicle item');
    }
    if (Boolean(registry.items.get(item.type)?.vehicle?.cargoSpace) !== Boolean(item.cargo)) {
      throw new Error('Invalid vehicle cargo size');
    }
  }
  const placed = vehicle.fittings.map((fitting) => projectVehicleFitting(registry, fitting));
  // Only a part that opens can stand open, so a build naming an open part that cannot is refused, never shut quietly.
  const still = vehicle.fittings.find(({ open, item }) => open && !registry.items.get(item.type)?.vehicle?.opening);
  if (still) {
    throw new Error(`Vehicle fitting ${still.id} cannot open`);
  }
  const [torn] = carriedIssues(
    vehicle.fittings.map(({ id, supportedBy, item }) => ({ id, supportedBy, moves: partMoves(registry, item.type) })),
  );
  if (torn) {
    throw new Error(`Invalid vehicle supports: ${torn}`);
  }
  const cell = claimed(registry.inventory, 'player')!.cellMetres;
  for (const fitting of placed) {
    const issue = fitIssue(
      placed.filter((other) => other !== fitting),
      fitting,
      cell,
    );
    if (issue) {
      throw new Error(`Invalid vehicle cargo containment: ${issue}`);
    }
  }
  buildDrive(vehicle, placed);
};

/** Why `build` could not be held, by the checks every held build has passed. */
export const buildProblem = (
  registry: Registry,
  build: Pick<VehicleInstance, 'blueprint' | 'sites' | 'fittings'>,
): string | undefined => {
  try {
    validateBuild(registry, build);
    return undefined;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
};

/**
 * A build away from its placement. Whatever moves it is the one owner of where it is, so nothing else keeps a pose
 * for it. A moving build blocks no cell: it sweeps them, which is its mover's own collision to answer until the
 * simulation has swept collision (#322). Once it stops it comes to stand, and blocks the cells it stands in as a parked
 * build does, when no body is in them: a cell that turned solid around a body would trap it.
 */
export interface CarriedVehicle {
  /** The rigid move, in world metres, from where the build is placed to where it is. */
  readonly pose: RigidPose;
  readonly moving: boolean;
}

const sameCarry = (a: CarriedVehicle | undefined, b: CarriedVehicle | undefined): boolean =>
  a === b ||
  (a !== undefined &&
    b !== undefined &&
    a.moving === b.moving &&
    a.pose.rotation.every((value, at) => value === b.pose.rotation[at]) &&
    a.pose.translation.every((value, at) => value === b.pose.translation[at]));

/**
 * A part on its way between two clocks of its motion, 0 shut and 1 open, after its saved state changed. The saved
 * state flips when the handling that moves the part completes, and the swing then takes the part's handling time from
 * end to end, so one turned back halfway takes half. The swing is the one clock that drawing and admission share.
 */
export interface PartSwing {
  readonly from: number;
  readonly to: number;
  readonly startSimSeconds: number;
  readonly durationSimSeconds: number;
}

/** Where a swing has reached at sim second `time`. */
export const swingClock = ({ from, to, startSimSeconds, durationSimSeconds }: PartSwing, time: number): number =>
  time >= startSimSeconds + durationSimSeconds
    ? to
    : from + (to - from) * Math.max(0, (time - startSimSeconds) / durationSimSeconds);

export class VehicleInstances {
  private readonly store = new MapEntityStore<VehicleInstance>();
  /** The swings begun by `swingOpen`, by build and fitting; one at rest is dropped when the next swing begins, and is never saved. */
  private readonly swings = new Map<number, Map<string, PartSwing>>();
  private ended = new Set<string>();
  /** The factory self of each build that has one, by build id. */
  private readonly factories = new Map<number, KeptFactory>();
  private readonly carries = new Map<number, CarriedVehicle>();
  private readonly drives = new Map<number, DrivenState>();
  /** The builds that stopped, or were put back where they are placed, and have not come to stand yet. */
  private readonly waiting = new Set<number>();
  /**
   * The build each `revision` step changed, so what is derived from the collection redoes only those
   * (`changesSince`). The store records only which build changed; whether that changes what a reader derives, such as
   * the cells a build blocks, is the reader's to work out, so each derived cache keeps its own revision.
   */
  private readonly journal = new ChangeJournal<number>();

  /**
   * Goes up when a build changes: added, rebuilt (a part opened or shut among them), ended, carried, come to stand,
   * or restowed.
   */
  get revision(): number {
    return this.journal.stamp;
  }

  /**
   * The builds changed since `revision` had the given value, repeats included; undefined when the journal no longer
   * reaches back that far, so the reader must look at every build.
   */
  changesSince(revision: number): readonly number[] | undefined {
    return this.journal.since(revision);
  }

  private builds = 0;

  /**
   * Goes up only when what a build is made of may have changed, as a restore may too. What is derived from a build
   * in its own frame keeps by this, since a car under way raises `revision` at every step it is carried.
   */
  get builtRevision(): number {
    return this.builds;
  }

  private readonly wearStamps = new Map<number, number>();
  private wears = 0;

  /**
   * Changes whenever what a fitted part of build `id` can do changes with its condition (`worn`), so a reader on
   * every step compares one number in place of reading the parts.
   */
  conditionRevision(id: number): number {
    return this.wearStamps.get(id) ?? 0;
  }

  private changed(id: number): void {
    this.journal.record(id, this.store.size);
  }

  private rebuilt(id: number): void {
    this.builds += 1;
    this.changed(id);
  }

  get records(): IterableIterator<[number, VehicleInstance]> {
    return this.store.entries();
  }

  get(id: number): VehicleInstance | undefined {
    return this.store.get(id);
  }

  idForPlacementKey(key: string): number | undefined {
    for (const [id, vehicle] of this.records) {
      if (vehicle.placementKey === key) {
        return id;
      }
    }
    return undefined;
  }

  /** Where build `id` is carried to; undefined while it stands where it is placed. */
  carried(id: number): CarriedVehicle | undefined {
    return this.carries.get(id);
  }

  /** Whether build `id` stands, and so blocks the cells it is in. */
  stands(id: number): boolean {
    return !(this.carries.get(id)?.moving || this.waiting.has(id));
  }

  /** Whether some build waits to come to stand, so `settle` has work. */
  get unsettled(): boolean {
    return this.waiting.size > 0;
  }

  /**
   * Carries build `id` away from its placement, or puts it back there once `carried` is undefined. A build put
   * anywhere new does not stand until `settle` finds it clear. A save keeps the pose and whether the build still
   * waits, so a load has it where it is, solid or passable as it was.
   */
  carry(id: number, carried: CarriedVehicle | undefined): void {
    if (!this.store.get(id)) {
      throw new Error(`Unknown vehicle ${id}`);
    }
    if (sameCarry(this.carries.get(id), carried)) {
      return;
    }
    if (carried) {
      this.carries.set(id, { pose: copyPose(carried.pose), moving: carried.moving });
    } else {
      this.carries.delete(id);
    }
    if (carried?.moving) {
      this.waiting.delete(id);
    } else {
      this.waiting.add(id);
    }
    this.changed(id);
  }

  /** What build `id` keeps of having been driven; undefined while nobody has. */
  driven(id: number): DrivenState | undefined {
    return this.drives.get(id);
  }

  /** Keeps the driving state of build `id`. It changes nothing derived from the build, so `revision` stays. */
  keepDriven(id: number, state: DrivenState): void {
    if (!this.store.get(id)) {
      throw new Error(`Unknown vehicle ${id}`);
    }
    this.drives.set(id, copyDriven(state));
  }

  /** What every driven build keeps, by build id. */
  get drivenRecords(): IterableIterator<[number, DrivenState]> {
    return this.drives.entries();
  }

  /** A changed engine starts stopped, owing no fuel or charge: what ran and what was owed were the one before's. */
  private forgetEngineState(registry: Registry, id: number, before: VehicleInstance, after: VehicleInstance): void {
    const engineUid = ({ fittings }: VehicleInstance) =>
      fittings.find(({ item }) => registry.items.get(item.type)?.vehicle?.engine)?.item.uid;
    const state = this.drives.get(id);
    if (state && engineUid(before) !== engineUid(after)) {
      const { fuelRemainder: _, chargeRemainder: __, powertrain, ...kept } = state;
      this.drives.set(id, {
        ...kept,
        ...(powertrain && {
          powertrain: { ...powertrain, running: false, starterHeld: 0, engagement: 0, pullingAway: false },
        }),
      });
    }
  }

  /** A changed box starts in neutral and high range: the gear in and the clutch's wear were the one before's. */
  private forgetGearState(registry: Registry, id: number, before: VehicleInstance, after: VehicleInstance): void {
    const boxes = ({ fittings }: VehicleInstance) =>
      fittings
        .filter(({ item }) => {
          const role = registry.items.get(item.type)?.vehicle;
          return role?.gearbox !== undefined || role?.lowRange !== undefined;
        })
        .map(({ item }) => item.uid)
        .join();
    if (boxes(before) === boxes(after)) {
      return;
    }
    // Written for a car nobody has tried to start too: its first powertrain would otherwise come up in first gear.
    const state = this.drives.get(id) ?? { handbrake: false };
    this.drives.set(id, {
      ...state,
      powertrain: {
        running: false,
        starterHeld: 0,
        ...state.powertrain,
        gear: NEUTRAL_GEAR,
        low: false,
        shifting: 0,
        slipped: 0,
        engagement: 0,
        pullingAway: false,
      },
    });
  }

  /**
   * A lock does not outlive what it is made of. The stages in from the first one stay in as far as their parts and the
   * shafts they join are the same; from the first that changed they are released, as new equipment starts.
   */
  private forgetLockState(registry: Registry, id: number, before: VehicleInstance, after: VehicleInstance): void {
    if (!(lockEquipped(registry, before) || lockEquipped(registry, after))) {
      return;
    }
    const [was, now] = [lockStagesOf(registry, before), lockStagesOf(registry, after)];
    const state = this.drives.get(id);
    const selected = state?.powertrain?.locks ?? was.factory;
    const engaged = was.stages.slice(0, was.stages.findIndex(({ role }) => role === selected) + 1);
    const changed = engaged.findIndex(
      ({ role, madeOf }, at) => now.stages[at]?.role !== role || now.stages[at].madeOf !== madeOf,
    );
    const kept = changed < 0 ? engaged.length : changed;
    const locked = kept > 0 ? now.stages[kept - 1]!.role : 'open';
    if (!state?.powertrain && locked === now.factory) {
      return;
    }
    const { locks: _, ...powertrain } = state?.powertrain ?? UNTOUCHED;
    this.drives.set(id, {
      ...(state ?? { handbrake: false }),
      powertrain: { ...powertrain, ...(locked === now.factory ? {} : { locks: locked }) },
    });
  }

  /**
   * Records that the fitted part `part` changed in place, if a build holds it: kit came into, left or changed in a
   * stowage slot of it, or its condition moved. Kit blocks and is picked with its build, but a part is the inventory's
   * to change, so the inventory reports it, as it does furniture contents.
   */
  restowed(part: Item): void {
    const fitted = this.fittingOf(part);
    if (fitted) {
      this.rebuilt(fitted.vehicleId);
    }
  }

  /** Records that what the fitted part `part` can do changed with its condition, if a build holds it. */
  worn(part: Item): void {
    const fitted = this.fittingOf(part);
    if (fitted) {
      this.wears += 1;
      this.wearStamps.set(fitted.vehicleId, this.wears);
      this.rebuilt(fitted.vehicleId);
    }
  }

  /** The build and fitting the part `part` is fitted in, if any. */
  fittingOf(part: Item): { readonly vehicleId: number; readonly fittingId: string } | undefined {
    for (const [vehicleId, vehicle] of this.records) {
      const fitting = vehicle.fittings.find(({ item }) => item === part);
      if (fitting) {
        return { vehicleId, fittingId: fitting.id };
      }
    }
    return undefined;
  }

  /** Stands every stopped build `clear` finds free to block its cells; the rest wait for the next call. */
  settle(clear: (id: number) => boolean): void {
    for (const id of [...this.waiting]) {
      if (clear(id)) {
        this.waiting.delete(id);
        this.changed(id);
      }
    }
  }

  /** Whether the build placed under `key` ended; its placement then stays empty. */
  hasEnded(key: string): boolean {
    return this.ended.has(key);
  }

  /** Keeps the factory selves a load built again, by build id. */
  keepFactories(factories: ReadonlyMap<number, KeptFactory>): void {
    for (const [id, factory] of factories) {
      this.factories.set(id, factory);
    }
  }

  add(registry: Registry, vehicle: VehicleInstance, factory?: VehicleFactory): number {
    if (this.idForPlacementKey(vehicle.placementKey) !== undefined || this.ended.has(vehicle.placementKey)) {
      throw new Error('Duplicate vehicle placement key');
    }
    validateBuild(registry, vehicle);
    assertVehicleState({ nextId: 2, instances: [{ id: 1, vehicle }], ended: [], unsettled: [], swings: [] });
    const id = this.store.add(vehicle);
    if (factory) {
      this.factories.set(id, keepFactory(factory, vehicle));
    }
    this.rebuilt(id);
    return id;
  }

  /** Puts a part job's work item on build `id`, or takes it off. */
  hostWork(id: number, work: Item | undefined): void {
    const vehicle = this.store.get(id);
    if (!vehicle) {
      throw new Error(`Unknown vehicle ${id}`);
    }
    const { work: _held, ...build } = vehicle;
    this.store.replace(id, { ...build, ...(work && { work }) });
    this.rebuilt(id);
  }

  /**
   * Only build `id`, standing with `fittings` and carried by `pose` or else as it is, for asking which cells it would
   * then fill. Nothing is copied or checked, so it is for reading alone.
   */
  alone(id: number, fittings: VehicleInstance['fittings'], pose: RigidPose | undefined): VehicleInstances {
    const only = new VehicleInstances();
    only.store.restore([[id, { ...this.store.get(id)!, fittings }]], id + 1);
    const carried = pose ?? this.carries.get(id)?.pose;
    if (carried) {
      only.carries.set(id, { pose: copyPose(carried), moving: false });
    }
    return only;
  }

  /** Replaces one validated build without disturbing other instance identities or projections. */
  replace(registry: Registry, id: number, vehicle: VehicleInstance): void {
    this.prepared(registry, id, vehicle)();
  }

  /** Checks a change to build `id` whole and returns what publishes it, which has nothing left to refuse. */
  private prepared(registry: Registry, id: number, vehicle: VehicleInstance): () => void {
    const before = this.store.get(id);
    if (!before) {
      throw new Error(`Unknown vehicle ${id}`);
    }
    const sameKey = this.idForPlacementKey(vehicle.placementKey);
    if (sameKey !== undefined && sameKey !== id) {
      throw new Error('Duplicate vehicle placement key');
    }
    validateBuild(registry, vehicle);
    assertVehicleState({ nextId: 2, instances: [{ id: 1, vehicle }], ended: [], unsettled: [], swings: [] });
    return () => {
      this.store.replace(id, vehicle);
      this.forgetEngineState(registry, id, before, vehicle);
      this.forgetGearState(registry, id, before, vehicle);
      this.forgetLockState(registry, id, before, vehicle);
      // A part that is no longer fitted has nothing left to swing, and a save of its swing would name a part not there.
      const swings = this.swings.get(id);
      for (const fittingId of swings?.keys() ?? []) {
        if (!vehicle.fittings.some((fitting) => fitting.id === fittingId)) {
          swings!.delete(fittingId);
        }
      }
      this.rebuilt(id);
    };
  }

  /** Forgets the swings that had come to rest by sim second `time`: a part at rest is where its saved state puts it. */
  private retireSwings(time: number): void {
    for (const [id, byFitting] of this.swings) {
      for (const fittingId of byFitting.keys()) {
        if (!this.swingingAt(id, fittingId, time)) {
          byFitting.delete(fittingId);
        }
      }
      if (byFitting.size === 0) {
        this.swings.delete(id);
      }
    }
  }

  /** The swing part `fittingId` of build `id` was last set off on, if it was timed. */
  swingOf(id: number, fittingId: string): PartSwing | undefined {
    return this.swings.get(id)?.get(fittingId);
  }

  /** Where each part of build `id` that is still swinging at sim second `time` has reached, by fitting. */
  swingClocks(id: number, time: number): ReadonlyMap<string, number> {
    return new Map(
      [...(this.swings.get(id) ?? [])]
        .filter(([fittingId]) => this.swingingAt(id, fittingId, time))
        .map(([fittingId, swing]) => [fittingId, swingClock(swing, time)]),
    );
  }

  /** Whether the part is still on its way at sim second `time`, so it is neither settled open nor settled shut. */
  swingingAt(id: number, fittingId: string, time: number): boolean {
    const swing = this.swingOf(id, fittingId);
    return swing !== undefined && time < swing.startSimSeconds + swing.durationSimSeconds;
  }

  /**
   * Opens or shuts one fitted part where it stands, through the same validation as any rebuild, so only a part that
   * opens can.
   */
  setOpen(registry: Registry, id: number, fittingId: string, open: boolean): void {
    this.replace(registry, id, this.withOpen(id, fittingId, open));
    this.swings.get(id)?.delete(fittingId);
  }

  private withOpen(id: number, fittingId: string, open: boolean): VehicleInstance {
    const vehicle = this.store.get(id);
    if (!vehicle?.fittings.some((fitting) => fitting.id === fittingId)) {
      throw new Error(`Unknown vehicle fitting ${id}/${fittingId}`);
    }
    return {
      ...vehicle,
      fittings: vehicle.fittings.map((fitting) => {
        if (fitting.id !== fittingId) {
          return fitting;
        }
        const { open: _was, ...closed } = fitting;
        return open ? { ...closed, open: true } : closed;
      }),
    };
  }

  /**
   * Opens or shuts one fitted part as its handling completes at sim second `atSimSeconds`: it is set as `setOpen` sets
   * it, and swings from where it was to where it is saved over its handling time, one turned back halfway taking half.
   *
   * `takes` is shown the build as it would be before anything changes, for what else must take on its shape, and by
   * returning a reason refuses the whole change, which is returned.
   */
  swingOpen<Refusal extends string = never>(
    registry: Registry,
    id: number,
    {
      fittingId,
      open,
      takes,
    }: {
      readonly fittingId: string;
      readonly open: boolean;
      readonly takes?: (next: VehicleInstance) => Refusal | undefined;
    },
    atSimSeconds: number,
  ): Refusal | undefined {
    const next = this.withOpen(id, fittingId, open);
    const publish = this.prepared(registry, id, next);
    const was = this.store.get(id)!.fittings.find((fitting) => fitting.id === fittingId)!;
    const refusal = takes?.(next);
    if (refusal !== undefined) {
      return refusal;
    }
    this.retireSwings(atSimSeconds);
    const under = this.swingOf(id, fittingId);
    publish();
    const seconds = registry.items.get(was.item.type)?.vehicle?.opening?.handlingSimSeconds;
    const to = Number(open);
    // One asked to where it already stands goes on as it was.
    if (seconds === undefined || to === Number(was.open === true)) {
      return undefined;
    }
    const from = under ? swingClock(under, atSimSeconds) : 1 - to;
    const swings = this.swings.get(id) ?? new Map<string, PartSwing>();
    swings.set(fittingId, {
      from,
      to,
      startSimSeconds: atSimSeconds,
      durationSimSeconds: seconds * Math.abs(to - from),
    });
    this.swings.set(id, swings);
    return undefined;
  }

  /**
   * Ends a build whose last part has left: an assembly is its parts, so with none left nothing remains to be the
   * vehicle. This holds for every build, whatever it started from. Its id is never reused, because the store's next
   * id only rises, and part state seeded from an assembly id (ADR 0011) must not pass to a later build. Its placement
   * key is kept, so registering the placement again does not rebuild it.
   *
   * A part job ends with its build. A caller that destroys a build outright must first put a held spare down where the
   * build stood, since nothing else holds it (#2301); `Inventory.vehicleTransfer` refuses to take the last part out
   * from under one.
   */
  end(id: number): void {
    const vehicle = this.store.get(id);
    if (!(vehicle && this.store.remove(id))) {
      throw new Error(`Unknown vehicle ${id}`);
    }
    this.ended.add(vehicle.placementKey);
    this.swings.delete(id);
    this.factories.delete(id);
    this.carries.delete(id);
    this.drives.delete(id);
    this.waiting.delete(id);
    this.rebuilt(id);
  }

  /** A whole copy of the state for planning, which keeps every swing, so a plan meets the build where it is. */
  snapshotState(foodAt?: number): Readonly<VehicleInstancesState> {
    return freezeSnapshot({
      ...this.collectionState(() => true),
      instances: [...this.records].map(([id, vehicle]) => ({
        id,
        vehicle: { ...copyBuild(vehicle, foodAt), ...this.carryState(id) },
      })),
    });
  }

  /**
   * The state as it is saved at sim second `atSimSeconds`: only the swings still running then are kept, since a part at
   * rest is where its saved open state puts it, and a build nobody changed is saved without its parts.
   */
  saveState(atSimSeconds: number, foodAt?: number): Readonly<SavedVehiclesState> {
    const running = (id: number, fittingId: string) => this.swingingAt(id, fittingId, atSimSeconds);
    return freezeSnapshot({
      ...this.collectionState(running),
      instances: [...this.records].map(([id, vehicle]) => ({
        id,
        vehicle: this.savedVehicle(id, vehicle, { atSimSeconds, foodAt }),
      })),
    });
  }

  /**
   * `saved` with what its builds leave out read from the live ones, without copying them: the whole that the checks on
   * a save read.
   */
  completed(saved: SavedVehiclesState): VehicleInstancesState {
    return {
      ...saved,
      instances: saved.instances.map(({ id, vehicle }) => {
        const live = this.store.get(id)!;
        const fittings: VehicleFitting<ItemState>[] = vehicle.fittings ?? live.fittings;
        return { id, vehicle: { ...vehicle, sites: live.sites, fittings } };
      }),
    };
  }

  private collectionState(
    keepSwing: (id: number, fittingId: string) => boolean,
  ): Omit<VehicleInstancesState, 'instances'> {
    return {
      nextId: this.store.nextId,
      ended: [...this.ended],
      unsettled: [...this.records].flatMap(([id]) => (this.waiting.has(id) ? [id] : [])),
      swings: [...this.swings].flatMap(([id, byFitting]) =>
        [...byFitting]
          .filter(([fittingId]) => keepSwing(id, fittingId))
          .map(([fittingId, swing]) => ({ id, fittingId, swing: { ...swing } })),
      ),
    };
  }

  private savedVehicle(
    id: number,
    vehicle: VehicleInstance,
    { atSimSeconds, foodAt }: { readonly atSimSeconds: number; readonly foodAt: number | undefined },
  ): SavedVehicle {
    const carry = this.carryState(id);
    if (vehicle.blueprint === undefined) {
      return { ...copyBuild(vehicle, foodAt), ...carry };
    }
    const kept = this.factories.get(id);
    const record = {
      blueprint: vehicle.blueprint,
      placementKey: vehicle.placementKey,
      origin: [...vehicle.origin] as Vec3,
      facing: vehicle.facing,
      ...(kept && { factory: kept.inputs }),
      ...carry,
    };
    // A saved swing names its fitting, so a build with one is stored whole.
    const still = [...(this.swings.get(id)?.keys() ?? [])].every(
      (fittingId) => !this.swingingAt(id, fittingId, atSimSeconds),
    );
    if (kept && still && sameValue(vehicle, kept.build)) {
      return record;
    }
    const { fittings, work } = copyBuild(vehicle, foodAt);
    return { ...record, fittings, ...(work && { work }) };
  }

  private carryState(id: number): CarryState {
    const carried = this.carries.get(id);
    const driven = this.drives.get(id);
    return {
      ...(carried && { pose: copyPose(carried.pose), ...(carried.moving && { moving: true }) }),
      ...(driven && { driven: copyDriven(driven) }),
    };
  }

  restoreState(registry: Registry, state: VehicleInstancesState): void {
    assertVehicleState(state);
    const carries = new Map<number, CarriedVehicle>();
    const drives = new Map<number, DrivenState>();
    const entries = state.instances.map(({ id, vehicle: saved }): [number, VehicleInstance] => {
      const { pose, moving, driven, work, ...vehicle } = saved;
      if (driven) {
        drives.set(id, copyDriven(driven));
      }
      if (pose) {
        carries.set(id, { pose: copyPose(pose), moving: moving === true });
      }
      const build = {
        ...vehicle,
        ...(work && { work: restoreItem(registry, work) }),
        origin: [...vehicle.origin] as Vec3,
        sites: vehicle.sites.map(copyVehiclePlacement),
        fittings: vehicle.fittings.map((fitting) => copyVehicleFitting(fitting, restoreItem(registry, fitting.item))),
      };
      validateBuild(registry, build);
      assertLocks(registry, build, driven);
      return [id, build];
    });
    this.store.restore(entries, state.nextId);
    this.factories.clear();
    this.ended = new Set(state.ended);
    this.carries.clear();
    for (const [id, carried] of carries) {
      this.carries.set(id, carried);
    }
    this.drives.clear();
    for (const [id, driven] of drives) {
      this.drives.set(id, driven);
    }
    this.waiting.clear();
    for (const id of state.unsettled) {
      this.waiting.add(id);
    }
    this.swings.clear();
    for (const { id, fittingId, swing } of state.swings) {
      const byFitting = this.swings.get(id) ?? new Map<string, PartSwing>();
      byFitting.set(fittingId, { ...swing });
      this.swings.set(id, byFitting);
    }
    this.builds += 1;
    this.journal.restart();
  }
}
