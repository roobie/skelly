// Vehicle cargo, fitted parts, wreck-state grouped losses, fillers, tanks, and engine descriptors.

import { compareCodeUnits } from '../codeUnitOrder.ts';
import { batteryCapacityMicrojoules, consumableCharge, quantizeBatteryFillShare } from '../consumable.ts';
import type { ItemDef, Registry } from '../content.ts';
import { ONE_RAT, type Rational } from '../exactLinear.ts';
import { createFittedItemIndex, type FittedItemIndex } from '../items.ts';
import { vesselAccepts } from '../liquids.ts';
import type { VehicleFittingDef } from '../schema/files.ts';
import type { VehicleStateDef } from '../schema/items.ts';
import { startMicrojoules } from '../vehicleBattery.ts';
import { fallenWith, standsIn } from '../vehicleBlueprint.ts';
import { keepsAllItMustLose, surelyGone, type VehicleDrawUnit, vehicleStateDrawInfo } from '../vehicleState.ts';
import {
  addItemToBounds,
  addLiquidToBounds,
  type CountBound,
  isAblated,
  mulCount,
  type VehiclePlacementSpec,
  type WorldBounds,
} from './bounds.ts';
import { itemRepairOpportunityEffects } from './condition.ts';
import {
  type AtomicRequirement,
  itemStock,
  liquidStock,
  type Operation,
  type OperationMint,
  type Requirement,
  vehiclePartStock,
  ZERO_INCLUSIVE,
} from './contract.ts';
import { addFactoryFittedDescendantsToBounds } from './lootBounds.ts';
import { type FittedTankTransferHost, mintFactoryFittedChildren } from './operations.ts';
import { partNeedsLiftingGear } from './staticIndex.ts';

/** Strict `< 1` maximum returned by `Rng.next()` (`(0xffff_ffff >>> 0) / 0x1_0000_0000`). */
const MAX_RNG_NEXT = 4_294_967_295 / 4_294_967_296;

export interface VehicleFillerRestoreRoute {
  readonly partGroups: readonly (readonly string[])[];
  readonly qualities: Readonly<Record<string, number>>;
}

export interface VehicleRestorableFitting {
  readonly parts: readonly string[];
  readonly supportGroups: readonly (readonly string[])[];
  readonly qualities: Readonly<Record<string, number>>;
}

export interface VehicleBatteryDescriptor {
  readonly fittingId: string;
  readonly part: string;
  readonly canStayPresent: boolean;
  readonly initialMicrojoules: number;
  readonly capacityMicrojoules: number;
  readonly removableOpId: string | undefined;
  readonly reusableAfterFit: boolean;
  readonly removeQualities: Readonly<Record<string, number>>;
  readonly fittableQualities: Readonly<Record<string, number>> | undefined;
  readonly requiredSupportGroups?: readonly (readonly string[])[] | undefined;
  readonly coverClearable: boolean;
  readonly coverQualities: Readonly<Record<string, number>>;
}

export interface VehicleTankDescriptor {
  readonly fittingId: string;
  readonly part: string;
  readonly accepts: 'any' | readonly string[];
  readonly canStayPresent: boolean;
  readonly initialFuels: readonly { readonly liquid: string; readonly maxVolume: number }[];
  readonly hasAccessibleFiller: boolean;
  readonly fillerCoverQualities: Readonly<Record<string, number>>;
  readonly fillerRestoreRoutes?: readonly VehicleFillerRestoreRoute[] | undefined;
  readonly fittableQualities: Readonly<Record<string, number>> | undefined;
  readonly requiredSupportGroups?: readonly (readonly string[])[] | undefined;
}

export interface VehicleEngineSiteDescriptor {
  readonly fittingId: string;
  readonly part: string;
  readonly fuel: string;
  readonly startMicrojoules: number;
  readonly canStayPresent: boolean;
  readonly fittableQualities: Readonly<Record<string, number>> | undefined;
  readonly requiredSupportGroups?: readonly (readonly string[])[] | undefined;
}

export interface VehicleSeatSiteDescriptor {
  readonly fittingId: string;
  readonly part: string;
  readonly canStayPresent: boolean;
  readonly fittableQualities: Readonly<Record<string, number>> | undefined;
  readonly requiredSupportGroups?: readonly (readonly string[])[] | undefined;
}

export interface VehicleMountSinkDescriptor {
  readonly fittingId: string;
  readonly mount: string;
  readonly canBeAbsentWithSupports: boolean;
  readonly supportsCanStay: boolean;
  readonly siteProviderAvailable: boolean;
  readonly requiredSupportGroups?: readonly (readonly string[])[] | undefined;
  readonly removable: boolean;
  readonly removeQualities: Readonly<Record<string, number>>;
  readonly fitQualities: Readonly<Record<string, number>>;
  readonly coverClearable: boolean;
  readonly compatibleItems: ReadonlySet<string>;
  readonly directSupportGroups?: readonly (readonly string[])[] | undefined;
}

export interface VehicleRuntimeDescriptor {
  readonly specKey: string;
  readonly blueprint: string;
  readonly engines: readonly VehicleEngineSiteDescriptor[];
  readonly seats: readonly VehicleSeatSiteDescriptor[];
  readonly batteries: readonly VehicleBatteryDescriptor[];
  readonly tanks: readonly VehicleTankDescriptor[];
  readonly mounts: readonly VehicleMountSinkDescriptor[];
  readonly restorableFittings: ReadonlyMap<string, VehicleRestorableFitting>;
}

export interface VehicleExtractionOutput {
  readonly operations: Operation[];
  readonly fittedTanks: FittedTankTransferHost[];
  readonly vehiclePartStocks: Map<
    string,
    { readonly stock: ReturnType<typeof vehiclePartStock>; readonly count: CountBound }
  >;
  readonly minVesselFill: Map<string, Rational>;
  readonly vesselsNeedingEmptyRow: Set<string>;
  readonly vehicleDescriptors: VehicleRuntimeDescriptor[];
}

interface DrawAnalysis {
  readonly fittings: readonly VehicleFittingDef[];
  readonly byId: ReadonlyMap<string, VehicleFittingDef>;
  readonly dependentsById: ReadonlyMap<string, readonly string[]>;
  readonly state: VehicleStateDef | undefined;
  readonly handRemoved: ReadonlySet<string>;
  readonly named: ReadonlySet<string>;
  readonly units: readonly VehicleDrawUnit[];
  readonly unitFallen: readonly ReadonlySet<string>[];
  readonly goneByHand: boolean;
  readonly surelyGoneSet: ReadonlySet<string>;
}

const buildDependentsMap = (fittings: readonly VehicleFittingDef[]): Map<string, string[]> => {
  const map = new Map<string, string[]>();
  for (const f of fittings) {
    map.set(f.id, []);
  }
  for (const f of fittings) {
    for (const sup of f.supportedBy) {
      map.get(sup)?.push(f.id);
    }
  }
  return map;
};

const transitiveDependents = (dependentsById: ReadonlyMap<string, readonly string[]>, root: string): Set<string> => {
  const out = new Set<string>();
  const stack = [...(dependentsById.get(root) ?? [])];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (!out.has(cur)) {
      out.add(cur);
      for (const next of dependentsById.get(cur) ?? []) {
        stack.push(next);
      }
    }
  }
  return out;
};

const transitiveSupports = (byId: ReadonlyMap<string, VehicleFittingDef>, root: string): Set<string> => {
  const out = new Set<string>();
  const stack = [...(byId.get(root)?.supportedBy ?? [])];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (!out.has(cur)) {
      out.add(cur);
      for (const sup of byId.get(cur)?.supportedBy ?? []) {
        stack.push(sup);
      }
    }
  }
  return out;
};

const collectAllowedDrawUnits = (analysis: DrawAnalysis, mustKeep: readonly string[]): number[] | undefined => {
  const { state, units, unitFallen } = analysis;
  const allowed: number[] = [];
  for (let i = 0; i < units.length; i += 1) {
    const unit = units[i]!;
    const fallen = unitFallen[i]!;
    const breaksKeep = mustKeep.some((id) => fallen.has(id));
    if (state!.groups[unit.group]!.gone >= 1 && breaksKeep) {
      return undefined;
    }
    if (!breaksKeep) {
      allowed.push(i);
    }
  }
  return allowed;
};

/**
 * Exact polynomial check (exploiting `fallenWith`'s distributivity over unions) for whether some admitted
 * wreck-state draw keeps every fitting in `mustKeep` present while removing every fitting in `mustLose`.
 * Correctly respects `together` groups, `fallenWith` cascades, `gone >= 1`, `mustTake`, and `namedToKeep`.
 */
const canAbsenceCoexistWithKept = (
  analysis: DrawAnalysis,
  mustLose: readonly string[],
  mustKeep: readonly string[],
): boolean => {
  const { state, handRemoved, units, unitFallen, goneByHand, surelyGoneSet } = analysis;
  if (mustKeep.some((id) => handRemoved.has(id) || surelyGoneSet.has(id))) {
    return false;
  }
  if (!state) {
    return mustLose.every((id) => handRemoved.has(id));
  }
  const allowedIndices = collectAllowedDrawUnits(analysis, mustKeep);
  if (!allowedIndices) {
    return false;
  }
  if (
    !goneByHand &&
    state.mustTake.length > 0 &&
    !allowedIndices.some((i) => state.mustTake.includes(units[i]!.group))
  ) {
    return false;
  }
  // Because `fallenWith` is distributive over unions (`supportedBy.some`), the union of precomputed
  // `unitFallen[i]` sets equals `fallenWith(fittings, handRemoved ∪ ⋃ allowedUnits)`.
  const maxRemovable = new Set<string>(handRemoved);
  for (const i of allowedIndices) {
    const { group } = units[i]!;
    if (state.groups[group]!.gone > 0 || state.mustTake.includes(group)) {
      for (const id of unitFallen[i]!) {
        maxRemovable.add(id);
      }
    }
  }
  if (mustKeep.some((id) => maxRemovable.has(id))) {
    return false;
  }
  return mustLose.every((id) => maxRemovable.has(id));
};

const fittingServiceOf = (registry: Registry, fitting: VehicleFittingDef) => {
  if (fitting.service) {
    return fitting.service;
  }
  const veh = registry.items.get(fitting.part)?.vehicle;
  return veh?.addon ? veh.service : undefined;
};

const serviceQualitiesOf = (registry: Registry, fitting: VehicleFittingDef): Readonly<Record<string, number>> =>
  fittingServiceOf(registry, fitting)?.qualities ?? {};

const mergeQualities = (dst: Record<string, number>, src: Readonly<Record<string, number>>): Record<string, number> => {
  for (const [q, lvl] of Object.entries(src)) {
    dst[q] = Math.max(dst[q] ?? 0, lvl);
  }
  return dst;
};

interface RemovalPlan {
  readonly removable: boolean;
  readonly qualities: Record<string, number>;
}

interface RestorableState {
  readonly canStayPresent: boolean;
  readonly parts: readonly string[];
  readonly ownSiteParts?: readonly string[] | undefined;
  readonly missingSupports: ReadonlySet<string>;
  readonly supportGroups: readonly (readonly string[])[];
  readonly qualities: Readonly<Record<string, number>>;
}

interface VehicleEvalContext {
  readonly registry: Registry;
  readonly analysis: DrawAnalysis;
  readonly spec: VehiclePlacementSpec;
  readonly removalMemo: Map<string, RemovalPlan>;
  readonly restorable: Map<string, RestorableState>;
  readonly fittedIndex: FittedItemIndex;
}

const analyzeFittingRemoval = (ctx: VehicleEvalContext, fittingId: string, visiting: Set<string>): RemovalPlan => {
  const { registry, analysis, removalMemo } = ctx;
  const cached = removalMemo.get(fittingId);
  if (cached) {
    return cached;
  }
  if (visiting.has(fittingId)) {
    return { removable: false, qualities: {} };
  }
  const fitting = analysis.byId.get(fittingId);
  if (
    !(fitting && fittingServiceOf(registry, fitting) && canAbsenceCoexistWithKept(analysis, [], [fittingId])) ||
    partNeedsLiftingGear(registry, fitting.part)
  ) {
    const fail = { removable: false, qualities: {} };
    removalMemo.set(fittingId, fail);
    return fail;
  }
  visiting.add(fittingId);
  const quals: Record<string, number> = { ...serviceQualitiesOf(registry, fitting) };
  const mustBeAbsent: string[] = [];

  // 1. Cover check (`coverRefusal` / `shutBehind`).
  if (!resolveCoverRequirement(ctx, { targetId: fittingId, visiting, quals, mustBeAbsent })) {
    visiting.delete(fittingId);
    const fail = { removable: false, qualities: {} };
    removalMemo.set(fittingId, fail);
    return fail;
  }

  // 2. Direct & transitive dependents resting on this fitting (`siteRefusal`).
  for (const depId of transitiveDependents(analysis.dependentsById, fittingId)) {
    const depPlan = analyzeFittingRemoval(ctx, depId, visiting);
    if (depPlan.removable) {
      if (!canAbsenceCoexistWithKept(analysis, [depId], [fittingId])) {
        mergeQualities(quals, depPlan.qualities);
      }
    } else {
      mustBeAbsent.push(depId);
    }
  }

  visiting.delete(fittingId);
  const ok = mustBeAbsent.length === 0 || canAbsenceCoexistWithKept(analysis, mustBeAbsent, [fittingId]);
  const res = ok ? { removable: true, qualities: quals } : { removable: false, qualities: {} };
  removalMemo.set(fittingId, res);
  return res;
};

const resolveCoverRequirement = (
  ctx: VehicleEvalContext,
  state: {
    readonly targetId: string;
    readonly mustKeep?: readonly string[] | undefined;
    readonly visiting: Set<string>;
    readonly quals: Record<string, number>;
    readonly mustBeAbsent: string[];
  },
): boolean => {
  const { registry, analysis, spec } = ctx;
  const keep = state.mustKeep ?? [state.targetId];
  const coverId = analysis.byId.get(state.targetId)?.behind;
  if (!coverId || spec.open?.includes(coverId) || analysis.handRemoved.has(coverId)) {
    return true;
  }
  const cover = analysis.byId.get(coverId);
  if (!cover || registry.items.get(cover.part)?.vehicle?.opening) {
    return true;
  }
  const supports = transitiveSupports(analysis.byId, state.targetId);
  if (!supports.has(coverId)) {
    const coverPlan = analyzeFittingRemoval(ctx, coverId, state.visiting);
    if (coverPlan.removable) {
      if (!canAbsenceCoexistWithKept(analysis, [coverId], keep)) {
        mergeQualities(state.quals, coverPlan.qualities);
      }
      return true;
    }
  }
  state.mustBeAbsent.push(coverId);
  return canAbsenceCoexistWithKept(analysis, state.mustBeAbsent, keep);
};

const coverClearanceForAccess = (
  ctx: VehicleEvalContext,
  fittingId: string,
  mustKeep: readonly string[] = [fittingId],
): { readonly clearable: boolean; readonly qualities: Record<string, number> } => {
  const quals: Record<string, number> = {};
  const mustBeAbsent: string[] = [];
  const ok = resolveCoverRequirement(ctx, { targetId: fittingId, mustKeep, visiting: new Set(), quals, mustBeAbsent });
  return { clearable: ok && canAbsenceCoexistWithKept(ctx.analysis, mustBeAbsent, mustKeep), qualities: quals };
};

const conditionDistributionRange = (mean: number, spread: number): readonly [number, number] => {
  if (mean === 0 || mean === 1 || spread === 0 || !Number.isFinite((1 - spread) / spread)) {
    const worn = 1 - mean;
    const cond = worn > 0 ? 1 - Math.min(worn, 1) : 1;
    return [cond, cond];
  }
  return [0, 1];
};

const fittingConditionRange = (
  spec: VehiclePlacementSpec,
  state: VehicleStateDef | undefined,
  fittingId: string,
  isNamed: boolean,
): readonly [number, number] => {
  const authoredWear = spec.wear?.[fittingId];
  if (authoredWear !== undefined) {
    const cond = Math.max(0, Math.min(1, 1 - authoredWear));
    return [cond, cond];
  }
  if (!state || isNamed) {
    return [1, 1];
  }
  const mainRange = conditionDistributionRange(state.condition.mean, state.condition.spread);
  if (state.damaged.share <= 0) {
    return mainRange;
  }
  const dmgRange = conditionDistributionRange(state.damaged.mean, state.damaged.spread);
  if (state.damaged.share >= 1) {
    return dmgRange;
  }
  return [Math.min(mainRange[0], dmgRange[0]), Math.max(mainRange[1], dmgRange[1])];
};

const fittingInitialCharge = (
  ctx: VehicleEvalContext,
  fitting: VehicleFittingDef,
  isBattery: boolean,
): { readonly initialMicrojoules: number; readonly capacityMicrojoules: number } | undefined => {
  const { registry, spec, analysis } = ctx;
  const cap = batteryCapacityMicrojoules(registry, fitting.part);
  if (cap === undefined) {
    return undefined;
  }
  const handShare = spec.charge?.[fitting.id];
  if (handShare !== undefined) {
    return {
      initialMicrojoules: quantizeBatteryFillShare(registry, fitting.part, handShare) ?? 0,
      capacityMicrojoules: cap,
    };
  }
  const { state } = analysis;
  if (!(isBattery && state) || analysis.named.has(fitting.id)) {
    return { initialMicrojoules: cap, capacityMicrojoules: cap };
  }
  if (state.battery.flat >= 1 || state.battery.most <= 0) {
    return { initialMicrojoules: 0, capacityMicrojoules: cap };
  }
  return { initialMicrojoules: Math.floor(MAX_RNG_NEXT * state.battery.most * cap), capacityMicrojoules: cap };
};

interface TankFuelState {
  readonly liquid: string | undefined;
  readonly minVolume: number;
  readonly maxVolume: number;
  readonly fallback?: { readonly liquid: string; readonly volume: number } | undefined;
  readonly mayStartDry: boolean;
}

const fittingTankInitialFuel = (
  ctx: VehicleEvalContext,
  fitting: VehicleFittingDef,
  engineFuel: string | undefined,
): TankFuelState => {
  const { registry, spec, analysis } = ctx;
  const vessel = registry.items.get(fitting.part)?.vessel;
  if (!vessel) {
    return { liquid: undefined, minVolume: 0, maxVolume: 0, mayStartDry: true };
  }
  const handLiquid = spec.liquids?.[fitting.id];
  if (handLiquid) {
    return {
      liquid: handLiquid.liquid,
      minVolume: handLiquid.volumeMicrolitres,
      maxVolume: handLiquid.volumeMicrolitres,
      mayStartDry: handLiquid.volumeMicrolitres <= 0,
    };
  }
  const init = vessel.initialContents;
  const initFilled: TankFuelState =
    init.kind === 'filled' && init.volumeMicrolitres > 0
      ? {
          liquid: init.liquid,
          minVolume: init.volumeMicrolitres,
          maxVolume: init.volumeMicrolitres,
          mayStartDry: false,
        }
      : { liquid: undefined, minVolume: 0, maxVolume: 0, mayStartDry: true };
  const { state } = analysis;
  if (!state || analysis.named.has(fitting.id) || !engineFuel || state.fuel.dry >= 1 || state.fuel.most <= 0) {
    return initFilled;
  }
  const maxVol = Math.floor(MAX_RNG_NEXT * state.fuel.most * vessel.capacityMicrolitres);
  if (maxVol <= 0) {
    return initFilled;
  }
  // When `drawVehicleState` rolls dry (0 µL), it omits the fitting from `drawn.liquids`, so `factoryVehicle`
  // leaves `vessel.initialContents` intact rather than emptying a factory-filled tank.
  if (init.kind === 'filled' && init.volumeMicrolitres > 0) {
    return init.liquid === engineFuel
      ? {
          liquid: engineFuel,
          minVolume: Math.min(init.volumeMicrolitres, 1),
          maxVolume: Math.max(init.volumeMicrolitres, maxVol),
          mayStartDry: false,
        }
      : {
          liquid: engineFuel,
          minVolume: 1,
          maxVolume: maxVol,
          fallback: { liquid: init.liquid, volume: init.volumeMicrolitres },
          mayStartDry: false,
        };
  }
  return { liquid: engineFuel, minVolume: 0, maxVolume: maxVol, mayStartDry: true };
};

const tankInitialLiquids = (
  tankFuel: TankFuelState | undefined,
): { readonly liquid: string; readonly minVolume: number; readonly maxVolume: number }[] => {
  if (!tankFuel) {
    return [];
  }
  const out: { readonly liquid: string; readonly minVolume: number; readonly maxVolume: number }[] = [];
  if (tankFuel.liquid && tankFuel.maxVolume > 0) {
    out.push({ liquid: tankFuel.liquid, minVolume: tankFuel.minVolume, maxVolume: tankFuel.maxVolume });
  }
  if (tankFuel.fallback && tankFuel.fallback.volume > 0) {
    out.push({
      liquid: tankFuel.fallback.liquid,
      minVolume: tankFuel.fallback.volume,
      maxVolume: tankFuel.fallback.volume,
    });
  }
  return out;
};

interface FillerAccessInfo {
  readonly accessible: boolean;
  readonly qualities: Record<string, number>;
  readonly restoreRoutes: readonly VehicleFillerRestoreRoute[];
}

const partDrawsTankFillerPort = (
  registry: Registry,
  fillers: Readonly<Record<string, string | null>>,
  tankId: string,
  partId: string,
): boolean => {
  const model = registry.models.get(registry.items.get(partId)?.model ?? '');
  const drawnPorts = model?.fillers ? new Set(model.fillers.map((f) => f.id)) : undefined;
  return Object.entries(fillers).some(([port, target]) => target === tankId && (!drawnPorts || drawnPorts.has(port)));
};

const fillerRestoreRouteForOwner = (
  ctx: VehicleEvalContext,
  owner: VehicleFittingDef,
  tankId: string,
): VehicleFillerRestoreRoute | undefined => {
  const rest = ctx.restorable.get(owner.id);
  if (!rest || rest.canStayPresent || !owner.fillers) {
    return undefined;
  }
  const compatParts = rest.parts.filter((partId) =>
    partDrawsTankFillerPort(ctx.registry, owner.fillers!, tankId, partId),
  );
  if (compatParts.length === 0) {
    return undefined;
  }
  const cover = coverClearanceForAccess(ctx, owner.id, []);
  if (!cover.clearable) {
    return undefined;
  }
  return {
    partGroups: [compatParts, ...rest.supportGroups],
    qualities: mergeQualities({ ...rest.qualities }, cover.qualities),
  };
};

const tankFillerAccess = (ctx: VehicleEvalContext, tankId: string): FillerAccessInfo => {
  const { registry, analysis } = ctx;
  const restoreRoutes: VehicleFillerRestoreRoute[] = [];
  for (const owner of analysis.fittings) {
    if (!(owner.fillers && Object.values(owner.fillers).includes(tankId))) {
      continue;
    }
    if (
      canAbsenceCoexistWithKept(analysis, [], [owner.id]) &&
      partDrawsTankFillerPort(registry, owner.fillers, tankId, owner.part)
    ) {
      const cover = coverClearanceForAccess(ctx, owner.id);
      if (cover.clearable) {
        return { accessible: true, qualities: cover.qualities, restoreRoutes: [] };
      }
    }
    const route = fillerRestoreRouteForOwner(ctx, owner, tankId);
    if (route) {
      restoreRoutes.push(route);
    }
  }
  return { accessible: false, qualities: {}, restoreRoutes };
};

const stowedItemLiquidInfo = (
  vessel: ItemDef['vessel'],
  fillRange: readonly [number, number] | undefined,
): {
  readonly mayBeEmpty: boolean;
  readonly filledLiquid?:
    | { readonly liquid: string; readonly minVolume: number; readonly maxVolume: number }
    | undefined;
} => {
  const init = vessel?.initialContents;
  if (!(vessel && init?.kind === 'filled')) {
    return { mayBeEmpty: true };
  }
  const cap = vessel.capacityMicrolitres;
  const minVol = fillRange ? Math.round(fillRange[0] * cap) : init.volumeMicrolitres;
  const maxVol = fillRange ? Math.round(fillRange[1] * cap) : init.volumeMicrolitres;
  return {
    mayBeEmpty: minVol <= 0,
    filledLiquid: maxVol > 0 ? { liquid: init.liquid, minVolume: minVol, maxVolume: maxVol } : undefined,
  };
};

const addStowedCargo = (
  ctx: VehicleEvalContext,
  bounds: WorldBounds,
  fitting: VehicleFittingDef,
  opts: {
    readonly count: CountBound;
    readonly state: VehicleStateDef | undefined;
    readonly isNamed: boolean;
    readonly origin: string;
    readonly withoutSources?: ReadonlySet<string> | undefined;
  },
): void => {
  const { registry, fittedIndex } = ctx;
  if (!fitting.stowed || (!opts.isNamed && opts.state && opts.state.kit <= 0)) {
    return;
  }
  const lootCtx = { registry, withoutSources: opts.withoutSources, fittedIndex };
  for (const [slot, itemType] of Object.entries(fitting.stowed)) {
    if (isAblated(opts.withoutSources, 'item', itemType)) {
      continue;
    }
    const def = registry.items.get(itemType);
    if (!def) {
      continue;
    }
    const liq = stowedItemLiquidInfo(def.vessel, fitting.stowedFill?.[slot]);
    const maxCharge =
      batteryCapacityMicrojoules(registry, itemType) ??
      (def.consumable ? consumableCharge(registry, { type: itemType } as never) : def.igniter?.capacity);
    addItemToBounds(bounds, {
      type: itemType,
      count: opts.count,
      minCondition: 1,
      maxCondition: 1,
      mayBeEmpty: liq.mayBeEmpty,
      filledLiquid: liq.filledLiquid,
      maxCharge,
      origin: opts.origin,
    });
    addFactoryFittedDescendantsToBounds(lootCtx, bounds, { itemId: itemType, count: opts.count, origin: opts.origin });
  }
};

const buildPartRemoveOp = (params: {
  readonly specKey: string;
  readonly fitting: VehicleFittingDef;
  readonly blueprintId: string;
  readonly qualities: Readonly<Record<string, number>>;
  readonly maxCondition: number;
  readonly mayBeEmpty: boolean;
  readonly maxCharge: number | undefined;
  readonly extraMints?: readonly OperationMint[] | undefined;
  readonly unlocksDrawableLiquids?: readonly string[] | undefined;
  readonly unlocksUnboundedRepairOpps?: readonly string[] | undefined;
}): Operation => {
  const {
    specKey,
    fitting,
    blueprintId,
    qualities,
    maxCondition,
    mayBeEmpty,
    maxCharge,
    extraMints,
    unlocksDrawableLiquids,
    unlocksUnboundedRepairOpps,
  } = params;
  const stock = vehiclePartStock(specKey, fitting.id);
  const mint: OperationMint = {
    stock: itemStock(fitting.part, ZERO_INCLUSIVE),
    amount: ONE_RAT,
    maxCondition,
    mayBeEmpty,
    ...(maxCharge === undefined ? {} : { maxCharge }),
  };
  return {
    id: `partRemove:${specKey}:${fitting.id}`,
    kind: 'partRemove',
    origin: { section: 'vehicleBlueprints', id: blueprintId, path: `vehicleBlueprints:${blueprintId}` },
    source: `vehicle:${blueprintId}`,
    requires: Object.entries(qualities).map(
      ([quality, level]): AtomicRequirement => ({ kind: 'quality', quality, level }),
    ),
    consumes: [{ alternatives: [{ stock, amount: ONE_RAT }] }],
    mints: [mint, ...(extraMints ?? [])],
    transitions: [],
    empties: [],
    awards: [],
    outputItems: [fitting.part],
    ...(unlocksDrawableLiquids?.length ? { unlocksDrawableLiquids } : {}),
    ...(unlocksUnboundedRepairOpps?.length ? { unlocksUnboundedRepairOpps } : {}),
  };
};

type VehicleBlueprintDef = NonNullable<ReturnType<Registry['vehicleBlueprints']['get']>>;

interface PlayerFittedTankBurnMount {
  readonly fittingId: string;
  readonly cand: FitCandidate;
  readonly removeQualities: Readonly<Record<string, number>>;
}

interface VehicleAccumulator {
  readonly specKey: string;
  readonly blueprint: VehicleBlueprintDef;
  readonly count: CountBound;
  readonly engineFuel: string | undefined;
  readonly bounds: WorldBounds;
  readonly out: VehicleExtractionOutput;
  readonly withoutSources?: ReadonlySet<string> | undefined;
  readonly engines: VehicleEngineSiteDescriptor[];
  readonly seats: VehicleSeatSiteDescriptor[];
  readonly batteries: VehicleBatteryDescriptor[];
  readonly tanks: VehicleTankDescriptor[];
  readonly mounts: VehicleMountSinkDescriptor[];
  readonly playerFittedTanks: PlayerFittedTankBurnMount[];
}

const removalAfterFitInfo = (
  ctx: VehicleEvalContext,
  fitting: VehicleFittingDef,
  part: string,
  cover: { readonly clearable: boolean; readonly qualities: Record<string, number> },
): { readonly reusableAfterFit: boolean; readonly removeQualities: Record<string, number> } => {
  const { registry, analysis } = ctx;
  const noLiftingGear = !partNeedsLiftingGear(registry, part);
  const baseService = fitting.service?.qualities ?? registry.items.get(part)?.vehicle?.service?.qualities ?? {};
  const removeQualities: Record<string, number> = { ...baseService, ...cover.qualities };
  const depsClearable = [...transitiveDependents(analysis.dependentsById, fitting.id)].every((depId) => {
    const dp = analyzeFittingRemoval(ctx, depId, new Set());
    if (dp.removable) {
      if (!canAbsenceCoexistWithKept(analysis, [depId], [fitting.id])) {
        mergeQualities(removeQualities, dp.qualities);
      }
      return true;
    }
    return canAbsenceCoexistWithKept(analysis, [depId], []);
  });
  return { reusableAfterFit: noLiftingGear && cover.clearable && depsClearable, removeQualities };
};

const buildBatteryDescriptor = (
  ctx: VehicleEvalContext,
  fitting: VehicleFittingDef,
  info: {
    readonly part?: string | undefined;
    readonly canStayPresent: boolean;
    readonly batteryInit: { readonly initialMicrojoules: number; readonly capacityMicrojoules: number };
    readonly removableOpId: string | undefined;
    readonly cover: { readonly clearable: boolean; readonly qualities: Record<string, number> };
    readonly fittableQuals: Record<string, number> | undefined;
    readonly requiredSupportGroups?: readonly (readonly string[])[] | undefined;
  },
): VehicleBatteryDescriptor => {
  const part = info.part ?? fitting.part;
  const { reusableAfterFit, removeQualities } = removalAfterFitInfo(ctx, fitting, part, info.cover);
  return {
    fittingId: fitting.id,
    part,
    canStayPresent: info.canStayPresent,
    initialMicrojoules: info.batteryInit.initialMicrojoules,
    capacityMicrojoules: info.batteryInit.capacityMicrojoules,
    removableOpId: info.removableOpId,
    reusableAfterFit,
    removeQualities,
    fittableQualities: info.cover.clearable ? info.fittableQuals : undefined,
    ...(info.requiredSupportGroups?.length ? { requiredSupportGroups: info.requiredSupportGroups } : {}),
    coverClearable: info.cover.clearable,
    coverQualities: info.cover.qualities,
  };
};

interface FitCandidate {
  readonly id: string;
  readonly def: ItemDef;
  readonly fitQualities: Record<string, number>;
  readonly requiredSupportGroups?: readonly (readonly string[])[] | undefined;
}

const addonSupportsMatch = (
  ctx: VehicleEvalContext,
  fitting: VehicleFittingDef,
  requiredCap: NonNullable<NonNullable<ItemDef['vehicle']>['addon']>['requires'],
): boolean =>
  fitting.supportedBy.length > 0 &&
  fitting.supportedBy.every((supId) => {
    const rest = ctx.restorable.get(supId);
    return Boolean(rest?.parts.some((p) => ctx.registry.items.get(p)?.vehicle?.capabilities.includes(requiredCap)));
  });

const isCompatibleMountItem = (params: {
  readonly ctx: VehicleEvalContext;
  readonly fitting: VehicleFittingDef;
  readonly mount: string;
  readonly candId: string;
  readonly withoutSources: ReadonlySet<string> | undefined;
}): ItemDef | undefined => {
  const { ctx, fitting, mount, candId, withoutSources } = params;
  const { registry } = ctx;
  if (isAblated(withoutSources, 'item', candId) || partNeedsLiftingGear(registry, candId)) {
    return undefined;
  }
  const candDef = registry.items.get(candId);
  const veh = candDef?.vehicle;
  if (!(candDef && veh && veh.mount === mount)) {
    return undefined;
  }
  if (!(fitting.service || (veh.addon && veh.service))) {
    return undefined;
  }
  if (veh.addon && !addonSupportsMatch(ctx, fitting, veh.addon.requires)) {
    return undefined;
  }
  return candDef;
};

const collectRestoredSiteParts = (
  ctx: VehicleEvalContext,
  fitting: VehicleFittingDef,
  quals: Record<string, number>,
): string[] => {
  if (!fitting.site) {
    return [];
  }
  const siteParts = new Set<string>();
  for (const supId of fitting.supportedBy) {
    const rest = ctx.restorable.get(supId)!;
    for (const p of rest.parts) {
      if (standsIn(ctx.registry, fitting.site, p)) {
        siteParts.add(p);
        if (!rest.canStayPresent) {
          mergeQualities(quals, rest.qualities);
        }
      }
    }
  }
  return [...siteParts].sort(compareCodeUnits);
};

const buildDeduplicatedSupportGroups = (
  analysis: DrawAnalysis,
  restorable: ReadonlyMap<string, RestorableState>,
  missingSupports: ReadonlySet<string>,
  ownSiteParts: readonly string[] | undefined,
): (readonly string[])[] => {
  const groups: (readonly string[])[] = [];
  const seenGroupKeys = new Set<string>();
  const addGroup = (parts: readonly string[]): void => {
    const key = parts.join('\0');
    if (!seenGroupKeys.has(key)) {
      seenGroupKeys.add(key);
      groups.push(parts);
    }
  };
  for (const ancFitting of analysis.fittings) {
    if (!missingSupports.has(ancFitting.id)) {
      continue;
    }
    const anc = restorable.get(ancFitting.id)!;
    addGroup(anc.parts);
    if (anc.ownSiteParts) {
      addGroup(anc.ownSiteParts);
    }
  }
  if (ownSiteParts) {
    addGroup(ownSiteParts);
  }
  return groups;
};

const resolveSupportRestoration = (
  ctx: VehicleEvalContext,
  fitting: VehicleFittingDef,
): {
  readonly available: boolean;
  readonly staying: boolean;
  readonly missingSupports: ReadonlySet<string>;
  readonly ownSiteParts?: readonly string[] | undefined;
  readonly requiredSupportGroups: readonly (readonly string[])[];
  readonly qualities: Record<string, number>;
} => {
  const { registry, analysis, restorable } = ctx;
  const supportsCanStay =
    fitting.supportedBy.length === 0 || canAbsenceCoexistWithKept(analysis, [], fitting.supportedBy);
  const siteProviderStays = hasQualifyingSiteProvider(registry, analysis, fitting);
  if (supportsCanStay && siteProviderStays) {
    return { available: true, staying: true, missingSupports: new Set(), requiredSupportGroups: [], qualities: {} };
  }
  if (!fitting.supportedBy.every((id) => restorable.has(id))) {
    return { available: false, staying: false, missingSupports: new Set(), requiredSupportGroups: [], qualities: {} };
  }
  const missingSupports = new Set<string>();
  const quals: Record<string, number> = {};
  for (const supId of fitting.supportedBy) {
    const rest = restorable.get(supId)!;
    if (!rest.canStayPresent) {
      missingSupports.add(supId);
      for (const ancId of rest.missingSupports) {
        missingSupports.add(ancId);
      }
      mergeQualities(quals, rest.qualities);
    }
  }
  let ownSiteParts: readonly string[] | undefined;
  if (fitting.site && !siteProviderStays) {
    const siteParts = collectRestoredSiteParts(ctx, fitting, quals);
    if (siteParts.length === 0) {
      return {
        available: false,
        staying: false,
        missingSupports: new Set(),
        requiredSupportGroups: [],
        qualities: {},
      };
    }
    ownSiteParts = siteParts;
  }
  const groups = buildDeduplicatedSupportGroups(analysis, restorable, missingSupports, ownSiteParts);
  return {
    available: true,
    staying: false,
    missingSupports,
    ownSiteParts,
    requiredSupportGroups: groups,
    qualities: quals,
  };
};

const tryRestoreMissingFitting = (
  ctx: VehicleEvalContext,
  fitting: VehicleFittingDef,
  sortedItemIds: readonly string[],
  withoutSources: ReadonlySet<string> | undefined,
): RestorableState | undefined => {
  const service = fittingServiceOf(ctx.registry, fitting);
  if (!service?.mount) {
    return undefined;
  }
  const sup = resolveSupportRestoration(ctx, fitting);
  if (!sup.available) {
    return undefined;
  }
  const cover = coverClearanceForAccess(ctx, fitting.id, sup.staying ? fitting.supportedBy : []);
  if (!cover.clearable) {
    return undefined;
  }
  const parts = sortedItemIds.filter(
    (candId) => isCompatibleMountItem({ ctx, fitting, mount: service.mount!, candId, withoutSources }) !== undefined,
  );
  if (parts.length === 0) {
    return undefined;
  }
  const quals: Record<string, number> = { ...service.qualities };
  mergeQualities(quals, cover.qualities);
  mergeQualities(quals, sup.qualities);
  return {
    canStayPresent: false,
    parts,
    ownSiteParts: sup.ownSiteParts,
    missingSupports: sup.missingSupports,
    supportGroups: sup.requiredSupportGroups,
    qualities: quals,
  };
};

const computeRestorableFittings = (ctx: VehicleEvalContext, withoutSources: ReadonlySet<string> | undefined): void => {
  const { registry, analysis, restorable } = ctx;
  for (const fitting of analysis.fittings) {
    if (canAbsenceCoexistWithKept(analysis, [], [fitting.id])) {
      restorable.set(fitting.id, {
        canStayPresent: true,
        parts: [fitting.part],
        missingSupports: new Set(),
        supportGroups: [],
        qualities: {},
      });
    }
  }
  const sortedItemIds = [...registry.items.keys()].sort(compareCodeUnits);
  let changed = true;
  while (changed) {
    changed = false;
    for (const fitting of analysis.fittings) {
      if (restorable.has(fitting.id)) {
        continue;
      }
      const next = tryRestoreMissingFitting(ctx, fitting, sortedItemIds, withoutSources);
      if (next) {
        restorable.set(fitting.id, next);
        changed = true;
      }
    }
  }
};

const buildCandidateFitQualities = (params: {
  readonly fitting: VehicleFittingDef;
  readonly candDef: ItemDef;
  readonly mountCover: { readonly qualities: Record<string, number> };
  readonly removal: RemovalPlan;
  readonly canBeAbsentWithSupports: boolean;
  readonly supportQualities: Readonly<Record<string, number>>;
}): Record<string, number> => {
  const { fitting, candDef, mountCover, removal, canBeAbsentWithSupports, supportQualities } = params;
  const fitQualities: Record<string, number> = {
    ...(fitting.service ? fitting.service.qualities : (candDef.vehicle?.service?.qualities ?? {})),
  };
  mergeQualities(fitQualities, mountCover.qualities);
  mergeQualities(fitQualities, supportQualities);
  if (!canBeAbsentWithSupports) {
    mergeQualities(fitQualities, removal.qualities);
  }
  return fitQualities;
};

const hasQualifyingSiteProvider = (registry: Registry, analysis: DrawAnalysis, fitting: VehicleFittingDef): boolean => {
  const { site } = fitting;
  if (!site) {
    return true;
  }
  return fitting.supportedBy.some((supId) => {
    const support = analysis.byId.get(supId);
    return (
      support !== undefined &&
      standsIn(registry, site, support.part) &&
      canAbsenceCoexistWithKept(analysis, [], [support.id])
    );
  });
};

const canMountBeAbsent = (
  analysis: DrawAnalysis,
  fitting: VehicleFittingDef,
  sup: ReturnType<typeof resolveSupportRestoration>,
): boolean =>
  !(analysis.byId.has(fitting.id) && sup.staying) ||
  analysis.handRemoved.has(fitting.id) ||
  canAbsenceCoexistWithKept(analysis, [fitting.id], fitting.supportedBy);

const collectCompatibleFitCandidates = (params: {
  readonly ctx: VehicleEvalContext;
  readonly acc: VehicleAccumulator;
  readonly fitting: VehicleFittingDef;
  readonly removal: RemovalPlan;
  readonly mountCover: { readonly clearable: boolean; readonly qualities: Record<string, number> };
  readonly sup: ReturnType<typeof resolveSupportRestoration>;
}): FitCandidate[] => {
  const { ctx, acc, fitting, removal, mountCover, sup } = params;
  const { registry, analysis } = ctx;
  const service = fittingServiceOf(registry, fitting);
  if (!(service?.mount && mountCover.clearable && sup.available)) {
    return [];
  }
  const canBeAbsentWithSupports = canMountBeAbsent(analysis, fitting, sup);
  if (!(canBeAbsentWithSupports || removal.removable)) {
    return [];
  }
  const out: FitCandidate[] = [];
  for (const candId of [...registry.items.keys()].sort(compareCodeUnits)) {
    const candDef = isCompatibleMountItem({
      ctx,
      fitting,
      mount: service.mount,
      candId,
      withoutSources: acc.withoutSources,
    });
    if (!candDef) {
      continue;
    }
    const fitQualities = buildCandidateFitQualities({
      fitting,
      candDef,
      mountCover,
      removal,
      canBeAbsentWithSupports,
      supportQualities: sup.qualities,
    });
    out.push({
      id: candId,
      def: candDef,
      fitQualities,
      ...(sup.requiredSupportGroups.length > 0 ? { requiredSupportGroups: sup.requiredSupportGroups } : {}),
    });
  }
  return out;
};

const emitPlayerFittedTankHost = (params: {
  readonly acc: VehicleAccumulator;
  readonly fittingId: string;
  readonly cand: FitCandidate;
  readonly filler: FillerAccessInfo;
  readonly removalAfterFit: {
    readonly reusableAfterFit: boolean;
    readonly removeQualities: Readonly<Record<string, number>>;
  };
}): void => {
  const { acc, fittingId, cand, filler, removalAfterFit } = params;
  const { vessel } = cand.def;
  if (!vessel) {
    return;
  }
  const base = {
    itemType: cand.id,
    accepts: vessel.accepts,
    playerFitted: true,
    reusableAfterFit: removalAfterFit.reusableAfterFit,
    removeQualities: removalAfterFit.removeQualities,
    fitQualities: cand.fitQualities,
    ...(cand.requiredSupportGroups?.length ? { requiredSupportGroups: cand.requiredSupportGroups } : {}),
  };
  if (filler.accessible) {
    acc.out.fittedTanks.push({
      ...base,
      id: `${acc.specKey}:${fittingId}:fit:${cand.id}`,
      fillerQualities: filler.qualities,
    });
    return;
  }
  filler.restoreRoutes.forEach((route, idx) => {
    acc.out.fittedTanks.push({
      ...base,
      id: `${acc.specKey}:${fittingId}:fit:${cand.id}:fr${idx}`,
      fillerQualities: route.qualities,
      fillerRestorePartGroups: route.partGroups,
    });
  });
};

const recordVehicleTank = (
  acc: VehicleAccumulator,
  fitting: VehicleFittingDef,
  info: {
    readonly vessel: NonNullable<ItemDef['vessel']>;
    readonly tankFuel: TankFuelState;
    readonly canStayPresent: boolean;
    readonly removableOpId: string | undefined;
    readonly fittableQuals: Record<string, number> | undefined;
    readonly requiredSupportGroups?: readonly (readonly string[])[] | undefined;
    readonly filler: FillerAccessInfo;
  },
): void => {
  const { vessel, tankFuel, canStayPresent, removableOpId, fittableQuals, requiredSupportGroups, filler } = info;
  const initialLiquids = canStayPresent ? tankInitialLiquids(tankFuel) : [];
  for (const entry of initialLiquids) {
    addLiquidToBounds(acc.bounds, entry.liquid, mulCount(acc.count, entry.maxVolume), false);
    acc.out.operations.push({
      id: `vehicleEngineBurn:${acc.specKey}:${fitting.id}:${entry.liquid}`,
      kind: 'liquidBurn',
      origin: { section: 'vehicleBlueprints', id: acc.blueprint.id, path: `vehicleBlueprints:${acc.blueprint.id}` },
      source: `vehicle:${acc.blueprint.id}`,
      requires: [{ kind: 'vehicleEngine', vehicle: acc.specKey, fuel: entry.liquid }],
      consumes: [{ alternatives: [{ stock: liquidStock(entry.liquid), amount: ONE_RAT }] }],
      mints: [],
      transitions: [],
      empties: [{ vessel: fitting.part, credit: ONE_RAT }],
      awards: [],
      wholeRunEmptySpec: { vessel: fitting.part, liquid: entry.liquid, consumesLiquid: true },
    });
    if (!tankFuel.mayStartDry && entry.minVolume > 0) {
      acc.out.vesselsNeedingEmptyRow.add(fitting.part);
      const key = `${fitting.part}:${entry.liquid}`;
      const minRat: Rational = { num: BigInt(Math.round(entry.minVolume)), den: 1n };
      const prev = acc.out.minVesselFill.get(key);
      if (!prev || minRat.num * prev.den < prev.num * minRat.den) {
        acc.out.minVesselFill.set(key, minRat);
      }
    }
  }
  if (canStayPresent) {
    if (filler.accessible) {
      acc.out.fittedTanks.push({
        id: `${acc.specKey}:${fitting.id}`,
        itemType: fitting.part,
        accepts: vessel.accepts,
        excludeRemovalOp: removableOpId,
        initialLiquids: initialLiquids.map((e) => e.liquid),
        fillerQualities: filler.qualities,
      });
    } else {
      filler.restoreRoutes.forEach((route, idx) => {
        acc.out.fittedTanks.push({
          id: `${acc.specKey}:${fitting.id}:fr${idx}`,
          itemType: fitting.part,
          accepts: vessel.accepts,
          excludeRemovalOp: removableOpId,
          initialLiquids: initialLiquids.map((e) => e.liquid),
          fillerQualities: route.qualities,
          fillerRestorePartGroups: route.partGroups,
        });
      });
    }
  }
  acc.tanks.push({
    fittingId: fitting.id,
    part: fitting.part,
    accepts: vessel.accepts,
    canStayPresent,
    initialFuels: initialLiquids.map(({ liquid, maxVolume }) => ({ liquid, maxVolume })),
    hasAccessibleFiller: filler.accessible,
    fillerCoverQualities: filler.qualities,
    ...(filler.restoreRoutes.length > 0 ? { fillerRestoreRoutes: filler.restoreRoutes } : {}),
    fittableQualities: fittableQuals,
    ...(requiredSupportGroups?.length ? { requiredSupportGroups } : {}),
  });
};

const maybeEmitPartRemoveOp = (
  ctx: VehicleEvalContext,
  acc: VehicleAccumulator,
  fitting: VehicleFittingDef,
  info: {
    readonly def: ItemDef;
    readonly removal: RemovalPlan;
    readonly isTank: boolean;
    readonly tankFuel: TankFuelState | undefined;
    readonly chargeInit: { readonly initialMicrojoules: number; readonly capacityMicrojoules: number } | undefined;
  },
): string | undefined => {
  if (!info.removal.removable || isAblated(acc.withoutSources, 'item', fitting.part)) {
    return undefined;
  }
  const maxCharge = info.chargeInit
    ? info.chargeInit.initialMicrojoules
    : (info.def.igniter?.capacity ?? info.def.consumable?.capacity);
  const tankLiquids = info.isTank ? tankInitialLiquids(info.tankFuel) : [];
  const unlocksDrawableLiquids = tankLiquids.length > 0 ? tankLiquids.map((e) => e.liquid) : undefined;
  const condRange = fittingConditionRange(ctx.spec, ctx.analysis.state, fitting.id, ctx.analysis.named.has(fitting.id));
  const repairEffects = itemRepairOpportunityEffects(ctx.registry, fitting.part, condRange[0]);
  const nonTankInit = info.isTank ? undefined : info.def.vessel?.initialContents;
  const nonTankLiquidMints: OperationMint[] =
    nonTankInit?.kind === 'filled' && nonTankInit.volumeMicrolitres > 0
      ? [
          {
            stock: liquidStock(nonTankInit.liquid),
            amount: { num: BigInt(Math.round(nonTankInit.volumeMicrolitres)), den: 1n },
          },
        ]
      : [];
  const fittedChildMints = mintFactoryFittedChildren({
    registry: ctx.registry,
    itemId: fitting.part,
    instances: 1n,
    fittedIndex: ctx.fittedIndex,
    withoutSources: acc.withoutSources,
  });
  const op = buildPartRemoveOp({
    specKey: acc.specKey,
    fitting,
    blueprintId: acc.blueprint.id,
    qualities: info.removal.qualities,
    maxCondition: condRange[1],
    mayBeEmpty: info.isTank ? (info.tankFuel?.mayStartDry ?? true) : info.def.vessel?.initialContents.kind !== 'filled',
    maxCharge,
    extraMints: [...fittedChildMints, ...nonTankLiquidMints, ...repairEffects.mints],
    unlocksDrawableLiquids,
    unlocksUnboundedRepairOpps: repairEffects.unlocksUnbounded,
  });
  acc.out.operations.push(op);
  acc.out.vehiclePartStocks.set(`vehiclePart:${acc.specKey}:${fitting.id}`, {
    stock: vehiclePartStock(acc.specKey, fitting.id),
    count: acc.count,
  });
  return op.id;
};

const buildMountSinkDescriptor = (params: {
  readonly ctx: VehicleEvalContext;
  readonly fitting: VehicleFittingDef;
  readonly removal: { readonly removable: boolean; readonly qualities: Record<string, number> };
  readonly cover: { readonly clearable: boolean; readonly qualities: Record<string, number> };
  readonly sup: ReturnType<typeof resolveSupportRestoration>;
  readonly withoutSources: ReadonlySet<string> | undefined;
}): VehicleMountSinkDescriptor | undefined => {
  const { ctx, fitting, removal, cover, sup, withoutSources } = params;
  const { analysis, registry } = ctx;
  if (!fitting.service?.mount) {
    return undefined;
  }
  const canBeAbsentWithSupports = canMountBeAbsent(analysis, fitting, sup);
  const fitQualities: Record<string, number> = { ...fitting.service.qualities };
  mergeQualities(fitQualities, cover.qualities);
  mergeQualities(fitQualities, sup.qualities);
  const compatibleItems = new Set<string>();
  for (const candId of registry.items.keys()) {
    if (isCompatibleMountItem({ ctx, fitting, mount: fitting.service.mount, candId, withoutSources }) !== undefined) {
      compatibleItems.add(candId);
    }
  }
  const directSupportGroups = sup.staying
    ? undefined
    : fitting.supportedBy
        .filter((supId) => !ctx.restorable.get(supId)?.canStayPresent)
        .map((supId) => ctx.restorable.get(supId)?.parts ?? []);
  return {
    fittingId: fitting.id,
    mount: fitting.service.mount,
    canBeAbsentWithSupports,
    supportsCanStay: sup.staying,
    siteProviderAvailable: sup.available,
    ...(sup.requiredSupportGroups.length > 0 ? { requiredSupportGroups: sup.requiredSupportGroups } : {}),
    removable: removal.removable,
    removeQualities: removal.qualities,
    fitQualities,
    coverClearable: cover.clearable,
    compatibleItems,
    ...(directSupportGroups && directSupportGroups.length > 0 ? { directSupportGroups } : {}),
  };
};

const recordSingleReplacementCandidate = (params: {
  readonly ctx: VehicleEvalContext;
  readonly acc: VehicleAccumulator;
  readonly fitting: VehicleFittingDef;
  readonly cand: FitCandidate;
  readonly mountCover: { readonly clearable: boolean; readonly qualities: Record<string, number> };
  readonly filler: FillerAccessInfo;
}): void => {
  const { ctx, acc, fitting, cand, mountCover, filler } = params;
  const veh = cand.def.vehicle;
  if (!veh) {
    return;
  }
  const supField = cand.requiredSupportGroups?.length ? { requiredSupportGroups: cand.requiredSupportGroups } : {};
  if (veh.engine) {
    acc.engines.push({
      fittingId: fitting.id,
      part: cand.id,
      fuel: veh.engine.fuel,
      startMicrojoules: startMicrojoules(veh.engine),
      canStayPresent: false,
      fittableQualities: cand.fitQualities,
      ...supField,
    });
  }
  if (veh.capabilities.includes('seat')) {
    acc.seats.push({
      fittingId: fitting.id,
      part: cand.id,
      canStayPresent: false,
      fittableQualities: cand.fitQualities,
      ...supField,
    });
  }
  if (veh.capabilities.includes('battery')) {
    const cap = batteryCapacityMicrojoules(ctx.registry, cand.id);
    if (cap !== undefined) {
      acc.batteries.push(
        buildBatteryDescriptor(ctx, fitting, {
          part: cand.id,
          canStayPresent: false,
          batteryInit: { initialMicrojoules: 0, capacityMicrojoules: cap },
          removableOpId: undefined,
          cover: mountCover,
          fittableQuals: cand.fitQualities,
          requiredSupportGroups: cand.requiredSupportGroups,
        }),
      );
    }
  }
  if (cand.def.vessel && veh.capabilities.includes('fuel')) {
    acc.tanks.push({
      fittingId: fitting.id,
      part: cand.id,
      accepts: cand.def.vessel.accepts,
      canStayPresent: false,
      initialFuels: [],
      hasAccessibleFiller: filler.accessible,
      fillerCoverQualities: filler.qualities,
      ...(filler.restoreRoutes.length > 0 ? { fillerRestoreRoutes: filler.restoreRoutes } : {}),
      fittableQualities: cand.fitQualities,
      ...supField,
    });
  }
};

const recordReplacementCandidates = (params: {
  readonly ctx: VehicleEvalContext;
  readonly acc: VehicleAccumulator;
  readonly fitting: VehicleFittingDef;
  readonly candidates: readonly FitCandidate[];
  readonly mountCover: { readonly clearable: boolean; readonly qualities: Record<string, number> };
  readonly filler: FillerAccessInfo;
}): void => {
  const { ctx, acc, fitting, candidates, mountCover, filler } = params;
  for (const cand of candidates) {
    const isOrig = cand.id === fitting.part;
    const isCandTank = Boolean(cand.def.vessel && cand.def.vehicle?.capabilities.includes('fuel'));
    if (isCandTank) {
      const rem = removalAfterFitInfo(ctx, fitting, cand.id, mountCover);
      emitPlayerFittedTankHost({ acc, fittingId: fitting.id, cand, filler, removalAfterFit: rem });
      if (rem.reusableAfterFit) {
        acc.playerFittedTanks.push({ fittingId: fitting.id, cand, removeQualities: rem.removeQualities });
      }
    }
    if (!isOrig) {
      recordSingleReplacementCandidate({ ctx, acc, fitting, cand, mountCover, filler });
    }
  }
};

const emitPlayerFittedTankBurnOps = (acc: VehicleAccumulator): void => {
  for (const entry of acc.playerFittedTanks) {
    const { fittingId, cand, removeQualities } = entry;
    const { vessel } = cand.def;
    if (!vessel) {
      continue;
    }
    const fuels = new Set<string>();
    for (const eng of acc.engines) {
      if ((eng.fittingId !== fittingId || eng.part === cand.id) && vesselAccepts(vessel, eng.fuel)) {
        fuels.add(eng.fuel);
      }
    }
    if (fuels.size === 0) {
      continue;
    }
    const burnQuals: Record<string, number> = { ...cand.fitQualities };
    mergeQualities(burnQuals, removeQualities);
    const qualReqs: AtomicRequirement[] = Object.entries(burnQuals).map(([quality, level]) => ({
      kind: 'quality',
      quality,
      level,
    }));
    const supportReqs: Requirement[] = (cand.requiredSupportGroups ?? []).map((parts) => ({
      anyOf: parts.map((type): AtomicRequirement => ({ kind: 'present', type })),
    }));
    for (const fuel of [...fuels].sort(compareCodeUnits)) {
      acc.out.operations.push({
        id: `vehicleEngineBurnFit:${acc.specKey}:${fittingId}:${cand.id}:${fuel}`,
        kind: 'liquidBurn',
        origin: { section: 'vehicleBlueprints', id: acc.blueprint.id, path: `vehicleBlueprints:${acc.blueprint.id}` },
        source: `vehicle:${acc.blueprint.id}`,
        requires: [
          { kind: 'vehicleEngine', vehicle: acc.specKey, fuel },
          { kind: 'present', type: cand.id },
          ...qualReqs,
          ...supportReqs,
        ],
        consumes: [{ alternatives: [{ stock: liquidStock(fuel), amount: ONE_RAT }] }],
        mints: [],
        transitions: [],
        empties: [{ vessel: cand.id, credit: ONE_RAT }],
        awards: [],
        wholeRunEmptySpec: { vessel: cand.id, liquid: fuel, consumesLiquid: true },
      });
    }
  }
};

const recordOriginalFittingRoles = (params: {
  readonly ctx: VehicleEvalContext;
  readonly acc: VehicleAccumulator;
  readonly fitting: VehicleFittingDef;
  readonly def: ItemDef;
  readonly canStayPresent: boolean;
  readonly mountCover: { readonly clearable: boolean; readonly qualities: Record<string, number> };
  readonly origFit: FitCandidate | undefined;
  readonly filler: FillerAccessInfo;
  readonly removableOpId: string | undefined;
  readonly isTank: boolean;
  readonly tankFuel: ReturnType<typeof fittingTankInitialFuel> | undefined;
  readonly batteryInit: ReturnType<typeof fittingInitialCharge>;
}): void => {
  const {
    ctx,
    acc,
    fitting,
    def,
    canStayPresent,
    mountCover,
    origFit,
    filler,
    removableOpId,
    isTank,
    tankFuel,
    batteryInit,
  } = params;
  const origFitQuals = origFit?.fitQualities;
  const origSupportGroups = origFit?.requiredSupportGroups;
  const supField = origSupportGroups?.length ? { requiredSupportGroups: origSupportGroups } : {};
  if (def.vehicle?.engine) {
    acc.engines.push({
      fittingId: fitting.id,
      part: fitting.part,
      fuel: def.vehicle.engine.fuel,
      startMicrojoules: startMicrojoules(def.vehicle.engine),
      canStayPresent,
      fittableQualities: origFitQuals,
      ...supField,
    });
  }
  if (def.vehicle?.capabilities.includes('seat')) {
    acc.seats.push({
      fittingId: fitting.id,
      part: fitting.part,
      canStayPresent,
      fittableQualities: origFitQuals,
      ...supField,
    });
  }
  if (batteryInit) {
    acc.batteries.push(
      buildBatteryDescriptor(ctx, fitting, {
        canStayPresent,
        batteryInit,
        removableOpId,
        cover: mountCover,
        fittableQuals: origFitQuals,
        requiredSupportGroups: origSupportGroups,
      }),
    );
  }
  if (isTank && def.vessel && tankFuel) {
    recordVehicleTank(acc, fitting, {
      vessel: def.vessel,
      tankFuel,
      canStayPresent,
      removableOpId,
      fittableQuals: origFitQuals,
      requiredSupportGroups: origSupportGroups,
      filler,
    });
  }
};

const extractVehicleFitting = (ctx: VehicleEvalContext, acc: VehicleAccumulator, fitting: VehicleFittingDef): void => {
  const { registry, analysis } = ctx;
  const def = registry.items.get(fitting.part);
  if (!def) {
    return;
  }
  const canStayPresent = canAbsenceCoexistWithKept(analysis, [], [fitting.id]);
  const removal = analyzeFittingRemoval(ctx, fitting.id, new Set());
  const presentCover = coverClearanceForAccess(ctx, fitting.id);
  const sup = resolveSupportRestoration(ctx, fitting);
  const mountCover = coverClearanceForAccess(ctx, fitting.id, sup.staying ? fitting.supportedBy : []);
  const fitCandidates = collectCompatibleFitCandidates({ ctx, acc, fitting, removal, mountCover, sup });
  const filler = tankFillerAccess(ctx, fitting.id);

  if (canStayPresent && presentCover.clearable) {
    addStowedCargo(ctx, acc.bounds, fitting, {
      count: acc.count,
      state: analysis.state,
      isNamed: analysis.named.has(fitting.id),
      origin: `vehicleBlueprints:${acc.blueprint.id}:${fitting.id}`,
      withoutSources: acc.withoutSources,
    });
  }

  const isTank = Boolean(def.vessel && def.vehicle?.capabilities.includes('fuel'));
  const tankFuel = isTank ? fittingTankInitialFuel(ctx, fitting, acc.engineFuel) : undefined;
  const isBattery = Boolean(def.vehicle?.capabilities.includes('battery'));
  const chargeInit = fittingInitialCharge(ctx, fitting, isBattery);
  const batteryInit = isBattery ? chargeInit : undefined;
  const removableOpId = maybeEmitPartRemoveOp(ctx, acc, fitting, { def, removal, isTank, tankFuel, chargeInit });

  const mountDesc = buildMountSinkDescriptor({
    ctx,
    fitting,
    removal,
    cover: mountCover,
    sup,
    withoutSources: acc.withoutSources,
  });
  if (mountDesc) {
    acc.mounts.push(mountDesc);
  }
  recordOriginalFittingRoles({
    ctx,
    acc,
    fitting,
    def,
    canStayPresent,
    mountCover,
    origFit: fitCandidates.find((c) => c.id === fitting.part),
    filler,
    removableOpId,
    isTank,
    tankFuel,
    batteryInit,
  });
  recordReplacementCandidates({ ctx, acc, fitting, candidates: fitCandidates, mountCover, filler });
};

const NO_REMOVAL: RemovalPlan = { removable: false, qualities: {} };
const OPEN_COVER = { clearable: true, qualities: {} };
const EMPTY_FILLER: FillerAccessInfo = { accessible: false, qualities: {}, restoreRoutes: [] };

const extractEmptySites = (ctx: VehicleEvalContext, acc: VehicleAccumulator): void => {
  for (const site of acc.blueprint.emptySites ?? []) {
    const fitting = { ...site, part: '' } as VehicleFittingDef;
    const sup = resolveSupportRestoration(ctx, fitting);
    const base = { ctx, fitting, removal: NO_REMOVAL, sup };
    const candidates = collectCompatibleFitCandidates({ ...base, acc, mountCover: OPEN_COVER });
    if (sup.available && candidates.length > 0) {
      ctx.restorable.set(site.id, {
        canStayPresent: false,
        parts: candidates.map((c) => c.id),
        ownSiteParts: sup.ownSiteParts,
        missingSupports: sup.missingSupports,
        supportGroups: sup.requiredSupportGroups,
        qualities: mergeQualities({ ...site.service.qualities }, sup.qualities),
      });
    }
    const mountDesc = buildMountSinkDescriptor({ ...base, cover: OPEN_COVER, withoutSources: acc.withoutSources });
    if (mountDesc) {
      acc.mounts.push(mountDesc);
    }
    recordReplacementCandidates({ ctx, acc, fitting, candidates, mountCover: OPEN_COVER, filler: EMPTY_FILLER });
  }
};

const extractOneVehicle = (params: {
  readonly registry: Registry;
  readonly bounds: WorldBounds;
  readonly specKey: string;
  readonly entry: { readonly spec: VehiclePlacementSpec; readonly count: CountBound };
  readonly out: VehicleExtractionOutput;
  readonly fittedIndex: FittedItemIndex;
  readonly withoutSources?: ReadonlySet<string> | undefined;
}): void => {
  const { registry, bounds, specKey, entry, out, fittedIndex, withoutSources } = params;
  const { spec, count } = entry;
  if (count === 0) {
    return;
  }
  const blueprint = registry.vehicleBlueprints.get(spec.blueprint);
  if (!blueprint) {
    return;
  }
  const state = spec.state ? registry.vehicleStates.get(spec.state) : undefined;
  if (state && state.mustTake.length > 0 && keepsAllItMustLose(registry, state, blueprint, spec)) {
    return;
  }
  const handRemoved = fallenWith(blueprint.fittings, spec.removed ?? []);
  const drawInfo = state ? vehicleStateDrawInfo(registry, state, blueprint, spec) : undefined;
  const units = drawInfo?.units ?? [];
  const unitFallen = units.map((u) => fallenWith(blueprint.fittings, [...handRemoved, ...u.fittings]));
  const ctx: VehicleEvalContext = {
    registry,
    spec,
    removalMemo: new Map(),
    restorable: new Map(),
    fittedIndex,
    analysis: {
      fittings: blueprint.fittings,
      byId: new Map(blueprint.fittings.map((f) => [f.id, f])),
      dependentsById: buildDependentsMap(blueprint.fittings),
      state,
      handRemoved,
      named: drawInfo?.named ?? new Set<string>(),
      units,
      unitFallen,
      goneByHand: drawInfo?.goneByHand ?? false,
      surelyGoneSet: state ? surelyGone(registry, state, blueprint, spec) : handRemoved,
    },
  };
  computeRestorableFittings(ctx, withoutSources);
  const engineFuel = blueprint.fittings
    .map(({ part }) => registry.items.get(part)?.vehicle?.engine?.fuel)
    .find((fuel) => fuel !== undefined);
  const acc: VehicleAccumulator = {
    specKey,
    blueprint,
    count,
    engineFuel,
    bounds,
    out,
    withoutSources,
    engines: [],
    seats: [],
    batteries: [],
    tanks: [],
    mounts: [],
    playerFittedTanks: [],
  };
  for (const fitting of blueprint.fittings) {
    extractVehicleFitting(ctx, acc, fitting);
  }
  extractEmptySites(ctx, acc);
  emitPlayerFittedTankBurnOps(acc);
  const restorableFittings = new Map<string, VehicleRestorableFitting>();
  for (const [id, info] of ctx.restorable) {
    if (!info.canStayPresent) {
      restorableFittings.set(id, {
        parts: info.parts,
        supportGroups: info.supportGroups,
        qualities: info.qualities,
      });
    }
  }
  out.vehicleDescriptors.push({
    specKey,
    blueprint: blueprint.id,
    engines: acc.engines,
    seats: acc.seats,
    batteries: acc.batteries,
    tanks: acc.tanks,
    mounts: acc.mounts,
    restorableFittings,
  });
};

export const extractVehicleSources = (
  registry: Registry,
  bounds: WorldBounds,
  withoutSources?: ReadonlySet<string>,
  fittedIndex?: FittedItemIndex,
): VehicleExtractionOutput => {
  const index = fittedIndex ?? createFittedItemIndex(registry);
  const out: VehicleExtractionOutput = {
    operations: [],
    fittedTanks: [],
    vehiclePartStocks: new Map(),
    minVesselFill: new Map(),
    vesselsNeedingEmptyRow: new Set(),
    vehicleDescriptors: [],
  };
  for (const [specKey, entry] of bounds.vehicles) {
    extractOneVehicle({ registry, bounds, specKey, entry, out, fittedIndex: index, withoutSources });
  }
  return out;
};
