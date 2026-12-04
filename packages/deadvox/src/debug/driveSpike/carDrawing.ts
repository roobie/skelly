import type { VehicleCarry } from '@skelly/presentation/debug';
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { CarModel, ParkedPlacement } from './carModel.ts';
import type { WheelPose } from './driveInput.ts';
import type { Placement } from './poseTrail.ts';

const UNIT = new Vector3(1, 1, 1);
const UP = new Vector3(0, 1, 0);
const AXLE = new Vector3(1, 0, 0);

const parkedMatrix = ({ position, yaw }: ParkedPlacement): Matrix4 =>
  new Matrix4().compose(new Vector3(...position), new Quaternion().setFromAxisAngle(UP, yaw), UNIT);

/** A wheel turned about its axle and steered about up, both through the axle, then lifted by its suspension. */
const wheelMatrix = (axle: readonly number[], { steerRadians, spinRadians, suspensionMetres }: WheelPose): Matrix4 => {
  const centre = new Vector3(axle[0], axle[1], axle[2]);
  return new Matrix4()
    .makeTranslation(centre.x, centre.y + suspensionMetres, centre.z)
    .multiply(new Matrix4().makeRotationAxis(UP, steerRadians))
    .multiply(new Matrix4().makeRotationAxis(AXLE, spinRadians))
    .multiply(new Matrix4().makeTranslation(-centre.x, -centre.y, -centre.z));
};

/**
 * How to draw the parked build at the car's physics pose: the build is drawn where it is parked, so the carry undoes
 * the parked placement and applies the drawn one. Each wheel the contact model posed turns in the vehicle frame,
 * carried into the parked frame its mesh is drawn in.
 */
export const carryOf = (
  parked: ParkedPlacement,
  drawn: Placement,
  wheels: CarModel['wheels'],
  poses: readonly WheelPose[],
): VehicleCarry => {
  const fromParked = parkedMatrix(parked);
  const toParked = fromParked.clone().invert();
  const parts = new Map<string, Matrix4>();
  wheels.forEach(({ fittingId, axle, sprung }, index) => {
    const pose = poses[index];
    if (pose && fittingId !== undefined) {
      // A wheel fixed to the hull turns where it is, however far the model's spring under it has moved.
      const turned = wheelMatrix(axle, sprung ? pose : { ...pose, suspensionMetres: 0 });
      parts.set(fittingId, fromParked.clone().multiply(turned).multiply(toParked));
    }
  });
  return {
    body: new Matrix4().compose(drawn.position, drawn.rotation, UNIT).multiply(toParked),
    parts,
  };
};
