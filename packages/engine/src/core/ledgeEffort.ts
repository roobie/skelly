// How long a climb takes and what it costs; the hint and the movement read the one quote.

import type { LedgeDef } from './schema/ledge.ts';

export interface LedgeEffortActor {
  readonly carriedKg: number;
  readonly bodyMassKg: number;
  /** The load-only walking pace factor. */
  readonly loadPace: number;
  /** The body's movement consequence from injury; 1 when unimpaired. */
  readonly injuryPace: number;
  /** Skill's place: factors of 1 leave the climb as content tunes it. */
  readonly paceFactor?: number;
  readonly effortFactor?: number;
}

export interface LedgeQuote {
  readonly simSeconds: number;
  readonly stamina: number;
}

export const ledgeQuote = (
  { riseMetres, down }: { readonly riseMetres: number; readonly down: boolean },
  { carriedKg, bodyMassKg, loadPace, injuryPace, paceFactor: timeFactor = 1, effortFactor = 1 }: LedgeEffortActor,
  { movement: time, effort }: LedgeDef,
): LedgeQuote => {
  const up = ((time.baseSimSeconds + time.perMetreSimSeconds * riseMetres) * timeFactor) / (loadPace * injuryPace);
  if (down) {
    return { simSeconds: up * time.descentFactor, stamina: 0 };
  }
  const high = Math.max(0, riseMetres - effort.freeRise) * effort.staminaPerMetre;
  const load = 1 + (carriedKg / effort.loadKg) ** 2;
  return { simSeconds: up, stamina: high * (bodyMassKg / effort.bodyMassKg) * load * effortFactor };
};
