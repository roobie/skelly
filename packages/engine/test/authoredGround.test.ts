// The ground an authored site builds under its tracks: levelled across each road to its centreline and blended back
// over the shoulders. Why: `packages/deadvox/docs/decisions/0010-composed-sites.md`, "Road networks".
import { describe, expect, it } from 'vitest';
import { type AuthoredGroundData, createAuthoredGround } from '../src/core/authoredTerrainEvaluator.ts';
import { type RampRead, rampField, surfaceHeightAt } from '../src/core/rampSurface.ts';
import { MESH_REACH } from '../src/core/world.ts';

const BLOCK = 0.5;
const SHOULDER = 4;
const WIDTH = 6;
/** The track runs north along this x, on the flank of a ridge whose crest runs north along x = 100. */
const ROAD_X = 70;

const data = (
  tracks: AuthoredGroundData['tracks'],
  held: Pick<AuthoredGroundData, 'protectedOutlines' | 'spawnPoints'> = { protectedOutlines: [], spawnPoints: [] },
): AuthoredGroundData => ({
  blockSize: BLOCK,
  seed: 1,
  topography: {
    amplitudeMetres: 0,
    wavelengthMetres: 50,
    buildingMarginMetres: 0,
    roadShoulderMetres: SHOULDER,
    spawnMarginMetres: 0,
  },
  layout: {
    bounds: { x0: 0, z0: 0, x1: 200, z1: 200 },
    ground: 0,
    terrain: [
      {
        kind: 'ridge',
        points: [
          [100, -50],
          [100, 250],
        ],
        rise: 20,
        width: 120,
      },
    ],
    water: [],
  },
  tracks,
  paving: [],
  approaches: [],
  ...held,
  lots: [],
  catalogue: undefined,
});

const road = {
  points: [
    [ROAD_X, 20],
    [ROAD_X, 180],
  ] as [number, number][],
  width: WIDTH,
  surface: undefined,
};
const levelled = createAuthoredGround(data([road]));
const bare = createAuthoredGround(data([]));
/** The column whose centre lies `offset` metres east of the road's centreline, at z = 100. */
const cell = (offset: number): [number, number] => [Math.floor((ROAD_X + offset) / BLOCK), Math.floor(100 / BLOCK)];
const heightOf = (ground: typeof levelled, [x, z]: [number, number]) => ground.height(x, z, 0);

describe('the ground under a road on a hillside', () => {
  it('slopes across the road where no road is laid, so the case is a hillside', () => {
    expect(heightOf(bare, cell(WIDTH / 2))).toBeGreaterThan(heightOf(bare, cell(-WIDTH / 2)));
  });

  it('is level across the road surface, at the centreline profile', () => {
    const centre = heightOf(bare, cell(0));
    for (let offset = -WIDTH / 2 + BLOCK; offset < WIDTH / 2; offset += BLOCK) {
      expect(heightOf(levelled, cell(offset)), `${offset} m from the centreline`).toBe(centre);
    }
  });

  it('levels a road climbing the flank the same with a vertex midway along it', () => {
    const climbing = (points: [number, number][]) =>
      createAuthoredGround(data([{ points, width: WIDTH, surface: undefined }]));
    const whole = climbing([
      [40, 100],
      [95, 100],
    ]);
    const split = climbing([
      [40, 100],
      [65, 100],
      [95, 100],
    ]);
    const differ: string[] = [];
    for (let x = 55; x <= 75; x += BLOCK) {
      for (let offset = -(WIDTH / 2 + SHOULDER); offset <= WIDTH / 2 + SHOULDER; offset += BLOCK) {
        const column: [number, number] = [Math.floor(x / BLOCK), Math.floor((100 + offset) / BLOCK)];
        if (heightOf(split, column) !== heightOf(whole, column)) {
          differ.push(`${x},${offset}`);
        }
      }
    }
    expect(differ).toEqual([]);
  });

  it('meets the hillside again past the shoulder', () => {
    for (const offset of [-(WIDTH / 2 + SHOULDER + 1), WIDTH / 2 + SHOULDER + 1]) {
      expect(heightOf(levelled, cell(offset))).toBe(heightOf(bare, cell(offset)));
    }
  });
});

describe('two roads whose shoulders meet on a hillside', () => {
  // A track forks off the road and climbs away up the flank, so near the fork each column lies within both shoulders,
  // below one road's shelf and above the other's.
  const fork = createAuthoredGround(
    data([
      road,
      {
        points: [
          [ROAD_X, 100],
          [ROAD_X + 20, 160],
        ],
        width: 2.5,
        surface: undefined,
      },
    ]),
  );

  it('leaves no step past a block between neighbouring columns', () => {
    const [x0, x1] = [Math.floor((ROAD_X - 12) / BLOCK), Math.floor((ROAD_X + 30) / BLOCK)];
    const [z0, z1] = [Math.floor(90 / BLOCK), Math.floor(170 / BLOCK)];
    const steep: string[] = [];
    for (let x = x0; x < x1; x++) {
      for (let z = z0; z < z1; z++) {
        const here = fork.height(x, z, 0);
        const step = Math.max(Math.abs(fork.height(x + 1, z, 0) - here), Math.abs(fork.height(x, z + 1, 0) - here));
        if (step > 1) {
          steep.push(`${x},${z} steps ${step} blocks`);
        }
      }
    }
    expect(steep).toEqual([]);
  });
});

describe('ground a road levels that something else holds', () => {
  // A building's outline and a spawn, each standing on the road's east half, where levelling would lower the hillside.
  const outline = { x0: ROAD_X + 1, z0: 120, x1: ROAD_X + 3, z1: 124 };
  const spawn: [number, number] = [ROAD_X + 2, 60];
  const held = createAuthoredGround(data([road], { protectedOutlines: [outline], spawnPoints: [spawn] }));
  const at = ([x, z]: [number, number]): [number, number] => [Math.floor(x / BLOCK), Math.floor(z / BLOCK)];

  it('keeps a building outline on its profile', () => {
    const column = at([ROAD_X + 2, 122]);
    expect(heightOf(held, column)).toBe(heightOf(bare, column));
    expect(heightOf(levelled, column)).not.toBe(heightOf(bare, column));
  });

  it("keeps a spawn's column on its profile", () => {
    const column = at(spawn);
    expect(heightOf(held, column)).toBe(heightOf(bare, column));
    expect(heightOf(levelled, column)).not.toBe(heightOf(bare, column));
  });
});

describe('a road climbing a hillside', () => {
  // The road climbs straight up the ridge's flank, so its centreline crosses one-block rises.
  const [Air, Soil, Paving] = [0, 1, 2];
  const climbing = createAuthoredGround(
    data([
      {
        points: [
          [40, 100],
          [95, 100],
        ],
        width: WIDTH,
        surface: Paving,
      },
    ]),
  );
  const ground = (paving: RampRead['blocks'][number]): RampRead => ({
    blocks: [{ solid: false }, { solid: true, rampLength: MESH_REACH }, paving],
    blockAt: (x, y, z) => {
      const top = climbing.height(x, z, 0) - 1;
      if (y > top) {
        return Air;
      }
      return y === top && climbing.trackAt(x, z) ? Paving : Soil;
    },
    hard: () => false,
  });
  /** The largest jump of the surface between neighbouring samples a tenth of a block apart along the centreline. */
  const steepestJump = (paving: RampRead['blocks'][number]): number => {
    const z = Math.floor(100 / BLOCK);
    const [x0, x1] = [Math.floor(45 / BLOCK), Math.floor(90 / BLOCK)];
    const tops = Array.from({ length: x1 - x0 + 1 }, (_, i) => climbing.height(x0 + i, z, 0));
    const field = rampField(ground(paving), {
      min: [x0, Math.min(...tops) - 2, z - 1],
      max: [x1 + 1, Math.max(...tops) + 1, z + 2],
    });
    let previous: number | undefined;
    let steepest = 0;
    for (let x = x0; x < x1; x += 0.1) {
      const surface = surfaceHeightAt(field, x, climbing.height(Math.floor(x), z, 0) - 1, z + 0.5);
      steepest = previous === undefined ? 0 : Math.max(steepest, Math.abs(surface - previous));
      previous = surface;
    }
    return steepest;
  };

  it('eases every rise along its centreline when its paving sets a ramp length', () => {
    expect(steepestJump({ solid: true, rampLength: MESH_REACH })).toBeLessThan(0.5);
  });

  it('meets hard risers when its paving keeps them square, so the case has rises to ease', () => {
    expect(steepestJump({ solid: true })).toBeGreaterThanOrEqual(1);
  });
});
