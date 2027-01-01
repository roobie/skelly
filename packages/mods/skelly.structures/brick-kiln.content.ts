import { breakable } from '../../../tools/content/lib/furniture-breach.ts';
import { collide } from '../../../tools/content/lib/furniture-shape.ts';

const clay = '#a86b49';
const scorched = '#6e4632';
const dark = '#17191a';
const stones = ['#77726a', '#8a857c'];
const recovered = [0.5, 0.6, 0.7, 0.8, 0.9, 1];

const box = (position: [number, number, number], size: [number, number, number], color?: string) =>
  color === undefined ? { position, size } : { position, size, color };

/** The footing's stones, open at the front where the firebox is. */
const ring: [number, number][] = [
  [0, 0],
  [1.55, 0],
  [0, 0.52],
  [1.55, 0.52],
  [0, 1.04],
  [1.55, 1.04],
  [0, 1.55],
  [0.52, 1.55],
  [1.03, 1.55],
  [1.55, 1.55],
];

export default {
  furniture: collide(
    breakable([
      {
        // Straight walls with a mouth for the fire under a mouth for the charge, unlike the charcoal kiln's dome.
        id: 'brick_kiln',
        name: 'Brick kiln',
        size: [2, 3, 2],
        color: clay,
        material: 'stone',
        // The mass of what its build recipe takes, not the estimate from its volume.
        massKg: 9.12,
        container: {
          pockets: [
            { name: 'Chamber', grid: [4, 2], handlingSimSeconds: 1 },
            // The logs of a whole firing, dragged in upright, put in flat or both: one of each stands over the other.
            { name: 'Firebox', grid: [9, 7], handlingSimSeconds: 1 },
          ],
        },
        processor: { pocket: 0 },
        heatSource: { level: 2, pocket: 1, fuels: ['wood', 'charcoal'] },
        shape: [
          ...ring.map(([x, z], i) => box([x, 0, z], [0.45, 0.36, 0.45], stones[i % stones.length])),
          box([0.15, 0, 0.15], [1.7, 2.3, 1.7]),
          box([0.1, 0.36, 0.1], [1.8, 0.4, 1.8], scorched),
          // The two mouths at the front, and the square chimney on top.
          box([0.55, 0.05, 0.05], [0.9, 0.55, 0.12], dark),
          box([0.45, 1.15, 0.08], [1.1, 0.8, 0.1], dark),
          box([0.7, 2.3, 0.7], [0.6, 0.55, 0.6]),
          box([0.85, 2.85, 0.85], [0.3, 0.1, 0.3], dark),
        ],
        // Only the stones come back: the clay has set into the walls.
        takeApart: {
          yield: {
            timeGameMinutes: 10,
            skill: 'crafting',
            yields: [{ item: 'rubble_stone', count: 8, fractions: recovered, rounding: 'floor' }],
          },
        },
      },
    ]),
  ),
};
