import {
  type GroundLie,
  groundLie,
  type Heading,
  LEVEL_LIE,
  type LieSpan,
  laidOnGround,
} from '@skelly/engine/internal/core/groundLie.ts';
import { RampGround } from '@skelly/engine/internal/core/rampGround.ts';
import { type RampRead, slopeRiseAt } from '@skelly/engine/internal/core/rampSurface.ts';
import { World } from '@skelly/engine/internal/core/world.ts';
import type { SolidAt, Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';

const SOFT = 1;
/** How many cells the fixture's soft ground eases a one-block rise over. */
const RUN = 4;
/** A block that eases into no slope and that no slope eases up to. */
const HARD = 2;
const BLOCKS: RampRead['blocks'] = [{ solid: false }, { solid: true, rampLength: RUN }, { solid: true }];
/** A body as long as the slope's run, so its ends differ by most of a block when it lies along the fall line. */
const SPAN: LieSpan = { ahead: RUN / 2, behind: RUN / 2, halfWidth: 0.5 };
/** How far the slope rises from the middle of the body's upright box to its edge. */
const BOX_RISE = SPAN.halfWidth / RUN;
const UPHILL: Heading = [-1, 0];
const ACROSS: Heading = [0, 1];
const DIAGONAL: Heading = [-Math.SQRT1_2, Math.SQRT1_2];

/**
 * Soft ground with its top in row 0 and a one-block bank on it where x < 0, whose slope falls to x = `RUN`. A `kerb`
 * is a wall of hard blocks one high on the level ground from that x on.
 */
const bank = ({ slopes = true, kerb = undefined as number | undefined } = {}) => {
  const world = new World();
  world.ramps.set(slopes);
  for (let x = -4 * RUN; x < 4 * RUN; x++) {
    for (let z = -4 * RUN; z < 4 * RUN; z++) {
      for (let y = -1; y <= (x < 0 ? 1 : 0); y++) {
        world.setBlock(x, y, z, SOFT);
      }
      if (kerb !== undefined && x >= kerb) {
        world.setBlock(x, 1, z, HARD);
      }
    }
  }
  const { slopeAt } = new RampGround(world, BLOCKS);
  const isSolid: SolidAt = (x, y, z) => BLOCKS[world.getBlock(x, y, z)]!.solid;
  /** The drawn ground's height at a point of the fixture. */
  const heightAt = (x: number, z: number): number => {
    const row = x < 0 ? 2 : 1;
    const slope = slopeAt(Math.floor(x), row, Math.floor(z));
    return row + (slope ? slopeRiseAt(slope, x, z) : 0);
  };
  /** A body's base at a point, on the ground there unless at a height `y`, with how it lies along `heading`. */
  const lying = (x: number, z: number, heading: Heading, y = heightAt(x, z)) => {
    const base: Vec3 = [x, y, z];
    return { base, heading, lie: groundLie({ isSolid, slopes: slopeAt }, base, heading, SPAN) };
  };
  return { heightAt, lying };
};

type Lying = ReturnType<ReturnType<typeof bank>['lying']>;

/** The body's four corners and two ends, as offsets along and across its heading. */
const EXTREMES: readonly (readonly [number, number])[] = [
  [SPAN.ahead, 0],
  [-SPAN.behind, 0],
  [SPAN.ahead, SPAN.halfWidth],
  [SPAN.ahead, -SPAN.halfWidth],
  [-SPAN.behind, SPAN.halfWidth],
  [-SPAN.behind, -SPAN.halfWidth],
];

/** How far the body's underside is from the ground at its farthest extreme: above or sunk, in blocks. */
const worstGap = ({ base, heading: [fx, fz] }: Lying, lie: GroundLie, heightAt: (x: number, z: number) => number) =>
  Math.max(
    ...EXTREMES.map(([along, across]) => {
      const [x, y, z] = laidOnGround(lie, [along * fx - across * fz, 0, along * fz + across * fx]);
      return Math.abs(base[1] + y - heightAt(base[0] + x, base[2] + z));
    }),
  );

/** How steeply a lie falls along x, the fixture's fall line. */
const fallOf = ({ gradient: [alongX] }: GroundLie): number => Math.abs(alongX);

describe('how a lying body rests on sloped ground', () => {
  it.each([
    ['along', UPHILL],
    ['across', ACROSS],
    ['diagonal to', DIAGONAL],
  ] as const)(
    'meets the ground at both ends lying %s the fall line, where a level body does not',
    (_label, heading) => {
      const { heightAt, lying } = bank();
      const body = lying(RUN / 2, 0.5, heading);
      const level = worstGap(body, LEVEL_LIE, heightAt);
      const laid = worstGap(body, body.lie, heightAt);
      // Whatever way the body faces, some corner of it is half its width along the fall line from its middle; half of
      // that rise is enough to tell a body that misses the ground from one that meets it.
      expect(level).toBeGreaterThan(BOX_RISE / 2);
      expect(laid).toBeLessThan(level / 4);
    },
  );

  it('rests on a crest without sinking into it, tilted between the level top and the slope below', () => {
    const { heightAt, lying } = bank();
    const onSlope = lying(RUN / 2, 0.5, UPHILL).lie;
    const body = lying(0, 0.5, UPHILL);
    for (let along = -SPAN.behind; along <= SPAN.ahead; along += 0.125) {
      const [x, y] = laidOnGround(body.lie, [along * UPHILL[0], 0, 0]);
      expect(body.base[1] + y).toBeGreaterThanOrEqual(heightAt(body.base[0] + x, 0.5) - 1e-9);
    }
    expect(fallOf(body.lie)).toBeGreaterThan(0);
    expect(fallOf(body.lie)).toBeLessThan(fallOf(onSlope));
  });

  it('turns a little at a time as the body crawls over a crest, never at once', () => {
    const { lying } = bank();
    const whole = fallOf(lying(RUN / 2, 0.5, UPHILL).lie);
    const stride = 0.05;
    let last = fallOf(lying(RUN, 0.5, UPHILL).lie);
    for (let x = RUN; x >= -RUN; x -= stride) {
      const next = fallOf(lying(x, 0.5, UPHILL).lie);
      expect(Math.abs(next - last), `at x = ${x}`).toBeLessThan(whole / 4);
      last = next;
    }
  });

  it('lies level where a kerb holds its box up over the slope, and along that slope where none does', () => {
    // The box's middle is over the foot of the slope and its edge on the kerb, whose top its base is at.
    const [x, kerbTop] = [RUN - SPAN.halfWidth / 2, 2];
    expect(bank().lying(x, 0.5, UPHILL, kerbTop).lie).not.toBe(LEVEL_LIE);
    expect(bank({ kerb: RUN }).lying(x, 0.5, UPHILL, kerbTop).lie).toBe(LEVEL_LIE);
  });

  it('lies level on blocks: a step is no slope, with the body on it or over its edge', () => {
    const { lying } = bank({ slopes: false });
    for (const x of [RUN / 2, 0.25, -0.25]) {
      expect(lying(x, 0.5, UPHILL).lie).toBe(LEVEL_LIE);
    }
  });
});
