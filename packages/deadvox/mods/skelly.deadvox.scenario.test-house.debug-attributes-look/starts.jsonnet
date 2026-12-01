local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'debugattributeslook',
    site: 'testHouseDebugAttributesLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
  }],
}
