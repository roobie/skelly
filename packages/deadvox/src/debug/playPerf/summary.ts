import { frameStats, mean } from '../../timingStats.ts';
import type { Column, FrameStore } from './frameStore.ts';

/** The columns a segment averages; the rest name the segment or are its intervals. */
const MEAN_COLUMNS = [
  'adaptiveScale',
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
  'gpuRealMs',
  'drawSkipped',
] as const satisfies readonly Column[];

type MeanColumn = (typeof MEAN_COLUMNS)[number];

/** Frames `first` up to `end`, which the recording drew under one scale, pause state and resolution. */
export interface FrameRange {
  readonly first: number;
  readonly end: number;
}

export interface SegmentSummary {
  readonly first: number;
  readonly frames: number;
  /** What held for the whole segment; null for an empty one. */
  readonly state: {
    readonly renderScale: number;
    readonly paused: boolean;
    readonly drawingBufferWidth: number;
    readonly drawingBufferHeight: number;
  } | null;
  readonly fps: number | null;
  /** Nearest-rank percentiles of the frame intervals; null for an empty segment. */
  readonly intervalRealMs: {
    readonly mean: number;
    readonly p50: number;
    readonly p95: number;
    readonly p99: number;
    readonly max: number;
  } | null;
  /** The mean of each measured number over the frames that have it; null where no frame has it. */
  readonly means: Readonly<Record<MeanColumn, number | null>>;
}

const STATE_COLUMNS = ['renderScale', 'paused', 'drawingBufferWidth', 'drawingBufferHeight'] as const;

const sameState = (store: FrameStore, a: number, b: number): boolean =>
  STATE_COLUMNS.every((column) => Object.is(store.at(column, a), store.at(column, b)));

/**
 * The runs of frames that share a state, uninterrupted ones only: a frame whose interval spanned a hidden tab or a lost
 * focus belongs to no run and ends the one before it.
 */
export const segmentsOf = (store: FrameStore): FrameRange[] => {
  const segments: FrameRange[] = [];
  let first: number | undefined;
  for (let index = 0; index < store.size; index += 1) {
    const interrupted = store.at('interrupted', index) === 1;
    if (first !== undefined && (interrupted || !sameState(store, first, index))) {
      segments.push({ first, end: index });
      first = undefined;
    }
    if (!interrupted && first === undefined) {
      first = index;
    }
  }
  if (first !== undefined) {
    segments.push({ first, end: store.size });
  }
  return segments;
};

const finiteOrNull = (value: number): number | null => (Number.isFinite(value) ? value : null);

const meanOfMeasured = (values: Float64Array): number | null =>
  finiteOrNull(mean(Array.from(values).filter(Number.isFinite)));

export const summariseSegment = (store: FrameStore, { first, end }: FrameRange): SegmentSummary => {
  const frames = end - first;
  const means = Object.fromEntries(
    MEAN_COLUMNS.map((column) => [column, meanOfMeasured(store.values(column, first, end))]),
  ) as Record<MeanColumn, number | null>;
  if (frames === 0) {
    return { first, frames, state: null, fps: null, intervalRealMs: null, means };
  }
  const intervals = Array.from(store.values('intervalRealMs', first, end));
  const stats = frameStats(intervals);
  return {
    first,
    frames,
    state: {
      renderScale: store.at('renderScale', first),
      paused: store.at('paused', first) === 1,
      drawingBufferWidth: store.at('drawingBufferWidth', first),
      drawingBufferHeight: store.at('drawingBufferHeight', first),
    },
    fps: finiteOrNull(stats.fpsMean),
    intervalRealMs: {
      mean: mean(intervals),
      p50: stats.msMedian,
      p95: stats.msP95,
      p99: stats.msP99,
      max: stats.msMax,
    },
    means,
  };
};
