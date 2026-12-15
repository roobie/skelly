local site = import '../skelly.deadvox.scenario.holdout/holdout-site.libsonnet';
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// The debug look at the same site, with Holdout's probes due within a minute and no wait for night, so a release can be
// checked without surviving days first. The scenario entry replaces the Holdout pack's own, so the site stays the one
// authored value.
{
  scenarios: [site.scenario(site.debugWaves)],
  starts: [kit.fixture + kit.notSiteDefault + { id: 'holdout_debug', site: 'holdout' }],
}
