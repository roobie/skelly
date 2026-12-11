import { buildRegistry } from '@skelly/engine/content';
import { Character } from '@skelly/engine/internal/core/character.ts';
import { gamePerHour, realSeconds, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { planRealFrame } from '@skelly/engine/internal/game/frameDriver.js';
import { describe, expect, it } from 'vitest';
import { BODY_TUNING_FIXTURE, resourceBody, Simulation } from './simulationFixture.ts';

const SKILL = 'fixture_waiting';
const make = (compression = 1, { critical = false, fatal = false } = {}) => {
  const { registry, issues } = buildRegistry([
    {
      source: 'recovery.json',
      data: {
        skills: [{ id: SKILL, name: 'Fixture waiting', waitingRecovery: { levelsPerFullRecovery: 1 } }],
        skillProgression: [{ id: 'fixture_progression', capability: 'progression', practicePerLevel: 10 }],
      },
    },
  ]);
  if (issues.length > 0) {
    throw new Error(JSON.stringify(issues));
  }
  let character = new Character(registry);
  character.awardPractice(SKILL, 1000);
  const sim = new Simulation({
    seed: 1,
    clock: { ratio: 3600, start: 0 },
    compressionCaps: {
      wait: compression,
      rest: compression,
      sleep: compression,
      craft: compression,
      reading: compression,
      treatment: compression,
    },
    bodyTuning: {
      ...BODY_TUNING_FIXTURE,
      fatigueRisePerGameHour: gamePerHour(0),
      needs: {
        ...BODY_TUNING_FIXTURE.needs,
        spawn: { calories: 100, hydration: fatal ? 0 : 100, fatigue: 100 },
        drainPerGameHour: { calories: gamePerHour(critical ? 20 : 0), hydration: gamePerHour(0) },
        healthLossPerGameHour: { starving: gamePerHour(0), dehydrated: gamePerHour(fatal ? 100 : 0) },
        critical: critical ? [{ need: 'calories', below: 50, message: 'Fixture critical' }] : [],
      },
    },
    onSleepingRecovery: (before, after) => character.convertSleepingRecovery(before, after),
  });
  return {
    sim,
    get character() {
      return character;
    },
    registry,
    restoreCharacter: (saved: ReturnType<Character['snapshotState']>): void => {
      character = Character.restoreState(registry, saved);
    },
  };
};
const advance = (sim: Simulation, seconds: number): void => {
  const until = sim.time + seconds;
  for (let step = 0; step < Math.ceil(seconds); step += 1) {
    sim.frame(simSeconds(Math.min(1, until - sim.time)));
  }
};

describe('sleeping recovery segments', () => {
  it('counts no onset or alarm time beyond fatigue zero, even in one compressed step', () => {
    const { sim, character } = make(30);
    expect(
      sim.actions.startRest('sleep', -10, 1, {
        sleepOnsetGameSeconds: 1800,
        wakeAtGameTimestamp: sim.calendar + 25 * sim.clock.ratio,
      }),
    ).toBeUndefined();
    planRealFrame(sim.compression, realSeconds(2));
    advance(sim, 30);
    expect(character.skills[SKILL]).toBe(1);
    expect(sim.needs.fatigue).toBe(0);
    expect(character.practice[SKILL]).toBeCloseTo(0, 9);
    const before = character.snapshotState();
    advance(sim, 30);
    expect(character.snapshotState()).toEqual(before);
  });

  it('does not convert awake, resting, during onset, or after debug skip stops sleep', () => {
    const { sim, character } = make();
    const before = character.snapshotState();
    advance(sim, 1);
    expect(sim.actions.startRest('rest', -10, 1)).toBeUndefined();
    advance(sim, 1);
    sim.actions.stop();
    expect(sim.actions.startRest('sleep', -10, 1, { sleepOnsetGameSeconds: 36_000 })).toBeUndefined();
    advance(sim, 1);
    sim.actions.stop();
    sim.compress();
    advance(sim, 1);
    expect(character.snapshotState()).toEqual(before);
  });

  it('partitions the same onset and recovery trajectory identically at different compression', () => {
    const once = make(30);
    const split = make();
    for (const { sim } of [once, split]) {
      expect(
        sim.actions.startRest('sleep', -10, 1, {
          sleepOnsetGameSeconds: 1800,
          wakeAtGameTimestamp: sim.calendar + 25 * sim.clock.ratio,
        }),
      ).toBeUndefined();
    }
    planRealFrame(once.sim.compression, realSeconds(2));
    advance(once.sim, 30);
    for (let second = 0; second < 30; second += 1) {
      advance(split.sim, 1);
    }
    expect(once.character.skills).toEqual(split.character.skills);
    expect(once.character.practice[SKILL]).toBeCloseTo(split.character.practice[SKILL]!, 9);
  });

  it('stops conversion at a critical-need interruption inside a long step', () => {
    const { sim, character } = make(30, { critical: true });
    expect(
      sim.actions.startRest('sleep', -10, 1, { wakeAtGameTimestamp: sim.calendar + 25 * sim.clock.ratio }),
    ).toBeUndefined();
    planRealFrame(sim.compression, realSeconds(2));
    advance(sim, 30);
    expect(sim.actions.rest).toBeUndefined();
    expect(character.skills[SKILL]).toBe(0);
    expect(character.practice[SKILL]! / 10).toBeCloseTo(0.25, 9);
  });

  it('cannot convert after death inside a sleeping step', () => {
    const { sim, character } = make(30, { fatal: true });
    expect(
      sim.actions.startRest('sleep', -10, 1, { wakeAtGameTimestamp: sim.calendar + 25 * sim.clock.ratio }),
    ).toBeUndefined();
    planRealFrame(sim.compression, realSeconds(2));
    advance(sim, 30);
    expect(sim.dead).toBeDefined();
    expect(character.practice[SKILL]).toBeGreaterThan(0);
    expect(character.practice[SKILL]).toBeLessThan(10);
    const before = character.snapshotState();
    advance(sim, 30);
    expect(character.snapshotState()).toEqual(before);
  });

  it('preserves pending work and in-flight sleep state through owner restoration', () => {
    const original = make();
    expect(
      original.sim.actions.startRest('sleep', -10, 1, {
        wakeAtGameTimestamp: original.sim.calendar + 25 * original.sim.clock.ratio,
      }),
    ).toBeUndefined();
    advance(original.sim, 4);
    const continued = make();
    continued.restoreCharacter(original.character.snapshotState());
    continued.sim.restoreState(original.sim.snapshotState());
    continued.sim.actions.restoreState(original.sim.actions.snapshotState());
    continued.sim.paused = false;
    const before = original.character.snapshotState();
    advance(original.sim, 10);
    advance(continued.sim, 10);
    expect(original.character.snapshotState().waitingPractice[SKILL]![0]!.amount).toBeLessThan(
      before.waitingPractice[SKILL]![0]!.amount,
    );
    expect(original.character.snapshotState()).toEqual(continued.character.snapshotState());
    expect(original.sim.snapshotState()).toEqual(continued.sim.snapshotState());
  });
});

it('the stamina debit owner reports food-paid training once and refusal reports none', () => {
  const body = resourceBody();
  const needs = { calories: 0.1, hydration: 100, fatigue: 0 };
  const earned: number[] = [];
  body.onExertionPractice = (debited, share) => earned.push(debited * share);
  expect(body.spendExertion(needs, body.exertion.amount + 1)).toBe(0);
  expect(earned).toEqual([]);
  const paid = body.spendExertion(needs, 10);
  expect(paid).toBe(10);
  expect(earned).toHaveLength(1);
  expect(earned[0]).toBeGreaterThan(0);
  expect(earned[0]).toBeLessThan(paid);
  expect(body.spendExertion(needs, 10)).toBe(10);
  expect(earned[1]).toBe(0);
});
