import type { BlockEntity, EntitySpec } from './blockEntities.ts';
import { CHUNK, toChunk, type Vec3 } from './coords.ts';
import { furnitureSurfacePosition } from './furnitureSurface.ts';
import type { FurnishOutcome, Inventory } from './inventory.ts';
import type { Item } from './items.ts';
import { lootPointStream, type Rolled, rollLootParts } from './loot.ts';
import { type ColumnSource, columnArea, type FurnitureSpawn, type Rect } from './site.ts';

export type Column = readonly [number, number];
/** A ground pile's stock: the fixed items it must hold lead `loot`, then what its table rolled. */
export interface GroundSupply {
  /** The loot point's id, which names the pile across the roll and the report. */
  id: string;
  pos: Vec3;
  loot: Rolled[];
  fixedCount: number;
}
export interface Supply {
  column: Column;
  furniture: FurnitureSpawn[];
  ground: GroundSupply[];
}
/**
 * What a supply furnishes for: a `live` one belongs to a running game, whose power owner starts the jobs the stock was
 * authored with; an `inventory` one only fills an inventory, as a stock report does, and starts nothing.
 */
export type SupplyKind = 'live' | 'inventory';
/** What the power owner does with the state a furnished piece was authored holding. */
export interface FoundState {
  /** Starts the job a furnished charger was authored with. */
  job: (entity: BlockEntity) => void;
  /** Learns, before its piece is furnished, the share of its capacity a battery starts holding. */
  stored: (spec: EntitySpec, share: number) => void;
}
export interface SupplyOwner {
  inventory: Inventory;
  consumed: Set<string>;
  seed: number;
  blockSize: number;
  kind: SupplyKind;
  /** Bound by the game's power owner, which is created after its supply. */
  found?: FoundState;
}
const keyOf = ([cx, cz]: Column) => `${cx},${cz}`;
export const ordered = (columns: Iterable<Column>): Column[] =>
  [...columns].sort(([ax, az], [bx, bz]) => ax - bx || az - bz);

/** A pile takes every item it is handed or throws, so a ground item that fits nowhere is an error, not a drop. */
export const furnishPile = (inventory: Inventory, { pos, loot }: GroundSupply, outcomes: FurnishOutcome[] = []) => {
  for (const [index, rolled] of loot.entries()) {
    const placed = inventory.add(inventory.createRolled(rolled), { kind: 'pile', pos });
    outcomes.push({ store: 'ground', index, placed });
    if (!placed) {
      throw new Error(`ground item "${rolled.type}" does not fit in its pile`);
    }
  }
};

/** Told how each piece and pile met its items, also when furnishing it threw, so a failed column still shows how far it got. */
export interface FurnishObserver {
  piece: (spawn: FurnitureSpawn, outcomes: readonly FurnishOutcome[], entity: BlockEntity | undefined) => void;
  pile: (pile: GroundSupply, outcomes: readonly FurnishOutcome[]) => void;
}

const furnish = (inventory: Inventory, supply: Supply, observer?: FurnishObserver): (BlockEntity | undefined)[] => {
  const pieces = supply.furniture.map((spawn) => {
    const outcomes: FurnishOutcome[] = [];
    let entity: BlockEntity | undefined;
    try {
      entity = inventory.furnishSpawn(spawn, outcomes);
      return entity;
    } finally {
      observer?.piece(spawn, outcomes, entity);
    }
  });
  for (const pile of supply.ground) {
    const outcomes: FurnishOutcome[] = [];
    try {
      furnishPile(inventory, pile, outcomes);
    } finally {
      observer?.pile(pile, outcomes);
    }
  }
  return pieces;
};

/** What the game furnishes a column with: its furniture and ground piles, their loot rolled from each point's stream. */
export const authoredSupply = (owner: SupplyOwner, source: ColumnSource, column: Column): Supply => {
  const [cx, cz] = column;
  return {
    column,
    furniture: structuredClone(source.furnitureIn(cx, cz)),
    ground: source
      .lootPointsIn(cx, cz)
      .filter((point) => point.channel === 'ground')
      .map((point) => {
        const { fixed, rolled } = rollLootParts(
          owner.inventory.registry,
          point,
          lootPointStream(owner.seed, point),
          owner.blockSize,
        );
        return { id: point.id, pos: [...point.destination], loot: [...fixed, ...rolled], fixedCount: fixed.length };
      }),
  };
};

const asksForJob = ({ loot }: FurnitureSpawn): boolean => loot.some(({ charging }) => charging);

const holdsFoundState = (spawn: FurnitureSpawn): boolean => asksForJob(spawn) || spawn.stored !== undefined;

/**
 * A live supply that holds found state needs its owner before it changes anything: a column furnished without one
 * would stand with a cell sitting idle in its cradle, or a battery empty, and could not be furnished again.
 */
const assertFoundOwned = ({ kind, found }: SupplyOwner, supplies: readonly Supply[]): void => {
  if (kind === 'live' && !found && supplies.some(({ furniture }) => furniture.some(holdsFoundState))) {
    throw new Error('Found charger or battery state has no owner bound to apply it');
  }
};

/**
 * Furnishes the live inventory, with the power owner told what its batteries start holding before they stand, then
 * letting it start the jobs its chargers were authored with.
 */
const furnishLive = (owner: SupplyOwner, supply: Supply): void => {
  if (owner.kind === 'live') {
    for (const { spec, stored } of supply.furniture) {
      if (stored !== undefined) {
        owner.found!.stored(spec, stored);
      }
    }
  }
  const pieces = furnish(owner.inventory, supply);
  if (owner.kind !== 'live') {
    return;
  }
  for (const [index, entity] of pieces.entries()) {
    if (entity && asksForJob(supply.furniture[index]!)) {
      owner.found!.job(entity);
    }
  }
};

/** Every block where furnishing a supply can meet an existing owner: its pieces' origins and its piles. */
const touchedBlocks = ({ furniture, ground }: Supply): Vec3[] => [
  ...furniture.flatMap(({ spec }) => [spec.pos, furnitureSurfacePosition(spec)]),
  ...ground.map(({ pos }) => pos),
];

/** The columns an area lies in plus every source whose authored destinations intersect it. */
const supplyColumns = (source: ColumnSource, area: Rect): Column[] => {
  const columns: Column[] = [...source.supplySourcesIn(area)];
  for (let cx = Math.floor(area.x0 / CHUNK); cx < Math.ceil(area.x1 / CHUNK); cx++) {
    for (let cz = Math.floor(area.z0 / CHUNK); cz < Math.ceil(area.z1 / CHUNK); cz++) {
      columns.push([cx, cz]);
    }
  }
  return columns;
};

const ownerState = (inventory: Inventory): string =>
  JSON.stringify([
    inventory.snapshotState(),
    inventory.vehicles.snapshotState(),
    inventory.version,
    inventory.entities.version,
    inventory.entities.standing,
    inventory.vehicles.revision,
    inventory.foodClock(),
  ]);

/** Arrival and event planning share the same complete furnishing program. */
export const createColumnSupply = (stock: Omit<SupplyOwner, 'found'>) => {
  const owner: SupplyOwner = { ...stock };
  const { consumed, inventory } = owner;
  // Arrival is never undone, so a block once furnished stays furnished.
  const furnished = new Set<string>();
  const nothingLeftFor = (source: ColumnSource, area: Rect): boolean =>
    supplyColumns(source, area).every((supply) => consumed.has(keyOf(supply)));
  return {
    /** Gives a live supply the owner that applies the state its stock was authored with. */
    bindFound(found: FoundState): void {
      owner.found = found;
    },
    /** Whether every column that supplies anything to the block's vertical line has been furnished. */
    furnishedAt(x: number, z: number, source: ColumnSource): boolean {
      const column: Column = [Math.floor(x), Math.floor(z)];
      const key = keyOf(column);
      if (furnished.has(key)) {
        return true;
      }
      const [x0, z0] = column;
      const complete = nothingLeftFor(source, { x0, z0, x1: x0 + 1, z1: z0 + 1 });
      if (complete) {
        furnished.add(key);
      }
      return complete;
    },
    project: (source: ColumnSource) => new SupplyProjection(owner, source),
    /** Whether a projection reading this column would have nothing to furnish. */
    takenIn: (cx: number, cz: number, source: ColumnSource): boolean => nothingLeftFor(source, columnArea(cx, cz)),
    /** Whether the column a piece's origin belongs to has been furnished, so the piece exists unless something removed it. */
    arrived: (origin: Readonly<Vec3>): boolean => consumed.has(keyOf([toChunk(origin[0]), toChunk(origin[2])])),
    /**
     * Validates on the owners this column's supply can meet, then publishes, so a supply that throws publishes
     * nothing and the cost follows the column, not the world. An observer sees the validating pass, so a column that
     * does not publish still reports how far its furnishing got.
     */
    arrive(cx: number, cz: number, source: ColumnSource, observer?: FurnishObserver): void {
      const column: Column = [cx, cz];
      if (consumed.has(keyOf(column))) {
        return;
      }
      const supply = authoredSupply(owner, source, column);
      if (supply.furniture.length === 0 && supply.ground.every(({ loot }) => loot.length === 0)) {
        for (const pile of supply.ground) {
          observer?.pile(pile, []);
        }
        consumed.add(keyOf(column));
        return;
      }
      // Stock can join a pile already here, so the validating and the live pass must see one food rate.
      inventory.settleStanding();
      furnish(inventory.projectAt(touchedBlocks(supply)), supply, observer);
      assertFoundOwned(owner, [supply]);
      furnishLive(owner, supply);
      consumed.add(keyOf(column));
    },
  };
};

/** A closure revision invalidates all prior plans; stable handles survive its canonical rebuild. */
class SupplyProjection {
  private readonly baseline: string;
  private readonly consumedBaseline: string;
  private columns = new Map<string, Column>();
  private supplies: Supply[] = [];
  private handles = new Map<string, number | undefined>();
  private itemHandles = new Map<string, number>();
  private view: Inventory;
  private published = false;
  private generation = 0;
  private readonly owner: SupplyOwner;
  private readonly source: ColumnSource;

  constructor(owner: SupplyOwner, source: ColumnSource) {
    this.owner = owner;
    this.source = source;
    this.view = owner.inventory.project();
    this.baseline = ownerState(owner.inventory);
    this.consumedBaseline = JSON.stringify([...owner.consumed].sort());
  }

  get revision(): number {
    return this.generation;
  }

  get inventory(): Inventory {
    return this.view;
  }

  /** Stable source/spawn occurrence, not a discovery-order or live allocation identity. */
  handle(cx: number, cz: number, occurrence: number): string {
    return JSON.stringify([cx, cz, occurrence]);
  }

  entity(handle: string, inventory = this.view): BlockEntity | undefined {
    const uid = this.handles.get(handle);
    return uid === undefined ? undefined : inventory.entities.byUid(uid);
  }

  itemHandle(cx: number, cz: number, occurrence: number): string {
    return JSON.stringify([cx, cz, 'item', occurrence]);
  }

  item(handle: string, inventory = this.view): Item | undefined {
    const uid = this.itemHandles.get(handle);
    return uid === undefined ? undefined : inventory.itemByUid(uid);
  }

  include(cx: number, cz: number): boolean {
    return this.includeColumns([[cx, cz]]);
  }

  readColumn(cx: number, cz: number): boolean {
    return this.read(columnArea(cx, cz));
  }

  /** Admit terrain read columns plus every source whose authored destinations intersect the query. */
  read(area: Rect): boolean {
    return this.includeColumns(supplyColumns(this.source, area));
  }

  private assertCurrent(): void {
    if (
      this.published ||
      ownerState(this.owner.inventory) !== this.baseline ||
      JSON.stringify([...this.owner.consumed].sort()) !== this.consumedBaseline
    ) {
      throw new Error('Stale supply projection');
    }
  }

  private includeColumns(additions: readonly Column[]): boolean {
    this.assertCurrent();
    const columns = new Map(this.columns);
    for (const column of additions) {
      const key = keyOf(column);
      if (!(this.owner.consumed.has(key) || columns.has(key))) {
        columns.set(key, column);
      }
    }
    if (columns.size === this.columns.size) {
      return false;
    }
    // Rebuild rather than letting discovery order choose collisions, UIDs or reservations.
    const view = this.owner.inventory.project();
    const handles = new Map<string, number | undefined>();
    const itemHandles = new Map<string, number>();
    const supplies = ordered(columns.values()).map((column): Supply => {
      const [cx, cz] = column;
      const supply = authoredSupply(this.owner, this.source, column);
      const firstItem = view.factory.next;
      for (const [i, entity] of furnish(view, supply).entries()) {
        handles.set(this.handle(cx, cz, i), entity?.uid);
      }
      for (let uid = firstItem; uid < view.factory.next; uid++) {
        itemHandles.set(this.itemHandle(cx, cz, uid - firstItem), uid);
      }
      return supply;
    });
    this.columns = columns;
    this.view = view;
    this.handles = handles;
    this.itemHandles = itemHandles;
    this.supplies = supplies;
    this.generation += 1;
    return true;
  }

  /**
   * Only an admitted, synchronous plan may publish. Replay against the unchanged owners preserves existing
   * object aliases; provisional UIDs resolve through those owners, never by retaining scratch objects.
   */
  publish(
    revision: number,
    ensureColumn: (cx: number, cz: number) => void,
    apply: (inventory: Inventory) => undefined = () => undefined,
  ): void {
    this.assertCurrent();
    if (revision !== this.revision) {
      throw new Error('Supply closure changed; replan before publication');
    }
    const install = new Map(this.columns);
    for (const supply of this.supplies) {
      for (const spawn of supply.furniture) {
        const { pos, size } = spawn.spec;
        for (let cx = Math.floor(pos[0] / CHUNK); cx < Math.ceil((pos[0] + size[0]) / CHUNK); cx++) {
          for (let cz = Math.floor(pos[2] / CHUNK); cz < Math.ceil((pos[2] + size[2]) / CHUNK); cz++) {
            install.set(keyOf([cx, cz]), [cx, cz]);
          }
        }
      }
    }
    assertFoundOwned(this.owner, this.supplies);
    for (const [cx, cz] of ordered(install.values())) {
      ensureColumn(cx, cz);
    }
    for (const supply of this.supplies) {
      furnishLive(this.owner, supply);
    }
    apply(this.owner.inventory);
    for (const column of this.columns.values()) {
      this.owner.consumed.add(keyOf(column));
    }
    this.published = true;
  }
}
