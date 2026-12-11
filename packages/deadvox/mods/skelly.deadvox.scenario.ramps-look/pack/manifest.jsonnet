local manifest = import '../../../../../tools/jsonnet/lib/pack-manifest.libsonnet';
local kit = import '../../../../../tools/jsonnet/lib/start-kit.libsonnet';
// Its own pack because a start mod supplies exactly one start row.
manifest(
  id='skelly.deadvox.scenario.ramps-look',
  tier='scenario',
  optIn=true,
  content=['layouts', 'starts', 'templates'],
  dependencies=kit.dependencies([
    'skelly.deadvox.site-generation', 'skelly.explosives', 'skelly.manufactured-blocks', 'skelly.natural-world',
  ]),
)
