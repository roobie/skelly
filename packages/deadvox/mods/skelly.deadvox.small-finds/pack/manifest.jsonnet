local manifest = import 'tools/jsonnet/lib/pack-manifest.libsonnet';
manifest(
  id='skelly.deadvox.small-finds',
  tier='product',
  content=['finds'],
  dependencies=[
    'skelly.deadvox.buildings', 'skelly.deadvox.camp', 'skelly.building-blocks', 'skelly.manufactured-blocks',
    'skelly.natural-world', 'skelly.structures', 'skelly.hand-tools', 'skelly.packaged-foods', 'skelly.medicine',
    'skelly.firearms',
  ],
)
