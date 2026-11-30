local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'riledarrivallook', site: 'testHouseRiledArrivalLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
  }],
}
