local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'calmhordelook', site: 'testHouseCalmHordeLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
  }],
}
