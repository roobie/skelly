import { BindingRegistry } from '@skelly/engine/input';
import { SECONDS_PER_HOUR } from '@skelly/engine/internal/core/clock.ts';
import { foodMillisecondsAt } from '@skelly/engine/internal/core/food.ts';
import { restoreItem, snapshotItem } from '@skelly/engine/internal/core/items.ts';
import { savedItemTree } from '@skelly/engine/internal/core/itemTree.ts';
import { decodeSave, type SaveContentQuery, type SaveSnapshot } from '@skelly/engine/save';
import { formatClock } from '@skelly/engine/sim';
import { restViewModel } from '@skelly/presentation/internal/ui/rest.ts';
import { contentLookup } from '@skelly/presentation/ui';
import { describe, expect, it } from 'vitest';
import { INPUT_BINDINGS } from '../src/product/controls.ts';
import { baseScreenText } from './baseRegistry.ts';
import { fixtureFood, foodFixtureRegistry } from './foodFixture.ts';
import {
  advance,
  registry as base,
  capture,
  createRuntime,
  encodeFixture,
  fixtureColumns,
  formatVersion,
  type Runtime,
  startRest,
} from './snapshotTestSupport.ts';

const BASE_RATIO = base.dayCycle!.clockRatio;

/** Content whose game day runs `factor` times as fast as base content's. */
const paced = (factor: number) =>
  foodFixtureRegistry({
    ...base,
    dayCycle: { ...base.dayCycle!, clockRatio: BASE_RATIO * factor },
    items: new Map(base.items).set('alarm_fixture', {
      ...fixtureFood,
      id: 'alarm_fixture',
      food: undefined,
      alarm: true,
    }),
  });

const start = (factor = 1, startTime = 43_200.125): Runtime =>
  createRuntime(undefined, false, undefined, { registry: paced(factor), start: startTime });

const reload = async (runtime: Runtime, factor: number, rest = false): Promise<Runtime> => {
  const registry = paced(factor);
  const lookup = (...query: SaveContentQuery): boolean => contentLookup(registry, ...query);
  const { snapshot } = await decodeSave(await encodeFixture(capture(runtime)), {
    version: formatVersion,
    contentLookup: lookup,
  });
  return createRuntime(snapshot, rest, runtime.columns, { registry });
};

const savedFood = (snapshot: Readonly<SaveSnapshot>) =>
  [...savedItemTree(snapshot.character.inventory, snapshot.world.vehicles)].find(
    ({ item }) => item.type === fixtureFood.id,
  )!.item.foodExposure!;

/** Game seconds the calendar moves over one simulated second of play, per simulated second. */
const paceOf = (runtime: Runtime): number => {
  const { calendar, time } = runtime.sim;
  advance(runtime, 60);
  return (runtime.sim.calendar - calendar) / (runtime.sim.time - time);
};

describe('a saved world under a different day length', () => {
  it('keeps the date at load, runs the new pace after it, and moves no saved cursor', async () => {
    const runtime = start();
    advance(runtime, 37);
    const saved = capture(runtime);
    const restored = await reload(runtime, 3);
    expect(restored.sim.calendar).toBe(runtime.sim.calendar);
    const { clock: _saved, ...before } = saved.character.simulation;
    const { clock: _restored, ...after } = capture(restored).character.simulation;
    expect(after).toEqual(before);
    expect(capture(restored).character.scenarioRun).toEqual(saved.character.scenarioRun);
    expect(paceOf(restored)).toBeCloseTo(BASE_RATIO * 3, 6);
  });

  it('stays continuous through further changes, also where the new pace alone would put the start below zero', async () => {
    const change = async (runtime: Runtime, factor: number): Promise<Runtime> => {
      const { calendar } = runtime.sim;
      const restored = await reload(runtime, factor);
      expect(restored.sim.calendar).toBe(calendar);
      expect(paceOf(restored)).toBeCloseTo(BASE_RATIO * factor, 6);
      return restored;
    };
    const first = start(1, 10);
    advance(first, 90);
    expect(first.sim.calendar - BASE_RATIO * 100 * first.sim.time).toBeLessThan(0);
    const second = await change(first, 100);
    const third = await change(second, 0.5);
    const fourth = await change(third, 1);
    await change(fourth, 1);
  });

  it('seeks to a date under the new pace', async () => {
    const runtime = start(1, 10);
    advance(runtime, 37);
    const restored = await reload(runtime, 100);
    const target = restored.sim.calendar + 5000;
    restored.sim.setDebugCalendarTime(target);
    expect(restored.sim.calendar).toBeCloseTo(target, 6);
    expect(() => restored.sim.setDebugCalendarTime(target - 1)).toThrow();
  });

  it('ages food by the calendar, with nothing added at the load', async () => {
    const runtime = start();
    const item = restoreItem(paced(1), {
      ...snapshotItem(runtime.inventory.create(fixtureFood.id, 3)),
      foodExposure: { gameMilliseconds: 2, remainder: 37, settledAtGameMilliseconds: 0 },
    });
    expect(runtime.inventory.add(item, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    advance(runtime, 37);
    const saved = savedFood(capture(runtime));
    const restored = await reload(runtime, 3);
    expect(savedFood(capture(restored))).toEqual(saved);
    advance(restored, 60);
    const aged = savedFood(capture(restored));
    expect(aged.gameMilliseconds - saved.gameMilliseconds).toBe(
      foodMillisecondsAt(restored.sim.calendar) - saved.settledAtGameMilliseconds,
    );
  });

  it('carries a lingering damage exposure on the simulation clock', async () => {
    const runtime = start();
    advance(runtime, 30);
    const kind = [...base.damageKinds.keys()].find((id) => runtime.sim.body.tuning.linger[id])!;
    runtime.sim.expose({ id: 'fixture', cause: 'fixture', rate: 0.5, region: 'torso', kind });
    runtime.sim.leaveExposure('fixture');
    advance(runtime, 7);
    expect(runtime.sim.exposures.active).toBe(true);
    const restored = await reload(runtime, 3);
    expect(restored.sim.exposures.snapshotState()).toEqual(runtime.sim.exposures.snapshotState());
    expect(restored.sim.body.health).toBe(runtime.sim.body.health);
    const unchanged = await reload(runtime, 1);
    advance(restored, 10);
    advance(unchanged, 10);
    expect(restored.sim.exposures.active).toBe(true);
    expect(restored.sim.exposures.snapshotState()).toEqual(unchanged.sim.exposures.snapshotState());
  });

  it('counts each part of a tick the save interrupted at the pace it ran at', async () => {
    const hungerAfterOneTick = async (first: number, second: number): Promise<number> => {
      const runtime = start(first);
      const { calories } = runtime.sim.needs;
      advance(runtime, 30);
      expect(runtime.sim.needs.calories).toBe(calories);
      const restored = await reload(runtime, second);
      advance(restored, 36);
      return calories - restored.sim.needs.calories;
    };
    const slow = await hungerAfterOneTick(1, 1);
    const fast = await hungerAfterOneTick(5, 5);
    expect(fast).toBeGreaterThan(slow);
    expect(await hungerAfterOneTick(1, 5)).toBeCloseTo((slow + fast) / 2, 9);
  });

  it.each([
    ['onset', 1],
    ['onset', 3],
    ['sleep', 3],
    ['sleep', 0.5],
  ] as const)(
    'rings the alarm at the chosen hour after a save during %s, at %s times the pace',
    async (phase, factor) => {
      const chosen = 14 * SECONDS_PER_HOUR;
      const runtime = createRuntime(undefined, true, [fixtureColumns[0]!], { registry: paced(1), start: chosen - 720 });
      runtime.sim.needs.fatigue = 100;
      const alarm = runtime.inventory.create('alarm_fixture');
      const added = runtime.inventory.add(alarm, { kind: 'pocket', owner: runtime.inventory.hands.right!, pocket: 0 });
      expect(added).toBe(true);
      runtime.rest.wakeGameHour = 14;
      expect(startRest(runtime, 'sleep')).toBeUndefined();
      for (let frame = 0; frame < 100 && (frame < 4 || (phase === 'sleep' && !runtime.sim.actions.asleep)); frame++) {
        runtime.session.frame(0.5);
      }
      expect(runtime.sim.actions.asleep).toBe(phase === 'sleep');
      expect(runtime.sim.calendar).toBeLessThan(chosen);
      const restored = await reload(runtime, factor, true);
      const { sim } = restored;
      const labelled = (): string =>
        restViewModel(sim.actions.rest, false, sim, {
          messagesVisible: false,
          restLabels: { rest: 'rest', sleep: 'sleep' },
          text: baseScreenText(),
          keys: new BindingRegistry(INPUT_BINDINGS),
        }).label;
      if (phase === 'sleep') {
        expect(labelled()).toContain(formatClock(chosen));
      }
      sim.paused = false;
      const latest = (sim.scheduler.stepOf('long-action', sim.compression.limits.cap) + 0.5) * sim.clock.ratio;
      for (let frame = 0; frame < 1000 && sim.actions.rest && sim.calendar < chosen + latest; frame++) {
        restored.session.frame(0.5);
      }
      expect(sim.actions.rest).toBeUndefined();
      // The tick that lands on the hour may sum to a rounding error short of it.
      expect(sim.calendar).toBeGreaterThan(chosen - 1e-3);
      expect(sim.calendar).toBeLessThan(chosen + latest);
    },
  );

  it.each([
    ['ends after the save', [1000]],
    ['runs backwards', [0.2, 0.1]],
    ['ran no time', [0]],
  ])('refuses a saved clock with an earlier pace that %s', async (_label, ends) => {
    const runtime = start();
    advance(runtime, 37);
    const saved = structuredClone(capture(runtime)) as SaveSnapshot;
    const { clock } = saved.character.simulation;
    saved.character.simulation.clock = {
      ...clock,
      earlierPaces: ends.map((untilSimTimestamp) => ({ ratio: clock.ratio, untilSimTimestamp })),
    };
    await expect(encodeFixture(saved)).rejects.toThrow('clock history');
  });
});
