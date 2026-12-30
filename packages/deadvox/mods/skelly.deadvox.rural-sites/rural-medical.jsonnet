local medical = { usage: ['Medical'], tier: 'Tier1' };
local floor = [
  'kkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkkkkkkk',
];
local furnished = [
  '#####################', '#......#......#.....#', '#.WWW..#.MM...#.....#', '#.WWW..#F.....#LL...#',
  '#c.....#BB....#...bb#', '#c.....#BB....O...bbE', '#c.....#BB....O...bbE', '#c.....#BB....#...bb#',
  '#AA....#......#.....#', '#......#......#.SC..#', '#......###..#########', '#......O.......O..TT#',
  '#......O.......O..TT#', '#########DD##########',
];
local low = [
  '#####################', '#......#......#.....#', '#.WWW..#.MM...#.....#', '#.WWW..#F.....#LL...#',
  '#c.....#......#.....#', '#c.....#......O.....E', '#c.....#......O.....E', '#c.....#......#.....#',
  '#AA....#......#.....#', '#......#......#.SC..#', '#......###..#########', '#......O.......O..TT#',
  '#......O.......O..TT#', '##...####DD#####...##',
];
local upper = [
  '##===####===####===##', '#......#......#.....#', '#......#.MM...#.....#', '#......#......#LL...#',
  '#......#......#.....#', '#......#......O.....E', '#......#......O.....E', '#......#......#.....#',
  '#......#......#.....#', '#......#......#.....#', '#......###..#########', '#......O.......O....#',
  '#......O.......O....#', '##===####DD#####===##',
];
local walls = [
  '##...####...####...##', '#......#......#.....#', '#......#......#.....#', '#......#......#LL...#',
  '#......#......#.....#', '#......#......O.....E', '#......#......O.....E', '#......#......#.....#',
  '#......#......#.....#', '#......#......#.....#', '#......###..#########', '#......O.......O....#',
  '#......O.......O....#', '##...####DD#####...##',
];
// The roofing is masonry, which spans little, so timber beams run front to back to carry it. Each ends on solid wall,
// clear of the windows.
local lintel = [
  '#####################', '#....I.#....I.#I....#', '#....I.#....I.#I....#', '#....I.#....I.#I....#',
  '#....I.#....I.#I....#', '#....I.#....I.#I....#', '#....I.#....I.#I....#', '#....I.#....I.#I....#',
  '#....I.#....I.#I....#', '#....I.#....I.#I....#', '#....I.###..#########', '#....I.#.......#....#',
  '#....I.#.......#....#', '#####################',
];
local roof = [
  '^^^^^^^^^^^^^^^^^^^^^', '^^^^^^^^^^^^^^^^^^^^^', '^^^^^^^^^^^^^^^^^^^^^', '^^^^^^^^^^^^^^^^^^^^^',
  '^^^^^^^^^^^^^^^^^^^^^', '^^^^^^^^^^^^^^^^^^^^^', '^^^^^^^^^^^^^^^^^^^^^', '^^^^^^^^^^^^^^^^^^^^^',
  '^^^^^^^^^^^^^^^^^^^^^', '^^^^^^^^^^^^^^^^^^^^^', '^^^^^^^^^^^^^^^^^^^^^', '^^^^^^^^^^^^^^^^^^^^^',
  '^^^^^^^^^^^^^^^^^^^^^', '^^^^^^^^^^^^^^^^^^^^^',
];
local ridge = [
  '.....................', '.....................', '.....................', '.....................',
  '^^^^^^^^^^^^^^^^^^^^^', '^^^^^^^^^^^^^^^^^^^^^', '^^^^^^^^^^^^^^^^^^^^^', '^^^^^^^^^^^^^^^^^^^^^',
  '^^^^^^^^^^^^^^^^^^^^^', '^^^^^^^^^^^^^^^^^^^^^', '.....................', '.....................',
  '.....................', '.....................',
];
local yardGround = [
  'ggggggggggggggggggggg', 'ggggggggggggggggggggg', 'ggggggggggggggggggggg', 'ggggggggggggggggggggg',
  'ggggggggggggggggggggg', 'ggggggggggggggggggggg', 'ggggggggggggggggggggg', 'ggggggggggggggggggggg',
  'ggggggggggggggggggggg', 'ggggggggggggggggggggg', 'ggggggggggggggggggggg', 'ggggggggggggggggggggg',
  'ggggggggggggggggggggg', 'ggggggggggggggggggggg', 'ggggggggrrrrrgggggggg', 'ggggggggrrrrrgddddddg',
  'ggggggggrrrrrgddddddg', 'ggggggggrrrrrgddddddg', 'ggggggggrrrrrgddddddg', 'ggggggggrrrrrgddddddg',
  'ggggggggrrrrrgddddddg', 'ggggggggrrrrrgddddddg', 'ggggggggrrrrrgddddddg', 'ggggggggggggggggggggg',
];
local yardFurniture = [
  '.....................', '.....................', '.....................', '.....................',
  '.....................', '.....................', '.....................', '..ii.............ii..',
  '...SS................', '...SS..........ss....', '...............ss....', '.....................',
  '.....................', '.....................', '.......w.....w.......', '.....................',
  '.......w.............', '.....................', '.............w.......', '.....................',
  '.BBBB............NN..', '.BBBB............NN..', '.w.....w.....w.......', '.....................',
];
local yardUpper = [
  '.....................', '.....................', '.....................', '.....................',
  '.....................', '.....................', '.....................', '..ii.............ii..',
  '...SS................', '...SS................', '.....................', '.....................',
  '.....................', '.....................', '.....................', '.....................',
  '.....................', '.....................', '.....................', '.....................',
  '.................NN..', '.................NN..', '.....................', '.....................',
];
local yardTop = [
  '.....................', '.....................', '.....................', '.....................',
  '.....................', '.....................', '.....................', '.....................',
  '...SS................', '...SS................', '.....................', '.....................',
  '.....................', '.....................', '.....................', '.....................',
  '.....................', '.....................', '.....................', '.....................',
  '.....................', '.....................', '.....................', '.....................',
];
{
  templates: [
    {
      id: 'rural_medical_post', size: [21, 8, 14], lootContext: medical,
      palette: {
        '.': 'air', '#': 'brick', '=': 'window_frame', k: 'concrete', '^': 'roof', I: 'timber_beam_z',
        D: { furniture: 'wood_door' }, O: { furniture: 'wood_door', facing: 'e' }, E: { furniture: 'station_emergency_door', facing: 'e' },
        W: { furniture: 'desk', loot: 'medical_filler' }, c: { furniture: 'chair', facing: 'e' }, B: { furniture: 'medical_examination_couch' }, b: { furniture: 'bed' },
        F: { furniture: 'medical_folding_screen' }, M: { furniture: 'medical_cabinet', facing: 's', loot: 'medical_filler' }, L: { furniture: 'shelf', loot: 'medical_filler' },
        A: { furniture: 'washbasin', facing: 's' }, S: { furniture: 'medical_steam_sterilizer' }, C: { furniture: 'medical_card_file', loot: 'medical_filler' }, T: { furniture: 'toilet', facing: 's' },
      },
      layers: [floor, furnished, low, upper, walls, lintel, roof, ridge],
      access: { ground: 'ground', entrance: [9, 1, 12], storeys: [{ id: 'ground', floor: 1 }], stairs: [] },
    },
    {
      id: 'rural_medical_grounds', size: [21, 4, 24], lootContext: medical,
      palette: {
        '.': 'air', g: { ground: true }, r: 'dirt', d: 'dirt', B: { furniture: 'medical_bike_rack' }, N: { furniture: 'medical_bin_enclosure' },
        S: { furniture: 'shrub_tall' }, s: { furniture: 'shrub_small' }, i: { furniture: 'creeper_strip' }, w: { furniture: 'weed_tuft' },
      },
      layers: [yardGround, yardFurniture, yardUpper, yardTop],
    },
  ],
  layouts: [{
    id: 'rural_medical_post_demo', demo: true, lootContext: medical,
    attemptPolicy: (import 'tools/jsonnet/lib/attempt-policy.libsonnet').persistent,
    bounds: { x0: 32, z0: 32, x1: 96, z1: 96 }, ground: 21, terrain: [],
    buildings: [
      { template: 'rural_medical_post', position: [52, 21, 52], rotation: 0 },
      { template: 'rural_medical_grounds', position: [52, 21, 59], rotation: 0 },
    ],
    player: { position: [57, 21.5, 65], bearing: 0 }, actors: [], woodlands: [],
    tracks: [{ points: [[57, 82], [57, 59]], width: 2.5, surface: 'dirt' }],
  }],
}
