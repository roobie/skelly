import type { ViewShape } from '@skelly/engine/world';

/**
 * Every point of a column lies within half a diagonal of its centre, and the eye anywhere in the view's column lies
 * within half a diagonal of that column's centre, so a column can show ground in a region only if its centre lies
 * within a whole diagonal of it.
 */
const COLUMN_SPREAD = Math.SQRT2;
/**
 * The full circle kept around the view, in chunk columns, so a mirror or a shadow from behind never meets void.
 * @internal Exported for tests.
 */
export const NEAR_CHUNKS = 2;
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

/** What the circle is fitted to: the view radius and a chunk column's width. */
export interface LookAheadBounds {
  readonly radiusChunks: number;
  readonly chunkMetres: number;
}

/** How the car moves. */
export interface LookAheadMotion {
  /** The car's speed in m/s. */
  readonly speed: number;
  /** The bearing of the car's horizontal velocity, as `Math.atan2(x, z)`, along which the circle leads. */
  readonly heading: number;
}

/**
 * How far, in chunk columns, the circle's centre leads the view along the velocity: the car's travel over
 * `LEAD_SECONDS`, cut so the circle still holds the near circle around the view. A column holds ground within
 * `COLUMN_SPREAD` of the eye's own place, and the centre may sit `OFFSET_STEP` from where this puts it, so both are
 * taken off the radius first. Holding all the free look shows out to the fog's end as well would allow no lead by day,
 * as that look reaches past a right angle from the velocity, so the circle drops disc ground at the far screen edge.
 * @internal Exported for tests.
 */
export const lookAheadLead = (speed: number, bounds: LookAheadBounds): number => {
  const room = bounds.radiusChunks - COLUMN_SPREAD - OFFSET_STEP - NEAR_CHUNKS;
  return Math.max(0, Math.min((speed * LEAD_SECONDS) / bounds.chunkMetres, room));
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

  /** How far the circle's centre is from the view's, in metres. */
  get leadMetres(): number {
    return Math.hypot(...this.snapped) * this.bounds.chunkMetres;
  }

  /**
   * The circle for the car's `motion`, after `seconds` of easing toward its lead; undefined when its centre is the
   * view's own, so the view meshes its own disc.
   */
  at(motion: LookAheadMotion, seconds: number): ViewShape | undefined {
    const lead = lookAheadLead(motion.speed, this.bounds);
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
