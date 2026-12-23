import { HandlingQueue, Inventory, wantedConsumable } from '@skelly/engine/inventory';
import { bindReach } from '@skelly/engine/sim';
import { describe, expect, it, vi } from 'vitest';
import { startupContent } from './baseRegistry.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { guidanceFixture } from './fixtures/guidance.ts';

const BUNDLED_CONTENT = startupContent();

import { Survival } from '@skelly/engine/sim';
import {
  GuidedSteps as Tutorial,
  type GuidanceObservation as TutorialObservation,
} from '@skelly/presentation/internal/presentation/guidedSteps.ts';
import { logPracticeWarnings, stagePracticeLink, tutorialUrl } from '@skelly/presentation/tutorialUrl';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { Simulation } from './simulationFixture.ts';

const observation = (): TutorialObservation => ({
  position: [0, 1, 0],
  yaw: 0,
  crouching: false,
  doorOpen: false,
  searched: false,
  looted: false,
  wielded: false,
  lightOn: false,
  litType: undefined,
  paused: false,
});
const lightDefinition = [...BUNDLED_CONTENT.registry.items.values()].find((item) => item.light && item.consumableSlot)!;
const lightKit = { light: lightDefinition.id, battery: wantedConsumable(BUNDLED_CONTENT.registry, lightDefinition.id) };
const fixture = () => {
  const tutorial = new Tutorial([0, 1, 0], 0, { x0: 10, z0: 10, x1: 12, z1: 12 }, guidanceFixture(lightKit.light));
  const state = observation();
  const observe = () => tutorial.observe(state);
  return { tutorial, state, observe };
};

describe('practice objectives', () => {
  it('advances only on completed outcomes and offers the optional modules after the final pause', () => {
    const { tutorial, state, observe } = fixture();
    observe();
    expect(tutorial.stage).toBe('move');
    state.position = [7, 1, 0];
    observe();
    expect(tutorial.stage).toBe('move');
    state.yaw = 1;
    observe();
    expect(tutorial.stage).toBe('door');
    state.doorOpen = true;
    observe();
    expect(tutorial.stage).toBe('loot');
    state.searched = true;
    observe();
    expect(tutorial.stage).toBe('loot');
    state.looted = true;
    observe();
    expect(tutorial.stage).toBe('hands');
    state.wielded = true;
    observe();
    expect(tutorial.stage).toBe('open');
    tutorial.consumed('unrelated_fixture_food');
    expect(tutorial.stage).toBe('open');
    tutorial.opened('canned_beans');
    expect(tutorial.stage).toBe('eat');
    tutorial.consumed('beans');
    expect(tutorial.stage).toBe('drink');
    tutorial.consumed('water_bottle');
    expect(tutorial.stage).toBe('light');
    observe();
    expect(tutorial.stage).toBe('light');
    state.lightOn = true;
    observe();
    expect(tutorial.stage).toBe('light');
    state.lightOn = false;
    observe();
    expect(tutorial.stage).toBe('escape');
    state.crouching = true;
    observe();
    expect(tutorial.stage).toBe('escape');
    state.crouching = false;
    state.position = [11, 1, 11];
    observe();
    expect(tutorial.stage).toBe('pause');
    expect(tutorial.canChoose('light-choice')).toBe(false);
    state.paused = true;
    observe();
    expect(tutorial.stage).toBe('finish');
    expect(tutorial.canChoose('light-choice')).toBe(true);
    tutorial.choose('weapons');
    expect(tutorial.stage).toBe('revolver');
    tutorial.choose('light-choice');
    observe();
    expect(tutorial.stage).toBe('revolver');
  });

  it('completes the light module on a lit light, a finished battery swap and the light on again', () => {
    const { tutorial, state, observe } = fixture();
    const inventory = new Inventory(BUNDLED_CONTENT.registry);
    const queue = new HandlingQueue(inventory);
    const survival = new Survival(new Simulation({ seed: 1 }), inventory, queue, {
      reach: bindReach({
        chestHeightMetres: FIXTURE_CHEST_METRES,
        inventory,
        position: state.position,
        blockSize: 1,
        clock: BASE_CLOCK,
      }),
      feet: () => ({ kind: 'pile', pos: state.position }),
      notice: vi.fn(),
      pour: () => undefined,
      readingLight: () => undefined,
      read: vi.fn(),
      consumableSwapped: (type) => tutorial.consumableSwapped(type),
    });
    const light = inventory.create(lightKit.light);
    expect(inventory.add(light, { kind: 'hand', side: 'left' })).toBe(true);
    const swap = () => {
      if (!inventory.hands.right) {
        expect(inventory.add(inventory.create(lightKit.battery), { kind: 'hand', side: 'right' })).toBe(true);
      }
      expect(survival.use(inventory.hands.right!)).toBeUndefined();
    };
    tutorial.opened('canned_beans');
    tutorial.consumed('beans');
    tutorial.consumed('water_bottle');
    Object.assign(state, { position: [7, 1, 0], yaw: 1, doorOpen: true, searched: true, looted: true, wielded: true });
    state.lightOn = true;
    observe();
    Object.assign(state, { lightOn: false, position: [11, 1, 11], crouching: true });
    observe();
    state.paused = true;
    observe();
    // Outcomes before the module starts earn nothing.
    state.litType = lightKit.light;
    observe();
    swap();
    queue.tick(queue.remaining);
    expect(tutorial.stage).toBe('finish');
    tutorial.choose('light-choice');
    expect(tutorial.canChoose('light-choice')).toBe(false);
    state.litType = undefined;
    observe();
    expect(tutorial.stage).toBe('light-on');
    state.litType = lightKit.light;
    observe();
    expect(tutorial.stage).toBe('light-swap');
    state.litType = undefined;
    swap();
    queue.cancel();
    observe();
    expect(tutorial.stage).toBe('light-swap');
    swap();
    expect(queue.tick(queue.remaining).failed).toEqual([]);
    observe();
    expect(tutorial.stage).toBe('light-relight');
    state.litType = lightKit.light;
    observe();
    expect(tutorial.stage).toBe('finish');
    tutorial.choose('weapons');
    expect(tutorial.stage).toBe('revolver');
  });

  it('remembers out-of-order supplies instead of requiring already consumed items again', () => {
    const { registry } = BUNDLED_CONTENT;
    const definitions = [...registry.items.values()];
    const wearable = definitions.find((def) => def.wearable && def.container?.pockets.length)!;
    const fitsPocket = (type: string): boolean => {
      const scratch = new Inventory(registry);
      const owner = scratch.create(wearable.id);
      return (
        scratch.add(owner, { kind: 'worn' }) && scratch.add(scratch.create(type), { kind: 'pocket', owner, pocket: 0 })
      );
    };
    const consumable = (category: string) =>
      definitions.find(
        (def) => def.category === category && def.food && !def.unpack && !def.vessel && fitsPocket(def.id),
      )!.id;
    const food = consumable('food');
    const drink = consumable('drink');
    const guidance = guidanceFixture(lightKit.light);
    const consumedItems: Record<string, string> = { eaten: food, drunk: drink };
    guidance.rules = guidance.rules.map((rule) => {
      const item = consumedItems[rule.id];
      return item ? { ...rule, when: { kind: 'consumed' as const, item } } : rule;
    });
    const tutorial = new Tutorial([0, 1, 0], 0, { x0: 10, z0: 10, x1: 12, z1: 12 }, guidance);
    const state = observation();
    const observe = () => tutorial.observe(state);
    tutorial.opened('canned_beans');
    const inventory = new Inventory(registry);
    const queue = new HandlingQueue(inventory);
    const survival = new Survival(new Simulation({ seed: 1 }), inventory, queue, {
      reach: bindReach({
        chestHeightMetres: FIXTURE_CHEST_METRES,
        inventory,
        position: state.position,
        blockSize: 1,
        clock: BASE_CLOCK,
      }),
      feet: () => ({ kind: 'pile', pos: state.position }),
      notice: vi.fn(),
      pour: () => undefined,
      readingLight: () => undefined,
      read: vi.fn(),
      consumed: (type) => tutorial.consumed(type),
    });
    const worn = inventory.create(wearable.id);
    expect(inventory.add(worn, { kind: 'worn' })).toBe(true);
    for (const type of [food, food]) {
      const item = inventory.create(type);
      expect(inventory.add(item, { kind: 'pocket', owner: worn, pocket: 0 })).toBe(true);
      expect(survival.useFromQuickbar(item)).toBeUndefined();
      state.wielded = Object.values(inventory.hands).some((held) => held?.type === food);
      observe();
      expect(tutorial.stage).toBe('move');
      queue.tick(queue.remaining);
      expect(inventory.itemByUid(item.uid)).toBeUndefined();
    }
    expect(Object.values(inventory.hands).every((item) => item === undefined)).toBe(true);
    const water = inventory.create(drink);
    expect(inventory.add(water, { kind: 'hand', side: 'right' })).toBe(true);
    expect(survival.useFromQuickbar(water)).toBeUndefined();
    queue.tick(queue.remaining);
    state.lightOn = true;
    observe();
    state.lightOn = false;
    observe();
    state.position = [7, 1, 0];
    state.yaw = 1;
    state.doorOpen = true;
    state.searched = true;
    state.looted = true;
    observe();
    expect(tutorial.stage).toBe('escape');
  });

  it('keeps non-start mods and reports each replaced start pack once', () => {
    const packs = [
      { id: 'scenario', defaultStart: 'fixture_start' },
      { id: 'other', defaultStart: 'fixture_other' },
      { id: 'beginner' },
    ];
    for (const mods of [null, 'beginner', 'scenario,other,scenario,beginner,practice']) {
      const page = `https://example.org/deadvox/${mods === null ? '' : `?mods=${mods}`}`;
      const link = tutorialUrl(page, 'practice', packs);
      const entered = new URL(link.href);
      expect(entered.searchParams.get('mods')).toBe(mods === null ? 'practice' : 'beginner,practice');
      const listed = mods?.split(',') ?? [];
      expect(link.droppedPacks).toEqual(
        packs.filter(({ defaultStart, id }) => defaultStart !== undefined && listed.includes(id)).map(({ id }) => id),
      );
    }
  });

  it('keeps the practice href and warns on departure when staging storage throws', () => {
    const link = tutorialUrl('https://example.org/deadvox/?mods=scenario', 'practice', [
      { id: 'scenario', defaultStart: 'fixture_start' },
    ]);
    const stash = () => ({
      getItem: () => null,
      setItem: () => {
        throw new DOMException('Storage unavailable', 'SecurityError');
      },
      removeItem: () => undefined,
    });
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      expect(stagePracticeLink(link, stash)).toBe(link.href);
      expect(warning).toHaveBeenCalledTimes(link.droppedPacks.length);
      for (const id of link.droppedPacks) {
        expect(warning.mock.calls.flat().some((value) => String(value).includes(id))).toBe(true);
      }
    } finally {
      warning.mockRestore();
    }
  });

  it('discards a warning handoff loaded at a different destination', () => {
    const data = new Map<string, string>();
    const stash = () => ({
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
      removeItem: (key: string) => data.delete(key),
    });
    const link = tutorialUrl('https://example.org/deadvox/?mods=scenario', 'practice', [
      { id: 'scenario', defaultStart: 'fixture_start' },
    ]);
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    try {
      const href = stagePracticeLink(link, stash);
      logPracticeWarnings('https://example.org/deadvox/', stash);
      logPracticeWarnings(href, stash);
      expect(warning).not.toHaveBeenCalled();
    } finally {
      warning.mockRestore();
    }
  });

  it('links practice keeping render and the stage switches, without start mod, storage, continuation or debug', () => {
    const entered = new URL(
      tutorialUrl(
        'https://example.org/deadvox/?start-mod=fixture.start&skyRoute=1&save-backend=indexeddb&render=webgl&play-test=1&save-test=1#{debug:true}',
        'practice',
        [],
      ).href,
    );
    expect(entered.pathname).toBe('/deadvox/');
    expect(Object.fromEntries(entered.searchParams)).toEqual({
      render: 'webgl',
      'play-test': '1',
      'save-test': '1',
      mods: 'practice',
    });
    expect(entered.hash).toBe('');
  });

  it('adds no stage switch the linking page lacks', () => {
    const entered = new URL(tutorialUrl('https://example.org/deadvox/?render=webgl', 'practice', []).href);
    expect([...entered.searchParams.keys()]).toEqual(['render', 'mods']);
  });
});
