import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// The hall's own enemies still spawn, so the tester needs supplies when playing without god mode.
export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'workshopcarslook',
        site: 'workshopCarsLook',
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
    ),
  ],
};
