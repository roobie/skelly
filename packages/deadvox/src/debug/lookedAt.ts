// "What am I looking at": names the block or furniture under the crosshair for the debug
// readout, so colours and materials can be talked about by id.

import type { Registry } from '@skelly/engine/content';
import { crosshairTarget } from '@skelly/engine/sim';
import type { BlockEntities, BlockEntity, RayAt, TerrainRead, Vec3 } from '@skelly/engine/world';

/** Metres: how far the readout looks. */
const LOOK_REACH = 16;

export interface LookedAtWorld {
  world: Pick<TerrainRead, 'getBlock' | 'renderOnly'>;
  registry: Pick<Registry, 'blocks'>;
  entities: BlockEntities;
  /** Blocks and furniture that stop movement. */
  isSolid: RayAt;
  smokeClear?: (origin: Vec3, target: Vec3) => boolean;
  /** Metres per block. */
  blockSize: number;
}

/** " · door (open)", " · container", or nothing for plain furniture. */
const furnitureKind = (entity: BlockEntity, isDoor: boolean): string => {
  if (isDoor) {
    return ` · door (${entity.open ? 'open' : 'closed'})`;
  }
  return entity.pockets ? ' · container' : '';
};

/**
 * One line naming what a ray from `eye` along the unit vector `dir` (both in blocks) meets
 * within `LOOK_REACH`, or '' for nothing. Furniture and doors are found by the same pick F uses.
 * Block coordinates are in blocks; distances are in metres.
 */
export const describeLookedAt = (
  { world, registry, entities, isSolid, blockSize, smokeClear }: LookedAtWorld,
  eye: Vec3,
  dir: Vec3,
): string => {
  const target = crosshairTarget({ world, registry, entities, isSolid, blockSize }, eye, dir, LOOK_REACH / blockSize);
  if (target && smokeClear && !smokeClear(eye, eye.map((v, axis) => v + dir[axis]! * target.distanceBlocks) as Vec3)) {
    return '';
  }
  if (target?.entity) {
    const def = entities.defOf(target.entity);
    const massKg = entities.massKg(target.entity);
    const mass = massKg === undefined ? '' : ` · ${massKg.toFixed(1)} kg`;
    return `${def.id} · ${def.name}${furnitureKind(target.entity, def.door !== undefined)}${mass} · block ${target.entity.pos.join(',')} · ${target.distanceMetres.toFixed(1)} m`;
  }
  const blockId = target?.block && world.getBlock(...target.block);
  const block = typeof blockId === 'number' ? registry.blocks[blockId] : undefined;
  if (!(target?.block && block) || block.id === 'air') {
    return '';
  }
  return `${block.id} · ${block.name} · ${block.color} · block ${target.block.join(',')} · ${target.distanceMetres.toFixed(1)} m`;
};
