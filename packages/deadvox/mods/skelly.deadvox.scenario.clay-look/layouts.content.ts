import type { Vec3 } from '../../../../tools/content/lib/map-types.ts';
import persistent from '../../../../tools/content/lib/persistent-attempt-policy.json' with { type: 'json' };

// A pond in wetland with a dry yard east of it; `README.md` beside this file maps it. The banks are the wetland
// cover's own: nothing here places one.

const lootContext = { usage: ['Residential'], tier: 'Tier1' };

const palette = {
  '=': 'dirt',
  '.': 'air',
  // The log pile, an empty kiln, one holding its charge and one to fire, and a stove with charcoal in it.
  P: { furniture: 'log_pile', facing: 'w' },
  K: { furniture: 'charcoal_kiln', facing: 'w' },
  L: { furniture: 'charcoal_kiln', facing: 'w', items: [{ item: 'log', count: 2 }] },
  S: { furniture: 'wood_stove', facing: 'w', items: [{ item: 'charcoal', count: 2 }] },
};

const size: Vec3 = [8, 5, 20];
/** Where each piece stands, with its palette mark and the cells it takes along x, y and z. */
const pieces: [string, Vec3, Vec3][] = [
  ['K', [2, 1, 1], [2, 2, 2]],
  ['L', [2, 1, 5], [2, 2, 2]],
  ['L', [2, 1, 9], [2, 2, 2]],
  ['S', [2, 1, 13], [2, 3, 2]],
  ['P', [5, 1, 16], [2, 3, 3]],
];
const layers = Array.from(new Array(size[1]).keys(), (y) =>
  Array.from(new Array(size[2]).keys(), (z) =>
    Array.from(new Array(size[0]).keys(), (x) => {
      if (y === 0) {
        return '=';
      }
      const standing = pieces.find(([, from, cells]) =>
        [x, y, z].every((at, axis) => at >= from[axis]! && at < from[axis]! + cells[axis]!),
      );
      return standing ? standing[0] : '.';
    }).join(''),
  ),
);

export default {
  templates: [{ id: 'clay_look_yard', size, lootContext, palette, layers }],
  layouts: [
    {
      id: 'clay_look',
      demo: true,
      lootContext,
      attemptPolicy: persistent,
      bounds: { x0: 0, z0: 0, x1: 64, z1: 64 },
      ground: 21,
      terrain: [{ kind: 'basin', centre: [14, 32], radii: [12, 14], depth: 2 }],
      water: [
        {
          level: 21,
          polygon: [
            [2, 32],
            [14, 18],
            [26, 32],
            [14, 46],
          ],
          shore: 1.5,
        },
      ],
      woodlands: [
        {
          profile: 'wetland',
          polygon: [
            [4, 8],
            [40, 8],
            [40, 56],
            [4, 56],
          ],
        },
      ],
      buildings: [{ template: 'clay_look_yard', grid: 'clay_look_yard', position: [33, 21, 27], rotation: 0 }],
      tracks: [],
      actors: [],
      player: { position: [30.25, 21.5, 32.25], bearing: 270 },
    },
  ],
};
