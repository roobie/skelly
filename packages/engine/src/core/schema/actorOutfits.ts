import { array, check, nonEmpty, omit, optional, pipe, record, strictObject } from 'valibot';
import { Id, Positive } from './primitives.ts';
import { FixedLootItem, GroundLootSupplySchema } from './templates.ts';

export const ActorOutfitSchema = strictObject({
  id: Id,
  worn: optional(record(Id, omit(FixedLootItem, ['count', 'placement', 'key', 'charging']))),
  carried: optional(GroundLootSupplySchema),
});

export const OutfitMixSchema = strictObject({
  id: Id,
  entries: pipe(
    array(strictObject({ outfit: Id, weight: Positive })),
    nonEmpty('needs at least one outfit'),
    check(
      (entries) => new Set(entries.map(({ outfit }) => outfit)).size === entries.length,
      'outfits must be distinct',
    ),
    check(
      (entries) => Number.isFinite(entries.reduce((sum, entry) => sum + entry.weight, 0)),
      'total weight must be finite',
    ),
  ),
});
