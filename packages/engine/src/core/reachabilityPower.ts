// Static evaluation of operational powered stations (`PowerNetwork.wouldServe`), fuelled tool durations
// (`crafting.ts#craftFuel`), charger energy delivery (`batteryChargers.ts`), and the lit-heat hook.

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
import type { LootRollBudget, LootRollOption, PlacementChoiceGroup } from './reachabilityWorld.ts';
import { SKILL_LEVEL_MIN } from './skillLevels.ts';

const EPSILON = 1e-9;
const MAX_SOLAR_CYCLES = 200;
const MAX_IDLE_PRECHARGE_CYCLES = 32;
const MAX_POWER_SUBSETS = 8192;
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
}

export interface ExclusiveEmbeddedLiquidSource {
  readonly liquid: string;
  readonly volumeMicrolitres: number;
  readonly exclusiveChoices: readonly ExclusiveTag[];
}

export interface PowerEvaluationInput {
  readonly registry: Registry;
  readonly index: StaticReachabilityIndex;
  readonly powerWorld: PowerWorldSummary;
  readonly craftableEntities: ReadonlySet<string>;
  readonly reachableItems: ReadonlySet<string>;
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
}

export interface PowerEvaluation {
  /** Machine furniture types that `PowerNetwork.wouldServe` admits on a live component. */
  readonly operationalMachines: ReadonlySet<string>;
  /** Charger furniture types that `PowerNetwork.wouldServe` admits on a live component. */
  readonly operationalChargers: ReadonlySet<string>;
  /** Maximum continuous game-second cover per served consumer furniture type (`Infinity` only if self-sustaining). */
  readonly maxCoverGameSecondsByFurniture: ReadonlyMap<string, number>;
  /** Consumer furniture types whose helper subset search hit the subset cap before proving self-sustaining cover. */
  readonly unprovenTargets: ReadonlySet<string>;
}

/**
 * Operational heat hook for lit heat sources (Slice 5 wires stove/firepit/kiln/forge fuel and ignition here).
 */
export const heatAvailable = (level: number): boolean => level <= 0;

interface PhaseSegment {
  readonly phase: DayPhase;
  readonly durationGameSeconds: number;
}

const mergeBoundariesToSegments = (
  boundaries: readonly { readonly atGameSeconds: number; readonly phase: DayPhase }[],
): PhaseSegment[] => {
  const segments: PhaseSegment[] = [];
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

const buildPhaseSegments = (cycle: DayCycle | undefined): readonly PhaseSegment[] => {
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

const housingRequirementMet = (
  input: PowerEvaluationInput,
  housing: {
    readonly furnitureId: string;
    readonly blueprint: NonNullable<ReturnType<typeof housingBlueprint>>;
    readonly failureSlots: ReadonlySet<string>;
  },
  requirement: NonNullable<
    NonNullable<NonNullable<ReturnType<Registry['furniture']['get']>>['power']>['requires']
  >[number],
): boolean => {
  const slot = housing.blueprint.slots.find(({ id }) => id === requirement.slot);
  if (!slot) {
    return false;
  }
  const initialOk =
    !(requirement.critical || housing.failureSlots.has(requirement.slot)) &&
    slot.initial !== undefined &&
    !partFailure(requirement, { type: slot.initial.item, condition: slot.initial.condition[0] });
  if (initialOk) {
    return true;
  }
  return (
    requirement.parts.some(
      (part) => input.reachableItems.has(part) && input.soleHousingSource?.get(part) !== housing.furnitureId,
    ) &&
    input.canMeetQualities(slot.service.qualities) &&
    requirementSkillsMet(input.registry, slot.service.skills, input.skills)
  );
};

/**
 * Non-circular housing requirement check: every critical or failure-eligible slot (or any slot whose minimum
 * initial condition can fail) must be replaceable using ALREADY-reachable parts, tools and skills.
 */
const sourceRequirementsMet = (input: PowerEvaluationInput, furnitureId: string): boolean => {
  const requires = input.registry.furniture.get(furnitureId)?.power?.requires;
  if (!requires || requires.length === 0) {
    return true;
  }
  const blueprint = housingBlueprint(input.registry, furnitureId);
  if (!blueprint) {
    return false;
  }
  const failureSlots = new Set(blueprint.failure?.among ?? []);
  return requires.every((requirement) =>
    housingRequirementMet(input, { furnitureId, blueprint, failureSlots }, requirement),
  );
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
  readonly exclusiveChoices: readonly ExclusiveTag[];
}

const canNodeProduce = (
  input: PowerEvaluationInput,
  furnitureId: string,
  device: PowerDeviceDef,
  fuelLitres: number,
): boolean => {
  if (device.kind === 'inexhaustible' || device.kind === 'solar') {
    return sourceRequirementsMet(input, furnitureId);
  }
  if (device.kind !== 'generator') {
    return false;
  }
  const sharedVol = device.tank ? (input.liquidVolumeMicrolitres.get(device.tank.liquid) ?? 0) : 0;
  const hasFuel = fuelLitres > 0 || (device.tank !== undefined && sharedVol > 0);
  return hasFuel && sourceRequirementsMet(input, furnitureId);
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
    canProduce: canNodeProduce(input, node.furniture, device, fuelLitres),
    exclusiveChoices: node.exclusiveChoices ?? [],
  };
};

const comparePriority = (a: ResolvedNode, b: ResolvedNode): number =>
  a.priority - b.priority || compareCodeUnits(a.id, b.id);

const isCompetingConsumer = (node: ResolvedNode, targetId: string): boolean =>
  node.device.kind === 'consumer' && node.id !== targetId && !node.isMachine && !node.isCharger && node.enabled;

const idleRemainingWatts = (
  sortedConsumers: readonly ResolvedNode[],
  supplyWatts: number,
  hasStorage: boolean,
  excludeId: string,
): number => {
  let remainingWatts = supplyWatts;
  for (const node of sortedConsumers) {
    if (node.id === excludeId || node.device.kind !== 'consumer') {
      continue;
    }
    const { demandWatts } = node.device;
    if (demandWatts <= remainingWatts || hasStorage) {
      remainingWatts -= demandWatts;
    }
  }
  return remainingWatts;
};

interface TargetAdmissionQuery {
  readonly sortedConsumers: readonly ResolvedNode[];
  readonly targetId: string;
  readonly supplyWatts: number;
  readonly hasStorage: boolean;
  readonly checkNoPreemption: boolean;
}

const checkTargetAdmissionWithPreemption = (
  sortedConsumers: readonly ResolvedNode[],
  targetId: string,
  supplyWatts: number,
): { readonly ok: boolean; readonly remainingWatts: number } => {
  let remWith = supplyWatts;
  let remWithout = supplyWatts;
  let sawTarget = false;
  for (const node of sortedConsumers) {
    if (node.device.kind !== 'consumer') {
      continue;
    }
    const { demandWatts } = node.device;
    if (node.id === targetId) {
      if (demandWatts > remWith) {
        return { ok: false, remainingWatts: 0 };
      }
      remWith -= demandWatts;
      sawTarget = true;
      continue;
    }
    const okWithout = demandWatts <= remWithout;
    if (okWithout) {
      remWithout -= demandWatts;
    }
    const okWith = demandWatts <= remWith;
    if (okWith) {
      remWith -= demandWatts;
    } else if (sawTarget && okWithout) {
      return { ok: false, remainingWatts: 0 };
    }
  }
  return { ok: sawTarget, remainingWatts: remWith };
};

const checkTargetAdmission = (
  query: TargetAdmissionQuery,
): { readonly ok: boolean; readonly remainingWatts: number } => {
  const { sortedConsumers, targetId, supplyWatts, hasStorage, checkNoPreemption } = query;
  if (checkNoPreemption && !hasStorage) {
    return checkTargetAdmissionWithPreemption(sortedConsumers, targetId, supplyWatts);
  }
  let remainingWatts = supplyWatts;
  let sawTarget = false;
  for (const node of sortedConsumers) {
    if (node.device.kind !== 'consumer') {
      continue;
    }
    const { demandWatts } = node.device;
    if (demandWatts <= remainingWatts || hasStorage) {
      remainingWatts -= demandWatts;
      if (node.id === targetId) {
        sawTarget = true;
      }
    } else if (node.id === targetId) {
      return { ok: false, remainingWatts: 0 };
    }
  }
  return { ok: sawTarget, remainingWatts };
};

interface BatterySim {
  readonly capacityWh: number;
  readonly chargeEfficiency: number;
  readonly dischargeEfficiency: number;
  storedWh: number;
}

interface GeneratorSim {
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
  readonly hasVaryingSolar: boolean;
}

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
    outputWatts: device.outputWatts,
    burnLitresPerSec: device.burnLitresPerGameHour / 3600,
    tankLiquid,
    ownFuelLitres: node.fuelLitres,
  });
};

const toBatterySim = (node: ResolvedNode): BatterySim => {
  const device = node.device as Extract<PowerDeviceDef, { kind: 'battery' }>;
  return {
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
    hasVaryingSolar,
  };
};

const cloneSimState = (base: ComponentSimState): ComponentSimState => ({
  ...base,
  generators: base.generators.map((g) => ({ ...g })),
  sharedFuelLitres: new Map(base.sharedFuelLitres),
  batteries: base.batteries.map((b) => ({ ...b })),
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

const stepBatteryCharge = (
  batteries: readonly BatterySim[],
  netWatts: number,
  remainingSeconds: number,
): { readonly nextRemaining: number; readonly hitCeiling: boolean } => {
  const bat = batteries.find((b) => b.storedWh < b.capacityWh - EPSILON);
  if (!bat) {
    return { nextRemaining: 0, hitCeiling: true };
  }
  const rateWhPerSec = (netWatts * bat.chargeEfficiency) / 3600;
  const timeToFull = (bat.capacityWh - bat.storedWh) / rateWhPerSec;
  if (timeToFull <= remainingSeconds + EPSILON) {
    bat.storedWh = bat.capacityWh;
    return { nextRemaining: remainingSeconds - timeToFull, hitCeiling: true };
  }
  bat.storedWh = Math.min(bat.capacityWh, bat.storedWh + rateWhPerSec * remainingSeconds);
  return { nextRemaining: 0, hitCeiling: false };
};

const stepBatteryDischarge = (
  batteries: readonly BatterySim[],
  netWatts: number,
  remainingSeconds: number,
): { readonly nextRemaining: number; readonly hitZero: boolean } => {
  const bat = batteries.find((b) => b.storedWh > EPSILON);
  if (!bat) {
    return { nextRemaining: 0, hitZero: true };
  }
  const rateWhPerSec = -netWatts / bat.dischargeEfficiency / 3600;
  const timeToEmpty = bat.storedWh / rateWhPerSec;
  if (timeToEmpty <= remainingSeconds + EPSILON) {
    bat.storedWh = 0;
    return { nextRemaining: remainingSeconds - timeToEmpty, hitZero: totalStoredWh(batteries) <= EPSILON };
  }
  bat.storedWh = Math.max(0, bat.storedWh - rateWhPerSec * remainingSeconds);
  return { nextRemaining: 0, hitZero: false };
};

const integrateBatteriesOver = (
  batteries: readonly BatterySim[],
  netWatts: number,
  seconds: number,
): { readonly hitCeiling: boolean; readonly hitZero: boolean } => {
  let hitCeiling = false;
  let hitZero = false;
  let remainingSeconds = seconds;
  while (remainingSeconds > EPSILON && Math.abs(netWatts) > EPSILON) {
    if (netWatts > 0) {
      const step = stepBatteryCharge(batteries, netWatts, remainingSeconds);
      remainingSeconds = step.nextRemaining;
      hitCeiling = hitCeiling || step.hitCeiling;
    } else {
      const step = stepBatteryDischarge(batteries, netWatts, remainingSeconds);
      remainingSeconds = step.nextRemaining;
      hitZero = hitZero || step.hitZero;
    }
  }
  return { hitCeiling, hitZero };
};

const runOneIdleSolarCycle = (
  sim: ComponentSimState,
  targetId: string,
  segments: readonly PhaseSegment[],
  startIdx: number,
): { readonly hitZero: boolean; readonly maxWhs: number[] } => {
  let hitZero = false;
  const maxWhs = sim.batteries.map((b) => b.storedWh);
  for (let offset = 0; offset < segments.length; offset += 1) {
    const seg = segments[(startIdx + offset) % segments.length]!;
    const supply = sim.inexhaustibleWatts + solarWattsAt(sim.solarNodes, seg.phase);
    const hasStorage = totalStoredWh(sim.batteries) > EPSILON;
    const idleRemaining = idleRemainingWatts(sim.consumers, supply, hasStorage, targetId);
    if (idleRemaining < -EPSILON && !hasStorage) {
      hitZero = true;
    }
    const res = integrateBatteriesOver(sim.batteries, idleRemaining, seg.durationGameSeconds);
    hitZero = hitZero || res.hitZero;
    for (let i = 0; i < sim.batteries.length; i += 1) {
      if (sim.batteries[i]!.storedWh > maxWhs[i]!) {
        maxWhs[i] = sim.batteries[i]!.storedWh;
      }
    }
  }
  return { hitZero, maxWhs };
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
 * Bounded idle solar precharge: simulates idle daily cycles up to `MAX_IDLE_PRECHARGE_CYCLES` (fast-forwarding
 * strictly positive net-gain cycles when no night hits zero) without inventing phantom energy or overshooting
 * heterogeneous battery capacities.
 */
const applyFreeIdlePrecharge = (
  sim: ComponentSimState,
  targetId: string,
  segments: readonly PhaseSegment[],
  startIdx: number,
): void => {
  if (sim.batteries.length === 0) {
    return;
  }
  const idleInex = idleRemainingWatts(sim.consumers, sim.inexhaustibleWatts, false, targetId);
  if (idleInex > EPSILON) {
    for (const bat of sim.batteries) {
      bat.storedWh = bat.capacityWh;
    }
    return;
  }
  if (sim.solarNodes.length === 0) {
    return;
  }
  for (let cycle = 0; cycle < MAX_IDLE_PRECHARGE_CYCLES; cycle += 1) {
    const beforeWhs = sim.batteries.map((b) => b.storedWh);
    const { hitZero, maxWhs } = runOneIdleSolarCycle(sim, targetId, segments, startIdx);
    if (sim.batteries.every((b, i) => b.storedWh <= beforeWhs[i]! + EPSILON)) {
      for (let i = 0; i < sim.batteries.length; i += 1) {
        sim.batteries[i]!.storedWh = beforeWhs[i]!;
      }
      return;
    }
    if (cycle >= 1 && !hitZero) {
      applyIdleLinearSkip(sim.batteries, beforeWhs, maxWhs);
    }
  }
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
    const batteryRateWhPerSec = -netWatts / activeBattery.dischargeEfficiency / 3600;
    return { dt: Math.min(maxDt, activeBattery.storedWh / batteryRateWhPerSec), activeBattery, batteryRateWhPerSec };
  }
  if (netWatts > EPSILON) {
    const activeBattery = batteries.find((b) => b.storedWh < b.capacityWh - EPSILON);
    if (!activeBattery) {
      return { dt: maxDt, activeBattery: undefined, batteryRateWhPerSec: 0 };
    }
    const batteryRateWhPerSec = (netWatts * activeBattery.chargeEfficiency) / 3600;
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
  targetId: string,
  phase: DayPhase,
  checkNoPreemption: boolean,
): { readonly ok: boolean; readonly netWatts: number } => {
  const supply = activeSupplyWatts(sim, phase);
  const hasStorage = totalStoredWh(sim.batteries) > EPSILON;
  const admitted = checkTargetAdmission({
    sortedConsumers: sim.consumers,
    targetId,
    supplyWatts: supply,
    hasStorage,
    checkNoPreemption,
  });
  if (!admitted.ok || (admitted.remainingWatts < -EPSILON && !hasStorage)) {
    return { ok: false, netWatts: 0 };
  }
  return { ok: true, netWatts: admitted.remainingWatts };
};

/** Constant-phase fast path when no varying solar device participates in the component. */
const simulateConstantPhaseCover = (sim: ComponentSimState, targetId: string): number => {
  const phase: DayPhase = 'day';
  let elapsed = 0;
  for (let iter = 0; iter < 128; iter += 1) {
    const served = checkTargetServedAtInstant(sim, targetId, phase, elapsed === 0);
    if (!served.ok) {
      return elapsed;
    }
    const step = computeStepLimit(sim, served.netWatts, Number.POSITIVE_INFINITY);
    if (step.dt === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    if (step.dt <= EPSILON) {
      return elapsed;
    }
    applyStepDelta(sim, step, served.netWatts);
    elapsed += step.dt;
  }
  return elapsed;
};

interface CycleSnapshot {
  readonly genFuels: readonly number[];
  readonly sharedFuels: ReadonlyMap<string, number>;
  readonly batWhs: readonly number[];
}

const takeCycleSnapshot = (sim: ComponentSimState): CycleSnapshot => ({
  genFuels: sim.generators.map((g) => g.ownFuelLitres),
  sharedFuels: new Map(sim.sharedFuelLitres),
  batWhs: sim.batteries.map((b) => b.storedWh),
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

/**
 * Exact cycle fast-forward:
 * - Self-sustaining `Infinity` requires no fuel drop AND EVERY individual battery >= its start-of-cycle Wh.
 * - Fuel fast-forward requires EVERY individual battery to return to its exact start-of-cycle Wh.
 * - Single-battery net-drain fast-forward bounds skipped cycles by `cycleMinBatWh` so no intra-cycle depletion is skipped.
 */
const tryFastForwardCycle = (
  sim: ComponentSimState,
  before: CycleSnapshot,
  hitCeiling: boolean,
  cycleMinBatWh: number,
): { readonly infinite: boolean; readonly addedGameSeconds: number } => {
  const { fuelDropped, maxSafeCycles } = findSafeFuelCycles(sim, before);
  const everyBatteryNonDecreasing = sim.batteries.every((b, i) => b.storedWh >= before.batWhs[i]! - EPSILON);
  if (!fuelDropped && everyBatteryNonDecreasing) {
    return { infinite: true, addedGameSeconds: 0 };
  }
  const everyBatteryPeriodic = sim.batteries.every((b, i) => Math.abs(b.storedWh - before.batWhs[i]!) <= EPSILON);
  if (fuelDropped && everyBatteryPeriodic && maxSafeCycles >= 1 && Number.isFinite(maxSafeCycles)) {
    applySafeFuelCycles(sim, before, maxSafeCycles);
    return { infinite: false, addedGameSeconds: maxSafeCycles * SECONDS_PER_DAY };
  }
  if (!(fuelDropped || hitCeiling) && sim.batteries.length === 1) {
    const bat = sim.batteries[0]!;
    const batDrop = before.batWhs[0]! - bat.storedWh;
    if (batDrop > EPSILON) {
      const safeBatCycles = Math.max(0, Math.floor((cycleMinBatWh - EPSILON) / batDrop));
      if (safeBatCycles >= 1) {
        bat.storedWh = Math.max(0, bat.storedWh - batDrop * safeBatCycles);
        return { infinite: false, addedGameSeconds: safeBatCycles * SECONDS_PER_DAY };
      }
    }
  }
  return { infinite: false, addedGameSeconds: 0 };
};

const advanceSolarSegment = (
  sim: ComponentSimState,
  targetId: string,
  seg: PhaseSegment,
  startElapsedGameSeconds: number,
): {
  readonly elapsedGameSeconds: number;
  readonly stopped: boolean;
  readonly hitCeiling: boolean;
  readonly minBatWh: number;
} => {
  let elapsedGameSeconds = startElapsedGameSeconds;
  let segRemaining = seg.durationGameSeconds;
  let hitCeiling = false;
  let minBatWh = totalStoredWh(sim.batteries);
  while (segRemaining > EPSILON) {
    const served = checkTargetServedAtInstant(sim, targetId, seg.phase, elapsedGameSeconds === 0);
    if (!served.ok) {
      return { elapsedGameSeconds, stopped: true, hitCeiling, minBatWh };
    }
    const step = computeStepLimit(sim, served.netWatts, segRemaining);
    if (step.dt <= EPSILON) {
      return { elapsedGameSeconds, stopped: true, hitCeiling, minBatWh };
    }
    hitCeiling = applyStepDelta(sim, step, served.netWatts) || hitCeiling;
    minBatWh = Math.min(minBatWh, totalStoredWh(sim.batteries));
    elapsedGameSeconds += step.dt;
    segRemaining -= step.dt;
  }
  return { elapsedGameSeconds, stopped: false, hitCeiling, minBatWh };
};

const runSolarLoop = (
  sim: ComponentSimState,
  targetId: string,
  segments: readonly PhaseSegment[],
  startIdx: number,
): number => {
  let elapsedGameSeconds = 0;
  for (let cycle = 0; cycle < MAX_SOLAR_CYCLES; cycle += 1) {
    const beforeCycle = takeCycleSnapshot(sim);
    let hitCeiling = false;
    let cycleMinBatWh = totalStoredWh(sim.batteries);
    for (let offset = 0; offset < segments.length; offset += 1) {
      const seg = segments[(startIdx + offset) % segments.length]!;
      const {
        elapsedGameSeconds: nextElapsed,
        hitCeiling: segCeiling,
        minBatWh,
        stopped,
      } = advanceSolarSegment(sim, targetId, seg, elapsedGameSeconds);
      elapsedGameSeconds = nextElapsed;
      hitCeiling = hitCeiling || segCeiling;
      cycleMinBatWh = Math.min(cycleMinBatWh, minBatWh);
      if (stopped) {
        return elapsedGameSeconds;
      }
    }
    const fast = tryFastForwardCycle(sim, beforeCycle, hitCeiling, cycleMinBatWh);
    if (fast.infinite) {
      return Number.POSITIVE_INFINITY;
    }
    elapsedGameSeconds += fast.addedGameSeconds;
  }
  return elapsedGameSeconds;
};

const simulateSolarCoverFrom = (
  base: ComponentSimState,
  targetId: string,
  segments: readonly PhaseSegment[],
  startIdx: number,
): number => {
  const direct = runSolarLoop(cloneSimState(base), targetId, segments, startIdx);
  if (direct === Number.POSITIVE_INFINITY || base.batteries.length === 0) {
    return direct;
  }
  const precharged = cloneSimState(base);
  applyFreeIdlePrecharge(precharged, targetId, segments, startIdx);
  const changed = precharged.batteries.some((b, i) => Math.abs(b.storedWh - base.batteries[i]!.storedWh) > EPSILON);
  if (!changed) {
    return direct;
  }
  return Math.max(direct, runSolarLoop(precharged, targetId, segments, startIdx));
};

/**
 * When a component has finite generator fuel and an under-charged battery while target demand exceeds generator
 * output, simulate idle precharging from the generator before starting `target`.
 */
const simulateConstantWithGeneratorPrecharge = (base: ComponentSimState, targetId: string): number => {
  const direct = simulateConstantPhaseCover(cloneSimState(base), targetId);
  if (direct === Number.POSITIVE_INFINITY || base.batteries.length === 0 || base.generators.length === 0) {
    return direct;
  }
  const supply = activeSupplyWatts(base, 'day');
  const idleRemaining = idleRemainingWatts(base.consumers, supply, false, targetId);
  const withTarget = checkTargetAdmission({
    sortedConsumers: base.consumers,
    targetId,
    supplyWatts: supply,
    hasStorage: true,
    checkNoPreemption: false,
  });
  if (idleRemaining <= EPSILON || withTarget.remainingWatts >= -EPSILON) {
    return direct;
  }
  const sim = cloneSimState(base);
  const roomWh = totalCapacityWh(sim.batteries) - totalStoredWh(sim.batteries);
  if (roomWh <= EPSILON) {
    return direct;
  }
  const avgChargeEff = sim.batteries[0]!.chargeEfficiency;
  const avgDischargeEff = sim.batteries[0]!.dischargeEfficiency;
  const deficitWatts = -withTarget.remainingWatts;
  const idleStep = computeStepLimit(sim, idleRemaining, Number.POSITIVE_INFINITY);
  if (idleStep.dt <= EPSILON) {
    return direct;
  }
  const tGen = idleStep.dt;
  const b0 = totalStoredWh(sim.batteries);
  const idealPrecharge =
    tGen === Number.POSITIVE_INFINITY
      ? (roomWh * 3600) / (idleRemaining * avgChargeEff)
      : (tGen * (deficitWatts / avgDischargeEff) - b0 * 3600) /
        (idleRemaining * avgChargeEff + deficitWatts / avgDischargeEff);
  const prechargeSeconds = Math.max(0, Math.min(tGen, idealPrecharge));
  if (prechargeSeconds <= EPSILON) {
    return direct;
  }
  let remaining = prechargeSeconds;
  for (let iter = 0; iter < 64 && remaining > EPSILON; iter += 1) {
    const curSupply = activeSupplyWatts(sim, 'day');
    const curIdleRemaining = idleRemainingWatts(sim.consumers, curSupply, false, targetId);
    if (curIdleRemaining <= EPSILON) {
      break;
    }
    const step = computeStepLimit(sim, curIdleRemaining, remaining);
    if (step.dt <= EPSILON) {
      break;
    }
    applyStepDelta(sim, step, curIdleRemaining);
    remaining -= step.dt;
  }
  return Math.max(direct, simulateConstantPhaseCover(sim, targetId));
};

const componentServeCoverSeconds = (
  componentNodes: readonly ResolvedNode[],
  target: ResolvedNode,
  segments: readonly PhaseSegment[],
  liquidVolumeMicrolitres: ReadonlyMap<string, number>,
): number => {
  if (target.device.kind !== 'consumer') {
    return 0;
  }
  const base = initComponentSimState(componentNodes, target.id, liquidVolumeMicrolitres);
  if (!base.hasVaryingSolar) {
    applyFreeIdlePrecharge(base, target.id, segments, 0);
    return simulateConstantWithGeneratorPrecharge(base, target.id);
  }
  let best = 0;
  for (let startIdx = 0; startIdx < segments.length; startIdx += 1) {
    const cover = simulateSolarCoverFrom(base, target.id, segments, startIdx);
    if (cover === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    if (cover > best) {
      best = cover;
    }
  }
  return best;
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
        .sort((a, b) => compareCodeUnits(a.group, b.group) || a.variant - b.variant)
        .map((t) => `${t.group}=${t.variant}`)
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

const addMissingVariantRepresentative = (present: number[], totalVariants: number): void => {
  if (present.length >= totalVariants) {
    return;
  }
  for (let v = 0; v < totalVariants; v += 1) {
    if (!present.includes(v)) {
      present.push(v);
      return;
    }
  }
};

const findFirstConflictingGroup = (
  nodes: readonly ResolvedNode[],
  allGroups: ReadonlyMap<string, PlacementChoiceGroup> | undefined,
): { readonly group: string; readonly variants: readonly number[] } | undefined => {
  const { variantsByGroup, minDepthByGroup } = collectNodeChoiceGroups(nodes);
  let bestGroup: string | undefined;
  let bestDepth = Number.POSITIVE_INFINITY;
  for (const [group, variants] of variantsByGroup) {
    if (!isGroupConflicting(group, variants, nodes, allGroups)) {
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
  addMissingVariantRepresentative(present, totalVariants);
  return { group: bestGroup, variants: present };
};

/**
 * Splits nodes on a single grid into maximal conflict-free `BuiltComponent`s whenever mutually exclusive placement
 * alternatives contribute nodes onto the same grid (so an assembly choosing between a generator and a machine can
 * never combine both on one grid).
 */
const splitGridIntoConflictFreeComponents = (params: {
  readonly grid: string;
  readonly wired: boolean;
  readonly baseChoices: readonly ExclusiveTag[];
  readonly nodes: readonly ResolvedNode[];
  readonly allGroups: ReadonlyMap<string, PlacementChoiceGroup> | undefined;
}): BuiltComponent[] => {
  const { grid, wired, baseChoices, nodes, allGroups } = params;
  const compatible = nodes.filter((n) => choicesCompatible(n.exclusiveChoices, baseChoices));
  const out: BuiltComponent[] = [];
  let variantIdx = 0;

  const recurse = (currentNodes: readonly ResolvedNode[], currentChoices: readonly ExclusiveTag[]) => {
    const conflict = findFirstConflictingGroup(currentNodes, allGroups);
    if (!conflict) {
      let merged = currentChoices;
      for (const n of currentNodes) {
        merged = mergeExclusiveChoices(merged, n.exclusiveChoices);
      }
      variantIdx += 1;
      out.push(makeComponent(`grid:${grid}#${variantIdx}`, wired, merged, currentNodes));
      return;
    }
    for (const v of conflict.variants) {
      const pick: ExclusiveTag = { group: conflict.group, variant: v };
      const nextChoices = mergeExclusiveChoices(currentChoices, [pick]);
      const nextNodes = currentNodes.filter((n) => choicesCompatible(n.exclusiveChoices, nextChoices));
      recurse(nextNodes, nextChoices);
    }
  };
  recurse(compatible, baseChoices);
  return out;
};

const prependEmptyWiredComponents = (
  input: PowerEvaluationInput,
  byGrid: ReadonlyMap<string, readonly ResolvedNode[]>,
  components: BuiltComponent[],
): void => {
  // Empty wired grids with identical exclusive choices are indistinguishable, so keep one representative per choice key.
  const seenEmptyChoices = new Set<string>();
  for (const grid of input.powerWorld.wiredGrids) {
    if (byGrid.has(grid)) {
      continue;
    }
    const choices = input.powerWorld.wiredGridChoices?.get(grid) ?? [];
    const sig = choicesSignature(choices);
    if (seenEmptyChoices.has(sig)) {
      continue;
    }
    seenEmptyChoices.add(sig);
    components.unshift(makeComponent(`grid:~empty-wired:${sig}`, true, choices, []));
  }
};

const collectPlacedComponents = (input: PowerEvaluationInput): BuiltComponent[] => {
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
  for (const [grid, nodes] of byGrid) {
    const wired = input.powerWorld.wiredGrids.has(grid);
    const baseChoices = input.powerWorld.wiredGridChoices?.get(grid) ?? [];
    components.push(...splitGridIntoConflictFreeComponents({ grid, wired, baseChoices, nodes, allGroups }));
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

// ---- Exact joint (cables, fuel) DP across exclusive placement groups and multi-entry loot rolls ----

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

interface ExclusiveResourceSolver {
  readonly hasExclusiveSources: boolean;
  readonly resourceGroupIds: ReadonlySet<string>;
  readonly variantResourceKey: (groupId: string, variant: number) => string;
  readonly maxCablesForChoices: (chosenChoices: readonly ExclusiveTag[]) => number;
  readonly resolveSubsetLiquids: (
    chosenChoices: readonly ExclusiveTag[],
    cablesNeeded: number,
    neededLiquids: ReadonlySet<string>,
  ) => ReadonlyMap<string, number> | undefined;
}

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
        opt.liquids.some((l) => relevantLiquids.has(l.liquid) && l.volumeMicrolitres > 0) ||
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
        v.liquids.some((l) => relevantLiquids.has(l.liquid) && l.volumeMicrolitres > 0) ||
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
  for (const liq of variant.liquids) {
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
      resourceGroupIds: new Set(),
      variantResourceKey: () => '',
      maxCablesForChoices: () => input.cableCount,
      resolveSubsetLiquids: (_choices, cablesNeeded) =>
        cablesNeeded <= input.cableCount ? input.liquidVolumeMicrolitres : undefined,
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
      resourceGroupIds: analysis.choiceDependentGroups,
      variantResourceKey: analysis.variantResourceKey,
      maxCablesForChoices: () => directCables,
      resolveSubsetLiquids: (_choices, cablesNeeded) => (cablesNeeded <= directCables ? directLiquids : undefined),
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
    for (const liq of opt.liquids) {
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
    for (const liq of variant.liquids) {
      if (liq.liquid === fuelLiquid) {
        vol = addVol(vol, liq.volumeMicrolitres);
      }
    }
    const embVol = embeddedByVariant.get(`${group.id}:${vIdx}`)?.get(fuelLiquid) ?? 0;
    return embVol > 0 ? addVol(vol, embVol) : vol;
  };

  interface GroupDpQuery {
    readonly groupId: string;
    readonly chosenMap: ReadonlyMap<string, number>;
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
    const fixedKey = `${query.groupId}|${query.fuelLiquid ?? ''}|${query.cap}`;
    const cached = fixedGroupDpCache.get(fixedKey);
    if (cached) {
      return cached;
    }
    const computed = group.variants.length > 0 ? evalVariantDp(group, 0, query) : zeroCableFuelDp(query.cap);
    fixedGroupDpCache.set(fixedKey, computed);
    return computed;
  };

  const evalGroupDp = (query: GroupDpQuery): readonly number[] => {
    const group = relevantGroups.has(query.groupId) ? groups?.get(query.groupId) : undefined;
    if (!group) {
      return zeroCableFuelDp(query.cap);
    }
    if (!choiceDependentGroups.has(query.groupId)) {
      return evalFixedGroupDp(group, query);
    }
    const locked = query.chosenMap.get(query.groupId);
    if (locked !== undefined && locked >= 0 && locked < group.variants.length) {
      return evalVariantDp(group, locked, query);
    }
    const best = new Array<number>(query.cap + 1).fill(Number.NEGATIVE_INFINITY);
    for (let vIdx = 0; vIdx < group.variants.length; vIdx += 1) {
      maxArrayInto(best, evalVariantDp(group, vIdx, query));
    }
    return best;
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
  const relevantChosenMap = (
    chosenChoices: readonly ExclusiveTag[],
  ): { readonly key: string; readonly map: Map<string, number> } => {
    const filtered = chosenChoices.filter((t) => choiceDependentGroups.has(t.group));
    const map = new Map(filtered.map((t) => [t.group, t.variant]));
    const key = filtered.length === 0 ? '' : choicesSignature(filtered);
    return { key, map };
  };

  const evalVariantCables = (
    variant: PlacementChoiceGroup['variants'][number],
    chosenMap: ReadonlyMap<string, number>,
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
        sum += evalGroupCables(childId, chosenMap, budgetMemo);
      }
    }
    return sum;
  };

  const evalFixedGroupCables = (
    group: PlacementChoiceGroup,
    chosenMap: ReadonlyMap<string, number>,
    budgetMemo: Map<string, number>,
  ): number => {
    const cached = fixedGroupCablesCache.get(group.id);
    if (cached !== undefined) {
      return cached;
    }
    const computed = group.variants.length > 0 ? evalVariantCables(group.variants[0]!, chosenMap, budgetMemo) : 0;
    fixedGroupCablesCache.set(group.id, computed);
    return computed;
  };

  const evalGroupCables = (
    groupId: string,
    chosenMap: ReadonlyMap<string, number>,
    budgetMemo: Map<string, number>,
  ): number => {
    const group = relevantGroups.has(groupId) ? groups?.get(groupId) : undefined;
    if (!group) {
      return 0;
    }
    if (!choiceDependentGroups.has(groupId)) {
      return evalFixedGroupCables(group, chosenMap, budgetMemo);
    }
    const locked = chosenMap.get(groupId);
    if (locked !== undefined && locked >= 0 && locked < group.variants.length) {
      return evalVariantCables(group.variants[locked]!, chosenMap, budgetMemo);
    }
    let best = 0;
    for (const variant of group.variants) {
      best = Math.max(best, evalVariantCables(variant, chosenMap, budgetMemo));
    }
    return best;
  };

  const maxCablesForChoices = (chosenChoices: readonly ExclusiveTag[]): number => {
    const direct = input.directCableCount ?? 0;
    if (direct === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    const { key, map: chosenMap } = relevantChosenMap(chosenChoices);
    const cached = maxCablesCache.get(key);
    if (cached !== undefined) {
      return cached;
    }
    const budgetMemo = new Map<string, number>();
    let total = direct;
    for (const group of rootGroups) {
      total += evalGroupCables(group.id, chosenMap, budgetMemo);
    }
    for (const budget of rootBudgets) {
      total += maxCablesFromBudget(budget.id, budgetMemo, new Set()) * budget.initialRolls;
    }
    maxCablesCache.set(key, total);
    return total;
  };

  const solveSingleLiquid = (
    choiceKey: string,
    chosenMap: ReadonlyMap<string, number>,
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
        evalGroupDp({ groupId: group.id, chosenMap, fuelLiquid, cap: cableDeficit, budgetMemo }),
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

  const resolveNeededLiquids = (
    choiceKey: string,
    chosenMap: ReadonlyMap<string, number>,
    cableDeficit: number,
    neededLiquids: ReadonlySet<string>,
  ): ReadonlyMap<string, number> | undefined => {
    const out = new Map(directLiquids);
    for (const liquid of neededLiquids) {
      const extraFuel = solveSingleLiquid(choiceKey, chosenMap, cableDeficit, liquid);
      if (extraFuel < 0) {
        return undefined;
      }
      out.set(liquid, addVol(out.get(liquid) ?? 0, extraFuel));
    }
    return out;
  };

  const resolveSubsetLiquids = (
    chosenChoices: readonly ExclusiveTag[],
    cablesNeeded: number,
    neededLiquids: ReadonlySet<string>,
  ): ReadonlyMap<string, number> | undefined => {
    const directCables = input.directCableCount ?? 0;
    const cableDeficit = directCables === Number.POSITIVE_INFINITY ? 0 : Math.max(0, cablesNeeded - directCables);
    const { key, map: chosenMap } = relevantChosenMap(chosenChoices);
    if (neededLiquids.size > 0) {
      return resolveNeededLiquids(key, chosenMap, cableDeficit, neededLiquids);
    }
    if (cableDeficit === 0) {
      return directLiquids;
    }
    return solveSingleLiquid(key, chosenMap, cableDeficit, undefined) >= 0 ? directLiquids : undefined;
  };

  return {
    hasExclusiveSources: true,
    resourceGroupIds: choiceDependentGroups,
    variantResourceKey,
    maxCablesForChoices,
    resolveSubsetLiquids,
  };
};

// ---- Exact consumer & battery priority-run signatures (R2.5) ----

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
      return `${n.furniture}|${n.priority}|c${cRun}|b${bRun}|${n.storedShare}|${n.enabled ? 1 : 0}|${n.fuelLitres}|${n.canProduce ? 1 : 0}`;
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

const groupEquivalentHelpers = (
  helpers: readonly BuiltComponent[],
  orderMaps: PriorityOrderMaps,
  constrainedGroups: ReadonlySet<string>,
): BuiltComponent[][] => {
  const bySig = new Map<string, BuiltComponent[]>();
  for (const helper of helpers) {
    const sig = componentSignature(helper, orderMaps, constrainedGroups);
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

const craftedProvidersAsComponents = (providers: readonly ResolvedNode[]): BuiltComponent[] =>
  providers
    .filter((node) => node.socketCount > 0)
    .map((node) => makeComponent(`~crafted-comp:${node.furniture}`, false, [], [node]));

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
  readonly orderMaps: PriorityOrderMaps;
  readonly constrainedGroups: ReadonlySet<string>;
  readonly resourceSolver: ExclusiveResourceSolver;
  readonly dropped: Set<BuiltComponent>;
}): void => {
  const { groupId, buckets, orderMaps, constrainedGroups, resourceSolver, dropped } = params;
  const seenKeys = new Set<string>();
  const variants = [...buckets.keys()].sort((a, b) => a - b);
  for (const variant of variants) {
    const bucket = buckets.get(variant)!;
    const hasOtherConstrained = bucket.some((h) =>
      h.exclusiveChoices.some((t) => t.group !== groupId && constrainedGroups.has(t.group)),
    );
    if (hasOtherConstrained) {
      continue;
    }
    const sigs = bucket.map((h) => componentSignature(h, orderMaps, constrainedGroups, groupId)).sort(compareCodeUnits);
    const key = `${resourceSolver.variantResourceKey(groupId, variant)}||${sigs.join('##')}`;
    if (seenKeys.has(key)) {
      for (const h of bucket) {
        dropped.add(h);
      }
    } else {
      seenKeys.add(key);
    }
  }
};

/**
 * Exact symmetry reduction for mutually exclusive placement variants: when a choice group `G` does not appear on
 * `baseComponent`, two pure-`G` variants with identical resource signatures and identical power-component multisets
 * are isomorphic, so keeping one representative variant preserves exact cover while collapsing rotational copies.
 */
const collapseSymmetricChoiceVariants = (params: {
  readonly baseComponent: BuiltComponent;
  readonly active: readonly BuiltComponent[];
  readonly orderMaps: PriorityOrderMaps;
  readonly constrainedGroups: ReadonlySet<string>;
  readonly resourceSolver: ExclusiveResourceSolver;
}): { readonly active: BuiltComponent[]; readonly constrainedGroups: Set<string> } => {
  const { baseComponent, active, orderMaps, constrainedGroups, resourceSolver } = params;
  const baseGroups = new Set(baseComponent.exclusiveChoices.map((t) => t.group));
  const dropped = new Set<BuiltComponent>();

  for (const groupId of constrainedGroups) {
    if (baseGroups.has(groupId)) {
      continue;
    }
    const buckets = bucketHelpersByVariant(active, dropped, groupId);
    if (buckets.size >= 2) {
      dropDuplicateVariantsInGroup({ groupId, buckets, orderMaps, constrainedGroups, resourceSolver, dropped });
    }
  }

  if (dropped.size === 0) {
    return { active: [...active], constrainedGroups: new Set(constrainedGroups) };
  }
  const filtered = active.filter((h) => !dropped.has(h));
  const nextConstrained = collectConstrainedChoiceGroups([baseComponent, ...filtered], resourceSolver.resourceGroupIds);
  return { active: filtered, constrainedGroups: nextConstrained };
};

const providersNeedRelays = (providers: readonly BuiltComponent[], baseSocketCount: number): boolean => {
  let deficit = 0;
  for (const p of providers) {
    if (p.socketCount < 2) {
      deficit += 2 - p.socketCount;
    }
  }
  return deficit > baseSocketCount;
};

const splitActiveAndRelays = (
  helpers: readonly BuiltComponent[],
  baseComponent: BuiltComponent,
  craftedProviderCount: number,
): { readonly active: BuiltComponent[]; readonly relaySockets: number[] } => {
  const providers: BuiltComponent[] = [];
  const riskyRelays: BuiltComponent[] = [];
  const relaySockets: number[] = [];
  for (const helper of helpers) {
    if (!choicesCompatible(baseComponent.exclusiveChoices, helper.exclusiveChoices)) {
      continue;
    }
    if (helper.hasPowerProvider || (helper.wired && craftedProviderCount > 0)) {
      providers.push(helper);
    } else if (helper.socketCount >= 3) {
      if (helper.hasCompetingConsumer || helper.exclusiveChoices.length > 0) {
        riskyRelays.push(helper);
      } else {
        relaySockets.push(helper.socketCount);
      }
    }
  }
  if (!providersNeedRelays(providers, baseComponent.socketCount)) {
    return { active: providers, relaySockets: [] };
  }
  relaySockets.sort((a, b) => b - a);
  return { active: [...providers, ...riskyRelays], relaySockets };
};

interface TargetEvalOutcome {
  readonly cover: number;
  readonly unproven: boolean;
}

const evaluateConcreteSubset = (params: {
  readonly subset: readonly BuiltComponent[];
  readonly chosenChoices: readonly ExclusiveTag[];
  readonly cablesNeeded: number;
  readonly target: ResolvedNode;
  readonly extraTargetInBase: boolean;
  readonly craftedProviders: readonly ResolvedNode[];
  readonly segments: readonly PhaseSegment[];
  readonly resourceSolver: ExclusiveResourceSolver;
}): number => {
  const { subset, chosenChoices, cablesNeeded, target, extraTargetInBase, craftedProviders, segments, resourceSolver } =
    params;
  if (!subsetHasSupply(subset, craftedProviders.length)) {
    return 0;
  }
  const nodes = collectSubsetNodes(subset, target, extraTargetInBase, craftedProviders);
  const liquids = resourceSolver.resolveSubsetLiquids(chosenChoices, cablesNeeded, collectNeededLiquids(nodes));
  if (!liquids) {
    return 0;
  }
  return componentServeCoverSeconds(nodes, target, segments, liquids);
};

interface StreamingSearchParams {
  readonly baseComponent: BuiltComponent;
  readonly groups: readonly (readonly BuiltComponent[])[];
  readonly constrainedGroups: ReadonlySet<string>;
  readonly relaySockets: readonly number[];
  readonly maxCables: number;
  readonly target: ResolvedNode;
  readonly extraTargetInBase: boolean;
  readonly craftedProviders: readonly ResolvedNode[];
  readonly segments: readonly PhaseSegment[];
  readonly resourceSolver: ExclusiveResourceSolver;
  readonly initialBest: number;
}

const buildGroupPruningTables = (
  groups: readonly (readonly BuiltComponent[])[],
  craftedProviderCount: number,
): {
  readonly suffixHasSupply: boolean[];
  readonly suffixMaxSingleSockets: number[];
  readonly suffixTotalCount: number[];
} => {
  const n = groups.length;
  const suffixHasSupply = new Array<boolean>(n + 1).fill(false);
  const suffixMaxSingleSockets = new Array<number>(n + 1).fill(0);
  const suffixTotalCount = new Array<number>(n + 1).fill(0);
  for (let i = n - 1; i >= 0; i -= 1) {
    const rep = groups[i]![0]!;
    const hasSupply = rep.hasPowerProvider || (rep.wired && craftedProviderCount > 0);
    suffixHasSupply[i] = hasSupply || suffixHasSupply[i + 1]!;
    suffixMaxSingleSockets[i] = Math.max(rep.socketCount, suffixMaxSingleSockets[i + 1]!);
    suffixTotalCount[i] = groups[i]!.length + suffixTotalCount[i + 1]!;
  }
  return { suffixHasSupply, suffixMaxSingleSockets, suffixTotalCount };
};

/**
 * Exact streaming iterative-cardinality DFS ordered by descending peak provider output with sound pruning
 * (choice compatibility, socket-degree upper bound, supply existence) and immediate `Infinity` short-circuit.
 * Never silently falls back to an incomplete greedy prefix: hitting `MAX_POWER_SUBSETS` with `best < Infinity`
 * returns `unproven: true`.
 */
const searchCabledHelperSubsets = (params: StreamingSearchParams): TargetEvalOutcome => {
  const {
    baseComponent,
    groups,
    constrainedGroups,
    relaySockets,
    maxCables,
    target,
    extraTargetInBase,
    craftedProviders,
    segments,
    resourceSolver,
  } = params;
  let best = params.initialBest;
  if (maxCables <= 0 || baseComponent.socketCount <= 0 || groups.length === 0) {
    return { cover: best, unproven: false };
  }
  const { suffixHasSupply, suffixMaxSingleSockets, suffixTotalCount } = buildGroupPruningTables(
    groups,
    craftedProviders.length,
  );
  const maxExtra = Math.min(maxCables, suffixTotalCount[0]!);
  const baseHasSupply = subsetHasSupply([baseComponent], craftedProviders.length);
  const chosen: BuiltComponent[] = [baseComponent];
  let evaluatedSubsets = 0;
  let exhausted = false;

  interface SubsetDfsState {
    readonly groupIdx: number;
    readonly extraSoFar: number;
    readonly sumSockets: number;
    readonly hasSupply: boolean;
    readonly currentChoices: readonly ExclusiveTag[];
  }

  for (let targetExtra = 1; targetExtra <= maxExtra && !exhausted; targetExtra += 1) {
    const finishSubset = (state: SubsetDfsState): boolean => {
      if (!state.hasSupply) {
        return false;
      }
      const cablesNeeded = minCablesWithRelays(targetExtra, state.sumSockets, maxCables, relaySockets);
      if (cablesNeeded === Number.POSITIVE_INFINITY) {
        return false;
      }
      evaluatedSubsets += 1;
      const cover = evaluateConcreteSubset({
        subset: chosen,
        chosenChoices: state.currentChoices,
        cablesNeeded,
        target,
        extraTargetInBase,
        craftedProviders,
        segments,
        resourceSolver,
      });
      if (cover === Number.POSITIVE_INFINITY) {
        best = Number.POSITIVE_INFINITY;
        return true;
      }
      if (cover > best) {
        best = cover;
      }
      if (evaluatedSubsets >= MAX_POWER_SUBSETS) {
        exhausted = true;
        return true;
      }
      return false;
    };

    const canReachTarget = (state: SubsetDfsState, rem: number): boolean => {
      if (state.groupIdx >= groups.length || suffixTotalCount[state.groupIdx]! < rem) {
        return false;
      }
      if (!(state.hasSupply || suffixHasSupply[state.groupIdx]!)) {
        return false;
      }
      const maxPossibleSockets = state.sumSockets + rem * suffixMaxSingleSockets[state.groupIdx]!;
      return minCablesWithRelays(targetExtra, maxPossibleSockets, maxCables, relaySockets) !== Number.POSITIVE_INFINITY;
    };

    const tryTakeGroup = (state: SubsetDfsState, rem: number): boolean => {
      const group = groups[state.groupIdx]!;
      const rep = group[0]!;
      const repChoices = rep.exclusiveChoices.filter((t) => constrainedGroups.has(t.group));
      if (!choicesCompatible(state.currentChoices, repChoices)) {
        return false;
      }
      const nextChoices = mergeExclusiveChoices(state.currentChoices, repChoices);
      const repHasSupply = state.hasSupply || rep.hasPowerProvider || (rep.wired && craftedProviders.length > 0);
      const maxTake = Math.min(group.length, rem);
      let addedSockets = state.sumSockets;
      for (let take = 1; take <= maxTake; take += 1) {
        chosen.push(group[take - 1]!);
        addedSockets += group[take - 1]!.socketCount;
        const nextState: SubsetDfsState = {
          groupIdx: state.groupIdx + 1,
          extraSoFar: state.extraSoFar + take,
          sumSockets: addedSockets,
          hasSupply: repHasSupply,
          currentChoices: nextChoices,
        };
        if (dfs(nextState)) {
          chosen.length -= take;
          return true;
        }
      }
      chosen.length -= maxTake;
      return false;
    };

    const dfs = (state: SubsetDfsState): boolean => {
      const rem = targetExtra - state.extraSoFar;
      if (rem === 0) {
        return finishSubset(state);
      }
      if (!canReachTarget(state, rem)) {
        return false;
      }
      // Explore taking 1..maxTake first (groups are ordered by descending peak provider output).
      if (tryTakeGroup(state, rem)) {
        return true;
      }
      return dfs({ ...state, groupIdx: state.groupIdx + 1 });
    };

    const initialState: SubsetDfsState = {
      groupIdx: 0,
      extraSoFar: 0,
      sumSockets: baseComponent.socketCount,
      hasSupply: baseHasSupply,
      currentChoices: baseComponent.exclusiveChoices.filter((t) => constrainedGroups.has(t.group)),
    };
    if (dfs(initialState) && best === Number.POSITIVE_INFINITY) {
      return { cover: Number.POSITIVE_INFINITY, unproven: false };
    }
  }
  return { cover: best, unproven: exhausted && best < Number.POSITIVE_INFINITY };
};

const evaluateTargetInSubsets = (params: {
  readonly baseComponent: BuiltComponent;
  readonly target: ResolvedNode;
  readonly extraTargetInBase: boolean;
  readonly allHelpers: readonly BuiltComponent[];
  readonly orderMaps: PriorityOrderMaps;
  readonly craftedProviders: readonly ResolvedNode[];
  readonly segments: readonly PhaseSegment[];
  readonly resourceSolver: ExclusiveResourceSolver;
}): TargetEvalOutcome => {
  const {
    baseComponent,
    target,
    extraTargetInBase,
    allHelpers,
    orderMaps,
    craftedProviders,
    segments,
    resourceSolver,
  } = params;
  const best = evaluateConcreteSubset({
    subset: [baseComponent],
    chosenChoices: baseComponent.exclusiveChoices,
    cablesNeeded: 0,
    target,
    extraTargetInBase,
    craftedProviders,
    segments,
    resourceSolver,
  });
  if (best === Number.POSITIVE_INFINITY) {
    return { cover: Number.POSITIVE_INFINITY, unproven: false };
  }
  const { active: rawActive, relaySockets } = splitActiveAndRelays(allHelpers, baseComponent, craftedProviders.length);
  if (
    !(subsetHasSupply([baseComponent], craftedProviders.length) || subsetHasSupply(rawActive, craftedProviders.length))
  ) {
    return { cover: best, unproven: false };
  }
  const maxCables = resourceSolver.maxCablesForChoices(baseComponent.exclusiveChoices);
  const initialConstrained = collectConstrainedChoiceGroups(
    [baseComponent, ...rawActive],
    resourceSolver.resourceGroupIds,
  );
  const { active, constrainedGroups } = collapseSymmetricChoiceVariants({
    baseComponent,
    active: rawActive,
    orderMaps,
    constrainedGroups: initialConstrained,
    resourceSolver,
  });
  const groups = groupEquivalentHelpers(active, orderMaps, constrainedGroups);
  return searchCabledHelperSubsets({
    baseComponent,
    groups,
    constrainedGroups,
    relaySockets,
    maxCables,
    target,
    extraTargetInBase,
    craftedProviders,
    segments,
    resourceSolver,
    initialBest: best,
  });
};

interface PowerEvalContext {
  readonly input: PowerEvaluationInput;
  readonly segments: readonly PhaseSegment[];
  readonly placedComponents: readonly BuiltComponent[];
  readonly usefulPlacedHelpers: readonly BuiltComponent[];
  readonly craftedProviders: readonly ResolvedNode[];
  readonly craftedSocketHelpers: readonly BuiltComponent[];
  readonly resourceSolver: ExclusiveResourceSolver;
}

const bestCraftedTargetCover = (
  ctx: PowerEvalContext,
  furnitureId: string,
  target: ResolvedNode,
  initialBest: number,
): TargetEvalOutcome => {
  let best = initialBest;
  let unproven = false;
  if (best === Number.POSITIVE_INFINITY) {
    return { cover: Number.POSITIVE_INFINITY, unproven: false };
  }
  const orderMaps = buildPriorityOrderMaps([...ctx.placedComponents, ...ctx.craftedSocketHelpers], target);
  const constrainedGroups = collectConstrainedChoiceGroups(
    [...ctx.placedComponents, ...ctx.craftedSocketHelpers],
    ctx.resourceSolver.resourceGroupIds,
  );
  const seenWiredSignatures = new Set<string>();
  for (const component of ctx.placedComponents) {
    if (!component.wired) {
      continue;
    }
    const sig = componentSignature(component, orderMaps, constrainedGroups);
    if (seenWiredSignatures.has(sig)) {
      continue;
    }
    seenWiredSignatures.add(sig);
    const augmented: BuiltComponent = { ...component, socketCount: component.socketCount + target.socketCount };
    const helpers = [...ctx.usefulPlacedHelpers.filter((other) => other !== component), ...ctx.craftedSocketHelpers];
    const outcome = evaluateTargetInSubsets({
      baseComponent: augmented,
      target,
      extraTargetInBase: true,
      allHelpers: helpers,
      orderMaps,
      craftedProviders: ctx.craftedProviders,
      segments: ctx.segments,
      resourceSolver: ctx.resourceSolver,
    });
    if (outcome.cover === Number.POSITIVE_INFINITY) {
      return { cover: Number.POSITIVE_INFINITY, unproven: false };
    }
    best = Math.max(best, outcome.cover);
    unproven = unproven || outcome.unproven;
  }
  if (target.socketCount > 0 && ctx.resourceSolver.maxCablesForChoices([]) > 0) {
    const solo = makeComponent(`~crafted-solo:${furnitureId}`, false, [], []);
    solo.socketCount = target.socketCount;
    const outcome = evaluateTargetInSubsets({
      baseComponent: solo,
      target,
      extraTargetInBase: true,
      allHelpers: [...ctx.usefulPlacedHelpers, ...ctx.craftedSocketHelpers],
      orderMaps,
      craftedProviders: ctx.craftedProviders,
      segments: ctx.segments,
      resourceSolver: ctx.resourceSolver,
    });
    if (outcome.cover === Number.POSITIVE_INFINITY) {
      return { cover: Number.POSITIVE_INFINITY, unproven: false };
    }
    best = Math.max(best, outcome.cover);
    unproven = unproven || outcome.unproven;
  }
  return { cover: best, unproven };
};

const placedTargetDedupKey = (params: {
  readonly target: ResolvedNode;
  readonly component: BuiltComponent;
  readonly inUseful: boolean;
  readonly orderMaps: PriorityOrderMaps;
  readonly constrained: ReadonlySet<string>;
}): string => {
  const { target, component, inUseful, orderMaps, constrained } = params;
  const targetSig = `${target.furniture}|${target.priority}|${target.storedShare}|${target.enabled ? 1 : 0}|${target.fuelLitres}|${target.canProduce ? 1 : 0}|${target.socketCount}`;
  return `${targetSig}||${inUseful ? 1 : 0}||${componentSignature(component, orderMaps, constrained)}`;
};

const evaluateComponentTargets = (params: {
  readonly ctx: PowerEvalContext;
  readonly component: BuiltComponent;
  readonly targets: readonly ResolvedNode[];
  readonly inUseful: boolean;
  readonly seenTargetKeys: Set<string>;
  readonly maxCoverGameSecondsByFurniture: ReadonlyMap<string, number>;
  readonly recordOutcome: (node: ResolvedNode, outcome: TargetEvalOutcome) => void;
}): void => {
  const { ctx, component, targets, inUseful, seenTargetKeys, maxCoverGameSecondsByFurniture, recordOutcome } = params;
  const helpers = inUseful
    ? [...ctx.usefulPlacedHelpers.filter((other) => other !== component), ...ctx.craftedSocketHelpers]
    : [...ctx.usefulPlacedHelpers, ...ctx.craftedSocketHelpers];
  const dedupConstrained = collectConstrainedChoiceGroups([component, ...helpers], ctx.resourceSolver.resourceGroupIds);
  for (const target of targets) {
    if (maxCoverGameSecondsByFurniture.get(target.furniture) === Number.POSITIVE_INFINITY) {
      continue;
    }
    const orderMaps = buildPriorityOrderMaps([component, ...helpers], target);
    const dedupKey = placedTargetDedupKey({
      target,
      component,
      inUseful,
      orderMaps,
      constrained: dedupConstrained,
    });
    if (seenTargetKeys.has(dedupKey)) {
      continue;
    }
    seenTargetKeys.add(dedupKey);
    const outcome = evaluateTargetInSubsets({
      baseComponent: component,
      target,
      extraTargetInBase: false,
      allHelpers: helpers,
      orderMaps,
      craftedProviders: ctx.craftedProviders,
      segments: ctx.segments,
      resourceSolver: ctx.resourceSolver,
    });
    recordOutcome(target, outcome);
  }
};

const evaluatePlacedTargets = (
  ctx: PowerEvalContext,
  maxCoverGameSecondsByFurniture: ReadonlyMap<string, number>,
  recordOutcome: (node: ResolvedNode, outcome: TargetEvalOutcome) => void,
): void => {
  const usefulPlacedSet = new Set(ctx.usefulPlacedHelpers);
  const seenTargetKeys = new Set<string>();
  for (const component of ctx.placedComponents) {
    const targets = component.nodes.filter((node) => node.isMachine || node.isCharger);
    if (targets.length === 0) {
      continue;
    }
    evaluateComponentTargets({
      ctx,
      component,
      targets,
      inUseful: usefulPlacedSet.has(component),
      seenTargetKeys,
      maxCoverGameSecondsByFurniture,
      recordOutcome,
    });
  }
};

const evaluateCraftedTargets = (
  ctx: PowerEvalContext,
  maxCoverGameSecondsByFurniture: ReadonlyMap<string, number>,
  recordOutcome: (node: ResolvedNode, outcome: TargetEvalOutcome) => void,
): void => {
  for (const furnitureId of ctx.input.craftableEntities) {
    const currentBest = maxCoverGameSecondsByFurniture.get(furnitureId) ?? 0;
    if (currentBest === Number.POSITIVE_INFINITY) {
      continue;
    }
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

export const evaluatePowerState = (input: PowerEvaluationInput): PowerEvaluation => {
  const operationalMachines = new Set<string>();
  const operationalChargers = new Set<string>();
  const maxCoverGameSecondsByFurniture = new Map<string, number>();
  const unprovenTargets = new Set<string>();

  const recordOutcome = (node: ResolvedNode, outcome: TargetEvalOutcome) => {
    if (outcome.cover > 0) {
      const next = Math.max(maxCoverGameSecondsByFurniture.get(node.furniture) ?? 0, outcome.cover);
      maxCoverGameSecondsByFurniture.set(node.furniture, next);
      if (node.isMachine) {
        operationalMachines.add(node.furniture);
      }
      if (node.isCharger) {
        operationalChargers.add(node.furniture);
      }
      if (next === Number.POSITIVE_INFINITY) {
        unprovenTargets.delete(node.furniture);
      }
    }
    if (outcome.unproven && maxCoverGameSecondsByFurniture.get(node.furniture) !== Number.POSITIVE_INFINITY) {
      unprovenTargets.add(node.furniture);
    }
  };

  const placedComponents = collectPlacedComponents(input);
  const craftedProviders = collectCraftedPowerProviders(input);
  const resourceSolver = buildExclusiveResourceSolver(input);
  const ctx: PowerEvalContext = {
    input,
    segments: buildPhaseSegments(input.registry.dayCycle),
    placedComponents,
    usefulPlacedHelpers: placedComponents.filter(
      (comp) =>
        comp.socketCount > 0 &&
        (comp.hasPowerProvider || (comp.wired && craftedProviders.length > 0) || comp.socketCount >= 3),
    ),
    craftedProviders,
    craftedSocketHelpers: craftedProvidersAsComponents(craftedProviders),
    resourceSolver,
  };

  evaluatePlacedTargets(ctx, maxCoverGameSecondsByFurniture, recordOutcome);
  evaluateCraftedTargets(ctx, maxCoverGameSecondsByFurniture, recordOutcome);

  return { operationalMachines, operationalChargers, maxCoverGameSecondsByFurniture, unprovenTargets };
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
  if (coverGameSeconds <= 0) {
    return 0;
  }
  const furniture = registry.furniture.get(chargerFurnitureId);
  const item = registry.items.get(itemId);
  if (!(furniture?.charger && furniture.power && item?.consumable?.rechargeable)) {
    return 0;
  }
  if (coverGameSeconds === Number.POSITIVE_INFINITY) {
    return item.consumable.capacity;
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
      (entry) => entry.level >= level && reachableItems.has(entry.item),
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
