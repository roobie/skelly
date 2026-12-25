import { type TerrainFloorAt, terrainStance } from './actorMotion.ts';
import type { CanonicalTerrain } from './canonicalTerrain.ts';
import { toChunk, type Vec3 } from './coords.ts';
import type { SolidAt } from './raycast.ts';
import type { ActorDef } from './schema.ts';
import { actorBodyDimensions, type SpawnBodyDimensions, spawnOverlappingSolidBlock } from './spawnClearance.ts';
import { deepWater, type LiquidAt, waterAtFeet } from './water.ts';

/**
 * The blocks a release is stood on. They must read the same whether or not a column is loaded, or where a wave
 * stands would follow the loading; see `packages/deadvox/docs/decisions/0008-deterministic-world.md`, "Decision".
 */
export interface SpawnGround {
  readonly isSolid: SolidAt;
  readonly liquid?: LiquidAt | undefined;
}

/**
 * Generates the columns round each release's centre ahead of it. A wave fires far from the player, where nothing has
 * generated them, and generating them as it fires would stall that frame.
 */
export const warmReleaseGround = (terrain: CanonicalTerrain, centers: readonly Readonly<Vec3>[]): void => {
  const { minCy } = terrain.terrain.scale;
  for (const [x, , z] of centers) {
    for (let dx = -WARM_COLUMNS; dx <= WARM_COLUMNS; dx += 1) {
      for (let dz = -WARM_COLUMNS; dz <= WARM_COLUMNS; dz += 1) {
        terrain.getChunk(toChunk(Math.floor(x)) + dx, minCy, toChunk(Math.floor(z)) + dz);
      }
    }
  }
};

/** Columns each way from a centre's own, which holds a wave's usual spread. */
const WARM_COLUMNS = 1;

/** A block over or under the ground's own level: what a member can still climb, or step back up from. */
const STEP_BLOCKS = 1;

/** Where the members of one release can stand, as heights over its centre in blocks. */
export interface Standing {
  /** The member's height at this spot, or undefined where the ground can't hold its body. */
  rise: (type: ActorDef, x: number, z: number) => number | undefined;
  /** The first height at or over the ground where the body is inside nothing, for a release with no spot to stand. */
  lifted: (type: ActorDef, x: number, z: number) => number;
}

export const hordeStanding = (
  center: Readonly<Vec3>,
  ground: SpawnGround,
  { floor, blockSize }: { floor?: TerrainFloorAt | undefined; blockSize: number },
): Standing => {
  const centerFloor = floor ? Math.round(floor(Math.floor(center[0]), Math.floor(center[2]))) : 0;
  /** The box a body rests on, and the room it takes however it turns to face. */
  const bodyOf = (type: ActorDef) => {
    const { halfWidth, halfDepth = halfWidth, height } = actorBodyDimensions(type, blockSize);
    const half = Math.max(halfWidth, halfDepth);
    return { box: { halfWidth, halfDepth, height }, room: { halfWidth: half, height } };
  };
  /** The ground's level under a body, keeping the centre's own height over it, such as a storey's. */
  const levelAt = (x: number, z: number, box: Required<SpawnBodyDimensions>): number =>
    floor ? center[1] + terrainStance(x, z, floor, box) - centerFloor : center[1];
  const overlaps = (position: Vec3, dimensions: SpawnBodyDimensions): boolean =>
    spawnOverlappingSolidBlock(position, dimensions, ground.isSolid) !== undefined;
  const drowned = (pos: Vec3): boolean => {
    const water = ground.liquid && waterAtFeet({ pos }, ground.liquid);
    return water !== undefined && deepWater(water.depth);
  };
  const holds = (position: Vec3, { box, room }: ReturnType<typeof bodyOf>): boolean =>
    !(overlaps(position, room) || drowned(position)) &&
    overlaps([position[0], position[1] - 1, position[2]], { ...box, height: 1 });

  return {
    rise: (type, x, z) => {
      const body = bodyOf(type);
      const [px, pz] = [center[0] + x, center[2] + z];
      const level = levelAt(px, pz, body.box);
      const feet = [level, level + STEP_BLOCKS, level - STEP_BLOCKS].find((y) => holds([px, y, pz], body));
      return feet === undefined ? undefined : feet - center[1];
    },
    lifted: (type, x, z) => {
      const { box, room } = bodyOf(type);
      const [px, pz] = [center[0] + x, center[2] + z];
      let feet = levelAt(px, pz, box);
      while (overlaps([px, feet, pz], room)) {
        feet += 1;
      }
      return feet - center[1];
    },
  };
};
