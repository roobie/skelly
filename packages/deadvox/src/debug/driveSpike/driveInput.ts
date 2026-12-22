import { type DriveInput, IDLE_INPUT } from '@skelly/engine/vehicles';

/** A car nobody drives holds itself with the handbrake, so one left on a slope stays where it was left. */
export const PARKED_INPUT: DriveInput = { ...IDLE_INPUT, handbrake: true };
