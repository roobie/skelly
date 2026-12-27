// Ladders (`packages/deadvox/DESIGN.md`, "Ladders and hatches"): furniture only the player climbs, after grabbing it. A body is on a
// ladder while it overlaps one of the ladder's cells, counting a step's height below its feet. Either face serves: the
// hold takes one when it reaches the ladder and keeps it. A climb ends with the feet level with the ladder's top, where
// moving toward the ladder steps off onto what it serves. A piece with a load limit, such as a downspout, tears off under
// a climber heavier than it bears.

import type { BlockEntities, BlockEntity } from './blockEntities.ts';
import { claimed } from './capabilities.ts';
import { dominantSide, offSide } from './character.ts';
import { coreMessage } from './coreText.ts';
import type { HandHold, HandSide, Inventory } from './inventory.ts';
import { defOf, type Item } from './items.ts';
import { type Body, CONTACT_SKIN } from './physics.ts';
import type { Facing } from './templates.ts';

/** The horizontal direction a facing points, as [x, z]; north is -z (coords.ts, `WORLD_NORTH`). */
const OUTWARD: Readonly<Record<Facing, readonly [number, number]>> = { n: [0, -1], e: [1, 0], s: [0, 1], w: [-1, 0] };
export const ladderOutward = (facing: Facing): readonly [number, number] => OUTWARD[facing];

/** Blocks: how close to the top the feet count as there, so float error can't strand a climber just below it. */
const AT_TOP = 1e-6;

/**
 * The ladder pieces the body is on, lowest first: from the lowest one whose cells its box overlaps, counting
 * `reachBelow` blocks under its feet, up through the pieces stacked on it that the box still overlaps. Ladders stack
 * one piece per layer, so the last piece tells whether the body is at the top, and a missing piece ends the run: the
 * pieces above a gap are out of reach from below.
 */
const ladderRun = (entities: BlockEntities, body: Body, reachBelow: number): BlockEntity[] => {
  const [x, y, z] = body.pos;
  const halfX = body.halfWidth;
  const halfZ = body.halfDepth ?? halfX;
  const head = y + body.height;
  const climbable = (entity: BlockEntity | undefined): entity is BlockEntity =>
    entity !== undefined && entities.defOf(entity).climbable !== undefined;
  const lowest = (): BlockEntity | undefined => {
    for (let by = Math.floor(y - reachBelow); by < head; by++) {
      for (let bz = Math.floor(z - halfZ); bz < z + halfZ; bz++) {
        for (let bx = Math.floor(x - halfX); bx < x + halfX; bx++) {
          const entity = entities.at(bx, by, bz);
          if (climbable(entity)) {
            return entity;
          }
        }
      }
    }
    return undefined;
  };
  const run: BlockEntity[] = [];
  for (let piece = lowest(); piece; ) {
    run.push(piece);
    const top = piece.pos[1] + piece.size[1];
    const above = top < head ? entities.at(piece.pos[0], top, piece.pos[2]) : undefined;
    piece = climbable(above) ? above : undefined;
  }
  return run;
};

/**
 * The most a ladder piece bears now, in kilograms: its content's limit at full condition, scaled by its condition
 * (`BlockEntities.conditionOf`) along its content's curve. Undefined for a piece that bears any climber.
 */
export const bearableKg = (entities: BlockEntities, piece: BlockEntity): number | undefined => {
  const load = entities.defOf(piece).climbable?.load;
  return load && load.limitKg * entities.conditionOf(piece) ** load.conditionExponent;
};

/** The face of a ladder a hold takes: the one its piece faces, or the other. */
export type LadderSide = 'front' | 'back';

/** How the climber holds the ladder this step. */
export interface LadderGrip {
  /** The horizontal direction the held face points, as [x, z]. */
  readonly outward: readonly [number, number];
  /**
   * Set at the top of a face whose way over offers nowhere to stand, which would walk a climber into a fall: whether the
   * face the climber came up does.
   */
  readonly deadEnd?: { readonly wayBack: boolean } | undefined;
}

/**
 * Turns the steered velocity into a climb, in blocks per Sim second. Moving toward the held face climbs and moving away
 * climbs down; neither carries the body off the ladder, which holds it on its centre line unless it strafes across to
 * step off sideways. The feet rise no higher than the top piece; there, moving toward the ladder carries the body off
 * onto what it serves, and a braced climber steps up the ledge of a hatch or roof edge on the way. At a dead end the
 * climber stays on the ladder instead, and moving away steps back off where there is somewhere to stand. Returns false
 * where the body walks instead: on the ground, unless it moves toward the ladder.
 */
export const climb = (
  body: Body,
  ladder: BlockEntity,
  { speed, dt, strafing, grip }: { speed: number; dt: number; strafing: boolean; grip: LadderGrip },
): boolean => {
  const [ox, oz] = grip.outward;
  const away = body.vel[0] * ox + body.vel[2] * oz;
  if (body.onGround && away >= 0) {
    return false;
  }
  const top = ladder.pos[1] + ladder.size[1];
  const atTop = body.pos[1] >= top - AT_TOP;
  const { deadEnd } = grip;
  const stepBack = deadEnd?.wayBack === true && away > 0;
  const moving = Math.hypot(body.vel[0], body.vel[2]);
  const rise = moving > 0 && !stepBack ? (-away / moving) * speed : 0;
  body.vel[1] = Math.min(rise, Math.max(-speed, (top - body.pos[1]) / dt));
  const across = body.vel[0] * -oz + body.vel[2] * ox;
  const offsetX = body.pos[0] - (ladder.pos[0] + ladder.size[0] / 2);
  const offsetZ = body.pos[2] - (ladder.pos[2] + ladder.size[2] / 2);
  const pull = (offset: number): number => Math.max(-speed, Math.min(speed, -offset / dt));
  let outward = pull(offsetX * ox + offsetZ * oz);
  if (atTop) {
    outward = stepBack ? away : Math.min(away, 0);
    if (deadEnd) {
      outward = Math.max(outward, 0);
    }
  }
  const sideways = strafing || (atTop && !deadEnd) ? across : pull(offsetX * -oz + offsetZ * ox);
  body.vel[0] = outward * ox + sideways * -oz;
  body.vel[2] = outward * oz + sideways * ox;
  return true;
};

/** A ladder hold as a save keeps it: on one face of a ladder, or grabbed with F and not reached yet. */
export type LadderHoldState =
  | { readonly on: true; readonly side: LadderSide }
  | { readonly on: false; readonly grabbedUid: number };

export interface LadderHoldOptions {
  readonly entities: BlockEntities;
  readonly body: Body;
  readonly inventory: Inventory;
  /** Whether a body where it stands is inside the world, by the geometry its movement meets. */
  readonly collides: (body: Body) => boolean;
  /** Blocks under the feet a ladder still holds the body: a step's height. */
  readonly reachBelow: number;
  /** Blocks from a grabbed ladder's centre the player walks before letting go of it. */
  readonly reach: number;
  /** The climber's own mass; a piece that bears a limited load bears this and the carried weight. */
  readonly bodyMassKg: number;
  readonly restored?: LadderHoldState | null | undefined;
}

/**
 * The player's hold on a ladder: grabbed with F but not reached yet, or climbed with the off hand on it. Every hand
 * use, every move into or out of a hand and every furniture lift is admitted through it, so the hand on the ladder
 * does nothing else. A carried piece fills both hands, so no ladder is held while one is carried.
 */
export class LadderHold implements HandHold {
  private readonly options: LadderHoldOptions;
  private hold:
    | { readonly on: true; readonly side: LadderSide }
    | { readonly on: false; readonly grabbed: BlockEntity }
    | undefined;

  constructor(options: LadderHoldOptions) {
    this.options = options;
    const { restored } = options;
    if (restored && !restored.on) {
      const grabbed = options.entities.byUid(restored.grabbedUid);
      if (!(grabbed && options.entities.defOf(grabbed).climbable)) {
        throw new Error(`Invalid grabbed ladder ${restored.grabbedUid}`);
      }
      this.hold = { on: false, grabbed };
    } else {
      this.hold = restored ? { on: true, side: restored.side } : undefined;
    }
  }

  snapshotState(): LadderHoldState | null {
    if (!this.hold) {
      return null;
    }
    return this.hold.on ? { on: true, side: this.hold.side } : { on: false, grabbedUid: this.hold.grabbed.uid };
  }

  /** Whether the player climbs a ladder, rather than only having grabbed one. */
  get on(): boolean {
    return this.hold?.on === true;
  }

  /** The hand on the ladder while the player climbs: the off hand, which leaves the dominant hand free. */
  hand(): HandSide | undefined {
    return this.on ? offSide(this.options.inventory.character) : undefined;
  }

  /** The hand an action that would use `hand` (or either, when undefined) uses: the free one while one holds a ladder. */
  freeHand<Hand extends HandSide | undefined>(hand: Hand): Hand | HandSide {
    return this.on ? dominantSide(this.options.inventory.character) : hand;
  }

  /** Why `hand` can't act while a hand holds a ladder: it is that hand, or its item needs both hands. */
  refusal(hand: HandSide): string | undefined {
    const item = this.options.inventory.hands[hand];
    return hand === this.hand() || (item && this.bothHands(item)) ? this.holding() : undefined;
  }

  /**
   * Why a move can't take `item` out of hand `from` or into hand `to` while a hand holds a ladder: it needs that
   * hand, or the item needs both hands to hold.
   */
  moveRefusal(item: Item, from: HandSide | undefined, to: HandSide | undefined): string | undefined {
    const holding = this.hand();
    const needed = from === holding || to === holding || (to !== undefined && this.bothHands(item));
    return holding !== undefined && needed ? this.holding() : undefined;
  }

  /** Why both hands can't take up a piece of furniture: one is on the ladder. */
  liftRefusal(): string | undefined {
    return this.on ? this.holding() : undefined;
  }

  private holding(): string {
    const key = this.hand() === 'right' ? 'rightHandOnLadder' : 'leftHandOnLadder';
    return coreMessage(this.options.inventory.registry, key);
  }

  private bothHands(item: Item): boolean {
    return this.on && defOf(this.options.inventory.registry, item.type).twoHanded === true;
  }

  /**
   * F at a ladder grabs it, the climb starting once the body reaches it; returns why not. A climber keeps its face: on
   * the centre line its place no longer says which it took.
   */
  grab(entity: BlockEntity): string | undefined {
    const { inventory } = this.options;
    if (this.options.entities.carrying()) {
      return claimed(inventory.registry.ui, 'interface')!.furnitureMoveMessages.handsFull;
    }
    const reserved = this.options.entities.useRefusal(entity);
    if (reserved) {
      return reserved;
    }
    if (this.on) {
      return undefined;
    }
    const reached = this.reached();
    this.hold = reached ? { on: true, side: this.sideToTake(reached) } : { on: false, grabbed: entity };
    return undefined;
  }

  /** How the climber holds `ladder`, the piece `piece` gave this step. */
  grip(ladder: BlockEntity): LadderGrip {
    const [ox, oz] = ladderOutward(ladder.facing);
    if (!(this.hold?.on && this.hold.side === 'back')) {
      return { outward: [ox, oz] };
    }
    const outward = [-ox, -oz] as const;
    const atTop = this.options.body.pos[1] >= ladder.pos[1] + ladder.size[1] - AT_TOP;
    if (!atTop || this.landing(ladder, [ox, oz])) {
      return { outward };
    }
    return { outward, deadEnd: { wayBack: this.landing(ladder, outward) } };
  }

  /**
   * The face the body takes when the hold reaches `piece`: the one it is on, or, coming from a landing at the ladder's
   * top, the far one, so that moving on into the opening climbs down. A body level with the ladder's middle takes the
   * front.
   */
  private sideToTake(piece: BlockEntity): LadderSide {
    const { pos } = this.options.body;
    const [ox, oz] = ladderOutward(piece.facing);
    const out = (pos[0] - (piece.pos[0] + piece.size[0] / 2)) * ox + (pos[2] - (piece.pos[2] + piece.size[2] / 2)) * oz;
    if (Math.abs(out) <= AT_TOP) {
      return 'front';
    }
    const [side, far] = out > 0 ? (['front', 'back'] as const) : (['back', 'front'] as const);
    const toward = out > 0 ? ([ox, oz] as const) : ([-ox, -oz] as const);
    const fromLanding = pos[1] >= piece.pos[1] + piece.size[1] - AT_TOP && this.landing(piece, toward);
    return fromLanding ? far : side;
  }

  /**
   * Whether the climber can get to and stand just past `ladder` toward `[dx, dz]`, where it is across the rungs: the
   * whole way there from where it is clear at the ladder's top or a step up, with something under it there no further
   * than a step below the top. A way shut anywhere is no landing, which costs only a climb down.
   */
  private landing(ladder: BlockEntity, [dx, dz]: readonly [number, number]): boolean {
    const { body, collides, reachBelow } = this.options;
    const past = (axis: 0 | 2, toward: number, half: number): number =>
      toward === 0
        ? body.pos[axis]
        : ladder.pos[axis] + ladder.size[axis] / 2 + toward * (ladder.size[axis] / 2 + half);
    const x = past(0, dx, body.halfWidth);
    const z = past(2, dz, body.halfDepth ?? body.halfWidth);
    const top = ladder.pos[1] + ladder.size[1];
    const [fromX, , fromZ] = body.pos;
    // The body's own box at steps no longer than its width, which together fill the way. One wide box would fill the
    // same space, but window shapes are kept for every body size they are asked about.
    const steps = Math.max(1, Math.ceil(Math.hypot(x - fromX, z - fromZ) / (2 * body.halfWidth)));
    const shut = (y: number): boolean =>
      Array.from({ length: steps + 1 }, (_, step) => step / steps).some((share) =>
        collides({ ...body, pos: [fromX + (x - fromX) * share, y, fromZ + (z - fromZ) * share] }),
      );
    const supported = collides({ ...body, pos: [x, top - reachBelow - 2 * CONTACT_SKIN, z] });
    return supported && !(shut(top) && shut(top + reachBelow));
  }

  /** Lets go of a ladder that is being removed, so the hold never names a missing piece. */
  releasePiece(entity: BlockEntity): void {
    const held = this.hold?.on ? this.reached() : this.hold?.grabbed;
    if (held?.uid === entity.uid) {
      this.hold = undefined;
    }
  }

  /**
   * The ladder piece the player climbs this step, updating the hold: `letGo` (a jump or a knockout) lets go, as does
   * leaving the ladder once on it, walking away from one grabbed but not reached, or lifting a piece meanwhile.
   */
  piece(letGo: boolean): BlockEntity | undefined {
    if (letGo || this.options.entities.carrying()) {
      this.hold = undefined;
    }
    const piece = this.hold ? this.reached() : undefined;
    if (piece) {
      this.hold = this.hold?.on ? this.hold : { on: true, side: this.sideToTake(piece) };
    } else if (this.hold?.on || (this.hold && this.beyondReach(this.hold.grabbed))) {
      this.hold = undefined;
    }
    return piece;
  }

  /**
   * The lowest piece the climber loads that can't bear the body and everything carried (`bearableKg`); finding one
   * lets go, so the climber falls as from any release. Only a climber off the ground loads the ladder.
   */
  overloaded(): BlockEntity | undefined {
    const { entities, body, inventory, bodyMassKg } = this.options;
    if (!this.on || body.onGround) {
      return undefined;
    }
    const loadKg = bodyMassKg + inventory.carriedWeight() / 1000;
    const torn = this.run().find((piece) => loadKg > (bearableKg(entities, piece) ?? Number.POSITIVE_INFINITY));
    if (torn) {
      this.hold = undefined;
    }
    return torn;
  }

  private run(): BlockEntity[] {
    return ladderRun(this.options.entities, this.options.body, this.options.reachBelow);
  }

  private reached(): BlockEntity | undefined {
    return this.run().at(-1);
  }

  private beyondReach(entity: BlockEntity): boolean {
    const { pos } = this.options.body;
    const centreX = entity.pos[0] + entity.size[0] / 2;
    const centreZ = entity.pos[2] + entity.size[2] / 2;
    return Math.hypot(pos[0] - centreX, pos[2] - centreZ) > this.options.reach;
  }
}
