import type { FurnitureDef } from '@skelly/engine/content';
import { BoxGeometry, type BufferGeometry, Color, LatheGeometry, Vector2 } from 'three';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { coloured, mergedDetail } from './furnitureDetail.ts';

type Look = NonNullable<NonNullable<FurnitureDef['power']>['instruments']>;
export type TurretLook = Extract<Look, { kind: 'turret' }>;
type Part = TurretLook['head'][number];
type Turned = Extract<Part, { axis: unknown }>;

/** Between a dome's facets, which should look round, and a rim, which should look cut. */
const CREASE_RADIANS = 0.6;

const turned = ({ axis, outline, sides }: Turned): BufferGeometry => {
  const lathe = new LatheGeometry(
    outline.map(({ at, radius }) => new Vector2(radius, at)),
    sides,
  );
  const geometry = toCreasedNormals(lathe, CREASE_RADIANS);
  lathe.dispose();
  // A lathe turns about +Y; its places run to the piece's right along x and out of its front, -Z, along z.
  if (axis === 'x') {
    geometry.rotateZ(-Math.PI / 2);
  } else if (axis === 'z') {
    geometry.rotateX(-Math.PI / 2);
  }
  return geometry;
};

/** A turret's parts that move together, as one coloured geometry. */
export const turretPartsGeometry = (parts: readonly Part[]): BufferGeometry =>
  mergedDetail(
    parts.map((part) =>
      coloured(
        ('axis' in part ? turned(part) : new BoxGeometry(...part.size).toNonIndexed()).translate(...part.position),
        new Color(part.color),
      ),
    ),
  );
