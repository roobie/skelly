// The driving spike's test track on open ground with gentle noise and no doodads: a parking apron by the start and
// three lanes that run east. The flat lane is the straight, the second carries the raised features (each stamped
// from `templates.jsonnet`), and the third climbs a long gentle hill. Tracks and spawn points keep their ground
// flat, so the natural noise shows only between them.
local lane(z, from, to) = { points: [[from, z], [to, z]], width: 8, surface: 'asphalt' };
local featureZ = 40;
local feature(template, x) = { template: template, position: [x, 20.5, featureZ - 6], rotation: 0 };
{
  layouts: [{
    id: 'driveSpike',
    demo: true,
    lootContext: { usage: [], tier: 'Tier1' },
    bounds: { x0: -100, z0: -130, x1: 220, z1: 110 },
    ground: 20.5,
    terrain: [{ kind: 'hill', centre: [60, -45], radii: [60, 30], rise: 6 }],
    buildings: [
      feature('drive_spike_step', 20),
      feature('drive_spike_bumps', 40),
      feature('drive_spike_wall', 66),
      feature('drive_spike_ledge', 80),
    ],
    tracks: [
      { points: [[-14, 14], [14, 14]], width: 10, surface: 'asphalt' },
      lane(0, -14, 130),
      lane(featureZ, -14, 130),
      lane(-45, -14, 130),
    ],
    // The meadow profile has no tree density, which also overrides the open ground's sparse trees.
    woodlands: [{ polygon: [[-100, -130], [220, -130], [220, 110], [-100, 110]], profile: 'meadow' }],
    vehicles: [
      { blueprint: 'hatchback', placementKey: 'driveSpike.hatchback', position: [-8, 21, 14], facing: 'e' },
      { blueprint: 'pickup', placementKey: 'driveSpike.pickup', position: [6, 21, 14], facing: 'e' },
    ],
    actors: [],
    player: { position: [0, 21, 7], bearing: 180 },
  }],
}
