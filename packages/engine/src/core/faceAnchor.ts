import { type BlockEntities, type BlockEntity, isBodyDoor, panelFor } from './blockEntities.ts';
import type { FurnitureDef } from './content.ts';
import type { Vec3 } from './coords.ts';
import { rotatedPoint, rotationOf } from './orientation.ts';
import type { SolidAt } from './raycast.ts';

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

const hostCell = (point: Vec3, normal: Vec3): Vec3 =>
  point.map((part, axis) => Math.floor(part - normal[axis]! * 1e-6)) as Vec3;

const hasBodySurface = (definition: FurnitureDef): boolean =>
  !(
    definition.solid === false ||
    (definition.door && !isBodyDoor(definition)) ||
    definition.window ||
    definition.vehicle ||
    definition.corpse ||
    definition.stockAppearance
  );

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
    const local = anchor.point.map((part, axis) => panel.center[axis]! + (part - 0.5) * panel.size[axis]!) as Vec3;
    const point = rotateY(local, panel.rotationY).map((part, axis) => (part + panel.pivot[axis]!) / blockSize) as Vec3;
    const normal = rotateY(anchor.normal, panel.rotationY);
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
