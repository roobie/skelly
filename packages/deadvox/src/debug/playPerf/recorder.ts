import type { FrameObservation, GpuTimeResult, WorldCounts } from '@skelly/presentation/debug';
import type { skyRendererIdentity } from '../skyRouteObserver.ts';
import { type Column, FrameStore, type Row } from './frameStore.ts';
import { type SegmentSummary, segmentsOf, summariseSegment } from './summary.ts';

type GraphicsValues = Readonly<Record<string, number | boolean>>;

/** What makes two recordings comparable. */
export interface PlayPerfHeader {
  readonly buildRevision: string;
  readonly site: string;
  readonly seed: number;
  /** Calendar seconds the game started at. */
  readonly calendarStart: number;
  readonly viewRadiusM: number;
  readonly blockSize: number;
  /** The GPU, canvas, device pixel ratio and browser, as `skyRendererIdentity` reads them; null without a renderer. */
  readonly hardware: ReturnType<typeof skyRendererIdentity> | null;
  /** The graphics settings in force when recording began. */
  readonly graphics: GraphicsValues;
  readonly frameCap: number;
}

export type PerfEventKind =
  | 'scale-change'
  | 'setting-change'
  | 'resolution-change'
  | 'pause'
  | 'resume'
  | 'visibility-change'
  | 'focus-loss'
  | 'focus-return';

/** Something that happened between frames, where `frame` is the first frame drawn after it. */
export interface PerfEvent {
  readonly kind: PerfEventKind;
  readonly atRealMs: number;
  readonly frame: number;
  readonly detail: Readonly<Record<string, string | number | boolean>>;
}

/** What the page did that can stop the frames or the player's play from being the ordinary run it is judged as. */
type Interruption = Extract<PerfEventKind, 'visibility-change' | 'focus-loss' | 'focus-return'>;

export interface PlayPerfReport {
  readonly header: PlayPerfHeader;
  /** Frames kept, those whose interval was interrupted included. */
  readonly frames: number;
  readonly interruptedFrames: number;
  /** Events past the cap, which went unrecorded. */
  readonly droppedEvents: number;
  readonly segments: readonly SegmentSummary[];
  readonly events: readonly PerfEvent[];
  /** What the world held, about once a second, by the frame it was read at. */
  readonly world: readonly ({ readonly frame: number } & WorldCounts)[];
  /** Every kept frame's numbers, a column each; null where the number was not measured. */
  readonly columns: ReturnType<FrameStore['toJson']>;
}

interface PendingFrame {
  readonly observation: FrameObservation;
  readonly index: number;
  gpuRealMs: number;
}

/**
 * Collects one row per drawn frame of play. A frame's row is closed by the next frame's start, because its interval to
 * that frame is the time its draw preceded, so a change of scale or pause belongs to the draw before it rather than to
 * the segment after. A frame still pending when recording stops or fills the store is dropped, since its interval is
 * unknown. All times come from the caller and only measure; nothing here reaches the simulation.
 */
export class PlayPerfRecorder {
  private readonly header: PlayPerfHeader;
  private readonly originRealMs: number;
  private readonly store: FrameStore;
  private readonly events: PerfEvent[] = [];
  private readonly world: ({ readonly frame: number } & WorldCounts)[] = [];
  private pending: PendingFrame | undefined;
  private previous: FrameObservation | undefined;
  private graphics: GraphicsValues;
  /** When the page was interrupted, until the interval they fall in is closed. */
  private interruptions: number[] = [];
  private observed = 0;
  private interruptedFrames = 0;
  private droppedEvents = 0;

  constructor(header: PlayPerfHeader, originRealMs: number) {
    this.header = header;
    this.originRealMs = originRealMs;
    this.store = new FrameStore(header.frameCap);
    this.graphics = header.graphics;
  }

  /** The frames kept so far. */
  get frames(): number {
    return this.store.size;
  }

  /** Whether the store holds as many frames as it may, so the recording is over. */
  get full(): boolean {
    return this.store.full;
  }

  observeFrame(frame: FrameObservation): void {
    if (this.full) {
      return;
    }
    if (this.pending) {
      this.close(this.pending, frame.startRealMs);
      this.pending = undefined;
    }
    if (this.full) {
      return;
    }
    this.noteChanges(frame);
    this.pending = { observation: frame, index: this.observed, gpuRealMs: Number.NaN };
    this.previous = frame;
    this.observed += 1;
  }

  /** A GPU timing that resolved late; a draw the recording no longer holds, or at another scale, leaves it unrecorded. */
  observeGpuResult({ drawId, gpuRealMs, scale }: GpuTimeResult): void {
    const { pending } = this;
    if (pending?.observation.drawId === drawId) {
      if (pending.observation.renderScale === scale) {
        pending.gpuRealMs = gpuRealMs;
      }
      return;
    }
    const index = this.store.indexOfDraw(drawId);
    if (index >= 0 && this.store.at('renderScale', index) === scale) {
      this.store.set('gpuRealMs', index, gpuRealMs);
    }
  }

  /** The page was hidden or shown, or lost or regained focus, at `atRealMs`. */
  interrupt(kind: Interruption, atRealMs: number, detail: PerfEvent['detail'] = {}): void {
    this.addEvent(kind, atRealMs, detail);
    this.interruptions.push(atRealMs);
  }

  /** The graphics settings as they stand at `atRealMs`; each one that differs from the last reading is an event. */
  observeGraphics(atRealMs: number, values: GraphicsValues): void {
    for (const [key, to] of Object.entries(values)) {
      const from = this.graphics[key];
      if (from !== to) {
        this.addEvent('setting-change', atRealMs, { key, from: String(from), to: String(to) });
      }
    }
    this.graphics = values;
  }

  report(): PlayPerfReport {
    return {
      header: this.header,
      frames: this.store.size,
      interruptedFrames: this.interruptedFrames,
      droppedEvents: this.droppedEvents,
      segments: segmentsOf(this.store).map((range) => summariseSegment(this.store, range)),
      events: this.events,
      world: this.world,
      columns: this.store.toJson(),
    };
  }

  private addEvent(kind: PerfEventKind, atRealMs: number, detail: PerfEvent['detail']): void {
    if (this.events.length >= this.store.capacity) {
      this.droppedEvents += 1;
      return;
    }
    this.events.push({ kind, atRealMs: atRealMs - this.originRealMs, frame: this.observed, detail });
  }

  /** The changes a frame shows against the one before it. */
  private noteChanges(frame: FrameObservation): void {
    const { previous } = this;
    if (!previous) {
      return;
    }
    const at = frame.startRealMs;
    if (frame.renderScale !== previous.renderScale) {
      this.addEvent('scale-change', at, {
        from: previous.renderScale,
        to: frame.renderScale,
        adaptive: frame.adaptiveScale,
      });
    }
    if (frame.paused !== previous.paused) {
      this.addEvent(frame.paused ? 'pause' : 'resume', at, {});
    }
    const [before, now] = [previous.draws, frame.draws];
    if (
      before &&
      now &&
      (before.drawingBufferWidth !== now.drawingBufferWidth || before.drawingBufferHeight !== now.drawingBufferHeight)
    ) {
      this.addEvent('resolution-change', at, {
        from: `${before.drawingBufferWidth}x${before.drawingBufferHeight}`,
        to: `${now.drawingBufferWidth}x${now.drawingBufferHeight}`,
      });
    }
  }

  /** Stores `pending` with its interval to the frame that began at `nextStartRealMs`. */
  private close(pending: PendingFrame, nextStartRealMs: number): void {
    const { observation } = pending;
    const interrupted = this.interruptions.some((at) => at >= observation.startRealMs && at < nextStartRealMs);
    this.interruptions = this.interruptions.filter((at) => at >= nextStartRealMs);
    if (interrupted) {
      this.interruptedFrames += 1;
    }
    if (observation.world) {
      this.world.push({ frame: pending.index, ...observation.world });
    }
    this.store.push(this.rowOf(pending, nextStartRealMs - observation.startRealMs, interrupted));
  }

  private rowOf({ observation, gpuRealMs }: PendingFrame, intervalRealMs: number, interrupted: boolean): Row {
    const { draws } = observation;
    const row: Record<Column, number> = {
      startRealMs: observation.startRealMs - this.originRealMs,
      intervalRealMs,
      interrupted: interrupted ? 1 : 0,
      paused: observation.paused ? 1 : 0,
      renderScale: observation.renderScale,
      adaptiveScale: observation.adaptiveScale ? 1 : 0,
      drawingBufferWidth: draws?.drawingBufferWidth ?? Number.NaN,
      drawingBufferHeight: draws?.drawingBufferHeight ?? Number.NaN,
      workRealMs: observation.workRealMs,
      simulationRealMs: observation.simulationRealMs,
      renderRealMs: observation.renderRealMs ?? Number.NaN,
      meshingQueueRealMs: observation.meshingQueueRealMs,
      ...observation.phases,
      drawCalls: draws?.calls ?? Number.NaN,
      triangles: draws?.triangles ?? Number.NaN,
      gpuRealMs,
      drawId: observation.drawId,
    };
    return row;
  }
}
