import type { MeleeClassDef } from './content.ts';
import { type EffectActor, modified } from './modifiers.ts';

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
