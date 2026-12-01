import { Vector3 } from 'three';

/** The vehicle frame's axes: z forward, y up, and x to the left of a driver facing forward. */
export const FORWARD: Readonly<Vector3> = new Vector3(0, 0, 1);
export const UP: Readonly<Vector3> = new Vector3(0, 1, 0);
export const LEFT: Readonly<Vector3> = new Vector3(1, 0, 0);

export const GRAVITY = 9.81;

/** No wheel carries less than this fraction of the weight, so a lever rule never unloads a wheel entirely. */
const MIN_LOAD_SHARE = 0.02;

/**
 * Each wheel's share of the weight, spread evenly and then tilted along each ground axis until the shares balance on the
 * centre of mass, so a spring is as stiff as the load it carries and the springs do not pitch or roll a lopsided car.
 */
export const staticLoadShares = (
  axles: readonly (readonly [number, number, number])[],
  centreOfMass: readonly [number, number, number],
): number[] => {
  const count = axles.length;
  const tilt = (axis: 0 | 2): number[] => {
    const mean = axles.reduce((sum, axle) => sum + axle[axis], 0) / count;
    const spread = axles.reduce((sum, axle) => sum + (axle[axis] - mean) ** 2, 0);
    const lever = spread > 0 ? (centreOfMass[axis] - mean) / spread : 0;
    return axles.map((axle) => lever * (axle[axis] - mean));
  };
  const alongX = tilt(0);
  const alongZ = tilt(2);
  const shares = axles.map((_, index) => Math.max(MIN_LOAD_SHARE, 1 / count + alongX[index]! + alongZ[index]!));
  const total = shares.reduce((sum, share) => sum + share, 0);
  return shares.map((share) => share / total);
};
