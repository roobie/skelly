export type Vec3 = readonly [number, number, number];

export interface Quaternion {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly w: number;
}

export const vec = ({ x, y, z }: { readonly x: number; readonly y: number; readonly z: number }): Vec3 => [x, y, z];

export const add = (a: Vec3, b: Vec3): Vec3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];

export const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];

export const scale = (a: Vec3, k: number): Vec3 => [a[0] * k, a[1] * k, a[2] * k];

export const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];

export const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

export const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

/** `v` turned by `q`. */
export const rotate = (q: Quaternion, v: Vec3): Vec3 => {
  const t = scale(cross([q.x, q.y, q.z], v), 2);
  return add(add(v, scale(t, q.w)), cross([q.x, q.y, q.z], t));
};

/** `v` as seen from a frame turned by `q`: the inverse turn. */
export const unrotate = (q: Quaternion, v: Vec3): Vec3 => rotate({ x: -q.x, y: -q.y, z: -q.z, w: q.w }, v);

/** A body-frame point in the world. */
export const toWorld = (position: Vec3, q: Quaternion, local: Vec3): Vec3 => add(position, rotate(q, local));

/** The vehicle frame's axes: z forward, y up, and x to the left of a driver facing forward. */
export const FORWARD: Vec3 = [0, 0, 1];
export const UP: Vec3 = [0, 1, 0];
export const LEFT: Vec3 = [1, 0, 0];
