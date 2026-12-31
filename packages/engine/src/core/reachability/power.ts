// Runtime PowerNetwork adapter, housing failure-state evaluation, vehicle-engine charging, and craftFuel.

import { claimed } from '../capabilities.ts';
import type { CraftCharacter } from '../character.ts';
import { compareCodeUnits } from '../codeUnitOrder.ts';
import { batteryCapacityMicrojoules, CONSUMABLE_SLOT, chargerCells, consumableFits } from '../consumable.ts';
import { consumableCovers, drainOver } from '../consumableSlot.ts';
import type { FurnitureDef, RecipeDef, Registry } from '../content.ts';
import { craftWorkDuration } from '../crafting.ts';
import { DAY_PHASES, type DayCycle, type DayPhase, dayPhaseAt } from '../dayPhase.ts';
import { ONE_RAT } from '../exactLinear.ts';
import { liftableFurniture } from '../furnitureMove.ts';
import { housingBlueprint, partFailure } from '../housing.ts';
import { createFittedItemIndex, type FittedItemIndex, type Item } from '../items.ts';
import { vesselAccepts } from '../liquids.ts';
import { isMachine } from '../machineWork.ts';
import { type PowerDeviceState, type PowerLink, PowerNetwork, type PowerState } from '../power.ts';
import { exactUnits, POWER_UNITS, type PowerDeviceDef, type PowerTuningDef } from '../powerContent.ts';
import { primaryActionForItemType } from '../primaryAction.ts';
import { recipeSkillRequirements } from '../recipeSkills.ts';
import type { PartBlueprintDef } from '../schema.ts';
import { hasSwitch } from '../sitePower.ts';
import { gameSeconds } from '../time.ts';
import {
  addCount,
  authoredDeviceCount,
  type CountBound,
  isAblated,
  isZeroCount,
  minCount,
  subCount,
  type WorldBounds,
} from './bounds.ts';
import type { ClosurePowerHook, ClosureReadView } from './closure.ts';
import { itemRepairOpportunityEffects } from './condition.ts';
import {
  type AtomicRequirement,
  type BalanceDemand,
  housingPartStock,
  itemStock,
  liquidStock,
  meetsThreshold,
  type Operation,
  type OperationGroup,
  type OperationMint,
  placedStock,
  type Threshold,
  ZERO_INCLUSIVE,
  ZERO_STRICT,
} from './contract.ts';
import { mintFactoryFittedChildren } from './operations.ts';
import type { VehicleRuntimeDescriptor } from './vehicleSources.ts';

/** Strict `< 1` maximum returned by `Rng.next()`. */
const MAX_RNG_NEXT = 4_294_967_295 / 4_294_967_296;

const DEFAULT_DAY_CYCLE: DayCycle = { latitudeDegrees: 45, date: { month: 6, day: 21 }, twilight: 'nautical' };
const DEFAULT_POWER_TUNING: PowerTuningDef = { id: 'default', capability: 'power', tickSimSeconds: 1 };

export interface HousingExtractionOutput {
  readonly operations: Operation[];
  readonly housingPartStocks: Map<
    string,
    { readonly stock: ReturnType<typeof housingPartStock>; readonly count: CountBound }
  >;
}

const seededMaxCondition = (range: readonly [number, number]): number =>
  range[0] === range[1] ? range[0] : range[0] + MAX_RNG_NEXT * (range[1] - range[0]);

/** True when a slot can spawn either healthy (`initial`) or failed in `among`, needing `:initial` provenance stock. */
export const slotHasInitialStock = (slot: PartBlueprintDef['slots'][number], among: readonly string[]): boolean => {
  const alwaysFails = among.length === 1 && among[0] === slot.id;
  return Boolean(slot.initial && !alwaysFails && among.includes(slot.id));
};

interface HousingSlotExtractCtx {
  readonly registry: Registry;
  readonly def: FurnitureDef;
  readonly blueprint: PartBlueprintDef;
  readonly slot: PartBlueprintDef['slots'][number];
  readonly placedCount: CountBound;
  readonly among: readonly string[];
  readonly fittedIndex: FittedItemIndex;
  readonly withoutSources?: ReadonlySet<string> | undefined;
  readonly operations: Operation[];
  readonly housingPartStocks: Map<
    string,
    { readonly stock: ReturnType<typeof housingPartStock>; readonly count: CountBound }
  >;
}

const pushHousingCandidateOps = (
  ctx: HousingSlotExtractCtx,
  cand: { readonly tag: string; readonly item: string; readonly cond: readonly [number, number] },
  meta: {
    readonly requires: AtomicRequirement[];
    readonly requiredSkills: Record<string, number>;
    readonly partStock: ReturnType<typeof housingPartStock>;
    readonly initialStock: ReturnType<typeof housingPartStock>;
    readonly ruinStock: ReturnType<typeof housingPartStock>;
    readonly hasInitialStock: boolean;
  },
): void => {
  const { registry, def, blueprint, slot, fittedIndex, withoutSources, operations } = ctx;
  const itemDef = registry.items.get(cand.item);
  const repairEffects = itemRepairOpportunityEffects(registry, cand.item, cand.cond[0]);
  const fittedMints = mintFactoryFittedChildren({
    registry,
    itemId: cand.item,
    instances: 1n,
    fittedIndex,
    withoutSources,
  });
  const init = itemDef?.vessel?.initialContents;
  const filledInit = init?.kind === 'filled' && init.volumeMicrolitres > 0;
  const liquidMints: OperationMint[] = filledInit
    ? [{ stock: liquidStock(init.liquid), amount: { num: BigInt(Math.round(init.volumeMicrolitres)), den: 1n } }]
    : [];
  const mints: OperationMint[] = [
    {
      stock: itemStock(cand.item, ZERO_INCLUSIVE),
      amount: ONE_RAT,
      maxCondition: seededMaxCondition(cand.cond),
      mayBeEmpty: !filledInit,
    },
    ...fittedMints,
    ...liquidMints,
    ...repairEffects.mints,
  ];
  const removeConsumes: OperationGroup[] =
    meta.hasInitialStock && cand.tag === 'initial'
      ? [
          { alternatives: [{ stock: meta.partStock, amount: ONE_RAT }] },
          { alternatives: [{ stock: meta.initialStock, amount: ONE_RAT }] },
        ]
      : [{ alternatives: [{ stock: meta.partStock, amount: ONE_RAT }] }];
  const baseOp = {
    kind: 'partRemove' as const,
    origin: { section: 'partBlueprints', id: blueprint.id, path: `partBlueprints:${blueprint.id}` },
    source: `furniture:${def.id}`,
    mints,
    transitions: [],
    empties: [],
    awards: [],
    outputItems: [cand.item],
    ...(repairEffects.unlocksUnbounded.length > 0
      ? { unlocksUnboundedRepairOpps: repairEffects.unlocksUnbounded }
      : {}),
  };
  operations.push(
    {
      ...baseOp,
      id: `housingPartRemove:${def.id}:${slot.id}:${cand.tag}:${cand.item}`,
      requires: meta.requires,
      consumes: removeConsumes,
      requiredSkills: meta.requiredSkills,
    },
    {
      ...baseOp,
      id: `housingPartRuin:${def.id}:${slot.id}:${cand.tag}:${cand.item}`,
      requires: [],
      consumes: [{ alternatives: [{ stock: meta.ruinStock, amount: ONE_RAT }] }, ...removeConsumes],
      requiredSkills: {},
    },
  );
};

const extractHousingSlotOps = (ctx: HousingSlotExtractCtx): void => {
  const { registry, def, slot, placedCount, among, withoutSources, housingPartStocks } = ctx;
  const partStock = housingPartStock(def.id, slot.id);
  housingPartStocks.set(`housingPart:${def.id}:${slot.id}`, { stock: partStock, count: placedCount });
  const hasInitialStock = slotHasInitialStock(slot, among);
  const initialStock = housingPartStock(def.id, `${slot.id}:initial`);
  if (hasInitialStock) {
    housingPartStocks.set(`housingPart:${def.id}:${slot.id}:initial`, { stock: initialStock, count: placedCount });
  }
  const ruinStock = housingPartStock(def.id, `${slot.id}:ruin`);
  housingPartStocks.set(`housingPart:${def.id}:${slot.id}:ruin`, { stock: ruinStock, count: 0 });
  const candidates: { readonly tag: string; readonly item: string; readonly cond: readonly [number, number] }[] = [];
  const alwaysFails = among.length === 1 && among[0] === slot.id;
  if (slot.initial && !alwaysFails) {
    candidates.push({ tag: 'initial', item: slot.initial.item, cond: slot.initial.condition });
  }
  if (slot.failed && among.includes(slot.id)) {
    candidates.push({ tag: 'failed', item: slot.failed.item, cond: slot.failed.condition });
  }
  const requiredSkills: Record<string, number> = {};
  for (const { skill, level } of recipeSkillRequirements(registry, { skills: slot.service.skills })) {
    requiredSkills[skill] = Math.max(requiredSkills[skill] ?? 0, level);
  }
  const requires: AtomicRequirement[] = [
    { kind: 'placed', type: def.id },
    ...Object.entries(slot.service.qualities).map(
      ([quality, level]): AtomicRequirement => ({ kind: 'quality', quality, level }),
    ),
    ...Object.entries(requiredSkills).map(([skill, level]): AtomicRequirement => ({ kind: 'level', skill, level })),
  ];
  for (const cand of candidates) {
    if (!isAblated(withoutSources, 'item', cand.item)) {
      pushHousingCandidateOps(ctx, cand, {
        requires,
        requiredSkills,
        partStock,
        initialStock,
        ruinStock,
        hasInitialStock,
      });
    }
  }
};

/**
 * Emits `partRemove` operations for housing slots (`packages/engine/src/core/housingPartJob.ts` and `packages/engine/src/core/furnitureMove.ts`, `planRuin`)
 * backed by finite `housingPartStock` and `:initial` provenance stock.
 */
export const extractHousingPartOps = (params: {
  readonly registry: Registry;
  readonly bounds: WorldBounds;
  readonly withoutSources?: ReadonlySet<string> | undefined;
  readonly destructibleMode?: 'all' | 'nonEssentialRemovable' | undefined;
  readonly fittedIndex?: FittedItemIndex | undefined;
}): HousingExtractionOutput => {
  const { registry, bounds, withoutSources, destructibleMode = 'all', fittedIndex } = params;
  const index = fittedIndex ?? createFittedItemIndex(registry);
  const operations: Operation[] = [];
  const housingPartStocks = new Map<
    string,
    { readonly stock: ReturnType<typeof housingPartStock>; readonly count: CountBound }
  >();

  for (const def of registry.furniture.values()) {
    if (!def.takeApart?.parts || isAblated(withoutSources, 'furniture', def.id)) {
      continue;
    }
    const blueprint = registry.partBlueprints.get(def.takeApart.parts);
    if (!blueprint) {
      continue;
    }
    const entry = bounds.placed.get(def.id);
    const placedCount =
      destructibleMode === 'nonEssentialRemovable' && entry
        ? minCount(entry.removableCount, entry.nonEssentialCount)
        : (entry?.count ?? 0);
    const among = blueprint.failure?.among ?? [];
    for (const slot of blueprint.slots) {
      extractHousingSlotOps({
        registry,
        def,
        blueprint,
        slot,
        placedCount,
        among,
        fittedIndex: index,
        withoutSources,
        operations,
        housingPartStocks,
      });
    }
  }
  return { operations, housingPartStocks };
};

const qualitiesMet = (view: ClosureReadView, qualities: Readonly<Record<string, number>>): boolean =>
  Object.entries(qualities).every(
    ([q, lvl]) => Math.max(view.handheldToolLevel(q), view.stationQualityLevel(q)) >= lvl,
  );

const skillsMet = (registry: Registry, view: ClosureReadView, skills: Readonly<Record<string, number>>): boolean =>
  recipeSkillRequirements(registry, { skills }).every(
    ({ skill, level }) => (view.achievableSkillLevels.get(skill) ?? 0) >= level,
  );

const repairOpsMeeting = (view: ClosureReadView, itemType: string, minThreshold: Threshold): Operation[] => {
  const ops: Operation[] = [];
  for (const op of view.admittedOps.values()) {
    if (op.kind !== 'repair' && op.kind !== 'sharpen') {
      continue;
    }
    if (op.transitions.some((tr) => tr.type === itemType && meetsThreshold(tr.ceiling, minThreshold))) {
      ops.push(op);
    }
  }
  return ops;
};

type HousingReqDef = NonNullable<NonNullable<FurnitureDef['power']>['requires']>[number];
type HousingRestoreOutcome = 'restorable' | 'infeasible' | 'aborted';

const querySlotGoal = (
  view: ClosureReadView,
  furnitureId: string,
  goal: Parameters<ClosureReadView['queryGoal']>[0],
  errorRef?: PowerInternalErrorRef,
): HousingRestoreOutcome => {
  const res = view.queryGoal(goal);
  if (res.kind === 'internal') {
    if (errorRef && !errorRef.error) {
      errorRef.error = { goalId: `housing:${furnitureId}`, reason: res.reason };
    }
    return 'aborted';
  }
  return res.kind === 'feasible' ? 'restorable' : 'infeasible';
};

const tryRepairSeededSlot = (params: {
  readonly view: ClosureReadView;
  readonly furnitureId: string;
  readonly itemType: string;
  readonly minThreshold: Threshold;
  readonly baseDirectDemands: readonly BalanceDemand[];
  readonly slotSkills: Readonly<Record<string, number>>;
  readonly errorRef?: PowerInternalErrorRef | undefined;
}): HousingRestoreOutcome => {
  const { view, furnitureId, itemType, minThreshold, baseDirectDemands, slotSkills, errorRef } = params;
  for (const repairOp of repairOpsMeeting(view, itemType, minThreshold)) {
    const mergedLevels: Record<string, number> = { ...slotSkills };
    for (const [skill, level] of Object.entries(repairOp.requiredSkills ?? {})) {
      mergedLevels[skill] = Math.max(mergedLevels[skill] ?? 0, level);
    }
    const outcome = querySlotGoal(
      view,
      furnitureId,
      {
        directDemands: [...baseDirectDemands, ...(repairOp.retainedDemands ?? [])],
        groups: repairOp.consumes.map((g) => ({
          alternatives: g.alternatives.map((a) => ({ stock: a.stock, amount: a.amount, requireEmpty: a.requireEmpty })),
        })),
        requiredLevels: mergedLevels,
      },
      errorRef,
    );
    if (outcome !== 'infeasible') {
      return outcome;
    }
  }
  return 'infeasible';
};

const slotBaseDirectDemands = (
  furnitureId: string,
  blueprint: PartBlueprintDef,
  slot: PartBlueprintDef['slots'][number],
  opts: { readonly failedSlotId: string | undefined; readonly protectedStanding: boolean },
): BalanceDemand[] => {
  if (opts.protectedStanding) {
    return [];
  }
  const out: BalanceDemand[] = [{ stock: placedStock(furnitureId), amount: ONE_RAT }];
  if (opts.failedSlotId === slot.id && slotHasInitialStock(slot, blueprint.failure?.among ?? [])) {
    out.push({ stock: housingPartStock(furnitureId, `${slot.id}:initial`), amount: ONE_RAT });
  }
  return out;
};

const isSlotRestorable = (params: {
  readonly registry: Registry;
  readonly furnitureId: string;
  readonly blueprint: PartBlueprintDef;
  readonly req: HousingReqDef;
  readonly failedSlotId: string | undefined;
  readonly view: ClosureReadView;
  readonly protectedStanding: boolean;
  readonly errorRef?: PowerInternalErrorRef | undefined;
}): HousingRestoreOutcome => {
  const { registry, furnitureId, blueprint, req, failedSlotId, view, protectedStanding, errorRef } = params;
  const slot = blueprint.slots.find((s) => s.id === req.slot);
  if (!slot) {
    return 'infeasible';
  }
  const seeded = failedSlotId === slot.id ? slot.failed : slot.initial;
  const baseline = seeded ? { type: seeded.item, condition: seededMaxCondition(seeded.condition) } : undefined;
  if (partFailure(req, baseline) === undefined) {
    return 'restorable';
  }
  if (!(qualitiesMet(view, slot.service.qualities) && skillsMet(registry, view, slot.service.skills))) {
    return 'infeasible';
  }
  const slotSkills: Record<string, number> = {};
  for (const { skill, level } of recipeSkillRequirements(registry, { skills: slot.service.skills })) {
    slotSkills[skill] = Math.max(slotSkills[skill] ?? 0, level);
  }
  const baseDirectDemands = slotBaseDirectDemands(furnitureId, blueprint, slot, { failedSlotId, protectedStanding });
  const minThreshold: Threshold = req.minimum === undefined ? ZERO_STRICT : { value: req.minimum, strict: false };
  const spares = slot.accepts.filter((part) => req.parts.includes(part) && view.mayReach(part, minThreshold));
  if (spares.length > 0) {
    const spareOutcome = querySlotGoal(
      view,
      furnitureId,
      {
        directDemands: baseDirectDemands,
        groups: [{ alternatives: spares.map((part) => ({ stock: itemStock(part, minThreshold), amount: ONE_RAT })) }],
        requiredLevels: slotSkills,
      },
      errorRef,
    );
    if (spareOutcome !== 'infeasible') {
      return spareOutcome;
    }
  }
  if (seeded && req.parts.includes(seeded.item) && slot.accepts.includes(seeded.item)) {
    return tryRepairSeededSlot({
      view,
      furnitureId,
      itemType: seeded.item,
      minThreshold,
      baseDirectDemands,
      slotSkills,
      errorRef,
    });
  }
  return 'infeasible';
};

const isHousingStateRestorable = (params: {
  readonly registry: Registry;
  readonly furnitureId: string;
  readonly blueprint: PartBlueprintDef;
  readonly requires: readonly HousingReqDef[];
  readonly failedSlotId: string | undefined;
  readonly view: ClosureReadView;
  readonly protectedStanding: boolean;
  readonly errorRef?: PowerInternalErrorRef | undefined;
}): HousingRestoreOutcome => {
  for (const req of params.requires) {
    const outcome = isSlotRestorable({ ...params, req });
    if (outcome !== 'restorable') {
      return outcome;
    }
  }
  return 'restorable';
};

/**
 * Evaluates each seeded failure state (`failedSlot` in `blueprint.failure.among`) independently.
 * Checks every requirement (including noncritical) per slot while relaxing cross-slot allocation
 * (ADR 0017 Exclusion 7) and preserving standing-housing and single-housing `:initial` self-sparing checks.
 */
export const isHousingAvailable = (params: {
  readonly registry: Registry;
  readonly furnitureId: string;
  readonly view: ClosureReadView;
  readonly errorRef?: PowerInternalErrorRef | undefined;
  readonly protectedStanding?: boolean | undefined;
}): boolean => {
  const { registry, furnitureId, view, errorRef, protectedStanding = false } = params;
  const def = registry.furniture.get(furnitureId);
  const reqs = def?.power?.requires;
  if (!reqs || reqs.length === 0) {
    return true;
  }
  const blueprint = housingBlueprint(registry, furnitureId);
  if (!blueprint) {
    return false;
  }
  const states: (string | undefined)[] = blueprint.failure?.among.length ? blueprint.failure.among : [undefined];
  for (const failedSlotId of states) {
    const outcome = isHousingStateRestorable({
      registry,
      furnitureId,
      blueprint,
      requires: reqs,
      failedSlotId,
      view,
      protectedStanding,
      errorRef,
    });
    if (outcome === 'restorable') {
      return true;
    }
    if (outcome === 'aborted') {
      return false;
    }
  }
  return false;
};

const supportGroupsMet = (view: ClosureReadView, groups: readonly (readonly string[])[] | undefined): boolean =>
  (groups ?? []).every((parts) => parts.some((p) => view.presentItems.has(p)));

const looseBatteryMicrojoules = (
  registry: Registry,
  bat: VehicleRuntimeDescriptor['batteries'][number],
  view: ClosureReadView,
): number | undefined => {
  if (
    bat.fittableQualities === undefined ||
    registry.items.get(bat.part)?.consumable?.rechargeable === undefined ||
    !view.presentItems.has(bat.part) ||
    !qualitiesMet(view, bat.fittableQualities) ||
    !supportGroupsMet(view, bat.requiredSupportGroups)
  ) {
    return undefined;
  }
  return Math.min(bat.capacityMicrojoules, view.itemCharge.get(bat.part) ?? 0);
};

const MATCHING_INF = 1n << 120n;

interface MatchingState {
  readonly weights: readonly (readonly bigint[])[];
  readonly u: bigint[];
  readonly v: bigint[];
  readonly p: number[];
  readonly way: number[];
}

const relaxMatchingColumn = (
  state: MatchingState,
  minv: bigint[],
  used: boolean[],
  j0: number,
): { readonly delta: bigint; readonly j1: number } => {
  const i0 = state.p[j0]!;
  const row = state.weights[i0 - 1]!;
  let delta = MATCHING_INF;
  let j1 = 0;
  for (let j = 1; j <= row.length; j += 1) {
    if (used[j]) {
      continue;
    }
    const w = row[j - 1]!;
    const cur = (w < 0n ? MATCHING_INF / 2n : -w) - state.u[i0]! - state.v[j]!;
    if (cur < minv[j]!) {
      minv[j] = cur;
      state.way[j] = j0;
    }
    if (minv[j]! < delta) {
      delta = minv[j]!;
      j1 = j;
    }
  }
  return { delta, j1 };
};

const augmentMatchingRow = (state: MatchingState, i: number, m: number): void => {
  state.p[0] = i;
  let j0 = 0;
  const minv = new Array<bigint>(m + 1).fill(MATCHING_INF);
  const used = new Array<boolean>(m + 1).fill(false);
  do {
    used[j0] = true;
    const { delta, j1 } = relaxMatchingColumn(state, minv, used, j0);
    for (let j = 0; j <= m; j += 1) {
      if (used[j]) {
        state.u[state.p[j]!] = state.u[state.p[j]!]! + delta;
        state.v[j] = state.v[j]! - delta;
      } else {
        minv[j] = minv[j]! - delta;
      }
    }
    j0 = j1;
  } while (state.p[j0]! !== 0);
  do {
    const j1 = state.way[j0]!;
    state.p[j0] = state.p[j1]!;
    j0 = j1;
  } while (j0 !== 0);
};

/** Exact polynomial Hungarian max-weight matching (`n` fittings x `m >= n` columns; negative weight = forbidden). */
const maxWeightBipartiteMatching = (weights: readonly (readonly bigint[])[]): bigint => {
  const n = weights.length;
  if (n === 0) {
    return 0n;
  }
  const m = weights[0]!.length;
  const state: MatchingState = {
    weights,
    u: new Array<bigint>(n + 1).fill(0n),
    v: new Array<bigint>(m + 1).fill(0n),
    p: new Array<number>(m + 1).fill(0),
    way: new Array<number>(m + 1).fill(0),
  };
  for (let i = 1; i <= n; i += 1) {
    augmentMatchingRow(state, i, m);
  }
  let total = 0n;
  for (let j = 1; j <= m; j += 1) {
    const i = state.p[j]!;
    if (i > 0 && weights[i - 1]![j - 1]! > 0n) {
      total += weights[i - 1]![j - 1]!;
    }
  }
  return total;
};

const recordSingletonWeight = (
  part: string,
  weight: bigint,
  singletonIndex: Map<string, number>,
  singletons: Map<number, bigint>,
): void => {
  const col = singletonIndex.get(part) ?? singletonIndex.size;
  singletonIndex.set(part, col);
  if (weight > (singletons.get(col) ?? -1n)) {
    singletons.set(col, weight);
  }
};

const summarizeBatteryFitting = (params: {
  readonly registry: Registry;
  readonly candidates: readonly VehicleRuntimeDescriptor['batteries'][number][];
  readonly view: ClosureReadView;
  readonly scale: bigint;
  readonly singletonIndex: Map<string, number>;
}): { readonly freeWeight: bigint; readonly singletons: Map<number, bigint> } => {
  const { registry, candidates, view, scale, singletonIndex } = params;
  let freeWeight = 0n;
  const singletons = new Map<number, bigint>();
  for (const bat of candidates) {
    if (bat.canStayPresent) {
      const w = BigInt(Math.round(bat.initialMicrojoules)) * scale + 1n;
      freeWeight = w > freeWeight ? w : freeWeight;
    }
    const looseMj = looseBatteryMicrojoules(registry, bat, view);
    if (looseMj === undefined) {
      continue;
    }
    const w = BigInt(Math.round(looseMj)) * scale + 1n;
    if (view.mayHaveTwo(bat.part)) {
      freeWeight = w > freeWeight ? w : freeWeight;
    } else {
      recordSingletonWeight(bat.part, w, singletonIndex, singletons);
    }
  }
  return { freeWeight, singletons };
};

const pooledVehicleBatteryEnergy = (
  registry: Registry,
  vehicle: VehicleRuntimeDescriptor,
  view: ClosureReadView,
): { readonly occupied: number; readonly pooledMicrojoules: number } => {
  const byFitting = new Map<string, VehicleRuntimeDescriptor['batteries'][number][]>();
  for (const bat of vehicle.batteries) {
    const list = byFitting.get(bat.fittingId) ?? [];
    list.push(bat);
    byFitting.set(bat.fittingId, list);
  }
  const fittingLists = [...byFitting.values()];
  const n = fittingLists.length;
  if (n === 0) {
    return { occupied: 0, pooledMicrojoules: 0 };
  }
  const scale = BigInt(n + 1);
  const singletonIndex = new Map<string, number>();
  const fittingData = fittingLists.map((candidates) =>
    summarizeBatteryFitting({ registry, candidates, view, scale, singletonIndex }),
  );
  const singletonCount = singletonIndex.size;
  const cols = singletonCount + n;
  const weights: bigint[][] = fittingData.map((fd, rowIdx) => {
    const row = new Array<bigint>(cols).fill(-1n);
    row[singletonCount + rowIdx] = fd.freeWeight;
    for (const [col, w] of fd.singletons) {
      row[col] = w;
    }
    return row;
  });
  const best = maxWeightBipartiteMatching(weights);
  return { occupied: Number(best % scale), pooledMicrojoules: Number(best / scale) };
};

const canFillVehicleFuel = (registry: Registry, view: ClosureReadView, fuel: string): boolean => {
  if (!view.drawableLiquids.has(fuel)) {
    return false;
  }
  for (const itemId of view.usableItems) {
    const def = registry.items.get(itemId);
    if (def?.vessel?.pour && vesselAccepts(def.vessel, fuel) && primaryActionForItemType(registry, itemId) === 'none') {
      return true;
    }
  }
  return false;
};

const isTankFuelableForEngine = (
  registry: Registry,
  tank: VehicleRuntimeDescriptor['tanks'][number],
  fuel: string,
  view: ClosureReadView,
): boolean => {
  if (!(tank.accepts === 'any' || tank.accepts.includes(fuel))) {
    return false;
  }
  if (tank.canStayPresent && tank.initialFuels.some((f) => f.liquid === fuel && f.maxVolume > 0)) {
    return true;
  }
  const fittableLoose =
    tank.fittableQualities !== undefined &&
    view.presentItems.has(tank.part) &&
    qualitiesMet(view, tank.fittableQualities) &&
    supportGroupsMet(view, tank.requiredSupportGroups);
  if (!(tank.canStayPresent || fittableLoose)) {
    return false;
  }
  const fillerAvailable =
    (tank.hasAccessibleFiller && qualitiesMet(view, tank.fillerCoverQualities)) ||
    (tank.fillerRestoreRoutes ?? []).some(
      (route) => qualitiesMet(view, route.qualities) && supportGroupsMet(view, route.partGroups),
    );
  if (fillerAvailable && canFillVehicleFuel(registry, view, fuel)) {
    return true;
  }
  return fittableLoose && view.drawableLiquids.has(fuel);
};

const recordVehicleChargedBatteries = (
  registry: Registry,
  vehicle: VehicleRuntimeDescriptor,
  view: ClosureReadView,
  chargedCells: Map<string, number>,
): void => {
  for (const bat of vehicle.batteries) {
    if (registry.items.get(bat.part)?.consumable?.rechargeable === undefined) {
      continue;
    }
    const removableInitial = bat.removableOpId !== undefined && view.admittedOps.has(bat.removableOpId);
    const removableAfterFit =
      bat.reusableAfterFit &&
      bat.fittableQualities !== undefined &&
      view.presentItems.has(bat.part) &&
      qualitiesMet(view, bat.fittableQualities) &&
      qualitiesMet(view, bat.removeQualities) &&
      supportGroupsMet(view, bat.requiredSupportGroups);
    if (removableInitial || removableAfterFit) {
      chargedCells.set(bat.part, Math.max(chargedCells.get(bat.part) ?? 0, bat.capacityMicrojoules));
    }
  }
};

const evaluateVehicleRunnableFuels = (
  registry: Registry,
  vehicle: VehicleRuntimeDescriptor,
  view: ClosureReadView,
  chargedCells: Map<string, number>,
): readonly string[] => {
  const hasSeat = vehicle.seats.some(
    (s) =>
      s.canStayPresent ||
      (s.fittableQualities !== undefined &&
        view.presentItems.has(s.part) &&
        qualitiesMet(view, s.fittableQualities) &&
        supportGroupsMet(view, s.requiredSupportGroups)),
  );
  if (!hasSeat) {
    return [];
  }
  const usableEngines = vehicle.engines.filter(
    (e) =>
      e.canStayPresent ||
      (e.fittableQualities !== undefined &&
        view.presentItems.has(e.part) &&
        qualitiesMet(view, e.fittableQualities) &&
        supportGroupsMet(view, e.requiredSupportGroups)),
  );
  if (usableEngines.length === 0) {
    return [];
  }
  const { occupied, pooledMicrojoules } = pooledVehicleBatteryEnergy(registry, vehicle, view);
  if (occupied === 0) {
    return [];
  }
  const fuels = new Set<string>();
  for (const eng of usableEngines) {
    if (
      pooledMicrojoules >= eng.startMicrojoules &&
      vehicle.tanks.some(
        (tank) =>
          (eng.fittingId !== tank.fittingId || eng.part === tank.part) &&
          isTankFuelableForEngine(registry, tank, eng.fuel, view),
      )
    ) {
      fuels.add(eng.fuel);
    }
  }
  if (fuels.size > 0) {
    recordVehicleChargedBatteries(registry, vehicle, view, chargedCells);
  }
  return [...fuels];
};

interface PowerInternalErrorRef {
  error?: { readonly goalId: string; readonly reason: string } | undefined;
}

const recordPowerOverflow = (errorRef: PowerInternalErrorRef | undefined, goalId: string): void => {
  if (errorRef && !errorRef.error) {
    errorRef.error = { goalId, reason: 'magnitude-limit' };
  }
};

interface PowerNode {
  readonly id: string;
  readonly furniture: string;
  readonly deviceId: string;
  readonly device: PowerDeviceDef;
  readonly availableCopies: bigint | 'unbounded';
  readonly grid: string | undefined;
  readonly isAuthored: boolean;
  readonly isHousing: boolean;
  readonly canMove: boolean;
  readonly hasSocket: boolean;
  readonly available: boolean;
  readonly storedShare: number;
  readonly fuelLitres: number;
}

const phaseStartSeconds = (cycle: DayCycle): Map<DayPhase, number> => {
  const day = dayPhaseAt(cycle, 0);
  const marks = [...new Set([0, day.dawn, day.sunrise, day.sunset, day.nightfall, 86_400])].sort((a, b) => a - b);
  const byPhase = new Map<DayPhase, number>();
  for (let i = 0; i < marks.length - 1; i += 1) {
    const mid = Math.floor((marks[i]! + marks[i + 1]!) / 2);
    const { phase } = dayPhaseAt(cycle, mid);
    if (!byPhase.has(phase)) {
      byPhase.set(phase, mid);
    }
  }
  return byPhase;
};

const sumSolarPhaseUnits = (nodes: readonly PowerNode[], phase: DayPhase): bigint | 'overflow' => {
  let total = 0n;
  for (const node of nodes) {
    if (node.available && node.device.kind === 'solar') {
      const units = safeRateUnits(node.device.outputWatts[phase]);
      if (units === 'overflow') {
        return 'overflow';
      }
      total += units;
    }
  }
  return total;
};

const pickPeakSolarStart = (
  cycle: DayCycle,
  nodes: readonly PowerNode[],
  targetId: string,
  errorRef?: PowerInternalErrorRef,
): number | 'overflow' => {
  const starts = phaseStartSeconds(cycle);
  let bestPhase: DayPhase = 'day';
  let bestOutput = -1n;
  for (const phase of DAY_PHASES) {
    if (!starts.has(phase)) {
      continue;
    }
    const total = sumSolarPhaseUnits(nodes, phase);
    if (total === 'overflow') {
      recordPowerOverflow(errorRef, `power:${targetId}`);
      return 'overflow';
    }
    if (total > bestOutput) {
      bestOutput = total;
      bestPhase = phase;
    }
  }
  return starts.get(bestPhase) ?? 43_200;
};

const hasAdmittedGeneratorRefuel = (view: ClosureReadView, liquid: string | undefined): boolean => {
  if (liquid === undefined) {
    return false;
  }
  for (const op of view.admittedOps.values()) {
    if (op.kind === 'generatorRefuel' && op.wholeRunEmptySpec?.liquid === liquid) {
      return true;
    }
  }
  return false;
};

const isDeviceProducerAvailable = (node: PowerNode, view: ClosureReadView): boolean => {
  if (!node.available) {
    return false;
  }
  const { device } = node;
  if (device.kind === 'inexhaustible') {
    return device.outputWatts > 0;
  }
  if (device.kind === 'solar') {
    return (
      Math.max(device.outputWatts.night, device.outputWatts.dawn, device.outputWatts.day, device.outputWatts.dusk) > 0
    );
  }
  if (device.kind === 'generator') {
    if (device.outputWatts <= 0) {
      return false;
    }
    return node.fuelLitres > 0 || hasAdmittedGeneratorRefuel(view, device.tank?.liquid);
  }
  return false;
};

interface PowerComponentEvalParams {
  readonly registry: Registry;
  readonly bounds: WorldBounds;
  readonly allNodes: readonly PowerNode[];
  readonly component: readonly PowerNode[];
  readonly targetId: string;
  readonly view: ClosureReadView;
  readonly hasCable: boolean;
  readonly competingEnabled?: ReadonlySet<string> | undefined;
  readonly errorRef?: PowerInternalErrorRef | undefined;
}

const canChargeMovableBattery = (battery: PowerNode, params: PowerComponentEvalParams): boolean => {
  if (!(battery.available && (battery.canMove || !battery.isAuthored))) {
    return false;
  }
  const { allNodes, bounds, view, hasCable } = params;
  return allNodes.some(
    (prod) =>
      isDeviceProducerAvailable(prod, view) &&
      (prod.grid !== undefined ||
        ((prod.canMove || !prod.isAuthored) && bounds.power.wiredGrids.size > 0) ||
        (hasCable && prod.hasSocket && battery.hasSocket)),
  );
};

const buildPowerStateForComponent = (params: PowerComponentEvalParams): PowerState => {
  const { registry, component, targetId, view, competingEnabled } = params;
  const hasProducer = component.some((n) => isDeviceProducerAvailable(n, view));
  const devices: PowerDeviceState[] = component.map((node) => {
    const { device } = node;
    let enabled = true;
    if (device.kind === 'consumer') {
      const switchable = hasSwitch(registry, node.furniture);
      enabled = node.id === targetId || !switchable || Boolean(competingEnabled?.has(node.furniture));
    }
    let fuelUnits = 0;
    if (device.kind === 'generator') {
      const initialUnits = exactUnits(node.fuelLitres, POWER_UNITS.amount);
      const refuelable = hasAdmittedGeneratorRefuel(view, device.tank?.liquid);
      fuelUnits =
        refuelable && device.tank
          ? Math.max(initialUnits, exactUnits(device.tank.capacityLitres, POWER_UNITS.amount))
          : initialUnits;
    }
    let storedMicrojoules = 0;
    if (device.kind === 'battery') {
      const cap = exactUnits(device.capacityWh, POWER_UNITS.amount);
      storedMicrojoules =
        hasProducer || canChargeMovableBattery(node, params) ? cap : Math.floor(node.storedShare * cap);
    }
    return {
      id: node.id,
      type: node.deviceId,
      enabled,
      fuelUnits,
      storedMicrojoules,
      powered: false,
      restartBlocked: false,
      running: false,
      starts: 0,
    };
  });
  const links: PowerLink[] = [];
  for (const node of component) {
    if (node.id !== targetId) {
      links.push({ from: targetId, to: node.id });
    }
  }
  return { atGameMilliseconds: 0, devices, links };
};

/** Below 2^43 W (`8_796_093_022_208` W), IEEE-754 double ULP <= 2^-10 < 1/1000 so every milliwatt round-trips. */
const SAFE_EXACT_RATE_UNITS = 8_796_093_022_208_000n;

const maxSafeRateCopies = (watts: number): bigint | 'unbounded' | 'overflow' => {
  if (watts <= 0) {
    return 'unbounded';
  }
  const base = safeRateUnits(watts);
  if (base === 'overflow') {
    return 'overflow';
  }
  let cap = MAX_SAFE_BIG / base;
  for (let tries = 0; tries < 16 && cap > 1n && safeScaleRateWatts(watts, cap) === 'overflow'; tries += 1) {
    cap -= 1n;
  }
  if (cap > 1n && safeScaleRateWatts(watts, cap) === 'overflow') {
    const safeCap = SAFE_EXACT_RATE_UNITS / base;
    cap = safeCap < cap ? safeCap : cap - 1n;
    while (cap > 1n && safeScaleRateWatts(watts, cap) === 'overflow') {
      cap -= 1n;
    }
  }
  return cap >= 1n ? cap : 'overflow';
};

const maxSafeProducerCopies = (device: PowerDeviceDef): bigint | 'unbounded' | 'overflow' => {
  if (device.kind === 'inexhaustible' || device.kind === 'generator') {
    return maxSafeRateCopies(device.outputWatts);
  }
  if (device.kind === 'solar') {
    let best: bigint | 'unbounded' = 'unbounded';
    for (const watts of [
      device.outputWatts.night,
      device.outputWatts.dawn,
      device.outputWatts.day,
      device.outputWatts.dusk,
    ]) {
      const cap = maxSafeRateCopies(watts);
      if (cap === 'overflow') {
        return 'overflow';
      }
      if (cap !== 'unbounded' && (best === 'unbounded' || cap < best)) {
        best = cap;
      }
    }
    return best;
  }
  return 'unbounded';
};

const componentDemandUnits = (params: PowerComponentEvalParams): bigint | 'overflow' => {
  const { registry, component, targetId, competingEnabled, errorRef } = params;
  let total = 0n;
  for (const node of component) {
    if (node.device.kind !== 'consumer') {
      continue;
    }
    const enabled =
      node.id === targetId || !hasSwitch(registry, node.furniture) || Boolean(competingEnabled?.has(node.furniture));
    if (!enabled) {
      continue;
    }
    const units = safeRateUnits(node.device.demandWatts);
    if (units === 'overflow') {
      recordPowerOverflow(errorRef, `power:${targetId}`);
      return 'overflow';
    }
    total += units;
  }
  return total;
};

const desiredProducerCopies = (node: PowerNode, needed: bigint): bigint => {
  if (needed <= 1n) {
    return 1n;
  }
  if (node.availableCopies === 'unbounded' || node.availableCopies >= needed) {
    return needed;
  }
  return node.availableCopies;
};

const scaleSingleProducerNode = (
  node: PowerNode,
  desired: bigint,
  errorRef: PowerInternalErrorRef | undefined,
): { readonly mult: bigint; readonly scaled: PowerDeviceDef; readonly overflowed: boolean } | 'aborted' => {
  const direct = safeScalePowerDeviceDef(node.device, desired);
  if (direct !== 'overflow') {
    return { mult: desired, scaled: direct, overflowed: false };
  }
  const cap = maxSafeProducerCopies(node.device);
  if (cap === 'overflow') {
    recordPowerOverflow(errorRef, `power:${node.id}`);
    return 'aborted';
  }
  const mult = cap === 'unbounded' || cap > desired ? 1n : cap;
  const clamped = mult > 1n ? safeScalePowerDeviceDef(node.device, mult) : node.device;
  return clamped === 'overflow'
    ? { mult: 1n, scaled: node.device, overflowed: true }
    : { mult, scaled: clamped, overflowed: true };
};

const scaleComponentForDemand = (
  params: PowerComponentEvalParams,
): {
  readonly component: readonly PowerNode[];
  readonly scaledDevices: Map<string, PowerDeviceDef> | undefined;
  readonly hadScaleOverflow: boolean;
  readonly aborted: boolean;
} => {
  const { registry, component, errorRef } = params;
  const compDemandUnits = componentDemandUnits(params);
  if (compDemandUnits === 'overflow') {
    return { component, scaledDevices: undefined, hadScaleOverflow: false, aborted: true };
  }
  let scaledDevices: Map<string, PowerDeviceDef> | undefined;
  let hadScaleOverflow = false;
  const scaledComponent: PowerNode[] = [];
  for (const node of component) {
    const needed = neededProducerCopies(node.device, compDemandUnits);
    if (needed === 'overflow') {
      recordPowerOverflow(errorRef, `power:${node.id}`);
      return { component, scaledDevices: undefined, hadScaleOverflow: false, aborted: true };
    }
    const desired = desiredProducerCopies(node, needed);
    if (desired <= 1n) {
      scaledComponent.push(node);
      continue;
    }
    const res = scaleSingleProducerNode(node, desired, errorRef);
    if (res === 'aborted') {
      return { component, scaledDevices: undefined, hadScaleOverflow: true, aborted: true };
    }
    hadScaleOverflow = hadScaleOverflow || res.overflowed;
    if (res.mult > 1n) {
      const scaledId = `${node.deviceId}#x${res.mult}`;
      scaledDevices ??= new Map(registry.powerDevices);
      scaledDevices.set(scaledId, res.scaled);
      scaledComponent.push({ ...node, deviceId: scaledId, device: res.scaled });
    } else {
      scaledComponent.push(node);
    }
  }
  return { component: scaledComponent, scaledDevices, hadScaleOverflow, aborted: false };
};

const testComponentWouldServe = (params: PowerComponentEvalParams): boolean => {
  const { registry, targetId, errorRef } = params;
  const scaled = scaleComponentForDemand(params);
  if (scaled.aborted) {
    return false;
  }
  const { component, scaledDevices, hadScaleOverflow } = scaled;
  const cycle = registry.dayCycle ?? DEFAULT_DAY_CYCLE;
  const tuning = claimed(registry.powerTuning, 'power') ?? DEFAULT_POWER_TUNING;
  const startSec = pickPeakSolarStart(cycle, component, targetId, errorRef);
  if (startSec === 'overflow') {
    return false;
  }
  let state: PowerState;
  try {
    state = buildPowerStateForComponent({ ...params, component });
  } catch {
    recordPowerOverflow(errorRef, `power:${targetId}`);
    return false;
  }
  const availableIds = new Set(component.filter((n) => n.available).map((n) => n.id));
  const evalRegistry = scaledDevices ? { ...registry, powerDevices: scaledDevices } : registry;
  try {
    const network = new PowerNetwork(
      {
        registry: evalRegistry,
        tuning,
        cycle,
        clock: { start: startSec, ratio: 1 },
        available: (id) => availableIds.has(id),
      },
      state,
    );
    network.rebalance();
    const served = network.wouldServe(targetId);
    if (!served && hadScaleOverflow) {
      recordPowerOverflow(errorRef, `power:${targetId}`);
    }
    return served;
  } catch {
    recordPowerOverflow(errorRef, `power:${targetId}`);
    return false;
  }
};

const isBrokenGridSwitch = (device: PowerDeviceDef, dev: { readonly unwired?: boolean | undefined }): boolean =>
  device.kind === 'switch' && device.cableOnly !== true && !dev.unwired;

const MAX_SAFE_BIG = BigInt(Number.MAX_SAFE_INTEGER);

const safeRateUnits = (watts: number): bigint | 'overflow' => {
  try {
    return BigInt(exactUnits(watts, POWER_UNITS.rate));
  } catch {
    return 'overflow';
  }
};

const unitProducerRateUnits = (device: PowerDeviceDef): bigint | 'overflow' => {
  if (device.kind === 'inexhaustible' || device.kind === 'generator') {
    return safeRateUnits(device.outputWatts);
  }
  if (device.kind === 'solar') {
    return safeRateUnits(
      Math.max(device.outputWatts.night, device.outputWatts.dawn, device.outputWatts.day, device.outputWatts.dusk),
    );
  }
  return 0n;
};

const safeScaleRateWatts = (watts: number, count: bigint): number | 'overflow' => {
  if (count <= 1n || watts === 0) {
    return watts;
  }
  const base = safeRateUnits(watts);
  if (base === 'overflow') {
    return 'overflow';
  }
  const scaledUnits = base * count;
  if (scaledUnits > MAX_SAFE_BIG) {
    return 'overflow';
  }
  const scaledWatts = Number(scaledUnits) / POWER_UNITS.rate;
  try {
    return BigInt(exactUnits(scaledWatts, POWER_UNITS.rate)) === scaledUnits ? scaledWatts : 'overflow';
  } catch {
    return 'overflow';
  }
};

const safeScalePowerDeviceDef = (def: PowerDeviceDef, count: bigint): PowerDeviceDef | 'overflow' => {
  if (count <= 1n) {
    return def;
  }
  if (def.kind === 'inexhaustible' || def.kind === 'generator') {
    const out = safeScaleRateWatts(def.outputWatts, count);
    return out === 'overflow' ? 'overflow' : { ...def, outputWatts: out };
  }
  if (def.kind === 'solar') {
    const night = safeScaleRateWatts(def.outputWatts.night, count);
    const dawn = safeScaleRateWatts(def.outputWatts.dawn, count);
    const day = safeScaleRateWatts(def.outputWatts.day, count);
    const dusk = safeScaleRateWatts(def.outputWatts.dusk, count);
    if (night === 'overflow' || dawn === 'overflow' || day === 'overflow' || dusk === 'overflow') {
      return 'overflow';
    }
    return { ...def, outputWatts: { night, dawn, day, dusk } };
  }
  return def;
};

const neededProducerCopies = (device: PowerDeviceDef, demandUnits: bigint): bigint | 'overflow' => {
  const unitUnits = unitProducerRateUnits(device);
  if (unitUnits === 'overflow') {
    return 'overflow';
  }
  if (unitUnits <= 0n || demandUnits <= 0n) {
    return 1n;
  }
  return (demandUnits + unitUnits - 1n) / unitUnits;
};

interface WorkingAuthoredMeta {
  readonly dev: WorldBounds['power']['authoredDevices'] extends Map<string, infer V> ? V : never;
  readonly def: FurnitureDef;
  readonly power: NonNullable<FurnitureDef['power']>;
  readonly baseDevice: PowerDeviceDef;
  readonly count: CountBound;
}

const collectWorkingAuthoredMeta = (
  registry: Registry,
  bounds: WorldBounds,
): {
  readonly working: WorkingAuthoredMeta[];
  readonly brokenSwitchGrids: Set<string>;
  readonly authoredCounts: Map<string, CountBound>;
} => {
  const working: WorkingAuthoredMeta[] = [];
  const brokenSwitchGrids = new Set<string>();
  const authoredCounts = new Map<string, CountBound>();
  for (const dev of bounds.power.authoredDevices.values()) {
    const count = authoredDeviceCount(dev);
    const def = isZeroCount(count) ? undefined : registry.furniture.get(dev.furniture);
    const power = def?.power;
    const baseDevice = power ? registry.powerDevices.get(power.device) : undefined;
    if (!(def && power && baseDevice)) {
      continue;
    }
    if ((dev.wear ?? 0) >= 1) {
      if (isBrokenGridSwitch(baseDevice, dev)) {
        brokenSwitchGrids.add(dev.grid);
      }
      continue;
    }
    working.push({ dev, def, power, baseDevice, count });
    authoredCounts.set(dev.furniture, addCount(authoredCounts.get(dev.furniture) ?? 0, count));
  }
  return { working, brokenSwitchGrids, authoredCounts };
};

const collectBuiltPowerFurnitureIds = (
  registry: Registry,
  view: ClosureReadView,
  authoredFurnitureSet: ReadonlySet<string>,
): string[] => {
  const built = new Set<string>();
  for (const op of view.admittedOps.values()) {
    for (const mint of op.mints) {
      if (mint.stock.dim === 'placed' && mint.amount.num > 0n && registry.furniture.get(mint.stock.type)?.power) {
        built.add(mint.stock.type);
      }
    }
  }
  for (const furn of view.placedTypes) {
    if (!authoredFurnitureSet.has(furn) && registry.furniture.get(furn)?.power) {
      built.add(furn);
    }
  }
  return [...built].sort(compareCodeUnits);
};

const maxSimultaneousConsumerDemandUnits = (params: {
  readonly registry: Registry;
  readonly workingAuthored: readonly {
    readonly dev: { readonly furniture: string };
    readonly baseDevice: PowerDeviceDef;
  }[];
  readonly builtIds: readonly string[];
  readonly competingEnabled: ReadonlySet<string> | undefined;
  readonly errorRef: PowerInternalErrorRef | undefined;
}): bigint => {
  const { registry, workingAuthored, builtIds, competingEnabled, errorRef } = params;
  let alwaysOn = 0n;
  let maxSwitchable = 0n;
  const account = (furn: string, device: PowerDeviceDef): boolean => {
    if (device.kind !== 'consumer') {
      return true;
    }
    const units = safeRateUnits(device.demandWatts);
    if (units === 'overflow') {
      recordPowerOverflow(errorRef, `power:demand:${furn}`);
      return false;
    }
    if (!hasSwitch(registry, furn) || competingEnabled?.has(furn)) {
      alwaysOn += units;
    } else if (units > maxSwitchable) {
      maxSwitchable = units;
    }
    return true;
  };
  for (const { dev, baseDevice } of workingAuthored) {
    if (!account(dev.furniture, baseDevice)) {
      return 0n;
    }
  }
  for (const furn of builtIds) {
    const device = registry.powerDevices.get(registry.furniture.get(furn)?.power?.device ?? '');
    if (device && !account(furn, device)) {
      return 0n;
    }
  }
  return alwaysOn + maxSwitchable;
};

interface PowerNodeBuildContext {
  readonly registry: Registry;
  readonly view: ClosureReadView;
  readonly housingAvail: (furn: string) => boolean;
  readonly errorRef: PowerInternalErrorRef | undefined;
}

const canHavePlacedCountBig = (ctx: PowerNodeBuildContext, furn: string, total: bigint): boolean => {
  const res = ctx.view.queryGoal({
    directDemands: [{ stock: placedStock(furn), amount: { num: total, den: 1n } }],
    groups: [],
    requiredLevels: {},
  });
  if (res.kind === 'internal') {
    if (ctx.errorRef && !ctx.errorRef.error) {
      ctx.errorRef.error = { goalId: `power:built:${furn}`, reason: res.reason };
    }
    return false;
  }
  return res.kind === 'feasible';
};

const maxExtraBuiltCopiesBig = (
  ctx: PowerNodeBuildContext,
  furn: string,
  authoredCount: bigint,
  neededCap: bigint,
): bigint => {
  const minExtra = authoredCount === 0n ? 1n : 0n;
  if (neededCap <= 1n) {
    return authoredCount === 0n || canHavePlacedCountBig(ctx, furn, authoredCount + 1n) ? 1n : 0n;
  }
  if (canHavePlacedCountBig(ctx, furn, authoredCount + neededCap)) {
    return neededCap;
  }
  if (ctx.errorRef?.error) {
    return 0n;
  }
  let lo = minExtra;
  let hi = neededCap - 1n;
  while (lo < hi) {
    const mid = (lo + hi + 1n) / 2n;
    if (canHavePlacedCountBig(ctx, furn, authoredCount + mid)) {
      lo = mid;
    } else if (ctx.errorRef?.error) {
      return 0n;
    } else {
      hi = mid - 1n;
    }
  }
  return lo;
};

const countToAvailableCopies = (count: Exclude<CountBound, 'overflow'>): bigint | 'unbounded' => {
  if (count === 'unbounded') {
    return 'unbounded';
  }
  return typeof count === 'bigint' ? count : BigInt(count);
};

const appendAuthoredPowerNodes = (
  ctx: PowerNodeBuildContext,
  working: readonly WorkingAuthoredMeta[],
  nodes: PowerNode[],
): boolean => {
  for (const { dev, def, power, baseDevice, count } of working) {
    if (count === 'overflow') {
      recordPowerOverflow(ctx.errorRef, `power:${dev.id}`);
      return false;
    }
    const isCableOnly = baseDevice.kind === 'switch' && baseDevice.cableOnly === true;
    const isHousing = Boolean(power.requires?.length);
    const available = isHousing ? ctx.housingAvail(dev.furniture) : true;
    if (ctx.errorRef?.error) {
      return false;
    }
    nodes.push({
      id: dev.id,
      furniture: dev.furniture,
      deviceId: power.device,
      device: baseDevice,
      availableCopies: countToAvailableCopies(count),
      grid: dev.unwired || isCableOnly ? undefined : dev.grid,
      isAuthored: true,
      isHousing,
      canMove: !(dev.fixed || isHousing) && liftableFurniture(def),
      hasSocket: (power.sockets?.length ?? 0) > 0,
      available,
      storedShare: dev.stored ?? 0,
      fuelLitres: power.fuelLitres,
    });
  }
  return true;
};

const builtPowerNodeForFurniture = (
  ctx: PowerNodeBuildContext,
  furn: string,
  authored: CountBound,
  demandUnits: bigint,
): PowerNode | 'skip' | 'abort' => {
  const power = ctx.registry.furniture.get(furn)!.power!;
  const baseDevice = ctx.registry.powerDevices.get(power.device);
  if (!baseDevice || authored === 'unbounded') {
    return 'skip';
  }
  const neededCap = authored === 'overflow' ? 'overflow' : neededProducerCopies(baseDevice, demandUnits);
  if (neededCap === 'overflow') {
    recordPowerOverflow(ctx.errorRef, `power:built:${furn}`);
    return 'abort';
  }
  const authoredBig = typeof authored === 'bigint' ? authored : BigInt(authored);
  const extra = maxExtraBuiltCopiesBig(ctx, furn, authoredBig, neededCap);
  if (ctx.errorRef?.error) {
    return 'abort';
  }
  if (extra <= 0n) {
    return 'skip';
  }
  const isHousing = Boolean(power.requires?.length);
  const available = isHousing ? ctx.housingAvail(furn) : true;
  if (ctx.errorRef?.error) {
    return 'abort';
  }
  return {
    id: `built:${furn}`,
    furniture: furn,
    deviceId: power.device,
    device: baseDevice,
    availableCopies: extra,
    grid: undefined,
    isAuthored: false,
    isHousing,
    canMove: true,
    hasSocket: (power.sockets?.length ?? 0) > 0,
    available,
    storedShare: 0,
    fuelLitres: power.fuelLitres,
  };
};

const appendBuiltPowerNodes = (
  ctx: PowerNodeBuildContext,
  info: {
    readonly builtIds: readonly string[];
    readonly authoredCounts: ReadonlyMap<string, CountBound>;
    readonly demandUnits: bigint;
  },
  nodes: PowerNode[],
): boolean => {
  for (const furn of info.builtIds) {
    const res = builtPowerNodeForFurniture(ctx, furn, info.authoredCounts.get(furn) ?? 0, info.demandUnits);
    if (res === 'abort') {
      return false;
    }
    if (res !== 'skip') {
      nodes.push(res);
    }
  }
  return true;
};

const hasProtectedStandingHousing = (
  bounds: WorldBounds,
  furnitureId: string,
  destructibleMode: 'all' | 'nonEssentialRemovable' | undefined,
): boolean => {
  if (destructibleMode !== 'nonEssentialRemovable') {
    return false;
  }
  const entry = bounds.placed.get(furnitureId);
  if (!entry || isZeroCount(entry.count)) {
    return false;
  }
  const destructible = minCount(entry.removableCount, entry.nonEssentialCount);
  return !isZeroCount(subCount(entry.count, destructible));
};

const collectPowerNodes = (params: {
  readonly registry: Registry;
  readonly bounds: WorldBounds;
  readonly view: ClosureReadView;
  readonly housingAvailCache: Map<string, boolean>;
  readonly destructibleMode?: 'all' | 'nonEssentialRemovable' | undefined;
  readonly competingEnabled?: ReadonlySet<string> | undefined;
  readonly errorRef?: PowerInternalErrorRef | undefined;
}): { readonly nodes: PowerNode[]; readonly brokenSwitchGrids: Set<string> } => {
  const { registry, bounds, view, housingAvailCache, destructibleMode, competingEnabled, errorRef } = params;
  const housingAvail = (furn: string): boolean => {
    let val = housingAvailCache.get(furn);
    if (val === undefined) {
      val = isHousingAvailable({
        registry,
        furnitureId: furn,
        view,
        errorRef,
        protectedStanding: hasProtectedStandingHousing(bounds, furn, destructibleMode),
      });
      housingAvailCache.set(furn, val);
    }
    return val;
  };
  const { working, brokenSwitchGrids, authoredCounts } = collectWorkingAuthoredMeta(registry, bounds);
  const authoredFurnitureSet = new Set(working.map((w) => w.dev.furniture));
  const builtIds = collectBuiltPowerFurnitureIds(registry, view, authoredFurnitureSet);
  const demandUnits = maxSimultaneousConsumerDemandUnits({
    registry,
    workingAuthored: working,
    builtIds,
    competingEnabled,
    errorRef,
  });
  const ctx: PowerNodeBuildContext = { registry, view, housingAvail, errorRef };
  const nodes: PowerNode[] = [];
  if (
    errorRef?.error ||
    !appendAuthoredPowerNodes(ctx, working, nodes) ||
    !appendBuiltPowerNodes(ctx, { builtIds, authoredCounts, demandUnits }, nodes)
  ) {
    return { nodes: [], brokenSwitchGrids };
  }
  return { nodes, brokenSwitchGrids };
};

const gridSegmentKey = (node: PowerNode, brokenSwitchGrids: ReadonlySet<string>): string | undefined => {
  if (node.grid === undefined) {
    return undefined;
  }
  if (!brokenSwitchGrids.has(node.grid)) {
    return node.grid;
  }
  return node.device.kind === 'consumer' ? `${node.grid}:consumers` : `${node.grid}:sources`;
};

const stepPowerComponent = (params: {
  readonly nodes: readonly PowerNode[];
  readonly component: Map<string, PowerNode>;
  readonly activeGrids: Set<string>;
  readonly targetGrid: string | undefined;
  readonly brokenSwitchGrids: ReadonlySet<string>;
  readonly hasCable: boolean;
}): boolean => {
  const { nodes, component, activeGrids, targetGrid, brokenSwitchGrids, hasCable } = params;
  const compHasSocket = [...component.values()].some((n) => n.hasSocket);
  const targetGridIntact = targetGrid !== undefined && !brokenSwitchGrids.has(targetGrid);
  let changed = false;
  for (const node of nodes) {
    if (component.has(node.id)) {
      continue;
    }
    const seg = gridSegmentKey(node, brokenSwitchGrids);
    const joinsByGrid =
      (seg !== undefined && activeGrids.has(seg)) || (targetGridIntact && (node.canMove || !node.isAuthored));
    const joinsByCable = hasCable && compHasSocket && node.hasSocket;
    if (joinsByGrid || joinsByCable) {
      component.set(node.id, node);
      if (seg !== undefined) {
        activeGrids.add(seg);
      }
      changed = true;
    }
  }
  return changed;
};

const connectedComponentForTarget = (params: {
  readonly target: PowerNode;
  readonly targetGrid: string | undefined;
  readonly nodes: readonly PowerNode[];
  readonly brokenSwitchGrids: ReadonlySet<string>;
  readonly hasCable: boolean;
}): PowerNode[] => {
  const { target, targetGrid, nodes, brokenSwitchGrids, hasCable } = params;
  const activeGrids = new Set<string>(targetGrid === undefined ? [] : [targetGrid]);
  const component = new Map<string, PowerNode>([[target.id, target]]);
  while (stepPowerComponent({ nodes, component, activeGrids, targetGrid, brokenSwitchGrids, hasCable })) {
    // Fixed-point expansion over grid segments and cable sockets.
  }
  return [...component.values()];
};

const canServeTarget = (params: {
  readonly registry: Registry;
  readonly bounds: WorldBounds;
  readonly nodes: readonly PowerNode[];
  readonly brokenSwitchGrids: ReadonlySet<string>;
  readonly targetFurniture: string;
  readonly view: ClosureReadView;
  readonly hasCable: boolean;
  readonly competingEnabled?: ReadonlySet<string> | undefined;
  readonly errorRef?: PowerInternalErrorRef | undefined;
}): boolean => {
  const { registry, bounds, nodes, brokenSwitchGrids, targetFurniture, view, hasCable, competingEnabled, errorRef } =
    params;
  const targets = nodes.filter((n) => n.furniture === targetFurniture && n.device.kind === 'consumer' && n.available);
  for (const target of targets) {
    const candidateGrids: (string | undefined)[] = [];
    if (target.canMove || !target.isAuthored) {
      for (const g of bounds.power.wiredGrids) {
        candidateGrids.push(g);
      }
      candidateGrids.push(undefined);
    } else {
      candidateGrids.push(gridSegmentKey(target, brokenSwitchGrids));
    }
    for (const targetGrid of candidateGrids) {
      const component = connectedComponentForTarget({ target, targetGrid, nodes, brokenSwitchGrids, hasCable });
      if (
        testComponentWouldServe({
          registry,
          bounds,
          allNodes: nodes,
          component,
          targetId: target.id,
          view,
          hasCable,
          competingEnabled,
          errorRef,
        })
      ) {
        return true;
      }
      if (errorRef?.error) {
        return false;
      }
    }
  }
  return false;
};

const bestWorkFactorBonus = (registry: Registry, recipe: RecipeDef, view: ClosureReadView): number => {
  if (!recipe.workstation) {
    return 0;
  }
  let best = 0;
  for (const furnId of view.placedTypes) {
    const def = registry.furniture.get(furnId);
    if (def?.workstation?.id !== recipe.workstation) {
      continue;
    }
    if (isMachine(def) && !view.operationalMachines.has(furnId)) {
      continue;
    }
    best = Math.max(best, def.workstation.workFactorBonus ?? 0);
  }
  return best;
};

const findQualityToolProviders = (
  registry: Registry,
  quality: string,
  level: number,
  view: ClosureReadView,
): { readonly providers: string[]; readonly hasSlotless: boolean } => {
  const providers: string[] = [];
  let hasSlotless = false;
  for (const itemId of view.usableItems) {
    const def = registry.items.get(itemId);
    if ((def?.tool?.qualities[quality] ?? 0) >= level) {
      providers.push(itemId);
      if (!def?.consumableSlot) {
        hasSlotless = true;
      }
    }
  }
  return { providers, hasSlotless };
};

const cellCoversCraftAmount = (
  registry: Registry,
  toolId: string,
  cellId: string,
  spec: { readonly amount: number; readonly view: ClosureReadView },
): boolean => {
  const { amount, view } = spec;
  const charge = view.itemCharge.get(cellId) ?? 0;
  const isRechargeable = registry.items.get(cellId)?.consumable?.rechargeable !== undefined;
  const cellStub = (
    isRechargeable
      ? { uid: 1, type: cellId, count: 1, condition: 1, batteryMicrojoules: charge }
      : { uid: 1, type: cellId, count: 1, condition: 1, charges: charge }
  ) as Item;
  const loaded = { uid: 0, type: toolId, count: 1, condition: 1, slots: { [CONSUMABLE_SLOT]: cellStub } } as Item;
  if (consumableCovers(registry, loaded, amount)) {
    return true;
  }
  const rawCharge = isRechargeable ? view.itemRawCharge?.get(cellId) : undefined;
  if (rawCharge === undefined) {
    return false;
  }
  const rawStub = { uid: 1, type: cellId, count: 1, condition: 1, charges: rawCharge } as Item;
  return consumableCovers(
    registry,
    {
      uid: 0,
      type: toolId,
      count: 1,
      condition: 1,
      slots: { [CONSUMABLE_SLOT]: rawStub },
    } as Item,
    amount,
  );
};

const toolCoversCraftDrain = (
  registry: Registry,
  toolId: string,
  span: ReturnType<typeof gameSeconds>,
  view: ClosureReadView,
): boolean => {
  const stub = { uid: 0, type: toolId, count: 1, condition: 1 } as Item;
  const amount = drainOver(registry, stub, span);
  if (consumableCovers(registry, stub, amount)) {
    return true;
  }
  for (const cellId of view.presentItems) {
    if (consumableFits(registry, toolId, cellId) && cellCoversCraftAmount(registry, toolId, cellId, { amount, view })) {
      return true;
    }
  }
  return false;
};

const recipeCraftSpan = (
  registry: Registry,
  recipe: RecipeDef,
  view: ClosureReadView,
): ReturnType<typeof gameSeconds> => {
  const fakeChar: CraftCharacter = {
    skills: Object.fromEntries(view.achievableSkillLevels),
    knownRecipes: new Set([recipe.id]),
  };
  const duration = craftWorkDuration(registry, recipe, fakeChar, bestWorkFactorBonus(registry, recipe, view));
  return gameSeconds(duration);
};

const evaluateToolCoversRecipe = (
  registry: Registry,
  recipe: RecipeDef,
  toolId: string,
  view: ClosureReadView,
): boolean => {
  if (recipe.activation === 'sharpen' || !registry.items.get(toolId)?.consumableSlot) {
    return true;
  }
  return toolCoversCraftDrain(registry, toolId, recipeCraftSpan(registry, recipe, view), view);
};

const evaluateToolFuelCovered = (registry: Registry, recipe: RecipeDef, view: ClosureReadView): boolean => {
  if (recipe.activation === 'sharpen') {
    return true;
  }
  const span = recipeCraftSpan(registry, recipe, view);

  for (const [quality, level] of Object.entries(recipe.qualities).sort(([a], [b]) => compareCodeUnits(a, b))) {
    if (view.stationQualityLevel(quality) >= level) {
      continue;
    }
    const { providers, hasSlotless } = findQualityToolProviders(registry, quality, level, view);
    if (providers.length === 0 || hasSlotless) {
      continue;
    }
    if (!providers.some((toolId) => toolCoversCraftDrain(registry, toolId, span, view))) {
      return false;
    }
  }
  return true;
};

export interface CompetingLoadNote {
  readonly target: string;
  readonly competing: readonly string[];
  readonly message: string;
}

export interface PowerHookInput {
  readonly registry: Registry;
  readonly bounds: WorldBounds;
  readonly vehicles: readonly VehicleRuntimeDescriptor[];
  readonly destructibleMode?: 'all' | 'nonEssentialRemovable' | undefined;
}

const collectCandidateConsumers = (registry: Registry, nodes: readonly PowerNode[]): Set<string> => {
  const candidates = new Set<string>();
  for (const node of nodes) {
    if (node.device.kind !== 'consumer') {
      continue;
    }
    const def = registry.furniture.get(node.furniture);
    if (def && (isMachine(def) || def.charger)) {
      candidates.add(node.furniture);
    }
  }
  return candidates;
};

const recordServedConsumerEffects = (params: {
  readonly registry: Registry;
  readonly furnId: string;
  readonly view: ClosureReadView;
  readonly operationalMachines: Set<string>;
  readonly cellCharge: Map<string, number>;
}): void => {
  const { registry, furnId, view, operationalMachines, cellCharge } = params;
  const def = registry.furniture.get(furnId)!;
  if (isMachine(def)) {
    operationalMachines.add(furnId);
  }
  if (!def.charger) {
    return;
  }
  for (const cellId of chargerCells(def)) {
    const cap = batteryCapacityMicrojoules(registry, cellId);
    if (view.presentItems.has(cellId) && cap !== undefined && cap > 0) {
      cellCharge.set(cellId, Math.max(cellCharge.get(cellId) ?? 0, cap));
    }
  }
};

const collectRunnableVehicles = (
  registry: Registry,
  vehicles: readonly VehicleRuntimeDescriptor[],
  view: ClosureReadView,
  cellCharge: Map<string, number>,
): { readonly runnableVehicles: Set<string>; readonly runnableVehicleFuels: Set<string> } => {
  const runnableVehicles = new Set<string>();
  const runnableVehicleFuels = new Set<string>();
  for (const vehicle of vehicles) {
    const fuels = evaluateVehicleRunnableFuels(registry, vehicle, view, cellCharge);
    if (fuels.length > 0) {
      runnableVehicles.add(vehicle.specKey);
      for (const fuel of fuels) {
        runnableVehicleFuels.add(`${vehicle.specKey}:${fuel}`);
      }
    }
  }
  return { runnableVehicles, runnableVehicleFuels };
};

export const createPowerHook = (input: PowerHookInput): ClosurePowerHook => {
  const { registry, bounds, vehicles, destructibleMode } = input;
  return {
    evaluate(view) {
      const operationalMachines = new Set<string>();
      const cellCharge = new Map<string, number>();
      const errorRef: PowerInternalErrorRef = {};
      const { runnableVehicles, runnableVehicleFuels } = collectRunnableVehicles(registry, vehicles, view, cellCharge);
      const hasCable = [...view.presentItems].some((id) => registry.items.get(id)?.cable !== undefined);
      const { nodes, brokenSwitchGrids } = collectPowerNodes({
        registry,
        bounds,
        view,
        housingAvailCache: new Map(),
        destructibleMode,
        errorRef,
      });
      if (!errorRef.error) {
        for (const furnId of collectCandidateConsumers(registry, nodes)) {
          if (
            canServeTarget({
              registry,
              bounds,
              nodes,
              brokenSwitchGrids,
              targetFurniture: furnId,
              view,
              hasCable,
              errorRef,
            })
          ) {
            recordServedConsumerEffects({ registry, furnId, view, operationalMachines, cellCharge });
          }
          if (errorRef.error) {
            break;
          }
        }
      }
      return {
        operationalMachines,
        runnableVehicles,
        runnableVehicleFuels,
        cellCharge,
        ...(errorRef.error ? { internalError: errorRef.error } : {}),
      };
    },
    toolFuelCovered(recipe, view) {
      return evaluateToolFuelCovered(registry, recipe, view);
    },
    toolCoversRecipe(recipe, toolId, view) {
      return evaluateToolCoversRecipe(registry, recipe, toolId, view);
    },
  };
};

/** Evaluates an explicitly requested competing-load configuration as configuration notes only (never a start red). */
export const evaluateCompetingLoadNotes = (params: {
  readonly registry: Registry;
  readonly bounds: WorldBounds;
  readonly view: ClosureReadView;
  readonly targets: readonly string[];
  readonly competingLoads: readonly string[];
}): CompetingLoadNote[] => {
  const { registry, bounds, view, targets, competingLoads } = params;
  if (competingLoads.length === 0) {
    return [];
  }
  const hasCable = [...view.presentItems].some((id) => registry.items.get(id)?.cable !== undefined);
  const competingSet = new Set(competingLoads);
  const { nodes, brokenSwitchGrids } = collectPowerNodes({
    registry,
    bounds,
    view,
    housingAvailCache: new Map(),
    competingEnabled: competingSet,
  });
  const notes: CompetingLoadNote[] = [];
  for (const target of targets) {
    const aloneOk = canServeTarget({
      registry,
      bounds,
      nodes,
      brokenSwitchGrids,
      targetFurniture: target,
      view,
      hasCable,
    });
    if (!aloneOk) {
      continue;
    }
    const jointOk = canServeTarget({
      registry,
      bounds,
      nodes,
      brokenSwitchGrids,
      targetFurniture: target,
      view,
      hasCable,
      competingEnabled: competingSet,
    });
    if (!jointOk) {
      notes.push({
        target,
        competing: competingLoads,
        message: `configuration note: "${target}" loses power while ${competingLoads.join(', ')} remain switched on`,
      });
    }
  }
  return notes;
};
