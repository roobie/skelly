import type { ModelBox } from '@skelly/thing-core/schema';
import type { Vec3 } from './coords.ts';
import { rayBoxDistance } from './rayBox.ts';
import type { PartBoxes } from './vehicleProjection.ts';

/** A look from a seated player's eye, in the vehicle frame; `direction` is a unit vector. */
export interface SeatAim {
  readonly eye: Readonly<Vec3>;
  readonly direction: Readonly<Vec3>;
}

interface SeatPick extends SeatAim {
  /** Each fitting's collision and its kit's in the vehicle frame, by id (`vehicleProjection.ts`, `livePartBoxes`). */
  readonly parts: ReadonlyMap<string, Pick<PartBoxes, 'boxes' | 'kit'>>;
  /** The seat each seat fitting and each backrest stands for (`vehicleSeat.ts`, `seatsByFitting`). */
  readonly seats: ReadonlyMap<string, string>;
  /** The seat the eye looks from, which with its backrest is never in the way. */
  readonly occupied: string;
  readonly reachMetres: number;
}

const holds = ({ min, max }: ModelBox, point: Readonly<Vec3>): boolean =>
  point.every((value, axis) => value >= min[axis]! && value <= max[axis]!);

/**
 * The seat a look from another seat meets first, within reach. A seat must be seen: any part in front of it hides it,
 * except one whose box holds the eye, which the coarse box of a part round the sitter's head would otherwise do for
 * every look.
 */
export const pickSeat = ({
  parts,
  seats,
  occupied,
  eye,
  direction,
  reachMetres,
}: SeatPick): { readonly fittingId: string; readonly distanceMetres: number } | undefined => {
  let nearest: { readonly seat: string | undefined; readonly distanceMetres: number } | undefined;
  for (const [fittingId, { boxes, kit }] of parts) {
    const seat = seats.get(fittingId);
    if (seat === occupied) {
      continue;
    }
    for (const box of [...boxes, ...kit]) {
      const distanceMetres = holds(box, eye)
        ? undefined
        : rayBoxDistance({ origin: eye, direction, low: box.min, high: box.max, maxDistance: reachMetres });
      if (distanceMetres !== undefined && !(nearest && nearest.distanceMetres <= distanceMetres)) {
        nearest = { seat, distanceMetres };
      }
    }
  }
  return nearest?.seat === undefined ? undefined : { fittingId: nearest.seat, distanceMetres: nearest.distanceMetres };
};
