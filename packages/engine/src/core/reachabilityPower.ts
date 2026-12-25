// Static evaluation of operational powered stations (`PowerNetwork.wouldServe`), fuelled tool durations
// (`crafting.ts#craftFuel`), and the lit-heat hook used by static reachability.

import { claimed } from './capabilities.ts';
import { skillEffectLevel } from './character.ts';
import { compareCodeUnits } from './codeUnitOrder.ts';
import type { RecipeDef, Registry } from './content.ts';
import { DAY_PHASES, type DayPhase } from './dayPhase.ts';
import { housingBlueprint, partFailure } from './housing.ts';
import { isMachine } from './machineWork.ts';
import type { PowerDeviceDef } from './powerContent.ts';
import type { StaticReachabilityIndex } from './reachabilityIndex.ts';
import { SKILL_LEVEL_MIN } from './skillLevels.ts';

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
  readonly skills: ReadonlyMap<string, number>;
  readonly canMeetQualities: (qualities: Readonly<Record<string, number>>) => boolean;
  readonly hasPowerCable: boolean;
}

export interface PowerEvaluation {
  /** Machine furniture types that `PowerNetwork.wouldServe` admits on a live component. */
  readonly operationalMachines: ReadonlySet<string>;
  /** Charger furniture types that `PowerNetwork.wouldServe` admits on a live component. */
  readonly operationalChargers: ReadonlySet<string>;
  /** Maximum continuous game-second cover per served consumer furniture type (Infinity when grid-supplied). */
  readonly maxCoverGameSecondsByFurniture: ReadonlyMap<string, number>;
}

/**
 * Operational heat hook for lit heat sources (`Slice 5` wires stove/firepit/kiln/forge fuel and ignition here).
 */
export const heatAvailable = (level: number): boolean => level <= 0;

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
  readonly hasSockets: boolean;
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
    const hasFuel = fuelLitres > 0 || (device.tank !== undefined && input.filledLiquids.has(device.tank.liquid));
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
    hasSockets: (spec.sockets?.length ?? 0) > 0,
    isMachine: isMachine(def),
    isCharger: def.charger !== undefined,
    canProduce,
  };
};

const productionAtPhase = (node: ResolvedNode, phase: DayPhase): number => {
  if (!node.canProduce) {
    return 0;
  }
  if (node.device.kind === 'inexhaustible' || node.device.kind === 'generator') {
    return node.device.outputWatts;
  }
  return node.device.kind === 'solar' ? node.device.outputWatts[phase] : 0;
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

const totalPhaseSupply = (nodes: readonly ResolvedNode[], phase: DayPhase): number => {
  let supply = 0;
  for (const node of nodes) {
    supply += productionAtPhase(node, phase);
  }
  return supply;
};

const canIdleRecharge = (
  componentNodes: readonly ResolvedNode[],
  consumers: readonly ResolvedNode[],
  targetId: string,
): boolean =>
  DAY_PHASES.some((phase) => {
    const supply = totalPhaseSupply(componentNodes, phase);
    return runAdmission(consumers, supply, false, (node) => node.id !== targetId).remainingWatts > 0;
  });

const totalBatteryUsableWh = (componentNodes: readonly ResolvedNode[], idleCanRecharge: boolean): number => {
  let totalWh = 0;
  for (const node of componentNodes) {
    if (node.device.kind !== 'battery') {
      continue;
    }
    const share = idleCanRecharge ? 1 : node.storedShare;
    if (share > 0) {
      totalWh += node.device.capacityWh * share * node.device.dischargeEfficiency;
    }
  }
  return totalWh;
};

const phaseServeCoverSeconds = (
  consumers: readonly ResolvedNode[],
  supply: number,
  totalUsableWh: number,
  targetId: string,
): number => {
  const hasStorage = totalUsableWh > 0;
  const baseline = runAdmission(consumers, supply, hasStorage, (node) => node.id !== targetId);
  const withTarget = runAdmission(consumers, supply, hasStorage, () => true);
  if (!withTarget.served.has(targetId)) {
    return 0;
  }
  for (const otherId of baseline.served) {
    if (!withTarget.served.has(otherId)) {
      return 0;
    }
  }
  if (withTarget.remainingWatts >= 0) {
    return Number.POSITIVE_INFINITY;
  }
  return hasStorage ? (totalUsableWh / -withTarget.remainingWatts) * 3600 : 0;
};

/**
 * Evaluates exact `PowerNetwork.wouldServe` semantics for `target` on `componentNodes`:
 * - Returns the maximum continuous duration (in game seconds) that `target` can be served without preempting any
 *   already-served competing consumer, or `0` if `wouldServe` rejects it in every day phase.
 */
const componentServeCoverSeconds = (componentNodes: readonly ResolvedNode[], target: ResolvedNode): number => {
  if (target.device.kind !== 'consumer') {
    return 0;
  }
  const consumers = componentNodes
    .filter((node) => node.id === target.id || isCompetingConsumer(node, target.id))
    .sort(comparePriority);
  const totalUsableWh = totalBatteryUsableWh(componentNodes, canIdleRecharge(componentNodes, consumers, target.id));
  let bestCoverSeconds = 0;
  for (const phase of DAY_PHASES) {
    const cover = phaseServeCoverSeconds(consumers, totalPhaseSupply(componentNodes, phase), totalUsableWh, target.id);
    if (cover === Number.POSITIVE_INFINITY) {
      return cover;
    }
    if (cover > bestCoverSeconds) {
      bestCoverSeconds = cover;
    }
  }
  return bestCoverSeconds;
};

interface BuiltComponent {
  readonly id: string;
  readonly nodes: ResolvedNode[];
  readonly wired: boolean;
  hasSockets: boolean;
}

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
        hasSockets: false,
      };
      byKey.set(key, component);
    }
    component.nodes.push(resolved);
    if (resolved.hasSockets) {
      component.hasSockets = true;
    }
  }
  for (const grid of input.powerWorld.wiredGrids) {
    const key = `grid:${grid}`;
    if (!byKey.has(key)) {
      byKey.set(key, { id: key, nodes: [], wired: true, hasSockets: false });
    }
  }
  return [...byKey.values()];
};

const mergeCabledComponents = (components: BuiltComponent[]): BuiltComponent[] => {
  const socketed = components.filter((component) => component.hasSockets);
  if (socketed.length <= 1) {
    return components;
  }
  const merged: BuiltComponent = {
    id: 'cabled',
    nodes: socketed.flatMap((component) => component.nodes),
    wired: socketed.some((component) => component.wired),
    hasSockets: true,
  };
  return [...components.filter((component) => !component.hasSockets), merged];
};

const isPowerProviderKind = (kind: PowerDeviceDef['kind']): boolean =>
  kind === 'generator' || kind === 'solar' || kind === 'inexhaustible' || kind === 'battery';

const collectCraftedPowerProviders = (input: PowerEvaluationInput) => {
  const all: ResolvedNode[] = [];
  const socketed: ResolvedNode[] = [];
  for (const furnitureId of input.craftableEntities) {
    const resolved = resolveNode(
      { id: `~crafted:${furnitureId}`, furniture: furnitureId, grid: undefined, storedShare: 0, fromCrafted: true },
      input,
    );
    if (!(resolved && isPowerProviderKind(resolved.device.kind))) {
      continue;
    }
    all.push(resolved);
    if (resolved.hasSockets) {
      socketed.push(resolved);
    }
  }
  return { craftedSourcesAndBatteries: all, craftedSocketedSourcesAndBatteries: socketed };
};

const buildComponents = (input: PowerEvaluationInput) => {
  const raw = collectPlacedComponents(input);
  const components = input.hasPowerCable ? mergeCabledComponents(raw) : raw;
  return { components, ...collectCraftedPowerProviders(input) };
};

const extraCraftedForComponent = (
  component: BuiltComponent,
  hasPowerCable: boolean,
  crafted: {
    readonly craftedSourcesAndBatteries: readonly ResolvedNode[];
    readonly craftedSocketedSourcesAndBatteries: readonly ResolvedNode[];
  },
): readonly ResolvedNode[] => {
  if (component.wired) {
    return crafted.craftedSourcesAndBatteries;
  }
  if (hasPowerCable && component.hasSockets) {
    return crafted.craftedSocketedSourcesAndBatteries;
  }
  return [];
};

const bestCraftedTargetCover = (
  target: ResolvedNode,
  input: PowerEvaluationInput,
  built: ReturnType<typeof buildComponents>,
  initialBest: number,
): number => {
  let best = initialBest;
  for (const component of built.components) {
    const canJoinWired = component.wired;
    const canJoinCabled = input.hasPowerCable && target.hasSockets && component.hasSockets;
    if (!(canJoinWired || canJoinCabled)) {
      continue;
    }
    const extraCrafted = canJoinWired ? built.craftedSourcesAndBatteries : built.craftedSocketedSourcesAndBatteries;
    const cover = componentServeCoverSeconds([...component.nodes, ...extraCrafted, target], target);
    if (cover > best) {
      best = cover;
    }
  }
  if (input.hasPowerCable && target.hasSockets && built.craftedSocketedSourcesAndBatteries.length > 0) {
    const cover = componentServeCoverSeconds([...built.craftedSocketedSourcesAndBatteries, target], target);
    if (cover > best) {
      best = cover;
    }
  }
  return best;
};

export const evaluatePowerState = (input: PowerEvaluationInput): PowerEvaluation => {
  const operationalMachines = new Set<string>();
  const operationalChargers = new Set<string>();
  const maxCoverGameSecondsByFurniture = new Map<string, number>();

  const recordCover = (node: ResolvedNode, coverGameSeconds: number) => {
    if (coverGameSeconds <= 0) {
      return;
    }
    const previous = maxCoverGameSecondsByFurniture.get(node.furniture) ?? 0;
    if (coverGameSeconds > previous) {
      maxCoverGameSecondsByFurniture.set(node.furniture, coverGameSeconds);
    }
    if (node.isMachine) {
      operationalMachines.add(node.furniture);
    }
    if (node.isCharger) {
      operationalChargers.add(node.furniture);
    }
  };

  const built = buildComponents(input);

  for (const component of built.components) {
    const extraCrafted = extraCraftedForComponent(component, input.hasPowerCable, built);
    const combinedNodes = extraCrafted.length > 0 ? [...component.nodes, ...extraCrafted] : component.nodes;
    for (const node of component.nodes) {
      if (node.isMachine || node.isCharger) {
        recordCover(node, componentServeCoverSeconds(combinedNodes, node));
      }
    }
  }

  for (const furnitureId of input.craftableEntities) {
    const target = resolveNode(
      {
        id: `~crafted-target:${furnitureId}`,
        furniture: furnitureId,
        grid: undefined,
        storedShare: 0,
        fromCrafted: true,
      },
      input,
    );
    if (!(target && (target.isMachine || target.isCharger))) {
      continue;
    }
    const best = bestCraftedTargetCover(target, input, built, maxCoverGameSecondsByFurniture.get(furnitureId) ?? 0);
    recordCover(target, best);
  }

  return { operationalMachines, operationalChargers, maxCoverGameSecondsByFurniture };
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
