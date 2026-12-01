import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, Ray, rapierWasmUrl, World } from '../src/core/rapier.ts';
import {
  DEFAULT_RAMP_RUN_CELLS,
  patchColliders,
  patchReads,
  RAMP_CELL_FLOATS,
  type RampPatch,
  terrainPatch,
} from '../src/debug/driveSpike/terrainSurfaces.ts';
import { api, GROUND_BLOCK, type Ground, sourceOf } from './driveSpikeSupport.ts';
import { scale } from './snapshotTestSupport.ts';

const s = scale.blockSize;
const CENTRE = { x: 0.5 * s, y: (GROUND_BLOCK + 1) * s, z: 0.5 * s };
const REACH = { halfMetres: 6, belowMetres: 6, aboveMetres: 8 };
/** Columns this far from the window's edge have every neighbour inside it. */
const INNER = 3;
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

const rampsOf = (ground: Ground, rampRunCells = DEFAULT_RAMP_RUN_CELLS): RampPatch => {
  const patch = terrainPatch('ramps', sourceOf(ground), CENTRE, { ...REACH, rampRunCells });
  if (patch.kind !== 'ramps') {
    throw new Error('expected a ramp patch');
  }
  return patch;
};

/** The ramp cells' four corner rises in metres, by `x,z`; the test grounds are one height per column, so a column fixes the cell. */
const risesOf = (patch: RampPatch): Map<string, number[]> => {
  const out = new Map<string, number[]>();
  for (let at = 0; at < patch.ramps.length; at += RAMP_CELL_FLOATS) {
    out.set(`${patch.ramps[at]},${patch.ramps[at + 2]}`, Array.from(patch.ramps.subarray(at + 4, at + 8)));
  }
  return out;
};

/** The surface a patch's colliders make, by ray casts from far above. Free the world when done. */
const surfaceOf = (ground: Ground, runCells = DEFAULT_RAMP_RUN_CELLS) => {
  const terrain = new World({ x: 0, y: 0, z: 0 });
  for (const desc of patchColliders(api, rampsOf(ground, runCells))) {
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

const innerColumns = (): [number, number][] => {
  const [cx, cz] = [Math.floor(CENTRE.x / s), Math.floor(CENTRE.z / s)];
  const half = Math.ceil(REACH.halfMetres / s) - INNER;
  const out: [number, number][] = [];
  for (let x = cx - half; x <= cx + half; x++) {
    for (let z = cz - half; z <= cz + half; z++) {
      out.push([x, z]);
    }
  }
  return out;
};

/** How far a point stands above a column's flat top, read from the ground function alone: one block less its distance to the nearest column one block higher, over `runCells`. */
const expectedRise = (
  ground: Ground,
  [x, z]: readonly [number, number],
  [px, pz]: readonly [number, number],
  runCells: number,
) => {
  let nearest = Number.POSITIVE_INFINITY;
  for (let cx = x - runCells; cx <= x + runCells; cx++) {
    for (let cz = z - runCells; cz <= z + runCells; cz++) {
      if (ground(cx, cz) - ground(x, z) === 1) {
        nearest = Math.min(nearest, Math.hypot(Math.max(cx - px, 0, px - cx - 1), Math.max(cz - pz, 0, pz - cz - 1)));
      }
    }
  }
  return s * Math.max(0, 1 - nearest / runCells);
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

describe('ramp cells', () => {
  beforeAll(async () => {
    await awaitRapier(readFileSync(rapierWasmUrl()));
  });

  it('stands each corner node by its distance to the nearest one-block rise, and leaves rises of two blocks or more as walls', () => {
    const grounds: Record<string, Ground> = {
      flat: () => GROUND_BLOCK,
      step: rise(1),
      'short run-up': shortRunUp(DEFAULT_RAMP_RUN_CELLS - 1),
      pillar: pillar(1),
      pit: pillar(-1),
      'outer corner': corner(false),
      cliff: rise(2),
      'tall cliff': rise(3),
      'tall pillar': pillar(2),
    };
    let ramped = 0;
    for (const runCells of [1, DEFAULT_RAMP_RUN_CELLS]) {
      for (const [name, ground] of Object.entries(grounds)) {
        const rises = risesOf(rampsOf(ground, runCells));
        for (const [x, z] of innerColumns()) {
          const expected = [
            [x, z],
            [x, z + 1],
            [x + 1, z],
            [x + 1, z + 1],
          ].map((node) => expectedRise(ground, [x, z], node as [number, number], runCells));
          const actual = rises.get(`${x},${z}`) ?? [0, 0, 0, 0];
          ramped += expected.some((metres) => metres > 0) ? 1 : 0;
          expected.forEach((metres, node) => {
            expect(actual[node], `${name} over ${runCells} at ${x},${z} node ${node}`).toBeCloseTo(metres, 6);
          });
        }
      }
    }
    expect(ramped, 'a vacuous rule').toBeGreaterThan(0);
  });

  it('climbs one block evenly across the run-up, and keeps its slope where the run-up is short', () => {
    const run = DEFAULT_RAMP_RUN_CELLS;
    const cases: [string, Ground, number][] = [
      ['a long run-up', rise(1), run],
      ['a short run-up', shortRunUp(run - 1), run - 1],
    ];
    for (const [name, ground, flatCells] of cases) {
      const surface = surfaceOf(ground);
      for (const fromRise of [0.05, 0.5, flatCells - 0.5, flatCells - 0.05]) {
        expect(surface.height(0.5, RISE_AT - fromRise), `${fromRise} cells before the rise on ${name}`).toBeCloseTo(
          FLAT_TOP + (1 - fromRise / run) * s,
          4,
        );
      }
      surface.free();
    }
  });

  it('climbs toward the rise from every side of a pillar, whatever the run length', () => {
    for (const runCells of [1, DEFAULT_RAMP_RUN_CELLS + 1]) {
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

  it('meets across every cell edge with no step, at an outer corner, an inner corner and a pillar', () => {
    for (const [name, ground] of [
      ['outer corner', corner(false)],
      ['inner corner', corner(true)],
      ['pillar', pillar(1)],
    ] as const) {
      const surface = surfaceOf(ground);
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
    const voxels = terrainPatch('voxels', source, CENTRE, REACH);
    const first = voxels.reads.max.at(1)!;
    const edit = { min: [0, first, 0], max: [1, first + 1, 1] } as const;
    expect(patchReads(voxels, edit), 'the voxels read that far').toBe(false);
    expect(patchReads(ramps, edit)).toBe(true);
    const beyond = { min: [0, ramps.reads.max[1], 0], max: [1, ramps.reads.max[1] + 1, 1] } as const;
    expect(patchReads(ramps, beyond), 'a ramp patch reads more than its cells need').toBe(false);
  });

  it('is stale when a block changes where a rise past the window edge reaches a ramp inside it, for the run length in use', () => {
    const runCells = DEFAULT_RAMP_RUN_CELLS + 2;
    const flat = rampsOf(() => GROUND_BLOCK, runCells);
    const lastCell = Math.floor(CENTRE.x / s) + Math.ceil(REACH.halfMetres / s);
    const riseColumn = lastCell + runCells;
    const raised: Ground = (x) => GROUND_BLOCK + (x >= riseColumn ? 1 : 0);
    expect(
      risesOf(rampsOf(raised, runCells)).has(`${lastCell},${Math.floor(CENTRE.z / s)}`),
      'the rise past the edge shapes a ramp cell inside it',
    ).toBe(true);
    const block = { min: [riseColumn, GROUND_BLOCK + 1, 0], max: [riseColumn + 1, GROUND_BLOCK + 2, 1] } as const;
    expect(patchReads(flat, block)).toBe(true);
  });
});
