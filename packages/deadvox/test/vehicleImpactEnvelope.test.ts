import { SOLVER_PENETRATION_BLOCKS } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { BENCH_BLOCK, type ImpactBench } from '../src/debug/driveSpike/impactBench.ts';
import type { Build } from '../src/vehicleImpact/impactBuilds.ts';
import { centreMetres } from '../src/vehicleImpact/impactProxies.ts';
import { benchOf, driveAt, HATCHBACK, loadRapier, TRUCK } from './impactBenchSupport.ts';
import { sweepGroup } from './sweeps.ts';
import { endPoseDepth, type Mover, type Pose, sweptPenetration } from './sweptPenetration.ts';

/**
 * The envelope in which a build never passes through a participant. The probes are independent of the layer and the
 * solver: they read where the build and the person stood before each step and after it, and check the pair at the end
 * poses and at every instant between them. A speed, a participant size, a mass or a turn the envelope misses shows as
 * penetration beyond the solver's allowance. Hard CCD is off on the build, so the soft CCD the reach decision sets is
 * what protects the person.
 */

beforeAll(loadRapier);

const SPEEDS = [10, 25, 40];
const BUILDS = [HATCHBACK, TRUCK];
const MASSES_KG = [80, 600];
// A child's body and a grown person's, in blocks.
const SIZES = [
  { halfWidth: 0.4, height: 3 },
  { halfWidth: 0.7, height: 3.8 },
];
// Driven straight, and turning at the edge of the envelope, in radians a second: a hatchback spun faster than this
// sinks a grown person into its hull past the allowance, so a build turning faster is outside it.
const TURN_RATES = [0, 0.5];

const STEPS = 160;
const ALLOWANCE_METRES = SOLVER_PENETRATION_BLOCKS * BENCH_BLOCK;

interface Cell {
  readonly speed: number;
  readonly massKg: number;
  readonly size: { readonly halfWidth: number; readonly height: number };
  readonly turn: number;
}

const CELLS: Cell[] = SPEEDS.flatMap((speed) =>
  MASSES_KG.flatMap((massKg) => SIZES.flatMap((size) => TURN_RATES.map((turn) => ({ speed, massKg, size, turn })))),
);

type Quat = readonly [number, number, number, number];

const buildPose = (build: Build): Pose => {
  const { x, y, z } = build.body.translation();
  const { x: qx, y: qy, z: qz, w } = build.body.rotation();
  return { position: [x, y, z], rotation: [qx, qy, qz, w] satisfies Quat };
};

const hullOf = (build: Build): Mover['boxes'] => build.colliders.map(({ centre, half }) => ({ centre, half }));

/** The deepest the pair overlapped at an end pose and the deepest at any instant of a step, over the whole run. */
const probe = (bench: ImpactBench, build: Build, size: Cell['size']): { endDepth: number; swept: boolean } => {
  const half = [size.halfWidth * BENCH_BLOCK, (size.height / 2) * BENCH_BLOCK, size.halfWidth * BENCH_BLOCK] as const;
  const personPose = (): Pose => ({
    position: centreMetres(bench.layer.bodyOf('a')!, BENCH_BLOCK),
    rotation: [0, 0, 0, 1],
  });
  let endDepth = 0;
  let swept = true;
  for (let index = 0; index < STEPS; index += 1) {
    const [buildFrom, personFrom] = [buildPose(build), personPose()];
    bench.step();
    const [buildTo, personTo] = [buildPose(build), personPose()];
    const hull: Mover = { boxes: hullOf(build), from: buildFrom, to: buildTo };
    const person: Mover = { boxes: [{ centre: [0, 0, 0], half }], from: personFrom, to: personTo };
    endDepth = Math.max(endDepth, endPoseDepth(hull, person));
    swept = swept && sweptPenetration(hull, person, ALLOWANCE_METRES).ok;
  }
  return { endDepth, swept };
};

const run = (spec: typeof HATCHBACK | typeof TRUCK, { speed, massKg, size, turn }: Cell) => {
  const bench = benchOf();
  const build = driveAt(bench, spec, speed, 6);
  build.body.setAngvel({ x: 0, y: turn, z: 0 }, true);
  build.body.enableCcd(false);
  const person = bench.addPerson('a', [0, 0, 1.2], [0, 0, 0], massKg);
  person.halfWidth = size.halfWidth;
  person.height = size.height;
  return probe(bench, build, size);
};

sweepGroup('the swept penetration envelope', () => {
  describe.each(BUILDS)('a build of $massKg kg', (spec) => {
    it.each(CELLS)('keeps the person out of the hull at $speed m/s, $massKg kg, $size, turning $turn rad/s', (cell) => {
      const { endDepth, swept } = run(spec, cell);
      expect(endDepth).toBeLessThanOrEqual(ALLOWANCE_METRES);
      expect(swept).toBe(true);
    });
  });
});
