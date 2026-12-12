import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// The look a new fixture copies: rename the pack and row, then keep only the fields its check needs.
export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'looktemplate',
        // A site that spawns the tester beside the target; a new site comes with its layout in this pack.
        site: 'testHouseAmalgam',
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
