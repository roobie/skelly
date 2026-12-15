/** What input needs to know of a tool that drives the avatar's car. */
export interface DriverConsumer {
  /**
   * Whether the tool drives the car the avatar sits in, right now. It is the single answer for routing driver commands
   * and for the driving input context, so a key never shows without something to act on it, and a seat still being
   * taken up is not driven.
   */
  readonly drivesAvatar: boolean;
}

/** The action ids of the player's driving keys share this prefix. */
const DRIVER_COMMAND_PREFIX = 'drive.';

/** A driver's command goes to the tool that drives the avatar's car, and only while one does. */
export const isDriverCommandFor = (consumer: DriverConsumer | undefined, action: string): boolean =>
  action.startsWith(DRIVER_COMMAND_PREFIX) && consumer?.drivesAvatar === true;

/** The input context the driving keys belong to: on only together with the consumer that acts on them. */
export const drivingContextFor = (consumer: DriverConsumer | undefined): 'driving' | undefined =>
  consumer?.drivesAvatar ? 'driving' : undefined;
