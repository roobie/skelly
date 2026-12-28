import { pressPlace, pressStands, seatTap } from '@skelly/presentation/internal/presentation/worldPress.ts';
import { describe, expect, it } from 'vitest';

const wheel = { vehicleId: 7, fittingId: 'wheel' };
const beside = { vehicleId: 7, fittingId: 'beside' };

describe('what a tap of the use key does from a seat', () => {
  const toward = { aim: { eye: [0, 0, 0] as const, direction: [1, 0, 0] as const }, fittingId: 'scope' };

  it('works a door looked straight at before taking up an instrument', () => {
    expect(seatTap({ observing: false, worksDoor: true, toward })?.kind).toBe('door');
    expect(seatTap({ observing: false, worksDoor: false, toward })).toEqual({ kind: 'lookThrough', ...toward });
    expect(seatTap({ observing: false, worksDoor: false, toward: undefined })).toBeUndefined();
  });

  it('leans back while looking through an instrument, whatever else is in reach', () => {
    expect(seatTap({ observing: true, worksDoor: true, toward })?.kind).toBe('leanBack');
  });
});

describe('where a press of the use key still acts', () => {
  it('is where it was made', () => {
    expect(pressStands(pressPlace(wheel, true), pressPlace(wheel, true))).toBe(true);
    expect(pressStands(pressPlace(undefined, false), pressPlace(undefined, false))).toBe(true);
  });

  it('is not another seat, nor the foot or a seat left for it', () => {
    const from = pressPlace(wheel, true);
    expect(pressStands(from, pressPlace(beside, true))).toBe(false);
    expect(pressStands(from, pressPlace(undefined, false))).toBe(false);
    expect(pressStands(pressPlace(undefined, false), from)).toBe(false);
  });

  it('is nowhere for a press made watching the seat from outside, which aimed at nothing', () => {
    const outside = pressPlace(wheel, false);
    expect(pressStands(outside, pressPlace(wheel, true))).toBe(false);
    expect(pressStands(outside, outside)).toBe(false);
    expect(pressStands(pressPlace(wheel, true), outside)).toBe(false);
  });
});
