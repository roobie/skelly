local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// The vehicle yard look's start: at noon beside the classic 4×4, the cargo truck and the military sites.
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'vehicleyardlook',
    site: 'vehicleYardLook',
    startTimeGameTimeOfDay: kit.day.noonGameTimeOfDay,
  }],
}
