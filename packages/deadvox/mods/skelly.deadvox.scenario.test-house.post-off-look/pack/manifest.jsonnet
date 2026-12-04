local manifest = import '../../../../../tools/jsonnet/lib/pack-manifest.libsonnet';
local kit = import '../../../../../tools/jsonnet/lib/start-kit.libsonnet';
manifest(
  id='skelly.deadvox.scenario.test-house.post-off-look',
  tier='scenario',
  optIn=true,
  content=['starts', 'look'],
  dependencies=kit.dependencies(['skelly.deadvox.scenario.test-house.light-look', 'skelly.graphics']),
  overrides=[{ pack: 'skelly.graphics', entry: 'look:core' }],
)
