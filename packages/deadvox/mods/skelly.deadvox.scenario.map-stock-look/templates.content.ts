// The one destination the stock look stands: a desk with fixed stock, a surface item and a table that rolls more than
// its pocket holds, a crate of packaged stock, an empty crate, an authored corpse, an actor marker and a ground pile.
// Layer 0 is the ground's surface; each layer above is half a metre, and a piece fills its whole footprint with its
// palette letter.
export const DESK_TABLE = 'map_stock_look_desk';
export const PILE_TABLE = 'map_stock_look_pile';
export const POCKETS_TABLE = 'map_stock_look_pockets';
export const WALKER = 'map_stock_look_walker';
export const OUTFIT_MIX = 'map_stock_look_mix';
export const TABLET = 'map_stock_look_tablet';
export const TABLET_FORM = 'map_stock_look_tablet_form';
export const BOTTLE = 'map_stock_look_bottle';
export const CORPSE = 'map_stock_look_corpse';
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
        C: { furniture: 'crate', items: [{ item: TABLET, count: 1 }] },
        W: { spawn: WALKER, outfitMix: OUTFIT_MIX },
        E: { furniture: 'crate' },
        B: { furniture: CORPSE, facing: 's', items: [{ item: 'bandage', count: 1 }] },
        P: { groundLoot: { kind: 'fixed', items: [{ item: 'canned_beans', count: 2 }], table: PILE_TABLE } },
      },
      layers: [
        Array.from({ length: 5 }, () => 'kkkkkkkkk'),
        ['DDD.CC.EE', 'DDD.CC.EE', bare, 'BBBB..P..', 'BBBB...W.'],
        ['DDD.CC.EE', 'DDD.CC.EE', bare, bare, bare],
        ...Array.from({ length: 3 }, () => Array.from({ length: 5 }, () => bare)),
      ],
    },
  ],
};
