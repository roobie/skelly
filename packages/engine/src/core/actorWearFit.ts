import { type Mat3, mulMV, normalize, transpose, type Vec3 } from './boneMath.ts';
import type { Registry } from './content.ts';
import type { Item } from './items.ts';
import { boneVoxelCentres } from './massProperties.ts';
import type { ActorBody } from './schema/actors.ts';
import type { CrowdFit } from './schema/wearSlots.ts';
import { wornFigureEntries, wornFigureFit } from './wornFigure.ts';

type FitBody = Pick<ActorBody, 'bones' | 'bodyPlan' | 'voxelSize' | 'scale'>;
interface Attachment {
  readonly bone: number;
  readonly basis: Mat3;
  readonly centre: Vec3;
  readonly size: Vec3;
}
const frames = new WeakMap<FitBody, Map<CrowdFit, Attachment | undefined>>();
const difference = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

// The rig faces +Z, with anatomical left along +X. Keep that lateral reference even on
// nearly round limbs; only a sideways bone needs the forward reference instead.
const axes = (direction: Vec3, axis: CrowdFit['axis']): Mat3 => {
  if (axis === 'sole') {
    const z = normalize([direction[0], 0, direction[2]]);
    return [z[2], 0, -z[0], 0, 1, 0, ...z];
  }
  const y = normalize(axis === 'down' ? difference([0, 0, 0], direction) : direction);
  const x = normalize(cross(y, Math.abs(y[0]) > 0.99 ? [0, 0, 1] : cross([1, 0, 0], y)));
  return [...x, ...y, ...cross(x, y)];
};

const measure = (body: FitBody, fit: CrowdFit): Attachment | undefined => {
  const names = fit.byPlan?.[body.bodyPlan] ?? fit.bones;
  const indices = names.map((name) => body.bones.findIndex((b) => b.id === name));
  const carrier = fit.carrier?.[body.bodyPlan] ?? names.at(-1);
  const bone = body.bones.findIndex((b) => b.id === carrier);
  if (bone < 0 || indices.includes(-1)) {
    return;
  }
  const direction = difference(body.bones[indices.at(-1)!]!.tail, body.bones[indices[0]!]!.head);
  if (Math.hypot(direction[0], fit.axis === 'sole' ? 0 : direction[1], direction[2]) < 1e-8) {
    return;
  }
  const project = axes(direction, fit.axis);
  const points = boneVoxelCentres(body, indices);
  if (points.length === 0) {
    return;
  }
  const low = [Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY, Number.POSITIVE_INFINITY];
  const high = [Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NEGATIVE_INFINITY];
  for (const point of points) {
    const p = mulMV(project, point);
    for (let i = 0; i < 3; i++) {
      low[i] = Math.min(low[i]!, p[i]!);
      high[i] = Math.max(high[i]!, p[i]!);
    }
  }
  const basis = transpose(project);
  const centre = mulMV(basis, low.map((v, i) => (v + high[i]!) / 2) as [number, number, number]);
  // Project the whole voxel, not just its centre. Both ends contribute a half cube.
  const size = low.map((v, i) => {
    const j = i * 3;
    return (
      high[i]! - v + body.voxelSize * (Math.abs(project[j]!) + Math.abs(project[j + 1]!) + Math.abs(project[j + 2]!))
    );
  }) as [number, number, number];
  return { bone, basis, centre, size };
};

export const actorWearFrame = (body: FitBody, fit: CrowdFit): Attachment | undefined => {
  let cache = frames.get(body);
  if (!cache) {
    cache = new Map();
    frames.set(body, cache);
  }
  if (!cache.has(fit)) {
    cache.set(fit, measure(body, fit));
  }
  return cache.get(fit);
};

export const fittedSoleLift = (
  body: FitBody,
  registry: Registry,
  worn: Readonly<Record<string, Item | undefined>>,
  hidden?: ReadonlySet<string>,
): number => {
  let lift = 0;
  const fit = wornFigureFit(registry, worn);
  for (const [slot, item] of Object.entries(worn)) {
    if (!item) {
      continue;
    }
    const bindings = registry.wearSlots.get(slot)?.crowdFit;
    for (const { entry } of wornFigureEntries(registry, item, fit)) {
      const sole = registry.models.get(entry.model)?.soleLift;
      const binding = bindings?.[entry.frame];
      if (sole && binding?.axis === 'sole') {
        const frame = actorWearFrame(body, binding);
        if (frame && !hidden?.has(body.bones[frame.bone]!.id)) {
          lift = Math.max(lift, (sole * body.scale * frame.size[1]) / binding.size[1]);
        }
      }
    }
  }
  return lift;
};
