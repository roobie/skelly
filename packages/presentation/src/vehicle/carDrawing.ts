import {
  beamPose,
  type CarModel,
  type ParkedPlacement,
  type SuspensionBeam,
  type WheelPose,
} from '@skelly/engine/vehicles';
import { type Motion, poseAt, type Rigid } from '@skelly/motion/motion';
import { Matrix4, Quaternion, Vector3 } from 'three';
import type { VehicleCarry } from '../render/vehicles.ts';
import { type CabModel, type GaugeReading, gaugeClock, type PedalReading, pedalClock } from './cab.ts';
import type { Placement } from './poseTrail.ts';

const UNIT = new Vector3(1, 1, 1);
const UP = new Vector3(0, 1, 0);
const AXLE = new Vector3(1, 0, 0);
const AXES = [new Vector3(1, 0, 0), new Vector3(0, 1, 0), new Vector3(0, 0, 1)] as const;

const steeringMatrix = ({ turn }: CabModel['steeringWheels'][number], fromParked: Matrix4) => {
  const { from, to } = turn.axis;
  const axis = new Vector3(...to).sub(new Vector3(...from)).normalize();
  const fromColumn = fromParked.clone().multiply(new Matrix4().makeTranslation(...from));
  const toColumn = fromColumn.clone().invert();
  // Right is clockwise from the seat. A column pointing back toward the driver needs a negative right-hand turn,
  // regardless of which lock the model visits first.
  const towardDriver = to[2] < from[2] || (to[2] === from[2] && to[1] > from[1]);
  const rightRadians = ((towardDriver ? -1 : 1) * Math.abs(turn.lock) * Math.PI) / 180;
  const matrix = new Matrix4();
  let lastSteer = 0;
  return {
    matrix,
    turnTo(steer: number): void {
      if (steer !== lastSteer) {
        const angle = rightRadians * Math.max(-1, Math.min(1, steer));
        matrix.makeRotationAxis(axis, angle).premultiply(fromColumn).multiply(toColumn);
        lastSteer = steer;
      }
    },
  };
};

const rigidMatrix = ({ rotation: [x, y, z], shift }: Rigid): Matrix4 =>
  new Matrix4().set(x[0], x[1], x[2], shift[0], y[0], y[1], y[2], shift[1], z[0], z[1], z[2], shift[2], 0, 0, 0, 1);

/** A part posed by its own motion in the vehicle frame, drawn in the parked frame and moved only when its clock does. */
const motionMatrix = (motion: Motion, fromParked: Matrix4, toParked: Matrix4) => {
  const matrix = new Matrix4();
  let lastClock: number | undefined;
  return {
    matrix,
    poseAt(clock: number): void {
      if (clock !== lastClock) {
        matrix.multiplyMatrices(fromParked, rigidMatrix(poseAt(motion, clock))).multiply(toParked);
        lastClock = clock;
      }
    },
  };
};

const parkedMatrix = ({ position, yaw }: ParkedPlacement): Matrix4 =>
  new Matrix4().compose(new Vector3(...position), new Quaternion().setFromAxisAngle(UP, yaw), UNIT);

/** A wheel turned about its axle and steered about up, both through the axle, then lifted by its suspension. */
const wheelMatrix = (
  { axle, sprung }: CarModel['wheels'][number],
  pose: WheelPose | undefined,
): Matrix4 | undefined => {
  if (!pose) {
    return undefined;
  }
  const {
    steer: { sin, cos },
    spinRadians,
    suspensionMetres,
  } = pose;
  const centre = new Vector3(...axle);
  // A wheel fixed to the hull turns where it is, however far the model's spring under it has moved.
  return new Matrix4()
    .makeTranslation(centre.x, centre.y + (sprung ? suspensionMetres : 0), centre.z)
    .multiply(new Matrix4().set(cos, 0, sin, 0, 0, 1, 0, 0, -sin, 0, cos, 0, 0, 0, 0, 1))
    .multiply(new Matrix4().makeRotationAxis(AXLE, spinRadians))
    .multiply(new Matrix4().makeTranslation(-centre.x, -centre.y, -centre.z));
};

/** A wheel's matrix and those of the parts at its hub, which steer and lift with it whether or not they turn. */
const wheelCarries = (
  wheel: CarModel['wheels'][number],
  pose: WheelPose | undefined,
): (readonly [string, Matrix4 | undefined])[] => {
  const { fittingId, hubParts = [] } = wheel;
  if (fittingId === undefined) {
    return [];
  }
  const turning = wheelMatrix(wheel, pose);
  const still = hubParts.some(({ spins }) => !spins)
    ? wheelMatrix(wheel, pose && { ...pose, spinRadians: 0 })
    : undefined;
  return [[fittingId, turning], ...hubParts.map((part) => [part.fittingId, part.spins ? turning : still] as const)];
};

/**
 * A suspension part lifted at its pivot and tipped along its axis so it runs through its wheels' hubs. A bogie's two
 * walking beams are drawn as the one part, at their mean.
 */
const beamMatrix = (beams: readonly SuspensionBeam[], poses: readonly WheelPose[]): Matrix4 | undefined => {
  const heights = poses.map(({ suspensionMetres }) => suspensionMetres);
  if (beams.some(({ ends }) => ends.some((end) => heights[end] === undefined))) {
    return undefined;
  }
  const posed = beams.map((beam) => beamPose(beam, heights));
  const lift = posed.reduce((sum, pose) => sum + pose.lift, 0) / posed.length;
  const slope = posed.reduce((sum, pose) => sum + pose.slope, 0) / posed.length;
  const { along, pivot } = beams[0]!;
  const axis = AXES[along];
  const tipped = new Quaternion().setFromUnitVectors(axis, axis.clone().addScaledVector(UP, slope).normalize());
  return new Matrix4()
    .makeTranslation(pivot[0], pivot[1] + lift, pivot[2])
    .multiply(new Matrix4().makeRotationFromQuaternion(tipped))
    .multiply(new Matrix4().makeTranslation(-pivot[0], -pivot[1], -pivot[2]));
};

/** Each suspension part's beams, by the part's fitting. */
const beamsByPart = (beams: readonly SuspensionBeam[]): ReadonlyMap<string, SuspensionBeam[]> =>
  beams.reduce((parts, beam) => {
    parts.set(beam.fittingId, [...(parts.get(beam.fittingId) ?? []), beam]);
    return parts;
  }, new Map<string, SuspensionBeam[]>());

/**
 * The needles of a standing build for the share of its tanks that is full, every other quantity at zero. Each matrix is
 * the one `carryOf` moves that needle by, so nothing jumps as a mover takes the car or lets it go. It is reused, so it
 * holds only until the next call.
 */
export const standingNeedlesOf = (parked: ParkedPlacement, gauges: CabModel['gauges']) => {
  const fromParked = parkedMatrix(parked);
  const toParked = fromParked.clone().invert();
  const needles = gauges.map((gauge) => ({ gauge, posed: motionMatrix(gauge.motion, fromParked, toParked) }));
  return (fuel: number): readonly (readonly [string, Matrix4])[] =>
    needles.map(({ gauge, posed }) => {
      // biome-ignore lint/style/useNamingConvention: the released quantity's name.
      posed.poseAt(gaugeClock(gauge, { speed: 0, fuel_level: fuel }));
      return [gauge.fittingId, posed.matrix] as const;
    });
};

/** What the cab shows on one drawn frame. */
export interface CabState {
  /** The steering the contact model last applied. */
  readonly steer: number;
  readonly pedals: PedalReading;
  readonly gauges: GaugeReading;
}

/**
 * How to draw the parked build at the car's physics pose: the build is drawn where it is parked, so the carry undoes
 * the parked placement and applies the drawn one. Each wheel the contact model posed turns in the vehicle frame, and
 * each suspension part, with what rides on it, follows its wheels; the controls follow the driver and the gauges what
 * they show. All are carried into the parked frame their meshes are drawn in. Each taken car reuses its carry, so a
 * frame only owns it until the next draw.
 */
export const carryOf = (
  parked: ParkedPlacement,
  { wheels, beams, steeringWheels, pedals, gauges }: Pick<CarModel, 'wheels' | 'beams'> & CabModel,
) => {
  const fromParked = parkedMatrix(parked);
  const toParked = fromParked.clone().invert();
  const parts = new Map<string, Matrix4>();
  const carry = { body: new Matrix4(), parts };
  const carried = (id: string, local: Matrix4 | undefined): void => {
    if (local) {
      const matrix = parts.get(id) ?? new Matrix4();
      parts.set(id, matrix.multiplyMatrices(fromParked, local).multiply(toParked));
    } else {
      parts.delete(id);
    }
  };
  const columns = steeringWheels.map((wheel) => {
    const column = steeringMatrix(wheel, fromParked);
    parts.set(wheel.fittingId, column.matrix);
    return column;
  });
  const moving =
    <Part extends { fittingId: string; motion: Motion }>(clockOf: (part: Part, cab: CabState) => number) =>
    (part: Part) => {
      const posed = motionMatrix(part.motion, fromParked, toParked);
      parts.set(part.fittingId, posed.matrix);
      return (cab: CabState) => posed.poseAt(clockOf(part, cab));
    };
  const instruments = [
    ...pedals.map(moving((pedal, cab) => pedalClock(pedal, cab.pedals))),
    ...gauges.map(moving((gauge, { gauges: reading }) => gaugeClock(gauge, reading))),
  ];
  // A hub part follows its wheel, which lifts it already, so it does not also ride a beam.
  const atHubs = new Set(wheels.flatMap(({ hubParts = [] }) => hubParts.map(({ fittingId }) => fittingId)));
  const suspension = Array.from(beamsByPart(beams), ([id, group]) => ({
    ids: [id, ...group[0]!.riders.filter((rider) => !atHubs.has(rider))],
    group,
  }));
  return (drawn: Placement, poses: readonly WheelPose[], cab: CabState): VehicleCarry => {
    carry.body.compose(drawn.position, drawn.rotation, UNIT).multiply(toParked);
    for (const column of columns) {
      column.turnTo(cab.steer);
    }
    for (const pose of instruments) {
      pose(cab);
    }
    for (let index = 0; index < wheels.length; index++) {
      for (const [id, local] of wheelCarries(wheels[index]!, poses[index])) {
        carried(id, local);
      }
    }
    for (const { ids, group } of suspension) {
      const local = beamMatrix(group, poses);
      for (const id of ids) {
        carried(id, local);
      }
    }
    return carry;
  };
};
