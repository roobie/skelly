// The driving spike's test track on open ground with gentle noise and no doodads. Tracks and spawn points keep their
// ground flat, so the natural noise shows only between them. The raised features are stamped from `templates.jsonnet`.
local lane(z, from, to) = { points: [[from, z], [to, z]], width: 8, surface: 'asphalt' };
local featureZ = 40;
local feature(template, x) = { template: template, position: [x, 20.5, featureZ - 6], rotation: 0 };
// Just the track and its hill, with a margin for the view to reach past the lanes' ends.
local bounds = { x0: -40, z0: -80, x1: 140, z1: 60 };
{
  layouts: [{
    id: 'driveSpike',
    demo: true,
    lootContext: { usage: [], tier: 'Tier1' },
    bounds: bounds,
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
    woodlands: [{
      polygon: [[bounds.x0, bounds.z0], [bounds.x1, bounds.z0], [bounds.x1, bounds.z1], [bounds.x0, bounds.z1]],
      profile: 'meadow',
    }],
    // Facing north puts a vehicle's nose along world +x, down the lanes.
    vehicles: [
      { blueprint: 'hatchback_ballast_front', placementKey: 'driveSpike.hatchbackBallastFront', position: [-8, 21, 14], facing: 'n' },
      { blueprint: 'classic_4x4', placementKey: 'driveSpike.classic4x4', position: [6, 21, 14], facing: 'n' },
      // The hatchback's mass-placement twin, beside it on the pad and clear of the lanes.
      { blueprint: 'hatchback_ballast_aft', placementKey: 'driveSpike.hatchbackBallastAft', position: [-8, 21, 10], facing: 'n' },
      // A heavy build on three axles, on the pad's far side from the player so it hides none of the cars.
      { blueprint: 'military_cargo_truck', placementKey: 'driveSpike.militaryCargoTruck', position: [6, 21, 17.5], facing: 'n' },
    ],
    actors: [],
    player: { position: [0, 21, 7], bearing: 180 },
  }],
}
