import type { Vec3 } from './coords.ts';
import type { ActorDef } from './schema.ts';
import { actorBodyDimensions } from './spawnClearance.ts';

export interface HordeKind {
  readonly type: ActorDef;
  readonly count: number;
}

/** One placed or candidate member's footprint, in blocks about its centre. */
interface Footprint {
  readonly x: number;
  readonly z: number;
  readonly halfWidth: number;
  readonly halfDepth: number;
  /** A fused mass collides as its own shape turned to its facing; every other body collides as an unturned box. */
  readonly turned: boolean;
}

/** How far a turned body can reach from its centre: its box's half diagonal, whichever way it faces. */
const reach = ({ halfWidth, halfDepth }: Footprint): number => Math.hypot(halfWidth, halfDepth);

/**
 * Whether two members could touch, judged as they collide (`src/core/physics.ts`, `overlapsBody`): two unturned
 * bodies as boxes, a turned one by its reach against the other's box, and two turned ones by their reaches.
 */
const touches = (one: Footprint, other: Footprint): boolean => {
  if (one.turned && other.turned) {
    return Math.hypot(one.x - other.x, one.z - other.z) < reach(one) + reach(other);
  }
  if (one.turned || other.turned) {
    const [circle, box] = one.turned ? [one, other] : [other, one];
    const nearestX = Math.min(Math.max(circle.x, box.x - box.halfWidth), box.x + box.halfWidth);
    const nearestZ = Math.min(Math.max(circle.z, box.z - box.halfDepth), box.z + box.halfDepth);
    return Math.hypot(circle.x - nearestX, circle.z - nearestZ) < reach(circle);
  }
  return (
    Math.abs(one.x - other.x) < one.halfWidth + other.halfWidth &&
    Math.abs(one.z - other.z) < one.halfDepth + other.halfDepth
  );
};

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
  const bodies = kinds.map(({ type }) => {
    const { halfWidth, halfDepth } = actorBodyDimensions(type, blockSize);
    return { halfWidth, halfDepth: halfDepth ?? halfWidth, turned: type.model === 'fused-mass' };
  });
  const sizes = bodies.map((body) => reach({ ...body, x: 0, z: 0 }));
  const order = kinds.map((_, index) => index).sort((left, right) => sizes[right]! - sizes[left]! || left - right);
  const placed: Footprint[] = [];
  const offsets: Vec3[][] = kinds.map(() => []);
  let point = 0;
  for (const kind of order) {
    while (offsets[kind]!.length < kinds[kind]!.count) {
      const angle = point * Math.PI * (3 - Math.sqrt(5));
      const distanceMetres = innerMetres + stepMetres * Math.sqrt(point);
      point += 1;
      const x = (Math.cos(angle) * distanceMetres) / blockSize;
      const z = (Math.sin(angle) * distanceMetres) / blockSize;
      const member = { ...bodies[kind]!, x, z };
      if (placed.some((other) => touches(member, other))) {
        continue;
      }
      placed.push(member);
      offsets[kind]!.push([x, 0, z]);
    }
  }
  return offsets;
};
