// Which part of a vehicle a ray meets: what a look is aimed at, and what stands before a filler's cap.

import type { ModelBox } from '@skelly/thing-core/schema';
import type { Vec3 } from './coords.ts';
import { rayBoxDistance } from './rayBox.ts';
import { applyPose, IDENTITY_POSE, invertPose, type RigidPose } from './vehiclePose.ts';
import type { VehiclePartProjection } from './vehicleProjection.ts';

/** A ray in the frame `pose` carries from, so a box there is tested exactly however it stands. */
export const rayInto = (pose: RigidPose, origin: Readonly<Vec3>, direction: Readonly<Vec3>) => {
  const inverse = invertPose(pose);
  const from = applyPose(inverse, [...origin]);
  const to = applyPose(inverse, origin.map((value, axis) => value + direction[axis]!) as Vec3);
  return { origin: from, direction: to.map((value, axis) => value - from[axis]!) as Vec3 };
};

export type AimedPart = Pick<
  VehiclePartProjection,
  'vehicleId' | 'fittingId' | 'boxes' | 'boxFrame' | 'ownBoxes' | 'stowed'
>;

export interface PartHit {
  readonly vehicleId: number;
  readonly fittingId: string;
  /** The stowage slot of `fittingId` whose kit the ray meets; absent when it meets the part itself. */
  readonly slot?: string;
  readonly distanceMetres: number;
}

interface PartRay {
  /** In world metres. */
  readonly origin: Readonly<Vec3>;
  /** A unit vector. */
  readonly direction: Readonly<Vec3>;
  readonly maxDistanceMetres: number;
}

const nearestBox = (
  ray: ReturnType<typeof rayInto>,
  boxes: readonly ModelBox[],
  maxDistance: number,
): number | undefined => {
  let nearest: number | undefined;
  for (const { min: low, max: high } of boxes) {
    const distance = rayBoxDistance({ ...ray, low, high, maxDistance: nearest ?? maxDistance });
    nearest = distance ?? nearest;
  }
  return nearest;
};

/**
 * The nearest part or stowed kit the ray meets. The world boxes of a turned part grow over what is beside it, so they
 * only say which parts to look at: each of those is tested in its own frame, where its boxes are its shape.
 */
export const vehiclePartAlong = (
  parts: Iterable<AimedPart>,
  { origin, direction, maxDistanceMetres }: PartRay,
): PartHit | undefined => {
  const world = rayInto(IDENTITY_POSE, origin, direction);
  let nearest: PartHit | undefined;
  for (const { vehicleId, fittingId, boxes, boxFrame, ownBoxes, stowed } of parts) {
    const consider = (bounds: readonly ModelBox[], own: readonly ModelBox[], slot?: string) => {
      const reach = nearest?.distanceMetres ?? maxDistanceMetres;
      if (nearestBox(world, bounds, reach) === undefined) {
        return;
      }
      const distanceMetres = nearestBox(rayInto(boxFrame, origin, direction), own, reach);
      if (distanceMetres !== undefined && (!nearest || distanceMetres < nearest.distanceMetres)) {
        nearest = { vehicleId, fittingId, ...(slot !== undefined && { slot }), distanceMetres };
      }
    };
    consider(boxes, ownBoxes);
    for (const kit of stowed) {
      consider(kit.aimBoxes, kit.ownAimBoxes, kit.slot);
    }
  }
  return nearest;
};
