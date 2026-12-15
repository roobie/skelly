import { describe, expect, it } from 'vitest';
import { extractPadded } from '../src/core/meshInput.ts';
import { BLEND_NEIGHBOURS, blendClassAt } from '../src/core/softEdge.ts';
import { buildMesh, type MeshData } from '../src/mesh.ts';
import { CHUNK, type Vec3, World } from '../src/world.ts';

// Blocks 1, 2 and 4 are three soft surfaces, 3 a surface that keeps hard edges. The tests own their classes and colours.
const [GRASS, ROCK, TRACK, HEATH] = [1, 2, 3, 4];
const blend = new Uint8Array([0, 1, 2, 0, 3]);
const colors = new Uint8Array(15).fill(120);
const TOP = 2;

interface TopFace {
  x: number;
  z: number;
  width: number;
  depth: number;
  word: number;
}

/** A flat field `size` cells square from the origin of the chunk, `block(x, z)` deciding what each cell holds. */
const field = (size: number, block: (x: number, z: number) => number, world = new World(), at: Vec3 = [0, 0, 0]) => {
  for (let x = 0; x < size; x++) {
    for (let z = 0; z < size; z++) {
      world.setBlock(at[0] + x, TOP, at[2] + z, block(x, z));
    }
  }
  return world;
};

/** The upward faces of a chunk's mesh with the word each carries on its first vertex, and the extent of the quad. */
const topFaces = (world: World, coords: Vec3, options = { blend }): TopFace[] => {
  const mesh: MeshData = buildMesh(extractPadded(world, coords), colors, options);
  const faces: TopFace[] = [];
  for (let quad = 0; quad < mesh.positions.length / 12; quad++) {
    const first = quad * 4;
    if (mesh.normals[first * 3 + 1]! <= 0) {
      continue;
    }
    const xs = [0, 1, 2, 3].map((corner) => mesh.positions[(first + corner) * 3]!);
    const zs = [0, 1, 2, 3].map((corner) => mesh.positions[(first + corner) * 3 + 2]!);
    const word = [0, 1, 2, 3].reduce((sum, byte) => sum + mesh.blend[first * 4 + byte]! * 2 ** (8 * byte), 0);
    faces.push({
      x: Math.min(...xs),
      z: Math.min(...zs),
      width: Math.max(...xs) - Math.min(...xs),
      depth: Math.max(...zs) - Math.min(...zs),
      word,
    });
  }
  return faces;
};

const faceAt = (faces: TopFace[], x: number, z: number) => {
  const found = faces.find((face) => face.x <= x && x < face.x + face.width && face.z <= z && z < face.z + face.depth);
  if (!found) {
    throw new Error(`no top face at ${x},${z}`);
  }
  return found;
};

/** The class a face carries for the neighbour at (dx, dz), 0 when it names none. */
const classToward = (word: number, dx: number, dz: number) =>
  blendClassAt(word, 1 + BLEND_NEIGHBOURS.findIndex(([x, z]) => x === dx && z === dz));

describe('soft border words', () => {
  it('leaves a uniform field greedy-merged, carrying nothing', () => {
    const faces = topFaces(
      field(16, () => GRASS),
      [0, 0, 0],
    );
    expect(faces).toHaveLength(1);
    expect(faces[0]!.word).toBe(0);
  });

  it('names each side of a border with the other surface and keeps the faces on it single cells', () => {
    const faces = topFaces(
      field(16, (x) => (x < 8 ? GRASS : ROCK)),
      [0, 0, 0],
    );
    const grassEdge = faceAt(faces, 7, 5);
    const rockEdge = faceAt(faces, 8, 5);
    expect([grassEdge.width, grassEdge.depth]).toEqual([1, 1]);
    expect([rockEdge.width, rockEdge.depth]).toEqual([1, 1]);
    expect(blendClassAt(grassEdge.word, 0)).toBe(blend[GRASS]);
    expect(classToward(grassEdge.word, 1, 0)).toBe(blend[ROCK]);
    expect(classToward(grassEdge.word, -1, 0)).toBe(0);
    expect(blendClassAt(rockEdge.word, 0)).toBe(blend[ROCK]);
    expect(classToward(rockEdge.word, -1, 0)).toBe(blend[GRASS]);
    // Away from the border the faces still merge, far fewer than one per cell.
    expect(faceAt(faces, 2, 5).word).toBe(0);
    expect(faceAt(faces, 12, 5).word).toBe(0);
    expect(faces.length).toBeLessThan(16 * 16 - 16);
  });

  it('names a diagonal neighbour alone at a corner', () => {
    const faces = topFaces(
      field(8, (x, z) => (x === 4 && z === 4 ? ROCK : GRASS)),
      [0, 0, 0],
    );
    const corner = faceAt(faces, 3, 3);
    expect(classToward(corner.word, 1, 1)).toBe(blend[ROCK]);
    for (const [dx, dz] of BLEND_NEIGHBOURS.filter(([x, z]) => x !== 1 || z !== 1)) {
      expect(classToward(corner.word, dx, dz), `toward ${dx},${dz}`).toBe(0);
    }
  });

  it('draws no border to a surface that keeps hard edges', () => {
    const faces = topFaces(
      field(16, (x) => (x < 8 ? GRASS : TRACK)),
      [0, 0, 0],
    );
    expect(faceAt(faces, 7, 5).word).toBe(0);
    expect(faceAt(faces, 8, 5).word).toBe(0);
  });

  it('draws no border across a step, seen from the foot or from the top', () => {
    const world = field(16, (x) => (x < 8 ? GRASS : ROCK));
    for (let z = 0; z < 16; z++) {
      for (let x = 8; x < 16; x++) {
        world.setBlock(x, TOP + 1, z, ROCK);
      }
    }
    const faces = topFaces(world, [0, 0, 0]);
    expect(faceAt(faces, 7, 5).word).toBe(0);
    expect(faces.filter((face) => face.word !== 0)).toEqual([]);
  });

  it('agrees on both sides of a chunk seam, whichever chunk meshes it', () => {
    const world = new World();
    field(8, () => GRASS, world, [CHUNK - 8, 0, 0]);
    field(8, () => ROCK, world, [CHUNK, 0, 0]);
    const west = faceAt(topFaces(world, [0, 0, 0]), CHUNK - 1, 3);
    const east = faceAt(topFaces(world, [1, 0, 0]), 0, 3);
    expect(classToward(west.word, 1, 0)).toBe(blend[ROCK]);
    expect(classToward(east.word, -1, 0)).toBe(blend[GRASS]);
  });

  it('follows a changed neighbour when the chunk is meshed again', () => {
    const world = field(8, () => GRASS);
    expect(faceAt(topFaces(world, [0, 0, 0]), 7, 3).word).toBe(0);
    world.setBlock(8, TOP, 3, ROCK);
    expect(classToward(faceAt(topFaces(world, [0, 0, 0]), 7, 3).word, 1, 0)).toBe(blend[ROCK]);
  });

  it('stays hard everywhere without a class table', () => {
    const faces = topFaces(
      field(16, (x) => (x < 8 ? GRASS : ROCK)),
      [0, 0, 0],
      { blend: undefined as never },
    );
    expect(faces.length).toBeGreaterThan(0);
    expect(faces.every((face) => face.word === 0)).toBe(true);
  });

  it('gives every face at a three-class corner the other two classes, within a chunk and across chunk seams', () => {
    // Grass west of the corner, rock north-east of it and heath south-east, so the four cells round the corner meet all three.
    const around = (corner: Vec3): [number, number][] => [
      [corner[0] - 1, corner[2] - 1],
      [corner[0] - 1, corner[2]],
      [corner[0], corner[2] - 1],
      [corner[0], corner[2]],
    ];
    for (const corner of [
      [8, 0, 8],
      [CHUNK, 0, CHUNK],
    ] as Vec3[]) {
      const eastOfCorner = (z: number) => (z < 8 ? ROCK : HEATH);
      const world = field(16, (x, z) => (x < 8 ? GRASS : eastOfCorner(z)), new World(), [
        corner[0] - 8,
        0,
        corner[2] - 8,
      ]);
      for (const [x, z] of around(corner)) {
        const face = faceAt(
          topFaces(world, [Math.floor(x / CHUNK), 0, Math.floor(z / CHUNK)]),
          x - CHUNK * Math.floor(x / CHUNK),
          z - CHUNK * Math.floor(z / CHUNK),
        );
        const named = new Set([
          blendClassAt(face.word, 0),
          ...BLEND_NEIGHBOURS.map((_, at) => blendClassAt(face.word, at + 1)),
        ]);
        named.delete(0);
        expect([...named].sort(), `the cell at ${x},${z} of the corner at ${corner[0]},${corner[2]}`).toEqual(
          [blend[GRASS], blend[ROCK], blend[HEATH]].sort(),
        );
      }
    }
  });
});
