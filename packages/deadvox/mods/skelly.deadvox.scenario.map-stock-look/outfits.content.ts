import enemies from '../skelly.deadvox.actors/enemies.json' with { type: 'json' };
import { OUTFIT_MIX, POCKETS_TABLE, WALKER } from './templates.content.ts';

// A stand-in for a shambler that is passive and wears only a torso, so the outfit's cap is an equipment its type
// cannot wear and the map must leave out. Its figure is the shambler's own.
const shambler = enemies.actors.find(({ id }) => id === 'shambler')!;
const { agent: _agent, capability: _capability, ...body } = shambler;

export default {
  actors: [
    { ...body, id: WALKER, figureOf: 'shambler', authoredOnly: true, wearSlots: ['torso'], loot: POCKETS_TABLE },
  ],
  actorOutfits: [
    {
      id: 'map_stock_look_outfit',
      worn: { torso: { item: 'jacket', condition: 0.6 }, head: { item: 'baseball_cap', condition: 0.9 } },
      carried: { kind: 'fixed', items: [{ item: 'bandage', condition: 0.6 }] },
    },
  ],
  outfitMixes: [{ id: OUTFIT_MIX, entries: [{ outfit: 'map_stock_look_outfit', weight: 1 }] }],
};
