import { percentile } from '@skelly/engine/math';
import type { skyRendererIdentity } from '../skyRouteObserver.ts';
import type { RebuildCause, RebuildTiming, StepTiming } from './spikeWorld.ts';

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
  /** How many terrain rebuilds the frame ran, and their cost split between collecting the patch and the colliders. */
  readonly rebuilds: number;
  readonly rebuildCollectRealMs: number;
  readonly rebuildCollidersRealMs: number;
  /** The car at the end of the frame's spike work. */
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly speed: number;
}

/** One terrain rebuild, with where the window was centred and the sample it landed in. */
export interface PerfRebuild {
  readonly frame: number;
  readonly cause: RebuildCause;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly collectRealMs: number;
  readonly collidersRealMs: number;
}

/** What makes two recordings comparable. */
export interface PerfContext {
  readonly surface: string;
  readonly rampRunCells: number;
  readonly contactModel: string;
  readonly car: string;
  /** The build's placement key, which names the car beside its display name. */
  readonly carKey: string;
  readonly buildRevision: string;
  readonly site: string;
  readonly seed: number;
  /** Whether a lap replay was running when recording started, so two runs can be checked for the same route. */
  readonly lapReplay: boolean;
  /** The GPU and canvas the game draws with, as `skyRendererIdentity` reads them; undefined without a renderer. */
  readonly hardware: ReturnType<typeof skyRendererIdentity> | undefined;
}

/**
 * A frame is a hitch when it takes this many times the median frame, so the bar follows the display's refresh.
 * @internal Exported for tests.
 */
export const HITCH_FACTOR = 2;
const WORST_FRAME_COUNT = 10;
const PERCENTILES = [50, 90, 95, 99] as const;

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
  /** Metres between the window centres of successive rebuilds caused by travel, edits and set-up left out. */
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

/** @internal Exported for tests. */
export const summarise = (samples: readonly PerfSample[], rebuilds: readonly PerfRebuild[]): PerfSummary => {
  const times = samples.map(({ frameRealMs }) => frameRealMs);
  const hitchThresholdRealMs = HITCH_FACTOR * percentile(times, 0.5);
  const hitches = samples.filter(({ frameRealMs }) => frameRealMs > hitchThresholdRealMs);
  const rebuildFrames = samples.filter((sample) => sample.rebuilds > 0);
  const hitchesWithRebuild = hitches.filter((sample) => sample.rebuilds > 0).length;
  const travel = rebuilds.filter(({ cause }) => cause === 'travel');
  const spacing = travel.slice(1).map((at, index) => Math.hypot(at.x - travel[index]!.x, at.z - travel[index]!.z));
  return {
    frames: samples.length,
    meanFrameRealMs: mean(times),
    maxFrameRealMs: times.reduce((most, time) => Math.max(most, time), 0),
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
    travelRebuildSpacingMetres:
      spacing.length === 0
        ? null
        : {
            mean: mean(spacing),
            min: spacing.reduce((least, each) => Math.min(least, each), Number.POSITIVE_INFINITY),
            max: spacing.reduce((most, each) => Math.max(most, each), 0),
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
      const { position, speed } = open.pose;
      this.samples.push({
        frameRealMs: nowRealMs - open.startedRealMs,
        spikeRealMs: open.spikeRealMs,
        ...open.pending,
        ...position,
        speed,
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

  rebuild({ cause, centre, collectRealMs, collidersRealMs }: RebuildTiming): void {
    if (this.open) {
      const { pending } = this.open;
      pending.rebuilds += 1;
      pending.rebuildCollectRealMs += collectRealMs;
      pending.rebuildCollidersRealMs += collidersRealMs;
      this.open.rebuilds.push({ cause, ...centre, collectRealMs, collidersRealMs });
    }
  }

  end(spikeRealMs: number, { position, speed }: PerfPose): void {
    if (this.open) {
      this.open.spikeRealMs = spikeRealMs;
      this.open.pose = { position, speed };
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
