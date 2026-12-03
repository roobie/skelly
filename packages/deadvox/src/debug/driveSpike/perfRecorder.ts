import { percentile } from '@skelly/engine/math';
import type { skyRendererIdentity } from '../skyRouteObserver.ts';
import type { RebuildTiming, StepTiming } from './spikeWorld.ts';
import type { RebuildCause } from './terrainColliders.ts';

/**
 * What a tester's machine did while driving the spike, one sample per drawn frame. All times are real time, read
 * from the browser's clock for measuring only: nothing here reaches the simulation.
 */
export interface PerfSample {
  /** Real time from the start of this frame's spike work to the start of the next frame's, so it spans the draw. */
  readonly frameRealMs: number;
  /** Real time the spike spent in its own per-frame work: stepping, drawing the car and the wireframes. */
  readonly spikeRealMs: number;
  readonly steps: number;
  readonly solverRealMs: number;
  readonly contactRealMs: number;
  /** How many terrain collider changes the frame ran, and their cost split between gathering the pieces and the colliders. */
  readonly rebuilds: number;
  readonly rebuildCollectRealMs: number;
  readonly rebuildCollidersRealMs: number;
  /** The car at the end of the frame's spike work. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly speed: number;
  /**
   * How far ahead along its nose the terrain was generated, up to twice the view radius, past which no led circle
   * reaches; past it the ground reads solid.
   */
  readonly generatedAheadMetres: number;
  /** How far ahead along its nose the terrain was meshed and drawn, up to the same limit; past it the view shows void. */
  readonly drawnAheadMetres: number;
}

/**
 * One change to the terrain colliders, with where the car was, the sample it landed in, how many pieces it built and
 * dropped, and how many still waited after it: a count that keeps growing means the budget falls behind the car.
 */
export interface PerfRebuild {
  readonly frame: number;
  readonly cause: RebuildCause;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly collectRealMs: number;
  readonly collidersRealMs: number;
  readonly built: number;
  readonly dropped: number;
  readonly waiting: number;
}

/** What makes two recordings comparable. */
export interface PerfContext {
  readonly surface: string;
  readonly contactModel: string;
  readonly car: string;
  /** The build's placement key, which names the car beside its display name. */
  readonly carKey: string;
  readonly buildRevision: string;
  readonly site: string;
  readonly seed: number;
  /** Whether a lap replay was running when recording started, so two runs can be checked for the same route. */
  readonly lapReplay: boolean;
  /** Whether the view meshed its disc led ahead of the car rather than around itself. */
  readonly lookAhead: boolean;
  /** The ramp length of each block type that has one, by block id: they shape the ramps and so their colliders' cost. */
  readonly rampLengths: Readonly<Record<string, number>>;
  /** The GPU and canvas the game draws with, as `skyRendererIdentity` reads them; undefined without a renderer. */
  readonly hardware: ReturnType<typeof skyRendererIdentity> | undefined;
}

/** The ramp lengths of `blocks`, by block id, for `PerfContext.rampLengths`. */
export const rampLengthsOf = (
  blocks: readonly { readonly id: string; readonly rampLength?: number | undefined }[],
): Record<string, number> =>
  Object.fromEntries(blocks.flatMap(({ id, rampLength }) => (rampLength ? [[id, rampLength]] : [])));

/**
 * A frame is a hitch when it takes this many times the median frame, so the bar follows the display's refresh.
 * @internal Exported for tests.
 */
export const HITCH_FACTOR = 2;
const WORST_FRAME_COUNT = 10;
const PERCENTILES = [50, 90, 95, 99] as const;

/** @internal Exported for tests. */
export interface Spread {
  readonly median: number;
  readonly max: number;
}

interface PerfSummary {
  readonly frames: number;
  readonly meanFrameRealMs: number;
  readonly maxFrameRealMs: number;
  /** Nearest-rank percentiles of the frame time, keyed by percent. */
  readonly frameRealMsPercentiles: Readonly<Record<string, number>>;
  /** The frame time above which a frame counts as a hitch. */
  readonly hitchThresholdRealMs: number;
  readonly hitchFrames: number;
  /** Hitch frames that ran a rebuild, and their share of all hitch frames; null when there was no hitch. */
  readonly hitchFramesWithRebuild: number;
  readonly hitchShareWithRebuild: number | null;
  /** The other way round: frames that ran a rebuild, and how many of them were hitches. */
  readonly rebuildFrames: number;
  readonly rebuildFramesThatHitched: number;
  readonly rebuilds: number;
  /** A frame the car covers much ground in costs more than its time says, so the report carries the speed beside it. */
  readonly medianSpeed: number;
  readonly maxSpeed: number;
  readonly leastGeneratedAheadMetres: number;
  readonly leastDrawnAheadMetres: number;
  /** Null without a recorded frame. */
  readonly travelRebuildsPerRealSecond: number | null;
  /** One whole rebuild, collecting and colliders together; null when there was none. */
  readonly rebuildRealMs: Spread | null;
  /** One physics step, solver and contact model together, averaged over a frame that ran several; null without any. */
  readonly stepRealMs: Spread | null;
  /** Metres the car went between successive rebuilds caused by travel, edits and set-up left out. */
  readonly travelRebuildSpacingMetres: { readonly mean: number; readonly min: number; readonly max: number } | null;
  /** The slowest frames, longest first, with what each held. */
  readonly worstFrames: readonly (PerfSample & { readonly index: number })[];
}

export interface PerfReport {
  readonly context: PerfContext;
  readonly summary: PerfSummary;
  readonly samples: readonly PerfSample[];
  readonly rebuilds: readonly PerfRebuild[];
}

const mean = (values: readonly number[]): number =>
  values.length === 0 ? 0 : values.reduce((sum, value) => sum + value, 0) / values.length;

const maxOf = (values: readonly number[]): number => values.reduce((most, value) => Math.max(most, value), 0);

/** The median and the most of `values`; null for none. @internal Exported for tests. */
export const spreadOf = (values: readonly number[]): Spread | null =>
  values.length === 0 ? null : { median: percentile(values, 0.5), max: maxOf(values) };

/** @internal Exported for tests. */
export const summarise = (samples: readonly PerfSample[], rebuilds: readonly PerfRebuild[]): PerfSummary => {
  const times = samples.map(({ frameRealMs }) => frameRealMs);
  const hitchThresholdRealMs = HITCH_FACTOR * percentile(times, 0.5);
  const hitches = samples.filter(({ frameRealMs }) => frameRealMs > hitchThresholdRealMs);
  const rebuildFrames = samples.filter((sample) => sample.rebuilds > 0);
  const hitchesWithRebuild = hitches.filter((sample) => sample.rebuilds > 0).length;
  const speeds = samples.map(({ speed }) => speed);
  const travel = rebuilds.filter(({ cause }) => cause === 'travel');
  const spacing = travel.slice(1).map((at, index) => Math.hypot(at.x - travel[index]!.x, at.z - travel[index]!.z));
  return {
    frames: samples.length,
    meanFrameRealMs: mean(times),
    maxFrameRealMs: maxOf(times),
    frameRealMsPercentiles: Object.fromEntries(
      PERCENTILES.map((percent) => [`p${percent}`, percentile(times, percent / 100)]),
    ),
    hitchThresholdRealMs,
    hitchFrames: hitches.length,
    hitchFramesWithRebuild: hitchesWithRebuild,
    hitchShareWithRebuild: hitches.length === 0 ? null : hitchesWithRebuild / hitches.length,
    rebuildFrames: rebuildFrames.length,
    rebuildFramesThatHitched: rebuildFrames.filter(({ frameRealMs }) => frameRealMs > hitchThresholdRealMs).length,
    rebuilds: rebuilds.length,
    medianSpeed: percentile(speeds, 0.5),
    maxSpeed: maxOf(speeds),
    leastGeneratedAheadMetres: samples.reduce(
      (least, { generatedAheadMetres }) => Math.min(least, generatedAheadMetres),
      Number.POSITIVE_INFINITY,
    ),
    leastDrawnAheadMetres: samples.reduce(
      (least, { drawnAheadMetres }) => Math.min(least, drawnAheadMetres),
      Number.POSITIVE_INFINITY,
    ),
    travelRebuildsPerRealSecond: samples.length === 0 ? null : travel.length / ((mean(times) * samples.length) / 1000),
    rebuildRealMs: spreadOf(rebuilds.map(({ collectRealMs, collidersRealMs }) => collectRealMs + collidersRealMs)),
    stepRealMs: spreadOf(
      samples
        .filter(({ steps }) => steps > 0)
        .map(({ steps, solverRealMs, contactRealMs }) => (solverRealMs + contactRealMs) / steps),
    ),
    travelRebuildSpacingMetres:
      spacing.length === 0
        ? null
        : {
            mean: mean(spacing),
            min: spacing.reduce((least, each) => Math.min(least, each), Number.POSITIVE_INFINITY),
            max: maxOf(spacing),
          },
    worstFrames: samples
      .map((sample, index) => ({ ...sample, index }))
      .sort((a, b) => b.frameRealMs - a.frameRealMs)
      .slice(0, WORST_FRAME_COUNT),
  };
};

/** The car's state at the end of a frame's spike work, as the recorder needs it. */
export interface PerfPose {
  readonly position: { readonly x: number; readonly y: number; readonly z: number };
  readonly speed: number;
  readonly generatedAheadMetres: number;
  readonly drawnAheadMetres: number;
}

interface Pending {
  steps: number;
  solverRealMs: number;
  contactRealMs: number;
  rebuilds: number;
  rebuildCollectRealMs: number;
  rebuildCollidersRealMs: number;
}

const emptyPending = (): Pending => ({
  steps: 0,
  solverRealMs: 0,
  contactRealMs: 0,
  rebuilds: 0,
  rebuildCollectRealMs: 0,
  rebuildCollidersRealMs: 0,
});

/**
 * Collects one `PerfSample` per drawn frame. The owner calls `begin` as the spike's work for a frame starts and `end`
 * when it is done, and passes the world's step and rebuild timings in between. A frame's sample is closed by the next
 * `begin`, so its time runs through the rest of the frame's work, the draw included, and a rebuild's cost lands in the
 * frame that ran it. A frame still open when recording stops is dropped with its rebuilds, since its time is not
 * known.
 */
export class PerfRecorder {
  readonly context: PerfContext;
  private readonly samples: PerfSample[] = [];
  private readonly rebuilds: PerfRebuild[] = [];
  private open:
    | {
        startedRealMs: number;
        pending: Pending;
        rebuilds: Omit<PerfRebuild, 'frame'>[];
        spikeRealMs: number;
        pose: PerfPose | undefined;
      }
    | undefined;

  constructor(context: PerfContext) {
    this.context = context;
  }

  /** The frames closed so far. */
  get frames(): number {
    return this.samples.length;
  }

  begin(nowRealMs: number): void {
    const { open } = this;
    if (open?.pose) {
      const { position, ...ahead } = open.pose;
      this.samples.push({
        frameRealMs: nowRealMs - open.startedRealMs,
        spikeRealMs: open.spikeRealMs,
        ...open.pending,
        ...position,
        ...ahead,
      });
      this.rebuilds.push(...open.rebuilds.map((rebuild) => ({ frame: this.samples.length - 1, ...rebuild })));
    }
    this.open = { startedRealMs: nowRealMs, pending: emptyPending(), rebuilds: [], spikeRealMs: 0, pose: undefined };
  }

  step({ solverRealMs, contactRealMs }: StepTiming): void {
    const pending = this.open?.pending;
    if (pending) {
      pending.steps += 1;
      pending.solverRealMs += solverRealMs;
      pending.contactRealMs += contactRealMs;
    }
  }

  rebuild({ cause, centre, collectRealMs, collidersRealMs, built, dropped, waiting }: RebuildTiming): void {
    if (this.open) {
      const { pending } = this.open;
      pending.rebuilds += 1;
      pending.rebuildCollectRealMs += collectRealMs;
      pending.rebuildCollidersRealMs += collidersRealMs;
      this.open.rebuilds.push({ cause, ...centre, collectRealMs, collidersRealMs, built, dropped, waiting });
    }
  }

  end(spikeRealMs: number, { position, speed, generatedAheadMetres, drawnAheadMetres }: PerfPose): void {
    if (this.open) {
      this.open.spikeRealMs = spikeRealMs;
      this.open.pose = { position, speed, generatedAheadMetres, drawnAheadMetres };
    }
  }

  report(): PerfReport {
    return {
      context: this.context,
      summary: summarise(this.samples, this.rebuilds),
      samples: this.samples,
      rebuilds: this.rebuilds,
    };
  }
}

export const perfReportJson = (report: PerfReport): string => JSON.stringify(report, null, 1);
