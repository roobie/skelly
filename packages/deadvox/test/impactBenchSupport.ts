import { readFileSync } from 'node:fs';
import {
  ActiveCollisionTypes,
  awaitRapier,
  CoefficientCombineRule,
  ColliderDesc,
  Cylinder,
  JointData,
  Ray,
  RigidBodyDesc,
  RigidBodyType,
  rapierWasmUrl,
  World,
} from '../src/core/rapier.ts';
import type { ReplayApi } from '../src/debug/driveSpike/contactReplay.ts';
import { type BenchApi, type BenchOptions, ImpactBench } from '../src/debug/driveSpike/impactBench.ts';

// biome-ignore-start lint/style/useNamingConvention: the seam's bindings are handed over under their own names.
export const benchApi: BenchApi = {
  World,
  RigidBodyDesc,
  ColliderDesc,
  JointData,
  RigidBodyType,
  ActiveCollisionTypes,
  CoefficientCombineRule,
};
export const replayApi: ReplayApi = { ...benchApi, Ray, Cylinder };
// biome-ignore-end lint/style/useNamingConvention: see above.

export const loadRapier = async (): Promise<void> => {
  await awaitRapier(new Uint8Array(readFileSync(rapierWasmUrl())));
};

/** A hatchback's hull and a truck's, as single boxes of the right size. */
export const HATCHBACK = { massKg: 1100, boxes: [{ min: [-0.85, 0.35, -2.1], max: [0.85, 1.4, 2.1] }] } as const;
export const TRUCK = { massKg: 8600, boxes: [{ min: [-1.3, 0.6, -3.5], max: [1.3, 2.8, 3.5] }] } as const;

export const benchOf = (options: Omit<BenchOptions, 'api'> = {}): ImpactBench =>
  new ImpactBench({ api: benchApi, ...options });

/** The ground speed a build is driven at in the bench, in metres a second. */
export const ROAD_SPEED = 25;

/** A build `gapMetres` short of the origin, heading +z at `speed`, with a person standing at the origin. */
export const driveAt = (
  bench: ImpactBench,
  spec: (typeof HATCHBACK | typeof TRUCK) & { readonly driven?: boolean },
  speed: number,
  gapMetres = 8,
) => {
  const [
    {
      max: [, , half],
    },
  ] = spec.boxes as [(typeof spec.boxes)[number]];
  return bench.addBuild(1, {
    ...spec,
    position: [0, 0.001 - spec.boxes[0]!.min[1], -(gapMetres + half + 0.3)],
    velocity: [0, 0, speed],
  });
};

export const speedOf = (bench: ImpactBench, id = 1): number => {
  const { x, y, z } = bench.layer.builds.get(id)!.body.linvel();
  return Math.sqrt(x * x + y * y + z * z);
};
