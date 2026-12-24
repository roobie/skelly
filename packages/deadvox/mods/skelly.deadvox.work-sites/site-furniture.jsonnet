// The work sites' own fittings, stock and wrecks: what tells a building site, a depot or a laboratory apart from a
// store with the same shell. Shapes are in blocks, the front at z 0. Plant and steelwork resist as a vehicle does;
// see `tools/jsonnet/lib/furniture-breach.libsonnet`, `kindOf`.
local shape = import 'tools/jsonnet/lib/furniture-shape.libsonnet';
local breach = import 'tools/jsonnet/lib/furniture-breach.libsonnet';
local socket = import 'tools/jsonnet/lib/power-socket.libsonnet';
local vehicles = import 'packages/mods/skelly.ground-vehicles/vehicles.libsonnet';
local stripped = import 'packages/mods/skelly.ground-vehicles/stripped.libsonnet';
local steel = '#6f777b';
local timber = '#8a6a48';
local palletColour = '#9c7b4f';
// A pallet's deck and its three bearers, `width` by `depth` blocks.
local pallet(width, depth) = [
  { position: [0, 0, 0], size: [0.2, 0.22, depth], color: '#6f5434' },
  { position: [(width - 0.2) / 2, 0, 0], size: [0.2, 0.22, depth], color: '#6f5434' },
  { position: [width - 0.2, 0, 0], size: [0.2, 0.22, depth], color: '#6f5434' },
  { position: [0, 0.22, 0], size: [width, 0.08, depth], color: palletColour },
];
// A searched pile holds what a crate holds, loose; the site's stock tables say what that is.
local stock = { pockets: [{ grid: [10, 10], handlingSimSeconds: 1.2 }] };
// A wreck keeps its wheels and loses what a stripper takes first. Every blueprint has lamps; `removed` names the rest,
// since not every one has a bonnet.
local lamps = ['headlamp_near', 'headlamp_far', 'tail_lamp_near', 'tail_lamp_far'];
local hulk(id, name, size, color, blueprint, removed) = {
  id: id,
  name: name,
  size: size,
  color: color,
  vehicle: vehicles { blueprint: blueprint, removed: stripped(blueprint, lamps + removed) },
};
local doors(rows) = std.flattenArrays([[row + '_near', row + '_far'] for row in rows]);
breach.breaking(shape.colliding({
  furniture: [
    {
      id: 'site_scaffold_bay',
      name: 'Scaffold',
      size: [4, 8, 2],
      color: '#8d9296',
      material: 'steel',
      breach: breach.sturdy,
      // Four standards, ledgers at the lift and the top, and a boarded lift.
      shape: [
        { position: [x, 0, z], size: [0.12, 8, 0.12] }
        for x in [0.05, 3.83]
        for z in [0.05, 1.83]
      ] + [
        { position: [0.05, y, z], size: [3.9, 0.1, 0.1] }
        for y in [1.9, 3.75, 7.8]
        for z in [0.06, 1.84]
      ] + [
        { position: [0.17, 3.85, 0.17], size: [3.66, 0.08, 1.66], color: '#a88a5c' },
        { position: [0, 0, 0], size: [0.3, 0.04, 0.3], color: '#6a4e33' },
        { position: [3.7, 0, 1.7], size: [0.3, 0.04, 0.3], color: '#6a4e33' },
      ],
    },
    {
      id: 'site_concrete_mixer',
      name: 'Concrete mixer',
      size: [3, 3, 3],
      color: '#c4762b',
      material: 'steel',
      breach: breach.sturdy,
      shape: [
        { position: [0.3, 0, 0.6], size: [2.4, 0.25, 1.8], color: steel },
        { position: [0, 0, 1.2], size: [0.3, 0.7, 0.7], color: '#2b2b2b' },
        { position: [2.7, 0, 1.2], size: [0.3, 0.7, 0.7], color: '#2b2b2b' },
        { position: [1.3, 0.25, 1.3], size: [0.4, 1, 0.4], color: steel },
        // The drum, widest at its belly, its mouth tipped to the front.
        { position: [0.6, 1.1, 0.8], size: [1.8, 0.4, 1.8] },
        { position: [0.4, 1.5, 0.6], size: [2.2, 0.8, 2.2] },
        { position: [0.6, 2.3, 0.7], size: [1.8, 0.4, 1.6] },
        { position: [0.95, 2.4, 0], size: [1.1, 0.5, 0.7] },
      ],
    },
    {
      id: 'site_cement_pallet',
      name: 'Cement sacks',
      size: [3, 2, 2],
      color: '#c9c3b4',
      shape: pallet(3, 2) + [
        { position: [0.1 + 1.45 * x, 0.3 + 0.3 * y, 0.1 + 0.9 * ((x + y) % 2)], size: [1.35, 0.28, 0.85] }
        for y in std.range(0, 4)
        for x in [0, 1]
      ],
    },
    {
      id: 'site_hard_hat_rack',
      name: 'Hard hat rack',
      size: [2, 4, 1],
      color: '#e1b12c',
      // A standing board of pegs, hats on the top row and hi-vis vests below.
      shape: [
        { position: [0.1, 0, 0.1], size: [0.15, 3.8, 0.15], color: timber },
        { position: [1.75, 0, 0.1], size: [0.15, 3.8, 0.15], color: timber },
        { position: [0, 0, 0], size: [2, 0.1, 1], color: timber },
        { position: [0.1, 1.2, 0.25], size: [1.8, 2.6, 0.1], color: timber },
      ] + [
        { position: [0.15 + 0.6 * x, 3.1, 0.35], size: [0.5, 0.3, 0.45] }
        for x in [0, 1, 2]
      ] + [
        { position: [0.2 + 0.85 * x, 1.6, 0.35], size: [0.75, 1.2, 0.3], color: '#e5e04a' }
        for x in [0, 1]
      ],
    },
    {
      id: 'site_barrier_pole',
      name: 'Barrier',
      size: [2, 8, 1],
      color: '#c23a2e',
      material: 'steel',
      // Raised, so the way it guards stays open.
      shape: [
        { position: [0.3, 0, 0.2], size: [0.6, 2, 0.6], color: '#d8d6cf' },
        { position: [0.9, 1.4, 0.3], size: [0.5, 0.4, 0.4], color: '#3c3c3c' },
        { position: [1.4, 1.5, 0.4], size: [0.2, 6.5, 0.2] },
        { position: [1.4, 3, 0.4], size: [0.2, 0.8, 0.2], color: '#ece9e0' },
        { position: [1.4, 5, 0.4], size: [0.2, 0.8, 0.2], color: '#ece9e0' },
      ],
    },
    {
      id: 'site_tyre_stack',
      name: 'Tyre stack',
      size: [2, 2, 2],
      color: '#232323',
      material: 'plastic',
      shape: std.flattenArrays([
        [
          { position: [0.1, 0.45 * y, 0.1], size: [1.8, 0.42, 0.45] },
          { position: [0.1, 0.45 * y, 1.45], size: [1.8, 0.42, 0.45] },
          { position: [0.1, 0.45 * y, 0.55], size: [0.45, 0.42, 0.9] },
          { position: [1.45, 0.45 * y, 0.55], size: [0.45, 0.42, 0.9] },
        ]
        for y in std.range(0, 3)
      ]),
    },
    {
      id: 'site_saw_bench',
      name: 'Saw bench',
      size: [4, 2, 2],
      color: timber,
      // The blade's motor is the station, so it serves only the recipes that name it (`machines.jsonnet`).
      workstation: { id: 'saw_bench', qualities: {}, workFactorBonus: 0 },
      // The inlet is on the motor casing's face.
      power: { device: 'saw_bench', fuelLitres: 0, enabled: true, sockets: [socket.mount([2, 0.9, 0.4], '-z')] },
      shape: [
        { position: [x, 0, z], size: [0.2, 1.6, 0.2] }
        for x in [0.1, 3.7]
        for z in [0.1, 1.7]
      ] + [
        { position: [0, 1.6, 0], size: [4, 0.2, 2] },
        { position: [1.3, 0.4, 0.4], size: [1.4, 1.2, 1.2], color: steel },
        { position: [1.4, 1.8, 0.97], size: [1.2, 0.15, 0.06], color: '#b9bec2' },
      ],
    },
    {
      id: 'site_sawlog_stack',
      name: 'Log pile',
      size: [8, 3, 4],
      color: '#7a5a3a',
      shape: [
        { position: [0.5, 0, 0.1], size: [0.3, 0.3, 3.8], color: '#5a4430' },
        { position: [7.2, 0, 0.1], size: [0.3, 0.3, 3.8], color: '#5a4430' },
      ] + [
        { position: [0, 0.3 + 0.9 * row, 0.1 + 0.45 * row + 1.25 * log], size: [8, 0.9, 1.15] }
        for row in [0, 1, 2]
        for log in std.range(0, 2 - row)
      ] + [
        { position: [7.95, 0.4 + 0.9 * row, 0.2 + 0.45 * row + 1.25 * log], size: [0.05, 0.7, 0.95], color: '#c9a777' }
        for row in [0, 1, 2]
        for log in std.range(0, 2 - row)
      ],
    },
    {
      id: 'site_gantry',
      name: 'Gantry',
      size: [8, 6, 2],
      color: '#d2a11d',
      material: 'steel',
      breach: breach.sturdy,
      // A leg at each end on a wide foot, and the beam with its hoist across the top.
      shape: [
        { position: [x, 0, 0], size: [0.5, 0.2, 2] }
        for x in [0, 7.5]
      ] + [
        { position: [x, 0.2, 0.75], size: [0.4, 5.2, 0.5] }
        for x in [0.05, 7.55]
      ] + [
        { position: [0, 5.4, 0.7], size: [8, 0.6, 0.6] },
        { position: [3.7, 4.9, 0.75], size: [0.6, 0.5, 0.5], color: '#3c3c3c' },
        { position: [3.97, 3.4, 0.97], size: [0.06, 1.5, 0.06], color: '#3c3c3c' },
        { position: [3.85, 3.2, 0.85], size: [0.3, 0.2, 0.3], color: '#3c3c3c' },
      ],
    },
    {
      id: 'site_furnace',
      name: 'Furnace',
      size: [3, 5, 3],
      color: '#7d4a36',
      material: 'steel',
      breach: breach.sturdy,
      // As the saw bench's, its heating is a station for the recipes that name it only.
      workstation: { id: 'furnace', qualities: {}, workFactorBonus: 0 },
      // Beside the door; the body stands back from the front to take the socket.
      power: { device: 'furnace', fuelLitres: 0, enabled: true, sockets: [socket.mount([0.4, 0.9, 0.1], '-z')] },
      shape: [
        { position: [0, 0, 0.1], size: [3, 2.6, 2.9] },
        { position: [0.8, 0.6, 0.05], size: [1.4, 1, 0.05], color: '#2a2524' },
        { position: [0.9, 0.7, 0.04], size: [1.2, 0.2, 0.06], color: '#c5541d' },
        { position: [0.1, 2.6, 0.1], size: [2.8, 0.3, 2.8], color: steel },
        { position: [1.1, 2.9, 1.6], size: [0.8, 2.1, 0.8], color: '#3c3c3c' },
      ],
    },
    {
      id: 'site_fuel_tank',
      name: 'Fuel tank',
      size: [9, 5, 5],
      color: '#c9cdc4',
      material: 'steel',
      breach: breach.sturdy,
      // A horizontal tank on two cradles, its cross-section stepped round.
      shape: [
        { position: [x, 0, 0.5], size: [0.6, 1.1, 4], color: '#7a7f80' }
        for x in [1.5, 6.9]
      ] + [
        { position: [0.2, 0.8, 1.2], size: [8.6, 0.4, 2.6] },
        { position: [0.2, 1.2, 0.5], size: [8.6, 2.6, 4] },
        { position: [0.2, 3.8, 1.2], size: [8.6, 0.4, 2.6] },
        { position: [0, 1.6, 1.6], size: [0.2, 1.8, 1.8], color: '#b4b8b0' },
        { position: [8.8, 1.6, 1.6], size: [0.2, 1.8, 1.8], color: '#b4b8b0' },
        { position: [4.1, 4.2, 2.1], size: [0.8, 0.5, 0.8], color: '#7a7f80' },
      ],
    },
    {
      id: 'site_fuel_bowser',
      name: 'Fuel bowser',
      size: [4, 5, 8],
      color: '#4e5d3f',
      material: 'steel',
      breach: breach.sturdy,
      // A towed tank on two axles, its drawbar to the front.
      shape: [
        { position: [0.4, 0.9, 1.4], size: [3.2, 0.3, 6.4], color: '#2f2f2f' },
        { position: [1.85, 0.9, 0], size: [0.3, 0.2, 1.4], color: '#2f2f2f' },
      ] + [
        { position: [x, 0, z], size: [0.45, 1.3, 1.3], color: '#1f1f1f' }
        for x in [0, 3.55]
        for z in [2, 5.6]
      ] + [
        { position: [0.5, 1.2, 1.5], size: [3, 0.4, 6.3] },
        { position: [0.3, 1.6, 1.5], size: [3.4, 2.4, 6.3] },
        { position: [0.5, 4, 1.5], size: [3, 0.4, 6.3] },
        { position: [1.6, 4.4, 4.2], size: [0.8, 0.4, 0.8], color: '#3a4532' },
      ],
    },
    {
      id: 'site_plan_table',
      name: 'Plan chest',
      size: [4, 2, 3],
      color: '#7a5c3e',
      // Shallow drawers of drawings under a sloped drawing board.
      shape: [
        { position: [0.05, 0, 0.05], size: [3.9, 1.5, 2.9] },
      ] + [
        { position: [0.2, 0.15 + 0.45 * row, 0], size: [3.6, 0.35, 0.05], color: '#6a4e33' }
        for row in [0, 1, 2]
      ] + [
        { position: [0, 1.5, 0], size: [4, 0.15, 3], color: timber },
        { position: [0.2, 1.65, 0.4], size: [3.6, 0.15, 2.4], color: '#e8e4d6' },
      ],
      container: { pockets: [{ grid: [10, 6], handlingSimSeconds: 1.0 }] },
    },
    {
      id: 'site_skip',
      name: 'Skip',
      size: [4, 3, 7],
      color: '#d0a21b',
      material: 'steel',
      breach: breach.sturdy,
      // Sloped ends stepped out from the floor to the rim: each course's sides run between its end panels, and a ledge
      // joins each end panel to the one stepped out above it.
      local course(k) = {
        y: 0.15 + 0.8 * k,
        tall: if k == 2 then 0.7 else 0.8,
        front: 1.2 - 0.6 * k,
        back: 5.8 + 0.6 * k,
      },
      shape: [
        { position: [0, 0, 1.2], size: [4, 0.15, 4.6] },
        { position: [0.6, 0.15, 1.35], size: [2.8, 0.9, 4.3], color: '#6a5b48' },
      ] + std.flattenArrays([
        local c = course(k);
        [
          { position: [0, c.y, c.front], size: [0.15, c.tall, c.back - c.front] },
          { position: [3.85, c.y, c.front], size: [0.15, c.tall, c.back - c.front] },
          { position: [0.15, c.y, c.front], size: [3.7, c.tall, 0.15] },
          { position: [0.15, c.y, c.back - 0.15], size: [3.7, c.tall, 0.15] },
        ] + (if k == 2 then [] else (
          local up = course(k + 1);
          [
            { position: [0.15, up.y - 0.1, up.front], size: [3.7, 0.1, c.front - up.front + 0.15] },
            { position: [0.15, up.y - 0.1, c.back - 0.15], size: [3.7, 0.1, up.back - c.back + 0.15] },
          ]
        ))
        for k in [0, 1, 2]
      ]),
      container: { pockets: [{ grid: [10, 18], handlingSimSeconds: 1.2 }] },
      searchNoise: { sound: 'player_strain' },
    },
    {
      id: 'site_pallet_stack',
      name: 'Pallet of goods',
      size: [3, 3, 2],
      color: '#b49a6e',
      serves: ['storage'],
      shape: pallet(3, 2) + [
        { position: [0.05 + 1.47 * x, 0.3 + 0.85 * y, 0.05 + 0.95 * z], size: [1.43, 0.83, 0.93] }
        for x in [0, 1]
        for y in [0, 1, 2]
        for z in [0, 1]
      ] + [
        { position: [0.02, 0.3, 0.02], size: [2.96, 2.6, 0.03], color: '#d9dde0' },
      ],
      container: stock,
    },
    {
      id: 'site_drum_stack',
      name: 'Oil drums',
      size: [3, 3, 3],
      color: '#2f4c6b',
      material: 'steel',
      serves: ['storage'],
      // Four drums on a pallet, each squared off with a hoop at its middle.
      shape: pallet(3, 3) + std.flattenArrays([
        [
          { position: [0.15 + 1.4 * x, 0.3, 0.15 + 1.4 * z], size: [1.3, 2.5, 1.3] },
          { position: [0.1 + 1.4 * x, 1.45, 0.1 + 1.4 * z], size: [1.4, 0.12, 1.4], color: '#22384f' },
          { position: [0.55 + 1.4 * x, 2.8, 0.55 + 1.4 * z], size: [0.2, 0.06, 0.2], color: '#9aa0a4' },
        ]
        for x in [0, 1]
        for z in [0, 1]
      ]),
      container: stock,
    },
    {
      id: 'site_sack_stack',
      name: 'Sacks',
      size: [3, 3, 2],
      color: '#b8a57c',
      serves: ['storage'],
      shape: pallet(3, 2) + [
        { position: [0.1 + 1.45 * x, 0.3 + 0.4 * y, 0.1 + 0.9 * ((x + y) % 2)], size: [1.35, 0.38, 0.85] }
        for y in std.range(0, 5)
        for x in [0, 1]
      ],
      container: stock,
    },
    {
      id: 'site_lab_bench',
      name: 'Laboratory bench',
      size: [4, 3, 2],
      color: '#d6d8d2',
      // Cupboards under a dark worktop, and a reagent shelf along the back.
      shape: [
        { position: [0.05, 0, 0.1], size: [3.9, 1.65, 1.85] },
      ] + [
        { position: [0.15 + 0.95 * door, 0.15, 0.05], size: [0.85, 1.4, 0.05], color: '#c3c6bf' }
        for door in std.range(0, 3)
      ] + [
        { position: [0, 1.65, 0], size: [4, 0.15, 2], color: '#2e3134' },
        { position: [0.1, 1.8, 1.7], size: [0.1, 1.1, 0.25], color: '#a7aaa4' },
        { position: [3.8, 1.8, 1.7], size: [0.1, 1.1, 0.25], color: '#a7aaa4' },
        { position: [0.1, 2.5, 1.6], size: [3.8, 0.08, 0.35], color: '#a7aaa4' },
        { position: [0.5, 2.58, 1.65], size: [0.25, 0.3, 0.25], color: '#7ba0b4' },
        { position: [1.6, 2.58, 1.65], size: [0.3, 0.35, 0.25], color: '#b3864a' },
        { position: [2.9, 2.58, 1.65], size: [0.25, 0.25, 0.25], color: '#e2e6e8' },
      ],
      container: { pockets: [{ grid: [10, 8], handlingSimSeconds: 1.2 }] },
    },
    {
      id: 'site_fume_cupboard',
      name: 'Fume cupboard',
      size: [3, 5, 2],
      color: '#dcdcd4',
      // A cupboard base, the glazed chamber over it, and the duct out of its top.
      shape: [
        { position: [0.05, 0, 0.1], size: [2.9, 1.65, 1.85] },
        { position: [0, 1.65, 0], size: [3, 0.15, 2], color: '#2e3134' },
        { position: [0, 1.8, 0.1], size: [0.15, 2.4, 1.9] },
        { position: [2.85, 1.8, 0.1], size: [0.15, 2.4, 1.9] },
        { position: [0.15, 1.8, 1.85], size: [2.7, 2.4, 0.15] },
        { position: [0.15, 2.6, 0.1], size: [2.7, 1.6, 0.05], color: '#a9c4cc' },
        { position: [0, 4.2, 0], size: [3, 0.3, 2] },
        { position: [1.1, 4.5, 0.6], size: [0.8, 0.5, 0.8], color: '#9a9d98' },
      ],
      container: { pockets: [{ grid: [8, 6], handlingSimSeconds: 1.2 }] },
    },
    // No pickup or van wreck: those blueprints are a bed and a cargo box with no cab, chassis or wheels (#2310).
    hulk('site_hulk_tactical', 'Light tactical vehicle', [5, 4, 10], '#4e5d3f', 'light_tactical_vehicle',
         ['bonnet'] + doors(['front_door', 'rear_door']) + ['side_lamp_near', 'side_lamp_far']),
    hulk('site_hulk_cargo_truck', 'Cargo truck', [6, 6, 15], '#4e5d3f', 'military_cargo_truck',
         ['bonnet'] + doors(['door', 'wing']) + ['side_lamp_near', 'side_lamp_far']),
    hulk('site_hulk_saloon', 'Saloon', [4, 3, 10], '#7a8590', 'saloon',
         ['bonnet'] + doors(['front_door', 'rear_door', 'front_wing'])),
    hulk('site_hulk_hatchback', 'Hatchback', [4, 3, 9], '#8c3b32', 'hatchback',
         ['bonnet'] + doors(['front_door', 'rear_door', 'front_wing'])),
    // A 4×4 with its wheels on, unlike the workshop's on the lift, stands in for the breaker's pickup (#2310).
    // Its tow hitch is gone too, which keeps it within its piece.
    hulk('site_hulk_4x4', '4×4', [4, 4, 9], '#5d6b4a', 'classic_4x4',
         ['bonnet', 'door_mirror_near', 'door_mirror_far', 'tow_hitch'] + doors(['front_door', 'front_wing'])),
    // A crane truck stands in for the contractor's pickup (#2310); its cab has no bonnet to take.
    hulk('site_hulk_crane_truck', 'Crane truck', [4, 4, 12], '#c8a03a', 'hoist', doors(['door'])),
  ],
}))
