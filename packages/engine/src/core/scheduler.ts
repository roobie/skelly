// The fixed-step scheduler. Systems declare a tick rate in simulation seconds. Under
// compression a slow system takes bigger steps instead of more ticks, up to its
// maxStep, so the cost per frame stays bounded (`packages/deadvox/DESIGN.md`, "Simulation architecture";
// `packages/deadvox/CHALLENGES.md`, "Compressed time"). Ticks from all systems run in time order.

import { memberKeysMatch } from './savedParticipation.ts';

export interface SystemSpec {
  readonly id: string;
  /** Ticks per simulation second at 1×. */
  readonly rate: number;
  /**
   * The longest step, in simulation seconds, the system accepts when compression
   * grows its step. Defaults to 1 / rate: the step never grows (physics).
   */
  readonly maxStep?: number;
  /** Dormant systems must not split unrelated work or catch up time before they became active. */
  readonly enabled?: () => boolean;
  /** The simulation time of the system's next known event: a step that would run past it ends there. */
  readonly nextEvent?: () => number | undefined;
  /** One step of `dt` simulation seconds, ending at simulation time `time`. */
  readonly tick: (dt: number, time: number) => void;
}

interface SchedulerCursor {
  id: string;
  done: number;
  ticks: number;
}

export interface SchedulerState {
  time: number;
  registrations: readonly string[];
  systems: readonly SchedulerCursor[];
}

interface Entry {
  readonly spec: SystemSpec;
  readonly step: number;
  readonly maxStep: number;
  /** Simulation time this system has been stepped up to. */
  done: number;
  ticks: number;
  suspended: boolean;
}

/** Float slack when comparing accumulated step times. */
export const SCHEDULER_TIME_EPSILON = 1e-9;

export class Scheduler {
  /** Simulation seconds reached. */
  time = 0;
  private _totalTicks = 0;
  private readonly entries: Entry[] = [];

  /** Monotonic count of system ticks executed on this scheduler instance. */
  get totalTicks(): number {
    return this._totalTicks;
  }

  /** Isolated immutable continuation state; callbacks and system definitions stay in the fresh runtime. */
  snapshotState(): Readonly<SchedulerState> {
    // A tick may capture immediately after activation, before the next selection scan.
    for (const entry of this.entries) {
      this.syncSuspension(entry);
    }
    return Object.freeze({
      time: this.time,
      registrations: Object.freeze(this.entries.map(({ spec }) => spec.id)),
      systems: Object.freeze(this.entries.map(({ spec, done, ticks }) => Object.freeze({ id: spec.id, done, ticks }))),
    });
  }

  /** Ids of the systems whose cursors a snapshot carries: every registered system persists. */
  persistedIds(): ReadonlySet<string> {
    return new Set(this.entries.map(({ spec }) => spec.id));
  }

  /** Restores cursors only after the same systems have been registered in the same runtime. */
  restoreState(state: SchedulerState): void {
    if (!Number.isFinite(state.time) || state.time < 0) {
      throw new Error('Invalid scheduler time');
    }
    const byId = new Map(state.systems.map((cursor) => [cursor.id, cursor]));
    if (
      !memberKeysMatch(
        state.registrations,
        state.systems.map(({ id }) => id),
      ) ||
      byId.size !== this.entries.length ||
      state.registrations.some((id) => !this.entries.some((entry) => entry.spec.id === id))
    ) {
      throw new Error('Scheduler system set does not match snapshot');
    }
    for (const cursor of byId.values()) {
      if (
        !(cursor && Number.isFinite(cursor.done)) ||
        cursor.done < 0 ||
        !Number.isSafeInteger(cursor.ticks) ||
        cursor.ticks < 0
      ) {
        throw new Error(`Invalid scheduler cursor for ${cursor.id}`);
      }
    }
    for (const entry of this.entries) {
      const cursor = byId.get(entry.spec.id)!;
      entry.done = cursor.done;
      entry.ticks = cursor.ticks;
      entry.suspended = entry.spec.enabled?.() === false;
    }
    this.time = state.time;
  }

  /** Debug/test time travel: reset every cursor at the destination without replaying skipped ticks. */
  seek(time: number): void {
    if (!Number.isFinite(time) || time < 0) {
      throw new Error(`Invalid scheduler time ${time}`);
    }
    this.time = time;
    for (const entry of this.entries) {
      entry.done = time;
      entry.ticks = 0;
    }
  }

  register(spec: SystemSpec): void {
    if (this.entries.some((e) => e.spec.id === spec.id)) {
      throw new Error(`System ${spec.id} is already registered`);
    }
    const step = 1 / spec.rate;
    this.entries.push({
      spec,
      step,
      maxStep: Math.max(step, spec.maxStep ?? step),
      done: this.time,
      ticks: 0,
      suspended: spec.enabled?.() === false,
    });
  }

  /** The step a system takes at compression c. */
  stepOf(id: string, c: number): number {
    const entry = this.entries.find((e) => e.spec.id === id);
    if (!entry) {
      throw new Error(`No system ${id}`);
    }
    return this.stepFor(entry, c);
  }

  /** The sim second at which a system's next tick ends at compression c. */
  nextTickEnd(id: string, c: number): number {
    const entry = this.entries.find((e) => e.spec.id === id);
    if (!entry) {
      throw new Error(`No system ${id}`);
    }
    return entry.done + this.stepFor(entry, c);
  }

  /** Ticks each system has run, by id. */
  tickCounts(): Map<string, number> {
    return new Map(this.entries.map((e) => [e.spec.id, e.ticks]));
  }

  /**
   * Advances by `dt` simulation seconds at compression `c`. After every tick,
   * `halt` is asked whether to stop; if it says yes, the rest of `dt` is dropped.
   * Returns the simulation seconds actually advanced.
   */
  advance(dt: number, c = 1, halt?: () => boolean): number {
    const start = this.time;
    const target = this.time + dt;
    for (;;) {
      const entry = this.nextDue(target, c);
      if (!entry) {
        break;
      }
      const step = this.stepFor(entry, c);
      entry.done += step;
      entry.ticks += 1;
      this._totalTicks += 1;
      this.time = Math.max(this.time, entry.done);
      entry.spec.tick(step, entry.done);
      if (halt?.()) {
        for (const system of this.entries) {
          this.syncSuspension(system);
        }
        return this.time - start;
      }
    }
    // A tick may end up to the epsilon past `target`; time must not step back below what ticks observed.
    this.time = Math.max(this.time, target);
    for (const system of this.entries) {
      this.syncSuspension(system);
    }
    return dt;
  }

  private stepFor(entry: Entry, c: number): number {
    const step = Math.min(entry.maxStep, entry.step * Math.max(1, c));
    const event = entry.spec.nextEvent?.();
    if (event === undefined) {
      return step;
    }
    // An event at or behind the cursor would give a step that moves nothing, over and over.
    const left = event - entry.done;
    return left > SCHEDULER_TIME_EPSILON && left < step ? left : step;
  }

  private syncSuspension(entry: Entry): boolean {
    if (entry.spec.enabled?.() === false) {
      entry.done = this.time;
      entry.suspended = true;
      return false;
    }
    if (entry.suspended) {
      entry.done = this.time;
      entry.suspended = false;
    }
    return true;
  }

  /** The system whose next tick ends first, if it ends by `target`; ties go to the first registered. */
  private nextDue(target: number, c: number): Entry | undefined {
    let best: Entry | undefined;
    let bestEnd = target + SCHEDULER_TIME_EPSILON;
    for (const entry of this.entries) {
      if (!this.syncSuspension(entry)) {
        continue;
      }
      const end = entry.done + this.stepFor(entry, c);
      if (end <= bestEnd - (best ? SCHEDULER_TIME_EPSILON : 0)) {
        best = entry;
        bestEnd = end;
      }
    }
    return best;
  }
}
