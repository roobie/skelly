import type { InteractionTarget } from '@skelly/engine/sim';

/** Where the use key was pressed: on foot, in a seat seen from its own eyes, or in a seat watched from outside. */
export type PressPlace = 'foot' | 'outside' | `seat:${number}:${string}`;

/** What a press of the use key was made on. */
export interface WorldPress {
  readonly target: InteractionTarget | undefined;
  readonly place: PressPlace;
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
