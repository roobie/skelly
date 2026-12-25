import { type TerrainFloorAt, terrainStance } from './actorMotion.ts';
import type { Vec3 } from './coords.ts';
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
  const bodyOf = (type: ActorDef): SpawnBodyDimensions => {
    const { halfWidth, halfDepth = halfWidth, height } = actorBodyDimensions(type, blockSize);
    // A fused mass turns to face the centre, so either half extent may lie along either axis.
    const half = Math.max(halfWidth, halfDepth);
    return { halfWidth: half, height };
  };
  /** The ground's level under a body, keeping the centre's own height over it, such as a storey's. */
  const levelAt = (x: number, z: number, { halfWidth }: SpawnBodyDimensions): number =>
    floor ? center[1] + terrainStance(x, z, floor, { halfWidth, halfDepth: halfWidth }) - centerFloor : center[1];
  const overlaps = (position: Vec3, dimensions: SpawnBodyDimensions): boolean =>
    spawnOverlappingSolidBlock(position, dimensions, ground.isSolid) !== undefined;
  const drowned = (pos: Vec3): boolean => {
    const water = ground.liquid && waterAtFeet({ pos }, ground.liquid);
    return water !== undefined && deepWater(water.depth);
  };
  const holds = (position: Vec3, dimensions: SpawnBodyDimensions): boolean =>
    !(overlaps(position, dimensions) || drowned(position)) &&
    overlaps([position[0], position[1] - 1, position[2]], { ...dimensions, height: 1 });

  return {
    rise: (type, x, z) => {
      const dimensions = bodyOf(type);
      const [px, pz] = [center[0] + x, center[2] + z];
      const level = levelAt(px, pz, dimensions);
      const feet = [level, level + STEP_BLOCKS, level - STEP_BLOCKS].find((y) => holds([px, y, pz], dimensions));
      return feet === undefined ? undefined : feet - center[1];
    },
    lifted: (type, x, z) => {
      const dimensions = bodyOf(type);
      const [px, pz] = [center[0] + x, center[2] + z];
      let feet = levelAt(px, pz, dimensions);
      while (overlaps([px, feet, pz], dimensions)) {
        feet += 1;
      }
      return feet - center[1];
    },
  };
};
