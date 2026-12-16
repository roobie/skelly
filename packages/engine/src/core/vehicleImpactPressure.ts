import type { Vec3 } from './coords.ts';
import { IMPACT_BOUNDS, NOISE_IMPULSE } from './vehicleImpactBounds.ts';
import type { StrikeCommit } from './vehicleImpactStrikes.ts';

/** A contact normal this upright is the ground holding a body up, which is support against gravity, not a blocker. */
const SUPPORT_NORMAL = 0.7;

/** One contact's push on a participant over a step: its unit normal pointing at the participant, and its impulse. */
export interface ContactPush {
  readonly normal: Readonly<Vec3>;
  readonly impulse: number;
  /** Whether a build's collider applied it, as opposed to terrain, another body or an obstruction the engine added. */
  readonly build: boolean;
}

/**
 * The opposing reactions on a participant along the compression axis over one step, in newton seconds: what pushes it
 * along the axis, what pushes back, and the anchor's share of what pushes back. Solver magnitudes all.
 */
export interface Reactions {
  readonly front: number;
  readonly blockers: number;
  readonly anchor: number;
}

export const NO_REACTIONS: Reactions = { front: 0, blockers: 0, anchor: 0 };

const horizontalUnit = (vector: readonly [number, number, number]): Vec3 | undefined => {
  const length = Math.sqrt(vector[0] * vector[0] + vector[2] * vector[2]);
  return length > NOISE_IMPULSE ? [vector[0] / length, 0, vector[2] / length] : undefined;
};

/**
 * The axis a participant is compressed along: the build's contact normal, flattened to the ground, taken from the
 * builds' net push and, where equal builds oppose, from the strongest single contact (the lowest `order` on a tie).
 */
export const compressionAxis = (pushes: readonly ContactPush[]): Vec3 | undefined => {
  const net: [number, number, number] = [0, 0, 0];
  let strongest: ContactPush | undefined;
  for (const push of pushes) {
    if (!push.build) {
      continue;
    }
    for (const axis of [0, 1, 2] as const) {
      net[axis] += push.normal[axis]! * push.impulse;
    }
    if (!strongest || push.impulse > strongest.impulse) {
      strongest = push;
    }
  }
  return horizontalUnit(net) ?? (strongest && horizontalUnit([...strongest.normal]));
};

/**
 * Splits a participant's contacts along `axis`: pushes with a component along it are the front, pushes against it the
 * blockers. Support against gravity is neither, and `anchor`, the holding joint's reaction against the axis, joins the
 * blockers as its own share.
 */
export const reactionsOf = (pushes: readonly ContactPush[], axis: Readonly<Vec3>, anchor: number): Reactions => {
  let front = 0;
  let blockers = 0;
  for (const { normal, impulse, build } of pushes) {
    if (!build && normal[1] > SUPPORT_NORMAL) {
      continue;
    }
    const along = (normal[0] * axis[0] + normal[2] * axis[2]) * impulse;
    if (along > 0) {
      front += along;
    } else {
      blockers -= along;
    }
  }
  return { front, blockers: blockers + anchor, anchor };
};

/**
 * What a holding joint pushed back along the axis, by the participant's momentum balance: the momentum it gained, less
 * what the contacts gave it. Positive when the joint held it against the axis.
 */
export const anchorReaction = (
  momentum: Readonly<Vec3>,
  pushes: readonly ContactPush[],
  axis: Readonly<Vec3>,
): number => {
  const gained = momentum[0] * axis[0] + momentum[2] * axis[2];
  const given = pushes.reduce(
    (sum, { normal, impulse }) => sum + (normal[0] * axis[0] + normal[2] * axis[2]) * impulse,
    0,
  );
  return Math.max(0, given - gained);
};

/** What the content says of a participant's compression and the trap that may hold it. */
export interface PressureTuning {
  /** Compression, in newtons, above which the participant is crushed. */
  readonly toleranceNewtons: number;
  /** The exchange speed, in metres a second, at which a strike releases a restraint. */
  readonly exchangeThreshold: number;
}

/** Compression over a span of steps, ready to apply as pressure. */
export interface AppliedPressure {
  readonly fromStep: number;
  readonly toStep: number;
  /** Simulation seconds the participant was compressed. */
  readonly simSeconds: number;
  readonly peakNewtons: number;
  /** Whether the peak passed the tolerance. */
  readonly crushed: boolean;
}

/** The anchored participant's compression recorded while strike windows are open on it, applied when they resolve. */
export interface PendingCompression {
  readonly firstStep: number;
  readonly steps: readonly (Reactions & { readonly step: number })[];
  readonly commits: readonly { readonly buildId: number; readonly episode: number; readonly exchangeSpeed: number }[];
}

export interface PressureStep {
  readonly step: number;
  readonly reactions: Reactions;
  /** Whether a restraint holds the participant now. */
  readonly anchored: boolean;
  /** Strike windows open on the participant after this step, across every build. */
  readonly openWindows: number;
  /** The windows that committed on this step, in build order. */
  readonly commits: readonly StrikeCommit[];
}

export interface PressureOutcome {
  /** The restraint's owner is asked to release on this step. */
  readonly release: boolean;
  /** Pressure resolved on this step, or none while compression is held pending or nothing compressed. */
  readonly applied: AppliedPressure | undefined;
  /** The compression this step read, in newtons, for the record's classification; 0 while it is pending. */
  readonly newtons: number;
}

const NOTHING: PressureOutcome = { release: false, applied: undefined, newtons: 0 };

/**
 * One participant's compression. Compression is the smaller of the opposing reactions, so a free hit, support against
 * gravity and several colliders of one build never make it. An anchored participant's compression waits while strike
 * windows are open on it, recorded once per step on the participant, and resolves exactly once when the last window
 * commits or at a deadline a fixed number of steps from the first pending step, whichever comes first. The windows that
 * committed decide the release first; after a release the pending compression is recomputed without the anchor.
 */
export class ParticipantPressure {
  private readonly tuning: PressureTuning;
  private readonly stepSimSeconds: number;
  private waiting: PendingCompression | undefined;

  constructor(tuning: PressureTuning, stepSimSeconds: number, pending?: PendingCompression) {
    this.tuning = tuning;
    this.stepSimSeconds = stepSimSeconds;
    this.waiting = pending && { ...pending, steps: [...pending.steps], commits: [...pending.commits] };
  }

  get pending(): PendingCompression | undefined {
    return this.waiting && { ...this.waiting, steps: [...this.waiting.steps], commits: [...this.waiting.commits] };
  }

  step({ step, reactions, anchored, openWindows, commits }: PressureStep): PressureOutcome {
    const strikeInProgress = openWindows + commits.length > 0;
    if (!(this.waiting || (anchored && strikeInProgress))) {
      return this.apply([{ step, ...reactions }], anchored);
    }
    const waiting = this.waiting ?? { firstStep: step, steps: [], commits: [] };
    this.waiting = {
      ...waiting,
      steps: [...waiting.steps, { step, ...reactions }],
      commits: [
        ...waiting.commits,
        ...commits.map(({ buildId, episode, exchangeSpeed }) => ({ buildId, episode, exchangeSpeed })),
      ],
    };
    const expired = step - this.waiting.firstStep + 1 >= IMPACT_BOUNDS.pressureDeadlineSteps;
    if (anchored && openWindows > 0 && !expired) {
      return NOTHING;
    }
    const { steps, commits: decided } = this.waiting;
    this.waiting = undefined;
    const released = anchored && decided.some(({ exchangeSpeed }) => exchangeSpeed >= this.tuning.exchangeThreshold);
    return { ...this.apply(steps, anchored && !released), release: released };
  }

  /** Compression over `steps`, with the anchor's reaction counted while it still holds. */
  private apply(steps: readonly (Reactions & { readonly step: number })[], anchorHolds: boolean): PressureOutcome {
    let simSeconds = 0;
    let peak = 0;
    for (const { front, blockers, anchor } of steps) {
      const newtons = Math.min(front, anchorHolds ? blockers : blockers - anchor) / this.stepSimSeconds;
      if (newtons > NOISE_IMPULSE) {
        simSeconds += this.stepSimSeconds;
        peak = Math.max(peak, newtons);
      }
    }
    if (simSeconds === 0) {
      return NOTHING;
    }
    return {
      release: false,
      newtons: peak,
      applied: {
        fromStep: steps[0]!.step,
        toStep: steps.at(-1)!.step,
        simSeconds,
        peakNewtons: peak,
        crushed: peak > this.tuning.toleranceNewtons,
      },
    };
  }
}
