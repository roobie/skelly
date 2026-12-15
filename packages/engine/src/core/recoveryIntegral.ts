interface IntervalSample {
  a: number;
  b: number;
  values: readonly [number, number, number];
}

const simpson = ({ a, b, values: [left, middle, right] }: IntervalSample): number =>
  ((b - a) * (left + 4 * middle + right)) / 6;

/** Adaptive integration avoids introducing a second clock or a saved substep remainder for condition curves. */
export const recoveryIntegral = (value: (at: number) => number, from: number, to: number): number => {
  const split = (interval: IntervalSample, tolerance: number, depth: number): number => {
    const {
      a,
      b,
      values: [left, middle, right],
    } = interval;
    const center = (a + b) / 2;
    const lower: IntervalSample = { a, b: center, values: [left, value((a + center) / 2), middle] };
    const upper: IntervalSample = { a: center, b, values: [middle, value((center + b) / 2), right] };
    const total = simpson(lower) + simpson(upper);
    const error = total - simpson(interval);
    if (depth === 0 || Math.abs(error) <= 15 * tolerance) {
      return total + error / 15;
    }
    return split(lower, tolerance / 2, depth - 1) + split(upper, tolerance / 2, depth - 1);
  };
  if (to <= from) {
    return 0;
  }
  // Endpoint values are the interior limit: step curves may jump exactly at a knot.
  const epsilon = (to - from) * 1e-10;
  return split(
    { a: from, b: to, values: [value(from + epsilon), value((from + to) / 2), value(to - epsilon)] },
    1e-11 * (to - from),
    18,
  );
};
