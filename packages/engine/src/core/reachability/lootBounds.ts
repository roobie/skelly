// Loot-table, fixed-loot, holder, magazine, attachment, and start-state upper-bound extraction.

import { claimed } from '../capabilities.ts';
import {
  batteryCapacityMicrojoules,
  batteryEnergy,
  consumableCharge,
  quantizeBatteryMicrojoules,
} from '../consumable.ts';
import type { ItemDef, Registry } from '../content.ts';
import type { Vec3 } from '../coords.ts';
import { setInitialFill } from '../fill.ts';
import { spawnHolder } from '../holders.ts';
import {
  addFactoryFittedChildren,
  addIndexedFactoryFittedChildren,
  defaultFittedEntries,
  type FittedItemIndex,
  ItemFactory,
  itemStackLimit,
} from '../items.ts';
import { toggleLight } from '../lights.ts';
import { type LootContext, type LootDepth, lootTypeIssue, placedTypeIssue, withLootDepth } from '../loot.ts';
import { magazineSpec } from '../magazine.ts';
import type { StartDef, StartKitEntry } from '../schema/starts.ts';
import type { FixedLootItemDef, FixedLootOverrideDef, GroundLootSupply } from '../schema.ts';
import {
  addEmbeddedLiquidToBounds,
  addItemToBounds,
  type CountBound,
  createWorldBounds,
  isAblated,
  isZeroCount,
  mergeWorldBounds,
  mulCount,
  scaleWorldBounds,
  type WorldBounds,
} from './bounds.ts';

export interface LootExtractionContext {
  readonly registry: Registry;
  readonly withoutSources?: ReadonlySet<string> | undefined;
  readonly fixture?: boolean | undefined;
  readonly lootCache?: Map<string, WorldBounds> | undefined;
  readonly fittedIndex?: FittedItemIndex | undefined;
}

const defaultChargeOf = (registry: Registry, def: ItemDef): number | undefined =>
  batteryCapacityMicrojoules(registry, def.id) ?? def.igniter?.capacity ?? def.consumable?.capacity;

const chargeFromShare = (registry: Registry, def: ItemDef, share: number): number | undefined => {
  const cap = def.consumable?.capacity ?? def.igniter?.capacity;
  if (cap === undefined) {
    return undefined;
  }
  if (def.consumable?.rechargeable !== undefined) {
    return quantizeBatteryMicrojoules(registry, def.id, share * def.consumable.capacity);
  }
  return share * cap;
};

const rawChargeFromShare = (def: ItemDef, share: number): number | undefined =>
  def.consumable?.rechargeable
    ? Math.min(def.consumable.capacity, Math.max(0, share * def.consumable.capacity))
    : undefined;

const resolveRowCharge = (
  registry: Registry,
  def: ItemDef,
  share: number | undefined,
): { readonly maxCharge: number | undefined; readonly maxRawCharge: number | undefined } =>
  share === undefined
    ? { maxCharge: defaultChargeOf(registry, def), maxRawCharge: undefined }
    : { maxCharge: chargeFromShare(registry, def, share), maxRawCharge: rawChargeFromShare(def, share) };

const vesselInitialLiquid = (
  def: ItemDef,
  override?: FixedLootItemDef['liquidContents'],
): {
  readonly mayBeEmpty: boolean;
  readonly filledLiquid?:
    | { readonly liquid: string; readonly minVolume: number; readonly maxVolume: number }
    | undefined;
} => {
  const contents = override ?? def.vessel?.initialContents;
  if (contents?.kind === 'filled' && contents.volumeMicrolitres > 0) {
    return {
      mayBeEmpty: false,
      filledLiquid: {
        liquid: contents.liquid,
        minVolume: contents.volumeMicrolitres,
        maxVolume: contents.volumeMicrolitres,
      },
    };
  }
  return { mayBeEmpty: true };
};

const maxMagazineLoad = (registry: Registry, capacity: number, authoredLoad?: number): number => {
  if (authoredLoad !== undefined) {
    return Math.min(capacity, authoredLoad);
  }
  const spread = claimed(registry.lootPolicy, 'magazines')?.magazineLoad;
  return spread === undefined ? 0 : Math.min(capacity, Math.round(spread[1] * capacity));
};

const addLoadedCartridges = (
  ctx: LootExtractionContext,
  target: WorldBounds,
  spec: {
    readonly magType: string;
    readonly count: number;
    readonly authoredCartridge?: string | undefined;
    readonly authoredLoad?: number | undefined;
    readonly odds?: readonly { readonly item: string; readonly weight: number }[] | undefined;
    readonly origin: string;
  },
): void => {
  const mag = magazineSpec(ctx.registry, spec.magType);
  if (!mag) {
    return;
  }
  const load = maxMagazineLoad(ctx.registry, mag.capacity, spec.authoredLoad);
  if (load <= 0) {
    return;
  }
  if (spec.authoredCartridge) {
    if (!isAblated(ctx.withoutSources, 'item', spec.authoredCartridge)) {
      addItemToBounds(target, {
        type: spec.authoredCartridge,
        count: mulCount(spec.count, load),
        origin: spec.origin,
      });
    }
    return;
  }
  const fitting = (spec.odds ?? []).filter(
    ({ item, weight }) => weight > 0 && ctx.registry.items.get(item)?.ammo?.calibre === mag.calibre,
  );
  if (fitting.length === 0) {
    return;
  }
  const choiceBounds = createWorldBounds();
  for (const { item } of fitting) {
    if (isAblated(ctx.withoutSources, 'item', item)) {
      continue;
    }
    const branch = createWorldBounds();
    addItemToBounds(branch, { type: item, count: mulCount(spec.count, load), origin: spec.origin });
    mergeWorldBounds(choiceBounds, branch, 'max');
  }
  mergeWorldBounds(target, choiceBounds, 'add');
};

const stackInstanceCount = (def: ItemDef, count: CountBound, perInstance: boolean): CountBound => {
  if (perInstance || count === 'unbounded' || count === 'overflow' || isZeroCount(count)) {
    return count;
  }
  const limit = itemStackLimit(def);
  if (limit <= 1) {
    return count;
  }
  const total = typeof count === 'bigint' ? count : BigInt(Math.round(count));
  const limitBig = BigInt(limit);
  return (total + limitBig - 1n) / limitBig;
};

/**
 * Adds every recursively default-fitted descendant created by `ItemFactory.create` for `itemId`
 * (without adding `itemId` itself, so callers avoid double-counting already extracted parents/direct slots).
 */
export const addFactoryFittedDescendantsToBounds = (
  ctx: LootExtractionContext,
  target: WorldBounds,
  opts: {
    readonly itemId: string;
    readonly count: CountBound;
    readonly origin: string;
    readonly perInstance?: boolean | undefined;
  },
): void => {
  const { itemId, count, origin, perInstance = false } = opts;
  if (isZeroCount(count)) {
    return;
  }
  const def = ctx.registry.items.get(itemId);
  if (!def) {
    return;
  }
  const instances = stackInstanceCount(def, count, perInstance);
  const childCounts = new Map<string, bigint>();
  if (ctx.fittedIndex) {
    addIndexedFactoryFittedChildren(ctx.fittedIndex, childCounts, itemId, 1n);
  } else {
    addFactoryFittedChildren(ctx.registry, childCounts, itemId, 1n);
  }
  for (const [childId, qty] of childCounts) {
    if (isAblated(ctx.withoutSources, 'item', childId)) {
      continue;
    }
    const childDef = ctx.registry.items.get(childId);
    if (!childDef) {
      continue;
    }
    const liquid = vesselInitialLiquid(childDef);
    addItemToBounds(target, {
      type: childId,
      count: mulCount(instances, qty),
      minCondition: 1,
      maxCondition: 1,
      mayBeEmpty: liquid.mayBeEmpty,
      filledLiquid: liquid.filledLiquid,
      maxCharge: defaultChargeOf(ctx.registry, childDef),
      origin,
    });
  }
};

const addDefaultAndAuthoredFittings = (
  ctx: LootExtractionContext,
  target: WorldBounds,
  def: ItemDef,
  opts: {
    readonly count: number;
    readonly fitted?: Readonly<Record<string, string>> | undefined;
    readonly chargeShare?: number | undefined;
    readonly origin: string;
  },
): Readonly<Record<string, string>> => {
  const merged: Record<string, string> = {};
  for (const entry of defaultFittedEntries(ctx.registry, def)) {
    merged[entry.slot] = entry.item;
  }
  for (const [slot, child] of Object.entries(opts.fitted ?? {})) {
    merged[slot] = child;
  }
  for (const childType of Object.values(merged)) {
    if (isAblated(ctx.withoutSources, 'item', childType)) {
      continue;
    }
    const childDef = ctx.registry.items.get(childType);
    if (!childDef) {
      continue;
    }
    const { maxCharge, maxRawCharge } = resolveRowCharge(
      ctx.registry,
      childDef,
      childDef.consumable ? opts.chargeShare : undefined,
    );
    const liquid = vesselInitialLiquid(childDef);
    addItemToBounds(target, {
      type: childType,
      count: opts.count,
      minCondition: 1,
      maxCondition: 1,
      mayBeEmpty: liquid.mayBeEmpty,
      filledLiquid: liquid.filledLiquid,
      maxCharge,
      maxRawCharge,
      origin: opts.origin,
    });
    addFactoryFittedDescendantsToBounds(ctx, target, {
      itemId: childType,
      count: opts.count,
      origin: opts.origin,
      perInstance: true,
    });
  }
  return merged;
};

const addPackageHolderBounds = (
  ctx: LootExtractionContext,
  target: WorldBounds,
  spec: { readonly holder: string; readonly count: number; readonly origin: string },
): void => {
  const { holder, count, origin } = spec;
  if (isAblated(ctx.withoutSources, 'item', holder)) {
    return;
  }
  const holderDef = ctx.registry.items.get(holder);
  const holderLiquid = holderDef ? vesselInitialLiquid(holderDef) : { mayBeEmpty: true };
  addItemToBounds(target, {
    type: holder,
    count,
    minCondition: 1,
    maxCondition: 1,
    mayBeEmpty: holderLiquid.mayBeEmpty,
    filledLiquid: holderLiquid.filledLiquid,
    maxCharge: holderDef ? defaultChargeOf(ctx.registry, holderDef) : undefined,
    origin,
  });
  addFactoryFittedDescendantsToBounds(ctx, target, { itemId: holder, count, origin });
};

export const addFixedLootItemBounds = (
  ctx: LootExtractionContext,
  target: WorldBounds,
  row: FixedLootItemDef,
  opts: { readonly context?: LootContext | undefined; readonly origin: string },
): void => {
  if (isAblated(ctx.withoutSources, 'item', row.item)) {
    return;
  }
  const def = ctx.registry.items.get(row.item);
  if (!def) {
    return;
  }
  if (
    opts.context &&
    !ctx.fixture &&
    placedTypeIssue(ctx.registry, row.item, opts.context, row.fitted ?? {}) !== undefined
  ) {
    return;
  }
  const count = row.count ?? 1;
  const condition = row.condition ?? 1;
  const holder = spawnHolder(ctx.registry, row.item, row.loose);
  let itemCount: CountBound = count;
  if (holder !== undefined) {
    const full = def.packaging!.count;
    const units = row.fill === undefined ? full : Math.max(1, Math.round(row.fill * full));
    addPackageHolderBounds(ctx, target, { holder, count, origin: opts.origin });
    itemCount = mulCount(count, units);
  }
  const liquid = vesselInitialLiquid(def, row.liquidContents);
  const { maxCharge, maxRawCharge } = resolveRowCharge(ctx.registry, def, row.charge);
  addItemToBounds(target, {
    type: row.item,
    count: itemCount,
    minCondition: condition,
    maxCondition: condition,
    mayBeEmpty: liquid.mayBeEmpty,
    filledLiquid: liquid.filledLiquid,
    maxCharge,
    maxRawCharge,
    origin: opts.origin,
  });
  for (const crafted of row.craftedLiquids ?? []) {
    addEmbeddedLiquidToBounds(target, row.item, crafted);
  }
  const mergedFitted = addDefaultAndAuthoredFittings(ctx, target, def, {
    count,
    fitted: row.fitted,
    chargeShare: row.charge,
    origin: opts.origin,
  });
  const magType = magazineSpec(ctx.registry, row.item) ? row.item : mergedFitted.magazine;
  if (magType) {
    addLoadedCartridges(ctx, target, {
      magType,
      count,
      authoredCartridge: row.cartridge,
      authoredLoad: row.load,
      odds: row.cartridgeOdds,
      origin: opts.origin,
    });
  }
};

const roundHundredth = (v: number): number => Math.round(v * 100) / 100;

const extractRolledEntryBounds = (
  ctx: LootExtractionContext,
  entry: NonNullable<ReturnType<Registry['loot']['get']>>['entries'][number],
  opts: {
    readonly context: LootContext;
    readonly odds?: readonly { readonly item: string; readonly weight: number }[] | undefined;
    readonly origin: string;
    readonly visiting: ReadonlySet<string>;
    readonly cycle?: { hit: boolean } | undefined;
  },
): WorldBounds => {
  if (entry.nothing || entry.weight <= 0) {
    return createWorldBounds();
  }
  if (entry.table !== undefined) {
    return extractLootTableBounds(ctx, entry.table, {
      context: opts.context,
      required: true,
      topLevel: false,
      origin: opts.origin,
      visiting: opts.visiting,
      cycle: opts.cycle,
    });
  }
  if (entry.item === undefined || isAblated(ctx.withoutSources, 'item', entry.item)) {
    return createWorldBounds();
  }
  const def = ctx.registry.items.get(entry.item);
  if (!def || lootTypeIssue(ctx.registry, entry.item, opts.context) !== undefined) {
    return createWorldBounds();
  }
  const branch = createWorldBounds();
  const maxCount = entry.count ? entry.count[1] : 1;
  const minCond = entry.condition ? roundHundredth(entry.condition[0]) : 1;
  const maxCond = entry.condition ? roundHundredth(entry.condition[1]) : 1;
  const holder = spawnHolder(ctx.registry, entry.item, entry.loose);
  let itemCount: CountBound = maxCount;
  if (holder !== undefined) {
    const full = def.packaging!.count;
    const units = entry.fill ? Math.max(1, Math.round(entry.fill[1] * full)) : full;
    addPackageHolderBounds(ctx, branch, { holder, count: maxCount, origin: opts.origin });
    itemCount = mulCount(maxCount, units);
  }
  const liquid = vesselInitialLiquid(def);
  addItemToBounds(branch, {
    type: entry.item,
    count: itemCount,
    minCondition: minCond,
    maxCondition: maxCond,
    mayBeEmpty: liquid.mayBeEmpty,
    filledLiquid: liquid.filledLiquid,
    maxCharge: defaultChargeOf(ctx.registry, def),
    origin: opts.origin,
  });
  const mergedFitted = addDefaultAndAuthoredFittings(ctx, branch, def, { count: maxCount, origin: opts.origin });
  const magType = magazineSpec(ctx.registry, entry.item) ? entry.item : mergedFitted.magazine;
  if (magType) {
    addLoadedCartridges(ctx, branch, { magType, count: maxCount, odds: opts.odds, origin: opts.origin });
  }
  return branch;
};

const resolveRolledOrigin = (tableId: string, origin: string, cached: boolean): string => {
  if (cached) {
    return `loot:${tableId}:rolled`;
  }
  return origin.endsWith(':rolled') ? origin : `${origin}:rolled`;
};

const computeLootTableBounds = (
  ctx: LootExtractionContext,
  table: NonNullable<ReturnType<Registry['loot']['get']>>,
  opts: {
    readonly context: LootContext;
    readonly rolledOrigin: string;
    readonly visiting: ReadonlySet<string>;
    readonly cycle: { hit: boolean };
  },
): WorldBounds => {
  const perRoll = createWorldBounds();
  for (const entry of table.entries) {
    const branch = extractRolledEntryBounds(ctx, entry, {
      context: opts.context,
      odds: table.cartridgeOdds,
      origin: opts.rolledOrigin,
      visiting: opts.visiting,
      cycle: opts.cycle,
    });
    mergeWorldBounds(perRoll, branch, 'max');
  }
  return scaleWorldBounds(perRoll, table.rolls[1]);
};

const lootTableSkipped = (opts: {
  readonly topLevel: boolean;
  readonly required: boolean;
  readonly context: LootContext;
}): boolean => opts.topLevel && !opts.required && (opts.context.abundance ?? 1) <= 0;

export const extractLootTableBounds = (
  ctx: LootExtractionContext,
  tableId: string,
  opts: {
    readonly context: LootContext;
    readonly required: boolean;
    readonly topLevel: boolean;
    readonly origin: string;
    readonly visiting?: ReadonlySet<string> | undefined;
    readonly cycle?: { hit: boolean } | undefined;
  },
): WorldBounds => {
  if (lootTableSkipped(opts)) {
    return createWorldBounds();
  }
  if (opts.visiting?.has(tableId)) {
    if (opts.cycle) {
      opts.cycle.hit = true;
    }
    return createWorldBounds();
  }
  const cacheKey = ctx.lootCache ? `${tableId}|${JSON.stringify(opts.context)}` : undefined;
  const cached = cacheKey ? ctx.lootCache!.get(cacheKey) : undefined;
  if (cached) {
    return cached;
  }
  const table = ctx.registry.loot.get(tableId);
  if (!table || table.rolls[1] <= 0) {
    return createWorldBounds();
  }
  const nextVisiting = new Set(opts.visiting ?? []);
  nextVisiting.add(tableId);
  const childCycle = { hit: false };
  const result = computeLootTableBounds(ctx, table, {
    context: opts.context,
    rolledOrigin: resolveRolledOrigin(tableId, opts.origin, Boolean(cacheKey)),
    visiting: nextVisiting,
    cycle: childCycle,
  });
  if (childCycle.hit && opts.cycle) {
    opts.cycle.hit = true;
  } else if (!childCycle.hit && cacheKey) {
    ctx.lootCache!.set(cacheKey, result);
  }
  return result;
};

export const addGroundSupplyBounds = (
  ctx: LootExtractionContext,
  target: WorldBounds,
  supply: GroundLootSupply,
  opts: { readonly context: LootContext; readonly origin: string },
): void => {
  if (supply.kind === 'empty') {
    return;
  }
  if (supply.kind === 'fixed') {
    for (const row of supply.items) {
      addFixedLootItemBounds(ctx, target, row, opts);
    }
    if (supply.table !== undefined) {
      const rolled = extractLootTableBounds(ctx, supply.table, {
        context: opts.context,
        required: true,
        topLevel: true,
        origin: opts.origin,
      });
      mergeWorldBounds(target, rolled, 'add');
    }
    return;
  }
  const rolled = extractLootTableBounds(ctx, supply.table, {
    context: opts.context,
    required: false,
    topLevel: true,
    origin: opts.origin,
  });
  mergeWorldBounds(target, rolled, 'add');
};

export const addPieceLootBounds = (
  ctx: LootExtractionContext,
  target: WorldBounds,
  piece: {
    readonly furniture: string;
    readonly loot?: string | undefined;
    readonly lootUsage?: LootContext['usage'] | undefined;
    readonly lootDepth?: LootDepth | undefined;
    readonly items?: readonly FixedLootItemDef[] | undefined;
  },
  opts: {
    readonly baseContext: LootContext;
    readonly override?: FixedLootOverrideDef | undefined;
    readonly origin: string;
  },
): void => {
  const def = ctx.registry.furniture.get(piece.furniture);
  const usage = opts.override?.lootUsage ?? piece.lootUsage ?? opts.baseContext.usage;
  const pieceContext = withLootDepth({ ...opts.baseContext, usage }, piece.lootDepth, opts.override?.lootTier);
  const items = [...(piece.items ?? []), ...(opts.override?.items ?? [])];
  const hasContainer = def?.container !== undefined;
  for (const row of items) {
    if (row.placement === 'surface' || hasContainer) {
      addFixedLootItemBounds(ctx, target, row, { context: pieceContext, origin: opts.origin });
    }
  }
  if (hasContainer && piece.loot !== undefined) {
    const hasRequired = items.some((i) => i.placement !== 'surface');
    const rolled = extractLootTableBounds(ctx, piece.loot, {
      context: pieceContext,
      required: hasRequired,
      topLevel: true,
      origin: opts.origin,
    });
    mergeWorldBounds(target, rolled, 'add');
  }
};

const evaluateKitEntryLight = (
  registry: Registry,
  entry: StartKitEntry,
  fittedChildren: ReadonlyMap<string, StartKitEntry>,
): boolean => {
  if (!entry.lit) {
    return false;
  }
  const factory = new ItemFactory();
  const item = factory.create(registry, entry.item, 1, { condition: entry.condition ?? 1 });
  if (entry.fill !== undefined) {
    setInitialFill(registry, item, entry.fill);
  }
  for (const slot of entry.emptySlots ?? []) {
    if (item.slots) {
      delete item.slots[slot];
    }
  }
  for (const [slot, child] of fittedChildren) {
    const childItem = factory.create(registry, child.item, 1, { condition: child.condition ?? 1 });
    if (child.fill !== undefined) {
      setInitialFill(registry, childItem, child.fill);
    }
    item.slots ??= {};
    item.slots[slot] = childItem;
  }
  return toggleLight(registry, item, 0) === undefined;
};

const kitEntryInitialLiquidAndCharge = (
  registry: Registry,
  entry: StartKitEntry,
  def: ItemDef,
): {
  readonly mayBeEmpty: boolean;
  readonly filledLiquid?:
    | { readonly liquid: string; readonly minVolume: number; readonly maxVolume: number }
    | undefined;
  readonly maxCharge?: number | undefined;
} => {
  if (entry.fill === undefined) {
    return { ...vesselInitialLiquid(def), maxCharge: defaultChargeOf(registry, def) };
  }
  const factory = new ItemFactory();
  const item = factory.create(registry, entry.item, 1, { condition: entry.condition ?? 1 });
  setInitialFill(registry, item, entry.fill);
  const liquid = vesselInitialLiquid(def, item.liquidContents);
  let maxCharge: number | undefined;
  if (def.consumable?.rechargeable) {
    maxCharge = batteryEnergy(registry, item);
  } else if (def.consumable) {
    maxCharge = consumableCharge(registry, item);
  } else if (def.igniter) {
    maxCharge = item.charges ?? def.igniter.capacity;
  }
  return { ...liquid, maxCharge };
};

const collectKitSlotOverrides = (kit: readonly StartKitEntry[]): Map<string, Map<string, StartKitEntry>> => {
  const byParent = new Map<string, Map<string, StartKitEntry>>();
  for (const entry of kit) {
    if (entry.destination.kind === 'slot') {
      const map = byParent.get(entry.destination.parent) ?? new Map<string, StartKitEntry>();
      map.set(entry.destination.slot, entry);
      byParent.set(entry.destination.parent, map);
    }
  }
  return byParent;
};

const addKitDefaultFittings = (
  ctx: LootExtractionContext,
  target: WorldBounds,
  def: ItemDef,
  opts: {
    readonly count: number;
    readonly emptied: ReadonlySet<string>;
    readonly children: ReadonlyMap<string, StartKitEntry>;
    readonly origin: string;
  },
): void => {
  for (const defFit of defaultFittedEntries(ctx.registry, def)) {
    if (
      opts.emptied.has(defFit.slot) ||
      opts.children.has(defFit.slot) ||
      isAblated(ctx.withoutSources, 'item', defFit.item)
    ) {
      continue;
    }
    const childDef = ctx.registry.items.get(defFit.item);
    if (!childDef) {
      continue;
    }
    const liq = vesselInitialLiquid(childDef);
    addItemToBounds(target, {
      type: defFit.item,
      count: opts.count,
      minCondition: 1,
      maxCondition: 1,
      mayBeEmpty: liq.mayBeEmpty,
      filledLiquid: liq.filledLiquid,
      maxCharge: defaultChargeOf(ctx.registry, childDef),
      origin: opts.origin,
    });
    addFactoryFittedDescendantsToBounds(ctx, target, {
      itemId: defFit.item,
      count: opts.count,
      origin: opts.origin,
      perInstance: true,
    });
  }
};

const addKitEntryAmmo = (
  ctx: LootExtractionContext,
  target: WorldBounds,
  entry: StartKitEntry,
  opts: { readonly count: number; readonly origin: string },
): void => {
  for (const cart of [...(entry.cartridges ?? []), ...(entry.tube ?? [])]) {
    if (!isAblated(ctx.withoutSources, 'item', cart)) {
      addItemToBounds(target, { type: cart, count: opts.count, origin: opts.origin });
    }
  }
  for (const chamber of entry.cylinder?.chambers ?? []) {
    if (chamber.state === 'round' && !isAblated(ctx.withoutSources, 'item', chamber.roundType)) {
      addItemToBounds(target, { type: chamber.roundType, count: opts.count, origin: opts.origin });
    }
  }
};

const addStartKitEntry = (
  ctx: LootExtractionContext,
  target: WorldBounds,
  entry: StartKitEntry,
  opts: {
    readonly slotOverrides: ReadonlyMap<string, ReadonlyMap<string, StartKitEntry>>;
    readonly origin: string;
  },
): void => {
  if (isAblated(ctx.withoutSources, 'item', entry.item)) {
    return;
  }
  const def = ctx.registry.items.get(entry.item);
  if (!def) {
    return;
  }
  const count = entry.count ?? 1;
  const cond = entry.condition ?? 1;
  const state = kitEntryInitialLiquidAndCharge(ctx.registry, entry, def);
  addItemToBounds(target, {
    type: entry.item,
    count,
    minCondition: cond,
    maxCondition: cond,
    mayBeEmpty: state.mayBeEmpty,
    filledLiquid: state.filledLiquid,
    maxCharge: state.maxCharge,
    origin: opts.origin,
  });
  const children = opts.slotOverrides.get(entry.id) ?? new Map<string, StartKitEntry>();
  if (evaluateKitEntryLight(ctx.registry, entry, children)) {
    target.litLights.add(entry.item);
  }
  addKitDefaultFittings(ctx, target, def, {
    count,
    emptied: new Set(entry.emptySlots ?? []),
    children,
    origin: opts.origin,
  });
  addKitEntryAmmo(ctx, target, entry, { count, origin: opts.origin });
};

export const addStartKitBounds = (
  ctx: LootExtractionContext,
  target: WorldBounds,
  start: StartDef,
  blocksAtCell?: (cell: Vec3) => readonly string[],
): void => {
  const origin = `starts:${start.id}`;
  const slotOverrides = collectKitSlotOverrides(start.kit);
  for (const entry of start.kit) {
    addStartKitEntry(ctx, target, entry, { slotOverrides, origin });
  }
  for (const fire of start.fires ?? []) {
    for (const blockId of blocksAtCell?.(fire.cell) ?? []) {
      target.startFireStrengthByBlock.set(
        blockId,
        Math.max(target.startFireStrengthByBlock.get(blockId) ?? 0, fire.strength),
      );
    }
  }
  for (const dmg of start.blockDamage ?? []) {
    for (const blockId of blocksAtCell?.(dmg.cell) ?? []) {
      target.blockDamagePoints.set(blockId, Math.max(target.blockDamagePoints.get(blockId) ?? 0, dmg.damage));
    }
  }
};
