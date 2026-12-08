local manifest = import 'tools/jsonnet/lib/pack-manifest.libsonnet';
local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// It depends on the packs that own the sites and the buildings they are judged against, so the look link names this
// pack alone.
manifest(
  id='skelly.deadvox.scenario.buildings.work-sites-look',
  tier='scenario', optIn=true,
  content=['layouts', 'starts'],
  dependencies=kit.dependencies(['skelly.deadvox.buildings', 'skelly.deadvox.work-sites']),
)
