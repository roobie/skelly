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

/** One road class's routing: its surface's width, the steepest rise along it, and what it may not enter. */
export interface RoadRoute {
  readonly width: number;
  readonly maxGrade: number;
  /** Rectangles the road's centre may not enter: what its surface may not, grown by half its width. */
  readonly closed: readonly Rect[];
}

/** Metres of level road that one metre of climb costs, so a route follows the contours rather than climbing. */
const CLIMB_COST = 8;

/**
 * Sample points per grid step that a fractional point on a step's pieces can fall on: every step's pieces divide it
 * into two or three, so sixths of a step hold them all.
 */
const LATTICE = 6;

type Step = readonly [dx: number, dz: number];

/**
 * Neighbour steps in grid cells: every step of up to two cells whose two counts share no factor, sixteen headings, so
 * a route can cross a slope at a shallow angle where a straight climb would break its grade; pulling the route tight
 * then straightens it between them.
 */
const STEPS: readonly Step[] = [-2, -1, 0, 1, 2].flatMap((dx) =>
  [-2, -1, 0, 1, 2]
    .filter((dz) => (dx !== 0 || dz !== 0) && gcd(Math.abs(dx), Math.abs(dz)) === 1)
    .map((dz) => [dx, dz] as const),
);

/** How many pieces each step's grade is read over, so none is longer than a grid step: as `RoadGrid.climb` cuts it. */
const STEP_PIECES = STEPS.map(([dx, dz]) => Math.max(1, Math.ceil(Math.hypot(dx, dz) - 1e-9)));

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

/**
 * A roads ask's grid over its land, with every height it reads kept: a node's, and a point a sixth of a step apart on
 * the lattice the steps' pieces fall on.
 */
export class RoadGrid {
  readonly land: RoadLand;
  readonly columns: number;
  readonly rows: number;
  /** The ground on the lattice of sixths of a step, NaN until read. */
  private readonly lattice: Float64Array;
  private readonly latticeColumns: number;
  /** Each step from each node: its summed climb, which only prices it, and its steepest piece's grade; NaN until read. */
  private readonly climbs: Float32Array;
  private readonly steepness: Float64Array;

  constructor(land: RoadLand) {
    this.land = land;
    const { bounds, gridMetres } = land;
    this.columns = Math.floor((bounds.x1 - bounds.x0) / gridMetres) + 1;
    this.rows = Math.floor((bounds.z1 - bounds.z0) / gridMetres) + 1;
    this.latticeColumns = (this.columns - 1) * LATTICE + 1;
    this.lattice = new Float64Array(this.latticeColumns * ((this.rows - 1) * LATTICE + 1)).fill(Number.NaN);
    this.climbs = new Float32Array(this.count * STEPS.length).fill(Number.NaN);
    this.steepness = new Float64Array(this.count * STEPS.length).fill(Number.NaN);
  }

  get count(): number {
    return this.columns * this.rows;
  }

  /**
   * The search's working arrays, shared by every search over the grid rather than allocated per road: a node's cost
   * and predecessor hold only where `reached` carries this search's number, and it is expanded once `done` does.
   */
  searchSpace(): { cost: Float64Array; from: Int32Array; reached: Uint32Array; done: Uint32Array; search: number } {
    this.space ??= {
      cost: new Float64Array(this.count),
      from: new Int32Array(this.count),
      reached: new Uint32Array(this.count),
      done: new Uint32Array(this.count),
      search: 0,
    };
    this.space.search += 1;
    return this.space;
  }

  private space:
    | { cost: Float64Array; from: Int32Array; reached: Uint32Array; done: Uint32Array; search: number }
    | undefined;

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
    return this.latticeHeight((node % this.columns) * LATTICE, Math.floor(node / this.columns) * LATTICE);
  }

  /** The ground at a point, kept when the point lies on the lattice of sixths of a step within the grid. */
  heightAt([x, z]: RoadPoint): number {
    const { bounds, gridMetres } = this.land;
    const u = ((x - bounds.x0) / gridMetres) * LATTICE;
    const v = ((z - bounds.z0) / gridMetres) * LATTICE;
    const iu = Math.round(u);
    const iv = Math.round(v);
    const onLattice =
      Math.abs(u - iu) <= 1e-6 &&
      Math.abs(v - iv) <= 1e-6 &&
      iu >= 0 &&
      iv >= 0 &&
      iu < this.latticeColumns &&
      iv <= (this.rows - 1) * LATTICE;
    return onLattice ? this.latticeHeight(iu, iv) : this.land.height(x, z);
  }

  private latticeHeight(iu: number, iv: number): number {
    const slot = iv * this.latticeColumns + iu;
    let value = this.lattice[slot]!;
    if (Number.isNaN(value)) {
      const { bounds, gridMetres } = this.land;
      value = this.land.height(bounds.x0 + (iu * gridMetres) / LATTICE, bounds.z0 + (iv * gridMetres) / LATTICE);
      this.lattice[slot] = value;
    }
    return value;
  }

  /**
   * The climb of a straight run between two points, summed over pieces no longer than a grid step, or none when a piece
   * rises steeper than the grade. A step's ends alone would miss a ridge narrower than the step.
   */
  climb(a: RoadPoint, b: RoadPoint, maxGrade: number): number | undefined {
    const [climb, steepest] = this.measure(a, b);
    return steepest > maxGrade + 1e-9 ? undefined : climb;
  }

  /** A step's climb from a node, as `climb` reads it, or none when a piece is steeper than the grade; read once. */
  stepClimb(node: number, step: number, maxGrade: number): number | undefined {
    const slot = node * STEPS.length + step;
    if (Number.isNaN(this.steepness[slot]!)) {
      // The step's pieces read the lattice by whole sixths: a step of n pieces moves 6 / n sixths a piece each way.
      const [dx, dz] = STEPS[step]!;
      const pieces = STEP_PIECES[step]!;
      const piece = (Math.hypot(dx, dz) * this.land.gridMetres) / pieces;
      const u = (node % this.columns) * LATTICE;
      const v = Math.floor(node / this.columns) * LATTICE;
      let climb = 0;
      let steepest = 0;
      let previous = this.latticeHeight(u, v);
      for (let i = 1; i <= pieces; i++) {
        const next = this.latticeHeight(u + (dx * LATTICE * i) / pieces, v + (dz * LATTICE * i) / pieces);
        const rise = Math.abs(next - previous);
        climb += rise;
        steepest = Math.max(steepest, rise / piece);
        previous = next;
      }
      this.climbs[slot] = climb;
      this.steepness[slot] = steepest;
    }
    return this.steepness[slot]! > maxGrade + 1e-9 ? undefined : this.climbs[slot]!;
  }

  /** A straight run's summed climb and the grade of its steepest piece, its pieces no longer than a grid step. */
  private measure(a: RoadPoint, b: RoadPoint): [climb: number, steepest: number] {
    const length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    const pieces = Math.max(1, Math.ceil(length / this.land.gridMetres - 1e-9));
    const piece = length / pieces;
    let climb = 0;
    let steepest = 0;
    let previous = this.heightAt(a);
    for (let i = 1; i <= pieces; i++) {
      const next = this.heightAt([a[0] + ((b[0] - a[0]) * i) / pieces, a[1] + ((b[1] - a[1]) * i) / pieces]);
      const rise = Math.abs(next - previous);
      climb += rise;
      steepest = Math.max(steepest, piece === 0 ? 0 : rise / piece);
      previous = next;
    }
    return [climb, steepest];
  }

  /** The nodes whose points stand within a rectangle, its edges included. */
  *within(rect: Rect): Generator<number> {
    const [c0, c1, r0, r1] = this.span(rect, Math.ceil, Math.floor);
    for (let row = r0; row <= r1; row++) {
      for (let column = c0; column <= c1; column++) {
        yield row * this.columns + column;
      }
    }
  }

  /** The cells, each a node and the step east and south of it, that a rectangle touches. */
  *cells(rect: Rect): Generator<number> {
    const [c0, c1, r0, r1] = this.span(rect, Math.floor, Math.floor);
    for (let row = r0; row <= r1; row++) {
      for (let column = c0; column <= c1; column++) {
        yield row * this.columns + column;
      }
    }
  }

  private span(
    rect: Rect,
    low: (n: number) => number,
    high: (n: number) => number,
  ): [c0: number, c1: number, r0: number, r1: number] {
    const { bounds, gridMetres } = this.land;
    return [
      Math.max(0, low((rect.x0 - bounds.x0) / gridMetres)),
      Math.min(this.columns - 1, high((rect.x1 - bounds.x0) / gridMetres)),
      Math.max(0, low((rect.z0 - bounds.z0) / gridMetres)),
      Math.min(this.rows - 1, high((rect.z1 - bounds.z0) / gridMetres)),
    ];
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

const spanOf = (a: RoadPoint, b: RoadPoint): Rect => ({
  x0: Math.min(a[0], b[0]),
  z0: Math.min(a[1], b[1]),
  x1: Math.max(a[0], b[0]),
  z1: Math.max(a[1], b[1]),
});

/**
 * The roads laid so far, which a new road ends on: their centre lines, and the grid nodes those lines pass nearest, a
 * route's goal.
 */
export interface RoadNetwork {
  readonly lines: RoadPoint[][];
  readonly marks: Uint8Array;
  /** Each node's straight distance in metres to the nearest marked node, worked out again once a road is added. */
  distance?: Float64Array | undefined;
}

/**
 * One line of an exact squared distance transform (Felzenszwalb and Huttenlocher's lower envelope of parabolas): each
 * cell's least squared distance to a cell plus that cell's value.
 */
const squaredLine = (f: Float64Array): Float64Array => {
  const n = f.length;
  const d = new Float64Array(n);
  const v = new Int32Array(n);
  const z = new Float64Array(n + 1);
  let k = -1;
  for (let q = 0; q < n; q++) {
    if (f[q] === Number.POSITIVE_INFINITY) {
      continue;
    }
    let s = Number.NEGATIVE_INFINITY;
    while (k >= 0) {
      s = (f[q]! + q * q - (f[v[k]!]! + v[k]! * v[k]!)) / (2 * q - 2 * v[k]!);
      if (s > z[k]!) {
        break;
      }
      k -= 1;
    }
    k += 1;
    v[k] = q;
    z[k] = k === 0 ? Number.NEGATIVE_INFINITY : s;
    z[k + 1] = Number.POSITIVE_INFINITY;
  }
  if (k < 0) {
    return d.fill(Number.POSITIVE_INFINITY);
  }
  let j = 0;
  for (let q = 0; q < n; q++) {
    while (z[j + 1]! < q) {
      j += 1;
    }
    d[q] = (q - v[j]!) ** 2 + f[v[j]!]!;
  }
  return d;
};

/** Grid nodes on a side of the blocks the network's distance is worked out over. */
const BLOCK = 2;

/**
 * Each node's distance in metres to the nearest marked node, never more than the true one: the distance between the
 * centres of its block and the nearest block holding a mark, less a block's diagonal, which both ends can stand off
 * their centres by between them. Worked out over blocks, it costs little to redo each time a road is added.
 */
const markDistance = (grid: RoadGrid, marks: Uint8Array): Float64Array => {
  const { columns, rows } = grid;
  const blockColumns = Math.ceil(columns / BLOCK);
  const blockRows = Math.ceil(rows / BLOCK);
  const has = new Uint8Array(blockColumns * blockRows);
  marks.forEach((mark, node) => {
    if (mark) {
      has[Math.floor(Math.floor(node / columns) / BLOCK) * blockColumns + Math.floor((node % columns) / BLOCK)] = 1;
    }
  });
  const slack = Math.SQRT2 * BLOCK;
  // An exact squared distance transform over the blocks, along rows and then along columns.
  const squared = new Float64Array(blockColumns * blockRows);
  const row = new Float64Array(blockColumns);
  for (let r = 0; r < blockRows; r++) {
    for (let c = 0; c < blockColumns; c++) {
      row[c] = has[r * blockColumns + c] ? 0 : Number.POSITIVE_INFINITY;
    }
    squared.set(squaredLine(row), r * blockColumns);
  }
  const column = new Float64Array(blockRows);
  const near = new Float64Array(blockColumns * blockRows);
  for (let c = 0; c < blockColumns; c++) {
    for (let r = 0; r < blockRows; r++) {
      column[r] = squared[r * blockColumns + c]!;
    }
    const done = squaredLine(column);
    for (let r = 0; r < blockRows; r++) {
      near[r * blockColumns + c] = Math.max(0, Math.sqrt(done[r]!) * BLOCK - slack) * grid.land.gridMetres;
    }
  }
  const distance = new Float64Array(grid.count);
  for (let node = 0; node < grid.count; node++) {
    distance[node] =
      near[Math.floor(Math.floor(node / columns) / BLOCK) * blockColumns + Math.floor((node % columns) / BLOCK)]!;
  }
  return distance;
};

/** Adds a laid road to the network. */
export const joinNetwork = (grid: RoadGrid, network: RoadNetwork, points: readonly RoadPoint[]): void => {
  network.lines.push([...points]);
  network.distance = undefined;
  for (let i = 1; i < points.length; i++) {
    const [ax, az] = points[i - 1]!;
    const [bx, bz] = points[i]!;
    const samples = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az) / (grid.land.gridMetres / 2)));
    for (let s = 0; s <= samples; s++) {
      const node = grid.nearest([ax + ((bx - ax) * s) / samples, az + ((bz - az) * s) / samples]);
      if (node !== undefined) {
        network.marks[node] = 1;
      }
    }
  }
};

/** A network over a grid holding the roads laid before it. */
export const roadNetwork = (grid: RoadGrid, laid: readonly (readonly RoadPoint[])[]): RoadNetwork => {
  const network: RoadNetwork = { lines: [], marks: new Uint8Array(grid.count) };
  for (const points of laid) {
    joinNetwork(grid, network, points);
  }
  return network;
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

/** One road to route with a class's router. */
export interface RoadRequest {
  readonly start: RoadStart;
  readonly network: RoadNetwork;
  /** A through road's far exit, where the road ends instead of on the network. */
  readonly to?: RoadStart;
  /** The positions in the class's closed list a road to its own target may enter: the target's own reservations. */
  readonly opened?: readonly number[];
  /** Ground closed to this road alone, grown by half its width as the class's is: its target's footprint or plan. */
  readonly shut?: Rect;
}

/** Routes a class's roads, over its closed ground filed once by grid cell. */
export interface RoadRouter {
  readonly route: (request: RoadRequest) => RoadPoint[] | RouteRefusal;
}

/** What one route may cross: the class's ground with its request's own openings and closing. */
interface Passage {
  readonly grid: RoadGrid;
  readonly maxGrade: number;
  readonly open: (node: number) => boolean;
  readonly clear: (a: RoadPoint, b: RoadPoint) => boolean;
  /** Whether a step from a node is clear, as `clear` reads its two nodes. */
  readonly stepClear: (node: number, step: number) => boolean;
}

const STEP_COUNT = STEPS.length;
const stepAt = (step: number): Step => STEPS[step]!;
const NONE: ReadonlySet<number> = new Set();

/** Each step's length in grid steps. */
const STEP_LENGTHS = STEPS.map(([dx, dz]) => Math.hypot(dx, dz));

/** What one step from a node to its neighbour costs, or none when the step leaves the grid, is closed or too steep. */
const stepCost = (passage: Passage, node: number, step: number): number | undefined => {
  const { grid, maxGrade, open, stepClear } = passage;
  const [dx, dz] = STEPS[step]!;
  const c = (node % grid.columns) + dx;
  const r = Math.floor(node / grid.columns) + dz;
  if (c < 0 || r < 0 || c >= grid.columns || r >= grid.rows || !open(r * grid.columns + c)) {
    return undefined;
  }
  const climb = grid.stepClimb(node, step, maxGrade);
  return climb === undefined || !stepClear(node, step)
    ? undefined
    : STEP_LENGTHS[step]! * grid.land.gridMetres + CLIMB_COST * climb;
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
 * The cheapest grid route from a start node to a goal node, over open nodes by clear steps only, so no step cuts a
 * closed corner, refusing any step one of whose pieces is steeper than the grade; none when no goal can be reached.
 * A guess of the cost left guides the search, never more than the cheapest route's: the straight distance to the
 * nearest goal, and to a single goal its climb too, as no step costs less than its length and its climb's price.
 */
const searchRoute = (
  passage: Passage,
  { start, goal, guess }: { start: number; goal: (node: number) => boolean; guess: (node: number) => number },
): number[] | undefined => {
  const { grid } = passage;
  const { cost, from, reached, done, search } = grid.searchSpace();
  const costOf = (node: number): number => (reached[node] === search ? cost[node]! : Number.POSITIVE_INFINITY);
  const heap: NodeHeap = { nodes: [], costs: [] };
  cost[start] = 0;
  from[start] = -1;
  reached[start] = search;
  pushNode(heap, start, guess(start));
  while (heap.nodes.length > 0) {
    const node = popNode(heap);
    if (done[node] === search) {
      continue;
    }
    done[node] = search;
    if (goal(node)) {
      return pathTo(from, node);
    }
    for (let step = 0; step < STEPS.length; step++) {
      const added = stepCost(passage, node, step);
      const next = node + STEPS[step]![1] * grid.columns + STEPS[step]![0];
      if (added !== undefined && cost[node]! + added < costOf(next)) {
        cost[next] = cost[node]! + added;
        from[next] = node;
        reached[next] = search;
        pushNode(heap, next, cost[next]! + guess(next));
      }
    }
  }
  return undefined;
};

/**
 * A route pulled tight: from each point it runs straight on as far as a run stays clear and within the grade, keeping
 * only the points where it bends. Every two neighbouring points of the route already make such a run.
 */
const pullTight = ({ grid, maxGrade, clear }: Passage, points: readonly RoadPoint[]): RoadPoint[] => {
  const straight = (a: RoadPoint, b: RoadPoint): boolean => clear(a, b) && grid.climb(a, b, maxGrade) !== undefined;
  const pulled: RoadPoint[] = [points[0]!];
  let i = 0;
  while (i < points.length - 1) {
    let reached = i + 1;
    while (reached + 1 < points.length && straight(points[i]!, points[reached + 1]!)) {
      reached += 1;
    }
    const point = points[reached]!;
    const last = pulled.at(-1)!;
    if (point[0] !== last[0] || point[1] !== last[1]) {
      pulled.push(point);
    }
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

/** The open node nearest a point that a straight run from the point reaches clear and within the grade. */
const entry = (passage: Passage, point: RoadPoint): number | undefined => {
  const { grid, maxGrade, open, clear } = passage;
  const node = grid.nearest(point);
  if (node === undefined) {
    return undefined;
  }
  const column = node % grid.columns;
  return [[0, 0] as const, ...STEPS]
    .filter(([dx]) => column + dx >= 0 && column + dx < grid.columns)
    .map(([dx, dz]) => node + dz * grid.columns + dx)
    .filter((n) => n >= 0 && n < grid.count)
    .map((n) => ({ n, away: Math.hypot(grid.point(n)[0] - point[0], grid.point(n)[1] - point[1]) }))
    .sort((a, b) => a.away - b.away)
    .find(
      ({ n, away }) =>
        open(n) &&
        clear(point, grid.point(n)) &&
        (away === 0 || grid.climb(point, grid.point(n), maxGrade) !== undefined),
    )?.n;
};

/**
 * The closed rectangles filed by grid cell, and a test of whether a straight run enters one, each rectangle tested once
 * per run, skipping those a request has opened.
 */
const closedFiling = (grid: RoadGrid, closed: readonly Rect[]) => {
  const cover = new Uint16Array(grid.count);
  const filed: number[][] = Array.from({ length: grid.count }, () => []);
  closed.forEach((rect, index) => {
    for (const node of grid.within(rect)) {
      cover[node] = cover[node]! + 1;
    }
    for (const cell of grid.cells(rect)) {
      filed[cell]!.push(index);
    }
  });
  const seen = new Int32Array(closed.length);
  let check = 0;
  const inCell = (cell: number, a: RoadPoint, b: RoadPoint, lifted: ReadonlySet<number>): boolean => {
    for (const index of filed[cell]!) {
      if (seen[index] !== check && !lifted.has(index)) {
        seen[index] = check;
        if (segmentEntersRect(a, b, closed[index]!)) {
          return true;
        }
      }
    }
    return false;
  };
  const enters = (a: RoadPoint, b: RoadPoint, lifted: ReadonlySet<number>): boolean => {
    check += 1;
    const { bounds, gridMetres } = grid.land;
    const c0 = Math.max(0, Math.floor((Math.min(a[0], b[0]) - bounds.x0) / gridMetres));
    const c1 = Math.min(grid.columns - 1, Math.floor((Math.max(a[0], b[0]) - bounds.x0) / gridMetres));
    const r0 = Math.max(0, Math.floor((Math.min(a[1], b[1]) - bounds.z0) / gridMetres));
    const r1 = Math.min(grid.rows - 1, Math.floor((Math.max(a[1], b[1]) - bounds.z0) / gridMetres));
    for (let row = r0; row <= r1; row++) {
      for (let column = c0; column <= c1; column++) {
        if (inCell(row * grid.columns + column, a, b, lifted)) {
          return true;
        }
      }
    }
    return false;
  };
  return { cover, enters };
};

/**
 * A request's own ground over the class's: the nodes open to it, its target's reservations opened where nothing else
 * closes them and its footprint shut, and the nodes within a step's reach of either, whose steps it reads afresh.
 */
const requestGround = (
  grid: RoadGrid,
  {
    land,
    cover,
    classOpen,
    closed,
  }: { land: Rect; cover: Uint16Array; classOpen: Uint8Array; closed: readonly Rect[] },
  { opened, shut }: { opened: readonly number[]; shut: Rect | undefined },
): { open: Uint8Array; own: Uint8Array } => {
  const open = classOpen.slice();
  const own = new Uint8Array(grid.count);
  const reach = 2 * grid.land.gridMetres;
  const uncovered = new Uint16Array(grid.count);
  for (const index of opened) {
    for (const node of grid.within(closed[index]!)) {
      uncovered[node] = uncovered[node]! + 1;
      if (uncovered[node] === cover[node] && at(land, grid.point(node))) {
        open[node] = 1;
      }
    }
    for (const node of grid.within(grown(closed[index]!, reach))) {
      own[node] = 1;
    }
  }
  for (const node of shut ? grid.within(shut) : []) {
    open[node] = 0;
  }
  for (const node of shut ? grid.within(grown(shut, reach)) : []) {
    own[node] = 1;
  }
  return { open, own };
};

/**
 * A class's router. Its closed ground is filed once, and each step's clearance for the class is read once and kept; a
 * request opens its own target's reservations and shuts its target's footprint for its one route.
 */
export const roadRouter = (grid: RoadGrid, { width, maxGrade, closed }: RoadRoute): RoadRouter => {
  const land = inside(grid.land, width);
  const { cover, enters } = closedFiling(grid, closed);
  const classOpen = new Uint8Array(grid.count);
  for (const node of grid.within(land)) {
    classOpen[node] = cover[node] === 0 ? 1 : 0;
  }
  // Each step's clearance for the class: unread, clear or blocked.
  const steps = new Uint8Array(grid.count * STEP_COUNT);
  const stepEnds = (node: number, step: number): [RoadPoint, RoadPoint] => {
    const [x, z] = grid.point(node);
    const [dx, dz] = stepAt(step);
    return [
      [x, z],
      [x + dx * grid.land.gridMetres, z + dz * grid.land.gridMetres],
    ];
  };
  const classClear = (node: number, step: number): boolean => {
    const slot = node * STEP_COUNT + step;
    if (steps[slot] === 0) {
      steps[slot] = enters(...stepEnds(node, step), NONE) ? 2 : 1;
    }
    return steps[slot] === 1;
  };
  const route = ({ start, network, to, opened = [], shut }: RoadRequest): RoadPoint[] | RouteRefusal => {
    const lifted = new Set(opened);
    const { open, own } = requestGround(grid, { land, cover, classOpen, closed }, { opened, shut });
    const shuts = (a: RoadPoint, b: RoadPoint): boolean => shut !== undefined && segmentEntersRect(a, b, shut);
    const passage: Passage = {
      grid,
      maxGrade,
      open: (node) => open[node] === 1,
      clear: (a, b) => at(land, a) && at(land, b) && !shuts(a, b) && !enters(a, b, lifted),
      stepClear: (node, step) => {
        const clear = classClear(node, step);
        if (own[node] === 0) {
          return clear;
        }
        const [a, b] = stepEnds(node, step);
        return !shuts(a, b) && (clear || (lifted.size > 0 && !enters(a, b, lifted)));
      },
    };
    return routeWith(passage, { start, network, ...(to ? { to } : {}) });
  };
  return { route };
};

/** What a search aims at: the far exit's node, or else any node the network passes, and the straight distance there. */
const aimOf = (
  passage: Passage,
  network: RoadNetwork,
  last: number | undefined,
): { goal: (node: number) => boolean; guess: (node: number) => number } => {
  const { grid } = passage;
  if (last === undefined) {
    network.distance ??= markDistance(grid, network.marks);
    const { distance, marks } = network;
    // A node beside the network ends a route only where its run onto the laid road's line is open.
    return {
      goal: (node) => marks[node] === 1 && ontoNetwork(passage, network, grid.point(node)) !== undefined,
      guess: (node) => distance[node]!,
    };
  }
  // Any route to the far exit is at least as long as the straight line there and climbs at least the height between.
  const [ax, az] = grid.point(last);
  const ah = grid.height(last);
  return {
    goal: (node) => node === last,
    guess: (node) => {
      const [x, z] = grid.point(node);
      return Math.sqrt((ax - x) ** 2 + (az - z) ** 2) + CLIMB_COST * Math.abs(ah - grid.height(node));
    },
  };
};

/**
 * A route's last straight run onto the nearest laid road's centre line: none when its end is on it already, or no run
 * at all when the way there is closed or steeper than the grade, since a road that stops short of the line can stop
 * short of the laid road's surface too.
 */
const ontoNetwork = (
  { grid, maxGrade, clear }: Passage,
  network: RoadNetwork,
  end: RoadPoint,
): RoadPoint[] | undefined => {
  const onto = network.lines
    .map((points) => nearestOnLine(points, end))
    .reduce((best, next) => (next.distance < best.distance ? next : best));
  if (onto.distance === 0) {
    return [];
  }
  return clear(end, onto.point) && grid.climb(end, onto.point, maxGrade) !== undefined ? [onto.point] : undefined;
};

/** A road over a request's passage: its stub, its route, and its end on the network or at the far exit. */
const routeWith = (
  passage: Passage,
  { start, network, to }: Pick<RoadRequest, 'start' | 'network' | 'to'>,
): RoadPoint[] | RouteRefusal => {
  const { grid } = passage;
  const first = entry(passage, start.from);
  const last = to && entry(passage, to.from);
  if (first === undefined || (to && last === undefined)) {
    return 'start closed';
  }
  if (last === undefined && !network.marks.includes(1)) {
    return 'no network';
  }
  const nodes = searchRoute(passage, { start: first, ...aimOf(passage, network, last) });
  if (!nodes) {
    return 'no route';
  }
  const routed: RoadPoint[] = [start.from, ...nodes.map((node) => grid.point(node))];
  // The goal took only a node whose run onto the network is open, so the run is there.
  routed.push(...(to ? [to.from] : ontoNetwork(passage, network, routed.at(-1)!)!));
  return [...start.stub, ...pullTight(passage, routed), ...(to ? [...to.stub].reverse() : [])];
};

/**
 * The ground a road takes, as rectangles to reserve, each grown by `reach`: a run along an axis is one rectangle, and a
 * slanting run is cut into pieces each no wider across its lesser extent than twice the reach, so no piece claims much
 * more than the road's own surface.
 */
export const roadPieces = (points: readonly RoadPoint[], reach: number): Rect[] => {
  const rects: Rect[] = [];
  for (let i = 1; i < points.length; i++) {
    const [ax, az] = points[i - 1]!;
    const [bx, bz] = points[i]!;
    const parts = Math.max(1, Math.ceil(Math.min(Math.abs(bx - ax), Math.abs(bz - az)) / (2 * reach)));
    for (let p = 0; p < parts; p++) {
      const x0 = ax + ((bx - ax) * p) / parts;
      const z0 = az + ((bz - az) * p) / parts;
      const x1 = ax + ((bx - ax) * (p + 1)) / parts;
      const z1 = az + ((bz - az) * (p + 1)) / parts;
      rects.push(grown(spanOf([x0, z0], [x1, z1]), reach));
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
