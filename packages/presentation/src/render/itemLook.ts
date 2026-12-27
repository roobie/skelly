// How one item instance looks (`packages/deadvox/DESIGN.md`, "Piles and item models"): its own model, plus the models of the items it
// owns at their slots. Every view draws an item from this, never from its type alone, so a rifle looks the same in
// the hands and on the ground.

import type { Registry } from '@skelly/engine/content';
import {
  CONSUMABLE_SLOT,
  claimed,
  defOf,
  heldKind,
  type Item,
  LIGHT_MOUNT_SLOT,
  supplyShare,
} from '@skelly/engine/inventory';
import { hash3 } from '@skelly/engine/math';
import type { Vec3 } from '@skelly/engine/world';

/** Where one vehicle part's surface marks lie, and how far the inventory condition band shows them. */
export interface PartMarks {
  readonly offsets: readonly [number, number];
  /** The inventory condition band, lowest first. */
  readonly band: number;
}

export interface ItemStateLook {
  /** A vehicle part's surface marks, which it shows instead of `wear`. */
  readonly marks?: PartMarks;
  readonly on?: boolean;
  readonly glow?: { readonly color: string; readonly intensity: number };
  readonly wear?: number;
  readonly supply?: number | 'absent' | 'present';
  /** The finish this copy's `paintable` materials take: a part's paint or a holder's label. */
  readonly finish?: FinishLook;
}

export type FinishLook = Omit<NonNullable<ReturnType<Registry['finishes']['get']>>, 'id'>;

/** The finish an item is painted with: its own, else a holder's label from its one kind of contents. */
export const itemFinishName = (registry: Registry, item: Item): string | undefined => {
  const contents = heldKind(registry, item)?.[0];
  return item.finish ?? (contents && defOf(registry, contents.type).labelFinish);
};

/**
 * A part's own paint, else a holder's label from its one kind of contents (`itemFinishName`); none, or a name no
 * pack provides, leaves its authored materials.
 */
export const itemFinishLook = (registry: Registry, item: Item): FinishLook | undefined => {
  const name = itemFinishName(registry, item);
  const finish = name === undefined ? undefined : registry.finishes.get(name);
  if (!finish) {
    return undefined;
  }
  const { id: _id, ...look } = finish;
  return look;
};

const bandOf = (bands: readonly { readonly from: number }[], share: number): number =>
  Math.max(
    0,
    bands.findLastIndex((band) => band.from <= share),
  );

/** Sets the marks' hashes apart from every other seeded value. */
const MARKS_SPACE = 0x77_65_61_72;

/** Looked up once a registry: a claim walks the content, and parts are compared every frame. */
const inventoryBands = new WeakMap<Registry, readonly { readonly from: number }[]>();

const conditionBandsOf = (registry: Registry): readonly { readonly from: number }[] => {
  let bands = inventoryBands.get(registry);
  if (!bands) {
    bands = claimed(registry.inventory, 'player')!.conditionBands;
    inventoryBands.set(registry, bands);
  }
  return bands;
};

/** The condition band a vehicle part's marks show; nothing for any other item. */
export const partBand = (registry: Registry, item: Item): number | undefined =>
  defOf(registry, item.type).vehicle ? bandOf(conditionBandsOf(registry), item.condition) : undefined;

/**
 * A vehicle part's marks, from its own identity and condition alone, so they stay with it wherever it goes and
 * nothing is saved; nothing for any other item.
 */
export const partMarks = (registry: Registry, item: Item): PartMarks | undefined => {
  const band = partBand(registry, item);
  if (band === undefined) {
    return undefined;
  }
  // Both halves of the identity, as the hash takes 32 bits of each.
  const offset = (axis: number): number =>
    Math.floor(hash3(MARKS_SPACE, item.uid, Math.floor(item.uid / 2 ** 32), axis) * 256);
  return { offsets: [offset(0), offset(1)], band };
};

export const itemStateLook = (registry: Registry, item: Item, model: string): ItemStateLook => {
  const def = defOf(registry, item.type);
  const presentation = registry.models.get(model)?.itemPresentation;
  const marks = partMarks(registry, item);
  const wear = !marks && presentation ? registry.itemWear.get(presentation.wear) : undefined;
  const supply = supplyShare(registry, item);
  const finish = itemFinishLook(registry, item);
  let supplyLook: ItemStateLook['supply'];
  if (supply?.kind === 'absent') {
    supplyLook = 'absent';
  }
  if (supply?.kind === 'share') {
    supplyLook = presentation?.supply.kind === 'fill' ? bandOf(presentation.supply.bands, supply.share) : 'present';
  }
  return {
    ...(def.light ? { on: item.on === true } : {}),
    ...(def.light?.color !== undefined && def.light.emissive !== undefined
      ? { glow: { color: def.light.color, intensity: def.light.emissive } }
      : {}),
    ...(marks ? { marks } : {}),
    ...(wear ? { wear: bandOf(wear.bands, item.condition) } : {}),
    ...(supplyLook === undefined ? {} : { supply: supplyLook }),
    ...(finish ? { finish } : {}),
  };
};

export interface ItemLookSlot {
  readonly slot: string;
  readonly state?: ItemStateLook;
  /** The slot frame in the base model's metres. */
  readonly at: Vec3;
  /** Magazine pose in XYZ degrees; attachment slots instead use direction and up. */
  readonly turn?: Vec3;
  readonly direction?: Vec3;
  readonly up?: Vec3;
  /** The fitted model's exported connector frame, aligned to the gun-side slot frame. */
  readonly mountFrame?: { readonly normal: Vec3; readonly up: Vec3 };
  /** The fitted item's model; absent while the slot is empty. */
  readonly model?: string;
}

export interface ItemLook {
  readonly model: string;
  readonly state?: ItemStateLook;
  readonly slots: readonly ItemLookSlot[];
  /** Exported pieces the item has shed, such as a lit grenade's lever or a pulled pin. */
  readonly hidden: readonly string[];
  /** Composition and banded-state cache identity, including supply presence. */
  readonly key: string;
}

/**
 * Which models are put together, where each sits and what is shed, whatever their state: the identity of the
 * undecorated mesh.
 */
export const compositionKey = ({ model, slots, hidden }: Pick<ItemLook, 'model' | 'slots' | 'hidden'>): string =>
  [
    model,
    ...slots.map(({ slot, model: fitted, at, turn, direction, up, mountFrame }) =>
      JSON.stringify([slot, fitted, at, turn, direction, up, mountFrame]),
    ),
    ...hidden.map((group) => `-${group}`),
  ].join('+');

/** A pulled pin leaves the model until it goes back in; a lit fuse has let the lever go for good. */
const shedGroups = (registry: Registry, model: string, item: Item): string[] => {
  const modelDef = registry.models.get(model);
  const lit = item.fuseRemainingSimSeconds !== undefined;
  return [
    ...(modelDef?.pin && (item.pinPulled || lit) ? [modelDef.pin.piece] : []),
    ...(modelDef?.lever && lit ? [modelDef.lever.piece] : []),
  ];
};

/** The item's model with its fitted magazine's own model in the magazine slot; undefined without a model. */
export const itemLook = (registry: Registry, item: Item): ItemLook | undefined => {
  const { model } = defOf(registry, item.type);
  if (model === undefined) {
    return undefined;
  }
  const modelDef = registry.models.get(model);
  const magazineSlot = modelDef?.gun?.slots?.magazine;
  const fittedMagazine = item.slots?.magazine;
  const magazineModel = fittedMagazine && defOf(registry, fittedMagazine.type).model;
  const slots: ItemLookSlot[] = magazineSlot
    ? [
        {
          slot: 'magazine',
          at: magazineSlot.at,
          turn: magazineSlot.turn,
          ...(magazineModel
            ? { model: magazineModel, state: itemStateLook(registry, fittedMagazine!, magazineModel) }
            : {}),
        },
      ]
    : [];
  for (const [slotId, child] of Object.entries(item.slots ?? {})) {
    if (slotId === 'magazine' || slotId === CONSUMABLE_SLOT || !child) {
      continue;
    }
    const slot = attachmentSlot(registry, item, slotId, child);
    if (slot) {
      slots.push({ ...slot, state: itemStateLook(registry, child, slot.model!) });
    }
  }
  const hidden = shedGroups(registry, model, item);
  const state = itemStateLook(registry, item, model);
  return {
    model,
    state,
    slots,
    hidden,
    key: [
      compositionKey({ model, slots, hidden }),
      JSON.stringify(state),
      ...slots.map((entry) => JSON.stringify(entry.state)),
    ].join('+'),
  };
};

/** Where a fitted attachment draws: an exported mount slot, or the gun's own light-mount site. */
const attachmentSlot = (registry: Registry, item: Item, slotId: string, child: Item): ItemLookSlot | undefined => {
  const attachmentModel = defOf(registry, child.type).model;
  if (!attachmentModel) {
    return undefined;
  }
  if (slotId === LIGHT_MOUNT_SLOT) {
    const site = defOf(registry, item.type).lightMountSite;
    return site && { slot: slotId, at: site.at, turn: site.turn, model: attachmentModel };
  }
  const modelId = defOf(registry, item.type).model;
  const mount = modelId && registry.models.get(modelId)?.gun?.attachmentSlots?.find(({ id }) => id === slotId);
  const mountFrame = registry.models.get(attachmentModel)?.gun?.attachment?.mountFrame;
  return mount && mountFrame
    ? { slot: slotId, at: mount.position, direction: mount.direction, up: mount.up, mountFrame, model: attachmentModel }
    : undefined;
};
