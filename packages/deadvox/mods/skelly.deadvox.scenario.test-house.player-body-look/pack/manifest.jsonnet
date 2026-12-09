local manifest = import '../../../../../tools/jsonnet/lib/pack-manifest.libsonnet';
local kit = import '../../../../../tools/jsonnet/lib/start-kit.libsonnet';
manifest(
  id='skelly.deadvox.scenario.test-house.player-body-look',
  tier='scenario',
  optIn=true,
  content=['starts'],
  dependencies=kit.dependencies([
    'skelly.containers', 'skelly.deadvox.scenario.playtest', 'skelly.deadvox.scenario.test-house', 'skelly.firearms',
  ]),
)
