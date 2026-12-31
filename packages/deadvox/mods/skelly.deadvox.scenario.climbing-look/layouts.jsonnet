// The climbing look's site: flat ground with the vehicles in a row ahead of the survivor and the brick shapes in a row
// behind.
local ground = 20.5;
local shape(template, x) = { template: template, position: [x, ground, 6], rotation: 0 };
// Facing north puts a vehicle's nose along world +x.
local vehicle(blueprint, x, liquids) = {
  blueprint: blueprint,
  placementKey: 'climbingLook.' + blueprint,
  position: [x, ground + 0.5, -8],
  facing: 'n',
  liquids: liquids,
};
local fuel(liquid, litres, tank='fuel_tank') = { [tank]: { liquid: liquid, volumeMicrolitres: litres * 1000000 } };
{
  layouts: [{
    id: 'climbingLook',
    demo: true,
    lootContext: { usage: [], tier: 'Tier1' },
    bounds: { x0: -48, z0: -40, x1: 64, z1: 40 },
    ground: ground,
    terrain: [],
    buildings: [
      shape('climbing_step', -36),
      shape('climbing_counter', -26),
      shape('climbing_high_wall', -16),
      shape('climbing_too_high', -6),
      shape('climbing_low_ceiling', 6),
      shape('climbing_blocked', 16),
      shape('climbing_drop', 26),
      shape('climbing_high_drop', 42),
    ],
    tracks: [],
    woodlands: [],
    cover: import 'tools/content/lib/treeless-cover.json',
    vehicles: [
      vehicle('cv9040', 0, fuel('diesel', 100, 'fuel_tank_near')),
      vehicle('light_tactical_vehicle', 18, fuel('diesel', 50)),
      vehicle('hatchback', -16, fuel('gasoline', 20)),
    ],
    actors: [],
    // Beside the tracked build's side, facing it.
    player: { position: [0, ground + 0.5, -3], bearing: 0 },
  }],
}
