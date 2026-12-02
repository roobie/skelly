import type { ViewShape } from '@skelly/engine/world';
import { yawRangeAt } from './driveLook.ts';
import { COLUMN_SPREAD, groundHalfAzimuth, NEAR_CHUNKS } from './viewArc.ts';

/**
 * The circle leads the view by the car's travel over this long, about the time the streamer takes to mesh the ground
 * that enters the disc ahead, so that ground is meshed by the time it comes within the view radius.
 * @internal Exported for tests.
 */
export const LEAD_SECONDS = 0.5;
/**
 * The circle's centre snaps to a grid of this many chunk columns and keeps its place until the eased centre has moved
 * a whole step from it, so driving straight at a steady speed keeps one circle.
 * @internal Exported for tests.
 */
export const OFFSET_STEP = 0.25;
/**
 * The centre moves no faster than this, in m/s, so a turn or a stop moves the circle back a sliver at a time, at what
 * the streamer pays for a view driving at this speed, rather than dropping a ring at once.
 */
const EASE_SPEED = 10;

/** What the circle is fitted to: the view radius, a chunk column's width and the camera's field. */
export interface LookAheadBounds {
  readonly radiusChunks: number;
  readonly chunkMetres: number;
  /** The camera's half diagonal field, as `halfDiagonalFovOf` gives it. */
  readonly halfDiagonalFov: number;
}

/** How the car moves and looks. Bearings are `Math.atan2(x, z)` of a direction. */
export interface LookAheadMotion {
  /** The car's speed in m/s. */
  readonly speed: number;
  /** The bearing of the car's horizontal velocity, along which the circle leads. */
  readonly heading: number;
  /** The bearing the car faces, about which the free look turns. */
  readonly facing: number;
  /** The look's yaw from `facing`, which may lie outside the speed's range while the bound eases it back. */
  readonly lookYaw: number;
}

/** The size of `angle` once wrapped into (−π, π]. */
const turnOf = (angle: number): number => Math.abs(Math.atan2(Math.sin(angle), Math.cos(angle)));

/**
 * How far either side of the velocity, in azimuth, the free look can show ground past the near circle: its range at
 * the speed or the look itself if wider, the screen's own half-width and the angle between velocity and facing.
 */
const sightHalfAngle = (motion: LookAheadMotion, groundAzimuth: number): number =>
  Math.min(
    Math.PI,
    Math.max(yawRangeAt(motion.speed), turnOf(motion.lookYaw)) + groundAzimuth + turnOf(motion.heading - motion.facing),
  );

/**
 * How far, in chunk columns, the circle's centre may lead the view along the velocity: the car's travel over
 * `LEAD_SECONDS`, cut so the circle still holds all the free look can show within `sightChunks` of the eye, the fog's
 * end, and the near circle around the view. A column holds ground within `COLUMN_SPREAD` of the eye's own place, and
 * the centre may sit `OFFSET_STEP` from where this puts it, so both are taken off the radius first. Zero when no lead
 * keeps that sight, as for a look reaching past a right angle from the velocity with the fog ending near the view
 * radius; the circle is then the view's own disc.
 * @internal Exported for tests.
 */
export const lookAheadLead = (motion: LookAheadMotion, sightChunks: number, bounds: LookAheadBounds): number => {
  const room = bounds.radiusChunks - COLUMN_SPREAD - OFFSET_STEP;
  const half = sightHalfAngle(motion, groundHalfAzimuth(bounds.halfDiagonalFov));
  const across = sightChunks * Math.sin(half);
  if (across > room) {
    return 0;
  }
  // The sight's farthest point from a centre `lead` along the velocity is its far edge at the half angle, which lies
  // within the room for leads between these two.
  const along = sightChunks * Math.cos(half);
  const root = Math.sqrt(room * room - across * across);
  const travel = (motion.speed * LEAD_SECONDS) / bounds.chunkMetres;
  const lead = Math.max(0, Math.min(travel, along + root, room - NEAR_CHUNKS));
  // A sight farther than the room is held only by leads past the least one, which may exceed this lead.
  return lead >= along - root ? lead : 0;
};

const snapToStep = (value: number): number => Math.round(value / OFFSET_STEP) * OFFSET_STEP;

/** The view radius's circle around a centre `ox, oz` columns from the view's column. */
const circleAt = (radius: number, ox: number, oz: number): ViewShape => ({
  includes: (dx, dz, slack) => (dx - ox) ** 2 + (dz - oz) ** 2 <= (radius + slack) ** 2,
  extent: radius + Math.max(Math.abs(ox), Math.abs(oz)),
});

/**
 * The view's look-ahead circles: the full disc of the view radius, its centre led along the car's velocity by
 * `lookAheadLead`, eased and snapped so it moves in steps. Each circle is built once and handed out again, as the
 * streamer keeps a shape it is handed again.
 */
export class LookAheadCircles {
  private readonly bounds: LookAheadBounds;
  private readonly circles = new Map<string, ViewShape>();
  private eased: readonly [number, number] = [0, 0];
  private snapped: readonly [number, number] = [0, 0];

  constructor(bounds: LookAheadBounds) {
    this.bounds = bounds;
  }

  /** Where the circle's centre is, in chunk columns from the view's column. */
  get offset(): readonly [number, number] {
    return this.snapped;
  }

  /**
   * The circle for the car's `motion` and the fog's end `sightChunks` from the eye, after `seconds` of easing toward
   * its lead; undefined when its centre is the view's own, so the view meshes its own disc.
   */
  at(motion: LookAheadMotion, sightChunks: number, seconds: number): ViewShape | undefined {
    const lead = lookAheadLead(motion, sightChunks, this.bounds);
    const target = [lead * Math.sin(motion.heading), lead * Math.cos(motion.heading)] as const;
    const [ex, ez] = this.eased;
    const gap = Math.hypot(target[0] - ex, target[1] - ez);
    const step = (EASE_SPEED * Math.max(0, seconds)) / this.bounds.chunkMetres;
    const share = gap <= step ? 1 : step / gap;
    const eased = [ex + (target[0] - ex) * share, ez + (target[1] - ez) * share] as const;
    this.eased = eased;
    const snapped = [snapToStep(eased[0]), snapToStep(eased[1])] as const;
    const drift = Math.hypot(eased[0] - this.snapped[0], eased[1] - this.snapped[1]);
    // A centre that rounds to the view's own takes it, so a car at rest meshes its disc.
    if (drift > OFFSET_STEP || (snapped[0] === 0 && snapped[1] === 0)) {
      this.snapped = snapped;
    }
    const [ox, oz] = this.snapped;
    if (ox === 0 && oz === 0) {
      return undefined;
    }
    const key = `${ox},${oz}`;
    let circle = this.circles.get(key);
    if (!circle) {
      circle = circleAt(this.bounds.radiusChunks, ox, oz);
      this.circles.set(key, circle);
    }
    return circle;
  }
}
