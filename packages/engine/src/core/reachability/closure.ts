// Monotone least-fixpoint capability closure, worklist admission, mayHaveTwo, and sink evidence.

import { claimed } from '../capabilities.ts';
import { compareCodeUnits } from '../codeUnitOrder.ts';
import { batteryCapacityMicrojoules, consumableFits } from '../consumable.ts';
import type { RecipeDef, Registry } from '../content.ts';
import { pieceRecoveryWork } from '../disassembly.ts';
import { ONE_RAT, type Rational, ratCompare, ratDiv } from '../exactLinear.ts';
import { createFittedItemIndex, type FittedItemIndex } from '../items.ts';
import { vesselAccepts } from '../liquids.ts';
import { isMachine } from '../machineWork.ts';
import { SKILL_LEVEL_LEGENDARY } from '../skillLevels.ts';
import {
  appendOpToProducerIndex,
  type BalanceContext,
  type BalanceProducerIndex,
  buildBalanceProducerIndex,
  DEFAULT_BALANCE_LIMITS,
  solveBalance,
  solveBalanceTracked,
  type TrackedBalanceResult,
} from './balance.ts';
import {
  collectItemThresholds,
  itemWornByEnvironmentalImpact,
  itemWornByHostileAttack,
  meleeWeaponWearsOnContact,
} from './condition.ts';
import {
  type AtomicRequirement,
  type BalanceDemand,
  type BalanceGoal,
  type BalanceLimits,
  type BalanceResult,
  type DamageSource,
  type EmptyingCredit,
  fuelBurnOpId,
  itemStock,
  meetsThreshold,
  type Operation,
  type OperationAlternative,
  type OperationAward,
  type OperationEvidence,
  type OperationGroup,
  type OperationMint,
  placedStock,
  type Requirement,
  type Stock,
  stockKey,
  type Threshold,
  ZERO_INCLUSIVE,
  ZERO_STRICT,
} from './contract.ts';
import {
  computeItemDisassemblyMints,
  computeItemLiquidRecoveryMints,
  computePieceTakeApartMints,
} from './operations.ts';
import { boundPracticeGain, safePracticeForNextLevel } from './practice.ts';

export interface ClosureReadView {
  readonly presentItems: ReadonlySet<string>;
  readonly usableItems: ReadonlySet<string>;
  readonly placedTypes: ReadonlySet<string>;
  readonly achievableSkillLevels: ReadonlyMap<string, number>;
  readonly operationalMachines: ReadonlySet<string>;
  readonly runnableVehicles: ReadonlySet<string>;
  readonly litLights: ReadonlySet<string>;
  readonly admittedOps: ReadonlyMap<string, Operation>;
  readonly drawableLiquids: ReadonlySet<string>;
  readonly transferableLiquids: ReadonlySet<string>;
  readonly itemFilledLiquids: ReadonlyMap<string, ReadonlySet<string>>;
  readonly itemCharge: ReadonlyMap<string, number>;
  readonly itemRawCharge?: ReadonlyMap<string, number> | undefined;
  readonly mayHaveTwo: (itemType: string) => boolean;
  readonly handheldToolLevel: (quality: string, excludeItem?: string) => number;
  readonly stationQualityLevel: (quality: string, excludeStation?: string) => number;
  readonly mayReach: (itemType: string, atLeast: Threshold) => boolean;
  readonly queryGoal: (goal: BalanceGoal) => BalanceResult;
}

export interface ClosurePowerHook {
  readonly evaluate: (view: ClosureReadView) => {
    readonly operationalMachines: ReadonlySet<string>;
    readonly runnableVehicles?: ReadonlySet<string> | undefined;
    readonly runnableVehicleFuels?: ReadonlySet<string> | undefined;
    readonly cellCharge?: ReadonlyMap<string, number> | undefined;
    readonly internalError?: { readonly goalId: string; readonly reason: string } | undefined;
  };
  readonly toolFuelCovered?: ((recipe: RecipeDef, view: ClosureReadView) => boolean) | undefined;
  readonly toolCoversRecipe?: ((recipe: RecipeDef, toolId: string, view: ClosureReadView) => boolean) | undefined;
}

export interface ClosureInput {
  readonly registry: Registry;
  readonly operations: readonly Operation[];
  readonly finiteStockBounds: ReadonlyMap<string, Rational>;
  readonly finiteStocks: ReadonlyMap<string, Stock>;
  readonly initialPresentItems: ReadonlySet<string>;
  readonly initialUsableItems: ReadonlySet<string>;
  readonly initialItemMaxCondition?: ReadonlyMap<string, number> | undefined;
  readonly initialPlacedTypes: ReadonlySet<string>;
  readonly initialMinVesselFill?: ReadonlyMap<string, Rational> | undefined;
  readonly initialVesselsWithFilledSource?: ReadonlySet<string> | undefined;
  readonly initialDrawableLiquids?: ReadonlySet<string> | undefined;
  readonly initialItemFilledLiquids?: ReadonlyMap<string, ReadonlySet<string>> | undefined;
  readonly initialLitLights?: ReadonlySet<string> | undefined;
  readonly initialItemCharge?: ReadonlyMap<string, number> | undefined;
  readonly initialItemRawCharge?: ReadonlyMap<string, number> | undefined;
  readonly initialBurnableLights?: ReadonlySet<string> | undefined;
  readonly startingSkills?: Readonly<Record<string, number>> | undefined;
  readonly startingKnownRecipes?: ReadonlySet<string> | undefined;
  readonly startAttributes?: Readonly<Record<string, number>> | undefined;
  readonly hostileDamageKinds?: ReadonlySet<string> | undefined;
  readonly hasMeleeTarget?: boolean | undefined;
  readonly hasStrikablePiece?: boolean | undefined;
  readonly hasSolidTerrain?: boolean | undefined;
  readonly hasBashableTerrain?: boolean | undefined;
  readonly retainedPolicy?: readonly BalanceDemand[] | undefined;
  readonly powerHook?: ClosurePowerHook | undefined;
  readonly limits?: BalanceLimits | undefined;
  readonly initialInternalError?: { readonly goalId: string; readonly reason: string } | undefined;
}

export interface ClosureResult {
  readonly admittedOps: ReadonlyMap<string, Operation>;
  readonly admittedRecipes: ReadonlySet<string>;
  readonly presentItems: ReadonlySet<string>;
  readonly usableItems: ReadonlySet<string>;
  readonly placedTypes: ReadonlySet<string>;
  readonly litLights: ReadonlySet<string>;
  readonly drawableLiquids: ReadonlySet<string>;
  readonly operationalMachines: ReadonlySet<string>;
  readonly runnableVehicles: ReadonlySet<string>;
  readonly itemCharge: ReadonlyMap<string, number>;
  readonly itemRawCharge: ReadonlyMap<string, number>;
  readonly achievableSkillLevels: ReadonlyMap<string, number>;
  readonly damageableBy: ReadonlyMap<string, ReadonlySet<DamageSource>>;
  readonly itemThresholds: ReadonlyMap<string, readonly Threshold[]>;
  readonly vesselsNeedingEmptyRow: ReadonlySet<string>;
  readonly minVesselFill: ReadonlyMap<string, Rational>;
  readonly mayHaveTwo: (itemType: string) => boolean;
  readonly mayReach: (itemType: string, atLeast: Threshold) => boolean;
  readonly queryGoal: (goal: BalanceGoal) => BalanceResult;
  readonly evidenceOf: (opId: string) => OperationEvidence;
  readonly readView: ClosureReadView;
  readonly internalError?: { readonly goalId: string; readonly reason: string } | undefined;
  readonly getInternalError: () => { readonly goalId: string; readonly reason: string } | undefined;
}

/** The recipe whose result an operation makes, for the operations that make one. */
const makingRecipe = (registry: Registry, { kind, recipeId }: Operation) =>
  (kind === 'craft' || kind === 'process') && recipeId ? registry.recipes.get(recipeId) : undefined;

export const collectCraftedOutputs = (
  registry: Registry,
  closure: ClosureResult,
): { readonly items: Set<string>; readonly blocks: Set<string>; readonly entities: Set<string> } => {
  const items = new Set<string>();
  const blocks = new Set<string>();
  const entities = new Set<string>();
  for (const op of closure.admittedOps.values()) {
    const recipe = makingRecipe(registry, op);
    if (!recipe) {
      continue;
    }
    if ('item' in recipe.result) {
      items.add(recipe.result.item);
    } else if ('entity' in recipe.result) {
      entities.add(recipe.result.entity);
    } else if ('block' in recipe.result) {
      blocks.add(recipe.result.block);
      if (recipe.facingBlocks) {
        blocks.add(recipe.facingBlocks.x);
        blocks.add(recipe.facingBlocks.z);
      }
    }
  }
  return { items, blocks, entities };
};

const addNewToSet = (dst: Set<string>, items: Iterable<string> | undefined): boolean => {
  if (!items) {
    return false;
  }
  let changed = false;
  for (const item of items) {
    if (!dst.has(item)) {
      dst.add(item);
      changed = true;
    }
  }
  return changed;
};

const collectConsumedTypes = (
  groups: readonly { readonly alternatives: readonly BalanceDemand[] }[],
): { readonly items: Set<string>; readonly placed: Set<string> } => {
  const items = new Set<string>();
  const placed = new Set<string>();
  for (const alt of groups.flatMap((g) => g.alternatives)) {
    if (alt.stock.dim === 'item') {
      items.add(alt.stock.type);
    } else if (alt.stock.dim === 'placed') {
      placed.add(alt.stock.type);
    }
  }
  return { items, placed };
};

const BOARDING_PREFIX = /^boarding:/;
const ZERO_STOCK_DAMAGE: ReadonlySet<DamageSource> = new Set([
  'meleeContact',
  'hostileAttack',
  'environmentalImpact',
  'pieceStrike',
  'terrainStrike',
]);

const vesselLiquidKey = (vessel: string, liquid: string): string => `${vessel}:${liquid}`;
const sameRat = (a: Rational, b: Rational): boolean => a.num * b.den === b.num * a.den;
const sameAwardGain = (a: Rational | 'unbounded', b: Rational | 'unbounded'): boolean =>
  a === 'unbounded' || b === 'unbounded' ? a === b : sameRat(a, b);
const sameMints = (a: readonly OperationMint[], b: readonly OperationMint[]): boolean =>
  a.length === b.length &&
  a.every(
    (m, i) =>
      stockKey(m.stock) === stockKey(b[i]!.stock) &&
      sameRat(m.amount, b[i]!.amount) &&
      Boolean(m.recovered) === Boolean(b[i]!.recovered),
  );
const sameEmpties = (a: readonly EmptyingCredit[], b: readonly EmptyingCredit[]): boolean =>
  a.length === b.length && a.every((c, ci) => c.vessel === b[ci]!.vessel && sameRat(c.credit, b[ci]!.credit));
const sameGroupEmpties = (a: readonly OperationGroup[], b: readonly OperationGroup[]): boolean =>
  a.length === b.length &&
  a.every(
    (g, gi) =>
      g.alternatives.length === b[gi]!.alternatives.length &&
      g.alternatives.every((alt, ai) => {
        const other = b[gi]!.alternatives[ai]!;
        return (
          stockKey(alt.stock) === stockKey(other.stock) &&
          sameRat(alt.amount, other.amount) &&
          sameEmpties(alt.empties ?? [], other.empties ?? [])
        );
      }),
  );

const defaultDrawableLiquids = (minFill?: ReadonlyMap<string, Rational>): Set<string> => {
  const out = new Set<string>();
  for (const key of minFill?.keys() ?? []) {
    const idx = key.indexOf(':');
    if (idx >= 0) {
      out.add(key.slice(idx + 1));
    }
  }
  return out;
};

const defaultChargeForItem = (registry: Registry, id: string): number | undefined => {
  const def = registry.items.get(id);
  return batteryCapacityMicrojoules(registry, id) ?? def?.igniter?.capacity ?? def?.consumable?.capacity;
};

const seedItemCharges = (
  registry: Registry,
  present: ReadonlySet<string>,
  initial?: ReadonlyMap<string, number>,
): Map<string, number> => {
  const map = new Map(initial ?? []);
  for (const id of present) {
    if (!map.has(id)) {
      const cap = defaultChargeForItem(registry, id);
      if (cap !== undefined) {
        map.set(id, cap);
      }
    }
  }
  return map;
};

/** Whether anything obtainable strikes a light: an igniter with the charge for one ignition. */
export const usableFirestarter = (
  registry: Registry,
  present: Iterable<string>,
  charge: ReadonlyMap<string, number>,
): boolean =>
  [...present].some((id) => {
    const igniter = registry.items.get(id)?.igniter;
    return igniter !== undefined && (charge.get(id) ?? 0) >= igniter.perIgnition;
  });

/** Whether a heat source that hot can be placed, fuelled and lit; with `source`, only that one counts. */
export const heatAdmitted = (
  registry: Registry,
  admittedOps: Pick<ReadonlySet<string>, 'has'>,
  { level, source }: { readonly level: number; readonly source?: string | undefined },
): boolean =>
  [...registry.furniture.values()].some(
    ({ id, heatSource }) =>
      (source === undefined || id === source) &&
      heatSource !== undefined &&
      heatSource.level >= level &&
      admittedOps.has(fuelBurnOpId(id)),
  );

const demandKey = (d: BalanceDemand): string =>
  `${stockKey(d.stock)}:${d.amount.num}/${d.amount.den}:${d.requireEmpty ? '1' : '0'}`;

const balanceGoalKey = (goal: BalanceGoal): string => {
  const direct = goal.directDemands.map(demandKey).join(',');
  const groups = goal.groups.map((g) => g.alternatives.map(demandKey).join(',')).join(';');
  const skills = Object.entries(goal.requiredLevels)
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
  return `${direct}|${groups}|${skills}|${goal.book ?? ''}`;
};

interface ProviderEntry {
  role:
    | 'tool'
    | 'stationQuality'
    | 'station'
    | 'housing'
    | 'mount'
    | 'addonHost'
    | 'transferDonor'
    | 'transferReceiver';
  type: string;
}

const MAX_HITTING_SETS = 64;

interface StockClass {
  readonly id: number;
  readonly stocks: readonly Stock[];
  readonly clauses: readonly number[];
}

const buildMinimalClauseClasses = (
  clauses: readonly (readonly Stock[])[],
): { readonly numClauses: number; readonly classes: readonly StockClass[] } => {
  const deduped = clauses.map((clause) => {
    const map = new Map<string, Stock>();
    for (const s of clause) {
      map.set(stockKey(s), s);
    }
    return map;
  });
  const surviving = deduped.filter(
    (cand, idx) =>
      !deduped.some(
        (other, oIdx) =>
          oIdx !== idx &&
          other.size <= cand.size &&
          (other.size < cand.size || oIdx < idx) &&
          [...other.keys()].every((k) => cand.has(k)),
      ),
  );
  const stockByKey = new Map<string, Stock>();
  const clausesByKey = new Map<string, number[]>();
  for (let ci = 0; ci < surviving.length; ci += 1) {
    for (const [k, s] of surviving[ci]!) {
      stockByKey.set(k, s);
      let list = clausesByKey.get(k);
      if (!list) {
        list = [];
        clausesByKey.set(k, list);
      }
      list.push(ci);
    }
  }
  const bySig = new Map<string, { readonly stocks: Stock[]; readonly clauses: readonly number[] }>();
  for (const [k, cls] of clausesByKey) {
    const sig = cls.join(',');
    let entry = bySig.get(sig);
    if (!entry) {
      entry = { stocks: [], clauses: cls };
      bySig.set(sig, entry);
    }
    entry.stocks.push(stockByKey.get(k)!);
  }
  const classes: StockClass[] = [...bySig.values()].map((entry, id) => ({
    id,
    stocks: entry.stocks,
    clauses: entry.clauses,
  }));
  return { numClauses: surviving.length, classes };
};

const minimalHittingSets = (
  clauses: readonly (readonly Stock[])[],
): { readonly sets: readonly (readonly (readonly Stock[])[])[]; readonly overflow: boolean } => {
  const { numClauses, classes } = buildMinimalClauseClasses(clauses);
  const classesByClause: StockClass[][] = Array.from({ length: numClauses }, () => []);
  for (const cls of classes) {
    for (const ci of cls.clauses) {
      classesByClause[ci]!.push(cls);
    }
  }
  let current: { readonly items: StockClass[]; readonly ids: Set<number> }[] = [{ items: [], ids: new Set() }];
  for (let ci = 0; ci < numClauses; ci += 1) {
    const options = classesByClause[ci]!;
    const next: { readonly items: StockClass[]; readonly ids: Set<number> }[] = [];
    for (const set of current) {
      if (options.some((opt) => set.ids.has(opt.id))) {
        next.push(set);
        continue;
      }
      for (const opt of options) {
        const ids = new Set(set.ids);
        ids.add(opt.id);
        next.push({ items: [...set.items, opt], ids });
      }
    }
    const minimal = next.filter(
      (cand, idx) =>
        !next.some(
          (other, oIdx) =>
            oIdx !== idx &&
            other.ids.size <= cand.ids.size &&
            (other.ids.size < cand.ids.size || oIdx < idx) &&
            [...other.ids].every((id) => cand.ids.has(id)),
        ),
    );
    if (minimal.length > MAX_HITTING_SETS) {
      return { sets: [], overflow: true };
    }
    current = minimal;
  }
  return { sets: current.map((c) => c.items.map((cls) => cls.stocks)), overflow: false };
};

class ClosureState {
  readonly input: ClosureInput;
  readonly itemThresholds: ReadonlyMap<string, readonly Threshold[]>;
  private readonly fittedIndex: FittedItemIndex;
  readonly startingSkills: Readonly<Record<string, number>>;
  readonly startingKnownRecipes: ReadonlySet<string>;
  readonly limits: BalanceLimits;
  readonly hostileDamageKinds: ReadonlySet<string>;
  readonly initialLitLights: ReadonlySet<string>;

  readonly admittedOps = new Map<string, Operation>();
  private readonly rawOpsById = new Map<string, Operation>();
  readonly admittedRecipes = new Set<string>();
  readonly presentItems: Set<string>;
  private readonly presentModifierItems = new Set<string>();
  readonly usableItems: Set<string>;
  readonly placedTypes: Set<string>;
  readonly litLights: Set<string>;
  readonly drawableLiquids: Set<string>;
  readonly transferableLiquids = new Set<string>();
  readonly itemFilledLiquids = new Map<string, Set<string>>();
  private readonly recoveredLiquids = new Set<string>();
  readonly burnableLights: Set<string>;
  readonly itemCharge: Map<string, number>;
  readonly itemRawCharge: Map<string, number>;
  readonly vesselsNeedingEmptyRow: Set<string>;
  readonly minVesselFill: Map<string, Rational>;
  readonly achievableSkillLevels = new Map<string, number>();
  readonly damageableBy = new Map<string, Set<DamageSource>>();
  private readonly unlockedUnboundedRepairOpps = new Set<string>();
  readonly operationalMachines = new Set<string>();
  readonly runnableVehicles = new Set<string>();
  readonly runnableVehicleFuels = new Set<string>();
  readonly itemMaxCondition = new Map<string, number>();

  private readonly mayHaveTwoCache = new Map<string, boolean>();
  private readonly mayHaveTwoPlacedCache = new Map<string, boolean>();
  private readonly distinctLooseCache = new Map<string, boolean>();
  private readonly goalCache = new Map<string, TrackedBalanceResult>();
  private readonly excludedGoalCache = new Map<string, BalanceResult>();
  private readonly skillFailVersion = new Map<string, number>();
  private readonly opFailVersion = new Map<string, number>();
  private admittedVersion = 0;
  private damageableVersion = 0;
  private derivedVersion = 0;
  private cacheAdmittedVersion = -1;
  private cacheDamageableVersion = -1;
  private cacheVesselsEmptyCount = 0;
  private cachedBoundsVersion = -1;
  private cachedBounds: ReadonlyMap<string, Rational> | undefined;
  private cachedIndexVersion = -1;
  private cachedAdmittedList: Operation[] = [];
  private cachedProducerIndex: BalanceProducerIndex | undefined;
  private cachedVesselsEmptyCount = 0;
  internalError?: { readonly goalId: string; readonly reason: string } | undefined;

  constructor(input: ClosureInput) {
    this.input = input;
    const retainedIds = new Set(
      (input.retainedPolicy ?? []).flatMap((d) => (d.stock.dim === 'item' ? [d.stock.type] : [])),
    );
    this.itemThresholds = collectItemThresholds(input.registry, retainedIds);
    this.fittedIndex = createFittedItemIndex(input.registry);
    this.startingSkills = input.startingSkills ?? {};
    this.startingKnownRecipes = input.startingKnownRecipes ?? new Set();
    this.limits = input.limits ?? DEFAULT_BALANCE_LIMITS;
    this.hostileDamageKinds = input.hostileDamageKinds ?? new Set();
    this.initialLitLights = input.initialLitLights ?? new Set();
    this.presentItems = new Set(input.initialPresentItems);
    this.usableItems = new Set(input.initialUsableItems);
    this.placedTypes = new Set(input.initialPlacedTypes);
    this.litLights = new Set(this.initialLitLights);
    this.vesselsNeedingEmptyRow = new Set(input.initialVesselsWithFilledSource ?? []);
    this.minVesselFill = new Map(input.initialMinVesselFill ?? []);
    this.drawableLiquids = input.initialDrawableLiquids
      ? new Set(input.initialDrawableLiquids)
      : defaultDrawableLiquids(input.initialMinVesselFill);
    this.burnableLights = new Set(input.initialBurnableLights ?? input.initialPresentItems);
    this.itemCharge = seedItemCharges(input.registry, this.presentItems, input.initialItemCharge);
    this.itemRawCharge = new Map(input.initialItemRawCharge ?? []);
    this.internalError = input.initialInternalError;
    this.seedInitialState(input);
  }

  private seedInitialState(input: ClosureInput): void {
    for (const id of this.presentItems) {
      this.itemMaxCondition.set(id, input.initialItemMaxCondition?.get(id) ?? (this.usableItems.has(id) ? 1 : 0));
      if (input.registry.items.get(id)?.modifiers?.length) {
        this.presentModifierItems.add(id);
      }
    }
    for (const op of input.operations) {
      this.rawOpsById.set(op.id, op);
    }
    for (const skill of input.registry.skills.keys()) {
      this.achievableSkillLevels.set(skill, this.startingSkills[skill] ?? 0);
    }
    this.seedInitialItemFilledLiquids(input);
    this.refreshTransferableLiquids();
  }

  private seedInitialItemFilledLiquids(input: ClosureInput): void {
    if (input.initialItemFilledLiquids) {
      for (const [itemId, liquids] of input.initialItemFilledLiquids) {
        if (liquids.size > 0) {
          this.itemFilledLiquids.set(itemId, new Set(liquids));
        }
      }
      return;
    }
    for (const key of input.initialMinVesselFill?.keys() ?? []) {
      const idx = key.indexOf(':');
      if (idx <= 0) {
        continue;
      }
      const vessel = key.slice(0, idx);
      const liq = key.slice(idx + 1);
      if (this.presentItems.has(vessel) && this.drawableLiquids.has(liq)) {
        this.recordItemFilledLiquid(vessel, liq);
      }
    }
  }

  private recordItemFilledLiquid(itemId: string, liquid: string): void {
    let set = this.itemFilledLiquids.get(itemId);
    if (!set) {
      set = new Set();
      this.itemFilledLiquids.set(itemId, set);
    }
    set.add(liquid);
  }

  private hasPourableReceiverFor(liquid: string): boolean {
    for (const id of this.usableItems) {
      const vessel = this.registry.items.get(id)?.vessel;
      if (vessel?.pour && vesselAccepts(vessel, liquid)) {
        return true;
      }
    }
    return false;
  }

  private refreshTransferableLiquids(): boolean {
    let changed = false;
    for (const [itemId, liquids] of this.itemFilledLiquids) {
      if (this.usableItems.has(itemId) && this.registry.items.get(itemId)?.vessel?.pour) {
        changed = addNewToSet(this.transferableLiquids, liquids) || changed;
      }
    }
    for (const liq of this.recoveredLiquids) {
      if (!this.transferableLiquids.has(liq) && this.hasPourableReceiverFor(liq)) {
        this.transferableLiquids.add(liq);
        changed = true;
      }
    }
    return changed;
  }

  get registry(): Registry {
    return this.input.registry;
  }

  bumpVersion(): void {
    this.admittedVersion += 1;
  }

  private pruneCache<V>(map: Map<string, V>, keep: (v: V) => boolean): void {
    for (const [k, v] of map) {
      if (!keep(v)) {
        map.delete(k);
      }
    }
  }

  private ensureCacheCurrent(): void {
    const emptyChanged = this.cacheVesselsEmptyCount !== this.vesselsNeedingEmptyRow.size;
    if (
      !emptyChanged &&
      this.cacheAdmittedVersion === this.admittedVersion &&
      this.cacheDamageableVersion === this.damageableVersion
    ) {
      return;
    }
    this.distinctLooseCache.clear();
    if (emptyChanged) {
      this.mayHaveTwoCache.clear();
      this.mayHaveTwoPlacedCache.clear();
      this.goalCache.clear();
      this.excludedGoalCache.clear();
      this.cacheVesselsEmptyCount = this.vesselsNeedingEmptyRow.size;
    } else {
      this.pruneCache(this.mayHaveTwoCache, (ok) => ok);
      this.pruneCache(this.mayHaveTwoPlacedCache, (ok) => ok);
      this.pruneCache(this.goalCache, (entry) => entry.result.kind === 'feasible');
      this.pruneCache(this.excludedGoalCache, (res) => res.kind === 'feasible');
    }
    this.cacheAdmittedVersion = this.admittedVersion;
    this.cacheDamageableVersion = this.damageableVersion;
  }

  private effectiveFiniteStockBounds(): ReadonlyMap<string, Rational> {
    if (this.cachedBounds && this.cachedBoundsVersion === this.damageableVersion) {
      return this.cachedBounds;
    }
    let filtered: Map<string, Rational> | undefined;
    for (const [key, stock] of this.input.finiteStocks) {
      if (stock.dim !== 'repairOpportunity') {
        continue;
      }
      const sources = this.damageableBy.get(stock.target);
      if (
        this.unlockedUnboundedRepairOpps.has(key) ||
        (sources && [...sources].some((s) => ZERO_STOCK_DAMAGE.has(s)))
      ) {
        filtered ??= new Map(this.input.finiteStockBounds);
        filtered.delete(key);
      }
    }
    this.cachedBounds = filtered ?? this.input.finiteStockBounds;
    this.cachedBoundsVersion = this.damageableVersion;
    return this.cachedBounds;
  }

  private ensureProducerIndex(): BalanceProducerIndex {
    if (
      !this.cachedProducerIndex ||
      this.cachedIndexVersion !== this.admittedVersion ||
      this.cachedVesselsEmptyCount !== this.vesselsNeedingEmptyRow.size
    ) {
      this.cachedAdmittedList = [...this.admittedOps.values()];
      this.cachedVesselsEmptyCount = this.vesselsNeedingEmptyRow.size;
      this.cachedProducerIndex = buildBalanceProducerIndex({
        admittedOps: this.cachedAdmittedList,
        itemThresholds: this.itemThresholds,
        vesselsNeedingEmptyRow: this.vesselsNeedingEmptyRow,
      });
      this.cachedIndexVersion = this.admittedVersion;
    }
    return this.cachedProducerIndex;
  }

  private recordNewAdmittedOp(admitted: Operation): void {
    const prevEmptyCount = this.vesselsNeedingEmptyRow.size;
    const indexWasCurrent =
      this.cachedProducerIndex !== undefined &&
      this.cachedIndexVersion === this.admittedVersion &&
      this.cachedVesselsEmptyCount === prevEmptyCount;
    this.admittedOps.set(admitted.id, admitted);
    if (admitted.recipeId) {
      this.admittedRecipes.add(admitted.recipeId);
    }
    this.applyAdmittedEffects(admitted);
    this.bumpVersion();
    if (indexWasCurrent && this.vesselsNeedingEmptyRow.size === prevEmptyCount) {
      this.cachedAdmittedList.push(admitted);
      appendOpToProducerIndex(
        { itemThresholds: this.itemThresholds, vesselsNeedingEmptyRow: this.vesselsNeedingEmptyRow },
        this.cachedProducerIndex!,
        admitted,
      );
      this.cachedIndexVersion = this.admittedVersion;
    }
  }

  balanceContext(excludeOpId?: string): BalanceContext {
    return {
      admittedOps: this.cachedAdmittedList,
      excludeOpId,
      getProducerIndex: () => this.ensureProducerIndex(),
      finiteStockBounds: this.effectiveFiniteStockBounds(),
      finiteStocks: this.input.finiteStocks,
      itemThresholds: this.itemThresholds,
      vesselsNeedingEmptyRow: this.vesselsNeedingEmptyRow,
      startingSkills: this.startingSkills,
      skillThreshold: (_skill, level) => safePracticeForNextLevel(this.registry, level),
      retainedPolicy: this.input.retainedPolicy,
      limits: this.limits,
    };
  }

  readView(): ClosureReadView {
    return {
      presentItems: this.presentItems,
      usableItems: this.usableItems,
      placedTypes: this.placedTypes,
      achievableSkillLevels: this.achievableSkillLevels,
      operationalMachines: this.operationalMachines,
      runnableVehicles: this.runnableVehicles,
      litLights: this.litLights,
      admittedOps: this.admittedOps,
      drawableLiquids: this.drawableLiquids,
      transferableLiquids: this.transferableLiquids,
      itemFilledLiquids: this.itemFilledLiquids,
      itemCharge: this.itemCharge,
      itemRawCharge: this.itemRawCharge,
      mayHaveTwo: (type) => this.mayHaveTwo(type),
      handheldToolLevel: (quality, excludeItem) => this.handheldToolLevel(quality, excludeItem),
      stationQualityLevel: (quality, excludeStation) => this.stationQualityLevel(quality, excludeStation),
      mayReach: (type, atLeast) => this.mayReach(type, atLeast),
      queryGoal: (goal) => this.queryGoal(goal),
    };
  }

  mayReach(type: string, atLeast: Threshold): boolean {
    if (!this.presentItems.has(type)) {
      return false;
    }
    return meetsThreshold(this.itemMaxCondition.get(type) ?? 0, atLeast);
  }

  private recordInternalError(result: BalanceResult, goalId: string): BalanceResult {
    if (result.kind === 'internal' && !this.internalError) {
      this.internalError = { goalId, reason: result.reason };
    }
    return result;
  }

  queryGoal(goal: BalanceGoal, excludeOpId?: string, goalId = excludeOpId ?? 'goal'): BalanceResult {
    if (this.limits.testTamper || this.limits.testSkipFastPath) {
      return this.recordInternalError(solveBalance(this.balanceContext(excludeOpId), goal), goalId);
    }
    this.ensureCacheCurrent();
    const key = balanceGoalKey(goal);
    let base = this.goalCache.get(key);
    if (!base) {
      base = solveBalanceTracked(this.balanceContext(undefined), goal);
      if (base.result.kind === 'internal') {
        return this.recordInternalError(base.result, goalId);
      }
      this.goalCache.set(key, base);
    }
    if (
      !(excludeOpId && this.admittedOps.has(excludeOpId)) ||
      base.result.kind === 'shortfall' ||
      !base.touchedOpIds.has(excludeOpId)
    ) {
      return base.result;
    }
    const exKey = `${key}|${excludeOpId}`;
    const cachedEx = this.excludedGoalCache.get(exKey);
    if (cachedEx) {
      return cachedEx;
    }
    const res = this.recordInternalError(solveBalance(this.balanceContext(excludeOpId), goal), goalId);
    if (res.kind !== 'internal') {
      this.excludedGoalCache.set(exKey, res);
    }
    return res;
  }

  private mayHaveTwoStock(cache: Map<string, boolean>, type: string, stock: Stock, goalId: string): boolean {
    this.ensureCacheCurrent();
    const cached = cache.get(type);
    if (cached !== undefined) {
      return cached;
    }
    const bound = this.input.finiteStockBounds.get(stockKey(stock));
    if (
      (this.input.retainedPolicy?.length ?? 0) === 0 &&
      (bound === undefined || ratCompare(bound, { num: 2n, den: 1n }) >= 0n)
    ) {
      cache.set(type, true);
      return true;
    }
    const ok =
      this.queryGoal(
        { directDemands: [{ stock, amount: { num: 2n, den: 1n } }], groups: [], requiredLevels: {} },
        undefined,
        goalId,
      ).kind === 'feasible';
    if (!this.internalError) {
      cache.set(type, ok);
    }
    return ok;
  }

  mayHaveTwo(type: string): boolean {
    return (
      this.presentItems.has(type) &&
      this.mayHaveTwoStock(this.mayHaveTwoCache, type, itemStock(type, ZERO_INCLUSIVE), `mayHaveTwo:${type}`)
    );
  }

  mayHaveTwoPlaced(type: string): boolean {
    return (
      this.placedTypes.has(type) &&
      this.mayHaveTwoStock(this.mayHaveTwoPlacedCache, type, placedStock(type), `mayHaveTwoPlaced:${type}`)
    );
  }

  distinctLooseCopy(type: string, excludeRemovalOp?: string): boolean {
    if (!this.presentItems.has(type)) {
      return false;
    }
    this.ensureCacheCurrent();
    const key = `${type}|${excludeRemovalOp ?? ''}`;
    const cached = this.distinctLooseCache.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const extraDemands: BalanceDemand[] = [];
    let excludeFullOp: string | undefined;
    if (excludeRemovalOp) {
      const op = this.admittedOps.get(excludeRemovalOp);
      const partStock = op?.consumes[0]?.alternatives[0]?.stock;
      if (partStock && partStock.dim === 'vehiclePart') {
        extraDemands.push({ stock: partStock, amount: ONE_RAT });
      } else {
        excludeFullOp = excludeRemovalOp;
      }
    }
    const res = this.queryGoal(
      {
        directDemands: [{ stock: itemStock(type, ZERO_INCLUSIVE), amount: ONE_RAT }, ...extraDemands],
        groups: [],
        requiredLevels: {},
      },
      excludeFullOp,
    );
    const ok = res.kind === 'feasible';
    if (!this.internalError) {
      this.distinctLooseCache.set(key, ok);
    }
    return ok;
  }

  handheldToolLevel(quality: string, excludeItem?: string): number {
    let best = 0;
    for (const itemId of this.usableItems) {
      if (itemId === excludeItem && !this.mayHaveTwo(itemId)) {
        continue;
      }
      best = Math.max(best, this.registry.items.get(itemId)?.tool?.qualities[quality] ?? 0);
    }
    return best;
  }

  stationQualityLevel(quality: string, excludeStation?: string): number {
    let best = 0;
    for (const placedId of this.placedTypes) {
      if (placedId === excludeStation && !this.mayHaveTwoPlaced(placedId)) {
        continue;
      }
      const def = this.registry.furniture.get(placedId);
      if (def?.workstation && !isMachine(def)) {
        best = Math.max(best, def.workstation.qualities[quality] ?? 0);
      }
    }
    return best;
  }

  private stationMatchesReq(
    placedId: string,
    stationId: string,
    requireService: boolean,
    sharpeningQualities?: Readonly<Record<string, number>>,
  ): boolean {
    const def = this.registry.furniture.get(placedId);
    if (def?.workstation?.id !== stationId) {
      return false;
    }
    if (sharpeningQualities) {
      return Object.entries(sharpeningQualities).every(([q, lvl]) => (def.workstation!.qualities[q] ?? 0) >= lvl);
    }
    return !(requireService && isMachine(def)) || this.operationalMachines.has(placedId);
  }

  private atomicRequirementMet(req: AtomicRequirement): boolean {
    switch (req.kind) {
      case 'present':
        return this.presentItems.has(req.type);
      case 'usable':
        return this.usableItems.has(req.type);
      case 'condition':
        return this.mayReach(req.type, req.atLeast);
      case 'placed':
        return this.placedTypes.has(req.type);
      case 'litLight':
        return this.litLights.has(req.item);
      case 'firestarter':
        return usableFirestarter(this.registry, this.presentItems, this.itemCharge);
      case 'heat':
        return heatAdmitted(this.registry, this.admittedOps, req);
      case 'vehicleEngine':
        return req.fuel
          ? this.runnableVehicleFuels.has(`${req.vehicle}:${req.fuel}`)
          : this.runnableVehicles.has(req.vehicle);
      case 'mayHaveTwo':
        return this.mayHaveTwo(req.type);
      case 'distinctLooseCopy':
        return this.distinctLooseCopy(req.type, req.excludeRemovalOp);
      case 'damageable': {
        const sources = this.damageableBy.get(req.target);
        return Boolean(sources && (req.by ? sources.has(req.by) : sources.size > 0));
      }
      case 'quality': {
        const hh = req.via === 'station' ? 0 : this.handheldToolLevel(req.quality, req.excludeItem);
        const st = req.via === 'handheld' ? 0 : this.stationQualityLevel(req.quality, req.excludeStation);
        return Math.max(hh, st) >= req.level;
      }
      case 'station':
        return [...this.placedTypes].some((id) =>
          this.stationMatchesReq(id, req.stationId, req.requireService, req.sharpeningQualities),
        );
      case 'service':
        return this.operationalMachines.has(req.machine);
      case 'level':
        return (this.achievableSkillLevels.get(req.skill) ?? 0) >= req.level;
      case 'knows':
        return this.startingKnownRecipes.has(req.recipe) || this.admittedRecipes.has(req.recipe);
      case 'liquid':
        return req.as === 'transferable'
          ? this.transferableLiquids.has(req.liquid)
          : this.drawableLiquids.has(req.liquid);
      case 'charge':
        return (this.itemCharge.get(req.carrier) ?? 0) >= req.microjoules;
      default: {
        const neverReq: never = req;
        throw new Error(`Unknown requirement: ${String(neverReq)}`);
      }
    }
  }

  requirementsMet(requires: readonly Requirement[]): boolean {
    return requires.every((req) =>
      'anyOf' in req ? req.anyOf.some((atom) => this.atomicRequirementMet(atom)) : this.atomicRequirementMet(req),
    );
  }

  private canTurnOnLight(itemId: string, hasFirestarter: boolean): boolean {
    if (this.initialLitLights.has(itemId)) {
      return true;
    }
    if (!this.presentItems.has(itemId)) {
      return false;
    }
    const def = this.registry.items.get(itemId);
    const light = def?.light;
    if (!light || (light.burning?.ignition === 'firestarter' && !hasFirestarter)) {
      return false;
    }
    if (light.burnTimeGameHours !== undefined) {
      return this.burnableLights.has(itemId);
    }
    if (light.liquidFuel) {
      return light.liquidFuel.accepts.some(
        (liq) => this.minVesselFill.has(vesselLiquidKey(itemId, liq)) || this.drawableLiquids.has(liq),
      );
    }
    if (def.consumableSlot) {
      return [...this.presentItems].some(
        (cellId) =>
          consumableFits(this.registry, itemId, cellId) &&
          ((this.itemCharge.get(cellId) ?? 0) > 0 || (this.itemRawCharge.get(cellId) ?? 0) > 0),
      );
    }
    return def.consumable || def.igniter
      ? (this.itemCharge.get(itemId) ?? 0) > 0 || (this.itemRawCharge.get(itemId) ?? 0) > 0
      : true;
  }

  private addDamageable(target: string, by: DamageSource): boolean {
    let set = this.damageableBy.get(target);
    if (!set) {
      set = new Set();
      this.damageableBy.set(target, set);
    }
    if (set.has(by)) {
      return false;
    }
    set.add(by);
    this.damageableVersion += 1;
    return true;
  }

  private refreshPowerFacts(): boolean {
    const hook = this.input.powerHook;
    if (!hook) {
      return false;
    }
    const evalRes = hook.evaluate(this.readView());
    if (evalRes.internalError && !this.internalError) {
      this.internalError = evalRes.internalError;
      return false;
    }
    let changed = addNewToSet(this.operationalMachines, evalRes.operationalMachines);
    changed = addNewToSet(this.runnableVehicles, evalRes.runnableVehicles) || changed;
    changed = addNewToSet(this.runnableVehicleFuels, evalRes.runnableVehicleFuels) || changed;
    for (const [cellId, charge] of evalRes.cellCharge ?? []) {
      if (charge > (this.itemCharge.get(cellId) ?? 0)) {
        this.itemCharge.set(cellId, charge);
        changed = true;
      }
    }
    return changed;
  }

  private isSolidPlacedBlock(placed: string): boolean {
    if (!placed.startsWith('block:')) {
      return false;
    }
    const idx = this.registry.blockIds.get(placed.slice('block:'.length));
    const block = idx === undefined ? undefined : this.registry.blocks[idx];
    return Boolean(block?.solid);
  }

  private isBreakablePlacedBlock(placed: string): boolean {
    if (!placed.startsWith('block:')) {
      return false;
    }
    const idx = this.registry.blockIds.get(placed.slice('block:'.length));
    const block = idx === undefined ? undefined : this.registry.blocks[idx];
    return Boolean(block?.solid && this.registry.blockMaterials.get(block.material)?.breakable);
  }

  private hasAttainableMeleeTarget(): boolean {
    if (
      this.input.hasMeleeTarget ||
      this.input.hasSolidTerrain ||
      this.input.hasBashableTerrain ||
      this.input.hasStrikablePiece
    ) {
      return true;
    }
    for (const placed of this.placedTypes) {
      if (this.isSolidPlacedBlock(placed) || this.registry.furniture.has(placed)) {
        return true;
      }
    }
    return false;
  }

  private refreshItemDamageFacts(itemId: string, hasMeleeTarget: boolean): boolean {
    let changed = false;
    if (itemWornByEnvironmentalImpact(this.registry, itemId)) {
      changed = this.addDamageable(itemId, 'environmentalImpact') || changed;
    }
    if (this.hostileDamageKinds.size > 0 && itemWornByHostileAttack(this.registry, itemId, this.hostileDamageKinds)) {
      changed = this.addDamageable(itemId, 'hostileAttack') || changed;
    }
    if (hasMeleeTarget && this.usableItems.has(itemId) && meleeWeaponWearsOnContact(this.registry, itemId)) {
      changed = this.addDamageable(itemId, 'meleeContact') || changed;
    }
    return changed;
  }

  private refreshPlacedDamageFacts(): boolean {
    let changed = false;
    for (const placed of this.placedTypes) {
      if (placed.startsWith('block:')) {
        if (this.isBreakablePlacedBlock(placed)) {
          changed = this.addDamageable(placed, 'terrainStrike') || changed;
        }
      } else if (this.registry.furniture.has(placed)) {
        changed = this.addDamageable(`entity:${placed}`, 'pieceStrike') || changed;
      }
    }
    return changed;
  }

  refreshDerivedFacts(): boolean {
    let changed = this.refreshPowerFacts();
    const hasFirestarter = usableFirestarter(this.registry, this.presentItems, this.itemCharge);
    const hasMeleeTarget = this.hasAttainableMeleeTarget();
    for (const item of this.registry.items.values()) {
      if (!this.litLights.has(item.id) && this.canTurnOnLight(item.id, hasFirestarter)) {
        this.litLights.add(item.id);
        changed = true;
      }
      if (this.presentItems.has(item.id)) {
        changed = this.refreshItemDamageFacts(item.id, hasMeleeTarget) || changed;
      }
    }
    changed = this.refreshTransferableLiquids() || changed;
    changed = this.refreshPlacedDamageFacts() || changed;
    if (changed) {
      this.derivedVersion += 1;
    }
    return changed;
  }

  private skillLevelForRole(role: string | undefined): number {
    const provider = role ? claimed(this.registry.skills, role) : undefined;
    return provider ? (this.achievableSkillLevels.get(provider.id) ?? 0) : 0;
  }

  private materializePieceMints(op: Operation): readonly OperationMint[] {
    if (op.selfSource?.dim !== 'placed') {
      return op.mints;
    }
    const isBoarding = op.kind === 'boardingRemove';
    const furnId = isBoarding ? '' : op.selfSource.type;
    const boarding = isBoarding ? op.selfSource.type.replace(BOARDING_PREFIX, '') : undefined;
    const work = pieceRecoveryWork(this.registry, furnId, boarding);
    if (!work) {
      return op.mints;
    }
    const handheldToolLevels: Record<string, number> = {};
    for (const row of work.yields) {
      if (row.toolModifier) {
        handheldToolLevels[row.toolModifier.quality] = this.handheldToolLevel(row.toolModifier.quality);
      }
    }
    return computePieceTakeApartMints({
      registry: this.registry,
      furnitureId: furnId,
      boarding,
      skillLevel: this.skillLevelForRole(work.skill),
      handheldToolLevels,
      fittedIndex: this.fittedIndex,
    });
  }

  private hasRecoveryReceiverFor(donorItem: string, liquid: string): boolean {
    for (const id of this.usableItems) {
      if (id === donorItem && !this.mayHaveTwo(donorItem)) {
        continue;
      }
      const vessel = this.registry.items.get(id)?.vessel;
      if (vessel && vesselAccepts(vessel, liquid)) {
        return true;
      }
    }
    return false;
  }

  private hasNonSelfRecoveredLiquid(vessel: string, liquid: string): boolean {
    if (!this.recoveredLiquids.has(liquid)) {
      return false;
    }
    for (const op of this.admittedOps.values()) {
      if (
        op.kind === 'liquidRecover' &&
        op.embeddedLiquidSpec &&
        (op.embeddedLiquidSpec.item !== vessel || this.mayHaveTwo(vessel)) &&
        op.mints.some((m) => m.recovered && m.stock.dim === 'liquid' && m.stock.liquid === liquid && m.amount.num > 0n)
      ) {
        return true;
      }
    }
    return false;
  }

  private materializeMints(op: Operation): readonly OperationMint[] {
    if (op.kind === 'disassembly' && op.selfSource?.dim === 'item') {
      const def = this.registry.items.get(op.selfSource.type)!;
      return computeItemDisassemblyMints({
        registry: this.registry,
        def,
        skillLevel: this.skillLevelForRole(def.disassembly?.skill),
        handheldToolLevel: (q) => this.handheldToolLevel(q, def.id),
        fittedIndex: this.fittedIndex,
      });
    }
    if (op.kind === 'liquidRecover' && op.embeddedLiquidSpec) {
      const { item, op: recOp, liquids } = op.embeddedLiquidSpec;
      const def = this.registry.items.get(item)!;
      const role = recOp === 'disassembly' ? def.disassembly?.skill : def.salvageLiquidRecovery?.skill;
      const eligible = liquids.filter(({ liquid }) => this.hasRecoveryReceiverFor(item, liquid));
      return computeItemLiquidRecoveryMints({
        registry: this.registry,
        def,
        operation: recOp,
        liquids: eligible,
        skillLevel: this.skillLevelForRole(role),
        handheldToolLevel: (q) => this.handheldToolLevel(q, item),
        fittedIndex: this.fittedIndex,
      });
    }
    if (op.kind === 'pieceTakeApart' || op.kind === 'boardingRemove') {
      return this.materializePieceMints(op);
    }
    return op.mints;
  }

  private materializeConsumes(op: Operation): readonly OperationGroup[] {
    if (op.wholeRunEmptySpec?.consumesLiquid) {
      const vMin = this.minVesselFill.get(vesselLiquidKey(op.wholeRunEmptySpec.vessel, op.wholeRunEmptySpec.liquid));
      return vMin && vMin.num > 0n
        ? [{ alternatives: [{ stock: { dim: 'liquid', liquid: op.wholeRunEmptySpec.liquid }, amount: vMin }] }]
        : op.consumes;
    }
    if (!op.consumes.some((g) => g.alternatives.some((a) => a.liquidDraw !== undefined))) {
      return op.consumes;
    }
    return op.consumes.map((group) => ({
      alternatives: group.alternatives
        .map((alt, idx): OperationAlternative => ({ ...alt, sourceIndex: alt.sourceIndex ?? idx }))
        .filter((alt) => !alt.liquidDraw || this.drawableLiquids.has(alt.liquidDraw.liquid))
        .map((alt): OperationAlternative => {
          if (!alt.liquidDraw) {
            return alt;
          }
          const credits: EmptyingCredit[] = [];
          for (const vesselId of this.vesselsNeedingEmptyRow) {
            const vMin = this.minVesselFill.get(vesselLiquidKey(vesselId, alt.liquidDraw.liquid));
            if (vMin && vMin.num > 0n) {
              credits.push({ vessel: vesselId, credit: ratDiv(alt.liquidDraw.volumeMicrolitres, vMin) });
            }
          }
          return { ...alt, empties: credits.length > 0 ? credits : undefined };
        }),
    }));
  }

  private materializeAwards(op: Operation, includeOwnOutputsInGains: boolean): readonly OperationAward[] {
    if (op.awards.length === 0) {
      return op.awards;
    }
    const modState = {
      registry: this.registry,
      startAttributes: this.input.startAttributes,
      presentItems: this.presentItems,
      presentModifierItems: this.presentModifierItems,
      mayHaveTwo: (t: string) => this.mayHaveTwo(t),
      extraHeldItems:
        includeOwnOutputsInGains && op.outputItems ? op.outputItems.map((type) => ({ type, count: 1 })) : undefined,
    };
    const out: OperationAward[] = [];
    for (const award of op.awards) {
      if (op.kind === 'trigger' && op.consumes.length === 0 && award.rawAmount > 0) {
        out.push(award);
        continue;
      }
      const bounded = boundPracticeGain(modState, award);
      if (bounded.kind === 'internal') {
        this.internalError = { goalId: op.id, reason: 'invalid-certificate' };
        out.push(award);
      } else {
        out.push({ ...award, gain: bounded.gain, via: bounded.via });
      }
    }
    return out;
  }

  private materializeEmpties(op: Operation): readonly EmptyingCredit[] {
    const spec = op.wholeRunEmptySpec;
    if (!spec) {
      return op.empties;
    }
    if (!this.minVesselFill.has(vesselLiquidKey(spec.vessel, spec.liquid))) {
      return [];
    }
    if (spec.playerFitted) {
      if (spec.reusableAfterFit === false) {
        return [];
      }
      if (
        spec.removeQualities &&
        !Object.entries(spec.removeQualities).every(
          ([q, lvl]) => Math.max(this.handheldToolLevel(q), this.stationQualityLevel(q)) >= lvl,
        )
      ) {
        return [];
      }
    }
    return op.empties;
  }

  materializeOperation(op: Operation, includeOwnOutputsInGains: boolean): Operation {
    return {
      ...op,
      consumes: this.materializeConsumes(op),
      mints: this.materializeMints(op),
      empties: this.materializeEmpties(op),
      awards: this.materializeAwards(op, includeOwnOutputsInGains),
    };
  }

  private toolCoversOp(op: Operation, itemId: string): boolean {
    if (!(op.recipeId && (op.kind === 'craft' || op.kind === 'repair') && this.input.powerHook?.toolCoversRecipe)) {
      return true;
    }
    const recipe = this.registry.recipes.get(op.recipeId);
    return !recipe || this.input.powerHook.toolCoversRecipe(recipe, itemId, this.readView());
  }

  private retainedClauseForQualityReq(
    op: Operation,
    req: Extract<AtomicRequirement, { kind: 'quality' }>,
    consumedItems: ReadonlySet<string>,
    consumedPlaced: ReadonlySet<string>,
  ): Stock[] | undefined {
    const clause: Stock[] = [];
    if (req.via !== 'handheld') {
      const selfId = req.excludeStation;
      const hasFreeStation = [...this.placedTypes].some((id) => {
        if (id === selfId || consumedPlaced.has(id)) {
          return false;
        }
        const def = this.registry.furniture.get(id);
        return Boolean(
          def?.workstation && !isMachine(def) && (def.workstation.qualities[req.quality] ?? 0) >= req.level,
        );
      });
      if (hasFreeStation) {
        return undefined;
      }
      if (selfId && consumedPlaced.has(selfId) && this.stationQualityLevel(req.quality, selfId) >= req.level) {
        clause.push(placedStock(selfId));
      }
    }
    if (req.via !== 'station') {
      const providers = [...this.usableItems].filter(
        (id) =>
          (this.registry.items.get(id)?.tool?.qualities[req.quality] ?? 0) >= req.level && this.toolCoversOp(op, id),
      );
      if (providers.some((id) => !consumedItems.has(id))) {
        return undefined;
      }
      for (const id of providers) {
        clause.push(itemStock(id, ZERO_STRICT));
      }
    }
    return clause.length > 0 ? clause : undefined;
  }

  private retainedToolVariants(
    op: Operation,
    groups: readonly { readonly alternatives: readonly BalanceDemand[] }[],
  ): {
    readonly variants: readonly {
      readonly direct: readonly BalanceDemand[];
      readonly extraGroups: readonly { readonly alternatives: readonly BalanceDemand[] }[];
    }[];
    readonly overflow: boolean;
  } {
    const base: BalanceDemand[] = [...(op.retainedDemands ?? [])];
    const { items: consumedItems, placed: consumedPlaced } = collectConsumedTypes(groups);
    if (consumedItems.size === 0 && consumedPlaced.size === 0) {
      return { variants: [{ direct: base, extraGroups: [] }], overflow: false };
    }
    const baseKeys = new Set(base.map((d) => stockKey(d.stock)));
    const clauses: Stock[][] = [];
    for (const req of op.requires) {
      if ('anyOf' in req || req.kind !== 'quality') {
        continue;
      }
      const clause = this.retainedClauseForQualityReq(op, req, consumedItems, consumedPlaced);
      if (clause && !clause.some((s) => baseKeys.has(stockKey(s)))) {
        clauses.push(clause);
      }
    }
    if (clauses.length === 0) {
      return { variants: [{ direct: base, extraGroups: [] }], overflow: false };
    }
    const hit = minimalHittingSets(clauses);
    if (hit.overflow) {
      return { variants: [], overflow: true };
    }
    return {
      variants: hit.sets.map((classList) => {
        const direct: BalanceDemand[] = [...base];
        const extraGroups: { readonly alternatives: readonly BalanceDemand[] }[] = [];
        for (const stocks of classList) {
          if (stocks.length === 1) {
            direct.push({ stock: stocks[0]!, amount: ONE_RAT });
          } else {
            extraGroups.push({ alternatives: stocks.map((stock) => ({ stock, amount: ONE_RAT })) });
          }
        }
        return { direct, extraGroups };
      }),
      overflow: false,
    };
  }

  private appendOpGoalVariants(
    op: Operation,
    directDemands: readonly BalanceDemand[],
    groups: readonly { readonly alternatives: readonly BalanceDemand[] }[],
    out: BalanceGoal[],
  ): void {
    const baseSkills = op.requiredSkills ?? {};
    if (!op.recipeId) {
      out.push({ directDemands, groups, requiredLevels: baseSkills });
      return;
    }
    if (this.startingKnownRecipes.has(op.recipeId)) {
      out.push({ directDemands, groups, requiredLevels: baseSkills });
    }
    if (op.skillUnlock) {
      out.push({
        directDemands,
        groups,
        requiredLevels: {
          ...baseSkills,
          [op.skillUnlock.skill]: Math.max(baseSkills[op.skillUnlock.skill] ?? 0, op.skillUnlock.level),
        },
      });
    }
    for (const book of op.bookRoutes ?? []) {
      out.push({ directDemands, groups, requiredLevels: baseSkills, book });
    }
  }

  private goalVariantsForOp(
    op: Operation,
    groupsOverride?: readonly { readonly alternatives: readonly BalanceDemand[] }[],
  ): BalanceGoal[] {
    const baseGroups =
      groupsOverride ??
      op.consumes.map((g) => ({
        alternatives: g.alternatives.map((a) => ({ stock: a.stock, amount: a.amount, requireEmpty: a.requireEmpty })),
      }));
    const { variants: retainedVariants, overflow } = this.retainedToolVariants(op, baseGroups);
    if (overflow) {
      if (!this.internalError) {
        this.internalError = { goalId: op.id, reason: 'tool-retention-limit' };
      }
      return [];
    }
    const transitionDemands: BalanceDemand[] = op.transitions.map((tr) => ({
      stock: tr.opportunity,
      amount: ONE_RAT,
    }));
    const variants: BalanceGoal[] = [];
    for (const { direct, extraGroups } of retainedVariants) {
      const directDemands = [...direct, ...transitionDemands];
      const groups = extraGroups.length > 0 ? [...baseGroups, ...extraGroups] : baseGroups;
      this.appendOpGoalVariants(op, directDemands, groups, variants);
    }
    return variants;
  }

  private playerFittedDrainHasLiquidSource(spec: NonNullable<Operation['wholeRunEmptySpec']>): boolean {
    return (
      this.minVesselFill.has(vesselLiquidKey(spec.vessel, spec.liquid)) ||
      (this.itemFilledLiquids.get(spec.vessel)?.has(spec.liquid) ?? false) ||
      this.transferableLiquids.has(spec.liquid) ||
      this.hasNonSelfRecoveredLiquid(spec.vessel, spec.liquid)
    );
  }

  private filledSourcePrecheckOk(rawOp: Operation): boolean {
    const spec = rawOp.wholeRunEmptySpec;
    if (!spec) {
      return true;
    }
    if (rawOp.kind === 'liquidDrain') {
      return !spec.playerFitted || this.playerFittedDrainHasLiquidSource(spec);
    }
    if (rawOp.kind === 'generatorRefuel') {
      return true;
    }
    return (
      this.minVesselFill.has(vesselLiquidKey(spec.vessel, spec.liquid)) ||
      (!spec.consumesLiquid && (this.itemFilledLiquids.get(spec.vessel)?.has(spec.liquid) ?? false))
    );
  }

  private precheckAdmission(rawOp: Operation): boolean {
    if (
      this.admittedOps.has(rawOp.id) ||
      !this.filledSourcePrecheckOk(rawOp) ||
      !this.requirementsMet(rawOp.requires)
    ) {
      return false;
    }
    if (rawOp.recipeId && this.input.powerHook?.toolFuelCovered) {
      const recipe = this.registry.recipes.get(rawOp.recipeId);
      if (recipe && !this.input.powerHook.toolFuelCovered(recipe, this.readView())) {
        return false;
      }
    }
    return true;
  }

  tryAdmit(rawOp: Operation): boolean {
    const version = this.admittedVersion + this.damageableVersion + this.derivedVersion;
    if (this.opFailVersion.get(rawOp.id) === version) {
      return false;
    }
    if (!this.precheckAdmission(rawOp)) {
      this.opFailVersion.set(rawOp.id, version);
      return false;
    }
    const op = this.materializeOperation(rawOp, false);
    if (op.consumes.some((g) => g.alternatives.length === 0)) {
      this.opFailVersion.set(rawOp.id, version);
      return false;
    }
    for (const goal of this.goalVariantsForOp(op)) {
      const res = this.queryGoal(goal, undefined, op.id);
      if (this.internalError) {
        return false;
      }
      if (res.kind === 'feasible') {
        const admitted = this.materializeOperation(rawOp, true);
        this.recordNewAdmittedOp(admitted);
        return true;
      }
    }
    if (this.internalError) {
      return false;
    }
    this.opFailVersion.set(rawOp.id, version);
    return false;
  }

  private recordFilledVesselMint(type: string, liquid: string, volumeMicrolitres: number): void {
    this.vesselsNeedingEmptyRow.add(type);
    this.recordItemFilledLiquid(type, liquid);
    const key = vesselLiquidKey(type, liquid);
    const vol: Rational = { num: BigInt(Math.round(volumeMicrolitres)), den: 1n };
    const prev = this.minVesselFill.get(key);
    if (!prev || ratCompare(vol, prev) < 0n) {
      this.minVesselFill.set(key, vol);
    }
  }

  private applyItemMintEffect(
    op: Operation,
    mint: OperationMint & { readonly stock: Extract<Stock, { dim: 'item' }> },
  ): void {
    const { type } = mint.stock;
    this.presentItems.add(type);
    const maxCond = mint.maxCondition ?? 1;
    if (maxCond > (this.itemMaxCondition.get(type) ?? -1)) {
      this.itemMaxCondition.set(type, maxCond);
    }
    if (maxCond > 0) {
      this.usableItems.add(type);
    }
    const def = this.registry.items.get(type);
    if (def?.modifiers?.length) {
      this.presentModifierItems.add(type);
    }
    if (def?.light?.burnTimeGameHours !== undefined) {
      this.burnableLights.add(type);
    }
    const charge = mint.maxCharge ?? defaultChargeForItem(this.registry, type);
    if (charge !== undefined && charge > (this.itemCharge.get(type) ?? -1)) {
      this.itemCharge.set(type, charge);
    }
    const init = def?.vessel?.initialContents;
    const isVehicleTankRemove =
      op.kind === 'partRemove' && op.source.startsWith('vehicle:') && def?.vehicle?.capabilities.includes('fuel');
    if (mint.mayBeEmpty !== true && !isVehicleTankRemove && init?.kind === 'filled' && init.volumeMicrolitres > 0) {
      this.recordFilledVesselMint(type, init.liquid, init.volumeMicrolitres);
    }
  }

  private applyMintEffect(op: Operation, mint: OperationMint): void {
    if (mint.amount.num <= 0n) {
      return;
    }
    if (mint.stock.dim === 'item') {
      this.applyItemMintEffect(op, mint as OperationMint & { readonly stock: Extract<Stock, { dim: 'item' }> });
    } else if (mint.stock.dim === 'placed') {
      this.placedTypes.add(mint.stock.type);
    } else if (mint.stock.dim === 'liquid') {
      this.drawableLiquids.add(mint.stock.liquid);
    }
  }

  private applyTransitionEffect(tr: Operation['transitions'][number]): void {
    if (!this.registry.items.has(tr.type)) {
      return;
    }
    if (tr.ceiling > (this.itemMaxCondition.get(tr.type) ?? -1)) {
      this.itemMaxCondition.set(tr.type, tr.ceiling);
    }
    if (tr.ceiling > 0) {
      this.usableItems.add(tr.type);
    }
  }

  private applyLiquidAdmittedEffects(op: Operation): void {
    const removedPart = op.kind === 'partRemove' ? op.outputItems?.[0] : undefined;
    for (const liq of op.unlocksDrawableLiquids ?? []) {
      this.drawableLiquids.add(liq);
      if (removedPart) {
        this.recordItemFilledLiquid(removedPart, liq);
      }
    }
    // The vessel that collected can pour it on, though no new filled item exists.
    if (op.kind === 'liquidCollect') {
      this.recordItemFilledLiquid(op.liquidTransfer!.receiverItem!, op.liquidTransfer!.liquid);
    }
    if (op.kind === 'liquidDrain' && op.wholeRunEmptySpec) {
      this.transferableLiquids.add(op.wholeRunEmptySpec.liquid);
    }
    if (op.kind === 'liquidRecover') {
      for (const mint of op.mints) {
        if (mint.recovered && mint.stock.dim === 'liquid' && mint.amount.num > 0n) {
          this.recoveredLiquids.add(mint.stock.liquid);
        }
      }
    }
  }

  private applyAdmittedEffects(op: Operation): void {
    for (const mint of op.mints) {
      this.applyMintEffect(op, mint);
    }
    this.applyLiquidAdmittedEffects(op);
    if (addNewToSet(this.unlockedUnboundedRepairOpps, op.unlocksUnboundedRepairOpps)) {
      this.damageableVersion += 1;
    }
    for (const tr of op.transitions) {
      this.applyTransitionEffect(tr);
    }
    this.refreshTransferableLiquids();
  }

  refreshAdmittedOpsAndSkills(): boolean {
    let changed = false;
    for (const [id, op] of this.admittedOps) {
      const next = this.materializeOperation(this.rawOpsById.get(id) ?? op, true);
      const sameAll =
        sameMints(next.mints, op.mints) &&
        sameEmpties(next.empties, op.empties) &&
        sameGroupEmpties(next.consumes, op.consumes) &&
        next.awards.every((a, i) => sameAwardGain(a.gain, op.awards[i]!.gain));
      if (!sameAll) {
        this.admittedOps.set(id, next);
        this.applyAdmittedEffects(next);
        this.bumpVersion();
        changed = true;
      }
    }
    const skillVersion = this.admittedVersion + this.damageableVersion;
    for (const skill of this.registry.skills.keys()) {
      if (this.skillFailVersion.get(skill) === skillVersion) {
        continue;
      }
      let current = this.achievableSkillLevels.get(skill) ?? 0;
      while (current < SKILL_LEVEL_LEGENDARY) {
        const res = this.queryGoal(
          { directDemands: [], groups: [], requiredLevels: { [skill]: current + 1 } },
          undefined,
          `skill:${skill}`,
        );
        if (this.internalError || res.kind !== 'feasible') {
          this.skillFailVersion.set(skill, skillVersion);
          break;
        }
        current += 1;
        this.achievableSkillLevels.set(skill, current);
        this.derivedVersion += 1;
        changed = true;
      }
    }
    return changed;
  }

  private collectStationEvidence(op: Operation, providers: ProviderEntry[]): Map<string, number> {
    const mandatoryQuals = new Map<string, number>();
    for (const req of op.requires) {
      if ('anyOf' in req || req.kind !== 'station') {
        continue;
      }
      const matching = [...this.placedTypes].filter((id) =>
        this.stationMatchesReq(id, req.stationId, req.requireService, req.sharpeningQualities),
      );
      for (const id of matching) {
        providers.push({ role: 'station', type: id });
      }
      if (matching.length > 0 && !req.sharpeningQualities) {
        for (const [q, lvl] of Object.entries(this.registry.furniture.get(matching[0]!)!.workstation!.qualities)) {
          const minAcross = Math.min(
            lvl,
            ...matching.slice(1).map((id) => this.registry.furniture.get(id)!.workstation!.qualities[q] ?? 0),
          );
          mandatoryQuals.set(q, Math.max(mandatoryQuals.get(q) ?? 0, minAcross));
        }
      }
    }
    return mandatoryQuals;
  }

  private collectStationQualityProviders(
    req: Extract<AtomicRequirement, { kind: 'quality' }>,
    providers: ProviderEntry[],
  ): void {
    for (const placedId of this.placedTypes) {
      if (placedId === req.excludeStation && !this.mayHaveTwoPlaced(placedId)) {
        continue;
      }
      const def = this.registry.furniture.get(placedId);
      if (def?.workstation && !isMachine(def) && (def.workstation.qualities[req.quality] ?? 0) >= req.level) {
        providers.push({ role: 'stationQuality', type: placedId });
      }
    }
  }

  private collectHandheldQualityProviders(
    op: Operation,
    req: Extract<AtomicRequirement, { kind: 'quality' }>,
    providers: ProviderEntry[],
  ): void {
    for (const itemId of this.usableItems) {
      const usable = itemId !== req.excludeItem || this.mayHaveTwo(itemId);
      if (
        usable &&
        (this.registry.items.get(itemId)?.tool?.qualities[req.quality] ?? 0) >= req.level &&
        this.toolCoversOp(op, itemId)
      ) {
        providers.push({ role: 'tool', type: itemId });
      }
    }
  }

  private collectQualityEvidence(
    op: Operation,
    req: Extract<AtomicRequirement, { kind: 'quality' }>,
    mandatoryQuals: ReadonlyMap<string, number>,
    providers: ProviderEntry[],
  ): void {
    if (req.via !== 'handheld') {
      this.collectStationQualityProviders(req, providers);
    }
    if (req.via !== 'station' && (mandatoryQuals.get(req.quality) ?? 0) < req.level) {
      this.collectHandheldQualityProviders(op, req, providers);
    }
  }

  private collectLiquidRecoverProviders(op: Operation, providers: ProviderEntry[]): void {
    const donorItem = op.embeddedLiquidSpec?.item;
    if (!(op.kind === 'liquidRecover' && donorItem)) {
      return;
    }
    const recovered = op.mints.filter((m) => m.recovered && m.stock.dim === 'liquid' && m.amount.num > 0n);
    if (recovered.length === 0) {
      return;
    }
    for (const recvId of this.usableItems) {
      if (recvId === donorItem && !this.mayHaveTwo(recvId)) {
        continue;
      }
      const vessel = this.registry.items.get(recvId)?.vessel;
      if (vessel && recovered.some((m) => m.stock.dim === 'liquid' && vesselAccepts(vessel, m.stock.liquid))) {
        providers.push({ role: 'transferReceiver', type: recvId });
      }
    }
  }

  private collectTransferEvidence(op: Operation, providers: ProviderEntry[]): void {
    const tr = op.liquidTransfer;
    if (tr) {
      if (tr.donorItem) {
        providers.push({ role: 'transferDonor', type: tr.donorItem });
      }
      if (tr.receiverItem) {
        providers.push({ role: 'transferReceiver', type: tr.receiverItem });
      }
      for (const recvId of tr.looseReceivers ?? []) {
        if (this.usableItems.has(recvId) && (recvId !== tr.donorItem || this.mayHaveTwo(recvId))) {
          providers.push({ role: 'transferReceiver', type: recvId });
        }
      }
    }
    this.collectLiquidRecoverProviders(op, providers);
  }

  private collectAlternativeEvidence(
    rawOp: Operation,
    admittedOp: Operation,
  ): { group: number; index: number; eligible: boolean }[] {
    const alternatives: { group: number; index: number; eligible: boolean }[] = [];
    for (let g = 0; g < rawOp.consumes.length; g += 1) {
      const rawGroup = rawOp.consumes[g]!;
      for (let a = 0; a < rawGroup.alternatives.length; a += 1) {
        const rawAlt = rawGroup.alternatives[a]!;
        if (rawAlt.liquidDraw && !this.drawableLiquids.has(rawAlt.liquidDraw.liquid)) {
          alternatives.push({ group: g, index: a, eligible: false });
          continue;
        }
        const pinned = admittedOp.consumes.map((og, idx) => ({
          alternatives: (idx === g ? [rawAlt] : og.alternatives).map((alt) => ({
            stock: alt.stock,
            amount: alt.amount,
            requireEmpty: alt.requireEmpty,
          })),
        }));
        const eligible = this.goalVariantsForOp(admittedOp, pinned).some(
          (goal) => this.queryGoal(goal, admittedOp.id).kind === 'feasible',
        );
        if (this.internalError) {
          return [];
        }
        alternatives.push({ group: g, index: a, eligible });
      }
    }
    return alternatives;
  }

  evidenceOf(opId: string): OperationEvidence {
    if (this.internalError) {
      return { operation: opId, alternatives: [], providers: [] };
    }
    const op = this.admittedOps.get(opId);
    if (!op) {
      return { operation: opId, alternatives: [], providers: [] };
    }
    const rawOp = this.rawOpsById.get(opId) ?? op;
    const providers: ProviderEntry[] = [];
    const mandatoryQuals = this.collectStationEvidence(op, providers);
    for (const req of op.requires) {
      if (!('anyOf' in req) && req.kind === 'quality') {
        this.collectQualityEvidence(op, req, mandatoryQuals, providers);
      }
    }
    this.collectTransferEvidence(op, providers);
    return { operation: opId, alternatives: this.collectAlternativeEvidence(rawOp, op), providers };
  }
}

export const computeClosure = (input: ClosureInput): ClosureResult => {
  const state = new ClosureState(input);
  let progress = true;
  while (progress && !state.internalError) {
    progress = state.refreshDerivedFacts();
    for (const op of input.operations) {
      if (state.tryAdmit(op)) {
        progress = true;
      }
      if (state.internalError) {
        break;
      }
    }
    if (!state.internalError && state.refreshAdmittedOpsAndSkills()) {
      progress = true;
    }
  }
  return {
    admittedOps: state.admittedOps,
    admittedRecipes: state.admittedRecipes,
    presentItems: state.presentItems,
    usableItems: state.usableItems,
    placedTypes: state.placedTypes,
    litLights: state.litLights,
    drawableLiquids: state.drawableLiquids,
    operationalMachines: state.operationalMachines,
    runnableVehicles: state.runnableVehicles,
    itemCharge: state.itemCharge,
    itemRawCharge: state.itemRawCharge,
    achievableSkillLevels: state.achievableSkillLevels,
    damageableBy: state.damageableBy,
    itemThresholds: state.itemThresholds,
    vesselsNeedingEmptyRow: state.vesselsNeedingEmptyRow,
    minVesselFill: state.minVesselFill,
    mayHaveTwo: (type) => state.mayHaveTwo(type),
    mayReach: (type, atLeast) => state.mayReach(type, atLeast),
    queryGoal: (goal) => state.queryGoal(goal),
    evidenceOf: (opId) => state.evidenceOf(opId),
    readView: state.readView(),
    get internalError() {
      return state.internalError;
    },
    getInternalError: () => state.internalError,
  };
};
