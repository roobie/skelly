import type { InputContext } from '@skelly/engine/input';
import type { SeatAim } from '@skelly/engine/session';

/** The input context of a player in a car: `driving` at the wheel, `seated` in any other seat of it. */
export type CarContext = Extract<InputContext, 'driving' | 'seated'>;

/** What input needs to know of the avatar's seat in a car. */
export interface DriverConsumer {
  /**
   * How the avatar sits in a car right now; undefined on foot. It is the single answer for routing driver commands and
   * for the input context, so a key never shows without something to act on it.
   */
  readonly carContext: CarContext | undefined;
  /**
   * What the seated player aims along from their own eye; undefined while the view is not from there, as from a camera
   * outside the car, when nothing is aimed at and the use key does nothing.
   */
  readonly seatAim: SeatAim | undefined;
}

/** The action ids of the player's driving keys share this prefix. */
const DRIVER_COMMAND_PREFIX = 'drive.';

/** A driver's command goes to the seat, and only while the avatar is in one. */
export const isDriverCommandFor = (consumer: DriverConsumer | undefined, action: string): boolean =>
  action.startsWith(DRIVER_COMMAND_PREFIX) && consumer?.carContext !== undefined;
