// The rectangle two cells of a load floor mark out, on floors drawn for one rule each.

import { type CargoFloor, type FloorCell, sizeCargo } from '@skelly/engine/internal/core/cargoSpace.ts';
import { describe, expect, it } from 'vitest';

const CELL = 0.5;
const CLEARANCE = 10;
const key = ([a, b]: FloorCell) => `${a},${b}`;

/** A floor of `width` by `depth` cells, with the `taken` cells holding a part and `under` cells of low room. */
const floorOf = (
  [width, depth]: readonly [number, number],
  {
    taken = [],
    under = [],
    grain,
  }: { taken?: readonly FloorCell[]; under?: readonly (readonly [FloorCell, number])[]; grain?: number } = {},
): CargoFloor => {
  const clearance = new Map<string, number>();
  for (let a = 0; a < width; a++) {
    for (let b = 0; b < depth; b++) {
      clearance.set(key([a, b]), CLEARANCE * CELL);
    }
  }
  const blockers = new Map<string, string>();
  for (const cell of taken) {
    clearance.delete(key(cell));
    blockers.set(key(cell), 'post');
  }
  for (const [cell, cells] of under) {
    clearance.set(key(cell), cells * CELL);
    if (cells < 1) {
      blockers.set(key(cell), 'roof');
    }
  }
  return {
    region: {
      support: 'floor',
      plane: 0,
      face: { normal: 1, tangents: [0, 2] },
      clearance,
      blockers,
      lattice: grain === undefined ? undefined : { origin: [0, 0, 0], grain },
    },
    addon: { requires: 'load_floor', openClearanceCells: CLEARANCE },
    cellMetres: CELL,
  };
};

describe('marking out a cargo space', () => {
  // Posts set alike round the middle cell, one a drag in each direction.
  const notched = floorOf([7, 7], {
    taken: [
      [5, 4],
      [1, 4],
      [1, 2],
      [5, 2],
    ],
  });

  it('stops only the direction a part is in, whichever way the drag goes', () => {
    for (const [dx, dz] of [
      [1, 1],
      [-1, 1],
      [-1, -1],
      [1, -1],
    ] as const) {
      const { cells, low, high, stopped } = sizeCargo(notched, [3, 3], [3 + 2 * dx, 3 + 2 * dz]);
      expect([cells[0], cells[2]]).toEqual([2, 3]);
      expect([low, high]).toEqual([
        [Math.min(3, 3 + dx), Math.min(3, 3 + 2 * dz)],
        [Math.max(3, 3 + dx), Math.max(3, 3 + 2 * dz)],
      ]);
      expect(stopped).toEqual([{ cell: [3 + 2 * dx, 3 + dz], part: 'post' }]);
    }
  });

  it('frees a stopped edge as the drag comes back', () => {
    expect(sizeCargo(notched, [3, 3], [5, 5]).high[0]).toBe(4);
    const back = sizeCargo(notched, [3, 3], [5, 3]);
    expect([back.high[0], back.stopped]).toEqual([5, []]);
  });

  it('takes the height the whole rectangle clears, and stops where less than one cell is left', () => {
    const roofed = floorOf([6, 1], {
      under: [
        [[4, 0], 2],
        [[5, 0], 0.6],
      ],
    });
    const open = sizeCargo(roofed, [2, 0], [3, 0]);
    const edge = sizeCargo(roofed, [2, 0], [5, 0]);
    expect([open.cells[1], edge.cells[1]]).toEqual([CLEARANCE, 2]);
    expect([edge.high[0], edge.stopped]).toEqual([4, [{ cell: [5, 0], part: 'roof' }]]);
  });

  it('takes a level whose drawn top clears, never past the open clearance', () => {
    // Drawn planes 0.3 apart put two cells' top at 0.9, under a roof that leaves less than their nominal 1.
    const drawn = floorOf([1, 1], { under: [[[0, 0], 1.9]], grain: 0.3 });
    expect(sizeCargo(drawn, [0, 0], [0, 0]).cells[1]).toBe(2);
    // Planes so coarse that a level past the open clearance would draw within it.
    const coarse = floorOf([1, 1], { grain: CLEARANCE * CELL });
    expect(sizeCargo(coarse, [0, 0], [0, 0]).cells[1]).toBe(CLEARANCE);
  });

  it('lets the drawn top decide the first cell of height too, and none where there is no floor', () => {
    // One cell's nominal top is 0.5 and its drawn top 0.45, under a roof 0.45 up.
    const low = floorOf([1, 1], { under: [[[0, 0], 0.9]], grain: 0.15 });
    expect(sizeCargo(low, [0, 0], [0, 0]).cells[1]).toBe(1);
    // Planes so coarse that a block is drawn with no height, which must not put one off the floor.
    const coarse = floorOf([1, 1], { grain: 4 * CELL });
    expect(sizeCargo(coarse, [1, 0], [1, 0]).placement).toBeUndefined();
  });

  it('refuses a fixed footprint wider than the floor, however wide it is', () => {
    const huge = [Number.MAX_SAFE_INTEGER, 1] as const;
    expect(sizeCargo(notched, [0, 0], [0, 0], huge).placement).toBeUndefined();
  });

  it('marks a single cell, and nothing from a taken one', () => {
    const one = sizeCargo(notched, [3, 3], [3, 3]);
    expect([one.cells[0], one.cells[2]]).toEqual([1, 1]);
    expect(one.placement?.cargo).toEqual(one.cells);
    const taken = sizeCargo(notched, [5, 4], [3, 3]);
    expect([taken.placement, taken.stopped]).toEqual([undefined, [{ cell: [5, 4], part: 'post' }]]);
  });
});
