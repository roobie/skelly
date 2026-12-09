local site = import '../skelly.deadvox.scenario.holdout/holdout-site.libsonnet';
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// The Holdout land at noon with no wave due, the player at the home with the worn 4x4's tank filled, so a tester can
// drive the roads at once. The scenario entry replaces the Holdout pack's own, so the roads stay the one authored value.
local fuelled(ask) =
  if ask.kind == 'place' && ask.id == 'shelter'
  then ask + { vehicles: [vehicle + { liquids: { fuel_tank: { liquid: 'gasoline', volumeMicrolitres: 30000000 } } } for vehicle in ask.vehicles] }
  else ask;
local holdout = site.scenario(null);
{
  scenarios: [holdout + { eventRules: [], asks: [fuelled(ask) for ask in holdout.asks] }],
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'holdout_roads_look',
    site: 'holdout',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    kit+: [std.filter(function(row) row.id == 'regional_map', site.start.kit)[0]],
  }],
}
