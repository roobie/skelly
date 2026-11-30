import { boxIntersectsBody } from './blockEntities.ts';
import type { CanonicalTerrain } from './canonicalTerrain.ts';
import { claimed } from './capabilities.ts';
import type { createColumnSupply } from './columnSupply.ts';
import type { RecipeDef } from './content.ts';
import { CHUNK, type Vec3 } from './coords.ts';
import { coreMessage } from './coreText.ts';
import type { Inventory } from './inventory.ts';
import type { Item } from './items.ts';
import { rotatedSize, rotationOf } from './orientation.ts';
import type { Body } from './physics.ts';
import type { ColumnSource } from './site.ts';
import { createSupport, terrainSupportView } from './structureSupport.ts';
import { type PlacementBox, placementCells, validWorldDestination, type WorldDestination } from './worldDestination.ts';

export interface WorldPlacement {
  run: (recipe: RecipeDef, aim: Vec3, axis: 'x' | 'z') => WorldDestination;
  refusal: (recipe: RecipeDef, destination: WorldDestination, work?: Item) => string | undefined;
  place: (recipe: RecipeDef, destination: WorldDestination, work: Item) => string | undefined;
}

type SiteDestination = Exclude<WorldDestination, { kind: 'opening' }>;
type OpeningDestination = Extract<WorldDestination, { kind: 'opening' }>;

const blockForDestination = (recipe: RecipeDef, destination: SiteDestination): string | undefined => {
  if (!('block' in recipe.result)) {
    return undefined;
  }
  if (!recipe.facingBlocks || destination.kind !== 'run') {
    return recipe.result.block;
  }
  return recipe.facingBlocks[destination.axis];
};

const boxOf = (inventory: Inventory, recipe: RecipeDef, destination: SiteDestination): PlacementBox => {
  let size: Vec3 = [1, 1, 1];
  if ('entity' in recipe.result && destination.kind === 'entity') {
    size = rotatedSize(inventory.registry.furniture.get(recipe.result.entity)!.size, rotationOf(destination));
  } else if (destination.kind === 'run') {
    size[destination.axis === 'x' ? 0 : 2] = destination.length;
  }
  return { pos: [...destination.pos], size };
};

/** Other unfinished world work whose destination is taken by `taken`, so two jobs can't claim one site or opening. */
const reservedByWork = (
  inventory: Inventory,
  taken: (destination: WorldDestination, recipe: RecipeDef) => boolean,
  work?: Item,
): boolean => {
  for (const { item } of inventory.items()) {
    const other = item.work;
    if (
      item.uid !== work?.uid &&
      other?.kind === 'craft' &&
      other.destination &&
      taken(other.destination, inventory.registry.recipes.get(other.recipe)!)
    ) {
      return true;
    }
  }
  return false;
};

const cellsTaken = (inventory: Inventory, cells: readonly Vec3[]) => {
  const keys = new Set(cells.map((cell) => cell.join(',')));
  return (destination: WorldDestination, recipe: RecipeDef): boolean =>
    destination.kind !== 'opening' &&
    [...placementCells(boxOf(inventory, recipe, destination))].some((cell) => keys.has(cell.join(',')));
};

/** A cover goes on a standing door or window it fits, within reach, that no other job holds. */
const openingRefusal = (
  inventory: Inventory,
  type: string,
  destination: OpeningDestination,
  work: Item | undefined,
): string | undefined => {
  const { entities, registry } = inventory;
  const opening = entities.byUid(destination.uid);
  if (!(opening && entities.stands(opening))) {
    return coreMessage(registry, 'placementTargetRequired');
  }
  const refusal = entities.boardingRefusal(opening, type);
  if (refusal) {
    return refusal;
  }
  if (![...placementCells(opening)].some((cell) => inventory.canReachCell(cell))) {
    return coreMessage(registry, 'outOfReach');
  }
  const { reserved } = claimed(registry.ui, 'interface')!.furnitureMoveMessages;
  if (entities.useRefusal(opening)) {
    return reserved;
  }
  const same = (other: WorldDestination) => other.kind === 'opening' && other.uid === destination.uid;
  return reservedByWork(inventory, same, work) ? reserved : undefined;
};

/** Boards across a window close it to bodies, so none may stand in its opening; a curtain stops no body. */
const occupiedWindow = (inventory: Inventory, type: string, uid: number, bodies: Iterable<Body>): boolean => {
  const opening = inventory.entities.byUid(uid)!;
  return (
    opening.window !== undefined &&
    !inventory.registry.boardings.get(type)!.curtain &&
    [...bodies].some((body) => inventory.entities.bodyIntersects(opening, body))
  );
};

export const createWorldPlacement = ({
  inventory,
  terrain,
  bodies,
  supply,
  occupied,
  onTerrainEdited,
}: {
  inventory: Inventory;
  terrain: CanonicalTerrain;
  bodies: () => Iterable<Body>;
  occupied?: (cell: Vec3) => boolean;
  /** The renderer remeshes the chunks returned by a published block placement. */
  onTerrainEdited?: (chunks: Vec3[]) => void;
  supply?: { owner: ReturnType<typeof createColumnSupply>; source: ColumnSource };
}): WorldPlacement => {
  const noRoom = () => claimed(inventory.registry.ui, 'interface')!.furnitureMoveMessages.noRoom;
  /** A block may go only where it would be held; furniture never holds terrain, so pieces don't count. */
  const supportRefusal = (cells: readonly Vec3[], block: number): string | undefined => {
    const view = terrainSupportView(terrain, { cells, block });
    const support = createSupport(inventory.registry, view);
    if (cells.every((cell) => support.holds(cell))) {
      return undefined;
    }
    const def = inventory.registry.blocks[block]!;
    const path = def.loadPath;
    if (path?.kind !== 'beam') {
      return coreMessage(inventory.registry, 'placementUnsupported');
    }
    const reach = Math.floor((path.span ?? inventory.registry.blockMaterials.get(def.material)!.span) / view.blockSize);
    let { length } = cells;
    const index = path.axis === 'x' ? 0 : 2;
    const unanchoredBeam = (cell: Vec3): boolean => {
      const neighbour = inventory.registry.blocks[view.block(...cell)]?.loadPath;
      return (
        !(view.natural(...cell) || support.holds([cell[0], cell[1] - 1, cell[2]])) &&
        neighbour?.kind === 'beam' &&
        neighbour.axis === path.axis
      );
    };
    const extend = (end: Vec3, side: number): void => {
      for (let distance = 1; length <= reach; distance++) {
        const cell: Vec3 = [...end];
        cell[index] += distance * side;
        if (!unanchoredBeam(cell)) {
          break;
        }
        length += 1;
      }
    };
    extend(cells[0]!, -1);
    extend(cells.at(-1)!, 1);
    return coreMessage(inventory.registry, length > reach ? 'beamTooLong' : 'beamUnsupported');
  };
  const span = (recipe: RecipeDef, axis: 'x' | 'z'): number => {
    const block = inventory.registry.blocks[inventory.registry.blockIds.get(recipe.facingBlocks![axis])!]!;
    return Math.floor(
      ((block.loadPath?.kind === 'beam' ? block.loadPath.span : undefined) ??
        inventory.registry.blockMaterials.get(block.material)!.span ??
        0) / terrain.terrain.scale.blockSize,
    );
  };
  const run = (recipe: RecipeDef, aim: Vec3, axis: 'x' | 'z'): WorldDestination => {
    const index = axis === 'x' ? 0 : 2;
    const pos: Vec3 = [...aim];
    const reach = span(recipe, axis);
    let length = 1;
    for (const side of [-1, 1]) {
      for (let distance = 1; length <= reach; distance++) {
        const cell: Vec3 = [...aim];
        cell[index] += side * distance;
        if (terrain.getBlock(...cell) !== 0) {
          break;
        }
        length += 1;
        if (side === -1) {
          pos[index] = cell[index];
        }
      }
    }
    return { kind: 'run', pos, axis, length };
  };
  const fitsSpan = (recipe: RecipeDef, destination: SiteDestination): boolean =>
    destination.kind !== 'run' || destination.length <= span(recipe, destination.axis);
  const runRefusal = (destination: SiteDestination): string | undefined => {
    if (destination.kind !== 'run') {
      return undefined;
    }
    const index = destination.axis === 'x' ? 0 : 2;
    const before: Vec3 = [...destination.pos];
    const after: Vec3 = [...destination.pos];
    before[index] -= 1;
    after[index] += destination.length;
    return terrain.getBlock(...before) === 0 || terrain.getBlock(...after) === 0
      ? coreMessage(inventory.registry, 'beamUnsupported')
      : undefined;
  };
  const inspect = (recipe: RecipeDef, destination: SiteDestination, work?: Item) => {
    if (!fitsSpan(recipe, destination)) {
      return { refusal: coreMessage(inventory.registry, 'beamTooLong') };
    }
    const box = boxOf(inventory, recipe, destination);
    if (box.pos.some((value, axis) => !Number.isSafeInteger(Math.ceil(value + box.size[axis]!)))) {
      return { refusal: noRoom() };
    }
    const cells = [...placementCells(box)];
    if (!cells.every((cell) => inventory.canReachCell(cell))) {
      return { refusal: coreMessage(inventory.registry, 'outOfReach') };
    }
    const min = terrain.terrain.scale.minCy * CHUNK;
    const max = (terrain.terrain.scale.maxCy + 1) * CHUNK;
    if (cells.some(([, y]) => y < min || y >= max)) {
      return { refusal: noRoom() };
    }
    // A query sees unarrived authored stock without allocating live owners or pinning columns.
    const projection = supply?.owner.project(supply.source);
    projection?.read({
      x0: Math.floor(box.pos[0]),
      x1: Math.ceil(box.pos[0] + box.size[0]),
      z0: Math.floor(box.pos[2]),
      z1: Math.ceil(box.pos[2] + box.size[2]),
    });
    const view = projection?.inventory ?? inventory;
    if (
      cells.some(
        ([x, y, z]) =>
          terrain.getBlock(x, y, z) !== 0 ||
          occupied?.([x, y, z]) ||
          view.entities.at(x, y, z) !== undefined ||
          (view.pileAt([x, y, z])?.items.length ?? 0) > 0,
      )
    ) {
      return { refusal: noRoom() };
    }
    if (reservedByWork(inventory, cellsTaken(inventory, cells), work)) {
      return { refusal: noRoom() };
    }
    if ([...bodies()].some((body) => cells.some((cell) => boxIntersectsBody(cell, [1, 1, 1], body)))) {
      return { refusal: noRoom() };
    }
    return { box, cells, projection };
  };
  /** Room comes first, so a taken cell reads as taken rather than as unsupported. */
  const admit = (recipe: RecipeDef, destination: SiteDestination, work?: Item) => {
    const admission = inspect(recipe, destination, work);
    if (admission.refusal || !('block' in recipe.result)) {
      return admission;
    }
    const block = blockForDestination(recipe, destination)!;
    const reason = runRefusal(destination) ?? supportRefusal(admission.cells!, inventory.registry.blockIds.get(block)!);
    return reason ? { refusal: reason } : admission;
  };
  const refusal = (recipe: RecipeDef, destination: WorldDestination, work?: Item): string | undefined => {
    if (!validWorldDestination(destination, recipe)) {
      return coreMessage(inventory.registry, 'placementTargetRequired');
    }
    if (destination.kind === 'opening') {
      if (!('boarding' in recipe.result)) {
        return coreMessage(inventory.registry, 'placementTargetRequired');
      }
      const { boarding } = recipe.result;
      return (
        openingRefusal(inventory, boarding, destination, work) ??
        (occupiedWindow(inventory, boarding, destination.uid, bodies())
          ? coreMessage(inventory.registry, 'windowOccupied')
          : undefined)
      );
    }
    return admit(recipe, destination, work).refusal;
  };
  /** Publishes an admitted block or piece; its cells are already ensured. */
  const build = (recipe: RecipeDef, destination: SiteDestination, box: PlacementBox): void => {
    if ('block' in recipe.result) {
      const edited: Vec3[] = [];
      for (const cell of placementCells(box)) {
        edited.push(
          ...terrain.world.setBlock(
            ...cell,
            inventory.registry.blockIds.get(blockForDestination(recipe, destination)!)!,
          ),
        );
        terrain.world.support.markPlaced(cell);
      }
      onTerrainEdited?.(edited);
    } else if ('entity' in recipe.result && destination.kind === 'entity') {
      const entity = inventory.entities.add({
        type: recipe.result.entity,
        pos: [...destination.pos],
        size: box.size,
        facing: destination.facing,
      });
      if (!entity) {
        throw new Error('Admitted placement failed to acquire its origin');
      }
      entity.searched = true;
    }
  };
  const board = (recipe: RecipeDef, destination: OpeningDestination, work: Item): string | undefined => {
    const reason = refusal(recipe, destination, work);
    if (reason || !('boarding' in recipe.result)) {
      return reason ?? coreMessage(inventory.registry, 'placementTargetRequired');
    }
    const opening = inventory.entities.byUid(destination.uid)!;
    return inventory.entities.board(opening, destination.side, recipe.result.boarding);
  };
  return {
    run,
    refusal,
    place: (recipe, destination, work): string | undefined => {
      if (destination.kind === 'opening') {
        return board(recipe, destination, work);
      }
      if (!validWorldDestination(destination, recipe)) {
        return coreMessage(inventory.registry, 'placementTargetRequired');
      }
      const admission = admit(recipe, destination, work);
      if (admission.refusal || !admission.box) {
        return admission.refusal;
      }
      admission.projection?.publish(admission.projection.revision, (cx, cz) => terrain.ensureColumn(cx, cz));
      for (const cell of admission.cells) {
        terrain.ensureCell(...cell);
      }
      build(recipe, destination, admission.box);
      return undefined;
    },
  };
};
