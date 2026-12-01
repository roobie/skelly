local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'dressedcorpseslook',
    site: 'testHouseDressedCorpses',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
  }],
}
