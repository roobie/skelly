import type { BlockEntity } from './blockEntities.ts';
import type { Vec3 } from './coords.ts';
import { type FaceAnchor, facePosition } from './faceAnchor.ts';
import { doorSwing, type FurniturePickOptions, pickFurnitureHit } from './furniturePick.ts';
import { type RayAt, raycast } from './raycast.ts';

const dot = (a: Vec3, b: Vec3): number => a.reduce((sum, value, axis) => sum + value * b[axis]!, 0);
const subtract = (a: Vec3, b: Vec3): Vec3 => a.map((value, axis) => value - b[axis]!) as Vec3;
const normals: Vec3[] = [
  [-1, 0, 0],
  [1, 0, 0],
  [0, -1, 0],
  [0, 1, 0],
  [0, 0, -1],
  [0, 0, 1],
];

interface FaceHit {
  readonly anchor: FaceAnchor;
  readonly distance: number;
}

/** Intersects a real face using the same live transform that locates its attached items. */
const intersectFace = (anchor: FaceAnchor, ray: FurniturePickOptions): FaceHit | undefined => {
  const resolve = (point: Vec3) => facePosition({ ...anchor, point }, ray.entities, ray.blockSize, () => false);
  const axis = anchor.normal.findIndex((value) => value !== 0);
  const base = anchor.point.map((value, at) => (at === axis ? value : 0)) as Vec3;
  const surface = resolve(base);
  if (!surface) {
    return undefined;
  }
  const denominator = dot(ray.direction, surface.normal);
  if (denominator >= -1e-12) {
    return undefined;
  }
  const distance = dot(subtract(surface.point, ray.origin), surface.normal) / denominator;
  if (distance < 0 || distance > ray.maxDistance) {
    return undefined;
  }
  const result = { ...anchor, point: [...base] as Vec3 };
  const hit = ray.origin.map((value, at) => value + distance * ray.direction[at]!) as Vec3;
  for (let tangent = 0; tangent < 3; tangent++) {
    if (tangent === axis) {
      continue;
    }
    const corner: Vec3 = [...base];
    corner[tangent] = 1;
    const edge = subtract(resolve(corner)!.point, surface.point);
    const fraction = dot(subtract(hit, surface.point), edge) / dot(edge, edge);
    if (fraction < -1e-9 || fraction > 1 + 1e-9) {
      return undefined;
    }
    result.point[tangent] = Math.max(0, Math.min(1, fraction));
  }
  return { anchor: result, distance };
};

function* pieceFaces(entity: BlockEntity, ray: FurniturePickOptions): Generator<FaceAnchor> {
  const definition = ray.entities.defOf(entity);
  const parts: { part: 'body' | 'leaf'; count: number }[] = [
    { part: 'body', count: definition.shape?.length ?? 1 },
    ...(definition.door ? [{ part: 'leaf' as const, count: 1 }] : []),
  ];
  for (const { part, count } of parts) {
    for (let box = 0; box < count; box++) {
      for (const normal of normals) {
        const point = normal.map((value) => (value + 1) / 2) as Vec3;
        yield { kind: 'piece', uid: entity.uid, part, box, point, normal };
      }
    }
  }
}

const terrainFace = (ray: FurniturePickOptions): FaceHit | undefined => {
  const terrain = raycast(ray.origin, ray.direction, ray.maxDistance, ray.isSolid);
  if (!terrain?.normal.some((value) => value !== 0)) {
    return undefined;
  }
  const point = ray.origin.map((value, axis) =>
    Math.max(0, Math.min(1, value + terrain.distance * ray.direction[axis]! - terrain.block[axis]!)),
  ) as Vec3;
  const faceAxis = terrain.normal.findIndex((value) => value !== 0);
  point[faceAxis] = terrain.normal[faceAxis] === 1 ? 1 : 0;
  return {
    anchor: { kind: 'cell', cell: terrain.block, point, normal: terrain.normal },
    distance: terrain.distance,
  };
};

type FaceRay = FurniturePickOptions & { blockers: RayAt };

const faceObstructed = (ray: FaceRay, nearest: FaceHit): boolean => {
  const blocker = raycast(ray.origin, ray.direction, ray.maxDistance, ray.blockers);
  if (
    blocker &&
    blocker.distance < nearest.distance &&
    (nearest.anchor.kind !== 'piece' || ray.entities.at(...blocker.block)?.uid !== nearest.anchor.uid)
  ) {
    return true;
  }
  const obstruction = pickFurnitureHit(ray);
  return (
    obstruction !== undefined &&
    obstruction.distanceBlocks < nearest.distance &&
    (nearest.anchor.kind !== 'piece' || nearest.anchor.uid !== obstruction.entity.uid)
  );
};

/** Terrain cells and surviving piece boxes compete by actual surface distance, not broad piece bounds. */
export const pickFace = (ray: FaceRay): FaceAnchor | undefined => {
  let nearest = terrainFace(ray);
  const swing = doorSwing(ray.entities);
  const end = ray.origin.map((value, axis) => value + ray.maxDistance * ray.direction[axis]!) as Vec3;
  const low = ray.origin.map((value, axis) => Math.min(value, end[axis]!) - swing) as Vec3;
  const high = ray.origin.map((value, axis) => Math.max(value, end[axis]!) + swing) as Vec3;
  for (const entity of ray.entities.near(low, high)) {
    for (const face of pieceFaces(entity, ray)) {
      const hit = intersectFace(face, ray);
      if (hit && (!nearest || hit.distance < nearest.distance)) {
        nearest = hit;
      }
    }
  }
  if (!nearest) {
    return undefined;
  }
  return faceObstructed(ray, nearest) ? undefined : nearest.anchor;
};
