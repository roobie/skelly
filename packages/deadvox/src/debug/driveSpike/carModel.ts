import type { Registry } from '@skelly/engine/content';
import {
  assembledVehicle,
  type PlacedFitting,
  placeFitting,
  projectVehicleParts,
  rollingRadius,
  type VehicleInstance,
  type VehiclePartProjection,
} from '@skelly/engine/vehicles';

type Vec3 = readonly [number, number, number];
type Box = VehiclePartProjection['boxes'][number];

/** One road wheel as the contact model needs it, in the vehicle frame: z forward, y up, x across. */
export interface WheelFitting {
  readonly fittingId: string;
  /** The wheel's axle, the point its model origin sits at. */
  readonly axle: Vec3;
  readonly rollingRadiusMetres: number;
  /** The blueprint turns this fitting about its axle (the model frame's x axis) as the vehicle travels. */
  readonly spins: boolean;
  /** A fitting it rests on, itself included, provides the capability. A wheel on a steered axle is steered. */
  readonly steered: boolean;
  readonly driven: boolean;
}

/**
 * A parked build read as a rigid body, in its own frame and in metres. `steeredFittings` and `drivenFittings` list
 * every fitting carrying the tag, since a build may put it on a cockpit or a gearbox rather than on a wheel's axle.
 */
export interface CarModel {
  readonly massKg: number;
  readonly centreOfMass: Vec3;
  /** The inertia about the centre of mass, taken from the part boxes as if filled evenly. */
  readonly principalInertia: Vec3;
  /** Every part's collision boxes as the part stands posed. */
  readonly boxes: readonly Box[];
  readonly wheels: readonly WheelFitting[];
  readonly steeredFittings: readonly string[];
  readonly drivenFittings: readonly string[];
}

/** Where a parked build stands: the vehicle frame's origin in metres and its turn about up. */
export interface ParkedPlacement {
  readonly position: Vec3;
  readonly yaw: number;
}

const placedFittings = (registry: Registry, vehicle: VehicleInstance): readonly PlacedFitting[] =>
  vehicle.fittings.map((fitting) =>
    placeFitting(registry, {
      id: fitting.id,
      at: fitting.at,
      ...(fitting.mirror ? { mirror: true } : {}),
      supportedBy: fitting.supportedBy,
      part: fitting.item.type,
      ...(fitting.item.cargo ? { cargo: fitting.item.cargo } : {}),
    }),
  );

const volume = ({ min, max }: Box): number => (max[0] - min[0]) * (max[1] - min[1]) * (max[2] - min[2]);

const centreOf = ({ min, max }: Box): Vec3 => [
  (min[0] + max[0]) / 2,
  (min[1] + max[1]) / 2,
  (min[2] + max[2]) / 2,
];

/** Each box takes its share of the mass by volume; its inertia about the centre of mass follows by parallel axes. */
const principalInertiaOf = (boxes: readonly Box[], massKg: number, centre: Vec3): Vec3 => {
  const total = boxes.reduce((sum, box) => sum + volume(box), 0);
  const inertia: [number, number, number] = [0, 0, 0];
  for (const box of boxes) {
    const mass = (massKg * volume(box)) / total;
    const size = [0, 1, 2].map((axis) => box.max[axis]! - box.min[axis]!);
    const offset = centreOf(box).map((value, axis) => value - centre[axis]!);
    for (const axis of [0, 1, 2] as const) {
      const [a, b] = [(axis + 1) % 3, (axis + 2) % 3] as const;
      inertia[axis] +=
        (mass / 12) * (size[a]! ** 2 + size[b]! ** 2) + mass * (offset[a]! ** 2 + offset[b]! ** 2);
    }
  }
  return inertia;
};

/** The fittings that carry `capability` and everything resting on them. */
const resting = (placed: readonly PlacedFitting[], capability: PlacedFitting['capabilities'][number]) => {
  const carried = new Set(placed.filter((fitting) => fitting.capabilities.includes(capability)).map(({ id }) => id));
  for (let grown = true; grown; ) {
    grown = false;
    for (const { id, supportedBy } of placed) {
      if (!carried.has(id) && supportedBy.some((support) => carried.has(support))) {
        carried.add(id);
        grown = true;
      }
    }
  }
  return carried;
};

/**
 * Reads a parked build as a body. The boxes come from the production projection of a copy turned to yaw 0 at the
 * origin, so they land in the vehicle frame and share its posed collision (open doors, mirrored parts).
 */
export const carModelOf = (registry: Registry, vehicle: VehicleInstance, blockSize: number): CarModel => {
  const placed = placedFittings(registry, vehicle);
  const { massKg, centreOfMass } = assembledVehicle(vehicle.blueprint ?? vehicle.placementKey, placed);
  const local: VehicleInstance = { ...vehicle, origin: [0, 0, 0], facing: 'w' };
  const boxes = projectVehicleParts(registry, 0, local, blockSize).flatMap((part) => part.boxes);
  const steered = resting(placed, 'steered');
  const driven = resting(placed, 'driven');
  const authored = registry.vehicleBlueprints.get(vehicle.blueprint ?? '')?.fittings ?? [];
  const wheels = placed.flatMap((fitting, index): WheelFitting[] =>
    fitting.capabilities.includes('wheel')
      ? [
          {
            fittingId: fitting.id,
            axle: [...vehicle.fittings[index]!.at],
            rollingRadiusMetres: rollingRadius(vehicle.fittings[index]!.at, fitting.collision),
            spins: authored.some(({ id, spin }) => id === fitting.id && spin === true),
            steered: steered.has(fitting.id),
            driven: driven.has(fitting.id),
          },
        ]
      : [],
  );
  return {
    massKg,
    centreOfMass,
    principalInertia: principalInertiaOf(boxes, massKg, centreOfMass),
    boxes,
    wheels,
    steeredFittings: placed.filter(({ capabilities }) => capabilities.includes('steered')).map(({ id }) => id),
    drivenFittings: placed.filter(({ capabilities }) => capabilities.includes('driven')).map(({ id }) => id),
  };
};

/** Where the build is parked, read from the same projection the game draws it by. */
export const parkedPlacementOf = (
  registry: Registry,
  vehicle: VehicleInstance,
  blockSize: number,
): ParkedPlacement => {
  const [first] = projectVehicleParts(registry, 0, vehicle, blockSize);
  return {
    position: [vehicle.origin[0] * blockSize, vehicle.origin[1] * blockSize, vehicle.origin[2] * blockSize],
    yaw: first?.transform.yaw ?? 0,
  };
};
