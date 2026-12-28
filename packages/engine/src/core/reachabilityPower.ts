// Static evaluation of operational powered stations (`power.ts`, `PowerNetwork.wouldServe` and
// `storageTransfer` integer microjoule rounding), pooled identical non-serviceable finite grids
// preserving distinct residual-state bindings (reporting `MAX_WITNESS_BINDINGS` truncation to
// callers), full execution-delta and conditional-removal variant symmetry checks, efficiency- and
// recharge-aware solar and precharge/finite-generator-surplus-aware battery copy bounds alongside
// incomparable craftable providers with dominating-witness/feasibility-checked truncation reporting,
// concrete dismantlable and load-bearing relays, joint power-source service-part (with minimum
// condition and achievable item-repair ceilings), skill/quality and consumable housing-slot
// accounting, fuelled tool durations (`crafting.ts`, `craftFuel`), charger energy delivery
// (`batteryChargers.ts`), and the lit-heat hook.

import { claimed } from './capabilities.ts';
import { skillEffectLevel } from './character.ts';
import { SECONDS_PER_DAY } from './clock.ts';
import { compareCodeUnits } from './codeUnitOrder.ts';
import type { RecipeDef, Registry } from './content.ts';
import { DAY_PHASES, type DayCycle, type DayPhase, dayPhaseAt } from './dayPhase.ts';
import { housingBlueprint, partFailure } from './housing.ts';
import { isMachine } from './machineWork.ts';
import { POWER_UNITS, type PowerDeviceDef } from './powerContent.ts';
import {
  choicesCompatible,
  type ExclusiveTag,
  mergeExclusiveChoices,
  type StaticReachabilityIndex,
} from './reachabilityIndex.ts';
import type {
  ConditionalBlockerNode,
  LootRollBudget,
  LootRollOption,
  PlacementChoiceGroup,
} from './reachabilityWorld.ts';
import { SKILL_LEVEL_MIN } from './skillLevels.ts';

const EPSILON = 1e-9;
const PRE_UNBLOCK_EPSILON = 1e-6;
const MAX_SOLAR_CYCLES = 200;
const MAX_IDLE_PRECHARGE_CYCLES = 32;
const MAX_POWER_SUBSETS = 8192;
const MAX_PARETO_FRONTIER = 256;
const MICROLITRES_PER_LITRE = 1_000_000;
const MAX_LIQUID_MICROLITRES = 1_000_000_000_000;

export interface StaticPowerNode {
  readonly id: string;
  readonly furniture: string;
  /** Undefined when the placement is unwired (`wired === false`) or the device is `cableOnly`. */
  readonly grid: string | undefined;
  readonly storedShare: number;
  readonly enabledOverride?: boolean | undefined;
  readonly fromCrafted?: true | undefined;
  readonly exclusiveChoices?: readonly ExclusiveTag[] | undefined;
}

export interface PowerWorldSummary {
  readonly nodes: readonly StaticPowerNode[];
  /** Grids with at least one wired placement box that a piece built in play can join. */
  readonly wiredGrids: ReadonlySet<string>;
  readonly wiredGridChoices?: ReadonlyMap<string, readonly ExclusiveTag[]> | undefined;
  readonly exclusiveResourceGroups?: ReadonlyMap<string, PlacementChoiceGroup> | undefined;
  readonly conditionalBlockers?: readonly ConditionalBlockerNode[] | undefined;
}

export interface ExclusiveEmbeddedLiquidSource {
  readonly liquid: string;
  readonly volumeMicrolitres: number;
  readonly exclusiveChoices: readonly ExclusiveTag[];
}

export interface ServicePartRequirement {
  readonly item: string;
  readonly minCondition: number;
}

export interface ConditionUpperBound {
  readonly max: number;
  readonly inclusive: boolean;
}

/**
 * Exact match for runtime `housing.ts`, `partFailure`: `minimum` omitted means strictly above ruin (`> 0`),
 * and half-open `[low, high)` ranges (`maxInclusive = false`) never attain their upper endpoint.
 */
export const conditionMeetsMinimum = (condition: number, minCondition: number, maxInclusive = true): boolean => {
  if (minCondition <= 0) {
    return true;
  }
  if (minCondition <= Number.MIN_VALUE) {
    return maxInclusive ? condition >= Number.MIN_VALUE : condition > 0;
  }
  return maxInclusive ? condition >= minCondition : condition > minCondition;
};

export const formatMinCondition = (minCondition: number): string => {
  if (minCondition <= 0) {
    return '0';
  }
  if (minCondition <= Number.MIN_VALUE) {
    return '>0';
  }
  return Object.is(minCondition, -0) ? '0' : String(minCondition);
};

const thresholdAtMost = (a: number, b: number): boolean => {
  if (a <= 0) {
    return true;
  }
  if (b <= 0) {
    return false;
  }
  if (a <= Number.MIN_VALUE) {
    return true;
  }
  if (b <= Number.MIN_VALUE) {
    return false;
  }
  return a <= b;
};

export const groupPartRequirements = (reqs: readonly ServicePartRequirement[]): Map<string, number[]> => {
  const m = new Map<string, number[]>();
  for (const r of reqs) {
    const list = m.get(r.item);
    if (list) {
      list.push(r.minCondition);
    } else {
      m.set(r.item, [r.minCondition]);
    }
  }
  for (const list of m.values()) {
    list.sort((a, b) => b - a);
  }
  return m;
};

export const partRequirementsSubsumedBy = (
  sub: ReadonlyMap<string, readonly number[]>,
  sup: ReadonlyMap<string, readonly number[]>,
): boolean => {
  for (const [item, subReqs] of sub) {
    const supReqs = sup.get(item);
    if (!supReqs || supReqs.length < subReqs.length) {
      return false;
    }
    for (let i = 0; i < subReqs.length; i += 1) {
      if (!thresholdAtMost(subReqs[i]!, supReqs[i]!)) {
        return false;
      }
    }
  }
  return true;
};

export const serializePartRequirements = (reqs: readonly ServicePartRequirement[]): string =>
  [...reqs]
    .sort((a, b) => compareCodeUnits(a.item, b.item) || b.minCondition - a.minCondition)
    .map((r) => `${r.item}@${formatMinCondition(r.minCondition)}`)
    .join('+');

export interface ConstructedBundleRequest {
  readonly requiredCraftedEntities: readonly string[];
  readonly cablesNeeded: number;
  readonly chosenChoices: readonly ExclusiveTag[];
  readonly neededLiquids: ReadonlySet<string>;
  readonly requiredServiceParts?: readonly string[] | undefined;
  readonly requiredServicePartRequirements?: readonly ServicePartRequirement[] | undefined;
  readonly requiredServiceQualities?: Readonly<Record<string, number>> | undefined;
  readonly requiredSurvivingFurniture?: readonly string[] | undefined;
}

export interface ConstructedBundleResolution {
  readonly feasible: boolean;
  readonly unproven: boolean;
  readonly liquidMaps: readonly ReadonlyMap<string, number>[];
}

export interface PowerEvaluationInput {
  readonly registry: Registry;
  readonly index: StaticReachabilityIndex;
  readonly powerWorld: PowerWorldSummary;
  readonly craftableEntities: ReadonlySet<string>;
  readonly reachableItems: ReadonlySet<string>;
  /** Best attainable condition bound in `[0, 1]` per reachable item (closed `[1, 1]` if pristine; tracks half-open housing bounds). */
  readonly maxItemCondition?: ReadonlyMap<string, ConditionUpperBound> | undefined;
  readonly soleHousingSource?: ReadonlyMap<string, string> | undefined;
  readonly filledLiquids: ReadonlySet<string>;
  /** Marginal accessible volume in microlitres per liquid (`Infinity` when replenishing). */
  readonly liquidVolumeMicrolitres: ReadonlyMap<string, number>;
  /** Non-exclusive deterministic liquid volume (excludes exclusive placement variants & multi-entry loot rolls). */
  readonly directLiquidVolumeMicrolitres?: ReadonlyMap<string, number> | undefined;
  /** Choice-tagged embedded recovered liquids (only usable when compatible with the subset's choices). */
  readonly exclusiveEmbeddedLiquids?: readonly ExclusiveEmbeddedLiquidSource[] | undefined;
  readonly lootRollBudgets?: ReadonlyMap<string, LootRollBudget> | undefined;
  readonly placementChoiceGroups?: ReadonlyMap<string, PlacementChoiceGroup> | undefined;
  readonly skills: ReadonlyMap<string, number>;
  readonly canMeetQualities: (qualities: Readonly<Record<string, number>>) => boolean;
  /** Marginal reachable cable items (`Infinity` when replenishing). */
  readonly cableCount: number;
  /** Non-exclusive deterministic cable items (direct world + finite craftable cables). */
  readonly directCableCount?: number | undefined;
  /** Non-exclusive directly placed cable items (excluding crafted cables). */
  readonly directPlacedCableCount?: number | undefined;
  /** True iff any cable item is craftable or recoverable beyond direct placement. */
  readonly hasCraftableCables?: boolean | undefined;
  /** Liquids that have at least one craftable or freshly recovered filled vessel. */
  readonly craftableVesselLiquids?: ReadonlySet<string> | undefined;
  /** Optional precomputed day-cycle segments (enables simulation-cache reuse across closure waves). */
  readonly segments?: readonly PowerPhaseSegment[] | undefined;
  /** Unconditionally placed block IDs already available at infinite stock (redundant in choice-variant signatures). */
  readonly directPlacedBlocks?: ReadonlySet<string> | undefined;
  /** Joint constructibility and residual liquid solver for crafted entities/cables under committed choices. */
  readonly resolveConstructedBundle?: ((req: ConstructedBundleRequest) => ConstructedBundleResolution) | undefined;
}

export interface PowerWitnessNode {
  readonly id: string;
  readonly furniture: string;
  readonly device: PowerDeviceDef;
  readonly priority: number;
  readonly storedShare: number;
  readonly enabled: boolean;
  readonly fuelLitres: number;
  readonly isMachine: boolean;
  readonly isCharger: boolean;
  readonly canProduce: boolean;
}

export interface PowerWitnessHelperPool {
  readonly takeCount: number;
  readonly chosenMemberIds: readonly string[];
  readonly candidateMembers: readonly (readonly PowerWitnessNode[])[];
  readonly candidateTargetIds?: readonly string[] | undefined;
}

export interface PowerWitnessServiceNode {
  readonly nodeId: string;
  readonly furniture: string;
  readonly parts: readonly string[];
  readonly partRequirements: readonly ServicePartRequirement[];
  readonly qualities: Readonly<Record<string, number>>;
  readonly skills: Readonly<Record<string, number>>;
}

export interface PowerGridWitness {
  readonly id: string;
  readonly targetId: string;
  readonly targetFurniture: string;
  readonly isMachine: boolean;
  readonly isCharger: boolean;
  readonly nodes: readonly PowerWitnessNode[];
  readonly helperPools: readonly PowerWitnessHelperPool[];
  readonly cablesNeeded: number;
  readonly exclusiveChoices: readonly ExclusiveTag[];
  readonly requiredCraftedEntities: readonly string[];
  readonly requiredServiceNodes: readonly PowerWitnessServiceNode[];
  readonly requiredServiceParts: readonly string[];
  readonly requiredServicePartRequirements: readonly ServicePartRequirement[];
  readonly requiredServiceQualities: Readonly<Record<string, number>>;
  readonly tankLiquids: readonly string[];
  readonly maxCoverGameSeconds: number;
  readonly isUnconditionalInfinite: boolean;
  readonly isZeroPowerResourceInfinite: boolean;
}

export interface PowerEvaluation {
  /** Machine furniture types that `PowerNetwork.wouldServe` admits on a live component. */
  readonly operationalMachines: ReadonlySet<string>;
  /** Charger furniture types that `PowerNetwork.wouldServe` admits on a live component. */
  readonly operationalChargers: ReadonlySet<string>;
  /** Maximum continuous game-second cover per served consumer furniture type (`Infinity` only if self-sustaining). */
  readonly maxCoverGameSecondsByFurniture: ReadonlyMap<string, number>;
  /** Non-dominated concrete power grid witnesses per operational consumer furniture type. */
  readonly witnessesByFurniture?: ReadonlyMap<string, readonly PowerGridWitness[]> | undefined;
  /** Consumer furniture types whose subset search, joint liquid frontier or simulation hit a bound before proving `Infinity`. */
  readonly unprovenTargets: ReadonlySet<string>;
}

/**
 * Operational heat hook for lit heat sources (Slice 5 wires stove/firepit/kiln/forge fuel and ignition here).
 */
export const heatAvailable = (level: number): boolean => level <= 0;

export interface PowerPhaseSegment {
  readonly phase: DayPhase;
  readonly durationGameSeconds: number;
}

const mergeBoundariesToSegments = (
  boundaries: readonly { readonly atGameSeconds: number; readonly phase: DayPhase }[],
): PowerPhaseSegment[] => {
  const segments: PowerPhaseSegment[] = [];
  for (let i = 0; i < boundaries.length; i += 1) {
    const start = boundaries[i]!;
    const end = i + 1 < boundaries.length ? boundaries[i + 1]!.atGameSeconds : SECONDS_PER_DAY;
    const durationGameSeconds = end - start.atGameSeconds;
    if (durationGameSeconds <= EPSILON) {
      continue;
    }
    const last = segments.at(-1);
    if (last && last.phase === start.phase) {
      segments[segments.length - 1] = {
        phase: last.phase,
        durationGameSeconds: last.durationGameSeconds + durationGameSeconds,
      };
    } else {
      segments.push({ phase: start.phase, durationGameSeconds });
    }
  }
  return segments;
};

export const buildPowerPhaseSegments = (cycle: DayCycle | undefined): readonly PowerPhaseSegment[] => {
  if (!cycle) {
    const quarter = SECONDS_PER_DAY / DAY_PHASES.length;
    return DAY_PHASES.map((phase) => ({ phase, durationGameSeconds: quarter }));
  }
  const day = dayPhaseAt(cycle, 0);
  const times = [0, day.dawn, day.sunrise, day.sunset, day.nightfall].sort((a, b) => a - b);
  const boundaries: { atGameSeconds: number; phase: DayPhase }[] = [];
  for (const atGameSeconds of times) {
    const { phase } = dayPhaseAt(cycle, atGameSeconds);
    const prev = boundaries.at(-1);
    if (prev && Math.abs(prev.atGameSeconds - atGameSeconds) < EPSILON) {
      prev.phase = phase;
    } else {
      boundaries.push({ atGameSeconds, phase });
    }
  }
  const segments = mergeBoundariesToSegments(boundaries);
  return segments.length > 0 ? segments : [{ phase: 'day', durationGameSeconds: SECONDS_PER_DAY }];
};

const requirementSkillsMet = (
  registry: Registry,
  requiredSkills: Readonly<Record<string, number>>,
  skills: ReadonlyMap<string, number>,
): boolean => {
  for (const [role, level] of Object.entries(requiredSkills)) {
    if (claimed(registry.skills, role) && (skills.get(role) ?? 0) < level) {
      return false;
    }
  }
  return true;
};

interface NodeServiceSpec {
  readonly partPlans: readonly (readonly ServicePartRequirement[])[];
  readonly qualities: Readonly<Record<string, number>>;
  readonly skills: Readonly<Record<string, number>>;
  readonly truncated: boolean;
}

const MAX_NODE_SERVICE_PLANS = 16;

const mergeQualityLevels = (target: Record<string, number>, source: Readonly<Record<string, number>>): void => {
  for (const [k, v] of Object.entries(source)) {
    if (v > (target[k] ?? 0)) {
      target[k] = v;
    }
  }
};

const sortedPartReqsFromGrouped = (m: ReadonlyMap<string, readonly number[]>): ServicePartRequirement[] => {
  const out: ServicePartRequirement[] = [];
  for (const [item, mins] of [...m.entries()].sort((a, b) => compareCodeUnits(a[0], b[0]))) {
    for (const minCondition of mins) {
      out.push({ item, minCondition });
    }
  }
  return out;
};

const pruneDominatedPartPlans = (raw: readonly (readonly ServicePartRequirement[])[]): ServicePartRequirement[][] => {
  const unique = new Map<string, ServicePartRequirement[]>();
  for (const plan of raw) {
    const sorted = [...plan].sort((a, b) => compareCodeUnits(a.item, b.item) || b.minCondition - a.minCondition);
    const key = serializePartRequirements(sorted);
    if (!unique.has(key)) {
      unique.set(key, sorted);
    }
  }
  const ordered = [...unique.values()].sort(
    (a, b) => a.length - b.length || compareCodeUnits(serializePartRequirements(a), serializePartRequirements(b)),
  );
  const kept: { readonly plan: ServicePartRequirement[]; readonly grouped: Map<string, number[]> }[] = [];
  for (const plan of ordered) {
    const grouped = groupPartRequirements(plan);
    const dominated = kept.some((prev) => partRequirementsSubsumedBy(prev.grouped, grouped));
    if (!dominated) {
      kept.push({ plan, grouped });
    }
  }
  return kept.map((k) => k.plan);
};

const addPartReqToGrouped = (
  base: ReadonlyMap<string, readonly number[]>,
  req: ServicePartRequirement,
  mode: 'sum' | 'max',
): Map<string, number[]> => {
  const next = new Map<string, number[]>();
  for (const [k, v] of base) {
    next.set(k, [...v]);
  }
  const cur = next.get(req.item) ?? [];
  if (mode === 'sum') {
    cur.push(req.minCondition);
    cur.sort((a, b) => b - a);
    next.set(req.item, cur);
  } else if (cur.length === 0) {
    next.set(req.item, [req.minCondition]);
  } else {
    cur[0] = Math.max(cur[0]!, req.minCondition);
    next.set(req.item, cur);
  }
  return next;
};

const expandSlotPartStep = (
  plans: readonly Map<string, number[]>[],
  options: readonly ServicePartRequirement[],
  mode: 'sum' | 'max',
): { readonly plans: Map<string, number[]>[]; readonly truncated: boolean } => {
  const nextByKey = new Map<string, Map<string, number[]>>();
  for (const base of plans) {
    for (const partReq of options) {
      const next = addPartReqToGrouped(base, partReq, mode);
      const key = serializePartRequirements(sortedPartReqsFromGrouped(next));
      if (nextByKey.has(key)) {
        continue;
      }
      if (nextByKey.size >= MAX_NODE_SERVICE_PLANS) {
        const pruned = pruneDominatedPartPlans([...nextByKey.values()].map(sortedPartReqsFromGrouped));
        return { plans: pruned.map(groupPartRequirements), truncated: true };
      }
      nextByKey.set(key, next);
    }
  }
  const pruned = pruneDominatedPartPlans([...nextByKey.values()].map(sortedPartReqsFromGrouped));
  return { plans: pruned.map(groupPartRequirements), truncated: false };
};

const combineSlotPartOptions = (
  slotOptions: readonly (readonly ServicePartRequirement[])[],
  mode: 'sum' | 'max',
): { readonly plans: ServicePartRequirement[][]; readonly truncated: boolean } => {
  if (slotOptions.length === 0) {
    return { plans: [[]], truncated: false };
  }
  let plans: Map<string, number[]>[] = [new Map()];
  let truncated = false;
  for (const options of slotOptions) {
    const { plans: nextPlans, truncated: stepTruncated } = expandSlotPartStep(plans, options, mode);
    plans = nextPlans;
    if (stepTruncated) {
      truncated = true;
    }
  }
  return { plans: plans.map(sortedPartReqsFromGrouped), truncated };
};

const combineAlwaysAndSeededPlans = (
  alwaysPlans: readonly (readonly ServicePartRequirement[])[],
  seededPlans: readonly (readonly ServicePartRequirement[])[],
): { readonly plans: ServicePartRequirement[][]; readonly truncated: boolean } => {
  const combined: ServicePartRequirement[][] = [];
  let truncated = false;
  for (const a of alwaysPlans) {
    for (const s of seededPlans) {
      combined.push([...a, ...s].sort((x, y) => compareCodeUnits(x.item, y.item) || y.minCondition - x.minCondition));
      if (combined.length >= MAX_NODE_SERVICE_PLANS * 2) {
        truncated = true;
        break;
      }
    }
    if (truncated) {
      break;
    }
  }
  const pruned = pruneDominatedPartPlans(combined);
  if (pruned.length > MAX_NODE_SERVICE_PLANS) {
    return { plans: pruned.slice(0, MAX_NODE_SERVICE_PLANS), truncated: true };
  }
  return { plans: pruned, truncated };
};

type PartRequirementEntry = NonNullable<
  NonNullable<NonNullable<ReturnType<Registry['furniture']['get']>>['power']>['requires']
>[number];

const collectSlotReplacementParts = (
  input: PowerEvaluationInput,
  furnitureId: string,
  slot: NonNullable<ReturnType<typeof housingBlueprint>>['slots'][number],
  slotReqs: readonly PartRequirementEntry[],
): ServicePartRequirement[] | undefined => {
  if (
    !(
      input.canMeetQualities(slot.service.qualities) &&
      requirementSkillsMet(input.registry, slot.service.skills, input.skills)
    )
  ) {
    return undefined;
  }
  const minCondition = slotReqs.reduce((acc, req) => Math.max(acc, req.minimum ?? Number.MIN_VALUE), 0);
  const valid = slot.accepts
    .filter((part) => {
      const bound = input.maxItemCondition?.get(part);
      return (
        slotReqs.every((req) => req.parts.includes(part)) &&
        input.reachableItems.has(part) &&
        input.soleHousingSource?.get(part) !== furnitureId &&
        conditionMeetsMinimum(bound?.max ?? 1, minCondition, bound?.inclusive ?? true)
      );
    })
    .sort(compareCodeUnits)
    .map((item) => ({ item, minCondition }));
  return valid.length > 0 ? valid : undefined;
};

const groupRequirementsBySlot = (requires: readonly PartRequirementEntry[]): Map<string, PartRequirementEntry[]> => {
  const reqsBySlot = new Map<string, PartRequirementEntry[]>();
  for (const req of requires) {
    const list = reqsBySlot.get(req.slot);
    if (list) {
      list.push(req);
    } else {
      reqsBySlot.set(req.slot, [req]);
    }
  }
  return reqsBySlot;
};

type SlotServiceClassification =
  | { readonly status: 'none' }
  | { readonly status: 'fail' }
  | {
      readonly status: 'always' | 'seeded';
      readonly parts: ServicePartRequirement[];
      readonly qualities: Readonly<Record<string, number>>;
      readonly skills: Readonly<Record<string, number>>;
    };

const classifySlotServiceRequirement = (params: {
  readonly input: PowerEvaluationInput;
  readonly furnitureId: string;
  readonly slot: NonNullable<ReturnType<typeof housingBlueprint>>['slots'][number] | undefined;
  readonly slotReqs: readonly PartRequirementEntry[];
  readonly failureSlots: ReadonlySet<string>;
}): SlotServiceClassification => {
  const { input, furnitureId, slot, slotReqs, failureSlots } = params;
  if (!slot) {
    return { status: 'fail' };
  }
  const initialPasses =
    slot.initial !== undefined &&
    slotReqs.every((req) => !partFailure(req, { type: slot.initial!.item, condition: slot.initial!.condition[0] }));
  const isSeededFailure = initialPasses && failureSlots.has(slot.id);
  const isAlwaysBroken = !initialPasses;
  if (!(isAlwaysBroken || isSeededFailure)) {
    return { status: 'none' };
  }
  const parts = collectSlotReplacementParts(input, furnitureId, slot, slotReqs);
  if (!parts) {
    return { status: 'fail' };
  }
  return {
    status: isAlwaysBroken ? 'always' : 'seeded',
    parts,
    qualities: slot.service.qualities,
    skills: slot.service.skills,
  };
};

/**
 * Non-circular housing requirement check: every always-broken or failure-eligible slot must be replaceable
 * using ALREADY-reachable parts meeting each slot's minimum condition, tools and skills, returning joint part-assignment
 * plans (simultaneous sum for always-broken slots; worst-case elementwise max across mutually-exclusive `failure.among` slots).
 */
const resolveNodeServiceSpec = (
  input: PowerEvaluationInput,
  furnitureId: string,
): { readonly ok: boolean; readonly spec: NodeServiceSpec | undefined } => {
  const requires = input.registry.furniture.get(furnitureId)?.power?.requires;
  if (!requires || requires.length === 0) {
    return { ok: true, spec: undefined };
  }
  const blueprint = housingBlueprint(input.registry, furnitureId);
  if (!blueprint) {
    return { ok: false, spec: undefined };
  }
  const failureSlots = new Set(blueprint.failure?.among ?? []);
  const alwaysBrokenOptions: ServicePartRequirement[][] = [];
  const seededFailureOptions: ServicePartRequirement[][] = [];
  const qualities: Record<string, number> = {};
  const skills: Record<string, number> = {};
  for (const [slotId, slotReqs] of groupRequirementsBySlot(requires)) {
    const slot = blueprint.slots.find(({ id }) => id === slotId);
    const classified = classifySlotServiceRequirement({ input, furnitureId, slot, slotReqs, failureSlots });
    if (classified.status === 'fail') {
      return { ok: false, spec: undefined };
    }
    if (classified.status === 'none') {
      continue;
    }
    mergeQualityLevels(qualities, classified.qualities);
    mergeQualityLevels(skills, classified.skills);
    (classified.status === 'always' ? alwaysBrokenOptions : seededFailureOptions).push(classified.parts);
  }
  if (alwaysBrokenOptions.length === 0 && seededFailureOptions.length === 0) {
    return { ok: true, spec: undefined };
  }
  const alwaysRes = combineSlotPartOptions(alwaysBrokenOptions, 'sum');
  const seededRes = combineSlotPartOptions(seededFailureOptions, 'max');
  const merged = combineAlwaysAndSeededPlans(alwaysRes.plans, seededRes.plans);
  return {
    ok: merged.plans.length > 0,
    spec: {
      partPlans: merged.plans,
      qualities,
      skills,
      truncated: alwaysRes.truncated || seededRes.truncated || merged.truncated,
    },
  };
};

export interface GeneratorHousingRepairPlan {
  readonly partRequirements: readonly ServicePartRequirement[];
  readonly qualities: Readonly<Record<string, number>>;
  readonly skills: Readonly<Record<string, number>>;
}

export interface GeneratorHousingBurnSpec {
  readonly liquid: string;
  readonly capacityMicrolitres: number;
  readonly placedInitialFuelMicrolitres: number;
  readonly canBurnMechanically: boolean;
  readonly burnsWithoutService: boolean;
  readonly repairPlans: readonly GeneratorHousingRepairPlan[] | undefined;
  readonly repairPlansTruncated: boolean;
}

const resolveSlotRepairOptions = (
  slot: NonNullable<ReturnType<typeof housingBlueprint>>['slots'][number],
  slotReqs: readonly PartRequirementEntry[],
  failureSlots: ReadonlySet<string>,
  reachableItems?: ReadonlySet<string>,
):
  | { readonly status: 'ok' }
  | { readonly status: 'impossible' }
  | {
      readonly status: 'needsRepair';
      readonly seeded: boolean;
      readonly validParts: ServicePartRequirement[];
    } => {
  const initialPasses =
    slot.initial !== undefined &&
    slotReqs.every((req) => !partFailure(req, { type: slot.initial!.item, condition: slot.initial!.condition[0] }));
  const isSeededFailure = initialPasses && failureSlots.has(slot.id);
  if (initialPasses && !isSeededFailure) {
    return { status: 'ok' };
  }
  const minCondition = slotReqs.reduce((acc, req) => Math.max(acc, req.minimum ?? Number.MIN_VALUE), 0);
  const validParts = slot.accepts
    .filter(
      (part) =>
        slotReqs.every((req) => req.parts.includes(part)) && (reachableItems === undefined || reachableItems.has(part)),
    )
    .sort(compareCodeUnits)
    .map((item) => ({ item, minCondition }));
  return validParts.length === 0
    ? { status: 'impossible' }
    : { status: 'needsRepair', seeded: initialPasses, validParts };
};

const collectGeneratorHousingRepairPlans = (
  registry: Registry,
  furnitureId: string,
  requires: readonly PartRequirementEntry[],
  reachableItems?: ReadonlySet<string>,
): {
  readonly burnsWithoutService: boolean;
  readonly repairPlans: readonly GeneratorHousingRepairPlan[] | undefined;
  readonly repairPlansTruncated: boolean;
} => {
  const blueprint = housingBlueprint(registry, furnitureId);
  if (!blueprint) {
    return { burnsWithoutService: false, repairPlans: undefined, repairPlansTruncated: false };
  }
  const failureSlots = new Set(blueprint.failure?.among ?? []);
  const alwaysBrokenOptions: ServicePartRequirement[][] = [];
  const seededFailureOptions: ServicePartRequirement[][] = [];
  const qualities: Record<string, number> = {};
  const skills: Record<string, number> = {};
  for (const [slotId, slotReqs] of groupRequirementsBySlot(requires)) {
    const slot = blueprint.slots.find(({ id }) => id === slotId);
    if (!slot) {
      return { burnsWithoutService: false, repairPlans: undefined, repairPlansTruncated: false };
    }
    const resolved = resolveSlotRepairOptions(slot, slotReqs, failureSlots, reachableItems);
    if (resolved.status === 'impossible') {
      return { burnsWithoutService: false, repairPlans: undefined, repairPlansTruncated: false };
    }
    if (resolved.status === 'ok') {
      continue;
    }
    mergeQualityLevels(qualities, slot.service.qualities);
    mergeQualityLevels(skills, slot.service.skills);
    (resolved.seeded ? seededFailureOptions : alwaysBrokenOptions).push(resolved.validParts);
  }
  if (alwaysBrokenOptions.length === 0 && seededFailureOptions.length === 0) {
    return { burnsWithoutService: true, repairPlans: undefined, repairPlansTruncated: false };
  }
  const alwaysRes = combineSlotPartOptions(alwaysBrokenOptions, 'sum');
  const seededRes = combineSlotPartOptions(seededFailureOptions, 'max');
  const merged = combineAlwaysAndSeededPlans(alwaysRes.plans, seededRes.plans);
  return {
    burnsWithoutService: false,
    repairPlans:
      merged.plans.length > 0
        ? merged.plans.map((partRequirements) => ({ partRequirements, qualities, skills }))
        : undefined,
    repairPlansTruncated: alwaysRes.truncated || seededRes.truncated || merged.truncated,
  };
};

/**
 * Resolves a generator furniture type's finite tank room and operational burn/repair prerequisites
 * (`power.ts`, `balance` and `sitePower.ts`, `available`).
 */
export const resolveGeneratorHousingBurnSpec = (
  registry: Registry,
  furnitureId: string,
  reachableItems?: ReadonlySet<string>,
): GeneratorHousingBurnSpec | undefined => {
  const spec = registry.furniture.get(furnitureId)?.power;
  if (!spec) {
    return undefined;
  }
  const device = registry.powerDevices.get(spec.device);
  if (!(device?.kind === 'generator' && device.tank && device.tank.capacityLitres > 0)) {
    return undefined;
  }
  const capacityMicrolitres = Math.floor(device.tank.capacityLitres * MICROLITRES_PER_LITRE);
  const placedInitialFuelMicrolitres = Math.min(
    capacityMicrolitres,
    Math.ceil(Math.max(0, spec.fuelLitres) * MICROLITRES_PER_LITRE),
  );
  const canBurnMechanically = device.burnLitresPerGameHour > 0 && device.outputWatts > 0;
  if (!canBurnMechanically) {
    return {
      liquid: device.tank.liquid,
      capacityMicrolitres,
      placedInitialFuelMicrolitres,
      canBurnMechanically: false,
      burnsWithoutService: false,
      repairPlans: undefined,
      repairPlansTruncated: false,
    };
  }
  const { requires } = spec;
  if (!requires || requires.length === 0) {
    return {
      liquid: device.tank.liquid,
      capacityMicrolitres,
      placedInitialFuelMicrolitres,
      canBurnMechanically: true,
      burnsWithoutService: true,
      repairPlans: undefined,
      repairPlansTruncated: false,
    };
  }
  const housing = collectGeneratorHousingRepairPlans(registry, furnitureId, requires, reachableItems);
  return {
    liquid: device.tank.liquid,
    capacityMicrolitres,
    placedInitialFuelMicrolitres,
    canBurnMechanically: true,
    ...housing,
  };
};

interface ResolvedNode {
  readonly id: string;
  readonly furniture: string;
  readonly device: PowerDeviceDef;
  readonly priority: number;
  readonly storedShare: number;
  readonly enabled: boolean;
  readonly fuelLitres: number;
  readonly socketCount: number;
  readonly isMachine: boolean;
  readonly isCharger: boolean;
  readonly canProduce: boolean;
  readonly fromCrafted: boolean;
  readonly exclusiveChoices: readonly ExclusiveTag[];
  readonly serviceSpec: NodeServiceSpec | undefined;
}

const resolveNodeProduction = (
  input: PowerEvaluationInput,
  furnitureId: string,
  device: PowerDeviceDef,
  fuelLitres: number,
): { readonly canProduce: boolean; readonly serviceSpec: NodeServiceSpec | undefined } => {
  if (device.kind === 'inexhaustible' || device.kind === 'solar') {
    const svc = resolveNodeServiceSpec(input, furnitureId);
    return { canProduce: svc.ok, serviceSpec: svc.ok ? svc.spec : undefined };
  }
  if (device.kind !== 'generator') {
    return { canProduce: false, serviceSpec: undefined };
  }
  const sharedVol = device.tank ? (input.liquidVolumeMicrolitres.get(device.tank.liquid) ?? 0) : 0;
  const hasFuel = fuelLitres > 0 || (device.tank !== undefined && sharedVol > 0);
  if (!hasFuel) {
    return { canProduce: false, serviceSpec: undefined };
  }
  const svc = resolveNodeServiceSpec(input, furnitureId);
  return { canProduce: svc.ok, serviceSpec: svc.ok ? svc.spec : undefined };
};

const resolveNode = (node: StaticPowerNode, input: PowerEvaluationInput): ResolvedNode | undefined => {
  const def = input.registry.furniture.get(node.furniture);
  const spec = def?.power;
  if (!spec) {
    return undefined;
  }
  const device = input.registry.powerDevices.get(spec.device);
  if (!device) {
    return undefined;
  }
  const fuelLitres = node.fromCrafted ? 0 : spec.fuelLitres;
  const prod = resolveNodeProduction(input, node.furniture, device, fuelLitres);
  return {
    id: node.id,
    furniture: node.furniture,
    device,
    priority: device.priority,
    storedShare: node.fromCrafted ? 0 : node.storedShare,
    enabled: node.enabledOverride ?? spec.enabled,
    fuelLitres,
    socketCount: spec.sockets?.length ?? 0,
    isMachine: isMachine(def),
    isCharger: def.charger !== undefined,
    canProduce: prod.canProduce,
    fromCrafted: node.fromCrafted === true,
    exclusiveChoices: node.exclusiveChoices ?? [],
    serviceSpec: prod.serviceSpec,
  };
};

const comparePriority = (a: ResolvedNode, b: ResolvedNode): number =>
  a.priority - b.priority || compareCodeUnits(a.id, b.id);

const isCompetingConsumer = (node: ResolvedNode, targetId: string): boolean =>
  node.device.kind === 'consumer' && node.id !== targetId && !node.isMachine && !node.isCharger && node.enabled;

interface SimCoverOutcome {
  readonly cover: number;
  readonly unproven: boolean;
}

interface BatterySim {
  readonly id: string;
  readonly capacityWh: number;
  readonly chargeEfficiency: number;
  readonly dischargeEfficiency: number;
  storedWh: number;
}

interface GeneratorSim {
  readonly id: string;
  readonly outputWatts: number;
  readonly burnLitresPerSec: number;
  readonly tankLiquid: string | undefined;
  ownFuelLitres: number;
}

interface ComponentSimState {
  readonly inexhaustibleWatts: number;
  readonly solarNodes: readonly Extract<PowerDeviceDef, { kind: 'solar' }>[];
  readonly generators: GeneratorSim[];
  readonly sharedFuelLitres: Map<string, number>;
  readonly batteries: BatterySim[];
  readonly consumers: readonly ResolvedNode[];
  readonly targetIdx: number;
  readonly powered: boolean[];
  readonly restartBlocked: boolean[];
  readonly hasVaryingSolar: boolean;
}

const hasAnyStorage = (batteries: readonly BatterySim[]): boolean => batteries.some((b) => b.storedWh > EPSILON);

const isStorageFull = (batteries: readonly BatterySim[]): boolean =>
  batteries.length > 0 && batteries.every((b) => b.storedWh >= b.capacityWh - EPSILON);

const storageAllowedFor = (restartBlocked: boolean, hasStorage: boolean, storageFull: boolean): boolean =>
  hasStorage && (!restartBlocked || storageFull);

const sameBooleanArray = (a: readonly boolean[], b: readonly boolean[]): boolean => {
  if (a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
};

const restartBlockedKey = (restartBlocked: readonly boolean[]): string => {
  let out = '';
  for (const flag of restartBlocked) {
    out += flag ? '1' : '0';
  }
  return out;
};

/**
 * Exact static mirror of `PowerNetwork.admit` (`packages/engine/src/core/power.ts`):
 * admits requesting consumers in priority order, applying per-consumer `restartBlocked` storage eligibility and
 * updating `powered` and `restartBlocked` in place.
 */
const runAdmit = (
  sim: ComponentSimState,
  supplyWatts: number,
  includeTarget: boolean,
): { readonly remainingWatts: number; readonly targetServed: boolean } => {
  const hasSto = hasAnyStorage(sim.batteries);
  const stoFull = isStorageFull(sim.batteries);
  let remainingWatts = supplyWatts;
  for (let i = 0; i < sim.consumers.length; i += 1) {
    const node = sim.consumers[i]!;
    if (node.device.kind !== 'consumer') {
      continue;
    }
    if (!includeTarget && i === sim.targetIdx) {
      sim.powered[i] = false;
      continue;
    }
    const { demandWatts } = node.device;
    const served = demandWatts <= remainingWatts || storageAllowedFor(sim.restartBlocked[i]!, hasSto, stoFull);
    if (served) {
      remainingWatts -= demandWatts;
      sim.powered[i] = true;
      sim.restartBlocked[i] = false;
    } else {
      sim.powered[i] = false;
      sim.restartBlocked[i] = true;
    }
  }
  return { remainingWatts, targetServed: sim.targetIdx >= 0 && sim.powered[sim.targetIdx] === true };
};

/**
 * Exact static mirror of `PowerNetwork.wouldServe` followed by starting `target`:
 * balances the idle network first so competing consumers carry their exact current `powered` and `restartBlocked`
 * state, verifies `target` is served without preempting any currently powered competing consumer, and commits the
 * resulting active `powered` and `restartBlocked` state when admitted.
 */
const tryStartTargetAtInstant = (
  sim: ComponentSimState,
  supplyWatts: number,
): { readonly ok: boolean; readonly netWatts: number } => {
  if (sim.targetIdx < 0) {
    return { ok: false, netWatts: 0 };
  }
  runAdmit(sim, supplyWatts, false);
  const hasSto = hasAnyStorage(sim.batteries);
  const stoFull = isStorageFull(sim.batteries);
  let remainingWatts = supplyWatts;
  const nextServed = new Array<boolean>(sim.consumers.length).fill(false);
  for (let i = 0; i < sim.consumers.length; i += 1) {
    const node = sim.consumers[i]!;
    if (node.device.kind !== 'consumer') {
      continue;
    }
    const { demandWatts } = node.device;
    if (demandWatts <= remainingWatts || storageAllowedFor(sim.restartBlocked[i]!, hasSto, stoFull)) {
      remainingWatts -= demandWatts;
      nextServed[i] = true;
    }
  }
  if (!nextServed[sim.targetIdx]) {
    return { ok: false, netWatts: 0 };
  }
  for (let i = 0; i < sim.consumers.length; i += 1) {
    if (i !== sim.targetIdx && sim.powered[i] && !nextServed[i]) {
      return { ok: false, netWatts: 0 };
    }
  }
  for (let i = 0; i < sim.consumers.length; i += 1) {
    sim.powered[i] = nextServed[i]!;
    sim.restartBlocked[i] = !nextServed[i]!;
  }
  return { ok: true, netWatts: remainingWatts };
};

const addGeneratorToSim = (
  node: ResolvedNode,
  device: Extract<PowerDeviceDef, { kind: 'generator' }>,
  liquidVolumeMicrolitres: ReadonlyMap<string, number>,
  out: { readonly generators: GeneratorSim[]; readonly sharedFuelLitres: Map<string, number> },
): void => {
  const tankLiquid = device.tank?.liquid;
  if (tankLiquid !== undefined && !out.sharedFuelLitres.has(tankLiquid)) {
    const vol = liquidVolumeMicrolitres.get(tankLiquid) ?? 0;
    out.sharedFuelLitres.set(
      tankLiquid,
      vol === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : vol / MICROLITRES_PER_LITRE,
    );
  }
  out.generators.push({
    id: node.id,
    outputWatts: device.outputWatts,
    burnLitresPerSec: device.burnLitresPerGameHour / 3600,
    tankLiquid,
    ownFuelLitres: node.fuelLitres,
  });
};

const toBatterySim = (node: ResolvedNode): BatterySim => {
  const device = node.device as Extract<PowerDeviceDef, { kind: 'battery' }>;
  return {
    id: node.id,
    capacityWh: device.capacityWh,
    chargeEfficiency: device.chargeEfficiency,
    dischargeEfficiency: device.dischargeEfficiency,
    storedWh: device.capacityWh * Math.max(0, Math.min(1, node.storedShare)),
  };
};

const addProviderNodeToSim = (
  node: ResolvedNode,
  liquidVolumeMicrolitres: ReadonlyMap<string, number>,
  acc: {
    inexhaustibleWatts: number;
    readonly solarNodes: Extract<PowerDeviceDef, { kind: 'solar' }>[];
    readonly generators: GeneratorSim[];
    readonly sharedFuelLitres: Map<string, number>;
    readonly batteryNodes: ResolvedNode[];
  },
): void => {
  if (node.device.kind === 'battery') {
    acc.batteryNodes.push(node);
    return;
  }
  if (!node.canProduce) {
    return;
  }
  if (node.device.kind === 'inexhaustible') {
    acc.inexhaustibleWatts += node.device.outputWatts;
  } else if (node.device.kind === 'solar') {
    acc.solarNodes.push(node.device);
  } else if (node.device.kind === 'generator') {
    addGeneratorToSim(node, node.device, liquidVolumeMicrolitres, acc);
  }
};

const initComponentSimState = (
  componentNodes: readonly ResolvedNode[],
  targetId: string,
  liquidVolumeMicrolitres: ReadonlyMap<string, number>,
): ComponentSimState => {
  const acc = {
    inexhaustibleWatts: 0,
    solarNodes: [] as Extract<PowerDeviceDef, { kind: 'solar' }>[],
    generators: [] as GeneratorSim[],
    sharedFuelLitres: new Map<string, number>(),
    batteryNodes: [] as ResolvedNode[],
  };
  const consumers: ResolvedNode[] = [];

  for (const node of componentNodes) {
    if (node.id === targetId || isCompetingConsumer(node, targetId)) {
      consumers.push(node);
    }
    addProviderNodeToSim(node, liquidVolumeMicrolitres, acc);
  }
  if (consumers.length > 1) {
    consumers.sort(comparePriority);
  }
  if (acc.batteryNodes.length > 1) {
    acc.batteryNodes.sort(comparePriority);
  }
  const batteries = acc.batteryNodes.map(toBatterySim);

  const hasVaryingSolar = acc.solarNodes.some((solar) => {
    const base = solar.outputWatts[DAY_PHASES[0]];
    return DAY_PHASES.some((phase) => solar.outputWatts[phase] !== base);
  });

  return {
    inexhaustibleWatts: acc.inexhaustibleWatts,
    solarNodes: acc.solarNodes,
    generators: acc.generators,
    sharedFuelLitres: acc.sharedFuelLitres,
    batteries,
    consumers,
    targetIdx: consumers.findIndex((c) => c.id === targetId),
    powered: new Array<boolean>(consumers.length).fill(false),
    restartBlocked: new Array<boolean>(consumers.length).fill(false),
    hasVaryingSolar,
  };
};

const cloneSimState = (base: ComponentSimState): ComponentSimState => ({
  ...base,
  generators: base.generators.map((g) => ({ ...g })),
  sharedFuelLitres: new Map(base.sharedFuelLitres),
  batteries: base.batteries.map((b) => ({ ...b })),
  powered: [...base.powered],
  restartBlocked: [...base.restartBlocked],
});

const solarWattsAt = (solarNodes: readonly Extract<PowerDeviceDef, { kind: 'solar' }>[], phase: DayPhase): number => {
  let sum = 0;
  for (const solar of solarNodes) {
    sum += solar.outputWatts[phase];
  }
  return sum;
};

const generatorHasFuel = (gen: GeneratorSim, shared: ReadonlyMap<string, number>): boolean =>
  gen.ownFuelLitres > EPSILON || (gen.tankLiquid !== undefined && (shared.get(gen.tankLiquid) ?? 0) > EPSILON);

const totalStoredWh = (batteries: readonly BatterySim[]): number => {
  let sum = 0;
  for (const bat of batteries) {
    sum += bat.storedWh;
  }
  return sum;
};

const totalCapacityWh = (batteries: readonly BatterySim[]): number => {
  let sum = 0;
  for (const bat of batteries) {
    sum += bat.capacityWh;
  }
  return sum;
};

const willStepFillAllBatteries = (
  batteries: readonly BatterySim[],
  activeBattery: BatterySim,
  rateWhPerSec: number,
  dt: number,
): boolean => {
  if (activeBattery.storedWh + rateWhPerSec * dt < activeBattery.capacityWh - EPSILON) {
    return false;
  }
  return batteries.every((b) => b === activeBattery || b.storedWh >= b.capacityWh - EPSILON);
};

interface IdlePrechargeCandidate {
  readonly sim: ComponentSimState;
  readonly segIdx: number;
  readonly segRemainingGameSeconds: number;
}

const makePreUnblockSnapshot = (
  sim: ComponentSimState,
  activeBattery: BatterySim,
  segIdx: number,
  segRemainingAfter: number,
): IdlePrechargeCandidate => {
  const snap = cloneSimState(sim);
  const idx = sim.batteries.indexOf(activeBattery);
  if (idx >= 0) {
    const bat = snap.batteries[idx]!;
    bat.storedWh = Math.max(0, bat.capacityWh - Math.min(PRE_UNBLOCK_EPSILON, bat.capacityWh * 1e-6));
  }
  return { sim: snap, segIdx, segRemainingGameSeconds: segRemainingAfter };
};

const shouldCapturePreUnblock = (
  sim: ComponentSimState,
  activeBattery: BatterySim,
  rateWhPerSec: number,
  dt: number,
): boolean =>
  sim.restartBlocked.some(Boolean) &&
  !isStorageFull(sim.batteries) &&
  willStepFillAllBatteries(sim.batteries, activeBattery, rateWhPerSec, dt);

const applyIdleBatteryDelta = (
  sim: ComponentSimState,
  activeBattery: BatterySim,
  remainingWatts: number,
  deltaWh: number,
): { readonly hitZero: boolean; readonly hitCeiling: boolean } => {
  if (remainingWatts < 0) {
    const next = Math.max(0, activeBattery.storedWh - deltaWh);
    activeBattery.storedWh = next < EPSILON ? 0 : next;
    return { hitZero: !hasAnyStorage(sim.batteries), hitCeiling: false };
  }
  const next = Math.min(activeBattery.capacityWh, activeBattery.storedWh + deltaWh);
  const full = next >= activeBattery.capacityWh - EPSILON;
  activeBattery.storedWh = full ? activeBattery.capacityWh : next;
  return { hitZero: false, hitCeiling: full };
};

const updateBatteryMaxWhs = (batteries: readonly BatterySim[], maxWhs: number[]): void => {
  for (let i = 0; i < batteries.length; i += 1) {
    if (batteries[i]!.storedWh > maxWhs[i]!) {
      maxWhs[i] = batteries[i]!.storedWh;
    }
  }
};

const advanceIdleBatterySegment = (params: {
  readonly sim: ComponentSimState;
  readonly supplyWatts: number;
  readonly segIdx: number;
  readonly segDurationGameSeconds: number;
  readonly preUnblockCandidates: IdlePrechargeCandidate[];
}): { readonly hitZero: boolean; readonly hitCeiling: boolean; readonly maxWhs: number[] } => {
  const { sim, supplyWatts, segIdx, segDurationGameSeconds, preUnblockCandidates } = params;
  let remainingGameSeconds = segDurationGameSeconds;
  let hitZero = false;
  let hitCeiling = false;
  const maxWhs = sim.batteries.map((b) => b.storedWh);
  const maxSteps = Math.max(32, (sim.batteries.length + sim.consumers.length + 1) * 8);

  for (let stepIdx = 0; stepIdx < maxSteps && remainingGameSeconds > EPSILON; stepIdx += 1) {
    const { remainingWatts } = runAdmit(sim, supplyWatts, false);
    if (Math.abs(remainingWatts) <= EPSILON) {
      break;
    }
    const batStep = computeBatteryStepLimit(sim.batteries, remainingWatts, remainingGameSeconds);
    if (!batStep.activeBattery || batStep.batteryRateWhPerSec <= 0 || batStep.dt <= EPSILON) {
      break;
    }
    if (
      remainingWatts > EPSILON &&
      shouldCapturePreUnblock(sim, batStep.activeBattery, batStep.batteryRateWhPerSec, batStep.dt)
    ) {
      preUnblockCandidates.push(
        makePreUnblockSnapshot(sim, batStep.activeBattery, segIdx, Math.max(0, remainingGameSeconds - batStep.dt)),
      );
    }
    const delta = applyIdleBatteryDelta(
      sim,
      batStep.activeBattery,
      remainingWatts,
      batStep.batteryRateWhPerSec * batStep.dt,
    );
    hitZero = hitZero || delta.hitZero;
    hitCeiling = hitCeiling || delta.hitCeiling;
    updateBatteryMaxWhs(sim.batteries, maxWhs);
    remainingGameSeconds -= batStep.dt;
  }
  return { hitZero, hitCeiling, maxWhs };
};

const runOneIdleSolarCycle = (
  sim: ComponentSimState,
  segments: readonly PowerPhaseSegment[],
  startIdx: number,
  preUnblockCandidates: IdlePrechargeCandidate[],
): { readonly hitZero: boolean; readonly hitCeiling: boolean; readonly maxWhs: number[] } => {
  let hitZero = false;
  let hitCeiling = false;
  const maxWhs = sim.batteries.map((b) => b.storedWh);
  for (let offset = 0; offset < segments.length; offset += 1) {
    const segIdx = (startIdx + offset) % segments.length;
    const seg = segments[segIdx]!;
    const supplyWatts = sim.inexhaustibleWatts + solarWattsAt(sim.solarNodes, seg.phase);
    const res = advanceIdleBatterySegment({
      sim,
      supplyWatts,
      segIdx,
      segDurationGameSeconds: seg.durationGameSeconds,
      preUnblockCandidates,
    });
    hitZero = hitZero || res.hitZero;
    hitCeiling = hitCeiling || res.hitCeiling;
    for (let i = 0; i < sim.batteries.length; i += 1) {
      if (res.maxWhs[i]! > maxWhs[i]!) {
        maxWhs[i] = res.maxWhs[i]!;
      }
    }
  }
  return { hitZero, hitCeiling, maxWhs };
};

const idleLinearSkipCycles = (
  batteries: readonly BatterySim[],
  beforeWhs: readonly number[],
  maxWhs: readonly number[],
): number => {
  let anyClimbing = false;
  let maxSafeSkips = Number.POSITIVE_INFINITY;
  for (let i = 0; i < batteries.length; i += 1) {
    const delta = batteries[i]!.storedWh - beforeWhs[i]!;
    if (delta < -EPSILON) {
      return 0;
    }
    if (delta > EPSILON) {
      anyClimbing = true;
      const room = batteries[i]!.capacityWh - maxWhs[i]!;
      if (room <= EPSILON) {
        return 0;
      }
      maxSafeSkips = Math.min(maxSafeSkips, Math.floor((room - EPSILON) / delta));
    }
  }
  return anyClimbing && Number.isFinite(maxSafeSkips) && maxSafeSkips >= 1 ? maxSafeSkips : 0;
};

const applyIdleLinearSkip = (
  batteries: readonly BatterySim[],
  beforeWhs: readonly number[],
  maxWhs: readonly number[],
): void => {
  const skips = idleLinearSkipCycles(batteries, beforeWhs, maxWhs);
  if (skips < 1) {
    return;
  }
  for (let i = 0; i < batteries.length; i += 1) {
    const delta = batteries[i]!.storedWh - beforeWhs[i]!;
    if (delta > EPSILON) {
      batteries[i]!.storedWh = Math.min(batteries[i]!.capacityWh, batteries[i]!.storedWh + delta * skips);
    }
  }
};

/**
 * Bounded event-driven idle precharge: simulates idle supply (inexhaustible + solar, no generator fuel burned)
 * preserving exact `restartBlocked` transitions, returning both the converged idle state and any peak pre-unblock
 * states captured just before `storageFull` wakes restart-blocked competing loads.
 */
const collectIdleSolarPrechargeCandidates = (
  base: ComponentSimState,
  segments: readonly PowerPhaseSegment[],
  startIdx: number,
): IdlePrechargeCandidate[] => {
  if (base.batteries.length === 0 || (base.inexhaustibleWatts <= EPSILON && base.solarNodes.length === 0)) {
    return [];
  }
  const sim = cloneSimState(base);
  const preUnblockCandidates: IdlePrechargeCandidate[] = [];
  const seenStates = new Set<string>();
  const stateSig = (): string =>
    `${restartBlockedKey(sim.restartBlocked)}|${sim.batteries.map((b) => Math.round(b.storedWh * 1e4)).join(',')}`;
  seenStates.add(stateSig());

  for (let cycle = 0; cycle < MAX_IDLE_PRECHARGE_CYCLES; cycle += 1) {
    const beforeWhs = sim.batteries.map((b) => b.storedWh);
    const beforeBlocked = [...sim.restartBlocked];
    const { hitZero, hitCeiling, maxWhs } = runOneIdleSolarCycle(sim, segments, startIdx, preUnblockCandidates);
    const sig = stateSig();
    if (seenStates.has(sig)) {
      break;
    }
    seenStates.add(sig);
    if (cycle >= 1 && !hitZero && !hitCeiling && sameBooleanArray(sim.restartBlocked, beforeBlocked)) {
      applyIdleLinearSkip(sim.batteries, beforeWhs, maxWhs);
    }
  }

  const out: IdlePrechargeCandidate[] = [];
  if (simBatteriesOrBlocksChanged(sim, base)) {
    out.push({ sim, segIdx: startIdx, segRemainingGameSeconds: segments[startIdx]!.durationGameSeconds });
  }
  if (preUnblockCandidates.length > 0) {
    out.push(preUnblockCandidates.at(-1)!);
  }
  return out;
};

const simBatteriesOrBlocksChanged = (sim: ComponentSimState, base: ComponentSimState): boolean =>
  sim.batteries.some((b, i) => Math.abs(b.storedWh - base.batteries[i]!.storedWh) > EPSILON) ||
  !sameBooleanArray(sim.restartBlocked, base.restartBlocked);

const collectConstantIdlePrechargeCandidates = (base: ComponentSimState): ComponentSimState[] => {
  const constantSupply = base.inexhaustibleWatts + solarWattsAt(base.solarNodes, 'day');
  if (base.batteries.length === 0 || constantSupply <= EPSILON) {
    return [];
  }
  const sim = cloneSimState(base);
  const preUnblock: IdlePrechargeCandidate[] = [];
  const maxSteps = Math.max(32, (sim.batteries.length + sim.consumers.length + 1) * 8);
  for (let stepIdx = 0; stepIdx < maxSteps; stepIdx += 1) {
    const { remainingWatts } = runAdmit(sim, constantSupply, false);
    if (remainingWatts <= EPSILON) {
      break;
    }
    const batStep = computeBatteryStepLimit(sim.batteries, remainingWatts, Number.POSITIVE_INFINITY);
    if (!batStep.activeBattery || batStep.batteryRateWhPerSec <= 0 || !Number.isFinite(batStep.dt)) {
      break;
    }
    if (shouldCapturePreUnblock(sim, batStep.activeBattery, batStep.batteryRateWhPerSec, batStep.dt)) {
      preUnblock.push(makePreUnblockSnapshot(sim, batStep.activeBattery, 0, 0));
    }
    batStep.activeBattery.storedWh = batStep.activeBattery.capacityWh;
    if (isStorageFull(sim.batteries)) {
      runAdmit(sim, constantSupply, false);
      break;
    }
  }
  const out: ComponentSimState[] = [];
  if (simBatteriesOrBlocksChanged(sim, base)) {
    out.push(sim);
  }
  if (preUnblock.length > 0) {
    out.push(preUnblock.at(-1)!.sim);
  }
  return out;
};

interface StepLimit {
  readonly dt: number;
  readonly activeGenerators: readonly GeneratorSim[];
  readonly sharedBurnRates: ReadonlyMap<string, number>;
  readonly activeBattery: BatterySim | undefined;
  readonly batteryRateWhPerSec: number;
}

const computeGeneratorStepLimit = (
  sim: ComponentSimState,
  maxDt: number,
): {
  readonly dt: number;
  readonly activeGenerators: readonly GeneratorSim[];
  readonly sharedBurnRates: ReadonlyMap<string, number>;
} => {
  let dt = maxDt;
  const activeGenerators: GeneratorSim[] = [];
  const sharedBurnRates = new Map<string, number>();

  for (const gen of sim.generators) {
    if (!generatorHasFuel(gen, sim.sharedFuelLitres)) {
      continue;
    }
    activeGenerators.push(gen);
    if (gen.burnLitresPerSec <= 0) {
      continue;
    }
    if (gen.ownFuelLitres > EPSILON) {
      dt = Math.min(dt, gen.ownFuelLitres / gen.burnLitresPerSec);
    } else if (gen.tankLiquid !== undefined) {
      sharedBurnRates.set(gen.tankLiquid, (sharedBurnRates.get(gen.tankLiquid) ?? 0) + gen.burnLitresPerSec);
    }
  }
  for (const [liquid, rate] of sharedBurnRates) {
    dt = Math.min(dt, (sim.sharedFuelLitres.get(liquid) ?? 0) / rate);
  }
  return { dt, activeGenerators, sharedBurnRates };
};

const MICROJ_PER_MS_TO_WH_PER_SEC = POWER_UNITS.amount / POWER_UNITS.gameMillisecondsPerGameSecond;

const floorDivInt = (dividend: number, divisor: number): number => {
  if (Number.isSafeInteger(dividend) && Number.isSafeInteger(divisor)) {
    const q = Math.floor(dividend / divisor);
    if (q * divisor > dividend) {
      return q - 1;
    }
    return (q + 1) * divisor <= dividend ? q + 1 : q;
  }
  return Number(BigInt(Math.round(dividend)) / BigInt(Math.round(divisor)));
};

const ceilDivInt = (dividend: number, divisor: number): number => {
  if (Number.isSafeInteger(dividend) && Number.isSafeInteger(divisor)) {
    return -floorDivInt(-dividend, divisor);
  }
  const a = BigInt(Math.round(dividend));
  const b = BigInt(Math.round(divisor));
  return Number((a + b - 1n) / b);
};

/** Exact runtime mirror of `power.ts`, `storageTransfer` integer µJ/ms rate rounding. */
const roundedBatteryRateWhPerSec = (
  netWatts: number,
  chargeEfficiency: number,
  dischargeEfficiency: number,
): number => {
  const remainingMicroJPerMs = Math.round(Math.abs(netWatts) * POWER_UNITS.rate);
  if (remainingMicroJPerMs <= 0) {
    return 0;
  }
  if (netWatts > 0) {
    const chargePpm = Math.round(chargeEfficiency * POWER_UNITS.efficiency);
    const product = remainingMicroJPerMs * chargePpm;
    const perGameMs = Number.isSafeInteger(product)
      ? floorDivInt(product, POWER_UNITS.efficiency)
      : Number((BigInt(remainingMicroJPerMs) * BigInt(chargePpm)) / BigInt(POWER_UNITS.efficiency));
    return perGameMs > 0 ? perGameMs / MICROJ_PER_MS_TO_WH_PER_SEC : 0;
  }
  const dischargePpm = Math.round(dischargeEfficiency * POWER_UNITS.efficiency);
  if (dischargePpm <= 0) {
    return 0;
  }
  const product = remainingMicroJPerMs * POWER_UNITS.efficiency;
  const perGameMs = Number.isSafeInteger(product)
    ? ceilDivInt(product, dischargePpm)
    : Number(
        (BigInt(remainingMicroJPerMs) * BigInt(POWER_UNITS.efficiency) + BigInt(dischargePpm) - 1n) /
          BigInt(dischargePpm),
      );
  return perGameMs / MICROJ_PER_MS_TO_WH_PER_SEC;
};

const computeBatteryStepLimit = (
  batteries: readonly BatterySim[],
  netWatts: number,
  maxDt: number,
): { readonly dt: number; readonly activeBattery: BatterySim | undefined; readonly batteryRateWhPerSec: number } => {
  if (netWatts < -EPSILON) {
    const activeBattery = batteries.find((b) => b.storedWh > EPSILON);
    if (!activeBattery) {
      return { dt: maxDt, activeBattery: undefined, batteryRateWhPerSec: 0 };
    }
    const batteryRateWhPerSec = roundedBatteryRateWhPerSec(
      netWatts,
      activeBattery.chargeEfficiency,
      activeBattery.dischargeEfficiency,
    );
    if (batteryRateWhPerSec <= 0) {
      return { dt: maxDt, activeBattery: undefined, batteryRateWhPerSec: 0 };
    }
    return { dt: Math.min(maxDt, activeBattery.storedWh / batteryRateWhPerSec), activeBattery, batteryRateWhPerSec };
  }
  if (netWatts > EPSILON) {
    const activeBattery = batteries.find((b) => b.storedWh < b.capacityWh - EPSILON);
    if (!activeBattery) {
      return { dt: maxDt, activeBattery: undefined, batteryRateWhPerSec: 0 };
    }
    const batteryRateWhPerSec = roundedBatteryRateWhPerSec(
      netWatts,
      activeBattery.chargeEfficiency,
      activeBattery.dischargeEfficiency,
    );
    if (batteryRateWhPerSec <= 0) {
      return { dt: maxDt, activeBattery: undefined, batteryRateWhPerSec: 0 };
    }
    return {
      dt: Math.min(maxDt, (activeBattery.capacityWh - activeBattery.storedWh) / batteryRateWhPerSec),
      activeBattery,
      batteryRateWhPerSec,
    };
  }
  return { dt: maxDt, activeBattery: undefined, batteryRateWhPerSec: 0 };
};

const computeStepLimit = (sim: ComponentSimState, netWatts: number, maxDt: number): StepLimit => {
  const genStep = computeGeneratorStepLimit(sim, maxDt);
  const batStep = computeBatteryStepLimit(sim.batteries, netWatts, genStep.dt);
  return {
    dt: batStep.dt,
    activeGenerators: genStep.activeGenerators,
    sharedBurnRates: genStep.sharedBurnRates,
    activeBattery: batStep.activeBattery,
    batteryRateWhPerSec: batStep.batteryRateWhPerSec,
  };
};

const burnGeneratorFuel = (sim: ComponentSimState, step: StepLimit): void => {
  const { dt, activeGenerators, sharedBurnRates } = step;
  for (const gen of activeGenerators) {
    if (gen.burnLitresPerSec <= 0 || gen.ownFuelLitres <= EPSILON || gen.ownFuelLitres === Number.POSITIVE_INFINITY) {
      continue;
    }
    const next = Math.max(0, gen.ownFuelLitres - gen.burnLitresPerSec * dt);
    gen.ownFuelLitres = next < EPSILON ? 0 : next;
  }
  for (const [liquid, rate] of sharedBurnRates) {
    const avail = sim.sharedFuelLitres.get(liquid) ?? 0;
    if (avail === Number.POSITIVE_INFINITY) {
      continue;
    }
    const next = Math.max(0, avail - rate * dt);
    sim.sharedFuelLitres.set(liquid, next < EPSILON ? 0 : next);
  }
};

const applyStepDelta = (sim: ComponentSimState, step: StepLimit, netWatts: number): boolean => {
  burnGeneratorFuel(sim, step);
  const { dt, activeBattery, batteryRateWhPerSec } = step;
  if (!(activeBattery && batteryRateWhPerSec > 0)) {
    return false;
  }
  if (netWatts < 0) {
    const next = Math.max(0, activeBattery.storedWh - batteryRateWhPerSec * dt);
    activeBattery.storedWh = next < EPSILON ? 0 : next;
    return false;
  }
  activeBattery.storedWh = Math.min(activeBattery.capacityWh, activeBattery.storedWh + batteryRateWhPerSec * dt);
  if (activeBattery.storedWh >= activeBattery.capacityWh - EPSILON) {
    activeBattery.storedWh = activeBattery.capacityWh;
    return true;
  }
  return false;
};

const activeSupplyWatts = (sim: ComponentSimState, phase: DayPhase): number => {
  let supply = sim.inexhaustibleWatts + solarWattsAt(sim.solarNodes, phase);
  for (const gen of sim.generators) {
    if (generatorHasFuel(gen, sim.sharedFuelLitres)) {
      supply += gen.outputWatts;
    }
  }
  return supply;
};

const checkTargetServedAtInstant = (
  sim: ComponentSimState,
  phase: DayPhase,
  isInitialStart: boolean,
): { readonly ok: boolean; readonly netWatts: number } => {
  const supply = activeSupplyWatts(sim, phase);
  if (isInitialStart) {
    return tryStartTargetAtInstant(sim, supply);
  }
  const admitted = runAdmit(sim, supply, true);
  if (!admitted.targetServed) {
    return { ok: false, netWatts: 0 };
  }
  return { ok: true, netWatts: admitted.remainingWatts };
};

interface ConstantPhaseSnapshot {
  readonly elapsedGameSeconds: number;
  readonly genFuels: readonly number[];
  readonly sharedFuels: ReadonlyMap<string, number>;
  readonly batWhs: readonly number[];
  readonly restartBlocked: readonly boolean[];
}

const formatConstantBatteryKey = (b: BatterySim): string => {
  if (b.storedWh <= EPSILON) {
    return '0';
  }
  if (b.storedWh >= b.capacityWh - EPSILON) {
    return 'F';
  }
  return String(Math.round(b.storedWh * 1e6));
};

const constantPhaseCycleKey = (sim: ComponentSimState): string => {
  let activeGens = '';
  for (const gen of sim.generators) {
    activeGens += generatorHasFuel(gen, sim.sharedFuelLitres) ? '1' : '0';
  }
  return `${restartBlockedKey(sim.restartBlocked)}|${activeGens}|${sim.batteries.map(formatConstantBatteryKey).join(',')}`;
};

const checkConstantCycleFastForward = (params: {
  readonly sim: ComponentSimState;
  readonly seenCycles: Map<string, ConstantPhaseSnapshot>;
  readonly elapsedGameSeconds: number;
  readonly maxDurationGameSeconds: number;
}): { readonly infinite: boolean; readonly addedGameSeconds: number } => {
  const { sim, seenCycles, elapsedGameSeconds, maxDurationGameSeconds } = params;
  const key = constantPhaseCycleKey(sim);
  const prev = seenCycles.get(key);
  if (prev) {
    const fast = tryFastForwardConstantCycle({ sim, prev, elapsedGameSeconds, maxDurationGameSeconds });
    if (fast.infinite) {
      return fast;
    }
    if (fast.addedGameSeconds > 0) {
      seenCycles.clear();
      return fast;
    }
  }
  seenCycles.set(key, { elapsedGameSeconds, ...takeCycleSnapshot(sim) });
  return { infinite: false, addedGameSeconds: 0 };
};

const tryFastForwardConstantCycle = (params: {
  readonly sim: ComponentSimState;
  readonly prev: ConstantPhaseSnapshot;
  readonly elapsedGameSeconds: number;
  readonly maxDurationGameSeconds: number;
}): { readonly infinite: boolean; readonly addedGameSeconds: number } => {
  const { sim, prev, elapsedGameSeconds, maxDurationGameSeconds } = params;
  const cycleDt = elapsedGameSeconds - prev.elapsedGameSeconds;
  if (cycleDt <= EPSILON || !sameBooleanArray(sim.restartBlocked, prev.restartBlocked)) {
    return { infinite: false, addedGameSeconds: 0 };
  }
  // Every constant-phase periodic cycle passes through a clamped storage boundary (0 or full),
  // so matching battery charges are exact (`===`) with zero per-cycle drift.
  if (!sim.batteries.every((b, i) => b.storedWh === prev.batWhs[i]!)) {
    return { infinite: false, addedGameSeconds: 0 };
  }
  const { fuelDropped, maxSafeCycles } = findSafeFuelCycles(sim, prev);
  const maxAllowedByBudget = Number.isFinite(maxDurationGameSeconds)
    ? Math.max(0, Math.floor((maxDurationGameSeconds - elapsedGameSeconds - EPSILON) / cycleDt))
    : Number.POSITIVE_INFINITY;
  if (!fuelDropped) {
    if (!Number.isFinite(maxDurationGameSeconds)) {
      return { infinite: true, addedGameSeconds: 0 };
    }
    return { infinite: false, addedGameSeconds: maxAllowedByBudget * cycleDt };
  }
  if (!Number.isFinite(maxSafeCycles) || maxSafeCycles < 1) {
    return { infinite: false, addedGameSeconds: 0 };
  }
  const skip = Math.min(maxSafeCycles, maxAllowedByBudget);
  if (skip < 1) {
    return { infinite: false, addedGameSeconds: 0 };
  }
  applySafeFuelCycles(sim, prev, skip);
  return { infinite: false, addedGameSeconds: skip * cycleDt };
};

type ConstantPhaseStepOutcome =
  | { readonly done: SimCoverOutcome }
  | { readonly done: undefined; readonly nextElapsedGameSeconds: number };

const advanceConstantPhaseStep = (params: {
  readonly sim: ComponentSimState;
  readonly seenCycles: Map<string, ConstantPhaseSnapshot> | undefined;
  readonly elapsedGameSeconds: number;
  readonly maxDurationGameSeconds: number;
}): ConstantPhaseStepOutcome => {
  const { sim, seenCycles, elapsedGameSeconds, maxDurationGameSeconds } = params;
  if (elapsedGameSeconds >= maxDurationGameSeconds - EPSILON) {
    return { done: { cover: maxDurationGameSeconds, unproven: false } };
  }
  const served = checkTargetServedAtInstant(sim, 'day', elapsedGameSeconds === 0);
  if (!served.ok) {
    return { done: { cover: elapsedGameSeconds, unproven: false } };
  }
  if (seenCycles && elapsedGameSeconds > 0) {
    const fast = checkConstantCycleFastForward({ sim, seenCycles, elapsedGameSeconds, maxDurationGameSeconds });
    if (fast.infinite) {
      return { done: { cover: Number.POSITIVE_INFINITY, unproven: false } };
    }
    if (fast.addedGameSeconds > 0) {
      return { done: undefined, nextElapsedGameSeconds: elapsedGameSeconds + fast.addedGameSeconds };
    }
  }
  const step = computeStepLimit(sim, served.netWatts, maxDurationGameSeconds - elapsedGameSeconds);
  if (step.dt === Number.POSITIVE_INFINITY) {
    return { done: { cover: Number.POSITIVE_INFINITY, unproven: false } };
  }
  if (step.dt <= EPSILON) {
    return { done: { cover: elapsedGameSeconds, unproven: false } };
  }
  applyStepDelta(sim, step, served.netWatts);
  return { done: undefined, nextElapsedGameSeconds: elapsedGameSeconds + step.dt };
};

/** Constant-phase fast path when no varying solar device participates in the component. */
const simulateConstantPhaseCover = (
  sim: ComponentSimState,
  maxDurationGameSeconds = Number.POSITIVE_INFINITY,
): SimCoverOutcome => {
  let elapsedGameSeconds = 0;
  const maxIters = Math.max(256, (sim.generators.length + sim.batteries.length + sim.consumers.length + 1) * 16);
  const seenCycles = sim.batteries.length > 0 ? new Map<string, ConstantPhaseSnapshot>() : undefined;
  for (let iter = 0; iter < maxIters; iter += 1) {
    const step = advanceConstantPhaseStep({ sim, seenCycles, elapsedGameSeconds, maxDurationGameSeconds });
    if (step.done) {
      return step.done;
    }
    elapsedGameSeconds = step.nextElapsedGameSeconds;
  }
  return { cover: elapsedGameSeconds, unproven: elapsedGameSeconds < maxDurationGameSeconds - EPSILON };
};

interface CycleSnapshot {
  readonly genFuels: readonly number[];
  readonly sharedFuels: ReadonlyMap<string, number>;
  readonly batWhs: readonly number[];
  readonly restartBlocked: readonly boolean[];
}

const takeCycleSnapshot = (sim: ComponentSimState): CycleSnapshot => ({
  genFuels: sim.generators.map((g) => g.ownFuelLitres),
  sharedFuels: new Map(sim.sharedFuelLitres),
  batWhs: sim.batteries.map((b) => b.storedWh),
  restartBlocked: [...sim.restartBlocked],
});

const findSafeFuelCycles = (
  sim: ComponentSimState,
  before: CycleSnapshot,
): { readonly fuelDropped: boolean; readonly maxSafeCycles: number } => {
  let fuelDropped = false;
  let maxSafeCycles = Number.POSITIVE_INFINITY;
  for (let i = 0; i < sim.generators.length; i += 1) {
    const prev = before.genFuels[i]!;
    const curr = sim.generators[i]!.ownFuelLitres;
    if (prev !== Number.POSITIVE_INFINITY && prev - curr > EPSILON) {
      fuelDropped = true;
      maxSafeCycles = Math.min(maxSafeCycles, Math.floor((curr - EPSILON) / (prev - curr)));
    }
  }
  for (const [liquid, prev] of before.sharedFuels) {
    const curr = sim.sharedFuelLitres.get(liquid) ?? 0;
    if (prev !== Number.POSITIVE_INFINITY && prev - curr > EPSILON) {
      fuelDropped = true;
      maxSafeCycles = Math.min(maxSafeCycles, Math.floor((curr - EPSILON) / (prev - curr)));
    }
  }
  return { fuelDropped, maxSafeCycles };
};

const applySafeFuelCycles = (sim: ComponentSimState, before: CycleSnapshot, cycles: number): void => {
  for (let i = 0; i < sim.generators.length; i += 1) {
    const drop = before.genFuels[i]! - sim.generators[i]!.ownFuelLitres;
    if (drop > EPSILON) {
      sim.generators[i]!.ownFuelLitres = Math.max(0, sim.generators[i]!.ownFuelLitres - drop * cycles);
    }
  }
  for (const [liquid, prev] of before.sharedFuels) {
    const curr = sim.sharedFuelLitres.get(liquid) ?? 0;
    const drop = prev - curr;
    if (drop > EPSILON) {
      sim.sharedFuelLitres.set(liquid, Math.max(0, curr - drop * cycles));
    }
  }
};

const computeMultiBatteryDrainSkip = (
  sim: ComponentSimState,
  before: CycleSnapshot,
  cycleMinBatWhs: readonly number[],
): number => {
  let anyDraining = false;
  let safeCycles = Number.POSITIVE_INFINITY;
  for (let i = 0; i < sim.batteries.length; i += 1) {
    const bat = sim.batteries[i]!;
    const delta = bat.storedWh - before.batWhs[i]!;
    if (delta > EPSILON) {
      return 0;
    }
    if (delta < -EPSILON) {
      if (before.batWhs[i]! >= bat.capacityWh - EPSILON) {
        return 0;
      }
      anyDraining = true;
      safeCycles = Math.min(safeCycles, Math.floor((cycleMinBatWhs[i]! - EPSILON) / -delta));
    }
  }
  return anyDraining && Number.isFinite(safeCycles) && safeCycles >= 1 ? safeCycles : 0;
};

const computeMultiBatteryChargeSkip = (
  sim: ComponentSimState,
  before: CycleSnapshot,
  cycleMinBatWhs: readonly number[],
  cycleMaxBatWhs: readonly number[],
): number => {
  let anyCharging = false;
  let safeCycles = Number.POSITIVE_INFINITY;
  for (let i = 0; i < sim.batteries.length; i += 1) {
    const bat = sim.batteries[i]!;
    const delta = bat.storedWh - before.batWhs[i]!;
    if (delta < -EPSILON) {
      return 0;
    }
    if (delta > EPSILON) {
      if (
        before.batWhs[i]! <= EPSILON ||
        cycleMinBatWhs[i]! <= EPSILON ||
        cycleMaxBatWhs[i]! >= bat.capacityWh - EPSILON
      ) {
        return 0;
      }
      anyCharging = true;
      safeCycles = Math.min(safeCycles, Math.floor((bat.capacityWh - cycleMaxBatWhs[i]! - EPSILON) / delta));
    }
  }
  return anyCharging && Number.isFinite(safeCycles) && safeCycles >= 1 ? safeCycles : 0;
};

const applyMultiBatteryDrainSkip = (
  sim: ComponentSimState,
  before: CycleSnapshot,
  cycleMinBatWhs: readonly number[],
  maxCyclesAllowed: number,
): number => {
  if (sim.batteries.length === 0) {
    return 0;
  }
  const drainCycles = Math.min(computeMultiBatteryDrainSkip(sim, before, cycleMinBatWhs), maxCyclesAllowed);
  if (drainCycles < 1) {
    return 0;
  }
  for (let i = 0; i < sim.batteries.length; i += 1) {
    const drop = before.batWhs[i]! - sim.batteries[i]!.storedWh;
    if (drop > EPSILON) {
      sim.batteries[i]!.storedWh = Math.max(0, sim.batteries[i]!.storedWh - drop * drainCycles);
    }
  }
  return drainCycles * SECONDS_PER_DAY;
};

const applyMultiBatteryChargeSkip = (params: {
  readonly sim: ComponentSimState;
  readonly before: CycleSnapshot;
  readonly cycleMinBatWhs: readonly number[];
  readonly cycleMaxBatWhs: readonly number[];
  readonly maxCyclesAllowed: number;
}): number => {
  const { sim, before, cycleMinBatWhs, cycleMaxBatWhs, maxCyclesAllowed } = params;
  if (sim.batteries.length === 0) {
    return 0;
  }
  const chargeCycles = Math.min(
    computeMultiBatteryChargeSkip(sim, before, cycleMinBatWhs, cycleMaxBatWhs),
    maxCyclesAllowed,
  );
  if (chargeCycles < 1) {
    return 0;
  }
  for (let i = 0; i < sim.batteries.length; i += 1) {
    const gain = sim.batteries[i]!.storedWh - before.batWhs[i]!;
    if (gain > EPSILON) {
      sim.batteries[i]!.storedWh = Math.min(
        sim.batteries[i]!.capacityWh,
        sim.batteries[i]!.storedWh + gain * chargeCycles,
      );
    }
  }
  return chargeCycles * SECONDS_PER_DAY;
};

/**
 * Exact cycle fast-forward:
 * - Self-sustaining `Infinity` requires an exact periodic state: no fuel drop, identical `restartBlocked` mask, and
 *   every individual battery returning to its cycle-start charge (never claiming infinity merely from rising charge,
 *   because reaching full storage can reactivate a restart-blocked competitor).
 * - Fuel fast-forward requires every individual battery periodic and identical `restartBlocked` mask.
 * - Multi-battery net-drain and net-charge fast-forwards skip only cycles that stay strictly interior to `(0, cap)`
 *   with invariant `restartBlocked`, landing directly before the next empty or full-storage boundary.
 */
const tryFastForwardCycle = (params: {
  readonly sim: ComponentSimState;
  readonly before: CycleSnapshot;
  readonly hitCeiling: boolean;
  readonly restartChanged: boolean;
  readonly cycleMinBatWhs: readonly number[];
  readonly cycleMaxBatWhs: readonly number[];
  readonly maxCyclesAllowed: number;
}): { readonly infinite: boolean; readonly addedGameSeconds: number } => {
  const { sim, before, hitCeiling, restartChanged, cycleMinBatWhs, cycleMaxBatWhs, maxCyclesAllowed } = params;
  if (!sameBooleanArray(sim.restartBlocked, before.restartBlocked)) {
    return { infinite: false, addedGameSeconds: 0 };
  }
  const { fuelDropped, maxSafeCycles } = findSafeFuelCycles(sim, before);
  const everyBatteryPeriodic = sim.batteries.every((b, i) => Math.abs(b.storedWh - before.batWhs[i]!) <= EPSILON);
  if (!fuelDropped && everyBatteryPeriodic) {
    return { infinite: true, addedGameSeconds: 0 };
  }
  if (fuelDropped && everyBatteryPeriodic && maxSafeCycles >= 1 && Number.isFinite(maxSafeCycles)) {
    const skip = Math.min(maxSafeCycles, maxCyclesAllowed);
    if (skip >= 1) {
      applySafeFuelCycles(sim, before, skip);
      return { infinite: false, addedGameSeconds: skip * SECONDS_PER_DAY };
    }
  }
  if (!(fuelDropped || hitCeiling || restartChanged)) {
    const drainAdded = applyMultiBatteryDrainSkip(sim, before, cycleMinBatWhs, maxCyclesAllowed);
    if (drainAdded > 0) {
      return { infinite: false, addedGameSeconds: drainAdded };
    }
    const chargeAdded = applyMultiBatteryChargeSkip({
      sim,
      before,
      cycleMinBatWhs,
      cycleMaxBatWhs,
      maxCyclesAllowed,
    });
    if (chargeAdded > 0) {
      return { infinite: false, addedGameSeconds: chargeAdded };
    }
  }
  return { infinite: false, addedGameSeconds: 0 };
};

const recordBatteryWhExtrema = (batteries: readonly BatterySim[], minBatWhs: number[], maxBatWhs: number[]): void => {
  for (let i = 0; i < batteries.length; i += 1) {
    const wh = batteries[i]!.storedWh;
    if (wh < minBatWhs[i]!) {
      minBatWhs[i] = wh;
    }
    if (wh > maxBatWhs[i]!) {
      maxBatWhs[i] = wh;
    }
  }
};

const advanceSolarSegment = (params: {
  readonly sim: ComponentSimState;
  readonly phase: DayPhase;
  readonly segDurationGameSeconds: number;
  readonly startElapsedGameSeconds: number;
  readonly maxDurationGameSeconds: number;
  readonly baselineRestartBlocked?: readonly boolean[] | undefined;
}): {
  readonly elapsedGameSeconds: number;
  readonly stopped: boolean;
  readonly reachedGoal: boolean;
  readonly hitCeiling: boolean;
  readonly restartChanged: boolean;
  readonly minBatWhs: number[];
  readonly maxBatWhs: number[];
} => {
  const {
    sim,
    phase,
    segDurationGameSeconds,
    startElapsedGameSeconds,
    maxDurationGameSeconds,
    baselineRestartBlocked,
  } = params;
  let elapsedGameSeconds = startElapsedGameSeconds;
  let segRemaining = Math.min(segDurationGameSeconds, Math.max(0, maxDurationGameSeconds - elapsedGameSeconds));
  let hitCeiling = false;
  let restartChanged = false;
  const minBatWhs = sim.batteries.map((b) => b.storedWh);
  const maxBatWhs = sim.batteries.map((b) => b.storedWh);
  while (segRemaining > EPSILON) {
    const served = checkTargetServedAtInstant(sim, phase, elapsedGameSeconds === 0);
    if (
      !restartChanged &&
      baselineRestartBlocked !== undefined &&
      !sameBooleanArray(sim.restartBlocked, baselineRestartBlocked)
    ) {
      restartChanged = true;
    }
    if (!served.ok) {
      return {
        elapsedGameSeconds,
        stopped: true,
        reachedGoal: false,
        hitCeiling,
        restartChanged,
        minBatWhs,
        maxBatWhs,
      };
    }
    const step = computeStepLimit(sim, served.netWatts, segRemaining);
    if (step.dt <= EPSILON) {
      return {
        elapsedGameSeconds,
        stopped: true,
        reachedGoal: false,
        hitCeiling,
        restartChanged,
        minBatWhs,
        maxBatWhs,
      };
    }
    hitCeiling = applyStepDelta(sim, step, served.netWatts) || hitCeiling;
    recordBatteryWhExtrema(sim.batteries, minBatWhs, maxBatWhs);
    elapsedGameSeconds += step.dt;
    segRemaining -= step.dt;
  }
  return {
    elapsedGameSeconds,
    stopped: false,
    reachedGoal: elapsedGameSeconds >= maxDurationGameSeconds - EPSILON,
    hitCeiling,
    restartChanged,
    minBatWhs,
    maxBatWhs,
  };
};

const mergeMinWhs = (target: number[], next: readonly number[]): void => {
  for (let i = 0; i < target.length; i += 1) {
    if (next[i]! < target[i]!) {
      target[i] = next[i]!;
    }
  }
};

const mergeMaxWhs = (target: number[], next: readonly number[]): void => {
  for (let i = 0; i < target.length; i += 1) {
    if (next[i]! > target[i]!) {
      target[i] = next[i]!;
    }
  }
};

const runFullSolarCycleSegments = (params: {
  readonly sim: ComponentSimState;
  readonly segments: readonly PowerPhaseSegment[];
  readonly loopStartIdx: number;
  readonly startElapsedGameSeconds: number;
  readonly maxDurationGameSeconds: number;
  readonly baselineRestartBlocked: readonly boolean[];
}): {
  readonly elapsedGameSeconds: number;
  readonly reachedGoal: boolean;
  readonly stopped: boolean;
  readonly hitCeiling: boolean;
  readonly restartChanged: boolean;
  readonly cycleMinBatWhs: number[];
  readonly cycleMaxBatWhs: number[];
} => {
  const { sim, segments, loopStartIdx, maxDurationGameSeconds, baselineRestartBlocked } = params;
  let elapsedGameSeconds = params.startElapsedGameSeconds;
  let hitCeiling = false;
  let restartChanged = false;
  const cycleMinBatWhs = sim.batteries.map((b) => b.storedWh);
  const cycleMaxBatWhs = sim.batteries.map((b) => b.storedWh);
  for (let offset = 0; offset < segments.length; offset += 1) {
    const seg = segments[(loopStartIdx + offset) % segments.length]!;
    const stepRes = advanceSolarSegment({
      sim,
      phase: seg.phase,
      segDurationGameSeconds: seg.durationGameSeconds,
      startElapsedGameSeconds: elapsedGameSeconds,
      maxDurationGameSeconds,
      baselineRestartBlocked,
    });
    ({ elapsedGameSeconds } = stepRes);
    hitCeiling = hitCeiling || stepRes.hitCeiling;
    restartChanged = restartChanged || stepRes.restartChanged;
    mergeMinWhs(cycleMinBatWhs, stepRes.minBatWhs);
    mergeMaxWhs(cycleMaxBatWhs, stepRes.maxBatWhs);
    if (stepRes.reachedGoal || stepRes.stopped) {
      return {
        elapsedGameSeconds,
        reachedGoal: stepRes.reachedGoal,
        stopped: stepRes.stopped,
        hitCeiling,
        restartChanged,
        cycleMinBatWhs,
        cycleMaxBatWhs,
      };
    }
  }
  return {
    elapsedGameSeconds,
    reachedGoal: false,
    stopped: false,
    hitCeiling,
    restartChanged,
    cycleMinBatWhs,
    cycleMaxBatWhs,
  };
};

const runInitialPartialSolarSegment = (params: {
  readonly sim: ComponentSimState;
  readonly segments: readonly PowerPhaseSegment[];
  readonly startIdx: number;
  readonly initialSegRemainingGameSeconds: number | undefined;
  readonly maxDurationGameSeconds: number;
}): {
  readonly done?: SimCoverOutcome;
  readonly elapsedGameSeconds: number;
  readonly loopStartIdx: number;
} => {
  const { sim, segments, startIdx, initialSegRemainingGameSeconds, maxDurationGameSeconds } = params;
  if (
    initialSegRemainingGameSeconds === undefined ||
    initialSegRemainingGameSeconds >= segments[startIdx]!.durationGameSeconds - EPSILON
  ) {
    return { elapsedGameSeconds: 0, loopStartIdx: startIdx };
  }
  const partial = advanceSolarSegment({
    sim,
    phase: segments[startIdx]!.phase,
    segDurationGameSeconds: initialSegRemainingGameSeconds,
    startElapsedGameSeconds: 0,
    maxDurationGameSeconds,
  });
  if (partial.reachedGoal) {
    return {
      done: { cover: maxDurationGameSeconds, unproven: false },
      elapsedGameSeconds: partial.elapsedGameSeconds,
      loopStartIdx: startIdx,
    };
  }
  if (partial.stopped) {
    return {
      done: { cover: partial.elapsedGameSeconds, unproven: false },
      elapsedGameSeconds: partial.elapsedGameSeconds,
      loopStartIdx: startIdx,
    };
  }
  return { elapsedGameSeconds: partial.elapsedGameSeconds, loopStartIdx: (startIdx + 1) % segments.length };
};

const computeMaxCyclesAllowed = (maxDurationGameSeconds: number, elapsedGameSeconds: number): number =>
  Number.isFinite(maxDurationGameSeconds)
    ? Math.max(0, Math.floor((maxDurationGameSeconds - elapsedGameSeconds - EPSILON) / SECONDS_PER_DAY))
    : Number.POSITIVE_INFINITY;

const runSolarLoop = (params: {
  readonly sim: ComponentSimState;
  readonly segments: readonly PowerPhaseSegment[];
  readonly startIdx: number;
  readonly initialSegRemainingGameSeconds?: number | undefined;
  readonly maxDurationGameSeconds?: number | undefined;
}): SimCoverOutcome => {
  const { sim, segments, startIdx } = params;
  const maxDurationGameSeconds = params.maxDurationGameSeconds ?? Number.POSITIVE_INFINITY;
  const init = runInitialPartialSolarSegment({
    sim,
    segments,
    startIdx,
    initialSegRemainingGameSeconds: params.initialSegRemainingGameSeconds,
    maxDurationGameSeconds,
  });
  if (init.done) {
    return init.done;
  }
  let { elapsedGameSeconds } = init;
  const { loopStartIdx } = init;

  for (let cycle = 0; cycle < MAX_SOLAR_CYCLES; cycle += 1) {
    const beforeCycle = takeCycleSnapshot(sim);
    const cyc = runFullSolarCycleSegments({
      sim,
      segments,
      loopStartIdx,
      startElapsedGameSeconds: elapsedGameSeconds,
      maxDurationGameSeconds,
      baselineRestartBlocked: beforeCycle.restartBlocked,
    });
    ({ elapsedGameSeconds } = cyc);
    if (cyc.reachedGoal || cyc.stopped) {
      return { cover: cyc.reachedGoal ? maxDurationGameSeconds : elapsedGameSeconds, unproven: false };
    }
    const fast = tryFastForwardCycle({
      sim,
      before: beforeCycle,
      hitCeiling: cyc.hitCeiling,
      restartChanged: cyc.restartChanged,
      cycleMinBatWhs: cyc.cycleMinBatWhs,
      cycleMaxBatWhs: cyc.cycleMaxBatWhs,
      maxCyclesAllowed: computeMaxCyclesAllowed(maxDurationGameSeconds, elapsedGameSeconds),
    });
    if (fast.infinite) {
      return { cover: maxDurationGameSeconds, unproven: false };
    }
    elapsedGameSeconds += fast.addedGameSeconds;
  }
  return { cover: elapsedGameSeconds, unproven: true };
};

const mergeSimOutcomes = (best: SimCoverOutcome, next: SimCoverOutcome): SimCoverOutcome => {
  if (best.cover === Number.POSITIVE_INFINITY || next.cover === Number.POSITIVE_INFINITY) {
    return { cover: Number.POSITIVE_INFINITY, unproven: false };
  }
  return { cover: Math.max(best.cover, next.cover), unproven: best.unproven || next.unproven };
};

const simulateSolarCoverFrom = (
  base: ComponentSimState,
  segments: readonly PowerPhaseSegment[],
  startIdx: number,
): SimCoverOutcome => {
  let best = runSolarLoop({ sim: cloneSimState(base), segments, startIdx });
  if (best.cover === Number.POSITIVE_INFINITY || base.batteries.length === 0) {
    return best;
  }
  for (const cand of collectIdleSolarPrechargeCandidates(base, segments, startIdx)) {
    const res = runSolarLoop({
      sim: cand.sim,
      segments,
      startIdx: cand.segIdx,
      initialSegRemainingGameSeconds: cand.segRemainingGameSeconds,
    });
    best = mergeSimOutcomes(best, res);
    if (best.cover === Number.POSITIVE_INFINITY) {
      return best;
    }
  }
  return best;
};

const targetConsumerDemandWatts = (sim: ComponentSimState): number => {
  const dev = sim.consumers[sim.targetIdx]?.device;
  return dev?.kind === 'consumer' ? dev.demandWatts : 0;
};

const computeIdealGeneratorPrechargeSeconds = (base: ComponentSimState): number => {
  if (base.batteries.length === 0 || base.generators.length === 0) {
    return 0;
  }
  const probe = cloneSimState(base);
  const supply = activeSupplyWatts(probe, 'day');
  const idle = runAdmit(probe, supply, false);
  if (idle.remainingWatts <= EPSILON) {
    return 0;
  }
  const activeStart = tryStartTargetAtInstant(cloneSimState(probe), supply);
  if (activeStart.ok && activeStart.netWatts >= -EPSILON) {
    return 0;
  }
  const roomWh = totalCapacityWh(probe.batteries) - totalStoredWh(probe.batteries);
  if (roomWh <= EPSILON) {
    return 0;
  }
  const deficitWatts = activeStart.ok ? -activeStart.netWatts : targetConsumerDemandWatts(probe);
  if (deficitWatts <= EPSILON) {
    return 0;
  }
  const idleStep = computeStepLimit(probe, idle.remainingWatts, Number.POSITIVE_INFINITY);
  if (idleStep.dt <= EPSILON || idleStep.batteryRateWhPerSec <= 0) {
    return 0;
  }
  const bat0 = probe.batteries[0]!;
  const chargeRateWhPerSec = idleStep.batteryRateWhPerSec;
  const dischargeRateWhPerSec = roundedBatteryRateWhPerSec(
    -deficitWatts,
    bat0.chargeEfficiency,
    bat0.dischargeEfficiency,
  );
  if (dischargeRateWhPerSec <= 0) {
    return 0;
  }
  const tGen = idleStep.dt;
  const b0 = totalStoredWh(probe.batteries);
  const idealPrecharge =
    tGen === Number.POSITIVE_INFINITY
      ? roomWh / chargeRateWhPerSec
      : (tGen * dischargeRateWhPerSec - b0) / (chargeRateWhPerSec + dischargeRateWhPerSec);
  return Math.max(0, Math.min(tGen, idealPrecharge));
};

const simulatePreUnblockGeneratorSnap = (sim: ComponentSimState, step: StepLimit): SimCoverOutcome => {
  const preUnblockSim = cloneSimState(sim);
  burnGeneratorFuel(preUnblockSim, step);
  const idx = step.activeBattery ? sim.batteries.indexOf(step.activeBattery) : -1;
  if (idx >= 0) {
    const b = preUnblockSim.batteries[idx]!;
    b.storedWh = Math.max(0, b.capacityWh - Math.min(PRE_UNBLOCK_EPSILON, b.capacityWh * 1e-6));
  }
  return simulateConstantPhaseCover(preUnblockSim);
};

const simulateGeneratorPrechargeAttempt = (base: ComponentSimState): SimCoverOutcome => {
  const prechargeGameSeconds = computeIdealGeneratorPrechargeSeconds(base);
  if (prechargeGameSeconds <= EPSILON) {
    return { cover: 0, unproven: false };
  }
  const sim = cloneSimState(base);
  let best: SimCoverOutcome = { cover: 0, unproven: false };
  let remaining = prechargeGameSeconds;
  for (let iter = 0; iter < 64 && remaining > EPSILON; iter += 1) {
    const curSupply = activeSupplyWatts(sim, 'day');
    const curIdle = runAdmit(sim, curSupply, false);
    if (curIdle.remainingWatts <= EPSILON) {
      break;
    }
    const step = computeStepLimit(sim, curIdle.remainingWatts, remaining);
    if (step.dt <= EPSILON) {
      break;
    }
    if (step.activeBattery && shouldCapturePreUnblock(sim, step.activeBattery, step.batteryRateWhPerSec, step.dt)) {
      best = mergeSimOutcomes(best, simulatePreUnblockGeneratorSnap(sim, step));
    }
    applyStepDelta(sim, step, curIdle.remainingWatts);
    remaining -= step.dt;
  }
  return mergeSimOutcomes(best, simulateConstantPhaseCover(sim));
};

/**
 * Evaluates constant-phase cover across direct start, free idle precharge (including pre-unblock peaks),
 * and generator idle precharge.
 */
const simulateConstantWithPrecharge = (base: ComponentSimState): SimCoverOutcome => {
  let best = simulateConstantPhaseCover(cloneSimState(base));
  if (best.cover === Number.POSITIVE_INFINITY) {
    return best;
  }
  for (const pre of collectConstantIdlePrechargeCandidates(base)) {
    best = mergeSimOutcomes(best, simulateConstantPhaseCover(cloneSimState(pre)));
    if (best.cover === Number.POSITIVE_INFINITY) {
      return best;
    }
    best = mergeSimOutcomes(best, simulateGeneratorPrechargeAttempt(pre));
    if (best.cover === Number.POSITIVE_INFINITY) {
      return best;
    }
  }
  best = mergeSimOutcomes(best, simulateGeneratorPrechargeAttempt(base));
  return best;
};

const simCoverCacheBySegments = new WeakMap<readonly PowerPhaseSegment[], Map<string, SimCoverOutcome>>();

const serializeSimCoverKey = (base: ComponentSimState): string => {
  const consumersKey = base.consumers
    .map((c, i) => `${c.device.kind === 'consumer' ? c.device.demandWatts : 0}${i === base.targetIdx ? '*' : ''}`)
    .join(',');
  const solarSum = DAY_PHASES.map((phase) => solarWattsAt(base.solarNodes, phase)).join(',');
  const gensKey = base.generators
    .map((g) => `${g.outputWatts}:${g.burnLitresPerSec}:${g.ownFuelLitres}:${g.tankLiquid ?? ''}`)
    .sort(compareCodeUnits)
    .join(',');
  const sharedKey = [...base.sharedFuelLitres.entries()]
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([liq, vol]) => `${liq}=${vol}`)
    .join(',');
  const batsKey = base.batteries
    .map((b) => `${b.capacityWh}:${b.chargeEfficiency}:${b.dischargeEfficiency}:${b.storedWh}`)
    .join(',');
  return `${base.inexhaustibleWatts}|${base.solarNodes.length > 0 ? 1 : 0}|${base.hasVaryingSolar ? 1 : 0}|${solarSum}|${consumersKey}|${gensKey}|${sharedKey}|${batsKey}`;
};

const componentServeCoverSeconds = (
  componentNodes: readonly ResolvedNode[],
  target: ResolvedNode,
  segments: readonly PowerPhaseSegment[],
  liquidVolumeMicrolitres: ReadonlyMap<string, number>,
): SimCoverOutcome => {
  if (target.device.kind !== 'consumer') {
    return { cover: 0, unproven: false };
  }
  const base = initComponentSimState(componentNodes, target.id, liquidVolumeMicrolitres);
  if (base.targetIdx < 0) {
    return { cover: 0, unproven: false };
  }
  let cache = simCoverCacheBySegments.get(segments);
  if (!cache) {
    cache = new Map();
    simCoverCacheBySegments.set(segments, cache);
  }
  const key = serializeSimCoverKey(base);
  const cached = cache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  let result: SimCoverOutcome;
  if (base.hasVaryingSolar) {
    let best: SimCoverOutcome = { cover: 0, unproven: false };
    for (let startIdx = 0; startIdx < segments.length; startIdx += 1) {
      best = mergeSimOutcomes(best, simulateSolarCoverFrom(base, segments, startIdx));
      if (best.cover === Number.POSITIVE_INFINITY) {
        break;
      }
    }
    result = best;
  } else {
    result = simulateConstantWithPrecharge(base);
  }
  cache.set(key, result);
  return result;
};

export interface PowerWitnessSimInput {
  readonly witness: PowerGridWitness;
  readonly durationGameSeconds: number;
  readonly segments: readonly PowerPhaseSegment[];
  readonly genOwnFuelLitres: ReadonlyMap<string, number>;
  readonly batteryStoredWh: ReadonlyMap<string, number>;
  readonly liquidVolumeMicrolitres: ReadonlyMap<string, number>;
  /** When true (used by finite battery chargers), returns the best achievable cover `<= durationGameSeconds`. */
  readonly allowPartial?: boolean | undefined;
}

export interface PowerWitnessRunResult {
  readonly ok: boolean;
  readonly achievedGameSeconds: number;
  readonly nextGenOwnFuelLitres: Map<string, number>;
  readonly nextBatteryStoredWh: Map<string, number>;
  readonly nextLiquidVolumeMicrolitres: Map<string, number>;
  readonly truncated?: boolean | undefined;
}

export interface PowerWitnessAlternativesResult {
  readonly results: readonly PowerWitnessRunResult[];
  readonly truncated: boolean;
}

const MAX_WITNESS_BINDINGS = 64;

const canonWitnessVal = (v: number): string => {
  if (v === Number.POSITIVE_INFINITY) {
    return 'inf';
  }
  return v <= EPSILON ? '0' : String(Math.round(v * 1e6));
};

const witnessMemberResourceScore = (
  members: readonly PowerWitnessNode[],
  genOwnFuelLitres: ReadonlyMap<string, number>,
  batteryStoredWh: ReadonlyMap<string, number>,
): number => {
  let score = 0;
  for (const node of members) {
    if (node.device.kind === 'generator') {
      const rem = genOwnFuelLitres.get(node.id) ?? node.fuelLitres;
      score += rem === Number.POSITIVE_INFINITY ? 1e12 : rem * 1000;
    } else if (node.device.kind === 'battery') {
      const initWh = node.device.capacityWh * Math.max(0, Math.min(1, node.storedShare));
      score += batteryStoredWh.get(node.id) ?? initWh;
    }
  }
  return score;
};

const witnessMemberStateSignature = (
  members: readonly PowerWitnessNode[],
  genOwnFuelLitres: ReadonlyMap<string, number>,
  batteryStoredWh: ReadonlyMap<string, number>,
): string => {
  const parts: string[] = [];
  for (const node of members) {
    if (node.device.kind === 'generator') {
      const rem = genOwnFuelLitres.get(node.id) ?? node.fuelLitres;
      parts.push(`g:${node.furniture}|${node.priority}|${canonWitnessVal(rem)}`);
    } else if (node.device.kind === 'battery') {
      const initWh = node.device.capacityWh * Math.max(0, Math.min(1, node.storedShare));
      const wh = batteryStoredWh.get(node.id) ?? initWh;
      parts.push(`b:${node.furniture}|${node.priority}|${canonWitnessVal(wh)}`);
    }
  }
  parts.sort(compareCodeUnits);
  return parts.join(',');
};

interface PoolMemberClass {
  readonly indices: number[];
  readonly score: number;
}

const enumeratePoolIndexChoices = (
  pool: PowerWitnessHelperPool,
  genOwnFuelLitres: ReadonlyMap<string, number>,
  batteryStoredWh: ReadonlyMap<string, number>,
): { readonly choices: readonly (readonly number[])[]; readonly truncated: boolean } => {
  const pickedCount = Math.min(pool.takeCount, pool.candidateMembers.length);
  if (pickedCount <= 0) {
    return { choices: [[]], truncated: false };
  }
  const byState = new Map<string, PoolMemberClass>();
  for (let idx = 0; idx < pool.candidateMembers.length; idx += 1) {
    const members = pool.candidateMembers[idx]!;
    const sig = witnessMemberStateSignature(members, genOwnFuelLitres, batteryStoredWh);
    let entry = byState.get(sig);
    if (!entry) {
      entry = {
        indices: [],
        score: witnessMemberResourceScore(members, genOwnFuelLitres, batteryStoredWh),
      };
      byState.set(sig, entry);
    }
    entry.indices.push(idx);
  }
  const classes = [...byState.values()].sort((a, b) => b.score - a.score || a.indices[0]! - b.indices[0]!);
  const out: number[][] = [];
  const chosen: number[] = [];
  const suffixCap = new Array<number>(classes.length + 1).fill(0);
  for (let i = classes.length - 1; i >= 0; i -= 1) {
    suffixCap[i] = classes[i]!.indices.length + suffixCap[i + 1]!;
  }
  let truncated = false;
  const recordLeaf = () => {
    if (out.length >= MAX_WITNESS_BINDINGS) {
      truncated = true;
      return;
    }
    out.push([...chosen]);
  };
  const dfs = (cIdx: number, rem: number) => {
    if (truncated) {
      return;
    }
    if (rem === 0) {
      recordLeaf();
      return;
    }
    if (cIdx >= classes.length || suffixCap[cIdx]! < rem) {
      return;
    }
    const cls = classes[cIdx]!;
    const maxTake = Math.min(cls.indices.length, rem);
    const minTake = Math.max(0, rem - suffixCap[cIdx + 1]!);
    for (let take = maxTake; take >= minTake && !truncated; take -= 1) {
      chosen.push(...cls.indices.slice(0, take));
      dfs(cIdx + 1, rem - take);
      chosen.length -= take;
    }
  };
  dfs(0, pickedCount);
  return { choices: out, truncated };
};

const toResolvedBoundNodes = (
  bound: readonly PowerWitnessNode[],
  genOwnFuelLitres: ReadonlyMap<string, number>,
  batteryStoredWh: ReadonlyMap<string, number>,
): ResolvedNode[] =>
  bound.map((node) => {
    const fuelLitres =
      node.device.kind === 'generator' ? (genOwnFuelLitres.get(node.id) ?? node.fuelLitres) : node.fuelLitres;
    const storedShare =
      node.device.kind === 'battery' && node.device.capacityWh > 0
        ? (batteryStoredWh.get(node.id) ?? node.device.capacityWh * Math.max(0, Math.min(1, node.storedShare))) /
          node.device.capacityWh
        : node.storedShare;
    return {
      ...node,
      fuelLitres,
      storedShare,
      socketCount: 0,
      fromCrafted: false,
      exclusiveChoices: [],
      serviceSpec: undefined,
    };
  });

const buildPoolWitnessBinding = (params: {
  readonly witness: PowerGridWitness;
  readonly selectedPerPool: readonly (readonly number[])[];
  readonly fixedNodes: readonly PowerWitnessNode[];
  readonly genOwnFuelLitres: ReadonlyMap<string, number>;
  readonly batteryStoredWh: ReadonlyMap<string, number>;
}): { readonly nodes: ResolvedNode[]; readonly targetId: string } => {
  const { witness, selectedPerPool, fixedNodes, genOwnFuelLitres, batteryStoredWh } = params;
  const bound: PowerWitnessNode[] = [];
  let effectiveTargetId = witness.targetId;
  for (let i = 0; i < witness.helperPools.length; i += 1) {
    const pool = witness.helperPools[i]!;
    const picked = selectedPerPool[i]!;
    for (const mIdx of picked) {
      bound.push(...pool.candidateMembers[mIdx]!);
    }
    if (pool.candidateTargetIds && picked.length > 0 && pool.chosenMemberIds.includes(witness.targetId)) {
      effectiveTargetId = pool.candidateTargetIds[picked[0]!]!;
    }
  }
  bound.push(...fixedNodes);
  return {
    nodes: toResolvedBoundNodes(bound, genOwnFuelLitres, batteryStoredWh),
    targetId: effectiveTargetId,
  };
};

const enumerateWitnessNodeBindings = (
  witness: PowerGridWitness,
  genOwnFuelLitres: ReadonlyMap<string, number>,
  batteryStoredWh: ReadonlyMap<string, number>,
): {
  readonly bindings: readonly { readonly nodes: ResolvedNode[]; readonly targetId: string }[];
  readonly truncated: boolean;
} => {
  if (witness.helperPools.length === 0) {
    return {
      bindings: [
        {
          nodes: toResolvedBoundNodes(witness.nodes, genOwnFuelLitres, batteryStoredWh),
          targetId: witness.targetId,
        },
      ],
      truncated: false,
    };
  }
  const replacedIds = new Set<string>();
  const perPoolChoices: (readonly (readonly number[])[])[] = [];
  let anyPoolTruncated = false;
  for (const pool of witness.helperPools) {
    for (const id of pool.chosenMemberIds) {
      replacedIds.add(id);
    }
    const poolChoices = enumeratePoolIndexChoices(pool, genOwnFuelLitres, batteryStoredWh);
    perPoolChoices.push(poolChoices.choices);
    if (poolChoices.truncated) {
      anyPoolTruncated = true;
    }
  }
  const fixedNodes = witness.nodes.filter((node) => !replacedIds.has(node.id));
  const out: { readonly nodes: ResolvedNode[]; readonly targetId: string }[] = [];
  const selectedPerPool: (readonly number[])[] = [];
  let combineTruncated = false;
  const combine = (pIdx: number) => {
    if (combineTruncated) {
      return;
    }
    if (pIdx === witness.helperPools.length) {
      if (out.length >= MAX_WITNESS_BINDINGS) {
        combineTruncated = true;
        return;
      }
      out.push(buildPoolWitnessBinding({ witness, selectedPerPool, fixedNodes, genOwnFuelLitres, batteryStoredWh }));
      return;
    }
    for (const choice of perPoolChoices[pIdx]!) {
      selectedPerPool.push(choice);
      combine(pIdx + 1);
      selectedPerPool.pop();
      if (combineTruncated) {
        return;
      }
    }
  };
  combine(0);
  return { bindings: out, truncated: anyPoolTruncated || combineTruncated };
};

const witnessResidualScore = (sim: ComponentSimState): number => {
  let fuelScore = 0;
  for (const gen of sim.generators) {
    fuelScore += gen.ownFuelLitres === Number.POSITIVE_INFINITY ? 1e12 : gen.ownFuelLitres * 1e6;
  }
  for (const vol of sim.sharedFuelLitres.values()) {
    fuelScore += vol === Number.POSITIVE_INFINITY ? 1e12 : vol * 1e6;
  }
  return fuelScore + totalStoredWh(sim.batteries);
};

const extractWitnessRunResult = (
  sim: ComponentSimState,
  achievedGameSeconds: number,
  input: PowerWitnessSimInput,
): PowerWitnessRunResult => {
  const nextGenOwnFuelLitres = new Map(input.genOwnFuelLitres);
  for (const gen of sim.generators) {
    nextGenOwnFuelLitres.set(gen.id, gen.ownFuelLitres <= EPSILON ? 0 : gen.ownFuelLitres);
  }
  const nextBatteryStoredWh = new Map(input.batteryStoredWh);
  for (const bat of sim.batteries) {
    nextBatteryStoredWh.set(bat.id, bat.storedWh <= EPSILON ? 0 : bat.storedWh);
  }
  const nextLiquidVolumeMicrolitres = new Map(input.liquidVolumeMicrolitres);
  for (const [liquid, litres] of sim.sharedFuelLitres) {
    nextLiquidVolumeMicrolitres.set(
      liquid,
      litres === Number.POSITIVE_INFINITY
        ? Number.POSITIVE_INFINITY
        : Math.max(0, Math.floor(litres * MICROLITRES_PER_LITRE)),
    );
  }
  return { ok: true, achievedGameSeconds, nextGenOwnFuelLitres, nextBatteryStoredWh, nextLiquidVolumeMicrolitres };
};

interface WitnessSimChoice {
  readonly sim: ComponentSimState;
  readonly cover: number;
  readonly score: number;
}

const betterWitnessChoice = (
  cur: WitnessSimChoice | undefined,
  cand: WitnessSimChoice,
  durationGameSeconds: number,
  allowPartial: boolean,
): WitnessSimChoice | undefined => {
  const capped = Math.min(durationGameSeconds, cand.cover);
  if (!allowPartial && capped < durationGameSeconds - EPSILON) {
    return cur;
  }
  if (capped <= EPSILON) {
    return cur;
  }
  if (!cur) {
    return { ...cand, cover: capped };
  }
  if (capped > cur.cover + EPSILON) {
    return { ...cand, cover: capped };
  }
  if (Math.abs(capped - cur.cover) <= EPSILON && cand.score > cur.score) {
    return { ...cand, cover: capped };
  }
  return cur;
};

const buildWitnessGeneratorPrechargeState = (
  base: ComponentSimState,
  durationGameSeconds: number,
): ComponentSimState | undefined => {
  if (base.batteries.length === 0 || base.generators.length === 0) {
    return undefined;
  }
  const pre = cloneSimState(base);
  const supply = activeSupplyWatts(pre, 'day');
  const idle = runAdmit(pre, supply, false);
  if (idle.remainingWatts <= EPSILON) {
    return undefined;
  }
  const start = tryStartTargetAtInstant(cloneSimState(pre), supply);
  const deficitWatts = start.ok ? Math.max(0, -start.netWatts) : targetConsumerDemandWatts(pre);
  const bat0 = pre.batteries[0]!;
  if (deficitWatts <= EPSILON || bat0.chargeEfficiency * bat0.dischargeEfficiency <= EPSILON) {
    return undefined;
  }
  const chargeRateWhPerSec = roundedBatteryRateWhPerSec(
    idle.remainingWatts,
    bat0.chargeEfficiency,
    bat0.dischargeEfficiency,
  );
  const dischargeRateWhPerSec = roundedBatteryRateWhPerSec(
    -deficitWatts,
    bat0.chargeEfficiency,
    bat0.dischargeEfficiency,
  );
  if (chargeRateWhPerSec <= 0 || dischargeRateWhPerSec <= 0) {
    return undefined;
  }
  const neededWh = dischargeRateWhPerSec * durationGameSeconds;
  const missingWh = Math.max(0, neededWh - totalStoredWh(pre.batteries));
  let remaining = missingWh / chargeRateWhPerSec;
  for (let iter = 0; iter < 64 && remaining > EPSILON; iter += 1) {
    const curSupply = activeSupplyWatts(pre, 'day');
    const curIdle = runAdmit(pre, curSupply, false);
    if (curIdle.remainingWatts <= EPSILON) {
      break;
    }
    const step = computeStepLimit(pre, curIdle.remainingWatts, remaining);
    if (step.dt <= EPSILON) {
      break;
    }
    applyStepDelta(pre, step, curIdle.remainingWatts);
    remaining -= step.dt;
  }
  return pre;
};

const runWitnessConstantCandidates = (
  base: ComponentSimState,
  durationGameSeconds: number,
  allowPartial: boolean,
): WitnessSimChoice | undefined => {
  const candidates = [cloneSimState(base), ...collectConstantIdlePrechargeCandidates(base)];
  let best: WitnessSimChoice | undefined;
  const tryCand = (cand: ComponentSimState) => {
    const sim = cloneSimState(cand);
    const res = simulateConstantPhaseCover(sim, durationGameSeconds);
    best = betterWitnessChoice(
      best,
      { sim, cover: res.cover, score: witnessResidualScore(sim) },
      durationGameSeconds,
      allowPartial,
    );
  };
  for (const cand of candidates) {
    tryCand(cand);
  }
  if (!best || best.cover < durationGameSeconds - EPSILON) {
    const pre = buildWitnessGeneratorPrechargeState(base, durationGameSeconds);
    if (pre) {
      tryCand(pre);
    }
  }
  return best;
};

const runWitnessSolarCandidates = (
  base: ComponentSimState,
  segments: readonly PowerPhaseSegment[],
  durationGameSeconds: number,
  allowPartial: boolean,
): WitnessSimChoice | undefined => {
  let best: WitnessSimChoice | undefined;
  const tryOne = (sim: ComponentSimState, startIdx: number, initRem?: number) => {
    const res = runSolarLoop({
      sim,
      segments,
      startIdx,
      initialSegRemainingGameSeconds: initRem,
      maxDurationGameSeconds: durationGameSeconds,
    });
    best = betterWitnessChoice(
      best,
      { sim, cover: res.cover, score: witnessResidualScore(sim) },
      durationGameSeconds,
      allowPartial,
    );
  };
  for (let startIdx = 0; startIdx < segments.length; startIdx += 1) {
    tryOne(cloneSimState(base), startIdx);
    for (const cand of collectIdleSolarPrechargeCandidates(base, segments, startIdx)) {
      tryOne(cand.sim, cand.segIdx, cand.segRemainingGameSeconds);
    }
  }
  return best;
};

const witnessRunResultKey = (res: PowerWitnessRunResult): string => {
  const mapPart = (m: ReadonlyMap<string, number>) =>
    [...m.entries()]
      .filter(([, v]) => v > EPSILON)
      .sort(([a], [b]) => compareCodeUnits(a, b))
      .map(([k, v]) => `${k}=${canonWitnessVal(v)}`)
      .join(',');
  return `${canonWitnessVal(res.achievedGameSeconds)}|${mapPart(res.nextGenOwnFuelLitres)}|${mapPart(res.nextBatteryStoredWh)}|${mapPart(res.nextLiquidVolumeMicrolitres)}`;
};

/**
 * Simulates running a concrete `PowerGridWitness` for `durationGameSeconds` across every distinct
 * residual-state equivalence binding of its `helperPools`, preserving incomparable pooled allocations
 * (e.g. packing two short jobs onto one grid to preserve a full sibling grid for a later long job).
 */
export const simulatePowerWitnessAlternativesForDuration = (
  input: PowerWitnessSimInput,
): PowerWitnessAlternativesResult => {
  if (input.durationGameSeconds <= EPSILON) {
    return {
      results: [
        {
          ok: true,
          achievedGameSeconds: 0,
          nextGenOwnFuelLitres: new Map(input.genOwnFuelLitres),
          nextBatteryStoredWh: new Map(input.batteryStoredWh),
          nextLiquidVolumeMicrolitres: new Map(input.liquidVolumeMicrolitres),
        },
      ],
      truncated: false,
    };
  }
  const { bindings, truncated } = enumerateWitnessNodeBindings(
    input.witness,
    input.genOwnFuelLitres,
    input.batteryStoredWh,
  );
  const allowPartial = input.allowPartial === true;
  const results: PowerWitnessRunResult[] = [];
  const seen = new Set<string>();
  for (const { nodes: boundNodes, targetId: boundTargetId } of bindings) {
    const base = initComponentSimState(boundNodes, boundTargetId, input.liquidVolumeMicrolitres);
    if (base.targetIdx < 0) {
      continue;
    }
    const winner = base.hasVaryingSolar
      ? runWitnessSolarCandidates(base, input.segments, input.durationGameSeconds, allowPartial)
      : runWitnessConstantCandidates(base, input.durationGameSeconds, allowPartial);
    if (!winner) {
      continue;
    }
    const res = extractWitnessRunResult(winner.sim, winner.cover, input);
    const key = witnessRunResultKey(res);
    if (!seen.has(key)) {
      seen.add(key);
      results.push(res);
    }
  }
  return { results, truncated };
};

/**
 * Simulates running a concrete `PowerGridWitness` for `durationGameSeconds` against shared finite generator fuel,
 * battery charge and pool liquid stock, returning the best achievable cover across distinct pooled bindings.
 */
export const simulatePowerWitnessForDuration = (input: PowerWitnessSimInput): PowerWitnessRunResult => {
  const { results: alts, truncated } = simulatePowerWitnessAlternativesForDuration(input);
  if (alts.length === 0) {
    return {
      ok: false,
      achievedGameSeconds: 0,
      nextGenOwnFuelLitres: new Map(input.genOwnFuelLitres),
      nextBatteryStoredWh: new Map(input.batteryStoredWh),
      nextLiquidVolumeMicrolitres: new Map(input.liquidVolumeMicrolitres),
      ...(truncated ? { truncated: true } : {}),
    };
  }
  let best = alts[0]!;
  for (let i = 1; i < alts.length; i += 1) {
    if (alts[i]!.achievedGameSeconds > best.achievedGameSeconds + EPSILON) {
      best = alts[i]!;
    }
  }
  return truncated ? { ...best, truncated: true } : best;
};

// ---- Conflict-free component construction & exclusive resource DP ----

interface BuiltComponent {
  readonly id: string;
  readonly nodes: ResolvedNode[];
  readonly wired: boolean;
  readonly exclusiveChoices: readonly ExclusiveTag[];
  socketCount: number;
  hasPowerProvider: boolean;
  hasCompetingConsumer: boolean;
  peakProviderWatts: number;
}

const isPowerProviderKind = (kind: PowerDeviceDef['kind']): boolean =>
  kind === 'generator' || kind === 'solar' || kind === 'inexhaustible' || kind === 'battery';

const nodePeakWatts = (node: ResolvedNode): number => {
  if (!node.canProduce) {
    return node.device.kind === 'battery' ? 0.5 : 0;
  }
  if (node.device.kind === 'inexhaustible' || node.device.kind === 'generator') {
    return node.device.outputWatts;
  }
  if (node.device.kind === 'solar') {
    const { outputWatts } = node.device;
    return Math.max(...DAY_PHASES.map((phase) => outputWatts[phase]));
  }
  return 0;
};

const makeComponent = (
  id: string,
  wired: boolean,
  exclusiveChoices: readonly ExclusiveTag[],
  nodes: readonly ResolvedNode[],
): BuiltComponent => {
  const comp: BuiltComponent = {
    id,
    nodes: [],
    wired,
    exclusiveChoices,
    socketCount: 0,
    hasPowerProvider: false,
    hasCompetingConsumer: false,
    peakProviderWatts: 0,
  };
  for (const resolved of nodes) {
    comp.nodes.push(resolved);
    comp.socketCount += resolved.socketCount;
    comp.peakProviderWatts += nodePeakWatts(resolved);
    if (resolved.device.kind === 'battery' || (isPowerProviderKind(resolved.device.kind) && resolved.canProduce)) {
      comp.hasPowerProvider = true;
    }
    if (resolved.device.kind === 'consumer' && !resolved.isMachine && !resolved.isCharger && resolved.enabled) {
      comp.hasCompetingConsumer = true;
    }
  }
  return comp;
};

const choicesSignature = (choices: readonly ExclusiveTag[]): string =>
  choices.length === 0
    ? ''
    : [...choices]
        .sort(
          (a, b) =>
            compareCodeUnits(a.group, b.group) || a.variant - b.variant || (a.minCount ?? 1) - (b.minCount ?? 1),
        )
        .map((t) => `${t.group}=${t.variant}${(t.minCount ?? 1) > 1 ? `x${t.minCount}` : ''}`)
        .join(',');

const collectNodeChoiceGroups = (
  nodes: readonly ResolvedNode[],
): {
  readonly variantsByGroup: Map<string, Set<number>>;
  readonly minDepthByGroup: Map<string, number>;
} => {
  const variantsByGroup = new Map<string, Set<number>>();
  const minDepthByGroup = new Map<string, number>();
  for (const node of nodes) {
    for (const tag of node.exclusiveChoices) {
      let set = variantsByGroup.get(tag.group);
      if (!set) {
        set = new Set();
        variantsByGroup.set(tag.group, set);
      }
      set.add(tag.variant);
      const prevDepth = minDepthByGroup.get(tag.group) ?? Number.POSITIVE_INFINITY;
      if (node.exclusiveChoices.length < prevDepth) {
        minDepthByGroup.set(tag.group, node.exclusiveChoices.length);
      }
    }
  }
  return { variantsByGroup, minDepthByGroup };
};

const isGroupConflicting = (
  group: string,
  variants: ReadonlySet<number>,
  nodes: readonly ResolvedNode[],
  allGroups: ReadonlyMap<string, PlacementChoiceGroup> | undefined,
): boolean => {
  if (variants.size >= 2) {
    return true;
  }
  const totalVariants = allGroups?.get(group)?.variants.length ?? variants.size;
  return (
    variants.size === 1 && totalVariants > 1 && nodes.some((n) => !n.exclusiveChoices.some((t) => t.group === group))
  );
};

export const serializeConditionalRemovalsTopology = (
  conditionalRemovals: PlacementChoiceGroup['variants'][number]['conditionalRemovals'],
  conditionalBlockers: readonly ConditionalBlockerNode[] | undefined,
): string => {
  if (!conditionalRemovals || conditionalRemovals.length === 0) {
    return '';
  }
  if (!conditionalBlockers) {
    return conditionalRemovals
      .map((c) => `${c.furniture}[${c.blockers.join('+')}]`)
      .sort(compareCodeUnits)
      .join(',');
  }
  const hashMemo = new Map<number, string>();
  const dagHash = (bIdx: number): string => {
    const cached = hashMemo.get(bIdx);
    if (cached !== undefined) {
      return cached;
    }
    const node = conditionalBlockers[bIdx];
    if (!node) {
      return `missing:${bIdx}`;
    }
    const sub = node.aboveBlockers.map(dagHash).sort(compareCodeUnits).join(',');
    const lockTag = node.lockId === undefined ? '' : `#${node.lockId}:${node.lockLocked ? 'L' : 'U'}`;
    const h = `${node.furniture}${lockTag}(${sub})`;
    hashMemo.set(bIdx, h);
    return h;
  };
  const sortedRemovals = [...conditionalRemovals]
    .map((c) => ({
      furniture: c.furniture,
      sortedIds: [...c.blockerIds].sort((a, b) => compareCodeUnits(dagHash(a), dagHash(b)) || a - b),
      sortKey: `${c.furniture}[${c.blockerIds.map(dagHash).sort(compareCodeUnits).join('+')}]`,
    }))
    .sort((a, b) => compareCodeUnits(a.sortKey, b.sortKey));
  const localIdByGlobal = new Map<number, number>();
  const localNodes: string[] = [];
  const assignLocal = (bIdx: number): number => {
    const existing = localIdByGlobal.get(bIdx);
    if (existing !== undefined) {
      return existing;
    }
    const id = localIdByGlobal.size;
    localIdByGlobal.set(bIdx, id);
    const node = conditionalBlockers[bIdx];
    const above = (node?.aboveBlockers ?? [])
      .slice()
      .sort((a, b) => compareCodeUnits(dagHash(a), dagHash(b)) || a - b)
      .map(assignLocal);
    const lockTag = node?.lockId === undefined ? '' : `#${node.lockId}:${node.lockLocked ? 'L' : 'U'}`;
    localNodes.push(`${id}=${node?.furniture ?? ''}${lockTag}(${above.join(',')})`);
    return id;
  };
  const remSig = sortedRemovals.map((c) => `${c.furniture}[${c.sortedIds.map(assignLocal).join('+')}]`).join(',');
  return `${remSig}|${localNodes.join(',')}`;
};

const serializePlacementVariantDelta = (params: {
  readonly variant: PlacementChoiceGroup['variants'][number];
  readonly selfGroupId: string | undefined;
  readonly childGroupKey: (childId: string) => string;
  readonly directPlacedBlocks?: ReadonlySet<string> | undefined;
  readonly conditionalBlockers?: readonly ConditionalBlockerNode[] | undefined;
}): string => {
  const { variant, selfGroupId, childGroupKey, directPlacedBlocks, conditionalBlockers } = params;
  const items = variant.items
    .map(
      (e) =>
        `${e.item}*${e.count}@${e.chargeShare ?? ''}${e.energyMicrojoules === undefined ? '' : `#${e.energyMicrojoules}`}`,
    )
    .sort(compareCodeUnits)
    .join(',');
  const liquids = variant.liquids
    .map((l) => `${l.liquid}=${l.volumeMicrolitres}`)
    .sort(compareCodeUnits)
    .join(',');
  const pourableLiquids = (variant.pourableLiquids ?? [])
    .map((l) => `${l.liquid}=${l.volumeMicrolitres}`)
    .sort(compareCodeUnits)
    .join(',');
  const tankLiquids = (variant.vehicleTankLiquids ?? [])
    .map((l) => `${l.liquid}=${l.volumeMicrolitres}`)
    .sort(compareCodeUnits)
    .join(',');
  const sealedVessels = (variant.sealedFilledVessels ?? [])
    .map((v) => `${v.item}:${v.liquid}=${v.volumeMicrolitres}*${v.count}`)
    .sort(compareCodeUnits)
    .join(',');
  const brokenVessels = (variant.brokenFilledVessels ?? [])
    .map((v) => `${v.item}:${v.liquid}=${v.volumeMicrolitres}*${v.count}`)
    .sort(compareCodeUnits)
    .join(',');
  const emptyVessels = (variant.emptyVessels ?? [])
    .map((v) => `${v.item}:${v.serviceable ? 1 : 0}*${v.count}`)
    .sort(compareCodeUnits)
    .join(',');
  const locks = [
    ...variant.doorLocks.map((l) => `dl:${l}`),
    ...variant.lockedDoorFurniture.map((f) => `ldf:${f}`),
    ...(variant.lockedKeyedDoors ?? []).map((l) => `lkd:${l}`),
    ...variant.unlockedKeyedDoors.map((u) => `ukd:${u}`),
  ]
    .sort(compareCodeUnits)
    .join(',');
  const furn = [
    ...variant.removableFurniture.map((f) => `r:${f.furniture}*${f.count}`),
    ...variant.fixedFurniture.map((f) => `f:${f.furniture}*${f.count}`),
    ...variant.boardings.map((b) => `b:${b.boarding}*${b.count}`),
  ]
    .sort(compareCodeUnits)
    .join(',');
  const dmg = [
    ...variant.damagedItems.map((d) => `i:${d.item}*${d.count}@${d.condition}`),
    ...variant.damagedFurniture.map((d) => `f:${d.furniture}*${d.count}@${d.wear}`),
  ]
    .sort(compareCodeUnits)
    .join(',');
  const emb = variant.embeddedDonors
    .map((e) => {
      const choices = (e.donor.exclusiveChoices ?? [])
        .map((t) =>
          t.group === selfGroupId ? `self:${t.minCount ?? 1}` : `${t.group}:${t.variant}:${t.minCount ?? 1}`,
        )
        .sort(compareCodeUnits)
        .join('&');
      const liqs = e.donor.liquids
        .map((l) => `${l.liquid}=${l.volumeMicrolitres}`)
        .sort(compareCodeUnits)
        .join('+');
      return `${e.item}*${e.donor.count}@${e.donor.burnShare}:${liqs}:${choices}`;
    })
    .sort(compareCodeUnits)
    .join(',');
  const rolls = variant.lootRolls
    .map((r) => `${r.budgetId}*${r.rolls}`)
    .sort(compareCodeUnits)
    .join(',');
  // Unconditionally placed blocks already grant infinite stock in every downstream solver, so
  // repeating them inside a choice variant carries no execution effect.
  const blocks = (directPlacedBlocks ? variant.blocks.filter((b) => !directPlacedBlocks.has(b)) : [...variant.blocks])
    .sort(compareCodeUnits)
    .join(',');
  const actors = variant.actorTypes
    .map((a) => `${a.actor}*${a.count}`)
    .sort(compareCodeUnits)
    .join(',');
  const condRem = serializeConditionalRemovalsTopology(variant.conditionalRemovals, conditionalBlockers);
  const vehicles = variant.vehicles
    .map((v) => `${v.specKey}*${v.count}`)
    .sort(compareCodeUnits)
    .join(',');
  const children = variant.childGroups.map(childGroupKey).sort(compareCodeUnits).join(',');
  return `${variant.cableCount}|${items}|${liquids}|${pourableLiquids}|${tankLiquids}|${sealedVessels}|${brokenVessels}|${emptyVessels}|${locks}|${furn}|${condRem}|${vehicles}|${dmg}|${emb}|${rolls}|${blocks}|${actors}|${children}`;
};

const fullVariantExecutionSignature = (params: {
  readonly allGroups: ReadonlyMap<string, PlacementChoiceGroup> | undefined;
  readonly groupId: string;
  readonly variant: number;
  readonly powerChoiceGroups: ReadonlySet<string>;
  readonly directPlacedBlocks: ReadonlySet<string> | undefined;
  readonly conditionalBlockers: readonly ConditionalBlockerNode[] | undefined;
  readonly groupMemo: Map<string, string>;
  readonly visiting: Set<string>;
}): string => {
  const {
    allGroups,
    groupId,
    variant,
    powerChoiceGroups,
    directPlacedBlocks,
    conditionalBlockers,
    groupMemo,
    visiting,
  } = params;
  const group = allGroups?.get(groupId);
  const delta = group?.variants[variant];
  if (!(group && delta)) {
    return `missing:${groupId}:${variant}`;
  }
  const cap = group.variantCaps?.[variant] ?? '';
  const childGroupKey = (childId: string): string => {
    if (powerChoiceGroups.has(childId) || !allGroups?.has(childId) || visiting.has(childId)) {
      return `id:${childId}`;
    }
    const cached = groupMemo.get(childId);
    if (cached !== undefined) {
      return cached;
    }
    visiting.add(childId);
    const childGroup = allGroups.get(childId)!;
    const childVarSigs = childGroup.variants.map((_, vIdx) =>
      fullVariantExecutionSignature({
        allGroups,
        groupId: childId,
        variant: vIdx,
        powerChoiceGroups,
        directPlacedBlocks,
        conditionalBlockers,
        groupMemo,
        visiting,
      }),
    );
    visiting.delete(childId);
    const sig = `{n=${childGroup.initialCount ?? 1}|${childVarSigs.sort(compareCodeUnits).join('||')}}`;
    groupMemo.set(childId, sig);
    return sig;
  };
  return `cap=${cap}|${serializePlacementVariantDelta({
    variant: delta,
    selfGroupId: groupId,
    childGroupKey,
    directPlacedBlocks,
    conditionalBlockers,
  })}`;
};

const absentVariantSignature = (params: {
  readonly groupDef: PlacementChoiceGroup | undefined;
  readonly variantIdx: number;
  readonly powerResourceKey: string;
  readonly directPlacedBlocks: ReadonlySet<string> | undefined;
  readonly conditionalBlockers: readonly ConditionalBlockerNode[] | undefined;
}): string => {
  const { groupDef, variantIdx, powerResourceKey, directPlacedBlocks, conditionalBlockers } = params;
  const variant = groupDef?.variants[variantIdx];
  if (!variant) {
    return `${powerResourceKey}|missing:${variantIdx}`;
  }
  const cap = groupDef.variantCaps?.[variantIdx] ?? '';
  return `${powerResourceKey}|cap=${cap}|${serializePlacementVariantDelta({
    variant,
    selfGroupId: groupDef.id,
    childGroupKey: (c) => `id:${c}`,
    directPlacedBlocks,
    conditionalBlockers,
  })}`;
};

const addAbsentVariantRepresentatives = (params: {
  readonly present: number[];
  readonly group: string;
  readonly totalVariants: number;
  readonly allGroups: ReadonlyMap<string, PlacementChoiceGroup> | undefined;
  readonly directPlacedBlocks: ReadonlySet<string> | undefined;
  readonly conditionalBlockers: readonly ConditionalBlockerNode[] | undefined;
  readonly otherPowerVariants: ReadonlySet<number> | undefined;
  readonly variantResourceKey: (groupId: string, variant: number) => string;
}): void => {
  const {
    present,
    group,
    totalVariants,
    allGroups,
    directPlacedBlocks,
    conditionalBlockers,
    otherPowerVariants,
    variantResourceKey,
  } = params;
  if (present.length >= totalVariants) {
    return;
  }
  const groupDef = allGroups?.get(group);
  const seenKeys = new Set<string>();
  for (let v = 0; v < totalVariants; v += 1) {
    if (present.includes(v)) {
      continue;
    }
    if (otherPowerVariants?.has(v)) {
      present.push(v);
      continue;
    }
    const key = absentVariantSignature({
      groupDef,
      variantIdx: v,
      powerResourceKey: variantResourceKey(group, v),
      directPlacedBlocks,
      conditionalBlockers,
    });
    if (!seenKeys.has(key)) {
      seenKeys.add(key);
      present.push(v);
    }
  }
};

const findFirstConflictingGroup = (params: {
  readonly nodes: readonly ResolvedNode[];
  readonly resolvedGroups: ReadonlySet<string>;
  readonly allGroups: ReadonlyMap<string, PlacementChoiceGroup> | undefined;
  readonly directPlacedBlocks: ReadonlySet<string> | undefined;
  readonly conditionalBlockers: readonly ConditionalBlockerNode[] | undefined;
  readonly otherPowerVariantsByGroup: ReadonlyMap<string, ReadonlySet<number>>;
  readonly variantResourceKey: (groupId: string, variant: number) => string;
}): { readonly group: string; readonly variants: readonly number[] } | undefined => {
  const {
    nodes,
    resolvedGroups,
    allGroups,
    directPlacedBlocks,
    conditionalBlockers,
    otherPowerVariantsByGroup,
    variantResourceKey,
  } = params;
  const { variantsByGroup, minDepthByGroup } = collectNodeChoiceGroups(nodes);
  let bestGroup: string | undefined;
  let bestDepth = Number.POSITIVE_INFINITY;
  for (const [group, variants] of variantsByGroup) {
    if (resolvedGroups.has(group) || !isGroupConflicting(group, variants, nodes, allGroups)) {
      continue;
    }
    const depth = minDepthByGroup.get(group) ?? 0;
    if (depth < bestDepth) {
      bestDepth = depth;
      bestGroup = group;
    }
  }
  if (bestGroup === undefined) {
    return undefined;
  }
  const present = [...variantsByGroup.get(bestGroup)!].sort((a, b) => a - b);
  const totalVariants = allGroups?.get(bestGroup)?.variants.length ?? present.length;
  addAbsentVariantRepresentatives({
    present,
    group: bestGroup,
    totalVariants,
    allGroups,
    directPlacedBlocks,
    conditionalBlockers,
    otherPowerVariants: otherPowerVariantsByGroup.get(bestGroup),
    variantResourceKey,
  });
  return { group: bestGroup, variants: present };
};

/**
 * Splits nodes on a single grid into maximal conflict-free `BuiltComponent`s whenever mutually exclusive placement
 * alternatives contribute nodes onto the same grid. Tracks `resolvedGroups` so every recursive branch resolves a
 * strictly new group and terminates even when permanent nodes share a grid with optional/alternative power nodes.
 */
const splitGridIntoConflictFreeComponents = (params: {
  readonly grid: string;
  readonly wired: boolean;
  readonly baseChoices: readonly ExclusiveTag[];
  readonly nodes: readonly ResolvedNode[];
  readonly allGroups: ReadonlyMap<string, PlacementChoiceGroup> | undefined;
  readonly directPlacedBlocks: ReadonlySet<string> | undefined;
  readonly conditionalBlockers: readonly ConditionalBlockerNode[] | undefined;
  readonly otherPowerVariantsByGroup: ReadonlyMap<string, ReadonlySet<number>>;
  readonly variantResourceKey: (groupId: string, variant: number) => string;
}): BuiltComponent[] => {
  const {
    grid,
    wired,
    baseChoices,
    nodes,
    allGroups,
    directPlacedBlocks,
    conditionalBlockers,
    otherPowerVariantsByGroup,
    variantResourceKey,
  } = params;
  const compatible = nodes.filter((n) => choicesCompatible(n.exclusiveChoices, baseChoices, allGroups));
  const out: BuiltComponent[] = [];
  let variantIdx = 0;

  const recurse = (
    currentNodes: readonly ResolvedNode[],
    currentChoices: readonly ExclusiveTag[],
    resolvedGroups: ReadonlySet<string>,
  ) => {
    const conflict = findFirstConflictingGroup({
      nodes: currentNodes,
      resolvedGroups,
      allGroups,
      directPlacedBlocks,
      conditionalBlockers,
      otherPowerVariantsByGroup,
      variantResourceKey,
    });
    if (!conflict) {
      let merged = currentChoices;
      for (const n of currentNodes) {
        merged = mergeExclusiveChoices(merged, n.exclusiveChoices);
      }
      variantIdx += 1;
      out.push(makeComponent(`grid:${grid}#${variantIdx}`, wired, merged, currentNodes));
      return;
    }
    const nextResolved = new Set(resolvedGroups);
    nextResolved.add(conflict.group);
    for (const v of conflict.variants) {
      const pick: ExclusiveTag = { group: conflict.group, variant: v };
      const nextChoices = mergeExclusiveChoices(currentChoices, [pick]);
      const nextNodes = currentNodes.filter((n) => choicesCompatible(n.exclusiveChoices, nextChoices, allGroups));
      recurse(nextNodes, nextChoices, nextResolved);
    }
  };
  recurse(compatible, baseChoices, new Set(baseChoices.map((t) => t.group)));
  return out;
};

const addExclusiveTagsToMap = (map: Map<string, Set<number>>, tags: readonly ExclusiveTag[]): void => {
  for (const tag of tags) {
    let set = map.get(tag.group);
    if (!set) {
      set = new Set();
      map.set(tag.group, set);
    }
    set.add(tag.variant);
  }
};

const computeOtherVariantsMap = (
  global: ReadonlyMap<string, ReadonlySet<number>>,
  local: ReadonlyMap<string, ReadonlySet<number>>,
): Map<string, Set<number>> => {
  const otherMap = new Map<string, Set<number>>();
  for (const [group, allVars] of global) {
    const localVars = local.get(group);
    const other = new Set<number>();
    for (const v of allVars) {
      if (!localVars?.has(v)) {
        other.add(v);
      }
    }
    if (other.size > 0) {
      otherMap.set(group, other);
    }
  }
  return otherMap;
};

const collectOtherPowerVariantsByGrid = (input: PowerEvaluationInput): Map<string, Map<string, Set<number>>> => {
  const global = new Map<string, Set<number>>();
  const byGrid = new Map<string, Map<string, Set<number>>>();
  for (const node of input.powerWorld.nodes) {
    const tags = node.exclusiveChoices ?? [];
    addExclusiveTagsToMap(global, tags);
    if (node.grid === undefined) {
      continue;
    }
    let gridMap = byGrid.get(node.grid);
    if (!gridMap) {
      gridMap = new Map();
      byGrid.set(node.grid, gridMap);
    }
    addExclusiveTagsToMap(gridMap, tags);
  }
  for (const choices of input.powerWorld.wiredGridChoices?.values() ?? []) {
    addExclusiveTagsToMap(global, choices);
  }
  const perGrid = new Map<string, Map<string, Set<number>>>();
  for (const [grid, gridMap] of byGrid) {
    perGrid.set(grid, computeOtherVariantsMap(global, gridMap));
  }
  return perGrid;
};

const prependEmptyWiredComponents = (
  input: PowerEvaluationInput,
  byGrid: ReadonlyMap<string, readonly ResolvedNode[]>,
  components: BuiltComponent[],
): void => {
  // Empty wired grids with identical or subsumed exclusive choices are strictly dominated by a weaker-choice
  // empty wired grid, so keep only inclusion-minimal choice sets.
  const uniqueBySig = new Map<string, readonly ExclusiveTag[]>();
  for (const grid of input.powerWorld.wiredGrids) {
    if (byGrid.has(grid)) {
      continue;
    }
    const choices = input.powerWorld.wiredGridChoices?.get(grid) ?? [];
    const sig = choicesSignature(choices);
    if (!uniqueBySig.has(sig)) {
      uniqueBySig.set(sig, choices);
    }
  }
  const sorted = [...uniqueBySig.entries()].sort((a, b) => a[1].length - b[1].length);
  const kept: (readonly ExclusiveTag[])[] = [];
  for (const [sig, choices] of sorted) {
    if (kept.some((prev) => choicesSubsumedBy(prev, choices))) {
      continue;
    }
    kept.push(choices);
    components.unshift(makeComponent(`grid:~empty-wired:${sig}`, true, choices, []));
  }
};

const collectPlacedComponents = (
  input: PowerEvaluationInput,
  variantResourceKey: (groupId: string, variant: number) => string,
): BuiltComponent[] => {
  const byGrid = new Map<string, ResolvedNode[]>();
  const components: BuiltComponent[] = [];
  let singletonCounter = 0;
  for (const node of input.powerWorld.nodes) {
    const resolved = resolveNode(node, input);
    if (!resolved) {
      continue;
    }
    if (node.grid === undefined) {
      singletonCounter += 1;
      components.push(makeComponent(`solo:${singletonCounter}`, false, resolved.exclusiveChoices, [resolved]));
      continue;
    }
    let list = byGrid.get(node.grid);
    if (!list) {
      list = [];
      byGrid.set(node.grid, list);
    }
    list.push(resolved);
  }
  const allGroups = input.placementChoiceGroups ?? input.powerWorld.exclusiveResourceGroups;
  const otherPowerByGrid = collectOtherPowerVariantsByGrid(input);
  for (const [grid, nodes] of byGrid) {
    const wired = input.powerWorld.wiredGrids.has(grid);
    const baseChoices = input.powerWorld.wiredGridChoices?.get(grid) ?? [];
    components.push(
      ...splitGridIntoConflictFreeComponents({
        grid,
        wired,
        baseChoices,
        nodes,
        allGroups,
        directPlacedBlocks: input.directPlacedBlocks,
        conditionalBlockers: input.powerWorld.conditionalBlockers,
        otherPowerVariantsByGroup: otherPowerByGrid.get(grid) ?? new Map(),
        variantResourceKey,
      }),
    );
  }
  prependEmptyWiredComponents(input, byGrid, components);
  return components;
};

const collectCraftedPowerProviders = (input: PowerEvaluationInput): readonly ResolvedNode[] => {
  const all: ResolvedNode[] = [];
  for (const furnitureId of input.craftableEntities) {
    const resolved = resolveNode(
      { id: `~crafted:${furnitureId}`, furniture: furnitureId, grid: undefined, storedShare: 0, fromCrafted: true },
      input,
    );
    if (resolved && isPowerProviderKind(resolved.device.kind)) {
      all.push(resolved);
    }
  }
  return all;
};

// ---- Bounded Pareto-exact joint (cables, fuel) DP across exclusive placement groups and multi-entry loot rolls ----

const addVol = (a: number, b: number): number => {
  if (a < 0 || b < 0) {
    return Number.NEGATIVE_INFINITY;
  }
  if (a === Number.POSITIVE_INFINITY || b === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  return Math.min(MAX_LIQUID_MICROLITRES, a + b);
};

/** Max-plus convolution of two `dp[0..cap]` arrays where `dp[c]` is max fuel achievable with at least `c` cables. */
const convolveCableFuel = (a: readonly number[], b: readonly number[], cap: number): number[] => {
  const out = new Array<number>(cap + 1).fill(Number.NEGATIVE_INFINITY);
  for (let ca = 0; ca <= cap; ca += 1) {
    const va = a[ca]!;
    if (va < 0) {
      continue;
    }
    for (let cb = 0; cb <= cap; cb += 1) {
      const vb = b[cb]!;
      if (vb < 0) {
        continue;
      }
      const c = Math.min(cap, ca + cb);
      const sum = addVol(va, vb);
      if (sum > out[c]!) {
        out[c] = sum;
      }
    }
  }
  return out;
};

const repeatCableFuel = (single: readonly number[], rolls: number, cap: number): number[] => {
  let result = new Array<number>(cap + 1).fill(Number.NEGATIVE_INFINITY);
  result[0] = 0;
  let base = [...single];
  let exp = Math.min(rolls, 1_000_000);
  while (exp > 0) {
    if ((exp & 1) === 1) {
      result = convolveCableFuel(result, base, cap);
    }
    exp >>= 1;
    if (exp > 0) {
      base = convolveCableFuel(base, base, cap);
    }
  }
  return result;
};

const maxArrayInto = (target: number[], candidate: readonly number[]): void => {
  for (let i = 0; i < target.length; i += 1) {
    if (candidate[i]! > target[i]!) {
      target[i] = candidate[i]!;
    }
  }
};

interface SubsetLiquidResolution {
  readonly liquidMaps: readonly ReadonlyMap<string, number>[];
  readonly unproven: boolean;
}

interface ExclusiveResourceSolver {
  readonly hasExclusiveSources: boolean;
  readonly liquidVolumeMicrolitres: ReadonlyMap<string, number>;
  readonly resourceGroupIds: ReadonlySet<string>;
  readonly variantResourceKey: (groupId: string, variant: number) => string;
  readonly maxCablesForChoices: (chosenChoices: readonly ExclusiveTag[]) => number;
  readonly resolveSubsetLiquids: (
    chosenChoices: readonly ExclusiveTag[],
    cablesNeeded: number,
    neededLiquids: ReadonlySet<string>,
  ) => SubsetLiquidResolution | undefined;
}

interface MultiCableDp {
  readonly byCable: readonly (readonly (readonly number[])[])[];
  readonly truncated: boolean;
}

const vecDominates = (a: readonly number[], b: readonly number[]): boolean => {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i]! < b[i]!) {
      return false;
    }
  }
  return true;
};

const compareVecDesc = (a: readonly number[], b: readonly number[]): number => {
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return b[i]! - a[i]!;
    }
  }
  return 0;
};

const addLiquidVec = (a: readonly number[], b: readonly number[]): number[] => {
  const out = new Array<number>(a.length);
  for (let i = 0; i < a.length; i += 1) {
    out[i] = addVol(a[i]!, b[i]!);
  }
  return out;
};

const pruneParetoVectors = (
  raw: readonly (readonly number[])[],
): { readonly vectors: readonly (readonly number[])[]; readonly truncated: boolean } => {
  if (raw.length <= 1) {
    return { vectors: raw, truncated: false };
  }
  const sorted = [...raw].sort(compareVecDesc);
  const kept: (readonly number[])[] = [];
  for (const cand of sorted) {
    if (!kept.some((existing) => vecDominates(existing, cand))) {
      kept.push(cand);
    }
  }
  if (kept.length <= MAX_PARETO_FRONTIER) {
    return { vectors: kept, truncated: false };
  }
  const dims = kept[0]!.length;
  const picked = new Set<number>();
  for (let d = 0; d < dims; d += 1) {
    let bestIdx = 0;
    for (let i = 1; i < kept.length; i += 1) {
      if (kept[i]![d]! > kept[bestIdx]![d]!) {
        bestIdx = i;
      }
    }
    picked.add(bestIdx);
  }
  const stride = Math.max(1, Math.floor(kept.length / MAX_PARETO_FRONTIER));
  for (let i = 0; i < kept.length && picked.size < MAX_PARETO_FRONTIER; i += stride) {
    picked.add(i);
  }
  return {
    vectors: [...picked].sort((a, b) => a - b).map((i) => kept[i]!),
    truncated: true,
  };
};

const zeroMultiCableDp = (cap: number, dims: number): MultiCableDp => {
  const byCable: (readonly number[])[][] = Array.from({ length: cap + 1 }, () => []);
  byCable[0]!.push(new Array<number>(dims).fill(0));
  return { byCable, truncated: false };
};

const isIdentityMultiDp = (dp: MultiCableDp): boolean => {
  if (dp.byCable[0]!.length !== 1 || dp.byCable[0]![0]!.some((v) => v > 0)) {
    return false;
  }
  for (let c = 1; c < dp.byCable.length; c += 1) {
    if (dp.byCable[c]!.length > 0) {
      return false;
    }
  }
  return true;
};

const pushSummedVectors = (
  bucket: (readonly number[])[],
  fa: readonly (readonly number[])[],
  fb: readonly (readonly number[])[],
): void => {
  for (const va of fa) {
    for (const vb of fb) {
      bucket.push(addLiquidVec(va, vb));
    }
  }
};

const pruneMultiCableBuckets = (
  buckets: readonly (readonly (readonly number[])[])[],
  initialTruncated: boolean,
): MultiCableDp => {
  let truncated = initialTruncated;
  const byCable: (readonly (readonly number[])[])[] = new Array(buckets.length);
  for (let c = 0; c < buckets.length; c += 1) {
    const pruned = pruneParetoVectors(buckets[c]!);
    byCable[c] = pruned.vectors;
    truncated = truncated || pruned.truncated;
  }
  return { byCable, truncated };
};

const convolveMultiCableDp = (a: MultiCableDp, b: MultiCableDp, cap: number): MultiCableDp => {
  if (isIdentityMultiDp(a)) {
    return { byCable: b.byCable, truncated: a.truncated || b.truncated };
  }
  if (isIdentityMultiDp(b)) {
    return { byCable: a.byCable, truncated: a.truncated || b.truncated };
  }
  const buckets: (readonly number[])[][] = Array.from({ length: cap + 1 }, () => []);
  for (let ca = 0; ca <= cap; ca += 1) {
    const fa = a.byCable[ca]!;
    if (fa.length === 0) {
      continue;
    }
    for (let cb = 0; cb <= cap; cb += 1) {
      const fb = b.byCable[cb]!;
      if (fb.length > 0) {
        pushSummedVectors(buckets[Math.min(cap, ca + cb)]!, fa, fb);
      }
    }
  }
  return pruneMultiCableBuckets(buckets, a.truncated || b.truncated);
};

const mergeMultiCableDps = (candidates: readonly MultiCableDp[], cap: number): MultiCableDp => {
  const buckets: (readonly number[])[][] = Array.from({ length: cap + 1 }, () => []);
  let truncated = false;
  for (const cand of candidates) {
    truncated = truncated || cand.truncated;
    for (let c = 0; c <= cap; c += 1) {
      for (const vec of cand.byCable[c]!) {
        buckets[c]!.push(vec);
      }
    }
  }
  const byCable: (readonly (readonly number[])[])[] = new Array(cap + 1);
  for (let c = 0; c <= cap; c += 1) {
    const pruned = pruneParetoVectors(buckets[c]!);
    byCable[c] = pruned.vectors;
    truncated = truncated || pruned.truncated;
  }
  return { byCable, truncated };
};

const repeatMultiCableDp = (single: MultiCableDp, rolls: number, cap: number, dims: number): MultiCableDp => {
  let result = zeroMultiCableDp(cap, dims);
  let base = single;
  let exp = Math.min(rolls, 1_000_000);
  while (exp > 0) {
    if ((exp & 1) === 1) {
      result = convolveMultiCableDp(result, base, cap);
    }
    exp >>= 1;
    if (exp > 0) {
      base = convolveMultiCableDp(base, base, cap);
    }
  }
  return result;
};

const collectPowerFuelLiquids = (input: PowerEvaluationInput): Set<string> => {
  const liquids = new Set<string>();
  const addFromFurniture = (furnId: string) => {
    const devId = input.registry.furniture.get(furnId)?.power?.device;
    const dev = devId === undefined ? undefined : input.registry.powerDevices.get(devId);
    if (dev?.kind === 'generator' && dev.tank) {
      liquids.add(dev.tank.liquid);
    }
  };
  for (const node of input.powerWorld.nodes) {
    addFromFurniture(node.furniture);
  }
  for (const furnId of input.craftableEntities) {
    addFromFurniture(furnId);
  }
  return liquids;
};

const collectRelevantResourceBudgetsAndGroups = (params: {
  readonly input: PowerEvaluationInput;
  readonly groups: ReadonlyMap<string, PlacementChoiceGroup> | undefined;
  readonly budgets: ReadonlyMap<string, LootRollBudget> | undefined;
  readonly embeddedByVariant: ReadonlyMap<string, ReadonlyMap<string, number>>;
  readonly relevantLiquids: ReadonlySet<string>;
}): { readonly relevantBudgets: Set<string>; readonly relevantGroups: Set<string> } => {
  const { input, groups, budgets, embeddedByVariant, relevantLiquids } = params;
  const relevantBudgets = new Set<string>();
  const budgetMemo = new Map<string, boolean>();
  const budgetVisiting = new Set<string>();
  const isBudgetRelevant = (budgetId: string): boolean => {
    const cached = budgetMemo.get(budgetId);
    if (cached !== undefined) {
      return cached;
    }
    if (budgetVisiting.has(budgetId)) {
      return false;
    }
    const budget = budgets?.get(budgetId);
    if (!budget) {
      budgetMemo.set(budgetId, false);
      return false;
    }
    budgetVisiting.add(budgetId);
    let rel = false;
    for (const opt of budget.options) {
      if (
        opt.items.some((e) => input.index.cableItems.has(e.item) && e.count > 0) ||
        (opt.pourableLiquids ?? []).some((l) => relevantLiquids.has(l.liquid) && l.volumeMicrolitres > 0) ||
        opt.subRolls.some((sub) => sub.count > 0 && isBudgetRelevant(sub.budgetId))
      ) {
        rel = true;
        break;
      }
    }
    budgetVisiting.delete(budgetId);
    budgetMemo.set(budgetId, rel);
    if (rel) {
      relevantBudgets.add(budgetId);
    }
    return rel;
  };
  for (const budgetId of budgets?.keys() ?? []) {
    isBudgetRelevant(budgetId);
  }

  const relevantGroups = new Set<string>();
  const groupMemo = new Map<string, boolean>();
  const isGroupRelevant = (groupId: string): boolean => {
    const cached = groupMemo.get(groupId);
    if (cached !== undefined) {
      return cached;
    }
    const group = groups?.get(groupId);
    if (!group) {
      groupMemo.set(groupId, false);
      return false;
    }
    let rel = false;
    for (let vIdx = 0; vIdx < group.variants.length; vIdx += 1) {
      const v = group.variants[vIdx]!;
      const emb = embeddedByVariant.get(`${groupId}:${vIdx}`);
      const hasEmb = emb !== undefined && [...emb.entries()].some(([l, vol]) => relevantLiquids.has(l) && vol > 0);
      if (
        v.cableCount > 0 ||
        hasEmb ||
        (v.pourableLiquids ?? []).some((l) => relevantLiquids.has(l.liquid) && l.volumeMicrolitres > 0) ||
        v.lootRolls.some((r) => r.rolls > 0 && relevantBudgets.has(r.budgetId)) ||
        v.childGroups.some((c) => isGroupRelevant(c))
      ) {
        rel = true;
      }
    }
    groupMemo.set(groupId, rel);
    if (rel) {
      relevantGroups.add(groupId);
    }
    return rel;
  };
  for (const groupId of groups?.keys() ?? []) {
    isGroupRelevant(groupId);
  }
  return { relevantBudgets, relevantGroups };
};

interface ChoiceResourceAnalysis {
  readonly choiceDependentGroups: ReadonlySet<string>;
  readonly variantResourceKey: (groupId: string, variant: number) => string;
}

const collectPowerChoiceGroups = (input: PowerEvaluationInput): Set<string> => {
  const powerGroups = new Set<string>();
  for (const node of input.powerWorld.nodes) {
    for (const tag of node.exclusiveChoices ?? []) {
      powerGroups.add(tag.group);
    }
  }
  for (const choices of input.powerWorld.wiredGridChoices?.values() ?? []) {
    for (const tag of choices) {
      powerGroups.add(tag.group);
    }
  }
  return powerGroups;
};

const formatVariantLiquidsPart = (
  variant: PlacementChoiceGroup['variants'][number],
  embedded: ReadonlyMap<string, number> | undefined,
  relevantLiquids: ReadonlySet<string>,
): string => {
  const totals = new Map<string, number>();
  for (const liq of variant.pourableLiquids ?? []) {
    if (relevantLiquids.has(liq.liquid)) {
      totals.set(liq.liquid, addVol(totals.get(liq.liquid) ?? 0, liq.volumeMicrolitres));
    }
  }
  for (const [liq, vol] of embedded ?? []) {
    if (relevantLiquids.has(liq)) {
      totals.set(liq, addVol(totals.get(liq) ?? 0, vol));
    }
  }
  return [...totals.entries()]
    .sort((a, b) => compareCodeUnits(a[0], b[0]))
    .map(([l, v]) => `${l}=${v}`)
    .join(',');
};

const formatVariantRollsPart = (
  variant: PlacementChoiceGroup['variants'][number],
  relevantBudgets: ReadonlySet<string>,
): string => {
  const totals = new Map<string, number>();
  for (const roll of variant.lootRolls) {
    if (relevantBudgets.has(roll.budgetId) && roll.rolls > 0) {
      totals.set(roll.budgetId, (totals.get(roll.budgetId) ?? 0) + roll.rolls);
    }
  }
  return [...totals.entries()]
    .sort((a, b) => compareCodeUnits(a[0], b[0]))
    .map(([b, r]) => `${b}*${r}`)
    .join(',');
};

const analyzeChoiceDependentResources = (params: {
  readonly input: PowerEvaluationInput;
  readonly groups: ReadonlyMap<string, PlacementChoiceGroup> | undefined;
  readonly relevantGroups: ReadonlySet<string>;
  readonly relevantBudgets: ReadonlySet<string>;
  readonly relevantLiquids: ReadonlySet<string>;
  readonly embeddedByVariant: ReadonlyMap<string, ReadonlyMap<string, number>>;
}): ChoiceResourceAnalysis => {
  const { input, groups, relevantGroups, relevantBudgets, relevantLiquids, embeddedByVariant } = params;
  const powerGroups = collectPowerChoiceGroups(input);
  const childHasPowerMemo = new Map<string, boolean>();
  const variantHasPowerMemo = new Map<string, boolean>();
  const groupSigMemo = new Map<string, string>();
  const variantSigsByGroup = new Map<string, readonly string[]>();
  const choiceDependentGroups = new Set<string>();

  const hasPowerInTree = (groupId: string): boolean => {
    const cached = childHasPowerMemo.get(groupId);
    if (cached !== undefined) {
      return cached;
    }
    const group = groups?.get(groupId);
    if (!group) {
      childHasPowerMemo.set(groupId, false);
      return false;
    }
    let hasDesc = false;
    for (let vIdx = 0; vIdx < group.variants.length; vIdx += 1) {
      const vPower = group.variants[vIdx]!.childGroups.some(
        (childId) => powerGroups.has(childId) || hasPowerInTree(childId),
      );
      variantHasPowerMemo.set(`${groupId}:${vIdx}`, vPower);
      hasDesc = hasDesc || vPower;
    }
    childHasPowerMemo.set(groupId, hasDesc);
    return hasDesc;
  };

  const computeVariantSig = (group: PlacementChoiceGroup, vIdx: number): string => {
    const variant = group.variants[vIdx]!;
    const liqPart = formatVariantLiquidsPart(variant, embeddedByVariant.get(`${group.id}:${vIdx}`), relevantLiquids);
    const rollPart = formatVariantRollsPart(variant, relevantBudgets);
    const childPart = variant.childGroups
      .filter((childId) => relevantGroups.has(childId))
      .map((childId) =>
        powerGroups.has(childId) || hasPowerInTree(childId) ? `id:${childId}` : computeGroupSig(childId),
      )
      .sort(compareCodeUnits)
      .join(';');
    return `${variant.cableCount}|${liqPart}|${rollPart}|${childPart}`;
  };

  const computeGroupSig = (groupId: string): string => {
    const cached = groupSigMemo.get(groupId);
    if (cached !== undefined) {
      return cached;
    }
    const group = groups?.get(groupId);
    if (!group) {
      groupSigMemo.set(groupId, '');
      return '';
    }
    const descPower = hasPowerInTree(groupId);
    const sigs = group.variants.map((_, vIdx) => computeVariantSig(group, vIdx));
    variantSigsByGroup.set(groupId, sigs);
    const allSame = sigs.length <= 1 || sigs.every((s) => s === sigs[0]);
    if (descPower || !allSame) {
      choiceDependentGroups.add(groupId);
    }
    const sig = allSame ? `(${sigs[0] ?? ''})` : `[${[...sigs].sort(compareCodeUnits).join('|')}]`;
    groupSigMemo.set(groupId, sig);
    return sig;
  };

  for (const groupId of groups?.keys() ?? []) {
    hasPowerInTree(groupId);
  }
  for (const groupId of relevantGroups) {
    computeGroupSig(groupId);
  }

  const variantResourceKey = (groupId: string, variant: number): string => {
    if (variantHasPowerMemo.get(`${groupId}:${variant}`)) {
      return `power-desc:${variant}`;
    }
    if (!choiceDependentGroups.has(groupId)) {
      return '';
    }
    return variantSigsByGroup.get(groupId)?.[variant] ?? `v:${variant}`;
  };
  return { choiceDependentGroups, variantResourceKey };
};

const buildExclusiveResourceSolver = (input: PowerEvaluationInput): ExclusiveResourceSolver => {
  const directLiquids = input.directLiquidVolumeMicrolitres;
  const groups = input.powerWorld.exclusiveResourceGroups;
  const budgets = input.lootRollBudgets;
  const embedded = input.exclusiveEmbeddedLiquids ?? [];
  const hasGroups = Boolean(groups && groups.size > 0);
  const hasBudgets = Boolean(budgets && budgets.size > 0);
  const hasExclusiveSources = directLiquids !== undefined && (hasGroups || hasBudgets || embedded.length > 0);

  if (!hasExclusiveSources) {
    return {
      hasExclusiveSources: false,
      liquidVolumeMicrolitres: input.liquidVolumeMicrolitres,
      resourceGroupIds: new Set(),
      variantResourceKey: () => '',
      maxCablesForChoices: () => input.cableCount,
      resolveSubsetLiquids: (_choices, cablesNeeded) =>
        cablesNeeded <= input.cableCount ? { liquidMaps: [input.liquidVolumeMicrolitres], unproven: false } : undefined,
    };
  }

  const embeddedByVariant = new Map<string, Map<string, number>>();
  for (const entry of embedded) {
    const deepest = entry.exclusiveChoices.at(-1);
    if (!deepest) {
      continue;
    }
    const key = `${deepest.group}:${deepest.variant}`;
    let byLiq = embeddedByVariant.get(key);
    if (!byLiq) {
      byLiq = new Map();
      embeddedByVariant.set(key, byLiq);
    }
    byLiq.set(entry.liquid, addVol(byLiq.get(entry.liquid) ?? 0, entry.volumeMicrolitres));
  }

  const relevantLiquids = collectPowerFuelLiquids(input);
  const { relevantBudgets, relevantGroups } = collectRelevantResourceBudgetsAndGroups({
    input,
    groups,
    budgets,
    embeddedByVariant,
    relevantLiquids,
  });

  if (relevantGroups.size === 0 && relevantBudgets.size === 0) {
    const directCables = input.directCableCount ?? 0;
    const analysis = analyzeChoiceDependentResources({
      input,
      groups,
      relevantGroups,
      relevantBudgets,
      relevantLiquids,
      embeddedByVariant,
    });
    return {
      hasExclusiveSources: true,
      liquidVolumeMicrolitres: input.liquidVolumeMicrolitres,
      resourceGroupIds: analysis.choiceDependentGroups,
      variantResourceKey: analysis.variantResourceKey,
      maxCablesForChoices: () => directCables,
      resolveSubsetLiquids: (_choices, cablesNeeded) =>
        cablesNeeded <= directCables ? { liquidMaps: [directLiquids], unproven: false } : undefined,
    };
  }

  const { choiceDependentGroups, variantResourceKey } = analyzeChoiceDependentResources({
    input,
    groups,
    relevantGroups,
    relevantBudgets,
    relevantLiquids,
    embeddedByVariant,
  });

  const rootGroups = [...relevantGroups].map((id) => groups!.get(id)!).filter((g) => g.root);
  const rootBudgets = [...relevantBudgets].map((id) => budgets!.get(id)!).filter((b) => b.initialRolls > 0);
  const fixedGroupDpCache = new Map<string, readonly number[]>();
  const fixedGroupCablesCache = new Map<string, number>();

  const optionCableCount = (opt: LootRollOption): number => {
    let cables = 0;
    for (const entry of opt.items) {
      if (input.index.cableItems.has(entry.item)) {
        cables += entry.count;
      }
    }
    return cables;
  };

  const optionLiquidVolume = (opt: LootRollOption, fuelLiquid: string | undefined): number => {
    if (fuelLiquid === undefined) {
      return 0;
    }
    let vol = 0;
    for (const liq of opt.pourableLiquids ?? []) {
      if (liq.liquid === fuelLiquid) {
        vol = addVol(vol, liq.volumeMicrolitres);
      }
    }
    return vol;
  };

  const zeroCableFuelDp = (cap: number): number[] => {
    const z = new Array<number>(cap + 1).fill(Number.NEGATIVE_INFINITY);
    z[0] = 0;
    return z;
  };

  interface BudgetDpQuery {
    readonly budgetId: string;
    readonly fuelLiquid: string | undefined;
    readonly cap: number;
    readonly memo: Map<string, readonly number[]>;
    readonly visiting: Set<string>;
  }

  const evalOptionDp = (opt: LootRollOption, query: BudgetDpQuery): number[] => {
    let optDp = new Array<number>(query.cap + 1).fill(Number.NEGATIVE_INFINITY);
    optDp[Math.min(query.cap, optionCableCount(opt))] = optionLiquidVolume(opt, query.fuelLiquid);
    for (const sub of opt.subRolls) {
      if (!relevantBudgets.has(sub.budgetId)) {
        continue;
      }
      const subSingle = budgetSingleRollDp({ ...query, budgetId: sub.budgetId });
      optDp = convolveCableFuel(optDp, repeatCableFuel(subSingle, sub.count, query.cap), query.cap);
    }
    return optDp;
  };

  const budgetSingleRollDp = (query: BudgetDpQuery): readonly number[] => {
    const cached = query.memo.get(query.budgetId);
    if (cached) {
      return cached;
    }
    const budget = relevantBudgets.has(query.budgetId) ? budgets?.get(query.budgetId) : undefined;
    if (!budget || query.visiting.has(query.budgetId)) {
      return zeroCableFuelDp(query.cap);
    }
    query.visiting.add(query.budgetId);
    const best = new Array<number>(query.cap + 1).fill(Number.NEGATIVE_INFINITY);
    for (const opt of budget.options) {
      maxArrayInto(best, evalOptionDp(opt, query));
    }
    query.visiting.delete(query.budgetId);
    if (best.every((v) => v < 0)) {
      best[0] = 0;
    }
    query.memo.set(query.budgetId, best);
    return best;
  };

  const variantLiquidVolume = (group: PlacementChoiceGroup, vIdx: number, fuelLiquid: string | undefined): number => {
    if (fuelLiquid === undefined) {
      return 0;
    }
    const variant = group.variants[vIdx]!;
    let vol = 0;
    for (const liq of variant.pourableLiquids ?? []) {
      if (liq.liquid === fuelLiquid) {
        vol = addVol(vol, liq.volumeMicrolitres);
      }
    }
    const embVol = embeddedByVariant.get(`${group.id}:${vIdx}`)?.get(fuelLiquid) ?? 0;
    return embVol > 0 ? addVol(vol, embVol) : vol;
  };

  type ChosenCountsMap = ReadonlyMap<string, ReadonlyMap<number, number>>;

  interface GroupDpQuery {
    readonly groupId: string;
    readonly chosenCounts: ChosenCountsMap;
    readonly fuelLiquid: string | undefined;
    readonly cap: number;
    readonly budgetMemo: Map<string, readonly number[]>;
  }

  const evalVariantDp = (group: PlacementChoiceGroup, vIdx: number, query: GroupDpQuery): number[] => {
    const variant = group.variants[vIdx]!;
    let dp = new Array<number>(query.cap + 1).fill(Number.NEGATIVE_INFINITY);
    dp[Math.min(query.cap, variant.cableCount)] = variantLiquidVolume(group, vIdx, query.fuelLiquid);
    for (const roll of variant.lootRolls) {
      if (!relevantBudgets.has(roll.budgetId)) {
        continue;
      }
      const single = budgetSingleRollDp({
        budgetId: roll.budgetId,
        fuelLiquid: query.fuelLiquid,
        cap: query.cap,
        memo: query.budgetMemo,
        visiting: new Set(),
      });
      dp = convolveCableFuel(dp, repeatCableFuel(single, roll.rolls, query.cap), query.cap);
    }
    for (const childId of variant.childGroups) {
      if (relevantGroups.has(childId)) {
        dp = convolveCableFuel(dp, evalGroupDp({ ...query, groupId: childId }), query.cap);
      }
    }
    return dp;
  };

  const evalFixedGroupDp = (group: PlacementChoiceGroup, query: GroupDpQuery): readonly number[] => {
    const draws = group.initialCount ?? 1;
    const fixedKey = `${query.groupId}|${query.fuelLiquid ?? ''}|${query.cap}|${draws}`;
    const cached = fixedGroupDpCache.get(fixedKey);
    if (cached) {
      return cached;
    }
    const single = group.variants.length > 0 ? evalVariantDp(group, 0, query) : zeroCableFuelDp(query.cap);
    const computed = draws > 1 ? repeatCableFuel(single, draws, query.cap) : single;
    fixedGroupDpCache.set(fixedKey, computed);
    return computed;
  };

  const emptyCableFuelDp = (cap: number): number[] => new Array<number>(cap + 1).fill(Number.NEGATIVE_INFINITY);

  const applyBoundedCableFuelVariant = (params: {
    readonly layers: readonly (readonly number[])[];
    readonly vDp: readonly number[];
    readonly vCap: number;
    readonly remDraws: number;
    readonly cap: number;
  }): number[][] => {
    const { layers, vDp, vCap, remDraws, cap } = params;
    const next = layers.map((row) => [...row]);
    for (let used = 0; used < remDraws; used += 1) {
      if (layers[used]!.every((val) => val < 0)) {
        continue;
      }
      let acc = layers[used]!;
      const limit = Math.min(vCap, remDraws - used);
      for (let k = 1; k <= limit; k += 1) {
        acc = convolveCableFuel(acc, vDp, cap);
        maxArrayInto(next[used + k]!, acc);
      }
    }
    return next;
  };

  const boundedMultiDrawCableFuelDp = (
    variantDps: readonly (readonly number[])[],
    remCaps: readonly number[],
    remDraws: number,
    cap: number,
  ): number[] => {
    let layers: number[][] = Array.from({ length: remDraws + 1 }, () => emptyCableFuelDp(cap));
    layers[0]![0] = 0;
    for (let v = 0; v < variantDps.length; v += 1) {
      const vCap = Math.min(remDraws, remCaps[v]!);
      if (vCap <= 0) {
        continue;
      }
      layers = applyBoundedCableFuelVariant({ layers, vDp: variantDps[v]!, vCap, remDraws, cap });
    }
    return layers[remDraws]!;
  };

  const evalSingleDrawGroupDp = (
    group: PlacementChoiceGroup,
    locked: ReadonlyMap<number, number> | undefined,
    query: GroupDpQuery,
  ): number[] => {
    if (locked && locked.size > 0) {
      if (locked.size > 1) {
        return emptyCableFuelDp(query.cap);
      }
      const [entry] = locked;
      const [vIdx, need] = entry!;
      if (need > 1 || vIdx < 0 || vIdx >= group.variants.length) {
        return emptyCableFuelDp(query.cap);
      }
      return evalVariantDp(group, vIdx, query);
    }
    const best = emptyCableFuelDp(query.cap);
    for (let vIdx = 0; vIdx < group.variants.length; vIdx += 1) {
      maxArrayInto(best, evalVariantDp(group, vIdx, query));
    }
    return best;
  };

  const applyLockedMultiDrawsDp = (
    group: PlacementChoiceGroup,
    locked: ReadonlyMap<number, number> | undefined,
    draws: number,
    query: GroupDpQuery,
  ): { readonly dp: number[]; readonly remCaps: number[]; readonly remDraws: number } | undefined => {
    let dp = zeroCableFuelDp(query.cap);
    let usedDraws = 0;
    const remCaps = group.variants.map((_, vIdx) => group.variantCaps?.[vIdx] ?? draws);
    for (const [vIdx, need] of locked ?? []) {
      if (vIdx < 0 || vIdx >= group.variants.length || need > remCaps[vIdx]!) {
        return undefined;
      }
      remCaps[vIdx] = remCaps[vIdx]! - need;
      usedDraws += need;
      dp = convolveCableFuel(dp, repeatCableFuel(evalVariantDp(group, vIdx, query), need, query.cap), query.cap);
    }
    const remDraws = draws - usedDraws;
    return remDraws < 0 ? undefined : { dp, remCaps, remDraws };
  };

  const evalMultiDrawGroupDp = (
    group: PlacementChoiceGroup,
    locked: ReadonlyMap<number, number> | undefined,
    draws: number,
    query: GroupDpQuery,
  ): number[] => {
    const lockedRes = applyLockedMultiDrawsDp(group, locked, draws, query);
    if (!lockedRes) {
      return emptyCableFuelDp(query.cap);
    }
    const { dp, remCaps, remDraws } = lockedRes;
    if (remDraws === 0) {
      return dp;
    }
    const variantDps = group.variants.map((_, vIdx) => evalVariantDp(group, vIdx, query));
    if (remCaps.every((c) => c >= remDraws)) {
      const bestSingle = emptyCableFuelDp(query.cap);
      for (const vDp of variantDps) {
        maxArrayInto(bestSingle, vDp);
      }
      return convolveCableFuel(dp, repeatCableFuel(bestSingle, remDraws, query.cap), query.cap);
    }
    return convolveCableFuel(dp, boundedMultiDrawCableFuelDp(variantDps, remCaps, remDraws, query.cap), query.cap);
  };

  const evalGroupDp = (query: GroupDpQuery): readonly number[] => {
    const group = relevantGroups.has(query.groupId) ? groups?.get(query.groupId) : undefined;
    if (!group) {
      return zeroCableFuelDp(query.cap);
    }
    const draws = group.initialCount ?? 1;
    if (!choiceDependentGroups.has(query.groupId)) {
      return evalFixedGroupDp(group, query);
    }
    const locked = query.chosenCounts.get(query.groupId);
    if (draws === 1) {
      return evalSingleDrawGroupDp(group, locked, query);
    }
    return evalMultiDrawGroupDp(group, locked, draws, query);
  };

  const optionMaxCables = (opt: LootRollOption, memo: Map<string, number>, visiting: Set<string>): number => {
    let cables = optionCableCount(opt);
    for (const sub of opt.subRolls) {
      if (relevantBudgets.has(sub.budgetId)) {
        cables += maxCablesFromBudget(sub.budgetId, memo, visiting) * sub.count;
      }
    }
    return cables;
  };

  const maxCablesFromBudget = (budgetId: string, memo: Map<string, number>, visiting: Set<string>): number => {
    const cached = memo.get(budgetId);
    if (cached !== undefined) {
      return cached;
    }
    const budget = relevantBudgets.has(budgetId) ? budgets?.get(budgetId) : undefined;
    if (!budget || visiting.has(budgetId)) {
      return 0;
    }
    visiting.add(budgetId);
    let best = 0;
    for (const opt of budget.options) {
      const c = optionMaxCables(opt, memo, visiting);
      if (c > best) {
        best = c;
      }
    }
    visiting.delete(budgetId);
    memo.set(budgetId, best);
    return best;
  };

  const maxCablesCache = new Map<string, number>();
  const singleLiquidCache = new Map<string, number>();
  const relevantChosenCounts = (
    chosenChoices: readonly ExclusiveTag[],
  ): { readonly key: string; readonly counts: ChosenCountsMap } => {
    const filtered = chosenChoices.filter((t) => choiceDependentGroups.has(t.group));
    const counts = new Map<string, Map<number, number>>();
    for (const tag of filtered) {
      let byVar = counts.get(tag.group);
      if (!byVar) {
        byVar = new Map();
        counts.set(tag.group, byVar);
      }
      const need = tag.minCount ?? 1;
      if (need > (byVar.get(tag.variant) ?? 0)) {
        byVar.set(tag.variant, need);
      }
    }
    const key = filtered.length === 0 ? '' : choicesSignature(filtered);
    return { key, counts };
  };

  const evalVariantCables = (
    variant: PlacementChoiceGroup['variants'][number],
    chosenCounts: ChosenCountsMap,
    budgetMemo: Map<string, number>,
  ): number => {
    let sum = variant.cableCount;
    for (const r of variant.lootRolls) {
      if (relevantBudgets.has(r.budgetId)) {
        sum += maxCablesFromBudget(r.budgetId, budgetMemo, new Set()) * r.rolls;
      }
    }
    for (const childId of variant.childGroups) {
      if (relevantGroups.has(childId)) {
        sum += evalGroupCables(childId, chosenCounts, budgetMemo);
      }
    }
    return sum;
  };

  const evalFixedGroupCables = (
    group: PlacementChoiceGroup,
    chosenCounts: ChosenCountsMap,
    budgetMemo: Map<string, number>,
  ): number => {
    const cached = fixedGroupCablesCache.get(group.id);
    if (cached !== undefined) {
      return cached;
    }
    const draws = group.initialCount ?? 1;
    const computed =
      group.variants.length > 0 ? evalVariantCables(group.variants[0]!, chosenCounts, budgetMemo) * draws : 0;
    fixedGroupCablesCache.set(group.id, computed);
    return computed;
  };

  const evalSingleDrawGroupCables = (
    group: PlacementChoiceGroup,
    locked: ReadonlyMap<number, number> | undefined,
    chosenCounts: ChosenCountsMap,
    budgetMemo: Map<string, number>,
  ): number => {
    if (locked && locked.size === 1) {
      const [entry] = locked;
      const [vIdx] = entry!;
      if (vIdx >= 0 && vIdx < group.variants.length) {
        return evalVariantCables(group.variants[vIdx]!, chosenCounts, budgetMemo);
      }
    }
    let best = 0;
    for (const variant of group.variants) {
      best = Math.max(best, evalVariantCables(variant, chosenCounts, budgetMemo));
    }
    return best;
  };

  const evalMultiDrawGroupCables = (params: {
    readonly group: PlacementChoiceGroup;
    readonly locked: ReadonlyMap<number, number> | undefined;
    readonly draws: number;
    readonly chosenCounts: ChosenCountsMap;
    readonly budgetMemo: Map<string, number>;
  }): number => {
    const { group, locked, draws, chosenCounts, budgetMemo } = params;
    const remCaps = group.variants.map((_, vIdx) => group.variantCaps?.[vIdx] ?? draws);
    let sum = 0;
    let usedDraws = 0;
    for (const [vIdx, need] of locked ?? []) {
      if (vIdx >= 0 && vIdx < group.variants.length) {
        const take = Math.min(need, remCaps[vIdx]!);
        remCaps[vIdx] = remCaps[vIdx]! - take;
        usedDraws += take;
        sum += evalVariantCables(group.variants[vIdx]!, chosenCounts, budgetMemo) * take;
      }
    }
    let remDraws = Math.max(0, draws - usedDraws);
    if (remDraws === 0) {
      return sum;
    }
    const ranked = group.variants
      .map((variant, vIdx) => ({ cables: evalVariantCables(variant, chosenCounts, budgetMemo), cap: remCaps[vIdx]! }))
      .sort((a, b) => b.cables - a.cables);
    for (const entry of ranked) {
      if (remDraws <= 0 || entry.cables <= 0) {
        break;
      }
      const take = Math.min(remDraws, entry.cap);
      sum += entry.cables * take;
      remDraws -= take;
    }
    return sum;
  };

  const evalGroupCables = (groupId: string, chosenCounts: ChosenCountsMap, budgetMemo: Map<string, number>): number => {
    const group = relevantGroups.has(groupId) ? groups?.get(groupId) : undefined;
    if (!group) {
      return 0;
    }
    const draws = group.initialCount ?? 1;
    if (!choiceDependentGroups.has(groupId)) {
      return evalFixedGroupCables(group, chosenCounts, budgetMemo);
    }
    const locked = chosenCounts.get(groupId);
    if (draws === 1) {
      return evalSingleDrawGroupCables(group, locked, chosenCounts, budgetMemo);
    }
    return evalMultiDrawGroupCables({ group, locked, draws, chosenCounts, budgetMemo });
  };

  const maxCablesForChoices = (chosenChoices: readonly ExclusiveTag[]): number => {
    const direct = input.directCableCount ?? 0;
    if (direct === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    const { key, counts: chosenCounts } = relevantChosenCounts(chosenChoices);
    const cached = maxCablesCache.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const budgetMemo = new Map<string, number>();
    let total = direct;
    for (const group of rootGroups) {
      total += evalGroupCables(group.id, chosenCounts, budgetMemo);
    }
    for (const budget of rootBudgets) {
      total += maxCablesFromBudget(budget.id, budgetMemo, new Set()) * budget.initialRolls;
    }
    maxCablesCache.set(key, total);
    return total;
  };

  const solveSingleLiquid = (
    choiceKey: string,
    chosenCounts: ChosenCountsMap,
    cableDeficit: number,
    fuelLiquid: string | undefined,
  ): number => {
    const cacheKey = `${choiceKey}|${cableDeficit}|${fuelLiquid ?? ''}`;
    const cached = singleLiquidCache.get(cacheKey);
    if (cached !== undefined) {
      return cached;
    }
    const budgetMemo = new Map<string, readonly number[]>();
    let dp = zeroCableFuelDp(cableDeficit);
    for (const group of rootGroups) {
      dp = convolveCableFuel(
        dp,
        evalGroupDp({ groupId: group.id, chosenCounts, fuelLiquid, cap: cableDeficit, budgetMemo }),
        cableDeficit,
      );
    }
    for (const budget of rootBudgets) {
      const single = budgetSingleRollDp({
        budgetId: budget.id,
        fuelLiquid,
        cap: cableDeficit,
        memo: budgetMemo,
        visiting: new Set(),
      });
      dp = convolveCableFuel(dp, repeatCableFuel(single, budget.initialRolls, cableDeficit), cableDeficit);
    }
    const ans = dp[cableDeficit]!;
    singleLiquidCache.set(cacheKey, ans);
    return ans;
  };

  const multiLiquidCache = new Map<string, MultiCableDp>();

  const optionLiquidVector = (opt: LootRollOption, liquids: readonly string[]): number[] =>
    liquids.map((liq) => optionLiquidVolume(opt, liq));

  const variantLiquidVector = (group: PlacementChoiceGroup, vIdx: number, liquids: readonly string[]): number[] =>
    liquids.map((liq) => variantLiquidVolume(group, vIdx, liq));

  interface MultiBudgetQuery {
    readonly budgetId: string;
    readonly liquids: readonly string[];
    readonly cap: number;
    readonly memo: Map<string, MultiCableDp>;
    readonly visiting: Set<string>;
  }

  const evalMultiOptionDp = (opt: LootRollOption, query: MultiBudgetQuery): MultiCableDp => {
    const byCable: (readonly number[])[][] = Array.from({ length: query.cap + 1 }, () => []);
    byCable[Math.min(query.cap, optionCableCount(opt))]!.push(optionLiquidVector(opt, query.liquids));
    let dp: MultiCableDp = { byCable, truncated: false };
    for (const sub of opt.subRolls) {
      if (!relevantBudgets.has(sub.budgetId)) {
        continue;
      }
      const subSingle = multiBudgetSingleRollDp({ ...query, budgetId: sub.budgetId });
      dp = convolveMultiCableDp(
        dp,
        repeatMultiCableDp(subSingle, sub.count, query.cap, query.liquids.length),
        query.cap,
      );
    }
    return dp;
  };

  const multiBudgetSingleRollDp = (query: MultiBudgetQuery): MultiCableDp => {
    const cached = query.memo.get(query.budgetId);
    if (cached) {
      return cached;
    }
    const budget = relevantBudgets.has(query.budgetId) ? budgets?.get(query.budgetId) : undefined;
    if (!budget || query.visiting.has(query.budgetId)) {
      return zeroMultiCableDp(query.cap, query.liquids.length);
    }
    query.visiting.add(query.budgetId);
    const optionDps = budget.options.map((opt) => evalMultiOptionDp(opt, query));
    query.visiting.delete(query.budgetId);
    const merged =
      optionDps.length > 0
        ? mergeMultiCableDps(optionDps, query.cap)
        : zeroMultiCableDp(query.cap, query.liquids.length);
    query.memo.set(query.budgetId, merged);
    return merged;
  };

  interface MultiGroupQuery {
    readonly groupId: string;
    readonly chosenCounts: ChosenCountsMap;
    readonly liquids: readonly string[];
    readonly cap: number;
    readonly budgetMemo: Map<string, MultiCableDp>;
  }

  const emptyMultiCableDp = (cap: number): MultiCableDp => ({
    byCable: Array.from({ length: cap + 1 }, () => []),
    truncated: false,
  });

  const applyBoundedMultiLiquidVariant = (params: {
    readonly layers: readonly MultiCableDp[];
    readonly vDp: MultiCableDp;
    readonly vCap: number;
    readonly remDraws: number;
    readonly cap: number;
  }): MultiCableDp[] => {
    const { layers, vDp, vCap, remDraws, cap } = params;
    const next = layers.map((layer) => layer);
    for (let used = 0; used < remDraws; used += 1) {
      if (layers[used]!.byCable.every((list) => list.length === 0)) {
        continue;
      }
      let acc = layers[used]!;
      const limit = Math.min(vCap, remDraws - used);
      for (let k = 1; k <= limit; k += 1) {
        acc = convolveMultiCableDp(acc, vDp, cap);
        next[used + k] = mergeMultiCableDps([next[used + k]!, acc], cap);
      }
    }
    return next;
  };

  const boundedMultiDrawMultiLiquidDp = (params: {
    readonly variantDps: readonly MultiCableDp[];
    readonly remCaps: readonly number[];
    readonly remDraws: number;
    readonly cap: number;
    readonly numLiquids: number;
  }): MultiCableDp => {
    const { variantDps, remCaps, remDraws, cap, numLiquids } = params;
    let layers: MultiCableDp[] = Array.from({ length: remDraws + 1 }, (_, i) =>
      i === 0 ? zeroMultiCableDp(cap, numLiquids) : emptyMultiCableDp(cap),
    );
    for (let v = 0; v < variantDps.length; v += 1) {
      const vCap = Math.min(remDraws, remCaps[v]!);
      if (vCap <= 0) {
        continue;
      }
      layers = applyBoundedMultiLiquidVariant({ layers, vDp: variantDps[v]!, vCap, remDraws, cap });
    }
    return layers[remDraws]!;
  };

  const evalMultiVariantDp = (group: PlacementChoiceGroup, vIdx: number, query: MultiGroupQuery): MultiCableDp => {
    const variant = group.variants[vIdx]!;
    const byCable: (readonly number[])[][] = Array.from({ length: query.cap + 1 }, () => []);
    byCable[Math.min(query.cap, variant.cableCount)]!.push(variantLiquidVector(group, vIdx, query.liquids));
    let dp: MultiCableDp = { byCable, truncated: false };
    for (const roll of variant.lootRolls) {
      if (!relevantBudgets.has(roll.budgetId)) {
        continue;
      }
      const single = multiBudgetSingleRollDp({
        budgetId: roll.budgetId,
        liquids: query.liquids,
        cap: query.cap,
        memo: query.budgetMemo,
        visiting: new Set(),
      });
      dp = convolveMultiCableDp(dp, repeatMultiCableDp(single, roll.rolls, query.cap, query.liquids.length), query.cap);
    }
    for (const childId of variant.childGroups) {
      if (relevantGroups.has(childId)) {
        dp = convolveMultiCableDp(dp, evalMultiGroupDp({ ...query, groupId: childId }), query.cap);
      }
    }
    return dp;
  };

  const evalFixedMultiGroupDp = (group: PlacementChoiceGroup, draws: number, query: MultiGroupQuery): MultiCableDp => {
    if (group.variants.length === 0) {
      return zeroMultiCableDp(query.cap, query.liquids.length);
    }
    const single = evalMultiVariantDp(group, 0, query);
    return draws > 1 ? repeatMultiCableDp(single, draws, query.cap, query.liquids.length) : single;
  };

  const evalSingleDrawMultiGroupDp = (
    group: PlacementChoiceGroup,
    locked: ReadonlyMap<number, number> | undefined,
    query: MultiGroupQuery,
  ): MultiCableDp => {
    if (locked && locked.size > 0) {
      if (locked.size > 1) {
        return emptyMultiCableDp(query.cap);
      }
      const [entry] = locked;
      const [vIdx, need] = entry!;
      if (need > 1 || vIdx < 0 || vIdx >= group.variants.length) {
        return emptyMultiCableDp(query.cap);
      }
      return evalMultiVariantDp(group, vIdx, query);
    }
    const variantDps = group.variants.map((_, vIdx) => evalMultiVariantDp(group, vIdx, query));
    return variantDps.length > 0
      ? mergeMultiCableDps(variantDps, query.cap)
      : zeroMultiCableDp(query.cap, query.liquids.length);
  };

  const applyLockedMultiDrawsMultiDp = (
    group: PlacementChoiceGroup,
    locked: ReadonlyMap<number, number> | undefined,
    draws: number,
    query: MultiGroupQuery,
  ): { readonly dp: MultiCableDp; readonly remCaps: number[]; readonly remDraws: number } | undefined => {
    let dp = zeroMultiCableDp(query.cap, query.liquids.length);
    let usedDraws = 0;
    const remCaps = group.variants.map((_, vIdx) => group.variantCaps?.[vIdx] ?? draws);
    for (const [vIdx, need] of locked ?? []) {
      if (vIdx < 0 || vIdx >= group.variants.length || need > remCaps[vIdx]!) {
        return undefined;
      }
      remCaps[vIdx] = remCaps[vIdx]! - need;
      usedDraws += need;
      dp = convolveMultiCableDp(
        dp,
        repeatMultiCableDp(evalMultiVariantDp(group, vIdx, query), need, query.cap, query.liquids.length),
        query.cap,
      );
    }
    const remDraws = draws - usedDraws;
    return remDraws < 0 ? undefined : { dp, remCaps, remDraws };
  };

  const evalMultiDrawMultiGroupDp = (
    group: PlacementChoiceGroup,
    locked: ReadonlyMap<number, number> | undefined,
    draws: number,
    query: MultiGroupQuery,
  ): MultiCableDp => {
    const lockedRes = applyLockedMultiDrawsMultiDp(group, locked, draws, query);
    if (!lockedRes) {
      return emptyMultiCableDp(query.cap);
    }
    const { dp, remCaps, remDraws } = lockedRes;
    if (remDraws === 0) {
      return dp;
    }
    const variantDps = group.variants.map((_, vIdx) => evalMultiVariantDp(group, vIdx, query));
    if (remCaps.every((c) => c >= remDraws)) {
      const mergedSingle = mergeMultiCableDps(variantDps, query.cap);
      return convolveMultiCableDp(
        dp,
        repeatMultiCableDp(mergedSingle, remDraws, query.cap, query.liquids.length),
        query.cap,
      );
    }
    return convolveMultiCableDp(
      dp,
      boundedMultiDrawMultiLiquidDp({
        variantDps,
        remCaps,
        remDraws,
        cap: query.cap,
        numLiquids: query.liquids.length,
      }),
      query.cap,
    );
  };

  const evalMultiGroupDp = (query: MultiGroupQuery): MultiCableDp => {
    const group = relevantGroups.has(query.groupId) ? groups?.get(query.groupId) : undefined;
    if (!group) {
      return zeroMultiCableDp(query.cap, query.liquids.length);
    }
    const draws = group.initialCount ?? 1;
    if (!choiceDependentGroups.has(query.groupId)) {
      return evalFixedMultiGroupDp(group, draws, query);
    }
    const locked = query.chosenCounts.get(query.groupId);
    if (draws === 1) {
      return evalSingleDrawMultiGroupDp(group, locked, query);
    }
    return evalMultiDrawMultiGroupDp(group, locked, draws, query);
  };

  const solveMultiLiquid = (
    choiceKey: string,
    chosenCounts: ChosenCountsMap,
    cableDeficit: number,
    liquids: readonly string[],
  ): MultiCableDp => {
    const cacheKey = `${choiceKey}|${cableDeficit}|${liquids.join(',')}`;
    const cached = multiLiquidCache.get(cacheKey);
    if (cached) {
      return cached;
    }
    const budgetMemo = new Map<string, MultiCableDp>();
    let dp = zeroMultiCableDp(cableDeficit, liquids.length);
    for (const group of rootGroups) {
      dp = convolveMultiCableDp(
        dp,
        evalMultiGroupDp({ groupId: group.id, chosenCounts, liquids, cap: cableDeficit, budgetMemo }),
        cableDeficit,
      );
    }
    for (const budget of rootBudgets) {
      const single = multiBudgetSingleRollDp({
        budgetId: budget.id,
        liquids,
        cap: cableDeficit,
        memo: budgetMemo,
        visiting: new Set(),
      });
      dp = convolveMultiCableDp(
        dp,
        repeatMultiCableDp(single, budget.initialRolls, cableDeficit, liquids.length),
        cableDeficit,
      );
    }
    multiLiquidCache.set(cacheKey, dp);
    return dp;
  };

  const resolveNeededLiquids = (
    choiceKey: string,
    chosenCounts: ChosenCountsMap,
    cableDeficit: number,
    neededLiquids: ReadonlySet<string>,
  ): SubsetLiquidResolution | undefined => {
    if (neededLiquids.size === 1) {
      const [liquid] = neededLiquids;
      const extraFuel = solveSingleLiquid(choiceKey, chosenCounts, cableDeficit, liquid!);
      if (extraFuel < 0) {
        return undefined;
      }
      const out = new Map(directLiquids);
      out.set(liquid!, addVol(out.get(liquid!) ?? 0, extraFuel));
      return { liquidMaps: [out], unproven: false };
    }
    const sortedLiquids = [...neededLiquids].sort(compareCodeUnits);
    const dp = solveMultiLiquid(choiceKey, chosenCounts, cableDeficit, sortedLiquids);
    const frontier = dp.byCable[cableDeficit]!;
    if (frontier.length === 0) {
      return undefined;
    }
    const liquidMaps = frontier.map((vec) => {
      const out = new Map(directLiquids);
      for (let i = 0; i < sortedLiquids.length; i += 1) {
        const liq = sortedLiquids[i]!;
        out.set(liq, addVol(out.get(liq) ?? 0, vec[i]!));
      }
      return out;
    });
    return { liquidMaps, unproven: dp.truncated };
  };

  const resolveSubsetLiquids = (
    chosenChoices: readonly ExclusiveTag[],
    cablesNeeded: number,
    neededLiquids: ReadonlySet<string>,
  ): SubsetLiquidResolution | undefined => {
    const directCables = input.directCableCount ?? 0;
    const cableDeficit = directCables === Number.POSITIVE_INFINITY ? 0 : Math.max(0, cablesNeeded - directCables);
    const { key, counts: chosenCounts } = relevantChosenCounts(chosenChoices);
    if (neededLiquids.size > 0) {
      return resolveNeededLiquids(key, chosenCounts, cableDeficit, neededLiquids);
    }
    if (cableDeficit === 0) {
      return { liquidMaps: [directLiquids], unproven: false };
    }
    return solveSingleLiquid(key, chosenCounts, cableDeficit, undefined) >= 0
      ? { liquidMaps: [directLiquids], unproven: false }
      : undefined;
  };

  return {
    hasExclusiveSources: true,
    liquidVolumeMicrolitres: input.liquidVolumeMicrolitres,
    resourceGroupIds: choiceDependentGroups,
    variantResourceKey,
    maxCablesForChoices,
    resolveSubsetLiquids,
  };
};

// ---- Global consumer & battery priority-run signatures ----

interface PriorityOrderMaps {
  readonly consumerRunById: ReadonlyMap<string, number>;
  readonly batteryRunById: ReadonlyMap<string, number>;
}

const sameConsumerRun = (a: ResolvedNode, b: ResolvedNode, targetId: string): boolean =>
  a.priority === b.priority &&
  a.id !== targetId &&
  b.id !== targetId &&
  (a.device.kind === 'consumer' ? a.device.demandWatts : -1) ===
    (b.device.kind === 'consumer' ? b.device.demandWatts : -1);

const sameBatteryRun = (a: ResolvedNode, b: ResolvedNode): boolean =>
  a.device.kind === 'battery' &&
  b.device.kind === 'battery' &&
  a.priority === b.priority &&
  a.device.capacityWh === b.device.capacityWh &&
  a.device.chargeEfficiency === b.device.chargeEfficiency &&
  a.device.dischargeEfficiency === b.device.dischargeEfficiency &&
  a.storedShare === b.storedShare;

const assignPriorityRuns = (
  nodes: ResolvedNode[],
  sameRun: (a: ResolvedNode, b: ResolvedNode) => boolean,
): Map<string, number> => {
  nodes.sort(comparePriority);
  const runById = new Map<string, number>();
  let run = 0;
  let prev: ResolvedNode | undefined;
  for (const node of nodes) {
    if (prev !== undefined && !sameRun(prev, node)) {
      run += 1;
    }
    runById.set(node.id, run);
    prev = node;
  }
  return runById;
};

const buildPriorityOrderMaps = (components: readonly BuiltComponent[], target: ResolvedNode): PriorityOrderMaps => {
  const consumers: ResolvedNode[] = [target];
  const batteries: ResolvedNode[] = [];
  for (const comp of components) {
    for (const node of comp.nodes) {
      if (node.id === target.id) {
        continue;
      }
      if (isCompetingConsumer(node, target.id)) {
        consumers.push(node);
      } else if (node.device.kind === 'battery') {
        batteries.push(node);
      }
    }
  }
  return {
    consumerRunById: assignPriorityRuns(consumers, (a, b) => sameConsumerRun(a, b, target.id)),
    batteryRunById: assignPriorityRuns(batteries, sameBatteryRun),
  };
};

const serializeNodeServiceSpec = (spec: NodeServiceSpec | undefined): string => {
  if (!spec) {
    return '';
  }
  const plans = spec.partPlans.map((p) => serializePartRequirements(p)).join('/');
  const quals = Object.entries(spec.qualities)
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
  const skills = Object.entries(spec.skills)
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([k, v]) => `${k}=${v}`)
    .join(',');
  return `${plans}#${quals}#${skills}#${spec.truncated ? 1 : 0}`;
};

const componentSignature = (
  comp: BuiltComponent,
  orderMaps: PriorityOrderMaps,
  constrainedGroups: ReadonlySet<string>,
  omitGroup?: string,
): string => {
  const nodes = comp.nodes
    .map((n) => {
      const cRun = orderMaps.consumerRunById.get(n.id) ?? -1;
      const bRun = orderMaps.batteryRunById.get(n.id) ?? -1;
      return `${n.furniture}|${n.priority}|c${cRun}|b${bRun}|${n.storedShare}|${n.enabled ? 1 : 0}|${n.fuelLitres}|${n.canProduce ? 1 : 0}|${serializeNodeServiceSpec(n.serviceSpec)}`;
    })
    .sort(compareCodeUnits);
  const relevantChoices = comp.exclusiveChoices.filter((t) => t.group !== omitGroup && constrainedGroups.has(t.group));
  return `${comp.wired ? 1 : 0}|${comp.socketCount}|${choicesSignature(relevantChoices)}|${nodes.join(';')}`;
};

const collectConstrainedChoiceGroups = (
  components: readonly BuiltComponent[],
  resourceGroupIds: ReadonlySet<string>,
): Set<string> => {
  const variantsByGroup = new Map<string, Set<number>>();
  for (const comp of components) {
    for (const tag of comp.exclusiveChoices) {
      let set = variantsByGroup.get(tag.group);
      if (!set) {
        set = new Set();
        variantsByGroup.set(tag.group, set);
      }
      set.add(tag.variant);
    }
  }
  const constrained = new Set<string>(resourceGroupIds);
  for (const [group, variants] of variantsByGroup) {
    if (variants.size >= 2) {
      constrained.add(group);
    }
  }
  return constrained;
};

const componentHasInexhaustibleProvider = (comp: BuiltComponent): boolean =>
  comp.nodes.some((n) => n.device.kind === 'inexhaustible' && n.canProduce);

const componentHasConsumableNode = (registry: Registry, comp: BuiltComponent): boolean =>
  comp.nodes.some((n) => isConsumableFurniture(registry, n.furniture));

const isPureGenHelperComponent = (comp: BuiltComponent): boolean =>
  comp.hasPowerProvider &&
  comp.nodes.every(
    (n) =>
      n.serviceSpec === undefined &&
      n.device.kind !== 'battery' &&
      !(n.canProduce && (n.device.kind !== 'generator' || n.fuelLitres === Number.POSITIVE_INFINITY)),
  );

const helperGroupBucket = (comp: BuiltComponent, riskyRelaySet: ReadonlySet<BuiltComponent>): number => {
  if (riskyRelaySet.has(comp)) {
    return 2;
  }
  return isPureGenHelperComponent(comp) ? 1 : 0;
};

const groupEquivalentHelpers = (params: {
  readonly registry: Registry;
  readonly helpers: readonly BuiltComponent[];
  readonly orderMaps: PriorityOrderMaps;
  readonly constrainedGroups: ReadonlySet<string>;
  readonly riskyRelaySet: ReadonlySet<BuiltComponent>;
}): BuiltComponent[][] => {
  const { registry, helpers, orderMaps, constrainedGroups, riskyRelaySet } = params;
  const bySig = new Map<string, BuiltComponent[]>();
  for (const helper of helpers) {
    const relayTag = riskyRelaySet.has(helper) ? '||R' : '';
    const baseSig = `${componentSignature(helper, orderMaps, constrainedGroups)}||${choicesSignature(helper.exclusiveChoices)}${relayTag}`;
    // Finite serviceable helpers are excluded from `trackPool`, so keep each physical instance distinct
    // rather than collapsing them onto a single representative whose fuel/service identity would be locked.
    const sig =
      componentHasFinitePowerResource(helper) && helper.nodes.some((n) => n.serviceSpec !== undefined)
        ? `${baseSig}||id=${helper.id}`
        : baseSig;
    let group = bySig.get(sig);
    if (!group) {
      group = [];
      bySig.set(sig, group);
    }
    group.push(helper);
  }
  const groups = [...bySig.values()];
  groups.sort(
    (a, b) =>
      helperGroupBucket(a[0]!, riskyRelaySet) - helperGroupBucket(b[0]!, riskyRelaySet) ||
      Number(
        componentHasInexhaustibleProvider(b[0]!) &&
          b[0]!.exclusiveChoices.length === 0 &&
          !componentHasConsumableNode(registry, b[0]!),
      ) -
        Number(
          componentHasInexhaustibleProvider(a[0]!) &&
            a[0]!.exclusiveChoices.length === 0 &&
            !componentHasConsumableNode(registry, a[0]!),
        ) ||
      Number(componentHasInexhaustibleProvider(b[0]!) && b[0]!.exclusiveChoices.length === 0) -
        Number(componentHasInexhaustibleProvider(a[0]!) && a[0]!.exclusiveChoices.length === 0) ||
      b[0]!.peakProviderWatts - a[0]!.peakProviderWatts ||
      Number(b[0]!.wired) - Number(a[0]!.wired) ||
      b[0]!.socketCount - a[0]!.socketCount,
  );
  return groups;
};

/** Exact minimum total cables needed to connect `extraCount` helpers using unconditional pure relays, or `Infinity`. */
const minCablesWithRelays = (
  extraCount: number,
  sumSockets: number,
  maxCables: number,
  relaySockets: readonly number[],
): number => {
  if (extraCount > maxCables) {
    return Number.POSITIVE_INFINITY;
  }
  let deficit = 2 * extraCount - sumSockets;
  if (deficit <= 0) {
    return extraCount;
  }
  let cablesUsed = extraCount;
  for (const sockets of relaySockets) {
    if (cablesUsed >= maxCables) {
      return Number.POSITIVE_INFINITY;
    }
    cablesUsed += 1;
    deficit -= sockets - 2;
    if (deficit <= 0) {
      return cablesUsed;
    }
  }
  return Number.POSITIVE_INFINITY;
};

const MAX_CRAFTED_COPIES_PER_TYPE = 16;
const MAX_CRAFTED_BATTERY_COPIES = 8;

const isWeakProducerNode = (
  node: ResolvedNode,
  totalDemand: number,
  segments: readonly PowerPhaseSegment[],
): boolean => {
  if (!node.canProduce) {
    return false;
  }
  const { device } = node;
  if (device.kind === 'inexhaustible' || device.kind === 'generator') {
    return device.outputWatts > EPSILON && device.outputWatts < totalDemand - EPSILON;
  }
  if (device.kind === 'solar') {
    let hasLit = false;
    let hasBelowDemand = false;
    for (const seg of segments) {
      const w = device.outputWatts[seg.phase] ?? 0;
      if (w > EPSILON) {
        hasLit = true;
      }
      if (w < totalDemand - EPSILON) {
        hasBelowDemand = true;
      }
    }
    return hasLit && hasBelowDemand;
  }
  return false;
};

const longestDarkStretchSeconds = (
  outputWatts: Readonly<Record<string, number>>,
  segments: readonly PowerPhaseSegment[],
): number => {
  if (segments.length === 0) {
    return 0;
  }
  let cycleSeconds = 0;
  let hasLit = false;
  for (const seg of segments) {
    cycleSeconds += seg.durationGameSeconds;
    if ((outputWatts[seg.phase] ?? 0) > EPSILON) {
      hasLit = true;
    }
  }
  if (!hasLit) {
    return cycleSeconds;
  }
  let cur = 0;
  let maxDark = 0;
  const totalSteps = segments.length * 2;
  for (let i = 0; i < totalSteps; i += 1) {
    const seg = segments[i % segments.length]!;
    if ((outputWatts[seg.phase] ?? 0) <= EPSILON) {
      cur += seg.durationGameSeconds;
      if (cur > maxDark) {
        maxDark = cur;
      }
    } else {
      cur = 0;
    }
  }
  return Math.min(cycleSeconds, maxDark);
};

const guardedCeilCopies = (ratio: number): number => {
  const raw = Math.ceil(ratio);
  // Guard exact integer ratios against integer microjoule truncation in `storageTransfer`.
  return Math.abs(ratio - raw) < 1e-6 ? raw + 1 : raw;
};

const solarDarkRechargeCopies = (params: {
  readonly outputWatts: Readonly<Record<string, number>>;
  readonly demand: number;
  readonly segments: readonly PowerPhaseSegment[];
  readonly minRoundTripEff: number;
}): number => {
  const { outputWatts, demand, segments, minRoundTripEff } = params;
  const maxDarkWh = (demand * longestDarkStretchSeconds(outputWatts, segments)) / 3600;
  if (maxDarkWh <= EPSILON) {
    return 0;
  }
  let copies = 0;
  for (const seg of segments) {
    const w = outputWatts[seg.phase] ?? 0;
    if (w <= EPSILON || seg.durationGameSeconds <= EPSILON) {
      continue;
    }
    const segHours = seg.durationGameSeconds / 3600;
    const needWatts = demand + maxDarkWh / (segHours * minRoundTripEff);
    copies = Math.max(copies, guardedCeilCopies(needWatts / w));
  }
  return copies;
};

const solarUsefulCopies = (params: {
  readonly outputWatts: Readonly<Record<string, number>>;
  readonly demand: number;
  readonly segments: readonly PowerPhaseSegment[];
  readonly hasBattery: boolean;
  readonly minRoundTripEff: number;
}): number => {
  const { outputWatts, demand, segments, hasBattery, minRoundTripEff } = params;
  let minPos = Number.POSITIVE_INFINITY;
  let dailyWh = 0;
  let cycleSeconds = 0;
  for (const seg of segments) {
    const w = outputWatts[seg.phase] ?? 0;
    if (w > EPSILON && w < minPos) {
      minPos = w;
    }
    dailyWh += (w * seg.durationGameSeconds) / 3600;
    cycleSeconds += seg.durationGameSeconds;
  }
  if (minPos === Number.POSITIVE_INFINITY) {
    return 0;
  }
  let copies = Math.max(1, Math.ceil(demand / minPos));
  if (!hasBattery || minRoundTripEff <= EPSILON) {
    return copies;
  }
  const effectiveCycleSeconds = cycleSeconds > EPSILON ? cycleSeconds : SECONDS_PER_DAY;
  const dailyNeedWh = (demand * effectiveCycleSeconds) / 3600 / minRoundTripEff;
  if (dailyWh > EPSILON) {
    copies = Math.max(copies, guardedCeilCopies(dailyNeedWh / dailyWh));
  }
  return Math.max(copies, solarDarkRechargeCopies({ outputWatts, demand, segments, minRoundTripEff }));
};

const recordFiniteGeneratorNode = (
  node: ResolvedNode,
  liquidVolumeMicrolitres: ReadonlyMap<string, number>,
  maxWhPerLitreByLiquid: Map<string, number>,
): number => {
  if (!node.canProduce || node.device.kind !== 'generator') {
    return 0;
  }
  const { outputWatts, burnLitresPerGameHour, tank } = node.device;
  if (outputWatts <= EPSILON || burnLitresPerGameHour <= EPSILON) {
    return 0;
  }
  const whPerLitre = outputWatts / burnLitresPerGameHour;
  const ownWh = node.fuelLitres > EPSILON ? node.fuelLitres * whPerLitre : 0;
  const liq = tank?.liquid;
  if (liq !== undefined) {
    const vol = liquidVolumeMicrolitres.get(liq) ?? 0;
    if (vol > EPSILON && Number.isFinite(vol) && whPerLitre > (maxWhPerLitreByLiquid.get(liq) ?? 0)) {
      maxWhPerLitreByLiquid.set(liq, whPerLitre);
    }
  }
  return ownWh;
};

const computeFiniteGeneratorMaxWh = (
  nodeGroups: readonly (readonly ResolvedNode[])[],
  liquidVolumeMicrolitres: ReadonlyMap<string, number>,
): number => {
  let totalWh = 0;
  const maxWhPerLitreByLiquid = new Map<string, number>();
  for (const nodes of nodeGroups) {
    for (const node of nodes) {
      totalWh += recordFiniteGeneratorNode(node, liquidVolumeMicrolitres, maxWhPerLitreByLiquid);
    }
  }
  for (const [liq, whPerLitre] of maxWhPerLitreByLiquid) {
    const volLitres = (liquidVolumeMicrolitres.get(liq) ?? 0) / MICROLITRES_PER_LITRE;
    totalWh += volLitres * whPerLitre;
  }
  return totalWh;
};

const batteryUsefulCopies = (params: {
  readonly capacityWh: number;
  readonly chargeEfficiency: number;
  readonly dischargeEfficiency: number;
  readonly demand: number;
  readonly segments: readonly PowerPhaseSegment[];
  readonly hasProducer: boolean;
  readonly hasWeakProducer: boolean;
  readonly finiteGeneratorMaxWh: number;
}): { readonly copies: number; readonly capped: boolean } => {
  const {
    capacityWh,
    chargeEfficiency,
    dischargeEfficiency,
    demand,
    segments,
    hasProducer,
    hasWeakProducer,
    finiteGeneratorMaxWh,
  } = params;
  if (!hasProducer || capacityWh <= EPSILON || dischargeEfficiency <= EPSILON) {
    return { copies: 0, capped: false };
  }
  if (hasWeakProducer) {
    return { copies: MAX_CRAFTED_BATTERY_COPIES, capped: true };
  }
  const cycleSeconds = segments.reduce((sum, seg) => sum + seg.durationGameSeconds, 0) || SECONDS_PER_DAY;
  const maxDayWh = (demand * cycleSeconds) / 3600 / dischargeEfficiency;
  const maxFiniteGenChargeWh =
    finiteGeneratorMaxWh > EPSILON && chargeEfficiency > EPSILON ? finiteGeneratorMaxWh * chargeEfficiency : 0;
  const raw = Math.max(1, Math.ceil(Math.max(maxDayWh, maxFiniteGenChargeWh) / capacityWh));
  return { copies: Math.min(MAX_CRAFTED_BATTERY_COPIES, raw), capped: raw > MAX_CRAFTED_BATTERY_COPIES };
};

const maxUsefulCopiesForProvider = (params: {
  readonly provider: ResolvedNode;
  readonly totalDemandWatts: number;
  readonly segments: readonly PowerPhaseSegment[];
  readonly hasBattery: boolean;
  readonly hasProducer: boolean;
  readonly hasWeakProducer?: boolean | undefined;
  readonly finiteGeneratorMaxWh?: number | undefined;
  readonly minRoundTripEff: number;
}): { readonly copies: number; readonly capped: boolean } => {
  const {
    provider,
    totalDemandWatts,
    segments,
    hasBattery,
    hasProducer,
    hasWeakProducer,
    finiteGeneratorMaxWh,
    minRoundTripEff,
  } = params;
  const demand = Math.max(EPSILON, totalDemandWatts);
  const { device } = provider;
  if (device.kind === 'battery') {
    return batteryUsefulCopies({
      capacityWh: device.capacityWh,
      chargeEfficiency: device.chargeEfficiency,
      dischargeEfficiency: device.dischargeEfficiency,
      demand,
      segments,
      hasProducer,
      hasWeakProducer: hasWeakProducer === true,
      finiteGeneratorMaxWh: finiteGeneratorMaxWh ?? 0,
    });
  }
  if (!provider.canProduce) {
    return { copies: 0, capped: false };
  }
  let raw = 0;
  if (device.kind === 'inexhaustible' || device.kind === 'generator') {
    raw = device.outputWatts > EPSILON ? Math.max(1, Math.ceil(demand / device.outputWatts)) : 0;
  } else if (device.kind === 'solar') {
    raw = solarUsefulCopies({
      outputWatts: device.outputWatts,
      demand,
      segments,
      hasBattery,
      minRoundTripEff,
    });
  }
  if (raw <= 0) {
    return { copies: 0, capped: false };
  }
  return { copies: Math.min(MAX_CRAFTED_COPIES_PER_TYPE, raw), capped: raw > MAX_CRAFTED_COPIES_PER_TYPE };
};

const craftedProvidersAsComponents = (params: {
  readonly providers: readonly ResolvedNode[];
  readonly totalDemandWatts: number;
  readonly segments: readonly PowerPhaseSegment[];
  readonly hasBattery: boolean;
  readonly hasProducer: boolean;
  readonly hasWeakProducer: boolean;
  readonly finiteGeneratorMaxWh: number;
  readonly minRoundTripEff: number;
  readonly maxCables: number;
}): { readonly components: BuiltComponent[]; readonly copyCapByFurniture: Map<string, number> } => {
  const {
    providers,
    totalDemandWatts,
    segments,
    hasBattery,
    hasProducer,
    hasWeakProducer,
    finiteGeneratorMaxWh,
    minRoundTripEff,
    maxCables,
  } = params;
  const copyCapByFurniture = new Map<string, number>();
  if (maxCables <= 0) {
    return { components: [], copyCapByFurniture };
  }
  const out: BuiltComponent[] = [];
  for (const node of providers) {
    if (node.socketCount <= 0) {
      continue;
    }
    const { copies } = maxUsefulCopiesForProvider({
      provider: node,
      totalDemandWatts,
      segments,
      hasBattery,
      hasProducer,
      hasWeakProducer,
      finiteGeneratorMaxWh,
      minRoundTripEff,
    });
    const limit = Math.min(maxCables, copies);
    copyCapByFurniture.set(node.furniture, limit);
    for (let k = 0; k < limit; k += 1) {
      const id = k === 0 ? `~crafted-sock:${node.furniture}` : `~crafted-sock:${node.furniture}#${k + 1}`;
      const copyNode: ResolvedNode = { ...node, id };
      out.push(makeComponent(`~crafted-comp:${node.furniture}#${k + 1}`, false, [], [copyNode]));
    }
  }
  return { components: out, copyCapByFurniture };
};

const subsetHasSupply = (subset: readonly BuiltComponent[], craftedProviderCount: number): boolean => {
  for (const comp of subset) {
    if (comp.hasPowerProvider || (comp.wired && craftedProviderCount > 0)) {
      return true;
    }
  }
  return false;
};

const collectSubsetNodes = (
  subset: readonly BuiltComponent[],
  target: ResolvedNode,
  extraTargetInBase: boolean,
  craftedProviders: readonly ResolvedNode[],
): ResolvedNode[] => {
  const nodes: ResolvedNode[] = [];
  let hasWired = false;
  for (const comp of subset) {
    hasWired = hasWired || comp.wired;
    nodes.push(...comp.nodes);
  }
  if (extraTargetInBase) {
    nodes.push(target);
  }
  if (!hasWired) {
    return nodes;
  }
  for (const crafted of craftedProviders) {
    if (!nodes.includes(crafted)) {
      nodes.push(crafted);
    }
  }
  return nodes;
};

const collectNeededLiquids = (nodes: readonly ResolvedNode[]): Set<string> => {
  const liquids = new Set<string>();
  for (const node of nodes) {
    if (node.canProduce && node.device.kind === 'generator' && node.device.tank) {
      liquids.add(node.device.tank.liquid);
    }
  }
  return liquids;
};

const bucketHelpersByVariant = (
  active: readonly BuiltComponent[],
  dropped: ReadonlySet<BuiltComponent>,
  groupId: string,
): Map<number, BuiltComponent[]> => {
  const buckets = new Map<number, BuiltComponent[]>();
  for (const helper of active) {
    if (dropped.has(helper)) {
      continue;
    }
    const tag = helper.exclusiveChoices.find((t) => t.group === groupId);
    if (!tag) {
      continue;
    }
    let list = buckets.get(tag.variant);
    if (!list) {
      list = [];
      buckets.set(tag.variant, list);
    }
    list.push(helper);
  }
  return buckets;
};

const dropDuplicateVariantsInGroup = (params: {
  readonly groupId: string;
  readonly buckets: ReadonlyMap<number, readonly BuiltComponent[]>;
  readonly allPlacedComponents: readonly BuiltComponent[];
  readonly orderMaps: PriorityOrderMaps;
  readonly constrainedGroups: ReadonlySet<string>;
  readonly resourceSolver: ExclusiveResourceSolver;
  readonly allGroups: ReadonlyMap<string, PlacementChoiceGroup> | undefined;
  readonly powerChoiceGroups: ReadonlySet<string>;
  readonly directPlacedBlocks: ReadonlySet<string> | undefined;
  readonly conditionalBlockers: readonly ConditionalBlockerNode[] | undefined;
  readonly groupMemo: Map<string, string>;
  readonly dropped: Set<BuiltComponent>;
}): void => {
  const {
    groupId,
    buckets,
    allPlacedComponents,
    orderMaps,
    constrainedGroups,
    resourceSolver,
    allGroups,
    powerChoiceGroups,
    directPlacedBlocks,
    conditionalBlockers,
    groupMemo,
    dropped,
  } = params;
  const allPowerByVariant = new Map<number, BuiltComponent[]>();
  for (const comp of allPlacedComponents) {
    const tag = comp.exclusiveChoices.find((t) => t.group === groupId);
    if (!tag) {
      continue;
    }
    let list = allPowerByVariant.get(tag.variant);
    if (!list) {
      list = [];
      allPowerByVariant.set(tag.variant, list);
    }
    list.push(comp);
  }
  const formatVariantCompSigs = (list: readonly BuiltComponent[]): string =>
    list
      .map(
        (h) =>
          `${componentSignature(h, orderMaps, constrainedGroups, groupId)}||${choicesSignature(h.exclusiveChoices.filter((t) => t.group !== groupId))}`,
      )
      .sort(compareCodeUnits)
      .join('##');
  const seenKeys = new Set<string>();
  const variants = [...buckets.keys()].sort((a, b) => a - b);
  for (const variant of variants) {
    const bucket = buckets.get(variant)!;
    const allForVariant = allPowerByVariant.get(variant) ?? bucket;
    const fullExecSig = fullVariantExecutionSignature({
      allGroups,
      groupId,
      variant,
      powerChoiceGroups,
      directPlacedBlocks,
      conditionalBlockers,
      groupMemo,
      visiting: new Set(),
    });
    const key = `${resourceSolver.variantResourceKey(groupId, variant)}||${fullExecSig}||all=${formatVariantCompSigs(allForVariant)}||act=${formatVariantCompSigs(bucket)}`;
    if (seenKeys.has(key)) {
      for (const h of bucket) {
        dropped.add(h);
      }
    } else {
      seenKeys.add(key);
    }
  }
};

const collapseGlobalSymmetricChoiceVariants = (params: {
  readonly placedComponents: readonly BuiltComponent[];
  readonly orderMaps: PriorityOrderMaps;
  readonly constrainedGroups: ReadonlySet<string>;
  readonly resourceSolver: ExclusiveResourceSolver;
  readonly allGroups: ReadonlyMap<string, PlacementChoiceGroup> | undefined;
  readonly powerChoiceGroups: ReadonlySet<string>;
  readonly directPlacedBlocks: ReadonlySet<string> | undefined;
  readonly conditionalBlockers: readonly ConditionalBlockerNode[] | undefined;
}): BuiltComponent[] => {
  const {
    placedComponents,
    orderMaps,
    constrainedGroups,
    resourceSolver,
    allGroups,
    powerChoiceGroups,
    directPlacedBlocks,
    conditionalBlockers,
  } = params;
  const dropped = new Set<BuiltComponent>();
  const groupMemo = new Map<string, string>();
  for (const groupId of constrainedGroups) {
    if ((allGroups?.get(groupId)?.initialCount ?? 1) > 1) {
      continue;
    }
    const buckets = bucketHelpersByVariant(placedComponents, dropped, groupId);
    if (buckets.size >= 2) {
      dropDuplicateVariantsInGroup({
        groupId,
        buckets,
        allPlacedComponents: placedComponents,
        orderMaps,
        constrainedGroups,
        resourceSolver,
        allGroups,
        powerChoiceGroups,
        directPlacedBlocks,
        conditionalBlockers,
        groupMemo,
        dropped,
      });
    }
  }
  return dropped.size === 0 ? [...placedComponents] : placedComponents.filter((c) => !dropped.has(c));
};

/**
 * Exact symmetry reduction for mutually exclusive placement variants: when a choice group `G` does not appear on
 * `baseComponent`, two pure-`G` variants with identical full execution resource deltas and identical placed
 * power-component multisets are isomorphic, so keeping one representative preserves exact cover and downstream
 * constructive provenance while collapsing pure rotational copies.
 */
const collapseSymmetricChoiceVariants = (params: {
  readonly baseComponent: BuiltComponent;
  readonly active: readonly BuiltComponent[];
  readonly allPlacedComponents: readonly BuiltComponent[];
  readonly orderMaps: PriorityOrderMaps;
  readonly constrainedGroups: ReadonlySet<string>;
  readonly resourceSolver: ExclusiveResourceSolver;
  readonly allGroups: ReadonlyMap<string, PlacementChoiceGroup> | undefined;
  readonly powerChoiceGroups: ReadonlySet<string>;
  readonly directPlacedBlocks: ReadonlySet<string> | undefined;
  readonly conditionalBlockers: readonly ConditionalBlockerNode[] | undefined;
}): { readonly active: BuiltComponent[]; readonly constrainedGroups: Set<string> } => {
  const {
    baseComponent,
    active,
    allPlacedComponents,
    orderMaps,
    constrainedGroups,
    resourceSolver,
    allGroups,
    powerChoiceGroups,
    directPlacedBlocks,
    conditionalBlockers,
  } = params;
  const baseGroups = new Set(baseComponent.exclusiveChoices.map((t) => t.group));
  const dropped = new Set<BuiltComponent>();
  const groupMemo = new Map<string, string>();

  for (const groupId of constrainedGroups) {
    if (baseGroups.has(groupId) || (allGroups?.get(groupId)?.initialCount ?? 1) > 1) {
      continue;
    }
    const buckets = bucketHelpersByVariant(active, dropped, groupId);
    if (buckets.size >= 2) {
      dropDuplicateVariantsInGroup({
        groupId,
        buckets,
        allPlacedComponents,
        orderMaps,
        constrainedGroups,
        resourceSolver,
        allGroups,
        powerChoiceGroups,
        directPlacedBlocks,
        conditionalBlockers,
        groupMemo,
        dropped,
      });
    }
  }

  if (dropped.size === 0) {
    return { active: [...active], constrainedGroups: new Set(constrainedGroups) };
  }
  const filtered = active.filter((h) => !dropped.has(h));
  const nextConstrained = collectConstrainedChoiceGroups([baseComponent, ...filtered], resourceSolver.resourceGroupIds);
  return { active: filtered, constrainedGroups: nextConstrained };
};

interface GlobalPriorityInfo {
  readonly globalOrderMaps: PriorityOrderMaps;
  readonly globalConstrainedGroups: ReadonlySet<string>;
  readonly targetSlot: (target: ResolvedNode) => number;
}

const partitionGlobalPowerNodes = (
  allComponents: readonly BuiltComponent[],
): {
  readonly competing: ResolvedNode[];
  readonly targets: ResolvedNode[];
  readonly batteries: ResolvedNode[];
} => {
  const competing: ResolvedNode[] = [];
  const targets: ResolvedNode[] = [];
  const batteries: ResolvedNode[] = [];
  for (const comp of allComponents) {
    for (const node of comp.nodes) {
      if (node.device.kind === 'battery') {
        batteries.push(node);
      } else if (node.isMachine || node.isCharger) {
        targets.push(node);
      } else if (node.device.kind === 'consumer' && node.enabled) {
        competing.push(node);
      }
    }
  }
  competing.sort(comparePriority);
  targets.sort(comparePriority);
  return { competing, targets, batteries };
};

const lowerBoundPriority = (sorted: readonly ResolvedNode[], target: ResolvedNode): number => {
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (comparePriority(sorted[mid]!, target) < 0) {
      lo = mid + 1;
    } else {
      hi = mid;
    }
  }
  return lo;
};

const buildConsumerRunMap = (
  competing: readonly ResolvedNode[],
  splitBeforeCompetingIdx: ReadonlySet<number>,
): Map<string, number> => {
  const consumerRunById = new Map<string, number>();
  let run = 0;
  for (let i = 0; i < competing.length; i += 1) {
    const node = competing[i]!;
    if (i > 0 && (splitBeforeCompetingIdx.has(i) || !sameConsumerRun(competing[i - 1]!, node, ''))) {
      run += 1;
    }
    consumerRunById.set(node.id, run);
  }
  return consumerRunById;
};

const buildGlobalPriorityInfo = (
  allComponents: readonly BuiltComponent[],
  resourceGroupIds: ReadonlySet<string>,
): GlobalPriorityInfo => {
  const { competing, targets, batteries } = partitionGlobalPowerNodes(allComponents);
  const targetSlot = (target: ResolvedNode): number => lowerBoundPriority(competing, target);
  const splitBeforeCompetingIdx = new Set<number>();
  for (const t of targets) {
    splitBeforeCompetingIdx.add(targetSlot(t));
  }
  return {
    globalOrderMaps: {
      consumerRunById: buildConsumerRunMap(competing, splitBeforeCompetingIdx),
      batteryRunById: assignPriorityRuns(batteries, sameBatteryRun),
    },
    globalConstrainedGroups: collectConstrainedChoiceGroups(allComponents, resourceGroupIds),
    targetSlot,
  };
};

const providersNeedRelays = (active: readonly BuiltComponent[], baseSocketCount: number): boolean => {
  let deficit = 0;
  for (const p of active) {
    if (p.socketCount < 2) {
      deficit += 2 - p.socketCount;
    }
  }
  return deficit > baseSocketCount;
};

const helperCanDisplaceBlocker = (
  helper: BuiltComponent,
  blockers: readonly ResolvedNode[],
  targetId: string,
): boolean => {
  if (blockers.length === 0) {
    return false;
  }
  for (const node of helper.nodes) {
    if (!isCompetingConsumer(node, targetId) || node.device.kind !== 'consumer') {
      continue;
    }
    const helperWatts = node.device.demandWatts;
    for (const blocker of blockers) {
      if (
        blocker.device.kind === 'consumer' &&
        helperWatts < blocker.device.demandWatts - EPSILON &&
        comparePriority(node, blocker) < 0
      ) {
        return true;
      }
    }
  }
  return false;
};

const collectTargetBlockers = (
  baseComponent: BuiltComponent,
  providers: readonly BuiltComponent[],
  target: ResolvedNode,
): ResolvedNode[] => {
  const blockers: ResolvedNode[] = [];
  for (const comp of [baseComponent, ...providers]) {
    for (const node of comp.nodes) {
      if (isCompetingConsumer(node, target.id) && comparePriority(node, target) < 0) {
        blockers.push(node);
      }
    }
  }
  return blockers;
};

const helperHasActiveConsumer = (helper: BuiltComponent, targetId: string): boolean =>
  helper.nodes.some((node) => isCompetingConsumer(node, targetId));

const pushRelayCandidate = (params: {
  readonly registry: Registry;
  readonly helper: BuiltComponent;
  readonly targetId: string;
  readonly riskyRelays: BuiltComponent[];
  readonly relaySockets: number[];
}): void => {
  const { registry, helper, targetId, riskyRelays, relaySockets } = params;
  if (helper.socketCount < 3) {
    return;
  }
  // Only electrically inert, unconditional, non-consumable helpers can be abstracted to pure socket counts;
  // any load-bearing, choice-tagged, or dismantlable relay must enter `evaluateConcreteSubset`
  // so its demand, placement choice, and survival participate in the witness.
  if (
    helper.exclusiveChoices.length > 0 ||
    helperHasActiveConsumer(helper, targetId) ||
    componentHasConsumableNode(registry, helper)
  ) {
    riskyRelays.push(helper);
  } else {
    relaySockets.push(helper.socketCount);
  }
};

const splitActiveAndRelays = (params: {
  readonly registry: Registry;
  readonly helpers: readonly BuiltComponent[];
  readonly baseComponent: BuiltComponent;
  readonly target: ResolvedNode;
  readonly craftedProviderCount: number;
  readonly allGroups: ReadonlyMap<string, PlacementChoiceGroup> | undefined;
}): {
  readonly active: BuiltComponent[];
  readonly riskyRelaySet: ReadonlySet<BuiltComponent>;
  readonly relaySockets: number[];
} => {
  const { registry, helpers, baseComponent, target, craftedProviderCount, allGroups } = params;
  const compatible = helpers.filter(
    (h) =>
      !(baseComponent.wired && h.socketCount < 3 && h.nodes.every((n) => n.fromCrafted)) &&
      choicesCompatible(baseComponent.exclusiveChoices, h.exclusiveChoices, allGroups),
  );
  const providers: BuiltComponent[] = [];
  const pureConsumers: BuiltComponent[] = [];
  const otherHelpers: BuiltComponent[] = [];
  for (const helper of compatible) {
    if (helper.hasPowerProvider || (helper.wired && craftedProviderCount > 0)) {
      providers.push(helper);
    } else if (helper.hasCompetingConsumer) {
      pureConsumers.push(helper);
    } else {
      otherHelpers.push(helper);
    }
  }
  const blockers = collectTargetBlockers(baseComponent, providers, target);
  const active: BuiltComponent[] = [...providers];
  const riskyRelays: BuiltComponent[] = [];
  const relaySockets: number[] = [];
  for (const helper of pureConsumers) {
    if (helperCanDisplaceBlocker(helper, blockers, target.id)) {
      active.push(helper);
    } else {
      pushRelayCandidate({ registry, helper, targetId: target.id, riskyRelays, relaySockets });
    }
  }
  for (const helper of otherHelpers) {
    pushRelayCandidate({ registry, helper, targetId: target.id, riskyRelays, relaySockets });
  }
  if (!providersNeedRelays(active, baseComponent.socketCount)) {
    return { active, riskyRelaySet: new Set(), relaySockets: [] };
  }
  relaySockets.sort((a, b) => b - a);
  return { active: [...active, ...riskyRelays], riskyRelaySet: new Set(riskyRelays), relaySockets };
};

interface TargetEvalOutcome {
  readonly cover: number;
  readonly unproven: boolean;
  readonly witnesses: readonly PowerGridWitness[];
  readonly hasUnconditionalInfinite: boolean;
  readonly minFreeInfiniteCables: number;
}

const toPowerWitnessNode = (node: ResolvedNode): PowerWitnessNode => ({
  id: node.id,
  furniture: node.furniture,
  device: node.device,
  priority: node.priority,
  storedShare: node.storedShare,
  enabled: node.enabled,
  fuelLitres: node.fuelLitres,
  isMachine: node.isMachine,
  isCharger: node.isCharger,
  canProduce: node.canProduce,
});

const isSelfSustainingWithoutFiniteFuel = (
  nodes: readonly ResolvedNode[],
  target: ResolvedNode,
  segments: readonly PowerPhaseSegment[],
): boolean => {
  const hasFiniteGen = nodes.some(
    (node) => node.device.kind === 'generator' && node.fuelLitres !== Number.POSITIVE_INFINITY,
  );
  if (!hasFiniteGen) {
    return true;
  }
  const stripped = nodes.map((node) =>
    node.device.kind === 'generator' && node.fuelLitres !== Number.POSITIVE_INFINITY
      ? { ...node, fuelLitres: 0, canProduce: false }
      : node,
  );
  return componentServeCoverSeconds(stripped, target, segments, new Map()).cover === Number.POSITIVE_INFINITY;
};

const isSelfSustainingWithoutFinitePower = (
  nodes: readonly ResolvedNode[],
  target: ResolvedNode,
  segments: readonly PowerPhaseSegment[],
): boolean => {
  const hasFinitePower = nodes.some(
    (node) =>
      (node.device.kind === 'generator' && node.fuelLitres !== Number.POSITIVE_INFINITY) ||
      (node.device.kind === 'battery' && node.device.capacityWh > 0),
  );
  if (!hasFinitePower) {
    return true;
  }
  const stripped = nodes.map((node) => {
    if (node.device.kind === 'generator' && node.fuelLitres !== Number.POSITIVE_INFINITY) {
      return { ...node, fuelLitres: 0, canProduce: false };
    }
    if (node.device.kind === 'battery' && node.device.capacityWh > 0) {
      return { ...node, storedShare: 0, device: { ...node.device, capacityWh: 0 } };
    }
    return node;
  });
  return componentServeCoverSeconds(stripped, target, segments, new Map()).cover === Number.POSITIVE_INFINITY;
};

const hasExtractableRequiredPowerSlot = (registry: Registry, furnitureId: string): boolean => {
  const requires = registry.furniture.get(furnitureId)?.power?.requires;
  if (!requires || requires.length === 0) {
    return false;
  }
  const bp = housingBlueprint(registry, furnitureId);
  if (!bp) {
    return false;
  }
  const reqSlots = new Set(requires.map((r) => r.slot));
  return bp.slots.some((slot) => reqSlots.has(slot.id) && (slot.initial !== undefined || slot.failed !== undefined));
};

const consumableFurnitureCache = new WeakMap<Registry, Map<string, boolean>>();

const isConsumableFurniture = (registry: Registry, furnitureId: string): boolean => {
  let byId = consumableFurnitureCache.get(registry);
  if (!byId) {
    byId = new Map();
    consumableFurnitureCache.set(registry, byId);
  }
  const cached = byId.get(furnitureId);
  if (cached !== undefined) {
    return cached;
  }
  const def = registry.furniture.get(furnitureId);
  const res = Boolean(
    def &&
      (def.ruin !== undefined ||
        def.window?.shards !== undefined ||
        def.takeApart?.yield !== undefined ||
        hasExtractableRequiredPowerSlot(registry, furnitureId)),
  );
  byId.set(furnitureId, res);
  return res;
};

const isNonConsumableAddedHelpers = (registry: Registry, chosen: readonly BuiltComponent[]): boolean => {
  for (let i = 1; i < chosen.length; i += 1) {
    for (const node of chosen[i]!.nodes) {
      if (isConsumableFurniture(registry, node.furniture)) {
        return false;
      }
    }
  }
  return true;
};

const isFreeInfiniteWitness = (registry: Registry, witness: PowerGridWitness, extraTargetInBase: boolean): boolean =>
  witness.isZeroPowerResourceInfinite &&
  witness.exclusiveChoices.length === 0 &&
  witness.requiredCraftedEntities.length <= (extraTargetInBase ? 1 : 0) &&
  witness.requiredServiceNodes.length === 0 &&
  witness.nodes.every((n) => !isConsumableFurniture(registry, n.furniture));

const isBaseFreeInfiniteWitness = (params: {
  readonly registry: Registry;
  readonly witness: PowerGridWitness;
  readonly baseChoices: readonly ExclusiveTag[];
  readonly extraTargetInBase: boolean;
  readonly chosen: readonly BuiltComponent[];
}): boolean => {
  const { registry, witness, baseChoices, extraTargetInBase, chosen } = params;
  return (
    witness.isZeroPowerResourceInfinite &&
    witness.requiredCraftedEntities.length <= (extraTargetInBase ? 1 : 0) &&
    witness.requiredServiceNodes.length === 0 &&
    choicesSubsumedBy(witness.exclusiveChoices, baseChoices) &&
    isNonConsumableAddedHelpers(registry, chosen)
  );
};

const serviceNodesSignature = (serviceNodes: readonly PowerWitnessServiceNode[]): string => {
  if (serviceNodes.length === 0) {
    return '';
  }
  return serviceNodes
    .map((sn) => `${sn.nodeId}=${serializePartRequirements(sn.partRequirements)}`)
    .sort(compareCodeUnits)
    .join(';');
};

const consumableFurnitureSignature = (registry: Registry, nodes: readonly { readonly furniture: string }[]): string => {
  const consumable: string[] = [];
  for (const n of nodes) {
    if (isConsumableFurniture(registry, n.furniture)) {
      consumable.push(n.furniture);
    }
  }
  if (consumable.length === 0) {
    return '';
  }
  consumable.sort(compareCodeUnits);
  return consumable.join(',');
};

const rawWitnessDedupeKey = (params: {
  readonly registry: Registry;
  readonly nodes: readonly ResolvedNode[];
  readonly chosenChoices: readonly ExclusiveTag[];
  readonly cablesNeeded: number;
  readonly requiredCraftedEntities: readonly string[];
  readonly requiredServiceNodes: readonly PowerWitnessServiceNode[];
  readonly tankLiquids: readonly string[];
}): string => {
  const { registry, nodes, chosenChoices, cablesNeeded, requiredCraftedEntities, requiredServiceNodes, tankLiquids } =
    params;
  const genIds: string[] = [];
  const batIds: string[] = [];
  for (const n of nodes) {
    if (n.device.kind === 'generator') {
      genIds.push(n.id);
    } else if (n.device.kind === 'battery') {
      batIds.push(n.id);
    }
  }
  genIds.sort(compareCodeUnits);
  batIds.sort(compareCodeUnits);
  const consumableSig = consumableFurnitureSignature(registry, nodes);
  const serviceSig = serviceNodesSignature(requiredServiceNodes);
  return `${choicesSignature(chosenChoices)}|${cablesNeeded}|${requiredCraftedEntities.join(',')}|${tankLiquids.join(',')}|${genIds.join(',')}|${batIds.join(',')}|${consumableSig}|${serviceSig}`;
};

const MAX_CRAFTED_PROVIDER_SUBSETS = 128;
const MAX_SERVICE_SUBSETS = 32;
const MAX_SERVICE_PART_COMBOS = 32;

interface ConcreteSubsetResult {
  readonly cover: number;
  readonly unproven: boolean;
  readonly witnesses: readonly PowerGridWitness[];
}

const buildConcreteWitness = (params: {
  readonly registry: Registry;
  readonly nodes: readonly ResolvedNode[];
  readonly target: ResolvedNode;
  readonly requiredCraftedEntities: readonly string[];
  readonly requiredServiceNodes: readonly PowerWitnessServiceNode[];
  readonly requiredServiceParts: readonly string[];
  readonly requiredServicePartRequirements: readonly ServicePartRequirement[];
  readonly requiredServiceQualities: Readonly<Record<string, number>>;
  readonly helperPools: readonly PowerWitnessHelperPool[];
  readonly chosenChoices: readonly ExclusiveTag[];
  readonly cablesNeeded: number;
  readonly directCableCount: number | undefined;
  readonly segments: readonly PowerPhaseSegment[];
  readonly cover: number;
}): PowerGridWitness => {
  const {
    registry,
    nodes,
    target,
    requiredCraftedEntities,
    requiredServiceNodes,
    requiredServiceParts,
    requiredServicePartRequirements,
    requiredServiceQualities,
    helperPools,
    chosenChoices,
    cablesNeeded,
    directCableCount,
    segments,
    cover,
  } = params;
  const isZeroPowerResourceInfinite =
    cover === Number.POSITIVE_INFINITY && isSelfSustainingWithoutFinitePower(nodes, target, segments);
  const tankLiquids = isZeroPowerResourceInfinite ? [] : [...collectNeededLiquids(nodes)].sort(compareCodeUnits);
  const isUnconditionalInfinite =
    cover === Number.POSITIVE_INFINITY &&
    chosenChoices.length === 0 &&
    (cablesNeeded === 0 || directCableCount === Number.POSITIVE_INFINITY) &&
    requiredCraftedEntities.length === 0 &&
    requiredServiceNodes.length === 0 &&
    nodes.every((n) => !isConsumableFurniture(registry, n.furniture)) &&
    (isZeroPowerResourceInfinite || isSelfSustainingWithoutFiniteFuel(nodes, target, segments));
  const nodeIdsSig = nodes
    .map((n) => n.id)
    .sort(compareCodeUnits)
    .join(',');
  const serviceSig = serviceNodesSignature(requiredServiceNodes);
  return {
    id: `${target.id}|${cablesNeeded}|${choicesSignature(chosenChoices)}|${nodeIdsSig}${serviceSig ? `|${serviceSig}` : ''}`,
    targetId: target.id,
    targetFurniture: target.furniture,
    isMachine: target.isMachine,
    isCharger: target.isCharger,
    nodes: nodes.map(toPowerWitnessNode),
    helperPools,
    cablesNeeded,
    exclusiveChoices: [...chosenChoices],
    requiredCraftedEntities: [...requiredCraftedEntities],
    requiredServiceNodes: [...requiredServiceNodes],
    requiredServiceParts: [...requiredServiceParts],
    requiredServicePartRequirements: [...requiredServicePartRequirements],
    requiredServiceQualities: { ...requiredServiceQualities },
    tankLiquids,
    maxCoverGameSeconds: cover,
    isUnconditionalInfinite,
    isZeroPowerResourceInfinite,
  };
};

const evaluateNodesWithLiquids = (params: {
  readonly nodes: readonly ResolvedNode[];
  readonly target: ResolvedNode;
  readonly segments: readonly PowerPhaseSegment[];
  readonly resolution: SubsetLiquidResolution;
}): SimCoverOutcome => {
  const { nodes, target, segments, resolution } = params;
  let best: SimCoverOutcome = { cover: 0, unproven: false };
  for (const liquids of resolution.liquidMaps) {
    const res = componentServeCoverSeconds(nodes, target, segments, liquids);
    best = mergeSimOutcomes(best, res);
    if (best.cover === Number.POSITIVE_INFINITY) {
      return best;
    }
  }
  return { cover: best.cover, unproven: best.unproven || resolution.unproven };
};

const collectRequiredCraftedEntities = (
  subset: readonly BuiltComponent[],
  target: ResolvedNode,
  extraTargetInBase: boolean,
  craftedUsed: readonly ResolvedNode[],
): string[] => {
  const seenNodeIds = new Set<string>();
  const requiredCraftedEntities: string[] = [];
  const pushCrafted = (node: ResolvedNode) => {
    if (seenNodeIds.has(node.id)) {
      return;
    }
    seenNodeIds.add(node.id);
    requiredCraftedEntities.push(node.furniture);
  };
  if (extraTargetInBase) {
    pushCrafted(target);
  }
  for (const comp of subset) {
    for (const node of comp.nodes) {
      if (node.fromCrafted) {
        pushCrafted(node);
      }
    }
  }
  for (const cp of craftedUsed) {
    pushCrafted(cp);
  }
  requiredCraftedEntities.sort(compareCodeUnits);
  return requiredCraftedEntities;
};

const skillsSubsumedBy = (sub: Readonly<Record<string, number>>, sup: Readonly<Record<string, number>>): boolean => {
  for (const [role, lvl] of Object.entries(sub)) {
    if ((sup[role] ?? 0) < lvl) {
      return false;
    }
  }
  return true;
};

const serviceNodeIdsSubsumedBy = (
  sub: readonly PowerWitnessServiceNode[],
  sup: readonly PowerWitnessServiceNode[],
): boolean => {
  if (sub.length === 0) {
    return true;
  }
  if (sub.length > sup.length) {
    return false;
  }
  const supIds = new Set(sup.map((sn) => sn.nodeId));
  return sub.every((sn) => supIds.has(sn.nodeId));
};

const mergeServiceSkills = (nodes: readonly PowerWitnessServiceNode[]): Record<string, number> => {
  const out: Record<string, number> = {};
  for (const sn of nodes) {
    for (const [role, lvl] of Object.entries(sn.skills)) {
      if ((out[role] ?? 0) < lvl) {
        out[role] = lvl;
      }
    }
  }
  return out;
};

interface FinitePowerDeviceProfile {
  readonly genIds: ReadonlySet<string>;
  readonly batIds: ReadonlySet<string>;
}

const collectFiniteDeviceProfile = (nodes: readonly PowerWitnessNode[]): FinitePowerDeviceProfile => {
  const genIds = new Set<string>();
  const batIds = new Set<string>();
  for (const n of nodes) {
    if (n.canProduce && n.device.kind === 'generator' && n.fuelLitres !== Number.POSITIVE_INFINITY) {
      genIds.add(n.id);
    } else if (n.device.kind === 'battery' && n.device.capacityWh > 0) {
      batIds.add(n.id);
    }
  }
  return { genIds, batIds };
};

const hasNonFiniteProducer = (nodes: readonly PowerWitnessNode[]): boolean =>
  nodes.some((n) => n.canProduce && (n.device.kind !== 'generator' || n.fuelLitres === Number.POSITIVE_INFINITY));

const stringSetsEqual = (a: ReadonlySet<string>, b: ReadonlySet<string>): boolean => {
  if (a.size !== b.size) {
    return false;
  }
  for (const x of a) {
    if (!b.has(x)) {
      return false;
    }
  }
  return true;
};

interface IndexedPurePool {
  readonly takeCount: number;
  readonly candidates: readonly (readonly string[])[];
  readonly singleGenSet: ReadonlySet<string>;
}

interface IndexedWitnessForPrune {
  readonly w: PowerGridWitness;
  readonly craftedCounts: ReadonlyMap<string, number>;
  readonly servicePartReqs: ReadonlyMap<string, readonly number[]>;
  readonly serviceSkills: Readonly<Record<string, number>>;
  readonly consumableCounts: ReadonlyMap<string, number>;
  readonly competingConsumers: ReadonlyMap<string, number>;
  readonly finiteProf: FinitePowerDeviceProfile;
  readonly exactDeviceKey: string;
  readonly hasNonFinite: boolean;
  readonly liquidSet: ReadonlySet<string>;
  readonly fixedGens: readonly string[];
  readonly fixedGenSet: ReadonlySet<string>;
  readonly pools: readonly IndexedPurePool[];
}

const witnessIndexCache = new WeakMap<PowerGridWitness, IndexedWitnessForPrune>();

const formatExactDeviceKey = (prof: FinitePowerDeviceProfile): string => {
  const gens = prof.genIds.size > 0 ? [...prof.genIds].sort(compareCodeUnits).join('\0') : '';
  const bats = prof.batIds.size > 0 ? [...prof.batIds].sort(compareCodeUnits).join('\0') : '';
  return `${gens}\x01${bats}`;
};

interface WitnessDomIndex {
  readonly zeroResourceInf: IndexedWitnessForPrune[];
  readonly byExactDeviceKey: Map<string, IndexedWitnessForPrune[]>;
  readonly pureGen: IndexedWitnessForPrune[];
}

const witnessDomIndexCache = new WeakMap<ReadonlyMap<string, PowerGridWitness>, WitnessDomIndex>();

const addIndexedWitnessToDomIndex = (domIdx: WitnessDomIndex, indexed: IndexedWitnessForPrune): void => {
  if (indexed.w.isZeroPowerResourceInfinite) {
    domIdx.zeroResourceInf.push(indexed);
    return;
  }
  let exactList = domIdx.byExactDeviceKey.get(indexed.exactDeviceKey);
  if (!exactList) {
    exactList = [];
    domIdx.byExactDeviceKey.set(indexed.exactDeviceKey, exactList);
  }
  exactList.push(indexed);
  if (!indexed.hasNonFinite && indexed.finiteProf.batIds.size === 0) {
    domIdx.pureGen.push(indexed);
  }
};

const getWitnessDomIndex = (
  registry: Registry,
  witnessesByKey: ReadonlyMap<string, PowerGridWitness>,
): WitnessDomIndex => {
  let domIdx = witnessDomIndexCache.get(witnessesByKey);
  if (domIdx) {
    return domIdx;
  }
  domIdx = {
    zeroResourceInf: [],
    byExactDeviceKey: new Map(),
    pureGen: [],
  };
  for (const w of witnessesByKey.values()) {
    addIndexedWitnessToDomIndex(domIdx, getIndexedWitness(registry, w));
  }
  witnessDomIndexCache.set(witnessesByKey, domIdx);
  return domIdx;
};

const countCompetingConsumers = (nodes: readonly PowerWitnessNode[], targetId: string): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const n of nodes) {
    if (n.id !== targetId && n.device.kind === 'consumer' && !(n.isMachine || n.isCharger) && n.enabled) {
      const k = `${n.furniture}|${n.priority}|${n.device.demandWatts}`;
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
  }
  return counts;
};

const indexPurePool = (pool: PowerWitnessHelperPool): IndexedPurePool => {
  const candidates: (readonly string[])[] = [];
  const singleGenSet = new Set<string>();
  for (const cand of pool.candidateMembers) {
    if (hasNonFiniteProducer(cand)) {
      continue;
    }
    const prof = collectFiniteDeviceProfile(cand);
    if (prof.batIds.size > 0) {
      continue;
    }
    const gens = [...prof.genIds];
    candidates.push(gens);
    if (gens.length === 1) {
      singleGenSet.add(gens[0]!);
    }
  }
  return { takeCount: pool.takeCount, candidates, singleGenSet };
};

const getIndexedWitness = (registry: Registry, w: PowerGridWitness): IndexedWitnessForPrune => {
  const cached = witnessIndexCache.get(w);
  if (cached) {
    return cached;
  }
  const finiteProf = collectFiniteDeviceProfile(w.nodes);
  const replaced = new Set<string>();
  for (const pool of w.helperPools) {
    for (const id of pool.chosenMemberIds) {
      replaced.add(id);
    }
  }
  const fixedGens = [...finiteProf.genIds].filter((id) => !replaced.has(id));
  const indexed: IndexedWitnessForPrune = {
    w,
    craftedCounts: countStrings(w.requiredCraftedEntities),
    servicePartReqs: groupPartRequirements(w.requiredServicePartRequirements),
    serviceSkills: mergeServiceSkills(w.requiredServiceNodes),
    consumableCounts: countStrings(
      w.nodes.filter((n) => isConsumableFurniture(registry, n.furniture)).map((n) => n.furniture),
    ),
    competingConsumers: countCompetingConsumers(w.nodes, w.targetId),
    finiteProf,
    exactDeviceKey: formatExactDeviceKey(finiteProf),
    hasNonFinite: hasNonFiniteProducer(w.nodes),
    liquidSet: new Set(w.tankLiquids),
    fixedGens,
    fixedGenSet: new Set(fixedGens),
    pools: w.helperPools.map(indexPurePool),
  };
  witnessIndexCache.set(w, indexed);
  return indexed;
};

const witnessCostSubsumesCandidate = (params: {
  readonly prevIdx: IndexedWitnessForPrune;
  readonly chosenChoices: readonly ExclusiveTag[];
  readonly cablesNeeded: number;
  readonly curReqCounts: ReadonlyMap<string, number>;
  readonly curConsumableCounts: ReadonlyMap<string, number>;
  readonly curServiceNodes: readonly PowerWitnessServiceNode[];
  readonly curServicePartReqs: ReadonlyMap<string, readonly number[]>;
  readonly curServiceQualities: Readonly<Record<string, number>>;
  readonly curServiceSkills: Readonly<Record<string, number>>;
}): boolean => {
  const {
    prevIdx,
    chosenChoices,
    cablesNeeded,
    curReqCounts,
    curConsumableCounts,
    curServiceNodes,
    curServicePartReqs,
    curServiceQualities,
    curServiceSkills,
  } = params;
  const { w: prev } = prevIdx;
  if (
    !(
      prev.cablesNeeded <= cablesNeeded &&
      choicesSubsumedBy(prev.exclusiveChoices, chosenChoices) &&
      serviceNodeIdsSubsumedBy(prev.requiredServiceNodes, curServiceNodes) &&
      qualitiesSubsumedBy(prev.requiredServiceQualities, curServiceQualities)
    )
  ) {
    return false;
  }
  if (
    prev.requiredServiceNodes.length > 0 &&
    !(
      partRequirementsSubsumedBy(prevIdx.servicePartReqs, curServicePartReqs) &&
      skillsSubsumedBy(prevIdx.serviceSkills, curServiceSkills)
    )
  ) {
    return false;
  }
  return (
    countsSubsumedBy(prevIdx.craftedCounts, curReqCounts) &&
    countsSubsumedBy(prevIdx.consumableCounts, curConsumableCounts)
  );
};

const pickDisjointPoolCandidates = (params: {
  readonly pools: readonly IndexedPurePool[];
  readonly poolIdx: number;
  readonly eligible: readonly (readonly string[])[];
  readonly remaining: Set<string>;
  readonly startIdx: number;
  readonly need: number;
}): boolean => {
  const { pools, poolIdx, eligible, remaining, startIdx, need } = params;
  if (need === 0) {
    return canPickPoolMembersForGens(pools, poolIdx + 1, remaining);
  }
  for (let i = startIdx; i <= eligible.length - need; i += 1) {
    const cand = eligible[i]!;
    if (!cand.every((g) => remaining.has(g))) {
      continue;
    }
    for (const g of cand) {
      remaining.delete(g);
    }
    if (pickDisjointPoolCandidates({ pools, poolIdx, eligible, remaining, startIdx: i + 1, need: need - 1 })) {
      return true;
    }
    for (const g of cand) {
      remaining.add(g);
    }
  }
  return false;
};

const canPickPoolMembersForGens = (
  pools: readonly IndexedPurePool[],
  poolIdx: number,
  remaining: Set<string>,
): boolean => {
  if (poolIdx === pools.length) {
    return remaining.size === 0;
  }
  const pool = pools[poolIdx]!;
  const eligible = pool.candidates.filter((c) => c.every((g) => remaining.has(g)));
  if (eligible.length < pool.takeCount) {
    return false;
  }
  return pickDisjointPoolCandidates({ pools, poolIdx, eligible, remaining, startIdx: 0, need: pool.takeCount });
};

const fastBindTwoSinglePools = (pools: readonly IndexedPurePool[], rem: readonly string[]): boolean => {
  if (pools.length !== 2 || pools[0]!.takeCount !== 1 || pools[1]!.takeCount !== 1 || rem.length !== 2) {
    return false;
  }
  const [a, b] = rem as [string, string];
  const p0 = pools[0]!.singleGenSet;
  const p1 = pools[1]!.singleGenSet;
  return (p0.has(a) && p1.has(b)) || (p0.has(b) && p1.has(a));
};

const witnessCanBindExactGenSet = (idx: IndexedWitnessForPrune, targetGens: ReadonlySet<string>): boolean => {
  if (idx.hasNonFinite || idx.finiteProf.batIds.size > 0) {
    return false;
  }
  if (idx.pools.length === 0) {
    return stringSetsEqual(idx.finiteProf.genIds, targetGens);
  }
  if (!idx.fixedGens.every((g) => targetGens.has(g))) {
    return false;
  }
  const rem = [...targetGens].filter((g) => !idx.fixedGenSet.has(g));
  if (
    idx.pools.length === 1 &&
    rem.length === idx.pools[0]!.takeCount &&
    rem.every((g) => idx.pools[0]!.singleGenSet.has(g))
  ) {
    return true;
  }
  if (fastBindTwoSinglePools(idx.pools, rem)) {
    return true;
  }
  return canPickPoolMembersForGens(idx.pools, 0, new Set(rem));
};

const twoSinglePoolsCoverAllPairs = (
  p0: ReadonlySet<string>,
  p1: ReadonlySet<string>,
  genList: readonly string[],
): boolean => {
  let onlyOneCount = 0;
  for (const g of genList) {
    const in0 = p0.has(g);
    const in1 = p1.has(g);
    if (!(in0 || in1)) {
      return false;
    }
    if (!(in0 && in1)) {
      onlyOneCount += 1;
      if (onlyOneCount > 1) {
        return false;
      }
    }
  }
  return true;
};

const pooledWitnessCoversAllSubsets = (s: IndexedWitnessForPrune, genList: readonly string[]): boolean => {
  if (s.fixedGens.length > 0) {
    return false;
  }
  const m = genList.length;
  if (s.pools.length === 1 && s.pools[0]!.takeCount > 0 && s.pools[0]!.takeCount < m) {
    return genList.every((g) => s.pools[0]!.singleGenSet.has(g));
  }
  if (s.pools.length === 2 && s.pools[0]!.takeCount === 1 && s.pools[1]!.takeCount === 1 && m >= 3) {
    return twoSinglePoolsCoverAllPairs(s.pools[0]!.singleGenSet, s.pools[1]!.singleGenSet, genList);
  }
  return false;
};

const witnessCanBindSingleGen = (idx: IndexedWitnessForPrune, g: string): boolean => {
  if (idx.hasNonFinite || idx.finiteProf.batIds.size > 0) {
    return false;
  }
  if (idx.pools.length === 0) {
    return idx.finiteProf.genIds.size === 1 && idx.finiteProf.genIds.has(g);
  }
  if (idx.fixedGens.length === 1) {
    return idx.fixedGens[0] === g && idx.pools.every((p) => p.takeCount === 0);
  }
  return (
    idx.fixedGens.length === 0 &&
    idx.pools.length === 1 &&
    idx.pools[0]!.takeCount === 1 &&
    idx.pools[0]!.singleGenSet.has(g)
  );
};

const poolsBindPairWithoutFixed = (pools: readonly IndexedPurePool[], a: string, b: string): boolean | undefined => {
  if (pools.length === 1) {
    const p0 = pools[0]!;
    return p0.takeCount === 2 && p0.singleGenSet.has(a) && p0.singleGenSet.has(b);
  }
  if (pools.length === 2 && pools[0]!.takeCount === 1 && pools[1]!.takeCount === 1) {
    const p0 = pools[0]!.singleGenSet;
    const p1 = pools[1]!.singleGenSet;
    return (p0.has(a) && p1.has(b)) || (p0.has(b) && p1.has(a));
  }
  return undefined;
};

const poolBindsPairWithOneFixed = (idx: IndexedWitnessForPrune, a: string, b: string): boolean | undefined => {
  const fixed = idx.fixedGens[0]!;
  if (fixed !== a && fixed !== b) {
    return false;
  }
  if (idx.pools.length === 1 && idx.pools[0]!.takeCount === 1) {
    return idx.pools[0]!.singleGenSet.has(fixed === a ? b : a);
  }
  return undefined;
};

const witnessCanBindPair = (idx: IndexedWitnessForPrune, a: string, b: string): boolean => {
  if (idx.hasNonFinite || idx.finiteProf.batIds.size > 0) {
    return false;
  }
  if (idx.pools.length === 0) {
    return idx.finiteProf.genIds.size === 2 && idx.finiteProf.genIds.has(a) && idx.finiteProf.genIds.has(b);
  }
  let fast: boolean | undefined;
  if (idx.fixedGens.length === 0) {
    fast = poolsBindPairWithoutFixed(idx.pools, a, b);
  } else if (idx.fixedGens.length === 1) {
    fast = poolBindsPairWithOneFixed(idx, a, b);
  }
  return fast ?? witnessCanBindExactGenSet(idx, new Set([a, b]));
};

const allPairsCoveredByWitnesses = (
  pureCovering: readonly IndexedWitnessForPrune[],
  genList: readonly string[],
): boolean => {
  for (let i = 0; i < genList.length; i += 1) {
    for (let j = i + 1; j < genList.length; j += 1) {
      const a = genList[i]!;
      const b = genList[j]!;
      if (!pureCovering.some((s) => witnessCanBindPair(s, a, b))) {
        return false;
      }
    }
  }
  return true;
};

const allMinusOneSubsetsCoveredByWitnesses = (
  pureCovering: readonly IndexedWitnessForPrune[],
  genList: readonly string[],
): boolean => {
  for (let skip = 0; skip < genList.length; skip += 1) {
    const sub = new Set<string>();
    for (let i = 0; i < genList.length; i += 1) {
      if (i !== skip) {
        sub.add(genList[i]!);
      }
    }
    if (!pureCovering.some((s) => witnessCanBindExactGenSet(s, sub))) {
      return false;
    }
  }
  return true;
};

const isPureGenCandidateDominated = (params: {
  readonly subsumers: readonly IndexedWitnessForPrune[];
  readonly candNodes: readonly PowerWitnessNode[];
  readonly candProf: FinitePowerDeviceProfile;
  readonly candLiquids: ReadonlySet<string>;
  readonly getCandCompetingConsumers: () => ReadonlyMap<string, number>;
  readonly minCover: number;
}): boolean => {
  const { subsumers, candNodes, candProf, candLiquids, getCandCompetingConsumers, minCover } = params;
  if (candProf.batIds.size > 0 || candProf.genIds.size === 0 || hasNonFiniteProducer(candNodes)) {
    return false;
  }
  // Single-generator (`k = 1`) witnesses depend only on their own wattage adequacy (`maxCover > 0`) and
  // fixed burn rate, independent of competing consumers. Multi-generator (`k >= 2`) witnesses additionally
  // require competing consumer subsumption so sub-k active subsets stay wattage-adequate.
  const pureBase = subsumers.filter(
    (s) =>
      !s.hasNonFinite &&
      s.finiteProf.batIds.size === 0 &&
      s.w.maxCoverGameSeconds > EPSILON &&
      s.w.maxCoverGameSeconds >= minCover - EPSILON &&
      s.w.tankLiquids.every((liq) => candLiquids.has(liq)),
  );
  if (pureBase.length === 0) {
    return false;
  }
  const genList = [...candProf.genIds];
  if (genList.every((g) => pureBase.some((s) => witnessCanBindSingleGen(s, g)))) {
    return true;
  }
  const candCompetingConsumers = getCandCompetingConsumers();
  const pureMulti = pureBase.filter((s) => countsSubsumedBy(s.competingConsumers, candCompetingConsumers));
  if (pureMulti.length === 0) {
    return false;
  }
  if (pureMulti.some((s) => witnessCanBindExactGenSet(s, candProf.genIds))) {
    return true;
  }
  if (genList.length >= 3 && pureMulti.some((s) => pooledWitnessCoversAllSubsets(s, genList))) {
    return true;
  }
  if (genList.length >= 3 && allPairsCoveredByWitnesses(pureMulti, genList)) {
    return true;
  }
  if (genList.length >= 4 && genList.length <= 6) {
    return allMinusOneSubsetsCoveredByWitnesses(pureMulti, genList);
  }
  return false;
};

const isFiniteCandidateDominatedBySubsumers = (params: {
  readonly subsumers: readonly IndexedWitnessForPrune[];
  readonly candNodes: readonly PowerWitnessNode[];
  readonly candProf: FinitePowerDeviceProfile;
  readonly candLiquids: ReadonlySet<string>;
  readonly getCandCompetingConsumers: () => ReadonlyMap<string, number>;
  readonly cover: number;
}): boolean => {
  const { subsumers, candNodes, candProf, candLiquids, getCandCompetingConsumers, cover } = params;
  const covering = subsumers.filter(
    (s) => s.w.maxCoverGameSeconds >= cover - EPSILON && s.w.tankLiquids.every((liq) => candLiquids.has(liq)),
  );
  if (covering.length === 0) {
    return false;
  }
  for (const prev of covering) {
    if (
      stringSetsEqual(prev.finiteProf.genIds, candProf.genIds) &&
      stringSetsEqual(prev.finiteProf.batIds, candProf.batIds)
    ) {
      return true;
    }
  }
  return isPureGenCandidateDominated({
    subsumers: covering,
    candNodes,
    candProf,
    candLiquids,
    getCandCompetingConsumers,
    minCover: cover,
  });
};

interface CandidateDominanceProfile {
  readonly curReqCounts: ReadonlyMap<string, number>;
  readonly curConsumableCounts: ReadonlyMap<string, number>;
  readonly curServicePartReqs: ReadonlyMap<string, readonly number[]>;
  readonly curServiceSkills: Readonly<Record<string, number>>;
  readonly candProf: FinitePowerDeviceProfile;
  readonly candLiquids: ReadonlySet<string>;
  readonly getCandCompetingConsumers: () => ReadonlyMap<string, number>;
  readonly getDedupeKey: () => string;
}

const buildCandidateDominanceProfile = (params: {
  readonly registry: Registry;
  readonly chosenNodes: readonly ResolvedNode[];
  readonly targetId: string;
  readonly chosenChoices: readonly ExclusiveTag[];
  readonly cablesNeeded: number;
  readonly requiredCraftedEntities: readonly string[];
  readonly requiredServiceNodes: readonly PowerWitnessServiceNode[];
  readonly requiredServicePartRequirements: readonly ServicePartRequirement[];
}): CandidateDominanceProfile => {
  const {
    registry,
    chosenNodes,
    targetId,
    chosenChoices,
    cablesNeeded,
    requiredCraftedEntities,
    requiredServiceNodes,
    requiredServicePartRequirements,
  } = params;
  const candLiquids = collectNeededLiquids(chosenNodes);
  let competingCache: ReadonlyMap<string, number> | undefined;
  let dedupeKeyCache: string | undefined;
  return {
    curReqCounts: countStrings(requiredCraftedEntities),
    curConsumableCounts: countStrings(
      chosenNodes.filter((n) => isConsumableFurniture(registry, n.furniture)).map((n) => n.furniture),
    ),
    curServicePartReqs: groupPartRequirements(requiredServicePartRequirements),
    curServiceSkills: mergeServiceSkills(requiredServiceNodes),
    candProf: collectFiniteDeviceProfile(chosenNodes),
    candLiquids,
    getCandCompetingConsumers: () => {
      if (!competingCache) {
        competingCache = countCompetingConsumers(chosenNodes, targetId);
      }
      return competingCache;
    },
    getDedupeKey: () => {
      if (dedupeKeyCache === undefined) {
        dedupeKeyCache = rawWitnessDedupeKey({
          registry,
          nodes: chosenNodes,
          chosenChoices,
          cablesNeeded,
          requiredCraftedEntities,
          requiredServiceNodes,
          tankLiquids: [...candLiquids].sort(compareCodeUnits),
        });
      }
      return dedupeKeyCache;
    },
  };
};

const isDominatedByExactOrPureIndex = (params: {
  readonly domIdx: WitnessDomIndex;
  readonly chosenNodes: readonly ResolvedNode[];
  readonly profile: CandidateDominanceProfile;
  readonly cover: number;
  readonly preBundleOptimistic: boolean;
  readonly costMatches: (prevIdx: IndexedWitnessForPrune) => boolean;
}): boolean => {
  const { domIdx, chosenNodes, profile, cover, preBundleOptimistic, costMatches } = params;
  const isFiniteCover = cover < Number.POSITIVE_INFINITY;
  if (isFiniteCover) {
    const exactBucket = domIdx.byExactDeviceKey.get(formatExactDeviceKey(profile.candProf));
    if (
      exactBucket?.some(
        (prevIdx) =>
          prevIdx.w.maxCoverGameSeconds >= cover - EPSILON &&
          prevIdx.w.tankLiquids.every((liq) => profile.candLiquids.has(liq)) &&
          costMatches(prevIdx),
      )
    ) {
      return true;
    }
  }
  if (
    !(isFiniteCover || preBundleOptimistic) ||
    profile.candProf.batIds.size > 0 ||
    profile.candProf.genIds.size === 0 ||
    domIdx.pureGen.length === 0 ||
    hasNonFiniteProducer(chosenNodes)
  ) {
    return false;
  }
  const minCover = isFiniteCover ? cover : 0;
  const pureSubsumers = domIdx.pureGen.filter(
    (prevIdx) =>
      prevIdx.w.maxCoverGameSeconds > EPSILON &&
      prevIdx.w.maxCoverGameSeconds >= minCover - EPSILON &&
      prevIdx.w.tankLiquids.every((liq) => profile.candLiquids.has(liq)) &&
      costMatches(prevIdx),
  );
  return (
    pureSubsumers.length > 0 &&
    isPureGenCandidateDominated({
      subsumers: pureSubsumers,
      candNodes: chosenNodes,
      candProf: profile.candProf,
      candLiquids: profile.candLiquids,
      getCandCompetingConsumers: profile.getCandCompetingConsumers,
      minCover,
    })
  );
};

const isDominatedByExistingWitness = (params: {
  readonly registry: Registry;
  readonly witnessesByKey: ReadonlyMap<string, PowerGridWitness> | undefined;
  readonly chosenNodes: readonly ResolvedNode[];
  readonly chosenChoices: readonly ExclusiveTag[];
  readonly cablesNeeded: number;
  readonly requiredServiceNodes: readonly PowerWitnessServiceNode[];
  readonly requiredServiceQualities: Readonly<Record<string, number>>;
  readonly profile: CandidateDominanceProfile;
  readonly cover: number;
  readonly preBundleOptimistic?: boolean | undefined;
}): {
  readonly dominated: boolean;
  readonly dominatedByZeroResourceInfinite: boolean;
  readonly dominatedByInfinite: boolean;
} => {
  const {
    registry,
    witnessesByKey,
    chosenNodes,
    chosenChoices,
    cablesNeeded,
    requiredServiceNodes,
    requiredServiceQualities,
    profile,
    cover,
    preBundleOptimistic = false,
  } = params;
  if (!witnessesByKey) {
    return { dominated: false, dominatedByZeroResourceInfinite: false, dominatedByInfinite: false };
  }
  if (witnessesByKey.has('~unconditional-infinite')) {
    return { dominated: true, dominatedByZeroResourceInfinite: true, dominatedByInfinite: true };
  }
  const domIdx = getWitnessDomIndex(registry, witnessesByKey);
  const costMatches = (prevIdx: IndexedWitnessForPrune): boolean =>
    witnessCostSubsumesCandidate({
      prevIdx,
      chosenChoices,
      cablesNeeded,
      curReqCounts: profile.curReqCounts,
      curConsumableCounts: profile.curConsumableCounts,
      curServiceNodes: requiredServiceNodes,
      curServicePartReqs: profile.curServicePartReqs,
      curServiceQualities: requiredServiceQualities,
      curServiceSkills: profile.curServiceSkills,
    });
  for (const prevIdx of domIdx.zeroResourceInf) {
    if (costMatches(prevIdx)) {
      return {
        dominated: true,
        dominatedByZeroResourceInfinite: prevIdx.w.requiredServiceNodes.length === 0,
        dominatedByInfinite: true,
      };
    }
  }
  if (isDominatedByExactOrPureIndex({ domIdx, chosenNodes, profile, cover, preBundleOptimistic, costMatches })) {
    return { dominated: true, dominatedByZeroResourceInfinite: false, dominatedByInfinite: false };
  }
  const prev = witnessesByKey.get(profile.getDedupeKey());
  if (prev !== undefined && prev.maxCoverGameSeconds >= cover - EPSILON) {
    return {
      dominated: true,
      dominatedByZeroResourceInfinite: prev.isZeroPowerResourceInfinite && prev.requiredServiceNodes.length === 0,
      dominatedByInfinite: prev.maxCoverGameSeconds === Number.POSITIVE_INFINITY,
    };
  }
  return { dominated: false, dominatedByZeroResourceInfinite: false, dominatedByInfinite: false };
};

interface ResolvedServicePlan {
  readonly activeNodes: readonly ResolvedNode[];
  readonly serviceNodes: readonly PowerWitnessServiceNode[];
  readonly serviceParts: readonly string[];
  readonly servicePartRequirements: readonly ServicePartRequirement[];
  readonly serviceQualities: Readonly<Record<string, number>>;
}

const hasActivePowerProvider = (nodes: readonly ResolvedNode[]): boolean =>
  nodes.some((n) => n.canProduce || (n.device.kind === 'battery' && n.storedShare > 0 && n.device.capacityWh > 0));

interface ServicePartCombo {
  readonly serviceNodes: PowerWitnessServiceNode[];
  readonly partRequirements: ServicePartRequirement[];
}

const extendServicePartCombos = (
  combos: readonly ServicePartCombo[],
  node: ResolvedNode,
  spec: NodeServiceSpec,
): { readonly combos: ServicePartCombo[]; readonly truncated: boolean } => {
  const next: ServicePartCombo[] = [];
  const { truncated } = spec;
  for (const base of combos) {
    for (const partPlan of spec.partPlans) {
      if (next.length >= MAX_SERVICE_PART_COMBOS) {
        return { combos: next, truncated: true };
      }
      next.push({
        serviceNodes: [
          ...base.serviceNodes,
          {
            nodeId: node.id,
            furniture: node.furniture,
            parts: partPlan.map((r) => r.item),
            partRequirements: partPlan,
            qualities: spec.qualities,
            skills: spec.skills,
          },
        ],
        partRequirements: [...base.partRequirements, ...partPlan],
      });
    }
  }
  return { combos: next, truncated };
};

const expandPartAssignmentsForSubset = (
  activeNodes: readonly ResolvedNode[],
  repaired: readonly ResolvedNode[],
  out: ResolvedServicePlan[],
): boolean => {
  let truncated = false;
  let combos: ServicePartCombo[] = [{ serviceNodes: [], partRequirements: [] }];
  const qualities: Record<string, number> = {};
  for (const node of repaired) {
    const spec = node.serviceSpec!;
    mergeQualityLevels(qualities, spec.qualities);
    const { combos: nextCombos, truncated: stepTruncated } = extendServicePartCombos(combos, node, spec);
    combos = nextCombos;
    if (stepTruncated) {
      truncated = true;
    }
  }
  for (const c of combos) {
    const sortedReqs = [...c.partRequirements].sort(
      (a, b) => compareCodeUnits(a.item, b.item) || b.minCondition - a.minCondition,
    );
    out.push({
      activeNodes,
      serviceNodes: c.serviceNodes,
      serviceParts: sortedReqs.map((r) => r.item),
      servicePartRequirements: sortedReqs,
      serviceQualities: qualities,
    });
  }
  return truncated;
};

const appendServiceSubsetPlans = (params: {
  readonly nodes: readonly ResolvedNode[];
  readonly serviceableSet: ReadonlySet<ResolvedNode>;
  readonly picked: readonly ResolvedNode[];
  readonly plans: ResolvedServicePlan[];
}): boolean => {
  const { nodes, serviceableSet, picked, plans } = params;
  const pickedSet = new Set(picked);
  const activeNodes = nodes.map((n) => (serviceableSet.has(n) && !pickedSet.has(n) ? { ...n, canProduce: false } : n));
  if (!hasActivePowerProvider(activeNodes)) {
    return false;
  }
  return expandPartAssignmentsForSubset(activeNodes, picked, plans);
};

const enumerateNodeServicePlans = (
  nodes: readonly ResolvedNode[],
): { readonly plans: readonly ResolvedServicePlan[]; readonly truncated: boolean } => {
  const serviceable = nodes.filter((n) => n.canProduce && n.serviceSpec !== undefined);
  if (serviceable.length === 0) {
    return {
      plans: hasActivePowerProvider(nodes)
        ? [
            {
              activeNodes: nodes,
              serviceNodes: [],
              serviceParts: [],
              servicePartRequirements: [],
              serviceQualities: {},
            },
          ]
        : [],
      truncated: false,
    };
  }
  const serviceableSet = new Set(serviceable);
  const plans: ResolvedServicePlan[] = [];
  let subsetsTested = 0;
  let truncated = false;

  const visitSubset = (startIdx: number, remaining: number, picked: ResolvedNode[]): void => {
    if (truncated) {
      return;
    }
    if (remaining === 0) {
      if (subsetsTested >= MAX_SERVICE_SUBSETS) {
        truncated = true;
        return;
      }
      subsetsTested += 1;
      if (appendServiceSubsetPlans({ nodes, serviceableSet, picked, plans })) {
        truncated = true;
      }
      return;
    }
    const limit = serviceable.length - remaining;
    for (let i = startIdx; i <= limit && !truncated; i += 1) {
      picked.push(serviceable[i]!);
      visitSubset(i + 1, remaining - 1, picked);
      picked.pop();
    }
  };

  for (let size = 0; size <= serviceable.length && !truncated; size += 1) {
    visitSubset(0, size, []);
  }
  return { plans, truncated };
};

interface SingleCraftedCandidateOutcome {
  readonly cover: number;
  readonly unproven: boolean;
  readonly bundleInfeasible: boolean;
  readonly dominatedInfinite: boolean;
  readonly witnesses: readonly PowerGridWitness[];
}

const optimisticLiquidResolution = (neededLiquids: ReadonlySet<string>): SubsetLiquidResolution => {
  if (neededLiquids.size === 0) {
    return { liquidMaps: [new Map()], unproven: false };
  }
  const map = new Map<string, number>();
  for (const liq of neededLiquids) {
    map.set(liq, Number.POSITIVE_INFINITY);
  }
  return { liquidMaps: [map], unproven: false };
};

interface ServicePlanEvalOutcome {
  readonly cover: number;
  readonly unproven: boolean;
  readonly bundleInfeasible: boolean;
  readonly dominatedInfinite: boolean;
  readonly witness: PowerGridWitness | undefined;
}

const resolveConstructedPlanResolution = (params: {
  readonly registry: Registry;
  readonly plan: ResolvedServicePlan;
  readonly domProfile: CandidateDominanceProfile;
  readonly requiredCraftedEntities: readonly string[];
  readonly chosenChoices: readonly ExclusiveTag[];
  readonly cablesNeeded: number;
  readonly neededLiquids: ReadonlySet<string>;
  readonly resolveConstructedBundle: (req: ConstructedBundleRequest) => ConstructedBundleResolution;
  readonly target: ResolvedNode;
  readonly segments: readonly PowerPhaseSegment[];
  readonly witnessesByKey: ReadonlyMap<string, PowerGridWitness> | undefined;
}):
  | { readonly stop: ServicePlanEvalOutcome }
  | {
      readonly stop: undefined;
      readonly resolution: SubsetLiquidResolution;
      readonly precomputedSim: SimCoverOutcome | undefined;
    } => {
  const {
    registry,
    plan,
    domProfile,
    requiredCraftedEntities,
    chosenChoices,
    cablesNeeded,
    neededLiquids,
    resolveConstructedBundle,
    target,
    segments,
    witnessesByKey,
  } = params;
  const nodes = plan.activeNodes;
  const optSim = evaluateNodesWithLiquids({
    nodes,
    target,
    segments,
    resolution: optimisticLiquidResolution(neededLiquids),
  });
  if (optSim.cover <= 0) {
    return {
      stop: {
        cover: 0,
        unproven: optSim.unproven,
        bundleInfeasible: false,
        dominatedInfinite: false,
        witness: undefined,
      },
    };
  }
  const optDom = isDominatedByExistingWitness({
    registry,
    witnessesByKey,
    chosenNodes: nodes,
    chosenChoices,
    cablesNeeded,
    requiredServiceNodes: plan.serviceNodes,
    requiredServiceQualities: plan.serviceQualities,
    profile: domProfile,
    cover: optSim.cover,
    preBundleOptimistic: neededLiquids.size > 0,
  });
  if (optDom.dominated) {
    return {
      stop: {
        cover: optSim.cover,
        unproven: optSim.unproven,
        bundleInfeasible: false,
        dominatedInfinite: optDom.dominatedByZeroResourceInfinite,
        witness: undefined,
      },
    };
  }
  let bundleNeededLiquids = neededLiquids;
  let precomputedSim: SimCoverOutcome | undefined = neededLiquids.size === 0 ? optSim : undefined;
  if (neededLiquids.size > 0) {
    const zeroSim = evaluateNodesWithLiquids({
      nodes,
      target,
      segments,
      resolution: { liquidMaps: [new Map()], unproven: false },
    });
    if (zeroSim.cover === Number.POSITIVE_INFINITY) {
      bundleNeededLiquids = new Set();
      precomputedSim = zeroSim;
    }
  }
  const requiredSurvivingFurniture = nodes
    .filter((n) => isConsumableFurniture(registry, n.furniture))
    .map((n) => n.furniture)
    .sort(compareCodeUnits);
  const bRes = resolveConstructedBundle({
    requiredCraftedEntities,
    cablesNeeded,
    chosenChoices,
    neededLiquids: bundleNeededLiquids,
    requiredServiceParts: plan.serviceParts,
    requiredServicePartRequirements: plan.servicePartRequirements,
    requiredServiceQualities: plan.serviceQualities,
    requiredSurvivingFurniture,
  });
  if (!bRes.feasible) {
    return {
      stop: {
        cover: 0,
        unproven: bRes.unproven,
        bundleInfeasible: !bRes.unproven,
        dominatedInfinite: false,
        witness: undefined,
      },
    };
  }
  return {
    stop: undefined,
    resolution: { liquidMaps: bRes.liquidMaps, unproven: bRes.unproven },
    precomputedSim,
  };
};

const planNeedsConstructedBundle = (params: {
  readonly resolveConstructedBundle: ((req: ConstructedBundleRequest) => ConstructedBundleResolution) | undefined;
  readonly requiredCraftedEntities: readonly string[];
  readonly plan: ResolvedServicePlan;
  readonly neededLiquids: ReadonlySet<string>;
  readonly craftableVesselLiquids: ReadonlySet<string> | undefined;
  readonly cablesNeeded: number;
  readonly hasCraftableCables: boolean;
  readonly directPlacedCableCount: number | undefined;
}): boolean => {
  const {
    resolveConstructedBundle,
    requiredCraftedEntities,
    plan,
    neededLiquids,
    craftableVesselLiquids,
    cablesNeeded,
    hasCraftableCables,
    directPlacedCableCount,
  } = params;
  if (!resolveConstructedBundle) {
    return false;
  }
  if (
    requiredCraftedEntities.length > 0 ||
    plan.serviceParts.length > 0 ||
    Object.keys(plan.serviceQualities).length > 0 ||
    (cablesNeeded > 0 && hasCraftableCables && cablesNeeded > (directPlacedCableCount ?? 0))
  ) {
    return true;
  }
  return (
    craftableVesselLiquids !== undefined &&
    craftableVesselLiquids.size > 0 &&
    [...neededLiquids].some((liq) => craftableVesselLiquids.has(liq))
  );
};

const evaluateServicePlanCandidate = (params: {
  readonly registry: Registry;
  readonly plan: ResolvedServicePlan;
  readonly requiredCraftedEntities: readonly string[];
  readonly chosenChoices: readonly ExclusiveTag[];
  readonly cablesNeeded: number;
  readonly directCableCount: number | undefined;
  readonly directPlacedCableCount: number | undefined;
  readonly hasCraftableCables: boolean;
  readonly craftableVesselLiquids: ReadonlySet<string> | undefined;
  readonly resolveConstructedBundle: ((req: ConstructedBundleRequest) => ConstructedBundleResolution) | undefined;
  readonly helperPools: readonly PowerWitnessHelperPool[];
  readonly target: ResolvedNode;
  readonly segments: readonly PowerPhaseSegment[];
  readonly resourceSolver: ExclusiveResourceSolver;
  readonly witnessesByKey: ReadonlyMap<string, PowerGridWitness> | undefined;
}): ServicePlanEvalOutcome => {
  const {
    registry,
    plan,
    requiredCraftedEntities,
    chosenChoices,
    cablesNeeded,
    directCableCount,
    directPlacedCableCount,
    hasCraftableCables,
    craftableVesselLiquids,
    resolveConstructedBundle,
    helperPools,
    target,
    segments,
    resourceSolver,
    witnessesByKey,
  } = params;
  const nodes = plan.activeNodes;
  const domProfile = buildCandidateDominanceProfile({
    registry,
    chosenNodes: nodes,
    targetId: target.id,
    chosenChoices,
    cablesNeeded,
    requiredCraftedEntities,
    requiredServiceNodes: plan.serviceNodes,
    requiredServicePartRequirements: plan.servicePartRequirements,
  });
  const infDom = isDominatedByExistingWitness({
    registry,
    witnessesByKey,
    chosenNodes: nodes,
    chosenChoices,
    cablesNeeded,
    requiredServiceNodes: plan.serviceNodes,
    requiredServiceQualities: plan.serviceQualities,
    profile: domProfile,
    cover: Number.POSITIVE_INFINITY,
    preBundleOptimistic: true,
  });
  if (infDom.dominated) {
    return {
      cover: infDom.dominatedByInfinite ? Number.POSITIVE_INFINITY : 0,
      unproven: false,
      bundleInfeasible: false,
      dominatedInfinite: infDom.dominatedByZeroResourceInfinite,
      witness: undefined,
    };
  }
  const neededLiquids = domProfile.candLiquids;
  let precomputedSim: SimCoverOutcome | undefined;
  let resolution: SubsetLiquidResolution | undefined;
  if (
    planNeedsConstructedBundle({
      resolveConstructedBundle,
      requiredCraftedEntities,
      plan,
      neededLiquids,
      craftableVesselLiquids,
      cablesNeeded,
      hasCraftableCables,
      directPlacedCableCount,
    })
  ) {
    const resolved = resolveConstructedPlanResolution({
      registry,
      plan,
      domProfile,
      requiredCraftedEntities,
      chosenChoices,
      cablesNeeded,
      neededLiquids,
      resolveConstructedBundle: resolveConstructedBundle!,
      target,
      segments,
      witnessesByKey,
    });
    if (resolved.stop) {
      return resolved.stop;
    }
    ({ resolution, precomputedSim } = resolved);
  } else {
    resolution = resourceSolver.resolveSubsetLiquids(chosenChoices, cablesNeeded, neededLiquids);
    if (!resolution) {
      return { cover: 0, unproven: false, bundleInfeasible: false, dominatedInfinite: false, witness: undefined };
    }
  }
  const simRes =
    precomputedSim === undefined
      ? evaluateNodesWithLiquids({ nodes, target, segments, resolution })
      : { cover: precomputedSim.cover, unproven: precomputedSim.unproven || resolution.unproven };
  if (simRes.cover <= 0) {
    return {
      cover: 0,
      unproven: simRes.unproven,
      bundleInfeasible: false,
      dominatedInfinite: false,
      witness: undefined,
    };
  }
  const finalDom = isDominatedByExistingWitness({
    registry,
    witnessesByKey,
    chosenNodes: nodes,
    chosenChoices,
    cablesNeeded,
    requiredServiceNodes: plan.serviceNodes,
    requiredServiceQualities: plan.serviceQualities,
    profile: domProfile,
    cover: simRes.cover,
  });
  if (finalDom.dominated) {
    return {
      cover: simRes.cover,
      unproven: simRes.unproven,
      bundleInfeasible: false,
      dominatedInfinite: finalDom.dominatedByZeroResourceInfinite,
      witness: undefined,
    };
  }
  const witness = buildConcreteWitness({
    registry,
    nodes,
    target,
    requiredCraftedEntities,
    requiredServiceNodes: plan.serviceNodes,
    requiredServiceParts: plan.serviceParts,
    requiredServicePartRequirements: plan.servicePartRequirements,
    requiredServiceQualities: plan.serviceQualities,
    helperPools,
    chosenChoices,
    cablesNeeded,
    directCableCount,
    segments,
    cover: simRes.cover,
  });
  return { cover: simRes.cover, unproven: simRes.unproven, bundleInfeasible: false, dominatedInfinite: false, witness };
};

const isStoppingInfiniteWitness = (w: PowerGridWitness, plan: ResolvedServicePlan): boolean =>
  w.isUnconditionalInfinite || (w.isZeroPowerResourceInfinite && plan.serviceNodes.length === 0);

const helperHasActivePlanSupply = (
  helper: BuiltComponent,
  activeNodeById: ReadonlyMap<string, ResolvedNode>,
): boolean =>
  helper.nodes.some((orig) => {
    const active = activeNodeById.get(orig.id);
    return (
      active !== undefined &&
      (active.canProduce || (active.device.kind === 'battery' && active.device.capacityWh > EPSILON))
    );
  });

const collectOtherSubsetCompetingConsumers = (
  subset: readonly BuiltComponent[],
  skipIdx: number,
  targetId: string,
): ResolvedNode[] => {
  const out: ResolvedNode[] = [];
  for (let j = 0; j < subset.length; j += 1) {
    if (j === skipIdx) {
      continue;
    }
    for (const n of subset[j]!.nodes) {
      if (isCompetingConsumer(n, targetId)) {
        out.push(n);
      }
    }
  }
  return out;
};

const isDeadAddedHelperInPlan = (params: {
  readonly subset: readonly BuiltComponent[];
  readonly idx: number;
  readonly activeNodeById: ReadonlyMap<string, ResolvedNode>;
  readonly totalSockets: number;
  readonly wiredAddedCount: number;
  readonly targetId: string;
}): boolean => {
  const { subset, idx, activeNodeById, totalSockets, wiredAddedCount, targetId } = params;
  const helper = subset[idx]!;
  if (helperHasActivePlanSupply(helper, activeNodeById)) {
    return false;
  }
  if (wiredAddedCount > 0 && helper.wired && !subset.some((c, j) => j !== idx && c.wired)) {
    return false;
  }
  if (subset.length >= 3 && helper.socketCount >= 3 && totalSockets - helper.socketCount < 2 * (subset.length - 2)) {
    return false;
  }
  return !helperCanDisplaceBlocker(helper, collectOtherSubsetCompetingConsumers(subset, idx, targetId), targetId);
};

const planHasDeadAddedHelper = (params: {
  readonly subset: readonly BuiltComponent[];
  readonly plan: ResolvedServicePlan;
  readonly wiredAdded: readonly ResolvedNode[];
  readonly target: ResolvedNode;
}): boolean => {
  const { subset, plan, wiredAdded, target } = params;
  if (subset.length < 2) {
    return false;
  }
  let activeNodeById: Map<string, ResolvedNode> | undefined;
  let totalSockets = -1;
  for (let i = 1; i < subset.length; i += 1) {
    if (!subset[i]!.nodes.some((n) => n.serviceSpec !== undefined)) {
      continue;
    }
    activeNodeById ??= new Map(plan.activeNodes.map((n) => [n.id, n]));
    if (totalSockets < 0) {
      totalSockets = subset.reduce((sum, c) => sum + c.socketCount, 0);
    }
    if (
      isDeadAddedHelperInPlan({
        subset,
        idx: i,
        activeNodeById,
        totalSockets,
        wiredAddedCount: wiredAdded.length,
        targetId: target.id,
      })
    ) {
      return true;
    }
  }
  return false;
};

const evaluateSingleCraftedCandidate = (params: {
  readonly registry: Registry;
  readonly subset: readonly BuiltComponent[];
  readonly placedNodes: readonly ResolvedNode[];
  readonly wiredAdded: readonly ResolvedNode[];
  readonly chosenChoices: readonly ExclusiveTag[];
  readonly cablesNeeded: number;
  readonly directCableCount: number | undefined;
  readonly directPlacedCableCount: number | undefined;
  readonly hasCraftableCables: boolean;
  readonly craftableVesselLiquids: ReadonlySet<string> | undefined;
  readonly resolveConstructedBundle: ((req: ConstructedBundleRequest) => ConstructedBundleResolution) | undefined;
  readonly helperPools: readonly PowerWitnessHelperPool[];
  readonly target: ResolvedNode;
  readonly extraTargetInBase: boolean;
  readonly segments: readonly PowerPhaseSegment[];
  readonly resourceSolver: ExclusiveResourceSolver;
  readonly witnessesByKey: ReadonlyMap<string, PowerGridWitness> | undefined;
}): SingleCraftedCandidateOutcome => {
  const { subset, placedNodes, wiredAdded, target, extraTargetInBase } = params;
  const nodes = wiredAdded.length > 0 ? collectSubsetNodes(subset, target, extraTargetInBase, wiredAdded) : placedNodes;
  const { plans, truncated } = enumerateNodeServicePlans(nodes);
  if (plans.length === 0) {
    return { cover: 0, unproven: truncated, bundleInfeasible: false, dominatedInfinite: false, witnesses: [] };
  }
  const requiredCraftedEntities = collectRequiredCraftedEntities(subset, target, extraTargetInBase, wiredAdded);
  const witnesses: PowerGridWitness[] = [];
  let bestCover = 0;
  let anyUnproven = truncated;
  let allBundleInfeasible = true;
  let anyDominatedInfinite = false;
  for (const plan of plans) {
    // An added helper whose serviceable producers are all left unrepaired, and which adds no battery,
    // no required wired bus, no required relay sockets, and no blocker displacement, is strictly dominated
    // by the smaller subset without that helper (already evaluated at smaller subset size).
    if (planHasDeadAddedHelper({ subset, plan, wiredAdded, target })) {
      allBundleInfeasible = false;
      continue;
    }
    const res = evaluateServicePlanCandidate({
      registry: params.registry,
      plan,
      requiredCraftedEntities,
      chosenChoices: params.chosenChoices,
      cablesNeeded: params.cablesNeeded,
      directCableCount: params.directCableCount,
      directPlacedCableCount: params.directPlacedCableCount,
      hasCraftableCables: params.hasCraftableCables,
      craftableVesselLiquids: params.craftableVesselLiquids,
      resolveConstructedBundle: params.resolveConstructedBundle,
      helperPools: params.helperPools,
      target,
      segments: params.segments,
      resourceSolver: params.resourceSolver,
      witnessesByKey: params.witnessesByKey,
    });
    allBundleInfeasible = allBundleInfeasible && res.bundleInfeasible;
    anyDominatedInfinite = anyDominatedInfinite || (res.dominatedInfinite && plan.serviceNodes.length === 0);
    bestCover = Math.max(bestCover, res.cover);
    anyUnproven = anyUnproven || res.unproven;
    if (res.witness) {
      witnesses.push(res.witness);
      if (isStoppingInfiniteWitness(res.witness, plan)) {
        return {
          cover: Number.POSITIVE_INFINITY,
          unproven: false,
          bundleInfeasible: false,
          dominatedInfinite: true,
          witnesses,
        };
      }
    }
  }
  return {
    cover: bestCover,
    unproven: anyUnproven,
    bundleInfeasible: allBundleInfeasible,
    dominatedInfinite: anyDominatedInfinite,
    witnesses,
  };
};

interface EvaluateConcreteSubsetParams {
  readonly registry: Registry;
  readonly subset: readonly BuiltComponent[];
  readonly chosenChoices: readonly ExclusiveTag[];
  readonly cablesNeeded: number;
  readonly directCableCount: number | undefined;
  readonly directPlacedCableCount: number | undefined;
  readonly hasCraftableCables: boolean;
  readonly craftableVesselLiquids: ReadonlySet<string> | undefined;
  readonly resolveConstructedBundle: ((req: ConstructedBundleRequest) => ConstructedBundleResolution) | undefined;
  readonly helperPools: readonly PowerWitnessHelperPool[];
  readonly target: ResolvedNode;
  readonly extraTargetInBase: boolean;
  readonly craftedProviders: readonly ResolvedNode[];
  readonly segments: readonly PowerPhaseSegment[];
  readonly resourceSolver: ExclusiveResourceSolver;
  readonly witnessesByKey?: ReadonlyMap<string, PowerGridWitness> | undefined;
}

type SparseMultiset = readonly (readonly [number, number])[];

interface CraftedProviderSearchContext {
  readonly baseParams: EvaluateConcreteSubsetParams;
  readonly placedNodes: readonly ResolvedNode[];
  readonly candidates: readonly ResolvedNode[];
  readonly maxCopies: readonly number[];
  readonly counts: number[];
  readonly infeasibleMultisets: SparseMultiset[];
  readonly dominantMultisets: SparseMultiset[];
  readonly witnesses: PowerGridWitness[];
  readonly localMap: Map<string, PowerGridWitness>;
  bestCover: number;
  anyUnproven: boolean;
  tested: number;
  exhausted: boolean;
}

const isCleanInfiniteBaseOutcome = (outcome: SingleCraftedCandidateOutcome): boolean =>
  outcome.cover === Number.POSITIVE_INFINITY &&
  outcome.witnesses.some(
    (w) => (w.isUnconditionalInfinite || w.isZeroPowerResourceInfinite) && w.requiredServiceNodes.length === 0,
  );

const countsToSparseMultiset = (counts: readonly number[]): SparseMultiset => {
  const out: (readonly [number, number])[] = [];
  for (let i = 0; i < counts.length; i += 1) {
    if (counts[i]! > 0) {
      out.push([i, counts[i]!]);
    }
  }
  return out;
};

const multisetMatchesAny = (counts: readonly number[], list: readonly SparseMultiset[]): boolean =>
  list.some((m) => m.every(([idx, need]) => counts[idx]! >= need));

const materializeWiredMultiset = (candidates: readonly ResolvedNode[], counts: readonly number[]): ResolvedNode[] => {
  const wiredAdded: ResolvedNode[] = [];
  for (let i = 0; i < candidates.length; i += 1) {
    const cnt = counts[i]!;
    if (cnt <= 0) {
      continue;
    }
    const base = candidates[i]!;
    for (let k = 0; k < cnt; k += 1) {
      wiredAdded.push(k === 0 ? base : { ...base, id: `${base.id}#${k + 1}` });
    }
  }
  return wiredAdded;
};

const evaluateCraftedMultisetLeaf = (ctx: CraftedProviderSearchContext): void => {
  if (
    multisetMatchesAny(ctx.counts, ctx.infeasibleMultisets) ||
    multisetMatchesAny(ctx.counts, ctx.dominantMultisets)
  ) {
    return;
  }
  if (ctx.tested >= MAX_CRAFTED_PROVIDER_SUBSETS) {
    ctx.exhausted = true;
    return;
  }
  ctx.tested += 1;
  const wiredAdded = materializeWiredMultiset(ctx.candidates, ctx.counts);
  const outcome = evaluateSingleCraftedCandidate({
    ...ctx.baseParams,
    placedNodes: ctx.placedNodes,
    wiredAdded,
    witnessesByKey: ctx.localMap,
  });
  if (outcome.bundleInfeasible) {
    ctx.infeasibleMultisets.push(countsToSparseMultiset(ctx.counts));
  }
  if (outcome.dominatedInfinite) {
    ctx.dominantMultisets.push(countsToSparseMultiset(ctx.counts));
  }
  ctx.bestCover = Math.max(ctx.bestCover, outcome.cover);
  ctx.anyUnproven = ctx.anyUnproven || outcome.unproven;
  for (const w of outcome.witnesses) {
    ctx.witnesses.push(w);
    recordWitnessInto(ctx.baseParams.registry, ctx.localMap, w);
    if (w.isZeroPowerResourceInfinite && w.requiredServiceNodes.length === 0) {
      ctx.dominantMultisets.push(countsToSparseMultiset(ctx.counts));
    }
  }
};

const visitCraftedMultisetSize = (
  ctx: CraftedProviderSearchContext,
  startIdx: number,
  remaining: number,
  suffixMax: readonly number[],
): void => {
  if (ctx.exhausted || ctx.localMap.has('~unconditional-infinite')) {
    return;
  }
  if (remaining === 0) {
    evaluateCraftedMultisetLeaf(ctx);
    return;
  }
  if (startIdx >= ctx.candidates.length || suffixMax[startIdx]! < remaining) {
    return;
  }
  const maxHere = Math.min(ctx.maxCopies[startIdx]!, remaining);
  for (let take = 0; take <= maxHere; take += 1) {
    ctx.counts[startIdx] = take;
    if (
      !(
        multisetMatchesAny(ctx.counts, ctx.infeasibleMultisets) || multisetMatchesAny(ctx.counts, ctx.dominantMultisets)
      )
    ) {
      visitCraftedMultisetSize(ctx, startIdx + 1, remaining - take, suffixMax);
    }
    if (ctx.exhausted || ctx.localMap.has('~unconditional-infinite')) {
      break;
    }
  }
  ctx.counts[startIdx] = 0;
};

const subsetDemandProfile = (
  placedNodes: readonly ResolvedNode[],
  target: ResolvedNode,
  candidates: readonly ResolvedNode[],
  segments: readonly PowerPhaseSegment[],
): {
  readonly totalDemandWatts: number;
  readonly hasBattery: boolean;
  readonly hasProducer: boolean;
  readonly hasWeakProducer: boolean;
  readonly minRoundTripEff: number;
} => {
  let totalDemandWatts = target.device.kind === 'consumer' ? target.device.demandWatts : 0;
  let hasBattery = false;
  let hasProducer = false;
  let minRoundTripEff = Number.POSITIVE_INFINITY;
  const noteNode = (n: ResolvedNode) => {
    if (n.device.kind === 'battery') {
      hasBattery = true;
      const rt = n.device.chargeEfficiency * n.device.dischargeEfficiency;
      if (rt > EPSILON) {
        minRoundTripEff = Math.min(minRoundTripEff, rt);
      }
    } else if (n.canProduce) {
      hasProducer = true;
    }
  };
  for (const n of placedNodes) {
    if (isCompetingConsumer(n, target.id) && n.device.kind === 'consumer') {
      totalDemandWatts += n.device.demandWatts;
    }
    noteNode(n);
  }
  for (const cp of candidates) {
    noteNode(cp);
  }
  const totalDemand = Math.max(1, totalDemandWatts);
  const hasWeakProducer =
    placedNodes.some((n) => isWeakProducerNode(n, totalDemand, segments)) ||
    candidates.some((n) => isWeakProducerNode(n, totalDemand, segments));
  return {
    totalDemandWatts: totalDemand,
    hasBattery,
    hasProducer,
    hasWeakProducer,
    minRoundTripEff: minRoundTripEff === Number.POSITIVE_INFINITY ? 0 : minRoundTripEff,
  };
};

const collectBoundedWiredCandidates = (params: {
  readonly placedNodes: readonly ResolvedNode[];
  readonly target: ResolvedNode;
  readonly extraWiredCandidates: readonly ResolvedNode[];
  readonly segments: readonly PowerPhaseSegment[];
  readonly liquidVolumeMicrolitres: ReadonlyMap<string, number>;
}): {
  readonly activeCandidates: ResolvedNode[];
  readonly maxCopies: number[];
  readonly suffixMax: number[];
  readonly cappedIndices: number[];
} => {
  const { placedNodes, target, extraWiredCandidates, segments, liquidVolumeMicrolitres } = params;
  const profile = subsetDemandProfile(placedNodes, target, extraWiredCandidates, segments);
  const finiteGeneratorMaxWh = computeFiniteGeneratorMaxWh(
    [placedNodes, extraWiredCandidates],
    liquidVolumeMicrolitres,
  );
  const activeCandidates: ResolvedNode[] = [];
  const maxCopies: number[] = [];
  const cappedIndices: number[] = [];
  for (const cp of extraWiredCandidates) {
    const bound = maxUsefulCopiesForProvider({
      provider: cp,
      totalDemandWatts: profile.totalDemandWatts,
      segments,
      hasBattery: profile.hasBattery,
      hasProducer: profile.hasProducer,
      hasWeakProducer: profile.hasWeakProducer,
      finiteGeneratorMaxWh,
      minRoundTripEff: profile.minRoundTripEff,
    });
    if (bound.copies <= 0) {
      continue;
    }
    const idx = activeCandidates.length;
    activeCandidates.push(cp);
    maxCopies.push(bound.copies);
    if (bound.capped) {
      cappedIndices.push(idx);
    }
  }
  const suffixMax = new Array<number>(activeCandidates.length + 1).fill(0);
  for (let i = activeCandidates.length - 1; i >= 0; i -= 1) {
    suffixMax[i] = maxCopies[i]! + suffixMax[i + 1]!;
  }
  return { activeCandidates, maxCopies, suffixMax, cappedIndices };
};

const hasActiveWiredCapTruncation = (ctx: CraftedProviderSearchContext, cappedIndices: readonly number[]): boolean => {
  for (const idx of cappedIndices) {
    const probeCounts = new Array<number>(ctx.candidates.length).fill(0);
    probeCounts[idx] = ctx.maxCopies[idx]! + 1;
    if (
      multisetMatchesAny(probeCounts, ctx.dominantMultisets) ||
      multisetMatchesAny(probeCounts, ctx.infeasibleMultisets)
    ) {
      continue;
    }
    if (ctx.baseParams.resolveConstructedBundle) {
      const extra = materializeWiredMultiset(ctx.candidates, probeCounts);
      const requiredCraftedEntities = collectRequiredCraftedEntities(
        ctx.baseParams.subset,
        ctx.baseParams.target,
        ctx.baseParams.extraTargetInBase,
        extra,
      );
      const probe = ctx.baseParams.resolveConstructedBundle({
        requiredCraftedEntities,
        cablesNeeded: ctx.baseParams.cablesNeeded,
        chosenChoices: ctx.baseParams.chosenChoices,
        neededLiquids: new Set(),
      });
      if (!(probe.feasible || probe.unproven)) {
        continue;
      }
    }
    return true;
  }
  return false;
};

const evaluatePlacedOnlySubset = (
  params: EvaluateConcreteSubsetParams,
  placedNodes: readonly ResolvedNode[],
): ConcreteSubsetResult => {
  const baseOutcome = evaluateSingleCraftedCandidate({
    ...params,
    placedNodes,
    wiredAdded: [],
    witnessesByKey: params.witnessesByKey,
  });
  const bestCover = Math.max(0, baseOutcome.cover);
  const hasUncondInf =
    (params.witnessesByKey?.has('~unconditional-infinite') ?? false) ||
    baseOutcome.witnesses.some((w) => w.isUnconditionalInfinite);
  return {
    cover: bestCover,
    unproven: !hasUncondInf && baseOutcome.unproven,
    witnesses: baseOutcome.witnesses,
  };
};

const evaluateConcreteSubset = (params: EvaluateConcreteSubsetParams): ConcreteSubsetResult => {
  const { subset, target, extraTargetInBase, craftedProviders, segments, witnessesByKey } = params;
  if (!subsetHasSupply(subset, craftedProviders.length)) {
    return { cover: 0, unproven: false, witnesses: [] };
  }
  const hasWired = subset.some((comp) => comp.wired);
  const placedNodes = collectSubsetNodes(subset, target, extraTargetInBase, []);
  const extraWiredCandidates = hasWired ? craftedProviders.filter((cp) => !placedNodes.includes(cp)) : [];
  if (extraWiredCandidates.length === 0) {
    return evaluatePlacedOnlySubset(params, placedNodes);
  }

  const witnesses: PowerGridWitness[] = [];
  const localMap = new Map<string, PowerGridWitness>(witnessesByKey);
  const baseOutcome = evaluateSingleCraftedCandidate({
    ...params,
    placedNodes,
    wiredAdded: [],
    witnessesByKey: localMap,
  });
  const bestCover = Math.max(0, baseOutcome.cover);
  const anyUnproven = baseOutcome.unproven;
  for (const w of baseOutcome.witnesses) {
    witnesses.push(w);
    recordWitnessInto(params.registry, localMap, w);
  }
  if (isCleanInfiniteBaseOutcome(baseOutcome) || baseOutcome.dominatedInfinite || baseOutcome.bundleInfeasible) {
    return {
      cover: bestCover,
      unproven: !localMap.has('~unconditional-infinite') && anyUnproven,
      witnesses,
    };
  }

  const { activeCandidates, maxCopies, suffixMax, cappedIndices } = collectBoundedWiredCandidates({
    placedNodes,
    target,
    extraWiredCandidates,
    segments,
    liquidVolumeMicrolitres: params.resourceSolver.liquidVolumeMicrolitres,
  });
  if (activeCandidates.length === 0) {
    return {
      cover: bestCover,
      unproven: !localMap.has('~unconditional-infinite') && anyUnproven,
      witnesses,
    };
  }

  // Search constructible multisets of wired craftable providers in ascending total cardinality,
  // retaining incomparable construction-cost witnesses and pruning only unconstructible or strictly dominated multisets.
  const searchCtx: CraftedProviderSearchContext = {
    baseParams: params,
    placedNodes,
    candidates: activeCandidates,
    maxCopies,
    counts: new Array<number>(activeCandidates.length).fill(0),
    infeasibleMultisets: [],
    dominantMultisets: [],
    witnesses,
    localMap,
    bestCover,
    anyUnproven,
    tested: 0,
    exhausted: false,
  };

  for (
    let size = 1;
    size <= suffixMax[0]! && !searchCtx.exhausted && !searchCtx.localMap.has('~unconditional-infinite');
    size += 1
  ) {
    visitCraftedMultisetSize(searchCtx, 0, size, suffixMax);
  }
  const hasUncondInf = searchCtx.localMap.has('~unconditional-infinite');
  const cappedUnproven = !hasUncondInf && hasActiveWiredCapTruncation(searchCtx, cappedIndices);
  const unproven = !hasUncondInf && (searchCtx.exhausted || searchCtx.anyUnproven || cappedUnproven);
  return {
    cover: searchCtx.bestCover,
    unproven,
    witnesses: searchCtx.witnesses,
  };
};

const witnessDedupeKey = (registry: Registry, w: PowerGridWitness): string => {
  const genIds = w.nodes
    .filter((n) => n.device.kind === 'generator')
    .map((n) => n.id)
    .sort(compareCodeUnits)
    .join(',');
  const batIds = w.nodes
    .filter((n) => n.device.kind === 'battery')
    .map((n) => n.id)
    .sort(compareCodeUnits)
    .join(',');
  const consumableSig = consumableFurnitureSignature(registry, w.nodes);
  const serviceSig = serviceNodesSignature(w.requiredServiceNodes);
  return `${choicesSignature(w.exclusiveChoices)}|${w.cablesNeeded}|${w.requiredCraftedEntities.join(',')}|${w.tankLiquids.join(',')}|${genIds}|${batIds}|${consumableSig}|${serviceSig}`;
};

const recordWitnessInto = (
  registry: Registry,
  witnessesByKey: Map<string, PowerGridWitness>,
  witness: PowerGridWitness,
): void => {
  if (witness.isUnconditionalInfinite) {
    witnessesByKey.clear();
    witnessesByKey.set('~unconditional-infinite', witness);
    witnessDomIndexCache.delete(witnessesByKey);
    return;
  }
  if (witnessesByKey.has('~unconditional-infinite')) {
    return;
  }
  const key = witnessDedupeKey(registry, witness);
  const prev = witnessesByKey.get(key);
  if (!prev || witness.maxCoverGameSeconds > prev.maxCoverGameSeconds + EPSILON) {
    witnessesByKey.set(key, witness);
    if (prev) {
      witnessDomIndexCache.delete(witnessesByKey);
    } else {
      const domIdx = witnessDomIndexCache.get(witnessesByKey);
      if (domIdx) {
        addIndexedWitnessToDomIndex(domIdx, getIndexedWitness(registry, witness));
      }
    }
  }
};

interface BaseComponentPool {
  readonly components: readonly BuiltComponent[];
  readonly memberIds: ReadonlySet<string>;
  readonly nodeIds: ReadonlySet<string>;
  readonly candidateMembers: readonly (readonly PowerWitnessNode[])[];
  readonly candidateTargetIds?: readonly string[] | undefined;
}

const makeBaseComponentPool = (
  components: readonly BuiltComponent[],
  candidateTargetIds?: readonly string[],
): BaseComponentPool | undefined => {
  if (components.length <= 1) {
    return undefined;
  }
  const memberIds = new Set<string>();
  const nodeIds = new Set<string>();
  const candidateMembers: (readonly PowerWitnessNode[])[] = [];
  for (const comp of components) {
    memberIds.add(comp.id);
    for (const n of comp.nodes) {
      nodeIds.add(n.id);
    }
    candidateMembers.push(comp.nodes.map(toPowerWitnessNode));
  }
  return { components, memberIds, nodeIds, candidateMembers, candidateTargetIds };
};

const buildHelperPoolsForSubset = (
  basePool: BaseComponentPool | undefined,
  chosen: readonly BuiltComponent[],
  activePools: readonly PowerWitnessHelperPool[],
): PowerWitnessHelperPool[] => {
  if (!basePool) {
    return activePools.length > 0 ? [...activePools] : [];
  }
  const chosenFromBasePool = chosen.filter((c) => basePool.memberIds.has(c.id));
  const filteredActive = activePools.filter((p) => !p.chosenMemberIds.some((id) => basePool.nodeIds.has(id)));
  if (chosenFromBasePool.length === 0 || chosenFromBasePool.length >= basePool.components.length) {
    return filteredActive;
  }
  const chosenMemberIds: string[] = [];
  for (const c of chosenFromBasePool) {
    for (const n of c.nodes) {
      chosenMemberIds.push(n.id);
    }
  }
  const mergedPool: PowerWitnessHelperPool = {
    takeCount: chosenFromBasePool.length,
    chosenMemberIds,
    candidateMembers: basePool.candidateMembers,
    candidateTargetIds: basePool.candidateTargetIds,
  };
  return [mergedPool, ...filteredActive];
};

interface StreamingSearchParams {
  readonly registry: Registry;
  readonly baseComponent: BuiltComponent;
  readonly basePool?: BaseComponentPool | undefined;
  readonly groups: readonly (readonly BuiltComponent[])[];
  readonly riskyRelaySet: ReadonlySet<BuiltComponent>;
  readonly constrainedGroups: ReadonlySet<string>;
  readonly relaySockets: readonly number[];
  readonly maxCables: number;
  readonly directCableCount: number | undefined;
  readonly directPlacedCableCount: number | undefined;
  readonly hasCraftableCables: boolean;
  readonly craftableVesselLiquids: ReadonlySet<string> | undefined;
  readonly resolveConstructedBundle: ((req: ConstructedBundleRequest) => ConstructedBundleResolution) | undefined;
  readonly target: ResolvedNode;
  readonly extraTargetInBase: boolean;
  readonly craftedProviders: readonly ResolvedNode[];
  readonly segments: readonly PowerPhaseSegment[];
  readonly resourceSolver: ExclusiveResourceSolver;
  readonly allGroups: ReadonlyMap<string, PlacementChoiceGroup> | undefined;
  readonly initialBest: number;
  readonly initialUnproven: boolean;
  readonly witnessesByKey: Map<string, PowerGridWitness>;
}

const buildGroupPruningTables = (
  groups: readonly (readonly BuiltComponent[])[],
  craftedProviderCount: number,
  targetId: string,
  riskyRelayStartIdx: number,
): {
  readonly suffixHasSupply: boolean[];
  readonly suffixMaxSingleSockets: number[];
  readonly suffixTotalCount: number[];
  readonly suffixNonPureConsumerCompetingWatts: number[];
  readonly suffixMaxSocketDeficitBeforeRelays: number[];
} => {
  const n = groups.length;
  const suffixHasSupply = new Array<boolean>(n + 1).fill(false);
  const suffixMaxSingleSockets = new Array<number>(n + 1).fill(0);
  const suffixTotalCount = new Array<number>(n + 1).fill(0);
  const suffixNonPureConsumerCompetingWatts = new Array<number>(n + 1).fill(0);
  const suffixMaxSocketDeficitBeforeRelays = new Array<number>(n + 1).fill(0);
  for (let i = n - 1; i >= 0; i -= 1) {
    const rep = groups[i]![0]!;
    const hasSupply = rep.hasPowerProvider || (rep.wired && craftedProviderCount > 0);
    suffixHasSupply[i] = hasSupply || suffixHasSupply[i + 1]!;
    suffixMaxSingleSockets[i] = Math.max(rep.socketCount, suffixMaxSingleSockets[i + 1]!);
    suffixTotalCount[i] = groups[i]!.length + suffixTotalCount[i + 1]!;
    const isPureCons = !hasSupply && rep.socketCount < 3 && rep.hasCompetingConsumer;
    const compWatts = isPureCons ? 0 : componentCompetingWatts(rep, targetId) * groups[i]!.length;
    suffixNonPureConsumerCompetingWatts[i] = compWatts + suffixNonPureConsumerCompetingWatts[i + 1]!;
    const deficitPerCopy = i < riskyRelayStartIdx && rep.socketCount < 2 ? 2 - rep.socketCount : 0;
    suffixMaxSocketDeficitBeforeRelays[i] =
      deficitPerCopy * groups[i]!.length + suffixMaxSocketDeficitBeforeRelays[i + 1]!;
  }
  return {
    suffixHasSupply,
    suffixMaxSingleSockets,
    suffixTotalCount,
    suffixNonPureConsumerCompetingWatts,
    suffixMaxSocketDeficitBeforeRelays,
  };
};

const componentCompetingWatts = (comp: BuiltComponent, targetId: string): number => {
  let sum = 0;
  for (const n of comp.nodes) {
    if (isCompetingConsumer(n, targetId) && n.device.kind === 'consumer') {
      sum += n.device.demandWatts;
    }
  }
  return sum;
};

const componentMinCompetingWatts = (comp: BuiltComponent, targetId: string): number => {
  let min = Number.POSITIVE_INFINITY;
  for (const n of comp.nodes) {
    if (isCompetingConsumer(n, targetId) && n.device.kind === 'consumer') {
      min = Math.min(min, n.device.demandWatts);
    }
  }
  return min;
};

const groupHasFiniteResource = (comp: BuiltComponent): boolean =>
  comp.nodes.some((n) => n.device.kind === 'generator' || n.device.kind === 'battery');

const findInitialMinFreeInfiniteCables = (
  registry: Registry,
  witnessesByKey: ReadonlyMap<string, PowerGridWitness>,
  extraTargetInBase: boolean,
): number => {
  let minCables = Number.POSITIVE_INFINITY;
  for (const w of witnessesByKey.values()) {
    if (isFreeInfiniteWitness(registry, w, extraTargetInBase)) {
      minCables = Math.min(minCables, w.cablesNeeded);
    }
  }
  return minCables;
};

const makeHelperPoolForGroup = (group: readonly BuiltComponent[], take: number): PowerWitnessHelperPool => {
  const chosenMemberIds: string[] = [];
  for (let k = 0; k < take; k += 1) {
    for (const n of group[k]!.nodes) {
      chosenMemberIds.push(n.id);
    }
  }
  return {
    takeCount: take,
    chosenMemberIds,
    candidateMembers: group.map((c) => c.nodes.map(toPowerWitnessNode)),
  };
};

interface SubsetDfsState {
  readonly groupIdx: number;
  readonly extraSoFar: number;
  readonly sumSockets: number;
  readonly hasSupply: boolean;
  readonly otherCompetingWatts: number;
  readonly currentChoices: readonly ExclusiveTag[];
}

interface DominantHelperSubset {
  readonly cablesNeeded: number;
  readonly takes: readonly (readonly [number, number])[];
}

interface SubsetSearchRunner {
  readonly params: StreamingSearchParams;
  readonly maxExtra: number;
  readonly initialState: SubsetDfsState;
  readonly pureGenTailStartIdx: number;
  readonly riskyRelayStartIdx: number;
  effectiveMaxCables: number;
  readonly suffixHasSupply: readonly boolean[];
  readonly suffixMaxSingleSockets: readonly number[];
  readonly suffixTotalCount: readonly number[];
  readonly suffixNonPureConsumerCompetingWatts: readonly number[];
  readonly suffixMaxSocketDeficitBeforeRelays: readonly number[];
  readonly chosen: BuiltComponent[];
  readonly chosenTakes: number[];
  readonly dominantSubsets: DominantHelperSubset[];
  readonly activePools: PowerWitnessHelperPool[];
  best: number;
  anyUnproven: boolean;
  minFreeInfiniteCables: number;
  evaluatedSubsets: number;
  exhausted: boolean;
  foundOptimalFreeInfinite: boolean;
}

const isPrefixDominatedByZeroResourceInf = (runner: SubsetSearchRunner, targetExtra: number): boolean => {
  const { params, chosen } = runner;
  const zeroInf = getWitnessDomIndex(params.registry, params.witnessesByKey).zeroResourceInf;
  if (zeroInf.length === 0) {
    return false;
  }
  const eligible = zeroInf.filter(
    (idx) => idx.w.requiredServiceNodes.length === 0 && idx.w.cablesNeeded <= targetExtra,
  );
  if (eligible.length === 0) {
    return false;
  }
  const chosenChoices = mergeSubsetChoices(chosen);
  const baseCrafted = countStrings(collectRequiredCraftedEntities(chosen, params.target, params.extraTargetInBase, []));
  const chosenNodes = collectSubsetNodes(chosen, params.target, params.extraTargetInBase, []);
  const chosenConsumables = countStrings(
    chosenNodes.filter((n) => isConsumableFurniture(params.registry, n.furniture)).map((n) => n.furniture),
  );
  return eligible.some(
    (idx) =>
      choicesSubsumedBy(idx.w.exclusiveChoices, chosenChoices) &&
      countsSubsumedBy(idx.craftedCounts, baseCrafted) &&
      countsSubsumedBy(idx.consumableCounts, chosenConsumables),
  );
};

const isSubsetDominated = (runner: SubsetSearchRunner, targetExtra: number): boolean =>
  runner.dominantSubsets.some(
    (dom) => dom.cablesNeeded <= targetExtra && dom.takes.every(([idx, need]) => runner.chosenTakes[idx]! >= need),
  ) || isPrefixDominatedByZeroResourceInf(runner, targetExtra);

const recordDominantSubset = (runner: SubsetSearchRunner, cablesNeeded: number): void => {
  if (runner.dominantSubsets.length >= 64) {
    return;
  }
  const takes: (readonly [number, number])[] = [];
  for (let i = 0; i < runner.chosenTakes.length; i += 1) {
    const take = runner.chosenTakes[i]!;
    if (take > 0) {
      takes.push([i, take]);
    }
  }
  if (takes.length > 0) {
    runner.dominantSubsets.push({ cablesNeeded, takes });
  }
};

const absorbSubsetWitness = (runner: SubsetSearchRunner, w: PowerGridWitness, targetExtra: number): boolean => {
  const { params, chosen } = runner;
  recordWitnessInto(params.registry, params.witnessesByKey, w);
  if (
    w.isZeroPowerResourceInfinite &&
    w.requiredCraftedEntities.length <= (params.extraTargetInBase ? 1 : 0) &&
    w.requiredServiceNodes.length === 0
  ) {
    recordDominantSubset(runner, w.cablesNeeded);
    if (
      isBaseFreeInfiniteWitness({
        registry: params.registry,
        witness: w,
        baseChoices: params.baseComponent.exclusiveChoices,
        extraTargetInBase: params.extraTargetInBase,
        chosen,
      })
    ) {
      runner.effectiveMaxCables = Math.min(runner.effectiveMaxCables, w.cablesNeeded - 1);
      if (w.cablesNeeded <= targetExtra) {
        runner.foundOptimalFreeInfinite = true;
      }
    }
    if (isFreeInfiniteWitness(params.registry, w, params.extraTargetInBase)) {
      runner.minFreeInfiniteCables = Math.min(runner.minFreeInfiniteCables, w.cablesNeeded);
    }
  }
  return w.isUnconditionalInfinite;
};

const mergeSubsetChoices = (subset: readonly BuiltComponent[]): readonly ExclusiveTag[] => {
  let acc: readonly ExclusiveTag[] = [];
  for (const comp of subset) {
    if (comp.exclusiveChoices.length > 0) {
      acc = mergeExclusiveChoices(acc, comp.exclusiveChoices);
    }
  }
  return acc;
};

const isPureConsumerHelper = (comp: BuiltComponent, craftedProviderCount: number): boolean =>
  !(comp.hasPowerProvider || (comp.wired && craftedProviderCount > 0)) &&
  comp.socketCount < 3 &&
  comp.hasCompetingConsumer;

const hasUnsatisfiedPureConsumer = (
  chosen: readonly BuiltComponent[],
  craftedProviderCount: number,
  targetId: string,
  otherCompetingWatts: number,
): boolean => {
  for (let i = 1; i < chosen.length; i += 1) {
    const comp = chosen[i]!;
    if (
      isPureConsumerHelper(comp, craftedProviderCount) &&
      otherCompetingWatts <= componentMinCompetingWatts(comp, targetId) + EPSILON
    ) {
      return true;
    }
  }
  return false;
};

const finishSubsetCandidate = (runner: SubsetSearchRunner, state: SubsetDfsState, targetExtra: number): boolean => {
  if (!state.hasSupply || isSubsetDominated(runner, targetExtra)) {
    return false;
  }
  const { params, effectiveMaxCables, chosen, activePools } = runner;
  if (hasUnsatisfiedPureConsumer(chosen, params.craftedProviders.length, params.target.id, state.otherCompetingWatts)) {
    return false;
  }
  const cablesNeeded = minCablesWithRelays(targetExtra, state.sumSockets, effectiveMaxCables, params.relaySockets);
  if (cablesNeeded === Number.POSITIVE_INFINITY) {
    return false;
  }
  runner.evaluatedSubsets += 1;
  const res = evaluateConcreteSubset({
    registry: params.registry,
    subset: chosen,
    chosenChoices: mergeSubsetChoices(chosen),
    cablesNeeded,
    directCableCount: params.directCableCount,
    directPlacedCableCount: params.directPlacedCableCount,
    hasCraftableCables: params.hasCraftableCables,
    craftableVesselLiquids: params.craftableVesselLiquids,
    resolveConstructedBundle: params.resolveConstructedBundle,
    helperPools: buildHelperPoolsForSubset(params.basePool, chosen, activePools),
    target: params.target,
    extraTargetInBase: params.extraTargetInBase,
    craftedProviders: params.craftedProviders,
    segments: params.segments,
    resourceSolver: params.resourceSolver,
    witnessesByKey: params.witnessesByKey,
  });
  let hitUnconditionalInfinite = false;
  for (const w of res.witnesses) {
    if (absorbSubsetWitness(runner, w, targetExtra)) {
      hitUnconditionalInfinite = true;
    }
  }
  runner.best = Math.max(runner.best, res.cover);
  runner.anyUnproven = runner.anyUnproven || res.unproven;
  if (hitUnconditionalInfinite || runner.foundOptimalFreeInfinite) {
    return true;
  }
  if (runner.evaluatedSubsets >= MAX_POWER_SUBSETS) {
    runner.exhausted = true;
    return true;
  }
  return false;
};

const canSubsetReachTarget = (
  runner: SubsetSearchRunner,
  state: SubsetDfsState,
  targetExtra: number,
  rem: number,
): boolean => {
  const { params, suffixHasSupply, suffixMaxSingleSockets, suffixTotalCount, effectiveMaxCables } = runner;
  if (state.groupIdx >= params.groups.length || suffixTotalCount[state.groupIdx]! < rem) {
    return false;
  }
  if (!(state.hasSupply || suffixHasSupply[state.groupIdx]!)) {
    return false;
  }
  const maxPossibleSockets = state.sumSockets + rem * suffixMaxSingleSockets[state.groupIdx]!;
  return (
    minCablesWithRelays(targetExtra, maxPossibleSockets, effectiveMaxCables, params.relaySockets) !==
    Number.POSITIVE_INFINITY
  );
};

const mergeCountsMaps = (
  a: ReadonlyMap<string, number>,
  b?: ReadonlyMap<string, number>,
  c?: ReadonlyMap<string, number>,
): Map<string, number> => {
  const out = new Map<string, number>(a);
  for (const src of [b, c]) {
    if (!src) {
      continue;
    }
    for (const [k, v] of src) {
      out.set(k, (out.get(k) ?? 0) + v);
    }
  }
  return out;
};

interface PureGenEntry {
  readonly genId: string;
  readonly liquid: string | undefined;
  readonly comp: BuiltComponent;
  readonly inChosen: boolean;
  readonly consumables: ReadonlyMap<string, number>;
  readonly competing: ReadonlyMap<string, number>;
}

const singleServiceNodeFullyCoveredByInfinite = (params: {
  readonly registry: Registry;
  readonly node: ResolvedNode;
  readonly chosenChoices: readonly ExclusiveTag[];
  readonly targetExtra: number;
  readonly baseCrafted: ReadonlyMap<string, number>;
  readonly chosenConsumables: ReadonlyMap<string, number>;
  readonly witnessesByKey: ReadonlyMap<string, PowerGridWitness>;
}): boolean => {
  const { registry, node, chosenChoices, targetExtra, baseCrafted, chosenConsumables, witnessesByKey } = params;
  const spec = node.serviceSpec;
  if (!spec || spec.truncated || spec.partPlans.length === 0) {
    return false;
  }
  const zeroInf: IndexedWitnessForPrune[] = [];
  for (const idx of getWitnessDomIndex(registry, witnessesByKey).zeroResourceInf) {
    const { w } = idx;
    if (
      w.cablesNeeded <= targetExtra &&
      w.requiredServiceNodes.length <= 1 &&
      (w.requiredServiceNodes.length === 0 || w.requiredServiceNodes[0]!.nodeId === node.id) &&
      choicesSubsumedBy(w.exclusiveChoices, chosenChoices) &&
      qualitiesSubsumedBy(w.requiredServiceQualities, spec.qualities) &&
      skillsSubsumedBy(idx.serviceSkills, spec.skills) &&
      countsSubsumedBy(idx.craftedCounts, baseCrafted) &&
      countsSubsumedBy(idx.consumableCounts, chosenConsumables)
    ) {
      zeroInf.push(idx);
    }
  }
  if (zeroInf.length === 0) {
    return false;
  }
  return spec.partPlans.every((partReqs) => {
    const groupedReqs = groupPartRequirements(partReqs);
    return zeroInf.some((idx) => partRequirementsSubsumedBy(idx.servicePartReqs, groupedReqs));
  });
};

const collectChosenNonPureServiceNodes = (chosen: readonly BuiltComponent[]): ResolvedNode[] | undefined => {
  const serviceNodes: ResolvedNode[] = [];
  for (const comp of chosen) {
    for (const n of comp.nodes) {
      if (n.device.kind === 'battery' && n.device.capacityWh > 0) {
        return undefined;
      }
      if (n.serviceSpec !== undefined) {
        serviceNodes.push(n);
      } else if (n.canProduce && (n.device.kind !== 'generator' || n.fuelLitres === Number.POSITIVE_INFINITY)) {
        return undefined;
      }
    }
  }
  return serviceNodes;
};

const classifyChosenForPureGenPrune = (params: {
  readonly runner: SubsetSearchRunner;
  readonly chosenChoices: readonly ExclusiveTag[];
  readonly targetExtra: number;
  readonly baseCrafted: ReadonlyMap<string, number>;
  readonly chosenConsumables: ReadonlyMap<string, number>;
}): boolean => {
  const { runner, chosenChoices, targetExtra, baseCrafted, chosenConsumables } = params;
  const serviceNodes = collectChosenNonPureServiceNodes(runner.chosen);
  if (!serviceNodes) {
    return false;
  }
  return serviceNodes.every((node) =>
    singleServiceNodeFullyCoveredByInfinite({
      registry: runner.params.registry,
      node,
      chosenChoices,
      targetExtra,
      baseCrafted,
      chosenConsumables,
      witnessesByKey: runner.params.witnessesByKey,
    }),
  );
};

const collectPureGenEntriesForPrune = (
  runner: SubsetSearchRunner,
  groupIdx: number,
  chosenChoices: readonly ExclusiveTag[],
): { readonly entries: PureGenEntry[]; readonly chosenGenCount: number } => {
  const { registry, target, groups, allGroups } = runner.params;
  const entries: PureGenEntry[] = [];
  let chosenGenCount = 0;
  const pushComp = (comp: BuiltComponent, inChosen: boolean) => {
    const consumables = countStrings(
      comp.nodes.filter((n) => isConsumableFurniture(registry, n.furniture)).map((n) => n.furniture),
    );
    const competing = countCompetingConsumers(comp.nodes, target.id);
    for (const n of comp.nodes) {
      if (n.canProduce && n.serviceSpec === undefined && n.device.kind === 'generator') {
        entries.push({
          genId: n.id,
          liquid: n.device.tank?.liquid,
          comp,
          inChosen,
          consumables,
          competing,
        });
        if (inChosen) {
          chosenGenCount += 1;
        }
      }
    }
  };
  for (const comp of runner.chosen) {
    pushComp(comp, true);
  }
  for (let i = groupIdx; i < runner.riskyRelayStartIdx; i += 1) {
    const group = groups[i]!;
    if (!choicesCompatible(chosenChoices, group[0]!.exclusiveChoices, allGroups)) {
      continue;
    }
    for (const comp of group) {
      pushComp(comp, false);
    }
  }
  return { entries, chosenGenCount };
};

const collectPureGenWitnessesAtCables = (
  registry: Registry,
  witnessesByKey: ReadonlyMap<string, PowerGridWitness>,
  targetExtra: number,
  baseCrafted: ReadonlyMap<string, number>,
): IndexedWitnessForPrune[] => {
  const out: IndexedWitnessForPrune[] = [];
  for (const idx of getWitnessDomIndex(registry, witnessesByKey).pureGen) {
    const { w } = idx;
    if (
      w.cablesNeeded <= targetExtra &&
      w.requiredServiceNodes.length === 0 &&
      w.maxCoverGameSeconds > EPSILON &&
      countsSubsumedBy(idx.craftedCounts, baseCrafted)
    ) {
      out.push(idx);
    }
  }
  return out;
};

const allPureEntriesCoveredSingle = (params: {
  readonly entries: readonly PureGenEntry[];
  readonly pureWitnesses: readonly IndexedWitnessForPrune[];
  readonly chosenChoices: readonly ExclusiveTag[];
  readonly chosenConsumables: ReadonlyMap<string, number>;
}): boolean => {
  const { entries, pureWitnesses, chosenChoices, chosenConsumables } = params;
  for (const e of entries) {
    const choices = e.inChosen ? chosenChoices : mergeExclusiveChoices(chosenChoices, e.comp.exclusiveChoices);
    const cons = e.inChosen ? chosenConsumables : mergeCountsMaps(chosenConsumables, e.consumables);
    const ok = pureWitnesses.some(
      (s) =>
        witnessCanBindSingleGen(s, e.genId) &&
        choicesSubsumedBy(s.w.exclusiveChoices, choices) &&
        countsSubsumedBy(s.consumableCounts, cons) &&
        s.w.tankLiquids.every((liq) => liq === e.liquid),
    );
    if (!ok) {
      return false;
    }
  }
  return true;
};

const purePairCoveredByWitnesses = (params: {
  readonly a: PureGenEntry;
  readonly b: PureGenEntry;
  readonly aChoices: readonly ExclusiveTag[];
  readonly pureWitnesses: readonly IndexedWitnessForPrune[];
  readonly chosenConsumables: ReadonlyMap<string, number>;
  readonly chosenCompeting: ReadonlyMap<string, number>;
  readonly allGroups: ReadonlyMap<string, PlacementChoiceGroup> | undefined;
}): boolean => {
  const { a, b, aChoices, pureWitnesses, chosenConsumables, chosenCompeting, allGroups } = params;
  if (a.genId === b.genId) {
    return true;
  }
  const reuseA = b.inChosen || a.comp === b.comp;
  if (!(reuseA || choicesCompatible(aChoices, b.comp.exclusiveChoices, allGroups))) {
    return true;
  }
  const choices = reuseA ? aChoices : mergeExclusiveChoices(aChoices, b.comp.exclusiveChoices);
  const cons = mergeCountsMaps(
    chosenConsumables,
    a.inChosen ? undefined : a.consumables,
    reuseA ? undefined : b.consumables,
  );
  const competing = mergeCountsMaps(
    chosenCompeting,
    a.inChosen ? undefined : a.competing,
    reuseA ? undefined : b.competing,
  );
  return pureWitnesses.some(
    (s) =>
      witnessCanBindPair(s, a.genId, b.genId) &&
      choicesSubsumedBy(s.w.exclusiveChoices, choices) &&
      countsSubsumedBy(s.consumableCounts, cons) &&
      countsSubsumedBy(s.competingConsumers, competing) &&
      s.w.tankLiquids.every((liq) => liq === a.liquid || liq === b.liquid),
  );
};

const allPureEntriesCoveredPairs = (params: {
  readonly entries: readonly PureGenEntry[];
  readonly pureWitnesses: readonly IndexedWitnessForPrune[];
  readonly chosenChoices: readonly ExclusiveTag[];
  readonly chosenConsumables: ReadonlyMap<string, number>;
  readonly chosenCompeting: ReadonlyMap<string, number>;
  readonly allGroups: ReadonlyMap<string, PlacementChoiceGroup> | undefined;
}): boolean => {
  const { entries, pureWitnesses, chosenChoices, chosenConsumables, chosenCompeting, allGroups } = params;
  for (let i = 0; i < entries.length; i += 1) {
    const a = entries[i]!;
    const aChoices = a.inChosen ? chosenChoices : mergeExclusiveChoices(chosenChoices, a.comp.exclusiveChoices);
    for (let j = i + 1; j < entries.length; j += 1) {
      if (
        !purePairCoveredByWitnesses({
          a,
          b: entries[j]!,
          aChoices,
          pureWitnesses,
          chosenConsumables,
          chosenCompeting,
          allGroups,
        })
      ) {
        return false;
      }
    }
  }
  return true;
};

const isPureGenSuffixDominated = (
  runner: SubsetSearchRunner,
  state: SubsetDfsState,
  targetExtra: number,
  rem: number,
): boolean => {
  const { params, chosen } = runner;
  if (params.craftedProviders.length > 0 || state.groupIdx !== runner.pureGenTailStartIdx) {
    return false;
  }
  if (params.witnessesByKey.has('~unconditional-infinite')) {
    return true;
  }
  const chosenChoices = mergeSubsetChoices(chosen);
  const baseCrafted = countStrings(collectRequiredCraftedEntities(chosen, params.target, params.extraTargetInBase, []));
  const chosenNodes = collectSubsetNodes(chosen, params.target, params.extraTargetInBase, []);
  const chosenConsumables = countStrings(
    chosenNodes.filter((n) => isConsumableFurniture(params.registry, n.furniture)).map((n) => n.furniture),
  );
  if (
    !classifyChosenForPureGenPrune({
      runner,
      chosenChoices,
      targetExtra,
      baseCrafted,
      chosenConsumables,
    })
  ) {
    return false;
  }
  const pureWitnesses = collectPureGenWitnessesAtCables(
    params.registry,
    params.witnessesByKey,
    targetExtra,
    baseCrafted,
  );
  if (pureWitnesses.length === 0) {
    return false;
  }
  const { entries, chosenGenCount } = collectPureGenEntriesForPrune(runner, state.groupIdx, chosenChoices);
  if (entries.length === 0) {
    return false;
  }
  if (allPureEntriesCoveredSingle({ entries, pureWitnesses, chosenChoices, chosenConsumables })) {
    return true;
  }
  if (
    runner.riskyRelayStartIdx < params.groups.length &&
    state.sumSockets < 2 * state.extraSoFar + runner.suffixMaxSocketDeficitBeforeRelays[state.groupIdx]!
  ) {
    return false;
  }
  if (chosenGenCount + rem < 2) {
    return false;
  }
  const chosenCompeting = countCompetingConsumers(chosenNodes, params.target.id);
  return allPureEntriesCoveredPairs({
    entries,
    pureWitnesses,
    chosenChoices,
    chosenConsumables,
    chosenCompeting,
    allGroups: params.allGroups,
  });
};

const runSubsetDfs = (runner: SubsetSearchRunner, state: SubsetDfsState, targetExtra: number): boolean => {
  const rem = targetExtra - state.extraSoFar;
  if (rem === 0) {
    return finishSubsetCandidate(runner, state, targetExtra);
  }
  if (state.extraSoFar === 0 && state.groupIdx === 0 && isSubsetDominated(runner, targetExtra)) {
    return false;
  }
  if (
    state.groupIdx >= runner.riskyRelayStartIdx &&
    (state.extraSoFar === 0 || state.sumSockets >= 2 * state.extraSoFar)
  ) {
    return false;
  }
  if (!canSubsetReachTarget(runner, state, targetExtra, rem)) {
    return false;
  }
  if (isPureGenSuffixDominated(runner, state, targetExtra, rem)) {
    return false;
  }
  if (tryTakeSubsetGroup(runner, state, targetExtra, rem)) {
    return true;
  }
  return runSubsetDfs(runner, { ...state, groupIdx: state.groupIdx + 1 }, targetExtra);
};

const shouldTrackHelperPool = (group: readonly BuiltComponent[]): boolean => {
  if (group.length <= 1) {
    return false;
  }
  const rep = group[0]!;
  if (rep.nodes.some((n) => n.fromCrafted || n.serviceSpec !== undefined) || !groupHasFiniteResource(rep)) {
    return false;
  }
  const repFullChoicesKey = choicesSignature(rep.exclusiveChoices);
  return group.every((c) => choicesSignature(c.exclusiveChoices) === repFullChoicesKey);
};

const isPureConsumerGroupPruned = (runner: SubsetSearchRunner, state: SubsetDfsState, rep: BuiltComponent): boolean =>
  isPureConsumerHelper(rep, runner.params.craftedProviders.length) &&
  state.otherCompetingWatts + runner.suffixNonPureConsumerCompetingWatts[state.groupIdx + 1]! <=
    componentMinCompetingWatts(rep, runner.params.target.id) + EPSILON;

const tryTakeSubsetGroup = (
  runner: SubsetSearchRunner,
  state: SubsetDfsState,
  targetExtra: number,
  rem: number,
): boolean => {
  const { params, chosen, activePools } = runner;
  const group = params.groups[state.groupIdx]!;
  const rep = group[0]!;
  if (isPureConsumerGroupPruned(runner, state, rep)) {
    return false;
  }
  const repChoices = rep.exclusiveChoices.filter((t) => params.constrainedGroups.has(t.group));
  if (!choicesCompatible(state.currentChoices, repChoices, params.allGroups)) {
    return false;
  }
  const nextChoices = mergeExclusiveChoices(state.currentChoices, repChoices);
  const repHasSupply = state.hasSupply || rep.hasPowerProvider || (rep.wired && params.craftedProviders.length > 0);
  const repCompetingWatts = isPureConsumerHelper(rep, params.craftedProviders.length)
    ? 0
    : componentCompetingWatts(rep, params.target.id);
  const maxTake = Math.min(group.length, rem);
  const trackPool = shouldTrackHelperPool(group);
  let addedSockets = state.sumSockets;
  let addedOtherCompeting = state.otherCompetingWatts;
  for (let take = 1; take <= maxTake; take += 1) {
    chosen.push(group[take - 1]!);
    runner.chosenTakes[state.groupIdx] = take;
    addedSockets += group[take - 1]!.socketCount;
    addedOtherCompeting += repCompetingWatts;
    if (isSubsetDominated(runner, targetExtra)) {
      chosen.length -= take;
      runner.chosenTakes[state.groupIdx] = 0;
      return false;
    }
    const pushedPool = trackPool && take < group.length;
    if (pushedPool) {
      activePools.push(makeHelperPoolForGroup(group, take));
    }
    const stop = runSubsetDfs(
      runner,
      {
        groupIdx: state.groupIdx + 1,
        extraSoFar: state.extraSoFar + take,
        sumSockets: addedSockets,
        hasSupply: repHasSupply,
        otherCompetingWatts: addedOtherCompeting,
        currentChoices: nextChoices,
      },
      targetExtra,
    );
    if (pushedPool) {
      activePools.pop();
    }
    if (stop) {
      chosen.length -= take;
      runner.chosenTakes[state.groupIdx] = 0;
      return true;
    }
  }
  chosen.length -= maxTake;
  runner.chosenTakes[state.groupIdx] = 0;
  return false;
};

const buildSubsetOutcome = (
  cover: number,
  unproven: boolean,
  witnessesByKey: ReadonlyMap<string, PowerGridWitness>,
  minFreeInfiniteCables: number,
): TargetEvalOutcome => {
  const hasUnconditionalInfinite = witnessesByKey.has('~unconditional-infinite');
  return {
    cover,
    unproven: unproven && !hasUnconditionalInfinite,
    witnesses: [...witnessesByKey.values()],
    hasUnconditionalInfinite,
    minFreeInfiniteCables,
  };
};

const createSubsetSearchRunner = (params: StreamingSearchParams): SubsetSearchRunner | undefined => {
  const {
    registry,
    baseComponent,
    groups,
    constrainedGroups,
    maxCables,
    extraTargetInBase,
    craftedProviders,
    witnessesByKey,
  } = params;
  const initialMinFree = findInitialMinFreeInfiniteCables(registry, witnessesByKey, extraTargetInBase);
  const effectiveMaxCables = Math.min(maxCables, initialMinFree - 1);
  if (effectiveMaxCables <= 0 || baseComponent.socketCount <= 0 || groups.length === 0) {
    return undefined;
  }
  let riskyRelayStartIdx = groups.length;
  while (riskyRelayStartIdx > 0 && params.riskyRelaySet.has(groups[riskyRelayStartIdx - 1]![0]!)) {
    riskyRelayStartIdx -= 1;
  }
  const {
    suffixHasSupply,
    suffixMaxSingleSockets,
    suffixTotalCount,
    suffixNonPureConsumerCompetingWatts,
    suffixMaxSocketDeficitBeforeRelays,
  } = buildGroupPruningTables(groups, craftedProviders.length, params.target.id, riskyRelayStartIdx);
  const maxExtra = Math.min(effectiveMaxCables, suffixTotalCount[0]!);
  const initialState: SubsetDfsState = {
    groupIdx: 0,
    extraSoFar: 0,
    sumSockets: baseComponent.socketCount,
    hasSupply: subsetHasSupply([baseComponent], craftedProviders.length),
    otherCompetingWatts: componentCompetingWatts(baseComponent, params.target.id),
    currentChoices: baseComponent.exclusiveChoices.filter((t) => constrainedGroups.has(t.group)),
  };
  let pureGenTailStartIdx = riskyRelayStartIdx;
  while (pureGenTailStartIdx > 0 && isPureGenHelperComponent(groups[pureGenTailStartIdx - 1]![0]!)) {
    pureGenTailStartIdx -= 1;
  }
  return {
    params,
    maxExtra,
    initialState,
    pureGenTailStartIdx,
    riskyRelayStartIdx,
    effectiveMaxCables,
    suffixHasSupply,
    suffixMaxSingleSockets,
    suffixTotalCount,
    suffixNonPureConsumerCompetingWatts,
    suffixMaxSocketDeficitBeforeRelays,
    chosen: [baseComponent],
    chosenTakes: new Array<number>(groups.length).fill(0),
    dominantSubsets: [],
    activePools: [],
    best: params.initialBest,
    anyUnproven: params.initialUnproven,
    minFreeInfiniteCables: initialMinFree,
    evaluatedSubsets: 0,
    exhausted: false,
    foundOptimalFreeInfinite: false,
  };
};

/**
 * Bounded iterative-cardinality DFS ordered by descending peak provider output with sound pruning
 * (choice compatibility, socket-degree upper bound, supply existence). Short-circuits immediately ONLY when an
 * unconditional infinite witness is found; hitting `MAX_POWER_SUBSETS` with `best < Infinity` sets `unproven: true`.
 */
const searchCabledHelperSubsets = (params: StreamingSearchParams): TargetEvalOutcome => {
  const runner = createSubsetSearchRunner(params);
  if (!runner) {
    const initialMinFree = findInitialMinFreeInfiniteCables(
      params.registry,
      params.witnessesByKey,
      params.extraTargetInBase,
    );
    return buildSubsetOutcome(params.initialBest, params.initialUnproven, params.witnessesByKey, initialMinFree);
  }
  for (
    let targetExtra = 1;
    targetExtra <= Math.min(runner.maxExtra, runner.effectiveMaxCables) && !runner.exhausted;
    targetExtra += 1
  ) {
    if (
      runSubsetDfs(runner, runner.initialState, targetExtra) &&
      (params.witnessesByKey.has('~unconditional-infinite') || runner.foundOptimalFreeInfinite)
    ) {
      return buildSubsetOutcome(Number.POSITIVE_INFINITY, false, params.witnessesByKey, runner.minFreeInfiniteCables);
    }
  }
  return buildSubsetOutcome(
    runner.best,
    runner.exhausted || runner.anyUnproven,
    params.witnessesByKey,
    runner.minFreeInfiniteCables,
  );
};

const witnessDominatesSupersets = (w: PowerGridWitness, extraTargetInBase: boolean): boolean =>
  w.isZeroPowerResourceInfinite &&
  w.requiredCraftedEntities.length <= (extraTargetInBase ? 1 : 0) &&
  w.requiredServiceNodes.length === 0;

const summarizeBaseWitnesses = (params: {
  readonly registry: Registry;
  readonly witnesses: readonly PowerGridWitness[];
  readonly extraTargetInBase: boolean;
  readonly witnessesByKey: Map<string, PowerGridWitness>;
}): {
  readonly baseFreeInfCables: number;
  readonly baseDominatesSupersets: boolean;
  readonly baseHasUnconditionalInfinite: boolean;
} => {
  const { registry, witnesses, extraTargetInBase, witnessesByKey } = params;
  let baseFreeInfCables = Number.POSITIVE_INFINITY;
  let baseDominatesSupersets = false;
  let baseHasUnconditionalInfinite = false;
  for (const w of witnesses) {
    recordWitnessInto(registry, witnessesByKey, w);
    if (w.isUnconditionalInfinite) {
      baseHasUnconditionalInfinite = true;
    }
    if (isFreeInfiniteWitness(registry, w, extraTargetInBase)) {
      baseFreeInfCables = 0;
    }
    if (witnessDominatesSupersets(w, extraTargetInBase)) {
      baseDominatesSupersets = true;
    }
  }
  return { baseFreeInfCables, baseDominatesSupersets, baseHasUnconditionalInfinite };
};

const prepareTargetStreamingParams = (params: {
  readonly registry: Registry;
  readonly baseComponent: BuiltComponent;
  readonly basePool?: BaseComponentPool | undefined;
  readonly target: ResolvedNode;
  readonly extraTargetInBase: boolean;
  readonly allHelpers: readonly BuiltComponent[];
  readonly allPlacedComponents: readonly BuiltComponent[];
  readonly powerChoiceGroups: ReadonlySet<string>;
  readonly directPlacedBlocks: ReadonlySet<string> | undefined;
  readonly conditionalBlockers: readonly ConditionalBlockerNode[] | undefined;
  readonly orderMaps: PriorityOrderMaps;
  readonly craftedProviders: readonly ResolvedNode[];
  readonly segments: readonly PowerPhaseSegment[];
  readonly resourceSolver: ExclusiveResourceSolver;
  readonly allGroups: ReadonlyMap<string, PlacementChoiceGroup> | undefined;
  readonly directCableCount: number | undefined;
  readonly directPlacedCableCount: number | undefined;
  readonly hasCraftableCables: boolean;
  readonly craftableVesselLiquids: ReadonlySet<string> | undefined;
  readonly resolveConstructedBundle: ((req: ConstructedBundleRequest) => ConstructedBundleResolution) | undefined;
  readonly maxCablesCap?: number | undefined;
  readonly witnessesByKey: Map<string, PowerGridWitness>;
  readonly baseRes: ConcreteSubsetResult;
}): StreamingSearchParams | undefined => {
  const {
    registry,
    baseComponent,
    basePool,
    target,
    extraTargetInBase,
    allHelpers,
    allPlacedComponents,
    powerChoiceGroups,
    directPlacedBlocks,
    conditionalBlockers,
    orderMaps,
    craftedProviders,
    segments,
    resourceSolver,
    allGroups,
    directCableCount,
    directPlacedCableCount,
    hasCraftableCables,
    craftableVesselLiquids,
    resolveConstructedBundle,
    maxCablesCap,
    witnessesByKey,
    baseRes,
  } = params;
  const {
    active: rawActive,
    riskyRelaySet,
    relaySockets,
  } = splitActiveAndRelays({
    registry,
    helpers: allHelpers,
    baseComponent,
    target,
    craftedProviderCount: craftedProviders.length,
    allGroups,
  });
  if (
    !(subsetHasSupply([baseComponent], craftedProviders.length) || subsetHasSupply(rawActive, craftedProviders.length))
  ) {
    return undefined;
  }
  const maxCables = Math.min(
    resourceSolver.maxCablesForChoices(baseComponent.exclusiveChoices),
    maxCablesCap ?? Number.POSITIVE_INFINITY,
  );
  const initialConstrained = collectConstrainedChoiceGroups(
    [baseComponent, ...rawActive],
    resourceSolver.resourceGroupIds,
  );
  const { active, constrainedGroups } = collapseSymmetricChoiceVariants({
    baseComponent,
    active: rawActive,
    allPlacedComponents,
    orderMaps,
    constrainedGroups: initialConstrained,
    resourceSolver,
    allGroups,
    powerChoiceGroups,
    directPlacedBlocks,
    conditionalBlockers,
  });
  const groups = groupEquivalentHelpers({
    registry,
    helpers: active,
    orderMaps,
    constrainedGroups,
    riskyRelaySet,
  });
  return {
    registry,
    baseComponent,
    basePool,
    groups,
    riskyRelaySet,
    constrainedGroups,
    relaySockets,
    maxCables,
    directCableCount,
    directPlacedCableCount,
    hasCraftableCables,
    craftableVesselLiquids,
    resolveConstructedBundle,
    target,
    extraTargetInBase,
    craftedProviders,
    segments,
    resourceSolver,
    allGroups,
    initialBest: baseRes.cover,
    initialUnproven: baseRes.unproven,
    witnessesByKey,
  };
};

const evaluateTargetInSubsets = (params: {
  readonly registry: Registry;
  readonly baseComponent: BuiltComponent;
  readonly basePool?: BaseComponentPool | undefined;
  readonly target: ResolvedNode;
  readonly extraTargetInBase: boolean;
  readonly allHelpers: readonly BuiltComponent[];
  readonly allPlacedComponents: readonly BuiltComponent[];
  readonly powerChoiceGroups: ReadonlySet<string>;
  readonly directPlacedBlocks: ReadonlySet<string> | undefined;
  readonly conditionalBlockers: readonly ConditionalBlockerNode[] | undefined;
  readonly orderMaps: PriorityOrderMaps;
  readonly craftedProviders: readonly ResolvedNode[];
  readonly segments: readonly PowerPhaseSegment[];
  readonly resourceSolver: ExclusiveResourceSolver;
  readonly allGroups: ReadonlyMap<string, PlacementChoiceGroup> | undefined;
  readonly directCableCount: number | undefined;
  readonly directPlacedCableCount: number | undefined;
  readonly hasCraftableCables: boolean;
  readonly craftableVesselLiquids: ReadonlySet<string> | undefined;
  readonly resolveConstructedBundle: ((req: ConstructedBundleRequest) => ConstructedBundleResolution) | undefined;
  readonly maxCablesCap?: number | undefined;
  readonly sharedWitnessesByKey?: Map<string, PowerGridWitness> | undefined;
  readonly precomputedBaseRes?: ConcreteSubsetResult | undefined;
}): TargetEvalOutcome => {
  const {
    registry,
    baseComponent,
    basePool,
    target,
    extraTargetInBase,
    craftedProviders,
    segments,
    resourceSolver,
    directCableCount,
    directPlacedCableCount,
    hasCraftableCables,
    craftableVesselLiquids,
    resolveConstructedBundle,
    sharedWitnessesByKey,
    precomputedBaseRes,
  } = params;
  const witnessesByKey = sharedWitnessesByKey ?? new Map<string, PowerGridWitness>();
  const baseRes =
    precomputedBaseRes ??
    evaluateConcreteSubset({
      registry,
      subset: [baseComponent],
      chosenChoices: baseComponent.exclusiveChoices,
      cablesNeeded: 0,
      directCableCount,
      directPlacedCableCount,
      hasCraftableCables,
      craftableVesselLiquids,
      resolveConstructedBundle,
      helperPools: buildHelperPoolsForSubset(basePool, [baseComponent], []),
      target,
      extraTargetInBase,
      craftedProviders,
      segments,
      resourceSolver,
      witnessesByKey,
    });
  const { baseFreeInfCables, baseDominatesSupersets, baseHasUnconditionalInfinite } = summarizeBaseWitnesses({
    registry,
    witnesses: baseRes.witnesses,
    extraTargetInBase,
    witnessesByKey,
  });
  if (baseDominatesSupersets) {
    return {
      cover: Number.POSITIVE_INFINITY,
      unproven: false,
      witnesses: [...witnessesByKey.values()],
      hasUnconditionalInfinite: baseHasUnconditionalInfinite,
      minFreeInfiniteCables: baseFreeInfCables,
    };
  }
  const streaming = prepareTargetStreamingParams({ ...params, witnessesByKey, baseRes });
  if (!streaming) {
    return {
      cover: baseRes.cover,
      unproven: baseRes.unproven && !witnessesByKey.has('~unconditional-infinite'),
      witnesses: [...witnessesByKey.values()],
      hasUnconditionalInfinite: false,
      minFreeInfiniteCables: baseFreeInfCables,
    };
  }
  return searchCabledHelperSubsets(streaming);
};

interface GlobalDemandProfile {
  readonly totalDemandWatts: number;
  readonly maxCompetingSum: number;
  readonly hasBattery: boolean;
  readonly hasProducer: boolean;
  readonly hasWeakProducer: boolean;
  readonly finiteGeneratorMaxWh: number;
  readonly minRoundTripEff: number;
}

interface PowerEvalContext {
  readonly input: PowerEvaluationInput;
  readonly segments: readonly PowerPhaseSegment[];
  readonly placedComponents: readonly BuiltComponent[];
  readonly usefulPlacedHelpers: readonly BuiltComponent[];
  readonly craftedProviders: readonly ResolvedNode[];
  readonly craftedSocketHelpers: readonly BuiltComponent[];
  readonly craftedSocketCopyCapByFurniture: ReadonlyMap<string, number>;
  readonly globalDemand: GlobalDemandProfile;
  readonly powerChoiceGroups: ReadonlySet<string>;
  readonly resourceSolver: ExclusiveResourceSolver;
  readonly globalPriority: GlobalPriorityInfo;
}

const competingWattsOnBase = (
  baseComponent: BuiltComponent | undefined,
  targetId: string,
  fallback: number,
): number => {
  if (baseComponent === undefined) {
    return fallback;
  }
  let sum = 0;
  for (const n of baseComponent.nodes) {
    if (isCompetingConsumer(n, targetId) && n.device.kind === 'consumer') {
      sum += n.device.demandWatts;
    }
  }
  return sum;
};

const targetHasWeakProducerNode = (
  ctx: PowerEvalContext,
  baseComponent: BuiltComponent | undefined,
  targetDemand: number,
): boolean => {
  const demand = Math.max(1, targetDemand);
  if (baseComponent?.nodes.some((n) => isWeakProducerNode(n, demand, ctx.segments))) {
    return true;
  }
  if (ctx.usefulPlacedHelpers.some((h) => h.nodes.some((n) => isWeakProducerNode(n, demand, ctx.segments)))) {
    return true;
  }
  return ctx.craftedProviders.some((cp) => isWeakProducerNode(cp, demand, ctx.segments));
};

const witnessDominatesBeyondSocketCap = (params: {
  readonly w: PowerGridWitness;
  readonly target: ResolvedNode;
  readonly baseComponent: BuiltComponent | undefined;
  readonly providerFurniture: string;
  readonly emitted: number;
  readonly baseNodeIds: ReadonlySet<string>;
  readonly baseChoiceKeys: ReadonlySet<string>;
  readonly baseServiceNodeIds: ReadonlySet<string>;
}): boolean => {
  const { w, target, baseComponent, providerFurniture, emitted, baseNodeIds, baseChoiceKeys, baseServiceNodeIds } =
    params;
  if (
    !w.isZeroPowerResourceInfinite ||
    w.cablesNeeded > emitted + 1 ||
    !w.requiredServiceNodes.every((sn) => baseServiceNodeIds.has(sn.nodeId)) ||
    !w.exclusiveChoices.every((t) => baseChoiceKeys.has(`${t.group}:${t.variant}:${t.minCount ?? 1}`))
  ) {
    return false;
  }
  const allowCraftedTarget = baseComponent === undefined && target.fromCrafted;
  let providerCopies = 0;
  let targetCopies = 0;
  for (const ent of w.requiredCraftedEntities) {
    if (ent === providerFurniture) {
      providerCopies += 1;
    } else if (allowCraftedTarget && ent === target.furniture && targetCopies === 0) {
      targetCopies += 1;
    } else {
      return false;
    }
  }
  if (providerCopies > emitted) {
    return false;
  }
  return w.nodes.every(
    (n) => baseNodeIds.has(n.id) || (n.furniture === providerFurniture && n.id.startsWith('~crafted-sock:')),
  );
};

const probeSocketCopiesBeyondCapFeasible = (params: {
  readonly ctx: PowerEvalContext;
  readonly target: ResolvedNode;
  readonly baseComponent: BuiltComponent | undefined;
  readonly providerFurniture: string;
  readonly emitted: number;
}): boolean => {
  const { ctx, target, baseComponent, providerFurniture, emitted } = params;
  if (!ctx.input.resolveConstructedBundle) {
    return true;
  }
  const requiredCraftedEntities: string[] = [];
  if (baseComponent === undefined && target.fromCrafted) {
    requiredCraftedEntities.push(target.furniture);
  }
  for (let k = 0; k < emitted + 1; k += 1) {
    requiredCraftedEntities.push(providerFurniture);
  }
  const probe = ctx.input.resolveConstructedBundle({
    requiredCraftedEntities,
    cablesNeeded: emitted + 1,
    chosenChoices: baseComponent?.exclusiveChoices ?? [],
    neededLiquids: new Set(),
  });
  return probe.feasible || probe.unproven;
};

const targetFiniteGeneratorMaxWh = (ctx: PowerEvalContext, baseComponent: BuiltComponent | undefined): number => {
  const groups: (readonly ResolvedNode[])[] = [ctx.craftedProviders];
  if (baseComponent) {
    groups.push(baseComponent.nodes);
  }
  for (const h of ctx.usefulPlacedHelpers) {
    groups.push(h.nodes);
  }
  return computeFiniteGeneratorMaxWh(groups, ctx.input.liquidVolumeMicrolitres);
};

const isCraftedSocketProviderCapped = (params: {
  readonly ctx: PowerEvalContext;
  readonly target: ResolvedNode;
  readonly baseComponent: BuiltComponent | undefined;
  readonly provider: ResolvedNode;
  readonly targetDemand: number;
  readonly maxCables: number;
  readonly hasWeakProducer: boolean;
  readonly finiteGeneratorMaxWh: number;
  readonly witnesses: readonly PowerGridWitness[];
  readonly baseNodeIds: ReadonlySet<string>;
  readonly baseChoiceKeys: ReadonlySet<string>;
  readonly baseServiceNodeIds: ReadonlySet<string>;
}): boolean => {
  const {
    ctx,
    target,
    baseComponent,
    provider,
    targetDemand,
    maxCables,
    hasWeakProducer,
    finiteGeneratorMaxWh,
    witnesses,
    baseNodeIds,
    baseChoiceKeys,
    baseServiceNodeIds,
  } = params;
  const emitted = ctx.craftedSocketCopyCapByFurniture.get(provider.furniture) ?? 0;
  if (provider.socketCount <= 0 || maxCables <= emitted) {
    return false;
  }
  const bound = maxUsefulCopiesForProvider({
    provider,
    totalDemandWatts: targetDemand,
    segments: ctx.segments,
    hasBattery: ctx.globalDemand.hasBattery,
    hasProducer: ctx.globalDemand.hasProducer,
    hasWeakProducer,
    finiteGeneratorMaxWh,
    minRoundTripEff: ctx.globalDemand.minRoundTripEff,
  });
  if (!(bound.capped || bound.copies > emitted)) {
    return false;
  }
  const dominated = witnesses.some((w) =>
    witnessDominatesBeyondSocketCap({
      w,
      target,
      baseComponent,
      providerFurniture: provider.furniture,
      emitted,
      baseNodeIds,
      baseChoiceKeys,
      baseServiceNodeIds,
    }),
  );
  if (dominated) {
    return false;
  }
  return probeSocketCopiesBeyondCapFeasible({
    ctx,
    target,
    baseComponent,
    providerFurniture: provider.furniture,
    emitted,
  });
};

const isSocketHelperCappedForTarget = (
  ctx: PowerEvalContext,
  target: ResolvedNode,
  baseComponent: BuiltComponent | undefined,
  witnesses: readonly PowerGridWitness[],
): boolean => {
  if (ctx.craftedSocketCopyCapByFurniture.size === 0 || ctx.input.cableCount <= 0) {
    return false;
  }
  const hasSocketAccess =
    baseComponent === undefined
      ? target.socketCount > 0 || ctx.placedComponents.some((c) => c.wired && c.socketCount > 0)
      : baseComponent.socketCount > 0;
  if (!hasSocketAccess) {
    return false;
  }
  const targetDemand =
    (target.device.kind === 'consumer' ? target.device.demandWatts : 0) +
    competingWattsOnBase(baseComponent, target.id, ctx.globalDemand.maxCompetingSum);
  const maxCables = baseComponent
    ? ctx.resourceSolver.maxCablesForChoices(baseComponent.exclusiveChoices)
    : ctx.input.cableCount;
  const hasWeakProducer = targetHasWeakProducerNode(ctx, baseComponent, targetDemand);
  const finiteGeneratorMaxWh = targetFiniteGeneratorMaxWh(ctx, baseComponent);
  const baseNodeIds = new Set(baseComponent ? baseComponent.nodes.map((n) => n.id) : [target.id]);
  const baseChoiceKeys = new Set(
    (baseComponent?.exclusiveChoices ?? []).map((t) => `${t.group}:${t.variant}:${t.minCount ?? 1}`),
  );
  const baseServiceNodeIds = new Set(
    (baseComponent ? baseComponent.nodes : [target]).filter((n) => n.serviceSpec !== undefined).map((n) => n.id),
  );
  return ctx.craftedProviders.some((provider) =>
    isCraftedSocketProviderCapped({
      ctx,
      target,
      baseComponent,
      provider,
      targetDemand,
      maxCables,
      hasWeakProducer,
      finiteGeneratorMaxWh,
      witnesses,
      baseNodeIds,
      baseChoiceKeys,
      baseServiceNodeIds,
    }),
  );
};

const withSocketCapUnproven = (
  ctx: PowerEvalContext,
  target: ResolvedNode,
  baseComponent: BuiltComponent | undefined,
  outcome: TargetEvalOutcome,
): TargetEvalOutcome =>
  !(outcome.unproven || outcome.hasUnconditionalInfinite) &&
  isSocketHelperCappedForTarget(ctx, target, baseComponent, outcome.witnesses)
    ? { ...outcome, unproven: true }
    : outcome;

const componentHasFinitePowerResource = (comp: BuiltComponent): boolean =>
  comp.nodes.some(
    (n) =>
      (n.device.kind === 'generator' && n.fuelLitres !== Number.POSITIVE_INFINITY) ||
      (n.device.kind === 'battery' && n.device.capacityWh > 0),
  );

const isPoolableFiniteComponent = (comp: BuiltComponent): boolean =>
  componentHasFinitePowerResource(comp) && !comp.nodes.some((n) => n.fromCrafted || n.serviceSpec !== undefined);

const componentHasServiceFreeProvider = (comp: BuiltComponent): boolean =>
  comp.nodes.some(
    (n) =>
      n.serviceSpec === undefined &&
      (n.canProduce || (n.device.kind === 'battery' && n.storedShare > 0 && n.device.capacityWh > 0)),
  );

const EMPTY_CONSTRAINED_GROUPS: ReadonlySet<string> = new Set();

const shouldSkipDuplicateNonFiniteWired = (params: {
  readonly component: BuiltComponent;
  readonly orderMaps: PriorityOrderMaps;
  readonly constrainedGroups: ReadonlySet<string>;
  readonly seenServiceNonFinite: Set<string>;
  readonly keptNonFiniteChoicesByNodeSig: Map<string, (readonly ExclusiveTag[])[]>;
}): boolean => {
  const { component, orderMaps, constrainedGroups, seenServiceNonFinite, keptNonFiniteChoicesByNodeSig } = params;
  if (component.nodes.some((n) => n.serviceSpec !== undefined)) {
    const sig = `${componentSignature(component, orderMaps, constrainedGroups)}||${choicesSignature(component.exclusiveChoices)}`;
    if (seenServiceNonFinite.has(sig)) {
      return true;
    }
    seenServiceNonFinite.add(sig);
    return false;
  }
  const nodeSig = componentSignature(component, orderMaps, EMPTY_CONSTRAINED_GROUPS);
  let keptChoices = keptNonFiniteChoicesByNodeSig.get(nodeSig);
  if (keptChoices?.some((prev) => choicesSubsumedBy(prev, component.exclusiveChoices))) {
    return true;
  }
  if (!keptChoices) {
    keptChoices = [];
    keptNonFiniteChoicesByNodeSig.set(nodeSig, keptChoices);
  }
  keptChoices.push(component.exclusiveChoices);
  return false;
};

const groupWiredBaseComponents = (
  wiredComponents: readonly BuiltComponent[],
  orderMaps: PriorityOrderMaps,
  constrainedGroups: ReadonlySet<string>,
): { readonly component: BuiltComponent; readonly basePool: BaseComponentPool | undefined }[] => {
  const keptNonFiniteChoicesByNodeSig = new Map<string, (readonly ExclusiveTag[])[]>();
  const seenServiceNonFinite = new Set<string>();
  const finiteBuckets = new Map<string, BuiltComponent[]>();
  const orderedKeys: (
    | { readonly kind: 'single'; readonly comp: BuiltComponent }
    | { readonly kind: 'finite'; readonly key: string }
  )[] = [];
  // Process weaker-choice components first so non-finite service-free wired bases with strictly stronger
  // exclusiveChoices are subsumed by an otherwise identical weaker-choice base.
  const sortedByChoices = [...wiredComponents].sort((a, b) => a.exclusiveChoices.length - b.exclusiveChoices.length);
  for (const component of sortedByChoices) {
    if (isPoolableFiniteComponent(component)) {
      const key = `${componentSignature(component, orderMaps, constrainedGroups)}||${choicesSignature(component.exclusiveChoices)}`;
      let bucket = finiteBuckets.get(key);
      if (!bucket) {
        bucket = [];
        finiteBuckets.set(key, bucket);
        orderedKeys.push({ kind: 'finite', key });
      }
      bucket.push(component);
      continue;
    }
    if (
      !componentHasFinitePowerResource(component) &&
      shouldSkipDuplicateNonFiniteWired({
        component,
        orderMaps,
        constrainedGroups,
        seenServiceNonFinite,
        keptNonFiniteChoicesByNodeSig,
      })
    ) {
      continue;
    }
    orderedKeys.push({ kind: 'single', comp: component });
  }
  return orderedKeys.map((entry) => {
    if (entry.kind === 'single') {
      return { component: entry.comp, basePool: undefined };
    }
    const bucket = finiteBuckets.get(entry.key)!;
    return { component: bucket[0]!, basePool: makeBaseComponentPool(bucket) };
  });
};

const buildCraftedSoloRunner = (params: {
  readonly ctx: PowerEvalContext;
  readonly furnitureId: string;
  readonly target: ResolvedNode;
  readonly orderMaps: PriorityOrderMaps;
  readonly minFreeInfiniteCables: number;
  readonly witnessesByKey: Map<string, PowerGridWitness>;
}): SubsetSearchRunner | undefined => {
  const { ctx, furnitureId, target, orderMaps, minFreeInfiniteCables, witnessesByKey } = params;
  if (target.socketCount <= 0 || Math.min(ctx.resourceSolver.maxCablesForChoices([]), minFreeInfiniteCables - 1) <= 0) {
    return undefined;
  }
  const solo = makeComponent(`~crafted-solo:${furnitureId}`, false, [], []);
  solo.socketCount = target.socketCount;
  const streaming = prepareTargetStreamingParams({
    registry: ctx.input.registry,
    baseComponent: solo,
    target,
    extraTargetInBase: true,
    allHelpers: [...ctx.usefulPlacedHelpers, ...ctx.craftedSocketHelpers],
    allPlacedComponents: ctx.placedComponents,
    powerChoiceGroups: ctx.powerChoiceGroups,
    directPlacedBlocks: ctx.input.directPlacedBlocks,
    conditionalBlockers: ctx.input.powerWorld.conditionalBlockers,
    orderMaps,
    craftedProviders: ctx.craftedProviders,
    segments: ctx.segments,
    resourceSolver: ctx.resourceSolver,
    allGroups: ctx.input.placementChoiceGroups ?? ctx.input.powerWorld.exclusiveResourceGroups,
    directCableCount: ctx.input.directCableCount,
    directPlacedCableCount: ctx.input.directPlacedCableCount,
    hasCraftableCables: ctx.input.hasCraftableCables === true,
    craftableVesselLiquids: ctx.input.craftableVesselLiquids,
    resolveConstructedBundle: ctx.input.resolveConstructedBundle,
    maxCablesCap: minFreeInfiniteCables - 1,
    witnessesByKey,
    baseRes: { cover: 0, unproven: false, witnesses: [] },
  });
  return streaming ? createSubsetSearchRunner(streaming) : undefined;
};

const makeCraftedInfiniteOutcome = (
  witnessesByKey: ReadonlyMap<string, PowerGridWitness>,
  minFreeInfiniteCables: number,
): TargetEvalOutcome => ({
  cover: Number.POSITIVE_INFINITY,
  unproven: false,
  witnesses: [...witnessesByKey.values()],
  hasUnconditionalInfinite: witnessesByKey.has('~unconditional-infinite'),
  minFreeInfiniteCables,
});

interface PreparedWiredBase {
  readonly component: BuiltComponent;
  readonly augmented: BuiltComponent;
  readonly basePool: BaseComponentPool | undefined;
  readonly baseRes: ConcreteSubsetResult;
}

const evaluateWiredBasesAtZeroCables = (params: {
  readonly ctx: PowerEvalContext;
  readonly target: ResolvedNode;
  readonly orderMaps: PriorityOrderMaps;
  readonly constrainedGroups: ReadonlySet<string>;
  readonly initialBest: number;
  readonly witnessesByKey: Map<string, PowerGridWitness>;
}):
  | { readonly infinite: TargetEvalOutcome }
  | {
      readonly infinite: undefined;
      readonly preparedWired: PreparedWiredBase[];
      readonly dominatedWired: readonly BuiltComponent[];
      readonly hasUnconditionalEmptyWired: boolean;
      readonly best: number;
      readonly unproven: boolean;
      readonly minFreeInfiniteCables: number;
    } => {
  const { ctx, target, orderMaps, constrainedGroups, initialBest, witnessesByKey } = params;
  const wiredComponents = ctx.placedComponents
    .filter((component) => component.wired)
    .sort(
      (a, b) =>
        Number(componentHasInexhaustibleProvider(b) && b.exclusiveChoices.length === 0) -
          Number(componentHasInexhaustibleProvider(a) && a.exclusiveChoices.length === 0) ||
        Number(b.hasPowerProvider && b.exclusiveChoices.length === 0) -
          Number(a.hasPowerProvider && a.exclusiveChoices.length === 0) ||
        b.peakProviderWatts - a.peakProviderWatts ||
        a.exclusiveChoices.length - b.exclusiveChoices.length,
    );
  const groupedWired = groupWiredBaseComponents(wiredComponents, orderMaps, constrainedGroups);
  let best = initialBest;
  let unproven = false;
  let minFreeInfiniteCables = Number.POSITIVE_INFINITY;
  const preparedWired: PreparedWiredBase[] = [];
  const dominatedWired: BuiltComponent[] = [];
  let hasUnconditionalEmptyWired = false;
  for (const { component, basePool } of groupedWired) {
    if (component.nodes.length === 0 && component.exclusiveChoices.length === 0) {
      hasUnconditionalEmptyWired = true;
    }
    const augmented: BuiltComponent = { ...component, socketCount: component.socketCount + target.socketCount };
    const baseRes = evaluateConcreteSubset({
      registry: ctx.input.registry,
      subset: [augmented],
      chosenChoices: augmented.exclusiveChoices,
      cablesNeeded: 0,
      directCableCount: ctx.input.directCableCount,
      directPlacedCableCount: ctx.input.directPlacedCableCount,
      hasCraftableCables: ctx.input.hasCraftableCables === true,
      craftableVesselLiquids: ctx.input.craftableVesselLiquids,
      resolveConstructedBundle: ctx.input.resolveConstructedBundle,
      helperPools: buildHelperPoolsForSubset(basePool, [augmented], []),
      target,
      extraTargetInBase: true,
      craftedProviders: ctx.craftedProviders,
      segments: ctx.segments,
      resourceSolver: ctx.resourceSolver,
      witnessesByKey,
    });
    const summary = summarizeBaseWitnesses({
      registry: ctx.input.registry,
      witnesses: baseRes.witnesses,
      extraTargetInBase: true,
      witnessesByKey,
    });
    best = Math.max(best, baseRes.cover);
    unproven = unproven || baseRes.unproven;
    minFreeInfiniteCables = Math.min(minFreeInfiniteCables, summary.baseFreeInfCables);
    if (summary.baseHasUnconditionalInfinite || minFreeInfiniteCables === 0) {
      return { infinite: makeCraftedInfiniteOutcome(witnessesByKey, minFreeInfiniteCables) };
    }
    if (summary.baseDominatesSupersets) {
      dominatedWired.push(component);
      if (basePool) {
        dominatedWired.push(...basePool.components);
      }
    } else {
      preparedWired.push({ component, augmented, basePool, baseRes });
    }
  }
  return {
    infinite: undefined,
    preparedWired,
    dominatedWired,
    hasUnconditionalEmptyWired,
    best,
    unproven,
    minFreeInfiniteCables,
  };
};

const collectAllProviderCompetingConsumers = (
  helpers: readonly BuiltComponent[],
  craftedProviderCount: number,
  targetId: string,
): ResolvedNode[] => {
  const out: ResolvedNode[] = [];
  for (const h of helpers) {
    if (!(h.hasPowerProvider || (h.wired && craftedProviderCount > 0))) {
      continue;
    }
    for (const node of h.nodes) {
      if (isCompetingConsumer(node, targetId)) {
        out.push(node);
      }
    }
  }
  return out;
};

const selectPlacedHelpersForCraftedBase = (params: {
  readonly ctx: PowerEvalContext;
  readonly component: BuiltComponent;
  readonly basePool: BaseComponentPool | undefined;
  readonly target: ResolvedNode;
  readonly usefulPlacedSet: ReadonlySet<BuiltComponent>;
  readonly dominatedWiredSet: ReadonlySet<BuiltComponent>;
  readonly coveredWiredHelpers: Set<BuiltComponent>;
  readonly allProviderCompeting: readonly ResolvedNode[];
  readonly anyHelperNeedsRelay: boolean;
}): BuiltComponent[] => {
  const {
    ctx,
    component,
    basePool,
    target,
    usefulPlacedSet,
    dominatedWiredSet,
    coveredWiredHelpers,
    allProviderCompeting,
    anyHelperNeedsRelay,
  } = params;
  if (component.hasPowerProvider || ctx.craftedProviders.length > 0) {
    // Exact wired-base symmetry breaking: any subset containing both this wired base and an earlier
    // covered wired provider base was already explored with the target placed on the earlier wired base.
    const placedHelpers = ctx.usefulPlacedHelpers.filter(
      (other) => other !== component && !coveredWiredHelpers.has(other),
    );
    if (usefulPlacedSet.has(component)) {
      coveredWiredHelpers.add(component);
      for (const member of basePool?.components ?? []) {
        coveredWiredHelpers.add(member);
      }
    }
    return placedHelpers;
  }
  // A non-provider wired base with no craftable wired providers can beat placing the crafted target directly
  // on a wired helper (saving 1 cable) only if it can displace a competing consumer or supply relay sockets.
  const needsWiredHelpers =
    helperCanDisplaceBlocker(component, allProviderCompeting, target.id) ||
    (component.socketCount >= 3 && anyHelperNeedsRelay);
  return needsWiredHelpers
    ? ctx.usefulPlacedHelpers.filter((other) => other !== component && !dominatedWiredSet.has(other))
    : ctx.usefulPlacedHelpers.filter((other) => !other.wired);
};

const buildCraftedTargetRunners = (params: {
  readonly ctx: PowerEvalContext;
  readonly furnitureId: string;
  readonly target: ResolvedNode;
  readonly orderMaps: PriorityOrderMaps;
  readonly preparedWired: readonly PreparedWiredBase[];
  readonly dominatedWired: readonly BuiltComponent[];
  readonly hasUnconditionalEmptyWired: boolean;
  readonly minFreeInfiniteCables: number;
  readonly witnessesByKey: Map<string, PowerGridWitness>;
}): SubsetSearchRunner[] => {
  const {
    ctx,
    furnitureId,
    target,
    orderMaps,
    preparedWired,
    dominatedWired,
    hasUnconditionalEmptyWired,
    minFreeInfiniteCables,
    witnessesByKey,
  } = params;
  // Order wired power-provider bases first (non-pure battery/solar providers before pure generators so later
  // wired-provider runners exclude them and retain pure-generator suffix pruning), then consumer/empty wired bases.
  const sorted = [...preparedWired].sort(
    (a, b) =>
      Number(b.component.hasPowerProvider) - Number(a.component.hasPowerProvider) ||
      Number(b.component.hasPowerProvider && !isPureGenHelperComponent(b.component)) -
        Number(a.component.hasPowerProvider && !isPureGenHelperComponent(a.component)) ||
      Number(componentHasServiceFreeProvider(b.component) && b.component.exclusiveChoices.length === 0) -
        Number(componentHasServiceFreeProvider(a.component) && a.component.exclusiveChoices.length === 0) ||
      Number(componentHasServiceFreeProvider(b.component)) - Number(componentHasServiceFreeProvider(a.component)),
  );
  const usefulPlacedSet = new Set(ctx.usefulPlacedHelpers);
  const dominatedWiredSet = new Set(dominatedWired);
  const coveredWiredHelpers = new Set<BuiltComponent>(dominatedWired);
  const allUsefulHelpers = [...ctx.usefulPlacedHelpers, ...ctx.craftedSocketHelpers];
  const allProviderHelpers = allUsefulHelpers.filter(
    (h) => h.hasPowerProvider || (h.wired && ctx.craftedProviders.length > 0),
  );
  const allProviderCompeting = collectAllProviderCompetingConsumers(
    allUsefulHelpers,
    ctx.craftedProviders.length,
    target.id,
  );
  const anyHelperNeedsRelay = providersNeedRelays(allProviderHelpers, target.socketCount);
  const runners: SubsetSearchRunner[] = [];
  for (const { component, augmented, basePool, baseRes } of sorted) {
    const placedHelpers = selectPlacedHelpersForCraftedBase({
      ctx,
      component,
      basePool,
      target,
      usefulPlacedSet,
      dominatedWiredSet,
      coveredWiredHelpers,
      allProviderCompeting,
      anyHelperNeedsRelay,
    });
    const streaming = prepareTargetStreamingParams({
      registry: ctx.input.registry,
      baseComponent: augmented,
      basePool,
      target,
      extraTargetInBase: true,
      allHelpers: [...placedHelpers, ...ctx.craftedSocketHelpers],
      allPlacedComponents: ctx.placedComponents,
      powerChoiceGroups: ctx.powerChoiceGroups,
      directPlacedBlocks: ctx.input.directPlacedBlocks,
      conditionalBlockers: ctx.input.powerWorld.conditionalBlockers,
      orderMaps,
      craftedProviders: ctx.craftedProviders,
      segments: ctx.segments,
      resourceSolver: ctx.resourceSolver,
      allGroups: ctx.input.placementChoiceGroups ?? ctx.input.powerWorld.exclusiveResourceGroups,
      directCableCount: ctx.input.directCableCount,
      directPlacedCableCount: ctx.input.directPlacedCableCount,
      hasCraftableCables: ctx.input.hasCraftableCables === true,
      craftableVesselLiquids: ctx.input.craftableVesselLiquids,
      resolveConstructedBundle: ctx.input.resolveConstructedBundle,
      maxCablesCap: minFreeInfiniteCables - 1,
      witnessesByKey,
      baseRes,
    });
    const runner = streaming ? createSubsetSearchRunner(streaming) : undefined;
    if (runner) {
      runners.push(runner);
    }
  }
  if (!hasUnconditionalEmptyWired) {
    const soloRunner = buildCraftedSoloRunner({
      ctx,
      furnitureId,
      target,
      orderMaps,
      minFreeInfiniteCables,
      witnessesByKey,
    });
    if (soloRunner) {
      runners.push(soloRunner);
    }
  }
  return runners;
};

const runCraftedTargetCardinalitySearch = (params: {
  readonly runners: readonly SubsetSearchRunner[];
  readonly witnessesByKey: ReadonlyMap<string, PowerGridWitness>;
  readonly initialBest: number;
  readonly initialUnproven: boolean;
  readonly initialMinFreeInfiniteCables: number;
}): TargetEvalOutcome => {
  const { runners, witnessesByKey } = params;
  let best = params.initialBest;
  let minFreeInfiniteCables = params.initialMinFreeInfiniteCables;
  const globalMaxExtra = runners.reduce((acc, r) => Math.max(acc, r.maxExtra), 0);
  for (let targetExtra = 1; targetExtra <= Math.min(globalMaxExtra, minFreeInfiniteCables - 1); targetExtra += 1) {
    for (const runner of runners) {
      runner.effectiveMaxCables = Math.min(runner.effectiveMaxCables, minFreeInfiniteCables - 1);
      if (
        runner.exhausted ||
        runner.foundOptimalFreeInfinite ||
        targetExtra > runner.maxExtra ||
        targetExtra > runner.effectiveMaxCables
      ) {
        continue;
      }
      runSubsetDfs(runner, runner.initialState, targetExtra);
      best = Math.max(best, runner.best);
      minFreeInfiniteCables = Math.min(minFreeInfiniteCables, runner.minFreeInfiniteCables);
      if (witnessesByKey.has('~unconditional-infinite') || minFreeInfiniteCables === 0) {
        return makeCraftedInfiniteOutcome(witnessesByKey, minFreeInfiniteCables);
      }
    }
  }
  const unproven =
    params.initialUnproven || runners.some((r) => !r.foundOptimalFreeInfinite && (r.exhausted || r.anyUnproven));
  return {
    cover: best,
    unproven: unproven && !witnessesByKey.has('~unconditional-infinite'),
    witnesses: [...witnessesByKey.values()],
    hasUnconditionalInfinite: witnessesByKey.has('~unconditional-infinite'),
    minFreeInfiniteCables,
  };
};

const bestCraftedTargetCover = (
  ctx: PowerEvalContext,
  furnitureId: string,
  target: ResolvedNode,
  initialBest: number,
): TargetEvalOutcome => {
  const witnessesByKey = new Map<string, PowerGridWitness>();
  const orderMaps = buildPriorityOrderMaps([...ctx.placedComponents, ...ctx.craftedSocketHelpers], target);
  const constrainedGroups = collectConstrainedChoiceGroups(
    [...ctx.placedComponents, ...ctx.craftedSocketHelpers],
    ctx.resourceSolver.resourceGroupIds,
  );
  // Pass 1: evaluate all 0-cable wired components first so every single-generator base witness
  // is registered in `witnessesByKey` before Pass 2 explores cabled multi-generator combinations.
  const pass1 = evaluateWiredBasesAtZeroCables({
    ctx,
    target,
    orderMaps,
    constrainedGroups,
    initialBest,
    witnessesByKey,
  });
  if (pass1.infinite) {
    return pass1.infinite;
  }
  // Pass 2: step `targetExtra` globally across all wired bases and solo target so every `k`-cable
  // witness across every base is recorded in `witnessesByKey` before any base explores `k + 1` cables.
  const runners = buildCraftedTargetRunners({
    ctx,
    furnitureId,
    target,
    orderMaps,
    preparedWired: pass1.preparedWired,
    dominatedWired: pass1.dominatedWired,
    hasUnconditionalEmptyWired: pass1.hasUnconditionalEmptyWired,
    minFreeInfiniteCables: pass1.minFreeInfiniteCables,
    witnessesByKey,
  });
  return withSocketCapUnproven(
    ctx,
    target,
    undefined,
    runCraftedTargetCardinalitySearch({
      runners,
      witnessesByKey,
      initialBest: pass1.best,
      initialUnproven: pass1.unproven,
      initialMinFreeInfiniteCables: pass1.minFreeInfiniteCables,
    }),
  );
};

const choiceMinCountSum = (choices: readonly ExclusiveTag[]): number => {
  let sum = 0;
  for (const tag of choices) {
    sum += tag.minCount ?? 1;
  }
  return sum;
};

const placedTargetNoChoiceKey = (params: {
  readonly target: ResolvedNode;
  readonly component: BuiltComponent;
  readonly inUseful: boolean;
  readonly preserveDistinctId: boolean;
  readonly globalPriority: GlobalPriorityInfo;
}): string => {
  const { target, component, inUseful, preserveDistinctId, globalPriority } = params;
  const slot = globalPriority.targetSlot(target);
  const targetSig = `${target.furniture}|${target.priority}|slot${slot}|${target.storedShare}|${target.enabled ? 1 : 0}|${target.fuelLitres}|${target.canProduce ? 1 : 0}|${target.socketCount}`;
  const finiteCompId = preserveDistinctId ? component.id : '';
  return `${targetSig}||${inUseful ? 1 : 0}||${finiteCompId}||${componentSignature(component, globalPriority.globalOrderMaps, EMPTY_CONSTRAINED_GROUPS)}`;
};

const isTargetDominatedBySeen = (params: {
  readonly seenTargetChoicesByKey: Map<string, (readonly ExclusiveTag[])[]>;
  readonly key: string;
  readonly relevantChoices: readonly ExclusiveTag[];
}): boolean => {
  const { seenTargetChoicesByKey, key, relevantChoices } = params;
  const seenList = seenTargetChoicesByKey.get(key);
  if (seenList) {
    if (seenList.some((prev) => choicesSubsumedBy(prev, relevantChoices))) {
      return true;
    }
    seenList.push(relevantChoices);
    return false;
  }
  seenTargetChoicesByKey.set(key, [relevantChoices]);
  return false;
};

interface PlacedTargetPoolBucket {
  readonly components: BuiltComponent[];
  readonly targetIds: string[];
  readonly seenCompIds: Set<string>;
}

const buildPlacedTargetPools = (
  ctx: PowerEvalContext,
  targetComponents: readonly { readonly component: BuiltComponent; readonly targets: readonly ResolvedNode[] }[],
  usefulPlacedSet: ReadonlySet<BuiltComponent>,
): Map<string, BaseComponentPool | undefined> => {
  const buckets = new Map<string, PlacedTargetPoolBucket>();
  for (const { component, targets } of targetComponents) {
    if (!isPoolableFiniteComponent(component)) {
      continue;
    }
    const inUseful = usefulPlacedSet.has(component);
    const choicesKey = choicesSignature(component.exclusiveChoices);
    for (const target of targets) {
      const baseKey = placedTargetNoChoiceKey({
        target,
        component,
        inUseful,
        preserveDistinctId: false,
        globalPriority: ctx.globalPriority,
      });
      const poolKey = `${baseKey}||${choicesKey}`;
      let bucket = buckets.get(poolKey);
      if (!bucket) {
        bucket = { components: [], targetIds: [], seenCompIds: new Set() };
        buckets.set(poolKey, bucket);
      }
      if (!bucket.seenCompIds.has(component.id)) {
        bucket.seenCompIds.add(component.id);
        bucket.components.push(component);
        bucket.targetIds.push(target.id);
      }
    }
  }
  const pools = new Map<string, BaseComponentPool | undefined>();
  for (const [poolKey, bucket] of buckets) {
    pools.set(poolKey, makeBaseComponentPool(bucket.components, bucket.targetIds));
  }
  return pools;
};

const claimPlacedTargetEvaluation = (params: {
  readonly component: BuiltComponent;
  readonly dedupKey: string;
  readonly poolable: boolean;
  readonly choicesKey: string;
  readonly seenTargetChoicesByKey: Map<string, (readonly ExclusiveTag[])[]>;
  readonly finitePools: ReadonlyMap<string, BaseComponentPool | undefined>;
  readonly evaluatedFinitePools: Set<string>;
}): { readonly skip: true } | { readonly skip: false; readonly basePool: BaseComponentPool | undefined } => {
  const { component, dedupKey, poolable, choicesKey, seenTargetChoicesByKey, finitePools, evaluatedFinitePools } =
    params;
  if (poolable) {
    const poolKey = `${dedupKey}||${choicesKey}`;
    if (evaluatedFinitePools.has(poolKey)) {
      return { skip: true };
    }
    evaluatedFinitePools.add(poolKey);
    return { skip: false, basePool: finitePools.get(poolKey) };
  }
  if (isTargetDominatedBySeen({ seenTargetChoicesByKey, key: dedupKey, relevantChoices: component.exclusiveChoices })) {
    return { skip: true };
  }
  return { skip: false, basePool: undefined };
};

const evaluateComponentTargets = (params: {
  readonly ctx: PowerEvalContext;
  readonly component: BuiltComponent;
  readonly targets: readonly ResolvedNode[];
  readonly inUseful: boolean;
  readonly seenTargetChoicesByKey: Map<string, (readonly ExclusiveTag[])[]>;
  readonly finitePools: ReadonlyMap<string, BaseComponentPool | undefined>;
  readonly evaluatedFinitePools: Set<string>;
  readonly sharedWitnessMapsByFurniture: Map<string, Map<string, PowerGridWitness>>;
  readonly unconditionalInfiniteFurniture: ReadonlySet<string>;
  readonly minFreeInfiniteCablesByFurniture: Map<string, number>;
  readonly recordOutcome: (node: ResolvedNode, outcome: TargetEvalOutcome) => void;
}): void => {
  const {
    ctx,
    component,
    targets,
    inUseful,
    seenTargetChoicesByKey,
    finitePools,
    evaluatedFinitePools,
    sharedWitnessMapsByFurniture,
    unconditionalInfiniteFurniture,
    minFreeInfiniteCablesByFurniture,
    recordOutcome,
  } = params;
  const helpers = inUseful
    ? [...ctx.usefulPlacedHelpers.filter((other) => other !== component), ...ctx.craftedSocketHelpers]
    : [...ctx.usefulPlacedHelpers, ...ctx.craftedSocketHelpers];
  const poolable = isPoolableFiniteComponent(component);
  const preserveDistinctId = !poolable && componentHasFinitePowerResource(component);
  const choicesKey = poolable ? choicesSignature(component.exclusiveChoices) : '';
  for (const target of targets) {
    if (unconditionalInfiniteFurniture.has(target.furniture)) {
      continue;
    }
    const dedupKey = placedTargetNoChoiceKey({
      target,
      component,
      inUseful,
      preserveDistinctId,
      globalPriority: ctx.globalPriority,
    });
    const claim = claimPlacedTargetEvaluation({
      component,
      dedupKey,
      poolable,
      choicesKey,
      seenTargetChoicesByKey,
      finitePools,
      evaluatedFinitePools,
    });
    if (claim.skip) {
      continue;
    }
    const orderMaps = buildPriorityOrderMaps([component, ...helpers], target);
    const prevMinCables = minFreeInfiniteCablesByFurniture.get(target.furniture) ?? Number.POSITIVE_INFINITY;
    let sharedWitnessesByKey = sharedWitnessMapsByFurniture.get(target.furniture);
    if (!sharedWitnessesByKey) {
      sharedWitnessesByKey = new Map();
      sharedWitnessMapsByFurniture.set(target.furniture, sharedWitnessesByKey);
    }
    const outcome = withSocketCapUnproven(
      ctx,
      target,
      component,
      evaluateTargetInSubsets({
        registry: ctx.input.registry,
        baseComponent: component,
        basePool: claim.basePool,
        target,
        extraTargetInBase: false,
        allHelpers: helpers,
        allPlacedComponents: ctx.placedComponents,
        powerChoiceGroups: ctx.powerChoiceGroups,
        directPlacedBlocks: ctx.input.directPlacedBlocks,
        conditionalBlockers: ctx.input.powerWorld.conditionalBlockers,
        orderMaps,
        craftedProviders: ctx.craftedProviders,
        segments: ctx.segments,
        resourceSolver: ctx.resourceSolver,
        allGroups: ctx.input.placementChoiceGroups ?? ctx.input.powerWorld.exclusiveResourceGroups,
        directCableCount: ctx.input.directCableCount,
        directPlacedCableCount: ctx.input.directPlacedCableCount,
        hasCraftableCables: ctx.input.hasCraftableCables === true,
        craftableVesselLiquids: ctx.input.craftableVesselLiquids,
        resolveConstructedBundle: ctx.input.resolveConstructedBundle,
        maxCablesCap: prevMinCables - 1,
        sharedWitnessesByKey,
      }),
    );
    if (outcome.minFreeInfiniteCables < prevMinCables) {
      minFreeInfiniteCablesByFurniture.set(target.furniture, outcome.minFreeInfiniteCables);
    }
    recordOutcome(target, outcome);
  }
};

const evaluatePlacedTargets = (
  ctx: PowerEvalContext,
  unconditionalInfiniteFurniture: ReadonlySet<string>,
  minFreeInfiniteCablesByFurniture: Map<string, number>,
  recordOutcome: (node: ResolvedNode, outcome: TargetEvalOutcome) => void,
): void => {
  const usefulPlacedSet = new Set(ctx.usefulPlacedHelpers);
  const seenTargetChoicesByKey = new Map<string, (readonly ExclusiveTag[])[]>();
  const evaluatedFinitePools = new Set<string>();
  const sharedWitnessMapsByFurniture = new Map<string, Map<string, PowerGridWitness>>();
  const targetComponents = ctx.placedComponents
    .map((component) => ({
      component,
      targets: component.nodes.filter((node) => node.isMachine || node.isCharger),
    }))
    .filter(({ targets }) => targets.length > 0)
    .sort(
      (a, b) =>
        a.component.exclusiveChoices.length - b.component.exclusiveChoices.length ||
        choiceMinCountSum(a.component.exclusiveChoices) - choiceMinCountSum(b.component.exclusiveChoices) ||
        Number(componentHasInexhaustibleProvider(b.component)) - Number(componentHasInexhaustibleProvider(a.component)),
    );
  const finitePools = buildPlacedTargetPools(ctx, targetComponents, usefulPlacedSet);
  for (const { component, targets } of targetComponents) {
    evaluateComponentTargets({
      ctx,
      component,
      targets,
      inUseful: usefulPlacedSet.has(component),
      seenTargetChoicesByKey,
      finitePools,
      evaluatedFinitePools,
      sharedWitnessMapsByFurniture,
      unconditionalInfiniteFurniture,
      minFreeInfiniteCablesByFurniture,
      recordOutcome,
    });
  }
};

const evaluateCraftedTargets = (params: {
  readonly ctx: PowerEvalContext;
  readonly maxCoverGameSecondsByFurniture: ReadonlyMap<string, number>;
  readonly unconditionalInfiniteFurniture: ReadonlySet<string>;
  readonly minFreeInfiniteCablesByFurniture: ReadonlyMap<string, number>;
  readonly recordOutcome: (node: ResolvedNode, outcome: TargetEvalOutcome) => void;
}): void => {
  const {
    ctx,
    maxCoverGameSecondsByFurniture,
    unconditionalInfiniteFurniture,
    minFreeInfiniteCablesByFurniture,
    recordOutcome,
  } = params;
  for (const furnitureId of ctx.input.craftableEntities) {
    if (
      unconditionalInfiniteFurniture.has(furnitureId) ||
      (minFreeInfiniteCablesByFurniture.get(furnitureId) === 0 &&
        !isConsumableFurniture(ctx.input.registry, furnitureId))
    ) {
      continue;
    }
    const currentBest = maxCoverGameSecondsByFurniture.get(furnitureId) ?? 0;
    const target = resolveNode(
      {
        id: `~crafted-target:${furnitureId}`,
        furniture: furnitureId,
        grid: undefined,
        storedShare: 0,
        fromCrafted: true,
      },
      ctx.input,
    );
    if (!(target && (target.isMachine || target.isCharger))) {
      continue;
    }
    recordOutcome(target, bestCraftedTargetCover(ctx, furnitureId, target, currentBest));
  }
};

interface PowerStateAccumulator {
  readonly operationalMachines: Set<string>;
  readonly operationalChargers: Set<string>;
  readonly maxCoverGameSecondsByFurniture: Map<string, number>;
  readonly witnessMapsByFurniture: Map<string, Map<string, PowerGridWitness>>;
  readonly unconditionalInfiniteFurniture: Set<string>;
  readonly unprovenTargets: Set<string>;
}

const recordTargetWitnesses = (
  registry: Registry,
  acc: PowerStateAccumulator,
  furniture: string,
  witnesses: readonly PowerGridWitness[],
): void => {
  if (witnesses.length === 0) {
    return;
  }
  let map = acc.witnessMapsByFurniture.get(furniture);
  if (!map) {
    map = new Map();
    acc.witnessMapsByFurniture.set(furniture, map);
  }
  for (const w of witnesses) {
    recordWitnessInto(registry, map, w);
  }
  if (map.has('~unconditional-infinite')) {
    acc.unconditionalInfiniteFurniture.add(furniture);
  }
};

const recordPowerTargetOutcome = (
  registry: Registry,
  acc: PowerStateAccumulator,
  node: ResolvedNode,
  outcome: TargetEvalOutcome,
): void => {
  recordTargetWitnesses(registry, acc, node.furniture, outcome.witnesses);
  if (outcome.cover > 0) {
    const next = Math.max(acc.maxCoverGameSecondsByFurniture.get(node.furniture) ?? 0, outcome.cover);
    acc.maxCoverGameSecondsByFurniture.set(node.furniture, next);
    if (node.isMachine) {
      acc.operationalMachines.add(node.furniture);
    }
    if (node.isCharger) {
      acc.operationalChargers.add(node.furniture);
    }
    if (acc.unconditionalInfiniteFurniture.has(node.furniture)) {
      acc.unprovenTargets.delete(node.furniture);
    }
  }
  if (outcome.unproven && !acc.unconditionalInfiniteFurniture.has(node.furniture)) {
    acc.unprovenTargets.add(node.furniture);
  }
};

const isZeroFiniteResourceInfiniteWitness = (w: PowerGridWitness): boolean => w.isZeroPowerResourceInfinite;

const choicesSubsumedBy = (sub: readonly ExclusiveTag[], sup: readonly ExclusiveTag[]): boolean => {
  if (sub.length === 0) {
    return true;
  }
  if (sub.length > sup.length) {
    return false;
  }
  for (const a of sub) {
    const need = a.minCount ?? 1;
    if (!sup.some((b) => b.group === a.group && b.variant === a.variant && (b.minCount ?? 1) >= need)) {
      return false;
    }
  }
  return true;
};

const countStrings = (items: readonly string[]): Map<string, number> => {
  const m = new Map<string, number>();
  for (const x of items) {
    m.set(x, (m.get(x) ?? 0) + 1);
  }
  return m;
};

const countsSubsumedBy = (sub: ReadonlyMap<string, number>, sup: ReadonlyMap<string, number>): boolean => {
  if (sub.size > sup.size) {
    return false;
  }
  for (const [k, need] of sub) {
    if ((sup.get(k) ?? 0) < need) {
      return false;
    }
  }
  return true;
};

const countConsumableNodes = (registry: Registry, w: PowerGridWitness): number => {
  let count = 0;
  for (const n of w.nodes) {
    if (isConsumableFurniture(registry, n.furniture)) {
      count += 1;
    }
  }
  return count;
};

const qualitiesSubsumedBy = (sub: Readonly<Record<string, number>>, sup: Readonly<Record<string, number>>): boolean => {
  for (const [q, lvl] of Object.entries(sub)) {
    if ((sup[q] ?? 0) < lvl) {
      return false;
    }
  }
  return true;
};

const witnessCostSubsumesIndexed = (dom: IndexedWitnessForPrune, target: IndexedWitnessForPrune): boolean =>
  dom.w.cablesNeeded <= target.w.cablesNeeded &&
  choicesSubsumedBy(dom.w.exclusiveChoices, target.w.exclusiveChoices) &&
  serviceNodeIdsSubsumedBy(dom.w.requiredServiceNodes, target.w.requiredServiceNodes) &&
  countsSubsumedBy(dom.craftedCounts, target.craftedCounts) &&
  partRequirementsSubsumedBy(dom.servicePartReqs, target.servicePartReqs) &&
  qualitiesSubsumedBy(dom.w.requiredServiceQualities, target.w.requiredServiceQualities) &&
  skillsSubsumedBy(dom.serviceSkills, target.serviceSkills) &&
  countsSubsumedBy(dom.consumableCounts, target.consumableCounts);

const isPrunedByKeptWitnesses = (
  indexed: IndexedWitnessForPrune,
  keptCleanInf: readonly IndexedWitnessForPrune[],
  keptFinite: readonly IndexedWitnessForPrune[],
): boolean => {
  if (keptCleanInf.some((dom) => witnessCostSubsumesIndexed(dom, indexed))) {
    return true;
  }
  if (indexed.w.maxCoverGameSeconds === Number.POSITIVE_INFINITY || keptFinite.length === 0) {
    return false;
  }
  const subsumers: IndexedWitnessForPrune[] = [];
  for (const dom of keptFinite) {
    if (witnessCostSubsumesIndexed(dom, indexed)) {
      subsumers.push(dom);
    }
  }
  if (subsumers.length === 0) {
    return false;
  }
  return isFiniteCandidateDominatedBySubsumers({
    subsumers,
    candNodes: indexed.w.nodes,
    candProf: indexed.finiteProf,
    candLiquids: indexed.liquidSet,
    getCandCompetingConsumers: () => indexed.competingConsumers,
    cover: indexed.w.maxCoverGameSeconds,
  });
};

const pruneAndOrderWitnesses = (registry: Registry, raw: readonly PowerGridWitness[]): readonly PowerGridWitness[] => {
  if (raw.length <= 1) {
    return raw;
  }
  const ordered = [...raw].sort(
    (a, b) =>
      Number(b.isUnconditionalInfinite) - Number(a.isUnconditionalInfinite) ||
      Number(isZeroFiniteResourceInfiniteWitness(b)) - Number(isZeroFiniteResourceInfiniteWitness(a)) ||
      Number(b.maxCoverGameSeconds === Number.POSITIVE_INFINITY) -
        Number(a.maxCoverGameSeconds === Number.POSITIVE_INFINITY) ||
      a.cablesNeeded - b.cablesNeeded ||
      a.exclusiveChoices.length - b.exclusiveChoices.length ||
      a.requiredCraftedEntities.length - b.requiredCraftedEntities.length ||
      a.requiredServiceParts.length - b.requiredServiceParts.length ||
      countConsumableNodes(registry, a) - countConsumableNodes(registry, b) ||
      a.nodes.length - b.nodes.length ||
      a.tankLiquids.length - b.tankLiquids.length ||
      b.maxCoverGameSeconds - a.maxCoverGameSeconds ||
      compareCodeUnits(a.id, b.id),
  );
  const keptCleanInf: IndexedWitnessForPrune[] = [];
  const keptFinite: IndexedWitnessForPrune[] = [];
  const kept: PowerGridWitness[] = [];
  for (const b of ordered) {
    const indexed = getIndexedWitness(registry, b);
    if (isPrunedByKeptWitnesses(indexed, keptCleanInf, keptFinite)) {
      continue;
    }
    kept.push(b);
    if (isZeroFiniteResourceInfiniteWitness(b)) {
      keptCleanInf.push(indexed);
    } else if (b.maxCoverGameSeconds < Number.POSITIVE_INFINITY) {
      keptFinite.push(indexed);
    }
  }
  return kept;
};

interface MutableDemandProfile {
  maxTargetDemand: number;
  maxCompetingSum: number;
  hasBattery: boolean;
  hasProducer: boolean;
  minRoundTripEff: number;
}

const recordSupplyNodeProfile = (node: ResolvedNode, acc: MutableDemandProfile): void => {
  if (node.device.kind === 'battery') {
    acc.hasBattery = true;
    const rt = node.device.chargeEfficiency * node.device.dischargeEfficiency;
    if (rt > EPSILON) {
      acc.minRoundTripEff = Math.min(acc.minRoundTripEff, rt);
    }
  } else if (node.canProduce) {
    acc.hasProducer = true;
  }
};

const accumulatePlacedComponentProfile = (comp: BuiltComponent, acc: MutableDemandProfile): void => {
  let compCompeting = 0;
  for (const n of comp.nodes) {
    if (n.device.kind !== 'consumer') {
      recordSupplyNodeProfile(n, acc);
    } else if (n.isMachine || n.isCharger) {
      acc.maxTargetDemand = Math.max(acc.maxTargetDemand, n.device.demandWatts);
    } else if (n.enabled) {
      compCompeting += n.device.demandWatts;
    }
  }
  acc.maxCompetingSum = Math.max(acc.maxCompetingSum, compCompeting);
};

const computeGlobalCraftedDemandProfile = (
  input: PowerEvaluationInput,
  placedComponents: readonly BuiltComponent[],
  craftedProviders: readonly ResolvedNode[],
  segments: readonly PowerPhaseSegment[],
): GlobalDemandProfile => {
  const acc: MutableDemandProfile = {
    maxTargetDemand: 0,
    maxCompetingSum: 0,
    hasBattery: false,
    hasProducer: false,
    minRoundTripEff: Number.POSITIVE_INFINITY,
  };
  for (const comp of placedComponents) {
    accumulatePlacedComponentProfile(comp, acc);
  }
  for (const furnitureId of input.craftableEntities) {
    const devId = input.registry.furniture.get(furnitureId)?.power?.device;
    const dev = devId ? input.registry.powerDevices.get(devId) : undefined;
    if (dev?.kind === 'consumer') {
      acc.maxTargetDemand = Math.max(acc.maxTargetDemand, dev.demandWatts);
    }
  }
  for (const cp of craftedProviders) {
    recordSupplyNodeProfile(cp, acc);
  }
  const totalDemandWatts = Math.max(1, acc.maxTargetDemand + acc.maxCompetingSum);
  const hasWeakProducer =
    placedComponents.some((comp) => comp.nodes.some((n) => isWeakProducerNode(n, totalDemandWatts, segments))) ||
    craftedProviders.some((cp) => isWeakProducerNode(cp, totalDemandWatts, segments));
  const finiteGeneratorMaxWh = computeFiniteGeneratorMaxWh(
    [...placedComponents.map((comp) => comp.nodes), craftedProviders],
    input.liquidVolumeMicrolitres,
  );
  return {
    totalDemandWatts,
    maxCompetingSum: acc.maxCompetingSum,
    hasBattery: acc.hasBattery,
    hasProducer: acc.hasProducer,
    hasWeakProducer,
    finiteGeneratorMaxWh,
    minRoundTripEff: acc.minRoundTripEff === Number.POSITIVE_INFINITY ? 0 : acc.minRoundTripEff,
  };
};

export const evaluatePowerState = (input: PowerEvaluationInput): PowerEvaluation => {
  const acc: PowerStateAccumulator = {
    operationalMachines: new Set<string>(),
    operationalChargers: new Set<string>(),
    maxCoverGameSecondsByFurniture: new Map<string, number>(),
    witnessMapsByFurniture: new Map<string, Map<string, PowerGridWitness>>(),
    unconditionalInfiniteFurniture: new Set<string>(),
    unprovenTargets: new Set<string>(),
  };
  const recordOutcome = (node: ResolvedNode, outcome: TargetEvalOutcome) =>
    recordPowerTargetOutcome(input.registry, acc, node, outcome);

  const segments = input.segments ?? buildPowerPhaseSegments(input.registry.dayCycle);
  const resourceSolver = buildExclusiveResourceSolver(input);
  const rawPlacedComponents = collectPlacedComponents(input, resourceSolver.variantResourceKey);
  const craftedProviders = collectCraftedPowerProviders(input);
  const globalDemand = computeGlobalCraftedDemandProfile(input, rawPlacedComponents, craftedProviders, segments);
  const { components: craftedSocketHelpers, copyCapByFurniture: craftedSocketCopyCapByFurniture } =
    craftedProvidersAsComponents({
      providers: craftedProviders,
      totalDemandWatts: globalDemand.totalDemandWatts,
      segments,
      hasBattery: globalDemand.hasBattery,
      hasProducer: globalDemand.hasProducer,
      hasWeakProducer: globalDemand.hasWeakProducer,
      finiteGeneratorMaxWh: globalDemand.finiteGeneratorMaxWh,
      minRoundTripEff: globalDemand.minRoundTripEff,
      maxCables: input.cableCount,
    });
  const powerChoiceGroups = collectPowerChoiceGroups(input);
  const allGroups = input.placementChoiceGroups ?? input.powerWorld.exclusiveResourceGroups;
  const initialGlobalPriority = buildGlobalPriorityInfo(
    [...rawPlacedComponents, ...craftedSocketHelpers],
    resourceSolver.resourceGroupIds,
  );
  const placedComponents = collapseGlobalSymmetricChoiceVariants({
    placedComponents: rawPlacedComponents,
    orderMaps: initialGlobalPriority.globalOrderMaps,
    constrainedGroups: initialGlobalPriority.globalConstrainedGroups,
    resourceSolver,
    allGroups,
    powerChoiceGroups,
    directPlacedBlocks: input.directPlacedBlocks,
    conditionalBlockers: input.powerWorld.conditionalBlockers,
  });
  const globalPriority =
    placedComponents.length === rawPlacedComponents.length
      ? initialGlobalPriority
      : buildGlobalPriorityInfo([...placedComponents, ...craftedSocketHelpers], resourceSolver.resourceGroupIds);
  const ctx: PowerEvalContext = {
    input,
    segments,
    placedComponents,
    usefulPlacedHelpers: placedComponents.filter(
      (comp) =>
        comp.socketCount > 0 &&
        (comp.hasPowerProvider ||
          comp.hasCompetingConsumer ||
          (comp.wired && craftedProviders.length > 0) ||
          comp.socketCount >= 3),
    ),
    craftedProviders,
    craftedSocketHelpers,
    craftedSocketCopyCapByFurniture,
    globalDemand,
    powerChoiceGroups,
    resourceSolver,
    globalPriority,
  };

  const minFreeInfiniteCablesByFurniture = new Map<string, number>();
  evaluatePlacedTargets(ctx, acc.unconditionalInfiniteFurniture, minFreeInfiniteCablesByFurniture, recordOutcome);
  evaluateCraftedTargets({
    ctx,
    maxCoverGameSecondsByFurniture: acc.maxCoverGameSecondsByFurniture,
    unconditionalInfiniteFurniture: acc.unconditionalInfiniteFurniture,
    minFreeInfiniteCablesByFurniture,
    recordOutcome,
  });

  const witnessesByFurniture = new Map<string, readonly PowerGridWitness[]>();
  for (const [furnId, map] of acc.witnessMapsByFurniture) {
    witnessesByFurniture.set(furnId, pruneAndOrderWitnesses(input.registry, [...map.values()]));
  }

  return {
    operationalMachines: acc.operationalMachines,
    operationalChargers: acc.operationalChargers,
    maxCoverGameSecondsByFurniture: acc.maxCoverGameSecondsByFurniture,
    witnessesByFurniture,
    unprovenTargets: acc.unprovenTargets,
  };
};

/**
 * Exact static mirror of `BatteryChargers.rate` (`packages/engine/src/core/batteryChargers.ts`):
 * computes the maximum integer microjoules a charger can deliver to `itemId` over `coverGameSeconds`.
 */
export const chargerAddedMicrojoules = (
  registry: Registry,
  chargerFurnitureId: string,
  itemId: string,
  coverGameSeconds: number,
): number => {
  if (coverGameSeconds <= 0) {
    return 0;
  }
  const furniture = registry.furniture.get(chargerFurnitureId);
  const item = registry.items.get(itemId);
  if (!(furniture?.charger && furniture.power && item?.consumable?.rechargeable)) {
    return 0;
  }
  const capacityMicrojoules = item.consumable.capacity * item.consumable.rechargeable.microjoulesPerCharge;
  if (coverGameSeconds === Number.POSITIVE_INFINITY) {
    return capacityMicrojoules;
  }
  const device = registry.powerDevices.get(furniture.power.device);
  if (device?.kind !== 'consumer') {
    return 0;
  }
  const microjoulesPerGameMs = device.demandWatts * POWER_UNITS.rate * furniture.charger.efficiency;
  const deliveredMicrojoules = microjoulesPerGameMs * POWER_UNITS.gameMillisecondsPerGameSecond * coverGameSeconds;
  return Math.min(capacityMicrojoules, Math.floor(deliveredMicrojoules));
};

/**
 * Exact static mirror of `BatteryChargers.rate` (`packages/engine/src/core/batteryChargers.ts`):
 * computes the maximum charge units a charger can deliver to `itemId` over `coverGameSeconds`.
 */
export const chargerAddedChargeUnits = (
  registry: Registry,
  chargerFurnitureId: string,
  itemId: string,
  coverGameSeconds: number,
): number => {
  const item = registry.items.get(itemId);
  if (!item?.consumable?.rechargeable) {
    return 0;
  }
  if (coverGameSeconds === Number.POSITIVE_INFINITY) {
    return item.consumable.capacity;
  }
  const furniture = registry.furniture.get(chargerFurnitureId);
  if (!(furniture?.charger && furniture.power && coverGameSeconds > 0)) {
    return 0;
  }
  const device = registry.powerDevices.get(furniture.power.device);
  if (device?.kind !== 'consumer') {
    return 0;
  }
  const microjoulesPerGameMs = device.demandWatts * POWER_UNITS.rate * furniture.charger.efficiency;
  const deliveredMicrojoules = microjoulesPerGameMs * POWER_UNITS.gameMillisecondsPerGameSecond * coverGameSeconds;
  return deliveredMicrojoules / item.consumable.rechargeable.microjoulesPerCharge;
};

export const recipeWorkDurationSeconds = (
  registry: Registry,
  recipe: RecipeDef,
  skills: ReadonlyMap<string, number>,
  bestWorkstationBonus: number,
): number => {
  let maxSkill = SKILL_LEVEL_MIN;
  for (const role of Object.keys(recipe.skills)) {
    if (claimed(registry.skills, role)) {
      const effect = skillEffectLevel(skills.get(role) ?? SKILL_LEVEL_MIN);
      if (effect > maxSkill) {
        maxSkill = effect;
      }
    }
  }
  return (recipe.timeGameMinutes * (1 - bestWorkstationBonus)) / (1 + maxSkill * 0.1);
};

export interface CraftFuelCheckInput {
  readonly registry: Registry;
  readonly index: StaticReachabilityIndex;
  readonly recipe: RecipeDef;
  readonly durationGameSeconds: number;
  readonly reachableItems: ReadonlySet<string>;
  readonly maxConsumableFill: ReadonlyMap<string, number>;
  readonly operationalWorkstationQualities: ReadonlyMap<string, number>;
  readonly isToolUsable?: ((itemId: string) => boolean) | undefined;
}

/**
 * Exact static mirror of `crafting.ts#craftFuel`:
 * Each quality unmet by an operational workstation or a slot-free handheld tool requires a reachable fuelled tool
 * whose compatible reachable consumable holds at least `drainPerGameHour * durationGameSeconds`.
 */
export const craftFuelIssues = ({
  registry,
  index,
  recipe,
  durationGameSeconds,
  reachableItems,
  maxConsumableFill,
  operationalWorkstationQualities,
  isToolUsable,
}: CraftFuelCheckInput): readonly {
  readonly quality: string;
  readonly level: number;
  readonly reason: 'missing' | 'fuel';
}[] => {
  const missing: { readonly quality: string; readonly level: number; readonly reason: 'missing' | 'fuel' }[] = [];
  for (const [quality, level] of Object.entries(recipe.qualities)) {
    if ((operationalWorkstationQualities.get(quality) ?? 0) >= level) {
      continue;
    }
    const candidates = (index.itemsByQuality.get(quality) ?? []).filter(
      (entry) => entry.level >= level && reachableItems.has(entry.item) && (isToolUsable?.(entry.item) ?? true),
    );
    if (candidates.length === 0) {
      missing.push({ quality, level, reason: 'missing' });
      continue;
    }
    if (candidates.some((entry) => !entry.hasConsumableSlot)) {
      continue;
    }
    const covered = candidates.some(({ item }) => {
      const slot = registry.items.get(item)?.consumableSlot;
      if (!slot) {
        return true;
      }
      const drain = slot.drainPerGameHour * durationGameSeconds;
      if (drain <= 0) {
        return true;
      }
      return slot.accepts.some(
        (consumableId) => reachableItems.has(consumableId) && (maxConsumableFill.get(consumableId) ?? 0) >= drain,
      );
    });
    if (!covered) {
      missing.push({ quality, level, reason: 'fuel' });
    }
  }
  return missing;
};
