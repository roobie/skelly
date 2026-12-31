import type { Vec3 } from '../../../../tools/content/lib/map-types.ts';
import { day, fixture, fixtureBase } from '../../../../tools/content/lib/start-kit.ts';

/** On the open ground between the player, who spawns at block [0, 42, 0], and the three pieces ahead. */
const pile = (item: string, count: number, [x, z]: [number, number], id: string = item) => ({
  id,
  item,
  count,
  destination: { kind: 'pile' as const, pos: [x, 42, z] as Vec3 },
});

// Daylight and nothing hostile. The matches in the fixture kit light either fire.
export default {
  starts: [
    fixture({
      id: 'firepitlook',
      site: 'firePitLookYard',
      startTimeGameTimeOfDay: day.noonGameTimeOfDay,
      kit: [
        ...fixtureBase.kit,
        // One loose log beside the pile, for scale.
        pile('log', 1, [-3, -7]),
        // Another fire pit's worth of stones and sticks, with sticks left over to burn, off to the player's right so
        // the line to the pit stays clear.
        pile('rubble_stone', 6, [4, -3], 'stones'),
        pile('rubble_stone', 6, [4, -4], 'more_stones'),
        pile('stick', 6, [4, -5]),
      ],
    }),
  ],
};
