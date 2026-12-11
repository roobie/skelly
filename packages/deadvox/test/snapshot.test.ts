import { buildRegistry } from '@skelly/engine/content';
import { disassemblyOutputs, disassemblyWorkTime } from '@skelly/engine/internal/core/disassembly.ts';
import type { ContentFile } from '@skelly/engine/internal/core/schema.ts';
import type { Site } from '@skelly/engine/internal/core/site.ts';
import { SKILL_LEVEL_LEGENDARY } from '@skelly/engine/internal/core/skillLevels.ts';
import { gameMinutes, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { advanceLiveFrame } from '@skelly/engine/internal/game/frameDriver.ts';
import { QuickbarActions } from '@skelly/engine/internal/game/quickbarActions.ts';
import { HandlingQueue, Inventory } from '@skelly/engine/inventory';
import { decodeSave } from '@skelly/engine/save';
import { PHYSICS_RATE } from '@skelly/engine/session';
import {
  Character,
  firearmsCombatTuning,
  practiceForNextLevel,
  type RealSeconds,
  realSeconds,
} from '@skelly/engine/sim';
import { CHUNK } from '@skelly/engine/world';
import { contentLookup as lookupSaveContent } from '@skelly/presentation/ui';
import { describe, expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { overlayContent } from './baseRegistry.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';
import { fixtureIds } from './fixtures/capabilityIds.ts';
import { fixtureStart } from './fixtures/debugStarts.ts';
import { BODY_TUNING_FIXTURE, EXERTION_POOL_FIXTURE, Simulation } from './simulationFixture.ts';
import {
  advance,
  blockId,
  capture,
  contentLookup,
  createRuntime,
  encodeFixture,
  fixtureColumns,
  formatVersion,
  registry,
  registryWithPlayerBodyTuning,
  startRest,
} from './snapshotTestSupport.ts';

const baseContentFiles = () => baseContentSources() as { source: string; data: ContentFile }[];

const registryWithSleepScenario = (sleepCap: number) => {
  const files = baseContentFiles();
  const compression = files.flatMap(({ data }) => data.compression ?? []).find((row) => row.id === fixtureIds.player);
  const body = files.flatMap(({ data }) => data.body ?? []).find((row) => row.id === fixtureIds.player);
  if (!(compression && body)) {
    throw new Error('Missing scenario compression or body definition');
  }
  compression.caps.sleep = sleepCap;
  body.sleepOnset.minGameMinutes = gameMinutes(0.001);
  body.sleepOnset.maxGameMinutes = gameMinutes(0.001);
  return buildRegistry(files);
};

// Compile the shared immutable scenario once; each runtime still owns fresh session state.
const SLEEP_SCENARIO_CAP = 64;
const bedSleepScenario = registryWithSleepScenario(SLEEP_SCENARIO_CAP);

describe('snapshot state components', () => {
  const actorParticipation = () => {
    const content = buildRegistry(baseContentFiles()).registry;
    content.attributes.set('fixture_owned', { id: 'fixture_owned', name: 'Owned' });
    content.attributes.set('fixture_optional', { id: 'fixture_optional', name: 'Optional' });
    const definition = [...content.actors.values()][0]!;
    const attribute = 'fixture_owned';
    const type = { ...definition, attributes: { [attribute]: 1.5 } };
    content.actors.set(type.id, type);
    const runtime = createRuntime(undefined, false, undefined, { registry: content });
    const id = runtime.zombies.add(type, [...runtime.session.body.pos]);
    const saved = structuredClone(capture(runtime));
    return { content, id, saved, actor: saved.world.actors.actors.find((entry) => entry.id === id)!.actor };
  };

  it('round-trips actor attribute membership without defaulting an absent optional attribute', async () => {
    const { content, id, saved, actor } = actorParticipation();
    expect(actor.attributeMembers).toEqual(['fixture_owned']);
    const decoded = await decodeSave(await encodeFixture(saved), {
      version: formatVersion,
      contentLookup: (...query) => lookupSaveContent(content, ...query),
    });
    const restored = createRuntime(decoded.snapshot, false, undefined, { registry: content });
    const after = capture(restored).world.actors.actors.find((entry) => entry.id === id)!.actor;
    expect(after.attributes).toEqual(actor.attributes);
    expect(after.attributeMembers).toEqual(actor.attributeMembers);
    expect(after.attributes).not.toHaveProperty('fixture_optional');
  });

  it('refuses a missing participating actor attribute at codec and owner restore', async () => {
    const { content, saved, actor } = actorParticipation();
    Reflect.deleteProperty(actor.attributes, 'fixture_owned');
    await expect(encodeFixture(saved)).rejects.toThrow('membership');
    expect(() => createRuntime(saved, false, undefined, { registry: content })).toThrow('actor attributes');
  });

  it('round-trips delayed actor eligibility through the codec and session restore', async () => {
    const runtime = createRuntime();
    const column = [17, 23] as const;
    const spawn = {
      type: [...registry.actors.keys()][0]!,
      pos: [column[0] * CHUNK + 1, 1, column[1] * CHUNK + 1] as [number, number, number],
      window: { fromGameTimeOfDay: 'midnight' as const },
    };
    runtime.session.onColumn(...column, {
      actorsIn: () => [spawn],
      furnitureIn: () => [],
      lootPointsIn: () => [],
      supplySourcesIn: () => [],
    });
    const saved = capture(runtime);
    expect(saved.world.actorSpawnEligibility.instances).toHaveLength(1);
    const decoded = await decodeSave(await encodeFixture(saved), { version: formatVersion, contentLookup });
    const restored = createRuntime(decoded.snapshot);
    expect(capture(restored).world.actorSpawnEligibility).toEqual(saved.world.actorSpawnEligibility);
  });

  it('refuses duplicate and unknown actor attribute members', () => {
    const { content, saved, actor } = actorParticipation();
    actor.attributeMembers.push('fixture_owned');
    expect(() => createRuntime(saved, false, undefined, { registry: content })).toThrow('actor attributes');
    actor.attributeMembers = ['fixture_unknown'];
    actor.attributes = Object.fromEntries([['fixture_unknown', 1]]);
    expect(() => createRuntime(saved, false, undefined, { registry: content })).toThrow('actor attributes');
  });

  it('round-trips an active Wait through the save codec', async () => {
    const runtime = createRuntime();
    expect(runtime.sim.actions.startWait()).toBeUndefined();
    runtime.session.frame(1 / 60);
    const saved = capture(runtime);
    const decoded = await decodeSave(await encodeFixture(saved), { version: formatVersion, contentLookup });
    const restored = createRuntime(decoded.snapshot);
    expect(restored.sim.actions.job).toMatchObject({ jobType: 'wait', stopped: false });
    expect(restored.sim.compression.active).toBe(true);
  });
  it('round-trips high-cap bed sleep without changing its compression', async () => {
    const highCompression = SLEEP_SCENARIO_CAP / 2;
    const { registry: sleepRegistry, issues } = bedSleepScenario;
    expect(issues).toEqual([]);

    const runtime = createRuntime(undefined, true, [fixtureColumns[0]!], { registry: sleepRegistry });
    expect(runtime.sim.needs.fatigue).toBeGreaterThan(0);
    expect(startRest(runtime, 'sleep')).toBeUndefined();
    // Coarse live frames preserve the production ramp and Sim-step bound without redundant frame work.
    const frame = (): void => {
      advanceLiveFrame(runtime.sim, realSeconds(0.25), undefined, (simDt, until) =>
        runtime.session.frame(simDt, until),
      );
    };
    for (let frames = 0; runtime.sim.actions.rest?.sleepOnset !== undefined && frames < 200; frames++) {
      frame();
    }
    expect(runtime.sim.actions.asleep).toBe(true);
    for (let frames = 0; runtime.sim.compression.c <= highCompression && frames < 200; frames++) {
      frame();
    }
    expect(runtime.sim.compression.active).toBe(true);
    expect(runtime.sim.actions.job).toMatchObject({ jobType: 'sleep', stopped: false });
    expect(runtime.sim.compression.c).toBeGreaterThan(highCompression);
    expect(Number.isFinite(runtime.sim.compression.c)).toBe(true);

    const snapshot = capture(runtime);
    const decoded = await decodeSave(await encodeFixture(snapshot), { version: formatVersion, contentLookup });
    expect(decoded.snapshot.character.simulation.compression).toEqual(snapshot.character.simulation.compression);
  });

  it('keeps a mid-sleep bed snapshot saveable when a frame elapsed is invalid', async () => {
    const { registry: sleepRegistry, issues } = bedSleepScenario;
    expect(issues).toEqual([]);
    const runtime = createRuntime(undefined, true, [fixtureColumns[0]!], { registry: sleepRegistry });
    expect(startRest(runtime, 'sleep')).toBeUndefined();
    const frame = (elapsed: RealSeconds): void => {
      advanceLiveFrame(runtime.sim, elapsed, undefined, (simDt, until) => runtime.session.frame(simDt, until));
    };
    for (let index = 0; runtime.sim.actions.rest?.sleepOnset !== undefined && index < 200; index++) {
      frame(realSeconds(0.25));
    }
    expect(runtime.sim.actions.asleep).toBe(true);
    frame(realSeconds(0.25));
    expect(runtime.sim.actions.asleep).toBe(true);
    expect(runtime.sim.compression.active).toBe(true);
    expect(runtime.sim.compression.c).toBeGreaterThan(1);
    const compressionBeforeInvalidFrame = runtime.sim.compression.c;
    frame(realSeconds(0));
    const elapsedErrors: unknown[] = [];
    for (const elapsed of [Number.NaN, Number.POSITIVE_INFINITY, -1]) {
      try {
        frame(elapsed as RealSeconds);
      } catch (error) {
        elapsedErrors.push(error);
      }
    }
    const snapshot = capture(runtime);
    expect(snapshot.character.longAction.job).toMatchObject({ jobType: 'sleep', stopped: false });
    await expect(encodeFixture(snapshot)).resolves.toBeInstanceOf(Uint8Array);
    expect(elapsedErrors).toEqual([]);
    expect(runtime.sim.compression.c).toBe(compressionBeforeInvalidFrame);
  });

  it('round-trips loot identity so returning and retaking an item does not recount it', async () => {
    const source = createRuntime();
    const pos = source.player.body.pos.map(Math.floor) as [number, number, number];
    const cupboard = source.inventory.furnish({ type: 'kitchen_cupboard', pos, size: [2, 2, 1], facing: 'n' })!;
    const beans = source.inventory.create('canned_beans');
    expect(source.inventory.add(beans, { kind: 'furniture', entity: cupboard, pocket: 0 })).toBe(true);
    source.inventory.entities.markSearched(cupboard);
    const pile = { kind: 'pile', pos } as const;
    expect(source.inventory.move(beans, pile).ok).toBe(true);

    const decoded = await decodeSave(await encodeFixture(capture(source)), { version: formatVersion, contentLookup });
    const restored = createRuntime(decoded.snapshot);
    const restoredBeans = restored.inventory.itemByUid(beans.uid)!;
    const restoredCupboard = restored.entities.byUid(cupboard.uid)!;
    expect(restoredBeans.lootedCount).toBe(1);
    expect(restored.inventory.looted.get('canned_beans')).toBe(1);

    expect(restored.inventory.move(restoredBeans, { kind: 'furniture', entity: restoredCupboard, pocket: 0 }).ok).toBe(
      true,
    );
    expect(restored.inventory.move(restoredBeans, pile).ok).toBe(true);
    expect(restored.inventory.looted.get('canned_beans')).toBe(1);
  });

  it('round-trips a consumed unit from a looted stack without invalidating its marker', async () => {
    const source = createRuntime();
    const pos = source.player.body.pos.map(Math.floor) as [number, number, number];
    const cupboard = source.inventory.furnish({ type: 'kitchen_cupboard', pos, size: [2, 2, 1], facing: 'n' })!;
    const shells = source.inventory.create('shell_12_gauge_00_buck', 2);
    expect(source.inventory.add(shells, { kind: 'furniture', entity: cupboard, pocket: 0 })).toBe(true);
    source.inventory.entities.markSearched(cupboard);
    expect(source.inventory.move(shells, { kind: 'pile', pos }).ok).toBe(true);
    expect(source.inventory.looted.get(shells.type)).toBe(2);

    expect(source.inventory.consume(shells, 1)).toBe(true);
    expect(shells).toMatchObject({ count: 1, lootedCount: 1 });
    const decoded = await decodeSave(await encodeFixture(capture(source)), { version: formatVersion, contentLookup });
    const restored = createRuntime(decoded.snapshot);
    expect(restored.inventory.itemByUid(shells.uid)).toMatchObject({ count: 1, lootedCount: 1 });
    expect(restored.inventory.looted.get(shells.type)).toBe(2);
  });

  it('keeps a prone stance and its body height through an inactive long action and deterministic save continuation', () => {
    const uninterrupted = createRuntime(undefined, true);
    expect(startRest(uninterrupted, 'rest')).toBeUndefined();
    uninterrupted.toggleStance('prone');
    for (
      let frame = 0;
      frame < Math.ceil(registry.player.get('player')!.stanceChange.standing.prone * PHYSICS_RATE) + 2;
      frame++
    ) {
      uninterrupted.session.frame(1 / PHYSICS_RATE);
    }
    expect(uninterrupted.session.stance).toBe('prone');

    const restored = createRuntime(capture(uninterrupted), true);
    restored.sim.paused = false;
    expect(restored.session.stance).toBe('prone');
    expect(restored.session.body.height).toBe(uninterrupted.session.body.height);
    for (let frame = 0; frame < 30; frame++) {
      uninterrupted.session.frame(1 / PHYSICS_RATE);
      restored.session.frame(1 / PHYSICS_RATE);
      expect(restored.session.stance).toBe(uninterrupted.session.stance);
    }
    uninterrupted.toggleStance('prone');
    restored.toggleStance('prone');
    for (
      let frame = 0;
      frame < Math.ceil(registry.player.get('player')!.stanceChange.prone.crouching * PHYSICS_RATE) + 2;
      frame++
    ) {
      uninterrupted.session.frame(1 / PHYSICS_RATE);
      restored.session.frame(1 / PHYSICS_RATE);
    }
    expect(uninterrupted.session.stance).toBe('crouching');
    expect(restored.session.stance).toBe('crouching');
    expect(capture(restored).character.player.stance).toBe('crouching');
  });
  it('persists zero-start skills and changed recipe knowledge without reseeding or mutating live state', async () => {
    const runtime = createRuntime();
    const actor = runtime.session.character;
    expect(Object.keys(actor.skills).sort()).toEqual([...registry.skills.keys()].sort());
    expect(Object.values(actor.skills).every((level) => level === 0)).toBe(true);
    const acquiredRecipe = [...registry.recipes.values()].find((recipe) => !recipe.skillUnlock)?.id;
    if (acquiredRecipe === undefined) {
      throw new Error('Snapshot fixture needs a recipe without a skill unlock');
    }
    actor.initializeProgression({}, [acquiredRecipe]);
    const firstThreshold = practiceForNextLevel(registry, actor.skills.crafting!);
    const award = firstThreshold + practiceForNextLevel(registry, actor.skills.crafting! + 1) / 2;
    actor.awardPractice('crafting', award, SKILL_LEVEL_LEGENDARY);
    const savedLevel = actor.skills.crafting!;
    const savedPractice = actor.practice.crafting;
    const combatId = fixtureIds.firearmsCombat;
    const steadinessId = [...registry.skills.values()].find(
      (skill) => skill.capability === firearmsCombatTuning(registry).longGunSteadinessRole,
    )!.id;
    actor.awardPractice(combatId, firstThreshold / 3);
    actor.awardPractice(steadinessId, firstThreshold + firstThreshold / 2);
    const snapshot = capture(runtime);
    actor.awardPractice('crafting', practiceForNextLevel(registry, savedLevel), SKILL_LEVEL_LEGENDARY);
    const decoded = await decodeSave(await encodeFixture(snapshot), { version: formatVersion, contentLookup });
    const loadedRuntime = createRuntime(decoded.snapshot);
    const loaded = loadedRuntime.session.character;
    expect(loaded.skills.crafting).toBe(savedLevel);
    expect(loaded.practice.crafting).toBe(savedPractice);
    for (const id of [combatId, steadinessId]) {
      expect(loaded.skills[id]).toBe(snapshot.character.progression.skills[id]);
      expect(loaded.practice[id]).toBe(snapshot.character.progression.practice[id]);
    }
    const mismatched = structuredClone(loaded.snapshotState());
    delete mismatched.skills[steadinessId];
    delete mismatched.practice[steadinessId];
    expect(() => Character.restoreState(registry, mismatched)).toThrow('Saved skills do not match');
    expect(loaded.snapshotState().learnedRecipes).toEqual(snapshot.character.progression.learnedRecipes);
    expect(loaded.knownRecipes.has(acquiredRecipe)).toBe(true);
    expect(actor.skills.crafting).toBe(savedLevel + 1);
  });

  it('round-trips the character and creature attributes, and refuses a save whose attributes miss one', async () => {
    const runtime = createRuntime();
    const [first, second] = [...registry.attributes.keys()];
    // Through the owner call the debug panel writes with, so a debug-set value saves like any innate one.
    expect(runtime.session.character.setAttribute(first!, 150)).toBe(true);
    expect(runtime.session.character.setAttribute(second!, 60)).toBe(true);
    const type = [...registry.actors.values()][0]!;
    const id = runtime.session.actors.add({ ...type, attributes: { [first!]: 180 } }, [1, 1, 0], [-1, 0, 0]);
    const snapshot = capture(runtime);
    const decoded = await decodeSave(await encodeFixture(snapshot), { version: formatVersion, contentLookup });
    const loaded = createRuntime(decoded.snapshot).session;
    expect(loaded.character.attributes).toEqual(runtime.session.character.attributes);
    expect(loaded.character.attributes[first!]).toBe(150);
    expect(loaded.actors.store.get(id)?.attributes).toEqual({ [first!]: 180 });
    const mismatched = structuredClone(loaded.character.snapshotState());
    delete mismatched.attributes[first!];
    expect(() => Character.restoreState(registry, mismatched)).toThrow();
  });

  it('round-trips body wounds with their bleeding tiers, a partially recovered region and a stopped treatment action', async () => {
    const runtime = createRuntime();
    const feet = runtime.player.body.pos.map(Math.floor) as import('@skelly/engine/internal/core/coords.ts').Vec3;
    for (const item of [runtime.inventory.hands.right, runtime.inventory.hands.left]) {
      if (item) {
        expect(runtime.inventory.move(item, { kind: 'pile', pos: feet }).ok).toBe(true);
      }
    }
    const rag = runtime.inventory.create('rag');
    expect(runtime.inventory.add(rag, { kind: 'hand', side: 'right' })).toBe(true);
    const worstTier = runtime.sim.body.tuning.bleeding.tiers.length - 1;
    runtime.sim.body.impact(1, 'leftArm', { bleeding: 0 });
    expect(runtime.survival.use(rag)).toBeUndefined();
    expect(runtime.sim.actions.job).toMatchObject({ jobType: 'treatment', region: 'leftArm', itemUid: rag.uid });
    const treatmentJob = runtime.sim.actions.job;
    if (treatmentJob?.jobType !== 'treatment') {
      throw new Error('Treatment action was not started');
    }
    runtime.sim.scheduler.advance(treatmentJob.duration / 2);
    runtime.sim.actions.stop();
    runtime.sim.body.impact(10, 'head');
    runtime.sim.body.impact(1, 'rightLeg', { bleeding: worstTier });
    runtime.sim.body.impact(1, 'torso', { bleeding: 0 });
    const initialHeadDamage = runtime.sim.body.regionDamage.head;
    runtime.sim.scheduler.advance(1);
    const recoveredHeadDamage = runtime.sim.body.regionDamage.head;
    expect(recoveredHeadDamage).toBeGreaterThan(0);
    expect(recoveredHeadDamage).toBeLessThan(initialHeadDamage);
    expect(runtime.sim.body.wounds.rightLeg?.bleeding).toBeGreaterThan(worstTier);
    // Partly closed by itself, so the save carries a severity between band edges.
    expect(runtime.sim.body.wounds.torso?.bleeding).toBeGreaterThan(0);
    expect(runtime.sim.body.wounds.torso?.bleeding).toBeLessThan(1);

    const snapshot = capture(runtime);
    expect(snapshot.character.longAction.job).toMatchObject({
      jobType: 'treatment',
      stopped: true,
      region: 'leftArm',
      itemUid: rag.uid,
      itemType: 'rag',
    });
    const decoded = await decodeSave(await encodeFixture(snapshot), { version: formatVersion, contentLookup });
    const loaded = createRuntime(decoded.snapshot);
    expect(loaded.sim.body.snapshotState()).toEqual(runtime.sim.body.snapshotState());
    expect(loaded.sim.actions.job).toMatchObject({
      jobType: 'treatment',
      stopped: true,
      region: 'leftArm',
      itemUid: rag.uid,
      itemType: 'rag',
      elapsed: (snapshot.character.longAction.job as { elapsed: number }).elapsed,
    });
    expect(loaded.sim.actions.resume()).toBeUndefined();
    const resumedJob = loaded.sim.actions.job;
    if (resumedJob?.jobType !== 'treatment') {
      throw new Error('Treatment action did not resume');
    }
    const remainingSimSeconds = resumedJob.duration - resumedJob.elapsed;
    loaded.sim.scheduler.advance(remainingSimSeconds);
    expect(loaded.sim.actions.job).toBeUndefined();
    expect(loaded.inventory.itemByUid(rag.uid)).toBeUndefined();
  });

  it('round-trips a worn, active headlamp as the selected light', async () => {
    const runtime = createRuntime();
    const headlamp = runtime.inventory.create('headlamp');
    expect(runtime.inventory.add(headlamp, { kind: 'worn' })).toBe(true);
    expect(runtime.survival.use(headlamp)).toBeUndefined();
    expect(headlamp.on).toBe(true);

    const decoded = await decodeSave(await encodeFixture(capture(runtime)), { version: formatVersion, contentLookup });
    const restored = createRuntime(decoded.snapshot);
    const restoredHeadlamp = restored.inventory.itemByUid(headlamp.uid)!;
    expect(restored.inventory.locate(restoredHeadlamp)).toMatchObject({ kind: 'worn', slot: 'head' });
    expect(restoredHeadlamp.on).toBe(true);
    expect(restored.survival.lit?.uid).toBe(headlamp.uid);
  });

  it('round-trips switched-on goggles in the eyes slot beside a head item', async () => {
    const runtime = createRuntime();
    const helmet = runtime.inventory.create('riot_helmet');
    const goggles = runtime.inventory.create('night_vision_goggles');
    expect(runtime.inventory.add(helmet, { kind: 'worn' })).toBe(true);
    expect(runtime.inventory.add(goggles, { kind: 'worn' })).toBe(true);
    expect(runtime.survival.toggleWornLights()).toBeUndefined();

    const decoded = await decodeSave(await encodeFixture(capture(runtime)), { version: formatVersion, contentLookup });
    const restored = createRuntime(decoded.snapshot);
    const restoredGoggles = restored.inventory.itemByUid(goggles.uid)!;
    expect(restored.inventory.locate(restoredGoggles)).toMatchObject({ kind: 'worn', slot: 'eyes' });
    expect(restored.inventory.worn.head?.uid).toBe(helmet.uid);
    expect(restoredGoggles.on).toBe(true);
  });

  // Built at collection: a full content build inside the case made its time limit depend on host load.
  const wearable = (id: string, slot: 'feet' | 'hands') => ({
    id,
    name: id,
    category: 'clothing',
    weight: 100,
    size: [1, 1],
    wearable: { slot, encumbrance: 0, wearPerDamage: 0.1 },
  });
  const { registry: limbRegistry } = buildFixtureRegistry([
    ...baseContentFiles(),
    {
      source: 'test-limbs.json',
      data: { items: [wearable('test_boots', 'feet'), wearable('test_gloves', 'hands')] },
    },
  ]);

  it('round-trips worn feet and hands items in their slots', async () => {
    const runtime = createRuntime(undefined, false, undefined, { registry: limbRegistry });
    const worn = ['test_boots', 'test_gloves'].map((type) => {
      const item = runtime.inventory.create(type);
      expect(runtime.inventory.add(item, { kind: 'worn' })).toBe(true);
      expect(runtime.inventory.changeCondition(item.uid, -0.5)).toBe(true);
      return item;
    });

    const decoded = await decodeSave(await encodeFixture(capture(runtime)), {
      version: formatVersion,
      contentLookup: (...query) => lookupSaveContent(limbRegistry, ...query),
    });
    const restored = createRuntime(decoded.snapshot, false, undefined, { registry: limbRegistry });
    for (const [item, slot] of [
      [worn[0]!, 'feet'],
      [worn[1]!, 'hands'],
    ] as const) {
      const back = restored.inventory.itemByUid(item.uid)!;
      expect(restored.inventory.locate(back)).toMatchObject({ kind: 'worn', slot });
      expect(back.condition).toBe(item.condition);
    }
  });

  it('round-trips a touched contact and a touched tail to the same continuation', async () => {
    const runtime = createRuntime();
    runtime.sim.expose({
      id: 'puddle',
      rate: 1,
      cause: 'fixture burn',
      region: 'leftLeg',
      kind: 'acid',
      touch: 'ground',
    });
    runtime.sim.hit(1, 'fixture glob', 'rightArm', { kind: 'acid', touch: 'hand' });
    runtime.session.frame(1 / 60);

    const decoded = await decodeSave(await encodeFixture(capture(runtime)), { version: formatVersion, contentLookup });
    const restored = createRuntime(decoded.snapshot);
    const touches = (sim: typeof runtime.sim) =>
      sim.exposures.snapshotState().exposures.flatMap((exposure) => exposure.sources.map((source) => source.touch));
    expect(touches(restored.sim)).toEqual(['ground', 'hand']);
    const healthAtSave = runtime.sim.body.health;
    for (const continued of [runtime, restored]) {
      advance(continued, 1);
    }
    expect(runtime.sim.body.health).toBeLessThan(healthAtSave);
    expect(restored.sim.body.snapshotState()).toEqual(runtime.sim.body.snapshotState());
    expect(restored.sim.exposures.snapshotState()).toEqual(runtime.sim.exposures.snapshotState());
  });

  it('round-trips sleep debt past 100, the alarm wake hour and a running alarm sleep with its wake time', async () => {
    const runtime = createRuntime();
    runtime.sim.needs.fatigue = 150;
    runtime.sim.actions.wakeGameHour = 7;
    const wakeAtGameTimestamp = runtime.sim.calendar + 3600;
    expect(runtime.sim.actions.startRest('sleep', -10, 1, { wakeAtGameTimestamp })).toBeUndefined();

    const decoded = await decodeSave(await encodeFixture(capture(runtime)), { version: formatVersion, contentLookup });
    const loaded = createRuntime(decoded.snapshot);
    expect(loaded.sim.needs.fatigue).toBe(150);
    expect(loaded.sim.actions.wakeGameHour).toBe(7);
    expect(loaded.sim.actions.rest).toMatchObject({ kind: 'sleep', wakeAtGameTimestamp });
  });

  it('round-trips progress during the cancellable sleep-onset phase', async () => {
    const onsetRegistry = overlayContent(registryWithPlayerBodyTuning({ ...BODY_TUNING_FIXTURE, id: 'player' }), [
      { source: 'sleep-onset-pool-fixture', data: { pools: [EXERTION_POOL_FIXTURE] } },
    ]);
    const runtime = createRuntime(undefined, true, [fixtureColumns[0]!], { registry: onsetRegistry });
    runtime.sim.needs.fatigue = 50;
    expect(startRest(runtime, 'sleep')).toBeUndefined();
    runtime.sim.frame(simSeconds(1));
    const onset = runtime.sim.actions.rest?.sleepOnset;
    expect(onset?.elapsedGameSeconds).toBeGreaterThan(0);
    expect(onset?.elapsedGameSeconds).toBeLessThan(onset?.durationGameSeconds ?? 0);
    const decoded = await decodeSave(await encodeFixture(capture(runtime)), { version: formatVersion, contentLookup });
    const restored = createRuntime(decoded.snapshot, true, [fixtureColumns[0]!], { registry: onsetRegistry });
    expect(restored.sim.actions.rest?.sleepOnset).toEqual(onset);
    expect(restored.sim.actions.asleep).toBe(false);
    expect(restored.rest.canStop).toBe(true);
  });

  it('saves stopped reading with the book in a pile and resumes only after it is held', async () => {
    const runtime = createRuntime();
    const initialFeet = runtime.player.body.pos.map(
      Math.floor,
    ) as import('@skelly/engine/internal/core/coords.ts').Vec3;
    runtime.world.setBlock(initialFeet[0], initialFeet[1] - 1, initialFeet[2], blockId('grass'));
    const otherPile: import('@skelly/engine/internal/core/coords.ts').Vec3 = [
      initialFeet[0] + 1,
      initialFeet[1],
      initialFeet[2],
    ];
    for (const item of [runtime.inventory.hands.right, runtime.inventory.hands.left]) {
      if (item) {
        expect(runtime.inventory.move(item, { kind: 'pile', pos: otherPile }).ok).toBe(true);
      }
    }
    const book = runtime.inventory.create('field_manual');
    expect(runtime.inventory.add(book, { kind: 'hand', side: 'right' })).toBe(true);
    expect(runtime.sim.actions.beginReading(book.uid)).toBeUndefined();
    runtime.sim.scheduler.advance(2 / runtime.sim.clock.ratio + 2);
    runtime.sim.actions.stop();
    const elapsed = runtime.sim.actions.job?.jobType === 'reading' ? runtime.sim.actions.job.elapsed : 0;
    const feet = runtime.player.body.pos.map(Math.floor) as import('@skelly/engine/internal/core/coords.ts').Vec3;
    expect(runtime.inventory.move(book, { kind: 'pile', pos: feet }).ok).toBe(true);
    runtime.sim.scheduler.advance(1);

    const snapshot = capture(runtime);
    expect(snapshot.character.longAction.job).toMatchObject({
      jobType: 'reading',
      stopped: true,
      bookUid: book.uid,
      elapsed,
    });
    const decoded = await decodeSave(await encodeFixture(snapshot), { version: formatVersion, contentLookup });
    const loaded = createRuntime(decoded.snapshot);
    expect(loaded.sim.actions.job).toMatchObject({ jobType: 'reading', stopped: true, bookUid: book.uid, elapsed });
    expect(loaded.sim.actions.resume()).toBeTruthy();
    const loadedBook = loaded.inventory.itemByUid(book.uid)!;
    expect(loaded.inventory.move(loadedBook, { kind: 'hand', side: 'right' }).ok).toBe(true);
    expect(loaded.sim.actions.resume()).toBeUndefined();
  });

  it('omits a stale stopped reading from the save without ending the live job before its next tick', async () => {
    const runtime = createRuntime();
    const feet = runtime.player.body.pos.map(Math.floor) as import('@skelly/engine/internal/core/coords.ts').Vec3;
    const otherPile: import('@skelly/engine/internal/core/coords.ts').Vec3 = [feet[0] + 1, feet[1], feet[2]];
    for (const item of [runtime.inventory.hands.right, runtime.inventory.hands.left]) {
      if (item) {
        expect(runtime.inventory.move(item, { kind: 'pile', pos: otherPile }).ok).toBe(true);
      }
    }
    const book = runtime.inventory.create('field_manual');
    expect(runtime.inventory.add(book, { kind: 'hand', side: 'right' })).toBe(true);
    expect(runtime.sim.actions.beginReading(book.uid)).toBeUndefined();
    runtime.sim.scheduler.advance(2 / runtime.sim.clock.ratio + 2);
    runtime.sim.actions.stop();
    expect(runtime.inventory.consume(book)).toBe(true);

    expect(runtime.sim.actions.snapshotState().job).toBeNull();
    expect(runtime.sim.actions.job).toMatchObject({ jobType: 'reading', stopped: true, bookUid: book.uid });
    const snapshot = capture(runtime);
    expect(snapshot.character.longAction.job).toBeNull();
    runtime.sim.scheduler.advance(1);
    expect(runtime.sim.actions.job).toBeUndefined();
    const decoded = await decodeSave(await encodeFixture(snapshot), { version: formatVersion, contentLookup });
    expect(createRuntime(decoded.snapshot).sim.actions.job).toBeUndefined();
  });

  it('restores after eating the quickbar-bound item without a dangling UID', () => {
    const runtime = createRuntime();
    const { inventory, quickbar, survival, handling, player } = runtime;
    const beans = inventory.create('beans');
    const feet = player.body.pos.map(Math.floor) as import('@skelly/engine/internal/core/coords.ts').Vec3;
    expect(inventory.move(inventory.hands.left!, { kind: 'pile', pos: feet }).ok).toBe(true);
    expect(inventory.add(beans, { kind: 'hand', side: 'left' })).toBe(true);
    quickbar.assign(0, beans);
    expect(survival.use(beans)).toBeUndefined();
    handling.tick(3.1);
    expect(inventory.itemByUid(beans.uid)).toBeUndefined();
    const snapshot = capture(runtime);
    expect(() => createRuntime(snapshot)).not.toThrow();
    expect(snapshot.character.quickbar[0]).toBeNull();
  });

  it('returns a held quickbar item to its captured source after a save round-trip', async () => {
    const runtime = createRuntime();
    const { inventory, player } = runtime;
    const bag = inventory.hands.right!;
    const { item } = bag.pockets![0]![0]!;
    const source = inventory.targetState(inventory.targetForLocation(inventory.locate(item)!));
    const feet = player.body.pos.map(Math.floor) as import('@skelly/engine/internal/core/coords.ts').Vec3;
    expect(inventory.move(inventory.hands.left!, { kind: 'pile', pos: feet }).ok).toBe(true);
    expect(inventory.move(item, { kind: 'hand', side: 'left' }).ok).toBe(true);

    const decoded = await decodeSave(await encodeFixture(capture(runtime)), { version: formatVersion, contentLookup });
    const restored = createRuntime(decoded.snapshot);
    const held = restored.inventory.itemByUid(item.uid)!;
    const actions = new QuickbarActions({
      inventory: restored.inventory,
      queue: restored.handling,
      feet: () => restored.player.body.pos.map(Math.floor) as import('@skelly/engine/internal/core/coords.ts').Vec3,
      survival: restored.survival,
      activateHeld: (subject) => restored.survival.activateHeld(subject),
      notice: () => undefined,
    });
    expect(restored.inventory.quickbarOrigin(held)).toEqual(source);

    actions.tap(held);
    restored.handling.tick(restored.handling.remaining);

    const at = restored.inventory.locate(held)!;
    expect(restored.inventory.targetState(restored.inventory.targetForLocation(at))).toEqual(source);
  });

  it('rejects a dangling component reference at the snapshot barrier', () => {
    const runtime = createRuntime();
    const missingUid = runtime.inventory.factory.next;
    runtime.quickbar.snapshotState = () => [missingUid, null, null, null, null];
    expect(() => capture(runtime)).toThrow(`Snapshot contains dangling item UID ${missingUid}`);
  });

  it('exports/restores scheduler cursors without changing their next due tick', () => {
    const first = new Simulation({ seed: 4 });
    let count = 0;
    first.scheduler.register({
      id: 'test',
      rate: 2,
      tick: () => {
        count += 1;
      },
    });
    first.scheduler.advance(0.6);
    const state = first.scheduler.snapshotState();
    const second = new Simulation({ seed: 4 });
    second.scheduler.register({
      id: 'test',
      rate: 2,
      tick: () => {
        count += 10;
      },
    });
    second.scheduler.restoreState(structuredClone(state));
    first.scheduler.advance(0.4);
    second.scheduler.advance(0.4);
    expect(count).toBe(12);
    expect(second.scheduler.time).toBe(first.scheduler.time);
  });

  it('projects queued tagged jobs as canceled only in the snapshot copy', () => {
    const inventory = new Inventory(registry);
    const queue = new HandlingQueue(inventory);
    let appliedAt = -1;
    queue.registerAction('test.increment', (params) => {
      appliedAt = Number(params.value);
    });
    const job = queue.enqueueAction('test.increment', 'wait', 2, { value: 19 });
    queue.tick(0.75);
    const state = queue.snapshotCancelled();
    expect(state.jobs).toEqual([]);
    expect(queue.jobs).toEqual([job]);
    expect(job.elapsed).toBe(0.75);
    queue.tick(1.25);
    expect(appliedAt).toBe(19);
    expect(job.elapsed).toBe(2);
  });

  it('snapshots an unread interrupt after death and restores the same cause and time', () => {
    const dead = new Simulation({ seed: 9 });
    dead.hurt(5, 'a bite');
    dead.hurt(1000, 'a bite');
    const diedAt = dead.time;
    dead.frame(1 / 60);
    dead.frame(1 / 60);
    const state = dead.snapshotState();
    const loaded = new Simulation({ seed: 9, clock: structuredClone(state.clock) });
    loaded.restoreState(structuredClone(state));

    expect(state.dead).toEqual({ cause: 'a bite', time: diedAt });
    expect(state.pendingInterrupt).toBeUndefined();
    expect(loaded.dead).toEqual(dead.dead);
    expect(loaded.paused).toBe(true);
    expect(loaded.godMode).toBe(false);
  });

  it('round-trips a successor character entry time so survival is not measured from the world start', async () => {
    const runtime = createRuntime();
    advance(runtime, 30);
    runtime.sim.hurt(runtime.sim.body.health, 'fixture');
    advance(runtime, 30);
    const enteredAt = runtime.sim.time;
    runtime.session.replaceControlledCharacter({
      handedness: 'right',
      spawn: [...runtime.session.body.pos],
      start: fixtureStart([]),
    });
    advance(runtime, 30);
    expect(runtime.sim.enteredAt).toBe(enteredAt);
    expect(runtime.sim.time).toBeGreaterThan(enteredAt);
    const decoded = await decodeSave(await encodeFixture(capture(runtime)), { version: formatVersion, contentLookup });
    expect(createRuntime(decoded.snapshot).sim.enteredAt).toBe(enteredAt);
  });

  it('snapshots an unread interrupt while paused without advancing the simulation', () => {
    const sim = new Simulation({ seed: 1 });
    sim.hurt(5, 'a bite');
    sim.paused = true;
    sim.frame(1 / 60);
    sim.frame(1 / 60);

    const state = sim.snapshotState();
    expect(state.pendingInterrupt).toBeTruthy();
    expect(sim.paused).toBe(true);
    expect(sim.compression.interruption).toBeUndefined();
  });

  it('round-trips signed zero and subnormal numbers through the snapshot', () => {
    const original = createRuntime();
    original.player.body.pos[0] = -0;
    original.player.body.vel[1] = Number.MIN_VALUE;
    original.sim.needs.fatigue = Number.MIN_VALUE;
    const restored = createRuntime(capture(original));

    expect(Object.is(restored.player.body.pos[0], -0)).toBe(true);
    expect(Object.is(restored.player.body.vel[1], Number.MIN_VALUE)).toBe(true);
    expect(Object.is(restored.sim.needs.fatigue, Number.MIN_VALUE)).toBe(true);
  });
});

describe('craft job codec and ownership', () => {
  it.each([false, true])(
    'encodes/restores stopped=%s work with one owned subtree and validated references',
    async (stopped) => {
      const runtime = createRuntime();
      // Use the same session/save factory as the game; clear hands through Inventory.
      const pos: import('@skelly/engine/internal/core/coords.ts').Vec3 = runtime.player.body.pos.map(
        Math.floor,
      ) as import('@skelly/engine/internal/core/coords.ts').Vec3;
      for (const item of Object.values(runtime.inventory.hands)) {
        expect(runtime.inventory.move(item!, { kind: 'pile', pos }).ok).toBe(true);
      }
      for (const [type, count] of [
        ['stick', 1],
        ['rag', 2],
        ['wax', 1],
        ['kitchen_knife', 1],
      ] as const) {
        expect(
          runtime.inventory.add(runtime.inventory.create(type, count), {
            kind: 'pile',
            pos: [pos[0] - 1, pos[1], pos[2]],
          }),
        ).toBe(true);
      }
      runtime.session.character.initializeProgression({}, ['torch']);
      const planned = runtime.session.planCraft(registry.recipes.get('torch')!);
      if (!('plan' in planned)) {
        throw new Error(planned.missing.reason);
      }
      const work = runtime.inventory.beginWork(planned.plan)!;
      expect(runtime.sim.actions.startCraft(work.uid)).toBeUndefined();
      // Progress the registered native job without changing the falling scenario body's origin.
      runtime.sim.actions.craft!.advance(work.uid, 37);
      if (stopped) {
        runtime.sim.actions.stop();
      }
      const snapshot = capture(runtime);
      const bytes = await encodeFixture(snapshot);
      expect(capture(runtime)).toEqual(snapshot);
      const decoded = await decodeSave(bytes, { version: formatVersion, contentLookup });
      const loaded = createRuntime(decoded.snapshot);
      expect(capture(loaded)).toEqual(snapshot);
      expect(loaded.inventory.itemByUid(work.uid)!.work).toEqual(work.work);
      expect(loaded.inventory.hands.left).toBeUndefined();
      const bad = structuredClone(snapshot);
      const badWork = bad.character.inventory.hands.right!.work!;
      if (badWork.kind !== 'craft') {
        throw new Error('Expected craft work');
      }
      badWork.recipe = 'unknown_craft';
      await expect(decodeSave(await encodeFixture(bad), { version: formatVersion, contentLookup })).rejects.toThrow(
        'Unknown recipe',
      );
      const dangling = structuredClone(snapshot);
      dangling.character.longAction.job = { jobType: 'craft', stopped: true, last: 0, workUid: 999_999 };
      await expect(encodeFixture(dangling)).rejects.toThrow('Missing craft work item');

      const disassembly = structuredClone(snapshot);
      const savedWork = disassembly.character.inventory.hands.right!;
      const sourceUid = disassembly.character.inventory.nextItemUid;
      disassembly.character.inventory.nextItemUid += 1;
      const radio = registry.items.get('portable_radio')!;
      savedWork.work = {
        kind: 'disassembly',
        source: radio.id,
        operation: radio.disassembly ? 'disassembly' : 'salvage',
        liquids: [],
        receivers: [],
        spillApproval: [],
        skillLevel: SKILL_LEVEL_LEGENDARY,
        toolLevels: {},
        outputs: disassemblyOutputs(radio, SKILL_LEVEL_LEGENDARY),
        gather: 0,
        elapsed: 37,
        duration: disassemblyWorkTime(radio),
        components: [{ uid: sourceUid, type: radio.id, count: 1, condition: 0 }],
      };
      const decodedDisassembly = await decodeSave(await encodeFixture(disassembly), {
        version: formatVersion,
        contentLookup,
      });
      const loadedDisassembly = createRuntime(decodedDisassembly.snapshot);
      expect(capture(loadedDisassembly)).toEqual(disassembly);

      const invalidDisassembly = structuredClone(disassembly);
      const invalidWork = invalidDisassembly.character.inventory.hands.right!.work!;
      if (invalidWork.kind !== 'disassembly') {
        throw new Error('Expected disassembly work');
      }
      invalidWork.skillLevel = SKILL_LEVEL_LEGENDARY + 1;
      await expect(encodeFixture(invalidDisassembly)).rejects.toThrow();
    },
  );

  it('encodes and restores an in-progress repair target and amount', async () => {
    const runtime = createRuntime();
    const pos: import('@skelly/engine/internal/core/coords.ts').Vec3 = runtime.player.body.pos.map(
      Math.floor,
    ) as import('@skelly/engine/internal/core/coords.ts').Vec3;
    for (const item of Object.values(runtime.inventory.hands)) {
      expect(runtime.inventory.move(item!, { kind: 'pile', pos }).ok).toBe(true);
    }
    const target = runtime.inventory.create('crowbar');
    target.condition = 0.2;
    expect(runtime.inventory.add(target, { kind: 'pile', pos })).toBe(true);
    for (const [type, offset] of [
      ['repair_kit', 1],
      ['scrap_metal', 2],
      ['duct_tape', 3],
    ] as const) {
      expect(
        runtime.inventory.add(runtime.inventory.create(type), {
          kind: 'pile',
          pos: [pos[0] - 1 + offset, pos[1], pos[2]],
        }),
      ).toBe(true);
    }
    const recipe = registry.recipes.get('repair_crowbar')!;
    runtime.session.character.initializeProgression({}, [recipe.id]);
    const planned = runtime.session.planCraft(recipe);
    if (!('plan' in planned)) {
      throw new Error(planned.missing.reason);
    }
    const { amount } = recipe.repair!;
    const work = runtime.inventory.beginWork(planned.plan, { target: { kind: 'item', uid: target.uid }, amount });
    if (!work) {
      throw new Error('Cannot gather repair inputs');
    }
    expect(runtime.sim.actions.startCraft(work.uid)).toBeUndefined();
    runtime.sim.actions.craft!.advance(work.uid, 37);
    const snapshot = capture(runtime);
    const bytes = await encodeFixture(snapshot);
    const decoded = await decodeSave(bytes, { version: formatVersion, contentLookup });
    const loaded = createRuntime(decoded.snapshot);
    expect(loaded.inventory.itemByUid(work.uid)!.work).toEqual(work.work);
  });
});

describe('restored session world state', () => {
  it('shares restored block entities and does not re-furnish visited columns', () => {
    const source = createRuntime();
    const container = [...source.entities.all].find((entity) => entity.pockets && !entity.searched);
    const door = [...source.entities.all].find((entity) => registry.furniture.get(entity.type)?.door);
    expect(container).toBeDefined();
    expect(door).toBeDefined();
    source.inventory.canReachEntity = () => true;
    expect(source.session.search(container!)).toBeUndefined();
    source.handling.tick(3);
    source.handling.enqueueAction('furniture.door', 'Open door', 0, { entityUid: door!.uid });
    source.handling.tick(0);
    const savedContents = container!.pockets!.map((pocket) => pocket.map((placed) => placed.item.type));
    const snapshot = capture(source);

    const loaded = createRuntime(snapshot);
    expect(loaded.entities).toBe(loaded.sharedEntities);
    const restoredContainer = loaded.entities.byUid(container!.uid)!;
    const restoredDoor = loaded.entities.byUid(door!.uid)!;
    expect(restoredContainer.pockets!.map((pocket) => pocket.map((placed) => placed.item.type))).toEqual(savedContents);
    expect(restoredContainer.searched).toBe(true);
    expect(restoredDoor.open).toBe(true);
    loaded.handling.enqueueAction('furniture.door', 'Close door', 0, { entityUid: restoredDoor.uid, closing: true });
    loaded.handling.tick(0);
    expect(loaded.sharedEntities.at(...restoredContainer.pos)).toBe(restoredContainer);
    expect(loaded.sharedEntities.isSolid(...restoredDoor.pos)).toBe(true);
    expect(loaded.inventory.entities).toBe(loaded.sharedEntities);

    const countsBefore = [...loaded.entities.all].map((entity) => [entity.uid, entity.pockets?.map((p) => p.length)]);
    for (const [cx, cz] of loaded.columns) {
      loaded.session.onColumn(cx, cz, loaded.site);
    }
    expect([...loaded.entities.all].map((entity) => [entity.uid, entity.pockets?.map((p) => p.length)])).toEqual(
      countsBefore,
    );
    expect(loaded.zombies.store.size).toBe(snapshot.world.actors.actors.length);

    const fresh = loaded.site.furnitureIn(...loaded.columns[0]!)[0]!;
    const freshSpec = {
      ...fresh.spec,
      pos: [fresh.spec.pos[0] + CHUNK * 100, ...fresh.spec.pos.slice(1)] as [number, number, number],
    };
    const freshSpawnPos: [number, number, number] = [freshSpec.pos[0] + 10, freshSpec.pos[1], freshSpec.pos[2]];
    const unseenSite = {
      terrain: { kind: 'natural' },
      lootPointsIn: () => [],
      furnitureIn: () => [{ spec: freshSpec, loot: fresh.loot }],
      actorsIn: () => [{ type: 'shambler', pos: freshSpawnPos }],
    } as unknown as Site;
    loaded.session.onColumn(loaded.columns[0]![0] + 100, loaded.columns[0]![1], unseenSite);
    expect(loaded.entities.at(...freshSpec.pos)?.type).toBe(freshSpec.type);
    expect(loaded.zombies.store.size).toBe(snapshot.world.actors.actors.length + 1);
  });
});
