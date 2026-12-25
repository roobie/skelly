// The driving spike's test track on open ground with gentle noise and no doodads. Tracks and spawn points keep their
// ground flat, so the natural noise shows only between them. The raised features are stamped from `templates.jsonnet`.
// The lanes are dirt because a slope forms only on ground whose block has a ramp length, so the ramps surface eases
// their steps and the hill's terraces where the spike drives them.
local lane(z, from, to) = { points: [[from, z], [to, z]], width: 8, surface: 'dirt' };
local featureZ = 40;
local feature(template, x) = { template: template, position: [x, 20.5, featureZ - 6], rotation: 0 };
// The straight is long enough for a heavy car to pass 100 km/h, hold it and stop again. The cars are parked at its start.
local straightZ = 14;
local straightEnd = 620;
// Beside the straight's far half the natural noise is the rough ground, with low hills in a row to drive over at speed.
local roughZ = 44;
local roughHill(x) = { kind: 'hill', centre: [x, roughZ], radii: [24, 18], rise: 2 };
// Just the tracks and the hills, with a margin for the view to reach past the lanes' ends.
local bounds = { x0: -40, z0: -80, x1: straightEnd + 40, z1: 80 };
{
  // Hidden, so the handbrake look parks on the same grade without a second hill to keep in step.
  roughHill:: roughHill,
  layouts: [{
    id: 'driveSpike',
    demo: true,
    lootContext: { usage: [], tier: 'Tier1' },
    bounds: bounds,
    ground: 20.5,
    terrain: [{ kind: 'hill', centre: [60, -45], radii: [60, 30], rise: 6 }] + [roughHill(x) for x in [420, 480, 540]],
    buildings: [
      feature('drive_spike_step', 20),
      feature('drive_spike_bumps', 40),
      feature('drive_spike_wall', 66),
      feature('drive_spike_ledge', 80),
    ],
    tracks: [
      { points: [[-14, straightZ], [straightEnd, straightZ]], width: 10, surface: 'asphalt' },
      lane(0, -14, 130),
      lane(featureZ, -14, 130),
      lane(-45, -14, 130),
    ],
    woodlands: [],
    cover: import 'tools/content/lib/treeless-cover.json',
    // Facing north puts a vehicle's nose along world +x, down the lanes.
    vehicles: [
      { blueprint: 'hatchback_ballast_front', placementKey: 'driveSpike.hatchbackBallastFront', position: [-8, 21, 14], facing: 'n' },
      {
        // Fuelled, since it is also driven on the game's own physics, where an engine burns its tank.
        blueprint: 'classic_4x4', placementKey: 'driveSpike.classic4x4', position: [6, 21, 14], facing: 'n',
        liquids: { fuel_tank: { liquid: 'gasoline', volumeMicrolitres: 30000000 } },
      },
      // The hatchback's mass-placement twin, beside it on the pad and clear of the lanes.
      { blueprint: 'hatchback_ballast_aft', placementKey: 'driveSpike.hatchbackBallastAft', position: [-8, 21, 10], facing: 'n' },
      // The 4x4's twin on independent supports, with the same mass and wheels, clear of the lanes beside the pad's far edge.
      { blueprint: 'classic_4x4_independent', placementKey: 'driveSpike.classic4x4Independent', position: [6, 21, 6.5], facing: 'n' },
      // A heavy build on three axles, on the pad's far side from the player so it hides none of the cars.
      { blueprint: 'military_cargo_truck', placementKey: 'driveSpike.militaryCargoTruck', position: [6, 21, 17.5], facing: 'n' },
      // The truck's twin on a tandem bogie, beside it.
      { blueprint: 'military_cargo_truck_bogie', placementKey: 'driveSpike.militaryCargoTruckBogie', position: [6, 21, 21.5], facing: 'n' },
      // A build that steers by its two tracks, on the far side like the truck, so the ground is tried under tracks too.
      { blueprint: 'cv9040', placementKey: 'driveSpike.cv9040', position: [-8, 21, 17.4], facing: 'n' },
      // A wheeled build on portal axles, which leave more room under them than a road car's.
      { blueprint: 'light_tactical_vehicle', placementKey: 'driveSpike.lightTacticalVehicle', position: [6, 21, 10.5], facing: 'n' },
      // Solid portal axles to compare with the tactical vehicle's independent ones.
      { blueprint: 'cab_over_field_car', placementKey: 'driveSpike.cabOverFieldCar', position: [-8, 21, 6.5], facing: 'n' },
    ],
    actors: [],
    // Beside the tracked build and facing the pad, so taking the nearest car takes the one whose drive is the newest to try.
    player: { position: [-8, 21, 21.5], bearing: 0 },
  }],
}
