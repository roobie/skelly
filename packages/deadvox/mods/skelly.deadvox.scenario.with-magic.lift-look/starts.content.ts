import { day, fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';

// The ring starts pocketed, so the tester is refused the lift first, then puts the ring on and lifts.
export default {
  starts: [
    fixture({
      id: 'ringliftlook',
      site: 'testHouseRingLiftLook',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      kit: [
        ...fixtureBase.kit,
        {
          id: 'ring',
          item: 'strength_ring',
          condition: 1,
          destination: { kind: 'pocket', parent: 'jeans', pocket: 0 },
        },
      ],
    }),
  ],
};
