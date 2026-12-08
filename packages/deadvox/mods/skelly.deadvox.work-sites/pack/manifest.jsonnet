local manifest = import 'tools/jsonnet/lib/pack-manifest.libsonnet';
manifest(
  id='skelly.deadvox.work-sites',
  tier='product',
  content=['site-furniture', 'site-loot', 'work-sites'],
  dependencies=[
    'skelly.basic-recipes', 'skelly.building-blocks', 'skelly.chemical-lights', 'skelly.containers',
    'skelly.deadvox.actors', 'skelly.deadvox.buildings', 'skelly.deadvox.camp', 'skelly.deadvox.crisis-hq',
    'skelly.deadvox.loot', 'skelly.deadvox.rural-sites', 'skelly.electric-power', 'skelly.electronics',
    'skelly.explosives', 'skelly.flame-tools', 'skelly.fuel', 'skelly.ground-vehicles', 'skelly.hand-tools',
    'skelly.household-electrical', 'skelly.light-sources', 'skelly.manuals', 'skelly.manufactured-blocks',
    'skelly.materials', 'skelly.medicine', 'skelly.packaged-foods', 'skelly.structures', 'skelly.wearables',
  ],
)
