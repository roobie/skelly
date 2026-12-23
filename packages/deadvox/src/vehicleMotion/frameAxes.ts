import type { Vec3 } from '@skelly/engine/world';

/** The vehicle frame's axes (`packages/engine/src/core/vehicleFrame.ts`) as vehicle motion takes them. */
export const FORWARD: Readonly<Vec3> = [0, 0, 1];
export const UP: Readonly<Vec3> = [0, 1, 0];
export const LEFT: Readonly<Vec3> = [1, 0, 0];
