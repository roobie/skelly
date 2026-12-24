import { pickFromSeat, pickSeat } from '@skelly/engine/internal/core/seatAim.ts';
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

describe('what is picked from a seat with a doorway of its own', () => {
  /** A doorway straight ahead, a metre off. */
  const doorway = {
    owner: 'shell',
    opening: 'own',
    volume: {
      origin: [1, 0, 0] as Vec3,
      axes: [
        [1, 0, 0],
        [0, 1, 0],
        [0, 0, 1],
      ] as [Vec3, Vec3, Vec3],
      box: { min: [0, -0.5, -0.5] as Vec3, max: [0.1, 0.5, 0.5] as Vec3 },
    },
    closures: ['door'],
  };
  const picked = (parts: Record<string, ReturnType<typeof across>>) =>
    pickFromSeat({
      parts: new Map(Object.entries(parts)),
      seats,
      occupied: 'mine',
      doorways: [doorway],
      eye: [0, 0, 0],
      direction: [1, 0, 0],
      reachMetres: 2,
    });

  it('is the doorway past a part whose coarse box covers it', () => {
    expect(picked({ hatch: across(0.5) })?.kind).toBe('doorway');
  });

  it('is another seat in front of the doorway, and the doorway in front of another seat', () => {
    expect(picked({ other: across(0.5) })?.kind).toBe('seat');
    expect(picked({ other: across(1.5) })?.kind).toBe('doorway');
  });

  it('is nothing where a part hides another seat that stands in front of the doorway', () => {
    expect(picked({ crate: across(0.3), other: across(0.6) })).toBeUndefined();
  });

  it('is the doorway by its shut door too,which stands outside its clear volume', () => {
    expect(picked({ door: across(0.7) })).toMatchObject({ kind: 'doorway', distanceMetres: 0.7 });
  });
});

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
