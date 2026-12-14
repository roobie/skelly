import { describe, expect, it } from 'vitest';
import { knobStands } from '../src/core/authoredSite.ts';
import { makeScale } from '../src/core/scale.ts';
import type { Placed } from '../src/core/vegetation.ts';

// A knob is chosen from its cell's centre, then jittered; these cases own the ground it may land on.
const scale = makeScale(0.5);
const FLAT = 5;
const knob = (min: [number, number, number], max: [number, number, number]): Placed<string> => ({
  shape: 'fixture',
  origin: min,
  bounds: { x0: min[0], z0: min[2], x1: max[0], z1: max[2] },
  boxes: [{ min, max, block: 1 }],
});
const open = {
  scale,
  heightAt: () => FLAT,
  baseline: { classAt: () => 'rock', clearAt: () => true },
  profiles: { rock: { knobs: {} } } as Record<string, { knobs?: unknown }>,
  trees: [] as Placed<string>[],
  ground: { sandy: () => false, stepTop: () => undefined, trackAt: () => false },
};
const stone = knob([10, FLAT, 10], [12, FLAT + 2, 12]);

describe('knob footprint', () => {
  it('stands on open ground of a class with knobs', () => {
    expect(knobStands({ ...open, knob: stone })).toBe(true);
  });

  it.each([
    ['a track', { ground: { ...open.ground, trackAt: (x: number) => x === 11 } }],
    ['a step', { ground: { ...open.ground, stepTop: (x: number) => (x === 10 ? 3 : undefined) } }],
    ['a sandy shore', { ground: { ...open.ground, sandy: (_x: number, z: number) => z === 11 } }],
    ['ground cover leaves alone', { baseline: { ...open.baseline, clearAt: (x: number) => x !== 5.25 } }],
    [
      'a class with no knobs',
      { baseline: { ...open.baseline, classAt: (x: number) => (x > 5.4 ? 'pasture' : 'rock') } },
    ],
    ['a tree', { trees: [knob([11, 0, 11], [13, 8, 13])] }],
    ['a drop under one column', { heightAt: (x: number) => (x === 11 ? FLAT - 3 : FLAT) }],
  ])('refuses a footprint over %s', (_what, change) => {
    expect(knobStands({ ...open, ...change, knob: stone })).toBe(false);
  });

  it('judges the final footprint, not the cell centre the scatter chose', () => {
    // The knob's own cell centre is off the track; its jittered far column is on it.
    const track = { ...open.ground, trackAt: (x: number) => x === 11 };
    expect(knobStands({ ...open, ground: track, knob: knob([8, FLAT, 10], [10, FLAT + 2, 12]) })).toBe(true);
    expect(knobStands({ ...open, ground: track, knob: knob([10, FLAT, 10], [12, FLAT + 2, 12]) })).toBe(false);
  });
});
