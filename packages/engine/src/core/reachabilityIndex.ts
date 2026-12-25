// Precomputed per-registry static lookup tables shared across reachability checks.
// Built once per immutable registry (passed via `ReachabilityScope.index`) and never cached in a global
// `WeakMap<Registry, ...>` because unit tests mutate registries in place.

import type { ItemDef, Registry } from './content.ts';
import { isLongGun } from './firearmFitting.ts';
import type { LootContext } from './loot.ts';
import { magazineSpec, magazineWellCalibre } from './magazine.ts';
import { blockFallResult, blockTransitions, rubbleBlockIds } from './rubble.ts';
import type { FixedLootItemDef, GroundLootSupply, PartBlueprintDef } from './schema.ts';
import type { CompiledTemplate } from './templates.ts';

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

export interface VehicleStowedEntry {
  readonly item: string;
  readonly fillRange?: readonly [number, number] | undefined;
}

export interface VehicleFittingPlan {
  readonly id: string;
  readonly part: string;
  readonly supportedBy: readonly string[];
  /** Matches `Inventory.vehiclePlacementRefusal`: serviceable mount match and authored service or addon. */
  readonly removable: boolean;
  readonly qualities: readonly (readonly [string, number])[];
  readonly stowed: readonly VehicleStowedEntry[];
}

export const vehicleFittingPlan = (
  registry: Registry,
  blueprintId: string,
  removed?: readonly string[],
): readonly VehicleFittingPlan[] => {
  const blueprint = registry.vehicleBlueprints.get(blueprintId);
  if (!blueprint) {
    return [];
  }
  const gone = new Set(removed ?? []);
  const presentIds = new Set(blueprint.fittings.filter(({ id }) => !gone.has(id)).map(({ id }) => id));
  const plans: VehicleFittingPlan[] = [];
  for (const fitting of blueprint.fittings) {
    if (gone.has(fitting.id)) {
      continue;
    }
    const partDef = registry.items.get(fitting.part)?.vehicle;
    const service = fitting.service ?? partDef?.service;
    const removable = Boolean(
      partDef?.mount && service && partDef.mount === service.mount && (fitting.service || partDef.addon),
    );
    const stowed: VehicleStowedEntry[] = Object.entries(fitting.stowed ?? {}).map(([slot, item]) => ({
      item,
      ...(fitting.stowedFill?.[slot] ? { fillRange: fitting.stowedFill[slot] } : {}),
    }));
    plans.push({
      id: fitting.id,
      part: fitting.part,
      supportedBy: fitting.supportedBy.filter((support) => presentIds.has(support)),
      removable,
      qualities: Object.entries(service?.qualities ?? {}),
      stowed,
    });
  }
  return plans;
};

export interface TemplatePieceSummary {
  readonly furniture: string;
  readonly pos: readonly [number, number, number];
  readonly fixed?: true | undefined;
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
  readonly lootContext: CompiledTemplate['lootContext'];
  readonly pieces: readonly TemplatePieceSummary[];
  readonly groundLoot: readonly TemplateGroundLootSummary[];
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

export interface StaticReachabilityIndex {
  readonly registry: Registry;
  readonly attachmentByModelAttachmentId: ReadonlyMap<string, string>;
  readonly defaultFittedByItem: ReadonlyMap<string, readonly { readonly slot: string; readonly item: string }[]>;
  readonly firearmCalibre: ReadonlyMap<string, string>;
  readonly firearmsByCalibre: ReadonlyMap<string, readonly string[]>;
  readonly magazineWellCalibre: ReadonlyMap<string, string>;
  readonly magazinesByCalibre: ReadonlyMap<string, readonly string[]>;
  readonly ammoByCalibre: ReadonlyMap<string, readonly string[]>;
  readonly longGuns: ReadonlySet<string>;
  readonly longGunsByLightMountKind: ReadonlyMap<string, readonly string[]>;
  readonly firearmsAcceptingAttachment: ReadonlyMap<string, readonly string[]>;
  readonly devicesAcceptingConsumable: ReadonlyMap<string, readonly string[]>;
  readonly chargersAcceptingCell: ReadonlyMap<string, readonly string[]>;
  readonly vesselsByInitialLiquid: ReadonlyMap<string, readonly string[]>;
  readonly initialLiquidByVessel: ReadonlyMap<string, string>;
  readonly itemsByQuality: ReadonlyMap<string, readonly QualityToolEntry[]>;
  readonly furnitureByWorkstation: ReadonlyMap<string, readonly string[]>;
  readonly partBlueprintByFurniture: ReadonlyMap<string, PartBlueprintDef>;
  readonly furnitureAcceptingPart: ReadonlyMap<string, readonly string[]>;
  readonly booksByRecipe: ReadonlyMap<string, readonly string[]>;
  readonly recipesByBook: ReadonlyMap<string, readonly string[]>;
  readonly rubbleIds: ReadonlySet<string>;
  readonly blockRecovery: ReadonlyMap<string, BlockRecoverySummary>;
  readonly blueprintMounts: ReadonlyMap<string, ReadonlySet<string>>;
  readonly blueprintAddonFloors: ReadonlyMap<string, ReadonlySet<string>>;
  readonly templateSummaries: Map<CompiledTemplate, TemplateSummary>;
}

const pushMapList = <K, V>(map: Map<K, V[]>, key: K, value: V): void => {
  const list = map.get(key);
  if (list) {
    list.push(value);
  } else {
    map.set(key, [value]);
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
  readonly itemsByQuality: Map<string, QualityToolEntry[]>;
  readonly booksByRecipe: Map<string, string[]>;
  readonly recipesByBook: Map<string, string[]>;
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

const indexUtilityItem = (item: ItemDef, maps: ItemCapabilityMaps): void => {
  for (const accepted of item.consumableSlot?.accepts ?? []) {
    pushMapList(maps.devicesAcceptingConsumable, accepted, item.id);
  }
  if (item.vessel?.initialContents.kind === 'filled') {
    const { liquid } = item.vessel.initialContents;
    maps.initialLiquidByVessel.set(item.id, liquid);
    pushMapList(maps.vesselsByInitialLiquid, liquid, item.id);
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
};

const indexFurnitureHousing = (
  registry: Registry,
  furnitureId: string,
  blueprintId: string,
  out: {
    readonly partBlueprintByFurniture: Map<string, PartBlueprintDef>;
    readonly furnitureAcceptingPart: Map<string, string[]>;
  },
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
  }
  for (const part of accepted) {
    pushMapList(out.furnitureAcceptingPart, part, furnitureId);
  }
};

const indexFurnitureCapabilities = (registry: Registry) => {
  const furnitureByWorkstation = new Map<string, string[]>();
  const partBlueprintByFurniture = new Map<string, PartBlueprintDef>();
  const furnitureAcceptingPart = new Map<string, string[]>();
  const chargersAcceptingCell = new Map<string, string[]>();

  for (const furniture of registry.furniture.values()) {
    if (furniture.workstation) {
      pushMapList(furnitureByWorkstation, furniture.workstation.id, furniture.id);
    }
    if (furniture.takeApart?.parts !== undefined) {
      indexFurnitureHousing(registry, furniture.id, furniture.takeApart.parts, {
        partBlueprintByFurniture,
        furnitureAcceptingPart,
      });
    }
    if (furniture.charger) {
      for (const cell of furniture.container?.accepts ?? []) {
        pushMapList(chargersAcceptingCell, cell, furniture.id);
      }
    }
  }
  return { furnitureByWorkstation, partBlueprintByFurniture, furnitureAcceptingPart, chargersAcceptingCell };
};

const indexVehicleBlueprints = (registry: Registry) => {
  const blueprintMounts = new Map<string, Set<string>>();
  const blueprintAddonFloors = new Map<string, Set<string>>();
  for (const blueprint of registry.vehicleBlueprints.values()) {
    const mounts = new Set<string>();
    const floors = new Set<string>();
    for (const fitting of blueprint.fittings) {
      const part = registry.items.get(fitting.part)?.vehicle;
      const mount = fitting.service?.mount ?? part?.service?.mount ?? part?.mount;
      if (mount !== undefined) {
        mounts.add(mount);
      }
      if (part?.capabilities.includes('load_floor')) {
        floors.add('load_floor');
      }
    }
    blueprintMounts.set(blueprint.id, mounts);
    blueprintAddonFloors.set(blueprint.id, floors);
  }
  return { blueprintMounts, blueprintAddonFloors };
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
    itemsByQuality: new Map(),
    booksByRecipe: new Map(),
    recipesByBook: new Map(),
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
  const blueprintMaps = indexVehicleBlueprints(registry);
  const rubbleIds = rubbleBlockIds(registry);
  const blockRecovery = computeBlockRecovery(registry, rubbleIds);

  return {
    registry,
    attachmentByModelAttachmentId: maps.attachmentByModelAttachmentId,
    defaultFittedByItem,
    firearmCalibre: maps.firearmCalibre,
    firearmsByCalibre: maps.firearmsByCalibre,
    magazineWellCalibre: maps.wellCalibre,
    magazinesByCalibre: maps.magazinesByCalibre,
    ammoByCalibre: maps.ammoByCalibre,
    longGuns: maps.longGuns,
    longGunsByLightMountKind: maps.longGunsByLightMountKind,
    firearmsAcceptingAttachment,
    devicesAcceptingConsumable: maps.devicesAcceptingConsumable,
    chargersAcceptingCell: furnitureMaps.chargersAcceptingCell,
    vesselsByInitialLiquid: maps.vesselsByInitialLiquid,
    initialLiquidByVessel: maps.initialLiquidByVessel,
    itemsByQuality: maps.itemsByQuality,
    furnitureByWorkstation: furnitureMaps.furnitureByWorkstation,
    partBlueprintByFurniture: furnitureMaps.partBlueprintByFurniture,
    furnitureAcceptingPart: furnitureMaps.furnitureAcceptingPart,
    booksByRecipe: maps.booksByRecipe,
    recipesByBook: maps.recipesByBook,
    rubbleIds,
    blockRecovery,
    blueprintMounts: blueprintMaps.blueprintMounts,
    blueprintAddonFloors: blueprintMaps.blueprintAddonFloors,
    templateSummaries: new Map(),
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
      ...(piece.fixed ? { fixed: true as const } : {}),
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
  const spawns = template.spawns
    .filter((spawn) => spawn.chance > 0)
    .map((spawn) => ({
      actor: spawn.actor,
      ...(spawn.outfitMix === undefined ? {} : { outfitMix: spawn.outfitMix }),
    }));
  return {
    id: template.id,
    lootContext: template.lootContext,
    pieces,
    groundLoot,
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
});

/**
 * Records reads on every registry section that `buildStaticIndex` depends on, so a `RegistryReadMemo`
 * computation reusing a precomputed index still invalidates whenever any indexed section changes.
 */
export const touchStaticIndexSections = (registry: Registry): void => {
  void registry.items.size;
  void registry.furniture.size;
  void registry.partBlueprints.size;
  void registry.vehicleBlueprints.size;
  void registry.blockMaterials.size;
  void registry.models.size;
  void registry.blocks.length;
  void registry.blockIds.size;
  void registry.skills.size;
};
