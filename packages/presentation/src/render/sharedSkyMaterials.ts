import type { Material } from 'three';
import { skyAnchoredCopy } from './skyAnchor.ts';

/** One user's hold on a shared copy, which it gives up by calling `dispose`, once. */
export interface SharedCopy {
  readonly material: Material;
  readonly dispose: () => void;
}

/**
 * One `skyAnchoredCopy` per look, shared by all that draw it and freed with the last of them. A copy per user costs a
 * material change at every draw.
 */
export class SharedSkyMaterials {
  private readonly shared = new Map<string, { readonly material: Material; users: number }>();

  /** The copy for `look`, made from `source` if no one holds one. */
  take(look: string, source: Material): SharedCopy {
    const entry = this.shared.get(look) ?? { material: skyAnchoredCopy(source), users: 0 };
    this.shared.set(look, entry);
    entry.users += 1;
    return {
      material: entry.material,
      dispose: () => {
        entry.users -= 1;
        if (entry.users === 0) {
          this.shared.delete(look);
          entry.material.dispose();
        }
      },
    };
  }
}
