local manifest = import '../../../../../tools/jsonnet/lib/pack-manifest.libsonnet';
local kit = import '../../../../../tools/jsonnet/lib/start-kit.libsonnet';
manifest(
  id='skelly.deadvox.scenario.test-house.lamp-crowd-look',
  tier='scenario',
  optIn=true,
  content=['enemies', 'templates', 'layouts', 'starts'],
  overrides=[{ pack: 'skelly.deadvox.actors', entry: 'actors:' + id } for id in ['shambler', 'crawler', 'medic_shambler']],
  dependencies=kit.dependencies(['skelly.building-blocks', 'skelly.deadvox.actors', 'skelly.deadvox.scenario.test-house', 'skelly.deadvox.labs.underground']),
)
