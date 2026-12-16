import { describe, expect, it } from 'vitest';
import { endPoseDepth, type Mover, sweptPenetration } from './sweptPenetration.ts';

const UPRIGHT = [0, 0, 0, 1] as const;
const ALLOWANCE = 0.05;

const box = (half: number, thin = half): Mover['boxes'] => [{ centre: [0, 0, 0], half: [half, half, thin] }];

const still = (position: readonly [number, number, number]): Mover => ({
  boxes: box(1),
  from: { position, rotation: UPRIGHT },
  to: { position, rotation: UPRIGHT },
});

describe('the swept penetration check', () => {
  it('flags a thin box carried wholly through another whose end poses are both clear', () => {
    const wall = still([0, 0, 0]);
    const slab: Mover = {
      boxes: box(1, 0.05),
      from: { position: [0, 0, -5], rotation: UPRIGHT },
      to: { position: [0, 0, 5], rotation: UPRIGHT },
    };
    expect(endPoseDepth(slab, wall)).toBe(0);
    expect(sweptPenetration(slab, wall, ALLOWANCE).ok).toBe(false);
  });

  it('flags a rotating corner that clips another body for an instant', () => {
    const post = still([2.2, 0, 0]);
    const spinner: Mover = {
      boxes: box(1),
      from: { position: [0, 0, 0], rotation: UPRIGHT },
      to: { position: [0, 0, 0], rotation: [0, 0, 1, 0] },
    };
    expect(endPoseDepth(spinner, post)).toBe(0);
    expect(sweptPenetration(spinner, post, ALLOWANCE).ok).toBe(false);
  });

  it('passes a contact held exactly at the allowance', () => {
    const wall = still([0, 0, 0]);
    const resting: Mover = still([0, 0, 2 - ALLOWANCE]);
    expect(sweptPenetration(resting, wall, ALLOWANCE).ok).toBe(true);
  });

  it('flags a contact held beyond the allowance', () => {
    const wall = still([0, 0, 0]);
    expect(sweptPenetration(still([0, 0, 2 - 2 * ALLOWANCE]), wall, ALLOWANCE).ok).toBe(false);
  });
});
