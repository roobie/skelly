import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// The loose material starts beside the player, while the mixed kit shows the worn stockpile already in use.
export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'bagofholdinglook',
        site: 'testHouse',
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [
          ...fixtureBase.kit,
          ...Array.from(
            { length: 10 },
            (_, i) =>
              ({
                id: `loose_planks_${i}`,
                item: 'wooden_plank',
                count: 6,
                destination: { kind: 'pile', pos: [-17 + (i % 5), 43, -1 + Math.floor(i / 5)] },
              }) as const,
          ),
          {
            id: 'bag_planks',
            item: 'wooden_plank',
            count: 12,
            destination: { kind: 'pocket', parent: 'debug_start_kit', pocket: 0 },
          },
          {
            id: 'bag_nails',
            item: 'nails',
            count: 12,
            destination: { kind: 'pocket', parent: 'debug_start_kit', pocket: 0 },
          },
          {
            id: 'bag_scrap',
            item: 'scrap_steel',
            count: 6,
            destination: { kind: 'pocket', parent: 'debug_start_kit', pocket: 0 },
          },
          {
            id: 'bag_shotgun',
            item: 'pump_shotgun',
            destination: { kind: 'pocket', parent: 'debug_start_kit', pocket: 0 },
          },
        ],
      }),
    ),
  ],
};
