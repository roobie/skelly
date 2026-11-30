import type { BlockEntities } from './blockEntities.ts';
import type { CanonicalTerrain } from './canonicalTerrain.ts';
import { worldSolid } from './collision.ts';
import type { Registry } from './content.ts';
import { CHUNK, toChunk, type Vec3 } from './coords.ts';
import { hash3 } from './random.ts';
import type { SolidAt } from './raycast.ts';
import { smokeOutflowBound } from './smokeBudget.ts';
import { freezeSnapshot } from './snapshotData.ts';

export interface SmokeTuning {
  grainBlocks: number;
  stepGameSeconds: number;
  emissionPerGameSecond: number;
  riseFraction: number;
  diffusionFraction: number;
  verticalDiffusionFraction?: number | undefined;
  spreadNoise: number;
  decayFraction: number;
  cutoff: number;
  sightDepth: number;
}

interface Sample {
  cell: Vec3;
  density: number;
}

export interface SavedSmoke {
  noiseSeed: number;
  transportPhase: number;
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

const faces: readonly Vec3[] = [...neighbours, [0, -1, 0]];
const opposite = [5, 2, 1, 4, 3, 0] as const;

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
  private tuning: SmokeTuning | undefined;
  private noiseSeed = 0;
  private transportPhase = 0;
  private entities: BlockEntities | undefined;
  private entitiesAt = -1;
  private readonly pieceBounds = new Map<number, { pos: Vec3; size: Vec3 }>();
  private complete: ((columns: readonly (readonly [number, number])[]) => void) | undefined;
  private solid: SolidAt | undefined;
  readonly losses = { solid: 0, decay: 0, cutoff: 0 };
  version = 0;

  configure(
    seed: number,
    entities: BlockEntities,
    complete: (columns: readonly (readonly [number, number])[]) => void,
  ): void {
    this.noiseSeed = (seed ^ 0x73_6d_6f_6b) >>> 0;
    this.entities = entities;
    this.complete = complete;
  }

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
    this.solid = this.entities
      ? worldSolid(terrain, registry, this.entities)
      : (x, y, z) => registry.blocks[terrain.getBlock(x, y, z)]!.solid;
  }

  private prepareFrontier(sources: readonly { cell: Vec3 }[]): void {
    const touched = new Map<string, readonly [number, number]>();
    const touch = (x: number, z: number): void => {
      for (const [dx, , dz] of faces) {
        const column = [toChunk(x + dx), toChunk(z + dz)] as const;
        touched.set(column.join(','), column);
      }
    };
    for (const column of this.allColumns()) {
      touch(column.x, column.z);
    }
    for (const { cell } of sources) {
      touch(cell[0], cell[2]);
    }
    this.complete?.([...touched.values()].sort(([ax, az], [bx, bz]) => ax - bx || az - bz));
    this.refreshPieces();
    for (const column of this.allColumns()) {
      this.refreshCeilings(column);
    }
  }

  private invalidateBounds(bounds: { pos: Vec3; size: Vec3 } | undefined): void {
    if (!bounds) {
      return;
    }
    const {
      pos: [x0, , z0],
      size: [width, , depth],
    } = bounds;
    for (let x = x0; x < x0 + width; x++) {
      for (let z = z0; z < z0 + depth; z++) {
        const column = this.columns.get(x)?.get(z);
        if (column) {
          column.ceilingsValid = false;
        }
      }
    }
  }

  private refreshPieces(): void {
    if (!this.entities || this.entities.standing === this.entitiesAt) {
      return;
    }
    const changed = this.entities.standingChangesSince(this.entitiesAt);
    if (!changed) {
      for (const column of this.allColumns()) {
        column.ceilingsValid = false;
      }
      this.pieceBounds.clear();
    }
    for (const piece of changed ?? this.entities.all) {
      this.invalidateBounds(this.pieceBounds.get(piece.uid));
      this.invalidateBounds(piece);
      if (this.entities.stands(piece)) {
        this.pieceBounds.set(piece.uid, { pos: [...piece.pos], size: [...piece.size] });
      } else {
        this.pieceBounds.delete(piece.uid);
      }
    }
    this.entitiesAt = this.entities.standing;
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
      if (this.solid!(column.x, y, column.z)) {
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
    const column = this.columns.get(x)?.get(z);
    if (!column) {
      return !this.solid!(x, y, z);
    }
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
    if (
      !Number.isFinite(smokeOutflowBound(tuning)) ||
      smokeOutflowBound(tuning) > 1 ||
      [
        tuning.riseFraction,
        tuning.diffusionFraction,
        tuning.verticalDiffusionFraction ?? tuning.diffusionFraction,
        tuning.spreadNoise,
      ].some((value) => !Number.isFinite(value) || value < 0) ||
      tuning.spreadNoise >= 1
    ) {
      throw new Error('Unstable smoke outflow');
    }
    this.tuning = tuning;
    this.prepare(terrain, registry);
    const sorted = [...sources].sort(order);
    let advancedGameSeconds = 0;
    while (advancedGameSeconds < elapsedGameSeconds) {
      this.prepareFrontier(sorted);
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
        // Emission can create donors outside the old field's frontier before this gather.
        if (sorted.length > 0) {
          this.prepareFrontier([]);
        }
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

  private frozen(x: number, y: number, z: number): number {
    const column = this.columns.get(x)?.get(z);
    return column?.next[y - column.baseY] ?? 0;
  }

  private faceWeight(x: number, y: number, z: number, face: number): number {
    const [dx, dy, dz] = faces[face]!;
    let axis = 0x5a_61_78_69;
    if (dx !== 0) {
      axis = 0x58_61_78_69;
    }
    if (dy !== 0) {
      axis = 0x59_61_78_69;
    }
    const seed = this.noiseSeed ^ axis ^ Math.imul(this.transportPhase, 0x9e_37_79_b1);
    const noise = this.tuning!.spreadNoise;
    return 1 - noise + 2 * noise * hash3(seed, x + Math.min(dx, 0), y + Math.min(dy, 0), z + Math.min(dz, 0));
  }

  private flux(x: number, y: number, z: number, face: number): number {
    const density = this.frozen(x, y, z);
    if (!(density > 0)) {
      return 0;
    }
    const [dx, dy, dz] = faces[face]!;
    if (!this.freeAt(x + dx, y + dy, z + dz)) {
      return 0;
    }
    const tuning = this.tuning!;
    const diffusion =
      dy === 0 ? tuning.diffusionFraction : (tuning.verticalDiffusionFraction ?? tuning.diffusionFraction);
    const gradient = Math.max(0, density - this.frozen(x + dx, y + dy, z + dz));
    return diffusion * this.faceWeight(x, y, z, face) * gradient + (face === 0 ? tuning.riseFraction * density : 0);
  }

  private step(tuning: SmokeTuning): void {
    this.losses.solid = 0;
    this.losses.decay = 0;
    this.losses.cutoff = 0;
    const donors = [...this.allColumns()];
    for (const column of donors) {
      this.freezeColumn(column);
    }
    // Newly allocated recipients cannot donate until the next step.
    for (const column of donors) {
      this.discoverRecipients(column);
    }
    for (const column of this.allColumns()) {
      this.gatherColumn(column);
    }
    this.occupied = 0;
    let changed = false;
    for (const [x, rows] of this.columns) {
      for (const [z, column] of rows) {
        const columnChanged = this.publishColumn(column, tuning);
        changed ||= columnChanged;
        if (column.first > column.last) {
          rows.delete(z);
        }
      }
      if (rows.size === 0) {
        this.columns.delete(x);
      }
    }
    this.pendingSamples = 0;
    this.remainderGameSeconds = 0;
    this.transportPhase = (this.transportPhase + 1) >>> 0;
    if (changed) {
      this.version += 1;
    }
  }

  private freezeColumn(column: SmokeColumn): void {
    for (let index = column.first; index <= column.last; index++) {
      const amount = column.current[index]! + column.pending[index]!;
      column.pending[index] = 0;
      if (this.freeAt(column.x, column.baseY + index, column.z)) {
        column.next[index] = amount;
      } else {
        this.losses.solid += amount;
      }
    }
  }

  private discoverRecipients(column: SmokeColumn): void {
    const { first, last } = column;
    for (let index = first; index <= last; index++) {
      const y = column.baseY + index;
      if (!(column.next[index]! > 0)) {
        continue;
      }
      for (let face = 0; face < faces.length; face++) {
        if (!(this.flux(column.x, y, column.z, face) > 0)) {
          continue;
        }
        const [dx, dy, dz] = faces[face]!;
        const recipient = this.columnAt(column.x + dx, y + dy, column.z + dz);
        const at = y + dy - recipient.baseY;
        recipient.first = Math.min(recipient.first, at);
        recipient.last = Math.max(recipient.last, at);
      }
    }
  }

  private gatherColumn(column: SmokeColumn): void {
    const { x, z } = column;
    for (let index = column.first; index <= column.last; index++) {
      const y = column.baseY + index;
      if (!this.freeAt(x, y, z)) {
        continue;
      }
      let retained = this.frozen(x, y, z);
      for (let face = 0; face < faces.length; face++) {
        retained -= this.flux(x, y, z, face);
      }
      let total = retained;
      // Fixed face reduction order, with no received amount readable by flux.
      for (let face = 0; face < faces.length; face++) {
        const [dx, dy, dz] = faces[face]!;
        total += this.flux(x + dx, y + dy, z + dz, opposite[face]!);
      }
      column.pending[index] = total;
    }
  }

  private publishColumn(column: SmokeColumn, tuning: SmokeTuning): boolean {
    let first = Number.POSITIVE_INFINITY;
    let last = Number.NEGATIVE_INFINITY;
    let changed = false;
    for (let index = column.first; index <= column.last; index++) {
      const gathered = column.pending[index]!;
      const remaining = gathered * (1 - tuning.decayFraction);
      this.losses.decay += gathered - remaining;
      const density = remaining >= tuning.cutoff ? remaining : 0;
      this.losses.cutoff += remaining - density;
      changed ||= column.current[index] !== density;
      column.current[index] = density;
      column.pending[index] = 0;
      column.next[index] = 0;
      if (density > 0) {
        first = Math.min(first, index);
        last = index;
        this.occupied += 1;
      }
    }
    column.first = first;
    column.last = last;
    return changed;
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
      noiseSeed: this.noiseSeed,
      transportPhase: this.transportPhase,
      remainderGameSeconds: this.remainderGameSeconds,
      entries: [...this.samples()].sort(order),
      pending: pending.sort(order),
    });
  }

  restoreState(state: Readonly<SavedSmoke>, tuning?: SmokeTuning): void {
    if (this.active || this.remainderGameSeconds !== 0) {
      throw new Error('Cannot restore over smoke');
    }
    for (const value of [state.noiseSeed, state.transportPhase]) {
      if (!Number.isInteger(value) || value < 0 || value > 0xff_ff_ff_ff) {
        throw new Error('Invalid smoke noise state');
      }
    }
    this.noiseSeed = state.noiseSeed;
    this.transportPhase = state.transportPhase;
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
