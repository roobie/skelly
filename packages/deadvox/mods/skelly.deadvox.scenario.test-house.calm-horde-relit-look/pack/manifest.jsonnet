local manifest = import 'tools/jsonnet/lib/pack-manifest.libsonnet';
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
manifest(
  id='skelly.deadvox.scenario.test-house.calm-horde-relit-look',
  tier='scenario',
  optIn=true,
  content=['layouts', 'starts', 'actors'],
  dependencies=kit.dependencies([
    'skelly.deadvox.scenario.test-house', 'skelly.deadvox.actors', 'skelly.manufactured-blocks', 'skelly.materials',
    'skelly.structures',
  ]),
  overrides=[{ pack: 'skelly.deadvox.actors', entry: 'actors:shambler' }],
)
