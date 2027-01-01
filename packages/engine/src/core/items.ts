import { claimed } from './capabilities.ts';
import { type CellWorkTarget, copyCellWorkTarget } from './cellWork.ts';
import { compareCodeUnits } from './codeUnitOrder.ts';
import { assertBatteryEnergy, CONSUMABLE_SLOT, consumableFields } from './consumable.ts';
import type { ItemDef, ModelDef, RecipeDef, Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { RecoveryOperation } from './disassembly.ts';
import { assertFirearmState, type FirearmState, snapshotFirearm } from './firearmState.ts';
import {
  assertFoodExposure,
  equalFoodExposure,
  type FoodExposure,
  initialFoodExposure,
  projectFoodExposure,
} from './food.ts';
import { type LiquidAmount, type LiquidRecoveryChoices, vesselAccepts } from './liquids.ts';
import {
  itemHasFittedSlots,
  magazineContentsReason,
  magazineSpec,
  magazineWellCalibre,
  slotsReason,
} from './magazine.ts';
import { modelBodyMassKg } from './modelMass.ts';
import { assertPaperMapItem, type PaperMapCoverage } from './paperMap.ts';
import type { InventoryTuningDef, LiquidContents } from './schema.ts';
import { freezeSnapshot } from './snapshotData.ts';
import type { VehicleWorkTarget } from './vehicleInstances.ts';
import { copyWorldDestination, type WorldDestination } from './worldDestination.ts';

export type WorkTarget =
  | { kind: 'item'; uid: number }
  | { kind: 'entity'; uid: number }
  | { kind: 'cell'; cell: Vec3; epoch: number };
export const copyWorkTarget = (target: WorkTarget): WorkTarget =>
  target.kind === 'cell'
    ? { kind: 'cell', cell: [...target.cell], epoch: target.epoch }
    : { kind: target.kind, uid: target.uid };
const repairTargetFields = ({ repairTarget }: { repairTarget?: WorkTarget }) =>
  repairTarget ? { repairTarget: copyWorkTarget(repairTarget) } : {};

/** Craft or disassembly inputs/progress have exactly one owner: this ordinary item subtree. */
interface WorkProgress<Node> {
  elapsed: number;
  duration: number;
  components: Node[];
  repairTarget?: WorkTarget;
  repairAmount?: number;
}
interface RecordedLiquidDraw {
  group: number;
  liquid: string;
  volumeMicrolitres: number;
  sources: { uid: number; volumeMicrolitres: number }[];
}
const workFields = <Node>(work: CraftWork<Node>): CraftWork<Node> => {
  switch (work.kind) {
    case 'craft':
      return {
        ...work,
        ...repairTargetFields(work),
        ...(work.destination ? { destination: copyWorldDestination(work.destination) } : {}),
        ...(work.liquids === undefined
          ? {}
          : {
              liquids: work.liquids.map((draw) => ({
                ...draw,
                sources: draw.sources.map((source) => ({ ...source })),
              })),
            }),
      };
    case 'disassembly':
      return {
        ...work,
        ...repairTargetFields(work),
        liquids: work.liquids.map((liquid) => ({ ...liquid })),
        receivers: work.receivers.map((receiver) => ({ ...receiver })),
        spillApproval: work.spillApproval.map((approval) => ({ ...approval })),
        outputs: work.outputs.map((output) => ({ ...output })),
        toolLevels: { ...work.toolLevels },
      };
    case 'pieceDisassembly':
      return {
        ...work,
        ...repairTargetFields(work),
        outputs: work.outputs.map((output) => ({ ...output })),
        toolLevels: { ...work.toolLevels },
      };
    case 'cellDisassembly':
      return {
        ...work,
        target: copyCellWorkTarget(work.target),
        outputs: work.outputs.map((output) => ({ ...output })),
      };
    case 'partService':
      return { ...work, site: { ...work.site } };
    default:
      throw new Error('Unknown work kind');
  }
};
const craftedLiquidFields = (item: { craftedLiquids?: { liquid: string; volumeMicrolitres: number }[] }) =>
  item.craftedLiquids === undefined ? {} : { craftedLiquids: item.craftedLiquids.map((liquid) => ({ ...liquid })) };

type CraftWork<Node> =
  | (WorkProgress<Node> & {
      kind: 'craft';
      recipe: string;
      liquids?: RecordedLiquidDraw[];
      destination?: WorldDestination;
      /** The powered workstation whose power moves this job; without one the worker's time does. */
      machine?: number;
    })
  | (WorkProgress<Node> & {
      kind: 'disassembly';
      source: string;
      operation: RecoveryOperation;
      liquids: LiquidAmount[];
      receivers: NonNullable<LiquidRecoveryChoices['receivers']>;
      spillApproval: LiquidAmount[];
      skillLevel: number;
      toolLevels: Record<string, number>;
      gather: number;
      outputs: { item: string; count: number }[];
    })
  /** Taking apart the piece that hosts this work; it has no inputs, since the piece itself is the source. */
  | (WorkProgress<Node> & {
      kind: 'pieceDisassembly';
      furniture: string;
      /** The boarding removed from the host, if the host itself remains. */
      boarding?: string;
      skillLevel: number;
      toolLevels: Record<string, number>;
      outputs: { item: string; count: number }[];
    })
  /** Work on the terrain cell its target names; the world is the source, so it has no inputs and no skill rolls. */
  | (WorkProgress<Node> & {
      kind: 'cellDisassembly';
      target: CellWorkTarget;
      outputs: { item: string; count: number }[];
    })
  /**
   * Removing or fitting the part at one site of what hosts this work. A fit holds its spare as the one component until
   * it goes in; a remove has none, since the part leaves its site only when the job finishes.
   */
  | (WorkProgress<Node> & {
      kind: 'partService';
      site: PartJobSite;
      operation: PartServiceOperation;
      part: string;
    });

export type PartServiceOperation = 'remove' | 'fit';

/**
 * Where a part job works, told apart by `kind`, one for each kind of host: one slot of a housing, or one site of a
 * vehicle. A vehicle site carries the placement too, since an add-on goes where the player puts it.
 */
export type PartJobSite =
  | { kind: 'slot'; furniture: string; slot: string }
  | { kind: 'vehicle'; target: VehicleWorkTarget };

/** Scalar and pocket fields are shared by live items and their saved tree. */
export interface ItemFields<Node> {
  count: number;
  paperMap?: PaperMapCoverage;
  /** Units in this stack already included in the death-screen loot tally. */
  lootedCount?: number;
  /** 0 (ruined) to 1 (pristine). */
  condition: number;
  /** Battery charge, fuel and the like; absent means full (as found). */
  charges?: number | undefined;
  batteryMicrojoules?: number;
  liquidContents?: LiquidContents;
  liquidBurnRemainder?: number;
  craftedLiquids?: { liquid: string; volumeMicrolitres: number }[];
  /** A light that's switched on. */
  on?: boolean;
  /** Remaining consumable-light burn in Game seconds; absent until first ignition. */
  burnRemainingGameSeconds?: number;
  /** Game-clock timestamp at the last burn-state update; present only while lit. */
  litAtGameTimestamp?: number | undefined;
  /** An explosive whose pin is out (core/explosive.ts). */
  pinPulled?: true | undefined;
  /** An explosive's fuse left in Sim seconds; present once it has left the hand with the pin out. */
  fuseRemainingSimSeconds?: number;
  /** A trap lying set on the floor, or shut on a leg (core/bearTrap.ts); absent while it is safe to carry. */
  trap?: TrapState | undefined;
  /**
   * Game-clock timestamp when it was made; absent means before the world began (day 1,
   * 00:00). This is provenance, not the food exposure authority.
   */
  madeAtGameTimestamp?: number | undefined;
  foodExposure?: FoodExposure | undefined;
  /** One grid per pocket of the type's container, in the type's pocket order. */
  pockets?: PlacedItem<Node>[][];
  /** Chamber contents and in-flight mechanical action; separate from handling jobs. */
  firearm?: FirearmState;
  /** A magazine's cartridge item types in feed order, top round first (core/magazine.ts). */
  cartridges?: string[];
  /** A cargo space's size in inventory cells along x, y and z, kept from fitting to disassembly (core/cargoSpace.ts). */
  cargo?: [x: number, y: number, z: number];
  /** A vehicle part's paint, a `finishes` id: set at spawn, then this copy's own wherever it goes. */
  finish?: string;
  /** Items fitted to this one, owned by it like work components. Keys are exported mount IDs or named device slots. */
  slots?: ItemSlots<Node>;
  work?: CraftWork<Node> | undefined;
}

/** Holding an actor by id, or the player when `actor` is absent. */
export type TrapState = { state: 'armed' } | { state: 'holding'; actor?: number; remainingSimSeconds: number };

type ItemSlots<Node> = Record<string, Node>;

export interface Item extends ItemFields<Item> {
  /** Unique per world; never reused. */
  readonly uid: number;
  type: string;
}

/** A pocket entry; only grid entries carry a top-left cell and orientation. */
export interface PlacedItem<Node> {
  item: Node;
  x?: number | undefined;
  y?: number | undefined;
  rotated?: boolean | undefined;
}

export interface ItemState extends ItemFields<ItemState> {
  uid: number;
  type: string;
}

export type Placed = PlacedItem<Item>;
export type PlacedState = PlacedItem<ItemState>;

const trapField = (trap: TrapState | undefined): { trap?: TrapState } =>
  trap === undefined ? {} : { trap: { ...trap } };

const cargoField = (cargo: ItemFields<unknown>['cargo']): Pick<ItemFields<unknown>, 'cargo'> =>
  cargo === undefined ? {} : { cargo: [...cargo] };

const finishField = (finish: string | undefined): { finish?: string } => (finish === undefined ? {} : { finish });

const foodExposureField = (
  exposure: FoodExposure | undefined,
  foodAt: number | undefined,
): { foodExposure?: FoodExposure } =>
  exposure === undefined
    ? {}
    : { foodExposure: foodAt === undefined ? { ...exposure } : projectFoodExposure(exposure, foodAt) };

const liquidContentsField = (contents: LiquidContents | undefined): { liquidContents?: LiquidContents } =>
  contents === undefined ? {} : { liquidContents: { ...contents } };

const liquidBurnField = (remainder: number | undefined): { liquidBurnRemainder?: number } =>
  remainder === undefined ? {} : { liquidBurnRemainder: remainder };

const paperMapField = (paperMap: PaperMapCoverage | undefined): { paperMap?: PaperMapCoverage } =>
  paperMap === undefined ? {} : { paperMap: { ...paperMap } };

/**
 * Immutable, isolated item tree suitable for a save snapshot. With `foodAt`, the copy carries exposure settled at
 * that game millisecond while the live item keeps its own watermark, so capturing never changes live state.
 */
export const snapshotItem = (item: Item, foodAt?: number): Readonly<ItemState> =>
  freezeSnapshot({
    uid: item.uid,
    type: item.type,
    count: item.count,
    ...(item.lootedCount === undefined ? {} : { lootedCount: item.lootedCount }),
    condition: item.condition,
    ...consumableFields(item),
    ...(item.on === undefined ? {} : { on: item.on }),
    ...(item.burnRemainingGameSeconds === undefined ? {} : { burnRemainingGameSeconds: item.burnRemainingGameSeconds }),
    ...(item.litAtGameTimestamp === undefined ? {} : { litAtGameTimestamp: item.litAtGameTimestamp }),
    ...(item.pinPulled === undefined ? {} : { pinPulled: item.pinPulled }),
    ...(item.fuseRemainingSimSeconds === undefined ? {} : { fuseRemainingSimSeconds: item.fuseRemainingSimSeconds }),
    ...trapField(item.trap),
    ...(item.madeAtGameTimestamp === undefined ? {} : { madeAtGameTimestamp: item.madeAtGameTimestamp }),
    ...foodExposureField(item.foodExposure, foodAt),
    ...(item.firearm === undefined ? {} : { firearm: snapshotFirearm(item.firearm) }),
    ...(item.cartridges === undefined ? {} : { cartridges: [...item.cartridges] }),
    ...cargoField(item.cargo),
    ...finishField(item.finish),
    ...paperMapField(item.paperMap),
    ...liquidContentsField(item.liquidContents),
    ...liquidBurnField(item.liquidBurnRemainder),
    ...craftedLiquidFields(item),
    ...(item.slots === undefined
      ? {}
      : {
          slots: Object.fromEntries(
            Object.entries(item.slots)
              .filter((entry): entry is [string, Item] => entry[1] !== undefined)
              .map(([slot, child]) => [slot, snapshotItem(child, foodAt) as ItemState]),
          ),
        }),
    ...(item.pockets === undefined
      ? {}
      : { pockets: item.pockets.map((grid) => grid.map((placed) => snapshotPlaced(placed, foodAt))) }),
    ...(item.work === undefined
      ? {}
      : {
          work: {
            ...workFields(item.work),
            components: item.work.components.map((component) => snapshotItem(component, foodAt) as ItemState),
          },
        }),
  });

export const snapshotPlaced = ({ item, x, y, rotated }: Placed, foodAt?: number): Readonly<PlacedState> =>
  freezeSnapshot({ item: snapshotItem(item, foodAt) as ItemState, ...(x === undefined ? {} : { x, y, rotated }) });

const assertSavedBurnState = (def: ItemDef, state: ItemState): void => {
  const burnTime = def.light?.burnTimeGameHours;
  const invalidRemaining =
    state.burnRemainingGameSeconds !== undefined &&
    (burnTime === undefined ||
      state.burnRemainingGameSeconds > burnTime ||
      !Number.isFinite(state.burnRemainingGameSeconds));
  const missingActiveState =
    state.litAtGameTimestamp !== undefined &&
    (state.on !== true ||
      (def.light?.liquidFuel
        ? !Number.isSafeInteger(Math.round(state.litAtGameTimestamp * 1_000_000)) || state.litAtGameTimestamp < 0
        : burnTime === undefined || state.burnRemainingGameSeconds === undefined));
  const litWithoutBurnState =
    state.on === true &&
    (def.light?.liquidFuel
      ? state.litAtGameTimestamp === undefined
      : burnTime !== undefined &&
        (state.burnRemainingGameSeconds === undefined || state.litAtGameTimestamp === undefined));
  if (invalidRemaining || missingActiveState || litWithoutBurnState) {
    throw new Error('Invalid saved light burn state');
  }
};

/** A pin is pulled on one explosive, and only an explosive with its pin pulled has a fuse burning. */
const assertSavedFuse = (def: ItemDef, state: ItemState): void => {
  const fuse = state.fuseRemainingSimSeconds;
  const pinValid = state.pinPulled === undefined || (state.pinPulled === true && def.explosive && state.count === 1);
  const fuseValid =
    fuse === undefined ||
    (def.explosive !== undefined &&
      state.pinPulled &&
      Number.isFinite(fuse) &&
      fuse >= 0 &&
      fuse <= def.explosive.fuseSimSeconds);
  if (!(pinValid && fuseValid)) {
    throw new Error('Invalid saved explosive pin or fuse');
  }
};

/** Only a single trap is set or shut, and a hold never outlasts the trap's own. */
const assertSavedTrap = (def: ItemDef, state: ItemState): void => {
  const { trap } = state;
  if (trap === undefined) {
    return;
  }
  const holdValid =
    trap.state === 'armed' ||
    (Number.isFinite(trap.remainingSimSeconds) &&
      trap.remainingSimSeconds > 0 &&
      trap.remainingSimSeconds <= (def.trap?.holdSimSeconds ?? 0) &&
      (trap.actor === undefined || Number.isSafeInteger(trap.actor)));
  if (!(def.trap && state.count === 1 && holdValid)) {
    throw new Error('Invalid saved trap state');
  }
};

/** Only a cargo space has a size, in whole cells, and its one pocket is its floor. */
const assertSavedCargo = (def: ItemDef, state: ItemState): void => {
  const { cargo } = state;
  if (
    cargo !== undefined &&
    !(
      def.vehicle?.cargoSpace &&
      state.count === 1 &&
      cargo.length === 3 &&
      cargo.every((cells) => Number.isSafeInteger(cells) && cells >= 1) &&
      state.pockets?.length === 1
    )
  ) {
    throw new Error('Invalid saved cargo space');
  }
};

/** Only a vehicle part is painted; a name its packs no longer provide draws the part's own material. */
const assertSavedFinish = (def: ItemDef, state: ItemState): void => {
  if (state.finish !== undefined && !(def.vehicle && state.finish !== '')) {
    throw new Error('Invalid saved finish');
  }
};

const assertSavedLootCount = (state: ItemState): void => {
  if (
    state.lootedCount !== undefined &&
    (!Number.isSafeInteger(state.lootedCount) || state.lootedCount < 0 || state.lootedCount > state.count)
  ) {
    throw new Error('Invalid saved looted item count');
  }
};

const restoreFirearmState = (registry: Registry, def: ItemDef, state: ItemState): FirearmState | undefined => {
  const { firearm } = state;
  if (firearm === undefined) {
    return undefined;
  }
  if (!def.firearm || state.count !== 1) {
    throw new Error('Mechanical firearm state needs one firearm');
  }
  assertFirearmState(firearm);
  assertAmmunition(registry, state.type, firearm);
  if (firearm.roundType !== undefined) {
    defOf(registry, firearm.roundType);
  }
  return structuredClone(firearm);
};

const restoreWork = (registry: Registry, work: NonNullable<ItemState['work']>): NonNullable<Item['work']> => ({
  ...workFields(work),
  components: work.components.map((component) => restoreItem(registry, component)),
});

const assertLiquidBurn = (registry: Registry, state: ItemState): void => {
  const { light } = defOf(registry, state.type);
  const remainder = state.liquidBurnRemainder;
  if (light?.liquidFuel) {
    assertSavedBurnState(defOf(registry, state.type), state);
  }
  if (
    light?.liquidFuel
      ? !(Number.isSafeInteger(remainder) && remainder! >= 0 && remainder! < 1_000_000)
      : remainder !== undefined
  ) {
    throw new Error('Invalid saved liquid burn remainder');
  }
  const contents = state.liquidContents;
  if (
    light?.liquidFuel &&
    state.on &&
    !(contents?.kind === 'filled' && light.liquidFuel.accepts.includes(contents.liquid))
  ) {
    throw new Error('Invalid saved lit reservoir contents');
  }
};

export const assertSavedLiquidContents = (registry: Registry, state: ItemState): void => {
  assertLiquidBurn(registry, state);
  const { vessel, light } = defOf(registry, state.type);
  const contents = state.liquidContents;
  if (!vessel) {
    if (contents !== undefined) {
      throw new Error('Invalid saved liquid contents: item has no vessel');
    }
    return;
  }
  const valid =
    state.count === 1 &&
    state.charges === undefined &&
    state.batteryMicrojoules === undefined &&
    state.burnRemainingGameSeconds === undefined &&
    (light?.liquidFuel !== undefined || state.litAtGameTimestamp === undefined) &&
    contents !== undefined &&
    contents !== null &&
    ((contents.kind === 'empty' && Object.keys(contents).length === 1) ||
      (contents.kind === 'filled' &&
        Object.keys(contents).length === 3 &&
        registry.liquids.has(contents.liquid) &&
        vesselAccepts(vessel, contents.liquid) &&
        Number.isSafeInteger(contents.volumeMicrolitres) &&
        contents.volumeMicrolitres > 0 &&
        contents.volumeMicrolitres <= vessel.capacityMicrolitres));
  if (!valid) {
    throw new Error('Invalid saved liquid contents');
  }
};

export const assertCraftedLiquids = (registry: Registry, state: ItemState): void => {
  if (
    state.craftedLiquids !== undefined &&
    (!Array.isArray(state.craftedLiquids) ||
      state.craftedLiquids.length === 0 ||
      state.craftedLiquids.some(
        (entry, index, records) =>
          !(entry && registry.liquids.has(entry.liquid) && Number.isSafeInteger(entry.volumeMicrolitres)) ||
          entry.volumeMicrolitres <= 0 ||
          (index > 0 && compareCodeUnits(records[index - 1]!.liquid, entry.liquid) >= 0),
      ))
  ) {
    throw new Error('Invalid saved crafted liquids');
  }
};

export const itemStackLimit = (def: ItemDef, stockpile = false): number =>
  (stockpile ? (def.stockpileStack ?? def.stack) : def.stack) ?? 1;

export const assertItemQuantity = (count: number): void => {
  if (!Number.isSafeInteger(count) || count < 1) {
    throw new Error(`Invalid item quantity ${count}`);
  }
};

export const assertItemCount = (def: ItemDef, count: number, stockpile = false): void => {
  const limit = itemStackLimit(def, stockpile);
  if (!Number.isSafeInteger(count) || count < 1 || count > limit) {
    throw new Error(`Item "${def.id}" needs a positive integer count within its stack limit of ${limit}; got ${count}`);
  }
};

export const restoreItem = (registry: Registry, state: ItemState, stockpile = false): Item => {
  const def = defOf(registry, state.type);
  assertPaperMapItem(def, state.count, state.paperMap);
  assertItemCount(def, state.count, stockpile);
  assertFoodExposure(registry, state);
  assertSavedLiquidContents(registry, state);
  assertCraftedLiquids(registry, state);
  assertSavedBurnState(def, state);
  assertSavedFuse(def, state);
  assertSavedTrap(def, state);
  assertSavedLootCount(state);
  assertSavedCargo(def, state);
  assertSavedFinish(def, state);
  assertBatteryEnergy(registry, state);
  const firearm = restoreFirearmState(registry, def, state);
  const magazineReason =
    magazineContentsReason(registry, state.type, state.cartridges) ?? slotsReason(registry, state.type, state.slots);
  if (magazineReason) {
    throw new Error(magazineReason);
  }
  return {
    uid: state.uid,
    type: state.type,
    count: state.count,
    ...(state.lootedCount === undefined ? {} : { lootedCount: state.lootedCount }),
    condition: state.condition,
    ...consumableFields(state),
    ...(state.on === undefined ? {} : { on: state.on }),
    ...(state.burnRemainingGameSeconds === undefined
      ? {}
      : { burnRemainingGameSeconds: state.burnRemainingGameSeconds }),
    ...(state.litAtGameTimestamp === undefined ? {} : { litAtGameTimestamp: state.litAtGameTimestamp }),
    ...(state.pinPulled === undefined ? {} : { pinPulled: state.pinPulled }),
    ...(state.fuseRemainingSimSeconds === undefined ? {} : { fuseRemainingSimSeconds: state.fuseRemainingSimSeconds }),
    ...trapField(state.trap),
    ...(state.madeAtGameTimestamp === undefined ? {} : { madeAtGameTimestamp: state.madeAtGameTimestamp }),
    ...(state.foodExposure === undefined ? {} : { foodExposure: { ...state.foodExposure } }),
    ...(firearm === undefined ? {} : { firearm }),
    ...(state.cartridges === undefined ? {} : { cartridges: [...state.cartridges] }),
    ...cargoField(state.cargo),
    ...finishField(state.finish),
    ...paperMapField(state.paperMap),
    ...liquidContentsField(state.liquidContents),
    ...liquidBurnField(state.liquidBurnRemainder),
    ...craftedLiquidFields(state),
    ...(state.slots === undefined
      ? {}
      : {
          slots: Object.fromEntries(
            Object.entries(state.slots).map(([slot, child]) => [slot, restoreItem(registry, child)]),
          ),
        }),
    ...(state.pockets === undefined
      ? {}
      : {
          pockets: state.pockets.map((grid) => grid.map((p) => restorePlaced(registry, p, def.container?.stockpile))),
        }),
    ...(state.work === undefined ? {} : { work: restoreWork(registry, state.work) }),
  };
};

export const restorePlaced = (registry: Registry, state: PlacedState, stockpile = false): Placed => ({
  item: restoreItem(registry, state.item, stockpile),
  ...(state.x === undefined ? {} : { x: state.x, y: state.y, rotated: state.rotated }),
});

export interface GridSize {
  w: number;
  h: number;
}

/** Pile pockets share entries and admission with grids, but not cell geometry. */
export interface StorageLayout {
  /** Absent for a pile layout, which has no cell geometry. */
  size?: GridSize | undefined;
  placed: readonly Placed[];
}

/** A place in a grid; `ignore` is an item whose own cells count as free (it's the one moving). */
export interface SpotCheck {
  x: number;
  y: number;
  rotated: boolean;
  ignore?: Item | undefined;
}

interface FittedEntry {
  readonly slot: string;
  readonly item: string;
}

interface ModelDefaultCache {
  readonly entries: readonly FittedEntry[];
  readonly hasConsumableSlot: boolean;
}

interface LruFittedEntry {
  readonly kind: 'model' | 'comesWith';
  readonly size: number;
}

/**
 * Scoped, read-only index over a single immutable analysis pass of a `Registry`.
 * Never cached globally across calls so mutations or same-size overrides on a `Registry`
 * cannot leave fitted counts stale; descendant maps are bounded to valid tree sizes and a
 * fixed entry cap to avoid quadratic memory growth on long chains.
 */
export interface FittedItemIndex {
  readonly registry: Registry;
  readonly attachmentItems: ReadonlyMap<string, string>;
  readonly comesWithRefCount: ReadonlyMap<string, number>;
  /** Exact set of item ids that appear as a mounted default attachment or a `comesWith` child anywhere in `registry`. */
  readonly fittedTargets: ReadonlySet<string>;
  /** Subset of `fittedTargets` reachable from any model's `gun.attachments` via attachments or `comesWith` chains. */
  readonly modelReachableTargets: ReadonlySet<string>;
  readonly modelDefaults: Map<ModelDef, ModelDefaultCache>;
  readonly modelFitted: Map<ModelDef, ReadonlyMap<string, bigint>>;
  readonly modelDistinctCount: Map<ModelDef, number>;
  readonly modelInvalid: Set<ModelDef>;
  readonly comesWithFitted: Map<string, ReadonlyMap<string, bigint>>;
  readonly comesWithDistinctCount: Map<string, number>;
  readonly comesWithInvalid: Set<string>;
  readonly lruMaps: Map<ModelDef | string, LruFittedEntry>;
  readonly pairDistinctCount: Map<ModelDef, Map<string, number>>;
  readonly modelSetDistinctCount: Map<string, number>;
  readonly modelCompIds: Map<ModelDef, number>;
  nextCompId: number;
  readonly itemSignatures: Map<string, ItemFittedSignature>;
  cachedEntries: number;
}

const EMPTY_FITTED_ENTRIES: readonly FittedEntry[] = [];
const EMPTY_STRINGS: readonly string[] = [];
const EMPTY_MODELS: readonly ModelDef[] = [];
const EMPTY_BIGINT_MAP: ReadonlyMap<string, bigint> = new Map();
const MAX_FITTED_CACHE_ENTRIES = 65_536;

const enqueueModelAttachments = (
  model: ModelDef,
  attachmentItems: ReadonlyMap<string, string>,
  fittedTargets: Set<string>,
  state: { readonly reachable: Set<string>; readonly queue: string[] },
): void => {
  for (const attachment of model.gun?.attachments ?? []) {
    const attachmentItemId = attachmentItems.get(attachment.id);
    if (attachmentItemId !== undefined) {
      fittedTargets.add(attachmentItemId);
      if (!state.reachable.has(attachmentItemId)) {
        state.reachable.add(attachmentItemId);
        state.queue.push(attachmentItemId);
      }
    }
  }
};

const collectModelReachableTargets = (
  registry: Registry,
  attachmentItems: ReadonlyMap<string, string>,
  fittedTargets: Set<string>,
): Set<string> => {
  const reachable = new Set<string>();
  const queue: string[] = [];
  const state = { reachable, queue };
  for (const model of registry.models.values()) {
    enqueueModelAttachments(model, attachmentItems, fittedTargets, state);
  }
  const visitedModels = new Set<ModelDef>();
  while (queue.length > 0) {
    const def = registry.items.get(queue.pop()!);
    if (!def) {
      continue;
    }
    const model = def.model === undefined ? undefined : registry.models.get(def.model);
    if (model && !visitedModels.has(model)) {
      visitedModels.add(model);
      enqueueModelAttachments(model, attachmentItems, fittedTargets, state);
    }
    const comesWith = def.consumableSlot?.comesWith;
    if (comesWith !== undefined && !reachable.has(comesWith)) {
      reachable.add(comesWith);
      queue.push(comesWith);
    }
  }
  return reachable;
};

const buildFittedIndexMaps = (
  registry: Registry,
): {
  readonly attachmentItems: Map<string, string>;
  readonly comesWithRefCount: Map<string, number>;
  readonly fittedTargets: Set<string>;
  readonly modelReachableTargets: Set<string>;
} => {
  const attachmentItems = new Map<string, string>();
  const comesWithRefCount = new Map<string, number>();
  const fittedTargets = new Set<string>();
  for (const candidate of registry.items.values()) {
    const attachmentId =
      candidate.model === undefined ? undefined : registry.models.get(candidate.model)?.gun?.attachment?.id;
    if (attachmentId !== undefined && !attachmentItems.has(attachmentId)) {
      attachmentItems.set(attachmentId, candidate.id);
    }
    const comesWith = candidate.consumableSlot?.comesWith;
    if (comesWith !== undefined) {
      comesWithRefCount.set(comesWith, (comesWithRefCount.get(comesWith) ?? 0) + 1);
      fittedTargets.add(comesWith);
    }
  }
  const modelReachableTargets = collectModelReachableTargets(registry, attachmentItems, fittedTargets);
  return { attachmentItems, comesWithRefCount, fittedTargets, modelReachableTargets };
};

/** Builds a scoped default-fitted index for one immutable pass over `registry`. */
export const createFittedItemIndex = (registry: Registry): FittedItemIndex => {
  const { attachmentItems, comesWithRefCount, fittedTargets, modelReachableTargets } = buildFittedIndexMaps(registry);
  return {
    registry,
    attachmentItems,
    comesWithRefCount,
    fittedTargets,
    modelReachableTargets,
    modelDefaults: new Map(),
    modelFitted: new Map(),
    modelDistinctCount: new Map(),
    modelInvalid: new Set(),
    comesWithFitted: new Map(),
    comesWithDistinctCount: new Map(),
    comesWithInvalid: new Set(),
    lruMaps: new Map(),
    pairDistinctCount: new Map(),
    modelSetDistinctCount: new Map(),
    modelCompIds: new Map(),
    nextCompId: 0,
    itemSignatures: new Map(),
    cachedEntries: 0,
  };
};

const resolveNeededAttachmentItems = (
  registry: Registry,
  attachments: readonly { readonly id: string }[],
): Map<string, string> => {
  const needed = new Set<string>();
  for (const attachment of attachments) {
    needed.add(attachment.id);
  }
  const found = new Map<string, string>();
  if (needed.size === 0) {
    return found;
  }
  for (const candidate of registry.items.values()) {
    const attachmentId =
      candidate.model === undefined ? undefined : registry.models.get(candidate.model)?.gun?.attachment?.id;
    if (attachmentId !== undefined && needed.has(attachmentId) && !found.has(attachmentId)) {
      found.set(attachmentId, candidate.id);
      if (found.size === needed.size) {
        break;
      }
    }
  }
  return found;
};

const modelDefaultCacheFor = (index: FittedItemIndex, model: ModelDef): ModelDefaultCache => {
  const cached = index.modelDefaults.get(model);
  if (cached) {
    return cached;
  }
  const attachments = model.gun?.attachments;
  if (!attachments?.length) {
    const empty: ModelDefaultCache = { entries: EMPTY_FITTED_ENTRIES, hasConsumableSlot: false };
    index.modelDefaults.set(model, empty);
    return empty;
  }
  const slots: Record<string, string> = Object.create(null);
  for (const attachment of attachments) {
    const attachmentItemId = index.attachmentItems.get(attachment.id);
    if (attachmentItemId !== undefined) {
      slots[attachment.mountedAt] = attachmentItemId;
    }
  }
  const entries = Object.entries(slots).map(([slot, item]) => ({ slot, item }));
  const built: ModelDefaultCache = {
    entries,
    hasConsumableSlot: Object.hasOwn(slots, CONSUMABLE_SLOT),
  };
  index.modelDefaults.set(model, built);
  return built;
};

/**
 * Maximum items (root plus descendants) allowed in one default-fitted tree without failing admission or factory
 * creation.
 */
export const MAX_DEFAULT_FITTED_NODES = 1024;

/**
 * Resolves the fitted-slot children `ItemFactory.create` installs on each fresh instance of `def`
 * (`consumableSlot.comesWith` and any default firearm attachments declared by `def.model`) using a scoped immutable
 * `FittedItemIndex`.
 */
export const indexedDefaultFittedEntries = (index: FittedItemIndex, def: ItemDef): readonly FittedEntry[] => {
  const model = def.model === undefined ? undefined : index.registry.models.get(def.model);
  const modelCache = model ? modelDefaultCacheFor(index, model) : undefined;
  const comesWith = def.consumableSlot?.comesWith;
  if (!comesWith || modelCache?.hasConsumableSlot) {
    return modelCache ? modelCache.entries : EMPTY_FITTED_ENTRIES;
  }
  if (!modelCache || modelCache.entries.length === 0) {
    return [{ slot: CONSUMABLE_SLOT, item: comesWith }];
  }
  const slots: Record<string, string> = Object.create(null);
  slots[CONSUMABLE_SLOT] = comesWith;
  for (const { slot, item } of modelCache.entries) {
    slots[slot] = item;
  }
  return Object.entries(slots).map(([slot, item]) => ({ slot, item }));
};

/**
 * Resolves an item's effective default-fitted slot entries in the exact `Object.entries` enumeration order
 * produced by `ItemFactory.create`, deduplicating repeated slot keys with last-write-wins semantics.
 */
export const defaultFittedEntries = (registry: Registry, def: ItemDef): readonly FittedEntry[] => {
  const model = def.model === undefined ? undefined : registry.models.get(def.model);
  const attachments = model?.gun?.attachments;
  const comesWith = def.consumableSlot?.comesWith;
  if (!attachments?.length) {
    return comesWith ? [{ slot: CONSUMABLE_SLOT, item: comesWith }] : EMPTY_FITTED_ENTRIES;
  }
  const slots: Record<string, string> = Object.create(null);
  if (comesWith) {
    slots[CONSUMABLE_SLOT] = comesWith;
  }
  const byAttachmentId = resolveNeededAttachmentItems(registry, attachments);
  for (const attachment of attachments) {
    const attachmentItemId = byAttachmentId.get(attachment.id);
    if (attachmentItemId !== undefined) {
      slots[attachment.mountedAt] = attachmentItemId;
    }
  }
  return Object.entries(slots).map(([slot, item]) => ({ slot, item }));
};

const addBigPositive = (counts: Map<string, bigint>, item: string, delta: bigint): void => {
  if (delta <= 0n) {
    return;
  }
  counts.set(item, (counts.get(item) ?? 0n) + delta);
};

interface FittedDag {
  readonly postorder: readonly string[];
  readonly acyclicEdges: ReadonlyMap<string, readonly string[]>;
  readonly hadCycle: boolean;
}

const collectFittedDagFromEntries = (
  registry: Registry,
  rootId: string,
  rootEntries: readonly FittedEntry[],
  index?: FittedItemIndex,
): FittedDag => {
  let localIndex = index;
  const entriesFor = (def: ItemDef): readonly FittedEntry[] => {
    if (localIndex) {
      return indexedDefaultFittedEntries(localIndex, def);
    }
    const model = def.model === undefined ? undefined : registry.models.get(def.model);
    if (model?.gun?.attachments?.length) {
      localIndex = createFittedItemIndex(registry);
      return indexedDefaultFittedEntries(localIndex, def);
    }
    return def.consumableSlot?.comesWith
      ? [{ slot: CONSUMABLE_SLOT, item: def.consumableSlot.comesWith }]
      : EMPTY_FITTED_ENTRIES;
  };
  const visited = new Set<string>([rootId]);
  const onStack = new Set<string>([rootId]);
  const acyclicEdges = new Map<string, string[]>();
  const postorder: string[] = [];
  let hadCycle = false;
  const stack: { id: string; children: readonly FittedEntry[]; index: number }[] = [
    { id: rootId, children: rootEntries, index: 0 },
  ];
  while (stack.length > 0) {
    const frame = stack.at(-1)!;
    if (frame.index >= frame.children.length) {
      stack.pop();
      onStack.delete(frame.id);
      postorder.push(frame.id);
      continue;
    }
    const child = frame.children[frame.index]!.item;
    frame.index += 1;
    if (onStack.has(child)) {
      hadCycle = true;
      continue;
    }
    const edges = acyclicEdges.get(frame.id) ?? [];
    edges.push(child);
    acyclicEdges.set(frame.id, edges);
    if (visited.has(child)) {
      continue;
    }
    visited.add(child);
    const childDef = registry.items.get(child);
    if (!childDef) {
      continue;
    }
    onStack.add(child);
    stack.push({ id: child, children: entriesFor(childDef), index: 0 });
  }
  return { postorder, acyclicEdges, hadCycle };
};

const computePerInstanceFittedFromEntries = (
  registry: Registry,
  rootId: string,
  rootEntries: readonly FittedEntry[],
  index?: FittedItemIndex,
): { readonly counts: Map<string, bigint>; readonly hadCycle: boolean; readonly withinNodeCap: boolean } => {
  const { postorder, acyclicEdges, hadCycle } = collectFittedDagFromEntries(registry, rootId, rootEntries, index);
  const multiplicity = new Map<string, bigint>([[rootId, 1n]]);
  const counts = new Map<string, bigint>();
  let totalNodes = 1n;
  const nodeCap = BigInt(MAX_DEFAULT_FITTED_NODES);
  // Reverse postorder visits every DAG parent before its children in O(V + E).
  for (let i = postorder.length - 1; i >= 0; i -= 1) {
    const id = postorder[i]!;
    const parentCount = multiplicity.get(id) ?? 0n;
    if (parentCount <= 0n) {
      continue;
    }
    for (const child of acyclicEdges.get(id) ?? []) {
      addBigPositive(multiplicity, child, parentCount);
      addBigPositive(counts, child, parentCount);
      if (totalNodes <= nodeCap) {
        totalNodes += parentCount;
      }
    }
  }
  return { counts, hadCycle, withinNodeCap: totalNodes <= nodeCap };
};

const computePerInstanceFitted = (
  registry: Registry,
  itemId: string,
  index?: FittedItemIndex,
): { readonly counts: Map<string, bigint>; readonly hadCycle: boolean; readonly withinNodeCap: boolean } => {
  const def = registry.items.get(itemId)!;
  const rootEntries = index ? indexedDefaultFittedEntries(index, def) : defaultFittedEntries(registry, def);
  return computePerInstanceFittedFromEntries(registry, itemId, rootEntries, index);
};

const MODEL_SENTINEL_ROOT = '\0model';
const COMES_WITH_SENTINEL_ROOT = '\0cw';

interface ComponentFittedResult {
  readonly counts: ReadonlyMap<string, bigint>;
  readonly valid: boolean;
}

const touchFittedLru = (index: FittedItemIndex, key: ModelDef | string): void => {
  const entry = index.lruMaps.get(key);
  if (entry) {
    index.lruMaps.delete(key);
    index.lruMaps.set(key, entry);
  }
};

const evictFittedLruFor = (index: FittedItemIndex, incomingSize: number): void => {
  while (index.cachedEntries + incomingSize > MAX_FITTED_CACHE_ENTRIES) {
    const oldest = index.lruMaps.entries().next();
    if (oldest.done) {
      break;
    }
    const [evictKey, entry] = oldest.value;
    index.lruMaps.delete(evictKey);
    if (entry.kind === 'model') {
      index.modelFitted.delete(evictKey as ModelDef);
    } else {
      index.comesWithFitted.delete(evictKey as string);
    }
    index.cachedEntries -= entry.size;
  }
};

const cacheComponentFitted = <K extends ModelDef | string>(
  index: FittedItemIndex,
  target: {
    readonly kind: 'model' | 'comesWith';
    readonly cache: Map<K, ReadonlyMap<string, bigint>>;
    readonly distinctCache: Map<K, number>;
    readonly invalid: Set<K>;
    readonly key: K;
  },
  computed: { readonly counts: Map<string, bigint>; readonly hadCycle: boolean; readonly withinNodeCap: boolean },
): ComponentFittedResult => {
  if (!computed.hadCycle && computed.withinNodeCap) {
    const { size } = computed.counts;
    target.distinctCache.set(target.key, size);
    if (size <= MAX_FITTED_CACHE_ENTRIES) {
      evictFittedLruFor(index, size);
      target.cache.set(target.key, computed.counts);
      index.lruMaps.set(target.key, { kind: target.kind, size });
      index.cachedEntries += size;
    }
    return { counts: computed.counts, valid: true };
  }
  target.invalid.add(target.key);
  return { counts: computed.counts, valid: false };
};

const indexedModelOnlyFitted = (
  index: FittedItemIndex,
  model: ModelDef,
  modelCache: ModelDefaultCache,
): ComponentFittedResult => {
  if (modelCache.entries.length === 0) {
    return { counts: EMPTY_BIGINT_MAP, valid: true };
  }
  const cached = index.modelFitted.get(model);
  if (cached) {
    touchFittedLru(index, model);
    return { counts: cached, valid: true };
  }
  if (index.modelInvalid.has(model)) {
    return { counts: EMPTY_BIGINT_MAP, valid: false };
  }
  return cacheComponentFitted(
    index,
    {
      kind: 'model',
      cache: index.modelFitted,
      distinctCache: index.modelDistinctCount,
      invalid: index.modelInvalid,
      key: model,
    },
    computePerInstanceFittedFromEntries(index.registry, MODEL_SENTINEL_ROOT, modelCache.entries, index),
  );
};

const indexedComesWithOnlyFitted = (index: FittedItemIndex, comesWith: string): ComponentFittedResult => {
  const cached = index.comesWithFitted.get(comesWith);
  if (cached) {
    touchFittedLru(index, comesWith);
    return { counts: cached, valid: true };
  }
  if (index.comesWithInvalid.has(comesWith)) {
    return { counts: EMPTY_BIGINT_MAP, valid: false };
  }
  return cacheComponentFitted(
    index,
    {
      kind: 'comesWith',
      cache: index.comesWithFitted,
      distinctCache: index.comesWithDistinctCount,
      invalid: index.comesWithInvalid,
      key: comesWith,
    },
    computePerInstanceFittedFromEntries(
      index.registry,
      COMES_WITH_SENTINEL_ROOT,
      [{ slot: CONSUMABLE_SLOT, item: comesWith }],
      index,
    ),
  );
};

const recordPairDistinctCount = (index: FittedItemIndex, model: ModelDef, comesWith: string, count: number): void => {
  let byComesWith = index.pairDistinctCount.get(model);
  if (!byComesWith) {
    byComesWith = new Map();
    index.pairDistinctCount.set(model, byComesWith);
  }
  byComesWith.set(comesWith, count);
};

/**
 * Decomposed default-fitted signature for an item: shares model and shared `comesWith` descendant maps across all
 * variants without copying model maps per item.
 */
export interface ItemFittedSignature {
  readonly extraItems: readonly string[];
  readonly models: readonly ModelDef[];
  readonly sharedComesWith?: string | undefined;
  readonly distinctCount: number;
  readonly customCounts?: ReadonlyMap<string, bigint> | undefined;
}

const EMPTY_FITTED_SIGNATURE: ItemFittedSignature = {
  extraItems: EMPTY_STRINGS,
  models: EMPTY_MODELS,
  distinctCount: 0,
};

const customFittedSignature = (index: FittedItemIndex, itemId: string): ItemFittedSignature => {
  const { counts } = computePerInstanceFitted(index.registry, itemId, index);
  return {
    extraItems: EMPTY_STRINGS,
    models: EMPTY_MODELS,
    distinctCount: counts.size,
    customCounts: counts,
  };
};

const itemDirectFittedSlots = (
  index: FittedItemIndex,
  def: ItemDef,
): {
  readonly model?: ModelDef | undefined;
  readonly modelCache?: ModelDefaultCache | undefined;
  readonly comesWith?: string | undefined;
} => {
  const model = def.model === undefined ? undefined : index.registry.models.get(def.model);
  const modelCache = model ? modelDefaultCacheFor(index, model) : undefined;
  const hasModel = Boolean(model && modelCache && modelCache.entries.length > 0);
  const comesWith =
    !def.consumableSlot?.comesWith || modelCache?.hasConsumableSlot ? undefined : def.consumableSlot.comesWith;
  return {
    model: hasModel ? model : undefined,
    modelCache: hasModel ? modelCache : undefined,
    comesWith,
  };
};

const isLeafFittedItem = (index: FittedItemIndex, itemId: string): boolean => {
  const def = index.registry.items.get(itemId);
  if (!def) {
    return true;
  }
  const slots = itemDirectFittedSlots(index, def);
  return slots.model === undefined && slots.comesWith === undefined;
};

const countExtraNotInMap = (extraItems: readonly string[], map: ReadonlyMap<string, bigint>): number => {
  let added = 0;
  for (const extra of extraItems) {
    if (!map.has(extra)) {
      added += 1;
    }
  }
  return added;
};

const unionCountWithLargestMap = (
  extraItems: readonly string[],
  uniqueMaps: readonly ReadonlyMap<string, bigint>[],
): number => {
  let largest = uniqueMaps[0]!;
  for (let i = 1; i < uniqueMaps.length; i += 1) {
    if (uniqueMaps[i]!.size > largest.size) {
      largest = uniqueMaps[i]!;
    }
  }
  const added = new Set<string>();
  for (const extra of extraItems) {
    if (!largest.has(extra)) {
      added.add(extra);
    }
  }
  for (const map of uniqueMaps) {
    if (map === largest) {
      continue;
    }
    for (const key of map.keys()) {
      if (!largest.has(key)) {
        added.add(key);
      }
    }
  }
  return largest.size + added.size;
};

const resolveDistinctCountForComponents = (
  index: FittedItemIndex,
  itemId: string,
  parts: {
    readonly extraItems: readonly string[];
    readonly models: readonly ModelDef[];
    readonly sharedComesWith?: string | undefined;
  },
): number | undefined => {
  const uniqueMaps: ReadonlyMap<string, bigint>[] = [];
  const seenModels = new Set<ModelDef>();
  for (const model of parts.models) {
    if (seenModels.has(model)) {
      continue;
    }
    seenModels.add(model);
    const res = indexedModelOnlyFitted(index, model, modelDefaultCacheFor(index, model));
    if (!res.valid || res.counts.has(itemId)) {
      return undefined;
    }
    uniqueMaps.push(res.counts);
  }
  if (parts.sharedComesWith !== undefined) {
    const res = indexedComesWithOnlyFitted(index, parts.sharedComesWith);
    if (!res.valid || res.counts.has(itemId)) {
      return undefined;
    }
    uniqueMaps.push(res.counts);
  }
  if (uniqueMaps.length === 0) {
    return parts.extraItems.length;
  }
  if (uniqueMaps.length === 1) {
    return uniqueMaps[0]!.size + countExtraNotInMap(parts.extraItems, uniqueMaps[0]!);
  }
  return unionCountWithLargestMap(parts.extraItems, uniqueMaps);
};

interface DecomposedComesWithChain {
  readonly extraItems: readonly string[];
  readonly models: readonly ModelDef[];
  readonly sharedComesWith?: string | undefined;
}

interface DecomposeComesWithSpec {
  readonly itemId: string;
  readonly startComesWith: string;
  readonly initialModels: readonly ModelDef[];
  readonly allowCollapse?: boolean | undefined;
}

const isCachedComesWithHub = (index: FittedItemIndex, id: string): boolean =>
  index.comesWithFitted.has(id) || index.comesWithDistinctCount.has(id) || index.comesWithInvalid.has(id);

const isDeepSharedComesWithHub = (index: FittedItemIndex, id: string): boolean => {
  if ((index.comesWithRefCount.get(id) ?? 0) < 2) {
    return false;
  }
  const def = index.registry.items.get(id);
  if (!def) {
    return false;
  }
  const { comesWith } = itemDirectFittedSlots(index, def);
  return comesWith !== undefined && !isLeafFittedItem(index, comesWith);
};

const finalizeLongComesWithChain = (
  index: FittedItemIndex,
  spec: DecomposeComesWithSpec,
  extraItems: readonly string[],
  models: readonly ModelDef[],
): DecomposedComesWithChain => {
  const shouldCollapse =
    spec.allowCollapse !== false && extraItems.length > 8 && (models.length === 0 || extraItems.length > 64);
  if (shouldCollapse) {
    const cached = indexedComesWithOnlyFitted(index, spec.startComesWith);
    if (cached.valid && !cached.counts.has(spec.itemId)) {
      return { extraItems: EMPTY_STRINGS, models: spec.initialModels, sharedComesWith: spec.startComesWith };
    }
  }
  return { extraItems, models };
};

const stepDecomposeComesWithNode = (index: FittedItemIndex, cur: string, models: ModelDef[]): string | undefined => {
  const curDef = index.registry.items.get(cur);
  if (!curDef) {
    return undefined;
  }
  const slots = itemDirectFittedSlots(index, curDef);
  if (slots.model) {
    models.push(slots.model);
  }
  return slots.comesWith;
};

const decomposeComesWithChain = (
  index: FittedItemIndex,
  spec: DecomposeComesWithSpec,
): DecomposedComesWithChain | undefined => {
  const extraItems: string[] = [];
  const models: ModelDef[] = [...spec.initialModels];
  const seen = new Set<string>([spec.itemId]);
  let firstHub: { readonly id: string; readonly extraLen: number; readonly modelsLen: number } | undefined;
  let cur: string | undefined = spec.startComesWith;
  while (cur !== undefined) {
    if (seen.has(cur) || extraItems.length >= MAX_DEFAULT_FITTED_NODES) {
      return undefined;
    }
    if (isCachedComesWithHub(index, cur)) {
      return { extraItems, models, sharedComesWith: cur };
    }
    if (firstHub === undefined && isDeepSharedComesWithHub(index, cur)) {
      firstHub = { id: cur, extraLen: extraItems.length, modelsLen: models.length };
    }
    if (firstHub !== undefined && extraItems.length >= 8) {
      return {
        extraItems: extraItems.slice(0, firstHub.extraLen),
        models: models.slice(0, firstHub.modelsLen),
        sharedComesWith: firstHub.id,
      };
    }
    seen.add(cur);
    extraItems.push(cur);
    cur = stepDecomposeComesWithNode(index, cur, models);
  }
  return finalizeLongComesWithChain(index, spec, extraItems, models);
};

const isGuaranteedNonSelf = (
  index: FittedItemIndex,
  itemId: string,
  cachedMap: ReadonlyMap<string, bigint> | undefined,
): boolean => !index.fittedTargets.has(itemId) || (cachedMap !== undefined && !cachedMap.has(itemId));

const signatureForModelOnly = (
  index: FittedItemIndex,
  itemId: string,
  model: ModelDef,
  modelCache: ModelDefaultCache,
): ItemFittedSignature => {
  // An acyclic model's descendants cannot contain an item that uses that same model, so `modelDistinctCount` is safe
  // even when `itemId` belongs to `fittedTargets` and `model` was evicted from the LRU map cache.
  const cachedCount = index.modelDistinctCount.get(model);
  if (cachedCount !== undefined) {
    if (index.modelFitted.has(model)) {
      touchFittedLru(index, model);
    }
    return { extraItems: EMPTY_STRINGS, models: [model], distinctCount: cachedCount };
  }
  const res = indexedModelOnlyFitted(index, model, modelCache);
  if (!res.valid || res.counts.has(itemId)) {
    return customFittedSignature(index, itemId);
  }
  return { extraItems: EMPTY_STRINGS, models: [model], distinctCount: res.counts.size };
};

const signatureForModelWithLeafComesWith = (
  index: FittedItemIndex,
  itemId: string,
  model: ModelDef,
  comesWith: string,
): ItemFittedSignature => {
  if (comesWith === itemId) {
    return customFittedSignature(index, itemId);
  }
  const pairCount = index.pairDistinctCount.get(model)?.get(comesWith);
  if (pairCount !== undefined) {
    if (index.modelFitted.has(model)) {
      touchFittedLru(index, model);
    }
    return { extraItems: [comesWith], models: [model], distinctCount: pairCount };
  }
  const cachedModelCount = index.modelDistinctCount.get(model);
  if (cachedModelCount !== undefined && !index.modelReachableTargets.has(comesWith)) {
    const distinctCount = cachedModelCount + 1;
    recordPairDistinctCount(index, model, comesWith, distinctCount);
    return { extraItems: [comesWith], models: [model], distinctCount };
  }
  const res = indexedModelOnlyFitted(index, model, modelDefaultCacheFor(index, model));
  if (!res.valid || res.counts.has(itemId)) {
    return customFittedSignature(index, itemId);
  }
  const distinctCount = res.counts.size + (res.counts.has(comesWith) ? 0 : 1);
  recordPairDistinctCount(index, model, comesWith, distinctCount);
  return { extraItems: [comesWith], models: [model], distinctCount };
};

const uniqueChainModels = (models: readonly ModelDef[]): readonly ModelDef[] => {
  if (models.length <= 1) {
    return models;
  }
  const seen = new Set<ModelDef>();
  const unique: ModelDef[] = [];
  for (const model of models) {
    if (!seen.has(model)) {
      seen.add(model);
      unique.push(model);
    }
  }
  return unique;
};

const internModelCompId = (index: FittedItemIndex, model: ModelDef): number => {
  const existing = index.modelCompIds.get(model);
  if (existing !== undefined) {
    return existing;
  }
  index.nextCompId += 1;
  index.modelCompIds.set(model, index.nextCompId);
  return index.nextCompId;
};

const compareCodeUnitStrings = (a: string, b: string): number => {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
};

const disjointMultiModelSetKey = (index: FittedItemIndex, chain: DecomposedComesWithChain): string | undefined => {
  if (chain.sharedComesWith !== undefined || chain.models.length < 2) {
    return undefined;
  }
  if (!chain.extraItems.every((extra) => !index.modelReachableTargets.has(extra))) {
    return undefined;
  }
  const unique = uniqueChainModels(chain.models);
  if (unique.length < 2) {
    return undefined;
  }
  return unique
    .map((model) => internModelCompId(index, model))
    .sort((a, b) => a - b)
    .join(',');
};

const isChainDisjointFromSingleModel = (index: FittedItemIndex, chain: DecomposedComesWithChain): boolean => {
  if (uniqueChainModels(chain.models).length !== 1) {
    return false;
  }
  if (
    chain.sharedComesWith !== undefined &&
    !(isLeafFittedItem(index, chain.sharedComesWith) && !index.modelReachableTargets.has(chain.sharedComesWith))
  ) {
    return false;
  }
  return chain.extraItems.every((extra) => !index.modelReachableTargets.has(extra));
};

const tryResolveDisjointChainCount = (
  index: FittedItemIndex,
  chain: DecomposedComesWithChain,
  multiModelKey: string | undefined,
): number | undefined => {
  if (chain.extraItems.length === 0 && chain.models.length === 0 && chain.sharedComesWith !== undefined) {
    // An acyclic shared `comesWith` root cannot contain an item whose direct `comesWith` is that root.
    const cachedCwCount = index.comesWithDistinctCount.get(chain.sharedComesWith);
    if (cachedCwCount !== undefined) {
      if (index.comesWithFitted.has(chain.sharedComesWith)) {
        touchFittedLru(index, chain.sharedComesWith);
      }
      return cachedCwCount;
    }
    return undefined;
  }
  if (multiModelKey !== undefined) {
    const cachedSetCount = index.modelSetDistinctCount.get(multiModelKey);
    if (cachedSetCount !== undefined) {
      return cachedSetCount + chain.extraItems.length;
    }
    return undefined;
  }
  if (!isChainDisjointFromSingleModel(index, chain)) {
    return undefined;
  }
  const model = chain.models[0]!;
  const cachedModelCount = index.modelDistinctCount.get(model);
  if (cachedModelCount === undefined) {
    return undefined;
  }
  if (index.modelFitted.has(model)) {
    touchFittedLru(index, model);
  }
  return cachedModelCount + chain.extraItems.length + (chain.sharedComesWith === undefined ? 0 : 1);
};

interface PrewarmCompKey {
  readonly comp: ModelDef | string;
  readonly size: number;
}

const prewarmComponentsForItem = (index: FittedItemIndex, itemId: string): readonly PrewarmCompKey[] | undefined => {
  const def = index.registry.items.get(itemId);
  if (!def) {
    return undefined;
  }
  const { model, comesWith } = itemDirectFittedSlots(index, def);
  if (!comesWith || comesWith === itemId) {
    return undefined;
  }
  if (model && isLeafFittedItem(index, comesWith)) {
    if (!index.modelReachableTargets.has(comesWith)) {
      return undefined;
    }
    return [{ comp: model, size: modelDefaultCacheFor(index, model).entries.length }];
  }
  const chain = decomposeComesWithChain(index, {
    itemId,
    startComesWith: comesWith,
    initialModels: model ? [model] : EMPTY_MODELS,
    allowCollapse: false,
  });
  if (!chain || isChainDisjointFromSingleModel(index, chain)) {
    return undefined;
  }
  const comps: PrewarmCompKey[] = [];
  for (const m of uniqueChainModels(chain.models)) {
    comps.push({ comp: m, size: modelDefaultCacheFor(index, m).entries.length });
  }
  if (chain.sharedComesWith !== undefined) {
    comps.push({
      comp: chain.sharedComesWith,
      size: index.comesWithDistinctCount.get(chain.sharedComesWith) ?? 1,
    });
  }
  return comps.length > 0 ? comps : undefined;
};

const comparePrewarmCompIdentity = (a: ModelDef | string, b: ModelDef | string): number => {
  if (a === b) {
    return 0;
  }
  const aIsModel = typeof a !== 'string';
  const bIsModel = typeof b !== 'string';
  if (aIsModel !== bIsModel) {
    return aIsModel ? 1 : -1;
  }
  return compareCodeUnitStrings(aIsModel ? a.id : a, bIsModel ? b.id : b);
};

const buildDeterministicCompRanks = (comps: Iterable<ModelDef | string>): ReadonlyMap<ModelDef | string, number> => {
  const ordered = [...comps].sort(comparePrewarmCompIdentity);
  const ranks = new Map<ModelDef | string, number>();
  for (let i = 0; i < ordered.length; i += 1) {
    ranks.set(ordered[i]!, i);
  }
  return ranks;
};

const comparePrewarmCompOrder = (
  a: PrewarmCompKey,
  b: PrewarmCompKey,
  compFreq: ReadonlyMap<ModelDef | string, number>,
  compRank: ReadonlyMap<ModelDef | string, number>,
): number => {
  const freqDiff = (compFreq.get(b.comp) ?? 0) - (compFreq.get(a.comp) ?? 0);
  if (freqDiff !== 0) {
    return freqDiff;
  }
  if (b.size !== a.size) {
    return b.size - a.size;
  }
  return (compRank.get(a.comp) ?? 0) - (compRank.get(b.comp) ?? 0);
};

const comparePrewarmTuples = (a: readonly number[], b: readonly number[]): number => {
  const len = Math.min(a.length, b.length);
  for (let i = 0; i < len; i += 1) {
    if (a[i]! !== b[i]!) {
      return a[i]! - b[i]!;
    }
  }
  return a.length - b.length;
};

/**
 * Orders uncached fitted-signature queries by decomposed component frequency and deterministic component identity so
 * shared heavy models stay hot in the LRU descendant cache independently of source insertion order.
 */
export const prewarmFittedItemSignatures = (index: FittedItemIndex, itemIds: Iterable<string>): void => {
  const seen = new Set<string>();
  const compFreq = new Map<ModelDef | string, number>();
  const candidates: { readonly itemId: string; readonly comps: PrewarmCompKey[]; tuple: number[] }[] = [];
  for (const itemId of itemIds) {
    if (seen.has(itemId) || index.itemSignatures.has(itemId)) {
      continue;
    }
    seen.add(itemId);
    const comps = prewarmComponentsForItem(index, itemId);
    if (!comps) {
      continue;
    }
    for (const { comp } of comps) {
      compFreq.set(comp, (compFreq.get(comp) ?? 0) + 1);
    }
    candidates.push({ itemId, comps: [...comps], tuple: [] });
  }
  const compRank = buildDeterministicCompRanks(compFreq.keys());
  for (const candidate of candidates) {
    candidate.comps.sort((a, b) => comparePrewarmCompOrder(a, b, compFreq, compRank));
    candidate.tuple = candidate.comps.map(({ comp }) => compRank.get(comp)!);
  }
  candidates.sort((a, b) => comparePrewarmTuples(a.tuple, b.tuple) || compareCodeUnitStrings(a.itemId, b.itemId));
  for (const { itemId } of candidates) {
    indexedItemFittedSignature(index, itemId);
  }
};

const cachedModelComesWithPairCount = (
  index: FittedItemIndex,
  itemId: string,
  model: ModelDef,
  sharedComesWith: string,
): number | undefined => {
  const pairCount = index.pairDistinctCount.get(model)?.get(sharedComesWith);
  if (pairCount === undefined) {
    return undefined;
  }
  const cachedModel = index.modelFitted.get(model);
  const cachedCw = index.comesWithFitted.get(sharedComesWith);
  if (isGuaranteedNonSelf(index, itemId, cachedModel) && isGuaranteedNonSelf(index, itemId, cachedCw)) {
    if (cachedModel) {
      touchFittedLru(index, model);
    }
    if (cachedCw) {
      touchFittedLru(index, sharedComesWith);
    }
    return pairCount;
  }
  return undefined;
};

const signatureForDecomposedChain = (
  index: FittedItemIndex,
  itemId: string,
  chain: DecomposedComesWithChain,
): ItemFittedSignature => {
  const multiModelKey = disjointMultiModelSetKey(index, chain);
  const disjointCount = tryResolveDisjointChainCount(index, chain, multiModelKey);
  if (disjointCount !== undefined) {
    return {
      extraItems: chain.extraItems,
      models: chain.models,
      sharedComesWith: chain.sharedComesWith,
      distinctCount: disjointCount,
    };
  }
  const canCachePair =
    chain.extraItems.length === 0 && chain.models.length === 1 && chain.sharedComesWith !== undefined;
  const cachedPair = canCachePair
    ? cachedModelComesWithPairCount(index, itemId, chain.models[0]!, chain.sharedComesWith!)
    : undefined;
  const distinctCount = cachedPair ?? resolveDistinctCountForComponents(index, itemId, chain);
  if (distinctCount === undefined) {
    return customFittedSignature(index, itemId);
  }
  if (canCachePair && cachedPair === undefined) {
    recordPairDistinctCount(index, chain.models[0]!, chain.sharedComesWith!, distinctCount);
  } else if (multiModelKey !== undefined) {
    index.modelSetDistinctCount.set(multiModelKey, distinctCount - chain.extraItems.length);
  }
  return {
    extraItems: chain.extraItems,
    models: chain.models,
    sharedComesWith: chain.sharedComesWith,
    distinctCount,
  };
};

const computeItemFittedSignature = (index: FittedItemIndex, itemId: string, def: ItemDef): ItemFittedSignature => {
  const { model, modelCache, comesWith } = itemDirectFittedSlots(index, def);
  if (!(model || comesWith)) {
    return EMPTY_FITTED_SIGNATURE;
  }
  if (model && !comesWith) {
    return signatureForModelOnly(index, itemId, model, modelCache!);
  }
  if (comesWith && isLeafFittedItem(index, comesWith)) {
    if (model) {
      return signatureForModelWithLeafComesWith(index, itemId, model, comesWith);
    }
    return comesWith === itemId
      ? customFittedSignature(index, itemId)
      : { extraItems: [comesWith], models: EMPTY_MODELS, distinctCount: 1 };
  }
  const chain = decomposeComesWithChain(index, {
    itemId,
    startComesWith: comesWith!,
    initialModels: model ? [model] : EMPTY_MODELS,
  });
  return chain ? signatureForDecomposedChain(index, itemId, chain) : customFittedSignature(index, itemId);
};

/** Resolves an item's decomposed fitted signature and exact descendant distinct count in O(1) on cached components. */
export const indexedItemFittedSignature = (index: FittedItemIndex, itemId: string): ItemFittedSignature => {
  const cached = index.itemSignatures.get(itemId);
  if (cached) {
    return cached;
  }
  const def = index.registry.items.get(itemId);
  if (!def) {
    return EMPTY_FITTED_SIGNATURE;
  }
  const sig = computeItemFittedSignature(index, itemId, def);
  if (!sig.customCounts) {
    index.itemSignatures.set(itemId, sig);
  }
  return sig;
};

/** Returns the cached descendant map for a single valid model component on `index`. */
export const indexedModelComponentFitted = (index: FittedItemIndex, model: ModelDef): ReadonlyMap<string, bigint> =>
  indexedModelOnlyFitted(index, model, modelDefaultCacheFor(index, model)).counts;

/** Returns the cached descendant map (including the root consumable itself) for a single valid `comesWith` component. */
export const indexedComesWithComponentFitted = (
  index: FittedItemIndex,
  comesWith: string,
): ReadonlyMap<string, bigint> => indexedComesWithOnlyFitted(index, comesWith).counts;

/** Count of unique descendant item ids created per instance of `itemId`, reusing a scoped `FittedItemIndex`. */
export const indexedFittedDistinctCount = (index: FittedItemIndex, itemId: string): number =>
  indexedItemFittedSignature(index, itemId).distinctCount;

/** Quantity of `childId` installed as a default fitted descendant on one fresh instance of `itemId`. */
export const indexedFittedChildQty = (index: FittedItemIndex, itemId: string, childId: string): bigint => {
  const sig = indexedItemFittedSignature(index, itemId);
  if (sig.customCounts) {
    return sig.customCounts.get(childId) ?? 0n;
  }
  let total = 0n;
  for (const extra of sig.extraItems) {
    if (extra === childId) {
      total += 1n;
    }
  }
  for (const model of sig.models) {
    total += indexedModelComponentFitted(index, model).get(childId) ?? 0n;
  }
  if (sig.sharedComesWith !== undefined) {
    total += indexedComesWithComponentFitted(index, sig.sharedComesWith).get(childId) ?? 0n;
  }
  return total;
};

/**
 * Aggregates fitted-slot children created by `ItemFactory.create` across `instances` parent instances in O(V + E)
 * over the default-fitted DAG, reusing bounded model/`comesWith` maps on `index` for one immutable analysis pass.
 */
export const addIndexedFactoryFittedChildren = (
  index: FittedItemIndex,
  counts: Map<string, bigint>,
  itemId: string,
  instances: bigint,
): void => {
  if (instances <= 0n || !index.registry.items.has(itemId)) {
    return;
  }
  const sig = indexedItemFittedSignature(index, itemId);
  if (sig.customCounts) {
    for (const [child, qty] of sig.customCounts) {
      addBigPositive(counts, child, qty * instances);
    }
    return;
  }
  for (const extra of sig.extraItems) {
    addBigPositive(counts, extra, instances);
  }
  for (const model of sig.models) {
    for (const [child, qty] of indexedModelComponentFitted(index, model)) {
      addBigPositive(counts, child, qty * instances);
    }
  }
  if (sig.sharedComesWith !== undefined) {
    for (const [child, qty] of indexedComesWithComponentFitted(index, sig.sharedComesWith)) {
      addBigPositive(counts, child, qty * instances);
    }
  }
};

/**
 * Adds every item `ItemFactory.createMany(registry, itemId, count)` creates (non-stockpile), reusing a scoped
 * immutable `FittedItemIndex` for default-fitted expansion.
 */
export const addIndexedFactoryCreatedItems = (
  index: FittedItemIndex,
  counts: Map<string, bigint>,
  itemId: string,
  count: number | bigint,
): void => {
  const total = typeof count === 'bigint' ? count : BigInt(count);
  if (total <= 0n) {
    return;
  }
  addBigPositive(counts, itemId, total);
  const def = index.registry.items.get(itemId);
  if (!def) {
    return;
  }
  const limit = BigInt(itemStackLimit(def));
  addIndexedFactoryFittedChildren(index, counts, itemId, (total + limit - 1n) / limit);
};

/**
 * Aggregates fitted-slot children created by `ItemFactory.create` across `instances` parent instances in O(V + E)
 * over the default-fitted DAG without cross-call caching, so mutations on `registry` are always observed.
 */
export const addFactoryFittedChildren = (
  registry: Registry,
  counts: Map<string, bigint>,
  itemId: string,
  instances: bigint,
): void => {
  if (instances <= 0n || !registry.items.has(itemId)) {
    return;
  }
  const { counts: perInstance } = computePerInstanceFitted(registry, itemId);
  for (const [child, qty] of perInstance) {
    addBigPositive(counts, child, qty * instances);
  }
};

/**
 * Adds every item `ItemFactory.createMany(registry, itemId, count)` creates (non-stockpile): `count` units of
 * `itemId` plus recursively initialized fitted-slot children created once per distinct stack instance.
 */
export const addFactoryCreatedItems = (
  registry: Registry,
  counts: Map<string, bigint>,
  itemId: string,
  count: number | bigint,
): void => {
  const total = typeof count === 'bigint' ? count : BigInt(count);
  if (total <= 0n) {
    return;
  }
  addBigPositive(counts, itemId, total);
  const def = registry.items.get(itemId);
  if (!def) {
    return;
  }
  const limit = BigInt(itemStackLimit(def));
  addFactoryFittedChildren(registry, counts, itemId, (total + limit - 1n) / limit);
};

interface PendingFittedSlot {
  readonly slot: string;
  readonly itemId: string;
}

const defaultAttachmentSlots = (registry: Registry, modelId: string | undefined): PendingFittedSlot[] => {
  const model = modelId === undefined ? undefined : registry.models.get(modelId);
  const attachments = model?.gun?.attachments;
  if (!attachments?.length) {
    return [];
  }
  const byAttachmentId = resolveNeededAttachmentItems(registry, attachments);
  const pending: PendingFittedSlot[] = [];
  for (const attachment of attachments) {
    const attachmentItemId = byAttachmentId.get(attachment.id);
    if (attachmentItemId === undefined) {
      throw new Error(`No item registered for default attachment "${attachment.id}"`);
    }
    pending.push({ slot: attachment.mountedAt, itemId: attachmentItemId });
  }
  return pending;
};

const prepareFittedSlots = (registry: Registry, item: Item, def: ItemDef): PendingFittedSlot[] => {
  if (magazineWellCalibre(registry, def.id) !== undefined) {
    item.firearm = { chamber: 'empty' };
  }
  if (itemHasFittedSlots(registry, def.id)) {
    item.slots = {};
  }
  const effective: Record<string, string> = Object.create(null);
  if (def.consumableSlot?.comesWith) {
    effective[CONSUMABLE_SLOT] = def.consumableSlot.comesWith;
  }
  for (const attachment of defaultAttachmentSlots(registry, def.model)) {
    effective[attachment.slot] = attachment.itemId;
  }
  return Object.entries(effective).map(([slotId, itemId]) => ({ slot: slotId, itemId }));
};

/** Makes item instances, handing out uids. */
export class ItemFactory {
  private nextUid: number;

  constructor(nextUid = 1) {
    this.nextUid = nextUid;
  }

  /** Run before a uid is given out: a live inventory finishes what was due first (`src/core/processors.ts`). */
  beforeAllocate: () => void = () => undefined;

  /** The uid the next item will get, for saves. */
  get next(): number {
    return this.nextUid;
  }

  private createSingle(
    registry: Registry,
    type: string,
    count: number,
    {
      condition = 1,
      paperMap,
      madeAt = 0,
      stockpile = false,
    }: {
      condition?: number;
      paperMap?: PaperMapCoverage;
      madeAt?: number;
      stockpile?: boolean;
    },
  ): { item: Item; pendingSlots: PendingFittedSlot[] } {
    const def = defOf(registry, type);
    assertPaperMapItem(def, count, paperMap);
    assertItemCount(def, count, stockpile);
    const item: Item = {
      uid: this.nextUid,
      type,
      count,
      condition,
      ...paperMapField(paperMap),
      ...liquidBurnField(def.light?.liquidFuel ? 0 : undefined),
    };
    if (def.vessel) {
      item.liquidContents = { ...def.vessel.initialContents };
    }
    const exposure = initialFoodExposure(registry, def, madeAt);
    if (exposure) {
      item.foodExposure = exposure;
      item.madeAtGameTimestamp = madeAt;
    }
    this.nextUid += 1;
    if (def.container) {
      item.pockets = def.container.pockets.map(() => []);
    }
    if (def.firearm?.pump || def.firearm?.bolt) {
      item.firearm = { chamber: 'empty', tube: [], ...(def.firearm.bolt ? { actionOpen: false } : {}) };
    }
    const model = def.model ? registry.models.get(def.model) : undefined;
    if (def.firearm && model?.gun?.revolver) {
      item.firearm = {
        cylinder: {
          chambers: Array.from({ length: model.gun.revolver.chambers }, () => ({ state: 'empty' })),
          aligned: 0,
          open: false,
          cocked: false,
        },
      };
    }
    const pendingSlots = prepareFittedSlots(registry, item, def);
    if (magazineSpec(registry, type)) {
      item.cartridges = [];
    }
    if (def.igniter) {
      item.charges = def.igniter.capacity;
    }
    return { item, pendingSlots };
  }

  create(
    registry: Registry,
    type: string,
    count = 1,
    options: {
      condition?: number;
      paperMap?: PaperMapCoverage;
      madeAt?: number;
      stockpile?: boolean;
    } = {},
  ): Item {
    this.beforeAllocate();
    const root = this.createSingle(registry, type, count, options);
    if (root.pendingSlots.length === 0) {
      return root.item;
    }
    const active = new Set<string>([type]);
    const stack: { type: string; parent: Item; pending: PendingFittedSlot[]; next: number }[] = [
      { type, parent: root.item, pending: root.pendingSlots, next: 0 },
    ];
    let createdNodes = 1;
    while (stack.length > 0) {
      const frame = stack.at(-1)!;
      if (frame.next >= frame.pending.length) {
        active.delete(frame.type);
        stack.pop();
        continue;
      }
      const entry = frame.pending[frame.next]!;
      frame.next += 1;
      if (active.has(entry.itemId)) {
        throw new Error(`Default fitted slot loop at "${entry.itemId}"`);
      }
      createdNodes += 1;
      if (createdNodes > MAX_DEFAULT_FITTED_NODES) {
        throw new Error(`Default fitted slot expansion for "${type}" exceeds ${MAX_DEFAULT_FITTED_NODES} items`);
      }
      const child = this.createSingle(registry, entry.itemId, 1, {});
      frame.parent.slots = { ...(frame.parent.slots ?? {}), [entry.slot]: child.item };
      if (child.pendingSlots.length > 0) {
        active.add(entry.itemId);
        stack.push({ type: entry.itemId, parent: child.item, pending: child.pendingSlots, next: 0 });
      }
    }
    return root.item;
  }

  createMany(
    registry: Registry,
    type: string,
    count: number,
    options: Parameters<ItemFactory['create']>[3] = {},
  ): Item[] {
    assertItemQuantity(count);
    const limit = itemStackLimit(defOf(registry, type), options.stockpile);
    const items: Item[] = [];
    for (let remaining = count; remaining > 0; remaining -= limit) {
      items.push(this.create(registry, type, Math.min(remaining, limit), options));
    }
    return items;
  }

  /** Takes `count` off a stack into a new instance. */
  split(item: Item, count: number): Item {
    if (item.liquidContents !== undefined || item.paperMap !== undefined || count <= 0 || count >= item.count) {
      throw new Error(`can't split ${count} off a stack of ${item.count}`);
    }
    this.beforeAllocate();
    item.count -= count;
    const part: Item = { uid: this.nextUid, type: item.type, count, condition: item.condition };
    const splitLootedCount = Math.min(item.lootedCount ?? 0, count);
    if (splitLootedCount > 0) {
      part.lootedCount = splitLootedCount;
      item.lootedCount = (item.lootedCount ?? 0) - splitLootedCount;
    }
    this.nextUid += 1;
    if (item.charges !== undefined) {
      part.charges = item.charges;
    }
    if (item.batteryMicrojoules !== undefined) {
      part.batteryMicrojoules = item.batteryMicrojoules;
    }
    if (item.madeAtGameTimestamp !== undefined) {
      part.madeAtGameTimestamp = item.madeAtGameTimestamp;
    }
    if (item.foodExposure !== undefined) {
      part.foodExposure = { ...item.foodExposure };
    }
    if (item.burnRemainingGameSeconds !== undefined) {
      part.burnRemainingGameSeconds = item.burnRemainingGameSeconds;
    }
    if (item.litAtGameTimestamp !== undefined) {
      part.litAtGameTimestamp = item.litAtGameTimestamp;
    }
    Object.assign(part, craftedLiquidFields(item));
    return part;
  }
}

export const defOf = (registry: Registry, type: string): ItemDef => {
  const def = registry.items.get(type);
  if (!def) {
    throw new Error(`content does not define item "${type}"`);
  }
  return def;
};

/** A magazine-fed chamber holds exactly one cartridge of the firearm's calibre when loaded. */
const assertMagazineFedChamber = (registry: Registry, type: string, state: FirearmState): void => {
  if (state.tube !== undefined) {
    throw new Error('Tube state needs a pump firearm');
  }
  const calibre = magazineWellCalibre(registry, type);
  if (
    (state.chamber === 'round') !== (state.roundType !== undefined) ||
    (state.roundType !== undefined && defOf(registry, state.roundType).ammo?.calibre !== calibre)
  ) {
    throw new Error('Chambered round needs one cartridge of the firearm calibre');
  }
};

const assertCylinderAmmunition = (registry: Registry, model: ModelDef, state: FirearmState): void => {
  if (!state.cylinder || state.cylinder.chambers.length !== model.gun!.revolver!.chambers) {
    throw new Error('Cylinder chamber count does not match exported model');
  }
  for (const chamber of state.cylinder.chambers) {
    if (chamber.state === 'round' && defOf(registry, chamber.roundType).ammo?.calibre !== model.gun?.calibre) {
      throw new Error('Cylinder ammunition calibre mismatch');
    }
  }
};

const assertIntegralAmmunition = (registry: Registry, model: ModelDef | undefined, state: FirearmState): void => {
  if (
    !(state.tube && model?.gun?.internalMagazine) ||
    state.tube.length > model.gun.internalMagazine.capacity ||
    state.cycle?.mode === 'fire'
  ) {
    throw new Error('Invalid exported integral magazine state');
  }
  if ((state.chamber === 'round') !== (state.roundType !== undefined)) {
    throw new Error('Integral-magazine chamber needs exactly one real cartridge');
  }
  for (const round of [
    ...state.tube,
    ...(state.roundType ? [state.roundType] : []),
    ...(state.retainedRoundType ? [state.retainedRoundType] : []),
  ]) {
    if (defOf(registry, round).ammo?.calibre !== model.gun?.calibre) {
      throw new Error('Integral-magazine ammunition calibre mismatch');
    }
  }
};

/** Content-coupled constraints checked when rebuilding items from a decoded snapshot. */
const assertAmmunition = (registry: Registry, type: string, state: FirearmState): void => {
  const def = defOf(registry, type);
  if (
    (state.actionOpen !== undefined || state.cycle?.phase !== undefined || state.retainedRoundType !== undefined) &&
    !def.firearm?.bolt
  ) {
    throw new Error('Action-open state needs a bolt firearm');
  }
  const model = def.model ? registry.models.get(def.model) : undefined;
  if (state.portCoverOpen && !model?.gun?.portCover) {
    throw new Error('An open port cover needs a gun model with one');
  }
  if (model?.gun?.revolver) {
    assertCylinderAmmunition(registry, model, state);
    return;
  }
  if (state.cylinder) {
    throw new Error('Cylinder state needs a revolver model');
  }
  if (!(def.firearm?.pump || def.firearm?.bolt)) {
    assertMagazineFedChamber(registry, type, state);
    return;
  }
  assertIntegralAmmunition(registry, model, state);
};

export const setInitialCylinder = (
  registry: Registry,
  item: Item,
  cylinder: NonNullable<FirearmState['cylinder']>,
): void => {
  if (!item.firearm?.cylinder || item.count !== 1) {
    throw new Error('Initial cylinder needs one revolver');
  }
  const state = { ...item.firearm, cylinder: structuredClone(cylinder) };
  assertFirearmState(state);
  assertAmmunition(registry, item.type, state);
  item.firearm = state;
};

export const setInitialTube = (registry: Registry, item: Item, tube: readonly string[]): void => {
  if (item.firearm?.tube === undefined || item.count !== 1) {
    throw new Error('Initial tube needs one integral-magazine firearm');
  }
  const state = { ...item.firearm, tube: [...tube] };
  assertFirearmState(state);
  assertAmmunition(registry, item.type, state);
  item.firearm = state;
};

/**
 * The cargo space definition of an item that still holds something, which off a vehicle is one bundle
 * (`packages/deadvox/docs/vehicles.md`, "A cargo space off the vehicle").
 */
export const loadBundle = (registry: Registry, item: Item) =>
  item.pockets?.some((grid) => grid.length > 0) ? defOf(registry, item.type).vehicle?.cargoSpace : undefined;

/** Width and height in cells, unturned: a bundle's is its own, whatever its type's. */
export const itemSize = (registry: Registry, item: Item): readonly [number, number] =>
  loadBundle(registry, item)?.loadedSize ?? defOf(registry, item.type).size;

/** Width and height in cells, as placed. */
export const footprint = (registry: Registry, item: Item, rotated: boolean): [number, number] => {
  const [w, h] = itemSize(registry, item);
  return rotated ? [h, w] : [w, h];
};

export const takesBothHands = (registry: Registry, item: Item): boolean =>
  Boolean(defOf(registry, item.type).twoHanded) || loadBundle(registry, item) !== undefined;

/** Whether a cargo space, with what it holds, is past what two hands can take off or put onto a vehicle. */
export const tooHeavyForHands = (registry: Registry, item: Item): boolean => {
  const limit = defOf(registry, item.type).vehicle?.cargoSpace?.handLimitKg;
  return limit !== undefined && weightOf(registry, item) > limit * 1000;
};

export const cellCount = (registry: Registry, item: Item): number => {
  const [w, h] = itemSize(registry, item);
  return w * h;
};

export const isEmpty = (item: Item): boolean =>
  item.liquidContents?.kind !== 'filled' &&
  !item.work &&
  Object.values(item.slots ?? {}).every((child) => child === undefined) &&
  (item.pockets ?? []).every((grid) => grid.length === 0);

const holdsLiquid = (item: Item): boolean =>
  item.liquidContents?.kind === 'filled' ||
  Object.values(item.slots ?? {}).some(holdsLiquid) ||
  (item.pockets ?? []).some((grid) => grid.some(({ item: child }) => holdsLiquid(child))) ||
  (item.work?.components ?? []).some(holdsLiquid);

/** Recipes may consume fitted parts, but never silently discard liquid, pocket contents or unfinished work. */
export const craftComponentEligible = (item: Item, consumeFitted = false): boolean =>
  isEmpty(item) ||
  (consumeFitted && !holdsLiquid(item) && !item.work && (item.pockets ?? []).every((grid) => grid.length === 0));

/** One row of the content condition band table: where it starts, its word and its blip colour. */
export type ConditionBand = InventoryTuningDef['conditionBands'][number];

/** The content band a condition falls in (`packages/deadvox/DESIGN.md`, "The item model"). */
export const conditionBand = (registry: Registry, condition: number): ConditionBand => {
  const bands = claimed(registry.inventory, 'player')!.conditionBands;
  return bands.findLast((band) => band.from <= condition) ?? bands[0]!;
};

/** Condition as a word, from the content band table. */
export const conditionWord = (registry: Registry, condition: number): string => conditionBand(registry, condition).word;

/**
 * The condition a repair restores at most, one rule for every repair path (`packages/deadvox/DESIGN.md`, "Repair
 * ceiling"): the bottom of the band its recipe names, else of the content default band; the top band means full
 * condition, since a thing short of full there would never reach it.
 */
export const repairCeiling = (registry: Registry, recipe: RecipeDef | undefined): number => {
  const tuning = claimed(registry.inventory, 'player')!;
  const word = recipe?.repair?.ceiling ?? tuning.repairCeiling;
  const index = tuning.conditionBands.findIndex((band) => band.word === word);
  return index === tuning.conditionBands.length - 1 ? 1 : tuning.conditionBands[index]!.from;
};

/** A repair's result: `gain` added, capped at `ceiling`, never lowering a condition already above it. */
export const repairedCondition = (condition: number, gain: number, ceiling: number): number =>
  Math.max(condition, Math.min(ceiling, condition + gain));

/**
 * The damage points that leave `condition` exactly, never below it: `1 - damage / durability` can round under the
 * band floor, which would read as the band below and offer a repair the ceiling refuses.
 */
export const damageAtCondition = (condition: number, durability: number): number => {
  let damage = durability * (1 - condition);
  while (damage > 0 && 1 - damage / durability < condition) {
    damage = Math.max(0, damage - damage * Number.EPSILON);
  }
  return damage;
};

export const sameRecoveryState = (a: Item, b: Item): boolean =>
  a.on !== true &&
  b.on !== true &&
  a.litAtGameTimestamp === undefined &&
  b.litAtGameTimestamp === undefined &&
  a.burnRemainingGameSeconds === b.burnRemainingGameSeconds &&
  JSON.stringify(a.craftedLiquids) === JSON.stringify(b.craftedLiquids);

interface StackOptions {
  sameFood?: (a: Item, b: Item) => boolean;
  stockpile?: boolean;
}

/** How many of `item` could join the `onto` stack. `sameFood` lets an owner compare under each item's environment. */
export const stackRoom = (registry: Registry, onto: Item, item: Item, options: StackOptions = {}): number => {
  const def = defOf(registry, onto.type);
  const limit = options.stockpile ? (def.stockpileStack ?? def.stack) : def.stack;
  return limit !== undefined && stacksWith(registry, onto, item, options) ? Math.max(0, limit - onto.count) : 0;
};

/** Whether `item` is the same kind and state as the `onto` stack, so it would join it if the stack had room. */
const stacksWith = (
  registry: Registry,
  onto: Item,
  item: Item,
  { sameFood = equalFoodExposure, stockpile = false }: StackOptions = {},
): boolean => {
  const def = defOf(registry, onto.type);
  const limit = stockpile ? (def.stockpileStack ?? def.stack) : def.stack;
  const same =
    onto !== item &&
    onto.type === item.type &&
    onto.condition === item.condition &&
    onto.charges === item.charges &&
    onto.batteryMicrojoules === item.batteryMicrojoules &&
    onto.madeAtGameTimestamp === item.madeAtGameTimestamp &&
    sameFood(onto, item) &&
    sameRecoveryState(onto, item) &&
    onto.firearm === undefined &&
    item.firearm === undefined &&
    !def.paperMap &&
    !def.vessel &&
    onto.liquidContents === undefined &&
    item.liquidContents === undefined &&
    onto.paperMap === undefined &&
    item.paperMap === undefined &&
    isEmpty(onto) &&
    isEmpty(item);
  return same && limit !== undefined;
};

const overlaps = (a: [number, number, number, number], b: [number, number, number, number]): boolean =>
  a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];

/** Whether `item` fits at a spot in a grid. */
export const fitsAt = (registry: Registry, grid: StorageLayout, item: Item, at: SpotCheck): boolean => {
  if (grid.size === undefined) {
    return true;
  }
  const [w, h] = footprint(registry, item, at.rotated);
  if (at.x < 0 || at.y < 0 || at.x + w > grid.size.w || at.y + h > grid.size.h) {
    return false;
  }
  const box: [number, number, number, number] = [at.x, at.y, w, h];
  return grid.placed.every((p) => {
    if (p.item === at.ignore) {
      return true;
    }
    const [pw, ph] = footprint(registry, p.item, p.rotated ?? false);
    return p.x !== undefined && p.y !== undefined && !overlaps(box, [p.x, p.y, pw, ph]);
  });
};

const largestHistogramRectangleArea = (heights: readonly number[]): number => {
  const stack: number[] = [];
  let largest = 0;
  for (let x = 0; x < heights.length; x++) {
    while (stack.length > 0 && heights[stack.at(-1)!]! > heights[x]!) {
      const height = heights[stack.pop()!]!;
      const left = stack.at(-1) ?? -1;
      largest = Math.max(largest, height * (x - left - 1));
    }
    stack.push(x);
  }
  return largest;
};

const largestFreeRectangleArea = (registry: Registry, grid: StorageLayout & { size: GridSize }): number => {
  const occupied = new Uint8Array(grid.size.w * grid.size.h);
  for (const { item, x, y, rotated } of grid.placed) {
    const [w, h] = footprint(registry, item, rotated ?? false);
    for (let row = y!; row < y! + h; row++) {
      occupied.fill(1, row * grid.size.w + x!, row * grid.size.w + x! + w);
    }
  }
  const heights = new Array<number>(grid.size.w + 1).fill(0);
  let largest = 0;
  for (let y = 0; y < grid.size.h; y++) {
    for (let x = 0; x < grid.size.w; x++) {
      heights[x] = occupied[y * grid.size.w + x] ? 0 : heights[x]! + 1;
    }
    largest = Math.max(largest, largestHistogramRectangleArea(heights));
  }
  return largest;
};

/** Row-first within each orientation; prefer wide unless tall preserves noticeably more usable space. */
export const findSpot = (
  registry: Registry,
  grid: StorageLayout,
  item: Item,
  ignore?: Item,
): { x: number; y: number; rotated: boolean } | undefined => {
  const { size } = grid;
  if (!size) {
    return { x: 0, y: 0, rotated: false };
  }
  const [width, height] = itemSize(registry, item);
  const first = (rotated: boolean): { x: number; y: number; rotated: boolean } | undefined => {
    for (let y = 0; y < size.h; y++) {
      for (let x = 0; x < size.w; x++) {
        if (fitsAt(registry, grid, item, { x, y, rotated, ignore })) {
          return { x, y, rotated };
        }
      }
    }
    return undefined;
  };
  if (width === height) {
    return first(false);
  }
  const wide = first(width < height);
  const tall = first(width > height);
  if (!(wide && tall)) {
    return wide ?? tall;
  }
  const emptyRemaining = (rotated: boolean) => {
    const [w, h] = footprint(registry, item, rotated);
    return Math.max((size.w - w) * size.h, size.w * (size.h - h));
  };
  const remaining = (spot: NonNullable<typeof wide>) =>
    largestFreeRectangleArea(registry, {
      size,
      placed: [...grid.placed.filter((placed) => placed.item !== ignore), { item, ...spot }],
    });
  const threshold = claimed(registry.inventory, 'player')!.autoPlacementTallMinFreeAreaGainCells;
  // Remove the empty-grid aspect-ratio bias before crediting packing beside other items.
  const gain = remaining(tall) - remaining(wide) - (emptyRemaining(tall.rotated) - emptyRemaining(wide.rotated));
  return gain > threshold ? tall : wide;
};

/** Whether a footprint fits an empty grid of this size, either way round. */
export const sizeFits = ([w, h]: readonly [number, number], grid: GridSize): boolean =>
  (w <= grid.w && h <= grid.h) || (h <= grid.w && w <= grid.h);

/** Whether the item could fit in an empty grid of this size, either way round. */
export const couldFit = (registry: Registry, grid: GridSize, item: Item): boolean =>
  sizeFits(itemSize(registry, item), grid);

/** The placed item covering a cell, if any. */
export const itemAt = (registry: Registry, placed: readonly Placed[], x: number, y: number): Placed | undefined =>
  placed.find((p) => {
    const [w, h] = footprint(registry, p.item, p.rotated ?? false);
    return p.x !== undefined && p.y !== undefined && x >= p.x && x < p.x + w && y >= p.y && y < p.y + h;
  });

export const typeWeightGrams = (registry: Registry, type: string): number => {
  const def = defOf(registry, type);
  const model = def.model === undefined ? undefined : registry.models.get(def.model);
  if (def.model !== undefined && model === undefined) {
    throw new Error(`Missing model ${def.model}`);
  }
  if (model?.parts !== undefined) {
    if (def.weight !== undefined) {
      throw new Error(`Assembly ${type} also authors an item weight`);
    }
    return modelBodyMassKg(model) * 1000;
  }
  if (def.weight === undefined) {
    throw new Error(`Atom ${type} has no authored item weight`);
  }
  return def.weight;
};

/** Grams, counting the stack, ammunition and everything in its pockets. */
export const weightOf = (registry: Registry, item: Item): number =>
  (typeWeightGrams(registry, item.type) +
    (defOf(registry, item.type).serving ? typeWeightGrams(registry, defOf(registry, item.type).serving!.food) : 0)) *
    item.count +
  liquidWeightGrams(registry, item) +
  ammunitionWeight(registry, item) +
  (item.cartridges ?? []).reduce((sum, round) => sum + typeWeightGrams(registry, round), 0) +
  Object.values(item.slots ?? {}).reduce((sum, child) => sum + (child ? weightOf(registry, child) : 0), 0) +
  (item.pockets ?? []).flat().reduce((sum, p) => sum + weightOf(registry, p.item), 0) +
  (item.work?.components ?? []).reduce((sum, component) => sum + weightOf(registry, component), 0);

/** The buoyancy class an item type swims with: its own, or the one claiming its category. */
export const buoyancyClassOf = (registry: Registry, type: string) => {
  const def = defOf(registry, type);
  return def.buoyancy === undefined
    ? [...registry.buoyancyClasses.values()].find((kind) => kind.categories?.includes(def.category))
    : registry.buoyancyClasses.get(def.buoyancy);
};

const nestedItems = (item: Item): Item[] => [
  ...Object.values(item.slots ?? {}).flatMap((child) => (child ? [child] : [])),
  ...(item.pockets ?? []).flat().map((placed) => placed.item),
  ...(item.work?.components ?? []),
];

/**
 * Net grams of lift in water, negative for a pull down: the item's own mass at its class's lift, and everything
 * inside it at theirs. What an item holds without being an item, such as liquid or rounds, swims with its holder.
 * Gear no class covers neither pulls nor lifts, so a stack that authors no classes leaves swimming to the body alone.
 */
export const liftOf = (registry: Registry, item: Item): number => {
  const nested = nestedItems(item);
  const inside = nested.reduce((sum, child) => sum + liftOf(registry, child), 0);
  const kind = buoyancyClassOf(registry, item.type);
  if (!kind) {
    return inside;
  }
  const own = weightOf(registry, item) - nested.reduce((sum, child) => sum + weightOf(registry, child), 0);
  return own * kind.liftPerGram + inside;
};

/** Grams of the liquid an item itself holds, without its own weight or anything in its pockets. */
export const liquidWeightGrams = (registry: Registry, item: Item): number => {
  const contents = item.liquidContents;
  if (!contents || contents.kind === 'empty') {
    return 0;
  }
  const liquid = registry.liquids.get(contents.liquid);
  if (!liquid) {
    throw new Error(`Missing liquid ${contents.liquid}`);
  }
  return (contents.volumeMicrolitres / 1000) * liquid.densityGramsPerMillilitre;
};

const ammunitionWeight = (registry: Registry, item: Item): number => {
  const state = item.firearm;
  if (!state) {
    return 0;
  }
  const rounds = [
    ...(state.tube ?? []),
    ...(state.roundType ? [state.roundType] : []),
    ...(state.retainedRoundType ? [state.retainedRoundType] : []),
    ...(state.cylinder?.chambers.flatMap((chamber) => (chamber.state === 'round' ? [chamber.roundType] : [])) ?? []),
  ];
  const modelId = defOf(registry, item.type).model;
  const calibre = modelId ? registry.models.get(modelId)?.gun?.calibre : undefined;
  const hull =
    state.chamber === 'case' || state.cylinder?.chambers.some((chamber) => chamber.state === 'case')
      ? [...registry.items.values()].find((def) => {
          const model = def.model ? registry.models.get(def.model) : undefined;
          return model?.id.startsWith('case_') && model.gun?.calibre === calibre;
        })
      : undefined;
  return rounds.reduce(
    (sum, type) => sum + typeWeightGrams(registry, type),
    (hull ? typeWeightGrams(registry, hull.id) : 0) *
      (state.cylinder?.chambers.filter((chamber) => chamber.state === 'case').length ?? 1),
  );
};

/** How many more of `incoming` the container's limits admit beside `inside`; without `incoming`, the room left. */
export const containerRoom = (
  registry: Registry,
  container: ItemDef['container'],
  inside: readonly Item[],
  incoming?: Item,
): number => {
  const limits = [
    { limit: container?.maxCount, amount: (item: Item) => item.count },
    { limit: container?.maxMassGrams, amount: (item: Item) => weightOf(registry, item) },
    {
      limit: container?.maxVolumeCm3,
      amount: (item: Item) => {
        const volume = defOf(registry, item.type).volumeCm3;
        if (volume === undefined) {
          throw new Error(`Missing volumeCm3 for ${item.type}`);
        }
        return volume * item.count;
      },
    },
  ];
  return Math.min(
    ...limits.map(({ limit, amount }) => {
      if (limit === undefined) {
        return Number.POSITIVE_INFINITY;
      }
      const room = limit - inside.reduce((sum, item) => sum + amount(item), 0);
      if (!incoming || room < 0) {
        return room;
      }
      const unit = amount(incoming) / incoming.count;
      return unit === 0 ? Number.POSITIVE_INFINITY : Math.floor(room / unit);
    }),
  );
};
