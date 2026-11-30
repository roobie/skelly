local manifest = import '../../../../../tools/jsonnet/lib/pack-manifest.libsonnet';
manifest(
  id='skelly.deadvox.scenario.test-house.smoke-look',
  tier='scenario',
  optIn=true,
  content=['starts', 'layouts', 'props'],
  dependencies=['skelly.deadvox.scenario.test-house.fire-look'],
)
