local site = import '../skelly.deadvox.scenario.holdout/holdout-site.libsonnet';
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// The overlook look with the rock's knobs standing, seed 3 to start. The overlook look is the same land without them,
// since a scenario stands knobs only when it asks to.
{
  scenarios: [site.scenario(null) + { eventRules: [], knobs: true, start+: { stand: 'overlook' } }],
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'holdout_rock_look_seeded',
    site: 'holdout',
    seed: 3,
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    kit+: [std.filter(function(row) row.id == 'regional_map', site.start.kit)[0]],
  }],
}
