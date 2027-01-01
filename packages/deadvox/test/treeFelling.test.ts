import { CanonicalTerrain, installColumn } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import type { FellTarget } from '@skelly/engine/internal/core/cellWork.ts';
import { fireProcessor } from '@skelly/engine/internal/core/processors.ts';
import type { ColumnSource } from '@skelly/engine/internal/core/site.ts';
import { placeTree } from '@skelly/engine/internal/core/vegetation.ts';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE } from '@skelly/engine/session';
import { gameSeconds } from '@skelly/engine/sim';
import { type BlockBox, CHUNK, sitePalette, type Vec3, World } from '@skelly/engine/world';
import { contentLookup } from '@skelly/presentation/ui';
import { describe, expect, it } from 'vitest';
import { baseContentSources, stackActorFigureFiles } from './baseContentFiles.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';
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

const fixture = (restored?: Readonly<SaveSnapshot>) => {
  const world = new World();
  const evaluator = fixtureTerrain({
    scale,
    blocks: ground,
    site: {
      kind: 'forest-flat',
      data: { floor, bounds: { x0: 0, x1: CHUNK, z0: 0, z1: CHUNK }, trees: [tree], litter: ground.grass },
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
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale,
    seed: 17,
    start: START,
    spawn: feet,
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
      contentLookup: (...query) => contentLookup(registry, ...query),
    });
    return decoded.snapshot;
  };
  const fell = () => crafting.takeApartCell(trunk, crafting.previewFellCell(trunk).identity!);
  /** Every job in the world, by the item that carries it. */
  const jobs = () => [...inventory.items()].map(({ item }) => item).filter((item) => item.work);
  const wood = () => [...inventory.items()].filter(({ item }) => item.type === WOOD);
  const woodCount = () => wood().reduce((total, { item }) => total + item.count, 0);
  const wait = (seconds: number) => sim.scheduler.advance(Math.ceil(seconds / sim.clock.ratio) + 1);
  const resume = (uid: number) => crafting.act(uid, 'continue');
  const standing = () => world.getBlock(...trunk) === palette.trunk;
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

/** The shipped content with one block declaring how it is felled. */
const declaredOn = (blockIndex: number, qualities: Record<string, number>) => {
  const { id } = registry.blocks[blockIndex]!;
  const shape = { timeGameMinutes: 2, outputs: [{ item: 'log', count: 1 }] };
  const fell = { qualities, shapes: { young: shape, broadleaf: shape, conifer: shape } };
  return buildFixtureRegistry(
    baseContentSources().map(({ source, data }) => {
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
    expect(f.resume(f.job.uid)).toMatchObject({ key: 'toolNotInReach' });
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
