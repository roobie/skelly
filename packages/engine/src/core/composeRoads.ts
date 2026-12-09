// The road router a composed site's roads ask lays its roads with: a least-cost search over a coarse grid of the
// shaped land, whose route ends where it meets the network laid so far, then pulled tight into a layout track. Why a
// network is routed rather than authored link by link: `packages/deadvox/docs/decisions/0010-composed-sites.md`,
// "Road networks".
import type { Rng } from './random.ts';
import type { RoadsAskDef } from './schema/scenarios.ts';
import { type Rect, segmentEntersRect } from './site.ts';

export type RoadPoint = readonly [x: number, z: number];

/** The land one roads ask routes over: its bounds, its grid, and the shaped ground before any road. */
export interface RoadLand {
  readonly bounds: Rect;
  readonly gridMetres: number;
  readonly height: (x: number, z: number) => number;
}

/** One road to route: its surface's width, the steepest rise along it, and what it may not enter. */
export interface RoadRoute {
  readonly width: number;
  readonly maxGrade: number;
  /** Rectangles the road's centre may not enter: what its surface may not, grown by half its width. */
  readonly closed: readonly Rect[];
}

/** Metres of level road that one metre of climb costs, so a route follows the contours rather than climbing. */
const CLIMB_COST = 8;

/**
 * Neighbour steps in grid cells: every step of up to three cells whose two counts share no factor, so a route can
 * bend gently and cross a slope at a shallow angle where a straight climb would break its grade.
 */
type Step = readonly [dx: number, dz: number];

const STEPS: readonly Step[] = [-3, -2, -1, 0, 1, 2, 3].flatMap((dx) =>
  [-3, -2, -1, 0, 1, 2, 3]
    .filter((dz) => (dx !== 0 || dz !== 0) && gcd(Math.abs(dx), Math.abs(dz)) === 1)
    .map((dz) => [dx, dz] as const),
);

function gcd(a: number, b: number): number {
  return b === 0 ? a : gcd(b, a % b);
}

/** A binary heap of node indices by cost, kept in two parallel arrays. */
interface NodeHeap {
  readonly nodes: number[];
  readonly costs: number[];
}

const pushNode = ({ nodes, costs }: NodeHeap, node: number, cost: number): void => {
  let i = nodes.length;
  nodes.push(node);
  costs.push(cost);
  while (i > 0) {
    const parent = (i - 1) >> 1;
    if (costs[parent]! <= cost) {
      break;
    }
    nodes[i] = nodes[parent]!;
    costs[i] = costs[parent]!;
    i = parent;
  }
  nodes[i] = node;
  costs[i] = cost;
};

const popNode = ({ nodes, costs }: NodeHeap): number => {
  const top = nodes[0]!;
  const lastNode = nodes.pop()!;
  const lastCost = costs.pop()!;
  if (nodes.length === 0) {
    return top;
  }
  let i = 0;
  let child = 1;
  while (child < nodes.length) {
    if (child + 1 < nodes.length && costs[child + 1]! < costs[child]!) {
      child += 1;
    }
    if (costs[child]! >= lastCost) {
      break;
    }
    nodes[i] = nodes[child]!;
    costs[i] = costs[child]!;
    i = child;
    child = 2 * i + 1;
  }
  nodes[i] = lastNode;
  costs[i] = lastCost;
  return top;
};

/** A roads ask's grid over its land, each node's ground read once and kept. */
export class RoadGrid {
  readonly land: RoadLand;
  readonly columns: number;
  readonly rows: number;
  private readonly heights: Float64Array;

  constructor(land: RoadLand) {
    this.land = land;
    const { bounds, gridMetres } = land;
    this.columns = Math.floor((bounds.x1 - bounds.x0) / gridMetres) + 1;
    this.rows = Math.floor((bounds.z1 - bounds.z0) / gridMetres) + 1;
    this.heights = new Float64Array(this.count).fill(Number.NaN);
  }

  get count(): number {
    return this.columns * this.rows;
  }

  point(node: number): RoadPoint {
    const { bounds, gridMetres } = this.land;
    return [bounds.x0 + (node % this.columns) * gridMetres, bounds.z0 + Math.floor(node / this.columns) * gridMetres];
  }

  /** The node nearest a point, or none past the grid. */
  nearest([x, z]: RoadPoint): number | undefined {
    const { bounds, gridMetres } = this.land;
    const column = Math.round((x - bounds.x0) / gridMetres);
    const row = Math.round((z - bounds.z0) / gridMetres);
    return column < 0 || row < 0 || column >= this.columns || row >= this.rows
      ? undefined
      : row * this.columns + column;
  }

  height(node: number): number {
    let value = this.heights[node]!;
    if (Number.isNaN(value)) {
      value = this.land.height(...this.point(node));
      this.heights[node] = value;
    }
    return value;
  }

  /** The nodes whose points stand within a rectangle, its edges included. */
  *within(rect: Rect): Generator<number> {
    const { bounds, gridMetres } = this.land;
    const c0 = Math.max(0, Math.ceil((rect.x0 - bounds.x0) / gridMetres));
    const c1 = Math.min(this.columns - 1, Math.floor((rect.x1 - bounds.x0) / gridMetres));
    const r0 = Math.max(0, Math.ceil((rect.z0 - bounds.z0) / gridMetres));
    const r1 = Math.min(this.rows - 1, Math.floor((rect.z1 - bounds.z0) / gridMetres));
    for (let row = r0; row <= r1; row++) {
      for (let column = c0; column <= c1; column++) {
        yield row * this.columns + column;
      }
    }
  }
}

const grown = (rect: Rect, by: number): Rect => ({
  x0: rect.x0 - by,
  z0: rect.z0 - by,
  x1: rect.x1 + by,
  z1: rect.z1 + by,
});

/** The bounds a road's centre may reach, so its surface stays on the land. */
const inside = (land: RoadLand, width: number): Rect => grown(land.bounds, -width / 2);

const at = (rect: Rect, [x, z]: RoadPoint): boolean => x >= rect.x0 && x <= rect.x1 && z >= rect.z0 && z <= rect.z1;

/** The rise per metre from one point to another over the land. */
const grade = (land: RoadLand, a: RoadPoint, b: RoadPoint): number =>
  Math.abs(land.height(...b) - land.height(...a)) / Math.hypot(b[0] - a[0], b[1] - a[1]);

/** Metres on a side of the buckets a route's closed rectangles are filed in, so a short run checks only its own. */
const BUCKET_METRES = 32;

/** Whether a road's centre may run straight between two points: on the land and clear of every closed rectangle. */
type Clearance = (a: RoadPoint, b: RoadPoint) => boolean;

/** The buckets a rectangle touches, each by its key; keys stay unique for land within a million metres of the origin. */
const bucketsOf = (rect: Rect): number[] => {
  const keys: number[] = [];
  for (let bx = Math.floor(rect.x0 / BUCKET_METRES); bx <= Math.floor(rect.x1 / BUCKET_METRES); bx++) {
    for (let bz = Math.floor(rect.z0 / BUCKET_METRES); bz <= Math.floor(rect.z1 / BUCKET_METRES); bz++) {
      keys.push(bx * 100_003 + bz);
    }
  }
  return keys;
};

const clearanceOf = (land: RoadLand, route: RoadRoute): Clearance => {
  const within = inside(land, route.width);
  const buckets = new Map<number, Rect[]>();
  for (const rect of route.closed) {
    for (const key of bucketsOf(rect)) {
      buckets.set(key, [...(buckets.get(key) ?? []), rect]);
    }
  }
  return (a, b) => {
    if (!(at(within, a) && at(within, b))) {
      return false;
    }
    const span: Rect = {
      x0: Math.min(a[0], b[0]),
      z0: Math.min(a[1], b[1]),
      x1: Math.max(a[0], b[0]),
      z1: Math.max(a[1], b[1]),
    };
    return !bucketsOf(span).some((key) => buckets.get(key)?.some((rect) => segmentEntersRect(a, b, rect)));
  };
};

/** The nodes a road's centre may stand on: on the land and clear of the closed ground. */
const openNodes = (grid: RoadGrid, route: RoadRoute): Uint8Array => {
  const open = new Uint8Array(grid.count);
  for (const node of grid.within(inside(grid.land, route.width))) {
    open[node] = 1;
  }
  for (const rect of route.closed) {
    for (const node of grid.within(rect)) {
      open[node] = 0;
    }
  }
  return open;
};

/** The open nodes on a laid road's centre line, which a new route may end on. */
const networkNodes = (grid: RoadGrid, open: Uint8Array, network: readonly (readonly RoadPoint[])[]): Uint8Array => {
  const marked = new Uint8Array(grid.count);
  const { gridMetres } = grid.land;
  for (const points of network) {
    for (let i = 1; i < points.length; i++) {
      const [ax, az] = points[i - 1]!;
      const [bx, bz] = points[i]!;
      const samples = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / (gridMetres / 2)));
      for (let s = 0; s <= samples; s++) {
        const node = grid.nearest([ax + ((bx - ax) * s) / samples, az + ((bz - az) * s) / samples]);
        if (node !== undefined && open[node]) {
          marked[node] = 1;
        }
      }
    }
  }
  return marked;
};

/** What a search may cross and must reach. */
interface Search {
  readonly open: Uint8Array;
  readonly goal: Uint8Array;
  readonly maxGrade: number;
  readonly clearance: Clearance;
}

/** What one step from a node to its neighbour costs, or none when the step leaves the grid, is closed or too steep. */
const stepCost = (
  grid: RoadGrid,
  { open, maxGrade, clearance }: Search,
  node: number,
  [dx, dz]: Step,
): number | undefined => {
  const c = (node % grid.columns) + dx;
  const r = Math.floor(node / grid.columns) + dz;
  const next = r * grid.columns + c;
  if (c < 0 || r < 0 || c >= grid.columns || r >= grid.rows || open[next] !== 1) {
    return undefined;
  }
  const length = Math.hypot(dx, dz) * grid.land.gridMetres;
  const climb = Math.abs(grid.height(next) - grid.height(node));
  return climb > maxGrade * length || !clearance(grid.point(node), grid.point(next))
    ? undefined
    : length + CLIMB_COST * climb;
};

/** The path back to the start through each node's predecessor. */
const pathTo = (from: Int32Array, node: number): number[] => {
  const path = [node];
  while (from[path.at(-1)!]! >= 0) {
    path.push(from[path.at(-1)!]!);
  }
  return path.reverse();
};

/**
 * The cheapest grid route from a start node to any goal node, over open nodes by clear steps only, so no step cuts a
 * closed corner, refusing any step steeper than the grade; none when no goal can be reached.
 */
const searchRoute = (grid: RoadGrid, search: Search, start: number): number[] | undefined => {
  const cost = new Float64Array(grid.count).fill(Number.POSITIVE_INFINITY);
  const from = new Int32Array(grid.count).fill(-1);
  const heap: NodeHeap = { nodes: [], costs: [] };
  cost[start] = 0;
  pushNode(heap, start, 0);
  while (heap.nodes.length > 0) {
    const node = popNode(heap);
    if (search.goal[node]) {
      return pathTo(from, node);
    }
    for (const step of STEPS) {
      const added = stepCost(grid, search, node, step);
      const next = node + step[1] * grid.columns + step[0];
      if (added !== undefined && cost[node]! + added < cost[next]!) {
        cost[next] = cost[node]! + added;
        from[next] = node;
        pushNode(heap, next, cost[next]!);
      }
    }
  }
  return undefined;
};

/**
 * A grid route pulled tight: from each point the route runs straight to the furthest later point it can reach clear
 * and within the grade, its points kept a grid step apart so the grade holds between every two of them.
 */
const pullTight = (
  land: RoadLand,
  { route, clearance }: { route: RoadRoute; clearance: Clearance },
  points: readonly RoadPoint[],
): RoadPoint[] => {
  const straight = (a: RoadPoint, b: RoadPoint): RoadPoint[] | undefined => {
    if (!clearance(a, b)) {
      return undefined;
    }
    const pieces = Math.max(1, Math.ceil(Math.hypot(b[0] - a[0], b[1] - a[1]) / land.gridMetres));
    const run: RoadPoint[] = [];
    let previous = a;
    for (let i = 1; i <= pieces; i++) {
      const point: RoadPoint = [a[0] + ((b[0] - a[0]) * i) / pieces, a[1] + ((b[1] - a[1]) * i) / pieces];
      if (grade(land, previous, point) > route.maxGrade) {
        return undefined;
      }
      run.push(point);
      previous = point;
    }
    return run;
  };
  const pulled: RoadPoint[] = [points[0]!];
  let i = 0;
  while (i < points.length - 1) {
    let reached = i + 1;
    let run: RoadPoint[] = [points[i + 1]!];
    for (let j = points.length - 1; j > i + 1; j--) {
      const found = straight(points[i]!, points[j]!);
      if (found) {
        reached = j;
        run = found;
        break;
      }
    }
    pulled.push(...run);
    i = reached;
  }
  return pulled;
};

/** The point of a polyline nearest a point, and how far it lies. */
const nearestOnLine = (points: readonly RoadPoint[], [x, z]: RoadPoint): { point: RoadPoint; distance: number } => {
  let point: RoadPoint = points[0]!;
  let distance = Math.hypot(point[0] - x, point[1] - z);
  for (let i = 1; i < points.length; i++) {
    const [ax, az] = points[i - 1]!;
    const [bx, bz] = points[i]!;
    const dx = bx - ax;
    const dz = bz - az;
    const length2 = dx * dx + dz * dz;
    const t = length2 === 0 ? 0 : Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / length2));
    const candidate: RoadPoint = [ax + t * dx, az + t * dz];
    const away = Math.hypot(candidate[0] - x, candidate[1] - z);
    if (away < distance) {
      distance = away;
      point = candidate;
    }
  }
  return { point, distance };
};

/** Where a road starts: the stub that reaches a door, a gate or the bounds, and the point its route leaves from. */
export interface RoadStart {
  /** The stub's points, which the road begins with and the router leaves unchecked. */
  readonly stub: readonly RoadPoint[];
  /** Where the route leaves from, at the stub's end. */
  readonly from: RoadPoint;
}

/** Why a road could not be routed, in words a review reads. */
export type RouteRefusal = 'start closed' | 'no network' | 'no route';

/**
 * A road from a start to the network: its stub, the route over the grid to the nearest laid road it can reach, and a
 * last straight run onto that road's centre line where the grade allows. Given `to`, it ends at that start instead,
 * for a through road's far exit.
 */
export const routeRoad = (
  grid: RoadGrid,
  route: RoadRoute,
  { start, network, to }: { start: RoadStart; network: readonly (readonly RoadPoint[])[]; to?: RoadStart },
): RoadPoint[] | RouteRefusal => {
  const { land } = grid;
  const open = openNodes(grid, route);
  const clearance = clearanceOf(land, route);
  const entry = (point: RoadPoint): number | undefined => {
    const node = grid.nearest(point);
    if (node === undefined) {
      return undefined;
    }
    const column = node % grid.columns;
    return [[0, 0] as const, ...STEPS]
      .filter(([dx]) => column + dx >= 0 && column + dx < grid.columns)
      .map(([dx, dz]) => node + dz * grid.columns + dx)
      .find(
        (n) =>
          n >= 0 &&
          n < grid.count &&
          open[n] === 1 &&
          clearance(point, grid.point(n)) &&
          (Math.hypot(grid.point(n)[0] - point[0], grid.point(n)[1] - point[1]) === 0 ||
            grade(land, point, grid.point(n)) <= route.maxGrade),
      );
  };
  const first = entry(start.from);
  const last = to && entry(to.from);
  if (first === undefined || (to && last === undefined)) {
    return 'start closed';
  }
  let goal: Uint8Array = new Uint8Array(grid.count);
  if (last === undefined) {
    goal = networkNodes(grid, open, network);
    if (!goal.includes(1)) {
      return 'no network';
    }
  } else {
    goal[last] = 1;
  }
  const nodes = searchRoute(grid, { open, goal, maxGrade: route.maxGrade, clearance }, first);
  if (!nodes) {
    return 'no route';
  }
  const routed: RoadPoint[] = [start.from, ...nodes.map((node) => grid.point(node))];
  if (to) {
    routed.push(to.from);
  } else {
    const end = routed.at(-1)!;
    const onto = network
      .map((points) => nearestOnLine(points, end))
      .reduce((best, next) => (next.distance < best.distance ? next : best));
    if (onto.distance > 0 && grade(land, end, onto.point) <= route.maxGrade && clearance(end, onto.point)) {
      routed.push(onto.point);
    }
  }
  return [...start.stub, ...pullTight(land, { route, clearance }, routed), ...(to ? [...to.stub].reverse() : [])];
};

/** The ground a road takes, as rectangles to reserve: its pieces no longer than `piece` metres, each grown by `reach`. */
export const roadPieces = (points: readonly RoadPoint[], reach: number, piece: number): Rect[] => {
  const rects: Rect[] = [];
  for (let i = 1; i < points.length; i++) {
    const [ax, az] = points[i - 1]!;
    const [bx, bz] = points[i]!;
    const parts = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / piece));
    for (let p = 0; p < parts; p++) {
      const x0 = ax + ((bx - ax) * p) / parts;
      const z0 = az + ((bz - az) * p) / parts;
      const x1 = ax + ((bx - ax) * (p + 1)) / parts;
      const z1 = az + ((bz - az) * (p + 1)) / parts;
      rects.push(
        grown({ x0: Math.min(x0, x1), z0: Math.min(z0, z1), x1: Math.max(x0, x1), z1: Math.max(z0, z1) }, reach),
      );
    }
  }
  return rects;
};

type Side = 'n' | 'e' | 's' | 'w';
const OPPOSITE: Record<Side, Side> = { n: 's', s: 'n', e: 'w', w: 'e' };
const SIDES: readonly Side[] = ['n', 'e', 's', 'w'];
const INWARD: Record<Side, RoadPoint> = { n: [0, 1], s: [0, -1], w: [1, 0], e: [-1, 0] };

type ThroughJoin = Extract<RoadsAskDef['roads'][number]['joins'][number], { kind: 'through' }>;

/**
 * The start of a road that leaves a point along a normal: out past the edge of what it leaves, a footprint its door
 * may stand within or a plan its gate stands on, then past half its width and half a grid step.
 */
export const startAt = (
  land: RoadLand,
  width: number,
  { at: point, normal, leaving }: { at: RoadPoint; normal: RoadPoint; leaving?: Rect },
): RoadStart => {
  const [nx, nz] = normal;
  // How far the point stands inside what it leaves, measured along the normal.
  const past = (n: number, p: number, low: number, high: number): number => Math.abs(n) * (n > 0 ? high - p : p - low);
  const within = leaving
    ? Math.max(0, past(nx, point[0], leaving.x0, leaving.x1), past(nz, point[1], leaving.z0, leaving.z1))
    : 0;
  const by = within + width / 2 + land.gridMetres / 2;
  return { stub: [point], from: [point[0] + nx * by, point[1] + nz * by] };
};

/**
 * A through road's two ends: an exit on a drawn side and one on the side opposite, each a drawn share of the way
 * along its side, each carried in from the bounds.
 */
export const drawThrough = (
  rng: Rng,
  land: RoadLand,
  width: number,
  { along }: ThroughJoin,
): [RoadStart, RoadStart] => {
  const { bounds } = land;
  const side = SIDES[rng.int(0, SIDES.length - 1)]!;
  const end = (on: Side): RoadStart => {
    const share = rng.range(along[0], along[1]);
    const x = bounds.x0 + share * (bounds.x1 - bounds.x0);
    const z = bounds.z0 + share * (bounds.z1 - bounds.z0);
    const exits: Record<Side, RoadPoint> = {
      n: [x, bounds.z0],
      s: [x, bounds.z1],
      w: [bounds.x0, z],
      e: [bounds.x1, z],
    };
    return startAt(land, width, { at: exits[on], normal: INWARD[on] });
  };
  return [end(side), end(OPPOSITE[side])];
};
