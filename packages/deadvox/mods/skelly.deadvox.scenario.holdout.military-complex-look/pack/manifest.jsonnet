local manifest = import 'tools/jsonnet/lib/pack-manifest.libsonnet';
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
manifest(
  id='skelly.deadvox.scenario.holdout.military-complex-look',
  tier='scenario',
  optIn=true,
  debugOnly=true,
  content=['military-complex-look'],
  dependencies=kit.dependencies(['skelly.deadvox.scenario.holdout', 'skelly.electric-power']),
  overrides=[{ pack: 'skelly.deadvox.scenario.holdout', entry: 'scenarios:holdout' }],
)
