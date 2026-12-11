local manifest = import '../../../../../tools/jsonnet/lib/pack-manifest.libsonnet';
local kit = import '../../../../../tools/jsonnet/lib/start-kit.libsonnet';
manifest(
  id='skelly.deadvox.scenario.test-house.breach-charge-look',
  tier='scenario',
  optIn=true,
  content=['items', 'layouts', 'starts'],
  overrides=[{ pack: 'skelly.deadvox.actors', entry: 'actors:shambler' }],
  dependencies=kit.dependencies([
    'skelly.deadvox.scenario.test-house', 'skelly.deadvox.actors', 'skelly.containers',
    'skelly.explosives', 'skelly.structures', 'skelly.manufactured-blocks', 'skelly.natural-world',
  ]),
)
