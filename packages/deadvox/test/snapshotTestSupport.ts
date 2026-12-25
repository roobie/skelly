import type { BodyTuningDef, Registry } from '@skelly/engine/content';
import { localIndex } from '@skelly/engine/internal/core/coords.ts';
import type { MapEntityStore } from '@skelly/engine/internal/core/entities.ts';
import { foodMillisecondsAt, projectFoodExposure } from '@skelly/engine/internal/core/food.ts';
import { SAVE_SCHEMA_VERSION } from '@skelly/engine/internal/core/saveFormat.ts';
import type { snapshotSession } from '@skelly/engine/internal/core/saveState.ts';
import type { PlayerInputSample } from '@skelly/engine/internal/game/session.ts';
import { compareCodeUnits, type StartupContent } from '@skelly/engine/packs';
import { encodeSave, type SaveContentQuery, type SaveSnapshot, type SaveVersionComponents } from '@skelly/engine/save';
import { createSession, IDLE, startForSite } from '@skelly/engine/session';
import { SkyFields } from '@skelly/engine/sky';
import { BlockEntities, CHUNK, Chunk, makeScale, toChunk, type Vec3, World, worldSolid } from '@skelly/engine/world';
import { contentLookup as lookupSaveContent } from '@skelly/presentation/ui';
import { stackActorFigureFiles, withFixtureFigures } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { SnapshotSite } from './fixtures/snapshotSite.ts';
import { terrainFor } from './fixtures/terrain.ts';
import type { MoveIntent, StanceToggle } from './playerFixture.ts';
import { withPlayerBodyTuning } from './simulationFixture.ts';

const registry = baseRegistry();
// Decoding the stack's figures is most of a file's first runtime, so it is done once at collection and each
// runtime reads the cached map.
stackActorFigureFiles(registry);

export { registry };
export const registryWithPlayerBodyTuning = (body: BodyTuningDef): Registry => withPlayerBodyTuning(registry, body);
export const seed = 13;
export const scale = makeScale(0.5);
export const blockId = (id: string): number => {
  const found = registry.blockIds.get(id);
  if (found === undefined) {
    throw new Error(`Missing block ${id}`);
  }
  return found;
};

export const fixtureSite = new SnapshotSite(seed, registry, scale);
export const fixtureColumns: [number, number][] = [];
for (let cz = toChunk(fixtureSite.bounds.z0); cz <= toChunk(fixtureSite.bounds.z1 - 1); cz++) {
  for (let cx = toChunk(fixtureSite.bounds.x0); cx <= toChunk(fixtureSite.bounds.x1 - 1); cx++) {
    if (fixtureSite.furnitureIn(cx, cz).length > 0 || fixtureSite.actorsIn(cx, cz).length > 0) {
      fixtureColumns.push([cx, cz]);
    }
  }
}
const fixtureTerrain = terrainFor(fixtureSite, registry, scale, seed);
const foundActorColumn = fixtureColumns.find(([cx, cz]) => fixtureSite.actorsIn(cx, cz).length > 0);
if (!foundActorColumn) {
  throw new Error('Snapshot fixture has no actor column');
}
export const fixtureActorColumn: [number, number] = foundActorColumn;
const chunksByColumn = new Map<string, Chunk[]>();
const fixtureChunksFor = (columns: readonly [number, number][]): Chunk[] =>
  columns.flatMap(([cx, cz]) => {
    const key = `${cx},${cz}`;
    let chunks = chunksByColumn.get(key);
    if (!chunks) {
      chunks = fixtureTerrain.generateColumn(cx, cz);
      chunksByColumn.set(key, chunks);
    }
    return chunks;
  });

const cloneFixtureChunk = (source: Chunk): Chunk => {
  const copy = new Chunk(source.cx, source.cy, source.cz, source.uniformId ?? 0);
  const data = source.raw();
  if (!data) {
    return copy;
  }
  for (let y = 0; y < CHUNK; y++) {
    for (let z = 0; z < CHUNK; z++) {
      for (let x = 0; x < CHUNK; x++) {
        const id = data[localIndex(x, y, z)]!;
        if (id !== 0) {
          copy.set(x, y, z, id);
        }
      }
    }
  }
  return copy;
};

export type Runtime = ReturnType<typeof createRuntime>;

// These stand in for the streamer (`packages/engine/src/game/streamer.ts`, `Streamer`), so a touched column's
// resident chunks are neither regenerated nor dropped.
export const addFixtureColumn = (runtime: Runtime, cx: number, cz: number): void => {
  for (const chunk of fixtureChunksFor([[cx, cz]])) {
    if (!(runtime.world.isTouched(cx, cz) && runtime.world.getChunk(chunk.cx, chunk.cy, chunk.cz))) {
      runtime.world.addChunk(cloneFixtureChunk(chunk));
    }
  }
};

export const removeFixtureColumn = (runtime: Runtime, cx: number, cz: number): void => {
  if (runtime.world.isTouched(cx, cz)) {
    return;
  }
  for (let cy = scale.minCy; cy <= scale.maxCy; cy++) {
    runtime.world.removeChunk(cx, cy, cz);
  }
};

// The scenario factory builds the same session the game does (`packages/engine/src/game/session.ts`) and only
// supplies what the DOM would: controls, sound output, and the fixture world. Fresh and
// restored runs share it.
// biome-ignore lint/complexity/noExcessiveCognitiveComplexity: keep test runtime wiring in one auditable place.
export function createRuntime(
  snapshot?: ReturnType<typeof snapshotSession>,
  fixture: boolean | 'right' | 'left' = false,
  columnsOverride?: readonly [number, number][],
  options: {
    spawn?: Vec3;
    start?: number;
    startState?: Parameters<typeof createSession>[0]['startState'];
    yaw?: number;
    active?: boolean;
    intent?: () => MoveIntent;
    ready?: (x: number, z: number) => boolean;
    actorReady?: (x: number, z: number) => boolean;
    readyHeld?: () => boolean;
    aimingDownSights?: () => boolean;
    useDominant?: () => void;
    wobbleFlatOverride?: number;
    wobbleNoiseScaleOverride?: number;
    sampleAtPlayerTick?: (
      tick: number,
      live: PlayerInputSample,
      time: number,
      compression: number,
    ) => PlayerInputSample;
    onOpaque?: () => void;
    onDetonation?: Parameters<typeof createSession>[0]['onDetonation'];
    registry?: Registry;
    /**
     * The world seed housing baselines and the simulation derive from, for a start whose own seed stages what the test
     * checks; the fixture terrain stays the shared site's.
     */
    seed?: number;
    /** Fixture type ids, each wearing the figures of the registered type it copies. */
    fixtureFigures?: Readonly<Record<string, string>>;
    powerDevices?: import('@skelly/engine/internal/core/sitePower.ts').PlacedPowerDevice[];
    skyBoxes?: readonly import('@skelly/engine/internal/core/skylight.ts').SkyBounds[];
    vehicleMotion?: Parameters<typeof createSession>[0]['vehicleMotion'];
    /** Owns the terrain under the world, for what settles when something leaves its cells. */
    terrainDestruction?: (world: World) => NonNullable<Parameters<typeof createSession>[0]['terrainDestruction']>;
  } = {},
) {
  const { sampleAtPlayerTick } = options;
  const contentRegistry = options.registry ?? registry;
  const restFixture = fixture === true;
  const handedness = typeof fixture === 'string' ? fixture : undefined;
  const site = fixtureSite;
  const columns = columnsOverride ?? (restFixture ? fixtureColumns : [fixtureActorColumn]);
  const { x1 } = site.bounds;
  const world = new World();
  const worldSeed = options.seed ?? seed;
  const sharedEntities = new BlockEntities(contentRegistry, worldSeed);
  for (const chunk of fixtureChunksFor(columns)) {
    world.addChunk(cloneFixtureChunk(chunk));
  }
  const [editCx, editCz] = columns[0]!;
  const editChunk = [...world.chunks.values()].find((chunk) => chunk.cx === editCx && chunk.cz === editCz)!;

  const [sx, sy, sz] = site.spawn.pos.map((metres) => metres / scale.blockSize);
  // Real wiring refuses to rest with a shambler within 30 m, so the player starts falling well clear of the fixture's shamblers.
  const awayFromShamblers = x1 - sx! + 200;
  // Where the player is looking: the game reads this from its input, here it is plain state.
  const view = {
    yaw: options.yaw ?? site.spawn.yaw,
    pitch: 0.03,
    walk: false,
    stanceToggle: undefined as StanceToggle | undefined,
    intent: { ...IDLE },
  };
  const heardSounds: { event: string; file: string; time: number; position: [number, number, number] }[] = [];
  const spawn: Vec3 = options.spawn ?? [sx! + awayFromShamblers, sy! + 400, sz!];
  const restFixturePos: Vec3 = [spawn[0] + 2, spawn[1], spawn[2]];
  if (restFixture) {
    const sleepable = [...contentRegistry.furniture.values()].find((def) => def.rest?.sleep);
    if (!sleepable) {
      throw new Error('Snapshot fixture has no sleepable furniture definition');
    }
    if (!snapshot) {
      const placed = sharedEntities.add({
        type: sleepable.id,
        pos: restFixturePos,
        size: sleepable.size,
        facing: 'n',
      });
      if (!placed) {
        throw new Error('Could not place the snapshot rest fixture');
      }
    }
  }
  const session = createSession({
    registry: contentRegistry,
    ...(!snapshot && options.startState ? { startState: options.startState } : {}),
    actorFigureFiles: withFixtureFigures(stackActorFigureFiles(contentRegistry), options.fixtureFigures ?? {}),
    ...(options.powerDevices ? { powerDevices: options.powerDevices } : {}),
    ...(options.onDetonation ? { onDetonation: options.onDetonation } : {}),
    ...(options.skyBoxes
      ? {
          skyFields: new SkyFields(
            { world, entities: sharedEntities, registry: contentRegistry },
            { bottom: scale.minCy * CHUNK, top: (scale.maxCy + 1) * CHUNK - 1 },
            options.skyBoxes,
          ),
        }
      : {}),
    world,
    isSolid: worldSolid(world, contentRegistry, sharedEntities),
    isOpaque: (x, y, z) => {
      options.onOpaque?.();
      return world.getBlock(x, y, z) !== 0 || sharedEntities.isSolid(x, y, z);
    },
    entities: sharedEntities,
    scale,
    seed: worldSeed,
    start: options.start ?? BASE_CLOCK.start,
    spawn,
    wobbleFlatOverride: options.wobbleFlatOverride,
    wobbleNoiseScaleOverride: options.wobbleNoiseScaleOverride,
    ready: options.ready ?? (() => true),
    ...(options.actorReady ? { actorReady: options.actorReady } : {}),
    ...(options.vehicleMotion ? { vehicleMotion: options.vehicleMotion } : {}),
    ...(options.terrainDestruction ? { terrainDestruction: options.terrainDestruction(world) } : {}),
    controls: {
      active: () => options.active ?? Boolean(sampleAtPlayerTick),
      intent: options.intent ?? (() => view.intent),
      ...(sampleAtPlayerTick ? { sampleAtPlayerTick } : {}),
      ...(options.readyHeld ? { readyHeld: options.readyHeld } : {}),
      ...(options.aimingDownSights ? { aimingDownSights: options.aimingDownSights } : {}),
      ...(options.useDominant ? { useDominant: options.useDominant } : {}),
      consumeStanceToggle: () => {
        const pressed = view.stanceToggle;
        view.stanceToggle = undefined;
        return pressed;
      },
      yaw: () => view.yaw,
      pitch: () => view.pitch,
      walking: () => options.intent?.().walk ?? view.walk,
      descending: () => false,
    },
    audio: {
      play: ({ event, position, time, pick }) => {
        heardSounds.push({ event, file: pick.file, time, position: [...position] });
      },
    },
    notice: () => undefined,
    onRead: () => {
      throw new Error('Unexpected reading in snapshot fixture');
    },
    ...(snapshot ? { restore: snapshot } : {}),
    ...(handedness ? { handedness } : {}),
  });
  const { sim, inventory, entities, actors, spawner, rest, survival, quickbar, playerAudio } = session;
  if (session.restoredLook) {
    Object.assign(view, session.restoredLook);
  }
  const player = {
    body: session.body,
    get yaw() {
      return view.yaw;
    },
    get pitch() {
      return view.pitch;
    },
    get walk() {
      return view.walk;
    },
  };

  if (!snapshot) {
    session.body.vel[1] = -1;
    for (const [cx, cz] of columns) {
      session.onColumn(cx, cz, site);
    }
    if (!options.startState) {
      const backpack = inventory.create('school_backpack');
      const beans = inventory.create('canned_beans');
      if (!inventory.add(backpack, { kind: 'hand', side: 'right' })) {
        throw new Error('Could not hold fixture backpack');
      }
      inventory.add(beans, { kind: 'pocket', owner: backpack, pocket: 0 });
      const rag = inventory.create('rag');
      inventory.add(rag, { kind: 'pile', pos: [editCx * CHUNK + 2, editChunk.cy * CHUNK + 1, editCz * CHUNK + 2] });
      const flashlight = inventory.create('flashlight');
      if (!inventory.add(flashlight, { kind: 'hand', side: 'left' }) || survival.use(flashlight) !== undefined) {
        throw new Error('Could not hold and light fixture flashlight');
      }
      quickbar.assign(0, beans);
    }
    const container = [...entities.all].find((entity) => entity.pockets);
    if (container) {
      entities.markSearched(container);
    }
    const first = actors.store.entries().next().value as [number, unknown] | undefined;
    if (first && (restFixture || actors.store.size > 1)) {
      actors.store.remove(first[0]);
    }
    world.setBlock(editCx * CHUNK + 1, editChunk.cy * CHUNK + 1, editCz * CHUNK + 1, blockId('planks'));
  }
  const restAnchor = restFixture
    ? [...entities.all].find(
        (entity) =>
          entity.pos.every((coordinate, axis) => coordinate === restFixturePos[axis]) &&
          entities.defOf(entity).rest?.sleep,
      )
    : undefined;
  const restAnchorUid = restAnchor?.uid;
  if (restFixture && restAnchorUid === undefined) {
    throw new Error('Snapshot fixture has no sleepable furniture');
  }
  return {
    session,
    restAnchorUid,
    site,
    columns,
    world,
    sim,
    player,
    view,
    inventory,
    entities,
    sharedEntities,
    handling: session.queue,
    actors,
    spawner,
    rest,
    survival,
    quickbar,
    playerAudio,
    heardSounds,
    emitPlayerSound: session.playPlayerSound,
    toggleStance: (toggle: StanceToggle) => {
      view.stanceToggle = toggle;
    },
  };
}

export const capture = (runtime: Runtime) =>
  runtime.session.snapshot({ worldId: `world-${runtime.sim.seed}`, characterId: 'character-1' });
export const startRest = (runtime: Runtime, kind: 'rest' | 'sleep') => {
  if (runtime.restAnchorUid === undefined) {
    throw new Error('Rest fixture is not enabled');
  }
  return runtime.rest.start(kind, runtime.restAnchorUid);
};

// Test-only inspection reads the live runtime directly; it deliberately does not call a save serializer.
const inspectItem = (item: import('@skelly/engine/internal/core/items.ts').Item, at: number): unknown => ({
  uid: item.uid,
  type: item.type,
  count: item.count,
  lootedCount: item.lootedCount,
  condition: item.condition,
  charges: item.charges,
  on: item.on,
  madeAtGameTimestamp: item.madeAtGameTimestamp,
  foodExposure: item.foodExposure && projectFoodExposure(item.foodExposure, at),
  pockets: item.pockets?.map((grid) =>
    grid.map((placed) => ({ x: placed.x, y: placed.y, rotated: placed.rotated, item: inspectItem(placed.item, at) })),
  ),
});
export const inspect = (runtime: Runtime): unknown => {
  const at = foodMillisecondsAt(runtime.sim.calendar);
  const scheduler = (
    runtime.sim.scheduler as unknown as { entries: { spec: { id: string }; done: number; ticks: number }[] }
  ).entries;
  const spawns = (runtime.spawner as unknown as { spawned: Set<string> }).spawned;
  const { touched } = runtime.world as unknown as { touched: Set<string> };
  return {
    chunks: [...runtime.world.chunks.entries()]
      .sort(([a], [b]) => compareCodeUnits(a, b))
      .map(([key, chunk]) => [key, chunk.toArray()]),
    touched: [...touched].sort(),
    simulation: {
      seed: runtime.sim.seed,
      clock: runtime.sim.clock,
      time: runtime.sim.time,
      needs: { ...runtime.sim.needs },
      compression: {
        c: runtime.sim.compression.c,
        active: runtime.sim.compression.active,
        interruption: runtime.sim.compression.interruption,
      },
      dead: runtime.sim.dead,
      scheduler: scheduler.map((entry) => [entry.spec.id, entry.done, entry.ticks]),
    },
    player: {
      body: structuredClone(runtime.player.body),
      yaw: runtime.player.yaw,
      pitch: runtime.player.pitch,
      walk: runtime.player.walk,
      stance: runtime.session.stance,
      sprinting: runtime.session.sprinting,
    },
    inventory: {
      nextUid: runtime.inventory.factory.next,
      hands: Object.fromEntries(
        Object.entries(runtime.inventory.hands).map(([side, item]) => [side, item && inspectItem(item, at)]),
      ),
      worn: Object.fromEntries(
        Object.entries(runtime.inventory.worn).map(([slot, item]) => [slot, item && inspectItem(item, at)]),
      ),
      piles: [...runtime.inventory.piles.values()].map((pile) => ({
        pos: [...pile.pos],
        items: pile.items.map((placed) => ({ ...placed, item: inspectItem(placed.item, at) })),
      })),
      entitiesNextUid: runtime.entities.next,
      entities: [...runtime.entities.all].map((entity) => ({
        uid: entity.uid,
        type: entity.type,
        pos: [...entity.pos],
        size: [...entity.size],
        facing: entity.facing,
        searched: entity.searched,
        open: entity.open,
        pockets: entity.pockets?.map((grid) =>
          grid.map((placed) => ({
            x: placed.x,
            y: placed.y,
            rotated: placed.rotated,
            item: inspectItem(placed.item, at),
          })),
        ),
      })),
      looted: [...runtime.inventory.looted.entries()],
    },
    actors: {
      nextId: (runtime.actors.store as MapEntityStore<unknown>).nextId,
      hordes: runtime.actors.snapshotState().hordes,
      entries: [...runtime.actors.store.entries()].map(([id, actor]) => {
        const { type, agent: _agent, renderPrevious: _renderPrevious, tier: _tier, ...fields } = actor;
        const { behaviorRng, soundRng, ...agentFields } = actor.agent!;
        return [
          id,
          {
            ...structuredClone(fields),
            type: type.id,
            agent: { ...structuredClone(agentFields), behaviorRng: behaviorRng.state(), soundRng: soundRng.state() },
          },
        ];
      }),
    },
    playerCombat: runtime.session.playerCombat.snapshotState(),
    audio: {
      noiseId: runtime.playerAudio.noiseId,
      noises: runtime.playerAudio.noises,
      soundPicker: runtime.session.audioState(),
    },
    spawned: [...spawns].sort(),
    longAction: { job: structuredClone(runtime.sim.actions.job ?? null) },
    light: runtime.survival.lit?.uid,
    quickbar: runtime.quickbar.slots.map((uid) =>
      uid === null ? null : (runtime.inventory.itemByUid(uid)?.uid ?? null),
    ),
    handling: structuredClone(runtime.handling.jobs),
  };
};

export const plainDataTree = (value: unknown): boolean => {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') {
    return true;
  }
  if (typeof value === 'number') {
    return true;
  }
  if (Array.isArray(value)) {
    return value.every(plainDataTree);
  }
  if (typeof value !== 'object') {
    return false;
  }
  return (
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null) &&
    Object.values(value).every(plainDataTree)
  );
};
export const frozenTree = (value: unknown): boolean => {
  if (value === null || typeof value !== 'object') {
    return true;
  }
  return Object.isFrozen(value) && Object.values(value).every(frozenTree);
};
export const advance = (runtime: Runtime, frames: number, interruptAt = -1) => {
  runtime.sim.paused = false;
  for (let frame = 0; frame < frames; frame++) {
    if (frame === interruptAt) {
      runtime.sim.emit({ kind: 'interrupt', reason: 'test interruption' });
    }
    runtime.session.frame(1 / 60);
  }
};

const IDLE_GROANER_DISTANCE = 20;
export const prepareAudioContinuation = (runtime: Runtime): Runtime => {
  const playerPos = [...runtime.player.body.pos] as [number, number, number];
  const firstActor = runtime.actors.store.entries().next().value as
    | [number, import('@skelly/engine/internal/core/actorState.ts').Actor]
    | undefined;
  if (!firstActor) {
    throw new Error('Snapshot continuation requires a live shambler');
  }
  const playerNoise = runtime.emitPlayerSound('player_strain', runtime.sim.time);
  if (!(playerNoise && runtime.playerAudio.noises.length > 0)) {
    throw new Error('Could not seed a player noise');
  }
  const groaner = runtime.actors.add(registry.actors.get('shambler')!, [
    playerPos[0] + IDLE_GROANER_DISTANCE,
    playerPos[1],
    playerPos[2],
  ]);
  // Admit deliberately timed audio actors through restoration, never through live actor fields.
  const saved = structuredClone(capture(runtime));
  const listener = saved.world.actors.actors.find(({ id }) => id === firstActor[0])!.actor;
  listener.body.pos = [playerPos[0] + 0.25, playerPos[1], playerPos[2]];
  listener.body.vel = [0, 0, 0];
  listener.body.onGround = true;
  listener.facing = [0, 0, 1];
  listener.agent!.mode = 'idle';
  listener.chaseStance = false;
  listener.agent!.modeTimer = 100;
  listener.agent!.idleSoundTimer = 100;
  listener.agent!.lastNoiseId = 0;
  saved.character.playerAudio.noises[0]!.expiresAt = runtime.sim.time + 0.25;
  const idle = saved.world.actors.actors.find(({ id }) => id === groaner)!.actor;
  idle.body.onGround = true;
  idle.agent!.mode = 'idle';
  idle.chaseStance = false;
  idle.agent!.modeTimer = 100;
  idle.agent!.idleSoundTimer = 0.02;
  idle.agent!.lastNoiseId = saved.character.playerAudio.noiseId;
  return createRuntime(saved, runtime.restAnchorUid !== undefined, runtime.columns);
};

export const formatVersion: SaveVersionComponents = {
  simulationHash: 'a'.repeat(64),
  schemaVersion: SAVE_SCHEMA_VERSION,
  generators: {
    worldgen: 'worldgen-v2',
    'bodyPlan.humanoid': 'humanoid-figure-v1',
    'bodyPlan.fused-mass': 'fused-mass-figure-v1',
  },
  contentPacks: [{ id: 'deadvox.base', version: '1', canonicalHash: '0'.repeat(64) }],
};
export const formatWorldOptions = { blockSize: 0.5, startId: 'forest', site: 'forest', storeys: 1, density: 0.75 };
export const fixtureWorldOptions = (content: StartupContent, site: string, density: number | null = null) => ({
  ...formatWorldOptions,
  startId: startForSite(content, site).id,
  site,
  density,
});
export const contentLookup = (...query: SaveContentQuery): boolean => lookupSaveContent(registry, ...query);
export const encodeFixture = (snapshot: SaveSnapshot, generation = 7) =>
  encodeSave(snapshot, { generation, version: formatVersion, worldOptions: formatWorldOptions, savedAtRealMs: 0 });
