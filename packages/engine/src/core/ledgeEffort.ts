// How long a climb takes and what it costs; the hint and the movement read the one quote.

import type { LedgeDef } from './schema/ledge.ts';

export interface LedgeEffortActor {
  readonly carriedKg: number;
  readonly bodyMassKg: number;
  /** The load-only walking pace factor. */
  readonly loadPace: number;
  /** The body's movement consequence from injury; 1 when unimpaired. */
  readonly injuryPace: number;
  /** This climber's factors on the tuned speed and price; 1 leaves them as content has them. */
  readonly speedFactor?: number;
  readonly effortFactor?: number;
}

export interface LedgeQuote {
  readonly simSeconds: number;
  readonly stamina: number;
}

/**
 * A rise is the difference of two resting heights, which rounding can leave a hair past the free one at some
 * elevations.
 */
const RISE_SLACK_METRES = 0.001;

export const ledgeQuote = (
  { riseMetres, down }: { readonly riseMetres: number; readonly down: boolean },
  { carriedKg, bodyMassKg, loadPace, injuryPace, speedFactor = 1, effortFactor = 1 }: LedgeEffortActor,
  { movement: time, effort }: LedgeDef,
): LedgeQuote => {
  const up = (time.baseSimSeconds + time.perMetreSimSeconds * riseMetres) / (loadPace * injuryPace * speedFactor);
  if (down) {
    return { simSeconds: up * time.descentFactor, stamina: 0 };
  }
  const paidRise = riseMetres - effort.freeRise;
  const high = paidRise > RISE_SLACK_METRES ? paidRise * effort.staminaPerMetre : 0;
  const load = 1 + (carriedKg / effort.loadKg) ** 2;
  return { simSeconds: up, stamina: high * (bodyMassKg / effort.bodyMassKg) * load * effortFactor };
};
