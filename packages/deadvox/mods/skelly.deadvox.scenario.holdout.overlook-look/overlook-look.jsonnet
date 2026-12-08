local site = import '../skelly.deadvox.scenario.holdout/holdout-site.libsonnet';
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// The Holdout land at noon with no wave due, the start on the crest nearest water and facing it, so the first view is
// the relief: a ridge or hilltop over a valley with its pond. The scenario entry replaces the Holdout pack's own, so the
// relief stays the one authored value.
{
  scenarios: [site.scenario(site.waveDay) + { eventRules: [], start+: { stand: 'overlook' } }],
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'holdout_overlook_look',
    site: 'holdout',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
    kit+: [std.filter(function(row) row.id == 'regional_map', site.start.kit)[0]],
  }],
}
