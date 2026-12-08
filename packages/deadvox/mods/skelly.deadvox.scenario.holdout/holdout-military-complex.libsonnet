// The military complex: the army's camp behind a chain-link perimeter, the land's first large site, one compound that
// takes a whole fill cell. Why a compound and why the armoury stands in it: `packages/deadvox/docs/holdout.md`,
// "Large sites".
//
// The plan follows how garrison compounds are laid out, without copying any one:
// - an admin and living half on the gate side, with barracks round an open square;
// - a utilitarian half at the back: the motor pool's shed, its vehicle park and fuel point, and the depot;
// - one main gate with a guardhouse beside the road in, and a separate vehicle gate into the motor pool;
// - the arms behind a fence of their own, in the corner farthest from the barracks;
// - a clear strip inside the perimeter.
// The plan is drawn unturned with the main gate to the south: metres from its minimum corner, each child's footprint
// corner and its own turn. A child is its own building, so it is its own lot when the ground has relief.
local kit = import 'tools/jsonnet/lib/kit-piece.libsonnet';
local context = { usage: ['Military'], tier: 'Tier1' };
// Chain link four courses up between concrete posts, standing on the ground course.
local palette = { '.': { ground: true }, f: 'chain_link', p: 'concrete' };
local panel = {
  id: 'military_fence_panel', size: [16, 6, 1], lootContext: context, palette: palette,
  layers: [
    ['................'],
    ['pfffffffpfffffff'],
    ['pfffffffpfffffff'],
    ['pfffffffpfffffff'],
    ['pfffffffpfffffff'],
    ['p.......p.......'],
  ],
};
// The corner post with a post's span of fence along each side, so the two sides meet closed.
local corner = {
  id: 'military_fence_corner', size: [8, 6, 8], lootContext: context, palette: palette,
  layers: [
    ['........', '........', '........', '........', '........', '........', '........', '........'],
    ['pfffffff', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......'],
    ['pfffffff', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......'],
    ['pfffffff', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......'],
    ['pfffffff', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......', 'f.......'],
    ['p.......', '........', '........', '........', '........', '........', '........', '........'],
  ],
};
// A way in: two tall gate posts either side of a six-metre opening, the gates long gone, over a concrete sill. It is a
// map piece, because only a piece carries a road port: the port is the gate, so the start, the review map and a road
// joining the complex (#2351) all read one opening. Its front row, the posts' line, is the fence line; the sill and
// the reserved opening reach two metres in, so a body can stand in the gateway. '_' is reserved for the road and
// the body, '.' is plain air.
local gateStyle = 'military_fence';
local gateLayers = [
  ['kkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkk', 'kkkkkkkkkkkkkkkk'],
  ['pp____________pp', '..____________..', '..____________..', '..____________..'],
  ['pp____________pp', '..____________..', '..____________..', '..____________..'],
  ['pp____________pp', '..____________..', '..____________..', '..____________..'],
  ['pp____________pp', '..____________..', '..____________..', '..____________..'],
  ['pp............pp', '................', '................', '................'],
  ['pp............pp', '................', '................', '................'],
  ['pp............pp', '................', '................', '................'],
];
local gatePiece = {
  id: 'military_fence_gate_piece', size: [16, 8, 4], style: gateStyle, lootContext: context,
  palette: {
    k: { role: 'support', material: 'sill' },
    p: { role: 'support', material: 'posts' },
    '_': { role: 'opening', material: 'opening' },
    '.': { role: 'opening', material: 'opening' },
  },
  layers: gateLayers,
  ownership: kit.ownership(gateLayers, { _: 'R', '.': 'A' }),
  anchors: {},
  ports: [{
    id: 'gate', type: 'military_road', at: [8, 1, 0], facing: 'n', traversal: 'walk', aperture: [10, 4],
    clearance: { min: [2, 1, 0], size: [12, 4, 4] }, standing: [8, 1, 2],
  }],
};
local gate = kit.assembly('military_fence_gate', gatePiece, ['gate']);
// The motor pool's hardstand: trucks and light vehicles left parked in two rows with a lane between, the cover on the
// way in from the motor-pool gate. Each hulk is drawn through every course it stands in. Its entrance is in the lane
// between the rows, where a body stands among the hulks.
local parked = [
  '..............................',
  '..............................',
  '.HHHHHH..HHHHHH..hhhhh..HHHHHH',
  '.HHHHHH..HHHHHH..hhhhh..HHHHHH',
  '.HHHHHH..HHHHHH..hhhhh..HHHHHH',
  '.HHHHHH..HHHHHH..hhhhh..HHHHHH',
  '.HHHHHH..HHHHHH..hhhhh..HHHHHH',
  '.HHHHHH..HHHHHH..hhhhh..HHHHHH',
  '.HHHHHH..HHHHHH..hhhhh..HHHHHH',
  '.HHHHHH..HHHHHH..hhhhh..HHHHHH',
  '.HHHHHH..HHHHHH..hhhhh..HHHHHH',
  '.HHHHHH..HHHHHH..hhhhh..HHHHHH',
  '.HHHHHH..HHHHHH.........HHHHHH',
  '.HHHHHH..HHHHHH.........HHHHHH',
  '.HHHHHH..HHHHHH.........HHHHHH',
  '.HHHHHH..HHHHHH.........HHHHHH',
  '..............................',
  '..............................',
  '..............................',
  '..............................',
  '..............................',
  '..............................',
  '..............................',
  '..............................',
  '..............................',
  '..............................',
  '..............................',
  '..............................',
  '.HHHHHH...hhhhh..HHHHHH.......',
  '.HHHHHH...hhhhh..HHHHHH.......',
  '.HHHHHH...hhhhh..HHHHHH.......',
  '.HHHHHH...hhhhh..HHHHHH.......',
  '.HHHHHH...hhhhh..HHHHHH.......',
  '.HHHHHH...hhhhh..HHHHHH.......',
  '.HHHHHH...hhhhh..HHHHHH.......',
  '.HHHHHH...hhhhh..HHHHHH.......',
  '.HHHHHH...hhhhh..HHHHHH.......',
  '.HHHHHH...hhhhh..HHHHHH.......',
  '.HHHHHH..........HHHHHH.......',
  '.HHHHHH..........HHHHHH.......',
  '.HHHHHH..........HHHHHH.......',
  '.HHHHHH..........HHHHHH.......',
  '..............................',
  '..............................',
];
local trucks = [
  '..............................',
  '..............................',
  '.HHHHHH..HHHHHH.........HHHHHH',
  '.HHHHHH..HHHHHH.........HHHHHH',
  '.HHHHHH..HHHHHH.........HHHHHH',
  '.HHHHHH..HHHHHH.........HHHHHH',
  '.HHHHHH..HHHHHH.........HHHHHH',
  '.HHHHHH..HHHHHH.........HHHHHH',
  '.HHHHHH..HHHHHH.........HHHHHH',
  '.HHHHHH..HHHHHH.........HHHHHH',
  '.HHHHHH..HHHHHH.........HHHHHH',
  '.HHHHHH..HHHHHH.........HHHHHH',
  '.HHHHHH..HHHHHH.........HHHHHH',
  '.HHHHHH..HHHHHH.........HHHHHH',
  '.HHHHHH..HHHHHH.........HHHHHH',
  '.HHHHHH..HHHHHH.........HHHHHH',
  '..............................',
  '..............................',
  '..............................',
  '..............................',
  '..............................',
  '..............................',
  '..............................',
  '..............................',
  '..............................',
  '..............................',
  '..............................',
  '..............................',
  '.HHHHHH..........HHHHHH.......',
  '.HHHHHH..........HHHHHH.......',
  '.HHHHHH..........HHHHHH.......',
  '.HHHHHH..........HHHHHH.......',
  '.HHHHHH..........HHHHHH.......',
  '.HHHHHH..........HHHHHH.......',
  '.HHHHHH..........HHHHHH.......',
  '.HHHHHH..........HHHHHH.......',
  '.HHHHHH..........HHHHHH.......',
  '.HHHHHH..........HHHHHH.......',
  '.HHHHHH..........HHHHHH.......',
  '.HHHHHH..........HHHHHH.......',
  '.HHHHHH..........HHHHHH.......',
  '.HHHHHH..........HHHHHH.......',
  '..............................',
  '..............................',
];
local vehiclePark = {
  id: 'military_vehicle_park', size: [30, 7, 44], lootContext: context,
  palette: {
    '.': 'air', a: 'asphalt',
    H: { furniture: 'site_hulk_cargo_truck' }, h: { furniture: 'site_hulk_tactical' },
  },
  layers: [[
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
  ], parked, parked, parked, parked, trucks, trucks],
  access: { ground: 'ground', entrance: [8, 1, 20], storeys: [{ id: 'ground', floor: 1 }], stairs: [] },
};
local child(id, template, at, rotation, style=null) =
  { id: id, template: template, at: at, rotation: rotation } + (if style == null then {} else { style: style });
local fence(id, template, at, rotation) = child(id, template, at, rotation) { part: 'perimeter' };
// A gate in the perimeter, its port facing out of the plan: unturned the port faces north, so a gate on the south
// side turns half round.
local wayIn(id, at, rotation) = child(id, gate.id, at, rotation) { part: 'gate' };
{
  templates: [panel, corner, vehiclePark],
  mapStyles: [{
    id: gateStyle,
    bindings: {
      sill: { role: 'support', block: 'concrete' },
      posts: { role: 'support', block: 'concrete' },
      opening: { role: 'opening', block: 'air' },
    },
  }],
  // The road a gate opens onto, a two-lane service road, on which a road joining the complex docks (#2351).
  roadProfiles: [{ id: 'military_road', widthMetres: 5, surface: 'asphalt' }],
  mapPieces: [gatePiece],
  mapAssemblies: [gate],
  // Who stands in the yard between the buildings: the garrison that never left and what came for it.
  garrison: { count: [8, 14], actors: [
    { actor: 'military_shambler', weight: 4 },
    { actor: 'shambler', weight: 2 },
    { actor: 'runner', weight: 2 },
    { actor: 'acid_zombie', weight: 1 },
    { actor: 'brute_shambler', weight: 1 },
  ] },
  // `distance` leans the complex's cell away from the shelter, as the land's great prizes lean; `cellMetres` is the
  // fill's grid, whose one cell the complex takes.
  ask(distance, cellMetres):: {
    kind: 'compound',
    id: 'military_complex',
    cellMetres: cellMetres,
    size: [96, 96],
    distance: distance,
    occupants: $.garrison,
    children: [
      // The living half by the main gate: the guardhouse beside the road in, the watch post in the corner over the
      // gate, and the two barrack blocks facing each other across the parade square.
      child('guardhouse', 'military_checkpoint_build', [36, 82], 90, 'work_site_block'),
      child('watch_post', 'military_checkpoint_build', [84, 82], 270, 'work_site_block'),
      child('barrack_west', 'military_barrack_block_build', [16, 48], 90, 'work_site_block'),
      child('barrack_east', 'military_barrack_block_build', [72.5, 48], 270, 'work_site_block'),
      // The working half at the back: the vehicle shed opening onto the vehicle park inside the motor-pool gate, the
      // fuel point at the shed's end, and the depot facing the square.
      child('vehicle_shed', 'military_vehicle_shed', [5, 5], 90),
      child('vehicle_park', vehiclePark.id, [24, 6], 0),
      child('fuel_point', 'industry_fuel_store_build', [5, 35], 90, 'work_site_block'),
      child('supply_depot', 'military_supply_depot_build', [42, 6], 180, 'work_site_block'),
      // The prize: the armoury in the far corner from the barracks, behind a fence of its own whose one gate faces the
      // square.
      child('armoury', 'military_armoury', [70, 9.5], 180),
      fence('arms_corner_nw', corner.id, [67, 5], 0),
      fence('arms_corner_ne', corner.id, [87, 5], 90),
      fence('arms_corner_se', corner.id, [87, 25], 180),
      fence('arms_corner_sw', corner.id, [67, 25], 270),
      fence('arms_north_1', panel.id, [71, 5], 0),
      fence('arms_north_2', panel.id, [79, 5], 0),
      fence('arms_gate', gate.id, [71, 27], 180),
      fence('arms_south_2', panel.id, [79, 28.5], 0),
      fence('arms_west_1', panel.id, [67, 9], 90),
      fence('arms_west_2', panel.id, [67, 17], 90),
      fence('arms_east_1', panel.id, [90.5, 9], 90),
      fence('arms_east_2', panel.id, [90.5, 17], 90),
      // The perimeter: a corner at each corner and eleven spans along each side between them, each a fence panel but
      // for the two ways in: the main gate in the middle of the south side, listed first so the start stands there,
      // and the motor-pool gate in the north side.
      wayIn('main_gate', [44, 94], 180),
      wayIn('motor_pool_gate', [28, 0], 0),
      fence('corner_nw', corner.id, [0, 0], 0),
      fence('corner_ne', corner.id, [92, 0], 90),
      fence('corner_se', corner.id, [92, 92], 180),
      fence('corner_sw', corner.id, [0, 92], 270),
      fence('north_1', panel.id, [4, 0], 0),
      fence('north_2', panel.id, [12, 0], 0),
      fence('north_3', panel.id, [20, 0], 0),
      fence('north_5', panel.id, [36, 0], 0),
      fence('north_6', panel.id, [44, 0], 0),
      fence('north_7', panel.id, [52, 0], 0),
      fence('north_8', panel.id, [60, 0], 0),
      fence('north_9', panel.id, [68, 0], 0),
      fence('north_10', panel.id, [76, 0], 0),
      fence('north_11', panel.id, [84, 0], 0),
      fence('south_1', panel.id, [4, 95.5], 0),
      fence('south_2', panel.id, [12, 95.5], 0),
      fence('south_3', panel.id, [20, 95.5], 0),
      fence('south_4', panel.id, [28, 95.5], 0),
      fence('south_5', panel.id, [36, 95.5], 0),
      fence('south_7', panel.id, [52, 95.5], 0),
      fence('south_8', panel.id, [60, 95.5], 0),
      fence('south_9', panel.id, [68, 95.5], 0),
      fence('south_10', panel.id, [76, 95.5], 0),
      fence('south_11', panel.id, [84, 95.5], 0),
      fence('west_1', panel.id, [0, 4], 90),
      fence('west_2', panel.id, [0, 12], 90),
      fence('west_3', panel.id, [0, 20], 90),
      fence('west_4', panel.id, [0, 28], 90),
      fence('west_5', panel.id, [0, 36], 90),
      fence('west_6', panel.id, [0, 44], 90),
      fence('west_7', panel.id, [0, 52], 90),
      fence('west_8', panel.id, [0, 60], 90),
      fence('west_9', panel.id, [0, 68], 90),
      fence('west_10', panel.id, [0, 76], 90),
      fence('west_11', panel.id, [0, 84], 90),
      fence('east_1', panel.id, [95.5, 4], 90),
      fence('east_2', panel.id, [95.5, 12], 90),
      fence('east_3', panel.id, [95.5, 20], 90),
      fence('east_4', panel.id, [95.5, 28], 90),
      fence('east_5', panel.id, [95.5, 36], 90),
      fence('east_6', panel.id, [95.5, 44], 90),
      fence('east_7', panel.id, [95.5, 52], 90),
      fence('east_8', panel.id, [95.5, 60], 90),
      fence('east_9', panel.id, [95.5, 68], 90),
      fence('east_10', panel.id, [95.5, 76], 90),
      fence('east_11', panel.id, [95.5, 84], 90),
    ],
  },
}
