import { day, fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    fixture({
      id: 'amalgamlook',
      site: 'testHouseAmalgam',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      kit: [
        ...fixtureBase.kit,
        { id: 'shotgun', item: 'pump_shotgun', condition: 1, destination: { kind: 'hand', role: 'dominant' } },
        {
          id: 'flare',
          item: 'road_flare',
          condition: 1,
          destination: { kind: 'pocket', parent: 'jeans', pocket: 1 },
        },
        {
          id: 'buckshot',
          item: 'shell_12_gauge_00_buck',
          count: 24,
          destination: { kind: 'pocket', parent: 'jeans', pocket: 0 },
        },
      ],
    }),
  ],
};
