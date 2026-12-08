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
  ['wwwwwwww', 'w......w', 'w......w', 'w......w', 'w......w', 'w......w', 'w......w', 'wwwwwwww'],
  ['rrrrrrrr', 'rrrrrrrr', 'rrrrrrrr', 'rrrrrrrr', 'rrrrrrrr', 'rrrrrrrr', 'rrrrrrrr', 'rrrrrrrr'],
];
// A hunter's hide: smaller than the shack, with shooting slits at a standing eye's height in its back wall and one side
// wall. The cartridge crate stands along the other side wall, leaving the corner between the slits clear to shoot from.
local hideLayers = [
  ['pppppp', 'pppppp', 'pppppp', 'pppppp', 'pppppp', 'pppppp'],
  ['ww..ww', 'w....w', 'wHH..w', 'wHH..w', 'wHH..w', 'wwwwww'],
  ['ww..ww', 'w....w', 'wHH..w', 'wHH..w', 'wHH..w', 'wwwwww'],
  ['ww..ww', 'w....w', 'w....w', 'w....w', 'w....w', 'wwwwww'],
  ['ww..ww', 'w....w', 'w....w', 'w.....', 'w.....', 'www..w'],
  ['wwwwww', 'w....w', 'w....w', 'w....w', 'w....w', 'wwwwww'],
  ['rrrrrr', 'rrrrrr', 'rrrrrr', 'rrrrrr', 'rrrrrr', 'rrrrrr'],
];
local timber = { p: 'plank_floor', w: 'plank_wall', r: 'galvanized' };
// The tent's pieces stand fixed, so its canvas can't be carried off as loose sheets.
local tent(piece, facing='n') = { furniture: piece, fixed: true } + (if facing == 'n' then {} else { facing: facing });
{
  templates: [
    find('forest_shack', [8, 7, 8], shackLayers, timber + { C: stock('kitchen_knife', { condition: 0.4 }) }),
    find('hunting_hut', [6, 7, 6], hideLayers, timber + {
      H: { furniture: 'hunting_crate', facing: 'e', items: [{ item: 'cartridge_308_h_winchester', count: 4 }] },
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
    // A lone army tent of canvas on poles, its pieces from `../skelly.deadvox.camp/army-tent.libsonnet`: a cot either
    // side of the aisle between its two doors, and a footlocker at the foot of one.
    find('small_army_tent', [12, 7, 8], [
      ['============', '============', '============', '============', '============', '============', '============', '============'],
      ['SEEEEEEEEEEs', 'SBB......BBs', 'SBB......BBs', 'SBB......BBs', 'SBB......BBs', 'S........FFs', 'S..........s', 'Seeeeeeeeees'],
      ['SEEEEEEEEEEs', 'S..........s', 'S..........s', 'S..........s', 'S..........s', 'S..........s', 'S..........s', 'Seeeeeeeeees'],
      ['SEEEEEEEEEEs', 'S..........s', 'S..........s', 'S..........s', 'S..........s', 'S..........s', 'S..........s', 'Seeeeeeeeees'],
      ['RRRRRRRRRRRR', 'RRRRRRRRRRRR', 'RRRRRRRRRRRR', 'RRRRRRRRRRRR', 'RRRRRRRRRRRR', 'RRRRRRRRRRRR', 'RRRRRRRRRRRR', 'RRRRRRRRRRRR'],
      ['RRRRRRRRRRRR', 'RRRRRRRRRRRR', 'RRRRRRRRRRRR', 'RRRRRRRRRRRR', 'RRRRRRRRRRRR', 'RRRRRRRRRRRR', 'RRRRRRRRRRRR', 'RRRRRRRRRRRR'],
      ['RRRRRRRRRRRR', 'RRRRRRRRRRRR', 'RRRRRRRRRRRR', 'RRRRRRRRRRRR', 'RRRRRRRRRRRR', 'RRRRRRRRRRRR', 'RRRRRRRRRRRR', 'RRRRRRRRRRRR'],
    ], {
      S: tent('army_tent_side'), s: tent('army_tent_side', 's'), E: tent('army_tent_end'), e: tent('army_tent_end', 's'),
      R: tent('army_tent_roof'),
      B: { furniture: 'camp_cot' }, F: { furniture: 'footlocker', items: [{ item: 'bandage', count: 1 }] },
    }) + { lootContext: { usage: ['Military'], tier: 'Tier1' } },
  ],
}
