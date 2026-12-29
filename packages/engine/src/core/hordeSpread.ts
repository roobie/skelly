import { type TerrainFloorAt, terrainFloorOf, terrainStance } from './actorMotion.ts';
import type { Vec3 } from './coords.ts';
import type { ActorDef } from './schema.ts';
import {
  actorBodyDimensions,
  footprintReach,
  footprintsTouch,
  type SpawnFootprint,
  spawnFootprint,
} from './spawnClearance.ts';

export interface HordeKind {
  readonly type: ActorDef;
  readonly count: number;
}

/**
 * Member offsets, in blocks from the release centre, for every kind of one release, in the order the kinds are
 * given. All kinds share one golden-angle spiral at the widest `hordeSpacing` among them, so no two kinds stand in
 * the same spots. The largest bodies take the spiral first, ties in the given order, and a spiral point is skipped
 * while a member there could touch one already placed, so no two members of a release overlap however a fused mass
 * turns. A kind whose spacing already keeps its bodies apart never skips a point.
 */
export const hordeSpread = (kinds: readonly HordeKind[], blockSize: number): Vec3[][] => {
  let innerMetres = 0;
  let stepMetres = 0;
  for (const { type } of kinds) {
    if (!type.agent) {
      throw new Error(`Actor type ${type.id} cannot join a horde`);
    }
    innerMetres = Math.max(innerMetres, type.agent.hordeSpacing.innerMetres);
    stepMetres = Math.max(stepMetres, type.agent.hordeSpacing.stepMetres);
  }
  const sizes = kinds.map(({ type }) => footprintReach(spawnFootprint(type, blockSize, 0, 0)));
  const order = kinds.map((_, index) => index).sort((left, right) => sizes[right]! - sizes[left]! || left - right);
  const placed: SpawnFootprint[] = [];
  const offsets: Vec3[][] = kinds.map(() => []);
  let point = 0;
  for (const kind of order) {
    while (offsets[kind]!.length < kinds[kind]!.count) {
      const angle = point * Math.PI * (3 - Math.sqrt(5));
      const distanceMetres = innerMetres + stepMetres * Math.sqrt(point);
      point += 1;
      const x = (Math.cos(angle) * distanceMetres) / blockSize;
      const z = (Math.sin(angle) * distanceMetres) / blockSize;
      const member = spawnFootprint(kinds[kind]!.type, blockSize, x, z);
      if (placed.some((other) => footprintsTouch(member, other))) {
        continue;
      }
      placed.push(member);
      offsets[kind]!.push([x, 0, z]);
    }
  }
  return offsets;
};

/**
 * Where each member of a release is placed, in blocks: at its offset from the centre, over the generator's floor under
 * its body, keeping the centre's height over its own, such as a storey's. It reads no blocks, so it can't follow what
 * is loaded. The game places hordes by this and the clearance checks ask it, so both stand a member in one place.
 */
export const hordeStance = (
  type: ActorDef,
  center: Readonly<Vec3>,
  offsets: readonly Vec3[],
  { blockSize, terrainFloor }: { blockSize: number; terrainFloor?: TerrainFloorAt | undefined },
): Vec3[] => {
  const { halfWidth, halfDepth = halfWidth } = actorBodyDimensions(type, blockSize);
  return offsets.map(([dx, , dz]) => {
    const [x, z] = [center[0] + dx, center[2] + dz];
    if (!terrainFloor) {
      return [x, center[1], z];
    }
    const rise =
      terrainStance(x, z, terrainFloor, { halfWidth, halfDepth }) -
      Math.round(terrainFloor(Math.floor(center[0]), Math.floor(center[2])));
    return [x, center[1] + rise, z];
  });
};

/**
 * Where the game stands the members of a horde a site starts, in blocks, over ground in metres. A type that can join
 * none has its own issue, and is taken to stand at the centre.
 */
export const startingHordeStance = (
  type: ActorDef | undefined,
  { pos, members }: { readonly pos: Readonly<Vec3>; readonly members: number },
  { blockSize, groundAt }: { blockSize: number; groundAt?: ((xm: number, zm: number) => number) | undefined },
): Vec3[] =>
  type?.agent
    ? hordeStance(type, pos, hordeSpread([{ type, count: members }], blockSize)[0]!, {
        blockSize,
        terrainFloor: groundAt && terrainFloorOf(groundAt, blockSize),
      })
    : [[...pos]];
