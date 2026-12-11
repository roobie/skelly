// The military complex: the army's camp behind a chain-link perimeter, the land's first large site, one compound that
// takes a whole fill cell. Why a compound and why the armoury stands in it: `packages/deadvox/docs/holdout.md`,
// "Large sites".
//
// The plan follows how garrison compounds are laid out, without copying any one:
// - an admin and living half on the gate side, with barracks round an open square and the command post at its head;
// - a utilitarian half at the back: the motor pool's shed, its vehicle park and fuel point, and the depot;
// - one main gate with a guardhouse beside the road in, and a separate vehicle gate into the motor pool;
// - the arms behind a fence of their own, in the corner farthest from the barracks;
// - a clear strip inside the perimeter.
// The plan is drawn unturned with the main gate to the south: metres from its minimum corner, each child's footprint
// corner and its own turn. A child is its own building, so it is its own lot when the ground has relief.
local perimeter = import 'holdout-perimeter.libsonnet';
local context = { usage: ['Military'], tier: 'Tier1' };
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
{
  templates: [vehiclePark],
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
      // The command post at the head of the square, facing down it to the main gate, over its bunker.
      child('command_post', 'military_command_post', [42, 34], 180),
      // The working half at the back: the vehicle shed opening onto the vehicle park inside the motor-pool gate, the
      // fuel point at the shed's end, and the depot facing the square.
      child('vehicle_shed', 'military_vehicle_shed', [5, 5], 90),
      child('vehicle_park', vehiclePark.id, [24, 6], 0),
      child('fuel_point', 'industry_fuel_store_build', [5, 35], 90, 'work_site_block'),
      child('supply_depot', 'military_supply_depot_build', [42, 6], 180, 'work_site_block'),
      // The prize: the armoury in the far corner from the barracks, behind a fence of its own whose one gate faces the
      // square.
      child('armoury', 'military_armoury', [70, 9.5], 180),
    ] + perimeter.ring('arms_', perimeter.chainLink, [67, 5], [24, 24], [
      perimeter.gateAt('arms_gate', 's', 1, part='perimeter'),
    ]) + perimeter.ring('', perimeter.chainLink, [0, 0], self.size, [
      // The two ways in: the main gate in the middle of the south side, listed first so the start stands there, and
      // the motor-pool gate in the north side.
      perimeter.gateAt('main_gate', 's', 6),
      perimeter.gateAt('motor_pool_gate', 'n', 4),
    ]),
  },
}
