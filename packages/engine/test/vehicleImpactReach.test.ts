import { describe, expect, it } from 'vitest';
import {
  BUILD_BOUND,
  fastestPoint,
  overCeiling,
  type ReachBody,
  reachComponents,
  reachMetres,
  TRAVEL_CEILING,
} from '../src/core/vehicleImpactReach.ts';

const DT = 1 / 60;
const RELEASE = 0.05;
const REACH = reachMetres(DT, RELEASE);

const build = (key: string, x: number, seed = true, radius = 3): ReachBody => ({
  key: `build:${key}`,
  kind: 'build',
  centre: [x, 0, 0],
  radius,
  seed,
});
const person = (key: string, x: number, seed = false): ReachBody => ({
  key: `person:${key}`,
  kind: 'participant',
  centre: [x, 0, 0],
  radius: 1,
  seed,
});
const keysOf = (bodies: readonly ReachBody[]) => reachComponents(bodies, DT, RELEASE).flatMap(({ keys }) => keys);

describe('the reach decision', () => {
  it('admits a participant whose bound is within reach of a moving build and none beyond it', () => {
    const gap = 3 + 1 + REACH;
    expect(keysOf([build('a', 0), person('p', gap - 0.01)])).toContain('person:p');
    expect(keysOf([build('a', 0), person('p', gap + 0.01)])).toEqual([]);
  });

  it('reaches two steps of the ceiling beyond the release distance, for a closing build and a closing body', () => {
    expect(reachMetres(DT, RELEASE)).toBeGreaterThanOrEqual(2 * TRAVEL_CEILING * DT + RELEASE);
  });

  it('grows components through bodies in reach of a member, one radius for every pair', () => {
    const step = 2 + REACH - 0.01;
    const keys = keysOf([build('a', 0, true, 1), person('p', step), person('q', 2 * step)]);
    expect(keys).toEqual(['build:a', 'person:p', 'person:q']);
  });

  it('starts from a sliding participant as from a build, and from nothing that stands still', () => {
    expect(keysOf([person('p', 0, true), person('q', 1)])).toEqual(['person:p', 'person:q']);
    expect(keysOf([build('a', 0, false), person('p', 1)])).toEqual([]);
  });

  it('activates nothing for a component of builds alone', () => {
    expect(keysOf([build('a', 0), build('b', 2, false)])).toEqual([]);
  });

  it('is a function of the bodies alone, whatever order they are given in', () => {
    const bodies = [build('a', 0), person('p', 4), person('q', 6, true), person('far', 400)];
    const forward = reachComponents(bodies, DT, RELEASE);
    expect(reachComponents([...bodies].reverse(), DT, RELEASE)).toEqual(forward);
  });
});

describe('the travel ceiling', () => {
  it('counts rotation as speed at the build radius, and holds a build to half the ceiling', () => {
    expect(fastestPoint([3, 0, 4], [0, 2, 0], 2.5)).toBe(5 + 5);
    expect(BUILD_BOUND).toBe(TRAVEL_CEILING / 2);
  });

  it('rejects a body past the ceiling by its speed or by its path, and no other', () => {
    expect(overCeiling(TRAVEL_CEILING + 1, 0, DT)).toBe(true);
    expect(overCeiling(0, TRAVEL_CEILING * DT + 0.01, DT)).toBe(true);
    expect(overCeiling(TRAVEL_CEILING, TRAVEL_CEILING * DT, DT)).toBe(false);
  });
});
