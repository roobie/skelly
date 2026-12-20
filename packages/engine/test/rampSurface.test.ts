import { describe, expect, it } from 'vitest';
import { buildRegistry } from '../src/core/content.ts';
import { CHUNK } from '../src/core/coords.ts';
import {
  playerWork,
  type RampBox,
  type RampCell,
  type RampField,
  type RampRead,
  rampCellAt,
  rampField,
  rampRayShape,
  surfaceHeightAt,
} from '../src/core/rampSurface.ts';
import { faceCell, raycast } from '../src/core/raycast.ts';
import { MESH_REACH, World } from '../src/core/world.ts';

const [AIR, SOFT, SHORT, HARD, WATER, TIDY, SOFT_TWIN, TIDY_TWIN] = [0, 1, 2, 3, 4, 5, 6, 7];
/**
 * Fixture blocks: soft ground eases over the longest run, short ground over a few cells, hard ground not at all, and
 * tidy paving as far as soft ground but takes slopes only from its own block.
 */
const blocks: RampRead['blocks'] = [
  { solid: false },
  { solid: true, rampLength: MESH_REACH, slopesFrom: 'any' },
  { solid: true, rampLength: 3, slopesFrom: 'any' },
  { solid: true },
  { solid: false },
  { solid: true, rampLength: MESH_REACH, slopesFrom: 'own' },
  // The same walking as soft ground and as tidy paving, under another id: what a cover mix lays among its class ground.
  { solid: true, rampLength: MESH_REACH, slopesFrom: 'any' },
  { solid: true, rampLength: MESH_REACH, slopesFrom: 'own' },
];

/** Terrain whose column at (x, z) is `stack(x, z)` from row 0 up, solid below row 0. */
const terrain = (stack: (x: number, z: number) => readonly number[]): RampRead => ({
  blocks,
  blockAt: (x, y, z) => (y < 0 ? SOFT : (stack(x, z)[y] ?? AIR)),
  hard: () => false,
});

/** Ground in row 0, with `bank` stacked on it where x < 0. */
const bankedGround = (ground: number, bank: readonly number[]) => terrain((x) => (x < 0 ? [SOFT, ...bank] : [ground]));

/** Soft ground in row 0 below a soft bank at x < 0, with `column` standing at x = `at` instead. */
const bankWithColumn = (at: number, column: readonly number[]) =>
  terrain((x) => {
    if (x === at) {
      return column;
    }
    return x < 0 ? [SOFT, SOFT] : [SOFT];
  });

const box = (x0: number, x1: number, z0: number, z1: number): RampBox => ({ min: [x0, 0, z0], max: [x1, 1, z1] });

const [TERRACE, VERGE] = [12, 4];
/** What stands on a terrace in the row z = 9, by x: short ground, and a pillar too high to ease. */
const STANDING: Record<number, readonly number[]> = { [CHUNK + 2]: [SHORT], [CHUNK - 3]: [SOFT, SOFT] };

/**
 * Soft terraces that climb a block every `TERRACE` cells of x between hard verges `VERGE` wide along z, so each level's
 * eased ground is a band well inside a window over them, with a hard patch on each.
 */
const terraces = terrain((x, z) => {
  if (z < VERGE || z >= CHUNK - VERGE) {
    return [HARD];
  }
  const top = x % TERRACE === 5 && z > CHUNK / 2 ? HARD : SOFT;
  const ground = [...new Array<number>(Math.max(0, Math.floor(x / TERRACE))).fill(SOFT), top];
  return z === 9 ? [...ground, ...(STANDING[x] ?? [])] : ground;
});

/** The ramp cells of each level of `window`, each asked of the field `fieldAt` gives for its x. */
const cellsByLevel = (fieldAt: (x: number) => RampField, { min, max }: RampBox): RampCell[][] => {
  const [[x0, y0, z0], [x1, y1, z1]] = [min, max];
  const levels: RampCell[][] = [];
  for (let y = y0; y < y1; y++) {
    const cells: RampCell[] = [];
    for (let x = x0; x < x1; x++) {
      for (let z = z0; z < z1; z++) {
        const cell = rampCellAt(fieldAt(x), x, y, z);
        if (cell) {
          cells.push(cell);
        }
      }
    }
    levels.push(cells);
  }
  return levels;
};

describe('ramp surface', () => {
  it('builds the same cells per chunk as over the whole window across a chunk border', () => {
    const window = (x0: number, x1: number): RampBox => ({
      min: [x0, 0, 0],
      max: [x1, Math.ceil((2 * CHUNK) / TERRACE), CHUNK],
    });
    const whole = rampField(terraces, window(0, 2 * CHUNK));
    const halves = [rampField(terraces, window(0, CHUNK)), rampField(terraces, window(CHUNK, 2 * CHUNK))] as const;
    const cells = cellsByLevel(() => whole, whole.box);
    expect(cellsByLevel((x) => halves[x < CHUNK ? 0 : 1], whole.box)).toEqual(cells);
    // One terrace's run crosses the border.
    expect(rampCellAt(whole, CHUNK, Math.floor(CHUNK / TERRACE), CHUNK / 2)).toBeDefined();
    // Every terrace but the highest is eased up to the next, from verge to verge, and by no more than its own band.
    for (const [y, level] of cells.slice(0, -1).entries()) {
      const [x, z] = [level.map((cell) => cell.x), level.map((cell) => cell.z)];
      expect(Math.min(...x), `level ${y}`).toBeGreaterThanOrEqual(y * TERRACE);
      expect(Math.max(...x), `level ${y}`).toBe((y + 1) * TERRACE - 1);
      expect([Math.min(...z), Math.max(...z)], `level ${y}`).toEqual([VERGE, CHUNK - VERGE - 1]);
    }
  });

  it('lays no slope from a soft verge over hard ground one block below it', () => {
    const window = box(0, MESH_REACH, 0, 4);
    const soft = rampField(bankedGround(SOFT, [SOFT]), window);
    expect(surfaceHeightAt(soft, 0.5, 0, 1.5)).toBeGreaterThan(1);
    const hard = rampField(bankedGround(HARD, [SOFT]), window);
    expect(hard.cells.length).toBe(0);
    expect(surfaceHeightAt(hard, 0.5, 0, 1.5)).toBe(1);
  });

  it('lays no slope from a soft verge onto tidy paving, which still eases its own rises', () => {
    const window = box(0, MESH_REACH, 0, 4);
    expect(rampField(bankedGround(TIDY, [SOFT]), window).cells.length).toBe(0);
    expect(surfaceHeightAt(rampField(bankedGround(TIDY, [TIDY]), window), 0.5, 0, 1.5)).toBeGreaterThan(1);
  });

  it('keeps the corners tidy paving shares with soft ground at the paving, so the verge slope beside it opens no crack', () => {
    // Soft ground for z < 2 and tidy paving beyond, below a soft bank at x < 0.
    const read = terrain((x, z) => {
      if (x < 0) {
        return [SOFT, SOFT];
      }
      return [z < 2 ? SOFT : TIDY];
    });
    const field = rampField(read, box(0, MESH_REACH, 0, 4));
    expect(rampCellAt(field, 0, 0, 0)).toBeDefined();
    expect(rampCellAt(field, 0, 0, 2)).toBeUndefined();
    // The soft cell beside the paving keeps its corners on the shared edge, z = 2, at the paving's top.
    expect(rampCellAt(field, 0, 0, 1)?.rises.filter((_, corner) => (corner & 1) === 1)).toEqual([0, 0]);
  });

  describe('ground laid among ground of the same walking under another id', () => {
    const window = box(0, MESH_REACH, 0, 4);
    const checker = (ground: number, twin: number) => (x: number, z: number) => ((x + z) % 2 === 0 ? ground : twin);
    const eased = (bank: number, ground: (x: number, z: number) => number) =>
      rampField(
        terrain((x, z) => (x < 0 ? [bank, bank] : [ground(x, z)])),
        window,
      ).cells;

    it('eases the same cells when slopes come from any block, so a cover mix never moves where ground walks', () => {
      const cells = eased(SOFT, () => SOFT);
      expect(cells.length).toBeGreaterThan(0);
      expect(eased(SOFT, checker(SOFT, SOFT_TWIN))).toEqual(cells);
    });

    it('loses cells where slopes come only from the block itself, which is why a mix may not swap such ground', () => {
      const cells = eased(TIDY, () => TIDY);
      expect(cells.length).toBeGreaterThan(0);
      expect(eased(TIDY, checker(TIDY, TIDY_TWIN)).length).toBeLessThan(cells.length);
    });
  });

  it('lays no slope in a cell a liquid fills', () => {
    const window = box(0, MESH_REACH, 0, 4);
    expect(rampCellAt(rampField(bankWithColumn(0, [SOFT, AIR]), window), 0, 0, 1)).toBeDefined();
    expect(rampCellAt(rampField(bankWithColumn(0, [SOFT, WATER]), window), 0, 0, 1)).toBeUndefined();
  });

  it('blends a cell toward the raised block that lifts it most, not the nearest', () => {
    // A short-length rise two columns over lifts the cell's middle less than the long-length bank four columns back.
    const field = rampField(bankWithColumn(5, [SOFT, SHORT]), box(0, MESH_REACH, 0, 4));
    expect(rampCellAt(field, 3, 0, 1)?.raised).toBe(SOFT);
  });

  it('keeps a rise of two blocks a wall', () => {
    const window = box(0, MESH_REACH, 0, 4);
    expect(rampField(bankedGround(SOFT, [SOFT]), window).cells.length).toBeGreaterThan(0);
    expect(rampField(bankedGround(SOFT, [SOFT, SOFT]), window).cells.length).toBe(0);
  });

  it('keeps every corner a slope shares with unsloped ground at that ground, so no crack opens at its edge', () => {
    // Soft ground for z < 3 and short ground beyond, with a hard cell at the slope's foot, below a soft bank at x < 0.
    const read = terrain((x, z) => {
      if (x < 0) {
        return [SOFT, SOFT];
      }
      if (x === 0 && z === 1) {
        return [HARD];
      }
      return [z < 3 ? SOFT : SHORT];
    });
    const [width, depth] = [MESH_REACH + 2, 6];
    const field = rampField(read, box(0, width, 0, depth));
    // Slopes border the hard cell where it meets the bank, and the short ground's slope ends within its own length
    // while the soft ground's runs on.
    expect(rampCellAt(field, 0, 0, 0)).toBeDefined();
    expect(rampCellAt(field, 0, 0, 2)).toBeDefined();
    expect(rampCellAt(field, 3, 0, 5)).toBeUndefined();
    expect(rampCellAt(field, 2, 0, 4)).toBeDefined();
    const unsloped = (x: number, z: number) =>
      x >= 0 && x < width && z >= 0 && z < depth && rampCellAt(field, x, 0, z) === undefined;
    for (let x = 0; x < width; x++) {
      for (let z = 0; z < depth; z++) {
        const rises = rampCellAt(field, x, 0, z)?.rises ?? [];
        rises.forEach((rise, corner) => {
          const [cx, cz] = [x + (corner >> 1), z + (corner & 1)];
          if ([cx - 1, cx].some((ox) => [cz - 1, cz].some((oz) => unsloped(ox, oz)))) {
            expect(rise, `corner ${cx}, ${cz}`).toBe(0);
          }
        });
      }
    }
  });

  describe('rays', () => {
    const field = rampField(bankedGround(SOFT, [SOFT]), box(0, MESH_REACH, 0, 4));
    const shapes = (cx: number, cy: number, cz: number) => {
      const cell = rampCellAt(field, cx, cy - 1, cz);
      return cell ? rampRayShape(cell) : cy < 1;
    };

    it('meets a ray at the height the field gives, on the ground block', () => {
      const [x, z] = [1.3, 2.6];
      const hit = raycast([x, 3, z], [0, -1, 0], 5, shapes);
      expect(hit?.block).toEqual([1, 0, 2]);
      expect(3 - hit!.distance).toBeCloseTo(surfaceHeightAt(field, x, 0, z), 9);
    });

    it('lets a ray that starts under a slope pass through it, so a grenade resting in it throws fragments clear', () => {
      const inside: [number, number, number] = [1.3, 1.2, 2.6];
      expect(inside[1]).toBeLessThan(surfaceHeightAt(field, inside[0], 0, inside[2]));
      expect(raycast(inside, [0, 1, 0], 5, shapes)).toBeUndefined();
      expect(raycast(inside, [0, -1, 0], 5, shapes)).toMatchObject({ block: [1, 0, 2], distance: expect.closeTo(0.2) });
    });

    it('places against a slope side beside the cell the slope fills, and against its top in that cell', () => {
      // The field ends at z = 4, so the slopes in row z = 3 show their side there.
      const side = raycast([1.3, 1.2, 6], [0, 0, -1], 5, shapes);
      expect(side?.block).toEqual([1, 0, 3]);
      expect(faceCell(side!)).toEqual([1, 1, 4]);
      expect(faceCell(raycast([1.3, 3, 2.6], [0, -1, 0], 5, shapes)!)).toEqual([1, 1, 2]);
    });
  });
});

describe('player work under ramps', () => {
  /** A world of soft ground two rows deep, its top in row 0, well past the reach of any field around the origin. */
  const softWorld = (): World => {
    const world = new World();
    for (let x = -2 * MESH_REACH; x < 2 * MESH_REACH; x++) {
      for (let z = -2 * MESH_REACH; z < 2 * MESH_REACH; z++) {
        world.setBlock(x, -1, z, SOFT);
        world.setBlock(x, 0, z, SOFT);
      }
    }
    return world;
  };
  const worldRead = (world: World): RampRead => ({
    blocks,
    blockAt: (x, y, z) => world.getBlock(x, y, z),
    hard: playerWork(world),
  });
  const rows = (y0: number, y1: number): RampBox => ({ min: [0, y0, 0], max: [3, y1, 3] });

  it('keeps the edges of a pit the player dug, while the same pit blasted eases', () => {
    const pitFloor = (dug: boolean) => {
      const world = softWorld();
      if (dug) {
        world.dig(1, 0, 1);
      } else {
        world.setBlock(1, 0, 1, AIR);
      }
      return rampCellAt(rampField(worldRead(world), rows(-1, 0)), 1, -1, 1);
    };
    expect(pitFloor(false)).toBeDefined();
    expect(pitFloor(true)).toBeUndefined();
  });

  it('grows no cone around a block the player placed on soft ground', () => {
    const coned = (placed: boolean) => {
      const world = softWorld();
      world.setBlock(1, 1, 1, SOFT);
      if (placed) {
        world.support.markPlaced([1, 1, 1]);
      }
      return rampField(worldRead(world), rows(0, 1)).cells.length;
    };
    expect(coned(false)).toBeGreaterThan(0);
    expect(coned(true)).toBe(0);
  });

  it('ends a dug mark at any later change of its cell', () => {
    const world = softWorld();
    world.dig(1, 0, 1);
    world.setBlock(1, 0, 1, SOFT);
    expect(world.dug.has(1, 0, 1)).toBe(false);
  });
});

describe('ramp length content', () => {
  it('refuses a length past the mesh border and a ramp on a block that is not plain solid ground', () => {
    const block = (id: string, extra: object) => ({ id, material: 'fixture', name: id, color: '#808080', ...extra });
    const { issues } = buildRegistry([
      {
        source: 'fixture',
        data: {
          blocks: [
            block('fixture_reach', { solid: true, rampLength: MESH_REACH }),
            block('fixture_long', { solid: true, rampLength: MESH_REACH + 1 }),
            block('fixture_strut', {
              solid: true,
              opaque: false,
              strut: { rise: '+x', widthBlocks: 0.2 },
              rampLength: 1,
            }),
            block('fixture_water', {
              solid: false,
              liquid: {
                pace: [0.8, 0.6, 0.4],
                verticalMetresPerSimSecond: 1,
                eyeClearanceMetres: 0.2,
                surface: { shelf: { brightness: 1.2, pattern: 'rough' }, deep: { brightness: 0.6, pattern: 'none' } },
              },
              rampLength: 1,
            }),
          ],
        },
      },
    ]);
    expect(issues.filter(({ path }) => path.endsWith('.rampLength')).map(({ path }) => path)).toEqual([
      'blocks[1].rampLength',
      'blocks[2].rampLength',
      'blocks[3].rampLength',
    ]);
  });

  it('wants every block that eases to state whose slopes it takes, and no other block to state it', () => {
    const block = (id: string, extra: object) => ({ id, material: 'fixture', name: id, color: '#808080', ...extra });
    const { issues } = buildRegistry([
      {
        source: 'fixture',
        data: {
          blocks: [
            block('fixture_stated', { solid: true, rampLength: 1, slopesFrom: 'own' }),
            block('fixture_unstated', { solid: true, rampLength: 1 }),
            block('fixture_hard', { solid: true, slopesFrom: 'any' }),
          ],
        },
      },
    ]);
    expect(issues.filter(({ path }) => path.endsWith('.slopesFrom')).map(({ path }) => path)).toEqual([
      'blocks[1].slopesFrom',
      'blocks[2].slopesFrom',
    ]);
  });
});
