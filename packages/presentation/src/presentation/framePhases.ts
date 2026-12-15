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

const emptyTimes = (): { -readonly [Key in keyof FramePhaseTimes]: number } => ({
  syncWorldRealMs: 0,
  poseRealMs: 0,
  activeActorTickRealMs: 0,
  activeActorTicks: 0,
  backgroundActorTickRealMs: 0,
  backgroundActorTicks: 0,
});

/**
 * The real time one frame spends in each phase, summed over every call it makes. The clock is the caller's and only
 * measures: nothing here reaches the simulation. The sync and pose phases run inside the frame's work, and the actor
 * ticks run inside the simulation step.
 */
export class FramePhases {
  private sums = emptyTimes();

  private readonly now: () => number;

  constructor(now: () => number) {
    this.now = now;
  }

  time<T>(phase: FramePhase, run: () => T): T {
    const started = this.now();
    try {
      return run();
    } finally {
      this.sums[`${phase}RealMs`] += this.now() - started;
    }
  }

  /** The `SessionOptions.aroundActorTick` wrapper. */
  actorTick = (phase: ActorTickPhase, tick: () => void): void => {
    const started = this.now();
    try {
      tick();
    } finally {
      const key = phase === 'active' ? 'activeActorTick' : 'backgroundActorTick';
      this.sums[`${key}RealMs`] += this.now() - started;
      this.sums[`${key}s`] += 1;
    }
  };

  /** The sums since the last call, which start afresh. */
  take(): FramePhaseTimes {
    const { sums } = this;
    this.sums = emptyTimes();
    return sums;
  }
}
