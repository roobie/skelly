import { day, fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';

// The bat strikes one crate to pieces, then the other once the pocketed ring is on.
export default {
  starts: [
    fixture({
      id: 'ringmeleelook',
      site: 'testHouseRingMeleeLook',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      kit: [
        ...fixtureBase.kit,
        { id: 'bat', item: 'baseball_bat', condition: 1, destination: { kind: 'hand', role: 'dominant' } },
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
