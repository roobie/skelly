local site = import '../skelly.deadvox.scenario.holdout/holdout-site.libsonnet';
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// The Holdout land with no wave due, so a walk between destinations is never cut short. The scenario entry replaces
// the Holdout pack's own, so the destinations stay the one authored value.
{
  scenarios: [std.objectRemoveKey(site.scenario(site.waves), 'waves') + { eventRules: [] }],
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'holdout_destinations_look',
    site: 'holdout',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    kit+: [std.filter(function(row) row.id == 'regional_map', site.start.kit)[0]],
  }],
}
