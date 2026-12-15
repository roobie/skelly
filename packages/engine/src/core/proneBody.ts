import { mulMV, rotX, type Vec3 } from './boneMath.ts';
import { bodySkeleton } from './bones.ts';
import { boneVoxelCentres, voxelBounds } from './massProperties.ts';
import type { Body } from './physics.ts';
import { boneTransforms, type Pose } from './pose.ts';
import type { ActorBody } from './schema/actors.ts';
import type { FigureDef, ModelDef } from './schema.ts';

const shapes = new WeakMap<ActorBody, { indices: readonly number[]; radius: number; height: number }>();
const shape = (body: ActorBody) => {
  const cached = shapes.get(body);
  if (cached) {
    return cached;
  }
  const names = body.regions?.torso;
  const indices = body.bones.flatMap((bone, index) =>
    (!names || names.includes(bone.id)) && bone.voxels?.length ? [index] : [],
  );
  const bounds = voxelBounds(boneVoxelCentres(body, indices), body.voxelSize);
  const bones = new Map(body.bones.map((bone) => [bone.id, bone]));
  const segments = indices.map((index) => {
    const bone = body.bones[index]!;
    const box = voxelBounds(boneVoxelCentres(body, [index]), body.voxelSize);
    const radius = Math.hypot(
      ...box.halfExtents.map((value, axis) => value + Math.abs(box.center[axis]! - bone.head[axis]!)),
    );
    const ancestors = new Map<string, number>();
    let at = bone;
    let distance = 0;
    for (;;) {
      ancestors.set(at.id, distance);
      if (at.parent === null) {
        break;
      }
      const parent = bones.get(at.parent)!;
      distance += Math.hypot(...at.head.map((value, axis) => value - parent.head[axis]!));
      at = parent;
    }
    return { radius, ancestors };
  });
  // Every torso pair is bounded by its two pivot radii and the intervening joint lengths.
  let diameter = 0;
  for (const a of segments) {
    for (const b of segments) {
      const paths = [...a.ancestors].flatMap(([id, length]) =>
        b.ancestors.has(id) ? [length + b.ancestors.get(id)!] : [],
      );
      diameter = Math.max(diameter, a.radius + b.radius + Math.min(...paths));
    }
  }
  const radius = (diameter * body.scale) / 2;
  const all = voxelBounds(
    boneVoxelCentres(
      body,
      body.bones.map((_, index) => index),
    ),
    body.voxelSize,
  );
  const height = Math.max(bounds.center[1] * body.scale, 2 * all.halfExtents[2] * body.scale - radius);
  const result = { indices, radius, height };
  shapes.set(body, result);
  return result;
};
export const proneTorsoIndices = (body: ActorBody): readonly number[] => shape(body).indices;

/** A drawing envelope, not the body's movement collider. All inputs are model geometry or content. */
export const proneSearchBody = (body: ActorBody, position: Vec3, blockSize: number, driftMetres: number): Body => {
  const { radius, height } = shape(body);
  const half = (radius + driftMetres) / blockSize;
  return {
    pos: [position[0], position[1] - radius / blockSize, position[2]],
    halfWidth: half,
    height: (Math.max(height, radius) + 2 * radius + driftMetres) / blockSize,
    vel: [0, 0, 0],
    onGround: true,
  };
};

export const humanProneSearchBody = (
  { figure, models }: { figure: FigureDef; models: ReadonlyMap<string, ModelDef> },
  position: Vec3,
  blockSize: number,
  driftMetres: number,
): Body => {
  const bounds = models.get(figure.body.model)!.drawnBounds!;
  const radius = Math.hypot(...bounds.min.map((value, axis) => Math.max(Math.abs(value), Math.abs(bounds.max[axis]!))));
  const half = (radius + driftMetres) / blockSize;
  return {
    pos: [position[0], position[1] - radius / blockSize, position[2]],
    halfWidth: half,
    height: (figure.hipHeightMetres + 3 * radius + driftMetres) / blockSize,
    vel: [0, 0, 0],
    onGround: true,
  };
};

export const canonicalPronePose = (body: ActorBody): Pose => {
  const pitched: Pose = { root: [0, 0, 0], rotations: { [body.bones[0]!.id]: rotX(90) } };
  const transforms = boneTransforms(bodySkeleton(body), pitched);
  const points: Vec3[] = [];
  const torsoPoints: Vec3[] = [];
  const torso = new Set(proneTorsoIndices(body).map((index) => body.bones[index]));
  for (const bone of body.bones) {
    const transform = transforms.get(bone.id)!;
    for (const point of bone.voxels ?? []) {
      const p = mulMV(transform.r, point);
      const placed: Vec3 = [p[0] + transform.t[0], p[1] + transform.t[1], p[2] + transform.t[2]];
      points.push(placed);
      if (torso.has(bone)) {
        torsoPoints.push(placed);
      }
    }
  }
  const box = voxelBounds(points, body.voxelSize);
  const torsoBox = voxelBounds(torsoPoints, body.voxelSize);
  return { ...pitched, root: [-torsoBox.center[0], box.halfExtents[1] - box.center[1], -torsoBox.center[2]] };
};
