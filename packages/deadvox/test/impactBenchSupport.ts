import { readFileSync } from 'node:fs';
import type { Body } from '@skelly/engine/world';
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

/** The ground deceleration of a shoved body at `g` times gravity, in metres a second squared. */
export const groundDecelerationAt = (g: number): number => g * 9.81;

/**
 * What a step of the bench left that a continuation must repeat: each build's pose and velocity, each person's place,
 * velocity and contact velocity, and whether the person is in the solve. Plain data, so `differences` can compare it.
 */
export const stateOf = (bench: ImpactBench, ids: readonly string[]): unknown =>
  JSON.parse(
    JSON.stringify([
      bench.layer.builds.all().map(({ body }) => [body.translation(), body.rotation(), body.linvel(), body.angvel()]),
      ids.map((id) => {
        const person = bench.layer.bodyOf(id);
        return person ? [person.pos, person.vel, bench.layer.carryOf(id) ?? null, bench.layer.inSolve(id)] : null;
      }),
    ]),
  );

/** The records a bench made from `step` on, as plain data, so a continuation's stream can be compared with the whole run's. */
/**
 * The strikes a bench logged from `step` on, by what was decided: who struck whom, where and in which episode. Their
 * impulses are solver output and a shove too light to matter may fall either side of the solver's noise, so neither is
 * compared.
 */
export const recordsFrom = (bench: ImpactBench, step: number) =>
  bench.layer.records
    .filter((record) => record.step >= step && record.kind !== 'shove')
    .map(({ step: at, kind, buildId, participantId, episode, fittingId, partId }) => ({
      at,
      kind,
      buildId,
      participantId,
      episode,
      fittingId,
      partId,
    }));

/**
 * How far a fresh harness may stray from the run it continues, relative to the quantity. A fresh solver world has lost the
 * contact impulses the old one warm-started from, so bodies in contact leave it with a different share of the impulse;
 * the margin is wide enough for that and narrow enough to catch a lost carry or a lost velocity. Decisions and
 * identities, which are not numbers, must match exactly.
 */
const SOLVER_NOISE = 0.15;

/** Where two plain values differ: numbers beyond the solver's noise, anything else at all. Empty when they continue as one. */
export const differences = (actual: unknown, expected: unknown, path = ''): string[] => {
  if (typeof actual === 'number' && typeof expected === 'number') {
    return Math.abs(actual - expected) <= SOLVER_NOISE * Math.max(1, Math.abs(actual), Math.abs(expected))
      ? []
      : [`${path}: ${actual} against ${expected}`];
  }
  if (Array.isArray(actual) && Array.isArray(expected)) {
    return actual.length === expected.length
      ? actual.flatMap((item, index) => differences(item, expected[index], `${path}[${index}]`))
      : [
          `${path}: ${actual.length} entries against ${expected.length}`,
          ...(actual.length > expected.length
            ? [`extra ${JSON.stringify(actual.slice(expected.length))}`]
            : [`missing ${JSON.stringify(expected.slice(actual.length))}`]),
        ];
  }
  if (actual && expected && typeof actual === 'object' && typeof expected === 'object') {
    return Object.keys({ ...actual, ...expected }).flatMap((key) =>
      differences(
        (actual as Record<string, unknown>)[key],
        (expected as Record<string, unknown>)[key],
        `${path}.${key}`,
      ),
    );
  }
  return actual === expected ? [] : [`${path}: ${String(actual)} against ${String(expected)}`];
};

/** Brings a build to a dead stop, spin included: a frictionless rigid build would otherwise turn, and stay a seed, for ever. */
export const stopBuild = (bench: ImpactBench, id = 1): void => {
  const { body } = bench.layer.builds.get(id)!;
  body.setLinvel({ x: 0, y: 0, z: 0 }, true);
  body.setAngvel({ x: 0, y: 0, z: 0 }, true);
};

/** How deep, in blocks, `behind`'s box reaches into `front`'s along z, for two people in one lane: positive is overlap. */
export const overlapZ = (front: Body, behind: Body): number =>
  behind.pos[2] + behind.halfWidth - (front.pos[2] - front.halfWidth);
