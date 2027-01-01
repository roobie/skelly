import { bashBlock } from './blockDamage.ts';
import { type BlockEntity, boxIntersectsBody } from './blockEntities.ts';
import type { Blow } from './blow.ts';
import type { CanonicalTerrain } from './canonicalTerrain.ts';
import { claimed } from './capabilities.ts';
import type { createColumnSupply } from './columnSupply.ts';
import type { Registry } from './content.ts';
import { CHUNK, toChunk, type Vec3 } from './coords.ts';
import {
  commitRuin,
  type FurnitureMover,
  fallingBoxRefusal,
  hungOnTerrain,
  planRuin,
  type RuinDrop,
  type RuinPlan,
} from './furnitureMove.ts';
import { blockBreakYields, blockFallResult, rubbleBlockIds } from './rubble.ts';
import type { BlockMaterialDef } from './schema.ts';
import {
  cellKeys,
  createSupport,
  sidewaysDependants,
  supportDependants,
  terrainSupportView,
} from './structureSupport.ts';
import type { World } from './world.ts';

interface TerrainStrike {
  readonly terrain: CanonicalTerrain;
  readonly supply: ReturnType<ReturnType<typeof createColumnSupply>['project']>;
  readonly mover: FurnitureMover;
  readonly obstructed?: FurnitureMover['terrainSolid'];
}

export interface TerrainStrikeResult {
  readonly outcome: 'resisted' | 'damaged' | 'broken' | 'refused';
  /** Why a refusal came before any damage: the trunk carries canopy. A refusal for want of room has none. */
  readonly cause?: 'canopy';
  /** Whether the strike left damage on the cell, including a break that could not make room for its yields. */
  readonly recordedDamage: boolean;
  readonly destroyed: readonly BlockEntity[];
  readonly edited: Vec3[];
}

const FACES: readonly Vec3[] = [
  [1, 0, 0],
  [-1, 0, 0],
  [0, 1, 0],
  [0, -1, 0],
  [0, 0, 1],
  [0, 0, -1],
];

/**
 * Whether a tree trunk cell carries canopy: a canopy block at or above its row joins it through tree blocks. Felling
 * is a separate system, so until it exists such a trunk is not broken. The search reads at most the content budget of
 * cells; one that runs out has not cleared the trunk, so it counts as carrying canopy.
 */
const carriesCanopy = (
  terrain: CanonicalTerrain,
  registry: Registry,
  cell: Readonly<Vec3>,
  breakable: boolean,
): boolean => {
  const partAt = (at: Readonly<Vec3>) => registry.blocks[terrain.getBlock(...at)]?.tree;
  // An unbreakable material resists every blow, so it needs no search, and a stack with no breakable material may omit support tuning.
  if (!breakable || partAt(cell) !== 'trunk') {
    return false;
  }
  const tuning = claimed(registry.supportTuning, 'support');
  if (!tuning) {
    throw new Error('A trunk strike needs support tuning');
  }
  const maxY = (terrain.terrain.scale.maxCy + 1) * CHUNK;
  const seen = new Set<string>([cell.join(',')]);
  const open: Vec3[] = [[...cell] as Vec3];
  let reads = 1; // the trunk cell itself
  for (let at = open.pop(); at; at = open.pop()) {
    const fresh = FACES.map(([dx, dy, dz]): Vec3 => [at[0] + dx, at[1] + dy, at[2] + dz]).filter(
      (next) => next[1] >= cell[1] && next[1] < maxY && !seen.has(next.join(',')),
    );
    for (const next of fresh) {
      reads += 1;
      if (reads > tuning.trunkSearchCells) {
        return true;
      }
      const part = partAt(next);
      if (part === 'canopy') {
        return true;
      }
      if (part === 'trunk') {
        seen.add(next.join(','));
        open.push(next);
      }
    }
  }
  return false;
};

/** Closure expansion invalidates references as well as reservations, so abandon the entire attempt immediately. */
const expanded = Symbol('supply closure expanded');

/** Reads through the supply projection; the `clearing` cells read as already cleared. */
const provisionalMover = (
  { terrain, supply, mover, obstructed }: TerrainStrike,
  clearing: readonly Readonly<Vec3>[],
): FurnitureMover => {
  const cleared = new Set(clearing.map((cell) => cell.join(',')));
  return {
    ...mover,
    inventory: supply.inventory,
    minY: terrain.terrain.scale.minCy * CHUNK,
    readBox: (pos, size) => {
      if (supply.read({ x0: pos[0], x1: pos[0] + size[0], z0: pos[2], z1: pos[2] + size[2] })) {
        throw expanded;
      }
    },
    terrainSolid: (x, y, z) => {
      if (y < terrain.terrain.scale.minCy * CHUNK || y >= (terrain.terrain.scale.maxCy + 1) * CHUNK) {
        return false;
      }
      if (supply.readColumn(toChunk(x), toChunk(z))) {
        throw expanded;
      }
      return (
        (!cleared.has(`${x},${y},${z}`) && mover.inventory.registry.blocks[terrain.getBlock(x, y, z)]!.solid) ||
        obstructed?.(x, y, z) === true
      );
    },
  };
};

/** Whether anything under a piece's footprint still carries it. */
const restsOnSomething = (mover: FurnitureMover, piece: BlockEntity): boolean => {
  const { entities } = mover.inventory;
  mover.readBox?.(piece.pos, piece.size);
  const [x0, y0, z0] = piece.pos;
  const [width, , depth] = piece.size;
  for (let x = x0; x < x0 + width; x++) {
    for (let z = z0; z < z0 + depth; z++) {
      const under = [x, y0 - 1, z] as const;
      if (mover.terrainSolid(...under) || entities.filling(...under) || (piece.window && entities.windowAt(...under))) {
        return true;
      }
    }
  }
  return false;
};

/**
 * What loses its floor with a cell: the piece filling the cell above, and a window fitted there, which goes with the
 * wall under it whether or not its pane and sash leave the cell open.
 */
const floorLossRoots = (mover: FurnitureMover, above: Vec3): BlockEntity[] => {
  const { entities } = mover.inventory;
  return [...new Set([entities.filling(...above), entities.windowAt(...above)])].filter(
    (piece): piece is BlockEntity =>
      piece !== undefined && piece.pos[1] === above[1] && !restsOnSomething(mover, piece),
  );
};

/** The pieces and piles that lose their floor with `cells`; a piece over several of them is listed for each. */
const restingOn = (mover: FurnitureMover, cells: readonly Readonly<Vec3>[]) => {
  const above = cells.map(([x, y, z]): Vec3 => [x, y + 1, z]);
  return {
    roots: above.flatMap((cell) => floorLossRoots(mover, cell)),
    piles: above.flatMap((cell) => mover.inventory.pileAt(cell) ?? []),
  };
};

/** What stood on cells that have stopped holding anything, as under a vehicle that has driven off, falls. */
export const releaseRestingOn = (mover: FurnitureMover, cells: readonly Readonly<Vec3>[]): void => {
  mover.inventory.settleStanding();
  const { roots, piles } = restingOn(mover, cells);
  if (roots.length === 0 && piles.length === 0) {
    return;
  }
  // With no room for what would fall, it stays where it is, as with a block that cannot be broken.
  const plan = planRuin(mover, roots, piles);
  if (plan) {
    commitRuin(mover, plan);
  }
};

/** A piece hung from the broken block, such as a ceiling lamp, has lost what holds it up, so it goes with the block. */
const hostLossRoots = (mover: FurnitureMover, under: Vec3): BlockEntity[] => {
  const { entities } = mover.inventory;
  const piece = entities.filling(...under);
  if (!piece || entities.defOf(piece).mount !== 'ceiling') {
    return [];
  }
  mover.readBox?.(piece.pos, piece.size);
  return hungOnTerrain(mover, piece) ? [] : [piece];
};

const preStrikeRefusal = (
  terrain: CanonicalTerrain,
  registry: Registry,
  cell: Vec3,
  breakable: boolean,
): TerrainStrikeResult | undefined => {
  if (rubbleBlockIds(registry).has(registry.blocks[terrain.getBlock(...cell)]!.id)) {
    return { outcome: 'refused', recordedDamage: false, destroyed: [], edited: [] };
  }
  if (carriesCanopy(terrain, registry, cell, breakable)) {
    return { outcome: 'refused', cause: 'canopy', recordedDamage: false, destroyed: [], edited: [] };
  }
  return undefined;
};

/**
 * Who a strike is: the player's own work, whose break of standing ground leaves the cell dug, or a force such as a
 * blast or a bashing actor, whose break leaves ground that eases like natural ground.
 */
export type StrikeOrigin = 'work' | 'force';

/** A blow that may land beside others, whose sum its material is then asked about. */
export type CrowdBlow = Blow & { readonly together?: readonly Blow[] };

/** What a single blow needs besides an event's context. */
type BlowContext = TerrainEventContext & {
  /** Whether a projection reading this column would furnish nothing. Power is brought to now first, as for one. */
  readonly takenIn: (cx: number, cz: number) => boolean;
};

export const strikeTerrain = (
  context: BlowContext,
  cell: Vec3,
  blow: CrowdBlow,
  origin: StrikeOrigin,
): TerrainStrikeResult | undefined => {
  const { terrain, mover } = context;
  const { world } = terrain;
  const { registry } = mover.inventory;
  const block = registry.blocks[terrain.getBlock(...cell)];
  if (!block?.solid) {
    return undefined;
  }
  const material = registry.blockMaterials.get(block.material)!;
  const refusal = preStrikeRefusal(terrain, registry, cell, material.breakable);
  if (refusal) {
    return refusal;
  }
  const bash = bashBlock(
    { material, damage: world.blockDamage.get(cell)?.damage ?? 0 },
    blow,
    blow.together,
    // Blows that come together at a leg are a siege's, which its own durability holds against.
    blow.together && block.siegeLeg?.durability,
  );
  if (bash.outcome === 'resisted') {
    return { outcome: 'resisted', recordedDamage: false, destroyed: [], edited: [] };
  }
  if (bash.outcome === 'damaged') {
    const record = (): undefined => {
      world.blockDamage.record(terrain, registry, cell, bash.damage);
    };
    const [cx, cz] = [toChunk(cell[0]), toChunk(cell[2])];
    // A projection copies every owner, which would buy nothing here: there is no supply for it to publish.
    if (context.takenIn(cx, cz)) {
      record();
    } else {
      const supply = context.project();
      supply.readColumn(cx, cz);
      supply.publish(supply.revision, (x, z) => terrain.ensureColumn(x, z), record);
    }
    return { outcome: 'damaged', recordedDamage: true, destroyed: [], edited: [] };
  }
  const removed = removeTerrain(context, [{ pos: cell, yields: blockBreakYields(registry, block) }], origin);
  if (!removed) {
    world.blockDamage.record(terrain, registry, cell, bash.damage);
    return { outcome: 'refused', recordedDamage: true, destroyed: [], edited: [] };
  }
  return { outcome: 'broken', recordedDamage: true, ...removed };
};

/** Empties a cell whose removal is already planned, which may leave it dug. */
const clearCell = (world: World, cell: Vec3, digs: boolean): Vec3[] => {
  // A placed block stood in a cell that was open before it, so breaking it digs no ground.
  const stale = digs && !world.support.isPlaced(cell) ? world.dig(...cell) : world.setBlock(...cell, 0);
  // The plan already released what was mounted here, and the ruin is committed, so there is no refusing now.
  if (stale.length === 0) {
    throw new Error(`Refused replacement after admitted terrain removal: ${cell.join(',')}`);
  }
  return stale;
};

/**
 * Clears distinct solid cells as one change: each drops its `yields`, and what only they held up is ruined. Drops and
 * ruin are planned with every cell already gone, so cell by cell room cannot run out half way through. Undefined,
 * with nothing changed, when not all of it can happen. The cells lie near each other, as one structure's do. It does
 * not release what is buried in a rubble cell.
 */
export const removeTerrain = (
  context: TerrainEventContext,
  drops: readonly RuinDrop[],
  origin: StrikeOrigin,
): Pick<TerrainStrikeResult, 'destroyed' | 'edited'> | undefined => {
  const { terrain, mover } = context;
  const { world } = terrain;
  const cells = drops.map(({ pos }) => pos);
  const supply = context.project();
  const ensure = (cx: number, cz: number): void => terrain.ensureColumn(cx, cz);
  for (const [x, , z] of cells) {
    supply.readColumn(toChunk(x), toChunk(z));
  }
  for (;;) {
    const { revision } = supply;
    try {
      const projected = provisionalMover({ ...context, supply }, cells);
      const { roots, piles } = restingOn(projected, cells);
      const hung = cells.flatMap(([x, y, z]) => hostLossRoots(projected, [x, y - 1, z]));
      const plan = planRuin(projected, [...roots, ...hung], piles, {
        drops,
        supportLosses: cells.map((cell) => ({ kind: 'cell', cell })),
      });
      if (!plan) {
        return undefined;
      }
      let destroyed: BlockEntity[] = [];
      const edited: Vec3[] = [];
      supply.publish(revision, ensure, (live) => {
        for (const cell of cells) {
          terrain.ensureCell(...cell);
        }
        destroyed = commitRuin({ ...mover, inventory: live }, plan);
        for (const cell of cells) {
          edited.push(...clearCell(world, cell, origin === 'work'));
        }
      });
      world.support.lostTogether(mover.inventory.registry, cells, terrain.terrain.scale.blockSize);
      return { destroyed, edited };
    } catch (error) {
      if (error !== expanded) {
        throw error;
      }
    }
  }
};

type TerrainEventContext = Omit<TerrainStrike, 'supply'> & { readonly project: () => TerrainStrike['supply'] };

/** Cells that leave together only if nothing depends on them, and the one cell whose column their drops come down. */
export interface ProtectedRemoval {
  readonly cells: readonly Vec3[];
  readonly drop: RuinDrop;
  /** `dig` leaves ground as the player's own break does; `erase` leaves it as a force does. */
  readonly effect: 'erase' | 'dig';
}

export type ProtectedRefusal = 'holding' | 'body' | 'vehicle' | 'noRoom';

/** Whether a piece, pile or mounted thing rests on, hangs from or is fixed to any of the cells. */
const holdsThings = (strike: TerrainStrike, cells: readonly Vec3[]): boolean => {
  // A vehicle passing under a piece is not what holds it up.
  const { obstructed: _, ...bare } = strike;
  const mover = provisionalMover(bare, cells);
  const { roots, piles } = restingOn(mover, cells);
  return (
    roots.length > 0 ||
    piles.length > 0 ||
    cells.some(
      (cell) =>
        hostLossRoots(mover, [cell[0], cell[1] - 1, cell[2]]).length > 0 ||
        mover.inventory.mountsOn({ kind: 'cell', cell }).length > 0,
    )
  );
};

/**
 * Whether the cascade that follows would drop a block. It judges what `cascadeSupport` would, with every cell already
 * air, and stops at the first that nothing holds, so the walk never goes past what depends on the cells directly and
 * what runs sideways from a block that lost its floor and stayed.
 */
const strandsBlocks = (terrain: CanonicalTerrain, registry: Registry, cells: readonly Vec3[]): boolean => {
  const view = terrainSupportView(terrain, { cells, block: 0 });
  const support = createSupport(registry, view);
  const [first] = cells;
  if (!first) {
    return false;
  }
  const keyOf = cellKeys(first);
  const gone = new Set(cells.map(keyOf));
  // Each cell's strongest question so far: whether it was asked about as one that lost its floor.
  const asked = new Map<number, boolean>();
  let stranded = false;
  const judge = (cell: Vec3, lostFloor: boolean): void => {
    const key = keyOf(cell);
    const before = asked.get(key);
    if (stranded || before === true || before === lostFloor || gone.has(key)) {
      return;
    }
    asked.set(key, lostFloor);
    const inside = cell[1] >= view.minY && cell[1] < view.maxY;
    if (!(inside && registry.blocks[view.block(...cell)]!.solid) || view.natural(...cell)) {
      return;
    }
    if (!support.supported(cell)) {
      stranded = true;
    } else if (lostFloor) {
      sidewaysDependants(registry, cell, view.blockSize, judge);
    }
  };
  return cells.some((cell) => {
    supportDependants(registry, cell, view.blockSize, judge);
    return stranded;
  });
};

/** Who is on the cells: a body or a vehicle in the space over a solid one would lose what it stands on. */
const standingOn = (
  { terrain, mover, obstructed }: TerrainStrike,
  cells: readonly Vec3[],
): 'body' | 'vehicle' | undefined => {
  const { blocks } = mover.inventory.registry;
  const bodies = [mover.player, ...mover.others];
  for (const [x, y, z] of cells) {
    if (blocks[terrain.getBlock(x, y, z)]!.solid) {
      if (bodies.some((body) => boxIntersectsBody([x, y + 1, z], [1, 1, 1], body))) {
        return 'body';
      }
      if (obstructed?.(x, y + 1, z)) {
        return 'vehicle';
      }
    }
  }
  return undefined;
};

const planProtected = (strike: TerrainStrike, { cells, drop }: ProtectedRemoval): RuinPlan | ProtectedRefusal => {
  const { terrain, mover, obstructed } = strike;
  if (holdsThings(strike, cells) || strandsBlocks(terrain, mover.inventory.registry, cells)) {
    return 'holding';
  }
  const on = standingOn(strike, cells);
  if (on) {
    return on;
  }
  // No roots, piles or support losses: every one refused above, so the plan only finds room for the drops.
  const room = (from: TerrainStrike) => planRuin(provisionalMover(from, cells), [], [], { drops: [drop] });
  const plan = room(strike);
  if (plan) {
    return plan;
  }
  const { obstructed: _, ...bare } = strike;
  return obstructed && room(bare) ? 'vehicle' : 'noRoom';
};

/** Runs the plan on a fresh projection until one needs no more supply, and hands the answer to `then`. */
const withProtectedPlan = <T>(
  context: TerrainEventContext,
  removal: ProtectedRemoval,
  then: (supply: TerrainStrike['supply'], revision: number, plan: RuinPlan | ProtectedRefusal) => T,
): T => {
  const supply = context.project();
  // Each read compares everything the projection owns, so a column is read once however many cells it holds.
  const columns = new Map(removal.cells.map(([x, , z]) => [`${toChunk(x)},${toChunk(z)}`, [toChunk(x), toChunk(z)]]));
  for (const [cx, cz] of columns.values()) {
    supply.readColumn(cx!, cz!);
  }
  for (;;) {
    const { revision } = supply;
    try {
      return then(supply, revision, planProtected({ ...context, supply }, removal));
    } catch (error) {
      if (error !== expanded) {
        throw error;
      }
    }
  }
};

/** Why `removeProtected` would refuse now; it changes nothing. */
export const reviewProtectedRemoval = (
  context: TerrainEventContext,
  removal: ProtectedRemoval,
): ProtectedRefusal | undefined =>
  withProtectedPlan(context, removal, (_supply, _revision, plan) => (typeof plan === 'string' ? plan : undefined));

/**
 * Clears the cells, non-solid ones included, as one change that ruins and drops nothing but what `removal` yields, or
 * changes nothing and says why.
 */
export const removeProtected = (
  context: TerrainEventContext,
  removal: ProtectedRemoval,
): { readonly refusal: ProtectedRefusal } | { readonly edited: Vec3[] } =>
  withProtectedPlan(context, removal, (supply, revision, plan) => {
    if (typeof plan === 'string') {
      return { refusal: plan };
    }
    const { terrain, mover } = context;
    const { cells, effect } = removal;
    const edited: Vec3[] = [];
    supply.publish(
      revision,
      (cx, cz) => terrain.ensureColumn(cx, cz),
      (live) => {
        for (const cell of cells) {
          terrain.ensureCell(...cell);
        }
        commitRuin({ ...mover, inventory: live }, plan);
        for (const cell of cells) {
          edited.push(...clearCell(terrain.world, cell, effect === 'dig'));
        }
      },
    );
    terrain.world.support.lostTogether(mover.inventory.registry, cells, terrain.terrain.scale.blockSize);
    return { edited };
  });

interface TerrainLanding {
  cell: Vec3;
  destroyed: BlockEntity[];
  edited: Vec3[];
  blocked: boolean;
}

const landingCell = (context: TerrainEventContext, cell: Vec3): TerrainLanding => {
  const { terrain, mover } = context;
  const { registry } = mover.inventory;
  const landing: TerrainLanding = { cell: [...cell], destroyed: [], edited: [], blocked: false };
  const minY = terrain.terrain.scale.minCy * CHUNK;
  while (landing.cell[1] > minY) {
    const under: Vec3 = [landing.cell[0], landing.cell[1] - 1, landing.cell[2]];
    if (context.obstructed?.(...under) === true) {
      break;
    }
    const block = registry.blocks[terrain.getBlock(...under)]!;
    if (block.solid) {
      if (!registry.blockMaterials.get(block.material)!.crumblesUnderLoad) {
        break;
      }
      const broken = removeTerrain(context, [{ pos: under, yields: blockBreakYields(registry, block) }], 'force');
      if (!broken) {
        landing.blocked = true;
        break;
      }
      landing.destroyed.push(...broken.destroyed);
      landing.edited.push(...broken.edited);
    }
    landing.cell[1] -= 1;
  }
  return landing;
};

const followBurial = (mover: FurnitureMover, cell: Vec3, landing: Vec3): void => {
  // Follow the debris so clearing its source cannot free a victim still trapped at the landing.
  for (const body of [mover.player, ...mover.others]) {
    if (body.buried?.some((at) => at.every((value, axis) => value === cell[axis]))) {
      body.pos[1] = Math.min(body.pos[1], landing[1]);
      body.buried = body.buried.map((at) => (at.every((value, axis) => value === cell[axis]) ? [...landing] : at));
    }
  }
};

/** Both outcomes use the same failure owner; yields reuse the break planner, not a second pile writer. */
const fallCell = (
  context: TerrainEventContext,
  cell: Vec3,
  result: BlockMaterialDef['fallsTo'],
): Pick<TerrainStrikeResult, 'destroyed' | 'edited'> & { fell: boolean } => {
  if ('block' in result) {
    return fallBlock(context, cell, result.block);
  }
  const broken = removeTerrain(context, [{ pos: cell, yields: result.yields }], 'force');
  return broken ? { ...broken, fell: true } : { destroyed: [], edited: [], fell: false };
};

/**
 * The ruin that makes way for a fall, and the cells whose piles it buries. A fall never stops for want of room: with
 * none to ruin what it passes, it breaks only what stands where it lands; with none for the pile it carries either,
 * that pile is buried there with it.
 */
const fallPlan = (
  ruinOf: (cells: readonly Vec3[], burying: readonly Vec3[]) => RuinPlan | null | undefined,
  path: readonly Vec3[],
  landing: Vec3,
  above: Vec3,
): { plan: RuinPlan | null | undefined; buried: readonly Vec3[] } => {
  const through = ruinOf(path, [landing]);
  const plan = through === undefined ? ruinOf([landing], [landing]) : through;
  if (plan !== undefined) {
    return { plan, buried: [landing] };
  }
  const buried = [landing, above];
  return { plan: ruinOf([landing], buried), buried };
};

const fallBlock = (
  context: TerrainEventContext,
  cell: Vec3,
  rubble: string,
): Pick<TerrainStrikeResult, 'destroyed' | 'edited'> & { fell: boolean } => {
  const { terrain, mover } = context;
  const rubbleId = mover.inventory.registry.blockIds.get(rubble)!;
  const impact = landingCell(context, cell);
  const stopped = { destroyed: impact.destroyed, edited: impact.edited, fell: false };
  if (impact.blocked) {
    return stopped;
  }
  // A landing can publish breaks, so the drop must project the resulting supply rather than reuse a spent projection.
  const supply = context.project();
  const strike = { ...context, supply };
  const landing = impact.cell;
  const ensure = (cx: number, cz: number): void => terrain.ensureColumn(cx, cz);
  supply.readColumn(toChunk(cell[0]), toChunk(cell[2]));
  for (;;) {
    const { revision } = supply;
    try {
      const clearing = provisionalMover(strike, [cell]);
      if (fallingBoxRefusal(clearing, landing, [1, cell[1] - landing[1] + 1, 1])) {
        return stopped;
      }
      const above: Vec3 = [cell[0], cell[1] + 1, cell[2]];
      const unheld = [...floorLossRoots(clearing, above), ...hostLossRoots(clearing, [cell[0], cell[1] - 1, cell[2]])];
      const pile = clearing.inventory.pileAt(above);
      const landed = provisionalMover(
        {
          ...strike,
          obstructed: (x, y, z) =>
            (x === landing[0] && y === landing[1] && z === landing[2]) || context.obstructed?.(x, y, z) === true,
        },
        [cell],
      );
      /**
       * The ruin of what stands in `cells` with what lost its hold; null for nothing to ruin, undefined for no room.
       * The piles of the `burying` cells are left where they are and need no room.
       */
      const ruinOf = (cells: readonly Vec3[], burying: readonly Vec3[]) => {
        const { entities } = clearing.inventory;
        const roots = [
          // Also an open window: rubble left standing in its opening leaves its later ruin nowhere to drop to.
          ...cells.flatMap((at) => [entities.filling(...at), entities.windowAt(...at)]),
          ...unheld,
        ].filter((root): root is BlockEntity => root !== undefined);
        const moving = pile && !burying.includes(above) ? [pile] : [];
        return roots.length > 0 || moving.length > 0 || clearing.inventory.mountsOn({ kind: 'cell', cell }).length > 0
          ? planRuin(landed, roots, moving, { supportLosses: [{ kind: 'cell', cell }], burying })
          : null;
      };
      const path = Array.from(
        { length: cell[1] - landing[1] + 1 },
        (_, up): Vec3 => [landing[0], landing[1] + up, landing[2]],
      );
      const { plan, buried } = fallPlan(ruinOf, path, landing, above);
      if (plan === undefined) {
        return stopped;
      }
      let destroyed: BlockEntity[] = [];
      let edited: Vec3[] = [];
      supply.publish(revision, ensure, (live) => {
        terrain.ensureCell(...cell);
        destroyed = plan ? commitRuin({ ...mover, inventory: live }, plan) : [];
        mover.crush?.(landing, [1, cell[1] - landing[1] + 1, 1], landing, [1, 1, 1]);
        followBurial(mover, cell, landing);
        const block = terrain.world.getBlock(...cell);
        const carried = terrain.world.rubble.release(cell);
        const piled = buried.flatMap((at) => live.buryPile(at));
        edited = terrain.world.setBlock(...cell, 0);
        edited.push(...terrain.world.setBlock(...landing, rubbleId));
        terrain.world.rubble.bury(landing, [...carried, ...piled]);
        terrain.world.falls.emit({ kind: 'terrain', block, from: [...cell], to: [...landing] });
      });
      return { destroyed: [...impact.destroyed, ...destroyed], edited: [...impact.edited, ...edited], fell: true };
    } catch (error) {
      if (error !== expanded) {
        throw error;
      }
    }
  }
};

/**
 * Judges up to `budget` cascade cells in frontier order, and returns what fell. A held cell ends its branch, though one
 * whose floor was lost queues its sideways dependants, since it may no longer anchor them; an unheld cell falls and
 * queues what depended on it. Cells past the budget wait for the next call.
 */
export const cascadeSupport = (
  context: TerrainEventContext,
  budget: number,
): Pick<TerrainStrikeResult, 'destroyed' | 'edited'> => {
  const { terrain, mover } = context;
  const { registry } = mover.inventory;
  const state = terrain.world.support;
  const view = { ...terrainSupportView(terrain), externalSupport: context.obstructed };
  // A judgement holds only while the blocks it read stand, so every fall starts a fresh one.
  let support = createSupport(registry, view);
  const destroyed: BlockEntity[] = [];
  const edited: Vec3[] = [];
  /** Whether the cell stopped holding. */
  const judge = (cell: Vec3, lostFloor: boolean): boolean => {
    const inside = cell[1] >= view.minY && cell[1] < view.maxY;
    const block = inside ? registry.blocks[view.block(...cell)] : undefined;
    if (!block?.solid || view.natural(...cell)) {
      return false;
    }
    if (support.supported(cell)) {
      if (lostFloor) {
        state.enqueueSideways(registry, cell, terrain.terrain.scale.blockSize);
      }
      return false;
    }
    const fall = fallCell(context, cell, blockFallResult(registry, block));
    destroyed.push(...fall.destroyed);
    edited.push(...fall.edited);
    if (fall.edited.length > 0) {
      support = createSupport(registry, view);
    }
    return fall.fell;
  };
  for (let judged = 0; judged < budget; judged++) {
    const entry = state.next();
    if (!entry) {
      break;
    }
    const cell: Vec3 = [...entry.cell];
    const lost = judge(cell, entry.lostFloor);
    state.judged();
    if (lost) {
      state.lost(registry, cell, terrain.terrain.scale.blockSize);
    }
  }
  return { destroyed, edited };
};
