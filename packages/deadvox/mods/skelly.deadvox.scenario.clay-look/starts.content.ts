import type { Vec3 } from '../../../../tools/content/lib/map-types.ts';
import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// The clay look; see `README.md` beside this file.

/** A stack lying on the flat ground, by its block. */
const pile = (id: string, item: string, count: number, [x, z]: readonly [number, number]) => {
  const pos: Vec3 = [x, 43, z];
  return { id, item, count, destination: { kind: 'pile' as const, pos } };
};

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'claylook',
        site: 'clay_look',
        seed: 1,
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        kit: [
          ...fixtureBase.kit,
          pile('drill', 'fire_drill', 1, [62, 62]),
          pile('stones', 'rubble_stone', 8, [62, 63]),
          pile('sticks', 'stick', 6, [62, 65]),
          pile('logs', 'log', 2, [62, 66]),
          // Lies on a bank, which can be dug once it is moved.
          pile('obstruction', 'rubble_stone', 4, [58, 66]),
        ],
      }),
    ),
  ],
};
