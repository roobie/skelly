import { describe, expect, it } from 'vitest';
import { buildRegistry } from '../src/content.ts';
import { Character, practiceForNextLevel } from '../src/core/character.ts';
import type { Modifier } from '../src/core/modifiers.ts';
import { applyExertion } from '../src/core/needs.ts';
import { SKILL_LEVEL_LEGENDARY, SKILL_LEVEL_MAX } from '../src/core/skillLevels.ts';

const WAIT = 'fixture_wait';
const NOW = 'fixture_now';
const SLOW = 'fixture_slow';
const WAITING_ERROR = /waiting practice/;
const OVERFLOW_ERROR = /overflow/;
const fixture = (modifiers: Modifier[] = []) => {
  const { registry, issues } = buildRegistry([
    {
      source: 'waiting.json',
      data: {
        skillProgression: [
          {
            id: 'fixture_progression',
            capability: 'progression',
            practicePerLevel: 10,
            recoveryConditions: [
              {
                input: 'calories',
                curve: [
                  { at: 0, factor: 0 },
                  { at: 100, factor: 1 },
                ],
              },
              {
                input: 'hydration',
                curve: [
                  { at: 0, factor: 0 },
                  { at: 100, factor: 1 },
                ],
              },
            ],
          },
        ],
        skills: [
          {
            id: WAIT,
            capability: 'crafting',
            name: 'Waiting',
            training: { craftingTierOffset: 1 },
            waitingRecovery: { levelsPerFullRecovery: 1 },
          },
          { id: NOW, name: 'Immediate' },
          { id: SLOW, name: 'Slower waiting', waitingRecovery: { levelsPerFullRecovery: 0.5 } },
        ],
        items: [
          {
            id: 'fixture_result',
            name: 'Fixture result',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
        ],
        recipeCategories: [{ id: 'fixture', label: 'Fixture', order: 0 }],
        recipes: [
          {
            id: 'fixture_recipe',
            category: 'fixture',
            tags: [],
            searchTerms: [],
            result: { item: 'fixture_result', count: 1 },
            timeGameMinutes: 1,
            skills: {},
            qualities: {},
            components: [[{ item: 'fixture_result', count: 1 }]],
            skillUnlock: { skill: 'crafting', level: 1 },
          },
        ],
      },
    },
  ]);
  if (issues.length > 0) {
    throw new Error(JSON.stringify(issues));
  }
  return { registry, character: new Character(registry, { modifierSource: () => modifiers }) };
};
const state = (fatigue: number, calories = 100, hydration = 100) => ({ fatigue, calories, hydration });
const progress = (character: Character, registry: ReturnType<typeof fixture>['registry']): number =>
  character.skills[WAIT]! + character.practice[WAIT]! / practiceForNextLevel(registry, character.skills[WAIT]!);

describe('waiting recovery practice', () => {
  it('queues raw awards without applying modifiers while unmarked skills still learn immediately', () => {
    const { character } = fixture([{ source: 'fixture', effect: 'practice.gain', multiply: 2 }]);
    character.awardPractice(WAIT, 5);
    character.awardPractice(NOW, 5);
    expect(character.skills[WAIT]).toBe(0);
    expect(character.practice[WAIT]).toBe(0);
    expect(character.snapshotState().waitingPractice[WAIT]).toEqual([{ tier: 10, amount: 5 }]);
    expect(character.skills[NOW]).toBe(1);
    character.convertSleepingRecovery(state(100), state(0));
    expect(character.skills[WAIT]).toBe(1);
    expect(character.snapshotState().waitingPractice[WAIT]).toBeUndefined();
  });

  it('spends fractional-level budgets across boundaries and composes naps without a wake allowance', () => {
    const { character, registry } = fixture();
    character.awardPractice(WAIT, 1000);
    character.convertSleepingRecovery(state(90), state(0));
    const before = progress(character, registry);
    character.convertSleepingRecovery(state(50), state(0));
    expect(progress(character, registry) - before).toBeCloseTo(0.5, 9);
    expect(progress(character, registry)).toBeCloseTo(1.4, 9);
    expect(character.snapshotState().waitingPractice[WAIT]![0]!.amount).toBeGreaterThan(0);
  });

  it('allows debt above a full recovery and gives each skill its own cap', () => {
    const { character, registry } = fixture();
    character.awardPractice(WAIT, 1000);
    character.awardPractice(SLOW, 1000);
    character.convertSleepingRecovery(state(150), state(0));
    expect(progress(character, registry)).toBeCloseTo(1.5, 9);
    expect(
      character.skills[SLOW]! + character.practice[SLOW]! / practiceForNextLevel(registry, character.skills[SLOW]!),
    ).toBeCloseTo(0.75, 9);
  });

  it('uses the legendary threshold and drops unusable work at the hard ceiling', () => {
    const { character, registry } = fixture();
    character.initializeProgression({ [WAIT]: SKILL_LEVEL_MAX }, []);
    const raw = 2 * practiceForNextLevel(registry, SKILL_LEVEL_MAX);
    character.awardPractice(WAIT, raw, SKILL_LEVEL_LEGENDARY);
    character.convertSleepingRecovery(state(100), state(0));
    expect(character.skills[WAIT]).toBe(SKILL_LEVEL_LEGENDARY);
    expect(character.snapshotState().waitingPractice[WAIT]).toBeUndefined();
    character.awardPractice(WAIT, raw, SKILL_LEVEL_LEGENDARY);
    expect(character.snapshotState().waitingPractice[WAIT]).toBeUndefined();
  });

  it('does not unlock a queued recipe until its level converts', () => {
    const { character } = fixture();
    character.awardPractice(WAIT, 1000);
    expect(character.knownRecipes.has('fixture_recipe')).toBe(false);
    character.convertSleepingRecovery(state(50), state(0));
    expect(character.knownRecipes.has('fixture_recipe')).toBe(false);
    character.convertSleepingRecovery(state(50), state(0));
    expect(character.knownRecipes.has('fixture_recipe')).toBe(true);
  });

  it('starvation cannot be bypassed by an additive gain modifier and retains the queue', () => {
    const { character } = fixture([{ source: 'fixture', effect: 'practice.gain', add: 10 }]);
    character.awardPractice(WAIT, 1000);
    const before = character.snapshotState();
    character.convertSleepingRecovery(state(100, 0), state(0, 0));
    expect(character.snapshotState()).toEqual(before);
  });

  it('integrates changing food and water conditions independently of step partition', () => {
    const once = fixture([{ source: 'fixture', effect: 'practice.gain', add: 0.4 }]);
    const split = fixture([{ source: 'fixture', effect: 'practice.gain', add: 0.4 }]);
    once.character.awardPractice(WAIT, 1000);
    split.character.awardPractice(WAIT, 1000);
    once.character.convertSleepingRecovery(state(160), state(0, 20, 40));
    for (let part = 0; part < 16; part += 1) {
      split.character.convertSleepingRecovery(
        state(160 - part * 10, 100 - part * 5, 100 - part * 3.75),
        state(150 - part * 10, 95 - part * 5, 96.25 - part * 3.75),
      );
    }
    expect(progress(once.character, once.registry)).toBeCloseTo(progress(split.character, split.registry), 8);
    expect(once.character.snapshotState().waitingPractice[WAIT]![0]!.amount).toBeCloseTo(
      split.character.snapshotState().waitingPractice[WAIT]![0]!.amount,
      7,
    );
  });

  it('consumes lowest eligible tiers first and drops their excess at the tier ceiling', () => {
    const { character, registry } = fixture();
    character.awardPractice(WAIT, 1000, 1);
    character.awardPractice(WAIT, 100, 3);
    character.convertSleepingRecovery(state(150), state(0));
    expect(progress(character, registry)).toBeCloseTo(1.5, 9);
    expect(character.snapshotState().waitingPractice[WAIT]?.map((row) => row.tier)).toEqual([3]);
    expect(character.snapshotState().waitingPractice[WAIT]![0]!.amount).toBeCloseTo(90, 9);
  });

  it('refuses a saved character missing waiting practice with a named error', () => {
    const { character, registry } = fixture();
    const saved = structuredClone(character.snapshotState());
    Reflect.deleteProperty(saved, 'waitingPractice');
    expect(() => Character.restoreState(registry, saved)).toThrow('Missing saved waiting practice');
  });

  it('restores raw tiers and rejects unknown skills, ineligible tiers, duplicates and invalid amounts', () => {
    const { character, registry } = fixture();
    character.awardPractice(WAIT, 100, 2);
    const saved = character.snapshotState();
    expect(Character.restoreState(registry, saved).snapshotState()).toEqual(saved);
    const invalid = [
      { unknown: [{ tier: 2, amount: 1 }] },
      { [NOW]: [{ tier: 2, amount: 1 }] },
      { [WAIT]: [{ tier: 0, amount: 1 }] },
      { [WAIT]: [{ tier: 12, amount: 1 }] },
      { [WAIT]: [{ tier: 2, amount: -1 }] },
      { [WAIT]: [{ tier: 2, amount: Number.NaN }] },
      { [WAIT]: [{ tier: 2, amount: Number.POSITIVE_INFINITY }] },
      {
        [WAIT]: [
          { tier: 2, amount: 1 },
          { tier: 2, amount: 1 },
        ],
      },
    ];
    for (const waitingPractice of invalid) {
      expect(() => Character.restoreState(registry, { ...saved, waitingPractice })).toThrow(WAITING_ERROR);
    }
    character.awardPractice(WAIT, Number.MAX_VALUE, 2);
    const before = character.snapshotState();
    expect(() => character.awardPractice(WAIT, Number.MAX_VALUE, 2)).toThrow(OVERFLOW_ERROR);
    expect(character.snapshotState()).toEqual(before);
  });
});

it('earns exertion training only for the food cost actually paid, including crossing empty', () => {
  const costs = { calories: 2, hydration: 1, fatigue: 0.5 };
  const earn = (food: number, spends: number[]): number => {
    const needs = state(0, food);
    return spends.reduce((total, paid) => total + paid * applyExertion(needs, paid, costs), 0);
  };
  expect(earn(100, [10])).toBe(10);
  expect(earn(10, [10])).toBe(5);
  expect(earn(0, [10])).toBe(0);
  expect(earn(10, [10])).toBe(earn(10, [2, 2, 2, 2, 2]));
  expect(applyExertion(state(0, 0), 10, { ...costs, calories: 0 })).toBe(1);
});
