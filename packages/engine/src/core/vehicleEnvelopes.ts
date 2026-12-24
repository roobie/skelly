/**
 * A build's solid shape for a moving body: one convex envelope for each model part of each fitting and kit item, and
 * for running gear the upper half of each wheel's disc, since below an axle only the suspension meets the ground.
 */
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { sinCosOf } from './exactTrig.ts';
import type { ModelPartShape } from './modelMass.ts';
import { stowedBodies } from './stowage.ts';
import type { PlacedFitting } from './vehicleBlueprint.ts';
import type { CarModel, WheelFitting } from './vehicleCarModel.ts';
import type { VehicleInstance } from './vehicleInstances.ts';
import { applyPose, boxCorners, type RigidPose } from './vehiclePose.ts';
import { fittingPosesOf, placedFittings } from './vehicleProjection.ts';

/** One envelope, named by what it covers, and the points it is the convex hull of, in the vehicle frame. */
export interface VehicleEnvelope {
  readonly fittingId: string;
  /** The stowage slot holding the kit it covers; none for the fitting's own parts. */
  readonly slot?: string | undefined;
  /** The model part it covers, or `wheel` or `track` for running gear. */
  readonly part: string;
  readonly points: readonly Readonly<Vec3>[];
}

/** How many faces the curve of a wheel's upper half is drawn in. */
const HALF_DISC_SEGMENTS = 8;

/** The upper half of a wheel's disc about its axle, `across` giving its sides along the axle. */
const halfDisc = ({ axle, rollingRadiusMetres }: WheelFitting, across: readonly number[]): Vec3[] => {
  const points: Vec3[] = [];
  for (let step = 0; step <= HALF_DISC_SEGMENTS; step++) {
    const { sin, cos } = sinCosOf((Math.PI * step) / HALF_DISC_SEGMENTS);
    for (const x of across) {
      points.push([x, axle[1] + rollingRadiusMetres * sin, axle[2] + rollingRadiusMetres * cos]);
    }
  }
  return points;
};

const acrossOf = ({ collision }: PlacedFitting): readonly number[] => [
  Math.min(...collision.map(({ min }) => min[0])),
  Math.max(...collision.map(({ max }) => max[0])),
];

/** A body's envelopes, part by part: the hull of a part's pieces, or of its boxes where it has none, posed. */
const bodyEnvelopes = (
  {
    collision,
    pieces,
    modelParts,
  }: {
    readonly collision: PlacedFitting['collision'];
    readonly pieces: PlacedFitting['pieces'];
    readonly modelParts: readonly ModelPartShape[];
  },
  pose: RigidPose | undefined,
  name: Pick<VehicleEnvelope, 'fittingId' | 'slot'>,
): VehicleEnvelope[] => {
  let [box, piece] = [0, 0];
  return modelParts.flatMap((shape) => {
    const own = pieces.slice(piece, piece + shape.pieces);
    const boxes = collision.slice(box, box + shape.boxes);
    box += shape.boxes;
    piece += shape.pieces;
    const points = own.length > 0 ? own.flatMap(({ vertices }) => [...vertices]) : boxes.flatMap(boxCorners);
    // Hulls are made before posing, so turning the part never fattens it.
    return points.length === 0
      ? []
      : [
          {
            ...name,
            part: shape.part,
            points: points.map((point) => (pose ? applyPose(pose, point) : ([...point] as Vec3))),
          },
        ];
  });
};

/**
 * The envelopes of `vehicle`, whose car model `car` is, in a fixed order: each fitting's own and its kit's, the parts
 * standing as saved. A wheel on no track is its upper half disc and a track the hull of those it runs round.
 */
export const envelopesOf = (registry: Registry, vehicle: VehicleInstance, car: CarModel): VehicleEnvelope[] => {
  const placed = placedFittings(registry, vehicle);
  const poses = fittingPosesOf(registry, vehicle, new Map());
  const wheels = new Map(car.wheels.flatMap((wheel) => (wheel.fittingId ? [[wheel.fittingId, wheel] as const] : [])));
  const acrossById = new Map(placed.map((fitting) => [fitting.id, acrossOf(fitting)]));
  const tracks = placed.filter(({ capabilities }) => capabilities.includes('track'));
  const inTrack = new Set(tracks.flatMap(({ supportedBy }) => supportedBy));
  return placed.flatMap((fitting, index): VehicleEnvelope[] => {
    const { id } = fitting;
    const pose = poses.get(id)!;
    const kit = stowedBodies(registry, vehicle.fittings[index]!).flatMap((body) =>
      bodyEnvelopes(body, pose, { fittingId: id, slot: body.slot }),
    );
    const own = (): VehicleEnvelope[] => {
      if (fitting.capabilities.includes('track')) {
        const points = fitting.supportedBy.flatMap((rim) => {
          const wheel = wheels.get(rim);
          return wheel ? halfDisc(wheel, acrossById.get(rim)!) : [];
        });
        return points.length === 0
          ? bodyEnvelopes(fitting, pose, { fittingId: id })
          : [{ fittingId: id, part: 'track', points }];
      }
      if (inTrack.has(id) && wheels.has(id)) {
        return [];
      }
      const wheel = wheels.get(id);
      return wheel
        ? [{ fittingId: id, part: 'wheel', points: halfDisc(wheel, acrossById.get(id)!) }]
        : bodyEnvelopes(fitting, pose, { fittingId: id });
    };
    return [...own(), ...kit];
  });
};
