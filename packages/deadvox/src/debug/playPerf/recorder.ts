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

/** Whether the page can be seen and has the player's focus, either of which being lost makes its frames unordinary. */
export interface PageState {
  readonly visible: boolean;
  readonly focused: boolean;
}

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
  /** The page was already hidden or unfocused when this frame began. */
  readonly suspendedAtStart: boolean;
  /** The page's visibility or focus changed after this frame began. */
  changedSinceStart: boolean;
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
  private page: PageState;
  private observed = 0;
  private interruptedFrames = 0;
  private droppedEvents = 0;

  constructor(header: PlayPerfHeader, originRealMs: number, page: PageState) {
    this.header = header;
    this.originRealMs = originRealMs;
    this.store = new FrameStore(header.frameCap);
    this.page = page;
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
    this.pending = {
      observation: frame,
      index: this.observed,
      suspendedAtStart: this.suspended,
      changedSinceStart: false,
      gpuRealMs: Number.NaN,
    };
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

  /** The page was hidden or shown at `atRealMs`. */
  setVisible(visible: boolean, atRealMs: number): void {
    this.changePage({ ...this.page, visible }, 'visibility-change', atRealMs, { visible });
  }

  /** The page lost or regained the player's focus at `atRealMs`. */
  setFocused(focused: boolean, atRealMs: number): void {
    this.changePage({ ...this.page, focused }, focused ? 'focus-return' : 'focus-loss', atRealMs, {});
  }

  /** A graphics setting changed at `atRealMs`; the first draw begun after it is the first to show it. */
  noteSetting(key: string, from: number | boolean, to: number | boolean, atRealMs: number): void {
    this.addEvent('setting-change', atRealMs, { key, from: String(from), to: String(to) });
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

  private get suspended(): boolean {
    return !(this.page.visible && this.page.focused);
  }

  /**
   * Hiding or unfocusing the page suspends it until both are restored, so every interval in between is interrupted
   * without keeping a timestamp per change.
   */
  private changePage(page: PageState, kind: PerfEventKind, atRealMs: number, detail: PerfEvent['detail']): void {
    this.addEvent(kind, atRealMs, detail);
    this.page = page;
    if (this.pending) {
      this.pending.changedSinceStart = true;
    }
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
    const interrupted = pending.suspendedAtStart || pending.changedSinceStart;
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
      drawId: observation.drawId ?? Number.NaN,
      drawSkipped: observation.drawSkipped ? 1 : 0,
    };
    return row;
  }
}
