import { describe, expect, it } from 'vitest';
import type { Body } from '../src/core/physics.ts';
import {
  type LegalityContext,
  legalAdvance,
  orientedPiece,
  sinksInto,
  slerp,
} from '../src/core/vehicleImpactLegality.ts';

const BLOCK = 0.5;
const PARAMS = { gravity: 0, stepHeight: 0 };
const wall = (x: number, y: number, z: number) => x >= 10 && y < 4 && z > -100;
const open = (): LegalityContext => ({ isSolid: () => false, params: PARAMS, blockSize: BLOCK, frozen: [] });
const body = (pos: [number, number, number]): Body => ({
  pos,
  vel: [0, 0, 0],
  halfWidth: 0.4,
  height: 3,
  onGround: false,
});

describe('sinksInto', () => {
  const Allowance = 0.05;
  const standing = body([0, 0, 0]);
  const upright = [0, 0, 0, 1] as const;
  type Vec = [number, number, number];
  const place = (
    translation: Vec,
    rotation: readonly [number, number, number, number] = upright,
    centre: Vec = [0, 0, 0],
  ) => ({
    translation,
    rotation,
    centre,
  });
  // The body's box spans -0.2..0.2 across and along; a slab 0.1 thick faces it along z.
  const slab: Vec = [1, 2, 0.05];
  const slabAt = (z: number, x = 0) => place([x, 1, z]);
  const travel = (from: number, to: number) => ({ half: slab, start: slabAt(from), end: slabAt(to) });
  const turnedAbout = (angle: number) => [0, Math.sin(angle / 2), 0, Math.cos(angle / 2)] as const;

  it('lets a box rest against a body or sink into it by exactly the allowance', () => {
    expect(sinksInto(standing, BLOCK, travel(-0.25, -0.25), Allowance)).toBe(false);
    expect(sinksInto(standing, BLOCK, travel(-0.25, -0.2), Allowance)).toBe(false);
  });

  it('catches a box that ends deeper in the body than the allowance', () => {
    expect(sinksInto(standing, BLOCK, travel(-0.5, -0.1), Allowance)).toBe(true);
  });

  it('catches a thin box driven through the body that ends clear of it', () => {
    expect(sinksInto(standing, BLOCK, travel(-0.5, 0.5), Allowance)).toBe(true);
  });

  it('lets a box pass beside the body', () => {
    expect(sinksInto(standing, BLOCK, { half: slab, start: slabAt(-0.5, 3), end: slabAt(0.5, 3) }, Allowance)).toBe(
      false,
    );
  });

  it('counts a path too long to sample as a sink instead of stepping over a body between coarse samples', () => {
    // A thin box a host places a kilometre away would be sampled about a metre apart, which a body 0.4 m across hides in.
    const reach = 1000;
    const between = -reach / 2 + 100.5 * (reach / 1024);
    const long = { half: slab, start: place([0, 1, -reach / 2]), end: place([0, 1, reach / 2]) };
    const hidden = body([0, 0, between / BLOCK]);
    expect(sinksInto(hidden, BLOCK, long, Allowance)).toBe(true);
  });

  it('measures depth along the way out, so a broad face turned 45 degrees is held to the allowance', () => {
    // A face turned a quarter turn about y: sunk 0.06 m along its own normal, which is 0.06 m of depth however it is turned.
    const turned = turnedAbout(Math.PI / 4);
    const sunk = (depth: number) => {
      const reach = 0.2 * Math.SQRT2 + 0.05;
      const along = (depth - reach) * Math.SQRT1_2;
      const at = place([along, 1, along], turned);
      return sinksInto(standing, BLOCK, { half: [1, 2, 0.05], start: at, end: at }, Allowance);
    };
    expect(sunk(0.04)).toBe(false);
    expect(sunk(0.06)).toBe(true);
  });

  it('catches a turning box whose corner passes through the body between two clear poses', () => {
    // A long bar swung half a turn about its middle, which sits beside the body: it ends where it began, clear of it.
    const bar: Vec = [1.5, 0.1, 0.1];
    const beside = place([0, 1, -0.6], upright);
    const swung = place([0, 1, -0.6], turnedAbout(Math.PI));
    expect(sinksInto(standing, BLOCK, { half: bar, start: beside, end: swung }, Allowance)).toBe(true);
  });
});

describe('slerp', () => {
  const about = (angle: number) => [0, Math.sin(angle / 2), 0, Math.cos(angle / 2)] as const;
  const angleBetween = (a: readonly number[], b: readonly number[]) =>
    2 * Math.acos(Math.abs(a.reduce((sum, value, axis) => sum + value * b[axis]!, 0)));

  it('turns at a constant rate, so a quarter of the way is a quarter of the angle, for a half turn and the long way round', () => {
    for (const whole of [Math.PI, 0.3, 2 * Math.PI - 0.1]) {
      const end = about(whole);
      for (const share of [0.25, 0.5, 0.75]) {
        const turned = slerp(about(0), end, share);
        const expected = Math.min(whole, 2 * Math.PI - whole) * share;
        expect(angleBetween(about(0), turned), `share ${share} of ${whole}`).toBeCloseTo(expected, 9);
      }
    }
  });
});

describe('legalAdvance', () => {
  it('accepts an advance through open space', () => {
    const advance = legalAdvance(body([0, 0, 0]), [1, 0, 1], open());
    expect(advance.miss).toBe(0);
  });

  it('refuses an advance into terrain and stops the body short of it', () => {
    const advance = legalAdvance(body([8, 0, 0]), [4, 0, 0], { ...open(), isSolid: wall });
    expect(advance.miss).toBeGreaterThan(0);
    expect(advance.place[0]).toBeLessThan(10);
  });

  it('refuses an advance into a frozen build and stops the body short of it', () => {
    const slab = orientedPiece({ centre: [3, 1, 0], half: [0.5, 2, 3], rotation: [0, 0, 0, 1] });
    const advance = legalAdvance(body([0, 0, 0]), [8, 0, 0], { ...open(), frozen: [slab] });
    expect(advance.miss).toBeGreaterThan(0);
    expect(advance.place[0]).toBeLessThan(2.5 / BLOCK);
  });

  it('leaves the body it was given where it was', () => {
    const subject = body([0, 0, 0]);
    legalAdvance(subject, [2, 0, 0], open());
    expect(subject.pos).toEqual([0, 0, 0]);
  });
});
