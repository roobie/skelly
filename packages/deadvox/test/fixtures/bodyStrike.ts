import type { ActorDef, MeleeClassDef } from '@skelly/engine/internal/core/content.ts';
import type { StrikeContent } from '@skelly/engine/internal/core/meleeStrike.ts';

/** A body-only strike, whose blow its test sets. */
export const bodyStrikeClass = (
  id: string,
  body: { readonly damageKind?: string; readonly damage?: number; readonly impulse?: number },
): MeleeClassDef => ({
  id,
  body: { damageKind: body.damageKind ?? 'blunt', damage: body.damage ?? 1, impulse: body.impulse ?? 0 },
});

/**
 * Adds the strikes and drops every damage kind's strike curve, so each strike lands at the blow its test sets and no
 * content's tuning scales it.
 */
export const withMeleeClasses = <T extends StrikeContent>(content: T, ...classes: readonly MeleeClassDef[]): T => ({
  ...content,
  meleeClasses: new Map([...content.meleeClasses, ...classes.map((c) => [c.id, c] as const)]),
  damageKinds: new Map([...content.damageKinds].map(([id, { attributes: _curve, ...kind }]) => [id, kind])),
});

const FIXTURE_STRIKE = 'fixture_bash_strike';

/** A synthetic body strike an actor bashes with. */
export const bashStrikeFixture = (
  content: StrikeContent,
  body: { readonly impulse: number; readonly damageKind?: string },
) => {
  const { meleeClasses, damageKinds } = withMeleeClasses(content, bodyStrikeClass(FIXTURE_STRIKE, body));
  return {
    meleeClasses,
    damageKinds,
    /** The type, bashing with the fixture strike. */
    bashing: (type: ActorDef): ActorDef => ({ ...type, bashStrike: FIXTURE_STRIKE }),
  };
};
