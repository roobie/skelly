import { boxIntersectsBody } from './blockEntities.ts';
import type { CanonicalTerrain } from './canonicalTerrain.ts';
import type { createColumnSupply } from './columnSupply.ts';
import type { RecipeDef } from './content.ts';
import { CHUNK, type Vec3 } from './coords.ts';
import { coreMessage, coreRefusal, type Refusal } from './coreText.ts';
import type { Inventory } from './inventory.ts';
import type { Item } from './items.ts';
import { decimalText } from './numberText.ts';
import { rotatedSize, rotationOf } from './orientation.ts';
import type { Body } from './physics.ts';
import { reachTuning } from './reach.ts';
import type { ColumnSource } from './site.ts';
import { createSupport, terrainSupportView } from './structureSupport.ts';
import { type PlacementBox, placementCells, validWorldDestination, type WorldDestination } from './worldDestination.ts';

export interface WorldPlacement {
  run: (recipe: RecipeDef, aim: Vec3, axis: 'x' | 'z') => WorldDestination;
  refusal: (recipe: RecipeDef, destination: WorldDestination, work?: Item) => Refusal | undefined;
  place: (recipe: RecipeDef, destination: WorldDestination, work: Item) => Refusal | undefined;
}

type SiteDestination = Exclude<WorldDestination, { kind: 'opening' }>;
type OpeningDestination = Extract<WorldDestination, { kind: 'opening' }>;

const blockForDestination = (recipe: RecipeDef, destination: SiteDestination): string | undefined => {
  if (!('block' in recipe.result)) {
    return undefined;
  }
  return recipe.facingBlocks && destination.kind === 'run'
    ? recipe.facingBlocks[destination.axis]
    : recipe.result.block;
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

/** Other unfinished world work keeps its site, except when that work itself asks. */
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

const reachRefusal = (inventory: Inventory, cells: readonly Vec3[]): Refusal | undefined => {
  if (cells.some((cell) => inventory.canReachCell(cell))) {
    return undefined;
  }
  return {
    ...coreRefusal(inventory.registry, 'outOfReach'),
    cells,
    detail: coreMessage(inventory.registry, 'placementReachDetail', {
      distance: decimalText(Math.min(...cells.map((cell) => inventory.cellDistance(cell)))),
      reach: decimalText(reachTuning(inventory.registry).reachMetres),
    }),
  };
};

/** A cover goes on a standing door or window it fits, within reach, that no other job holds. */
const openingRefusal = (
  inventory: Inventory,
  type: string,
  destination: OpeningDestination,
  work: Item | undefined,
): Refusal | undefined => {
  const { entities, registry } = inventory;
  const opening = entities.byUid(destination.uid);
  if (!(opening && entities.stands(opening))) {
    return coreRefusal(registry, 'placementTargetRequired');
  }
  const refusal = entities.boardingRefusal(opening, type);
  if (refusal) {
    return refusal;
  }
  const cells = [...placementCells(opening)];
  const unreachable = reachRefusal(inventory, cells);
  if (unreachable) {
    return unreachable;
  }
  if (entities.useRefusal(opening, work)) {
    return coreRefusal(registry, 'placementReserved');
  }
  const same = (other: WorldDestination) => other.kind === 'opening' && other.uid === destination.uid;
  return reservedByWork(inventory, same, work) ? coreRefusal(registry, 'placementReserved') : undefined;
};

export const createWorldPlacement = ({
  inventory,
  terrain,
  bodies,
  player,
  supply,
  occupied,
  onTerrainEdited,
}: {
  inventory: Inventory;
  terrain: CanonicalTerrain;
  bodies: () => Iterable<Body>;
  player?: Body;
  occupied?: (cell: Vec3) => boolean;
  /** The renderer remeshes the chunks returned by a published block placement. */
  onTerrainEdited?: (chunks: Vec3[]) => void;
  supply?: { owner: ReturnType<typeof createColumnSupply>; source: ColumnSource };
}): WorldPlacement => {
  const { registry } = inventory;
  const partOf = (cells: readonly Vec3[], failed: readonly Vec3[]) => {
    const extents = [0, 1, 2].map(
      (dimension) =>
        Math.max(...cells.map((cell) => cell[dimension]!)) - Math.min(...cells.map((cell) => cell[dimension]!)),
    );
    const axis = extents.indexOf(Math.max(...extents));
    const low = Math.min(...cells.map((cell) => cell[axis]!));
    const high = Math.max(...cells.map((cell) => cell[axis]!));
    const lowCells = cells.filter((cell) => cell[axis] === low);
    const highCells = cells.filter((cell) => cell[axis] === high);
    const lowNear =
      Math.min(...lowCells.map((cell) => inventory.cellDistance(cell))) <=
      Math.min(...highCells.map((cell) => inventory.cellDistance(cell)));
    const lowPart = lowNear ? 'near' : 'far';
    const highPart = lowNear ? 'far' : 'near';
    const parts = new Set(
      failed.map((cell) => {
        if (cell[axis] === low) {
          return lowPart;
        }
        return cell[axis] === high ? highPart : 'middle';
      }),
    );
    if (low === high || (parts.size > 1 && parts.has('middle'))) {
      return 'placementWhole' as const;
    }
    if (parts.size > 1) {
      return 'placementBothEnds' as const;
    }
    if (parts.has('near')) {
      return 'placementNearEnd' as const;
    }
    return parts.has('far') ? ('placementFarEnd' as const) : ('placementMiddle' as const);
  };
  const unsupported = (
    cells: readonly Vec3[],
    failed: readonly Vec3[],
    beam: boolean,
    part = partOf(cells, failed),
  ): Refusal => {
    let refusal: Refusal;
    if (part === 'placementBothEnds') {
      refusal = coreRefusal(registry, 'placementBothEndsUnsupported');
    } else if (part === 'placementWhole' && cells.length > 1) {
      refusal = coreRefusal(registry, 'placementSupportIncomplete');
    } else if (beam) {
      refusal = coreRefusal(registry, 'beamUnsupported', { part: coreMessage(registry, part) });
    } else if (cells.length > 1) {
      refusal = coreRefusal(registry, 'placementPartUnsupported', { part: coreMessage(registry, part) });
    } else {
      refusal = coreRefusal(registry, 'placementUnsupported');
    }
    return { ...refusal, cells: failed };
  };
  const tooLong = (length: number, limit: number): Refusal => ({
    ...coreRefusal(registry, 'beamTooLong'),
    detail: coreMessage(registry, 'beamSpanDetail', {
      length: decimalText(length * terrain.terrain.scale.blockSize),
      span: decimalText(limit * terrain.terrain.scale.blockSize),
    }),
  });
  /** A block may go only where it would be held; furniture never holds terrain, so pieces don't count. */
  const supportRefusal = (cells: readonly Vec3[], block: number): Refusal | undefined => {
    const view = terrainSupportView(terrain, { cells, block });
    const support = createSupport(registry, view);
    const failed = cells.filter((cell) => !support.holds(cell));
    if (failed.length === 0) {
      return undefined;
    }
    const def = registry.blocks[block]!;
    const path = def.loadPath;
    if (path?.kind !== 'beam') {
      return unsupported(cells, failed, false);
    }
    const reach = Math.floor((path.span ?? registry.blockMaterials.get(def.material)!.span) / view.blockSize);
    let { length } = cells;
    const index = path.axis === 'x' ? 0 : 2;
    const unanchoredBeam = (cell: Vec3): boolean => {
      const neighbour = registry.blocks[view.block(...cell)]?.loadPath;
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
    return length > reach ? tooLong(length, reach) : unsupported(cells, failed, true);
  };
  const span = (recipe: RecipeDef, axis: 'x' | 'z'): number => {
    const block = registry.blocks[registry.blockIds.get(recipe.facingBlocks![axis])!]!;
    return Math.floor(
      ((block.loadPath?.kind === 'beam' ? block.loadPath.span : undefined) ??
        registry.blockMaterials.get(block.material)!.span ??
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
  const runRefusal = (destination: SiteDestination, cells: readonly Vec3[]): Refusal | undefined => {
    if (destination.kind !== 'run') {
      return undefined;
    }
    const index = destination.axis === 'x' ? 0 : 2;
    const before: Vec3 = [...destination.pos];
    const after: Vec3 = [...destination.pos];
    before[index] -= 1;
    after[index] += destination.length;
    const failed: Vec3[] = [];
    const bearings: Vec3[] = [];
    if (terrain.getBlock(...before) === 0) {
      failed.push(cells[0]!);
      bearings.push(before);
    }
    if (terrain.getBlock(...after) === 0) {
      failed.push(cells.at(-1)!);
      bearings.push(after);
    }
    return failed.length > 0
      ? unsupported(
          cells,
          [...new Map(failed.map((cell) => [cell.join(','), cell])).values()],
          true,
          partOf([before, after], bearings),
        )
      : undefined;
  };
  const bodyRefusal = (cells: readonly Vec3[], opening: boolean): Refusal | undefined => {
    const keys = opening
      ? (['openingPlayerInWay', 'openingOtherInWay'] as const)
      : (['placementPlayerInWay', 'placementOtherInWay'] as const);
    const present = [...bodies()];
    for (const body of [player, ...present.filter((other) => other !== player)]) {
      if (!body) {
        continue;
      }
      const blocked = cells.filter((cell) => boxIntersectsBody(cell, [1, 1, 1], body));
      if (blocked.length > 0) {
        return { ...coreRefusal(registry, body === player ? keys[0] : keys[1]), cells: blocked };
      }
    }
    return undefined;
  };
  const roomRefusal = (cells: readonly Vec3[], view: Inventory, work?: Item): Refusal | undefined => {
    const taken = cells.filter(
      ([x, y, z]) =>
        terrain.getBlock(x, y, z) !== 0 ||
        occupied?.([x, y, z]) ||
        view.entities.at(x, y, z) !== undefined ||
        (view.pileAt([x, y, z])?.items.length ?? 0) > 0,
    );
    if (taken.length > 0) {
      return { ...coreRefusal(registry, 'placementTaken'), cells: taken };
    }
    const reserved = cells.filter((cell) => reservedByWork(inventory, cellsTaken(inventory, [cell]), work));
    return reserved.length > 0 ? { ...coreRefusal(registry, 'placementReserved'), cells: reserved } : undefined;
  };
  const outsideRefusal = (cells: readonly Vec3[]): Refusal | undefined => {
    const min = terrain.terrain.scale.minCy * CHUNK;
    const max = (terrain.terrain.scale.maxCy + 1) * CHUNK;
    const outside = cells.filter(([, y]) => y < min || y >= max);
    return outside.length > 0 ? { ...coreRefusal(registry, 'noRoom'), cells: outside } : undefined;
  };
  const readProjection = (box: PlacementBox) => {
    // A query sees unarrived authored stock without allocating live owners or pinning columns.
    const projection = supply?.owner.project(supply.source);
    projection?.read({
      x0: Math.floor(box.pos[0]),
      x1: Math.ceil(box.pos[0] + box.size[0]),
      z0: Math.floor(box.pos[2]),
      z1: Math.ceil(box.pos[2] + box.size[2]),
    });
    return projection;
  };
  const inspect = (recipe: RecipeDef, destination: SiteDestination, work?: Item) => {
    if (destination.kind === 'run' && destination.length > span(recipe, destination.axis)) {
      return { refusal: tooLong(destination.length, span(recipe, destination.axis)) };
    }
    const box = boxOf(inventory, recipe, destination);
    if (box.pos.some((value, axis) => !Number.isSafeInteger(Math.ceil(value + box.size[axis]!)))) {
      return { refusal: coreRefusal(registry, 'noRoom') };
    }
    const cells = [...placementCells(box)];
    const unreachable = reachRefusal(inventory, cells);
    if (unreachable) {
      return { refusal: unreachable };
    }
    const outside = outsideRefusal(cells);
    if (outside) {
      return { refusal: outside };
    }
    const projection = readProjection(box);
    const blocked = roomRefusal(cells, projection?.inventory ?? inventory, work) ?? bodyRefusal(cells, false);
    if (blocked) {
      return { refusal: blocked };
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
    const reason =
      runRefusal(destination, admission.cells!) ?? supportRefusal(admission.cells!, registry.blockIds.get(block)!);
    return reason ? { refusal: reason } : admission;
  };
  const refusal = (recipe: RecipeDef, destination: WorldDestination, work?: Item): Refusal | undefined => {
    if (!validWorldDestination(destination, recipe)) {
      return coreRefusal(registry, 'placementTargetRequired');
    }
    if (destination.kind === 'opening') {
      if (!('boarding' in recipe.result)) {
        return coreRefusal(registry, 'placementTargetRequired');
      }
      const { boarding } = recipe.result;
      const blocked = openingRefusal(inventory, boarding, destination, work);
      if (blocked) {
        return blocked;
      }
      const opening = inventory.entities.byUid(destination.uid)!;
      return opening.window !== undefined && !registry.boardings.get(boarding)!.curtain
        ? bodyRefusal([...placementCells(opening)], true)
        : undefined;
    }
    return admit(recipe, destination, work).refusal;
  };
  /** Publishes an admitted block or piece; its cells are already ensured. */
  const build = (recipe: RecipeDef, destination: SiteDestination, box: PlacementBox): void => {
    if ('block' in recipe.result) {
      const edited: Vec3[] = [];
      for (const cell of placementCells(box)) {
        edited.push(
          ...terrain.world.setBlock(...cell, registry.blockIds.get(blockForDestination(recipe, destination)!)!),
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
  return {
    run,
    refusal,
    place: (recipe, destination, work): Refusal | undefined => {
      if (!validWorldDestination(destination, recipe)) {
        return coreRefusal(registry, 'placementTargetRequired');
      }
      if (destination.kind === 'opening') {
        const blocked = refusal(recipe, destination, work);
        if (blocked || !('boarding' in recipe.result)) {
          return blocked ?? coreRefusal(registry, 'placementTargetRequired');
        }
        inventory.entities.attachBoarding(
          inventory.entities.byUid(destination.uid)!,
          destination.side,
          recipe.result.boarding,
        );
        return undefined;
      }
      inventory.settleStanding();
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
