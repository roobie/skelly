local manifest = import 'tools/jsonnet/lib/pack-manifest.libsonnet';
manifest(
  id='skelly.deadvox.work-sites',
  tier='product',
  content=['site-loot', 'work-sites'],
  dependencies=[
    'skelly.basic-recipes', 'skelly.building-blocks', 'skelly.chemical-lights', 'skelly.containers', 'skelly.deadvox.actors',
    'skelly.deadvox.buildings', 'skelly.deadvox.camp', 'skelly.deadvox.crisis-hq', 'skelly.deadvox.labs.underground',
    'skelly.deadvox.loot', 'skelly.deadvox.rural-sites', 'skelly.electric-power', 'skelly.electronics', 'skelly.explosives',
    'skelly.flame-tools', 'skelly.fuel', 'skelly.hand-tools', 'skelly.household-electrical', 'skelly.light-sources',
    'skelly.manuals', 'skelly.manufactured-blocks', 'skelly.materials', 'skelly.medicine', 'skelly.natural-world',
    'skelly.packaged-foods', 'skelly.structures', 'skelly.wearables',
  ],
)
