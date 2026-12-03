local manifest = import '../../../../../tools/jsonnet/lib/pack-manifest.libsonnet';
local kit = import '../../../../../tools/jsonnet/lib/start-kit.libsonnet';
manifest(
  id='skelly.deadvox.scenario.test-house.fall-drop-look',
  tier='scenario',
  optIn=true,
  content=['furniture', 'layouts', 'starts'],
  dependencies=kit.dependencies([
    'skelly.deadvox.actors',
    'skelly.deadvox.scenario.test-house',
    'skelly.manufactured-blocks',
    'skelly.natural-world',
  ]),
)
