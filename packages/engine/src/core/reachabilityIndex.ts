// Precomputed per-registry static lookup tables shared across reachability checks.
// Built once per immutable registry (passed via `ReachabilityScope.index`) and never cached in a global
// `WeakMap<Registry, ...>` because unit tests mutate registries in place.

import { compareCodeUnits } from './codeUnitOrder.ts';
import type { FurnitureDef, ItemDef, RecipeDef, Registry } from './content.ts';
import { isLongGun } from './firearmFitting.ts';
import type { LootContext } from './loot.ts';
import { magazineSpec, magazineWellCalibre } from './magazine.ts';
import { blockFallResult, blockTransitions, rubbleBlockIds } from './rubble.ts';
import type { FixedLootItemDef, GroundLootSupply, PartBlueprintDef } from './schema.ts';
import type { CompiledTemplate } from './templates.ts';
import { fallenWith, needsLiftingGear } from './vehicleBlueprint.ts';
import { type HandSet, mostItCouldLose, surelyGone } from './vehicleState.ts';

const CALIBRE_SLUG_CHARACTERS = new Map([
  ['.', '_d_'],
  ['-', '_h_'],
  ['_', '_u_'],
]);

export const spentCaseId = (calibre: string): string =>
  `spent_case_${[...calibre].map((character) => CALIBRE_SLUG_CHARACTERS.get(character) ?? character).join('')}`;

/**
 * Pieces the player must leave intact to keep shelter and site infrastructure standing:
 * fixed fittings, doors, windows, powered fixtures, part housings, beds and ladders.
 */
export const isEssentialShelterPiece = (
  registry: Registry,
  piece: { readonly furniture: string; readonly fixed?: true | undefined },
): boolean => {
  if (piece.fixed === true) {
    return true;
  }
  const def = registry.furniture.get(piece.furniture);
  if (!def) {
    return true;
  }
  return Boolean(
    def.door || def.window || def.power || def.takeApart?.parts !== undefined || def.rest?.sleep || def.climbable,
  );
};

export interface ChoiceGroupBounds {
  readonly initialCount?: number | undefined;
  readonly variantCaps?: readonly number[] | undefined;
}

export interface ExclusiveTag {
  readonly group: string;
  readonly variant: number;
  readonly minCount?: number | undefined;
}

const tagMinCount = (tag: ExclusiveTag): number => tag.minCount ?? 1;

const mergeGroupTagDemand = (byGroup: Map<string, Map<number, number>>, tags: readonly ExclusiveTag[]): void => {
  for (const tag of tags) {
    let byVar = byGroup.get(tag.group);
    if (!byVar) {
      byVar = new Map();
      byGroup.set(tag.group, byVar);
    }
    const prev = byVar.get(tag.variant) ?? 0;
    const need = tagMinCount(tag);
    if (need > prev) {
      byVar.set(tag.variant, need);
    }
  }
};

const hasMultiDrawTag = (tags: readonly ExclusiveTag[], groups: ReadonlyMap<string, ChoiceGroupBounds>): boolean =>
  tags.some((t) => (groups.get(t.group)?.initialCount ?? 1) > 1 || tagMinCount(t) > 1);

const singleDrawChoicesCompatible = (a: readonly ExclusiveTag[], b: readonly ExclusiveTag[]): boolean => {
  for (const tagA of a) {
    for (const tagB of b) {
      if (tagA.group === tagB.group && tagA.variant !== tagB.variant) {
        return false;
      }
    }
  }
  return true;
};

const groupDemandWithinBounds = (
  byVar: ReadonlyMap<number, number>,
  bounds: ChoiceGroupBounds | undefined,
): boolean => {
  const maxDraws = bounds?.initialCount ?? 1;
  let total = 0;
  for (const [variant, need] of byVar) {
    const cap = bounds?.variantCaps?.[variant] ?? maxDraws;
    if (need > cap) {
      return false;
    }
    total += need;
    if (total > maxDraws) {
      return false;
    }
  }
  return true;
};

/**
 * True iff two choice-tag lists can coexist under each group's draw budget and optional per-variant caps.
 * Without `groups` (or for single-draw groups), distinct variants of the same group are mutually exclusive.
 */
export const choicesCompatible = (
  a: readonly ExclusiveTag[] | undefined,
  b: readonly ExclusiveTag[] | undefined,
  groups?: ReadonlyMap<string, ChoiceGroupBounds>,
): boolean => {
  if (!(a && b) || a.length === 0 || b.length === 0) {
    return true;
  }
  if (!(groups && (hasMultiDrawTag(a, groups) || hasMultiDrawTag(b, groups)))) {
    return singleDrawChoicesCompatible(a, b);
  }
  const byGroup = new Map<string, Map<number, number>>();
  mergeGroupTagDemand(byGroup, a);
  mergeGroupTagDemand(byGroup, b);
  for (const [groupId, byVar] of byGroup) {
    if (!groupDemandWithinBounds(byVar, groups.get(groupId))) {
      return false;
    }
  }
  return true;
};

/** Merges two compatible exclusive-choice tag lists without duplicating identical `(group, variant)` entries. */
export const mergeExclusiveChoices = (
  a: readonly ExclusiveTag[] | undefined,
  b: readonly ExclusiveTag[] | undefined,
): readonly ExclusiveTag[] => {
  if (!a || a.length === 0) {
    return b ?? [];
  }
  if (!b || b.length === 0) {
    return a;
  }
  const out = [...a];
  for (const tagB of b) {
    const idx = out.findIndex((tagA) => tagA.group === tagB.group && tagA.variant === tagB.variant);
    if (idx < 0) {
      out.push(tagB);
    } else if (tagMinCount(tagB) > tagMinCount(out[idx]!)) {
      out[idx] = { group: tagB.group, variant: tagB.variant, minCount: tagMinCount(tagB) };
    }
  }
  return out;
};

export interface VehicleStowedEntry {
  readonly item: string;
  readonly fillRange?: readonly [number, number] | undefined;
}

export interface VehicleFittingSpec extends HandSet {
  readonly blueprint: string;
  readonly state?: string | undefined;
}

export interface VehicleFittingPlan {
  readonly id: string;
  readonly part: string;
  readonly supportedBy: readonly string[];
  /** Present fittings resting on this fitting that cannot already be absent when this fitting is kept. */
  readonly blockedBy: readonly string[];
  /** Matches `Inventory.vehiclePlacementRefusal` and transitive unremovable blocker closure. */
  readonly removable: boolean;
  readonly serviceMount?: string | undefined;
  readonly qualities: readonly (readonly [string, number])[];
  readonly stowed: readonly VehicleStowedEntry[];
}

/** Mirrors runtime `vehiclePartJob.ts` hand-lifting gate while tolerating model-free test fixtures. */
export const partNeedsLiftingGear = (registry: Registry, partId: string): boolean => {
  const item = registry.items.get(partId);
  if (!(item?.vehicle && item.model)) {
    return false;
  }
  const model = registry.models.get(item.model);
  if (!model?.parts) {
    return false;
  }
  return needsLiftingGear(registry, partId);
};

export const vehicleFittingSpecKey = (spec: VehicleFittingSpec): string => {
  const sortedList = (items?: readonly string[]) =>
    items && items.length > 0 ? [...items].sort(compareCodeUnits).join(',') : '';
  const sortedKeys = (rec?: Readonly<Record<string, unknown>>) => {
    const keys = rec ? Object.keys(rec) : [];
    return keys.length > 0 ? keys.sort(compareCodeUnits).join(',') : '';
  };
  return [
    spec.blueprint,
    spec.state ?? '',
    sortedList(spec.removed),
    sortedList(spec.open),
    sortedKeys(spec.wear),
    sortedKeys(spec.liquids),
    sortedKeys(spec.charge),
  ].join('\0');
};

const computePeelableFittingIds = (
  entries: readonly { readonly id: string; readonly ownRemovable: boolean; readonly blockedBy: readonly string[] }[],
): Set<string> => {
  const peelable = new Set<string>();
  let progressed = true;
  while (progressed) {
    progressed = false;
    for (const entry of entries) {
      if (peelable.has(entry.id) || !entry.ownRemovable) {
        continue;
      }
      if (entry.blockedBy.every((blockerId) => peelable.has(blockerId))) {
        peelable.add(entry.id);
        progressed = true;
      }
    }
  }
  return peelable;
};

const buildRawFittingEntries = (
  registry: Registry,
  spec: VehicleFittingSpec,
  blueprint: NonNullable<ReturnType<Registry['vehicleBlueprints']['get']>>,
  stateDef: ReturnType<Registry['vehicleStates']['get']>,
) => {
  const gone = stateDef
    ? surelyGone(registry, stateDef, blueprint, spec)
    : fallenWith(blueprint.fittings, spec.removed ?? []);
  const present = blueprint.fittings.filter(({ id }) => !gone.has(id));
  const presentIds = new Set(present.map(({ id }) => id));
  const includeKit = (stateDef?.kit ?? 1) > 0;
  return present.map((fitting) => {
    const partDef = registry.items.get(fitting.part)?.vehicle;
    const service = fitting.service ?? partDef?.service;
    const ownRemovable = Boolean(
      partDef?.mount &&
        service &&
        partDef.mount === service.mount &&
        (fitting.service || partDef.addon) &&
        !partNeedsLiftingGear(registry, fitting.part),
    );
    const possible = stateDef
      ? mostItCouldLose(registry, stateDef, blueprint, { ...spec, open: [...(spec.open ?? []), fitting.id] })
      : gone;
    const blockedBy = present
      .filter((other) => other.id !== fitting.id && other.supportedBy.includes(fitting.id) && !possible.has(other.id))
      .map((other) => other.id);
    const stowed: VehicleStowedEntry[] = includeKit
      ? Object.entries(fitting.stowed ?? {}).map(([slot, item]) => ({
          item,
          ...(fitting.stowedFill?.[slot] ? { fillRange: fitting.stowedFill[slot] } : {}),
        }))
      : [];
    return {
      id: fitting.id,
      part: fitting.part,
      supportedBy: fitting.supportedBy.filter((support) => presentIds.has(support)),
      blockedBy,
      ownRemovable,
      ...(fitting.service ? { serviceMount: fitting.service.mount } : {}),
      qualities: Object.entries(service?.qualities ?? {}),
      stowed,
    };
  });
};

export const vehicleFittingPlan = (registry: Registry, spec: VehicleFittingSpec): readonly VehicleFittingPlan[] => {
  const blueprint = registry.vehicleBlueprints.get(spec.blueprint);
  if (!blueprint) {
    return [];
  }
  const stateDef = spec.state === undefined ? undefined : registry.vehicleStates.get(spec.state);
  const raw = buildRawFittingEntries(registry, spec, blueprint, stateDef);
  const peelable = computePeelableFittingIds(raw);
  return raw.map(({ ownRemovable: _own, ...rest }) => ({ ...rest, removable: peelable.has(rest.id) }));
};

export const cachedVehicleFittingPlan = (
  index: StaticReachabilityIndex,
  spec: VehicleFittingSpec,
): readonly VehicleFittingPlan[] => {
  const key = vehicleFittingSpecKey(spec);
  const cached = index.vehicleFittingPlanCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  const plan = vehicleFittingPlan(index.registry, spec);
  index.vehicleFittingPlanCache.set(key, plan);
  return plan;
};

export interface TemplatePieceSummary {
  readonly furniture: string;
  readonly pos: readonly [number, number, number];
  readonly size: readonly [number, number, number];
  readonly fixed?: true | undefined;
  readonly wear?: number | undefined;
  readonly loot?: string | undefined;
  readonly lootUsage?: LootContext['usage'] | undefined;
  readonly lootDepth?: CompiledTemplate['pieces'][number]['lootDepth'];
  readonly items?: readonly FixedLootItemDef[] | undefined;
  readonly lockId?: string | undefined;
  readonly boardingType?: string | undefined;
  readonly stored?: number | undefined;
}

export interface TemplateGroundLootSummary {
  readonly supply: GroundLootSupply;
  readonly lootUsage?: LootContext['usage'] | undefined;
  readonly lootDepth?: NonNullable<CompiledTemplate['groundLoot']>[number]['lootDepth'];
}

export interface TemplateSummary {
  readonly id: string;
  readonly size: readonly [number, number, number];
  readonly lootContext: CompiledTemplate['lootContext'];
  readonly pieces: readonly TemplatePieceSummary[];
  readonly groundLoot: readonly TemplateGroundLootSummary[];
  readonly vehicles: readonly VehicleFittingSpec[];
  readonly spawns: readonly { readonly actor: string; readonly outfitMix?: string | undefined }[];
  readonly blocks: readonly string[];
  readonly hasSolid: boolean;
}

export interface BlockRecoverySummary {
  readonly directYields: readonly string[];
  readonly burnYields: readonly string[];
}

export interface QualityToolEntry {
  readonly item: string;
  readonly level: number;
  readonly hasConsumableSlot: boolean;
}

export interface SkillUnlockEntry {
  readonly recipe: string;
  readonly level: number;
}

export interface ItemDeriver {
  readonly source: string;
  readonly kind: 'serving' | 'unpack' | 'salvage' | 'disassembly';
  readonly count: number;
}

export interface MeleeBlowItemEntry {
  readonly item: string;
  readonly impulse: number;
  readonly damageKind: string;
  readonly maxChargeMultiplier: number;
  readonly zeroWear: boolean;
}

export interface CutToolBlowItemEntry {
  readonly item: string;
  readonly strength: number;
  readonly damageKind: string;
}

export interface PlayerRepairTuning {
  readonly repairCeiling: string;
  readonly conditionBands: readonly { readonly from: number; readonly word: string }[];
}

export interface ActorReachabilitySummary {
  readonly id: string;
  readonly authoredOnly: boolean;
  readonly spawnWeight: number;
  readonly loot?: string | undefined;
  readonly wearSlots: readonly string[];
  readonly outfitBagMax?: number | undefined;
  readonly canBashObstacle: boolean;
  readonly bashStrike?: string | undefined;
  readonly hostile: boolean;
  readonly attackMoveStrikes: readonly string[];
  readonly pounceMoveStrikes: readonly string[];
  readonly acidSpitMoves: readonly { readonly damage: number; readonly damageKind: string }[];
  readonly acidSpitPuddle?: { readonly damagePerSimSecond: number; readonly damageKind: string } | undefined;
  readonly dismember?: { readonly quality: string; readonly level: number } | undefined;
}

export interface StaticReachabilityIndex {
  readonly registry: Registry;
  readonly attachmentByModelAttachmentId: ReadonlyMap<string, string>;
  readonly settlementHordeClaimants: readonly string[];
  readonly ordinarySpawnWeights: ReadonlyMap<string, number>;
  readonly actorsById: ReadonlyMap<string, ActorReachabilitySummary>;
  readonly playerInventoryClaimants: readonly string[];
  readonly playerRepairTuning?: PlayerRepairTuning | undefined;
  readonly playerBodyClaimants: readonly string[];
  readonly playerOuterWearMultiplier?: Readonly<Record<string, number>> | undefined;
  readonly defaultFittedByItem: ReadonlyMap<string, readonly { readonly slot: string; readonly item: string }[]>;
  readonly firearmCalibre: ReadonlyMap<string, string>;
  readonly firearmsByCalibre: ReadonlyMap<string, readonly string[]>;
  readonly magazineWellCalibre: ReadonlyMap<string, string>;
  readonly magazinesByCalibre: ReadonlyMap<string, readonly string[]>;
  readonly ammoByCalibre: ReadonlyMap<string, readonly string[]>;
  readonly calibreBySpentCase: ReadonlyMap<string, string>;
  readonly longGuns: ReadonlySet<string>;
  readonly longGunsByLightMountKind: ReadonlyMap<string, readonly string[]>;
  readonly firearmsAcceptingAttachment: ReadonlyMap<string, readonly string[]>;
  readonly devicesAcceptingConsumable: ReadonlyMap<string, readonly string[]>;
  readonly chargersAcceptingCell: ReadonlyMap<string, readonly string[]>;
  readonly vesselsByInitialLiquid: ReadonlyMap<string, readonly string[]>;
  readonly initialLiquidByVessel: ReadonlyMap<string, string>;
  readonly fillableVesselsByLiquid: ReadonlyMap<string, readonly string[]>;
  readonly anyFillableVessels: readonly string[];
  readonly cableItems: ReadonlySet<string>;
  readonly meleeBlowItems: readonly MeleeBlowItemEntry[];
  readonly cutToolBlowItems: readonly CutToolBlowItemEntry[];
  readonly itemsByQuality: ReadonlyMap<string, readonly QualityToolEntry[]>;
  readonly furnitureByWorkstation: ReadonlyMap<string, readonly string[]>;
  readonly partBlueprintByFurniture: ReadonlyMap<string, PartBlueprintDef>;
  readonly furnitureAcceptingPart: ReadonlyMap<string, readonly string[]>;
  readonly booksByRecipe: ReadonlyMap<string, readonly string[]>;
  readonly recipesByBook: ReadonlyMap<string, readonly string[]>;
  readonly rubbleIds: ReadonlySet<string>;
  readonly blockRecovery: ReadonlyMap<string, BlockRecoverySummary>;
  // Reverse dependency indices for indexed incremental closure:
  readonly recipesByInputItem: ReadonlyMap<string, readonly string[]>;
  readonly recipesByInputLiquid: ReadonlyMap<string, readonly string[]>;
  readonly recipesByResultItem: ReadonlyMap<string, readonly string[]>;
  readonly recipesByWorkstation: ReadonlyMap<string, readonly string[]>;
  readonly recipesByQuality: ReadonlyMap<string, readonly string[]>;
  readonly recipesBySkillUnlock: ReadonlyMap<string, readonly SkillUnlockEntry[]>;
  readonly recipesByRequiredSkill: ReadonlyMap<string, readonly string[]>;
  readonly recipesByRepairTargetItem: ReadonlyMap<string, readonly string[]>;
  readonly recipesByRepairTargetEntity: ReadonlyMap<string, readonly string[]>;
  readonly recipesByRepairTargetBlock: ReadonlyMap<string, readonly string[]>;
  readonly recipesNoInputs: readonly string[];
  readonly itemsByDisassemblyQuality: ReadonlyMap<string, readonly string[]>;
  readonly itemsByDisassemblySkill: ReadonlyMap<string, readonly string[]>;
  readonly itemsByUnpackQuality: ReadonlyMap<string, readonly string[]>;
  readonly itemDeriversByOutput: ReadonlyMap<string, readonly ItemDeriver[]>;
  readonly furnitureByTakeApartQuality: ReadonlyMap<string, readonly string[]>;
  readonly furnitureByTakeApartSkill: ReadonlyMap<string, readonly string[]>;
  readonly furnitureByPartServiceQuality: ReadonlyMap<string, readonly string[]>;
  readonly furnitureByPartServiceSkill: ReadonlyMap<string, readonly string[]>;
  readonly boardingsByTakeApartQuality: ReadonlyMap<string, readonly string[]>;
  readonly boardingsByTakeApartSkill: ReadonlyMap<string, readonly string[]>;
  readonly templateSummaries: Map<CompiledTemplate, TemplateSummary>;
  readonly vehicleFittingPlanCache: Map<string, readonly VehicleFittingPlan[]>;
}

const pushMapList = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  const list = map.get(key);
  if (list) {
    list.push(value);
  } else {
    map.set(key, [value]);
  }
};

const uniqueListSets = new WeakMap<unknown[], Set<unknown>>();

const pushUniqueMapList = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  const list = map.get(key);
  if (!list) {
    const next = [value];
    map.set(key, next);
    uniqueListSets.set(next, new Set<unknown>([value]));
    return;
  }
  let seen = uniqueListSets.get(list);
  if (!seen) {
    seen = new Set<unknown>(list);
    uniqueListSets.set(list, seen);
  }
  if (!seen.has(value)) {
    seen.add(value);
    list.push(value);
  }
};

const collectDirectBlockYields = (registry: Registry, startId: string, rubbleIds: ReadonlySet<string>): Set<string> => {
  const directYields = new Set<string>();
  const visited = new Set<string>([startId]);
  const queue: string[] = [startId];
  while (queue.length > 0) {
    const currentId = queue.pop()!;
    for (const entry of blockTransitions(registry, currentId, rubbleIds).yields) {
      for (const drop of entry.items) {
        directYields.add(drop.item);
      }
    }
    const currentBlock = registry.blocks[registry.blockIds.get(currentId) ?? -1];
    if (!currentBlock?.solid) {
      continue;
    }
    const fallsTo = blockFallResult(registry, currentBlock);
    if ('block' in fallsTo && registry.blockIds.has(fallsTo.block) && !visited.has(fallsTo.block)) {
      visited.add(fallsTo.block);
      queue.push(fallsTo.block);
    }
  }
  return directYields;
};

const collectBurnBlockYields = (
  registry: Registry,
  startId: string,
  rubbleIds: ReadonlySet<string>,
  directYields: ReadonlySet<string>,
): Set<string> => {
  const burnYields = new Set<string>();
  const visited = new Set<string>([startId]);
  const queue: string[] = [startId];
  while (queue.length > 0) {
    const currentId = queue.pop()!;
    const step = blockTransitions(registry, currentId, rubbleIds);
    for (const entry of step.yields) {
      for (const drop of entry.items) {
        if (!directYields.has(drop.item)) {
          burnYields.add(drop.item);
        }
      }
    }
    for (const next of step.nextBlocks) {
      if (!visited.has(next)) {
        visited.add(next);
        queue.push(next);
      }
    }
  }
  return burnYields;
};

const computeBlockRecovery = (
  registry: Registry,
  rubbleIds: ReadonlySet<string>,
): Map<string, BlockRecoverySummary> => {
  const result = new Map<string, BlockRecoverySummary>();
  for (const block of registry.blocks) {
    const directYields = collectDirectBlockYields(registry, block.id, rubbleIds);
    const burnYields = collectBurnBlockYields(registry, block.id, rubbleIds, directYields);
    if (directYields.size > 0 || burnYields.size > 0) {
      result.set(block.id, { directYields: [...directYields], burnYields: [...burnYields] });
    }
  }
  return result;
};

const collectGunAttachments = (
  item: ItemDef,
  gun: NonNullable<ReturnType<Registry['models']['get']>>['gun'],
  attachmentByModelAttachmentId: ReadonlyMap<string, string>,
): {
  readonly defaults: { readonly slot: string; readonly item: string }[];
  readonly acceptedItems: string[];
} => {
  const defaults: { readonly slot: string; readonly item: string }[] = [];
  const acceptedIds = new Set<string>();
  for (const fitted of gun?.attachments ?? []) {
    const child = attachmentByModelAttachmentId.get(fitted.id);
    if (child !== undefined) {
      defaults.push({ slot: fitted.mountedAt, item: child });
      acceptedIds.add(fitted.id);
    }
  }
  if (!item.firearm) {
    return { defaults, acceptedItems: [] };
  }
  for (const ids of Object.values(gun?.compatibility ?? {})) {
    for (const id of ids) {
      acceptedIds.add(id);
    }
  }
  const acceptedItems: string[] = [];
  for (const attachmentId of acceptedIds) {
    const attachmentItem = attachmentByModelAttachmentId.get(attachmentId);
    if (attachmentItem !== undefined) {
      acceptedItems.push(attachmentItem);
    }
  }
  return { defaults, acceptedItems };
};

const indexAttachments = (
  registry: Registry,
  attachmentByModelAttachmentId: ReadonlyMap<string, string>,
): {
  defaultFittedByItem: Map<string, { readonly slot: string; readonly item: string }[]>;
  firearmsAcceptingAttachment: Map<string, string[]>;
} => {
  const defaultFittedByItem = new Map<string, { readonly slot: string; readonly item: string }[]>();
  const firearmsAcceptingAttachment = new Map<string, string[]>();
  for (const item of registry.items.values()) {
    const gun = item.model === undefined ? undefined : registry.models.get(item.model)?.gun;
    if (!gun) {
      continue;
    }
    const { defaults, acceptedItems } = collectGunAttachments(item, gun, attachmentByModelAttachmentId);
    if (defaults.length > 0) {
      defaultFittedByItem.set(item.id, defaults);
    }
    for (const attachmentItem of acceptedItems) {
      pushMapList(firearmsAcceptingAttachment, attachmentItem, item.id);
    }
  }
  return { defaultFittedByItem, firearmsAcceptingAttachment };
};

interface ItemCapabilityMaps {
  readonly attachmentByModelAttachmentId: Map<string, string>;
  readonly firearmCalibre: Map<string, string>;
  readonly firearmsByCalibre: Map<string, string[]>;
  readonly wellCalibre: Map<string, string>;
  readonly magazinesByCalibre: Map<string, string[]>;
  readonly ammoByCalibre: Map<string, string[]>;
  readonly longGuns: Set<string>;
  readonly longGunsByLightMountKind: Map<string, string[]>;
  readonly devicesAcceptingConsumable: Map<string, string[]>;
  readonly vesselsByInitialLiquid: Map<string, string[]>;
  readonly initialLiquidByVessel: Map<string, string>;
  readonly fillableVesselsByLiquid: Map<string, string[]>;
  readonly anyFillableVessels: string[];
  readonly cableItems: Set<string>;
  readonly meleeBlowItems: MeleeBlowItemEntry[];
  readonly cutToolBlowItems: CutToolBlowItemEntry[];
  readonly itemsByQuality: Map<string, QualityToolEntry[]>;
  readonly booksByRecipe: Map<string, string[]>;
  readonly recipesByBook: Map<string, string[]>;
  readonly itemsByDisassemblyQuality: Map<string, string[]>;
  readonly itemsByDisassemblySkill: Map<string, string[]>;
  readonly itemsByUnpackQuality: Map<string, string[]>;
  readonly itemDeriversByOutput: Map<string, ItemDeriver[]>;
}

const indexFirearmItem = (registry: Registry, item: ItemDef, maps: ItemCapabilityMaps): void => {
  const gun = item.model === undefined ? undefined : registry.models.get(item.model)?.gun;
  const attachmentId = gun?.attachment?.id;
  if (attachmentId !== undefined && !maps.attachmentByModelAttachmentId.has(attachmentId)) {
    maps.attachmentByModelAttachmentId.set(attachmentId, item.id);
  }
  if (item.firearm && gun?.calibre) {
    maps.firearmCalibre.set(item.id, gun.calibre);
    pushMapList(maps.firearmsByCalibre, gun.calibre, item.id);
  }
  const well = magazineWellCalibre(registry, item.id);
  if (well !== undefined) {
    maps.wellCalibre.set(item.id, well);
  }
  const mag = magazineSpec(registry, item.id);
  if (mag !== undefined) {
    pushMapList(maps.magazinesByCalibre, mag.calibre, item.id);
  }
  if (item.ammo) {
    pushMapList(maps.ammoByCalibre, item.ammo.calibre, item.id);
  }
  if (isLongGun(item)) {
    maps.longGuns.add(item.id);
    if (item.lightMountSite) {
      pushMapList(maps.longGunsByLightMountKind, item.lightMountSite.kind, item.id);
    }
  }
};

const indexDisassemblyDependencies = (
  itemId: string,
  disassembly: NonNullable<ItemDef['disassembly']>,
  maps: ItemCapabilityMaps,
): void => {
  pushUniqueMapList(maps.itemsByDisassemblySkill, disassembly.skill, itemId);
  for (const quality of Object.keys(disassembly.qualities ?? {})) {
    pushUniqueMapList(maps.itemsByDisassemblyQuality, quality, itemId);
  }
  for (const row of disassembly.yields) {
    if (row.toolModifier) {
      pushUniqueMapList(maps.itemsByDisassemblyQuality, row.toolModifier.quality, itemId);
    }
  }
  if (disassembly.liquidRecovery?.toolModifier) {
    pushUniqueMapList(maps.itemsByDisassemblyQuality, disassembly.liquidRecovery.toolModifier.quality, itemId);
  }
};

const indexItemRecoveryDependencies = (item: ItemDef, maps: ItemCapabilityMaps): void => {
  if (item.serving?.empty !== undefined) {
    pushMapList(maps.itemDeriversByOutput, item.serving.empty, { source: item.id, kind: 'serving', count: 1 });
  }
  if (item.unpack) {
    pushMapList(maps.itemDeriversByOutput, item.unpack.item, {
      source: item.id,
      kind: 'unpack',
      count: item.unpack.count,
    });
  }
  for (const row of item.salvage ?? []) {
    pushMapList(maps.itemDeriversByOutput, row.item, { source: item.id, kind: 'salvage', count: row.count });
  }
  for (const quality of Object.keys(item.unpack?.qualities ?? {})) {
    pushUniqueMapList(maps.itemsByUnpackQuality, quality, item.id);
  }
  if (item.disassembly) {
    indexDisassemblyDependencies(item.id, item.disassembly, maps);
    for (const row of item.disassembly.yields) {
      pushMapList(maps.itemDeriversByOutput, row.item, { source: item.id, kind: 'disassembly', count: row.count });
    }
  }
  if (item.salvageLiquidRecovery) {
    pushUniqueMapList(maps.itemsByDisassemblySkill, item.salvageLiquidRecovery.skill, item.id);
    if (item.salvageLiquidRecovery.toolModifier) {
      pushUniqueMapList(maps.itemsByDisassemblyQuality, item.salvageLiquidRecovery.toolModifier.quality, item.id);
    }
  }
};

const indexVesselItem = (itemId: string, vessel: NonNullable<ItemDef['vessel']>, maps: ItemCapabilityMaps): void => {
  if (vessel.initialContents.kind === 'filled') {
    const { liquid } = vessel.initialContents;
    maps.initialLiquidByVessel.set(itemId, liquid);
    pushMapList(maps.vesselsByInitialLiquid, liquid, itemId);
  }
  if (vessel.accepts === 'any') {
    maps.anyFillableVessels.push(itemId);
    return;
  }
  for (const liquid of vessel.accepts) {
    pushUniqueMapList(maps.fillableVesselsByLiquid, liquid, itemId);
  }
};

const indexUtilityItem = (item: ItemDef, maps: ItemCapabilityMaps): void => {
  if (item.cable !== undefined) {
    maps.cableItems.add(item.id);
  }
  const melee = item.weapon?.melee;
  if (melee && melee.impulse > 0) {
    maps.meleeBlowItems.push({
      item: item.id,
      impulse: melee.impulse,
      damageKind: melee.type,
      maxChargeMultiplier: melee.charge?.impulseMultiplier ?? 1,
      zeroWear: (melee.wearPerHit ?? 0) === 0,
    });
  }
  const cut = item.tool?.cut;
  if (cut && cut.strength > 0) {
    maps.cutToolBlowItems.push({ item: item.id, strength: cut.strength, damageKind: cut.damageKind });
  }
  for (const accepted of item.consumableSlot?.accepts ?? []) {
    pushMapList(maps.devicesAcceptingConsumable, accepted, item.id);
  }
  if (item.vessel) {
    indexVesselItem(item.id, item.vessel, maps);
  }
  for (const [quality, level] of Object.entries(item.tool?.qualities ?? {})) {
    pushMapList(maps.itemsByQuality, quality, {
      item: item.id,
      level,
      hasConsumableSlot: item.consumableSlot !== undefined,
    });
  }
  if (item.book) {
    maps.recipesByBook.set(item.id, [...item.book.recipes]);
    for (const recipe of item.book.recipes) {
      pushMapList(maps.booksByRecipe, recipe, item.id);
    }
  }
  indexItemRecoveryDependencies(item, maps);
};

interface FurnitureIndexOut {
  readonly partBlueprintByFurniture: Map<string, PartBlueprintDef>;
  readonly furnitureAcceptingPart: Map<string, string[]>;
  readonly furnitureByPartServiceQuality: Map<string, string[]>;
  readonly furnitureByPartServiceSkill: Map<string, string[]>;
}

const indexFurnitureHousing = (
  registry: Registry,
  furnitureId: string,
  blueprintId: string,
  out: FurnitureIndexOut,
): void => {
  const blueprint = registry.partBlueprints.get(blueprintId);
  if (!blueprint) {
    return;
  }
  out.partBlueprintByFurniture.set(furnitureId, blueprint);
  const accepted = new Set<string>();
  for (const slot of blueprint.slots) {
    for (const part of slot.accepts) {
      accepted.add(part);
    }
    for (const quality of Object.keys(slot.service.qualities)) {
      pushUniqueMapList(out.furnitureByPartServiceQuality, quality, furnitureId);
    }
    for (const skill of Object.keys(slot.service.skills)) {
      pushUniqueMapList(out.furnitureByPartServiceSkill, skill, furnitureId);
    }
  }
  for (const part of accepted) {
    pushMapList(out.furnitureAcceptingPart, part, furnitureId);
  }
};

const indexFurnitureTakeApartYield = (
  furnitureId: string,
  yieldWork: NonNullable<NonNullable<FurnitureDef['takeApart']>['yield']>,
  byQuality: Map<string, string[]>,
  bySkill: Map<string, string[]>,
): void => {
  pushUniqueMapList(bySkill, yieldWork.skill, furnitureId);
  for (const quality of Object.keys(yieldWork.qualities ?? {})) {
    pushUniqueMapList(byQuality, quality, furnitureId);
  }
  for (const row of yieldWork.yields) {
    if (row.toolModifier) {
      pushUniqueMapList(byQuality, row.toolModifier.quality, furnitureId);
    }
  }
};

const indexFurnitureCapabilities = (registry: Registry) => {
  const furnitureByWorkstation = new Map<string, string[]>();
  const partBlueprintByFurniture = new Map<string, PartBlueprintDef>();
  const furnitureAcceptingPart = new Map<string, string[]>();
  const chargersAcceptingCell = new Map<string, string[]>();
  const furnitureByTakeApartQuality = new Map<string, string[]>();
  const furnitureByTakeApartSkill = new Map<string, string[]>();
  const furnitureByPartServiceQuality = new Map<string, string[]>();
  const furnitureByPartServiceSkill = new Map<string, string[]>();

  for (const furniture of registry.furniture.values()) {
    if (furniture.workstation) {
      pushMapList(furnitureByWorkstation, furniture.workstation.id, furniture.id);
    }
    if (furniture.takeApart?.parts !== undefined) {
      indexFurnitureHousing(registry, furniture.id, furniture.takeApart.parts, {
        partBlueprintByFurniture,
        furnitureAcceptingPart,
        furnitureByPartServiceQuality,
        furnitureByPartServiceSkill,
      });
    }
    if (furniture.takeApart?.yield) {
      indexFurnitureTakeApartYield(
        furniture.id,
        furniture.takeApart.yield,
        furnitureByTakeApartQuality,
        furnitureByTakeApartSkill,
      );
    }
    for (const cell of furniture.charger ? (furniture.container?.accepts ?? []) : []) {
      pushMapList(chargersAcceptingCell, cell, furniture.id);
    }
  }
  return {
    furnitureByWorkstation,
    partBlueprintByFurniture,
    furnitureAcceptingPart,
    chargersAcceptingCell,
    furnitureByTakeApartQuality,
    furnitureByTakeApartSkill,
    furnitureByPartServiceQuality,
    furnitureByPartServiceSkill,
  };
};

const indexBoardingCapabilities = (registry: Registry) => {
  const boardingsByTakeApartQuality = new Map<string, string[]>();
  const boardingsByTakeApartSkill = new Map<string, string[]>();
  for (const boarding of registry.boardings.values()) {
    const work = boarding.takeApart;
    if (!work) {
      continue;
    }
    pushUniqueMapList(boardingsByTakeApartSkill, work.skill, boarding.id);
    for (const quality of Object.keys(work.qualities ?? {})) {
      pushUniqueMapList(boardingsByTakeApartQuality, quality, boarding.id);
    }
    for (const row of work.yields) {
      if (row.toolModifier) {
        pushUniqueMapList(boardingsByTakeApartQuality, row.toolModifier.quality, boarding.id);
      }
    }
  }
  return { boardingsByTakeApartQuality, boardingsByTakeApartSkill };
};

interface RecipeIndexOut {
  readonly recipesByInputItem: Map<string, string[]>;
  readonly recipesByInputLiquid: Map<string, string[]>;
  readonly recipesByResultItem: Map<string, string[]>;
  readonly recipesByWorkstation: Map<string, string[]>;
  readonly recipesByQuality: Map<string, string[]>;
  readonly recipesBySkillUnlock: Map<string, SkillUnlockEntry[]>;
  readonly recipesByRequiredSkill: Map<string, string[]>;
  readonly recipesByRepairTargetItem: Map<string, string[]>;
  readonly recipesByRepairTargetEntity: Map<string, string[]>;
  readonly recipesByRepairTargetBlock: Map<string, string[]>;
  readonly recipesNoInputs: string[];
}

const indexRecipeComponents = (recipe: RecipeDef, out: RecipeIndexOut): void => {
  if (recipe.components.length === 0) {
    out.recipesNoInputs.push(recipe.id);
    return;
  }
  for (const group of recipe.components) {
    for (const alt of group) {
      if ('item' in alt) {
        pushUniqueMapList(out.recipesByInputItem, alt.item, recipe.id);
      } else {
        pushUniqueMapList(out.recipesByInputLiquid, alt.liquid, recipe.id);
      }
    }
  }
};

const indexRecipeRepairTarget = (recipe: RecipeDef, out: RecipeIndexOut): void => {
  if (!(recipe.kind === 'repair' || recipe.activation === 'sharpen')) {
    return;
  }
  if (recipe.repair?.entity !== undefined) {
    pushUniqueMapList(out.recipesByRepairTargetEntity, recipe.repair.entity, recipe.id);
  } else if (recipe.repair?.block !== undefined) {
    pushUniqueMapList(out.recipesByRepairTargetBlock, recipe.repair.block, recipe.id);
  } else if ('item' in recipe.result) {
    pushUniqueMapList(out.recipesByRepairTargetItem, recipe.result.item, recipe.id);
  }
};

const indexSingleRecipe = (recipe: RecipeDef, out: RecipeIndexOut): void => {
  indexRecipeComponents(recipe, out);
  if (!(recipe.kind === 'repair' || recipe.activation === 'sharpen') && 'item' in recipe.result) {
    pushUniqueMapList(out.recipesByResultItem, recipe.result.item, recipe.id);
  }
  if (typeof recipe.workstation === 'string') {
    pushUniqueMapList(out.recipesByWorkstation, recipe.workstation, recipe.id);
  }
  for (const quality of Object.keys(recipe.qualities)) {
    pushUniqueMapList(out.recipesByQuality, quality, recipe.id);
  }
  if (recipe.skillUnlock) {
    pushMapList(out.recipesBySkillUnlock, recipe.skillUnlock.skill, {
      recipe: recipe.id,
      level: recipe.skillUnlock.level,
    });
  }
  for (const role of Object.keys(recipe.skills)) {
    pushUniqueMapList(out.recipesByRequiredSkill, role, recipe.id);
  }
  indexRecipeRepairTarget(recipe, out);
};

const indexRecipes = (registry: Registry) => {
  const out = {
    recipesByInputItem: new Map<string, string[]>(),
    recipesByInputLiquid: new Map<string, string[]>(),
    recipesByResultItem: new Map<string, string[]>(),
    recipesByWorkstation: new Map<string, string[]>(),
    recipesByQuality: new Map<string, string[]>(),
    recipesBySkillUnlock: new Map<string, SkillUnlockEntry[]>(),
    recipesByRequiredSkill: new Map<string, string[]>(),
    recipesByRepairTargetItem: new Map<string, string[]>(),
    recipesByRepairTargetEntity: new Map<string, string[]>(),
    recipesByRepairTargetBlock: new Map<string, string[]>(),
    recipesNoInputs: [] as string[],
  };
  for (const recipe of registry.recipes.values()) {
    indexSingleRecipe(recipe, out);
  }
  for (const entries of out.recipesBySkillUnlock.values()) {
    entries.sort((a, b) => a.level - b.level);
  }
  return out;
};

const actorSummaryCanBashObstacle = (actor: NonNullable<ReturnType<Registry['actors']['get']>>): boolean => {
  const intervals = actor.agent?.obstacleBashIntervalSimSeconds;
  if (!(actor.bashStrike !== undefined && intervals)) {
    return false;
  }
  return (
    intervals.chase !== null || intervals.noise !== null || intervals.release !== null || intervals.investigate !== null
  );
};

const summarizeActorForReachability = (
  actor: NonNullable<ReturnType<Registry['actors']['get']>>,
): ActorReachabilitySummary => ({
  id: actor.id,
  authoredOnly: actor.authoredOnly === true,
  spawnWeight: actor.spawnWeight,
  ...(actor.loot === undefined ? {} : { loot: actor.loot }),
  wearSlots: [...actor.wearSlots],
  ...(actor.outfitBag === undefined ? {} : { outfitBagMax: actor.outfitBag.max }),
  canBashObstacle: actorSummaryCanBashObstacle(actor),
  ...(actor.bashStrike === undefined ? {} : { bashStrike: actor.bashStrike }),
  hostile: Boolean(
    actor.attack !== undefined ||
      actor.abilities.includes('acidSpit') ||
      actor.abilities.includes('pounce') ||
      actor.agent !== undefined,
  ),
  attackMoveStrikes: (actor.attack?.moves ?? []).map((move) => move.strike),
  pounceMoveStrikes: (actor.pounce?.moves ?? []).map((move) => move.strike),
  acidSpitMoves: (actor.acidSpit?.moves ?? []).map((move) => ({
    damage: move.damage,
    damageKind: move.damageKind,
  })),
  ...(actor.acidSpit === undefined
    ? {}
    : {
        acidSpitPuddle: {
          damagePerSimSecond: actor.acidSpit.puddle.damagePerSimSecond,
          damageKind: actor.acidSpit.puddle.damageKind,
        },
      }),
  ...(actor.downed?.dismember === undefined
    ? {}
    : {
        dismember: {
          quality: actor.downed.dismember.quality,
          level: actor.downed.dismember.level,
        },
      }),
});

const indexActorAndPlayerSummaries = (registry: Registry) => {
  const settlementHordeClaimants: string[] = [];
  const ordinarySpawnWeightEntries: [string, number][] = [];
  const actorsById = new Map<string, ActorReachabilitySummary>();
  for (const [actorId, actor] of registry.actors) {
    actorsById.set(actorId, summarizeActorForReachability(actor));
    if (actor.capability?.includes('settlementHorde')) {
      settlementHordeClaimants.push(actor.id);
    }
    if (!actor.authoredOnly) {
      ordinarySpawnWeightEntries.push([actorId, actor.spawnWeight]);
    }
  }
  settlementHordeClaimants.sort(compareCodeUnits);
  ordinarySpawnWeightEntries.sort(([a], [b]) => compareCodeUnits(a, b));
  const ordinarySpawnWeights = new Map<string, number>(ordinarySpawnWeightEntries);

  const playerInventoryClaimants: string[] = [];
  let playerRepairTuning: PlayerRepairTuning | undefined;
  for (const [id, entry] of registry.inventory) {
    if (entry.capability?.includes('player')) {
      playerInventoryClaimants.push(id);
      playerRepairTuning = {
        repairCeiling: entry.repairCeiling,
        conditionBands: entry.conditionBands.map(({ from, word }) => ({ from, word })),
      };
    }
  }
  playerInventoryClaimants.sort(compareCodeUnits);
  if (playerInventoryClaimants.length !== 1) {
    playerRepairTuning = undefined;
  }

  const playerBodyClaimants: string[] = [];
  let playerOuterWearMultiplier: Readonly<Record<string, number>> | undefined;
  for (const [id, entry] of registry.body) {
    if (entry.capability?.includes('player')) {
      playerBodyClaimants.push(id);
      playerOuterWearMultiplier = entry.outerWearMultiplier;
    }
  }
  playerBodyClaimants.sort(compareCodeUnits);
  if (playerBodyClaimants.length !== 1) {
    playerOuterWearMultiplier = undefined;
  }

  return {
    settlementHordeClaimants,
    ordinarySpawnWeights,
    actorsById,
    playerInventoryClaimants,
    playerRepairTuning,
    playerBodyClaimants,
    playerOuterWearMultiplier,
  };
};

export const buildStaticIndex = (registry: Registry): StaticReachabilityIndex => {
  const maps: ItemCapabilityMaps = {
    attachmentByModelAttachmentId: new Map(),
    firearmCalibre: new Map(),
    firearmsByCalibre: new Map(),
    wellCalibre: new Map(),
    magazinesByCalibre: new Map(),
    ammoByCalibre: new Map(),
    longGuns: new Set(),
    longGunsByLightMountKind: new Map(),
    devicesAcceptingConsumable: new Map(),
    vesselsByInitialLiquid: new Map(),
    initialLiquidByVessel: new Map(),
    fillableVesselsByLiquid: new Map(),
    anyFillableVessels: [],
    cableItems: new Set(),
    meleeBlowItems: [],
    cutToolBlowItems: [],
    itemsByQuality: new Map(),
    booksByRecipe: new Map(),
    recipesByBook: new Map(),
    itemsByDisassemblyQuality: new Map(),
    itemsByDisassemblySkill: new Map(),
    itemsByUnpackQuality: new Map(),
    itemDeriversByOutput: new Map(),
  };

  for (const item of registry.items.values()) {
    indexFirearmItem(registry, item, maps);
    indexUtilityItem(item, maps);
  }

  const { defaultFittedByItem, firearmsAcceptingAttachment } = indexAttachments(
    registry,
    maps.attachmentByModelAttachmentId,
  );
  const furnitureMaps = indexFurnitureCapabilities(registry);
  const boardingMaps = indexBoardingCapabilities(registry);
  const recipeMaps = indexRecipes(registry);
  const rubbleIds = rubbleBlockIds(registry);
  const blockRecovery = computeBlockRecovery(registry, rubbleIds);

  const calibreBySpentCase = new Map<string, string>();
  for (const calibre of maps.ammoByCalibre.keys()) {
    calibreBySpentCase.set(spentCaseId(calibre), calibre);
  }
  for (const calibre of maps.firearmsByCalibre.keys()) {
    calibreBySpentCase.set(spentCaseId(calibre), calibre);
  }

  const actorAndPlayer = indexActorAndPlayerSummaries(registry);

  return {
    registry,
    attachmentByModelAttachmentId: maps.attachmentByModelAttachmentId,
    settlementHordeClaimants: actorAndPlayer.settlementHordeClaimants,
    ordinarySpawnWeights: actorAndPlayer.ordinarySpawnWeights,
    actorsById: actorAndPlayer.actorsById,
    playerInventoryClaimants: actorAndPlayer.playerInventoryClaimants,
    playerRepairTuning: actorAndPlayer.playerRepairTuning,
    playerBodyClaimants: actorAndPlayer.playerBodyClaimants,
    playerOuterWearMultiplier: actorAndPlayer.playerOuterWearMultiplier,
    defaultFittedByItem,
    firearmCalibre: maps.firearmCalibre,
    firearmsByCalibre: maps.firearmsByCalibre,
    magazineWellCalibre: maps.wellCalibre,
    magazinesByCalibre: maps.magazinesByCalibre,
    ammoByCalibre: maps.ammoByCalibre,
    calibreBySpentCase,
    longGuns: maps.longGuns,
    longGunsByLightMountKind: maps.longGunsByLightMountKind,
    firearmsAcceptingAttachment,
    devicesAcceptingConsumable: maps.devicesAcceptingConsumable,
    chargersAcceptingCell: furnitureMaps.chargersAcceptingCell,
    vesselsByInitialLiquid: maps.vesselsByInitialLiquid,
    initialLiquidByVessel: maps.initialLiquidByVessel,
    fillableVesselsByLiquid: maps.fillableVesselsByLiquid,
    anyFillableVessels: maps.anyFillableVessels,
    cableItems: maps.cableItems,
    meleeBlowItems: maps.meleeBlowItems,
    cutToolBlowItems: maps.cutToolBlowItems,
    itemsByQuality: maps.itemsByQuality,
    furnitureByWorkstation: furnitureMaps.furnitureByWorkstation,
    partBlueprintByFurniture: furnitureMaps.partBlueprintByFurniture,
    furnitureAcceptingPart: furnitureMaps.furnitureAcceptingPart,
    booksByRecipe: maps.booksByRecipe,
    recipesByBook: maps.recipesByBook,
    rubbleIds,
    blockRecovery,
    ...recipeMaps,
    itemsByDisassemblyQuality: maps.itemsByDisassemblyQuality,
    itemsByDisassemblySkill: maps.itemsByDisassemblySkill,
    itemsByUnpackQuality: maps.itemsByUnpackQuality,
    itemDeriversByOutput: maps.itemDeriversByOutput,
    furnitureByTakeApartQuality: furnitureMaps.furnitureByTakeApartQuality,
    furnitureByTakeApartSkill: furnitureMaps.furnitureByTakeApartSkill,
    furnitureByPartServiceQuality: furnitureMaps.furnitureByPartServiceQuality,
    furnitureByPartServiceSkill: furnitureMaps.furnitureByPartServiceSkill,
    ...boardingMaps,
    templateSummaries: new Map(),
    vehicleFittingPlanCache: new Map(),
  };
};

const summarizeTemplateBlocks = (
  registry: Registry,
  rawBlocks: CompiledTemplate['blocks'],
): { readonly blockIds: string[]; readonly hasSolid: boolean } => {
  const blockIds = new Set<string>();
  let hasSolid = false;
  for (const raw of rawBlocks) {
    if (raw === 0) {
      continue;
    }
    const def = registry.blocks[raw];
    if (def) {
      blockIds.add(def.id);
      if (def.solid) {
        hasSolid = true;
      }
    }
  }
  return { blockIds: [...blockIds], hasSolid };
};

const summarizeTemplatePiece = (
  registry: Registry,
  piece: CompiledTemplate['pieces'][number],
): { readonly summary: TemplatePieceSummary; readonly solid: boolean } => {
  const def = registry.furniture.get(piece.furniture);
  return {
    solid: Boolean(def && def.solid !== false),
    summary: {
      furniture: piece.furniture,
      pos: piece.pos,
      size: piece.size,
      ...(piece.fixed ? { fixed: true as const } : {}),
      ...(piece.wear === undefined ? {} : { wear: piece.wear }),
      ...(piece.loot === undefined ? {} : { loot: piece.loot }),
      ...(piece.lootUsage === undefined ? {} : { lootUsage: piece.lootUsage }),
      ...(piece.lootDepth === undefined ? {} : { lootDepth: piece.lootDepth }),
      ...(piece.items === undefined ? {} : { items: piece.items }),
      ...(piece.lock && def?.door ? { lockId: piece.lock.id } : {}),
      ...(piece.boarding ? { boardingType: piece.boarding.type } : {}),
      ...(piece.stored === undefined ? {} : { stored: piece.stored }),
    },
  };
};

export const summarizeTemplateDirect = (registry: Registry, template: CompiledTemplate): TemplateSummary => {
  const { blockIds, hasSolid: blockSolid } = summarizeTemplateBlocks(registry, template.blocks);
  let hasSolid = blockSolid;
  const pieces: TemplatePieceSummary[] = [];
  for (const piece of template.pieces) {
    const summarized = summarizeTemplatePiece(registry, piece);
    if (summarized.solid) {
      hasSolid = true;
    }
    pieces.push(summarized.summary);
  }
  const groundLoot: TemplateGroundLootSummary[] = (template.groundLoot ?? []).map((point) => ({
    supply: point.supply,
    ...(point.lootUsage === undefined ? {} : { lootUsage: point.lootUsage }),
    ...(point.lootDepth === undefined ? {} : { lootDepth: point.lootDepth }),
  }));
  const vehicles: VehicleFittingSpec[] = (template.vehicles ?? []).map((vehicle) => ({
    blueprint: vehicle.blueprint,
    ...(vehicle.state === undefined ? {} : { state: vehicle.state }),
    ...(vehicle.removed === undefined ? {} : { removed: vehicle.removed }),
    ...(vehicle.wear === undefined ? {} : { wear: vehicle.wear }),
    ...(vehicle.liquids === undefined ? {} : { liquids: vehicle.liquids }),
    ...(vehicle.charge === undefined ? {} : { charge: vehicle.charge }),
    ...(vehicle.open === undefined ? {} : { open: vehicle.open }),
  }));
  const spawns = template.spawns
    .filter((spawn) => spawn.chance > 0)
    .map((spawn) => ({
      actor: spawn.actor,
      ...(spawn.outfitMix === undefined ? {} : { outfitMix: spawn.outfitMix }),
    }));
  return {
    id: template.id,
    size: template.size,
    lootContext: template.lootContext,
    pieces,
    groundLoot,
    vehicles,
    spawns,
    blocks: blockIds,
    hasSolid,
  };
};

export const summarizeTemplate = (index: StaticReachabilityIndex, template: CompiledTemplate): TemplateSummary => {
  const cached = index.templateSummaries.get(template);
  if (cached) {
    return cached;
  }
  const summary = summarizeTemplateDirect(index.registry, template);
  index.templateSummaries.set(template, summary);
  return summary;
};

/**
 * Rebinds a precomputed static index to another view of the same immutable registry
 * (for example, a `RegistryReadMemo` recording proxy) with a fresh per-call template summary cache.
 */
export const withIndexRegistry = (index: StaticReachabilityIndex, registry: Registry): StaticReachabilityIndex => ({
  ...index,
  registry,
  templateSummaries: new Map(),
  vehicleFittingPlanCache: new Map(),
});

/**
 * Reads an actor's precomputed reachability summary without touching `registry.actors` for ordinary
 * (non-`authoredOnly`) actors whose reachability-relevant fields are captured in `reachabilityStaticKey`.
 * For `authoredOnly` or absent actors, records a targeted `registry.actors.get(actorId)` read so site-local
 * authored actors still invalidate cached checks when edited or added.
 */
export const readActorSummary = (
  index: StaticReachabilityIndex,
  actorId: string,
): ActorReachabilitySummary | undefined => {
  const summary = index.actorsById.get(actorId);
  if (summary === undefined || summary.authoredOnly) {
    void index.registry.actors.get(actorId);
  }
  return summary;
};

const serializeActorReachabilitySummary = (actor: ActorReachabilitySummary): string => {
  const acidMoves = actor.acidSpitMoves.map((move) => `${move.damageKind}:${move.damage}`).join(',');
  const acidPuddle = actor.acidSpitPuddle
    ? `${actor.acidSpitPuddle.damageKind}:${actor.acidSpitPuddle.damagePerSimSecond}`
    : '';
  const dismember = actor.dismember ? `${actor.dismember.quality}:${actor.dismember.level}` : '';
  return [
    actor.id,
    actor.spawnWeight,
    actor.loot ?? '',
    actor.wearSlots.join(','),
    actor.outfitBagMax ?? '',
    actor.canBashObstacle ? 1 : 0,
    actor.bashStrike ?? '',
    actor.hostile ? 1 : 0,
    actor.attackMoveStrikes.join(','),
    actor.pounceMoveStrikes.join(','),
    acidMoves,
    acidPuddle,
    dismember,
  ].join('/');
};

const serializeRepairTuning = (index: StaticReachabilityIndex): string => {
  if (index.playerInventoryClaimants.length > 1) {
    return `multi:${index.playerInventoryClaimants.join(',')}`;
  }
  if (index.playerRepairTuning === undefined) {
    return 'none';
  }
  const bands = index.playerRepairTuning.conditionBands.map((band) => `${band.word}=${band.from}`).join(',');
  return `${index.playerRepairTuning.repairCeiling};${bands}`;
};

const serializeOuterWearMultiplier = (index: StaticReachabilityIndex): string => {
  if (index.playerBodyClaimants.length > 1) {
    return `multi:${index.playerBodyClaimants.join(',')}`;
  }
  if (index.playerOuterWearMultiplier === undefined) {
    return 'none';
  }
  return Object.entries(index.playerOuterWearMultiplier)
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([kind, mult]) => `${kind}=${mult}`)
    .join(',');
};

/**
 * Compact canonical key for cross-section static lookups built into `StaticReachabilityIndex` (`items`+`models`
 * gun-attachment bindings, `actors` `settlementHorde` capability claimants, non-`authoredOnly` actor
 * reachability summaries, player repair tuning from `inventory`, and player `outerWearMultiplier` from `body`).
 * Including this key in a `RegistryReadMemo` cache ID invalidates cached reachability results whenever any
 * reachability-relevant binding changes without recording whole-map reads on `items`, `models`, `actors`,
 * `inventory`, or `body`.
 */
export const reachabilityStaticKey = (index: StaticReachabilityIndex): string => {
  const att = [...index.attachmentByModelAttachmentId.entries()]
    .sort(([a], [b]) => compareCodeUnits(a, b))
    .map(([attId, itemId]) => `${attId}=${itemId}`)
    .join(',');
  const actors = [...index.ordinarySpawnWeights.keys()]
    .map((actorId) => serializeActorReachabilitySummary(index.actorsById.get(actorId)!))
    .join(';');
  return [
    `att:${att}`,
    `horde:${index.settlementHordeClaimants.join(',')}`,
    `actors:${actors}`,
    `inv:${serializeRepairTuning(index)}`,
    `ow:${serializeOuterWearMultiplier(index)}`,
  ].join('|');
};

export interface ReachabilityReadSummary {
  readonly placedFurniture: ReadonlySet<string>;
  readonly found: ReadonlySet<string>;
  readonly placed: ReadonlySet<string>;
  readonly rolled: ReadonlySet<string>;
  readonly startCaseItems: ReadonlySet<string>;
  readonly vehicles: readonly { readonly blueprint: string }[];
}

const touchReadItems = (lists: readonly Iterable<string>[], touchItem: (id: string) => void): void => {
  for (const list of lists) {
    for (const itemId of list) {
      touchItem(itemId);
    }
  }
};

const touchReadFurniture = (reading: Registry, lists: readonly Iterable<string>[]): void => {
  const touched = new Set<string>();
  for (const list of lists) {
    for (const furnId of list) {
      if (touched.has(furnId)) {
        continue;
      }
      touched.add(furnId);
      const def = reading.furniture.get(furnId);
      if (def?.takeApart?.parts !== undefined) {
        void reading.partBlueprints.get(def.takeApart.parts);
      }
      if (def?.power?.device !== undefined) {
        void reading.powerDevices.get(def.power.device);
      }
    }
  }
};

const touchReadVehicles = (
  reading: Registry,
  vehicles: readonly { readonly blueprint: string; readonly state?: string | undefined }[],
  touchItem: (id: string) => void,
): void => {
  const touched = new Set<string>();
  const touchedStates = new Set<string>();
  for (const vehicle of vehicles) {
    if (vehicle.state !== undefined && !touchedStates.has(vehicle.state)) {
      touchedStates.add(vehicle.state);
      void reading.vehicleStates.get(vehicle.state);
    }
    if (touched.has(vehicle.blueprint)) {
      continue;
    }
    touched.add(vehicle.blueprint);
    for (const fitting of reading.vehicleBlueprints.get(vehicle.blueprint)?.fittings ?? []) {
      touchItem(fitting.part);
      for (const stowedItem of Object.values(fitting.stowed ?? {})) {
        touchItem(stowedItem);
      }
    }
  }
};

/**
 * Records exact `RegistryReadMemo` dependencies for a reachability check that reused a precomputed
 * `StaticReachabilityIndex`: whole-map reads only on the small global tables (materials, boardings, blocks,
 * melee classes, skills) plus per-key reads on every reached item, model, furniture, part blueprint, power
 * device, and vehicle blueprint. Player repair tuning, outer-wear multipliers, and non-`authoredOnly` actor
 * summaries are keyed via `reachabilityStaticKey`, so unrelated items, furniture, recipes, part blueprints,
 * non-reachability actor/body/inventory tuning, or authored-only look actors keep cached baseline checks valid.
 */
export const recordReachabilityStaticReads = (
  reading: Registry,
  summary: {
    readonly world: ReachabilityReadSummary;
    readonly items: Iterable<string>;
    readonly craftableEntities: Iterable<string>;
  },
): void => {
  void reading.furnitureMaterials.size;
  void reading.boardings.size;
  void reading.vehiclePartKinds.size;
  void reading.blockMaterials.size;
  void reading.meleeClasses.size;
  void reading.blocks.length;
  void reading.blockIds.size;
  void reading.skills.size;

  const touchedItems = new Set<string>();
  const touchItem = (itemId: string): void => {
    if (touchedItems.has(itemId)) {
      return;
    }
    touchedItems.add(itemId);
    const def = reading.items.get(itemId);
    if (def?.model !== undefined) {
      void reading.models.get(def.model);
    }
  };

  touchReadItems(
    [summary.world.found, summary.world.placed, summary.world.rolled, summary.world.startCaseItems, summary.items],
    touchItem,
  );
  touchReadFurniture(reading, [summary.world.placedFurniture, summary.craftableEntities]);
  touchReadVehicles(reading, summary.world.vehicles, touchItem);
};

/**
 * Records reads on every registry section that `buildStaticIndex` depends on, so a `RegistryReadMemo`
 * computation reusing a precomputed index still invalidates whenever any indexed section changes.
 */
export const touchStaticIndexSections = (registry: Registry): void => {
  void registry.actors.size;
  void registry.inventory.size;
  void registry.items.size;
  void registry.furniture.size;
  void registry.furnitureMaterials.size;
  void registry.boardings.size;
  void registry.recipes.size;
  void registry.partBlueprints.size;
  void registry.vehicleBlueprints.size;
  void registry.vehicleStates.size;
  void registry.vehiclePartKinds.size;
  void registry.blockMaterials.size;
  void registry.meleeClasses.size;
  void registry.body.size;
  void registry.models.size;
  void registry.blocks.length;
  void registry.blockIds.size;
  void registry.skills.size;
};
