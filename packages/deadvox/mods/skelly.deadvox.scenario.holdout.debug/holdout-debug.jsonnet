local site = import '../skelly.deadvox.scenario.holdout/holdout-site.libsonnet';
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// Debug keeps the director but removes the waiting, so the release can be checked without surviving days first.
{
  scenarios: [site.scenario(site.debugWaves)],
  starts: [kit.fixture + kit.notSiteDefault + { id: 'holdout_debug', site: 'holdout' }],
}
