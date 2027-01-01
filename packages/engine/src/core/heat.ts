import type { BlockEntity } from './blockEntities.ts';
import type { FurnitureDef, ItemDef, Registry } from './content.ts';
import { containerRefusal } from './holders.ts';
import type { Inventory } from './inventory.ts';
import { couldFit, defOf, type Item, ItemFactory } from './items.ts';
import { chargeOf } from './lights.ts';

/**
 * A standing fire on game time (`packages/deadvox/docs/heat.md`, "Standing fires"). Absent from a piece that has no
 * burn left, so the piece with a fire always has something to burn.
 */
export interface FireState {
  lit: boolean;
  /** What is left of the unit that has already left the firebox. */
  remainingGameMilliseconds: number;
  /** When `remainingGameMilliseconds` was true. */
  atGameMilliseconds: number;
}

export const burnGameMilliseconds = (burnGameSeconds: number): number => Math.round(burnGameSeconds * 1000);

type HeatSource = NonNullable<FurnitureDef['heatSource']>;

export const takesAsFuel = (source: HeatSource, def: ItemDef): boolean =>
  def.fuel !== undefined && source.fuels.includes(def.fuel.kind);

/** Whether the piece's empty firebox admits one unit of `def`: a kind it burns, within its container's limits. */
export const fitsFirebox = (registry: Registry, furniture: FurnitureDef, def: ItemDef): boolean => {
  const source = furniture.heatSource;
  const grid = source && furniture.container?.pockets[source.pocket]?.grid;
  if (!(grid && takesAsFuel(source, def))) {
    return false;
  }
  // Content validation asks this of items it may be about to reject, which can't be made or weighed.
  try {
    const unit = new ItemFactory(1).create(registry, def.id);
    const [w, h] = grid;
    const coming = { held: [], count: 1, leaving: [] };
    return couldFit(registry, { w, h }, unit) && !containerRefusal(registry, furniture.container, unit, coming);
  } catch {
    return false;
  }
};

/** The firebox's fuel in the order it burns. A piece being worked on waits. */
const queuedFuel = (inventory: Inventory, entity: BlockEntity): Item[] => {
  const source = inventory.entities.defOf(entity).heatSource!;
  return (entity.pockets?.[source.pocket] ?? [])
    .map(({ item }) => item)
    .filter((item) => !item.work && takesAsFuel(source, defOf(inventory.registry, item.type)));
};

const burnOf = (registry: Registry, item: Item): number =>
  burnGameMilliseconds(defOf(registry, item.type).fuel!.burnTimeGameMinutes);

/** Takes one unit out of the firebox for good; returns how long it burns, or undefined with no fuel left. */
const feed = (inventory: Inventory, entity: BlockEntity): number | undefined => {
  const [next] = queuedFuel(inventory, entity);
  if (!next) {
    return undefined;
  }
  const burn = burnOf(inventory.registry, next);
  return inventory.useUp(next, 1) ? burn : undefined;
};

/**
 * A fire's lit time is the progress of a batch it feeds: what this stretch burned, from `from`, comes off what the
 * batch still needs, and a batch burned through keeps the instant it was (`src/core/processors.ts` finishes it).
 */
const feedProcess = (entity: BlockEntity, from: number, lit: number): void => {
  const { process } = entity;
  if (process?.leftGameMilliseconds === undefined) {
    return;
  }
  const { recipe, inputs, leftGameMilliseconds: left } = process;
  entity.process =
    left <= lit
      ? { recipe, inputs, doneAtGameMilliseconds: from + left }
      : { recipe, inputs, leftGameMilliseconds: left - lit };
};

/** Brings one fire to `at`. A step of any length, or many short ones, ends in the same state. */
export const settleFire = (inventory: Inventory, entity: BlockEntity, at: number): void => {
  const { fire } = entity;
  if (!fire?.lit) {
    return;
  }
  // A debug calendar jump backwards burns nothing.
  const from = fire.atGameMilliseconds;
  let elapsed = Math.max(0, at - from);
  let remaining = fire.remainingGameMilliseconds;
  let burned = 0;
  while (elapsed >= remaining) {
    elapsed -= remaining;
    burned += remaining;
    const next = feed(inventory, entity);
    if (next === undefined) {
      feedProcess(entity, from, burned);
      entity.fire = undefined;
      inventory.version += 1;
      return;
    }
    remaining = next;
  }
  feedProcess(entity, from, burned + elapsed);
  entity.fire = { lit: true, remainingGameMilliseconds: remaining - elapsed, atGameMilliseconds: at };
};

/**
 * Brings every standing and carried fire to the command's game time. Where one has burnt out, power goes first:
 * settling drops that fire, and work it heated must be credited while it is still there to read. Otherwise the
 * network is left where it is.
 */
export const settleFires = (inventory: Inventory): void => {
  const at = inventory.foodClock();
  if (at === undefined || inventory.planning) {
    return;
  }
  const sources = [...inventory.entities.heatSources()];
  if (sources.some((entity) => (burnsOutAt(inventory, entity) ?? Number.POSITIVE_INFINITY) <= at)) {
    inventory.settlePower();
  }
  for (const entity of sources) {
    settleFire(inventory, entity, at);
  }
};

/** When a lit fire goes out if nothing changes, in game milliseconds of the calendar. */
export const burnsOutAt = (inventory: Inventory, entity: BlockEntity): number | undefined => {
  const { fire } = entity;
  return fire?.lit
    ? queuedFuel(inventory, entity).reduce(
        (sum, item) => sum + burnOf(inventory.registry, item) * item.count,
        fire.atGameMilliseconds + fire.remainingGameMilliseconds,
      )
    : undefined;
};

/** The standing heat sources of at least a level that the player can reach, seen together. */
export interface HeatInReach {
  /** When the last of their lit fires goes out; absent with none lit. */
  until?: number;
  /** One that could be lit, to name when none is; a burnt-out fire not yet settled counts. */
  unlit?: BlockEntity;
  /** One too weak for the level, to name when none is hot enough. */
  weak?: BlockEntity;
}

const lowerUid = (found: BlockEntity | undefined, entity: BlockEntity): BlockEntity =>
  found && found.uid < entity.uid ? found : entity;

/** Any one hot enough fire carries the work, so it goes on until the last of them is out. */
export const heatInReach = (inventory: Inventory, level: number): HeatInReach => {
  const found: HeatInReach = {};
  const now = inventory.foodClock() ?? Number.NEGATIVE_INFINITY;
  for (const entity of inventory.entities.heatSources()) {
    if (entity.carried || !inventory.canReachEntity(entity)) {
      continue;
    }
    if (inventory.entities.defOf(entity).heatSource!.level < level) {
      found.weak = lowerUid(found.weak, entity);
      continue;
    }
    const out = burnsOutAt(inventory, entity);
    if (out !== undefined) {
      found.until = Math.max(found.until ?? out, out);
    }
    if (out === undefined || out <= now) {
      found.unlit = lowerUid(found.unlit, entity);
    }
  }
  return found;
};

/** How long what is in a heat source would still burn from `at`, lit or not. */
export const fuelLeftGameMilliseconds = (inventory: Inventory, entity: BlockEntity, at: number): number => {
  const out = burnsOutAt(inventory, entity);
  if (out !== undefined) {
    return Math.max(0, out - at);
  }
  return queuedFuel(inventory, entity).reduce(
    (sum, item) => sum + burnOf(inventory.registry, item) * item.count,
    entity.fire?.remainingGameMilliseconds ?? 0,
  );
};

export type LightRefusal = 'alreadyLit' | 'noFuel';

/** Why a heat source can't be lit as it was last settled. Changes nothing. */
export const lightRefusal = (inventory: Inventory, entity: BlockEntity): LightRefusal | undefined => {
  if (entity.fire?.lit) {
    return 'alreadyLit';
  }
  return entity.fire || queuedFuel(inventory, entity).length > 0 ? undefined : 'noFuel';
};

/** Lights a fire `lightRefusal` admits: what an earlier fire left burns first, else the next unit starts. */
export const lightFire = (inventory: Inventory, entity: BlockEntity): boolean => {
  const at = inventory.foodClock();
  if (at === undefined || lightRefusal(inventory, entity)) {
    return false;
  }
  const remaining = entity.fire?.remainingGameMilliseconds ?? feed(inventory, entity);
  if (remaining === undefined) {
    return false;
  }
  entity.fire = { lit: true, remainingGameMilliseconds: remaining, atGameMilliseconds: at };
  inventory.version += 1;
  return true;
};

/** Stops a settled fire's clock and keeps what is left of the unit that was burning. */
export const putOutFire = (inventory: Inventory, entity: BlockEntity): boolean => {
  if (!entity.fire?.lit) {
    return false;
  }
  entity.fire = { ...entity.fire, lit: false };
  inventory.version += 1;
  return true;
};

export type IgniterRefusal = 'none' | 'spent';

/** The one rule for lighting anything with an igniter: it needs one ignition's worth of charge. */
export const igniterRefusal = (registry: Registry, item: Item | undefined): IgniterRefusal | undefined => {
  const spec = item && defOf(registry, item.type).igniter;
  if (!spec) {
    return 'none';
  }
  return (chargeOf(registry, item!) ?? 0) < spec.perIgnition ? 'spent' : undefined;
};

export const spendIgnition = (registry: Registry, item: Item): void => {
  item.charges = (chargeOf(registry, item) ?? 0) - defOf(registry, item.type).igniter!.perIgnition;
};
