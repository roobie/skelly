import type { Vec3 } from './coords.ts';
import type { ActorDef } from './schema.ts';

export interface SpawnBodyDimensions {
  readonly halfWidth: number;
  readonly halfDepth?: number;
  readonly height: number;
}

/**
 * Collision dimensions in voxel blocks, matching the bodies used by ActorSystem. A fused mass's come from its content
 * `spawnEnvelope`, so content admission needs no figure file.
 */
export const humanBodyDimensions = (blockSize: number): SpawnBodyDimensions => ({
  halfWidth: 0.28 / blockSize,
  height: 1.7 / blockSize,
});

/** What an actor type's collision body is measured from. */
export type SpawnBody = Pick<ActorDef, 'id' | 'model' | 'spawnEnvelope'>;

export const actorBodyDimensions = (type: SpawnBody, blockSize: number): SpawnBodyDimensions => {
  if (type.model !== 'fused-mass') {
    return humanBodyDimensions(blockSize);
  }
  const envelope = type.spawnEnvelope;
  if (!envelope) {
    throw new Error(`Fused-mass actor type ${type.id} has no spawnEnvelope`);
  }
  return {
    halfWidth: envelope.halfWidthMetres / blockSize,
    halfDepth: envelope.halfDepthMetres / blockSize,
    height: envelope.heightMetres / blockSize,
  };
};

/**
 * One spawned or candidate body's ground footprint about its centre, in the units of the block size it was measured
 * in. Every mechanism that stands actors apart (a release's spread, a destination's occupants) asks
 * `footprintsTouch`, so whether two spawned bodies overlap never depends on which one placed them.
 */
export interface SpawnFootprint {
  readonly x: number;
  readonly z: number;
  readonly halfWidth: number;
  readonly halfDepth: number;
  /** A fused mass collides as its own shape turned to its facing; every other body collides as an unturned box. */
  readonly turned: boolean;
}

export const spawnFootprint = (type: SpawnBody, blockSize: number, x: number, z: number): SpawnFootprint => {
  const { halfWidth, halfDepth } = actorBodyDimensions(type, blockSize);
  return { x, z, halfWidth, halfDepth: halfDepth ?? halfWidth, turned: type.model === 'fused-mass' };
};

/** A rectangle as an unturned footprint, so a body can be kept off it by the same check that keeps bodies apart. */
export const rectFootprint = ({
  x0,
  z0,
  x1,
  z1,
}: {
  x0: number;
  z0: number;
  x1: number;
  z1: number;
}): SpawnFootprint => ({
  x: (x0 + x1) / 2,
  z: (z0 + z1) / 2,
  halfWidth: (x1 - x0) / 2,
  halfDepth: (z1 - z0) / 2,
  turned: false,
});

/** How far a turned body can reach from its centre: its box's half diagonal, whichever way it faces. */
export const footprintReach = ({ halfWidth, halfDepth }: Pick<SpawnFootprint, 'halfWidth' | 'halfDepth'>): number =>
  Math.hypot(halfWidth, halfDepth);

/**
 * Whether two bodies could touch, judged as they collide (`src/core/physics.ts`, `overlapsBody`): two unturned
 * bodies as boxes, a turned one by its reach against the other's box, and two turned ones by their reaches.
 */
export const footprintsTouch = (one: SpawnFootprint, other: SpawnFootprint): boolean => {
  if (one.turned && other.turned) {
    return Math.hypot(one.x - other.x, one.z - other.z) < footprintReach(one) + footprintReach(other);
  }
  if (one.turned || other.turned) {
    const [circle, box] = one.turned ? [one, other] : [other, one];
    const nearestX = Math.min(Math.max(circle.x, box.x - box.halfWidth), box.x + box.halfWidth);
    const nearestZ = Math.min(Math.max(circle.z, box.z - box.halfDepth), box.z + box.halfDepth);
    return Math.hypot(circle.x - nearestX, circle.z - nearestZ) < footprintReach(circle);
  }
  return (
    Math.abs(one.x - other.x) < one.halfWidth + other.halfWidth &&
    Math.abs(one.z - other.z) < one.halfDepth + other.halfDepth
  );
};

export const spawnOverlappingSolidBlock = (
  position: Vec3,
  dimensions: SpawnBodyDimensions,
  isSolid: (x: number, y: number, z: number) => boolean,
): Vec3 | undefined => {
  const [x, feet, z] = position;
  const halfDepth = dimensions.halfDepth ?? dimensions.halfWidth;
  for (let by = Math.floor(feet); by < Math.ceil(feet + dimensions.height); by += 1) {
    for (let bz = Math.floor(z - halfDepth); bz < Math.ceil(z + halfDepth); bz += 1) {
      for (let bx = Math.floor(x - dimensions.halfWidth); bx < Math.ceil(x + dimensions.halfWidth); bx += 1) {
        if (
          isSolid(bx, by, bz) &&
          bx + 1 > x - dimensions.halfWidth &&
          bx < x + dimensions.halfWidth &&
          by + 1 > feet &&
          by < feet + dimensions.height &&
          bz + 1 > z - halfDepth &&
          bz < z + halfDepth
        ) {
          return [bx, by, bz];
        }
      }
    }
  }
  return undefined;
};
