local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
local graphics = import '../skelly.deadvox.actors/graphics-actors.jsonnet';
{
  graphics: [graphics.graphics[0] + { loadingRealSecondsPerWorkUnit: 0.000001 }],
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'loadingslowlook',
    site: 'testHouseAmalgam',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
  }],
}
