import type { Vec3 } from '../../../../tools/content/lib/map-types.ts';
import { day, fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';

/** On the deck beside the player, who spawns at block [-15, 43, -1] facing the stove. */
const pile = (id: string, item: string, count: number, x: number, z: number) => ({
  id,
  item,
  count,
  destination: { kind: 'pile' as const, pos: [x, 43, z] as Vec3 },
});

// Daylight and nothing hostile. The matches in the fixture kit are the fresh igniter.
export default {
  starts: [
    fixture({
      id: 'stovelook',
      site: 'testHouseStoveLook',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      kit: [
        ...fixtureBase.kit,
        pile('sticks', 'stick', 4, -15, -2),
        pile('offcuts', 'wood_offcut', 3, -14, -2),
        pile('drill_sticks', 'stick', 2, -16, -2),
        pile('drill_cord', 'cloth_strip', 1, -16, -1),
        {
          id: 'spent_lighter',
          item: 'lighter',
          // One ignition left: lighting once with it shows the used-up refusal on the relight.
          fill: 0.01,
          destination: { kind: 'pile' as const, pos: [-15, 43, 0] as Vec3 },
        },
      ],
    }),
  ],
};
