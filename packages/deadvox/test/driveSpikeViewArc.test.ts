import { describe, expect, it } from 'vitest';
import { yawRangeAt } from '../src/debug/driveSpike/driveLook.ts';
import {
  FAR_GROUND_ELEVATION,
  groundHalfAzimuth,
  halfDiagonalFovOf,
  type ViewArc,
  ViewArcs,
} from '../src/debug/driveSpike/viewArc.ts';

/*
 * Positions are in chunk columns, with the view's column spanning [0, 1) on both axes, so the column holding a point
 * is its floor. A bearing is `Math.atan2(x, z)`, as the arc reads one.
 */
const RADIUS_CHUNKS = 8;
const VERTICAL_FOV_DEGREES = 75;
const ASPECT = 16 / 9;
const FIELD = halfDiagonalFovOf(VERTICAL_FOV_DEGREES, ASPECT);
const SPEEDS = [0, 2, 10, 28, 40];
const HEADINGS = [0, 1, -2.5];
/** The eye anywhere in the view's column: its corners and middle. */
const EYES: readonly (readonly [number, number])[] = [
  [0.01, 0.01],
  [0.99, 0.01],
  [0.01, 0.99],
  [0.99, 0.99],
  [0.5, 0.5],
];

const samples = (from: number, to: number, count: number): number[] =>
  Array.from({ length: count }, (_, index) => from + ((to - from) * index) / (count - 1));

/** Checks many points for one assertion at the end, whose outcome also fails a sweep that checked nothing. */
class Sweep {
  private checked = 0;
  private readonly missed: number[][] = [];
  /** What every sweep should end with. */
  static readonly ALL_MESHED = { checked: true, missed: [] };

  /** Notes whether `arc` meshes the columns under the points at `distances` on `bearing` from every eye. */
  checkRay(arc: ViewArc, bearing: number, distances: readonly number[]): void {
    for (const [ex, ez] of EYES) {
      for (const distance of distances) {
        this.checked += 1;
        const x = ex + distance * Math.sin(bearing);
        const z = ez + distance * Math.cos(bearing);
        if (!arc.includes(Math.floor(x), Math.floor(z), 0)) {
          this.missed.push([ex, ez, bearing, distance]);
        }
      }
    }
  }

  /** Whether any point was checked, and the first few the arc missed. */
  outcome(): { checked: boolean; missed: number[][] } {
    return { checked: this.checked > 0, missed: this.missed.slice(0, 5) };
  }
}

const TAN_HALF_VERTICAL = Math.tan((VERTICAL_FOV_DEGREES * Math.PI) / 360);
const TAN_HALF_HORIZONTAL = TAN_HALF_VERTICAL * ASPECT;

/**
 * Bearings, from the look's own, of rays across the screen of a camera at `pitch` and `roll` that may meet ground past
 * the near circle: only rays near level do.
 */
const farGroundBearings = (pitch: number, roll: number): number[] =>
  samples(-TAN_HALF_HORIZONTAL, TAN_HALF_HORIZONTAL, 7).flatMap((u) =>
    samples(-TAN_HALF_VERTICAL, TAN_HALF_VERTICAL, 7).flatMap((v) => {
      // The ray in the camera's frame (right, up, forward), rolled, then pitched.
      const right = u * Math.cos(roll) - v * Math.sin(roll);
      const lifted = u * Math.sin(roll) + v * Math.cos(roll);
      const up = lifted * Math.cos(pitch) + Math.sin(pitch);
      const forward = Math.cos(pitch) - lifted * Math.sin(pitch);
      const level = Math.abs(Math.atan2(up, Math.hypot(right, forward))) <= FAR_GROUND_ELEVATION;
      return level ? [Math.atan2(right, forward)] : [];
    }),
  );

const arcsAt = (speed: number, heading: number, lookYaw = 0): ViewArc =>
  new ViewArcs(RADIUS_CHUNKS, FIELD).at(heading, speed, lookYaw);

const columnsOf = (arc: ViewArc): [number, number][] => {
  const r = Math.ceil(arc.extent);
  const columns: [number, number][] = [];
  for (let dz = -r; dz <= r; dz++) {
    for (let dx = -r; dx <= r; dx++) {
      if (arc.includes(dx, dz, 0)) {
        columns.push([dx, dz]);
      }
    }
  }
  return columns;
};

const DISC_COLUMNS = columnsOf({
  includes: (dx, dz) => Math.hypot(dx, dz) <= RADIUS_CHUNKS,
  extent: RADIUS_CHUNKS,
  heading: 0,
  halfAngle: Math.PI,
  near: RADIUS_CHUNKS,
  reach: RADIUS_CHUNKS,
}).length;

describe.each(SPEEDS)('the view arc at %i m/s', (speed) => {
  it('meshes all ground within the near radius', () => {
    const sweep = new Sweep();
    for (const heading of HEADINGS) {
      const arc = arcsAt(speed, heading);
      for (const bearing of samples(-Math.PI, Math.PI, 72)) {
        sweep.checkRay(arc, bearing, samples(0, arc.near, 12));
      }
    }
    expect(sweep.outcome()).toEqual(Sweep.ALL_MESHED);
  });

  it('meshes all ground within the look range and the reach', () => {
    const sweep = new Sweep();
    const range = yawRangeAt(speed) + groundHalfAzimuth(FIELD);
    for (const heading of HEADINGS) {
      const arc = arcsAt(speed, heading);
      for (const off of samples(-range, range, 41)) {
        sweep.checkRay(arc, heading + off, samples(0, arc.reach, 24));
      }
    }
    expect(sweep.outcome()).toEqual(Sweep.ALL_MESHED);
  });

  it('meshes no column two columns or more from both the near circle and the look sector', () => {
    const offsets = samples(-2, 2, 21).flatMap((ox) =>
      samples(-2, 2, 21).flatMap((oz) => (Math.hypot(ox, oz) <= 2 ? [[ox, oz] as const] : [])),
    );
    for (const heading of HEADINGS) {
      const arc = arcsAt(speed, heading);
      const inRegion = (x: number, z: number): boolean => {
        const turn = Math.atan2(x, z) - heading;
        const off = Math.abs(Math.atan2(Math.sin(turn), Math.cos(turn)));
        return Math.hypot(x, z) <= arc.near || (Math.hypot(x, z) <= arc.reach && off <= arc.halfAngle);
      };
      const stray = columnsOf(arc).filter(([dx, dz]) => !offsets.some(([ox, oz]) => inRegion(dx + ox, dz + oz)));
      expect(stray).toEqual([]);
    }
  });

  it('never leaves ground unmeshed that the free look can see at that speed, at any pitch and roll', () => {
    const sweep = new Sweep();
    const range = Math.min(Math.PI, yawRangeAt(speed));
    const rays = samples(-1.4, 1.4, 9).flatMap((pitch) =>
      [-0.4, 0, 0.4].flatMap((roll) => farGroundBearings(pitch, roll)),
    );
    for (const heading of HEADINGS) {
      for (const yaw of samples(-range, range, 7)) {
        const arc = arcsAt(speed, heading, yaw);
        for (const ray of rays) {
          sweep.checkRay(arc, heading + yaw + ray, samples(arc.near, arc.reach, 16));
        }
      }
    }
    expect(sweep.outcome()).toEqual(Sweep.ALL_MESHED);
  });

  it('meshes no more columns than the full disc', () => {
    for (const heading of HEADINGS) {
      expect(columnsOf(arcsAt(speed, heading)).length).toBeLessThanOrEqual(DISC_COLUMNS);
    }
  });
});

it('narrows and reaches further as speed grows, from a full circle at a standstill', () => {
  const arcs = SPEEDS.map((speed) => arcsAt(speed, 0));
  expect(arcs[0]!.halfAngle).toBe(Math.PI);
  for (const [index, arc] of arcs.slice(1).entries()) {
    expect(arc.halfAngle).toBeLessThanOrEqual(arcs[index]!.halfAngle);
    expect(arc.reach).toBeGreaterThanOrEqual(arcs[index]!.reach);
  }
  expect(arcs.at(-1)!.halfAngle).toBeLessThan(arcs[0]!.halfAngle);
  expect(arcs.at(-1)!.reach).toBeGreaterThan(arcs[0]!.reach);
});

it('keeps covering a look still outside the range while the bound eases it back', () => {
  const sweep = new Sweep();
  const speed = 40;
  const yaw = Math.PI / 2 + yawRangeAt(speed);
  const arc = arcsAt(speed, 0, yaw);
  sweep.checkRay(arc, yaw, samples(arc.near, arc.reach, 16));
  expect(sweep.outcome()).toEqual(Sweep.ALL_MESHED);
});

it('hands out the same arc while the heading and speed stay within one step, so the streamer keeps it', () => {
  const arcs = new ViewArcs(RADIUS_CHUNKS, FIELD);
  expect(arcs.at(0.3, 28, 0)).toBe(arcs.at(0.3001, 28.01, 0.1));
});
