// @vitest-environment happy-dom
import { BindingRegistry } from '@skelly/engine/input';
import { CanonicalTerrain, installColumn } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import type { FellTarget } from '@skelly/engine/internal/core/cellWork.ts';
import { coreMessage } from '@skelly/engine/internal/core/coreText.ts';
import { fireProcessor } from '@skelly/engine/internal/core/processors.ts';
import type { ColumnSource } from '@skelly/engine/internal/core/site.ts';
import { placeTree, type TreePlacement, treeShapes } from '@skelly/engine/internal/core/vegetation.ts';
import { cellActionsFor } from '@skelly/engine/internal/game/cellActions.ts';
import { PlayerTickActions } from '@skelly/engine/internal/game/playerTickActions.ts';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createCommandRouter, createSession, IDLE } from '@skelly/engine/session';
import { gameSeconds } from '@skelly/engine/sim';
import { type BlockBox, CHUNK, sitePalette, type Vec3, World } from '@skelly/engine/world';
import { mountCraftPanel } from '@skelly/presentation/internal/ui/craftController.ts';
import { housingSites } from '@skelly/presentation/internal/ui/housingSites.ts';
import { InventoryScreen } from '@skelly/presentation/internal/ui/inventoryScreen.ts';
import { contentLookup } from '@skelly/presentation/ui';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { INPUT_BINDINGS } from '../src/product/controls.ts';
import { baseContentSources, stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { routerPorts } from './commandRouterPorts.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';
import { boxCells } from './fixtures/boxCells.ts';
import { BURN, BURN_MINUTES, CHAR, KILN, LOG, plain, processorContent, STARTER } from './fixtures/processorFixture.ts';
import { fixtureTerrain } from './fixtures/terrain.ts';
import { encodeFixture, formatVersion } from './snapshotTestSupport.ts';

const SAW = 'fell_fixture_saw';
const WOOD = 'fell_fixture_wood';
const QUALITY = 'fell_fixture_sawing';
/** As long as a kiln batch, so the two can fall due together. */
const FELL_SECONDS = BURN_MINUTES * 60;

const { registry, issues: contentIssues } = processorContent({
  base: true,
  items: [
    plain(WOOD),
    { id: SAW, name: SAW, category: 'tool', size: [1, 1], weight: 1, tool: { qualities: { [QUALITY]: 1 } } },
  ],
});
if (contentIssues.length > 0) {
  throw new Error(JSON.stringify(contentIssues));
}
registry.toolQualities.set(QUALITY, { id: QUALITY, name: SAW });
const { trees: palette, terrain: ground } = sitePalette(registry);
const pays = { timeGameMinutes: gameSeconds(FELL_SECONDS), outputs: [{ item: WOOD, count: 2 }] };
registry.blocks[palette.trunk]!.fell = {
  qualities: { [QUALITY]: 1 },
  shapes: { young: pays, broadleaf: pays, conifer: pays },
};

const floor = 3;
const feet: Vec3 = [8, floor + 1, 5];
const prototype: BlockBox[] = [
  { min: [-2, 3, -2], max: [3, 5, 3], block: palette.leaves },
  { min: [0, 0, 0], max: [1, 4, 1], block: palette.trunk },
];
const tree = placeTree('young', [8, floor + 1, 8], prototype);
const trunk: Vec3 = [...tree.origin];
/** A crown cell away from the trunk, and the cell on top of the crown. */
const leaf: Vec3 = [6, floor + 4, 6];
const crownTop: Vec3 = [8, floor + 6, 8];
const kiln: Vec3 = [10, floor + 1, 5];
const scale = { blockSize: 0.5, minCy: 0, maxCy: 0 };
const START = 43_200;

const arrange = (done: boolean, what: string) => {
  if (!done) {
    throw new Error(`Arrange failed: ${what}`);
  }
};

/** The content and planted trees a fixture stands up; the first tree is the one felled. */
const STAND: { registry: typeof registry; ground: typeof ground; trees: TreePlacement[]; spawn: Vec3 } = {
  registry,
  ground,
  trees: [tree],
  spawn: feet,
};

const fixture = (restored?: Readonly<SaveSnapshot>, stand = STAND) => {
  const { registry: content, ground: blocks, trees, spawn } = stand;
  const aimed: Vec3 = [...trees[0]!.origin];
  const world = new World();
  const evaluator = fixtureTerrain({
    scale,
    blocks,
    site: {
      kind: 'forest-flat',
      data: { floor, bounds: { x0: 0, x1: CHUNK, z0: 0, z1: CHUNK }, trees, litter: blocks.grass },
    },
  });
  const canonical = new CanonicalTerrain(world, evaluator);
  const source: ColumnSource = {
    furnitureIn: () => [],
    lootPointsIn: () => [],
    supplySourcesIn: () => [],
    actorsIn: () => [],
  };
  const issues: string[] = [];
  const session = createSession({
    registry: content,
    actorFigureFiles: stackActorFigureFiles(content),
    world,
    scale,
    seed: 17,
    start: START,
    spawn,
    terrainDestruction: { terrain: canonical, source },
    isSolid: (x, y, z) => content.blocks[world.getBlock(x, y, z)]!.solid,
    isOpaque: (x, y, z) => content.blocks[world.getBlock(x, y, z)]!.solid,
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
    onRestoreIssue: (issue) => issues.push(issue),
    ...(restored ? { restore: restored } : {}),
  });
  const { inventory, crafting, sim } = session;
  const lay = (type: string, pos: Vec3 = feet, count = 1) => {
    const item = inventory.create(type, count);
    arrange(inventory.add(item, { kind: 'pile', pos: [...pos] }), `lay ${type}`);
    return item;
  };
  if (restored) {
    sim.paused = false;
  } else {
    installColumn(world, evaluator.generateColumn(0, 0));
  }
  const roundTrip = async (snapshot = session.snapshot({ worldId: 'fell-fixture', characterId: 'fell-character' })) => {
    const decoded = await decodeSave(await encodeFixture(snapshot), {
      version: formatVersion,
      contentLookup: (...query) => contentLookup(content, ...query),
    });
    return decoded.snapshot;
  };
  const fell = () => crafting.takeApartCell(aimed, crafting.previewFellCell(aimed).identity!);
  /** Every job in the world, by the item that carries it. */
  const jobs = () => [...inventory.items()].map(({ item }) => item).filter((item) => item.work);
  const wood = () => [...inventory.items()].filter(({ item }) => item.type === WOOD);
  const woodCount = () => wood().reduce((total, { item }) => total + item.count, 0);
  const wait = (seconds: number) => sim.scheduler.advance(Math.ceil(seconds / sim.clock.ratio) + 1);
  const resume = (uid: number) => crafting.act(uid, 'continue');
  const standing = () => world.getBlock(...aimed) === palette.trunk;
  return {
    world,
    canonical,
    session,
    inventory,
    issues,
    lay,
    roundTrip,
    fell,
    jobs,
    wood,
    woodCount,
    wait,
    resume,
    standing,
  };
};

/** A saw at the player's feet and a job begun on the tree, then stopped half way. */
const stopped = () => {
  const f = fixture();
  const saw = f.lay(SAW);
  arrange(f.fell() === undefined, 'begin felling');
  f.wait(FELL_SECONDS / 2);
  f.session.sim.actions.stop();
  const [job] = f.jobs();
  return { ...f, saw, job: job! };
};

const MAP = 'fell_fixture_map';
const mapSource = {
  source: 'fell-map.json',
  data: { items: [{ id: MAP, name: 'Map', category: 'material', size: [1, 1], weight: 1, paperMap: true }] },
};

/** The shipped content with one block declaring how it is felled. */
const declaredOn = (blockIndex: number, qualities: Record<string, number>, item = 'log') => {
  const { id } = registry.blocks[blockIndex]!;
  const shape = { timeGameMinutes: 2, outputs: [{ item, count: 1 }] };
  const fell = { qualities, shapes: { young: shape, broadleaf: shape, conifer: shape } };
  return buildFixtureRegistry(
    [...baseContentSources(), mapSource].map(({ source, data }) => {
      const { blocks } = data as { blocks?: { id: string }[] };
      return {
        source,
        data: blocks
          ? { ...(data as object), blocks: blocks.map((block) => (block.id === id ? { ...block, fell } : block)) }
          : data,
      };
    }),
  );
};

describe('declaring how a tree is felled', () => {
  it('takes a trunk felled bare-handed, its time in minutes', () => {
    const built = declaredOn(palette.trunk, {});
    expect(built.issues).toEqual([]);
    const { id } = registry.blocks[palette.trunk]!;
    expect(built.registry.blocks.find((block) => block.id === id)?.fell?.shapes.young.timeGameMinutes).toBe(120);
  });

  it('refuses a block trees are not planted with as trunk, and a quality no tool gives', () => {
    const paths = declaredOn(palette.branch, { [QUALITY]: 1 }).issues.map(({ path }) => path);
    expect(paths.some((path) => path.endsWith('.fell'))).toBe(true);
    expect(paths.some((path) => path.endsWith(`.fell.qualities.${QUALITY}`))).toBe(true);
  });

  it('refuses a paper map, which is drawn only for where it is found', () => {
    const paths = declaredOn(palette.trunk, {}, MAP).issues.map(({ path }) => path);
    expect(paths.some((path) => path.endsWith('.fell.shapes.young.outputs[0].item'))).toBe(true);
  });
});

describe('felling a standing tree', () => {
  it('keeps its progress through an interruption and a save, then takes the tree down and pays', async () => {
    const f = stopped();
    const worked = f.job.work!.elapsed;
    expect(worked).toBeGreaterThan(0);
    const loaded = fixture(await f.roundTrip());
    expect(loaded.issues).toEqual([]);
    const [job] = loaded.jobs();
    expect(job!.work!.elapsed).toBe(worked);
    expect(loaded.resume(job!.uid)).toBeUndefined();
    loaded.wait(FELL_SECONDS - worked);
    expect(loaded.standing()).toBe(false);
    expect(loaded.world.getBlock(...leaf)).toBe(0);
    expect(loaded.woodCount()).toBe(pays.outputs[0]!.count);
    expect(loaded.jobs()).toEqual([]);
  });

  it('cannot be finished once the tree changed while the job lay stopped', () => {
    const f = stopped();
    f.world.setBlock(...leaf, 0);
    expect(f.resume(f.job.uid)).toMatchObject({ key: 'treeChanged' });
  });

  it('ends a job whose aimed cell was replaced, even by the same block', () => {
    const f = stopped();
    f.world.setBlock(...trunk, 0);
    f.world.setBlock(...trunk, palette.trunk);
    expect(f.resume(f.job.uid)).toMatchObject({ key: 'treeChanged' });
  });

  it('pays once for two jobs on one tree', () => {
    const f = stopped();
    expect(f.inventory.move(f.job, { kind: 'pile', pos: [...feet] }).ok).toBe(true);
    expect(f.fell()).toBeUndefined();
    f.wait(FELL_SECONDS);
    expect(f.standing()).toBe(false);
    // In hand as a job must be, so that only the tree is left to refuse it.
    expect(f.inventory.move(f.job, { kind: 'hand', side: 'right' }).ok).toBe(true);
    expect(f.resume(f.job.uid)).toMatchObject({ key: 'treeChanged' });
    f.wait(FELL_SECONDS);
    expect(f.woodCount()).toBe(pays.outputs[0]!.count);
  });

  it('pays nothing while the removal is refused, and can be tried again with its progress', () => {
    const f = fixture();
    f.lay(SAW);
    expect(f.fell()).toBeUndefined();
    const crate = f.inventory.furnish({ type: KILN, pos: [...crownTop], size: [1, 1, 1], facing: 'n' });
    f.wait(FELL_SECONDS);
    const [job] = f.jobs();
    expect(f.standing()).toBe(true);
    expect(f.woodCount()).toBe(0);
    expect(job!.work!.elapsed).toBe(job!.work!.duration);
    expect(f.resume(job!.uid)).toMatchObject({ key: 'treeHolding' });
    f.inventory.entities.remove(crate!);
    expect(f.resume(job!.uid)).toBeUndefined();
    f.wait(1);
    expect(f.standing()).toBe(false);
    expect(f.woodCount()).toBe(pays.outputs[0]!.count);
  });

  it('gives no wood for a cancelled job', () => {
    const f = stopped();
    expect(f.session.sim.actions.cancelCraft(f.job.uid)).toBeUndefined();
    f.wait(FELL_SECONDS);
    expect(f.jobs()).toEqual([]);
    expect(f.standing()).toBe(true);
    expect(f.woodCount()).toBe(0);
  });

  it('goes on with the tool it started with, and with no other of its kind', () => {
    const f = stopped();
    /** Takes the saw in the free hand, walks to `to`, leaves it at the feet there and walks back. */
    const carry = (from: Vec3, to: Vec3) => {
      const walk = (pos: Vec3) => {
        f.session.body.pos = [...pos];
      };
      walk(from);
      expect(f.inventory.move(f.saw, { kind: 'hand', side: 'right' }).ok).toBe(true);
      walk(to);
      expect(f.inventory.move(f.saw, { kind: 'pile', pos: [...to] }).ok).toBe(true);
      walk(feet);
    };
    const away: Vec3 = [14, floor + 1, 14];
    // The job fills both hands, so it is set down while the saw is carried.
    const setDown = () => expect(f.inventory.move(f.job, { kind: 'pile', pos: [...feet] }).ok).toBe(true);
    const takeUp = () => expect(f.inventory.move(f.job, { kind: 'hand', side: 'right' }).ok).toBe(true);
    setDown();
    carry(feet, away);
    f.lay(SAW);
    takeUp();
    expect(f.resume(f.job.uid)).toMatchObject({ key: 'fellToolUnusable' });
    setDown();
    carry(away, feet);
    takeUp();
    expect(f.resume(f.job.uid)).toBeUndefined();
  });

  it('lets a batch due at the same time take its identities first', () => {
    const run = (finish: (f: ReturnType<typeof fixture>) => void) => {
      const f = fixture();
      const piece = f.inventory.furnish({ type: KILN, pos: [...kiln], size: [1, 1, 1], facing: 'n' })!;
      const logs = f.lay(LOG, feet, 5);
      f.inventory.entities.markSearched(piece);
      expect(f.inventory.move(logs, { kind: 'furniture', entity: piece, pocket: 0 }, 5).ok).toBe(true);
      const lighter = f.lay(STARTER);
      expect(f.inventory.move(lighter, { kind: 'hand', side: 'right' }).ok).toBe(true);
      f.session.character.learnRecipes([BURN]);
      expect(fireProcessor(f.inventory, piece, f.session.character)).toBeUndefined();
      expect(piece.process?.recipe).toBe(BURN);
      expect(f.inventory.move(lighter, { kind: 'pile', pos: [...feet] }).ok).toBe(true);
      f.lay(SAW);
      expect(f.fell()).toBeUndefined();
      finish(f);
      f.inventory.settleStanding();
      const uids = (type: string) =>
        [...f.inventory.items()].filter(({ item }) => item.type === type).map(({ item }) => item.uid);
      expect(uids(CHAR)).not.toEqual([]);
      expect(uids(WOOD)).not.toEqual([]);
      return [uids(CHAR), uids(WOOD)];
    };
    const [char, wood] = run((f) => f.wait(FELL_SECONDS));
    expect(Math.max(...char!)).toBeLessThan(Math.min(...wood!));
  });

  it.each<[string, (work: { outputs: { count: number }[]; target: FellTarget }, nextUid: number) => void]>([
    [
      'tool never made',
      (work, nextUid) => {
        work.target.tools = work.target.tools.map((tool) => ({ ...tool, uid: nextUid }));
      },
    ],
    [
      'yield',
      (work) => {
        work.outputs[0]!.count += 1;
      },
    ],
    [
      'tool requirement',
      (work) => {
        work.target.tools = [];
      },
    ],
  ])('refuses a save with a forged %s', async (_, forge) => {
    const f = stopped();
    const saved = structuredClone(await f.roundTrip());
    const found: Parameters<typeof forge>[0][] = [];
    const search = (value: unknown): void => {
      if (value && typeof value === 'object') {
        if ((value as { kind?: unknown }).kind === 'cellDisassembly') {
          found.push(value as Parameters<typeof forge>[0]);
        }
        Object.values(value).forEach(search);
      }
    };
    search(saved);
    expect(found).toHaveLength(1);
    forge(found[0]!, saved.character.inventory.nextItemUid);
    expect(() => fixture(saved)).toThrow();
  });
});

describe('felling one of the shipped trees beside another', () => {
  it('takes a broadleaf whose neighbour stands within a span, and leaves the neighbour whole', () => {
    const shipped = baseRegistry();
    const blocks = sitePalette(shipped).terrain;
    const shape = treeShapes(shipped, scale).broadleaf;
    const at = (west: number) => placeTree('broadleaf', [west, floor + 1, 16], shape);
    const first = at(8);
    // Footprints that only touch put the two crowns' branches well within any beam's span of each other.
    const second = at(8 + first.bounds.x1 - first.bounds.x0);
    expect(second.bounds.x0).toBe(first.bounds.x1);
    const [x, y, z] = first.origin;
    // Beside the trunk, on the side away from the neighbour.
    const spawn: Vec3 = [x - 2, y, z];
    const f = fixture(undefined, { registry: shipped, ground: blocks, trees: [first, second], spawn });
    const cellsOf = ({ boxes }: typeof first) => [...boxCells(boxes)].map(({ cell }) => f.world.getBlock(...cell));
    const neighbour = cellsOf(second);
    f.lay('hand_saw', spawn);

    expect(f.fell()).toBeUndefined();
    const { timeGameMinutes } = shipped.blocks[f.world.getBlock(x, y, z)]!.fell!.shapes.broadleaf;
    f.wait(timeGameMinutes);
    f.wait(timeGameMinutes);

    expect(f.world.getBlock(x, y, z)).toBe(0);
    expect(cellsOf(second)).toEqual(neighbour);
  });
});

/** The game's own screen, review panel and command router over a fixture's session. */
const opened: (() => void)[] = [];
const screens = (f: ReturnType<typeof fixture>, { recording = false } = {}) => {
  const { session, inventory } = f;
  const root = document.createElement('section');
  const panel = document.createElement('section');
  const drag = document.createElement('div');
  drag.id = 'inventory-drag-root';
  document.body.append(root, panel, drag);
  const shown: string[] = [];
  // As in play, where a replay records: the command is queued and runs on the next player tick.
  const pending = new PlayerTickActions();
  const ports = recording
    ? {
        recorder: () => ({ queueAction: () => undefined, recordTick: () => true }),
        inputContext: () => 'inventory' as const,
        pendingPlayerTickActions: pending,
      }
    : {};
  const router = createCommandRouter(
    routerPorts({
      ...ports,
      registry,
      session: () => session,
      inventory: () => inventory,
      sim: () => session.sim,
      presentation: {
        ...routerPorts({ registry }).presentation,
        closeInventoryScreen: () => screen.close(),
        syncMenuState: () => undefined,
        // Selecting the held work in the screen counts as a look at it.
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
    notice: (text) => shown.push(text),
    describe: () => [],
    workOptions: (uid) => session.crafting.options(uid),
    character: () => session.character,
    body: () => session.sim.body,
    needs: () => '',
  });
  const review = mountCraftPanel(panel, session, {
    dispatch: router.dispatchScreenCommand,
    notice: (text) => shown.push(text),
    sites: housingSites(session),
    details: () => undefined,
    pickSpot: () => undefined,
  });
  const redraw = () => {
    screen.update();
    review.update(screen.isOpen, undefined, screen.cellWork);
  };
  opened.push(() => {
    review.update(false);
    screen.close();
    root.remove();
    panel.remove();
    drag.remove();
  });
  return {
    root,
    panel,
    screen,
    /** What reached the message line, outside the review itself. */
    shown,
    redraw,
    tick: () => pending.applyAtNextTick(),
    /** The review's lines that say something is missing, its reason aside. */
    gaps: () => panel.querySelectorAll('.craft-gap:not(.craft-reason)').length,
    openReview: () => {
      screen.openCellWork([...trunk], 'fell');
      redraw();
    },
    start: () => panel.querySelector<HTMLButtonElement>('.craft-start')!,
    reasons: () => [...panel.querySelectorAll('.craft-reason')].map((line) => line.textContent),
  };
};

describe('asking to fell a tree from the screen', () => {
  afterEach(() => {
    for (const close of opened.splice(0)) {
      close();
    }
  });

  it('offers it in the ring on a trunk and not on leaves, without proving anything', () => {
    const f = fixture();
    const proof = vi.spyOn(f.inventory.felling!, 'obstruction');
    const ring = (cell: Vec3) =>
      cellActionsFor(f.inventory, f.world, cell, { knownRecipes: new Set(), clock: f.session.sim.clock }).map(
        ({ id }) => id,
      );

    expect(ring(trunk)).toContain('fell');
    expect(ring(leaf)).not.toContain('fell');
    expect(proof).not.toHaveBeenCalled();
  });

  it('proves a review once however often it is drawn, and closes it on the Start it accepts', () => {
    const f = fixture();
    f.lay(SAW);
    const ui = screens(f);
    const preview = vi.spyOn(f.session.crafting, 'previewFellCell');
    const proof = vi.spyOn(f.inventory.felling!, 'obstruction');

    ui.openReview();
    for (let frame = 0; frame < 3; frame += 1) {
      ui.redraw();
    }
    expect(preview).toHaveBeenCalledOnce();
    expect(proof).toHaveBeenCalledOnce();
    expect(document.activeElement).toBe(ui.start());
    expect(ui.reasons()).toEqual([]);

    ui.start().click();
    ui.redraw();
    expect(f.jobs()).toHaveLength(1);
    expect(ui.screen.isOpen).toBe(false);
    // Once more for the press, which judges afresh.
    expect(preview).toHaveBeenCalledTimes(2);
  });

  /** Someone standing on the trunk, who felling it would drop. */
  const climber = (f: ReturnType<typeof fixture>) =>
    f.session.actors.add(registry.actors.get('shambler')!, [trunk[0] + 0.5, trunk[1] + 4, trunk[2] + 0.5]);

  it('refuses a recorded Start beside Start, and starts on a second press once the way is clear', () => {
    const f = fixture();
    f.lay(SAW);
    const ui = screens(f, { recording: true });
    ui.openReview();
    const body = climber(f);

    ui.start().click();
    ui.tick();
    expect(ui.reasons()).toEqual([coreMessage(registry, 'treeBodyInWay')]);
    expect(ui.start().getAttribute('aria-disabled')).toBe('false');
    expect(f.jobs()).toHaveLength(0);

    f.session.actors.store.remove(body);
    ui.start().click();
    ui.tick();
    expect(f.jobs()).toHaveLength(1);
    expect(ui.screen.isOpen).toBe(false);
  });

  it('replaces the saw line and the reason together when pressed with a saw now in reach', () => {
    const f = fixture();
    climber(f);
    const ui = screens(f, { recording: true });
    ui.openReview();
    const without = ui.reasons();
    expect(ui.gaps()).toBe(1);

    f.lay(SAW);
    ui.redraw();
    expect(ui.reasons()).toEqual(without);
    ui.start().click();
    expect(ui.gaps()).toBe(0);
    expect(ui.reasons()).toEqual([coreMessage(registry, 'treeBodyInWay')]);
    expect(without).not.toEqual(ui.reasons());
  });

  it('does not offer it on a trunk cell the hands cannot reach', () => {
    const f = fixture(undefined, { ...STAND, spawn: [trunk[0], trunk[1], trunk[2] + 12] });
    expect(f.world.getBlock(...trunk)).toBe(palette.trunk);
    const ring = cellActionsFor(f.inventory, f.world, trunk, { knownRecipes: new Set(), clock: f.session.sim.clock });
    expect(ring.map(({ id }) => id)).not.toContain('fell');
  });

  it('says why Continue was refused on the screen it was pressed on', () => {
    const f = stopped();
    const ui = screens(f);
    f.inventory.furnish({ type: KILN, pos: [...crownTop], size: [1, 1, 1], facing: 'n' });
    ui.screen.open();
    ui.screen.selected = f.job;
    ui.screen.update();

    ui.root.querySelector<HTMLButtonElement>('[data-work-operation="continue"]')!.click();
    expect(ui.shown).toEqual([coreMessage(registry, 'treeHolding')]);
    expect(f.session.sim.actions.job).toMatchObject({ stopped: true });
  });
});
