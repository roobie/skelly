import { actionText } from '../core/actionText.ts';
import type { Registry } from '../core/content.ts';

/** Why a body cannot pass through the opening by a seat, in the order the route is checked. */
export type RouteRefusal = 'noDoor' | 'doorMoving' | 'doorShut' | 'blocked';

/** Why a body outside is not let through the opening by a seat: the way is shut, or it is on the wrong side of it. */
export type EntryRefusal = RouteRefusal | 'wrongSide';

/** Why a body was not let into a seat, or out of it. */
export type SeatRefusal = EntryRefusal | 'noSeat' | 'alreadySeated' | 'tooFar' | 'noRoom';

/**
 * Whether a player may get into a seat from where they stand: it is not a driver's seat at all, it is one and is
 * admitted, or it is one and refused for `cause`, which `reason` says in words.
 */
export type SeatAdmission =
  | { readonly kind: 'notDriverSeat' }
  | { readonly kind: 'admitted' }
  | { readonly kind: 'refused'; readonly cause: SeatRefusal; readonly reason: string };

/** The line that says why a seat refused its occupant or its entrant. */
export const seatRefusalText = (registry: Registry, cause: SeatRefusal): string => {
  const { common, vehicleParts } = actionText(registry);
  const lines: Record<SeatRefusal, string> = {
    noSeat: common.gone,
    alreadySeated: vehicleParts.seated,
    tooFar: common.tooFar,
    noDoor: vehicleParts.noDoor,
    doorMoving: vehicleParts.doorMoving,
    doorShut: vehicleParts.doorShut,
    blocked: vehicleParts.inTheWay.other,
    wrongSide: vehicleParts.wrongSide,
    noRoom: vehicleParts.noRoom,
  };
  return lines[cause];
};
