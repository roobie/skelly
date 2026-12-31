// Native equality avoids matcher key enumeration dominating full typed terrain snapshot comparisons.
import { deepStrictEqual } from 'node:assert/strict';
import { BindingRegistry } from '@skelly/engine/input';
import { CanonicalTerrain, installColumn } from '@skelly/engine/internal/core/canonicalTerrain.ts';
import { paddedIndex } from '@skelly/engine/internal/core/meshInput.ts';
import { playerWork } from '@skelly/engine/internal/core/rampSurface.ts';
import { type ColumnSource, type FurnitureSpawn, SupplyFootprints } from '@skelly/engine/internal/core/site.ts';
import type { BlockBox } from '@skelly/engine/internal/core/structure.ts';
import { cascadeSupport, removeTerrain, strikeTerrain } from '@skelly/engine/internal/core/terrainStrike.ts';
import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import { affectedChunks } from '@skelly/engine/internal/core/world.ts';
import type { MesherHandlers } from '@skelly/engine/internal/game/mesherProtocol.ts';
import { type ChunkMeshSink, Streamer } from '@skelly/engine/internal/game/streamer.ts';
import { PILE_GRID } from '@skelly/engine/inventory';
import type { MesherPort, ReceivedMeshRequest, ToMesher } from '@skelly/engine/mesh';
import { buildMesh, HeldChunks, paddedFrom, wideFrom } from '@skelly/engine/mesh';
import { decodeSave, type SaveSnapshot } from '@skelly/engine/save';
import { createSession, IDLE } from '@skelly/engine/session';
import type { Blow } from '@skelly/engine/sim';
import { playerTuning, realTimestamp } from '@skelly/engine/sim';
import {
  CHUNK,
  createTerrainEvaluator,
  type TerrainEditSource,
  type TerrainPlan,
  toChunk,
  toLocal,
  type Vec3,
  World,
  worldSolid,
} from '@skelly/engine/world';
import type { Engine } from '@skelly/presentation/play';
import { ChunkMeshes, Shadows } from '@skelly/presentation/render';
import { contentLookup } from '@skelly/presentation/ui';
import { DirectionalLight, Group, PerspectiveCamera, Scene, Vector3, type WebGLRenderer } from 'three';
import { describe, expect, it, vi } from 'vitest';
import { BuildMode } from '../src/debug/build.ts';
import { attachShadowRedraws } from '../src/debug/shadowRedraws.ts';
import { INPUT_BINDINGS } from '../src/product/controls.ts';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { blockMaterialFixture, fixtureBlockMaterial } from './blockMaterialFixture.ts';
import { fixtureLootPoint } from './economyFixtures.ts';
import { FISTS_MELEE } from './fixtures/unarmed.ts';
import { SUN_SHADOW_FIXTURE } from './lookFixture.ts';
import { encodeFixture, formatVersion } from './snapshotTestSupport.ts';

const cell: Vec3 = [CHUNK - 1, 3, 3];
const marker: Vec3 = [CHUNK + 5, 6, 9];
const scale = { blockSize: 0.5, minCy: 0, maxCy: 0 };
const stock = 'terrain_fixture_stock';
const shelfType = 'terrain_fixture_shelf';
const leafType = 'terrain_fixture_leaf';
const floorType = 'terrain_fixture_floor';
const rubbleType = 'terrain_fixture_rubble';
const lampType = 'terrain_fixture_lamp';
const grenadeType = 'frag_grenade';
/** Hung under the struck block, which is its ceiling. */
const lampPos: Vec3 = [cell[0], cell[1] - 1, cell[2]];
const stockRoll = (condition: number) => ({ type: stock, count: 1, condition });
const fixtureRegistry = () => {
  const registry = baseRegistry();
  registry.blockIds.set(floorType, registry.blocks.length);
  registry.blocks.push({ id: floorType, name: 'Floor', material: 'fixture_material', solid: true, color: '#888888' });
  registry.blockIds.set(rubbleType, registry.blocks.length);
  registry.blocks.push({ id: rubbleType, name: 'Rubble', material: 'fixture_material', solid: true, color: '#888888' });
  registry.blockMaterials.set('fixture_material', {
    ...fixtureBlockMaterial(rubbleType),
    breakable: true,
    rubble: [{ item: stock, count: 1 }],
  });
  for (const sound of blockMaterialFixture(floorType).sounds) {
    registry.sounds.set(sound.id, {
      ...sound,
      minIntervalSimSeconds: simSeconds(0),
      category: 'world',
      pitchJitter: [1, 1],
      gainJitter: [1, 1],
    });
  }
  registry.items.set(stock, {
    id: stock,
    name: 'Stock',
    category: 'material',
    size: [PILE_GRID.w, PILE_GRID.h],
    weight: 1,
    workInProgress: false,
  });
  registry.furniture.set(shelfType, {
    id: shelfType,
    name: 'Shelf',
    size: [2, 1, 1],
    color: '#888888',
    massKg: 1,
    breach: { minimumStrength: 1, durability: 8 },
    material: 'wood',
    container: { pockets: [{ grid: [PILE_GRID.w, PILE_GRID.h], handlingSimSeconds: simSeconds(0.1) }] },
  });
  registry.furniture.set(leafType, {
    ...registry.furniture.get(shelfType)!,
    id: leafType,
    size: [1, 1, 1],
    container: undefined,
    door: { handlingSimSeconds: simSeconds(0.5), methods: {} },
  });
  registry.furniture.set(lampType, {
    ...registry.furniture.get(shelfType)!,
    id: lampType,
    size: [1, 1, 1],
    container: undefined,
    mount: 'ceiling',
    solid: false,
    shape: [{ position: [0.4, 0.5, 0.4], size: [0.2, 0.5, 0.2] }],
    ruin: { debris: [{ item: stock, count: 1 }] },
  });
  registry.furniture.set(rungType, {
    ...registry.furniture.get('ladder')!,
    id: rungType,
    size: [1, 1, 1],
    ruin: { debris: [{ item: stock, count: rungDebris }] },
  });
  return registry;
};
interface Variant {
  resident?: boolean;
  arrived?: boolean;
  reverse?: boolean;
  full?: boolean;
  narrow?: boolean;
  leaf?: boolean;
  collision?: boolean;
  lamp?: boolean;
  /**
   * A lone block in the air with a rung hung half way down under it. Debris falls to the cell over the landing and
   * from there only onto floor beside it: `open` has such floor, `shaft` walls the rung in.
   */
  fall?: 'open' | 'shaft';
}
/** The lone block and, under it, the rung on the wall behind it and where the block lands. */
const falling: Vec3 = [4, 6, 12];
const rungPos: Vec3 = [4, 3, 12];
const landed: Vec3 = [4, 1, 12];
const rungType = 'terrain_fixture_rung';
/** More than the one pile there is room for over the landing. */
const rungDebris = 2;
const pillar = ([x, , z]: Vec3, block: number): BlockBox => ({ min: [x, 1, z], max: [x + 1, 5, z + 1], block });
const fallStructures = (fall: Variant['fall'], block: number): BlockBox[] => {
  if (!fall) {
    return [];
  }
  const [x, y, z] = falling;
  const behind = pillar([x - 1, y, z], block);
  const sides = [pillar([x + 1, y, z], block), pillar([x, y, z - 1], block), pillar([x, y, z + 1], block)];
  const floorBeside: BlockBox = { min: [x + 1, 1, z], max: [x + 2, 2, z + 1], block };
  return [{ min: falling, max: [x + 1, y + 1, z + 1], block }, behind, ...(fall === 'shaft' ? sides : [floorBeside])];
};
const fixtureSpawns = (variant: Variant): FurnitureSpawn[] => [
  {
    spec: {
      type: variant.leaf ? leafType : shelfType,
      pos: [cell[0], 4, 3],
      size: [variant.narrow || variant.leaf ? 1 : 2, 1, 1],
      facing: 'n',
      ...(variant.leaf ? { fixed: true } : {}),
    },
    loot: variant.leaf ? [] : [stockRoll(0.6)],
    ...(variant.leaf ? {} : { fixedCount: 1, surfaceLoot: [stockRoll(0.8)], wear: 0.25 }),
  },
  {
    spec: { type: shelfType, pos: [CHUNK + 4, 2, 8], size: [1, 1, 1], facing: 'n' },
    loot: [stockRoll(0.4)],
    fixedCount: 1,
    surfaceLoot: [stockRoll(0.7)],
    wear: 0.5,
  },
  ...(variant.lamp
    ? [{ spec: { type: lampType, pos: lampPos, size: [1, 1, 1] as Vec3, facing: 'n' as const }, loot: [] }]
    : []),
  ...(variant.fall
    ? [{ spec: { type: rungType, pos: rungPos, size: [1, 1, 1] as Vec3, facing: 'e' as const }, loot: [] }]
    : []),
];
const fixtureGround = (full: boolean | undefined) =>
  (full ? [CHUNK - 2, CHUNK - 1, CHUNK, CHUNK + 1, CHUNK + 2] : [CHUNK]).map((x) => ({
    ...fixtureLootPoint({ kind: 'fixed', items: [{ item: stock, count: 1 }] }),
    id: `terrain_ground_${x}`,
    channel: 'ground' as const,
    position: [x, 1, 3] as Vec3,
    destination: [x, 1, 3] as Vec3,
  }));
const fixture = (
  variant: Variant = {},
  restored?: Readonly<SaveSnapshot>,
  onTerrainEdited: (chunks: Vec3[], source: TerrainEditSource) => void = () => undefined,
) => {
  const registry = fixtureRegistry();
  const world = new World();
  const floor = registry.blockIds.get(floorType)!;
  const structures: BlockBox[] = [
    { min: cell, max: [cell[0] + 1, 4, 4], block: floor },
    { min: [CHUNK - 3, 1, 2], max: [CHUNK - 2, 8, 5], block: floor },
    { min: [CHUNK + 3, 1, 2], max: [CHUNK + 4, 8, 5], block: floor },
    { min: [CHUNK - 2, 1, 2], max: [CHUNK + 3, 8, 3], block: floor },
    { min: [CHUNK - 2, 1, 4], max: [CHUNK + 3, 8, 5], block: floor },
    { min: [CHUNK + 4, 1, 8], max: [CHUNK + 5, 2, 9], block: floor },
    ...fallStructures(variant.fall, floor),
  ];
  const terrain: TerrainPlan = {
    seed: 7,
    scale,
    blocks: { grass: floor, dirt: floor, rock: floor, sand: floor, water: floor },
    shape: {
      minHeightMetres: 0,
      maxHeightMetres: 0,
      beachBelowMetres: 0,
      dirtDepthMetres: 1,
      featureSizeMetres: 1,
      octaves: 1,
    },
    site: {
      kind: 'weathering-pad',
      data: {
        blockSize: scale.blockSize,
        padTop: 0,
        heightPad: { x0: 0, x1: 0, z0: 0, z1: 0 },
        materialPad: { x0: 0, x1: 0, z0: 0, z1: 0 },
        concrete: floor,
        structures: [{ min: marker, max: marker.map((value) => value + 1) as Vec3, block: floor }],
      },
    },
    structures,
  };
  const evaluator = createTerrainEvaluator(terrain);
  const canonical = new CanonicalTerrain(world, evaluator);
  const spawns = fixtureSpawns(variant);
  const points = fixtureGround(variant.full);
  const footprints = new SupplyFootprints(
    spawns.map(({ spec }) => spec),
    points,
  );
  const source: ColumnSource = {
    furnitureIn: (cx, cz) => spawns.filter(({ spec }) => toChunk(spec.pos[0]) === cx && toChunk(spec.pos[2]) === cz),
    lootPointsIn: (cx, cz) =>
      points.filter(({ position }) => toChunk(position[0]) === cx && toChunk(position[2]) === cz),
    supplySourcesIn: (area) => footprints.in(area),
    actorsIn: () => [],
  };
  const played: string[] = [];
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale,
    seed: 7,
    start: 43_200,
    spawn: [CHUNK - 1, 1, 6],
    terrainDestruction: { terrain: canonical, source },
    onTerrainEdited,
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
    audio: { play: (sound) => played.push(sound.event) },
    notice: () => undefined,
    onRead: () => undefined,
    ...(restored ? { restore: restored } : {}),
  });
  const { inventory } = session;
  const order = variant.reverse ? [1, 0] : [0, 1];
  if (!restored) {
    if (variant.resident) {
      for (const cx of order) {
        installColumn(world, evaluator.generateColumn(cx, 0));
      }
    }
    if (variant.collision) {
      inventory.furnish(spawns[0]!.spec, [stockRoll(0.3)], [], 1);
    }
    if (variant.arrived) {
      for (const cx of order) {
        session.onColumn(cx, 0, source);
      }
    }
  }
  const snapshot = () => session.snapshot({ worldId: 'terrain-fixture', characterId: 'terrain-character' });
  const context = () => ({
    terrain: canonical,
    project: () => session.projectSupply(source),
    // Every blow through here plans on a projection, the way a column not yet taken in does.
    takenIn: () => false,
    mover: {
      inventory,
      terrainSolid: worldSolid(world, registry, inventory.entities),
      blockSize: scale.blockSize,
      player: session.body,
      others: [],
      stamina: 100,
    },
  });
  const strike = (strength = 20, kind: 'blunt' | 'cut' | 'pierce' = 'blunt') =>
    strikeTerrain(context(), cell, { strength, kind }, 'work');
  /** Lets the lone block find that nothing holds it. */
  const drop = () => {
    world.support.lost(registry, [falling[0], falling[1] - 1, falling[2]], scale.blockSize);
    return cascadeSupport(context(), 100);
  };
  const playerStrike = (strength: number) => {
    const hands = { right: null, left: null };
    const started = session.playerCombat.beginMeleeSwing({
      origin: [cell[0] + 0.5, cell[1] - 0.9, cell[2] + 0.5],
      direction: [0, 1, 0],
      weapon: { ...FISTS_MELEE, impulse: strength },
      profile: 'fists',
      twoHanded: false,
      hands,
    });
    session.playerCombat.tick(FISTS_MELEE.cooldown, hands);
    return started;
  };
  const arrive = () => {
    for (const cx of order) {
      session.onColumn(cx, 0, source);
    }
  };
  return {
    registry,
    played,
    world,
    canonical,
    terrain,
    structures,
    inventory,
    session,
    source,
    snapshot,
    context,
    strike,
    drop,
    playerStrike,
    arrive,
    floor,
    spawns,
  };
};
type Fixture = ReturnType<typeof fixture>;
const owners = (f: Fixture) => ({
  inventory: f.inventory.snapshotState(),
  version: f.inventory.version,
  entities: f.inventory.entities.version,
  standing: f.inventory.entities.standing,
  rolled: f.snapshot().world.rolledColumns,
});
const logical = (f: Fixture) => {
  const state = structuredClone(f.inventory.snapshotState());
  state.entities.entities.sort((a, b) => a.pos[1] - b.pos[1] || a.pos[0] - b.pos[0] || a.pos[2] - b.pos[2]);
  state.piles.sort((a, b) => a.pos[1] - b.pos[1] || a.pos[0] - b.pos[0] || a.pos[2] - b.pos[2]);
  for (const [at, entity] of state.entities.entities.entries()) {
    entity.uid = at + 1;
  }
  const itemIds = new Map<number, number>();
  const inventory = JSON.parse(
    JSON.stringify(state, (key, value) => {
      if (key !== 'item') {
        return value;
      }
      if (!itemIds.has(value.uid)) {
        itemIds.set(value.uid, itemIds.size + 1);
      }
      return { ...value, uid: itemIds.get(value.uid) };
    }),
  );
  return {
    inventory,
    columns: [0, 1].map((cx) =>
      (f.world.getChunk(cx, 0, 0) ?? createTerrainEvaluator(f.terrain).generateColumn(cx, 0)[0]!).toArray(),
    ),
    damage: f.world.blockDamage.snapshotState(),
    rolled: [...f.snapshot().world.rolledColumns].sort(),
  };
};
const restore = async (f: Fixture, variant: Variant) => {
  const saved = f.snapshot();
  const decoded = await decodeSave(await encodeFixture(saved), {
    version: formatVersion,
    contentLookup: (...query) => contentLookup(f.registry, ...query),
  });
  return fixture(variant, decoded.snapshot);
};

const streaming = (f: Fixture, meshes: ChunkMeshSink, debug = false) => {
  const requests: { worker: ControlledWorker; message: ReceivedMeshRequest }[] = [];
  class ControlledWorker implements MesherPort {
    handlers: MesherHandlers | undefined;
    private readonly held = new HeldChunks();
    listen(handlers: MesherHandlers): void {
      this.handlers = handlers;
    }
    post(message: ToMesher): void {
      if (message.type === 'mesh') {
        requests.push({ worker: this, message: this.held.receive(message) });
      }
    }
  }
  const colors = new Uint8Array(f.registry.blocks.length * 4);
  const streamer = new Streamer({
    world: f.world,
    meshes,
    debug,
    mesher: { count: 1, create: () => new ControlledWorker() },
    terrain: createTerrainEvaluator(f.terrain),
    scale,
    colors,
    patterns: new Uint8Array(f.registry.blocks.length),
    weatherable: new Uint8Array(f.registry.blocks.length),
    radius: 0,
    preloadRings: 0,
    columnsPerFrame: 2,
    hysteresis: 1,
  });
  const next = () => {
    for (let step = 0; step < 32 && requests.length === 0; step += 1) {
      streamer.update(cell[0], cell[2]);
    }
    const request = requests.shift();
    if (!request) {
      throw new Error('Expected a mesh request');
    }
    return request;
  };
  const reply = ({ worker, message }: ReturnType<typeof next>) => {
    const mesh = buildMesh(paddedFrom(message.neighbourhood), colors, { wide: wideFrom(message.neighbourhood) });
    worker.handlers?.message({ type: 'mesh', key: message.key, version: message.version, ms: 0, mesh });
    return mesh;
  };
  return { streamer, next, reply };
};

const meshing = (f: Fixture) => {
  const meshes = { keys: () => [], set: vi.fn(), remove: vi.fn(), setRevealedColumns: vi.fn() };
  return { ...streaming(f, meshes as never), meshes };
};

/** A session's strikes through its streamer, drawn chunks and sun shadows, traced as a page with `debug` would. */
const tracedShadows = (debug: boolean) => {
  const edited = vi.fn<(chunks: Vec3[], source: TerrainEditSource) => void>();
  const f = fixture({}, undefined, edited);
  const meshes = new ChunkMeshes(scale.blockSize, f.registry);
  const set = vi.spyOn(meshes, 'set');
  const { streamer, next, reply } = streaming(f, meshes, debug);
  edited.mockImplementation((chunks, source) => streamer.markEdited(chunks, source));
  const renderer = {
    getContext: () => ({ getExtension: () => null }),
    shadowMap: {
      render(lights: DirectionalLight[]) {
        for (const { shadow } of lights) {
          shadow.map ??= { dispose: vi.fn() } as never;
        }
      },
    },
  } as unknown as WebGLRenderer;
  const scene = new Scene();
  const camera = new PerspectiveCamera();
  const light = new DirectionalLight();
  light.position.set(1, 2, 1);
  const rig = new Group();
  rig.add(light, light.target);
  scene.add(rig, meshes.batch);
  const shadows = new Shadows(renderer, scene, { light, rig, redraw: SUN_SHADOW_FIXTURE.redraw }, meshes);
  shadows.restore({ sun: true, torch: false, distance: SUN_SHADOW_FIXTURE.defaultReachMetres });
  const recorder = attachShadowRedraws({
    engine: { shadows, meshes, config: { debug, startId: 'fixture', seed: f.terrain.seed } },
    sim: { paused: false, compression: { c: 1 } },
    tuning: SUN_SHADOW_FIXTURE,
  });
  const eye = new Vector3(...cell);
  const frame = () => {
    shadows.update(1, eye);
    renderer.shadowMap.render([], scene, camera);
    recorder?.frameDrawn(realTimestamp(0));
    return recorder?.export({ build: 'fixture', url: 'fixture' });
  };
  return { f, streamer, meshes, set, shadows, light, recorder, next, reply, frame };
};

const debugBuild = (f: Fixture) => {
  const blows: Blow[] = [];
  const engine = {
    config: { debug: true, scale },
    registry: f.registry,
    simulationWorld: f.world,
    scene: new Scene(),
    isOpaque: worldSolid(f.world, f.registry, f.inventory.entities),
  } as unknown as Engine;
  const build = new BuildMode(engine, () => f.session.body, 1, {
    rayCells: f.session.rayCells,
    strikeTerrainCell: (target, blow) => {
      blows.push(blow);
      return f.session.strikeTerrainCell(target, blow, 'work') !== undefined;
    },
    repairCell: () => undefined,
    takeApartCell: () => undefined,
    igniteTerrainCell: (target, strength) => f.session.igniteTerrainCell(target, strength),
    bindings: new BindingRegistry(INPUT_BINDINGS),
  });
  const eye: Vec3 = [cell[0] + 0.5, cell[1] - 0.9, cell[2] + 0.5];
  const dir: Vec3 = [0, 1, 0];
  return { build, blows, eye, dir };
};

const debugKind = (f: Fixture, damageKind: string) => {
  const player = playerTuning(f.registry);
  f.registry.player.set(player.id, { ...player, debugBlockTool: { ...player.debugBlockTool, damageKind } });
};

describe('removing several terrain cells at once', () => {
  const cleared = (pos: Vec3) => ({ pos, yields: [{ item: stock, count: 1 }] });
  const stocked = (f: Fixture) => [...f.inventory.items()].filter(({ item }) => item.type === stock);
  /** A block in the west wall, in the struck cell's column. */
  const inWall: Vec3 = [CHUNK - 3, 3, 3];

  it('ruins a piece standing on two cells only when both go, dropping what it held and each cell once', () => {
    /** Under the shelf's other half, so either block alone holds it. */
    const second: Vec3 = [CHUNK, cell[1], cell[2]];
    const built = () => {
      const f = fixture({ arrived: true });
      f.canonical.ensureCell(...second);
      f.world.setBlock(...second, f.floor);
      return f;
    };
    const one = built();
    expect(removeTerrain(one.context(), [cleared(cell)], 'work')?.destroyed).toEqual([]);

    const f = built();
    const before = stocked(f).length;
    expect(removeTerrain(f.context(), [cleared(cell), cleared(second)], 'work')?.destroyed).toHaveLength(1);
    expect([f.world.getBlock(...cell), f.world.getBlock(...second)]).toEqual([0, 0]);
    expect(stocked(f)).toHaveLength(before + 2);
  });

  it('matches an arrived world when the plan has to take in another supply column', () => {
    const [unarrived, arrived] = [fixture(), fixture({ arrived: true })];
    let projection: ReturnType<typeof unarrived.session.projectSupply> | undefined;
    const context = {
      ...unarrived.context(),
      project: () => {
        projection = unarrived.session.projectSupply(unarrived.source);
        return projection;
      },
    };
    const cells = [cleared(cell), cleared(inWall)];
    expect(removeTerrain(context, cells, 'work')).toBeDefined();
    // One revision is the cells' own column, so more shows the plan was abandoned and made again.
    expect(projection!.revision).toBeGreaterThan(1);
    expect(removeTerrain(arrived.context(), cells, 'work')).toBeDefined();
    deepStrictEqual(logical(unarrived), logical(arrived));
  });

  it('drops what is mounted on each cell once, clear of every cell that goes', () => {
    const f = fixture({ resident: true, arrived: true });
    const chargeType = 'terrain_fixture_charge';
    const grenade = f.registry.items.get(grenadeType)!;
    f.registry.items.set(chargeType, {
      ...grenade,
      id: chargeType,
      explosive: { ...grenade.explosive!, blast: { ...grenade.explosive!.blast, materialTargets: 'face-neighbours' } },
    });
    const mount = (on: Vec3, point: Vec3, normal: Vec3) => {
      const charge = f.inventory.create(chargeType);
      expect(f.inventory.add(charge, { kind: 'face', anchor: { kind: 'cell', cell: on, point, normal } })).toBe(true);
      return charge;
    };
    /** Two blocks of the west wall, the second right under the first, whose top face holds a charge. */
    const upper: Vec3 = [CHUNK - 3, 7, 3];
    const lower: Vec3 = [CHUNK - 3, 6, 3];
    const charges = [mount(cell, [0.5, 0, 0.5], [0, -1, 0]), mount(upper, [0.5, 1, 0.5], [0, 1, 0])];

    const drops = [cell, upper, lower].map((pos) => ({ pos, yields: [] }));
    expect(removeTerrain(f.context(), drops, 'work')).toBeDefined();
    expect([cell, upper, lower].map((at) => f.world.getBlock(...at))).toEqual([0, 0, 0]);
    expect(f.inventory.mounted).toEqual([]);
    for (const charge of charges) {
      expect([...f.inventory.items()].filter(({ item }) => item.uid === charge.uid)).toHaveLength(1);
      const at = f.inventory.locate(charge)!;
      expect(at.kind).toBe('pile');
      const [x, y, z] = (at as Extract<typeof at, { kind: 'pile' }>).pile.pos;
      expect(f.world.getBlock(x, y - 1, z)).toBe(f.floor);
    }
  });

  it('changes nothing when the drops of a later cell have no room', () => {
    /** The top of the west wall, whose drop has somewhere to lie. */
    const roomy: Vec3 = [CHUNK - 3, 7, 3];
    const alone = fixture({ full: true, arrived: true });
    expect(removeTerrain(alone.context(), [cleared(roomy)], 'work')).toBeDefined();

    const f = fixture({ full: true, arrived: true });
    const before = [owners(f), logical(f)];
    expect(removeTerrain(f.context(), [cleared(roomy), cleared(cell)], 'work')).toBeUndefined();
    deepStrictEqual([owners(f), logical(f)], before);
  });
});

describe('supply-aware terrain destruction', () => {
  it('steps debug damage through the real strike owner, then removes the floor and its shelf like player hits', () => {
    const variant = { resident: true, arrived: true, narrow: true };
    const edited = vi.fn();
    const debug = fixture(variant, undefined, edited);
    const real = fixture(variant);
    const { build, blows, eye, dir } = debugBuild(debug);
    expect(build.strike('step', eye, dir)).toBe(false);
    expect(blows).toEqual([]);
    build.toggle();
    const before = build.target(eye, dir, true);
    expect(build.strike('step', eye, dir)).toBe(true);
    const { damage } = debug.world.blockDamage.get(cell)!;
    expect(damage).toBeGreaterThan(0);
    expect(damage).toBeLessThan(debug.registry.blockMaterials.get('fixture_material')!.durability);
    expect(debug.world.getBlock(...cell)).toBe(debug.floor);
    expect(debug.inventory.entities.at(...debug.spawns[0]!.spec.pos)).toBeDefined();
    expect(build.target(eye, dir, true)).not.toBe(before);
    expect(edited).not.toHaveBeenCalled();
    expect(real.playerStrike(blows[0]!.strength)).toBe(true);
    deepStrictEqual(logical(debug), logical(real));
    expect(build.strike('destroy', eye, dir)).toBe(true);
    expect(debug.world.getBlock(...cell)).toBe(0);
    expect(debug.inventory.entities.at(...debug.spawns[0]!.spec.pos)).toBeUndefined();
    expect(edited).toHaveBeenCalledOnce();
    expect(real.playerStrike(blows[1]!.strength)).toBe(true);
    deepStrictEqual(logical(debug), logical(real));
  });

  it('plays synthetic no-damage and damage sounds for player terrain strikes, including refusals', () => {
    const f = fixture({ resident: true });
    expect(f.playerStrike(1)).toBe(true);
    expect(f.played).toContain('fixture_blow');
    f.played.length = 0;
    expect(f.playerStrike(20)).toBe(true);
    expect(f.played).toContain('fixture_damage');
    f.played.length = 0;
    f.world.setBlock(...cell, f.registry.blockIds.get(rubbleType)!);
    expect(f.session.strikeTerrainCell(cell, { strength: 20, kind: 'blunt' }, 'work')).toBe(true);
    expect(f.played).toContain('fixture_blow');
    const noRoom = fixture({ full: true, resident: true });
    expect(noRoom.session.strikeTerrainCell(cell, { strength: 20, kind: 'blunt' }, 'work')).toBe(true);
    expect(noRoom.world.blockDamage.get(cell)?.damage).toBe(20);
    expect(noRoom.played).toContain('fixture_damage');
  });

  it('normalizes debug strike strength by the selected damage kind, not blunt resistance', () => {
    const f = fixture({ resident: true });
    debugKind(f, 'cut');
    const material = f.registry.blockMaterials.get('fixture_material')!;
    f.registry.blockMaterials.set(material.id, {
      ...material,
      minimumStrength: 0,
      resistance: { ...material.resistance, blunt: 0, cut: 0.5 },
    });
    const { build, eye, dir } = debugBuild(f);
    build.toggle();
    expect(build.strike('step', eye, dir)).toBe(true);
    expect(f.world.blockDamage.get(cell)!.damage).toBeCloseTo(
      material.durability * playerTuning(f.registry).debugBlockTool.stepDurabilityFraction,
    );
  });

  it('refuses an unsupported debug strike kind before forwarding a terrain blow', () => {
    const f = fixture({ resident: true });
    debugKind(f, 'fixture_unsupported');
    const { build, blows, eye, dir } = debugBuild(f);
    build.toggle();
    expect(() => build.strike('step', eye, dir)).toThrow('Unsupported damage kind "fixture_unsupported"');
    expect(blows).toEqual([]);
    expect(f.world.blockDamage.get(cell)).toBeUndefined();
  });

  it.each(['drawn', 'in-flight'] as const)(
    'remeshes an admitted player terrain strike with a %s pre-strike mesh',
    (state) => {
      const edited = vi.fn<(chunks: Vec3[], source: TerrainEditSource) => void>();
      const f = fixture({}, undefined, edited);
      const { streamer, meshes, next, reply } = meshing(f);
      const mark = vi.spyOn(streamer, 'markEdited');
      edited.mockImplementation((chunks, source) => streamer.markEdited(chunks, source));
      const old = next();
      const index = paddedIndex(toLocal(cell[0]) + 1, toLocal(cell[1]) + 1, toLocal(cell[2]) + 1);
      expect(paddedFrom(old.message.neighbourhood)[index]).toBe(f.floor);
      if (state === 'drawn') {
        const mesh = reply(old);
        expect(meshes.set).toHaveBeenCalledWith(old.message.key, expect.any(Array), mesh, undefined);
        meshes.set.mockClear();
      }
      expect(f.playerStrike(20)).toBe(true);
      expect(f.world.getBlock(...cell)).toBe(0);
      const affected = affectedChunks(...cell);
      expect(affected.length).toBeGreaterThan(1);
      expect(mark).toHaveBeenCalledExactlyOnceWith(affected, 'terrainDamage');
      if (state === 'in-flight') {
        reply(old);
        expect(meshes.set).not.toHaveBeenCalled();
      }
      const replacement = next();
      expect(replacement.message.key).toBe(old.message.key);
      expect(replacement.message.version).toBeGreaterThan(old.message.version);
      expect(paddedFrom(replacement.message.neighbourhood)[index]).toBe(0);
      const mesh = reply(replacement);
      expect(meshes.set).toHaveBeenCalledExactlyOnceWith(replacement.message.key, expect.any(Array), mesh, undefined);
    },
  );

  it('does not draw sun scratch maps in debug until toggled, or after toggling off', () => {
    const { recorder, shadows, light, next, reply, frame } = tracedShadows(true);
    const clone = vi.spyOn(light, 'clone');
    reply(next());
    expect(recorder!.measureScratch).toBe(false);
    const off = frame()!;
    expect(off.measureScratch).toBe(false);
    expect(off.rows.at(-1)!.measureScratch).toBe(false);
    expect(off.rows.at(-1)!.draws.some(({ kind }) => kind === 'refresh')).toBe(true);
    expect(off.rows.at(-1)!.draws.every(({ scratchCpuRealMs }) => scratchCpuRealMs === undefined)).toBe(true);
    expect(clone).not.toHaveBeenCalled();
    recorder!.toggleScratch();
    expect(recorder!.measureScratch).toBe(true);
    shadows.setSun(true);
    const on = frame()!;
    expect(on.measureScratch).toBe(true);
    expect(on.rows.at(-1)!.measureScratch).toBe(true);
    expect(on.rows.at(-1)!.draws.some(({ scratchCpuRealMs }) => scratchCpuRealMs !== undefined)).toBe(true);
    expect(clone).toHaveBeenCalled();
    clone.mockClear();
    recorder!.toggleScratch();
    shadows.setSun(true);
    const offAgain = frame()!;
    expect(offAgain.measureScratch).toBe(false);
    expect(offAgain.rows.map(({ measureScratch }) => measureScratch)).toEqual([false, true, false]);
    expect(offAgain.rows.at(-1)!.draws.every(({ scratchCpuRealMs }) => scratchCpuRealMs === undefined)).toBe(true);
    expect(clone).not.toHaveBeenCalled();
  });

  it('records a bash as the terrain damage behind its mesh change and the shadow redraw that follows', () => {
    const { f, recorder, next, reply, frame } = tracedShadows(true);
    recorder!.toggleScratch();
    reply(next());
    const before = frame()!;
    const draw = before.rows.at(-1)!.draws.find(({ kind }) => kind === 'refresh');
    expect(draw).toBeDefined();
    expect(Number.isFinite(draw!.cpuRealMs)).toBe(true);
    expect(draw!.cpuRealMs).toBeGreaterThanOrEqual(0);
    expect(before.counts.refreshCpuRealMs.mean).toBe(draw!.cpuRealMs);
    expect(before.counts.refreshCpuRealMs.total).toBe(draw!.cpuRealMs);
    expect(draw!.scratchCpuRealMs).toBeDefined();
    const scratch = Object.values(before.counts.scratchCpuRealMs);
    expect(scratch.length).toBeGreaterThan(0);
    expect(scratch.every(({ samples, total, mean }) => samples > 0 && Number.isFinite(total) && mean === total)).toBe(
      true,
    );
    expect(before.counts.meshSources.streaming).toBeGreaterThan(0);
    expect(before.counts.meshSources.terrainDamage).toBeUndefined();
    expect(f.playerStrike(20)).toBe(true);
    expect(f.world.getBlock(...cell)).toBe(0);
    reply(next());
    const { rows, counts } = frame()!;
    const bashed = rows.at(-1)!;
    expect(bashed.meshChanges.length).toBeGreaterThan(0);
    expect(new Set(bashed.meshChanges.flatMap(({ sources }) => sources))).toEqual(new Set(['terrainDamage']));
    expect(bashed.decision?.mesh.changed).toBe(true);
    expect(counts.meshSources.terrainDamage).toBeGreaterThan(0);
    let refreshed = bashed;
    for (let elapsed = 1; elapsed < SUN_SHADOW_FIXTURE.redraw.meshFrames && !refreshed.drew; elapsed += 1) {
      refreshed = frame()!.rows.at(-1)!;
    }
    expect(refreshed.drew).toBe(true);
    expect(refreshed.decision?.mesh.version).toBe(bashed.decision?.mesh.version);
    expect(frame()!.rows.at(-1)!.decision?.mesh.changed).toBe(false);
  });

  it('keeps a bash named when a later edit makes its mesh stale before it is drawn', () => {
    const { f, streamer, next, reply, frame } = tracedShadows(true);
    reply(next());
    frame();
    expect(f.playerStrike(20)).toBe(true);
    const bashed = next();
    streamer.markEdited([bashed.message.key.split(',').map(Number) as Vec3], 'fire');
    reply(bashed);
    expect(frame()!.rows.at(-1)!.meshChanges).toEqual([]);
    reply(next());
    const { meshChanges } = frame()!.rows.at(-1)!;
    expect(new Set(meshChanges.flatMap(({ sources }) => sources))).toEqual(new Set(['terrainDamage', 'fire']));
  });

  it('records and names nothing outside a debug run', () => {
    const { f, meshes, set, shadows, recorder, next, reply, frame } = tracedShadows(false);
    expect(recorder).toBeUndefined();
    expect(shadows.observer).toBeUndefined();
    expect(meshes.onVersion).toBeUndefined();
    reply(next());
    const clock = vi.spyOn(performance, 'now');
    try {
      frame();
      expect(clock).not.toHaveBeenCalled();
    } finally {
      clock.mockRestore();
    }
    expect(f.playerStrike(20)).toBe(true);
    reply(next());
    frame();
    expect(set.mock.calls.length).toBeGreaterThan(1);
    expect(set.mock.calls.every(([, , , sources]) => sources === undefined)).toBe(true);
  });

  it.each([false, true])(
    'publishes no terrain removal notification for resisted, partial or refused blows (full destinations: %s)',
    (full) => {
      const edited = vi.fn<(chunks: Vec3[]) => void>();
      const f = fixture({ resident: true, full }, undefined, edited);
      expect(f.playerStrike(1)).toBe(true);
      expect(f.world.blockDamage.get(cell)).toBeUndefined();
      expect(f.playerStrike(full ? 20 : 4)).toBe(true);
      expect(f.world.blockDamage.get(cell)?.damage).toBe(full ? 20 : 4);
      expect(f.world.getBlock(...cell)).toBe(f.floor);
      expect(edited).not.toHaveBeenCalled();
    },
  );
  it('keeps complete affected columns and consumed supply through real streamer unload and return', () => {
    const f = fixture();
    expect(f.strike()?.outcome).toBe('broken');
    const before = f.snapshot();
    expect(before.world.rolledColumns).toEqual(expect.arrayContaining(['0,0', '1,0']));
    const { streamer } = meshing(f);
    streamer.onColumn = (cx, cz) => f.session.onColumn(cx, cz, f.source);
    const unload = vi.fn();
    streamer.onColumnUnload = unload;
    const supply = vi.spyOn(f.source, 'furnitureIn');
    const serve = (x: number, z: number) => {
      for (let step = 0; step < 32 && !streamer.isReady(x, z); step += 1) {
        streamer.update(x, z);
      }
    };
    serve(cell[0], cell[2]);
    expect(streamer.isReady(...([cell[0], cell[2]] as const))).toBe(true);
    expect(streamer.hasGeneratedColumn(0, 0)).toBe(true);
    serve(20 * CHUNK, 20 * CHUNK);
    expect(unload).toHaveBeenCalledWith(0, 0);
    expect(streamer.hasGeneratedColumn(0, 0)).toBe(false);
    expect(f.world.getChunk(0, 0, 0)).toBeDefined();
    expect(f.world.getChunk(1, 0, 0)).toBeDefined();
    serve(cell[0], cell[2]);
    expect(streamer.hasGeneratedColumn(0, 0)).toBe(true);
    expect(supply.mock.calls.some(([cx, cz]) => (cx === 0 || cx === 1) && cz === 0)).toBe(false);
    expect(f.inventory.snapshotState()).toEqual(before.character.inventory);
    expect(f.snapshot().world.columns).toEqual(before.world.columns);
    expect(f.world.getBlock(...marker)).toBe(f.floor);
    expect(f.world.getBlock(...cell)).toBe(0);
  });

  it('admits a canonical fall path deeper than the resident-only furniture search limit', () => {
    const f = fixture();
    const deep: TerrainPlan = {
      ...f.terrain,
      scale: { ...scale, minCy: -3 },
      shape: { ...f.terrain.shape, minHeightMetres: -35.5, maxHeightMetres: -35.5 },
    };
    const canonical = new CanonicalTerrain(f.world, createTerrainEvaluator(deep));
    const source: ColumnSource = {
      ...f.source,
      furnitureIn: (cx, cz) => (cx === 0 && cz === 0 ? [f.spawns[0]!] : []),
      lootPointsIn: () => [],
    };
    const result = strikeTerrain(
      {
        terrain: canonical,
        project: () => f.session.projectSupply(source),
        takenIn: () => false,
        mover: {
          inventory: f.inventory,
          terrainSolid: () => false,
          blockSize: 0.5,
          player: f.session.body,
          others: [],
          stamina: 100,
        },
      },
      cell,
      { strength: 20, kind: 'blunt' },
      'work',
    );
    expect(result?.outcome).toBe('broken');
    const items = [...f.inventory.items()].filter(({ item }) => item.type === stock);
    expect(items).toHaveLength(3);
    for (const { item } of items) {
      const at = f.inventory.locate(item);
      expect(at?.kind).toBe('pile');
      if (at?.kind === 'pile') {
        expect(at.pile.pos[1]).toBe(-70);
        expect(canonical.getBlock(at.pile.pos[0], at.pile.pos[1] - 1, at.pile.pos[2])).toBe(f.floor);
      }
    }
  });
  it('resists without owners or overlay, then publishes partial damage with complete stamped terrain', async () => {
    const f = fixture();
    const before = owners(f);
    const project = vi.spyOn(f.session, 'projectSupply');
    const inventoryProject = vi.spyOn(f.inventory, 'project');
    expect(f.strike(1)?.outcome).toBe('resisted');
    expect(project).not.toHaveBeenCalled();
    expect(inventoryProject).not.toHaveBeenCalled();
    expect(owners(f)).toEqual(before);
    expect(f.world.chunks.size).toBe(0);
    expect(f.strike(4, 'cut')?.outcome).toBe('damaged');
    const entry = f.world.blockDamage.get(cell)!;
    expect(entry.damage).toBe(2);
    const restored = await restore(f, {});
    expect(restored.world.blockDamage.get(cell)).toEqual(entry);
    expect(restored.world.snapshotColumns((id) => restored.registry.blocks[id]!.id)).toEqual(
      f.snapshot().world.columns,
    );
    expect(restored.canonical.getBlock(...marker)).toBe(f.floor);
    expect(restored.world.getBlock(...cell)).toBe(f.floor);
    const root = restored.inventory.entities.at(...f.spawns[0]!.spec.pos)!;
    const content = root.pockets![0]![0]!.item;
    restored.arrive();
    expect(restored.inventory.entities.at(...f.spawns[0]!.spec.pos)).toBe(root);
    expect(root.damage).toBe(2);
    expect(root.pockets![0]![0]!.item).toBe(content);
    const after = restored.inventory.snapshotState();
    restored.arrive();
    expect(restored.inventory.snapshotState()).toEqual(after);
  });
  it('records a blow that only damages without copying the world when its column has no supply left', () => {
    const [copied, direct] = [fixture({ arrived: true }), fixture({ arrived: true })];
    expect(copied.strike(4, 'cut')?.outcome).toBe('damaged');
    const project = vi.spyOn(direct.inventory, 'project');
    expect(direct.session.strikeTerrainCell(cell, { strength: 4, kind: 'cut' }, 'work', { sound: false })).toBe(true);
    expect(project).not.toHaveBeenCalled();
    expect(direct.world.blockDamage.get(cell)).toEqual(copied.world.blockDamage.get(cell));
    expect(direct.snapshot()).toEqual(copied.snapshot());
  });
  it('takes a neighbour’s supply that reaches a column in before recording damage there', () => {
    const f = fixture();
    f.session.onColumn(1, 0, f.source);
    const wall: Vec3 = [CHUNK + 3, 3, 3];
    const shelf = f.spawns[0]!.spec.pos;
    expect(f.inventory.entities.at(...shelf)).toBeUndefined();
    expect(f.session.strikeTerrainCell(wall, { strength: 4, kind: 'cut' }, 'work', { sound: false })).toBe(true);
    expect(f.world.blockDamage.get(wall)?.damage).toBeGreaterThan(0);
    expect(f.inventory.entities.at(...shelf)).toBeDefined();
  });
  describe('tree trunks', () => {
    /** The struck cell is a trunk joined upward to a trunk column; `canopy` ends that column in a canopy block. */
    const tree = (canopy: boolean) => {
      const f = fixture();
      const struck = f.registry.blocks[f.floor]!;
      f.registry.blocks[f.floor] = { ...struck, tree: 'trunk' };
      const top: Vec3 = [cell[0], 6, cell[2] - 1];
      if (canopy) {
        f.registry.blockIds.set('fixture_canopy', f.registry.blocks.length);
        f.registry.blocks.push({ ...struck, id: 'fixture_canopy', tree: 'canopy' });
        f.canonical.ensureCell(...top);
        f.world.setBlock(...top, f.registry.blockIds.get('fixture_canopy')!);
      }
      return { f, top };
    };
    it('refuses a blow on a trunk that carries canopy, leaving trunk and canopy untouched', () => {
      const { f, top } = tree(true);
      const canopy = f.registry.blockIds.get('fixture_canopy')!;
      const before = owners(f);
      const struck = f.strike(f.registry.blockMaterials.get('fixture_material')!.durability * 2);
      expect(struck).toEqual({ outcome: 'refused', cause: 'canopy', recordedDamage: false, destroyed: [], edited: [] });
      expect(f.canonical.getBlock(...cell)).toBe(f.floor);
      expect(f.canonical.getBlock(...top)).toBe(canopy);
      expect(f.world.blockDamage.get(cell)).toBeUndefined();
      expect(f.world.support.cascading).toBe(false);
      expect(owners(f)).toEqual(before);
    });
    it('refuses a trunk whose canopy search runs out of budget before clearing it', () => {
      const { f } = tree(false);
      const [tuning] = f.registry.supportTuning.values();
      f.registry.supportTuning.set(tuning!.id, { ...tuning!, trunkSearchCells: 3 });
      const before = owners(f);
      const struck = f.strike(f.registry.blockMaterials.get('fixture_material')!.durability * 2);
      expect(struck).toEqual({ outcome: 'refused', cause: 'canopy', recordedDamage: false, destroyed: [], edited: [] });
      expect(f.canonical.getBlock(...cell)).toBe(f.floor);
      expect(f.world.blockDamage.get(cell)).toBeUndefined();
      expect(owners(f)).toEqual(before);
    });
    it('resists a blow on an unbreakable trunk without support tuning, which such a stack may omit', () => {
      const { f } = tree(true);
      const material = f.registry.blockMaterials.get('fixture_material')!;
      f.registry.blockMaterials.set(material.id, { ...material, breakable: false });
      f.registry.supportTuning.clear();
      expect(f.strike(material.durability * 2)).toEqual({
        outcome: 'resisted',
        recordedDamage: false,
        destroyed: [],
        edited: [],
      });
    });
    it('breaks a trunk that carries no canopy like any other block', () => {
      const { f } = tree(false);
      expect(f.strike(f.registry.blockMaterials.get('fixture_material')!.durability * 2)?.outcome).toBe('broken');
    });
  });
  it('keeps an unbreakable material standing through a blow that would break it', () => {
    const f = fixture();
    const material = f.registry.blockMaterials.get('fixture_material')!;
    f.registry.blockMaterials.set(material.id, { ...material, breakable: false });
    const before = owners(f);
    expect(f.strike(material.durability * 2)).toEqual({
      outcome: 'resisted',
      recordedDamage: false,
      destroyed: [],
      edited: [],
    });
    expect(f.canonical.getBlock(...cell)).toBe(f.floor);
    expect(f.world.blockDamage.get(cell)).toBeUndefined();
    expect(owners(f)).toEqual(before);
  });

  it('removes a floorless shelf, conserves all drops, and agrees across terrain and supply arrival orders', async () => {
    const variants: Variant[] = [
      {},
      { resident: true, reverse: true },
      { arrived: true },
      { resident: true, arrived: true, reverse: true },
    ];
    const results = await Promise.all(
      variants.map(async (variant) => {
        const f = fixture(variant);
        expect(f.strike()?.outcome).toBe('broken');
        expect(f.world.getBlock(...cell)).toBe(0);
        expect(f.world.blockDamage.get(cell)).toBeUndefined();
        expect(f.inventory.entities.at(...f.spawns[0]!.spec.pos)).toBeUndefined();
        expect(f.canonical.getBlock(...marker)).toBe(f.floor);
        expect(f.canonical.getBlock(CHUNK, 3, 2)).toBe(f.floor);
        expect(f.inventory.entities.at(...f.spawns[1]!.spec.pos)?.damage).toBe(4);
        const items = [...f.inventory.items()].map(({ item }) => item).filter(({ type }) => type === stock);
        expect(items.reduce((sum, item) => sum + item.count, 0)).toBe(6);
        expect(items.map(({ condition }) => condition).sort((a, b) => a - b)).toEqual([0.4, 0.6, 0.7, 0.8, 1, 1]);
        expect(new Set(items.map(({ uid }) => uid)).size).toBe(items.length);
        const post = logical(f);
        const restored = await restore(f, variant);
        const furnish = vi.spyOn(restored.source, 'furnitureIn');
        restored.arrive();
        expect(furnish).not.toHaveBeenCalled();
        deepStrictEqual(logical(restored), post);
        f.arrive();
        deepStrictEqual(logical(f), post);
        return post;
      }),
    );
    for (const result of results.slice(1)) {
      deepStrictEqual(result, results[0]);
    }
  });

  it('retains only full damage on a no-room refusal, restores it, then retries after owner consumption', async () => {
    const variants: Variant[] = [{ full: true }, { full: true, arrived: true, resident: true, reverse: true }];
    const results = await Promise.all(
      variants.map(async (variant) => {
        const f = fixture(variant);
        const before = owners(f);
        expect(f.strike()?.outcome).toBe('refused');
        expect(owners(f)).toEqual(before);
        expect(f.world.getBlock(...cell)).toBe(f.floor);
        expect(f.world.blockDamage.get(cell)?.damage).toBe(20);
        if (!variant.resident) {
          expect(f.world.getChunk(1, 0, 0)).toBeUndefined();
        }
        const restored = await restore(f, variant);
        expect(restored.world.blockDamage.get(cell)).toEqual(f.world.blockDamage.get(cell));
        restored.arrive();
        const normalized = logical(restored);
        expect(restored.inventory.entities.at(...f.spawns[0]!.spec.pos)).toBeDefined();
        expect(restored.strike(2)?.outcome).toBe('refused');
        deepStrictEqual(logical(restored), normalized);
        const ground = [...restored.inventory.piles.values()]
          .filter(({ pos }) => pos[1] === 1 && pos[2] === 3)
          .sort((a, b) => a.pos[0] - b.pos[0]);
        expect(ground.length).toBeGreaterThanOrEqual(3);
        for (const pile of ground.slice(0, 3)) {
          expect(restored.inventory.consume(pile.items[0]!.item)).toBe(true);
        }
        expect(restored.strike(2)?.outcome).toBe('broken');
        expect(restored.world.blockDamage.get(cell)).toBeUndefined();
        expect(restored.inventory.entities.at(...f.spawns[0]!.spec.pos)).toBeUndefined();
        return logical(restored);
      }),
    );
    expect(results[0]).toEqual(results[1]);
  });

  it('replans when destination search discovers authored piles in another column', () => {
    const f = fixture({ narrow: true, full: true });
    const projection = f.session.projectSupply(f.source);
    const publish = vi.spyOn(projection, 'publish');
    const before = owners(f);
    const result = strikeTerrain(
      {
        terrain: f.canonical,
        project: () => projection,
        takenIn: () => false,
        mover: {
          inventory: f.inventory,
          terrainSolid: () => false,
          blockSize: 0.5,
          player: f.session.body,
          others: [],
          stamina: 100,
        },
      },
      cell,
      { strength: 20, kind: 'blunt' },
      'work',
    );
    expect(projection.revision).toBeGreaterThan(1);
    expect(result?.outcome).toBe('refused');
    expect(publish).not.toHaveBeenCalled();
    expect(owners(f)).toEqual(before);
    expect(f.world.getChunk(1, 0, 0)).toBeUndefined();
  });

  it('ruins a ceiling mount with the block it hangs from', () => {
    const f = fixture({ lamp: true, resident: true, arrived: true });
    expect(f.inventory.entities.at(...lampPos)).toBeDefined();
    const result = f.strike();
    expect(result?.outcome).toBe('broken');
    expect(result?.destroyed.map(({ type }) => type)).toContain(lampType);
    expect(f.inventory.entities.at(...lampPos)).toBeUndefined();
  });

  it('passes over a ceiling mount that its blast ruined with the block it hangs from', () => {
    const f = fixture({ lamp: true, resident: true, arrived: true });
    const grenade = f.inventory.create(grenadeType);
    f.session.fuses.togglePin(grenade);
    expect(f.inventory.add(grenade, { kind: 'pile', pos: [lampPos[0], lampPos[1] - 1, lampPos[2]] })).toBe(true);
    const fuse = f.registry.items.get(grenadeType)!.explosive!.fuseSimSeconds;
    expect(() => f.session.sim.scheduler.advance(fuse + 0.5)).not.toThrow();
    expect(f.inventory.itemByUid(grenade.uid)).toBeUndefined();
    expect(f.world.getBlock(...cell)).not.toBe(f.floor);
    expect(f.inventory.entities.at(...lampPos)).toBeUndefined();
  });

  it("marks the player's own break as dug and a blast's not", () => {
    const worked = fixture({ resident: true, arrived: true });
    expect(worked.playerStrike(20)).toBe(true);
    expect(worked.world.getBlock(...cell)).toBe(0);
    expect(worked.world.dug.has(...cell)).toBe(true);
    const blasted = fixture({ resident: true, arrived: true });
    const grenade = blasted.inventory.create(grenadeType);
    blasted.session.fuses.togglePin(grenade);
    expect(blasted.inventory.add(grenade, { kind: 'pile', pos: [cell[0], cell[1] - 2, cell[2]] })).toBe(true);
    blasted.session.sim.scheduler.advance(blasted.registry.items.get(grenadeType)!.explosive!.fuseSimSeconds + 0.5);
    expect(blasted.world.getBlock(...cell)).toBe(0);
    expect(blasted.world.dug.snapshotState()).toEqual([]);
  });

  it('digs nothing when the player breaks a block they placed, so the ground under it eases again', () => {
    const f = fixture({ resident: true, arrived: true });
    f.world.support.markPlaced(cell);
    expect(f.playerStrike(20)).toBe(true);
    expect(f.world.getBlock(...cell)).toBe(0);
    expect(playerWork(f.world)(...cell)).toBe(false);
  });

  it('keeps a dug mark through a save', async () => {
    const variant = { resident: true, arrived: true };
    const f = fixture(variant);
    expect(f.playerStrike(20)).toBe(true);
    const restored = await restore(f, variant);
    expect(restored.world.dug.has(...cell)).toBe(true);
  });

  it.each([
    ['open', 'breaks a piece hung half way down the path of a falling block', false],
    ['shaft', 'brings a block down past a piece whose things have no room, and leaves the piece', true],
  ] as const)('%s: %s', (fall, _name, stays) => {
    const f = fixture({ arrived: true, fall });
    const rung = () => f.inventory.entities.at(...rungPos);
    expect(rung()).toBeDefined();
    f.drop();
    expect(f.canonical.getBlock(...falling)).toBe(0);
    expect(f.canonical.getBlock(...landed)).toBe(f.registry.blockIds.get(rubbleType));
    expect(rung() !== undefined).toBe(stays);
  });

  it('removes a floorless fixed leaf instead of merely opening it', () => {
    const f = fixture({ leaf: true });
    expect(f.strike()?.outcome).toBe('broken');
    expect(f.inventory.entities.at(...f.spawns[0]!.spec.pos)).toBeUndefined();
    f.arrive();
    expect(f.inventory.entities.at(...f.spawns[0]!.spec.pos)).toBeUndefined();
  });

  it('matches add collision refusal before or after arrival without orphan stock', () => {
    const results = [false, true].map((arrived) => {
      const f = fixture({ collision: true, arrived });
      expect(f.strike()?.outcome).toBe('broken');
      f.arrive();
      expect([...f.inventory.items()].filter(({ item }) => item.condition === 0.6 || item.condition === 0.8)).toEqual(
        [],
      );
      expect([...f.inventory.items()].filter(({ item }) => item.condition === 0.3)).toHaveLength(1);
      return logical(f);
    });
    expect(results[0]).toEqual(results[1]);
  });

  it('shares remaining pile capacity across two dependants and rubble, refusing the whole floor loss', () => {
    const f = fixture({ arrived: true });
    for (const x of [cell[0], cell[0] + 1]) {
      expect(
        f.inventory.furnish(
          { type: shelfType, pos: [x, 5, 3], size: [1, 1, 1], facing: 'n', fixed: true },
          [stockRoll(0.2)],
          [],
          1,
        ),
      ).toBeDefined();
    }
    const before = owners(f);
    expect(f.strike()?.outcome).toBe('refused');
    expect(owners(f)).toEqual(before);
    const left = f.inventory.entities.at(cell[0], 5, 3)!;
    expect(f.inventory.consume(left.pockets![0]![0]!.item)).toBe(true);
    expect(f.strike(2)?.outcome).toBe('broken');
    expect(f.inventory.entities.at(cell[0], 5, 3)).toBeUndefined();
    expect(f.inventory.entities.at(cell[0] + 1, 5, 3)).toBeUndefined();
  });

  it('uses player weapon impulse and kind for terrain only when no entity is struck', () => {
    for (const entityFirst of [false, true]) {
      const f = fixture({ resident: true });
      const target: Vec3 = [CHUNK - 1, 3, 3];
      const piece = entityFirst
        ? f.inventory.furnish({ type: shelfType, pos: target, size: [1, 1, 1], facing: 'n' })
        : undefined;
      const hands = { right: null, left: null };
      f.session.playerCombat.beginMeleeSwing({
        origin: [CHUNK - 0.5, 4.9, 3.5],
        direction: [0, -1, 0],
        weapon: { ...FISTS_MELEE, damage: 999, impulse: 4, type: 'cut' },
        profile: 'fists',
        twoHanded: false,
        hands,
      });
      f.session.playerCombat.tick(f.session.playerCombat.activeMeleeAction!.contactAt, hands);
      if (entityFirst) {
        expect(piece?.damage).toBe(4);
        expect(f.world.blockDamage.get(target)).toBeUndefined();
      } else {
        expect(f.world.blockDamage.get(target)?.damage).toBe(2);
      }
    }
  });
});

/**
 * An actor shut in a pocket of one-cell-thick terrain walls, authored into the terrain plan so they reach the
 * session's collision shape, with the player pacing outside in plain sight (nothing is opaque) so the actor chases
 * prey past the wall: a chaser bashes on every attack cooldown, where one only investigating a sound bashes
 * intermittently and would need far longer than a test can afford.
 */
const pocket = (actorType: string, wallType: string) => {
  const registry = fixtureRegistry();
  const world = new World();
  const floor = registry.blockIds.get(floorType)!;
  const wall = registry.blockIds.get(wallType)!;
  const [x0, x1, z0, z1, top] = [6, 9, 6, 9, 5];
  const walls: BlockBox[] = [
    { min: [x0, 1, z0], max: [x1 + 1, top, z0 + 1], block: wall },
    { min: [x0, 1, z1], max: [x1 + 1, top, z1 + 1], block: wall },
    { min: [x0, 1, z0 + 1], max: [x0 + 1, top, z1], block: wall },
    { min: [x1, 1, z0 + 1], max: [x1 + 1, top, z1], block: wall },
  ];
  const terrain: TerrainPlan = {
    seed: 7,
    scale,
    blocks: { grass: floor, dirt: floor, rock: floor, sand: floor, water: floor },
    shape: {
      minHeightMetres: 0,
      maxHeightMetres: 0,
      beachBelowMetres: 0,
      dirtDepthMetres: 1,
      featureSizeMetres: 1,
      octaves: 1,
    },
    site: { kind: 'natural' },
    structures: walls,
  };
  const evaluator = createTerrainEvaluator(terrain);
  const canonical = new CanonicalTerrain(world, evaluator);
  const source: ColumnSource = {
    furnitureIn: () => [],
    lootPointsIn: () => [],
    supplySourcesIn: () => [],
    actorsIn: () => [],
  };
  let paces = 0;
  const session = createSession({
    registry,
    actorFigureFiles: stackActorFigureFiles(registry),
    world,
    scale,
    seed: 7,
    start: 43_200,
    spawn: [(x0 + x1) / 2, 1, z1 + 4],
    terrainDestruction: { terrain: canonical, source },
    isSolid: (x, y, z) => registry.blocks[world.getBlock(x, y, z)]!.solid,
    isOpaque: () => false,
    ready: () => true,
    controls: {
      active: () => true,
      // Paces to and fro along the wall, so its footsteps carry and it never walks off.
      intent: () => {
        paces += 1;
        return { ...IDLE, right: Math.floor(paces / 60) % 2 === 0 ? 1 : -1 };
      },
      yaw: () => 0,
      pitch: () => 0,
      walking: () => true,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    refusal: () => undefined,
    onRead: () => undefined,
  });
  installColumn(world, evaluator.generateColumn(0, 0));
  session.sim.paused = false;
  const id = session.actors.add(registry.actors.get(actorType)!, [(x0 + x1 + 1) / 2, 1, (z0 + z1 + 1) / 2]);
  const actor = () => session.actors.store.get(id)!;
  const wallCells = walls.flatMap(({ min: [mx, my, mz], max: [nx, ny, nz] }) => {
    const cells: Vec3[] = [];
    for (let x = mx; x < nx; x++) {
      for (let y = my; y < ny; y++) {
        for (let z = mz; z < nz; z++) {
          cells.push([x, y, z]);
        }
      }
    }
    return cells;
  });
  const damaged = () => wallCells.filter((at) => world.blockDamage.get(at) !== undefined);
  const broken = () => wallCells.filter((at) => world.getBlock(...at) !== wall);
  /** Steps simulated time until `done` holds or the bound runs out; true when it held. */
  const run = (simSecondsBound: number, done: () => boolean) => {
    const dt = 1 / 30;
    for (let t = 0; t < simSecondsBound; t += dt) {
      if (done()) {
        return true;
      }
      session.frame(dt);
    }
    return done();
  };
  const outside = () => actor().body.pos[2] > z1 + 1;
  return { registry, world, session, actor, wall, wallCells, damaged, broken, run, outside };
};

describe('actor blows on terrain', () => {
  it.each(['plank_wall', 'brick'])(
    'leaves a %s wall a shambler cannot break whole and unmarked, and tells the shambler its blow was resisted',
    (wallType) => {
      const f = pocket('shambler', wallType);
      expect(f.run(60, () => f.actor().agent!.bashResisted)).toBe(true);
      expect(f.broken()).toEqual([]);
      expect(f.damaged()).toEqual([]);
      expect(f.outside()).toBe(false);
    },
  );

  it.each(['plank_wall', 'brick'])('lets a brute break a %s cell and walk out through the gap', (wallType) => {
    const f = pocket('brute_shambler', wallType);
    expect(f.run(600, f.outside)).toBe(true);
    expect(f.broken().length).toBeGreaterThan(0);
  });
});
