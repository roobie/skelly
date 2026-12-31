import type { Vec3 } from '../../../../tools/content/lib/map-types.ts';
import { day, fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';

/** On the deck beside the player, who spawns at block [-15, 43, -1] facing the stove. */
const pile = (item: string, count: number, [x, z]: [number, number], id: string = item) => ({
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
        pile('stick', 4, [-15, -2]),
        pile('wood_offcut', 3, [-14, -2]),
        // The fire drill's ingredients.
        pile('stick', 2, [-16, -2], 'drill_sticks'),
        pile('cloth_strip', 1, [-16, -1]),
        // One ignition left: lighting once with it shows the used-up refusal on the relight.
        { ...pile('lighter', 1, [-15, 0], 'spent_lighter'), fill: 0.01 },
      ],
    }),
  ],
};
