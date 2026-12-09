// The research campus: an institute's grounds behind a chain-link perimeter, with the closed laboratory walled off at
// the back, one compound that takes a whole fill cell. Why a compound and why the laboratory stands in it:
// `packages/deadvox/docs/holdout.md`, "Large sites".
//
// The plan follows how research stations and containment laboratories are laid out, without copying any one:
// - zones of rising hazard from the gate inwards: the lodge and the staff houses by the gate, the open laboratories
//   round a green in the middle, and the closed laboratory at the back;
// - one gate for people, with a security lodge beside the road in, and a service gate of its own into a utility yard
//   with the generator, the workshop and the stores;
// - the closed laboratory behind a wall of its own, entered on the campus's axis, with a service door from the
//   utility side apart from the way staff came in;
// - the specimen pens set apart from the laboratories in the far corner;
// - a clear strip inside the perimeter.
// The plan is drawn unturned with the main gate to the south: metres from its minimum corner, each child's footprint
// corner and its own turn. A child is its own building, so it is its own lot when the ground has relief.
local perimeter = import 'holdout-perimeter.libsonnet';
local context = { usage: ['Medical'], tier: 'Tier2' };
// The specimen pens: a concrete pad with two rows of chain-link pens either side of a lane open at both ends, the
// pens' gates long gone, and a holding pen at the far end of the back row big enough for what grew in it. A marker
// in two small pens may raise a crawler, which slips out through its pen's gateway. The holding pen's marker may raise
// an amalgam, caged on purpose: too big for the gateway, it stays a horror seen through the mesh from the lane, the
// strangeness the campus trades for the complex's garrison, and a fight only for a player who shoots it. Its entrance
// is in the lane.
local pensFloor = [
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
  'kkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkkk',
];
local pensMarked = [
  '............................................',
  '............................................',
  '..ccccccccccccccccccccccccccccccccccccccccc.',
  '..c.......c.......c.......c...............c.',
  '..c.......c.......c.......c...............c.',
  '..c.......c.......c.......c...............c.',
  '..c.......c.......c.......c...............c.',
  '..c.......c.......c.......c...............c.',
  '..c.......c.......c.......c...............c.',
  '..c...r...c.......c.......c.......A.......c.',
  '..c.......c.......c.......c...............c.',
  '..c.......c.......c.......c...............c.',
  '..c.......c.......c.......c...............c.',
  '..c.......c.......c.......c...............c.',
  '..c.......c.......c.......c...............c.',
  '..c.......c.......c.......c...............c.',
  '..ccc...ccccc...ccccc...ccccccccc...ccccccc.',
  '............................................',
  '............................................',
  '............................................',
  '............................................',
  '............................................',
  '............................................',
  '..ccc...ccccc...ccccc...ccccc...ccccc...ccc.',
  '..c.......c.......c.......c.......c.......c.',
  '..c.......c.......c.......c.......c.......c.',
  '..c.......c.......c.......c.......c.......c.',
  '..c.......c.......c...r...c.......c.......c.',
  '..c.......c.......c.......c.......c.......c.',
  '..c.......c.......c.......c.......c.......c.',
  '..c.......c.......c.......c.......c.......c.',
  '..ccccccccccccccccccccccccccccccccccccccccc.',
];
local pensFence = [
  '............................................',
  '............................................',
  '..ccccccccccccccccccccccccccccccccccccccccc.',
  '..c.......c.......c.......c...............c.',
  '..c.......c.......c.......c...............c.',
  '..c.......c.......c.......c...............c.',
  '..c.......c.......c.......c...............c.',
  '..c.......c.......c.......c...............c.',
  '..c.......c.......c.......c...............c.',
  '..c.......c.......c.......c...............c.',
  '..c.......c.......c.......c...............c.',
  '..c.......c.......c.......c...............c.',
  '..c.......c.......c.......c...............c.',
  '..c.......c.......c.......c...............c.',
  '..c.......c.......c.......c...............c.',
  '..c.......c.......c.......c...............c.',
  '..ccc...ccccc...ccccc...ccccccccc...ccccccc.',
  '............................................',
  '............................................',
  '............................................',
  '............................................',
  '............................................',
  '............................................',
  '..ccc...ccccc...ccccc...ccccc...ccccc...ccc.',
  '..c.......c.......c.......c.......c.......c.',
  '..c.......c.......c.......c.......c.......c.',
  '..c.......c.......c.......c.......c.......c.',
  '..c.......c.......c.......c.......c.......c.',
  '..c.......c.......c.......c.......c.......c.',
  '..c.......c.......c.......c.......c.......c.',
  '..c.......c.......c.......c.......c.......c.',
  '..ccccccccccccccccccccccccccccccccccccccccc.',
];
local pens = {
  id: 'campus_specimen_pens', size: [44, 5, 32], lootContext: context,
  palette: {
    '.': 'air', k: 'concrete', c: 'chain_link',
    A: { spawn: 'amalgam', chance: 0.5 }, r: { spawn: 'crawler', chance: 0.5 },
  },
  layers: [pensFloor, pensMarked, pensFence, pensFence, pensFence],
  access: { ground: 'ground', entrance: [22, 1, 19], storeys: [{ id: 'ground', floor: 1 }], stairs: [] },
};
// The houses the staff lived in by the gate, drawn per seed from the land's plain flat-roofed houses.
local staffHouses = {
  id: 'campus_staff_houses',
  choices: [
    { ref: { kind: 'assembly', id: id }, weight: 1 }
    for id in ['rural_flat_roof_house', 'rural_flat_roof_house_wc', 'rural_flat_roof_house_cellar',
               'rural_flat_roof_house_wc_cellar']
  ],
};
local child(id, template, at, rotation, style=null) =
  { id: id, template: template, at: at, rotation: rotation } + (if style == null then {} else { style: style });
local house(id, at) = { id: id, pool: staffHouses.id, at: at, rotation: 90 };
{
  templates: [pens],
  pools: [staffHouses],
  // Who stands in the grounds: few, and stranger than a garrison; the staff who never left and what the laboratories
  // let out.
  occupants: { count: [4, 8], actors: [
    { actor: 'medic_shambler', weight: 4 },
    { actor: 'crawler', weight: 2 },
    { actor: 'shambler', weight: 1 },
    { actor: 'acid_zombie', weight: 1 },
  ] },
  // `distance` places the campus's cell on the land; `cellMetres` is the fill's grid, whose one cell the campus takes.
  ask(distance, cellMetres):: {
    kind: 'compound',
    id: 'research_campus',
    cellMetres: cellMetres,
    size: [88, 96],
    distance: distance,
    occupants: $.occupants,
    children: [
      // By the gate: the security lodge beside the road in, and the staff houses along the west side.
      child('lodge', 'military_checkpoint_build', [35, 82], 90, 'work_site_block'),
      house('staff_house_south', [6, 74]),
      house('staff_house_north', [6, 60]),
      // Round the green: the clinic by the gate side, and the two field laboratories facing each other across the
      // axis from the gate to the laboratory wall.
      child('clinic', 'medical_clinic_build', [66, 66], 270, 'work_site_render'),
      child('laboratory_west', 'laboratory_field_station_build', [30, 46], 90, 'work_site_render'),
      child('laboratory_east', 'laboratory_field_station_build', [60, 46], 270, 'work_site_render'),
      // The utility yard inside the service gate: the generator and its fuel, the workshop and the stores.
      child('generator', 'industry_fuel_store_build', [76, 6], 270, 'work_site_block'),
      child('workshop', 'industry_machine_shop_build', [76, 17], 270, 'work_site_block'),
      child('stores', 'industry_goods_shed_build', [70, 40], 0, 'work_site_block'),
      // The specimen pens in the far west corner, away from the laboratories and the houses.
      child('specimen_pens', pens.id, [5, 12], 0),
      // The prize: the closed laboratory at the back, its steel door on the axis from the main gate, behind a wall
      // whose gate faces the green and whose service door opens on the utility yard.
      child('closed_laboratory', 'laboratory_research_block_build', [38, 10], 180, 'work_site_render'),
    ] + perimeter.ring('laboratory_', perimeter.wall, [32, 5], [32, 32], [
      perimeter.gateAt('laboratory_gate', 's', 2, part='perimeter'),
      perimeter.doorwayAt('laboratory_service_door', 'e', 2),
    ]) + perimeter.ring('', perimeter.chainLink, [0, 0], self.size, [
      // The two ways in: the main gate on the axis, listed first so the start stands there, and the service gate in
      // the east side.
      perimeter.gateAt('main_gate', 's', 6),
      perimeter.gateAt('service_gate', 'e', 4),
    ]),
  },
}
