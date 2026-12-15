import type { ActorTickPhase } from '@skelly/engine/session';

/** The phases play's own frame callback times; `syncWorld` and `pose` each run once a frame. */
type FramePhase = 'syncWorld' | 'pose';

export interface FramePhaseTimes {
  readonly syncWorldRealMs: number;
  /** The camera, the held items and the figure's pose, with the arguments they are posed from. */
  readonly poseRealMs: number;
  /** The near actors' ticks, which run zero or several times a frame, summed. */
  readonly activeActorTickRealMs: number;
  readonly activeActorTicks: number;
  /** The far actors' slice ticks, summed over the frame. */
  readonly backgroundActorTickRealMs: number;
  readonly backgroundActorTicks: number;
}

type Sums = { -readonly [Key in keyof FramePhaseTimes]: number };

const emptySums = (): Sums => ({
  syncWorldRealMs: 0,
  poseRealMs: 0,
  activeActorTickRealMs: 0,
  activeActorTicks: 0,
  backgroundActorTickRealMs: 0,
  backgroundActorTicks: 0,
});

/**
 * The real time one frame spends in each phase, summed over every call it makes. Nothing is read or allocated unless
 * `measuring` is on, so ordinary play pays one flag test per bracket. The clock is the caller's and only measures:
 * nothing here reaches the simulation. The sync and pose phases run inside the frame's work, and the actor ticks run
 * inside the simulation step.
 */
export class FramePhases {
  /** Whether the brackets read the clock; the play loop sets it once a frame from whether anyone is recording. */
  measuring = false;

  private readonly sums = emptySums();
  private readonly tickStarts: Record<ActorTickPhase, number> = { active: 0, background: 0 };
  private readonly now: () => number;

  constructor(now: () => number) {
    this.now = now;
  }

  /** Opens a phase's bracket; pass the result to `end`. */
  begin(): number {
    return this.measuring ? this.now() : 0;
  }

  end(phase: FramePhase, startedRealMs: number): void {
    if (this.measuring) {
      this.sums[`${phase}RealMs`] += this.now() - startedRealMs;
    }
  }

  /** The `SessionOptions.aroundActorTick` brackets. */
  readonly actorTick = {
    begin: (phase: ActorTickPhase): void => {
      if (this.measuring) {
        this.tickStarts[phase] = this.now();
      }
    },
    end: (phase: ActorTickPhase): void => {
      if (this.measuring) {
        const key = phase === 'active' ? 'activeActorTick' : 'backgroundActorTick';
        this.sums[`${key}RealMs`] += this.now() - this.tickStarts[phase];
        this.sums[`${key}s`] += 1;
      }
    },
  };

  /** Starts a frame's sums afresh. */
  reset(): void {
    Object.assign(this.sums, emptySums());
  }

  /** The sums since the last `reset`. */
  read(): FramePhaseTimes {
    return { ...this.sums };
  }
}
