/** The car's solid shape as the solver holds it: a convex hull for each envelope, made and proven before it is used. */
import type { VehicleEnvelope } from '@skelly/engine/vehicles';
import type { MotionApi, MotionWorld } from './contactModel.ts';

export type CarHull = InstanceType<MotionApi['ColliderDesc']>['shape'];

/**
 * The hull of `envelope`, or nothing where the solver can make none of its points. A descriptor alone holds only the
 * points, so the hull is converted here, before any collider takes it.
 */
export const carHull = (api: Pick<MotionApi, 'ColliderDesc'>, { points }: VehicleEnvelope): CarHull | undefined => {
  const shape = api.ColliderDesc.convexHull(Float64Array.from(points.flat()))?.shape;
  const raw = shape?.intoRaw() as ReturnType<CarHull['intoRaw']> | undefined;
  raw?.free();
  return raw && shape;
};

/** Gives each collider of the car its new hull, in the order given; the body and every handle stay as they are. */
export const setCarHulls = (
  world: MotionWorld,
  hulls: readonly { readonly collider: number; readonly hull: CarHull }[],
): void => {
  for (const { collider, hull } of hulls) {
    world.getCollider(collider).setShape(hull);
  }
};
