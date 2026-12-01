// The hatchback with its engine bay carried to the tail. It is the same parts, so the same total mass, with the weight
// moved behind the rear axle: a pair for telling how mass placement shows in a contact model, with nothing tuned to
// the difference.
local hatchback = [blueprint for blueprint in (import 'packages/mods/skelly.ground-vehicles/vehicles.jsonnet').vehicleBlueprints if blueprint.id == 'hatchback'][0];
local engineBay = ['engine', 'gearbox', 'radiator', 'exhaust'];
// Far enough to put the engine's weight behind the rear axle.
local carriedAft = 2.5;
{
  vehicleBlueprints: [hatchback + {
    id: 'hatchback_engine_aft',
    name: 'Hatchback, engine aft',
    fittings: [
      if std.member(engineBay, fitting.id) then fitting + { at: [fitting.at[0], fitting.at[1], fitting.at[2] - carriedAft] } else fitting
      for fitting in hatchback.fittings
    ],
  }],
}
