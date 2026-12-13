import type { Body } from './physics.ts';
import type { SolidAt } from './raycast.ts';

/** Surface cells count down from the top, even when the swimmer's feet don't reach the bed. */
export const waterDepth = (wetBelow: (layers: number) => boolean): 1 | 2 | 3 => {
  if (!wetBelow(1)) {
    return 1;
  }
  return wetBelow(2) ? 3 : 2;
};

const PACE = { 1: 0.7, 2: 0.5, 3: 0.32 };

export const deepWater = (depth: number): boolean => depth >= 3;

export const waterAtFeet = (body: Body, liquid: SolidAt) => {
  const x = Math.floor(body.pos[0]);
  const feet = Math.floor(body.pos[1]);
  const z = Math.floor(body.pos[2]);
  if (!liquid(x, feet, z)) {
    return;
  }
  let surface = feet + 1;
  while (liquid(x, surface, z)) {
    surface += 1;
  }
  const depth = waterDepth((layers) => liquid(x, surface - 1 - layers, z));
  return { surface, depth, pace: PACE[depth] };
};

/** Vertical travel still goes through stepBody, including on regaining buoyancy under a ceiling. */
export const waterMotion = (
  body: Body,
  water: NonNullable<ReturnType<typeof waterAtFeet>>,
  { swim, eyeHeight, dt, blockSize }: { swim: boolean; eyeHeight: number; dt: number; blockSize: number },
) => {
  if (!deepWater(water.depth)) {
    return { braced: true };
  }
  const limit = 1 / blockSize;
  const target = water.surface - Math.max(0.25, eyeHeight - 0.25) / blockSize;
  body.vel[1] = swim ? Math.max(-limit, Math.min(limit, (target - body.pos[1]) / dt)) : -limit;
  return { braced: true, gravity: 0 };
};
