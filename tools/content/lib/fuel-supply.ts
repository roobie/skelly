import type { Supply } from './item-presentation.ts';

const bands = [
  { from: 0, scale: 0 },
  { from: 0.01, scale: 0.2 },
  { from: 0.35, scale: 0.5 },
  { from: 0.7, scale: 1 },
];

/** A model's supply that shows a liquid's level by scaling the named fill piece along its height. */
export function fuelSupply(piece: string): Supply {
  return { kind: 'fill', piece, axis: 'y', bands };
}
