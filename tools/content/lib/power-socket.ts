import type { Vec3 } from './map-types.ts';
import look from './power-socket.json' with { type: 'json' };

// One look for every power cable socket, so a player learns it once; see `tools/jsonnet/lib/power-socket.libsonnet`,
// which this mirrors, for why the casing is set back from it.

type Face = '+x' | '-x' | '+y' | '-y' | '+z' | '-z';

const FACES: Record<Face, { axis: 0 | 1 | 2; sign: 1 | -1; lateral: [number, number]; turn?: Vec3 }> = {
  '+x': { axis: 0, sign: 1, lateral: [2, 1], turn: [0, 90, 0] },
  '-x': { axis: 0, sign: -1, lateral: [2, 1], turn: [0, -90, 0] },
  '+y': { axis: 1, sign: 1, lateral: [0, 2], turn: [-90, 0, 0] },
  '-y': { axis: 1, sign: -1, lateral: [0, 2], turn: [90, 0, 0] },
  '+z': { axis: 2, sign: 1, lateral: [0, 1] },
  '-z': { axis: 2, sign: -1, lateral: [0, 1], turn: [0, 180, 0] },
};

/**
 * A socket centred at `at`, a point on the casing face in the piece's cell coordinates, its plug leaving along `face`.
 * `scale` shrinks the whole socket for a piece too small for the standard one.
 */
export const mountSocket = (at: Vec3, face: Face, scale = 1) => {
  const { axis: out, sign, lateral, turn } = FACES[face];
  // A box `width` by `height` across the face, shifted `offset` along its first lateral axis, from `near` to `far` out
  // of the face.
  const slab = (width: number, height: number, near: number, far: number, offset = 0) => {
    const across = [width, height];
    const shift = [offset, 0];
    const k = (axis: number) => lateral.indexOf(axis);
    const along = (axis: number) =>
      axis === out
        ? sign > 0
          ? at[axis]! + near * scale
          : at[axis]! - far * scale
        : at[axis]! + (shift[k(axis)]! - across[k(axis)]! / 2) * scale;
    return {
      position: [0, 1, 2].map(along) as Vec3,
      size: [0, 1, 2].map((axis) => (axis === out ? far - near : across[k(axis)]!) * scale) as Vec3,
    };
  };
  const plateTop = look.plate.depth;
  const insertTop = plateTop + look.insert.depth;
  const pick = slab(look.pick.width, look.pick.width, -look.pick.inside, look.pick.outside);
  return {
    position: pick.position.map((value, axis) => value + pick.size[axis]! / 2 - 0.5) as Vec3,
    ...(turn ? { orientationDegrees: turn } : {}),
    pickSize: pick.size,
    shape: [
      { ...slab(look.plate.width, look.plate.width, 0, plateTop), color: look.plate.color },
      { ...slab(look.insert.width, look.insert.width, plateTop, insertTop), color: look.insert.color },
      ...[-1, 1].map((side) => ({
        ...slab(look.pin.width, look.pin.height, insertTop, insertTop + look.pin.depth, (side * look.pin.spacing) / 2),
        color: look.pin.color,
      })),
    ],
  };
};
