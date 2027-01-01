// The world's side of felling a tree: whether it stands, whether it may come down, and taking it down.

import type { CanonicalTerrain } from './canonicalTerrain.ts';
import type { FellTarget } from './cellWork.ts';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import { coreRefusal, type Refusal } from './coreText.ts';
import type { DisassemblyOutput } from './disassembly.ts';
import type { Felling } from './felling.ts';
import {
  type ProtectedRefusal,
  type ProtectedRemoval,
  removeProtected,
  reviewProtectedRemoval,
} from './terrainStrike.ts';
import { type StandingTree, standingTree, type TreeRefusal } from './treeHarvest.ts';

const TREE_KEYS = {
  notTree: 'fellNotTree',
  unknownExtent: 'treeExtentUnknown',
  tangled: 'treesTangled',
  changed: 'treeChanged',
  burning: 'treeBurning',
} as const satisfies Record<TreeRefusal, string>;

const REMOVAL_KEYS = {
  holding: 'treeHolding',
  body: 'treeBodyInWay',
  vehicle: 'treeVehicleInWay',
  noRoom: 'treeNoRoom',
} as const satisfies Record<ProtectedRefusal, string>;

export const worldFelling = (
  registry: Registry,
  context: () => Parameters<typeof removeProtected>[0] & { readonly terrain: CanonicalTerrain },
  edited: (cells: Vec3[]) => void,
): Felling => {
  const checked = new WeakMap<FellTarget, { version: number; refusal: Refusal | undefined }>();
  const identify: Felling['identify'] = (cell) => {
    const { terrain } = context();
    const tree = standingTree(terrain, registry, cell);
    if ('refusal' in tree) {
      return coreRefusal(registry, TREE_KEYS[tree.refusal]);
    }
    // Any change ever made to the aimed cell ends its part in the tree, even one that put the same block back.
    if (terrain.world.rubble.get(cell) !== undefined) {
      return coreRefusal(registry, 'treeChanged');
    }
    return { tree, block: registry.blocks[terrain.getBlock(...cell)]!.id };
  };
  const standing: Felling['standing'] = (target) => {
    const found = identify(target.cell);
    if (!('tree' in found)) {
      return found;
    }
    const { tree, block } = found;
    const same =
      block === target.block &&
      tree.tree.shape === target.shape &&
      tree.tree.origin.every((value, axis) => value === target.origin[axis]);
    return same ? tree : coreRefusal(registry, 'treeChanged');
  };
  const removal = (tree: StandingTree, outputs: readonly DisassemblyOutput[]): ProtectedRemoval => ({
    cells: tree.cells,
    drop: { pos: [...tree.tree.origin] as Vec3, yields: outputs },
    effect: 'erase',
  });
  return {
    trunkAt: (cell) => {
      const block = registry.blocks[context().terrain.getBlock(...cell)];
      return block?.fell ? block.id : undefined;
    },
    identify,
    standing,
    stillStanding: (target) => {
      const { version } = context().terrain.world;
      const last = checked.get(target);
      if (last?.version === version) {
        return last.refusal;
      }
      const tree = standing(target);
      const refusal = 'tree' in tree ? undefined : tree;
      checked.set(target, { version, refusal });
      return refusal;
    },
    obstruction: (tree, outputs) => {
      const refused = reviewProtectedRemoval(context(), removal(tree, outputs));
      return refused && coreRefusal(registry, REMOVAL_KEYS[refused]);
    },
    fell: (tree, outputs) => {
      const result = removeProtected(context(), removal(tree, outputs));
      if ('edited' in result) {
        edited(result.edited);
      }
      return 'refusal' in result ? coreRefusal(registry, REMOVAL_KEYS[result.refusal]) : undefined;
    },
  };
};
