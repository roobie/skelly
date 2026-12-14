import { describe, expect, it } from 'vitest';
import type { Vec3 } from '../src/core/coords.ts';
import type { MeshData } from '../src/core/mesher.ts';
import { RAMP_BOX, rampReadFrom } from '../src/core/meshInput.ts';
import { RampGround } from '../src/core/rampGround.ts';
import { playerWorkIn, type RampRead, rampField } from '../src/core/rampSurface.ts';
import { MESH_REACH, World } from '../src/core/world.ts';
import type { MesherInit } from '../src/game/mesherProtocol.ts';
import { buildRequestedMesh, HeldChunks } from '../src/game/meshRequest.ts';
import { SentChunks } from '../src/game/sentChunks.ts';

const [GROUND, RAISED, HARD] = [1, 2, 3];
/** Fixture blocks: two ramp-bearing blocks of different look, and one that keeps square edges. */
const rampBlocks: RampRead['blocks'] = [
  { solid: false },
  { solid: true, rampLength: MESH_REACH },
  { solid: true, rampLength: MESH_REACH },
  { solid: true },
];
const colors = new Uint8Array([0, 0, 0, 40, 160, 40, 220, 200, 120, 120, 120, 120]);
const patterns = new Uint8Array([0, 4, 9, 0]);
const init: MesherInit = {
  type: 'init',
  colors,
  patterns,
  weatherable: new Uint8Array(4),
  wireMeshes: [],
  liquids: new Uint8Array(4),
  fencePosts: [],
  occluders: new Uint8Array([0, 1, 1, 1]),
  rampBlocks,
};

/** Bounds of the slab every case builds on, inside chunk (0, 0, 0) with open air around it. */
const [LO, HI, TOP] = [4, 28, 4];

/** A world holding a slab of ground, `depth` blocks thick with its top row at `TOP`, from `LO` to `HI` on x and z. */
const slab = (depth: number): World => {
  const world = new World();
  for (let y = TOP - depth + 1; y <= TOP; y++) {
    for (let x = LO; x < HI; x++) {
      for (let z = LO; z < HI; z++) {
        world.setBlock(x, y, z, GROUND);
      }
    }
  }
  return world;
};

/** Chunk (0, 0, 0)'s mesh as the game requests it with slopes drawn, with the world's player work. */
const meshOf = (world: World): MeshData => {
  const [neighbourhood] = new SentChunks((chunk) => playerWorkIn(world, chunk)).send(world, [0, 0, 0], -10);
  const request = new HeldChunks().receive({ type: 'mesh', key: '0,0,0', version: 0, neighbourhood, slopes: true });
  return buildRequestedMesh(init, request);
};

const point = (mesh: MeshData, vertex: number): Vec3 => [
  mesh.positions[3 * vertex]!,
  mesh.positions[3 * vertex + 1]!,
  mesh.positions[3 * vertex + 2]!,
];

/** Vertices of triangles that lean, so they belong to a slope's top rather than any block face. */
const slopeVertices = (mesh: MeshData): number[] => {
  const out = new Set<number>();
  for (let vertex = 0; vertex < mesh.positions.length / 3; vertex++) {
    const normal = [0, 1, 2].map((axis) => mesh.normals[3 * vertex + axis]!);
    if (normal.filter((component) => component !== 0).length > 1) {
      out.add(vertex);
    }
  }
  return [...out];
};

const slopeTriangles = (mesh: MeshData): number => {
  const vertices = new Set(slopeVertices(mesh));
  let count = 0;
  for (let at = 0; at < mesh.indices.length; at += 3) {
    count += vertices.has(mesh.indices[at]!) ? 1 : 0;
  }
  return count;
};

const key = (p: Vec3): string => p.map((value) => value.toFixed(5)).join(',');

/**
 * Every edge's pieces, with each edge split wherever another vertex lies on it, so a long merged face beside short ones
 * still counts as meeting them. A closed surface wound outward uses each piece once each way.
 */
const unmatchedEdges = (mesh: MeshData): string[] => {
  const points = new Map<string, Vec3>();
  for (let vertex = 0; vertex < mesh.positions.length / 3; vertex++) {
    points.set(key(point(mesh, vertex)), point(mesh, vertex));
  }
  const unique = [...points.values()];
  const pieces = new Map<string, number>();
  const piecesOf = (a: Vec3, b: Vec3): Vec3[] => {
    const along: Vec3 = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
    const length2 = along[0] ** 2 + along[1] ** 2 + along[2] ** 2;
    const inner = unique
      .map((p): [number, Vec3] => {
        const t = ((p[0] - a[0]) * along[0] + (p[1] - a[1]) * along[1] + (p[2] - a[2]) * along[2]) / length2;
        const off = [0, 1, 2].map((axis) => a[axis]! + t * along[axis]! - p[axis]!);
        return [Math.hypot(...off) < 1e-4 && t > 1e-6 && t < 1 - 1e-6 ? t : Number.NaN, p];
      })
      .filter(([t]) => !Number.isNaN(t))
      .sort(([s], [t]) => s - t)
      .map(([, p]) => p);
    return [a, ...inner, b];
  };
  for (let at = 0; at < mesh.indices.length; at += 3) {
    const corners = [0, 1, 2].map((corner) => point(mesh, mesh.indices[at + corner]!));
    for (let edge = 0; edge < 3; edge++) {
      const chain = piecesOf(corners[edge]!, corners[(edge + 1) % 3]!);
      for (let piece = 0; piece + 1 < chain.length; piece++) {
        const name = `${key(chain[piece]!)}>${key(chain[piece + 1]!)}`;
        pieces.set(name, (pieces.get(name) ?? 0) + 1);
      }
    }
  }
  return [...pieces].flatMap(([name, count]) => {
    const [from, to] = name.split('>');
    return count === 1 && pieces.get(`${to}>${from}`) === 1 ? [] : [name];
  });
};

describe('ramp mesh', () => {
  it('closes the surface around a cone and a corner where a rise meets a drop', () => {
    const world = slab(1);
    world.setBlock(16, TOP + 1, 16, RAISED);
    // A raised block and a hole meet at one corner, so the slopes beside both keep a step there.
    world.setBlock(8, TOP + 1, 8, RAISED);
    world.setBlock(9, TOP, 9, 0);
    const mesh = meshOf(world);
    expect(slopeTriangles(mesh)).toBeGreaterThan(0);
    expect(unmatchedEdges(mesh)).toEqual([]);
  });

  it("draws a slope in its ground's pattern, its colour moving toward the raised block's with its rise", () => {
    const world = slab(1);
    world.setBlock(16, TOP + 1, 16, RAISED);
    const mesh = meshOf(world);
    const vertices = slopeVertices(mesh);
    expect(vertices.length).toBeGreaterThan(0);
    const raised = [...colors.subarray(3 * RAISED, 3 * RAISED + 3)];
    const gap = (vertex: number) => Math.hypot(...raised.map((channel, at) => channel - mesh.colors[3 * vertex + at]!));
    const byRise = new Map<number, number>();
    for (const vertex of vertices) {
      expect(mesh.patterns[vertex]).toBe(patterns[GROUND]);
      byRise.set(point(mesh, vertex)[1] - (TOP + 1), gap(vertex));
    }
    const rising = [...byRise].sort(([a], [b]) => a - b);
    expect(rising[0]![0]).toBe(0);
    expect(rising[0]![1]).toBeCloseTo(
      Math.hypot(...raised.map((channel, at) => channel - colors[3 * GROUND + at]!)),
      0,
    );
    for (let at = 1; at < rising.length; at++) {
      expect(rising[at]![1]).toBeLessThan(rising[at - 1]![1]);
    }
  });

  it('keeps hard borders on a slope and across the step it climbs', () => {
    const world = slab(1);
    world.setBlock(16, TOP + 1, 16, RAISED);
    const [neighbourhood] = new SentChunks((chunk) => playerWorkIn(world, chunk)).send(world, [0, 0, 0], -10);
    const request = new HeldChunks().receive({ type: 'mesh', key: '0,0,0', version: 0, neighbourhood, slopes: true });
    const mesh = buildRequestedMesh({ ...init, blend: new Uint8Array([0, 1, 2, 0]) }, request);
    expect(slopeVertices(mesh).length).toBeGreaterThan(0);
    expect([...mesh.blend].filter((byte) => byte !== 0)).toEqual([]);
  });

  it('draws a straight bank in fewer triangles than two per slope cell', () => {
    const world = slab(1);
    for (let z = LO; z < HI; z++) {
      world.setBlock(16, TOP + 1, z, RAISED);
    }
    const [neighbourhood] = new SentChunks().send(world, [0, 0, 0], -10);
    const received = new HeldChunks().receive({ type: 'mesh', key: '0,0,0', version: 0, neighbourhood });
    const cells = rampField(rampReadFrom(received.neighbourhood, rampBlocks), RAMP_BOX).cells.length;
    expect(slopeTriangles(meshOf(world))).toBeLessThan(2 * cells);
  });

  it('leaves a wall face whole and merged where the slope beside it does not rise along it', () => {
    // A bank's slope runs down toward a hard wall and meets it at the slope's foot, at its ground's height.
    const [bankX, wallX] = [16, 16 - MESH_REACH - 1];
    const world = slab(1);
    for (let z = LO; z < HI; z++) {
      world.setBlock(bankX, TOP + 1, z, RAISED);
      world.setBlock(wallX, TOP + 1, z, HARD);
      world.setBlock(wallX, TOP + 2, z, HARD);
    }
    const mesh = meshOf(world);
    expect(slopeTriangles(mesh)).toBeGreaterThan(0);
    let wallTriangles = 0;
    for (let at = 0; at < mesh.indices.length; at += 3) {
      const vertex = mesh.indices[at]!;
      const facesOut = mesh.normals[3 * vertex]! > 0 && mesh.normals[3 * vertex + 1] === 0;
      wallTriangles += facesOut && point(mesh, vertex)[0] === wallX + 1 ? 1 : 0;
    }
    // Cut into a piece per cell, the wall's face would cost at least two triangles for each one along it.
    expect(wallTriangles).toBeGreaterThan(0);
    expect(wallTriangles).toBeLessThan(2 * (HI - LO));
  });

  it('draws no slope into a pit the player dug, as it does into one left open', () => {
    // The slab's top row stands one block above the pit's floor all round, the only rise in the scene. The pit is
    // wide enough that its slopes lean rather than fill it level.
    const pit = (empty: (world: World, x: number, z: number) => void) => {
      const world = slab(2);
      for (let x = 15; x < 18; x++) {
        for (let z = 15; z < 18; z++) {
          empty(world, x, z);
        }
      }
      return slopeVertices(meshOf(world)).length;
    };
    expect(pit((world, x, z) => world.setBlock(x, TOP, z, 0))).toBeGreaterThan(0);
    expect(pit((world, x, z) => world.dig(x, TOP, z))).toBe(0);
  });

  it('skips no slope whose ground or open air lies in a neighbouring chunk, in the mesh or the simulation', () => {
    // Each world holds its slopes where the chunk's own blocks alone show no ground that bears one.
    const fill = (world: World, [x0, y0, z0]: Vec3, [x1, y1, z1]: Vec3, id: number) => {
      for (let y = y0; y < y1; y++) {
        for (let z = z0; z < z1; z++) {
          for (let x = x0; x < x1; x++) {
            world.setBlock(x, y, z, id);
          }
        }
      }
    };
    // Ground and its bank wholly in the chunk beside, sloping onto the column of it the box takes in.
    const beside = new World();
    fill(beside, [-12, 0, LO], [0, 1, HI], GROUND);
    fill(beside, [-6, 1, LO], [-5, 2, HI], RAISED);
    // The chunk solid ground to its top, open only to the chunk above, where the bank stands.
    const solid = new World();
    fill(solid, [...RAMP_BOX.min], [...RAMP_BOX.max], GROUND);
    solid.setBlock(16, RAMP_BOX.max[1], 16, RAISED);
    for (const world of [beside, solid]) {
      const [neighbourhood] = new SentChunks().send(world, [0, 0, 0], -10);
      const received = new HeldChunks().receive({ type: 'mesh', key: '0,0,0', version: 0, neighbourhood });
      const read = rampReadFrom(received.neighbourhood, rampBlocks);
      const cellByCell: RampRead = { blocks: read.blocks, blockAt: read.blockAt, hard: read.hard };
      const field = rampField(read, RAMP_BOX);
      expect(field.cells.length).toBeGreaterThan(0);
      expect(field).toEqual(rampField(cellByCell, RAMP_BOX));
      // The simulation builds a field per chunk from the world's own chunks, so each slope is its chunk's to keep.
      const ground = new RampGround(world, rampBlocks);
      expect(field.cells.map(({ x, y, z }) => ground.slopeAt(x, y + 1, z))).toEqual(field.cells);
      ground.dispose();
    }
  });
});
