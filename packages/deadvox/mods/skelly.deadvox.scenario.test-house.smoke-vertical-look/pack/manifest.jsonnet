local manifest = import '../../../../../tools/jsonnet/lib/pack-manifest.libsonnet';
manifest(
  id='skelly.deadvox.scenario.test-house.smoke-vertical-look',
  tier='scenario',
  optIn=true,
  content=['starts'],
  dependencies=['skelly.deadvox.scenario.test-house.smoke-look', 'skelly.natural-world'],
  overrides=[{ pack: 'skelly.natural-world', entry: 'fireTuning:core' }],
)
