import { beamPose, type SuspensionBeam } from '@skelly/engine/vehicles';
import { poseAt, turnClock } from '@skelly/motion/motion';
import type { VehicleCarry } from '@skelly/presentation/debug';
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { CarModel, ParkedPlacement } from './carModel.ts';
import type { WheelPose } from './driveInput.ts';
import type { Placement } from './poseTrail.ts';

const UNIT = new Vector3(1, 1, 1);
const UP = new Vector3(0, 1, 0);
const AXLE = new Vector3(1, 0, 0);
const AXES = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)] as const;

const steeringMatrix = ({ motion, turn }: CarModel['steeringWheels'][number], steer: number): Matrix4 => {
  const { from, to } = turn.axis;
  // Right is clockwise from the seat. A column pointing back toward the driver needs a negative right-hand turn,
  // regardless of which lock the model visits first.
  const towardDriver = to[2] < from[2] || (to[2] === from[2] && to[1] > from[1]);
  const rightLock = (towardDriver ? -1 : 1) * Math.abs(turn.lock);
  const clock = turnClock(motion, rightLock * Math.max(-1, Math.min(1, steer)));
  const {
    rotation: [x, y, z],
    shift,
  } = poseAt(motion, clock);
  return new Matrix4().set(...x, shift[0], ...y, shift[1], ...z, shift[2], 0, 0, 0, 1);
};

const parkedMatrix = ({ position, yaw }: ParkedPlacement): Matrix4 =>
  new Matrix4().compose(new Vector3(...position), new Quaternion().setFromAxisAngle(UP, yaw), UNIT);

/** A wheel turned about its axle and steered about up, both through the axle, then lifted by its suspension. */
const wheelMatrix = (
  axle: readonly number[],
  { steer: { sin, cos }, spinRadians, suspensionMetres }: WheelPose,
): Matrix4 => {
  const centre = new Vector3(axle[0], axle[1], axle[2]);
  return new Matrix4()
    .makeTranslation(centre.x, centre.y + suspensionMetres, centre.z)
    .multiply(new Matrix4().set(cos, 0, sin, 0, 0, 1, 0, 0, -sin, 0, cos, 0, 0, 0, 0, 1))
    .multiply(new Matrix4().makeRotationAxis(AXLE, spinRadians))
    .multiply(new Matrix4().makeTranslation(-centre.x, -centre.y, -centre.z));
};

/**
 * A suspension part lifted at its pivot and tipped along its axis so it runs through its wheels' hubs. A bogie's two
 * walking beams are drawn as the one part, at their mean.
 */
const beamMatrix = (beams: readonly SuspensionBeam[], poses: readonly WheelPose[]): Matrix4 | undefined => {
  const heights = poses.map(({ suspensionMetres }) => suspensionMetres);
  if (beams.some(({ ends }) => ends.some((end) => heights[end] === undefined))) {
    return undefined;
  }
  const posed = beams.map((beam) => beamPose(beam, heights));
  const lift = posed.reduce((sum, pose) => sum + pose.lift, 0) / posed.length;
  const slope = posed.reduce((sum, pose) => sum + pose.slope, 0) / posed.length;
  const { along, pivot } = beams[0]!;
  const axis = AXES[along];
  const tipped = new Quaternion().setFromUnitVectors(axis, axis.clone().addScaledVector(UP, slope).normalize());
  return new Matrix4()
    .makeTranslation(pivot[0], pivot[1] + lift, pivot[2])
    .multiply(new Matrix4().makeRotationFromQuaternion(tipped))
    .multiply(new Matrix4().makeTranslation(-pivot[0], -pivot[1], -pivot[2]));
};

/** Each suspension part's beams, by the part's fitting. */
const beamsByPart = (beams: readonly SuspensionBeam[]): ReadonlyMap<string, SuspensionBeam[]> =>
  beams.reduce((parts, beam) => {
    parts.set(beam.fittingId, [...(parts.get(beam.fittingId) ?? []), beam]);
    return parts;
  }, new Map<string, SuspensionBeam[]>());

/**
 * How to draw the parked build at the car's physics pose: the build is drawn where it is parked, so the carry undoes
 * the parked placement and applies the drawn one. Each wheel the contact model posed turns in the vehicle frame, and
 * each suspension part, with what rides on it, follows its wheels; both are carried into the parked frame their meshes
 * are drawn in.
 */
export const carryOf = (
  parked: ParkedPlacement,
  drawn: Placement,
  { wheels, beams, steeringWheels }: Pick<CarModel, 'wheels' | 'beams' | 'steeringWheels'>,
  { poses, steer }: { poses: readonly WheelPose[]; steer: number },
): VehicleCarry => {
  const fromParked = parkedMatrix(parked);
  const toParked = fromParked.clone().invert();
  const parts = new Map<string, Matrix4>();
  const carried = (local: Matrix4): Matrix4 => fromParked.clone().multiply(local).multiply(toParked);
  for (const wheel of steeringWheels) {
    parts.set(wheel.fittingId, carried(steeringMatrix(wheel, steer)));
  }
  wheels.forEach(({ fittingId, axle, sprung }, index) => {
    const pose = poses[index];
    if (pose && fittingId !== undefined) {
      // A wheel fixed to the hull turns where it is, however far the model's spring under it has moved.
      parts.set(fittingId, carried(wheelMatrix(axle, sprung ? pose : { ...pose, suspensionMetres: 0 })));
    }
  });
  for (const [fittingId, partBeams] of beamsByPart(beams)) {
    const local = beamMatrix(partBeams, poses);
    if (local) {
      for (const id of [fittingId, ...partBeams[0]!.riders]) {
        parts.set(id, carried(local));
      }
    }
  }
  return {
    body: new Matrix4().compose(drawn.position, drawn.rotation, UNIT).multiply(toParked),
    parts,
  };
};
