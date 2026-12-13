import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'water_loaded',
        site: 'water_crossing',
        seed: 1,
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [
          ...fixtureBase.kit,
          { id: 'ballast', item: 'hiking_backpack', destination: { kind: 'worn' } },
          {
            id: 'scrap',
            item: 'scrap_metal',
            count: 100,
            destination: { kind: 'pocket', parent: 'ballast', pocket: 0 },
          },
        ],
      }),
    ),
  ],
};
