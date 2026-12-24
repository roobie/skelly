// Dynamic attachment admission uses only the gun authoring tool's certificates and exported rail-notch footprints.
// The sling mount and the light mount on a rail-less long gun are the exceptions: deadvox owns them, because the gun
// authoring tool exports no sling (`packages/deadvox/DESIGN.md`, "Shoulder and sling") and no strap-on light site.
import { compareCodeUnits } from './codeUnitOrder.ts';
import type { ItemDef, ModelDef, Registry } from './content.ts';
import type { Item } from './items.ts';

export type AttachmentChoice = readonly [slotId: string, attachmentId: string];

export const SLING_SLOT = 'sling';

/** A two-handed firearm: the guns a sling can carry on the shoulder. */
export const isLongGun = (def: ItemDef | undefined): boolean => Boolean(def?.firearm && def.twoHanded);

export const LIGHT_MOUNT_SLOT = 'light-mount';

/** The firearm's attachment slots: its exported mounts, then the sling and light mounts a long gun has. */
export const firearmSlotIds = (registry: Registry, def: ItemDef): string[] => {
  const model = def.model === undefined ? undefined : registry.models.get(def.model);
  return [
    ...(model?.gun?.attachmentSlots?.map(({ id }) => id) ?? []),
    ...(isLongGun(def) ? [SLING_SLOT] : []),
    ...(isLongGun(def) && def.lightMountSite ? [LIGHT_MOUNT_SLOT] : []),
  ];
};

export const slingFitted = (item: { readonly slots?: Readonly<Record<string, unknown>> | undefined }): boolean =>
  item.slots?.[SLING_SLOT] !== undefined;

const compareChoice = (a: AttachmentChoice, b: AttachmentChoice): number =>
  compareCodeUnits(a[0], b[0]) || compareCodeUnits(a[1], b[1]);

const canonicalPair = (a: AttachmentChoice, b: AttachmentChoice): readonly [AttachmentChoice, AttachmentChoice] =>
  compareChoice(a, b) <= 0 ? [a, b] : [b, a];

const compatibilityPairKey = (a: AttachmentChoice, b: AttachmentChoice): string => JSON.stringify(canonicalPair(a, b));

const compatibilityPairIndexes = new WeakMap<ModelDef, ReadonlySet<string>>();

const compatibilityPairIndexFor = (model: ModelDef): ReadonlySet<string> => {
  const cached = compatibilityPairIndexes.get(model);
  if (cached) {
    return cached;
  }
  const index = new Set((model.gun?.compatibilityPairs ?? []).map(([a, b]) => compatibilityPairKey(a, b)));
  compatibilityPairIndexes.set(model, index);
  return index;
};

export const attachmentIdFor = (registry: Registry, item: Item): string | undefined => {
  const modelId = registry.items.get(item.type)?.model;
  return modelId === undefined ? undefined : registry.models.get(modelId)?.gun?.attachment?.id;
};

/** Whether the exported model certifies these two installed attachment choices together. */
export const compatibilityPairCertifies = (
  model: ModelDef | undefined,
  a: AttachmentChoice,
  b: AttachmentChoice,
): boolean => {
  if (!model) {
    return false;
  }
  return compatibilityPairIndexFor(model).has(compatibilityPairKey(a, b));
};

export const isExportedSingleFit = (
  model: ModelDef | undefined,
  slotId: string,
  attachmentId: string | undefined,
): boolean => Boolean(attachmentId && model?.gun?.compatibility?.[slotId]?.includes(attachmentId));

type ModelAttachmentSlot = NonNullable<NonNullable<ModelDef['gun']>['attachmentSlots']>[number];

interface ModelAttachmentIndex {
  readonly slotsById: ReadonlyMap<string, ModelAttachmentSlot>;
  readonly defaultsBySlot: ReadonlyMap<string, ReadonlySet<string>>;
  readonly notchesByRail: ReadonlyMap<string, ReadonlySet<number>>;
}

const modelAttachmentIndexes = new WeakMap<ModelDef, ModelAttachmentIndex>();

const modelAttachmentIndexFor = (model: ModelDef): ModelAttachmentIndex => {
  const cached = modelAttachmentIndexes.get(model);
  if (cached) {
    return cached;
  }
  const slotsById = new Map<string, ModelAttachmentSlot>();
  const notchesByRail = new Map<string, Set<number>>();
  for (const slot of model.gun?.attachmentSlots ?? []) {
    if (!slotsById.has(slot.id)) {
      slotsById.set(slot.id, slot);
    }
    if (slot.railId !== undefined && slot.notchIndex !== undefined) {
      let notches = notchesByRail.get(slot.railId);
      if (!notches) {
        notches = new Set();
        notchesByRail.set(slot.railId, notches);
      }
      notches.add(slot.notchIndex);
    }
  }
  const defaultsBySlot = new Map<string, Set<string>>();
  for (const attachment of model.gun?.attachments ?? []) {
    let ids = defaultsBySlot.get(attachment.mountedAt);
    if (!ids) {
      ids = new Set();
      defaultsBySlot.set(attachment.mountedAt, ids);
    }
    ids.add(attachment.id);
  }
  const index: ModelAttachmentIndex = { slotsById, defaultsBySlot, notchesByRail };
  modelAttachmentIndexes.set(model, index);
  return index;
};

export const attachmentSlotById = (model: ModelDef | undefined, slotId: string): ModelAttachmentSlot | undefined =>
  model ? modelAttachmentIndexFor(model).slotsById.get(slotId) : undefined;

export const isDefaultAttachment = (
  model: ModelDef | undefined,
  slotId: string,
  attachmentId: string | undefined,
): boolean =>
  Boolean(model && attachmentId && modelAttachmentIndexFor(model).defaultsBySlot.get(slotId)?.has(attachmentId));

export const railFootprint = (
  registry: Registry,
  firearmModel: ModelDef | undefined,
  slotId: string,
  child: Item,
): { railId: string; min: number; max: number } | undefined => {
  const slot = attachmentSlotById(firearmModel, slotId);
  const attachmentModelId = registry.items.get(child.type)?.model;
  const attachment =
    attachmentModelId === undefined ? undefined : registry.models.get(attachmentModelId)?.gun?.attachment;
  const span = attachment?.properties.railSpanNotches;
  if (!(slot?.railId && slot.notchIndex !== undefined && span)) {
    return undefined;
  }
  const { notchIndex } = slot;
  const { minOffset, maxOffset } = span;
  if (!(Number.isSafeInteger(notchIndex) && Number.isSafeInteger(minOffset) && Number.isSafeInteger(maxOffset))) {
    return undefined;
  }
  const min = notchIndex + minOffset;
  const max = notchIndex + maxOffset;
  if (!(Number.isSafeInteger(min) && Number.isSafeInteger(max) && min <= max && Number.isSafeInteger(max - min))) {
    return undefined;
  }
  return { railId: slot.railId, min, max };
};

/** A rail footprint is valid only when all exported notch cells exist on that rail. */
export const footprintFitsRail = (
  firearmModel: ModelDef | undefined,
  footprint: { railId: string; min: number; max: number },
): boolean => {
  const { min, max } = footprint;
  if (!(Number.isSafeInteger(min) && Number.isSafeInteger(max) && min <= max && Number.isSafeInteger(max - min))) {
    return false;
  }
  const notches = firearmModel ? modelAttachmentIndexFor(firearmModel).notchesByRail.get(footprint.railId) : undefined;
  if (!notches) {
    return false;
  }
  const spanMinusOne = max - min;
  // Pigeonhole check bounds iteration to `notches.size` and avoids unsafe endpoint increments at `MAX_SAFE_INTEGER`.
  if (spanMinusOne >= notches.size) {
    return false;
  }
  for (let offset = 0; offset <= spanMinusOne; offset += 1) {
    if (!notches.has(min + offset)) {
      return false;
    }
  }
  return true;
};
