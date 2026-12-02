local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
{
  starts: [kit.fixture + {
    id: 'outfitlook',
    site: 'testHouseOutfitLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
  }],
}
