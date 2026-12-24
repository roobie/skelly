import { CanonicalTerrain } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import type { RecipeDef } from '@skelly/engine/internal/core/content.ts';
import type { Vec3 } from '@skelly/engine/internal/core/coords.ts';
import { coreMessage, RefusalError } from '@skelly/engine/internal/core/coreText.ts';
import { craftActionHooks } from '@skelly/engine/internal/core/craftWork.ts';
import { snapshotItem } from '@skelly/engine/internal/core/items.ts';
import { rotationOf } from '@skelly/engine/internal/core/orientation.ts';
import type { Body } from '@skelly/engine/internal/core/physics.ts';
import { createSupport, terrainSupportView } from '@skelly/engine/internal/core/structureSupport.ts';
import { gameMinutes, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { placementCells, type WorldDestination } from '@skelly/engine/internal/core/worldDestination.ts';
import { createWorldPlacement } from '@skelly/engine/internal/core/worldPlacement.ts';
import { isReplayActionPayload } from '@skelly/engine/internal/game/replayCommands.ts';
import { CraftCommands, doorPlan, HandlingQueue, Inventory } from '@skelly/engine/inventory';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE } from '@skelly/engine/session';
import { bindReach, Character } from '@skelly/engine/sim';
import { World } from '@skelly/engine/world';
import { contentLookup } from '@skelly/presentation/ui';
import { expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { fixtureBlockMaterial } from './blockMaterialFixture.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { fixtureTerrain } from './fixtures/terrain.ts';
import { bluntBlowLanding } from './pieceBlows.ts';
import { Simulation } from './simulationFixture.ts';
import { encodeFixture, formatVersion } from './snapshotTestSupport.ts';

const STOCK = 'placement_stock';
const BLOCK = 'placement_block';
const CHAR = 'placement_char';
const PIECE = 'placement_piece';
const CELL_RECIPE = 'placement_cell_recipe';
const ENTITY_RECIPE = 'placement_entity_recipe';
const BOARD_RECIPE = 'placement_board_recipe';
const WINDOW_BOARD_RECIPE = 'placement_window_board_recipe';
const CURTAIN_RECIPE = 'placement_curtain_recipe';
const DOOR = 'placement_door';
const BOARDING = 'placement_boarding';
const BEAM_X = 'placement_beam_x';
const BEAM_Z = 'placement_beam_z';
const BEAM_RECIPE = 'placement_beam_recipe';
const ITEM_RECIPE = 'placement_item_recipe';
/** On the fixture ground, whose top row is y = 0, so the placed cell stands on natural terrain. */
const CELL: WorldDestination = { kind: 'cell', pos: [1, 1, 0] };
const SPOT: WorldDestination = { kind: 'entity', pos: [1.25, 2, 0.25], facing: 'e' };
const BLOCK_SIZE = 0.5;
const registry = baseRegistry();
const coverOf = (fits: 'door' | 'window', curtain: boolean) =>
  [...registry.boardings.values()].find((def) => def.fits === fits && (def.curtain !== undefined) === curtain)!.id;
const WINDOW = [...registry.furniture.values()].find((def) => def.window?.initialPane === 'intact')!.id;
registry.items.set(STOCK, {
  id: STOCK,
  name: 'Fixture stock',
  stack: 16,
  category: 'material',
  size: [1, 1],
  weight: 1,
  workInProgress: false,
});
registry.blockIds.set(BLOCK, registry.blocks.length);
registry.blockMaterials.set('placement_material', {
  ...fixtureBlockMaterial(BLOCK),
  id: 'placement_material',
  span: 0,
});
registry.blocks.push({
  id: BLOCK,
  name: 'Fixture block',
  material: 'placement_material',
  solid: true,
  color: '#888888',
});
for (const [id, axis] of [
  [BEAM_X, 'x'],
  [BEAM_Z, 'z'],
] as const) {
  registry.blockIds.set(id, registry.blocks.length);
  registry.blocks.push({
    id,
    name: 'Fixture beam',
    material: 'placement_material',
    solid: true,
    color: '#888888',
    loadPath: { kind: 'beam', axis, span: BLOCK_SIZE * 4 },
  });
}
registry.blockMaterials.set(CHAR, {
  ...fixtureBlockMaterial(BLOCK),
  id: CHAR,
  span: 0,
  crumblesUnderLoad: true,
});
registry.recipes.set(BEAM_RECIPE, {
  id: BEAM_RECIPE,
  result: { block: BEAM_X, count: 1 },
  facingBlocks: { x: BEAM_X, z: BEAM_Z },
  category: 'repair_structures',
  tags: [],
  searchTerms: [],
  timeGameMinutes: gameMinutes(1),
  skills: {},
  qualities: {},
  components: [[{ item: STOCK, count: 2 }]],
} satisfies RecipeDef);
registry.blockIds.set(CHAR, registry.blocks.length);
registry.blocks.push({ id: CHAR, name: 'Fixture char', material: CHAR, solid: true, color: '#222222' });
registry.furniture.set(PIECE, {
  id: PIECE,
  name: 'Fixture piece',
  size: [1, 1, 1],
  color: '#888888',
  material: [...registry.furnitureMaterials.keys()][0]!,
  breach: { minimumStrength: 1, durability: 10 },
});
registry.furniture.set(DOOR, {
  id: DOOR,
  name: 'Fixture door',
  size: [2, 4, 1],
  color: '#888888',
  material: [...registry.furnitureMaterials.keys()][0]!,
  breach: { minimumStrength: 1, durability: 10 },
  door: { handlingSimSeconds: simSeconds(0.5), methods: {} },
});
registry.boardings.set(BOARDING, {
  id: BOARDING,
  name: 'Fixture boarding',
  fits: 'door',
  color: '#888888',
  thicknessBlocks: 0.1,
  boards: [{ from: 0, height: 1 }],
  takeApart: {
    timeGameMinutes: gameMinutes(1),
    skill: 'crafting',
    yields: [{ item: STOCK, count: 2, fractions: [1], rounding: 'floor' }],
  },
});
for (const [id, result] of [
  [CELL_RECIPE, { block: BLOCK, count: 1 }],
  [ENTITY_RECIPE, { entity: PIECE, count: 1 }],
  [BOARD_RECIPE, { boarding: BOARDING, count: 1 }],
  [WINDOW_BOARD_RECIPE, { boarding: coverOf('window', false), count: 1 }],
  [CURTAIN_RECIPE, { boarding: coverOf('window', true), count: 1 }],
  [ITEM_RECIPE, { item: STOCK, count: 1 }],
] as const) {
  registry.recipes.set(id, {
    id,
    result,
    category: 'repair_structures',
    tags: [],
    searchTerms: [],
    timeGameMinutes: gameMinutes(1),
    skills: {},
    qualities: {},
    components: [[{ item: STOCK, count: 2 }]],
  } satisfies RecipeDef);
}
const scale = { blockSize: BLOCK_SIZE, minCy: 0, maxCy: 0 };
const evaluator = fixtureTerrain({
  scale,
  floor: 0,
  blocks: Object.fromEntries(
    ['grass', 'dirt', 'rock', 'sand', 'water'].map((key) => [key, registry.blockIds.get(BLOCK)!]),
  ) as never,
});
interface Saved {
  inventory: ReturnType<Inventory['snapshotState']>;
  columns: ReturnType<World['snapshotColumns']>;
  sim: ReturnType<Simulation['snapshotState']>;
  action: ReturnType<Simulation['actions']['snapshotState']>;
}
const make = (saved?: Saved, onTerrainEdited?: (chunks: Vec3[]) => void) => {
  const world = new World();
  if (saved) {
    world.restoreColumns(saved.columns, (id) => registry.blockIds.get(id)!);
  }
  const terrain = new CanonicalTerrain(world, evaluator);
  const character = new Character(registry);
  character.initializeProgression({}, [
    CELL_RECIPE,
    ENTITY_RECIPE,
    BOARD_RECIPE,
    WINDOW_BOARD_RECIPE,
    CURTAIN_RECIPE,
    BEAM_RECIPE,
  ]);
  const inventory = saved
    ? Inventory.restoreState(registry, saved.inventory, undefined, { character })
    : new Inventory(registry, undefined, undefined, character);
  const sim = new Simulation({ seed: 1 });
  const position: [number, number, number] = [0, 2, 0];
  const bodies: Body[] = [];
  const reach = bindReach({
    chestHeightMetres: FIXTURE_CHEST_METRES,
    inventory,
    position,
    blockSize: scale.blockSize,
    clock: BASE_CLOCK,
  });
  inventory.worldPlacement = createWorldPlacement({
    inventory,
    terrain,
    bodies: () => bodies,
    ...(onTerrainEdited === undefined ? {} : { onTerrainEdited }),
  });
  const hooks = craftActionHooks(inventory, character, reach, { feet: () => position, calendar: () => sim.calendar });
  sim.actions.craft = hooks;
  if (saved) {
    sim.restoreState(saved.sim);
    sim.actions.restoreState(saved.action);
    sim.paused = false;
  } else {
    for (const condition of [0.4, 0.7]) {
      if (!inventory.add(inventory.create(STOCK, 1, condition), { kind: 'pile', pos: position })) {
        throw new Error('Fixture stock did not fit');
      }
    }
  }
  const commands = new CraftCommands({ inventory, character, sim, queue: new HandlingQueue(inventory), reach });
  return { world, terrain, inventory, sim, commands, hooks, bodies, position };
};
const save = (r: ReturnType<typeof make>): Saved =>
  JSON.parse(
    JSON.stringify({
      inventory: r.inventory.snapshotState(),
      columns: r.world.snapshotColumns((id) => registry.blocks[id]!.id),
      sim: r.sim.snapshotState(),
      action: r.sim.actions.snapshotState(),
    }),
  );
const start = (r: ReturnType<typeof make>, entity = false) => {
  const refusal = r.commands.place(entity ? ENTITY_RECIPE : CELL_RECIPE, entity ? SPOT : CELL);
  if (refusal) {
    throw new Error(JSON.stringify(refusal));
  }
  const work = r.inventory.hands.right;
  if (!work?.work) {
    throw new Error('Expected placement work in hand');
  }
  return work;
};
const finish = (r: ReturnType<typeof make>, uid: number) => {
  const work = r.inventory.itemByUid(uid)?.work;
  if (!work) {
    throw new Error('Expected live work');
  }
  r.sim.scheduler.advance((work.duration - work.elapsed) / r.sim.clock.ratio + 1);
};

it.each(['terrain', 'piece', 'contents', 'body'] as const)(
  'refuses placement over %s without escrow or publishing scratch terrain',
  (obstacle) => {
    const r = make();
    if (obstacle === 'terrain') {
      r.terrain.ensureCell(...CELL.pos);
      r.world.setBlock(...CELL.pos, registry.blockIds.get(BLOCK)!);
    }
    if (obstacle === 'piece') {
      r.inventory.entities.add({ type: PIECE, pos: CELL.pos, size: [1, 1, 1], facing: 'n' });
    }
    if (obstacle === 'contents') {
      expect(r.inventory.add(r.inventory.create(STOCK), { kind: 'pile', pos: CELL.pos })).toBe(true);
    }
    if (obstacle === 'body') {
      r.bodies.push({ pos: [1.5, 1, 0.5], vel: [0, 0, 0], halfWidth: 0.25, height: 2, onGround: true });
    }
    const before = save(r);
    expect(r.commands.place(CELL_RECIPE, CELL)).toBeTruthy();
    expect(save(r)).toEqual(before);
  },
);

it.each([
  ['east', 'e', BEAM_X],
  ['north', 'n', BEAM_Z],
] as const)('places a beam on the %s-facing axis', (_name, facing, expected) => {
  const r = make();
  const axis = facing === 'e' ? 'x' : 'z';
  const destination: WorldDestination = { kind: 'run', pos: CELL.pos, axis, length: 1 };
  for (const side of [-1, 1]) {
    const bearing: Vec3 = [...CELL.pos];
    bearing[axis === 'x' ? 0 : 2] += side;
    r.terrain.ensureCell(...bearing);
    r.world.setBlock(...bearing, registry.blockIds.get(BLOCK)!);
  }
  expect(r.commands.beamRun(BEAM_RECIPE, CELL.pos, axis)).toEqual(destination);
  expect(r.commands.pickingAdmission(BEAM_RECIPE).refusal).toBeUndefined();
  expect(r.commands.pickingCanTurn(destination)).toBe(true);
  expect(r.commands.pickingCanTurn(CELL)).toBe(false);
  expect(r.commands.place(BEAM_RECIPE, { kind: 'cell', pos: CELL.pos })).toBeTruthy();
  expect(r.commands.place(BEAM_RECIPE, destination)).toBeUndefined();
  finish(r, r.inventory.hands.right!.uid);
  expect(r.terrain.getBlock(...CELL.pos)).toBe(registry.blockIds.get(expected));
});

it('publishes a completed block placement for remeshing', () => {
  const edited: Vec3[][] = [];
  const r = make(undefined, (chunks) => edited.push(chunks));
  finish(r, start(r).uid);
  expect(edited.some((chunks) => chunks.length > 0)).toBe(true);
});

it('refuses a run without two bearings', () => {
  const r = make();
  const destination: WorldDestination = { kind: 'run', pos: [1, 3, 0], axis: 'x', length: 3 };
  const refusal = r.commands.previewPlacement(BEAM_RECIPE, destination).refusal!;
  expect(refusal.key).toBe('placementBothEndsUnsupported');
  const cells = [...placementCells({ pos: destination.pos, size: [destination.length, 1, 1] })];
  expect(refusal.cells).toEqual(
    cells.filter((cell) => cell[0] === destination.pos[0] || cell[0] === destination.pos[0] + destination.length - 1),
  );
  expect(refusal.cells.length).toBeGreaterThan(0);
});

it('names a missing bearing relative to the player rather than the run axis', () => {
  const r = make();
  const destination: WorldDestination = { kind: 'run', pos: [1, 3, 0], axis: 'x', length: 3 };
  const bearing: Vec3 = [destination.pos[0] - 1, destination.pos[1], destination.pos[2]];
  r.terrain.ensureCell(...bearing);
  r.world.setBlock(...bearing, registry.blockIds.get(BLOCK)!);
  const refusal = () => r.inventory.worldPlacement!.refusal(registry.recipes.get(BEAM_RECIPE)!, destination)!;
  expect(refusal()).toMatchObject({
    key: 'beamUnsupported',
    slots: { part: coreMessage(registry, 'placementFarEnd') },
  });
  r.position[0] = destination.pos[0] + destination.length + 1;
  expect(refusal()).toMatchObject({
    key: 'beamUnsupported',
    slots: { part: coreMessage(registry, 'placementNearEnd') },
  });
});

it('refuses invalid non-integer run lengths without throwing before placement validation', () => {
  const r = make();
  const invalid: WorldDestination = { kind: 'run', pos: [1, 3, 0], axis: 'x', length: 1.5 };
  expect(() => r.commands.previewPlacement(BEAM_RECIPE, invalid)).not.toThrow();
  expect(r.commands.previewPlacement(BEAM_RECIPE, invalid).refusal).toBeDefined();
  expect(() => r.commands.place(BEAM_RECIPE, invalid)).not.toThrow();
  expect(r.commands.place(BEAM_RECIPE, invalid)).toBeDefined();
});

const beamBay = (length = 3, voidBelow = false, stockCount = length * 2) => {
  const r = make();
  r.position.splice(0, 3, 2, 4, 0);
  for (const x of [0, length + 1]) {
    for (const y of [1, 2, 3]) {
      r.terrain.ensureCell(x, y, 0);
      r.world.setBlock(x, y, 0, registry.blockIds.get(BLOCK)!);
      r.world.support.markPlaced([x, y, 0]);
    }
  }
  const cells: Vec3[] = Array.from({ length }, (_, i) => [i + 1, 3, 0]);
  if (voidBelow) {
    for (const [x] of cells) {
      r.terrain.ensureCell(x, 0, 0);
      r.world.setBlock(x, 0, 0, 0);
    }
  }
  if (!r.inventory.add(r.inventory.create(STOCK, stockCount), { kind: 'pile', pos: r.position })) {
    throw new Error('Fixture stock did not fit');
  }
  const destination = r.commands.beamRun(BEAM_RECIPE, [2, 3, 0], 'x');
  return { r, cells, destination };
};

it('admits a whole run from one reachable end, including over a void', () => {
  const { r, cells, destination } = beamBay(4, true);
  const tuning = r.inventory.registry.inventory.values().next().value!;
  r.position.splice(
    0,
    3,
    cells[0]![0] - tuning.reachMetres / BLOCK_SIZE + 0.5,
    cells[0]![1] - FIXTURE_CHEST_METRES / BLOCK_SIZE,
    0,
  );
  expect(cells.some((cell) => r.inventory.canReachCell(cell))).toBe(true);
  expect(cells.some((cell) => !r.inventory.canReachCell(cell))).toBe(true);
  expect(r.inventory.worldPlacement!.refusal(registry.recipes.get(BEAM_RECIPE)!, destination)).toBeUndefined();
});

it('admits a large piece from one reachable corner', () => {
  const r = make();
  const piece = { ...registry.furniture.get(PIECE)!, id: 'placement_large_piece', size: [12, 1, 3] as Vec3 };
  registry.furniture.set(piece.id, piece);
  const recipe: RecipeDef = { ...registry.recipes.get(ENTITY_RECIPE)!, result: { entity: piece.id, count: 1 } };
  const destination = { kind: 'entity' as const, pos: [3, 2, 0] as Vec3, facing: 'n' as const };
  const cells = [...placementCells({ pos: destination.pos, size: piece.size })];
  expect(cells.some((cell) => r.inventory.canReachCell(cell))).toBe(true);
  expect(cells.some((cell) => !r.inventory.canReachCell(cell))).toBe(true);
  expect(r.inventory.worldPlacement!.refusal(recipe, destination)).toBeUndefined();
});

it('carries the same failing reach cells through admission, work, resume and completion', () => {
  const { r, cells, destination } = beamBay();
  const preview = r.commands.previewPlacement(BEAM_RECIPE, destination).result!;
  if (!('plan' in preview)) {
    throw new Error('Expected admitted fixture');
  }
  expect(r.commands.place(BEAM_RECIPE, destination)).toBeUndefined();
  const work = r.inventory.hands.right!;
  r.position[0] += 100;
  const refusal = r.inventory.worldPlacement!.refusal(registry.recipes.get(BEAM_RECIPE)!, destination, work)!;
  expect(refusal.key).toBe('outOfReach');
  expect(refusal.cells).toEqual(cells.filter((cell) => !r.inventory.canReachCell(cell)));
  expect(refusal.cells.length).toBeGreaterThan(0);
  expect(r.hooks.admit({ ...preview.plan, destination })).toEqual(refusal);
  expect(r.hooks.validate(work.uid)).toEqual(refusal);
  r.sim.actions.stop();
  expect(r.sim.actions.resume()).toEqual(refusal);
  try {
    r.hooks.finish(work.uid);
    throw new Error('Unreachable finish was admitted');
  } catch (error) {
    expect(error).toBeInstanceOf(RefusalError);
    expect((error as RefusalError).refusal).toEqual(refusal);
  }
  expect(work.work).toBeDefined();
});

it('stops work when the player leaves reach of every cell', () => {
  const { r, destination } = beamBay();
  expect(r.commands.place(BEAM_RECIPE, destination)).toBeUndefined();
  const work = r.inventory.hands.right!;
  const before = work.work!.elapsed;
  r.position[0] += 100;
  finish(r, work.uid);
  expect(r.sim.actions.job?.stopped).toBe(true);
  expect(work.work!.elapsed).toBe(before);
  expect(work.work!.components.length).toBeGreaterThan(0);
});

it('names only taken cells rather than colouring the rest of the run as taken', () => {
  const { r, cells, destination } = beamBay();
  const taken = cells.at(-1)!;
  r.terrain.ensureCell(...taken);
  r.world.setBlock(...taken, registry.blockIds.get(BLOCK)!);
  const refusal = r.commands.previewPlacement(BEAM_RECIPE, destination).refusal!;
  expect(refusal.key).toBe('placementTaken');
  expect(refusal.cells).toEqual(cells.filter((cell) => r.terrain.getBlock(...cell) !== 0));
  expect(refusal.cells.length).toBeGreaterThan(0);
  expect(refusal.cells.length).toBeLessThan(cells.length);
});

it('spends the multiplied stock once and publishes every run cell together after saved unfinished work', () => {
  const { r, cells, destination } = beamBay();
  const single = r.commands.preview(BEAM_RECIPE)!;
  const preview = r.commands.previewPlacement(BEAM_RECIPE, destination).result!;
  if (!('plan' in single && 'plan' in preview)) {
    throw new Error('Expected plans');
  }
  expect(preview.plan.work).toBe(single.plan.work * cells.length);
  const stock = () =>
    [...r.inventory.items()]
      .filter(({ item }) => item.type === STOCK && r.inventory.locate(item)?.kind === 'pile')
      .reduce((sum, { item }) => sum + item.count, 0);
  const before = stock();
  expect(r.commands.place(BEAM_RECIPE, destination)).toBeUndefined();
  expect(stock()).toBe(before - cells.length * 2);
  expect(cells.every((cell) => r.terrain.getBlock(...cell) === 0)).toBe(true);
  const { uid } = r.inventory.hands.right!;
  r.sim.actions.stop();
  const publications: number[][] = [];
  const restored = make(save(r), () => publications.push(cells.map((cell) => restored.terrain.getBlock(...cell))));
  const work = restored.inventory.itemByUid(uid)!;
  expect(work.work?.kind === 'craft' && work.work.destination).toEqual(destination);
  for (const cell of cells) {
    expect(
      restored.inventory.worldPlacement!.refusal(registry.recipes.get(CELL_RECIPE)!, { kind: 'cell', pos: cell }),
    ).toBeTruthy();
  }
  expect(restored.commands.act(uid, 'continue')).toBeUndefined();
  finish(restored, uid);
  expect(cells.every((cell) => restored.terrain.getBlock(...cell) === registry.blockIds.get(BEAM_X))).toBe(true);
  expect(cells.every((cell) => restored.world.support.isPlaced(cell))).toBe(true);
  expect(publications).toEqual([cells.map(() => registry.blockIds.get(BEAM_X))]);
  const remaining = [...restored.inventory.items()]
    .filter(({ item }) => item.type === STOCK)
    .reduce((sum, { item }) => sum + item.count, 0);
  expect(remaining).toBe(before - cells.length * 2);
});

it('stops the aimed run at an existing beam and judges their combined line', () => {
  const { r, cells } = beamBay();
  r.terrain.ensureCell(...cells[0]!);
  r.world.setBlock(...cells[0]!, registry.blockIds.get(BEAM_X)!);
  const destination = r.commands.beamRun(BEAM_RECIPE, cells[1]!, 'x');
  expect(destination).toEqual({ kind: 'run', pos: cells[1], axis: 'x', length: cells.length - 1 });
  expect(r.commands.place(BEAM_RECIPE, destination)).toBeUndefined();
  finish(r, r.inventory.hands.right!.uid);
  const support = createSupport(registry, terrainSupportView(r.terrain));
  expect(cells.every((cell) => support.holds(cell))).toBe(true);
});

it.each([false, true])(
  'refuses a line beyond its content span before spending anything (existing end=%s)',
  (existing) => {
    const span = registry.blocks[registry.blockIds.get(BEAM_X)!]!.loadPath!;
    if (span.kind !== 'beam') {
      throw new Error('Expected beam');
    }
    const { r, cells } = beamBay(Math.floor(span.span! / BLOCK_SIZE) + 1);
    if (existing) {
      for (const cell of cells.slice(0, 2)) {
        r.terrain.ensureCell(...cell);
        r.world.setBlock(...cell, registry.blockIds.get(BEAM_X)!);
      }
    }
    const destination = r.commands.beamRun(BEAM_RECIPE, cells[existing ? 2 : 0]!, 'x');
    const before = save(r);
    const refusal = r.commands.place(BEAM_RECIPE, destination);
    expect(refusal).toMatchObject({ key: 'beamTooLong' });
    if (typeof refusal === 'string') {
      throw new Error('World refusal lost its facts');
    }
    const displayed = refusal?.detail?.match(/\d+(?:\.\d+)?/g);
    expect(Number(displayed?.[0])).toBeGreaterThan(Number(displayed?.[1]));
    expect(save(r)).toEqual(before);
  },
);

it('refuses multiplied material shortages without starting a job', () => {
  const { r, destination } = beamBay(3, false, 1);
  const before = save(r);
  expect(r.commands.place(BEAM_RECIPE, destination)).toBeTruthy();
  expect(save(r)).toEqual(before);
});

it('bridges a void with nowhere to stand a prop', () => {
  const { r, cells, destination } = beamBay(3, true);
  expect(r.commands.place(BEAM_RECIPE, destination)).toBeUndefined();
  finish(r, r.inventory.hands.right!.uid);
  const support = createSupport(registry, terrainSupportView(r.terrain));
  expect(cells.every((cell) => support.holds(cell))).toBe(true);
});

it('holds a deck placed on a beam bridging two fixture posts', () => {
  const r = make();
  const beam: WorldDestination = { kind: 'run', pos: [1, 3, 0], axis: 'x', length: 1 };
  const deck: WorldDestination = { kind: 'cell', pos: [1, 4, 0] };
  for (const x of [0, 2]) {
    for (const y of [1, 2, 3]) {
      r.terrain.ensureCell(x, y, 0);
      r.world.setBlock(x, y, 0, registry.blockIds.get(BLOCK)!);
      r.world.support.markPlaced([x, y, 0]);
    }
  }
  expect(r.commands.place(BEAM_RECIPE, beam)).toBeUndefined();
  finish(r, r.inventory.hands.right!.uid);
  for (const condition of [0.4, 0.7]) {
    expect(r.inventory.add(r.inventory.create(STOCK, 1, condition), { kind: 'pile', pos: r.position })).toBe(true);
  }
  expect(r.commands.place(CELL_RECIPE, deck)).toBeUndefined();
  finish(r, r.inventory.hands.right!.uid);
  expect(r.world.support.isPlaced(deck.pos)).toBe(true);
});

it('refuses a floating block before spending inputs, then admits it once a placed block holds it', () => {
  const r = make();
  const above: WorldDestination = { kind: 'cell', pos: [CELL.pos[0], CELL.pos[1] + 1, CELL.pos[2]] };
  const before = save(r);
  expect(r.commands.previewPlacement(CELL_RECIPE, above).refusal).toMatchObject({ key: 'placementUnsupported' });
  expect(r.commands.place(CELL_RECIPE, above)).toMatchObject({ key: 'placementUnsupported' });
  expect(save(r)).toEqual(before);
  finish(r, start(r).uid);
  expect(r.world.support.isPlaced(CELL.pos)).toBe(true);
  expect(r.inventory.worldPlacement!.refusal(registry.recipes.get(CELL_RECIPE)!, above)).toBeUndefined();
});

it('refuses a block on char as unsupported without spending inputs or breaking the remains', () => {
  const r = make();
  r.terrain.ensureCell(...CELL.pos);
  r.world.setBlock(...CELL.pos, registry.blockIds.get(CHAR)!);
  const above: WorldDestination = { kind: 'cell', pos: [CELL.pos[0], CELL.pos[1] + 1, CELL.pos[2]] };
  const before = save(r);
  expect(r.commands.previewPlacement(CELL_RECIPE, above).refusal).toMatchObject({ key: 'placementUnsupported' });
  expect(r.commands.place(CELL_RECIPE, above)).toMatchObject({ key: 'placementUnsupported' });
  expect(save(r)).toEqual(before);
});

it('requires an explicit destination and validates the result grain before spending inputs', () => {
  const r = make();
  const before = r.inventory.snapshotState();
  expect(r.commands.start(CELL_RECIPE)).toBeTruthy();
  expect(r.commands.place(CELL_RECIPE, { kind: 'cell', pos: [1.5, 2, 0] })).toBeTruthy();
  expect(r.commands.place(ENTITY_RECIPE, CELL)).toBeTruthy();
  expect(r.inventory.snapshotState()).toEqual(before);
});

it('reserves a stopped destination through save/load and releases it only on cancellation', () => {
  const r = make();
  const inputs = [...r.inventory.items()]
    .filter(({ item }) => item.type === STOCK)
    .map(({ item }) => snapshotItem(item));
  const work = start(r);
  r.sim.actions.stop();
  expect(r.inventory.move(work, { kind: 'pile', pos: r.position }).ok).toBe(true);
  for (const condition of [0.8, 0.9]) {
    const stock = r.inventory.create(STOCK, 1, condition);
    expect(r.inventory.add(stock, { kind: 'pile', pos: r.position })).toBe(true);
    inputs.push(snapshotItem(stock));
  }
  const restored = make(save(r));
  expect(restored.commands.previewPlacement(CELL_RECIPE, CELL).result).toHaveProperty('plan');
  expect(restored.commands.previewPlacement(CELL_RECIPE, CELL).refusal).toBeTruthy();
  expect(restored.commands.act(work.uid, 'apart')).toBeUndefined();
  expect(
    [...restored.inventory.items()]
      .filter(({ item }) => item.type === STOCK)
      .map(({ item }) => snapshotItem(item))
      .sort((a, b) => a.uid - b.uid),
  ).toEqual(inputs.sort((a, b) => a.uid - b.uid));
  expect(restored.commands.previewPlacement(CELL_RECIPE, CELL).refusal).toBeUndefined();
  start(restored);
});

it.each([false, true])('places one world result and consumes escrow once across save/load (entity=%s)', (entity) => {
  const r = make();
  const work = start(r, entity);
  r.sim.actions.stop();
  const restored = make(save(r));
  expect(restored.commands.act(work.uid, 'continue')).toBeUndefined();
  finish(restored, work.uid);
  const completed = make(save(restored));
  expect([...completed.inventory.items()].some(({ item }) => item.type === STOCK || item.work)).toBe(false);
  expect(completed.inventory.hands.right).toBeUndefined();
  if (entity) {
    const pieces = [...completed.inventory.entities.all].filter((piece) => piece.type === PIECE);
    expect(pieces).toHaveLength(1);
    expect(pieces[0]!.pos).toEqual(SPOT.pos);
    for (const cell of [
      [1, 2, 0],
      [2, 2, 1],
    ] as const) {
      expect(completed.inventory.entities.at(cell[0], cell[1], cell[2])).toBe(pieces[0]);
      expect(completed.inventory.entities.isSolid(cell[0], cell[1], cell[2])).toBe(true);
    }
  } else {
    expect(completed.world.getBlock(...CELL.pos)).toBe(registry.blockIds.get(BLOCK));
    expect(completed.world.getBlock(0, 0, 0)).not.toBe(0);
  }
  completed.hooks.finish(work.uid);
  expect(save(completed)).toEqual(save(make(save(completed))));
});

it('revalidates contents at completion without losing inputs, then resumes the reserved job', () => {
  const r = make();
  const work = start(r);
  r.hooks.advance(work.uid, work.work!.duration);
  const obstruction = r.inventory.create(STOCK);
  expect(r.inventory.add(obstruction, { kind: 'pile', pos: CELL.pos })).toBe(true);
  expect(() => r.hooks.finish(work.uid)).toThrow();
  expect(r.world.getBlock(...CELL.pos)).toBe(0);
  expect(work.work!.components).toHaveLength(2);
  r.sim.actions.stop();
  expect(r.inventory.move(obstruction, { kind: 'pile', pos: r.position }).ok).toBe(true);
  expect(r.commands.act(work.uid, 'continue')).toBeUndefined();
  finish(r, work.uid);
  expect(r.world.getBlock(...CELL.pos)).toBe(registry.blockIds.get(BLOCK));
  expect(r.inventory.itemByUid(obstruction.uid)).toBe(obstruction);
});

/** A shut south-facing door beside the worker: its front faces +z, past z = 2, and its back is before z = 1. */
const withDoor = (r: ReturnType<typeof make>) => {
  const door = r.inventory.entities.add({ type: DOOR, pos: [1, 2, 1], size: [2, 4, 1], facing: 's' });
  if (!door) {
    throw new Error('Fixture door did not fit');
  }
  return door;
};
const SIDE_POINT = { front: [2, 2, 3], back: [2, 2, 0] } as const satisfies Record<string, Vec3>;
const openFrom = (r: ReturnType<typeof make>, uid: number, side: keyof typeof SIDE_POINT) => {
  r.inventory.actorPosition = () => [...SIDE_POINT[side]];
  return doorPlan(r.inventory, r.inventory.entities.byUid(uid)!, 'open');
};

it.each(['front', 'back'] as const)(
  'boards a door on the named %s side through saved work; it refuses opening from both faces',
  (side) => {
    const r = make();
    const door = withDoor(r);
    const refusal = r.commands.place(BOARD_RECIPE, { kind: 'opening', uid: door.uid, side });
    expect(refusal).toBeUndefined();
    const work = r.inventory.hands.right!;
    r.sim.actions.stop();
    const restored = make(save(r));
    expect(restored.inventory.entities.byUid(door.uid)!.boarding).toBeUndefined();
    expect(restored.commands.act(work.uid, 'continue')).toBeUndefined();
    finish(restored, work.uid);
    const completed = make(save(restored));
    expect([...completed.inventory.items()].some(({ item }) => item.type === STOCK || item.work)).toBe(false);
    for (const face of ['front', 'back'] as const) {
      expect(openFrom(completed, door.uid, face)).toMatchObject({
        ok: false,
        reason: coreMessage(registry, 'boardedUp'),
      });
    }
  },
);

it('picking admission refuses the chosen opening but permits finding another, with hands first', () => {
  const r = make();
  const door = withDoor(r);
  const spot: WorldDestination = { kind: 'opening', uid: door.uid, side: 'front' };
  expect(r.commands.pickingAdmission(BOARD_RECIPE, door.uid).refusal).toBeUndefined();
  expect(r.commands.pickingCanTurn(spot)).toBe(true);
  const bar = [...registry.items.values()].find((def) => def.doorBar)!;
  expect(r.inventory.entities.setBar(door, r.position, bar.id)).toBeUndefined();
  const barred = r.inventory.entities.boardingRefusal(door, BOARDING);
  expect(barred).toBeTruthy();
  expect(r.commands.pickingAdmission(BOARD_RECIPE, door.uid).refusal).toEqual(barred);
  expect(r.commands.pickingAdmission(BOARD_RECIPE).refusal).toBeUndefined();
  const held = r.inventory.create(STOCK, 1);
  expect(r.inventory.add(held, { kind: 'hand', side: 'right' })).toBe(true);
  const hands = r.commands.handsReason();
  expect(hands).toMatchObject({ key: 'handsFull' });
  expect(r.commands.pickingAdmission(BOARD_RECIPE, door.uid).refusal).toEqual(hands);
  expect(r.commands.pickingAdmission(BOARD_RECIPE).refusal).toEqual(hands);
});

it('takes boarding apart from a door, opening it and landing the recovered materials', () => {
  const r = make();
  const door = withDoor(r);
  expect(r.commands.place(BOARD_RECIPE, { kind: 'opening', uid: door.uid, side: 'front' })).toBeUndefined();
  finish(r, r.inventory.hands.right!.uid);
  const { plan, refusal } = r.commands.previewTakeApartEntity(door.uid);
  expect(refusal).toBeUndefined();
  expect(plan?.boarding).toBe(BOARDING);
  expect(r.commands.takeApartEntity(door.uid)).toBeUndefined();
  finish(r, door.work!.uid);
  expect(r.inventory.entities.byUid(door.uid)).toBe(door);
  expect(door.boarding).toBeUndefined();
  expect(openFrom(r, door.uid, 'front')).toMatchObject({ ok: true });
  expect([...r.inventory.items()].some(({ item }) => item.type === STOCK)).toBe(true);
});

it('holds a door for one boarding job and refuses a second boarding before spending inputs', () => {
  const r = make();
  const door = withDoor(r);
  expect(r.commands.place(BOARD_RECIPE, { kind: 'opening', uid: door.uid, side: 'front' })).toBeUndefined();
  const { right: boarding } = r.inventory.hands;
  const recipe = registry.recipes.get(BOARD_RECIPE)!;
  expect(r.inventory.worldPlacement!.refusal(recipe, { kind: 'opening', uid: door.uid, side: 'back' })).toMatchObject({
    key: 'placementReserved',
  });
  finish(r, boarding!.uid);
  const before = save(r);
  expect(r.commands.place(BOARD_RECIPE, { kind: 'opening', uid: door.uid, side: 'back' })).toMatchObject({
    key: 'alreadyBoarded',
  });
  expect(save(r)).toEqual(before);
});

/** A shut, latched north-facing window beside the worker. */
const withWindow = (r: ReturnType<typeof make>) => {
  const size = [...registry.furniture.get(WINDOW)!.size] as Vec3;
  const window = r.inventory.entities.add({ type: WINDOW, pos: [-2, 2, -2], size, facing: 'n', fixed: true });
  if (!window) {
    throw new Error('Fixture window did not fit');
  }
  return window;
};
const windowFace = (r: ReturnType<typeof make>, uid: number, face: 'front' | 'back'): Vec3 => {
  const window = r.inventory.entities.byUid(uid)!;
  const [, , normal] = rotationOf(window);
  return window.pos.map(
    (value, axis) => value + window.size[axis]! / 2 + normal[axis]! * (face === 'front' ? -2 : 2),
  ) as Vec3;
};
const openWindow = (r: ReturnType<typeof make>, uid: number) => {
  const { entities } = r.inventory;
  const window = entities.byUid(uid)!;
  const inside = windowFace(r, uid, entities.defOf(window).window!.inside);
  const refusal =
    entities.operateWindow(window, 'unlatch', inside, []) ?? entities.operateWindow(window, 'open', inside, []);
  if (refusal) {
    throw new Error(refusal);
  }
  return inside;
};

it.each([WINDOW_BOARD_RECIPE, CURTAIN_RECIPE])('covers a window through saved work with %s', (recipe) => {
  const r = make();
  const window = withWindow(r);
  expect(r.commands.place(recipe, { kind: 'opening', uid: window.uid, side: 'front' })).toBeUndefined();
  const work = r.inventory.hands.right!;
  r.sim.actions.stop();
  const restored = make(save(r));
  expect(restored.inventory.entities.byUid(window.uid)!.boarding).toBeUndefined();
  expect(restored.commands.act(work.uid, 'continue')).toBeUndefined();
  finish(restored, work.uid);
  const completed = make(save(restored));
  const { entities } = completed.inventory;
  const covered = entities.byUid(window.uid)!;
  expect([...completed.inventory.items()].some(({ item }) => item.type === STOCK || item.work)).toBe(false);
  expect(covered.boarding).toEqual({
    side: 'front',
    type: (registry.recipes.get(recipe)!.result as { boarding: string }).boarding,
  });
  const faces = (['front', 'back'] as const).map((face) => windowFace(completed, window.uid, face));
  const boardedUp = coreMessage(registry, 'boardedUp');
  if (recipe === CURTAIN_RECIPE) {
    expect(faces.map((from) => entities.windowRefusal(covered, 'open', from))).not.toContain(boardedUp);
    expect(entities.curtainClosed(covered)).toBe(true);
    expect(entities.operateWindow(covered, 'openCurtain', faces[0]!, [])).toBeUndefined();
    expect(entities.curtainClosed(make(save(completed)).inventory.entities.byUid(window.uid)!)).toBe(false);
  } else {
    expect(faces.map((from) => entities.windowRefusal(covered, 'open', from))).toEqual([boardedUp, boardedUp]);
  }
});

it('revalidates a shut sash when boards finish, keeping the inputs until the window shuts again', () => {
  const r = make();
  const window = withWindow(r);
  expect(r.commands.place(WINDOW_BOARD_RECIPE, { kind: 'opening', uid: window.uid, side: 'front' })).toBeUndefined();
  const work = r.inventory.hands.right!;
  r.hooks.advance(work.uid, work.work!.duration);
  const inside = openWindow(r, window.uid);
  expect(() => r.hooks.finish(work.uid)).toThrow();
  expect(window.boarding).toBeUndefined();
  expect(work.work!.components).toHaveLength(2);
  r.sim.actions.stop();
  expect(r.inventory.entities.operateWindow(window, 'close', inside, [])).toBeUndefined();
  expect(r.commands.act(work.uid, 'continue')).toBeUndefined();
  finish(r, work.uid);
  expect(window.boarding?.type).toBe(coverOf('window', false));
});

it('refuses a cover on an opening it does not fit before spending inputs', () => {
  const r = make();
  const door = withDoor(r);
  const window = withWindow(r);
  const before = save(r);
  expect(r.commands.place(BOARD_RECIPE, { kind: 'opening', uid: window.uid, side: 'front' })).toMatchObject({
    key: 'cantBoard',
  });
  expect(r.commands.place(CURTAIN_RECIPE, { kind: 'opening', uid: door.uid, side: 'front' })).toMatchObject({
    key: 'cantBoard',
  });
  expect(save(r)).toEqual(before);
});

it('records only finite explicit world destinations for replay', () => {
  const board = (destination: unknown) =>
    isReplayActionPayload({ kind: 'craft.place', recipeId: BOARD_RECIPE, destination });
  const run = { kind: 'run', pos: [1, 3, 0], axis: 'x', length: 3 };
  const payload = { kind: 'craft.place', recipeId: BEAM_RECIPE, destination: run };
  expect(isReplayActionPayload(JSON.parse(JSON.stringify(payload)))).toBe(true);
  for (const invalid of [
    { ...run, length: 0 },
    { ...run, length: 1.5 },
    { ...run, axis: 'y' },
  ]) {
    expect(isReplayActionPayload({ ...payload, destination: invalid })).toBe(false);
  }
  expect(board({ kind: 'opening', uid: 3, side: 'back' })).toBe(true);
  expect(board({ kind: 'opening', uid: 3, side: 'inside' })).toBe(false);
  expect(board({ kind: 'opening', uid: 3, side: 'back', pos: [0, 0, 0] })).toBe(false);
  expect(isReplayActionPayload({ kind: 'craft.place', recipeId: ENTITY_RECIPE, destination: SPOT })).toBe(true);
  expect(isReplayActionPayload({ kind: 'craft.place', recipeId: CELL_RECIPE, destination: CELL })).toBe(true);
  expect(
    isReplayActionPayload({
      kind: 'craft.place',
      recipeId: CELL_RECIPE,
      destination: { kind: 'cell', pos: [0.5, 2, 0] },
    }),
  ).toBe(false);
  expect(
    isReplayActionPayload({
      kind: 'craft.place',
      recipeId: ENTITY_RECIPE,
      destination: { ...SPOT, pos: [Number.NaN, 2, 0] },
    }),
  ).toBe(false);
});

/** The game's own session and save codec, which the hand-wired `make` above goes around. */
const SESSION_SPAWN: Vec3 = [0, 1, 0];
const sessionFixture = (restore?: Readonly<SaveSnapshot>) => {
  const world = new World();
  const terrain = new CanonicalTerrain(world, evaluator);
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale,
    seed: 17,
    start: 43_200,
    spawn: [...SESSION_SPAWN],
    terrainDestruction: {
      terrain,
      source: { furnitureIn: () => [], lootPointsIn: () => [], supplySourcesIn: () => [], actorsIn: () => [] },
    },
    isSolid: (x, y, z) => registry.blocks[world.getBlock(x, y, z)]?.solid === true,
    isOpaque: (x, y, z) => registry.blocks[world.getBlock(x, y, z)]?.solid === true,
    ready: () => false,
    controls: {
      active: () => true,
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => 0,
      walking: () => false,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
    ...(restore ? { restore } : {}),
  });
  return { session, world, terrain };
};
/** A new session with the recipes known, stock at hand's reach and a door to board. */
const sessionBuild = () => {
  const f = sessionFixture();
  f.session.character.initializeProgression({}, [CELL_RECIPE, ENTITY_RECIPE, BOARD_RECIPE, BEAM_RECIPE]);
  const stock = f.session.inventory.create(STOCK, 4);
  const door = f.session.entities.add({ type: DOOR, pos: [1, 1, 2], size: [2, 4, 1], facing: 's' });
  if (!(door && f.session.inventory.add(stock, { kind: 'pile', pos: [...SESSION_SPAWN] }))) {
    throw new Error('Fixture did not fit');
  }
  return { ...f, door };
};
const savedSnapshot = (f: ReturnType<typeof sessionFixture>) =>
  f.session.snapshot({ worldId: 'placement-world', characterId: 'placement-character' });
const loadSession = async (snapshot: SaveSnapshot) => {
  const decoded = await decodeSave(await encodeFixture(snapshot), {
    version: formatVersion,
    contentLookup: (...query) => contentLookup(registry, ...query),
  });
  const loaded = sessionFixture(decoded.snapshot);
  loaded.session.sim.paused = false;
  return loaded;
};
/** Starts the build through the session's own command, works part of it and stops. */
const workPartway = (f: ReturnType<typeof sessionBuild>, recipe: string, destination: WorldDestination) => {
  const refusal = f.session.crafting.place(recipe, destination);
  const item = f.session.inventory.hands.right;
  if (refusal || !item?.work) {
    throw new Error(`The build did not start: ${JSON.stringify(refusal)}`);
  }
  f.session.sim.paused = false;
  f.session.sim.scheduler.advance(item.work!.duration / f.session.sim.clock.ratio / 3);
  f.session.sim.actions.stop();
  if (!(item.work.elapsed > 0 && item.work.elapsed < item.work.duration)) {
    throw new Error('The build is not part-way');
  }
  return item;
};
const finishSession = (f: ReturnType<typeof sessionFixture>, uid: number) => {
  const { work } = f.session.inventory.itemByUid(uid)!;
  f.session.sim.scheduler.advance((work!.duration - work!.elapsed) / f.session.sim.clock.ratio + 1);
};

type SessionBuild = ReturnType<typeof sessionBuild>;
const blocksAt = (f: ReturnType<typeof sessionFixture>, ...cells: Vec3[]) =>
  cells.map((cell) => registry.blocks[f.world.getBlock(...cell)]?.id);
it.each([
  {
    kind: 'cell',
    recipe: CELL_RECIPE,
    dropped: false,
    destination: (): WorldDestination => ({ kind: 'cell', pos: [1, 1, 0] }),
    built: (f: ReturnType<typeof sessionFixture>) => expect(blocksAt(f, [1, 1, 0])).toEqual([BLOCK]),
  },
  {
    kind: 'run',
    recipe: BEAM_RECIPE,
    dropped: true,
    destination: (): WorldDestination => ({ kind: 'run', pos: [1, 1, -2], axis: 'x', length: 2 }),
    built: (f: ReturnType<typeof sessionFixture>) =>
      expect(blocksAt(f, [1, 1, -2], [2, 1, -2])).toEqual([BEAM_X, BEAM_X]),
  },
  {
    kind: 'entity',
    recipe: ENTITY_RECIPE,
    dropped: false,
    destination: (): WorldDestination => ({ kind: 'entity', pos: [1.25, 1, 0.25], facing: 'e' }),
    built: (f: ReturnType<typeof sessionFixture>) =>
      expect([...f.session.entities.all].find((piece) => piece.type === PIECE)).toMatchObject({
        pos: [1.25, 1, 0.25],
        facing: 'e',
      }),
  },
  {
    kind: 'opening',
    recipe: BOARD_RECIPE,
    dropped: true,
    destination: (f: SessionBuild): WorldDestination => ({ kind: 'opening', uid: f.door.uid, side: 'front' }),
    built: (f: ReturnType<typeof sessionFixture>) =>
      expect([...f.session.entities.all].find((piece) => piece.type === DOOR)!.boarding).toEqual({
        side: 'front',
        type: BOARDING,
      }),
  },
])('saves an unfinished $kind build and finishes it in its place after load', async (row) => {
  const f = sessionBuild();
  // A run of beam bears at its ends, so it needs a post past each of them.
  const posts: Vec3[] = [
    [0, 1, -2],
    [3, 1, -2],
  ];
  for (const post of posts) {
    f.terrain.ensureCell(...post);
    f.world.setBlock(...post, registry.blockIds.get(BLOCK)!);
  }
  const destination = row.destination(f);
  const item = workPartway(f, row.recipe, destination);
  if (row.dropped) {
    expect(f.session.inventory.move(item, { kind: 'pile', pos: [...SESSION_SPAWN] }).ok).toBe(true);
  }
  const loaded = await loadSession(savedSnapshot(f));
  expect(loaded.session.inventory.itemByUid(item.uid)!.work).toEqual(item.work);
  if (row.dropped) {
    const resumed = loaded.session.inventory.itemByUid(item.uid)!;
    expect(loaded.session.inventory.move(resumed, { kind: 'hand', side: 'right' }).ok).toBe(true);
  }
  expect(loaded.session.crafting.act(item.uid, 'continue')).toBeUndefined();
  finishSession(loaded, item.uid);
  expect(loaded.session.inventory.itemByUid(item.uid)).toBeUndefined();
  row.built(loaded);
});

it('loads unfinished boarding whose door was destroyed and refuses to continue it', async () => {
  const f = sessionBuild();
  const item = workPartway(f, BOARD_RECIPE, { kind: 'opening', uid: f.door.uid, side: 'front' });
  const { durability } = registry.furniture.get(DOOR)!.breach;
  expect(f.session.bashFurniture(f.door, bluntBlowLanding(registry, DOOR, durability))).toBe('broken');
  const unsaved = f.session.crafting.act(item.uid, 'continue');
  expect(unsaved).toBeTruthy();
  const loaded = await loadSession(savedSnapshot(f));
  expect(loaded.session.crafting.act(item.uid, 'continue')).toEqual(unsaved);
  expect(loaded.session.inventory.itemByUid(item.uid)!.work).toEqual(item.work);
});

it.each([
  { label: 'a placed build without a destination', recipe: CELL_RECIPE, destination: undefined },
  {
    label: 'a destination of the wrong kind for its recipe',
    recipe: CELL_RECIPE,
    destination: { kind: 'opening', uid: 1, side: 'front' } as const,
  },
  { label: 'an item recipe with a destination', recipe: ITEM_RECIPE, destination: CELL },
])('refuses to load $label', async ({ recipe, destination }) => {
  const f = sessionBuild();
  workPartway(f, CELL_RECIPE, CELL);
  const snapshot = structuredClone(savedSnapshot(f)) as SaveSnapshot;
  const { right } = snapshot.character.inventory.hands;
  const { destination: _, ...work } = right!.work as { destination?: WorldDestination };
  right!.work = { ...work, recipe, ...(destination ? { destination } : {}) } as NonNullable<typeof right>['work'];
  await expect(loadSession(snapshot)).rejects.toThrow(recipe);
});
