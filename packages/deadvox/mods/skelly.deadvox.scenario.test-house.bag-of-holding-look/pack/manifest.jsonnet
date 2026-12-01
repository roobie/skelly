local manifest = import '../../../../../tools/jsonnet/lib/pack-manifest.libsonnet';
local kit = import '../../../../../tools/jsonnet/lib/start-kit.libsonnet';
// The start wears the debug stockpile bag before placing this kit's mixed contents.
manifest(
  id='skelly.deadvox.scenario.test-house.bag-of-holding-look',
  tier='scenario',
  optIn=true,
  content=['starts'],
  dependencies=kit.dependencies([
    'skelly.deadvox.scenario.debug', 'skelly.deadvox.scenario.test-house', 'skelly.firearms', 'skelly.materials',
  ]),
)
