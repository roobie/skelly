// @vitest-environment happy-dom
import type { Registry } from '@skelly/engine/content';
import { BindingRegistry } from '@skelly/engine/input';
import { CanonicalTerrain, installColumn } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import { ONE_RAT } from '@skelly/engine/internal/core/exactLinear.ts';
import { solveBalance } from '@skelly/engine/internal/core/reachability/balance.ts';
import { createWorldBounds, type WorldBounds } from '@skelly/engine/internal/core/reachability/bounds.ts';
import { computeClosure } from '@skelly/engine/internal/core/reachability/closure.ts';
import { itemStock } from '@skelly/engine/internal/core/reachability/contract.ts';
import { buildWorldClosureInput, foldSiteBounds } from '@skelly/engine/internal/core/reachability/siteFold.ts';
import type { ColumnSource } from '@skelly/engine/internal/core/site.ts';
import { cellActionsFor } from '@skelly/engine/internal/game/cellActions.ts';
import { PILE_GRID } from '@skelly/engine/inventory';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createCommandRouter, createSession, IDLE } from '@skelly/engine/session';
import { gameSeconds } from '@skelly/engine/sim';
import { type BlockBox, CHUNK, sitePalette, type Vec3, World } from '@skelly/engine/world';
import { mountCraftPanel } from '@skelly/presentation/internal/ui/craftController.ts';
import { housingSites } from '@skelly/presentation/internal/ui/housingSites.ts';
import { InventoryScreen } from '@skelly/presentation/internal/ui/inventoryScreen.ts';
import { contentLookup } from '@skelly/presentation/ui';
import { describe, expect, it } from 'vitest';
import { INPUT_BINDINGS } from '../src/product/controls.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { blockMaterialFixture, fixtureBlockMaterial } from './blockMaterialFixture.ts';
import { routerPorts } from './commandRouterPorts.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';
import { fixtureTerrain } from './fixtures/terrain.ts';
import { encodeFixture, formatVersion } from './snapshotTestSupport.ts';

const CLAY = 'dig_fixture_clay';
const BOULDER = 'dig_fixture_boulder';
const LEDGE = 'dig_fixture_ledge';
const DIG_SECONDS = 600;
const floor = 3;
const scale = { blockSize: 0.5, minCy: 0, maxCy: 0 };
const feet: Vec3 = [8, floor + 1, 6];
/** The deposit: a cell of the ground's surface, two ahead of the digger. */
const pit: Vec3 = [8, floor, 8];
const above: Vec3 = [pit[0], floor + 1, pit[2]];
const pays = { timeGameMinutes: gameSeconds(DIG_SECONDS), outputs: [{ item: CLAY, count: 2 }] };

const registry = baseRegistry();
for (const [id, size] of [
  [CLAY, [1, 1]],
  [BOULDER, [PILE_GRID.w, PILE_GRID.h]],
] as const) {
  registry.items.set(id, { id, name: id, category: 'material', size: [...size], weight: 1, workInProgress: false });
}
const ledge = registry.blocks.length;
registry.blockIds.set(LEDGE, ledge);
registry.blocks.push({ id: LEDGE, name: LEDGE, material: LEDGE, solid: true, color: '#888888' });
// It reaches one block sideways, so one with nothing under it hangs on whatever stands beside it.
registry.blockMaterials.set(LEDGE, { ...fixtureBlockMaterial(LEDGE), span: scale.blockSize });
for (const sound of blockMaterialFixture(LEDGE).sounds) {
  registry.sounds.set(sound.id, {
    ...sound,
    minIntervalSimSeconds: 0,
    category: 'world',
    pitchJitter: [1, 1],
    gainJitter: [1, 1],
  } as never);
}
const { terrain: ground } = sitePalette(registry);
/** What the flat fixture's ground is made of at its surface. */
const deposit = ground.sand;
registry.blocks[deposit]!.dig = pays;

const arrange = (done: boolean, what: string) => {
  if (!done) {
    throw new Error(`Arrange failed: ${what}`);
  }
};

const box = ([x, y, z]: Vec3, block: number): BlockBox => ({
  min: [x, y, z],
  max: [x + 1, y + 1, z + 1],
  block,
});

const fixture = (restored?: Readonly<SaveSnapshot>, structures: BlockBox[] = [], spawn: Vec3 = feet) => {
  const world = new World();
  const evaluator = fixtureTerrain({
    scale,
    blocks: ground,
    structures,
    site: {
      kind: 'forest-flat',
      data: { floor, bounds: { x0: 0, x1: CHUNK, z0: 0, z1: CHUNK }, trees: [], litter: ground.grass },
    },
  });
  const canonical = new CanonicalTerrain(world, evaluator);
  const source: ColumnSource = {
    furnitureIn: () => [],
    lootPointsIn: () => [],
    supplySourcesIn: () => [],
    actorsIn: () => [],
  };
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale,
    seed: 17,
    start: 43_200,
    spawn,
    terrainDestruction: { terrain: canonical, source },
    isSolid: (x, y, z) => registry.blocks[world.getBlock(x, y, z)]!.solid,
    isOpaque: (x, y, z) => registry.blocks[world.getBlock(x, y, z)]!.solid,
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
    ...(restored ? { restore: restored } : {}),
  });
  const { inventory, crafting, sim } = session;
  if (restored) {
    sim.paused = false;
  } else {
    installColumn(world, evaluator.generateColumn(0, 0));
    arrange(world.getBlock(...pit) === deposit, 'a deposit at the pit');
  }
  const roundTrip = async () => {
    const snapshot = session.snapshot({ worldId: 'dig-fixture', characterId: 'dig-character' });
    const decoded = await decodeSave(await encodeFixture(snapshot), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(registry, ...query),
    });
    return decoded.snapshot;
  };
  const dig = () => {
    const { identity, refusal } = crafting.previewDigCell(pit);
    return identity ? crafting.takeApartCell(pit, identity) : refusal;
  };
  const jobs = () => [...inventory.items()].map(({ item }) => item).filter((item) => item.work);
  const clay = () =>
    [...inventory.items()].reduce((total, { item }) => total + (item.type === CLAY ? item.count : 0), 0);
  const wait = (seconds: number) => sim.scheduler.advance(Math.ceil(seconds / sim.clock.ratio) + 1);
  const resume = (uid: number) => crafting.act(uid, 'continue');
  return { world, session, inventory, crafting, roundTrip, dig, jobs, clay, wait, resume };
};

/** A job begun on the deposit, then stopped half way. */
const stopped = () => {
  const f = fixture();
  arrange(f.dig() === undefined, 'begin digging');
  f.wait(DIG_SECONDS / 2);
  f.session.sim.actions.stop();
  const [job] = f.jobs();
  return { ...f, job: job! };
};

/** One stack of this fills a pile, so a pile holds no more than a stack of it. */
const BULK = 'dig_fixture_bulk';
const BULK_STACK = 10;
const MAP = 'dig_fixture_map';
const SOIL = 'dig_fixture_soil';
const FELLED = 'dig_fixture_felled';
/** What the fixture's blocks fall into, so neither of those above is a block something makes again. */
const DEBRIS = 'dig_fixture_debris';

/** Content of its own: a deposit, and a block that is felled too, each declaring how it is dug. */
const declared = (block: string, outputs: { item: string; count: number }[]) => {
  const shape = { timeGameMinutes: 2, outputs: [{ item: BULK, count: 1 }] };
  const fell = { qualities: {}, shapes: { young: shape, broadleaf: shape, conifer: shape } };
  const dig = { timeGameMinutes: 2, outputs };
  const item = { category: 'material', size: [1, 1], weight: 1 };
  return buildFixtureRegistry([
    {
      source: 'dig-declaration.json',
      data: {
        items: [
          { ...item, id: BULK, name: 'Bulk', size: [PILE_GRID.w, PILE_GRID.h], stack: BULK_STACK },
          { ...item, id: MAP, name: 'Map', paperMap: true },
        ],
        blocks: [
          { id: SOIL, name: 'Soil', solid: true, color: '#888888', ...(block === SOIL ? { dig } : {}) },
          // Only where it is the subject: this content plants no trees, so its felling has issues of its own.
          ...(block === FELLED ? [{ id: FELLED, name: 'Felled', solid: true, color: '#888888', fell, dig }] : []),
          { id: DEBRIS, name: 'Debris', solid: true, color: '#888888' },
        ],
        blockMaterials: [fixtureBlockMaterial(DEBRIS)],
      },
    },
  ]);
};

describe('declaring how a deposit is dug', () => {
  const full = [{ item: BULK, count: BULK_STACK }];

  it('takes solid ground, its time in minutes', () => {
    const built = declared(SOIL, full);
    expect(built.issues).toEqual([]);
    expect(built.registry.blocks.find((block) => block.id === SOIL)?.dig?.timeGameMinutes).toBe(120);
  });

  it.each<[string, string, { item: string; count: number }[], string]>([
    ['a block that is also felled', FELLED, full, '.dig'],
    ['an output that is no item', SOIL, [{ item: 'dig_fixture_nothing', count: 1 }], '.dig.outputs[0].item'],
    ['more than one pile holds', SOIL, [{ item: BULK, count: BULK_STACK + 1 }], '.dig.outputs'],
    ['a paper map, which is drawn only for where it is found', SOIL, [{ item: MAP, count: 1 }], '.dig.outputs[0].item'],
  ])('refuses %s', (_, block, outputs, path) => {
    expect(declared(block, outputs).issues.some((issue) => issue.path.endsWith(path))).toBe(true);
  });
});

/** Which of the items the static check can have all at once, given what a place holds. */
const staticCheck = (content: Registry, bounds: WorldBounds) => {
  const input = buildWorldClosureInput({ registry: content, bounds });
  const closure = computeClosure(input);
  const context = {
    admittedOps: [...closure.admittedOps.values()],
    finiteStockBounds: input.finiteStockBounds,
    finiteStocks: input.finiteStocks,
    itemThresholds: closure.itemThresholds,
    vesselsNeedingEmptyRow: new Set<string>(),
    startingSkills: {},
    skillThreshold: () => 0,
  };
  return (...items: string[]) => {
    const result = solveBalance(context, {
      directDemands: [],
      groups: items.map((item) => ({ alternatives: [{ stock: itemStock(item), amount: ONE_RAT }] })),
      requiredLevels: {},
    });
    // A solver that gave up has not said the items are out of reach.
    if (result.kind === 'internal') {
      throw new Error(`The balance solver gave up: ${result.reason}`);
    }
    return result.kind === 'feasible';
  };
};

const yieldItem = (content: Registry, id: string) => {
  content.items.set(id, { id, name: id, category: 'material', size: [1, 1], weight: 1, workInProgress: false });
  return { timeGameMinutes: gameSeconds(60), outputs: [{ item: id, count: 1 }] };
};

/** A diggable block of the fixture's own, giving an item of its own. */
const diggable = (content: Registry, id: string) => {
  const sample = content.blocks.find((block) => block.solid)!;
  content.blockIds.set(id, content.blocks.length);
  content.blocks.push({ ...sample, id, name: id, dig: yieldItem(content, `${id}_yield`) });
  return id;
};

describe('the static check of what digging gives', () => {
  it('digs the ground a site is generated with, and nothing stamped onto it', () => {
    const content = baseRegistry();
    const floorBlock = diggable(content, 'dig_fixture_floor');
    const stepBlock = diggable(content, 'dig_fixture_step');
    const { trees } = sitePalette(content);
    content.blocks[trees.branch] = { ...content.blocks[trees.branch]!, dig: yieldItem(content, 'dig_fixture_bough') };

    const template = [...content.templates.values()].find(({ access }) => access)!;
    content.templates.set('dig_fixture_house', {
      ...template,
      id: 'dig_fixture_house',
      access: { ...template.access!, approach: { kind: 'steps', surface: stepBlock } },
    });
    content.catalogueRows.set('dig_fixture_row', { id: 'dig_fixture_row', furniture: [] } as never);
    const layout = [...content.layouts.values()][0]!;
    const path = content.blocks[sitePalette(content).terrain.grass]!.id;
    content.layouts.set('dig_fixture_site', {
      ...layout,
      id: 'dig_fixture_site',
      buildings: [{ template: 'dig_fixture_house', at: [4, 4], turn: 0 } as never],
      tracks: [
        {
          points: [
            [0, 0],
            [8, 0],
          ],
          width: 1,
          surface: path,
        },
      ],
      paving: [],
      woodlands: [
        {
          profile: Object.keys(claimed(content.siteGeneration, 'authoredSite')!.vegetation.regionProfiles)[0]!,
          polygon: [
            [0, 0],
            [8, 0],
            [8, 8],
          ],
        },
      ],
      cover: undefined,
      water: [],
      showroom: { row: [0, 0, 0], facing: 's', spacing: 1, slots: [], catalogue: { floor: floorBlock } } as never,
    });

    const { bounds } = foldSiteBounds(content, 'dig_fixture_site');
    const can = staticCheck(content, bounds);
    // The branch stands in the site, as a tree's; it is not ground.
    expect(bounds.blocks.has(content.blocks[trees.branch]!.id)).toBe(true);
    expect([can(`${floorBlock}_yield`), can(`${stepBlock}_yield`), can('dig_fixture_bough')]).toEqual([
      true,
      true,
      false,
    ]);
  });

  it('digs the way a building drawn from a pool lays to its door', () => {
    const content = baseRegistry();
    const trail = diggable(content, 'dig_fixture_trail');
    const benchmark = [...content.cityBenchmarks.values()][0]!;
    const pool = content.mapPools.get(benchmark.pool!)!;
    // A building with a door and a way of the fixture's, kept to one storey, as the only one the city's pool draws.
    const house = [...content.templates.values()].find(({ access }) => access)!;
    content.templates.set('dig_fixture_house', {
      ...house,
      id: 'dig_fixture_house',
      maxStoreys: 1,
      eligibility: { ...house.eligibility!, settlementKinds: [benchmark.settlementKind!] },
      access: { ...house.access!, approach: { kind: 'trail', surface: trail } },
    });
    content.mapPools.set(pool.id, {
      ...pool,
      choices: [{ ref: { kind: 'template', id: 'dig_fixture_house' }, weight: 1 }],
    });

    const can = staticCheck(content, foldSiteBounds(content, 'city').bounds);
    expect(can(`${trail}_yield`)).toBe(true);
  });

  it('lets one cell be dug or broken, not both', () => {
    const content = baseRegistry();
    const seam = 'dig_fixture_seam';
    const [dug, broken] = ['dig_fixture_dug', 'dig_fixture_broken'];
    for (const id of [dug, broken]) {
      content.items.set(id, { id, name: id, category: 'material', size: [1, 1], weight: 1, workInProgress: false });
    }
    content.blockIds.set(seam, content.blocks.length);
    content.blocks.push({
      id: seam,
      name: seam,
      material: seam,
      solid: true,
      color: '#888888',
      dig: { timeGameMinutes: gameSeconds(60), outputs: [{ item: dug, count: 1 }] },
    });
    content.blockMaterials.set(seam, {
      ...fixtureBlockMaterial(seam),
      breakable: true,
      rubble: [{ item: broken, count: 1 }],
    });
    const bounds = createWorldBounds();
    bounds.blocks.set(seam, 1);
    bounds.ground.set(seam, 1);
    const can = staticCheck(content, bounds);
    expect([can(dug), can(broken), can(dug, broken)]).toEqual([true, true, false]);
  });
});

describe('digging a deposit', () => {
  it('keeps its progress through an interruption and a save, then opens the ground and pays', async () => {
    const f = stopped();
    const worked = f.job.work!.elapsed;
    expect(worked).toBeGreaterThan(0);
    const loaded = fixture(await f.roundTrip());
    const [job] = loaded.jobs();
    expect(job!.work!.elapsed).toBe(worked);
    expect(loaded.resume(job!.uid)).toBeUndefined();
    loaded.wait(DIG_SECONDS - worked);
    expect(loaded.world.getBlock(...pit)).toBe(0);
    expect(loaded.world.dug.has(...pit)).toBe(true);
    expect(loaded.clay()).toBe(pays.outputs[0]!.count);
    expect(loaded.jobs()).toEqual([]);
  });

  it('gives a restored job nothing once its cell was replaced, even by the same block', async () => {
    const f = stopped();
    f.world.setBlock(...pit, 0);
    f.world.setBlock(...pit, deposit);
    const loaded = fixture(await f.roundTrip());
    const [job] = loaded.jobs();
    expect(loaded.resume(job!.uid)).toMatchObject({ key: 'digChanged' });
    loaded.wait(DIG_SECONDS);
    expect(loaded.clay()).toBe(0);
    expect(loaded.world.getBlock(...pit)).toBe(deposit);
  });

  it('pays once for two jobs on one deposit', () => {
    const f = stopped();
    expect(f.inventory.move(f.job, { kind: 'pile', pos: [...feet] }).ok).toBe(true);
    expect(f.dig()).toBeUndefined();
    f.wait(DIG_SECONDS);
    expect(f.world.getBlock(...pit)).toBe(0);
    expect(f.inventory.move(f.job, { kind: 'hand', side: 'right' }).ok).toBe(true);
    expect(f.resume(f.job.uid)).toBeDefined();
    f.wait(DIG_SECONDS);
    expect(f.clay()).toBe(pays.outputs[0]!.count);
  });

  it('asks again at the finish, keeping the worked job until the way is clear', () => {
    const f = fixture();
    expect(f.dig()).toBeUndefined();
    // Something comes to lie on the deposit while it is worked.
    const boulder = f.inventory.create(BOULDER);
    expect(f.inventory.add(boulder, { kind: 'pile', pos: [...above] })).toBe(true);
    f.wait(DIG_SECONDS);
    const [job] = f.jobs();
    expect(f.world.getBlock(...pit)).toBe(deposit);
    expect(f.clay()).toBe(0);
    expect(job!.work!.elapsed).toBe(job!.work!.duration);
    expect(f.resume(job!.uid)).toMatchObject({ key: 'digHolding' });
    expect(f.inventory.move(boulder, { kind: 'pile', pos: [...feet] }).ok).toBe(true);
    expect(f.resume(job!.uid)).toBeUndefined();
    f.wait(1);
    expect(f.world.getBlock(...pit)).toBe(0);
    expect(f.clay()).toBe(pays.outputs[0]!.count);
  });

  const [x, y, z] = pit;
  it.each<[string, string, () => ReturnType<typeof fixture>]>([
    [
      'the cell dug out and filled again with the same block',
      'digChanged',
      () => {
        const f = fixture();
        f.world.setBlock(...pit, 0);
        f.world.setBlock(...pit, deposit);
        return f;
      },
    ],
    [
      // The ledge has nothing under it and only the deposit beside it.
      'a block held from its side',
      'digHolding',
      () =>
        fixture(undefined, [
          box([x + 1, y - 1, z], 0),
          box([x + 2, y, z], 0),
          box([x + 1, y, z - 1], 0),
          box([x + 1, y, z + 1], 0),
          box([x + 1, y, z], ledge),
        ]),
    ],
    [
      'no room where its yield would fall',
      'digNoRoom',
      () => {
        const f = fixture(undefined, [box([x, y - 1, z], 0)]);
        const boulder = f.inventory.create(BOULDER);
        arrange(f.inventory.add(boulder, { kind: 'pile', pos: [x, y - 1, z] }), 'fill the hollow under it');
        return f;
      },
    ],
    ['the digger standing on it', 'digBodyInWay', () => fixture(undefined, [], [...above])],
  ])('changes nothing with %s', (_, key, stand) => {
    const f = stand();
    expect(f.dig()).toMatchObject({ key });
    expect(f.jobs()).toEqual([]);
    expect(f.world.getBlock(...pit)).toBe(deposit);
    expect(f.clay()).toBe(0);
  });

  it('is not a deposit where the block was built there', () => {
    const built = fixture(undefined, [box(above, deposit)]);
    expect(built.crafting.previewDigCell(above).refusal).toMatchObject({ key: 'digChanged' });
  });
});

describe('asking to dig from the screen', () => {
  it('offers it in the ring and starts one job from the review', () => {
    const f = fixture();
    const { session, inventory } = f;
    const ring = cellActionsFor(inventory, f.world, pit, { knownRecipes: new Set(), clock: session.sim.clock });
    expect(ring.map(({ id }) => id)).toContain('dig');

    const root = document.createElement('section');
    const panel = document.createElement('section');
    const drag = document.createElement('div');
    drag.id = 'inventory-drag-root';
    document.body.append(root, panel, drag);
    const router = createCommandRouter(
      routerPorts({
        registry,
        session: () => session,
        inventory: () => inventory,
        sim: () => session.sim,
        presentation: {
          ...routerPorts({ registry }).presentation,
          closeInventoryScreen: () => screen.close(),
          syncMenuState: () => undefined,
          weaponInspected: () => undefined,
        },
      }),
    );
    const screen: InventoryScreen = new InventoryScreen(root, inventory, () => session.queue, {
      bindings: new BindingRegistry(INPUT_BINDINGS),
      reviewControls: () => panel,
      reach: session.reach,
      feet: () => feet,
      nearby: () => session.reach().piles,
      distance: () => 0,
      containers: () => [],
      entityDistance: () => 0,
      vehicleDistance: () => 0,
      dispatch: router.dispatchScreenCommand,
      searching: () => false,
      notice: () => undefined,
      describe: () => [],
      workOptions: (uid) => session.crafting.options(uid),
      character: () => session.character,
      body: () => session.sim.body,
      needs: () => '',
    });
    const review = mountCraftPanel(panel, session, {
      dispatch: router.dispatchScreenCommand,
      notice: () => undefined,
      sites: housingSites(session),
      details: () => undefined,
      pickSpot: () => undefined,
    });
    screen.openCellWork([...pit], 'dig');
    screen.update();
    review.update(screen.isOpen, undefined, screen.cellWork);
    panel.querySelector<HTMLButtonElement>('.craft-start')!.click();

    expect(f.jobs()).toHaveLength(1);
    review.update(false);
    screen.close();
    root.remove();
    panel.remove();
    drag.remove();
  });
});
