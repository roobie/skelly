/**
 * Angles for a vehicle's simulated state, built only from `+ - * /`, `Math.sqrt` and exact operations (`abs`,
 * `min`, `max`, `round`), which every engine rounds the same way, so a replay agrees across engines; see
 * `packages/deadvox/docs/decisions/0008-deterministic-world.md`, "Decision".
 * Series are summed to a fixed term count, so no result depends on a data-driven loop exit.
 */

const TWO_PI = 2 * Math.PI;
const SERIES_TERMS = 15;

/** `angle` turned into [-pi, pi] by whole turns. */
const wrapped = (angle: number): number => angle - TWO_PI * Math.round(angle / TWO_PI);

/** The sine and cosine of `angle` by their Maclaurin series on the wrapped angle, accurate to the last bits. */
export const sinCosOf = (angle: number): { readonly sin: number; readonly cos: number } => {
  const x = wrapped(angle);
  const square = x * x;
  let sin = 0;
  let cos = 0;
  let sinTerm = x;
  let cosTerm = 1;
  for (let n = 0; n < SERIES_TERMS; n++) {
    sin += sinTerm;
    cos += cosTerm;
    sinTerm = (-sinTerm * square) / ((2 * n + 2) * (2 * n + 3));
    cosTerm = (-cosTerm * square) / ((2 * n + 1) * (2 * n + 2));
  }
  return { sin, cos };
};

/** The arctangent of `ratio` in [-1, 1]: two half-angle reductions bring it small enough for the series. */
const arctanWithinUnit = (ratio: number): number => {
  const halved = (tangent: number): number => tangent / (1 + Math.sqrt(1 + tangent * tangent));
  const t = halved(halved(ratio));
  const square = t * t;
  let sum = 0;
  let power = t;
  for (let n = 0; n < SERIES_TERMS; n++) {
    sum += power / (2 * n + 1);
    power = -power * square;
  }
  return 4 * sum;
};

/** The angle of the point (`x`, `y`) from the +x axis, in (-pi, pi]; zero at the origin. */
export const atan2Of = (y: number, x: number): number => {
  const [across, along] = [Math.abs(y), Math.abs(x)];
  const larger = Math.max(across, along);
  if (larger === 0) {
    return 0;
  }
  const steep = across > along;
  const small = arctanWithinUnit(Math.min(across, along) / larger);
  const fromX = steep ? Math.PI / 2 - small : small;
  const angle = x < 0 ? Math.PI - fromX : fromX;
  return y < 0 ? -angle : angle;
};
