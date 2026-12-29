// Character progression owner: levels, source-agnostic practice, recipe knowledge, known abilities and pools.

import { practiceForNextAbilityLevel } from './abilities.ts';
import { innateAttributes, knownAttributes, savedAttributesMatch } from './attributes.ts';
import { claimed } from './capabilities.ts';
import { ClimbedPlaces, type ClimbedPlacesState } from './climbPractice.ts';
import type { Registry } from './content.ts';
import type { HandSide } from './inventory.ts';
import {
  type ConditionFeed,
  type ConditionInputs,
  type EffectActor,
  type EffectTrace,
  type Modifier,
  modified,
  type SkilledActor,
} from './modifiers.ts';
import type { Needs } from './needs.ts';
import { recoveryIntegral } from './recoveryIntegral.ts';
import { ResourcePools } from './resourcePools.ts';
import { memberKeysMatch } from './savedParticipation.ts';
import type { AbilityDef } from './schema/abilities.ts';
import type { StartDef } from './schema/starts.ts';
import { SKILL_LEVEL_LEGENDARY, SKILL_LEVEL_MAX, SKILL_LEVEL_MIN } from './skillLevels.ts';
import { freezeSnapshot } from './snapshotData.ts';

/** The character view inventory mechanisms read: which hand leads, and what effects resolve against. */
export interface HandedCharacter extends EffectActor {
  readonly handedness: HandSide;
}

/** Standalone fixtures share this view; production supplies its actual Character. */
export const DEFAULT_HANDED_CHARACTER: HandedCharacter = Object.freeze({ handedness: 'right' });
export const dominantSide = (character: HandedCharacter): HandSide => character.handedness;
export const offSide = (character: HandedCharacter): HandSide => (character.handedness === 'right' ? 'left' : 'right');

/** A known ability's own level and the practice toward its next one, apart from skills. */
export interface AbilityState {
  level: number;
  practice: number;
}

/** A granted pool's absolute amount; its maximum is resolved, so a modifier coming off leaves an excess to drain. */
export interface PoolState {
  amount: number;
  depletionDelayRemainingSimSeconds: number;
}

export interface CharacterState {
  handedness: HandSide;
  members: { attributes: string[]; skills: string[] };
  attributes: Record<string, number>;
  skills: Record<string, number>;
  practice: Record<string, number>;
  waitingPractice: Record<string, { tier: number; amount: number }[]>;
  learnedRecipes: string[];
  abilities: Record<string, AbilityState>;
  pools: Record<string, PoolState>;
  climbed: ClimbedPlacesState;
}

/** What a fresh start grants: known abilities at their levels, and pools, each full. */
export type MagicGrants = Pick<StartDef, 'abilities' | 'pools'>;

const LEGENDARY_LEVEL_PRACTICE = 1_000_000;

/** Legendary is mostly vanity: its effects match ordinary level 10. */
export const skillEffectLevel = (level: number): number => Math.min(level, SKILL_LEVEL_MAX);

/** Skill levels by mechanism role, for the resolver; a role no skill provides is level zero. */
export const skillsByRole = (
  registry: Registry,
  skills: Readonly<Record<string, number>> | undefined,
): SkilledActor => ({
  skillLevel: (role) => {
    const provider = claimed(registry.skills, role);
    return skillEffectLevel((provider && skills?.[provider.id]) ?? SKILL_LEVEL_MIN);
  },
});

/** Practice required for the next level grows with the level already reached. */
export const practiceForNextLevel = (registry: Registry, level: number): number => {
  if (level === SKILL_LEVEL_LEGENDARY) {
    return Number.POSITIVE_INFINITY;
  }
  if (level === SKILL_LEVEL_MAX) {
    return LEGENDARY_LEVEL_PRACTICE;
  }
  const progression = claimed(registry.skillProgression, 'progression');
  if (progression === undefined) {
    throw new Error('Missing skill progression content');
  }
  return progression.practicePerLevel * (level + 1);
};

const validSkillPractice = (registry: Registry, level: number, practice: number | undefined): practice is number =>
  practice !== undefined &&
  Number.isFinite(practice) &&
  practice >= 0 &&
  (level === SKILL_LEVEL_LEGENDARY ? practice === 0 : practice < practiceForNextLevel(registry, level));

const validAbilityLevel = (ability: AbilityDef, level: number): boolean =>
  Number.isSafeInteger(level) && level >= 0 && level <= ability.progression.maximumLevel;

const validAbilityState = (ability: AbilityDef, { level, practice }: AbilityState): boolean =>
  validAbilityLevel(ability, level) &&
  Number.isFinite(practice) &&
  practice >= 0 &&
  (level === ability.progression.maximumLevel
    ? practice === 0
    : practice < practiceForNextAbilityLevel(ability, level));

export interface CharacterOptions {
  readonly handedness?: HandSide | undefined;
  /** What the character's worn and wielded items change, read whenever an effect resolves. */
  readonly modifierSource?: (() => readonly Modifier[]) | undefined;
}

const clearValues = (values: Record<string, number>): void => {
  for (const id of Object.keys(values)) {
    Reflect.deleteProperty(values, id);
  }
};

export class Character implements HandedCharacter, SkilledActor {
  skillForCapability(capability: string): string | undefined {
    return claimed(this.registry.skills, capability)?.id;
  }

  skillLevel(role: string): number {
    return skillsByRole(this.registry, this.skills).skillLevel(role);
  }

  private readonly side: HandSide;
  private readonly registry: Registry;
  private readonly modifierSource: () => readonly Modifier[];
  get handedness(): HandSide {
    return this.side;
  }

  get modifiers(): readonly Modifier[] {
    return this.modifierSource();
  }

  /** Innate values, before any modifier, on the ratio scale. */
  readonly attributes: Record<string, number>;
  /** The latest resolution of each effect, for the debug readout. */
  readonly trace: EffectTrace = new Map();
  readonly skills: Record<string, number>;
  readonly practice: Record<string, number>;
  private readonly learnedRecipes = new Set<string>();
  /** Where climbing has taught since the last sleep. */
  readonly climbed = new ClimbedPlaces();
  private recipeKnowledge: { levels: string; learnedCount: number; recipes: ReadonlySet<string> } | undefined;

  get knownRecipes(): ReadonlySet<string> {
    // Starts, practice awards and explicit learning share one cache validity check rather than separate invalidation rules.
    const levels = Object.values(this.skills).join(',');
    if (this.recipeKnowledge?.levels !== levels || this.recipeKnowledge.learnedCount !== this.learnedRecipes.size) {
      const recipes = new Set(this.learnedRecipes);
      for (const recipe of this.registry.recipes.values()) {
        const unlock = recipe.skillUnlock;
        if (!unlock) {
          continue;
        }
        const provider = claimed(this.registry.skills, unlock.skill);
        if (!provider || this.skills[provider.id]! >= unlock.level) {
          recipes.add(recipe.id);
        }
      }
      this.recipeKnowledge = { levels, learnedCount: this.learnedRecipes.size, recipes };
    }
    return this.recipeKnowledge.recipes;
  }
  /** Known abilities are opt-in, independently of body resources. */
  private readonly abilities = new Map<string, AbilityState>();
  readonly resources: ResourcePools;
  private readonly waiting = new Map<string, Map<number, number>>();

  constructor(registry: Registry, options: CharacterOptions = {}) {
    const side = options.handedness ?? DEFAULT_HANDED_CHARACTER.handedness;
    if (side !== 'right' && side !== 'left') {
      throw new Error('Invalid character handedness');
    }
    this.side = side;
    this.registry = registry;
    this.modifierSource = options.modifierSource ?? (() => []);
    this.resources = new ResourcePools(registry, this);
    this.attributes = innateAttributes(registry);
    this.skills = Object.fromEntries([...registry.skills.keys()].map((id) => [id, SKILL_LEVEL_MIN]));
    this.practice = Object.fromEntries([...registry.skills.keys()].map((id) => [id, 0]));
  }

  initializeAttributes(values: Readonly<Record<string, number>>): void {
    if (!knownAttributes(this.registry, values)) {
      throw new Error('Invalid starting attributes');
    }
    Object.assign(this.attributes, values);
  }

  /** Sets one innate value, or refuses and changes nothing when the content defines no such attribute or the value is off the scale. */
  setAttribute(id: string, value: number): boolean {
    if (!knownAttributes(this.registry, { [id]: value })) {
      return false;
    }
    this.attributes[id] = value;
    return true;
  }

  initializeProgression(skills: Readonly<Record<string, number>>, recipes: readonly string[]): void {
    for (const [id, level] of Object.entries(skills)) {
      if (
        !(this.registry.skills.has(id) && Number.isSafeInteger(level)) ||
        level < SKILL_LEVEL_MIN ||
        level > SKILL_LEVEL_LEGENDARY
      ) {
        throw new Error(`Invalid starting skill ${id}`);
      }
    }
    for (const id of recipes) {
      if (!this.registry.recipes.has(id)) {
        throw new Error(`Invalid starting recipe ${id}`);
      }
    }
    for (const [id, level] of Object.entries(skills)) {
      this.skills[id] = level;
      this.practice[id] = 0;
    }
    this.learnRecipes(recipes);
  }

  /** Grants a fresh start's abilities and pools, all or none; each pool starts full at its resolved maximum. */
  initializeMagic({ abilities, pools }: MagicGrants): void {
    for (const [index, { ability, level }] of abilities.entries()) {
      const def = this.registry.abilities.get(ability);
      if (!(def && validAbilityLevel(def, level)) || abilities.findIndex((row) => row.ability === ability) !== index) {
        throw new Error(`Invalid starting ability ${ability}`);
      }
    }
    this.resources.initialize(pools);
    for (const { ability, level } of abilities) {
      this.abilities.set(ability, { level, practice: 0 });
    }
  }

  knowsAbility(ability: string): boolean {
    return this.abilities.has(ability);
  }

  /** The level cast rules read; asking for an ability the character does not know is a caller error. */
  abilityLevel(ability: string): number {
    return this.knownAbility(ability).level;
  }

  /** Pools the character holds, in id order, so a readout lists them stably. */
  heldPools(): string[] {
    return this.resources.held();
  }

  /** Undefined when the character holds no such pool. */
  poolAmount(pool: string): number | undefined {
    return this.resources.amount(pool);
  }

  /** Undefined when the character holds no such pool. */
  poolMaximum(pool: string): number | undefined {
    return this.resources.maximum(pool);
  }

  canSpend(pool: string, amount: number): boolean {
    return this.resources.canSpend(pool, amount);
  }

  /** Pays the whole amount or, refusing, changes nothing; an invalid amount is a caller error. */
  spend(pool: string, amount: number): boolean {
    if (!this.resources.canSpend(pool, amount)) {
      if (!Number.isFinite(amount) || amount < 0) {
        throw new Error(`Invalid spend from pool ${pool}`);
      }
      return false;
    }
    this.resources.debit(pool, amount);
    return true;
  }

  /** One accepted cast's practice, resolved once through `practice.gain`; a capped ability learns nothing more. */
  awardAbilityPractice(ability: string): void {
    const state = this.knownAbility(ability);
    const def = this.registry.abilities.get(ability)!;
    if (state.level >= def.progression.maximumLevel) {
      return;
    }
    // Content owns the level cap, so an award must not do work per crossed level.
    const remaining = state.practice + this.practiceGain(def.progression.practicePerCast);
    const threshold = practiceForNextAbilityLevel(def, state.level);
    const gained = Math.min(def.progression.maximumLevel - state.level, Math.floor(remaining / threshold));
    state.level += gained;
    state.practice = state.level >= def.progression.maximumLevel ? 0 : remaining % threshold;
  }

  private knownAbility(ability: string): AbilityState {
    const state = this.abilities.get(ability);
    if (!state) {
      throw new Error(`Character does not know ability ${ability}`);
    }
    return state;
  }

  /** Every practice award resolves its gain here, so attributes feed skill and ability learning alike. */
  private practiceGain(amount: number): number {
    return modified('practice.gain', amount, this, {
      attributes: claimed(this.registry.skillProgression, 'progression')?.attributes?.practice,
    });
  }

  snapshotState(): Readonly<CharacterState> {
    const sorted = <T>(entries: Map<string, T>): Record<string, T> =>
      Object.fromEntries([...entries].sort(([a], [b]) => (a < b ? -1 : 1)).map(([id, state]) => [id, { ...state }]));
    return freezeSnapshot({
      handedness: this.handedness,
      members: { attributes: Object.keys(this.attributes).sort(), skills: Object.keys(this.skills).sort() },
      attributes: { ...this.attributes },
      skills: { ...this.skills },
      practice: { ...this.practice },
      waitingPractice: Object.fromEntries(
        [...this.waiting]
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([skill, buckets]) => [
            skill,
            [...buckets].sort(([a], [b]) => a - b).map(([tier, amount]) => ({ tier, amount })),
          ]),
      ),
      learnedRecipes: [...this.learnedRecipes].sort(),
      abilities: sorted(this.abilities),
      pools: this.resources.snapshot(),
      climbed: this.climbed.snapshot(),
    });
  }

  /** A tiered activity supplies its own ceiling; an untiered source can train to ordinary level 10. */
  awardPractice(skill: string, amount: number, tier = SKILL_LEVEL_MAX): void {
    if (
      !(Object.hasOwn(this.skills, skill) && Number.isFinite(amount)) ||
      amount < 0 ||
      !Number.isSafeInteger(tier) ||
      tier < SKILL_LEVEL_MIN ||
      tier > SKILL_LEVEL_LEGENDARY
    ) {
      throw new Error(`Invalid practice award for ${skill}`);
    }
    const level = this.skills[skill]!;
    if (level >= tier || amount === 0) {
      return;
    }
    if (this.registry.skills.get(skill)?.waitingRecovery) {
      const buckets = this.waiting.get(skill) ?? new Map<number, number>();
      const total = (buckets.get(tier) ?? 0) + amount;
      if (!Number.isFinite(total)) {
        throw new Error(`Waiting practice overflow for ${skill}`);
      }
      buckets.set(tier, total);
      this.waiting.set(skill, buckets);
      return;
    }
    this.creditPractice(skill, this.practiceGain(amount), tier);
  }

  private creditPractice(skill: string, amount: number, tier: number): void {
    let level = this.skills[skill]!;
    let remaining = this.practice[skill]! + amount;
    while (level < tier && remaining >= practiceForNextLevel(this.registry, level)) {
      remaining -= practiceForNextLevel(this.registry, level);
      level += 1;
    }
    this.skills[skill] = level;
    this.practice[skill] = level >= tier ? 0 : remaining;
  }

  /** Converts only the fatigue actually cleared by a sleeping needs segment; no budget survives the segment. */
  convertSleepingRecovery(before: Readonly<Needs>, after: Readonly<Needs>): void {
    const cleared = before.fatigue - after.fatigue;
    if (!(cleared > 0)) {
      return;
    }
    const climbing = claimed(this.registry.player, 'player')?.ledge.practice;
    if (climbing) {
      this.climbed.sleep(cleared, climbing.sleepFatigue);
    }
    const progression = claimed(this.registry.skillProgression, 'progression');
    const conditions = progression?.recoveryConditions ?? [];
    const { inputsAt, boundaries } = this.recoveryTrajectory(before, after, cleared, conditions);
    const factor = (at: number): number => {
      const inputs = inputsAt(at);
      if (inputs.calories <= 0) {
        return 0;
      }
      return modified('practice.gain', 1, this, {
        attributes: progression?.attributes?.practice,
        conditions,
        conditionInputs: inputs,
      });
    };
    for (const [skill, buckets] of this.waiting) {
      const cap = (this.registry.skills.get(skill)!.waitingRecovery!.levelsPerFullRecovery * cleared) / 100;
      for (let index = 1; index < boundaries.length; index += 1) {
        convertRecoveryRange.call(this, { index, skill, buckets, cap });
      }
      for (const tier of buckets.keys()) {
        if (tier <= this.skills[skill]!) {
          buckets.delete(tier);
        }
      }
      if (buckets.size === 0) {
        this.waiting.delete(skill);
      }
    }

    function convertRecoveryRange(
      this: Character,
      { index, skill, buckets, cap }: { index: number; skill: string; buckets: Map<number, number>; cap: number },
    ): void {
      let at = boundaries[index - 1]!;
      const end = boundaries[index]!;
      while (at < end) {
        const level = this.skills[skill]!;
        this.pruneWaitingTiers(buckets, level);
        const tier = Math.min(...buckets.keys());
        if (!Number.isFinite(tier) || level >= SKILL_LEVEL_LEGENDARY) {
          break;
        }
        const threshold = practiceForNextLevel(this.registry, level);
        const rate = cap * threshold;
        const effectiveRate = (t: number): number => rate * Math.min(1, factor(t));
        const rawRate = (t: number): number => {
          const gain = factor(t);
          return gain > 0 ? (rate * Math.min(1, gain)) / gain : 0;
        };
        const raw = buckets.get(tier)!;
        const gap = threshold - this.practice[skill]!;
        const effective = recoveryIntegral(effectiveRate, at, end);
        const debit = recoveryIntegral(rawRate, at, end);
        if (effective <= 0 || debit <= 0) {
          break;
        }
        const until = this.conversionBoundary({ end, effective, gap, debit, raw, at, effectiveRate, rawRate });
        applyConversion.call(this, { raw, rawRate, until, gap, effectiveRate, tier, threshold });
        if (until <= at) {
          break;
        }
        at = until;
      }

      function applyConversion(
        this: Character,
        {
          raw,
          rawRate,
          until,
          gap,
          effectiveRate,
          tier,
          threshold,
        }: {
          raw: number;
          rawRate: (t: number) => number;
          until: number;
          gap: number;
          effectiveRate: (t: number) => number;
          tier: number;
          threshold: number;
        },
      ) {
        const used = Math.min(raw, recoveryIntegral(rawRate, at, until));
        const gained = Math.min(gap, recoveryIntegral(effectiveRate, at, until));
        buckets.set(tier, Math.max(0, raw - used));
        if (raw - used <= raw * 1e-12) {
          buckets.delete(tier);
        }
        this.creditPractice(skill, gap - gained <= threshold * 1e-12 ? gap : gained, tier);
      }
    }
  }

  private pruneWaitingTiers(buckets: Map<number, number>, level: number) {
    for (const tier of buckets.keys()) {
      if (tier <= level || buckets.get(tier) === 0) {
        buckets.delete(tier);
      }
    }
  }

  private conversionBoundary({
    end,
    effective,
    gap,
    debit,
    raw,
    at,
    effectiveRate,
    rawRate,
  }: {
    end: number;
    effective: number;
    gap: number;
    debit: number;
    raw: number;
    at: number;
    effectiveRate: (t: number) => number;
    rawRate: (t: number) => number;
  }): number {
    let until = end;
    const reachesLevel = effective >= gap;
    const emptiesBucket = debit >= raw;
    if (reachesLevel || emptiesBucket) {
      let low = at;
      let high = end;
      for (let step = 0; step < 50; step += 1) {
        const middle = (low + high) / 2;
        if (recoveryIntegral(effectiveRate, at, middle) >= gap || recoveryIntegral(rawRate, at, middle) >= raw) {
          high = middle;
        } else {
          low = middle;
        }
      }
      until = high;
    }
    return until;
  }

  private recoveryTrajectory(
    before: Readonly<Needs>,
    after: Readonly<Needs>,
    cleared: number,
    conditions: readonly ConditionFeed[],
  ) {
    const inputsAt = (at: number): ConditionInputs => ({
      calories: before.calories + (after.calories - before.calories) * at,
      hydration: before.hydration + (after.hydration - before.hydration) * at,
      fatigue: before.fatigue - cleared * at,
      anyCriticalNeed: 0,
    });
    const boundaries = [0, 1];
    for (const feed of conditions) {
      const start = inputsAt(0)[feed.input];
      const end = inputsAt(1)[feed.input];
      if (end === start) {
        continue;
      }
      for (const knot of feed.curve) {
        const at = (knot.at - start) / (end - start);
        if (at > 0 && at < 1) {
          boundaries.push(at);
        }
      }
    }
    boundaries.sort((a, b) => a - b);
    return { inputsAt, boundaries };
  }

  learnRecipes(recipes: readonly string[]): void {
    for (const id of recipes) {
      this.learnedRecipes.add(id);
    }
  }

  static restoreState(
    registry: Registry,
    state: CharacterState,
    options: Omit<CharacterOptions, 'handedness'> = {},
  ): Character {
    if (state.handedness !== 'right' && state.handedness !== 'left') {
      throw new Error('Invalid saved character handedness');
    }
    const character = new Character(registry, { ...options, handedness: state.handedness });
    if (!savedAttributesMatch(registry, state.attributes, state.members.attributes)) {
      throw new Error('Saved attributes do not match the character attribute definitions');
    }
    clearValues(character.attributes);
    Object.assign(character.attributes, state.attributes);
    const knownSkills = state.members.skills.every((id) => registry.skills.has(id));
    if (
      !(
        knownSkills &&
        memberKeysMatch(state.members.skills, Object.keys(state.skills)) &&
        memberKeysMatch(state.members.skills, Object.keys(state.practice))
      )
    ) {
      throw new Error('Saved skills do not match the character skill definitions');
    }
    clearValues(character.skills);
    clearValues(character.practice);
    for (const [id, level] of Object.entries(state.skills)) {
      if (!Number.isSafeInteger(level) || level < SKILL_LEVEL_MIN || level > SKILL_LEVEL_LEGENDARY) {
        throw new Error(`Invalid skill level for ${id}`);
      }
      character.skills[id] = level;
      const practice = state.practice[id];
      if (!validSkillPractice(registry, level, practice)) {
        throw new Error(`Invalid skill practice for ${id}`);
      }
      character.practice[id] = practice;
    }
    Character.restoreWaitingPractice(state, registry, character);
    for (const id of state.learnedRecipes) {
      if (!registry.recipes.has(id) || character.learnedRecipes.has(id)) {
        throw new Error(`Invalid learned recipe ${id}`);
      }
      character.learnedRecipes.add(id);
    }
    character.restoreMagic(state);
    // Without player tuning nothing can be climbed, so nothing may have been saved.
    character.climbed.restore(state.climbed, claimed(registry.player, 'player')?.ledge.practice.places ?? 0);
    return character;
  }

  private static restoreWaitingPractice(state: CharacterState, registry: Registry, character: Character) {
    if (state.waitingPractice === undefined) {
      throw new Error('Missing saved waiting practice');
    }
    for (const [skill, rows] of Object.entries(state.waitingPractice)) {
      if (!(registry.skills.get(skill)?.waitingRecovery && Array.isArray(rows))) {
        throw new Error(`Invalid waiting practice skill ${skill}`);
      }
      const buckets = new Map<number, number>();
      for (const { tier, amount } of rows) {
        if (
          !Number.isSafeInteger(tier) ||
          tier <= character.skills[skill]! ||
          tier > SKILL_LEVEL_LEGENDARY ||
          !Number.isFinite(amount) ||
          amount < 0 ||
          buckets.has(tier)
        ) {
          throw new Error(`Invalid waiting practice bucket for ${skill}`);
        }
        buckets.set(tier, amount);
      }
      if (buckets.size > 0) {
        character.waiting.set(skill, buckets);
      }
    }
  }

  private restoreMagic({ abilities, pools }: Pick<CharacterState, 'abilities' | 'pools'>): void {
    for (const [id, saved] of Object.entries(abilities)) {
      const def = this.registry.abilities.get(id);
      if (!(def && validAbilityState(def, saved))) {
        throw new Error(`Invalid known ability ${id}`);
      }
      this.abilities.set(id, { level: saved.level, practice: saved.practice });
    }
    this.resources.restore(pools);
  }
}

export interface CraftCharacter {
  readonly skills: Readonly<Record<string, number>>;
  readonly knownRecipes: ReadonlySet<string>;
}
