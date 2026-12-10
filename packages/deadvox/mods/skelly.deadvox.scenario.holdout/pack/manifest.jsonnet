local manifest = import '../../../../../tools/jsonnet/lib/pack-manifest.libsonnet';
manifest(
  id='skelly.deadvox.scenario.holdout',
  tier='scenario',
  content=['holdout'],
  dependencies=[
    'skelly.basic-recipes', 'skelly.building-blocks', 'skelly.deadvox.actors', 'skelly.body', 'skelly.deadvox.buildings',
    'skelly.deadvox.site-generation', 'skelly.flame-tools', 'skelly.light-sources', 'skelly.melee',
    'skelly.electric-power', 'skelly.household-electrical', 'skelly.structures', 'skelly.hand-tools',
    'skelly.electronics', 'skelly.materials', 'skelly.deadvox.loot', 'skelly.readables', 'skelly.ground-vehicles',
    'skelly.fuel', 'skelly.deadvox.work-sites', 'skelly.deadvox.small-finds', 'skelly.bestiary',
  ],
)
