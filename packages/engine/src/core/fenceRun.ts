// The pieces of fence joined into one run (#2317). Derived from the standing pieces, never saved.

import type { BlockEntities, BlockEntity } from './blockEntities.ts';

/**
 * Whether a piece passes the run on. `broken` counts apart from damage, because breaking a door leaf clears it
 * (`src/core/blockEntities.ts`, `BlockEntities.ruin`). A gate conducts open or shut: an open one is already a way in.
 */
const conducts = (pieces: BlockEntities, piece: BlockEntity): boolean => {
  const { fence, breach } = pieces.defOf(piece);
  return fence === true && pieces.stands(piece) && !piece.broken && (piece.damage ?? 0) < breach.durability;
};

/** Same floor level, and footprints that share a side of some length: meeting at a corner point is not enough. */
const joined = (a: BlockEntity, b: BlockEntity): boolean => {
  const overlap = (axis: 0 | 2) =>
    Math.min(a.pos[axis] + a.size[axis], b.pos[axis] + b.size[axis]) - Math.max(a.pos[axis], b.pos[axis]);
  const x = overlap(0);
  const z = overlap(2);
  return a.pos[1] === b.pos[1] && x >= 0 && z >= 0 && (x > 0 || z > 0);
};

const walk = (pieces: BlockEntities, start: BlockEntity): readonly BlockEntity[] => {
  const run = new Set([start]);
  // A set yields what is added to it while it is being walked, so this reaches the whole run.
  for (const piece of run) {
    const [x, y, z] = piece.pos;
    const [width, , depth] = piece.size;
    for (const next of pieces.near([x - 1, y, z - 1], [x + width + 1, y, z + depth + 1])) {
      if (!run.has(next) && joined(piece, next) && conducts(pieces, next)) {
        run.add(next);
      }
    }
  }
  return [...run].sort((a, b) => a.uid - b.uid);
};

const found = new WeakMap<BlockEntities, { standing: number; runs: Map<BlockEntity, readonly BlockEntity[]> }>();

/**
 * The run a piece belongs to, itself included, in `uid` order; empty when the piece conducts nothing. Each run is
 * walked once and reused until `BlockEntities.standing` changes, so keep nothing with it that changes apart from the
 * pieces, such as power.
 */
export const fenceRun = (pieces: BlockEntities, start: BlockEntity): readonly BlockEntity[] => {
  let cache = found.get(pieces);
  if (cache?.standing !== pieces.standing) {
    cache = { standing: pieces.standing, runs: new Map() };
    found.set(pieces, cache);
  }
  const known = cache.runs.get(start);
  if (known) {
    return known;
  }
  if (!conducts(pieces, start)) {
    return [];
  }
  const run = walk(pieces, start);
  for (const piece of run) {
    cache.runs.set(piece, run);
  }
  return run;
};
