// Soft borders between natural ground surfaces. Greedy meshing joins same-block faces into one quad, so a quad cannot
// know where inside it a neighbouring surface begins. The mesher therefore hands each border face the classes of the
// cells around it, as a few bytes carried with its vertices, and the chunk shader frays the border within one cell; a
// face with no differing neighbour carries nothing and still merges as it did.

import type { Registry } from './content.ts';
import { BLOCK_PATTERNS } from './schema.ts';

/** Bits of one surface class in a packed word: the own class, then one per neighbour. */
export const BLEND_CLASS_BITS = 3;

/** The surface classes one word can name besides 0, "none". */
export const BLEND_CLASS_LIMIT = (1 << BLEND_CLASS_BITS) - 1;

/**
 * The cells whose class a border face carries, as (x, z) steps from the face, in the order their classes are packed:
 * the four sides first, then the four corners. The chunk shader reads the same list.
 */
export const BLEND_NEIGHBOURS: readonly (readonly [number, number])[] = [
  [-1, 0],
  [1, 0],
  [0, -1],
  [0, 1],
  [-1, -1],
  [1, -1],
  [-1, 1],
  [1, 1],
];

/** One surface class as the shader draws a neighbour in it: the pattern of its blocks and their colour. */
export interface BlendLook {
  readonly pattern: number;
  readonly color: string;
}

export interface BlendClasses {
  /** The class of each block by runtime id, 0 for a block that keeps hard edges. */
  readonly of: Uint8Array;
  /** The look of class `n` at `n - 1`. */
  readonly looks: readonly BlendLook[];
}

/**
 * The surface classes of a registry. Blocks whose pattern and colour are the same draw as the same surface, so a
 * variant that only differs in how it walks (a rock edge's heather beside open heather) has no border with its twin.
 */
export const blendClasses = (registry: Registry): BlendClasses => {
  const looks: BlendLook[] = [];
  const of = Uint8Array.from(registry.blocks, (block) => {
    if (!block.softEdge) {
      return 0;
    }
    const look = { pattern: BLOCK_PATTERNS.indexOf(block.pattern ?? 'none'), color: block.color };
    let index = looks.findIndex((known) => known.pattern === look.pattern && known.color === look.color);
    if (index < 0) {
      index = looks.push(look) - 1;
    }
    return index + 1;
  });
  return { of, looks };
};

/** The word a face carries: its own class, then each neighbour's in `BLEND_NEIGHBOURS` order. */
export const packBlend = (own: number, neighbours: readonly number[]): number =>
  neighbours.reduce((word, cls, at) => word | (cls << (BLEND_CLASS_BITS * (at + 1))), own);

/** The word as four bytes, least significant first, the way a vertex carries it. */
export const blendBytes = (word: number): [number, number, number, number] => [
  word & 0xff,
  (word >> 8) & 0xff,
  (word >> 16) & 0xff,
  (word >> 24) & 0xff,
];

/** The class named at `at` of a packed word: 0 for the face's own, then each neighbour from 1. */
export const blendClassAt = (word: number, at: number): number => (word >> (BLEND_CLASS_BITS * at)) & BLEND_CLASS_LIMIT;
