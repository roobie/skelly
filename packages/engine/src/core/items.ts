import { claimed } from './capabilities.ts';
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
        cell: [...work.cell] as Vec3,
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
  /** Clearing the rubble cell it names; the standing block is the source, so it has no inputs and no skill rolls. */
  | (WorkProgress<Node> & {
      kind: 'cellDisassembly';
      cell: Vec3;
      block: string;
      epoch: number;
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
  readonly weightedChildren: readonly (readonly [item: string, count: bigint])[];
  readonly hasConsumableSlot: boolean;
}

interface ItemFittedCacheEntry {
  readonly model: ModelDef | undefined;
  readonly counts: ReadonlyMap<string, bigint> | null;
}

interface RegistryFittedCache {
  readonly items: Registry['items'];
  readonly models: Registry['models'];
  readonly itemsSize: number;
  readonly modelsSize: number;
  readonly attachmentItems: ReadonlyMap<string, string>;
  readonly modelDefaults: WeakMap<ModelDef, ModelDefaultCache>;
  readonly modelFitted: WeakMap<ModelDef, ReadonlyMap<string, bigint> | null>;
  readonly itemFitted: WeakMap<ItemDef, ItemFittedCacheEntry>;
}

const EMPTY_FITTED_ENTRIES: readonly FittedEntry[] = [];
const EMPTY_BIGINT_MAP: ReadonlyMap<string, bigint> = new Map();
const registryFittedCaches = new WeakMap<Registry, RegistryFittedCache>();

const buildAttachmentItemsMap = (registry: Registry): Map<string, string> => {
  const byId = new Map<string, string>();
  for (const candidate of registry.items.values()) {
    const attachmentId =
      candidate.model === undefined ? undefined : registry.models.get(candidate.model)?.gun?.attachment?.id;
    if (attachmentId !== undefined && !byId.has(attachmentId)) {
      byId.set(attachmentId, candidate.id);
    }
  }
  return byId;
};

const fittedCacheFor = (registry: Registry): RegistryFittedCache => {
  const cached = registryFittedCaches.get(registry);
  if (
    cached &&
    cached.items === registry.items &&
    cached.models === registry.models &&
    cached.itemsSize === registry.items.size &&
    cached.modelsSize === registry.models.size
  ) {
    return cached;
  }
  const fresh: RegistryFittedCache = {
    items: registry.items,
    models: registry.models,
    itemsSize: registry.items.size,
    modelsSize: registry.models.size,
    attachmentItems: buildAttachmentItemsMap(registry),
    modelDefaults: new WeakMap(),
    modelFitted: new WeakMap(),
    itemFitted: new WeakMap(),
  };
  registryFittedCaches.set(registry, fresh);
  return fresh;
};

/** Cached registry-wide index from exported firearm attachment id to its first registered item id. */
export const attachmentItemsIndex = (registry: Registry): ReadonlyMap<string, string> =>
  fittedCacheFor(registry).attachmentItems;

const defaultAttachmentItemId = (registry: Registry, attachmentId: string): string | undefined =>
  fittedCacheFor(registry).attachmentItems.get(attachmentId);

const modelDefaultCacheFor = (cache: RegistryFittedCache, model: ModelDef): ModelDefaultCache => {
  const cached = cache.modelDefaults.get(model);
  if (cached) {
    return cached;
  }
  const attachments = model.gun?.attachments;
  if (!attachments?.length) {
    const empty: ModelDefaultCache = { entries: EMPTY_FITTED_ENTRIES, weightedChildren: [], hasConsumableSlot: false };
    cache.modelDefaults.set(model, empty);
    return empty;
  }
  const slots: Record<string, string> = Object.create(null);
  for (const attachment of attachments) {
    const attachmentItemId = cache.attachmentItems.get(attachment.id);
    if (attachmentItemId !== undefined) {
      slots[attachment.mountedAt] = attachmentItemId;
    }
  }
  const entries = Object.entries(slots).map(([slot, item]) => ({ slot, item }));
  const childCounts = new Map<string, bigint>();
  for (const { item } of entries) {
    childCounts.set(item, (childCounts.get(item) ?? 0n) + 1n);
  }
  const built: ModelDefaultCache = {
    entries,
    weightedChildren: [...childCounts.entries()],
    hasConsumableSlot: Object.hasOwn(slots, CONSUMABLE_SLOT),
  };
  cache.modelDefaults.set(model, built);
  return built;
};

/**
 * Fitted-slot children `ItemFactory.create` installs on each fresh instance of `def`:
 * `consumableSlot.comesWith` and any default firearm attachments declared by `def.model`.
 */
export const MAX_DEFAULT_FITTED_NODES = 1024;

/**
 * Resolves an item's effective default-fitted slot entries in the exact `Object.entries` enumeration order
 * produced by `ItemFactory.create`, deduplicating repeated slot keys with last-write-wins semantics.
 */
export const defaultFittedEntries = (registry: Registry, def: ItemDef): readonly FittedEntry[] => {
  const cache = fittedCacheFor(registry);
  const model = def.model === undefined ? undefined : registry.models.get(def.model);
  const modelCache = model ? modelDefaultCacheFor(cache, model) : undefined;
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

const addBigPositive = (counts: Map<string, bigint>, item: string, delta: bigint): void => {
  if (delta <= 0n) {
    return;
  }
  counts.set(item, (counts.get(item) ?? 0n) + delta);
};

interface FittedDag {
  readonly postorder: readonly string[];
  readonly acyclicEdges: ReadonlyMap<string, readonly string[]>;
}

const collectFittedDag = (registry: Registry, rootId: string): FittedDag => {
  const visited = new Set<string>([rootId]);
  const onStack = new Set<string>([rootId]);
  const acyclicEdges = new Map<string, string[]>();
  const postorder: string[] = [];
  const rootDef = registry.items.get(rootId)!;
  const stack: { id: string; children: readonly FittedEntry[]; index: number }[] = [
    { id: rootId, children: defaultFittedEntries(registry, rootDef), index: 0 },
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
    stack.push({ id: child, children: defaultFittedEntries(registry, childDef), index: 0 });
  }
  return { postorder, acyclicEdges };
};

type FittedGraphNode =
  | { readonly kind: 'item'; readonly def: ItemDef }
  | { readonly kind: 'model'; readonly model: ModelDef };

interface WeightedFittedEdge {
  readonly node: FittedGraphNode;
  readonly key: string;
  readonly directItem?: string | undefined;
  readonly count: bigint;
}

interface FittedResolveFrame {
  readonly node: FittedGraphNode;
  readonly key: string;
  readonly edges: readonly WeightedFittedEdge[];
  index: number;
  cyclic: boolean;
}

const cachedNodeFitted = (
  registry: Registry,
  cache: RegistryFittedCache,
  node: FittedGraphNode,
): ReadonlyMap<string, bigint> | null | undefined => {
  if (node.kind === 'model') {
    return cache.modelFitted.get(node.model);
  }
  const entry = cache.itemFitted.get(node.def);
  if (!entry) {
    return undefined;
  }
  const currentModel = node.def.model === undefined ? undefined : registry.models.get(node.def.model);
  return entry.model === currentModel ? entry.counts : undefined;
};

const storeNodeFitted = (
  registry: Registry,
  cache: RegistryFittedCache,
  node: FittedGraphNode,
  counts: ReadonlyMap<string, bigint> | null,
): void => {
  if (node.kind === 'model') {
    cache.modelFitted.set(node.model, counts);
    return;
  }
  const model = node.def.model === undefined ? undefined : registry.models.get(node.def.model);
  cache.itemFitted.set(node.def, { model, counts });
};

const fittedNodeEdges = (
  registry: Registry,
  cache: RegistryFittedCache,
  node: FittedGraphNode,
): WeightedFittedEdge[] => {
  if (node.kind === 'model') {
    const edges: WeightedFittedEdge[] = [];
    for (const [childId, count] of modelDefaultCacheFor(cache, node.model).weightedChildren) {
      const childDef = registry.items.get(childId);
      edges.push({
        node: childDef ? { kind: 'item', def: childDef } : { kind: 'item', def: { id: childId } as ItemDef },
        key: `i:${childId}`,
        directItem: childId,
        count,
      });
    }
    return edges;
  }
  const edges: WeightedFittedEdge[] = [];
  const model = node.def.model === undefined ? undefined : registry.models.get(node.def.model);
  const modelCache = model ? modelDefaultCacheFor(cache, model) : undefined;
  const comesWith = node.def.consumableSlot?.comesWith;
  if (comesWith && !modelCache?.hasConsumableSlot) {
    const childDef = registry.items.get(comesWith);
    edges.push({
      node: childDef ? { kind: 'item', def: childDef } : { kind: 'item', def: { id: comesWith } as ItemDef },
      key: `i:${comesWith}`,
      directItem: comesWith,
      count: 1n,
    });
  }
  if (model && modelCache && modelCache.weightedChildren.length > 0) {
    edges.push({ node: { kind: 'model', model }, key: `m:${model.id}`, count: 1n });
  }
  return edges;
};

const finishFittedFrame = (
  registry: Registry,
  cache: RegistryFittedCache,
  frame: FittedResolveFrame,
): ReadonlyMap<string, bigint> | null => {
  if (frame.cyclic) {
    storeNodeFitted(registry, cache, frame.node, null);
    return null;
  }
  if (frame.edges.length === 0) {
    storeNodeFitted(registry, cache, frame.node, EMPTY_BIGINT_MAP);
    return EMPTY_BIGINT_MAP;
  }
  const totals = new Map<string, bigint>();
  for (const edge of frame.edges) {
    if (edge.directItem !== undefined) {
      addBigPositive(totals, edge.directItem, edge.count);
    }
    const childCounts =
      edge.node.kind === 'item' && !registry.items.has(edge.node.def.id)
        ? EMPTY_BIGINT_MAP
        : cachedNodeFitted(registry, cache, edge.node);
    if (childCounts === null) {
      storeNodeFitted(registry, cache, frame.node, null);
      return null;
    }
    for (const [descendant, qty] of childCounts ?? EMPTY_BIGINT_MAP) {
      addBigPositive(totals, descendant, qty * edge.count);
    }
  }
  storeNodeFitted(registry, cache, frame.node, totals);
  return totals;
};

interface FittedResolveState {
  readonly registry: Registry;
  readonly cache: RegistryFittedCache;
  readonly onStack: Set<string>;
  readonly stack: FittedResolveFrame[];
}

const stepFittedResolve = (state: FittedResolveState): void => {
  const frame = state.stack.at(-1)!;
  if (frame.index >= frame.edges.length) {
    state.stack.pop();
    state.onStack.delete(frame.key);
    const resolved = finishFittedFrame(state.registry, state.cache, frame);
    const parent = state.stack.at(-1);
    if (parent && resolved === null) {
      parent.cyclic = true;
    }
    return;
  }
  const edge = frame.edges[frame.index]!;
  frame.index += 1;
  if (edge.node.kind === 'item' && !state.registry.items.has(edge.node.def.id)) {
    return;
  }
  if (state.onStack.has(edge.key)) {
    frame.cyclic = true;
    return;
  }
  const childCached = cachedNodeFitted(state.registry, state.cache, edge.node);
  if (childCached !== undefined) {
    if (childCached === null) {
      frame.cyclic = true;
    }
    return;
  }
  state.onStack.add(edge.key);
  state.stack.push({
    node: edge.node,
    key: edge.key,
    edges: fittedNodeEdges(state.registry, state.cache, edge.node),
    index: 0,
    cyclic: false,
  });
};

const resolveNodeFitted = (
  registry: Registry,
  cache: RegistryFittedCache,
  root: FittedGraphNode,
  rootKey: string,
): ReadonlyMap<string, bigint> | null => {
  const initial = cachedNodeFitted(registry, cache, root);
  if (initial !== undefined) {
    return initial;
  }
  const state: FittedResolveState = {
    registry,
    cache,
    onStack: new Set<string>([rootKey]),
    stack: [{ node: root, key: rootKey, edges: fittedNodeEdges(registry, cache, root), index: 0, cyclic: false }],
  };
  while (state.stack.length > 0) {
    stepFittedResolve(state);
  }
  return cachedNodeFitted(registry, cache, root) ?? null;
};

const acyclicFittedPerInstance = (registry: Registry, itemId: string): ReadonlyMap<string, bigint> | null => {
  const def = registry.items.get(itemId);
  if (!def) {
    return EMPTY_BIGINT_MAP;
  }
  const cache = fittedCacheFor(registry);
  const model = def.model === undefined ? undefined : registry.models.get(def.model);
  if (def.consumableSlot?.comesWith === undefined) {
    if (!model?.gun?.attachments?.length) {
      return EMPTY_BIGINT_MAP;
    }
    return resolveNodeFitted(registry, cache, { kind: 'model', model }, `m:${model.id}`);
  }
  return resolveNodeFitted(registry, cache, { kind: 'item', def }, `i:${def.id}`);
};

/** Cached count of unique descendant item ids created per instance of `itemId`. */
export const fittedDistinctCount = (registry: Registry, itemId: string): number => {
  const perInstance = acyclicFittedPerInstance(registry, itemId);
  if (perInstance !== null) {
    return perInstance.size;
  }
  return Math.max(0, collectFittedDag(registry, itemId).postorder.length - 1);
};

/**
 * Aggregates fitted-slot children created by `ItemFactory.create` across `instances` parent instances in O(V + E)
 * over the default-fitted DAG, reusing cached per-model/per-item multiplicity maps on acyclic graphs.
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
  const perInstance = acyclicFittedPerInstance(registry, itemId);
  if (perInstance !== null) {
    for (const [child, qty] of perInstance) {
      addBigPositive(counts, child, qty * instances);
    }
    return;
  }
  const { postorder, acyclicEdges } = collectFittedDag(registry, itemId);
  const multiplicity = new Map<string, bigint>([[itemId, instances]]);
  // Reverse postorder visits every DAG parent before its children.
  for (let i = postorder.length - 1; i >= 0; i -= 1) {
    const id = postorder[i]!;
    const parentCount = multiplicity.get(id) ?? 0n;
    if (parentCount <= 0n) {
      continue;
    }
    for (const child of acyclicEdges.get(id) ?? []) {
      addBigPositive(multiplicity, child, parentCount);
      addBigPositive(counts, child, parentCount);
    }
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
  const pending: PendingFittedSlot[] = [];
  for (const attachment of model?.gun?.attachments ?? []) {
    const attachmentItemId = defaultAttachmentItemId(registry, attachment.id);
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

/** Width and height in cells, as placed. */
export const footprint = (def: ItemDef, rotated: boolean): [number, number] =>
  rotated ? [def.size[1], def.size[0]] : [def.size[0], def.size[1]];

export const cellCount = (def: ItemDef): number => def.size[0] * def.size[1];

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
  const [w, h] = footprint(defOf(registry, item.type), at.rotated);
  if (at.x < 0 || at.y < 0 || at.x + w > grid.size.w || at.y + h > grid.size.h) {
    return false;
  }
  const box: [number, number, number, number] = [at.x, at.y, w, h];
  return grid.placed.every((p) => {
    if (p.item === at.ignore) {
      return true;
    }
    const [pw, ph] = footprint(defOf(registry, p.item.type), p.rotated ?? false);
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
    const [w, h] = footprint(defOf(registry, item.type), rotated ?? false);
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
  const def = defOf(registry, item.type);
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
  if (def.size[0] === def.size[1]) {
    return first(false);
  }
  const wide = first(def.size[0] < def.size[1]);
  const tall = first(def.size[0] > def.size[1]);
  if (!(wide && tall)) {
    return wide ?? tall;
  }
  const emptyRemaining = (rotated: boolean) => {
    const [w, h] = footprint(def, rotated);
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
  sizeFits(defOf(registry, item.type).size, grid);

/** The placed item covering a cell, if any. */
export const itemAt = (registry: Registry, placed: readonly Placed[], x: number, y: number): Placed | undefined =>
  placed.find((p) => {
    const [w, h] = footprint(defOf(registry, p.item.type), p.rotated ?? false);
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

const liquidWeightGrams = (registry: Registry, item: Item): number => {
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
