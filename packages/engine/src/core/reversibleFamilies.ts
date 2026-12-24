import { compareCodeUnits } from './codeUnitOrder.ts';
import type { Registry } from './content.ts';
import { maxAttainableToolLevels, maxRecoveryOutputs } from './disassembly.ts';
import { isPerishableDef } from './food.ts';
import { housingBlueprint, type SeededHousingPartSummary, seededHousingPartSummary } from './housing.ts';
import {
  addIndexedFactoryCreatedItems,
  addIndexedFactoryFittedChildren,
  createFittedItemIndex,
  type FittedItemIndex,
  indexedDefaultFittedEntries,
  itemStackLimit,
} from './items.ts';
import { type MaterialChoice, type MaterialOperation, materialCycle } from './materialCycles.ts';
import { blockTransitions, rubbleBlockIds } from './rubble.ts';
import type { BoardingDef, ContentSection, FurnitureDef, ItemDef, PartBlueprintDef, RecipeDef } from './schema.ts';

export interface ReversibleFamilyIssue {
  readonly section: ContentSection;
  readonly id: string;
  readonly path: string;
  readonly message: string;
}

interface RecoveryRoute {
  readonly name: string;
  readonly path: string;
  readonly intact: boolean;
  /** Per-unit recovery outputs from one recovered target unit (excluding target's own batch factory children). */
  readonly perUnit: ReadonlyMap<string, bigint>;
  /** Whether taking this route destroys degraded state or mints fresh condition/charge/exposure state. */
  readonly resetsState: boolean;
}

interface ResetOpMeta {
  readonly section: ContentSection;
  readonly id: string;
  readonly path: string;
  readonly role: 'craft' | 'recovery';
  readonly routeLabel?: string;
}

interface ResetGraph {
  readonly ops: MaterialOperation[];
  readonly objective: Set<string>;
  readonly meta: Map<MaterialOperation, ResetOpMeta>;
  readonly contentOrigins: Registry['contentOrigins'];
  nextGroup: number;
  entriesUsed: number;
  limitExceeded: boolean;
  limitOrigin?: ResetOpMeta;
}

interface CraftedWorldTargets {
  readonly entities: ReadonlySet<string>;
  readonly boardings: ReadonlySet<string>;
  readonly blocks: ReadonlySet<string>;
}

const MAX_INTACT_TRAVERSAL_STEPS = 2_000_000;
const MAX_REVERSIBLE_FAMILY_ISSUES = 256;
const MAX_RESET_GRAPH_OPERATIONS = 65_536;
const MAX_AUDIT_ENTRIES = 262_144;
const MAX_DOMINANCE_ENTRIES = 65_536;
const MAX_DOMINANCE_SOLVER_OPS = 16_384;
const MAX_DOMINANCE_CACHE_ENTRIES = 4096;
const MAX_DOMINANCE_CACHE_KEY_ITEMS = 64;

type AuditOrigin = Pick<ReversibleFamilyIssue, 'section' | 'id' | 'path'>;

const appendAll = <T>(target: T[], items: readonly T[]): void => {
  for (const item of items) {
    target.push(item);
  }
};

interface IntactSccDag {
  readonly sccs: readonly (readonly string[])[];
  readonly sccOf: ReadonlyMap<string, number>;
  readonly cyclic: readonly boolean[];
  readonly multipliesInside: readonly boolean[];
  readonly reverseEdges: ReadonlyMap<number, readonly number[]>;
}

interface ResolveContext {
  readonly fittedIndex: FittedItemIndex;
  readonly conditionCarrying: ReadonlySet<string>;
  readonly conditionYielding: ReadonlySet<string>;
  readonly toolLevels: ReadonlyMap<string, number>;
  readonly rubbleIds: ReadonlySet<string>;
  readonly intactRoutes: ReadonlyMap<string, readonly ReadonlyMap<string, bigint>[]>;
  readonly intactDag: IntactSccDag;
  readonly itemRoutesCache: Map<string, readonly RecoveryRoute[]>;
  readonly itemTargetCache: Map<string, ResolvedTarget>;
  readonly worldTargetCache: Map<string, ResolvedTarget>;
  readonly housingSummaryCache: Map<string, SeededHousingPartSummary>;
  readonly dominanceCache: Map<string, 'dominates' | 'safe'>;
  intactStepsRemaining: number;
  dominanceEntriesRemaining: number;
  dominanceSolverOpsRemaining: number;
  expandedEntriesUsed: number;
  issueCount: number;
  limitExceeded: boolean;
  issuesTruncated: boolean;
  truncatedOrigin?: AuditOrigin;
  limitOrigin?: AuditOrigin;
}

const reserveAuditEntries = (context: ResolveContext, count: number, origin: AuditOrigin): boolean => {
  if (context.limitExceeded) {
    return false;
  }
  if (context.expandedEntriesUsed + count > MAX_AUDIT_ENTRIES) {
    context.limitExceeded = true;
    context.limitOrigin ??= origin;
    return false;
  }
  context.expandedEntriesUsed += count;
  return true;
};

const expandedOutputsBounded = (
  chunks: readonly (readonly { item: string; count: number }[])[],
  context: ResolveContext,
  origin: AuditOrigin,
): Map<string, bigint> | undefined => {
  let rowCount = 0;
  for (const chunk of chunks) {
    rowCount += chunk.length;
  }
  if (rowCount === 0) {
    return new Map();
  }
  if (!reserveAuditEntries(context, rowCount, origin)) {
    return undefined;
  }
  const outputs = new Map<string, bigint>();
  for (const chunk of chunks) {
    for (const row of chunk) {
      addIndexedFactoryCreatedItems(context.fittedIndex, outputs, row.item, row.count);
      const overflow = outputs.size - rowCount;
      if (overflow > 0 && context.expandedEntriesUsed + overflow > MAX_AUDIT_ENTRIES) {
        context.limitExceeded = true;
        context.limitOrigin ??= origin;
        return undefined;
      }
    }
  }
  const extraEntries = Math.max(0, outputs.size - rowCount);
  if (extraEntries > 0 && !reserveAuditEntries(context, extraEntries, origin)) {
    return undefined;
  }
  return outputs;
};

const addBigCount = (counts: Map<string, bigint>, item: string, delta: bigint): void => {
  const total = (counts.get(item) ?? 0n) + delta;
  if (total === 0n) {
    counts.delete(item);
  } else {
    counts.set(item, total);
  }
};

const addBigCounts = (target: Map<string, bigint>, source: ReadonlyMap<string, bigint>, scale = 1n): void => {
  if (scale <= 0n) {
    return;
  }
  for (const [item, count] of source) {
    addBigCount(target, item, count * scale);
  }
};

const fixedOutputs = (rows: readonly { item: string; count: number }[]): Map<string, bigint> => {
  const outputs = new Map<string, bigint>();
  for (const row of rows) {
    if (row.count > 0) {
      addBigCount(outputs, row.item, BigInt(row.count));
    }
  }
  return outputs;
};

const expandedOutputs = (
  fittedIndex: FittedItemIndex,
  rows: readonly { item: string; count: number }[],
): Map<string, bigint> => {
  const outputs = new Map<string, bigint>();
  for (const row of rows) {
    addIndexedFactoryCreatedItems(fittedIndex, outputs, row.item, row.count);
  }
  return outputs;
};

const factoryFittedOnly = (fittedIndex: FittedItemIndex, itemId: string, count: number): Map<string, bigint> => {
  const outputs = new Map<string, bigint>();
  const def = fittedIndex.registry.items.get(itemId);
  if (!def || count <= 0) {
    return outputs;
  }
  const total = BigInt(count);
  const limit = BigInt(itemStackLimit(def));
  addIndexedFactoryFittedChildren(fittedIndex, outputs, def.id, (total + limit - 1n) / limit);
  return outputs;
};

const targetBatchFactoryOutputs = (fittedIndex: FittedItemIndex, recipe: RecipeDef): Map<string, bigint> =>
  'item' in recipe.result ? factoryFittedOnly(fittedIndex, recipe.result.item, recipe.result.count) : new Map();

const isPerishableItem = (registry: Registry, item: ItemDef): boolean => {
  if (item.serving && !registry.items.has(item.serving.food)) {
    return false;
  }
  return isPerishableDef(registry, item);
};

const isPerishableItemId = (registry: Registry, id: string): boolean => {
  const def = registry.items.get(id);
  return def !== undefined && isPerishableItem(registry, def);
};

const isConditionDegradableItem = (
  fittedIndex: FittedItemIndex,
  item: ItemDef,
  conditionItems: ReadonlySet<string>,
): boolean =>
  item.wearable !== undefined ||
  item.weapon !== undefined ||
  item.firearm !== undefined ||
  item.tool !== undefined ||
  item.consumable !== undefined ||
  item.consumableSlot !== undefined ||
  item.vessel !== undefined ||
  item.container !== undefined ||
  item.light !== undefined ||
  item.igniter !== undefined ||
  item.explosive !== undefined ||
  item.trap !== undefined ||
  item.cable !== undefined ||
  item.vehicle !== undefined ||
  item.firearmAttachmentEffects !== undefined ||
  indexedDefaultFittedEntries(fittedIndex, item).length > 0 ||
  conditionItems.has(item.id);

const addBlueprintSlotItems = (slot: PartBlueprintDef['slots'][number], items: Set<string>): void => {
  for (const id of slot.accepts) {
    items.add(id);
  }
  if (slot.initial) {
    items.add(slot.initial.item);
  }
  if (slot.failed) {
    items.add(slot.failed.item);
  }
};

const addHousingConditionItems = (registry: Registry, items: Set<string>): void => {
  for (const blueprint of registry.partBlueprints.values()) {
    for (const slot of blueprint.slots) {
      addBlueprintSlotItems(slot, items);
    }
  }
  for (const furniture of registry.furniture.values()) {
    for (const requirement of furniture.power?.requires ?? []) {
      for (const id of requirement.parts) {
        items.add(id);
      }
    }
  }
};

const collectConditionItems = (registry: Registry): Set<string> => {
  const items = new Set<string>();
  for (const recipe of registry.recipes.values()) {
    if (recipe.kind === 'repair' && 'item' in recipe.result && !recipe.repair?.entity && !recipe.repair?.block) {
      items.add(recipe.result.item);
    }
  }
  addHousingConditionItems(registry, items);
  for (const blueprint of registry.vehicleBlueprints.values()) {
    for (const fitting of blueprint.fittings) {
      items.add(fitting.part);
    }
  }
  return items;
};

const bfsReach = (seeds: readonly string[], edges: ReadonlyMap<string, readonly string[]>): Set<string> => {
  const reached = new Set<string>(seeds);
  const queue = [...seeds];
  while (queue.length > 0) {
    const id = queue.pop()!;
    for (const next of edges.get(id) ?? []) {
      if (!reached.has(next)) {
        reached.add(next);
        queue.push(next);
      }
    }
  }
  return reached;
};

/**
 * In-place unpack (`Inventory.transform`) preserves `Item.condition` across types.
 * Track both items that can carry worn condition from a degradable item (`conditionCarrying`)
 * and items whose fresh creation at condition 1 can transform into one (`conditionYielding`).
 */
const computeConditionReach = (
  fittedIndex: FittedItemIndex,
  conditionItems: ReadonlySet<string>,
): { conditionCarrying: Set<string>; conditionYielding: Set<string> } => {
  const seeds: string[] = [];
  const forward = new Map<string, string[]>();
  const backward = new Map<string, string[]>();
  for (const item of fittedIndex.registry.items.values()) {
    if (isConditionDegradableItem(fittedIndex, item, conditionItems)) {
      seeds.push(item.id);
    }
    if (item.unpack?.inPlace) {
      const target = item.unpack.item;
      const fwd = forward.get(item.id) ?? [];
      fwd.push(target);
      forward.set(item.id, fwd);
      const bwd = backward.get(target) ?? [];
      bwd.push(item.id);
      backward.set(target, bwd);
    }
  }
  return {
    conditionCarrying: bfsReach(seeds, forward),
    conditionYielding: bfsReach(seeds, backward),
  };
};

const anyConditionYielding = (yields: ReadonlyMap<string, bigint>, context: ResolveContext): boolean => {
  for (const [item, count] of yields) {
    if (count > 0n && context.conditionYielding.has(item)) {
      return true;
    }
  }
  return false;
};

const anyPerishableYield = (registry: Registry, yields: ReadonlyMap<string, bigint>): boolean => {
  for (const [item, count] of yields) {
    if (count > 0n && isPerishableItemId(registry, item)) {
      return true;
    }
  }
  return false;
};

const anyYieldResetsState = (
  registry: Registry,
  yields: ReadonlyMap<string, bigint>,
  context: ResolveContext,
): boolean => anyConditionYielding(yields, context) || anyPerishableYield(registry, yields);

const isStateCarryingInput = (registry: Registry, itemId: string, context: ResolveContext): boolean =>
  context.conditionCarrying.has(itemId) || isPerishableItemId(registry, itemId);

const isReplenishableItem = (fittedIndex: FittedItemIndex, item: ItemDef): boolean =>
  item.consumable !== undefined ||
  item.igniter !== undefined ||
  item.light?.burnTimeGameHours !== undefined ||
  item.vessel?.initialContents.kind === 'filled' ||
  isPerishableItem(fittedIndex.registry, item) ||
  indexedDefaultFittedEntries(fittedIndex, item).length > 0;

const dominatesOutputs = (candidate: ReadonlyMap<string, bigint>, baseline: ReadonlyMap<string, bigint>): boolean => {
  if (candidate.size === 0 || baseline.size === 0) {
    return false;
  }
  for (const [item, count] of baseline) {
    if ((candidate.get(item) ?? 0n) < count) {
      return false;
    }
  }
  return true;
};

interface AnalyzedInputs {
  readonly guaranteedMin: ReadonlyMap<string, bigint>;
  readonly maxInput: ReadonlyMap<string, bigint>;
  readonly allSolidInputs: ReadonlySet<string>;
}

const minHomogeneousSolidCount = (group: RecipeDef['components'][number]): { item: string; count: bigint } | null => {
  if (group.length === 0) {
    return null;
  }
  const first = group[0]!;
  if (!('item' in first)) {
    return null;
  }
  let minCount = BigInt(first.count);
  for (let i = 1; i < group.length; i += 1) {
    const row = group[i]!;
    if (!('item' in row) || row.item !== first.item) {
      return null;
    }
    const count = BigInt(row.count);
    if (count < minCount) {
      minCount = count;
    }
  }
  return { item: first.item, count: minCount };
};

const analyzeRecipeInputs = (recipe: RecipeDef): AnalyzedInputs => {
  const guaranteedMin = new Map<string, bigint>();
  const maxInput = new Map<string, bigint>();
  const allSolidInputs = new Set<string>();
  for (const group of recipe.components) {
    const groupMax = new Map<string, bigint>();
    for (const row of group) {
      if (!('item' in row)) {
        continue;
      }
      allSolidInputs.add(row.item);
      const count = BigInt(row.count);
      if (count > (groupMax.get(row.item) ?? 0n)) {
        groupMax.set(row.item, count);
      }
    }
    addBigCounts(maxInput, groupMax);
    const homogeneous = minHomogeneousSolidCount(group);
    if (homogeneous) {
      addBigCount(guaranteedMin, homogeneous.item, homogeneous.count);
    }
  }
  return { guaranteedMin, maxInput, allSolidInputs };
};

const unpackRoute = (registry: Registry, item: ItemDef, context: ResolveContext): RecoveryRoute | undefined => {
  const unpack = item.unpack!;
  const payload = [{ item: unpack.item, count: unpack.count }];
  const sourcePerishable = isPerishableItem(registry, item);
  const payloadPerishable = isPerishableItemId(registry, unpack.item);
  const origin: AuditOrigin = { section: 'items', id: item.id, path: '.unpack' };
  if (unpack.inPlace) {
    if (!reserveAuditEntries(context, 1, origin)) {
      return undefined;
    }
    // In-place opening keeps the instance (condition, slots, and matching perishable exposure).
    // Admission rejects dropping perishability (`content.ts`, `checkVessels`), so only non-perishable -> perishable mints state.
    return {
      name: 'unpack',
      path: '.unpack',
      intact: true,
      perUnit: fixedOutputs(payload),
      resetsState: !sourcePerishable && payloadPerishable,
    };
  }
  // Non-in-place unpack creates fresh condition=1 instances and fresh fitted children,
  // preserving food exposure only on the top-level payload when both sides are perishable (`Unpacking.createOutput`).
  const perUnit = expandedOutputsBounded([payload], context, origin);
  if (!perUnit) {
    return undefined;
  }
  const fittedChildren = factoryFittedOnly(context.fittedIndex, unpack.item, unpack.count);
  const resetsState =
    context.conditionCarrying.has(item.id) ||
    anyConditionYielding(perUnit, context) ||
    sourcePerishable !== payloadPerishable ||
    anyPerishableYield(registry, fittedChildren);
  return { name: 'unpack', path: '.unpack', intact: true, perUnit, resetsState };
};

const itemRoutes = (registry: Registry, item: ItemDef, context: ResolveContext): RecoveryRoute[] => {
  const routes: RecoveryRoute[] = [];
  const sourceDestructiveReset = isStateCarryingInput(registry, item.id, context);
  if (item.disassembly) {
    const perUnit = expandedOutputsBounded(
      [maxRecoveryOutputs(registry, item.disassembly, context.toolLevels)],
      context,
      { section: 'items', id: item.id, path: '.disassembly.yields' },
    );
    if (!perUnit) {
      return [];
    }
    routes.push({
      name: 'disassembly',
      path: '.disassembly.yields',
      intact: true,
      perUnit,
      resetsState: sourceDestructiveReset || anyYieldResetsState(registry, perUnit, context),
    });
  }
  if (item.salvage) {
    const perUnit = expandedOutputsBounded([item.salvage], context, {
      section: 'items',
      id: item.id,
      path: '.salvage',
    });
    if (!perUnit) {
      return [];
    }
    routes.push({
      name: 'salvage',
      path: '.salvage',
      intact: false,
      perUnit,
      resetsState: sourceDestructiveReset || anyYieldResetsState(registry, perUnit, context),
    });
  }
  if (item.unpack) {
    const route = unpackRoute(registry, item, context);
    if (!route) {
      return [];
    }
    routes.push(route);
  }
  return routes;
};

const cachedItemRoutes = (registry: Registry, item: ItemDef, context: ResolveContext): readonly RecoveryRoute[] => {
  const existing = context.itemRoutesCache.get(item.id);
  if (existing) {
    return existing;
  }
  const routes = itemRoutes(registry, item, context);
  if (!context.limitExceeded) {
    context.itemRoutesCache.set(item.id, routes);
  }
  return routes;
};

const cachedHousingSummary = (blueprint: PartBlueprintDef, context: ResolveContext): SeededHousingPartSummary => {
  const existing = context.housingSummaryCache.get(blueprint.id);
  if (existing) {
    return existing;
  }
  const summary = seededHousingPartSummary(blueprint);
  context.housingSummaryCache.set(blueprint.id, summary);
  return summary;
};

const housingInitialFailureRows = (summary: SeededHousingPartSummary): { item: string; count: number }[] => {
  const rows: { item: string; count: number }[] = [];
  for (const group of summary.failureGroups) {
    if (group.initial !== undefined) {
      rows.push({ item: group.initial, count: group.count });
    }
  }
  return rows;
};

const hasAnyHousingPart = (summary: SeededHousingPartSummary | undefined): boolean =>
  summary !== undefined &&
  (summary.fixed.length > 0 ||
    summary.failureGroups.some((group) => group.initial !== undefined || group.failed !== undefined));

const windowShardYields = (furniture: FurnitureDef): readonly { item: string; count: number }[] =>
  furniture.window?.initialPane === 'intact'
    ? [{ item: furniture.window.shards.item, count: furniture.window.shards.count }]
    : [];

const appendFurnitureRoute = (
  registry: Registry,
  routes: RecoveryRoute[],
  spec: {
    readonly name: string;
    readonly path: string;
    readonly intact: boolean;
    readonly chunks: readonly (readonly { item: string; count: number }[])[];
    readonly origin: AuditOrigin;
  },
  context: ResolveContext,
): boolean => {
  const perUnit = expandedOutputsBounded(spec.chunks, context, spec.origin);
  if (!perUnit) {
    return false;
  }
  routes.push({
    name: spec.name,
    path: spec.path,
    intact: spec.intact,
    perUnit,
    resetsState: anyYieldResetsState(registry, perUnit, context),
  });
  return true;
};

interface FurnitureRouteInput {
  readonly furniture: FurnitureDef;
  readonly summary: SeededHousingPartSummary | undefined;
  readonly origin: AuditOrigin;
}

const furnitureRoutes = (
  registry: Registry,
  input: FurnitureRouteInput,
  context: ResolveContext,
): RecoveryRoute[] | undefined => {
  const { furniture, summary, origin } = input;
  const routes: RecoveryRoute[] = [];
  const fixed = summary?.fixed ?? [];
  const failureInitial = summary ? housingInitialFailureRows(summary) : [];
  const shards = windowShardYields(furniture);
  const takeApart = furniture.takeApart?.yield
    ? maxRecoveryOutputs(registry, furniture.takeApart.yield, context.toolLevels)
    : undefined;
  const debris = furniture.ruin?.debris;
  if (
    takeApart &&
    !appendFurnitureRoute(
      registry,
      routes,
      {
        name: 'takeApart',
        path: '.takeApart.yield',
        intact: true,
        chunks: [fixed, failureInitial, shards, takeApart],
        origin,
      },
      context,
    )
  ) {
    return undefined;
  }
  if (
    debris &&
    !appendFurnitureRoute(
      registry,
      routes,
      {
        name: 'ruin.debris',
        path: '.ruin.debris',
        intact: false,
        chunks: [fixed, failureInitial, shards, debris],
        origin,
      },
      context,
    )
  ) {
    return undefined;
  }
  if (
    !takeApart &&
    hasAnyHousingPart(summary) &&
    !appendFurnitureRoute(
      registry,
      routes,
      {
        name: 'takeApart.parts',
        path: '.takeApart.parts',
        intact: true,
        chunks: [fixed, failureInitial, shards],
        origin,
      },
      context,
    )
  ) {
    return undefined;
  }
  if (
    routes.length === 0 &&
    shards.length > 0 &&
    !appendFurnitureRoute(
      registry,
      routes,
      { name: 'window.shards', path: '.window.shards', intact: false, chunks: [shards], origin },
      context,
    )
  ) {
    return undefined;
  }
  return routes;
};

const housingAchievableSeeds = (
  registry: Registry,
  input: { readonly furniture: FurnitureDef; readonly summary: SeededHousingPartSummary; readonly origin: AuditOrigin },
  context: ResolveContext,
): Set<string> | undefined => {
  const { furniture, summary, origin } = input;
  const chunks: (readonly { item: string; count: number }[])[] = [summary.fixed, windowShardYields(furniture)];
  if (furniture.takeApart?.yield) {
    chunks.push(maxRecoveryOutputs(registry, furniture.takeApart.yield, context.toolLevels));
  }
  if (furniture.ruin?.debris) {
    chunks.push(furniture.ruin.debris);
  }
  const failureItems: { item: string; count: number }[] = [];
  for (const group of summary.failureGroups) {
    // An initial item appears in some achievable outcome iff another slot can take the mandatory failure.
    if (group.initial !== undefined && (group.count > 1 || summary.failureGroups.length > 1)) {
      failureItems.push({ item: group.initial, count: 1 });
    }
    if (group.failed !== undefined) {
      failureItems.push({ item: group.failed, count: 1 });
    }
  }
  chunks.push(failureItems);
  const expanded = expandedOutputsBounded(chunks, context, origin);
  if (!expanded) {
    return undefined;
  }
  const seeds = new Set<string>();
  addPositiveKeys(seeds, expanded);
  return seeds;
};

const boardingRoutes = (
  registry: Registry,
  boarding: BoardingDef,
  context: ResolveContext,
  origin: AuditOrigin,
): RecoveryRoute[] | undefined => {
  if (!boarding.takeApart) {
    return [];
  }
  const perUnit = expandedOutputsBounded(
    [maxRecoveryOutputs(registry, boarding.takeApart, context.toolLevels)],
    context,
    origin,
  );
  if (!perUnit) {
    return undefined;
  }
  return [
    {
      name: 'takeApart',
      path: '.takeApart',
      intact: true,
      perUnit,
      resetsState: anyYieldResetsState(registry, perUnit, context),
    },
  ];
};

const placedBlockIds = (recipe: RecipeDef): string[] => {
  if (!('block' in recipe.result)) {
    return [];
  }
  return recipe.facingBlocks ? [...new Set([recipe.facingBlocks.x, recipe.facingBlocks.z])] : [recipe.result.block];
};

const blockRoutes = (
  registry: Registry,
  startId: string,
  context: ResolveContext,
  origin: AuditOrigin,
): RecoveryRoute[] | undefined => {
  const routes: RecoveryRoute[] = [];
  const seen = new Set<string>();
  const queue = [startId];
  while (queue.length > 0) {
    const id = queue.pop()!;
    if (seen.has(id)) {
      continue;
    }
    seen.add(id);
    const step = blockTransitions(registry, id, context.rubbleIds);
    for (const { route, items } of step.yields) {
      const perUnit = expandedOutputsBounded([items], context, origin);
      if (!perUnit) {
        return undefined;
      }
      if (perUnit.size > 0) {
        routes.push({
          name: route,
          path: '.material',
          intact: false,
          perUnit,
          resetsState: anyYieldResetsState(registry, perUnit, context),
        });
      }
    }
    appendAll(queue, step.nextBlocks);
  }
  return routes;
};

interface ResolvedTarget {
  readonly key: string;
  readonly targetId: string;
  readonly degradable: boolean;
  readonly routes: readonly RecoveryRoute[];
  readonly housing?: SeededHousingPartSummary | undefined;
  readonly achievableSeeds?: ReadonlySet<string> | undefined;
}

const resolveEntityTarget = (
  registry: Registry,
  entityId: string,
  context: ResolveContext,
  origin: AuditOrigin,
): ResolvedTarget[] => {
  const key = `entity:${entityId}`;
  const cached = context.worldTargetCache.get(key);
  if (cached) {
    return [cached];
  }
  const furniture = registry.furniture.get(entityId);
  if (!furniture) {
    return [];
  }
  const blueprint = housingBlueprint(registry, furniture.id);
  const summary = blueprint ? cachedHousingSummary(blueprint, context) : undefined;
  const hasFailure = summary !== undefined && summary.failureGroups.length > 0;
  const routes = furnitureRoutes(registry, { furniture, summary, origin }, context);
  if (!routes) {
    return [];
  }
  const achievableSeeds = hasFailure
    ? housingAchievableSeeds(registry, { furniture, summary, origin }, context)
    : undefined;
  if (hasFailure && !achievableSeeds) {
    return [];
  }
  const resolved: ResolvedTarget = {
    key,
    targetId: furniture.id,
    degradable: true,
    routes,
    ...(hasFailure ? { housing: summary, achievableSeeds } : {}),
  };
  context.worldTargetCache.set(key, resolved);
  return [resolved];
};

const resolveBlockTargets = (
  registry: Registry,
  recipe: RecipeDef,
  context: ResolveContext,
  origin: AuditOrigin,
): ResolvedTarget[] => {
  const targets: ResolvedTarget[] = [];
  for (const id of placedBlockIds(recipe)) {
    if (context.limitExceeded) {
      return [];
    }
    const key = `block:${id}`;
    const cached = context.worldTargetCache.get(key);
    if (cached) {
      targets.push(cached);
      continue;
    }
    const block = registry.blocks[registry.blockIds.get(id) ?? -1];
    if (!block) {
      continue;
    }
    const routes = blockRoutes(registry, block.id, context, origin);
    if (!routes) {
      return [];
    }
    const resolved: ResolvedTarget = {
      key,
      targetId: block.id,
      degradable: block.solid && registry.blockMaterials.get(block.material)?.breakable === true,
      routes,
    };
    context.worldTargetCache.set(key, resolved);
    targets.push(resolved);
  }
  return targets;
};

const resolveTargets = (registry: Registry, recipe: RecipeDef, context: ResolveContext): ResolvedTarget[] => {
  const { result } = recipe;
  const origin: AuditOrigin = { section: 'recipes', id: recipe.id, path: '.result' };
  if ('item' in result) {
    const cached = context.itemTargetCache.get(result.item);
    if (cached) {
      return [cached];
    }
    const item = registry.items.get(result.item);
    if (!item) {
      return [];
    }
    const resolved: ResolvedTarget = {
      key: `item:${item.id}`,
      targetId: item.id,
      degradable: context.conditionYielding.has(item.id) || isPerishableItem(registry, item),
      routes: [],
    };
    context.itemTargetCache.set(item.id, resolved);
    return [resolved];
  }
  if ('entity' in result) {
    return resolveEntityTarget(registry, result.entity, context, origin);
  }
  if ('boarding' in result) {
    const key = `boarding:${result.boarding}`;
    const cached = context.worldTargetCache.get(key);
    if (cached) {
      return [cached];
    }
    const boarding = registry.boardings.get(result.boarding);
    if (!boarding) {
      return [];
    }
    const routes = boardingRoutes(registry, boarding, context, origin);
    if (!routes) {
      return [];
    }
    const resolved: ResolvedTarget = {
      key,
      targetId: boarding.id,
      degradable: true,
      routes,
    };
    context.worldTargetCache.set(key, resolved);
    return [resolved];
  }
  return resolveBlockTargets(registry, recipe, context, origin);
};

interface FamilyMember {
  readonly recipe: RecipeDef;
  readonly target: ResolvedTarget;
  readonly inputs: AnalyzedInputs;
}

interface NormalizedRequirementRange {
  seen: number;
  maxNum: bigint;
  maxDen: bigint;
  minNum: bigint;
  minDen: bigint;
}

const recordRequirementRange = (
  ranges: Map<string, NormalizedRequirementRange>,
  item: string,
  bounds: { readonly max: bigint; readonly min: bigint; readonly count: bigint },
): void => {
  const { max, min, count } = bounds;
  const range = ranges.get(item);
  if (!range) {
    ranges.set(item, { seen: 1, maxNum: max, maxDen: count, minNum: min, minDen: count });
    return;
  }
  range.seen += 1;
  if (max * range.maxDen > range.maxNum * count) {
    range.maxNum = max;
    range.maxDen = count;
  }
  if (min * range.minDen < range.minNum * count) {
    range.minNum = min;
    range.minDen = count;
  }
};

/**
 * Items whose per-unit input requirement varies across a target's producing recipes or alternative slots.
 * Single-recipe fixed inputs (such as a bounded fastener exchange) are excluded.
 */
const familyAlternativeItems = (family: readonly FamilyMember[]): Set<string> => {
  const ranges = new Map<string, NormalizedRequirementRange>();
  for (const { recipe, inputs } of family) {
    const count = BigInt(recipe.result.count);
    for (const item of inputs.allSolidInputs) {
      recordRequirementRange(ranges, item, {
        max: inputs.maxInput.get(item) ?? 0n,
        min: inputs.guaranteedMin.get(item) ?? 0n,
        count,
      });
    }
  }
  const items = new Set<string>();
  for (const [item, range] of ranges) {
    // Any recipe in the family that omits this input has guaranteed minimum 0 per unit.
    const trueMinNum = range.seen < family.length ? 0n : range.minNum;
    const trueMinDen = range.seen < family.length ? 1n : range.minDen;
    if (range.maxNum * trueMinDen > trueMinNum * range.maxDen) {
      items.add(item);
    }
  }
  return items;
};

interface IntactRouteBuildState {
  readonly routes: Map<string, ReadonlyMap<string, bigint>[]>;
  entriesUsed: number;
  limitOrigin?: AuditOrigin;
}

const appendItemIntactRoutes = (
  fittedIndex: FittedItemIndex,
  item: ItemDef,
  toolLevels: ReadonlyMap<string, number>,
  state: IntactRouteBuildState,
): boolean => {
  const list: ReadonlyMap<string, bigint>[] = [];
  if (item.disassembly) {
    const yields = maxRecoveryOutputs(fittedIndex.registry, item.disassembly, toolLevels);
    if (state.entriesUsed + yields.length > MAX_AUDIT_ENTRIES) {
      state.limitOrigin = { section: 'items', id: item.id, path: '.disassembly.yields' };
      return false;
    }
    const expanded = expandedOutputs(fittedIndex, yields);
    state.entriesUsed += Math.max(yields.length, expanded.size);
    if (state.entriesUsed > MAX_AUDIT_ENTRIES) {
      state.limitOrigin = { section: 'items', id: item.id, path: '.disassembly.yields' };
      return false;
    }
    list.push(expanded);
  }
  if (item.unpack) {
    const payload = [{ item: item.unpack.item, count: item.unpack.count }];
    const expanded = item.unpack.inPlace ? fixedOutputs(payload) : expandedOutputs(fittedIndex, payload);
    state.entriesUsed += Math.max(1, expanded.size);
    if (state.entriesUsed > MAX_AUDIT_ENTRIES) {
      state.limitOrigin = { section: 'items', id: item.id, path: '.unpack' };
      return false;
    }
    list.push(expanded);
  }
  if (list.length > 0) {
    state.routes.set(item.id, list);
  }
  return true;
};

const buildIntactRouteMap = (
  fittedIndex: FittedItemIndex,
  toolLevels: ReadonlyMap<string, number>,
): IntactRouteBuildState => {
  const state: IntactRouteBuildState = { routes: new Map(), entriesUsed: 0 };
  for (const item of fittedIndex.registry.items.values()) {
    if (!appendItemIntactRoutes(fittedIndex, item, toolLevels, state)) {
      break;
    }
  }
  return state;
};

const positiveRouteChildren = (
  id: string,
  routeMap: ReadonlyMap<string, readonly ReadonlyMap<string, bigint>[]>,
): string[] => {
  const children = new Set<string>();
  for (const route of routeMap.get(id) ?? []) {
    for (const [child, qty] of route) {
      if (qty > 0n) {
        children.add(child);
      }
    }
  }
  return [...children];
};

interface TarjanFrame {
  readonly id: string;
  readonly selfIndex: number;
  readonly children: readonly string[];
  next: number;
}

/** Strongly connected components in reverse topological order (sinks first), via iterative Tarjan's algorithm. */
const tarjanSccs = (
  nodes: readonly string[],
  routeMap: ReadonlyMap<string, readonly ReadonlyMap<string, bigint>[]>,
): string[][] => {
  let nextIndex = 0;
  const index = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];

  const popScc = (root: string): string[] => {
    const scc: string[] = [];
    while (stack.length > 0) {
      const member = stack.pop()!;
      onStack.delete(member);
      scc.push(member);
      if (member === root) {
        break;
      }
    }
    return scc;
  };

  const pushFrame = (callStack: TarjanFrame[], id: string): void => {
    const selfIndex = nextIndex;
    nextIndex += 1;
    index.set(id, selfIndex);
    lowlink.set(id, selfIndex);
    stack.push(id);
    onStack.add(id);
    callStack.push({ id, selfIndex, children: positiveRouteChildren(id, routeMap), next: 0 });
  };

  const advanceFrame = (callStack: TarjanFrame[], frame: TarjanFrame): boolean => {
    if (frame.next >= frame.children.length) {
      return false;
    }
    const child = frame.children[frame.next]!;
    frame.next += 1;
    if (!index.has(child)) {
      pushFrame(callStack, child);
    } else if (onStack.has(child)) {
      lowlink.set(frame.id, Math.min(lowlink.get(frame.id)!, index.get(child)!));
    }
    return true;
  };

  const visitComponent = (start: string): void => {
    const callStack: TarjanFrame[] = [];
    pushFrame(callStack, start);
    while (callStack.length > 0) {
      const frame = callStack.at(-1)!;
      if (advanceFrame(callStack, frame)) {
        continue;
      }
      callStack.pop();
      if (lowlink.get(frame.id) === frame.selfIndex) {
        sccs.push(popScc(frame.id));
      }
      const parent = callStack.at(-1);
      if (parent) {
        lowlink.set(parent.id, Math.min(lowlink.get(parent.id)!, lowlink.get(frame.id)!));
      }
    }
  };

  for (const id of nodes) {
    if (!index.has(id)) {
      visitComponent(id);
    }
  }
  return sccs;
};

const hasSelfIntactLoop = (
  id: string,
  routeMap: ReadonlyMap<string, readonly ReadonlyMap<string, bigint>[]>,
): boolean => (routeMap.get(id) ?? []).some((route) => (route.get(id) ?? 0n) > 0n);

const countInsideScc = (
  route: ReadonlyMap<string, bigint>,
  sccIndex: number,
  sccOf: ReadonlyMap<string, number>,
): bigint => {
  let total = 0n;
  for (const [child, qty] of route) {
    if (qty > 0n && sccOf.get(child) === sccIndex) {
      total += qty;
    }
  }
  return total;
};

const addReverseEdge = (reverse: Map<number, Set<number>>, fromScc: number, toScc: number): void => {
  if (fromScc === toScc) {
    return;
  }
  let parents = reverse.get(toScc);
  if (!parents) {
    parents = new Set();
    reverse.set(toScc, parents);
  }
  parents.add(fromScc);
};

const recordRouteEdges = (
  sccIndex: number,
  route: ReadonlyMap<string, bigint>,
  sccOf: ReadonlyMap<string, number>,
  reverseSets: Map<number, Set<number>>,
): boolean => {
  for (const [child, qty] of route) {
    const childScc = qty > 0n ? sccOf.get(child) : undefined;
    if (childScc !== undefined) {
      addReverseEdge(reverseSets, sccIndex, childScc);
    }
  }
  return countInsideScc(route, sccIndex, sccOf) >= 2n;
};

const indexSccRoutes = (
  sccIndex: number,
  scc: readonly string[],
  routeMap: ReadonlyMap<string, readonly ReadonlyMap<string, bigint>[]>,
  state: { readonly sccOf: ReadonlyMap<string, number>; readonly reverseSets: Map<number, Set<number>> },
): boolean => {
  let multiplies = false;
  for (const id of scc) {
    for (const route of routeMap.get(id) ?? []) {
      if (recordRouteEdges(sccIndex, route, state.sccOf, state.reverseSets)) {
        multiplies = true;
      }
    }
  }
  return multiplies;
};

/** Precomputes the intact-recovery SCC condensation DAG in O(V + E) time and O(V + E) memory without recursion. */
const buildIntactSccDag = (
  registry: Registry,
  routeMap: ReadonlyMap<string, readonly ReadonlyMap<string, bigint>[]>,
): IntactSccDag => {
  const sccs = tarjanSccs([...registry.items.keys()], routeMap);
  const sccOf = new Map<string, number>();
  for (let sccIndex = 0; sccIndex < sccs.length; sccIndex += 1) {
    for (const id of sccs[sccIndex]!) {
      sccOf.set(id, sccIndex);
    }
  }
  const cyclic = new Array<boolean>(sccs.length).fill(false);
  const multipliesInside = new Array<boolean>(sccs.length).fill(false);
  const reverseSets = new Map<number, Set<number>>();
  for (let sccIndex = 0; sccIndex < sccs.length; sccIndex += 1) {
    const scc = sccs[sccIndex]!;
    cyclic[sccIndex] = scc.length > 1 || hasSelfIntactLoop(scc[0]!, routeMap);
    multipliesInside[sccIndex] = indexSccRoutes(sccIndex, scc, routeMap, { sccOf, reverseSets });
  }
  const reverseEdges = new Map<number, readonly number[]>();
  for (const [toScc, fromSet] of reverseSets) {
    reverseEdges.set(toScc, [...fromSet]);
  }
  return { sccs, sccOf, cyclic, multipliesInside, reverseEdges };
};

const clampAmount = (value: bigint, cap: bigint): bigint => (value >= cap ? cap : value);

const addClampedScaled = (current: bigint, qty: bigint, childAmount: bigint | undefined, cap: bigint): bigint => {
  if (current >= cap || qty <= 0n || childAmount === undefined || childAmount <= 0n) {
    return current;
  }
  const remaining = cap - current;
  // Avoid multiplying huge BigInts when qty or childAmount already exceeds the remaining threshold.
  if (qty >= remaining || childAmount >= remaining) {
    return cap;
  }
  return clampAmount(current + qty * childAmount, cap);
};

const routeClampedAmount = (
  route: ReadonlyMap<string, bigint>,
  sccOf: ReadonlyMap<string, number>,
  amounts: ReadonlyMap<number, bigint>,
  cap: bigint,
): bigint => {
  let total = 0n;
  for (const [child, qty] of route) {
    if (qty <= 0n) {
      continue;
    }
    const childScc = sccOf.get(child);
    total = addClampedScaled(total, qty, childScc === undefined ? undefined : amounts.get(childScc), cap);
    if (total >= cap) {
      return cap;
    }
  }
  return total;
};

const hasPositiveOutsideChild = (
  route: ReadonlyMap<string, bigint>,
  sccIndex: number,
  sccOf: ReadonlyMap<string, number>,
  amounts: ReadonlyMap<number, bigint>,
): boolean => {
  for (const [child, qty] of route) {
    if (qty <= 0n) {
      continue;
    }
    const childScc = sccOf.get(child);
    if (childScc === undefined || childScc === sccIndex) {
      continue;
    }
    if ((amounts.get(childScc) ?? 0n) > 0n) {
      return true;
    }
  }
  return false;
};

interface ReachSearchState {
  readonly reached: Set<string>;
  readonly queue: string[];
}

const seedReachSearch = (seeds: Iterable<string>, context: ResolveContext): ReachSearchState | undefined => {
  const reached = new Set<string>();
  const queue: string[] = [];
  for (const id of seeds) {
    context.intactStepsRemaining -= 1;
    if (context.intactStepsRemaining < 0) {
      context.limitExceeded = true;
      return undefined;
    }
    if (!reached.has(id)) {
      reached.add(id);
      queue.push(id);
    }
  }
  return { reached, queue };
};

const enqueuePositiveChildren = (
  entries: Iterable<readonly [string, bigint]>,
  search: ReachSearchState,
  context: ResolveContext,
): boolean => {
  for (const [child, qty] of entries) {
    context.intactStepsRemaining -= 1;
    if (context.intactStepsRemaining < 0) {
      context.limitExceeded = true;
      return false;
    }
    if (qty > 0n && !search.reached.has(child)) {
      search.reached.add(child);
      search.queue.push(child);
    }
  }
  return true;
};

const forwardReachableIntact = (seeds: Iterable<string>, context: ResolveContext): Set<string> | undefined => {
  const search = seedReachSearch(seeds, context);
  if (!search) {
    return undefined;
  }
  while (search.queue.length > 0) {
    const id = search.queue.pop()!;
    for (const route of context.intactRoutes.get(id) ?? []) {
      if (!enqueuePositiveChildren(route, search, context)) {
        return undefined;
      }
    }
  }
  return search.reached;
};

const forwardReachableSccs = (items: ReadonlySet<string>, sccOf: ReadonlyMap<string, number>): Set<number> => {
  const sccs = new Set<number>();
  for (const id of items) {
    const sccIndex = sccOf.get(id);
    if (sccIndex !== undefined) {
      sccs.add(sccIndex);
    }
  }
  return sccs;
};

const restrictedReverseReachableSccs = (
  targetScc: number,
  allowedSccs: ReadonlySet<number>,
  context: ResolveContext,
): number[] | 'limit' => {
  const visited = new Set<number>([targetScc]);
  const queue = [targetScc];
  while (queue.length > 0) {
    const current = queue.pop()!;
    for (const parent of context.intactDag.reverseEdges.get(current) ?? []) {
      context.intactStepsRemaining -= 1;
      if (context.intactStepsRemaining < 0) {
        return 'limit';
      }
      if (allowedSccs.has(parent) && !visited.has(parent)) {
        visited.add(parent);
        queue.push(parent);
      }
    }
  }
  // Tarjan emits SCCs in reverse topological order (sinks first), so ascending index order is bottom-up.
  return [...visited].sort((a, b) => a - b);
};

interface ClampedTargetEval {
  readonly targetScc: number;
  readonly cap: bigint;
  readonly amounts: ReadonlyMap<number, bigint>;
  readonly context: ResolveContext;
}

const evalSccRouteClamped = (
  route: ReadonlyMap<string, bigint>,
  sccIndex: number,
  state: ClampedTargetEval,
): bigint => {
  const { intactDag: dag } = state.context;
  if (dag.cyclic[sccIndex] && countInsideScc(route, sccIndex, dag.sccOf) > 0n) {
    return hasPositiveOutsideChild(route, sccIndex, dag.sccOf, state.amounts) ? state.cap : 0n;
  }
  return routeClampedAmount(route, dag.sccOf, state.amounts, state.cap);
};

const evalItemRoutesClamped = (
  routes: readonly ReadonlyMap<string, bigint>[],
  sccIndex: number,
  initial: bigint,
  state: ClampedTargetEval,
): bigint | 'limit' => {
  let best = initial;
  for (const route of routes) {
    state.context.intactStepsRemaining -= Math.max(1, route.size);
    if (state.context.intactStepsRemaining < 0) {
      return 'limit';
    }
    const next = evalSccRouteClamped(route, sccIndex, state);
    if (next > best) {
      best = next;
    }
    if (best >= state.cap) {
      return state.cap;
    }
  }
  return best;
};

const evalSccTargetClamped = (sccIndex: number, state: ClampedTargetEval): bigint | 'limit' => {
  const { intactDag: dag, intactRoutes } = state.context;
  let best = sccIndex === state.targetScc ? clampAmount(1n, state.cap) : 0n;
  for (const id of dag.sccs[sccIndex]!) {
    state.context.intactStepsRemaining -= 1;
    if (state.context.intactStepsRemaining < 0) {
      return 'limit';
    }
    const next = evalItemRoutesClamped(intactRoutes.get(id) ?? [], sccIndex, best, state);
    if (next === 'limit' || next >= state.cap) {
      return next;
    }
    best = next;
  }
  return dag.cyclic[sccIndex] && dag.multipliesInside[sccIndex] && best > 0n ? state.cap : best;
};

const indexPositiveSccQuantities = (
  counts: ReadonlyMap<string, bigint>,
  context: ResolveContext,
): Map<number, bigint> | 'limit' => {
  context.intactStepsRemaining -= counts.size;
  if (context.intactStepsRemaining < 0) {
    return 'limit';
  }
  const { sccOf } = context.intactDag;
  const byScc = new Map<number, bigint>();
  for (const [id, qty] of counts) {
    if (qty <= 0n) {
      continue;
    }
    const scc = sccOf.get(id);
    if (scc !== undefined) {
      byScc.set(scc, (byScc.get(scc) ?? 0n) + qty);
    }
  }
  return byScc;
};

interface OrderedSccCapQuery {
  readonly targetScc: number;
  readonly cap: bigint;
  readonly order: readonly number[];
  readonly sourceByScc: ReadonlyMap<number, bigint>;
}

const evalOrderedSccsExceedCap = (
  query: OrderedSccCapQuery,
  context: ResolveContext,
): 'exceeds' | 'bounded' | 'limit' => {
  const amounts = new Map<number, bigint>();
  const evalState: ClampedTargetEval = { targetScc: query.targetScc, cap: query.cap, amounts, context };
  let total = 0n;
  for (const sccIndex of query.order) {
    const value = evalSccTargetClamped(sccIndex, evalState);
    if (value === 'limit') {
      return 'limit';
    }
    if (value > 0n) {
      amounts.set(sccIndex, value);
      total = addClampedScaled(total, query.sourceByScc.get(sccIndex) ?? 0n, value, query.cap);
      if (total >= query.cap) {
        return 'exceeds';
      }
    }
  }
  return 'bounded';
};

interface IntactExceedQuery {
  readonly outputs: ReadonlyMap<string, bigint>;
  readonly outputsByScc: ReadonlyMap<number, bigint>;
  readonly target: string;
  readonly guaranteed: bigint;
  readonly allowedSccs: ReadonlySet<number>;
}

/**
 * Checks whether intact recovery starting from `outputs` can yield strictly more than `guaranteed` units
 * of `target`. Saturates all intermediate counts at `cap = guaranteed + 1n` and discards temporary reach
 * state after each query so memory stays O(V_fwd) with bounded BigInt width.
 */
const intactExceedsGuaranteed = (
  query: IntactExceedQuery,
  context: ResolveContext,
): 'exceeds' | 'bounded' | 'limit' => {
  const cap = query.guaranteed + 1n;
  const targetScc = context.intactDag.sccOf.get(query.target);
  if (targetScc === undefined) {
    return (query.outputs.get(query.target) ?? 0n) >= cap ? 'exceeds' : 'bounded';
  }
  const order = restrictedReverseReachableSccs(targetScc, query.allowedSccs, context);
  if (order === 'limit') {
    return 'limit';
  }
  return evalOrderedSccsExceedCap({ targetScc, cap, order, sourceByScc: query.outputsByScc }, context);
};

/** Every item reachable from `seeds` via any chain of item recovery routes (`disassembly`, `salvage`, `unpack`). */
const collectReachableRecoveryItems = (
  registry: Registry,
  seeds: Iterable<string>,
  context: ResolveContext,
): Set<string> | undefined => {
  const search = seedReachSearch(seeds, context);
  if (!search) {
    return undefined;
  }
  while (search.queue.length > 0) {
    const id = search.queue.pop()!;
    const def = registry.items.get(id);
    if (!def) {
      continue;
    }
    for (const route of cachedItemRoutes(registry, def, context)) {
      if (!enqueuePositiveChildren(route.perUnit, search, context)) {
        return undefined;
      }
    }
  }
  return search.reached;
};

const pushBoundedIssue = (
  issues: ReversibleFamilyIssue[],
  issue: ReversibleFamilyIssue,
  context: ResolveContext,
): boolean => {
  if (context.issueCount >= MAX_REVERSIBLE_FAMILY_ISSUES) {
    context.truncatedOrigin ??= { section: issue.section, id: issue.id, path: issue.path };
    context.issuesTruncated = true;
    return false;
  }
  context.issueCount += 1;
  issues.push(issue);
  return true;
};

interface SubstitutionQuery {
  readonly batchOutputs: ReadonlyMap<string, bigint>;
  readonly familyAlts: ReadonlySet<string>;
  readonly reported: Set<string>;
}

interface SubstitutionScanState {
  readonly batchOutputs: ReadonlyMap<string, bigint>;
  readonly forwardReachable: ReadonlySet<string>;
  readonly reported: Set<string>;
  readonly issues: ReversibleFamilyIssue[];
  allowedSccs?: ReadonlySet<number>;
  outputsByScc?: ReadonlyMap<number, bigint>;
}

const substitutionIssue = (recipeId: string, targetId: string, yieldItem: string): ReversibleFamilyIssue => ({
  section: 'recipes',
  id: recipeId,
  path: '.components',
  message: `intact recovery of "${targetId}" returns "${yieldItem}" from an alternative component binding of "${recipeId}", allowing alternative substitution`,
});

const checkSubstitutionCandidate = (
  member: FamilyMember,
  yieldItem: string,
  state: SubstitutionScanState,
  context: ResolveContext,
): boolean => {
  const { recipe, target, inputs } = member;
  const guaranteed = inputs.guaranteedMin.get(yieldItem) ?? 0n;
  if (guaranteed === 0n) {
    state.reported.add(yieldItem);
    return pushBoundedIssue(state.issues, substitutionIssue(recipe.id, target.targetId, yieldItem), context);
  }
  if (!state.outputsByScc) {
    const indexed = indexPositiveSccQuantities(state.batchOutputs, context);
    if (indexed === 'limit') {
      context.limitExceeded = true;
      return false;
    }
    state.outputsByScc = indexed;
  }
  state.allowedSccs ??= forwardReachableSccs(state.forwardReachable, context.intactDag.sccOf);
  const verdict = intactExceedsGuaranteed(
    {
      outputs: state.batchOutputs,
      outputsByScc: state.outputsByScc,
      target: yieldItem,
      guaranteed,
      allowedSccs: state.allowedSccs,
    },
    context,
  );
  if (verdict === 'limit') {
    context.limitExceeded = true;
    return false;
  }
  if (verdict === 'exceeds') {
    state.reported.add(yieldItem);
    return pushBoundedIssue(state.issues, substitutionIssue(recipe.id, target.targetId, yieldItem), context);
  }
  return true;
};

const alternativeSubstitutionIssues = (
  member: FamilyMember,
  query: SubstitutionQuery,
  context: ResolveContext,
): ReversibleFamilyIssue[] => {
  const { batchOutputs, familyAlts, reported } = query;
  if (batchOutputs.size === 0 || familyAlts.size === 0 || context.limitExceeded || context.issuesTruncated) {
    return [];
  }
  const forwardReachable = forwardReachableIntact(batchOutputs.keys(), context);
  if (!forwardReachable) {
    return [];
  }
  // Iterate the smaller set so large inert families check O(|forwardReachable|) instead of O(|familyAlts|).
  const [candidates, lookup] =
    familyAlts.size <= forwardReachable.size ? [familyAlts, forwardReachable] : [forwardReachable, familyAlts];
  const state: SubstitutionScanState = { batchOutputs, forwardReachable, reported, issues: [] };
  for (const yieldItem of candidates) {
    context.intactStepsRemaining -= 1;
    if (context.intactStepsRemaining < 0) {
      context.limitExceeded = true;
      break;
    }
    if (reported.has(yieldItem) || !lookup.has(yieldItem)) {
      continue;
    }
    if (!checkSubstitutionCandidate(member, yieldItem, state, context)) {
      break;
    }
  }
  return state.issues;
};

const replenishableResetIssues = (
  registry: Registry,
  member: FamilyMember,
  reachableItems: ReadonlySet<string>,
  context: ResolveContext,
): ReversibleFamilyIssue[] => {
  const { recipe, target, inputs } = member;
  const issues: ReversibleFamilyIssue[] = [];
  const [candidates, lookup] =
    inputs.allSolidInputs.size <= reachableItems.size
      ? [inputs.allSolidInputs, reachableItems]
      : [reachableItems, inputs.allSolidInputs];
  for (const yieldItem of candidates) {
    context.intactStepsRemaining -= 1;
    if (context.intactStepsRemaining < 0) {
      context.limitExceeded = true;
      break;
    }
    if (!lookup.has(yieldItem)) {
      continue;
    }
    const def = registry.items.get(yieldItem);
    if (
      def &&
      isReplenishableItem(context.fittedIndex, def) &&
      !pushBoundedIssue(
        issues,
        {
          section: 'recipes',
          id: recipe.id,
          path: '.result',
          message: `recovering "${target.targetId}" returns replenishable item "${yieldItem}" consumed by "${recipe.id}", resetting its charge, fuel, burn time, fill, freshness or factory component`,
        },
        context,
      )
    ) {
      break;
    }
  }
  return issues;
};

const resetOpEntryCount = (op: MaterialOperation): number => {
  let count = op.balance.size;
  for (const group of op.groups ?? []) {
    count += group.length;
  }
  return count;
};

const checkResetGraphBudget = (graph: ResetGraph, additionalEntries: number, meta: ResetOpMeta): boolean => {
  if (graph.limitExceeded) {
    return false;
  }
  if (graph.ops.length >= MAX_RESET_GRAPH_OPERATIONS || graph.entriesUsed + additionalEntries > MAX_AUDIT_ENTRIES) {
    graph.limitExceeded = true;
    graph.limitOrigin = meta;
    return false;
  }
  return true;
};

const pushResetOp = (graph: ResetGraph, op: MaterialOperation, meta: ResetOpMeta): boolean => {
  const entries = resetOpEntryCount(op);
  if (!checkResetGraphBudget(graph, entries, meta)) {
    return false;
  }
  const owner = graph.contentOrigins.get(`${meta.section}:${meta.id}`)?.source;
  const ownedOp = owner === undefined ? op : { ...op, owner };
  graph.ops.push(ownedOp);
  graph.meta.set(ownedOp, meta);
  graph.entriesUsed += entries;
  return true;
};

const allocResetStock = (graph: ResetGraph): string => {
  const stock = `@reset:${graph.objective.size}`;
  graph.objective.add(stock);
  return stock;
};

const pushRecoveryResetOp = (
  graph: ResetGraph,
  args: {
    sourceStock: string;
    route: RecoveryRoute;
    section: ContentSection;
    id: string;
  },
): boolean => {
  const meta: ResetOpMeta = {
    section: args.section,
    id: args.id,
    path: args.route.path,
    role: 'recovery',
    routeLabel: args.route.name,
  };
  if (!checkResetGraphBudget(graph, args.route.perUnit.size + 2, meta)) {
    return false;
  }
  const balance = new Map<string, bigint>([[args.sourceStock, -1n]]);
  addBigCounts(balance, args.route.perUnit);
  if (args.route.resetsState) {
    addBigCount(balance, allocResetStock(graph), 1n);
  }
  if (balance.size === 0) {
    return true;
  }
  return pushResetOp(graph, { balance, section: 'items', id: args.id, path: args.route.path }, meta);
};

const appendItemResetOps = (graph: ResetGraph, registry: Registry, context: ResolveContext): void => {
  for (const item of registry.items.values()) {
    for (const route of cachedItemRoutes(registry, item, context)) {
      if (
        !pushRecoveryResetOp(graph, {
          sourceStock: item.id,
          route,
          section: 'items',
          id: item.id,
        })
      ) {
        return;
      }
    }
    if (context.limitExceeded) {
      graph.limitExceeded = true;
      graph.limitOrigin = {
        section: context.limitOrigin?.section ?? 'items',
        id: context.limitOrigin?.id ?? item.id,
        path: context.limitOrigin?.path ?? '.disassembly.yields',
        role: 'recovery',
      };
      return;
    }
  }
};

const appendSingleBlockResetOps = (
  graph: ResetGraph,
  registry: Registry,
  context: ResolveContext,
  args: { id: string; queue: string[] },
): void => {
  const { id, queue } = args;
  const step = blockTransitions(registry, id, context.rubbleIds);
  for (const { route, items } of step.yields) {
    const perUnit = expandedOutputs(context.fittedIndex, items);
    if (perUnit.size === 0) {
      continue;
    }
    if (
      !pushRecoveryResetOp(graph, {
        sourceStock: `@block:${id}`,
        route: {
          name: route,
          path: '.material',
          intact: false,
          perUnit,
          resetsState: anyYieldResetsState(registry, perUnit, context),
        },
        section: 'blocks',
        id,
      })
    ) {
      return;
    }
  }
  for (const next of step.nextBlocks) {
    if (
      !pushResetOp(
        graph,
        {
          balance: new Map<string, bigint>([
            [`@block:${id}`, -1n],
            [`@block:${next}`, 1n],
          ]),
          section: 'items',
          id,
          path: '.material',
        },
        { section: 'blocks', id, path: '.material', role: 'recovery', routeLabel: 'block.transition' },
      )
    ) {
      return;
    }
    queue.push(next);
  }
};

const appendBlockResetOps = (
  graph: ResetGraph,
  registry: Registry,
  context: ResolveContext,
  placedBlocks: ReadonlySet<string>,
): void => {
  const seenBlocks = new Set<string>();
  const queue = [...placedBlocks];
  while (queue.length > 0 && !graph.limitExceeded) {
    const id = queue.pop()!;
    if (seenBlocks.has(id)) {
      continue;
    }
    seenBlocks.add(id);
    appendSingleBlockResetOps(graph, registry, context, { id, queue });
  }
};

interface HousingResetInput {
  readonly graph: ResetGraph;
  readonly registry: Registry;
  readonly furniture: FurnitureDef;
  readonly summary: SeededHousingPartSummary;
  readonly context: ResolveContext;
}

const housingResetRoutes = (
  registry: Registry,
  furniture: FurnitureDef,
  context: ResolveContext,
): { name: string; path: string; extra: readonly { item: string; count: number }[] }[] => {
  const routes: { name: string; path: string; extra: readonly { item: string; count: number }[] }[] = [];
  if (furniture.takeApart?.yield) {
    routes.push({
      name: 'takeApart',
      path: '.takeApart.yield',
      extra: maxRecoveryOutputs(registry, furniture.takeApart.yield, context.toolLevels),
    });
  }
  if (furniture.ruin?.debris) {
    routes.push({ name: 'ruin.debris', path: '.ruin.debris', extra: furniture.ruin.debris });
  }
  return routes.length > 0 ? routes : [{ name: 'takeApart.parts', path: '.takeApart.parts', extra: [] }];
};

const appendHousingRouteResetOps = (input: HousingResetInput): boolean => {
  const { graph, registry, furniture, summary, context } = input;
  const sourceStock = `@entity:${furniture.id}`;
  const failMin = `@hfmin:${furniture.id}`;
  const failCap = `@hfcap:${furniture.id}`;
  const shards = windowShardYields(furniture);
  for (const route of housingResetRoutes(registry, furniture, context)) {
    const meta: ResetOpMeta = {
      section: 'furniture',
      id: furniture.id,
      path: route.path,
      role: 'recovery',
      routeLabel: route.name,
    };
    const estimated = 4 + summary.fixed.length + shards.length + route.extra.length + summary.failureGroups.length;
    if (!checkResetGraphBudget(graph, estimated, meta)) {
      return false;
    }
    const fixedOutputsMap = expandedOutputs(context.fittedIndex, [...summary.fixed, ...shards, ...route.extra]);
    const balance = new Map<string, bigint>([
      [sourceStock, -1n],
      [failMin, -1n],
      [failCap, 1n],
    ]);
    addBigCounts(balance, fixedOutputsMap);
    summary.failureGroups.forEach((group, index) => {
      addBigCount(balance, `@hslot:${furniture.id}:${index}`, BigInt(group.count));
    });
    if (anyYieldResetsState(registry, fixedOutputsMap, context)) {
      addBigCount(balance, allocResetStock(graph), 1n);
    }
    if (!pushResetOp(graph, { balance, section: 'items', id: furniture.id, path: route.path }, meta)) {
      return false;
    }
  }
  return true;
};

const appendHousingGroupResetOps = (input: HousingResetInput, index: number, partMeta: ResetOpMeta): boolean => {
  const { graph, registry, furniture, summary, context } = input;
  const group = summary.failureGroups[index]!;
  const slotToken = `@hslot:${furniture.id}:${index}`;
  if (group.initial !== undefined) {
    const keepOutputs = expandedOutputs(context.fittedIndex, [{ item: group.initial, count: 1 }]);
    const balance = new Map<string, bigint>([[slotToken, -1n]]);
    addBigCounts(balance, keepOutputs);
    if (anyYieldResetsState(registry, keepOutputs, context)) {
      addBigCount(balance, allocResetStock(graph), 1n);
    }
    if (!pushResetOp(graph, { balance, section: 'items', id: furniture.id, path: '.takeApart.parts' }, partMeta)) {
      return false;
    }
  }
  const failBalance = new Map<string, bigint>([
    [slotToken, -1n],
    [`@hfmin:${furniture.id}`, 1n],
    [`@hfcap:${furniture.id}`, -1n],
  ]);
  if (group.failed !== undefined) {
    const failOutputs = expandedOutputs(context.fittedIndex, [{ item: group.failed, count: 1 }]);
    addBigCounts(failBalance, failOutputs);
    if (anyYieldResetsState(registry, failOutputs, context)) {
      addBigCount(failBalance, allocResetStock(graph), 1n);
    }
  }
  return pushResetOp(
    graph,
    { balance: failBalance, section: 'items', id: furniture.id, path: '.takeApart.parts' },
    partMeta,
  );
};

const appendHousingResetOps = (input: HousingResetInput): void => {
  if (!appendHousingRouteResetOps(input)) {
    return;
  }
  const partMeta: ResetOpMeta = {
    section: 'furniture',
    id: input.furniture.id,
    path: '.takeApart.parts',
    role: 'recovery',
    routeLabel: 'takeApart.parts',
  };
  for (let index = 0; index < input.summary.failureGroups.length; index += 1) {
    if (!appendHousingGroupResetOps(input, index, partMeta)) {
      return;
    }
  }
};

const appendSingleEntityResetOps = (
  graph: ResetGraph,
  registry: Registry,
  furniture: FurnitureDef,
  context: ResolveContext,
): void => {
  const blueprint = housingBlueprint(registry, furniture.id);
  const summary = blueprint ? cachedHousingSummary(blueprint, context) : undefined;
  if (summary && summary.failureGroups.length > 0) {
    appendHousingResetOps({ graph, registry, furniture, summary, context });
    return;
  }
  const cachedRoutes = context.worldTargetCache.get(`entity:${furniture.id}`)?.routes;
  const routes =
    cachedRoutes ??
    furnitureRoutes(
      registry,
      { furniture, summary, origin: { section: 'furniture', id: furniture.id, path: '.takeApart.parts' } },
      context,
    );
  if (!routes) {
    graph.limitExceeded = true;
    graph.limitOrigin = { section: 'furniture', id: furniture.id, path: '.takeApart.parts', role: 'recovery' };
    return;
  }
  for (const route of routes) {
    if (
      !pushRecoveryResetOp(graph, {
        sourceStock: `@entity:${furniture.id}`,
        route,
        section: 'furniture',
        id: furniture.id,
      })
    ) {
      return;
    }
  }
};

const appendEntityResetOps = (
  graph: ResetGraph,
  registry: Registry,
  context: ResolveContext,
  entities: ReadonlySet<string>,
): void => {
  for (const id of entities) {
    if (graph.limitExceeded) {
      return;
    }
    const furniture = registry.furniture.get(id);
    if (furniture) {
      appendSingleEntityResetOps(graph, registry, furniture, context);
    }
  }
};

const appendBoardingResetOps = (
  graph: ResetGraph,
  registry: Registry,
  context: ResolveContext,
  boardings: ReadonlySet<string>,
): void => {
  for (const id of boardings) {
    if (graph.limitExceeded) {
      return;
    }
    const boarding = registry.boardings.get(id);
    if (!boarding) {
      continue;
    }
    const cachedRoutes = context.worldTargetCache.get(`boarding:${boarding.id}`)?.routes;
    const routes =
      cachedRoutes ??
      boardingRoutes(registry, boarding, context, { section: 'boardings', id: boarding.id, path: '.takeApart' });
    if (!routes) {
      graph.limitExceeded = true;
      graph.limitOrigin = { section: 'boardings', id: boarding.id, path: '.takeApart', role: 'recovery' };
      return;
    }
    for (const route of routes) {
      if (
        !pushRecoveryResetOp(graph, {
          sourceStock: `@boarding:${boarding.id}`,
          route,
          section: 'boardings',
          id: boarding.id,
        })
      ) {
        return;
      }
    }
  }
};

const appendWorldResetOps = (
  graph: ResetGraph,
  registry: Registry,
  context: ResolveContext,
  worldTargets: CraftedWorldTargets,
): void => {
  appendEntityResetOps(graph, registry, context, worldTargets.entities);
  if (!graph.limitExceeded) {
    appendBoardingResetOps(graph, registry, context, worldTargets.boardings);
  }
  if (!graph.limitExceeded) {
    appendBlockResetOps(graph, registry, context, worldTargets.blocks);
  }
};

const appendAlternativeCraftResetOps = (
  graph: ResetGraph,
  registry: Registry,
  args: {
    recipeId: string;
    craftBalance: Map<string, bigint>;
    multiGroups: readonly (readonly MaterialChoice[])[];
    context: ResolveContext;
  },
): void => {
  const meta: ResetOpMeta = { section: 'recipes', id: args.recipeId, path: '.result', role: 'craft' };
  for (const group of args.multiGroups) {
    const groupStock = `@resetGroup:${graph.nextGroup}`;
    graph.nextGroup += 1;
    addBigCount(args.craftBalance, groupStock, -1n);
    for (const choice of group) {
      const choiceBalance = new Map<string, bigint>([
        [choice.item, -BigInt(choice.count)],
        [groupStock, 1n],
      ]);
      if (isStateCarryingInput(registry, choice.item, args.context)) {
        addBigCount(choiceBalance, allocResetStock(graph), 1n);
      }
      if (
        !pushResetOp(graph, { balance: choiceBalance, section: 'recipes', id: args.recipeId, path: '.result' }, meta)
      ) {
        return;
      }
    }
  }
  if (args.craftBalance.size > 0) {
    pushResetOp(graph, { balance: args.craftBalance, section: 'recipes', id: args.recipeId, path: '.result' }, meta);
  }
};

const craftOutputBalance = (
  fittedIndex: FittedItemIndex,
  recipe: RecipeDef,
  target: ResolvedTarget,
): Map<string, bigint> => {
  const balance = new Map<string, bigint>();
  if ('item' in recipe.result) {
    addIndexedFactoryCreatedItems(fittedIndex, balance, recipe.result.item, recipe.result.count);
  } else if ('entity' in recipe.result) {
    addBigCount(balance, `@entity:${recipe.result.entity}`, BigInt(recipe.result.count));
  } else if ('boarding' in recipe.result) {
    addBigCount(balance, `@boarding:${recipe.result.boarding}`, BigInt(recipe.result.count));
  } else {
    addBigCount(balance, `@block:${target.targetId}`, BigInt(recipe.result.count));
  }
  return balance;
};

const appendCraftResetOps = (
  graph: ResetGraph,
  registry: Registry,
  member: FamilyMember,
  context: ResolveContext,
): void => {
  const { recipe, target } = member;
  const solidGroups: MaterialChoice[][] = recipe.components.map((group) =>
    group.filter((row): row is MaterialChoice => 'item' in row),
  );
  if (solidGroups.some((group) => group.length === 0)) {
    return;
  }
  const craftBalance = craftOutputBalance(context.fittedIndex, recipe, target);
  const multiGroups: MaterialChoice[][] = [];
  let alwaysResets = target.degradable || anyYieldResetsState(registry, craftBalance, context);
  let someAltResets = false;
  for (const group of solidGroups) {
    if (group.length === 1) {
      const only = group[0]!;
      addBigCount(craftBalance, only.item, -BigInt(only.count));
      alwaysResets ||= isStateCarryingInput(registry, only.item, context);
    } else {
      multiGroups.push(group);
      someAltResets ||= group.some((choice) => isStateCarryingInput(registry, choice.item, context));
    }
  }
  const meta: ResetOpMeta = { section: 'recipes', id: recipe.id, path: '.result', role: 'craft' };
  if (alwaysResets) {
    addBigCount(craftBalance, allocResetStock(graph), 1n);
    pushResetOp(
      graph,
      { balance: craftBalance, groups: multiGroups, section: 'recipes', id: recipe.id, path: '.result' },
      meta,
    );
    return;
  }
  if (someAltResets) {
    appendAlternativeCraftResetOps(graph, registry, {
      recipeId: recipe.id,
      craftBalance,
      multiGroups,
      context,
    });
    return;
  }
  if (craftBalance.size > 0 || multiGroups.length > 0) {
    pushResetOp(
      graph,
      { balance: craftBalance, groups: multiGroups, section: 'recipes', id: recipe.id, path: '.result' },
      meta,
    );
  }
};

const formatWearResetIssue = (graph: ResetGraph, operations: readonly MaterialOperation[]): ReversibleFamilyIssue => {
  const metas = operations.map((op) => graph.meta.get(op)!).filter((meta) => meta !== undefined);
  const craftMetas: ResetOpMeta[] = [];
  const seenCrafts = new Set<string>();
  const recoveryLabels = new Set<string>();
  for (const meta of metas) {
    if (meta.role === 'craft') {
      if (!seenCrafts.has(meta.id)) {
        seenCrafts.add(meta.id);
        craftMetas.push(meta);
      }
    } else if (meta.routeLabel && meta.routeLabel !== 'block.transition') {
      recoveryLabels.add(meta.routeLabel);
    }
  }
  const routeText = [...recoveryLabels].join(' + ');
  if (craftMetas.length === 1) {
    const craft = craftMetas[0]!;
    const label = routeText || 'direct craft';
    return {
      section: craft.section,
      id: craft.id,
      path: craft.path,
      message: `crafting "${craft.id}" and recovering via ${label} returns all solid inputs at max recovery, allowing a lossless wear or charge reset`,
    };
  }
  if (craftMetas.length > 1) {
    const first = craftMetas[0]!;
    const suffix = routeText ? ` and ${routeText}` : '';
    return {
      section: first.section,
      id: first.id,
      path: first.path,
      message: `recipes ${craftMetas.map((meta) => `"${meta.id}"`).join(' + ')}${suffix} return all solid inputs at max recovery, allowing a lossless wear or charge reset`,
    };
  }
  const first = metas[0]!;
  return {
    section: first.section,
    id: first.id,
    path: first.path,
    message: `recovering "${first.id}" via ${routeText || 'self-recovery'} returns all solid inputs while minting fresh degradable state, allowing a lossless wear or charge reset`,
  };
};

const wearResetLimitIssue = (origin: ResetOpMeta | undefined): ReversibleFamilyIssue => ({
  section: origin?.section ?? 'recipes',
  id: origin?.id ?? 'recipes',
  path: origin?.path ?? '.result',
  message: 'cannot verify reversible wear/charge safety within solver limits',
});

const globalWearResetIssues = (
  registry: Registry,
  members: readonly FamilyMember[],
  context: ResolveContext,
  worldTargets: CraftedWorldTargets,
): ReversibleFamilyIssue[] => {
  const graph: ResetGraph = {
    ops: [],
    objective: new Set(),
    meta: new Map(),
    contentOrigins: registry.contentOrigins,
    nextGroup: 0,
    entriesUsed: 0,
    limitExceeded: false,
  };
  appendItemResetOps(graph, registry, context);
  if (!graph.limitExceeded) {
    appendWorldResetOps(graph, registry, context, worldTargets);
  }
  for (const member of members) {
    if (graph.limitExceeded) {
      break;
    }
    appendCraftResetOps(graph, registry, member, context);
  }
  if (graph.limitExceeded) {
    return [wearResetLimitIssue(graph.limitOrigin ?? graph.meta.get(graph.ops[0]!))];
  }
  if (graph.objective.size === 0) {
    return [];
  }
  const result = materialCycle(graph.ops, {}, graph.objective);
  if (result.kind === 'balanced') {
    return [];
  }
  if (result.kind === 'limit') {
    const blamedOp = result.operations[0] ?? graph.ops[0];
    return [wearResetLimitIssue(blamedOp ? graph.meta.get(blamedOp) : undefined)];
  }
  return [formatWearResetIssue(graph, result.operations)];
};

const addPositiveKeys = (target: Set<string>, counts: ReadonlyMap<string, bigint>): void => {
  for (const [item, count] of counts) {
    if (count > 0n) {
      target.add(item);
    }
  }
};

const addScaledSigned = (target: Map<string, bigint>, source: ReadonlyMap<string, bigint>, scale: bigint): void => {
  for (const [item, count] of source) {
    addBigCount(target, item, count * scale);
  }
};

const evaluateHousingFailureGroup = (
  member: FamilyMember,
  args: {
    batchOutputs: Map<string, bigint>;
    familyAlts: ReadonlySet<string>;
    reported: Set<string>;
    scale: bigint;
    group: SeededHousingPartSummary['failureGroups'][number];
  },
  context: ResolveContext,
): ReversibleFamilyIssue[] => {
  const removed =
    args.group.initial === undefined
      ? undefined
      : expandedOutputs(context.fittedIndex, [{ item: args.group.initial, count: 1 }]);
  const added =
    args.group.failed === undefined
      ? undefined
      : expandedOutputs(context.fittedIndex, [{ item: args.group.failed, count: 1 }]);
  if (removed) {
    addScaledSigned(args.batchOutputs, removed, -args.scale);
  }
  if (added) {
    addScaledSigned(args.batchOutputs, added, args.scale);
  }
  const issues = alternativeSubstitutionIssues(
    member,
    { batchOutputs: args.batchOutputs, familyAlts: args.familyAlts, reported: args.reported },
    context,
  );
  if (added) {
    addScaledSigned(args.batchOutputs, added, -args.scale);
  }
  if (removed) {
    addScaledSigned(args.batchOutputs, removed, args.scale);
  }
  return issues;
};

/** Evaluates only achievable mandatory-failure outcomes (never the unachievable all-initial baseline). */
const checkHousingFailureOutcomes = (
  member: FamilyMember,
  args: {
    batchOutputs: Map<string, bigint>;
    familyAlts: ReadonlySet<string>;
    reported: Set<string>;
    scale: bigint;
    housing: SeededHousingPartSummary;
  },
  context: ResolveContext,
): ReversibleFamilyIssue[] => {
  const issues: ReversibleFamilyIssue[] = [];
  for (const group of args.housing.failureGroups) {
    if (context.limitExceeded || context.issuesTruncated) {
      break;
    }
    context.intactStepsRemaining -= 1;
    if (context.intactStepsRemaining < 0) {
      context.limitExceeded = true;
      break;
    }
    appendAll(issues, evaluateHousingFailureGroup(member, { ...args, group }, context));
  }
  return issues;
};

const checkWorldMemberIntact = (
  member: FamilyMember,
  familyAlts: ReadonlySet<string>,
  context: ResolveContext,
): { issues: ReversibleFamilyIssue[]; seeds: Set<string> } => {
  const { recipe, target } = member;
  const issues: ReversibleFamilyIssue[] = [];
  const reportedAlt = new Set<string>();
  const seeds = target.housing ? new Set<string>(target.achievableSeeds ?? []) : new Set<string>();
  const scale = BigInt(recipe.result.count);
  for (const route of target.routes) {
    if (route.intact && familyAlts.size > 0 && !(context.limitExceeded || context.issuesTruncated)) {
      const batchOutputs = new Map<string, bigint>();
      addBigCounts(batchOutputs, route.perUnit, scale);
      if (target.housing) {
        appendAll(
          issues,
          checkHousingFailureOutcomes(
            member,
            { batchOutputs, familyAlts, reported: reportedAlt, scale, housing: target.housing },
            context,
          ),
        );
      } else {
        appendAll(
          issues,
          alternativeSubstitutionIssues(member, { batchOutputs, familyAlts, reported: reportedAlt }, context),
        );
      }
    }
    if (!target.housing) {
      addPositiveKeys(seeds, route.perUnit);
    }
  }
  return { issues, seeds };
};

const checkItemMemberIntact = (
  member: FamilyMember,
  familyAlts: ReadonlySet<string>,
  context: ResolveContext,
): { issues: ReversibleFamilyIssue[]; seeds: Set<string> } => {
  const { recipe } = member;
  if (!('item' in recipe.result)) {
    return { issues: [], seeds: new Set() };
  }
  const batchFactory = targetBatchFactoryOutputs(context.fittedIndex, recipe);
  const batchOutputs = new Map<string, bigint>(batchFactory);
  addBigCount(batchOutputs, recipe.result.item, BigInt(recipe.result.count));
  const seeds = new Set([recipe.result.item]);
  addPositiveKeys(seeds, batchFactory);
  return {
    issues:
      familyAlts.size > 0
        ? alternativeSubstitutionIssues(member, { batchOutputs, familyAlts, reported: new Set() }, context)
        : [],
    seeds,
  };
};

const checkFamilyMember = (
  registry: Registry,
  member: FamilyMember,
  familyAlts: ReadonlySet<string>,
  context: ResolveContext,
): ReversibleFamilyIssue[] => {
  if (context.limitExceeded || context.issuesTruncated) {
    return [];
  }
  const { issues, seeds } =
    'item' in member.recipe.result
      ? checkItemMemberIntact(member, familyAlts, context)
      : checkWorldMemberIntact(member, familyAlts, context);
  if (context.limitExceeded || context.issuesTruncated) {
    return issues;
  }
  const reachable = collectReachableRecoveryItems(registry, seeds, context);
  if (!reachable) {
    return issues;
  }
  return [...issues, ...replenishableResetIssues(registry, member, reachable, context)];
};

const canonicalOutputsKey = (counts: ReadonlyMap<string, bigint>): string =>
  [...counts.entries()]
    .filter(([, qty]) => qty > 0n)
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([id, qty]) => `${id}=${qty}`)
    .join('\0');

const dominanceCacheKey = (
  destructive: ReadonlyMap<string, bigint>,
  intact: ReadonlyMap<string, bigint>,
): string | undefined => {
  if (destructive.size + intact.size > MAX_DOMINANCE_CACHE_KEY_ITEMS) {
    return undefined;
  }
  return `${canonicalOutputsKey(destructive)}\u0001${canonicalOutputsKey(intact)}`;
};

const cacheDominanceVerdict = (
  context: ResolveContext,
  key: string | undefined,
  verdict: 'dominates' | 'safe',
): 'dominates' | 'safe' => {
  if (key !== undefined && context.dominanceCache.size < MAX_DOMINANCE_CACHE_ENTRIES) {
    context.dominanceCache.set(key, verdict);
  }
  return verdict;
};

const enqueueReverseParents = (
  parents: readonly number[],
  state: {
    readonly visited: Set<number>;
    readonly queue: number[];
    readonly destructiveByScc: ReadonlyMap<number, bigint>;
    readonly context: ResolveContext;
    reachesDestructive: boolean;
  },
): boolean => {
  for (const parent of parents) {
    state.context.intactStepsRemaining -= 1;
    if (state.context.intactStepsRemaining < 0) {
      return false;
    }
    if (!state.visited.has(parent)) {
      state.visited.add(parent);
      if (state.destructiveByScc.has(parent)) {
        state.reachesDestructive = true;
      }
      state.queue.push(parent);
    }
  }
  return true;
};

const reverseReachableForTarget = (
  targetScc: number,
  destructiveByScc: ReadonlyMap<number, bigint>,
  context: ResolveContext,
): Set<number> | 'unreachable' | 'limit' => {
  const state = {
    visited: new Set<number>([targetScc]),
    queue: [targetScc],
    destructiveByScc,
    context,
    reachesDestructive: destructiveByScc.has(targetScc),
  };
  while (state.queue.length > 0) {
    const current = state.queue.pop()!;
    context.intactStepsRemaining -= 1;
    if (context.intactStepsRemaining < 0) {
      return 'limit';
    }
    const parents = context.intactDag.reverseEdges.get(current);
    if (parents && !enqueueReverseParents(parents, state)) {
      return 'limit';
    }
  }
  return state.reachesDestructive ? state.visited : 'unreachable';
};

type DominanceTargetScreen =
  | { readonly kind: 'reached'; readonly sccs: ReadonlySet<number> }
  | { readonly kind: 'impossible' }
  | { readonly kind: 'limit' };

interface SingleTargetScreen {
  readonly target: string;
  readonly required: bigint;
  readonly destructiveByScc: ReadonlyMap<number, bigint>;
}

const screenSingleTarget = (query: SingleTargetScreen, context: ResolveContext): DominanceTargetScreen => {
  const targetScc = context.intactDag.sccOf.get(query.target);
  if (targetScc === undefined) {
    return { kind: 'impossible' };
  }
  const reached = reverseReachableForTarget(targetScc, query.destructiveByScc, context);
  if (reached === 'unreachable') {
    return { kind: 'impossible' };
  }
  if (reached === 'limit') {
    return { kind: 'limit' };
  }
  const order = [...reached].sort((a, b) => a - b);
  const verdict = evalOrderedSccsExceedCap(
    { targetScc, cap: query.required, order, sourceByScc: query.destructiveByScc },
    context,
  );
  if (verdict === 'limit') {
    return { kind: 'limit' };
  }
  return verdict === 'exceeds' ? { kind: 'reached', sccs: reached } : { kind: 'impossible' };
};

const addAllSccs = (target: Set<number>, source: ReadonlySet<number>): void => {
  for (const scc of source) {
    target.add(scc);
  }
};

type DominanceScreen =
  | { readonly kind: 'safe' }
  | { readonly kind: 'dominates' }
  | { readonly kind: 'limit' }
  | { readonly kind: 'solve'; readonly relevant: ReadonlySet<number> };

/**
 * Indexes `destructive` by SCC once, then evaluates each unsatisfied requirement in `intact` over its own
 * reverse-reachable SCC subgraph (charging every indexed item, target, and traversed SCC/edge against the
 * shared traversal budget). Any target that cannot reach its required count even with all of `destructive`
 * dedicated to it proves dominance impossible; a single-target requirement that succeeds proves dominance
 * without invoking simplex.
 */
const screenDominanceTargets = (
  destructive: ReadonlyMap<string, bigint>,
  intact: ReadonlyMap<string, bigint>,
  context: ResolveContext,
): DominanceScreen => {
  const destructiveByScc = indexPositiveSccQuantities(destructive, context);
  if (destructiveByScc === 'limit') {
    return { kind: 'limit' };
  }
  const relevant = new Set<number>();
  let positiveTargets = 0;
  for (const [target, required] of intact) {
    context.intactStepsRemaining -= 1;
    if (context.intactStepsRemaining < 0) {
      return { kind: 'limit' };
    }
    if (required <= 0n) {
      continue;
    }
    positiveTargets += 1;
    if ((destructive.get(target) ?? 0n) >= required) {
      continue;
    }
    const screened = screenSingleTarget({ target, required, destructiveByScc }, context);
    if (screened.kind === 'impossible') {
      return { kind: 'safe' };
    }
    if (screened.kind === 'limit') {
      return { kind: 'limit' };
    }
    addAllSccs(relevant, screened.sccs);
  }
  return positiveTargets <= 1 ? { kind: 'dominates' } : { kind: 'solve', relevant };
};

interface DominanceOpBuildState {
  readonly ops: MaterialOperation[];
  readonly visited: Set<string>;
  readonly queue: string[];
  readonly relevantSccs: ReadonlySet<number>;
  readonly intact: ReadonlyMap<string, bigint>;
  readonly context: ResolveContext;
}

const appendIntactRouteOp = (id: string, route: ReadonlyMap<string, bigint>, state: DominanceOpBuildState): boolean => {
  const { sccOf } = state.context.intactDag;
  state.context.intactStepsRemaining -= Math.max(1, route.size);
  if (state.context.intactStepsRemaining < 0) {
    return false;
  }
  const balance = new Map<string, bigint>([[id, -1n]]);
  let hasRelevantOutput = false;
  for (const [child, qty] of route) {
    if (qty <= 0n) {
      continue;
    }
    const childScc = sccOf.get(child);
    const inRelevant = childScc !== undefined && state.relevantSccs.has(childScc);
    if (!(inRelevant || state.intact.has(child))) {
      continue;
    }
    hasRelevantOutput = true;
    addBigCount(balance, child, qty);
    if (inRelevant && !state.visited.has(child)) {
      state.visited.add(child);
      state.queue.push(child);
    }
  }
  if (!hasRelevantOutput || balance.size === 0) {
    return true;
  }
  state.context.dominanceEntriesRemaining -= balance.size;
  if (state.ops.length >= MAX_RESET_GRAPH_OPERATIONS || state.context.dominanceEntriesRemaining < 0) {
    return false;
  }
  state.ops.push({ balance, section: 'items', id, path: '.unpack' });
  return true;
};

const collectReachableIntactOps = (
  seeds: Iterable<string>,
  relevantSccs: ReadonlySet<number>,
  intact: ReadonlyMap<string, bigint>,
  context: ResolveContext,
): MaterialOperation[] | undefined => {
  const { sccOf } = context.intactDag;
  const visited = new Set<string>();
  const queue: string[] = [];
  for (const id of seeds) {
    const scc = sccOf.get(id);
    if (scc !== undefined && relevantSccs.has(scc) && !visited.has(id)) {
      visited.add(id);
      queue.push(id);
    }
  }
  const state: DominanceOpBuildState = { ops: [], visited, queue, relevantSccs, intact, context };
  while (state.queue.length > 0) {
    const id = state.queue.pop()!;
    for (const route of context.intactRoutes.get(id) ?? []) {
      if (!appendIntactRouteOp(id, route, state)) {
        return undefined;
      }
    }
  }
  return state.ops;
};

const markDominanceLimit = (context: ResolveContext, origin: AuditOrigin): 'limit' => {
  context.limitExceeded = true;
  context.limitOrigin ??= origin;
  return 'limit';
};

interface MultiTargetDominanceQuery {
  readonly destructive: ReadonlyMap<string, bigint>;
  readonly intact: ReadonlyMap<string, bigint>;
  readonly relevant: ReadonlySet<number>;
  readonly origin: AuditOrigin;
}

const solveMultiTargetDominance = (
  query: MultiTargetDominanceQuery,
  context: ResolveContext,
): 'dominates' | 'safe' | 'limit' => {
  const intactOps = collectReachableIntactOps(query.destructive.keys(), query.relevant, query.intact, context);
  if (!intactOps) {
    return markDominanceLimit(context, query.origin);
  }
  if (intactOps.length === 0) {
    return 'safe';
  }
  const opCount = intactOps.length + 1;
  if (context.dominanceSolverOpsRemaining < opCount) {
    return markDominanceLimit(context, query.origin);
  }
  context.dominanceSolverOpsRemaining -= opCount;
  const balance = new Map<string, bigint>([['@dom', 1n]]);
  addBigCounts(balance, query.destructive);
  for (const [item, count] of query.intact) {
    addBigCount(balance, item, -count);
  }
  const result = materialCycle(
    [{ balance, section: 'items', id: '@dom', path: '.salvage' }, ...intactOps],
    { maxOperations: opCount },
    new Set(['@dom']),
  );
  if (result.kind === 'limit') {
    return markDominanceLimit(context, query.origin);
  }
  return result.kind === 'gain' ? 'dominates' : 'safe';
};

/**
 * Checks whether `destructive` can match or exceed `intact` over repeatable batches, directly or through
 * subsequent intact recovery, using the exact cone solver so mutually exclusive recovery routes on the
 * same unit are never merged. Shares traversal, entry, and solver budgets across the audit.
 */
const destructiveDominatesIntact = (
  destructive: ReadonlyMap<string, bigint>,
  intact: ReadonlyMap<string, bigint>,
  context: ResolveContext,
  origin: AuditOrigin,
): 'dominates' | 'safe' | 'limit' => {
  if (context.limitExceeded) {
    return 'limit';
  }
  if (destructive.size === 0) {
    return 'safe';
  }
  if (intact.size === 0 || dominatesOutputs(destructive, intact)) {
    return 'dominates';
  }
  const cacheKey = dominanceCacheKey(destructive, intact);
  const cached = cacheKey === undefined ? undefined : context.dominanceCache.get(cacheKey);
  if (cached !== undefined) {
    return cached;
  }
  const screened = screenDominanceTargets(destructive, intact, context);
  if (screened.kind === 'safe' || screened.kind === 'dominates') {
    return cacheDominanceVerdict(context, cacheKey, screened.kind);
  }
  if (screened.kind === 'limit') {
    return markDominanceLimit(context, origin);
  }
  const verdict = solveMultiTargetDominance({ destructive, intact, relevant: screened.relevant, origin }, context);
  return verdict === 'limit' ? verdict : cacheDominanceVerdict(context, cacheKey, verdict);
};

const exclusiveRouteIssue = (
  verdict: 'dominates' | 'safe' | 'limit',
  meta: { section: ContentSection; id: string; path: string; dominatesMessage: string; limitMessage: string },
): ReversibleFamilyIssue | undefined => {
  if (verdict === 'safe') {
    return undefined;
  }
  return {
    section: meta.section,
    id: meta.id,
    path: meta.path,
    message: verdict === 'dominates' ? meta.dominatesMessage : meta.limitMessage,
  };
};

const checkItemDisassemblyDominance = (
  registry: Registry,
  item: ItemDef,
  destructive: ReadonlyMap<string, bigint>,
  state: { readonly context: ResolveContext; readonly issues: ReversibleFamilyIssue[] },
): boolean => {
  if (!item.disassembly) {
    return true;
  }
  const intact = expandedOutputsBounded(
    [maxRecoveryOutputs(registry, item.disassembly, state.context.toolLevels)],
    state.context,
    { section: 'items', id: item.id, path: '.disassembly.yields' },
  );
  if (!intact) {
    return false;
  }
  const issue = exclusiveRouteIssue(
    destructiveDominatesIntact(destructive, intact, state.context, {
      section: 'items',
      id: item.id,
      path: '.salvage',
    }),
    {
      section: 'items',
      id: item.id,
      path: '.salvage',
      dominatesMessage: `destructive salvage of "${item.id}" matches or exceeds max intact disassembly`,
      limitMessage: `cannot verify salvage dominance for "${item.id}" within solver limits`,
    },
  );
  if (issue && !pushBoundedIssue(state.issues, issue, state.context)) {
    return false;
  }
  return !state.context.limitExceeded;
};

const checkItemUnpackDominance = (
  registry: Registry,
  item: ItemDef,
  destructive: ReadonlyMap<string, bigint>,
  state: { readonly context: ResolveContext; readonly issues: ReversibleFamilyIssue[] },
): void => {
  if (!item.unpack) {
    return;
  }
  const intactRoute = unpackRoute(registry, item, state.context);
  if (!intactRoute) {
    return;
  }
  const issue = exclusiveRouteIssue(
    destructiveDominatesIntact(destructive, intactRoute.perUnit, state.context, {
      section: 'items',
      id: item.id,
      path: '.salvage',
    }),
    {
      section: 'items',
      id: item.id,
      path: '.salvage',
      dominatesMessage: `destructive salvage of "${item.id}" matches or exceeds intact unpack`,
      limitMessage: `cannot verify salvage dominance for "${item.id}" within solver limits`,
    },
  );
  if (issue) {
    pushBoundedIssue(state.issues, issue, state.context);
  }
};

const checkItemExclusiveRoutes = (
  registry: Registry,
  item: ItemDef,
  context: ResolveContext,
  issues: ReversibleFamilyIssue[],
): void => {
  if (!(item.salvage && (item.disassembly || item.unpack)) || context.limitExceeded || context.issuesTruncated) {
    return;
  }
  const destructive = expandedOutputsBounded([item.salvage], context, {
    section: 'items',
    id: item.id,
    path: '.salvage',
  });
  if (!destructive) {
    return;
  }
  const state = { context, issues };
  if (checkItemDisassemblyDominance(registry, item, destructive, state)) {
    checkItemUnpackDominance(registry, item, destructive, state);
  }
};

const checkFurnitureExclusiveRoute = (
  registry: Registry,
  furniture: FurnitureDef,
  context: ResolveContext,
): ReversibleFamilyIssue | undefined => {
  if (!(furniture.takeApart?.yield && furniture.ruin?.debris)) {
    return undefined;
  }
  const ruinOrigin: AuditOrigin = { section: 'furniture', id: furniture.id, path: '.ruin.debris' };
  const intact = expandedOutputsBounded(
    [maxRecoveryOutputs(registry, furniture.takeApart.yield, context.toolLevels)],
    context,
    { section: 'furniture', id: furniture.id, path: '.takeApart.yield' },
  );
  const destructive = intact ? expandedOutputsBounded([furniture.ruin.debris], context, ruinOrigin) : undefined;
  if (!(intact && destructive)) {
    return undefined;
  }
  return exclusiveRouteIssue(destructiveDominatesIntact(destructive, intact, context, ruinOrigin), {
    section: 'furniture',
    id: furniture.id,
    path: '.ruin.debris',
    dominatesMessage: `ruin debris of "${furniture.id}" matches or exceeds max intact take-apart yield`,
    limitMessage: `cannot verify ruin-debris dominance for "${furniture.id}" within solver limits`,
  });
};

const checkExclusiveRoutes = (registry: Registry, context: ResolveContext): ReversibleFamilyIssue[] => {
  const issues: ReversibleFamilyIssue[] = [];
  for (const item of registry.items.values()) {
    if (context.limitExceeded || context.issuesTruncated) {
      return issues;
    }
    checkItemExclusiveRoutes(registry, item, context, issues);
  }
  for (const furniture of registry.furniture.values()) {
    if (context.limitExceeded || context.issuesTruncated) {
      return issues;
    }
    const issue = checkFurnitureExclusiveRoute(registry, furniture, context);
    if (issue && !pushBoundedIssue(issues, issue, context)) {
      return issues;
    }
  }
  return issues;
};

const recipeComponentRowCount = (recipe: RecipeDef): number => {
  let count = 0;
  for (const group of recipe.components) {
    count += group.length;
  }
  return count;
};

interface FamilyCollection {
  readonly families: Map<string, FamilyMember[]>;
  readonly allMembers: FamilyMember[];
  readonly entities: Set<string>;
  readonly boardings: Set<string>;
  readonly blocks: Set<string>;
}

const recordRecipeTargets = (
  registry: Registry,
  recipe: RecipeDef,
  context: ResolveContext,
  collected: FamilyCollection,
): void => {
  const inputs = analyzeRecipeInputs(recipe);
  for (const target of resolveTargets(registry, recipe, context)) {
    if ('entity' in recipe.result) {
      collected.entities.add(target.targetId);
    } else if ('boarding' in recipe.result) {
      collected.boardings.add(target.targetId);
    } else if ('block' in recipe.result) {
      collected.blocks.add(target.targetId);
    }
    const member: FamilyMember = { recipe, target, inputs };
    collected.allMembers.push(member);
    const members = collected.families.get(target.key) ?? [];
    members.push(member);
    collected.families.set(target.key, members);
  }
};

const collectFamilyMembers = (
  registry: Registry,
  context: ResolveContext,
): {
  families: Map<string, FamilyMember[]>;
  allMembers: FamilyMember[];
  worldTargets: CraftedWorldTargets;
} => {
  const collected: FamilyCollection = {
    families: new Map(),
    allMembers: [],
    entities: new Set(),
    boardings: new Set(),
    blocks: new Set(),
  };
  for (const recipe of registry.recipes.values()) {
    if (context.limitExceeded) {
      break;
    }
    if (recipe.kind === 'repair') {
      continue;
    }
    if (
      !reserveAuditEntries(context, recipeComponentRowCount(recipe), {
        section: 'recipes',
        id: recipe.id,
        path: '.components',
      })
    ) {
      break;
    }
    recordRecipeTargets(registry, recipe, context, collected);
  }
  return {
    families: collected.families,
    allMembers: collected.allMembers,
    worldTargets: { entities: collected.entities, boardings: collected.boardings, blocks: collected.blocks },
  };
};

const auditLimitSummaryIssue = (
  context: ResolveContext,
  allMembers: readonly FamilyMember[],
): ReversibleFamilyIssue | undefined => {
  const fallbackOrigin =
    allMembers.length > 0
      ? { section: 'recipes' as const, id: allMembers[0]!.recipe.id, path: '.components' }
      : undefined;
  if (context.issuesTruncated) {
    const origin = context.truncatedOrigin ?? fallbackOrigin;
    return origin
      ? {
          ...origin,
          message: `additional reversible family issues omitted beyond audit limit (${MAX_REVERSIBLE_FAMILY_ISSUES})`,
        }
      : undefined;
  }
  if (context.limitExceeded) {
    const origin = context.limitOrigin ?? fallbackOrigin;
    return origin
      ? { ...origin, message: 'cannot verify remaining reversible family checks within traversal limits' }
      : undefined;
  }
  return undefined;
};

const checkFamilySubstitutionAndReplenish = (
  registry: Registry,
  families: ReadonlyMap<string, readonly FamilyMember[]>,
  context: ResolveContext,
  issues: ReversibleFamilyIssue[],
): void => {
  for (const family of families.values()) {
    if (context.limitExceeded || context.issuesTruncated) {
      return;
    }
    const familyAlts = familyAlternativeItems(family);
    for (const member of family) {
      if (context.limitExceeded || context.issuesTruncated) {
        return;
      }
      appendAll(issues, checkFamilyMember(registry, member, familyAlts, context));
      if (context.limitExceeded && !context.limitOrigin) {
        context.limitOrigin = { section: 'recipes', id: member.recipe.id, path: '.components' };
      }
    }
  }
};

/**
 * Compiled-registry authoring audit for reversible crafting and recovery families.
 * Runs in `authoringIssues` (`validate`), never in `buildRegistry`.
 */
export const reversibleFamilyIssues = (registry: Registry): ReversibleFamilyIssue[] => {
  const fittedIndex = createFittedItemIndex(registry);
  const conditionItems = collectConditionItems(registry);
  const { conditionCarrying, conditionYielding } = computeConditionReach(fittedIndex, conditionItems);
  const toolLevels = maxAttainableToolLevels(registry);
  const intactBuild = buildIntactRouteMap(fittedIndex, toolLevels);
  if (intactBuild.limitOrigin) {
    return [
      {
        ...intactBuild.limitOrigin,
        message: 'cannot verify remaining reversible family checks within traversal limits',
      },
    ];
  }
  const context: ResolveContext = {
    fittedIndex,
    conditionCarrying,
    conditionYielding,
    toolLevels,
    rubbleIds: rubbleBlockIds(registry),
    intactRoutes: intactBuild.routes,
    intactDag: buildIntactSccDag(registry, intactBuild.routes),
    itemRoutesCache: new Map(),
    itemTargetCache: new Map(),
    worldTargetCache: new Map(),
    housingSummaryCache: new Map(),
    dominanceCache: new Map(),
    intactStepsRemaining: MAX_INTACT_TRAVERSAL_STEPS,
    dominanceEntriesRemaining: MAX_DOMINANCE_ENTRIES,
    dominanceSolverOpsRemaining: MAX_DOMINANCE_SOLVER_OPS,
    expandedEntriesUsed: intactBuild.entriesUsed,
    issueCount: 0,
    limitExceeded: false,
    issuesTruncated: false,
  };
  const issues: ReversibleFamilyIssue[] = [...checkExclusiveRoutes(registry, context)];
  const { families, allMembers, worldTargets } = collectFamilyMembers(registry, context);
  if (!context.limitExceeded) {
    appendAll(issues, globalWearResetIssues(registry, allMembers, context, worldTargets));
  }
  checkFamilySubstitutionAndReplenish(registry, families, context, issues);
  const summary = auditLimitSummaryIssue(context, allMembers);
  if (summary) {
    issues.push(summary);
  }
  return issues;
};
