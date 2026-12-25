import type { ViewShape } from '@skelly/engine/world';
import {
  LEAD_SECONDS,
  type LookAheadBounds,
  LookAheadCircles,
  type LookAheadMotion,
  lookAheadLead,
  NEAR_CHUNKS,
  OFFSET_STEP,
} from '@skelly/presentation/internal/vehicle/lookAhead.ts';
import { expect, it } from 'vitest';

const CHUNK_METRES = 16;
/**
 * The eye anywhere in the view's column, which spans [0, 1) on both axes in chunk columns: its corners and middle.
 */
const EYES: readonly (readonly [number, number])[] = [
  [0.01, 0.01],
  [0.99, 0.01],
  [0.01, 0.99],
  [0.99, 0.99],
  [0.5, 0.5],
];
const BOUNDS: readonly LookAheadBounds[] = [4, 8].map((radiusChunks) => ({ radiusChunks, chunkMetres: CHUNK_METRES }));
const SPEEDS = [0, 2, 10, 28, 40, 60];
const HEADINGS = [0, 1, -2.5];

const samples = (from: number, to: number, count: number): number[] =>
  Array.from({ length: count }, (_, index) => from + ((to - from) * index) / (count - 1));

const motionOf = (speed: number, heading: number): LookAheadMotion => ({ speed, heading });

/** The circle once its centre has eased all the way to its lead; undefined for the view's own disc. */
const settled = (bounds: LookAheadBounds, motion: LookAheadMotion): ViewShape | undefined =>
  new LookAheadCircles(bounds).at(motion, 1e3);

const includes = (circle: ViewShape | undefined, radius: number, dx: number, dz: number): boolean =>
  circle ? circle.includes(dx, dz, 0) : dx * dx + dz * dz <= radius * radius;

it('is the view radius disc around the view when the car stands still', () => {
  for (const bounds of BOUNDS) {
    for (const heading of HEADINGS) {
      expect(lookAheadLead(0, bounds)).toBe(0);
      expect(settled(bounds, motionOf(0, heading))).toBeUndefined();
    }
  }
});

it('leads further as speed grows, as far as the car travels while a ring meshes, up to a cap', () => {
  for (const bounds of BOUNDS) {
    const leads = samples(0, 200, 201).map((speed) => ({
      travel: (speed * LEAD_SECONDS) / CHUNK_METRES,
      lead: lookAheadLead(speed, bounds),
    }));
    for (const [index, { lead, travel }] of leads.entries()) {
      expect(lead).toBeLessThanOrEqual(travel);
      expect(lead).toBeGreaterThanOrEqual(leads[index - 1]?.lead ?? 0);
    }
    expect(leads[1]!.lead).toBe(leads[1]!.travel);
    expect(leads.at(-1)!.lead).toBeLessThan(leads.at(-1)!.travel);
  }
});

/** Every case of bounds, speed and velocity, out to a speed whose travel passes every cap. */
const cases = function* () {
  for (const bounds of BOUNDS) {
    for (const speed of [...SPEEDS, 200]) {
      for (const heading of HEADINGS) {
        yield { bounds, speed, heading };
      }
    }
  }
};

/** The columns holding ground within the near circle of an eye anywhere in the view's column. */
const nearColumns = function* () {
  for (const [ex, ez] of EYES) {
    for (const bearing of samples(-Math.PI, Math.PI, 36)) {
      for (const distance of samples(0, NEAR_CHUNKS, 5)) {
        yield [Math.floor(ex + distance * Math.sin(bearing)), Math.floor(ez + distance * Math.cos(bearing))] as const;
      }
    }
  }
};

it('keeps the near circle around the view inside the circle at every speed', () => {
  const missed: unknown[] = [];
  for (const { bounds, speed, heading } of cases()) {
    const circle = settled(bounds, motionOf(speed, heading));
    for (const [x, z] of nearColumns()) {
      if (!includes(circle, bounds.radiusChunks, x, z)) {
        missed.push({ radius: bounds.radiusChunks, speed, heading, x, z });
      }
    }
  }
  expect(missed.slice(0, 5)).toEqual([]);
});

it('keeps one circle while the car drives straight at a steady speed', () => {
  const circles = new LookAheadCircles(BOUNDS[1]!);
  circles.at(motionOf(28, 0.3), 1e3);
  const steady = circles.at(motionOf(28, 0.3), 1 / 60);
  expect(steady).toBeDefined();
  for (const wobble of samples(-0.01, 0.01, 9)) {
    expect(circles.at(motionOf(28 + wobble, 0.3 + wobble), 1 / 60)).toBe(steady);
  }
});

it('moves the circle back a step at a time when the car stops at once', () => {
  const circles = new LookAheadCircles(BOUNDS[1]!);
  circles.at(motionOf(40, 0), 1e3);
  let [x, z] = circles.offset;
  expect(Math.hypot(x, z)).toBeGreaterThan(2 * OFFSET_STEP);
  let frames = 0;
  while ((x !== 0 || z !== 0) && frames < 60 * 60) {
    circles.at(motionOf(0, 0), 1 / 60);
    const [nextX, nextZ] = circles.offset;
    expect(Math.hypot(nextX - x, nextZ - z)).toBeLessThanOrEqual(2 * OFFSET_STEP);
    [x, z] = [nextX, nextZ];
    frames += 1;
  }
  expect(frames).toBeGreaterThan(1);
  expect(circles.at(motionOf(0, 0), 1 / 60)).toBeUndefined();
});
