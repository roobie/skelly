// The world's side of digging a deposit: whether the cell is still the ground it made, whether it may be dug, and
// digging it.

import type { CanonicalTerrain } from './canonicalTerrain.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { coreRefusal } from './coreText.ts';
import type { Digging } from './digging.ts';
import type { DisassemblyOutput } from './disassembly.ts';
import {
  type ProtectedRefusal,
  type ProtectedRemoval,
  removeProtected,
  reviewProtectedRemoval,
} from './terrainStrike.ts';

const REMOVAL_KEYS = {
  holding: 'digHolding',
  body: 'digBodyInWay',
  vehicle: 'digVehicleInWay',
  noRoom: 'digNoRoom',
} as const satisfies Record<ProtectedRefusal, string>;

export const worldDigging = (
  registry: Registry,
  context: () => Parameters<typeof removeProtected>[0] & { readonly terrain: CanonicalTerrain },
  edited: (cells: Vec3[]) => void,
): Digging => {
  const depositAt: Digging['depositAt'] = (cell) => {
    const block = registry.blocks[context().terrain.getBlock(...cell)];
    return block?.dig ? block.id : undefined;
  };
  const identify: Digging['identify'] = (cell) => {
    const { terrain } = context();
    const block = depositAt(cell);
    if (block === undefined) {
      return coreRefusal(registry, 'digNotGround');
    }
    // Any change ever made to the cell ends the deposit, even one that put the same block back; a placed block and a
    // stamped one were never the ground.
    if (
      terrain.world.rubble.get(cell) !== undefined ||
      terrain.world.support.isPlaced(cell) ||
      terrain.getBlock(...cell) !== terrain.naturalBlock(...cell)
    ) {
      return coreRefusal(registry, 'digChanged');
    }
    return terrain.world.fire.has(cell) ? coreRefusal(registry, 'digBurning') : { block };
  };
  const removal = (cell: Readonly<Vec3>, outputs: readonly DisassemblyOutput[]): ProtectedRemoval => ({
    cells: [[...cell]],
    drop: { pos: [...cell], yields: outputs },
    effect: 'dig',
  });
  return {
    depositAt,
    identify,
    obstruction: (cell, outputs) => {
      const refused = reviewProtectedRemoval(context(), removal(cell, outputs));
      return refused && coreRefusal(registry, REMOVAL_KEYS[refused]);
    },
    dig: (cell, outputs) => {
      const result = removeProtected(context(), removal(cell, outputs));
      if ('edited' in result) {
        edited(result.edited);
      }
      return 'refusal' in result ? coreRefusal(registry, REMOVAL_KEYS[result.refusal]) : undefined;
    },
  };
};
