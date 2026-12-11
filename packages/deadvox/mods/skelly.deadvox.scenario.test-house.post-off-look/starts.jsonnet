local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'postofflook',
    site: 'testHouseLightLook',
    startTimeGameTimeOfDay: '18:00',
  }],
}
