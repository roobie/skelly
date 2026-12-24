import type { Registry } from '@skelly/engine/content';
import { CanonicalTerrain } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import { STAIR_BODY_HALF_WIDTH, STAIR_BODY_HEIGHT } from '@skelly/engine/internal/core/stairFlight.ts';
import {
  templateGroundLootIssues,
  templateReachableStandingPositions,
} from '@skelly/engine/internal/core/templateSpatial.ts';
import { type CompiledTemplate, cellsOf, compileAssembly } from '@skelly/engine/internal/core/templates.ts';
import { createWorldPlacement } from '@skelly/engine/internal/core/worldPlacement.ts';
import { dropSpots, type Item } from '@skelly/engine/inventory';
import { BLOCK_SIZE, type BlockEntity, type Facing, type Vec3 } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { startupContent } from './baseRegistry.ts';
import { fixtureTerrain } from './fixtures/terrain.ts';
import { createRuntime, type Runtime } from './snapshotTestSupport.ts';

const YARD_MARGIN = 4;
const FACINGS: readonly Facing[] = ['n', 'e', 's', 'w'];
const REQUIRED_WORKSHOP_QUALITIES = ['hammering', 'sawing'] as const;
// Usable timber and carpentry fastener stock required for early hand-built workstations; offcuts and generic metal scrap do not substitute.
const TIMBER_STOCK_ITEMS: ReadonlySet<string> = new Set(['wooden_plank']);
const FASTENER_STOCK_ITEMS: ReadonlySet<string> = new Set(['nails']);

const groupRequiresOnly = (
  group: readonly ({ item: string; count: number } | { liquid: string; volumeMicrolitres: number })[],
  allowed: ReadonlySet<string>,
): boolean =>
  group.length > 0 && group.every((choice) => 'item' in choice && choice.count > 0 && allowed.has(choice.item));

const countMatching = (counts: ReadonlyMap<string, number>, allowed: ReadonlySet<string>): number => {
  let total = 0;
  for (const [id, count] of counts) {
    if (allowed.has(id)) {
      total += count;
    }
  }
  return total;
};

const liveMaterials = (runtime: Runtime, baselineUids: ReadonlySet<number>): Item[] =>
  [...runtime.inventory.items()].map(({ item }) => item).filter((item) => !baselineUids.has(item.uid));

const holdoutContext = () => {
  const { registry } = startupContent();
  const start = registry.starts.get('holdout');
  if (!start) {
    throw new Error('Holdout needs its start row');
  }
  const homeAssembly = registry.mapAssemblies.get('holdout_home');
  if (!homeAssembly) {
    throw new Error('Holdout needs its home compound assembly');
  }
  const compiledHome = compileAssembly(registry, homeAssembly, { seed: 1, siteId: 'holdout' });
  return { registry, start, compiledHome };
};

const copyOwnedBlocks = (compiledHome: CompiledTemplate, groundBlock: number): Uint16Array => {
  const [sx, sy, sz] = compiledHome.size;
  const [px, py, pz] = [sx + YARD_MARGIN * 2, sy, sz + YARD_MARGIN * 2];
  const blocks = new Uint16Array(px * py * pz);
  for (let z = 0; z < pz; z++) {
    for (let x = 0; x < px; x++) {
      blocks[x + px * z] = groundBlock;
    }
  }
  for (let y = 0; y < sy; y++) {
    for (let z = 0; z < sz; z++) {
      for (let x = 0; x < sx; x++) {
        const src = x + sx * (z + sz * y);
        if (compiledHome.ownership?.[src] !== 0) {
          blocks[x + YARD_MARGIN + px * (z + YARD_MARGIN + pz * y)] = compiledHome.blocks[src]!;
        }
      }
    }
  }
  return blocks;
};

/**
 * Stamps `compiledHome` onto a flat solid y = 0 ground plane with an outdoor apron margin and no ownership clip,
 * matching how the Holdout home compound sits on level terrain without generating a whole world.
 */
const groundCompiledHome = (compiledHome: CompiledTemplate, groundBlock: number): CompiledTemplate => {
  const [sx, sy, sz] = compiledHome.size;
  const padded: Vec3 = [sx + YARD_MARGIN * 2, sy, sz + YARD_MARGIN * 2];
  const shift = ([x, y, z]: Vec3): Vec3 => [x + YARD_MARGIN, y, z + YARD_MARGIN];
  return {
    id: compiledHome.id,
    lootContext: compiledHome.lootContext,
    spawns: [],
    size: padded,
    blocks: copyOwnedBlocks(compiledHome, groundBlock),
    pieces: compiledHome.pieces.map((piece) => ({ ...piece, pos: shift(piece.pos) })),
    ...(compiledHome.groundLoot
      ? { groundLoot: compiledHome.groundLoot.map((point) => ({ ...point, pos: shift(point.pos) })) }
      : {}),
    ...(compiledHome.access
      ? {
          access: {
            ...compiledHome.access,
            entrance: shift(compiledHome.access.entrance),
            stairs: compiledHome.access.stairs.map((stair) => ({
              ...stair,
              lower: shift(stair.lower),
              upper: shift(stair.upper),
            })),
          },
        }
      : {}),
  };
};

const clearFixtureBaseline = (runtime: Runtime) => {
  for (const held of [runtime.inventory.hands.left, runtime.inventory.hands.right]) {
    if (held && !runtime.inventory.consume(held)) {
      throw new Error('Fixture hands did not empty');
    }
  }
  for (const entity of [...runtime.entities.all]) {
    for (const grid of entity.pockets ?? []) {
      for (const placed of [...grid]) {
        runtime.inventory.consume(placed.item);
      }
    }
  }
  for (const entity of [...runtime.entities.all].sort((a, b) => b.pos[1] - a.pos[1])) {
    runtime.entities.remove(entity);
  }
  for (const pile of [...runtime.inventory.piles.values()]) {
    for (const placed of [...pile.items]) {
      runtime.inventory.consume(placed.item);
    }
  }
};

const moveBodyTo = (runtime: Runtime, pos: Vec3) => {
  runtime.session.body.pos[0] = pos[0];
  runtime.session.body.pos[1] = pos[1];
  runtime.session.body.pos[2] = pos[2];
};

const cellUnder = ([x, y, z]: Vec3): Vec3 => [Math.floor(x), Math.floor(y), Math.floor(z)];

const dropNear = (runtime: Runtime, item: Item, stand: Vec3) => {
  moveBodyTo(runtime, stand);
  let reason = 'no drop spot';
  for (const spot of dropSpots(cellUnder(stand))) {
    if (!runtime.inventory.canReach(spot)) {
      continue;
    }
    const dropped = runtime.inventory.move(item, { kind: 'pile', pos: spot });
    if (dropped.ok) {
      return;
    }
    ({ reason } = dropped);
  }
  throw new Error(`Could not drop ${item.type} near [${stand.join(',')}]: ${reason}`);
};

const carryItems = (runtime: Runtime, items: readonly Item[], fromStand: Vec3, toStand: Vec3) => {
  for (const item of items) {
    const live = runtime.inventory.itemByUid(item.uid);
    if (!live) {
      continue;
    }
    moveBodyTo(runtime, fromStand);
    const taken = runtime.inventory.move(live, { kind: 'hand', side: 'right' });
    if (!taken.ok) {
      throw new Error(`Could not pick up ${live.type} at [${fromStand.join(',')}]: ${taken.reason}`);
    }
    dropNear(runtime, live, toStand);
  }
};

const finishWork = (runtime: Runtime, workUid: number) => {
  const item = runtime.inventory.itemByUid(workUid);
  if (!item?.work) {
    throw new Error('Expected active work item');
  }
  runtime.sim.scheduler.advance((item.work.duration - item.work.elapsed) / runtime.sim.clock.ratio + 1);
};

const isShelterEssential = (runtime: Runtime, entity: BlockEntity): boolean => {
  if (entity.fixed) {
    return true;
  }
  const def = runtime.inventory.registry.furniture.get(entity.type);
  if (!def) {
    return true;
  }
  return (
    def.door !== undefined ||
    def.rest?.sleep === true ||
    (def.serves ?? []).some((role) => role === 'heating' || role === 'cooking')
  );
};

const countAvailable = (items: readonly Item[]): Map<string, number> => {
  const counts = new Map<string, number>();
  for (const item of items) {
    counts.set(item.type, (counts.get(item.type) ?? 0) + item.count);
  }
  return counts;
};

const recipeComponentsMet = (
  components: readonly (readonly ({ item: string; count: number } | { liquid: string; volumeMicrolitres: number })[])[],
  available: ReadonlyMap<string, number>,
): boolean => {
  const remaining = new Map(available);
  for (const group of components) {
    const choice = group.find((option) => 'item' in option && (remaining.get(option.item) ?? 0) >= option.count);
    if (!(choice && 'item' in choice)) {
      return false;
    }
    remaining.set(choice.item, (remaining.get(choice.item) ?? 0) - choice.count);
  }
  return true;
};

const stampCompoundBlocks = (runtime: Runtime, groundedHome: CompiledTemplate) => {
  const [px, py, pz] = groundedHome.size;
  for (let y = 0; y < py + 2; y++) {
    for (let z = 0; z < pz; z++) {
      for (let x = 0; x < px; x++) {
        runtime.world.setBlock(x, y, z, y < py ? groundedHome.blocks[x + px * (z + pz * y)]! : 0);
      }
    }
  }
};

const furnishCompiledPiece = (
  registry: Registry,
  runtime: Runtime,
  piece: CompiledTemplate['pieces'][number],
): unknown | undefined => {
  const placed = runtime.inventory.furnish({
    type: piece.furniture,
    pos: [...piece.pos],
    size: [...piece.size],
    facing: piece.facing,
    ...(piece.tip ? { tip: piece.tip } : {}),
    ...(piece.lock ? { lock: { ...piece.lock } } : {}),
    ...(piece.boarding ? { boarding: { ...piece.boarding } } : {}),
    ...(piece.fixed ? { fixed: true as const } : {}),
  });
  if (!placed) {
    throw new Error(`Could not furnish compiled home piece ${piece.furniture} at [${piece.pos.join(',')}]`);
  }
  if (!registry.furniture.get(placed.type)?.door) {
    return undefined;
  }
  const refusal = runtime.entities.setOpen(placed, true);
  return refusal !== undefined && !placed.lock?.locked && !placed.boarding
    ? { type: placed.type, pos: placed.pos, refusal }
    : undefined;
};

const stampCompiledHome = (
  registry: Registry,
  start: { skills: Readonly<Record<string, number>>; recipes: readonly string[] },
  groundedHome: CompiledTemplate,
  solidId: number,
): { runtime: Runtime; doorOpenRefusals: unknown[] } => {
  const entrance = groundedHome.access?.entrance;
  if (!entrance) {
    throw new Error('holdout_home needs an authored entrance');
  }
  const runtime = createRuntime(undefined, false, [[100, 100]], { registry, spawn: entrance });
  clearFixtureBaseline(runtime);
  stampCompoundBlocks(runtime, groundedHome);
  const evaluator = fixtureTerrain({
    scale: { blockSize: BLOCK_SIZE, minCy: 0, maxCy: 0 },
    floor: 0,
    blocks: Object.fromEntries(['grass', 'dirt', 'rock', 'sand', 'water'].map((key) => [key, solidId])) as never,
  });
  runtime.inventory.worldPlacement = createWorldPlacement({
    inventory: runtime.inventory,
    terrain: new CanonicalTerrain(runtime.world, evaluator),
    player: runtime.session.body,
    bodies: () => [runtime.session.body],
  });
  runtime.session.character.initializeProgression(start.skills, start.recipes);

  // Stamp every authored piece with zero random container loot, preserving locks/boards and opening only doors
  // that open freely by hand without keys or unboarding.
  const doorOpenRefusals = groundedHome.pieces.flatMap((piece) => {
    const refusal = furnishCompiledPiece(registry, runtime, piece);
    return refusal === undefined ? [] : [refusal];
  });
  return { runtime, doorOpenRefusals };
};

const closedDoorCells = (registry: Registry, runtime: Runtime): Set<string> => {
  const blocked = new Set<string>();
  for (const entity of runtime.entities.all) {
    if (registry.furniture.get(entity.type)?.door && !entity.open) {
      for (const [dx, dy, dz] of cellsOf(entity.size)) {
        blocked.add(`${entity.pos[0] + dx},${entity.pos[1] + dy},${entity.pos[2] + dz}`);
      }
    }
  }
  return blocked;
};

const bodyClearsCells = ([x, feet, z]: Vec3, blocked: ReadonlySet<string>): boolean => {
  for (let y = Math.floor(feet); y < Math.ceil(feet + STAIR_BODY_HEIGHT); y++) {
    for (let bz = Math.floor(z - STAIR_BODY_HALF_WIDTH); bz < Math.ceil(z + STAIR_BODY_HALF_WIDTH); bz++) {
      for (let bx = Math.floor(x - STAIR_BODY_HALF_WIDTH); bx < Math.ceil(x + STAIR_BODY_HALF_WIDTH); bx++) {
        if (blocked.has(`${bx},${y},${bz}`)) {
          return false;
        }
      }
    }
  }
  return true;
};

const reachableThroughOpenDoors = (registry: Registry, runtime: Runtime, groundedHome: CompiledTemplate): Vec3[] => {
  const entrance = groundedHome.access?.entrance;
  const blocked = closedDoorCells(registry, runtime);
  if (!(entrance && bodyClearsCells(entrance, blocked))) {
    return [];
  }
  return templateReachableStandingPositions(registry, groundedHome, {
    within: (pos) => bodyClearsCells(pos, blocked),
  });
};

const stageFixedGroundLoot = (
  runtime: Runtime,
  groundedHome: CompiledTemplate,
  reachable: readonly Vec3[],
): { pos: Vec3; stand: Vec3 | undefined; items: Item[] }[] => {
  const stands: { pos: Vec3; stand: Vec3 | undefined; items: Item[] }[] = [];
  for (const point of groundedHome.groundLoot ?? []) {
    if (point.supply.kind !== 'fixed') {
      continue;
    }
    const items = point.supply.items.map((entry) => {
      const created = runtime.inventory.create(entry.item, entry.count ?? 1, entry.condition ?? 1);
      if (!runtime.inventory.add(created, { kind: 'pile', pos: point.pos })) {
        throw new Error(`Could not stage fixed ground loot ${entry.item} at [${point.pos.join(',')}]`);
      }
      return created;
    });
    const stand = reachable.find((pos) => {
      moveBodyTo(runtime, pos);
      return runtime.inventory.canReach(point.pos);
    });
    stands.push({ pos: point.pos, stand, items });
  }
  return stands;
};

const localPlacementSpots = (
  stand: Vec3,
  entitySize: Vec3,
  bounds: Vec3,
): { kind: 'entity'; pos: Vec3; facing: Facing }[] => {
  const [sx0, sy0, sz0] = cellUnder(stand);
  const [px, , pz] = bounds;
  const offsets: readonly (readonly [number, number])[] = [
    [2, 0],
    [-entitySize[0] - 1, 0],
    [0, 2],
    [0, -entitySize[2] - 1],
  ];
  const spots: { kind: 'entity'; pos: Vec3; facing: Facing }[] = [];
  for (const facing of FACINGS) {
    for (const [dx, dz] of offsets) {
      const pos: Vec3 = [sx0 + dx, sy0, sz0 + dz];
      if (pos[0] >= 1 && pos[2] >= 1 && pos[0] + entitySize[0] < px - 1 && pos[2] + entitySize[2] < pz - 1) {
        spots.push({ kind: 'entity', pos, facing });
      }
    }
  }
  return spots;
};

const findOpenPlacement = (
  runtime: Runtime,
  args: {
    recipeId: string;
    entitySize: Vec3;
    bounds: Vec3;
    stagingStand: Vec3;
    reachable: readonly Vec3[];
    liveWorkItems: () => readonly Item[];
  },
): { stand: Vec3; spot: { kind: 'entity'; pos: Vec3; facing: Facing } } | undefined => {
  const { recipeId, entitySize, bounds, stagingStand, reachable, liveWorkItems } = args;
  const candidates = [
    stagingStand,
    ...reachable.filter(
      (pos) =>
        Number.isInteger(pos[0] - 0.5) &&
        Number.isInteger(pos[2] - 0.5) &&
        pos.some((coord, axis) => coord !== stagingStand[axis]),
    ),
  ];
  let currentStand = stagingStand;
  for (const stand of candidates) {
    const spots = localPlacementSpots(stand, entitySize, bounds);
    if (spots.length === 0) {
      continue;
    }
    if (stand.some((coord, axis) => coord !== currentStand[axis])) {
      carryItems(runtime, liveWorkItems(), currentStand, stand);
      currentStand = stand;
    }
    moveBodyTo(runtime, stand);
    const spot = spots.find(
      (candidate) => runtime.session.crafting.previewPlacement(recipeId, candidate).refusal === undefined,
    );
    if (spot) {
      return { stand, spot };
    }
  }
  return undefined;
};

const probeToolQualityRefusals = (
  runtime: Runtime,
  args: {
    recipeId: string;
    requiredQualities: readonly [string, number][];
    yardTools: readonly Item[];
    buildStand: Vec3;
    farStand: Vec3;
    benchSpot: { kind: 'entity'; pos: Vec3; facing: Facing };
  },
) => {
  const { recipeId, requiredQualities, yardTools, buildStand, farStand, benchSpot } = args;
  return requiredQualities.map(([quality, requiredLevel]) => {
    const providers = yardTools.filter(
      (tool) => (runtime.inventory.registry.items.get(tool.type)?.tool?.qualities?.[quality] ?? 0) >= requiredLevel,
    );
    carryItems(runtime, providers, buildStand, farStand);
    moveBodyTo(runtime, buildStand);
    const previewRefusal = runtime.session.crafting.previewPlacement(recipeId, benchSpot).refusal;
    const placeRefusal = runtime.session.crafting.place(recipeId, benchSpot);
    carryItems(runtime, providers, farStand, buildStand);
    return {
      quality,
      hasProvider: providers.length > 0,
      previewRefusal,
      placeRefusal,
    };
  });
};

const salvageForRecipe = (
  runtime: Runtime,
  args: {
    components: readonly (readonly (
      | { item: string; count: number }
      | { liquid: string; volumeMicrolitres: number }
    )[])[];
    candidates: readonly { entity: BlockEntity; stand: Vec3 }[];
    yardTools: readonly Item[];
    baselineUids: ReadonlySet<number>;
    stagingStand: Vec3;
  },
): { gathered: Item[]; refusals: unknown[]; leftoverEntityUids: number[] } => {
  const { components, candidates, yardTools, baselineUids, stagingStand } = args;
  const refusals: unknown[] = [];
  const leftoverEntityUids: number[] = [];
  let toolsStand = stagingStand;
  for (const { entity, stand } of candidates) {
    if (recipeComponentsMet(components, countAvailable(liveMaterials(runtime, baselineUids)))) {
      break;
    }
    carryItems(runtime, yardTools, toolsStand, stand);
    toolsStand = stand;
    moveBodyTo(runtime, stand);
    if (runtime.session.crafting.previewTakeApartEntity(entity.uid).refusal !== undefined) {
      continue;
    }
    const beforeUids = new Set([...runtime.inventory.items()].map(({ item }) => item.uid));
    const refusal = runtime.session.crafting.takeApartEntity(entity.uid);
    if (refusal !== undefined) {
      refusals.push({ type: entity.type, refusal });
      continue;
    }
    finishWork(runtime, entity.work!.uid);
    if (runtime.entities.byUid(entity.uid) !== undefined) {
      leftoverEntityUids.push(entity.uid);
    }
    const yielded = [...runtime.inventory.items()].map(({ item }) => item).filter((item) => !beforeUids.has(item.uid));
    carryItems(runtime, yielded, stand, stagingStand);
  }
  carryItems(runtime, yardTools, toolsStand, stagingStand);
  return { gathered: liveMaterials(runtime, baselineUids), refusals, leftoverEntityUids };
};

it('retires sawn_plank and equips Holdout starts with hand-built clamping workstations at crafting 0', () => {
  const { registry, start } = holdoutContext();
  expect(registry.recipes.has('sawn_plank')).toBe(false);
  expect(start.recipes).not.toContain('sawn_plank');
  expect(start.skills.crafting ?? 0).toBe(0);

  // Scope checks to hand-built clamping woodworking stations so unrelated future stations stay independent.
  const clampingWorkshopRecipes = start.recipes
    .map((id) => registry.recipes.get(id))
    .filter((recipe): recipe is NonNullable<typeof recipe> => {
      if (!(recipe && 'entity' in recipe.result)) {
        return false;
      }
      return (registry.furniture.get(recipe.result.entity)?.workstation?.qualities.clamping ?? 0) >= 1;
    });
  expect(clampingWorkshopRecipes.length).toBeGreaterThanOrEqual(2);

  const bonuses: number[] = [];
  for (const recipe of clampingWorkshopRecipes) {
    expect(recipe.workstation).toBeUndefined();
    expect(recipe.qualities.clamping).toBeUndefined();
    for (const quality of REQUIRED_WORKSHOP_QUALITIES) {
      expect(recipe.qualities[quality] ?? 0, `${recipe.id} requires ${quality}`).toBeGreaterThanOrEqual(1);
    }
    expect(
      recipe.components.some((group) => groupRequiresOnly(group, TIMBER_STOCK_ITEMS)),
      `${recipe.id} requires usable timber in every component selection`,
    ).toBe(true);
    expect(
      recipe.components.some((group) => groupRequiresOnly(group, FASTENER_STOCK_ITEMS)),
      `${recipe.id} requires fasteners in every component selection`,
    ).toBe(true);

    const entityId = (recipe.result as { entity: string }).entity;
    const workstation = registry.furniture.get(entityId)!.workstation!;
    expect(workstation.qualities.clamping ?? 0).toBeGreaterThanOrEqual(1);
    expect(workstation.qualities.hammering).toBeUndefined();
    expect(workstation.qualities.sawing).toBeUndefined();
    expect(workstation.workFactorBonus ?? 0).toBeGreaterThan(0);
    bonuses.push(workstation.workFactorBonus ?? 0);
  }
  expect(Math.min(...bonuses)).toBeLessThan(Math.max(...bonuses));
});

it('builds a workbench inside the compiled holdout_home compound from reachable worn yard tools and nonessential furniture without random loot', () => {
  const { registry, start, compiledHome } = holdoutContext();
  expect(templateGroundLootIssues(registry, compiledHome)).toEqual([]);

  const benchRecipe = registry.recipes.get('build_workbench');
  if (!(benchRecipe && 'entity' in benchRecipe.result)) {
    throw new Error('Holdout needs a build_workbench placement recipe');
  }
  const benchEntityType = benchRecipe.result.entity;
  for (const quality of REQUIRED_WORKSHOP_QUALITIES) {
    expect(benchRecipe.qualities[quality] ?? 0, `build_workbench requires ${quality}`).toBeGreaterThanOrEqual(1);
  }
  const requiredQualities = Object.entries(benchRecipe.qualities);
  const neededItemIds = new Set(
    benchRecipe.components.flatMap((group) => group.flatMap((choice) => ('item' in choice ? [choice.item] : []))),
  );
  expect(
    benchRecipe.components.some((group) => groupRequiresOnly(group, TIMBER_STOCK_ITEMS)),
    'build_workbench requires usable timber in every component selection',
  ).toBe(true);
  expect(
    benchRecipe.components.some((group) => groupRequiresOnly(group, FASTENER_STOCK_ITEMS)),
    'build_workbench requires fasteners in every component selection',
  ).toBe(true);

  // Fixed home ground loot supplies only worn tools (never raw material stockpiles).
  const fixedLootEntries = (compiledHome.groundLoot ?? []).flatMap((point) =>
    point.supply.kind === 'fixed' ? point.supply.items : [],
  );
  expect(fixedLootEntries.length).toBeGreaterThan(0);
  for (const entry of fixedLootEntries) {
    const def = registry.items.get(entry.item)!;
    expect(def.tool, `fixed home item ${entry.item} is a tool, not a stockpile`).toBeDefined();
    expect(entry.condition ?? 1, `fixed home tool ${entry.item} starts worn`).toBeLessThan(1);
    expect(neededItemIds.has(entry.item), `fixed home loot does not hand out ${entry.item} stock`).toBe(false);
  }

  const solidId = registry.blockIds.get(registry.blocks.find((block) => block.solid)!.id)!;
  const groundedHome = groundCompiledHome(compiledHome, solidId);

  const { runtime, doorOpenRefusals } = stampCompiledHome(registry, start, groundedHome, solidId);
  expect(doorOpenRefusals).toEqual([]);
  const reachable = reachableThroughOpenDoors(registry, runtime, groundedHome);
  expect(reachable.length).toBeGreaterThan(0);
  const yardToolStands = stageFixedGroundLoot(runtime, groundedHome, reachable);
  expect(
    yardToolStands.filter((group) => group.stand === undefined).map((group) => group.pos),
    'every fixed ground loot pile is reachable by walking from the entrance',
  ).toEqual([]);
  const allYardTools = yardToolStands.flatMap((group) => group.items);
  for (const [quality, requiredLevel] of requiredQualities) {
    const provided = Math.max(
      0,
      ...allYardTools.map((tool) => registry.items.get(tool.type)?.tool?.qualities?.[quality] ?? 0),
    );
    expect(provided, `reachable fixed yard tools satisfy ${quality} >= ${requiredLevel}`).toBeGreaterThanOrEqual(
      requiredLevel,
    );
  }

  const essentials = [...runtime.entities.all].filter((entity) => isShelterEssential(runtime, entity));
  expect(essentials.some((entity) => registry.furniture.get(entity.type)?.rest?.sleep === true)).toBe(true);
  expect(essentials.some((entity) => (registry.furniture.get(entity.type)?.serves ?? []).includes('heating'))).toBe(
    true,
  );

  const salvageCandidates = [...runtime.entities.all]
    .filter(
      (entity) =>
        !isShelterEssential(runtime, entity) &&
        (registry.furniture.get(entity.type)?.takeApart?.yield?.yields ?? []).some((o) => neededItemIds.has(o.item)),
    )
    .flatMap((entity) => {
      const stand = reachable.find((pos) => {
        moveBodyTo(runtime, pos);
        return runtime.inventory.canReachEntity(entity);
      });
      return stand ? [{ entity, stand }] : [];
    });
  expect(salvageCandidates.length).toBeGreaterThan(0);

  // Before walking out to the apron for tools, a tool-gated nonessential piece refuses cleanly.
  const gatedCandidate = salvageCandidates.find(
    ({ entity }) => Object.keys(registry.furniture.get(entity.type)?.takeApart?.yield?.qualities ?? {}).length > 0,
  );
  expect(gatedCandidate, 'compiled holdout_home has a reachable tool-gated salvage piece').toBeDefined();
  moveBodyTo(runtime, gatedCandidate!.stand);
  const firstSalvageQuality = Object.keys(
    registry.furniture.get(gatedCandidate!.entity.type)!.takeApart!.yield!.qualities!,
  )[0]!;
  expect(runtime.session.crafting.previewTakeApartEntity(gatedCandidate!.entity.uid).refusal).toMatchObject({
    key: 'toolNotInReach',
    slots: { quality: firstSalvageQuality },
  });

  const stagingStand = yardToolStands[0]!.stand!;
  for (const group of yardToolStands.slice(1)) {
    carryItems(runtime, group.items, group.stand!, stagingStand);
  }
  const baselineUids = new Set([...runtime.inventory.items()].map(({ item }) => item.uid));
  const {
    gathered: gatheredMaterials,
    refusals: salvageRefusals,
    leftoverEntityUids,
  } = salvageForRecipe(runtime, {
    components: benchRecipe.components,
    candidates: salvageCandidates,
    yardTools: allYardTools,
    baselineUids,
    stagingStand,
  });
  expect(salvageRefusals).toEqual([]);
  expect(leftoverEntityUids).toEqual([]);
  const gatheredCounts = countAvailable(gatheredMaterials);
  expect(countMatching(gatheredCounts, TIMBER_STOCK_ITEMS), 'salvage supplies usable timber').toBeGreaterThan(0);
  expect(countMatching(gatheredCounts, FASTENER_STOCK_ITEMS), 'salvage supplies fasteners').toBeGreaterThan(0);
  expect(
    recipeComponentsMet(benchRecipe.components, gatheredCounts),
    'nonessential reachable holdout_home furniture yields enough materials for build_workbench',
  ).toBe(true);
  for (const essential of essentials) {
    expect(runtime.entities.byUid(essential.uid), `shelter essential ${essential.type} stays untouched`).toBe(
      essential,
    );
  }

  const benchDef = registry.furniture.get(benchEntityType)!;
  const chosenPlacement = findOpenPlacement(runtime, {
    recipeId: benchRecipe.id,
    entitySize: benchDef.size,
    bounds: groundedHome.size,
    stagingStand,
    reachable,
    liveWorkItems: () => [...allYardTools, ...liveMaterials(runtime, baselineUids)],
  });
  expect(chosenPlacement, 'holdout_home has a reachable clear spot for build_workbench').toBeDefined();
  const { stand: buildStand, spot: benchSpot } = chosenPlacement!;

  const farStand = reachable.find((pos) => {
    moveBodyTo(runtime, buildStand);
    return dropSpots(cellUnder(pos)).every((spot) => !runtime.inventory.canReach(spot));
  });
  expect(farStand, 'compound has an out-of-reach spot to test missing tools').toBeDefined();

  const qualityProbes = probeToolQualityRefusals(runtime, {
    recipeId: benchRecipe.id,
    requiredQualities,
    yardTools: allYardTools,
    buildStand,
    farStand: farStand!,
    benchSpot,
  });
  expect(qualityProbes).toEqual(
    requiredQualities.map(([quality]) => ({
      quality,
      hasProvider: true,
      previewRefusal: expect.objectContaining({ key: 'toolNotInReach', slots: { quality } }),
      placeRefusal: expect.objectContaining({ key: 'toolNotInReach', slots: { quality } }),
    })),
  );

  moveBodyTo(runtime, buildStand);
  const beforeBuildCounts = countAvailable(liveMaterials(runtime, baselineUids));
  expect(runtime.session.crafting.previewPlacement(benchRecipe.id, benchSpot).refusal).toBeUndefined();
  expect(runtime.session.crafting.place(benchRecipe.id, benchSpot)).toBeUndefined();
  const buildJob = runtime.sim.actions.job;
  if (buildJob?.jobType !== 'craft') {
    throw new Error('Expected craft job for workbench placement');
  }
  finishWork(runtime, buildJob.workUid);
  const afterBuildCounts = countAvailable(liveMaterials(runtime, baselineUids));
  expect(
    countMatching(beforeBuildCounts, TIMBER_STOCK_ITEMS) - countMatching(afterBuildCounts, TIMBER_STOCK_ITEMS),
    'building workbench consumes usable timber',
  ).toBeGreaterThan(0);
  expect(
    countMatching(beforeBuildCounts, FASTENER_STOCK_ITEMS) - countMatching(afterBuildCounts, FASTENER_STOCK_ITEMS),
    'building workbench consumes fasteners',
  ).toBeGreaterThan(0);

  const builtBench = [...runtime.entities.all].find(
    (entity) => entity.type === benchEntityType && entity.pos.every((coord, axis) => coord === benchSpot.pos[axis]),
  );
  expect(builtBench, 'workbench stands at its placed compound spot after crafting from home salvage').toBeDefined();
});
