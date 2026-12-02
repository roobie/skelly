import type { Registry } from '@skelly/engine/content';
import {
  assembledVehicle,
  type PlacedFitting,
  placedFittings,
  rollingRadius,
  type VehicleInstance,
  yawForFacing,
} from '@skelly/engine/vehicles';

type Vec3 = readonly [number, number, number];
type Box = PlacedFitting['collision'][number];

/** One road wheel as the contact model needs it, in the vehicle frame: z forward, y up, x across. */
export interface WheelFitting {
  readonly fittingId: string;
  /** The wheel's axle, the point its model origin sits at. */
  readonly axle: Vec3;
  readonly rollingRadiusMetres: number;
  /** How wide the wheel stands across the vehicle. */
  readonly widthMetres: number;
  readonly massKg: number;
  /** The blueprint turns this fitting about its axle (the model frame's x axis) as the vehicle travels. */
  readonly spins: boolean;
  /** A wheel takes the role from its support chain (wheel, hub, axle), as a fitting resting on a steered one is steered. */
  readonly steered: boolean;
  readonly driven: boolean;
}

/** A parked build read as a rigid body at rest, in its own frame and in metres. */
export interface CarModel {
  readonly massKg: number;
  readonly centreOfMass: Vec3;
  /** The inertia about the centre of mass, on the vehicle's x, y and z axes, each fitting's mass spread over its own boxes. */
  readonly inertiaDiagonal: Vec3;
  /** Every fitting's collision boxes at rest. */
  readonly boxes: readonly Box[];
  /** The boxes of every fitting but the wheels, for a contact model that rolls on something other than its wheel boxes. */
  readonly hullBoxes: readonly Box[];
  readonly wheels: readonly WheelFitting[];
}

/** Where a parked build stands: the vehicle frame's origin in metres and its turn about up. */
export interface ParkedPlacement {
  readonly position: Vec3;
  readonly yaw: number;
}

const volume = ({ min, max }: Box): number => (max[0] - min[0]) * (max[1] - min[1]) * (max[2] - min[2]);

const centreOf = ({ min, max }: Box): Vec3 => [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2];

const sizeOf = ({ min, max }: Box): Vec3 => [max[0] - min[0], max[1] - min[1], max[2] - min[2]];

/** A mass filling a box of `size` evenly, `offset` from the centre of mass, as its inertia contribution. */
const addInertia = (inertia: [number, number, number], mass: number, size: Vec3, offset: Vec3) => {
  for (const axis of [0, 1, 2] as const) {
    const [a, b] = [(axis + 1) % 3, (axis + 2) % 3] as const;
    inertia[axis] += (mass / 12) * (size[a]! ** 2 + size[b]! ** 2) + mass * (offset[a]! ** 2 + offset[b]! ** 2);
  }
};

const offsetFrom = (point: Vec3, centre: Vec3): Vec3 => [
  point[0] - centre[0],
  point[1] - centre[1],
  point[2] - centre[2],
];

/** Each fitting's mass is spread over its own boxes by volume, or sits at its own centre when it has none. */
const inertiaOf = (placed: readonly PlacedFitting[], centre: Vec3): Vec3 => {
  const inertia: [number, number, number] = [0, 0, 0];
  for (const fitting of placed) {
    const total = fitting.collision.reduce((sum, box) => sum + volume(box), 0);
    if (total === 0) {
      addInertia(inertia, fitting.massKg, [0, 0, 0], offsetFrom(fitting.centreOfMass, centre));
      continue;
    }
    for (const box of fitting.collision) {
      addInertia(inertia, (fitting.massKg * volume(box)) / total, sizeOf(box), offsetFrom(centreOf(box), centre));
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

/** Reads a parked build as a body at rest: its fittings' own collision, mass and mass centre, in the vehicle frame. */
export const carModelOf = (registry: Registry, vehicle: VehicleInstance): CarModel => {
  const placed = placedFittings(registry, vehicle);
  const { massKg, centreOfMass } = assembledVehicle(vehicle.blueprint ?? vehicle.placementKey, placed);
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
            widthMetres:
              Math.max(...fitting.collision.map(({ max }) => max[0])) -
              Math.min(...fitting.collision.map(({ min }) => min[0])),
            massKg: fitting.massKg,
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
    inertiaDiagonal: inertiaOf(placed, centreOfMass),
    boxes: placed.flatMap(({ collision }) => collision),
    hullBoxes: placed
      .filter(({ capabilities }) => !capabilities.includes('wheel'))
      .flatMap(({ collision }) => collision),
    wheels,
  };
};

/** Where the build is parked, in the frame the game draws it by. */
export const parkedPlacementOf = (vehicle: VehicleInstance, blockSize: number): ParkedPlacement => ({
  position: [vehicle.origin[0] * blockSize, vehicle.origin[1] * blockSize, vehicle.origin[2] * blockSize],
  yaw: yawForFacing(vehicle.facing),
});
