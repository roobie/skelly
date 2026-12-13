import type { Vec3 } from './coords.ts';
import type { EntityId } from './entities.ts';
import type { Inventory } from './inventory.ts';
import { defOf } from './items.ts';
import { Rng } from './random.ts';
import type { BodyTuningDef } from './schema.ts';
import { sharpGroundProtection } from './wear.ts';

export const sharpGroundAt = (inventory: Inventory, cell: Vec3): boolean =>
  inventory.pileAt(cell)?.items.some(({ item }) => defOf(inventory.registry, item.type).groundHazard === 'sharp') ??
  false;

export const sharpGroundContact = ({
  inventory,
  tuning,
  cell,
  seed,
  entry,
  actor,
  crunch,
}: {
  inventory: Inventory;
  tuning: BodyTuningDef;
  cell: Vec3;
  seed: number;
  entry: number;
  actor: EntityId | undefined;
  crunch: (position: Vec3) => void;
}): number | undefined => {
  if (!sharpGroundAt(inventory, cell)) {
    return undefined;
  }
  const [x, y, z] = cell;
  crunch([x + 0.5, y, z + 0.5]);
  const rng = Rng.stream(seed, `sharp:${entry}:${actor ?? 'player'}:${cell.join(',')}`);
  const protection = actor === undefined ? sharpGroundProtection(inventory, tuning) : 0;
  return rng.chance(tuning.sharpGround.chance * (1 - protection)) ? rng.next() : undefined;
};
