import type { CarContext } from '@skelly/presentation/debug';

/**
 * How the session seats the player in the taken build: `driving` in its driver's seat, `seated` in another of its
 * seats. A restored seat the spike has not yet rebuilt a car for, or a seat in another vehicle, gives neither.
 */
export const carContextOf = (
  sim: { readonly dead: object | undefined },
  occupied: { readonly vehicleId: number; readonly fittingId: string } | undefined,
  taken: { readonly id: number; readonly driverSeatId: string } | undefined,
): CarContext | undefined => {
  if (sim.dead || !taken || occupied?.vehicleId !== taken.id) {
    return undefined;
  }
  return occupied.fittingId === taken.driverSeatId ? 'driving' : 'seated';
};
