// Part service (`packages/deadvox/docs/holdout.md`, "Supplies and progression"): removing or fitting one part is a
// timed job held by what the part sits on. What only a kind of host knows is behind `PartHosts`; the housing half of
// planning here is pure, gated by the slot's own tools and skills.
import type { BlockEntity } from './blockEntities.ts';
import type { Character, CraftCharacter } from './character.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { coreMessage } from './coreText.ts';
import { type CraftRequirements, toolSkillStatus } from './crafting.ts';
import { instanceName } from './holders.ts';
import { housingBlueprint, slotAccepts } from './housing.ts';
import type { Inventory, Location } from './inventory.ts';
import type { Item, PartJobSite, PartServiceOperation } from './items.ts';
import type { ReachSnapshot } from './reach.ts';
import type { PartBlueprintDef } from './schema.ts';
import type { VehicleWorkTarget } from './vehicleInstances.ts';

/**
 * What a request works on; it says which kind of host it names. A vehicle's site is named with its placement, since an
 * add-on goes where the request puts it.
 */
export type PartServiceTarget =
  | { kind: 'piece'; entityUid: number; slot: string }
  | { kind: 'vehicle'; vehicleId: number; site: VehicleWorkTarget };

export type PartServiceRequest =
  | { target: PartServiceTarget; operation: 'remove' }
  | { target: PartServiceTarget; operation: 'fit'; itemUid: number };

type SiteOf<Kind extends PartJobSite['kind']> = Extract<PartJobSite, { kind: Kind }>;

export type PlannedSlotSite = SiteOf<'slot'> & { host: BlockEntity };
export type PlannedVehicleSite = SiteOf<'vehicle'> & { vehicleId: number };
/** A site with its live host. The host stays out of the saved job, since where the job lies says which it is. */
export type PlannedPartSite = PlannedSlotSite | PlannedVehicleSite;

export const savedSite = (site: PlannedPartSite): PartJobSite =>
  site.kind === 'slot'
    ? { kind: 'slot', furniture: site.furniture, slot: site.slot }
    : { kind: 'vehicle', target: structuredClone(site.target) };

export interface PartServicePlan {
  kind: 'partService';
  site: PlannedPartSite;
  operation: PartServiceOperation;
  /** The part type leaving the slot, or the spare's type going in. */
  part: string;
  /** A fit's spare, escrowed as the job's one component at Start. */
  spare?: Item;
  /** Game seconds, after content load. */
  timeGameMinutes: number;
}

/** A planned or begun job as its host is asked about it. */
export type PartJob<Site extends PlannedPartSite = PlannedPartSite> = Pick<
  PartServicePlan,
  'operation' | 'part' | 'spare'
> & { site: Site };

export type PartServiceWork = Extract<NonNullable<Item['work']>, { kind: 'partService' }>;

/** What a host is asked with: `work` is the job's own item once begun, `running` whether it is under way. */
export interface PartJobContext {
  readonly snapshot: ReachSnapshot;
  readonly character: Character;
  readonly work?: Item;
  readonly running?: boolean | undefined;
  readonly judged?: PreviewVerdicts | undefined;
}

/** What previews have judged, by what the job would leave; see `craftCommands.ts`, `verdictsAt`. */
export interface PreviewVerdicts {
  /** Kept while reach stands. */
  readonly kept: Map<string, string | undefined>;
  /** Refusals for a body in the way, which can leave with reach unchanged, so shared by one question's rows alone. */
  readonly passing: Map<string, string>;
  /** Set by the judge where the refusal it gave is one of those. */
  somebody?: true;
}

/**
 * The one way the job path asks whatever holds a part job. The path owns the job itself: its spare, progress, clock,
 * cancellation and what a refusal does to it.
 */
export interface PartHosts<Site extends PlannedPartSite = PlannedPartSite> {
  /** Whether the host can take the job now: it stands, holds no other job and is in reach. Asked before anything moves. */
  takes: (site: Site) => boolean;
  /** Puts the new job's work item on its host. */
  hold: (site: Site, work: Item) => void;
  /** The begun job with the host its work item lies on; undefined once it lies on none. */
  hosted: (work: Item, payload: PartServiceWork) => PartJob<Site> | undefined;
  /** Why the job can't run now; `work` is its own item once begun, which the host's reservation admits. */
  refusal: (job: PartJob<Site>, context: PartJobContext) => string | undefined;
  /** Moves the part and ends the job in one change, or throws leaving both as they were. */
  finish: (work: Item, payload: PartServiceWork, feet: Vec3) => void;
}

/** The host that owns each kind of site, picked by the site's `kind`. */
export const partHostsBySite = (bySite: {
  slot: PartHosts<PlannedSlotSite>;
  vehicle: PartHosts<PlannedVehicleSite>;
}): PartHosts => {
  // Each call hands a host only sites of its own kind, which the types of a lookup by kind cannot say.
  const host = (kind: PartJobSite['kind']) => bySite[kind] as unknown as PartHosts;
  return {
    takes: (site) => host(site.kind).takes(site),
    hold: (site, work) => host(site.kind).hold(site, work),
    hosted: (work, payload) => host(payload.site.kind).hosted(work, payload),
    refusal: (job, context) => host(job.site.kind).refusal(job, context),
    finish: (work, payload, feet) => host(payload.site.kind).finish(work, payload, feet),
  };
};

/**
 * Why a fit can't start with its spare: it is in reach, of the job's type, one the site takes and free to leave where
 * it is. Once begun, the spare is the job's own component and is not asked about again.
 */
export const startSpareRefusal = (
  inventory: Inventory,
  { part, spare }: Pick<PartJob, 'part' | 'spare'>,
  snapshot: ReachSnapshot,
  takes: (spare: Item) => boolean = () => true,
): string | undefined => {
  const reachable = spare && snapshot.entries.some(({ item }) => item === spare);
  if (!(spare && reachable && spare.type === part && takes(spare))) {
    return coreMessage(inventory.registry, 'noFittingPart');
  }
  return inventory.fittingSourceRefusal(spare);
};

export type ServiceSlot = PartBlueprintDef['slots'][number];

export const serviceSlot = (registry: Registry, furniture: string, slot: string): ServiceSlot | undefined =>
  housingBlueprint(registry, furniture)?.slots.find(({ id }) => id === slot);

export const serviceStatus = (
  slot: ServiceSlot,
  reach: ReachSnapshot,
  character: CraftCharacter,
): Pick<CraftRequirements, 'skills' | 'qualities'> => toolSkillStatus(slot.service, reach, character);

/**
 * The items in reach a part service can take as a spare: none that is work or can't leave where it is. Highest
 * condition first, then lowest uid, so the order is stable.
 */
export const looseSpares = (
  reach: ReachSnapshot,
  takes: (item: Item) => boolean,
  free: (item: Item) => boolean,
): Item[] =>
  reach.entries
    .map(({ item }) => item)
    .filter((item) => !item.work && takes(item) && free(item))
    .sort((a, b) => b.condition - a.condition || a.uid - b.uid);

/** Every spare of a type in reach that fits the slot, in that order. */
export const fittingSpares = (
  slot: ServiceSlot,
  type: string,
  reach: ReachSnapshot,
  free: (item: Item) => boolean,
): Item[] => looseSpares(reach, (item) => item.type === type && slotAccepts(slot, item), free);

/** Where a spare lies, as data a screen words; `in` names its immediate holder. */
export type SpareWhere = { kind: 'hand' } | { kind: 'worn' } | { kind: 'ground' } | { kind: 'in'; container: string };

/** Where a spare free to fit lies; undefined for a place no free spare can be, such as fitted or in work. */
export const spareWhere = (registry: Registry, location: Location): SpareWhere | undefined => {
  switch (location.kind) {
    case 'hand':
    case 'worn':
      return { kind: location.kind };
    case 'pile':
      return { kind: 'ground' };
    case 'pocket':
      return { kind: 'in', container: instanceName(registry, location.owner) };
    case 'furniture':
      return { kind: 'in', container: registry.furniture.get(location.entity.type)!.name };
    default:
      return undefined;
  }
};

export const planPartService = (
  entity: BlockEntity,
  slot: ServiceSlot,
  job: Pick<PartServicePlan, 'operation' | 'part' | 'spare'>,
): PartServicePlan => ({
  kind: 'partService',
  site: { kind: 'slot', furniture: entity.type, slot: slot.id, host: entity },
  operation: job.operation,
  part: job.part,
  ...(job.spare ? { spare: job.spare } : {}),
  timeGameMinutes: slot.service.timeGameMinutes,
});

export const planVehiclePartService = (
  { vehicleId, site }: Extract<PartServiceTarget, { kind: 'vehicle' }>,
  job: Pick<PartServicePlan, 'operation' | 'part' | 'spare'>,
  timeGameMinutes: number,
): PartServicePlan => ({
  kind: 'partService',
  site: { kind: 'vehicle', vehicleId, target: structuredClone(site) },
  operation: job.operation,
  part: job.part,
  ...(job.spare ? { spare: job.spare } : {}),
  timeGameMinutes,
});
