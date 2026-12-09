local kit = import 'tools/jsonnet/lib/start-kit.libsonnet';
// Midnight, so the hut's lamp is the only light: through the clear window the shambler outside is drawn to it,
// and the breaker on the wall beside the player switches that attention off. The hut's own generator runs; the house's
// stays off as found.
{
  starts: [kit.fixture + kit.notSiteDefault + {
    id: 'fixedlamplook',
    site: 'testHouseFixedLampLook',
    startTimeGameTimeOfDay: kit.day.midnightGameTimeOfDay,
    switchedOn: [{ furniture: 'fuel_generator', at: [-20, 42, 31] }],
  }],
}
