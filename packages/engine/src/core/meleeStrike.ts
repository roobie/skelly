import type { DamageKindDef, MeleeClassDef } from './content.ts';
import { type EffectActor, modified } from './modifiers.ts';

/** A melee class a held weapon or the fists swing, which carries the swing fields a body-only strike lacks. */
export type SwungMeleeClassDef = MeleeClassDef & {
  readonly [K in
    | 'pose'
    | 'damageVariance'
    | 'headDamageMultiplier'
    | 'limbDamageMultiplier'
    | 'speedMultiplier']-?: NonNullable<MeleeClassDef[K]>;
};

/** The schema gives the swing fields to exactly the classes with a pose, so the pose tells the two kinds apart. */
export const isSwungMeleeClass = (meleeClass: MeleeClassDef): meleeClass is SwungMeleeClassDef =>
  meleeClass.pose !== undefined;

export interface MeleeStrike {
  readonly damage: number;
  readonly impulse: number;
}

/**
 * The one place a striker's attributes and modifiers turn a base strike into the damage and impulse it delivers. The
 * strike's damage kind owns the attribute curve, so a player's swing and an enemy's body strike of one kind share it.
 */
export const resolveMeleeStrike = (
  base: MeleeStrike,
  kind: DamageKindDef | undefined,
  striker: EffectActor,
): MeleeStrike => ({
  damage: modified('melee.damage', base.damage, striker, { attributes: kind?.attributes?.damage }),
  impulse: modified('melee.impulse', base.impulse, striker, { attributes: kind?.attributes?.impulse }),
});

export interface BodyStrike extends MeleeStrike {
  readonly kind: string;
}

/** The content a body strike resolves against: its melee class, and the damage kind that class names. */
export interface StrikeContent {
  readonly meleeClasses: ReadonlyMap<string, MeleeClassDef>;
  readonly damageKinds: ReadonlyMap<string, DamageKindDef>;
}

/** The strike of a body part a melee class describes, as an actor's move or bash names it. */
export const resolveBodyStrike = (content: StrikeContent, id: string, striker: EffectActor): BodyStrike => {
  const body = content.meleeClasses.get(id)?.body;
  if (!body) {
    throw new Error(`No body strike "${id}"`);
  }
  const kind = content.damageKinds.get(body.damageKind);
  if (!kind) {
    throw new Error(`No damage kind "${body.damageKind}" for body strike "${id}"`);
  }
  return { ...resolveMeleeStrike(body, kind, striker), kind: body.damageKind };
};
