import type { Vec3 } from '../../../../tools/content/lib/map-types.ts';
import clayLook from '../skelly.deadvox.scenario.clay-look/layouts.content.ts';

// The clay look's pond and banks with a mason's yard in place of its own; `README.md` beside this file maps it.

const [shore] = clayLook.layouts;
const { lootContext } = shore!;

const palette = {
  '=': 'dirt',
  '.': 'air',
  B: 'brick',
  // An empty kiln, one holding its charge, and logs to build and fire with.
  K: { furniture: 'brick_kiln', facing: 'w' },
  L: { furniture: 'brick_kiln', facing: 'w', items: [{ item: 'clay', count: 4 }] },
  P: { furniture: 'log_pile', facing: 'w' },
};

const size: Vec3 = [8, 5, 20];
/** Where each thing stands, with its palette mark and the cells it takes along x, y and z. */
const pieces: [string, Vec3, Vec3][] = [
  ['K', [2, 1, 1], [2, 3, 2]],
  ['L', [2, 1, 5], [2, 3, 2]],
  ['B', [2, 1, 9], [1, 2, 3]],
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
  templates: [{ id: 'masonry_look_yard', size, lootContext, palette, layers }],
  layouts: [
    {
      ...shore!,
      id: 'masonry_look',
      buildings: [{ ...shore!.buildings[0]!, template: 'masonry_look_yard', grid: 'masonry_look_yard' }],
    },
  ],
};
