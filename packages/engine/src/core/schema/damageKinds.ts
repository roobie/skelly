import { check, optional, picklist, pipe, strictObject } from 'valibot';
import { attributeFeeds } from './attributes.ts';
import { Id } from './primitives.ts';

export const DamageKindSchema = pipe(
  strictObject({
    id: Id,
    class: picklist(['melee', 'non-melee']),
    /**
     * Attributes that scale the damage and impulse of every strike of this kind, the player's swing and an enemy's
     * body strike alike, so one row owns the kind's curve.
     */
    attributes: optional(
      strictObject({ damage: attributeFeeds('melee.damage'), impulse: attributeFeeds('melee.impulse') }),
    ),
  }),
  check(
    (kind) => kind.class === 'melee' || kind.attributes === undefined,
    'only a melee damage kind scales a strike by attributes',
  ),
);
