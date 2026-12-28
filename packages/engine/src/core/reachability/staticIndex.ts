// Separately memoized derived static content tables for reachability validation.
// Every computation reads exclusively through its frame's recording view and returns eager plain data.

import { compareCodeUnits } from '../codeUnitOrder.ts';
import type { Registry } from '../content.ts';
import { defaultFittedEntries } from '../items.ts';
import { isMachine } from '../machineWork.ts';
import { resolveBodyStrike } from '../meleeStrike.ts';
import type { RegistryReadMemo } from '../registryReads.ts';
import { type BlockTransitionStep, blockTransitions, rubbleBlockIds } from '../rubble.ts';
import { type CompiledTemplate, compileMapPiece, compileTemplate } from '../templates.ts';
import { needsLiftingGear } from '../vehicleBlueprint.ts';

const CALIBRE_SLUG_CHARACTERS = new Map([
  ['.', '_d_'],
  ['-', '_h_'],
  ['_', '_u_'],
]);

export const spentCaseId = (calibre: string): string =>
  `spent_case_${[...calibre].map((ch) => CALIBRE_SLUG_CHARACTERS.get(ch) ?? ch).join('')}`;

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

const runMemo = <T>(
  registry: Registry,
  memo: RegistryReadMemo | undefined,
  id: string,
  compute: (view: Registry) => T,
): T => (memo ? memo.run(registry, id, compute) : compute(registry));

export interface ItemStaticTable {
  readonly defaultFittedByItem: ReadonlyMap<string, readonly { readonly slot: string; readonly item: string }[]>;
  readonly booksByRecipe: ReadonlyMap<string, readonly string[]>;
  readonly spentCaseIds: ReadonlySet<string>;
  readonly passiveExemptItems: ReadonlySet<string>;
  readonly cableItems: ReadonlySet<string>;
  readonly keysByLock: ReadonlyMap<string, readonly string[]>;
  readonly clampingItems: ReadonlySet<string>;
}

const pushSortedMap = (map: Map<string, string[]>, key: string, value: string): void => {
  const list = map.get(key) ?? [];
  list.push(value);
  map.set(key, list);
};

const indexItemRow = (
  view: Registry,
  item: NonNullable<ReturnType<Registry['items']['get']>>,
  tables: {
    readonly defaultFittedByItem: Map<string, readonly { readonly slot: string; readonly item: string }[]>;
    readonly booksByRecipe: Map<string, string[]>;
    readonly spentCaseIds: Set<string>;
    readonly passiveExemptItems: Set<string>;
    readonly cableItems: Set<string>;
    readonly keysByLock: Map<string, string[]>;
    readonly clampingItems: Set<string>;
  },
): void => {
  const fitted = defaultFittedEntries(view, item);
  if (fitted.length > 0) {
    tables.defaultFittedByItem.set(
      item.id,
      fitted.map(({ slot, item: child }) => ({ slot, item: child })),
    );
  }
  for (const recipeId of item.book?.recipes ?? []) {
    pushSortedMap(tables.booksByRecipe, recipeId, item.id);
  }
  if (item.ammo?.calibre) {
    const spent = spentCaseId(item.ammo.calibre);
    if (view.items.has(spent)) {
      tables.spentCaseIds.add(spent);
      tables.passiveExemptItems.add(spent);
    }
  }
  if (item.cable) {
    tables.cableItems.add(item.id);
  }
  if (item.key) {
    pushSortedMap(tables.keysByLock, item.key.lock, item.id);
  }
  if ((item.tool?.qualities.clamping ?? 0) > 0) {
    tables.clampingItems.add(item.id);
  }
};

const buildItemStaticTable = (view: Registry): ItemStaticTable => {
  const tables = {
    defaultFittedByItem: new Map<string, readonly { readonly slot: string; readonly item: string }[]>(),
    booksByRecipe: new Map<string, string[]>(),
    spentCaseIds: new Set<string>(),
    passiveExemptItems: new Set<string>(),
    cableItems: new Set<string>(),
    keysByLock: new Map<string, string[]>(),
    clampingItems: new Set<string>(),
  };
  for (const item of view.items.values()) {
    indexItemRow(view, item, tables);
  }
  for (const list of tables.booksByRecipe.values()) {
    list.sort(compareCodeUnits);
  }
  for (const list of tables.keysByLock.values()) {
    list.sort(compareCodeUnits);
  }
  return tables;
};

export const getItemStaticTable = (registry: Registry, memo?: RegistryReadMemo): ItemStaticTable =>
  runMemo(registry, memo, 'reachability:static:items', buildItemStaticTable);

export interface FurnitureStaticTable {
  readonly machines: ReadonlySet<string>;
  readonly chargers: ReadonlySet<string>;
  readonly housings: ReadonlyMap<string, { readonly blueprint: string; readonly hasFailure: boolean }>;
  readonly stationsById: ReadonlyMap<string, readonly string[]>;
  readonly clampingFurniture: ReadonlySet<string>;
  readonly generatorLiquidsByFurniture: ReadonlyMap<string, string>;
}

const indexFurnitureRow = (
  view: Registry,
  def: NonNullable<ReturnType<Registry['furniture']['get']>>,
  tables: {
    readonly machines: Set<string>;
    readonly chargers: Set<string>;
    readonly housings: Map<string, { readonly blueprint: string; readonly hasFailure: boolean }>;
    readonly stationsById: Map<string, string[]>;
    readonly clampingFurniture: Set<string>;
    readonly generatorLiquidsByFurniture: Map<string, string>;
  },
): void => {
  if (isMachine(def)) {
    tables.machines.add(def.id);
  }
  if (def.charger) {
    tables.chargers.add(def.id);
  }
  if (def.takeApart?.parts) {
    const bp = view.partBlueprints.get(def.takeApart.parts);
    tables.housings.set(def.id, { blueprint: def.takeApart.parts, hasFailure: Boolean(bp?.failure?.among.length) });
  }
  if (def.workstation) {
    pushSortedMap(tables.stationsById, def.workstation.id, def.id);
    if ((def.workstation.qualities.clamping ?? 0) > 0) {
      tables.clampingFurniture.add(def.id);
    }
  }
  if (def.power) {
    const device = view.powerDevices.get(def.power.device);
    if (device?.kind === 'generator' && device.tank?.liquid) {
      tables.generatorLiquidsByFurniture.set(def.id, device.tank.liquid);
    }
  }
};

const buildFurnitureStaticTable = (view: Registry): FurnitureStaticTable => {
  const tables = {
    machines: new Set<string>(),
    chargers: new Set<string>(),
    housings: new Map<string, { readonly blueprint: string; readonly hasFailure: boolean }>(),
    stationsById: new Map<string, string[]>(),
    clampingFurniture: new Set<string>(),
    generatorLiquidsByFurniture: new Map<string, string>(),
  };
  for (const def of view.furniture.values()) {
    indexFurnitureRow(view, def, tables);
  }
  for (const list of tables.stationsById.values()) {
    list.sort(compareCodeUnits);
  }
  return tables;
};

export const getFurnitureStaticTable = (registry: Registry, memo?: RegistryReadMemo): FurnitureStaticTable =>
  runMemo(registry, memo, 'reachability:static:furniture', buildFurnitureStaticTable);

export interface BlockStaticTable {
  readonly rubbleIds: ReadonlySet<string>;
  readonly transitionsById: ReadonlyMap<string, BlockTransitionStep>;
}

const buildBlockStaticTable = (view: Registry): BlockStaticTable => {
  const rubbleIds = rubbleBlockIds(view);
  const transitionsById = new Map<string, BlockTransitionStep>();
  for (const block of view.blocks) {
    if (block) {
      transitionsById.set(block.id, blockTransitions(view, block.id, rubbleIds));
    }
  }
  return { rubbleIds, transitionsById };
};

export const getBlockStaticTable = (registry: Registry, memo?: RegistryReadMemo): BlockStaticTable =>
  runMemo(registry, memo, 'reachability:static:blocks', buildBlockStaticTable);

export interface ActorStaticSummary {
  readonly id: string;
  readonly hostile: boolean;
  readonly maxGuardableDamage: number;
  readonly hostileDamageKinds: readonly string[];
  readonly severedItemIds: readonly string[];
  readonly lootTable: string | undefined;
  readonly outfitBagMax: number;
  readonly wearSlots: readonly string[];
}

const collectHostileCombatSummary = (
  view: Registry,
  actor: NonNullable<ReturnType<Registry['actors']['get']>>,
): { readonly maxGuardableDamage: number; readonly damageKinds: Set<string> } => {
  const striker = { attributes: actor.attributes, modifiers: [] };
  let maxGuardableDamage = 0;
  const damageKinds = new Set<string>();
  for (const move of actor.attack?.moves ?? []) {
    const strike = resolveBodyStrike(view, move.strike, striker);
    maxGuardableDamage = Math.max(maxGuardableDamage, strike.damage);
    damageKinds.add(strike.kind);
  }
  for (const move of actor.pounce?.moves ?? []) {
    damageKinds.add(resolveBodyStrike(view, move.strike, striker).kind);
  }
  for (const move of actor.acidSpit?.moves ?? []) {
    damageKinds.add(move.damageKind);
  }
  if (actor.acidSpit?.puddle) {
    damageKinds.add(actor.acidSpit.puddle.damageKind);
  }
  return { maxGuardableDamage, damageKinds };
};

const collectSeveredItemIds = (actor: NonNullable<ReturnType<Registry['actors']['get']>>): string[] => {
  const severed = new Set<string>();
  for (const list of Object.values(actor.severedItems ?? {})) {
    for (const entry of list) {
      severed.add(entry.item);
    }
  }
  return [...severed].sort(compareCodeUnits);
};

const buildActorStaticSummary = (
  view: Registry,
  actor: NonNullable<ReturnType<Registry['actors']['get']>>,
): ActorStaticSummary => {
  const hostile = Boolean(actor.agent && (actor.attack || actor.pounce || actor.acidSpit));
  const combat = hostile
    ? collectHostileCombatSummary(view, actor)
    : { maxGuardableDamage: 0, damageKinds: new Set<string>() };
  return {
    id: actor.id,
    hostile,
    maxGuardableDamage: combat.maxGuardableDamage,
    hostileDamageKinds: [...combat.damageKinds].sort(compareCodeUnits),
    severedItemIds: collectSeveredItemIds(actor),
    lootTable: actor.loot,
    outfitBagMax: actor.outfitBag?.max ?? 1,
    wearSlots: [...actor.wearSlots],
  };
};

export const getActorStaticSummary = (
  registry: Registry,
  actorId: string,
  memo?: RegistryReadMemo,
): ActorStaticSummary | undefined =>
  runMemo(registry, memo, `reachability:static:actor:${actorId}`, (view) => {
    const actor = view.actors.get(actorId);
    return actor ? buildActorStaticSummary(view, actor) : undefined;
  });

export const getCompiledTemplate = (
  registry: Registry,
  templateId: string,
  memo?: RegistryReadMemo,
): CompiledTemplate | undefined =>
  runMemo(registry, memo, `reachability:compiled:template:${templateId}`, (view) => {
    const def = view.templates.get(templateId);
    return def ? compileTemplate(view, def) : undefined;
  });

export const getCompiledMapPiece = (
  registry: Registry,
  pieceId: string,
  styleId: string | undefined,
  memo?: RegistryReadMemo,
): CompiledTemplate | undefined =>
  runMemo(registry, memo, `reachability:compiled:piece:${pieceId}@${styleId ?? ''}`, (view) => {
    const piece = view.mapPieces.get(pieceId);
    return piece
      ? compileMapPiece(view, piece, styleId ? { seed: 0, siteId: 'static', style: styleId } : undefined)
      : undefined;
  });
