import type { Vec3 } from '@skelly/engine/internal/core/coords.ts';
import { createSupport, SupportState, type SupportView } from '@skelly/engine/internal/core/structureSupport.ts';
import { World } from '@skelly/engine/internal/core/world.ts';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { fixtureBlockMaterial } from './blockMaterialFixture.ts';

const registry = baseRegistry();
const fixtureBlock = (id: string, span: number, crumblesUnderLoad = false): number => {
  const material = `support_fixture_${id}`;
  registry.blockMaterials.set(material, { ...fixtureBlockMaterial(id), id: material, span, crumblesUnderLoad });
  registry.blockIds.set(id, registry.blocks.length);
  registry.blocks.push({ id, name: id, material, solid: true, color: '#888888' });
  return registry.blockIds.get(id)!;
};
const GROUND = fixtureBlock('support_fixture_ground', 0);
const BEAM = fixtureBlock('support_fixture_beam', 2);
const POST = fixtureBlock('support_fixture_post', 0);
const OVERRIDE = fixtureBlock('support_fixture_override', 2);
const FALLBACK = fixtureBlock('support_fixture_fallback', 2);
const ZERO = fixtureBlock('support_fixture_zero', 2);
registry.blocks[OVERRIDE]!.loadPath = { kind: 'beam', axis: 'x', span: 3 };
registry.blocks[FALLBACK]!.loadPath = { kind: 'beam', axis: 'x' };
registry.blocks[ZERO]!.loadPath = { kind: 'beam', axis: 'x', span: 0 };
const STRUT = fixtureBlock('support_fixture_strut', 0);
const REVERSED = fixtureBlock('support_fixture_reversed', 0);
const OFFCUT = 'support_fixture_offcut';
registry.items.set(OFFCUT, {
  id: OFFCUT,
  name: OFFCUT,
  category: 'material',
  size: [1, 1],
  weight: 1,
  workInProgress: false,
});
for (const [id, rise, bearing] of [
  [STRUT, '+x', '-x'],
  [REVERSED, '-x', '+x'],
] as const) {
  Object.assign(registry.blocks[id]!, {
    loadPath: { kind: 'strut', bearing },
    strut: { rise, widthBlocks: 0.2 },
    opaque: false,
    fallsTo: { yields: [{ item: OFFCUT, count: 1 }] },
  });
}
const CHAR = fixtureBlock('support_fixture_char', 0, true);

/** Ground fills y <= 0 and every ground block is natural; every other cell is what the case sets. */
const world = (cells: readonly (readonly [Vec3, number])[], blockSize = 1) => {
  const placed = new Map(cells.map(([cell, id]) => [cell.join(','), id]));
  const block = (x: number, y: number, z: number) => placed.get(`${x},${y},${z}`) ?? (y <= 0 ? GROUND : 0);
  const view: SupportView = { blockSize, minY: -4, maxY: 16, block, natural: (x, y, z) => block(x, y, z) === GROUND };
  return createSupport(registry, view);
};
const column = (x: number, height: number, id = POST): [Vec3, number][] =>
  Array.from({ length: height }, (_, at) => [[x, at + 1, 0], id]);

describe('structure support', () => {
  it('uses a beam override, including zero, and otherwise falls back to its material clear span', () => {
    const run = (id: number, length: number): [Vec3, number][] => [
      ...column(0, 3),
      ...column(length + 1, 3),
      ...Array.from({ length }, (_, x): [Vec3, number] => [[x + 1, 3, 0], id]),
    ];
    expect(world(run(OVERRIDE, 3)).holds([3, 3, 0])).toBe(true);
    expect(world(run(FALLBACK, 3)).holds([2, 3, 0])).toBe(false);
    expect(world(run(FALLBACK, 2)).holds([2, 3, 0])).toBe(true);
    expect(world(run(ZERO, 1)).holds([1, 3, 0])).toBe(false);
  });
  it('converts authored metre reach through block size, rounding down to whole cells', () => {
    const cells: [Vec3, number][] = [
      ...column(0, 3),
      ...Array.from({ length: 5 }, (_, x): [Vec3, number] => [[x + 1, 3, 0], BEAM]),
    ];
    expect(world(cells, 0.5).holds([4, 3, 0])).toBe(true);
    expect(world(cells, 0.5).holds([5, 3, 0])).toBe(false);
    expect(world(cells, 0.75).holds([2, 3, 0])).toBe(true);
    expect(world(cells, 0.75).holds([3, 3, 0])).toBe(false);
  });
  it('carries a beam through a held diagonal foot, but not a floating or reversed strut', () => {
    const cells: [Vec3, number][] = [...column(0, 2), [[1, 3, 0], STRUT], [[1, 4, 0], BEAM]];
    const held = world(cells);
    expect(held.holds([1, 4, 0])).toBe(true);
    expect(held.holds([1, 3, 0])).toBe(true);
    const reversed = world([...column(0, 2), [[1, 3, 0], REVERSED], [[1, 4, 0], BEAM]]);
    expect(reversed.holds([1, 3, 0])).toBe(false);
    expect(reversed.holds([1, 4, 0])).toBe(false);
    const floating = world(cells.slice(1));
    expect(floating.holds([1, 3, 0])).toBe(false);
    expect(floating.holds([1, 4, 0])).toBe(false);
  });
  it('holds a column standing on natural ground and drops one whose foot is gone', () => {
    expect(world(column(0, 3)).holds([0, 3, 0])).toBe(true);
    expect(world(column(0, 3).slice(1)).holds([0, 3, 0])).toBe(false);
  });

  it('holds a sideways run as far as the cell’s own span reaches a standing cell, and no further', () => {
    const beams = (length: number, id = BEAM): [Vec3, number][] =>
      Array.from({ length }, (_, at) => [[at + 1, 3, 0], id]);
    const support = world([...column(0, 3), ...beams(3)]);
    expect(support.holds([2, 3, 0])).toBe(true);
    // Held beams don't anchor further beams, so spans never chain into an endless cantilever.
    expect(support.holds([3, 3, 0])).toBe(false);
    // Reach is the far cell's own span, not the post's: a zero-span cell hangs from nothing.
    expect(world([...column(0, 3), ...beams(1, POST)]).holds([1, 3, 0])).toBe(false);
  });

  it('holds a corner through a two-step bend even when the intermediate cell has no span', () => {
    const support = world([...column(0, 3), [[1, 3, 0], POST], [[1, 3, 1], BEAM]]);
    expect(support.holds([1, 3, 1])).toBe(true);
  });

  it('rejects a bent path one step beyond the querying cell’s span', () => {
    const support = world([...column(0, 3), [[1, 3, 0], BEAM], [[1, 3, 1], BEAM], [[2, 3, 1], BEAM]]);
    expect(support.holds([1, 3, 1])).toBe(true);
    expect(support.holds([2, 3, 1])).toBe(false);
  });

  it('does not end a bent run at a merely sideways-held cell', () => {
    const support = world([
      ...column(0, 3),
      [[1, 3, 0], BEAM],
      [[2, 3, 0], BEAM],
      [[2, 3, 1], BEAM],
      [[3, 3, 1], BEAM],
    ]);
    expect(support.holds([2, 3, 0])).toBe(true);
    expect(support.holds([3, 3, 1])).toBe(false);
  });

  it('lets natural ground beside a cell hold it sideways', () => {
    expect(world([...column(0, 3, GROUND), [[1, 3, 0], BEAM]]).holds([1, 3, 0])).toBe(true);
  });

  it.each(['above', 'beside', 'through'] as const)('gives no support %s a crumbling cell', (direction) => {
    const cells: [Vec3, number][] = [...column(0, 2), [[0, 3, 0], CHAR]];
    let load: Vec3;
    if (direction === 'above') {
      load = [0, 4, 0];
    } else if (direction === 'beside') {
      load = [1, 3, 0];
    } else {
      cells.push([[0, 3, 0], POST], [[1, 3, 0], CHAR]);
      load = [2, 3, 0];
    }
    cells.push([load, BEAM]);
    expect(world(cells).holds(load)).toBe(false);
  });

  it('holds a cell on any held solid cell, whatever its material', () => {
    expect(world([...column(0, 1), [[0, 2, 0], BEAM], [[0, 3, 0], POST]]).holds([0, 3, 0])).toBe(true);
  });
});

describe('cells lost at once', () => {
  it('queues for judgement what losing them one at a time queues, in the same order', () => {
    const together = new SupportState(new World());
    const apart = new SupportState(new World());
    // A body with cells beside, above and apart from one another, and one named twice.
    const cells: Vec3[] = [
      [-1, 5, 3],
      [0, 5, 3],
      [1, 5, 3],
      [0, 6, 3],
      [0, 4, 3],
      [6, 4, -2],
      [0, 5, 3],
    ];
    together.lostTogether(registry, cells, 0.5);
    for (const cell of cells) {
      apart.lost(registry, cell, 0.5);
    }
    expect(together.cascading).toBe(true);
    expect(together.snapshotState()).toEqual(apart.snapshotState());
  });
});
