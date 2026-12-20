// Greedy voxel mesher with per-vertex ambient occlusion.
// Pure: takes a padded block array (see world.ts) and returns typed arrays for the GPU.
//
// Visible faces are collected slice by slice into a 32 × 32 mask, keyed by block id
// and the AO of the face's four corners. Neighbouring faces with the same key merge
// into one quad, but only along an axis the AO doesn't change on, so a merged quad
// shades exactly like the separate faces would. Per-block colour variation happens
// in the fragment shader (render/chunks.ts), so it doesn't stop faces merging.
//
// Each face corner also gets a wide-radius occlusion level (occlusion.ts), kept in a second mask
// with the same merge rule. It is the ambient factor only; it never touches the vertex colours.
//
// Where the request carries a ramp field, slopes replace the tops they lie on and trim the faces
// they lie against (rampMesh.ts).

import { CHUNK, type Vec3 } from './coords.ts';
import { deriveFencePosts, type FencePostDefs } from './fencePosts.ts';
import { BEDROCK, type LiquidSurfaces, PADDED, paddedIndex } from './meshInput.ts';
import {
  boxSum,
  buildSums,
  makeSums,
  OCCLUSION_RADIUS,
  OPEN_LEVEL,
  occlusionByte,
  occlusionLevel,
  WIDE,
  wideIndex,
} from './occlusion.ts';
import { rampMesh, risingSides, type SlopePolygon, sideBit, type TrimmedFace } from './rampMesh.ts';
import type { RampField } from './rampSurface.ts';
import { BLOCK_PATTERNS } from './schema/blocks.ts';
import { BLEND_NEIGHBOURS, blendBytes, packBlend } from './softEdge.ts';
import { type StrutShape, strutFaces } from './strutShape.ts';
import { deepWater, waterDepth } from './water.ts';
import { type Point2, type WireMeshes, wirePolygons } from './wireMesh.ts';

export interface MeshData {
  positions: Float32Array; // chunk-local, 3 per vertex
  normals: Int8Array; // 3 per vertex, sign vectors normalized by the renderer
  cellOffsets: Float32Array; // 3 per vertex, position minus an owning-cell sample
  colors: Uint8Array; // RGB, 3 per vertex
  patterns: Uint8Array; // surface pattern id (schema.ts BLOCK_PATTERNS), 1 per vertex; constant per quad
  weatherable: Uint8Array; // content-owned render-weathering flag, 1 per vertex; constant per quad
  blend: Uint8Array; // the surface classes around a border face (softEdge.ts), 4 bytes per vertex; 0 away from borders
  occlusion: Uint8Array; // wide-radius ambient factor, normalized (255 = 1), 1 per vertex
  weathering: Float32Array; // rain exposure and nearby ground, 2 per vertex
  indices: Uint32Array;
}

type Axis = 0 | 1 | 2;

interface Face {
  /** Axis the face points along, its sign, and the two in-plane axes (u × v points along +d). */
  d: Axis;
  u: Axis;
  v: Axis;
  s: 1 | -1;
  normal: Vec3;
  /** Corners as (u, v) in {0, 1}, counter-clockwise seen from outside. */
  uv: [number, number][];
  /** Offsets in the padded array: to the cell in front of the face, and per corner to its two side cells. */
  front: number;
  side1: number[];
  side2: number[];
  /** Index into `uv` (and so into the per-corner key fields) of the corner at (cu, cv), at cu + 2 * cv. */
  cornerAt: number[];
  /** For a side face, the `risingSides` bit of the slope cell in front of it: the side that faces back at it. */
  slopeSide: number;
}

/** Padded-array index step along x, y and z (see paddedIndex). */
const STRIDE: readonly number[] = [1, PADDED * PADDED, PADDED];

const FACES: Face[] = [];
for (const d of [0, 1, 2] as const) {
  const u = ((d + 1) % 3) as Axis;
  const v = ((d + 2) % 3) as Axis;
  for (const s of [1, -1] as const) {
    const uv: [number, number][] = [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ];
    if (s < 0) {
      uv.reverse();
    }
    const normal: Vec3 = [0, 0, 0];
    normal[d] = s;
    FACES.push({
      d,
      u,
      v,
      s,
      normal,
      uv,
      front: s * STRIDE[d]!,
      side1: uv.map(([cu]) => (cu ? 1 : -1) * STRIDE[u]!),
      side2: uv.map(([, cv]) => (cv ? 1 : -1) * STRIDE[v]!),
      cornerAt: [0, 1, 2, 3].map((i) => uv.findIndex(([a, b]) => a + 2 * b === i)),
      slopeSide: d === 1 ? 0 : sideBit(-normal[0], -normal[2]),
    });
  }
}

/** Vertex brightness for 0..3 unoccluded neighbours. */
const AO_LEVELS = [0.5, 0.68, 0.84, 1];

/**
 * Three masks describe a face. Mask keys: block id in the high bits, then 2 bits of AO per corner in
 * `uv` order. Occlusion keys: 3 bits of occlusion level per corner in `uv` order (6 levels fit). Blend
 * keys: the surface classes around an up face on a soft border (`blendKey`), else 0. Faces merge only
 * when all three keys are equal and the blend key is 0.
 */
const aoAt = (key: number, corner: number): number => (key >> (2 * corner)) & 3;
const OCC_BITS = 3;
const occAt = (occ: number, corner: number): number => (occ >> (OCC_BITS * corner)) & ((1 << OCC_BITS) - 1);

/**
 * Whether AO and occlusion are the same at both ends along u (then the quad may grow along u), or
 * along v. Corners are read as (cu, cv) pairs: u-flat means (0,0)=(1,0) and (0,1)=(1,1).
 */
const flatAlong = (face: Face, key: number, occ: number, axis: 'u' | 'v'): boolean => {
  const c = face.cornerAt;
  const [a, b, d, e] = axis === 'u' ? [c[0]!, c[1]!, c[2]!, c[3]!] : [c[0]!, c[2]!, c[1]!, c[3]!];
  return (
    aoAt(key, a) === aoAt(key, b) &&
    aoAt(key, d) === aoAt(key, e) &&
    occAt(occ, a) === occAt(occ, b) &&
    occAt(occ, d) === occAt(occ, e)
  );
};

interface Context {
  padded: Uint16Array;
  wireMeshes: WireMeshes;
  struts: readonly (StrutShape | undefined)[];
  cellOffsets: number[];
  liquids: LiquidSurfaces;
  belowBorder: MeshOptions['belowBorder'];
  /** Summed-volume table over the wide solidity array, or undefined when none was given (no occlusion). */
  sums: Int32Array | undefined;
  colors: Uint8Array;
  patterns: Uint8Array;
  weatherable: Uint8Array;
  /** The soft-edge class per block id (`blendClasses`), or none to leave every border hard. */
  blend: Uint8Array;
  mask: Int32Array;
  occMask: Int32Array;
  /** Per face of the slice, its packed neighbour classes (`packBlend`), 0 for a face with no differing neighbour. */
  blendMask: Int32Array;
  /** Occlusion level per vertex of the current slice, (CHUNK + 1)² of them; see occlusionKey. */
  vertexLevels: Uint8Array;
  positions: number[];
  normals: number[];
  vcolors: number[];
  vpatterns: number[];
  vweatherable: number[];
  vblend: number[];
  voccs: number[];
  vweather: number[];
  indices: number[];
  wide: Uint8Array | undefined;
  /** Nonzero at the padded index of each ground block a slope lies on: `SLOPE_GROUND` with its `risingSides`. */
  rampGround: Uint8Array;
}

export interface MeshOptions {
  /** The chunk's ramp field in chunk-local coordinates, over at least `packages/engine/src/core/meshInput.ts`, `RAMP_BOX`. */
  ramps?: RampField;
  origin?: Vec3;
  fencePosts?: FencePostDefs;
  wireMeshes?: WireMeshes;
  struts?: readonly (StrutShape | undefined)[];
  /** Liquid surfaces per block id (`blockLiquids`). */
  liquids?: LiquidSurfaces;
  /** The second layer below the chunk, beyond the one-cell face culling border. */
  belowBorder?: (x: number, z: number) => number;
  patterns?: Uint8Array;
  wide?: Uint8Array;
  weatherable?: Uint8Array;
  /** The soft-edge class per block id (`blendClasses`); without it every border between surfaces stays hard. */
  blend?: Uint8Array;
}

/** Reused between builds: one worker builds one mesh at a time. */
const SUMS = makeSums();
/** Scratch for a box query: [lo, hi) per axis, x y z. */
const RANGE = new Int32Array(6);

/**
 * 1 if the padded cell holds a block that hides faces next to it, else 0. A liquid is open like air,
 * so a lake bed keeps its faces and its AO.
 */
const solid = (ctx: Context, index: number): number => {
  const id = ctx.padded[index]!;
  return id === 0 || ctx.wireMeshes[id] || ctx.struts[id] || ctx.liquids[id] ? 0 : 1;
};

/**
 * Mask key for one face of the block at padded index `base`, or 0 if that face is hidden or a slope stands in for it
 * (see `emitRamps`). Hot path: index arithmetic only, no allocation.
 */
const faceKey = (ctx: Context, face: Face, base: number): number => {
  const sloped =
    face === UP
      ? ctx.rampGround[base]
      : ((ctx.rampGround[base + face.front - STRIDE[1]!] ?? 0) & face.slopeSide) !== 0 && solid(ctx, base);
  return sloped ? 0 : blockFaceKey(ctx, face, base);
};

// The surface must split greedy quads at the shelf edge. The low bytes already hold AO and the block id.
const SHELF = 1 << 24;
const DEEP = 1 << 25;
const blockId = (key: number) => (key >> 8) & 0xff_ff;
const surfaceLook = (ctx: Context, key: number) => {
  if (!(key & (SHELF | DEEP))) {
    return;
  }
  const faces = ctx.liquids[blockId(key)]!;
  return key & SHELF ? faces.shelf : faces.deep;
};

const quadColour = (ctx: Context, id: number, k: number, pattern: number) => {
  for (let channel = 0; channel < 3; channel++) {
    ctx.vcolors.push(Math.min(255, ctx.colors[id * 3 + channel]! * k));
  }
  ctx.vpatterns.push(pattern);
};

const liquidSurface = (ctx: Context, base: number) => {
  const depth = waterDepth((layers) => {
    const index = base - layers * PADDED * PADDED;
    const id =
      index >= 0
        ? ctx.padded[index]!
        : (ctx.belowBorder?.((base % PADDED) - 1, (Math.floor(base / PADDED) % PADDED) - 1) ?? 0);
    return Boolean(ctx.liquids[id]);
  });
  return deepWater(depth) ? DEEP : SHELF;
};

/** `faceKey` for a block drawn as a cube, which a slope does not reach. */
const blockFaceKey = (ctx: Context, face: Face, base: number): number => {
  const { padded } = ctx;
  const id = padded[base]!;
  if (id === 0 || id === BEDROCK || ctx.struts[id]) {
    return 0;
  }
  const front = base + face.front;
  if (solid(ctx, front) || (padded[front] === id && (ctx.wireMeshes[id] || ctx.liquids[id]))) {
    return 0;
  }
  let key = id << 8;
  if (face === UP && ctx.liquids[id]) {
    key |= liquidSurface(ctx, base);
  }
  for (let corner = 0; corner < 4; corner++) {
    const a = face.side1[corner]!;
    const b = face.side2[corner]!;
    const s1 = solid(ctx, front + a);
    const s2 = solid(ctx, front + b);
    const level = s1 && s2 ? 0 : 3 - (s1 + s2 + solid(ctx, front + a + b));
    key |= level << (2 * corner);
  }
  return key;
};

/**
 * The packed neighbour classes of the upward face of the block at padded index `base`, or 0 where it has no soft border:
 * a neighbour counts when it is another soft-edge surface whose own top is open and level with this one's, and is not
 * eased into a slope. A step up or down is a hard riser, a cliff or a wall, and no border is drawn across it. Reads the
 * padded array, so both faces of a seam, whichever chunk meshes them, see each other.
 */
const blendKey = (ctx: Context, base: number): number => {
  const own = ctx.blend[ctx.padded[base]!] ?? 0;
  if (own === 0) {
    return 0;
  }
  let differs = false;
  const neighbours = BLEND_NEIGHBOURS.map(([dx, dz]) => {
    const at = base + dx * STRIDE[0]! + dz * STRIDE[2]!;
    const cls = ctx.blend[ctx.padded[at]!] ?? 0;
    const level = cls !== 0 && cls !== own && !solid(ctx, at + STRIDE[1]!) && !ctx.rampGround[at];
    differs ||= level;
    return level ? cls : 0;
  });
  return differs ? packBlend(own, neighbours) : 0;
};

/**
 * Occlusion key for the unit face at (slice, u, v): the level at each corner, from the solid fraction of
 * the box in front of the face. The box starts at the front cell and runs R cells along the normal, and
 * spans R cells either side of the corner on both tangent axes (a half-space, centred on the vertex).
 * It depends only on the vertex and the normal, so the faces around a vertex agree on its value and a
 * merged quad's corners equal what separate faces would get. Hot path: no allocation.
 *
 * The solidity array has a border of R, so chunk-local coordinate c is c + R in it; box limits below are
 * already shifted. Along the normal: a + face (s > 0) covers local [plane, plane + R), a - face covers
 * [plane - R, plane).
 */
const vertexOcclusion = (sums: Int32Array, face: Face, slice: number, vertex: number): number => {
  const r = OCCLUSION_RADIUS;
  const vu = vertex % (CHUNK + 1);
  const vv = Math.floor(vertex / (CHUNK + 1));
  const plane = slice + (face.s > 0 ? 1 : 0);
  const along = face.s > 0 ? plane + r : plane;
  RANGE[2 * face.d] = along;
  RANGE[2 * face.d + 1] = along + r;
  RANGE[2 * face.u] = vu;
  RANGE[2 * face.u + 1] = vu + 2 * r;
  RANGE[2 * face.v] = vv;
  RANGE[2 * face.v + 1] = vv + 2 * r;
  return occlusionLevel(boxSum(sums, RANGE));
};

/** Marks a vertex of the slice's grid whose level hasn't been computed yet. */
const UNSET = 255;

/**
 * Occlusion key of the unit face at `cell` (u + CHUNK * v) of a slice: the level at each corner. The
 * four faces around a vertex share its level, so levels are computed once per vertex per slice and
 * cached in `ctx.vertexLevels` (cleared by fillMask).
 */
const occlusionKey = (ctx: Context, face: Face, slice: number, cell: number): number => {
  const u = cell % CHUNK;
  const v = Math.floor(cell / CHUNK);
  let occ = 0;
  for (let corner = 0; corner < 4; corner++) {
    const uv = face.uv[corner]!;
    const vertex = u + uv[0]! + (CHUNK + 1) * (v + uv[1]!);
    let level = ctx.vertexLevels[vertex]!;
    if (level === UNSET) {
      level = vertexOcclusion(ctx.sums!, face, slice, vertex);
      ctx.vertexLevels[vertex] = level;
    }
    occ |= level << (OCC_BITS * corner);
  }
  return occ;
};

/** The occlusion key of a face with no occlusion data: every corner fully open. */
const OPEN_KEY = [0, 1, 2, 3].reduce((key, corner) => key | (OPEN_LEVEL << (OCC_BITS * corner)), 0);

const wideSolidAt = (wide: Uint8Array, x: number, y: number, z: number): boolean =>
  x >= 0 && x < WIDE && y >= 0 && y < WIDE && z >= 0 && z < WIDE && wide[wideIndex(x, y, z)] !== 0;

// biome-ignore lint/complexity/useMaxParams: Numeric cell coordinates avoid a per-vertex tuple allocation.
const shelteredFromRain = (wide: Uint8Array, face: Face, x: number, y: number, z: number): boolean => {
  const across = face.d === 0 ? 2 : 0;
  for (let height = 0; height < 3; height++) {
    for (let side = -1; side <= 1; side++) {
      if (wideSolidAt(wide, x + (across === 0 ? side : 0), y + height, z + (across === 2 ? side : 0))) {
        return true;
      }
    }
  }
  return false;
};

const groundProximity = (wide: Uint8Array, x: number, y: number, z: number): number => {
  for (let down = 0; down < OCCLUSION_RADIUS; down++) {
    if (wideSolidAt(wide, x, y - down - 1, z)) {
      return 1 - down / OCCLUSION_RADIUS;
    }
  }
  return 0;
};

/** Grid-derived rain exposure and ground proximity at a face vertex; the shader supplies patch detail. */
// biome-ignore lint/complexity/useMaxParams: Numeric coordinates avoid a per-vertex tuple allocation.
const weatherAt = (
  target: number[],
  wide: Uint8Array | undefined,
  face: Face,
  px: number,
  py: number,
  pz: number,
): void => {
  if (!wide || face.d === 1) {
    target.push(1, 0);
    return;
  }
  const r = OCCLUSION_RADIUS;
  const x = Math.floor(px + face.normal[0] * 0.5) + r;
  const y = Math.floor(py) + r;
  const z = Math.floor(pz + face.normal[2] * 0.5) + r;
  target.push(shelteredFromRain(wide, face, x, y, z) ? 0.25 : 1, groundProximity(wide, x, y, z));
};

/** Fills the masks for one slice of one face direction. Returns whether any face is visible. */
const fillMask = (ctx: Context, face: Face, slice: number): boolean => {
  let any = false;
  const start = paddedIndex(1, 1, 1) + slice * STRIDE[face.d]!;
  const du = STRIDE[face.u]!;
  const dv = STRIDE[face.v]!;
  ctx.vertexLevels.fill(UNSET);
  for (let v = 0; v < CHUNK; v++) {
    for (let u = 0; u < CHUNK; u++) {
      const base = start + u * du + v * dv;
      const key = faceKey(ctx, face, base);
      ctx.mask[u + CHUNK * v] = key;
      ctx.blendMask[u + CHUNK * v] = key !== 0 && face === UP ? blendKey(ctx, base) : 0;
      if (key !== 0) {
        ctx.occMask[u + CHUNK * v] = ctx.sums ? occlusionKey(ctx, face, slice, u + CHUNK * v) : OPEN_KEY;
        any = true;
      }
    }
  }
  return any;
};

/** A face's mask keys: [block id and AO, occlusion, packed neighbour classes]. */
type Keys = readonly [number, number, number];

/** Appends one quad covering [u0, u0 + w) × [v0, v0 + h) of a slice. */
const emitQuad = (
  ctx: Context,
  face: Face,
  [key, occ, blend]: Keys,
  { rect: [slice, u0, v0, w, h], polygon, plane }: { rect: number[]; polygon?: Point2[]; plane?: number },
): void => {
  const base = ctx.positions.length / 3;
  const id = blockId(key);
  const look = surfaceLook(ctx, key);
  const tint = look?.brightness ?? 1;
  const pattern = look ? BLOCK_PATTERNS.indexOf(look.pattern) : (ctx.patterns[id] ?? 0);
  const pos: Vec3 = [0, 0, 0];
  pos[face.d] = plane ?? slice! + (face.s > 0 ? 1 : 0);
  const [nx, ny, nz] = face.normal;
  let points = face.uv.map(([cu, cv]): Point2 => [u0! + cu * w!, v0! + cv * h!]);
  if (polygon) {
    points = [...polygon];
    if (face.s < 0) {
      points.reverse();
    }
  }
  for (let vertex = 0; vertex < points.length; vertex++) {
    const corner = polygon ? 0 : vertex;
    const [cu, cv] = points[vertex]!;
    pos[face.u] = cu;
    pos[face.v] = cv;
    const k = AO_LEVELS[aoAt(key, corner)]!;
    ctx.positions.push(pos[0], pos[1], pos[2]);
    ctx.normals.push(nx, ny, nz);
    ctx.cellOffsets.push(nx * 0.5, ny * 0.5, nz * 0.5);
    quadColour(ctx, id, k * tint, pattern);
    ctx.vweatherable.push(ctx.weatherable[id] ?? 0);
    ctx.vblend.push(...blendBytes(blend));
    ctx.voccs.push(occlusionByte(occAt(occ, corner)));
    weatherAt(ctx.vweather, ctx.wide, face, pos[0], pos[1], pos[2]);
  }
  if (polygon) {
    for (let i = 1; i < polygon.length - 1; i++) {
      ctx.indices.push(base, base + i, base + i + 1);
    }
    return;
  }
  emitQuadIndices(ctx.indices, base, key, occ);
};

// Split along the brighter diagonal so AO interpolates without a seam; on a tie, the more open occlusion.
const emitQuadIndices = (indices: number[], base: number, key: number, occ: number): void => {
  const ao = aoAt(key, 0) + aoAt(key, 2) - (aoAt(key, 1) + aoAt(key, 3));
  const wide = occAt(occ, 0) + occAt(occ, 2) - (occAt(occ, 1) + occAt(occ, 3));
  if (ao > 0 || (ao === 0 && wide >= 0)) {
    indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
  } else {
    indices.push(base + 1, base + 2, base + 3, base + 1, base + 3, base);
  }
};

/** Width then height of the largest rectangle of `key` and `occ` starting at (u0, v0). */
const growRect = (ctx: Context, face: Face, [key, occ, blend]: Keys, [u0, v0]: [number, number]): [number, number] => {
  // A border face stays a single cell: where inside a quad a neighbour begins is what its classes describe.
  if (blend !== 0) {
    return [1, 1];
  }
  const same = (u: number, v: number) =>
    ctx.mask[u + CHUNK * v] === key && ctx.occMask[u + CHUNK * v] === occ && ctx.blendMask[u + CHUNK * v] === 0;
  let w = 1;
  if (flatAlong(face, key, occ, 'u')) {
    while (u0 + w < CHUNK && same(u0 + w, v0)) {
      w += 1;
    }
  }
  let h = 1;
  const rowMatches = (v: number) => {
    for (let k = 0; k < w; k++) {
      if (!same(u0 + k, v)) {
        return false;
      }
    }
    return true;
  };
  if (flatAlong(face, key, occ, 'v')) {
    while (v0 + h < CHUNK && rowMatches(v0 + h)) {
      h += 1;
    }
  }
  return [w, h];
};

/** The upward face, and the downward one drawn as a liquid surface's underside. */
const UP = FACES.find((face) => face.d === 1 && face.s > 0)!;
const DOWN = FACES.find((face) => face.d === 1 && face.s < 0)!;

/**
 * Emits a solid quad. Chunk materials cull back faces, so a camera under a liquid sees its surface only
 * through a second, downward copy; a double-sided material would double every terrain face's cost.
 */
const emitSolidQuad = (ctx: Context, face: Face, keys: Keys, rect: number[]): void => {
  emitQuad(ctx, face, keys, { rect });
  const id = blockId(keys[0]);
  if (face === UP && ctx.liquids[id]) {
    emitQuad(ctx, DOWN, [keys[0] | 0xff, OPEN_KEY, 0], { rect, plane: rect[0]! + 1 });
  }
};

/** Turns the masks into as few quads as the greedy scan finds. */
const mergeMask = (ctx: Context, face: Face, slice: number): void => {
  for (let v0 = 0; v0 < CHUNK; v0++) {
    for (let u0 = 0; u0 < CHUNK; u0++) {
      const key = ctx.mask[u0 + CHUNK * v0]!;
      if (key === 0) {
        continue;
      }
      const keys: Keys = [key, ctx.occMask[u0 + CHUNK * v0]!, ctx.blendMask[u0 + CHUNK * v0]!];
      const [w, h] = growRect(ctx, face, keys, [u0, v0]);
      const mesh = ctx.wireMeshes[blockId(key)];
      if (mesh) {
        wirePolygons([u0, v0, w, h], mesh, (polygon) =>
          emitQuad(ctx, face, keys, { rect: [slice, u0, v0, w, h], polygon }),
        );
      } else {
        emitSolidQuad(ctx, face, keys, [slice, u0, v0, w, h]);
      }
      for (let v = v0; v < v0 + h; v++) {
        ctx.mask.fill(0, u0 + CHUNK * v, u0 + w + CHUNK * v);
      }
    }
  }
};

const withinPadded = (value: number): boolean => value >= -1 && value <= CHUNK;

/** Whether chunk-local (`x`, `y`, `z`) lies in the padded array. */
const inPadded = (x: number, y: number, z: number): boolean => withinPadded(x) && withinPadded(y) && withinPadded(z);

/** The `rampGround` bit set for every slope cell, above any of its `risingSides` bits. */
const SLOPE_GROUND = 1 << 4;

/** `Context.rampGround` for a chunk's ramp field: a padded array's worth of flags, or none to read as all clear. */
const groundUnder = (ramps: RampField | undefined): Uint8Array => {
  if (!ramps) {
    return new Uint8Array(0);
  }
  const flags = new Uint8Array(PADDED ** 3);
  for (const cell of ramps.cells) {
    const { x, y, z } = cell;
    if (inPadded(x, y, z)) {
      flags[paddedIndex(x + 1, y + 1, z + 1)] = SLOPE_GROUND | risingSides(cell);
    }
  }
  return flags;
};

/** What one vertex of a polygon looks like, apart from its position and normal. */
interface VertexLook {
  readonly color: Vec3;
  readonly pattern: number;
  readonly weatherable: number;
  /** Wide occlusion as `occlusionByte` gives it. */
  readonly occlusion: number;
  readonly weather: readonly [number, number];
  /** Position minus a point inside the cell that owns the vertex. */
  readonly cellOffset: Vec3;
}

/** Appends a flat convex polygon, wound so that it faces toward `facing`. */
const emitPolygon = (ctx: Context, points: readonly Vec3[], facing: Vec3, look: (point: Vec3) => VertexLook): void => {
  // Newell's normal is exact for a flat polygon whatever its corner count.
  const normal: Vec3 = [0, 0, 0];
  points.forEach((point, at) => {
    const next = points[(at + 1) % points.length]!;
    normal[0] += (point[1] - next[1]) * (point[2] + next[2]);
    normal[1] += (point[2] - next[2]) * (point[0] + next[0]);
    normal[2] += (point[0] - next[0]) * (point[1] + next[1]);
  });
  const flip = normal[0] * facing[0] + normal[1] * facing[1] + normal[2] * facing[2] < 0;
  const ordered = flip ? [...points].reverse() : points;
  const scale = ((flip ? -1 : 1) * 127) / Math.max(...normal.map(Math.abs));
  const base = ctx.positions.length / 3;
  for (const point of ordered) {
    const { color, pattern, weatherable, occlusion, weather, cellOffset } = look(point);
    ctx.positions.push(...point);
    ctx.normals.push(...normal.map((component) => Math.round(component * scale)));
    ctx.cellOffsets.push(...cellOffset);
    ctx.vcolors.push(...color);
    ctx.vpatterns.push(pattern);
    ctx.vweatherable.push(weatherable);
    ctx.vblend.push(0, 0, 0, 0); // eased slopes keep hard borders
    ctx.voccs.push(occlusion);
    ctx.vweather.push(...weather);
  }
  for (let i = 1; i < ordered.length - 1; i++) {
    ctx.indices.push(base, base + i, base + i + 1);
  }
};

/** The block face whose normal is `facing`, an axis direction. */
const faceToward = (facing: Vec3): Face =>
  FACES.find((candidate) => candidate.normal.every((value, axis) => value === facing[axis]))!;

/** The wide occlusion level at corner (`x`, `z`) of the top of the ground block in row `y`, as an upward face has it. */
const topShade = (ctx: Context, x: number, y: number, z: number): number =>
  ctx.sums ? vertexOcclusion(ctx.sums, UP, y, z + (CHUNK + 1) * x) : OPEN_LEVEL;

/**
 * A slope's vertex: the ground block's pattern and colour, blended toward the raised block's colour as far as the
 * point stands above the ground, lit as the ground's top is at that corner. Slopes take no corner AO: the crease it
 * darkens at a bank's foot is what the slope fills.
 */
const slopeLook = (ctx: Context, { ground, raised, base, facing }: SlopePolygon) => {
  const face = faceToward(facing);
  return (point: Vec3): VertexLook => {
    const blend = Math.min(1, Math.max(0, point[1] - base));
    const color = [0, 1, 2].map(
      (channel) => ctx.colors[ground * 3 + channel]! * (1 - blend) + ctx.colors[raised * 3 + channel]! * blend,
    ) as Vec3;
    const weather: number[] = [];
    weatherAt(weather, ctx.wide, face, point[0], point[1], point[2]);
    return {
      color,
      pattern: ctx.patterns[ground] ?? 0,
      weatherable: ctx.weatherable[ground] ?? 0,
      occlusion: occlusionByte(topShade(ctx, point[0], base - 1, point[2])),
      weather: weather as [number, number],
      cellOffset: [facing[0] * 0.5, point[1] - (base - 0.5), facing[2] * 0.5],
    };
  };
};

/** Bilinear mix of four corner values at (`u`, `v`) across a unit face, corners given as (cu, cv) at cu + 2 * cv. */
const bilinear = (corners: readonly number[], u: number, v: number): number =>
  (corners[0]! * (1 - u) + corners[1]! * u) * (1 - v) + (corners[2]! * (1 - u) + corners[3]! * u) * v;

/** A trimmed face's vertex: the block's own look, with its face's corner AO and occlusion mixed across the face. */
const trimmedLook = (ctx: Context, { cell, facing }: TrimmedFace) => {
  const face = faceToward(facing);
  const base = paddedIndex(cell[0] + 1, cell[1] + 1, cell[2] + 1);
  const key = blockFaceKey(ctx, face, base);
  const id = ctx.padded[base]!;
  const corners = [0, 1, 2, 3];
  const ao = corners.map((corner) => AO_LEVELS[aoAt(key, face.cornerAt[corner]!)]!);
  const occlusion = corners.map((corner) => {
    const vertex = cell[face.u] + (corner % 2) + (CHUNK + 1) * (cell[face.v] + Math.floor(corner / 2));
    return occlusionByte(ctx.sums ? vertexOcclusion(ctx.sums, face, cell[face.d], vertex) : OPEN_LEVEL);
  });
  return (point: Vec3): VertexLook => {
    const [u, v] = [point[face.u] - cell[face.u], point[face.v] - cell[face.v]];
    const k = bilinear(ao, u, v);
    const weather: number[] = [];
    weatherAt(weather, ctx.wide, face, point[0], point[1], point[2]);
    return {
      color: [0, 1, 2].map((channel) => ctx.colors[id * 3 + channel]! * k) as Vec3,
      pattern: ctx.patterns[id] ?? 0,
      weatherable: ctx.weatherable[id] ?? 0,
      occlusion: bilinear(occlusion, u, v),
      weather: weather as [number, number],
      cellOffset: [facing[0] * 0.5, facing[1] * 0.5, facing[2] * 0.5],
    };
  };
};

/** Draws the chunk's slopes, and what stays of the faces they lie against; see `rampMesh`. */
const emitRamps = (ctx: Context, field: RampField): void => {
  const at = (x: number, y: number, z: number) => paddedIndex(x + 1, y + 1, z + 1);
  const { slopes, trims } = rampMesh({
    field,
    blockAt: (x, y, z) => ctx.padded[at(x, y, z)]!,
    closes: (x, y, z) => inPadded(x, y, z) && solid(ctx, at(x, y, z)) === 1 && ctx.padded[at(x, y, z)] !== BEDROCK,
    shade: (x, y, z) => topShade(ctx, x, y, z),
  });
  for (const slope of slopes) {
    emitPolygon(ctx, slope.points, slope.facing, slopeLook(ctx, slope));
  }
  for (const trim of trims) {
    emitPolygon(ctx, trim.points, trim.facing, trimmedLook(ctx, trim));
  }
};

const emitFencePosts = (ctx: Context, definitions: FencePostDefs, origin: Vec3): void => {
  for (const post of deriveFencePosts(ctx.padded, definitions, origin)) {
    for (const face of FACES) {
      if (face.d === 1 && !(face.s > 0 ? post.capTop : post.capBottom)) {
        continue;
      }
      emitQuad(ctx, face, [(post.id << 8) | 255, OPEN_KEY, 0], {
        rect: [
          0,
          post.min[face.u],
          post.min[face.v],
          post.max[face.u] - post.min[face.u],
          post.max[face.v] - post.min[face.v],
        ],
        plane: face.s > 0 ? post.max[face.d] : post.min[face.d],
      });
    }
  }
};

const emitStruts = (ctx: Context): void => {
  const shapes = ctx.struts.map((shape) => shape && strutFaces(shape));
  for (let cell = 0; cell < CHUNK ** 3; cell++) {
    const x = cell % CHUNK;
    const z = Math.floor(cell / CHUNK) % CHUNK;
    const y = Math.floor(cell / (CHUNK * CHUNK));
    const id = ctx.padded[paddedIndex(x + 1, y + 1, z + 1)]!;
    const faces = shapes[id];
    if (!faces) {
      continue;
    }
    for (const face of faces) {
      const base = ctx.positions.length / 3;
      for (const p of face.vertices) {
        ctx.positions.push(x + p[0], y + p[1], z + p[2]);
        ctx.normals.push(...face.normal);
        ctx.cellOffsets.push(p[0] - 0.5, p[1] - 0.5, p[2] - 0.5);
        ctx.vcolors.push(ctx.colors[id * 3]!, ctx.colors[id * 3 + 1]!, ctx.colors[id * 3 + 2]!);
        ctx.vpatterns.push(ctx.patterns[id] ?? 0);
        ctx.vweatherable.push(ctx.weatherable[id] ?? 0);
        ctx.vblend.push(0, 0, 0, 0);
        ctx.voccs.push(255);
        ctx.vweather.push(1, 0);
      }
      for (let i = 1; i < face.vertices.length - 1; i++) {
        ctx.indices.push(base, base + i, base + i + 1);
      }
    }
  }
};

/**
 * Builds a mesh for one chunk.
 * @param padded block ids for the chunk plus a 1-block border (see extractPadded)
 * @param colors RGB per block id (3 bytes each)
 * @param options Per-block surface patterns, wide solidity border, and content-owned weatherability.
 *   Omitted patterns are unpatterned; omitted wide solidity disables wide occlusion; omitted weatherability disables weathering.
 */
export const buildMesh = (padded: Uint16Array, colors: Uint8Array, options: MeshOptions = {}): MeshData => {
  const { patterns = new Uint8Array(0), wide, weatherable = new Uint8Array(0) } = options;
  if (wide) {
    buildSums(wide, SUMS);
  }
  const ctx: Context = {
    padded,
    wireMeshes: options.wireMeshes ?? [],
    struts: options.struts ?? [],
    cellOffsets: [],
    liquids: options.liquids ?? [],
    belowBorder: options.belowBorder,
    sums: wide ? SUMS : undefined,
    colors,
    patterns,
    weatherable,
    blend: options.blend ?? new Uint8Array(0),
    mask: new Int32Array(CHUNK * CHUNK),
    occMask: new Int32Array(CHUNK * CHUNK),
    blendMask: new Int32Array(CHUNK * CHUNK),
    vertexLevels: new Uint8Array((CHUNK + 1) ** 2),
    positions: [],
    normals: [],
    vcolors: [],
    vpatterns: [],
    vweatherable: [],
    vblend: [],
    voccs: [],
    vweather: [],
    indices: [],
    wide,
    rampGround: groundUnder(options.ramps),
  };
  for (const face of FACES) {
    for (let slice = 0; slice < CHUNK; slice++) {
      if (fillMask(ctx, face, slice)) {
        mergeMask(ctx, face, slice);
      }
    }
  }
  if (options.ramps) {
    emitRamps(ctx, options.ramps);
  }
  emitStruts(ctx);
  emitFencePosts(ctx, options.fencePosts ?? [], options.origin ?? [0, 0, 0]);
  return {
    positions: new Float32Array(ctx.positions),
    normals: new Int8Array(ctx.normals),
    cellOffsets: new Float32Array(ctx.cellOffsets),
    colors: new Uint8Array(ctx.vcolors),
    patterns: new Uint8Array(ctx.vpatterns),
    weatherable: new Uint8Array(ctx.vweatherable),
    blend: new Uint8Array(ctx.vblend),
    occlusion: new Uint8Array(ctx.voccs),
    weathering: new Float32Array(ctx.vweather),
    indices: new Uint32Array(ctx.indices),
  };
};
