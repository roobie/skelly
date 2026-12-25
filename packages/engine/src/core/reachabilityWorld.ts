// Runtime-faithful world-source extraction for static reachability:
// handles authored layouts, composed sites, assembled cities, builtin StressCity / forest,
// loot-context admission, actor outfits, replenishing vs finite bounds, and Holdout's guaranteed-only floor.

import { type AftermathOdds, aftermathWeight, innerAftermathOdds } from './aftermathOdds.ts';
import { claimed } from './capabilities.ts';
import { benchmarkCityGrid } from './cityPlan.ts';
import { CONSUMABLE_SLOT } from './consumable.ts';
import type { Registry } from './content.ts';
import { spawnHolder } from './holders.ts';
import type { LiquidAmount } from './liquids.ts';
import {
  corpseLootPoint,
  type LootContext,
  lootDepthOf,
  lootTypeIssue,
  placedTypeIssue,
  withLootDepth,
} from './loot.ts';
import { magazineSpec } from './magazine.ts';
import {
  isEssentialShelterPiece,
  type StaticReachabilityIndex,
  spentCaseId,
  summarizeTemplate,
  summarizeTemplateDirect,
  type TemplateGroundLootSummary,
  type TemplatePieceSummary,
  type TemplateSummary,
  touchStaticIndexSections,
  vehicleFittingPlan,
  withIndexRegistry,
} from './reachabilityIndex.ts';
import type { PowerWorldSummary, StaticPowerNode } from './reachabilityPower.ts';
import type { RegistryReadMemo } from './registryReads.ts';
import { scenarioSources } from './scenarioComposition.ts';
import type { ComposedSiteDef } from './schema/scenarios.ts';
import type { StartDef } from './schema/starts.ts';
import type { CityScenarioDef, FixedLootItemDef, FixedLootOverrideDef, ScenarioDef, SiteLayoutDef } from './schema.ts';
import { ordinarySpawnWeights } from './settlementSpawns.ts';
import { sitePalette } from './sitePalette.ts';
import { type CompiledTemplate, compileMapPiece, compileTemplate, kitSlotChoices } from './templates.ts';

const MAX_FINITE_CAP = 1_000_000;
const CORPSE_CONTEXT = corpseLootPoint('', 0, [0, 0, 0]).context;

export interface ParkedVehicleSource {
  readonly blueprint: string;
  readonly removed?: readonly string[] | undefined;
  readonly liquids?: Readonly<Record<string, LiquidAmount>> | undefined;
  readonly count: number;
}

export interface WorldSources {
  readonly found: Set<string>;
  readonly placed: Set<string>;
  readonly rolled: Set<string>;
  readonly replenishingItems: Set<string>;
  readonly finiteItemCaps: Map<string, number>;
  readonly filledLiquids: Set<string>;
  readonly maxConsumableFill: Map<string, number>;
  readonly startCaseItems: Set<string>;
  readonly startCartridges: Set<string>;
  readonly placedFurniture: Set<string>;
  readonly placedFurnitureCounts: Map<string, number>;
  readonly workstations: Set<string>;
  readonly workstationQualities: Map<string, number>;
  readonly workstationBonuses: Map<string, number>;
  readonly placedBoardings: Set<string>;
  readonly placedDoorLocks: Set<string>;
  readonly placedBlocks: Set<string>;
  readonly powerWorld: PowerWorldSummary;
  readonly vehicles: ParkedVehicleSource[];
  readonly actorTypes: Set<string>;
  readonly hasActors: boolean;
  readonly hasHostileActors: boolean;
  readonly hasSolidWorld: boolean;
  readonly hasFires: boolean;
}

export interface WorldExtractionScope {
  readonly sites?: ReadonlySet<string> | undefined;
  readonly starts?: readonly StartDef[] | undefined;
  readonly items?: ReadonlySet<string> | undefined;
  readonly compiled?: Map<string, CompiledTemplate | undefined> | undefined;
  readonly reuse?: RegistryReadMemo | undefined;
}

interface LootTableWalkResult {
  readonly items: Map<string, number>;
  readonly holders: Set<string>;
  readonly cartridges: Set<string>;
}

interface LeafSummaryResolver {
  readonly compiled?: Map<string, CompiledTemplate | undefined> | undefined;
  readonly reuse?: RegistryReadMemo | undefined;
  readonly localSummaries: Map<string, TemplateSummary | undefined>;
}

interface ExtractionEnv {
  readonly leafResolver: LeafSummaryResolver;
  readonly memo: Map<string, LootTableWalkResult>;
  readonly actorOutfits: Map<string, Set<string>>;
  readonly replenishingActors: Set<string>;
  readonly switchOverrides: ReadonlyMap<string, boolean>;
  readonly placementCounter: { value: number };
  readonly starts?: readonly StartDef[] | undefined;
}

const nextCounterValue = (counter: { value: number }): number => {
  const current = counter.value;
  counter.value = current + 1;
  return current;
};

const addFiniteCap = (caps: Map<string, number>, item: string, delta: number): void => {
  if (delta <= 0) {
    return;
  }
  const current = caps.get(item) ?? 0;
  if (current === Number.POSITIVE_INFINITY) {
    return;
  }
  const next =
    delta === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : Math.min(MAX_FINITE_CAP, current + delta);
  caps.set(item, next);
};

const noteConsumableFill = (registry: Registry, fills: Map<string, number>, itemId: string, share = 1): void => {
  const consumable = registry.items.get(itemId)?.consumable;
  if (!consumable) {
    return;
  }
  const value = Math.max(0, Math.min(1, share)) * consumable.capacity;
  const previous = fills.get(itemId);
  if (previous === undefined || value > previous) {
    fills.set(itemId, value);
  }
};

const compileLeafDirect = (registry: Registry, id: string): CompiledTemplate | undefined => {
  const template = registry.templates.get(id);
  if (template) {
    return compileTemplate(registry, template);
  }
  const piece = registry.mapPieces.get(id);
  return piece ? compileMapPiece(registry, piece) : undefined;
};

const resolveLeafSummary = (
  index: StaticReachabilityIndex,
  id: string,
  resolver: LeafSummaryResolver,
): TemplateSummary | undefined => {
  if (resolver.localSummaries.has(id)) {
    return resolver.localSummaries.get(id);
  }
  let summary: TemplateSummary | undefined;
  if (resolver.reuse) {
    summary = resolver.reuse.run(index.registry, `reachability:leafSummary:${id}`, (reading) => {
      const leaf = compileLeafDirect(reading, id);
      return leaf ? summarizeTemplateDirect(reading, leaf) : undefined;
    });
  } else {
    let leaf: CompiledTemplate | undefined;
    if (resolver.compiled?.has(id)) {
      leaf = resolver.compiled.get(id);
    } else {
      leaf = compileLeafDirect(index.registry, id);
      resolver.compiled?.set(id, leaf);
    }
    summary = leaf ? summarizeTemplate(index, leaf) : undefined;
  }
  resolver.localSummaries.set(id, summary);
  return summary;
};

interface LeafTemplateVisit {
  readonly summary: TemplateSummary;
  readonly inheritedDepth?: CompiledTemplate['pieces'][number]['lootDepth'];
}

const collectAssemblyChildren = (
  registry: Registry,
  id: string,
  inheritedDepth: CompiledTemplate['pieces'][number]['lootDepth'],
  activeOdds: AftermathOdds | undefined,
): {
  readonly childIds: string[];
  readonly nextDepth: CompiledTemplate['pieces'][number]['lootDepth'];
  readonly nextOdds: AftermathOdds | undefined;
} => {
  const assembly = registry.mapAssemblies.get(id);
  if (!assembly) {
    return { childIds: [], nextDepth: inheritedDepth, nextOdds: activeOdds };
  }
  const nextDepth = assembly.lootContext.lowerTiers === true ? lootDepthOf(assembly.lootContext) : inheritedDepth;
  const nextOdds = innerAftermathOdds(activeOdds, assembly.aftermathOdds);
  const childIds: string[] = [];
  for (const slot of assembly.slots) {
    for (const choice of kitSlotChoices(registry, slot)) {
      if (aftermathWeight(registry, choice, nextOdds) > 0) {
        childIds.push(choice.ref.id);
      }
    }
  }
  for (const join of assembly.joins) {
    childIds.push(join.seam.piece);
  }
  return { childIds, nextDepth, nextOdds };
};

/**
 * Walks a template, piece, or assembly tree and collects every positive-weight compiled leaf along with
 * any `lowerTiers: true` loot depth handed down by enclosing assemblies (mirroring `compileAssembly`).
 */
const expandSourceLeaves = (
  index: StaticReachabilityIndex,
  rootId: string,
  resolver: LeafSummaryResolver,
  odds?: AftermathOdds,
): readonly LeafTemplateVisit[] => {
  const { registry } = index;
  const leaves: LeafTemplateVisit[] = [];
  const visited = new Set<string>();

  const visit = (
    id: string,
    inheritedDepth: CompiledTemplate['pieces'][number]['lootDepth'],
    activeOdds: AftermathOdds | undefined,
  ): void => {
    const key = `${id}\0${inheritedDepth?.tier ?? ''}\0${inheritedDepth?.lowerTiers ? 1 : 0}`;
    if (visited.has(key)) {
      return;
    }
    visited.add(key);
    const summary = resolveLeafSummary(index, id, resolver);
    if (summary) {
      leaves.push({ summary, inheritedDepth });
      return;
    }
    const { childIds, nextDepth, nextOdds } = collectAssemblyChildren(registry, id, inheritedDepth, activeOdds);
    for (const childId of childIds) {
      visit(childId, nextDepth, nextOdds);
    }
  };

  visit(rootId, undefined, odds);
  return leaves;
};

const rootLootContextOf = (registry: Registry, id: string): LootContext | undefined =>
  registry.templates.get(id)?.lootContext ??
  registry.mapAssemblies.get(id)?.lootContext ??
  registry.mapPieces.get(id)?.lootContext;

const contextKey = (ctx: LootContext): string =>
  `${ctx.usage.join(',')}|${ctx.tier}|${ctx.lowerTiers === true ? 1 : 0}|${ctx.abundance ?? ''}`;

const createWorldAccumulator = (): WorldSources => ({
  found: new Set(),
  placed: new Set(),
  rolled: new Set(),
  replenishingItems: new Set(),
  finiteItemCaps: new Map(),
  filledLiquids: new Set(),
  maxConsumableFill: new Map(),
  startCaseItems: new Set(),
  startCartridges: new Set(),
  placedFurniture: new Set(),
  placedFurnitureCounts: new Map(),
  workstations: new Set(),
  workstationQualities: new Map(),
  workstationBonuses: new Map(),
  placedBoardings: new Set(),
  placedDoorLocks: new Set(),
  placedBlocks: new Set(),
  powerWorld: { nodes: [], wiredGrids: new Set() },
  vehicles: [],
  actorTypes: new Set(),
  hasActors: false,
  hasHostileActors: false,
  hasSolidWorld: false,
  hasFires: false,
});

const recordChannelItem = (
  world: WorldSources,
  itemId: string,
  cap: number,
  options: { readonly channel: 'placed' | 'rolled'; readonly replenishing?: boolean | undefined },
): void => {
  const target = options.channel === 'placed' ? world.placed : world.rolled;
  target.add(itemId);
  addFiniteCap(world.finiteItemCaps, itemId, options.replenishing ? Number.POSITIVE_INFINITY : cap);
  if (options.replenishing) {
    world.replenishingItems.add(itemId);
  }
};

const addDefaultFitted = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly itemId: string;
  readonly count: number;
  readonly skipSlots?: ReadonlySet<string> | undefined;
  readonly chargeShare?: number | undefined;
  readonly replenishing?: boolean | undefined;
  readonly channel: 'placed' | 'rolled';
}): void => {
  const { index, world, itemId, count, skipSlots, chargeShare, replenishing, channel } = params;
  const { registry } = index;
  const def = registry.items.get(itemId);
  if (!def) {
    return;
  }
  for (const fitted of index.defaultFittedByItem.get(itemId) ?? []) {
    if (skipSlots?.has(fitted.slot)) {
      continue;
    }
    recordChannelItem(world, fitted.item, count, { channel, replenishing });
    noteConsumableFill(registry, world.maxConsumableFill, fitted.item, chargeShare ?? 1);
  }
  const comesWith = def.consumableSlot?.comesWith;
  if (comesWith !== undefined && !skipSlots?.has(CONSUMABLE_SLOT)) {
    recordChannelItem(world, comesWith, count, { channel, replenishing });
    noteConsumableFill(registry, world.maxConsumableFill, comesWith, chargeShare ?? 1);
  }
};

const recordLootMagazineCartridges = (
  registry: Registry,
  itemId: string,
  table: NonNullable<ReturnType<Registry['loot']['get']>>,
  options: { readonly magSpread: readonly [number, number] | undefined; readonly cartridges: Set<string> },
): void => {
  const spec = magazineSpec(registry, itemId);
  if (!(spec && options.magSpread) || Math.round(options.magSpread[1] * spec.capacity) <= 0) {
    return;
  }
  for (const odd of table.cartridgeOdds ?? []) {
    if (odd.weight > 0 && registry.items.get(odd.item)?.ammo?.calibre === spec.calibre) {
      options.cartridges.add(odd.item);
    }
  }
};

const recordLootEntry = (params: {
  readonly registry: Registry;
  readonly entry: NonNullable<ReturnType<Registry['loot']['get']>>['entries'][number];
  readonly table: NonNullable<ReturnType<Registry['loot']['get']>>;
  readonly context: LootContext;
  readonly rollsMultiplier: number;
  readonly magSpread: readonly [number, number] | undefined;
  readonly result: LootTableWalkResult;
}): void => {
  const { registry, entry, table, context, rollsMultiplier, magSpread, result } = params;
  if (entry.item === undefined || (entry.count?.[1] ?? 1) <= 0) {
    return;
  }
  if (lootTypeIssue(registry, entry.item, context) !== undefined) {
    return;
  }
  const holder = spawnHolder(registry, entry.item, entry.loose);
  const itemDef = registry.items.get(entry.item);
  const unitCount = holder !== undefined && itemDef?.packaging ? itemDef.packaging.count : 1;
  const entryMax = Math.min(MAX_FINITE_CAP, rollsMultiplier * (entry.count?.[1] ?? 1) * unitCount);
  result.items.set(entry.item, Math.min(MAX_FINITE_CAP, (result.items.get(entry.item) ?? 0) + entryMax));
  if (holder !== undefined) {
    result.holders.add(holder);
  }
  recordLootMagazineCartridges(registry, entry.item, table, { magSpread, cartridges: result.cartridges });
};

const walkLootTable = (params: {
  readonly index: StaticReachabilityIndex;
  readonly tableId: string;
  readonly context: LootContext;
  readonly required: boolean;
  readonly memo: Map<string, LootTableWalkResult>;
}): LootTableWalkResult => {
  const { index, tableId, context, required, memo } = params;
  const key = `${tableId}\0${contextKey(context)}\0${required ? 1 : 0}`;
  const cached = memo.get(key);
  if (cached) {
    return cached;
  }
  const result: LootTableWalkResult = { items: new Map(), holders: new Set(), cartridges: new Set() };
  const { registry } = index;
  if (!required && context.abundance === 0) {
    memo.set(key, result);
    return result;
  }
  const magSpread = claimed(registry.lootPolicy, 'magazines')?.magazineLoad;
  const visit = (id: string, multiplier: number, stack: Set<string>): void => {
    if (stack.has(id)) {
      return;
    }
    const table = registry.loot.get(id);
    if (!table || table.rolls[1] <= 0) {
      return;
    }
    stack.add(id);
    const rollsMultiplier = Math.min(MAX_FINITE_CAP, multiplier * table.rolls[1]);
    for (const entry of table.entries) {
      if (entry.weight <= 0) {
        continue;
      }
      if (entry.table === undefined) {
        recordLootEntry({ registry, entry, table, context, rollsMultiplier, magSpread, result });
      } else {
        visit(entry.table, rollsMultiplier, stack);
      }
    }
    stack.delete(id);
  };
  visit(tableId, 1, new Set());
  memo.set(key, result);
  return result;
};

const addTableStock = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly tableId: string;
  readonly context: LootContext;
  readonly required?: boolean | undefined;
  readonly count?: number | undefined;
  readonly replenishing?: boolean | undefined;
  readonly memo: Map<string, LootTableWalkResult>;
}): void => {
  const { index, world, tableId, context, required, count, replenishing, memo } = params;
  const { registry } = index;
  const walked = walkLootTable({ index, tableId, context, required: required === true, memo });
  const multiplier = replenishing ? Number.POSITIVE_INFINITY : (count ?? 1);
  for (const [itemId, perRollMax] of walked.items) {
    const cap =
      multiplier === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : Math.min(MAX_FINITE_CAP, perRollMax * multiplier);
    recordChannelItem(world, itemId, cap, { channel: 'rolled', replenishing });
    noteConsumableFill(registry, world.maxConsumableFill, itemId, 1);
    const liquid = index.initialLiquidByVessel.get(itemId);
    if (liquid !== undefined) {
      world.filledLiquids.add(liquid);
    }
    addDefaultFitted({ index, world, itemId, count: cap, channel: 'rolled', replenishing });
  }
  for (const holder of walked.holders) {
    recordChannelItem(world, holder, multiplier, { channel: 'rolled', replenishing });
  }
  for (const cartridge of walked.cartridges) {
    world.startCartridges.add(cartridge);
    recordChannelItem(world, cartridge, multiplier, { channel: 'rolled', replenishing });
  }
};

const resolveHolderUnitCount = (
  def: NonNullable<ReturnType<Registry['items']['get']>>,
  holder: string | undefined,
  fill: number | undefined,
): number => {
  if (holder === undefined || !def.packaging) {
    return 1;
  }
  if (fill === undefined) {
    return def.packaging.count;
  }
  return Math.max(1, Math.round(fill * def.packaging.count));
};

const addFixedLiquids = (index: StaticReachabilityIndex, world: WorldSources, row: FixedLootItemDef): void => {
  if (row.liquidContents === undefined) {
    const initialLiquid = index.initialLiquidByVessel.get(row.item);
    if (initialLiquid !== undefined) {
      world.filledLiquids.add(initialLiquid);
    }
  } else if (row.liquidContents.kind === 'filled') {
    world.filledLiquids.add(row.liquidContents.liquid);
  }
  for (const crafted of row.craftedLiquids ?? []) {
    world.filledLiquids.add(crafted.liquid);
  }
};

const resolveFixedMagazineType = (registry: Registry, row: FixedLootItemDef): string | undefined => {
  if (magazineSpec(registry, row.item) !== undefined) {
    return row.item;
  }
  const fittedMag = row.fitted?.magazine;
  if (fittedMag !== undefined && magazineSpec(registry, fittedMag) !== undefined) {
    return fittedMag;
  }
  return undefined;
};

const addFixedMagazineRounds = (params: {
  readonly registry: Registry;
  readonly world: WorldSources;
  readonly row: FixedLootItemDef;
  readonly replenishing?: boolean | undefined;
}): void => {
  const { registry, world, row, replenishing } = params;
  const magType = resolveFixedMagazineType(registry, row);
  if (magType === undefined) {
    return;
  }
  const spec = magazineSpec(registry, magType)!;
  const spread = claimed(registry.lootPolicy, 'magazines')?.magazineLoad;
  const load = row.load ?? (spread === undefined ? 0 : Math.round(spread[1] * spec.capacity));
  if (load <= 0) {
    return;
  }
  const roundCap = replenishing ? Number.POSITIVE_INFINITY : Math.min(MAX_FINITE_CAP, load * (row.count ?? 1));
  const recordRound = (roundId: string) => {
    world.startCartridges.add(roundId);
    recordChannelItem(world, roundId, roundCap, { channel: 'placed', replenishing });
  };
  if (row.cartridge !== undefined) {
    recordRound(row.cartridge);
    return;
  }
  for (const odd of row.cartridgeOdds ?? []) {
    if (odd.weight > 0 && registry.items.get(odd.item)?.ammo?.calibre === spec.calibre) {
      recordRound(odd.item);
    }
  }
};

const addFixedItemStock = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly row: FixedLootItemDef;
  readonly context: LootContext;
  readonly fixture?: boolean | undefined;
  readonly replenishing?: boolean | undefined;
  readonly multiplier?: number | undefined;
}): void => {
  const { index, world, row, context, fixture, replenishing, multiplier } = params;
  const { registry } = index;
  const def = registry.items.get(row.item);
  if (!def) {
    return;
  }
  if (!fixture && placedTypeIssue(registry, row.item, context, row.fitted) !== undefined) {
    return;
  }
  const holder = spawnHolder(registry, row.item, row.loose);
  const perHolder = resolveHolderUnitCount(def, holder, row.fill);
  const cap = replenishing
    ? Number.POSITIVE_INFINITY
    : Math.min(MAX_FINITE_CAP, (row.count ?? 1) * perHolder * (multiplier ?? 1));

  recordChannelItem(world, row.item, cap, { channel: 'placed', replenishing });
  noteConsumableFill(registry, world.maxConsumableFill, row.item, row.charge ?? 1);
  if (holder !== undefined) {
    recordChannelItem(world, holder, row.count ?? 1, { channel: 'placed', replenishing });
  }
  addFixedLiquids(index, world, row);

  const skipSlots = new Set(Object.keys(row.fitted ?? {}));
  for (const childId of Object.values(row.fitted ?? {})) {
    recordChannelItem(world, childId, cap, { channel: 'placed', replenishing });
    noteConsumableFill(registry, world.maxConsumableFill, childId, row.charge ?? 1);
  }
  addDefaultFitted({
    index,
    world,
    itemId: row.item,
    count: cap,
    skipSlots,
    chargeShare: row.charge,
    channel: 'placed',
    replenishing,
  });
  addFixedMagazineRounds({ registry, world, row, replenishing });
};

const addWorkstationPresence = (
  world: WorldSources,
  workstation: NonNullable<NonNullable<ReturnType<Registry['furniture']['get']>>['workstation']>,
): void => {
  world.workstations.add(workstation.id);
  for (const [quality, level] of Object.entries(workstation.qualities)) {
    world.workstationQualities.set(quality, Math.max(world.workstationQualities.get(quality) ?? 0, level));
  }
  world.workstationBonuses.set(
    workstation.id,
    Math.max(world.workstationBonuses.get(workstation.id) ?? 0, workstation.workFactorBonus),
  );
};

const addFurniturePresence = (
  registry: Registry,
  world: WorldSources,
  furnitureId: string,
  options: {
    readonly grid: string | undefined;
    readonly wired: boolean;
    readonly nodeId: string;
    readonly storedShare?: number | undefined;
    readonly enabledOverride?: boolean | undefined;
    readonly lockId?: string | undefined;
    readonly boardingType?: string | undefined;
  },
): void => {
  const def = registry.furniture.get(furnitureId);
  if (!def) {
    return;
  }
  world.placedFurniture.add(furnitureId);
  world.placedFurnitureCounts.set(furnitureId, (world.placedFurnitureCounts.get(furnitureId) ?? 0) + 1);
  if (options.lockId !== undefined) {
    world.placedDoorLocks.add(options.lockId);
  }
  if (options.boardingType !== undefined) {
    world.placedBoardings.add(options.boardingType);
  }
  if (def.workstation && !def.power) {
    addWorkstationPresence(world, def.workstation);
  }
  if (def.power) {
    const device = registry.powerDevices.get(def.power.device);
    const cableOnly = device?.kind === 'switch' && device.cableOnly === true;
    const effectiveGrid = options.wired && !cableOnly ? options.grid : undefined;
    (world.powerWorld.nodes as StaticPowerNode[]).push({
      id: options.nodeId,
      furniture: furnitureId,
      grid: effectiveGrid,
      storedShare: options.storedShare ?? 0,
      ...(options.enabledOverride === undefined ? {} : { enabledOverride: options.enabledOverride }),
    });
  }
};

const addVehiclePresence = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  vehicle: {
    readonly blueprint: string;
    readonly removed?: readonly string[] | undefined;
    readonly liquids?: Readonly<Record<string, LiquidAmount>> | undefined;
  },
  count = 1,
): void => {
  world.vehicles.push({
    blueprint: vehicle.blueprint,
    ...(vehicle.removed ? { removed: vehicle.removed } : {}),
    ...(vehicle.liquids ? { liquids: vehicle.liquids } : {}),
    count,
  });
  const { registry } = index;
  const plan = vehicleFittingPlan(registry, vehicle.blueprint, vehicle.removed);
  for (const fitting of plan) {
    const override = vehicle.liquids?.[fitting.id];
    const liquid = override ? override.liquid : index.initialLiquidByVessel.get(fitting.part);
    if (liquid !== undefined) {
      world.filledLiquids.add(liquid);
    }
    for (const stowed of fitting.stowed) {
      recordChannelItem(world, stowed.item, count, { channel: 'placed' });
      noteConsumableFill(registry, world.maxConsumableFill, stowed.item, 1);
      addDefaultFitted({ index, world, itemId: stowed.item, count, channel: 'placed' });
      const stowedLiquid = index.initialLiquidByVessel.get(stowed.item);
      if (stowedLiquid !== undefined && (stowed.fillRange === undefined || stowed.fillRange[1] > 0)) {
        world.filledLiquids.add(stowedLiquid);
      }
    }
  }
};

const addSingleOutfitStock = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly actor: NonNullable<ReturnType<Registry['actors']['get']>>;
  readonly outfit: NonNullable<ReturnType<Registry['actorOutfits']['get']>>;
  readonly bagMultiplier: number;
  readonly replenishing: boolean;
  readonly memo: Map<string, LootTableWalkResult>;
}): void => {
  const { index, world, actor, outfit, bagMultiplier, replenishing, memo } = params;
  for (const [slot, recipe] of Object.entries(outfit.worn ?? {})) {
    if (actor.outfitBag || actor.wearSlots.includes(slot)) {
      addFixedItemStock({
        index,
        world,
        row: recipe,
        context: CORPSE_CONTEXT,
        replenishing,
        multiplier: bagMultiplier,
      });
    }
  }
  const { carried } = outfit;
  if (carried?.kind === 'table') {
    addTableStock({
      index,
      world,
      tableId: carried.table,
      context: CORPSE_CONTEXT,
      required: true,
      count: bagMultiplier,
      replenishing,
      memo,
    });
  } else if (carried?.kind === 'fixed') {
    for (const row of carried.items) {
      addFixedItemStock({ index, world, row, context: CORPSE_CONTEXT, replenishing, multiplier: bagMultiplier });
    }
    if (carried.table !== undefined) {
      addTableStock({
        index,
        world,
        tableId: carried.table,
        context: CORPSE_CONTEXT,
        required: true,
        count: bagMultiplier,
        replenishing,
        memo,
      });
    }
  }
};

const addActorOutfit = (params: {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly actorId: string;
  readonly mixId: string;
  readonly replenishing: boolean;
  readonly memo: Map<string, LootTableWalkResult>;
}): void => {
  const { index, world, actorId, mixId, replenishing, memo } = params;
  const { registry } = index;
  const actor = registry.actors.get(actorId);
  const mix = registry.outfitMixes.get(mixId);
  if (!(actor && mix)) {
    return;
  }
  const bagMultiplier = actor.outfitBag ? actor.outfitBag.max : 1;
  for (const entry of mix.entries) {
    if (entry.weight <= 0) {
      continue;
    }
    const outfit = registry.actorOutfits.get(entry.outfit);
    if (outfit) {
      addSingleOutfitStock({ index, world, actor, outfit, bagMultiplier, replenishing, memo });
    }
  }
};

interface BuildingVisitContext {
  readonly index: StaticReachabilityIndex;
  readonly world: WorldSources;
  readonly rootId: string;
  readonly buildingLootContext: LootContext;
  readonly fixedLoot?: readonly FixedLootOverrideDef[] | undefined;
  readonly grid: string;
  readonly wired: boolean;
  readonly fixture: boolean;
  readonly includeSpawns: boolean;
  readonly aftermathOdds?: AftermathOdds | undefined;
  readonly buildingOutfitMix?: string | undefined;
  readonly leafResolver: LeafSummaryResolver;
  readonly memo: Map<string, LootTableWalkResult>;
  readonly actorOutfits: Map<string, Set<string>>;
  readonly switchOverrides: ReadonlyMap<string, boolean>;
  readonly placementKey: string;
}

const visitTemplatePiece = (
  ctx: BuildingVisitContext,
  piece: TemplatePieceSummary,
  inheritedDepth: CompiledTemplate['pieces'][number]['lootDepth'],
  options: { readonly overridesByPos: ReadonlyMap<string, FixedLootOverrideDef>; readonly serial: { value: number } },
): void => {
  const { index, world, buildingLootContext, grid, wired, fixture } = ctx;
  const { registry } = index;
  const override = options.overridesByPos.get(piece.pos.join(','));
  const baseContext = withLootDepth(buildingLootContext, piece.lootDepth ?? inheritedDepth, override?.lootTier);
  const usage = override?.lootUsage ?? piece.lootUsage;
  const pointContext: LootContext = usage === undefined ? baseContext : { ...baseContext, usage: [...usage] };
  const switchOverride = ctx.switchOverrides.get(`${piece.furniture}@${piece.pos.join(',')}`);

  addFurniturePresence(registry, world, piece.furniture, {
    grid,
    wired,
    nodeId: `${ctx.placementKey}:${piece.furniture}:${nextCounterValue(options.serial)}`,
    storedShare: piece.stored,
    enabledOverride: switchOverride,
    lockId: piece.lockId,
    boardingType: piece.boardingType,
  });

  const fixedItems = [...(piece.items ?? []), ...(override?.items ?? [])];
  for (const row of fixedItems) {
    addFixedItemStock({ index, world, row, context: pointContext, fixture });
  }
  const def = registry.furniture.get(piece.furniture);
  if (piece.loot !== undefined && def?.container) {
    addTableStock({
      index,
      world,
      tableId: piece.loot,
      context: pointContext,
      required: fixedItems.some((item) => item.placement !== 'surface'),
      memo: ctx.memo,
    });
  }
};

const visitGroundLootPoint = (
  ctx: BuildingVisitContext,
  point: TemplateGroundLootSummary,
  inheritedDepth: CompiledTemplate['pieces'][number]['lootDepth'],
): void => {
  const { index, world, buildingLootContext, fixture } = ctx;
  const baseContext = withLootDepth(buildingLootContext, point.lootDepth ?? inheritedDepth);
  const pointContext: LootContext =
    point.lootUsage === undefined ? baseContext : { ...baseContext, usage: [...point.lootUsage] };
  if (point.supply.kind === 'table') {
    addTableStock({ index, world, tableId: point.supply.table, context: pointContext, memo: ctx.memo });
  } else if (point.supply.kind === 'fixed') {
    for (const row of point.supply.items) {
      addFixedItemStock({ index, world, row, context: pointContext, fixture });
    }
    if (point.supply.table !== undefined) {
      addTableStock({
        index,
        world,
        tableId: point.supply.table,
        context: pointContext,
        required: true,
        memo: ctx.memo,
      });
    }
  }
};

const recordTemplateSpawns = (ctx: BuildingVisitContext, spawns: TemplateSummary['spawns']): void => {
  if (!ctx.includeSpawns) {
    return;
  }
  for (const spawn of spawns) {
    ctx.world.actorTypes.add(spawn.actor);
    const mix = spawn.outfitMix ?? ctx.buildingOutfitMix;
    if (mix === undefined) {
      continue;
    }
    let mixes = ctx.actorOutfits.get(spawn.actor);
    if (!mixes) {
      mixes = new Set();
      ctx.actorOutfits.set(spawn.actor, mixes);
    }
    mixes.add(mix);
  }
};

const visitBuildingPlacement = (ctx: BuildingVisitContext): void => {
  const { index, world, rootId, fixedLoot, grid, wired } = ctx;
  if (wired) {
    (world.powerWorld.wiredGrids as Set<string>).add(grid);
  }
  const overridesByPos = new Map<string, FixedLootOverrideDef>();
  for (const override of fixedLoot ?? []) {
    overridesByPos.set(override.at.join(','), override);
  }
  const leaves = expandSourceLeaves(index, rootId, ctx.leafResolver, ctx.aftermathOdds);
  const serial = { value: 0 };
  for (const { summary, inheritedDepth } of leaves) {
    if (summary.hasSolid) {
      (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
    }
    for (const block of summary.blocks) {
      world.placedBlocks.add(block);
    }
    for (const piece of summary.pieces) {
      visitTemplatePiece(ctx, piece, inheritedDepth, { overridesByPos, serial });
    }
    for (const point of summary.groundLoot) {
      visitGroundLootPoint(ctx, point, inheritedDepth);
    }
    recordTemplateSpawns(ctx, summary.spawns);
  }
};

const addPaletteBlockIds = (registry: Registry, world: WorldSources, ids: readonly number[]): void => {
  for (const id of ids) {
    const def = registry.blocks[id];
    if (!def) {
      continue;
    }
    world.placedBlocks.add(def.id);
    if (def.solid) {
      (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
    }
  }
};

const addCoverProfileBlocks = (
  registry: Registry,
  world: WorldSources,
  treeBlocks: readonly number[],
  profile: NonNullable<
    NonNullable<ReturnType<Registry['siteGeneration']['get']>>['vegetation']
  >['regionProfiles'][string],
): void => {
  if ((profile.density ?? 0) > 0) {
    addPaletteBlockIds(registry, world, treeBlocks);
  }
  if (profile.surface !== undefined) {
    world.placedBlocks.add(profile.surface);
  }
  if (profile.mix) {
    world.placedBlocks.add(profile.mix.fallback);
    for (const layer of profile.mix.layers) {
      world.placedBlocks.add(layer.surface);
    }
  }
};

const addNaturalPaletteBlocks = (
  registry: Registry,
  world: WorldSources,
  options: { readonly includeTrees: boolean; readonly coverClasses?: readonly string[] },
): void => {
  const siteGen = claimed(registry.siteGeneration, 'authoredSite');
  if (!siteGen) {
    return;
  }
  const palette = sitePalette(registry);
  const treeBlocks = [palette.trees.trunk, palette.trees.branch, palette.trees.leaves, palette.leafLitter];
  addPaletteBlockIds(registry, world, [
    palette.terrain.grass,
    palette.terrain.dirt,
    palette.terrain.rock,
    palette.terrain.sand,
    palette.terrain.water,
    ...(options.includeTrees ? treeBlocks : []),
  ]);
  const regionProfiles = siteGen.vegetation?.regionProfiles ?? {};
  for (const classId of options.coverClasses ?? []) {
    const profile = regionProfiles[classId];
    if (profile) {
      addCoverProfileBlocks(registry, world, treeBlocks, profile);
    }
  }
};

const buildSwitchOverrideMap = (starts: readonly StartDef[] | undefined): Map<string, boolean> => {
  const overrides = new Map<string, boolean>();
  for (const start of starts ?? []) {
    for (const entry of start.switches ?? []) {
      if ('at' in entry) {
        overrides.set(`${entry.furniture}@${entry.at.join(',')}`, entry.enabled);
      }
    }
  }
  return overrides;
};

const addPoolBuildingSources = (
  registry: Registry,
  poolId: string,
): readonly { readonly id: string; readonly style?: string | undefined }[] =>
  (registry.mapPools.get(poolId)?.choices ?? [])
    .filter(({ weight, atLeast }) => weight > 0 || atLeast !== undefined)
    .map(({ ref }) => ({ id: ref.id, ...(ref.style ? { style: ref.style } : {}) }));

const extractLayoutShowroom = (index: StaticReachabilityIndex, world: WorldSources, layout: SiteLayoutDef): void => {
  const { showroom } = layout;
  if (!showroom) {
    return;
  }
  const showroomGrid = showroom.grid ?? `showroom:${layout.id}`;
  (world.powerWorld.wiredGrids as Set<string>).add(showroomGrid);
  for (const [sIdx, slot] of showroom.slots.entries()) {
    addFurniturePresence(index.registry, world, slot.furniture, {
      grid: showroomGrid,
      wired: true,
      nodeId: `showroom:${layout.id}:${slot.furniture}:${sIdx}`,
    });
    for (const item of slot.items ?? []) {
      addFixedItemStock({ index, world, row: item, context: layout.lootContext, fixture: true });
    }
  }
};

const extractLayoutActors = (
  registry: Registry,
  world: WorldSources,
  layout: SiteLayoutDef,
  actorOutfits: Map<string, Set<string>>,
): void => {
  const popMixes = new Set<string>();
  if (layout.population?.defaultOutfitMix) {
    popMixes.add(layout.population.defaultOutfitMix);
  }
  for (const area of layout.population?.areas ?? []) {
    popMixes.add(area.outfitMix);
  }
  const addActor = (actorId: string, mix?: string) => {
    world.actorTypes.add(actorId);
    const mixes = actorOutfits.get(actorId) ?? new Set<string>();
    if (mix !== undefined) {
      mixes.add(mix);
    }
    for (const popMix of popMixes) {
      mixes.add(popMix);
    }
    if (mixes.size > 0) {
      actorOutfits.set(actorId, mixes);
    }
  };
  for (const spawn of layout.actors) {
    if ((spawn.chance ?? 1) > 0) {
      addActor(spawn.type, spawn.outfitMix);
    }
  }
  for (const horde of layout.hordes ?? []) {
    const type = horde.type ?? claimed(registry.actors, 'settlementHorde')?.id;
    if (type !== undefined) {
      addActor(type);
    }
  }
};

const extractLayoutSources = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  layout: SiteLayoutDef,
  env: ExtractionEnv,
): void => {
  const { registry } = index;
  for (const [bIdx, building] of layout.buildings.entries()) {
    const rootCtx = rootLootContextOf(registry, building.template) ?? layout.lootContext;
    const buildingLootContext: LootContext = building.lootContext ?? {
      usage: rootCtx.usage,
      tier: layout.lootContext.tier,
    };
    visitBuildingPlacement({
      index,
      world,
      rootId: building.template,
      buildingLootContext,
      fixedLoot: building.fixedLoot,
      grid: building.grid ?? `layout:${layout.id}#${bIdx}`,
      wired: building.wired !== false,
      fixture: layout.demo === true,
      includeSpawns: layout.authoredMarkers !== false,
      aftermathOdds: innerAftermathOdds(layout.aftermathOdds, building.aftermathOdds),
      buildingOutfitMix: building.outfitMix ?? layout.population?.defaultOutfitMix,
      leafResolver: env.leafResolver,
      memo: env.memo,
      actorOutfits: env.actorOutfits,
      switchOverrides: env.switchOverrides,
      placementKey: `layout:${layout.id}:${nextCounterValue(env.placementCounter)}`,
    });
  }
  for (const vehicle of layout.vehicles ?? []) {
    addVehiclePresence(index, world, vehicle);
  }
  extractLayoutShowroom(index, world, layout);
  extractLayoutActors(registry, world, layout, env.actorOutfits);
  const coverClasses = layout.cover?.rules.flatMap((rule) => rule.classes) ?? [];
  addNaturalPaletteBlocks(registry, world, {
    includeTrees: layout.woodlands.length > 0,
    coverClasses,
  });
  (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
};

const addOccupantActors = (
  world: WorldSources,
  occupants:
    | {
        readonly count: readonly [number, number];
        readonly actors: readonly { readonly actor: string; readonly weight: number }[];
      }
    | undefined,
): void => {
  if (!occupants || occupants.count[1] <= 0) {
    return;
  }
  for (const row of occupants.actors) {
    if (row.weight > 0) {
      world.actorTypes.add(row.actor);
    }
  }
};

const extractComposedCompoundAsk = (
  registry: Registry,
  world: WorldSources,
  scenarioId: string,
  options: {
    readonly ask: Extract<ComposedSiteDef['asks'][number], { readonly kind: 'compound' }>;
    readonly visitSourceId: (rootId: string, gridKey: string) => void;
  },
): void => {
  const { ask, visitSourceId } = options;
  for (const child of ask.children) {
    const sources =
      child.template === undefined ? addPoolBuildingSources(registry, child.pool!) : [{ id: child.template }];
    for (const source of sources) {
      visitSourceId(source.id, `composed:${scenarioId}:${ask.id}:${child.id}:${source.id}`);
    }
  }
  if (ask.paving?.surface) {
    world.placedBlocks.add(ask.paving.surface);
  }
  addOccupantActors(world, ask.occupants);
};

const extractComposedFillAsk = (
  registry: Registry,
  world: WorldSources,
  scenarioId: string,
  options: {
    readonly ask: Extract<ComposedSiteDef['asks'][number], { readonly kind: 'fill' }>;
    readonly visitSourceId: (rootId: string, gridKey: string) => void;
  },
): void => {
  const { ask, visitSourceId } = options;
  for (const row of [...ask.mix, ask.rest]) {
    for (const source of addPoolBuildingSources(registry, row.pool)) {
      visitSourceId(source.id, `composed:${scenarioId}:${ask.id}:${source.id}`);
    }
    addOccupantActors(world, row.occupants);
  }
};

const extractComposedPlaceAsk = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  scenarioId: string,
  options: {
    readonly ask: Extract<ComposedSiteDef['asks'][number], { readonly kind: 'place' }>;
    readonly visitSourceId: (rootId: string, gridKey: string) => void;
  },
): void => {
  const { ask, visitSourceId } = options;
  const sources =
    ask.template === undefined ? addPoolBuildingSources(index.registry, ask.pool!) : [{ id: ask.template }];
  for (const source of sources) {
    visitSourceId(source.id, `composed:${scenarioId}:${ask.id}:${source.id}`);
  }
  for (const vehicle of ask.vehicles ?? []) {
    addVehiclePresence(index, world, vehicle);
  }
};

const extractComposedAsk = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  scenario: ComposedSiteDef,
  options: {
    readonly ask: ComposedSiteDef['asks'][number];
    readonly visitSourceId: (rootId: string, gridKey: string) => void;
  },
): void => {
  const { registry } = index;
  const { ask, visitSourceId } = options;
  if (ask.kind === 'place') {
    extractComposedPlaceAsk(index, world, scenario.id, { ask, visitSourceId });
  } else if (ask.kind === 'compound') {
    extractComposedCompoundAsk(registry, world, scenario.id, { ask, visitSourceId });
  } else if (ask.kind === 'fill') {
    extractComposedFillAsk(registry, world, scenario.id, { ask, visitSourceId });
  } else if (ask.kind === 'roads') {
    for (const road of ask.roads) {
      const surface = registry.roadProfiles.get(road.profile)?.surface;
      if (surface !== undefined) {
        world.placedBlocks.add(surface);
      }
    }
  }
};

const extractComposedSiteActors = (
  registry: Registry,
  world: WorldSources,
  scenario: ComposedSiteDef,
  replenishingActors: Set<string>,
): void => {
  if (scenario.population.roaming.length > 0) {
    for (const [type, weight] of ordinarySpawnWeights(registry)) {
      if (weight > 0) {
        world.actorTypes.add(type);
      }
    }
  }
  for (const rule of scenario.eventRules) {
    for (const effect of rule.effects) {
      for (const member of effect.members) {
        world.actorTypes.add(member.actor);
      }
    }
  }
  for (const row of scenario.waves?.roster ?? []) {
    world.actorTypes.add(row.actor);
    replenishingActors.add(row.actor);
  }
};

const extractComposedSiteSources = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  scenario: ComposedSiteDef,
  env: ExtractionEnv,
): void => {
  const { registry } = index;
  const visitSourceId = (rootId: string, gridKey: string) => {
    const rootCtx = rootLootContextOf(registry, rootId) ?? scenario.lootContext;
    visitBuildingPlacement({
      index,
      world,
      rootId,
      buildingLootContext: { usage: rootCtx.usage, tier: scenario.lootContext.tier },
      grid: gridKey,
      wired: true,
      fixture: false,
      includeSpawns: scenario.population.authoredMarkers,
      aftermathOdds: scenario.aftermathOdds,
      leafResolver: env.leafResolver,
      memo: env.memo,
      actorOutfits: env.actorOutfits,
      switchOverrides: env.switchOverrides,
      placementKey: `composed:${scenario.id}:${nextCounterValue(env.placementCounter)}`,
    });
  };
  for (const ask of scenario.asks) {
    extractComposedAsk(index, world, scenario, { ask, visitSourceId });
  }
  extractComposedSiteActors(registry, world, scenario, env.replenishingActors);
  const coverClasses = scenario.cover?.rules.flatMap((rule) => rule.classes) ?? [];
  addNaturalPaletteBlocks(registry, world, {
    includeTrees: scenario.woodlands.length > 0,
    coverClasses,
  });
  (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
};

const collectCityPopulationMixes = (scenario: CityScenarioDef): Set<string> => {
  const popMixes = new Set<string>();
  if (scenario.population.outfit?.defaultOutfitMix) {
    popMixes.add(scenario.population.outfit.defaultOutfitMix);
  }
  for (const area of scenario.population.outfit?.areas ?? []) {
    popMixes.add(area.outfitMix);
  }
  for (const lot of scenario.city.lots ?? []) {
    if (lot.outfitMix) {
      popMixes.add(lot.outfitMix);
    }
  }
  return popMixes;
};

const addCompositionFixedLoot = (
  scenario: CityScenarioDef,
  addFixedFor: (templateId: string, overrides: readonly FixedLootOverrideDef[] | undefined) => void,
): void => {
  const { composition } = scenario;
  if (!composition) {
    return;
  }
  addFixedFor(scenario.serviceTemplate, composition.fixedLoot);
  for (const lead of composition.leads) {
    addFixedFor(lead.template, lead.fixedLoot);
  }
  for (const event of composition.events ?? []) {
    addFixedFor(event.template, event.fixedLoot);
  }
  for (const stop of composition.stops ?? []) {
    const lot = scenario.city.lots?.find(({ id }) => id === stop.lot);
    if (lot?.source && lot.source.kind !== 'pool') {
      addFixedFor(lot.source.id, stop.fixedLoot);
    }
  }
};

const collectCityFixedLoot = (
  scenario: CityScenarioDef,
  starts: readonly StartDef[] | undefined,
): Map<string, FixedLootOverrideDef[]> => {
  const fixedLootByTemplate = new Map<string, FixedLootOverrideDef[]>();
  const addFixedFor = (templateId: string, overrides: readonly FixedLootOverrideDef[] | undefined) => {
    if (!overrides || overrides.length === 0) {
      return;
    }
    const list = fixedLootByTemplate.get(templateId) ?? [];
    list.push(...overrides);
    fixedLootByTemplate.set(templateId, list);
  };
  addCompositionFixedLoot(scenario, addFixedFor);
  for (const start of starts ?? []) {
    if (start.site === scenario.id && start.placement) {
      addFixedFor(start.placement.template, start.placement.fixedLoot);
    }
  }
  return fixedLootByTemplate;
};

const extractCityActors = (
  registry: Registry,
  world: WorldSources,
  scenario: CityScenarioDef,
  env: ExtractionEnv,
): void => {
  const popMixes = collectCityPopulationMixes(scenario);
  const addActorWithPop = (actorId: string, replenishing: boolean) => {
    world.actorTypes.add(actorId);
    if (replenishing) {
      env.replenishingActors.add(actorId);
    }
    if (popMixes.size === 0) {
      return;
    }
    const mixes = env.actorOutfits.get(actorId) ?? new Set<string>();
    for (const mix of popMixes) {
      mixes.add(mix);
    }
    env.actorOutfits.set(actorId, mixes);
  };
  if (scenario.population.hordes > 0) {
    const provider = claimed(registry.actors, 'settlementHorde');
    if (provider) {
      addActorWithPop(provider.id, false);
    }
  }
  if (scenario.population.settlementPressure) {
    for (const [type, weight] of ordinarySpawnWeights(registry)) {
      if (weight > 0) {
        addActorWithPop(type, true);
      }
    }
  }
  for (const rule of scenario.eventRules) {
    for (const effect of rule.effects) {
      for (const member of effect.members) {
        addActorWithPop(member.actor, false);
      }
    }
  }
};

const extractCityScenarioSources = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  scenario: CityScenarioDef,
  env: ExtractionEnv,
): void => {
  const { registry } = index;
  const content = scenarioSources(registry, [scenario], env.starts);
  const fixedLootByTemplate = collectCityFixedLoot(scenario, env.starts);
  const allTemplates = new Set<string>([
    ...content.templates,
    ...(scenario.city.streetProps ?? []),
    ...(scenario.city.perimeter?.lining ? [scenario.city.perimeter.lining.assembly] : []),
    ...(scenario.city.perimeter?.gate ? [scenario.city.perimeter.gate.assembly] : []),
  ]);
  for (const templateId of allTemplates) {
    const rootCtx = rootLootContextOf(registry, templateId);
    if (!rootCtx) {
      continue;
    }
    visitBuildingPlacement({
      index,
      world,
      rootId: templateId,
      buildingLootContext: rootCtx,
      fixedLoot: fixedLootByTemplate.get(templateId),
      grid: `city:${scenario.id}:${templateId}`,
      wired: true,
      fixture: false,
      includeSpawns: scenario.population.authoredMarkers,
      aftermathOdds: scenario.aftermathOdds,
      buildingOutfitMix: scenario.population.outfit?.defaultOutfitMix,
      leafResolver: env.leafResolver,
      memo: env.memo,
      actorOutfits: env.actorOutfits,
      switchOverrides: env.switchOverrides,
      placementKey: `city:${scenario.id}:${nextCounterValue(env.placementCounter)}`,
    });
  }
  if (scenario.city.perimeter) {
    world.placedBlocks.add(scenario.city.perimeter.block);
    if (scenario.city.perimeter.wire) {
      world.placedBlocks.add(scenario.city.perimeter.wire.block);
    }
  }
  extractCityActors(registry, world, scenario, env);
  addNaturalPaletteBlocks(registry, world, { includeTrees: false });
  (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
};

const extractStressCitySources = (index: StaticReachabilityIndex, world: WorldSources, env: ExtractionEnv): void => {
  const { registry } = index;
  if (registry.cityBenchmarks.size !== 1) {
    return;
  }
  const grid = benchmarkCityGrid(registry);
  const templateIds = new Set<string>();
  for (const choice of [...grid.templates, ...(grid.ring?.templates ?? [])]) {
    if (choice.weight > 0 && choice.atMost !== 0) {
      templateIds.add(choice.id);
    }
  }
  for (const prop of grid.streetProps ?? []) {
    templateIds.add(prop);
  }
  for (const templateId of templateIds) {
    const rootCtx = rootLootContextOf(registry, templateId);
    if (!rootCtx) {
      continue;
    }
    visitBuildingPlacement({
      index,
      world,
      rootId: templateId,
      buildingLootContext: rootCtx,
      grid: `stress-city:${templateId}`,
      wired: true,
      fixture: false,
      // `StressCity` (`CitySite`) spawns no actors.
      includeSpawns: false,
      leafResolver: env.leafResolver,
      memo: env.memo,
      actorOutfits: env.actorOutfits,
      switchOverrides: env.switchOverrides,
      placementKey: `stress-city:${nextCounterValue(env.placementCounter)}`,
    });
  }
  addNaturalPaletteBlocks(registry, world, { includeTrees: false });
  (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
};

const collectOccupiedKitSlots = (kit: StartDef['kit']): Map<string, Set<string>> => {
  const occupied = new Map<string, Set<string>>();
  for (const entry of kit) {
    if (entry.destination.kind !== 'slot') {
      continue;
    }
    let slots = occupied.get(entry.destination.parent);
    if (!slots) {
      slots = new Set();
      occupied.set(entry.destination.parent, slots);
    }
    slots.add(entry.destination.slot);
  }
  return occupied;
};

const addStartCylinderChambers = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  entry: StartDef['kit'][number],
  count: number,
): void => {
  if (!entry.cylinder) {
    return;
  }
  const calibre = index.firearmCalibre.get(entry.item);
  for (const chamber of entry.cylinder.chambers) {
    if (chamber.state === 'round') {
      world.startCartridges.add(chamber.roundType);
      recordChannelItem(world, chamber.roundType, count, { channel: 'placed' });
    } else if (chamber.state === 'case' && calibre !== undefined) {
      const caseId = spentCaseId(calibre);
      world.startCaseItems.add(caseId);
      recordChannelItem(world, caseId, count, { channel: 'placed' });
    }
  }
};

const addStartKitEntry = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  entry: StartDef['kit'][number],
  occupiedSlotsByParent: ReadonlyMap<string, ReadonlySet<string>>,
): void => {
  const { registry } = index;
  if (!registry.items.has(entry.item)) {
    return;
  }
  const count = entry.count ?? 1;
  recordChannelItem(world, entry.item, count, { channel: 'placed' });
  noteConsumableFill(registry, world.maxConsumableFill, entry.item, entry.fill ?? 1);
  const initialLiquid = index.initialLiquidByVessel.get(entry.item);
  if (initialLiquid !== undefined && (entry.fill ?? 1) > 0) {
    world.filledLiquids.add(initialLiquid);
  }
  const skipSlots = new Set<string>([...(entry.emptySlots ?? []), ...(occupiedSlotsByParent.get(entry.id) ?? [])]);
  addDefaultFitted({
    index,
    world,
    itemId: entry.item,
    count,
    skipSlots,
    chargeShare: entry.fill,
    channel: 'placed',
  });
  for (const round of [...(entry.cartridges ?? []), ...(entry.tube ?? [])]) {
    world.startCartridges.add(round);
    recordChannelItem(world, round, count, { channel: 'placed' });
  }
  addStartCylinderChambers(index, world, entry, count);
};

const addStartKitSources = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  starts: readonly StartDef[] | undefined,
  extraItems: ReadonlySet<string> | undefined,
): void => {
  const { registry } = index;
  for (const start of starts ?? []) {
    if ((start.fires?.length ?? 0) > 0) {
      (world as { hasFires: boolean }).hasFires = true;
    }
    const occupied = collectOccupiedKitSlots(start.kit);
    for (const entry of start.kit) {
      addStartKitEntry(index, world, entry, occupied);
    }
  }
  for (const itemId of extraItems ?? []) {
    if (!registry.items.has(itemId)) {
      continue;
    }
    recordChannelItem(world, itemId, 1, { channel: 'placed' });
    noteConsumableFill(registry, world.maxConsumableFill, itemId, 1);
    const liquid = index.initialLiquidByVessel.get(itemId);
    if (liquid !== undefined) {
      world.filledLiquids.add(liquid);
    }
    addDefaultFitted({ index, world, itemId, count: 1, channel: 'placed' });
  }
};

const isActorHostile = (registry: Registry, actorId: string): boolean => {
  const actor = registry.actors.get(actorId);
  if (!actor) {
    return false;
  }
  return Boolean(
    actor.attack !== undefined ||
      actor.abilities.includes('acidSpit') ||
      actor.abilities.includes('pounce') ||
      actor.agent !== undefined,
  );
};

const collectExplicitSiteSelections = (
  registry: Registry,
  siteIds: ReadonlySet<string>,
  pushLayout: (layout: SiteLayoutDef | undefined) => void,
  scenarios: ScenarioDef[],
): void => {
  for (const siteId of siteIds) {
    const layout = registry.layouts.get(siteId);
    if (layout && !layout.demo) {
      pushLayout(layout);
    }
    const scenario = registry.scenarios.get(siteId);
    if (scenario) {
      scenarios.push(scenario);
    }
  }
};

const collectSelectedSites = (
  registry: Registry,
  scope: WorldExtractionScope,
): { readonly layouts: SiteLayoutDef[]; readonly scenarios: ScenarioDef[] } => {
  const layouts: SiteLayoutDef[] = [];
  const scenarios: ScenarioDef[] = [];
  const seenLayoutIds = new Set<string>();
  const pushLayout = (layout: SiteLayoutDef | undefined) => {
    if (layout && !seenLayoutIds.has(layout.id)) {
      seenLayoutIds.add(layout.id);
      layouts.push(layout);
    }
  };

  if (scope.sites === undefined) {
    for (const layout of registry.layouts.values()) {
      if (!layout.demo) {
        pushLayout(layout);
      }
    }
    scenarios.push(...registry.scenarios.values());
  } else {
    collectExplicitSiteSelections(registry, scope.sites, pushLayout, scenarios);
  }
  for (const { site } of scope.starts ?? []) {
    if (scope.sites === undefined || scope.sites.has(site)) {
      const layout = registry.layouts.get(site);
      if (layout?.demo) {
        pushLayout(layout);
      }
    }
  }
  return { layouts, scenarios };
};

const wantsBuiltinSite = (registry: Registry, scope: WorldExtractionScope, siteId: string): boolean => {
  if (registry.layouts.has(siteId) || registry.scenarios.has(siteId)) {
    return false;
  }
  if (scope.sites?.has(siteId)) {
    return true;
  }
  const selected = scope.sites === undefined || scope.sites.has(siteId);
  return selected && (scope.starts ?? []).some((start) => start.site === siteId);
};

const finalizeWorldSources = (index: StaticReachabilityIndex, world: WorldSources, env: ExtractionEnv): void => {
  const { registry } = index;
  for (const actorId of world.actorTypes) {
    const replenishing = env.replenishingActors.has(actorId);
    const lootTable = registry.actors.get(actorId)?.loot;
    if (lootTable !== undefined) {
      addTableStock({ index, world, tableId: lootTable, context: CORPSE_CONTEXT, replenishing, memo: env.memo });
    }
    for (const mixId of env.actorOutfits.get(actorId) ?? []) {
      addActorOutfit({ index, world, actorId, mixId, replenishing, memo: env.memo });
    }
  }
  for (const item of world.placed) {
    world.found.add(item);
  }
  for (const item of world.rolled) {
    world.found.add(item);
  }
  for (const item of world.found) {
    if (registry.items.get(item)?.ammo) {
      world.startCartridges.add(item);
    }
  }
  (world as { hasActors: boolean }).hasActors = world.actorTypes.size > 0;
  (world as { hasHostileActors: boolean }).hasHostileActors = [...world.actorTypes].some((id) =>
    isActorHostile(registry, id),
  );
};

interface SiteWorldFragment {
  readonly world: WorldSources;
  readonly actorOutfits: ReadonlyMap<string, ReadonlySet<string>>;
  readonly replenishingActors: ReadonlySet<string>;
}

const mergeSet = <T>(target: Set<T>, source: ReadonlySet<T>): void => {
  for (const item of source) {
    target.add(item);
  }
};

const mergeMaxMap = (target: Map<string, number>, source: ReadonlyMap<string, number>): void => {
  for (const [id, value] of source) {
    const prev = target.get(id) ?? 0;
    if (value > prev) {
      target.set(id, value);
    }
  }
};

const mergeWorldMaps = (target: WorldSources, src: WorldSources): void => {
  for (const [id, cap] of src.finiteItemCaps) {
    addFiniteCap(target.finiteItemCaps, id, cap);
  }
  mergeMaxMap(target.maxConsumableFill, src.maxConsumableFill);
  mergeMaxMap(target.workstationQualities, src.workstationQualities);
  mergeMaxMap(target.workstationBonuses, src.workstationBonuses);
  for (const [id, count] of src.placedFurnitureCounts) {
    target.placedFurnitureCounts.set(id, (target.placedFurnitureCounts.get(id) ?? 0) + count);
  }
};

const mergeSiteFragment = (target: WorldSources, env: ExtractionEnv, fragment: SiteWorldFragment): void => {
  const { world: src } = fragment;
  mergeSet(target.placed, src.placed);
  mergeSet(target.rolled, src.rolled);
  mergeSet(target.replenishingItems, src.replenishingItems);
  mergeSet(target.filledLiquids, src.filledLiquids);
  mergeSet(target.startCartridges, src.startCartridges);
  mergeSet(target.startCaseItems, src.startCaseItems);
  mergeSet(target.placedFurniture, src.placedFurniture);
  mergeSet(target.workstations, src.workstations);
  mergeSet(target.placedBoardings, src.placedBoardings);
  mergeSet(target.placedDoorLocks, src.placedDoorLocks);
  mergeSet(target.placedBlocks, src.placedBlocks);
  mergeSet(target.actorTypes, src.actorTypes);
  mergeSet(target.powerWorld.wiredGrids as Set<string>, src.powerWorld.wiredGrids);
  mergeWorldMaps(target, src);
  (target.powerWorld.nodes as StaticPowerNode[]).push(...src.powerWorld.nodes);
  target.vehicles.push(...src.vehicles);
  if (src.hasSolidWorld) {
    (target as { hasSolidWorld: boolean }).hasSolidWorld = true;
  }
  if (src.hasFires) {
    (target as { hasFires: boolean }).hasFires = true;
  }
  for (const [actorId, mixes] of fragment.actorOutfits) {
    const dest = env.actorOutfits.get(actorId) ?? new Set<string>();
    mergeSet(dest, mixes);
    env.actorOutfits.set(actorId, dest);
  }
  mergeSet(env.replenishingActors, fragment.replenishingActors);
};

const extractSiteWithMemo = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  env: ExtractionEnv,
  site: {
    readonly cacheKey: string | undefined;
    readonly run: (siteIndex: StaticReachabilityIndex, siteWorld: WorldSources, siteEnv: ExtractionEnv) => void;
  },
): void => {
  const { reuse, compiled } = env.leafResolver;
  if (!(reuse && site.cacheKey) || compiled || env.switchOverrides.size > 0) {
    site.run(index, world, env);
    return;
  }
  const fragment = reuse.run(index.registry, site.cacheKey, (reading): SiteWorldFragment => {
    touchStaticIndexSections(reading);
    const localWorld = createWorldAccumulator();
    const localEnv: ExtractionEnv = {
      leafResolver: { reuse, localSummaries: new Map() },
      memo: new Map(),
      actorOutfits: new Map(),
      replenishingActors: new Set(),
      switchOverrides: new Map(),
      placementCounter: { value: 0 },
      starts: [],
    };
    site.run(withIndexRegistry(index, reading), localWorld, localEnv);
    return {
      world: localWorld,
      actorOutfits: localEnv.actorOutfits,
      replenishingActors: localEnv.replenishingActors,
    };
  });
  mergeSiteFragment(world, env, fragment);
};

const extractScenarioSite = (
  index: StaticReachabilityIndex,
  world: WorldSources,
  scenario: ScenarioDef,
  env: ExtractionEnv,
): void => {
  if (scenario.kind === 'composedSite') {
    extractSiteWithMemo(index, world, env, {
      cacheKey: `reachability:site:composed:${scenario.id}`,
      run: (siteIndex, siteWorld, siteEnv) => {
        const current = siteIndex.registry.scenarios.get(scenario.id);
        if (current?.kind === 'composedSite') {
          extractComposedSiteSources(siteIndex, siteWorld, current, siteEnv);
        }
      },
    });
    return;
  }
  const hasStartPlacement = (env.starts ?? []).some((s) => s.site === scenario.id && s.placement !== undefined);
  extractSiteWithMemo(index, world, env, {
    cacheKey: hasStartPlacement ? undefined : `reachability:site:city:${scenario.id}`,
    run: (siteIndex, siteWorld, siteEnv) => {
      const current = siteIndex.registry.scenarios.get(scenario.id);
      if (current && current.kind !== 'composedSite') {
        extractCityScenarioSources(siteIndex, siteWorld, current, siteEnv);
      }
    },
  });
};

export const extractWorldSources = (index: StaticReachabilityIndex, scope: WorldExtractionScope = {}): WorldSources => {
  const { registry } = index;
  const world = createWorldAccumulator();
  const env: ExtractionEnv = {
    leafResolver: { compiled: scope.compiled, reuse: scope.reuse, localSummaries: new Map() },
    memo: new Map(),
    actorOutfits: new Map(),
    replenishingActors: new Set(),
    switchOverrides: buildSwitchOverrideMap(scope.starts),
    placementCounter: { value: 0 },
    starts: scope.starts,
  };

  const { layouts, scenarios } = collectSelectedSites(registry, scope);
  for (const layout of layouts) {
    extractSiteWithMemo(index, world, env, {
      cacheKey: `reachability:site:layout:${layout.id}`,
      run: (siteIndex, siteWorld, siteEnv) => {
        const current = siteIndex.registry.layouts.get(layout.id);
        if (current) {
          extractLayoutSources(siteIndex, siteWorld, current, siteEnv);
        }
      },
    });
  }
  for (const scenario of scenarios) {
    extractScenarioSite(index, world, scenario, env);
  }
  if (wantsBuiltinSite(registry, scope, 'city')) {
    extractSiteWithMemo(index, world, env, {
      cacheKey: 'reachability:site:stressCity',
      run: (siteIndex, siteWorld, siteEnv) => extractStressCitySources(siteIndex, siteWorld, siteEnv),
    });
  }
  if (wantsBuiltinSite(registry, scope, 'forest')) {
    addNaturalPaletteBlocks(registry, world, { includeTrees: true });
    (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
  }

  addStartKitSources(index, world, scope.starts, scope.items);
  finalizeWorldSources(index, world, env);
  return world;
};

// ---- Guaranteed structural floor extraction (zero random loot, recursive intersection) ----

interface GuaranteedBundle {
  readonly items: Set<string>;
  readonly nonEssentialFurniture: Set<string>;
  readonly allFurniture: Set<string>;
  readonly boardings: Set<string>;
  readonly filledLiquids: Set<string>;
  readonly maxConsumableFill: Map<string, number>;
}

interface GuaranteedWalkEnv {
  readonly index: StaticReachabilityIndex;
  readonly leafResolver: LeafSummaryResolver;
  readonly memo: Map<string, GuaranteedBundle>;
  readonly activeStack: Set<string>;
}

const emptyBundle = (): GuaranteedBundle => ({
  items: new Set(),
  nonEssentialFurniture: new Set(),
  allFurniture: new Set(),
  boardings: new Set(),
  filledLiquids: new Set(),
  maxConsumableFill: new Map(),
});

const unionBundles = (bundles: readonly GuaranteedBundle[]): GuaranteedBundle => {
  const out = emptyBundle();
  for (const bundle of bundles) {
    for (const item of bundle.items) {
      out.items.add(item);
    }
    for (const furniture of bundle.nonEssentialFurniture) {
      out.nonEssentialFurniture.add(furniture);
    }
    for (const furniture of bundle.allFurniture) {
      out.allFurniture.add(furniture);
    }
    for (const boarding of bundle.boardings) {
      out.boardings.add(boarding);
    }
    for (const liquid of bundle.filledLiquids) {
      out.filledLiquids.add(liquid);
    }
    for (const [id, fill] of bundle.maxConsumableFill) {
      out.maxConsumableFill.set(id, Math.max(out.maxConsumableFill.get(id) ?? 0, fill));
    }
  }
  return out;
};

const intersectSets = (sets: readonly ReadonlySet<string>[]): Set<string> => {
  if (sets.length === 0) {
    return new Set();
  }
  const result = new Set(sets[0]!);
  for (const other of sets.slice(1)) {
    for (const entry of result) {
      if (!other.has(entry)) {
        result.delete(entry);
      }
    }
  }
  return result;
};

const intersectBundles = (bundles: readonly GuaranteedBundle[]): GuaranteedBundle => {
  if (bundles.length === 0) {
    return emptyBundle();
  }
  if (bundles.length === 1) {
    return bundles[0]!;
  }
  const maxConsumableFill = new Map<string, number>();
  for (const [id, fill] of bundles[0]!.maxConsumableFill) {
    const fills = bundles.slice(1).map((bundle) => bundle.maxConsumableFill.get(id));
    if (fills.every((other): other is number => other !== undefined)) {
      maxConsumableFill.set(id, Math.min(fill, ...fills));
    }
  }
  return {
    items: intersectSets(bundles.map((bundle) => bundle.items)),
    nonEssentialFurniture: intersectSets(bundles.map((bundle) => bundle.nonEssentialFurniture)),
    allFurniture: intersectSets(bundles.map((bundle) => bundle.allFurniture)),
    boardings: intersectSets(bundles.map((bundle) => bundle.boardings)),
    filledLiquids: intersectSets(bundles.map((bundle) => bundle.filledLiquids)),
    maxConsumableFill,
  };
};

const addGuaranteedDefaultFitted = (
  index: StaticReachabilityIndex,
  bundle: GuaranteedBundle,
  row: FixedLootItemDef,
  def: NonNullable<ReturnType<Registry['items']['get']>>,
): void => {
  const { registry } = index;
  const skipped = new Set(Object.keys(row.fitted ?? {}));
  for (const childId of Object.values(row.fitted ?? {})) {
    bundle.items.add(childId);
    noteConsumableFill(registry, bundle.maxConsumableFill, childId, row.charge ?? 1);
  }
  for (const fitted of index.defaultFittedByItem.get(row.item) ?? []) {
    if (!skipped.has(fitted.slot)) {
      bundle.items.add(fitted.item);
      noteConsumableFill(registry, bundle.maxConsumableFill, fitted.item, row.charge ?? 1);
    }
  }
  const comesWith = def.consumableSlot?.comesWith;
  if (comesWith !== undefined && !skipped.has(CONSUMABLE_SLOT)) {
    bundle.items.add(comesWith);
    noteConsumableFill(registry, bundle.maxConsumableFill, comesWith, row.charge ?? 1);
  }
};

const addGuaranteedFixedRow = (
  index: StaticReachabilityIndex,
  bundle: GuaranteedBundle,
  row: FixedLootItemDef,
  context: LootContext,
): void => {
  const { registry } = index;
  const def = registry.items.get(row.item);
  if (!def || placedTypeIssue(registry, row.item, context, row.fitted) !== undefined) {
    return;
  }
  bundle.items.add(row.item);
  noteConsumableFill(registry, bundle.maxConsumableFill, row.item, row.charge ?? 1);
  const holder = spawnHolder(registry, row.item, row.loose);
  if (holder !== undefined) {
    bundle.items.add(holder);
  }
  if (row.liquidContents === undefined) {
    const initialLiquid = index.initialLiquidByVessel.get(row.item);
    if (initialLiquid !== undefined) {
      bundle.filledLiquids.add(initialLiquid);
    }
  } else if (row.liquidContents.kind === 'filled') {
    bundle.filledLiquids.add(row.liquidContents.liquid);
  }
  addGuaranteedDefaultFitted(index, bundle, row, def);
  // Only deterministic authored cartridges/loads count as guaranteed; rolled magazine loads do not.
  if (row.cartridge !== undefined && (row.load ?? 0) > 0) {
    bundle.items.add(row.cartridge);
  }
};

const addGuaranteedPieceToBundle = (
  index: StaticReachabilityIndex,
  bundle: GuaranteedBundle,
  piece: TemplatePieceSummary,
  buildingLootContext: LootContext,
): void => {
  bundle.allFurniture.add(piece.furniture);
  if (!isEssentialShelterPiece(index.registry, piece)) {
    bundle.nonEssentialFurniture.add(piece.furniture);
  }
  if (piece.boardingType !== undefined) {
    bundle.boardings.add(piece.boardingType);
  }
  const baseContext = withLootDepth(buildingLootContext, piece.lootDepth);
  const pointContext: LootContext =
    piece.lootUsage === undefined ? baseContext : { ...baseContext, usage: [...piece.lootUsage] };
  for (const row of piece.items ?? []) {
    addGuaranteedFixedRow(index, bundle, row, pointContext);
  }
};

const guaranteedLeafBundle = (
  index: StaticReachabilityIndex,
  summary: TemplateSummary,
  buildingLootContext: LootContext,
): GuaranteedBundle => {
  const bundle = emptyBundle();
  for (const piece of summary.pieces) {
    addGuaranteedPieceToBundle(index, bundle, piece, buildingLootContext);
  }
  for (const point of summary.groundLoot) {
    if (point.supply.kind !== 'fixed') {
      continue;
    }
    const baseContext = withLootDepth(buildingLootContext, point.lootDepth);
    const pointContext: LootContext =
      point.lootUsage === undefined ? baseContext : { ...baseContext, usage: [...point.lootUsage] };
    for (const row of point.supply.items) {
      addGuaranteedFixedRow(index, bundle, row, pointContext);
    }
  }
  return bundle;
};

const guaranteedSourceBundle = (
  env: GuaranteedWalkEnv,
  rootId: string,
  buildingLootContext: LootContext,
  odds: AftermathOdds | undefined,
): GuaranteedBundle => {
  const key = `${rootId}\0${contextKey(buildingLootContext)}`;
  const cached = env.memo.get(key);
  if (cached) {
    return cached;
  }
  if (env.activeStack.has(rootId)) {
    return emptyBundle();
  }
  env.activeStack.add(rootId);
  const summary = resolveLeafSummary(env.index, rootId, env.leafResolver);
  const result = summary
    ? guaranteedLeafBundle(env.index, summary, buildingLootContext)
    : guaranteedAssemblyBundle(env, rootId, buildingLootContext, odds);
  env.activeStack.delete(rootId);
  env.memo.set(key, result);
  return result;
};

const guaranteedAssemblyBundle = (
  env: GuaranteedWalkEnv,
  rootId: string,
  buildingLootContext: LootContext,
  odds: AftermathOdds | undefined,
): GuaranteedBundle => {
  const { registry } = env.index;
  const assembly = registry.mapAssemblies.get(rootId);
  if (!assembly) {
    return emptyBundle();
  }
  const nextOdds = innerAftermathOdds(odds, assembly.aftermathOdds);
  const childContext =
    assembly.lootContext.lowerTiers === true
      ? withLootDepth(buildingLootContext, lootDepthOf(assembly.lootContext))
      : buildingLootContext;
  const slotBundles: GuaranteedBundle[] = [];
  for (const slot of assembly.slots) {
    const admitted = kitSlotChoices(registry, slot).filter((choice) => aftermathWeight(registry, choice, nextOdds) > 0);
    const choiceBundles = admitted.map((choice) => guaranteedSourceBundle(env, choice.ref.id, childContext, nextOdds));
    slotBundles.push(intersectBundles(choiceBundles));
  }
  for (const join of assembly.joins) {
    slotBundles.push(guaranteedSourceBundle(env, join.seam.piece, childContext, nextOdds));
  }
  return unionBundles(slotBundles);
};

const guaranteedPoolOrTemplateBundle = (
  env: GuaranteedWalkEnv,
  source: { readonly template?: string | undefined; readonly pool?: string | undefined },
  siteContext: LootContext,
  odds: AftermathOdds | undefined,
): GuaranteedBundle => {
  const { registry } = env.index;
  const resolveOne = (id: string): GuaranteedBundle => {
    const rootCtx = rootLootContextOf(registry, id) ?? siteContext;
    return guaranteedSourceBundle(env, id, { usage: rootCtx.usage, tier: siteContext.tier }, odds);
  };
  if (source.template !== undefined) {
    return resolveOne(source.template);
  }
  return intersectBundles(addPoolBuildingSources(registry, source.pool!).map((choice) => resolveOne(choice.id)));
};

const mergeGuaranteedBundleIntoWorld = (
  registry: Registry,
  world: WorldSources,
  guaranteed: GuaranteedBundle,
): void => {
  for (const item of guaranteed.items) {
    world.placed.add(item);
    addFiniteCap(world.finiteItemCaps, item, 1);
  }
  for (const liquid of guaranteed.filledLiquids) {
    world.filledLiquids.add(liquid);
  }
  for (const [id, fill] of guaranteed.maxConsumableFill) {
    world.maxConsumableFill.set(id, Math.max(world.maxConsumableFill.get(id) ?? 0, fill));
  }
  // Only non-essential furniture enters take-apart recovery (`placedFurniture`); essential shelter stays intact.
  for (const furnitureId of guaranteed.nonEssentialFurniture) {
    world.placedFurniture.add(furnitureId);
    world.placedFurnitureCounts.set(furnitureId, (world.placedFurnitureCounts.get(furnitureId) ?? 0) + 1);
  }
  // Placed non-powered workstations (even fixed ones) remain usable stations without being dismantled.
  for (const furnitureId of guaranteed.allFurniture) {
    const def = registry.furniture.get(furnitureId);
    if (def?.workstation && !def.power) {
      addWorkstationPresence(world, def.workstation);
    }
  }
  for (const boarding of guaranteed.boardings) {
    world.placedBoardings.add(boarding);
  }
};

/**
 * Extracts only guaranteed, zero-random-loot, non-essential structural sources for a composed site:
 * - Walks ONLY `place` asks and `compound` asks with `(chance ?? 1) >= 1`.
 * - Recursively intersects positive-weight alternatives across BOTH assembly slots AND pool-backed asks/children.
 * - Excludes ALL random loot tables, actor loot/outfits, rolled magazine loads, probabilistic terrain/cover,
 *   unserviceable vehicle fittings, and essential shelter pieces (`fixed`, doors, windows, power, parts, beds, ladders).
 */
export const extractGuaranteedComposedSite = (
  index: StaticReachabilityIndex,
  scenario: ComposedSiteDef,
  start: StartDef,
  options: {
    readonly compiled?: Map<string, CompiledTemplate | undefined> | undefined;
    readonly reuse?: RegistryReadMemo | undefined;
  } = {},
): WorldSources => {
  const { registry } = index;
  const world = createWorldAccumulator();
  const env: GuaranteedWalkEnv = {
    index,
    leafResolver: { compiled: options.compiled, reuse: options.reuse, localSummaries: new Map() },
    memo: new Map(),
    activeStack: new Set(),
  };
  const askBundles: GuaranteedBundle[] = [];

  for (const ask of scenario.asks) {
    if (ask.kind === 'place') {
      askBundles.push(guaranteedPoolOrTemplateBundle(env, ask, scenario.lootContext, scenario.aftermathOdds));
      for (const vehicle of ask.vehicles ?? []) {
        addVehiclePresence(index, world, vehicle);
      }
    } else if (ask.kind === 'compound' && (ask.chance ?? 1) >= 1) {
      const childBundles = ask.children.map((child) =>
        guaranteedPoolOrTemplateBundle(env, child, scenario.lootContext, scenario.aftermathOdds),
      );
      askBundles.push(unionBundles(childBundles));
    }
  }

  mergeGuaranteedBundleIntoWorld(registry, world, unionBundles(askBundles));
  addStartKitSources(index, world, [start], undefined);
  for (const item of world.placed) {
    world.found.add(item);
  }
  for (const item of world.found) {
    if (registry.items.get(item)?.ammo) {
      world.startCartridges.add(item);
    }
  }
  (world as { hasSolidWorld: boolean }).hasSolidWorld = true;
  return world;
};
