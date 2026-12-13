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

export interface SmokeStepMeasurement {
  stepRealMs: number;
  visitedCells: number;
  visitedSpans: number;
  peakBufferBytes: number;
  residentChunkGrowth: number;
  positiveFaces: number;
  solidQueries: number;
  terrainReads: number;
  terrainColumnsGenerated: number;
  allocatedColumns: number;
  allocatedBytes: number;
  activeColumns: number;
  amountCells: number;
  bufferBytes: number;
  totalAmount: number;
  scratchColumns: number;
  residentChunks: number;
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
  first: number;
  last: number;
}

interface SmokeTransferColumn {
  x: number;
  z: number;
  column: SmokeColumn | undefined;
  adjacent: SmokeTransferColumn[];
  free: Uint8Array;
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
const faceGeometry = faces.map(([dx, dy, dz]) => ({
  dy,
  axis: Math.abs(dx) * 0x58_61_78_69 + Math.abs(dy) * 0x59_61_78_69 + Math.abs(dz) * 0x5a_61_78_69,
  x: Math.min(dx, 0),
  y: Math.min(dy, 0),
  z: Math.min(dz, 0),
}));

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
  column.baseY = minY;
  column.first += offset;
  column.last += offset;
};

/** Amount in air, independent of publication, physical ray queries and flame presentation. */
export class Smoke {
  private readonly columns = new Map<number, Map<number, SmokeColumn>>();
  private readonly structure = new Map<number, Map<number, SmokeTransferColumn>>();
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
  onStep: ((sample: SmokeStepMeasurement) => void) | undefined;
  readRealMs: (() => number) | undefined;
  onSight: ((cells: number) => void) | undefined;
  private measuring: SmokeStepMeasurement | undefined;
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
        first: Number.POSITIVE_INFINITY,
        last: Number.NEGATIVE_INFINITY,
      };
      rows.set(z, column);
      if (this.measuring) {
        this.measuring.allocatedColumns += 1;
        const bytes = height * Float64Array.BYTES_PER_ELEMENT * 3;
        this.measuring.allocatedBytes += bytes;
        this.measuring.peakBufferBytes += bytes;
      }
    } else if (!this.terrain) {
      resizeColumn(column, Math.min(y, column.baseY), Math.max(y + 1, column.baseY + column.current.length));
    }
    return column;
  }

  private prepare(terrain: CanonicalTerrain, registry: Registry): void {
    if (terrain !== this.terrain || registry !== this.registry) {
      this.unwatch?.();
      this.structure.clear();
      this.minY = terrain.terrain.scale.minCy * CHUNK;
      this.maxY = (terrain.terrain.scale.maxCy + 1) * CHUNK;
      for (const column of this.allColumns()) {
        if (column.baseY < this.minY || column.baseY + column.current.length > this.maxY) {
          throw new Error('Smoke outside world height');
        }
        resizeColumn(column, this.minY, this.maxY);
      }
      this.terrain = terrain;
      this.registry = registry;
      this.unwatch = terrain.world.watchChunks((cx, _cy, cz, cell) => this.invalidate(cx, cz, cell));
    }
    this.solid = this.entities
      ? worldSolid(terrain, registry, this.entities)
      : (x, y, z) => registry.blocks[terrain.getBlock(x, y, z)]!.solid;
  }

  private prepareFrontier(sources?: readonly { cell: Vec3 }[]): void {
    const touched = new Map<number, Set<number>>();
    const touch = (x: number, z: number): void => {
      for (const [dx, , dz] of faces) {
        const cx = toChunk(x + dx);
        let rows = touched.get(cx);
        if (!rows) {
          rows = new Set();
          touched.set(cx, rows);
        }
        rows.add(toChunk(z + dz));
      }
    };
    if (sources) {
      for (const { cell } of sources) {
        touch(cell[0], cell[2]);
      }
    } else {
      for (const column of this.allColumns()) {
        touch(column.x, column.z);
      }
    }
    this.complete?.(
      [...touched]
        .flatMap(([x, rows]) => [...rows].map((z) => [x, z] as const))
        .sort(([ax, az], [bx, bz]) => ax - bx || az - bz),
    );
    if (!sources) {
      this.pruneStructure(touched);
    }
    this.refreshPieces();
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
        this.invalidateColumn(x, z);
      }
    }
  }

  private refreshPieces(): void {
    if (!this.entities || this.entities.standing === this.entitiesAt) {
      return;
    }
    const changed = this.entities.standingChangesSince(this.entitiesAt);
    if (!changed) {
      for (const rows of this.structure.values()) {
        for (const entry of rows.values()) {
          this.invalidateColumn(entry.x, entry.z);
        }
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
      this.invalidateColumn(cell[0], cell[2]);
      return;
    }
    for (let x = cx * CHUNK; x < (cx + 1) * CHUNK; x++) {
      for (let z = cz * CHUNK; z < (cz + 1) * CHUNK; z++) {
        this.invalidateColumn(x, z);
      }
    }
  }

  private invalidateColumn(x: number, z: number): void {
    this.structure.get(x)?.get(z)?.free.fill(0);
  }

  private transferAt(x: number, z: number): SmokeTransferColumn {
    let rows = this.structure.get(x);
    if (!rows) {
      rows = new Map();
      this.structure.set(x, rows);
    }
    let entry = rows.get(z);
    if (!entry) {
      entry = {
        x,
        z,
        column: this.columns.get(x)?.get(z),
        adjacent: [],
        free: new Uint8Array(this.maxY - this.minY),
      };
      this.measureScratch(entry.free.byteLength);
      rows.set(z, entry);
    }
    return entry;
  }

  private pruneStructure(regions: Map<number, Set<number>>): void {
    for (const [x, rows] of this.structure) {
      for (const [z, entry] of rows) {
        if (!regions.get(toChunk(x))?.has(toChunk(z))) {
          rows.delete(z);
        } else if (entry.adjacent.some((target) => !regions.get(toChunk(target.x))?.has(toChunk(target.z)))) {
          entry.adjacent = [];
        }
      }
      if (rows.size === 0) {
        this.structure.delete(x);
      }
    }
  }

  private freeAt(x: number, y: number, z: number): boolean {
    if (y < this.minY || y >= this.maxY) {
      return false;
    }
    return this.transferFree(this.transferAt(x, z), y);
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
      const finishMeasurement = this.beginMeasurement(terrain);
      try {
        // Partial intervals only read source neighbours, not the residual cloud.
        if (sorted.length > 0) {
          this.prepareFrontier(sorted);
        }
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
          // Emission can create donors outside the old field's frontier before this step.
          this.prepareFrontier();
          this.step(tuning);
        }
      } finally {
        finishMeasurement?.();
      }
    }
    if (!this.active) {
      this.columns.clear();
      this.structure.clear();
    }
  }

  private beginMeasurement(terrain: CanonicalTerrain): (() => void) | undefined {
    if (!(this.onStep && this.readRealMs)) {
      return;
    }
    const { readRealMs } = this;
    const started = readRealMs();
    const previousRead = terrain.onRead;
    const previousGenerate = terrain.onGenerateColumn;
    const sample: SmokeStepMeasurement = {
      stepRealMs: 0,
      visitedCells: 0,
      visitedSpans: 0,
      peakBufferBytes: 0,
      residentChunkGrowth: 0,
      positiveFaces: 0,
      solidQueries: 0,
      terrainReads: 0,
      terrainColumnsGenerated: 0,
      allocatedColumns: 0,
      allocatedBytes: 0,
      activeColumns: 0,
      amountCells: 0,
      bufferBytes: 0,
      totalAmount: 0,
      scratchColumns: 0,
      residentChunks: terrain.world.chunks.size,
    };
    this.measuring = sample;
    sample.peakBufferBytes = this.bufferBytes();
    terrain.onRead = () => {
      sample.terrainReads += 1;
      previousRead?.();
    };
    terrain.onGenerateColumn = () => {
      sample.terrainColumnsGenerated += 1;
      previousGenerate?.();
    };
    return () => {
      try {
        sample.stepRealMs = readRealMs() - started;
        this.finishMeasurement(sample, terrain);
        this.onStep?.(sample);
      } finally {
        terrain.onRead = previousRead;
        terrain.onGenerateColumn = previousGenerate;
        this.measuring = undefined;
      }
    };
  }

  private bufferBytes(): number {
    const buffers = new Set<ArrayBufferLike>();
    for (const column of this.allColumns()) {
      for (const values of [column.current, column.next, column.pending]) {
        buffers.add(values.buffer);
      }
    }
    for (const rows of this.structure.values()) {
      for (const entry of rows.values()) {
        buffers.add(entry.free.buffer);
      }
    }
    return [...buffers].reduce((sum, buffer) => sum + buffer.byteLength, 0);
  }

  private finishMeasurement(sample: SmokeStepMeasurement, terrain: CanonicalTerrain): void {
    sample.bufferBytes = this.bufferBytes();
    for (const column of this.allColumns()) {
      sample.activeColumns += 1;
      for (let i = column.first; i <= column.last; i++) {
        const amount = column.current[i]! + column.pending[i]!;
        if (amount > 0) {
          sample.amountCells += 1;
          sample.totalAmount += amount;
        }
      }
    }
    sample.scratchColumns = terrain.scratchColumnCount;
    sample.residentChunkGrowth = terrain.world.chunks.size - sample.residentChunks;
    sample.residentChunks = terrain.world.chunks.size;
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

  private transferFree(target: SmokeTransferColumn, y: number): boolean {
    if (y < this.minY || y >= this.maxY) {
      return false;
    }
    const { free } = target;
    const index = y - this.minY;
    if (free[index] === 0) {
      if (this.measuring) {
        this.measuring.solidQueries += 1;
      }
      free[index] = this.solid!(target.x, y, target.z) ? 2 : 1;
    }
    return free[index] === 1;
  }

  private measureScratch(bytes: number): void {
    if (this.measuring) {
      this.measuring.allocatedBytes += bytes;
      this.measuring.peakBufferBytes += bytes;
    }
  }

  private prepareTransfers(donors: readonly SmokeColumn[]): void {
    for (const column of donors) {
      const entry = this.transferAt(column.x, column.z);
      entry.column = column;
      if (entry.adjacent.length === 0) {
        entry.adjacent = faces.map(([dx, , dz]) => this.transferAt(column.x + dx, column.z + dz));
      }
    }
  }

  private step(tuning: SmokeTuning): void {
    this.losses.solid = 0;
    this.losses.decay = 0;
    this.losses.cutoff = 0;
    // A canonical scatter order makes floating-point sums independent of insertion and save order.
    const donors = [...this.allColumns()].sort((a, b) => a.x - b.x || a.z - b.z);
    for (const column of donors) {
      this.freezeColumn(column);
    }
    this.prepareTransfers(donors);
    // Newly allocated recipients cannot donate until the next step.
    for (const column of donors) {
      this.discoverRecipients(this.transferAt(column.x, column.z));
    }
    this.occupied = 0;
    let changed = false;
    for (const [x, rows] of this.columns) {
      for (const [z, column] of rows) {
        const columnChanged = this.publishColumn(column, tuning);
        changed ||= columnChanged;
        if (column.first > column.last) {
          rows.delete(z);
          this.transferAt(x, z).column = undefined;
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
    const entry = this.transferAt(column.x, column.z);
    for (let index = column.first; index <= column.last; index++) {
      const amount = column.current[index]! + column.pending[index]!;
      if (amount > 0 && this.transferFree(entry, column.baseY + index)) {
        column.next[index] = amount;
        column.pending[index] = amount;
      } else {
        column.pending[index] = 0;
        this.losses.solid += amount;
      }
    }
  }

  private discoverRecipients(entry: SmokeTransferColumn): void {
    const column = entry.column!;
    const { first, last } = column;
    if (this.measuring) {
      this.measuring.visitedSpans += 1;
      this.measuring.visitedCells += Math.max(0, last - first + 1);
    }
    for (let face = 0; face < faces.length; face++) {
      this.scatterFace(entry, face, first, last);
    }
  }

  private scatterFace(entry: SmokeTransferColumn, face: number, first: number, last: number): void {
    const column = entry.column!;
    const target = entry.adjacent[face]!;
    const tuning = this.tuning!;
    const offset = faceGeometry[face]!;
    const { dy } = offset;
    const diffusion =
      dy === 0 ? tuning.diffusionFraction : (tuning.verticalDiffusionFraction ?? tuning.diffusionFraction);
    const rise = dy === 1 ? tuning.riseFraction : 0;
    const noise = tuning.spreadNoise;
    const seed = this.noiseSeed ^ offset.axis ^ Math.imul(this.transportPhase, 0x9e_37_79_b1);
    const x = column.x + offset.x;
    const z = column.z + offset.z;
    const { next, pending, baseY } = column;
    const end = Math.min(last, next.length - 1 - dy);
    // A missing horizontal neighbour is empty. Do not allocate a column for a solid wall.
    const recipient = target.column ?? this.reachColumn(target, column, diffusion);
    if (!recipient) {
      return;
    }
    const { next: other, pending: received } = recipient;
    let low = Number.POSITIVE_INFINITY;
    let high = Number.NEGATIVE_INFINITY;
    let transfers = 0;
    // All live columns share the terrain's vertical extent, including newly reached air.
    for (let i = Math.max(first, -dy); i <= end; i++) {
      const density = next[i]!;
      const at = i + dy;
      const gradient = density - other[at]!;
      let amount = rise * density;
      if (gradient > 0) {
        const weight = 1 - noise + 2 * noise * hash3(seed, x, baseY + i + offset.y, z);
        amount += diffusion * weight * gradient;
      }
      if (amount <= 0 || !this.transferFree(target, baseY + at)) {
        continue;
      }
      pending[i]! -= amount;
      received[at]! += amount;
      low = Math.min(low, at);
      high = at;
      transfers += 1;
    }
    if (this.measuring) {
      this.measuring.positiveFaces += transfers;
    }
    recipient.first = Math.min(recipient.first, low);
    recipient.last = Math.max(recipient.last, high);
  }

  private reachColumn(target: SmokeTransferColumn, donor: SmokeColumn, diffusion: number): SmokeColumn | undefined {
    if (diffusion === 0) {
      return;
    }
    for (let i = donor.first; i <= donor.last; i++) {
      const y = donor.baseY + i;
      if (donor.next[i]! > 0 && this.transferFree(target, y)) {
        target.column = this.columnAt(target.x, y, target.z);
        return target.column;
      }
    }
    return undefined;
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
      this.onSight?.(0);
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
    let sightCells = 0;
    let start = 0;
    while (start < 1) {
      if (this.onSight) {
        sightCells += 1;
      }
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
    this.onSight?.(sightCells);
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

  resetState(state: Readonly<SavedSmoke>, tuning: SmokeTuning): void {
    this.columns.clear();
    this.structure.clear();
    this.occupied = 0;
    this.pendingSamples = 0;
    this.remainderGameSeconds = 0;
    this.restoreState(state, tuning);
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
