// The ground an authored site builds under its tracks: levelled across each road to its centreline and blended back
// over the shoulders. Why: `packages/deadvox/docs/decisions/0010-composed-sites.md`, "Road networks".
import { describe, expect, it } from 'vitest';
import { type AuthoredGroundData, createAuthoredGround } from '../src/core/authoredTerrainEvaluator.ts';

const BLOCK = 0.5;
const SHOULDER = 4;
const WIDTH = 6;
/** The track runs north along this x, on the flank of a ridge whose crest runs north along x = 100. */
const ROAD_X = 70;

const data = (tracks: AuthoredGroundData['tracks']): AuthoredGroundData => ({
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
  approaches: [],
  protectedOutlines: [],
  spawnPoints: [],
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

  it('meets the hillside again past the shoulder', () => {
    for (const offset of [-(WIDTH / 2 + SHOULDER + 1), WIDTH / 2 + SHOULDER + 1]) {
      expect(heightOf(levelled, cell(offset))).toBe(heightOf(bare, cell(offset)));
    }
  });
});
