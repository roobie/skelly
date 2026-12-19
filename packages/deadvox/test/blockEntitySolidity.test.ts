import { rotatedSize, rotationOf } from '@skelly/engine/internal/core/orientation.ts';
import { BlockEntities, type BlockEntity, CHUNK, type Facing, toChunk, type Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';

const registry = baseRegistry();

// Each kind of piece reaches a different source: a barricade fills `cells`, a door's leaf and a window sit in
// `doorways`, and an open window's swung sash lights cells outside both.
const BARRICADE = 'camp_sandbag_barricade';
const DOOR = 'wood_door';
const WINDOW = 'clear_hinged_window';

/** Every cell of a box, corners included. */
const cellsOf = ([x0, y0, z0]: Vec3, [x1, y1, z1]: Vec3): Vec3[] => {
  const cells: Vec3[] = [];
  for (let x = x0; x <= x1; x++) {
    for (let y = y0; y <= y1; y++) {
      for (let z = z0; z <= z1; z++) {
        cells.push([x, y, z]);
      }
    }
  }
  return cells;
};

/** The full lookups the per-chunk answers stand in for. */
interface FullLookups {
  solidInCell: (x: number, y: number, z: number) => boolean;
  obstructsInCell: (x: number, y: number, z: number) => boolean;
}

/** The cells where the memoised answers differ from the full lookups, which must be none. */
const disagreements = (entities: BlockEntities, low: Vec3, high: Vec3): string[] => {
  const full = entities as unknown as FullLookups;
  return cellsOf(low, high).flatMap((cell) => {
    const found: string[] = [];
    if (entities.isSolid(...cell) !== full.solidInCell(...cell)) {
      found.push(`isSolid ${cell}`);
    }
    // `obstructs` first: it is what rebuilds the window-light cells the full lookup reads.
    if (entities.obstructs(...cell, 'light') !== full.obstructsInCell(...cell)) {
      found.push(`obstructs ${cell}`);
    }
    return found;
  });
};

/** The last cell before a chunk border on an axis, and the first cell past it. */
const BEFORE = CHUNK - 1;
const PAST = CHUNK;
const REACH = 8;

/** Boxes around the border at x and z = CHUNK, and a strip of it along x at the origin side of z. */
const AROUND_BORDER: [Vec3, Vec3] = [
  [CHUNK - REACH, 0, CHUNK - REACH],
  [CHUNK + REACH, 8, CHUNK + REACH],
];
const ALONG_X: [Vec3, Vec3] = [
  [CHUNK - REACH, 0, 0],
  [CHUNK + REACH + 2, 8, 8],
];
const EARLY: [Vec3, Vec3] = [
  [CHUNK - REACH, 0, 0],
  [CHUNK + REACH, 8, 8],
];

const piece = (entities: BlockEntities, type: string, pos: Vec3, facing: Facing = 'n'): BlockEntity =>
  entities.add({ type, pos, size: rotatedSize(registry.furniture.get(type)!.size, rotationOf({ facing })), facing })!;

describe('block entity solidity lookups', () => {
  it('answers as the full lookup after a piece is placed, moved across a chunk border and removed', () => {
    const entities = new BlockEntities(registry);
    expect(disagreements(entities, ...AROUND_BORDER)).toEqual([]);
    const crate = piece(entities, BARRICADE, [BEFORE - 1, 2, 4]);
    expect(entities.isSolid(BEFORE - 1, 2, 4)).toBe(true);
    expect(disagreements(entities, ...EARLY)).toEqual([]);
    for (const x of [BEFORE, PAST, PAST + REACH]) {
      entities.slide(crate, [x, 2, 4]);
      expect(entities.isSolid(x, 2, 4)).toBe(true);
      expect(entities.isSolid(BEFORE - 1, 2, 4)).toBe(false);
      expect(disagreements(entities, ...ALONG_X)).toEqual([]);
    }
    entities.remove(crate);
    expect(entities.isSolid(PAST + REACH, 2, 4)).toBe(false);
    expect(disagreements(entities, ...ALONG_X)).toEqual([]);
  });

  it('answers as the full lookup for a door shut, open with nothing in its doorway, and barricaded open', () => {
    const entities = new BlockEntities(registry);
    const door = piece(entities, DOOR, [BEFORE, 2, 4]);
    expect(entities.isSolid(BEFORE, 2, 4)).toBe(true);
    expect(entities.obstructs(BEFORE, 2, 4, 'light')).toBe(true);
    expect(entities.setOpen(door, true)).toBeUndefined();
    expect(entities.isSolid(BEFORE, 2, 4)).toBe(false);
    expect(disagreements(entities, ...EARLY)).toEqual([]);
    const barricade = piece(entities, BARRICADE, [BEFORE - 1, 2, 4]);
    expect(entities.isSolid(BEFORE, 2, 4)).toBe(true);
    expect(disagreements(entities, ...EARLY)).toEqual([]);
    entities.remove(barricade);
    expect(entities.setOpen(door, false)).toBeUndefined();
    expect(entities.isSolid(BEFORE, 2, 4)).toBe(true);
    expect(disagreements(entities, ...EARLY)).toEqual([]);
  });

  it('answers as the full lookup from a window whose light-blocking cells lie in a chunk with no other piece', () => {
    const entities = new BlockEntities(registry);
    // The first ask builds the window-light cells of a world with no window; adding one must rebuild them.
    expect(disagreements(entities, ...AROUND_BORDER)).toEqual([]);
    const window = piece(entities, WINDOW, [CHUNK - 5, 2, BEFORE]);
    const lit = (): Vec3[] =>
      cellsOf(...AROUND_BORDER).filter(
        (cell) => entities.obstructs(...cell, 'light') && toChunk(cell[2]) !== toChunk(window.pos[2]),
      );
    expect(disagreements(entities, ...AROUND_BORDER)).toEqual([]);
    // A north-facing window opens from its inside, to the south, and its swung sash then reaches into the next chunk.
    const inside: Vec3 = [window.pos[0] + 2, window.pos[1] + 1, window.pos[2] + 2.5];
    expect(entities.operateWindow(window, 'unlatch', inside, [])).toBeUndefined();
    expect(entities.operateWindow(window, 'open', inside, [])).toBeUndefined();
    expect(lit().length).toBeGreaterThan(0);
    expect(disagreements(entities, ...AROUND_BORDER)).toEqual([]);
    entities.remove(window);
    expect(lit()).toEqual([]);
    expect(disagreements(entities, ...AROUND_BORDER)).toEqual([]);
  });

  it('answers as the full lookup once the pieces are restored from a save', () => {
    const entities = new BlockEntities(registry);
    piece(entities, BARRICADE, [BEFORE, 2, 4]);
    piece(entities, DOOR, [4, 2, BEFORE]);
    piece(entities, WINDOW, [CHUNK - 5, 2, CHUNK + REACH]);
    const restored = new BlockEntities(registry);
    piece(restored, BARRICADE, [4, 2, 4]);
    expect(restored.isSolid(4, 2, 4)).toBe(true);
    restored.restoreState(entities.snapshotState());
    expect(restored.isSolid(BEFORE, 2, 4)).toBe(true);
    expect(disagreements(restored, ...AROUND_BORDER)).toEqual([]);
    expect(disagreements(restored, [0, 0, 0], [8, 8, CHUNK + REACH])).toEqual([]);
  });
});
