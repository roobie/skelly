import type { GraphicsTuningDef } from '@skelly/engine/content';
import type { World } from '@skelly/engine/world';

type SpriteTuning = GraphicsTuningDef['smoke']['billboards'];
const fraction = (value: number): number => value - Math.floor(value);
const phaseOf = (x: number, y: number, z: number, index: number): number =>
  ((Math.imul(x, 73_856_093) ^
    Math.imul(y, 19_349_663) ^
    Math.imul(z, 83_492_791) ^
    Math.imul(index + 1, 1_274_126_177)) >>>
    0) /
  4_294_967_296;

/** Fixed-capacity render projections of the field, never another smoke simulation or source of amount. */
export class SmokeSprites {
  readonly centres: Float32Array;
  readonly sizes: Float32Array;
  readonly opacities: Float32Array;
  readonly phases: Float32Array;
  readonly order: Uint32Array;
  count = 0;
  measuring = false;
  private wasMeasuring = false;
  requested = 0;
  refused = 0;
  private activeOrder: Uint32Array;
  private readonly cells: Float64Array;
  private readonly baseSizes: Float32Array;
  private readonly baseOpacity: Float32Array;
  private readonly seeds: Float32Array;
  private readonly depths: Float64Array;
  private readonly sortDepth = (a: number, b: number): number => this.depths[a]! - this.depths[b]!;
  private field: World['smoke'] | undefined;
  private version = -1;
  private blockSize = 1;
  private readonly tuning: SpriteTuning;

  constructor(tuning: SpriteTuning) {
    this.tuning = tuning;
    this.centres = new Float32Array(tuning.maxSprites * 3);
    this.cells = new Float64Array(tuning.maxSprites * 3);
    this.sizes = new Float32Array(tuning.maxSprites);
    this.opacities = new Float32Array(tuning.maxSprites);
    this.phases = new Float32Array(tuning.maxSprites);
    this.baseSizes = new Float32Array(tuning.maxSprites);
    this.baseOpacity = new Float32Array(tuning.maxSprites);
    this.seeds = new Float32Array(tuning.maxSprites);
    this.depths = new Float64Array(tuning.maxSprites);
    this.order = new Uint32Array(tuning.maxSprites);
    this.activeOrder = this.order.subarray(0, 0);
  }

  sync(field: World['smoke'], blockSize: number): void {
    if (
      this.field === field &&
      this.version === field.version &&
      this.blockSize === blockSize &&
      this.measuring === this.wasMeasuring
    ) {
      return;
    }
    this.count = 0;
    if (this.measuring) {
      this.requested = 0;
      this.refused = 0;
    }
    const { tuning } = this;
    for (const column of field.densityColumns()) {
      if (this.saturated) {
        break;
      }
      for (let i = column.first; i <= column.last; i++) {
        const density = column.density[i]!;
        if (density <= 0) {
          continue;
        }
        const y = column.baseY + i;
        const number = this.admit(density);
        for (let sprite = 0; sprite < number; sprite++) {
          const at = this.count;
          this.count += 1;
          this.cells[at * 3] = column.x;
          this.cells[at * 3 + 1] = y;
          this.cells[at * 3 + 2] = column.z;
          this.baseSizes[at] = Math.min(tuning.maxSizeCells, tuning.sizeCells + density * tuning.sizePerDensity);
          this.baseOpacity[at] = 1 - Math.exp(-density * tuning.opacityPerDensity);
          this.seeds[at] = phaseOf(column.x, y, column.z, sprite);
        }
      }
    }
    if (this.activeOrder.length !== this.count) {
      this.activeOrder = this.order.subarray(0, this.count);
    }
    this.wasMeasuring = this.measuring;
    this.field = field;
    this.version = field.version;
    this.blockSize = blockSize;
  }

  get bufferBytes(): number {
    return (
      this.centres.byteLength +
      this.sizes.byteLength +
      this.opacities.byteLength +
      this.phases.byteLength +
      this.order.byteLength +
      this.cells.byteLength +
      this.baseSizes.byteLength +
      this.baseOpacity.byteLength +
      this.seeds.byteLength +
      this.depths.byteLength
    );
  }

  private get saturated(): boolean {
    return !this.measuring && this.count === this.tuning.maxSprites;
  }

  private admit(density: number): number {
    const requested = Math.ceil(density * this.tuning.spritesPerDensity);
    const admitted = Math.min(this.tuning.maxPerCell, requested, this.tuning.maxSprites - this.count);
    if (this.measuring) {
      this.requested += requested;
      this.refused += requested - admitted;
    }
    return admitted;
  }

  /** No allocations on unchanged-field frames; each camera gets its own back-to-front order. */
  update(view: ArrayLike<number>, calendarGameSeconds: number, loopGameSeconds: number, projectionY: number): void {
    for (let i = 0; i < this.count; i++) {
      const phase = fraction(calendarGameSeconds / loopGameSeconds + this.seeds[i]!);
      const size = this.baseSizes[i]!;
      // Reserving the quad's circumsphere keeps every orientation inside its occupied cell.
      const margin = size / Math.SQRT2;
      const span = 1 - margin * 2;
      const angle = phase * Math.PI * 2;
      const x = (this.cells[i * 3]! + margin + span * (0.5 + 0.5 * Math.sin(angle))) * this.blockSize;
      const y = (this.cells[i * 3 + 1]! + margin + span * phase) * this.blockSize;
      const z = (this.cells[i * 3 + 2]! + margin + span * (0.5 + 0.5 * Math.cos(angle))) * this.blockSize;
      this.depths[i] = view[2]! * x + view[6]! * y + view[10]! * z + view[14]!;
      this.order[i] = i;
    }
    this.activeOrder.sort(this.sortDepth);
    for (let output = 0; output < this.count; output++) {
      const input = this.order[output]!;
      const phase = fraction(calendarGameSeconds / loopGameSeconds + this.seeds[input]!);
      const size = this.baseSizes[input]!;
      const margin = size / Math.SQRT2;
      const span = 1 - margin * 2;
      const angle = phase * Math.PI * 2;
      this.centres[output * 3] =
        (this.cells[input * 3]! + margin + span * (0.5 + 0.5 * Math.sin(angle))) * this.blockSize;
      this.centres[output * 3 + 1] = (this.cells[input * 3 + 1]! + margin + span * phase) * this.blockSize;
      this.centres[output * 3 + 2] =
        (this.cells[input * 3 + 2]! + margin + span * (0.5 + 0.5 * Math.cos(angle))) * this.blockSize;
      const screenLimit = (this.tuning.maxScreenFraction * 2 * Math.max(0, -this.depths[input]!)) / projectionY;
      this.sizes[output] = Math.min(size * this.blockSize, screenLimit);
      const edge = this.tuning.motionFadeFraction;
      this.opacities[output] = this.baseOpacity[input]! * Math.min(1, phase / edge, (1 - phase) / edge);
      this.phases[output] = this.seeds[input]!;
    }
  }
}
