// Definition-level primary item action classification shared between runtime hand dispatch and static validation.

import type { ItemDef, Registry } from './content.ts';
import { defOf } from './items.ts';
import { magazineSpec } from './magazine.ts';
import { isReadableItem } from './options.ts';

export type PrimaryItemAction =
  | 'cast'
  | 'melee'
  | 'light'
  | 'ignite'
  | 'firearm'
  | 'key'
  | 'bar'
  | 'cable'
  | 'remote'
  | 'unpack'
  | 'open-can'
  | 'sharpen'
  | 'continue-work'
  | 'pin'
  | 'read'
  | 'use'
  | 'magazine'
  | 'none';

interface CapabilityDispatch {
  readonly kind: Exclude<PrimaryItemAction, 'none'>;
  readonly supports: (definition: ItemDef) => boolean;
}

/** Add a new action capability here when its item data enters the content schema. */
const CAPABILITY_DISPATCH: readonly CapabilityDispatch[] = [
  // First, because content makes an item a focus to cast with it, even one that could also strike or light.
  { kind: 'cast', supports: (definition) => definition.casting !== undefined },
  { kind: 'melee', supports: (definition) => definition.weapon?.melee !== undefined },
  { kind: 'sharpen', supports: (definition) => definition.tool?.qualities.sharpening !== undefined },
  { kind: 'ignite', supports: (definition) => definition.igniter !== undefined },
  { kind: 'light', supports: (definition) => definition.light !== undefined },
  { kind: 'firearm', supports: (definition) => definition.firearm !== undefined },
  { kind: 'key', supports: (definition) => definition.key !== undefined },
  { kind: 'bar', supports: (definition) => definition.doorBar !== undefined },
  { kind: 'cable', supports: (definition) => definition.cable !== undefined },
  { kind: 'remote', supports: (definition) => definition.remote !== undefined },
  { kind: 'unpack', supports: (definition) => definition.unpack !== undefined },
  { kind: 'pin', supports: (definition) => definition.explosive !== undefined },
  { kind: 'read', supports: isReadableItem },
  {
    kind: 'use',
    supports: (definition) =>
      definition.serving !== undefined ||
      definition.food !== undefined ||
      definition.analgesic !== undefined ||
      definition.category === 'medical' ||
      definition.treatment !== undefined ||
      definition.consumable !== undefined,
  },
];

export const primaryActionForDefinition = (definition: ItemDef): PrimaryItemAction =>
  CAPABILITY_DISPATCH.find(({ supports }) => supports(definition))?.kind ?? 'none';

/**
 * The item type's own primary action before hand pairing or condition checks; preserves magazine precedence over
 * `CAPABILITY_DISPATCH` because magazine capacity lives in the item's model.
 */
export const primaryActionForItemType = (registry: Registry, itemType: string): PrimaryItemAction =>
  magazineSpec(registry, itemType) ? 'magazine' : primaryActionForDefinition(defOf(registry, itemType));
