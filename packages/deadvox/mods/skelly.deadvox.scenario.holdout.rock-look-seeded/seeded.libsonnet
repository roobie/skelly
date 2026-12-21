local site = import '../skelly.deadvox.scenario.holdout/holdout-site.libsonnet';
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// The Holdout land at seed 3 at noon with no wave due, the start on a crest of its relief, with the rock's knobs standing
// or not. A scenario stands knobs only when it asks to, and a pack holds one scenario, so each stop is its own pack and
// a pair differs in the knobs alone. `stand` is the crest kind the start takes: `hill` or `ridge`.
{
  look(id, stand, knobs):: {
    scenarios: [site.scenario(null) + { eventRules: [], knobs: knobs, start+: { stand: stand } }],
    starts: [kit.fixture + kit.notSiteDefault + {
      id: id,
      site: 'holdout',
      seed: 3,
      startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
      kit+: [std.filter(function(row) row.id == 'regional_map', site.start.kit)[0]],
    }],
  },
}
