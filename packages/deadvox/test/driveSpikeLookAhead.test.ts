import type { ViewShape } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { yawRangeAt } from '../src/debug/driveSpike/driveLook.ts';
import {
  LEAD_SECONDS,
  type LookAheadBounds,
  LookAheadCircles,
  type LookAheadMotion,
  lookAheadLead,
  OFFSET_STEP,
} from '../src/debug/driveSpike/lookAhead.ts';
import { NEAR_CHUNKS } from '../src/debug/driveSpike/viewArc.ts';
import { EYES, FIELD, SIGHT_RAYS, samples } from './driveSpikeSight.ts';

const CHUNK_METRES = 16;
const BOUNDS: readonly LookAheadBounds[] = [4, 8].map((radiusChunks) => ({
  radiusChunks,
  chunkMetres: CHUNK_METRES,
  halfDiagonalFov: FIELD,
}));
const SPEEDS = [0, 2, 10, 28, 40, 60];
const HEADINGS = [0, 1, -2.5];
/** The car's facing from its velocity: straight, sliding, and reversing. */
const SKEWS = [0, 0.3, Math.PI];
/** The fog's end as a share of the view radius, out to the view radius itself. */
const SIGHT_SHARES = [0.3, 0.6, 0.88, 1];

const motionOf = (speed: number, heading: number, skew = 0, lookYaw = 0): LookAheadMotion => ({
  speed,
  heading,
  facing: heading + skew,
  lookYaw,
});

/** The circle once its centre has eased all the way to its lead; undefined for the view's own disc. */
const settled = (bounds: LookAheadBounds, motion: LookAheadMotion, sightChunks: number): ViewShape | undefined =>
  new LookAheadCircles(bounds).at(motion, sightChunks, 1e3);

const includes = (circle: ViewShape | undefined, radius: number, dx: number, dz: number): boolean =>
  circle ? circle.includes(dx, dz, 0) : dx * dx + dz * dz <= radius * radius;

/** Every case of bounds, speed, velocity, facing and fog's end. */
const cases = function* () {
  for (const bounds of BOUNDS) {
    for (const speed of SPEEDS) {
      for (const heading of HEADINGS) {
        for (const skew of SKEWS) {
          for (const share of SIGHT_SHARES) {
            yield { bounds, speed, heading, skew, sightChunks: share * bounds.radiusChunks };
          }
        }
      }
    }
  }
};

it('is the view radius disc around the view when the car stands still', () => {
  for (const { bounds, heading, skew, sightChunks } of cases()) {
    expect(lookAheadLead(motionOf(0, heading, skew), sightChunks, bounds)).toBe(0);
    expect(settled(bounds, motionOf(0, heading, skew), sightChunks)).toBeUndefined();
  }
});

it('leads further as speed grows, as far as the car travels while a ring meshes, up to a cap', () => {
  const bounds = BOUNDS[1]!;
  const leads = samples(0, 60, 61).map((speed) => ({
    travel: (speed * LEAD_SECONDS) / CHUNK_METRES,
    lead: lookAheadLead(motionOf(speed, 0), 0.75 * bounds.radiusChunks, bounds),
  }));
  for (const [index, { lead, travel }] of leads.entries()) {
    expect(lead).toBeLessThanOrEqual(travel);
    expect(lead).toBeGreaterThanOrEqual(leads[index - 1]?.lead ?? 0);
  }
  expect(leads[1]!.lead).toBe(leads[1]!.travel);
  expect(leads.at(-1)!.lead).toBeLessThan(leads.at(-1)!.travel);
});

it('keeps the near circle around the view inside the circle at every speed', () => {
  const missed: unknown[] = [];
  for (const { bounds, speed, heading, skew, sightChunks } of cases()) {
    const circle = settled(bounds, motionOf(speed, heading, skew), sightChunks);
    for (const [ex, ez] of EYES) {
      for (const bearing of samples(-Math.PI, Math.PI, 36)) {
        for (const distance of samples(0, NEAR_CHUNKS, 5)) {
          const x = Math.floor(ex + distance * Math.sin(bearing));
          const z = Math.floor(ez + distance * Math.cos(bearing));
          if (!includes(circle, bounds.radiusChunks, x, z)) {
            missed.push({ radius: bounds.radiusChunks, speed, heading, skew, x, z });
          }
        }
      }
    }
  }
  expect(missed.slice(0, 5)).toEqual([]);
});

/**
 * The columns holding ground that a look turned by each of `yaws` from the bearing `facing` shows past the near circle
 * and within `sightChunks`, from any eye and at any pitch and roll.
 */
const seenColumns = function* (facing: number, yaws: readonly number[], sightChunks: number) {
  for (const yaw of yaws) {
    for (const ray of SIGHT_RAYS) {
      const bearing = facing + yaw + ray;
      for (const [ex, ez] of EYES) {
        for (const distance of samples(NEAR_CHUNKS, sightChunks, 12)) {
          yield [Math.floor(ex + distance * Math.sin(bearing)), Math.floor(ez + distance * Math.cos(bearing))] as const;
        }
      }
    }
  }
};

/** Checks many points for one assertion at the end, whose outcome also fails a sweep that checked nothing. */
class Sweep {
  private checked = 0;
  private readonly missed: unknown[] = [];
  /** What every sweep should end with. */
  static readonly ALL_MESHED = { checked: true, missed: [] };

  /**
   * Notes whether the settled circle meshes each column of the disc that a look turned by each of `yaws` from the
   * car's facing shows past the near circle and before the fog ends, at any pitch and roll.
   */
  checkLooks(bounds: LookAheadBounds, motion: LookAheadMotion, sightChunks: number, yaws: readonly number[]): void {
    const radius = bounds.radiusChunks;
    const circle = settled(bounds, motion, sightChunks);
    for (const [x, z] of seenColumns(motion.facing, yaws, sightChunks)) {
      if (x * x + z * z <= radius * radius) {
        this.checked += 1;
        if (!includes(circle, radius, x, z)) {
          this.missed.push({ radius, motion, sightChunks, x, z });
        }
      }
    }
  }

  /** Whether any column was checked, and the first few the circle missed. */
  outcome(): { checked: boolean; missed: unknown[] } {
    return { checked: this.checked > 0, missed: this.missed.slice(0, 5) };
  }
}

it('meshes every column of the disc that the free look can show before the fog ends, at any speed', () => {
  const sweep = new Sweep();
  for (const { bounds, speed, heading, skew, sightChunks } of cases()) {
    const range = Math.min(Math.PI, yawRangeAt(speed));
    sweep.checkLooks(bounds, motionOf(speed, heading, skew), sightChunks, samples(-range, range, 7));
  }
  expect(sweep.outcome()).toEqual(Sweep.ALL_MESHED);
});

it('keeps covering a look still outside the range while the bound eases it back', () => {
  const sweep = new Sweep();
  const speed = 40;
  const lookYaw = Math.PI / 2 + yawRangeAt(speed);
  for (const bounds of BOUNDS) {
    sweep.checkLooks(bounds, motionOf(speed, 0, 0, lookYaw), 0.6 * bounds.radiusChunks, [lookYaw]);
  }
  expect(sweep.outcome()).toEqual(Sweep.ALL_MESHED);
});

it('keeps one circle while the car drives straight at a steady speed', () => {
  const circles = new LookAheadCircles(BOUNDS[1]!);
  const sight = 0.6 * BOUNDS[1]!.radiusChunks;
  circles.at(motionOf(28, 0.3), sight, 1e3);
  const steady = circles.at(motionOf(28, 0.3), sight, 1 / 60);
  for (const wobble of samples(-0.01, 0.01, 9)) {
    expect(circles.at(motionOf(28 + wobble, 0.3 + wobble), sight, 1 / 60)).toBe(steady);
  }
});

it('moves the circle back a step at a time when the car stops at once', () => {
  const circles = new LookAheadCircles(BOUNDS[1]!);
  const sight = 0.6 * BOUNDS[1]!.radiusChunks;
  circles.at(motionOf(40, 0), sight, 1e3);
  let [x, z] = circles.offset;
  expect(Math.hypot(x, z)).toBeGreaterThan(2 * OFFSET_STEP);
  let frames = 0;
  while ((x !== 0 || z !== 0) && frames < 60 * 60) {
    circles.at(motionOf(0, 0), sight, 1 / 60);
    const [nextX, nextZ] = circles.offset;
    expect(Math.hypot(nextX - x, nextZ - z)).toBeLessThanOrEqual(2 * OFFSET_STEP);
    [x, z] = [nextX, nextZ];
    frames += 1;
  }
  expect(frames).toBeGreaterThan(1);
  expect(circles.at(motionOf(0, 0), sight, 1 / 60)).toBeUndefined();
});
