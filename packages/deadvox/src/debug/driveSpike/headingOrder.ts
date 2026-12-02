import type { ViewOrder } from '@skelly/engine/world';

/**
 * The full circle around the view, in chunk columns, that comes first whatever the heading.
 * @internal Exported for tests.
 */
export const NEAR_CHUNKS = 2;
/** The share of a column's distance along the velocity that is discounted at full bias; below 1, so none starves. */
const MAX_BIAS = 0.5;
/** The speed in m/s from which the bias is whole. */
const FULL_BIAS_SPEED = 28;
/**
 * The order turns with the velocity in steps of a whole turn over this many, so driving straight keeps one order.
 * @internal Exported for tests.
 */
export const HEADING_STEPS = 32;
/** The bias grows with speed in this many steps, so a speed change hands over a new order only now and then. */
const BIAS_STEPS = 8;

const TURN = 2 * Math.PI;

/**
 * The rank of the column `dx, dz` columns from the view's column for a view moving along the bearing `heading`, as
 * `Math.atan2(dx, dz)` of an offset, with `bias` the share of its distance along the heading that is discounted. The
 * near circle ranks first by distance; past it, ground ahead ranks as nearer and ground behind as farther, so columns
 * of equal rank lie on an ellipse with the view at one focus.
 */
const headingRank = (dx: number, dz: number, heading: number, bias: number): number => {
  // A square root of the exact squared distance, so with no bias equal distances tie exactly, as in the disc's order.
  const distance = Math.sqrt(dx * dx + dz * dz);
  if (distance <= NEAR_CHUNKS) {
    return distance;
  }
  return NEAR_CHUNKS + distance - bias * (dx * Math.sin(heading) + dz * Math.cos(heading));
};

/**
 * The view's heading-first orders: the columns ahead along the car's velocity before those beside and behind, more so
 * the faster it goes. Each order is built once and handed out again, as the streamer keeps its progress through an
 * order it is handed again.
 */
export class HeadingOrders {
  private readonly orders = new Map<string, ViewOrder>();

  /** The order for a view moving at `speed` m/s along the bearing `heading`. */
  at(heading: number, speed: number): ViewOrder {
    const biasStep = Math.round(Math.min(1, speed / FULL_BIAS_SPEED) * BIAS_STEPS);
    // With no bias the heading does not matter, so a car at rest keeps one order however its velocity wavers.
    const step = Math.round(heading / (TURN / HEADING_STEPS));
    const headingStep = biasStep === 0 ? 0 : ((step % HEADING_STEPS) + HEADING_STEPS) % HEADING_STEPS;
    const key = `${headingStep},${biasStep}`;
    let order = this.orders.get(key);
    if (!order) {
      const axis = (headingStep * TURN) / HEADING_STEPS;
      const bias = (MAX_BIAS * biasStep) / BIAS_STEPS;
      order = { rank: (dx, dz) => headingRank(dx, dz, axis, bias) };
      this.orders.set(key, order);
    }
    return order;
  }
}
