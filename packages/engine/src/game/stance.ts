import type { PlayerStance } from '../core/playerStance.ts';
import { nextStance, type StanceToggle } from '../core/playerStance.ts';
import type { StanceTransitionState } from '../core/playerState.ts';

/** Reads a per-stance value at the controller's current stance, blended through any switch under way. */
export type StanceReading = (read: (stance: PlayerStance) => number) => number;

interface StanceEnvironment {
  heights: Readonly<Record<PlayerStance, number>>;
  durationSimSeconds: (from: PlayerStance, to: PlayerStance) => number;
  clear: (height: number) => boolean;
  /** Called whenever the stance moves, with the new body height and a reading of everything else the stance places. */
  apply: (height: number, at: StanceReading) => void;
  blocked: (to: PlayerStance) => void;
}

/** Simulation time owns the body and its pose; render time never advances a switch. */
export class StanceController {
  transition: StanceTransitionState | null;
  settled: PlayerStance;
  private readonly environment: StanceEnvironment;

  constructor(settled: PlayerStance, environment: StanceEnvironment, restored: StanceTransitionState | null = null) {
    this.settled = settled;
    this.environment = environment;
    this.transition = restored ? { ...restored } : null;
    environment.apply(this.height, this.reading);
  }

  get height(): number {
    const t = this.transition;
    return t ? this.heightAt(t, t.progress) : this.environment.heights[this.settled];
  }

  value(read: (stance: PlayerStance) => number, t = this.transition): number {
    if (!t) {
      return read(this.settled);
    }
    if (t.progress === 0) {
      return read(t.from);
    }
    if (t.progress === 1) {
      return read(t.to);
    }
    const from = read(t.from);
    return from + (read(t.to) - from) * t.progress;
  }

  private readonly reading: StanceReading = (read) => this.value(read);

  private heightAt(t: StanceTransitionState, progress: number): number {
    return this.value((stance) => this.environment.heights[stance], { ...t, progress });
  }

  collapse(): void {
    this.transition = null;
    this.settled = 'prone';
    this.environment.apply(this.height, this.reading);
  }

  request(press: StanceToggle, refused: boolean): void {
    if (refused) {
      return;
    }
    const t = this.transition;
    if (t) {
      t.pending = press;
      return;
    }
    const to = nextStance(this.settled, press);
    this.transition = {
      from: this.settled,
      to,
      progress: 0,
      durationSimSeconds: this.environment.durationSimSeconds(this.settled, to),
      pending: null,
      phase: 'outbound',
    };
  }

  advance(dt: number, refuseNew: boolean): void {
    let remaining: number | undefined = dt;
    // At most the in-flight switch and its one pending press can complete here.
    for (let count = 0; count < 2 && remaining !== undefined; count += 1) {
      remaining = this.step(remaining, refuseNew);
    }
  }

  private deny(t: StanceTransitionState): void {
    t.pending = null;
    this.environment.blocked(t.to);
    t.phase = 'returning';
  }

  private arrive(t: StanceTransitionState, refuseNew: boolean): void {
    this.settled = t.phase === 'returning' ? t.from : t.to;
    const { pending } = t;
    this.transition = null;
    if (pending && !refuseNew) {
      this.request(pending, false);
    }
  }

  private step(dt: number, refuseNew: boolean): number | undefined {
    const t = this.transition;
    if (!t) {
      return undefined;
    }
    const returning = t.phase === 'returning';
    const endpoint = returning ? 0 : 1;
    const distance = Math.abs(endpoint - t.progress);
    const spent = Math.min(dt, distance * t.durationSimSeconds);
    let progress = endpoint;
    if (spent < distance * t.durationSimSeconds) {
      progress = t.progress + ((returning ? -1 : 1) * spent) / t.durationSimSeconds;
    }
    const height = this.heightAt(t, progress);
    // Lowering only removes volume; testing the old box would prevent escape from an existing overlap.
    if (height > this.height && !this.environment.clear(height)) {
      this.deny(t);
      return dt;
    }
    t.progress = progress;
    this.environment.apply(height, this.reading);
    if (progress !== endpoint) {
      return undefined;
    }
    this.arrive(t, refuseNew);
    return dt - spent;
  }

  snapshot(): StanceTransitionState | null {
    return this.transition ? { ...this.transition } : null;
  }
}
