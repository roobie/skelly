local manifest = import 'tools/jsonnet/lib/pack-manifest.libsonnet';
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
manifest(
  id='skelly.deadvox.scenario.holdout.research-campus-look',
  tier='scenario',
  optIn=true,
  debugOnly=true,
  content=['research-campus-look'],
  dependencies=kit.dependencies(['skelly.deadvox.scenario.holdout']),
  overrides=[{ pack: 'skelly.deadvox.scenario.holdout', entry: 'scenarios:holdout' }],
)
