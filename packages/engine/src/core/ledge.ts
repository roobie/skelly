// Where a body facing a ledge could climb to, asked of the same collision walking uses. A query is local and bounded:
// one short approach corridor, three lanes and two depths of landing.

import type { Vec3 } from './coords.ts';
import {
  type Body,
  bodyBlocked,
  CONTACT_SKIN,
  contactBelow,
  restingHeight,
  type Surroundings,
  sweptClear,
} from './physics.ts';
import type { LedgeDef } from './schema/ledge.ts';

export type LedgeStance = 'standing' | 'crouching';

export interface LedgeRoute {
  readonly down: boolean;
  /** Feet, in blocks. */
  readonly start: Vec3;
  readonly landing: Vec3;
  /** The corners between them, so the route is `start`, `lift`, `over`, `landing`. */
  readonly lift: Vec3;
  readonly over: Vec3;
  /** The level direction from the start to the edge. */
  readonly toward: readonly [number, number];
  /** Where the hand grips the edge: a point on top of what holds it, which `gripHolds` asks again. */
  readonly lip: Vec3;
  /** The vehicle build the grip is on; absent on terrain. */
  readonly build?: number | undefined;
  /** The level direction off the edge, away from what is climbed or climbed down. */
  readonly outward: readonly [number, number];
  /** What the body travels and arrives as. */
  readonly stance: LedgeStance;
  readonly riseMetres: number;
}

/** A nearby edge worth waiting for: either a route or why the body cannot take it. */
export type LedgeFound =
  | { readonly route: LedgeRoute; readonly refusal?: undefined; readonly lip?: undefined; readonly down?: undefined }
  | {
      readonly route?: undefined;
      readonly refusal: 'noRoom' | 'noLanding' | 'tooHigh';
      readonly grip: Grip;
      readonly down: boolean;
    };

/** Where a hand takes hold; a route is one as well. */
export interface Grip {
  /** A point on top of what holds it. */
  readonly lip: Vec3;
  /** The vehicle build held; absent on terrain. */
  readonly build?: number | undefined;
}

export interface LedgeQuery {
  readonly body: Body;
  /** Level unit direction the body faces. */
  readonly toward: readonly [number, number];
  /** Whether the look is down far enough to ask for a climb down. */
  readonly lookingDown: boolean;
  readonly stance: LedgeStance;
  readonly heights: Readonly<Record<LedgeStance, number>>;
  readonly tuning: LedgeDef;
  readonly blockSize: number;
  /** In blocks: a rise up to this is walked. */
  readonly stepHeight: number;
  /** The world a body stands on and against; no actor, so a body in front is never an edge or a foothold. */
  readonly around: Surroundings;
  /** Bodies that block the way, though nothing stands on them. */
  readonly others?: readonly Body[] | undefined;
}

const APPROACH_SAMPLES = 6;
/** How often the gap between a clear and a blocked sample is halved to find the face. */
const FACE_HALVINGS = 4;
/** Half width of the thin probe that finds one support point, in metres. */
const PROBE_METRES = 0.02;
/** How far the probe steps down to get out of an overhang above a surface, in metres. */
const OVERHANG_METRES = 0.1;
/** How far above the landing the body may cross the edge, in metres, tried in this order. */
const LIFTS_METRES = [0.02, 0.2, 0.45];

interface Point {
  readonly x: number;
  readonly z: number;
}

const ahead = ({ body, toward }: LedgeQuery, forward: number, sideways = 0): Point => ({
  x: body.pos[0] + toward[0] * forward - toward[1] * sideways,
  z: body.pos[2] + toward[1] * forward + toward[0] * sideways,
});

const bodyAt = (query: LedgeQuery, { x, z }: Point, y: number, height: number): Body => ({
  ...query.body,
  pos: [x, y, z],
  vel: [0, 0, 0],
  height,
});

const probeAt = (query: LedgeQuery, point: Point, y: number): Body => ({
  pos: [point.x, y, point.z],
  vel: [0, 0, 0],
  halfWidth: PROBE_METRES / query.blockSize,
  height: PROBE_METRES / query.blockSize,
  onGround: false,
});

/** A probe clear of everything at a point, as high under `top` as it goes: an overhang that covers `top` is passed under. */
const clearProbe = (query: LedgeQuery, point: Point, top: number, bottom: number): Body | undefined => {
  const step = OVERHANG_METRES / query.blockSize;
  for (let y = top; y > bottom; y -= step) {
    const probe = probeAt(query, point, y);
    if (!bodyBlocked(probe, query.around)) {
      return probe;
    }
  }
  return undefined;
};

/** The highest support at a point between `top` and `bottom`. */
const supportAt = (query: LedgeQuery, point: Point, top: number, bottom: number): number | undefined => {
  const probe = clearProbe(query, point, top, bottom);
  return probe && restingHeight(probe, probe.pos[1] - bottom, query.around);
};

interface Contact {
  readonly height: number;
  readonly build: number | undefined;
}

/** The highest thing at a point between `top` and `bottom`, standable or not, and whose it is. */
const contactAt = (query: LedgeQuery, point: Point, top: number, bottom: number): Contact | undefined => {
  const probe = clearProbe(query, point, top, bottom);
  const contact = probe && contactBelow(probe, probe.pos[1] - bottom, query.around);
  return contact && { height: contact.height, build: contact.vehicle?.build };
};

/** Half the rise along one diagonal of the footprint, with the middle standing in for a corner that is missing. */
const halfRise = (
  middle: number,
  low: number | undefined,
  high: number | undefined,
  seam: number,
): number | undefined => {
  if (low === undefined || high === undefined) {
    return high === undefined ? middle - (low ?? middle) : high - middle;
  }
  // On a plane, opposite corners average to the middle; a rail under part of the footprint breaks that.
  return Math.abs((low + high) / 2 - middle) <= seam ? (high - low) / 2 : undefined;
};

/**
 * The height the whole body rests at on a landing, when one walkable plane holds it: the middle and enough corners
 * agree on the plane within the seam, and the body's box comes to rest no higher than it would on that plane.
 */
export const landingHeight = (query: LedgeQuery, point: Point, near: number): number | undefined => {
  const { tuning, blockSize, around, body } = query;
  const half = body.halfWidth * tuning.footprint.inset;
  const seam = tuning.footprint.seam / blockSize;
  const grade = around.vehicles?.maxGrade ?? 1;
  const spread = grade * 2 * body.halfWidth + seam;
  const sample = (dx: number, dz: number): number | undefined =>
    supportAt(query, { x: point.x + dx * half, z: point.z + dz * half }, near + spread, near - spread);
  const middle = sample(0, 0);
  if (middle === undefined) {
    return undefined;
  }
  const [northWest, northEast, southWest, southEast] = [sample(-1, -1), sample(1, -1), sample(-1, 1), sample(1, 1)];
  const corners = [northWest, northEast, southWest, southEast].filter((height) => height !== undefined);
  if (corners.length < tuning.footprint.corners) {
    return undefined;
  }
  const one = halfRise(middle, northWest, southEast, seam);
  const other = halfRise(middle, northEast, southWest, seam);
  if (one === undefined || other === undefined || Math.hypot(one, other) > grade * Math.SQRT2 * half + seam) {
    return undefined;
  }
  // How high a level box rests on that plane: on its corner farthest up it.
  const highest = middle + (Math.max(Math.abs(one), Math.abs(other)) * body.halfWidth) / half + seam;
  const top = Math.max(middle, ...corners);
  const lift = bodyAt(query, point, top + grade * body.halfWidth + seam, query.heights.crouching);
  const from = bodyBlocked(lift, around) ? bodyAt(query, point, top + 2 * CONTACT_SKIN, lift.height) : lift;
  const rest = bodyBlocked(from, around) ? top + CONTACT_SKIN : restingHeight(from, from.pos[1] - top + seam, around);
  return rest !== undefined && rest <= highest ? rest : undefined;
};

/** How far a support may have moved, in blocks, and still be the one a route was planned on. */
const SUPPORT_SLACK = 0.05;

/** Whether what a route's hand grips is still there, at its height and the same build's. */
export const gripHolds = (query: LedgeQuery, { lip, build }: LedgeRoute): boolean => {
  const [x, y, z] = lip;
  const contact = contactAt(query, { x, z }, y + SUPPORT_SLACK, y - SUPPORT_SLACK);
  return contact !== undefined && contact.build === build;
};

/** Whether a grip found again is the one offered: the same build's, as high, and within `reach` blocks along the level. */
export const sameGrip = (offered: Grip, found: Grip, reach: number): boolean =>
  offered.build === found.build &&
  Math.abs(found.lip[1] - offered.lip[1]) <= SUPPORT_SLACK &&
  Math.hypot(found.lip[0] - offered.lip[0], found.lip[2] - offered.lip[2]) <= reach;

/**
 * Whether the surfaces a route was planned on are still where it found them: the grip and the landing. A support that
 * was taken away, or a vehicle that started to move, no longer holds.
 */
export const routeHolds = (query: LedgeQuery, route: LedgeRoute): boolean => {
  const { landing } = route;
  const height = landingHeight(query, { x: landing[0], z: landing[2] }, landing[1]);
  return height !== undefined && Math.abs(height - landing[1]) <= SUPPORT_SLACK && gripHolds(query, route);
};

/** Whether the body can travel `route`'s segments. */
const routeClear = (query: LedgeQuery, corners: readonly Vec3[], height: number): boolean =>
  corners.every(
    (from, index) =>
      index === corners.length - 1 ||
      sweptClear({ ...query.body, pos: [...from], height }, corners[index + 1]!, {
        ...query.around,
        bodies: query.others ?? [],
      }),
  );

type Candidate = LedgeRoute | 'noRoom' | 'noLanding';

/** The lowest clear way for a body of one height over to the landing. */
const clearLift = (
  query: LedgeQuery,
  landing: Vec3,
  { down, height }: { down: boolean; height: number },
): { lift: Vec3; over: Vec3 } | undefined => {
  const { body, stance, blockSize, tuning } = query;
  const start: Vec3 = [...body.pos];
  const maxUp = (stance === 'standing' ? tuning.maxRiseStanding : tuning.maxRiseCrouching) / blockSize;
  const highest = start[1] + maxUp + LIFTS_METRES[0]! / blockSize;
  for (const metres of LIFTS_METRES) {
    const apex = (down ? start[1] : landing[1]) + metres / blockSize;
    const lift: Vec3 = [start[0], apex, start[2]];
    const over: Vec3 = [landing[0], apex, landing[2]];
    if ((down || apex <= highest) && routeClear(query, [start, lift, over, landing], height)) {
      return { lift, over };
    }
  }
  return undefined;
};

const routeTo = (
  query: LedgeQuery,
  landing: Vec3,
  { down, grip, riseMetres }: { down: boolean; grip: Grip; riseMetres: number },
): Candidate => {
  const { body, toward, stance, heights } = query;
  const stances: readonly LedgeStance[] = stance === 'standing' ? ['standing', 'crouching'] : ['crouching'];
  for (const travelling of stances) {
    const way = clearLift(query, landing, { down, height: heights[travelling] });
    if (way) {
      const outward = down ? toward : ([-toward[0], -toward[1]] as const);
      return { ...way, ...grip, down, start: [...body.pos], landing, toward, outward, stance: travelling, riseMetres };
    }
  }
  return 'noRoom';
};

const lanes = (halfWidth: number): readonly number[] => [0, halfWidth / 2, -halfWidth / 2];

/** The first admitted route of the candidates, else why the edge they found cannot be taken. */
const firstRoute = (
  query: LedgeQuery,
  depths: readonly number[],
  candidate: (point: Point) => Candidate | undefined,
): { route?: LedgeRoute; refusal?: 'noRoom' | 'noLanding' } => {
  let refusal: 'noRoom' | 'noLanding' | undefined;
  for (const sideways of lanes(query.body.halfWidth)) {
    for (const depth of depths) {
      const found = candidate(ahead(query, depth, sideways));
      if (found !== undefined && typeof found !== 'string') {
        return { route: found };
      }
      refusal ??= found;
    }
  }
  return refusal ? { refusal } : {};
};

interface Edge {
  /** How far ahead the floor gives way. */
  readonly forward: number;
  /** The last floor before it, which a climb down grips. */
  readonly grip: Grip;
}

/** The floor at a point within a step of `floor`, as a grip on it. Something too steep to stand on is none. */
const floorAt = (query: LedgeQuery, point: Point, floor: number): Grip | undefined => {
  const top = floor + query.stepHeight + CONTACT_SKIN;
  const bottom = floor - query.stepHeight - 4 * CONTACT_SKIN;
  const contact = contactAt(query, point, top, bottom);
  return contact && supportAt(query, point, top, bottom) !== undefined
    ? { lip: [point.x, contact.height, point.z], build: contact.build }
    : undefined;
};

/** What holds up the back of the body, as near its middle as a probe finds it. */
const rearFloor = (query: LedgeQuery): Grip | undefined => {
  const { halfWidth, pos } = query.body;
  for (const back of [halfWidth / 2, halfWidth - PROBE_METRES / query.blockSize]) {
    for (const sideways of lanes(halfWidth)) {
      const grip = floorAt(query, ahead(query, -back, sideways), pos[1]);
      if (grip) {
        return grip;
      }
    }
  }
  return undefined;
};

/**
 * Where the floor gives way within the approach, following it as a walking body would, a step up or down at a time.
 * Something standing higher than a step is a wall, not a missing floor.
 */
const edgeBelow = (query: LedgeQuery): Edge | undefined => {
  const { body, tuning, blockSize } = query;
  const reach = body.halfWidth + tuning.gap / blockSize;
  // The middle may be past the rim already, with the back of the body still on it.
  let grip = rearFloor(query);
  for (let sample = 0; sample <= APPROACH_SAMPLES; sample += 1) {
    const forward = (reach * sample) / APPROACH_SAMPLES;
    const point = ahead(query, forward);
    const floor = grip?.lip[1] ?? body.pos[1];
    const next = floorAt(query, point, floor);
    if (next) {
      grip = next;
    } else if (bodyBlocked(probeAt(query, point, floor + CONTACT_SKIN), query.around)) {
      return undefined;
    } else {
      return grip && { forward, grip };
    }
  }
  return undefined;
};

const findDescent = (query: LedgeQuery, { forward: edge, grip }: Edge): LedgeFound => {
  const { body, tuning, blockSize, stepHeight } = query;
  const [, feet] = body.pos;
  const deepest = tuning.maxDescent / blockSize;
  const depths = [edge + body.halfWidth + CONTACT_SKIN, edge + 2 * body.halfWidth];
  const found = firstRoute(query, depths, (point) => {
    const below = supportAt(query, point, feet + CONTACT_SKIN, feet - deepest - stepHeight);
    if (below === undefined || feet - below <= stepHeight || feet - below > deepest + CONTACT_SKIN) {
      return;
    }
    const y = landingHeight(query, point, below);
    return y === undefined
      ? 'noLanding'
      : routeTo(query, [point.x, y, point.z], { down: true, grip, riseMetres: (feet - y) * blockSize });
  });
  // No room below is still nowhere to land, and the words for no room speak of up.
  return found.route ? { route: found.route } : { refusal: 'noLanding', grip, down: true };
};

/** How far ahead something taller than a step stands, when something does within the approach. */
const obstacleAhead = (query: LedgeQuery): number | undefined => {
  const { body, stepHeight, tuning, blockSize, heights, around } = query;
  const feet = body.pos[1] + stepHeight + CONTACT_SKIN;
  const height = heights.crouching - stepHeight;
  const blockedAt = (forward: number) => bodyBlocked(bodyAt(query, ahead(query, forward), feet, height), around);
  const spacing = tuning.gap / blockSize / APPROACH_SAMPLES;
  for (let sample = 0; sample <= APPROACH_SAMPLES; sample += 1) {
    let blocked = spacing * sample;
    if (!blockedAt(blocked)) {
      continue;
    }
    // Something over the head where the body stands is no edge in front of it.
    if (sample === 0) {
      return undefined;
    }
    // Close in on the face, so the grip is looked for just past it.
    let clear = blocked - spacing;
    for (let halving = 0; halving < FACE_HALVINGS; halving += 1) {
      const middle = (clear + blocked) / 2;
      if (blockedAt(middle)) {
        blocked = middle;
      } else {
        clear = middle;
      }
    }
    return blocked;
  }
  return undefined;
};

/** What the hand would grip: the top just past the face in front, in whichever lane has one. */
const gripAhead = (query: LedgeQuery, contact: number): Grip | undefined => {
  const { body, tuning, blockSize, stepHeight } = query;
  const [, feet] = body.pos;
  const top = feet + (tuning.maxRiseStanding + LIFTS_METRES[0]!) / blockSize;
  const depth = contact + body.halfWidth + PROBE_METRES / blockSize;
  for (const sideways of lanes(body.halfWidth)) {
    const point = ahead(query, depth, sideways);
    const held = contactAt(query, point, top, feet + stepHeight - SUPPORT_SLACK);
    if (held) {
      return { lip: [point.x, held.height, point.z], build: held.build };
    }
  }
  return undefined;
};

const findAscent = (query: LedgeQuery, contact: number): LedgeFound | undefined => {
  const { body, tuning, blockSize, stepHeight, stance } = query;
  const [, feet] = body.pos;
  const highest = tuning.maxRiseStanding / blockSize;
  const reach = stance === 'standing' ? highest : tuning.maxRiseCrouching / blockSize;
  const grip = gripAhead(query, contact);
  if (!grip) {
    return undefined;
  }
  let topped = false;
  let beyond = false;
  const depths = [contact + 2 * body.halfWidth + CONTACT_SKIN, contact + 3 * body.halfWidth];
  const found = firstRoute(query, depths, (point) => {
    const top = supportAt(query, point, feet + highest + LIFTS_METRES[0]! / blockSize, feet + stepHeight);
    if (top === undefined || top - feet <= stepHeight + CONTACT_SKIN || top - feet > highest + CONTACT_SKIN) {
      return;
    }
    topped = true;
    const y = landingHeight(query, point, top);
    if (y === undefined) {
      return 'noRoom';
    }
    if (y - feet > reach + CONTACT_SKIN) {
      beyond = true;
      return;
    }
    return routeTo(query, [point.x, y, point.z], { down: false, grip, riseMetres: (y - feet) * blockSize });
  });
  if (found.route) {
    return { route: found.route };
  }
  if (!topped) {
    return undefined;
  }
  return { refusal: beyond && !found.refusal ? 'tooHigh' : 'noRoom', grip, down: false };
};

/**
 * The ledge in reach of a body, if any: a climb down where the look is down over an edge, else a climb up what stands
 * in front. Undefined where a jump need not wait: open ground, a walkable step or slope, or a face too high to top.
 */
export const findLedge = (query: LedgeQuery): LedgeFound | undefined => {
  if (query.lookingDown) {
    const edge = edgeBelow(query);
    if (edge !== undefined) {
      return findDescent(query, edge);
    }
  }
  const contact = obstacleAhead(query);
  return contact === undefined ? undefined : findAscent(query, contact);
};
