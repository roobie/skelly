import { type BlockEntities, type BlockEntity, isBodyDoor, panelFor } from './blockEntities.ts';
import type { FurnitureDef } from './content.ts';
import type { Vec3 } from './coords.ts';
import { doorSwing } from './furniturePick.ts';
import { rotatedPoint, rotationOf } from './orientation.ts';
import type { SolidAt } from './raycast.ts';
import type { Facing } from './templates.ts';

/** Coordinates on the named box are fractions of its extent, not a cached world position. */
export type FaceAnchor =
  | { kind: 'cell'; cell: Vec3; point: Vec3; normal: Vec3 }
  | { kind: 'piece'; uid: number; part: 'body' | 'leaf'; box: number; point: Vec3; normal: Vec3 };

export type FaceSupportLoss = { kind: 'cell'; cell: Vec3 } | { kind: 'piece'; uid: number; part?: 'leaf' };

export interface FacePosition {
  readonly point: Vec3;
  readonly normal: Vec3;
  readonly cell: Vec3;
  readonly piece?: BlockEntity;
}

const vector = (value: unknown): value is Vec3 =>
  Array.isArray(value) &&
  value.length === 3 &&
  value.every((part) => typeof part === 'number' && Number.isFinite(part));

export const validFaceAnchor = (value: unknown): value is FaceAnchor => {
  if (!(value && typeof value === 'object')) {
    return false;
  }
  const anchor = value as FaceAnchor;
  if (!(vector(anchor.point) && vector(anchor.normal))) {
    return false;
  }
  const axis = anchor.normal.findIndex((part) => Math.abs(part) === 1);
  if (
    axis < 0 ||
    anchor.normal.some((part, at) => at !== axis && part !== 0) ||
    anchor.point.some((part) => part < 0 || part > 1) ||
    anchor.point[axis] !== (anchor.normal[axis] === 1 ? 1 : 0)
  ) {
    return false;
  }
  return anchor.kind === 'cell'
    ? vector(anchor.cell) && anchor.cell.every(Number.isSafeInteger)
    : anchor.kind === 'piece' &&
        Number.isSafeInteger(anchor.uid) &&
        anchor.uid > 0 &&
        (anchor.part === 'body' || anchor.part === 'leaf') &&
        Number.isSafeInteger(anchor.box) &&
        anchor.box >= 0;
};

const rotateY = ([x, y, z]: Vec3, angle: number): Vec3 => [
  Math.cos(angle) * x + Math.sin(angle) * z,
  y,
  -Math.sin(angle) * x + Math.cos(angle) * z,
];

const HATCH_FROM_HINGE: Record<Facing, Vec3> = { n: [0, 0, 1], s: [0, 0, -1], e: [-1, 0, 0], w: [1, 0, 0] };
const UP: Vec3 = [0, 1, 0];
const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const cross = (a: Vec3, b: Vec3): Vec3 => [
  a[1] * b[2] - a[2] * b[1],
  a[2] * b[0] - a[0] * b[2],
  a[0] * b[1] - a[1] * b[0],
];

/**
 * A hatch's leaf anchor is fixed to the shut panel. Opening stands the panel up on its hinge edge, so each vector
 * keeps its hinge-relative parts: away from the hinge turns to up, and the through axis turns with it.
 */
const hatchOpening = (facing: Facing, shut: Vec3): Vec3 => {
  const fromHinge = HATCH_FROM_HINGE[facing];
  const along: Vec3 = facing === 'n' || facing === 's' ? [1, 0, 0] : [0, 0, 1];
  const shutThrough = cross(fromHinge, along);
  const openThrough = cross(UP, along);
  const [away, side, through] = [dot(shut, fromHinge), dot(shut, along), dot(shut, shutThrough)];
  return [0, 1, 2].map((axis) => away * UP[axis]! + side * along[axis]! + through * openThrough[axis]!) as Vec3;
};

/** The leaf-local point and normal, before the panel's turn about Y and its pivot. */
const leafLocal = (
  anchor: FaceAnchor,
  piece: BlockEntity,
  definition: FurnitureDef,
  blockSize: number,
): { local: Vec3; normal: Vec3 } => {
  const panel = panelFor(piece, definition, blockSize);
  const hatchOpen = definition.door?.hatch === true && piece.open === true;
  const frame = hatchOpen ? panelFor({ ...piece, open: false }, definition, blockSize) : panel;
  const local = anchor.point.map((part, axis) => frame.center[axis]! + (part - 0.5) * frame.size[axis]!) as Vec3;
  if (!hatchOpen) {
    return { local, normal: [...anchor.normal] };
  }
  const turned = hatchOpening(piece.facing, local.map((part, axis) => part - frame.center[axis]!) as Vec3);
  return {
    local: turned.map((part, axis) => part + panel.center[axis]!) as Vec3,
    normal: hatchOpening(piece.facing, anchor.normal),
  };
};

const hostCell = (point: Vec3, normal: Vec3): Vec3 =>
  point.map((part, axis) => Math.floor(part - normal[axis]! * 1e-6)) as Vec3;

const hasBodySurface = (definition: FurnitureDef): boolean =>
  !(
    (definition.solid === false && !definition.shape) ||
    (definition.door && !isBodyDoor(definition)) ||
    definition.window ||
    definition.vehicle ||
    definition.corpse ||
    (definition.stockAppearance && !definition.shape)
  );

/**
 * A mounted model's axes in the world: its +y out along the face normal and, on a wall, its +x level, so a charge sits
 * the same way up on every side of a host. Drawing and picking both place a mounted model's bounds by these.
 */
export const mountedAxes = (normal: Vec3): readonly [Vec3, Vec3, Vec3] => {
  const [x, y, z] = normal;
  // Up crossed with the normal: level along the face, or undefined on a floor or ceiling.
  const length = Math.hypot(z, x);
  const level: Vec3 = length < 1e-3 ? [1, 0, 0] : [z / length, 0, -x / length];
  const across: Vec3 = [level[1] * z - level[2] * y, level[2] * x - level[0] * z, level[0] * y - level[1] * x];
  return [level, normal, across];
};

/** Resolves only surviving solid surfaces, using the same body boxes and leaf pose as drawing and picking. */
export const facePosition = (
  anchor: FaceAnchor,
  entities: BlockEntities,
  blockSize: number,
  isTerrain: SolidAt,
): FacePosition | undefined => {
  if (!validFaceAnchor(anchor)) {
    return undefined;
  }
  if (anchor.kind === 'cell') {
    return isTerrain(...anchor.cell)
      ? {
          point: anchor.cell.map((part, axis) => part + anchor.point[axis]!) as Vec3,
          normal: [...anchor.normal],
          cell: [...anchor.cell],
        }
      : undefined;
  }
  const piece = entities.byUid(anchor.uid);
  if (!(piece && entities.stands(piece))) {
    return undefined;
  }
  const definition = entities.defOf(piece);
  if (anchor.part === 'leaf') {
    if (!definition.door || piece.broken || anchor.box !== 0) {
      return undefined;
    }
    const panel = panelFor(piece, definition, blockSize);
    const leaf = leafLocal(anchor, piece, definition, blockSize);
    const point = rotateY(leaf.local, panel.rotationY).map(
      (part, axis) => (part + panel.pivot[axis]!) / blockSize,
    ) as Vec3;
    const normal = rotateY(leaf.normal, panel.rotationY);
    return { point, normal, cell: hostCell(point, normal), piece };
  }
  if (!hasBodySurface(definition)) {
    return undefined;
  }
  const boxes = definition.shape ?? [{ position: [0, 0, 0], size: definition.size }];
  const box = boxes[anchor.box];
  if (!box || (definition.door && !definition.shape)) {
    return undefined;
  }
  const local = anchor.point.map((part, axis) => box.position[axis]! + part * box.size[axis]!) as Vec3;
  const rotation = rotationOf(piece);
  const point = rotatedPoint(local, definition.size, rotation).map((part, axis) => part + piece.pos[axis]!) as Vec3;
  const normal = [0, 1, 2].map((axis) =>
    rotation.reduce((sum, basis, own) => sum + basis[axis]! * anchor.normal[own]!, 0),
  ) as Vec3;
  return { point, normal, cell: hostCell(point, normal), piece };
};

const pieceOverlapsCell = (piece: BlockEntity, cell: Vec3, entities: BlockEntities, blockSize: number): boolean => {
  const definition = entities.defOf(piece);
  const parts: { part: 'body' | 'leaf'; count: number }[] = [
    { part: 'body', count: definition.shape?.length ?? 1 },
    ...(definition.door ? [{ part: 'leaf' as const, count: 1 }] : []),
  ];
  return parts.some(({ part, count }) =>
    Array.from({ length: count }, (_, box) => box).some((box) => {
      const base = { kind: 'piece' as const, uid: piece.uid, part, box };
      const low = facePosition({ ...base, point: [0, 0, 0], normal: [-1, 0, 0] }, entities, blockSize, () => false);
      const high = facePosition({ ...base, point: [1, 1, 1], normal: [1, 0, 0] }, entities, blockSize, () => false);
      // Body poses and door panels use signed quarter turns, so opposite corners bound the solid box exactly.
      return (
        low !== undefined &&
        high !== undefined &&
        cell.every(
          (value, axis) =>
            Math.min(low.point[axis]!, high.point[axis]!) < value + 1 - 1e-9 &&
            Math.max(low.point[axis]!, high.point[axis]!) > value + 1e-9,
        )
      );
    }),
  );
};

/** Broad-phase bounds find candidates; only a surviving solid part can receive a face-neighbour contact. */
export const solidPiecesInCell = (cell: Vec3, entities: BlockEntities, blockSize: number): BlockEntity[] => {
  const swing = doorSwing(entities);
  return entities
    .near(cell.map((value) => value - swing) as Vec3, cell.map((value) => value + 1 + swing) as Vec3)
    .filter((piece) => pieceOverlapsCell(piece, cell, entities, blockSize));
};
