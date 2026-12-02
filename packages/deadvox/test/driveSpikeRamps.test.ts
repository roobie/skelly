import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, Ray, rapierWasmUrl, World } from '../src/core/rapier.ts';
import {
  DEFAULT_RAMP_RUN_CELLS,
  patchColliders,
  patchReads,
  RAMP_DIRECTIONS,
  RAMP_WEDGE_INTS,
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

const rampsOf = (ground: Ground, rampRunCells = DEFAULT_RAMP_RUN_CELLS): RampPatch => {
  const patch = terrainPatch('ramps', sourceOf(ground), CENTRE, { ...REACH, rampRunCells });
  if (patch.kind !== 'ramps') {
    throw new Error('expected a ramp patch');
  }
  return patch;
};

/** Each wedge as `x,z,direction,index,run`; the test grounds are one height per column, so a column fixes the wedge's cell. */
const wedgesOf = (patch: RampPatch): Set<string> => {
  const out = new Set<string>();
  for (let at = 0; at < patch.wedges.length; at += RAMP_WEDGE_INTS) {
    const [x, , z, direction, index, run] = Array.from({ length: RAMP_WEDGE_INTS }, (_, k) => patch.wedges[at + k]);
    out.add(`${x},${z},${direction},${index},${run}`);
  }
  return out;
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

/** The flat cells running back from the cell beside the rise, up to `runCells`. */
const runLengthOf = (
  ground: Ground,
  [rx, rz]: readonly [number, number],
  [dx, dz]: readonly [number, number],
  runCells: number,
): number => {
  const run = Array.from({ length: runCells }, (_, back) => ground(rx - back * dx, rz - back * dz));
  const lead = run.findIndex((height) => height !== run[0]);
  return lead < 0 ? runCells : lead;
};

/** The wedges the rule asks for, read from the ground function alone, over the columns well inside the window. */
const expectedWedges = (ground: Ground, runCells = DEFAULT_RAMP_RUN_CELLS): Set<string> => {
  const out = new Set<string>();
  const flat = (x: number, z: number, from: readonly [number, number]) => ground(x, z) === ground(...from);
  for (const [x, z] of innerColumns()) {
    RAMP_DIRECTIONS.forEach(([dx, dz], direction) => {
      for (let index = 0; index < runCells; index++) {
        const [rx, rz] = [x + index * dx, z + index * dz];
        if (!flat(rx, rz, [x, z])) {
          return;
        }
        if (ground(rx + dx, rz + dz) - ground(x, z) === 1) {
          const run = runLengthOf(ground, [rx, rz], [dx, dz], runCells);
          out.add(`${x},${z},${direction},${index},${run}`);
          return;
        }
      }
    });
  }
  return out;
};

const innerOnly = (wedges: Set<string>): Set<string> => {
  const inner = new Set(innerColumns().map(([x, z]) => `${x},${z}`));
  return new Set([...wedges].filter((key) => inner.has(key.split(',').slice(0, 2).join(','))));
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

describe('ramp cells', () => {
  beforeAll(async () => {
    await awaitRapier(readFileSync(rapierWasmUrl()));
  });

  it('spreads each one-block rise over its run-up and leaves rises of two blocks or more as walls', () => {
    // Flat ground and tall rises expect none; a step, a short run-up, a pillar and a pit give each side its own
    // direction and run. The rule is read from the ground function alone.
    const grounds: Record<string, Ground> = {
      flat: () => GROUND_BLOCK,
      step: rise(1),
      'short run-up': shortRunUp(DEFAULT_RAMP_RUN_CELLS - 1),
      pillar: pillar(1),
      pit: pillar(-1),
      cliff: rise(2),
      'tall cliff': rise(3),
      'tall pillar': pillar(2),
    };
    for (const runCells of [1, DEFAULT_RAMP_RUN_CELLS]) {
      for (const [name, ground] of Object.entries(grounds)) {
        expect(innerOnly(wedgesOf(rampsOf(ground, runCells))), `${name} over ${runCells}`).toEqual(
          expectedWedges(ground, runCells),
        );
      }
    }
    expect(expectedWedges(rise(1)).size, 'a vacuous rule').toBeGreaterThan(0);
  });

  it('climbs one block evenly across the run-up, more steeply where the run-up is short', () => {
    const flatTop = (GROUND_BLOCK + 1) * s;
    const cases: [string, Ground, number][] = [
      ['a long run-up', rise(1), DEFAULT_RAMP_RUN_CELLS],
      ['a short run-up', shortRunUp(DEFAULT_RAMP_RUN_CELLS - 1), DEFAULT_RAMP_RUN_CELLS - 1],
    ];
    for (const [name, ground, run] of cases) {
      const terrain = new World({ x: 0, y: 0, z: 0 });
      for (const desc of patchColliders(api, rampsOf(ground))) {
        terrain.createCollider(desc);
      }
      // Rays see only what a step has put in the query pipeline.
      terrain.step();
      const surface = (z: number) =>
        RAY_FROM -
        terrain.castRay(new Ray({ x: 0.5 * s, y: RAY_FROM, z }, { x: 0, y: -1, z: 0 }), 2 * RAY_FROM, true)!
          .timeOfImpact;
      for (const fromRise of [0.05, 0.5, run - 0.5, run - 0.05]) {
        expect(surface((RISE_AT - fromRise) * s), `${fromRise} cells before the rise on ${name}`).toBeCloseTo(
          flatTop + (1 - fromRise / run) * s,
          4,
        );
      }
      terrain.free();
    }
  });

  it('climbs toward the rise from every side of a pillar, whatever the run length', () => {
    const flatTop = (GROUND_BLOCK + 1) * s;
    for (const runCells of [1, DEFAULT_RAMP_RUN_CELLS + 1]) {
      const terrain = new World({ x: 0, y: 0, z: 0 });
      for (const desc of patchColliders(api, rampsOf(pillar(1), runCells))) {
        terrain.createCollider(desc);
      }
      terrain.step();
      const surface = (x: number, z: number) =>
        RAY_FROM -
        terrain.castRay(new Ray({ x, y: RAY_FROM, z }, { x: 0, y: -1, z: 0 }), 2 * RAY_FROM, true)!.timeOfImpact;
      // The pillar fills the cell [0, s]; a cell beside it spans one cell away, and `along` runs from its rise edge outward.
      const along = (d: number, fromRise: number) => {
        if (d === 0) {
          return 0.5 * s;
        }
        return d > 0 ? -fromRise * s : s + fromRise * s;
      };
      for (const [dx, dz] of RAMP_DIRECTIONS) {
        for (const fromRise of [0.25, 0.75]) {
          expect(
            surface(along(dx, fromRise), along(dz, fromRise)),
            `${dx},${dz} at ${fromRise} over ${runCells}`,
          ).toBeCloseTo(flatTop + (1 - fromRise / runCells) * s, 4);
        }
      }
      terrain.free();
    }
  });

  it('is stale when a block changes in the reach the wedges need above the window the voxels cover', () => {
    const source = sourceOf(rise(1));
    const ramps = rampsOf(rise(1));
    const voxels = terrainPatch('voxels', source, CENTRE, REACH);
    const first = voxels.reads.max.at(1)!;
    const edit = { min: [0, first, 0], max: [1, first + 1, 1] } as const;
    expect(patchReads(voxels, edit), 'the voxels read that far').toBe(false);
    expect(patchReads(ramps, edit)).toBe(true);
    const beyond = { min: [0, ramps.reads.max[1], 0], max: [1, ramps.reads.max[1] + 1, 1] } as const;
    expect(patchReads(ramps, beyond), 'a ramp patch reads more than its wedges need').toBe(false);
  });

  it('is stale when a block changes where a rise past the window edge reaches a wedge inside it, for the run length in use', () => {
    const runCells = DEFAULT_RAMP_RUN_CELLS + 2;
    const flat = rampsOf(() => GROUND_BLOCK, runCells);
    const lastCell = Math.floor(CENTRE.x / s) + Math.ceil(REACH.halfMetres / s);
    const riseColumn = lastCell + runCells;
    const raised: Ground = (x) => GROUND_BLOCK + (x >= riseColumn ? 1 : 0);
    const east = RAMP_DIRECTIONS.findIndex(([dx, dz]) => dx === 1 && dz === 0);
    const wedge = `${lastCell},${Math.floor(CENTRE.z / s)},${east},${runCells - 1},${runCells}`;
    expect(wedgesOf(rampsOf(raised, runCells)).has(wedge), 'the rise past the edge shapes a wedge inside it').toBe(
      true,
    );
    const block = { min: [riseColumn, GROUND_BLOCK + 1, 0], max: [riseColumn + 1, GROUND_BLOCK + 2, 1] } as const;
    expect(patchReads(flat, block)).toBe(true);
  });
});
