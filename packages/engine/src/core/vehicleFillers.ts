// A vehicle's filler caps where they stand: what a press is aimed at to pour, and what a fitted tank is reached by
// (`packages/skelly-assets/docs/decisions/0030-vehicle-fillers.md`).

import type { ModelBox } from '@skelly/thing-core/schema';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { rayBoxDistance } from './rayBox.ts';
import { shutAway, underRemoval, type VehicleInstance, type VehicleInstances } from './vehicleInstances.ts';
import type { VehicleParts } from './vehicleParts.ts';
import { applyPose, boundsOf, boxCorners, composePoses, invertPose, type RigidPose } from './vehiclePose.ts';
import { buildFramePose, livePartBoxes, transformPose } from './vehicleProjection.ts';

/**
 * How deep behind its face a cap is picked, in metres. It reaches no further out than the face, which the model's build
 * keeps clear of every other part.
 */
const CAP_DEPTH_METRES = 0.02;

/** Slack in metres under which a part's face at the cap's own face does not hide it. */
const FACE_SLACK_METRES = 1e-3;

export interface VehicleFiller {
  readonly vehicleId: number;
  /** The fitting whose part draws the cap. */
  readonly fittingId: string;
  readonly port: string;
  /** The fitting of the tank the cap fills; null for a cap that leads to none. */
  readonly tankId: string | null;
  /** The cap in its part's model frame, mirrored as the part is fitted. */
  readonly cap: ModelBox;
  /** Carries `cap` to world metres, where the part stands. */
  readonly pose: RigidPose;
}

/** The world bounds, in metres, of a filler's cap. */
export const fillerBounds = ({ cap, pose }: VehicleFiller): ModelBox =>
  boundsOf(boxCorners(cap).map((corner) => applyPose(pose, corner)));

/**
 * Every filler a build offers now: none for a cap behind a shut closure, on a part a job is taking off, or on a part
 * that is gone.
 */
export const vehicleFillers = (
  registry: Registry,
  vehicle: VehicleInstance,
  parts: ReturnType<VehicleParts['partsOf']>,
): VehicleFiller[] =>
  parts.flatMap((part) => {
    const drawn = registry.models.get(part.model ?? '')?.fillers ?? [];
    if (drawn.length === 0 || shutAway(vehicle, part.fittingId) || underRemoval(vehicle, part.fittingId)) {
      return [];
    }
    const bound = vehicle.fittings.find(({ id }) => id === part.fittingId)!.fillers;
    const mirrored = ([x, y, z]: Readonly<Vec3>): Vec3 => [part.transform.mirror ? -x : x, y, z];
    const pose = composePoses(part.pose, transformPose(part.transform));
    return drawn.map(({ id, frame: { position, normal, up }, envelope }): VehicleFiller => {
      const across = [
        normal[1] * up[2] - normal[2] * up[1],
        normal[2] * up[0] - normal[0] * up[2],
        normal[0] * up[1] - normal[1] * up[0],
      ];
      const corners = [-CAP_DEPTH_METRES, 0].flatMap((out) =>
        [envelope.min[1], envelope.max[1]].flatMap((high) =>
          [envelope.min[2], envelope.max[2]].map((side) =>
            mirrored(position.map((at, i) => at + normal[i]! * out + up[i]! * high + across[i]! * side) as Vec3),
          ),
        ),
      );
      return {
        vehicleId: part.vehicleId,
        fittingId: part.fittingId,
        port: id,
        tankId: bound?.[id] ?? null,
        cap: boundsOf(corners),
        pose,
      };
    });
  });

/** A ray in the frame `pose` carries from, so a box there is tested exactly however its vehicle stands. */
const rayInto = (pose: RigidPose, origin: Readonly<Vec3>, direction: Readonly<Vec3>) => {
  const inverse = invertPose(pose);
  const from = applyPose(inverse, [...origin]);
  const to = applyPose(inverse, origin.map((value, axis) => value + direction[axis]!) as Vec3);
  return { origin: from, direction: to.map((value, axis) => value - from[axis]!) as Vec3 };
};

export interface FillerRay {
  readonly registry: Registry;
  readonly vehicles: VehicleInstances;
  readonly parts: VehicleParts;
  readonly vehicleIds: readonly number[];
  readonly blockSize: number;
  /** In world metres. */
  readonly origin: Readonly<Vec3>;
  /** A unit vector. */
  readonly direction: Readonly<Vec3>;
  readonly maxDistanceMetres: number;
}

/**
 * The nearest cap a ray meets with none of its own vehicle's parts in front. Both are tested in their own frames,
 * since a tilted vehicle's world boxes grow over its caps.
 */
export const pickVehicleFiller = ({
  registry,
  vehicles,
  parts,
  vehicleIds,
  blockSize,
  origin,
  direction,
  maxDistanceMetres,
}: FillerRay): { filler: VehicleFiller; distanceMetres: number } | undefined => {
  let nearest: { filler: VehicleFiller; distanceMetres: number } | undefined;
  for (const vehicleId of vehicleIds) {
    const vehicle = vehicles.get(vehicleId)!;
    const hits = vehicleFillers(registry, vehicle, parts.partsOf(vehicleId)).flatMap((filler) => {
      const { min: low, max: high } = filler.cap;
      const distanceMetres = rayBoxDistance({
        ...rayInto(filler.pose, origin, direction),
        low,
        high,
        maxDistance: maxDistanceMetres,
      });
      return distanceMetres === undefined ? [] : [{ filler, distanceMetres }];
    });
    if (hits.length === 0) {
      continue;
    }
    const ray = rayInto(buildFramePose(vehicles, blockSize, vehicleId), origin, direction);
    const solid = [...livePartBoxes(registry, vehicle, new Map()).values()].flatMap(({ boxes, kit }) => [
      ...boxes,
      ...kit,
    ]);
    for (const hit of hits) {
      const hidden = solid.some(
        ({ min: low, max: high }) =>
          rayBoxDistance({ ...ray, low, high, maxDistance: hit.distanceMetres - FACE_SLACK_METRES }) !== undefined,
      );
      if (!(hidden || (nearest && nearest.distanceMetres <= hit.distanceMetres))) {
        nearest = hit;
      }
    }
  }
  return nearest;
};
