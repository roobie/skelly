local manifest = import 'tools/jsonnet/lib/pack-manifest.libsonnet';
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
manifest(
  id='skelly.deadvox.scenario.test-house.movement-look', tier='scenario', optIn=true,
  content=['layouts', 'starts'],
  overrides=[{ pack: 'skelly.body', entry: 'player:player' }, { pack: 'skelly.deadvox.actors', entry: 'actors:runner' }],
  dependencies=kit.dependencies(['skelly.deadvox.scenario.test-house', 'skelly.deadvox.actors', 'skelly.manufactured-blocks', 'skelly.attributes', 'skelly.body']),
)
