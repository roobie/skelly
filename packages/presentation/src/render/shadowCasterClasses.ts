import type { Object3D } from 'three';

/** Diagnostic categories describe renderer ownership, not content IDs or tuning. */
export const SUN_CASTER_CLASSES = {
  chunks: 'chunks',
  crowds: 'crowds',
  leaves: 'door and window leaves',
  figures: 'figures',
  vehicles: 'vehicles',
  heldModels: 'held models',
  other: 'other',
} as const;
export type SunCasterClass = keyof typeof SUN_CASTER_CLASSES;

const classes = new WeakMap<Object3D, SunCasterClass>();

export const setShadowCasterClass = (root: Object3D, kind: SunCasterClass): void => {
  classes.set(root, kind);
};

/** The nearest owner wins, so a figure's held models are distinct from its body. */
export const shadowCasterClass = (caster: Object3D): SunCasterClass => {
  for (let owner: Object3D | null = caster; owner; owner = owner.parent) {
    const kind = classes.get(owner);
    if (kind) {
      return kind;
    }
  }
  return 'other';
};
