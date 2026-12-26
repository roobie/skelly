// The gauntlet wreck look's fixture site: a flat street with seven vehicles side by side, so the look link's start stands
// on the asphalt facing them and has room to walk round each. Every wreck but the one parked by hand is what the game
// draws from its state, its placement key and the start's seed, and the keys are chosen so the draws run from near whole
// to bare shell. Changing a key, the seed or a state row changes what stands here.
// The street's surface is half a metre over the site's ground, where the player starts. A car parked lower is cut into
// it, with a step ahead and behind that it can't drive up.
local row(at) = [at, 21.5, -4];
local parked(blueprint, at, rest) = { blueprint: blueprint, facing: 'w', position: row(at) } + rest;
local wreck(blueprint, at, state, draw) =
  parked(blueprint, at, { placementKey: 'wreckLook.' + blueprint + draw, state: state });
{
  layouts: [{
    id: 'gauntletStreetWrecks',
    demo: true,
    lootContext: { usage: [], tier: 'Tier1' },
    bounds: { x0: -34, z0: -14, x1: 34, z1: 16 },
    ground: 21,
    terrain: [],
    tracks: [{ points: [[-27, 0], [27, 0]], width: 14, surface: 'asphalt' }],
    buildings: [],
    vehicles: [
      parked('hatchback', -27, { placementKey: 'wreckLook.whole' }),
      // Lacks its four wheels and nothing else.
      parked('hatchback', -18, {
        placementKey: 'wreckLook.wheelless',
        removed: ['front_wheel_near', 'front_wheel_far', 'rear_wheel_near', 'rear_wheel_far'],
        liquids: { fuel_tank: { liquid: 'gasoline', volumeMicrolitres: 5000000 } },
      }),
      // Lacks its battery and nothing else a car needs, and its draw left some fuel in it.
      wreck('saloon', -9, 'roadside', '98'),
      wreck('light_tactical_vehicle', 0, 'army', '423'),
      wreck('hoist', 9, 'yard', '511'),
      wreck('military_cargo_truck', 18, 'army', '65'),
      wreck('police_car', 27, 'yard', '232'),
    ],
    player: { position: [-18, 21.5, 7], bearing: 0 },
    actors: [],
    woodlands: [],
  }],
}
