// Housing slots (`packages/deadvox/docs/holdout.md`, "Supplies and progression"): the parts a placed piece holds.
// Part state is lazy (`packages/deadvox/docs/decisions/0011-lazy-part-state.md`, "Decision"): an untouched slot is
// computed from the world seed, the piece's authored placement and the slot, and only a slot a simulation event
// changed is stored, as an override its owner, `BlockEntities`, writes.
import { Rng } from '../math.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { ContentSection, FurnitureDef, PartBlueprintDef } from './schema.ts';

type SlotDef = PartBlueprintDef['slots'][number];
export type PartRequirementDef = NonNullable<NonNullable<FurnitureDef['power']>['requires']>[number];

/** Why a required part stops its source: no part in the slot, a type the requirement doesn't name, or too worn. */
export type PartFailureCause = 'absent' | 'incompatible' | 'insufficient';

export interface PartFailure {
  readonly slot: string;
  readonly cause: PartFailureCause;
}

/**
 * Why one required part fails, if it does. Ruin is condition 0, so an unauthored minimum is the least condition above
 * it: one comparison covers both, and content alone chooses whether a part fails before ruin.
 */
export const partFailure = (
  requirement: PartRequirementDef,
  part: Pick<HousingPart, 'type' | 'condition'> | undefined,
): PartFailureCause | undefined => {
  if (!part) {
    return 'absent';
  }
  if (!requirement.parts.includes(part.type)) {
    return 'incompatible';
  }
  return part.condition >= (requirement.minimum ?? Number.MIN_VALUE) ? undefined : 'insufficient';
};

/**
 * The required parts a housing fails, read from its readonly view (`BlockEntities.housingView`), so asking never
 * materialises a part or changes its condition.
 */
export const requirementFailures = (
  view: readonly HousingSlotView[],
  requires: readonly PartRequirementDef[],
): PartFailure[] =>
  requires.flatMap((requirement) => {
    const cause = partFailure(requirement, view.find(({ slot }) => slot === requirement.slot)?.part);
    return cause ? [{ slot: requirement.slot, cause }] : [];
  });

/** One slot that left its baseline: the part now in it, or none once its part was removed. */
export interface HousingOverride<Node> {
  readonly slot: string;
  readonly item?: Node;
}

/** A slot's part as readers see it; only a part an event materialised has a `uid`. */
export interface HousingPart {
  readonly type: string;
  readonly condition: number;
  readonly uid?: number;
}

/** One slot as readers see it; no part means an empty slot. */
export interface HousingSlotView {
  readonly slot: string;
  readonly part?: HousingPart;
}

interface HousingIssue {
  readonly section: ContentSection;
  readonly id: string;
  readonly path: string;
  readonly message: string;
}

/** The blueprint a kind of furniture houses its parts by, if its take-apart route is a parts blueprint. */
export const housingBlueprint = (registry: Registry, furniture: string): PartBlueprintDef | undefined => {
  const id = registry.furniture.get(furniture)?.takeApart?.parts;
  return id === undefined ? undefined : registry.partBlueprints.get(id);
};

/** Grouped failure-eligible slots sharing the same `(initial, failed)` item pair. */
export interface SeededHousingPartGroup {
  readonly initial: string | undefined;
  readonly failed: string | undefined;
  readonly count: number;
}

/**
 * Compact O(N) summary of every seeded baseline part multiset a freshly placed housing can roll
 * (excluding player-fitted replacements): fixed non-failing slots plus grouped failure-eligible slots.
 */
export interface SeededHousingPartSummary {
  readonly fixed: readonly { readonly item: string; readonly count: number }[];
  readonly failureGroups: readonly SeededHousingPartGroup[];
}

export const seededHousingPartSummary = (blueprint: PartBlueprintDef): SeededHousingPartSummary => {
  const among = new Set(blueprint.failure?.among ?? []);
  const fixedCounts = new Map<string, number>();
  const failureByPair = new Map<string, { initial: string | undefined; failed: string | undefined; count: number }>();
  for (const slot of blueprint.slots) {
    if (!among.has(slot.id)) {
      if (slot.initial) {
        fixedCounts.set(slot.initial.item, (fixedCounts.get(slot.initial.item) ?? 0) + 1);
      }
      continue;
    }
    const initial = slot.initial?.item;
    const failed = slot.failed?.item;
    const key = `${initial ?? ''}\0${failed ?? ''}`;
    const group = failureByPair.get(key);
    if (group) {
      group.count += 1;
    } else {
      failureByPair.set(key, { initial, failed, count: 1 });
    }
  }
  return {
    fixed: [...fixedCounts.entries()].map(([item, count]) => ({ item, count })),
    failureGroups: [...failureByPair.values()],
  };
};

interface Assembly {
  readonly type: string;
  readonly origin: Readonly<Vec3>;
}

/** The slot a placement's seeded failure falls on, if its blueprint has one; its own stream, apart from the slots'. */
export const failedSlot = (seed: number, assembly: Assembly, blueprint: PartBlueprintDef): string | undefined => {
  const among = blueprint.failure?.among;
  if (!among) {
    return undefined;
  }
  const stream = Rng.stream(seed, `housing-failure:${assembly.type}:${assembly.origin.join(',')}`);
  return among[stream.int(0, among.length - 1)];
};

/** The part an untouched slot holds, from identity alone, so every observer in any order computes the same part. */
export const baselinePart = (
  seed: number,
  assembly: Assembly,
  blueprint: PartBlueprintDef,
  slot: SlotDef,
): HousingPart | undefined => {
  const seeded = failedSlot(seed, assembly, blueprint) === slot.id ? slot.failed : slot.initial;
  if (!seeded) {
    return undefined;
  }
  const [low, high] = seeded.condition;
  const stream = Rng.stream(seed, `housing:${assembly.type}:${assembly.origin.join(',')}:${slot.id}`);
  return Object.freeze({ type: seeded.item, condition: stream.range(low, high) });
};

/** Whether a slot takes an item: one instance of an accepted type. */
export const slotAccepts = (slot: SlotDef, item: { readonly type: string; readonly count: number }): boolean =>
  item.count === 1 && slot.accepts.includes(item.type);

/** Why saved overrides cannot belong to a kind of furniture: unknown, repeated or out-of-order slots, or unfit parts. */
export const housingOverridesIssue = (
  registry: Registry,
  furniture: string,
  overrides: readonly HousingOverride<{ readonly type: string; readonly count: number }>[],
): string | undefined => {
  const slots = housingBlueprint(registry, furniture)?.slots;
  if (!slots) {
    return `"${furniture}" has no housing slots`;
  }
  let previous = -1;
  for (const { slot, item } of overrides) {
    const index = slots.findIndex(({ id }) => id === slot);
    if (index <= previous) {
      return `housing slot "${slot}" is unknown, repeated or out of blueprint order`;
    }
    if (item && !slotAccepts(slots[index]!, item)) {
      return `housing slot "${slot}" does not accept "${item.type}"`;
    }
    previous = index;
  }
  return undefined;
};

type LocalIssue = Omit<HousingIssue, 'section' | 'id'>;

interface BlueprintIndex {
  readonly blueprint: PartBlueprintDef;
  readonly slotIds: ReadonlySet<string>;
  readonly slotById: ReadonlyMap<string, SlotDef>;
  readonly acceptsBySlot: ReadonlyMap<string, ReadonlySet<string>>;
  readonly failureIds: ReadonlySet<string>;
}

const indexBlueprint = (blueprint: PartBlueprintDef): BlueprintIndex => {
  const slotIds = new Set<string>();
  const slotById = new Map<string, SlotDef>();
  const acceptsBySlot = new Map<string, ReadonlySet<string>>();
  for (const slot of blueprint.slots) {
    slotIds.add(slot.id);
    if (!slotById.has(slot.id)) {
      slotById.set(slot.id, slot);
      acceptsBySlot.set(slot.id, new Set(slot.accepts));
    }
  }
  return {
    blueprint,
    slotIds,
    slotById,
    acceptsBySlot,
    failureIds: new Set(blueprint.failure?.among ?? []),
  };
};

const MAX_HOUSING_DETAIL_ISSUES_PER_OWNER = 16;
const MAX_DETAILED_HOUSING_ISSUES = 256;

interface HousingDiagnosticState {
  readonly issues: HousingIssue[];
  detailedCount: number;
}

const ownerDetailBudget = (state: HousingDiagnosticState): number =>
  state.detailedCount < MAX_DETAILED_HOUSING_ISSUES
    ? Math.min(MAX_HOUSING_DETAIL_ISSUES_PER_OWNER, MAX_DETAILED_HOUSING_ISSUES - state.detailedCount)
    : 0;

interface OwnerIssueSink {
  readonly section: ContentSection;
  readonly id: string;
  readonly state: HousingDiagnosticState;
  emitted: number;
  readonly budget: number;
  overflowed: boolean;
}

const createOwnerSink = (section: ContentSection, id: string, state: HousingDiagnosticState): OwnerIssueSink => ({
  section,
  id,
  state,
  emitted: 0,
  budget: ownerDetailBudget(state),
  overflowed: false,
});

const pushOwnerDetail = (sink: OwnerIssueSink, path: string, message: string): boolean => {
  if (sink.emitted >= sink.budget) {
    sink.overflowed = true;
    return false;
  }
  sink.emitted += 1;
  sink.state.detailedCount += 1;
  sink.state.issues.push({ section: sink.section, id: sink.id, path, message });
  return true;
};

/** A slot accepts only real items, and its seeded parts are ones it accepts; only a failure slot has a failed part. */
const appendSlotIssues = (
  registry: Registry,
  index: BlueprintIndex,
  entrySpec: { readonly slot: SlotDef; readonly at: string },
  sink: OwnerIssueSink,
): boolean => {
  const { slot, at } = entrySpec;
  const accepts = index.acceptsBySlot.get(slot.id) ?? new Set(slot.accepts);
  for (let entry = 0; entry < slot.accepts.length; entry += 1) {
    const type = slot.accepts[entry]!;
    if (!(registry.items.has(type) || pushOwnerDetail(sink, `${at}.accepts[${entry}]`, `no item "${type}"`))) {
      return false;
    }
  }
  for (const key of ['initial', 'failed'] as const) {
    const part = slot[key]?.item;
    if (
      part !== undefined &&
      !accepts.has(part) &&
      !pushOwnerDetail(sink, `${at}.${key}.item`, `slot "${slot.id}" does not accept its ${key} part "${part}"`)
    ) {
      return false;
    }
  }
  if (
    slot.failed &&
    !index.failureIds.has(slot.id) &&
    !pushOwnerDetail(sink, `${at}.failed`, `slot "${slot.id}" has a failed part but is not among the failure slots`)
  ) {
    return false;
  }
  return true;
};

/** A failure falls only on real slots. */
const appendFailureIssues = (blueprint: PartBlueprintDef, slotIds: ReadonlySet<string>, sink: OwnerIssueSink): void => {
  const among = blueprint.failure?.among ?? [];
  for (let index = 0; index < among.length; index += 1) {
    const slot = among[index]!;
    if (
      !(slotIds.has(slot) || pushOwnerDetail(sink, `.failure.among[${index}]`, `no slot "${slot}" in the blueprint`))
    ) {
      return;
    }
  }
};

/** Only these kinds produce (`packages/engine/src/core/power.ts`, `production`), so only they can need parts to. */
const PRODUCING_KINDS: readonly string[] = ['generator', 'solar', 'inexhaustible'];

/**
 * A seeded failure must be the one fault its placement starts with: each failure slot is held to a critical
 * requirement, its failed part fails one even at the top of its condition range, and its initial part passes them
 * all at the bottom of its range, so the failure is never masked and the other placements never start broken.
 */
const seededFailureSlotIssues = (id: string, slot: SlotDef, held: readonly PartRequirementDef[]): LocalIssue[] => {
  if (!held.some(({ critical }) => critical)) {
    return [{ path: '.power.requires', message: `failure slot "${id}" has no critical requirement` }];
  }
  const failed = slot.failed && { type: slot.failed.item, condition: slot.failed.condition[1] };
  const initial = slot.initial && { type: slot.initial.item, condition: slot.initial.condition[0] };
  return [
    ...(held.some((requirement) => requirement.critical && partFailure(requirement, failed))
      ? []
      : [{ path: '.power.requires', message: `failure slot "${id}"'s failed part can pass` }]),
    ...(held.every((requirement) => !partFailure(requirement, initial))
      ? []
      : [{ path: '.power.requires', message: `failure slot "${id}"'s initial part can start failed` }]),
  ];
};

const appendSeededFailureIssues = (
  requires: readonly PartRequirementDef[],
  blueprintIndex: BlueprintIndex,
  sink: OwnerIssueSink,
): void => {
  const requiresBySlot = new Map<string, PartRequirementDef[]>();
  for (const requirement of requires) {
    const list = requiresBySlot.get(requirement.slot);
    if (list) {
      list.push(requirement);
    } else {
      requiresBySlot.set(requirement.slot, [requirement]);
    }
  }
  for (const id of blueprintIndex.failureIds) {
    const slot = blueprintIndex.slotById.get(id);
    if (!slot) {
      continue;
    }
    for (const issue of seededFailureSlotIssues(id, slot, requiresBySlot.get(id) ?? [])) {
      if (!pushOwnerDetail(sink, issue.path, issue.message)) {
        return;
      }
    }
  }
};

const appendSingleRequirementIssues = (
  requirement: PartRequirementDef,
  index: number,
  blueprintIndex: BlueprintIndex,
  sink: OwnerIssueSink,
): boolean => {
  const at = `.power.requires[${index}]`;
  const slot = blueprintIndex.slotById.get(requirement.slot);
  if (!slot) {
    return pushOwnerDetail(sink, `${at}.slot`, `no slot "${requirement.slot}" in its parts blueprint`);
  }
  const accepts = blueprintIndex.acceptsBySlot.get(slot.id)!;
  for (let entry = 0; entry < requirement.parts.length; entry += 1) {
    const type = requirement.parts[entry]!;
    if (
      !(
        accepts.has(type) ||
        pushOwnerDetail(sink, `${at}.parts[${entry}]`, `slot "${slot.id}" does not accept "${type}"`)
      )
    ) {
      return false;
    }
  }
  const seeded = slot.initial && { type: slot.initial.item, condition: slot.initial.condition[0] };
  const cause = requirement.critical ? undefined : partFailure(requirement, seeded);
  if (cause && !pushOwnerDetail(sink, at, `a non-critical requirement's seeded part can start ${cause}`)) {
    return false;
  }
  return true;
};

/**
 * A requirement names a slot of the piece's blueprint and parts that slot accepts. Unless it is critical, its seeded
 * part must pass at the bottom of its condition range, so the authored critical failures are the only ones a world
 * can start with. The check is the predicate itself, which a higher condition cannot fail.
 */
const appendRequirementIssues = (
  registry: Registry,
  furniture: FurnitureDef,
  blueprintIndex: BlueprintIndex | undefined,
  state: HousingDiagnosticState,
): void => {
  const requires = furniture.power?.requires;
  if (!requires) {
    return;
  }
  const kind = registry.powerDevices.get(furniture.power!.device)?.kind;
  if (!blueprintIndex || (kind !== undefined && !PRODUCING_KINDS.includes(kind))) {
    state.issues.push({
      section: 'furniture',
      id: furniture.id,
      path: '.power.requires',
      message: 'only a producing source with a parts blueprint has required parts',
    });
    return;
  }
  const sink = createOwnerSink('furniture', furniture.id, state);
  for (let index = 0; index < requires.length; index += 1) {
    if (!appendSingleRequirementIssues(requires[index]!, index, blueprintIndex, sink)) {
      break;
    }
  }
  if (!sink.overflowed) {
    appendSeededFailureIssues(requires, blueprintIndex, sink);
  }
  if (sink.overflowed) {
    state.issues.push({
      section: 'furniture',
      id: furniture.id,
      path: '.power.requires',
      message: 'additional housing requirement issues omitted beyond diagnostic limit',
    });
  }
};

const appendMissingAnchorIssues = (
  args: {
    readonly furnitureId: string;
    readonly blueprintIndex: BlueprintIndex;
    readonly anchorIds: ReadonlySet<string>;
    readonly missingCount: number;
  },
  sink: OwnerIssueSink,
): void => {
  const { furnitureId, blueprintIndex, anchorIds, missingCount } = args;
  if (missingCount <= 0) {
    return;
  }
  if (sink.emitted >= sink.budget) {
    sink.state.issues.push({
      section: 'furniture',
      id: furnitureId,
      path: '.slotAnchors',
      message: `${missingCount} slots have no anchor`,
    });
    return;
  }
  let missingEmitted = 0;
  for (const id of blueprintIndex.slotIds) {
    if (anchorIds.has(id)) {
      continue;
    }
    if (!pushOwnerDetail(sink, '.slotAnchors', `slot "${id}" has no anchor`)) {
      break;
    }
    missingEmitted += 1;
  }
  const omitted = missingCount - missingEmitted;
  if (omitted > 0) {
    sink.state.issues.push({
      section: 'furniture',
      id: furnitureId,
      path: '.slotAnchors',
      message: `${omitted} more slots have no anchor`,
    });
  }
};

/** Slot anchors are all or nothing: a housing that places its slots on the model places every one of them. */
const appendAnchorIssues = (
  furniture: FurnitureDef,
  blueprintIndex: BlueprintIndex | undefined,
  state: HousingDiagnosticState,
): void => {
  const anchors = furniture.slotAnchors;
  if (!anchors) {
    return;
  }
  if (furniture.takeApart?.parts === undefined) {
    state.issues.push({
      section: 'furniture',
      id: furniture.id,
      path: '.slotAnchors',
      message: 'only a piece with a parts blueprint has slot anchors',
    });
    return;
  }
  // An unknown blueprint is already the parts route's issue.
  if (!blueprintIndex) {
    return;
  }
  const { slotIds } = blueprintIndex;
  const anchorIds = new Set<string>();
  const sink = createOwnerSink('furniture', furniture.id, state);
  let matched = 0;
  let unknownOmitted = 0;
  for (let index = 0; index < anchors.length; index += 1) {
    const { slot } = anchors[index]!;
    if (slotIds.has(slot)) {
      if (!anchorIds.has(slot)) {
        anchorIds.add(slot);
        matched += 1;
      }
      continue;
    }
    if (!pushOwnerDetail(sink, `.slotAnchors[${index}].slot`, `no slot "${slot}" in its parts blueprint`)) {
      unknownOmitted += 1;
    }
  }
  if (unknownOmitted > 0) {
    state.issues.push({
      section: 'furniture',
      id: furniture.id,
      path: '.slotAnchors',
      message: `${unknownOmitted} more slot anchors name unknown blueprint slots`,
    });
  }
  appendMissingAnchorIssues(
    { furnitureId: furniture.id, blueprintIndex, anchorIds, missingCount: slotIds.size - matched },
    sink,
  );
};

const appendBlueprintContentIssues = (
  registry: Registry,
  blueprint: PartBlueprintDef,
  indexed: BlueprintIndex,
  state: HousingDiagnosticState,
): void => {
  const sink = createOwnerSink('partBlueprints', blueprint.id, state);
  for (let index = 0; index < blueprint.slots.length; index += 1) {
    if (!appendSlotIssues(registry, indexed, { slot: blueprint.slots[index]!, at: `.slots[${index}]` }, sink)) {
      break;
    }
  }
  if (!sink.overflowed) {
    appendFailureIssues(blueprint, indexed.slotIds, sink);
  }
  if (sink.overflowed) {
    state.issues.push({
      section: 'partBlueprints',
      id: blueprint.id,
      path: '.slots',
      message: 'additional blueprint slot issues omitted beyond diagnostic limit',
    });
  }
};

const appendFurnitureHousingIssues = (
  registry: Registry,
  furniture: FurnitureDef,
  indexedBlueprints: ReadonlyMap<string, BlueprintIndex>,
  state: HousingDiagnosticState,
): void => {
  const parts = furniture.takeApart?.parts;
  const indexed = parts === undefined ? undefined : indexedBlueprints.get(parts);
  if (parts !== undefined && !indexed) {
    state.issues.push({
      section: 'furniture',
      id: furniture.id,
      path: '.takeApart.parts',
      message: `no part blueprint "${parts}"`,
    });
  }
  appendAnchorIssues(furniture, indexed, state);
  appendRequirementIssues(registry, furniture, indexed, state);
};

/**
 * Blueprint slots are sound, a parts route names a real blueprint, slot anchors cover its slots, and required parts
 * fit their slots.
 */
export const housingContentIssues = (registry: Registry): HousingIssue[] => {
  const state: HousingDiagnosticState = { issues: [], detailedCount: 0 };
  const indexedBlueprints = new Map<string, BlueprintIndex>();
  for (const blueprint of registry.partBlueprints.values()) {
    const indexed = indexBlueprint(blueprint);
    indexedBlueprints.set(blueprint.id, indexed);
    appendBlueprintContentIssues(registry, blueprint, indexed, state);
  }
  for (const furniture of registry.furniture.values()) {
    appendFurnitureHousingIssues(registry, furniture, indexedBlueprints, state);
  }
  return state.issues;
};
