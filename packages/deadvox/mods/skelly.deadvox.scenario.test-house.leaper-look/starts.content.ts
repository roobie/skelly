import { day, fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({
      id: 'leaperlook',
      site: 'testHouseLeaperLook',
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
