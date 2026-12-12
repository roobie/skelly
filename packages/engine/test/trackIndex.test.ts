import { describe, expect, it } from 'vitest';
import { polylineDistance, polylineDistanceAt, smoothstep } from '../src/core/authoredTerrain.mjs';
import { Rng } from '../src/core/random.ts';
import { type TrackLine, TrackSegments } from '../src/core/trackIndex.ts';

type Point = readonly [number, number];

const BLOCK = 0.5;
const SPAN = 400;

/** A map-long track zigzagging along x, one vertex every `step` metres. */
const zigzag = (z: number, amplitude: number, step: number, width: number): TrackLine => {
  const points: [number, number][] = [];
  for (let x = 0; x <= SPAN; x += step) {
    points.push([x, z + (points.length % 2 === 0 ? 0 : amplitude)]);
  }
  return { points, width };
};

// Long tracks that cross, a twin of the first (so every hit on it ties), a repeated vertex (a zero-length segment),
// a lone point (no segment at all), and a wide diagonal road across the whole map.
const tracks: readonly TrackLine[] = [
  zigzag(100, 7.3, 23, 6),
  zigzag(100, 7.3, 23, 6),
  zigzag(140, -11, 41, 3),
  {
    points: [
      [3, 3],
      [SPAN - 5, SPAN - 9],
    ],
    width: 9,
  },
  {
    points: [
      [200, 0],
      [201.25, 180],
      [201.25, 180],
      [205, SPAN],
    ],
    width: 1,
  },
  { points: [[50, 50]], width: 4 },
];

/** Query points: spread over the map and past it, on column seams, and on the very edge of a track's surface. */
const queryPoints = (): Point[] => {
  const rng = Rng.stream(7, 'track-index-test');
  const points: Point[] = [];
  for (let i = 0; i < 4000; i++) {
    points.push([rng.range(-30, SPAN + 30), rng.range(-30, SPAN + 30)]);
  }
  for (let i = 0; i < 1000; i++) {
    const seam = 16 * BLOCK * rng.int(0, SPAN / (16 * BLOCK));
    points.push(rng.chance(0.5) ? [seam, rng.range(0, SPAN)] : [rng.range(0, SPAN), seam]);
  }
  for (let i = 0; i < 2000; i++) {
    const { points: line, width } = tracks[rng.int(0, tracks.length - 2)]!;
    const j = rng.int(1, line.length - 1);
    const [ax, az] = line[j - 1]!;
    const [bx, bz] = line[j]!;
    const t = rng.next();
    const length = Math.hypot(bx - ax, bz - az) || 1;
    const offset = (width / 2 + rng.int(0, 3) * BLOCK) * (rng.chance(0.5) ? 1 : -1);
    points.push([
      ax + t * (bx - ax) - ((bz - az) / length) * offset,
      az + t * (bz - az) + ((bx - ax) / length) * offset,
    ]);
  }
  return points;
};

/** The walk the index replaces: the first track, in order, whose whole polyline passes within reach. */
const linearFirstWithin = (x: number, z: number, margin: number, limit: number): number =>
  tracks.slice(0, limit).findIndex((track) => polylineDistance([x, z], track.points) <= track.width / 2 + margin);

describe('TrackSegments', () => {
  it('finds the same first track as a walk over every polyline, at every margin and limit', () => {
    const answers: {
      readonly found: number;
      readonly margin: number;
      readonly reach: number;
      readonly limit: number;
      at: Point;
    }[] = [];
    for (const reach of [0, 1.5]) {
      const index = new TrackSegments(tracks, BLOCK, reach);
      const cases = queryPoints().flatMap((at) =>
        [0, reach / 2, reach, reach + 2.75, 12].flatMap((margin) =>
          [tracks.length, 3].map((limit) => ({ at, margin, limit })),
        ),
      );
      for (const { at, margin, limit } of cases) {
        const found = linearFirstWithin(at[0], at[1], margin, limit);
        const actual = index.firstWithin(at[0], at[1], margin, limit);
        // Constructing a diagnostic for every successful query makes the sweep time out under load.
        if (actual !== found) {
          expect(actual, `${at} margin ${margin} limit ${limit}`).toBe(found);
        }
        answers.push({ found, margin, reach, limit, at });
      }
    }
    const clearance = (at: Point, track: number) =>
      polylineDistance(at, tracks[track]!.points) - tracks[track]!.width / 2;
    // Guards: hits and misses, ties between the twin tracks, hits only the columns around the point can find, and a
    // hit the full list finds that the lower limit cuts off.
    expect(answers.some(({ found }) => found < 0)).toBe(true);
    expect(answers.some(({ found, at, margin }) => found === 0 && clearance(at, 1) <= margin)).toBe(true);
    expect(answers.some(({ found, at, reach }) => found >= 0 && clearance(at, found) > reach + BLOCK)).toBe(true);
    expect(
      answers.some(
        ({ found, at, margin, limit }) =>
          limit === 3 && found < 0 && linearFirstWithin(at[0], at[1], margin, tracks.length) >= 3,
      ),
    ).toBe(true);
  });

  it('weighs every track as a walk over every polyline does, within the reach it was built for', () => {
    let partial = 0;
    let zero = 0;
    for (const shoulder of [0, 1.5]) {
      const weigh = (clearance: number): number =>
        shoulder === 0 ? Number(clearance > 0) : smoothstep(Math.min(1, Math.max(0, clearance) / shoulder));
      const index = new TrackSegments(tracks, BLOCK, shoulder);
      for (const [x, z] of queryPoints()) {
        let expected = 1;
        for (const track of tracks) {
          expected = Math.min(expected, weigh(polylineDistanceAt(x, z, track.points) - track.width / 2));
        }
        expect(index.leastWeight(x, z, weigh), `${x},${z} shoulder ${shoulder}`).toBe(expected);
        partial += Number(expected > 0 && expected < 1);
        zero += Number(expected === 0);
      }
    }
    expect(partial).toBeGreaterThan(0);
    expect(zero).toBeGreaterThan(0);
  });
});
