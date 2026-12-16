import { beforeAll, describe, expect, it } from 'vitest';
import { ALLOWANCE_METRES, CrossingProbe } from './crossingProbe.ts';
import { benchOf, driveAt, HATCHBACK, loadRapier, TRUCK } from './impactBenchSupport.ts';
import { sweepGroup } from './sweeps.ts';

/**
 * The envelope in which a build never passes through a participant. The probes are independent of the layer and the
 * solver (`CrossingProbe`), and hard CCD is off on the build, so the soft CCD the reach decision sets is what protects
 * the person.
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

interface Cell {
  readonly speed: number;
  readonly massKg: number;
  readonly size: { readonly halfWidth: number; readonly height: number };
  readonly turn: number;
}

const CELLS: Cell[] = SPEEDS.flatMap((speed) =>
  MASSES_KG.flatMap((massKg) => SIZES.flatMap((size) => TURN_RATES.map((turn) => ({ speed, massKg, size, turn })))),
);

const run = (spec: typeof HATCHBACK | typeof TRUCK, { speed, massKg, size, turn }: Cell) => {
  const bench = benchOf();
  const build = driveAt(bench, spec, speed, 6);
  build.body.setAngvel({ x: 0, y: turn, z: 0 }, true);
  build.body.enableCcd(false);
  const person = bench.addPerson('a', [0, 0, 1.2], [0, 0, 0], massKg);
  person.halfWidth = size.halfWidth;
  person.height = size.height;
  const probe = new CrossingProbe(bench, 1, ['a']);
  let fallbacks = 0;
  for (let index = 0; index < STEPS; index += 1) {
    probe.step();
    fallbacks += bench.layer.counts.fallbacks;
  }
  return { endDepth: probe.endDepth, swept: probe.swept, fallbacks };
};

describe('the build at road speed against the smallest body', () => {
  const smallest = CELLS.find(
    ({ speed, massKg, size, turn }) => speed === 40 && massKg === 80 && size === SIZES[0] && turn === 0,
  )!;

  it.each(BUILDS)('never lets the build through the body past the solver allowance, mass $massKg kg', (spec) => {
    const { endDepth, swept, fallbacks } = run(spec, smallest);
    expect(endDepth).toBeLessThanOrEqual(ALLOWANCE_METRES);
    expect(swept).toBe(true);
    expect(fallbacks, 'soft CCD keeps the build out, not the joint fallback behind it').toBe(0);
  });
});

sweepGroup('the swept penetration envelope', () => {
  describe.each(BUILDS)('a build of $massKg kg', (spec) => {
    it.each(CELLS)('keeps the person out of the hull at $speed m/s, $massKg kg, $size, turning $turn rad/s', (cell) => {
      const { endDepth, swept, fallbacks } = run(spec, cell);
      expect(endDepth).toBeLessThanOrEqual(ALLOWANCE_METRES);
      expect(swept).toBe(true);
      expect(fallbacks).toBe(0);
    });
  });
});
