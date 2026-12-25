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
import type { StaticReachabilityIndex } from './reachabilityIndex.ts';
import { SKILL_LEVEL_MIN } from './skillLevels.ts';

const EPSILON = 1e-9;
const MAX_SOLAR_CYCLES = 200;
const MICROLITRES_PER_LITRE = 1_000_000;

export interface StaticPowerNode {
  readonly id: string;
  readonly furniture: string;
  /** Undefined when the placement is unwired (`wired === false`) or the device is `cableOnly`. */
  readonly grid: string | undefined;
  readonly storedShare: number;
  readonly enabledOverride?: boolean | undefined;
  readonly fromCrafted?: true | undefined;
}

export interface PowerWorldSummary {
  readonly nodes: readonly StaticPowerNode[];
  /** Grids with at least one wired placement box that a piece built in play can join. */
  readonly wiredGrids: ReadonlySet<string>;
}

export interface PowerEvaluationInput {
  readonly registry: Registry;
  readonly index: StaticReachabilityIndex;
  readonly powerWorld: PowerWorldSummary;
  readonly craftableEntities: ReadonlySet<string>;
  readonly reachableItems: ReadonlySet<string>;
  readonly soleHousingSource?: ReadonlyMap<string, string> | undefined;
  readonly filledLiquids: ReadonlySet<string>;
  /** Total accessible volume in microlitres per liquid (`Infinity` when replenishing). */
  readonly liquidVolumeMicrolitres: ReadonlyMap<string, number>;
  readonly skills: ReadonlyMap<string, number>;
  readonly canMeetQualities: (qualities: Readonly<Record<string, number>>) => boolean;
  /** Total reachable cable items (`Infinity` when craftable or replenishing). */
  readonly cableCount: number;
}

export interface PowerEvaluation {
  /** Machine furniture types that `PowerNetwork.wouldServe` admits on a live component. */
  readonly operationalMachines: ReadonlySet<string>;
  /** Charger furniture types that `PowerNetwork.wouldServe` admits on a live component. */
  readonly operationalChargers: ReadonlySet<string>;
  /** Maximum continuous game-second cover per served consumer furniture type (`Infinity` only if self-sustaining). */
  readonly maxCoverGameSecondsByFurniture: ReadonlyMap<string, number>;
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
}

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
  let canProduce = false;
  if (device.kind === 'inexhaustible' || device.kind === 'solar') {
    canProduce = sourceRequirementsMet(input, node.furniture);
  } else if (device.kind === 'generator') {
    const sharedVol = device.tank ? (input.liquidVolumeMicrolitres.get(device.tank.liquid) ?? 0) : 0;
    const hasFuel = fuelLitres > 0 || (device.tank !== undefined && sharedVol > 0);
    canProduce = hasFuel && sourceRequirementsMet(input, node.furniture);
  }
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
    canProduce,
  };
};

const comparePriority = (a: ResolvedNode, b: ResolvedNode): number =>
  a.priority - b.priority || compareCodeUnits(a.id, b.id);

const isCompetingConsumer = (node: ResolvedNode, targetId: string): boolean =>
  node.device.kind === 'consumer' && node.id !== targetId && !node.isMachine && !node.isCharger && node.enabled;

const runAdmission = (
  sortedConsumers: readonly ResolvedNode[],
  supplyWatts: number,
  hasStorage: boolean,
  asks: (node: ResolvedNode) => boolean,
): { readonly served: Set<string>; readonly remainingWatts: number } => {
  let remainingWatts = supplyWatts;
  const served = new Set<string>();
  for (const node of sortedConsumers) {
    if (!asks(node) || node.device.kind !== 'consumer') {
      continue;
    }
    const { demandWatts } = node.device;
    if (demandWatts <= remainingWatts || hasStorage) {
      remainingWatts -= demandWatts;
      served.add(node.id);
    }
  }
  return { served, remainingWatts };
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

const initComponentSimState = (
  componentNodes: readonly ResolvedNode[],
  targetId: string,
  liquidVolumeMicrolitres: ReadonlyMap<string, number>,
): ComponentSimState => {
  const sorted = [...componentNodes].sort(comparePriority);
  let inexhaustibleWatts = 0;
  const solarNodes: Extract<PowerDeviceDef, { kind: 'solar' }>[] = [];
  const generators: GeneratorSim[] = [];
  const sharedFuelLitres = new Map<string, number>();
  const batteries: BatterySim[] = [];
  const consumers: ResolvedNode[] = [];

  for (const node of sorted) {
    if (node.id === targetId || isCompetingConsumer(node, targetId)) {
      consumers.push(node);
    }
    if (node.device.kind === 'battery') {
      batteries.push({
        capacityWh: node.device.capacityWh,
        chargeEfficiency: node.device.chargeEfficiency,
        dischargeEfficiency: node.device.dischargeEfficiency,
        storedWh: node.device.capacityWh * Math.max(0, Math.min(1, node.storedShare)),
      });
    } else if (node.canProduce && node.device.kind === 'inexhaustible') {
      inexhaustibleWatts += node.device.outputWatts;
    } else if (node.canProduce && node.device.kind === 'solar') {
      solarNodes.push(node.device);
    } else if (node.canProduce && node.device.kind === 'generator') {
      addGeneratorToSim(node, node.device, liquidVolumeMicrolitres, { generators, sharedFuelLitres });
    }
  }

  const hasVaryingSolar = solarNodes.some((solar) => {
    const base = solar.outputWatts[DAY_PHASES[0]];
    return DAY_PHASES.some((phase) => solar.outputWatts[phase] !== base);
  });

  return {
    inexhaustibleWatts,
    solarNodes,
    generators,
    sharedFuelLitres,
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

const runOneIdleSolarCycle = (
  sim: ComponentSimState,
  targetId: string,
  segments: readonly PhaseSegment[],
  startIdx: number,
): void => {
  for (let offset = 0; offset < segments.length; offset += 1) {
    const seg = segments[(startIdx + offset) % segments.length]!;
    const supply = sim.inexhaustibleWatts + solarWattsAt(sim.solarNodes, seg.phase);
    const hasStorage = totalStoredWh(sim.batteries) > EPSILON;
    const idle = runAdmission(sim.consumers, supply, hasStorage, (n) => n.id !== targetId);
    integrateBatteriesOver(sim.batteries, idle.remainingWatts, seg.durationGameSeconds);
  }
};

const applyFreeIdlePrecharge = (
  sim: ComponentSimState,
  targetId: string,
  segments: readonly PhaseSegment[],
  startIdx: number,
): void => {
  if (sim.batteries.length === 0) {
    return;
  }
  const idleInex = runAdmission(sim.consumers, sim.inexhaustibleWatts, false, (n) => n.id !== targetId);
  if (idleInex.remainingWatts > EPSILON) {
    for (const bat of sim.batteries) {
      bat.storedWh = bat.capacityWh;
    }
    return;
  }
  if (sim.solarNodes.length === 0) {
    return;
  }
  for (let cycle = 0; cycle < 2; cycle += 1) {
    const beforeTotal = totalStoredWh(sim.batteries);
    runOneIdleSolarCycle(sim, targetId, segments, startIdx);
    if (totalStoredWh(sim.batteries) > beforeTotal + EPSILON) {
      for (const bat of sim.batteries) {
        bat.storedWh = bat.capacityWh;
      }
      runOneIdleSolarCycle(sim, targetId, segments, startIdx);
      return;
    }
  }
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

const stepBatteryDischarge = (batteries: readonly BatterySim[], netWatts: number, remainingSeconds: number): number => {
  const bat = batteries.find((b) => b.storedWh > EPSILON);
  if (!bat) {
    return 0;
  }
  const rateWhPerSec = -netWatts / bat.dischargeEfficiency / 3600;
  const timeToEmpty = bat.storedWh / rateWhPerSec;
  if (timeToEmpty <= remainingSeconds + EPSILON) {
    bat.storedWh = 0;
    return remainingSeconds - timeToEmpty;
  }
  bat.storedWh = Math.max(0, bat.storedWh - rateWhPerSec * remainingSeconds);
  return 0;
};

const integrateBatteriesOver = (batteries: readonly BatterySim[], netWatts: number, seconds: number): boolean => {
  let hitCeiling = false;
  let remainingSeconds = seconds;
  while (remainingSeconds > EPSILON && Math.abs(netWatts) > EPSILON) {
    if (netWatts > 0) {
      const step = stepBatteryCharge(batteries, netWatts, remainingSeconds);
      remainingSeconds = step.nextRemaining;
      hitCeiling = hitCeiling || step.hitCeiling;
    } else {
      remainingSeconds = stepBatteryDischarge(batteries, netWatts, remainingSeconds);
    }
  }
  return hitCeiling;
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
  const withTarget = runAdmission(sim.consumers, supply, hasStorage, () => true);
  if (!withTarget.served.has(targetId)) {
    return { ok: false, netWatts: 0 };
  }
  if (checkNoPreemption) {
    const baseline = runAdmission(sim.consumers, supply, hasStorage, (n) => n.id !== targetId);
    for (const otherId of baseline.served) {
      if (!withTarget.served.has(otherId)) {
        return { ok: false, netWatts: 0 };
      }
    }
  }
  if (withTarget.remainingWatts < -EPSILON && !hasStorage) {
    return { ok: false, netWatts: 0 };
  }
  return { ok: true, netWatts: withTarget.remainingWatts };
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
  readonly totalBatWh: number;
}

const takeCycleSnapshot = (sim: ComponentSimState): CycleSnapshot => ({
  genFuels: sim.generators.map((g) => g.ownFuelLitres),
  sharedFuels: new Map(sim.sharedFuelLitres),
  totalBatWh: totalStoredWh(sim.batteries),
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

const tryFastForwardCycle = (
  sim: ComponentSimState,
  before: CycleSnapshot,
  hitCeiling: boolean,
): { readonly infinite: boolean; readonly addedGameSeconds: number } => {
  const { fuelDropped, maxSafeCycles } = findSafeFuelCycles(sim, before);
  const batDrop = before.totalBatWh - totalStoredWh(sim.batteries);
  if (!fuelDropped && batDrop <= EPSILON) {
    return { infinite: true, addedGameSeconds: 0 };
  }
  if (fuelDropped && Math.abs(batDrop) <= EPSILON && maxSafeCycles >= 1 && Number.isFinite(maxSafeCycles)) {
    applySafeFuelCycles(sim, before, maxSafeCycles);
    return { infinite: false, addedGameSeconds: maxSafeCycles * SECONDS_PER_DAY };
  }
  if (!(fuelDropped || hitCeiling) && batDrop > EPSILON && sim.batteries.length === 1) {
    const bat = sim.batteries[0]!;
    const safeBatCycles = Math.floor((bat.storedWh - EPSILON) / batDrop);
    if (safeBatCycles >= 1) {
      bat.storedWh = Math.max(0, bat.storedWh - batDrop * safeBatCycles);
      return { infinite: false, addedGameSeconds: safeBatCycles * SECONDS_PER_DAY };
    }
  }
  return { infinite: false, addedGameSeconds: 0 };
};

const advanceSolarSegment = (
  sim: ComponentSimState,
  targetId: string,
  seg: PhaseSegment,
  startElapsedGameSeconds: number,
): { readonly elapsedGameSeconds: number; readonly stopped: boolean; readonly hitCeiling: boolean } => {
  let elapsedGameSeconds = startElapsedGameSeconds;
  let segRemaining = seg.durationGameSeconds;
  let hitCeiling = false;
  while (segRemaining > EPSILON) {
    const served = checkTargetServedAtInstant(sim, targetId, seg.phase, elapsedGameSeconds === 0);
    if (!served.ok) {
      return { elapsedGameSeconds, stopped: true, hitCeiling };
    }
    const step = computeStepLimit(sim, served.netWatts, segRemaining);
    if (step.dt <= EPSILON) {
      return { elapsedGameSeconds, stopped: true, hitCeiling };
    }
    hitCeiling = applyStepDelta(sim, step, served.netWatts) || hitCeiling;
    elapsedGameSeconds += step.dt;
    segRemaining -= step.dt;
  }
  return { elapsedGameSeconds, stopped: false, hitCeiling };
};

const simulateSolarCoverFrom = (
  base: ComponentSimState,
  targetId: string,
  segments: readonly PhaseSegment[],
  startIdx: number,
): number => {
  const sim = cloneSimState(base);
  applyFreeIdlePrecharge(sim, targetId, segments, startIdx);

  let elapsedGameSeconds = 0;
  for (let cycle = 0; cycle < MAX_SOLAR_CYCLES; cycle += 1) {
    const beforeCycle = takeCycleSnapshot(sim);
    let hitCeiling = false;
    for (let offset = 0; offset < segments.length; offset += 1) {
      const seg = segments[(startIdx + offset) % segments.length]!;
      const {
        elapsedGameSeconds: nextElapsed,
        hitCeiling: segCeiling,
        stopped,
      } = advanceSolarSegment(sim, targetId, seg, elapsedGameSeconds);
      elapsedGameSeconds = nextElapsed;
      hitCeiling = hitCeiling || segCeiling;
      if (stopped) {
        return elapsedGameSeconds;
      }
    }
    const fast = tryFastForwardCycle(sim, beforeCycle, hitCeiling);
    if (fast.infinite) {
      return Number.POSITIVE_INFINITY;
    }
    elapsedGameSeconds += fast.addedGameSeconds;
  }
  return elapsedGameSeconds;
};

/**
 * When a component has finite generator fuel and an under-charged battery while target demand exceeds generator
 * output, simulate optimal idle precharging from the generator before starting `target`.
 */
const simulateConstantWithGeneratorPrecharge = (base: ComponentSimState, targetId: string): number => {
  const direct = simulateConstantPhaseCover(cloneSimState(base), targetId);
  if (direct === Number.POSITIVE_INFINITY || base.batteries.length === 0 || base.generators.length === 0) {
    return direct;
  }
  const supply = activeSupplyWatts(base, 'day');
  const idle = runAdmission(base.consumers, supply, false, (n) => n.id !== targetId);
  const withTarget = runAdmission(base.consumers, supply, true, () => true);
  if (idle.remainingWatts <= EPSILON || withTarget.remainingWatts >= -EPSILON) {
    return direct;
  }
  const sim = cloneSimState(base);
  const roomWh = totalCapacityWh(sim.batteries) - totalStoredWh(sim.batteries);
  if (roomWh <= EPSILON) {
    return direct;
  }
  // Estimate total finite generator duration and solve for precharge time balancing precharge vs discharge.
  const avgChargeEff = sim.batteries[0]!.chargeEfficiency;
  const avgDischargeEff = sim.batteries[0]!.dischargeEfficiency;
  const deficitWatts = -withTarget.remainingWatts;
  const idleStep = computeStepLimit(sim, idle.remainingWatts, Number.POSITIVE_INFINITY);
  if (idleStep.dt <= EPSILON) {
    return direct;
  }
  const tGen = idleStep.dt;
  const b0 = totalStoredWh(sim.batteries);
  const idealPrecharge =
    tGen === Number.POSITIVE_INFINITY
      ? (roomWh * 3600) / (idle.remainingWatts * avgChargeEff)
      : (tGen * (deficitWatts / avgDischargeEff) - b0 * 3600) /
        (idle.remainingWatts * avgChargeEff + deficitWatts / avgDischargeEff);
  const prechargeSeconds = Math.max(0, Math.min(tGen, idealPrecharge));
  if (prechargeSeconds <= EPSILON) {
    return direct;
  }
  // Execute the real idle precharge burning generator fuel and charging battery.
  let remaining = prechargeSeconds;
  for (let iter = 0; iter < 64 && remaining > EPSILON; iter += 1) {
    const curSupply = activeSupplyWatts(sim, 'day');
    const curIdle = runAdmission(sim.consumers, curSupply, false, (n) => n.id !== targetId);
    if (curIdle.remainingWatts <= EPSILON) {
      break;
    }
    const step = computeStepLimit(sim, curIdle.remainingWatts, remaining);
    if (step.dt <= EPSILON) {
      break;
    }
    applyStepDelta(sim, step, curIdle.remainingWatts);
    remaining -= step.dt;
  }
  return Math.max(direct, simulateConstantPhaseCover(sim, targetId));
};

/**
 * Evaluates exact `PowerNetwork.wouldServe` + fuel/battery/phase-bounded continuous service duration (in game seconds)
 * for `target` on `componentNodes`. Returns `Infinity` ONLY when the component is self-sustaining across all phases
 * without exhausting finite fuel or battery energy.
 */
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

interface BuiltComponent {
  readonly id: string;
  readonly nodes: ResolvedNode[];
  readonly wired: boolean;
  socketCount: number;
  hasPowerProvider: boolean;
  hasCompetingConsumer: boolean;
}

const isPowerProviderKind = (kind: PowerDeviceDef['kind']): boolean =>
  kind === 'generator' || kind === 'solar' || kind === 'inexhaustible' || kind === 'battery';

const addNodeToComponent = (component: BuiltComponent, resolved: ResolvedNode): void => {
  component.nodes.push(resolved);
  component.socketCount += resolved.socketCount;
  if (isPowerProviderKind(resolved.device.kind)) {
    component.hasPowerProvider = true;
  }
  if (resolved.device.kind === 'consumer' && !resolved.isMachine && !resolved.isCharger && resolved.enabled) {
    component.hasCompetingConsumer = true;
  }
};

const collectPlacedComponents = (input: PowerEvaluationInput): BuiltComponent[] => {
  const byKey = new Map<string, BuiltComponent>();
  let singletonCounter = 0;
  for (const node of input.powerWorld.nodes) {
    const resolved = resolveNode(node, input);
    if (!resolved) {
      continue;
    }
    let key: string;
    if (node.grid === undefined) {
      singletonCounter += 1;
      key = `solo:${singletonCounter}`;
    } else {
      key = `grid:${node.grid}`;
    }
    let component = byKey.get(key);
    if (!component) {
      component = {
        id: key,
        nodes: [],
        wired: node.grid !== undefined && input.powerWorld.wiredGrids.has(node.grid),
        socketCount: 0,
        hasPowerProvider: false,
        hasCompetingConsumer: false,
      };
      byKey.set(key, component);
    }
    addNodeToComponent(component, resolved);
  }
  const components = [...byKey.values()];
  // All empty wired grids are indistinguishable (zero nodes, zero sockets, wired=true), so one representative suffices.
  const hasEmptyWired = [...input.powerWorld.wiredGrids].some((grid) => !byKey.has(`grid:${grid}`));
  if (hasEmptyWired) {
    components.unshift({
      id: 'grid:~empty-wired',
      nodes: [],
      wired: true,
      socketCount: 0,
      hasPowerProvider: false,
      hasCompetingConsumer: false,
    });
  }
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

const componentSignature = (comp: BuiltComponent, targetId: string): string => {
  const nodes = comp.nodes
    .map((n) => {
      const tieOrder = compareCodeUnits(n.id, targetId) < 0 ? '<' : '>';
      return `${n.furniture}|${n.priority}|${tieOrder}|${n.storedShare}|${n.enabled ? 1 : 0}|${n.fuelLitres}|${n.canProduce ? 1 : 0}`;
    })
    .sort(compareCodeUnits);
  return `${comp.wired ? 1 : 0}|${comp.socketCount}|${nodes.join(';')}`;
};

const groupEquivalentHelpers = (
  helpers: readonly BuiltComponent[],
  targetId: string,
): readonly (readonly BuiltComponent[])[] => {
  const bySig = new Map<string, BuiltComponent[]>();
  for (const helper of helpers) {
    const sig = componentSignature(helper, targetId);
    let group = bySig.get(sig);
    if (!group) {
      group = [];
      bySig.set(sig, group);
    }
    group.push(helper);
  }
  return [...bySig.values()];
};

/** Exact greedy socket-degree feasibility check using pure relays (`!provider && !wired && !competingConsumer`). */
const canBridgeWithRelays = (
  extraCount: number,
  sumSockets: number,
  cableCount: number,
  relaySockets: readonly number[],
): boolean => {
  if (extraCount > cableCount) {
    return false;
  }
  let deficit = 2 * extraCount - sumSockets;
  if (deficit <= 0) {
    return true;
  }
  let cablesUsed = extraCount;
  for (const sockets of relaySockets) {
    if (cablesUsed >= cableCount) {
      return false;
    }
    cablesUsed += 1;
    deficit -= sockets - 2;
    if (deficit <= 0) {
      return true;
    }
  }
  return false;
};

const subsetCombinationBudget = (groups: readonly (readonly BuiltComponent[])[], maxExtra: number): number => {
  let combos = 1;
  for (const group of groups) {
    combos *= Math.min(group.length, maxExtra) + 1;
    if (combos > 1024) {
      return combos;
    }
  }
  return combos;
};

const enumerateGroupedSubsets = (
  baseComponent: BuiltComponent,
  groups: readonly (readonly BuiltComponent[])[],
  relaySockets: readonly number[],
  cableCount: number,
): (readonly BuiltComponent[])[] => {
  const results: (readonly BuiltComponent[])[] = [];
  const maxExtra = Math.min(
    cableCount,
    groups.reduce((sum, g) => sum + g.length, 0),
  );
  const chosen: BuiltComponent[] = [baseComponent];
  const dfs = (groupIdx: number, sumSockets: number) => {
    const extraCount = chosen.length - 1;
    if (extraCount > 0 && canBridgeWithRelays(extraCount, sumSockets, cableCount, relaySockets)) {
      results.push([...chosen]);
    }
    if (extraCount >= maxExtra || groupIdx >= groups.length) {
      return;
    }
    const group = groups[groupIdx]!;
    const maxTake = Math.min(group.length, maxExtra - extraCount);
    dfs(groupIdx + 1, sumSockets);
    let addedSockets = sumSockets;
    for (let take = 1; take <= maxTake; take += 1) {
      const next = group[take - 1]!;
      chosen.push(next);
      addedSockets += next.socketCount;
      dfs(groupIdx + 1, addedSockets);
    }
    chosen.length -= maxTake;
  };
  dfs(0, baseComponent.socketCount);
  return results;
};

/**
 * Enumerates feasible non-empty cabled helper combinations containing `baseComponent` obeying exact cable count
 * (`edges = m - 1 <= cableCount`) and tree socket-degree capacity (`each socketCount >= 1` and
 * `sum(socketCount) >= 2 * (m - 1)`), collapsing pure relays via greedy socket margin and identical helpers by count.
 */
const feasibleCabledHelperSubsets = ({
  baseComponent,
  activeHelpers,
  relaySockets,
  cableCount,
  targetId,
}: {
  readonly baseComponent: BuiltComponent;
  readonly activeHelpers: readonly BuiltComponent[];
  readonly relaySockets: readonly number[];
  readonly cableCount: number;
  readonly targetId: string;
}): readonly (readonly BuiltComponent[])[] => {
  if (cableCount <= 0 || baseComponent.socketCount <= 0 || activeHelpers.length === 0) {
    return [];
  }
  const maxExtra = Math.min(cableCount, activeHelpers.length);
  const groups = groupEquivalentHelpers(activeHelpers, targetId);
  if (subsetCombinationBudget(groups, maxExtra) <= 1024) {
    return enumerateGroupedSubsets(baseComponent, groups, relaySockets, cableCount);
  }
  // Greedy bounded fallback for unusually large distinct helper counts.
  const results: (readonly BuiltComponent[])[] = [];
  const sorted = [...activeHelpers].sort((a, b) => b.socketCount - a.socketCount || b.nodes.length - a.nodes.length);
  const acc: BuiltComponent[] = [baseComponent];
  let sockets = baseComponent.socketCount;
  for (const helper of sorted) {
    if (acc.length - 1 >= maxExtra) {
      break;
    }
    if (canBridgeWithRelays(1, baseComponent.socketCount + helper.socketCount, cableCount, relaySockets)) {
      results.push([baseComponent, helper]);
    }
    if (canBridgeWithRelays(acc.length, sockets + helper.socketCount, cableCount, relaySockets)) {
      acc.push(helper);
      sockets += helper.socketCount;
      results.push([...acc]);
    }
  }
  return results;
};

const craftedProvidersAsComponents = (providers: readonly ResolvedNode[]): BuiltComponent[] =>
  providers
    .filter((node) => node.socketCount > 0)
    .map((node) => ({
      id: `~crafted-comp:${node.furniture}`,
      nodes: [node],
      wired: false,
      socketCount: node.socketCount,
      hasPowerProvider: true,
      hasCompetingConsumer: false,
    }));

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

const splitActiveAndRelays = (
  helpers: readonly BuiltComponent[],
): { readonly active: BuiltComponent[]; readonly relaySockets: number[] } => {
  const active: BuiltComponent[] = [];
  const relaySockets: number[] = [];
  for (const helper of helpers) {
    if (helper.hasPowerProvider || helper.wired || helper.hasCompetingConsumer) {
      active.push(helper);
    } else if (helper.socketCount >= 3) {
      relaySockets.push(helper.socketCount);
    }
  }
  relaySockets.sort((a, b) => b - a);
  return { active, relaySockets };
};

const evaluateTargetInSubsets = (params: {
  readonly baseComponent: BuiltComponent;
  readonly target: ResolvedNode;
  readonly extraTargetInBase: boolean;
  readonly allHelpers: readonly BuiltComponent[];
  readonly craftedProviders: readonly ResolvedNode[];
  readonly cableCount: number;
  readonly segments: readonly PhaseSegment[];
  readonly liquidVolumeMicrolitres: ReadonlyMap<string, number>;
}): number => {
  const {
    baseComponent,
    target,
    extraTargetInBase,
    allHelpers,
    craftedProviders,
    cableCount,
    segments,
    liquidVolumeMicrolitres,
  } = params;
  let best = 0;
  if (subsetHasSupply([baseComponent], craftedProviders.length)) {
    const baseNodes = collectSubsetNodes([baseComponent], target, extraTargetInBase, craftedProviders);
    best = componentServeCoverSeconds(baseNodes, target, segments, liquidVolumeMicrolitres);
    if (best === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
  }
  const { active, relaySockets } = splitActiveAndRelays(allHelpers);
  if (
    !(subsetHasSupply([baseComponent], craftedProviders.length) || subsetHasSupply(active, craftedProviders.length))
  ) {
    return best;
  }
  for (const subset of feasibleCabledHelperSubsets({
    baseComponent,
    activeHelpers: active,
    relaySockets,
    cableCount,
    targetId: target.id,
  })) {
    if (!subsetHasSupply(subset, craftedProviders.length)) {
      continue;
    }
    const nodes = collectSubsetNodes(subset, target, extraTargetInBase, craftedProviders);
    const cover = componentServeCoverSeconds(nodes, target, segments, liquidVolumeMicrolitres);
    if (cover === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    if (cover > best) {
      best = cover;
    }
  }
  return best;
};

interface PowerEvalContext {
  readonly input: PowerEvaluationInput;
  readonly segments: readonly PhaseSegment[];
  readonly placedComponents: readonly BuiltComponent[];
  readonly usefulPlacedHelpers: readonly BuiltComponent[];
  readonly craftedProviders: readonly ResolvedNode[];
  readonly craftedSocketHelpers: readonly BuiltComponent[];
}

const bestCraftedTargetCover = (
  ctx: PowerEvalContext,
  furnitureId: string,
  target: ResolvedNode,
  initialBest: number,
): number => {
  let best = initialBest;
  if (best === Number.POSITIVE_INFINITY) {
    return Number.POSITIVE_INFINITY;
  }
  const seenWiredSignatures = new Set<string>();
  for (const component of ctx.placedComponents) {
    if (!component.wired) {
      continue;
    }
    const sig = componentSignature(component, target.id);
    if (seenWiredSignatures.has(sig)) {
      continue;
    }
    seenWiredSignatures.add(sig);
    const augmented: BuiltComponent = { ...component, socketCount: component.socketCount + target.socketCount };
    const helpers = [...ctx.usefulPlacedHelpers.filter((other) => other !== component), ...ctx.craftedSocketHelpers];
    const cover = evaluateTargetInSubsets({
      baseComponent: augmented,
      target,
      extraTargetInBase: true,
      allHelpers: helpers,
      craftedProviders: ctx.craftedProviders,
      cableCount: ctx.input.cableCount,
      segments: ctx.segments,
      liquidVolumeMicrolitres: ctx.input.liquidVolumeMicrolitres,
    });
    if (cover === Number.POSITIVE_INFINITY) {
      return Number.POSITIVE_INFINITY;
    }
    best = Math.max(best, cover);
  }
  if (target.socketCount > 0 && ctx.input.cableCount > 0) {
    const solo: BuiltComponent = {
      id: `~crafted-solo:${furnitureId}`,
      nodes: [],
      wired: false,
      socketCount: target.socketCount,
      hasPowerProvider: false,
      hasCompetingConsumer: false,
    };
    const cover = evaluateTargetInSubsets({
      baseComponent: solo,
      target,
      extraTargetInBase: true,
      allHelpers: [...ctx.usefulPlacedHelpers, ...ctx.craftedSocketHelpers],
      craftedProviders: ctx.craftedProviders,
      cableCount: ctx.input.cableCount,
      segments: ctx.segments,
      liquidVolumeMicrolitres: ctx.input.liquidVolumeMicrolitres,
    });
    best = Math.max(best, cover);
  }
  return best;
};

const evaluatePlacedTargets = (
  ctx: PowerEvalContext,
  maxCoverGameSecondsByFurniture: ReadonlyMap<string, number>,
  recordCover: (node: ResolvedNode, coverGameSeconds: number) => void,
): void => {
  for (const component of ctx.placedComponents) {
    const targets = component.nodes.filter((node) => node.isMachine || node.isCharger);
    if (targets.length === 0) {
      continue;
    }
    const helpers = [...ctx.usefulPlacedHelpers.filter((other) => other !== component), ...ctx.craftedSocketHelpers];
    for (const target of targets) {
      if (maxCoverGameSecondsByFurniture.get(target.furniture) === Number.POSITIVE_INFINITY) {
        continue;
      }
      const cover = evaluateTargetInSubsets({
        baseComponent: component,
        target,
        extraTargetInBase: false,
        allHelpers: helpers,
        craftedProviders: ctx.craftedProviders,
        cableCount: ctx.input.cableCount,
        segments: ctx.segments,
        liquidVolumeMicrolitres: ctx.input.liquidVolumeMicrolitres,
      });
      recordCover(target, cover);
    }
  }
};

const evaluateCraftedTargets = (
  ctx: PowerEvalContext,
  maxCoverGameSecondsByFurniture: ReadonlyMap<string, number>,
  recordCover: (node: ResolvedNode, coverGameSeconds: number) => void,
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
    recordCover(target, bestCraftedTargetCover(ctx, furnitureId, target, currentBest));
  }
};

export const evaluatePowerState = (input: PowerEvaluationInput): PowerEvaluation => {
  const operationalMachines = new Set<string>();
  const operationalChargers = new Set<string>();
  const maxCoverGameSecondsByFurniture = new Map<string, number>();

  const recordCover = (node: ResolvedNode, coverGameSeconds: number) => {
    if (coverGameSeconds <= 0) {
      return;
    }
    maxCoverGameSecondsByFurniture.set(
      node.furniture,
      Math.max(maxCoverGameSecondsByFurniture.get(node.furniture) ?? 0, coverGameSeconds),
    );
    if (node.isMachine) {
      operationalMachines.add(node.furniture);
    }
    if (node.isCharger) {
      operationalChargers.add(node.furniture);
    }
  };

  const placedComponents = collectPlacedComponents(input);
  const craftedProviders = collectCraftedPowerProviders(input);
  const ctx: PowerEvalContext = {
    input,
    segments: buildPhaseSegments(input.registry.dayCycle),
    placedComponents,
    usefulPlacedHelpers: placedComponents.filter(
      (comp) => comp.socketCount > 0 && (comp.hasPowerProvider || comp.wired || comp.socketCount >= 3),
    ),
    craftedProviders,
    craftedSocketHelpers: craftedProvidersAsComponents(craftedProviders),
  };

  evaluatePlacedTargets(ctx, maxCoverGameSecondsByFurniture, recordCover);
  evaluateCraftedTargets(ctx, maxCoverGameSecondsByFurniture, recordCover);

  return { operationalMachines, operationalChargers, maxCoverGameSecondsByFurniture };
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
