local manifest = import 'tools/jsonnet/lib/pack-manifest.libsonnet';
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// Its own pack because a start mod supplies exactly one start row.
manifest(
  id='skelly.deadvox.scenario.handbrake-hill-look',
  tier='scenario',
  optIn=true,
  content=['layouts', 'starts'],
  dependencies=kit.dependencies(['skelly.deadvox.site-generation', 'skelly.ground-vehicles', 'skelly.natural-world']),
)
