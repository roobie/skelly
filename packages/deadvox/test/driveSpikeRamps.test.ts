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

  it('puts a wedge on exactly the faces that meet a column one block higher, and on no other', () => {
    // Flat ground and rises of two or more blocks expect none; a step, a pillar and a pit give each side its own
    // direction. The rule is read from the ground function alone.
    const grounds: Record<string, Ground> = {
      flat: () => GROUND_BLOCK,
      step: rise(1),
      pillar: pillar(1),
      pit: pillar(-1),
      cliff: rise(2),
      'tall cliff': rise(3),
      'tall pillar': pillar(2),
    };
    for (const [name, ground] of Object.entries(grounds)) {
      expect(innerOnly(wedgesOf(rampsOf(ground))), name).toEqual(expectedWedges(ground));
    }
    expect(expectedWedges(rise(1)).size, 'a vacuous rule').toBeGreaterThan(0);
  });

  it('rises toward the pillar on each of its four sides and stays level at the far edge', () => {
    const terrain = new World({ x: 0, y: 0, z: 0 });
    for (const desc of patchColliders(api, rampsOf(pillar(1)))) {
      terrain.createCollider(desc);
    }
    // Rays see only what a step has put in the query pipeline.
    terrain.step();
    const surface = (x: number, z: number) =>
      RAY_FROM -
      terrain.castRay(new Ray({ x, y: RAY_FROM, z }, { x: 0, y: -1, z: 0 }), 2 * RAY_FROM, true)!.timeOfImpact;
    const flatTop = (GROUND_BLOCK + 1) * s;
    for (const [dx, dz] of RAMP_DIRECTIONS) {
      // The cell beside the pillar on the side it rises from, and the unit step across it toward the pillar.
      const cell = [-dx, -dz] as const;
      for (const along of [0.05, 0.5, 0.95]) {
        const x = (cell[0] + 0.5 + (along - 0.5) * dx) * s;
        const z = (cell[1] + 0.5 + (along - 0.5) * dz) * s;
        expect(surface(x, z), `${along} of the way across the wedge toward (${dx}, ${dz})`).toBeCloseTo(
          flatTop + along * s,
          4,
        );
      }
    }
    terrain.free();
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
});
