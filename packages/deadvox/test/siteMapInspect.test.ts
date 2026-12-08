import { describe, expect, it } from 'vitest';
import { bearingBetween } from '../src/siteMapInspect.ts';

describe('the review map destinations', () => {
  it('measures bearings clockwise from north at −z, as the game faces', () => {
    const start: [number, number] = [10, -4];
    const toward = ([dx, dz]: [number, number]) => Math.round(bearingBetween(start, [start[0] + dx, start[1] + dz]));
    expect([toward([0, -30]), toward([30, 0]), toward([0, 30]), toward([-30, 0]), toward([20, -20])]).toEqual([
      0, 90, 180, 270, 45,
    ]);
  });
});
