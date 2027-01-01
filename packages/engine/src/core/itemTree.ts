// One traversal/location contract for live inventory and saved item trees.
// References stay UIDs resolved by Inventory, never a second authoritative index.
import type { Vec3 } from './coords.ts';
import type { FaceAnchor } from './faceAnchor.ts';
import type { HandSide, InventoryState } from './inventory.ts';
import type { ItemFields, ItemState, PlacedItem } from './items.ts';
import type { WearSlot } from './schema.ts';

interface NodeShape<Node> extends ItemFields<Node> {
  readonly uid: number;
  readonly type: string;
}
interface PileShape<Node> {
  readonly pos: Vec3;
  readonly items: PlacedItem<Node>[];
}
export type WornItems<Node> = Partial<Record<WearSlot, Node>>;

interface EntityShape<Node> {
  readonly pockets?: PlacedItem<Node>[][];
  /** The world job on this piece, running or paused (`packages/deadvox/DESIGN.md`, "World repair selection"). */
  readonly work?: Node | undefined;
  /** Housing slots an event changed; an untouched slot's baseline part is no item until one materialises it. */
  readonly housing?: readonly { readonly slot: string; readonly item?: Node }[] | undefined;
  /** Cables whose record this piece holds, as the one their first end plugged into (`src/core/blockEntities.ts`, `LaidCable`). */
  readonly cables?: readonly { readonly item: Node }[] | undefined;
  /** The charge a fired processor holds (`src/core/blockEntities.ts`, `ProcessState`). */
  readonly process?: { readonly inputs: readonly Node[] } | undefined;
}
interface VehicleShape<Node> {
  readonly origin: Vec3;
  /** Absent from a saved build nobody changed, whose parts a load builds again. */
  readonly fittings?: readonly { readonly id: string; readonly item: Node }[] | undefined;
  /** The part job on this vehicle, running or paused. */
  readonly work?: Node | undefined;
}

function* vehicleRoots<Node, Pile, Entity>(
  vehicles: Iterable<readonly [number, VehicleShape<Node>]>,
): Generator<TreeEntry<Node, Pile, Entity>> {
  for (const [vehicleId, vehicle] of vehicles) {
    for (const fitting of vehicle.fittings ?? []) {
      yield {
        item: fitting.item,
        location: { kind: 'vehicle', vehicleId, fittingId: fitting.id, origin: vehicle.origin },
        path: `world.vehicles.${vehicleId}.fittings.${fitting.id}.item`,
      };
    }
    if (vehicle.work) {
      yield {
        item: vehicle.work,
        location: { kind: 'vehicleWork', vehicleId, origin: vehicle.origin },
        path: `world.vehicles.${vehicleId}.work`,
      };
    }
  }
}
export type TreeLocation<Node, Pile, Entity> =
  | { kind: 'face'; mounted: { item: Node; anchor: FaceAnchor } }
  | { kind: 'buried'; cell: Vec3; placed: PlacedItem<Node> }
  | { kind: 'pendingPile'; cell: Vec3; index: number }
  | { kind: 'hand'; side: HandSide }
  | { kind: 'vehicle'; vehicleId: number; fittingId: string; origin: Vec3 }
  | { kind: 'worn'; slot: WearSlot }
  | { kind: 'bodyWorn'; bodyId: number; slot: WearSlot }
  | { kind: 'bodyCarry'; bodyId: number; index: number }
  | { kind: 'actorWorn'; actorId: number; slot: WearSlot }
  | { kind: 'actorCarry'; actorId: number; index: number }
  | { kind: 'work'; owner: Node }
  | { kind: 'slot'; owner: Node; slot: string }
  | { kind: 'pocket'; owner: Node; pocket: number; placed: PlacedItem<Node> }
  | { kind: 'pile'; pile: Pile; placed: PlacedItem<Node> }
  | { kind: 'furniture'; entity: Entity; pocket: number; placed: PlacedItem<Node> }
  | { kind: 'pieceWork'; entity: Entity }
  | { kind: 'vehicleWork'; vehicleId: number; origin: Vec3 }
  | { kind: 'housing'; entity: Entity; slot: string }
  | { kind: 'cable'; entity: Entity }
  | { kind: 'process'; entity: Entity; index: number };

export interface TreeEntry<Node, Pile, Entity> {
  readonly item: Node;
  readonly location: TreeLocation<Node, Pile, Entity>;
  readonly path: string;
}

/** Whether a path is inside a slot-owned subtree rooted in either held hand. */
const HELD_ITEM_SLOT_TREE_PATH = /(?:^|\.)hands\.[^.]+\.slots\./;
export const isInHeldItemSlotTree = (path: string): boolean => HELD_ITEM_SLOT_TREE_PATH.test(path);

/** Lazy roots: lookup of a held light need not collect the world first. */
export function* itemRoots<Node, Pile extends PileShape<Node>, Entity extends EntityShape<Node>>(
  forest: {
    readonly hands: Partial<Record<HandSide, Node>>;
    readonly worn: WornItems<Node>;
    readonly piles: Iterable<Pile>;
    readonly mounted?: Iterable<{ item: Node; anchor: FaceAnchor }>;
    readonly entities: Iterable<Entity>;
    readonly actors?: Iterable<readonly [number, { readonly worn: WornItems<Node>; readonly carry: readonly Node[] }]>;
    readonly bodies?: Iterable<readonly [number, { readonly worn: WornItems<Node>; readonly carry: readonly Node[] }]>;
    readonly vehicles?: Iterable<readonly [number, VehicleShape<Node>]>;
    readonly buried?: Iterable<{ readonly cell: Vec3; readonly buried?: PlacedItem<Node>[] | undefined }>;
    readonly pendingPiles?: Iterable<{ readonly cell: Vec3; readonly items: readonly Node[] }>;
  },
  prefix = 'inventory',
): Generator<TreeEntry<Node, Pile, Entity>> {
  yield* handRoots<Node, Pile, Entity>(forest.hands, prefix);
  yield* wornRoots<Node, Pile, Entity>(forest.worn, prefix);
  yield* mountedRoots<Node, Pile, Entity>(forest.mounted ?? [], prefix);
  yield* pileRoots<Node, Pile, Entity>(forest.piles, prefix);
  yield* buriedRoots<Node, Pile, Entity>(forest.buried ?? []);
  yield* pendingPileRoots<Node, Pile, Entity>(forest.pendingPiles ?? [], prefix);
  yield* deadBodyRoots<Node, Pile, Entity>(forest.bodies ?? [], prefix);
  yield* actorRoots<Node, Pile, Entity>(forest.actors ?? []);
  yield* vehicleRoots<Node, Pile, Entity>(forest.vehicles ?? []);
  yield* entityRoots<Node, Pile, Entity>(forest.entities, prefix);
}

function* handRoots<Node, Pile, Entity>(
  hands: Partial<Record<HandSide, Node>>,
  prefix: string,
): Generator<TreeEntry<Node, Pile, Entity>> {
  for (const [side, item] of Object.entries(hands) as [HandSide, Node][]) {
    if (item) {
      yield { item, location: { kind: 'hand', side }, path: `${prefix}.hands.${side}` };
    }
  }
}

function* wornRoots<Node, Pile, Entity>(
  worn: WornItems<Node>,
  prefix: string,
): Generator<TreeEntry<Node, Pile, Entity>> {
  for (const [slot, item] of Object.entries(worn).filter(([, value]) => value !== undefined) as [WearSlot, Node][]) {
    yield { item, location: { kind: 'worn', slot }, path: `${prefix}.worn.${slot}` };
  }
}

function* mountedRoots<Node, Pile, Entity>(
  mountedItems: Iterable<{ item: Node; anchor: FaceAnchor }>,
  prefix: string,
): Generator<TreeEntry<Node, Pile, Entity>> {
  let mountIndex = 0;
  for (const mounted of mountedItems) {
    yield { item: mounted.item, location: { kind: 'face', mounted }, path: `${prefix}.mounted[${mountIndex}].item` };
    mountIndex += 1;
  }
}

function* pileRoots<Node, Pile extends PileShape<Node>, Entity>(
  piles: Iterable<Pile>,
  prefix: string,
): Generator<TreeEntry<Node, Pile, Entity>> {
  let pileIndex = 0;
  for (const pile of piles) {
    for (const [index, placed] of pile.items.entries()) {
      yield {
        item: placed.item,
        location: { kind: 'pile', pile, placed },
        path: `${prefix}.piles[${pileIndex}].items[${index}].item`,
      };
    }
    pileIndex += 1;
  }
}

function* buriedRoots<Node, Pile, Entity>(
  buried: Iterable<{ readonly cell: Vec3; readonly buried?: PlacedItem<Node>[] | undefined }>,
): Generator<TreeEntry<Node, Pile, Entity>> {
  for (const entry of buried) {
    for (const [index, placed] of (entry.buried ?? []).entries()) {
      yield {
        item: placed.item,
        location: { kind: 'buried', cell: entry.cell, placed },
        path: `world.rubble.${entry.cell.join(',')}.buried[${index}].item`,
      };
    }
  }
}

function* deadBodyRoots<Node, Pile, Entity>(
  bodies: Iterable<readonly [number, { readonly worn: WornItems<Node>; readonly carry: readonly Node[] }]>,
  prefix: string,
): Generator<TreeEntry<Node, Pile, Entity>> {
  for (const [bodyId, body] of bodies) {
    for (const [index, item] of body.carry.entries()) {
      yield {
        item,
        location: { kind: 'bodyCarry', bodyId, index },
        path: `${prefix}.deadBodies.${bodyId}.carry.${index}`,
      };
    }
    for (const [slot, item] of Object.entries(body.worn) as [WearSlot, Node][]) {
      if (item) {
        yield {
          item,
          location: { kind: 'bodyWorn', bodyId, slot },
          path: `${prefix}.deadBodies.${bodyId}.worn.${slot}`,
        };
      }
    }
  }
}

function* pendingPileRoots<Node, Pile, Entity>(
  pendingPiles: Iterable<{ readonly cell: Vec3; readonly items: readonly Node[] }>,
  prefix: string,
): Generator<TreeEntry<Node, Pile, Entity>> {
  let pileIndex = 0;
  for (const pending of pendingPiles) {
    for (const [index, item] of pending.items.entries()) {
      yield {
        item,
        location: { kind: 'pendingPile', cell: pending.cell, index },
        path: `${prefix}.pendingPiles[${pileIndex}].items[${index}]`,
      };
    }
    pileIndex += 1;
  }
}

function* actorRoots<Node, Pile, Entity>(
  actors: Iterable<readonly [number, { readonly worn: WornItems<Node>; readonly carry: readonly Node[] }]>,
): Generator<TreeEntry<Node, Pile, Entity>> {
  for (const [actorId, actor] of actors) {
    for (const [index, item] of actor.carry.entries()) {
      yield { item, location: { kind: 'actorCarry', actorId, index }, path: `world.actors.${actorId}.carry[${index}]` };
    }
    for (const [slot, item] of Object.entries(actor.worn) as [WearSlot, Node][]) {
      if (item) {
        yield { item, location: { kind: 'actorWorn', actorId, slot }, path: `world.actors.${actorId}.worn.${slot}` };
      }
    }
  }
}

function* cableRoots<Node, Pile, Entity extends EntityShape<Node>>(
  entity: Entity,
  path: string,
): Generator<TreeEntry<Node, Pile, Entity>> {
  for (const [index, { item }] of (entity.cables ?? []).entries()) {
    yield { item, location: { kind: 'cable', entity }, path: `${path}.cables[${index}].item` };
  }
}

function* processRoots<Node, Pile, Entity extends EntityShape<Node>>(
  entity: Entity,
  path: string,
): Generator<TreeEntry<Node, Pile, Entity>> {
  for (const [index, item] of (entity.process?.inputs ?? []).entries()) {
    yield { item, location: { kind: 'process', entity, index }, path: `${path}.process.inputs[${index}]` };
  }
}

function* entityRoots<Node, Pile, Entity extends EntityShape<Node>>(
  entities: Iterable<Entity>,
  prefix: string,
): Generator<TreeEntry<Node, Pile, Entity>> {
  let entityIndex = 0;
  for (const entity of entities) {
    if (entity.work) {
      yield {
        item: entity.work,
        location: { kind: 'pieceWork', entity },
        path: `${prefix}.entities[${entityIndex}].work`,
      };
    }
    for (const [pocket, grid] of (entity.pockets ?? []).entries()) {
      for (const [index, placed] of grid.entries()) {
        yield {
          item: placed.item,
          location: { kind: 'furniture', entity, pocket, placed },
          path: `${prefix}.entities[${entityIndex}].pockets[${pocket}][${index}].item`,
        };
      }
    }
    for (const [index, { slot, item }] of (entity.housing ?? []).entries()) {
      if (item) {
        yield {
          item,
          location: { kind: 'housing', entity, slot },
          path: `${prefix}.entities[${entityIndex}].housing[${index}].item`,
        };
      }
    }
    yield* cableRoots<Node, Pile, Entity>(entity, `${prefix}.entities[${entityIndex}]`);
    yield* processRoots<Node, Pile, Entity>(entity, `${prefix}.entities[${entityIndex}]`);
    entityIndex += 1;
  }
}

const slotChildren = <Node extends NodeShape<Node>, Pile, Entity>(
  root: TreeEntry<Node, Pile, Entity>,
): TreeEntry<Node, Pile, Entity>[] =>
  Object.entries(root.item.slots ?? {}).flatMap(([slot, item]) =>
    item ? [{ item, location: { kind: 'slot', owner: root.item, slot }, path: `${root.path}.slots.${slot}` }] : [],
  );

const workChildren = <Node extends NodeShape<Node>, Pile, Entity>(
  root: TreeEntry<Node, Pile, Entity>,
): TreeEntry<Node, Pile, Entity>[] =>
  (root.item.work?.components ?? []).map((item, index) => ({
    item,
    location: { kind: 'work', owner: root.item },
    path: `${root.path}.work.components[${index}]`,
  }));

const pocketChildren = <Node extends NodeShape<Node>, Pile, Entity>(
  root: TreeEntry<Node, Pile, Entity>,
): TreeEntry<Node, Pile, Entity>[] =>
  (root.item.pockets ?? []).flatMap((grid, pocket) =>
    grid.map((placed, index) => ({
      item: placed.item,
      location: { kind: 'pocket', owner: root.item, pocket, placed },
      path: `${root.path}.pockets[${pocket}][${index}].item`,
    })),
  );

/** Preorder, so validation sees a duplicate/cycle before following its children. */
export function* walkItemTree<Node extends NodeShape<Node>, Pile, Entity>(
  roots: Iterable<TreeEntry<Node, Pile, Entity>>,
): Generator<TreeEntry<Node, Pile, Entity>> {
  for (const root of roots) {
    yield root;
    if (root.item.slots || root.item.work || root.item.pockets) {
      yield* walkItemTree<Node, Pile, Entity>([...slotChildren(root), ...workChildren(root), ...pocketChildren(root)]);
    }
  }
}

/** One subtree in preorder; its root need not be placed anywhere, as between leaving one owner and joining another. */
export function* subtreeItems<Node extends NodeShape<Node>>(root: Node): Generator<Node> {
  yield root;
  for (const child of Object.values(root.slots ?? {})) {
    if (child) {
      yield* subtreeItems(child);
    }
  }
  for (const child of root.work?.components ?? []) {
    yield* subtreeItems(child);
  }
  for (const placed of (root.pockets ?? []).flat()) {
    yield* subtreeItems(placed.item);
  }
}

export const savedItemTree = (
  state: InventoryState,
  vehicles?: import('./vehicleInstances.ts').SavedVehiclesState,
  prefix = 'character.inventory',
  {
    rubble,
    actors,
  }: {
    rubble?: import('./rubble.ts').SavedRubble;
    actors?: readonly { id: number; actor: Pick<import('./actorState.ts').ActorState, 'worn' | 'carry'> }[];
  } = {},
) => {
  function* roots() {
    yield* itemRoots<ItemState, InventoryState['piles'][number], InventoryState['entities']['entities'][number]>(
      {
        hands: state.hands,
        worn: state.worn,
        mounted: state.mounted,
        bodies: (function* () {
          for (const body of state.deadBodies) {
            yield [body.id, body] as const;
          }
        })(),
        actors: actors?.map(({ id, actor }) => [id, actor] as const) ?? [],
        vehicles: vehicles?.instances.map(({ id, vehicle }) => [id, vehicle] as const) ?? [],
        buried: rubble?.entries ?? [],
        pendingPiles: state.pendingPiles,
        get piles() {
          return state.piles;
        },
        get entities() {
          return state.entities.entities;
        },
      },
      prefix,
    );
  }
  return walkItemTree(roots());
};

/** Transient validation set, not a live UID registry. */
export const itemIds = (entries: Iterable<{ item: { uid: number }; path: string }>, nextUid: number): Set<number> => {
  const ids = new Set<number>();
  let maximum = 0;
  for (const { item, path } of entries) {
    if (!Number.isSafeInteger(item.uid) || item.uid < 1) {
      throw new Error(`Invalid item id ${item.uid} at ${path}`);
    }
    if (ids.has(item.uid)) {
      throw new Error(`Duplicate item id ${item.uid} at ${path}`);
    }
    ids.add(item.uid);
    maximum = Math.max(maximum, item.uid);
  }
  if (!Number.isSafeInteger(nextUid) || nextUid <= maximum) {
    throw new Error('Next item id does not exceed saved item ids');
  }
  return ids;
};
