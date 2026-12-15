import type { RealTimestamp } from '@skelly/engine/sim';
import type { DrawSubmission } from '../render/drawCounters.ts';
import type { Mood } from '../render/mood.ts';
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
  /** The debug tools, which may not exist when the sources are made. */
  readonly debug: () => DebugRuntime | undefined;
}

/** What play measured of one frame itself, which the sources do not hold. */
interface FrameMeasures {
  readonly workRealMs: number;
  readonly paused: boolean;
  readonly simulationRealMs: number;
  readonly renderRealMs: number | null;
  readonly meshingQueueRealMs: number;
}

/** Hands the debug tools one observation of each frame of play, and each GPU timing as it resolves. */
export class FrameObserver {
  private worldCountsAt = Number.NEGATIVE_INFINITY;

  private readonly sources: FrameSources;

  constructor(sources: FrameSources) {
    this.sources = sources;
    if (sources.mood) {
      sources.mood.onGpuResult = (result) => sources.debug()?.observeGpuResult(result);
    }
  }

  /** Call once a frame, after its world is drawn and its work measured. */
  observe(startRealMs: RealTimestamp, measures: FrameMeasures): void {
    const { mood, shadows, phases, drawSubmission, debug } = this.sources;
    const debugTools = debug();
    if (!debugTools?.observesFrames) {
      return;
    }
    debugTools.observeFrame({
      ...measures,
      drawId: mood?.drawCount ?? 0,
      startRealMs,
      renderScale: mood?.renderScale ?? 1,
      adaptiveScale: mood?.adaptiveActive ?? false,
      draws: drawSubmission(),
      phases: { ...phases.take(), ...(shadows?.shadowFrame ?? NO_SHADOW_FRAME_TIMES) },
      world: this.worldCountsIfDue(startRealMs),
    });
  }

  private worldCountsIfDue(now: RealTimestamp): WorldCounts | undefined {
    if (now - this.worldCountsAt < WORLD_COUNTS_EVERY_REAL_MS) {
      return undefined;
    }
    this.worldCountsAt = now;
    return this.sources.worldCounts();
  }
}
