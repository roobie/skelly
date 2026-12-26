local find(id, size, layers, palette) = {
  id: id, size: size, layers: layers, palette: { '.': 'air', '=': 'dirt' } + palette,
  eligibility: { settlementKinds: ['rural'] },
  lootContext: { usage: ['Residential'], tier: 'Tier1' },
};
// Each quiet stop's one container rolls the find that fits its kind, or nothing, so no stop promises it.
local rows = import 'tools/jsonnet/lib/loot-rows.libsonnet';
local item = rows.item, nothing = rows.nothing;
local findTable(id, entries) = { id: id, rolls: [1, 1], entries: entries };
local stock(table) = { furniture: 'crate', loot: table };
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
  loot: [
    findTable('forest_shack_find', [item('kitchen_knife', 4, condition=[0.3, 0.6]), nothing(1)]),
    findTable('hunting_hut_find', [item('cartridge_308_h_winchester', 4, count=[2, 8]), nothing(1)]),
    findTable('small_campsite_find', [item('can_opener', 4), nothing(1)]),
    findTable('field_well_find', [item('water_bottle', 4), nothing(1)]),
    findTable('wayside_wreck_find', [item('hammer', 4, condition=[0.4, 1]), nothing(1)]),
    findTable('small_army_tent_find', [item('bandage', 2, count=[1, 2]), nothing(1)]),
  ],
  templates: [
    find('forest_shack', [8, 7, 8], shackLayers, timber + { C: stock('forest_shack_find') }),
    find('hunting_hut', [6, 7, 6], hideLayers, timber + {
      H: { furniture: 'hunting_crate', facing: 'e', loot: 'hunting_hut_find' },
    }) + { lootContext: { usage: ['Hunting'], tier: 'Tier1' } },
    find('small_campsite', [8, 4, 8], [
      ['========', '========', '========', '========', '========', '========', '========', '========'],
      ['........', '.TTTT...', '.T..T...', '.T..T...', '........', '....CC..', '....CC..', '........'],
      ['........', '.TTTT...', '.TTTT...', '.TTTT...', '........', '....CC..', '....CC..', '........'],
      ['........', '........', '........', '........', '........', '........', '........', '........'],
    ], { T: 'fabric', C: stock('small_campsite_find') }),
    find('field_well', [8, 4, 8], [
      ['========', '========', '========', '========', '========', '========', '========', '========'],
      ['........', '.ssss...', '.s..s...', '.s..s...', '.ssss...', '.....CC.', '.....CC.', '........'],
      ['........', '.ssss...', '.spps...', '.spps...', '.ssss...', '.....CC.', '.....CC.', '........'],
      ['........', '........', '........', '........', '........', '........', '........', '........'],
    ], { s: 'dressed_stone', p: 'planks', C: stock('field_well_find') }),
    find('wayside_wreck', [12, 5, 12], [
      ['============', '============', '============', '============', '============', '============', '============', '============', '============', '============', '============', '============'],
      ['............', '.VVVVV......', '.VVVVV......', '.VVVVV......', '.VVVVV......', '.VVVVV......', '.VVVVV..CC..', '.VVVVV..CC..', '.VVVVV......', '.VVVVV......', '.VVVVV......', '............'],
      ['............', '.VVVVV......', '.VVVVV......', '.VVVVV......', '.VVVVV......', '.VVVVV......', '.VVVVV..CC..', '.VVVVV..CC..', '.VVVVV......', '.VVVVV......', '.VVVVV......', '............'],
      ['............', '.VVVVV......', '.VVVVV......', '.VVVVV......', '.VVVVV......', '.VVVVV......', '.VVVVV......', '.VVVVV......', '.VVVVV......', '.VVVVV......', '.VVVVV......', '............'],
      ['............', '.VVVVV......', '.VVVVV......', '.VVVVV......', '.VVVVV......', '.VVVVV......', '.VVVVV......', '.VVVVV......', '.VVVVV......', '.VVVVV......', '.VVVVV......', '............'],
    ], { V: { vehicle: { blueprint: 'classic_4x4', facing: 'e', state: 'yard' } }, C: stock('wayside_wreck_find') }),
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
      B: { furniture: 'camp_cot' }, F: { furniture: 'footlocker', loot: 'small_army_tent_find' },
    }) + { lootContext: { usage: ['Military'], tier: 'Tier1' } },
  ],
}
