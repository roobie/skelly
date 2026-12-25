import type { Vec3 } from './coords.ts';
import type { Standing } from './hordeStanding.ts';
import type { ActorDef } from './schema.ts';
import { footprintReach, footprintsTouch, type SpawnFootprint, spawnFootprint } from './spawnClearance.ts';

export interface HordeKind {
  readonly type: ActorDef;
  readonly count: number;
}

/** How far past the spiral's inner ring a release looks for ground before it stops being choosy. */
const REACH_METRES = 24;

const OPEN_GROUND: Standing = { rise: () => 0, lifted: () => 0 };

/** The golden-angle spiral's points in metres, out to the reach, then from its start again with `lifting` set. */
function* spiralPoints(innerMetres: number, stepMetres: number) {
  for (const lifting of [false, true]) {
    for (let point = 0; ; point += 1) {
      const distance = innerMetres + stepMetres * Math.sqrt(point);
      if (!lifting && distance > innerMetres + REACH_METRES) {
        break;
      }
      const angle = point * Math.PI * (3 - Math.sqrt(5));
      yield { x: Math.cos(angle) * distance, z: Math.sin(angle) * distance, lifting };
    }
  }
}

/**
 * Member offsets, in blocks from the release centre, for every kind of one release, in the order the kinds are
 * given. All kinds share one golden-angle spiral at the widest `hordeSpacing` among them, so no two kinds stand in
 * the same spots. The largest bodies take the spiral first, ties in the given order, and a spiral point is skipped
 * while a member there could touch one already placed, so no two members of a release overlap however a fused mass
 * turns, or while the ground of `standing` can't hold it. A release still short of members at the reach starts again
 * from the middle and lifts them clear of whatever is there, so every member is placed and none inside anything. A
 * kind whose spacing already keeps its bodies apart never skips a point on open flat ground.
 */
export const hordeSpread = (
  kinds: readonly HordeKind[],
  blockSize: number,
  standing: Standing = OPEN_GROUND,
): Vec3[][] => {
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
  const points = spiralPoints(innerMetres, stepMetres);
  for (const kind of order) {
    const { type, count } = kinds[kind]!;
    while (offsets[kind]!.length < count) {
      const point = points.next().value!;
      const [x, z] = [point.x / blockSize, point.z / blockSize];
      const member = spawnFootprint(type, blockSize, x, z);
      if (placed.some((other) => footprintsTouch(member, other))) {
        continue;
      }
      const rise = (point.lifting ? standing.lifted : standing.rise)(type, x, z);
      if (rise === undefined) {
        continue;
      }
      placed.push(member);
      offsets[kind]!.push([x, rise, z]);
    }
  }
  return offsets;
};
