local manifest = import '../../../../../tools/jsonnet/lib/pack-manifest.libsonnet';
local kit = import '../../../../../tools/jsonnet/lib/start-kit.libsonnet';
// Its own pack because a start mod supplies exactly one start row.
manifest(
  id='skelly.deadvox.scenario.drive-spike',
  tier='scenario',
  optIn=true,
  content=['layouts', 'starts', 'templates', 'vehicles'],
  dependencies=kit.dependencies([
    'skelly.deadvox.site-generation', 'skelly.ground-vehicles', 'skelly.manufactured-blocks', 'skelly.natural-world',
  ]),
)
