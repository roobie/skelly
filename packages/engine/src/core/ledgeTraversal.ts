// A committed climb: the real body swept along the route the query admitted. Nothing of it is saved.

import type { Vec3 } from './coords.ts';
import type { LedgeRoute } from './ledge.ts';
import { type Body, type Surroundings, sweptClear } from './physics.ts';
import type { LedgeDef } from './schema/ledge.ts';

interface Segment {
  readonly from: Vec3;
  readonly to: Vec3;
  readonly seconds: number;
}

/**
 * Brace, travel to the edge, travel past it and settle. A climb down crosses the edge before it lowers, and settles
 * where it has arrived. The brace lasts at least as long as a change of stance it waits for.
 */
const segmentsOf = (route: LedgeRoute, seconds: number, stanceSeconds: number, tuning: LedgeDef): Segment[] => {
  const { brace, rise, cross, settle } = tuning.time.shares;
  const { start, lift, over, landing, down } = route;
  const move = (from: Vec3, to: Vec3, share: number): Segment => ({ from, to, seconds: share * seconds });
  return [
    { from: start, to: start, seconds: Math.max(brace * seconds, stanceSeconds) },
    ...(down
      ? [move(start, lift, 0), move(lift, over, cross), move(over, landing, rise), move(landing, landing, settle)]
      : [move(start, lift, rise), move(lift, over, cross), move(over, landing, settle)]),
  ];
};

export class LedgeTraversal {
  readonly route: LedgeRoute;
  private readonly segments: readonly Segment[];
  private index = 0;
  private elapsed = 0;

  constructor(route: LedgeRoute, seconds: number, stanceSeconds: number, tuning: LedgeDef) {
    this.route = route;
    this.segments = segmentsOf(route, seconds, stanceSeconds, tuning);
  }

  /** Whether the feet have left where they stood. */
  get underWay(): boolean {
    return this.index > 0;
  }

  get done(): boolean {
    return this.index >= this.segments.length;
  }

  /** The share of the whole movement gone, for the first-person pose. */
  get progress(): number {
    const total = this.segments.reduce((sum, segment) => sum + segment.seconds, 0);
    const gone = this.segments.slice(0, this.index).reduce((sum, segment) => sum + segment.seconds, this.elapsed);
    return total > 0 ? Math.min(1, gone / total) : 1;
  }

  /**
   * Moves the body on by `dt`, splitting it at segment ends so a long step never cuts a corner. False, with the body
   * left where it last was clear, when something is in the way.
   */
  advance(body: Body, dt: number, around: Surroundings): boolean {
    let rest = dt;
    while (!this.done && rest > 0) {
      const { from, to, seconds } = this.segments[this.index]!;
      const spent = Math.min(rest, seconds - this.elapsed);
      const share = seconds > 0 ? (this.elapsed + spent) / seconds : 1;
      const next = from.map((value, axis) => value + (to[axis]! - value) * share) as Vec3;
      if (from !== to && !sweptClear(body, next, around)) {
        return false;
      }
      body.pos = next;
      this.elapsed += spent;
      rest -= spent;
      if (this.elapsed >= seconds) {
        this.index += 1;
        this.elapsed = 0;
      }
    }
    return true;
  }
}
