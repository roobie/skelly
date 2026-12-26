import { resolveSpawnTime } from '@skelly/engine/internal/core/clock.ts';
import { restorePlayerAudioState } from '@skelly/engine/internal/core/saveState.ts';
import type { Site } from '@skelly/engine/internal/core/site.ts';
import { SoundPicker } from '@skelly/engine/internal/core/soundPicker.ts';
import { terrainHeight } from '@skelly/engine/internal/core/worldgen.ts';
import { planRealFrame } from '@skelly/engine/internal/game/frameDriver.ts';
import { Inventory } from '@skelly/engine/inventory';
import { decodeSave } from '@skelly/engine/save';
import { IDLE } from '@skelly/engine/session';
import { BACKGROUND_ACTOR_SLICE_COUNT, parseTimeOfDay, realSeconds, simSeconds } from '@skelly/engine/sim';
import { terrainShapeOf, toChunk } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { terrainFor } from './fixtures/terrain.ts';
import {
  advance,
  capture,
  contentLookup,
  createRuntime,
  encodeFixture,
  fixtureActorColumn,
  fixtureColumns,
  fixtureSite,
  formatVersion,
  frozenTree,
  inspect,
  plainDataTree,
  prepareAudioContinuation,
  registry,
  scale,
  seed,
  startRest,
} from './snapshotTestSupport.ts';

describe('actor attack causes', () => {
  it('attributes player damage to the attacking actor type', () => {
    const runtime = createRuntime();
    for (const [id] of runtime.actors.store.entries()) {
      runtime.actors.store.remove(id);
    }

    const events = runtime.sim.events.reader();
    const runner = registry.actors.get('runner')!;
    const playerPos = runtime.session.body.pos;
    runtime.actors.add(runner, [playerPos[0] + 0.5, playerPos[1], playerPos[2]], [-1, 0, 0]);
    advance(runtime, 300);

    expect(
      events
        .read()
        .some((event) => event.kind === 'damage' && event.cause.toLowerCase().includes(runner.name.toLowerCase())),
    ).toBe(true);
  });
});

it('Character debits the body-bound pool through the same actual-paid exertion event', () => {
  const runtime = createRuntime();
  const { character } = runtime.session;
  const { body, needs } = runtime.sim;
  const pool = body.tuning.resources.exertion;
  const before = { ...needs };
  const amount = body.exertion.amount / 4;
  expect(character.spend(pool, amount)).toBe(true);
  expect(needs.calories).toBeCloseTo(before.calories - amount * body.tuning.needs.costPerStamina.calories);
  expect(needs.hydration).toBeCloseTo(before.hydration - amount * body.tuning.needs.costPerStamina.hydration);
  expect(needs.fatigue).toBeCloseTo(before.fatigue + amount * body.tuning.needs.costPerStamina.fatigue);
  const after = { ...needs };
  expect(character.spend(pool, body.exertion.amount + 1)).toBe(false);
  expect(needs).toEqual(after);
});

describe('fixture save/load continuation', () => {
  const oneColumn = [fixtureActorColumn] as const;
  const soundColumn = fixtureColumns.find(([cx, cz]) =>
    fixtureSite.actorsIn(cx, cz).some(({ type }) => type === 'shambler'),
  );
  if (!soundColumn) {
    throw new Error('Snapshot fixture has no shambler sound column');
  }
  const soundColumns = [soundColumn] as const;
  const containerColumn = fixtureColumns.find(([cx, cz]) =>
    fixtureSite.furnitureIn(cx, cz).some(({ spec }) => registry.furniture.get(spec.type)?.container),
  );
  if (!containerColumn) {
    throw new Error('Snapshot fixture has no container column');
  }
  const continuationColumns = [containerColumn] as const;

  it('continues horde noise response and night drift deterministically through a save', async () => {
    const [cx, cz] = fixtureActorColumn;
    const center = fixtureSite.actorsIn(cx, cz)[0]?.pos;
    if (!center) {
      throw new Error('Horde save fixture has no nearby terrain spawn');
    }
    const playerSpawn: [number, number, number] = [center[0] - 180, center[1], center[2]];
    const start = 23 * 3600;
    const source = createRuntime(undefined, false, oneColumn, { start, spawn: playerSpawn });
    source.actors.addHorde('save-fixture', registry.actors.get('shambler')!, center, BACKGROUND_ACTOR_SLICE_COUNT);
    expect(source.actors.snapshotState().hordes.length).toBeGreaterThan(0);
    advance(source, 60);
    expect(source.actors.snapshotState().hordes[0]?.mode).toBe('roam');
    source.emitPlayerSound('shotgun_blast', source.sim.time);
    advance(source, 97);
    const state = source.actors.snapshotState();
    expect(state.hordes[0]?.mode).toBe('noise');
    expect(state.hordes[0]?.followed).toBeDefined();
    expect(state.hordes[0]?.lastNoiseId).toBeGreaterThan(0);

    const savedNoise = capture(source);
    expect(plainDataTree(savedNoise)).toBe(true);
    const decoded = await decodeSave(await encodeFixture(savedNoise), { version: formatVersion, contentLookup });
    expect(decoded.snapshot.world.actors).toEqual(savedNoise.world.actors);
    const loaded = createRuntime(decoded.snapshot, false, oneColumn, { start, spawn: playerSpawn });
    const continuationFrames = BACKGROUND_ACTOR_SLICE_COUNT + 1;
    advance(source, continuationFrames);
    advance(loaded, continuationFrames);
    expect(loaded.actors.snapshotState()).toEqual(source.actors.snapshotState());
    expect(loaded.sim.scheduler.snapshotState()).toEqual(source.sim.scheduler.snapshotState());
  });

  it('loads a closed-window marker from a save and spawns it in the background tier when the window opens', () => {
    const dusk = resolveSpawnTime(registry.dayCycle!, 'dusk');
    // Sunset falls between milliseconds, which no authored start does and the site's power clock refuses.
    const start = Math.floor(dusk) - 60;
    const [cx, cz] = fixtureActorColumn;
    // On the ground, so the actor stays at its marker.
    const [x, z] = [cx * 32 + 20, cz * 32 + 20];
    const ground = terrainFor(fixtureSite, registry, scale, seed).surface!.height(
      x,
      z,
      terrainHeight(seed, terrainShapeOf(registry), scale, x, z),
    );
    const pos: [number, number, number] = [x, ground + 1, z];
    const marker = { type: 'shambler', pos, window: { fromGameTimeOfDay: dusk } };
    const timedSite: Site = {
      terrain: { kind: 'natural' },
      spawn: { pos: [0, 0, 0] as [number, number, number], yaw: 0 },
      supplySourcesIn: () => [],
      lootPointsIn: () => [],
      furnitureIn: () => [],
      actorsIn: () => [marker],
    };
    const original = createRuntime(undefined, false, [fixtureActorColumn], { start });
    original.session.onColumn(cx, cz, timedSite);
    const key = `shambler:${pos.join(',')}`;
    expect(original.spawner.snapshotState()).not.toContain(key);

    const loaded = createRuntime(capture(original), false, [fixtureActorColumn], { start });
    loaded.session.onColumn(cx, cz, timedSite);
    const atHome = () =>
      [...loaded.actors.store.entries()].filter(([, actor]) => actor.agent!.home.every((v, i) => v === pos[i]));
    expect(atHome()).toHaveLength(0);
    advance(loaded, 456);
    expect(loaded.sim.calendar).toBeGreaterThan(dusk);
    expect(atHome()).toHaveLength(1);
    expect(atHome()[0]?.[1].tier).toBe('background');
    expect(loaded.spawner.snapshotState()).toContain(key);
  });

  it('preserves the whole sound-event stream across save and load', async () => {
    const nightStart = parseTimeOfDay('19:30')!;
    const actors = new Map(registry.actors);
    const shambler = actors.get('shambler')!;
    // Continuation must exercise later cues without waiting for the game's deliberately rare calm vocals.
    actors.set(shambler.id, {
      ...shambler,
      agent: {
        ...shambler.agent!,
        idleSound: { ...shambler.agent!.idleSound, intervalSimSeconds: { min: simSeconds(1), max: simSeconds(2) } },
      },
    });
    const options = { start: nightStart, registry: { ...registry, actors } };
    const uninterrupted = createRuntime(undefined, false, soundColumns, options);
    const split = createRuntime(undefined, false, soundColumns, options);
    const framesBeforeSave = 290;
    const framesAfterSave = 900;
    advance(uninterrupted, framesBeforeSave);
    advance(split, framesBeforeSave);
    const soundCountAtSave = uninterrupted.heardSounds.length;
    const bytes = await encodeFixture(capture(split));
    const decoded = await decodeSave(bytes, { version: formatVersion, contentLookup });
    const loaded = createRuntime(decoded.snapshot, false, soundColumns, options);

    advance(uninterrupted, framesAfterSave);
    advance(loaded, framesAfterSave);

    const continuedSounds = uninterrupted.heardSounds.slice(soundCountAtSave);
    expect(continuedSounds.some(({ event }) => event === 'shambler_idle')).toBe(true);
    expect(continuedSounds.length).toBeGreaterThan(0);
    expect(loaded.heardSounds).toEqual(continuedSounds);
  });

  it('continues moving player audio and sprint hysteresis through save/load', async () => {
    const hedge = fixtureSite.hedges.find(({ min }) => toChunk(min[2]) === toChunk(min[2] + 3.5));
    if (!hedge) {
      throw new Error('Snapshot fixture has no foliage crossing route');
    }
    const [x, , z] = hedge.min;
    const startZ = z + 3.5;
    const ground = terrainFor(fixtureSite, registry, scale, seed).surface!.height(
      x,
      startZ,
      terrainHeight(seed, terrainShapeOf(registry), scale, x, startZ),
    );
    const spawn: [number, number, number] = [x + 0.5, ground + 1.0001, startZ];
    const cx = toChunk(x);
    const cz = toChunk(z);
    const columns: [number, number][] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        columns.push([cx + dx, cz + dz]);
      }
    }
    let intent = { ...IDLE, forward: 1, walk: true };
    const runtimeFor = (snapshot?: ReturnType<typeof capture>) =>
      createRuntime(snapshot, 'left', columns, {
        spawn,
        yaw: 0,
        active: true,
        intent: () => intent,
      });
    const load = async (snapshot: ReturnType<typeof capture>) => {
      const bytes = await encodeFixture(snapshot);
      const decoded = await decodeSave(bytes, { version: formatVersion, contentLookup });
      return runtimeFor(decoded.snapshot);
    };

    const uninterrupted = runtimeFor();
    advance(uninterrupted, 45);
    expect(uninterrupted.player.body.onGround).toBe(true);
    expect(uninterrupted.player.body.pos[2]).toBeLessThan(spawn[2]);
    const snapshotAtHedge = capture(uninterrupted);
    expect(snapshotAtHedge.character.playerAudio.footstepClock.gait).toBe('walking');
    expect(snapshotAtHedge.character.playerAudio.footstepClock.stepIndex).toBeGreaterThan(0);
    expect(snapshotAtHedge.character.playerAudio.rustleClock.cells.length).toBeGreaterThan(0);
    expect(snapshotAtHedge.character.playerAudio.footstepClock.distanceUntilStep).toBeGreaterThan(0);
    expect(snapshotAtHedge.character.playerAudio.footstepClock.stridePhase).toBeGreaterThanOrEqual(0);
    expect(snapshotAtHedge.character.playerAudio.footstepClock.stridePhase).toBeLessThan(1);

    const soundCountAtHedge = uninterrupted.heardSounds.length;
    const loadedWalking = await load(snapshotAtHedge);
    advance(uninterrupted, 60);
    advance(loadedWalking, 60);
    const continuedWalkingSounds = uninterrupted.heardSounds.slice(soundCountAtHedge);
    expect(continuedWalkingSounds.length).toBeGreaterThan(0);
    expect(loadedWalking.heardSounds).toEqual(continuedWalkingSounds);
    expect(loadedWalking.player.body).toEqual(uninterrupted.player.body);
    expect(loadedWalking.session.playerStridePhase).toBeCloseTo(uninterrupted.session.playerStridePhase, 8);
    expect(loadedWalking.session.aim.frame).toEqual(uninterrupted.session.aim.frame);

    intent = { ...IDLE, forward: 1, walk: true, jump: true };
    advance(uninterrupted, 1);
    advance(loadedWalking, 1);
    const jumpSnapshot = capture(uninterrupted);
    expect(uninterrupted.player.body.onGround).toBe(false);
    const loadedJumping = await load(jumpSnapshot);
    intent = { ...IDLE, forward: 1, walk: true };
    const soundCountAtJump = uninterrupted.heardSounds.length;
    advance(uninterrupted, 45);
    advance(loadedJumping, 45);
    expect(loadedJumping.heardSounds).toEqual(uninterrupted.heardSounds.slice(soundCountAtJump));
    expect(loadedJumping.player.body).toEqual(uninterrupted.player.body);

    intent = { ...IDLE, right: 1, sprint: true };
    const stamina = { ...uninterrupted.sim.body.tuning.exertion, windedBelow: uninterrupted.sim.body.windedBelow };
    const framesUntilWinded =
      Math.ceil(((uninterrupted.sim.body.exertion.amount - stamina.windedBelow) / stamina.sprintPerSimSecond) * 60) + 2;
    for (let frame = 0; frame < framesUntilWinded; frame++) {
      intent = { ...intent, right: frame % 60 < 30 ? 1 : -1 };
      advance(uninterrupted, 1);
      advance(loadedJumping, 1);
      if (uninterrupted.sim.body.exertion.amount < stamina.windedBelow) {
        break;
      }
    }
    expect(uninterrupted.session.sprinting).toBe(true);
    expect(uninterrupted.sim.body.exertion.amount).toBeGreaterThan(0);
    expect(uninterrupted.sim.body.exertion.amount).toBeLessThan(stamina.windedBelow);
    expect(loadedJumping.session.sprinting).toBe(true);
    const sprintSnapshot = capture(uninterrupted);
    expect(sprintSnapshot.character.player.sprinting).toBe(true);

    const soundCountAtSprint = uninterrupted.heardSounds.length;
    const loadedSprinting = await load(sprintSnapshot);
    advance(uninterrupted, 30);
    advance(loadedSprinting, 30);
    const continuedSprintSounds = uninterrupted.heardSounds.slice(soundCountAtSprint);
    expect(continuedSprintSounds.length).toBeGreaterThan(0);
    expect(loadedSprinting.heardSounds).toEqual(continuedSprintSounds);
    expect(loadedSprinting.player.body).toEqual(uninterrupted.player.body);
    expect(loadedSprinting.sim.needs).toEqual(uninterrupted.sim.needs);
    expect(loadedSprinting.session.sprinting).toBe(uninterrupted.session.sprinting);
  });

  it('continues the stamina recovery delay across save/load', async () => {
    const hedge = fixtureSite.hedges.find(({ min }) => toChunk(min[2]) === toChunk(min[2] + 3.5));
    if (!hedge) {
      throw new Error('Snapshot fixture has no ground route for stamina recovery');
    }
    const [x, , z] = hedge.min;
    const startZ = z + 3.5;
    const ground = terrainFor(fixtureSite, registry, scale, seed).surface!.height(
      x,
      startZ,
      terrainHeight(seed, terrainShapeOf(registry), scale, x, startZ),
    );
    const spawn: [number, number, number] = [x + 0.5, ground + 1.0001, startZ];
    const cx = toChunk(x);
    const cz = toChunk(z);
    const columns: [number, number][] = [];
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        columns.push([cx + dx, cz + dz]);
      }
    }
    let intent = { ...IDLE };
    const runtimeFor = (savedSnapshot?: ReturnType<typeof capture>) =>
      createRuntime(savedSnapshot, false, columns, { spawn, active: true, intent: () => intent });
    const load = async (savedSnapshot: ReturnType<typeof capture>) => {
      const bytes = await encodeFixture(savedSnapshot);
      const decoded = await decodeSave(bytes, { version: formatVersion, contentLookup });
      return runtimeFor(decoded.snapshot);
    };

    const source = runtimeFor();
    let frames = 0;
    while (source.sim.body.exertion.amount > 0 && frames < 5000) {
      intent = { ...IDLE, right: frames % 60 < 30 ? 1 : -1, sprint: true };
      advance(source, 1);
      frames += 1;
    }
    expect(frames).toBeLessThan(5000);
    expect(source.player.body.onGround).toBe(true);
    expect(source.sim.body.exertion.amount).toBe(0);
    intent = { ...IDLE };
    const framesBeforeRecovery = Math.floor((source.sim.body.exertion.delay * 60) / 2);
    advance(source, framesBeforeRecovery);
    expect(source.sim.body.exertion.amount).toBe(0);

    const snapshot = capture(source);
    const remaining =
      snapshot.character.progression.pools[source.sim.body.tuning.resources.exertion]!
        .depletionDelayRemainingSimSeconds;
    expect(remaining).toBeGreaterThan(0);
    const loaded = await load(snapshot);
    const beforeExpiry = Math.max(0, Math.floor(remaining * 60) - 1);
    advance(source, beforeExpiry);
    advance(loaded, beforeExpiry);
    expect(source.sim.body.exertion.amount).toBe(0);
    expect(loaded.sim.body.exertion.amount).toBe(0);

    advance(source, 3);
    advance(loaded, 3);
    expect(source.sim.body.exertion.amount).toBeGreaterThan(0);
    expect(loaded.sim.needs).toEqual(source.sim.needs);
    expect(loaded.sim.body.exertion).toEqual(source.sim.body.exertion);
  });

  it('continues active compressed rest through the first 1 Hz tick after load', () => {
    const advanceReal = (runtime: ReturnType<typeof createRuntime>, frames: number) => {
      runtime.sim.paused = false;
      for (let frame = 0; frame < frames; frame++) {
        runtime.session.frame(planRealFrame(runtime.sim.compression, realSeconds(1 / 60)));
      }
    };
    const start = parseTimeOfDay('10:00')!;
    const source = createRuntime(undefined, true, oneColumn, { start });
    expect(startRest(source, 'sleep')).toBeUndefined();
    advanceReal(source, 30);
    expect(source.sim.compression.active).toBe(true);
    expect(source.sim.compression.c).toBeGreaterThan(1);
    expect(source.sim.actions.job).toMatchObject({ jobType: 'sleep', stopped: false });

    const savedNeeds = { ...source.sim.needs };
    const snapshot = capture(source);
    const loaded = createRuntime(snapshot, true, oneColumn, { start });
    expect(loaded.sim.compression.active).toBe(true);
    expect(loaded.sim.compression.c).toBeGreaterThan(1);
    expect(loaded.sim.actions.job).toMatchObject({ jobType: 'sleep', stopped: false });

    const schedulerSystems = ['needs', 'lights', 'long-action'] as const;
    const savedTicks = new Map(snapshot.character.simulation.scheduler.systems.map(({ id, ticks }) => [id, ticks]));
    const sourceTicked = () =>
      schedulerSystems.every((id) => source.sim.scheduler.tickCounts().get(id)! > savedTicks.get(id)!);
    for (let frame = 0; frame < 120 && !sourceTicked(); frame++) {
      advanceReal(source, 1);
      advanceReal(loaded, 1);
    }

    for (const id of schedulerSystems) {
      const saved = savedTicks.get(id);
      expect(saved).toBeDefined();
      expect(source.sim.scheduler.tickCounts().get(id)).toBeGreaterThan(saved!);
      expect(loaded.sim.scheduler.tickCounts().get(id)).toBeGreaterThan(saved!);
    }
    expect(source.sim.compression.active).toBe(true);
    expect(loaded.sim.compression.active).toBe(true);
    const sourceBattery = source.inventory.hands.left?.slots?.consumable;
    const loadedBattery = loaded.inventory.hands.left?.slots?.consumable;
    expect(sourceBattery?.charges).toBeDefined();
    expect(loadedBattery?.charges).toBe(sourceBattery?.charges);
    expect(loaded.sim.needs).toEqual(source.sim.needs);
    expect(loaded.sim.needs).not.toEqual(savedNeeds);
    expect(loaded.sim.actions.snapshotState()).toEqual(source.sim.actions.snapshotState());
    expect(loaded.actors.snapshotState()).toEqual(source.actors.snapshotState());
  });

  // Two one-column runtimes are compared across active-rest save/load, including full world bytes.
  it('deeply matches N steps with K/save/load/N−K (active rest)', () => {
    let uninterrupted = createRuntime(undefined, true, continuationColumns);
    let split = createRuntime(undefined, true, continuationColumns);
    expect(uninterrupted.columns.length).toBeGreaterThan(0);
    expect(uninterrupted.inventory.entities.all).toSatisfy((entities) =>
      [...entities].some((entity) => entity.searched),
    );
    expect(uninterrupted.player.body.onGround).toBe(false);
    expect(uninterrupted.inventory.hands.right?.pockets?.[0]).toHaveLength(1);
    expect(startRest(uninterrupted, 'sleep')).toBeUndefined();
    expect(startRest(split, 'sleep')).toBeUndefined();
    advance(uninterrupted, 4);
    advance(split, 4);
    for (const runtime of [uninterrupted, split]) {
      runtime.actors.add(registry.actors.get('shambler')!, [...runtime.player.body.pos]);
    }
    expect(split.player.body.onGround).toBe(false);
    uninterrupted = prepareAudioContinuation(uninterrupted);
    split = prepareAudioContinuation(split);
    const snapshot = capture(split);
    expect(Object.keys(snapshot.character.playerAudio).sort()).toEqual([
      'footstepClock',
      'glassPulses',
      'noiseId',
      'noises',
      'rustleClock',
      'soundPicker',
    ]);
    expect(snapshot.character.playerAudio.noises).toHaveLength(1);
    expect(snapshot.character.playerAudio.noises[0]!.expiresAt - split.sim.time).toBeCloseTo(0.25);
    expect(snapshot.world.actors.actors[0]!.actor).toHaveProperty('footstepClock');
    expect(snapshot.character.playerAudio.soundPicker.events).toContainEqual(
      expect.objectContaining({ event: 'player_strain', lastPlayedAt: split.sim.time }),
    );
    expect(snapshot.world.actors.actors.some(({ actor }) => actor.agent!.idleSoundTimer > 0)).toBe(true);
    expect(snapshot.character.handling.jobs).toEqual([]);
    expect(plainDataTree(snapshot)).toBe(true);
    expect(frozenTree(snapshot)).toBe(true);
    advance(uninterrupted, 4, 1);
    const continuedSounds = [...uninterrupted.heardSounds];
    const loaded = createRuntime(snapshot, true, continuationColumns);
    advance(loaded, 4, 1);
    expect(loaded.heardSounds).toEqual(continuedSounds);
    expect(continuedSounds.some(({ event }) => event === 'shambler_idle')).toBe(true);
    expect(inspect(loaded)).toEqual(inspect(uninterrupted));
  });

  it('hears after a load a noise still running at the save, under a later one out of its reach', () => {
    const runtime = createRuntime(undefined, true, oneColumn);
    const [x, y, z] = runtime.player.body.pos;
    const id = runtime.actors.add(registry.actors.get('shambler')!, [x + 24, y, z], [1, 0, 0]);
    const events = runtime.sim.events.reader();
    expect(runtime.emitPlayerSound('shotgun_blast', runtime.sim.time)).toBe(true);
    const shot = events.read().find((event) => event.kind === 'noise')!;
    expect(runtime.emitPlayerSound('player_strain', runtime.sim.time)).toBe(true);

    const loaded = createRuntime(capture(runtime), true, oneColumn);
    advance(loaded, 20);

    const agent = loaded.actors.store.get(id)!.agent!;
    expect(agent.lastPerceived).toEqual(shot.kind === 'noise' ? shot.position : 'no shot');
  });

  it('preserves an active-sleep interruption emitted between frames across save/load', () => {
    const uninterrupted = createRuntime(undefined, true, oneColumn);
    const split = createRuntime(undefined, true, oneColumn);
    expect(startRest(uninterrupted, 'sleep')).toBeUndefined();
    expect(startRest(split, 'sleep')).toBeUndefined();
    advance(uninterrupted, 2);
    advance(split, 2);

    uninterrupted.sim.emit({ kind: 'interrupt', reason: 'test interruption' });
    split.sim.emit({ kind: 'interrupt', reason: 'test interruption' });
    const snapshot = capture(split);
    expect(snapshot.character.simulation.pendingInterrupt).toBe('test interruption');
    expect(split.sim.compression.active).toBe(true);
    expect(split.sim.compression.interruption).toBeUndefined();

    advance(uninterrupted, 1);
    const loaded = createRuntime(snapshot, true, oneColumn);
    advance(loaded, 1);
    expect(inspect(loaded)).toEqual(inspect(uninterrupted));
  });

  it('detects omission of simulation, world, scheduler, inventory, and audio state', () => {
    const runtimeFrom = (snapshot?: ReturnType<typeof capture>) => createRuntime(snapshot, true, oneColumn);
    let original = runtimeFrom();
    expect(startRest(original, 'rest')).toBeUndefined();
    advance(original, 2);
    original.actors.add(registry.actors.get('shambler')!, original.player.body.pos);
    original = prepareAudioContinuation(original);
    const saved = capture(original);
    expect(saved.world.columns.length).toBeGreaterThan(0);
    const baseline = runtimeFrom(saved);
    advance(baseline, 1);

    const noDelta = structuredClone(saved);
    noDelta.world.columns = [];
    const withoutDelta = runtimeFrom(noDelta);
    advance(withoutDelta, 1);
    expect(inspect(withoutDelta)).not.toEqual(inspect(baseline));

    const noAllocator = structuredClone(saved) as import('@skelly/engine/internal/core/saveState.ts').SaveSnapshot;
    Reflect.deleteProperty(noAllocator.character.inventory, 'nextItemUid');
    expect(() => Inventory.restoreState(registry, noAllocator.character.inventory)).toThrow('Invalid next item id');

    const noCursor = structuredClone(saved) as import('@skelly/engine/internal/core/saveState.ts').SaveSnapshot;
    noCursor.character.simulation.scheduler.systems = noCursor.character.simulation.scheduler.systems.filter(
      (cursor) => cursor.id !== 'player',
    );
    expect(() => runtimeFrom(noCursor)).toThrow('Scheduler system set does not match snapshot');

    expect(saved.world.actors.actors.length).toBeGreaterThan(0);
    const noRngWord = structuredClone(saved) as import('@skelly/engine/internal/core/saveState.ts').SaveSnapshot;
    const [a, b, c] = noRngWord.world.actors.actors[0]!.actor.agent!.behaviorRng;
    noRngWord.world.actors.actors[0]!.actor.agent!.behaviorRng = [a, b, c] as never;
    expect(() => runtimeFrom(noRngWord)).toThrow('Invalid actor state');

    const noActorSoundRng = structuredClone(saved) as import('@skelly/engine/internal/core/saveState.ts').SaveSnapshot;
    Reflect.deleteProperty(noActorSoundRng.world.actors.actors[0]!.actor.agent!, 'soundRng');
    expect(() => runtimeFrom(noActorSoundRng)).toThrow('Invalid actor state');

    const noIdleSoundTimer = structuredClone(saved) as import('@skelly/engine/internal/core/saveState.ts').SaveSnapshot;
    Reflect.deleteProperty(noIdleSoundTimer.world.actors.actors[0]!.actor.agent!, 'idleSoundTimer');
    expect(() => runtimeFrom(noIdleSoundTimer)).toThrow('Invalid actor state');

    const noLastNoiseId = structuredClone(saved) as import('@skelly/engine/internal/core/saveState.ts').SaveSnapshot;
    Reflect.deleteProperty(noLastNoiseId.world.actors.actors[0]!.actor.agent!, 'lastNoiseId');
    expect(() => runtimeFrom(noLastNoiseId)).toThrow('Invalid actor state');

    const noNoiseCounter = structuredClone(saved) as import('@skelly/engine/internal/core/saveState.ts').SaveSnapshot;
    Reflect.deleteProperty(noNoiseCounter.character.playerAudio, 'noiseId');
    expect(() => restorePlayerAudioState(noNoiseCounter.character.playerAudio)).toThrow('Invalid player audio state');

    const noNoiseList = structuredClone(saved) as import('@skelly/engine/internal/core/saveState.ts').SaveSnapshot;
    Reflect.deleteProperty(noNoiseList.character.playerAudio, 'noises');
    expect(() => restorePlayerAudioState(noNoiseList.character.playerAudio)).toThrow('Invalid active noises');

    for (const field of ['id', 'pos', 'radiusMetres', 'expiresAt'] as const) {
      const noNoiseField = structuredClone(saved) as import('@skelly/engine/internal/core/saveState.ts').SaveSnapshot;
      Reflect.deleteProperty(noNoiseField.character.playerAudio.noises[0]!, field);
      expect(() => restorePlayerAudioState(noNoiseField.character.playerAudio)).toThrow('Invalid active noises');
    }

    const noPickerState = structuredClone(saved) as import('@skelly/engine/internal/core/saveState.ts').SaveSnapshot;
    Reflect.deleteProperty(noPickerState.character.playerAudio, 'soundPicker');
    expect(() => restorePlayerAudioState(noPickerState.character.playerAudio)).toThrow('Invalid player audio state');

    const noPickerEvent = structuredClone(saved) as import('@skelly/engine/internal/core/saveState.ts').SaveSnapshot;
    Reflect.deleteProperty(noPickerEvent.character.playerAudio.soundPicker.events[0]!, 'event');
    expect(() =>
      new SoundPicker(seed, registry.sounds).restoreState(noPickerEvent.character.playerAudio.soundPicker),
    ).toThrow('Invalid sound picker state');

    const noPickerRng = structuredClone(saved) as import('@skelly/engine/internal/core/saveState.ts').SaveSnapshot;
    Reflect.deleteProperty(noPickerRng.character.playerAudio.soundPicker.events[0]!, 'rng');
    expect(() =>
      new SoundPicker(seed, registry.sounds).restoreState(noPickerRng.character.playerAudio.soundPicker),
    ).toThrow('Invalid sound picker state');

    const noPickerVariant = structuredClone(saved) as import('@skelly/engine/internal/core/saveState.ts').SaveSnapshot;
    Reflect.deleteProperty(noPickerVariant.character.playerAudio.soundPicker.events[0]!, 'lastVariant');
    expect(() =>
      new SoundPicker(seed, registry.sounds).restoreState(noPickerVariant.character.playerAudio.soundPicker),
    ).toThrow('Invalid sound picker state');

    const noPickerTime = structuredClone(saved) as import('@skelly/engine/internal/core/saveState.ts').SaveSnapshot;
    Reflect.deleteProperty(noPickerTime.character.playerAudio.soundPicker.events[0]!, 'lastPlayedAt');
    expect(() =>
      new SoundPicker(seed, registry.sounds).restoreState(noPickerTime.character.playerAudio.soundPicker),
    ).toThrow('Invalid sound picker state');
  });
});
