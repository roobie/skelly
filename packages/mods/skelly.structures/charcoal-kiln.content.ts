import { breakable } from '../../../tools/content/lib/furniture-breach.ts';
import { collide } from '../../../tools/content/lib/furniture-shape.ts';

const clay = '#a86b49';
const dark = '#17191a';
const stones = ['#77726a', '#8a857c'];
const recovered = [0.5, 0.6, 0.7, 0.8, 0.9, 1];

const box = (position: [number, number, number], size: [number, number, number], color?: string) =>
  color === undefined ? { position, size } : { position, size, color };

/** The ring's stones, open at the front where the kiln is lit. */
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
        // A clay dome on a ring of stones: fired once, left to itself, and opened for charcoal.
        id: 'charcoal_kiln',
        name: 'Charcoal kiln',
        size: [2, 2, 2],
        color: clay,
        material: 'stone',
        // The mass of what its build recipe takes, not the estimate from its volume.
        massKg: 7.36,
        // Two logs lying side by side. A taller grid can take the first log flat and leave no room for the second.
        container: { pockets: [{ name: 'Chamber', grid: [8, 3], handlingSimSeconds: 1 }] },
        processor: { pocket: 0 },
        shape: [
          ...ring.map(([x, z], i) => box([x, 0, z], [0.45, 0.36, 0.45], stones[i % stones.length])),
          box([0.15, 0, 0.15], [1.7, 0.9, 1.7]),
          box([0.3, 0.9, 0.3], [1.4, 0.45, 1.4]),
          box([0.55, 1.35, 0.55], [0.9, 0.35, 0.9]),
          // The opening at the front, and the vent on top.
          box([0.65, 0.05, 0.08], [0.7, 0.6, 0.1], dark),
          box([0.8, 1.7, 0.8], [0.4, 0.2, 0.4], dark),
        ],
        // Only the stones come back: the clay has set into the walls.
        takeApart: {
          yield: {
            timeGameMinutes: 5,
            skill: 'crafting',
            yields: [{ item: 'rubble_stone', count: 4, fractions: recovered, rounding: 'floor' }],
          },
        },
      },
    ]),
  ),
};
