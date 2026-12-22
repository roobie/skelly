// What the mesher reads from the world: block arrays copied out of the chunks around one chunk. Presentation
// only (the simulation never meshes), so the save fingerprint excludes it (packages/deadvox/tools/simulationFingerprint.ts).

import type { Registry } from './content.ts';
import { CHUNK, type Vec3 } from './coords.ts';
import { OCCLUSION_RADIUS, WIDE } from './occlusion.ts';
import { chunksHold, type RampBox, type RampRead } from './rampSurface.ts';
import { BLOCK_PATTERNS } from './schema.ts';
import { type ChunkBlocks, neighbourIndex, Shell } from './shell.ts';
import { MESH_REACH, type World } from './world.ts';

/** Surface pattern id (index into BLOCK_PATTERNS) per runtime block id, for the mesher. */
export const blockPatterns = (registry: Registry): Uint8Array =>
  Uint8Array.from(registry.blocks, (b) => BLOCK_PATTERNS.indexOf(b.pattern ?? 'none'));

/** Render-only weatherability per runtime block id, owned by block content rather than surface pattern. */
export const blockWeatherability = (registry: Registry): Uint8Array =>
  Uint8Array.from(registry.blocks, (block) => (block.weatherable ? 1 : 0));

/** A surface entry also marks the block as open to enclosure, occlusion and face tests. */
export const blockLiquids = (registry: Registry) => registry.blocks.map((block) => block.liquid?.surface);
export type LiquidSurfaces = Readonly<ReturnType<typeof blockLiquids>>;

/** Side of the padded block array handed to the mesher: the chunk plus a 1-block border. */
export const PADDED = CHUNK + 2;

export const paddedIndex = (x: number, y: number, z: number): number => x + PADDED * (z + PADDED * y);

/** Stands in for everything below the world's bottom layer: solid, and never drawn. */
export const BEDROCK = 0xff_ff;

/**
 * Everything the mesher reads about one chunk's surroundings: the 27 chunks around it (ordered by
 * `neighbourIndex`), and whether the layer below it is under the world's floor.
 */
export interface Neighbourhood {
  readonly chunks: readonly ChunkBlocks[];
  readonly onFloor: boolean;
  /** Per chunk, ordered like `chunks`, the cells the player placed or dug, by `localIndex`; see `playerWorkIn`. */
  readonly playerWork?: readonly (readonly number[])[];
}

/** The coordinates of the 27 chunks around `coords`, ordered by `neighbourIndex`. */
export const neighbourCoords = ([cx, cy, cz]: Vec3): Vec3[] => {
  const coords: Vec3[] = [];
  for (let oy = -1; oy <= 1; oy++) {
    for (let oz = -1; oz <= 1; oz++) {
      for (let ox = -1; ox <= 1; ox++) {
        coords[neighbourIndex(ox, oy, oz)] = [cx + ox, cy + oy, cz + oz];
      }
    }
  }
  return coords;
};

/** Whether the layer below the chunk at `cy` is under the world's floor, `bottomCy` being its lowest layer. */
export const isOnFloor = (cy: number, bottomCy: number): boolean => cy - 1 < bottomCy;

/**
 * The chunks around `coords` as the world holds them, without copying. Missing chunks read as air;
 * `bottomCy` is the world's lowest layer.
 */
export const neighbourhoodOf = (world: World, coords: Vec3, bottomCy = Number.NEGATIVE_INFINITY): Neighbourhood => {
  const chunks = neighbourCoords(coords).map((at): ChunkBlocks => {
    const chunk = world.meshChunk(...at);
    return chunk ? (chunk.raw() ?? chunk.uniformId ?? 0) : 0;
  });
  return { chunks, onFloor: isOnFloor(coords[1], bottomCy) };
};

/**
 * The chunk and a 1-block border in one array, so the mesher can cull faces at chunk edges without
 * seeing the world. Missing chunks read as air, except under the world's floor, which reads as
 * BEDROCK so the underside of the world is never meshed.
 */
export const paddedFrom = (neighbourhood: Neighbourhood): Uint16Array => {
  const shell = new Shell(1, false);
  shell.fill(neighbourhood.chunks);
  const out = shell.out as Uint16Array;
  if (neighbourhood.onFloor) {
    out.fill(BEDROCK, 0, PADDED * PADDED); // padded layer y = 0
  }
  return out;
};

/**
 * Solidity (1 for any non-air block, else 0) of the chunk and an OCCLUSION_RADIUS border, for the
 * mesher's wide ambient occlusion. Cells outside what is loaded are treated as paddedFrom treats
 * them: missing chunks are air (so ground that has not been generated never darkens anything) and
 * everything under the floor is solid.
 */
export const wideFrom = (neighbourhood: Neighbourhood, occluders?: Uint8Array): Uint8Array => {
  const shell = new Shell(OCCLUSION_RADIUS, true, occluders);
  shell.fill(neighbourhood.chunks);
  const out = shell.out as Uint8Array;
  if (neighbourhood.onFloor) {
    out.fill(1, 0, WIDE * WIDE * OCCLUSION_RADIUS); // the border layers below this chunk
  }
  return out;
};

/**
 * Blocks beyond a chunk's faces that its ramp field reads: a ramp reaches `MESH_REACH` columns, and the mesher reads
 * the field one cell past the chunk, where a slope meets the faces of the chunk's edge blocks.
 */
const RAMP_BORDER = MESH_REACH + 1;

/** The box of the ramp field a chunk's mesh reads, chunk-local: the ground one cell past its sides and below it. */
export const RAMP_BOX: RampBox = { min: [-1, -1, -1], max: [CHUNK + 1, CHUNK, CHUNK + 1] };

/**
 * The terrain around one chunk as its ramp field reads it, in chunk-local coordinates. Cells beyond what the
 * neighbourhood holds read as air, as `paddedFrom` reads missing chunks. The blocks are copied out on the first cell
 * read, so a field that `holds` shows to bear no slope costs no copy.
 */
export const rampReadFrom = (neighbourhood: Neighbourhood, blocks: RampRead['blocks']): RampRead => {
  let ids: Uint16Array | Uint8Array | undefined;
  const copied = () => {
    if (!ids) {
      const shell = new Shell(RAMP_BORDER, false);
      shell.fill(neighbourhood.chunks);
      ids = shell.out;
    }
    return ids;
  };
  const side = CHUNK + 2 * RAMP_BORDER;
  const at = (x: number, y: number, z: number): number =>
    x + RAMP_BORDER + side * (z + RAMP_BORDER + side * (y + RAMP_BORDER));
  const within = (value: number): boolean => value >= -RAMP_BORDER && value < CHUNK + RAMP_BORDER;
  const inside = (x: number, y: number, z: number): boolean => within(x) && within(y) && within(z);
  const hard = new Set<number>();
  neighbourhood.playerWork?.forEach((cells, chunk) => {
    // The inverse of `neighbourIndex`.
    const [ox, oz, oy] = [(chunk % 3) - 1, (Math.floor(chunk / 3) % 3) - 1, Math.floor(chunk / 9) - 1];
    for (const cell of cells) {
      const [x, y, z] = [
        ox * CHUNK + (cell % CHUNK),
        oy * CHUNK + Math.floor(cell / (CHUNK * CHUNK)),
        oz * CHUNK + (Math.floor(cell / CHUNK) % CHUNK),
      ];
      if (inside(x, y, z)) {
        hard.add(at(x, y, z));
      }
    }
  });
  const chunkHolds = chunksHold((cx, cy, cz) =>
    Math.max(Math.abs(cx), Math.abs(cy), Math.abs(cz)) <= 1 ? neighbourhood.chunks[neighbourIndex(cx, cy, cz)]! : 0,
  );
  return {
    blocks,
    blockAt: (x, y, z) => (inside(x, y, z) ? copied()[at(x, y, z)]! : 0),
    hard: (x, y, z) => inside(x, y, z) && hard.has(at(x, y, z)),
    // Past the border every cell reads as air, whatever its chunk holds, so a box reaching past it is never ruled out.
    holds: (box, sought) =>
      !(inside(...box.min) && inside(box.max[0] - 1, box.max[1] - 1, box.max[2] - 1)) || chunkHolds(box, sought),
  };
};

/** Each block's solidity, ramp length and whose slopes it takes, by runtime id, for `rampReadFrom`. */
export const blockRamps = (registry: Registry): RampRead['blocks'] =>
  registry.blocks.map(({ solid, rampLength, slopesFrom }) => ({
    solid,
    ...(rampLength === undefined ? {} : { rampLength }),
    ...(slopesFrom === undefined ? {} : { slopesFrom }),
  }));

/** `paddedFrom` read straight from the world. */
export const extractPadded = (world: World, coords: Vec3, bottomCy = Number.NEGATIVE_INFINITY): Uint16Array =>
  paddedFrom(neighbourhoodOf(world, coords, bottomCy));

/** `wideFrom` read straight from the world. */
export const extractWide = (
  world: World,
  coords: Vec3,
  bottomCy = Number.NEGATIVE_INFINITY,
  occluders?: Uint8Array,
): Uint8Array => wideFrom(neighbourhoodOf(world, coords, bottomCy), occluders);
