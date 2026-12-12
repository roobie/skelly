import { day, fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';

// A long gun in hand to push against the partition; noon, so a clipped eye shows daylight.
export default {
  starts: [
    fixture({
      id: 'crouchwalllook',
      site: 'testHouseCrouchWallLook',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      kit: [
        ...fixtureBase.kit,
        { id: 'shotgun', item: 'pump_shotgun', condition: 1, destination: { kind: 'hand', role: 'dominant' } },
        {
          id: 'buckshot',
          item: 'shell_12_gauge_00_buck',
          count: 8,
          destination: { kind: 'pocket', parent: 'jeans', pocket: 0 },
        },
      ],
    }),
  ],
};
