import type { Vec3 } from '../../../../tools/content/lib/map-types.ts';
import { day, fixture, fixtureBase, notSiteDefault } from '../../../../tools/content/lib/start-kit.ts';

// The masonry look; see `README.md` beside this file.

/** A stack lying on the flat ground, by its block. */
const pile = (id: string, item: string, count: number, [x, z]: readonly [number, number]) => {
  const pos: Vec3 = [x, 43, z];
  return { id, item, count, destination: { kind: 'pile' as const, pos } };
};

export default {
  starts: [
    notSiteDefault(
      fixture({
        id: 'masonrylook',
        site: 'masonry_look',
        seed: 1,
        startTimeGameTimeOfDay: day.noonGameTimeOfDay,
        // The middle of the brick wall, cracked; one repair reaches the ceiling.
        blockDamage: [{ cell: [68, 43, 64], damage: 150 }],
        kit: [
          ...fixtureBase.kit,
          pile('drill', 'fire_drill', 1, [62, 61]),
          pile('stones', 'rubble_stone', 8, [62, 62]),
          // Enough for mortar, one kiln and a second jar.
          pile('clay', 'clay', 6, [62, 63]),
          pile('more_clay', 'clay', 4, [62, 64]),
          pile('jar', 'clay_jar', 1, [62, 65]),
          pile('logs', 'log', 3, [62, 66]),
          // Beside the wall, to lay one cell and repair another without a firing.
          pile('bricks', 'fired_brick', 4, [65, 64]),
          pile('mortar', 'clay_mortar', 2, [65, 65]),
        ],
      }),
    ),
  ],
};
