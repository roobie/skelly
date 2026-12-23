/** The car as one solver body: the build's mass, mass centre and inertia, at a pose. */
import type { BodyPose, CarModel } from '@skelly/engine/vehicles';
import type { MotionApi } from './contactModel.ts';

/** A dynamic body at `at` weighing what `car` weighs, so the shapes put on it weigh nothing of their own. */
export const carBodyDesc = (api: Pick<MotionApi, 'RigidBodyDesc'>, car: CarModel, at: BodyPose) => {
  const { x, y, z } = at.position;
  const [mx, my, mz] = car.centreOfMass;
  const [ix, iy, iz] = car.inertiaDiagonal;
  return api.RigidBodyDesc.dynamic()
    .setTranslation(x, y, z)
    .setRotation(at.rotation)
    .setAdditionalMassProperties(
      car.massKg,
      { x: mx, y: my, z: mz },
      { x: ix, y: iy, z: iz },
      { x: 0, y: 0, z: 0, w: 1 },
    );
};
