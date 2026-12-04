local manifest = import '../../../../../tools/jsonnet/lib/pack-manifest.libsonnet';
local kit = import '../../../../../tools/jsonnet/lib/start-kit.libsonnet';
// Its own pack because a start mod supplies exactly one start row, and the site that blocks the default spawn
// ships with it.
manifest(
  id='skelly.deadvox.scenario.new-character-look',
  tier='scenario',
  optIn=true,
  content=['layouts', 'starts', 'templates'],
  dependencies=kit.dependencies([
    'skelly.body', 'skelly.deadvox.actors', 'skelly.deadvox.scenario.test-house', 'skelly.deadvox.site-generation',
  ]),
)
