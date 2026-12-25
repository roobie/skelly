import { horizontalDistance } from './actorMotion.ts';
import type { Vec3 } from './coords.ts';

/**
 * What the leg search reads of the world, a cell at a time. `footing` is what can hold a leg up: solid, and neither a
 * leg nor the rubble of one. A cell that is not loaded is `undefined`.
 */
export interface LegTerrain {
  readonly kind: (cell: Vec3) => 'leg' | 'footing' | 'other' | undefined;
  /** The damage the cell retains from blows. */
  readonly damage: (cell: Vec3) => number;
}

/** How far below a noticed place a leg's foot is looked for, which clears a player on the roof of the guard tower. */
const SEARCH_DEPTH_METRES = 8;

/**
 * A leg stands where its column meets footing, so what is left hanging above a broken leg is none. A leg whose cells
 * are not loaded is taken to stand, since nothing can be known to have felled it.
 */
export const legStands = (terrain: LegTerrain, [x, y, z]: Vec3): boolean => {
  const foot = terrain.kind([x, y, z]);
  const below = terrain.kind([x, y - 1, z]);
  return foot === undefined || below === undefined || (foot === 'leg' && below === 'footing');
};

const foundAt = (terrain: LegTerrain, cell: Vec3): boolean =>
  terrain.kind(cell) === 'leg' && terrain.kind([cell[0], cell[1] - 1, cell[2]]) === 'footing';

/** How far to the side of a leg's middle a place is, in metres. */
export const metresBeside = (leg: Vec3, place: Vec3, blockSize: number): number =>
  horizontalDistance([leg[0] + 0.5, leg[1], leg[2] + 0.5], place) * blockSize;

/** The standing legs, by their lowest cells, within `metres` sideways of a place at or below it. */
export const legsNear = (
  terrain: LegTerrain,
  place: Vec3,
  { metres, blockSize }: { metres: number; blockSize: number },
): Vec3[] => {
  const radius = metres / blockSize;
  const top = Math.floor(place[1]);
  const bottom = top - Math.ceil(SEARCH_DEPTH_METRES / blockSize);
  const legs: Vec3[] = [];
  for (let x = Math.floor(place[0] - radius); x <= Math.floor(place[0] + radius); x++) {
    for (let z = Math.floor(place[2] - radius); z <= Math.floor(place[2] + radius); z++) {
      if (metresBeside([x, top, z], place, blockSize) > metres) {
        continue;
      }
      for (let y = top; y >= bottom; y--) {
        if (foundAt(terrain, [x, y, z])) {
          legs.push([x, y, z]);
          break;
        }
      }
    }
  }
  return legs;
};

/**
 * The standing legs of the tower a leg belongs to: every one within `metres` of it along each axis, at its foot's
 * height. The cell need not stand any more, so the rest of a tower is found from a leg that has fallen.
 */
export const towerLegs = (
  terrain: LegTerrain,
  [x, y, z]: Vec3,
  { metres, blockSize }: { metres: number; blockSize: number },
): Vec3[] => {
  const span = Math.floor(metres / blockSize);
  const legs: Vec3[] = [];
  for (let dx = -span; dx <= span; dx++) {
    for (let dz = -span; dz <= span; dz++) {
      if (foundAt(terrain, [x + dx, y, z + dz])) {
        legs.push([x + dx, y, z + dz]);
      }
    }
  }
  return legs;
};

/** The height a leg's column reaches, above its highest cell. */
export const legTop = (terrain: LegTerrain, [x, y, z]: Vec3): number => {
  let top = y;
  while (terrain.kind([x, top, z]) === 'leg') {
    top += 1;
  }
  return top;
};

/** The leg to strike: the most damaged, then the first by world coordinates, so every horde picks the same one. */
export const pickLeg = (terrain: LegTerrain, legs: readonly Vec3[]): Vec3 | undefined =>
  [...legs].sort((a, b) => terrain.damage(b) - terrain.damage(a) || a[0] - b[0] || a[2] - b[2])[0];
