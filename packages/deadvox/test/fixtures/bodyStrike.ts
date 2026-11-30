import type { ActorDef, MeleeClassDef } from '@skelly/engine/internal/core/content.ts';

/** A body strike with no variance, multipliers or attributes, so a test sets its blow and no content's tuning. */
export const bodyStrikeClass = (
  id: string,
  body: { readonly damageKind?: string; readonly damage?: number; readonly impulse?: number },
  attributes?: MeleeClassDef['attributes'],
): MeleeClassDef => ({
  id,
  damageVariance: 0,
  headDamageMultiplier: 1,
  limbDamageMultiplier: 1,
  speedMultiplier: 1,
  body: { damageKind: body.damageKind ?? 'blunt', damage: body.damage ?? 1, impulse: body.impulse ?? 0 },
  ...(attributes ? { attributes } : {}),
});

export const withMeleeClasses = <T extends { readonly meleeClasses: ReadonlyMap<string, MeleeClassDef> }>(
  content: T,
  ...classes: readonly MeleeClassDef[]
): T => ({ ...content, meleeClasses: new Map([...content.meleeClasses, ...classes.map((c) => [c.id, c] as const)]) });

const FIXTURE_STRIKE = 'fixture_bash_strike';

/** A synthetic body strike an actor bashes with. */
export const bashStrikeFixture = (
  meleeClasses: ReadonlyMap<string, MeleeClassDef>,
  body: { readonly impulse: number; readonly damageKind?: string },
) => ({
  meleeClasses: withMeleeClasses({ meleeClasses }, bodyStrikeClass(FIXTURE_STRIKE, body)).meleeClasses,
  /** The type, bashing with the fixture strike. */
  bashing: (type: ActorDef): ActorDef => ({ ...type, bashStrike: FIXTURE_STRIKE }),
});
