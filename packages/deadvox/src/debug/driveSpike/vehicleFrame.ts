import { Vector3 } from 'three';

/** The vehicle frame's axes (`packages/engine/src/core/vehicleFrame.ts`) as the bench's physics and drawing take them. */
export const FORWARD: Readonly<Vector3> = new Vector3(0, 0, 1);
export const UP: Readonly<Vector3> = new Vector3(0, 1, 0);
export const LEFT: Readonly<Vector3> = new Vector3(1, 0, 0);

export const GRAVITY = 9.81;
