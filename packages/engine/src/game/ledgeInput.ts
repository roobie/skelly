// What one press of jump means on foot, at the player's own tick: a jump, a climb, letting go or pushing off
// (`packages/deadvox/DESIGN.md`, "Climbing"). Nothing here is saved, so a load part way up is an ordinary fall.

import type { Vec3 } from '../core/coords.ts';
import {
  findLedge,
  gripHolds,
  type LedgeFound,
  type LedgeQuery,
  type LedgeRoute,
  type LedgeStance,
  routeHolds,
  sameGrip,
} from '../core/ledge.ts';
import { type LedgeEffortActor, type LedgeQuote, ledgeQuote } from '../core/ledgeEffort.ts';
import { LedgeTraversal } from '../core/ledgeTraversal.ts';
import type { Body, Surroundings } from '../core/physics.ts';
import type { PlayerStance } from '../core/playerStance.ts';
import type { LedgeDef } from '../core/schema/ledge.ts';
import { PHYSICS_RATE } from '../core/time.ts';

/** The jump action as one tick sees it; an edge that came and went between two ticks still counts. */
export interface JumpGesture {
  readonly held: boolean;
  readonly pressed: boolean;
  readonly released: boolean;
  /** The press ended because its owner changed, not because the player let go. */
  readonly cancelled: boolean;
}

export type LedgeRefusal = 'tooLaden' | 'tooTired' | 'noHand' | 'tooHigh' | 'noRoom' | 'noLanding';

export type LedgeHint =
  | { readonly kind: 'up' | 'upCrouched' | 'down' }
  | { readonly kind: 'refused'; readonly reason: LedgeRefusal };

export interface LedgeStanding {
  readonly yaw: number;
  readonly pitch: number;
  readonly stance: PlayerStance;
  /** Whether a press may look for a ledge; an ordinary jump stays where it may not. */
  readonly mayClimb: boolean;
}

export interface LedgePorts {
  readonly tuning: () => LedgeDef;
  readonly blockSize: number;
  readonly stepHeight: number;
  readonly heights: Readonly<Record<LedgeStance, number>>;
  readonly jumpSpeedMetres: () => number;
  readonly body: () => Body;
  readonly around: () => Surroundings;
  readonly others: () => readonly Body[];
  readonly actor: () => LedgeEffortActor;
  /** Whether the hand that does not hold the dominant item is free to take a grip. */
  readonly handFree: () => boolean;
  readonly stamina: () => { readonly amount: number; readonly maximum: number; readonly mayStart: boolean };
  /** Spends all of `amount` or nothing, and returns what was spent. */
  readonly spend: (amount: number) => number;
  /** Starts the change to crouching and returns how long it takes, in sim seconds. */
  readonly crouch: () => number;
  readonly grip: () => void;
  /** A climb arrived, at the end of `route`, for which `paid` stamina was spent. */
  readonly settle: (route: LedgeRoute, paid: number) => void;
  readonly refused: (reason: LedgeRefusal) => void;
}

type State =
  | { readonly kind: 'ready' }
  | { readonly kind: 'consumed' }
  | { readonly kind: 'deciding'; readonly found: LedgeFound; readonly toward: readonly [number, number]; ticks: number }
  | { readonly kind: 'traversing'; readonly traversal: LedgeTraversal; readonly paid: number }
  | { readonly kind: 'released'; readonly route: LedgeRoute; readonly from: Vec3; ticks: number };

export interface LedgeTick {
  /** An ordinary jump starts this tick. */
  readonly jump: boolean;
  /** The climb moved the body this tick, so walking and falling leave it. */
  readonly moved: boolean;
  /** A pending climb down: walking must not carry the body on over that edge. */
  readonly halt?: readonly [number, number] | undefined;
}

const ticksFor = (seconds: number): number => Math.ceil(seconds * PHYSICS_RATE - 1e-9);
/** How far the edge found again may lie from the one pressed on, in metres. */
const SAME_EDGE_METRES = 0.3;
/** How far a falling body may drift from where it let go and still reach the face to push off it, in metres. */
const GRIP_REACH_METRES = 0.5;
/** A pending press keeps its edge while the body faces within this cosine of the direction pressed. */
const FACING_COSINE = Math.cos(Math.PI / 4);

export const facing = (yaw: number): readonly [number, number] => [-Math.sin(yaw), -Math.cos(yaw)];

const STILL: LedgeTick = { jump: false, moved: false };

const gripOf = (found: LedgeFound) => found.route ?? found.grip;

export class LedgeInput {
  private state: State = { kind: 'ready' };
  private readonly ports: LedgePorts;

  constructor(ports: LedgePorts) {
    this.ports = ports;
  }

  /** Whether a committed climb owns the body and the supporting hand. */
  get climbing(): boolean {
    return this.state.kind === 'traversing';
  }

  /** Whether a press is still being decided or acted on, which a recording's starting state cannot hold. */
  get pending(): boolean {
    return this.state.kind === 'deciding' || this.state.kind === 'traversing' || this.state.kind === 'released';
  }

  /** The committed climb's share gone, for the first-person pose. */
  get progress(): number | undefined {
    return this.state.kind === 'traversing' ? this.state.traversal.progress : undefined;
  }

  /** Lets go of everything, leaving the body where it is to stand or fall by ordinary movement. */
  drop(): void {
    if (this.state.kind === 'traversing') {
      this.letGo(this.state.traversal);
    }
    this.state = { kind: 'ready' };
  }

  private query(standing: LedgeStanding, toward = facing(standing.yaw)): LedgeQuery {
    const { ports } = this;
    const tuning = ports.tuning();
    return {
      body: ports.body(),
      toward,
      lookingDown: standing.pitch <= (-tuning.lookDownDegrees * Math.PI) / 180,
      stance: standing.stance === 'standing' ? 'standing' : 'crouching',
      heights: ports.heights,
      tuning,
      blockSize: ports.blockSize,
      stepHeight: ports.stepHeight,
      around: ports.around(),
      others: ports.others(),
    };
  }

  private find(standing: LedgeStanding, toward?: readonly [number, number]): LedgeFound | undefined {
    return standing.mayClimb && standing.stance !== 'prone' ? findLedge(this.query(standing, toward)) : undefined;
  }

  quote(route: LedgeRoute): LedgeQuote {
    return ledgeQuote(route, this.ports.actor(), this.ports.tuning());
  }

  /** Why the survivor cannot take a route the world allows, if they cannot. */
  private refusalOf(route: LedgeRoute): LedgeRefusal | undefined {
    if (!this.ports.handFree()) {
      return 'noHand';
    }
    const { stamina: cost } = this.quote(route);
    if (cost <= 0) {
      return undefined;
    }
    const { amount, maximum, mayStart } = this.ports.stamina();
    if (cost > maximum) {
      const unladen = ledgeQuote(route, { ...this.ports.actor(), carriedKg: 0 }, this.ports.tuning()).stamina;
      return unladen <= maximum ? 'tooLaden' : 'tooHigh';
    }
    return mayStart && amount >= cost ? undefined : 'tooTired';
  }

  /** What a hold would do from here, or why it would not; undefined where jump only jumps. */
  hint(standing: LedgeStanding, found = this.find(standing)): LedgeHint | undefined {
    if (!found) {
      return undefined;
    }
    if (!found.route) {
      // Looking down past a hole nobody could climb into, an open hatch above all, is no question of climbing.
      return found.down ? undefined : { kind: 'refused', reason: this.ports.handFree() ? found.refusal : 'noHand' };
    }
    const reason = this.refusalOf(found.route);
    if (reason) {
      return { kind: 'refused', reason };
    }
    if (found.route.down) {
      return { kind: 'down' };
    }
    return { kind: found.route.stance === 'crouching' && standing.stance === 'standing' ? 'upCrouched' : 'up' };
  }

  /** The geometry query alone, for a hint that reuses it. */
  look(standing: LedgeStanding): LedgeFound | undefined {
    return this.find(standing);
  }

  private commit(standing: LedgeStanding, { found, toward }: Extract<State, { kind: 'deciding' }>): State {
    const now = this.find(standing, toward);
    // The grip pressed on, still held, offered again as it was and the same way, up or down.
    const same =
      now &&
      sameGrip(gripOf(found), gripOf(now), SAME_EDGE_METRES / this.ports.blockSize) &&
      (!found.route || gripHolds(this.query(standing, toward), found.route)) &&
      (found.route?.down ?? found.down) === (now.route?.down ?? now.down);
    if (!same) {
      return { kind: 'consumed' };
    }
    const reason = now.route ? this.refusalOf(now.route) : now.refusal;
    if (reason || !now.route) {
      this.ports.refused(reason ?? 'noRoom');
      return { kind: 'consumed' };
    }
    const { route } = now;
    const quote = this.quote(route);
    const paid = quote.stamina > 0 ? this.ports.spend(quote.stamina) : 0;
    if (paid < quote.stamina) {
      this.ports.refused('tooTired');
      return { kind: 'consumed' };
    }
    const stanceSeconds = route.stance === 'crouching' && standing.stance === 'standing' ? this.ports.crouch() : 0;
    const body = this.ports.body();
    body.vel = [0, 0, 0];
    this.ports.grip();
    return {
      kind: 'traversing',
      traversal: new LedgeTraversal(route, quote.simSeconds, stanceSeconds, this.ports.tuning()),
      paid,
    };
  }

  private letGo(traversal: LedgeTraversal): void {
    const body = this.ports.body();
    body.vel = [0, 0, 0];
    body.onGround = !traversal.underWay;
  }

  private supported(standing: LedgeStanding, route: LedgeRoute): boolean {
    return routeHolds(this.query(standing, route.toward), route);
  }

  private pushOff(standing: LedgeStanding, { route, from }: Extract<State, { kind: 'released' }>): void {
    const { ports } = this;
    const { pushOff } = ports.tuning();
    const body = ports.body();
    const { amount, mayStart } = ports.stamina();
    const drift = Math.hypot(body.pos[0] - from[0], body.pos[1] - from[1], body.pos[2] - from[2]) * ports.blockSize;
    if (!mayStart || amount < pushOff.stamina || drift > GRIP_REACH_METRES || !this.supported(standing, route)) {
      return;
    }
    ports.spend(pushOff.stamina);
    const speed = pushOff.outwardMetresPerSimSecond / ports.blockSize;
    body.vel = [
      route.outward[0] * speed,
      (ports.jumpSpeedMetres() * pushOff.jumpSpeedShare) / ports.blockSize,
      route.outward[1] * speed,
    ];
    body.onGround = false;
  }

  private traverse(
    dt: number,
    gesture: JumpGesture,
    standing: LedgeStanding,
    { traversal, paid }: Extract<State, { kind: 'traversing' }>,
  ): LedgeTick {
    const body = this.ports.body();
    if (gesture.cancelled) {
      this.drop();
      return { jump: false, moved: false };
    }
    if (gesture.released) {
      this.letGo(traversal);
      this.state = traversal.underWay
        ? { kind: 'released', route: traversal.route, from: [...body.pos], ticks: 0 }
        : { kind: 'ready' };
      // A press that came back in the same tick is a new press, never the old one still held.
      return gesture.pressed ? this.tick(dt, { ...gesture, released: false }, standing) : STILL;
    }
    const around = { ...this.ports.around(), bodies: this.ports.others() };
    const held = this.ports.handFree() && this.supported(standing, traversal.route);
    if (!(held && traversal.advance(body, dt, around))) {
      this.drop();
      this.state = { kind: 'consumed' };
      return { jump: false, moved: false };
    }
    body.vel = [0, 0, 0];
    body.onGround = traversal.done || !traversal.underWay;
    if (traversal.done) {
      this.ports.settle(traversal.route, paid);
      this.state = { kind: gesture.held ? 'consumed' : 'ready' };
    }
    return { jump: false, moved: true };
  }

  private decide(
    gesture: JumpGesture,
    standing: LedgeStanding,
    state: Extract<State, { kind: 'deciding' }>,
  ): LedgeTick {
    const [x, z] = facing(standing.yaw);
    if (gesture.cancelled || !this.ports.body().onGround || x * state.toward[0] + z * state.toward[1] < FACING_COSINE) {
      this.state = { kind: gesture.held ? 'consumed' : 'ready' };
      return { jump: false, moved: false };
    }
    // Before anything is paid: letting go on the tick the climb would start is still a tap.
    if (gesture.released) {
      this.state = { kind: 'ready' };
      return { jump: true, moved: false };
    }
    state.ticks += 1;
    if (state.ticks >= ticksFor(this.ports.tuning().holdSimSeconds)) {
      this.state = this.commit(standing, state);
      return { jump: false, moved: this.state.kind === 'traversing' };
    }
    return {
      jump: false,
      moved: false,
      halt: (state.found.route?.down ?? state.found.down) ? state.toward : undefined,
    };
  }

  /** Let go and in the air: a fresh press inside the window pushes off. */
  private afterRelease(
    dt: number,
    gesture: JumpGesture,
    standing: LedgeStanding,
    state: Extract<State, { kind: 'released' }>,
  ): LedgeTick {
    state.ticks += 1;
    const open = state.ticks <= ticksFor(this.ports.tuning().pushOff.windowSimSeconds);
    if (gesture.cancelled || !open || this.ports.body().onGround) {
      this.state = { kind: 'ready' };
      return gesture.cancelled ? STILL : this.tick(dt, gesture, standing);
    }
    if (gesture.pressed) {
      this.pushOff(standing, state);
      this.state = { kind: 'consumed' };
    }
    return STILL;
  }

  /** A press already acted on does nothing more until the binding has come up. */
  private afterConsumed(dt: number, gesture: JumpGesture, standing: LedgeStanding): LedgeTick {
    if (!(gesture.released || gesture.cancelled) && gesture.held) {
      return STILL;
    }
    this.state = { kind: 'ready' };
    // The release was the consumed press's own, not a tap of the new one.
    return gesture.pressed ? this.tick(dt, { ...gesture, released: false }, standing) : STILL;
  }

  private fresh(gesture: JumpGesture, standing: LedgeStanding): LedgeTick {
    if (!gesture.pressed || gesture.cancelled) {
      return STILL;
    }
    this.state = { kind: 'consumed' };
    if (!this.ports.body().onGround) {
      return STILL;
    }
    const found = this.find(standing);
    // Nothing to wait for, or a tap is already over, whether or not the binding went down again since.
    if (!(found && gesture.held) || gesture.released) {
      if (!gesture.held) {
        this.state = { kind: 'ready' };
      }
      return { jump: true, moved: false };
    }
    const toward = facing(standing.yaw);
    this.state = { kind: 'deciding', found, toward, ticks: 0 };
    return { ...STILL, halt: (found.route?.down ?? found.down) ? toward : undefined };
  }

  tick(dt: number, gesture: JumpGesture, standing: LedgeStanding): LedgeTick {
    const { state } = this;
    if (state.kind === 'traversing') {
      return this.traverse(dt, gesture, standing, state);
    }
    if (state.kind === 'deciding') {
      return this.decide(gesture, standing, state);
    }
    if (state.kind === 'released') {
      return this.afterRelease(dt, gesture, standing, state);
    }
    return state.kind === 'consumed' ? this.afterConsumed(dt, gesture, standing) : this.fresh(gesture, standing);
  }
}
