import { day, fixture, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// Midnight, so the hut's lamp is the only light: through the clear window the shambler outside is drawn to it,
// and the breaker on the wall beside the player switches that attention off. The hut's own generator runs; the house's
// stays off as found.
export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'fixedlamplook',
        site: 'testHouseFixedLampLook',
        startTimeGameTimeOfDay: day.midnightGameTimeOfDay,
        switches: [{ furniture: 'fuel_generator', at: [-20, 42, 31], enabled: true }],
      }),
    ),
  ],
};
