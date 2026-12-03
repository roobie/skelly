// Open meadow with the ramp features in two rows north of the player, far enough apart that each one's slopes end on
// open ground before the next begins. Positions are metres, two blocks to the metre.
local ground = 20.5;
local feature(template, x, z, y=ground) = { template: template, position: [x, y, z], rotation: 0 };
local bounds = { x0: -50, z0: -70, x1: 50, z1: 30 };
{
  layouts: [{
    id: 'rampsLook',
    demo: true,
    lootContext: { usage: [], tier: 'Tier1' },
    bounds: bounds,
    ground: ground,
    terrain: [],
    buildings: [
      feature('ramps_look_terrace', -24, -14),
      feature('ramps_look_dune', -4, -14),
      feature('ramps_look_plinth', 10, -14),
      feature('ramps_look_verge', -26, -34),
      feature('ramps_look_bank', -8, -34),
      // Its layer 0 is the floor two blocks under the surface.
      feature('ramps_look_hollows', 8, -34, ground - 1),
    ],
    tracks: [],
    // The meadow profile has no tree density, which also overrides the open ground's sparse trees.
    woodlands: [{
      polygon: [[bounds.x0, bounds.z0], [bounds.x1, bounds.z0], [bounds.x1, bounds.z1], [bounds.x0, bounds.z1]],
      profile: 'meadow',
    }],
    actors: [],
    // Bearing 0 faces north, toward the features.
    player: { position: [0, 21, 2], bearing: 0 },
  }],
}
