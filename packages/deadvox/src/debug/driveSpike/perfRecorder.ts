import type { StepTiming } from './spikeWorld.ts';

/**
 * What a tester's machine did while driving the spike, one sample per drawn frame. All times are real time, read
 * from the browser's clock for measuring only: nothing here reaches the simulation.
 */
export interface PerfSample {
  /** Real time since the previous drawn frame. */
  readonly frameRealMs: number;
  /** Real time the spike spent in its own per-frame work: stepping, drawing the car and the wireframes. */
  readonly spikeRealMs: number;
  readonly steps: number;
  readonly solverRealMs: number;
  readonly contactRealMs: number;
  /** How many terrain rebuilds the frame ran, and their cost split between collecting the patch and the colliders. */
  readonly rebuilds: number;
  readonly rebuildCollectRealMs: number;
  readonly rebuildCollidersRealMs: number;
  /** The car at the frame's end, which is where a rebuild of that frame happened to within a step's travel. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly speed: number;
}

/** What makes two recordings comparable. */
export interface PerfContext {
  readonly surface: string;
  readonly rampRunCells: number;
  readonly contactModel: string;
  readonly car: string;
  readonly userAgent: string;
  /** The GPU's renderer string, when the game's canvas exposes it. */
  readonly gpuRenderer: string | undefined;
}

/** A frame is a hitch when it takes this many times the median frame, so the bar follows the display's refresh. */
export const HITCH_FACTOR = 2;
const WORST_FRAME_COUNT = 10;
export const PERCENTILES = [50, 90, 95, 99] as const;

export interface PerfSummary {
  readonly frames: number;
  readonly meanFrameRealMs: number;
  readonly maxFrameRealMs: number;
  /** Nearest-rank percentiles of the frame time, keyed by percent. */
  readonly frameRealMsPercentiles: Readonly<Record<string, number>>;
  /** The frame time above which a frame counts as a hitch. */
  readonly hitchThresholdRealMs: number;
  readonly hitchFrames: number;
  /** Hitch frames that ran a rebuild, and their share of all hitch frames; undefined when there was no hitch. */
  readonly hitchFramesWithRebuild: number;
  readonly hitchShareWithRebuild: number | undefined;
  /** The other way round: frames that ran a rebuild, and how many of them were hitches. */
  readonly rebuildFrames: number;
  readonly rebuildFramesThatHitched: number;
  readonly rebuilds: number;
  /** Metres between the car's positions at successive rebuilds. */
  readonly rebuildSpacingMetres: { readonly mean: number; readonly min: number; readonly max: number } | undefined;
  /** The slowest frames, longest first, with what each held. */
  readonly worstFrames: readonly (PerfSample & { readonly index: number })[];
}

export interface PerfReport {
  readonly context: PerfContext;
  readonly summary: PerfSummary;
  readonly samples: readonly PerfSample[];
}

const mean = (values: readonly number[]): number =>
  values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;

/** The value at or below which `percent` of the sorted values lie, by nearest rank. */
const percentile = (sorted: readonly number[], percent: number): number =>
  sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.ceil((percent / 100) * sorted.length) - 1)]!;

export const summarise = (samples: readonly PerfSample[]): PerfSummary => {
  const times = samples.map(({ frameRealMs }) => frameRealMs).sort((a, b) => a - b);
  const hitchThresholdRealMs = HITCH_FACTOR * percentile(times, 50);
  const hitches = samples.filter(({ frameRealMs }) => frameRealMs > hitchThresholdRealMs);
  const rebuildFrames = samples.filter(({ rebuilds }) => rebuilds > 0);
  const hitchesWithRebuild = hitches.filter(({ rebuilds }) => rebuilds > 0).length;
  const spacing = rebuildFrames
    .slice(1)
    .map((sample, index) => Math.hypot(sample.x - rebuildFrames[index]!.x, sample.z - rebuildFrames[index]!.z));
  return {
    frames: samples.length,
    meanFrameRealMs: mean(times),
    maxFrameRealMs: times.at(-1) ?? 0,
    frameRealMsPercentiles: Object.fromEntries(
      PERCENTILES.map((percent) => [`p${percent}`, percentile(times, percent)]),
    ),
    hitchThresholdRealMs,
    hitchFrames: hitches.length,
    hitchFramesWithRebuild: hitchesWithRebuild,
    hitchShareWithRebuild: hitches.length === 0 ? undefined : hitchesWithRebuild / hitches.length,
    rebuildFrames: rebuildFrames.length,
    rebuildFramesThatHitched: rebuildFrames.filter(({ frameRealMs }) => frameRealMs > hitchThresholdRealMs).length,
    rebuilds: rebuildFrames.reduce((sum, { rebuilds }) => sum + rebuilds, 0),
    rebuildSpacingMetres:
      spacing.length === 0 ? undefined : { mean: mean(spacing), min: Math.min(...spacing), max: Math.max(...spacing) },
    worstFrames: samples
      .map((sample, index) => ({ ...sample, index }))
      .sort((a, b) => b.frameRealMs - a.frameRealMs)
      .slice(0, WORST_FRAME_COUNT),
  };
};

/** The car's state at a frame's end, as the recorder needs it. */
export interface PerfPose {
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly speed: number;
}

/**
 * Collects one `PerfSample` per drawn frame: the owner feeds it each step's timing as the spike world reports it, and
 * calls `frame` once per drawn frame. The first frame only starts the clock, since a frame's time is the gap to the one
 * before.
 */
export class PerfRecorder {
  readonly context: PerfContext;
  private readonly samples: PerfSample[] = [];
  private lastFrameRealMs: number | undefined;
  private pending = {
    steps: 0,
    solverRealMs: 0,
    contactRealMs: 0,
    rebuilds: 0,
    rebuildCollectRealMs: 0,
    rebuildCollidersRealMs: 0,
  };

  constructor(context: PerfContext) {
    this.context = context;
  }

  get frames(): number {
    return this.samples.length;
  }

  step({ solverRealMs, contactRealMs, rebuild }: StepTiming): void {
    const { pending } = this;
    pending.steps += 1;
    pending.solverRealMs += solverRealMs;
    pending.contactRealMs += contactRealMs;
    if (rebuild) {
      pending.rebuilds += 1;
      pending.rebuildCollectRealMs += rebuild.collectRealMs;
      pending.rebuildCollidersRealMs += rebuild.collidersRealMs;
    }
  }

  frame(nowRealMs: number, spikeRealMs: number, { position, speed }: PerfPose): void {
    const previous = this.lastFrameRealMs;
    this.lastFrameRealMs = nowRealMs;
    const held = this.pending;
    this.pending = {
      steps: 0,
      solverRealMs: 0,
      contactRealMs: 0,
      rebuilds: 0,
      rebuildCollectRealMs: 0,
      rebuildCollidersRealMs: 0,
    };
    if (previous !== undefined) {
      this.samples.push({ frameRealMs: nowRealMs - previous, spikeRealMs, ...held, ...position, speed });
    }
  }

  report(): PerfReport {
    return { context: this.context, summary: summarise(this.samples), samples: this.samples };
  }
}

export const perfReportJson = (report: PerfReport): string => JSON.stringify(report, null, 1);
