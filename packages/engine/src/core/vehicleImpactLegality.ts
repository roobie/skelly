import { type ConvexPiece, convexPiece, sweepBox } from './convexQuery.ts';
import type { Vec3 } from './coords.ts';
import { type Body, type PhysicsParams, stepBody } from './physics.ts';
import type { SolidAt } from './raycast.ts';

/** A box of a moving build in the world, in metres, turned by a unit quaternion. */
export interface OrientedBox {
  readonly centre: Readonly<Vec3>;
  readonly half: Readonly<Vec3>;
  /** The turn as x, y, z, w. */
  readonly rotation: readonly [number, number, number, number];
}

/** Each face's corners, counter-clockwise from outside; a corner's index is its sign bits on x, y and z. */
const CUBE_FACES: readonly (readonly number[])[] = [
  [1, 3, 7, 5],
  [0, 4, 6, 2],
  [2, 6, 7, 3],
  [0, 1, 5, 4],
  [4, 5, 7, 6],
  [0, 2, 3, 1],
];

/** `vector` turned by the unit quaternion, in exactly rounded arithmetic only. */
const turn = ([qx, qy, qz, qw]: OrientedBox['rotation'], [x, y, z]: Readonly<Vec3>): Vec3 => {
  const tx = 2 * (qy * z - qz * y);
  const ty = 2 * (qz * x - qx * z);
  const tz = 2 * (qx * y - qy * x);
  return [x + qw * tx + (qy * tz - qz * ty), y + qw * ty + (qz * tx - qx * tz), z + qw * tz + (qx * ty - qy * tx)];
};

/** A build's box as a convex piece in the world, which the engine's exact queries take. */
export const orientedPiece = ({ centre, half, rotation }: OrientedBox): ConvexPiece =>
  convexPiece({
    vertices: Array.from({ length: 8 }, (_, corner): Vec3 => {
      const local: Vec3 = [
        corner & 1 ? half[0] : -half[0],
        corner & 2 ? half[1] : -half[1],
        corner & 4 ? half[2] : -half[2],
      ];
      const [x, y, z] = turn(rotation, local);
      return [centre[0] + x, centre[1] + y, centre[2] + z];
    }),
    faces: CUBE_FACES,
  });

/** What an advance of a participant's body is held to: the terrain and bodies the engine knows, and frozen builds. */
export interface LegalityContext {
  readonly isSolid: SolidAt;
  readonly params: PhysicsParams;
  readonly blockSize: number;
  /** The exact geometry of a build the fallback froze this step, which blocks engine motion like any standing build. */
  readonly frozen: readonly ConvexPiece[];
}

/** Where an advance ended up, and whether it ended where it was asked to. */
export interface Advance {
  /** The body's base centre in blocks. */
  readonly place: Vec3;
  readonly legal: boolean;
}

/** Closer than this, in blocks, an accepted place and the asked-for one are the same place. */
const SAME_PLACE = 1e-6;

const boxOf = (body: Body, blockSize: number) => ({
  centre: [body.pos[0] * blockSize, (body.pos[1] + body.height / 2) * blockSize, body.pos[2] * blockSize] as Vec3,
  half: [
    body.halfWidth * blockSize,
    (body.height / 2) * blockSize,
    (body.halfDepth ?? body.halfWidth) * blockSize,
  ] as Vec3,
  yaw: 0,
});

/**
 * Walks a copy of `body` through `displacement`, in blocks, under the engine's own sweep: step-ups, slopes and standing
 * builds, and the exact geometry of frozen builds. The body itself is not moved. `legal` is whether the engine allowed
 * the whole displacement, which is how a solved path is checked: the solver may push a body where the engine will not
 * let it stand.
 */
export const legalAdvance = (
  body: Body,
  displacement: Readonly<Vec3>,
  { isSolid, params, blockSize, frozen }: LegalityContext,
): Advance => {
  let share = 1;
  const box = boxOf(body, blockSize);
  const metres: Vec3 = [displacement[0] * blockSize, displacement[1] * blockSize, displacement[2] * blockSize];
  for (const piece of frozen) {
    const outcome = sweepBox(box, metres, piece);
    if (outcome.kind === 'hit') {
      share = Math.min(share, outcome.fraction);
    } else if (outcome.kind === 'penetrating') {
      share = 0;
    }
  }
  const walker: Body = {
    ...body,
    pos: [...body.pos],
    vel: [displacement[0] * share, displacement[1] * share, displacement[2] * share],
  };
  stepBody(walker, 1, isSolid, { ...params, gravity: 0 });
  const place: Vec3 = [...walker.pos];
  const asked = [body.pos[0] + displacement[0], body.pos[1] + displacement[1], body.pos[2] + displacement[2]];
  const miss = Math.max(...place.map((value, axis) => Math.abs(value - asked[axis]!)));
  return { place, legal: miss <= SAME_PLACE };
};
