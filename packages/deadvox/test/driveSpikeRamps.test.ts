import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, Ray, rapierWasmUrl, World } from '../src/core/rapier.ts';
import {
  patchColliders,
  patchReads,
  RAMP_DIRECTIONS,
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

const rampsOf = (ground: Ground): RampPatch => {
  const patch = terrainPatch('ramps', sourceOf(ground), CENTRE, REACH);
  if (patch.kind !== 'ramps') {
    throw new Error('expected a ramp patch');
  }
  return patch;
};

/** Each wedge as `x,z,direction`; the test grounds are one height per column, so a column fixes the wedge's cell. */
const wedgesOf = (patch: RampPatch): Set<string> => {
  const out = new Set<string>();
  for (let at = 0; at < patch.wedges.length; at += 4) {
    out.add(`${patch.wedges[at]},${patch.wedges[at + 2]},${patch.wedges[at + 3]}`);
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

/** The wedges the rule asks for, read from the ground function alone, over the columns well inside the window. */
const expectedWedges = (ground: Ground): Set<string> => {
  const out = new Set<string>();
  for (const [x, z] of innerColumns()) {
    RAMP_DIRECTIONS.forEach(([dx, dz], direction) => {
      if (ground(x + dx, z + dz) - ground(x, z) === 1) {
        out.add(`${x},${z},${direction}`);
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
const pillar =
  (height: number): Ground =>
  (x, z) =>
    GROUND_BLOCK + (x === 0 && z === 0 ? height : 0);

describe('ramp cells', () => {
  beforeAll(async () => {
    await awaitRapier(readFileSync(rapierWasmUrl()));
  });

  it('gives flat ground no wedge', () => {
    expect(rampsOf(() => GROUND_BLOCK).wedges).toHaveLength(0);
  });

  it('puts a wedge on exactly the faces that meet a column one block higher', () => {
    // A step, a one-block pillar and a one-block pit: the pillar and pit give every side its own direction.
    for (const ground of [rise(1), pillar(1), pillar(-1)]) {
      expect(innerOnly(wedgesOf(rampsOf(ground)))).toEqual(expectedWedges(ground));
    }
    expect(expectedWedges(rise(1)).size, 'a vacuous rule').toBeGreaterThan(0);
  });

  it('leaves a rise of two or more blocks a wall', () => {
    for (const ground of [rise(2), rise(3), pillar(2)]) {
      expect(rampsOf(ground).wedges).toHaveLength(0);
    }
  });

  it('rises along its wedge from the cell top to the higher neighbour top and stays level at the far edge', () => {
    const terrain = new World({ x: 0, y: 0, z: 0 });
    for (const desc of patchColliders(api, rampsOf(rise(1)))) {
      terrain.createCollider(desc);
    }
    // Rays see only what a step has put in the query pipeline.
    terrain.step();
    const surface = (z: number) =>
      RAY_FROM -
      terrain.castRay(new Ray({ x: 0.5 * s, y: RAY_FROM, z }, { x: 0, y: -1, z: 0 }), 2 * RAY_FROM, true)!.timeOfImpact;
    const flatTop = (GROUND_BLOCK + 1) * s;
    const rampStart = (RISE_AT - 1) * s;
    for (const along of [0.05, 0.5, 0.95]) {
      expect(surface(rampStart + along * s), `${along} of the way across the wedge`).toBeCloseTo(
        flatTop + along * s,
        4,
      );
    }
    expect(surface((RISE_AT + 0.5) * s)).toBeCloseTo(flatTop + s, 4);
    terrain.free();
  });

  it('is stale when a block changes two above the window the voxels cover', () => {
    const patch = rampsOf(rise(1));
    const above = patch.reads.max[1] - 1;
    const edit = { min: [0, above, 0], max: [1, above + 1, 1] } as const;
    expect(patchReads(patch, edit)).toBe(true);
    expect(patchReads(terrainPatch('voxels', sourceOf(rise(1)), CENTRE, REACH), edit)).toBe(false);
  });
});
