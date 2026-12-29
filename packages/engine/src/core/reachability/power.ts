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
import type { Item } from '../items.ts';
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
  type OperationMint,
  placedStock,
  stockKey,
  type Threshold,
  ZERO_INCLUSIVE,
  ZERO_STRICT,
} from './contract.ts';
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

const extractHousingSlotOps = (params: {
  readonly registry: Registry;
  readonly def: FurnitureDef;
  readonly blueprint: PartBlueprintDef;
  readonly slot: PartBlueprintDef['slots'][number];
  readonly placedCount: CountBound;
  readonly among: readonly string[];
  readonly withoutSources?: ReadonlySet<string> | undefined;
  readonly operations: Operation[];
  readonly housingPartStocks: Map<
    string,
    { readonly stock: ReturnType<typeof housingPartStock>; readonly count: CountBound }
  >;
}): void => {
  const { registry, def, blueprint, slot, placedCount, among, withoutSources, operations, housingPartStocks } = params;
  const partStock = housingPartStock(def.id, slot.id);
  housingPartStocks.set(`housingPart:${def.id}:${slot.id}`, { stock: partStock, count: placedCount });
  const candidates: { readonly tag: string; readonly item: string; readonly cond: readonly [number, number] }[] = [];
  const alwaysFails = among.length === 1 && among[0] === slot.id;
  if (slot.initial && !alwaysFails) {
    candidates.push({ tag: 'initial', item: slot.initial.item, cond: slot.initial.condition });
  }
  if (slot.failed && among.includes(slot.id)) {
    candidates.push({ tag: 'failed', item: slot.failed.item, cond: slot.failed.condition });
  }
  const resolvedSkills = recipeSkillRequirements(registry, { skills: slot.service.skills });
  const requiredSkills: Record<string, number> = {};
  for (const { skill, level } of resolvedSkills) {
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
    if (isAblated(withoutSources, 'item', cand.item)) {
      continue;
    }
    const itemDef = registry.items.get(cand.item);
    const repairEffects = itemRepairOpportunityEffects(registry, cand.item, cand.cond[0]);
    const init = itemDef?.vessel?.initialContents;
    const liquidMints: OperationMint[] =
      init?.kind === 'filled' && init.volumeMicrolitres > 0
        ? [{ stock: liquidStock(init.liquid), amount: { num: BigInt(Math.round(init.volumeMicrolitres)), den: 1n } }]
        : [];
    operations.push({
      id: `housingPartRemove:${def.id}:${slot.id}:${cand.tag}:${cand.item}`,
      kind: 'partRemove',
      origin: { section: 'partBlueprints', id: blueprint.id, path: `partBlueprints:${blueprint.id}` },
      source: `furniture:${def.id}`,
      requires,
      consumes: [{ alternatives: [{ stock: partStock, amount: ONE_RAT }] }],
      mints: [
        {
          stock: itemStock(cand.item, ZERO_INCLUSIVE),
          amount: ONE_RAT,
          maxCondition: seededMaxCondition(cand.cond),
          mayBeEmpty: init?.kind !== 'filled',
        },
        ...liquidMints,
        ...repairEffects.mints,
      ],
      transitions: [],
      empties: [],
      awards: [],
      requiredSkills,
      outputItems: [cand.item],
      ...(repairEffects.unlocksUnbounded.length > 0
        ? { unlocksUnboundedRepairOpps: repairEffects.unlocksUnbounded }
        : {}),
    });
  }
};

/**
 * Emits `partRemove` operations for housing slots (`housingPartJob.ts`) backed by finite `housingPartStock`
 * so parts can be harvested from an independent housing while preventing a housing's own required slots from
 * serving as its own spares.
 */
export const extractHousingPartOps = (
  registry: Registry,
  bounds: WorldBounds,
  withoutSources?: ReadonlySet<string>,
  destructibleMode: 'all' | 'nonEssentialRemovable' = 'all',
): HousingExtractionOutput => {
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

interface SlotRouteChoice {
  readonly directDemands: readonly BalanceDemand[];
  readonly groups: readonly { readonly alternatives: readonly BalanceDemand[] }[];
  readonly requiredLevels: Readonly<Record<string, number>>;
}

interface HousingRestoreAcc {
  readonly requiredLevels: Record<string, number>;
  readonly unmetRoutes: SlotRouteChoice[][];
}

const MAX_HOUSING_ROUTE_COMBOS = 256;

const slotDemandKey = (d: BalanceDemand): string =>
  `${stockKey(d.stock)}:${d.amount.num}/${d.amount.den}:${d.requireEmpty ? '1' : '0'}`;

const slotRouteKey = (choice: SlotRouteChoice): string => {
  const direct = choice.directDemands.map(slotDemandKey).join(',');
  const groups = choice.groups.map((g) => g.alternatives.map(slotDemandKey).join(',')).join(';');
  const skills = Object.entries(choice.requiredLevels)
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
  return `${direct}|${groups}|${skills}`;
};

const collectSlotRestoreRoutes = (params: {
  readonly slot: PartBlueprintDef['slots'][number];
  readonly req: HousingReqDef;
  readonly seeded: PartBlueprintDef['slots'][number]['initial'];
  readonly view: ClosureReadView;
}): SlotRouteChoice[] => {
  const { slot, req, seeded, view } = params;
  const minThreshold: Threshold = req.minimum === undefined ? ZERO_STRICT : { value: req.minimum, strict: false };
  const routes: SlotRouteChoice[] = [];
  const seen = new Set<string>();
  const pushUnique = (choice: SlotRouteChoice): void => {
    const key = slotRouteKey(choice);
    if (!seen.has(key)) {
      seen.add(key);
      routes.push(choice);
    }
  };
  const externalSpares = slot.accepts.filter((part) => req.parts.includes(part) && view.mayReach(part, minThreshold));
  if (externalSpares.length > 0) {
    pushUnique({
      directDemands: [],
      groups: [
        { alternatives: externalSpares.map((part) => ({ stock: itemStock(part, minThreshold), amount: ONE_RAT })) },
      ],
      requiredLevels: {},
    });
  }
  if (seeded && req.parts.includes(seeded.item) && slot.accepts.includes(seeded.item)) {
    for (const repairOp of repairOpsMeeting(view, seeded.item, minThreshold)) {
      const choice: SlotRouteChoice = {
        directDemands: [...(repairOp.retainedDemands ?? [])],
        groups: repairOp.consumes.map((g) => ({
          alternatives: g.alternatives.map((a) => ({ stock: a.stock, amount: a.amount, requireEmpty: a.requireEmpty })),
        })),
        requiredLevels: repairOp.requiredSkills ?? {},
      };
      if (
        choice.directDemands.length === 0 &&
        choice.groups.length === 0 &&
        Object.keys(choice.requiredLevels).length === 0
      ) {
        return [choice];
      }
      pushUnique(choice);
    }
  }
  return routes;
};

const evaluateHousingSlotReq = (params: {
  readonly registry: Registry;
  readonly blueprint: PartBlueprintDef;
  readonly req: HousingReqDef;
  readonly failedSlotId: string | undefined;
  readonly view: ClosureReadView;
  readonly acc: HousingRestoreAcc;
}): boolean => {
  const { registry, blueprint, req, failedSlotId, view, acc } = params;
  const slot = blueprint.slots.find((s) => s.id === req.slot);
  if (!slot) {
    return false;
  }
  const seeded = failedSlotId === slot.id ? slot.failed : slot.initial;
  const baseline = seeded ? { type: seeded.item, condition: seededMaxCondition(seeded.condition) } : undefined;
  if (partFailure(req, baseline) === undefined) {
    return true;
  }
  if (!(qualitiesMet(view, slot.service.qualities) && skillsMet(registry, view, slot.service.skills))) {
    return false;
  }
  for (const { skill, level } of recipeSkillRequirements(registry, { skills: slot.service.skills })) {
    acc.requiredLevels[skill] = Math.max(acc.requiredLevels[skill] ?? 0, level);
  }
  const routes = collectSlotRestoreRoutes({ slot, req, seeded, view });
  if (routes.length === 0) {
    return false;
  }
  acc.unmetRoutes.push(routes);
  return true;
};

type HousingRestoreOutcome = 'restorable' | 'infeasible' | 'exhausted' | 'aborted';

const queryHousingChoice = (params: {
  readonly view: ClosureReadView;
  readonly furnitureId: string;
  readonly reservedDemands: readonly BalanceDemand[];
  readonly baseLevels: Readonly<Record<string, number>>;
  readonly chosen: readonly SlotRouteChoice[];
  readonly errorRef?: PowerInternalErrorRef | undefined;
}): 'feasible' | 'infeasible' | 'aborted' => {
  const { view, furnitureId, reservedDemands, baseLevels, chosen, errorRef } = params;
  const directDemands: BalanceDemand[] = [...reservedDemands];
  const groups: { readonly alternatives: readonly BalanceDemand[] }[] = [];
  const requiredLevels: Record<string, number> = { ...baseLevels };
  for (const c of chosen) {
    directDemands.push(...c.directDemands);
    groups.push(...c.groups);
    for (const [skill, level] of Object.entries(c.requiredLevels)) {
      requiredLevels[skill] = Math.max(requiredLevels[skill] ?? 0, level);
    }
  }
  const res = view.queryGoal({ directDemands, groups, requiredLevels });
  if (res.kind === 'internal') {
    if (errorRef && !errorRef.error) {
      errorRef.error = { goalId: `housing:${furnitureId}`, reason: res.reason };
    }
    return 'aborted';
  }
  return res.kind === 'feasible' ? 'feasible' : 'infeasible';
};

const testHousingRouteCombo = (params: {
  readonly view: ClosureReadView;
  readonly furnitureId: string;
  readonly reservedDemands: readonly BalanceDemand[];
  readonly baseLevels: Readonly<Record<string, number>>;
  readonly unmetRoutes: readonly (readonly SlotRouteChoice[])[];
  readonly slotIndex: number;
  readonly chosen: SlotRouteChoice[];
  readonly budget: { count: number; exhausted: boolean };
  readonly errorRef?: PowerInternalErrorRef | undefined;
}): 'restorable' | 'infeasible' | 'aborted' => {
  const { view, furnitureId, reservedDemands, baseLevels, unmetRoutes, slotIndex, chosen, budget, errorRef } = params;
  if (slotIndex === unmetRoutes.length) {
    budget.count += 1;
    const res = queryHousingChoice({ view, furnitureId, reservedDemands, baseLevels, chosen, errorRef });
    return res === 'feasible' ? 'restorable' : res;
  }
  for (const route of unmetRoutes[slotIndex]!) {
    if (budget.count >= MAX_HOUSING_ROUTE_COMBOS) {
      budget.exhausted = true;
      return 'infeasible';
    }
    chosen.push(route);
    const res = testHousingRouteCombo({
      view,
      furnitureId,
      reservedDemands,
      baseLevels,
      unmetRoutes,
      slotIndex: slotIndex + 1,
      chosen,
      budget,
      errorRef,
    });
    chosen.pop();
    if (res !== 'infeasible') {
      return res;
    }
  }
  return 'infeasible';
};

const prefilterSlotRoutes = (params: {
  readonly view: ClosureReadView;
  readonly furnitureId: string;
  readonly reservedDemands: readonly BalanceDemand[];
  readonly baseLevels: Readonly<Record<string, number>>;
  readonly unmetRoutes: readonly (readonly SlotRouteChoice[])[];
  readonly errorRef?: PowerInternalErrorRef | undefined;
}): readonly SlotRouteChoice[][] | 'infeasible' | 'aborted' => {
  const { view, furnitureId, reservedDemands, baseLevels, unmetRoutes, errorRef } = params;
  const filtered: SlotRouteChoice[][] = [];
  for (const routes of unmetRoutes) {
    const viable: SlotRouteChoice[] = [];
    for (const route of routes) {
      const res = queryHousingChoice({ view, furnitureId, reservedDemands, baseLevels, chosen: [route], errorRef });
      if (res === 'aborted') {
        return 'aborted';
      }
      if (res === 'feasible') {
        viable.push(route);
      }
    }
    if (viable.length === 0) {
      return 'infeasible';
    }
    filtered.push(viable);
  }
  return filtered;
};

const testSingleSlotRoutes = (params: {
  readonly view: ClosureReadView;
  readonly furnitureId: string;
  readonly reservedDemands: readonly BalanceDemand[];
  readonly baseLevels: Readonly<Record<string, number>>;
  readonly routes: readonly SlotRouteChoice[];
  readonly errorRef?: PowerInternalErrorRef | undefined;
}): 'restorable' | 'infeasible' | 'aborted' => {
  const { view, furnitureId, reservedDemands, baseLevels, routes, errorRef } = params;
  for (const route of routes) {
    const res = queryHousingChoice({ view, furnitureId, reservedDemands, baseLevels, chosen: [route], errorRef });
    if (res === 'feasible') {
      return 'restorable';
    }
    if (res === 'aborted') {
      return 'aborted';
    }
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
  readonly errorRef?: PowerInternalErrorRef | undefined;
}): HousingRestoreOutcome => {
  const { registry, furnitureId, blueprint, requires, failedSlotId, view, errorRef } = params;
  const reservedDemands: BalanceDemand[] = requires.map((req) => ({
    stock: housingPartStock(furnitureId, req.slot),
    amount: ONE_RAT,
  }));
  const acc: HousingRestoreAcc = { requiredLevels: {}, unmetRoutes: [] };
  for (const req of requires) {
    if (!evaluateHousingSlotReq({ registry, blueprint, req, failedSlotId, view, acc })) {
      return 'infeasible';
    }
  }
  if (acc.unmetRoutes.length === 0) {
    return 'restorable';
  }
  if (acc.unmetRoutes.length === 1) {
    return testSingleSlotRoutes({
      view,
      furnitureId,
      reservedDemands,
      baseLevels: acc.requiredLevels,
      routes: acc.unmetRoutes[0]!,
      errorRef,
    });
  }
  const filtered = prefilterSlotRoutes({
    view,
    furnitureId,
    reservedDemands,
    baseLevels: acc.requiredLevels,
    unmetRoutes: acc.unmetRoutes,
    errorRef,
  });
  if (filtered === 'infeasible' || filtered === 'aborted') {
    return filtered;
  }
  const budget = { count: 0, exhausted: false };
  const res = testHousingRouteCombo({
    view,
    furnitureId,
    reservedDemands,
    baseLevels: acc.requiredLevels,
    unmetRoutes: filtered,
    slotIndex: 0,
    chosen: [],
    budget,
    errorRef,
  });
  if (res === 'restorable' || res === 'aborted') {
    return res;
  }
  return budget.exhausted ? 'exhausted' : 'infeasible';
};

/**
 * Evaluates each seeded failure state (`failedSlot` in `blueprint.failure.among`) independently.
 * Never unions failure states, checks every requirement (including noncritical), and forbids
 * a required part fitted to this housing from acting as its own spare.
 */
export const isHousingAvailable = (
  registry: Registry,
  furnitureId: string,
  view: ClosureReadView,
  errorRef?: PowerInternalErrorRef,
): boolean => {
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
  let anyExhausted = false;
  for (const failedSlotId of states) {
    const outcome = isHousingStateRestorable({
      registry,
      furnitureId,
      blueprint,
      requires: reqs,
      failedSlotId,
      view,
      errorRef,
    });
    if (outcome === 'restorable') {
      return true;
    }
    if (outcome === 'aborted') {
      return false;
    }
    if (outcome === 'exhausted') {
      anyExhausted = true;
    }
  }
  if (anyExhausted && errorRef && !errorRef.error) {
    errorRef.error = { goalId: `housing:${furnitureId}`, reason: 'housing-route-limit' };
  }
  return false;
};

const looseBatteryMicrojoules = (
  registry: Registry,
  bat: VehicleRuntimeDescriptor['batteries'][number],
  view: ClosureReadView,
): number | undefined => {
  if (
    bat.fittableQualities === undefined ||
    registry.items.get(bat.part)?.consumable?.rechargeable === undefined ||
    !view.presentItems.has(bat.part) ||
    !qualitiesMet(view, bat.fittableQualities)
  ) {
    return undefined;
  }
  return Math.min(bat.capacityMicrojoules, view.itemCharge.get(bat.part) ?? 0);
};

const bestBatteryChoiceForFitting = (
  registry: Registry,
  candidates: readonly VehicleRuntimeDescriptor['batteries'][number][],
  view: ClosureReadView,
  looseUses: ReadonlyMap<string, number>,
): { readonly occupied: boolean; readonly mj: number; readonly loosePart?: string | undefined } => {
  let occupied = false;
  let bestMj = 0;
  let loosePart: string | undefined;
  for (const bat of candidates) {
    if (bat.canStayPresent && (!occupied || bat.initialMicrojoules >= bestMj)) {
      occupied = true;
      bestMj = bat.initialMicrojoules;
      loosePart = undefined;
    }
    const looseMj = looseBatteryMicrojoules(registry, bat, view);
    const prevUses = looseUses.get(bat.part) ?? 0;
    const canUseLoose = looseMj !== undefined && (prevUses === 0 || view.mayHaveTwo(bat.part));
    if (canUseLoose && (!occupied || looseMj > bestMj)) {
      occupied = true;
      bestMj = looseMj;
      loosePart = bat.part;
    }
  }
  return { occupied, mj: bestMj, loosePart };
};

const pooledVehicleBatteryEnergy = (
  registry: Registry,
  vehicle: VehicleRuntimeDescriptor,
  view: ClosureReadView,
): { readonly occupied: number; readonly pooledMicrojoules: number } => {
  const byFitting = new Map<string, VehicleRuntimeDescriptor['batteries'][number][]>();
  for (const bat of vehicle.batteries) {
    const list = byFitting.get(bat.fittingId);
    if (list) {
      list.push(bat);
    } else {
      byFitting.set(bat.fittingId, [bat]);
    }
  }
  let occupied = 0;
  let pooledMicrojoules = 0;
  const looseUses = new Map<string, number>();
  for (const candidates of byFitting.values()) {
    const choice = bestBatteryChoiceForFitting(registry, candidates, view, looseUses);
    if (choice.occupied) {
      occupied += 1;
      pooledMicrojoules += choice.mj;
      if (choice.loosePart !== undefined) {
        looseUses.set(choice.loosePart, (looseUses.get(choice.loosePart) ?? 0) + 1);
      }
    }
  }
  return { occupied, pooledMicrojoules };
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
    qualitiesMet(view, tank.fittableQualities);
  if (!(tank.canStayPresent || fittableLoose)) {
    return false;
  }
  if (
    tank.hasAccessibleFiller &&
    qualitiesMet(view, tank.fillerCoverQualities) &&
    canFillVehicleFuel(registry, view, fuel)
  ) {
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
      qualitiesMet(view, bat.removeQualities);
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
      (s.fittableQualities !== undefined && view.presentItems.has(s.part) && qualitiesMet(view, s.fittableQualities)),
  );
  if (!hasSeat) {
    return [];
  }
  const usableEngines = vehicle.engines.filter(
    (e) =>
      e.canStayPresent ||
      (e.fittableQualities !== undefined && view.presentItems.has(e.part) && qualitiesMet(view, e.fittableQualities)),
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

const pickPeakSolarStart = (cycle: DayCycle, nodes: readonly PowerNode[]): number => {
  const starts = phaseStartSeconds(cycle);
  let bestPhase: DayPhase = 'day';
  let bestOutput = -1;
  for (const phase of DAY_PHASES) {
    if (!starts.has(phase)) {
      continue;
    }
    let total = 0;
    for (const node of nodes) {
      if (node.available && node.device.kind === 'solar') {
        total += node.device.outputWatts[phase];
      }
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
  readonly component: readonly PowerNode[];
  readonly targetId: string;
  readonly view: ClosureReadView;
  readonly competingEnabled?: ReadonlySet<string> | undefined;
  readonly errorRef?: PowerInternalErrorRef | undefined;
}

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
      storedMicrojoules = hasProducer ? cap : Math.floor(node.storedShare * cap);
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
  const startSec = pickPeakSolarStart(cycle, component);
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

const collectPowerNodes = (params: {
  readonly registry: Registry;
  readonly bounds: WorldBounds;
  readonly view: ClosureReadView;
  readonly housingAvailCache: Map<string, boolean>;
  readonly competingEnabled?: ReadonlySet<string> | undefined;
  readonly errorRef?: PowerInternalErrorRef | undefined;
}): { readonly nodes: PowerNode[]; readonly brokenSwitchGrids: Set<string> } => {
  const { registry, bounds, view, housingAvailCache, competingEnabled, errorRef } = params;
  const housingAvail = (furn: string): boolean => {
    let val = housingAvailCache.get(furn);
    if (val === undefined) {
      val = isHousingAvailable(registry, furn, view, errorRef);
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
      if (testComponentWouldServe({ registry, component, targetId: target.id, view, competingEnabled, errorRef })) {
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
    if (!consumableFits(registry, toolId, cellId)) {
      continue;
    }
    const cellDef = registry.items.get(cellId);
    const charge = view.itemCharge.get(cellId) ?? 0;
    const isRechargeable = cellDef?.consumable?.rechargeable !== undefined;
    const cellStub = (
      isRechargeable
        ? { uid: 1, type: cellId, count: 1, condition: 1, batteryMicrojoules: charge }
        : { uid: 1, type: cellId, count: 1, condition: 1, charges: charge }
    ) as Item;
    const loaded = { uid: 0, type: toolId, count: 1, condition: 1, slots: { [CONSUMABLE_SLOT]: cellStub } } as Item;
    if (consumableCovers(registry, loaded, amount)) {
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
  const { registry, bounds, vehicles } = input;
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
