import { compareCodeUnits } from './codeUnitOrder.ts';
import type { Vec3 } from './coords.ts';

/**
 * The fastest a point of any body may move in an accepted vehicle-world state, in metres a second. It is enforced at
 * acceptance, never predicted: a step whose solve leaves a body or its path past it is rejected.
 */
export const TRAVEL_CEILING = 80;

/** Half the ceiling: no point of a build, rotation and fitting travel counted, moves faster in an accepted state. */
export const BUILD_BOUND = TRAVEL_CEILING / 2;

/**
 * How far ahead, in metres, the solver predicts contact on a body the reach decision selected: the ceiling's travel in
 * one step, with margin, so the fastest closing motion the envelope allows meets a speculative contact before it
 * arrives.
 */
export const SOFT_CCD_PREDICTION_METRES = 1.5;

/** One body of the reach decision: a build or a participant, bounded by a sphere. */
export interface ReachBody {
  /** Unique and ordered the same way on every run; builds and participants never share one. */
  readonly key: string;
  readonly kind: 'build' | 'participant';
  readonly centre: Readonly<Vec3>;
  /** Radius of a sphere that holds the body, a build's running gear and every fitting's full travel included. */
  readonly radius: number;
  /** A moving build, or a participant with a contact velocity: the decision starts from these. */
  readonly seed: boolean;
}

/** Bodies in reach of one another, grown from the seeds. */
export interface ReachComponent {
  /** Keys in code unit order. */
  readonly keys: readonly string[];
  readonly participants: readonly string[];
  readonly builds: readonly string[];
}

const distance = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => {
  const x = a[0] - b[0];
  const y = a[1] - b[1];
  const z = a[2] - b[2];
  return Math.sqrt(x * x + y * y + z * z);
};

/** How far apart two bounds may be, in metres, and still be in reach: two steps of the ceiling's travel and the release. */
export const reachMetres = (stepSimSeconds: number, releaseMetres: number): number =>
  2 * TRAVEL_CEILING * stepSimSeconds + releaseMetres;

const byKey = (a: ReachBody, b: ReachBody): number => compareCodeUnits(a.key, b.key);

/** Every body in reach of the seed, directly or through members, which the flood claims as it goes. */
const grow = (
  seed: ReachBody,
  ordered: readonly ReachBody[],
  inReach: (a: ReachBody, b: ReachBody) => boolean,
  claimed: Set<string>,
): ReachBody[] => {
  const members = [seed];
  claimed.add(seed.key);
  for (const member of members) {
    for (const other of ordered) {
      if (!claimed.has(other.key) && inReach(member, other)) {
        claimed.add(other.key);
        members.push(other);
      }
    }
  }
  return members.sort(byKey);
};

/**
 * The step's reach decision: which bodies are in the solve. It is a pure function of the bodies as the step begins, with
 * no memory, so near, far and near again give the same decision whether or not a save intervened. Components grow from
 * the seeds by one radius for every pair, and only a component with a participant is returned: a component of builds
 * alone gets nothing from the layer.
 */
export const reachComponents = (
  bodies: readonly ReachBody[],
  stepSimSeconds: number,
  releaseMetres: number,
): ReachComponent[] => {
  const reach = reachMetres(stepSimSeconds, releaseMetres);
  const ordered = [...bodies].sort(byKey);
  const inReach = (a: ReachBody, b: ReachBody): boolean => distance(a.centre, b.centre) - a.radius - b.radius <= reach;
  const claimed = new Set<string>();
  const components: ReachComponent[] = [];
  for (const seed of ordered) {
    if (seed.seed && !claimed.has(seed.key)) {
      const members = grow(seed, ordered, inReach, claimed);
      const keysOf = (kind: ReachBody['kind']) =>
        members.filter((member) => member.kind === kind).map(({ key }) => key);
      if (keysOf('participant').length > 0) {
        components.push({
          keys: members.map(({ key }) => key),
          participants: keysOf('participant'),
          builds: keysOf('build'),
        });
      }
    }
  }
  return components;
};

/** The speed of the fastest point of a build of `radius`, from its body's linear and angular velocity, in metres a second. */
export const fastestPoint = (linear: Readonly<Vec3>, angular: Readonly<Vec3>, radius: number): number =>
  Math.sqrt(linear[0] * linear[0] + linear[1] * linear[1] + linear[2] * linear[2]) +
  Math.sqrt(angular[0] * angular[0] + angular[1] * angular[1] + angular[2] * angular[2]) * radius;

/** Whether a step's solve left a body past the travel ceiling, by its speed or by its path over the step. */
export const overCeiling = (speed: number, pathMetres: number, stepSimSeconds: number): boolean =>
  speed > TRAVEL_CEILING || pathMetres > TRAVEL_CEILING * stepSimSeconds;
