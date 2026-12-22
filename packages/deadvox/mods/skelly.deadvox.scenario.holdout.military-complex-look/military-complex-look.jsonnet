local site = import '../skelly.deadvox.scenario.holdout/holdout-site.libsonnet';
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
local post = { ask: 'military_complex', child: 'command_post' };
{
  scenarios: [site.scenario(null) + { eventRules: [], start: post }],
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'holdout_military_complex_look',
    site: 'holdout',
    switches: [post + { furniture: 'fuel_generator', enabled: true }],
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    // The bunker and the magazine are underground and the fixture carries only matches, so a flashlight, its battery
    // fitted, lights the cellars to be judged.
    kit+: [
      std.filter(function(row) row.id == 'regional_map', site.start.kit)[0],
      { id: 'flashlight', item: 'flashlight', destination: { kind: 'pocket', parent: 'jeans', pocket: 0 } },
    ],
  }],
}
