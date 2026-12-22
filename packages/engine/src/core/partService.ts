// Part service (`packages/deadvox/docs/holdout.md`, "Supplies and progression"): removing or fitting one part is a
// timed job held by what the part sits on. What only a kind of host knows is behind `PartHosts`; the housing half of
// planning here is pure, gated by the slot's own tools and skills.
import type { BlockEntity } from './blockEntities.ts';
import type { Character, CraftCharacter } from './character.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { type CraftRequirements, toolSkillStatus } from './crafting.ts';
import { instanceName } from './holders.ts';
import { housingBlueprint, slotAccepts } from './housing.ts';
import type { Location } from './inventory.ts';
import type { Item, PartJobSite, PartServiceOperation } from './items.ts';
import type { ReachSnapshot } from './reach.ts';
import type { PartBlueprintDef } from './schema.ts';

/** What a request works on; it says which kind of host it names. */
export interface PartServiceTarget {
  kind: 'piece';
  entityUid: number;
  slot: string;
}

export type PartServiceRequest =
  | { target: PartServiceTarget; operation: 'remove' }
  | { target: PartServiceTarget; operation: 'fit'; itemUid: number };

/** A site with its live host. The host stays out of the saved job, since where the job lies says which it is. */
export type PlannedPartSite = PartJobSite & { host: BlockEntity };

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
export type PartJob = Pick<PartServicePlan, 'site' | 'operation' | 'part' | 'spare'>;

export type PartServiceWork = Extract<NonNullable<Item['work']>, { kind: 'partService' }>;

/**
 * The one way the job path asks whatever holds a part job. The path owns the job itself: its spare, progress, clock,
 * cancellation and what a refusal does to it.
 */
export interface PartHosts {
  /** Whether the host can take the job now: it stands, holds no other job and is in reach. Asked before anything moves. */
  takes: (site: PlannedPartSite) => boolean;
  /** Puts the new job's work item on its host. */
  hold: (site: PlannedPartSite, work: Item) => void;
  /** The begun job with the host its work item lies on; undefined once it lies on none. */
  hosted: (work: Item, payload: PartServiceWork) => PartJob | undefined;
  /** Why the job can't run now; `work` is its own item once begun, which the host's reservation admits. */
  refusal: (
    job: PartJob,
    context: { snapshot: ReachSnapshot; character: Character; work?: Item },
  ) => string | undefined;
  /** Moves the part and ends the job in one change, or throws leaving both as they were. */
  finish: (work: Item, payload: PartServiceWork, feet: Vec3) => void;
}

export type ServiceSlot = PartBlueprintDef['slots'][number];

export const serviceSlot = (registry: Registry, furniture: string, slot: string): ServiceSlot | undefined =>
  housingBlueprint(registry, furniture)?.slots.find(({ id }) => id === slot);

export const serviceStatus = (
  slot: ServiceSlot,
  reach: ReachSnapshot,
  character: CraftCharacter,
): Pick<CraftRequirements, 'skills' | 'qualities'> => toolSkillStatus(slot.service, reach, character);

/** Every spare of a type in reach that fits the slot: highest condition, then lowest uid, so the order is stable. */
export const fittingSpares = (
  slot: ServiceSlot,
  type: string,
  reach: ReachSnapshot,
  free: (item: Item) => boolean,
): Item[] =>
  reach.entries
    .map(({ item }) => item)
    .filter((item) => item.type === type && !item.work && slotAccepts(slot, item) && free(item))
    .sort((a, b) => b.condition - a.condition || a.uid - b.uid);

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
