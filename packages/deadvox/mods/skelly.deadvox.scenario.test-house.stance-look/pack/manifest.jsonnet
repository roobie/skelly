local manifest = import 'tools/jsonnet/lib/pack-manifest.libsonnet';
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
manifest(
  id='skelly.deadvox.scenario.test-house.stance-look',
  tier='scenario', optIn=true, content=['layouts', 'starts'],
  overrides=[{ pack: 'skelly.body', entry: 'player:player' }],
  dependencies=kit.dependencies(['skelly.deadvox.scenario.test-house', 'skelly.structures', 'skelly.firearms']),
)
