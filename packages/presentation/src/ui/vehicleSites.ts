// A vehicle's work sites, as the Work on screen lists, picks and services them.
import type { Registry } from '@skelly/engine/content';
import { actionText } from '@skelly/engine/input';
import {
  batteryCapacityMicrojoules,
  batteryEnergy,
  claimed,
  conditionBand,
  type Item,
  type PartServiceOption,
  type PartServiceRequest,
  type PieceWorkProjection,
} from '@skelly/engine/inventory';
import type { Session } from '@skelly/engine/session';
import { coreLabel, coreMessage, countText, fillText, tankText, volumeText } from '@skelly/engine/text';
import {
  type CargoFloor,
  type CargoPlacement,
  type CargoSizing,
  cargoCorner,
  copyVehicleWorkPlacement,
  type DrivePlace,
  type EngineJob,
  emptyPlaces,
  engineOf,
  type FloorCell,
  floorSquares,
  type MissingForControl,
  type MissingForDrive,
  missingForControl,
  missingForDrive,
  missingForEngine,
  needsLiftingGear,
  projectVehicleParts,
  type ReadonlyView,
  type StarterRefusal,
  starterRefusal,
  startMicrojoules,
  type VehicleView,
  type VehicleWorkPlacement,
  vehicleName,
  vehicleSiteName,
} from '@skelly/engine/vehicles';
import type { Triple } from '../render/slotSockets.ts';
import { type CraftRow, craftingText, craftTime, heldWorkRow } from './craftReadout.ts';
import type { FloorPlanSource, PlanCell, PlanOutline, PlanSquare } from './floorPlan.ts';
import { partServiceRow } from './partServiceRow.ts';
import type { SiteAnchor, SiteService, WorkSite, WorkSiteProducer, WorkTarget } from './workSite.ts';

/** A place on a build: an authored site, a fitted part's own placement, or a held job's target. */
type Placement = ReadonlyView<VehicleWorkPlacement & { id: string }>;

type FitTarget = Parameters<Session['crafting']['vehicleFitOptions']>[0];

/**
 * What a vehicle's sites are read from. The build comes as a view with no write path, and whatever else its sites need
 * comes from these questions, so neither the inventory nor the vehicle store reaches the producer.
 */
export interface VehicleSiteSource {
  readonly registry: Registry;
  readonly vehicle: (vehicleId: number) => VehicleView | undefined;
  readonly partName: (itemUid: number) => string;
  readonly item: (itemUid: number) => ReadonlyView<Item>;
  /** The command owner's fits for a vacant site, and the parts that nearly fit. */
  readonly fits: Session['crafting']['vehicleFitOptions'];
  /** The items of those fits, which nothing has to judge to mark the place. */
  readonly spares: Session['crafting']['vehicleFitSpares'];
  /** The loose loaded cargo spaces in reach, with where each load floor of the build takes them. */
  readonly cargoOffers: Session['crafting']['vehicleCargoOffers'];
  /** The empty cargo spaces in reach, which have no size until they are marked out on a floor. */
  readonly emptyCargo: Session['crafting']['vehicleEmptyCargo'];
  /**
   * The map of the load floor `support` for a cargo space of item type `type`; none where `support` is no load floor.
   * The same object answers for as long as the build stands.
   */
  readonly floor: (vehicleId: number, support: string, type: string) => CargoFloor | undefined;
  /** Changes whenever an item does, so what was read of one can be kept until it has. */
  readonly itemsVersion: () => number;
  /** What a drag from floor cell `anchor` to `to` comes to (`Inventory.cargoSizing`). */
  readonly sizing: (
    vehicleId: number,
    support: string,
    itemUid: number,
    drag: { readonly anchor: FloorCell; readonly to: FloorCell },
  ) => CargoSizing | undefined;
  /** The command owner's judgement of one part service. */
  readonly service: (request: PartServiceRequest) => PartServiceOption | undefined;
  /** The job a vehicle holds. */
  readonly job: (vehicleId: number) => PieceWorkProjection | undefined;
  /** Why a held job can't be cancelled now. */
  readonly cancelRefusal: (workUid: number) => string | undefined;
  /**
   * The box, in world metres where the build is placed, that a part takes up at a place: the one fitted there, else
   * the given spare or part type would. `cargo` is the size a spare cargo space would take there.
   */
  readonly box: (
    vehicleId: number,
    placement: Placement,
    part:
      | { readonly itemUid: number; readonly cargo?: [number, number, number] }
      | { readonly type: string }
      | { readonly mount: string },
  ) => { readonly position: Triple; readonly size: Triple } | undefined;
  /** Why the starter would be refused; a running engine never is. */
  readonly refusal: (vehicleId: number) => StarterRefusal | undefined;
  /** What the build lacks to drive, running or not. */
  readonly missing: (vehicleId: number) => MissingForDrive | undefined;
  /** The empty places that cost the build braking or steering. */
  readonly control: (vehicleId: number) => MissingForControl;
  /** The empty places that cost the engine `job`. */
  readonly engineParts: (vehicleId: number, job: EngineJob) => readonly string[];
  /** Changes whenever what a vehicle's sites show may have, a tank's burnt fuel included. */
  readonly version: (vehicleId: number) => unknown;
}

/**
 * A battery's charge as its row says it; none for any other part. It reads none only while the battery holds less than
 * `start`, one start of this car's engine, so the row agrees with the wheel.
 */
const charged = (registry: Registry, item: ReadonlyView<Item>, start: number): string | undefined => {
  const capacity = batteryCapacityMicrojoules(registry, item.type);
  if (capacity === undefined) {
    return undefined;
  }
  const energy = batteryEnergy(registry, item);
  // Multiplied first: dividing first can fall just short of a whole percent and show the one below.
  const percent = energy < start ? 0 : Math.max(1, Math.floor((energy * 100) / capacity));
  return fillText(actionText(registry).survival.fillDetail, { percent: countText(percent) });
};

/** One start of this car's engine, which a battery's row is read against. */
const startOf = (registry: Registry, vehicle: VehicleView): number => {
  const engine = engineOf(registry, vehicle);
  // A car with no engine has no start to fall short of, so any charge at all reads as some.
  return engine ? startMicrojoules(engine) : 1;
};

/** What a fitted vessel or battery holds, as its row says it; none for any other part. */
const holding = (registry: Registry, item: ReadonlyView<Item>, start: number): string | undefined => {
  const { vessel } = registry.items.get(item.type)!;
  if (!vessel) {
    return charged(registry, item, start);
  }
  const contents = item.liquidContents;
  const capacity = vessel.capacityMicrolitres / 1000;
  const amounts = {
    volume: tankText((contents?.kind === 'filled' ? contents.volumeMicrolitres : 0) / 1000, capacity),
    capacity: volumeText(capacity),
  };
  return contents?.kind === 'filled'
    ? coreLabel(registry, 'reservoirHolding', { liquid: registry.liquids.get(contents.liquid)!.name, ...amounts })
    : coreLabel(registry, 'reservoir', amounts);
};

type SiteSession = Pick<Session, 'inventory'> & {
  crafting: Pick<
    Session['crafting'],
    | 'previewPartService'
    | 'previewVehicleWork'
    | 'vehicleCargoOffers'
    | 'vehicleEmptyCargo'
    | 'vehicleFitOptions'
    | 'vehicleFitSpares'
    | 'options'
  >;
};

/**
 * The box of a build's one fitting. It costs a projection, which changes with that part and the build's placement and
 * never with the player, so one is kept for each place of the build last asked about. An add-on's place is named for
 * its part, so places the build no longer has go when it is built on.
 */
const keptBoxes = (registry: Registry, blockSize: number) => {
  let of = 0;
  let builtAt = 0;
  const places = new Map<string, { shape: string; box: ReturnType<VehicleSiteSource['box']> }>();
  const measured = (vehicleId: number, vehicle: Parameters<typeof projectVehicleParts>[2]) => {
    const [placed] = projectVehicleParts(registry, vehicleId, vehicle, blockSize);
    // A reservation blocks nothing, and its place is still marked by the room it takes.
    const boxes = placed!.reserved ? [placed!.reserved] : placed!.boxes;
    if (boxes.length === 0) {
      return;
    }
    const min = [0, 1, 2].map((axis) => Math.min(...boxes.map((box) => box.min[axis]!)));
    const max = [0, 1, 2].map((axis) => Math.max(...boxes.map((box) => box.max[axis]!)));
    return {
      position: min.map((value, axis) => (value + max[axis]!) / 2) as unknown as Triple,
      size: min.map((value, axis) => max[axis]! - value) as unknown as Triple,
    };
  };
  const follow = (vehicleId: number, { fittings, sites }: VehicleView, built: number): void => {
    if (of !== vehicleId) {
      places.clear();
    } else if (builtAt !== built) {
      const had = new Set([...fittings, ...sites].map(({ id }) => id));
      for (const id of places.keys()) {
        if (!had.has(id)) {
          places.delete(id);
        }
      }
    }
    of = vehicleId;
    builtAt = built;
  };
  /** `vehicle` is the build `vehicleId`, as of `built`, with only the fitting to measure. */
  return (
    vehicleId: number,
    vehicle: Parameters<typeof projectVehicleParts>[2],
    { build, built }: { build: VehicleView; built: number },
  ) => {
    const [fitting] = vehicle.fittings;
    const { id, item } = fitting!;
    const shape = JSON.stringify([vehicle.origin, vehicle.facing, { ...fitting, item: [item.type, item.cargo] }]);
    follow(vehicleId, build, built);
    let kept = places.get(id);
    if (kept?.shape !== shape) {
      kept = { shape, box: measured(vehicleId, vehicle) };
      places.set(id, kept);
    }
    return kept.box;
  };
};

/** The questions of `VehicleSiteSource` as a live session answers them. */
export const vehicleSiteSource = (
  { inventory, crafting }: SiteSession,
  { blockSize }: { blockSize: number },
): VehicleSiteSource => {
  const { registry } = inventory;
  /** A stand-in part, which only has a shape to take up. */
  const shaped = (type: string): Item => ({ uid: 0, type, condition: 1, count: 1 }) as Item;
  /** What gives an empty place its shape: the spare or part type named, else any part that goes on the mount. */
  const standIn = (part: Parameters<VehicleSiteSource['box']>[2]): Item | undefined => {
    if ('itemUid' in part) {
      const item = inventory.itemByUid(part.itemUid);
      return item && part.cargo ? { ...item, cargo: part.cargo } : item;
    }
    if ('type' in part) {
      return shaped(part.type);
    }
    const type = [...registry.items.values()].find(
      ({ vehicle, model }) => vehicle?.mount === part.mount && model !== undefined,
    );
    return type && shaped(type.id);
  };
  // The screen asks on every redraw, and the answer changes only with what a build is made of.
  let diagnosed: { vehicleId: number; built: number; missing: MissingForDrive | undefined } | undefined;
  const boxOf = keptBoxes(registry, blockSize);
  return {
    registry,
    vehicle: (vehicleId) => inventory.vehicles.get(vehicleId),
    partName: (itemUid) => inventory.name(inventory.itemByUid(itemUid)!),
    item: (itemUid) => inventory.itemByUid(itemUid)!,
    fits: (target) => crafting.vehicleFitOptions(target),
    spares: (target) => crafting.vehicleFitSpares(target),
    cargoOffers: (vehicleId) => crafting.vehicleCargoOffers(vehicleId),
    emptyCargo: () => crafting.vehicleEmptyCargo(),
    floor: (vehicleId, support, type) => inventory.cargoFloorOf(vehicleId, support, type),
    itemsVersion: () => inventory.version,
    sizing: (vehicleId, support, itemUid, drag) => inventory.cargoSizing(vehicleId, support, itemUid, drag),
    service: (request) => crafting.previewPartService(request),
    job: (vehicleId) => crafting.previewVehicleWork(vehicleId),
    cancelRefusal: (workUid) => {
      const { plan } = crafting.options(workUid).find(({ operation }) => operation === 'apart')!;
      return plan.ok ? undefined : plan.reason;
    },
    box: (vehicleId, placement, part) => {
      const vehicle = inventory.vehicles.get(vehicleId)!;
      const fitted = vehicle.fittings.find(({ id }) => id === placement.id);
      const item = fitted?.item ?? standIn(part);
      if (!item) {
        return;
      }
      const fitting = fitted
        ? { ...fitted, supportedBy: [] }
        : { id: placement.id, ...copyVehicleWorkPlacement(placement), supportedBy: [], item };
      // The part alone, placed as it would be in the build, so an empty place is marked where the part would stand.
      return boxOf(
        vehicleId,
        { ...vehicle, fittings: [fitting] },
        { build: vehicle, built: inventory.vehicles.builtRevision },
      );
    },
    refusal: (vehicleId) => {
      const running = inventory.vehicles.driven(vehicleId)?.powertrain?.running;
      return running ? undefined : starterRefusal(registry, inventory.vehicles.get(vehicleId)!);
    },
    missing: (vehicleId) => {
      const built = inventory.vehicles.builtRevision;
      if (diagnosed?.vehicleId !== vehicleId || diagnosed.built !== built) {
        const missing = missingForDrive(registry, inventory.vehicles.get(vehicleId)!);
        diagnosed = { vehicleId, built, missing };
      }
      return diagnosed.missing;
    },
    control: (vehicleId) => missingForControl(registry, inventory.vehicles.get(vehicleId)!),
    engineParts: (vehicleId, job) => missingForEngine(registry, inventory.vehicles.get(vehicleId)!, job),
    version: (vehicleId) => {
      const vehicle = inventory.vehicles.get(vehicleId)!;
      const start = startOf(registry, vehicle);
      return [
        inventory.version,
        inventory.vehicles.revision,
        // Drive work is refused while the engine runs, which changes neither revision.
        inventory.vehicles.driven(vehicleId)?.powertrain?.running,
        ...vehicle.fittings.map(({ item }) => holding(registry, item, start)),
      ];
    },
  };
};

/** A row with nothing to weigh: a refused stand-in or a cancel. */
const plainRow = (row: Pick<CraftRow, 'id' | 'itemName' | 'kind'> & Partial<CraftRow>): CraftRow => ({
  name: row.itemName,
  reason: undefined,
  components: [],
  qualities: [],
  skills: [],
  workstation: null,
  ...row,
});

interface Context {
  readonly source: VehicleSiteSource;
  readonly vehicleId: number;
  readonly vehicle: VehicleView;
  /** The empty cargo spaces in reach, gathered once for every floor. */
  readonly empties: () => readonly { readonly uid: number; readonly type: string }[];
  readonly plan: ReturnType<typeof keptPlans>;
}

/** Which floor's plan is asked for, and for which item. */
interface PlanAsk {
  readonly support: string;
  readonly itemUid: number;
  /** Where a loaded space is offered. */
  readonly at?: CargoPlacement | undefined;
}

const anchorAt =
  ({ source, vehicleId }: Context, placement: Placement, part: () => Parameters<VehicleSiteSource['box']>[2]) =>
  (): SiteAnchor | undefined => {
    const box = source.box(vehicleId, placement, part());
    return box && { position: box.position, pickSize: box.size, socketArt: false };
  };

const once = <T>(read: () => T): (() => T) => {
  let made: { value: T } | undefined;
  return () => {
    made ??= { value: read() };
    return made.value;
  };
};

/**
 * A site whose mark and services are worked out when first read: a mark projects a part, judging a service tries the
 * whole build against the world, and the screen reads the marks of the sites it numbers and the shown site's services.
 * Spreading a site reads both.
 */
const readLater = (
  site: Omit<WorkSite, 'anchor' | 'services'>,
  anchorOf: () => SiteAnchor | undefined,
  judge: () => readonly SiteService[] = () => [],
): WorkSite => {
  const anchor = once(anchorOf);
  const services = once(judge);
  return {
    ...site,
    get anchor() {
      return anchor();
    },
    get services() {
      return services();
    },
  };
};

const targetAt = (
  { vehicleId }: Context,
  placement: Placement,
  cargo?: [number, number, number] | undefined,
): FitTarget => ({
  kind: 'vehicle',
  vehicleId,
  site: { id: placement.id, ...copyVehicleWorkPlacement(placement), ...(cargo ? { cargo } : {}) },
});

/** A removal of the part at a place, judged as the command would judge it. */
const removal = (context: Context, placement: Placement, itemUid: number): SiteService => {
  const { source } = context;
  const request: PartServiceRequest = { target: targetAt(context, placement), operation: 'remove' };
  const option = source.service(request);
  const { registry } = source;
  return {
    row: option
      ? partServiceRow(registry, option)
      : plainRow({
          id: `part:${placement.id}:remove:${itemUid}`,
          itemName: source.partName(itemUid),
          kind: 'remove_part',
          reason: coreMessage(registry, 'gone'),
        }),
    start: { kind: 'craft.service-part', ...request },
  };
};

/** Continue and Cancel of the job the vehicle holds, which are all its site offers. */
const heldServices = ({ source, vehicleId }: Context): SiteService[] => {
  const work = source.job(vehicleId)!;
  const { registry } = source;
  const text = claimed(registry.ui, 'interface')!.screenText.vehicle;
  const resume = heldWorkRow(registry, work);
  const { length: _length, ...shown } = resume;
  return [
    { row: resume, start: { kind: 'inventory.work', itemUid: work.workUid, operation: 'continue' } },
    {
      row: {
        ...shown,
        id: `cancel:${work.workUid}`,
        name: text.cancel,
        itemName: text.cancel,
        kind: 'cancel',
        commit: text.cancel,
        reason: source.cancelRefusal(work.workUid),
      },
      start: { kind: 'inventory.work', itemUid: work.workUid, operation: 'apart' },
    },
  ];
};

/** A floor's plan, nose up and the vehicle's left on the left, for one cargo space. */
const projectPlan = (
  context: Context,
  floor: CargoFloor,
  { support, itemUid, at, stamp }: PlanAsk & { readonly stamp: number },
): FloorPlanSource => {
  const { source, vehicle, vehicleId } = context;
  const { registry } = source;
  const text = vehicleText(registry);
  const squares = floorSquares(floor);
  // A load floor's cells count along the vehicle's x, its left, and then z, its front.
  const xs = squares.map(({ cell }) => cell[0]);
  const zs = squares.map(({ cell }) => cell[1]);
  const [left, right, front, back] = [Math.max(...xs), Math.min(...xs), Math.max(...zs), Math.min(...zs)];
  const toPlan = ([x, z]: FloorCell): PlanCell => ({ column: left - x, row: front - z });
  const toFloor = ({ column, row }: PlanCell): FloorCell => [left - column, front - row];
  // A part takes many cells and its name is a search through every item, so each is read once.
  const parts = new Map<string, NonNullable<PlanSquare['part']>>();
  const partAt = (fittingId: string): NonNullable<PlanSquare['part']> => {
    let part = parts.get(fittingId);
    if (!part) {
      const { item } = vehicle.fittings.find(({ id }) => id === fittingId)!;
      part = { name: source.partName(item.uid), cargo: Boolean(registry.items.get(item.type)!.vehicle!.cargoSpace) };
      parts.set(fittingId, part);
    }
    return part;
  };
  const { cargo } = source.item(itemUid);
  /** A loaded space's footprint across the floor and along it. */
  const size = cargo && ([cargo[0], cargo[2]] as const);
  const about = (pointed: PlanCell): FloorCell => {
    const [x, z] = toFloor(pointed);
    const [across, along] = size!;
    const within = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));
    return [
      within(x - Math.floor((across - 1) / 2), right, left - across + 1),
      within(z - Math.floor((along - 1) / 2), back, front - along + 1),
    ];
  };
  const outline = (anchor: PlanCell, to: PlanCell): PlanOutline | undefined => {
    const drag = size ? { anchor: about(anchor), to: about(anchor) } : { anchor: toFloor(anchor), to: toFloor(to) };
    const sizing = source.sizing(vehicleId, support, itemUid, drag);
    return (
      sizing && {
        topLeft: toPlan(sizing.high),
        bottomRight: toPlan(sizing.low),
        across: sizing.cells[0],
        height: sizing.cells[1],
        along: sizing.cells[2],
        stopped: [...new Set(sizing.stopped.flatMap(({ part }) => (part ? [partAt(part).name] : [])))],
        placement: sizing.placement,
      }
    );
  };
  /** The cell the outline of a loaded space is offered about. */
  const offered = (): PlanCell | undefined => {
    if (!(at && size)) {
      return undefined;
    }
    const [x, z] = cargoCorner(floor, at.at, at.cargo);
    return toPlan([x + Math.floor((size[0] - 1) / 2), z + Math.floor((size[1] - 1) / 2)]);
  };
  const spaceId = `cargo_${itemUid}_${support}`;
  return {
    text,
    key: spaceId,
    stamp,
    columns: left - right + 1,
    rows: front - back + 1,
    squares: squares.map(({ cell, free, part }) => ({
      ...toPlan(cell),
      free,
      part: part === undefined ? undefined : partAt(part),
    })),
    fixed: size !== undefined,
    initial: offered(),
    outline,
    judge: (placement) => {
      const target = targetAt(context, { id: spaceId, ...placement }, placement.cargo);
      const option = source.service({ target, operation: 'fit', itemUid });
      const rowId = markId(spaceId);
      return {
        row: option
          ? { ...partServiceRow(registry, option), id: rowId }
          : plainRow({
              id: rowId,
              itemName: source.partName(itemUid),
              kind: 'fit_part',
              reason: coreMessage(registry, 'gone'),
            }),
        start: { kind: 'craft.service-part', target, operation: 'fit', itemUid },
      };
    },
  };
};

/**
 * The plan last asked for. The screen asks on every redraw and a plan reads every cell of its floor, so it is kept
 * until the floor's map, an item or the question changes.
 */
const keptPlans = () => {
  let kept: { floor: CargoFloor; of: string; plan: FloorPlanSource } | undefined;
  let stamp = 0;
  return (context: Context, ask: PlanAsk): FloorPlanSource | undefined => {
    const { source, vehicleId } = context;
    const floor = source.floor(vehicleId, ask.support, source.item(ask.itemUid).type);
    if (!floor) {
      return undefined;
    }
    const of = JSON.stringify([vehicleId, ask.support, ask.itemUid, ask.at, source.itemsVersion()]);
    if (kept?.floor !== floor || kept.of !== of) {
      stamp += 1;
      kept = { floor, of, plan: projectPlan(context, floor, { ...ask, stamp }) };
    }
    return kept.plan;
  };
};

/** The one row a cargo space has on a floor, whatever rectangle is drawn. */
const markId = (fittingId: string): string => `part:${fittingId}:mark`;

/** The fit of an empty cargo space on the load floor `support`, marked out on its plan. */
const marking = (context: Context, support: string, itemUid: number): SiteService => {
  const { source } = context;
  return {
    row: plainRow({
      id: markId(`cargo_${itemUid}_${support}`),
      itemName: source.partName(itemUid),
      kind: 'fit_part',
      reason: vehicleText(source.registry).planNoArea,
    }),
    start: undefined,
    plan: () => context.plan(context, { support, itemUid }),
  };
};

type Fitting = VehicleView['fittings'][number];
/** Whether an add-on's part asks for work of its own. */
const addOnWork = (registry: Registry, { item }: Fitting): boolean => {
  const part = registry.items.get(item.type)?.vehicle;
  return part?.addon !== undefined && part.service !== undefined;
};

/** The part a site holds, as the site shows it. */
const shownPart = ({ source }: Context, { item }: Fitting): NonNullable<WorkSite['part']> => ({
  name: source.partName(item.uid),
  condition: conditionBand(source.registry, item.condition),
  itemUid: item.uid,
});

/**
 * A fitted part: a removal where its site or, for an add-on, the part itself asks for work, and what a tank or a battery
 * holds.
 */
const filledSite = (
  context: Context,
  {
    placement,
    fitted,
    name,
    workable,
    start,
  }: { placement: Placement; fitted: Fitting; name: string | undefined; workable: boolean; start: number },
  held: boolean,
): WorkSite => {
  const { registry } = context.source;
  const part = shownPart(context, fitted);
  const { uid: itemUid } = fitted.item;
  const holds = holding(registry, fitted.item, start);
  const { source, vehicle, vehicleId } = context;
  // A build holds one job at a time, so nothing is marked out while it holds one.
  const sets = vehicle.work
    ? []
    : context.empties().filter(({ type }) => source.floor(vehicleId, placement.id, type) !== undefined);
  const site = {
    id: placement.id,
    name: name ?? part.name,
    part,
    ...(holds === undefined ? {} : { holds }),
    ...(holds !== undefined || workable || held || sets.length > 0 ? { kept: true } : {}),
  };
  return readLater(
    site,
    anchorAt(context, placement, () => ({ itemUid })),
    () => {
      if (held) {
        return heldServices(context);
      }
      const marks = sets.map(({ uid }) => marking(context, placement.id, uid));
      return workable ? [...marks, removal(context, placement, itemUid)] : marks;
    },
  );
};

/** An empty place that takes parts: what the command owner offers there, else one that says there is nothing. */
const vacantSite = (
  context: Context,
  {
    placement,
    name,
    mount,
    timeGameMinutes,
    fault,
  }: { placement: Placement; name: string; mount: string; timeGameMinutes: number; fault: Pick<WorkSite, 'fault'> },
): WorkSite => {
  const { source } = context;
  const target = targetAt(context, placement);
  const site = { id: placement.id, name, ...fault, kept: true };
  // A near miss has another part's shape, so it never marks the place.
  const anchor = anchorAt(context, placement, () => {
    const [first] = source.spares(target);
    return first === undefined ? { mount } : { itemUid: first };
  });
  return readLater(site, anchor, () => {
    const { fits, nearMisses } = source.fits(target);
    const start = startOf(source.registry, context.vehicle);
    const services = [...fits, ...nearMisses].map((option): SiteService => {
      const holds = charged(source.registry, source.item(option.itemUid!), start);
      return {
        row: { ...partServiceRow(source.registry, option), ...(holds === undefined ? {} : { holds }) },
        start: { kind: 'craft.service-part', target, operation: 'fit', itemUid: option.itemUid! },
      };
    });
    const heavy = heavyAt(context, placement.id);
    if (fits.length > 0 || (services.length > 0 && !heavy)) {
      return services;
    }
    const { registry } = source;
    const row = plainRow({
      id: `part:${placement.id}:fit`,
      itemName: name,
      kind: 'fit_part',
      length: craftTime(timeGameMinutes, craftingText(registry)),
      // No spare that fits to judge, so the place itself says where no hands can fit its part.
      reason: heavy ? coreMessage(registry, 'partNeedsLifting') : vehicleText(registry).noPart,
    });
    return [{ row, start: undefined }, ...services];
  });
};

/** A loose loaded cargo space offered a place on one of the build's load floors, or told that floor has no room. */
const cargoSite = (
  context: Context,
  { id, itemUid, support, placement }: ReturnType<VehicleSiteSource['cargoOffers']>[number],
): WorkSite => {
  const { source } = context;
  const { registry } = source;
  const site = { id, name: source.partName(itemUid), kept: true };
  const plan = () => context.plan(context, { support, itemUid, at: placement });
  if (!placement) {
    const row = plainRow({
      id: `part:${id}:fit`,
      itemName: site.name,
      kind: 'fit_part',
      reason: coreMessage(registry, 'noFloorRoom'),
    });
    return readLater(
      site,
      () => undefined,
      () => [{ row, start: undefined, plan }],
    );
  }
  const { cargo } = placement;
  const at = { id, ...placement };
  const target = targetAt(context, at, cargo);
  return readLater(
    site,
    anchorAt(context, at, () => ({ itemUid, cargo })),
    () => {
      const option = source.service({ target, operation: 'fit', itemUid });
      return option
        ? [
            {
              row: { ...partServiceRow(registry, option), id: markId(id) },
              start: { kind: 'craft.service-part', target, operation: 'fit', itemUid },
              plan,
            },
          ]
        : [];
    },
  );
};

/** The part the factory fits at a place. */
const factoryPart = ({ source, vehicle }: Context, siteId: string): string | undefined =>
  source.registry.vehicleBlueprints.get(vehicle.blueprint ?? '')?.fittings.find(({ id }) => id === siteId)?.part;

const heavyAt = (context: Context, siteId: string): boolean => {
  const part = factoryPart(context, siteId);
  return part !== undefined && needsLiftingGear(context.source.registry, part);
};

/**
 * An empty place with no work, listed because the status lines name its part: a missing engine, or a part the build
 * lacks to drive. It says why it offers nothing.
 */
const unworkedSites = (context: Context): ((site: VehicleView['sites'][number]) => WorkSite[]) => {
  const { source, vehicleId } = context;
  const { registry } = source;
  const faultAt = partFaults(context);
  const engineless = source.refusal(vehicleId) === 'noEngine';
  return (site) => {
    const part = factoryPart(context, site.id);
    if (part === undefined) {
      return [];
    }
    const { fault } = faultAt(site.id);
    if (!(fault || (engineless && registry.items.get(part)!.vehicle!.engine))) {
      return [];
    }
    const text = vehicleText(registry);
    const listed = {
      id: site.id,
      name: site.site ? vehicleSiteName(registry, site.site) : registry.items.get(part)!.name,
      fault: fault ?? { label: text.missingForDrive, detail: undefined },
      blocked: needsLiftingGear(registry, part) ? coreMessage(registry, 'partNeedsLifting') : text.noWork,
      kept: true,
    };
    return [
      readLater(
        listed,
        anchorAt(context, site, () => ({ type: part })),
      ),
    ];
  };
};

const vehicleText = (registry: Registry) => claimed(registry.ui, 'interface')!.screenText.vehicle;

/**
 * The mark an empty place carries when the build lacks its part to start, run or charge its engine, to brake, steer or
 * drive; drive speaks over the rest.
 */
const partFaults = ({ source, vehicleId }: Context): ((siteId: string) => Pick<WorkSite, 'fault'>) => {
  const missing = source.missing(vehicleId);
  const control = source.control(vehicleId);
  const text = vehicleText(source.registry);
  const marked = (ids: readonly string[], label: string) =>
    ids.map((id) => [id, { fault: { label, detail: undefined } }] as const);
  const faults = new Map([
    ...marked(source.engineParts(vehicleId, 'start'), text.missingForStarting),
    ...marked(source.engineParts(vehicleId, 'charge'), text.missingForCharging),
    ...marked(control.brakes, text.missingForBrakes),
    ...marked(control.steering, text.missingForSteering),
    ...marked(missing?.shared.map(({ id }) => id) ?? [], text.missingForDrive),
    ...marked(missing?.alternatives.map(({ id }) => id) ?? [], text.driveOption),
  ]);
  return (siteId) => faults.get(siteId) ?? {};
};

/**
 * What the build lacks to drive, as one line; none where nothing is, or the engine is all it lacks and another line
 * names that already.
 */
const driveLine = ({ source, vehicleId, vehicle }: Context, engineNamed: boolean): string | undefined => {
  const missing = source.missing(vehicleId);
  if (!missing) {
    return undefined;
  }
  const { registry } = source;
  const text = vehicleText(registry);
  const sites = new Map(vehicle.sites.map(({ id, site }) => [id, site]));
  const named = ({ id, part }: DrivePlace): string => {
    const site = sites.get(id);
    return site ? vehicleSiteName(registry, site) : registry.items.get(part)!.name;
  };
  const shared = missing.shared
    .filter(({ part }) => !(engineNamed && registry.items.get(part)!.vehicle!.engine))
    .map(named);
  const choices = missing.alternatives.map(named);
  const either = choices.length > 0 ? [choices.reduce((list, part) => fillText(text.partChoice, { list, part }))] : [];
  const places = [...shared, ...either];
  return places.length > 0 ? listLine(registry, text.noDrive, places) : undefined;
};

const joined = (registry: Registry, places: readonly string[]): string =>
  places.reduce((list, part) => fillText(vehicleText(registry).partList, { list, part }));

const listLine = (registry: Registry, line: string, places: readonly string[]): string =>
  fillText(line, { parts: joined(registry, places) });

const placeNames = ({ source, vehicle }: Context, ids: readonly string[]): string[] => {
  const sites = new Map(vehicle.sites.map(({ id, site }) => [id, site]));
  return ids.map((id) => vehicleSiteName(source.registry, sites.get(id)!));
};

/** What the build lacks to charge, brake and steer, a line each. */
const lackLines = (context: Context): string[] => {
  const { source, vehicleId } = context;
  const text = vehicleText(source.registry);
  const control = source.control(vehicleId);
  return (
    [
      [text.noCharging, source.engineParts(vehicleId, 'charge')],
      [text.noBrakes, control.brakes],
      [text.noSteering, control.steering],
    ] as const
  ).flatMap(([line, ids]) => (ids.length > 0 ? [listLine(source.registry, line, placeNames(context, ids))] : []));
};

/**
 * Why the engine can't be started. A missing starter is named while the engine runs on too, when no press is refused
 * for it yet.
 */
const starterLine = (context: Context, refusal: StarterRefusal | undefined): string | undefined => {
  const { source, vehicleId } = context;
  const { registry } = source;
  const start = source.engineParts(vehicleId, 'start');
  if (start.length > 0) {
    return coreMessage(registry, 'missingStartParts', { parts: joined(registry, placeNames(context, start)) });
  }
  return refusal && refusal !== 'missingStartParts' ? coreMessage(registry, refusal) : undefined;
};

/** The starter's refusal and then what the build lacks to drive, charge, brake and steer. */
const statusOf = (context: Context): string[] => {
  const refusal = context.source.refusal(context.vehicleId);
  const lines = [starterLine(context, refusal), driveLine(context, refusal === 'noEngine')];
  return [...lines.filter((line) => line !== undefined), ...lackLines(context)];
};

/**
 * A build's work sites: its authored sites, the fitted add-ons no authored site covers, the places offered to a loose
 * loaded cargo space, and the place of a held job none of those covers. The held job's site leads. An empty site that
 * takes no parts is listed only where the status lines name its part, and a place the factory left empty only while a
 * spare for it is offered.
 */
const sitesOf = (context: Context): WorkSite[] => {
  const { source, vehicle, vehicleId } = context;
  const { registry } = source;
  const job = vehicle.work?.work;
  const held = job?.kind === 'partService' && job.site.kind === 'vehicle' ? { ...job, target: job.site.target } : null;
  /** A held fit's escrowed spare, at the size it will have once in; else the part leaving, by its type. */
  const heldPart = () => {
    const [spare] = held!.components;
    if (!spare) {
      return { type: held!.part };
    }
    const { cargo } = held!.target;
    return { itemUid: spare.uid, ...(cargo ? { cargo: [...cargo] as [number, number, number] } : {}) };
  };
  const fittings = new Map(vehicle.fittings.map((fitting) => [fitting.id, fitting]));
  const start = startOf(registry, vehicle);
  const faultAt = partFaults(context);
  const unworked = unworkedSites(context);
  const addable = emptyPlaces(registry, vehicle.blueprint);
  const authored = vehicle.sites.flatMap((site): WorkSite[] => {
    const fitted = fittings.get(site.id);
    const { service } = site;
    const name = service && site.site ? vehicleSiteName(registry, site.site) : undefined;
    const isHeld = held?.target.id === site.id;
    if (fitted) {
      // A factory add-on has no work of its site's own, so it comes off by its part's.
      const workable = service !== undefined || addOnWork(registry, fitted);
      return [filledSite(context, { placement: site, fitted, name, workable, start }, isHeld)];
    }
    if (!(service && name)) {
      return unworked(site);
    }
    if (isHeld) {
      return [
        readLater({ id: site.id, name, ...faultAt(site.id), kept: true }, anchorAt(context, site, heldPart), () =>
          heldServices(context),
        ),
      ];
    }
    // Nothing is missing there, so an unfilled place with nothing to put in it says nothing.
    if (addable.has(site.id) && source.spares(targetAt(context, site)).length === 0) {
      return [];
    }
    const { mount, timeGameMinutes } = service;
    return [vacantSite(context, { placement: site, name, mount, timeGameMinutes, fault: faultAt(site.id) })];
  });
  const sited = new Set(vehicle.sites.map(({ id }) => id));
  const addOns = vehicle.fittings
    .filter(({ id }) => !sited.has(id))
    .map((fitted) =>
      filledSite(
        context,
        {
          placement: fitted,
          fitted,
          name: undefined,
          workable: registry.items.get(fitted.item.type)?.vehicle?.service !== undefined,
          start,
        },
        held?.target.id === fitted.id,
      ),
    );
  const offers = vehicle.work ? [] : source.cargoOffers(vehicleId).map((offer) => cargoSite(context, offer));
  const sites = [...authored, ...addOns, ...offers];
  if (held && !sites.some(({ id }) => id === held.target.id)) {
    const site = {
      id: held.target.id,
      name: fillText(claimed(registry.ui, 'interface')!.screenText.vehicle.empty, {
        site: registry.items.get(held.part)!.name,
      }),
      ...faultAt(held.target.id),
      kept: true,
    };
    sites.push(readLater(site, anchorAt(context, held.target, heldPart), () => heldServices(context)));
  }
  return sites.sort((a, b) => Number(b.id === held?.target.id) - Number(a.id === held?.target.id));
};

/** The vehicle producer of work sites. */
export const vehicleSites = (source: VehicleSiteSource): WorkSiteProducer => {
  const plan = keptPlans();
  const contextOf = (target: WorkTarget): Context | undefined => {
    const vehicle = target.kind === 'vehicle' ? source.vehicle(target.id) : undefined;
    const empties = once(() => source.emptyCargo().map((uid) => ({ uid, type: source.item(uid).type })));
    return vehicle && { source, vehicleId: target.id, vehicle, empties, plan };
  };
  return {
    serves: (target) => contextOf(target) !== undefined,
    name: (target) => vehicleName(source.registry, contextOf(target)!.vehicle),
    sites: (target) => sitesOf(contextOf(target)!),
    status: (target) => statusOf(contextOf(target)!),
    drawState: (target) => source.version(contextOf(target)!.vehicleId),
  };
};
