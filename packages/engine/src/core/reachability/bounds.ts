// Exact upper- and lower-bound algebra for world-source extraction.

import { compareCodeUnits } from '../codeUnitOrder.ts';
import type { Rational } from '../exactLinear.ts';
import type { HandSet } from '../vehicleState.ts';
import type { Threshold } from './contract.ts';
import { meetsThreshold } from './contract.ts';

/** Non-negative integer upper/lower count, or `'unbounded'` ("none established", never defaulted to 1). */
export type CountBound = number | 'unbounded';

export const isUnbounded = (value: CountBound): value is 'unbounded' => value === 'unbounded';

export const addCount = (a: CountBound, b: CountBound): CountBound => {
  if (a === 'unbounded' || b === 'unbounded') {
    return 'unbounded';
  }
  const sum = a + b;
  return Number.isSafeInteger(sum) ? sum : 'unbounded';
};

export const maxCount = (a: CountBound, b: CountBound): CountBound => {
  if (a === 'unbounded' || b === 'unbounded') {
    return 'unbounded';
  }
  return a >= b ? a : b;
};

export const minCount = (a: CountBound, b: CountBound): CountBound => {
  if (a === 'unbounded') {
    return b;
  }
  if (b === 'unbounded') {
    return a;
  }
  return a <= b ? a : b;
};

export const mulCount = (value: CountBound, factor: CountBound): CountBound => {
  if (value === 0 || factor === 0) {
    return 0;
  }
  if (value === 'unbounded' || factor === 'unbounded') {
    return 'unbounded';
  }
  const product = value * factor;
  return Number.isSafeInteger(product) ? product : 'unbounded';
};

export const capCount = (value: CountBound, cap: CountBound): CountBound => minCount(value, cap);

export const countToRational = (value: CountBound): Rational | undefined =>
  value === 'unbounded' ? undefined : { num: BigInt(Math.round(value)), den: 1n };

export const isAblated = (
  withoutSources: ReadonlySet<string> | undefined,
  kind: 'item' | 'furniture' | 'block' | 'recipe' | 'source',
  id: string,
): boolean => {
  if (!withoutSources || withoutSources.size === 0) {
    return false;
  }
  return withoutSources.has(id) || withoutSources.has(`${kind}:${id}`);
};

export interface ItemSourceBound {
  count: CountBound;
  usableCount: CountBound;
  minCondition: number;
  maxCondition: number;
  emptyCount: CountBound;
  filledCount: CountBound;
  /** Smallest positive initial fill per liquid carried in a copy of this vessel type. */
  readonly minFillByLiquid: Map<string, number>;
  /** Maximum initial charge (in item's charge units) observed across sources of this type. */
  maxCharge: number | undefined;
  /** Per-condition-band counts `(condition, count)` for exact threshold aggregation. */
  readonly conditionBands: Map<number, CountBound>;
  readonly origins: Set<string>;
}

export interface PlacedPieceBound {
  count: CountBound;
  removableCount: CountBound;
  nonEssentialCount: CountBound;
  maxWear: number;
  readonly locks: Set<string>;
  readonly lockedLocks: Set<string>;
  readonly boardings: Map<string, CountBound>;
  readonly spillDamageKinds: Set<string>;
  readonly origins: Set<string>;
}

export interface VehiclePlacementSpec extends HandSet {
  readonly blueprint: string;
  readonly state?: string | undefined;
}

export interface AuthoredPowerDeviceRecord {
  readonly id: string;
  readonly furniture: string;
  readonly grid: string;
  readonly unwired: boolean;
  readonly stored: number | undefined;
  readonly wear?: number | undefined;
  readonly fixed?: boolean | undefined;
  readonly origin: string;
}

export interface PowerSiteBounds {
  readonly authoredDevices: Map<string, AuthoredPowerDeviceRecord>;
  readonly wiredGrids: Set<string>;
  readonly hasWiredRegion: boolean;
}

export interface EmbeddedLiquidEntry {
  readonly liquid: string;
  readonly volumeMicrolitres: number;
}

export interface WorldBounds {
  readonly items: Map<string, ItemSourceBound>;
  readonly liquids: Map<string, CountBound>;
  readonly drawableLiquids: Set<string>;
  readonly embeddedLiquids: Map<string, EmbeddedLiquidEntry[]>;
  readonly placed: Map<string, PlacedPieceBound>;
  readonly blocks: Map<string, CountBound>;
  readonly actors: Map<string, CountBound>;
  readonly actorOutfitMixes: Map<string, Set<string>>;
  readonly vehicles: Map<string, { readonly spec: VehiclePlacementSpec; count: CountBound }>;
  readonly litLights: Set<string>;
  readonly startFireStrengthByBlock: Map<string, number>;
  readonly blockDamagePoints: Map<string, number>;
  readonly power: PowerSiteBounds;
  readonly unboundedReasons: Map<string, string>;
}

export const createWorldBounds = (): WorldBounds => ({
  items: new Map(),
  liquids: new Map(),
  drawableLiquids: new Set(),
  embeddedLiquids: new Map(),
  placed: new Map(),
  blocks: new Map(),
  actors: new Map(),
  actorOutfitMixes: new Map(),
  vehicles: new Map(),
  litLights: new Set(),
  startFireStrengthByBlock: new Map(),
  blockDamagePoints: new Map(),
  power: { authoredDevices: new Map(), wiredGrids: new Set(), hasWiredRegion: false },
  unboundedReasons: new Map(),
});

export interface ItemAddition {
  readonly type: string;
  readonly count: CountBound;
  readonly minCondition?: number | undefined;
  readonly maxCondition?: number | undefined;
  readonly mayBeEmpty?: boolean | undefined;
  readonly filledLiquid?:
    | { readonly liquid: string; readonly minVolume: number; readonly maxVolume: number }
    | undefined;
  readonly maxCharge?: number | undefined;
  readonly origin: string;
}

const mergeConditionBand = (
  bands: Map<number, CountBound>,
  cond: number,
  count: CountBound,
  op: 'add' | 'max',
): void => {
  const prev = bands.get(cond) ?? 0;
  bands.set(cond, op === 'add' ? addCount(prev, count) : maxCount(prev, count));
};

const ensureItemBound = (target: WorldBounds, add: ItemAddition, minCond: number, maxCond: number): ItemSourceBound => {
  let entry = target.items.get(add.type);
  if (!entry) {
    entry = {
      count: 0,
      usableCount: 0,
      minCondition: minCond,
      maxCondition: maxCond,
      emptyCount: 0,
      filledCount: 0,
      minFillByLiquid: new Map(),
      maxCharge: add.maxCharge,
      conditionBands: new Map(),
      origins: new Set(),
    };
    target.items.set(add.type, entry);
  }
  return entry;
};

const applyFilledLiquidAddition = (target: WorldBounds, entry: ItemSourceBound, add: ItemAddition): void => {
  const fl = add.filledLiquid;
  if (!fl || fl.maxVolume <= 0) {
    return;
  }
  if (fl.minVolume > 0) {
    const prevMin = entry.minFillByLiquid.get(fl.liquid);
    entry.minFillByLiquid.set(fl.liquid, prevMin === undefined ? fl.minVolume : Math.min(prevMin, fl.minVolume));
  }
  const vol = mulCount(add.count, fl.maxVolume);
  target.liquids.set(fl.liquid, addCount(target.liquids.get(fl.liquid) ?? 0, vol));
  target.drawableLiquids.add(fl.liquid);
};

export const addItemToBounds = (target: WorldBounds, add: ItemAddition): void => {
  if (add.count === 0) {
    return;
  }
  const minCond = add.minCondition ?? 1;
  const maxCond = add.maxCondition ?? minCond;
  const entry = ensureItemBound(target, add, minCond, maxCond);
  entry.count = addCount(entry.count, add.count);
  entry.usableCount = addCount(entry.usableCount, maxCond > 0 ? add.count : 0);
  entry.minCondition = Math.min(entry.minCondition, minCond);
  entry.maxCondition = Math.max(entry.maxCondition, maxCond);
  entry.emptyCount = addCount(entry.emptyCount, add.mayBeEmpty === false ? 0 : add.count);
  entry.filledCount = addCount(entry.filledCount, add.filledLiquid && add.filledLiquid.maxVolume > 0 ? add.count : 0);
  if (add.maxCharge !== undefined) {
    entry.maxCharge = entry.maxCharge === undefined ? add.maxCharge : Math.max(entry.maxCharge, add.maxCharge);
  }
  mergeConditionBand(entry.conditionBands, maxCond, add.count, 'add');
  entry.origins.add(add.origin);
  applyFilledLiquidAddition(target, entry, add);
  if (add.count === 'unbounded') {
    target.unboundedReasons.set(`item:${add.type}`, add.origin);
  }
};

export const countMeetingThreshold = (entry: ItemSourceBound, threshold: Threshold): CountBound => {
  if (threshold.value === 0 && !threshold.strict) {
    return entry.count;
  }
  let total: CountBound = 0;
  for (const [cond, cnt] of entry.conditionBands) {
    if (meetsThreshold(cond, threshold)) {
      total = addCount(total, cnt);
    }
  }
  return total;
};

export const addLiquidToBounds = (target: WorldBounds, liquid: string, volume: CountBound, drawable: boolean): void => {
  if (volume === 0) {
    return;
  }
  target.liquids.set(liquid, addCount(target.liquids.get(liquid) ?? 0, volume));
  if (drawable) {
    target.drawableLiquids.add(liquid);
  }
};

export const addEmbeddedLiquidToBounds = (target: WorldBounds, item: string, entry: EmbeddedLiquidEntry): void => {
  const list = target.embeddedLiquids.get(item) ?? [];
  if (!list.some((e) => e.liquid === entry.liquid && e.volumeMicrolitres === entry.volumeMicrolitres)) {
    list.push(entry);
    target.embeddedLiquids.set(item, list);
  }
};

export const addPlacedToBounds = (
  target: WorldBounds,
  input: {
    readonly furniture: string;
    readonly count: CountBound;
    readonly removable: boolean;
    readonly nonEssential: boolean;
    readonly wear?: number | undefined;
    readonly lockId?: string | undefined;
    readonly lockedLockId?: string | undefined;
    readonly boardingType?: string | undefined;
    readonly spillDamageKind?: string | undefined;
    readonly origin: string;
  },
): void => {
  if (input.count === 0) {
    return;
  }
  let entry = target.placed.get(input.furniture);
  if (!entry) {
    entry = {
      count: 0,
      removableCount: 0,
      nonEssentialCount: 0,
      maxWear: 0,
      locks: new Set(),
      lockedLocks: new Set(),
      boardings: new Map(),
      spillDamageKinds: new Set(),
      origins: new Set(),
    };
    target.placed.set(input.furniture, entry);
  }
  entry.count = addCount(entry.count, input.count);
  if (input.removable) {
    entry.removableCount = addCount(entry.removableCount, input.count);
  }
  if (input.nonEssential) {
    entry.nonEssentialCount = addCount(entry.nonEssentialCount, input.count);
  }
  if (input.wear !== undefined && input.wear > entry.maxWear) {
    entry.maxWear = input.wear;
  }
  if (input.lockId) {
    entry.locks.add(input.lockId);
  }
  if (input.lockedLockId) {
    entry.lockedLocks.add(input.lockedLockId);
  }
  if (input.boardingType) {
    entry.boardings.set(input.boardingType, addCount(entry.boardings.get(input.boardingType) ?? 0, input.count));
  }
  if (input.spillDamageKind) {
    entry.spillDamageKinds.add(input.spillDamageKind);
  }
  entry.origins.add(input.origin);
};

export const addBlockToBounds = (target: WorldBounds, blockId: string, count: CountBound, origin: string): void => {
  if (count === 0) {
    return;
  }
  const next = addCount(target.blocks.get(blockId) ?? 0, count);
  target.blocks.set(blockId, next);
  if (next === 'unbounded') {
    target.unboundedReasons.set(`block:${blockId}`, origin);
  }
};

export const addActorToBounds = (
  target: WorldBounds,
  actorType: string,
  count: CountBound,
  outfitMix?: string,
): void => {
  if (count === 0) {
    return;
  }
  target.actors.set(actorType, addCount(target.actors.get(actorType) ?? 0, count));
  if (outfitMix) {
    const mixes = target.actorOutfitMixes.get(actorType) ?? new Set<string>();
    mixes.add(outfitMix);
    target.actorOutfitMixes.set(actorType, mixes);
  }
};

export const vehicleSpecKey = (spec: VehiclePlacementSpec): string =>
  JSON.stringify([
    spec.blueprint,
    spec.state ?? '',
    [...(spec.removed ?? [])].sort(),
    Object.entries(spec.wear ?? {}).sort(([a], [b]) => compareCodeUnits(a, b)),
    Object.entries(spec.liquids ?? {}).sort(([a], [b]) => compareCodeUnits(a, b)),
    Object.entries(spec.charge ?? {}).sort(([a], [b]) => compareCodeUnits(a, b)),
    [...(spec.open ?? [])].sort(),
  ]);

export const addVehicleToBounds = (target: WorldBounds, spec: VehiclePlacementSpec, count: CountBound): void => {
  if (count === 0) {
    return;
  }
  const key = vehicleSpecKey(spec);
  const existing = target.vehicles.get(key);
  if (existing) {
    existing.count = addCount(existing.count, count);
  } else {
    target.vehicles.set(key, { spec, count });
  }
};

const combineItemBound = (dst: ItemSourceBound, src: ItemSourceBound, op: 'add' | 'max'): void => {
  const combine = op === 'add' ? addCount : maxCount;
  dst.count = combine(dst.count, src.count);
  dst.usableCount = combine(dst.usableCount, src.usableCount);
  dst.minCondition = Math.min(dst.minCondition, src.minCondition);
  dst.maxCondition = Math.max(dst.maxCondition, src.maxCondition);
  dst.emptyCount = combine(dst.emptyCount, src.emptyCount);
  dst.filledCount = combine(dst.filledCount, src.filledCount);
  if (src.maxCharge !== undefined) {
    dst.maxCharge = dst.maxCharge === undefined ? src.maxCharge : Math.max(dst.maxCharge, src.maxCharge);
  }
  for (const [liq, minVol] of src.minFillByLiquid) {
    const prev = dst.minFillByLiquid.get(liq);
    dst.minFillByLiquid.set(liq, prev === undefined ? minVol : Math.min(prev, minVol));
  }
  for (const [cond, cnt] of src.conditionBands) {
    mergeConditionBand(dst.conditionBands, cond, cnt, op);
  }
  for (const o of src.origins) {
    dst.origins.add(o);
  }
};

const cloneItemBound = (src: ItemSourceBound, factor: CountBound): ItemSourceBound => ({
  count: mulCount(src.count, factor),
  usableCount: mulCount(src.usableCount, factor),
  minCondition: src.minCondition,
  maxCondition: src.maxCondition,
  emptyCount: mulCount(src.emptyCount, factor),
  filledCount: mulCount(src.filledCount, factor),
  minFillByLiquid: new Map(src.minFillByLiquid),
  maxCharge: src.maxCharge,
  conditionBands: new Map([...src.conditionBands].map(([c, n]) => [c, mulCount(n, factor)])),
  origins: new Set(src.origins),
});

const combinePlacedBound = (dst: PlacedPieceBound, src: PlacedPieceBound, op: 'add' | 'max'): void => {
  const combine = op === 'add' ? addCount : maxCount;
  dst.count = combine(dst.count, src.count);
  dst.removableCount = combine(dst.removableCount, src.removableCount);
  dst.nonEssentialCount = combine(dst.nonEssentialCount, src.nonEssentialCount);
  dst.maxWear = Math.max(dst.maxWear, src.maxWear);
  for (const l of src.locks) {
    dst.locks.add(l);
  }
  for (const l of src.lockedLocks) {
    dst.lockedLocks.add(l);
  }
  for (const [b, cnt] of src.boardings) {
    dst.boardings.set(b, combine(dst.boardings.get(b) ?? 0, cnt));
  }
  for (const k of src.spillDamageKinds) {
    dst.spillDamageKinds.add(k);
  }
  for (const o of src.origins) {
    dst.origins.add(o);
  }
};

const clonePlacedBound = (src: PlacedPieceBound, factor: CountBound): PlacedPieceBound => ({
  count: mulCount(src.count, factor),
  removableCount: mulCount(src.removableCount, factor),
  nonEssentialCount: mulCount(src.nonEssentialCount, factor),
  maxWear: src.maxWear,
  locks: new Set(src.locks),
  lockedLocks: new Set(src.lockedLocks),
  boardings: new Map([...src.boardings].map(([b, n]) => [b, mulCount(n, factor)])),
  spillDamageKinds: new Set(src.spillDamageKinds),
  origins: new Set(src.origins),
});

const mergeMapMaxNumber = (dst: Map<string, number>, src: ReadonlyMap<string, number>): void => {
  for (const [k, v] of src) {
    dst.set(k, Math.max(dst.get(k) ?? 0, v));
  }
};

const mergeSetMap = (dst: Map<string, Set<string>>, src: ReadonlyMap<string, ReadonlySet<string>>): void => {
  for (const [k, set] of src) {
    const existing = dst.get(k) ?? new Set<string>();
    for (const v of set) {
      existing.add(v);
    }
    dst.set(k, existing);
  }
};

const mergeAuxiliaryBounds = (dst: WorldBounds, src: WorldBounds): void => {
  for (const liq of src.drawableLiquids) {
    dst.drawableLiquids.add(liq);
  }
  for (const [item, list] of src.embeddedLiquids) {
    for (const entry of list) {
      addEmbeddedLiquidToBounds(dst, item, entry);
    }
  }
  mergeSetMap(dst.actorOutfitMixes, src.actorOutfitMixes);
  for (const light of src.litLights) {
    dst.litLights.add(light);
  }
  mergeMapMaxNumber(dst.startFireStrengthByBlock, src.startFireStrengthByBlock);
  mergeMapMaxNumber(dst.blockDamagePoints, src.blockDamagePoints);
  for (const [id, dev] of src.power.authoredDevices) {
    dst.power.authoredDevices.set(id, dev);
  }
  for (const grid of src.power.wiredGrids) {
    dst.power.wiredGrids.add(grid);
  }
  if (src.power.hasWiredRegion) {
    (dst.power as { hasWiredRegion: boolean }).hasWiredRegion = true;
  }
  for (const [k, reason] of src.unboundedReasons) {
    if (!dst.unboundedReasons.has(k)) {
      dst.unboundedReasons.set(k, reason);
    }
  }
};

const mergeCountMap = (dst: Map<string, CountBound>, src: ReadonlyMap<string, CountBound>, op: 'add' | 'max'): void => {
  const combine = op === 'add' ? addCount : maxCount;
  for (const [k, v] of src) {
    dst.set(k, combine(dst.get(k) ?? 0, v));
  }
};

export const mergeWorldBounds = (dst: WorldBounds, src: WorldBounds, op: 'add' | 'max'): void => {
  const combine = op === 'add' ? addCount : maxCount;
  for (const [type, item] of src.items) {
    const existing = dst.items.get(type);
    if (existing) {
      combineItemBound(existing, item, op);
    } else {
      dst.items.set(type, cloneItemBound(item, 1));
    }
  }
  for (const [furn, placed] of src.placed) {
    const existing = dst.placed.get(furn);
    if (existing) {
      combinePlacedBound(existing, placed, op);
    } else {
      dst.placed.set(furn, clonePlacedBound(placed, 1));
    }
  }
  mergeCountMap(dst.liquids, src.liquids, op);
  mergeCountMap(dst.blocks, src.blocks, op);
  mergeCountMap(dst.actors, src.actors, op);
  for (const [key, entry] of src.vehicles) {
    const existing = dst.vehicles.get(key);
    if (existing) {
      existing.count = combine(existing.count, entry.count);
    } else {
      dst.vehicles.set(key, { spec: entry.spec, count: entry.count });
    }
  }
  mergeAuxiliaryBounds(dst, src);
};

export const scaleWorldBounds = (src: WorldBounds, factor: CountBound): WorldBounds => {
  const out = createWorldBounds();
  if (factor === 0) {
    return out;
  }
  for (const [type, item] of src.items) {
    out.items.set(type, cloneItemBound(item, factor));
  }
  for (const [liq, vol] of src.liquids) {
    out.liquids.set(liq, mulCount(vol, factor));
  }
  for (const [furn, placed] of src.placed) {
    out.placed.set(furn, clonePlacedBound(placed, factor));
  }
  for (const [block, cnt] of src.blocks) {
    out.blocks.set(block, mulCount(cnt, factor));
  }
  for (const [actor, cnt] of src.actors) {
    out.actors.set(actor, mulCount(cnt, factor));
  }
  for (const [key, entry] of src.vehicles) {
    out.vehicles.set(key, { spec: entry.spec, count: mulCount(entry.count, factor) });
  }
  mergeAuxiliaryBounds(out, src);
  return out;
};

/**
 * Exact per-stock upper bound over at most `draws` picks from a pool of weighted/quota choices.
 * Every row with `atLeast > 0` contributes its forced copies even when `weight === 0` (`fillWithQuotas`).
 */
export interface PoolChoiceBound {
  readonly weight: number;
  readonly atLeast: number;
  readonly atMost: number | undefined;
  readonly bounds: WorldBounds;
}

const greedyTopUp = (
  remainingSlots: number,
  weighted: readonly { readonly rem: number; readonly value: CountBound }[],
): CountBound => {
  if (remainingSlots <= 0) {
    return 0;
  }
  const sorted = [...weighted].sort((a, b) => {
    if (a.value === 'unbounded' && b.value === 'unbounded') {
      return 0;
    }
    if (a.value === 'unbounded') {
      return -1;
    }
    if (b.value === 'unbounded') {
      return 1;
    }
    return b.value - a.value;
  });
  let slots = remainingSlots;
  let total: CountBound = 0;
  for (const row of sorted) {
    const take = Math.min(slots, row.rem);
    if (take > 0) {
      total = addCount(total, mulCount(row.value, take));
      slots -= take;
    }
    if (slots <= 0) {
      break;
    }
  }
  return total;
};

const poolScalarBound = (
  active: readonly PoolChoiceBound[],
  draws: number,
  remSlots: number,
  getter: (b: WorldBounds) => CountBound,
): CountBound => {
  let base: CountBound = 0;
  const weighted: { rem: number; value: CountBound }[] = [];
  for (const c of active) {
    const val = getter(c.bounds);
    const forced = Math.min(draws, c.atLeast);
    if (forced > 0 && val !== 0) {
      base = addCount(base, mulCount(val, forced));
    }
    if (c.weight > 0 && val !== 0) {
      const cap = c.atMost === undefined ? draws : Math.min(draws, c.atMost);
      const rem = Math.max(0, cap - c.atLeast);
      if (rem > 0) {
        weighted.push({ rem, value: val });
      }
    }
  }
  return addCount(base, greedyTopUp(remSlots, weighted));
};

const combinePoolScalarMap = (
  choices: readonly PoolChoiceBound[],
  draws: number,
  readMap: (b: WorldBounds) => ReadonlyMap<string, CountBound>,
): Map<string, CountBound> => {
  const keys = new Set<string>();
  for (const c of choices) {
    for (const k of readMap(c.bounds).keys()) {
      keys.add(k);
    }
  }
  const remSlots = Math.max(0, draws - choices.reduce((sum, c) => sum + c.atLeast, 0));
  const out = new Map<string, CountBound>();
  for (const k of keys) {
    const total = poolScalarBound(choices, draws, remSlots, (b) => readMap(b).get(k) ?? 0);
    if (total !== 0) {
      out.set(k, total);
    }
  }
  return out;
};

const foldPoolItemMetadata = (
  acc: {
    minCondition: number;
    maxCondition: number;
    maxCharge: number | undefined;
    readonly minFillByLiquid: Map<string, number>;
    readonly condKeys: Set<number>;
    readonly origins: Set<string>;
  },
  it: ItemSourceBound,
): void => {
  acc.minCondition = Math.min(acc.minCondition, it.minCondition);
  acc.maxCondition = Math.max(acc.maxCondition, it.maxCondition);
  if (it.maxCharge !== undefined) {
    acc.maxCharge = acc.maxCharge === undefined ? it.maxCharge : Math.max(acc.maxCharge, it.maxCharge);
  }
  for (const [l, v] of it.minFillByLiquid) {
    const prev = acc.minFillByLiquid.get(l);
    acc.minFillByLiquid.set(l, prev === undefined ? v : Math.min(prev, v));
  }
  for (const cond of it.conditionBands.keys()) {
    acc.condKeys.add(cond);
  }
  for (const o of it.origins) {
    acc.origins.add(o);
  }
};

const aggregatePoolItem = (
  active: readonly PoolChoiceBound[],
  type: string,
  scalar: (getter: (b: WorldBounds) => CountBound) => CountBound,
): ItemSourceBound | undefined => {
  const count = scalar((b) => b.items.get(type)?.count ?? 0);
  if (count === 0) {
    return undefined;
  }
  const acc = {
    minCondition: 1,
    maxCondition: 0,
    maxCharge: undefined as number | undefined,
    minFillByLiquid: new Map<string, number>(),
    condKeys: new Set<number>(),
    origins: new Set<string>(),
  };
  for (const c of active) {
    const it = c.bounds.items.get(type);
    if (it) {
      foldPoolItemMetadata(acc, it);
    }
  }
  const conditionBands = new Map<number, CountBound>();
  for (const cond of acc.condKeys) {
    conditionBands.set(
      cond,
      scalar((b) => b.items.get(type)?.conditionBands.get(cond) ?? 0),
    );
  }
  return {
    count,
    usableCount: scalar((b) => b.items.get(type)?.usableCount ?? 0),
    minCondition: acc.minCondition,
    maxCondition: acc.maxCondition,
    emptyCount: scalar((b) => b.items.get(type)?.emptyCount ?? 0),
    filledCount: scalar((b) => b.items.get(type)?.filledCount ?? 0),
    minFillByLiquid: acc.minFillByLiquid,
    maxCharge: acc.maxCharge,
    conditionBands,
    origins: acc.origins,
  };
};

const aggregatePoolPlaced = (
  active: readonly PoolChoiceBound[],
  furn: string,
  scalar: (getter: (b: WorldBounds) => CountBound) => CountBound,
): PlacedPieceBound | undefined => {
  const count = scalar((b) => b.placed.get(furn)?.count ?? 0);
  if (count === 0) {
    return undefined;
  }
  let maxWear = 0;
  const locks = new Set<string>();
  const lockedLocks = new Set<string>();
  const boardingKeys = new Set<string>();
  const spillDamageKinds = new Set<string>();
  const origins = new Set<string>();
  for (const c of active) {
    const p = c.bounds.placed.get(furn);
    if (!p) {
      continue;
    }
    maxWear = Math.max(maxWear, p.maxWear);
    for (const l of p.locks) {
      locks.add(l);
    }
    for (const l of p.lockedLocks) {
      lockedLocks.add(l);
    }
    for (const bk of p.boardings.keys()) {
      boardingKeys.add(bk);
    }
    for (const sk of p.spillDamageKinds) {
      spillDamageKinds.add(sk);
    }
    for (const o of p.origins) {
      origins.add(o);
    }
  }
  const boardings = new Map<string, CountBound>();
  for (const bk of boardingKeys) {
    boardings.set(
      bk,
      scalar((b) => b.placed.get(furn)?.boardings.get(bk) ?? 0),
    );
  }
  return {
    count,
    removableCount: scalar((b) => b.placed.get(furn)?.removableCount ?? 0),
    nonEssentialCount: scalar((b) => b.placed.get(furn)?.nonEssentialCount ?? 0),
    maxWear,
    locks,
    lockedLocks,
    boardings,
    spillDamageKinds,
    origins,
  };
};

const collectPoolChoiceKeys = (
  active: readonly PoolChoiceBound[],
  out: WorldBounds,
): {
  readonly itemKeys: Set<string>;
  readonly placedKeys: Set<string>;
  readonly vehicleKeys: Map<string, VehiclePlacementSpec>;
} => {
  const itemKeys = new Set<string>();
  const placedKeys = new Set<string>();
  const vehicleKeys = new Map<string, VehiclePlacementSpec>();
  for (const c of active) {
    mergeAuxiliaryBounds(out, c.bounds);
    for (const k of c.bounds.items.keys()) {
      itemKeys.add(k);
    }
    for (const k of c.bounds.placed.keys()) {
      placedKeys.add(k);
    }
    for (const [k, v] of c.bounds.vehicles) {
      vehicleKeys.set(k, v.spec);
    }
  }
  return { itemKeys, placedKeys, vehicleKeys };
};

export const boundPoolDraws = (choices: readonly PoolChoiceBound[], draws: number): WorldBounds => {
  const out = createWorldBounds();
  if (draws <= 0 || choices.length === 0) {
    return out;
  }
  const active = choices.filter((c) => (c.weight > 0 && c.atMost !== 0) || c.atLeast > 0);
  if (active.length === 0) {
    return out;
  }
  const remSlots = Math.max(0, draws - active.reduce((sum, c) => sum + c.atLeast, 0));
  const { itemKeys, placedKeys, vehicleKeys } = collectPoolChoiceKeys(active, out);
  const scalar = (getter: (b: WorldBounds) => CountBound): CountBound =>
    poolScalarBound(active, draws, remSlots, getter);
  for (const type of itemKeys) {
    const item = aggregatePoolItem(active, type, scalar);
    if (item) {
      out.items.set(type, item);
    }
  }
  for (const furn of placedKeys) {
    const placed = aggregatePoolPlaced(active, furn, scalar);
    if (placed) {
      out.placed.set(furn, placed);
    }
  }
  mergeCountMap(
    out.liquids,
    combinePoolScalarMap(active, draws, (b) => b.liquids),
    'add',
  );
  mergeCountMap(
    out.blocks,
    combinePoolScalarMap(active, draws, (b) => b.blocks),
    'add',
  );
  mergeCountMap(
    out.actors,
    combinePoolScalarMap(active, draws, (b) => b.actors),
    'add',
  );
  for (const [key, spec] of vehicleKeys) {
    const count = scalar((b) => b.vehicles.get(key)?.count ?? 0);
    if (count !== 0) {
      out.vehicles.set(key, { spec, count });
    }
  }
  return out;
};
