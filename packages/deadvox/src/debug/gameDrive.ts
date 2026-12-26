/** A drive on a page whose hash asks for one: seats the player at a wheel. */

import { driverSeatOf } from '@skelly/engine/vehicles';
import type { DebugHooks } from '@skelly/presentation/debug';
import type { DriveDebugView } from './driveView/driveView.ts';

/** Seats the player at the wheel of the nearest parked build. */
const takeNearestSeat = (hooks: DebugHooks): void => {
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

/**
 * What a `drive:` link asks for: a new game starts at a wheel, in the view the link names. A restored game is left as
 * it was saved, so its player is not put back in a car they got out of.
 */
export const openDriveLink = (hooks: DebugHooks, view: string, driveView: Pick<DriveDebugView, 'show'>): void => {
  if (!hooks.newGame) {
    return;
  }
  if (!hooks.seat.occupied) {
    takeNearestSeat(hooks);
  }
  driveView.show(view);
};
