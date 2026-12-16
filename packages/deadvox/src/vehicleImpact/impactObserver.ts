import type { ContactPush, PairObservation } from '@skelly/engine/vehicles';
import type { ImpactCollider, ImpactManifold, ImpactWorld } from './groups.ts';
import type { ImpactBuilds } from './impactBuilds.ts';

type Vec3 = readonly [number, number, number];

/** A body's linear velocity at the start of the step, before the solve, in metres a second. */
export interface Motion {
  readonly velocity: Vec3;
}

/** One contact of the participant's proxy as the solve left it. */
interface Contact {
  readonly other: ImpactCollider;
  readonly normal: Vec3;
  readonly impulse: number;
  readonly point: Vec3;
}

/** What one step read of one participant's proxy: the pairs with builds, and every push for compression. */
export interface Reading {
  readonly pairs: PairObservation[];
  readonly pushes: ContactPush[];
}

const dot = (a: Vec3, b: Vec3): number => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const vec = ({ x, y, z }: { x: number; y: number; z: number }): Vec3 => [x, y, z];

/**
 * Where every collider touching `proxy` pushed it on the last step, with the contact normal pointing at the proxy. The
 * contacts of one other collider are summed, in the order its manifold lists them.
 */
const contactsOf = (world: ImpactWorld, proxy: ImpactCollider, order: <T>(items: T[]) => T[]): Contact[] => {
  const others: ImpactCollider[] = [];
  world.contactPairsWith(proxy, (other) => {
    others.push(other);
  });
  const contacts: Contact[] = [];
  for (const other of order(others)) {
    world.contactPair(other, proxy, (manifold, flipped) => {
      const contact = contactOf(manifold, flipped, proxy.translation(), other);
      if (contact) {
        contacts.push(contact);
      }
    });
  }
  return contacts;
};

/** One collider's contact with the proxy, its points weighted by impulse; none when the solve gave it no impulse. */
const contactOf = (
  manifold: ImpactManifold,
  flipped: boolean,
  centre: { x: number; y: number; z: number },
  other: ImpactCollider,
): Contact | undefined => {
  const sign = flipped ? -1 : 1;
  const raw = manifold.normal();
  let impulse = 0;
  const point = [0, 0, 0];
  for (let index = 0; index < manifold.numContacts(); index += 1) {
    const share = manifold.contactImpulse(index);
    const local = flipped ? manifold.localContactPoint1(index) : manifold.localContactPoint2(index);
    impulse += share;
    if (local) {
      point[0]! += (centre.x + local.x) * share;
      point[1]! += (centre.y + local.y) * share;
      point[2]! += (centre.z + local.z) * share;
    }
  }
  if (impulse <= 0) {
    return undefined;
  }
  return {
    other,
    normal: [sign * raw.x, sign * raw.y, sign * raw.z],
    impulse,
    point: [point[0]! / impulse, point[1]! / impulse, point[2]! / impulse],
  };
};

/** The pushes terrain, other bodies and builds made on the proxy, in a fixed order whatever the callbacks' order was. */
const pushesOf = (contacts: readonly Contact[], sourceOf: (collider: ImpactCollider) => string): ContactPush[] =>
  contacts
    .map(({ other, normal, impulse }) => ({ normal, impulse, source: sourceOf(other) }))
    .sort(
      (a, b) =>
        a.normal[0] - b.normal[0] || a.normal[1] - b.normal[1] || a.normal[2] - b.normal[2] || a.impulse - b.impulse,
    );

/**
 * What the build's colliders together did to the participant on the last step: the impulse, its weighted normal and
 * point, which part pushed hardest, how the pair still closes and how the build's own velocity changed. A build's
 * colliders are read in part order, so the sums do not depend on the order the manifolds were found in.
 */
const pairOf = (
  builds: ImpactBuilds,
  { buildId, participantId, contacts }: { buildId: number; participantId: string; contacts: readonly Contact[] },
  before: { readonly build: Motion; readonly proxy: Motion },
  proxyVelocity: Vec3,
): PairObservation => {
  const build = builds.get(buildId)!;
  const sorted = [...contacts].sort((a, b) => (builds.tagOf(a.other)!.partId < builds.tagOf(b.other)!.partId ? -1 : 1));
  let impulse = 0;
  const normal = [0, 0, 0];
  const point = [0, 0, 0];
  let strongest = sorted[0]!;
  for (const contact of sorted) {
    impulse += contact.impulse;
    for (const axis of [0, 1, 2] as const) {
      normal[axis]! += contact.normal[axis]! * contact.impulse;
      point[axis]! += contact.point[axis]! * contact.impulse;
    }
    if (contact.impulse > strongest.impulse) {
      strongest = contact;
    }
  }
  const length = Math.sqrt(normal[0]! ** 2 + normal[1]! ** 2 + normal[2]! ** 2);
  const unit: Vec3 = length > 0 ? [normal[0]! / length, normal[1]! / length, normal[2]! / length] : [0, 0, 0];
  const where: Vec3 = [point[0]! / impulse, point[1]! / impulse, point[2]! / impulse];
  const now = vec(build.body.linvel());
  const atPoint = vec(build.body.velocityAtPoint({ x: where[0], y: where[1], z: where[2] }));
  const tag = builds.tagOf(strongest.other)!;
  return {
    buildId,
    participantId,
    touching: true,
    gapMetres: 0,
    contactImpulse: impulse,
    normal: unit,
    point: where,
    fittingId: tag.fittingId,
    partId: tag.partId,
    closingSpeed: dot(atPoint, unit) - dot(proxyVelocity, unit),
    approachSpeed: dot(before.build.velocity, unit) - dot(before.proxy.velocity, unit),
    buildSpeedChange: dot(now, unit) - dot(before.build.velocity, unit),
    buildSpeedAlong: dot(now, unit),
  };
};

/** What one read of a participant's proxy needs: the world, the builds, the proxy and the motions before the solve. */
export interface ProxyRead {
  readonly world: ImpactWorld;
  readonly builds: ImpactBuilds;
  readonly participantId: string;
  readonly proxy: ImpactCollider;
  readonly before: { readonly builds: ReadonlyMap<number, Motion>; readonly proxy: Motion };
  readonly order: <T>(items: T[]) => T[];
  /** Which outside source a collider that touched the proxy counts as, for compression. */
  readonly sourceOf: (collider: ImpactCollider) => string;
}

/** The pairs and pushes of one participant's proxy on the last step. */
export const readProxy = ({ world, builds, participantId, proxy, before, order, sourceOf }: ProxyRead): Reading => {
  const contacts = contactsOf(world, proxy, order);
  const byBuild = new Map<number, Contact[]>();
  for (const contact of contacts) {
    const tag = builds.tagOf(contact.other);
    if (tag) {
      byBuild.set(tag.buildId, [...(byBuild.get(tag.buildId) ?? []), contact]);
    }
  }
  const velocity = vec(proxy.parent()!.linvel());
  const pairs = [...byBuild].map(([buildId, held]) =>
    pairOf(
      builds,
      { buildId, participantId, contacts: held },
      { build: before.builds.get(buildId)!, proxy: before.proxy },
      velocity,
    ),
  );
  return { pairs, pushes: pushesOf(contacts, sourceOf) };
};

/** The smallest gap between a build's colliders and the proxy, within `reachMetres`; infinite beyond. */
export const gapBetween = (
  builds: ImpactBuilds,
  buildId: number,
  proxy: ImpactCollider,
  reachMetres: number,
): number => {
  let gap = Number.POSITIVE_INFINITY;
  for (const { collider } of builds.get(buildId)?.colliders ?? []) {
    const contact = collider.contactCollider(proxy, reachMetres);
    if (contact) {
      gap = Math.min(gap, Math.max(0, contact.distance));
    }
  }
  return gap;
};
