local find(id, size, layers, palette) = {
  id: id, size: size, layers: layers, palette: { '.': 'air', '=': 'dirt' } + palette,
  eligibility: { settlementKinds: ['rural'] },
  lootContext: { usage: ['Residential'], tier: 'Tier1' },
};
// Each small find holds one find in a fixed slot, so a quiet stop always rewards the visit.
local stock(item, extra={}) = { furniture: 'crate', items: [{ item: item, count: 1 } + extra] };
local shackLayers = [
  ['pppppppp', 'pppppppp', 'pppppppp', 'pppppppp', 'pppppppp', 'pppppppp', 'pppppppp', 'pppppppp'],
  ['ww....ww', 'w......w', 'w......w', 'w......w', 'w......w', 'w...CC.w', 'w...CC.w', 'wwwwwwww'],
  ['ww....ww', 'w......w', 'w......w', 'w......w', 'w......w', 'w...CC.w', 'w...CC.w', 'wwwwwwww'],
  ['ww....ww', 'w......w', 'w......w', 'w......w', 'w......w', 'w......w', 'w......w', 'wwwwwwww'],
  ['ww....ww', 'w......w', 'w......w', 'w......w', 'w......w', 'w......w', 'w......w', 'wwwwwwww'],
  ['wwbbbbww', 'w......w', 'w......w', 'w......w', 'w......w', 'w......w', 'w......w', 'wwwwwwww'],
  ['rrrrrrrr', 'rrrrrrrr', 'rrrrrrrr', 'rrrrrrrr', 'rrrrrrrr', 'rrrrrrrr', 'rrrrrrrr', 'rrrrrrrr'],
];
// A hunter's hide: smaller than the shack, with a shooting slit in its back wall over the cartridge crate.
local hideLayers = [
  ['pppppp', 'pppppp', 'pppppp', 'pppppp', 'pppppp', 'pppppp'],
  ['ww..ww', 'w....w', 'w....w', 'wHHH.w', 'wHHH.w', 'wwwwww'],
  ['ww..ww', 'w....w', 'w....w', 'wHHH.w', 'wHHH.w', 'wwwwww'],
  ['ww..ww', 'w....w', 'w....w', 'w....w', 'w....w', 'wwwwww'],
  ['ww..ww', 'w....w', 'w....w', 'w....w', 'w....w', 'ww..ww'],
  ['wwbbww', 'w....w', 'w....w', 'w....w', 'w....w', 'wwbbww'],
  ['rrrrrr', 'rrrrrr', 'rrrrrr', 'rrrrrr', 'rrrrrr', 'rrrrrr'],
];
local timber = { p: 'plank_floor', w: 'plank_wall', b: 'steel_joist', r: 'galvanized' };
{
  templates: [
    find('forest_shack', [8, 7, 8], shackLayers, timber + { C: stock('kitchen_knife', { condition: 0.4 }) }),
    find('hunting_hut', [6, 7, 6], hideLayers, timber + {
      H: { furniture: 'hunting_crate', items: [{ item: 'cartridge_308_h_winchester', count: 4 }] },
    }) + { lootContext: { usage: ['Hunting'], tier: 'Tier1' } },
    find('small_campsite', [8, 4, 8], [
      ['========', '========', '========', '========', '========', '========', '========', '========'],
      ['........', '.TTTT...', '.T..T...', '.T..T...', '........', '....CC..', '....CC..', '........'],
      ['........', '.TTTT...', '.TTTT...', '.TTTT...', '........', '....CC..', '....CC..', '........'],
      ['........', '........', '........', '........', '........', '........', '........', '........'],
    ], { T: 'fabric', C: stock('can_opener') }),
    find('field_well', [8, 4, 8], [
      ['========', '========', '========', '========', '========', '========', '========', '========'],
      ['........', '.ssss...', '.s..s...', '.s..s...', '.ssss...', '.....CC.', '.....CC.', '........'],
      ['........', '.ssss...', '.spps...', '.spps...', '.ssss...', '.....CC.', '.....CC.', '........'],
      ['........', '........', '........', '........', '........', '........', '........', '........'],
    ], { s: 'dressed_stone', p: 'planks', C: stock('water_bottle') }),
    find('wayside_wreck', [12, 5, 12], [
      ['============', '============', '============', '============', '============', '============', '============', '============', '============', '============', '============', '============'],
      ['............', '.VVVV.......', '.VVVV.......', '.VVVV.......', '.VVVV.......', '.VVVV.......', '.VVVV...CC..', '.VVVV...CC..', '.VVVV.......', '.VVVV.......', '............', '............'],
      ['............', '.VVVV.......', '.VVVV.......', '.VVVV.......', '.VVVV.......', '.VVVV.......', '.VVVV...CC..', '.VVVV...CC..', '.VVVV.......', '.VVVV.......', '............', '............'],
      ['............', '.VVVV.......', '.VVVV.......', '.VVVV.......', '.VVVV.......', '.VVVV.......', '.VVVV.......', '.VVVV.......', '.VVVV.......', '.VVVV.......', '............', '............'],
      ['............', '.VVVV.......', '.VVVV.......', '.VVVV.......', '.VVVV.......', '.VVVV.......', '.VVVV.......', '.VVVV.......', '.VVVV.......', '.VVVV.......', '............', '............'],
    ], { V: { furniture: 'workshop_stripped_car', facing: 'n' }, C: stock('hammer') }),
    find('small_wood_lot', [8, 4, 8], [
      ['========', '========', '========', '========', '========', '========', '========', '========'],
      ['........', '.LLL....', '.LLL....', '........', '........', '....CC..', '....CC..', '........'],
      ['........', '.LLL....', '.LLL....', '........', '........', '....CC..', '....CC..', '........'],
      ['........', '.LLL....', '.LLL....', '........', '........', '........', '........', '........'],
    ], { L: { furniture: 'log_pile' }, C: stock('hacksaw') }),
    // A lone army tent: a canvas bay either side of an open aisle. Canvas spans one cell, so each bay is two cells wide
    // between walls that carry its roof, which a cot just fills.
    find('small_army_tent', [12, 4, 8], [
      ['============', '============', '============', '============', '============', '============', '============', '============'],
      ['TTTT....TTTT', 'T..........T', 'TBBT....TBBT', 'TBBT....TBBT', 'TBBT....TBBT', 'TBBT....TBBT', 'T..T....TFFT', 'TTTT....TTTT'],
      ['TTTT....TTTT', 'TTTT....TTTT', 'TTTT....TTTT', 'TTTT....TTTT', 'TTTT....TTTT', 'TTTT....TTTT', 'TTTT....TTTT', 'TTTT....TTTT'],
      ['............', '............', '............', '............', '............', '............', '............', '............'],
    ], {
      T: 'fabric', B: { furniture: 'camp_cot' }, F: { furniture: 'footlocker', items: [{ item: 'bandage', count: 1 }] },
    }) + { lootContext: { usage: ['Military'], tier: 'Tier1' } },
  ],
}
