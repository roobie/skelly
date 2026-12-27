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
local roads = import 'holdout-roads.libsonnet';
local context = { usage: ['Military'], tier: 'Tier1' };
// The pack's `guard-tower.content.ts`.
local guardTower = 'military_guard_tower';
// The motor pool's hardstand: trucks and light vehicles left parked in two rows with a lane between, the cover on the
// way in from the motor-pool gate. Each vehicle's room is drawn through every course it stands in. Its entrance is in
// the lane between the rows, where a body stands among them.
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
  '.HHHHHH..........HHHHHH.......',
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
  '.HHHHHH..........HHHHHH.......',
  '..............................',
];
local vehiclePark = {
  id: 'military_vehicle_park', size: [30, 7, 44], lootContext: context,
  palette: {
    '.': 'air', a: 'asphalt',
    H: { vehicle: { blueprint: 'military_cargo_truck', facing: 'e', state: 'army' } },
    h: { vehicle: { blueprint: 'light_tactical_vehicle', facing: 'e', state: 'army' } },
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
  ], parked, parked, parked, parked, parked, trucks],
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
    // The camp's tarmac, in the paved road's own surface, so it reads as that road carried in: the way in from the main
    // gate, the parade square and its ways to the barracks and the command post, the roads to the vehicle park, the
    // shed and the fuel point, and the aprons before the depot and the armoury.
    paving: {
      surface: roads.profiles.paved.surface,
      rects: [
        { x0: r[0], z0: r[1], x1: r[2], z1: r[3] }
        for r in [
          [45, 66, 51, 94],
          [33, 48, 63, 66],
          [45, 44.5, 51, 48],
          [24, 54, 33, 58],
          [63, 53, 72, 57],
          [33, 33, 39, 48],
          [20.5, 28, 39, 33],
          [20.5, 6, 24, 28],
          [29, 2, 35, 6],
          [39, 14.5, 42, 28],
          [42, 19.5, 58, 25],
          [17, 33, 23, 41],
          [11, 37, 17, 41],
        ]
      ],
    },
    children: [
      // The living half by the main gate: the guardhouse beside the road in, a guard tower in the corner over the
      // gate, and the two barrack blocks facing each other across the parade square.
      child('guardhouse', 'military_checkpoint_build', [36, 82], 90, 'work_site_block'),
      child('gate_tower', guardTower, [85, 85], 180),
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
      // The back's guard tower, between the depot and the arms fence.
      child('arms_tower', guardTower, [61, 5], 0),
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
