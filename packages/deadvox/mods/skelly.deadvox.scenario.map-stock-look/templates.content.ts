// The one destination the stock look stands: a desk with fixed stock, a surface item and a table that rolls more than
// its 5x3 pocket holds, an empty crate, and a ground pile. Layer 0 is the ground's surface; each layer above is half a
// metre, and a piece fills its whole footprint with its palette letter.
export const DESK_TABLE = 'map_stock_look_desk';
export const PILE_TABLE = 'map_stock_look_pile';
const lootContext = { usage: ['Residential'], tier: 'Tier1' };
const bare = '.........';

export default {
  templates: [
    {
      id: 'map_stock_look_house',
      lootContext,
      size: [9, 6, 5],
      palette: {
        '.': 'air',
        k: 'concrete',
        D: {
          furniture: 'desk',
          facing: 's',
          loot: DESK_TABLE,
          items: [
            { item: 'canned_beans', count: 1 },
            { item: 'lighter', count: 1, placement: 'surface' },
          ],
        },
        C: { furniture: 'crate' },
        P: { groundLoot: { kind: 'fixed', items: [{ item: 'canned_beans', count: 2 }], table: PILE_TABLE } },
      },
      layers: [
        Array.from({ length: 5 }, () => 'kkkkkkkkk'),
        ['DDD.CC...', 'DDD.CC...', bare, '......P..', bare],
        ['DDD.CC...', 'DDD.CC...', bare, bare, bare],
        ...Array.from({ length: 3 }, () => Array.from({ length: 5 }, () => bare)),
      ],
    },
  ],
};
