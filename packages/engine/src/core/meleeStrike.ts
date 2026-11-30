import type { MeleeClassDef } from './content.ts';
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

/** The one place a striker's attributes and modifiers turn a base strike into the damage and impulse it delivers. */
export const resolveMeleeStrike = (
  base: MeleeStrike,
  meleeClass: MeleeClassDef | undefined,
  striker: EffectActor,
): MeleeStrike => ({
  damage: modified('melee.damage', base.damage, striker, { attributes: meleeClass?.attributes?.damage }),
  impulse: modified('melee.impulse', base.impulse, striker, { attributes: meleeClass?.attributes?.impulse }),
});

export interface BodyStrike extends MeleeStrike {
  readonly kind: string;
}

/** The strike of a body part a melee class describes, as an actor's move or bash names it. */
export const resolveBodyStrike = (
  meleeClasses: ReadonlyMap<string, MeleeClassDef>,
  id: string,
  striker: EffectActor,
): BodyStrike => {
  const meleeClass = meleeClasses.get(id);
  if (!meleeClass?.body) {
    throw new Error(`No body strike "${id}"`);
  }
  return { ...resolveMeleeStrike(meleeClass.body, meleeClass, striker), kind: meleeClass.body.damageKind };
};
