import type { Registry } from '@skelly/engine/content';
import {
  boxRelation,
  boxSource,
  type ConvexPiece,
  type ConvexSource,
  levelAwayFrom,
  sweepBox,
  type TurnedBox,
} from '@skelly/engine/internal/core/convexQuery.ts';
import { modelBodyParts } from '@skelly/engine/internal/core/modelMass.ts';
import type { VehicleSolids } from '@skelly/engine/internal/core/vehicleSolids.ts';
import type { Inventory } from '@skelly/engine/inventory';
import type { Vec3 } from '@skelly/engine/world';
import type { MotionStage } from '@skelly/motion/motion';
import type { ModelBox } from '@skelly/thing-core/schema';
import { kitModel, registry as kitRegistry } from './stowedKitSupport.ts';

/** A box from two corners, upright and unturned. */
export const boxOf = (min: Readonly<Vec3>, max: Readonly<Vec3>): TurnedBox => ({
  centre: min.map((low, axis) => (low + max[axis]!) / 2) as Vec3,
  half: min.map((low, axis) => (max[axis]! - low) / 2) as Vec3,
  yaw: 0,
});

/** The solids a body meets for one build's pieces, in blocks, answered by the engine's own box queries. */
export const solidsOver = (pieces: readonly ConvexPiece[], degrees = 45, build = 0): VehicleSolids => ({
  walkableNormalY: Math.cos((degrees * Math.PI) / 180),
  maxGrade: Math.tan((degrees * Math.PI) / 180),
  sweep: (min, max, displacement) => {
    let first: ReturnType<VehicleSolids['sweep']>;
    for (const piece of pieces) {
      const outcome = sweepBox(boxOf(min, max), displacement, piece);
      if (outcome.kind === 'hit' && (first === undefined || outcome.fraction < first.fraction)) {
        first = {
          build,
          fraction: outcome.fraction,
          normal: outcome.normal,
          steep: piece.steep,
          away: levelAwayFrom(piece, boxOf(min, max).centre),
        };
      }
    }
    return first;
  },
  overlaps: (min, max) => pieces.some((piece) => boxRelation(boxOf(min, max), piece) === 'penetrating'),
  overlapping: (min, max) => pieces.filter((piece) => boxRelation(boxOf(min, max), piece) === 'penetrating'),
});

/** The tetrahedron on `at` and the unit points of the three axes, scaled; it has no mirror symmetry, so a reflection shows. */
export const wedgeAt = (at: Readonly<Vec3>, size: number): ConvexSource => ({
  vertices: [
    [at[0], at[1], at[2]],
    [at[0] + size, at[1], at[2]],
    [at[0], at[1] + size, at[2]],
    [at[0], at[1], at[2] + size],
  ],
  faces: [
    [0, 2, 1],
    [0, 1, 3],
    [0, 3, 2],
    [1, 2, 3],
  ],
});

/** Bakes every model's boxes as its convex pieces too, for a case whose stand-ins are boxes a body must meet. */
export const bakeBoxPieces = (registry: Registry): void => {
  for (const model of registry.models.values()) {
    for (const part of Object.values(model.parts ?? {})) {
      Object.assign(part, { collisionPieces: (part.collision ?? []).map((box) => boxSource(box as ModelBox)) });
    }
  }
};

/** The model's body parts with `collisionPieces` baked in, as the asset pin will export them: a wedge at each part's first box. */
const withWedges = (registry: Registry, modelId: string, size: number, copies = 1): void => {
  const model = registry.models.get(modelId)!;
  for (const part of Object.values(modelBodyParts(model))) {
    const [first] = (part.collision ?? []) as readonly ModelBox[];
    if (first) {
      Object.assign(part, { collisionPieces: Array.from({ length: copies }, () => wedgeAt(first.min, size)) });
    }
  }
};

/**
 * A registry of one door pair, `near` and its mirrored twin `far`, whose rack carries kit, with pieces baked into the
 * rack's and the kit's models. The fixture strips what shipped parts bake, so no case here leans on shipped geometry.
 */
export const hullRegistry = (copies = 1, swing?: readonly MotionStage[]): Registry => {
  const registry = structuredClone(kitRegistry);
  const rack = registry.models.get('fixture_rack_model')!;
  if (swing && rack.motion) {
    // A swing short enough to stay within the cells the shut door fills, so only a re-projection can see it.
    rack.motion = { ...rack.motion, stages: [...swing] as typeof rack.motion.stages };
  }
  withWedges(registry, 'fixture_rack_model', 0.2, copies);
  withWedges(registry, kitModel, 0.1);
  return registry;
};

/** Parks the rack blueprint at `origin` facing `facing`, under a key of its own. */
export const parkHulls = (inventory: Inventory, key: string, origin: Vec3, facing: 'n' | 'e' | 's' | 'w' = 'e') =>
  inventory.registerVehicle({ placementKey: key, blueprint: 'fixture_kit', origin, facing });
