// Bounded actor spawn, horde, event, wave, corpse, outfit, dismemberment and combat-fact extraction.

import { wearableRecipes } from '../actorOutfits.ts';
import type { Blow } from '../blow.ts';
import type { Registry } from '../content.ts';
import { createFittedItemIndex } from '../items.ts';
import { corpseLootPoint } from '../loot.ts';
import type { RegistryReadMemo } from '../registryReads.ts';
import type { EventRuleDef, WavesDef } from '../schema/scenarios.ts';
import {
  addActorToBounds,
  addCount,
  addItemToBounds,
  type CountBound,
  createWorldBounds,
  isAblated,
  mergeWorldBounds,
  mulCount,
  scaleWorldBounds,
  type WorldBounds,
} from './bounds.ts';
import {
  addFactoryFittedDescendantsToBounds,
  addFixedLootItemBounds,
  addGroundSupplyBounds,
  extractLootTableBounds,
  type LootExtractionContext,
} from './lootBounds.ts';
import { getActorStaticSummary } from './staticIndex.ts';

const CORPSE_CONTEXT = corpseLootPoint('', 0, [0, 0, 0]).context;

export interface ActorCombatFacts {
  readonly hasActorTarget: boolean;
  readonly hasHostileGuardableStrike: boolean;
  readonly maxGuardableDamage: number;
  readonly hostileDamageKinds: ReadonlySet<string>;
  readonly actorBashBlows: readonly Blow[];
}

const threatAt = (threat: WavesDef['threat'], at: number): number => {
  const first = threat[0]!;
  if (at <= first.atGameHours) {
    return first.threat;
  }
  for (let i = 1; i < threat.length; i += 1) {
    const before = threat[i - 1]!;
    const after = threat[i]!;
    if (at <= after.atGameHours) {
      return (
        before.threat +
        ((after.threat - before.threat) * (at - before.atGameHours)) / (after.atGameHours - before.atGameHours)
      );
    }
  }
  return threat.at(-1)!.threat;
};

const maxThreatInRange = (threat: WavesDef['threat'], from: number, to: number): number =>
  Math.max(
    threatAt(threat, from),
    threatAt(threat, to),
    ...threat.filter(({ atGameHours }) => atGameHours > from && atGameHours < to).map((knot) => knot.threat),
  );

const computeSlotWaveMax = (
  waves: WavesDef,
  slot: number,
  hordeCountBudget: number,
  perActor: Map<string, number>,
): void => {
  const slotStart = slot * waves.slotGameHours;
  const eligibleBeats = waves.beats.filter((b) => slot >= b.firstSlot);
  if (eligibleBeats.length === 0) {
    return;
  }
  let maxSlotDue = slotStart;
  let minSlotDue = Number.POSITIVE_INFINITY;
  let maxShare = 0;
  for (const beat of eligibleBeats) {
    const held =
      beat.phases !== undefined && (beat.phasesUntilGameHours === undefined || slotStart < beat.phasesUntilGameHours);
    const arrival = held ? (beat.heldWithin ?? beat.within) : beat.within;
    minSlotDue = Math.min(minSlotDue, slotStart + arrival.fromGameHours);
    maxSlotDue = Math.max(maxSlotDue, slotStart + arrival.toGameHours);
    maxShare = Math.max(maxShare, beat.share[1]);
  }
  const maxBudget = maxThreatInRange(waves.threat, minSlotDue, maxSlotDue) * maxShare;
  for (const row of waves.roster) {
    if (row.unlockGameHours > maxSlotDue || row.cost > maxBudget) {
      continue;
    }
    const perRelease = Math.min(hordeCountBudget, row.most ?? hordeCountBudget, Math.floor(maxBudget / row.cost));
    if (perRelease > 0) {
      perActor.set(row.actor, (perActor.get(row.actor) ?? 0) + perRelease);
    }
  }
};

/** Sound upper bound on actors released by a wave director across its scheduled slots. */
export const addWaveActorBounds = (
  target: WorldBounds,
  waves: WavesDef,
  hordeCountBudget: number,
  defaultOutfitMix?: string,
): void => {
  const slots = Math.ceil(waves.horizonGameHours / waves.slotGameHours);
  if (slots <= 0 || hordeCountBudget <= 0) {
    return;
  }
  const perActor = new Map<string, number>();
  for (let slot = 0; slot < slots; slot += 1) {
    computeSlotWaveMax(waves, slot, hordeCountBudget, perActor);
  }
  for (const [actor, count] of perActor) {
    addActorToBounds(target, actor, count, defaultOutfitMix);
  }
};

export const addEventRuleActorBounds = (
  target: WorldBounds,
  rules: readonly {
    readonly effects: readonly {
      readonly kind: 'releaseHorde';
      readonly members: EventRuleDef['effects'][number]['members'];
    }[];
  }[],
  defaultOutfitMix?: string,
): void => {
  for (const rule of rules) {
    for (const effect of rule.effects) {
      for (const member of effect.members) {
        addActorToBounds(target, member.actor, member.count, defaultOutfitMix);
      }
    }
  }
};

export const addOccupantDrawActorBounds = (
  target: WorldBounds,
  occupants: {
    readonly actors: readonly { readonly actor: string; readonly weight: number }[];
    readonly count: readonly [number, number];
  },
  multiplier: CountBound,
  outfitMix?: string,
): void => {
  const maxCount = mulCount(multiplier, occupants.count[1]);
  if (maxCount === 0) {
    return;
  }
  for (const row of occupants.actors) {
    if (row.weight > 0) {
      addActorToBounds(target, row.actor, maxCount, outfitMix);
    }
  }
};

interface OutfitTarget {
  readonly wearSlots: readonly string[];
  readonly outfitBagMax: number;
  readonly isBag: boolean;
}

const extractOutfitBounds = (ctx: LootExtractionContext, outfitId: string, target: OutfitTarget): WorldBounds => {
  const outfit = ctx.registry.actorOutfits.get(outfitId);
  if (!outfit) {
    return createWorldBounds();
  }
  const perCopy = createWorldBounds();
  const origin = `actorOutfits:${outfitId}`;
  const garments = target.isBag ? Object.entries(outfit.worn ?? {}) : wearableRecipes(outfit, target.wearSlots);
  for (const [, recipe] of garments) {
    addFixedLootItemBounds(ctx, perCopy, recipe, { context: CORPSE_CONTEXT, origin });
  }
  if (outfit.carried) {
    addGroundSupplyBounds(ctx, perCopy, outfit.carried, { context: CORPSE_CONTEXT, origin });
  }
  return scaleWorldBounds(perCopy, target.outfitBagMax);
};

const extractMixBounds = (ctx: LootExtractionContext, mixId: string, target: OutfitTarget): WorldBounds => {
  const mix = ctx.registry.outfitMixes.get(mixId);
  if (!mix) {
    return createWorldBounds();
  }
  const combined = createWorldBounds();
  for (const entry of mix.entries) {
    if (entry.weight > 0) {
      mergeWorldBounds(combined, extractOutfitBounds(ctx, entry.outfit, target), 'max');
    }
  }
  return combined;
};

const recordActorCombat = (
  summary: NonNullable<ReturnType<typeof getActorStaticSummary>>,
  combat: {
    hasActorTarget: boolean;
    hasHostileGuardableStrike: boolean;
    maxGuardableDamage: number;
    readonly hostileDamageKinds: Set<string>;
    readonly actorBashByKind: Map<string, Blow>;
  },
): void => {
  combat.hasActorTarget = true;
  if (summary.bashBlow) {
    const prev = combat.actorBashByKind.get(summary.bashBlow.kind);
    if (!prev || summary.bashBlow.strength > prev.strength) {
      combat.actorBashByKind.set(summary.bashBlow.kind, summary.bashBlow);
    }
  }
  if (!summary.hostile) {
    return;
  }
  if (summary.maxGuardableDamage > 0) {
    combat.hasHostileGuardableStrike = true;
    combat.maxGuardableDamage = Math.max(combat.maxGuardableDamage, summary.maxGuardableDamage);
  }
  for (const kind of summary.hostileDamageKinds) {
    combat.hostileDamageKinds.add(kind);
  }
};

const expandActorOutfits = (
  ctx: {
    readonly lootCtx: LootExtractionContext;
    readonly bounds: WorldBounds;
    readonly derived: WorldBounds;
    readonly defaultOutfitMixes?: ReadonlySet<string> | undefined;
  },
  actorId: string,
  target: OutfitTarget,
  count: CountBound,
): void => {
  const mixes = new Set<string>([
    ...(ctx.bounds.actorOutfitMixes.get(actorId) ?? []),
    ...(ctx.defaultOutfitMixes ?? []),
  ]);
  if (mixes.size === 0) {
    return;
  }
  const perActorOutfit = createWorldBounds();
  for (const mixId of mixes) {
    mergeWorldBounds(perActorOutfit, extractMixBounds(ctx.lootCtx, mixId, target), 'max');
  }
  mergeWorldBounds(ctx.derived, scaleWorldBounds(perActorOutfit, count), 'add');
};

const expandSingleActor = (
  ctx: {
    readonly registry: Registry;
    readonly lootCtx: LootExtractionContext;
    readonly bounds: WorldBounds;
    readonly derived: WorldBounds;
    readonly defaultOutfitMixes?: ReadonlySet<string> | undefined;
    readonly memo?: RegistryReadMemo | undefined;
  },
  actorId: string,
  count: CountBound,
  combat: {
    hasActorTarget: boolean;
    hasHostileGuardableStrike: boolean;
    maxGuardableDamage: number;
    readonly hostileDamageKinds: Set<string>;
    readonly actorBashByKind: Map<string, Blow>;
  },
): void => {
  if (count === 0) {
    return;
  }
  const actorDef = ctx.registry.actors.get(actorId);
  const summary = getActorStaticSummary(ctx.registry, actorId, ctx.memo);
  if (!(actorDef && summary)) {
    return;
  }
  recordActorCombat(summary, combat);
  if (summary.lootTable) {
    const corpse = extractLootTableBounds(ctx.lootCtx, summary.lootTable, {
      context: CORPSE_CONTEXT,
      required: false,
      topLevel: true,
      origin: `actors:${actorId}`,
    });
    mergeWorldBounds(ctx.derived, scaleWorldBounds(corpse, count), 'add');
  }
  expandActorOutfits(
    ctx,
    actorId,
    {
      wearSlots: summary.wearSlots,
      outfitBagMax: summary.outfitBagMax,
      isBag: actorDef.outfitBag !== undefined,
    },
    count,
  );
  for (const itemId of summary.severedItemIds) {
    if (!isAblated(ctx.lootCtx.withoutSources, 'item', itemId)) {
      const origin = `actors:${actorId}:severed`;
      addItemToBounds(ctx.derived, { type: itemId, count, origin });
      addFactoryFittedDescendantsToBounds(ctx.lootCtx, ctx.derived, { itemId, count, origin });
    }
  }
};

/**
 * Expands every bounded actor count in `bounds.actors` into its corpse loot, outfits, and severed items
 * once per actor copy, and returns the aggregate combat facts (`hasActorTarget`, hostile guardable strike,
 * hostile damage kinds).
 */
export const expandActorSourcesAndCombatFacts = (
  registry: Registry,
  bounds: WorldBounds,
  opts: {
    readonly withoutSources?: ReadonlySet<string> | undefined;
    readonly defaultOutfitMixes?: ReadonlySet<string> | undefined;
    readonly memo?: RegistryReadMemo | undefined;
  } = {},
): ActorCombatFacts => {
  const lootCtx: LootExtractionContext = {
    registry,
    withoutSources: opts.withoutSources,
    fittedIndex: createFittedItemIndex(registry),
  };
  const combat = {
    hasActorTarget: false,
    hasHostileGuardableStrike: false,
    maxGuardableDamage: 0,
    hostileDamageKinds: new Set<string>(),
    actorBashByKind: new Map<string, Blow>(),
  };
  const derived = createWorldBounds();
  const ctx = {
    registry,
    lootCtx,
    bounds,
    derived,
    defaultOutfitMixes: opts.defaultOutfitMixes,
    memo: opts.memo,
  };
  for (const [actorId, count] of bounds.actors) {
    expandSingleActor(ctx, actorId, count, combat);
  }
  mergeWorldBounds(bounds, derived, 'add');
  return {
    hasActorTarget: combat.hasActorTarget,
    hasHostileGuardableStrike: combat.hasHostileGuardableStrike,
    maxGuardableDamage: combat.maxGuardableDamage,
    hostileDamageKinds: combat.hostileDamageKinds,
    actorBashBlows: [...combat.actorBashByKind.values()],
  };
};

export const countSettlementStragglers = (groupCount: number, extraStragglers: number): CountBound => {
  if (groupCount <= 0) {
    return 0;
  }
  // Baseline settlement group upper bound is 10 per street group plus `extraStragglers`.
  return mulCount(groupCount, addCount(10, extraStragglers));
};
