local manifest = import '../../../../../tools/jsonnet/lib/pack-manifest.libsonnet';
local kit = import '../../../../../tools/jsonnet/lib/start-kit.libsonnet';
manifest(
  id='skelly.deadvox.scenario.test-house.saved-body-look', tier='scenario', optIn=true,
  content=['bodies', 'layouts', 'starts'],
  dependencies=kit.dependencies(['skelly.deadvox', 'skelly.deadvox.scenario.test-house', 'skelly.deadvox.rural-sites', 'skelly.deadvox.actors', 'skelly.firearms', 'skelly.inventory']),
  overrides=[
    { pack: 'skelly.inventory', entry: 'inventory:player' },
    { pack: 'skelly.deadvox.actors', entry: 'actors:shambler' },
    { pack: 'skelly.deadvox.actors', entry: 'actors:medic_shambler' },
  ],
)
