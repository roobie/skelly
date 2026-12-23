// A vehicle's work sites, as the Work on screen lists, picks and services them.
import type { Registry } from '@skelly/engine/content';
import {
  claimed,
  conditionBand,
  type Item,
  type PartServiceOption,
  type PartServiceRequest,
  type PieceWorkProjection,
} from '@skelly/engine/inventory';
import type { Session } from '@skelly/engine/session';
import { type ClockSettings, simSeconds, simToGameSeconds } from '@skelly/engine/sim';
import { coreMessage, fillText } from '@skelly/engine/text';
import {
  copyVehicleWorkPlacement,
  projectVehicleParts,
  type ReadonlyView,
  type VehicleView,
  type VehicleWorkPlacement,
  vehicleName,
  vehicleSiteName,
} from '@skelly/engine/vehicles';
import type { Triple } from '../render/slotSockets.ts';
import { type CraftRow, craftingText, craftTime, heldWorkRow } from './craftReadout.ts';
import { partServiceRow } from './partServiceRow.ts';
import type { TankPourAction } from './tankPours.ts';
import type { SiteAnchor, SiteService, WorkSite, WorkSiteProducer, WorkTarget } from './workSite.ts';

/** A place on a build: an authored site, a fitted part's own placement, or a held job's target. */
type Placement = ReadonlyView<VehicleWorkPlacement & { id: string }>;

/**
 * What a vehicle's sites are read from. The build comes as a view with no write path, and whatever else its sites need
 * comes from these questions, so neither the inventory nor the vehicle store reaches the producer.
 */
export interface VehicleSiteSource {
  readonly registry: Registry;
  /** Vehicle work and pours show the game time they take. */
  readonly clock: ClockSettings;
  readonly vehicle: (vehicleId: number) => VehicleView | undefined;
  readonly partName: (itemUid: number) => string;
  /** The loose parts in reach that go on a mount. */
  readonly spares: (mount: string) => readonly number[];
  /** The command owner's judgement of one part service. */
  readonly service: (request: PartServiceRequest) => PartServiceOption | undefined;
  /** The job a vehicle holds. */
  readonly job: (vehicleId: number) => PieceWorkProjection | undefined;
  /** Why a held job can't be cancelled now. */
  readonly cancelRefusal: (workUid: number) => string | undefined;
  readonly pours: (tankUid: number) => readonly TankPourAction[];
  /**
   * The box, in world metres where the build is placed, that a part takes up at a place: the one fitted there, else
   * the given spare or part type would.
   */
  readonly box: (
    vehicleId: number,
    placement: Placement,
    part: { readonly itemUid: number } | { readonly type: string } | { readonly mount: string },
  ) => { readonly position: Triple; readonly size: Triple } | undefined;
  /** Changes whenever what the sites show may have. */
  readonly version: () => unknown;
}

type SiteSession = Pick<Session, 'inventory' | 'reach'> & {
  clock: ClockSettings;
  crafting: Pick<Session['crafting'], 'previewPartService' | 'previewVehicleWork' | 'options'>;
};

/** The questions of `VehicleSiteSource` as a live session answers them. */
export const vehicleSiteSource = (
  { inventory, reach, clock, crafting }: SiteSession,
  {
    blockSize,
    pours,
  }: {
    blockSize: number;
    pours: (tank: Item) => readonly TankPourAction[];
  },
): VehicleSiteSource => {
  const { registry } = inventory;
  const mountOf = (type: string) => registry.items.get(type)?.vehicle?.mount;
  /** A stand-in part, which only has a shape to take up. */
  const shaped = (type: string): Item => ({ uid: 0, type, condition: 1, count: 1 }) as Item;
  /** What gives an empty place its shape: the spare or part type named, else any part that goes on the mount. */
  const standIn = (part: Parameters<VehicleSiteSource['box']>[2]): Item | undefined => {
    if ('itemUid' in part) {
      return inventory.itemByUid(part.itemUid);
    }
    if ('type' in part) {
      return shaped(part.type);
    }
    const type = [...registry.items.values()].find(
      ({ vehicle, model }) => vehicle?.mount === part.mount && model !== undefined,
    );
    return type && shaped(type.id);
  };
  return {
    registry,
    clock,
    vehicle: (vehicleId) => inventory.vehicles.get(vehicleId),
    partName: (itemUid) => inventory.name(inventory.itemByUid(itemUid)!),
    spares: (mount) =>
      reach()
        .entries.filter(({ item }) => mountOf(item.type) === mount)
        .map(({ item }) => item.uid),
    service: (request) => crafting.previewPartService(request),
    job: (vehicleId) => crafting.previewVehicleWork(vehicleId),
    cancelRefusal: (workUid) => {
      const { plan } = crafting.options(workUid).find(({ operation }) => operation === 'apart')!;
      return plan.ok ? undefined : plan.reason;
    },
    pours: (tankUid) => pours(inventory.itemByUid(tankUid)!),
    box: (vehicleId, placement, part) => {
      const vehicle = inventory.vehicles.get(vehicleId)!;
      const fitted = vehicle.fittings.find(({ id }) => id === placement.id);
      const item = fitted?.item ?? standIn(part);
      if (!item) {
        return;
      }
      // The part alone, placed as it would be in the build, so an empty place is marked where the part would stand.
      const [placed] = projectVehicleParts(
        registry,
        vehicleId,
        {
          ...vehicle,
          fittings: fitted
            ? [{ ...fitted, supportedBy: [] }]
            : [{ id: placement.id, ...copyVehicleWorkPlacement(placement), supportedBy: [], item }],
        },
        blockSize,
      );
      const { boxes } = placed!;
      if (boxes.length === 0) {
        return;
      }
      const min = [0, 1, 2].map((axis) => Math.min(...boxes.map((box) => box.min[axis]!)));
      const max = [0, 1, 2].map((axis) => Math.max(...boxes.map((box) => box.max[axis]!)));
      return {
        position: min.map((value, axis) => (value + max[axis]!) / 2) as unknown as Triple,
        size: min.map((value, axis) => max[axis]! - value) as unknown as Triple,
      };
    },
    version: () => [inventory.version, inventory.vehicles.revision],
  };
};

/** A row with nothing to weigh: a refused stand-in, a cancel or a pour. */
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
}

const anchorAt = (
  { source, vehicleId }: Context,
  placement: Placement,
  part: Parameters<VehicleSiteSource['box']>[2],
): { anchor?: SiteAnchor } => {
  const box = source.box(vehicleId, placement, part);
  return box ? { anchor: { position: box.position, pickSize: box.size, socketArt: false } } : {};
};

/** A fit or a removal at a place, judged as the command would judge it. */
const partService = (
  { source, vehicleId }: Context,
  placement: Placement,
  { operation, itemUid }: { operation: 'remove' | 'fit'; itemUid: number },
): SiteService => {
  const target = {
    kind: 'vehicle' as const,
    vehicleId,
    site: { id: placement.id, ...copyVehicleWorkPlacement(placement) },
  };
  const request: PartServiceRequest = operation === 'fit' ? { target, operation, itemUid } : { target, operation };
  const option = source.service(request);
  const { registry } = source;
  return {
    row: option
      ? partServiceRow(registry, option)
      : plainRow({
          id: `part:${placement.id}:${operation}:${itemUid}`,
          itemName: source.partName(itemUid),
          kind: operation === 'fit' ? 'fit_part' : 'remove_part',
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

const pourServices = ({ source }: Context, tankUid: number): SiteService[] => {
  const text = craftingText(source.registry);
  return source.pours(tankUid).map(({ direction, label, durationSimSeconds, payload, refusal }) => ({
    row: plainRow({
      id: `pour:${direction}:${payload.sourceUid}:${payload.receiverUid}`,
      itemName: label,
      kind: 'pour',
      commit: label,
      reason: refusal,
      ...(refusal === undefined
        ? { length: craftTime(simToGameSeconds(source.clock, simSeconds(durationSimSeconds)), text) }
        : {}),
    }),
    start: payload,
  }));
};

type Fitting = VehicleView['fittings'][number];
/** The part a site holds, as the site shows it. */
const shownPart = ({ source }: Context, { item }: Fitting): NonNullable<WorkSite['part']> => ({
  name: source.partName(item.uid),
  condition: conditionBand(source.registry, item.condition),
  itemUid: item.uid,
});

/** A fitted part: a removal where its site or, for an add-on, the part itself asks for work, and a tank its pours. */
const filledSite = (
  context: Context,
  {
    placement,
    fitted,
    name,
    workable,
  }: { placement: Placement; fitted: Fitting; name: string | undefined; workable: boolean },
  held: boolean,
): WorkSite => {
  const { registry } = context.source;
  const part = shownPart(context, fitted);
  const { uid: itemUid, type } = fitted.item;
  let services: SiteService[];
  if (held) {
    services = heldServices(context);
  } else {
    services = [
      ...pourServices(context, itemUid),
      ...(workable ? [partService(context, placement, { operation: 'remove', itemUid })] : []),
    ];
  }
  return {
    id: placement.id,
    name: name ?? part.name,
    ...anchorAt(context, placement, { itemUid }),
    part,
    ...(registry.items.get(type)?.vessel ? { kept: true } : {}),
    services,
  };
};

/** An empty place that takes parts: a fit for each spare in reach, else one that says there is none. */
const vacantSite = (
  context: Context,
  {
    placement,
    name,
    mount,
    timeGameMinutes,
  }: { placement: Placement; name: string; mount: string; timeGameMinutes: number },
): WorkSite => {
  const { source } = context;
  const spares = source.spares(mount);
  const services = spares.map((itemUid) => partService(context, placement, { operation: 'fit', itemUid }));
  if (services.length === 0) {
    const { registry } = source;
    services.push({
      row: plainRow({
        id: `part:${placement.id}:fit`,
        itemName: name,
        kind: 'fit_part',
        length: craftTime(timeGameMinutes, craftingText(registry)),
        reason: claimed(registry.ui, 'interface')!.screenText.vehicle.noPart,
      }),
      start: undefined,
    });
  }
  return {
    id: placement.id,
    name,
    ...anchorAt(context, placement, spares[0] === undefined ? { mount } : { itemUid: spares[0] }),
    services,
  };
};

/**
 * A build's work sites: its authored sites, the fitted add-ons no authored site covers, and the place of a held job
 * neither covers. The held job's site leads. An empty site that takes no parts isn't listed.
 */
const sitesOf = (context: Context): WorkSite[] => {
  const { source, vehicle } = context;
  const { registry } = source;
  const job = vehicle.work?.work;
  const held = job?.kind === 'partService' && job.site.kind === 'vehicle' ? { ...job, target: job.site.target } : null;
  const fittings = new Map(vehicle.fittings.map((fitting) => [fitting.id, fitting]));
  const authored = vehicle.sites.flatMap((site): WorkSite[] => {
    const fitted = fittings.get(site.id);
    const { service } = site;
    const name = service && site.site ? vehicleSiteName(registry, site.site) : undefined;
    const isHeld = held?.target.id === site.id;
    if (fitted) {
      return [filledSite(context, { placement: site, fitted, name, workable: service !== undefined }, isHeld)];
    }
    if (!(service && name)) {
      return [];
    }
    if (isHeld) {
      return [
        {
          id: site.id,
          name,
          ...anchorAt(context, site, { type: held.part }),
          services: heldServices(context),
        },
      ];
    }
    return [
      vacantSite(context, { placement: site, name, mount: service.mount, timeGameMinutes: service.timeGameMinutes }),
    ];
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
        },
        held?.target.id === fitted.id,
      ),
    );
  const sites = [...authored, ...addOns];
  if (held && !sites.some(({ id }) => id === held.target.id)) {
    sites.push({
      id: held.target.id,
      name: fillText(claimed(registry.ui, 'interface')!.screenText.vehicle.empty, {
        site: registry.items.get(held.part)!.name,
      }),
      ...anchorAt(context, held.target, { type: held.part }),
      services: heldServices(context),
    });
  }
  return sites.sort((a, b) => Number(b.id === held?.target.id) - Number(a.id === held?.target.id));
};

/** The vehicle producer of work sites. */
export const vehicleSites = (source: VehicleSiteSource): WorkSiteProducer => {
  const contextOf = (target: WorkTarget): Context | undefined => {
    const vehicle = target.kind === 'vehicle' ? source.vehicle(target.id) : undefined;
    return vehicle && { source, vehicleId: target.id, vehicle };
  };
  return {
    serves: (target) => contextOf(target) !== undefined,
    name: (target) => vehicleName(source.registry, contextOf(target)!.vehicle),
    sites: (target) => sitesOf(contextOf(target)!),
    drawState: () => source.version(),
  };
};
