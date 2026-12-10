/**
 * Where each steered wheel points for what the driver asks: Ackermann geometry from where the build's wheels stand, so
 * every steered wheel rolls round one turn centre and none is dragged sideways by its partner. It is free of Rapier and
 * uses only exactly rounded arithmetic (`packages/deadvox/docs/decisions/0008-deterministic-world.md`, "Decision"), so
 * it works in tangents, sines and cosines and leaves angles to whoever draws the wheel.
 */

type Vec3 = readonly [number, number, number];

/** A wheel as the steering reads it: its axle in the vehicle frame (z forward, y up, x to the left), and its role. */
export interface SteeredWheel {
  readonly axle: Vec3;
  readonly steered: boolean;
}

/** The way a wheel points, as the sine and cosine of its turn about the vehicle's up axis, positive to the left. */
export interface WheelHeading {
  readonly sin: number;
  readonly cos: number;
}

const STRAIGHT: WheelHeading = { sin: 0, cos: 1 };

const meanStation = (wheels: readonly SteeredWheel[]): number =>
  wheels.reduce((sum, { axle }) => sum + axle[2], 0) / wheels.length;

/** A heading along (`sin`, `cos`) scaled by any length. */
const headingAlong = (sin: number, cos: number): WheelHeading => {
  // Not `Math.hypot`, which engines round differently; a square root of a sum is exact arithmetic in every engine.
  const length = Math.sqrt(sin * sin + cos * cos);
  return length > 0 ? { sin: sin / length, cos: cos / length } : STRAIGHT;
};

/**
 * The build's steering, as each wheel's heading for the tangent of the angle the driver asks of a wheel on the
 * centreline at the steered wheels' mean station, positive to the left. The turn centre lies abreast of the unsteered
 * wheels' mean station, since each of those tyres resists being dragged sideways alike: every steered wheel points
 * square to its own line to that centre, so the inner one turns further than the outer, and the axles of a tandem,
 * which straddle the line, scrub against each other. A build with no unsteered wheel, or with its steered and
 * unsteered wheels at one station, has no such line, so its steered wheels turn alike.
 */
export const steeringOf = (wheels: readonly SteeredWheel[]): ((tangent: number) => WheelHeading[]) => {
  const steered = wheels.filter((wheel) => wheel.steered);
  const fixed = wheels.filter((wheel) => !wheel.steered);
  const centreStation = fixed.length > 0 ? meanStation(fixed) : 0;
  const wheelbase = steered.length > 0 && fixed.length > 0 ? meanStation(steered) - centreStation : 0;
  return (tangent) => {
    const alike = headingAlong(tangent, 1);
    // The turn centre stands `wheelbase / tangent` to the left; dividing through by that keeps a straight wheel finite.
    const curvature = wheelbase === 0 ? 0 : tangent / wheelbase;
    return wheels.map(({ axle, steered: turns }) => {
      if (!turns) {
        return STRAIGHT;
      }
      return wheelbase === 0 ? alike : headingAlong((axle[2] - centreStation) * curvature, 1 - axle[0] * curvature);
    });
  };
};
