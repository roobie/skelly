/**
 * Observation instruments: what a fitted part gives an occupant to see out through, where it stands on a build as the
 * build stands now, and which of them a seated eye can use.
 */

import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { ObservationDef } from './schema/items.ts';
import type { SeatAim } from './seatAim.ts';
import { placedPoint } from './vehicleBlueprint.ts';
import { underRemoval, type VehicleInstance } from './vehicleInstances.ts';
import { applyPose } from './vehiclePose.ts';
import { fittingPosesOf } from './vehicleProjection.ts';

/** One optical connection of one fitting, in the vehicle frame; `direction` and `up` are unit vectors. */
export interface Instrument {
  readonly fittingId: string;
  readonly id: string;
  readonly centre: Readonly<Vec3>;
  readonly direction: Readonly<Vec3>;
  readonly up: Readonly<Vec3>;
  readonly field: ObservationDef['field'];
  readonly eyeWithinMetres: number;
}

/**
 * How far off an instrument a look may be and still choose it. It stands in for pointing at an eyepiece: wide enough
 * that looking ahead and a little up finds one, far short of the roof overhead where a hatch is worked.
 */
const AIM_CONE_DEGREES = 35;

const unit = ([x, y, z]: Readonly<Vec3>): Vec3 => {
  const length = Math.hypot(x, y, z);
  return [x / length, y / length, z / length];
};

const minus = (a: Readonly<Vec3>, b: Readonly<Vec3>): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const sum = (vectors: readonly Readonly<Vec3>[]): Vec3 =>
  vectors.reduce<Vec3>((total, [x, y, z]) => [total[0] + x, total[1] + y, total[2] + z], [0, 0, 0]);

/** Every instrument the build has as it stands, its parts posed by their supports at `clocks`. */
export const instrumentsOf = (
  registry: Registry,
  vehicle: VehicleInstance,
  clocks: ReadonlyMap<string, number>,
): readonly Instrument[] => {
  const carriers = vehicle.fittings.flatMap((fitting) => {
    const optics = registry.items.get(fitting.item.type)?.vehicle?.observation;
    return optics && !underRemoval(vehicle, fitting.id) ? [{ fitting, optics }] : [];
  });
  if (carriers.length === 0) {
    return [];
  }
  const poses = fittingPosesOf(registry, vehicle, clocks);
  return carriers.flatMap(({ fitting, optics }) => {
    const pose = poses.get(fitting.id)!;
    const turn = { rotation: pose.rotation, translation: [0, 0, 0] as const };
    const turned = ([x, y, z]: readonly [number, number, number]): Vec3 =>
      unit([...applyPose(turn, [fitting.mirror ? -x : x, y, z])] as Vec3);
    return optics.map((optic) => ({
      fittingId: fitting.id,
      id: optic.id,
      centre: [...applyPose(pose, placedPoint(fitting, [...optic.centre] as Vec3))] as Vec3,
      direction: turned(optic.direction),
      up: turned(optic.up),
      field: optic.field,
      eyeWithinMetres: optic.eyeWithinMetres,
    }));
  });
};

/**
 * Those of `instruments` a seated eye at `eye` can use: it is near enough and behind the aperture. In order across
 * them from the occupant's left, as they face out through them.
 */
export const usableFrom = (instruments: readonly Instrument[], eye: Readonly<Vec3>): readonly Instrument[] => {
  const usable = instruments.filter((instrument) => {
    const offset = minus(instrument.centre, eye);
    return Math.hypot(...offset) <= instrument.eyeWithinMetres && dot(instrument.direction, offset) > 0;
  });
  const [fx, fy, fz] = sum(usable.map(({ direction }) => direction));
  const [ux, uy, uz] = sum(usable.map(({ up }) => up));
  const right: Vec3 = [fy * uz - fz * uy, fz * ux - fx * uz, fx * uy - fy * ux];
  return usable.toSorted((a, b) => dot(a.centre, right) - dot(b.centre, right));
};

/** The one of `instruments` a look from a seat is nearest to pointing at, if any is near enough. */
export const aimedInstrument = (
  instruments: readonly Instrument[],
  { eye, direction }: SeatAim,
): Instrument | undefined => {
  const look = unit(direction);
  let best: Instrument | undefined;
  let nearest = Math.cos((AIM_CONE_DEGREES * Math.PI) / 180);
  for (const instrument of instruments) {
    const along = dot(look, unit(minus(instrument.centre, eye)));
    if (along >= nearest) {
      [best, nearest] = [instrument, along];
    }
  }
  return best;
};
