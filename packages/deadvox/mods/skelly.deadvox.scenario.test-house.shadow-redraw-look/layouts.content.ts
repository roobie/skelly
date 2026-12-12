import type { Vec3 } from '../../../../tools/content/lib/map-types.ts';
import house from '../skelly.deadvox.scenario.test-house/layouts-test-house.json' with { type: 'json' };

const [layout] = house.layouts;
if (!layout) {
  throw new Error('Missing test house layout');
}
const position: Vec3 = [-20, 20.5, 9];
const blockSize = 0.5;
const origin = (axis: 0 | 1 | 2) => Math.floor(position[axis] / blockSize);
const ranks = 2;
const files = 5;
const wall = { from: 5, to: 22 };
const size: Vec3 = [wall.to + 2, 6, 2 * files + 2];

// The brick is too low to hide the player and too close under its roof to climb over, so the horde must break it.
// The fence is metal, so no blow marks it, and it blocks no sight, so it keeps the horde both alerted and contained.
// The horde funnels through the first hole, so the brick runs deep enough to keep the front of it breaking cells.
function cell(x: number, y: number, z: number) {
  if (y === 0) {
    return 'k';
  }
  if (x === 0 || x === size[0] - 1 || z === 0 || z === size[2] - 1) {
    return 'f';
  }
  if (x >= wall.from && y <= 2) {
    return 'm';
  }
  return x >= wall.from && y === size[1] - 1 ? 'f' : '.';
}

const indices = (length: number) => Array.from({ length }, (_, i) => i);
const xs = indices(size[0]);
const ys = indices(size[1]);
const zs = indices(size[2]);
// The brick, in world blocks, for the start to ship damaged.
export const wallCells: Vec3[] = [];
for (const x of xs) {
  for (const y of ys) {
    for (const z of zs) {
      if (cell(x, y, z) === 'm') {
        wallCells.push([origin(0) + x, origin(1) + y, origin(2) + z]);
      }
    }
  }
}

const template = 'test_house_shadow_redraw';
export const site = 'testHouseShadowRedrawLook';
export default {
  templates: [
    {
      id: template,
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      size,
      palette: { '.': 'air', k: 'concrete', f: 'chain_link', m: 'brick' },
      layers: ys.map((y) => zs.map((z) => xs.map((x) => cell(x, y, z)).join(''))),
    },
  ],
  layouts: [
    {
      ...layout,
      id: site,
      buildings: [...layout.buildings, { template, position, rotation: 0 }],
      actors: indices(ranks).flatMap((rank) =>
        indices(files).map((file) => ({
          type: 'brute_shambler',
          position: [
            position[0] + blockSize * (2 + 2 * rank),
            position[1] + blockSize,
            position[2] + blockSize * (2 + 2 * file),
          ],
          chance: 1,
        })),
      ),
      player: {
        position: [
          position[0] + size[0] * blockSize + 4,
          position[1] + blockSize,
          position[2] + (size[2] * blockSize) / 2,
        ],
        bearing: 270,
      },
      showroom: { ...layout.showroom, slots: [] },
    },
  ],
};
