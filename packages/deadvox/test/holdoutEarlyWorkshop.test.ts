import { CanonicalTerrain } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import { templateGroundLootIssues } from '@skelly/engine/internal/core/templateSpatial.ts';
import { type CompiledTemplate, compileAssembly } from '@skelly/engine/internal/core/templates.ts';
import { createWorldPlacement } from '@skelly/engine/internal/core/worldPlacement.ts';
import { BLOCK_SIZE, type BlockEntity, type Vec3 } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { startupContent } from './baseRegistry.ts';
import { fixtureTerrain } from './fixtures/terrain.ts';
import { createRuntime, type Runtime } from './snapshotTestSupport.ts';

const BULK_STOCKPILE_ITEMS = new Set([
  'wooden_plank',
  'nails',
  'sheet_metal',
  'sheet_metal_small',
  'scrap_metal',
  'wooden_beam',
  'wooden_post',
]);
const NONESSENTIAL_SALVAGE_PIECES = ['wardrobe', 'kitchen_table', 'shelf'] as const;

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

const fixedHomeLoot = (compiledHome: CompiledTemplate) =>
  (compiledHome.groundLoot ?? []).flatMap((point) => (point.supply.kind === 'fixed' ? point.supply.items : []));

const pieceCountsOf = (compiledHome: CompiledTemplate) => {
  const counts = new Map<string, number>();
  for (const piece of compiledHome.pieces) {
    counts.set(piece.furniture, (counts.get(piece.furniture) ?? 0) + 1);
  }
  return counts;
};

const placeFloor = (runtime: Runtime) => {
  const floor = runtime.inventory.registry.blockIds.get(
    runtime.inventory.registry.blocks.find((block) => block.solid)!.id,
  )!;
  for (let x = -16; x <= 16; x++) {
    for (let z = -6; z <= 6; z++) {
      runtime.world.setBlock(x, 0, z, floor);
    }
  }
};

const clearHands = (runtime: Runtime) => {
  for (const held of [runtime.inventory.hands.left, runtime.inventory.hands.right]) {
    if (held && !runtime.inventory.consume(held)) {
      throw new Error('Fixture hands did not empty');
    }
  }
};

const placePiece = (runtime: Runtime, type: string, pos: Vec3): BlockEntity => {
  const def = runtime.inventory.registry.furniture.get(type)!;
  const placed = runtime.inventory.furnish({ type, pos, size: [...def.size], facing: 'n' });
  if (!placed) {
    throw new Error(`Could not place fixture ${type}`);
  }
  return placed;
};

const finishWork = (runtime: Runtime, workUid: number) => {
  const item = runtime.inventory.itemByUid(workUid);
  if (!item?.work) {
    throw new Error('Expected active work item');
  }
  runtime.sim.scheduler.advance((item.work.duration - item.work.elapsed) / runtime.sim.clock.ratio + 1);
};

it('retires sawn_plank and equips Holdout starts with the Stage 1 workshop recipes at crafting 0', () => {
  const { registry, start } = holdoutContext();
  expect(registry.recipes.has('sawn_plank')).toBe(false);
  expect(start.recipes).not.toContain('sawn_plank');
  expect(start.recipes).toContain('build_workbench');
  expect(start.recipes).toContain('build_sawhorse');
  expect(start.skills.crafting ?? 0).toBe(0);

  const workbench = registry.furniture.get('workbench')!;
  const sawhorse = registry.furniture.get('sawhorse')!;
  expect(workbench.workstation?.qualities).toEqual({ clamping: 1 });
  expect(workbench.workstation?.workFactorBonus ?? 0).toBeGreaterThan(0);
  expect(sawhorse.workstation?.qualities).toEqual({ clamping: 1 });
  expect(sawhorse.workstation?.workFactorBonus ?? 0).toBeGreaterThan(0);
  expect(sawhorse.workstation!.workFactorBonus!).toBeLessThan(workbench.workstation!.workFactorBonus!);
});

it('places worn fixed hand tools in holdout_home without bulk stockpiles and passes ground-loot spatial checks', () => {
  const { registry, compiledHome } = holdoutContext();
  expect(templateGroundLootIssues(registry, compiledHome)).toEqual([]);

  const fixedItems = fixedHomeLoot(compiledHome);
  const fixedSaw = fixedItems.find((entry) => entry.item === 'hand_saw');
  const fixedHammer = fixedItems.find((entry) => entry.item === 'hammer');
  expect(fixedSaw, 'holdout_home provides a non-random worn hand saw').toBeDefined();
  expect(fixedHammer, 'holdout_home provides a non-random worn hammer').toBeDefined();
  expect(fixedSaw!.condition ?? 1).toBeLessThan(1);
  expect(fixedHammer!.condition ?? 1).toBeLessThan(1);
  expect(fixedItems.filter((entry) => BULK_STOCKPILE_ITEMS.has(entry.item))).toEqual([]);

  const pieceCounts = pieceCountsOf(compiledHome);
  for (const type of NONESSENTIAL_SALVAGE_PIECES) {
    expect(pieceCounts.get(type) ?? 0, `holdout_home places nonessential ${type}`).toBeGreaterThanOrEqual(1);
  }
  expect(pieceCounts.get('bed') ?? 0, 'beds stay untouched as shelter essentials').toBeGreaterThanOrEqual(1);
  expect(pieceCounts.get('wood_stove') ?? 0, 'wood stove stays untouched as shelter essential').toBeGreaterThanOrEqual(
    1,
  );
});

it('builds a workbench at crafting 0 from worn yard hand tools and nonessential home furniture without random loot', () => {
  const { registry, start, compiledHome } = holdoutContext();
  for (const recipeId of ['build_workbench', 'build_sawhorse'] as const) {
    const recipe = registry.recipes.get(recipeId)!;
    expect(recipe.workstation).toBeUndefined();
    expect(recipe.qualities.clamping).toBeUndefined();
    expect(Object.keys(recipe.qualities).every((quality) => quality === 'hammering' || quality === 'sawing')).toBe(
      true,
    );
  }

  const fixedItems = fixedHomeLoot(compiledHome);
  const yardTools = [
    fixedItems.find((entry) => entry.item === 'hand_saw')!,
    fixedItems.find((entry) => entry.item === 'hammer')!,
  ];

  const runtime = createRuntime(undefined, false, undefined, { registry, spawn: [0, 1, 0] });
  placeFloor(runtime);
  const solidId = registry.blockIds.get(registry.blocks.find((block) => block.solid)!.id)!;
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
  clearHands(runtime);
  runtime.session.character.initializeProgression(start.skills, start.recipes);

  // Place ONLY nonessential breached-house furniture (no shelter structure, beds, stove, or random loot).
  const wardrobe = placePiece(runtime, 'wardrobe', [2, 1, -2]);
  const table = placePiece(runtime, 'kitchen_table', [2, 1, 2]);
  const shelf = placePiece(runtime, 'shelf', [-3, 1, -2]);

  // Without the yard hammer in reach, prying planks from the wardrobe refuses cleanly.
  expect(runtime.session.crafting.previewTakeApartEntity(wardrobe.uid).refusal).toMatchObject({
    key: 'toolNotInReach',
    slots: { quality: 'hammering' },
  });

  for (const fixed of yardTools) {
    const created = runtime.inventory.create(fixed.item, fixed.count ?? 1, fixed.condition ?? 1);
    if (!runtime.inventory.add(created, { kind: 'pile', pos: [0, 1, 0] })) {
      throw new Error(`Could not stage fixed yard tool ${fixed.item}`);
    }
  }

  for (const piece of [wardrobe, table, shelf]) {
    expect(runtime.session.crafting.takeApartEntity(piece.uid)).toBeUndefined();
    finishWork(runtime, piece.work!.uid);
    expect(runtime.entities.byUid(piece.uid)).toBeUndefined();
  }

  const benchSpot = { kind: 'entity' as const, pos: [2, 1, 1] as Vec3, facing: 'n' as const };
  expect(runtime.session.crafting.previewPlacement('build_workbench', benchSpot).refusal).toBeUndefined();
  expect(runtime.session.crafting.place('build_workbench', benchSpot)).toBeUndefined();
  const buildJob = runtime.sim.actions.job;
  if (buildJob?.jobType !== 'craft') {
    throw new Error('Expected craft job for workbench placement');
  }
  finishWork(runtime, buildJob.workUid);

  const builtBench = [...runtime.entities.all].find((entity) => entity.type === 'workbench');
  expect(builtBench, 'workbench stands after crafting from home salvage and yard tools').toBeDefined();
});
