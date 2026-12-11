local manifest = import '../../../../../tools/jsonnet/lib/pack-manifest.libsonnet';
local kit = import '../../../../../tools/jsonnet/lib/start-kit.libsonnet';
// Its own pack because a start mod supplies exactly one start row; the 4×4 stands on the test-house lot.
manifest(
  id='skelly.deadvox.scenario.test-house.classic-4x4-spare-look',
  tier='scenario',
  optIn=true,
  content=['layouts', 'starts'],
  dependencies=kit.dependencies(['skelly.deadvox.scenario.test-house', 'skelly.ground-vehicles']),
)
