import type { MeleeWeapon } from '../core/actorSystem.ts';
import { claimed } from '../core/capabilities.ts';
import type { DamageKindDef, ItemDef, MeleeClassDef } from '../core/content.ts';
import { resolveMeleeStrike, type SwungMeleeClassDef } from '../core/meleeStrike.ts';
import type { EffectActor } from '../core/modifiers.ts';
import type { Needs } from '../core/needs.ts';
import { type StaminaSpendRules, spendStamina } from '../core/needs.ts';
import { type BeginMeleeSwing, copyMeleeWeapon, type PlayerCombat } from '../core/playerCombat.ts';

export const meleeProfileForWeapon = (classes: ReadonlyMap<string, MeleeClassDef>, kind: string) => {
  const tuning = classes.get(kind);
  if (!tuning?.pose || tuning.body) {
    throw new Error(`No weapon melee class "${kind}"`);
  }
  return tuning.pose;
};

export type MeleeStartResult = 'started' | 'too-tired' | 'busy';

type ContentMeleeWeapon = NonNullable<NonNullable<ItemDef['weapon']>['melee']>;

export const meleeWeaponFromContent = (weapon: ContentMeleeWeapon): MeleeWeapon =>
  copyMeleeWeapon({
    damage: weapon.damage,
    reach: weapon.reach,
    cooldown: weapon.cooldownSimSeconds,
    contactFraction: weapon.contactFraction,
    windupCapSimSeconds: weapon.windupCapSimSeconds,
    stamina: weapon.stamina,
    impulse: weapon.impulse,
    ...(weapon.damageVariance === undefined ? {} : { damageVariance: weapon.damageVariance }),
    ...(weapon.headDamageMultiplier === undefined ? {} : { headDamageMultiplier: weapon.headDamageMultiplier }),
    ...(weapon.limbDamageMultiplier === undefined ? {} : { limbDamageMultiplier: weapon.limbDamageMultiplier }),
    ...(weapon.speedMultiplier === undefined ? {} : { speedMultiplier: weapon.speedMultiplier }),
    ...(weapon.swingSound === undefined ? {} : { swingSound: weapon.swingSound }),
    ...(weapon.hitSound === undefined ? {} : { hitSound: weapon.hitSound }),
    ...(weapon.hitLayerSound === undefined ? {} : { hitLayerSound: weapon.hitLayerSound }),
    ...(weapon.charge === undefined ? {} : { charge: weapon.charge }),
    type: weapon.type,
    motion: weapon.motion,
  });

/** The bare-handed attack from the unarmed claimant; its absence is a content error, never a code default. */
export const unarmedMeleeWeapon = (meleeClasses: ReadonlyMap<string, MeleeClassDef>): MeleeWeapon => {
  const fists = claimed(meleeClasses, 'unarmed');
  const { unarmed, body } = fists ?? {};
  if (unarmed === undefined || body === undefined) {
    throw new Error('missing required capability "unarmed"');
  }
  return copyMeleeWeapon({
    motion: unarmed.motion,
    type: body.damageKind,
    damage: body.damage,
    reach: unarmed.reach,
    cooldown: unarmed.cooldownSimSeconds,
    contactFraction: unarmed.contactFraction,
    windupCapSimSeconds: unarmed.windupCapSimSeconds,
    stamina: unarmed.stamina,
    impulse: body.impulse,
    swingSound: unarmed.swingSound,
    hitSound: unarmed.hitSound,
  });
};

export interface MeleeReadinessInput {
  rightMouseHeld: boolean;
  meleeWeaponHeld: boolean;
  handsEmpty: boolean;
  /** A firearm uses right mouse for aim, never for a melee guard. */
  firearmHeld?: boolean;
  debugBuild: boolean;
  inputLocked: boolean;
}

/** En-garde is available for defence regardless of what occupies the player's hands. */
export const shouldEnterMeleeGuard = (input: MeleeReadinessInput): boolean =>
  input.rightMouseHeld && !input.firearmHeld && !input.debugBuild && !input.inputLocked;

export const shouldEnterMeleeReady = (input: MeleeReadinessInput): boolean =>
  shouldEnterMeleeGuard(input) && (input.meleeWeaponHeld || input.handsEmpty);

/** Applies content class defaults and per-weapon overrides once, before the action is saved. */
export const resolveMeleeWeapon = (weapon: MeleeWeapon, defaults: SwungMeleeClassDef): MeleeWeapon => {
  const speedMultiplier = weapon.speedMultiplier ?? defaults.speedMultiplier;
  return {
    ...weapon,
    cooldown: weapon.cooldown / speedMultiplier,
    damageVariance: weapon.damageVariance ?? defaults.damageVariance,
    headDamageMultiplier: weapon.headDamageMultiplier ?? defaults.headDamageMultiplier,
    limbDamageMultiplier: weapon.limbDamageMultiplier ?? defaults.limbDamageMultiplier,
    speedMultiplier,
  };
};

/** The content a player's swing resolves against: its class's defaults, and the damage kinds that own strike curves. */
export interface SwingContent {
  readonly defaults: SwungMeleeClassDef | undefined;
  readonly damageKinds: ReadonlyMap<string, DamageKindDef>;
}

/**
 * The player's swing: the class's defaults, the striker's attributes on its damage and impulse by the weapon's damage
 * kind, and their slowdown.
 */
export const resolvePlayerMeleeWeapon = (
  weapon: MeleeWeapon,
  { defaults, damageKinds }: SwingContent,
  striker: EffectActor,
  swingSlowdown: number,
): MeleeWeapon => {
  const resolved = defaults ? resolveMeleeWeapon(weapon, defaults) : weapon;
  return {
    ...resolved,
    ...resolveMeleeStrike(resolved, damageKinds.get(weapon.type), striker),
    cooldown: resolved.cooldown * swingSlowdown,
  };
};

/** Refuses without cost when tired/busy; every accepted swing spends stamina, including a miss. */
export const startPlayerMelee = (
  combat: PlayerCombat,
  needs: Needs,
  swing: BeginMeleeSwing,
  staminaRules: StaminaSpendRules,
): MeleeStartResult => {
  const cost = swing.weapon.stamina;
  if (needs.stamina <= 0 || needs.stamina < cost) {
    return 'too-tired';
  }
  if (!combat.beginMeleeSwing(swing)) {
    return 'busy';
  }
  spendStamina(needs, cost, staminaRules);
  return 'started';
};
