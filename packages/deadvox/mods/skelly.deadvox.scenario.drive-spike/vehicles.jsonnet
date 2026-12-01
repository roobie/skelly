// The hatchback with its engine, gearbox and battery carried aft. It is the same parts, so the same total mass, with the
// weight moved toward the middle of the car and the same silhouette: a pair for telling how mass placement shows in a
// contact model, with nothing tuned to the difference. The shift is as far as the engine bay lets those parts go before
// they cut into the cabin or the shell; the centre of mass stays between the axles.
local hatchback = [blueprint for blueprint in (import 'packages/mods/skelly.ground-vehicles/vehicles.jsonnet').vehicleBlueprints if blueprint.id == 'hatchback'][0];
local movedAft = ['engine', 'gearbox', 'battery', 'battery_tray'];
local carriedAft = 0.4;
{
  vehicleBlueprints: [hatchback + {
    id: 'hatchback_engine_aft',
    name: 'Hatchback, engine aft',
    fittings: [
      if std.member(movedAft, fitting.id) then fitting + { at: [fitting.at[0], fitting.at[1], fitting.at[2] - carriedAft] } else fitting
      for fitting in hatchback.fittings
    ],
  }],
}
