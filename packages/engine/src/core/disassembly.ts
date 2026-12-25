// Content-owned yields for taking apart a finished item; work progress stays with Inventory.

import type { BlockEntity } from './blockEntities.ts';
import { claimed } from './capabilities.ts';
import { type CraftCharacter, skillEffectLevel } from './character.ts';
import type { ItemDef, Registry } from './content.ts';
import { coreRefusal, type Refusal } from './coreText.ts';
import { gatherGameSeconds, indexCraftReach } from './crafting.ts';
import type { Item } from './items.ts';
import { isEmpty } from './items.ts';
import { supplyShare } from './lights.ts';
import type { LiquidAmount, LiquidRecoveryChoices } from './liquids.ts';
import type { ReachSnapshot } from './reach.ts';
import type { RecoveryWork } from './schema.ts';
import { SKILL_LEVEL_MAX, SKILL_LEVEL_MIN } from './skillLevels.ts';

export type RecoveryOperation = 'salvage' | 'disassembly';
export type RecoveryTarget =
  | { kind: 'definition'; definition: ItemDef }
  | { kind: 'item'; source: Item; reach: ReachSnapshot };

type RecoveryOutcome =
  | { operation: 'salvage'; outputs: NonNullable<ItemDef['salvage']>; timeGameMinutes: number }
  | { operation: 'disassembly'; capability: NonNullable<ItemDef['disassembly']> };

export type RecoverySelection =
  | { status: 'unsupported'; target: RecoveryTarget; operation: RecoveryOperation }
  | {
      status: 'refused';
      target: RecoveryTarget;
      operation: RecoveryOperation;
      reason: 'work' | 'contents' | 'unreachable' | 'tool';
      missingQuality?: string;
    }
  | { status: 'ready'; target: RecoveryTarget; outcome: RecoveryOutcome };

export interface RecoveryQualityStatus {
  quality: string;
  required: number;
  available: number;
}

/**
 * Available levels for a recovery's mandatory tool qualities across tools and workstations in reach.
 * Excludes the source item or furniture piece being taken apart so an object never supplies its own tool gate.
 */
export const recoveryQualityStatus = (
  work: Pick<RecoveryWork, 'qualities'>,
  reach: ReachSnapshot,
  { excludeItem, excludeEntity }: { excludeItem?: Item | undefined; excludeEntity?: BlockEntity | undefined } = {},
): RecoveryQualityStatus[] => {
  const entries = Object.entries(work.qualities ?? {});
  if (entries.length === 0) {
    return [];
  }
  const reachIndex = indexCraftReach(reach);
  const workstations = excludeEntity
    ? reach.workstations.filter((station) => station.entity !== excludeEntity)
    : reach.workstations;
  return entries.map(([quality, required]) => ({
    quality,
    required,
    available: Math.max(
      0,
      ...(reachIndex.qualities.get(quality) ?? [])
        .filter(({ entry }) => entry.item !== excludeItem)
        .map(({ level }) => level),
      ...workstations.map((station) => station.qualities[quality] ?? 0),
    ),
  }));
};

/** The first mandatory quality a recovery lacks in reach, worded by the shared tool-not-in-reach refusal. */
export const recoveryQualityRefusal = (
  registry: Registry,
  work: Pick<RecoveryWork, 'qualities'>,
  reach: ReachSnapshot,
  exclude?: { excludeItem?: Item | undefined; excludeEntity?: BlockEntity | undefined },
): Refusal | undefined => {
  const missing = recoveryQualityStatus(work, reach, exclude).find(({ available, required }) => available < required);
  return missing ? coreRefusal(registry, 'toolNotInReach', { quality: missing.quality }) : undefined;
};

const recoveryTargetRefusal = (
  target: RecoveryTarget,
): Extract<RecoverySelection, { status: 'refused' }>['reason'] | undefined => {
  if (target.kind === 'definition') {
    return undefined;
  }
  if (target.source.work) {
    return 'work';
  }
  if (!isEmpty(target.source)) {
    return 'contents';
  }
  if (!target.reach.entries.some(({ item }) => item === target.source)) {
    return 'unreachable';
  }
  return undefined;
};

/** Selects authored capabilities only; it neither generates parts nor chooses a recovery quality policy. */
export const selectRecoveryOperation = (target: RecoveryTarget, operation: RecoveryOperation): RecoverySelection => {
  const definition =
    target.kind === 'definition'
      ? target.definition
      : target.reach.player.inventory.registry.items.get(target.source.type);
  const unsupported = { status: 'unsupported', target, operation } as const;
  if (!definition) {
    return unsupported;
  }
  let outcome: RecoveryOutcome;
  if (operation === 'salvage') {
    if (!definition.salvage) {
      return unsupported;
    }
    if (definition.salvageTimeGameMinutes === undefined) {
      throw new Error(`Item "${definition.id}" has no salvage work time`);
    }
    outcome = {
      operation,
      outputs: definition.salvage,
      timeGameMinutes: definition.salvageTimeGameMinutes,
    };
  } else {
    if (!definition.disassembly) {
      return unsupported;
    }
    outcome = { operation, capability: definition.disassembly };
  }
  const reason = recoveryTargetRefusal(target);
  if (reason) {
    return { status: 'refused', target, operation, reason };
  }
  if (operation === 'disassembly' && target.kind === 'item') {
    const missing = recoveryQualityStatus(definition.disassembly!, target.reach, {
      excludeItem: target.source,
    }).find(({ available, required }) => available < required);
    if (missing) {
      return { status: 'refused', target, operation, reason: 'tool', missingQuality: missing.quality };
    }
  }
  return { status: 'ready', target, outcome };
};

export interface DisassemblyOutput {
  item: string;
  count: number;
}
export interface DisassemblyPlan extends LiquidRecoveryChoices {
  kind: 'disassembly';
  operation: RecoveryOperation;
  liquids: LiquidAmount[];
  source: Item;
  outputs: DisassemblyOutput[];
  skillLevel: number;
  toolLevels: Record<string, number>;
  gather: number;
  duration: number;
}

const defaultOperation = (definition: ItemDef): RecoveryOperation =>
  definition.disassembly ? 'disassembly' : 'salvage';

export const disassemblyWorkTime = (definition: ItemDef, operation = defaultOperation(definition)): number => {
  const time =
    operation === 'disassembly' ? definition.disassembly?.timeGameMinutes : definition.salvageTimeGameMinutes;
  if (time === undefined) {
    throw new Error(`Item "${definition.id}" has no disassembly work time`);
  }
  return time;
};

const rounded = (value: number, mode: 'floor' | 'round' | 'ceil'): number => {
  switch (mode) {
    case 'floor':
      return Math.floor(value);
    case 'round':
      return Math.round(value);
    case 'ceil':
      return Math.ceil(value);
    default:
      throw new Error(`Unknown disassembly rounding mode: ${mode}`);
  }
};

export const sameDisassemblyOutputs = (
  left: readonly DisassemblyOutput[],
  right: readonly DisassemblyOutput[],
): boolean =>
  left.length === right.length &&
  left.every((output, index) => output.item === right[index]!.item && output.count === right[index]!.count);

const recoveryFraction = (definition: ItemDef, operation: RecoveryOperation) =>
  operation === 'disassembly' ? definition.disassembly?.liquidRecovery : definition.salvageLiquidRecovery;

type RecoveryRow = Pick<RecoveryWork['yields'][number], 'fractions' | 'toolModifier'>;

const rowQualities = (rows: readonly RecoveryRow[]): Set<string> =>
  new Set(rows.flatMap(({ toolModifier }) => (toolModifier ? [toolModifier.quality] : [])));

const recoveryQualities = (definition: ItemDef, operation: RecoveryOperation): Set<string> => {
  const rows = operation === 'disassembly' ? [...(definition.disassembly?.yields ?? [])] : [];
  const liquid = recoveryFraction(definition, operation);
  return rowQualities([...rows, ...(liquid ? [liquid] : [])]);
};

const MAX_TOOL_QUALITY_LEVEL = 5;

const validToolLevels = (qualities: ReadonlySet<string>, levels: Record<string, number>): boolean =>
  Object.keys(levels).length === qualities.size &&
  [...qualities].every(
    (quality) =>
      Number.isSafeInteger(levels[quality]) && levels[quality]! >= 0 && levels[quality]! <= MAX_TOOL_QUALITY_LEVEL,
  );

/** Highest handheld tool level any registered item supplies per quality, clamped to the runtime cap. */
export const maxAttainableToolLevels = (registry: Registry): ReadonlyMap<string, number> => {
  const levels = new Map<string, number>();
  for (const item of registry.items.values()) {
    for (const [quality, level] of Object.entries(item.tool?.qualities ?? {})) {
      const capped = Math.min(MAX_TOOL_QUALITY_LEVEL, Math.max(0, level));
      if (capped > (levels.get(quality) ?? 0)) {
        levels.set(quality, capped);
      }
    }
  }
  return levels;
};

/** Maximum per-unit outputs a recovery work can produce at attainable skill and handheld tool levels. */
export const maxRecoveryOutputs = (
  registry: Registry,
  work: RecoveryWork,
  toolLevels: ReadonlyMap<string, number> = maxAttainableToolLevels(registry),
): DisassemblyOutput[] => {
  const skillLevel = claimed(registry.skills, work.skill) ? SKILL_LEVEL_MAX : SKILL_LEVEL_MIN;
  return yieldOutputs(work.yields, skillLevel, (quality) => toolLevels.get(quality) ?? 0);
};

export const validDisassemblyToolLevels = (
  definition: ItemDef,
  levels: Record<string, number>,
  operation = defaultOperation(definition),
): boolean => validToolLevels(recoveryQualities(definition, operation), levels);

export const validPieceToolLevels = (work: RecoveryWork, levels: Record<string, number>): boolean =>
  validToolLevels(rowQualities(work.yields), levels);

const recoveryMultiplier = (row: RecoveryRow, skillLevel: number, toolLevel: (quality: string) => number): number => {
  const effectLevel = skillEffectLevel(skillLevel);
  const fraction = row.fractions[Math.min(effectLevel, row.fractions.length - 1)]!;
  const level = row.toolModifier ? toolLevel(row.toolModifier.quality) : 0;
  const bonus =
    level > 0 && row.toolModifier
      ? row.toolModifier.bonusByLevel[Math.min(level - 1, row.toolModifier.bonusByLevel.length - 1)]!
      : 0;
  return Math.min(1, fraction + bonus);
};

export const disassemblyLiquidOutputs = (
  registry: Registry,
  source: Item,
  skillLevel: number,
  {
    toolLevel = () => 0,
    operation = defaultOperation(registry.items.get(source.type)!),
  }: {
    toolLevel?: (quality: string) => number;
    operation?: RecoveryOperation;
  } = {},
): LiquidAmount[] => {
  const definition = registry.items.get(source.type)!;
  const row = recoveryFraction(definition, operation);
  if (!source.craftedLiquids) {
    return [];
  }
  if (!row) {
    throw new Error(`Item "${source.type}" has recorded liquid but no ${operation} liquid recovery`);
  }
  const supply = definition.light?.burnTimeGameHours === undefined ? undefined : supplyShare(registry, source);
  const burnShare = supply?.kind === 'share' ? supply.share : 1;
  const multiplier = recoveryMultiplier(row, skillLevel, toolLevel);
  return source.craftedLiquids.flatMap(({ liquid, volumeMicrolitres }) => {
    const volume = rounded(volumeMicrolitres * burnShare * multiplier, row.rounding);
    return volume > 0 ? [{ liquid, volumeMicrolitres: volume }] : [];
  });
};

export const disassemblyOutputs = (
  definition: ItemDef,
  skillLevel: number,
  toolLevel: (quality: string) => number = () => 0,
  operation = defaultOperation(definition),
): DisassemblyOutput[] => {
  const { disassembly } = definition;
  if (operation === 'salvage') {
    return (definition.salvage ?? []).map(({ item, count }) => ({ item, count }));
  }
  return disassembly ? yieldOutputs(disassembly.yields, skillLevel, toolLevel) : [];
};

const yieldOutputs = (
  yields: RecoveryWork['yields'],
  skillLevel: number,
  toolLevel: (quality: string) => number,
): DisassemblyOutput[] =>
  yields.flatMap((yieldItem) => {
    const count = rounded(yieldItem.count * recoveryMultiplier(yieldItem, skillLevel, toolLevel), yieldItem.rounding);
    return count > 0 ? [{ item: yieldItem.item, count }] : [];
  });

/** The level of the skill a recovery names, or the floor when no skill claims that role. */
const recoverySkillLevel = (registry: Registry, character: CraftCharacter, role: RecoveryWork['skill'] | undefined) => {
  const provider = role ? claimed(registry.skills, role) : undefined;
  return provider ? (character.skills[provider.id] ?? SKILL_LEVEL_MIN) : SKILL_LEVEL_MIN;
};

/** The best handheld level within reach of each quality a recovery's rows name, excluding the item being dismantled. */
const reachToolLevels = (
  reach: ReachSnapshot,
  qualities: ReadonlySet<string>,
  excludeItem?: Item,
): Record<string, number> => {
  const reachIndex = indexCraftReach(reach);
  return Object.fromEntries(
    [...qualities].map((quality) => [
      quality,
      Math.max(
        0,
        ...(reachIndex.qualities.get(quality) ?? [])
          .filter(({ entry }) => entry.item !== excludeItem)
          .map(({ level }) => level),
      ),
    ]),
  );
};

export const planDisassembly = (
  source: Item,
  reach: ReachSnapshot,
  character: CraftCharacter,
  choices: LiquidRecoveryChoices & { operation?: RecoveryOperation } = {},
): DisassemblyPlan | undefined => {
  if (source.work || !isEmpty(source)) {
    return undefined;
  }
  const entry = reach.entries.find((candidate) => candidate.item === source);
  if (!entry) {
    return undefined;
  }
  const definition = reach.player.inventory.registry.items.get(source.type);
  if (!(definition?.disassembly || definition?.salvage)) {
    return undefined;
  }
  const operation = choices.operation ?? defaultOperation(definition);
  if (selectRecoveryOperation({ kind: 'item', source, reach }, operation).status !== 'ready') {
    return undefined;
  }
  const role = operation === 'disassembly' ? definition.disassembly?.skill : definition.salvageLiquidRecovery?.skill;
  const skillLevel = recoverySkillLevel(reach.player.inventory.registry, character, role);
  const toolLevels = reachToolLevels(reach, recoveryQualities(definition, operation), source);
  const work = disassemblyWorkTime(definition, operation);
  const gather = gatherGameSeconds(entry.handlingTime, reach.player.clock.ratio);
  return {
    kind: 'disassembly',
    source,
    operation,
    liquids: disassemblyLiquidOutputs(reach.player.inventory.registry, source, skillLevel, {
      toolLevel: (quality) => toolLevels[quality] ?? 0,
      operation,
    }),
    receivers: (choices.receivers ?? []).map((receiver) => ({ ...receiver })),
    spillApproval: (choices.spillApproval ?? []).map((approval) => ({ ...approval })),
    outputs: disassemblyOutputs(definition, skillLevel, (quality) => toolLevels[quality] ?? 0, operation),
    skillLevel,
    toolLevels,
    gather,
    duration: gather + work,
  };
};

export interface PieceDisassemblyPlan {
  kind: 'pieceDisassembly';
  entity: BlockEntity;
  /** The boarding being removed, when the piece itself remains standing. */
  boarding?: string;
  outputs: DisassemblyOutput[];
  skillLevel: number;
  toolLevels: Record<string, number>;
  timeGameMinutes: number;
}

/** A piece's authored take-apart yield; boarding takes precedence because it leaves the host in place. */
export const pieceRecoveryWork = (
  registry: Registry,
  furniture: string,
  boarding?: string,
): RecoveryWork | undefined =>
  boarding === undefined
    ? registry.furniture.get(furniture)?.takeApart?.yield
    : registry.boardings.get(boarding)?.takeApart;

export const pieceDisassemblyOutputs = (
  work: RecoveryWork,
  skillLevel: number,
  toolLevels: Record<string, number>,
): DisassemblyOutput[] => yieldOutputs(work.yields, skillLevel, (quality) => toolLevels[quality] ?? 0);

/** The yield a piece gives the actor now; whether the piece may be taken at all is the caller's to refuse. */
export const planPieceDisassembly = (
  entity: BlockEntity,
  reach: ReachSnapshot,
  character: CraftCharacter,
): PieceDisassemblyPlan | undefined => {
  const { registry } = reach.player.inventory;
  const boarding = entity.boarding?.type;
  const work = pieceRecoveryWork(registry, entity.type, boarding);
  if (!work) {
    return undefined;
  }
  const skillLevel = recoverySkillLevel(registry, character, work.skill);
  const toolLevels = reachToolLevels(reach, rowQualities(work.yields));
  return {
    kind: 'pieceDisassembly',
    entity,
    ...(boarding ? { boarding } : {}),
    outputs: pieceDisassemblyOutputs(work, skillLevel, toolLevels),
    skillLevel,
    toolLevels,
    timeGameMinutes: work.timeGameMinutes,
  };
};

export const samePieceDisassembly = (left: PieceDisassemblyPlan, right: PieceDisassemblyPlan): boolean =>
  left.entity === right.entity &&
  left.boarding === right.boarding &&
  left.skillLevel === right.skillLevel &&
  left.timeGameMinutes === right.timeGameMinutes &&
  Object.keys(left.toolLevels).length === Object.keys(right.toolLevels).length &&
  Object.entries(left.toolLevels).every(([quality, level]) => right.toolLevels[quality] === level) &&
  sameDisassemblyOutputs(left.outputs, right.outputs);
