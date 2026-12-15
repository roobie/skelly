import { describe, expect, it } from 'vitest';
import type { Body } from '../src/core/physics.ts';
import { type LegalityContext, legalAdvance, orientedPiece } from '../src/core/vehicleImpactLegality.ts';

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
