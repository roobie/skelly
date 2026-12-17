import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// The pack weighs what the metal load look's pack does, so a swim across the basin shows the gear, not the weight.
export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'water_wood_load',
        site: 'water_crossing',
        seed: 1,
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [
          ...fixtureBase.kit,
          { id: 'pack', item: 'hiking_backpack', destination: { kind: 'worn' } },
          {
            id: 'offcuts',
            item: 'wood_offcut',
            count: 80,
            destination: { kind: 'pocket', parent: 'pack', pocket: 0 },
          },
        ],
      }),
    ),
  ],
};
