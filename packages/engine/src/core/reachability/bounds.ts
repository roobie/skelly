// Exact upper- and lower-bound algebra for world-source extraction.

import { compareCodeUnits } from '../codeUnitOrder.ts';
import { bitLength, type Rational } from '../exactLinear.ts';
import type { HandSet } from '../vehicleState.ts';
import type { Threshold } from './contract.ts';
import { meetsThreshold } from './contract.ts';

/** Matches `DEFAULT_BALANCE_LIMITS.maxBigIntBits`; finite counts past this report `reachability-internal`. */
export const MAX_COUNT_BITS = 8192;
const MAX_SAFE_BIGINT = BigInt(Number.MAX_SAFE_INTEGER);

/** Non-negative exact integer count (`number` up to `MAX_SAFE_INTEGER`, `bigint` up to `MAX_COUNT_BITS`), `'unbounded'`, or `'overflow'`. */
export type CountBound = number | bigint | 'unbounded' | 'overflow';

export const isZeroCount = (value: CountBound): boolean => value === 0 || value === 0n;

const toBigIntFinite = (value: number | bigint): bigint | 'overflow' => {
  if (typeof value === 'bigint') {
    if (value <= 0n) {
      return 0n;
    }
    return bitLength(value) > MAX_COUNT_BITS ? 'overflow' : value;
  }
  if (!Number.isFinite(value)) {
    return 'overflow';
  }
  if (value <= 0) {
    return 0n;
  }
  const rounded = Math.round(value);
  if (!Number.isFinite(rounded)) {
    return 'overflow';
  }
  const big = BigInt(Math.trunc(rounded));
  return bitLength(big) > MAX_COUNT_BITS ? 'overflow' : big;
};

const packFinite = (value: bigint): number | bigint | 'overflow' => {
  if (value <= 0n) {
    return 0;
  }
  if (value <= MAX_SAFE_BIGINT) {
    return Number(value);
  }
  return bitLength(value) > MAX_COUNT_BITS ? 'overflow' : value;
};

const compareFiniteCount = (a: number | bigint, b: number | bigint): number => {
  if (typeof a === 'number' && typeof b === 'number') {
    if (a < b) {
      return -1;
    }
    return a > b ? 1 : 0;
  }
  const ba = typeof a === 'bigint' ? a : BigInt(Math.trunc(Math.round(a)));
  const bb = typeof b === 'bigint' ? b : BigInt(Math.trunc(Math.round(b)));
  if (ba < bb) {
    return -1;
  }
  return ba > bb ? 1 : 0;
};

export const addCount = (a: CountBound, b: CountBound): CountBound => {
  if (a === 'overflow' || b === 'overflow') {
    return 'overflow';
  }
  if (a === 'unbounded' || b === 'unbounded') {
    return 'unbounded';
  }
  if (typeof a === 'number' && typeof b === 'number') {
    const sum = a + b;
    if (Number.isSafeInteger(sum)) {
      return sum;
    }
  }
  const ba = toBigIntFinite(a);
  const bb = toBigIntFinite(b);
  return ba === 'overflow' || bb === 'overflow' ? 'overflow' : packFinite(ba + bb);
};

export const subCount = (a: CountBound, b: CountBound): CountBound => {
  if (a === 'overflow' || b === 'overflow') {
    return 'overflow';
  }
  if (b === 'unbounded') {
    return 0;
  }
  if (a === 'unbounded') {
    return 'unbounded';
  }
  if (typeof a === 'number' && typeof b === 'number') {
    const diff = a - b;
    return diff <= 0 ? 0 : diff;
  }
  const ba = toBigIntFinite(a);
  const bb = toBigIntFinite(b);
  if (ba === 'overflow' || bb === 'overflow') {
    return 'overflow';
  }
  return ba <= bb ? 0 : packFinite(ba - bb);
};

export const maxCount = (a: CountBound, b: CountBound): CountBound => {
  if (a === 'overflow' || b === 'overflow') {
    return 'overflow';
  }
  if (a === 'unbounded' || b === 'unbounded') {
    return 'unbounded';
  }
  return compareFiniteCount(a, b) >= 0 ? a : b;
};

export const minCount = (a: CountBound, b: CountBound): CountBound => {
  if (a === 'overflow' || b === 'overflow') {
    return 'overflow';
  }
  if (a === 'unbounded') {
    return b;
  }
  if (b === 'unbounded') {
    return a;
  }
  return compareFiniteCount(a, b) <= 0 ? a : b;
};

export const mulCount = (value: CountBound, factor: CountBound): CountBound => {
  if (isZeroCount(value) || isZeroCount(factor)) {
    return 0;
  }
  if (value === 'overflow' || factor === 'overflow') {
    return 'overflow';
  }
  if (value === 'unbounded' || factor === 'unbounded') {
    return 'unbounded';
  }
  if (typeof value === 'number' && typeof factor === 'number') {
    const product = value * factor;
    if (Number.isSafeInteger(product)) {
      return product;
    }
  }
  const bv = toBigIntFinite(value);
  const bf = toBigIntFinite(factor);
  return bv === 'overflow' || bf === 'overflow' ? 'overflow' : packFinite(bv * bf);
};

export const countToRational = (value: CountBound): Rational | 'unbounded' | 'overflow' => {
  if (value === 'unbounded' || value === 'overflow') {
    return value;
  }
  const big = toBigIntFinite(value);
  return big === 'overflow' ? 'overflow' : { num: big, den: 1n };
};

const countMapOverflow = (prefix: string, map: ReadonlyMap<string, CountBound>): string | undefined => {
  for (const [k, v] of map) {
    if (v === 'overflow') {
      return `${prefix}:${k}`;
    }
  }
  return undefined;
};

export const findCountOverflow = (bounds: WorldBounds): string | undefined => {
  for (const [id, item] of bounds.items) {
    if (
      item.count === 'overflow' ||
      item.usableCount === 'overflow' ||
      item.emptyCount === 'overflow' ||
      item.filledCount === 'overflow' ||
      [...item.conditionBands.values()].some((v) => v === 'overflow')
    ) {
      return `item:${id}`;
    }
  }
  for (const [id, placed] of bounds.placed) {
    if (
      placed.count === 'overflow' ||
      placed.removableCount === 'overflow' ||
      placed.nonEssentialCount === 'overflow' ||
      [...placed.boardings.values()].some((v) => v === 'overflow')
    ) {
      return `placed:${id}`;
    }
  }
  for (const [key, entry] of bounds.vehicles) {
    if (entry.count === 'overflow') {
      return `vehicle:${key}`;
    }
  }
  for (const [key, dev] of bounds.power.authoredDevices) {
    if (dev.count === 'overflow') {
      return `power:${key}`;
    }
  }
  return (
    countMapOverflow('liquid', bounds.liquids) ??
    countMapOverflow('block', bounds.blocks) ??
    countMapOverflow('tree', bounds.trees) ??
    countMapOverflow('ground', bounds.ground) ??
    countMapOverflow('actor', bounds.actors)
  );
};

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
  /** All liquids carried with positive maximum fill in any source of this vessel type. */
  readonly filledLiquids: Set<string>;
  /** Maximum initial charge (integer microjoules for rechargeable batteries; charge units otherwise). */
  maxCharge: number | undefined;
  /** Maximum unquantized consumable charges for fixed-loot rechargeable cells (`Inventory.rolledItem`). */
  maxRawCharge?: number | undefined;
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
  count?: CountBound | undefined;
  readonly origin: string;
}

export const authoredDeviceCount = (dev: Pick<AuthoredPowerDeviceRecord, 'count'>): CountBound => dev.count ?? 1;

export const authoredPowerDeviceKey = (
  dev: Pick<AuthoredPowerDeviceRecord, 'grid' | 'furniture' | 'unwired' | 'fixed' | 'wear' | 'stored'>,
): string =>
  `${dev.grid}\0${dev.furniture}\0${dev.unwired ? 'u' : 'w'}\0${dev.fixed ? 'f' : 'm'}\0${(dev.wear ?? 0) >= 1 ? 'b' : 'o'}\0${dev.stored ?? ''}`;

export const addAuthoredPowerDevice = (target: WorldBounds, rec: Omit<AuthoredPowerDeviceRecord, 'id'>): void => {
  const count = authoredDeviceCount(rec);
  if (isZeroCount(count)) {
    return;
  }
  const key = authoredPowerDeviceKey(rec);
  const existing = target.power.authoredDevices.get(key);
  if (existing) {
    existing.count = addCount(authoredDeviceCount(existing), count);
  } else {
    target.power.authoredDevices.set(key, { ...rec, id: key, count });
  }
};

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
  /** Planted trees by `treeKind`. A block of wood is not a tree, so none of these derive from `blocks`. */
  readonly trees: Map<string, CountBound>;
  /** The part of `blocks` the world makes as ground, by block. A template's or a player's block is none of it. */
  readonly ground: Map<string, CountBound>;
  readonly actors: Map<string, CountBound>;
  readonly actorOutfitMixes: Map<string, Set<string>>;
  readonly vehicles: Map<string, { readonly spec: VehiclePlacementSpec; count: CountBound }>;
  readonly litLights: Set<string>;
  readonly startFireStrengthByBlock: Map<string, number>;
  readonly blockDamagePoints: Map<string, number>;
  readonly power: PowerSiteBounds;
}

export const createWorldBounds = (): WorldBounds => ({
  items: new Map(),
  liquids: new Map(),
  drawableLiquids: new Set(),
  embeddedLiquids: new Map(),
  placed: new Map(),
  blocks: new Map(),
  trees: new Map(),
  ground: new Map(),
  actors: new Map(),
  actorOutfitMixes: new Map(),
  vehicles: new Map(),
  litLights: new Set(),
  startFireStrengthByBlock: new Map(),
  blockDamagePoints: new Map(),
  power: { authoredDevices: new Map(), wiredGrids: new Set(), hasWiredRegion: false },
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
  readonly maxRawCharge?: number | undefined;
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
      filledLiquids: new Set(),
      maxCharge: add.maxCharge,
      maxRawCharge: add.maxRawCharge,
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
  entry.filledLiquids.add(fl.liquid);
  const vol = mulCount(add.count, fl.maxVolume);
  target.liquids.set(fl.liquid, addCount(target.liquids.get(fl.liquid) ?? 0, vol));
  target.drawableLiquids.add(fl.liquid);
};

export const addItemToBounds = (target: WorldBounds, add: ItemAddition): void => {
  if (isZeroCount(add.count)) {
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
  if (add.maxRawCharge !== undefined) {
    entry.maxRawCharge =
      entry.maxRawCharge === undefined ? add.maxRawCharge : Math.max(entry.maxRawCharge, add.maxRawCharge);
  }
  mergeConditionBand(entry.conditionBands, maxCond, add.count, 'add');
  entry.origins.add(add.origin);
  applyFilledLiquidAddition(target, entry, add);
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
  if (isZeroCount(volume)) {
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
  if (isZeroCount(input.count)) {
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

export const addBlockToBounds = (target: WorldBounds, blockId: string, count: CountBound, _origin: string): void => {
  if (isZeroCount(count)) {
    return;
  }
  target.blocks.set(blockId, addCount(target.blocks.get(blockId) ?? 0, count));
};

export const addActorToBounds = (
  target: WorldBounds,
  actorType: string,
  count: CountBound,
  outfitMix?: string,
): void => {
  if (isZeroCount(count)) {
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
  if (isZeroCount(count)) {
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

const addAll = <T>(dst: Set<T>, src: Iterable<T>): void => {
  for (const item of src) {
    dst.add(item);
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
  if (src.maxRawCharge !== undefined) {
    dst.maxRawCharge = dst.maxRawCharge === undefined ? src.maxRawCharge : Math.max(dst.maxRawCharge, src.maxRawCharge);
  }
  for (const [liq, minVol] of src.minFillByLiquid) {
    const prev = dst.minFillByLiquid.get(liq);
    dst.minFillByLiquid.set(liq, prev === undefined ? minVol : Math.min(prev, minVol));
  }
  addAll(dst.filledLiquids, src.filledLiquids);
  for (const [cond, cnt] of src.conditionBands) {
    mergeConditionBand(dst.conditionBands, cond, cnt, op);
  }
  addAll(dst.origins, src.origins);
};

const cloneItemBound = (src: ItemSourceBound, factor: CountBound): ItemSourceBound => ({
  count: mulCount(src.count, factor),
  usableCount: mulCount(src.usableCount, factor),
  minCondition: src.minCondition,
  maxCondition: src.maxCondition,
  emptyCount: mulCount(src.emptyCount, factor),
  filledCount: mulCount(src.filledCount, factor),
  minFillByLiquid: new Map(src.minFillByLiquid),
  filledLiquids: new Set(src.filledLiquids),
  maxCharge: src.maxCharge,
  maxRawCharge: src.maxRawCharge,
  conditionBands: new Map([...src.conditionBands].map(([c, n]) => [c, mulCount(n, factor)])),
  origins: new Set(src.origins),
});

const combinePlacedBound = (dst: PlacedPieceBound, src: PlacedPieceBound, op: 'add' | 'max'): void => {
  const combine = op === 'add' ? addCount : maxCount;
  dst.count = combine(dst.count, src.count);
  dst.removableCount = combine(dst.removableCount, src.removableCount);
  dst.nonEssentialCount = combine(dst.nonEssentialCount, src.nonEssentialCount);
  dst.maxWear = Math.max(dst.maxWear, src.maxWear);
  addAll(dst.locks, src.locks);
  addAll(dst.lockedLocks, src.lockedLocks);
  for (const [b, cnt] of src.boardings) {
    dst.boardings.set(b, combine(dst.boardings.get(b) ?? 0, cnt));
  }
  addAll(dst.spillDamageKinds, src.spillDamageKinds);
  addAll(dst.origins, src.origins);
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
    addAll(existing, set);
    dst.set(k, existing);
  }
};

const mergeAuxiliaryBounds = (dst: WorldBounds, src: WorldBounds): void => {
  addAll(dst.drawableLiquids, src.drawableLiquids);
  for (const [item, list] of src.embeddedLiquids) {
    for (const entry of list) {
      addEmbeddedLiquidToBounds(dst, item, entry);
    }
  }
  mergeSetMap(dst.actorOutfitMixes, src.actorOutfitMixes);
  addAll(dst.litLights, src.litLights);
  mergeMapMaxNumber(dst.startFireStrengthByBlock, src.startFireStrengthByBlock);
  mergeMapMaxNumber(dst.blockDamagePoints, src.blockDamagePoints);
  addAll(dst.power.wiredGrids, src.power.wiredGrids);
  if (src.power.hasWiredRegion) {
    (dst.power as { hasWiredRegion: boolean }).hasWiredRegion = true;
  }
};

const mergeCountMap = (dst: Map<string, CountBound>, src: ReadonlyMap<string, CountBound>, op: 'add' | 'max'): void => {
  const combine = op === 'add' ? addCount : maxCount;
  for (const [k, v] of src) {
    dst.set(k, combine(dst.get(k) ?? 0, v));
  }
};

const mergeVehiclesAndDevices = (
  dst: WorldBounds,
  src: WorldBounds,
  combine: (a: CountBound, b: CountBound) => CountBound,
): void => {
  for (const [key, entry] of src.vehicles) {
    const existing = dst.vehicles.get(key);
    if (existing) {
      existing.count = combine(existing.count, entry.count);
    } else {
      dst.vehicles.set(key, { spec: entry.spec, count: entry.count });
    }
  }
  for (const [key, dev] of src.power.authoredDevices) {
    const srcCount = authoredDeviceCount(dev);
    const existing = dst.power.authoredDevices.get(key);
    if (existing) {
      existing.count = combine(authoredDeviceCount(existing), srcCount);
    } else if (!isZeroCount(srcCount)) {
      dst.power.authoredDevices.set(key, { ...dev, count: srcCount });
    }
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
  mergeCountMap(dst.trees, src.trees, op);
  mergeCountMap(dst.ground, src.ground, op);
  mergeCountMap(dst.actors, src.actors, op);
  mergeVehiclesAndDevices(dst, src, combine);
  mergeAuxiliaryBounds(dst, src);
};

export const scaleWorldBounds = (src: WorldBounds, factor: CountBound): WorldBounds => {
  const out = createWorldBounds();
  if (isZeroCount(factor)) {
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
  for (const [kind, cnt] of src.trees) {
    out.trees.set(kind, mulCount(cnt, factor));
  }
  for (const [block, cnt] of src.ground) {
    out.ground.set(block, mulCount(cnt, factor));
  }
  for (const [actor, cnt] of src.actors) {
    out.actors.set(actor, mulCount(cnt, factor));
  }
  for (const [key, entry] of src.vehicles) {
    out.vehicles.set(key, { spec: entry.spec, count: mulCount(entry.count, factor) });
  }
  for (const [key, dev] of src.power.authoredDevices) {
    const scaled = mulCount(authoredDeviceCount(dev), factor);
    if (!isZeroCount(scaled)) {
      out.power.authoredDevices.set(key, { ...dev, count: scaled });
    }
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

const countSortRank = (v: CountBound): number => {
  if (v === 'overflow') {
    return 2;
  }
  return v === 'unbounded' ? 1 : 0;
};

const greedyTopUp = (
  remainingSlots: number,
  weighted: readonly { readonly rem: number; readonly value: CountBound }[],
): CountBound => {
  if (remainingSlots <= 0) {
    return 0;
  }
  const sorted = [...weighted].sort((a, b) => {
    const rankDiff = countSortRank(b.value) - countSortRank(a.value);
    if (rankDiff !== 0) {
      return rankDiff;
    }
    if (typeof a.value === 'string' || typeof b.value === 'string') {
      return 0;
    }
    return compareFiniteCount(b.value, a.value);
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
    if (forced > 0 && !isZeroCount(val)) {
      base = addCount(base, mulCount(val, forced));
    }
    if (c.weight > 0 && !isZeroCount(val)) {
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
    if (!isZeroCount(total)) {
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
    maxRawCharge: number | undefined;
    readonly minFillByLiquid: Map<string, number>;
    readonly filledLiquids: Set<string>;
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
  if (it.maxRawCharge !== undefined) {
    acc.maxRawCharge = acc.maxRawCharge === undefined ? it.maxRawCharge : Math.max(acc.maxRawCharge, it.maxRawCharge);
  }
  for (const [l, v] of it.minFillByLiquid) {
    const prev = acc.minFillByLiquid.get(l);
    acc.minFillByLiquid.set(l, prev === undefined ? v : Math.min(prev, v));
  }
  addAll(acc.filledLiquids, it.filledLiquids);
  addAll(acc.condKeys, it.conditionBands.keys());
  addAll(acc.origins, it.origins);
};

const aggregatePoolItem = (
  active: readonly PoolChoiceBound[],
  type: string,
  scalar: (getter: (b: WorldBounds) => CountBound) => CountBound,
): ItemSourceBound | undefined => {
  const count = scalar((b) => b.items.get(type)?.count ?? 0);
  if (isZeroCount(count)) {
    return undefined;
  }
  const acc = {
    minCondition: 1,
    maxCondition: 0,
    maxCharge: undefined as number | undefined,
    maxRawCharge: undefined as number | undefined,
    minFillByLiquid: new Map<string, number>(),
    filledLiquids: new Set<string>(),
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
    filledLiquids: acc.filledLiquids,
    maxCharge: acc.maxCharge,
    maxRawCharge: acc.maxRawCharge,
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
  if (isZeroCount(count)) {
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
    addAll(locks, p.locks);
    addAll(lockedLocks, p.lockedLocks);
    addAll(boardingKeys, p.boardings.keys());
    addAll(spillDamageKinds, p.spillDamageKinds);
    addAll(origins, p.origins);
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
  readonly powerDeviceSamples: Map<string, AuthoredPowerDeviceRecord>;
} => {
  const itemKeys = new Set<string>();
  const placedKeys = new Set<string>();
  const vehicleKeys = new Map<string, VehiclePlacementSpec>();
  const powerDeviceSamples = new Map<string, AuthoredPowerDeviceRecord>();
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
    for (const [k, dev] of c.bounds.power.authoredDevices) {
      if (!powerDeviceSamples.has(k)) {
        powerDeviceSamples.set(k, dev);
      }
    }
  }
  return { itemKeys, placedKeys, vehicleKeys, powerDeviceSamples };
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
  const { itemKeys, placedKeys, vehicleKeys, powerDeviceSamples } = collectPoolChoiceKeys(active, out);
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
    out.ground,
    combinePoolScalarMap(active, draws, (b) => b.ground),
    'add',
  );
  mergeCountMap(
    out.actors,
    combinePoolScalarMap(active, draws, (b) => b.actors),
    'add',
  );
  for (const [key, spec] of vehicleKeys) {
    const count = scalar((b) => b.vehicles.get(key)?.count ?? 0);
    if (!isZeroCount(count)) {
      out.vehicles.set(key, { spec, count });
    }
  }
  for (const [key, sample] of powerDeviceSamples) {
    const count = scalar((b) => {
      const dev = b.power.authoredDevices.get(key);
      return dev ? authoredDeviceCount(dev) : 0;
    });
    if (!isZeroCount(count)) {
      out.power.authoredDevices.set(key, { ...sample, count });
    }
  }
  return out;
};
