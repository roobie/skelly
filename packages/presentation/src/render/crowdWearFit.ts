import type { ActorBody } from '@skelly/engine/content';
import {
  actorWearFrame,
  type CrowdFit,
  type FigureModelEntry,
  type Mat3,
  measureWearProfile,
  type Stepped,
  steppedOnce,
  type WearReference,
  type WearSurface,
  wrapPoint,
} from '@skelly/engine/pose';
import { type Box3, Euler, Matrix4, Vector3 } from 'three';

export type FitBody = Pick<ActorBody, 'bones' | 'bodyPlan' | 'voxelSize' | 'scale'>;

const basis = (r: Mat3, at: Vector3) =>
  new Matrix4().set(r[0], r[1], r[2], at.x, r[3], r[4], r[5], at.y, r[6], r[7], r[8], at.z, 0, 0, 0, 1);
const column = (r: Mat3, i: number) => new Vector3(r[i], r[i + 3], r[i + 6]);

const RESTING_SAMPLES = 8;
interface Span {
  readonly x: number;
  readonly z: number;
  readonly lo: number;
  readonly hi: number;
}

// A rigid load lies along the line through the wrapped surface at its own top and bottom, moved out past the
// surface between them: on a curled back it rests on the bulge instead of running off a tangent at its mount.
const restOn = (surface: WearSurface, fit: CrowdFit, scale: number, { x, z, lo, hi }: Span) => {
  const at = (y: number) => wrapPoint(surface, fit, scale, [x, y, z]);
  const point = (y: number) => new Vector3(...at(y).position);
  const mid = (lo + hi) / 2;
  const middle = at(mid);
  const top = point(hi);
  const bottom = point(lo);
  const along = top.clone().sub(bottom);
  if (along.lengthSq() < 1e-12) {
    along.copy(column(middle.basis, 1));
  }
  along.normalize();
  const flat = (v: Vector3) => v.addScaledVector(along, -v.dot(along)).normalize();
  const across = flat(column(middle.basis, 0));
  const out = flat(new Vector3(...middle.out));
  const origin = top.add(bottom).multiplyScalar(0.5);
  let lift = 0;
  for (let i = 0; i <= RESTING_SAMPLES; i++) {
    const y = lo + ((hi - lo) * i) / RESTING_SAMPLES;
    lift = Math.max(
      lift,
      point(y)
        .sub(origin.clone().addScaledVector(along, (y - mid) / scale))
        .dot(out),
    );
  }
  return {
    matrix: new Matrix4()
      .makeBasis(across, along, new Vector3().crossVectors(across, along))
      .setPosition(origin.addScaledVector(out, lift)),
    mount: new Vector3(x, mid, z),
    bone: middle.bones[middle.weight < 0.5 ? 0 : 1],
  };
};

interface Seating {
  /** The fit's doll skin, from `crowdWrap.ts`, `dollReference`; without it a wrapped fit keeps its box. */
  readonly reference?: WearReference | undefined;
  /** A rigid load's bounds in its own model frame, so a wrapped fit rests it along its whole height. */
  readonly load?: Box3 | undefined;
}

// Keep the authored model in its attachment frame. The pose texture will turn this
// rest-space fit (including the carrier's rest offset) about the actual joint.
const crowdWearFit = function* (
  body: FitBody,
  fit: CrowdFit,
  entry: FigureModelEntry,
  { reference, load }: Seating,
): Stepped<FittedPart | undefined> {
  const target = actorWearFrame(body, fit);
  if (!target) {
    return;
  }
  // The authored model about the reference box's centre, in the doll's metres.
  const local = new Matrix4().makeTranslation(new Vector3(...fit.centre).negate());
  if (fit.mirror) {
    local.scale(new Vector3(-1, 1, 1));
  }
  if (fit.reverse) {
    local.multiply(new Matrix4().makeRotationY(Math.PI));
  }
  const [x, y, z] = entry.turn;
  const deg = Math.PI / 180;
  local.multiply(new Matrix4().makeTranslation(...entry.at));
  local.multiply(new Matrix4().makeRotationFromEuler(new Euler(x * deg, y * deg, z * deg)));
  local.multiply(new Matrix4().makeTranslation(new Vector3(...entry.pivot).negate()));

  const size = new Vector3(...target.size);
  const source = new Vector3(...fit.size);
  const profile = reference && (yield* measureWearProfile(body, fit));
  const surface = profile && { profile, reference };
  if (fit.rigidAt) {
    // Move the mounting point to the surface but keep the load in real metres.
    const seat = source.clone().multiply(new Vector3(...fit.rigidAt));
    const span = load?.clone().applyMatrix4(local);
    const { matrix, mount, bone } = surface
      ? restOn(surface, fit, body.scale, { x: seat.x, z: seat.z, lo: span?.min.y ?? seat.y, hi: span?.max.y ?? seat.y })
      : {
          matrix: basis(target.basis, new Vector3(...target.centre)).multiply(
            new Matrix4().makeTranslation(size.multiply(new Vector3(...fit.rigidAt))),
          ),
          mount: seat,
          bone: target.bone,
        };
    matrix.scale(new Vector3().setScalar(1 / body.scale));
    matrix.multiply(new Matrix4().makeTranslation(mount.negate())).multiply(local);
    return { bone, matrix };
  }
  // The box fit stays the garment's reach even when it wraps: the wrap hugs inside the box's scale.
  const matrix = basis(target.basis, new Vector3(...target.centre))
    .scale(size.divide(source))
    .multiply(local);
  return { bone: target.bone, matrix, ...(surface ? { wrap: { ...surface, fit, local } } : {}) };
};

export interface WrappedPart extends WearSurface {
  readonly fit: CrowdFit;
  readonly local: Matrix4;
}
export interface FittedPart {
  readonly bone: number;
  readonly matrix: Matrix4;
  readonly wrap?: WrappedPart;
}
const fits = new WeakMap<FitBody, Map<CrowdFit, Map<string, FittedPart | undefined>>>();
export const cachedWearFit = (body: FitBody, fit: CrowdFit, entry: FigureModelEntry, seating: Seating = {}) => {
  let byFit = fits.get(body);
  if (!byFit) {
    byFit = new Map();
    fits.set(body, byFit);
  }
  let byEntry = byFit.get(fit);
  if (!byEntry) {
    byEntry = new Map();
    byFit.set(fit, byEntry);
  }
  const { reference, load } = seating;
  const key = JSON.stringify([entry.at, entry.turn, entry.pivot, reference !== undefined, load?.min, load?.max]);
  return steppedOnce(byEntry, key, () => crowdWearFit(body, fit, entry, seating));
};
