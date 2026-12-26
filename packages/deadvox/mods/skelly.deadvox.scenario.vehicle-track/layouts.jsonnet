// The vehicle test track on open ground with gentle noise and no doodads. Tracks and spawn points keep their
// ground flat, so the natural noise shows only between them. The raised features are stamped from `templates.jsonnet`.
// The lanes are dirt because a slope forms only on ground whose block has a ramp length, so the ramps surface eases
// their steps and the hill's terraces where a car drives them.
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
// Every parked vehicle is fuelled, since an engine burns its tank and does not start on an empty one. Twins hold the
// same, so they stay equal in mass.
local fuel(liquid, litres, tank='fuel_tank') = { [tank]: { liquid: liquid, volumeMicrolitres: litres * 1000000 } };
{
  // Hidden, so the handbrake look parks on the same grade without a second hill to keep in step.
  roughHill:: roughHill,
  layouts: [{
    id: 'vehicleTrack',
    demo: true,
    lootContext: { usage: [], tier: 'Tier1' },
    bounds: bounds,
    ground: 20.5,
    terrain: [{ kind: 'hill', centre: [60, -45], radii: [60, 30], rise: 6 }] + [roughHill(x) for x in [420, 480, 540]],
    buildings: [
      feature('vehicle_track_step', 20),
      feature('vehicle_track_bumps', 40),
      feature('vehicle_track_wall', 66),
      feature('vehicle_track_ledge', 80),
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
      { blueprint: 'hatchback_ballast_front', placementKey: 'vehicleTrack.hatchbackBallastFront', position: [-8, 21, 14], facing: 'n', liquids: fuel('gasoline', 20) },
      { blueprint: 'classic_4x4', placementKey: 'vehicleTrack.classic4x4', position: [6, 21, 14], facing: 'n', liquids: fuel('gasoline', 30) },
      // The hatchback's mass-placement twin, beside it on the pad and clear of the lanes.
      { blueprint: 'hatchback_ballast_aft', placementKey: 'vehicleTrack.hatchbackBallastAft', position: [-8, 21, 10], facing: 'n', liquids: fuel('gasoline', 20) },
      // The 4x4's twin on independent supports, with the same mass and wheels, clear of the lanes beside the pad's far edge.
      { blueprint: 'classic_4x4_independent', placementKey: 'vehicleTrack.classic4x4Independent', position: [6, 21, 6.5], facing: 'n', liquids: fuel('gasoline', 30) },
      // A heavy build on three axles, on the pad's far side from the player so it hides none of the cars.
      { blueprint: 'military_cargo_truck', placementKey: 'vehicleTrack.militaryCargoTruck', position: [6, 21, 17.5], facing: 'n', liquids: fuel('diesel', 100) },
      // The truck's twin on a tandem bogie, beside it.
      { blueprint: 'military_cargo_truck_bogie', placementKey: 'vehicleTrack.militaryCargoTruckBogie', position: [6, 21, 21.5], facing: 'n', liquids: fuel('diesel', 100) },
      // A build that steers by its two tracks, on the far side like the truck, so the ground is tried under tracks too.
      { blueprint: 'cv9040', placementKey: 'vehicleTrack.cv9040', position: [-8, 21, 17.4], facing: 'n', liquids: fuel('diesel', 100, 'fuel_tank_near') },
      // A wheeled build on portal axles, which leave more room under them than a road car's.
      { blueprint: 'light_tactical_vehicle', placementKey: 'vehicleTrack.lightTacticalVehicle', position: [6, 21, 10.5], facing: 'n', liquids: fuel('diesel', 50) },
      // Solid portal axles to compare with the tactical vehicle's independent ones.
      { blueprint: 'cab_over_field_car', placementKey: 'vehicleTrack.cabOverFieldCar', position: [-8, 21, 6.5], facing: 'n', liquids: fuel('gasoline', 30) },
    ],
    actors: [],
    // Beside the tracked build and facing the pad, so taking the nearest car takes the one whose drive is the newest to try.
    player: { position: [-8, 21, 21.5], bearing: 0 },
  }],
}
