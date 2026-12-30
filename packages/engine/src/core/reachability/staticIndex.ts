// Separately memoized derived static content tables for reachability validation.
// Every computation reads exclusively through its frame's recording view and returns eager plain data.

import type { Blow } from '../blow.ts';
import { compareCodeUnits } from '../codeUnitOrder.ts';
import type { Registry } from '../content.ts';
import { resolveBodyStrike } from '../meleeStrike.ts';
import type { RegistryReadMemo } from '../registryReads.ts';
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

const buildBooksByRecipe = (view: Registry): ReadonlyMap<string, readonly string[]> => {
  const byRecipe = new Map<string, string[]>();
  for (const item of view.items.values()) {
    for (const recipeId of item.book?.recipes ?? []) {
      const list = byRecipe.get(recipeId) ?? [];
      list.push(item.id);
      byRecipe.set(recipeId, list);
    }
  }
  for (const list of byRecipe.values()) {
    list.sort(compareCodeUnits);
  }
  return byRecipe;
};

export const getBooksByRecipe = (registry: Registry, memo?: RegistryReadMemo): ReadonlyMap<string, readonly string[]> =>
  runMemo(registry, memo, 'reachability:static:booksByRecipe', buildBooksByRecipe);

const buildGeneratorsByLiquid = (view: Registry): ReadonlyMap<string, readonly string[]> => {
  const byLiquid = new Map<string, string[]>();
  for (const def of view.furniture.values()) {
    if (!def.power) {
      continue;
    }
    const device = view.powerDevices.get(def.power.device);
    if (device?.kind === 'generator' && device.tank?.liquid && device.tank.capacityLitres > 0) {
      const list = byLiquid.get(device.tank.liquid) ?? [];
      list.push(def.id);
      byLiquid.set(device.tank.liquid, list);
    }
  }
  for (const list of byLiquid.values()) {
    list.sort(compareCodeUnits);
  }
  return byLiquid;
};

export const getGeneratorsByLiquid = (
  registry: Registry,
  memo?: RegistryReadMemo,
): ReadonlyMap<string, readonly string[]> =>
  runMemo(registry, memo, 'reachability:static:generatorsByLiquid', buildGeneratorsByLiquid);

export interface ActorStaticSummary {
  readonly id: string;
  readonly hostile: boolean;
  readonly maxGuardableDamage: number;
  readonly hostileDamageKinds: readonly string[];
  readonly bashBlow: Blow | undefined;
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
  const bashStrike =
    actor.agent && actor.bashStrike !== undefined
      ? resolveBodyStrike(view, actor.bashStrike, { attributes: actor.attributes, modifiers: [] })
      : undefined;
  const bashBlow: Blow | undefined = bashStrike
    ? { strength: bashStrike.impulse, kind: bashStrike.kind as Blow['kind'] }
    : undefined;
  return {
    id: actor.id,
    hostile,
    maxGuardableDamage: combat.maxGuardableDamage,
    hostileDamageKinds: [...combat.damageKinds].sort(compareCodeUnits),
    bashBlow,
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
