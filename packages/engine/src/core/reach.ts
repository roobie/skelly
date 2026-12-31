// Inventory proximity with a physical line to furniture, not gaze, bed quality or
// debug case collection. Units are explicit: positions are blocks; the admission limit is metres.

import type { ModelBox } from '@skelly/thing-core/schema';
import type { Actor } from './actorState.ts';
import type { BlockEntity } from './blockEntities.ts';
import { claimed } from './capabilities.ts';
import { supportFace } from './cargoSpace.ts';
import { dominantSide } from './character.ts';
import type { ClockSettings } from './clock.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { DeadBody } from './deadBody.ts';
import type { FacePosition } from './faceAnchor.ts';
import type { Inventory, Location, Pile } from './inventory.ts';
import type { Item } from './items.ts';
import { itemRoots, walkItemTree } from './itemTree.ts';
import type { Body } from './physics.ts';
import { settledEyeMetres } from './playerLookPose.ts';
import { PLAYER_STANCES, type PlayerStance } from './playerStance.ts';
import { playerTuning } from './playerTuning.ts';
import { type RayAt, raycast, type SolidAt } from './raycast.ts';
import type { InventoryTuningDef } from './schema.ts';
import { fillerBounds, vehicleFillers } from './vehicleFillers.ts';
import { shutAway, underRemoval } from './vehicleInstances.ts';
import { VehicleParts } from './vehicleParts.ts';
import { applyPose, invertPose, type RigidPose } from './vehiclePose.ts';

/** The reach distances, in metres; required core content guarantees the row. */
export const reachTuning = (registry: Registry): InventoryTuningDef => claimed(registry.inventory, 'player')!;

/**
 * The chest each stance holds above the feet: a fixed fraction of the eye the figure holds settled in that stance, so
 * the chest follows the stance poses the game's eye is posed from. Only the stance places it; look, lean and sights
 * move the posed eye but never the chest (`packages/deadvox/DESIGN.md`, "Crouching and lying prone").
 */
export const stanceChests = (registry: Registry): Readonly<Record<PlayerStance, number>> => {
  const { chestEyeFraction } = playerTuning(registry);
  const figure = claimed(registry.figures, 'player')!;
  return Object.fromEntries(
    PLAYER_STANCES.map((stance) => [stance, chestEyeFraction * settledEyeMetres(figure, registry.models, stance)]),
  ) as Record<PlayerStance, number>;
};

/** A standing body's chest above its feet, for a reacher with no body of its own. */
export const standingChestMetres = (registry: Registry): number => stanceChests(registry).standing;

export interface ReachPlayer {
  readonly inventory: Inventory;
  /** Unrounded physics feet, in blocks. A getter may follow the live body. */
  readonly position: Vec3;
  readonly blockSize: number;
  /**
   * The chest above the feet, in metres, where every reach starts (`stanceChests`). A session's follows its
   * stance and any stance change; a reacher with no body stands (`standingChestMetres`).
   */
  readonly chestHeightMetres: number;
  /** The session's clock; it turns handling seconds into the game seconds a craft plan states. */
  readonly clock: ClockSettings;
  /** Solid cells that stop an arm; absent is open ground. */
  readonly obstacles?: ReachObstacles;
}

interface ReachObstacles {
  /** Cells holding furniture defer to it: only a closed door blocks, so a table never hides the shelf behind it. */
  readonly isSolid: SolidAt;
  /** Where parked vehicles' convex pieces stop an arm, cell by cell; absent, none do. */
  readonly hulls?: RayAt | undefined;
  /** The same without one vehicle's own pieces, so a car's parts never hide themselves but another car still blocks; absent, `hulls`. */
  readonly hullsExcept?: (vehicleId: number) => RayAt;
  /** Changes on every block edit, so a cached snapshot follows broken and built walls. */
  readonly version: number;
}

export interface ReachEntry {
  readonly item: Item;
  readonly location: Location;
  /** Seconds to retrieve into a hand, before any destination handling. */
  readonly handlingTime: number;
}

export interface ReachVehicleContainer {
  readonly vehicleId: number;
  readonly fittingId: string;
  readonly item: Item;
}

export interface ReachSnapshot {
  readonly player: ReachPlayer;
  /** The chest every reach in the snapshot starts from (`reachOrigin`). */
  readonly origin: Vec3;
  readonly feet: Vec3;
  readonly entries: readonly ReachEntry[];
  readonly piles: readonly Pile[];
  /**
   * Pieces with pockets or power: unsearched furniture so callers can offer Search, never its contents, and every
   * powered piece, whose instruments and cables a caller may show on its entry.
   */
  readonly furniture: readonly BlockEntity[];
  readonly deadBodies: readonly DeadBody[];
  /** Searched actors that cannot resist, whose worn and carried things are entries as a searched body's are. */
  readonly downedActors: readonly { readonly id: number; readonly actor: Actor }[];
  /**
   * Fitted parts with a container on vehicles in reach, other than those closed away: their contents are entries, as
   * a bag's in a pile are, but the parts are not, since a fitted part never leaves by hand.
   */
  readonly vehicleContainers: readonly ReachVehicleContainer[];
  /** Furniture workstation components whose nearest box point is within the reach tuning. */
  readonly workstations: readonly {
    entity: BlockEntity;
    id: string;
    qualities: Readonly<Record<string, number>>;
    workFactorBonus: number;
  }[];
}

/** Horizontal pile-block middle, floor Y; distance from unrounded player feet. */
export const pileDistance = (position: Readonly<Vec3>, pile: Readonly<Vec3>, blockSize: number): number =>
  Math.hypot(pile[0] + 0.5 - position[0], pile[1] - position[1], pile[2] + 0.5 - position[2]) * blockSize;

type ReachGeometry = Pick<ReachPlayer, 'inventory' | 'position' | 'blockSize' | 'obstacles' | 'chestHeightMetres'>;

/** The chest over the feet, in blocks: every reach starts here, so a lowered body reaches from low down. */
export const reachOrigin = (player: ReachGeometry): Vec3 => [
  player.position[0],
  player.position[1] + player.chestHeightMetres / player.blockSize,
  player.position[2],
];

/** Chest to nearest point of the whole furniture box, not its anchor/centre. */
export const furnitureDistance = (player: ReachPlayer, entity: BlockEntity): number =>
  player.inventory.entities.distance(entity, reachOrigin(player)) * player.blockSize;

export type Box = readonly [low: Readonly<Vec3>, high: Readonly<Vec3>];
type BodyBox = Pick<Body, 'pos' | 'halfWidth' | 'height'>;

/** A body's box: centred on its feet across, rising from them by its height. */
export const bodyBox = (body: BodyBox): Box => [
  [body.pos[0] - body.halfWidth, body.pos[1], body.pos[2] - body.halfWidth],
  [body.pos[0] + body.halfWidth, body.pos[1] + body.height, body.pos[2] + body.halfWidth],
];

/** Chest to nearest point of a body's box, as for furniture. */
export const bodyDistance = (player: ReachPlayer, body: BodyBox): number => {
  const chest = reachOrigin(player);
  const [low, high] = bodyBox(body);
  const gaps = chest.map((value, axis) => value - Math.min(Math.max(value, low[axis]!), high[axis]!));
  return Math.hypot(...gaps) * player.blockSize;
};

// Stop just short of the face: a line that ends inside the box crosses the cell beside it
// whenever the player stands off the face, refusing a door or a wall-row shelf in plain view.
const FACE_GAP_BLOCKS = 1e-3;

/** Whether the chest's straight line to a point is clear; the furniture being reached never blocks its own line. */
const armReaches = (
  player: ReachGeometry,
  obstacles: ReachObstacles,
  target: BlockEntity | undefined,
  point: Vec3,
): boolean => {
  const { entities } = player.inventory;
  const chest = reachOrigin(player);
  const blocked: RayAt = (x, y, z) => {
    const occupant = entities.at(x, y, z);
    const cell = occupant
      ? occupant.uid !== target?.uid && Boolean(entities.defOf(occupant).door) && entities.blocks(occupant)
      : obstacles.isSolid(x, y, z);
    return cell || (obstacles.hulls?.(x, y, z) ?? false);
  };
  const offset = point.map((value, axis) => value - chest[axis]!) as Vec3;
  const length = Math.hypot(...offset);
  if (length === 0) {
    return true;
  }
  const direction = offset.map((value) => value / length) as Vec3;
  return raycast(chest, direction, length, blocked) === undefined;
};

const clearLine = (
  player: ReachGeometry,
  obstacles: ReachObstacles,
  [low, high]: Box,
  target?: BlockEntity,
): boolean => {
  const chest = reachOrigin(player);
  const reaches = (point: Vec3): boolean => armReaches(player, obstacles, target, point);
  // The face nearest the chest on each axis the chest lies outside of.
  const faceTargets = chest.flatMap((value, axis) => {
    if (value >= low[axis]! && value <= high[axis]!) {
      return [];
    }
    const plane = value < low[axis]! ? low[axis]! - FACE_GAP_BLOCKS : high[axis]! + FACE_GAP_BLOCKS;
    const point = chest.map((other, otherAxis) =>
      otherAxis === axis
        ? plane
        : Math.min(Math.max(other, low[otherAxis]! + FACE_GAP_BLOCKS), high[otherAxis]! - FACE_GAP_BLOCKS),
    ) as Vec3;
    return [point];
  });
  return faceTargets.length === 0 || faceTargets.some(reaches);
};

const lineInReach = (player: ReachGeometry, box: Box, target?: BlockEntity): boolean =>
  player.obstacles === undefined || clearLine(player, player.obstacles, box, target);

/**
 * The pieces in the columns within the reach limit of the chest; `furnitureInReach` still decides each. A box's high
 * face lies one past its last cell, so the low end reaches a cell further.
 */
const piecesInReach = (player: ReachPlayer): BlockEntity[] => {
  const chest = reachOrigin(player);
  const limit = reachTuning(player.inventory.registry).reachMetres / player.blockSize;
  return player.inventory.entities.near(
    chest.map((value) => value - limit - 1) as Vec3,
    chest.map((value) => value + limit) as Vec3,
  );
};

const furnitureInReach = (player: ReachPlayer, entity: BlockEntity): boolean =>
  furnitureDistance(player, entity) <= reachTuning(player.inventory.registry).reachMetres &&
  lineInReach(player, [entity.pos, entity.pos.map((value, axis) => value + entity.size[axis]!) as Vec3], entity);

export const pileInReach = (player: ReachGeometry, position: Readonly<Vec3>): boolean =>
  pileDistance(player.position, position, player.blockSize) <= reachTuning(player.inventory.registry).reachMetres &&
  lineInReach(player, [position, position.map((value) => value + 1) as Vec3]);

const cellDistance = (player: ReachGeometry, cell: Readonly<Vec3>): number => {
  const chest = reachOrigin(player);
  const gaps = chest.map((value, axis) => value - Math.min(Math.max(value, cell[axis]!), cell[axis]! + 1));
  return Math.hypot(...gaps) * player.blockSize;
};

/** Chest to the nearest point of a terrain cell's box, along a clear line, as furniture is reached. */
const cellInReach = (player: ReachGeometry, cell: Readonly<Vec3>): boolean =>
  cellDistance(player, cell) <= reachTuning(player.inventory.registry).reachMetres &&
  lineInReach(player, [cell, cell.map((value) => value + 1) as Vec3]);

/**
 * A mounted point is reached from its face's own side along a clear line, so a cell reachable from one side never lets
 * an arm put a charge on, or take one off, the far side of its wall. The face's own piece never blocks the line.
 */
const facePointInReach = (player: ReachGeometry, { point, normal, piece }: FacePosition): boolean => {
  const chest = reachOrigin(player);
  // A chest level with the face plane, as against the wall it stands flush with, is on its side.
  if (chest.reduce((sum, value, axis) => sum + (value - point[axis]!) * normal[axis]!, 0) < 0) {
    return false;
  }
  const off = point.map((value, axis) => value + normal[axis]! * FACE_GAP_BLOCKS) as Vec3;
  return player.obstacles === undefined || armReaches(player, player.obstacles, piece, off);
};

/**
 * Chest to the nearest point of a vehicle's occupied part boxes (world metres), as furniture is measured: a car is
 * reached at the part beside the player, never at its origin, so whatever F can pick on it is also in reach.
 * Distance only; `vehicleInReach` adds the line.
 */
export const vehicleDistance = (player: ReachGeometry, boxes: readonly ModelBox[]): number =>
  Math.min(...boxes.map((box) => boxDistanceMetres(player, box)));

const boxDistanceMetres = (player: ReachGeometry, { min, max }: ModelBox): number => {
  const chest = reachOrigin(player).map((value) => value * player.blockSize);
  return Math.hypot(...chest.map((value, axis) => value - Math.min(Math.max(value, min[axis]!), max[axis]!)));
};

/**
 * Some one part box is both within the limit and along a clear line, as furniture is, so a wall can't be worked
 * through and a near part behind it can't borrow a far visible one. The line ignores this vehicle's own pieces (they
 * would hide every part it is reached at) but not another vehicle's.
 */
export const vehicleInReach = (player: ReachGeometry, vehicleId: number, boxes: readonly ModelBox[]): boolean => {
  const { obstacles } = player;
  const limit = reachTuning(player.inventory.registry).reachMetres;
  const blind = obstacles && {
    ...obstacles,
    hulls: obstacles.hullsExcept?.(vehicleId) ?? obstacles.hulls,
  };
  return boxes.some(
    (box) =>
      boxDistanceMetres(player, box) <= limit &&
      (blind === undefined ||
        clearLine(player, blind, [
          box.min.map((value) => value / player.blockSize) as Vec3,
          box.max.map((value) => value / player.blockSize) as Vec3,
        ])),
  );
};

/** `shut` when the line is in range and only the vehicle's own pieces stand across it. */
export type CargoReach = 'reached' | 'shut' | 'far';

/** How far over a floor, and in from its edges, it is aimed at, in metres. */
const CARGO_AIM_METRES = 0.05;
/** A forearm and hand: an arm goes over an edge this high above a floor, the chest under it or not. */
const FOREARM_METRES = 0.45;
const UP: Vec3 = [0, 1, 0];

/**
 * Where on a floor's face to aim, seen from above in its vehicle's frame: along each level axis the spot nearest the
 * chest, then both ends and the middle, in every combination, each moved onto the face. The nearest keeps a long floor
 * reached at the part beside the player and comes first; the rest look past a post or wall that hides it.
 */
const floorSpots = (faces: readonly ModelBox[], chest: Readonly<Vec3>): [x: number, z: number][] => {
  /** `value` held in from the ends of a span, or its middle where the span is too narrow to. */
  const within = (value: number, low: number, high: number): number =>
    high - low > 2 * CARGO_AIM_METRES
      ? Math.min(Math.max(value, low + CARGO_AIM_METRES), high - CARGO_AIM_METRES)
      : (low + high) / 2;
  const along = (axis: 0 | 2): number[] => {
    const low = Math.min(...faces.map(({ min }) => min[axis]));
    const high = Math.max(...faces.map(({ max }) => max[axis]));
    return [...new Set([chest[axis], low, (low + high) / 2, high].map((value) => within(value, low, high)))];
  };
  const onFace = (x: number, z: number): [number, number] => {
    const spots = faces.map(({ min, max }): [number, number] => [within(x, min[0], max[0]), within(z, min[2], max[2])]);
    const off = ([a, b]: [number, number]) => Math.hypot(a - x, b - z);
    return spots.reduce((best, spot) => (off(spot) < off(best) ? spot : best));
  };
  return along(0).flatMap((x) => along(2).map((z) => onFace(x, z)));
};

/**
 * Whether the cargo spaces on these floors are reached: some point over one is within the limit and along a line clear
 * of the world, other vehicles and this vehicle's own pieces as they stand. The one answer for a space's contents and
 * its fitting (`packages/deadvox/docs/vehicles.md`, "Reaching a cargo space").
 */
export const cargoAccess = (player: ReachGeometry, vehicleId: number, floorIds: readonly string[]): CargoReach => {
  const { obstacles, blockSize } = player;
  const parts = vehiclePartsOf(player);
  const chest = reachOrigin(player).map((value) => value * blockSize) as Vec3;
  const limit = reachTuning(player.inventory.registry).reachMetres;
  const outside = obstacles && { ...obstacles, hulls: obstacles.hullsExcept?.(vehicleId) ?? obstacles.hulls };
  const floors = parts
    .partsOf(vehicleId)
    .filter(({ fittingId }) => floorIds.includes(fittingId))
    .map(({ boxFrame, ownBoxes }) => {
      const face = supportFace(ownBoxes, 'load_floor');
      const own = applyPose(invertPose(boxFrame), chest);
      return { boxFrame, plane: face.plane, spots: floorSpots(face.boxes, own), over: own[1] > face.plane };
    });
  /** A point of a floor's own frame in world metres. */
  const inWorld = (boxFrame: RigidPose, point: Vec3): Vec3 => [...applyPose(boxFrame, point)];
  let shut = false;
  const reaches = (point: Vec3): boolean => {
    const offset = point.map((value, axis) => value - chest[axis]!) as Vec3;
    const length = Math.hypot(...offset);
    if (
      length > limit ||
      (outside && !armReaches(player, outside, undefined, point.map((value) => value / blockSize) as Vec3))
    ) {
      return false;
    }
    const direction = offset.map((value) => value / length) as Vec3;
    const hidden = length > 0 && parts.pieceAlong(vehicleId, chest, direction, length) !== undefined;
    shut ||= hidden;
    return !hidden;
  };
  /** A forearm over the floor, held under whatever of the build roofs that spot. */
  const raised = ({ boxFrame, plane }: (typeof floors)[number], [x, z]: [number, number]): Vec3 => {
    const low = inWorld(boxFrame, [x, plane + CARGO_AIM_METRES, z]);
    const roof = parts.pieceAlong(vehicleId, low, UP, FOREARM_METRES);
    return inWorld(boxFrame, [x, plane + Math.max(CARGO_AIM_METRES, roof ?? FOREARM_METRES), z]);
  };
  const reached =
    floors.some((floor) => floor.spots.some((spot) => reaches(raised(floor, spot)))) ||
    // From under a floor its own edge hides what lies just over it, so only a chest above it looks there.
    floors.some(
      ({ boxFrame, plane, spots, over }) =>
        over && spots.some(([x, z]) => reaches(inWorld(boxFrame, [x, plane + CARGO_AIM_METRES, z]))),
    );
  if (reached) {
    return 'reached';
  }
  return shut ? 'shut' : 'far';
};

/** A downed body is reached as furniture is: within the limit, along a clear line to its box. */
export const bodyInReach = (player: ReachPlayer, body: BodyBox): boolean =>
  bodyDistance(player, body) <= reachTuning(player.inventory.registry).reachMetres &&
  lineInReach(player, bodyBox(body));

/** The world's one projection of its vehicle parts, which every reach and pick reads. */
const vehiclePartsOf = ({ inventory, blockSize }: ReachGeometry): VehicleParts =>
  VehicleParts.of(inventory.registry, inventory.vehicles, blockSize);

/** One build judged by its parts where they stand, the policy the snapshot and the move validator share. */
const buildInReach = (player: ReachGeometry, vehicleId: number): boolean =>
  vehicleInReach(player, vehicleId, vehiclePartsOf(player).boxesOf(vehicleId));

/** One part of a build judged alone, so a seat is not reached by way of a nearer part. */
const partInReach = (player: ReachGeometry, vehicleId: number, fittingId: string): boolean =>
  vehicleInReach(
    player,
    vehicleId,
    vehiclePartsOf(player)
      .partsOf(vehicleId)
      .filter((part) => part.fittingId === fittingId)
      .flatMap(({ boxes }) => boxes),
  );

/** A fitted tank is reached at the cap that fills it, wherever on the build that is. */
const fillerInReach = (player: ReachGeometry, vehicleId: number, tankId: string): boolean => {
  const vehicle = player.inventory.vehicles.get(vehicleId);
  return (
    vehicle !== undefined &&
    vehicleFillers(player.inventory.registry, vehicle, vehiclePartsOf(player).partsOf(vehicleId))
      .filter((filler) => filler.tankId === tankId)
      .some((filler) => vehicleInReach(player, vehicleId, [fillerBounds(filler)]))
  );
};

/** Wire the existing move validator to this same live core policy. */
export const bindReach = (player: ReachPlayer): (() => ReachSnapshot) => {
  player.inventory.canReach = (position) => pileInReach(player, position);
  player.inventory.canReachEntity = (entity) => furnitureInReach(player, entity);
  player.inventory.canReachDeadBody = (body) =>
    bodyInReach(player, player.inventory.deadBodySearchBody(body, player.blockSize));
  player.inventory.canReachDownedActor = (actor) => bodyInReach(player, player.inventory.downedBodyProxy(actor));
  player.inventory.canReachCell = (cell) => cellInReach(player, cell);
  player.inventory.canReachFacePoint = (position) => facePointInReach(player, position);
  player.inventory.cellDistance = (cell) => cellDistance(player, cell);
  player.inventory.canReachVehicle = (vehicleId, fittingId) =>
    fittingId === undefined ? buildInReach(player, vehicleId) : partInReach(player, vehicleId, fittingId);
  player.inventory.canReachFiller = (vehicleId, tankId) => fillerInReach(player, vehicleId, tankId);
  player.inventory.cargoReach = (vehicleId, floorIds) => cargoAccess(player, vehicleId, floorIds);
  player.inventory.actorPosition = () => player.position;
  return () => reach(player);
};

/**
 * Reach is bounded, so only the builds whose bounds meet the box around its limit are measured; a build in reach has
 * a box within the limit of the chest, and so bounds that meet that box.
 */
const reachableVehicleContainers = (player: ReachPlayer): ReachVehicleContainer[] => {
  const { inventory, blockSize } = player;
  const parts = vehiclePartsOf(player);
  const chest = reachOrigin(player).map((value) => value * blockSize);
  const limit = reachTuning(inventory.registry).reachMetres;
  // A cargo space is aimed at over its floor, so a build reaching only that far below the limit still counts.
  const low: Vec3 = [chest[0]! - limit, chest[1]! - limit - FOREARM_METRES, chest[2]! - limit];
  return parts.near(low, chest.map((value) => value + limit) as Vec3).flatMap((vehicleId) => {
    const vehicle = inventory.vehicles.get(vehicleId)!;
    const holds = vehicle.fittings.filter(
      ({ id, item }) => item.pockets !== undefined && !shutAway(vehicle, id) && !underRemoval(vehicle, id),
    );
    // A cargo space answers for itself; every other hold goes by the build.
    const built = holds.some(({ item }) => !item.cargo) && buildInReach(player, vehicleId);
    return holds
      .filter(({ item, supportedBy }) =>
        item.cargo ? cargoAccess(player, vehicleId, supportedBy) === 'reached' : built,
      )
      .map(({ id, item }) => ({ vehicleId, fittingId: id, item }));
  });
};

interface Cached {
  inventoryVersion: number;
  entityVersion: number;
  /** Moves with every change of a build, a moving build's step among them, which carries it into reach or out. */
  vehicleRevision: number;
  obstacleVersion: number | undefined;
  blockSize: number;
  /** Piles are measured from the feet, not the chest, so the feet are a key of their own. */
  position: Vec3;
  snapshot: ReachSnapshot;
}
const snapshots = new WeakMap<ReachPlayer, Cached>();

/**
 * Derived accessible item tree. Cache keys cover feet and chest, scale, topology/search
 * and scalar state (Inventory.version). Options are derived afresh from it;
 * commands must revalidate against the live policy, not authorize from this view.
 */
export const reach = (player: ReachPlayer): ReachSnapshot => {
  const { inventory, position, blockSize } = player;
  const origin = reachOrigin(player);
  const previous = snapshots.get(player);
  if (
    previous &&
    previous.inventoryVersion === inventory.version &&
    previous.entityVersion === inventory.entities.version &&
    previous.vehicleRevision === inventory.vehicles.revision &&
    previous.obstacleVersion === player.obstacles?.version &&
    previous.blockSize === blockSize &&
    previous.position.every((value, axis) => value === position[axis]) &&
    previous.snapshot.origin.every((value, axis) => value === origin[axis])
  ) {
    return previous.snapshot;
  }
  const pileDistanceOf = (pile: Pile) => pileDistance(position, pile.pos, blockSize);
  const piles = [...inventory.piles.values()]
    .filter((pile) => pileInReach(player, pile.pos))
    .sort((a, b) => pileDistanceOf(a) - pileDistanceOf(b));
  const nearby = piecesInReach(player);
  const furniture = nearby
    .filter(
      (entity) =>
        (entity.pockets !== undefined || inventory.entities.defOf(entity).power !== undefined) &&
        furnitureInReach(player, entity),
    )
    .sort((a, b) => furnitureDistance(player, a) - furnitureDistance(player, b));
  const deadBodies = [...inventory.deadBodies.values()].filter((body) => inventory.canReachDeadBody(body));
  const downedActors = [...inventory.actorItems()].flatMap(([id]) => {
    const actor = inventory.searchedActor(id);
    return actor && inventory.canReachDownedActor(actor) ? [{ id, actor }] : [];
  });
  const vehicleContainers = reachableVehicleContainers(player);
  const entries: ReachEntry[] = [];
  const roots = itemRoots<Item, Pile, BlockEntity>({
    hands: inventory.hands,
    worn: inventory.worn,
    mounted: inventory.mounted.filter(({ anchor }) => inventory.canReachFace(anchor)),
    actors: downedActors.map(({ id, actor }) => [id, actor] as const),
    bodies: deadBodies.filter((body) => body.searched).map((body) => [body.id, body] as const),
    piles,
    entities: furniture.filter((entity) => entity.searched),
    vehicles: vehicleContainers.map(({ vehicleId, fittingId, item }) => [
      vehicleId,
      { origin: inventory.vehicles.get(vehicleId)!.origin, fittings: [{ id: fittingId, item }] },
    ]),
  });
  const shutInLoad = inventory.heldLoadContents();
  for (const { item, location } of walkItemTree(roots)) {
    if (
      shutInLoad.has(item) ||
      location.kind === 'vehicle' ||
      location.kind === 'work' ||
      location.kind === 'pieceWork' ||
      location.kind === 'vehicleWork' ||
      location.kind === 'slot' ||
      location.kind === 'housing' ||
      location.kind === 'cable' ||
      (location.kind === 'furniture' && location.entity.charging?.batteryUid === item.uid)
    ) {
      continue;
    }
    entries.push({
      item,
      location,
      handlingTime: inventory.handlingTime(item, location, { kind: 'hand', side: dominantSide(inventory.character) }),
    });
  }
  const workstations = nearby
    .filter((entity) => furnitureInReach(player, entity))
    .flatMap((entity) => {
      const station = inventory.entities.defOf(entity).workstation;
      return station ? [{ entity, ...station }] : [];
    })
    .sort(
      (a, b) =>
        furnitureDistance(player, a.entity) - furnitureDistance(player, b.entity) || a.entity.uid - b.entity.uid,
    );
  const snapshot: ReachSnapshot = {
    deadBodies,
    downedActors,
    player,
    origin,
    feet: [Math.floor(position[0]), Math.floor(position[1] + 0.01), Math.floor(position[2])],
    entries,
    piles,
    furniture,
    vehicleContainers,
    workstations,
  };
  snapshots.set(player, {
    inventoryVersion: inventory.version,
    entityVersion: inventory.entities.version,
    vehicleRevision: inventory.vehicles.revision,
    obstacleVersion: player.obstacles?.version,
    blockSize,
    position: [position[0], position[1], position[2]],
    snapshot,
  });
  return snapshot;
};
