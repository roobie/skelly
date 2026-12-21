import type { ActorBody } from '@skelly/engine/content';
import { actorWearFrame, type CrowdFit, type FigureModelEntry } from '@skelly/engine/pose';
import { Euler, Matrix4, Vector3 } from 'three';

export type FitBody = Pick<ActorBody, 'bones' | 'bodyPlan' | 'voxelSize' | 'scale'>;

// Keep the authored model in its attachment frame. The pose texture will turn this
// rest-space fit (including the carrier's rest offset) about the actual joint.
const crowdWearFit = (body: FitBody, fit: CrowdFit, entry: FigureModelEntry) => {
  const target = actorWearFrame(body, fit);
  if (!target) {
    return;
  }
  const { basis: r, centre, bone } = target;
  const matrix = new Matrix4().set(
    r[0],
    r[1],
    r[2],
    centre[0],
    r[3],
    r[4],
    r[5],
    centre[1],
    r[6],
    r[7],
    r[8],
    centre[2],
    0,
    0,
    0,
    1,
  );
  const size = new Vector3(...target.size);
  const source = new Vector3(...fit.size);
  const offset = new Vector3(...fit.centre).negate();
  if (fit.rigidAt) {
    // Move the mounting point to the surface but keep the load in real metres.
    const seat = new Vector3(...fit.rigidAt);
    matrix.multiply(new Matrix4().makeTranslation(size.multiply(seat)));
    matrix.scale(new Vector3().setScalar(1 / body.scale));
    offset.sub(source.multiply(seat));
  } else {
    matrix.scale(size.divide(source));
  }
  matrix.multiply(new Matrix4().makeTranslation(offset));
  if (fit.mirror) {
    matrix.scale(new Vector3(-1, 1, 1));
  }
  if (fit.reverse) {
    matrix.multiply(new Matrix4().makeRotationY(Math.PI));
  }
  const [x, y, z] = entry.turn;
  const deg = Math.PI / 180;
  matrix.multiply(new Matrix4().makeTranslation(...entry.at));
  matrix.multiply(new Matrix4().makeRotationFromEuler(new Euler(x * deg, y * deg, z * deg)));
  matrix.multiply(new Matrix4().makeTranslation(new Vector3(...entry.pivot).negate()));
  return { bone, matrix };
};

export type FittedPart = NonNullable<ReturnType<typeof crowdWearFit>>;
const fits = new WeakMap<FitBody, Map<CrowdFit, Map<string, FittedPart | undefined>>>();
export const cachedWearFit = (body: FitBody, fit: CrowdFit, entry: FigureModelEntry) => {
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
  const key = JSON.stringify([entry.at, entry.turn, entry.pivot]);
  if (!byEntry.has(key)) {
    byEntry.set(key, crowdWearFit(body, fit, entry));
  }
  return byEntry.get(key);
};
