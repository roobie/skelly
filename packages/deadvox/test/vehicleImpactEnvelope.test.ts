import { SOLVER_PENETRATION_BLOCKS } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { BENCH_BLOCK } from '../src/debug/driveSpike/impactBench.ts';
import { benchOf, driveAt, HATCHBACK, loadRapier, TRUCK } from './impactBenchSupport.ts';
import { sweepGroup } from './sweeps.ts';

/**
 * The envelope in which a build never passes through a participant. The probe is independent of the layer: it reads
 * where the build's front is and where the person stands, each as the world holds them, after every step. A speed,
 * a participant size or a mass the envelope misses shows as a person behind the build's front.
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

const STEPS = 160;

/**
 * How far the person's centre is inside the build's hull in the ground plane, in metres: a person the build has passed
 * through has its centre inside, whatever its size, while one pushed ahead or aside has it outside.
 */
const depthOf = ({ centre, half }: { centre: readonly number[]; half: readonly number[] }, pos: readonly number[]) => {
  const [x, z] = [pos[0]! * BENCH_BLOCK, pos[2]! * BENCH_BLOCK];
  return Math.max(0, Math.min(half[0]! - Math.abs(x - centre[0]!), half[2]! - Math.abs(z - centre[2]!)));
};

interface Cell {
  readonly speed: number;
  readonly massKg: number;
  readonly size: { readonly halfWidth: number; readonly height: number };
}

const CELLS: Cell[] = SPEEDS.flatMap((speed) =>
  MASSES_KG.flatMap((massKg) => SIZES.map((size) => ({ speed, massKg, size }))),
);

/**
 * The cells the envelope misses: a child-sized participant at road speed ends with its centre inside the hull's
 * footprint, deflected sideways through it. They are expected to fail, so a fix shows as an unexpected pass.
 */
const SMALL_HALF_WIDTH_BLOCKS = 0.5;
const ROAD_SPEED_METRES_PER_SECOND = 25;
const missesEnvelope = ({ speed, size }: Cell): boolean =>
  speed >= ROAD_SPEED_METRES_PER_SECOND && size.halfWidth < SMALL_HALF_WIDTH_BLOCKS;

const deepestOf = (spec: typeof HATCHBACK | typeof TRUCK, { speed, massKg, size }: Cell): number => {
  const bench = benchOf();
  const build = driveAt(bench, spec, speed, 6);
  const person = bench.addPerson('a', [0, 0, 1.2], [0, 0, 0], massKg);
  person.halfWidth = size.halfWidth;
  person.height = size.height;
  let deepest = 0;
  for (let index = 0; index < STEPS; index += 1) {
    bench.step();
    deepest = Math.max(deepest, depthOf(bench.layer.builds.boxes(build)[0]!, bench.layer.bodyOf('a')!.pos));
  }
  return deepest;
};

const TITLE = 'keeps the person out of the hull at $speed m/s, $massKg kg, $size';

sweepGroup('the swept penetration envelope', () => {
  describe.each(BUILDS)('a build of $massKg kg', (spec) => {
    it.each(CELLS.filter((cell) => !missesEnvelope(cell)))(TITLE, (cell) => {
      expect(deepestOf(spec, cell)).toBeLessThan(SOLVER_PENETRATION_BLOCKS * BENCH_BLOCK);
    });
    it.fails.each(CELLS.filter(missesEnvelope))(`${TITLE}, a known miss`, (cell) => {
      expect(deepestOf(spec, cell)).toBeLessThan(SOLVER_PENETRATION_BLOCKS * BENCH_BLOCK);
    });
  });
});
