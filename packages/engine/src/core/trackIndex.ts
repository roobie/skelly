// A map-long road must not enter every column's test, so a site's tracks are asked through their segments filed by
// column; each answer equals the walk over every track's whole polyline.
import { segmentDistanceAt } from './authoredTerrain.mjs';
import { ColumnIndex, touchedColumns } from './columnIndex.ts';
import { CHUNK } from './coords.ts';

/** A track as the index reads it: a polyline and its surface width, in metres. */
export interface TrackLine {
  readonly points: readonly (readonly [number, number])[];
  readonly width: number;
}

interface Segment {
  /** The track's position in the list the index was built from. */
  readonly track: number;
  readonly a: readonly [number, number];
  readonly b: readonly [number, number];
  readonly halfWidth: number;
}

/**
 * The segments of a list of tracks, each filed under every column that its surface widened by `reach` metres touches,
 * plus one block against rounding. A column's segments come in track order, then point order, so one track's segments
 * are contiguous there.
 */
export class TrackSegments {
  private readonly index: ColumnIndex<Segment>;
  private readonly span: number;
  private readonly blockSize: number;
  private readonly reach: number;

  constructor(tracks: readonly TrackLine[], blockSize: number, reach: number) {
    this.span = CHUNK * blockSize;
    this.blockSize = blockSize;
    this.reach = reach;
    const segments: Segment[] = [];
    tracks.forEach(({ points, width }, track) => {
      for (let i = 1; i < points.length; i++) {
        segments.push({ track, a: points[i - 1]!, b: points[i]!, halfWidth: width / 2 });
      }
    });
    this.index = new ColumnIndex(segments, ({ a, b, halfWidth }) => {
      const grow = halfWidth + reach + blockSize;
      return touchedColumns(
        {
          x0: Math.min(a[0], b[0]) - grow,
          z0: Math.min(a[1], b[1]) - grow,
          x1: Math.max(a[0], b[0]) + grow,
          z1: Math.max(a[1], b[1]) + grow,
        },
        this.span,
      );
    });
  }

  /**
   * The lowest track position below `limit` whose surface, widened by `margin` metres, reaches the point; -1 when none
   * does. Within `reach` the point's own column holds every segment that can reach it. A wider margin also reads the
   * columns around it: a segment within the margin passes within `reach` of some point no farther than the excess.
   */
  firstWithin(x: number, z: number, margin: number, limit: number): number {
    if (margin <= this.reach) {
      for (const { track, a, b, halfWidth } of this.index.in(Math.floor(x / this.span), Math.floor(z / this.span))) {
        if (track >= limit) {
          return -1;
        }
        if (segmentDistanceAt(x, z, a, b) <= halfWidth + margin) {
          return track;
        }
      }
      return -1;
    }
    const excess = margin - this.reach + this.blockSize;
    let found = -1;
    for (const { track, a, b, halfWidth } of this.index.across(
      touchedColumns({ x0: x - excess, z0: z - excess, x1: x + excess, z1: z + excess }, this.span),
    )) {
      if (track < limit && (found < 0 || track < found) && segmentDistanceAt(x, z, a, b) <= halfWidth + margin) {
        found = track;
      }
    }
    return found;
  }

  /**
   * Visits each track below `limit` with a segment filed in the point's column, with the track's point nearest the
   * point and its clearance there (its distance past the track's half-width). Exact within `reach`: past it a nearer
   * segment may sit in another column.
   */
  eachNearest(x: number, z: number, limit: number, visit: (at: [number, number], clearance: number) => void): void {
    const segments = this.index.in(Math.floor(x / this.span), Math.floor(z / this.span));
    for (let i = 0; i < segments.length; ) {
      const { track, halfWidth } = segments[i]!;
      if (track >= limit) {
        return;
      }
      let best: { at: [number, number]; clearance: number } | undefined;
      for (; i < segments.length && segments[i]!.track === track; i++) {
        const { a, b } = segments[i]!;
        const dx = b[0] - a[0];
        const dz = b[1] - a[1];
        const length2 = dx * dx + dz * dz;
        const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / length2));
        const at: [number, number] = [a[0] + t * dx, a[1] + t * dz];
        const clearance = Math.hypot(x - at[0], z - at[1]) - halfWidth;
        if (!best || clearance < best.clearance) {
          best = { at, clearance };
        }
      }
      visit(best!.at, best!.clearance);
    }
  }

  /**
   * The least of `weigh` over every track's clearance at the point (its distance past the track's half-width), starting
   * from 1. `weigh` must return 1 for any clearance beyond `reach`: a track with no segment in the point's column, or
   * whose nearest segment lies outside it, is that far away.
   */
  leastWeight(x: number, z: number, weigh: (clearance: number) => number): number {
    const segments = this.index.in(Math.floor(x / this.span), Math.floor(z / this.span));
    let weight = 1;
    for (let i = 0; i < segments.length; ) {
      const { track, halfWidth } = segments[i]!;
      let closest = Number.POSITIVE_INFINITY;
      for (; i < segments.length && segments[i]!.track === track; i++) {
        const { a, b } = segments[i]!;
        closest = Math.min(closest, segmentDistanceAt(x, z, a, b));
      }
      weight = Math.min(weight, weigh(closest - halfWidth));
      if (weight === 0) {
        return 0;
      }
    }
    return weight;
  }
}
