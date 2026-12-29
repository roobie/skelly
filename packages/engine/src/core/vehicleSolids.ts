import type { BlockingBox } from './blockEntities.ts';
import type { ConvexPiece, TurnedBox } from './convexQuery.ts';
import type { Vec3 } from './coords.ts';
import { sinCosOf } from './exactTrig.ts';
import type { RayAt, RayShape } from './raycast.ts';
import type { VehicleOccupancy } from './vehicleOccupancy.ts';

// What a body that walks meets of parked vehicles: their convex pieces, asked in blocks like the rest of body physics.
// The pieces are fixed, so a box's first contact is exact and a body is never stopped by a cell it does not touch.

/** The first piece a moving box meets, as a share of the displacement, with the piece's outward normal at the contact. */
export interface VehicleContact {
  /** The build the piece is a part of. */
  readonly build: number;
  readonly fraction: number;
  readonly normal: Readonly<Vec3>;
  /** The piece's faces are too steep to stand on, whatever their slope reads. */
  readonly steep: boolean;
  /** The level direction from the piece's middle to the box: the way off a piece whose top lies flat. */
  readonly away: Readonly<Vec3>;
}

/** Convex vehicle geometry as a body's box meets it. Boxes are axis-aligned, `min` to `max`, in blocks. */
export interface VehicleSolids {
  /** The least upward component of a surface normal that a body can stand on. */
  readonly walkableNormalY: number;
  /** The steepest grade, rise over run, a body can stand on. */
  readonly maxGrade: number;
  /**
   * The earliest contact of the box moving by `displacement`, but with the build `except` names. A piece the box already
   * strictly overlaps has no first contact, so a body caught inside one is never held by it.
   */
  readonly sweep: (
    min: Readonly<Vec3>,
    max: Readonly<Vec3>,
    displacement: Readonly<Vec3>,
    except?: number,
  ) => VehicleContact | undefined;
  /** Whether the box strictly overlaps a piece, but of the build `except` names; touching does not. */
  readonly overlaps: (min: Readonly<Vec3>, max: Readonly<Vec3>, except?: number) => boolean;
  /** The pieces the box strictly overlaps, themselves, so a caller can tell the ones it started in from the rest. */
  readonly overlapping: (min: Readonly<Vec3>, max: Readonly<Vec3>) => readonly ConvexPiece[];
}

/** Rounding in a normal that sits exactly on the limit, so an inclusive limit holds for a face built to it. */
const LIMIT_SLACK = 1e-9;

/** Whether a contact is a surface to stand on: no steeper than the content's limit, and not a piece marked steep. */
export const supports = ({ walkableNormalY }: VehicleSolids, { normal, steep }: VehicleContact): boolean =>
  !steep && normal[1] >= walkableNormalY - LIMIT_SLACK;

const boxInMetres = (min: Readonly<Vec3>, max: Readonly<Vec3>, blockSize: number): TurnedBox => ({
  centre: min.map((low, axis) => ((low + max[axis]!) / 2) * blockSize) as Vec3,
  half: min.map((low, axis) => ((max[axis]! - low) / 2) * blockSize) as Vec3,
  yaw: 0,
});

/** Whether any build, standing or not, has a piece in a box of cells; touching does not count. */
export const vehicleInCells = (occupancy: VehicleOccupancy, blockSize: number, { pos, size }: BlockingBox): boolean =>
  occupancy.anyBuildOverlaps(boxInMetres(pos, pos.map((low, axis) => low + size[axis]!) as Vec3, blockSize));

/**
 * The standing builds' pieces as a body's solid. `walkableSlopeDegrees` is the steepest face a body can stand on,
 * inclusive, which content owns.
 */
export const vehicleSolids = (
  occupancy: VehicleOccupancy,
  blockSize: number,
  walkableSlopeDegrees: number,
): VehicleSolids => {
  const { sin, cos } = sinCosOf((walkableSlopeDegrees * Math.PI) / 180);
  return {
    walkableNormalY: cos,
    maxGrade: sin / cos,
    sweep: (min, max, displacement, except) => {
      const { hit } = occupancy.sweepHulls(
        boxInMetres(min, max, blockSize),
        displacement.map((value) => value * blockSize) as Vec3,
        except,
      );
      return (
        hit && {
          build: hit.id.vehicleId,
          fraction: hit.fraction,
          normal: hit.normal,
          steep: hit.steep,
          away: hit.away,
        }
      );
    },
    overlaps: (min, max, except) => occupancy.overlappingHulls(boxInMetres(min, max, blockSize), except).length > 0,
    overlapping: (min, max) => occupancy.overlappingPieces(boxInMetres(min, max, blockSize)),
  };
};

/**
 * The standing builds' pieces as what a ray meets, cell by cell: a cell answers with a shape that clips the ray against
 * the pieces whose bounds reach it. Distances stay the ray's own parameter, as `RayShape` asks.
 */
export const vehicleRays =
  (occupancy: VehicleOccupancy, blockSize: number, except?: number): RayAt =>
  (x, y, z) => {
    const low: Vec3 = [x * blockSize, y * blockSize, z * blockSize];
    const high: Vec3 = [low[0] + blockSize, low[1] + blockSize, low[2] + blockSize];
    if (!occupancy.hasHullsNear(low, high, except)) {
      return false;
    }
    const shape: RayShape = (origin, direction, maximum) => {
      const hit = occupancy.castRayAtHulls(
        origin.map((value, axis) => (value + [x, y, z][axis]!) * blockSize) as Vec3,
        direction.map((value) => value * blockSize) as Vec3,
        maximum,
        except,
      );
      return hit && { distance: hit.distance, normal: hit.normal ?? [0, 0, 0] };
    };
    return shape;
  };
