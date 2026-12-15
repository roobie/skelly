/**
 * The per-frame numbers a play recording keeps. A number that was not measured is NaN in memory and null in the
 * report. Times are real time, read for measuring only; nothing here reaches the simulation.
 */
export const COLUMNS = [
  /** When the frame began, from the start of the recording. */
  'startRealMs',
  /** From this frame's start to the next frame's: the time this frame's draw preceded. */
  'intervalRealMs',
  /** The interval spanned a hidden tab or a lost focus, so no summary counts it. */
  'interrupted',
  'paused',
  'renderScale',
  'adaptiveScale',
  'drawingBufferWidth',
  'drawingBufferHeight',
  'workRealMs',
  'simulationRealMs',
  'renderRealMs',
  'meshingQueueRealMs',
  'syncWorldRealMs',
  'poseRealMs',
  'shadowMapsRealMs',
  'itemShadowRealMs',
  'itemShadowRedraws',
  'activeActorTickRealMs',
  'activeActorTicks',
  'backgroundActorTickRealMs',
  'backgroundActorTicks',
  'drawCalls',
  'triangles',
  /** The GPU's time for this frame's draw, which resolves frames later and only for draws the one query covered. */
  'gpuRealMs',
  'drawId',
] as const;

export type Column = (typeof COLUMNS)[number];
export type Row = Readonly<Record<Column, number>>;

/** Frames stored in columns allocated once, so recording never allocates per frame or grows past its cap. */
export class FrameStore {
  readonly capacity: number;
  private readonly columns: Record<Column, Float64Array>;
  private length = 0;

  constructor(capacity: number) {
    this.capacity = capacity;
    this.columns = Object.fromEntries(COLUMNS.map((name) => [name, new Float64Array(capacity)])) as Record<
      Column,
      Float64Array
    >;
  }

  get size(): number {
    return this.length;
  }

  get full(): boolean {
    return this.length >= this.capacity;
  }

  push(row: Row): void {
    if (this.full) {
      throw new Error('The frame store is full');
    }
    for (const name of COLUMNS) {
      this.columns[name][this.length] = row[name];
    }
    this.length += 1;
  }

  at(name: Column, index: number): number {
    return this.columns[name][index]!;
  }

  set(name: Column, index: number, value: number): void {
    this.columns[name][index] = value;
  }

  /** The stored frames' values of one column. */
  values(name: Column, from = 0, to = this.length): Float64Array {
    return this.columns[name].subarray(from, to);
  }

  /** The index of the frame drawn as draw `drawId`, or -1; draw ids rise with the frames, so it bisects. */
  indexOfDraw(drawId: number): number {
    const ids = this.values('drawId');
    let low = 0;
    let high = ids.length - 1;
    while (low <= high) {
      const middle = (low + high) >> 1;
      const found = ids[middle]!;
      if (found === drawId) {
        return middle;
      }
      if (found < drawId) {
        low = middle + 1;
      } else {
        high = middle - 1;
      }
    }
    return -1;
  }

  /** Every column as plain arrays for the report. */
  toJson(): Record<Column, (number | null)[]> {
    return Object.fromEntries(
      COLUMNS.map((name) => [name, Array.from(this.values(name), (value) => (Number.isNaN(value) ? null : value))]),
    ) as Record<Column, (number | null)[]>;
  }
}
