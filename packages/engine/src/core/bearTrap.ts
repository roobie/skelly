// Bear traps (`packages/deadvox/SLICE-5.md`, "Settled bear-trap rules — issue #107"). A trap is an ordinary item: set, it lies
// in a ground pile with its state on the item, so the pile's save keeps it armed or shut, and recovering it moves
// that same item. It springs by mechanism on whatever stands in its cell; nothing about it is known to actors.

import type { Vec3 } from './coords.ts';
import type { EntityId } from './entities.ts';
import type { Inventory } from './inventory.ts';
import { defOf, type Item } from './items.ts';
import type { ItemDef } from './schema.ts';
import { inPlayerBlock } from './worldRegion.ts';

type TrapDef = NonNullable<ItemDef['trap']>;

export interface LyingTrap {
  readonly item: Item;
  /** The pile's cell, in blocks. */
  readonly pos: Readonly<Vec3>;
  readonly def: TrapDef;
}

export interface TrapContacts {
  /** The player's feet, in blocks: where traps spring at all. */
  player: Readonly<Vec3>;
  /** Whether those feet are on the ground, so a trap can catch them; a seated player's are not. */
  playerOnFoot: boolean;
  /** Actors' feet, in blocks, in the store's order. */
  actors: Iterable<readonly [EntityId, Readonly<Vec3>]>;
  blockSize: number;
  alive: (id: EntityId) => boolean;
  hurtPlayer: (injury: TrapDef['playerInjury']) => void;
  injureActor: (id: EntityId, damage: number) => void;
}

/** A trap that sprung this step: on the player when `actor` is absent. */
export interface Sprung {
  readonly item: Item;
  readonly pos: Readonly<Vec3>;
  readonly actor?: EntityId;
}

/** The cell a body's feet stand in, as the player's drop cell is found. */
const cellOf = (pos: Readonly<Vec3>): Vec3 => [Math.floor(pos[0]), Math.floor(pos[1] + 0.01), Math.floor(pos[2])];

const sameCell = (a: Readonly<Vec3> | undefined, b: Readonly<Vec3>): boolean =>
  a?.every((value, axis) => value === b[axis]) ?? false;

/** The cell the player's feet stand in, or none while they are off the ground. */
const playerFeetCell = ({ player, playerOnFoot }: TrapContacts): Vec3 | undefined =>
  playerOnFoot ? cellOf(player) : undefined;

export class BearTraps {
  private readonly inventory: Pick<Inventory, 'piles' | 'registry'>;

  constructor(inventory: Pick<Inventory, 'piles' | 'registry'>) {
    this.inventory = inventory;
  }

  /** Every trap lying set or shut, in pile order. */
  *lying(): Generator<LyingTrap> {
    for (const pile of this.inventory.piles.values()) {
      for (const { item } of pile.items) {
        if (item.trap) {
          yield { item, pos: pile.pos, def: defOf(this.inventory.registry, item.type).trap! };
        }
      }
    }
  }

  /** Whether a shut trap holds the actor with this id, or the player without one. */
  holds(actor?: EntityId): boolean {
    for (const { item } of this.lying()) {
      if (item.trap?.state === 'holding' && item.trap.actor === actor) {
        return true;
      }
    }
    return false;
  }

  /** Lets go of the player's body, so a trap that caught a dead character does not hold the next one. */
  releasePlayer(): void {
    for (const { item } of this.lying()) {
      if (item.trap?.state === 'holding' && item.trap.actor === undefined) {
        item.trap = undefined;
      }
    }
  }

  /**
   * Lets go of victims whose hold is over, then springs armed traps on whoever stands in their cell. Only traps
   * in the block around the player spring, and nothing here asks whether a column is loaded, so residency never
   * decides firing; beyond the block a trap stays armed, with no coarse encounter in its place.
   */
  step(dt: number, contacts: TrapContacts): Sprung[] {
    const traps = [...this.lying()];
    for (const { item } of traps) {
      const trap = item.trap!;
      if (trap.state !== 'holding') {
        continue;
      }
      trap.remainingSimSeconds -= dt;
      if (trap.remainingSimSeconds <= 0 || (trap.actor !== undefined && !contacts.alive(trap.actor))) {
        item.trap = undefined;
      }
    }
    const player = playerFeetCell(contacts);
    const actors = [...contacts.actors].map(([id, pos]) => [id, cellOf(pos)] as const);
    const sprung: Sprung[] = [];
    for (const { item, pos, def } of traps) {
      if (item.trap?.state !== 'armed' || !inPlayerBlock(pos, contacts.player, contacts.blockSize)) {
        continue;
      }
      if (sameCell(player, pos)) {
        item.trap = { state: 'holding', remainingSimSeconds: def.holdSimSeconds };
        sprung.push({ item, pos });
        contacts.hurtPlayer(def.playerInjury);
        continue;
      }
      const caught = actors.find(([, cell]) => sameCell(cell, pos));
      if (caught) {
        const [actor] = caught;
        item.trap = { state: 'holding', actor, remainingSimSeconds: def.holdSimSeconds };
        sprung.push({ item, pos, actor });
        contacts.injureActor(actor, def.actorLegDamage);
      }
    }
    return sprung;
  }
}
