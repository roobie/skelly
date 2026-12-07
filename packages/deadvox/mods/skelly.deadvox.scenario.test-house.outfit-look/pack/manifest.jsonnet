local manifest = import '../../../../../tools/jsonnet/lib/pack-manifest.libsonnet';
local kit = import '../../../../../tools/jsonnet/lib/start-kit.libsonnet';
manifest(
  id='skelly.deadvox.scenario.test-house.outfit-look',
  tier='scenario',
  optIn=true,
  content=['outfits', 'layouts', 'starts'],
  dependencies=kit.dependencies(['skelly.deadvox.scenario.test-house', 'skelly.deadvox.actors', 'skelly.firearms']),
  overrides=[
    { pack: 'skelly.deadvox.actors', entry: 'actors:shambler' },
    { pack: 'skelly.deadvox.actors', entry: 'actors:medic_shambler' },
  ],
)
