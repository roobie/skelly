import { testStartsFromLayouts } from '../../../../tools/content/lib/start-kit.ts';
import site from './layouts-water.json' with { type: 'json' };

const crossing = {
  ...site.layouts[0],
  id: 'water_crossing',
  bounds: { x0: 0, z0: 0, x1: 64, z1: 64 },
  ground: 21,
  terrain: [{ kind: 'basin', centre: [32, 32], radii: [10, 10], depth: 3.5 }],
  water: [
    {
      level: 21,
      polygon: [
        [21, 21],
        [43, 21],
        [43, 43],
        [21, 43],
      ],
      shore: 2,
    },
  ],
  player: { position: [32, 21.5, 42.5], bearing: 0 },
};
const pursuit = {
  ...crossing,
  id: 'water_pursuit',
  // Spawned actors face east; the player faces west, across the water, already in sight.
  player: { position: [42.5, 21.5, 32], bearing: 270 },
  actors: [{ type: 'shambler', position: [21.5, 21.5, 32] }],
};

export default {
  layouts: [crossing, pursuit],
  starts: testStartsFromLayouts(site.layouts),
};
