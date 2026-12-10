local manifest = import '../../../../../tools/jsonnet/lib/pack-manifest.libsonnet';
local kit = import '../../../../../tools/jsonnet/lib/start-kit.libsonnet';
// Its own pack because a start mod supplies exactly one start row; the pen stands alone on the test-house lot.
manifest(
  id='skelly.deadvox.scenario.holdout.holding-pen-look',
  tier='scenario',
  optIn=true,
  content=['layouts', 'starts'],
  dependencies=kit.dependencies([
    'skelly.deadvox.actors',
    'skelly.deadvox.scenario.holdout',
    'skelly.deadvox.scenario.test-house',
    'skelly.firearms',
    'skelly.manufactured-blocks',
  ]),
)
