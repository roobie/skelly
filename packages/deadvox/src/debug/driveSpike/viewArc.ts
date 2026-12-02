import type { ViewShape } from '@skelly/engine/world';
import { FREE_LOOK_SPEED, yawRangeAt } from './driveLook.ts';

/**
 * Every point of a column lies within half a diagonal of its centre, and the eye anywhere in the view's column lies
 * within half a diagonal of that column's centre, so a column can show ground in a region only if its centre lies
 * within a whole diagonal of it.
 */
export const COLUMN_SPREAD = Math.SQRT2;
/** The full circle kept around the view, in chunk columns, so a mirror or a shadow from behind never meets void. */
export const NEAR_CHUNKS = 2;
/**
 * Ground past the near circle is seen within this angle above or below level from the eye: the chase camera's
 * height and the relief of the ground ahead, over the near circle's radius, stay inside it.
 * @internal Exported for tests.
 */
export const FAR_GROUND_ELEVATION = (15 * Math.PI) / 180;
/** The arc turns with the car's heading in steps of a whole turn over this many, so driving straight never re-meshes. */
const HEADING_STEPS = 32;
/** The look the arc covers is rounded up to a multiple of this, so a speed change re-meshes in steps. */
const COVER_STEP = Math.PI / 32;

const TURN = 2 * Math.PI;

/** `angle` in (−π, π]. */
const wrapped = (angle: number): number => angle - TURN * Math.ceil((angle - Math.PI) / TURN);

/**
 * How far either side of the camera's axis, in azimuth, the camera can show ground that lies within
 * `FAR_GROUND_ELEVATION` of level, for a camera whose rays lie within `halfDiagonalFov` of its axis. It holds at any
 * pitch and roll: tilting the axis up or down only narrows the band of level ground the cone meets.
 * @internal Exported for tests.
 */
export const groundHalfAzimuth = (halfDiagonalFov: number): number => {
  const cosine = Math.cos(halfDiagonalFov);
  const sine = Math.sin(FAR_GROUND_ELEVATION);
  if (cosine <= sine) {
    return Math.PI;
  }
  return Math.acos(Math.min(1, Math.sqrt(cosine * cosine - sine * sine) / Math.cos(FAR_GROUND_ELEVATION)));
};

/** The angle either side of a camera's axis that bounds every ray it draws, from its vertical field and aspect. */
export const halfDiagonalFovOf = (verticalFovDegrees: number, aspect: number): number =>
  Math.atan(Math.tan((verticalFovDegrees * Math.PI) / 360) * Math.hypot(1, aspect));

/** A full circle of `near` columns around the view and a sector of `reach` about `heading`, in chunk columns. */
export interface ViewArc extends ViewShape {
  /** Bearing of the sector's axis, as `Math.atan2(dx, dz)` of a column offset. */
  readonly heading: number;
  /** Half the sector's angle; π makes the whole arc a disc of `reach`. */
  readonly halfAngle: number;
  readonly near: number;
  readonly reach: number;
}

type ArcBounds = Pick<ViewArc, 'heading' | 'halfAngle' | 'near' | 'reach'>;

/** Distance from the offset `dx, dz` to the arc's sector, whose apex is at 0. */
const sectorDistance = (dx: number, dz: number, { heading, halfAngle, reach }: ArcBounds): number => {
  const length = Math.hypot(dx, dz);
  const off = Math.abs(wrapped(Math.atan2(dx, dz) - heading)) - halfAngle;
  if (off <= 0 || length === 0) {
    return Math.max(0, length - reach);
  }
  if (off >= Math.PI / 2) {
    return length;
  }
  // Nearest the edge ray: across to it where its foot lies on the edge, else to the edge's far end.
  const along = length * Math.cos(off);
  return along <= reach ? length * Math.sin(off) : Math.hypot(along - reach, length * Math.sin(off));
};

const viewArc = (bounds: ArcBounds): ViewArc => ({
  ...bounds,
  extent: Math.max(bounds.near, bounds.reach) + COLUMN_SPREAD,
  includes: (dx, dz, slack) =>
    Math.min(Math.max(0, Math.hypot(dx, dz) - bounds.near), sectorDistance(dx, dz, bounds)) <= COLUMN_SPREAD + slack,
});

const columnsOf = (shape: ViewShape): number => {
  let count = 0;
  const r = Math.floor(shape.extent);
  for (let dz = -r; dz <= r; dz++) {
    for (let dx = -r; dx <= r; dx++) {
      count += Number(shape.includes(dx, dz, 0));
    }
  }
  return count;
};

/** The longest reach, to a hundredth of a column, whose arc meshes no more than `budget` columns. */
const budgetReach = (heading: number, halfAngle: number, budget: number): number => {
  const fits = (reach: number): boolean =>
    columnsOf(viewArc({ heading, halfAngle, near: NEAR_CHUNKS, reach })) <= budget;
  let [low, high] = [0, NEAR_CHUNKS + 1];
  while (fits(high)) {
    [low, high] = [high, 2 * high];
  }
  while (high - low > 0.01) {
    const middle = (low + high) / 2;
    if (fits(middle)) {
      low = middle;
    } else {
      high = middle;
    }
  }
  return low;
};

/**
 * The view arcs of one mesh budget: the arc for a heading and the look it must cover, holding as many columns as the
 * disc of `radiusChunks`, so an arc trades sideways and rearward ground for reach ahead and never meshes more. Each
 * arc is built once and handed out again, as the streamer keeps a shape it is handed again.
 */
export class ViewArcs {
  private readonly budget: number;
  private readonly groundAzimuth: number;
  private readonly arcs = new Map<string, ViewArc>();

  constructor(radiusChunks: number, halfDiagonalFov: number) {
    this.budget = columnsOf({
      includes: (dx, dz) => dx * dx + dz * dz <= radiusChunks * radiusChunks,
      extent: radiusChunks,
    });
    this.groundAzimuth = groundHalfAzimuth(halfDiagonalFov);
  }

  /**
   * The arc for a car heading `heading` at `speed` m/s whose look is turned `lookYaw` from it. The arc covers the
   * free look's whole range at that speed, and a look still outside it while the bound eases it back, so turning the
   * head within the range never re-meshes and never shows ground past the arc.
   */
  at(heading: number, speed: number, lookYaw: number): ViewArc {
    const step = TURN / HEADING_STEPS;
    const headingStep = Math.round(wrapped(heading) / step);
    const look = speed <= FREE_LOOK_SPEED ? Math.PI : Math.max(yawRangeAt(speed), Math.abs(wrapped(lookYaw)));
    // Half a heading step covers the rounding of the heading.
    const cover = Math.min(Math.PI, Math.ceil((look + this.groundAzimuth + step / 2) / COVER_STEP) * COVER_STEP);
    const key = `${headingStep},${cover}`;
    let arc = this.arcs.get(key);
    if (!arc) {
      const axis = headingStep * step;
      arc = viewArc({
        heading: axis,
        halfAngle: cover,
        near: NEAR_CHUNKS,
        reach: budgetReach(axis, cover, this.budget),
      });
      this.arcs.set(key, arc);
    }
    return arc;
  }
}
