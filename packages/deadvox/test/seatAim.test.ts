import { pickSeat } from '@skelly/engine/internal/core/seatAim.ts';
import type { Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';

/** A part that is one box, a tenth of a metre thick, across the look at `x` metres ahead. */
const across = (x: number) => ({
  boxes: [{ min: [x, -0.5, -0.5] as Vec3, max: [x + 0.1, 0.5, 0.5] as Vec3 }],
  kit: [],
});
/** A box round the eye, as the coarse box of a hatch or a roof is. */
const around = { boxes: [{ min: [-0.5, -0.5, -0.5] as Vec3, max: [2, 0.5, 0.5] as Vec3 }], kit: [] };
const seats = new Map([
  ['mine', 'mine'],
  ['mineBack', 'mine'],
  ['other', 'other'],
  ['otherBack', 'other'],
]);

const pick = (parts: Record<string, ReturnType<typeof across>>, reachMetres = 2) =>
  pickSeat({
    parts: new Map(Object.entries(parts)),
    seats,
    occupied: 'mine',
    eye: [0, 0, 0],
    direction: [1, 0, 0],
    reachMetres,
  })?.fittingId;

describe('the seat picked from a seat', () => {
  it('is the seat a backrest stands for', () => {
    expect(pick({ otherBack: across(1) })).toBe('other');
  });

  it('is looked for past the own seat and backrest', () => {
    expect(pick({ mine: across(0.3), mineBack: across(0.5), other: across(1) })).toBe('other');
  });

  it('is hidden by any other part in front of it, and not by one behind it', () => {
    expect(pick({ door: across(0.5), other: across(1) })).toBeUndefined();
    expect(pick({ door: across(1.5), other: across(1) })).toBe('other');
  });

  it('is seen past a part whose box holds the eye', () => {
    expect(pick({ hatch: around, other: across(1) })).toBe('other');
  });

  it('is no further than reach', () => {
    expect(pick({ other: across(1) }, 0.9)).toBeUndefined();
  });
});
