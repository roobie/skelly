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
import { type CountBound, isAblated, type WorldBounds } from './bounds.ts';
import type { ClosurePowerHook, ClosureReadView } from './closure.ts';
import { itemRepairGap, repairOpportunitiesForGap, safeRepairCeiling } from './condition.ts';
import {
  type AtomicRequirement,
  type BalanceDemand,
  housingPartStock,
  itemStock,
  meetsThreshold,
  type Operation,
  type OperationMint,
  placedStock,
  repairOpportunityStock,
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

const housingRepairMintOpps = (registry: Registry, itemId: string, minCondition: number): OperationMint[] => {
  const out: OperationMint[] = [];
  for (const recipe of registry.recipes.values()) {
    if (!recipe.repair || recipe.repair.entity || recipe.repair.block || !('item' in recipe.result)) {
      continue;
    }
    if (recipe.result.item !== itemId) {
      continue;
    }
    const ceiling = safeRepairCeiling(registry, recipe);
    if (minCondition >= ceiling) {
      continue;
    }
    const opps = repairOpportunitiesForGap(
      itemRepairGap(minCondition, ceiling),
      Math.min(1, recipe.repair.amount),
      ceiling,
    );
    if (opps !== 'unbounded' && opps > 0n) {
      out.push({ stock: repairOpportunityStock(itemId, recipe.id), amount: { num: opps, den: 1n } });
    }
  }
  return out;
};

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
  if (placedCount !== 0) {
    housingPartStocks.set(`housingPart:${def.id}:${slot.id}`, { stock: partStock, count: placedCount });
  }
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
          mayBeEmpty: itemDef?.vessel?.initialContents.kind !== 'filled',
        },
        ...housingRepairMintOpps(registry, cand.item, cand.cond[0]),
      ],
      transitions: [],
      empties: [],
      awards: [],
      requiredSkills,
      outputItems: [cand.item],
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
    const placedCount = bounds.placed.get(def.id)?.count ?? 0;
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

interface HousingRestoreAcc {
  readonly requiredLevels: Record<string, number>;
  readonly spareGroups: { readonly alternatives: readonly BalanceDemand[] }[];
  readonly repairConsumeGroups: { readonly alternatives: readonly BalanceDemand[] }[];
}

const appendSlotRestoreDemands = (params: {
  readonly slot: PartBlueprintDef['slots'][number];
  readonly req: HousingReqDef;
  readonly seeded: PartBlueprintDef['slots'][number]['initial'];
  readonly view: ClosureReadView;
  readonly acc: HousingRestoreAcc;
}): boolean => {
  const { slot, req, seeded, view, acc } = params;
  const minThreshold: Threshold = req.minimum === undefined ? ZERO_STRICT : { value: req.minimum, strict: false };
  const inPlaceRepairs =
    seeded && req.parts.includes(seeded.item) && slot.accepts.includes(seeded.item)
      ? repairOpsMeeting(view, seeded.item, minThreshold)
      : [];
  const externalSpares = slot.accepts.filter((part) => req.parts.includes(part) && view.mayReach(part, minThreshold));
  if (inPlaceRepairs.length === 0 && externalSpares.length === 0) {
    return false;
  }
  if (inPlaceRepairs.length > 0 && externalSpares.length === 0) {
    const best = inPlaceRepairs.find((op) => op.consumes.length === 0) ?? inPlaceRepairs[0]!;
    for (const g of best.consumes) {
      acc.repairConsumeGroups.push({
        alternatives: g.alternatives.map((a) => ({ stock: a.stock, amount: a.amount, requireEmpty: a.requireEmpty })),
      });
    }
    return true;
  }
  if (inPlaceRepairs.length === 0 || !inPlaceRepairs.some((op) => op.consumes.length === 0)) {
    acc.spareGroups.push({
      alternatives: externalSpares.map((part) => ({ stock: itemStock(part, minThreshold), amount: ONE_RAT })),
    });
  }
  return true;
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
  return appendSlotRestoreDemands({ slot, req, seeded, view, acc });
};

const isHousingStateRestorable = (params: {
  readonly registry: Registry;
  readonly furnitureId: string;
  readonly blueprint: PartBlueprintDef;
  readonly requires: readonly HousingReqDef[];
  readonly failedSlotId: string | undefined;
  readonly view: ClosureReadView;
}): boolean => {
  const { registry, furnitureId, blueprint, requires, failedSlotId, view } = params;
  const reservedDemands: BalanceDemand[] = requires.map((req) => ({
    stock: housingPartStock(furnitureId, req.slot),
    amount: ONE_RAT,
  }));
  const acc: HousingRestoreAcc = { requiredLevels: {}, spareGroups: [], repairConsumeGroups: [] };
  for (const req of requires) {
    if (!evaluateHousingSlotReq({ registry, blueprint, req, failedSlotId, view, acc })) {
      return false;
    }
  }
  if (acc.spareGroups.length === 0 && acc.repairConsumeGroups.length === 0) {
    return true;
  }
  return (
    view.queryGoal({
      directDemands: reservedDemands,
      groups: [...acc.spareGroups, ...acc.repairConsumeGroups],
      requiredLevels: acc.requiredLevels,
    }).kind === 'feasible'
  );
};

/**
 * Evaluates each seeded failure state (`failedSlot` in `blueprint.failure.among`) independently.
 * Never unions failure states, checks every requirement (including noncritical), and forbids
 * a required part fitted to this housing from acting as its own spare.
 */
export const isHousingAvailable = (registry: Registry, furnitureId: string, view: ClosureReadView): boolean => {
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
  return states.some((failedSlotId) =>
    isHousingStateRestorable({ registry, furnitureId, blueprint, requires: reqs, failedSlotId, view }),
  );
};

const looseBatteryMicrojoules = (
  registry: Registry,
  bat: VehicleRuntimeDescriptor['batteries'][number],
  view: ClosureReadView,
): number | undefined => {
  const mpc = registry.items.get(bat.part)?.consumable?.rechargeable?.microjoulesPerCharge;
  if (
    bat.fittableQualities === undefined ||
    mpc === undefined ||
    !view.presentItems.has(bat.part) ||
    !qualitiesMet(view, bat.fittableQualities)
  ) {
    return undefined;
  }
  return Math.min(bat.capacityMicrojoules, Math.floor((view.itemCharge.get(bat.part) ?? 0) * mpc));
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
  if (tank.canStayPresent && tank.initialFuelLiquid === fuel && tank.initialFuelMaxVolume > 0) {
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
    const mpc = registry.items.get(bat.part)?.consumable?.rechargeable?.microjoulesPerCharge;
    if (mpc === undefined || mpc <= 0) {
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
      const fullCharge = bat.capacityMicrojoules / mpc;
      chargedCells.set(bat.part, Math.max(chargedCells.get(bat.part) ?? 0, fullCharge));
    }
  }
};

const evaluateVehicleRunnable = (
  registry: Registry,
  vehicle: VehicleRuntimeDescriptor,
  view: ClosureReadView,
  chargedCells: Map<string, number>,
): boolean => {
  const hasSeat = vehicle.seats.some(
    (s) =>
      s.canStayPresent ||
      (s.fittableQualities !== undefined && view.presentItems.has(s.part) && qualitiesMet(view, s.fittableQualities)),
  );
  if (!hasSeat) {
    return false;
  }
  const usableEngines = vehicle.engines.filter(
    (e) =>
      e.canStayPresent ||
      (e.fittableQualities !== undefined && view.presentItems.has(e.part) && qualitiesMet(view, e.fittableQualities)),
  );
  if (usableEngines.length === 0) {
    return false;
  }
  const { occupied, pooledMicrojoules } = pooledVehicleBatteryEnergy(registry, vehicle, view);
  if (occupied === 0) {
    return false;
  }
  const runnable = usableEngines.some(
    (eng) =>
      pooledMicrojoules >= eng.startMicrojoules &&
      vehicle.tanks.some(
        (tank) =>
          (eng.fittingId !== tank.fittingId || eng.part === tank.part) &&
          isTankFuelableForEngine(registry, tank, eng.fuel, view),
      ),
  );
  if (runnable) {
    recordVehicleChargedBatteries(registry, vehicle, view, chargedCells);
  }
  return runnable;
};

interface PowerNode {
  readonly id: string;
  readonly furniture: string;
  readonly deviceId: string;
  readonly device: PowerDeviceDef;
  readonly multiplicity: number;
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

const testComponentWouldServe = (params: PowerComponentEvalParams): boolean => {
  const { registry, component, targetId } = params;
  const cycle = registry.dayCycle ?? DEFAULT_DAY_CYCLE;
  const tuning = claimed(registry.powerTuning, 'power') ?? DEFAULT_POWER_TUNING;
  const startSec = pickPeakSolarStart(cycle, component);
  const state = buildPowerStateForComponent(params);
  const availableIds = new Set(component.filter((n) => n.available).map((n) => n.id));
  let evalRegistry = registry;
  if (component.some((n) => n.multiplicity > 1)) {
    const scaledDevices = new Map(registry.powerDevices);
    for (const node of component) {
      if (node.multiplicity > 1) {
        scaledDevices.set(node.deviceId, node.device);
      }
    }
    evalRegistry = { ...registry, powerDevices: scaledDevices };
  }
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
  return network.wouldServe(targetId);
};

const isBrokenGridSwitch = (device: PowerDeviceDef, dev: { readonly unwired?: boolean | undefined }): boolean =>
  device.kind === 'switch' && device.cableOnly !== true && !dev.unwired;

const toAuthoredPowerNode = (
  registry: Registry,
  dev: WorldBounds['power']['authoredDevices'] extends Map<string, infer V> ? V : never,
  housingAvail: (furn: string) => boolean,
  brokenSwitchGrids: Set<string>,
): PowerNode | undefined => {
  const def = registry.furniture.get(dev.furniture);
  const power = def?.power;
  const device = power ? registry.powerDevices.get(power.device) : undefined;
  if (!(def && power && device)) {
    return undefined;
  }
  if ((dev.wear ?? 0) >= 1) {
    if (isBrokenGridSwitch(device, dev)) {
      brokenSwitchGrids.add(dev.grid);
    }
    return undefined;
  }
  const isCableOnly = device.kind === 'switch' && device.cableOnly === true;
  const isHousing = Boolean(power.requires?.length);
  return {
    id: dev.id,
    furniture: dev.furniture,
    deviceId: power.device,
    device,
    multiplicity: 1,
    grid: dev.unwired || isCableOnly ? undefined : dev.grid,
    isAuthored: true,
    isHousing,
    canMove: !(dev.fixed || isHousing) && liftableFurniture(def),
    hasSocket: (power.sockets?.length ?? 0) > 0,
    available: isHousing ? housingAvail(dev.furniture) : true,
    storedShare: dev.stored ?? 0,
    fuelLitres: power.fuelLitres,
  };
};

const collectAuthoredPowerNodes = (
  registry: Registry,
  bounds: WorldBounds,
  housingAvail: (furn: string) => boolean,
): { readonly nodes: PowerNode[]; readonly brokenSwitchGrids: Set<string> } => {
  const nodes: PowerNode[] = [];
  const brokenSwitchGrids = new Set<string>();
  for (const dev of bounds.power.authoredDevices.values()) {
    const node = toAuthoredPowerNode(registry, dev, housingAvail, brokenSwitchGrids);
    if (node) {
      nodes.push(node);
    }
  }
  return { nodes, brokenSwitchGrids };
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

const unitProducerWatts = (device: PowerDeviceDef): number => {
  if (device.kind === 'inexhaustible' || device.kind === 'generator') {
    return device.outputWatts;
  }
  if (device.kind === 'solar') {
    return Math.max(device.outputWatts.night, device.outputWatts.dawn, device.outputWatts.day, device.outputWatts.dusk);
  }
  return 0;
};

const scaleRateWatts = (watts: number, count: number): number =>
  (exactUnits(watts, POWER_UNITS.rate) * count) / POWER_UNITS.rate;

const scalePowerDeviceDef = (def: PowerDeviceDef, count: number): PowerDeviceDef => {
  if (count <= 1) {
    return def;
  }
  if (def.kind === 'inexhaustible' || def.kind === 'generator') {
    return { ...def, outputWatts: scaleRateWatts(def.outputWatts, count) };
  }
  if (def.kind === 'solar') {
    return {
      ...def,
      outputWatts: {
        night: scaleRateWatts(def.outputWatts.night, count),
        dawn: scaleRateWatts(def.outputWatts.dawn, count),
        day: scaleRateWatts(def.outputWatts.day, count),
        dusk: scaleRateWatts(def.outputWatts.dusk, count),
      },
    };
  }
  return def;
};

const canHavePlacedCount = (view: ClosureReadView, furn: string, total: number): boolean =>
  view.queryGoal({
    directDemands: [{ stock: placedStock(furn), amount: { num: BigInt(total), den: 1n } }],
    groups: [],
    requiredLevels: {},
  }).kind === 'feasible';

const maxExtraBuiltCopies = (view: ClosureReadView, furn: string, authoredCount: number, neededCap: number): number => {
  const minExtra = authoredCount === 0 ? 1 : 0;
  if (neededCap <= 1) {
    return authoredCount === 0 || canHavePlacedCount(view, furn, authoredCount + 1) ? 1 : 0;
  }
  if (canHavePlacedCount(view, furn, authoredCount + neededCap)) {
    return neededCap;
  }
  let lo = minExtra;
  let hi = neededCap - 1;
  while (lo < hi) {
    const mid = Math.ceil((lo + hi) / 2);
    if (canHavePlacedCount(view, furn, authoredCount + mid)) {
      lo = mid;
    } else {
      hi = mid - 1;
    }
  }
  return lo;
};

const totalConsumerDemandWatts = (
  registry: Registry,
  authoredNodes: readonly PowerNode[],
  builtIds: readonly string[],
): number => {
  let total = 0;
  for (const node of authoredNodes) {
    if (node.device.kind === 'consumer') {
      total += node.device.demandWatts;
    }
  }
  for (const furn of builtIds) {
    const device = registry.powerDevices.get(registry.furniture.get(furn)?.power?.device ?? '');
    if (device?.kind === 'consumer') {
      total += device.demandWatts;
    }
  }
  return total;
};

const countWorkingAuthoredByFurniture = (authoredNodes: readonly PowerNode[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const node of authoredNodes) {
    counts.set(node.furniture, (counts.get(node.furniture) ?? 0) + 1);
  }
  return counts;
};

const collectPowerNodes = (
  registry: Registry,
  bounds: WorldBounds,
  view: ClosureReadView,
  housingAvailCache: Map<string, boolean>,
): { readonly nodes: PowerNode[]; readonly brokenSwitchGrids: Set<string> } => {
  const housingAvail = (furn: string): boolean => {
    let val = housingAvailCache.get(furn);
    if (val === undefined) {
      val = isHousingAvailable(registry, furn, view);
      housingAvailCache.set(furn, val);
    }
    return val;
  };
  const { nodes, brokenSwitchGrids } = collectAuthoredPowerNodes(registry, bounds, housingAvail);
  const authoredFurnitureSet = new Set(nodes.map((n) => n.furniture));
  const authoredCounts = countWorkingAuthoredByFurniture(nodes);
  const builtIds = collectBuiltPowerFurnitureIds(registry, view, authoredFurnitureSet);
  const demandWatts = totalConsumerDemandWatts(registry, nodes, builtIds);
  for (const furn of builtIds) {
    const def = registry.furniture.get(furn)!;
    const power = def.power!;
    const baseDevice = registry.powerDevices.get(power.device);
    if (!baseDevice) {
      continue;
    }
    const unitW = unitProducerWatts(baseDevice);
    const neededCap = unitW > 0 && demandWatts > 0 ? Math.max(1, Math.ceil(demandWatts / unitW)) : 1;
    const extra = maxExtraBuiltCopies(view, furn, authoredCounts.get(furn) ?? 0, neededCap);
    if (extra <= 0) {
      continue;
    }
    const isHousing = Boolean(power.requires?.length);
    const device = scalePowerDeviceDef(baseDevice, extra);
    nodes.push({
      id: `built:${furn}`,
      furniture: furn,
      deviceId: extra > 1 ? `${power.device}#x${extra}` : power.device,
      device,
      multiplicity: extra,
      grid: undefined,
      isAuthored: false,
      isHousing,
      canMove: true,
      hasSocket: (power.sockets?.length ?? 0) > 0,
      available: isHousing ? housingAvail(furn) : true,
      storedShare: 0,
      fuelLitres: power.fuelLitres,
    });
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
}): boolean => {
  const { registry, bounds, nodes, brokenSwitchGrids, targetFurniture, view, hasCable, competingEnabled } = params;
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
      if (testComponentWouldServe({ registry, component, targetId: target.id, view, competingEnabled })) {
        return true;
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
    const mpc = cellDef?.consumable?.rechargeable?.microjoulesPerCharge;
    const cellStub = (
      mpc === undefined
        ? { uid: 1, type: cellId, count: 1, condition: 1, charges: charge }
        : { uid: 1, type: cellId, count: 1, condition: 1, batteryMicrojoules: Math.round(charge * mpc) }
    ) as Item;
    const loaded = { uid: 0, type: toolId, count: 1, condition: 1, slots: { [CONSUMABLE_SLOT]: cellStub } } as Item;
    if (consumableCovers(registry, loaded, amount)) {
      return true;
    }
  }
  return false;
};

const recipeCraftSpan = (registry: Registry, recipe: RecipeDef, view: ClosureReadView): ReturnType<typeof gameSeconds> => {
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
    const mpc = registry.items.get(cellId)?.consumable?.rechargeable?.microjoulesPerCharge;
    if (view.presentItems.has(cellId) && cap !== undefined && mpc !== undefined && mpc > 0) {
      cellCharge.set(cellId, Math.max(cellCharge.get(cellId) ?? 0, cap / mpc));
    }
  }
};

export const createPowerHook = (input: PowerHookInput): ClosurePowerHook => {
  const { registry, bounds, vehicles } = input;
  return {
    evaluate(view) {
      const operationalMachines = new Set<string>();
      const runnableVehicles = new Set<string>();
      const cellCharge = new Map<string, number>();

      for (const vehicle of vehicles) {
        if (evaluateVehicleRunnable(registry, vehicle, view, cellCharge)) {
          runnableVehicles.add(vehicle.specKey);
        }
      }

      const hasCable = [...view.presentItems].some((id) => registry.items.get(id)?.cable !== undefined);
      const { nodes, brokenSwitchGrids } = collectPowerNodes(registry, bounds, view, new Map());
      for (const furnId of collectCandidateConsumers(registry, nodes)) {
        if (canServeTarget({ registry, bounds, nodes, brokenSwitchGrids, targetFurniture: furnId, view, hasCable })) {
          recordServedConsumerEffects({ registry, furnId, view, operationalMachines, cellCharge });
        }
      }

      return { operationalMachines, runnableVehicles, cellCharge };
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
  const housingAvailCache = new Map<string, boolean>();
  const { nodes, brokenSwitchGrids } = collectPowerNodes(registry, bounds, view, housingAvailCache);
  const competingSet = new Set(competingLoads);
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
