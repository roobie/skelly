import type { SmokeTuning } from './smoke.ts';

/** A unit donor can face six empty neighbours at maximum face weight, plus upward drift. */
export const smokeOutflowBound = (
  tuning: Pick<SmokeTuning, 'riseFraction' | 'diffusionFraction' | 'verticalDiffusionFraction' | 'spreadNoise'>,
): number =>
  tuning.riseFraction +
  (4 * tuning.diffusionFraction + 2 * (tuning.verticalDiffusionFraction ?? tuning.diffusionFraction)) *
    (1 + tuning.spreadNoise);
