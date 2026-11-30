local manifest = import 'tools/jsonnet/lib/pack-manifest.libsonnet';
manifest(
  id='skelly.deadvox.scenario.test-house.bash-sounds-20db-look',
  tier='scenario', optIn=true,
  content=['level'],
  dependencies=['skelly.deadvox.scenario.test-house.bash-sounds-look'],
  overrides=[{ pack: 'skelly.natural-world', entry: 'sounds:bash_no_damage' }],
)
