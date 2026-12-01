import { describe, expect, it } from 'vitest';
import {
  type HealthPool,
  type Needs,
  type StaminaRules,
  spendStamina,
  stepNeeds,
  stepStamina,
} from '../src/core/needs.ts';

const rules: StaminaRules = {
  sprintPerSimSecond: 5,
  recoverPerSimSecond: 4,
  wornRecoveryFactor: 0.5,
  windedBelow: 10,
  critical: [],
  staminaRegenDelaySimSeconds: 2,
  costPerStamina: { calories: 0.03, hydration: 0.02, fatigue: 0.04 },
};
const fresh = (): Needs => ({
  calories: 80,
  hydration: 70,
  fatigue: 20,
  stamina: 100,
  staminaRegenDelayRemainingSimSeconds: 0,
});
const resting: HealthPool = {
  health: 100,
  fatigueRisePerGameHour: 3,
  needDrainPerGameHour: { calories: 2, hydration: 4 },
  healthLossPerGameHour: { starving: 1, dehydrated: 1 },
  criticalNeeds: [],
  badlyHurt: { below: 10, message: 'Fixture hurt' },
  healthRecoveryPerGameHour: 0,
  healthRecoveryNeedsFloor: { calories: 0, hydration: 0 },
  healthRecoveryFatigueCeiling: () => 100,
  damageHealth: () => {
    throw new Error('Unexpected damage');
  },
  restoreHealth: () => undefined,
  recoverRegionDamage: () => undefined,
};

describe('exertion metabolism', () => {
  it('adds nourishment cost and sleep debt beyond the same resting interval', () => {
    const idle = fresh();
    const active = fresh();
    stepStamina(active, 2, true, rules);
    stepNeeds(active, resting, 1);
    stepNeeds(idle, resting, 1);
    expect(active.calories).toBeLessThan(idle.calories);
    expect(active.hydration).toBeLessThan(idle.hydration);
    expect(active.fatigue).toBeGreaterThan(idle.fatigue);
  });

  it('resting and stamina recovery charge only resting drain', () => {
    const needs = fresh();
    const before = { ...needs };
    stepNeeds(needs, resting, 2);
    stepStamina(needs, 2, false, rules);
    expect(needs.calories).toBe(before.calories - 2 * resting.needDrainPerGameHour.calories);
    expect(needs.hydration).toBe(before.hydration - 2 * resting.needDrainPerGameHour.hydration);
    expect(needs.fatigue).toBe(before.fatigue + 2 * resting.fatigueRisePerGameHour);
  });

  it('charges only the clamped debit and nothing for empty, zero or invalid spends', () => {
    const needs = fresh();
    const before = { ...needs };
    spendStamina(needs, before.stamina * 2, rules);
    expect(needs.stamina).toBe(0);
    expect(needs.calories).toBeCloseTo(before.calories - before.stamina * rules.costPerStamina.calories);
    expect(needs.hydration).toBeCloseTo(before.hydration - before.stamina * rules.costPerStamina.hydration);
    expect(needs.fatigue).toBeCloseTo(before.fatigue + before.stamina * rules.costPerStamina.fatigue);
    const empty = { ...needs };
    spendStamina(needs, 10, rules);
    expect(needs).toEqual(empty);
    const full = fresh();
    spendStamina(full, 0, rules);
    expect(full).toEqual(before);
    expect(() => spendStamina(full, -1, rules)).toThrow('Invalid stamina spend');
    expect(full).toEqual(before);
  });

  it('honours zero authored costs and bounds nourishment without capping sleep debt', () => {
    const free = fresh();
    spendStamina(free, 10, { ...rules, costPerStamina: { calories: 0, hydration: 0, fatigue: 0 } });
    expect(free).toEqual({ ...fresh(), stamina: 90 });
    const exhausted = { ...fresh(), calories: 0.01, hydration: 0.01, fatigue: 101 };
    spendStamina(exhausted, 10, rules);
    expect(exhausted.calories).toBe(0);
    expect(exhausted.hydration).toBe(0);
    expect(exhausted.fatigue).toBeGreaterThan(101);
  });
});
