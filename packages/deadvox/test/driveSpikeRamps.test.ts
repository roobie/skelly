import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, Ray, rapierWasmUrl, World } from '../src/core/rapier.ts';
import {
  type BlockWindow,
  DEFAULT_RAMP_RUN_CELLS,
  patchOf,
  patchReads,
  RAMP_CELL_FLOATS,
  RAMP_RUN_CELLS_RANGE,
  type RampPatch,
  type TerrainSource,
} from '../src/debug/driveSpike/terrainSurfaces.ts';
import { colliderDescsOf, GROUND_BLOCK, type Ground, sourceOf } from './driveSpikeSupport.ts';
import { scale } from './snapshotTestSupport.ts';

const s = scale.blockSize;
const HALF_BLOCKS = 12;
/** The blocks a patch is built for: a square around column 0,0, from the world's floor to well above the ground. */
const BOX: BlockWindow = {
  min: [-HALF_BLOCKS, 0, -HALF_BLOCKS],
  max: [HALF_BLOCKS + 1, GROUND_BLOCK + 16, HALF_BLOCKS + 1],
};
const RISE_AT = 2;
const RAY_FROM = 100;
const FLAT_TOP = (GROUND_BLOCK + 1) * s;
/** How far either side of a cell edge a seam is sampled, in cells, and the largest step the surface may take across it. */
const SEAM_EPSILON = 1e-3;
const SEAM_TOLERANCE = 0.01 * s;
const FACES: readonly (readonly [number, number])[] = [
  [1, 0],
  [-1, 0],
  [0, 1],
  [0, -1],
];

const rampsFrom = (source: TerrainSource, rampRunCells = DEFAULT_RAMP_RUN_CELLS): RampPatch => {
  const patch = patchOf('ramps', source, BOX, rampRunCells);
  if (patch.kind !== 'ramps') {
    throw new Error('expected a ramp patch');
  }
  return patch;
};

const rampsOf = (ground: Ground, rampRunCells = DEFAULT_RAMP_RUN_CELLS): RampPatch =>
  rampsFrom(sourceOf(ground), rampRunCells);

/** The ramp cells' four corner rises in metres, by `x,z`; the test grounds are one height per column, so a column fixes the cell. */
const risesOf = (patch: RampPatch): Map<string, number[]> => {
  const out = new Map<string, number[]>();
  for (let at = 0; at < patch.ramps.length; at += RAMP_CELL_FLOATS) {
    out.set(`${patch.ramps[at]},${patch.ramps[at + 2]}`, Array.from(patch.ramps.subarray(at + 4, at + 8)));
  }
  return out;
};

/** The surface a patch's colliders make, by ray casts from far above. Free the world when done. */
const surfaceOf = (ground: Ground, runCells = DEFAULT_RAMP_RUN_CELLS) => surfaceOfPatch(rampsOf(ground, runCells));

const surfaceOfPatch = (patch: RampPatch) => {
  const terrain = new World({ x: 0, y: 0, z: 0 });
  for (const desc of colliderDescsOf([patch])) {
    terrain.createCollider(desc);
  }
  // Rays see only what a step has put in the query pipeline.
  terrain.step();
  return {
    height: (x: number, z: number) =>
      RAY_FROM -
      terrain.castRay(new Ray({ x: x * s, y: RAY_FROM, z: z * s }, { x: 0, y: -1, z: 0 }), 2 * RAY_FROM, true)!
        .timeOfImpact,
    free: () => terrain.free(),
  };
};

const rise =
  (blocks: number): Ground =>
  (_x, z) =>
    GROUND_BLOCK + (z >= RISE_AT ? blocks : 0);
/** One block up at `RISE_AT`, with `runCells` of flat ground before it and a block lower beyond that. */
const shortRunUp =
  (runCells: number): Ground =>
  (_x, z) =>
    GROUND_BLOCK + (z >= RISE_AT ? 1 : 0) - (z < RISE_AT - runCells ? 1 : 0);
const pillar =
  (height: number): Ground =>
  (x, z) =>
    GROUND_BLOCK + (x === 0 && z === 0 ? height : 0);
/** A block-high square from (`RISE_AT`, `RISE_AT`) outward, an outer corner; or, `inner`, the L around the square that is left, an inner corner. */
const corner =
  (inner: boolean): Ground =>
  (x, z) =>
    GROUND_BLOCK + ((inner ? x >= RISE_AT || z >= RISE_AT : x >= RISE_AT && z >= RISE_AT) ? 1 : 0);

/** A plain, then three terraces each `width` cells deep, rising one block apiece along z. */
const stairs =
  (width: number): Ground =>
  (_x, z) =>
    GROUND_BLOCK + Math.min(3, Math.max(0, Math.floor((z + 3) / width)));

describe('ramp cells', () => {
  beforeAll(async () => {
    await awaitRapier(readFileSync(rapierWasmUrl()));
  });

  it('ramps only the one-block rises, and a canopy overhead changes none of them', () => {
    const ramped = (ground: Ground) => risesOf(rampsOf(ground)).size;
    for (const [name, ground] of Object.entries({
      flat: () => GROUND_BLOCK,
      cliff: rise(2),
      'tall cliff': rise(3),
      'tall pillar': pillar(2),
    })) {
      expect(ramped(ground), name).toBe(0);
    }
    const step = sourceOf(rise(1));
    const canopied: TerrainSource = { ...step, solid: (x, y, z) => step.solid(x, y, z) || y === GROUND_BLOCK + 5 };
    expect(ramped(rise(1)), 'a vacuous rule').toBeGreaterThan(0);
    expect(risesOf(rampsFrom(canopied))).toEqual(risesOf(rampsOf(rise(1))));
  });

  it('climbs one block evenly across the run-up, steeper where the run-up is short so it meets the ground below flush', () => {
    const run = DEFAULT_RAMP_RUN_CELLS;
    const cases: [string, Ground, number][] = [
      ['a long run-up', rise(1), run],
      ['a short run-up', shortRunUp(run - 1), run - 1],
    ];
    for (const [name, ground, flatCells] of cases) {
      const surface = surfaceOf(ground);
      for (const fromRise of [0.05, 0.5, flatCells - 0.5, flatCells - 0.05]) {
        expect(surface.height(0.5, RISE_AT - fromRise), `${fromRise} cells before the rise on ${name}`).toBeCloseTo(
          FLAT_TOP + (1 - fromRise / flatCells) * s,
          4,
        );
      }
      surface.free();
    }
  });

  it('climbs toward the rise from every side of a pillar, whatever the run length', () => {
    for (const runCells of [1, RAMP_RUN_CELLS_RANGE.max]) {
      const surface = surfaceOf(pillar(1), runCells);
      // The pillar fills the cell [0, 1]; a cell beside it spans one cell away, and `along` runs from its rise edge outward.
      const along = (d: number, fromRise: number) => {
        if (d === 0) {
          return 0.5;
        }
        return d > 0 ? -fromRise : 1 + fromRise;
      };
      for (const [dx, dz] of FACES) {
        for (const fromRise of [0.25, 0.75]) {
          expect(
            surface.height(along(dx, fromRise), along(dz, fromRise)),
            `${dx},${dz} at ${fromRise} over ${runCells}`,
          ).toBeCloseTo(FLAT_TOP + (1 - fromRise / runCells) * s, 4);
        }
      }
      surface.free();
    }
  });

  it('rises smoothly toward the outer corner of a raised square approached diagonally', () => {
    const surface = surfaceOf(corner(false));
    let previous = Number.NEGATIVE_INFINITY;
    for (let along = -DEFAULT_RAMP_RUN_CELLS; along <= -0.01; along += 0.05) {
      const height = surface.height(RISE_AT + along, RISE_AT + along);
      expect(height, `at ${along} cells from the corner`).toBeGreaterThanOrEqual(previous - 1e-6);
      previous = height;
    }
    expect(previous, 'the crest meets the raised top').toBeCloseTo(FLAT_TOP + s, 1);
    surface.free();
  });

  it('meets across every cell edge with no step, at corners, a pillar and stairs of any terrace width', () => {
    const stairCases = [1, 2, 3].flatMap((width) =>
      [DEFAULT_RAMP_RUN_CELLS, RAMP_RUN_CELLS_RANGE.max].map((runCells): [string, Ground, number] => [
        `stairs of terraces ${width} wide over ${runCells}`,
        stairs(width),
        runCells,
      ]),
    );
    const cases: [string, Ground, number][] = [
      ['outer corner', corner(false), DEFAULT_RAMP_RUN_CELLS],
      ['inner corner', corner(true), DEFAULT_RAMP_RUN_CELLS],
      ['pillar', pillar(1), DEFAULT_RAMP_RUN_CELLS],
      ...stairCases,
    ];
    for (const [name, ground, runCells] of cases) {
      const surface = surfaceOf(ground, runCells);
      for (let along = -3; along < 3; along += 0.25) {
        for (let edge = -3; edge <= 3; edge++) {
          const steps = [
            surface.height(edge + SEAM_EPSILON, along) - surface.height(edge - SEAM_EPSILON, along),
            surface.height(along, edge + SEAM_EPSILON) - surface.height(along, edge - SEAM_EPSILON),
          ];
          for (const step of steps) {
            expect(Math.abs(step), `${name} at ${edge},${along}`).toBeLessThan(SEAM_TOLERANCE);
          }
        }
      }
      surface.free();
    }
  });

  it('only climbs when stairs of any terrace width are crossed on the diagonal', () => {
    for (const width of [1, 2, 3]) {
      for (const runCells of [DEFAULT_RAMP_RUN_CELLS, RAMP_RUN_CELLS_RANGE.max]) {
        const surface = surfaceOf(stairs(width), runCells);
        const heights = Array.from({ length: 24 }, (_, step) => surface.height(-3 + step * 0.25, -3 + step * 0.25));
        heights.forEach((height, step) => {
          expect(height, `width ${width} over ${runCells} at ${step}`).toBeGreaterThanOrEqual(
            (heights[step - 1] ?? height) - 1e-6,
          );
        });
        surface.free();
      }
    }
  });

  it('keeps the valley between two raised sides, never filling an inner corner to a box', () => {
    const surface = surfaceOf(corner(true));
    const centre = surface.height(RISE_AT - 0.5, RISE_AT - 0.5);
    expect(centre).toBeCloseTo(FLAT_TOP + (1 - 0.5 / DEFAULT_RAMP_RUN_CELLS) * s, 4);
    expect(centre).toBeLessThan(FLAT_TOP + s);
    surface.free();
  });

  it('is stale when a block changes in the reach the ramps need above the window the voxels cover', () => {
    const source = sourceOf(rise(1));
    const ramps = rampsOf(rise(1));
    const voxels = patchOf('voxels', source, BOX, DEFAULT_RAMP_RUN_CELLS);
    const first = voxels.reads.max.at(1)!;
    const edit = { min: [0, first, 0], max: [1, first + 1, 1] } as const;
    expect(patchReads(voxels, edit), 'the voxels read that far').toBe(false);
    expect(patchReads(ramps, edit)).toBe(true);
    const beyond = { min: [0, ramps.reads.max[1], 0], max: [1, ramps.reads.max[1] + 1, 1] } as const;
    expect(patchReads(ramps, beyond), 'a ramp patch reads nothing past the rows its cells need').toBe(false);
  });

  it('is stale when a block changes where a rise past the window edge reaches a ramp inside it, for the run length in use', () => {
    const runCells = DEFAULT_RAMP_RUN_CELLS + 2;
    const flat = rampsOf(() => GROUND_BLOCK, runCells);
    const lastCell = BOX.max[0] - 1;
    const riseColumn = lastCell + runCells;
    const raised: Ground = (x) => GROUND_BLOCK + (x >= riseColumn ? 1 : 0);
    expect(
      risesOf(rampsOf(raised, runCells)).has(`${lastCell},0`),
      'the rise past the edge shapes a ramp cell inside it',
    ).toBe(true);
    const block = { min: [riseColumn, GROUND_BLOCK + 1, 0], max: [riseColumn + 1, GROUND_BLOCK + 2, 1] } as const;
    expect(patchReads(flat, block)).toBe(true);
  });
});
