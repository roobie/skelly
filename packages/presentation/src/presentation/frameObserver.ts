import type { RealTimestamp } from '@skelly/engine/sim';
import type { DrawSubmission } from '../render/drawCounters.ts';
import type { GpuTimeResult, Mood } from '../render/mood.ts';
import { NO_SHADOW_FRAME_TIMES, type ShadowFrameTimes } from '../render/shadowFrameTimes.ts';
import type { DebugRuntime, WorldCounts } from './debugInterface.ts';
import type { FramePhases } from './framePhases.ts';

/** How often a frame's observation carries what the world held, which changes slowly. */
const WORLD_COUNTS_EVERY_REAL_MS = 1000;

interface FrameSources {
  readonly mood: Pick<Mood, 'drawCount' | 'renderScale' | 'adaptiveActive' | 'onGpuResult'> | undefined;
  readonly shadows: { readonly shadowFrame: ShadowFrameTimes } | undefined;
  readonly phases: FramePhases;
  readonly drawSubmission: () => DrawSubmission | null;
  readonly worldCounts: () => WorldCounts;
  /** Read only for a frame that is observed. */
  readonly measures: () => FrameMeasures;
  /** Whether the simulation stood still this frame, for any reason. */
  readonly simulationPaused: () => boolean;
  /** The debug tools, which may not exist when the sources are made. */
  readonly debug: () => DebugRuntime | undefined;
}

/** What play measured of one frame itself, which the sources do not hold. */
interface FrameMeasures {
  readonly simulationRealMs: number;
  readonly renderRealMs: number | null;
  readonly meshingQueueRealMs: number;
}

/** Hands the debug tools one observation of each frame of play, and each GPU timing as it resolves. */
export class FrameObserver {
  private worldCountsAt = Number.NEGATIVE_INFINITY;
  private drawsAtBegin = 0;
  private observing = false;

  private readonly sources: FrameSources;

  private readonly publishGpuResult = (result: GpuTimeResult): void => {
    this.sources.debug()?.observeGpuResult(result);
  };

  constructor(sources: FrameSources) {
    this.sources = sources;
  }

  /**
   * Call first in every frame. Whether the frame is observed is fixed here, so a frame that nobody records reads no
   * clock, builds nothing and leaves GPU timings on the renderer's own scalar path.
   */
  begin(): void {
    const { mood, phases, debug } = this.sources;
    this.observing = debug()?.observesFrames === true;
    phases.measuring = this.observing;
    this.drawsAtBegin = mood?.drawCount ?? 0;
    if (mood) {
      mood.onGpuResult = this.observing ? this.publishGpuResult : undefined;
    }
    if (this.observing) {
      phases.reset();
    }
  }

  /** Call last in every frame, once its world is drawn and its work measured. */
  end(startRealMs: RealTimestamp, workRealMs: number): void {
    if (!this.observing) {
      return;
    }
    const { mood, shadows, phases, drawSubmission, simulationPaused, debug, measures } = this.sources;
    const drawCount = mood?.drawCount ?? 0;
    const drew = drawCount > this.drawsAtBegin;
    debug()?.observeFrame({
      ...measures(),
      workRealMs,
      drawId: drew ? drawCount : null,
      drawSkipped: mood !== undefined && !drew,
      startRealMs,
      paused: simulationPaused(),
      renderScale: mood?.renderScale ?? 1,
      adaptiveScale: mood?.adaptiveActive ?? false,
      draws: drawSubmission(),
      phases: { ...phases.read(), ...(shadows?.shadowFrame ?? NO_SHADOW_FRAME_TIMES) },
      world: this.worldCountsIfDue(startRealMs),
    });
  }

  /** The counts are read afresh, and their position copied so the frame's later movement cannot change a sample. */
  private worldCountsIfDue(now: RealTimestamp): WorldCounts | undefined {
    if (now - this.worldCountsAt < WORLD_COUNTS_EVERY_REAL_MS) {
      return undefined;
    }
    this.worldCountsAt = now;
    const counts = this.sources.worldCounts();
    const [x, y, z] = counts.position;
    return { ...counts, position: [x, y, z] };
  }
}
