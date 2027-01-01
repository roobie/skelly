// What the player holds and wears, the piles on the ground, and what's in furniture.
// Moves are planned first (does it fit, how long does it take) and applied when the
// handling time is up (handling.ts). `packages/deadvox/DESIGN.md`, "Items and inventory"; `packages/deadvox/DESIGN.md`, "Hands".

import { actionText } from './actionText.ts';
import type { Actor, ActorState } from './actorState.ts';
import type { CellRepair } from './blockDamage.ts';
import { BlockEntities, type BlockEntity, type EntitySpec } from './blockEntities.ts';
import { claimed } from './capabilities.ts';
import { cargoGrid, cargoSpaceItem, fitIssue } from './cargoSpace.ts';
import { type CellDisassemblyPlan, type CellWorkTarget, copyCellWorkTarget, type FellTarget } from './cellWork.ts';
import { DEFAULT_HANDED_CHARACTER, dominantSide, type HandedCharacter, offSide } from './character.ts';
import { compareCodeUnits } from './codeUnitOrder.ts';
import { batteryCapacityMicrojoules } from './consumable.ts';
import type { FurnitureDef, ItemDef, RecipeDef, Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { type CoreMessageKey, coreLabel, coreMessage, coreRefusal, type Refusal, RefusalError } from './coreText.ts';
import type { WorkPlan } from './crafting.ts';
import {
  authoredBodyPos,
  type DeadBody,
  type DeadBodyState,
  deadActor,
  humanBodySearchBox,
  restoreDeadBody,
  snapshotDeadBody,
} from './deadBody.ts';
import { digWork } from './digging.ts';
import {
  disassemblyLiquidOutputs,
  disassemblyOutputs,
  disassemblyWorkTime,
  pieceDisassemblyOutputs,
  pieceRecoveryWork,
  sameDisassemblyOutputs,
  validDisassemblyToolLevels,
  validPieceToolLevels,
} from './disassembly.ts';
import {
  type FaceAnchor,
  type FacePosition,
  type FaceSupportLoss,
  facePosition,
  validFaceAnchor,
} from './faceAnchor.ts';
import { fellWork } from './felling.ts';
import { drawInitialFill, loadOutFillStreamId } from './fill.ts';
import {
  equalFoodExposure,
  FOOD_EXPOSURE_DENOMINATOR,
  type FoodExposure,
  initialFoodExposure,
  projectFoodExposure,
  sameFoodExposure,
} from './food.ts';
import { furnitureSurfacePosition } from './furnitureSurface.ts';
import { settleFires, takesAsFuel } from './heat.ts';
import { containerRefusal, holderRefusal, instanceName, packed } from './holders.ts';
import { type HousingPart, type HousingSlotView, housingBlueprint, slotAccepts } from './housing.ts';
import { PILE_GRID } from './inventoryScale.ts';
import {
  assertItemCount,
  assertSavedLiquidContents,
  cellCount,
  containerRoom,
  copyWorkTarget,
  couldFit,
  craftComponentEligible,
  defOf,
  findSpot,
  fitsAt,
  type GridSize,
  type Item,
  ItemFactory,
  type ItemState,
  isEmpty,
  itemAt,
  itemStackLimit,
  liftOf,
  loadBundle,
  type Placed,
  type PlacedState,
  repairCeiling,
  repairedCondition,
  restoreItem,
  restorePlaced,
  type StorageLayout,
  sameRecoveryState,
  snapshotItem,
  snapshotPlaced,
  stackRoom,
  takesBothHands,
  tooHeavyForHands,
  weightOf,
} from './items.ts';
import {
  itemIds,
  itemRoots,
  savedItemTree,
  subtreeItems,
  type TreeLocation,
  type WornItems,
  walkItemTree,
} from './itemTree.ts';
import {
  type LiquidAmount,
  type LiquidEnd,
  type LiquidRecoveryChoices,
  type LiquidTransferPlan,
  type LiquidTransferRefusal,
  planLiquidDraw,
  planLiquidReceive,
  planLiquidTransfer,
  validLiquidRecoveryChoices,
  vesselEnd,
  vesselEnds,
} from './liquids.ts';
import type { Rolled } from './loot.ts';
import { isMachine, isMachineStation } from './machineWork.ts';
import { knownItemSlot, slotsReason } from './magazine.ts';
import { type Modifier, modified } from './modifiers.ts';
import { countText, volumeText } from './numberText.ts';
import { type PartHosts, type PartServicePlan, savedSite } from './partService.ts';
import { Rng } from './random.ts';
import type { SolidAt } from './raycast.ts';
import type { CargoReach } from './reach.ts';
import { type RubbleClearing, rubbleClearWork, type SavedRubble } from './rubble.ts';
import type { VehicleFittingDef, WearSlot } from './schema.ts';
import type { FurnitureSpawn } from './site.ts';
import type { UnplugPlan } from './sitePower.ts';
import { SKILL_LEVEL_LEGENDARY, SKILL_LEVEL_MIN } from './skillLevels.ts';
import { freezeSnapshot } from './snapshotData.ts';
import { humanBodyDimensions } from './spawnClearance.ts';
import { slotRefusal } from './stowage.ts';
import type { GameSeconds } from './time.ts';
import { placeFitting } from './vehicleBlueprint.ts';
import { admitDrive } from './vehicleDriveline.ts';
import {
  blueprintSites,
  copyVehicleFitting,
  copyVehiclePlacement,
  copyVehicleWorkPlacement,
  holdsOwnJob,
  type KeptFactory,
  keepFactory,
  type SavedVehiclesState,
  sameVehiclePlacement,
  shutAway,
  siteWiring,
  underRemoval,
  type VehicleFactory,
  type VehicleInstance,
  VehicleInstances,
  type VehicleInstancesState,
  type VehicleWorkPlacement,
  type VehicleWorkTarget,
  validVehicleWorkPlacement,
} from './vehicleInstances.ts';
import { KeptGeometry } from './vehicleKept.ts';
import type { RigidPose } from './vehiclePose.ts';
import { drawVehicleState, stowedKey } from './vehicleState.ts';
import {
  copyWorldDestination,
  exactComponentCount,
  exactLiquidVolume,
  recipeForDestination,
  validWorldDestination,
} from './worldDestination.ts';
import type { WorldPlacement } from './worldPlacement.ts';
import { validateWornState, wornOccupancyIssue, wornSlotOf } from './wornState.ts';

export const handlingWeights = (registry: Registry) => claimed(registry.inventory, 'player')!.handling;

export const workInProgressItem = (registry: Registry): ItemDef => {
  const definitions = [...registry.items.values()].filter((item) => item.workInProgress);
  if (definitions.length !== 1) {
    throw new Error('Expected exactly one work-in-progress item definition');
  }
  return definitions[0]!;
};

/** A lookup that walks the inventory, kept until the inventory changes, for callers that ask every tick. */
export const keptByVersion = <T>(
  inventory: { readonly version: number },
  find: (uid: number) => T,
): ((uid: number) => T) => {
  let kept: { uid: number; version: number; found: T } | undefined;
  return (uid) => {
    if (kept?.uid !== uid || kept.version !== inventory.version) {
      kept = { uid, version: inventory.version, found: find(uid) };
    }
    return kept.found;
  };
};

/** Ordinary dropping and craft retirement share the same bounded neighborhood. */
export const dropSpots = (feet: Vec3): Vec3[] => [
  feet,
  [feet[0] + 1, feet[1], feet[2]],
  [feet[0] - 1, feet[1], feet[2]],
  [feet[0], feet[1], feet[2] + 1],
  [feet[0], feet[1], feet[2] - 1],
];

export type HandSide = 'right' | 'left';

/** Something outside the inventory that can hold a hand, so the hand does nothing else meanwhile. */
export interface HandHold {
  /** Why a move can't take `item` out of hand `from` or into hand `to`. */
  moveRefusal: (item: Item, from: HandSide | undefined, to: HandSide | undefined) => string | undefined;
  /** Why both hands can't take up a piece of furniture. */
  liftRefusal: () => string | undefined;
}

export interface Pile {
  /** Block position of the floor it lies on. */
  readonly pos: Vec3;
  items: Placed[];
}

export interface Spot {
  x: number;
  y: number;
  rotated: boolean;
}

/** Where an item is now. */
export type Location = TreeLocation<Item, Pile, BlockEntity>;

/** List drops pin a stack's UID so delayed handling rechecks the same record without inventing cell geometry. */
export type TargetState =
  | { kind: 'face'; anchor: FaceAnchor }
  | { kind: 'hand'; side: HandSide }
  | { kind: 'worn' }
  | { kind: 'pocket'; ownerUid: number; pocket: number; at?: Spot; ontoUid?: number; reserved?: true }
  | { kind: 'pile'; pos: Vec3; at?: Spot; ontoUid?: number; reserved?: true }
  | { kind: 'furniture'; entityUid: number; pocket: number; at?: Spot; ontoUid?: number; reserved?: true };

export interface InventoryState {
  nextItemUid: number;
  mounted: { item: ItemState; anchor: FaceAnchor }[];
  nextDeadBodyId: number;
  deadBodies: DeadBodyState[];
  deadBodyOrigins: { pos: Vec3; id: number }[];
  hands: Partial<Record<HandSide, ItemState>>;
  worn: WornItems<ItemState>;
  piles: { pos: Vec3; items: ReturnType<typeof snapshotPlaced>[] }[];
  pendingPiles: { cell: Vec3; items: ItemState[] }[];
  looted: [string, number][];
  quickbarOrigins: [number, TargetState][];
  entities: ReturnType<BlockEntities['snapshotState']>;
}

export type Target =
  | { kind: 'face'; anchor: FaceAnchor }
  | { kind: 'hand'; side: HandSide }
  | { kind: 'worn' }
  | { kind: 'pocket'; owner: Item; pocket: number; at?: Spot; ontoUid?: number; reserved?: true }
  | { kind: 'pile'; pos: Vec3; at?: Spot; ontoUid?: number; reserved?: true }
  | { kind: 'furniture'; entity: BlockEntity; pocket: number; at?: Spot; ontoUid?: number; reserved?: true };

export interface VehicleTransfer {
  placement: VehicleWorkPlacement;
  kind: 'install' | 'remove';
  vehicleId: number;
  fittingId: string;
  itemUid: number;
  output?: Target;
  /** The vehicle's part job this transfer finishes; only that job's own part at its own site, and the job ends with it. */
  workUid?: number;
  /** Where the transfer leaves the build carried to, when it moves the build. */
  carried?: RigidPose;
  /** Cells a removed part must not be laid in, beyond what already blocks. */
  keepClear?: (x: number, y: number, z: number) => boolean;
}

/** One part between a housing slot (`BlockEntities.housingView`) and an ordinary owner. */
export type HousingTransfer =
  | { readonly kind: 'remove'; readonly entityUid: number; readonly slot: string; readonly output: Target }
  | { readonly kind: 'fit'; readonly entityUid: number; readonly slot: string; readonly itemUid: number };

/** Every work kind starts its progress the same way; `length` is the work payload's full duration. */
const unstarted = (length: number): Pick<NonNullable<Item['work']>, 'elapsed' | 'duration'> => ({
  elapsed: 0,
  duration: length,
});

/** Where a released job's things land; `retirePiece` is the world's remover for a finished take-apart's piece. */
export interface WorkRelease {
  feet: Vec3;
  calendar?: number;
  retirePiece?: (entity: BlockEntity) => string | undefined;
  /** Removes the named boarding while keeping its host in place. */
  removeBoarding?: (entity: BlockEntity, boarding: string) => string | undefined;
  /** Clears the rubble cell a finished take-apart names; a refusal keeps the job, paused, to finish once it clears. */
  clearRubble?: (cell: Readonly<Vec3>, epoch: number) => string | undefined;
}

/**
 * The kit of a body that rotted where its area was not loaded, waiting at the body's cell until the area loads; see
 * `packages/deadvox/DESIGN.md`, "Dead humans".
 */
export interface PendingPile {
  readonly cell: Vec3;
  readonly items: Item[];
}

type Place =
  | { kind: 'face'; anchor: FaceAnchor }
  | { kind: 'deadBody'; body: DeadBody }
  | { kind: 'actor'; actorId: number }
  | { kind: 'buried'; cell: Vec3 }
  | { kind: 'pendingPile'; cell: Vec3 }
  | { kind: 'pile'; pile: Pile }
  | { kind: 'furniture'; entity: BlockEntity; held?: true }
  | { kind: 'vehicle'; origin: Vec3; vehicleId: number; fittingId: string; held?: true };

export type Plan =
  | { ok: true; durationSimSeconds: number; merge?: Item; at?: Spot; swap?: Item }
  | { ok: false; reason: string; key?: CoreMessageKey; refusal?: import('./coreText.ts').Refusal };

export const SIDES: readonly HandSide[] = ['right', 'left'];
const other = (side: HandSide): HandSide => (side === 'right' ? 'left' : 'right');
const pileKey = (pos: Readonly<Vec3>) => pos.join(',');
const refuse = (reason: string): Plan => ({ ok: false, reason });
const spotPart = ({ at, ontoUid, reserved }: { at?: Spot; ontoUid?: number; reserved?: true }) => ({
  ...(at ? { at: { ...at } } : {}),
  ...(ontoUid === undefined ? {} : { ontoUid }),
  ...(reserved ? { reserved } : {}),
});

/** Worn or carried by a body or a downed actor, which no item is handed back into. */
export const bodyKit = (location: Location): boolean =>
  location.kind === 'bodyWorn' ||
  location.kind === 'bodyCarry' ||
  location.kind === 'actorWorn' ||
  location.kind === 'actorCarry';

/** Why an item can't leave where it is, whatever the target. */
const chargingBattery = (from: Location): boolean =>
  from.kind === 'furniture' && from.entity.charging?.batteryUid === from.placed.item.uid;

/**
 * A part an assembly owns, a cable a powered piece holds, or a fired processor's charge leaves only through its
 * owner's transfer, never as a craft input.
 */
const assemblyPart = (from: Location): boolean =>
  from.kind === 'vehicle' || from.kind === 'housing' || from.kind === 'cable' || from.kind === 'process';

const heldInPlace = (
  registry: Registry,
  item: Item,
  from: Location,
  root: Location | undefined,
): string | undefined => {
  if (root?.kind === 'buried' || root?.kind === 'pendingPile') {
    return coreMessage(registry, 'tooFar');
  }
  if (
    from.kind === 'work' ||
    from.kind === 'pieceWork' ||
    from.kind === 'vehicleWork' ||
    from.kind === 'process' ||
    chargingBattery(from)
  ) {
    return coreMessage(registry, 'inWork');
  }
  if (from.kind === 'slot' || from.kind === 'housing') {
    return coreMessage(registry, 'fitted');
  }
  if (from.kind === 'vehicle') {
    return coreMessage(registry, 'fittedToVehicle');
  }
  if (from.kind === 'cable') {
    return coreMessage(registry, 'cablePluggedIn');
  }
  if (item.trap) {
    return coreMessage(registry, item.trap.state === 'armed' ? 'trapSet' : 'trapShut');
  }
  return undefined;
};
const validSpot = (spot: unknown): boolean =>
  spot !== null &&
  typeof spot === 'object' &&
  Number.isSafeInteger((spot as Spot).x) &&
  (spot as Spot).x >= 0 &&
  Number.isSafeInteger((spot as Spot).y) &&
  (spot as Spot).y >= 0 &&
  typeof (spot as Spot).rotated === 'boolean';
const validQuickbarOrigin = (target: TargetState): boolean => {
  const value = target as unknown as Record<string, unknown>;
  if (value.ontoUid !== undefined && (!Number.isSafeInteger(value.ontoUid) || (value.ontoUid as number) < 1)) {
    return false;
  }
  switch (value.kind) {
    case 'face':
      return validFaceAnchor(value.anchor);
    case 'hand':
      return value.side === 'right' || value.side === 'left';
    case 'worn':
      return true;
    case 'pocket':
      return (
        Number.isSafeInteger(value.ownerUid) &&
        (value.ownerUid as number) > 0 &&
        Number.isSafeInteger(value.pocket) &&
        (value.pocket as number) >= 0 &&
        (value.at === undefined || validSpot(value.at))
      );
    case 'pile':
      return (
        Array.isArray(value.pos) &&
        value.pos.length === 3 &&
        value.pos.every((part) => typeof part === 'number' && Number.isFinite(part)) &&
        (value.at === undefined || validSpot(value.at))
      );
    case 'furniture':
      return (
        Number.isSafeInteger(value.entityUid) &&
        (value.entityUid as number) > 0 &&
        Number.isSafeInteger(value.pocket) &&
        (value.pocket as number) >= 0 &&
        (value.at === undefined || validSpot(value.at))
      );
    default:
      return false;
  }
};

const createPersonalInventory = (character: HandedCharacter) => ({
  character,
  hands: {} as Partial<Record<HandSide, Item>>,
  worn: Object.create(null) as WornItems<Item>,
  looted: new Map<string, number>(),
  quickbarOrigins: new Map<number, TargetState>(),
});

/** How furnishing met one item it was handed: which hand-over it came in, its place there, and whether it fit. */
export interface FurnishOutcome {
  readonly store: 'loot' | 'surface' | 'ground';
  readonly index: number;
  readonly placed: boolean;
}

export type FactoryVehicleSpec = Pick<VehicleInstance, 'placementKey' | 'origin' | 'facing'> & {
  readonly blueprint: string;
};
/** A part service pays through its host, and a fell or dig job through the world, so none releases items here. */
const assertPaidByRelease: (
  payload: NonNullable<Item['work']>,
) => asserts payload is Exclude<NonNullable<Item['work']>, { kind: 'partService' }> = (payload) => {
  if (payload.kind === 'partService') {
    throw new Error('A finished part service releases through its host');
  }
  if (payload.kind === 'cellDisassembly' && payload.target.kind !== 'rubble') {
    throw new Error('A finished fell or dig job is paid by the world removal');
  }
};

/** What a caller may ask of a factory build beyond leaving fittings off. */
export type FactoryVehicleInputs = Pick<VehicleFactory, 'state' | 'shut' | 'wear' | 'liquids' | 'charge' | 'open'>;

export class Inventory {
  readonly registry: Registry;
  readonly factory: ItemFactory;
  private personal: ReturnType<typeof createPersonalInventory>;
  private readonly retiredCharacters: ReturnType<typeof createPersonalInventory>[] = [];
  get character() {
    return this.personal.character;
  }
  get hands() {
    return this.personal.hands;
  }
  get worn() {
    return this.personal.worn;
  }
  get looted() {
    return this.personal.looted;
  }
  private get quickbarOrigins() {
    return this.personal.quickbarOrigins;
  }
  readonly piles = new Map<string, Pile>();
  readonly mounted: { item: Item; anchor: FaceAnchor }[] = [];
  faceEnvironment: { blockSize: number; isTerrain: SolidAt } | undefined;
  releaseSupports: (loss: FaceSupportLoss) => boolean = (loss) => this.mountsOn(loss).length === 0;
  private pendingDrops: readonly { item: Item; pos: Vec3; spot: Spot }[] = [];

  mountsOn(loss: FaceSupportLoss): readonly { item: Item; anchor: FaceAnchor }[] {
    return this.mounted.filter(({ anchor }) => {
      if (loss.kind === 'cell') {
        return anchor.kind === 'cell' && anchor.cell.every((value, axis) => value === loss.cell[axis]);
      }
      return (
        anchor.kind === 'piece' && anchor.uid === loss.uid && (loss.part === undefined || anchor.part === loss.part)
      );
    });
  }

  detachMounted(item: Item): void {
    const mounted = this.mounted.find((entry) => entry.item === item);
    if (mounted) {
      this.remove({ kind: 'face', mounted });
      this.version += 1;
    }
  }

  resolveFace(anchor: FaceAnchor): FacePosition | undefined {
    const environment = this.faceEnvironment;
    return environment && facePosition(anchor, this.entities, environment.blockSize, environment.isTerrain);
  }

  canReachFace(anchor: FaceAnchor): boolean {
    const position = this.resolveFace(anchor);
    return position !== undefined && this.canReachCell(position.cell) && this.canReachFacePoint(position);
  }

  assertMountedSupports(ensureTerrain: (cell: Vec3) => void = () => undefined): void {
    for (const { anchor } of this.mounted) {
      if (anchor.kind === 'cell') {
        ensureTerrain(anchor.cell);
      }
      if (!this.resolveFace(anchor)) {
        throw new Error('Missing or invalid mounted support');
      }
    }
  }

  /** Supports resolve against the saved pieces, which a shared store passed to restore receives only afterwards. */
  private restoreMounted(mounted: InventoryState['mounted'], savedEntities: BlockEntities): void {
    for (const entry of mounted) {
      if (entry.anchor.kind === 'piece' && !facePosition(entry.anchor, savedEntities, 1, () => false)) {
        throw new Error('Missing or invalid mounted support');
      }
      this.mounted.push({ item: restoreItem(this.registry, entry.item), anchor: structuredClone(entry.anchor) });
    }
  }

  readonly deadBodies = new Map<number, DeadBody>();
  /** Keyed by cell, so bodies rotting in one cell share a pile. */
  readonly pendingPiles = new Map<string, PendingPile>();
  private readonly deadBodyOrigins = new Map<string, { pos: Vec3; id: number }>();
  private nextDeadBodyId = 1;
  simTimestamp: () => number = () => 0;
  canReachDeadBody: (body: DeadBody) => boolean = () => true;
  deadBodyProxy: (body: DeadBody) => import('./physics.ts').Body = () => {
    throw new Error('Actor body search geometry is not bound');
  };
  deadBodySearchBody(record: DeadBody, blockSize: number) {
    return 'figure' in record.look
      ? humanBodySearchBox(this.registry, record.look.figure, record.body.pos, blockSize)
      : this.deadBodyProxy(record);
  }
  downedBodyProxy: (actor: Actor) => import('./physics.ts').Body = (actor) => actor.body;
  /** The live actor by entity id, bound to the actor store. */
  actorById: (id: number) => Actor | undefined = () => undefined;
  canReachDownedActor: (actor: Actor) => boolean = () => true;

  /** An actor whose kit is a place like a body's: it cannot resist and the player has searched it. */
  searchedActor(id: number): Actor | undefined {
    const actor = this.actorById(id);
    return actor?.incapacitated && actor.searched ? actor : undefined;
  }

  /** Whether the location is a searched body's or downed actor's kit within reach. */
  kitInReach(location: Location): boolean {
    return bodyKit(location) && this.reachable(this.placeOf(location));
  }

  markActorSearched(id: number): void {
    const actor = this.actorById(id);
    if (!actor?.incapacitated) {
      throw new Error('Missing incapacitated actor');
    }
    if (!actor.searched) {
      actor.searched = true;
      this.version += 1;
    }
  }

  retireActor(actorId: number, actor: Actor): DeadBody {
    const record = deadActor(
      this.nextDeadBodyId,
      actorId,
      actor,
      this.simTimestamp() + claimed(this.registry.inventory, 'player')!.deadBodies.rotSimSeconds,
    );
    this.nextDeadBodyId += 1;
    this.deadBodies.set(record.id, record);
    this.enforceBodyBudget();
    this.version += 1;
    return record;
  }

  authoredBodyAt(origin: Readonly<Vec3>): DeadBody | undefined {
    const claim = this.deadBodyOrigins.get(origin.join(','));
    return claim && this.deadBodies.get(claim.id);
  }

  markDeadBodySearched(id: number): void {
    const record = this.deadBodies.get(id);
    if (!record) {
      throw new Error('Missing dead body');
    }
    if (!record.searched) {
      record.searched = true;
      this.version += 1;
    }
  }

  /**
   * A rotting body leaves its kit as a pending pile at its cell, and each pending pile whose area is loaded is handed to
   * `drop`, which places what finds room; the rest is gone.
   */
  rotDeadBodies(atSimTimestamp: number, loaded: (cell: Vec3) => boolean, drop: (item: Item, cell: Vec3) => void): void {
    for (const [id, record] of this.deadBodies) {
      if (atSimTimestamp < record.rotAtSimTimestamp) {
        continue;
      }
      const items = [...Object.values(record.worn).filter((item): item is Item => item !== undefined), ...record.carry];
      this.deadBodies.delete(id);
      for (const slot of Object.keys(record.worn)) {
        delete record.worn[slot];
      }
      record.carry.splice(0);
      this.version += 1;
      this.pend(record.body.pos.map(Math.floor) as Vec3, items);
    }
    this.landPendingPiles(loaded, drop);
  }

  private pend(cell: Vec3, items: Item[]): void {
    if (items.length === 0) {
      return;
    }
    const pending = this.pendingPiles.get(pileKey(cell)) ?? { cell, items: [] };
    pending.items.push(...items);
    this.pendingPiles.set(pileKey(cell), pending);
  }

  private landPendingPiles(loaded: (cell: Vec3) => boolean, drop: (item: Item, cell: Vec3) => void): void {
    for (const [key, pending] of this.pendingPiles) {
      if (!loaded(pending.cell)) {
        continue;
      }
      this.pendingPiles.delete(key);
      this.version += 1;
      for (const item of pending.items) {
        drop(item, pending.cell);
      }
    }
  }

  /**
   * Over the budget the oldest bodies rot at once, so `rotDeadBodies` alone drops their kit. A deadline of zero marks
   * them: a body's own rot is always later, and counting needs no clock, so restore and planning projections agree.
   */
  private enforceBodyBudget(): void {
    const { capacity } = claimed(this.registry.inventory, 'player')!.deadBodies;
    let lying = [...this.deadBodies.values()].filter((record) => record.rotAtSimTimestamp > 0).length;
    for (const record of this.deadBodies.values()) {
      if (lying <= capacity) {
        return;
      }
      if (record.rotAtSimTimestamp > 0) {
        record.rotAtSimTimestamp = 0;
        lying -= 1;
      }
    }
  }

  purgeEmptyDeadBodies(): void {
    if (!claimed(this.registry.inventory, 'player')!.deadBodies.removeWhenEmpty) {
      return;
    }
    for (const [id, body] of this.deadBodies) {
      if (!(body.carry.length > 0 || Object.values(body.worn).some(Boolean))) {
        this.deadBodies.delete(id);
        this.version += 1;
      }
    }
  }

  replaceCharacter(character: HandedCharacter): void {
    this.retiredCharacters.push(this.personal);
    this.personal = createPersonalInventory(character);
    this.version += 1;
  }
  readonly entities: BlockEntities;
  readonly vehicles = new VehicleInstances();
  private readonly fits = new KeptGeometry();
  /** Goes up on every change, so views know when to redraw. */
  version = 0;
  /** Whether a pile's block is within reach; the game sets it from the player's position. */
  canReach: (pos: Readonly<Vec3>) => boolean = () => true;
  /**
   * Whether a vehicle is within reach, or only its part in `fittingId` when one is named; the game sets it from the
   * player's position and the vehicle's parts.
   */
  canReachVehicle: (vehicleId: number, fittingId?: string) => boolean = () => true;
  /** Whether the cargo spaces on these floors, fitted or to be, are within reach (`reach.ts`, `cargoAccess`). */
  cargoReach: (vehicleId: number, floorIds: readonly string[]) => CargoReach = () => 'reached';
  /** Whether a cap that fills the fitted tank `tankId` is within reach; a fitted tank is reached only there. */
  canReachFiller: (vehicleId: number, tankId: string) => boolean = () => true;
  /** Whether a piece of furniture is within reach. */
  canReachEntity: (entity: BlockEntity) => boolean = () => true;
  /** Whether a terrain cell is within reach; the game sets it from the player's position. */
  canReachCell: (cell: Readonly<Vec3>) => boolean = () => true;
  /** Whether an arm reaches a mounted point from its face's side; the game sets it from the player's position. */
  canReachFacePoint: (position: FacePosition) => boolean = () => true;
  cellDistance: (cell: Readonly<Vec3>) => number = () => 0;
  /** The world's say over repairing a damaged terrain cell; the game binds it to its world, so cell work refuses without it. */
  cellRepair: CellRepair | undefined;
  buried: () => boolean = () => false;
  worldPlacement: WorldPlacement | undefined;
  /** Why a powered workstation can't serve a job now, asked live; the game binds it to its power. */
  machineRefusal: (entity: BlockEntity) => Refusal | undefined = () => undefined;
  /** Brings the machines' power, and the work it moves, to now; the game binds it with `machineRefusal`. */
  settleMachines: () => void = () => undefined;
  /** The simulation time machines' work stands at, which can be later than the job's last tick. */
  machinesSettledAt: () => number = () => 0;
  /** The world's say over clearing a rubble cell; the game binds it to its world, so cell work refuses without it. */
  rubble: RubbleClearing | undefined;
  /** The world's answers about standing trees; the game binds it over terrain, so no tree is felled without it. */
  felling: import('./felling.ts').Felling | undefined;
  /** The world's answers about deposits; the game binds it over terrain, so nothing is dug without it. */
  digging: import('./digging.ts').Digging | undefined;
  burial: import('./rubble.ts').Rubble | undefined;
  /**
   * Why kit of type `type` can't be seated now in slot `slot` of the part in `fittingId` of build `vehicleId`: a body
   * stands where it would block, and a cell turned solid around a body would trap it. The game sets it, since it knows
   * the bodies.
   */
  stowingInTheWay: (seating: {
    readonly vehicleId: number;
    readonly fittingId: string;
    readonly slot: string;
    readonly type: string;
  }) => string | undefined = () => undefined;
  /** Where a pile put down in a block comes to rest, or undefined with nowhere to land; the game sets it. */
  landing: (pos: Vec3) => Vec3 | undefined = (pos) => pos;
  /** Whether a block is on or under a standing vehicle, where a cargo space is never put down; the game sets it. */
  underVehicle: (pos: Readonly<Vec3>) => boolean = () => false;
  /** The block a drop is made from, at the player's feet; the game sets it. */
  dropFeet: () => Vec3 | undefined = () => undefined;
  /** Where the actor stands, in blocks; the game sets it. Undefined means no side is known. */
  actorPosition: () => Vec3 | undefined = () => undefined;
  /** What holds a hand from outside the inventory, such as a ladder; the game sets it. */
  handHold: HandHold = { moveRefusal: () => undefined, liftRefusal: () => undefined };
  /** The command's absolute food-calendar milliseconds; the game sets it. Undefined leaves aging to lazy projection. */
  foodClock: () => number | undefined = () => undefined;
  /**
   * Brings power to now, so that a place's rate is the one in force and no later change to it is dated before food
   * settled here; does nothing once power stands there. The game binds it to its power.
   */
  settlePower: () => void = () => undefined;
  /**
   * Set on a planning copy, which leaves fires and the batches they feed as they stood: it can finish no batch, and a
   * command settles the live ones before it copies them.
   */
  planning = false;
  /**
   * What a command calls before it takes, moves or puts anything: brings fires and then power to now, so that what is
   * planned over is as it stands, and work moved by now is credited with every piece where it was. A removal in flight
   * calls only `settlePower`, so a fire can't take the item it is moving.
   */
  settleStanding(): void {
    settleFires(this);
    this.settlePower();
    this.settleProcesses();
  }

  /**
   * Finishes the firings that are due. A command calls it, or `settleStanding`, before it first judges anything a
   * finished batch would change. Does nothing until a live inventory is bound to it (`src/core/processors.ts`).
   */
  settleProcesses: () => void = () => undefined;

  /** A processor's chamber emptied into its own keeping; what came from the world's loot counts as taken. */
  takeChamber(entity: BlockEntity, pocket: number): Item[] {
    const items = entity.pockets![pocket]!.map(({ item }) => item);
    for (const item of items) {
      this.countLooted(item);
    }
    this.fillChamber(entity, pocket, []);
    return items;
  }

  fillChamber(entity: BlockEntity, pocket: number, placed: Placed[]): void {
    entity.pockets![pocket] = placed;
    this.entities.contentsChanged(entity);
    this.version += 1;
  }
  /**
   * Exposure rate, in parts of `FOOD_EXPOSURE_DENOMINATOR`, for food in the tree rooted at a location; the whole
   * denominator is ambient. Every descendant shares its root's rate, so a bag inside a cold pocket is not a second
   * environment. A save settles food at the usual rate everywhere but in a cold store, so no other root may age at another one.
   */
  foodRate: (root: Location, food: Item) => number = () => FOOD_EXPOSURE_DENOMINATOR;

  /** A deep plain-data copy of carried, worn, piled and furnished items and allocators. */
  snapshotState(foodAt?: number): Readonly<InventoryState> {
    return freezeSnapshot({
      nextItemUid: this.factory.next,
      mounted: this.mounted.map(({ item, anchor }) => ({
        item: snapshotItem(item, foodAt),
        anchor: structuredClone(anchor),
      })),
      nextDeadBodyId: this.nextDeadBodyId,
      deadBodies: [...this.deadBodies.values()].map((body) => snapshotDeadBody(body, foodAt)),
      deadBodyOrigins: [...this.deadBodyOrigins.values()].map(({ pos, id }) => ({ pos: [...pos], id })),
      hands: Object.fromEntries(Object.entries(this.hands).map(([side, item]) => [side, snapshotItem(item!, foodAt)])),
      worn: Object.fromEntries(Object.entries(this.worn).map(([slot, item]) => [slot, snapshotItem(item!, foodAt)])),
      piles: [...this.piles.values()].map((pile) => ({
        pos: [...pile.pos],
        items: pile.items.map((placed) => snapshotPlaced(placed, foodAt)),
      })),
      pendingPiles: [...this.pendingPiles.values()].map((pending) => ({
        cell: [...pending.cell],
        items: pending.items.map((item) => snapshotItem(item, foodAt)),
      })),
      looted: [...this.looted.entries()].map(([type, count]) => [type, count]),
      quickbarOrigins: [...this.quickbarOrigins.entries()].map(([uid, target]) => [uid, structuredClone(target)]),
      entities: this.entities.snapshotState(foodAt),
    });
  }

  /**
   * Planning gets independent owners and allocators, including vehicle-owned item trees. Taking one is a question: a
   * command that commits what it planned on the copy brings power to now before taking it.
   */
  project(): Inventory {
    const foodAt = this.foodClock();
    const projected = Inventory.restoreState(this.registry, this.snapshotState(), undefined, {
      character: this.character,
      vehicles: this.vehicles.snapshotState(),
    });
    projected.planning = true;
    projected.foodClock = () => foodAt;
    projected.foodRate = this.foodRate;
    projected.faceEnvironment = this.faceEnvironment;
    return projected;
  }

  /**
   * Planning owners for only the furniture origins and piles at these blocks, with the live allocators: all that
   * furnishing there can meet, at a cost that does not grow with the world. Whole-tree validation is skipped because
   * a slice of valid owners may hold one end of a cross-owner reference.
   */
  projectAt(blocks: readonly Readonly<Vec3>[]): Inventory {
    const foodAt = this.foodClock();
    const projected = new Inventory(
      this.registry,
      new ItemFactory(this.factory.next),
      BlockEntities.restoreState(this.registry, this.entities.snapshotAt(blocks)),
      this.character,
    );
    for (const pos of blocks) {
      const pile = this.piles.get(pileKey(pos));
      if (pile) {
        projected.piles.set(pileKey(pos), {
          pos: [...pile.pos],
          items: pile.items.map((placed) => restorePlaced(this.registry, snapshotPlaced(placed))),
        });
      }
    }
    for (const mounted of this.mounted) {
      const { anchor } = mounted;
      if (
        (anchor.kind === 'piece' && projected.entities.byUid(anchor.uid)) ||
        (anchor.kind === 'cell' && blocks.some((pos) => pos.every((value, axis) => value === anchor.cell[axis])))
      ) {
        projected.mounted.push({
          item: restoreItem(this.registry, snapshotItem(mounted.item)),
          anchor: structuredClone(anchor),
        });
      }
    }
    projected.planning = true;
    projected.foodClock = () => foodAt;
    projected.foodRate = this.foodRate;
    projected.faceEnvironment = this.faceEnvironment;
    return projected;
  }

  private restoreQuickbarOrigins(origins: InventoryState['quickbarOrigins']): void {
    for (const [uid, target] of origins) {
      if (![this.hands.right, this.hands.left].some((item) => item?.uid === uid)) {
        throw new Error(`Missing held item for quickbar origin ${uid}`);
      }
      if (this.quickbarOrigins.has(uid) || !validQuickbarOrigin(target)) {
        throw new Error(`Invalid quickbar origin ${uid}`);
      }
      this.quickbarOrigins.set(uid, structuredClone(target));
    }
  }

  static restoreState(
    registry: Registry,
    state: InventoryState,
    entities?: BlockEntities,
    {
      character = DEFAULT_HANDED_CHARACTER,
      vehicles: savedVehicles = { nextId: 1, instances: [], ended: [], unsettled: [], swings: [] },
      actors = [],
      rubble,
    }: {
      character?: HandedCharacter;
      vehicles?: SavedVehiclesState;
      actors?: readonly { id: number; actor: ActorState }[];
      rubble?: SavedRubble;
    } = {},
  ): Inventory {
    if (!Number.isSafeInteger(state.nextItemUid) || state.nextItemUid < 1) {
      throw new Error('Invalid next item id');
    }
    const { state: vehiclesState, factories } = expandVehicles(
      registry,
      savedVehicles,
      state.entities.seed ?? entities?.seed,
    );
    validateInventoryTree(registry, state, vehiclesState, { actors, rubble });
    const restoredEntities = BlockEntities.restoreState(registry, state.entities);
    const inventory = new Inventory(
      registry,
      new ItemFactory(state.nextItemUid),
      entities ?? restoredEntities,
      character,
    );
    inventory.vehicles.restoreState(registry, vehiclesState);
    inventory.vehicles.keepFactories(factories);
    inventory.nextDeadBodyId = state.nextDeadBodyId;
    Inventory.restoreBodyOrigins(state, inventory);
    for (const body of state.deadBodies) {
      inventory.deadBodies.set(body.id, restoreDeadBody(registry, body));
    }
    inventory.enforceBodyBudget();
    for (const [side, item] of Object.entries(state.hands)) {
      if (item) {
        inventory.hands[side as HandSide] = restoreItem(registry, item);
      }
    }
    for (const [slot, item] of Object.entries(state.worn)) {
      if (item) {
        inventory.worn[slot as WearSlot] = restoreItem(registry, item);
      }
    }
    for (const pile of state.piles) {
      inventory.piles.set(pile.pos.join(','), {
        pos: [...pile.pos],
        items: pile.items.map((placed) => restorePlaced(registry, placed)),
      });
    }
    inventory.restoreMounted(state.mounted, restoredEntities);
    Inventory.restorePendingPiles(state, inventory);
    for (const [type, count] of state.looted) {
      inventory.looted.set(type, count);
    }
    inventory.restoreQuickbarOrigins(state.quickbarOrigins);
    if (entities) {
      entities.restoreState(state.entities);
    }
    return inventory;
  }

  constructor(
    registry: Registry,
    factory = new ItemFactory(),
    entities = new BlockEntities(registry),
    character: HandedCharacter = DEFAULT_HANDED_CHARACTER,
  ) {
    this.registry = registry;
    this.personal = createPersonalInventory(character);
    this.factory = factory;
    this.entities = entities;
    entities.liftRefusal = (entity) =>
      this.mountsOn({ kind: 'piece', uid: entity.uid }).length > 0
        ? claimed(this.registry.ui, 'interface')!.furnitureMoveMessages.charged
        : undefined;
    entities.beforeSupportLoss = (entity, part) =>
      this.releaseSupports({
        kind: 'piece',
        uid: entity.uid,
        ...(part ? { part } : {}),
      });
  }

  private static restorePendingPiles(state: InventoryState, inventory: Inventory) {
    for (const pending of state.pendingPiles) {
      const key = pileKey(pending.cell);
      if (
        pending.cell.length !== 3 ||
        !pending.cell.every(Number.isSafeInteger) ||
        pending.items.length === 0 ||
        inventory.pendingPiles.has(key)
      ) {
        throw new Error('Invalid pending pile');
      }
      inventory.pendingPiles.set(key, {
        cell: [...pending.cell],
        items: pending.items.map((item) => restoreItem(inventory.registry, item)),
      });
    }
  }

  private static restoreBodyOrigins(state: InventoryState, inventory: Inventory) {
    for (const { pos, id } of state.deadBodyOrigins) {
      if (
        pos.length !== 3 ||
        !pos.every(Number.isFinite) ||
        !Number.isSafeInteger(id) ||
        id < 1 ||
        id >= state.nextDeadBodyId ||
        inventory.deadBodyOrigins.has(pos.join(','))
      ) {
        throw new Error('Invalid authored body origin');
      }
      inventory.deadBodyOrigins.set(pos.join(','), { pos: [...pos], id });
    }
  }

  /**
   * Moves one exact UID between an ordinary owner and a serviceable vehicle site.  The destination
   * is completely admitted before either owner changes; see `vehicleTransfer`.
   */
  vehicleTransfer(request: VehicleTransfer): string | undefined {
    const { kind, vehicleId, fittingId, itemUid, placement } = request;
    this.settleStanding();
    const refusal = this.vehiclePlacementRefusal(vehicleId, { id: fittingId, ...placement }, itemUid);
    if (refusal) {
      return refusal;
    }
    const finishes = request.workUid !== undefined;
    if (finishes && !this.finishesJob(request)) {
      return coreMessage(this.registry, 'gone');
    }
    const vehicle = this.vehicles.get(vehicleId)!;
    const item = this.itemByUid(itemUid)!;
    // The work placement says where a part goes; what it is wired to is the site's own.
    const site = vehicle.sites.find(({ id }) => id === fittingId);
    const refused =
      kind === 'install'
        ? this.installVehiclePart(
            vehicle,
            { id: fittingId, ...copyVehicleWorkPlacement(placement), ...(site ? siteWiring(site) : {}) },
            item,
            { vehicleId, finishes },
          )
        : this.removeVehiclePart(vehicle, item, request);
    // The last part out ends the build, which then has nowhere to be carried.
    if (refused === undefined && request.carried && this.vehicles.get(vehicleId)) {
      this.vehicles.carry(vehicleId, { pose: request.carried, moving: false });
    }
    return refused;
  }

  /** Whether the transfer is exactly what the job it names does: that job's part, to or from that job's site. */
  private finishesJob({ kind, vehicleId, fittingId, itemUid, placement, workUid }: VehicleTransfer): boolean {
    const held = this.vehicles.get(vehicleId)?.work;
    const job = held?.work;
    if (!(held?.uid === workUid && job?.kind === 'partService' && job.site.kind === 'vehicle')) {
      return false;
    }
    const { target } = job.site;
    return (
      target.id === fittingId &&
      sameVehiclePlacement(target, placement) &&
      (job.operation === 'fit') === (kind === 'install') &&
      (job.operation === 'remove' || job.components[0]!.uid === itemUid)
    );
  }

  /**
   * Moves one part between a standing housing's slot and an ordinary owner. The destination is admitted before either
   * owner changes, so a refusal changes neither and allocates nothing.
   */
  housingTransfer(request: HousingTransfer): string | undefined {
    this.settleStanding();
    const entity = this.entities.byUid(request.entityUid);
    const view =
      entity && this.entities.stands(entity)
        ? this.entities.housingView(entity).find(({ slot }) => slot === request.slot)
        : undefined;
    if (!(entity && view)) {
      return coreMessage(this.registry, 'gone');
    }
    return request.kind === 'remove'
      ? this.takeHoused(entity, view, request.output)
      : this.fitHoused(entity, view, request.itemUid);
  }

  /** An untouched part is admitted as a scratch copy under the next item id, which materialising then gives it. */
  private housedCandidate(entity: BlockEntity, slot: string, part: HousingPart): Item {
    const stored = entity.housing?.find((entry) => entry.slot === slot)?.item;
    return (
      stored ?? new ItemFactory(this.factory.next).create(this.registry, part.type, 1, { condition: part.condition })
    );
  }

  /** Takes the admitted part out of its slot; a stored part settles its food clock as it leaves. */
  private takeAdmittedPart(entity: BlockEntity, slot: string): Item {
    const stored = entity.housing?.find((entry) => entry.slot === slot)?.item;
    if (stored) {
      this.settleFood(stored, this.locate(stored));
    }
    return this.entities.takeHousingPart(entity, slot, this.factory);
  }

  private takeHoused(entity: BlockEntity, { slot, part }: HousingSlotView, output: Target): string | undefined {
    if (!part) {
      return coreMessage(this.registry, 'gone');
    }
    const placement = this.planAdd(this.housedCandidate(entity, slot, part), output);
    if (!placement.ok) {
      return placement.reason;
    }
    const item = this.takeAdmittedPart(entity, slot);
    if (placement.merge) {
      this.mergeStack(placement.merge, item);
    } else {
      this.put(item, output, placement.at);
    }
    this.version += 1;
    return undefined;
  }

  private fitHoused(entity: BlockEntity, { slot, part }: HousingSlotView, itemUid: number): string | undefined {
    const item = this.itemByUid(itemUid);
    // An occupied slot is refused like an occupied vehicle site (`installVehiclePart`).
    if (!item || part) {
      return coreMessage(this.registry, 'gone');
    }
    const def = housingBlueprint(this.registry, entity.type)!.slots.find(({ id }) => id === slot)!;
    if (!slotAccepts(def, item)) {
      return coreMessage(this.registry, 'partDoesNotFit');
    }
    const held = this.fittingSourceRefusal(item);
    if (held) {
      return held;
    }
    this.remove(this.locate(item)!);
    this.quickbarOrigins.delete(item.uid);
    this.entities.fitHousingPart(entity, slot, item);
    this.version += 1;
    this.settleLead();
    return undefined;
  }

  /**
   * Plugs the second end of the lead's own coil: it leaves the hand for the lead piece's record and the lead ends in
   * the same change. The power rules that admit it are the caller's (`src/core/sitePower.ts`, `SitePower.plug`).
   */
  layCable(from: BlockEntity, item: Item, far: BlockEntity, socket: number): void {
    const at = this.locate(item);
    const { lead } = from;
    if (!(at?.kind === 'hand' && lead?.itemUid === item.uid)) {
      throw new Error('Only the lead\u2019s held coil can be laid');
    }
    this.remove(at);
    this.quickbarOrigins.delete(item.uid);
    this.entities.clearLead(from);
    this.entities.layCable(from, item, lead.socket, { piece: far.uid, socket });
    this.version += 1;
  }

  /** The hand a coil coming off a piece would enter, the dominant one first; why neither takes it. */
  cableHand(item: Item): { hand: HandSide } | { refusal: string } {
    const from = this.locate(item)!;
    const first = dominantSide(this.character);
    let refusal: string | undefined;
    for (const side of [first, offSide(this.character)]) {
      const placement = this.handPlacement(item, side, from);
      const held = this.handMoveRefusal(item, from, { kind: 'hand', side });
      if (placement.ok && !held) {
        return { hand: side };
      }
      refusal ??= held ?? (placement.ok ? undefined : placement.reason);
    }
    return { refusal: refusal! };
  }

  /** Takes one end of a laid cable off: the coil enters the hand and the other end becomes the lead. */
  takeCableToHand({ host, itemUid, hand, remaining }: Extract<UnplugPlan, { kind: 'laid' }>): void {
    const item = this.entities.takeCable(host, itemUid);
    this.put(item, { kind: 'hand', side: hand });
    this.entities.setLead(remaining.entity, { socket: remaining.socket, itemUid });
    this.version += 1;
  }

  /** A coil that left both hands can't stay plugged: the lead ends in the change that let it go. */
  private settleLead(left?: Item): void {
    const plugged = this.entities.leadPiece();
    if (!plugged) {
      return;
    }
    const { entity, lead } = plugged;
    if (Object.values(this.hands).some((item) => item?.uid === lead.itemUid)) {
      return;
    }
    this.entities.clearLead(entity);
    // A used-up coil is no longer owned here: the caller that used it up names it.
    const coil = this.itemByUid(lead.itemUid) ?? left;
    if (coil) {
      this.entities.emitCable('unplug', entity, lead.socket, coil);
    }
  }

  /**
   * Why an item can't leave where it is to be fitted into a vehicle site or a housing slot. Asked before the
   * receiving owner publishes it, since only an item its owner lets go of can then leave through `remove`.
   */
  fittingSourceRefusal(
    item: Item,
    lookup: (item: Item) => Location | undefined = (owned) => this.locate(owned),
  ): string | undefined {
    const from = lookup(item);
    if (!from) {
      return coreMessage(this.registry, 'gone');
    }
    return this.locationLoadRefusal(from, lookup) ?? this.heldRefusal(item, from, lookup);
  }

  /**
   * Inside a job's part: what a hosted job holds, or the vehicle part a job is taking out, with all either contains.
   * Every command that could change it asks here.
   */
  private inJobPart(at: Location | Place | undefined): boolean {
    switch (at?.kind) {
      case 'pieceWork':
      case 'vehicleWork':
        return true;
      case 'furniture':
        return 'held' in at && at.held === true;
      case 'vehicle':
        return ('held' in at && at.held === true) || underRemoval(this.vehicles.get(at.vehicleId), at.fittingId);
      default:
        return false;
    }
  }

  /** Why an item can't leave where it is, whatever the target. */
  private heldRefusal(item: Item, from: Location, lookup?: (item: Item) => Location | undefined): string | undefined {
    const root = this.rootOf(from, lookup);
    return (
      heldInPlace(this.registry, item, from, root) ??
      (this.inJobPart(root) ? coreMessage(this.registry, 'inWork') : undefined) ??
      (this.inHeldLoad(item) ? coreMessage(this.registry, 'setLoadDown') : undefined)
    );
  }

  /**
   * What a load in the hands holds, which stays in it until it is set down. A caller asking of many items takes this
   * once, since it walks the whole load.
   */
  heldLoadContents(): ReadonlySet<Item> {
    const loads = Object.fromEntries(
      Object.entries(this.hands).filter(([, held]) => held && loadBundle(this.registry, held)),
    );
    const roots = new Set<Item>(Object.values(loads));
    const tree = walkItemTree(itemRoots<Item, Pile, BlockEntity>({ hands: loads, worn: {}, piles: [], entities: [] }));
    return new Set([...tree].map(({ item }) => item).filter((item) => !roots.has(item)));
  }

  inHeldLoad(item: Item): boolean {
    const { left, right } = this.hands;
    const loaded =
      (left !== undefined && loadBundle(this.registry, left) !== undefined) ||
      (right !== undefined && loadBundle(this.registry, right) !== undefined);
    return loaded && this.heldLoadContents().has(item);
  }

  /** Whether `item` is to hand: held, worn or in a pocket of either, and not shut in a load the hands carry. */
  carries(item: Item): boolean {
    let root = item;
    let at = this.locate(root);
    while (at?.kind === 'pocket') {
      root = at.owner;
      at = this.locate(root);
    }
    return at?.kind === 'worn' || (at?.kind === 'hand' && (root === item || !loadBundle(this.registry, root)));
  }

  /**
   * Why nothing goes into `item`: it is, or is held in, a cargo space that is off its vehicle. Every way of adding to a
   * container, a vessel or a device asks here.
   */
  takesNothing(
    item: Item,
    lookup: (item: Item) => Location | undefined = (owned) => this.locate(owned),
  ): string | undefined {
    for (let around: Item | undefined = item; around; ) {
      const at = lookup(around);
      if (at && at.kind !== 'vehicle' && defOf(this.registry, around.type).vehicle?.cargoSpace) {
        return coreMessage(this.registry, 'takesNothingOffVehicle');
      }
      around = at && 'owner' in at ? at.owner : undefined;
    }
    return undefined;
  }

  private targetTakesNothing(target: Target): string | undefined {
    return target.kind === 'pocket' ? this.takesNothing(target.owner) : undefined;
  }

  /** Why `item` can't go into a container, for what either is as a cargo space off its vehicle. */
  private looseCargoRefusal(item: Item, target: Target): string | undefined {
    const stowed = target.kind !== 'pile' && loadBundle(this.registry, item);
    return this.targetTakesNothing(target) ?? (stowed ? coreMessage(this.registry, 'loadNotStowed') : undefined);
  }

  /** Why an item can't leave where it is, or can't go into the target whatever room it has. */
  private moveEndsRefusal(item: Item, from: Location, target: Target): string | undefined {
    return this.heldRefusal(item, from) ?? this.targetTakesNothing(target);
  }

  /** Why a cargo space itself can't be handled onto or off a vehicle. */
  private handledCargoRefusal(item: Item): string | undefined {
    if (defOf(this.registry, item.type).vehicle?.cargoSpace && !item.cargo) {
      return coreMessage(this.registry, 'partDoesNotFit');
    }
    return tooHeavyForHands(this.registry, item) ? coreMessage(this.registry, 'loadTooHeavy') : undefined;
  }

  /** Engine validation text names internals, so a rejected build is refused with the operation's content line. */
  private replaceVehicle(
    vehicleId: number,
    build: VehicleInstance,
    refusal: 'partDoesNotFit' | 'partSupportsOthers',
  ): string | undefined {
    try {
      this.vehicles.replace(this.registry, vehicleId, build);
      return undefined;
    } catch {
      return coreMessage(this.registry, refusal);
    }
  }

  private endVehicle(vehicleId: number): string | undefined {
    try {
      this.vehicles.end(vehicleId);
      return undefined;
    } catch {
      return coreMessage(this.registry, 'gone');
    }
  }

  private vehicleBuild(
    vehicle: VehicleInstance,
    fittings: VehicleInstance['fittings'],
    { endsJob }: { endsJob: boolean },
  ): VehicleInstance {
    const { work, ...build } = vehicle;
    return {
      ...build,
      ...(work && !endsJob && { work }),
      origin: [...vehicle.origin],
      sites: vehicle.sites.map(copyVehiclePlacement),
      fittings: fittings.map((entry) => copyVehicleFitting(entry, entry.item)),
    };
  }

  private installVehiclePart(
    vehicle: VehicleInstance,
    placement: VehicleInstance['sites'][number],
    item: Item,
    { vehicleId, finishes }: { vehicleId: number; finishes: boolean },
  ): string | undefined {
    const from = this.locate(item);
    if (!from || from.kind === 'vehicle' || vehicle.fittings.some(({ id }) => id === placement.id)) {
      return coreMessage(this.registry, 'gone');
    }
    // A finishing job's spare is held by that job alone, which leaves with this change and takes its hold with it.
    const held = finishes ? undefined : this.fittingSourceRefusal(item);
    if (held) {
      return held;
    }
    if (finishes) {
      this.settleFood(item, from);
    }
    const refusal = this.replaceVehicle(
      vehicleId,
      this.vehicleBuild(vehicle, [...vehicle.fittings, { ...copyVehiclePlacement(placement), item }], {
        endsJob: finishes,
      }),
      'partDoesNotFit',
    );
    if (refusal) {
      return refusal;
    }
    if (!finishes) {
      this.remove(from);
    }
    this.version += 1;
    this.settleLead();
    return undefined;
  }

  private removeVehiclePart(vehicle: VehicleInstance, item: Item, request: VehicleTransfer): string | undefined {
    const { fittingId, output, vehicleId, workUid } = request;
    const finishes = workUid !== undefined;
    const fitted = vehicle.fittings.find(({ id }) => id === fittingId);
    if (!fitted || fitted.item !== item || !output) {
      return coreMessage(this.registry, 'gone');
    }
    if (vehicle.fittings.some((entry) => entry.supportedBy.includes(fittingId))) {
      return coreMessage(this.registry, 'partSupportsOthers');
    }
    const kept = vehicle.fittings.filter((entry) => entry !== fitted);
    const placement = this.planAdd(item, output);
    if (!placement.ok) {
      return placement.reason;
    }
    this.settleFood(item, this.locate(item));
    // The last part out ends the build: an assembly is its parts, so none left means no vehicle left.
    const refusal =
      kept.length === 0
        ? this.endVehicle(vehicleId)
        : this.replaceVehicle(vehicleId, this.vehicleBuild(vehicle, kept, { endsJob: finishes }), 'partSupportsOthers');
    if (refusal) {
      return refusal;
    }
    this.forgetEmptiedSize(item);
    if (placement.merge) {
      this.mergeStack(placement.merge, item);
    } else {
      this.put(item, output, placement.at);
    }
    this.version += 1;
    return undefined;
  }

  vehicleService(
    vehicleId: number,
    fittingId: string,
    itemUid: number,
  ): Readonly<{ timeGameMinutes: GameSeconds; qualities: Readonly<Record<string, number>> }> | undefined {
    const vehicle = this.vehicles.get(vehicleId);
    const target =
      vehicle?.fittings.find(({ id }) => id === fittingId) ?? vehicle?.sites.find(({ id }) => id === fittingId);
    return target ? this.vehiclePlacementService(vehicleId, target, itemUid) : undefined;
  }

  vehiclePlacementService(
    vehicleId: number,
    target: VehicleWorkTarget,
    itemUid: number,
  ): ReturnType<Inventory['vehicleService']> {
    return this.vehiclePlacementRefusal(vehicleId, target, itemUid)
      ? undefined
      : this.vehicleAskedService(vehicleId, target, itemUid);
  }

  /**
   * What the work at `target` asks: the site's own, else the add-on part's. Whether the part goes there is not asked, so
   * a caller that has just had `vehiclePlacementRefusal`'s answer does not have it worked out twice.
   */
  vehicleAskedService(
    vehicleId: number,
    target: VehicleWorkTarget,
    itemUid: number,
  ): ReturnType<Inventory['vehicleService']> {
    const site = this.vehicles.get(vehicleId)!.sites.find(({ id }) => id === target.id);
    return site?.service ?? this.registry.items.get(this.itemByUid(itemUid)!.type)!.vehicle!.service;
  }

  private supportsVehiclePlacement(
    vehicle: VehicleInstance,
    target: VehicleWorkPlacement,
    part: NonNullable<ItemDef['vehicle']>,
  ): boolean {
    return (
      (!part.addon || target.supportedBy.length > 0) &&
      target.supportedBy.every((support) =>
        vehicle.fittings.some(
          ({ id, item }) =>
            id === support &&
            (!part.addon || this.registry.items.get(item.type)?.vehicle?.capabilities.includes(part.addon.requires)),
        ),
      )
    );
  }

  /**
   * Why a part can never go on a vacant place: the two mounts differ, and both have a name to say. Undefined where the
   * place is taken or either has none.
   */
  vehicleMountRefusal(vehicleId: number, target: VehicleWorkTarget, itemUid: number): string | undefined {
    const vehicle = this.vehicles.get(vehicleId);
    const item = this.itemByUid(itemUid);
    const part = item && this.registry.items.get(item.type)?.vehicle;
    const service = vehicle?.sites.find(({ id }) => id === target.id)?.service ?? part?.service;
    if (!(part?.mount && service) || part.mount === service.mount) {
      return undefined;
    }
    if (vehicle!.fittings.some(({ id }) => id === target.id)) {
      return undefined;
    }
    const theirs = this.registry.vehicleMounts.get(part.mount);
    const ours = this.registry.vehicleMounts.get(service.mount);
    return theirs && ours && coreMessage(this.registry, 'wrongMount', { part: theirs.name, place: ours.name });
  }

  vehiclePlacementRefusal(vehicleId: number, target: VehicleWorkTarget, itemUid: number): string | undefined {
    const vehicle = this.vehicles.get(vehicleId);
    const item = this.itemByUid(itemUid);
    const part = item && this.registry.items.get(item.type)?.vehicle;
    const site = vehicle?.sites.find(({ id }) => id === target.id);
    const service = site?.service ?? part?.service;
    if (!(vehicle && item && service)) {
      return coreMessage(this.registry, 'gone');
    }
    const refusal = this.movingRefusal(vehicleId) ?? this.handledCargoRefusal(item);
    if (refusal) {
      return refusal;
    }
    if (
      !validVehicleWorkPlacement(target) ||
      item.count !== 1 ||
      vehicle.fittings.some(({ id, item: owned }) => id === target.id && owned.uid !== itemUid) ||
      (site?.service && !sameVehiclePlacement(site, target))
    ) {
      return coreMessage(this.registry, 'partDoesNotFit');
    }
    if (part?.mount !== service.mount) {
      return this.vehicleMountRefusal(vehicleId, target, itemUid) ?? coreMessage(this.registry, 'partDoesNotFit');
    }
    if (!this.supportsVehiclePlacement(vehicle, target, part)) {
      return coreMessage(this.registry, 'partNeedsSupport');
    }
    const stands = Boolean(site?.service || part.addon) && this.fitsAmongParts(vehicleId, target, item, site?.drive);
    return stands ? undefined : coreMessage(this.registry, 'partDoesNotFit');
  }

  /**
   * Whether `item` fits at `target` beside the build's other parts: on it nowhere else, clear of their cargo spaces,
   * and able to carry the drive link `drive` its site is wired with and the links of the sites it feeds, as
   * `vehicleTransfer` fits it.
   */
  private fitsAmongParts(
    vehicleId: number,
    target: VehicleWorkTarget,
    item: Item,
    drive: VehicleInstance['sites'][number]['drive'],
  ): boolean {
    const vehicle = this.vehicles.get(vehicleId)!;
    const fitted = vehicle.fittings.find(({ item: owned }) => owned.uid === item.uid);
    if (fitted && (fitted.id !== target.id || !sameVehiclePlacement(fitted, target))) {
      return false;
    }
    // Equal spares fit alike, so the answer is kept by shape for as long as the build stands as it is.
    const key = JSON.stringify([target, item.type, item.cargo, drive, fitted?.id]);
    return this.fits.get(this.vehicles, vehicleId, key, () => this.fitsBeside(vehicle, target, item, drive));
  }

  private fitsBeside(
    vehicle: VehicleInstance,
    target: VehicleWorkTarget,
    item: Item,
    drive: VehicleInstance['sites'][number]['drive'],
  ): boolean {
    const present = vehicle.fittings
      .filter(({ item: owned }) => owned.uid !== item.uid)
      .map((entry) =>
        placeFitting(this.registry, {
          id: entry.id,
          ...copyVehicleWorkPlacement(entry),
          ...(entry.drive ? { drive: entry.drive } : {}),
          part: entry.item.type,
          ...(entry.item.cargo ? { cargo: [...entry.item.cargo] } : {}),
        }),
      );
    const candidate = placeFitting(this.registry, {
      ...target,
      ...(drive ? { drive } : {}),
      part: item.type,
      ...(item.cargo ? { cargo: [...item.cargo] } : {}),
    });
    return (
      !fitIssue(present, candidate, claimed(this.registry.inventory, 'player')!.cellMetres) &&
      admitDrive(vehicle.sites, [...present, candidate]).ok
    );
  }

  /** `rest` says where the build comes to stand, once it is known what it is made of. */
  registerVehicle(
    spec: FactoryVehicleSpec,
    absent: readonly string[] = [],
    inputs: FactoryVehicleInputs = {},
    rest: (build: VehicleInstance) => Vec3 = (build) => build.origin,
  ): number {
    const existing = this.vehicles.idForPlacementKey(spec.placementKey);
    if (existing !== undefined) {
      return existing;
    }
    this.settleProcesses();
    const firstUid = this.factory.next;
    const built = this.factoryVehicle(spec, { ...inputs, absent, firstUid });
    const vehicle = { ...built, origin: rest(built) };
    const { state, shut, wear, liquids, charge, open } = inputs;
    const vehicleId = this.vehicles.add(this.registry, vehicle, {
      firstUid,
      ...(state !== undefined && { state }),
      ...(shut && shut.length > 0 && { shut: [...shut] }),
      // Copied, since what is kept is frozen and these belong to the caller.
      ...(absent.length > 0 && { absent: [...absent] }),
      ...(wear && Object.keys(wear).length > 0 && { wear: { ...wear } }),
      ...(liquids && Object.keys(liquids).length > 0 && { liquids: structuredClone(liquids) }),
      ...(charge && Object.keys(charge).length > 0 && { charge: { ...charge } }),
      ...(open && open.length > 0 && { open: [...open] }),
    });
    this.version += 1;
    return vehicleId;
  }

  /**
   * The build a blueprint and factory inputs make, its items numbered from `firstUid` and owned by nothing yet. The
   * same arguments make the same build, uids included, which is what lets a save leave an unchanged one out
   * (`vehicleInstances.ts`, `saveState`).
   */
  factoryVehicle(spec: FactoryVehicleSpec, inputs: VehicleFactory): VehicleInstance {
    const { firstUid, state: stateId, shut = [] } = inputs;
    const blueprint = this.registry.vehicleBlueprints.get(spec.blueprint);
    const named = [
      ...(inputs.absent ?? []),
      ...Object.keys(inputs.wear ?? {}),
      ...Object.keys(inputs.liquids ?? {}),
      ...Object.keys(inputs.charge ?? {}),
      ...(inputs.open ?? []),
      ...shut,
    ];
    if (!blueprint || named.some((id) => !blueprint.fittings.some((fitting) => fitting.id === id))) {
      throw new Error('Invalid vehicle factory build');
    }
    const state = stateId === undefined ? undefined : this.registry.vehicleStates.get(stateId);
    if (stateId !== undefined && !state) {
      throw new Error(`Invalid vehicle factory state "${stateId}"`);
    }
    const drawn =
      state &&
      drawVehicleState(
        this.registry,
        { state, blueprint, placementKey: spec.placementKey, hand: { ...inputs, removed: inputs.absent } },
        this.worldSeed("A parked vehicle's state"),
      );
    const { absent = [], wear = {}, liquids = {}, charge = {} } = drawn ? { ...drawn, absent: drawn.removed } : inputs;
    const open = (drawn ?? inputs).open ?? [];
    const factory = firstUid === this.factory.next ? this.factory : new ItemFactory(firstUid);
    return {
      ...spec,
      origin: [...spec.origin],
      sites: blueprintSites(blueprint),
      fittings: blueprint.fittings
        .filter(({ id }) => !absent.includes(id))
        .map((fitting) => {
          const item = fitting.cargo
            ? cargoSpaceItem(factory, this.registry, fitting.part, fitting.cargo)
            : factory.create(this.registry, fitting.part);
          if (fitting.finish !== undefined) {
            item.finish = fitting.finish;
          }
          const worn = wear[fitting.id];
          if (worn !== undefined) {
            item.condition = 1 - worn;
          }
          const held = liquids[fitting.id];
          if (held !== undefined) {
            item.liquidContents = { kind: 'filled', ...held };
          }
          const share = charge[fitting.id];
          if (share !== undefined) {
            item.batteryMicrojoules = Math.floor(share * batteryCapacityMicrojoules(this.registry, item.type)!);
          }
          this.stowLoadOut(item, fitting, { placementKey: spec.placementKey, factory, gone: drawn?.unstowed });
          const stands = open.includes(fitting.id) && !shut.includes(fitting.id);
          return { ...copyVehiclePlacement(fitting), ...(stands && { open: true as const }), item };
        }),
    };
  }

  /**
   * A factory load-out is required stock, so a slot that will not seat its item throws. A stowed vessel's fill is drawn
   * from the world seed and its vehicle's, fitting's and slot's identity, so a world always builds the same load-out.
   * Slots fill in the order of the part's pockets, which content hashes, unlike the order of a `stowed` object's keys.
   */
  private stowLoadOut(
    owner: Item,
    { id, stowed = {}, stowedFill = {} }: VehicleFittingDef,
    {
      placementKey,
      factory,
      gone,
    }: {
      readonly placementKey: string;
      readonly factory: ItemFactory;
      readonly gone?: ReadonlySet<string> | undefined;
    },
  ): void {
    const pockets = defOf(this.registry, owner.type).container?.pockets ?? [];
    const unseated = new Set(Object.keys(stowed).filter((slot) => !gone?.has(stowedKey(id, slot))));
    for (const [pocket, { slot }] of pockets.entries()) {
      if (slot === undefined || !unseated.has(slot)) {
        continue;
      }
      const type = stowed[slot]!;
      const item = factory.create(this.registry, type);
      const spread = stowedFill[slot];
      if (spread !== undefined) {
        drawInitialFill(
          this.registry,
          item,
          spread,
          Rng.stream(this.worldSeed('A drawn load-out fill'), loadOutFillStreamId(placementKey, id, slot)),
        );
      }
      if (this.add(item, { kind: 'pocket', owner, pocket })) {
        unseated.delete(slot);
      }
    }
    const [left] = unseated;
    if (left !== undefined) {
      throw new Error(`"${owner.type}" slot "${left}" does not seat its load-out "${stowed[left]}"`);
    }
  }

  private worldSeed(forWhat: string): number {
    const { seed } = this.entities;
    if (seed === undefined) {
      throw new Error(`${forWhat} needs a world seed; give these block entities one`);
    }
    return seed;
  }

  /** Required stock must fit rather than silently losing an authored item; origin claims prevent re-seeding. */
  furnish(
    spec: Parameters<BlockEntities['add']>[0],
    loot: readonly Rolled[] = [],
    surfaceLoot: readonly Rolled[] = [],
    fixedCount = 0,
  ): BlockEntity | undefined {
    return this.furnishStock({ spec, loot, surfaceLoot, fixedCount });
  }

  /**
   * `furnish` for a spawn's stock, reporting each item's outcome as it meets one, so a failure still leaves the
   * outcomes of the items before it. An authored corpse takes everything it is handed, in a pocket or in its carry.
   */
  furnishStock(
    {
      spec,
      loot,
      surfaceLoot = [],
      fixedCount = 0,
    }: Readonly<Pick<FurnitureSpawn, 'spec' | 'fixedCount'>> & {
      readonly loot: readonly Rolled[];
      readonly surfaceLoot?: readonly Rolled[];
    },
    outcomes: FurnishOutcome[] = [],
  ): BlockEntity | undefined {
    const authored = this.registry.furniture.get(spec.type)?.corpse;
    if (authored) {
      const originKey = spec.pos.join(',');
      if (this.deadBodyOrigins.has(originKey)) {
        return undefined;
      }
      this.deadBodyOrigins.set(originKey, { pos: [...spec.pos], id: this.nextDeadBodyId });
      this.furnishDeadBody(authored, spec, loot, surfaceLoot);
      outcomes.push(
        ...loot.map((_, index): FurnishOutcome => ({ store: 'loot', index, placed: true })),
        ...surfaceLoot.map((_, index): FurnishOutcome => ({ store: 'surface', index, placed: true })),
      );
      return undefined;
    }
    const entity = this.entities.add(spec);
    if (!entity) {
      return undefined;
    }
    for (const [index, rolled] of loot.entries()) {
      const item = this.createRolled(rolled);
      const placed = (entity.pockets ?? []).some((_, pocket) => this.add(item, { kind: 'furniture', entity, pocket }));
      outcomes.push({ store: 'loot', index, placed });
      if (!placed && index < fixedCount) {
        throw new Error(`fixed item "${rolled.type}" does not fit in its furniture "${spec.type}"`);
      }
    }
    if (surfaceLoot.length > 0) {
      const pos = furnitureSurfacePosition(entity);
      for (const [index, rolled] of surfaceLoot.entries()) {
        const placed = this.add(this.createRolled(rolled), { kind: 'pile', pos });
        outcomes.push({ store: 'surface', index, placed });
        if (!placed) {
          throw new Error(`fixed surface item "${rolled.type}" does not fit on its furniture`);
        }
      }
    }
    return entity;
  }

  private furnishDeadBody(
    authored: { figure: string; worn: string[] },
    spec: EntitySpec,
    loot: readonly Rolled[],
    surfaceLoot: readonly Rolled[],
  ) {
    const worn: WornItems<Item> = {};
    for (const type of authored.worn) {
      const item = this.create(type);
      const slot = wornSlotOf(this.registry, item);
      if (!slot || wornOccupancyIssue(this.registry, slot, item) || worn[slot]) {
        throw new Error('Invalid authored body wear');
      }
      worn[slot] = item;
    }
    const facing = { n: [0, 0, -1], e: [1, 0, 0], s: [0, 0, 1], w: [-1, 0, 0] }[spec.facing] as Vec3;
    const record: DeadBody = {
      id: this.nextDeadBodyId,
      rotAtSimTimestamp: claimed(this.registry.inventory, 'player')!.deadBodies.rotSimSeconds,
      look: { figure: authored.figure, type: spec.type },
      body: {
        pos: authoredBodyPos(spec),
        vel: [0, 0, 0],
        ...humanBodyDimensions(1),
        onGround: false,
      },
      facing,
      wounds: {},
      severed: [],
      carved: [],
      worn,
      carry: [],
      searched: false,
    };
    this.nextDeadBodyId += 1;
    this.deadBodies.set(record.id, record);
    for (const rolled of [...loot, ...surfaceLoot]) {
      const item = this.createRolled(rolled);
      const stored = Object.values(worn).some(
        (owner) =>
          owner && (owner.pockets ?? []).some((_, pocket) => this.add(item, { kind: 'pocket', owner, pocket })),
      );
      if (!stored) {
        record.carry.push(item);
      }
    }
    this.enforceBodyBudget();
    this.version += 1;
  }

  /** Places a worldgen furniture spawn whole: its piece, its loot and its starting wear. */
  furnishSpawn(spawn: FurnitureSpawn, outcomes?: FurnishOutcome[]): BlockEntity | undefined {
    const { wear } = spawn;
    const entity = this.furnishStock(spawn, outcomes);
    if (entity && wear !== undefined) {
      if (wear === 1) {
        // A fixture starts at a retained ruin, not at a new destruction event that releases its internals.
        this.entities.ruin(entity);
      } else {
        this.entities.wear(entity, wear);
      }
    }
    return entity;
  }

  /** The rolled item, filled into its holder when it comes packaged. */
  createRolled({ holder, ...rolled }: Rolled): Item {
    const item = this.rolledItem(rolled);
    return holder === undefined ? item : packed(this.factory, this.registry, holder, item);
  }

  private rolledItem({
    type,
    count,
    condition,
    paperMap,
    fitted,
    charge,
    craftedLiquids,
    liquidContents,
    cartridges,
    fittedCartridges,
  }: Omit<Rolled, 'holder'>): Item {
    const item = this.factory.create(this.registry, type, count, {
      condition,
      ...(paperMap === undefined ? {} : { paperMap }),
    });
    if (cartridges !== undefined) {
      item.cartridges = [...cartridges];
    }
    if (craftedLiquids !== undefined) {
      item.craftedLiquids = craftedLiquids.map((amount) => ({ ...amount }));
    }
    if (liquidContents !== undefined) {
      item.liquidContents = { ...liquidContents };
    }
    for (const [slot, child] of Object.entries(fitted ?? {})) {
      this.fitSlot(item, slot, this.create(child));
    }
    for (const [slot, rounds] of Object.entries(fittedCartridges ?? {})) {
      item.slots![slot]!.cartridges = [...rounds];
    }
    if (charge !== undefined) {
      for (const consumable of [item, ...Object.values(item.slots ?? {})]) {
        const capacity = defOf(this.registry, consumable.type).consumable?.capacity;
        if (capacity !== undefined) {
          consumable.charges = charge * capacity;
        }
      }
    }
    return item;
  }

  actorItems: () => Iterable<readonly [number, Pick<Actor, 'worn' | 'carry'>]> = () => [];

  validateActorItems(actors: readonly { id: number; actor: ActorState }[]): void {
    validateInventoryTree(this.registry, this.snapshotState(), this.vehicles.snapshotState(), { actors });
  }

  /** The sole live item-tree projection; callers hold UIDs, not ownership caches. */
  items() {
    const inventory = this;
    function* roots() {
      yield* itemRoots<Item, Pile, BlockEntity>({
        hands: inventory.hands,
        worn: inventory.worn,
        mounted: inventory.mounted,
        actors: inventory.actorItems(),
        bodies: inventory.deadBodies,
        get piles() {
          return inventory.piles.values();
        },
        get entities() {
          return inventory.entities.records;
        },
        vehicles: inventory.vehicles.records,
        buried: inventory.burial?.itemRoots ?? [],
        pendingPiles: inventory.pendingPiles.values(),
      });
    }
    return walkItemTree(roots());
  }

  /** Items in hand or worn, with what they carry: the ones a tool job can use, in definition-id order so the pick is stable. */
  carriedTools(): Item[] {
    return this.carriedTree()
      .map(({ item }) => item)
      .sort((a, b) => compareCodeUnits(a.type, b.type));
  }

  itemByUid(uid: number): Item | undefined {
    for (const { item } of this.items()) {
      if (item.uid === uid) {
        return item;
      }
    }
    return undefined;
  }

  quickbarOrigin(item: Item): TargetState | undefined {
    const target = this.quickbarOrigins.get(item.uid);
    return target === undefined ? undefined : structuredClone(target);
  }

  targetState(target: Target): TargetState {
    switch (target.kind) {
      case 'face':
        return { kind: 'face', anchor: structuredClone(target.anchor) };
      case 'hand':
        return { ...target };
      case 'worn':
        return { kind: 'worn' };
      case 'pocket':
        return { kind: 'pocket', ownerUid: target.owner.uid, pocket: target.pocket, ...spotPart(target) };
      case 'pile':
        return { kind: 'pile', pos: [...target.pos], ...spotPart(target) };
      case 'furniture':
        return { kind: 'furniture', entityUid: target.entity.uid, pocket: target.pocket, ...spotPart(target) };
      default:
        throw new Error(`Unknown target kind ${String((target as { kind: string }).kind)}`);
    }
  }

  targetForLocation(location: Location): Target {
    switch (location.kind) {
      case 'face':
        return { kind: 'face', anchor: structuredClone(location.mounted.anchor) };
      case 'hand':
        return { kind: 'hand', side: location.side };
      case 'worn':
        return { kind: 'worn' };
      case 'pocket':
        return {
          kind: 'pocket',
          owner: location.owner,
          pocket: location.pocket,
          ...(spotOf(location) ? { at: spotOf(location)! } : {}),
        };
      case 'pile':
        return {
          kind: 'pile',
          pos: [...location.pile.pos],
          ...(spotOf(location) ? { at: spotOf(location)! } : {}),
        };
      case 'furniture':
        return {
          kind: 'furniture',
          entity: location.entity,
          pocket: location.pocket,
          ...(spotOf(location) ? { at: spotOf(location)! } : {}),
        };
      case 'bodyWorn':
      case 'bodyCarry':
      case 'actorWorn':
      case 'actorCarry':
        throw new Error('Body equipment has no receiving target');
      case 'buried':
        throw new Error('Buried items have no handling target');
      case 'pendingPile':
        throw new Error('A pending pile has no handling target');
      case 'work':
        throw new Error('Work inputs have no independent target');
      case 'pieceWork':
      case 'vehicleWork':
        throw new Error('A world job has no independent target');
      case 'slot':
      case 'vehicle':
      case 'housing':
        throw new Error('A fitted item has no independent target');
      case 'cable':
        throw new Error('A laid cable has no independent target');
      default:
        throw new Error(`Unknown location kind ${String((location as { kind: string }).kind)}`);
    }
  }

  resolveTarget(state: TargetState): Target | undefined {
    switch (state.kind) {
      case 'face':
        return { kind: 'face', anchor: structuredClone(state.anchor) };
      case 'hand':
        return { ...state };
      case 'worn':
        return { kind: 'worn' };
      case 'pocket': {
        const owner = this.itemByUid(state.ownerUid);
        return owner ? { kind: 'pocket', owner, pocket: state.pocket, ...spotPart(state) } : undefined;
      }
      case 'pile':
        return { kind: 'pile', pos: [...state.pos], ...spotPart(state) };
      case 'furniture': {
        const entity = this.entities.byUid(state.entityUid);
        return entity ? { kind: 'furniture', entity, pocket: state.pocket, ...spotPart(state) } : undefined;
      }
      default:
        throw new Error(`Unknown target kind ${String((state as { kind: string }).kind)}`);
    }
  }

  create(type: string, count = 1, condition = 1, madeAt = 0): Item {
    return this.factory.create(this.registry, type, count, { condition, madeAt });
  }

  createMany(type: string, count: number, condition = 1, madeAt = 0): Item[] {
    return this.factory.createMany(this.registry, type, count, { condition, madeAt });
  }

  /** Fills or empties an owner's slot with a loose, certified item; returns the item displaced. */
  fitSlot(owner: Item, slot: string, item: Item | undefined): Item | undefined {
    const { slots } = owner;
    const knownSlot = knownItemSlot(this.registry, owner.type, slot);
    if (!(slots && knownSlot) || (item && this.locate(item))) {
      throw new Error('Only a loose item fits a known slot');
    }
    const previous = slots[slot];
    if (item) {
      slots[slot] = item;
    } else {
      delete slots[slot];
    }
    const reason = slotsReason(this.registry, owner.type, slots);
    if (reason) {
      if (previous) {
        slots[slot] = previous;
      } else {
        delete slots[slot];
      }
      throw new Error(reason);
    }
    this.version += 1;
    return previous;
  }

  changeCondition(uid: number, delta: number): boolean {
    const item = this.itemByUid(uid);
    if (!(item && Number.isFinite(delta))) {
      return false;
    }
    const condition = Math.max(0, Math.min(1, item.condition + delta));
    if (condition !== item.condition) {
      item.condition = condition;
      this.version += 1;
    }
    return true;
  }

  name(item: Item): string {
    return instanceName(this.registry, item);
  }

  pileAt(pos: Readonly<Vec3>): Pile | undefined {
    return this.piles.get(pileKey(pos));
  }

  /** Ground spots a finishing job has admitted but not yet filled; another landing plan must leave them free. */
  reservedPlacements(pos: Readonly<Vec3>): Placed[] {
    const key = pileKey(pos);
    return this.pendingDrops.filter((drop) => pileKey(drop.pos) === key).map(({ item, spot }) => ({ item, ...spot }));
  }

  buryPile(pos: Readonly<Vec3>): ReturnType<typeof snapshotPlaced>[] {
    const pile = this.pileAt(pos);
    if (!pile) {
      return [];
    }
    const buried = pile.items.map((placed) => snapshotPlaced(placed, this.foodTime()));
    for (const placed of [...pile.items]) {
      this.remove({ kind: 'pile', pile, placed });
    }
    this.version += 1;
    return buried;
  }

  /** Moves piled items to other piles at the given spots, as when the furniture under them is moved. */
  shiftPiles(moves: readonly { placed: Placed; to: Vec3; at: Spot }[]): void {
    for (const { placed } of moves) {
      const pile = [...this.piles.values()].find((candidate) => candidate.items.includes(placed));
      if (!pile) {
        throw new Error(`Item ${placed.item.uid} is not piled`);
      }
      this.remove({ kind: 'pile', pile, placed });
    }
    for (const { placed, to, at } of moves) {
      this.put(placed.item, { kind: 'pile', pos: to }, at);
    }
    if (moves.length > 0) {
      this.version += 1;
    }
  }

  /** Lays items that are in no place, such as a destroyed piece's contents and debris, on piles at the given spots. */
  landLoose(drops: readonly { placed: Placed; to: Vec3; at: Spot }[]): void {
    for (const { placed, to, at } of drops) {
      this.put(placed.item, { kind: 'pile', pos: to }, at);
    }
    if (drops.length > 0) {
      this.version += 1;
    }
  }

  /** The grid of a pocket, from the owner's type. */
  pocketGrid(owner: Item, pocket: number): GridSize {
    const def = defOf(this.registry, owner.type);
    const container =
      owner.cargo && def.vehicle?.cargoSpace ? cargoGrid(owner.cargo, def.vehicle.cargoSpace) : def.container;
    const spec = container?.pockets[pocket];
    if (!spec) {
      throw new Error(`${owner.type} has no pocket ${pocket}`);
    }
    if (!spec.grid) {
      throw new Error(`${owner.type} pocket ${pocket} is a pile`);
    }
    return { w: spec.grid[0], h: spec.grid[1] };
  }

  pocketHandling(owner: Item, pocket: number): number {
    const def = defOf(this.registry, owner.type);
    const container =
      owner.cargo && def.vehicle?.cargoSpace ? cargoGrid(owner.cargo, def.vehicle.cargoSpace) : def.container;
    return container?.pockets[pocket]?.handlingSimSeconds ?? 0;
  }

  /** Where an item is, searching hands, worn items, piles and every pocket inside them. */
  locate(item: Item): Location | undefined {
    for (const entry of this.items()) {
      if (entry.item === item) {
        return entry.location;
      }
    }
    return undefined;
  }

  /** The top-level place a nested location belongs to; undefined when its owner is in no place. */
  private rootOf(
    location: Location,
    lookup: (item: Item) => Location | undefined = (owned) => this.locate(owned),
  ): Location | undefined {
    let at: Location | undefined = location;
    while (at && (at.kind === 'pocket' || at.kind === 'slot' || at.kind === 'work')) {
      at = lookup(at.owner);
    }
    return at;
  }

  /** Food in no place, as between leaving one owner and joining another, ages ambiently. */
  private foodRateAt(root: Location | undefined, food: Item): number {
    return root ? this.foodRate(root, food) : FOOD_EXPOSURE_DENOMINATOR;
  }

  /**
   * The command's food time, with power brought to it, for what settles or reads food to act on it. A question reads
   * `foodClock` alone, so that looking advances nothing.
   */
  private foodTime(): number | undefined {
    const at = this.foodClock();
    if (at !== undefined) {
      this.settlePower();
    }
    return at;
  }

  /**
   * Food's exposure for a description: no power is brought forward, so looking changes nothing. A change of rate since
   * power's last tick is not in it yet; a command reads `currentFood`.
   */
  shownFood(item: Item): FoodExposure | undefined {
    return this.foodAsAt(item, this.foodClock());
  }

  /** Food's exposure at the command time where it now is, without settling it. */
  currentFood(item: Item): FoodExposure | undefined {
    return this.foodAsAt(item, this.foodTime());
  }

  private foodAsAt(item: Item, at: number | undefined): FoodExposure | undefined {
    if (!item.foodExposure || at === undefined) {
      return item.foodExposure && { ...item.foodExposure };
    }
    const from = this.locate(item);
    return projectFoodExposure(item.foodExposure, at, this.foodRateAt(from && this.rootOf(from), item));
  }

  /** A question, asked by plans and previews alike: a command has brought power to now before it plans. */
  private readonly sameFood = (a: Item, b: Item): boolean =>
    this.foodClock() === undefined ? equalFoodExposure(a, b) : sameFoodExposure(this.shownFood(a), this.shownFood(b));

  /**
   * Delivers the old environment's aging to a subtree before its ownership changes, so the new environment affects
   * only later aging. `from` is where the subtree is, or undefined while it is in no place.
   */
  private settleFood(item: Item, from: Location | undefined): void {
    const food = [...subtreeItems(item)].filter((node) => node.foodExposure);
    if (food.length === 0) {
      return;
    }
    // Asked only for food, as it brings power to now: fuel taken by a fire must leave the network where it is.
    const at = this.foodTime();
    if (at === undefined) {
      return;
    }
    const root = from && this.rootOf(from);
    for (const node of food) {
      node.foodExposure = projectFoodExposure(node.foodExposure!, at, this.foodRateAt(root, node));
    }
  }

  /**
   * Settles what a piece's pockets hold up to `at` at `rate`, for a place whose rate changed at that time. The time is
   * given, and power is not brought to now, because power's own work calls this. Food already settled later stays as it
   * is: only a debug calendar jump puts the food clock ahead of power's.
   */
  ageFurnitureFood(entity: BlockEntity, at: number, rate: number): void {
    for (const grid of entity.pockets ?? []) {
      for (const placed of grid) {
        for (const node of subtreeItems(placed.item)) {
          if (node.foodExposure) {
            const to = Math.max(at, node.foodExposure.settledAtGameMilliseconds);
            node.foodExposure = projectFoodExposure(node.foodExposure, to, rate);
          }
        }
      }
    }
  }

  /** Settles a piece's pockets before it is relocated or destroyed; see `furnitureMove.ts`, `beforeRelocating`. */
  settleFurnitureFood(entity: BlockEntity): void {
    for (const [pocket, grid] of (entity.pockets ?? []).entries()) {
      for (const placed of grid) {
        this.settleFood(placed.item, { kind: 'furniture', entity, pocket, placed });
      }
    }
  }

  /** Items held or worn, top level only. */
  carried(): Item[] {
    return [...SIDES.map((s) => this.hands[s]), ...Object.values(this.worn)].filter((i): i is Item => i !== undefined);
  }

  /** Items held or worn, with everything inside them. */
  carriedTree() {
    const shut = this.heldLoadContents();
    return [
      ...walkItemTree(
        itemRoots<Item, Pile, BlockEntity>({ hands: this.hands, worn: this.worn, piles: [], entities: [] }),
      ),
    ].filter(({ item }) => !shut.has(item));
  }

  carriedByUid(uid: number): Item | undefined {
    for (const { item } of this.carriedTree()) {
      if (item.uid === uid) {
        return item;
      }
    }
    return undefined;
  }

  /** Grams held and worn, with everything inside. */
  carriedWeight(): number {
    return this.carried().reduce((sum, item) => sum + weightOf(this.registry, item), 0);
  }

  /** Net grams of lift in water from everything held and worn; negative pulls the swimmer down. */
  carriedLift(): number {
    return this.carried().reduce((sum, item) => sum + liftOf(this.registry, item), 0);
  }

  /** Transfers a released hand item into its landing pile before its visual arc begins. */
  throwToPile(
    item: Item,
    side: HandSide,
    target: Extract<Target, { kind: 'pile' }>,
  ): { ok: true; item: Item } | { ok: false; reason: string } {
    if (this.hands[side] !== item) {
      return { ok: false, reason: coreMessage(this.registry, 'leftHand') };
    }
    this.settleStanding();
    const placement = this.planAdd(item, target);
    if (!placement.ok) {
      return placement;
    }
    this.settleFood(item, { kind: 'hand', side });
    delete this.hands[side];
    this.quickbarOrigins.delete(item.uid);
    this.version += 1;
    if (placement.merge) {
      this.mergeStack(placement.merge, item);
      this.settleLead();
      return { ok: true, item: placement.merge };
    }
    this.put(item, target, placement.at);
    this.settleLead();
    return { ok: true, item };
  }

  private liquidEndpointRefusal(item: Item): LiquidTransferRefusal | undefined {
    const at = this.locate(item);
    if (!at) {
      return 'missing-endpoint';
    }
    const place = this.placeOf(at);
    if (!this.reachable(place)) {
      return 'unreachable';
    }
    if (this.loadMovingRefusal(item)) {
      return 'still-moving';
    }
    if (this.heldRefusal(item, at) || this.accessRefusal(place, undefined)) {
      return 'inaccessible';
    }
    return undefined;
  }

  private liquidReceiverRefusal(item: Item): LiquidTransferRefusal | undefined {
    return this.liquidEndpointRefusal(item) ?? (this.takesNothing(item) ? 'inaccessible' : undefined);
  }

  /**
   * A transfer also admits a fitted part's vessel: the liquid moves while the part stays fitted, so what holds the part
   * in place does not apply, and reach is to its filler cap. Craft draws and recovery receipts do not admit one.
   */
  private transferEndpointRefusal(item: Item): LiquidTransferRefusal | undefined {
    const at = this.locate(item);
    if (at?.kind !== 'vehicle') {
      return this.liquidEndpointRefusal(item);
    }
    if (!this.canReachFiller(at.vehicleId, at.fittingId)) {
      return 'unreachable';
    }
    return this.accessRefusal(this.placeOf(at), undefined) ? 'inaccessible' : undefined;
  }

  planLiquidDraws(
    draws: readonly { uid: number; liquid: string; volumeMicrolitres: number }[],
  ):
    | { ok: false; reason: LiquidTransferRefusal; uid: number; liquid: string }
    | { ok: true; balances: { item: Item; contents: NonNullable<Item['liquidContents']> }[] } {
    const totals = new Map<number, { liquid: string; volumeMicrolitres: number }>();
    for (const draw of draws) {
      const previous = totals.get(draw.uid);
      if (
        !Number.isSafeInteger(draw.volumeMicrolitres) ||
        draw.volumeMicrolitres <= 0 ||
        (previous && previous.liquid !== draw.liquid)
      ) {
        return { ok: false, reason: 'invalid-limit', uid: draw.uid, liquid: draw.liquid };
      }
      totals.set(draw.uid, {
        liquid: draw.liquid,
        volumeMicrolitres: (previous?.volumeMicrolitres ?? 0) + draw.volumeMicrolitres,
      });
    }
    const balances: { item: Item; contents: NonNullable<Item['liquidContents']> }[] = [];
    for (const [uid, draw] of totals) {
      const item = this.itemByUid(uid);
      const plan = planLiquidDraw(this.registry, item, draw.liquid, draw.volumeMicrolitres);
      if (!plan.ok) {
        return { ...plan, uid, liquid: draw.liquid };
      }
      const reason = this.liquidEndpointRefusal(item!);
      if (reason) {
        return { ok: false, reason, uid, liquid: draw.liquid };
      }
      balances.push({ item: item!, contents: plan.sourceContents });
    }
    return { ok: true, balances };
  }

  drawLiquids(
    draws: readonly { uid: number; liquid: string; volumeMicrolitres: number }[],
  ): ReturnType<Inventory['planLiquidDraws']> {
    const plan = this.planLiquidDraws(draws);
    if (!plan.ok) {
      return plan;
    }
    for (const { item, contents } of plan.balances) {
      item.liquidContents = { ...contents };
    }
    this.version += 1;
    return plan;
  }

  planLiquidReceipts(
    liquids: readonly LiquidAmount[],
    choices: LiquidRecoveryChoices = {},
  ):
    | { ok: false; reason: LiquidTransferRefusal; liquid?: string }
    | { ok: false; reason: 'spill-approval'; spills: LiquidAmount[] }
    | { ok: true; spills: LiquidAmount[]; balances: { item: Item; contents: NonNullable<Item['liquidContents']> }[] } {
    if (
      !validLiquidRecoveryChoices(liquids, choices) ||
      liquids.some(({ liquid }) => !this.registry.liquids.has(liquid))
    ) {
      return { ok: false, reason: 'invalid-limit' };
    }
    const spills: LiquidAmount[] = [];
    const balances: { item: Item; contents: NonNullable<Item['liquidContents']> }[] = [];
    for (const amount of liquids) {
      const uid = choices.receivers?.find(({ liquid }) => liquid === amount.liquid)?.uid;
      let accepted = 0;
      if (uid !== undefined) {
        const item = this.itemByUid(uid);
        const plan = planLiquidReceive(this.registry, item, amount.liquid, amount.volumeMicrolitres);
        if (!plan.ok) {
          return { ...plan, liquid: amount.liquid };
        }
        const reason = this.liquidReceiverRefusal(item!);
        if (reason) {
          return { ok: false, reason, liquid: amount.liquid };
        }
        ({ accepted } = plan);
        balances.push({ item: item!, contents: plan.receiverContents });
      }
      spills.push({ liquid: amount.liquid, volumeMicrolitres: amount.volumeMicrolitres - accepted });
    }
    if (
      spills.some(
        ({ liquid, volumeMicrolitres }) =>
          volumeMicrolitres >
          (choices.spillApproval?.find((approval) => approval.liquid === liquid)?.volumeMicrolitres ?? 0),
      )
    ) {
      return { ok: false, reason: 'spill-approval', spills };
    }
    return { ok: true, spills, balances };
  }

  liquidReceiptRefusal(plan: ReturnType<Inventory['planLiquidReceipts']>): string | undefined {
    if (plan.ok) {
      return undefined;
    }
    if (plan.reason === 'spill-approval') {
      return plan.spills
        .filter(({ volumeMicrolitres }) => volumeMicrolitres > 0)
        .map(({ liquid, volumeMicrolitres }) =>
          coreMessage(this.registry, 'recoverySpill', {
            liquid: this.registry.liquids.get(liquid)!.name,
            volume: volumeText(volumeMicrolitres / 1000),
          }),
        )
        .join('; ');
    }
    if (plan.reason === 'still-moving') {
      return actionText(this.registry).vehicleParts.stillMoving;
    }
    return plan.liquid
      ? coreMessage(this.registry, 'recoveryReceiverUnavailable', {
          liquid: this.registry.liquids.get(plan.liquid)!.name,
        })
      : coreMessage(this.registry, 'liquidTransferRefused');
  }

  updateRecovery(uid: number, choices: LiquidRecoveryChoices): string | undefined {
    const work = this.itemByUid(uid)?.work;
    if (work?.kind !== 'disassembly') {
      return coreMessage(this.registry, 'gone');
    }
    const next = {
      receivers: choices.receivers ?? work.receivers,
      spillApproval: choices.spillApproval ?? work.spillApproval,
    };
    const reason = this.liquidReceiptRefusal(this.planLiquidReceipts(work.liquids, next));
    if (reason) {
      return reason;
    }
    work.receivers = next.receivers.map((receiver) => ({ ...receiver }));
    work.spillApproval = next.spillApproval.map((approval) => ({ ...approval }));
    this.version += 1;
    return undefined;
  }

  receiveLiquids(
    liquids: readonly LiquidAmount[],
    choices: LiquidRecoveryChoices = {},
  ): ReturnType<Inventory['planLiquidReceipts']> {
    const plan = this.planLiquidReceipts(liquids, choices);
    if (plan.ok) {
      for (const { item, contents } of plan.balances) {
        item.liquidContents = { ...contents };
      }
      this.version += 1;
    }
    return plan;
  }

  planLiquidTransfer(
    sourceUid: number,
    receiverUid: number | undefined,
    limitMicrolitres?: number,
  ): LiquidTransferPlan {
    const source = this.itemByUid(sourceUid);
    const receiver = receiverUid === undefined ? undefined : this.itemByUid(receiverUid);
    const ends = vesselEnds(this.registry, source, receiver);
    if (!ends.ok) {
      return ends;
    }
    const plan = planLiquidTransfer(ends.source, ends.receiver, limitMicrolitres);
    if (!plan.ok) {
      return plan;
    }
    const reason = this.transferEndpointRefusal(source!) ?? this.transferEndpointRefusal(receiver!);
    if (reason || this.takesNothing(receiver!)) {
      return { ok: false, reason: reason ?? 'inaccessible' };
    }
    if (this.accessRefusal(this.placeOf(this.locate(source!)!), this.placeOf(this.locate(receiver!)!))) {
      return { ok: false, reason: 'inaccessible' };
    }
    return plan;
  }

  transferLiquid(sourceUid: number, receiverUid: number | undefined, limitMicrolitres?: number): LiquidTransferPlan {
    // Delayed handling commits quantities, never a previously computed balance.
    const plan = this.planLiquidTransfer(sourceUid, receiverUid, limitMicrolitres);
    if (!plan.ok) {
      return plan;
    }
    this.itemByUid(sourceUid)!.liquidContents = { ...plan.sourceContents };
    this.itemByUid(receiverUid!)!.liquidContents = { ...plan.receiverContents };
    this.version += 1;
    return plan;
  }

  /** Plans a pour from a vessel into an end kept elsewhere, such as a generator's tank. */
  planPourOut(sourceUid: number, receiver: LiquidEnd, limitMicrolitres?: number): LiquidTransferPlan {
    const source = this.itemByUid(sourceUid);
    const end = vesselEnd(this.registry, source);
    if (!end.ok) {
      return end;
    }
    const reason = this.transferEndpointRefusal(source!);
    return reason ? { ok: false, reason } : planLiquidTransfer(end.end, receiver, limitMicrolitres);
  }

  /** Takes a planned pour's volume out of the vessel; the caller owns the receiving end and must add the same. */
  pourOut(sourceUid: number, receiver: LiquidEnd, limitMicrolitres?: number): LiquidTransferPlan {
    const plan = this.planPourOut(sourceUid, receiver, limitMicrolitres);
    if (plan.ok) {
      this.itemByUid(sourceUid)!.liquidContents = { ...plan.sourceContents };
      this.version += 1;
    }
    return plan;
  }

  /** Checks a move and works out its handling time, without changing anything. */
  plan(item: Item, target: Target, wanted = item.count): Plan {
    const count = this.fitCount(item, target, wanted);
    if (!this.leavesAsSingles(item, target, count)) {
      return this.planMove(item, target, count);
    }
    // Pulling N out costs what moving the loose items that land would; a hand or worn slot takes one.
    return this.planMove(item, target, 1, this.singlesLanding(item, target, count));
  }

  /** What one drop press moves: a stockpile stack gives up one carried stack of it, anything else drops whole. */
  dropCount(item: Item): number {
    const def = defOf(this.registry, item.type);
    return def.stockpileStack === undefined ? item.count : Math.min(item.count, def.stack ?? 1);
  }

  /** How many of the singles a stack leaves as actually land in the target, as `moveSingles` places them. */
  private singlesLanding(item: Item, target: Target, count: number): number {
    if (!this.isStorageTarget(target)) {
      return 1;
    }
    const inside = (this.pocketsOf(target) ?? [])
      .flat()
      .map((p) => p.item)
      .filter((held) => held !== item);
    const room = Math.min(count, containerRoom(this.registry, this.containerOf(target), inside, item));
    const grid = this.layoutOf(target);
    const { at: _pinned, ...where } = target;
    const key = JSON.stringify(this.targetState(where));
    const batch = { shadow: new Map([[key, [...grid.placed]]]), joined: new Map<Item, number>(), key, grid };
    let landed = 0;
    while (landed < room && this.reserveUnit(batch, item, 1, this.stockpiles(target))) {
      landed += 1;
    }
    return Math.max(1, landed);
  }

  private planMove(item: Item, target: Target, count: number, repeats = 1): Plan {
    const from = this.locate(item);
    if (!from) {
      return coreRefusal(this.registry, 'gone');
    }
    const held = this.moveEndsRefusal(item, from, target);
    if (held) {
      return refuse(held);
    }
    if (!Number.isInteger(count) || count < 1 || count > item.count) {
      return coreRefusal(this.registry, 'partCount', { count: countText(count), total: countText(item.count) });
    }
    const handHeld = this.handMoveRefusal(item, from, target);
    if (handHeld) {
      return refuse(handHeld);
    }
    const { light } = defOf(this.registry, item.type);
    if (item.on && light?.burning?.stow === 'refuse' && target.kind !== 'hand' && target.kind !== 'pile') {
      return coreRefusal(this.registry, 'stillLit');
    }
    if (
      target.kind === 'furniture' &&
      target.entity.charging &&
      this.registry.furniture.get(target.entity.type)?.charger?.pocket === target.pocket
    ) {
      return coreRefusal(this.registry, 'inWork');
    }
    const source = this.placeOf(from);
    const destination = this.targetPlace(target);
    const [sourceReach, destinationReach] = [this.placeReach(source), this.placeReach(destination)];
    if (!(sourceReach === 'reached' && (destinationReach === 'reached' || this.dropLanding(target)))) {
      return coreRefusal(this.registry, this.outOfReachKey(sourceReach, destinationReach));
    }
    const access = this.moveAccessRefusal(from, target);
    if (access) {
      return refuse(access);
    }
    const placement = this.placement(item, target, count, from);
    const successfulPlacement = placement.ok ? placement : this.swapInstead(item, target, count, from);
    if (!successfulPlacement) {
      return placement;
    }
    return { ...successfulPlacement, ok: true, durationSimSeconds: this.handlingTime(item, from, target) * repeats };
  }

  /** Makes a move now if it's possible. Returns the plan it followed, or why not. */
  move(item: Item, target: Target, wanted = item.count): Plan {
    this.settleStanding();
    const plan = this.moveHeld(item, target, wanted);
    this.settleLead();
    return plan;
  }

  private moveHeld(item: Item, target: Target, wanted: number): Plan {
    const count = this.fitCount(item, target, wanted);
    if (this.leavesAsSingles(item, target, count)) {
      return this.moveSingles(item, target, count);
    }
    const plan = this.plan(item, target, count);
    if (!plan.ok) {
      return plan;
    }
    const from = this.locate(item)!;
    if (plan.swap) {
      return this.moveSwap({ item, otherItem: plan.swap, from, target, plan });
    }
    const origin = this.quickbarOriginOf(item, from);
    let moving = item;
    if (count < item.count) {
      moving = this.split(item, count, from);
    } else {
      this.remove(from);
    }
    if ((from.kind === 'furniture' || bodyKit(from)) && target.kind !== 'furniture') {
      this.countLooted(moving);
    }
    this.version += 1;
    if (plan.merge) {
      this.mergeStack(plan.merge, moving);
      if (count === item.count) {
        this.quickbarOrigins.delete(item.uid);
      }
      return plan;
    }
    this.put(moving, target, plan.at);
    if (target.kind === 'hand' && origin) {
      this.quickbarOrigins.set(moving.uid, structuredClone(origin));
    } else if (target.kind !== 'hand' && count === item.count) {
      this.quickbarOrigins.delete(item.uid);
    }
    return plan;
  }

  /** Read-only placement for a newly created, unlocated item (not a move admission). */
  planAdd(item: Item, target: Target): Plan {
    if (this.inJobPart(this.targetPlace(target))) {
      return refuse(coreMessage(this.registry, 'inWork'));
    }
    const shut = this.targetTakesNothing(target);
    if (shut) {
      return refuse(shut);
    }
    switch (target.kind) {
      case 'face':
        return this.facePlacement(item, target.anchor, item.count);
      case 'hand': {
        if (this.hands[target.side]) {
          return refuse('full');
        }
        const grip = this.loadGripRefusal(item, this.hands[other(target.side)]);
        return grip ? refuse(grip) : { ok: true, durationSimSeconds: 0 };
      }
      case 'worn': {
        const slot = wornSlotOf(this.registry, item);
        return slot && !this.worn[slot] && !this.wearRefusal(slot, item)
          ? { ok: true, durationSimSeconds: 0 }
          : refuse('full');
      }
      default:
        return this.storagePlacement(item, item.count, this.layoutOf(target), target);
    }
  }

  /** Places a new item that isn't anywhere yet (spawning, loot). Returns false when it doesn't fit. */
  add(item: Item, target: Target): boolean {
    this.settleStanding();
    const placement = this.planAdd(item, target);
    if (!placement.ok) {
      return false;
    }
    this.version += 1;
    if (placement.merge) {
      this.mergeStack(placement.merge, item);
    } else {
      this.put(item, target, placement.at);
    }
    return true;
  }

  private countLooted(item: Item): void {
    const alreadyCounted = Math.min(item.lootedCount ?? 0, item.count);
    const newlyCounted = item.count - alreadyCounted;
    if (newlyCounted > 0) {
      this.looted.set(item.type, (this.looted.get(item.type) ?? 0) + newlyCounted);
    }
    item.lootedCount = item.count;
  }

  /** Settles before copying, so the parts share the history they had together. */
  private split(item: Item, count: number, from: Location): Item {
    this.settleFood(item, from);
    if (from.kind === 'furniture') {
      this.entities.contentsChanged(from.entity);
    }
    return this.factory.split(item, count);
  }

  private mergeStack(target: Item, source: Item): void {
    this.settleFood(target, this.locate(target));
    this.settleFood(source, this.locate(source));
    if (!this.sameFood(target, source)) {
      throw new Error('Only an equal food cohort can join a stack');
    }
    if (!sameRecoveryState(target, source)) {
      throw new Error('Only equal unlit recovery states can join a stack');
    }
    target.count += source.count;
    const location = this.locate(target);
    if (location?.kind === 'furniture') {
      this.entities.contentsChanged(location.entity);
    }
    const lootedCount = (target.lootedCount ?? 0) + (source.lootedCount ?? 0);
    if (lootedCount > 0) {
      target.lootedCount = lootedCount;
    }
  }

  private validCraftPlan(
    plan: Extract<WorkPlan, { kind: 'craft' }>,
    repair?: import('./longAction.ts').CraftRepair,
  ): boolean {
    const recipe = this.registry.recipes.get(plan.recipe);
    if (!(recipe && validWorldDestination(plan.destination, recipe))) {
      return false;
    }
    if (repair && !this.validRepairPlan(plan, repair)) {
      return false;
    }
    const seen = new Set<number>();
    for (const { item, count } of plan.components) {
      if (!this.validCraftComponent(item, count, recipe.consumeFitted) || seen.has(item.uid)) {
        return false;
      }
      seen.add(item.uid);
    }
    return (
      !plan.tools.some((tool) => seen.has(tool.item.uid)) &&
      this.planLiquidDraws(
        plan.liquids.flatMap((draw) =>
          draw.sources.map((source) => ({
            uid: source.item.uid,
            liquid: draw.liquid,
            volumeMicrolitres: source.volumeMicrolitres,
          })),
        ),
      ).ok
    );
  }

  private validRepairPlan(
    plan: Extract<WorkPlan, { kind: 'craft' }>,
    repair: import('./longAction.ts').CraftRepair,
  ): boolean {
    const recipe = this.registry.recipes.get(plan.recipe)!;
    if (repair.target.kind === 'entity') {
      const entity = this.entities.byUid(repair.target.uid);
      return Boolean(
        entity &&
          entity.type === recipe.repair?.entity &&
          !this.entities.jobRefusal(entity) &&
          this.canReachEntity(entity) &&
          this.entities.canRepair(entity, repair.amount, repairCeiling(this.registry, recipe)),
      );
    }
    if (repair.target.kind === 'cell') {
      // Craft admission has the world's one answer; escrow validates only its own references.
      return Boolean(this.cellRepair && recipe.repair?.block);
    }
    const target = this.itemByUid(repair.target.uid);
    return Boolean(
      target &&
        this.locate(target)?.kind !== 'process' &&
        !plan.components.some(({ item }) => item.uid === target.uid) &&
        'item' in recipe.result &&
        target.type === recipe.result.item &&
        target.count === 1,
    );
  }

  private validCraftComponent(item: Item, count: number, consumeFitted = false): boolean {
    const location = this.locate(item);
    return (
      this.itemByUid(item.uid) === item &&
      location !== undefined &&
      !assemblyPart(location) &&
      !chargingBattery(location) &&
      craftComponentEligible(item, consumeFitted) &&
      Number.isSafeInteger(count) &&
      count >= 1 &&
      count <= item.count
    );
  }

  private validDisassemblyPlan(plan: Extract<WorkPlan, { kind: 'disassembly' }>): boolean {
    const location = this.locate(plan.source);
    return (
      this.itemByUid(plan.source.uid) === plan.source &&
      location !== undefined &&
      !assemblyPart(location) &&
      !chargingBattery(location) &&
      !plan.source.work &&
      isEmpty(plan.source) &&
      !(plan.receivers ?? []).some(({ uid }) => uid === plan.source.uid) &&
      this.planLiquidReceipts(plan.liquids, plan).ok
    );
  }

  /** Ownership only: what may stand in the way of removing the piece is its mover's to refuse. */
  private validPieceDisassemblyPlan(plan: Extract<WorkPlan, { kind: 'pieceDisassembly' }>): boolean {
    const { entity } = plan;
    return (
      this.entities.byUid(entity.uid) === entity &&
      !entity.carried &&
      !this.entities.jobRefusal(entity) &&
      this.canReachEntity(entity)
    );
  }

  /** Admission has already asked the world; escrow owns references, not a second reach or episode check. */
  private validCellDisassemblyPlan(plan: CellDisassemblyPlan): boolean {
    const { kind, block, epoch } = plan.target;
    // A clearing pins a stamped episode of its rubble; a tree or deposit is worked only while nothing has replaced the
    // cell.
    const untouched = { fell: this.felling, dig: this.digging };
    const owned = kind === 'rubble' ? this.rubble && epoch > 0 : untouched[kind] && epoch === 0;
    return Boolean(owned && this.registry.blockIds.has(block) && Number.isSafeInteger(epoch));
  }

  private validWorkPlan(plan: WorkPlan, repair?: import('./longAction.ts').CraftRepair, parts?: PartHosts): boolean {
    switch (plan.kind) {
      case 'craft':
        return this.validCraftPlan(plan, repair);
      case 'disassembly':
        return !repair && this.validDisassemblyPlan(plan);
      case 'pieceDisassembly':
        return !repair && this.validPieceDisassemblyPlan(plan);
      case 'cellDisassembly':
        return !repair && this.validCellDisassemblyPlan(plan);
      case 'partService':
        return !repair && this.validPartServicePlan(plan, parts);
      default:
        return false;
    }
  }

  /** Ownership only: the host can take the job, and a fit's spare can leave where it is. */
  private validPartServicePlan(plan: PartServicePlan, parts: PartHosts | undefined): boolean {
    const { site, spare } = plan;
    const spareFree = plan.operation === 'remove' || (spare !== undefined && !this.fittingSourceRefusal(spare));
    return Boolean(parts?.takes(site, plan.part)) && spareFree;
  }

  /**
   * Puts a new job where it lives, running or paused: a part job on its host, other world work on the piece it aims at
   * (`packages/deadvox/DESIGN.md`, "World repair selection"), and the rest in the dominant hand.
   */
  private holdWork(
    plan: WorkPlan,
    work: Item,
    { repair, parts }: { repair: import('./longAction.ts').CraftRepair | undefined; parts: PartHosts | undefined },
  ): void {
    if (plan.kind === 'partService') {
      parts!.hold(plan.site, work);
      return;
    }
    const aimed = repair?.target.kind === 'entity' ? this.entities.byUid(repair.target.uid) : undefined;
    const piece = plan.kind === 'pieceDisassembly' ? plan.entity : aimed;
    if (piece) {
      this.entities.hostWork(piece, work);
    } else {
      this.hands[dominantSide(this.character)] = work;
    }
  }

  /** The payload `beginWork` stores; restore checks the same shape with `validateWorkItem`. */
  private workPayload(
    plan: WorkPlan,
    components: Item[],
    repair?: import('./longAction.ts').CraftRepair,
  ): NonNullable<Item['work']> {
    if (plan.kind === 'pieceDisassembly') {
      return {
        kind: 'pieceDisassembly',
        furniture: plan.entity.type,
        ...(plan.boarding ? { boarding: plan.boarding } : {}),
        skillLevel: plan.skillLevel,
        toolLevels: { ...plan.toolLevels },
        outputs: plan.outputs.map((output) => ({ ...output })),
        ...unstarted(plan.timeGameMinutes),
        components,
      };
    }
    if (plan.kind === 'cellDisassembly') {
      return {
        kind: 'cellDisassembly',
        target: copyCellWorkTarget(plan.target),
        outputs: plan.outputs.map((output) => ({ ...output })),
        ...unstarted(plan.timeGameMinutes),
        components,
      };
    }
    if (plan.kind === 'partService') {
      return {
        kind: 'partService',
        site: savedSite(plan.site),
        operation: plan.operation,
        part: plan.part,
        ...unstarted(plan.timeGameMinutes),
        components,
      };
    }
    if (plan.kind === 'disassembly') {
      return {
        kind: 'disassembly',
        source: plan.source.type,
        operation: plan.operation,
        liquids: plan.liquids.map((liquid) => ({ ...liquid })),
        receivers: (plan.receivers ?? []).map((receiver) => ({ ...receiver })),
        spillApproval: (plan.spillApproval ?? []).map((approval) => ({ ...approval })),
        skillLevel: plan.skillLevel,
        toolLevels: { ...plan.toolLevels },
        gather: plan.gather,
        outputs: plan.outputs.map((output) => ({ ...output })),
        ...unstarted(plan.duration),
        components,
      };
    }
    const station = plan.workstation;
    return {
      kind: 'craft',
      recipe: plan.recipe,
      ...(station && isMachine(this.registry.furniture.get(station.type)!) ? { machine: station.uid } : {}),
      ...(plan.destination ? { destination: copyWorldDestination(plan.destination) } : {}),
      liquids: plan.liquids.map((draw) => ({
        group: draw.group,
        liquid: draw.liquid,
        volumeMicrolitres: draw.volumeMicrolitres,
        sources: draw.sources.map((source) => ({ uid: source.item.uid, volumeMicrolitres: source.volumeMicrolitres })),
      })),
      ...unstarted(plan.gather + plan.work),
      components,
      ...(repair ? { repairTarget: copyWorkTarget(repair.target), repairAmount: repair.amount } : {}),
    };
  }

  /** Whether restore would accept the work item this plan makes, judged before any input moves. */
  private restorableWork(plan: WorkPlan, repair?: import('./longAction.ts').CraftRepair): boolean {
    const components = ((): Item[] => {
      switch (plan.kind) {
        case 'craft':
          return plan.components.map(({ item, count }) => ({ ...item, count }));
        case 'disassembly':
          return [{ ...plan.source, count: 1 }];
        case 'partService':
          return plan.spare ? [{ ...plan.spare, count: 1 }] : [];
        default:
          return [];
      }
    })();
    const work = this.workPayload(plan, components, repair);
    try {
      validateWorkItem(this.registry, {
        uid: 0,
        type: workInProgressItem(this.registry).id,
        count: 1,
        condition: 1,
        work,
      });
      return true;
    } catch {
      return false;
    }
  }

  private escrowCraft(
    plan: Extract<WorkPlan, { kind: 'craft' }>,
    work: Item,
    repair?: import('./longAction.ts').CraftRepair,
  ): void {
    const components = plan.components.flatMap(({ item, count }) => {
      const from = this.locate(item)!;
      if (from.kind === 'hand') {
        this.quickbarOrigins.delete(item.uid);
      }
      const component = count < item.count ? this.split(item, count, from) : item;
      if (component === item) {
        this.remove(from);
      }
      if (from.kind === 'furniture') {
        this.countLooted(component);
      }
      const limit = itemStackLimit(defOf(this.registry, component.type));
      const parts = [component];
      while (component.count > limit) {
        parts.push(this.factory.split(component, limit));
      }
      return parts;
    });
    work.work = this.workPayload(plan, components, repair);
  }

  private escrowDisassembly(plan: Extract<WorkPlan, { kind: 'disassembly' }>, work: Item): void {
    const from = this.locate(plan.source)!;
    const input = plan.source.count > 1 ? this.split(plan.source, 1, from) : plan.source;
    if (input === plan.source) {
      this.remove(from);
    }
    if (from.kind === 'furniture') {
      this.countLooted(input);
    }
    work.work = this.workPayload(plan, [input]);
  }

  /** A fit holds its spare as the job's one component, so cancelling hands the same item back. */
  private escrowSpare(plan: PartServicePlan, spare: Item, work: Item): void {
    const from = this.locate(spare)!;
    this.remove(from);
    this.quickbarOrigins.delete(spare.uid);
    if (from.kind === 'furniture') {
      this.countLooted(spare);
    }
    work.work = this.workPayload(plan, [spare]);
  }

  /**
   * Whether the hands hold nothing but `taken`, the item Start escrows from them: a fit's own spare, since a player
   * picks the spare up to work on the piece (`packages/deadvox/docs/holdout.md`, "Supplies and progression").
   */
  handsFreeBut(taken?: Item): boolean {
    return [this.hands.left, this.hands.right].every((held) => !held || held === taken);
  }

  /**
   * Escrow through the mutation owner; no duplicate trees in the other hand or job. A job that lives on something
   * reserves it (`holdWork`); a part job needs `parts` to say what that is.
   */
  beginWork(plan: WorkPlan, repair?: import('./longAction.ts').CraftRepair, parts?: PartHosts): Item | undefined {
    this.settleStanding();
    if (!this.handsFreeBut(plan.kind === 'partService' ? plan.spare : undefined)) {
      return undefined;
    }
    if (!(this.validWorkPlan(plan, repair, parts) && this.restorableWork(plan, repair))) {
      return undefined;
    }
    const work = this.create(workInProgressItem(this.registry).id);
    if (plan.kind === 'craft') {
      this.escrowCraft(plan, work, repair);
    } else if (plan.kind === 'disassembly') {
      this.escrowDisassembly(plan, work);
    } else if (plan.kind === 'partService' && plan.spare) {
      this.escrowSpare(plan, plan.spare, work);
    } else {
      work.work = this.workPayload(plan, []);
    }
    this.holdWork(plan, work, { repair, parts });
    this.version += 1;
    this.settleLead();
    return work;
  }

  private workDrops(work: Item, outputs: readonly Item[], feet: Vec3): { item: Item; pos: Vec3; spot: Spot }[] {
    if (outputs.some((item) => !couldFit(this.registry, PILE_GRID, item))) {
      throw new Error('An input or result is too large to put down');
    }
    const drops: { item: Item; pos: Vec3; spot: Spot }[] = [];
    const grids = new Map<string, Placed[]>();
    const landings = dropSpots(feet).flatMap((spot) => {
      const landed = this.landing(spot);
      return landed ? [landed] : [];
    });
    if (outputs.length > 0 && landings.length === 0) {
      throw new Error(coreMessage(this.registry, 'noLanding'));
    }
    for (const item of outputs) {
      let found = false;
      const open = defOf(this.registry, item.type).vehicle?.cargoSpace
        ? landings.filter((pos) => !this.underVehicle(pos))
        : landings;
      for (const pos of open) {
        const placed = this.pilePlacements(pos).filter(({ item: existing }) => existing !== work);
        const spot = this.reserveSpot(grids, pileKey(pos), { size: PILE_GRID, placed }, item);
        if (spot) {
          drops.push({ item, pos, spot });
          found = true;
          break;
        }
      }
      if (!found) {
        throw new Error(coreMessage(this.registry, 'noGroundRoom'));
      }
    }
    return drops;
  }

  // Shadow occupancy reserves every placement of a batch before transferring any of them.
  private reserveSpot(shadow: Map<string, Placed[]>, key: string, grid: StorageLayout, item: Item): Spot | undefined {
    const placed = shadow.get(key) ?? [...grid.placed];
    shadow.set(key, placed);
    const spot = findSpot(this.registry, { size: grid.size, placed }, item);
    if (spot) {
      placed.push({ item, ...spot });
    }
    return spot;
  }

  /**
   * Plans moving each item into the first of its targets that still has room once the earlier items are in.
   * Each planned target pins the spot it reserved, so queued moves land where the batch planned them; a pin is
   * `reserved`, so a spot taken meanwhile fails the move instead of swapping out what took it.
   */
  planBatch(moves: readonly { item: Item; targets: readonly Target[] }[]): { item: Item; target: Target }[] {
    const shadow = new Map<string, Placed[]>();
    const joined = new Map<Item, number>();
    const admitted = new Map<string, Item[]>();
    return moves.flatMap(({ item, targets }) => {
      for (const target of targets) {
        const pinned = this.reserveBatchTarget({ shadow, joined, admitted }, item, target);
        if (pinned) {
          return [{ item, target: pinned }];
        }
      }
      return [];
    });
  }

  /** The target pinned to a stack with room left by the batch so far, else to a free spot it reserves. */
  private reserveBatchTarget(
    batch: { shadow: Map<string, Placed[]>; joined: Map<Item, number>; admitted: Map<string, Item[]> },
    item: Item,
    target: Target,
  ): Target | undefined {
    const { shadow, joined, admitted } = batch;
    if (!(this.isStorageTarget(target) && this.plan(item, target).ok)) {
      return undefined;
    }
    const { at: _pinned, ...where } = target;
    const key = JSON.stringify(this.targetState(where));
    const grid = this.layoutOf(target);
    const containerKey = this.batchContainerKey(target);
    const pending = admitted.get(containerKey) ?? [];
    const inside = (this.pocketsOf(target) ?? [])
      .flat()
      .map((p) => p.item)
      .filter((held) => held !== item);
    const count = Math.min(
      this.fitCount(item, target, item.count),
      containerRoom(this.registry, this.containerOf(target), [...inside, ...pending], item),
    );
    if (count <= 0) {
      return undefined;
    }
    shadow.set(key, shadow.get(key) ?? [...grid.placed]);
    // A stack that leaves as singles takes one footprint per single, as `moveSingles` will, as many as fit.
    const singles = this.leavesAsSingles(item, target, count);
    const units = singles ? count : 1;
    const perUnit = singles ? 1 : count;
    let first: Spot | undefined;
    let reserved = 0;
    for (let unit = 0; unit < units; unit += 1) {
      const at = this.reserveUnit({ shadow, joined, key, grid }, item, perUnit, this.stockpiles(target));
      if (!at) {
        break;
      }
      first ??= at;
      reserved += perUnit;
    }
    if (!first) {
      return undefined;
    }
    admitted.set(containerKey, [...pending, { ...item, count: reserved }]);
    return grid.size === undefined ? { ...where, reserved: true } : { ...target, at: first, reserved: true };
  }

  private batchContainerKey(target: Extract<Target, { kind: 'furniture' | 'pocket' | 'pile' }>): string {
    switch (target.kind) {
      case 'furniture':
        return `furniture:${target.entity.uid}`;
      case 'pocket':
        return `pocket:${target.owner.uid}`;
      default:
        return `pile:${pileKey(target.pos)}`;
    }
  }

  private reserveUnit(
    batch: { shadow: Map<string, Placed[]>; joined: Map<Item, number>; key: string; grid: StorageLayout },
    item: Item,
    count: number,
    stockpile: boolean,
  ): Spot | undefined {
    const { shadow, joined, key, grid } = batch;
    const stack = shadow
      .get(key)!
      .find(
        (p) =>
          stackRoom(this.registry, p.item, item, { sameFood: this.sameFood, stockpile }) - (joined.get(p.item) ?? 0) >=
          count,
      );
    if (stack) {
      joined.set(stack.item, (joined.get(stack.item) ?? 0) + count);
      return { x: stack.x ?? 0, y: stack.y ?? 0, rotated: stack.rotated ?? false };
    }
    // A split reserves a stand-in single, so later singles can join its shadow stack as they will when executed.
    return this.reserveSpot(shadow, key, grid, count === item.count ? item : { ...item, count });
  }

  private workOutputs(payload: NonNullable<Item['work']>, finish: boolean, calendar: number): Item[] {
    if (!finish) {
      return payload.components;
    }
    assertPaidByRelease(payload);
    if (payload.kind !== 'craft') {
      const outputs = payload.outputs.flatMap(({ item, count }) => this.createMany(item, count, 1, calendar));
      if (payload.kind === 'cellDisassembly') {
        outputs.push(
          ...(this.rubble?.contents(payload.target.cell) ?? []).map(({ item }) => restoreItem(this.registry, item)),
        );
      }
      return outputs;
    }
    if (payload.repairTarget !== undefined) {
      return [];
    }
    const { result } = this.registry.recipes.get(payload.recipe)!;
    if (!('item' in result)) {
      return [];
    }
    const outputs = this.createMany(result.item, result.count, 1, calendar);
    const totals = new Map<string, number>();
    for (const draw of payload.liquids ?? []) {
      totals.set(draw.liquid, (totals.get(draw.liquid) ?? 0) + draw.volumeMicrolitres / result.count);
    }
    if (totals.size > 0) {
      for (const output of outputs) {
        output.craftedLiquids = [...totals]
          .sort(([a], [b]) => compareCodeUnits(a, b))
          .map(([liquid, volumeMicrolitres]) => ({ liquid, volumeMicrolitres }));
      }
    }
    return outputs;
  }

  private repairTargetForWork(payload: NonNullable<Item['work']>, finish: boolean): Item | undefined {
    if (payload.kind !== 'craft' || payload.repairTarget?.kind !== 'item') {
      return undefined;
    }
    const target = this.itemByUid(payload.repairTarget.uid);
    if (finish && (!target || payload.repairAmount === undefined)) {
      throw new Error('The repair target is missing');
    }
    return target;
  }

  private completeEntityRepair(work: Item, payload: NonNullable<Item['work']>): boolean {
    if (payload.kind !== 'craft' || payload.repairTarget?.kind !== 'entity') {
      return true;
    }
    const entity = this.entities.byUid(payload.repairTarget.uid);
    return Boolean(
      entity &&
        !this.entities.useRefusal(entity, work) &&
        this.canReachEntity(entity) &&
        this.entities.repair(
          entity,
          payload.repairAmount!,
          repairCeiling(this.registry, this.registry.recipes.get(payload.recipe)),
        ),
    );
  }

  private completeCellRepair(payload: NonNullable<Item['work']>): boolean {
    if (payload.kind !== 'craft' || payload.repairTarget?.kind !== 'cell') {
      return true;
    }
    return (
      this.cellRepair?.repair(
        payload.repairTarget.cell,
        payload.repairTarget.epoch,
        payload.repairAmount!,
        repairCeiling(this.registry, this.registry.recipes.get(payload.recipe)),
      ) === true
    );
  }

  private workLiquidAdmission(
    payload: NonNullable<Item['work']>,
    finish: boolean,
  ): { item: Item; contents: NonNullable<Item['liquidContents']> }[] {
    if (
      !finish ||
      payload.kind === 'pieceDisassembly' ||
      payload.kind === 'cellDisassembly' ||
      payload.kind === 'partService'
    ) {
      return [];
    }
    if (payload.kind === 'disassembly') {
      const receipts = this.planLiquidReceipts(payload.liquids, payload);
      if (!receipts.ok) {
        throw new Error(this.liquidReceiptRefusal(receipts));
      }
      return receipts.balances;
    }
    const plan = this.planLiquidDraws(
      (payload.liquids ?? []).flatMap((draw) => draw.sources.map((source) => ({ ...source, liquid: draw.liquid }))),
    );
    if (!plan.ok) {
      const source = this.itemByUid(plan.uid);
      const liquid = this.registry.liquids.get(plan.liquid)!.name;
      throw new Error(
        source
          ? coreMessage(this.registry, 'craftLiquidUnavailable', {
              vessel: this.registry.items.get(source.type)!.name,
              liquid,
            })
          : coreMessage(this.registry, 'craftLiquidSourceMissing', { liquid }),
      );
    }
    return plan.balances;
  }

  private applyWorkRepair(payload: NonNullable<Item['work']>, target: Item | undefined, finish: boolean): void {
    if (finish && target && payload.kind === 'craft' && payload.repairAmount !== undefined) {
      target.condition = repairedCondition(
        target.condition,
        payload.repairAmount,
        repairCeiling(this.registry, this.registry.recipes.get(payload.recipe)),
      );
    }
  }

  /** The world's refusal to remove a finished job's piece puts the job back on it, so nothing is lost. */
  private retireHost(entity: BlockEntity, work: Item, retirePiece: WorkRelease['retirePiece']): void {
    const refusal = retirePiece ? retirePiece(entity) : 'No remover for a piece taken apart';
    if (refusal) {
      this.entities.hostWork(entity, work);
      throw new Error(refusal);
    }
  }

  /** A blocker at the last moment keeps a finished job on its target, paused, to finish once it clears. */
  private rubbleReleaseRefusal(
    payload: NonNullable<Item['work']>,
    finish: boolean,
    clearRubble: WorkRelease['clearRubble'],
  ): string | undefined {
    if (!finish || payload.kind !== 'cellDisassembly') {
      return undefined;
    }
    return clearRubble
      ? clearRubble(payload.target.cell, payload.target.epoch)
      : 'No rubble owner for a cell taken apart';
  }

  private placementResult(work: Item, payload: NonNullable<Item['work']>, finish: boolean): void {
    if (!finish || payload.kind !== 'craft' || !payload.destination) {
      return;
    }
    const refusal = this.worldPlacement
      ? this.worldPlacement.place(this.registry.recipes.get(payload.recipe)!, payload.destination, work)
      : 'Missing world placement owner';
    if (refusal) {
      if (typeof refusal === 'string') {
        throw new Error(refusal);
      }
      throw new RefusalError(refusal);
    }
  }

  private resultInHand(payload: NonNullable<Item['work']>, finish: boolean, at: Location): boolean {
    return (
      finish &&
      payload.kind === 'craft' &&
      payload.repairTarget === undefined &&
      payload.destination === undefined &&
      at.kind === 'hand'
    );
  }

  /**
   * The housing host's finish (`PartHosts.finish`). A fit puts its spare in the slot; a removed part goes to a pile at
   * the feet, never to hand. The landing is admitted before the slot or the job changes, so a blocked landing throws
   * and keeps the job paused on its piece.
   */
  finishHousingPartJob(work: Item, feet: Vec3): void {
    const payload = work.work;
    const at = this.locate(work);
    if (!(payload?.kind === 'partService' && payload.site.kind === 'slot' && at?.kind === 'pieceWork')) {
      throw new Error('A housing part job lives on its piece');
    }
    const { entity } = at;
    const { slot } = payload.site;
    const part = this.entities.housingView(entity).find((view) => view.slot === slot)?.part;
    if ((payload.operation === 'remove') !== (part !== undefined)) {
      throw new Error(coreMessage(this.registry, 'gone'));
    }
    const drops = part ? this.workDrops(work, [this.housedCandidate(entity, slot, part)], feet) : [];
    this.remove(at);
    work.work = undefined;
    if (payload.operation === 'fit') {
      this.entities.fitHousingPart(entity, slot, payload.components[0]!);
    }
    for (const { pos, spot } of drops) {
      this.put(this.takeAdmittedPart(entity, slot), { kind: 'pile', pos }, spot);
    }
    this.version += 1;
  }

  private completePieceDisassembly({
    payload,
    at,
    work,
    finish,
    retirePiece,
    removeBoarding,
  }: {
    payload: NonNullable<Item['work']>;
    at: Location;
    work: Item;
    finish: boolean;
    retirePiece: WorkRelease['retirePiece'] | undefined;
    removeBoarding: WorkRelease['removeBoarding'] | undefined;
  }): void {
    if (!(finish && payload.kind === 'pieceDisassembly' && at.kind === 'pieceWork')) {
      return;
    }
    if (payload.boarding) {
      const refusal = removeBoarding
        ? removeBoarding(at.entity, payload.boarding)
        : 'No boarding remover for a piece taken apart';
      if (refusal) {
        this.entities.hostWork(at.entity, work);
        throw new Error(refusal);
      }
      return;
    }
    this.retireHost(at.entity, work, retirePiece);
  }

  /** Discards a finished job whose effect the world has already paid out. */
  consumeWork(work: Item): void {
    const at = this.locate(work);
    if (at) {
      this.remove(at);
      work.work = undefined;
      this.version += 1;
    }
  }

  /** Terminal ownership transfer. Exact input UIDs never merge on cancellation. */
  releaseWork(
    work: Item,
    finish: boolean,
    { feet, calendar = 0, retirePiece, removeBoarding, clearRubble }: WorkRelease,
  ): void {
    const payload = work.work;
    const at = this.locate(work);
    if (!(payload && at)) {
      return;
    }
    const balances = this.workLiquidAdmission(payload, finish);
    const target = this.repairTargetForWork(payload, finish);
    const outputs = this.workOutputs(payload, finish, calendar);
    const resultInHand = this.resultInHand(payload, finish, at);
    const drops = this.workDrops(work, resultInHand ? outputs.slice(1) : outputs, feet);
    // Clearing a cell or retiring a piece can release a charge mounted on it, whose landing must not take these drops' spots.
    this.pendingDrops = drops;
    try {
      const rubbleRefusal = this.rubbleReleaseRefusal(payload, finish, clearRubble);
      if (rubbleRefusal) {
        throw new Error(rubbleRefusal);
      }
      if (finish && !(this.completeEntityRepair(work, payload) && this.completeCellRepair(payload))) {
        this.pendingDrops = [];
        this.releaseWork(work, false, { feet, calendar });
        return;
      }
      this.placementResult(work, payload, finish);
      if (finish) {
        // All admissions precede world repair and this non-refusing balance commit.
        commitBalances(balances);
      }
      this.remove(at);
      this.completePieceDisassembly({ payload, at, work, finish, retirePiece, removeBoarding });
    } finally {
      this.pendingDrops = [];
    }
    work.work = undefined;
    this.applyWorkRepair(payload, target, finish);
    this.version += 1;
    if (resultInHand && at.kind === 'hand') {
      this.put(outputs[0]!, { kind: 'hand', side: at.side });
    }
    for (const { item, pos, spot } of drops) {
      this.put(item, { kind: 'pile', pos }, spot);
    }
  }

  placeOf(location: Location): Place | undefined {
    switch (location.kind) {
      case 'face':
        return { kind: 'face', anchor: location.mounted.anchor };
      case 'bodyWorn':
      case 'bodyCarry':
        return { kind: 'deadBody', body: this.deadBodies.get(location.bodyId)! };
      case 'actorWorn':
      case 'actorCarry':
        return { kind: 'actor', actorId: location.actorId };
      case 'buried':
        return { kind: 'buried', cell: location.cell };
      case 'pendingPile':
        return { kind: 'pendingPile', cell: location.cell };
      case 'vehicle':
        return {
          kind: 'vehicle',
          origin: location.origin,
          vehicleId: location.vehicleId,
          fittingId: location.fittingId,
        };
      case 'pile':
        return { kind: 'pile', pile: location.pile };
      case 'furniture':
      case 'housing':
      case 'cable':
        return { kind: 'furniture', entity: location.entity };
      case 'pieceWork':
      case 'process':
        return { kind: 'furniture', entity: location.entity, held: true };
      case 'vehicleWork': {
        const job = this.vehicles.get(location.vehicleId)?.work?.work;
        const fittingId = job?.kind === 'partService' && job.site.kind === 'vehicle' ? job.site.target.id : '';
        return { kind: 'vehicle', origin: location.origin, vehicleId: location.vehicleId, fittingId, held: true };
      }
      case 'work':
      case 'slot':
      case 'pocket': {
        const owner = this.locate(location.owner);
        return owner ? this.placeOf(owner) : undefined;
      }
      default:
        return undefined;
    }
  }

  /**
   * Why an item the reach snapshot leaves out cannot be handled, worded as a move into or out of its place would
   * refuse it: furniture not searched, a vehicle part shut away while its vehicle is in reach, or too far.
   */
  unreachedReason(location: Location): string {
    const place = this.placeOf(location);
    if (!this.searched(place)) {
      return coreMessage(this.registry, 'notSearched');
    }
    const verdict = this.placeReach(place);
    const behindClosure = verdict === 'reached' && this.shutAway(place);
    return coreMessage(this.registry, behindClosure ? 'shutAway' : this.outOfReachKey(verdict));
  }

  /** Seconds to take an item out of where it is and put it where it's going. */
  handlingTime(item: Item, from: Location, target: Target): number {
    const cells = cellCount(this.registry, item);
    const weights = handlingWeights(this.registry);
    const perCell = weights.perCellSimSeconds * cells;
    const out = (() => {
      switch (from.kind) {
        case 'hand':
          return 0;
        case 'worn':
        case 'bodyWorn':
        case 'actorWorn':
          return weights.wearSimSeconds;
        case 'pocket':
          return this.pocketHandling(from.owner, from.pocket) + perCell;
        case 'furniture':
          return this.furnitureHandling(from.entity, from.pocket) + perCell;
        default:
          return weights.groundSimSeconds + perCell;
      }
    })();
    const into = (() => {
      switch (target.kind) {
        case 'hand':
          return 0;
        case 'worn':
          return weights.wearSimSeconds;
        case 'pocket':
          return this.pocketHandling(target.owner, target.pocket) + perCell;
        case 'furniture':
          return this.furnitureHandling(target.entity, target.pocket) + perCell;
        default:
          return weights.groundSimSeconds + perCell;
      }
    })();
    return this.scaleHandlingTime(out + into);
  }

  /** Resolves an inventory-handling time through the attributes and skills that shorten it. */
  scaleHandlingTime(seconds: number): number {
    const { attributes, skills } = handlingWeights(this.registry);
    return modified('inventory.handlingSimSeconds', seconds, this.character, { attributes, skills });
  }

  /**
   * What worn and wielded items change, each named by its item, so taking one off or out of the hands takes its
   * change away (`packages/deadvox/docs/magic-mod.md`, "How attributes are set").
   */
  itemModifiers(): Modifier[] {
    const held = new Set(Object.values(this.hands));
    const out: Modifier[] = [];
    const collect = (item: Item, state: 'worn' | 'wielded'): void => {
      const definition = defOf(this.registry, item.type);
      for (const { while: when, attribute, effect, multiply, add } of definition.modifiers ?? []) {
        if (when !== state) {
          continue;
        }
        const change = { source: definition.name, multiply, add };
        out.push(attribute === undefined ? { ...change, effect: effect! } : { ...change, attribute });
      }
    };
    for (const item of held) {
      collect(item, 'wielded');
    }
    for (const item of Object.values(this.worn)) {
      if (item) {
        collect(item, 'worn');
      }
    }
    return out;
  }

  furnitureHandling(entity: BlockEntity, pocket: number): number {
    return this.entities.defOf(entity).container?.pockets[pocket]?.handlingSimSeconds ?? 0;
  }

  // ---- internals ----

  /** Where a move would put the item, if not on the player. A pile that doesn't exist yet counts by its position. */
  private targetPlace(target: Target): Place | undefined {
    switch (target.kind) {
      case 'face':
        return { kind: 'face', anchor: target.anchor };
      case 'pile':
        return { kind: 'pile', pile: this.pileAt(target.pos) ?? { pos: target.pos, items: [] } };
      case 'furniture':
        return { kind: 'furniture', entity: target.entity };
      case 'pocket': {
        const owner = this.locate(target.owner);
        return owner ? this.placeOf(owner) : undefined;
      }
      default:
        return undefined;
    }
  }

  private reachable(place: Place | undefined): boolean {
    if (!place) {
      return true;
    }
    if (place.kind === 'buried' || place.kind === 'pendingPile') {
      return false;
    }
    if (place.kind === 'actor') {
      const actor = this.searchedActor(place.actorId);
      return actor !== undefined && this.canReachDownedActor(actor);
    }
    if (place.kind === 'face') {
      return this.canReachFace(place.anchor);
    }
    if (place.kind === 'deadBody') {
      return (
        this.deadBodies.get(place.body.id) === place.body && place.body.searched && this.canReachDeadBody(place.body)
      );
    }
    if (place.kind === 'vehicle') {
      return this.vehiclePlaceReach(place) === 'reached';
    }
    return place.kind === 'pile' ? this.canReach(place.pile.pos) : this.canReachEntity(place.entity);
  }

  /** A fitted hold goes by its build, a cargo space and the work on a vehicle by their own rule. */
  private vehiclePlaceReach({ vehicleId, fittingId, held }: Extract<Place, { kind: 'vehicle' }>): CargoReach {
    if (held) {
      return this.vehicleWorkReach(vehicleId);
    }
    const fitted = this.vehicles.get(vehicleId)?.fittings.find(({ id }) => id === fittingId);
    // A moving build lets nothing in or out, and that refusal is the one to give, wherever its walls stand.
    if (fitted?.item.cargo && !this.underWay(vehicleId)) {
      return this.cargoReach(vehicleId, fitted.supportedBy);
    }
    return this.canReachVehicle(vehicleId) ? 'reached' : 'far';
  }

  /** Where the work of fitting or removing a `part` at `target` is reached from: a cargo space's, over its floor. */
  jobSiteReach(vehicleId: number, target: VehicleWorkTarget, part: string): CargoReach {
    if (!this.registry.items.get(part)?.vehicle?.cargoSpace) {
      return this.canReachVehicle(vehicleId) ? 'reached' : 'far';
    }
    const fittings = this.vehicles.get(vehicleId)?.fittings ?? [];
    const at = (fittingId: string) => fittings.find(({ id }) => id === fittingId);
    const fitted = at(target.id);
    // A site filled by something else, or a floor that is gone, has no space to reach: the build's answer lets the
    // refusal that says so through.
    let floors: readonly string[] | undefined = target.supportedBy;
    if (fitted) {
      floors = fitted.item.cargo ? fitted.supportedBy : undefined;
    }
    if (!floors?.every(at)) {
      return this.canReachVehicle(vehicleId) ? 'reached' : 'far';
    }
    return this.cargoReach(vehicleId, floors);
  }

  /** `jobSiteReach` of the work a vehicle holds. */
  vehicleWorkReach(vehicleId: number): CargoReach {
    const job = this.vehicles.get(vehicleId)?.work?.work;
    if (job?.kind === 'partService' && job.site.kind === 'vehicle') {
      return this.jobSiteReach(vehicleId, job.site.target, job.part);
    }
    return this.canReachVehicle(vehicleId) ? 'reached' : 'far';
  }

  /** `reachable` of a place, keeping what a vehicle says of why not, so a refusal asks for it once. */
  private placeReach(place: Place | undefined): CargoReach {
    if (place?.kind === 'vehicle') {
      return this.vehiclePlaceReach(place);
    }
    return this.reachable(place) ? 'reached' : 'far';
  }

  /** The words for a place out of reach: a cargo space behind its own vehicle's side is shut away, not far. */
  private outOfReachKey(...verdicts: readonly CargoReach[]): 'shutAway' | 'tooFar' {
    return verdicts.includes('shut') ? 'shutAway' : 'tooFar';
  }

  /** A drop falls to where it lands, even out of reach, so the drop and the throw behave the same. */
  private dropLanding(target: Target): boolean {
    const feet = this.dropFeet();
    if (!feet || target.kind !== 'pile') {
      return false;
    }
    const key = pileKey(target.pos);
    return dropSpots(feet).some((spot) => {
      const pos = this.landing(spot);
      return pos !== undefined && pileKey(pos) === key;
    });
  }

  private searched(place: Place | undefined): boolean {
    return (
      (place?.kind !== 'actor' || this.searchedActor(place.actorId) !== undefined) &&
      (place?.kind !== 'deadBody' || place.body?.searched) &&
      (place?.kind !== 'furniture' || place.entity.searched)
    );
  }

  /**
   * A moving build's parts, slotted kit and cargo stay as they are until it rests: they are its shape and its weight.
   * Its other containers stay open to the hands (`packages/deadvox/docs/vehicles.md`, "A moving build").
   */
  private movingRefusal(vehicleId: number): string | undefined {
    return this.underWay(vehicleId) ? actionText(this.registry).vehicleParts.stillMoving : undefined;
  }

  /** Whether the build is moving now. One stopped and still waiting to come to stand is not. */
  private underWay(vehicleId: number): boolean {
    return this.vehicles.carried(vehicleId)?.moving === true;
  }

  /** `movingRefusal` for an item at or inside a slot pocket or a cargo space. */
  loadMovingRefusal(item: Item): string | undefined {
    return this.locationLoadRefusal(this.locate(item));
  }

  private locationLoadRefusal(
    from: Location | undefined,
    lookup: (item: Item) => Location | undefined = (owned) => this.locate(owned),
  ): string | undefined {
    let at = from;
    while (at && (at.kind === 'pocket' || at.kind === 'slot' || at.kind === 'work')) {
      const refusal = at.kind === 'pocket' ? this.loadPocketRefusal(at.owner, at.pocket) : undefined;
      if (refusal) {
        return refusal;
      }
      at = lookup(at.owner);
    }
    return undefined;
  }

  /** `loadMovingRefusal` at either end of a move. */
  private movingLoadRefusal(from: Location, target: Target): string | undefined {
    const into =
      target.kind === 'pocket'
        ? (this.loadPocketRefusal(target.owner, target.pocket) ?? this.loadMovingRefusal(target.owner))
        : undefined;
    return this.locationLoadRefusal(from) ?? into;
  }

  /** Why the move's ends can't be reached into, or a moving build holds what is in them. */
  private moveAccessRefusal(from: Location, target: Target): string | undefined {
    return this.movingLoadRefusal(from, target) ?? this.accessRefusal(this.placeOf(from), this.targetPlace(target));
  }

  private loadPocketRefusal(owner: Item, pocket: number): string | undefined {
    // A cargo space's item carries its size, and its pocket comes from that rather than from its type.
    const locked =
      owner.cargo !== undefined || defOf(this.registry, owner.type).container?.pockets[pocket]?.slot !== undefined;
    const fitted = locked ? this.vehicles.fittingOf(owner) : undefined;
    return fitted && this.movingRefusal(fitted.vehicleId);
  }

  private shutAway(place: Place | undefined): boolean {
    if (place?.kind !== 'vehicle') {
      return false;
    }
    const vehicle = this.vehicles.get(place.vehicleId);
    return vehicle !== undefined && shutAway(vehicle, place.fittingId);
  }

  /** Why a move can't reach into either end: furniture unsearched or reserved, or a vehicle part closed away. */
  private accessRefusal(source: Place | undefined, destination: Place | undefined): string | undefined {
    if (!(this.searched(source) && this.searched(destination))) {
      return coreMessage(this.registry, 'notSearched');
    }
    if (this.inJobPart(source) || this.inJobPart(destination)) {
      return coreMessage(this.registry, 'inWork');
    }
    if (this.shutAway(source) || this.shutAway(destination)) {
      return coreMessage(this.registry, 'shutAway');
    }
    const reserved = (place: Place | undefined) =>
      place?.kind === 'furniture' ? this.entities.useRefusal(place.entity) : undefined;
    return reserved(source) ?? reserved(destination);
  }

  private wearRefusal(slot: WearSlot, item: Item): string | undefined {
    const issue = wornOccupancyIssue(this.registry, slot, item);
    return issue === undefined
      ? undefined
      : coreMessage(this.registry, issue === 'needsSling' ? 'needsSling' : 'cantWear');
  }

  private placement(item: Item, target: Target, count: number, from: Location): Plan {
    switch (target.kind) {
      case 'face':
        return from.kind === 'hand'
          ? this.facePlacement(item, target.anchor, count)
          : coreRefusal(this.registry, 'notInHands', { item: this.name(item) });
      case 'hand':
        return this.handPlacement(item, target.side, from);
      case 'worn': {
        const slot = wornSlotOf(this.registry, item);
        if (!slot) {
          return coreRefusal(this.registry, 'notWearable');
        }
        const current = this.worn[slot];
        if (current === item) {
          return coreRefusal(this.registry, 'alreadyWearing');
        }
        const refusal = this.wearRefusal(slot, item);
        if (refusal) {
          return refuse(refusal);
        }
        return current
          ? coreRefusal(this.registry, 'wearingOther', { item: this.name(current).toLowerCase() })
          : { ok: true, durationSimSeconds: 0 };
      }
      case 'pocket': {
        if (target.owner === item) {
          return coreRefusal(this.registry, 'insideItself');
        }
        if (!this.locate(target.owner)) {
          return coreRefusal(this.registry, 'outOfReach');
        }
        return this.storagePlacement(item, count, this.layoutOf(target), target);
      }
      default:
        return this.storagePlacement(item, count, this.layoutOf(target), target);
    }
  }

  /** A drop onto a stockpile stack joins or refuses; it never swaps the stack out. Other drops may swap. */
  private swapInstead(item: Item, target: Target, count: number, from: Location): ReturnType<Inventory['planSwap']> {
    return this.dropsOnStockpileStack(target) ? undefined : this.planSwap(item, target, count, from);
  }

  private dropsOnStockpileStack(target: Target): boolean {
    return this.stockpiles(target) && this.isStorageTarget(target) && this.pointedEntry(target) !== undefined;
  }

  private pointedEntry(target: Extract<Target, { kind: 'pocket' | 'pile' | 'furniture' }>): Placed | undefined {
    const grid = this.layoutOf(target);
    if (target.ontoUid !== undefined) {
      return grid.placed.find(({ item }) => item.uid === target.ontoUid);
    }
    return target.at && grid.size !== undefined
      ? itemAt(this.registry, grid.placed, target.at.x, target.at.y)
      : undefined;
  }

  private planSwap(item: Item, target: Target, count: number, from: Location): { swap: Item; at?: Spot } | undefined {
    // A batch's reserved spot taken meanwhile fails the move; only a spot the player chose asks for a swap.
    if (bodyKit(from) || count !== item.count || ('reserved' in target && target.reserved)) {
      return undefined;
    }
    const otherItem = this.itemAtTarget(target, item);
    const otherFrom = otherItem && this.locate(otherItem);
    if (!otherItem || otherItem === item || !otherFrom || !this.canMoveDisplaced(otherItem, otherFrom, from)) {
      return undefined;
    }
    const sourceTarget = this.targetForLocation(from);
    const sourceSpot = spotOf(from);
    const targetSpot = this.swapTargetSpot(target, otherFrom);
    const sameGrid =
      this.isStorageTarget(target) &&
      this.isStorageTarget(sourceTarget) &&
      this.layoutOf(target).placed === this.layoutOf(sourceTarget).placed;
    const sourceProjection = sameGrid && sourceSpot ? { item: otherItem, spot: sourceSpot } : undefined;
    const targetProjection = sameGrid && targetSpot ? { item, spot: targetSpot } : undefined;
    if (
      !this.fitsSwapPlace({
        item,
        target,
        spot: targetSpot,
        from: otherFrom,
        projected: sourceProjection,
      })
    ) {
      return undefined;
    }
    if (
      !this.fitsSwapPlace({
        item: otherItem,
        target: sourceTarget,
        spot: sourceSpot,
        from,
        projected: targetProjection,
      })
    ) {
      return undefined;
    }
    if (!this.swapHandsFit({ item, otherItem, from, target, otherFrom })) {
      return undefined;
    }
    return { swap: otherItem, ...(targetSpot ? { at: targetSpot } : {}) };
  }

  /** Why both hands can't take up a piece of furniture: one holds an item, a piece or something outside. */
  liftRefusal(): string | undefined {
    if (this.entities.carrying() || this.hands.right || this.hands.left) {
      return claimed(this.registry.ui, 'interface')!.furnitureMoveMessages.handsFull;
    }
    return this.handHold.liftRefusal();
  }

  private handMoveRefusal(item: Item, from: Location, target: Target): string | undefined {
    if (target.kind === 'hand' && this.entities.carrying()) {
      return claimed(this.registry.ui, 'interface')!.furnitureMoveMessages.handsFull;
    }
    return this.handHold.moveRefusal(
      item,
      from.kind === 'hand' ? from.side : undefined,
      target.kind === 'hand' ? target.side : undefined,
    );
  }

  private canMoveDisplaced(item: Item, from: Location, source: Location): boolean {
    if (
      from.kind === 'work' ||
      from.kind === 'pieceWork' ||
      from.kind === 'vehicleWork' ||
      from.kind === 'slot' ||
      from.kind === 'vehicle' ||
      from.kind === 'housing' ||
      from.kind === 'cable' ||
      bodyKit(source) ||
      chargingBattery(from)
    ) {
      return false;
    }
    const sourceTarget = this.targetForLocation(source);
    if (this.handMoveRefusal(item, from, sourceTarget)) {
      return false;
    }
    const sourcePlace = this.placeOf(from);
    const destinationPlace = this.targetPlace(sourceTarget);
    if (!(this.reachable(sourcePlace) && this.reachable(destinationPlace))) {
      return false;
    }
    if (this.accessRefusal(sourcePlace, destinationPlace)) {
      return false;
    }
    const { light } = defOf(this.registry, item.type);
    if (!item.on || light?.burning?.stow !== 'refuse') {
      return true;
    }
    return !(source.kind !== 'hand' && source.kind !== 'pile');
  }

  private swapTargetSpot(target: Target, otherFrom: Location): Spot | undefined {
    if (!(this.isStorageTarget(target) && target.at && 'placed' in otherFrom)) {
      return undefined;
    }
    const spot = spotOf(otherFrom);
    return spot && { ...spot, rotated: target.at.rotated };
  }

  private fitsSwapPlace({
    item,
    target,
    spot,
    from,
    projected,
  }: {
    item: Item;
    target: Target;
    spot: Spot | undefined;
    from: Location;
    projected?: { item: Item; spot: Spot } | undefined;
  }): boolean {
    if (this.isStorageTarget(target)) {
      return spot ? this.fitsSwapGrid(item, target, spot, projected) : false;
    }
    if (target.kind === 'worn') {
      return (
        from.kind === 'worn' && wornSlotOf(this.registry, item) === from.slot && !this.wearRefusal(from.slot, item)
      );
    }
    return target.kind === 'hand';
  }

  private itemAtTarget(target: Target, item: Item): Item | undefined {
    switch (target.kind) {
      case 'face':
        return undefined;
      case 'hand':
        return this.hands[target.side];
      case 'worn': {
        const slot = wornSlotOf(this.registry, item);
        return slot ? this.worn[slot] : undefined;
      }
      default:
        return this.pointedEntry(target)?.item;
    }
  }

  private isStorageTarget(target: Target): target is Extract<Target, { kind: 'pocket' | 'pile' | 'furniture' }> {
    return target.kind === 'pocket' || target.kind === 'pile' || target.kind === 'furniture';
  }

  private fitsSwapGrid(
    item: Item,
    target: Extract<Target, { kind: 'pocket' | 'pile' | 'furniture' }>,
    spot: Spot,
    projected?: { item: Item; spot: Spot },
  ): boolean {
    if (target.kind === 'pocket' && target.owner === item) {
      return false;
    }
    const displaced = this.itemAtTarget(target, item);
    if (!displaced || displaced === item || this.nestingRefusal(item, target, item.count, [item, displaced])) {
      return false;
    }
    const grid = this.layoutOf(target);
    const placed = grid.placed.filter(({ item: existing }) => existing !== item && existing !== displaced);
    if (projected) {
      placed.push({ item: projected.item, ...projected.spot });
    }
    return (
      (grid.size === undefined || couldFit(this.registry, grid.size, item)) &&
      fitsAt(this.registry, { ...grid, placed }, item, spot)
    );
  }

  private swapHandsFit(swap: {
    item: Item;
    otherItem: Item;
    from: Location;
    target: Target;
    otherFrom: Location;
  }): boolean {
    const { item, otherItem, from, target, otherFrom } = swap;
    const hands = { ...this.hands };
    if (from.kind === 'hand') {
      delete hands[from.side];
    }
    if (otherFrom.kind === 'hand') {
      delete hands[otherFrom.side];
    }
    if (target.kind === 'hand') {
      hands[target.side] = item;
    }
    if (from.kind === 'hand') {
      hands[from.side] = otherItem;
    }
    for (const side of SIDES) {
      const held = hands[side];
      const otherHeld = hands[other(side)];
      if (held?.work && side !== dominantSide(this.character)) {
        return false;
      }
      if (held && this.handPairRefusal(held, otherHeld)) {
        return false;
      }
    }
    return true;
  }

  private moveSwap(swap: {
    item: Item;
    otherItem: Item;
    from: Location;
    target: Target;
    plan: Extract<Plan, { ok: true }>;
  }): Plan {
    const { item, otherItem, from, target, plan } = swap;
    const otherFrom = this.locate(otherItem);
    if (!otherFrom) {
      return coreRefusal(this.registry, 'gone');
    }
    const sourceTarget = this.targetForLocation(from);
    const itemOrigin = this.quickbarOriginOf(item, from);
    const otherOrigin = this.quickbarOriginOf(otherItem, otherFrom);
    const itemTarget = this.isStorageTarget(target) && plan.at ? { ...target, at: plan.at } : target;
    this.remove(from);
    this.remove(otherFrom);
    this.countSwapLoot(item, from, target);
    this.countSwapLoot(otherItem, otherFrom, sourceTarget);
    this.put(item, itemTarget, plan.at);
    this.put(otherItem, sourceTarget, spotOf(from));
    this.restoreQuickbarOrigin(item, itemTarget, itemOrigin);
    this.restoreQuickbarOrigin(otherItem, sourceTarget, otherOrigin);
    this.version += 1;
    return plan;
  }

  private quickbarOriginOf(item: Item, from: Location): TargetState | undefined {
    // Nothing can go back into a cargo space off its vehicle, so it is no place to return to.
    if (bodyKit(from) || (from.kind === 'pocket' && this.takesNothing(from.owner))) {
      return undefined;
    }
    if (from.kind === 'hand') {
      return this.quickbarOrigins.get(item.uid);
    }
    return this.targetState(this.targetForLocation(from));
  }

  private countSwapLoot(item: Item, from: Location, target: Target): void {
    if ((from.kind === 'furniture' || bodyKit(from)) && target.kind !== 'furniture') {
      this.countLooted(item);
    }
  }

  private restoreQuickbarOrigin(item: Item, target: Target, origin: TargetState | undefined): void {
    if (target.kind === 'hand' && origin) {
      this.quickbarOrigins.set(item.uid, structuredClone(origin));
    } else {
      this.quickbarOrigins.delete(item.uid);
    }
  }

  private handPlacement(item: Item, side: HandSide, from: Location): Plan {
    if (item.work && side !== dominantSide(this.character)) {
      return coreRefusal(this.registry, 'workHand');
    }
    if (from.kind === 'hand' && from.side === side) {
      return coreRefusal(this.registry, 'alreadyInHand');
    }
    const held = this.hands[side];
    if (held && held !== item) {
      const key = side === 'right' ? 'rightHandHolding' : 'leftHandHolding';
      return coreRefusal(this.registry, key, { item: this.name(held).toLowerCase() });
    }
    const conflict = this.handPairRefusal(item, this.hands[other(side)]);
    return conflict ? refuse(conflict) : { ok: true, durationSimSeconds: 0 };
  }

  /**
   * The grip rules for a hand something is added to, which bind only where a load is concerned: an addition states what
   * is held, and only a move asks whether the hands could get there.
   */
  private loadGripRefusal(item: Item, otherHeld: Item | undefined): string | undefined {
    const loaded = loadBundle(this.registry, item) || (otherHeld && loadBundle(this.registry, otherHeld));
    return loaded ? this.handPairRefusal(item, otherHeld) : undefined;
  }

  private handPairRefusal(item: Item, otherHeld: Item | undefined): string | undefined {
    if (tooHeavyForHands(this.registry, item)) {
      return coreMessage(this.registry, 'loadTooHeavy');
    }
    const busy = otherHeld && otherHeld !== item;
    if (busy && takesBothHands(this.registry, otherHeld)) {
      return coreMessage(this.registry, 'otherNeedsBothHands', { item: this.name(otherHeld).toLowerCase() });
    }
    if (busy && takesBothHands(this.registry, item)) {
      return coreMessage(this.registry, 'needsBothHands');
    }
    return undefined;
  }

  private pilePlacements(pos: Readonly<Vec3>): Placed[] {
    return this.pileAt(pos)?.items ?? [];
  }

  /** Cell geometry is absent for pile pockets so content capacity alone governs admission. */
  private layoutOf(target: Extract<Target, { kind: 'pocket' | 'pile' | 'furniture' }>): StorageLayout {
    switch (target.kind) {
      case 'pocket':
        return {
          size:
            this.containerOf(target)?.pockets[target.pocket]?.layout === 'pile'
              ? undefined
              : this.pocketGrid(target.owner, target.pocket),
          placed: target.owner.pockets?.[target.pocket] ?? [],
        };
      case 'furniture': {
        const spec = this.entities.defOf(target.entity).container?.pockets[target.pocket];
        if (!spec) {
          throw new Error(`${target.entity.type} has no pocket ${target.pocket}`);
        }
        return {
          size: spec.grid && { w: spec.grid[0], h: spec.grid[1] },
          placed: target.entity.pockets?.[target.pocket] ?? [],
        };
      }
      default:
        return { size: PILE_GRID, placed: this.pilePlacements(target.pos) };
    }
  }

  /** A fired processor's chamber takes nothing until its batch is over; any firebox beside it stays in use. */
  private chamberRefusal(target: Extract<Target, { kind: 'pocket' | 'pile' | 'furniture' }>): string | undefined {
    return target.kind === 'furniture' && target.pocket === this.entities.defOf(target.entity).processor?.pocket
      ? this.entities.firingRefusal(target.entity)
      : undefined;
  }

  /** A firebox takes only fuel its heat source burns. */
  private fireboxRefusal(
    item: Item,
    target: Extract<Target, { kind: 'pocket' | 'pile' | 'furniture' }>,
  ): string | undefined {
    if (target.kind !== 'furniture') {
      return undefined;
    }
    const source = this.entities.defOf(target.entity).heatSource;
    return source?.pocket === target.pocket && !takesAsFuel(source, defOf(this.registry, item.type))
      ? coreMessage(this.registry, 'unsuitableFuel')
      : undefined;
  }

  private admissionRefusal(
    item: Item,
    container: ItemDef['container'],
    coming: { held: readonly (readonly Placed[])[]; count: number; leaving: readonly Item[] },
  ): string | undefined {
    const held = coming.held.flat().map(({ item: placed }) => placed);
    const refusal = containerRefusal(this.registry, container, item, { ...coming, held });
    switch (refusal?.kind) {
      case undefined:
        return undefined;
      case 'accepts':
        return coreMessage(this.registry, 'containerAcceptsOnly', {
          items: refusal.types.map((type) => defOf(this.registry, type).name.toLowerCase()).join(', '),
        });
      case 'form':
        return coreMessage(this.registry, 'containerAcceptsOnly', {
          items: container!.holds!.forms.map((form) => this.registry.forms.get(form)!.name.toLowerCase()).join(', '),
        });
      case 'otherKind':
        return coreMessage(this.registry, 'holderHoldsOther', {
          item: defOf(this.registry, refusal.holding).name.toLowerCase(),
        });
      case 'noRefill':
        return coreMessage(this.registry, 'holderNoRefill');
      default:
        return coreMessage(this.registry, 'containerFull');
    }
  }

  /** A stowage slot pocket's own rule, beside what its container admits. */
  private slotAdmissionRefusal(
    item: Item,
    target: Extract<Target, { kind: 'pocket' | 'pile' | 'furniture' }>,
    count: number,
    leaving: readonly Item[],
  ): string | undefined {
    if (target.kind !== 'pocket') {
      return undefined;
    }
    const slot = defOf(this.registry, target.owner.type).container?.pockets[target.pocket]?.slot;
    if (slot === undefined) {
      return undefined;
    }
    const inside = (target.owner.pockets?.[target.pocket] ?? [])
      .map(({ item: placed }) => placed)
      .filter((placed) => !leaving.includes(placed));
    const refusal = slotRefusal(
      this.registry,
      { owner: target.owner.type, id: slot },
      { type: item.type, count },
      inside,
    );
    if (refusal) {
      return coreMessage(this.registry, refusal);
    }
    const fitted = this.vehicles.fittingOf(target.owner);
    return fitted && this.stowingInTheWay({ ...fitted, slot, type: item.type });
  }

  /** `leaving` are items the placement takes out of this container, so their count no longer holds a place. */
  private nestingRefusal(
    item: Item,
    target: Extract<Target, { kind: 'pocket' | 'pile' | 'furniture' }>,
    count: number,
    leaving: readonly Item[],
  ): string | undefined {
    let container: ItemDef['container'];
    let held: readonly (readonly Placed[])[] = [];
    if (target.kind === 'furniture') {
      ({ container } = this.entities.defOf(target.entity));
      held = target.entity.pockets ?? [];
    } else if (target.kind === 'pocket') {
      ({ container } = defOf(this.registry, target.owner.type));
      held = target.owner.pockets ?? [];
    }
    const admission =
      this.looseCargoRefusal(item, target) ??
      this.fireboxRefusal(item, target) ??
      this.chamberRefusal(target) ??
      this.admissionRefusal(item, container, { held, count, leaving }) ??
      this.slotAdmissionRefusal(item, target, count, leaving);
    if (admission) {
      return admission;
    }
    const own = defOf(this.registry, item.type).container;
    // A holder takes only contents, never another container, so loaded it gains no space by nesting.
    const hasNestedContents =
      item.work !== undefined || (!own?.holds && (item.pockets ?? []).some((pocket) => pocket.length > 0));
    if (target.kind !== 'pile' && hasNestedContents && !own?.rigid) {
      return coreMessage(this.registry, 'softBagNested');
    }
    if (target.kind !== 'pocket') {
      return undefined;
    }
    if (hasNestedContents && defOf(this.registry, target.owner.type).container?.rigid) {
      return coreMessage(this.registry, 'loadedInHardCase');
    }
    return this.filledContainerRefusal(target.owner);
  }

  // Filling an already packed container must obey the same rule as packing it after filling.
  private filledContainerRefusal(container: Item): string | undefined {
    if (defOf(this.registry, container.type).container?.holds) {
      return undefined;
    }
    let owner = container;
    let location = this.locate(owner);
    while (location?.kind === 'pocket' || location?.kind === 'furniture') {
      if (!defOf(this.registry, owner.type).container?.rigid) {
        return coreMessage(this.registry, 'softBagNested');
      }
      if (location.kind === 'furniture') {
        break;
      }
      if (defOf(this.registry, location.owner.type).container?.rigid) {
        return coreMessage(this.registry, 'loadedInHardCase');
      }
      ({ owner } = location);
      location = this.locate(owner);
    }
    return undefined;
  }

  private containerOf(target: Target): ItemDef['container'] {
    if (target.kind === 'furniture') {
      return this.entities.defOf(target.entity).container;
    }
    return target.kind === 'pocket' ? defOf(this.registry, target.owner.type).container : undefined;
  }

  /** Whether the target is a stockpile container, where materials stack; carried, they stay single. */
  private stockpiles(target: Target): boolean {
    return this.containerOf(target)?.stockpile === true;
  }

  private pocketsOf(target: Target): Placed[][] | undefined {
    if (target.kind === 'furniture') {
      return target.entity.pockets;
    }
    return target.kind === 'pocket' ? target.owner.pockets : undefined;
  }

  /** A stockpile with only some room takes what fits of a bigger move; the rest stays at the source. */
  private fitCount(item: Item, target: Target, count: number): number {
    if (!(this.stockpiles(target) && Number.isInteger(count)) || count > item.count) {
      return count;
    }
    const inside = (this.pocketsOf(target) ?? []).flat();
    if (inside.some((placed) => placed.item === item)) {
      return count;
    }
    const room = Math.min(
      containerRoom(
        this.registry,
        this.containerOf(target),
        inside.map((p) => p.item),
        item,
      ),
      this.mergeRoom(item, target),
    );
    return room > 0 && room < count ? room : count;
  }

  /** What the stack a drop points at can still take of the item; unlimited when the drop names no stack. */
  private mergeRoom(item: Item, target: Target): number {
    if (!(this.isStorageTarget(target) && (target.at || target.ontoUid !== undefined))) {
      return Number.POSITIVE_INFINITY;
    }
    const under = this.pointedEntry(target);
    return under
      ? stackRoom(this.registry, under.item, item, { sameFood: this.sameFood, stockpile: true })
      : Number.POSITIVE_INFINITY;
  }

  /** Materials stacked past their carried stack leave a stockpile as single items. */
  private leavesAsSingles(item: Item, target: Target, count: number): boolean {
    const def = defOf(this.registry, item.type);
    return (
      def.stockpileStack !== undefined &&
      count > (def.stack ?? 1) &&
      count <= item.count &&
      Number.isInteger(count) &&
      !this.stockpiles(target)
    );
  }

  /** Moves them one by one, as many as fit; the rest stays in the stack. */
  private moveSingles(item: Item, target: Target, count: number): Plan {
    let first: Plan | undefined;
    let refusal: Plan | undefined;
    for (let moved = 0; moved < count && !refusal; moved += 1) {
      const result = this.move(item, moved === 0 ? target : this.anywhereIn(target), 1);
      if (result.ok) {
        first ??= result;
      } else {
        refusal = result;
      }
    }
    return first ?? refusal!;
  }

  private anywhereIn(target: Target): Target {
    if (target.kind === 'hand' || target.kind === 'worn' || target.kind === 'face') {
      return target;
    }
    const { at: _spot, ontoUid: _onto, reserved: _reserved, ...where } = target;
    return where;
  }

  private joinPinned(
    item: Item,
    count: number,
    target: Extract<Target, { kind: 'pocket' | 'pile' | 'furniture' }>,
  ): Plan {
    const merge = this.pointedEntry(target)?.item;
    return merge &&
      stackRoom(this.registry, merge, item, { sameFood: this.sameFood, stockpile: this.stockpiles(target) }) >= count
      ? { ok: true, durationSimSeconds: 0, merge }
      : coreRefusal(this.registry, 'noRoomThere');
  }

  private storagePlacement(
    item: Item,
    count: number,
    grid: StorageLayout,
    target: Extract<Target, { kind: 'pocket' | 'pile' | 'furniture' }>,
  ): Plan {
    const { at } = target;
    const nesting = this.nestingRefusal(item, target, count, count === item.count ? [item] : []);
    if (nesting) {
      return refuse(nesting);
    }
    if (grid.size !== undefined && !couldFit(this.registry, grid.size, item)) {
      return coreRefusal(this.registry, 'tooBig');
    }
    const stockpile = this.stockpiles(target);
    const joins = (p: Placed) =>
      stackRoom(this.registry, p.item, item, { sameFood: this.sameFood, stockpile }) >= count;
    // Moving a whole item within its grid frees its own cells; moving part of a stack doesn't.
    const ignore = count === item.count ? item : undefined;
    if (target.ontoUid !== undefined) {
      return this.joinPinned(item, count, target);
    }
    if (at && grid.size !== undefined) {
      const under = itemAt(this.registry, grid.placed, at.x, at.y);
      if (under && joins(under)) {
        return { ok: true, durationSimSeconds: 0, merge: under.item };
      }
      return fitsAt(this.registry, grid, item, { ...at, ignore })
        ? { ok: true, durationSimSeconds: 0, at }
        : coreRefusal(this.registry, 'noRoomThere');
    }
    const stack = grid.placed.find(joins);
    if (stack) {
      return { ok: true, durationSimSeconds: 0, merge: stack.item };
    }
    return this.freePlacement(item, grid, ignore);
  }

  private freePlacement(item: Item, layout: StorageLayout, ignore: Item | undefined): Plan {
    if (layout.size === undefined) {
      return { ok: true, durationSimSeconds: 0 };
    }
    const at = findSpot(this.registry, layout, item, ignore);
    return at ? { ok: true, durationSimSeconds: 0, at } : coreRefusal(this.registry, 'noRoom');
  }

  transform(item: Item, type: string, food: { kind: 'same' | 'remove' } | { kind: 'new'; calendar: number }): void {
    const exposure = initialFoodExposure(
      this.registry,
      defOf(this.registry, type),
      food.kind === 'new' ? food.calendar : 0,
    );
    if (food.kind === 'same' && Boolean(item.foodExposure) !== Boolean(exposure)) {
      throw new Error('Same-serving transform cannot change perishability');
    }
    if (food.kind === 'remove' && exposure) {
      throw new Error('Food removal cannot create a perishable serving');
    }
    if (food.kind !== 'same') {
      item.foodExposure = undefined;
      item.madeAtGameTimestamp = undefined;
      if (exposure && food.kind === 'new') {
        item.foodExposure = exposure;
        item.madeAtGameTimestamp = food.calendar;
      }
    }
    item.type = type;
    const at = this.locate(item);
    if (at?.kind === 'pocket') {
      this.slotChanged(at.owner, at.pocket);
    }
    this.version += 1;
  }

  /** Uses up `count` of an item wherever it is, for a command: eaten, burnt, loaded into something. */
  consume(item: Item, count = 1): boolean {
    this.settleStanding();
    const consumed = this.consumeItem(item, count);
    this.settleLead(item);
    return consumed;
  }

  private consumeItem(item: Item, count: number): boolean {
    const at = this.locate(item);
    return !((at && this.inJobPart(this.rootOf(at))) || this.inHeldLoad(item)) && this.useUp(item, count);
  }

  /** An emptied cargo space off its vehicle forgets its size, and with it its pocket. */
  private forgetEmptiedSize(space: Item): void {
    if (space.cargo && !loadBundle(this.registry, space) && !this.vehicles.fittingOf(space)) {
      Reflect.deleteProperty(space, 'cargo');
      Reflect.deleteProperty(space, 'pockets');
    }
  }

  /**
   * As `consume`, for what an item does of its own accord, as a charge going off: a job holding what contains it is no
   * shelter, since it would leave the charge spent and still there.
   */
  useUp(item: Item, count = 1): boolean {
    const at = this.locate(item);
    if (
      !at ||
      item.work ||
      at.kind === 'work' ||
      at.kind === 'slot' ||
      at.kind === 'vehicle' ||
      at.kind === 'housing' ||
      at.kind === 'cable' ||
      at.kind === 'process' ||
      chargingBattery(at) ||
      count > item.count
    ) {
      return false;
    }
    const root = this.rootOf(at);
    if (root?.kind === 'buried' && (at.kind !== 'buried' || count < item.count)) {
      this.burial!.contentsChanged(root.cell);
    }
    if (count < item.count) {
      item.count -= count;
      if (at.kind === 'furniture') {
        this.entities.contentsChanged(at.entity);
      }
      if (item.lootedCount !== undefined) {
        item.lootedCount = Math.min(item.lootedCount, item.count);
      }
    } else {
      this.remove(at);
      this.quickbarOrigins.delete(item.uid);
    }
    this.version += 1;
    return true;
  }

  facePlacementAdmission(item: Item): Plan {
    const eligibility = this.faceAttachmentRefusal(item, item.count);
    if (eligibility) {
      return eligibility;
    }
    const at = this.locate(item);
    if (!at) {
      return coreRefusal(this.registry, 'gone');
    }
    if (at.kind !== 'hand') {
      return coreRefusal(this.registry, 'notInHands', { item: this.name(item) });
    }
    const reason = this.heldRefusal(item, at) ?? this.handHold.moveRefusal(item, at.side, undefined);
    return reason ? refuse(reason) : { ok: true, durationSimSeconds: 0 };
  }

  private faceAttachmentRefusal(item: Item, count: number): Extract<Plan, { ok: false }> | undefined {
    if (this.registry.items.get(item.type)?.explosive?.blast.materialTargets !== 'face-neighbours') {
      return coreRefusal(this.registry, 'cannotAttach', { item: this.name(item) });
    }
    return count !== 1 || item.count !== 1 ? coreRefusal(this.registry, 'attachOne') : undefined;
  }

  private facePlacement(item: Item, anchor: FaceAnchor, count: number): Plan {
    const refusal = this.faceAttachmentRefusal(item, count);
    if (refusal) {
      return refusal;
    }
    if (!this.resolveFace(anchor)) {
      return coreRefusal(this.registry, 'gone');
    }
    return { ok: true, durationSimSeconds: 0 };
  }

  /** The item a place-level location holds; owned locations (work, slot, vehicle) never leave through `remove`. */
  private occupant(from: Location): Item | undefined {
    if ('placed' in from) {
      return from.placed.item;
    }
    if (from.kind === 'face') {
      return from.mounted.item;
    }
    if (from.kind === 'hand') {
      return this.hands[from.side];
    }
    if (from.kind === 'pieceWork') {
      return from.entity.work;
    }
    if (from.kind === 'vehicleWork') {
      return this.vehicles.get(from.vehicleId)?.work;
    }
    if (from.kind === 'bodyWorn' || from.kind === 'actorWorn') {
      return this.equipmentOwner(from)?.worn[from.slot];
    }
    if (from.kind === 'bodyCarry' || from.kind === 'actorCarry') {
      return this.equipmentOwner(from)?.carry[from.index];
    }
    if (from.kind === 'pendingPile') {
      return this.pendingPiles.get(pileKey(from.cell))?.items[from.index];
    }
    return from.kind === 'worn' ? this.worn[from.slot] : undefined;
  }

  /** The dead body, or the searched actor that cannot resist, whose kit the location names. */
  private equipmentOwner(from: Location): Pick<Actor, 'worn' | 'carry'> | undefined {
    switch (from.kind) {
      case 'bodyWorn':
      case 'bodyCarry':
        return this.deadBodies.get(from.bodyId);
      case 'actorWorn':
      case 'actorCarry':
        return this.searchedActor(from.actorId);
      default:
        return undefined;
    }
  }

  private searchedEquipmentOwner(from: Location): Pick<Actor, 'worn' | 'carry'> {
    const owner = this.equipmentOwner(from);
    if (!owner) {
      throw new Error('Equipment of an actor that can resist cannot be removed');
    }
    return owner;
  }

  private remove(from: Location): void {
    const leaving = this.occupant(from);
    if (leaving) {
      this.settleFood(leaving, from);
    }
    switch (from.kind) {
      case 'face':
        this.mounted.splice(this.mounted.indexOf(from.mounted), 1);
        return;
      case 'buried':
        this.burial!.consume(from.cell, from.placed);
        return;
      case 'hand':
        delete this.hands[from.side];
        return;
      case 'worn':
        delete this.worn[from.slot];
        return;
      case 'pocket': {
        const grid = from.owner.pockets![from.pocket]!;
        grid.splice(grid.indexOf(from.placed), 1);
        this.slotChanged(from.owner, from.pocket);
        this.forgetEmptiedSize(from.owner);
        return;
      }
      case 'furniture': {
        const grid = from.entity.pockets![from.pocket]!;
        grid.splice(grid.indexOf(from.placed), 1);
        this.entities.contentsChanged(from.entity);
        return;
      }
      case 'pieceWork':
        this.entities.hostWork(from.entity, undefined);
        return;
      case 'vehicleWork':
        this.vehicles.hostWork(from.vehicleId, undefined);
        return;
      case 'bodyWorn':
      case 'actorWorn':
        delete this.searchedEquipmentOwner(from).worn[from.slot];
        return;
      case 'bodyCarry':
      case 'actorCarry':
        this.searchedEquipmentOwner(from).carry.splice(from.index, 1);
        return;
      case 'work':
        throw new Error('Craft inputs are owned by the work item');
      case 'vehicle':
        throw new Error('A fitted part is owned by its vehicle');
      case 'housing':
        throw new Error('A housed part is owned by its housing');
      case 'cable':
        throw new Error('A laid cable is owned by its piece');
      case 'process':
        throw new Error('A charge is owned by its processor');
      case 'slot':
        throw new Error('A fitted item is owned by its firearm');
      case 'pendingPile': {
        const pending = this.pendingPiles.get(pileKey(from.cell))!;
        pending.items.splice(from.index, 1);
        if (pending.items.length === 0) {
          this.pendingPiles.delete(pileKey(from.cell));
        }
        return;
      }
      default:
        from.pile.items.splice(from.pile.items.indexOf(from.placed), 1);
        if (from.pile.items.length === 0) {
          this.piles.delete(pileKey(from.pile.pos));
        }
    }
  }

  /** Tells the vehicles when a stowage slot changed, since the kit in a fitted part's slot blocks with its build. */
  private slotChanged(owner: Item, pocket: number): void {
    if (defOf(this.registry, owner.type).container?.pockets[pocket]?.slot !== undefined) {
      this.vehicles.restowed(owner);
    }
  }

  private put(item: Item, target: Target, at?: Spot): void {
    this.settleFood(item, undefined);
    const spot =
      this.containerOf(target)?.pockets['pocket' in target ? target.pocket : 0]?.layout === 'pile'
        ? {}
        : (at ?? { x: 0, y: 0, rotated: false });
    switch (target.kind) {
      case 'face':
        this.mounted.push({ item, anchor: structuredClone(target.anchor) });
        return;
      case 'hand':
        this.hands[target.side] = item;
        return;
      case 'worn':
        this.worn[wornSlotOf(this.registry, item)!] = item;
        return;
      case 'pocket':
        target.owner.pockets![target.pocket]!.push({ item, ...spot });
        this.slotChanged(target.owner, target.pocket);
        return;
      case 'furniture':
        target.entity.pockets![target.pocket]!.push({ item, ...spot });
        this.entities.contentsChanged(target.entity);
        return;
      default: {
        const key = pileKey(target.pos);
        const pile = this.piles.get(key) ?? { pos: [...target.pos], items: [] };
        pile.items.push({ item, ...spot });
        this.piles.set(key, pile);
      }
    }
  }
}

/** Reject registry-invalid topology before constructing or exposing a live inventory. */
const validateRepairTargets = (
  registry: Registry,
  tree: readonly { item: ItemState; location: { kind: string } }[],
): void => {
  // A fired charge is lost when its firing ends, so no unfinished work may still name it.
  const byUid = new Map(tree.filter(({ location }) => location.kind !== 'process').map(({ item }) => [item.uid, item]));
  for (const { item } of tree) {
    const { work } = item;
    const targetUid = work?.repairTarget?.kind === 'item' ? work.repairTarget.uid : undefined;
    if (!work || targetUid === undefined) {
      continue;
    }
    if (work.kind !== 'craft') {
      throw new Error('Disassembly cannot reference a repair target');
    }
    const recipe = registry.recipes.get(work.recipe);
    const target = byUid.get(targetUid);
    if (
      recipe?.kind !== 'repair' ||
      !target ||
      target.uid === item.uid ||
      !('item' in recipe.result) ||
      target.type !== recipe.result.item ||
      target.count !== 1
    ) {
      throw new Error('Missing or invalid repair target');
    }
  }
};

type Admits = NonNullable<ItemDef['container']>;

const assertSavedFirebox = (
  registry: Registry,
  source: FurnitureDef['heatSource'],
  saved: readonly (readonly { item: ItemState }[])[] | undefined,
): void => {
  if (source && saved?.[source.pocket]?.some(({ item }) => !takesAsFuel(source, defOf(registry, item.type)))) {
    throw new Error('Saved firebox holds what does not burn there');
  }
};

const assertSavedAdmitted = (
  registry: Registry,
  owner: string,
  saved: readonly (readonly { item: ItemState }[])[],
  admits?: Admits,
): void => {
  const unseated = saved.some((pocket, index) => {
    const slot = admits?.pockets[index]?.slot;
    return (
      slot !== undefined &&
      pocket.some(({ item }, n) =>
        slotRefusal(
          registry,
          { owner, id: slot },
          item,
          pocket.slice(0, n).map((entry) => entry.item),
        ),
      )
    );
  });
  if (unseated) {
    throw new Error('Saved stowage slot holds what it does not seat');
  }
  const contents = saved.flat();
  if (admits?.accepts && contents.some(({ item }) => !admits.accepts?.includes(item.type))) {
    throw new Error('Saved container holds a rejected item');
  }
  const holds = admits?.holds;
  const items = contents.map(({ item }) => item);
  if (holds && items.some((item, index) => holderRefusal(registry, holds, item, items.slice(0, index)))) {
    throw new Error('Saved holder holds what it does not admit');
  }
  if (containerRoom(registry, admits, items) < 0) {
    throw new Error('Saved container holds more than it admits');
  }
};

const commitBalances = (balances: readonly { item: Item; contents: NonNullable<Item['liquidContents']> }[]): void => {
  for (const { item, contents } of balances) {
    item.liquidContents = { ...contents };
  }
};

const validateWorkHosting = (
  registry: Registry,
  { state, vehicles }: { state: InventoryState; vehicles: VehicleInstancesState },
  tree: readonly { item: ItemState }[],
): void => {
  const hosted = new Set(
    [...state.entities.entities, ...vehicles.instances.map(({ vehicle }) => vehicle)].flatMap(({ work }) =>
      work ? [work.uid] : [],
    ),
  );
  for (const { item } of tree) {
    if (item.work && worldJob(item.work) !== hosted.has(item.uid)) {
      throw new Error('A world job must live on its host, and a host holds only a world job');
    }
  }
  for (const { vehicle } of vehicles.instances) {
    if (vehicle.work && !holdsOwnJob(registry, vehicle)) {
      throw new Error('A vehicle holds only its own part job');
    }
  }
  for (const entity of state.entities.entities) {
    if (entity.work && !jobNamesPiece(entity.work.work, entity)) {
      throw new Error('A piece holds only its own world job');
    }
  }
};

const validateActorWornState = (registry: Registry, actor: ActorState): void => {
  if (!Array.isArray(actor.carry)) {
    throw new Error('Missing actor carry ownership');
  }
  if (actor.outfit !== undefined && !registry.actorOutfits.has(actor.outfit)) {
    throw new Error(`Missing actor outfit ${actor.outfit}`);
  }
  if (!actor.worn || typeof actor.worn !== 'object' || Array.isArray(actor.worn)) {
    throw new Error('Missing actor worn ownership');
  }
  validateWornState(registry, actor.worn);
};

const validateMountedItems = (registry: Registry, state: InventoryState): void => {
  for (const { item, anchor } of state.mounted) {
    if (
      !validFaceAnchor(anchor) ||
      item.count !== 1 ||
      registry.items.get(item.type)?.explosive?.blast.materialTargets !== 'face-neighbours'
    ) {
      throw new Error('Invalid mounted item');
    }
    if (anchor.kind === 'piece') {
      const entity = state.entities.entities.find(({ uid }) => uid === anchor.uid);
      if (!entity || entity.carried || (anchor.part === 'leaf' && entity.broken)) {
        throw new Error('Missing mounted support');
      }
    }
  }
};

const inStockpile = (
  registry: Registry,
  location: TreeLocation<{ type: string }, unknown, { type: string }>,
): boolean => {
  if (location.kind === 'pocket') {
    return defOf(registry, location.owner.type).container?.stockpile === true;
  }
  if (location.kind === 'furniture') {
    return registry.furniture.get(location.entity.type)?.container?.stockpile === true;
  }
  return false;
};

/**
 * The whole state a saved one stands for: what its builds leave out is read from their blueprints and built again from
 * their factory inputs, along with the factory selves the next save compares them with.
 */
const expandVehicles = (
  registry: Registry,
  saved: SavedVehiclesState,
  seed: number | undefined,
): { state: VehicleInstancesState; factories: Map<number, KeptFactory> } => {
  // Factory builds own nothing until the collection takes them, so they are built apart from the restored inventory.
  const builder = new Inventory(registry, undefined, new BlockEntities(registry, seed));
  const factories = new Map<number, KeptFactory>();
  const instances = saved.instances.map(({ id, vehicle }) => {
    const { factory, sites, fittings, ...build } = vehicle;
    const { blueprint: type, placementKey, origin, facing } = build;
    const blueprint = type === undefined ? undefined : registry.vehicleBlueprints.get(type);
    if (factory && type !== undefined) {
      const self = builder.factoryVehicle({ blueprint: type, placementKey, origin, facing }, factory);
      factories.set(id, keepFactory(factory, self));
    }
    const builtSites = sites ?? (blueprint && blueprintSites(blueprint));
    const builtFittings = fittings ?? factories.get(id)?.build.fittings;
    if (!(builtSites && builtFittings)) {
      throw new Error(`Saved vehicle ${placementKey} cannot be built again`);
    }
    return { id, vehicle: { ...build, sites: builtSites, fittings: builtFittings } };
  });
  return { state: { ...saved, instances }, factories };
};

/** Where a cargo space off its vehicle can be while it holds something. */
const BUNDLE_PLACES: ReadonlySet<Location['kind']> = new Set([
  'hand',
  'pile',
  'vehicleWork',
  // A part a job holds, and a pile rubble came down on.
  'work',
  'buried',
  'pendingPile',
  'bodyCarry',
  'actorCarry',
]);

/** A cargo space off its vehicle has a size exactly while it holds something, and then is one bundle. */
const assertLooseCargo = (
  registry: Registry,
  state: InventoryState,
  item: ItemState,
  place: Location['kind'],
): void => {
  if (!defOf(registry, item.type).vehicle?.cargoSpace || place === 'vehicle') {
    return;
  }
  const loaded = loadBundle(registry, item) !== undefined;
  if ([item.cargo, item.pockets].some((kept) => loaded !== (kept !== undefined))) {
    throw new Error('A cargo space off its vehicle has a size and a pocket only while it holds something');
  }
  if (!loaded) {
    return;
  }
  if (!BUNDLE_PLACES.has(place)) {
    throw new Error('A loaded cargo space cannot be stowed');
  }
  if (place === 'hand' && (Object.keys(state.hands).length > 1 || tooHeavyForHands(registry, item))) {
    throw new Error('A loaded cargo space takes both hands and no more than they can carry');
  }
};

const assertAllLooseCargo = (
  registry: Registry,
  state: InventoryState,
  tree: ReturnType<typeof savedItemTree>,
): void => {
  for (const { item, location } of tree) {
    assertLooseCargo(registry, state, item, location.kind);
  }
};

/** A job may pin a tool since lost, never one the allocator has yet to make: a later item would answer for it. */
const assertPinsAllocated = (tree: ReturnType<typeof savedItemTree>, nextItemUid: number): void => {
  for (const { item } of tree) {
    const { work } = item;
    if (
      work?.kind === 'cellDisassembly' &&
      work.target.kind === 'fell' &&
      work.target.tools.some(({ uid }) => uid >= nextItemUid)
    ) {
      throw new Error('Invalid disassembly work payload');
    }
  }
};

const validateInventoryTree = (
  registry: Registry,
  state: InventoryState,
  vehicles: VehicleInstancesState,
  {
    actors = [],
    rubble,
  }: { actors?: readonly { id: number; actor: ActorState }[]; rubble?: SavedRubble | undefined } = {},
): void => {
  validateWornState(registry, state.worn);
  validateDeadBodies(state, registry);
  for (const { actor } of actors) {
    validateActorWornState(registry, actor);
  }
  itemIds(savedItemTree(state, vehicles, undefined, { actors }), state.nextItemUid);
  const tree = [...savedItemTree(state, vehicles, undefined, { actors })];
  validateRepairTargets(registry, tree);
  validateMountedItems(registry, state);
  validateWorkHosting(registry, { state, vehicles }, tree);
  const grid = (placed: readonly PlacedState[], size: GridSize) => {
    const previous: Placed[] = [];
    for (const entry of placed) {
      if (
        entry.x === undefined ||
        entry.y === undefined ||
        entry.rotated === undefined ||
        !Number.isInteger(entry.x) ||
        !Number.isInteger(entry.y) ||
        !fitsAt(registry, { size, placed: previous }, entry.item, { x: entry.x, y: entry.y, rotated: entry.rotated })
      ) {
        throw new Error('Invalid item placement');
      }
      previous.push(entry);
    }
  };
  const pockets = (
    type: string,
    saved: PlacedState[][] | undefined,
    specs: { grid?: [number, number] | undefined; layout?: string | undefined }[] | undefined,
    admits?: Admits,
  ) => {
    if (!specs) {
      if (saved !== undefined) {
        throw new Error(`${type} has no container`);
      }
      return;
    }
    if (saved?.length !== specs.length) {
      throw new Error(`${type} must have ${specs.length} pocket grids`);
    }
    assertSavedAdmitted(registry, type, saved, admits);
    for (const [index, spec] of specs.entries()) {
      if (spec.grid) {
        grid(saved[index]!, { w: spec.grid[0], h: spec.grid[1] });
      } else if (
        saved[index]!.some((entry) => entry.x !== undefined || entry.y !== undefined || entry.rotated !== undefined)
      ) {
        throw new Error('A pile entry has no grid placement');
      }
    }
  };
  for (const { item, location } of tree) {
    const def = defOf(registry, item.type);
    assertItemCount(def, item.count, inStockpile(registry, location));
    assertSavedLiquidContents(registry, item);
    const container =
      item.cargo && def.vehicle?.cargoSpace ? cargoGrid(item.cargo, def.vehicle.cargoSpace) : def.container;
    pockets(item.type, item.pockets, container?.pockets, def.container);
    if (defOf(registry, item.type).workInProgress && !item.work) {
      throw new Error('Missing craft work payload');
    }
    if (item.work) {
      validateWorkItem(registry, item);
    }
  }
  // What rubble buries is the world's to restore, but no more free of these rules.
  const withBuried = () => savedItemTree(state, vehicles, undefined, { actors, ...(rubble && { rubble }) });
  assertAllLooseCargo(registry, state, withBuried());
  assertPinsAllocated(withBuried(), state.nextItemUid);
  for (const pile of state.piles) {
    grid(pile.items, PILE_GRID);
  }
  for (const entity of state.entities.entities) {
    const def = registry.furniture.get(entity.type);
    if (!def) {
      throw new Error(`Unknown furniture ${entity.type}`);
    }
    pockets(entity.type, entity.pockets, def.container?.pockets, def.container);
    assertSavedFirebox(registry, def.heatSource, entity.pockets);
  }
};

/** Work aimed at a piece in the world, which lives on that piece (`packages/deadvox/DESIGN.md`, "World repair selection"). */
const worldJob = (work: NonNullable<ItemState['work']>): boolean =>
  work.kind === 'pieceDisassembly' || work.kind === 'partService' || work.repairTarget?.kind === 'entity';

const jobNamesPiece = (work: ItemState['work'], entity: { uid: number; type: string }): boolean => {
  if (work?.kind === 'partService') {
    return work.site.kind === 'slot' && work.site.furniture === entity.type;
  }
  return work?.kind === 'pieceDisassembly'
    ? work.furniture === entity.type
    : work?.repairTarget?.kind === 'entity' && work.repairTarget.uid === entity.uid;
};

const validDisassemblyComponents = (work: Extract<NonNullable<ItemState['work']>, { kind: 'disassembly' }>): boolean =>
  work.components.length === 1 && work.components[0]!.type === work.source && work.components[0]!.count === 1;

const validDisassemblySnapshot = (
  registry: Registry,
  source: ItemDef,
  work: Extract<NonNullable<ItemState['work']>, { kind: 'disassembly' }>,
): boolean => {
  const outputsAreValid = work.outputs.every(
    ({ item, count }) => registry.items.has(item) && Number.isSafeInteger(count) && count >= 1,
  );
  const expected = disassemblyOutputs(
    source,
    work.skillLevel,
    (quality) => work.toolLevels[quality] ?? 0,
    work.operation,
  );
  // Escrowed lights can keep burning; restore bounds the snapshot, not the later burn balance.
  const fullSource = { ...work.components[0]! };
  Reflect.deleteProperty(fullSource, 'burnRemainingGameSeconds');
  const liquids = disassemblyLiquidOutputs(registry, fullSource, work.skillLevel, {
    toolLevel: (quality) => work.toolLevels[quality] ?? 0,
    operation: work.operation,
  });
  return (
    outputsAreValid &&
    sameDisassemblyOutputs(expected, work.outputs) &&
    Array.isArray(work.liquids) &&
    Array.isArray(work.receivers) &&
    Array.isArray(work.spillApproval) &&
    validLiquidRecoveryChoices(work.liquids, work) &&
    work.liquids.every(
      ({ liquid, volumeMicrolitres }, index) =>
        registry.liquids.has(liquid) &&
        (index === 0 || compareCodeUnits(work.liquids[index - 1]!.liquid, liquid) < 0) &&
        volumeMicrolitres <= (liquids.find((amount) => amount.liquid === liquid)?.volumeMicrolitres ?? 0),
    )
  );
};

const validateCraftLiquidDraws = (
  registry: Registry,
  work: Extract<NonNullable<ItemState['work']>, { kind: 'craft' }>,
) => {
  const recipe = recipeForDestination(registry.recipes.get(work.recipe)!, work.destination);
  const liquidGroups = new Map<number, NonNullable<typeof work.liquids>[number]>();
  const perUnit = new Map<string, bigint>();
  const resultCount = BigInt(recipe.result.count);
  const maxSafe = BigInt(Number.MAX_SAFE_INTEGER);
  for (const draw of work.liquids ?? []) {
    if (
      !Number.isSafeInteger(draw.group) ||
      draw.group < 0 ||
      liquidGroups.has(draw.group) ||
      !registry.liquids.has(draw.liquid) ||
      !Number.isSafeInteger(draw.volumeMicrolitres) ||
      draw.volumeMicrolitres <= 0 ||
      !recipe.components[draw.group]?.some(
        (alternative, altIndex) =>
          'liquid' in alternative &&
          alternative.liquid === draw.liquid &&
          exactLiquidVolume(recipe, draw.group, altIndex) === BigInt(draw.volumeMicrolitres),
      ) ||
      !Array.isArray(draw.sources) ||
      draw.sources.length === 0 ||
      new Set(draw.sources.map(({ uid }) => uid)).size !== draw.sources.length ||
      draw.sources.some(
        ({ uid, volumeMicrolitres }) =>
          !Number.isSafeInteger(uid) || uid < 1 || !Number.isSafeInteger(volumeMicrolitres) || volumeMicrolitres <= 0,
      ) ||
      draw.sources.reduce((sum, source) => sum + BigInt(source.volumeMicrolitres), 0n) !==
        BigInt(draw.volumeMicrolitres)
    ) {
      throw new Error('Invalid craft liquid draws');
    }
    const drawVol = BigInt(draw.volumeMicrolitres);
    if (drawVol % resultCount !== 0n) {
      throw new Error('Invalid per-unit craft liquid volume');
    }
    const volume = (perUnit.get(draw.liquid) ?? 0n) + drawVol / resultCount;
    if (volume > maxSafe) {
      throw new Error('Invalid per-unit craft liquid volume');
    }
    perUnit.set(draw.liquid, volume);
    liquidGroups.set(draw.group, draw);
  }
  return liquidGroups;
};

const validWorkTarget = (
  target: NonNullable<ItemState['work']>['repairTarget'],
  recipe: RecipeDef | undefined,
): boolean => {
  if (target === undefined) {
    return true;
  }
  if (target.kind === 'cell') {
    return (
      target.cell.length === 3 &&
      target.cell.every(Number.isSafeInteger) &&
      Number.isSafeInteger(target.epoch) &&
      target.epoch >= 0 &&
      recipe?.repair?.block !== undefined
    );
  }
  if (target.kind !== 'item' && target.kind !== 'entity') {
    return false;
  }
  return (
    Number.isSafeInteger(target.uid) &&
    target.uid >= 1 &&
    (target.kind === 'entity') === (recipe?.repair?.entity !== undefined)
  );
};

interface CraftMatchFrame {
  group: number;
  altIndex: number;
  undo?: { item: string; previous: bigint };
}

const popCraftMatchFrame = (stack: CraftMatchFrame[], remaining: Map<string, bigint>): void => {
  const popped = stack.pop();
  if (popped?.undo) {
    remaining.set(popped.undo.item, popped.undo.previous);
  }
};

const tryPushCraftAlternative = (
  recipe: RecipeDef,
  frame: CraftMatchFrame,
  liquidGroups: ReadonlyMap<number, { liquid: string; volumeMicrolitres: number }>,
  remaining: Map<string, bigint>,
): CraftMatchFrame | undefined => {
  const { group, altIndex } = frame;
  frame.altIndex += 1;
  const alternative = recipe.components[group]![altIndex]!;
  const draw = liquidGroups.get(group);
  if ('liquid' in alternative) {
    return draw &&
      draw.liquid === alternative.liquid &&
      exactLiquidVolume(recipe, group, altIndex) === BigInt(draw.volumeMicrolitres)
      ? { group: group + 1, altIndex: 0 }
      : undefined;
  }
  if (draw) {
    return undefined;
  }
  const needed = exactComponentCount(recipe, group, altIndex);
  const available = remaining.get(alternative.item) ?? 0n;
  if (available < needed) {
    return undefined;
  }
  remaining.set(alternative.item, available - needed);
  return { group: group + 1, altIndex: 0, undo: { item: alternative.item, previous: available } };
};

const matchesRecipeComponents = (
  recipe: RecipeDef,
  components: readonly ItemState[],
  liquidGroups: ReadonlyMap<number, { liquid: string; volumeMicrolitres: number }>,
): boolean => {
  const remaining = new Map<string, bigint>();
  for (const component of components) {
    remaining.set(component.type, (remaining.get(component.type) ?? 0n) + BigInt(component.count));
  }
  const stack: CraftMatchFrame[] = [{ group: 0, altIndex: 0 }];
  while (stack.length > 0) {
    const frame = stack.at(-1)!;
    if (frame.group === recipe.components.length) {
      if ([...remaining.values()].every((count) => count === 0n)) {
        return true;
      }
      popCraftMatchFrame(stack, remaining);
      continue;
    }
    if (frame.altIndex >= recipe.components[frame.group]!.length) {
      popCraftMatchFrame(stack, remaining);
      continue;
    }
    const next = tryPushCraftAlternative(recipe, frame, liquidGroups, remaining);
    if (next) {
      stack.push(next);
    }
  }
  return false;
};

const validateCraftWorkItem = (
  registry: Registry,
  work: Extract<NonNullable<ItemState['work']>, { kind: 'craft' }>,
): void => {
  const sourceRecipe = registry.recipes.get(work.recipe);
  if (sourceRecipe && !validWorldDestination(work.destination, sourceRecipe)) {
    throw new Error(`Craft work destination does not suit recipe "${work.recipe}"`);
  }
  const recipe = sourceRecipe && recipeForDestination(sourceRecipe, work.destination);
  if (
    !recipe ||
    recipe.kind === 'process' ||
    (work.machine !== undefined) !== isMachineStation(registry, recipe.workstation) ||
    (recipe.kind === 'repair') !== (work.repairTarget !== undefined && work.repairAmount !== undefined) ||
    (work.repairTarget === undefined) !== (work.repairAmount === undefined) ||
    !validWorkTarget(work.repairTarget, recipe) ||
    (work.repairAmount !== undefined &&
      (!Number.isFinite(work.repairAmount) ||
        work.repairAmount <= 0 ||
        (work.repairTarget?.kind === 'item' && work.repairAmount > 1)))
  ) {
    throw new Error('Invalid craft work payload');
  }
  const liquidGroups = validateCraftLiquidDraws(registry, work);
  if (!matchesRecipeComponents(recipe, work.components, liquidGroups)) {
    throw new Error('Craft inputs do not match recipe');
  }
};

const validateDisassemblyWorkItem = (
  registry: Registry,
  work: Extract<NonNullable<ItemState['work']>, { kind: 'disassembly' }>,
): void => {
  const source = registry.items.get(work.source);
  if (!source) {
    throw new Error('Invalid disassembly work payload');
  }
  if (!(source.disassembly || source.salvage)) {
    throw new Error('Invalid disassembly work payload');
  }
  if (
    (work.operation !== 'salvage' && work.operation !== 'disassembly') ||
    (work.operation === 'salvage' ? !source.salvage : !source.disassembly)
  ) {
    throw new Error('Invalid disassembly work operation');
  }
  const duration = disassemblyWorkTime(source, work.operation);
  if (!validDisassemblyToolLevels(source, work.toolLevels, work.operation)) {
    throw new Error('Invalid disassembly work payload');
  }
  if (
    !Number.isFinite(work.gather) ||
    work.gather < 0 ||
    work.duration !== work.gather + duration ||
    !Number.isSafeInteger(work.skillLevel) ||
    work.skillLevel < SKILL_LEVEL_MIN ||
    work.skillLevel > SKILL_LEVEL_LEGENDARY ||
    !validDisassemblyComponents(work) ||
    !validDisassemblySnapshot(registry, source, work)
  ) {
    throw new Error('Invalid disassembly work payload');
  }
};

export const validateWorkItem = (registry: Registry, item: ItemState): void => {
  const work = item.work!;
  // A part job's spare comes back as itself, so it keeps what it carries.
  const commonInvalid =
    !defOf(registry, item.type).workInProgress ||
    item.count !== 1 ||
    !Number.isFinite(work.elapsed) ||
    !Number.isFinite(work.duration) ||
    work.elapsed < 0 ||
    work.duration < 0 ||
    // An instant part service still runs as a job, so review and Start stay one path for every slot
    // (`packages/deadvox/docs/holdout.md`, "Supplies and progression"); other work always takes time.
    (work.duration === 0 && work.kind !== 'partService') ||
    work.elapsed > work.duration ||
    work.components.some(
      (component) =>
        component.work || (work.kind !== 'partService' && (component.pockets ?? []).some((grid) => grid.length)),
    );
  if (commonInvalid) {
    throw new Error(work.kind === 'craft' ? 'Invalid craft work payload' : 'Invalid disassembly work payload');
  }
  switch (work.kind) {
    case 'craft':
      validateCraftWorkItem(registry, work);
      return;
    case 'disassembly':
      validateDisassemblyWorkItem(registry, work);
      return;
    case 'pieceDisassembly':
      validatePieceDisassemblyWorkItem(registry, work);
      return;
    case 'cellDisassembly':
      validateCellDisassemblyWorkItem(registry, work);
      return;
    case 'partService':
      validatePartServiceWorkItem(registry, work);
      return;
    default:
      throw new Error('Unknown work kind');
  }
};

/** What the item alone can say of its site; a vehicle's own sites are checked where the job lies (`holdsOwnJob`). */
const validPartServiceSite = (
  registry: Registry,
  { site, part, duration }: Extract<NonNullable<ItemState['work']>, { kind: 'partService' }>,
): boolean => {
  if (site.kind === 'vehicle') {
    return registry.items.get(part)?.vehicle !== undefined;
  }
  const slot = housingBlueprint(registry, site.furniture)?.slots.find(({ id }) => id === site.slot);
  return slot?.accepts.includes(part) === true && duration === slot.service.timeGameMinutes;
};

/** A fit holds exactly its one spare; a remove holds nothing, since its part leaves the slot only at the finish. */
const validatePartServiceWorkItem = (
  registry: Registry,
  work: Extract<NonNullable<ItemState['work']>, { kind: 'partService' }>,
): void => {
  const [spare, ...rest] = work.components;
  const components =
    work.operation === 'fit'
      ? rest.length === 0 && spare?.type === work.part && spare.count === 1
      : work.operation === 'remove' && spare === undefined;
  if (!(validPartServiceSite(registry, work) && components) || work.repairTarget !== undefined) {
    throw new Error('Invalid part service work payload');
  }
};

const validateCellDisassemblyWorkItem = (
  registry: Registry,
  work: Extract<NonNullable<ItemState['work']>, { kind: 'cellDisassembly' }>,
): void => {
  const { target } = work;
  const clear = cellTargetWork(registry, target);
  // A rubble job pins an episode its cell was stamped with; a tree's or a deposit's cells have never been replaced.
  const episode = target.kind === 'rubble' ? target.epoch >= 1 : target.epoch === 0;
  if (
    !(clear && episode && Number.isSafeInteger(target.epoch) && isCell(target.cell)) ||
    work.components.length > 0 ||
    work.repairTarget !== undefined ||
    work.duration !== clear.timeGameMinutes ||
    !sameDisassemblyOutputs(clear.outputs, work.outputs)
  ) {
    throw new Error('Invalid disassembly work payload');
  }
};

const isCell = (cell: Readonly<Vec3>): boolean => cell.length === 3 && cell.every(Number.isSafeInteger);

/** What content gives the job a saved cell target names. */
const cellTargetWork = (registry: Registry, target: CellWorkTarget) => {
  switch (target.kind) {
    case 'fell':
      return felled(registry, target);
    case 'dig':
      return digWork(registry, target.block);
    default:
      return rubbleClearWork(registry, target.block);
  }
};

/** What content gives a saved fell job, if its tools are the very qualities and levels asked, whoever holds them now. */
const felled = (registry: Registry, { block, shape, origin, tools }: FellTarget) => {
  const work = fellWork(registry, block, shape);
  const asked = work && new Map(work.qualities.map(({ quality, level }) => [quality, level]));
  const pinned = new Set(tools.map(({ quality }) => quality));
  const sound =
    asked &&
    isCell(origin) &&
    tools.length === asked.size &&
    pinned.size === asked.size &&
    tools.every(({ quality, level, uid }) => asked.get(quality) === level && Number.isSafeInteger(uid) && uid > 0);
  return sound ? work : undefined;
};

const validatePieceDisassemblyWorkItem = (
  registry: Registry,
  work: Extract<NonNullable<ItemState['work']>, { kind: 'pieceDisassembly' }>,
): void => {
  const recovery = pieceRecoveryWork(registry, work.furniture, work.boarding);
  if (
    !recovery ||
    work.components.length > 0 ||
    work.repairTarget !== undefined ||
    work.duration !== recovery.timeGameMinutes ||
    !Number.isSafeInteger(work.skillLevel) ||
    work.skillLevel < SKILL_LEVEL_MIN ||
    work.skillLevel > SKILL_LEVEL_LEGENDARY ||
    !validPieceToolLevels(recovery, work.toolLevels) ||
    !sameDisassemblyOutputs(pieceDisassemblyOutputs(recovery, work.skillLevel, work.toolLevels), work.outputs)
  ) {
    throw new Error('Invalid disassembly work payload');
  }
};

/** Where an item lies in a grid, if it's in one. */
export const spotOf = (at: Location): Spot | undefined =>
  'placed' in at && at.placed.x !== undefined && at.placed.y !== undefined && at.placed.rotated !== undefined
    ? { x: at.placed.x, y: at.placed.y, rotated: at.placed.rotated }
    : undefined;

/** A target in the same grid as a location, at a spot: for turning an item where it lies. */
export const sameGrid = (at: Location, spot: Spot | undefined): Target | undefined => {
  if (!spot) {
    return undefined;
  }
  switch (at.kind) {
    case 'pocket':
      return { kind: 'pocket', owner: at.owner, pocket: at.pocket, at: spot };
    case 'pile':
      return { kind: 'pile', pos: at.pile.pos, at: spot };
    case 'furniture':
      return { kind: 'furniture', entity: at.entity, pocket: at.pocket, at: spot };
    default:
      return undefined;
  }
};

/** A short description of a target, for the action queue. */
export const describeTarget = (inventory: Inventory, target: Target): string => {
  switch (target.kind) {
    case 'hand':
      return coreLabel(inventory.registry, target.side === 'right' ? 'toRightHand' : 'toLeftHand');
    case 'worn':
      return coreLabel(inventory.registry, 'toWorn');
    case 'pocket': {
      const pocket = defOf(inventory.registry, target.owner.type).container?.pockets[target.pocket];
      const name = inventory.name(target.owner);
      return pocket?.name ? coreLabel(inventory.registry, 'pocket', { container: name, pocket: pocket.name }) : name;
    }
    case 'furniture':
      return inventory.entities.defOf(target.entity).name.toLowerCase();
    default:
      return coreLabel(inventory.registry, 'toFloor');
  }
};

function validateDeadBodies(state: InventoryState, registry: Registry) {
  const bodyIds = new Set<number>();
  for (const body of state.deadBodies) {
    if (bodyIds.has(body.id)) {
      throw new Error('Duplicate dead body id');
    }
    bodyIds.add(body.id);
    restoreDeadBody(registry, body);
  }
  if (!Number.isSafeInteger(state.nextDeadBodyId) || state.nextDeadBodyId <= Math.max(0, ...bodyIds)) {
    throw new Error('Invalid dead body allocator');
  }
}
