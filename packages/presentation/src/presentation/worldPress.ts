import type { SeatAim } from '@skelly/engine/session';
import type { InteractionTarget } from '@skelly/engine/sim';

/** Where the use key was pressed: on foot, in a seat seen from its own eyes, or in a seat watched from outside. */
export type PressPlace = 'foot' | 'outside' | `seat:${number}:${string}`;

/** What a tap of the use key does from a seat, besides what it does to its target. */
export type SeatTap =
  | { readonly kind: 'door' }
  | { readonly kind: 'leanBack' }
  | { readonly kind: 'lookThrough'; readonly aim: SeatAim; readonly fittingId: string };

/**
 * The one answer the hint and the press take for a seated tap. A door looked straight at comes before an instrument,
 * which is chosen by a wide cone that would otherwise swallow it; while looking through one, a tap always leans back.
 */
export const seatTap = ({
  observing,
  worksDoor,
  toward,
}: {
  readonly observing: boolean;
  /** The target is a doorway of the player's own with a door or hatch to work. */
  readonly worksDoor: boolean;
  /** The instrument the look would take up, and that look. */
  readonly toward: { readonly aim: SeatAim; readonly fittingId: string } | undefined;
}): SeatTap | undefined => {
  if (observing) {
    return { kind: 'leanBack' };
  }
  if (worksDoor) {
    return { kind: 'door' };
  }
  return toward && { kind: 'lookThrough', ...toward };
};

/** What a press of the use key was made on. */
export interface WorldPress {
  readonly target: InteractionTarget | undefined;
  readonly place: PressPlace;
  /** Settled with the target, so moving the look while the key is down changes nothing. */
  readonly tap: SeatTap | undefined;
}

export const pressPlace = (
  occupied: Readonly<{ vehicleId: number; fittingId: string }> | undefined,
  seesFromIt: boolean,
): PressPlace => {
  if (!occupied) {
    return 'foot';
  }
  return seesFromIt ? `seat:${occupied.vehicleId}:${occupied.fittingId}` : 'outside';
};

/**
 * A press acts only where it was made: its target means nothing elsewhere, and a press made watching a seat from
 * outside was aimed at nothing, which would otherwise read as getting out.
 */
export const pressStands = (made: PressPlace, now: PressPlace): boolean => made !== 'outside' && made === now;
