// Each move is worked out on a shadow of the cells before anything changes,
// so a refusal leaves the world as it was (`packages/deadvox/DESIGN.md`, "Moving furniture").

import { type BlockEntities, type BlockEntity, boxIntersectsBody, type EndpointRelease } from './blockEntities.ts';
import type { Blow } from './blow.ts';
import { claimed } from './capabilities.ts';
import type { FurnitureDef } from './content.ts';
import { toChunk, type Vec3 } from './coords.ts';
import type { FaceSupportLoss } from './faceAnchor.ts';
import { dropSpots, type Inventory, type Pile, type Spot } from './inventory.ts';
import { PILE_GRID } from './inventoryScale.ts';
import { couldFit, findSpot, fitsAt, type Item, itemStackLimit, type Placed } from './items.ts';
import { settleCell } from './itemThrow.ts';
import { ladderOutward } from './ladders.ts';
import { ATTRIBUTE_AVERAGE, modified } from './modifiers.ts';
import { turnPose } from './orientation.ts';
import type { Body } from './physics.ts';
import type { SolidAt } from './raycast.ts';
import { reachTuning } from './reach.ts';
import { cellsOf } from './templates.ts';

/** What a move is checked against. */
export interface FurnitureMover {
  readonly inventory: Inventory;
  /** Terrain only; furniture comes from the inventory's entities. */
  readonly terrainSolid: SolidAt;
  readonly readBox?: (pos: Readonly<Vec3>, size: Readonly<Vec3>) => void;
  readonly minY?: number;
  readonly blockSize: number;
  readonly player: Body;
  /** Every other body that a piece could land on or be stood in. */
  readonly others: Iterable<Body>;
  readonly stamina: number;
  readonly beforeRelocate?: (entity: BlockEntity) => void;
  readonly crush?: (path: Vec3, pathSize: Vec3, landing: Vec3, size: Vec3) => void;
}

type BodyObstruction = 'fall' | 'support' | 'stand';

type FurnitureSpace = Omit<FurnitureMover, 'player' | 'others' | 'stamina'> & {
  readonly bodies: Iterable<Body>;
  readonly bodyMessage?: (body: Body, obstruction: BodyObstruction) => string;
};

type FurnitureContext = FurnitureMover | FurnitureSpace;

const spatialContext = (mover: FurnitureContext): FurnitureSpace => {
  if (!('player' in mover)) {
    return mover;
  }
  const messages = messagesOf(mover.inventory);
  return {
    inventory: mover.inventory,
    terrainSolid: mover.terrainSolid,
    blockSize: mover.blockSize,
    ...(mover.readBox ? { readBox: mover.readBox } : {}),
    ...(mover.minY === undefined ? {} : { minY: mover.minY }),
    ...(mover.beforeRelocate ? { beforeRelocate: mover.beforeRelocate } : {}),
    ...(mover.crush ? { crush: mover.crush } : {}),
    bodies: [mover.player, ...mover.others],
    bodyMessage: (body, obstruction) => {
      const player = body === mover.player;
      if (obstruction === 'fall') {
        return player ? messages.fallsOnPlayer : messages.fallsOnOther;
      }
      if (obstruction === 'support') {
        return player ? messages.standingOn : messages.someoneOnIt;
      }
      return player ? messages.playerInWay : messages.otherInWay;
    },
  };
};

const bodyObstruction = (
  mover: FurnitureContext,
  pos: Readonly<Vec3>,
  size: Readonly<Vec3>,
  obstruction: BodyObstruction,
): string | undefined => {
  const context = spatialContext(mover);
  const blockedBody = [...context.bodies].find((body) => boxIntersectsBody(pos, size, body));
  if (!blockedBody) {
    return undefined;
  }
  const messages = messagesOf(mover.inventory);
  return (
    context.bodyMessage?.(blockedBody, obstruction) ??
    {
      fall: messages.fallsOnOther,
      support: messages.someoneOnIt,
      stand: messages.otherInWay,
    }[obstruction]
  );
};

/** Old appliance service, then old food environment, are settled before a piece moves, falls or is destroyed. */
const beforeRelocating = (mover: FurnitureContext, pieces: readonly BlockEntity[]): void => {
  for (const piece of pieces) {
    mover.beforeRelocate?.(piece);
    mover.inventory.settleFurnitureFood(piece);
  }
};

export interface PileMove {
  placed: Placed;
  to: Vec3;
  at: Spot;
  /** Set only when this pile lost its floor, never for an aside displacement. */
  fallFrom?: Vec3;
}

interface Fall {
  entity: BlockEntity;
  y: number;
}

/** Publishes only piles that lost floor support; an aside relocation is not a gravity fall. */
const shiftSettledPiles = (inventory: Inventory, moves: readonly PileMove[]): void => {
  inventory.shiftPiles(moves);
  for (const { placed, to, fallFrom } of moves) {
    if (fallFrom) {
      inventory.entities.falls.emit({ kind: 'pile', uid: placed.item.uid, from: fallFrom, to: [...to] });
    }
  }
};

// A chunk that isn't loaded reads as air, so a fall that finds no floor within this
// many cells is a missing floor, not a deep one.
const MAX_FALL = 64;

const key = (cell: Readonly<Vec3>) => cell.join(',');
const below = (cell: Readonly<Vec3>): Vec3 => [cell[0], cell[1] - 1, cell[2]];

const boxCells = (pos: Readonly<Vec3>, size: Readonly<Vec3>): Vec3[] =>
  [...cellsOf(size)].map(([x, y, z]) => [pos[0] + x, pos[1] + y, pos[2] + z]);

/** The bottom layer of a box. */
const footprint = (pos: Readonly<Vec3>, size: Readonly<Vec3>): Vec3[] => boxCells(pos, [size[0], 1, size[2]]);

/** The layer of cells just above a box, where what it holds up lies. */
const topLayer = (pos: Readonly<Vec3>, size: Readonly<Vec3>): Vec3[] =>
  footprint([pos[0], pos[1] + size[1], pos[2]], size);

const messagesOf = (inventory: Inventory) => claimed(inventory.registry.ui, 'interface')!.furnitureMoveMessages;

export type FurnitureMoveEffort = 'lift' | 'drag' | 'carry';

/** A movable piece's mass with what it holds; content gives every liftable kind a mass. */
const movableMassKg = (inventory: Inventory, entity: BlockEntity): number => {
  const massKg = inventory.entities.massKg(entity);
  if (massKg === undefined) {
    throw new Error(`Liftable furniture "${inventory.entities.defOf(entity).id}" has no mass`);
  }
  return massKg;
};

/** The content curve for one furniture move: `base + perKg * massKg`. */
export const furnitureMoveStamina = (
  inventory: Inventory,
  entity: BlockEntity,
  effort: FurnitureMoveEffort,
): number => {
  const massKg = movableMassKg(inventory, entity);
  const { fatigue } = reachTuning(inventory.registry).furnitureMove;
  if (effort === 'carry') {
    return fatigue.carry.basePerSimSecond + fatigue.carry.perKgPerSimSecond * massKg;
  }
  return fatigue[effort].base + fatigue[effort].perKg * massKg;
};

/**
 * Which cells terrain and standing furniture fill, as a move would leave them: the move's changes over the
 * entities' own cells, so a preview each frame reads only the cells it asks about.
 */
class Shadow {
  /** A cell the move fills or empties; `null` is emptied. */
  private readonly changed = new Map<string, { entity: BlockEntity; solid: boolean } | null>();
  /** Windows the move takes away: an open or broken one fills no cell, so emptying its cells would miss its frame. */
  private readonly leftWindows = new Set<BlockEntity>();
  private readonly terrainSolid: SolidAt;
  private readonly entities: BlockEntities;
  private readonly readBox: FurnitureMover['readBox'];
  private readonly minY: number | undefined;

  constructor(terrainSolid: SolidAt, entities: BlockEntities, readBox?: FurnitureMover['readBox'], minY?: number) {
    this.terrainSolid = terrainSolid;
    this.entities = entities;
    this.readBox = readBox;
    this.minY = minY;
  }

  fallFloor(fromY: number): number {
    return this.minY ?? fromY - MAX_FALL + 1;
  }

  fill(entity: BlockEntity, pos: Readonly<Vec3>, filled: boolean): void {
    this.readBox?.(pos, entity.size);
    const solid = filled
      ? new Set(
          this.entities
            .blockingBoxes(entity)
            .flatMap((box) => boxCells(box.pos, box.size))
            .map(key),
        )
      : undefined;
    if (!solid && entity.window) {
      this.leftWindows.add(entity);
    }
    for (const cell of boxCells(pos, entity.size)) {
      if (solid) {
        const original = cell.map((axis, i) => axis - pos[i]! + entity.pos[i]!) as Vec3;
        this.changed.set(key(cell), { entity, solid: solid.has(key(original)) });
      } else if (this.occupant(cell) === entity) {
        this.changed.set(key(cell), null);
      }
    }
  }

  occupant(cell: Readonly<Vec3>): BlockEntity | undefined {
    const changed = this.changed.get(key(cell));
    return changed === undefined ? this.entities.filling(cell[0], cell[1], cell[2]) : changed?.entity;
  }

  occupied(cell: Readonly<Vec3>): boolean {
    const changed = this.changed.get(key(cell));
    return (
      this.terrainSolid(cell[0], cell[1], cell[2]) ||
      (changed === undefined ? this.standingSolid(cell) : changed?.solid === true)
    );
  }

  /** What stands in a cell the move has not touched, without the frame of a window it takes away. */
  private standingSolid([x, y, z]: Readonly<Vec3>): boolean {
    const window = this.entities.windowCollisionAt(x, y, z);
    return window && this.leftWindows.has(window)
      ? this.entities.nonWindowSolid(x, y, z)
      : this.entities.isSolid(x, y, z);
  }

  free(pos: Readonly<Vec3>, size: Readonly<Vec3>): boolean {
    this.readBox?.(pos, size);
    // Furniture placement reserves its whole box, including holes that do not support a falling item.
    return boxCells(pos, size).every(
      (cell) => !this.terrainSolid(cell[0], cell[1], cell[2]) && this.occupant(cell) === undefined,
    );
  }

  /** Whether anything is under a box, so it stands rather than falls. */
  rests(pos: Readonly<Vec3>, size: Readonly<Vec3>): boolean {
    this.readBox?.(pos, size);
    return footprint(pos, size).some((cell) => {
      const under = below(cell);
      return this.terrainSolid(...under) || this.occupant(under) !== undefined;
    });
  }

  /** The height a free box comes to rest at when let go. */
  landing(pos: Readonly<Vec3>, size: Readonly<Vec3>): number | undefined {
    const [x, top, z] = pos;
    for (let y = top; y >= this.fallFloor(top); y--) {
      if (this.rests([x, y, z], size)) {
        return y;
      }
    }
    return undefined;
  }

  /** Free cells beside a pile's cell that something stands under, nearest first. */
  aside(cell: Readonly<Vec3>): Vec3[] {
    return dropSpots(cell as Vec3)
      .slice(1)
      .filter((spot) => !this.occupied(spot) && this.occupied(below(spot)));
  }
}

/**
 * Whether the inventory's character bears a piece's whole weight, deciding lift against drag: a contest of their
 * attributes against its mass with what it holds (`packages/deadvox/DESIGN.md`, "Moving furniture").
 */
const liftsWhole = (inventory: Inventory, entity: BlockEntity): boolean => {
  const { lift } = reachTuning(inventory.registry).furnitureMove;
  const difficulty = (ATTRIBUTE_AVERAGE * movableMassKg(inventory, entity)) / lift.averageKg;
  return modified('furniture.liftShare', 1, inventory.character, { attributes: lift.attributes, difficulty }) >= 1;
};

/** Why the inventory's character can't lift a piece into their hands. */
export const movableRefusal = (inventory: Inventory, entity: BlockEntity): string | undefined => {
  const messages = messagesOf(inventory);
  if (fastened(inventory, entity)) {
    return messages.fastened;
  }
  return (
    inventory.entities.firingRefusal(entity) ??
    inventory.entities.liftRefusal(entity) ??
    (liftsWhole(inventory, entity) ? undefined : messages.tooHeavy)
  );
};

/** Whether a furniture definition can lift or drag when its placement is not fixed. */
export const liftableFurniture = (furniture: FurnitureDef): boolean =>
  furniture.mount === undefined &&
  furniture.door === undefined &&
  furniture.window === undefined &&
  furniture.climbable === undefined &&
  furniture.scenarioGoal !== true;

/** Fixed where it stands: such a piece neither lifts nor falls. */
const fastened = (inventory: Inventory, entity: BlockEntity): boolean =>
  entity.fixed === true || fastenedKind(inventory, entity);

const fastenedKind = (inventory: Inventory, entity: BlockEntity): boolean =>
  !liftableFurniture(inventory.entities.defOf(entity));

/**
 * Whether a piece hangs on terrain, so it stays when what stood under it goes: a ceiling mount from terrain over its
 * whole top face, as a lamp stays over a ruined cupboard, and a climbable piece on terrain behind its whole back face,
 * as a downspout's segments stay above one torn off it. Other fastened pieces, such as a fitted cupboard, stand on
 * their floor and go with it.
 */
export const hungOnTerrain = (mover: FurnitureContext, entity: BlockEntity): boolean => {
  const furniture = mover.inventory.entities.defOf(entity);
  if (furniture.mount === 'ceiling') {
    return topLayer(entity.pos, entity.size).every((cell) => mover.terrainSolid(...cell));
  }
  if (furniture.climbable === undefined) {
    return false;
  }
  const [ox, oz] = ladderOutward(entity.facing);
  const cells = boxCells(entity.pos, entity.size);
  const inside = new Set(cells.map(key));
  const behind = cells.map(([x, y, z]): Vec3 => [x - ox, y, z - oz]).filter((cell) => !inside.has(key(cell)));
  return behind.every((cell) => mover.terrainSolid(...cell));
};

interface Settled {
  falls: Fall[];
  /** Pieces that could not come down clear, destroyed in turn; only a ruin has any. */
  ruined: BlockEntity[];
}

const dependantQueue = (mover: FurnitureContext, roots: readonly BlockEntity[], ruin: boolean) => {
  const seen = new Set<BlockEntity>(roots);
  const candidates: BlockEntity[] = [];
  const gather = (pos: Readonly<Vec3>, size: Readonly<Vec3>) => {
    const fresh = mover.inventory.entities
      .near(pos, [pos[0] + size[0] - 1, pos[1], pos[2] + size[2] - 1])
      .filter((entity) => !seen.has(entity) && (ruin || !fastened(mover.inventory, entity)));
    for (const entity of fresh) {
      seen.add(entity);
    }
    candidates.push(...fresh);
    candidates.sort(ruin ? ruinOrder : (a, b) => a.pos[1] - b.pos[1] || a.uid - b.uid);
  };
  for (const piece of roots) {
    gather(piece.pos, piece.size);
  }
  return { candidates, gather };
};

const fallDestination = (
  mover: FurnitureContext,
  shadow: Shadow,
  { entity, ruin, from = entity.pos }: { entity: BlockEntity; ruin: boolean; from?: Readonly<Vec3> },
) => {
  const y = ruin && fastened(mover.inventory, entity) ? undefined : shadow.landing(from, entity.size);
  return {
    y,
    refusal: y === undefined ? messagesOf(mover.inventory).nowhereToLand : fallRefusal(mover, entity, y, from),
  };
};

const vacate = (shadow: Shadow, vacated: Set<string>, entity: BlockEntity): void => {
  shadow.fill(entity, entity.pos, false);
  for (const cell of boxCells(entity.pos, entity.size)) {
    vacated.add(key(cell));
  }
};

/** Lowest-first settling keeps a stack coherent; an admitted ruin must not leave a refused dependant floating. */
const settle = (
  mover: FurnitureContext,
  shadow: Shadow,
  lifted: BlockEntity | readonly BlockEntity[],
  { ruin = false, movedTo, falling = false }: { ruin?: boolean; movedTo?: Vec3; falling?: boolean } = {},
): Settled | string => {
  const roots = 'uid' in lifted ? [lifted] : lifted;
  const vacated = new Set<string>();
  for (const piece of roots) {
    vacate(shadow, vacated, piece);
  }
  if (movedTo && !falling) {
    shadow.fill(roots[0]!, movedTo, true);
  }
  const settled = settleDependants(mover, shadow, { roots, ruin, vacated });
  if (typeof settled === 'string') {
    return settled;
  }
  if (movedTo && falling) {
    const refusal = settleFallingRoot(mover, shadow, { entity: roots[0]!, to: movedTo, ruin, falls: settled.falls });
    if (refusal) {
      return refusal;
    }
  }
  return settled;
};

/** Only pieces over a vacated cell settle; each new fall adds its columns for the next lower-first candidate. */
const settleDependants = (
  mover: FurnitureContext,
  shadow: Shadow,
  { roots, ruin, vacated }: { roots: readonly BlockEntity[]; ruin: boolean; vacated: Set<string> },
): Settled | string => {
  const { candidates, gather } = dependantQueue(mover, roots, ruin);
  const falls: Fall[] = [];
  const ruined: BlockEntity[] = [];
  for (let entity = candidates.shift(); entity; entity = candidates.shift()) {
    const onVacated = footprint(entity.pos, entity.size).some((cell) => vacated.has(key(below(cell))));
    if (!onVacated || shadow.rests(entity.pos, entity.size) || hungOnTerrain(mover, entity)) {
      continue;
    }
    vacate(shadow, vacated, entity);
    const { y, refusal } = fallDestination(mover, shadow, { entity, ruin });
    if (refusal && !ruin) {
      return refusal;
    }
    if (y !== undefined && !refusal) {
      shadow.fill(entity, [entity.pos[0], y, entity.pos[2]], true);
      falls.push({ entity, y });
    } else {
      ruined.push(entity);
    }
    gather(entity.pos, entity.size);
  }
  return { falls, ruined };
};

const settleFallingRoot = (
  mover: FurnitureContext,
  shadow: Shadow,
  { entity, to, ruin, falls }: { entity: BlockEntity; to: Vec3; ruin: boolean; falls: Fall[] },
): string | undefined => {
  const { y, refusal } = fallDestination(mover, shadow, { entity, ruin, from: to });
  if (refusal || y === undefined) {
    return refusal ?? messagesOf(mover.inventory).nowhereToLand;
  }
  shadow.fill(entity, [to[0], y, to[2]], true);
  falls.unshift({ entity, y });
  return undefined;
};

/** Why a piece can't fall to a height: someone is in its path. */
const fallRefusal = (
  mover: FurnitureContext,
  entity: BlockEntity,
  y: number,
  from: Readonly<Vec3> = entity.pos,
): string | undefined => {
  const path: Vec3 = [from[0], y, from[2]];
  const pathSize: Vec3 = [entity.size[0], from[1] + entity.size[1] - y, entity.size[2]];
  return fallingBoxRefusal(mover, path, pathSize);
};

export const fallingBoxRefusal = (mover: FurnitureContext, path: Vec3, pathSize: Vec3): string | undefined => {
  mover.readBox?.(path, pathSize);
  if (mover.crush) {
    return undefined;
  }
  return bodyObstruction(mover, path, pathSize, 'fall');
};

const crushFall = (mover: FurnitureContext, entity: BlockEntity, y: number): void => {
  const landing: Vec3 = [entity.pos[0], y, entity.pos[2]];
  mover.crush?.(landing, [entity.size[0], entity.pos[1] + entity.size[1] - y, entity.size[2]], landing, entity.size);
};

/** Items that lie in no pile, such as a ruined piece's contents and debris, and where they may land, nearest first. */
interface Loose {
  items: readonly Placed[];
  targets: Iterable<Vec3>;
}

/**
 * Where the items of piles that lost their floor, or whose cell a piece now fills,
 * go: down their column, then aside, keeping each item's spot where it still fits.
 * Loose items go to their own targets.
 */
const resettlePiles = (
  mover: Pick<FurnitureMover, 'inventory'>,
  shadow: Shadow,
  piles: readonly Pile[],
  {
    loose = [],
    fallTargets = (from) => columnTargets(shadow, from),
    gone,
  }: {
    loose?: readonly Loose[];
    fallTargets?: (from: Readonly<Vec3>) => Iterable<Vec3>;
    /** An item that lies in a pile now and will not by the time the piles move, so it takes no room. */
    gone?: Item | undefined;
  } = {},
): PileMove[] | undefined => {
  const { inventory } = mover;
  const staying = ({ item }: Placed) => item.uid !== gone?.uid;
  const moving: (Loose & { fallFrom?: Vec3 })[] = piles
    .filter((pile) => shadow.occupied(pile.pos) || !shadow.occupied(below(pile.pos)))
    .map((pile) => {
      const falling = !shadow.occupied(below(pile.pos));
      return {
        items: pile.items.filter(staying),
        targets: falling ? fallTargets(pile.pos) : shadow.aside(pile.pos),
        ...(falling ? { fallFrom: [...pile.pos] as Vec3 } : {}),
      };
    });
  const leaving = new Set([...moving, ...loose].flatMap((pile) => pile.items));
  const grids = new Map<string, Placed[]>();
  const gridAt = (cell: Vec3) => {
    let placed = grids.get(key(cell));
    if (!placed) {
      placed = [
        ...(inventory.pileAt(cell)?.items ?? []).filter((p) => !leaving.has(p) && staying(p)),
        ...inventory.reservedPlacements(cell),
      ];
      grids.set(key(cell), placed);
    }
    return placed;
  };
  const moves: PileMove[] = [];
  const settling: (Loose & { fallFrom?: Vec3 })[] = [...moving, ...loose];
  for (const { items, targets, fallFrom } of settling) {
    for (const placed of items) {
      const move = fitPlaced(mover, targets, gridAt, placed);
      if (!move) {
        return undefined;
      }
      gridAt(move.to).push({ ...move.at, item: placed.item });
      moves.push({ ...move, ...(fallFrom ? { fallFrom } : {}) });
    }
  }
  return moves;
};

/** Where a pile that lost its floor falls to, then the cells beside that. */
const columnTargets = (shadow: Shadow, from: Readonly<Vec3>): Vec3[] => {
  let cell: Vec3 = [...from];
  const bottom = shadow.fallFloor(from[1] - 1);
  while (cell[1] > bottom && !shadow.occupied(below(cell))) {
    cell = below(cell);
  }
  return shadow.occupied(below(cell)) ? [cell, ...shadow.aside(cell)] : [];
};

/**
 * Floor cells for a ruined piece's drops: where its footprint's columns come down, then outward over the floor one
 * neighbour at a time, nearest first. It grows only as far as the drops need, so they find room while the floor
 * around has any.
 */
const spreadFrom = (shadow: Shadow, cells: readonly Vec3[]): Iterable<Vec3> => {
  const found: Vec3[] = [];
  const seen = new Set<string>();
  const add = (candidates: readonly Vec3[]) => {
    for (const cell of candidates) {
      if (!seen.has(key(cell))) {
        seen.add(key(cell));
        found.push(cell);
      }
    }
  };
  for (const cell of cells) {
    // A piece that fell into the footprint fills its cell, so the drops go beside it.
    add(shadow.occupied(cell) ? shadow.aside(cell) : columnTargets(shadow, cell));
  }
  let grown = 0;
  return {
    *[Symbol.iterator]() {
      for (let at = 0; ; at++) {
        for (; at >= found.length && grown < found.length; grown++) {
          add(shadow.aside(found[grown]!));
        }
        if (at >= found.length) {
          return;
        }
        yield found[at]!;
      }
    },
  };
};

/**
 * Where a coil that came out of both sockets can lie beside its host: the drop a ruin uses, seeded only with the free
 * cells that share a side with the host's lowest layer, so it never passes through a wall the host stands against.
 */
export const coilDrop = (mover: FurnitureMover, host: BlockEntity, item: Item): PileMove | undefined => {
  const { inventory } = mover;
  const shadow = new Shadow(mover.terrainSolid, inventory.entities, mover.readBox, mover.minY);
  const own = footprint(host.pos, host.size);
  const seeds = own
    .flatMap((cell) => dropSpots(cell).slice(1))
    .filter((cell) => !(shadow.occupied(cell) || shadow.occupant(cell)));
  return fitPlaced(
    mover,
    spreadFrom(shadow, seeds),
    (cell) => [...(inventory.pileAt(cell)?.items ?? []), ...inventory.reservedPlacements(cell)],
    { item, x: 0, y: 0, rotated: false },
  );
};

/** Only generated neighbours of a ready body may participate; the boundary acts as a wall, not a new seed. */
export const spreadActorDrop = (
  inventory: Inventory,
  terrainSolid: SolidAt,
  body: Vec3,
  landings: readonly Vec3[],
): Iterable<Vec3> => {
  const cx = toChunk(body[0]);
  const cz = toChunk(body[2]);
  const shadow = new Shadow(
    (x, y, z) => Math.abs(toChunk(x) - cx) > 1 || Math.abs(toChunk(z) - cz) > 1 || terrainSolid(x, y, z),
    inventory.entities,
  );
  return spreadFrom(shadow, landings);
};

const fitPlaced = (
  mover: Pick<FurnitureMover, 'inventory'>,
  targets: Iterable<Vec3>,
  gridAt: (cell: Vec3) => Placed[],
  placed: Placed,
): PileMove | undefined => {
  const { registry } = mover.inventory;
  // An item from a pile-layout pocket has no spot to keep.
  const kept: Spot | undefined =
    placed.x === undefined || placed.y === undefined
      ? undefined
      : { x: placed.x, y: placed.y, rotated: placed.rotated ?? false };
  for (const to of targets) {
    const grid = { size: PILE_GRID, placed: gridAt(to) };
    const at = kept && fitsAt(registry, grid, placed.item, kept) ? kept : findSpot(registry, grid, placed.item);
    if (at) {
      return { placed, to, at };
    }
  }
  return undefined;
};

/** Piles lying on top of boxes, or inside them. */
const pilesOver = (inventory: Inventory, boxes: readonly { pos: Vec3; size: Vec3 }[]): Pile[] => {
  const found = new Set<Pile>();
  for (const { pos, size } of boxes) {
    for (const cell of [...topLayer(pos, size), ...boxCells(pos, size)]) {
      const pile = inventory.pileAt(cell);
      if (pile) {
        found.add(pile);
      }
    }
  }
  return [...found];
};

const without = (cells: Iterable<Vec3>, left: SolidAt): Iterable<Vec3> => ({
  *[Symbol.iterator]() {
    for (const cell of cells) {
      if (!left(...cell)) {
        yield cell;
      }
    }
  },
});

/** The piles lying in cells `at` names, in an order that a save and a replay keep. */
export const pilesWhere = (inventory: Inventory, at: SolidAt): Pile[] =>
  [...inventory.piles.values()]
    .filter(({ pos }) => at(...pos))
    .sort(({ pos: a }, { pos: b }) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);

/**
 * Part and load admission share reservations so neither can consume the other's room. What is put beside the feet
 * lies only where the player can pick it up (`reachable`), and nothing in a cell `keepClear` names, which is not a
 * floor either: a pile falls through it and is turned away only where it lands. The piles `inWay` of a car are laid
 * out of those cells as the part is. `gone` has left its pile by the time any of this happens.
 */
export const planVehicleRemovalPiles = (
  context: Pick<FurnitureMover, 'inventory' | 'terrainSolid'> & {
    minY: number;
    feet: Vec3 | undefined;
    reachable: (pos: Readonly<Vec3>) => boolean;
    keepClear?: SolidAt | undefined;
  },
  boxes: readonly { pos: Vec3; size: Vec3 }[],
  { part, inWay, gone }: { part: Item | undefined; inWay: readonly Pile[]; gone: Item | undefined },
): PileMove[] | 'noGround' | undefined => {
  const { inventory, terrainSolid, minY, feet, reachable, keepClear = () => false } = context;
  const shadow = new Shadow(terrainSolid, inventory.entities, undefined, minY);
  // Settled once for the plan, which asks for them for every load: each asks the terrain all the way down.
  let settled: Vec3[] | undefined;
  const landings: Iterable<Vec3> = {
    [Symbol.iterator]() {
      settled ??= (feet ? dropSpots(feet) : []).flatMap((cell) => {
        const landed = settleCell(cell, 1, minY, (x, y, z) => shadow.occupied([x, y, z]));
        return landed && reachable(landed) ? [landed] : [];
      });
      return settled.values();
    },
  };
  const partTargets = without(landings, keepClear);
  // What is to be laid out of the way, which may be nothing where `gone` was all of it.
  const cleared = inWay
    .map(({ items }) => items.filter(({ item }) => item.uid !== gone?.uid))
    .filter((items) => items.length > 0);
  // Loads plan first, so their lack of room must not mask the part's absent ground.
  if ((part || cleared.length > 0) && partTargets[Symbol.iterator]().next().done) {
    return 'noGround';
  }
  const resting = pilesOver(inventory, boxes).filter((pile) => !inWay.includes(pile));
  return resettlePiles(context, shadow, resting, {
    gone,
    fallTargets: (from) =>
      columnTargets(shadow, from).length > 0 ? without(spreadFrom(shadow, [from as Vec3]), keepClear) : partTargets,
    loose: [
      ...cleared.map((items) => ({ items, targets: partTargets })),
      ...(part ? [{ items: [{ item: part, x: 0, y: 0, rotated: false }], targets: partTargets }] : []),
    ],
  });
};

/**
 * Why a piece must stay for what is on it: a body standing on it always holds it, and with `settles` false, so does
 * a piece or pile resting on it. Lifting lets those settle; removal refuses them, so it never floats or strands
 * anything (`packages/deadvox/DESIGN.md`, "Edits persist").
 */
const supportRefusal = (mover: FurnitureContext, entity: BlockEntity, settles: boolean): string | undefined => {
  const { inventory } = mover;
  const messages = messagesOf(inventory);
  const top = topLayer(entity.pos, entity.size);
  const topSize: Vec3 = [entity.size[0], 1, entity.size[2]];
  const body = bodyObstruction(mover, top[0]!, topSize, 'support');
  if (body) {
    return body;
  }
  if (settles) {
    return undefined;
  }
  const pieceOn = top.some((cell) => {
    const piece = inventory.entities.filling(cell[0], cell[1], cell[2]);
    return piece !== undefined && piece !== entity;
  });
  return pieceOn || pilesOver(inventory, [entity]).length > 0 ? messages.holdsUp : undefined;
};

/** Why a standing piece can't be taken out of the world now: what is on it, in it or in its doorway. */
export const removalRefusal = (mover: FurnitureMover, entity: BlockEntity): string | undefined =>
  supportRefusal(mover, entity, false) ?? mover.inventory.entities.removalRefusal(entity);

/**
 * Takes a standing piece out of the world; returns why not, leaving everything as it was. The caller cancels the
 * work that names it first.
 */
export const removeFurniture = (mover: FurnitureMover, entity: BlockEntity): string | undefined => {
  mover.inventory.settleStanding();
  const refusal = removalRefusal(mover, entity);
  if (refusal) {
    return refusal;
  }
  if (!mover.inventory.releaseSupports({ kind: 'piece', uid: entity.uid })) {
    return messagesOf(mover.inventory).noRoom;
  }
  beforeRelocating(mover, [entity]);
  mover.inventory.entities.remove(entity);
  return undefined;
};

/**
 * A ruined piece's debris, in stacks no larger than each item stacks. These are stand-ins that only size the drop;
 * `ruinFurniture` makes the real items once everything is known to fit, so a refused ruin creates none.
 */
const dropStandIns = (inventory: Inventory, yields: readonly { item: string; count: number }[]): Placed[] =>
  yields.flatMap(({ item, count }) => {
    const stack = inventory.registry.items.get(item)?.stack ?? 1;
    return Array.from({ length: Math.ceil(count / stack) }, (_, at) => ({
      item: { uid: 0, type: item, count: Math.min(stack, count - at * stack), condition: 1 },
      x: 0,
      y: 0,
      rotated: false,
    }));
  });

/**
 * A stockpile's stacks leave it at their carried size, as a drop from it does, so ground piles never hold a stack the
 * inventory refuses. Each extra part is planned as its own placement and split off its source at commit.
 */
const carriedContents = (
  inventory: Inventory,
  piece: BlockEntity,
  splits: Map<Placed, { source: Placed; count: number }>,
): Placed[] => {
  const contents = piece.pockets?.flat() ?? [];
  if (inventory.entities.defOf(piece).container?.stockpile !== true) {
    return contents;
  }
  return contents.flatMap((placed) => {
    const limit = itemStackLimit(inventory.registry.items.get(placed.item.type)!);
    if (placed.item.count <= limit) {
      return [placed];
    }
    const head: Placed = { ...placed, item: { ...placed.item, count: limit } };
    const parts = Array.from({ length: Math.ceil(placed.item.count / limit) - 1 }, (_, at): Placed => {
      const count = Math.min(limit, placed.item.count - (at + 1) * limit);
      const part: Placed = { item: { ...placed.item, uid: 0, count }, x: 0, y: 0, rotated: false };
      splits.set(part, { source: head, count });
      return part;
    });
    return [head, ...parts];
  });
};

/** Refuse before owner writes when drops have no room, because destruction must conserve supplies. */
export const ruinFurniture = (mover: FurnitureMover, entity: BlockEntity): BlockEntity[] | undefined => {
  mover.inventory.settleStanding();
  const plan = planRuin(mover, [entity]);
  return plan && commitRuin(mover, plan);
};

const cellOrder = (a: Readonly<Vec3>, b: Readonly<Vec3>): number => a[1] - b[1] || a[0] - b[0] || a[2] - b[2];

const ruinOrder = (a: BlockEntity, b: BlockEntity): number => cellOrder(a.pos, b.pos);

export interface RuinDrop {
  readonly pos: Vec3;
  readonly yields: readonly { item: string; count: number }[];
}

export interface RuinPlan {
  readonly destroyed: readonly number[];
  readonly falls: readonly { uid: number; y: number }[];
  readonly moves: readonly PileMove[];
  readonly standIns: ReadonlySet<Placed>;
  readonly dropped: ReadonlySet<Placed>;
  /** Parts split off a dropped stockpile stack at commit, each naming the placement of the stack it leaves. */
  readonly splits: ReadonlyMap<Placed, { source: Placed; count: number }>;
  /** The cable ends that go with the destroyed pieces. */
  readonly release: EndpointRelease;
}

/**
 * The inputs a ruined piece's job escrowed fall with what it held, so ruin conserves them; the job itself goes with
 * the piece, which keeps its record for the caller to cancel the action naming it.
 */
const jobInputs = (piece: BlockEntity): Placed[] =>
  (piece.work?.work?.components ?? []).map((item) => ({ item, x: 0, y: 0, rotated: false }));

/** The cables a departing piece owns in a release fall with it, whole (`BlockEntities.planRelease`). */
const releasedCables = (release: EndpointRelease, piece: BlockEntity): Placed[] =>
  release.drops.filter(({ owner }) => owner === piece.uid).map(({ item }) => ({ item, x: 0, y: 0, rotated: false }));

/**
 * The parts a ruined housing holds fall with it, in slot order. A fitted or changed part is its real item; an untouched
 * slot's baseline part is a stand-in until the ruin is admitted, so a refused ruin materialises none.
 */
const housedParts = (inventory: Inventory, piece: BlockEntity, standIns: Set<Placed>): Placed[] =>
  inventory.entities.housingView(piece).flatMap(({ slot, part }) => {
    if (!part) {
      return [];
    }
    const stored = piece.housing?.find((entry) => entry.slot === slot)?.item;
    const placed = {
      item: stored ?? { uid: 0, type: part.type, count: 1, condition: part.condition },
      x: 0,
      y: 0,
      rotated: false,
    };
    if (!stored) {
      standIns.add(placed);
    }
    return [placed];
  });

/** All roots, their dependants and affected piles reserve against one final shadow and one pile ledger. */
export const planRuin = (
  mover: FurnitureMover,
  roots: readonly BlockEntity[],
  affectedPiles: readonly Pile[] = [],
  {
    drops = [],
    supportLosses = [],
    burying,
  }: {
    drops?: readonly RuinDrop[];
    supportLosses?: readonly FaceSupportLoss[];
    /** Cells whose piles stay, to be buried by what falls, and need no room elsewhere. */
    burying?: readonly Readonly<Vec3>[];
  } = {},
): RuinPlan | undefined => {
  const { inventory } = mover;
  const shadow = new Shadow(mover.terrainSolid, inventory.entities, mover.readBox, mover.minY);
  const ordered = [...new Set(roots)].sort(ruinOrder);
  const { falls, ruined } = settle(mover, shadow, ordered, { ruin: true }) as Settled;
  const destroyed = [...ordered, ...ruined];
  const release = inventory.entities.planRelease(new Set(destroyed));
  const losses = [...supportLosses, ...destroyed.map(({ uid }): FaceSupportLoss => ({ kind: 'piece', uid }))];
  const mounted = [...new Set(losses.flatMap((loss) => inventory.mountsOn(loss)))];
  for (const loss of supportLosses) {
    if (loss.kind === 'piece') {
      const piece = inventory.entities.byUid(loss.uid);
      if (piece) {
        shadow.fill(piece, piece.pos, false);
      }
    }
  }
  const standIns = new Set<Placed>();
  const splits = new Map<Placed, { source: Placed; count: number }>();
  const loose = [
    ...destroyed.map((piece) => ({
      contents: [
        ...carriedContents(inventory, piece, splits),
        ...housedParts(inventory, piece, standIns),
        ...jobInputs(piece),
        ...releasedCables(release, piece),
      ],
      yields: inventory.entities.defOf(piece).ruin?.debris ?? [],
      cells: footprint(piece.pos, piece.size),
    })),
    ...drops.map(({ pos, yields }) => ({ contents: [], yields, cells: [pos] })),
    ...mounted.map(({ item, anchor }) => {
      const at = inventory.resolveFace(anchor);
      if (!at) {
        throw new Error('Missing support before admitted loss');
      }
      const cell = at.point.map((value, axis) => Math.floor(value + at.normal[axis]! * 1e-6)) as Vec3;
      return { contents: [{ item, x: 0, y: 0, rotated: false }], yields: [], cells: [cell] };
    }),
  ].map(({ contents, yields, cells }) => {
    const debris = dropStandIns(inventory, yields);
    for (const placed of debris) {
      standIns.add(placed);
    }
    return { items: [...contents, ...debris], targets: spreadFrom(shadow, cells) };
  });
  const dropped = new Set(loose.flatMap(({ items }) => items));
  if ([...dropped].some(({ item }) => !couldFit(inventory.registry, PILE_GRID, item))) {
    return undefined;
  }
  const left = [...destroyed, ...falls.map((fall) => fall.entity)].map(({ pos, size }) => ({ pos, size }));
  const landed = falls.map(({ entity: fallen, y }) => ({
    pos: [fallen.pos[0], y, fallen.pos[2]] as Vec3,
    size: fallen.size,
  }));
  const piles = [...new Set([...affectedPiles, ...pilesOver(inventory, [...left, ...landed])])]
    .filter(({ pos }) => !burying?.some((cell) => cell.every((value, axis) => value === pos[axis])))
    .sort((a, b) => cellOrder(a.pos, b.pos));
  const moves = resettlePiles(mover, shadow, piles, { loose });
  if (!moves) {
    return undefined;
  }
  return {
    destroyed: destroyed.map(({ uid }) => uid),
    falls: falls.map(({ entity, y }) => ({ uid: entity.uid, y })),
    moves,
    standIns,
    dropped,
    splits,
    release,
  };
};

const admittedItem = (inventory: Inventory, uid: number): Item => {
  const item = inventory.itemByUid(uid);
  if (!item) {
    throw new Error(`Missing admitted ruin item ${uid}`);
  }
  return item;
};

/** The live placement a planned one stands for: a split part, a made stand-in, a dropped item or a piled one. */
const resolveRuinPlacement = (
  inventory: Inventory,
  plan: RuinPlan,
  piled: ReadonlyMap<number, Placed>,
  placed: Placed,
): Placed => {
  const split = plan.splits.get(placed);
  if (split) {
    return { ...placed, item: inventory.factory.split(admittedItem(inventory, split.source.item.uid), split.count) };
  }
  if (plan.standIns.has(placed)) {
    return { ...placed, item: inventory.create(placed.item.type, placed.item.count, placed.item.condition) };
  }
  if (plan.dropped.has(placed)) {
    return { ...placed, item: admittedItem(inventory, placed.item.uid) };
  }
  const inPile = piled.get(placed.item.uid);
  if (!inPile) {
    throw new Error(`Missing admitted piled item ${placed.item.uid}`);
  }
  return inPile;
};

/** Applies a release; a lead whose piece goes is pulled out with its snap. */
export const releaseEndpoints = (inventory: Inventory, release: EndpointRelease): void => {
  const { entities } = inventory;
  const leadPiece = release.leadPiece === undefined ? undefined : entities.byUid(release.leadPiece);
  const lead = leadPiece?.lead;
  entities.commitRelease(release);
  if (leadPiece && lead) {
    entities.emitCable('snap', leadPiece, lead.socket, inventory.itemByUid(lead.itemUid)!);
  }
};

/** Apply only an admitted plan, resolving private owner references after supply publication. */
export const commitRuin = (mover: FurnitureMover, plan: RuinPlan): BlockEntity[] => {
  const { inventory } = mover;
  const entity = (uid: number): BlockEntity => {
    const piece = inventory.entities.byUid(uid);
    if (!piece) {
      throw new Error(`Missing admitted ruin entity ${uid}`);
    }
    return piece;
  };
  const destroyed = plan.destroyed.map(entity);
  const falls = plan.falls.map(({ uid, y }) => ({ entity: entity(uid), y }));
  const piled = new Map([...inventory.piles.values()].flatMap(({ items }) => items.map((p) => [p.item.uid, p])));
  const moves = plan.moves.map((move) => ({
    ...move,
    placed: resolveRuinPlacement(inventory, plan, piled, move.placed),
    loose: plan.dropped.has(move.placed),
  }));
  for (const { placed, loose } of moves) {
    if (loose) {
      inventory.detachMounted(placed.item);
    }
  }
  beforeRelocating(mover, [...destroyed, ...falls.map((fall) => fall.entity)]);
  releaseEndpoints(inventory, plan.release);
  for (const piece of destroyed) {
    inventory.entities.destroy(piece);
  }
  for (const { entity: fallen, y } of falls) {
    crushFall(mover, fallen, y);
    inventory.entities.drop(fallen, y);
  }
  shiftSettledPiles(
    inventory,
    moves.filter(({ loose }) => !loose),
  );
  inventory.landLoose(moves.filter(({ loose }) => loose));
  return destroyed;
};

export const releaseFaceSupports = (mover: FurnitureMover, loss: FaceSupportLoss): boolean => {
  if (mover.inventory.mountsOn(loss).length === 0) {
    return true;
  }
  mover.inventory.settlePower();
  mover.inventory.settleProcesses();
  const plan = planRuin(mover, [], [], { supportLosses: [loss] });
  if (!plan) {
    return false;
  }
  commitRuin(mover, plan);
  return true;
};

/** Why this piece can't be taken up as it stands, before anything is worked out about what would settle. */
const liftCheck = (mover: FurnitureMover, entity: BlockEntity, floorLocked: boolean): string | undefined => {
  const { inventory } = mover;
  const messages = messagesOf(inventory);
  const refusal =
    inventory.entities.firingRefusal(entity) ??
    inventory.entities.liftRefusal(entity) ??
    (floorLocked
      ? slideRefusal(mover, entity)
      : (inventory.entities.useRefusal(entity) ?? movableRefusal(inventory, entity)));
  if (refusal) {
    return refusal;
  }
  if (!inventory.canReachEntity(entity)) {
    return messages.outOfReach;
  }
  if (floorLocked && !footprint(entity.pos, entity.size).every(([x, y, z]) => mover.terrainSolid(x, y - 1, z))) {
    return messages.floorOnly;
  }
  const handsRefusal = inventory.liftRefusal();
  if (handsRefusal) {
    return handsRefusal;
  }
  if (mover.stamina < furnitureMoveStamina(inventory, entity, floorLocked ? 'drag' : 'lift')) {
    return messages.tired;
  }
  return supportRefusal(mover, entity, true);
};

/**
 * Lifts a piece into both hands, letting what stood on it settle; returns why not,
 * leaving everything as it was. The caller charges the stamina.
 */
export const liftFurniture = (
  mover: FurnitureMover,
  entity: BlockEntity,
  floorLocked = false,
  /** Asked once every check has passed, with the piece still standing: why the hands can't go through with it. */
  admitted?: () => string | undefined,
): string | undefined => {
  const { inventory } = mover;
  const messages = messagesOf(inventory);
  inventory.settleStanding();
  const blocked = liftCheck(mover, entity, floorLocked);
  if (blocked) {
    return blocked;
  }
  const shadow = new Shadow(mover.terrainSolid, inventory.entities);
  const settled = settle(mover, shadow, entity);
  if (typeof settled === 'string') {
    return settled;
  }
  const { falls } = settled;
  const left = [entity, ...falls.map((fall) => fall.entity)].map(({ pos, size }) => ({ pos, size }));
  const landed = falls.map(({ entity: fallen, y }) => ({
    pos: [fallen.pos[0], y, fallen.pos[2]] as Vec3,
    size: fallen.size,
  }));
  const moves = resettlePiles(mover, shadow, pilesOver(inventory, [...left, ...landed]));
  if (!moves) {
    return messages.nowhereToLand;
  }
  const stopped = admitted?.();
  if (stopped) {
    return stopped;
  }
  beforeRelocating(mover, [entity, ...falls.map((fall) => fall.entity)]);
  inventory.entities.lift(entity, floorLocked);
  for (const { entity: fallen, y } of falls) {
    crushFall(mover, fallen, y);
    inventory.entities.drop(fallen, y);
  }
  shiftSettledPiles(inventory, moves);
  return undefined;
};

export type FurnitureSlideWay = 'push';

/** A piece too heavy to lift drags along the floor instead. */
export const slidableFurniture = (inventory: Inventory, entity: BlockEntity): boolean =>
  !(fastenedKind(inventory, entity) || liftsWhole(inventory, entity));

const slideRefusal = (mover: FurnitureMover, entity: BlockEntity): string | undefined => {
  const { inventory } = mover;
  const messages = messagesOf(inventory);
  const refusal = inventory.entities.firingRefusal(entity) ?? inventory.entities.useRefusal(entity);
  if (refusal) {
    return refusal;
  }
  if (fastened(inventory, entity)) {
    return messages.fastened;
  }
  if (liftsWhole(inventory, entity)) {
    return messages.carryInstead;
  }
  if (entity.carried || !inventory.canReachEntity(entity)) {
    return messages.outOfReach;
  }
  if (mover.stamina < furnitureMoveStamina(inventory, entity, 'drag')) {
    return messages.slideTired;
  }
  return supportRefusal(mover, entity, true);
};

const floorState = (
  mover: FurnitureContext,
  pos: Readonly<Vec3>,
  size: Readonly<Vec3>,
): 'whole' | 'partial' | 'none' => {
  const floor = footprint(pos, size).map(([x, y, z]) => mover.terrainSolid(x, y - 1, z));
  if (floor.every(Boolean)) {
    return 'whole';
  }
  return floor.some(Boolean) ? 'partial' : 'none';
};

/** Plans before committing, so a refused floor step never disturbs the stack or its loose items. */
export const slideFurniture = (
  mover: FurnitureMover,
  entity: BlockEntity,
  way: FurnitureSlideWay,
  { commit = true, destination }: { commit?: boolean; destination?: Readonly<Vec3> } = {},
): string | undefined => {
  const { inventory } = mover;
  const messages = messagesOf(inventory);
  inventory.settleProcesses();
  const refusal = slideRefusal(mover, entity);
  if (refusal) {
    return refusal;
  }
  if (way !== 'push') {
    throw new Error('Invalid furniture slide');
  }
  const pos = slideDestination(mover.player, entity);
  if (destination && pos.some((value, axis) => value !== destination[axis])) {
    return messages.outOfReach;
  }
  if (commit) {
    inventory.settleStanding();
  }
  const context = spatialContext(mover);
  const plan = planFurnitureSlide(context, entity, [pos[0] - entity.pos[0], pos[2] - entity.pos[2]]);
  if (typeof plan === 'string') {
    return plan;
  }
  if (commit) {
    commitFurnitureSlide(context, plan);
  }
  return undefined;
};

interface FurnitureSlidePlan {
  entity: BlockEntity;
  pos: Vec3;
  falls: Fall[];
  moves: PileMove[];
}

/** @internal Shared spatial admission; a caller supplies all bodies, including its own source. */
export const planFurnitureSlide = (
  context: FurnitureSpace,
  entity: BlockEntity,
  direction: readonly [number, number],
): FurnitureSlidePlan | string => {
  const mover = { ...context, bodies: [...context.bodies] };
  const { inventory } = mover;
  const messages = messagesOf(inventory);
  if (!direction.every((axis) => Number.isInteger(axis)) || Math.abs(direction[0]) + Math.abs(direction[1]) > 1) {
    throw new Error('Invalid furniture slide direction');
  }
  const refusal =
    inventory.entities.firingRefusal(entity) ??
    inventory.entities.useRefusal(entity) ??
    (fastened(inventory, entity) ? messages.fastened : undefined) ??
    (entity.carried ? messages.outOfReach : undefined) ??
    supportRefusal(mover, entity, true);
  if (refusal) {
    return refusal;
  }
  const pos: Vec3 = [entity.pos[0] + direction[0], entity.pos[1], entity.pos[2] + direction[1]];
  const shadow = new Shadow(mover.terrainSolid, inventory.entities);
  shadow.fill(entity, entity.pos, false);
  if (!shadow.free(pos, entity.size)) {
    return messages.taken;
  }
  if (floorState(mover, entity.pos, entity.size) !== 'whole') {
    return messages.floorOnly;
  }
  const targetFloor = floorState(mover, pos, entity.size);
  if (targetFloor === 'partial') {
    return messages.floorOnly;
  }
  if (targetFloor === 'whole') {
    const standing = standRefusal(mover, shadow, pos, entity);
    if (standing) {
      return standing;
    }
  }
  const settled = settle(mover, shadow, entity, { movedTo: pos, falling: targetFloor === 'none' });
  if (typeof settled === 'string') {
    return settled;
  }
  const { falls } = settled;
  const boxes = [
    entity,
    { pos, size: entity.size },
    ...falls.flatMap(({ entity: fallen, y }) => [
      fallen,
      { pos: (fallen === entity ? [pos[0], y, pos[2]] : [fallen.pos[0], y, fallen.pos[2]]) as Vec3, size: fallen.size },
    ]),
  ];
  const moves = resettlePiles(mover, shadow, pilesOver(inventory, boxes));
  if (!moves) {
    return messages.nowhereToLand;
  }
  return { entity, pos, falls, moves };
};

/** @internal Commit only an immediately admitted spatial plan, through the existing owners. */
export const commitFurnitureSlide = (mover: FurnitureSpace, plan: FurnitureSlidePlan): void => {
  const { inventory } = mover;
  const { entity, pos, falls, moves } = plan;
  beforeRelocating(mover, [entity, ...falls.map((fall) => fall.entity)]);
  inventory.entities.slide(entity, pos);
  for (const { entity: fallen, y } of falls) {
    crushFall(mover, fallen, y);
    inventory.entities.drop(fallen, y);
  }
  shiftSettledPiles(inventory, moves);
};

/**
 * A direct blow's shove, read apart from its damage: a free piece moves one cell away from its striker when the blow's
 * whole impulse over the piece's mass, with what it holds, reaches the content's minimum speed
 * (`packages/deadvox/DESIGN.md`, "A blow shoves"). Whether it moved.
 */
export const shoveFurniture = (
  mover: FurnitureMover,
  entity: BlockEntity,
  blow: Blow,
  striker: Pick<Body, 'pos'>,
): boolean => {
  const { inventory } = mover;
  // A finished batch weighs what it made, and no longer holds the piece where it is.
  inventory.settleProcesses();
  const massKg = inventory.entities.massKg(entity);
  const { minimumSpeedMetresPerSimSecond } = reachTuning(inventory.registry).furnitureMove.shove;
  if (!(massKg !== undefined && massKg > 0 && blow.strength / massKg >= minimumSpeedMetresPerSimSecond)) {
    return false;
  }
  const pos = slideDestination(striker, entity);
  const direction: [number, number] = [pos[0] - entity.pos[0], pos[2] - entity.pos[2]];
  if (direction[0] === 0 && direction[1] === 0) {
    return false;
  }
  inventory.settleStanding();
  const context = spatialContext(mover);
  const plan = planFurnitureSlide(context, entity, direction);
  if (typeof plan === 'string') {
    return false;
  }
  commitFurnitureSlide(context, plan);
  return true;
};

export const slideDestination = (source: Pick<Body, 'pos'>, entity: BlockEntity): Vec3 => {
  const dx = entity.pos[0] + entity.size[0] / 2 - source.pos[0];
  const dz = entity.pos[2] + entity.size[2] / 2 - source.pos[2];
  return [
    entity.pos[0] + (Math.abs(dx) >= Math.abs(dz) ? Math.sign(dx) : 0),
    entity.pos[1],
    entity.pos[2] + (Math.abs(dx) < Math.abs(dz) ? Math.sign(dz) : 0),
  ];
};

/** The lowest corner a carried piece would stand at when put down at an aimed cell, before it settles. */
const placementBase = (entity: BlockEntity, aimed: Readonly<Vec3>): Vec3 => [
  aimed[0] - Math.floor(entity.size[0] / 2),
  aimed[1],
  aimed[2] - Math.floor(entity.size[2] / 2),
];

/** Where the carried piece would stand if put down at an aimed cell, or why it can't be. */
export const placement = (
  mover: FurnitureMover,
  aimed: Readonly<Vec3>,
  skipTargetReach = false,
): { pos: Vec3 } | { refusal: string } => {
  const { inventory } = mover;
  const messages = messagesOf(inventory);
  const entity = inventory.entities.carrying();
  if (!entity) {
    throw new Error('Not carrying a block entity');
  }
  const target: Vec3 = [aimed[0], entity.floorLocked ? entity.pos[1] : aimed[1], aimed[2]];
  if (!(skipTargetReach || inventory.canReach(target))) {
    return { refusal: messages.outOfReach };
  }
  const shadow = new Shadow(mover.terrainSolid, inventory.entities);
  const base = placementBase(entity, target);
  if (entity.floorLocked && !footprint(base, entity.size).every(([x, y, z]) => mover.terrainSolid(x, y - 1, z))) {
    return { refusal: messages.floorOnly };
  }
  if (!shadow.free(base, entity.size)) {
    return { refusal: messages.taken };
  }
  const landingY = entity.floorLocked ? entity.pos[1] : shadow.landing(base, entity.size);
  if (landingY === undefined) {
    return { refusal: messages.noRoom };
  }
  const pos: Vec3 = [base[0], landingY, base[2]];
  const refusal = standRefusal(mover, shadow, pos, entity);
  return refusal ? { refusal } : { pos };
};

type Placement = ReturnType<typeof placement>;

/** Validates the held floor position with the reach rule shared by hold, set-down and cancellation. */
export const floorLockedPlacement = (mover: FurnitureMover): Placement => {
  const entity = mover.inventory.entities.carrying();
  if (!entity?.floorLocked) {
    throw new Error('Not carrying a floor-locked block entity');
  }
  if (!mover.inventory.canReachEntity(entity)) {
    return { refusal: messagesOf(mover.inventory).outOfReach };
  }
  return placement(
    mover,
    [entity.pos[0] + Math.floor(entity.size[0] / 2), entity.pos[1], entity.pos[2] + Math.floor(entity.size[2] / 2)],
    true,
  );
};

const positioned = (result: Placement | undefined): result is { pos: Vec3 } => result !== undefined && 'pos' in result;

/** The next floor cell a drag may enter; diagonal corners need both adjoining cells clear. */
export const advanceFloorLockedPlacement = (mover: FurnitureMover, aimed: Readonly<Vec3>): Placement => {
  const entity = mover.inventory.entities.carrying();
  if (!entity?.floorLocked) {
    return placement(mover, aimed);
  }
  const target = placementBase(entity, [aimed[0], entity.pos[1], aimed[2]]);
  const dx = Math.sign(target[0] - entity.pos[0]);
  const dz = Math.sign(target[2] - entity.pos[2]);
  const candidate = (x: number, z: number) =>
    placement(mover, [x + Math.floor(entity.size[0] / 2), entity.pos[1], z + Math.floor(entity.size[2] / 2)]);
  const xStep = dx === 0 ? undefined : candidate(entity.pos[0] + dx, entity.pos[2]);
  const zStep = dz === 0 ? undefined : candidate(entity.pos[0], entity.pos[2] + dz);
  if (xStep && zStep) {
    const diagonal = candidate(entity.pos[0] + dx, entity.pos[2] + dz);
    if (positioned(xStep) && positioned(zStep) && positioned(diagonal)) {
      return diagonal;
    }
  }
  if (positioned(xStep)) {
    return xStep;
  }
  if (positioned(zStep)) {
    return zStep;
  }
  return { pos: [...entity.pos] };
};

const standRefusal = (mover: FurnitureContext, shadow: Shadow, pos: Vec3, piece: BlockEntity): string | undefined => {
  const { size } = piece;
  const { entities } = mover.inventory;
  const messages = messagesOf(mover.inventory);
  const body = bodyObstruction(mover, pos, size, 'stand');
  if (body) {
    return body;
  }
  const under = footprint(pos, size).map((cell) => shadow.occupant(below(cell)));
  const cover = entities.defOf(piece).cover === true;
  if (under.some((entity) => entity && entities.defOf(entity).door?.hatch && (!cover || entity.open))) {
    return messages.coversHatch;
  }
  const cells = new Set(boxCells(pos, size).map(key));
  const onLadder = under.some((entity) => entity && entities.defOf(entity).climbable);
  // A ladder's approach is the cell beside it, so a ladder it could block stands within a cell of the box.
  const ladders = entities.near([pos[0] - 1, pos[1], pos[2] - 1], [pos[0] + size[0], pos[1], pos[2] + size[2]]);
  return onLadder || ladders.some((entity) => blocksApproach(mover.inventory, entity, cells))
    ? messages.blocksLadder
    : undefined;
};

/**
 * Whether cells fill the side a ladder faces, its authored approach. A climber may hold either face; only this one is
 * kept clear of furniture.
 */
const blocksApproach = (inventory: Inventory, entity: BlockEntity, cells: ReadonlySet<string>): boolean => {
  if (!inventory.entities.defOf(entity).climbable) {
    return false;
  }
  const [dx, dz] = ladderOutward(entity.facing);
  return boxCells(entity.pos, entity.size).some(([x, y, z]) => cells.has(key([x + dx, y, z + dz])));
};

/**
 * Stands the carried piece down at an aimed cell, shoving any pile there aside;
 * returns why not, leaving everything as it was.
 */
export const placeFurniture = (mover: FurnitureMover, aimed: Readonly<Vec3>): string | undefined => {
  const carried = mover.inventory.entities.carrying()!;
  return standCarried(mover, carried.floorLocked ? floorLockedPlacement(mover) : placement(mover, aimed));
};

/**
 * Stands a piece its dead carrier let go of at a cell, as a put-down would but past any reach, since no one is
 * reaching; returns why not, leaving everything as it was.
 */
export const releaseFurniture = (mover: FurnitureMover, cell: Readonly<Vec3>): string | undefined =>
  standCarried(mover, placement(mover, cell, true));

const standCarried = (mover: FurnitureMover, result: Placement): string | undefined => {
  if ('refusal' in result) {
    return result.refusal;
  }
  const { inventory } = mover;
  const entity = inventory.entities.carrying()!;
  const shadow = new Shadow(mover.terrainSolid, inventory.entities);
  shadow.fill(entity, result.pos, true);
  const moves = resettlePiles(mover, shadow, pilesOver(inventory, [{ pos: result.pos, size: [...entity.size] }]));
  if (!moves) {
    return messagesOf(inventory).noRoom;
  }
  inventory.settleFurnitureFood(entity);
  inventory.entities.place(entity, result.pos);
  shiftSettledPiles(inventory, moves);
  return undefined;
};

/** Turns the carried piece a quarter about the world vertical, clockwise seen from above; returns why not. */
export const turnCarried = (inventory: Inventory): string | undefined => {
  const entity = inventory.entities.carrying();
  if (!entity) {
    return messagesOf(inventory).emptyHands;
  }
  inventory.entities.orient(entity, turnPose(entity, 'y'));
  return undefined;
};

/** Tips the carried piece a quarter about the world x axis; returns why not. */
export const tipCarried = (inventory: Inventory): string | undefined => {
  const messages = messagesOf(inventory);
  const { entities } = inventory;
  const entity = entities.carrying();
  if (!entity) {
    return messages.emptyHands;
  }
  if (entities.defOf(entity).upright) {
    return messages.staysUpright;
  }
  entities.orient(entity, turnPose(entity, 'x'));
  return undefined;
};
