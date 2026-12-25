import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// The pack weighs what the wood load look's pack does, so a swim across the basin shows the gear, not the weight.
export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'water_metal_load',
        site: 'water_crossing',
        seed: 1,
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [
          ...fixtureBase.kit,
          { id: 'ballast', item: 'hiking_backpack', destination: { kind: 'worn' } },
          {
            id: 'scrap',
            item: 'scrap_steel',
            count: 40,
            destination: { kind: 'pocket', parent: 'ballast', pocket: 0 },
          },
        ],
      }),
    ),
  ],
};
