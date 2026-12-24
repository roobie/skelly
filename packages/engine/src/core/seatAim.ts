import type { ModelBox } from '@skelly/thing-core/schema';
import type { Vec3 } from './coords.ts';
import { rayBoxDistance } from './rayBox.ts';
import type { PartBoxes } from './vehicleProjection.ts';
import type { SeatOpening } from './vehicleRoute.ts';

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
 * How far along a look a box is, within reach; undefined for a box that holds the eye, which the coarse box of a part
 * round the sitter's head would otherwise answer every look with.
 */
const distanceTo = (box: ModelBox, { eye, direction }: SeatAim, reachMetres: number): number | undefined =>
  holds(box, eye)
    ? undefined
    : rayBoxDistance({ origin: eye, direction, low: box.min, high: box.max, maxDistance: reachMetres });

/** The seat a look from another seat meets first, within reach. A seat must be seen: any part in front of it hides it. */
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
      const distanceMetres = distanceTo(box, { eye, direction }, reachMetres);
      if (distanceMetres !== undefined && !(nearest && nearest.distanceMetres <= distanceMetres)) {
        nearest = { seat, distanceMetres };
      }
    }
  }
  return nearest?.seat === undefined ? undefined : { fittingId: nearest.seat, distanceMetres: nearest.distanceMetres };
};

/** What a look from a seat is on: another seat, or an opening of the occupied seat's ways in. */
export type SeatedPick =
  | { readonly kind: 'seat'; readonly fittingId: string; readonly distanceMetres: number }
  | { readonly kind: 'doorway'; readonly owner: string; readonly opening: string; readonly distanceMetres: number };

interface FromSeatPick extends SeatPick {
  /** The openings of the occupied seat's ways in. */
  readonly doorways: readonly Pick<SeatOpening, 'owner' | 'opening' | 'volume' | 'closures'>[];
}

/** How far along a look an opening's clear volume is, which stands along its own axes, within reach. */
const distanceToVolume = (
  { origin, axes, box }: SeatOpening['volume'],
  { eye, direction }: SeatAim,
  reachMetres: number,
): number | undefined => {
  const along = (vector: Readonly<Vec3>): Vec3 =>
    axes.map((axis) => axis[0] * vector[0] + axis[1] * vector[1] + axis[2] * vector[2]) as Vec3;
  const from = along([eye[0] - origin[0], eye[1] - origin[1], eye[2] - origin[2]]);
  return distanceTo(box, { eye: from, direction: along(direction) }, reachMetres);
};

/** The nearest of the occupied seat's doorways, each its opening and the parts that shut it, however they stand. */
const pickDoorway = ({ doorways, parts, eye, direction, reachMetres }: FromSeatPick) => {
  const look = { eye, direction };
  let nearest: Extract<SeatedPick, { kind: 'doorway' }> | undefined;
  for (const { owner, opening, volume, closures } of doorways) {
    const boxes = closures.flatMap((closure) => {
      const part = parts.get(closure);
      return part ? [...part.boxes, ...part.kit] : [];
    });
    const hits = [
      distanceToVolume(volume, look, reachMetres),
      ...boxes.map((box) => distanceTo(box, look, reachMetres)),
    ];
    for (const distanceMetres of hits) {
      if (distanceMetres !== undefined && !(nearest && nearest.distanceMetres <= distanceMetres)) {
        nearest = { kind: 'doorway', owner, opening, distanceMetres };
      }
    }
  }
  return nearest;
};

/**
 * The nearest thing within reach that a seated look acts on: an opening of the occupied seat's ways in, or another seat
 * that is seen. Only another seat hides the player's own doorway: part boxes are coarse, so a hatch over a whole bay
 * would otherwise hide a door from every seat in it.
 */
export const pickFromSeat = (query: FromSeatPick): SeatedPick | undefined => {
  const doorway = pickDoorway(query);
  if (doorway) {
    const seatParts = new Map([...query.parts].filter(([id]) => query.seats.has(id)));
    const hiding = pickSeat({ ...query, parts: seatParts });
    if (!(hiding && hiding.distanceMetres <= doorway.distanceMetres)) {
      return doorway;
    }
  }
  const seat = pickSeat(query);
  return seat && { kind: 'seat', ...seat };
};
