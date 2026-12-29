import { actionText } from '../core/actionText.ts';
import type { Registry } from '../core/content.ts';
import { coreMessage } from '../core/coreText.ts';

/** Why a body cannot pass through the opening by a seat, in the order the route is checked. */
export type RouteRefusal = 'noDoor' | 'doorMoving' | 'doorShut' | 'blocked';

/**
 * Why a body outside is not let into a seat: the seat is being taken out, the build is under way, the way is shut, or
 * the body is on the wrong side of it.
 */
export type EntryRefusal = RouteRefusal | 'wrongSide' | 'inWork' | 'stillMoving';

/** Why a body was not let into a seat, out of it, or from it to another. */
export type SeatRefusal = EntryRefusal | 'noSeat' | 'alreadySeated' | 'trapped' | 'climbing' | 'tooFar' | 'noRoom';

/**
 * Whether a player may get into a seat from where they stand: it is neither the driver's seat nor one with a way in, it
 * is admitted, or it is refused for `cause`, which `reason` says in words.
 */
export type SeatAdmission =
  | { readonly kind: 'noWayIn' }
  | { readonly kind: 'admitted' }
  | { readonly kind: 'refused'; readonly cause: SeatRefusal; readonly reason: string };

/** The line that says why a seat refused its occupant or its entrant. */
export const seatRefusalText = (registry: Registry, cause: SeatRefusal): string => {
  const { common, vehicleParts } = actionText(registry);
  const lines: Record<SeatRefusal, string> = {
    noSeat: common.gone,
    alreadySeated: vehicleParts.seated,
    trapped: vehicleParts.trapped,
    climbing: vehicleParts.climbing,
    tooFar: common.tooFar,
    noDoor: vehicleParts.noDoor,
    doorMoving: vehicleParts.doorMoving,
    doorShut: vehicleParts.doorShut,
    blocked: vehicleParts.inTheWay.other,
    wrongSide: vehicleParts.wrongSide,
    inWork: coreMessage(registry, 'inWork'),
    noRoom: vehicleParts.noRoom,
    stillMoving: vehicleParts.stillMoving,
  };
  return lines[cause];
};
