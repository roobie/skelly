import type { ModelBox, ModelParts } from '@skelly/thing-core/schema';
import type { Vec3 } from './coords.ts';
import { sinCosOf } from './exactTrig.ts';
import { cross, dot, lengthOf, scale, sub } from './spatial.ts';

// Exact queries between a box that turns about the vertical and convex polyhedra, by the separating axis theorem: two
// convex shapes are apart exactly when some face normal of either, or the cross product of an edge of each, separates
// them. Moving one shape intersects the share of the move for which each axis leaves them overlapping, so the first contact is exact and
// needs no stepping. Contact is judged on the open interiors: touching, grazing and sliding never block.

/** Metres within which a gap or an overlap counts as touching, which absorbs rounding in transformed vertices. */
export const CONTACT_EPSILON = 1e-9;
/** Below this a displacement or a direction component is no motion along an axis. */
const STILL = 1e-12;

/** A convex piece as content gives it, in one frame: vertices and faces whose indices wind counter-clockwise seen from outside. */
export interface ConvexSource {
  readonly vertices: readonly Readonly<Vec3>[];
  readonly faces: readonly (readonly number[])[];
  /** The piece's faces are too steep to stand on, whatever their slope reads after fitting. */
  readonly steep?: true | undefined;
}

/** The half-space `dot(normal, point) <= offset`, its normal pointing out of the piece. */
interface Plane {
  readonly normal: Vec3;
  readonly offset: number;
}

/** A convex piece prepared for queries, in world metres. Derived, never saved. */
export interface ConvexPiece {
  readonly vertices: readonly Vec3[];
  /** One per face, in face order. */
  readonly planes: readonly Plane[];
  /** Each distinct edge direction once, as a unit vector. */
  readonly edges: readonly Vec3[];
  readonly bounds: ModelBox;
  readonly steep: boolean;
}

/**
 * The convex pieces a model part's export carries, in the part's model frame; none for a part exported without them,
 * which keeps only its boxes.
 */
export const piecesOf = (part: ModelParts[string]) => part.collisionPieces ?? [];

/** `source` with each vertex carried by `move`; a move that reflects reverses every face's winding to stay outward. */
export const transformSource = (
  { vertices, faces, steep }: ConvexSource,
  move: (vertex: Readonly<Vec3>) => Readonly<Vec3>,
  reflects = false,
): ConvexSource => ({
  vertices: vertices.map(move),
  faces: reflects ? faces.map((face) => [...face].reverse()) : faces,
  ...(steep ? { steep } : {}),
});

/**
 * The level direction from a piece's middle to a point: which way is off a piece whose top is flat. A point over the
 * middle has none, so east stands in for it.
 */
export const levelAwayFrom = ({ vertices }: Pick<ConvexPiece, 'vertices'>, point: Readonly<Vec3>): Vec3 => {
  const sum = vertices.reduce<[number, number]>(
    (total, vertex) => [total[0] + vertex[0], total[1] + vertex[2]],
    [0, 0],
  );
  const [x, z] = [point[0] - sum[0] / vertices.length, point[2] - sum[1] / vertices.length];
  const length = lengthOf(x, z);
  return length < CONTACT_EPSILON ? [1, 0, 0] : [x / length, 0, z / length];
};

/** An axis-aligned box as a convex source: a corner's vertex index is its x + 2y + 4z bits, high bits at `max`. */
export const boxSource = ({ min, max }: ModelBox): ConvexSource => ({
  vertices: Array.from(
    { length: 8 },
    (_, bits): Vec3 => [bits & 1 ? max[0] : min[0], bits & 2 ? max[1] : min[1], bits & 4 ? max[2] : min[2]],
  ),
  faces: [
    [0, 4, 6, 2],
    [1, 3, 7, 5],
    [0, 1, 5, 4],
    [2, 6, 7, 3],
    [0, 2, 3, 1],
    [4, 5, 7, 6],
  ],
});

/** The sum over a face's edges that points along its normal, its length twice the face's area. */
const faceVector = (points: readonly Readonly<Vec3>[]): Vec3 => {
  const sum: Vec3 = [0, 0, 0];
  points.forEach((a, index) => {
    const b = points[(index + 1) % points.length]!;
    sum[0] += (a[1] - b[1]) * (a[2] + b[2]);
    sum[1] += (a[2] - b[2]) * (a[0] + b[0]);
    sum[2] += (a[0] - b[0]) * (a[1] + b[1]);
  });
  return sum;
};

const boundsOfVertices = (vertices: readonly Readonly<Vec3>[]): ModelBox => ({
  min: [0, 1, 2].map((axis) => Math.min(...vertices.map((vertex) => vertex[axis]!))) as unknown as Vec3,
  max: [0, 1, 2].map((axis) => Math.max(...vertices.map((vertex) => vertex[axis]!))) as unknown as Vec3,
});

/** An edge direction with its sign fixed, so one line is one vector. */
const canonicalDirection = (direction: Vec3): Vec3 => {
  const lead = direction.find((component) => Math.abs(component) > STILL) ?? 0;
  return lead < 0 ? scale(direction, -1) : direction;
};

const PARALLEL = 1e-9;

const parallel = (a: Readonly<Vec3>, b: Readonly<Vec3>): boolean => lengthOf(...cross(a, b)) < PARALLEL;

/** Every directed edge of the faces once, with its twin the other way: a closed surface. */
const requireClosed = (faces: readonly (readonly number[])[]): void => {
  const directed = new Set<string>();
  for (const face of faces) {
    face.forEach((from, at) => {
      const key = `${from},${face[(at + 1) % face.length]}`;
      if (directed.has(key)) {
        throw new Error(`Convex piece uses the edge ${key} twice in one direction`);
      }
      directed.add(key);
    });
  }
  for (const key of directed) {
    const [from, to] = key.split(',');
    if (!directed.has(`${to},${from}`)) {
      throw new Error(`Convex piece has the open edge ${key}`);
    }
  }
};

/**
 * Prepares a convex piece: outward planes, unique edge directions and bounds. Throws for anything that is not a closed,
 * convex solid with volume and outward winding, so a piece that exists is one the queries are exact for.
 */
export const convexPiece = ({ vertices, faces, steep }: ConvexSource): ConvexPiece => {
  if (vertices.length < 4 || faces.length < 4) {
    throw new Error('Convex piece needs at least four vertices and four faces');
  }
  if (vertices.some((vertex) => vertex.length !== 3 || !vertex.every(Number.isFinite))) {
    throw new Error('Convex piece has a vertex that is not three finite coordinates');
  }
  for (const face of faces) {
    const named = face.every((index) => Number.isInteger(index) && index >= 0 && index < vertices.length);
    if (!named || face.length < 3 || new Set(face).size !== face.length) {
      throw new Error('Convex piece has a face without three distinct vertices of its own');
    }
  }
  requireClosed(faces);
  const bounds = boundsOfVertices(vertices);
  const tolerance = CONTACT_EPSILON * Math.max(1, ...bounds.max.map((high, axis) => high - bounds.min[axis]!));
  const centre = scale(
    vertices.reduce<Vec3>((sum, [x, y, z]) => [sum[0] + x, sum[1] + y, sum[2] + z], [0, 0, 0]),
    1 / vertices.length,
  );
  const planes = faces.map((face): Plane => {
    const corners = face.map((index) => vertices[index]!);
    const vector = faceVector(corners);
    const length = lengthOf(...vector);
    if (length <= tolerance) {
      throw new Error('Convex piece has a face with no area');
    }
    const normal = scale(vector, 1 / length);
    const offset = corners.reduce((sum, corner) => sum + dot(normal, corner), 0) / corners.length;
    if (corners.some((corner) => Math.abs(dot(normal, corner) - offset) > tolerance)) {
      throw new Error('Convex piece has a face that is not flat');
    }
    return { normal, offset };
  });
  for (const { normal, offset } of planes) {
    if (vertices.some((vertex) => dot(normal, vertex) > offset + tolerance)) {
      throw new Error('Convex piece is not convex, or a face winds inward');
    }
    if (offset - dot(normal, centre) <= tolerance) {
      throw new Error('Convex piece has no volume');
    }
  }
  const edges: Vec3[] = [];
  for (const face of faces) {
    face.forEach((from, at) => {
      const to = face[(at + 1) % face.length]!;
      const along = sub(vertices[to]!, vertices[from]!);
      const length = lengthOf(...along);
      if (length <= tolerance) {
        throw new Error('Convex piece has an edge with no length');
      }
      const direction = canonicalDirection(scale(along, 1 / length));
      if (!edges.some((known) => parallel(known, direction))) {
        edges.push(direction);
      }
    });
  }
  return { vertices: vertices.map((vertex) => [...vertex]), planes, edges, bounds, steep: steep === true };
};

/** `piece` carried by `move`, which turns and shifts without bending, so what was proven of it still holds. */
export const carriedPiece = (
  { vertices, planes, edges, steep }: ConvexPiece,
  move: (point: Readonly<Vec3>) => Readonly<Vec3>,
): ConvexPiece => {
  const zero = move([0, 0, 0]);
  const turn = (direction: Readonly<Vec3>): Vec3 => sub(move(direction), zero);
  const carried = vertices.map((vertex): Vec3 => [...move(vertex)]);
  return {
    vertices: carried,
    planes: planes.map(({ normal, offset }) => {
      const turned = turn(normal);
      return { normal: turned, offset: offset + dot(turned, zero) };
    }),
    edges: edges.map((edge) => canonicalDirection(turn(edge))),
    bounds: boundsOfVertices(carried),
    steep,
  };
};

/** A box that stands upright or is turned about the vertical: `yaw` 0 lies along the axes, and turns x towards -z. */
export interface TurnedBox {
  readonly centre: Readonly<Vec3>;
  /** Half the extent along each of the box's own axes. */
  readonly half: Readonly<Vec3>;
  readonly yaw: number;
}

type OwnAxes = readonly [Vec3, Vec3, Vec3];

const axesAt = (cos: number, sin: number): OwnAxes => [
  [cos, 0, -sin],
  [0, 1, 0],
  [sin, 0, cos],
];

/** The axes of an upright, unturned box, which is what a body is: kept, since every query of a step asks them. */
const UNTURNED_AXES = axesAt(1, 0);

/** The box's own axes in the world: x, up and z, each a unit vector. */
const boxAxes = ({ yaw }: TurnedBox): OwnAxes => {
  if (yaw === 0) {
    return UNTURNED_AXES;
  }
  const { cos, sin } = sinCosOf(yaw);
  return axesAt(cos, sin);
};

/** The smallest axis-aligned box holding a turned box. */
export const turnedBoxBounds = (box: TurnedBox): ModelBox => {
  const axes = boxAxes(box);
  const reach = (axis: number) => box.half.reduce((sum, half, own) => sum + half * Math.abs(axes[own]![axis]!), 0);
  const [x, y, z] = [reach(0), reach(1), reach(2)];
  const [cx, cy, cz] = box.centre;
  return { min: [cx - x, cy - y, cz - z], max: [cx + x, cy + y, cz + z] };
};

/**
 * What a contact lies on: a face of the piece, a face of the box, an edge of each, or a vertex or edge of the piece
 * against a corner of the box when neither has a face square to the contact.
 */
export type ContactFeature =
  | { readonly kind: 'face'; readonly plane: number }
  | { readonly kind: 'box'; readonly axis: 0 | 1 | 2 }
  | { readonly kind: 'vertex' }
  | { readonly kind: 'edge'; readonly edge: number; readonly axis: 0 | 1 | 2 };

type Interval = readonly [low: number, high: number];

const pieceInterval = ({ vertices }: ConvexPiece, direction: Readonly<Vec3>): Interval => {
  const along = vertices.map((vertex) => dot(vertex, direction));
  return [Math.min(...along), Math.max(...along)];
};

/** An axis that may separate a box from a piece, and the stretch the piece covers along it. */
interface Axis {
  readonly direction: Vec3;
  readonly feature: ContactFeature;
  readonly low: number;
  readonly high: number;
}

/** The axes that decide two shapes: faces of the piece, then of the box, then each edge pair that is not parallel. */
const measureAxes = (own: OwnAxes, piece: ConvexPiece): readonly Axis[] => {
  const axis = (direction: Vec3, feature: ContactFeature): Axis => {
    const [low, high] = pieceInterval(piece, direction);
    return { direction, feature, low, high };
  };
  return [
    ...piece.planes.map((plane, index) => axis(plane.normal, { kind: 'face', plane: index })),
    ...own.map((direction, side) => axis(direction, { kind: 'box', axis: side as 0 | 1 | 2 })),
    ...piece.edges.flatMap((edge, index) =>
      own.flatMap((side, at): Axis[] => {
        const turned = cross(edge, side);
        const length = lengthOf(...turned);
        return length < PARALLEL
          ? []
          : [axis(scale(turned, 1 / length), { kind: 'edge', edge: index, axis: at as 0 | 1 | 2 })];
      }),
    ),
  ];
};

/** A piece never changes, so its axes against an unturned box are worked out once. */
const unturned = new WeakMap<ConvexPiece, readonly Axis[]>();

const axesBetween = (box: TurnedBox, piece: ConvexPiece): readonly Axis[] => {
  if (box.yaw !== 0) {
    return measureAxes(boxAxes(box), piece);
  }
  let axes = unturned.get(piece);
  if (!axes) {
    axes = measureAxes(UNTURNED_AXES, piece);
    unturned.set(piece, axes);
  }
  return axes;
};

/** Half the stretch a box covers along a direction, either side of its centre's. */
const boxReach = ({ half }: TurnedBox, own: OwnAxes, direction: Readonly<Vec3>): number =>
  half[0] * Math.abs(dot(own[0], direction)) +
  half[1] * Math.abs(dot(own[1], direction)) +
  half[2] * Math.abs(dot(own[2], direction));

/** How far the box's and the piece's stretches along an axis overlap; negative for the gap between them. */
const overlapOn = (box: TurnedBox, own: OwnAxes, { direction, low, high }: Axis): number => {
  const centre = dot(box.centre, direction);
  const reach = boxReach(box, own, direction);
  return Math.min(centre + reach, high) - Math.max(centre - reach, low);
};

const snapped = (gap: number): number => (Math.abs(gap) <= CONTACT_EPSILON ? 0 : gap);

/** How a box and a piece stand to each other, with nothing moving. */
export type Relation = 'separate' | 'tangent' | 'penetrating';

/** Whether a box lies apart from a piece, only touches it, or strictly overlaps it. */
export const boxRelation = (box: TurnedBox, piece: ConvexPiece): Relation => {
  let touching = false;
  const own = boxAxes(box);
  for (const axis of axesBetween(box, piece)) {
    const overlap = overlapOn(box, own, axis);
    if (overlap < -CONTACT_EPSILON) {
      return 'separate';
    }
    touching ||= overlap <= CONTACT_EPSILON;
  }
  return touching ? 'tangent' : 'penetrating';
};

/**
 * Whether a box strictly overlaps a piece, or comes within `margin` metres of it. Near a corner a gap somewhat wider
 * than the margin still counts, so this never misses what is that near.
 */
export const boxWithin = (box: TurnedBox, piece: ConvexPiece, margin: number): boolean => {
  // An unturned box's own axes are among those asked, and the piece's bounds answer them without measuring the rest.
  const { min, max } = piece.bounds;
  const past = (low: number, high: number, axis: 0 | 1 | 2) =>
    Math.min(box.centre[axis] + box.half[axis], high) - Math.max(box.centre[axis] - box.half[axis], low) <=
    CONTACT_EPSILON - margin;
  if (box.yaw === 0 && (past(min[0], max[0], 0) || past(min[1], max[1], 1) || past(min[2], max[2], 2))) {
    return false;
  }
  const own = boxAxes(box);
  return axesBetween(box, piece).every((axis) => overlapOn(box, own, axis) > CONTACT_EPSILON - margin);
};

/** The directions square to an edge of each of two pieces, as unit vectors. */
const edgePairAxes = (a: ConvexPiece, b: ConvexPiece): Vec3[] =>
  a.edges.flatMap((edge) =>
    b.edges.flatMap((other): Vec3[] => {
      const turned = cross(edge, other);
      const length = lengthOf(...turned);
      return length < PARALLEL ? [] : [scale(turned, 1 / length)];
    }),
  );

/**
 * The directions, from `fixed` towards `moving`, along which the two overlap least: the way out by how deep they press
 * into each other, or for pieces apart, across the widest gap.
 */
export const leastOverlapAxes = (moving: ConvexPiece, fixed: ConvexPiece): readonly Vec3[] => {
  const ways = [
    ...fixed.planes.map(({ normal }) => normal),
    ...moving.planes.map(({ normal }) => scale(normal, -1)),
    ...edgePairAxes(moving, fixed).flatMap((axis) => [axis, scale(axis, -1)]),
  ];
  const depths = ways.map((way) => pieceInterval(fixed, way)[1] - pieceInterval(moving, way)[0]);
  const least = Math.min(...depths);
  return ways.filter((_, at) => depths[at]! <= least + CONTACT_EPSILON);
};

/**
 * Whether a piece's least reach along `axis` never falls while it turns or slides one way through three looks evenly
 * apart, so it never presses further against what lies behind it that way. `halfTurnCos` is the cosine of half the
 * angle between the first look and the last, 1 for a slide.
 *
 * A vertex runs along `c + a cos t + b sin t`, so three looks fix whether it rises the whole way: the minimum is taken
 * among those that do, and each of the others has to stay above all of them.
 */
export const neverPressesDeeper = (
  looks: readonly [ConvexPiece, ConvexPiece, ConvexPiece],
  axis: Readonly<Vec3>,
  halfTurnCos: number,
): boolean => {
  const [first, middle, last] = looks.map(({ vertices }) => vertices.map((vertex) => dot(vertex, axis)));
  let rising = Number.POSITIVE_INFINITY;
  let lowest = Number.POSITIVE_INFINITY;
  for (const [at, from] of first!.entries()) {
    const [half, to] = [middle![at]!, last![at]!];
    const bend = Math.abs(2 * half - from - to);
    if ((to - from) * halfTurnCos + CONTACT_EPSILON >= bend * (1 + halfTurnCos)) {
      rising = Math.min(rising, to);
    } else {
      lowest = Math.min(lowest, Math.min(from, half, to) - bend);
    }
  }
  return rising < Number.POSITIVE_INFINITY && lowest + CONTACT_EPSILON >= rising;
};

/**
 * Whether two pieces strictly overlap, by the faces of each and the edge pairs between them; touching does not. With a
 * `margin` in metres, coming that near counts too, as `boxWithin` judges it.
 */
export const piecesOverlap = (a: ConvexPiece, b: ConvexPiece, margin = 0): boolean => {
  const axes = [
    ...a.planes.map(({ normal }) => normal),
    ...b.planes.map(({ normal }) => normal),
    ...edgePairAxes(a, b),
  ];
  return axes.every((direction) => {
    const [aLow, aHigh] = pieceInterval(a, direction);
    const [bLow, bHigh] = pieceInterval(b, direction);
    return Math.min(aHigh, bHigh) - Math.max(aLow, bLow) > CONTACT_EPSILON - margin;
  });
};

/** The first contact of a moving box with a piece. */
export interface Contact {
  /** Share of the displacement travelled before contact, 0 for a box touching and moving inward. */
  readonly fraction: number;
  /** Unit, out of the piece, so the displacement runs against it. */
  readonly normal: Vec3;
  readonly feature: ContactFeature;
}

/**
 * What moving a box by a displacement does against a piece. `clear` never reaches it; `tangent` only touches or grazes it,
 * which blocks nothing; `penetrating` starts strictly inside it, so no first contact exists; `hit` is the first contact,
 * at fraction 0 when the box touches it and moves inward.
 */
export type SweepOutcome =
  | { readonly kind: 'clear' | 'tangent' | 'penetrating' }
  | ({ readonly kind: 'hit' } & Contact);

const OUTCOME_OF_RELATION: Readonly<Record<Relation, SweepOutcome>> = {
  separate: { kind: 'clear' },
  tangent: { kind: 'tangent' },
  penetrating: { kind: 'penetrating' },
};

/** When, as a share of the displacement, a moving box overlaps a piece along every axis: from `enter` until `exit`. */
interface OverlapWindow {
  readonly enter: number;
  readonly exit: number;
  /** Some axis the move is square to leaves the two touching all the way, so they never strictly overlap. */
  readonly touching: boolean;
  /** The axis that opened the window last, and how fast the move runs along it. */
  readonly entering: { readonly axis: Axis; readonly speed: number } | undefined;
}

/**
 * The window the displacement leaves, or none once an axis shows the shapes never meet within it: the window only
 * narrows from there, so no later axis can open it again.
 */
const overlapWindow = (
  box: TurnedBox,
  displacement: Readonly<Vec3>,
  piece: ConvexPiece,
  slack: number,
): OverlapWindow | undefined => {
  let [enter, exit, touching] = [Number.NEGATIVE_INFINITY, Number.POSITIVE_INFINITY, false];
  let entering: OverlapWindow['entering'];
  const own = boxAxes(box);
  for (const axis of axesBetween(box, piece)) {
    const speed = dot(displacement, axis.direction);
    if (Math.abs(speed) <= STILL) {
      const overlap = overlapOn(box, own, axis);
      if (overlap < -CONTACT_EPSILON) {
        return undefined;
      }
      touching ||= overlap <= CONTACT_EPSILON;
      continue;
    }
    const centre = dot(box.centre, axis.direction);
    const reach = boxReach(box, own, axis.direction);
    const before = speed > 0 ? axis.low - (centre + reach) : axis.high - (centre - reach);
    const after = speed > 0 ? axis.high - (centre - reach) : axis.low - (centre + reach);
    const start = snapped(before) / speed;
    if (start > enter + slack) {
      enter = start;
      entering = { axis, speed };
    }
    exit = Math.min(exit, snapped(after) / speed);
    if (enter > exit + slack || exit < -slack || enter > 1 + slack) {
      return undefined;
    }
  }
  return { enter, exit, touching, entering };
};

/**
 * Sweeps a box through `displacement` against a piece. Where several axes first separate at the same instant, a face of
 * the piece decides before a face of the box, and that before an edge pair, then the lower index, so ties never depend
 * on the order shapes were given in.
 */
export const sweepBox = (box: TurnedBox, displacement: Readonly<Vec3>, piece: ConvexPiece): SweepOutcome => {
  const distance = lengthOf(...displacement);
  if (distance <= CONTACT_EPSILON) {
    return OUTCOME_OF_RELATION[boxRelation(box, piece)];
  }
  const slack = CONTACT_EPSILON / distance;
  const window = overlapWindow(box, displacement, piece, slack);
  if (!window) {
    return OUTCOME_OF_RELATION.separate;
  }
  const { enter, exit, touching, entering } = window;
  if (touching || enter >= exit - slack || exit <= slack) {
    return OUTCOME_OF_RELATION.tangent;
  }
  if (enter < -slack) {
    return OUTCOME_OF_RELATION.penetrating;
  }
  const { axis, speed } = entering!;
  const normal = scale(axis.direction, speed > 0 ? -1 : 1);
  return {
    kind: 'hit',
    fraction: Math.min(Math.max(enter, 0), 1),
    normal,
    feature: featureAt(axis.feature, normal, box, piece),
  };
};

/**
 * A face axis may come from the face behind the contact, so the feature is looked up by the contact normal: the piece's
 * face that points that way, else the box's face square to it, else the piece's vertex or edge meeting a box corner.
 */
const featureAt = (
  feature: ContactFeature,
  normal: Readonly<Vec3>,
  box: TurnedBox,
  piece: ConvexPiece,
): ContactFeature => {
  if (feature.kind !== 'face') {
    return feature;
  }
  const facing = piece.planes.findIndex((plane) => parallel(plane.normal, normal) && dot(plane.normal, normal) > 0);
  if (facing >= 0) {
    return { kind: 'face', plane: facing };
  }
  const square = boxAxes(box).findIndex((direction) => parallel(direction, normal));
  return square >= 0 ? { kind: 'box', axis: square as 0 | 1 | 2 } : { kind: 'vertex' };
};

/** Where a ray runs through a piece. */
export interface RayHit {
  /** Distance along the ray, in units of its direction, to where it enters; 0 when it starts inside. */
  readonly distance: number;
  /** Where it leaves. */
  readonly exit: number;
  /** Unit, out of the face it enters through; absent when it starts strictly inside. */
  readonly normal: Vec3 | undefined;
  /** The face it enters through, absent when it starts strictly inside. */
  readonly plane: number | undefined;
}

/** The stretch of a ray inside every half-space, and the face it entered through. */
interface RayWindow {
  readonly enter: number;
  readonly exit: number;
  readonly entering: number | undefined;
}

/** The stretch of the ray within `reach` that lies inside every half-space, or none when it runs along or beyond a face. */
const rayWindow = (
  origin: Readonly<Vec3>,
  direction: Readonly<Vec3>,
  piece: ConvexPiece,
  reach: number,
): RayWindow | undefined => {
  const speed = lengthOf(...direction);
  const slack = CONTACT_EPSILON / speed;
  let [enter, exit] = [Number.NEGATIVE_INFINITY, reach];
  let entering: number | undefined;
  for (const [index, { normal, offset }] of piece.planes.entries()) {
    const slope = dot(normal, direction);
    const room = snapped(offset - dot(normal, origin));
    if (Math.abs(slope) <= STILL * speed) {
      if (room <= 0) {
        return undefined;
      }
    } else if (slope > 0) {
      exit = Math.min(exit, room / slope);
    } else if (room / slope > enter + slack) {
      [enter, entering] = [room / slope, index];
    }
  }
  return { enter, exit, entering };
};

/**
 * Clips a ray against each face's half-space. A ray that only touches the surface, along a face or through an edge or a
 * vertex, crosses no interior and misses. `reach` bounds the ray in units of its direction.
 */
export const rayConvex = (
  origin: Readonly<Vec3>,
  direction: Readonly<Vec3>,
  piece: ConvexPiece,
  reach = Number.POSITIVE_INFINITY,
): RayHit | undefined => {
  const speed = lengthOf(...direction);
  const window = speed > STILL ? rayWindow(origin, direction, piece, reach) : undefined;
  if (!window) {
    return undefined;
  }
  const { enter, exit, entering } = window;
  const [distance, slack] = [Math.max(enter, 0), CONTACT_EPSILON / speed];
  if (exit - distance <= slack || distance > reach) {
    return undefined;
  }
  if (enter < -slack || entering === undefined) {
    return { distance, exit, normal: undefined, plane: undefined };
  }
  return { distance, exit, normal: piece.planes[entering]!.normal, plane: entering };
};
