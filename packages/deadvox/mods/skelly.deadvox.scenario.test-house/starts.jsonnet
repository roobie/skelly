local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  starts: [start + { kit: [entry for entry in start.kit if entry.id != 'beans'] } for start in kit.fromLayouts((import 'layouts-test-house.jsonnet').layouts)],
}
