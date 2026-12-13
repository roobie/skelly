import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { Rng } from './random.ts';
import type { SpillDef } from './schema/templates.ts';
import type { SimulationWorld } from './simulationTerrain.ts';
import { type PlacedPiece, type Placement, placedPieces } from './templates.ts';
import { NOT_LOADED } from './terrainRead.ts';

export interface SiteSpill extends SpillDef {
  id: string;
  pos: Vec3;
  floor: Vec3[];
}

const sourceId = (piece: PlacedPiece): string => `site-spill:${piece.pos.join(',')}`;

// Furniture may spawn long after the site resolves, in any column order.
const spilled = (seed: number, piece: PlacedPiece): boolean =>
  piece.spill !== undefined && Rng.stream(seed, sourceId(piece)).chance(piece.spill.chance);

export const spillWear = (seed: number, piece: PlacedPiece): number | undefined =>
  piece.spill && spilled(seed, piece) ? piece.spill.wear : piece.wear;

export const spillAt = (piece: PlacedPiece, spill: SpillDef, blockSize: number): SiteSpill => {
  const {
    pos: [x, y, z],
    size: [width, , depth],
    facing,
  } = piece;
  const radius = spill.radiusMetres / blockSize;
  const [dx, dz] = ({ n: [0, -1], s: [0, 1], e: [1, 0], w: [-1, 0] } as const)[facing];
  const cx = x + width / 2 + dx * (width / 2 + radius);
  const cz = z + depth / 2 + dz * (depth / 2 + radius);
  const floor: Vec3[] = [];
  for (let bx = Math.floor(cx - radius); bx < cx + radius; bx++) {
    for (let bz = Math.floor(cz - radius); bz < cz + radius; bz++) {
      const gapX = Math.max(0, Math.abs(bx + 0.5 - cx) - 0.5);
      const gapZ = Math.max(0, Math.abs(bz + 0.5 - cz) - 0.5);
      // A tangent cell (including the bench itself) does not support any of the pool.
      if (Math.hypot(gapX, gapZ) < radius - 1e-9) {
        floor.push([bx, y - 1, bz]);
      }
    }
  }
  return { ...spill, id: sourceId(piece), pos: [cx, y, cz], floor };
};

export const placedSpills = (seed: number, placements: readonly Placement[], blockSize: number): SiteSpill[] =>
  placements.flatMap((placement) =>
    placement.template.pieces.some((piece) => piece.spill)
      ? placedPieces(placement).flatMap((piece) =>
          piece.spill && spilled(seed, piece) ? [spillAt(piece, piece.spill, blockSize)] : [],
        )
      : [],
  );

export const onOriginalFloor = (spill: SiteSpill, world: SimulationWorld, registry: Registry): boolean =>
  spill.floor.every((cell) => {
    const block = world.getBlock(...cell);
    return block !== NOT_LOADED && Boolean(registry.blocks[block]?.solid) && !world.support.isPlaced(cell);
  });
