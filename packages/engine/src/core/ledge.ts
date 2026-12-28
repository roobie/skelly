// Where a body facing a ledge could climb to, asked of the same collision walking uses. A query is local and bounded:
// one short approach corridor, three lanes and two depths of landing.

import type { Vec3 } from './coords.ts';
import { type Body, bodyBlocked, CONTACT_SKIN, restingHeight, type Surroundings, sweptClear } from './physics.ts';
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
  /** Where the edge is, so a later query can tell the same edge from another. */
  readonly lip: Vec3;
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
      readonly lip: Vec3;
      readonly down: boolean;
    };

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

/** The highest support at a point between `top` and `bottom`, getting under an overhang that covers `top`. */
const supportAt = (query: LedgeQuery, point: Point, top: number, bottom: number): number | undefined => {
  const step = OVERHANG_METRES / query.blockSize;
  for (let y = top; y > bottom; y -= step) {
    const probe = probeAt(query, point, y);
    if (!bodyBlocked(probe, query.around)) {
      return restingHeight(probe, y - bottom, query.around);
    }
  }
  return undefined;
};

/**
 * The height the whole body rests at on a landing, when the supports under it hold it: the middle and enough corners,
 * each no farther below the body than the steepest walkable face falls across the body.
 */
export const landingHeight = (query: LedgeQuery, point: Point, near: number): number | undefined => {
  const { tuning, blockSize, around, body } = query;
  const half = body.halfWidth * tuning.footprint.inset;
  const seam = tuning.footprint.seam / blockSize;
  const grade = around.vehicles?.maxGrade ?? 1;
  const spread = grade * 2 * body.halfWidth + seam;
  const sample = (dx: number, dz: number): number | undefined =>
    supportAt(query, { x: point.x + dx, z: point.z + dz }, near + spread, near - spread);
  const middle = sample(0, 0);
  if (middle === undefined) {
    return undefined;
  }
  const corners = [sample(-half, -half), sample(half, -half), sample(-half, half), sample(half, half)].filter(
    (height) => height !== undefined,
  );
  if (corners.length < tuning.footprint.corners) {
    return undefined;
  }
  // The whole box rests on the highest thing under it, which is at or above every sample.
  const top = Math.max(middle, ...corners);
  const lift = bodyAt(query, point, top + grade * body.halfWidth + seam, query.heights.crouching);
  const from = bodyBlocked(lift, around) ? bodyAt(query, point, top + 2 * CONTACT_SKIN, lift.height) : lift;
  if (bodyBlocked(from, around)) {
    return top + CONTACT_SKIN;
  }
  const rest = restingHeight(from, from.pos[1] - top + seam, around);
  return rest !== undefined && rest - Math.min(middle, ...corners) <= spread ? rest : undefined;
};

/** How far a support may have moved, in blocks, and still be the one a route was planned on. */
const SUPPORT_SLACK = 0.05;

/**
 * Whether the surfaces a route was planned on are still where it found them: the landing, and for a climb down the
 * edge gripped on the way. A support that was taken away, or a vehicle that started to move, no longer holds.
 */
export const routeHolds = (query: LedgeQuery, { landing, lip, toward, down }: LedgeRoute): boolean => {
  const height = landingHeight(query, { x: landing[0], z: landing[2] }, landing[1]);
  if (height === undefined || Math.abs(height - landing[1]) > SUPPORT_SLACK) {
    return false;
  }
  if (!down) {
    return true;
  }
  const inward = query.body.halfWidth / 2;
  const edge = { x: lip[0] - toward[0] * inward, z: lip[2] - toward[1] * inward };
  return supportAt(query, edge, lip[1] + SUPPORT_SLACK, lip[1] - SUPPORT_SLACK) !== undefined;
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
  { down, lip, riseMetres }: { down: boolean; lip: Vec3; riseMetres: number },
): Candidate => {
  const { body, toward, stance, heights } = query;
  const stances: readonly LedgeStance[] = stance === 'standing' ? ['standing', 'crouching'] : ['crouching'];
  for (const travelling of stances) {
    const way = clearLift(query, landing, { down, height: heights[travelling] });
    if (way) {
      const outward = down ? toward : ([-toward[0], -toward[1]] as const);
      return { ...way, down, start: [...body.pos], landing, toward, lip, outward, stance: travelling, riseMetres };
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

/** The floor a walking body would step onto at a point, up to a step under its feet. */
const stepFloor = (query: LedgeQuery, point: Point): number | undefined => {
  const [, feet] = query.body.pos;
  return supportAt(query, point, feet + CONTACT_SKIN, feet - query.stepHeight - 4 * CONTACT_SKIN);
};

/** How far ahead the floor gives way, when it does within the approach. */
const edgeBelow = (query: LedgeQuery): number | undefined => {
  const { body, tuning, blockSize } = query;
  const reach = body.halfWidth + tuning.gap / blockSize;
  for (let sample = 0; sample <= APPROACH_SAMPLES; sample += 1) {
    const forward = (reach * sample) / APPROACH_SAMPLES;
    if (stepFloor(query, ahead(query, forward)) === undefined) {
      return forward;
    }
  }
  return undefined;
};

const findDescent = (query: LedgeQuery, edge: number): LedgeFound => {
  const { body, tuning, blockSize, stepHeight } = query;
  const [, feet] = body.pos;
  const deepest = tuning.maxDescent / blockSize;
  const lipPoint = ahead(query, edge);
  // The rim may lie up to a step under what the body rests on; the grip is on the rim, where `routeHolds` looks.
  const rim = stepFloor(query, ahead(query, edge - body.halfWidth / 2));
  const lip: Vec3 = [lipPoint.x, rim ?? feet, lipPoint.z];
  const depths = [edge + body.halfWidth + CONTACT_SKIN, edge + 2 * body.halfWidth];
  const found = firstRoute(query, depths, (point) => {
    const below = supportAt(query, point, feet + CONTACT_SKIN, feet - deepest - stepHeight);
    if (below === undefined || feet - below <= stepHeight || feet - below > deepest + CONTACT_SKIN) {
      return;
    }
    const y = landingHeight(query, point, below);
    return y === undefined
      ? 'noLanding'
      : routeTo(query, [point.x, y, point.z], { down: true, lip, riseMetres: (feet - y) * blockSize });
  });
  return found.route ? { route: found.route } : { refusal: found.refusal ?? 'noLanding', lip, down: true };
};

/** How far ahead something taller than a step stands, when something does within the approach. */
const obstacleAhead = (query: LedgeQuery): number | undefined => {
  const { body, stepHeight, tuning, blockSize, heights, around } = query;
  const feet = body.pos[1] + stepHeight + CONTACT_SKIN;
  const height = heights.crouching - stepHeight;
  for (let sample = 0; sample <= APPROACH_SAMPLES; sample += 1) {
    const forward = (tuning.gap / blockSize) * (sample / APPROACH_SAMPLES);
    if (bodyBlocked(bodyAt(query, ahead(query, forward), feet, height), around)) {
      // Something over the head where the body stands is no edge in front of it.
      return sample === 0 ? undefined : forward;
    }
  }
  return undefined;
};

const findAscent = (query: LedgeQuery, contact: number): LedgeFound | undefined => {
  const { body, tuning, blockSize, stepHeight, stance } = query;
  const [, feet] = body.pos;
  const highest = tuning.maxRiseStanding / blockSize;
  const reach = stance === 'standing' ? highest : tuning.maxRiseCrouching / blockSize;
  const face = ahead(query, contact + body.halfWidth);
  let lip: Vec3 | undefined;
  let beyond = false;
  const depths = [contact + 2 * body.halfWidth + CONTACT_SKIN, contact + 3 * body.halfWidth];
  const found = firstRoute(query, depths, (point) => {
    const top = supportAt(query, point, feet + highest + LIFTS_METRES[0]! / blockSize, feet + stepHeight);
    if (top === undefined || top - feet <= stepHeight + CONTACT_SKIN || top - feet > highest + CONTACT_SKIN) {
      return;
    }
    lip ??= [face.x, top, face.z];
    const y = landingHeight(query, point, top);
    if (y === undefined) {
      return 'noRoom';
    }
    if (y - feet > reach + CONTACT_SKIN) {
      beyond = true;
      return;
    }
    return routeTo(query, [point.x, y, point.z], { down: false, lip, riseMetres: (y - feet) * blockSize });
  });
  if (found.route) {
    return { route: found.route };
  }
  if (!lip) {
    return undefined;
  }
  return { refusal: beyond && !found.refusal ? 'tooHigh' : 'noRoom', lip, down: false };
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
