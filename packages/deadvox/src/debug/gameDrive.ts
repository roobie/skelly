/**
 * A drive of the game's own, on a page whose hash asks for it, from a start that does not open driving itself: opens it
 * and seats the player at a wheel.
 */

import { driverSeatOf } from '@skelly/engine/vehicles';
import type { DebugHooks } from '@skelly/presentation/debug';

/** The hash's `drive` value that asks for this drive. */
export const GAME_DRIVE = 'game';

/** Seats the player at the wheel of the nearest parked build. */
export const takeNearestSeat = (hooks: DebugHooks): void => {
  const { registry } = hooks.engine;
  const [px, , pz] = hooks.body.pos;
  const away = (origin: readonly number[]) => (origin[0]! - px) ** 2 + (origin[2]! - pz) ** 2;
  const [nearest] = [...hooks.inventory.vehicles.records]
    .filter(([, vehicle]) => driverSeatOf(registry, vehicle))
    .sort(([, a], [, b]) => away(a.origin) - away(b.origin));
  if (!nearest || hooks.seat.sit(nearest[0]) !== 'seated') {
    hooks.showNotice('No build to drive here');
  }
};
