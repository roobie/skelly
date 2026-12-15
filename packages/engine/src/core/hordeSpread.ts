import type { Vec3 } from './coords.ts';
import type { ActorDef } from './schema.ts';
import { footprintReach, footprintsTouch, type SpawnFootprint, spawnFootprint } from './spawnClearance.ts';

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
