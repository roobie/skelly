import { describe, expect, it } from 'vitest';
import { CHUNK, type Vec3 } from '../src/core/coords.ts';
import type { MeshData } from '../src/core/mesher.ts';
import { playerWorkIn, type RampRead } from '../src/core/rampSurface.ts';
import { MESH_REACH, World } from '../src/core/world.ts';
import type { MesherInit } from '../src/game/mesherProtocol.ts';
import { buildRequestedMesh, HeldChunks } from '../src/game/meshRequest.ts';
import { SentChunks } from '../src/game/sentChunks.ts';

const [GRASS, ROCK, RAISED] = [1, 2, 3];
const rampBlocks: RampRead['blocks'] = [
  { solid: false },
  { solid: true, rampLength: MESH_REACH },
  { solid: true, rampLength: MESH_REACH },
  { solid: true, rampLength: MESH_REACH },
];
const init: MesherInit = {
  type: 'init',
  colors: new Uint8Array(12).fill(120),
  patterns: new Uint8Array(4),
  weatherable: new Uint8Array(4),
  wireMeshes: [],
  liquids: new Uint8Array(4),
  fencePosts: [],
  occluders: new Uint8Array([0, 1, 1, 1]),
  rampBlocks,
  blend: new Uint8Array([0, 1, 2, 0]),
};
const TOP = 4;

const meshOf = (world: World, [cx, cy, cz]: Vec3): MeshData => {
  const [neighbourhood] = new SentChunks((chunk) => playerWorkIn(world, chunk)).send(world, [cx, cy, cz], -10);
  const key = `${cx},${cy},${cz}`;
  return buildRequestedMesh(
    init,
    new HeldChunks().receive({ type: 'mesh', key, version: 0, neighbourhood, slopes: true }),
  );
};

/** Grass west of the seam between chunks -1 and 0 and rock east of it, one block thick, over a few cells of z. */
const groundAcrossSeam = (): World => {
  const world = new World();
  for (let x = -CHUNK; x < CHUNK; x++) {
    for (let z = 0; z < CHUNK; z++) {
      world.setBlock(x, TOP, z, x < 0 ? GRASS : ROCK);
    }
  }
  return world;
};

describe('mesh invalidation', () => {
  it('re-meshes the chunk across a seam whose border a far edit turns into a slope', () => {
    const world = groundAcrossSeam();
    const west: Vec3 = [-1, 0, 0];
    const before = meshOf(world, west);
    // The raised block eases the rock cells beside the seam into a slope, which is the farthest an edit reaches.
    const stale = world.setBlock(MESH_REACH, TOP + 1, CHUNK / 2, RAISED);
    const redrawn = stale.some((chunk) => chunk.join() === west.join());
    const fresh = meshOf(world, west);
    expect(fresh.blend, 'the edit must change the west chunk, or this proves nothing').not.toEqual(before.blend);
    expect(redrawn).toBe(true);
  });
});
