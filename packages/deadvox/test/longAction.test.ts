import type { Registry } from '@skelly/engine/content';
import { bookReadingHooks } from '@skelly/engine/internal/core/bookReading.ts';
import { craftActionHooks } from '@skelly/engine/internal/core/craftWork.ts';
import { dropSpots } from '@skelly/engine/internal/core/inventory.ts';
import { repairCeiling, repairedCondition } from '@skelly/engine/internal/core/items.ts';
import { craftingActivityTier } from '@skelly/engine/internal/core/skillTraining.ts';
import { simSeconds, simToGameSeconds } from '@skelly/engine/internal/core/time.ts';
import { advanceLiveFrame } from '@skelly/engine/internal/game/frameDriver.ts';
import { stopReadingOnClose } from '@skelly/engine/internal/game/readingClose.ts';
import { defOf, footprint, Inventory, planCraft } from '@skelly/engine/inventory';
import { bindReach, Character, realSeconds } from '@skelly/engine/sim';
import type { ActionRefusal } from '@skelly/engine/text';
import { craftRows } from '@skelly/presentation/internal/ui/craftReadout.ts';
import { describe, expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { buildFixtureRegistry as buildRegistry } from './economyFixtures.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { BODY_TUNING_FIXTURE, COMPRESSION_CAPS_FIXTURE, fixtureTier, Simulation } from './simulationFixture.ts';

const baseContent = baseContentSources();
const registry = baseRegistry();
const readingFixtureRegistry = buildRegistry([
  ...baseContent,
  {
    source: 'reading-fixture.json',
    data: {
      items: [
        { id: 'reading_fixture_result', name: 'Fixture result', category: 'material', weight: 1, size: [1, 1] },
        {
          id: 'reading_fixture_book',
          name: 'Fixture manual',
          category: 'book',
          weight: 1,
          size: [1, 1],
          book: { title: 'Fixture manual', recipes: ['reading_fixture'], readingGameMinutes: 1 },
        },
      ],
      recipes: [
        {
          id: 'reading_fixture',
          result: { item: 'reading_fixture_result', count: 1 },
          timeGameMinutes: 1,
          skills: {},
          qualities: {},
          components: [[{ item: 'rag', count: 1 }]],
        },
      ],
    },
  },
]).registry;
const make = (
  saved?: {
    character: ReturnType<Character['snapshotState']>;
    inventory: ReturnType<Inventory['snapshotState']>;
    simulation: ReturnType<Simulation['snapshotState']>;
    action: ReturnType<Simulation['actions']['snapshotState']>;
  },
  contentRegistry: Registry = registry,
) => {
  const inv = saved ? Inventory.restoreState(contentRegistry, saved.inventory) : new Inventory(contentRegistry);
  const sim = new Simulation({ seed: 1 });
  const character = saved ? Character.restoreState(contentRegistry, saved.character) : new Character(contentRegistry);
  const reach = bindReach({
    chestHeightMetres: FIXTURE_CHEST_METRES,
    inventory: inv,
    position: [0, 0, 0],
    blockSize: 0.5,
    clock: BASE_CLOCK,
  });
  sim.actions.craft = craftActionHooks(inv, character, reach, { feet: () => [0, 0, 0], calendar: () => sim.calendar });
  const light = { dark: false };
  sim.actions.reading = bookReadingHooks(inv, character, () => (light.dark ? 'fixture darkness' : undefined));
  if (saved) {
    sim.restoreState(saved.simulation);
    sim.actions.restoreState(saved.action);
    sim.paused = false;
  }
  return { inv, sim, character, reach, light };
};
const start = (contentRegistry: Registry = registry) => {
  const runtime = make(undefined, contentRegistry);
  runtime.character.initializeProgression({}, ['torch']);
  for (const [type, count] of [
    ['stick', 1],
    ['rag', 2],
    ['wax', 1],
    ['kitchen_knife', 1],
  ] as const) {
    if (!runtime.inv.add(runtime.inv.create(type, count), { kind: 'pile', pos: [0, 0, 0] })) {
      throw new Error('Cannot place fixture input');
    }
  }
  const result = planCraft(contentRegistry.recipes.get('torch')!, runtime.reach(), runtime.character);
  if (!('plan' in result)) {
    throw new Error(result.missing.reason);
  }
  const item = runtime.inv.beginWork(result.plan);
  if (!item) {
    throw new Error('Cannot gather fixture inputs');
  }
  const refused = runtime.sim.actions.startCraft(item.uid);
  if (refused) {
    throw new Error(JSON.stringify(refused));
  }
  return { ...runtime, item, payload: item.work! };
};
const snapshot = (runtime: ReturnType<typeof make>) => ({
  character: runtime.character.snapshotState(),
  inventory: runtime.inv.snapshotState(),
  simulation: runtime.sim.snapshotState(),
  action: runtime.sim.actions.snapshotState(),
});
const resultCount = (inv: Inventory) =>
  [...inv.items()].filter(({ item }) => item.type === 'torch').reduce((sum, { item }) => sum + item.count, 0);
const startRepair = () => {
  const runtime = make();
  runtime.character.initializeProgression({}, ['repair_crowbar']);
  const target = runtime.inv.create('crowbar');
  target.condition = 0.2;
  for (const [type, pos] of [
    ['crowbar', [0, 0, 0]],
    ['repair_kit', [1, 0, 0]],
    ['scrap_metal', [2, 0, 0]],
    ['duct_tape', [3, 0, 0]],
  ] as const) {
    const item = type === 'crowbar' ? target : runtime.inv.create(type);
    if (!runtime.inv.add(item, { kind: 'pile', pos: [...pos] })) {
      throw new Error(`Cannot place repair fixture item ${type}`);
    }
  }
  const plan = planCraft(registry.recipes.get('repair_crowbar')!, runtime.reach(), runtime.character);
  if (!('plan' in plan)) {
    throw new Error(plan.missing.reason);
  }
  const repairAmount = registry.recipes.get('repair_crowbar')!.repair!.amount;
  const work = runtime.inv.beginWork(plan.plan, { target: { kind: 'item', uid: target.uid }, amount: repairAmount });
  if (!work) {
    throw new Error('Cannot gather repair inputs');
  }
  if (runtime.sim.actions.startCraft(work.uid)) {
    throw new Error('Cannot start repair');
  }
  return { ...runtime, target, work, materials: plan.plan.components.map(({ item }) => item.uid) };
};

describe('core long actions', () => {
  it('saves a native vehicle-work descriptor and revalidates it before finishing', () => {
    const { sim } = make();
    let reachable = true;
    let finished = 0;
    sim.actions.vehicleWork = {
      validate: () => (reachable ? undefined : 'Vehicle service target is unavailable'),
      finish: () => {
        finished += 1;
      },
    };
    expect(
      sim.actions.beginVehicleWork({
        kind: 'install',
        vehicleId: 1,
        fittingId: 'fixture_site',
        placement: { at: [0, 0, 0], supportedBy: [] },
        itemUid: 7,
        durationGameSeconds: simToGameSeconds(sim.clock, simSeconds(10)),
      }),
    ).toBeUndefined();
    sim.scheduler.advance(4);
    const state = sim.actions.snapshotState();
    expect(state.job).toMatchObject({
      jobType: 'vehicleWork',
      kind: 'install',
      vehicleId: 1,
      fittingId: 'fixture_site',
      itemUid: 7,
    });
    const restored = new Simulation({ seed: 1 });
    restored.actions.vehicleWork = sim.actions.vehicleWork;
    restored.restoreState(sim.snapshotState());
    restored.actions.restoreState(state);
    reachable = false;
    restored.scheduler.advance(20);
    expect(restored.actions.job).toMatchObject({ jobType: 'vehicleWork', stopped: true });
    expect(finished).toBe(0);
  });

  it('wait advances the simulation, saves its progress, and stops cleanly', () => {
    const runtime = make();
    const startTime = runtime.sim.time;
    expect(runtime.sim.actions.startWait()).toBeUndefined();
    runtime.sim.frame(10);
    const saved = snapshot(runtime);
    const savedTime = runtime.sim.time;
    expect(savedTime).toBeGreaterThan(startTime);
    expect(runtime.sim.actions.restRate).toBeUndefined();

    const restored = make(saved);
    expect(restored.sim.time).toBe(savedTime);
    expect(restored.sim.actions.job).toMatchObject({ jobType: 'wait', stopped: false });
    restored.sim.actions.stop();
    expect(restored.sim.actions.job).toBeUndefined();
    expect(restored.sim.compression.interruption).toBeUndefined();
  });
  it('ramps each long action up to its own content cap', () => {
    const caps = { wait: 100, rest: 110, sleep: 120, craft: 20, reading: 25, treatment: 15 };
    const starts: [keyof typeof caps, (sim: Simulation) => import('@skelly/engine/text').ActionRefusal | undefined][] =
      [
        ['wait', (sim) => sim.actions.startWait()],
        ['rest', (sim) => sim.actions.startRest('rest', -10, 1)],
        ['sleep', (sim) => sim.actions.startRest('sleep', -10, 1)],
        [
          'treatment',
          (sim) => {
            sim.actions.treatment = { validate: () => undefined, finish: () => true };
            return sim.actions.beginTreatment('torso', 1, 'rag', 3600);
          },
        ],
        [
          'reading',
          (sim) => {
            sim.actions.reading = {
              owns: () => true,
              validate: () => undefined,
              duration: () => 3600,
              finish: () => undefined,
            };
            return sim.actions.beginReading(1);
          },
        ],
        [
          'craft',
          (sim) => {
            sim.actions.craft = {
              admit: () => undefined,
              handle: () => undefined,
              begin: () => 1,
              owns: () => true,
              validate: () => undefined,
              settle: () => undefined,
              resume: () => undefined,
              advance: () => false,
              finish: () => undefined,
              cancel: () => undefined,
            };
            return sim.actions.startCraft(1);
          },
        ],
      ];
    for (const [jobType, begin] of starts) {
      const sim = new Simulation({ seed: 1, compressionCaps: caps });
      expect(begin(sim)).toBeUndefined();
      for (let frame = 0; frame < 240; frame++) {
        advanceLiveFrame(sim, realSeconds(1 / 60));
      }
      expect(sim.actions.job?.jobType).toBe(jobType);
      expect(sim.compression.c).toBe(caps[jobType]);
    }
  });
  it('a restored running action ramps to its own cap, not the one unowned compression uses', () => {
    const restored = make(snapshot(start()));
    for (let frame = 0; frame < 240; frame++) {
      advanceLiveFrame(restored.sim, realSeconds(1 / 60));
    }
    expect(restored.sim.actions.job).toMatchObject({ jobType: 'craft', stopped: false });
    expect(restored.sim.compression.c).toBe(COMPRESSION_CAPS_FIXTURE.craft);
  });
  it('movement stops wait without leaving a continuation prompt', () => {
    const { sim } = make();
    expect(sim.actions.startWait()).toBeUndefined();
    expect(sim.actions.cancelWaitForMovement('movement.walk-toggle')).toBe(false);
    expect(sim.actions.job?.jobType).toBe('wait');
    expect(sim.actions.cancelWaitForMovement('movement.forward')).toBe(true);
    expect(sim.actions.job).toBeUndefined();
    expect(sim.compression.interruption).toBeUndefined();
  });
  it('an interrupting event stops wait with the usual continue prompt', () => {
    const { sim } = make();
    expect(sim.actions.startWait()).toBeUndefined();
    sim.emit({ kind: 'interrupt', reason: 'test interruption' });
    sim.frame(1);
    expect(sim.actions.job).toMatchObject({ jobType: 'wait', stopped: true });
    expect(sim.compression.interruption).toBe('test interruption');
  });
  it('stops long-action progress while unconscious and resumes after wake', () => {
    const { sim } = make();
    let finished = 0;
    sim.actions.treatment = {
      validate: () => undefined,
      finish: () => {
        finished += 1;
        return true;
      },
    };
    expect(sim.actions.beginTreatment('torso', 1, 'rag', 10)).toBeUndefined();
    sim.body.impact(0, 'torso', { shockDamage: 100 });
    expect(sim.actions.beginTreatment('torso', 1, 'rag', 10)).toBeDefined();
    expect(sim.actions.resume()).toBeDefined();

    sim.scheduler.advance(BODY_TUNING_FIXTURE.knockoutSimSeconds);
    expect(sim.actions.job).toMatchObject({ jobType: 'treatment', stopped: true });
    expect(finished).toBe(0);
    expect(sim.body.unconscious).toBe(false);
    expect(sim.actions.resume()).toBeUndefined();
    const resumedJob = sim.actions.job;
    if (resumedJob?.jobType !== 'treatment') {
      throw new Error('Treatment action did not resume');
    }
    sim.scheduler.advance(resumedJob.duration - resumedJob.elapsed + 1);

    expect(finished).toBe(1);
    expect(sim.actions.job).toBeUndefined();
  });

  it('awards recipe-skill practice only when the craft finishes', () => {
    const starting = new Character(registry);
    const expected = new Character(registry);
    const torch = registry.recipes.get('torch')!;
    expected.awardPractice(
      'crafting',
      torch.timeGameMinutes / 60,
      craftingActivityTier(torch.skills.crafting!, registry.skills.get('crafting')!.training!.craftingTierOffset!),
    );
    const runtime = start();
    expect(runtime.character.skills).toEqual(starting.skills);
    expect(runtime.character.practice).toEqual(starting.practice);
    runtime.sim.actions.stop();
    expect(runtime.character.skills).toEqual(starting.skills);
    expect(runtime.character.practice).toEqual(starting.practice);
    expect(runtime.sim.actions.resume()).toBeUndefined();
    const { duration } = runtime.payload;
    runtime.sim.scheduler.advance(duration / runtime.sim.clock.ratio + 2);
    expect(runtime.character.skills).toEqual(expected.skills);
    expect(runtime.character.practice).toEqual(expected.practice);
    expect(runtime.inv.hands.right?.type).toBe('torch');
    expect(runtime.sim.actions.job).toBeUndefined();
  });
  it('stopped prying resumes elapsed work without counting its pause', () => {
    const runtime = make();
    const { sim } = runtime;
    const strikes: number[] = [];
    let finished = false;
    sim.actions.forcing = {
      validate: () => undefined,
      strike: (_entityUid, _toolUid, _method, time) => strikes.push(time),
      finish: () => {
        finished = true;
      },
    };
    const duration = 100;
    const strikeInterval = 50;
    expect(
      sim.actions.beginForcing(7, 11, {
        method: 'fixture',
        durationSimSeconds: duration,
        strikeIntervalSimSeconds: strikeInterval,
      }),
    ).toBeUndefined();
    expect(sim.compression.active).toBe(false);
    sim.scheduler.advance(10);
    sim.actions.stop();
    const { job } = sim.actions;
    const elapsed = job?.jobType === 'forceDoor' ? job.elapsed : 0;
    expect(elapsed).toBeGreaterThan(0);
    expect(elapsed).toBeLessThan(strikeInterval);
    sim.scheduler.advance(200);
    expect(sim.actions.job).toMatchObject({ jobType: 'forceDoor', stopped: true, elapsed });
    expect(strikes).toEqual([]);

    expect(sim.actions.resume()).toBeUndefined();
    expect(sim.compression.active).toBe(false);
    sim.scheduler.advance(10);
    const resumed = sim.actions.job;
    if (resumed?.jobType !== 'forceDoor') {
      throw new Error('The resumed action was lost');
    }
    expect(resumed.elapsed).toBeGreaterThan(elapsed);
    expect(strikes).toEqual([]);
    expect(finished).toBe(false);
    sim.scheduler.advance(duration + 2);
    expect(sim.actions.job).toBeUndefined();
    expect(strikes).toHaveLength(2);
    expect(finished).toBe(true);
  });
  it('re-interacting with the same door resumes prying at its saved strike cursor', () => {
    const { sim } = make();
    sim.actions.forcing = {
      validate: () => undefined,
      strike: () => undefined,
      finish: () => undefined,
    };
    expect(
      sim.actions.beginForcing(7, 11, { method: 'fixture', durationSimSeconds: 100, strikeIntervalSimSeconds: 50 }),
    ).toBeUndefined();
    sim.scheduler.advance(10);
    sim.actions.stop();
    const stopped = sim.actions.job;
    if (stopped?.jobType !== 'forceDoor') {
      throw new Error('The stopped pry was lost');
    }
    const { elapsed, nextStrike } = stopped;
    expect(
      sim.actions.beginForcing(7, 11, { method: 'fixture', durationSimSeconds: 100, strikeIntervalSimSeconds: 50 }),
    ).toBeUndefined();
    expect(sim.actions.job).toMatchObject({ jobType: 'forceDoor', stopped: false, elapsed, nextStrike });
  });
  it('saves a pry resumed with a faster plan and continues as the uninterrupted run', () => {
    const forcing = (strikes: number[]) => ({
      validate: () => undefined,
      strike: (_entityUid: number, _toolUid: number, _method: string, time: number) => strikes.push(time),
      finish: () => undefined,
    });
    const slow = { method: 'fixture', durationSimSeconds: 100, strikeIntervalSimSeconds: 50 };
    // A skill gain between stop and resume plans a shorter pry with a shorter strike interval.
    const fast = { method: 'fixture', durationSimSeconds: 30, strikeIntervalSimSeconds: 15 };
    const uninterrupted = { ...make(), strikes: [] as number[] };
    const saving = { ...make(), strikes: [] as number[] };
    for (const { sim, strikes } of [uninterrupted, saving]) {
      sim.actions.forcing = forcing(strikes);
      expect(sim.actions.beginForcing(7, 11, slow)).toBeUndefined();
      sim.scheduler.advance(40);
      sim.actions.stop();
      expect(sim.actions.beginForcing(7, 11, fast)).toBeUndefined();
    }
    const first = snapshot(saving);
    expect(snapshot(saving)).toEqual(first);
    const restored = { ...make(), strikes: [] as number[] };
    restored.sim.actions.forcing = forcing(restored.strikes);
    restored.sim.restoreState(first.simulation);
    expect(() => restored.sim.actions.restoreState(first.action)).not.toThrow();
    restored.sim.paused = false;
    for (const { sim } of [uninterrupted, restored]) {
      sim.scheduler.advance(5);
    }
    expect(restored.sim.actions.snapshotState()).toEqual(uninterrupted.sim.actions.snapshotState());
    expect(restored.strikes).toEqual(uninterrupted.strikes.slice(saving.strikes.length));
  });
  it('light lost mid-read stops the book, keeps its progress and refuses Read until light returns', () => {
    const runtime = make();
    const book = runtime.inv.create('field_manual');
    expect(runtime.inv.add(book, { kind: 'hand', side: 'right' })).toBe(true);
    const notices: ActionRefusal[] = [];
    runtime.sim.actions.notice = (refused) => notices.push(refused);
    expect(runtime.sim.actions.beginReading(book.uid)).toBeUndefined();
    runtime.sim.scheduler.advance(10 / runtime.sim.clock.ratio);
    runtime.light.dark = true;
    runtime.sim.scheduler.advance(10 / runtime.sim.clock.ratio);
    const { job } = runtime.sim.actions;
    expect(job).toMatchObject({ jobType: 'reading', stopped: true, bookUid: book.uid });
    if (job?.jobType !== 'reading') {
      throw new Error('The darkened read was lost');
    }
    expect(job.elapsed).toBeGreaterThan(0);
    expect(job.elapsed).toBeLessThan(job.duration);
    expect(runtime.sim.compression.interruption).toBeUndefined();
    expect(notices).toEqual(['fixture darkness']);

    expect(runtime.sim.actions.beginReading(book.uid)).toBe('fixture darkness');
    expect(runtime.sim.actions.job).toMatchObject({ stopped: true });
    runtime.light.dark = false;
    expect(runtime.sim.actions.beginReading(book.uid)).toBeUndefined();
    expect(runtime.sim.actions.job).toMatchObject({ jobType: 'reading', stopped: false, elapsed: job.elapsed });
  });

  it('selects renamed escrow by content role and restores its work payload', () => {
    const content = baseRegistry();
    const escrow = [...content.items.values()].find((item) => item.workInProgress)!;
    content.items.delete(escrow.id);
    content.items.set('fixture_escrow', { ...escrow, id: 'fixture_escrow' });
    const runtime = start(content);
    expect(runtime.item.type).toBe('fixture_escrow');
    const restored = make(snapshot(runtime), content);
    expect(restored.inv.itemByUid(runtime.item.uid)?.work).toEqual(runtime.item.work);
  });

  it('crafts at 1× while bleeding refuses compression, and compresses again once the wound is dressed', () => {
    const { sim } = start();
    sim.actions.stop();
    sim.body.impact(0, 'leftArm', { bleeding: fixtureTier('minor'), infectionAtRisk: false });
    expect(sim.actions.startWait()).toBe(BODY_TUNING_FIXTURE.bleeding.refusal);

    expect(sim.actions.resume()).toBeUndefined();
    sim.frame(1);
    expect(sim.actions.job).toMatchObject({ jobType: 'craft', stopped: false });
    expect(sim.compression.active).toBe(false);

    expect(sim.body.treat('leftArm', { bleeding: 100 }, () => 0.5)).toBe(true);
    sim.frame(1);
    expect(sim.actions.job).toMatchObject({ jobType: 'craft', stopped: false });
    expect(sim.compression.active).toBe(true);
  });

  it('does not resume compression for a craft stopped while bleeding after the wound is dressed', () => {
    const { sim } = start();
    sim.actions.stop();
    sim.body.impact(0, 'leftArm', { bleeding: fixtureTier('minor'), infectionAtRisk: false });
    expect(sim.actions.startWait()).toBe(BODY_TUNING_FIXTURE.bleeding.refusal);
    expect(sim.actions.resume()).toBeUndefined();
    sim.frame(1);
    expect(sim.actions.job).toMatchObject({ jobType: 'craft', stopped: false });
    expect(sim.compression.active).toBe(false);

    sim.actions.stop();
    expect(sim.actions.job).toMatchObject({ jobType: 'craft', stopped: true });
    expect(sim.compression.active).toBe(false);
    expect(sim.body.treat('leftArm', { bleeding: 100 }, () => 0.5)).toBe(true);

    sim.frame(1);

    expect(sim.actions.job).toMatchObject({ jobType: 'craft', stopped: true });
    expect(sim.compression.active).toBe(false);
  });

  it('reads at 1× while bleeding refuses compression', () => {
    const { inv, sim } = make();
    const book = inv.create('field_manual');
    expect(inv.add(book, { kind: 'hand', side: 'right' })).toBe(true);
    sim.body.impact(0, 'leftArm', { bleeding: fixtureTier('minor'), infectionAtRisk: false });

    expect(sim.actions.beginReading(book.uid)).toBeUndefined();
    sim.frame(1);
    const { job } = sim.actions;
    if (job?.jobType !== 'reading') {
      throw new Error('The reading action did not start');
    }
    expect(job.stopped).toBe(false);
    expect(job.elapsed).toBeGreaterThan(0);
    expect(sim.compression.active).toBe(false);
  });

  it('snaps compression when closing a book after reading has finished', () => {
    const runtime = make();
    const { inv, sim } = runtime;
    const book = inv.create('field_manual');
    expect(inv.add(book, { kind: 'hand', side: 'right' })).toBe(true);
    const { actions, clock, compression } = sim;
    expect(actions.beginReading(book.uid)).toBeUndefined();
    const { job } = actions;
    if (job?.jobType !== 'reading') {
      throw new Error('The reading action did not start');
    }
    const maxFrames = Math.ceil((job.duration / clock.ratio) * 60) + 120;
    for (let frames = 0; actions.job !== undefined && frames < maxFrames; frames += 1) {
      advanceLiveFrame(sim, realSeconds(1 / 60));
    }
    if (actions.job !== undefined) {
      throw new Error('The reading action did not finish within its frame bound');
    }

    expect(compression.active).toBe(false);
    expect(compression.c).toBeGreaterThan(1);
    stopReadingOnClose(sim);

    expect(compression.c).toBe(1);
  });

  it('leaves compression intact while another long action is running', () => {
    const { sim } = make();
    const { actions, compression } = sim;
    actions.treatment = { validate: () => undefined, finish: () => true };
    expect(actions.beginTreatment('torso', 1, 'rag', 10)).toBeUndefined();
    advanceLiveFrame(sim, realSeconds(1 / 60));
    expect(compression.c).toBeGreaterThan(1);
    const compressionBeforeClose = compression.c;

    stopReadingOnClose(sim);

    expect(compression.c).toBe(compressionBeforeClose);
    expect(compression.active).toBe(true);
  });

  it('resumes reading the held book and teaches its recipes only once on completion', () => {
    const fixtureRegistry = readingFixtureRegistry;
    const runtime = make(undefined, fixtureRegistry);
    const item = runtime.inv.create('reading_fixture_book');
    const startingSkills = { ...runtime.character.skills };
    const startingPractice = { ...runtime.character.practice };
    expect(runtime.inv.add(item, { kind: 'hand', side: 'right' })).toBe(true);
    expect(runtime.character.knownRecipes.has('reading_fixture')).toBe(false);
    expect(runtime.sim.actions.beginReading(item.uid)).toBeUndefined();
    runtime.sim.scheduler.advance(10 / runtime.sim.clock.ratio);
    runtime.sim.actions.stop();
    expect(runtime.sim.actions.job).toMatchObject({ jobType: 'reading', stopped: true, elapsed: 10 });
    expect(runtime.character.knownRecipes.has('reading_fixture')).toBe(false);
    const restored = make(snapshot(runtime), fixtureRegistry);
    expect(restored.sim.actions.resume()).toBeUndefined();
    const reading = restored.sim.actions.job;
    if (reading?.jobType !== 'reading') {
      throw new Error('Reading action was not resumed');
    }
    restored.sim.scheduler.advance((reading.duration - reading.elapsed) / restored.sim.clock.ratio + 2);
    expect(restored.character.knownRecipes.has('reading_fixture')).toBe(true);
    expect(restored.character.skills).toEqual(startingSkills);
    expect(restored.character.practice).toEqual(startingPractice);
    expect(
      craftRows({
        registry: fixtureRegistry,
        character: restored.character,
        reach: restored.reach(),
        preferences: {},
        startReason: undefined,
      }).some((row) => row.id === 'reading_fixture'),
    ).toBe(true);
    expect(restored.sim.actions.job).toBeUndefined();
    expect(restored.inv.itemByUid(item.uid)?.type).toBe('reading_fixture_book');
    expect(restored.character.knownRecipes.size).toBe(new Character(fixtureRegistry).knownRecipes.size + 1);
  });
  it('insufficient bounded drop room retains all cancel inputs and a stopped descriptor', () => {
    const content = { ...registry, items: new Map(registry.items) };
    for (const [type, size] of [
      ['kitchen_knife', [1, 1]],
      ['rag', [1, 1]],
      ['stick', [1, 4]],
    ] as const) {
      content.items.set(type, { ...defOf(registry, type), size: [...size] });
    }
    const runtime = start(content);
    for (const pos of dropSpots([0, 0, 0])) {
      while (runtime.inv.add(runtime.inv.create('kitchen_knife'), { kind: 'pile', pos })) {
        /* fill without stack merging */
      }
    }
    // Leave room for only part of the cancellation output to prove there is no partial transfer.
    const filler = runtime.inv.pileAt([0, 0, 0])!.items[0]!.item;
    expect(runtime.inv.consume(filler)).toBe(true);
    const before = runtime.inv.snapshotState();
    const pileAt = runtime.inv.pileAt.bind(runtime.inv);
    runtime.inv.pileAt = (pos) => {
      if (!dropSpots([0, 0, 0]).some((spot) => spot.every((value, axis) => value === pos[axis]))) {
        throw new Error('Escaped bounded drop neighborhood');
      }
      return pileAt(pos);
    };
    runtime.sim.actions.cancel();
    expect(runtime.sim.compression.interruption).toBeDefined();
    expect(runtime.sim.actions.job).toMatchObject({ jobType: 'craft', stopped: true, workUid: runtime.item.uid });
    expect(runtime.inv.snapshotState()).toEqual(before);
  });
  it('sleep can replace a stopped craft and Continue retains its owned progress', () => {
    const runtime = start();
    runtime.sim.scheduler.advance(20);
    expect(runtime.sim.actions.startRest('sleep', -10, 1)).toBeDefined();
    runtime.sim.actions.stop();
    const { elapsed } = runtime.payload;
    expect(runtime.sim.actions.startRest('sleep', -10, 1)).toBeUndefined();
    runtime.sim.scheduler.advance(4);
    expect(runtime.payload.elapsed).toBe(elapsed);
    expect(runtime.sim.actions.startCraft(runtime.item.uid)).toBeUndefined();
    runtime.sim.scheduler.advance(1);
    expect(runtime.payload.elapsed).toBe(elapsed + runtime.sim.clock.ratio);
  });
  it('accumulates identical active work after Stop/Continue while stopped time advances only the world', () => {
    const direct = start();
    const interrupted = start();
    direct.sim.scheduler.advance(10);
    interrupted.sim.scheduler.advance(10);
    interrupted.sim.actions.stop();
    const { elapsed } = interrupted.payload;
    const { fatigue } = interrupted.sim.needs;
    interrupted.sim.scheduler.advance(27);
    expect(interrupted.sim.time).toBe(37);
    expect(interrupted.sim.needs.fatigue).toBeGreaterThan(fatigue);
    expect(interrupted.payload.elapsed).toBe(elapsed);
    expect(interrupted.sim.actions.resume()).toBeUndefined();
    direct.sim.scheduler.advance(1);
    interrupted.sim.scheduler.advance(1);
    expect(interrupted.payload.elapsed).toBe(direct.payload.elapsed);
    const remaining = Math.ceil(direct.payload.duration / direct.sim.clock.ratio) - 11;
    direct.sim.scheduler.advance(remaining);
    interrupted.sim.scheduler.advance(remaining);
    expect(interrupted.payload.elapsed).toBe(direct.payload.elapsed);
    expect(interrupted.payload.elapsed).toBe(interrupted.payload.duration);
    expect(resultCount(direct.inv)).toBe(1);
    expect(resultCount(interrupted.inv)).toBe(1);
    expect(interrupted.sim.actions.job).toBeUndefined();
    interrupted.sim.scheduler.advance(40);
    interrupted.sim.actions.resume();
    expect(resultCount(interrupted.inv)).toBe(1);
  });

  it.each([false, true])('round-trips a stopped=%s craft without duplicating its owning tree or finish', (stopped) => {
    const runtime = start();
    runtime.sim.scheduler.advance(13);
    if (stopped) {
      runtime.sim.actions.stop();
    }
    const before = snapshot(runtime);
    const restored = make(before);
    expect(snapshot(runtime)).toEqual(before); // snapshot did not stop or mutate the live action
    expect(snapshot(restored)).toEqual(before);
    const item = restored.inv.itemByUid(runtime.item.uid)!;
    expect(item.work).toEqual(runtime.payload);
    expect(restored.inv.hands.left).toBeUndefined();
    expect(new Set([...restored.inv.items()].map((entry) => entry.item.uid)).size).toBe(
      [...restored.inv.items()].length,
    );
    if (stopped) {
      restored.sim.scheduler.advance(17);
      expect(item.work!.elapsed).toBe(runtime.payload.elapsed);
      expect(restored.sim.actions.resume()).toBeUndefined();
    }
    restored.sim.scheduler.advance(
      Math.ceil((item.work!.duration - item.work!.elapsed) / restored.sim.clock.ratio) + 1,
    );
    expect(resultCount(restored.inv)).toBe(1);
    expect(restored.inv.itemByUid(runtime.item.uid)).toBeUndefined();
  });

  it('repairs the same target once after restoring a running repair action', () => {
    const source = startRepair();
    source.sim.scheduler.advance(1);
    const before = snapshot(source);
    const restored = make(before);
    expect(snapshot(restored)).toEqual(before);
    const savedWork = restored.inv.itemByUid(source.work.uid)!;
    expect(savedWork.work?.repairTarget).toEqual({ kind: 'item', uid: source.target.uid });
    expect(savedWork.work?.repairAmount).toBe(source.work.work?.repairAmount);
    const amount = savedWork.work!.repairAmount!;
    const { work } = savedWork;
    if (work?.kind !== 'craft') {
      throw new Error('The restored repair is not a craft');
    }
    const ceiling = repairCeiling(restored.inv.registry, restored.inv.registry.recipes.get(work.recipe));
    const expected = repairedCondition(source.target.condition, amount, ceiling);
    restored.sim.scheduler.advance(Math.ceil((work.duration - work.elapsed) / restored.sim.clock.ratio) + 1);
    expect(restored.inv.itemByUid(source.target.uid)?.condition).toBeCloseTo(expected);
    expect(source.materials.length).toBeGreaterThan(0);
    expect(source.materials.every((uid) => restored.inv.itemByUid(uid) === undefined)).toBe(true);
    expect(restored.inv.itemByUid(source.work.uid)).toBeUndefined();
    restored.sim.actions.resume();
    restored.sim.scheduler.advance(1000);
    expect(restored.inv.itemByUid(source.target.uid)?.condition).toBeCloseTo(expected);
  });

  it('rechecks tools on a tick and Continue, refusing without spending progress', () => {
    const runtime = start();
    const notices: ActionRefusal[] = [];
    runtime.sim.actions.notice = (refused) => notices.push(refused);
    runtime.sim.scheduler.advance(4);
    const { elapsed } = runtime.payload;
    const knife = [...runtime.inv.items()].find(({ item }) => item.type === 'kitchen_knife')!.item;
    runtime.inv.consume(knife);
    const refusal = runtime.sim.actions.craft!.validate(runtime.item.uid);
    expect(refusal).toBeDefined();
    runtime.sim.scheduler.advance(1);
    expect(runtime.payload.elapsed).toBe(elapsed);
    expect(runtime.sim.compression.interruption).toBeUndefined();
    expect(notices).toEqual([refusal]);
    expect(runtime.sim.actions.resume()).toEqual(refusal);
    expect(runtime.payload.elapsed).toBe(elapsed);
    runtime.inv.add(runtime.inv.create('kitchen_knife'), { kind: 'pile', pos: [0, 0, 0] });
    expect(runtime.sim.actions.resume()).toBeUndefined();
  });

  it('cancels once and returns the exact escrow UIDs, counts and condition, with no result', () => {
    const runtime = start();
    const inputs = runtime.payload.components.map((item) => ({
      uid: item.uid,
      type: item.type,
      count: item.count,
      condition: item.condition,
    }));
    runtime.sim.scheduler.advance(5);
    runtime.sim.actions.cancel();
    runtime.sim.actions.cancel();
    runtime.sim.actions.resume();
    expect(resultCount(runtime.inv)).toBe(0);
    expect(runtime.inv.itemByUid(runtime.item.uid)).toBeUndefined();
    expect(inputs.map(({ uid }) => runtime.inv.itemByUid(uid))).toMatchObject(inputs);
    const cells: string[] = [];
    for (const pile of runtime.inv.piles.values()) {
      for (const { item, x, y, rotated } of pile.items) {
        const [w, h] = footprint(defOf(registry, item.type), rotated!);
        for (let dx = 0; dx < w; dx += 1) {
          for (let dy = 0; dy < h; dy += 1) {
            cells.push(`${pile.pos.join(',')}:${x! + dx},${y! + dy}`);
          }
        }
      }
    }
    expect(new Set(cells).size).toBe(cells.length);
    expect(runtime.sim.actions.job).toBeUndefined();
  });

  it('rejects dangling job ownership and malformed saved recipe/input state before live restoration', () => {
    const runtime = start();
    const saved = structuredClone(snapshot(runtime));
    saved.action = { job: { jobType: 'craft', workUid: 9999, stopped: true, last: 0 } };
    expect(() => make(saved)).toThrow('Missing craft work item');
    saved.inventory.hands.right!.work!.components[0]!.count += 1;
    expect(() => Inventory.restoreState(registry, saved.inventory)).toThrow('Craft inputs do not match recipe');
  });
});
