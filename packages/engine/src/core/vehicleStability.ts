/**
 * How far a rigid build leans before it tips: the slopes at which its centre of mass stands over the edge of the ground
 * its standing wheels cover. It reads only the parts, so a contact model's tipping can be held to it, and it uses only
 * exactly rounded arithmetic (`packages/deadvox/docs/decisions/0008-deterministic-world.md`, "Decision").
 */

import { type RestingWheel, standingAtRest } from './vehicleWeight.ts';

type Vec3 = readonly [number, number, number];

/** A rigid build's stance, as each slope's rise over run; a lateral acceleration in g tips it sideways at the same. */
export interface Stance {
  /** How high the centre of mass stands above the feet of the wheels it stands on, in metres. */
  readonly heightMetres: number;
  /** The side slope, or lateral acceleration in g, at which it tips onto the nearer side: its static stability factor. */
  readonly sideways: number;
  /** The side slope at which it tips onto its left side, and onto its right; `sideways` is the lesser. */
  readonly leftDown: number;
  readonly rightDown: number;
  /** The climb at which it tips back over its rear wheels. */
  readonly noseUp: number;
  /** The descent at which it tips forward over its front wheels. */
  readonly noseDown: number;
}

type Foot = readonly [x: number, z: number];

const cross = (o: Foot, a: Foot, b: Foot): number => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);

/** The feet's convex hull, anticlockwise in the (x, z) plane, without points on its edges. */
const hullOf = (feet: readonly Foot[]): Foot[] => {
  const sorted = [...feet].sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const half = (points: readonly Foot[]): Foot[] => {
    const chain: Foot[] = [];
    for (const point of points) {
      while (chain.length >= 2 && cross(chain.at(-2)!, chain.at(-1)!, point) <= 0) {
        chain.pop();
      }
      chain.push(point);
    }
    return chain.slice(0, -1);
  };
  return [...half(sorted), ...half([...sorted].reverse())];
};

/** How far `centre` lies from the hull's edge along `direction`, a unit vector, or nowhere if the ray never leaves it. */
const reachOf = (hull: readonly Foot[], centre: Foot, direction: Foot): number =>
  hull.reduce((nearest, from, index) => {
    const to = hull[(index + 1) % hull.length]!;
    // The edge's outward normal, scaled by its length: the hull runs anticlockwise in (x, z), so outward is to its right.
    const outward: Foot = [to[1] - from[1], from[0] - to[0]];
    const toward = outward[0] * direction[0] + outward[1] * direction[1];
    return toward > 0 ? Math.min(nearest, cross(from, to, centre) / toward) : nearest;
  }, Number.POSITIVE_INFINITY);

/**
 * How far `centre` lies from the end of feet in a line along `direction`, a unit vector: nowhere unless the line runs
 * along it, since such feet hold nothing up across them.
 */
const reachAlongLine = (feet: readonly Foot[], centre: Foot, direction: Foot): number => {
  const along = (foot: Foot) => foot[0] * direction[0] + foot[1] * direction[1];
  const across = (foot: Foot) => foot[0] * direction[1] - foot[1] * direction[0];
  const offsets = feet.map(across);
  const inLine = feet.length > 1 && Math.max(...offsets) === Math.min(...offsets) && offsets[0] === across(centre);
  return inLine ? Math.max(0, Math.max(...feet.map(along)) - along(centre)) : 0;
};

/**
 * The stance of a build whose centre of mass is `centreOfMass` in the vehicle frame (+x left, +y up, +z forward). It
 * stands on the wheels that stand at rest (`standingAtRest`), each on the ground under its axle, and a slope leaning
 * it one way tips it once its centre of mass, carried that way by the slope times its height, leaves the ground those
 * wheels cover. Feet in a line cover no ground, so they hold the build up only along the line. A build with no wheels
 * has no stance.
 */
export const stanceOf = (wheels: readonly RestingWheel[], centreOfMass: Vec3): Stance => {
  if (wheels.length === 0) {
    throw new Error('a build with no wheels has no stance');
  }
  const stands = standingAtRest(wheels);
  const standing = wheels.filter((_, index) => stands[index]);
  const ground = Math.min(...standing.map(({ axle, rollingRadiusMetres }) => axle[1] - rollingRadiusMetres));
  const heightMetres = centreOfMass[1] - ground;
  const feet = standing.map(({ axle }) => [axle[0], axle[2]] as const);
  const hull = hullOf(feet);
  const centre: Foot = [centreOfMass[0], centreOfMass[2]];
  const reach = (direction: Foot): number =>
    (hull.length < 3 ? reachAlongLine(hull, centre, direction) : reachOf(hull, centre, direction)) / heightMetres;
  // The vehicle frame's +x is its left, so a slope down to the left carries the centre of mass towards +x.
  const [leftDown, rightDown] = [reach([1, 0]), reach([-1, 0])];
  return {
    heightMetres,
    sideways: Math.min(leftDown, rightDown),
    leftDown,
    rightDown,
    noseUp: reach([0, -1]),
    noseDown: reach([0, 1]),
  };
};
