// A detachable box magazine (`packages/deadvox/SLICE-3.md`, "Firearms for real"): an item whose model carries the gun
// authoring tool's fitted round column.
// Its cartridges are item state in feed order: index 0 is the top round, the next one fed or stripped.
import { CONSUMABLE_SLOT, consumableFits } from './consumable.ts';
import type { ItemDef, ModelDef, Registry } from './content.ts';
import {
  attachmentIdFor,
  attachmentSlotById,
  compatibilityPairCertifies,
  firearmSlotIds,
  footprintFitsRail,
  isDefaultAttachment,
  isExportedSingleFit,
  isLongGun,
  LIGHT_MOUNT_SLOT,
  railFootprint,
  SLING_SLOT,
} from './firearmFitting.ts';
import type { Item } from './items.ts';

/** Slot keys with dedicated engine semantics in `slotsReason`; firearm attachment slots cannot reuse them. */
export const RESERVED_ITEM_SLOTS: ReadonlySet<string> = new Set([
  'magazine',
  CONSUMABLE_SLOT,
  SLING_SLOT,
  LIGHT_MOUNT_SLOT,
]);

/** Prototype-chain keys cannot name fitted attachment slots because plain-object slot maps treat them specially. */
export const isUnsafeItemSlotKey = (slot: string): boolean =>
  slot === '__proto__' || slot === 'prototype' || slot in Object.prototype;

export const isForbiddenAttachmentSlotId = (slot: string): boolean =>
  RESERVED_ITEM_SLOTS.has(slot) || isUnsafeItemSlotKey(slot);

export const knownItemSlot = (registry: Registry, type: string, slot: string): boolean => {
  const def = registry.items.get(type);
  return (
    def !== undefined &&
    ((slot === 'magazine' && magazineWellCalibre(registry, type) !== undefined) ||
      (slot === CONSUMABLE_SLOT && def.consumableSlot !== undefined) ||
      firearmSlotIds(registry, def).includes(slot))
  );
};

export interface MagazineSpec {
  readonly calibre: string;
  readonly capacity: number;
}

/** The magazine's calibre and capacity, from its exported model; undefined when the type is not a magazine. */
export const magazineSpec = (registry: Registry, type: string): MagazineSpec | undefined => {
  const def = registry.items.get(type);
  const model = def?.model === undefined ? undefined : registry.models.get(def.model);
  if (model?.gun?.capacity === undefined || model.gun.calibre === undefined || def?.firearm) {
    return undefined;
  }
  return { calibre: model.gun.calibre, capacity: model.gun.capacity };
};

/** The calibre a detachable-magazine firearm takes. */
export const magazineWellCalibre = (registry: Registry, type: string): string | undefined => {
  const def = registry.items.get(type);
  if (!def?.firearm || def.firearm.pump || def.firearm.bolt) {
    return undefined;
  }
  const model = def.model === undefined ? undefined : registry.models.get(def.model);
  return model?.gun?.revolver ? undefined : model?.gun?.calibre;
};

/** Whether a magazine of this type fits the firearm's magazine slot: same calibre. */
export const magazineFits = (registry: Registry, firearmType: string, magazineType: string): boolean => {
  const calibre = magazineWellCalibre(registry, firearmType);
  return calibre !== undefined && magazineSpec(registry, magazineType)?.calibre === calibre;
};

interface FittedAttachment {
  readonly slotId: string;
  readonly attachmentId: string;
  readonly isDefault: boolean;
  readonly rail?: ReturnType<typeof railFootprint>;
}

const fittedAttachmentFor = (
  registry: Registry,
  model: ModelDef | undefined,
  slotId: string,
  child: { readonly type: string },
): FittedAttachment | string => {
  const slot = attachmentSlotById(model, slotId);
  const attachmentId = attachmentIdFor(registry, child as Item);
  const attachmentModelId = registry.items.get(child.type)?.model;
  const attachment =
    attachmentModelId === undefined ? undefined : registry.models.get(attachmentModelId)?.gun?.attachment;
  const isDefault = isDefaultAttachment(model, slotId, attachmentId);
  if (!(slot && attachment && attachmentId) || attachment.mount !== slot.mount) {
    return `Uncertified attachment in slot "${slotId}"`;
  }
  if (!(isDefault || isExportedSingleFit(model, slotId, attachmentId))) {
    return `The gun authoring tool does not certify ${attachmentId} for slot "${slotId}"`;
  }
  const rail = railFootprint(registry, model, slotId, child as Item);
  if (slot.mount !== 'muzzle' && !rail) {
    return `Attachment footprint does not fit the exported notches for slot "${slotId}"`;
  }
  // Authored defaults are certified as a complete assembly; their anchor slots are not the occupied rail extent.
  if (!isDefault && rail && !footprintFitsRail(model, rail)) {
    return `Attachment footprint does not fit the exported notches for slot "${slotId}"`;
  }
  return { slotId, attachmentId, isDefault, ...(rail ? { rail } : {}) };
};

const railOverlapReason = (fitted: readonly FittedAttachment[]): string | undefined => {
  const byRail = new Map<string, (FittedAttachment & { readonly rail: NonNullable<FittedAttachment['rail']> })[]>();
  for (const entry of fitted) {
    if (!entry.rail) {
      continue;
    }
    const list = byRail.get(entry.rail.railId);
    if (list) {
      list.push(entry as FittedAttachment & { readonly rail: NonNullable<FittedAttachment['rail']> });
    } else {
      byRail.set(entry.rail.railId, [
        entry as FittedAttachment & { readonly rail: NonNullable<FittedAttachment['rail']> },
      ]);
    }
  }
  for (const entries of byRail.values()) {
    if (entries.length < 2) {
      continue;
    }
    entries.sort((a, b) => a.rail.min - b.rail.min || a.rail.max - b.rail.max);
    for (let index = 1; index < entries.length; index += 1) {
      const prev = entries[index - 1]!;
      const curr = entries[index]!;
      if (prev.rail.max >= curr.rail.min) {
        return `Attachment footprints overlap on rail at slots "${prev.slotId}" and "${curr.slotId}"`;
      }
    }
  }
  return undefined;
};

const pairCertificationReason = (
  model: ModelDef | undefined,
  fitted: readonly FittedAttachment[],
): string | undefined => {
  for (let index = 0; index < fitted.length; index += 1) {
    const current = fitted[index]!;
    for (let next = index + 1; next < fitted.length; next += 1) {
      const other = fitted[next]!;
      if (current.isDefault && other.isDefault) {
        continue;
      }
      if (
        !compatibilityPairCertifies(model, [current.slotId, current.attachmentId], [other.slotId, other.attachmentId])
      ) {
        return `The gun authoring tool does not certify the combined attachment fit at slots "${current.slotId}" and "${other.slotId}"`;
      }
    }
  }
  return undefined;
};

export const attachmentSlotsReason = (
  registry: Registry,
  model: ModelDef | undefined,
  slots: Readonly<Record<string, { readonly type: string } | undefined>>,
): string | undefined => {
  const fitted: FittedAttachment[] = [];
  let hasNonDefault = false;
  for (const [slotId, child] of Object.entries(slots)) {
    if (!child || RESERVED_ITEM_SLOTS.has(slotId)) {
      continue;
    }
    const result = fittedAttachmentFor(registry, model, slotId, child);
    if (typeof result === 'string') {
      return result;
    }
    hasNonDefault ||= !result.isDefault;
    fitted.push(result);
  }
  return railOverlapReason(fitted) ?? (hasNonDefault ? pairCertificationReason(model, fitted) : undefined);
};

const consumableSlotReason = (
  registry: Registry,
  deviceType: string,
  slots: Readonly<Record<string, { readonly type: string } | undefined>>,
): string | undefined => {
  const fitted = slots[CONSUMABLE_SLOT];
  if (!fitted) {
    return undefined;
  }
  if (!registry.items.get(deviceType)?.consumableSlot) {
    return 'Only a device with a consumable slot takes a consumable';
  }
  return consumableFits(registry, deviceType, fitted.type)
    ? undefined
    : 'The device takes only a consumable it accepts';
};

const slingSlotReason = (
  registry: Registry,
  definition: ItemDef | undefined,
  slots: Readonly<Record<string, { readonly type: string } | undefined>>,
): string | undefined => {
  const sling = slots[SLING_SLOT];
  if (!sling) {
    return undefined;
  }
  if (!isLongGun(definition)) {
    return 'Only a long gun takes a sling';
  }
  return registry.items.get(sling.type)?.sling ? undefined : 'Only a sling fits the sling mount';
};

const lightMountSlotReason = (
  registry: Registry,
  definition: ItemDef | undefined,
  slots: Readonly<Record<string, { readonly type: string } | undefined>>,
): string | undefined => {
  const mount = slots[LIGHT_MOUNT_SLOT];
  if (!mount) {
    return undefined;
  }
  const site = isLongGun(definition) ? definition?.lightMountSite : undefined;
  if (!site) {
    return "I can't fit a light to this gun";
  }
  return registry.items.get(mount.type)?.lightMount?.kind === site.kind
    ? undefined
    : "I can't fit this light mount to this gun";
};

/** Whether instances of `type` carry a `slots` dictionary (`slotsReason` and `ItemFactory` share this rule). */
export const itemHasFittedSlots = (registry: Registry, type: string): boolean => {
  const definition = registry.items.get(type);
  const model = definition?.model === undefined ? undefined : registry.models.get(definition.model);
  return (
    magazineWellCalibre(registry, type) !== undefined ||
    definition?.consumableSlot !== undefined ||
    (model?.gun?.attachmentSlots?.length ?? 0) > 0 ||
    isLongGun(definition)
  );
};

/** Why `slots` can't be fitted to this item, or undefined when they can. */
export const slotsReason = (
  registry: Registry,
  type: string,
  slots: Readonly<Record<string, { readonly type: string } | undefined>> | undefined,
): string | undefined => {
  const definition = registry.items.get(type);
  const model = definition?.model === undefined ? undefined : registry.models.get(definition.model);
  const magazineCalibre = magazineWellCalibre(registry, type);
  if (!itemHasFittedSlots(registry, type)) {
    return slots === undefined ? undefined : 'This item has no fitted-item slots';
  }
  if (slots === undefined) {
    return 'An item with fitted-item slots needs its slots';
  }
  if (magazineCalibre !== undefined && slots.magazine && !magazineFits(registry, type, slots.magazine.type)) {
    return 'The fitted magazine does not fit this firearm';
  }
  if (slots.magazine && magazineCalibre === undefined) {
    return 'Only a magazine-fed firearm has a magazine slot';
  }
  return (
    consumableSlotReason(registry, type, slots) ??
    slingSlotReason(registry, definition, slots) ??
    lightMountSlotReason(registry, definition, slots) ??
    attachmentSlotsReason(registry, model, slots)
  );
};

/** Why `cartridges` can't be this magazine's contents, or undefined when they can. */
export const magazineContentsReason = (
  registry: Registry,
  type: string,
  cartridges: readonly string[] | undefined,
): string | undefined => {
  const spec = magazineSpec(registry, type);
  if (!spec) {
    return cartridges === undefined ? undefined : 'Only a magazine holds cartridges';
  }
  if (cartridges === undefined) {
    return 'A magazine needs its cartridge list';
  }
  if (cartridges.length > spec.capacity) {
    return 'Magazine holds more than its capacity';
  }
  return cartridges.every((round) => registry.items.get(round)?.ammo?.calibre === spec.calibre)
    ? undefined
    : 'Magazine holds a cartridge of another calibre';
};
