import { Quaternion, Vector3 } from 'three';
import type { FigureSeat } from '../render/playerFigure.ts';
import type { Placement } from './poseTrail.ts';

type Vec3 = readonly [number, number, number];

/** The vehicle frame faces +z while a figure and a camera face −z, so what sits in a seat turns half a turn about up. */
export const FACING_FORWARD = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI);

/** The seat that holds hips resting at `hips` in the vehicle frame, for a car drawn at `car`: it faces where the car does. */
export const seatedFigureAt = (hips: Vec3, car: Placement): FigureSeat => ({
  hipsMetres: new Vector3(...hips).applyQuaternion(car.rotation).add(car.position).toArray(),
  rotation: car.rotation.clone().multiply(FACING_FORWARD).toArray() as [number, number, number, number],
});
