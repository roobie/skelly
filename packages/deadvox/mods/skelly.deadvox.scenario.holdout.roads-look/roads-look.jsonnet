local site = import '../skelly.deadvox.scenario.holdout/holdout-site.libsonnet';
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// The Holdout land at noon with no wave due, the player at the home with the worn 4x4's tank filled, so a tester can
// drive the roads at once. The scenario entry replaces the Holdout pack's own, so the roads stay the one authored value.
local holdout = site.scenario(null);
// The start's own ask parks the 4x4; it is found by the start, so a renamed home ask still gets its fuel.
local parksAtStart(ask) = ask.kind == 'place' && ask.id == holdout.start.ask && std.length(std.get(ask, 'vehicles', [])) > 0;
local fuelled(ask) =
  if parksAtStart(ask)
  then ask + { vehicles: [vehicle + { liquids: { fuel_tank: { liquid: 'gasoline', volumeMicrolitres: 30000000 } } } for vehicle in ask.vehicles] }
  else ask;
assert std.length(std.filter(parksAtStart, holdout.asks)) == 1 : "Holdout's start ask parks no vehicle to fuel";
{
  scenarios: [holdout + { eventRules: [], asks: [fuelled(ask) for ask in holdout.asks] }],
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'holdout_roads_look',
    site: 'holdout',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    kit+: [std.filter(function(row) row.id == 'regional_map', site.start.kit)[0]],
  }],
}
