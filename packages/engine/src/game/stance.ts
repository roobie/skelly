import type { PlayerStance } from '../core/playerStance.ts';
import { nextStance, type StanceToggle } from '../core/playerStance.ts';
import type { StanceTransitionState } from '../core/playerState.ts';

interface StanceEnvironment {
  heights: Readonly<Record<PlayerStance, number>>;
  durationSimSeconds: (from: PlayerStance, to: PlayerStance) => number;
  clear: (height: number) => boolean;
  apply: (height: number) => void;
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
    environment.apply(this.height);
  }

  get height(): number {
    const t = this.transition;
    return t ? this.heightAt(t, t.progress) : this.environment.heights[this.settled];
  }

  private heightAt(t: StanceTransitionState, progress: number): number {
    const { heights } = this.environment;
    if (progress === 0) {
      return heights[t.from];
    }
    if (progress === 1) {
      return heights[t.to];
    }
    return heights[t.from] + (heights[t.to] - heights[t.from]) * progress;
  }

  request(press: StanceToggle, refused: boolean): void {
    if (refused) {
      return;
    }
    const t = this.transition;
    if (t) {
      if (t.phase === 'stuck') {
        // Only a fresh press retries a blocked return; no hidden request fires every frame.
        t.phase = 'returning';
      } else if (t.phase === 'outbound') {
        t.pending = press;
      }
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
    if (t.phase === 'returning') {
      t.phase = 'stuck';
    } else {
      this.environment.blocked(t.to);
      t.phase = 'returning';
    }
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
    if (!t || t.phase === 'stuck') {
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
    this.environment.apply(height);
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
