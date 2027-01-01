import { CanonicalTerrain } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import { type ColumnSource, type FurnitureSpawn, SupplyFootprints } from '@skelly/engine/internal/core/site.ts';
import {
  cascadeSupport,
  type ProtectedRemoval,
  removeProtected,
  reviewProtectedRemoval,
} from '@skelly/engine/internal/core/terrainStrike.ts';
import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import { standingTree } from '@skelly/engine/internal/core/treeHarvest.ts';
import { placeTree } from '@skelly/engine/internal/core/vegetation.ts';
import { PILE_GRID } from '@skelly/engine/inventory';
import { createSession, IDLE } from '@skelly/engine/session';
import { type BlockBox, CHUNK, sitePalette, toChunk, type Vec3, World, worldSolid } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { blockMaterialFixture, fixtureBlockMaterial } from './blockMaterialFixture.ts';
import { fixtureLootPoint } from './economyFixtures.ts';
import { fixtureTerrain } from './fixtures/terrain.ts';

const scale = { blockSize: 0.5, minCy: 0, maxCy: 0 };
const ledge = 'removal_fixture_ledge';
const stock = 'removal_fixture_stock';
const rival = 'removal_fixture_rival';
const lamp = 'removal_fixture_lamp';
const shelf = 'removal_fixture_shelf';
const charge = 'removal_fixture_charge';
const floor = 3;

const fixtureRegistry = () => {
  const registry = baseRegistry();
  registry.blockIds.set(ledge, registry.blocks.length);
  registry.blocks.push({ id: ledge, name: 'Ledge', material: 'removal_material', solid: true, color: '#888888' });
  // It reaches one block sideways, so a run of two needs both its neighbours standing.
  registry.blockMaterials.set('removal_material', { ...fixtureBlockMaterial(ledge), span: scale.blockSize });
  for (const sound of blockMaterialFixture(ledge).sounds) {
    registry.sounds.set(sound.id, {
      ...sound,
      minIntervalSimSeconds: simSeconds(0),
      category: 'world',
      pitchJitter: [1, 1],
      gainJitter: [1, 1],
    });
  }
  // One fills a pile cell, so each one past the first needs floor of its own.
  for (const id of [stock, rival]) {
    registry.items.set(id, {
      id,
      name: 'Stock',
      category: 'material',
      size: [PILE_GRID.w, PILE_GRID.h],
      weight: 1,
      workInProgress: false,
    });
  }
  const grenade = registry.items.get('frag_grenade')!;
  registry.items.set(charge, {
    ...grenade,
    id: charge,
    explosive: { ...grenade.explosive!, blast: { ...grenade.explosive!.blast, materialTargets: 'face-neighbours' } },
  });
  registry.furniture.set(shelf, {
    id: shelf,
    name: 'Shelf',
    size: [1, 1, 1],
    color: '#888888',
    massKg: 1,
    breach: { minimumStrength: 1, durability: 8 },
    material: 'wood',
  });
  registry.furniture.set(lamp, {
    ...registry.furniture.get(shelf)!,
    id: lamp,
    mount: 'ceiling',
    solid: false,
    shape: [{ position: [0.4, 0.5, 0.4], size: [0.2, 0.5, 0.2] }],
  });
  return registry;
};

interface Variant {
  /** Where the trunk stands. */
  x?: number;
  /** Blocks built before the tree is stamped. */
  built?: Vec3[];
  furniture?: { type: string; pos: Vec3 }[];
  /** Cells where an item of the rival stock lies on the ground, once its column is taken in. */
  lying?: Vec3[];
}

/** A trunk four high with a branch to the east at its third row and a crown to the west that no cell stands under. */
const fixture = ({ x = 8, built = [], furniture = [], lying = [] }: Variant = {}) => {
  const registry = fixtureRegistry();
  const { trees: palette, terrain: ground } = sitePalette(registry);
  const block = registry.blockIds.get(ledge)!;
  const tree = placeTree(
    'young',
    [x, floor + 1, 8],
    [
      { min: [-2, 3, -2], max: [0, 5, 3], block: palette.leaves },
      { min: [1, 2, 0], max: [2, 3, 1], block: palette.branch },
      { min: [0, 0, 0], max: [1, 4, 1], block: palette.trunk },
    ],
  );
  const structures: BlockBox[] = built.map(([bx, by, bz]) => ({
    min: [bx, by, bz],
    max: [bx + 1, by + 1, bz + 1],
    block,
  }));
  const evaluator = fixtureTerrain({
    scale,
    blocks: ground,
    structures,
    site: {
      kind: 'forest-flat',
      data: {
        floor,
        bounds: { x0: -CHUNK, x1: 4 * CHUNK, z0: -CHUNK, z1: CHUNK },
        trees: [tree],
        litter: ground.grass,
      },
    },
  });
  const world = new World();
  const canonical = new CanonicalTerrain(world, evaluator);
  const spawns: FurnitureSpawn[] = furniture.map(({ type, pos }) => ({
    spec: { type, pos, size: [1, 1, 1], facing: 'n' },
    loot: [],
  }));
  const footprints = new SupplyFootprints(
    spawns.map(({ spec }) => spec),
    [],
  );
  const points = lying.map((pos, at) => ({
    ...fixtureLootPoint({ kind: 'fixed', items: [{ item: rival, count: 1 }] }),
    id: `removal_ground_${at}`,
    channel: 'ground' as const,
    position: pos,
    destination: pos,
  }));
  const source: ColumnSource = {
    furnitureIn: (cx, cz) => spawns.filter(({ spec }) => toChunk(spec.pos[0]) === cx && toChunk(spec.pos[2]) === cz),
    lootPointsIn: (cx, cz) =>
      points.filter(({ position }) => toChunk(position[0]) === cx && toChunk(position[2]) === cz),
    supplySourcesIn: (area) => footprints.in(area),
    actorsIn: () => [],
  };
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale,
    seed: 7,
    start: 43_200,
    spawn: [2, floor + 1, 2],
    terrainDestruction: { terrain: canonical, source },
    onTerrainEdited: () => undefined,
    isSolid: (bx, by, bz) => registry.blocks[world.getBlock(bx, by, bz)]!.solid,
    isOpaque: (bx, by, bz) => registry.blocks[world.getBlock(bx, by, bz)]!.solid,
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
  });
  const { inventory } = session;
  const context = (obstructed?: (bx: number, by: number, bz: number) => boolean) => ({
    terrain: canonical,
    project: () => session.projectSupply(source),
    mover: {
      inventory,
      terrainSolid: worldSolid(world, registry, inventory.entities),
      blockSize: scale.blockSize,
      player: session.body,
      others: [],
      stamina: 100,
    },
    ...(obstructed ? { obstructed } : {}),
  });
  const named = standingTree(canonical, registry, tree.origin);
  if (!('cells' in named)) {
    throw new Error(`Fixture tree refused: ${named.refusal}`);
  }
  const removal = (count = 2): ProtectedRemoval => ({
    cells: named.cells,
    drop: { pos: [...tree.origin], yields: [{ item: stock, count }] },
    effect: 'erase',
  });
  const blocks = () => named.cells.map((at) => canonical.getBlock(...at));
  const dropped = () =>
    [...inventory.piles.values()].flatMap(({ items }) => items).filter(({ item }) => item.type === stock).length;
  return { world, canonical, session, inventory, context, removal, blocks, dropped, block, tree };
};

/** What a review and then a removal answer, and what they left behind. */
const attempt = (f: ReturnType<typeof fixture>, context = f.context(), removal = f.removal()) => {
  const before = f.blocks();
  const review = reviewProtectedRemoval(context, removal);
  const outcome = removeProtected(context, removal);
  return {
    review,
    outcome,
    intact: f.blocks().every((block, at) => block === before[at]),
    dropped: f.dropped(),
    cascading: f.world.support.cascading,
  };
};
const refused = (refusal: string) => ({
  review: refusal,
  outcome: { refusal },
  intact: true,
  dropped: 0,
  cascading: false,
});

describe('removing cells nothing depends on', () => {
  it('clears them all with the drops at the foot, beside a player under the leaves and a wall on the ground', () => {
    const wall: Vec3[] = [4, 5, 6, 7].map((y) => [8, y, 9]);
    const f = fixture({ built: wall });
    f.session.body.pos.splice(0, 3, 6.5, floor + 1, 8.5);
    const removal = f.removal();
    expect(reviewProtectedRemoval(f.context(), removal)).toBeUndefined();
    expect(f.blocks()).not.toContain(0);
    expect(removeProtected(f.context(), removal)).toHaveProperty('edited');
    expect(new Set(f.blocks())).toEqual(new Set([0]));
    expect(f.dropped()).toBe(2);
    // The cascade is told the cells went, and finds nothing to bring down.
    expect(f.world.support.cascading).toBe(true);
    while (f.world.support.cascading) {
      expect(cascadeSupport(f.context(), 64).edited).toEqual([]);
    }
    expect(wall.map((at) => f.canonical.getBlock(...at))).toEqual(wall.map(() => f.block));
  });

  it('lays the drops around stock it only finds once they spread into the next column', () => {
    const lying: Vec3[] = [7, 8].map((z) => [CHUNK, floor + 1, z]);
    const f = fixture({ x: CHUNK - 2, lying });
    expect(f.inventory.piles.size).toBe(0);
    // More than fit short of the next column.
    expect(removeProtected(f.context(), f.removal(20))).toHaveProperty('edited');
    const held = [...f.inventory.piles.values()].map(({ pos, items }) => ({
      pos: pos.join(','),
      items: items.map(({ item }) => item.type),
    }));
    // Each item fills a cell, so two in one would overlap.
    expect(held.every(({ items }) => items.length === 1)).toBe(true);
    expect(f.dropped()).toBe(20);
    const rivals = held.filter(({ items }) => items[0] === rival).map(({ pos }) => pos);
    expect(rivals).toHaveLength(lying.length);
    expect(rivals).toEqual(expect.arrayContaining(lying.map((pos) => pos.join(','))));
    expect(held.some(({ pos, items }) => Number(pos.split(',')[0]) >= CHUNK && items[0] === stock)).toBe(true);
  });

  it('refuses while a built block stands on them', () => {
    expect(attempt(fixture({ built: [[9, 7, 8]] }))).toEqual(refused('holding'));
  });

  it('refuses while a built block is held from their side', () => {
    expect(attempt(fixture({ built: [[10, 6, 8]] }))).toEqual(refused('holding'));
  });

  it('refuses when a block that stays up would no longer anchor the one beyond it', () => {
    // A ledge on the trunk's top beside a pillar, and a second ledge that reaches the pillar only through the trunk.
    const pillar: Vec3[] = [4, 5, 6, 7, 8].map((y) => [8, y, 9]);
    expect(attempt(fixture({ built: [...pillar, [8, 8, 8], [8, 8, 7]] }))).toEqual(refused('holding'));
  });

  it('refuses while a piece rests on them, in a column no one has been to', () => {
    const f = fixture({ x: CHUNK - 1, furniture: [{ type: shelf, pos: [CHUNK, 7, 8] }] });
    expect(attempt(f)).toEqual(refused('holding'));
  });

  it('refuses while a fixture hangs from them', () => {
    expect(attempt(fixture({ furniture: [{ type: lamp, pos: [9, 5, 8] }] }))).toEqual(refused('holding'));
  });

  it('refuses while something is fixed to a face of them', () => {
    const f = fixture();
    f.canonical.ensureColumn(0, 0);
    const item = f.inventory.create(charge);
    const anchor = {
      kind: 'cell' as const,
      cell: f.tree.origin,
      point: [1, 0.5, 0.5] as Vec3,
      normal: [1, 0, 0] as Vec3,
    };
    expect(f.inventory.add(item, { kind: 'face', anchor })).toBe(true);
    expect(attempt(f)).toEqual(refused('holding'));
  });

  it('refuses while a pile lies on them', () => {
    const f = fixture();
    const item = f.inventory.create('frag_grenade');
    expect(f.inventory.add(item, { kind: 'pile', pos: [9, 7, 8] })).toBe(true);
    expect(attempt(f)).toEqual(refused('holding'));
  });

  it('refuses while a body stands on them', () => {
    const f = fixture();
    f.session.body.pos.splice(0, 3, 9.5, 7, 8.5);
    expect(attempt(f)).toEqual(refused('body'));
  });

  it('refuses while a vehicle rests on them', () => {
    const f = fixture();
    const parked = f.context((x, y, z) => x === 9 && y === 7 && z === 8);
    expect(attempt(f, parked)).toEqual(refused('vehicle'));
  });

  it('refuses a vehicle where the drops would land', () => {
    const f = fixture();
    const parked = f.context((x, y, z) => y === floor + 1 && !(x === 8 && z === 8));
    expect(attempt(f, parked)).toEqual(refused('vehicle'));
  });

  it('refuses when the last drop has nowhere to lie', () => {
    const [x, y, z] = [8, floor + 1, 8];
    const f = fixture({
      built: [
        [x - 1, y, z],
        [x + 1, y, z],
        [x, y, z - 1],
        [x, y, z + 1],
      ],
    });
    expect(reviewProtectedRemoval(f.context(), f.removal(1))).toBeUndefined();
    expect(attempt(f, f.context(), f.removal(2))).toEqual(refused('noRoom'));
  });
});

describe('what a removal leaves of the ground', () => {
  const at: Vec3 = [4, floor, 4];
  const cut = (effect: ProtectedRemoval['effect'], placed = false) => {
    const f = fixture();
    f.canonical.ensureColumn(0, 0);
    if (placed) {
      f.world.support.markPlaced(at);
    }
    const beside: Vec3[] = [
      [at[0] - 1, floor, at[2]],
      [at[0] + 1, floor, at[2]],
      [at[0], floor - 1, at[2]],
    ];
    const around = () => beside.map((cell) => f.canonical.getBlock(...cell));
    const before = around();
    const outcome = removeProtected(f.context(), {
      cells: [at],
      drop: { pos: at, yields: [{ item: stock, count: 1 }] },
      effect,
    });
    return { f, outcome, before, around };
  };

  it('marks a cut in natural ground as dug and keeps its support', () => {
    const { f, outcome, before, around } = cut('dig');
    expect(outcome).toHaveProperty('edited');
    expect(f.canonical.getBlock(...at)).toBe(0);
    expect(around()).toEqual(before);
    expect(f.world.dug.has(...at)).toBe(true);
    expect([...f.inventory.piles.values()].map(({ pos }) => pos)).toEqual([at]);
    expect(f.world.support.cascading).toBe(true);
    while (f.world.support.cascading) {
      expect(cascadeSupport(f.context(), 64).edited).toEqual([]);
    }
  });

  it('marks nothing when it erases', () => {
    const { f, outcome } = cut('erase');
    expect(outcome).toHaveProperty('edited');
    expect(f.world.dug.has(...at)).toBe(false);
  });

  it('digs no ground out of a placed block', () => {
    const { f, outcome } = cut('dig', true);
    expect(outcome).toHaveProperty('edited');
    expect(f.world.dug.has(...at)).toBe(false);
  });
});
