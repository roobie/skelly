import type { SeatDoorway } from '@skelly/engine/internal/game/playerSeat.ts';
import type { createSession } from '@skelly/engine/session';

/**
 * Opening `at` of way `way`, counted from the outside, of the seat the session's player occupies, as a press on it from
 * that seat names it.
 */
export const ownDoorway = (session: ReturnType<typeof createSession>, way = 0, at = 0): SeatDoorway => {
  const { vehicleId, fittingId } = session.seat.occupied!;
  const { fittings } = session.inventory.vehicles.get(vehicleId)!;
  const { owner, opening } = fittings.find(({ id }) => id === fittingId)!.wayIn![way]![at]!;
  return { vehicleId, seat: fittingId, owner, opening };
};
