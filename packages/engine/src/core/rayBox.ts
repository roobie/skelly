import type { Vec3 } from './coords.ts';

interface RayBox {
  readonly origin: Readonly<Vec3>;
  readonly direction: Readonly<Vec3>;
  readonly low: Readonly<Vec3>;
  readonly high: Readonly<Vec3>;
  readonly maxDistance: number;
}

/** How far along a ray it enters an axis-aligned box, in the direction's own lengths; undefined when it misses. */
export const rayBoxDistance = ({ origin, direction, low, high, maxDistance }: RayBox): number | undefined => {
  let near = 0;
  let far = maxDistance;
  for (let axis = 0; axis < 3; axis++) {
    const o = origin[axis]!;
    const d = direction[axis]!;
    if (Math.abs(d) < 1e-12) {
      if (o < low[axis]! || o > high[axis]!) {
        return undefined;
      }
      continue;
    }
    let a = (low[axis]! - o) / d;
    let b = (high[axis]! - o) / d;
    if (a > b) {
      [a, b] = [b, a];
    }
    near = Math.max(near, a);
    far = Math.min(far, b);
    if (near > far) {
      return undefined;
    }
  }
  return far >= 0 && near <= maxDistance ? near : undefined;
};
