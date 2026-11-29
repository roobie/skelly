import type { CanonicalTerrain } from './canonicalTerrain.ts';
import type { Registry } from './content.ts';
import { CHUNK, type Vec3 } from './coords.ts';
import { freezeSnapshot } from './snapshotData.ts';

export interface SmokeTuning {
  grainBlocks: number;
  stepGameSeconds: number;
  emissionPerGameSecond: number;
  riseFraction: number;
  decayFraction: number;
  cutoff: number;
  sightDepth: number;
}

interface Sample {
  cell: Vec3;
  density: number;
}

export interface SavedSmoke {
  remainderGameSeconds: number;
  entries: Sample[];
  pending: Sample[];
}

interface SmokeColumn {
  x: number;
  z: number;
  baseY: number;
  current: Float64Array;
  next: Float64Array;
  pending: Float64Array;
  /** Each air interval has its own ceiling, so a multi-storey column cannot bridge a floor. */
  ceilings: Float64Array;
  ceilingsValid: boolean;
  first: number;
  last: number;
}

const order = (a: Pick<Sample, 'cell'>, b: Pick<Sample, 'cell'>): number =>
  a.cell[0] - b.cell[0] || a.cell[1] - b.cell[1] || a.cell[2] - b.cell[2];
const neighbours: readonly Vec3[] = [
  [0, 1, 0],
  [-1, 0, 0],
  [1, 0, 0],
  [0, 0, -1],
  [0, 0, 1],
];

const resizeColumn = (column: SmokeColumn, minY: number, maxY: number): void => {
  if (column.baseY === minY && column.current.length === maxY - minY) {
    return;
  }
  const offset = column.baseY - minY;
  const current = new Float64Array(maxY - minY);
  const pending = new Float64Array(maxY - minY);
  current.set(column.current, offset);
  pending.set(column.pending, offset);
  column.current = current;
  column.pending = pending;
  column.next = new Float64Array(maxY - minY);
  column.ceilings = new Float64Array(maxY - minY);
  column.ceilingsValid = false;
  column.baseY = minY;
  column.first += offset;
  column.last += offset;
};

/** Amount in air, independent of publication, physical ray queries and flame presentation. */
export class Smoke {
  private readonly columns = new Map<number, Map<number, SmokeColumn>>();
  private occupied = 0;
  private pendingSamples = 0;
  private remainderGameSeconds = 0;
  private terrain: CanonicalTerrain | undefined;
  private registry: Registry | undefined;
  private unwatch: (() => void) | undefined;
  private minY = 0;
  private maxY = 0;
  version = 0;

  get active(): boolean {
    return this.occupied > 0 || this.pendingSamples > 0;
  }

  *samples(): IterableIterator<Sample> {
    for (const column of this.allColumns()) {
      for (let index = column.first; index <= column.last; index++) {
        const density = column.current[index]!;
        if (density > 0) {
          yield { cell: [column.x, column.baseY + index, column.z], density };
        }
      }
    }
  }

  *densityColumns(): IterableIterator<{
    readonly x: number;
    readonly z: number;
    readonly baseY: number;
    readonly first: number;
    readonly last: number;
    readonly density: Readonly<ArrayLike<number>>;
  }> {
    for (const column of this.allColumns()) {
      if (column.first <= column.last) {
        yield {
          x: column.x,
          z: column.z,
          baseY: column.baseY,
          first: column.first,
          last: column.last,
          density: column.current,
        };
      }
    }
  }

  private *allColumns(): IterableIterator<SmokeColumn> {
    for (const rows of this.columns.values()) {
      yield* rows.values();
    }
  }

  private columnAt(x: number, y: number, z: number): SmokeColumn {
    let rows = this.columns.get(x);
    if (!rows) {
      rows = new Map();
      this.columns.set(x, rows);
    }
    let column = rows.get(z);
    if (!column) {
      const baseY = this.terrain ? this.minY : y;
      const height = this.terrain ? this.maxY - this.minY : 1;
      column = {
        x,
        z,
        baseY,
        current: new Float64Array(height),
        next: new Float64Array(height),
        pending: new Float64Array(height),
        ceilings: new Float64Array(height),
        ceilingsValid: false,
        first: Number.POSITIVE_INFINITY,
        last: Number.NEGATIVE_INFINITY,
      };
      rows.set(z, column);
    } else if (!this.terrain) {
      resizeColumn(column, Math.min(y, column.baseY), Math.max(y + 1, column.baseY + column.current.length));
    }
    return column;
  }

  private prepare(terrain: CanonicalTerrain, registry: Registry): void {
    if (terrain !== this.terrain || registry !== this.registry) {
      this.unwatch?.();
      this.minY = terrain.terrain.scale.minCy * CHUNK;
      this.maxY = (terrain.terrain.scale.maxCy + 1) * CHUNK;
      for (const column of this.allColumns()) {
        if (column.baseY < this.minY || column.baseY + column.current.length > this.maxY) {
          throw new Error('Smoke outside world height');
        }
        resizeColumn(column, this.minY, this.maxY);
        column.ceilingsValid = false;
      }
      this.terrain = terrain;
      this.registry = registry;
      this.unwatch = terrain.world.watchChunks((cx, _cy, cz, cell) => this.invalidate(cx, cz, cell));
    }
    for (const column of this.allColumns()) {
      this.refreshCeilings(column);
    }
  }

  private invalidate(cx: number, cz: number, cell?: Readonly<Vec3>): void {
    if (cell) {
      const column = this.columns.get(cell[0])?.get(cell[2]);
      if (column) {
        column.ceilingsValid = false;
      }
      return;
    }
    for (let x = cx * CHUNK; x < (cx + 1) * CHUNK; x++) {
      const rows = this.columns.get(x);
      if (!rows) {
        continue;
      }
      for (let z = cz * CHUNK; z < (cz + 1) * CHUNK; z++) {
        const column = rows.get(z);
        if (column) {
          column.ceilingsValid = false;
        }
      }
    }
  }

  private refreshCeilings(column: SmokeColumn): void {
    if (column.ceilingsValid) {
      return;
    }
    let ceiling = this.maxY;
    for (let index = column.ceilings.length - 1; index >= 0; index--) {
      const y = column.baseY + index;
      if (this.registry!.blocks[this.terrain!.getBlock(column.x, y, column.z)]!.solid) {
        ceiling = y;
      }
      column.ceilings[index] = ceiling;
    }
    column.ceilingsValid = true;
  }

  private freeAt(x: number, y: number, z: number): boolean {
    if (y < this.minY || y >= this.maxY) {
      return false;
    }
    const column = this.columnAt(x, y, z);
    this.refreshCeilings(column);
    return column.ceilings[y - column.baseY]! > y;
  }

  /** Integrates source intervals before capped exhaustion may remove their fire entries. */
  advance({
    terrain,
    registry,
    tuning,
    elapsedGameSeconds,
    sources,
  }: {
    terrain: CanonicalTerrain;
    registry: Registry;
    tuning: SmokeTuning;
    elapsedGameSeconds: number;
    sources: readonly { cell: Vec3; remainingGameSeconds: number }[];
  }): void {
    if (!Number.isFinite(elapsedGameSeconds) || elapsedGameSeconds < 0 || tuning.grainBlocks !== 1) {
      throw new Error('Invalid smoke advance');
    }
    this.prepare(terrain, registry);
    const sorted = [...sources].sort(order);
    let advancedGameSeconds = 0;
    while (advancedGameSeconds < elapsedGameSeconds) {
      const durationGameSeconds = Math.min(
        elapsedGameSeconds - advancedGameSeconds,
        tuning.stepGameSeconds - this.remainderGameSeconds,
      );
      for (const source of sorted) {
        this.emit({ source, advancedGameSeconds, durationGameSeconds, tuning });
      }
      advancedGameSeconds += durationGameSeconds;
      this.remainderGameSeconds += durationGameSeconds;
      if (this.remainderGameSeconds >= tuning.stepGameSeconds) {
        this.step(tuning);
      }
    }
    if (!this.active) {
      this.columns.clear();
    }
  }

  private emit({
    source,
    advancedGameSeconds,
    durationGameSeconds,
    tuning,
  }: {
    source: { cell: Vec3; remainingGameSeconds: number };
    advancedGameSeconds: number;
    durationGameSeconds: number;
    tuning: SmokeTuning;
  }): void {
    const emitting = Math.max(0, Math.min(durationGameSeconds, source.remainingGameSeconds - advancedGameSeconds));
    if (emitting === 0) {
      return;
    }
    const [x, y, z] = source.cell;
    let destinations = 0;
    for (const [dx, dy, dz] of neighbours) {
      if (this.freeAt(x + dx, y + dy, z + dz)) {
        destinations += 1;
      }
    }
    const density = (emitting * tuning.emissionPerGameSecond) / destinations;
    if (!(density > 0 && destinations > 0)) {
      return;
    }
    for (const [dx, dy, dz] of neighbours) {
      if (this.freeAt(x + dx, y + dy, z + dz)) {
        const column = this.columnAt(x + dx, y + dy, z + dz);
        const index = y + dy - column.baseY;
        if (column.pending[index] === 0) {
          this.pendingSamples += 1;
        }
        column.pending[index]! += density;
        column.first = Math.min(column.first, index);
        column.last = Math.max(column.last, index);
      }
    }
  }

  private step(tuning: SmokeTuning): void {
    this.occupied = 0;
    for (const rows of this.columns.values()) {
      for (const column of rows.values()) {
        this.occupied += this.stepColumn(column, tuning);
      }
    }
    this.pendingSamples = 0;
    this.remainderGameSeconds = 0;
    this.version += 1;
  }

  private stepColumn(column: SmokeColumn, tuning: SmokeTuning): number {
    const { current, next, pending, ceilings, baseY, first, last } = column;
    let carry = 0;
    let count = 0;
    let nextFirst = Number.POSITIVE_INFINITY;
    let nextLast = Number.NEGATIVE_INFINITY;
    const end = Math.min(last + 1, current.length - 1);
    for (let index = first; index <= end; index++) {
      const density = current[index]! + pending[index]!;
      pending[index] = 0;
      const y = baseY + index;
      const remaining = ceilings[index]! > y ? density * (1 - tuning.decayFraction) : 0;
      const rising = ceilings[index]! > y + 1 ? remaining * tuning.riseFraction : 0;
      // Only two contributions meet: this row's retained amount and the row below's rise.
      const total = carry + (remaining - rising);
      next[index] = total >= tuning.cutoff ? total : 0;
      carry = rising;
      if (next[index]! > 0) {
        count += 1;
        nextFirst = Math.min(nextFirst, index);
        nextLast = index;
      }
      current[index] = 0;
    }
    column.current = next;
    column.next = current;
    column.first = nextFirst;
    column.last = nextLast;
    return count;
  }

  /** Segment lengths include the observer and source cells; hard-wall endpoint exemptions do not apply. */
  opticalDepth(origin: Readonly<Vec3>, target: Readonly<Vec3>, grain: number, blockSize: number): number {
    if (this.occupied === 0) {
      return 0;
    }
    const delta: Vec3 = [target[0] - origin[0], target[1] - origin[1], target[2] - origin[2]];
    const length = Math.sqrt(delta[0] * delta[0] + delta[1] * delta[1] + delta[2] * delta[2]) * blockSize;
    const cell = origin.map((v) => Math.floor(v / grain)) as Vec3;
    const step = delta.map(Math.sign) as Vec3;
    const stride = delta.map((v) => (v === 0 ? Number.POSITIVE_INFINITY : grain / Math.abs(v))) as Vec3;
    const boundary = delta.map((v, axis) =>
      v === 0 ? Number.POSITIVE_INFINITY : ((cell[axis]! + (v > 0 ? 1 : 0)) * grain - origin[axis]!) / v,
    ) as Vec3;
    let depth = 0;
    let start = 0;
    while (start < 1) {
      const end = Math.min(1, ...boundary);
      const column = this.columns.get(cell[0])?.get(cell[2]);
      depth += (column?.current[cell[1] - column.baseY] ?? 0) * (end - start) * length;
      if (end >= 1) {
        break;
      }
      for (let axis = 0; axis < 3; axis++) {
        if (boundary[axis] === end) {
          cell[axis]! += step[axis]!;
          boundary[axis]! += stride[axis]!;
        }
      }
      start = end;
    }
    return depth;
  }

  snapshotState(): Readonly<SavedSmoke> {
    const pending: Sample[] = [];
    for (const column of this.allColumns()) {
      for (let index = column.first; index <= column.last; index++) {
        const density = column.pending[index]!;
        if (density > 0) {
          pending.push({ cell: [column.x, column.baseY + index, column.z], density });
        }
      }
    }
    return freezeSnapshot({
      remainderGameSeconds: this.remainderGameSeconds,
      entries: [...this.samples()].sort(order),
      pending: pending.sort(order),
    });
  }

  restoreState(state: Readonly<SavedSmoke>, tuning?: SmokeTuning): void {
    if (this.active || this.remainderGameSeconds !== 0) {
      throw new Error('Cannot restore over smoke');
    }
    if (!tuning) {
      if (state.entries.length > 0 || state.pending.length > 0 || state.remainderGameSeconds !== 0) {
        throw new Error('Saved smoke needs fire tuning');
      }
      return;
    }
    if (
      !(
        Number.isFinite(state.remainderGameSeconds) &&
        state.remainderGameSeconds >= 0 &&
        state.remainderGameSeconds < tuning.stepGameSeconds
      )
    ) {
      throw new Error('Invalid smoke remainder');
    }
    this.restoreSamples(state.entries, false);
    this.restoreSamples(state.pending, true);
    this.remainderGameSeconds = state.remainderGameSeconds;
    this.version += 1;
  }

  private restoreSamples(entries: readonly Sample[], isPending: boolean): void {
    for (const { cell, density } of entries) {
      if (cell.length !== 3 || !cell.every(Number.isSafeInteger) || !Number.isFinite(density) || density <= 0) {
        throw new Error('Invalid smoke sample');
      }
      const [x, y, z] = cell;
      const column = this.columnAt(x, y, z);
      const index = y - column.baseY;
      const target = isPending ? column.pending : column.current;
      if (target[index] !== 0) {
        throw new Error('Duplicate smoke sample');
      }
      target[index] = density;
      column.first = Math.min(column.first, index);
      column.last = Math.max(column.last, index);
      if (isPending) {
        this.pendingSamples += 1;
      } else {
        this.occupied += 1;
      }
    }
  }
}
