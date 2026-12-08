local site = import '../skelly.deadvox.scenario.holdout/holdout-site.libsonnet';
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// The Holdout land with the player at the military complex's main gate at noon and no wave due, so the eyeball goes to
// the complex. The scenario entry replaces the Holdout pack's own, so the complex stays the one authored value.
{
  scenarios: [site.scenario(site.waveDay) + { eventRules: [], start: { ask: 'military_complex' } }],
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'holdout_military_complex_look',
    site: 'holdout',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    kit+: [std.filter(function(row) row.id == 'regional_map', site.start.kit)[0]],
  }],
}
