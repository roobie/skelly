local manifest = import 'tools/jsonnet/lib/pack-manifest.libsonnet';
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
manifest(
  id='skelly.deadvox.scenario.holdout.condition-look',
  tier='scenario', optIn=true, content=['condition-look'],
  dependencies=kit.dependencies(['skelly.deadvox.scenario.debug', 'skelly.deadvox.scenario.holdout', 'skelly.containers', 'skelly.materials']),
)
