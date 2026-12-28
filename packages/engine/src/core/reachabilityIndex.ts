// Precomputed per-registry static lookup tables shared across reachability checks, plus vehicle
// wreck-state draw outcome enumeration (preserving original eligible `mustTake` units across support
// cascades, reporting `MAX_WRECK_DRAW_CANDIDATES` truncation, gating fittings/cargo/liquids behind
// non-opening `behind` covers on actual peels, hand-set exclusions, strict `< 1` fuel upper bounds,
// and exact integer microjoule battery energy). Built once per immutable registry (passed via
// `ReachabilityScope.index`) and never cached in a global `WeakMap<Registry, ...>` because unit tests
// mutate registries in place.

import { claimed } from './capabilities.ts';
import { placementRegion } from './cargoSpace.ts';
import { skillEffectLevel } from './character.ts';
import { compareCodeUnits } from './codeUnitOrder.ts';
import { batteryCapacityMicrojoules } from './consumable.ts';
import type { FurnitureDef, ItemDef, RecipeDef, Registry } from './content.ts';
import { isLongGun } from './firearmFitting.ts';
import type { LiquidAmount } from './liquids.ts';
import type { LootContext } from './loot.ts';
import { magazineSpec, magazineWellCalibre } from './magazine.ts';
import { blockFallResult, blockTransitions, rubbleBlockIds } from './rubble.ts';
import type { VehicleFittingDef } from './schema/files.ts';
import type { VehicleStateDef } from './schema/items.ts';
import { type FixedLootItemDef, type GroundLootSupply, type PartBlueprintDef, VEHICLE_ADDON_FACES } from './schema.ts';
import { SKILL_LEVEL_LEGENDARY, SKILL_LEVEL_MIN } from './skillLevels.ts';
import type { CompiledTemplate } from './templates.ts';
import { fallenWith, needsLiftingGear, placeFitting } from './vehicleBlueprint.ts';
import { type HandSet, namedToKeep, type VehicleDrawUnit, vehicleStateDrawInfo } from './vehicleState.ts';

const CALIBRE_SLUG_CHARACTERS = new Map([
  ['.', '_d_'],
  ['-', '_h_'],
  ['_', '_u_'],
]);

export const spentCaseId = (calibre: string): string =>
  `spent_case_${[...calibre].map((character) => CALIBRE_SLUG_CHARACTERS.get(character) ?? character).join('')}`;

/**
 * Pieces the player must leave intact to keep shelter and site infrastructure standing:
 * fixed fittings, doors, windows, powered fixtures, part housings, beds and ladders.
 */
export const isEssentialShelterPiece = (
  registry: Registry,
  piece: { readonly furniture: string; readonly fixed?: true | undefined },
): boolean => {
  if (piece.fixed === true) {
    return true;
  }
  const def = registry.furniture.get(piece.furniture);
  if (!def) {
    return true;
  }
  return Boolean(
    def.door || def.window || def.power || def.takeApart?.parts !== undefined || def.rest?.sleep || def.climbable,
  );
};

export interface ChoiceGroupBounds {
  readonly initialCount?: number | undefined;
  readonly variantCaps?: readonly number[] | undefined;
}

export interface ExclusiveTag {
  readonly group: string;
  readonly variant: number;
  readonly minCount?: number | undefined;
}

const tagMinCount = (tag: ExclusiveTag): number => tag.minCount ?? 1;

const mergeGroupTagDemand = (byGroup: Map<string, Map<number, number>>, tags: readonly ExclusiveTag[]): void => {
  for (const tag of tags) {
    let byVar = byGroup.get(tag.group);
    if (!byVar) {
      byVar = new Map();
      byGroup.set(tag.group, byVar);
    }
    const prev = byVar.get(tag.variant) ?? 0;
    const need = tagMinCount(tag);
    if (need > prev) {
      byVar.set(tag.variant, need);
    }
  }
};

const hasMultiDrawTag = (tags: readonly ExclusiveTag[], groups: ReadonlyMap<string, ChoiceGroupBounds>): boolean =>
  tags.some((t) => (groups.get(t.group)?.initialCount ?? 1) > 1 || tagMinCount(t) > 1);

const singleDrawChoicesCompatible = (a: readonly ExclusiveTag[], b: readonly ExclusiveTag[]): boolean => {
  for (const tagA of a) {
    for (const tagB of b) {
      if (tagA.group === tagB.group && tagA.variant !== tagB.variant) {
        return false;
      }
    }
  }
  return true;
};

const groupDemandWithinBounds = (
  byVar: ReadonlyMap<number, number>,
  bounds: ChoiceGroupBounds | undefined,
): boolean => {
  const maxDraws = bounds?.initialCount ?? 1;
  let total = 0;
  for (const [variant, need] of byVar) {
    const cap = bounds?.variantCaps?.[variant] ?? maxDraws;
    if (need > cap) {
      return false;
    }
    total += need;
    if (total > maxDraws) {
      return false;
    }
  }
  return true;
};

/**
 * True iff two choice-tag lists can coexist under each group's draw budget and optional per-variant caps.
 * Without `groups` (or for single-draw groups), distinct variants of the same group are mutually exclusive.
 */
export const choicesCompatible = (
  a: readonly ExclusiveTag[] | undefined,
  b: readonly ExclusiveTag[] | undefined,
  groups?: ReadonlyMap<string, ChoiceGroupBounds>,
): boolean => {
  if (!(a && b) || a.length === 0 || b.length === 0) {
    return true;
  }
  if (!(groups && (hasMultiDrawTag(a, groups) || hasMultiDrawTag(b, groups)))) {
    return singleDrawChoicesCompatible(a, b);
  }
  const byGroup = new Map<string, Map<number, number>>();
  mergeGroupTagDemand(byGroup, a);
  mergeGroupTagDemand(byGroup, b);
  for (const [groupId, byVar] of byGroup) {
    if (!groupDemandWithinBounds(byVar, groups.get(groupId))) {
      return false;
    }
  }
  return true;
};

/** Merges two compatible exclusive-choice tag lists without duplicating identical `(group, variant)` entries. */
export const mergeExclusiveChoices = (
  a: readonly ExclusiveTag[] | undefined,
  b: readonly ExclusiveTag[] | undefined,
): readonly ExclusiveTag[] => {
  if (!a || a.length === 0) {
    return b ?? [];
  }
  if (!b || b.length === 0) {
    return a;
  }
  const out = [...a];
  for (const tagB of b) {
    const idx = out.findIndex((tagA) => tagA.group === tagB.group && tagA.variant === tagB.variant);
    if (idx < 0) {
      out.push(tagB);
    } else if (tagMinCount(tagB) > tagMinCount(out[idx]!)) {
      out[idx] = { group: tagB.group, variant: tagB.variant, minCount: tagMinCount(tagB) };
    }
  }
  return out;
};

export interface VehicleStowedEntry {
  readonly item: string;
  readonly fillRange?: readonly [number, number] | undefined;
}

export interface VehicleFittingSpec extends HandSet {
  readonly blueprint: string;
  readonly state?: string | undefined;
}

/** Strict `< 1` maximum returned by `Rng.next()` (`(0xffff_ffff >>> 0) / 0x1_0000_0000`). */
export const MAX_RNG_NEXT = 4_294_967_295 / 4_294_967_296;
const MAX_WRECK_DRAW_CANDIDATES = 256;

/**
 * Optional exact non-continuous support for a damaged item's condition interval `[min, max]`:
 * - `discrete`: sorted unique finite values (length >= 2), e.g. `[0.2, 0.9]`, `[0, 1]`, or the exact
 *   repaired image of a finite hundredths set preserving runtime IEEE-754 addition order.
 * - `hundredths`: unshifted hundredths grid `{ k / 100 | min <= k / 100 <= max }` from rounded loot
 *   draws (`loot.ts`, `rollOnce`), materialized into `discrete` on the first repair.
 */
export type ConditionSupport =
  | { readonly kind: 'discrete'; readonly values: readonly number[] }
  | { readonly kind: 'hundredths' };

const formatSupportNum = (n: number): string => (Object.is(n, -0) ? '0' : String(n));

export const hundredthsValuesInRange = (low: number, high: number): number[] => {
  const kLo = Math.max(0, Math.round(low * 100));
  const kHi = Math.min(100, Math.round(high * 100));
  const out: number[] = [];
  for (let k = kLo; k <= kHi; k += 1) {
    const v = k / 100;
    if (v >= low && v <= high) {
      out.push(v);
    }
  }
  if (out.length === 0 || out[0]! > low) {
    out.unshift(low);
  }
  if (out.at(-1)! < high) {
    out.push(high);
  }
  return out;
};

export const normalizeConditionSupport = (
  min: number,
  max: number,
  maxInc: boolean,
  support?: ConditionSupport,
): ConditionSupport | undefined => {
  if (!support || max <= min) {
    return undefined;
  }
  if (support.kind === 'discrete') {
    return support.values.length >= 2 ? support : undefined;
  }
  return maxInc ? support : undefined;
};

export const conditionSupportEquals = (a: ConditionSupport | undefined, b: ConditionSupport | undefined): boolean => {
  if (a === b) {
    return true;
  }
  if (!(a && b) || a.kind !== b.kind) {
    return false;
  }
  if (a.kind === 'hundredths') {
    return true;
  }
  if (a.kind === 'discrete' && b.kind === 'discrete') {
    return a.values.length === b.values.length && a.values.every((v, i) => v === b.values[i]);
  }
  return false;
};

/** True when every value in `a`'s support is guaranteed covered by `b` given `[aMin, aMax] ⊆ [bMin, bMax]`. */
export const conditionSupportContainedIn = (
  a: ConditionSupport | undefined,
  b: ConditionSupport | undefined,
): boolean => {
  if (b === undefined || conditionSupportEquals(a, b)) {
    return true;
  }
  if (a?.kind === 'discrete' && b.kind === 'hundredths') {
    return a.values.every((v) => Math.round(v * 100) / 100 === v);
  }
  if (a?.kind === 'discrete' && b.kind === 'discrete') {
    const bSet = new Set(b.values);
    return a.values.every((v) => bSet.has(v));
  }
  return false;
};

export const formatConditionSupportTag = (support: ConditionSupport | undefined): string => {
  if (!support) {
    return '';
  }
  if (support.kind === 'hundredths') {
    return '@h';
  }
  return `@d[${support.values.map(formatSupportNum).join(',')}]`;
};

const uniqueSortedNumbers = (values: readonly number[]): number[] => {
  const sorted = [...values].sort((a, b) => a - b);
  const out: number[] = [];
  for (const v of sorted) {
    if (out.length === 0 || out.at(-1) !== v) {
      out.push(v);
    }
  }
  return out;
};

export const repairedConditionSupportBounds = (params: {
  readonly low: number;
  readonly high: number;
  readonly maxInc: boolean;
  readonly support?: ConditionSupport | undefined;
  readonly ceiling: number;
  readonly gain: number;
}): {
  readonly nextLow: number;
  readonly nextHigh: number;
  readonly nextInc: boolean;
  readonly nextSupport?: ConditionSupport | undefined;
} => {
  const { low, high, maxInc, support, ceiling, gain } = params;
  if (support?.kind === 'discrete' || support?.kind === 'hundredths') {
    const sourceValues = support.kind === 'discrete' ? support.values : hundredthsValuesInRange(low, high);
    const eligible = sourceValues.filter((v) => v < ceiling);
    if (eligible.length === 0) {
      return { nextLow: low, nextHigh: high, nextInc: maxInc, nextSupport: support };
    }
    const effGain = Math.max(0, gain);
    const nextVals = uniqueSortedNumbers(eligible.map((v) => Math.min(ceiling, v + effGain)));
    const nextLow = nextVals[0]!;
    const nextHigh = nextVals.at(-1)!;
    return {
      nextLow,
      nextHigh,
      nextInc: true,
      ...(nextVals.length >= 2 ? { nextSupport: { kind: 'discrete', values: nextVals } } : {}),
    };
  }
  const eligibleHigh = high < ceiling ? high : ceiling;
  const eligibleInc = high < ceiling ? maxInc : false;
  const nextLow = Math.min(ceiling, low + gain);
  if (gain <= 0) {
    return { nextLow, nextHigh: eligibleHigh, nextInc: eligibleInc };
  }
  const boosted = eligibleHigh + gain;
  if (boosted > ceiling) {
    return { nextLow, nextHigh: ceiling, nextInc: true };
  }
  if (boosted === ceiling) {
    return { nextLow, nextHigh: ceiling, nextInc: eligibleInc };
  }
  return { nextLow, nextHigh: boosted, nextInc: eligibleInc };
};

export interface VehicleFillerOwner {
  /** Present fitting whose part's model draws a filler cap bound to this tank fitting. */
  readonly ownerId: string;
  /** Present shut non-opening peelable cover blocking the filler-bearing fitting, if any. */
  readonly shutCoverId?: string | undefined;
}

export interface VehicleFittingPlan {
  readonly id: string;
  readonly part: string;
  readonly supportedBy: readonly string[];
  /** Present fittings resting on this fitting or shut non-opening covers over it that must come off first. */
  readonly blockedBy: readonly string[];
  /** Matches `Inventory.vehiclePlacementRefusal`, `coverRefusal`, and transitive unremovable blocker closure. */
  readonly removable: boolean;
  /** Present shut non-opening peelable cover that blocks access to this fitting's stowed cargo and liquid until peeled. */
  readonly shutCoverId?: string | undefined;
  /**
   * Accessible (not permanently shut away) present fittings carrying a model filler cap bound to this tank,
   * matching `vehicleFillers.ts`, `vehicleFillers` and `reach.ts`, `fillerInReach`.
   */
  readonly fillerOwners?: readonly VehicleFillerOwner[] | undefined;
  readonly serviceMount?: string | undefined;
  readonly qualities: readonly (readonly [string, number])[];
  readonly stowed: readonly VehicleStowedEntry[];
  /** Maximum attainable charge share in `[0, 1]` when peeled (`1` for non-battery parts or default full charge). */
  readonly chargeShare: number;
  /** Exact integer microjoules for rechargeable battery fittings when peeled (`undefined` for non-rechargeables). */
  readonly chargeMicrojoules?: number | undefined;
  /** Attainable condition bounds in `[0, 1]` when peeled, matching `inventory.ts`, `factoryVehicle` (`1 - worn`). */
  readonly conditionMin: number;
  readonly conditionMax: number;
  readonly conditionMaxInclusive: boolean;
  readonly conditionSupport?: ConditionSupport | undefined;
  /** Maximum attainable liquid contents for this fitting in this outcome, if not permanently shut away. */
  readonly liquid?: LiquidAmount | undefined;
}

/** True iff a fitted tank has a mounted, non-shut-away filler cap immediately accessible without peeling covers. */
export const tankHasImmediateMountedFiller = (fit: VehicleFittingPlan): boolean =>
  fit.shutCoverId === undefined && (fit.fillerOwners?.some((owner) => owner.shutCoverId === undefined) ?? false);

/** True iff a fitted tank has any accessible (immediate or cover-gated) mounted filler cap in this outcome. */
export const tankHasAnyMountedFiller = (fit: VehicleFittingPlan): boolean => (fit.fillerOwners?.length ?? 0) > 0;

export interface VehicleDrawOutcome {
  readonly outcomeKey: string;
  readonly spec: VehicleFittingSpec;
  readonly plan: readonly VehicleFittingPlan[];
}

export interface VehicleDrawOutcomesResult {
  readonly outcomes: readonly VehicleDrawOutcome[];
  readonly truncated: boolean;
  readonly drawVisits: number;
}

/** Mirrors runtime `vehiclePartJob.ts` hand-lifting gate while tolerating model-free test fixtures. */
export const partNeedsLiftingGear = (registry: Registry, partId: string): boolean => {
  const item = registry.items.get(partId);
  if (!(item?.vehicle && item.model)) {
    return false;
  }
  const model = registry.models.get(item.model);
  if (!model?.parts) {
    return false;
  }
  return needsLiftingGear(registry, partId);
};

export const vehicleFittingSpecKey = (spec: VehicleFittingSpec): string => {
  const sortedList = (items?: readonly string[]) =>
    items && items.length > 0 ? [...items].sort(compareCodeUnits).join(',') : '';
  const sortedNumbers = (rec?: Readonly<Record<string, number>>) => {
    const entries = rec ? Object.entries(rec) : [];
    return entries.length > 0
      ? entries
          .sort(([a], [b]) => compareCodeUnits(a, b))
          .map(([k, v]) => `${k}=${v}`)
          .join(',')
      : '';
  };
  const sortedLiquids = (rec?: Readonly<Record<string, LiquidAmount>>) => {
    const entries = rec ? Object.entries(rec) : [];
    return entries.length > 0
      ? entries
          .sort(([a], [b]) => compareCodeUnits(a, b))
          .map(([k, v]) => `${k}=${v.liquid}:${v.volumeMicrolitres}`)
          .join(',')
      : '';
  };
  return [
    spec.blueprint,
    spec.state ?? '',
    sortedList(spec.removed),
    sortedList(spec.open),
    sortedNumbers(spec.wear),
    sortedLiquids(spec.liquids),
    sortedNumbers(spec.charge),
  ].join('\0');
};

const computePeelableFittingIds = (
  entries: readonly { readonly id: string; readonly ownRemovable: boolean; readonly blockedBy: readonly string[] }[],
): Set<string> => {
  const peelable = new Set<string>();
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const entry of entries) {
      if (peelable.has(entry.id) || !entry.ownRemovable) {
        continue;
      }
      if (entry.blockedBy.every((blockerId) => peelable.has(blockerId))) {
        peelable.add(entry.id);
        progressed = true;
      }
    }
  }
  return peelable;
};

export const isShutNonOpeningCover = (
  registry: Registry,
  cover: VehicleFittingDef | undefined,
  openIds: ReadonlySet<string>,
): boolean => cover !== undefined && !registry.items.get(cover.part)?.vehicle?.opening && !openIds.has(cover.id);

const quantizeBatteryCharge = (
  registry: Registry,
  partId: string,
  rawShare: number,
): { readonly chargeShare: number; readonly chargeMicrojoules?: number | undefined } => {
  const clamped = Math.max(0, Math.min(1, rawShare));
  const capMicrojoules = batteryCapacityMicrojoules(registry, partId);
  if (capMicrojoules === undefined || capMicrojoules <= 0) {
    return { chargeShare: clamped };
  }
  const energy = Math.floor(clamped * capMicrojoules);
  return { chargeShare: energy / capMicrojoules, chargeMicrojoules: energy };
};

const resolveFittingCharge = (params: {
  readonly registry: Registry;
  readonly spec: VehicleFittingSpec;
  readonly stateDef: VehicleStateDef | undefined;
  readonly named: ReadonlySet<string>;
  readonly fitting: VehicleFittingDef;
}): { readonly chargeShare: number; readonly chargeMicrojoules?: number | undefined } => {
  const { registry, spec, stateDef, named, fitting } = params;
  const handCharge = spec.charge?.[fitting.id];
  if (handCharge !== undefined) {
    return quantizeBatteryCharge(registry, fitting.part, handCharge);
  }
  const vehPart = registry.items.get(fitting.part)?.vehicle;
  if (stateDef !== undefined && !named.has(fitting.id) && vehPart?.capabilities.includes('battery')) {
    if (stateDef.battery.flat >= 1 || stateDef.battery.most <= 0) {
      return quantizeBatteryCharge(registry, fitting.part, 0);
    }
    return quantizeBatteryCharge(registry, fitting.part, MAX_RNG_NEXT * stateDef.battery.most);
  }
  return quantizeBatteryCharge(registry, fitting.part, 1);
};

/**
 * Computes the liquid contents of a filled vessel matching `fill.ts`, `setInitialFill` / `drawInitialFill`:
 * omitted `fill` preserves factory `initialContents.volumeMicrolitres`, whereas an explicit fill share or
 * spread multiplies `vessel.capacityMicrolitres`.
 */
export const vesselInitialLiquidForFill = (
  registry: Registry,
  itemId: string,
  fill?: number | readonly [number, number] | undefined,
): LiquidAmount | undefined => {
  const vessel = registry.items.get(itemId)?.vessel;
  if (vessel?.initialContents.kind !== 'filled') {
    return undefined;
  }
  const volumeMicrolitres =
    fill === undefined
      ? vessel.initialContents.volumeMicrolitres
      : Math.round(Math.max(0, Math.min(1, typeof fill === 'number' ? fill : fill[1])) * vessel.capacityMicrolitres);
  return volumeMicrolitres > 0 ? { liquid: vessel.initialContents.liquid, volumeMicrolitres } : undefined;
};

/**
 * Exact runtime vehicle condition produced by `vehicleState.ts`, `drawVehicleState` (`worn = 1 - draw`)
 * followed by `inventory.ts`, `factoryVehicle` (`condition = 1 - worn`).
 */
const reconstructDrawnVehicleCondition = (raw: number): number => {
  const worn = 1 - raw;
  return worn > 0 ? 1 - Math.min(worn, 1) : 1;
};

type ConditionDistComponent =
  | { readonly kind: 'discrete'; readonly values: readonly number[] }
  | { readonly kind: 'continuous'; readonly min: number; readonly max: number; readonly maxInclusive: boolean };

interface ResolvedFittingCondition {
  readonly conditionMin: number;
  readonly conditionMax: number;
  readonly conditionMaxInclusive: boolean;
  readonly conditionSupport?: ConditionSupport | undefined;
}

const conditionDistributionBounds = (mean: number, spread: number): ConditionDistComponent => {
  if (spread <= 0 || mean <= 0 || mean >= 1) {
    return { kind: 'discrete', values: [reconstructDrawnVehicleCondition(mean)] };
  }
  if (spread >= 1) {
    return { kind: 'discrete', values: [0, 1] };
  }
  return { kind: 'continuous', min: 0, max: 1, maxInclusive: true };
};

const mergeConditionDistBounds = (dists: readonly ConditionDistComponent[]): ResolvedFittingCondition => {
  if (dists.every((d) => d.kind === 'discrete')) {
    const values = uniqueSortedNumbers(dists.flatMap((d) => d.values));
    const conditionMin = values[0]!;
    const conditionMax = values.at(-1)!;
    return {
      conditionMin,
      conditionMax,
      conditionMaxInclusive: true,
      ...(values.length >= 2 ? { conditionSupport: { kind: 'discrete', values } } : {}),
    };
  }
  let conditionMin = 1;
  let conditionMax = 0;
  let conditionMaxInclusive = false;
  for (const d of dists) {
    const lo = d.kind === 'discrete' ? d.values[0]! : d.min;
    const hi = d.kind === 'discrete' ? d.values.at(-1)! : d.max;
    const inc = d.kind === 'discrete' ? true : d.maxInclusive;
    conditionMin = Math.min(conditionMin, lo);
    if (hi > conditionMax) {
      conditionMax = hi;
      conditionMaxInclusive = inc;
    } else if (hi === conditionMax) {
      conditionMaxInclusive = conditionMaxInclusive || inc;
    }
  }
  return { conditionMin, conditionMax, conditionMaxInclusive };
};

const resolveFittingCondition = (params: {
  readonly spec: VehicleFittingSpec;
  readonly stateDef: VehicleStateDef | undefined;
  readonly named: ReadonlySet<string>;
  readonly fitting: VehicleFittingDef;
}): ResolvedFittingCondition => {
  const { spec, stateDef, named, fitting } = params;
  const handWear = spec.wear?.[fitting.id];
  if (handWear !== undefined) {
    const cond = Math.max(0, Math.min(1, 1 - handWear));
    return { conditionMin: cond, conditionMax: cond, conditionMaxInclusive: true };
  }
  if (stateDef === undefined || named.has(fitting.id)) {
    return { conditionMin: 1, conditionMax: 1, conditionMaxInclusive: true };
  }
  const dists: ConditionDistComponent[] = [];
  if (stateDef.damaged.share < 1) {
    dists.push(conditionDistributionBounds(stateDef.condition.mean, stateDef.condition.spread));
  }
  if (stateDef.damaged.share > 0) {
    dists.push(conditionDistributionBounds(stateDef.damaged.mean, stateDef.damaged.spread));
  }
  return dists.length > 0
    ? mergeConditionDistBounds(dists)
    : { conditionMin: 1, conditionMax: 1, conditionMaxInclusive: true };
};

const initialVesselLiquid = (registry: Registry, partId: string): LiquidAmount | undefined =>
  vesselInitialLiquidForFill(registry, partId);

const drawnFuelTankLiquid = (params: {
  readonly stateDef: VehicleStateDef;
  readonly engineFuel: string | undefined;
  readonly capacity: number;
}): LiquidAmount | undefined => {
  const { stateDef, engineFuel, capacity } = params;
  if (!(engineFuel !== undefined && capacity > 0 && stateDef.fuel.dry < 1 && stateDef.fuel.most > 0)) {
    return undefined;
  }
  const maxVol = Math.floor(MAX_RNG_NEXT * stateDef.fuel.most * capacity);
  return maxVol > 0 ? { liquid: engineFuel, volumeMicrolitres: maxVol } : undefined;
};

const combineDrawnAndFactoryTankLiquids = (
  drawn: LiquidAmount | undefined,
  factory: LiquidAmount | undefined,
): readonly LiquidAmount[] => {
  if (!drawn) {
    return factory ? [factory] : [];
  }
  if (!factory) {
    return [drawn];
  }
  if (factory.liquid === drawn.liquid) {
    return [{ liquid: drawn.liquid, volumeMicrolitres: Math.max(drawn.volumeMicrolitres, factory.volumeMicrolitres) }];
  }
  // `drawVehicleState` omits the liquid override whenever the draw yields 0 (including `rng.next() === 0`),
  // leaving `factory` contents intact; a single vehicle copy gets either `drawn` or `factory`, never both.
  return [drawn, factory];
};

const resolveFittingLiquidOptions = (params: {
  readonly registry: Registry;
  readonly spec: VehicleFittingSpec;
  readonly stateDef: VehicleStateDef | undefined;
  readonly named: ReadonlySet<string>;
  readonly engineFuel: string | undefined;
  readonly fitting: VehicleFittingDef;
}): readonly LiquidAmount[] => {
  const { registry, spec, stateDef, named, engineFuel, fitting } = params;
  const override = spec.liquids?.[fitting.id];
  if (override !== undefined) {
    return override.volumeMicrolitres > 0 ? [override] : [];
  }
  const factory = initialVesselLiquid(registry, fitting.part);
  const partDef = registry.items.get(fitting.part);
  if (stateDef !== undefined && !named.has(fitting.id) && partDef?.vehicle?.capabilities.includes('fuel')) {
    const drawn = drawnFuelTankLiquid({
      stateDef,
      engineFuel,
      capacity: partDef.vessel?.capacityMicrolitres ?? 0,
    });
    return combineDrawnAndFactoryTankLiquids(drawn, factory);
  }
  return factory ? [factory] : [];
};

const fittingOwnRemovable = (registry: Registry, fitting: VehicleFittingDef): boolean => {
  const partDef = registry.items.get(fitting.part)?.vehicle;
  const service = fitting.service ?? partDef?.service;
  return Boolean(
    partDef?.mount &&
      service &&
      partDef.mount === service.mount &&
      (fitting.service || partDef.addon) &&
      !partNeedsLiftingGear(registry, fitting.part),
  );
};

const fittingBindsFillerToTank = (registry: Registry, owner: VehicleFittingDef, tankId: string): boolean => {
  if (!owner.fillers) {
    return false;
  }
  const drawn = registry.models.get(registry.items.get(owner.part)?.model ?? '')?.fillers ?? [];
  return drawn.some((port) => owner.fillers?.[port.id] === tankId);
};

const collectAccessibleFillerOwners = (params: {
  readonly registry: Registry;
  readonly tankId: string;
  readonly raw: readonly { readonly fitting: VehicleFittingDef; readonly shutCoverId: string | undefined }[];
  readonly peelable: ReadonlySet<string>;
}): VehicleFillerOwner[] => {
  const { registry, tankId, raw, peelable } = params;
  const owners: VehicleFillerOwner[] = [];
  for (const entry of raw) {
    if (!fittingBindsFillerToTank(registry, entry.fitting, tankId)) {
      continue;
    }
    if (entry.shutCoverId !== undefined && !peelable.has(entry.shutCoverId)) {
      continue;
    }
    owners.push({
      ownerId: entry.fitting.id,
      ...(entry.shutCoverId === undefined ? {} : { shutCoverId: entry.shutCoverId }),
    });
  }
  return owners;
};

const buildOutcomeFittingPlanEntry = (params: {
  readonly registry: Registry;
  readonly spec: VehicleFittingSpec;
  readonly stateDef: VehicleStateDef | undefined;
  readonly named: ReadonlySet<string>;
  readonly engineFuel: string | undefined;
  readonly presentById: ReadonlyMap<string, VehicleFittingDef>;
  readonly peelable: ReadonlySet<string>;
  readonly fitting: VehicleFittingDef;
  readonly shutCoverId: string | undefined;
  readonly fillerOwners: readonly VehicleFillerOwner[];
  readonly blockedBy: readonly string[];
  readonly service: VehicleFittingDef['service'] | undefined;
}): { readonly entry: VehicleFittingPlan; readonly liquidOptions: readonly LiquidAmount[] } => {
  const {
    registry,
    spec,
    stateDef,
    named,
    engineFuel,
    presentById,
    peelable,
    fitting,
    shutCoverId,
    fillerOwners,
    blockedBy,
    service,
  } = params;
  const coverPeelable = shutCoverId !== undefined && peelable.has(shutCoverId);
  const permanentlyShut = shutCoverId !== undefined && !coverPeelable;
  const keepKit = !permanentlyShut && (stateDef === undefined || named.has(fitting.id) || stateDef.kit > 0);
  const stowed: VehicleStowedEntry[] = keepKit
    ? Object.entries(fitting.stowed ?? {}).map(([slot, item]) => ({
        item,
        ...(fitting.stowedFill?.[slot] ? { fillRange: fitting.stowedFill[slot] } : {}),
      }))
    : [];
  const liquidOptions = permanentlyShut
    ? []
    : resolveFittingLiquidOptions({ registry, spec, stateDef, named, engineFuel, fitting });
  const [liquid] = liquidOptions;
  const charge = resolveFittingCharge({ registry, spec, stateDef, named, fitting });
  const condition = resolveFittingCondition({ spec, stateDef, named, fitting });
  return {
    entry: {
      id: fitting.id,
      part: fitting.part,
      supportedBy: fitting.supportedBy.filter((support) => presentById.has(support)),
      blockedBy,
      removable: peelable.has(fitting.id),
      ...(coverPeelable ? { shutCoverId } : {}),
      ...(!permanentlyShut && fillerOwners.length > 0 ? { fillerOwners } : {}),
      ...(fitting.service ? { serviceMount: fitting.service.mount } : {}),
      qualities: Object.entries(service?.qualities ?? {}),
      stowed,
      chargeShare: charge.chargeShare,
      ...(charge.chargeMicrojoules === undefined ? {} : { chargeMicrojoules: charge.chargeMicrojoules }),
      conditionMin: condition.conditionMin,
      conditionMax: condition.conditionMax,
      conditionMaxInclusive: condition.conditionMaxInclusive,
      ...(condition.conditionSupport ? { conditionSupport: condition.conditionSupport } : {}),
      ...(liquid ? { liquid } : {}),
    },
    liquidOptions,
  };
};

const expandConcreteVehicleLiquidBranches = (params: {
  readonly baseOutcomeKey: string;
  readonly baseSpec: VehicleFittingSpec;
  readonly built: readonly { readonly entry: VehicleFittingPlan; readonly liquidOptions: readonly LiquidAmount[] }[];
  readonly maxBranches: number;
}): { readonly outcomes: readonly VehicleDrawOutcome[]; readonly truncated: boolean } => {
  const { baseOutcomeKey, baseSpec, built, maxBranches } = params;
  const branchIndices: number[] = [];
  for (let i = 0; i < built.length; i += 1) {
    if (built[i]!.liquidOptions.length > 1) {
      branchIndices.push(i);
    }
  }
  if (branchIndices.length === 0) {
    return {
      outcomes: [{ outcomeKey: baseOutcomeKey, spec: baseSpec, plan: built.map((b) => b.entry) }],
      truncated: false,
    };
  }
  const outcomes: VehicleDrawOutcome[] = [];
  let truncated = false;
  const picks: number[] = [];
  const walk = (depth: number): void => {
    if (truncated) {
      return;
    }
    if (depth === branchIndices.length) {
      if (outcomes.length >= maxBranches) {
        truncated = true;
        return;
      }
      const plan = built.map((b) => b.entry);
      const tagParts: string[] = [];
      for (let k = 0; k < branchIndices.length; k += 1) {
        const idx = branchIndices[k]!;
        const liq = built[idx]!.liquidOptions[picks[k]!]!;
        plan[idx] = { ...plan[idx]!, liquid: liq };
        tagParts.push(`${plan[idx]!.id}=${liq.liquid}:${liq.volumeMicrolitres}`);
      }
      outcomes.push({
        outcomeKey: `${baseOutcomeKey}\0liq:${tagParts.join(',')}`,
        spec: baseSpec,
        plan,
      });
      return;
    }
    const opts = built[branchIndices[depth]!]!.liquidOptions;
    for (let optIdx = 0; optIdx < opts.length; optIdx += 1) {
      picks.push(optIdx);
      walk(depth + 1);
      picks.pop();
    }
  };
  walk(0);
  return { outcomes, truncated };
};

const buildConcreteVehicleOutcomes = (params: {
  readonly registry: Registry;
  readonly spec: VehicleFittingSpec;
  readonly baseSpecKey: string;
  readonly blueprint: NonNullable<ReturnType<Registry['vehicleBlueprints']['get']>>;
  readonly stateDef: VehicleStateDef | undefined;
  readonly gone: ReadonlySet<string>;
  readonly maxBranches?: number | undefined;
}): { readonly outcomes: readonly VehicleDrawOutcome[]; readonly truncated: boolean } => {
  const { registry, spec, baseSpecKey, blueprint, stateDef, gone, maxBranches = MAX_WRECK_DRAW_CANDIDATES } = params;
  const present = blueprint.fittings.filter(({ id }) => !gone.has(id));
  const presentById = new Map(present.map((f) => [f.id, f]));
  const openIds = new Set(spec.open ?? []);
  const named = new Set(namedToKeep(spec));
  const engineFuel = blueprint.fittings
    .map(({ part }) => registry.items.get(part)?.vehicle?.engine?.fuel)
    .find((fuel) => fuel !== undefined);

  const raw = present.map((fitting) => {
    const partDef = registry.items.get(fitting.part)?.vehicle;
    const service = fitting.service ?? partDef?.service;
    const cover = fitting.behind === undefined ? undefined : presentById.get(fitting.behind);
    const shutCover = isShutNonOpeningCover(registry, cover, openIds) ? cover : undefined;
    const blockedBy = present
      .filter((other) => other.id !== fitting.id && (other.supportedBy.includes(fitting.id) || other === shutCover))
      .map((other) => other.id);
    return {
      fitting,
      shutCoverId: shutCover?.id,
      blockedBy,
      ownRemovable: fittingOwnRemovable(registry, fitting),
      service,
    };
  });
  const peelable = computePeelableFittingIds(
    raw.map((r) => ({ id: r.fitting.id, ownRemovable: r.ownRemovable, blockedBy: r.blockedBy })),
  );

  const built = raw.map(({ fitting, shutCoverId, blockedBy, service }) =>
    buildOutcomeFittingPlanEntry({
      registry,
      spec,
      stateDef,
      named,
      engineFuel,
      presentById,
      peelable,
      fitting,
      shutCoverId,
      fillerOwners:
        registry.items.get(fitting.part)?.vessel === undefined
          ? []
          : collectAccessibleFillerOwners({ registry, tankId: fitting.id, raw, peelable }),
      blockedBy,
      service,
    }),
  );

  const sortedGone = [...gone].sort(compareCodeUnits);
  return expandConcreteVehicleLiquidBranches({
    baseOutcomeKey: `${baseSpecKey}\0gone:${sortedGone.join(',')}`,
    baseSpec: { ...spec, removed: sortedGone },
    built,
    maxBranches,
  });
};

type AddonHostCapability = keyof typeof VEHICLE_ADDON_FACES;

const hasAddonHostCapability = (registry: Registry, part: string): boolean =>
  (registry.items.get(part)?.vehicle?.capabilities ?? []).some((cap) => Object.hasOwn(VEHICLE_ADDON_FACES, cap));

const canPlaceVehicleFitting = (registry: Registry, part: string): boolean => {
  const item = registry.items.get(part);
  return Boolean(item?.vehicle && item.model !== undefined && registry.models.get(item.model)?.parts);
};

const addonObstructorsDominated = (
  a: ReadonlyMap<string, ReadonlySet<string>>,
  b: ReadonlyMap<string, ReadonlySet<string>>,
): boolean => {
  for (const [hostId, obsB] of b) {
    const obsA = a.get(hostId);
    if (!obsA) {
      return false;
    }
    for (const obsId of obsA) {
      if (!obsB.has(obsId)) {
        return false;
      }
    }
  }
  return true;
};

const clearanceRegionReduced = (
  pairClearance: ReadonlyMap<string, number>,
  openClearance: ReadonlyMap<string, number>,
): boolean => {
  for (const [cellKey, openHeight] of openClearance) {
    const pairHeight = pairClearance.get(cellKey);
    if (pairHeight === undefined || pairHeight + 1e-6 < openHeight) {
      return true;
    }
  }
  return false;
};

const collectAddonHostObstructors = (params: {
  readonly placedHost: ReturnType<typeof placeFitting>;
  readonly caps: readonly AddonHostCapability[];
  readonly placed: readonly ReturnType<typeof placeFitting>[];
  readonly cell: number;
}): ReadonlySet<string> => {
  const { placedHost, caps, placed, cell } = params;
  const obstructors = new Set<string>();
  for (const cap of caps) {
    const openRegion = placementRegion([placedHost], placedHost.id, cell, { requires: cap });
    if (!openRegion || openRegion.clearance.size === 0) {
      continue;
    }
    for (const other of placed) {
      if (other.id === placedHost.id || obstructors.has(other.id)) {
        continue;
      }
      const pairRegion = placementRegion([placedHost, other], placedHost.id, cell, { requires: cap });
      if (!pairRegion || clearanceRegionReduced(pairRegion.clearance, openRegion.clearance)) {
        obstructors.add(other.id);
      }
    }
  }
  return obstructors;
};

const EMPTY_ADDON_OBSTRUCTORS: ReadonlyMap<string, ReadonlySet<string>> = new Map();

const isEligibleAddonHostPart = (registry: Registry, partId: string): boolean =>
  hasAddonHostCapability(registry, partId) && canPlaceVehicleFitting(registry, partId);

const appendMountAddonHostParts = (params: {
  readonly registry: Registry;
  readonly mount: string;
  readonly excludePart: string;
  readonly addonHostPartsByMount?: ReadonlyMap<string, readonly string[]> | undefined;
  readonly parts: string[];
}): void => {
  const { registry, mount, excludePart, addonHostPartsByMount, parts } = params;
  if (addonHostPartsByMount === undefined) {
    for (const item of registry.items.values()) {
      if (item.id !== excludePart && item.vehicle?.mount === mount && isEligibleAddonHostPart(registry, item.id)) {
        parts.push(item.id);
      }
    }
    return;
  }
  for (const partId of addonHostPartsByMount.get(mount) ?? []) {
    if (partId !== excludePart && isEligibleAddonHostPart(registry, partId)) {
      parts.push(partId);
    }
  }
};

const candidateAddonHostPartsForFitting = (
  registry: Registry,
  f: VehicleFittingDef,
  addonHostPartsByMount?: ReadonlyMap<string, readonly string[]>,
): readonly string[] => {
  const parts: string[] = [];
  if (isEligibleAddonHostPart(registry, f.part)) {
    parts.push(f.part);
  }
  const mount = f.service?.mount;
  if (mount !== undefined) {
    appendMountAddonHostParts({ registry, mount, excludePart: f.part, addonHostPartsByMount, parts });
  }
  return parts;
};

const collectFittingCandidateObstructors = (params: {
  readonly registry: Registry;
  readonly fitting: VehicleFittingDef;
  readonly parts: readonly string[];
  readonly placed: readonly ReturnType<typeof placeFitting>[];
  readonly placedById: ReadonlyMap<string, ReturnType<typeof placeFitting>>;
  readonly cell: number;
}): ReadonlySet<string> => {
  const { registry, fitting, parts, placed, placedById, cell } = params;
  const obstructors = new Set<string>();
  for (const part of parts) {
    const placedHost =
      part === fitting.part ? placedById.get(fitting.id) : placeFitting(registry, { ...fitting, part });
    if (!placedHost) {
      continue;
    }
    const caps = (registry.items.get(part)?.vehicle?.capabilities ?? []).filter((cap) =>
      Object.hasOwn(VEHICLE_ADDON_FACES, cap),
    ) as AddonHostCapability[];
    for (const obsId of collectAddonHostObstructors({ placedHost, caps, placed, cell })) {
      obstructors.add(obsId);
    }
  }
  return obstructors;
};

/**
 * Maps each add-on host fitting id in `fittings` (including serviceable sites whose mount accepts
 * an add-on host part) to the set of other fitting ids in `fittings` whose collision narrows that
 * host's open (unobstructed) placement region.
 */
export const addonHostObstructorIds = (
  registry: Registry,
  fittings: readonly VehicleFittingDef[],
  addonHostPartsByMount?: ReadonlyMap<string, readonly string[]>,
): ReadonlyMap<string, ReadonlySet<string>> => {
  const hostCandidates = fittings
    .map((f) => ({ fitting: f, parts: candidateAddonHostPartsForFitting(registry, f, addonHostPartsByMount) }))
    .filter(({ parts }) => parts.length > 0);
  if (hostCandidates.length === 0) {
    return EMPTY_ADDON_OBSTRUCTORS;
  }
  const cell = claimed(registry.inventory, 'player')?.cellMetres;
  if (cell === undefined || !fittings.every((f) => canPlaceVehicleFitting(registry, f.part))) {
    return EMPTY_ADDON_OBSTRUCTORS;
  }
  const placed = fittings.map((f) => placeFitting(registry, f));
  const placedById = new Map(placed.map((p) => [p.id, p]));
  const out = new Map<string, ReadonlySet<string>>();
  for (const { fitting, parts } of hostCandidates) {
    const obstructors = collectFittingCandidateObstructors({ registry, fitting, parts, placed, placedById, cell });
    if (obstructors.size > 0) {
      out.set(fitting.id, obstructors);
    }
  }
  return out;
};

const removedFittingUnblocksService = (params: {
  readonly registry: Registry;
  readonly blueprint: NonNullable<ReturnType<Registry['vehicleBlueprints']['get']>>;
  readonly present: readonly VehicleFittingDef[];
  readonly coverValuable: ReadonlySet<string>;
  readonly peelValuable: ReadonlySet<string>;
  readonly openIds: ReadonlySet<string>;
  readonly extraGone: ReadonlySet<string>;
  readonly vehicleSurvives: boolean;
  readonly removed: VehicleFittingDef;
}): boolean => {
  const { registry, blueprint, present, coverValuable, peelValuable, openIds, extraGone, vehicleSurvives, removed } =
    params;
  const shutNonOpening = isShutNonOpeningCover(registry, removed, openIds);
  if (
    present.some((f) => !extraGone.has(f.id) && coverValuable.has(f.id) && f.behind === removed.id && shutNonOpening) ||
    removed.supportedBy.some((supId) => !extraGone.has(supId) && peelValuable.has(supId))
  ) {
    return true;
  }
  if (!vehicleSurvives) {
    return false;
  }
  if (
    shutNonOpening &&
    blueprint.fittings.some((f) => f.service !== undefined && extraGone.has(f.id) && f.behind === removed.id)
  ) {
    return true;
  }
  return (
    removed.service !== undefined &&
    (!fittingOwnRemovable(registry, removed) || present.some((d) => d.supportedBy.includes(removed.id)))
  );
};

const extraGoneObstructsSurvivingAddonHost = (
  addonObstructorsByHost: ReadonlyMap<string, ReadonlySet<string>>,
  serviceableHostIds: ReadonlySet<string>,
  alwaysGone: ReadonlySet<string>,
  extraGone: ReadonlySet<string>,
): boolean => {
  for (const [hostId, obstructors] of addonObstructorsByHost) {
    if (extraGone.has(hostId) && !serviceableHostIds.has(hostId)) {
      continue;
    }
    for (const removedId of extraGone) {
      if (!alwaysGone.has(removedId) && obstructors.has(removedId)) {
        return true;
      }
    }
  }
  return false;
};

const unitUnblocksValuableFitting = (params: {
  readonly registry: Registry;
  readonly blueprint: NonNullable<ReturnType<Registry['vehicleBlueprints']['get']>>;
  readonly present: readonly VehicleFittingDef[];
  readonly presentById: ReadonlyMap<string, VehicleFittingDef>;
  readonly coverValuable: ReadonlySet<string>;
  readonly peelValuable: ReadonlySet<string>;
  readonly openIds: ReadonlySet<string>;
  readonly alwaysGone: ReadonlySet<string>;
  readonly addonObstructorsByHost: ReadonlyMap<string, ReadonlySet<string>>;
  readonly serviceableHostIds: ReadonlySet<string>;
  readonly unit: VehicleDrawUnit;
}): boolean => {
  const {
    registry,
    blueprint,
    present,
    presentById,
    coverValuable,
    peelValuable,
    openIds,
    alwaysGone,
    addonObstructorsByHost,
    serviceableHostIds,
    unit,
  } = params;
  const extraGone = fallenWith(blueprint.fittings, [...alwaysGone, ...unit.fittings]);
  const vehicleSurvives = extraGone.size < blueprint.fittings.length;
  for (const removedId of extraGone) {
    if (alwaysGone.has(removedId)) {
      continue;
    }
    const removed = presentById.get(removedId);
    if (
      removed &&
      removedFittingUnblocksService({
        registry,
        blueprint,
        present,
        coverValuable,
        peelValuable,
        openIds,
        extraGone,
        vehicleSurvives,
        removed,
      })
    ) {
      return true;
    }
  }
  return (
    vehicleSurvives &&
    addonObstructorsByHost.size > 0 &&
    extraGoneObstructsSurvivingAddonHost(addonObstructorsByHost, serviceableHostIds, alwaysGone, extraGone)
  );
};

const collectValuableFittingSets = (
  registry: Registry,
  present: readonly VehicleFittingDef[],
  presentById: ReadonlyMap<string, VehicleFittingDef>,
): { readonly coverValuable: Set<string>; readonly peelValuable: Set<string> } => {
  const coverValuable = new Set<string>();
  const peelValuable = new Set<string>();
  for (const f of present) {
    const removable = fittingOwnRemovable(registry, f);
    if (removable) {
      peelValuable.add(f.id);
    }
    const hasBoundFiller = Object.values(f.fillers ?? {}).some((tankId) => tankId !== null && presentById.has(tankId));
    if (
      removable ||
      Object.keys(f.stowed ?? {}).length > 0 ||
      registry.items.get(f.part)?.vessel !== undefined ||
      hasBoundFiller
    ) {
      coverValuable.add(f.id);
    }
  }
  return { coverValuable, peelValuable };
};

const collectUsefulBlockerUnits = (params: {
  readonly registry: Registry;
  readonly blueprint: NonNullable<ReturnType<Registry['vehicleBlueprints']['get']>>;
  readonly stateDef: VehicleStateDef;
  readonly openIds: ReadonlySet<string>;
  readonly alwaysGone: ReadonlySet<string>;
  readonly remainingUnits: readonly VehicleDrawUnit[];
  readonly addonObstructorsByHost: ReadonlyMap<string, ReadonlySet<string>>;
  readonly serviceableHostIds: ReadonlySet<string>;
}): readonly VehicleDrawUnit[] => {
  const {
    registry,
    blueprint,
    stateDef,
    openIds,
    alwaysGone,
    remainingUnits,
    addonObstructorsByHost,
    serviceableHostIds,
  } = params;
  const present = blueprint.fittings.filter(({ id }) => !alwaysGone.has(id));
  const presentById = new Map(present.map((f) => [f.id, f]));
  const { coverValuable, peelValuable } = collectValuableFittingSets(registry, present, presentById);
  return remainingUnits.filter(
    (unit) =>
      (stateDef.groups[unit.group]?.gone ?? 0) > 0 &&
      unitUnblocksValuableFitting({
        registry,
        blueprint,
        present,
        presentById,
        coverValuable,
        peelValuable,
        openIds,
        alwaysGone,
        addonObstructorsByHost,
        serviceableHostIds,
        unit,
      }),
  );
};

interface GatedCoverResources {
  readonly liquids: Map<string, number>;
  readonly stowed: Map<string, number>;
  readonly coverBlockedBy: ReadonlySet<string>;
}

interface VacantSiteAccess {
  readonly coverId: string | undefined;
  readonly coverRemovable: boolean;
  readonly coverBlockedBy: ReadonlySet<string>;
}

interface DominanceContext {
  readonly registry: Registry;
  readonly blueprint: NonNullable<ReturnType<Registry['vehicleBlueprints']['get']>>;
  readonly fittingById: ReadonlyMap<string, VehicleFittingDef>;
  readonly supportRefIds: ReadonlySet<string>;
  readonly openIds: ReadonlySet<string>;
  readonly addonObstructorsByHost: ReadonlyMap<string, ReadonlySet<string>>;
}

const addFittingStowedToMap = (fit: VehicleFittingPlan, stowed: Map<string, number>): void => {
  for (const s of fit.stowed) {
    const k = `${s.item}\0${s.fillRange?.[0] ?? ''}\0${s.fillRange?.[1] ?? ''}`;
    stowed.set(k, (stowed.get(k) ?? 0) + 1);
  }
};

const addFittingLiquidToMap = (fit: VehicleFittingPlan, liquids: Map<string, number>): void => {
  if (fit.liquid && fit.liquid.volumeMicrolitres > 0) {
    liquids.set(fit.liquid.liquid, (liquids.get(fit.liquid.liquid) ?? 0) + fit.liquid.volumeMicrolitres);
  }
};

const addFittingResourcesToMaps = (
  fit: VehicleFittingPlan,
  liquids: Map<string, number>,
  stowed: Map<string, number>,
): void => {
  if (tankHasImmediateMountedFiller(fit)) {
    addFittingLiquidToMap(fit, liquids);
  }
  addFittingStowedToMap(fit, stowed);
};

const collectOutcomeVacantSites = (
  ctx: DominanceContext,
  planById: ReadonlyMap<string, VehicleFittingPlan>,
): Map<string, VacantSiteAccess> => {
  const vacantSites = new Map<string, VacantSiteAccess>();
  if (planById.size === 0) {
    return vacantSites;
  }
  for (const f of ctx.blueprint.fittings) {
    if (f.service === undefined || planById.has(f.id)) {
      continue;
    }
    const coverDef = f.behind === undefined ? undefined : ctx.fittingById.get(f.behind);
    const shutCoverId =
      coverDef !== undefined && planById.has(coverDef.id) && isShutNonOpeningCover(ctx.registry, coverDef, ctx.openIds)
        ? coverDef.id
        : undefined;
    const coverPlan = shutCoverId === undefined ? undefined : planById.get(shutCoverId);
    vacantSites.set(f.id, {
      coverId: shutCoverId,
      coverRemovable: coverPlan === undefined ? true : coverPlan.removable,
      coverBlockedBy: new Set(coverPlan?.blockedBy ?? []),
    });
  }
  return vacantSites;
};

const getOrCreateGatedBucket = (
  coverId: string,
  planById: ReadonlyMap<string, VehicleFittingPlan>,
  gatedByCover: Map<string, GatedCoverResources>,
): GatedCoverResources => {
  let gated = gatedByCover.get(coverId);
  if (!gated) {
    gated = {
      liquids: new Map(),
      stowed: new Map(),
      coverBlockedBy: new Set(planById.get(coverId)?.blockedBy ?? []),
    };
    gatedByCover.set(coverId, gated);
  }
  return gated;
};

const recordGatedFittingResources = (
  fit: VehicleFittingPlan,
  planById: ReadonlyMap<string, VehicleFittingPlan>,
  gatedByCover: Map<string, GatedCoverResources>,
): void => {
  if (fit.shutCoverId !== undefined && fit.stowed.length > 0) {
    addFittingStowedToMap(fit, getOrCreateGatedBucket(fit.shutCoverId, planById, gatedByCover).stowed);
  }
  if (!(fit.liquid && fit.liquid.volumeMicrolitres > 0) || tankHasImmediateMountedFiller(fit)) {
    return;
  }
  if (fit.shutCoverId !== undefined) {
    const canUnlock = fit.fillerOwners?.some((o) => o.shutCoverId === undefined || o.shutCoverId === fit.shutCoverId);
    if (canUnlock) {
      addFittingLiquidToMap(fit, getOrCreateGatedBucket(fit.shutCoverId, planById, gatedByCover).liquids);
    }
    return;
  }
  const seenCovers = new Set<string>();
  for (const owner of fit.fillerOwners ?? []) {
    if (owner.shutCoverId !== undefined && !seenCovers.has(owner.shutCoverId)) {
      seenCovers.add(owner.shutCoverId);
      addFittingLiquidToMap(fit, getOrCreateGatedBucket(owner.shutCoverId, planById, gatedByCover).liquids);
    }
  }
};

const collectOutcomeAddonObstructors = (
  ctx: DominanceContext,
  planById: ReadonlyMap<string, VehicleFittingPlan>,
  vacantSites: ReadonlyMap<string, VacantSiteAccess>,
): Map<string, ReadonlySet<string>> => {
  const out = new Map<string, ReadonlySet<string>>();
  for (const [hostId, allObs] of ctx.addonObstructorsByHost) {
    if (!(planById.has(hostId) || vacantSites.has(hostId))) {
      continue;
    }
    const presentObs = new Set<string>();
    for (const obsId of allObs) {
      if (planById.has(obsId)) {
        presentObs.add(obsId);
      }
    }
    out.set(hostId, presentObs);
  }
  return out;
};

const summarizeOutcomeForDominance = (ctx: DominanceContext, outcome: VehicleDrawOutcome) => {
  const liquids = new Map<string, number>();
  const stowed = new Map<string, number>();
  const gatedByCover = new Map<string, GatedCoverResources>();
  const removable = new Map<string, { readonly chargeShare: number; readonly blockedBy: ReadonlySet<string> }>();
  const presentSupportIds = new Set<string>();
  const planById = new Map(outcome.plan.map((fit) => [fit.id, fit]));
  for (const fit of outcome.plan) {
    if (!fit.removable || ctx.supportRefIds.has(fit.id) || hasAddonHostCapability(ctx.registry, fit.part)) {
      presentSupportIds.add(fit.id);
    }
    for (const owner of fit.fillerOwners ?? []) {
      presentSupportIds.add(owner.ownerId);
    }
    if (fit.shutCoverId === undefined) {
      addFittingResourcesToMaps(fit, liquids, stowed);
      recordGatedFittingResources(fit, planById, gatedByCover);
    } else {
      recordGatedFittingResources(fit, planById, gatedByCover);
    }
    if (fit.removable) {
      removable.set(fit.id, { chargeShare: fit.chargeShare, blockedBy: new Set(fit.blockedBy) });
    }
  }
  const vacantSites = collectOutcomeVacantSites(ctx, planById);
  return {
    outcome,
    survives: outcome.plan.length > 0,
    presentSupportIds,
    vacantSites,
    addonObstructors: collectOutcomeAddonObstructors(ctx, planById, vacantSites),
    liquids,
    stowed,
    gatedByCover,
    removable,
  };
};

type OutcomeDomSummary = ReturnType<typeof summarizeOutcomeForDominance>;

const vacantAccessDominates = (a: VacantSiteAccess, b: VacantSiteAccess): boolean => {
  if (a.coverId === undefined) {
    return true;
  }
  if (b.coverId === undefined || a.coverId !== b.coverId) {
    return false;
  }
  if (!b.coverRemovable) {
    return true;
  }
  return a.coverRemovable && [...a.coverBlockedBy].every((bl) => b.coverBlockedBy.has(bl));
};

const vacantSitesDominated = (
  a: ReadonlyMap<string, VacantSiteAccess>,
  b: ReadonlyMap<string, VacantSiteAccess>,
): boolean => {
  for (const [fitId, vacB] of b) {
    const vacA = a.get(fitId);
    if (!(vacA && vacantAccessDominates(vacA, vacB))) {
      return false;
    }
  }
  return true;
};

const removableMapDominates = (a: OutcomeDomSummary['removable'], b: OutcomeDomSummary['removable']): boolean => {
  for (const [fitId, infoB] of b) {
    const infoA = a.get(fitId);
    if (!infoA || infoA.chargeShare + 1e-12 < infoB.chargeShare) {
      return false;
    }
    for (const bl of infoA.blockedBy) {
      if (!infoB.blockedBy.has(bl)) {
        return false;
      }
    }
  }
  return true;
};

const consumeDominanceSurplus = (
  needed: ReadonlyMap<string, number>,
  matchedGated: ReadonlyMap<string, number> | undefined,
  freeSurplus: Map<string, number>,
): boolean => {
  for (const [key, need] of needed) {
    const coveredByGated = matchedGated?.get(key) ?? 0;
    const shortfall = need - coveredByGated;
    if (shortfall <= 0) {
      continue;
    }
    const avail = freeSurplus.get(key) ?? 0;
    if (avail < shortfall) {
      return false;
    }
    freeSurplus.set(key, avail - shortfall);
  }
  return true;
};

const gatedCoverResourcesDominated = (
  a: OutcomeDomSummary,
  b: OutcomeDomSummary,
  freeLiqSurplus: Map<string, number>,
  freeStowSurplus: Map<string, number>,
): boolean => {
  for (const [coverId, gB] of b.gatedByCover) {
    const gA = a.gatedByCover.get(coverId);
    const sameCoverOk =
      gA !== undefined && a.removable.has(coverId) && [...gA.coverBlockedBy].every((bl) => gB.coverBlockedBy.has(bl));
    if (
      !(
        consumeDominanceSurplus(gB.liquids, sameCoverOk ? gA.liquids : undefined, freeLiqSurplus) &&
        consumeDominanceSurplus(gB.stowed, sameCoverOk ? gA.stowed : undefined, freeStowSurplus)
      )
    ) {
      return false;
    }
  }
  return true;
};

const computeMapSurplus = (
  a: ReadonlyMap<string, number>,
  b: ReadonlyMap<string, number>,
): Map<string, number> | undefined => {
  const surplus = new Map<string, number>(a);
  for (const [key, need] of b) {
    const have = surplus.get(key) ?? 0;
    if (have < need) {
      return undefined;
    }
    surplus.set(key, have - need);
  }
  return surplus;
};

const outcomeSummaryDominates = (a: OutcomeDomSummary, b: OutcomeDomSummary): boolean => {
  if (b.survives && !a.survives) {
    return false;
  }
  for (const id of b.presentSupportIds) {
    if (!a.presentSupportIds.has(id)) {
      return false;
    }
  }
  if (!vacantSitesDominated(a.vacantSites, b.vacantSites)) {
    return false;
  }
  if (!addonObstructorsDominated(a.addonObstructors, b.addonObstructors)) {
    return false;
  }
  const freeLiqSurplus = computeMapSurplus(a.liquids, b.liquids);
  if (!freeLiqSurplus) {
    return false;
  }
  const freeStowSurplus = computeMapSurplus(a.stowed, b.stowed);
  if (!freeStowSurplus) {
    return false;
  }
  if (!removableMapDominates(a.removable, b.removable)) {
    return false;
  }
  return gatedCoverResourcesDominated(a, b, freeLiqSurplus, freeStowSurplus);
};

const pruneDominatedVehicleOutcomes = (
  ctx: DominanceContext,
  outcomes: readonly VehicleDrawOutcome[],
): readonly VehicleDrawOutcome[] => {
  const summaries = outcomes.map((outcome) => summarizeOutcomeForDominance(ctx, outcome));
  const kept: OutcomeDomSummary[] = [];
  for (const cand of summaries) {
    if (kept.some((prev) => outcomeSummaryDominates(prev, cand))) {
      continue;
    }
    for (let i = kept.length - 1; i >= 0; i -= 1) {
      if (outcomeSummaryDominates(cand, kept[i]!)) {
        kept.splice(i, 1);
      }
    }
    kept.push(cand);
  }
  return kept.map((k) => k.outcome);
};

const MAX_WRECK_DRAW_STEPS = MAX_WRECK_DRAW_CANDIDATES * 4;

const goneSetKey = (gone: ReadonlySet<string>): string => [...gone].sort(compareCodeUnits).join('\0');

const orderUsefulBlockersByCascade = (
  blueprint: NonNullable<ReturnType<Registry['vehicleBlueprints']['get']>>,
  alwaysGone: ReadonlySet<string>,
  usefulBlockers: readonly VehicleDrawUnit[],
): readonly VehicleDrawUnit[] => {
  if (usefulBlockers.length <= 1) {
    return usefulBlockers;
  }
  const scores = new Map(
    usefulBlockers.map((u) => [u, fallenWith(blueprint.fittings, [...alwaysGone, ...u.fittings]).size]),
  );
  return [...usefulBlockers].sort((a, b) => (scores.get(b) ?? 0) - (scores.get(a) ?? 0));
};

const advanceImpliedBlockerIndex = (params: {
  readonly ordered: readonly VehicleDrawUnit[];
  readonly allMustSet: ReadonlySet<VehicleDrawUnit>;
  readonly currentGone: ReadonlySet<string>;
  readonly hasMust: boolean;
  readonly startIdx: number;
}): number => {
  const { ordered, allMustSet, currentGone, hasMust, startIdx } = params;
  let idx = startIdx;
  while (
    idx < ordered.length &&
    (hasMust || !allMustSet.has(ordered[idx]!)) &&
    ordered[idx]!.fittings.every((id) => currentGone.has(id))
  ) {
    idx += 1;
  }
  return idx;
};

const enumerateCandidateDrawGoneSets = (params: {
  readonly blueprint: NonNullable<ReturnType<Registry['vehicleBlueprints']['get']>>;
  readonly alwaysGone: ReadonlySet<string>;
  readonly allMustSet: ReadonlySet<VehicleDrawUnit>;
  readonly mustChoices: readonly VehicleDrawUnit[];
  readonly usefulBlockers: readonly VehicleDrawUnit[];
}): { readonly goneSets: readonly ReadonlySet<string>[]; readonly truncated: boolean; readonly drawVisits: number } => {
  const { blueprint, alwaysGone, allMustSet, mustChoices, usefulBlockers } = params;
  const ordered = orderUsefulBlockersByCascade(blueprint, alwaysGone, usefulBlockers);
  const seen = new Map<string, ReadonlySet<string>>();
  const visitedPrefixes = new Set<string>();
  let steps = 0;
  let drawVisits = 0;
  let truncated = false;
  const recordGone = (gone: ReadonlySet<string>): void => {
    const key = goneSetKey(gone);
    if (seen.has(key)) {
      return;
    }
    if (seen.size >= MAX_WRECK_DRAW_CANDIDATES) {
      truncated = true;
      return;
    }
    seen.set(key, gone);
  };
  const emitDrawAtLeaf = (currentGone: ReadonlySet<string>, hasMust: boolean): void => {
    if (mustChoices.length === 0 || hasMust) {
      drawVisits += 1;
      recordGone(currentGone);
      return;
    }
    for (const m of mustChoices) {
      drawVisits += 1;
      recordGone(fallenWith(blueprint.fittings, [...currentGone, ...m.fittings]));
      if (truncated) {
        return;
      }
    }
  };
  const walk = (startIdx: number, currentGone: ReadonlySet<string>, hasMust: boolean): void => {
    if (truncated) {
      return;
    }
    drawVisits += 1;
    const idx = advanceImpliedBlockerIndex({ ordered, allMustSet, currentGone, hasMust, startIdx });
    if (idx === ordered.length) {
      emitDrawAtLeaf(currentGone, hasMust);
      return;
    }
    const prefixKey = `${idx}\0${hasMust ? 1 : 0}\0${goneSetKey(currentGone)}`;
    if (visitedPrefixes.has(prefixKey)) {
      return;
    }
    if (steps >= MAX_WRECK_DRAW_STEPS) {
      truncated = true;
      return;
    }
    steps += 1;
    visitedPrefixes.add(prefixKey);
    const unit = ordered[idx]!;
    const unitIsMust = allMustSet.has(unit);
    walk(idx + 1, currentGone, hasMust);
    const nextGone = unit.fittings.every((id) => currentGone.has(id))
      ? currentGone
      : fallenWith(blueprint.fittings, [...currentGone, ...unit.fittings]);
    walk(idx + 1, nextGone, hasMust || unitIsMust);
  };
  walk(0, alwaysGone, false);
  return { goneSets: [...seen.values()], truncated, drawVisits };
};

const selectMustTakeChoices = (params: {
  readonly registry: Registry;
  readonly blueprint: NonNullable<ReturnType<Registry['vehicleBlueprints']['get']>>;
  readonly openIds: ReadonlySet<string>;
  readonly alwaysGone: ReadonlySet<string>;
  readonly allMustUnits: readonly VehicleDrawUnit[];
  readonly addonObstructorsByHost: ReadonlyMap<string, ReadonlySet<string>>;
  readonly serviceableHostIds: ReadonlySet<string>;
}): readonly VehicleDrawUnit[] => {
  const { registry, blueprint, openIds, alwaysGone, allMustUnits, addonObstructorsByHost, serviceableHostIds } = params;
  const alwaysGoneRep = allMustUnits.find((u) => u.fittings.every((id) => alwaysGone.has(id)));
  if (!alwaysGoneRep) {
    return allMustUnits;
  }
  const present = blueprint.fittings.filter(({ id }) => !alwaysGone.has(id));
  const presentById = new Map(present.map((f) => [f.id, f]));
  const { coverValuable, peelValuable } = collectValuableFittingSets(registry, present, presentById);
  const choices: VehicleDrawUnit[] = [alwaysGoneRep];
  for (const unit of allMustUnits) {
    if (
      !unit.fittings.every((id) => alwaysGone.has(id)) &&
      unitUnblocksValuableFitting({
        registry,
        blueprint,
        present,
        presentById,
        coverValuable,
        peelValuable,
        openIds,
        alwaysGone,
        addonObstructorsByHost,
        serviceableHostIds,
        unit,
      })
    ) {
      choices.push(unit);
    }
  }
  return choices;
};

/**
 * Computes Pareto-non-dominated concrete wreck/vehicle draw outcomes for `spec`, preserving joint
 * compatibility across `mustTake` groups, optional blockers, non-opening `behind` covers, kit, fuel,
 * and battery charge. Reports `truncated: true` if candidate enumeration hits `MAX_WRECK_DRAW_CANDIDATES`.
 */
export const vehicleDrawOutcomes = (
  registry: Registry,
  spec: VehicleFittingSpec,
  addonHostPartsByMount?: ReadonlyMap<string, readonly string[]>,
): VehicleDrawOutcomesResult => {
  const blueprint = registry.vehicleBlueprints.get(spec.blueprint);
  if (!blueprint) {
    return { outcomes: [], truncated: false, drawVisits: 0 };
  }
  const baseSpecKey = vehicleFittingSpecKey(spec);
  const stateDef = spec.state === undefined ? undefined : registry.vehicleStates.get(spec.state);
  if (!stateDef) {
    const gone = fallenWith(blueprint.fittings, spec.removed ?? []);
    return {
      ...buildConcreteVehicleOutcomes({ registry, spec, baseSpecKey, blueprint, stateDef: undefined, gone }),
      drawVisits: 1,
    };
  }
  const { units, goneByHand } = vehicleStateDrawInfo(registry, stateDef, blueprint, spec);
  const alwaysGoneUnits = units.filter((u) => (stateDef.groups[u.group]?.gone ?? 0) >= 1);
  let alwaysGone = fallenWith(blueprint.fittings, [
    ...(spec.removed ?? []),
    ...alwaysGoneUnits.flatMap((u) => u.fittings),
  ]);
  const allMustUnits = units.filter((u) => stateDef.mustTake.includes(u.group));
  let mustSatisfied = goneByHand || alwaysGoneUnits.some((u) => stateDef.mustTake.includes(u.group));
  if (!mustSatisfied && allMustUnits.length === 1) {
    alwaysGone = fallenWith(blueprint.fittings, [...alwaysGone, ...allMustUnits[0]!.fittings]);
    mustSatisfied = true;
  }
  const openIds = new Set(spec.open ?? []);
  const remainingUnits = units.filter((u) => !u.fittings.every((id) => alwaysGone.has(id)));
  const addonObstructorsByHost = addonHostObstructorIds(registry, blueprint.fittings, addonHostPartsByMount);
  const serviceableHostIds = new Set(
    blueprint.fittings.filter((f) => f.service !== undefined && addonObstructorsByHost.has(f.id)).map((f) => f.id),
  );
  const mustChoices = mustSatisfied
    ? []
    : selectMustTakeChoices({
        registry,
        blueprint,
        openIds,
        alwaysGone,
        allMustUnits,
        addonObstructorsByHost,
        serviceableHostIds,
      });
  const usefulBlockers = collectUsefulBlockerUnits({
    registry,
    blueprint,
    stateDef,
    openIds,
    alwaysGone,
    remainingUnits,
    addonObstructorsByHost,
    serviceableHostIds,
  });
  const {
    goneSets,
    truncated: goneTruncated,
    drawVisits,
  } = enumerateCandidateDrawGoneSets({
    blueprint,
    alwaysGone,
    allMustSet: new Set(allMustUnits),
    mustChoices,
    usefulBlockers,
  });
  const rawOutcomes: VehicleDrawOutcome[] = [];
  let truncated = goneTruncated;
  for (const gone of goneSets) {
    const remaining = Math.max(0, MAX_WRECK_DRAW_CANDIDATES - rawOutcomes.length);
    if (remaining === 0) {
      truncated = true;
      break;
    }
    const built = buildConcreteVehicleOutcomes({
      registry,
      spec,
      baseSpecKey,
      blueprint,
      stateDef,
      gone,
      maxBranches: remaining,
    });
    rawOutcomes.push(...built.outcomes);
    if (built.truncated) {
      truncated = true;
    }
  }
  const dominanceCtx: DominanceContext = {
    registry,
    blueprint,
    fittingById: new Map(blueprint.fittings.map((f) => [f.id, f])),
    supportRefIds: new Set(blueprint.fittings.flatMap((f) => f.supportedBy)),
    openIds,
    addonObstructorsByHost,
  };
  return { outcomes: pruneDominatedVehicleOutcomes(dominanceCtx, rawOutcomes), truncated, drawVisits };
};

export const cachedVehicleDrawOutcomes = (
  index: StaticReachabilityIndex,
  spec: VehicleFittingSpec,
): VehicleDrawOutcomesResult => {
  const key = vehicleFittingSpecKey(spec);
  const cached = index.vehicleDrawOutcomesCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const outcomes = vehicleDrawOutcomes(index.registry, spec, index.addonHostPartsByMount);
  index.vehicleDrawOutcomesCache.set(key, outcomes);
  return outcomes;
};

const fittingConditionComponent = (fit: VehicleFittingPlan): ConditionDistComponent => {
  if (fit.conditionSupport?.kind === 'discrete') {
    return { kind: 'discrete', values: fit.conditionSupport.values };
  }
  if (fit.conditionMin === fit.conditionMax) {
    return { kind: 'discrete', values: [fit.conditionMin] };
  }
  return {
    kind: 'continuous',
    min: fit.conditionMin,
    max: fit.conditionMax,
    maxInclusive: fit.conditionMaxInclusive,
  };
};

const mergeFillerOwners = (
  a: readonly VehicleFillerOwner[] | undefined,
  b: readonly VehicleFillerOwner[] | undefined,
): VehicleFillerOwner[] => {
  const byId = new Map<string, VehicleFillerOwner>();
  for (const owner of [...(a ?? []), ...(b ?? [])]) {
    const prev = byId.get(owner.ownerId);
    if (!prev) {
      byId.set(owner.ownerId, owner);
    } else if (prev.shutCoverId !== undefined && owner.shutCoverId === undefined) {
      byId.set(owner.ownerId, { ownerId: owner.ownerId });
    }
  }
  return [...byId.values()];
};

const mergeFittingPlanEntry = (prev: VehicleFittingPlan, fit: VehicleFittingPlan): VehicleFittingPlan => {
  const blockedBy = prev.blockedBy.filter((b) => fit.blockedBy.includes(b));
  const liquid =
    (fit.liquid?.volumeMicrolitres ?? 0) > (prev.liquid?.volumeMicrolitres ?? 0) ? fit.liquid : prev.liquid;
  const bestCharge = fit.chargeShare > prev.chargeShare ? fit : prev;
  const shutCoverId = prev.shutCoverId === undefined || fit.shutCoverId === undefined ? undefined : prev.shutCoverId;
  const fillerOwners = mergeFillerOwners(prev.fillerOwners, fit.fillerOwners);
  const mergedCond = mergeConditionDistBounds([fittingConditionComponent(prev), fittingConditionComponent(fit)]);
  return {
    ...prev,
    blockedBy,
    removable: prev.removable || fit.removable,
    shutCoverId,
    ...(fillerOwners.length > 0 ? { fillerOwners } : { fillerOwners: undefined }),
    stowed: prev.stowed.length >= fit.stowed.length ? prev.stowed : fit.stowed,
    chargeShare: bestCharge.chargeShare,
    ...(bestCharge.chargeMicrojoules === undefined ? {} : { chargeMicrojoules: bestCharge.chargeMicrojoules }),
    conditionMin: mergedCond.conditionMin,
    conditionMax: mergedCond.conditionMax,
    conditionMaxInclusive: mergedCond.conditionMaxInclusive,
    conditionSupport: mergedCond.conditionSupport,
    ...(liquid ? { liquid } : {}),
  };
};

const mergeMarginalVehicleFittingPlan = (outcomes: readonly VehicleDrawOutcome[]): readonly VehicleFittingPlan[] => {
  if (outcomes.length <= 1) {
    return outcomes[0]?.plan ?? [];
  }
  const byId = new Map<string, VehicleFittingPlan>();
  for (const outcome of outcomes) {
    for (const fit of outcome.plan) {
      const prev = byId.get(fit.id);
      byId.set(fit.id, prev ? mergeFittingPlanEntry(prev, fit) : fit);
    }
  }
  return [...byId.values()];
};

export const vehicleFittingPlan = (registry: Registry, spec: VehicleFittingSpec): readonly VehicleFittingPlan[] =>
  mergeMarginalVehicleFittingPlan(vehicleDrawOutcomes(registry, spec).outcomes);

export interface VehicleCoverSealedVessel {
  readonly item: string;
  readonly liquid: string;
  readonly volumeMicrolitres: number;
}

export interface VehicleCoverGatedUnlocks {
  readonly items: readonly { readonly item: string; readonly skipVesselLiquid: boolean }[];
  readonly liquids: readonly LiquidAmount[];
  readonly pourableLiquids: readonly LiquidAmount[];
  readonly vehicleTankLiquids: readonly LiquidAmount[];
  readonly sealedFilledVessels: readonly VehicleCoverSealedVessel[];
}

interface CoverUnlockBucket {
  readonly items: { readonly item: string; readonly skipVesselLiquid: boolean }[];
  readonly liquids: LiquidAmount[];
  readonly pourableLiquids: LiquidAmount[];
  readonly vehicleTankLiquids: LiquidAmount[];
  readonly sealedFilledVessels: VehicleCoverSealedVessel[];
}

const appendStowedCoverUnlocks = (
  index: StaticReachabilityIndex,
  stowed: VehicleStowedEntry,
  bucket: CoverUnlockBucket,
): void => {
  const pushWithLiquid = (itemId: string, fill?: number | readonly [number, number] | undefined) => {
    bucket.items.push({ item: itemId, skipVesselLiquid: true });
    const liq = vesselInitialLiquidForFill(index.registry, itemId, fill);
    if (liq) {
      bucket.liquids.push(liq);
      if (index.registry.items.get(itemId)?.vessel?.pour === undefined) {
        bucket.sealedFilledVessels.push({
          item: itemId,
          liquid: liq.liquid,
          volumeMicrolitres: liq.volumeMicrolitres,
        });
      } else {
        bucket.pourableLiquids.push(liq);
      }
    }
  };
  pushWithLiquid(stowed.item, stowed.fillRange);
  for (const fitted of index.defaultFittedByItem.get(stowed.item) ?? []) {
    pushWithLiquid(fitted.item);
  }
  const def = index.registry.items.get(stowed.item);
  if (def?.consumableSlot?.comesWith !== undefined) {
    pushWithLiquid(def.consumableSlot.comesWith);
  }
};

const EMPTY_COVER_UNLOCKS: VehicleCoverGatedUnlocks = {
  items: [],
  liquids: [],
  pourableLiquids: [],
  vehicleTankLiquids: [],
  sealedFilledVessels: [],
};

const getOrCreateCoverUnlockBucket = (builders: Map<string, CoverUnlockBucket>, coverId: string): CoverUnlockBucket => {
  let bucket = builders.get(coverId);
  if (!bucket) {
    bucket = { items: [], liquids: [], pourableLiquids: [], vehicleTankLiquids: [], sealedFilledVessels: [] };
    builders.set(coverId, bucket);
  }
  return bucket;
};

const addCoverGatedTankLiquid = (builders: Map<string, CoverUnlockBucket>, covered: VehicleFittingPlan): void => {
  const { liquid } = covered;
  if (!(liquid && liquid.volumeMicrolitres > 0) || tankHasImmediateMountedFiller(covered)) {
    return;
  }
  const owners = covered.fillerOwners ?? [];
  if (owners.length === 0) {
    return;
  }
  const coverIds = new Set<string>();
  if (covered.shutCoverId !== undefined) {
    coverIds.add(covered.shutCoverId);
  }
  for (const owner of owners) {
    if (owner.shutCoverId !== undefined) {
      coverIds.add(owner.shutCoverId);
    }
  }
  for (const coverId of coverIds) {
    const bucket = getOrCreateCoverUnlockBucket(builders, coverId);
    bucket.liquids.push(liquid);
    bucket.vehicleTankLiquids.push(liquid);
  }
};

const buildVehicleCoverUnlocksMap = (
  index: StaticReachabilityIndex,
  plan: readonly VehicleFittingPlan[],
): Map<string, VehicleCoverGatedUnlocks> => {
  const builders = new Map<string, CoverUnlockBucket>();
  for (const covered of plan) {
    addCoverGatedTankLiquid(builders, covered);
    if (covered.shutCoverId !== undefined && covered.stowed.length > 0) {
      const bucket = getOrCreateCoverUnlockBucket(builders, covered.shutCoverId);
      for (const stowed of covered.stowed) {
        appendStowedCoverUnlocks(index, stowed, bucket);
      }
    }
  }
  const byCover = new Map<string, VehicleCoverGatedUnlocks>();
  for (const [id, bucket] of builders) {
    if (bucket.items.length > 0 || bucket.liquids.length > 0) {
      byCover.set(id, bucket);
    }
  }
  return byCover;
};

/**
 * Stowed items (with their default-fitted attachments / starter consumables) and liquids behind a shut
 * non-opening peelable cover `coverId`, unlocked only when `coverId` is actually peeled.
 */
export const vehicleCoverGatedUnlocks = (
  index: StaticReachabilityIndex,
  plan: readonly VehicleFittingPlan[],
  coverId: string,
): VehicleCoverGatedUnlocks => {
  let byCover = index.vehicleCoverUnlocksCache.get(plan);
  if (!byCover) {
    byCover = buildVehicleCoverUnlocksMap(index, plan);
    index.vehicleCoverUnlocksCache.set(plan, byCover);
  }
  return byCover.get(coverId) ?? EMPTY_COVER_UNLOCKS;
};

export const cachedVehicleFittingPlan = (
  index: StaticReachabilityIndex,
  spec: VehicleFittingSpec & { readonly outcomePlan?: readonly VehicleFittingPlan[] | undefined },
): readonly VehicleFittingPlan[] => {
  if (spec.outcomePlan !== undefined) {
    return spec.outcomePlan;
  }
  const key = vehicleFittingSpecKey(spec);
  const cached = index.vehicleFittingPlanCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const plan = vehicleFittingPlan(index.registry, spec);
  index.vehicleFittingPlanCache.set(key, plan);
  return plan;
};

export interface TemplatePieceSummary {
  readonly furniture: string;
  readonly pos: readonly [number, number, number];
  readonly size: readonly [number, number, number];
  readonly fixed?: true | undefined;
  readonly wear?: number | undefined;
  readonly loot?: string | undefined;
  readonly lootUsage?: LootContext['usage'] | undefined;
  readonly lootDepth?: CompiledTemplate['pieces'][number]['lootDepth'];
  readonly items?: readonly FixedLootItemDef[] | undefined;
  readonly lockId?: string | undefined;
  readonly lockLocked?: boolean | undefined;
  readonly boardingType?: string | undefined;
  readonly stored?: number | undefined;
}

export interface TemplateGroundLootSummary {
  readonly supply: GroundLootSupply;
  readonly lootUsage?: LootContext['usage'] | undefined;
  readonly lootDepth?: NonNullable<CompiledTemplate['groundLoot']>[number]['lootDepth'];
}

export interface TemplateSummary {
  readonly id: string;
  readonly size: readonly [number, number, number];
  readonly lootContext: CompiledTemplate['lootContext'];
  readonly pieces: readonly TemplatePieceSummary[];
  readonly groundLoot: readonly TemplateGroundLootSummary[];
  readonly vehicles: readonly VehicleFittingSpec[];
  readonly spawns: readonly { readonly actor: string; readonly outfitMix?: string | undefined }[];
  readonly blocks: readonly string[];
  readonly hasSolid: boolean;
}

export interface BlockRecoverySummary {
  readonly directYields: readonly string[];
  readonly burnYields: readonly string[];
}

export interface QualityToolEntry {
  readonly item: string;
  readonly level: number;
  readonly hasConsumableSlot: boolean;
}

export interface SkillUnlockEntry {
  readonly recipe: string;
  readonly level: number;
}

export interface ItemDeriver {
  readonly source: string;
  readonly kind: 'serving' | 'unpack' | 'salvage' | 'disassembly';
  readonly count: number;
}

export interface MeleeBlowItemEntry {
  readonly item: string;
  readonly impulse: number;
  readonly damageKind: string;
  readonly maxChargeMultiplier: number;
  readonly zeroWear: boolean;
}

export interface CutToolBlowItemEntry {
  readonly item: string;
  readonly strength: number;
  readonly damageKind: string;
}

export interface PlayerRepairTuning {
  readonly repairCeiling: string;
  readonly conditionBands: readonly { readonly from: number; readonly word: string }[];
}

export interface ActorReachabilitySummary {
  readonly id: string;
  readonly authoredOnly: boolean;
  readonly spawnWeight: number;
  readonly loot?: string | undefined;
  readonly wearSlots: readonly string[];
  readonly outfitBagMax?: number | undefined;
  readonly canBashObstacle: boolean;
  readonly bashStrike?: string | undefined;
  readonly hostile: boolean;
  readonly attackMoveStrikes: readonly string[];
  readonly pounceMoveStrikes: readonly string[];
  readonly acidSpitMoves: readonly { readonly damage: number; readonly damageKind: string }[];
  readonly acidSpitPuddle?: { readonly damagePerSimSecond: number; readonly damageKind: string } | undefined;
  readonly dismember?: { readonly quality: string; readonly level: number } | undefined;
}

export interface StaticReachabilityIndex {
  readonly registry: Registry;
  readonly attachmentByModelAttachmentId: ReadonlyMap<string, string>;
  readonly addonHostPartsByMount: ReadonlyMap<string, readonly string[]>;
  readonly hasAnyLightItem: boolean;
  readonly settlementHordeClaimants: readonly string[];
  readonly ordinarySpawnWeights: ReadonlyMap<string, number>;
  readonly actorsById: ReadonlyMap<string, ActorReachabilitySummary>;
  readonly playerInventoryClaimants: readonly string[];
  readonly playerRepairTuning?: PlayerRepairTuning | undefined;
  readonly playerBodyClaimants: readonly string[];
  readonly playerOuterWearMultiplier?: Readonly<Record<string, number>> | undefined;
  readonly defaultFittedByItem: ReadonlyMap<string, readonly { readonly slot: string; readonly item: string }[]>;
  readonly firearmCalibre: ReadonlyMap<string, string>;
  readonly firearmsByCalibre: ReadonlyMap<string, readonly string[]>;
  readonly magazineWellCalibre: ReadonlyMap<string, string>;
  readonly magazinesByCalibre: ReadonlyMap<string, readonly string[]>;
  readonly ammoByCalibre: ReadonlyMap<string, readonly string[]>;
  readonly calibreBySpentCase: ReadonlyMap<string, string>;
  readonly longGuns: ReadonlySet<string>;
  readonly longGunsByLightMountKind: ReadonlyMap<string, readonly string[]>;
  readonly firearmsAcceptingAttachment: ReadonlyMap<string, readonly string[]>;
  readonly devicesAcceptingConsumable: ReadonlyMap<string, readonly string[]>;
  readonly chargersAcceptingCell: ReadonlyMap<string, readonly string[]>;
  readonly vesselsByInitialLiquid: ReadonlyMap<string, readonly string[]>;
  readonly initialLiquidByVessel: ReadonlyMap<string, string>;
  readonly fillableVesselsByLiquid: ReadonlyMap<string, readonly string[]>;
  readonly anyFillableVessels: readonly string[];
  readonly igniterItems: readonly string[];
  readonly keysByLock: ReadonlyMap<string, readonly string[]>;
  readonly cableItems: ReadonlySet<string>;
  readonly meleeBlowItems: readonly MeleeBlowItemEntry[];
  readonly cutToolBlowItems: readonly CutToolBlowItemEntry[];
  readonly itemsByQuality: ReadonlyMap<string, readonly QualityToolEntry[]>;
  readonly furnitureByWorkstation: ReadonlyMap<string, readonly string[]>;
  readonly partBlueprintByFurniture: ReadonlyMap<string, PartBlueprintDef>;
  readonly furnitureAcceptingPart: ReadonlyMap<string, readonly string[]>;
  readonly itemServiceMinConditions: ReadonlyMap<string, readonly number[]>;
  readonly booksByRecipe: ReadonlyMap<string, readonly string[]>;
  readonly recipesByBook: ReadonlyMap<string, readonly string[]>;
  readonly rubbleIds: ReadonlySet<string>;
  readonly blockRecovery: ReadonlyMap<string, BlockRecoverySummary>;
  // Reverse dependency indices for indexed incremental closure:
  readonly recipesByInputItem: ReadonlyMap<string, readonly string[]>;
  readonly recipesByInputLiquid: ReadonlyMap<string, readonly string[]>;
  readonly recipesByResultItem: ReadonlyMap<string, readonly string[]>;
  readonly recipesByWorkstation: ReadonlyMap<string, readonly string[]>;
  readonly recipesByQuality: ReadonlyMap<string, readonly string[]>;
  readonly recipesBySkillUnlock: ReadonlyMap<string, readonly SkillUnlockEntry[]>;
  readonly recipesByRequiredSkill: ReadonlyMap<string, readonly string[]>;
  readonly recipesByRepairTargetItem: ReadonlyMap<string, readonly string[]>;
  readonly recipesByRepairTargetEntity: ReadonlyMap<string, readonly string[]>;
  readonly recipesByRepairTargetBlock: ReadonlyMap<string, readonly string[]>;
  readonly recipesNoInputs: readonly string[];
  readonly itemsByDisassemblyQuality: ReadonlyMap<string, readonly string[]>;
  readonly itemsByDisassemblySkill: ReadonlyMap<string, readonly string[]>;
  readonly itemsByUnpackQuality: ReadonlyMap<string, readonly string[]>;
  readonly itemDeriversByOutput: ReadonlyMap<string, readonly ItemDeriver[]>;
  readonly furnitureByTakeApartQuality: ReadonlyMap<string, readonly string[]>;
  readonly furnitureByTakeApartSkill: ReadonlyMap<string, readonly string[]>;
  readonly furnitureByPartServiceQuality: ReadonlyMap<string, readonly string[]>;
  readonly furnitureByPartServiceSkill: ReadonlyMap<string, readonly string[]>;
  readonly boardingsByTakeApartQuality: ReadonlyMap<string, readonly string[]>;
  readonly boardingsByTakeApartSkill: ReadonlyMap<string, readonly string[]>;
  readonly templateSummaries: Map<CompiledTemplate, TemplateSummary>;
  readonly vehicleFittingPlanCache: Map<string, readonly VehicleFittingPlan[]>;
  readonly vehicleDrawOutcomesCache: Map<string, VehicleDrawOutcomesResult>;
  readonly vehicleCoverUnlocksCache: WeakMap<
    readonly VehicleFittingPlan[],
    ReadonlyMap<string, VehicleCoverGatedUnlocks>
  >;
}

const pushMapList = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  const list = map.get(key);
  if (list) {
    list.push(value);
  } else {
    map.set(key, [value]);
  }
};

const uniqueListSets = new WeakMap<unknown[], Set<unknown>>();

const pushUniqueMapList = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  const list = map.get(key);
  if (!list) {
    const next = [value];
    map.set(key, next);
    uniqueListSets.set(next, new Set<unknown>([value]));
    return;
  }
  let seen = uniqueListSets.get(list);
  if (!seen) {
    seen = new Set<unknown>(list);
    uniqueListSets.set(list, seen);
  }
  if (!seen.has(value)) {
    seen.add(value);
    list.push(value);
  }
};

const collectDirectBlockYields = (registry: Registry, startId: string, rubbleIds: ReadonlySet<string>): Set<string> => {
  const directYields = new Set<string>();
  const visited = new Set<string>([startId]);
  const queue: string[] = [startId];
  while (queue.length > 0) {
    const currentId = queue.pop()!;
    for (const entry of blockTransitions(registry, currentId, rubbleIds).yields) {
      for (const drop of entry.items) {
        directYields.add(drop.item);
      }
    }
    const currentBlock = registry.blocks[registry.blockIds.get(currentId) ?? -1];
    if (!currentBlock?.solid) {
      continue;
    }
    const fallsTo = blockFallResult(registry, currentBlock);
    if ('block' in fallsTo && registry.blockIds.has(fallsTo.block) && !visited.has(fallsTo.block)) {
      visited.add(fallsTo.block);
      queue.push(fallsTo.block);
    }
  }
  return directYields;
};

const collectBurnBlockYields = (
  registry: Registry,
  startId: string,
  rubbleIds: ReadonlySet<string>,
  directYields: ReadonlySet<string>,
): Set<string> => {
  const burnYields = new Set<string>();
  const visited = new Set<string>([startId]);
  const queue: string[] = [startId];
  while (queue.length > 0) {
    const currentId = queue.pop()!;
    const step = blockTransitions(registry, currentId, rubbleIds);
    for (const entry of step.yields) {
      for (const drop of entry.items) {
        if (!directYields.has(drop.item)) {
          burnYields.add(drop.item);
        }
      }
    }
    for (const next of step.nextBlocks) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return burnYields;
};

const computeBlockRecovery = (
  registry: Registry,
  rubbleIds: ReadonlySet<string>,
): Map<string, BlockRecoverySummary> => {
  const result = new Map<string, BlockRecoverySummary>();
  for (const block of registry.blocks) {
    const directYields = collectDirectBlockYields(registry, block.id, rubbleIds);
    const burnYields = collectBurnBlockYields(registry, block.id, rubbleIds, directYields);
    if (directYields.size > 0 || burnYields.size > 0) {
      result.set(block.id, { directYields: [...directYields], burnYields: [...burnYields] });
    }
  }
  return result;
};

const collectGunAttachments = (
  item: ItemDef,
  gun: NonNullable<ReturnType<Registry['models']['get']>>['gun'],
  attachmentByModelAttachmentId: ReadonlyMap<string, string>,
): {
  readonly defaults: { readonly slot: string; readonly item: string }[];
  readonly acceptedItems: string[];
} => {
  const defaults: { readonly slot: string; readonly item: string }[] = [];
  const acceptedIds = new Set<string>();
  for (const fitted of gun?.attachments ?? []) {
    const child = attachmentByModelAttachmentId.get(fitted.id);
    if (child !== undefined) {
      defaults.push({ slot: fitted.mountedAt, item: child });
      acceptedIds.add(fitted.id);
    }
  }
  if (!item.firearm) {
    return { defaults, acceptedItems: [] };
  }
  for (const ids of Object.values(gun?.compatibility ?? {})) {
    for (const id of ids) {
      acceptedIds.add(id);
    }
  }
  const acceptedItems: string[] = [];
  for (const attachmentId of acceptedIds) {
    const attachmentItem = attachmentByModelAttachmentId.get(attachmentId);
    if (attachmentItem !== undefined) {
      acceptedItems.push(attachmentItem);
    }
  }
  return { defaults, acceptedItems };
};

const indexAttachments = (
  registry: Registry,
  attachmentByModelAttachmentId: ReadonlyMap<string, string>,
): {
  defaultFittedByItem: Map<string, { readonly slot: string; readonly item: string }[]>;
  firearmsAcceptingAttachment: Map<string, string[]>;
} => {
  const defaultFittedByItem = new Map<string, { readonly slot: string; readonly item: string }[]>();
  const firearmsAcceptingAttachment = new Map<string, string[]>();
  for (const item of registry.items.values()) {
    const gun = item.model === undefined ? undefined : registry.models.get(item.model)?.gun;
    if (!gun) {
      continue;
    }
    const { defaults, acceptedItems } = collectGunAttachments(item, gun, attachmentByModelAttachmentId);
    if (defaults.length > 0) {
      defaultFittedByItem.set(item.id, defaults);
    }
    for (const attachmentItem of acceptedItems) {
      pushMapList(firearmsAcceptingAttachment, attachmentItem, item.id);
    }
  }
  return { defaultFittedByItem, firearmsAcceptingAttachment };
};

interface ItemCapabilityMaps {
  readonly attachmentByModelAttachmentId: Map<string, string>;
  readonly addonHostPartsByMount: Map<string, string[]>;
  hasAnyLightItem: boolean;
  readonly firearmCalibre: Map<string, string>;
  readonly firearmsByCalibre: Map<string, string[]>;
  readonly wellCalibre: Map<string, string>;
  readonly magazinesByCalibre: Map<string, string[]>;
  readonly ammoByCalibre: Map<string, string[]>;
  readonly longGuns: Set<string>;
  readonly longGunsByLightMountKind: Map<string, string[]>;
  readonly devicesAcceptingConsumable: Map<string, string[]>;
  readonly vesselsByInitialLiquid: Map<string, string[]>;
  readonly initialLiquidByVessel: Map<string, string>;
  readonly fillableVesselsByLiquid: Map<string, string[]>;
  readonly anyFillableVessels: string[];
  readonly igniterItems: string[];
  readonly keysByLock: Map<string, string[]>;
  readonly cableItems: Set<string>;
  readonly meleeBlowItems: MeleeBlowItemEntry[];
  readonly cutToolBlowItems: CutToolBlowItemEntry[];
  readonly itemsByQuality: Map<string, QualityToolEntry[]>;
  readonly booksByRecipe: Map<string, string[]>;
  readonly recipesByBook: Map<string, string[]>;
  readonly itemsByDisassemblyQuality: Map<string, string[]>;
  readonly itemsByDisassemblySkill: Map<string, string[]>;
  readonly itemsByUnpackQuality: Map<string, string[]>;
  readonly itemDeriversByOutput: Map<string, ItemDeriver[]>;
}

const indexFirearmItem = (registry: Registry, item: ItemDef, maps: ItemCapabilityMaps): void => {
  const gun = item.model === undefined ? undefined : registry.models.get(item.model)?.gun;
  const attachmentId = gun?.attachment?.id;
  if (attachmentId !== undefined && !maps.attachmentByModelAttachmentId.has(attachmentId)) {
    maps.attachmentByModelAttachmentId.set(attachmentId, item.id);
  }
  if (item.firearm && gun?.calibre) {
    maps.firearmCalibre.set(item.id, gun.calibre);
    pushMapList(maps.firearmsByCalibre, gun.calibre, item.id);
  }
  const well = magazineWellCalibre(registry, item.id);
  if (well !== undefined) {
    maps.wellCalibre.set(item.id, well);
  }
  const mag = magazineSpec(registry, item.id);
  if (mag !== undefined) {
    pushMapList(maps.magazinesByCalibre, mag.calibre, item.id);
  }
  if (item.ammo) {
    pushMapList(maps.ammoByCalibre, item.ammo.calibre, item.id);
  }
  if (isLongGun(item)) {
    maps.longGuns.add(item.id);
    if (item.lightMountSite) {
      pushMapList(maps.longGunsByLightMountKind, item.lightMountSite.kind, item.id);
    }
  }
};

const indexDisassemblyDependencies = (
  itemId: string,
  disassembly: NonNullable<ItemDef['disassembly']>,
  maps: ItemCapabilityMaps,
): void => {
  pushUniqueMapList(maps.itemsByDisassemblySkill, disassembly.skill, itemId);
  for (const quality of Object.keys(disassembly.qualities ?? {})) {
    pushUniqueMapList(maps.itemsByDisassemblyQuality, quality, itemId);
  }
  for (const row of disassembly.yields) {
    if (row.toolModifier) {
      pushUniqueMapList(maps.itemsByDisassemblyQuality, row.toolModifier.quality, itemId);
    }
  }
  if (disassembly.liquidRecovery?.toolModifier) {
    pushUniqueMapList(maps.itemsByDisassemblyQuality, disassembly.liquidRecovery.toolModifier.quality, itemId);
  }
};

const indexItemRecoveryDependencies = (item: ItemDef, maps: ItemCapabilityMaps): void => {
  if (item.serving?.empty !== undefined) {
    pushMapList(maps.itemDeriversByOutput, item.serving.empty, { source: item.id, kind: 'serving', count: 1 });
  }
  if (item.unpack) {
    pushMapList(maps.itemDeriversByOutput, item.unpack.item, {
      source: item.id,
      kind: 'unpack',
      count: item.unpack.count,
    });
  }
  for (const row of item.salvage ?? []) {
    pushMapList(maps.itemDeriversByOutput, row.item, { source: item.id, kind: 'salvage', count: row.count });
  }
  for (const quality of Object.keys(item.unpack?.qualities ?? {})) {
    pushUniqueMapList(maps.itemsByUnpackQuality, quality, item.id);
  }
  if (item.disassembly) {
    indexDisassemblyDependencies(item.id, item.disassembly, maps);
    for (const row of item.disassembly.yields) {
      pushMapList(maps.itemDeriversByOutput, row.item, { source: item.id, kind: 'disassembly', count: row.count });
    }
  }
  if (item.salvageLiquidRecovery) {
    pushUniqueMapList(maps.itemsByDisassemblySkill, item.salvageLiquidRecovery.skill, item.id);
    if (item.salvageLiquidRecovery.toolModifier) {
      pushUniqueMapList(maps.itemsByDisassemblyQuality, item.salvageLiquidRecovery.toolModifier.quality, item.id);
    }
  }
};

const indexVesselItem = (itemId: string, vessel: NonNullable<ItemDef['vessel']>, maps: ItemCapabilityMaps): void => {
  if (vessel.initialContents.kind === 'filled') {
    const { liquid } = vessel.initialContents;
    maps.initialLiquidByVessel.set(itemId, liquid);
    pushMapList(maps.vesselsByInitialLiquid, liquid, itemId);
  }
  if (vessel.accepts === 'any') {
    maps.anyFillableVessels.push(itemId);
    return;
  }
  for (const liquid of vessel.accepts) {
    pushUniqueMapList(maps.fillableVesselsByLiquid, liquid, itemId);
  }
};

const indexUtilityCombatAndTools = (item: ItemDef, maps: ItemCapabilityMaps): void => {
  const melee = item.weapon?.melee;
  if (melee && melee.impulse > 0) {
    maps.meleeBlowItems.push({
      item: item.id,
      impulse: melee.impulse,
      damageKind: melee.type,
      maxChargeMultiplier: melee.charge?.impulseMultiplier ?? 1,
      zeroWear: (melee.wearPerHit ?? 0) === 0,
    });
  }
  const cut = item.tool?.cut;
  if (cut && cut.strength > 0) {
    maps.cutToolBlowItems.push({ item: item.id, strength: cut.strength, damageKind: cut.damageKind });
  }
  for (const accepted of item.consumableSlot?.accepts ?? []) {
    pushMapList(maps.devicesAcceptingConsumable, accepted, item.id);
  }
  for (const [quality, level] of Object.entries(item.tool?.qualities ?? {})) {
    pushMapList(maps.itemsByQuality, quality, {
      item: item.id,
      level,
      hasConsumableSlot: item.consumableSlot !== undefined,
    });
  }
};

export const igniterCyclesPerCopy = (def: ItemDef | undefined): number => {
  const ig = def?.igniter;
  if (!ig) {
    return 0;
  }
  if (ig.perIgnition <= 0) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.floor(ig.capacity / ig.perIgnition);
};

const indexUtilityItem = (registry: Registry, item: ItemDef, maps: ItemCapabilityMaps): void => {
  if (item.light !== undefined) {
    maps.hasAnyLightItem = true;
  }
  if (
    item.vehicle?.mount !== undefined &&
    hasAddonHostCapability(registry, item.id) &&
    canPlaceVehicleFitting(registry, item.id)
  ) {
    pushUniqueMapList(maps.addonHostPartsByMount, item.vehicle.mount, item.id);
  }
  if (item.cable !== undefined) {
    maps.cableItems.add(item.id);
  }
  if (igniterCyclesPerCopy(item) > 0) {
    maps.igniterItems.push(item.id);
  }
  indexUtilityCombatAndTools(item, maps);
  if (item.vessel) {
    indexVesselItem(item.id, item.vessel, maps);
  }
  if (item.key) {
    pushMapList(maps.keysByLock, item.key.lock, item.id);
  }
  if (item.book) {
    maps.recipesByBook.set(item.id, [...item.book.recipes]);
    for (const recipe of item.book.recipes) {
      pushMapList(maps.booksByRecipe, recipe, item.id);
    }
  }
  indexItemRecoveryDependencies(item, maps);
};

interface FurnitureIndexOut {
  readonly partBlueprintByFurniture: Map<string, PartBlueprintDef>;
  readonly furnitureAcceptingPart: Map<string, string[]>;
  readonly itemServiceMinConditions: Map<string, Set<number>>;
  readonly furnitureByPartServiceQuality: Map<string, string[]>;
  readonly furnitureByPartServiceSkill: Map<string, string[]>;
}

const recordPartServiceMinCondition = (
  itemServiceMinConditions: Map<string, Set<number>>,
  part: string,
  minCond: number,
): void => {
  let set = itemServiceMinConditions.get(part);
  if (!set) {
    set = new Set();
    itemServiceMinConditions.set(part, set);
  }
  set.add(minCond);
};

const recordHousingSlotMinConditions = (
  furniture: FurnitureDef,
  blueprint: PartBlueprintDef,
  itemServiceMinConditions: Map<string, Set<number>>,
): void => {
  const requires = furniture.power?.requires;
  if (!requires || requires.length === 0) {
    return;
  }
  const reqsBySlot = new Map<string, (typeof requires)[number][]>();
  for (const req of requires) {
    pushMapList(reqsBySlot, req.slot, req);
  }
  for (const slot of blueprint.slots) {
    const slotReqs = reqsBySlot.get(slot.id);
    if (!slotReqs || slotReqs.length === 0) {
      continue;
    }
    const minCond = slotReqs.reduce((acc, req) => Math.max(acc, req.minimum ?? Number.MIN_VALUE), 0);
    if (minCond <= 0) {
      continue;
    }
    for (const part of slot.accepts) {
      if (slotReqs.every((req) => req.parts.includes(part))) {
        recordPartServiceMinCondition(itemServiceMinConditions, part, minCond);
      }
    }
  }
};

const indexFurnitureHousing = (
  registry: Registry,
  furniture: FurnitureDef,
  blueprintId: string,
  out: FurnitureIndexOut,
): void => {
  const blueprint = registry.partBlueprints.get(blueprintId);
  if (!blueprint) {
    return;
  }
  const furnitureId = furniture.id;
  out.partBlueprintByFurniture.set(furnitureId, blueprint);
  const accepted = new Set<string>();
  for (const slot of blueprint.slots) {
    for (const part of slot.accepts) {
      accepted.add(part);
    }
    for (const quality of Object.keys(slot.service.qualities)) {
      pushUniqueMapList(out.furnitureByPartServiceQuality, quality, furnitureId);
    }
    for (const skill of Object.keys(slot.service.skills)) {
      pushUniqueMapList(out.furnitureByPartServiceSkill, skill, furnitureId);
    }
  }
  for (const part of accepted) {
    pushMapList(out.furnitureAcceptingPart, part, furnitureId);
  }
  recordHousingSlotMinConditions(furniture, blueprint, out.itemServiceMinConditions);
};

const indexFurnitureTakeApartYield = (
  furnitureId: string,
  yieldWork: NonNullable<NonNullable<FurnitureDef['takeApart']>['yield']>,
  byQuality: Map<string, string[]>,
  bySkill: Map<string, string[]>,
): void => {
  pushUniqueMapList(bySkill, yieldWork.skill, furnitureId);
  for (const quality of Object.keys(yieldWork.qualities ?? {})) {
    pushUniqueMapList(byQuality, quality, furnitureId);
  }
  for (const row of yieldWork.yields) {
    if (row.toolModifier) {
      pushUniqueMapList(byQuality, row.toolModifier.quality, furnitureId);
    }
  }
};

const indexFurnitureCapabilities = (registry: Registry) => {
  const furnitureByWorkstation = new Map<string, string[]>();
  const partBlueprintByFurniture = new Map<string, PartBlueprintDef>();
  const furnitureAcceptingPart = new Map<string, string[]>();
  const itemServiceMinConditionSets = new Map<string, Set<number>>();
  const chargersAcceptingCell = new Map<string, string[]>();
  const furnitureByTakeApartQuality = new Map<string, string[]>();
  const furnitureByTakeApartSkill = new Map<string, string[]>();
  const furnitureByPartServiceQuality = new Map<string, string[]>();
  const furnitureByPartServiceSkill = new Map<string, string[]>();

  for (const furniture of registry.furniture.values()) {
    if (furniture.workstation) {
      pushMapList(furnitureByWorkstation, furniture.workstation.id, furniture.id);
    }
    if (furniture.takeApart?.parts !== undefined) {
      indexFurnitureHousing(registry, furniture, furniture.takeApart.parts, {
        partBlueprintByFurniture,
        furnitureAcceptingPart,
        itemServiceMinConditions: itemServiceMinConditionSets,
        furnitureByPartServiceQuality,
        furnitureByPartServiceSkill,
      });
    }
    if (furniture.takeApart?.yield) {
      indexFurnitureTakeApartYield(
        furniture.id,
        furniture.takeApart.yield,
        furnitureByTakeApartQuality,
        furnitureByTakeApartSkill,
      );
    }
    for (const cell of furniture.charger ? (furniture.container?.accepts ?? []) : []) {
      pushMapList(chargersAcceptingCell, cell, furniture.id);
    }
  }
  const itemServiceMinConditions = new Map<string, readonly number[]>();
  for (const [part, mins] of itemServiceMinConditionSets) {
    itemServiceMinConditions.set(
      part,
      [...mins].sort((a, b) => a - b),
    );
  }
  return {
    furnitureByWorkstation,
    partBlueprintByFurniture,
    furnitureAcceptingPart,
    itemServiceMinConditions,
    chargersAcceptingCell,
    furnitureByTakeApartQuality,
    furnitureByTakeApartSkill,
    furnitureByPartServiceQuality,
    furnitureByPartServiceSkill,
  };
};

const indexBoardingCapabilities = (registry: Registry) => {
  const boardingsByTakeApartQuality = new Map<string, string[]>();
  const boardingsByTakeApartSkill = new Map<string, string[]>();
  for (const boarding of registry.boardings.values()) {
    const work = boarding.takeApart;
    if (!work) {
      continue;
    }
    pushUniqueMapList(boardingsByTakeApartSkill, work.skill, boarding.id);
    for (const quality of Object.keys(work.qualities ?? {})) {
      pushUniqueMapList(boardingsByTakeApartQuality, quality, boarding.id);
    }
    for (const row of work.yields) {
      if (row.toolModifier) {
        pushUniqueMapList(boardingsByTakeApartQuality, row.toolModifier.quality, boarding.id);
      }
    }
  }
  return { boardingsByTakeApartQuality, boardingsByTakeApartSkill };
};

interface RecipeIndexOut {
  readonly recipesByInputItem: Map<string, string[]>;
  readonly recipesByInputLiquid: Map<string, string[]>;
  readonly recipesByResultItem: Map<string, string[]>;
  readonly recipesByWorkstation: Map<string, string[]>;
  readonly recipesByQuality: Map<string, string[]>;
  readonly recipesBySkillUnlock: Map<string, SkillUnlockEntry[]>;
  readonly recipesByRequiredSkill: Map<string, string[]>;
  readonly recipesByRepairTargetItem: Map<string, string[]>;
  readonly recipesByRepairTargetEntity: Map<string, string[]>;
  readonly recipesByRepairTargetBlock: Map<string, string[]>;
  readonly recipesNoInputs: string[];
}

const indexRecipeComponents = (recipe: RecipeDef, out: RecipeIndexOut): void => {
  if (recipe.components.length === 0) {
    out.recipesNoInputs.push(recipe.id);
    return;
  }
  for (const group of recipe.components) {
    for (const alt of group) {
      if ('item' in alt) {
        pushUniqueMapList(out.recipesByInputItem, alt.item, recipe.id);
      } else {
        pushUniqueMapList(out.recipesByInputLiquid, alt.liquid, recipe.id);
      }
    }
  }
};

const indexRecipeRepairTarget = (recipe: RecipeDef, out: RecipeIndexOut): void => {
  if (!(recipe.kind === 'repair' || recipe.activation === 'sharpen')) {
    return;
  }
  if (recipe.repair?.entity !== undefined) {
    pushUniqueMapList(out.recipesByRepairTargetEntity, recipe.repair.entity, recipe.id);
  } else if (recipe.repair?.block !== undefined) {
    pushUniqueMapList(out.recipesByRepairTargetBlock, recipe.repair.block, recipe.id);
  } else if ('item' in recipe.result) {
    pushUniqueMapList(out.recipesByRepairTargetItem, recipe.result.item, recipe.id);
  }
};

const indexSingleRecipe = (recipe: RecipeDef, out: RecipeIndexOut): void => {
  indexRecipeComponents(recipe, out);
  if (!(recipe.kind === 'repair' || recipe.activation === 'sharpen') && 'item' in recipe.result) {
    pushUniqueMapList(out.recipesByResultItem, recipe.result.item, recipe.id);
  }
  if (typeof recipe.workstation === 'string') {
    pushUniqueMapList(out.recipesByWorkstation, recipe.workstation, recipe.id);
  }
  for (const quality of Object.keys(recipe.qualities)) {
    pushUniqueMapList(out.recipesByQuality, quality, recipe.id);
  }
  if (recipe.skillUnlock) {
    pushMapList(out.recipesBySkillUnlock, recipe.skillUnlock.skill, {
      recipe: recipe.id,
      level: recipe.skillUnlock.level,
    });
  }
  for (const role of Object.keys(recipe.skills)) {
    pushUniqueMapList(out.recipesByRequiredSkill, role, recipe.id);
  }
  indexRecipeRepairTarget(recipe, out);
};

const indexRecipes = (registry: Registry) => {
  const out = {
    recipesByInputItem: new Map<string, string[]>(),
    recipesByInputLiquid: new Map<string, string[]>(),
    recipesByResultItem: new Map<string, string[]>(),
    recipesByWorkstation: new Map<string, string[]>(),
    recipesByQuality: new Map<string, string[]>(),
    recipesBySkillUnlock: new Map<string, SkillUnlockEntry[]>(),
    recipesByRequiredSkill: new Map<string, string[]>(),
    recipesByRepairTargetItem: new Map<string, string[]>(),
    recipesByRepairTargetEntity: new Map<string, string[]>(),
    recipesByRepairTargetBlock: new Map<string, string[]>(),
    recipesNoInputs: [] as string[],
  };
  for (const recipe of registry.recipes.values()) {
    indexSingleRecipe(recipe, out);
  }
  for (const entries of out.recipesBySkillUnlock.values()) {
    entries.sort((a, b) => a.level - b.level);
  }
  return out;
};

const actorSummaryCanBashObstacle = (actor: NonNullable<ReturnType<Registry['actors']['get']>>): boolean => {
  const intervals = actor.agent?.obstacleBashIntervalSimSeconds;
  if (!(actor.bashStrike !== undefined && intervals)) {
    return false;
  }
  return (
    intervals.chase !== null || intervals.noise !== null || intervals.release !== null || intervals.investigate !== null
  );
};

const summarizeActorForReachability = (
  actor: NonNullable<ReturnType<Registry['actors']['get']>>,
): ActorReachabilitySummary => ({
  id: actor.id,
  authoredOnly: actor.authoredOnly === true,
  spawnWeight: actor.spawnWeight,
  ...(actor.loot === undefined ? {} : { loot: actor.loot }),
  wearSlots: [...actor.wearSlots],
  ...(actor.outfitBag === undefined ? {} : { outfitBagMax: actor.outfitBag.max }),
  canBashObstacle: actorSummaryCanBashObstacle(actor),
  ...(actor.bashStrike === undefined ? {} : { bashStrike: actor.bashStrike }),
  hostile: Boolean(
    actor.attack !== undefined ||
      actor.abilities.includes('acidSpit') ||
      actor.abilities.includes('pounce') ||
      actor.agent !== undefined,
  ),
  attackMoveStrikes: (actor.attack?.moves ?? []).map((move) => move.strike),
  pounceMoveStrikes: (actor.pounce?.moves ?? []).map((move) => move.strike),
  acidSpitMoves: (actor.acidSpit?.moves ?? []).map((move) => ({
    damage: move.damage,
    damageKind: move.damageKind,
  })),
  ...(actor.acidSpit === undefined
    ? {}
    : {
        acidSpitPuddle: {
          damagePerSimSecond: actor.acidSpit.puddle.damagePerSimSecond,
          damageKind: actor.acidSpit.puddle.damageKind,
        },
      }),
  ...(actor.downed?.dismember === undefined
    ? {}
    : {
        dismember: {
          quality: actor.downed.dismember.quality,
          level: actor.downed.dismember.level,
        },
      }),
});

const indexActorAndPlayerSummaries = (registry: Registry) => {
  const settlementHordeClaimants: string[] = [];
  const ordinarySpawnWeightEntries: [string, number][] = [];
  const actorsById = new Map<string, ActorReachabilitySummary>();
  for (const [actorId, actor] of registry.actors) {
    actorsById.set(actorId, summarizeActorForReachability(actor));
    if (actor.capability?.includes('settlementHorde')) {
      settlementHordeClaimants.push(actor.id);
    }
    if (!actor.authoredOnly) {
      ordinarySpawnWeightEntries.push([actorId, actor.spawnWeight]);
    }
  }
  settlementHordeClaimants.sort(compareCodeUnits);
  ordinarySpawnWeightEntries.sort(([a], [b]) => compareCodeUnits(a, b));
  const ordinarySpawnWeights = new Map<string, number>(ordinarySpawnWeightEntries);

  const playerInventoryClaimants: string[] = [];
  let playerRepairTuning: PlayerRepairTuning | undefined;
  for (const [id, entry] of registry.inventory) {
    if (entry.capability?.includes('player')) {
      playerInventoryClaimants.push(id);
      playerRepairTuning = {
        repairCeiling: entry.repairCeiling,
        conditionBands: entry.conditionBands.map(({ from, word }) => ({ from, word })),
      };
    }
  }
  playerInventoryClaimants.sort(compareCodeUnits);
  if (playerInventoryClaimants.length !== 1) {
    playerRepairTuning = undefined;
  }

  const playerBodyClaimants: string[] = [];
  let playerOuterWearMultiplier: Readonly<Record<string, number>> | undefined;
  for (const [id, entry] of registry.body) {
    if (entry.capability?.includes('player')) {
      playerBodyClaimants.push(id);
      playerOuterWearMultiplier = entry.outerWearMultiplier;
    }
  }
  playerBodyClaimants.sort(compareCodeUnits);
  if (playerBodyClaimants.length !== 1) {
    playerOuterWearMultiplier = undefined;
  }

  return {
    settlementHordeClaimants,
    ordinarySpawnWeights,
    actorsById,
    playerInventoryClaimants,
    playerRepairTuning,
    playerBodyClaimants,
    playerOuterWearMultiplier,
  };
};

export const buildStaticIndex = (registry: Registry): StaticReachabilityIndex => {
  const maps: ItemCapabilityMaps = {
    attachmentByModelAttachmentId: new Map(),
    addonHostPartsByMount: new Map(),
    hasAnyLightItem: false,
    firearmCalibre: new Map(),
    firearmsByCalibre: new Map(),
    wellCalibre: new Map(),
    magazinesByCalibre: new Map(),
    ammoByCalibre: new Map(),
    longGuns: new Set(),
    longGunsByLightMountKind: new Map(),
    devicesAcceptingConsumable: new Map(),
    vesselsByInitialLiquid: new Map(),
    initialLiquidByVessel: new Map(),
    fillableVesselsByLiquid: new Map(),
    anyFillableVessels: [],
    igniterItems: [],
    keysByLock: new Map(),
    cableItems: new Set(),
    meleeBlowItems: [],
    cutToolBlowItems: [],
    itemsByQuality: new Map(),
    booksByRecipe: new Map(),
    recipesByBook: new Map(),
    itemsByDisassemblyQuality: new Map(),
    itemsByDisassemblySkill: new Map(),
    itemsByUnpackQuality: new Map(),
    itemDeriversByOutput: new Map(),
  };

  for (const item of registry.items.values()) {
    indexFirearmItem(registry, item, maps);
    indexUtilityItem(registry, item, maps);
  }
  for (const parts of maps.addonHostPartsByMount.values()) {
    parts.sort(compareCodeUnits);
  }

  const { defaultFittedByItem, firearmsAcceptingAttachment } = indexAttachments(
    registry,
    maps.attachmentByModelAttachmentId,
  );
  const furnitureMaps = indexFurnitureCapabilities(registry);
  const boardingMaps = indexBoardingCapabilities(registry);
  const recipeMaps = indexRecipes(registry);
  const rubbleIds = rubbleBlockIds(registry);
  const blockRecovery = computeBlockRecovery(registry, rubbleIds);

  const calibreBySpentCase = new Map<string, string>();
  for (const calibre of maps.ammoByCalibre.keys()) {
    calibreBySpentCase.set(spentCaseId(calibre), calibre);
  }
  for (const calibre of maps.firearmsByCalibre.keys()) {
    calibreBySpentCase.set(spentCaseId(calibre), calibre);
  }

  const actorAndPlayer = indexActorAndPlayerSummaries(registry);

  return {
    registry,
    attachmentByModelAttachmentId: maps.attachmentByModelAttachmentId,
    addonHostPartsByMount: maps.addonHostPartsByMount,
    hasAnyLightItem: maps.hasAnyLightItem,
    settlementHordeClaimants: actorAndPlayer.settlementHordeClaimants,
    ordinarySpawnWeights: actorAndPlayer.ordinarySpawnWeights,
    actorsById: actorAndPlayer.actorsById,
    playerInventoryClaimants: actorAndPlayer.playerInventoryClaimants,
    playerRepairTuning: actorAndPlayer.playerRepairTuning,
    playerBodyClaimants: actorAndPlayer.playerBodyClaimants,
    playerOuterWearMultiplier: actorAndPlayer.playerOuterWearMultiplier,
    defaultFittedByItem,
    firearmCalibre: maps.firearmCalibre,
    firearmsByCalibre: maps.firearmsByCalibre,
    magazineWellCalibre: maps.wellCalibre,
    magazinesByCalibre: maps.magazinesByCalibre,
    ammoByCalibre: maps.ammoByCalibre,
    calibreBySpentCase,
    longGuns: maps.longGuns,
    longGunsByLightMountKind: maps.longGunsByLightMountKind,
    firearmsAcceptingAttachment,
    devicesAcceptingConsumable: maps.devicesAcceptingConsumable,
    chargersAcceptingCell: furnitureMaps.chargersAcceptingCell,
    vesselsByInitialLiquid: maps.vesselsByInitialLiquid,
    initialLiquidByVessel: maps.initialLiquidByVessel,
    fillableVesselsByLiquid: maps.fillableVesselsByLiquid,
    anyFillableVessels: maps.anyFillableVessels,
    igniterItems: maps.igniterItems,
    keysByLock: maps.keysByLock,
    cableItems: maps.cableItems,
    meleeBlowItems: maps.meleeBlowItems,
    cutToolBlowItems: maps.cutToolBlowItems,
    itemsByQuality: maps.itemsByQuality,
    furnitureByWorkstation: furnitureMaps.furnitureByWorkstation,
    partBlueprintByFurniture: furnitureMaps.partBlueprintByFurniture,
    furnitureAcceptingPart: furnitureMaps.furnitureAcceptingPart,
    itemServiceMinConditions: furnitureMaps.itemServiceMinConditions,
    booksByRecipe: maps.booksByRecipe,
    recipesByBook: maps.recipesByBook,
    rubbleIds,
    blockRecovery,
    ...recipeMaps,
    itemsByDisassemblyQuality: maps.itemsByDisassemblyQuality,
    itemsByDisassemblySkill: maps.itemsByDisassemblySkill,
    itemsByUnpackQuality: maps.itemsByUnpackQuality,
    itemDeriversByOutput: maps.itemDeriversByOutput,
    furnitureByTakeApartQuality: furnitureMaps.furnitureByTakeApartQuality,
    furnitureByTakeApartSkill: furnitureMaps.furnitureByTakeApartSkill,
    furnitureByPartServiceQuality: furnitureMaps.furnitureByPartServiceQuality,
    furnitureByPartServiceSkill: furnitureMaps.furnitureByPartServiceSkill,
    ...boardingMaps,
    templateSummaries: new Map(),
    vehicleFittingPlanCache: new Map(),
    vehicleDrawOutcomesCache: new Map(),
    vehicleCoverUnlocksCache: new WeakMap(),
  };
};

const summarizeTemplateBlocks = (
  registry: Registry,
  rawBlocks: CompiledTemplate['blocks'],
): { readonly blockIds: string[]; readonly hasSolid: boolean } => {
  const blockIds = new Set<string>();
  let hasSolid = false;
  for (const raw of rawBlocks) {
    if (raw === 0) {
      continue;
    }
    const def = registry.blocks[raw];
    if (def) {
      blockIds.add(def.id);
      if (def.solid) {
        hasSolid = true;
      }
    }
  }
  return { blockIds: [...blockIds], hasSolid };
};

const summarizeTemplatePiece = (
  registry: Registry,
  piece: CompiledTemplate['pieces'][number],
): { readonly summary: TemplatePieceSummary; readonly solid: boolean } => {
  const def = registry.furniture.get(piece.furniture);
  return {
    solid: Boolean(def && def.solid !== false),
    summary: {
      furniture: piece.furniture,
      pos: piece.pos,
      size: piece.size,
      ...(piece.fixed ? { fixed: true as const } : {}),
      ...(piece.wear === undefined ? {} : { wear: piece.wear }),
      ...(piece.loot === undefined ? {} : { loot: piece.loot }),
      ...(piece.lootUsage === undefined ? {} : { lootUsage: piece.lootUsage }),
      ...(piece.lootDepth === undefined ? {} : { lootDepth: piece.lootDepth }),
      ...(piece.items === undefined ? {} : { items: piece.items }),
      ...(piece.lock && def?.door ? { lockId: piece.lock.id, ...(piece.lock.locked ? { lockLocked: true } : {}) } : {}),
      ...(piece.boarding ? { boardingType: piece.boarding.type } : {}),
      ...(piece.stored === undefined ? {} : { stored: piece.stored }),
    },
  };
};

export const summarizeTemplateDirect = (registry: Registry, template: CompiledTemplate): TemplateSummary => {
  const { blockIds, hasSolid: blockSolid } = summarizeTemplateBlocks(registry, template.blocks);
  let hasSolid = blockSolid;
  const pieces: TemplatePieceSummary[] = [];
  for (const piece of template.pieces) {
    const summarized = summarizeTemplatePiece(registry, piece);
    if (summarized.solid) {
      hasSolid = true;
    }
    pieces.push(summarized.summary);
  }
  const groundLoot: TemplateGroundLootSummary[] = (template.groundLoot ?? []).map((point) => ({
    supply: point.supply,
    ...(point.lootUsage === undefined ? {} : { lootUsage: point.lootUsage }),
    ...(point.lootDepth === undefined ? {} : { lootDepth: point.lootDepth }),
  }));
  const vehicles: VehicleFittingSpec[] = (template.vehicles ?? []).map((vehicle) => ({
    blueprint: vehicle.blueprint,
    ...(vehicle.state === undefined ? {} : { state: vehicle.state }),
    ...(vehicle.removed === undefined ? {} : { removed: vehicle.removed }),
    ...(vehicle.wear === undefined ? {} : { wear: vehicle.wear }),
    ...(vehicle.liquids === undefined ? {} : { liquids: vehicle.liquids }),
    ...(vehicle.charge === undefined ? {} : { charge: vehicle.charge }),
    ...(vehicle.open === undefined ? {} : { open: vehicle.open }),
  }));
  const spawns = template.spawns
    .filter((spawn) => spawn.chance > 0)
    .map((spawn) => ({
      actor: spawn.actor,
      ...(spawn.outfitMix === undefined ? {} : { outfitMix: spawn.outfitMix }),
    }));
  return {
    id: template.id,
    size: template.size,
    lootContext: template.lootContext,
    pieces,
    groundLoot,
    vehicles,
    spawns,
    blocks: blockIds,
    hasSolid,
  };
};

export const summarizeTemplate = (index: StaticReachabilityIndex, template: CompiledTemplate): TemplateSummary => {
  const cached = index.templateSummaries.get(template);
  if (cached) {
    return cached;
  }
  const summary = summarizeTemplateDirect(index.registry, template);
  index.templateSummaries.set(template, summary);
  return summary;
};

/**
 * Rebinds a precomputed static index to another view of the same immutable registry
 * (for example, a `RegistryReadMemo` recording proxy) with a fresh per-call template summary cache.
 */
export const withIndexRegistry = (index: StaticReachabilityIndex, registry: Registry): StaticReachabilityIndex => ({
  ...index,
  registry,
  templateSummaries: new Map(),
  vehicleFittingPlanCache: new Map(),
  vehicleDrawOutcomesCache: new Map(),
  vehicleCoverUnlocksCache: new WeakMap(),
});

/**
 * Reads an actor's precomputed reachability summary without touching `registry.actors` for ordinary
 * (non-`authoredOnly`) actors whose reachability-relevant fields are captured in `reachabilityStaticKey`.
 * For `authoredOnly` or absent actors, records a targeted `registry.actors.get(actorId)` read so site-local
 * authored actors still invalidate cached checks when edited or added.
 */
export const readActorSummary = (
  index: StaticReachabilityIndex,
  actorId: string,
): ActorReachabilitySummary | undefined => {
  const summary = index.actorsById.get(actorId);
  if (summary === undefined || summary.authoredOnly) {
    void index.registry.actors.get(actorId);
  }
  return summary;
};

const serializeActorReachabilitySummary = (actor: ActorReachabilitySummary): string => {
  const acidMoves = actor.acidSpitMoves.map((move) => `${move.damageKind}:${move.damage}`).join(',');
  const acidPuddle = actor.acidSpitPuddle
    ? `${actor.acidSpitPuddle.damageKind}:${actor.acidSpitPuddle.damagePerSimSecond}`
    : '';
  const dismember = actor.dismember ? `${actor.dismember.quality}:${actor.dismember.level}` : '';
  return [
    actor.id,
    actor.spawnWeight,
    actor.loot ?? '',
    actor.wearSlots.join(','),
    actor.outfitBagMax ?? '',
    actor.canBashObstacle ? 1 : 0,
    actor.bashStrike ?? '',
    actor.hostile ? 1 : 0,
    actor.attackMoveStrikes.join(','),
    actor.pounceMoveStrikes.join(','),
    acidMoves,
    acidPuddle,
    dismember,
  ].join('/');
};

const serializeRepairTuning = (index: StaticReachabilityIndex): string => {
  if (index.playerInventoryClaimants.length > 1) {
    return `multi:${index.playerInventoryClaimants.join(',')}`;
  }
  if (index.playerRepairTuning === undefined) {
    return 'none';
  }
  const bands = index.playerRepairTuning.conditionBands.map((band) => `${band.word}=${band.from}`).join(',');
  return `${index.playerRepairTuning.repairCeiling};${bands}`;
};

const serializeOuterWearMultiplier = (index: StaticReachabilityIndex): string => {
  if (index.playerBodyClaimants.length > 1) {
    return `multi:${index.playerBodyClaimants.join(',')}`;
  }
  if (index.playerOuterWearMultiplier === undefined) {
    return 'none';
  }
  return Object.entries(index.playerOuterWearMultiplier)
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([kind, mult]) => `${kind}=${mult}`)
    .join(',');
};

/**
 * Compact canonical key for cross-section static lookups built into `StaticReachabilityIndex` (`items`+`models`
 * gun-attachment bindings and vehicle add-on host parts by mount, light-item presence, `actors`
 * `settlementHorde` capability claimants, non-`authoredOnly` actor reachability summaries, player repair tuning
 * from `inventory`, and player `outerWearMultiplier` from `body`).
 * Including this key in a `RegistryReadMemo` cache ID invalidates cached reachability results whenever any
 * reachability-relevant binding changes without recording whole-map reads on `items`, `models`, `actors`,
 * `inventory`, or `body`.
 */
export const reachabilityStaticKey = (index: StaticReachabilityIndex): string => {
  const att = [...index.attachmentByModelAttachmentId.entries()]
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([attId, itemId]) => `${attId}=${itemId}`)
    .join(',');
  const addonHosts = [...index.addonHostPartsByMount.entries()]
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([mount, parts]) => `${mount}=${parts.join(',')}`)
    .join(';');
  const actors = [...index.ordinarySpawnWeights.keys()]
    .map((actorId) => serializeActorReachabilitySummary(index.actorsById.get(actorId)!))
    .join(';');
  return [
    `att:${att}`,
    `ah:${addonHosts}`,
    `lt:${index.hasAnyLightItem ? 1 : 0}`,
    `horde:${index.settlementHordeClaimants.join(',')}`,
    `actors:${actors}`,
    `inv:${serializeRepairTuning(index)}`,
    `ow:${serializeOuterWearMultiplier(index)}`,
  ].join('|');
};

export interface ReachabilityReadSummary {
  readonly placedFurniture: ReadonlySet<string>;
  readonly found: ReadonlySet<string>;
  readonly placed: ReadonlySet<string>;
  readonly rolled: ReadonlySet<string>;
  readonly startCaseItems: ReadonlySet<string>;
  readonly vehicles: readonly { readonly blueprint: string }[];
}

const touchReadItems = (lists: readonly Iterable<string>[], touchItem: (id: string) => void): void => {
  for (const list of lists) {
    for (const itemId of list) {
      touchItem(itemId);
    }
  }
};

const touchReadFurniture = (reading: Registry, lists: readonly Iterable<string>[]): void => {
  const touched = new Set<string>();
  for (const list of lists) {
    for (const furnId of list) {
      if (touched.has(furnId)) {
        continue;
      }
      touched.add(furnId);
      const def = reading.furniture.get(furnId);
      if (def?.takeApart?.parts !== undefined) {
        void reading.partBlueprints.get(def.takeApart.parts);
      }
      if (def?.power?.device !== undefined) {
        void reading.powerDevices.get(def.power.device);
      }
    }
  }
};

const touchReadVehicles = (
  reading: Registry,
  vehicles: readonly { readonly blueprint: string; readonly state?: string | undefined }[],
  touchItem: (id: string) => void,
): void => {
  const touched = new Set<string>();
  const touchedStates = new Set<string>();
  for (const vehicle of vehicles) {
    if (vehicle.state !== undefined && !touchedStates.has(vehicle.state)) {
      touchedStates.add(vehicle.state);
      void reading.vehicleStates.get(vehicle.state);
    }
    if (touched.has(vehicle.blueprint)) {
      continue;
    }
    touched.add(vehicle.blueprint);
    for (const fitting of reading.vehicleBlueprints.get(vehicle.blueprint)?.fittings ?? []) {
      touchItem(fitting.part);
      for (const stowedItem of Object.values(fitting.stowed ?? {})) {
        touchItem(stowedItem);
      }
    }
  }
};

/**
 * Records exact `RegistryReadMemo` dependencies for a reachability check that reused a precomputed
 * `StaticReachabilityIndex`: whole-map reads only on the small global tables (materials, boardings, blocks,
 * melee classes, skills) plus per-key reads on every reached item, model, furniture, part blueprint, power
 * device, and vehicle blueprint. Player repair tuning, outer-wear multipliers, and non-`authoredOnly` actor
 * summaries are keyed via `reachabilityStaticKey`, so unrelated items, furniture, recipes, part blueprints,
 * non-reachability actor/body/inventory tuning, or authored-only look actors keep cached baseline checks valid.
 */
export const recordReachabilityStaticReads = (
  reading: Registry,
  summary: {
    readonly world: ReachabilityReadSummary;
    readonly items: Iterable<string>;
    readonly craftableEntities: Iterable<string>;
    readonly index?: StaticReachabilityIndex | undefined;
  },
): void => {
  void reading.furnitureMaterials.size;
  void reading.boardings.size;
  void reading.vehiclePartKinds.size;
  void reading.blockMaterials.size;
  void reading.meleeClasses.size;
  void reading.blocks.length;
  void reading.blockIds.size;
  void reading.skills.size;

  const touchedItems = new Set<string>();
  const touchItem = (itemId: string): void => {
    if (touchedItems.has(itemId)) {
      return;
    }
    touchedItems.add(itemId);
    const def = reading.items.get(itemId);
    if (def?.model !== undefined) {
      void reading.models.get(def.model);
    }
  };

  touchReadItems(
    [
      summary.world.found,
      summary.world.placed,
      summary.world.rolled,
      summary.world.startCaseItems,
      summary.items,
      ...(summary.index ? [...summary.index.addonHostPartsByMount.values()] : []),
    ],
    touchItem,
  );
  touchReadFurniture(reading, [summary.world.placedFurniture, summary.craftableEntities]);
  touchReadVehicles(reading, summary.world.vehicles, touchItem);
};

const repairCeilingForIndexRecipe = (index: StaticReachabilityIndex, recipe: RecipeDef): number => {
  const tuning = index.playerRepairTuning;
  if (tuning === undefined) {
    return 1;
  }
  const word = recipe.repair?.ceiling ?? tuning.repairCeiling;
  const bandIdx = tuning.conditionBands.findIndex((band) => band.word === word);
  if (bandIdx < 0) {
    return 1;
  }
  return bandIdx === tuning.conditionBands.length - 1 ? 1 : tuning.conditionBands[bandIdx]!.from;
};

const collectItemRepairSpecs = (
  index: StaticReachabilityIndex,
  itemId: string,
): readonly { readonly ceiling: number; readonly gain: number }[] => {
  const specs: { readonly ceiling: number; readonly gain: number }[] = [];
  const seen = new Set<string>();
  for (const rId of index.recipesByRepairTargetItem.get(itemId) ?? []) {
    const recipe = index.registry.recipes.get(rId);
    if (!(recipe?.repair && recipe.repair.entity === undefined && recipe.repair.block === undefined)) {
      continue;
    }
    const ceiling = repairCeilingForIndexRecipe(index, recipe);
    for (let lvl = SKILL_LEVEL_MIN; lvl <= SKILL_LEVEL_LEGENDARY; lvl += 1) {
      const gain = recipe.repair.amount + recipe.repair.perSkill * skillEffectLevel(lvl);
      if (gain <= 0) {
        continue;
      }
      const key = `${ceiling}:${gain}`;
      if (!seen.has(key)) {
        seen.add(key);
        specs.push({ ceiling, gain });
      }
    }
  }
  return specs;
};

const FLOAT64_BUF = new ArrayBuffer(8);
const FLOAT64_VIEW = new Float64Array(FLOAT64_BUF);
const UINT64_VIEW = new BigUint64Array(FLOAT64_BUF);

const floatToBits = (x: number): bigint => {
  FLOAT64_VIEW[0] = x;
  return UINT64_VIEW[0]!;
};

const bitsToFloat = (bits: bigint): number => {
  UINT64_VIEW[0] = bits;
  return FLOAT64_VIEW[0]!;
};

/** Exact smallest non-negative IEEE-754 float `x` satisfying `x + gain >= target`. */
const smallestRepairPreimage = (target: number, gain: number): number => {
  if (!(target > gain && Number.isFinite(target) && Number.isFinite(gain) && gain >= 0)) {
    return 0;
  }
  let lo = 0n;
  let hi = floatToBits(target);
  while (lo + 1n < hi) {
    const mid = (lo + hi) >> 1n;
    if (bitsToFloat(mid) + gain >= target) {
      hi = mid;
    } else {
      lo = mid;
    }
  }
  return bitsToFloat(hi);
};

const MAX_SHARED_ROLL_BACKPROP_TARGETS = 256;

const backpropagateSingleRepairTarget = (params: {
  readonly values: readonly number[];
  readonly minCond: number;
  readonly target: number;
  readonly repairSpecs: readonly { readonly ceiling: number; readonly gain: number }[];
  readonly chosen: Set<number>;
  readonly seenTargets: Set<number>;
  readonly queue: number[];
}): boolean => {
  const { values, minCond, target, repairSpecs, chosen, seenTargets, queue } = params;
  for (const { ceiling, gain } of repairSpecs) {
    if (ceiling < target) {
      continue;
    }
    const hit = values.find((v) => v < ceiling && Math.min(ceiling, v + gain) >= target);
    if (hit !== undefined) {
      chosen.add(hit);
    }
    const prev = smallestRepairPreimage(target, gain);
    if (!(prev > minCond && prev < ceiling) || seenTargets.has(prev)) {
      continue;
    }
    if (seenTargets.size >= MAX_SHARED_ROLL_BACKPROP_TARGETS) {
      return false;
    }
    seenTargets.add(prev);
    queue.push(prev);
  }
  return true;
};

const backpropagateSharedRollRepairTargets = (params: {
  readonly values: readonly number[];
  readonly minCond: number;
  readonly serviceMins: readonly number[];
  readonly repairSpecs: readonly { readonly ceiling: number; readonly gain: number }[];
  readonly chosen: Set<number>;
}): boolean => {
  const { values, minCond, serviceMins, repairSpecs, chosen } = params;
  const queue = [...serviceMins];
  const seenTargets = new Set<number>(serviceMins);
  while (queue.length > 0) {
    const target = queue.shift()!;
    if (
      !backpropagateSingleRepairTarget({
        values,
        minCond,
        target,
        repairSpecs,
        chosen,
        seenTargets,
        queue,
      })
    ) {
      return false;
    }
  }
  return true;
};

/**
 * Exact Pareto-sufficient concrete hundredths draws for a single loot roll producing multiple copies
 * of `itemId` with one shared condition in `[minCond, maxCond]` (`loot.ts`, `rollOnce`).
 * Returns `undefined` when no copy conflict is possible (either no repair recipe or no positive
 * housing service minimum exists for `itemId`).
 */
export const sharedLootRollConditionCandidates = (
  index: StaticReachabilityIndex,
  itemId: string,
  minCond: number,
  maxCond: number,
): readonly number[] | undefined => {
  if (minCond >= maxCond) {
    return undefined;
  }
  const serviceMins = index.itemServiceMinConditions.get(itemId);
  if (!serviceMins || serviceMins.length === 0) {
    return undefined;
  }
  const repairSpecs = collectItemRepairSpecs(index, itemId);
  if (repairSpecs.length === 0) {
    return undefined;
  }
  const values = hundredthsValuesInRange(minCond, maxCond);
  const chosen = new Set<number>([minCond]);
  for (const minReq of serviceMins) {
    const hit = values.find((v) => v >= minReq);
    if (hit !== undefined) {
      chosen.add(hit);
    }
  }
  if (!backpropagateSharedRollRepairTargets({ values, minCond, serviceMins, repairSpecs, chosen })) {
    return values;
  }
  const maxRepairCeiling = repairSpecs.reduce((acc, s) => Math.max(acc, s.ceiling), 0);
  const out = new Set<number>();
  for (const c of chosen) {
    out.add(c >= maxRepairCeiling ? maxCond : c);
  }
  return [...out].sort((a, b) => a - b);
};

/**
 * Records reads on every registry section that `buildStaticIndex` depends on, so a `RegistryReadMemo`
 * computation reusing a precomputed index still invalidates whenever any indexed section changes.
 */
export const touchStaticIndexSections = (registry: Registry): void => {
  void registry.actors.size;
  void registry.inventory.size;
  void registry.items.size;
  void registry.furniture.size;
  void registry.furnitureMaterials.size;
  void registry.boardings.size;
  void registry.recipes.size;
  void registry.partBlueprints.size;
  void registry.vehicleBlueprints.size;
  void registry.vehicleStates.size;
  void registry.vehiclePartKinds.size;
  void registry.blockMaterials.size;
  void registry.meleeClasses.size;
  void registry.body.size;
  void registry.models.size;
  void registry.blocks.length;
  void registry.blockIds.size;
  void registry.skills.size;
};
