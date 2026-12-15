// Needs change per game hour; resource pools own exertion amounts.
// `stepNeeds` advances exactly across need thresholds so catch-up and compressed
// time land where ticking every second would. Health belongs to Body.

import type { CoreMessageKey } from './coreText.ts';

export interface Needs {
  /** 100 is full. */
  calories: number;
  /** 100 is fully hydrated. */
  hydration: number;
  /** Sleep debt: 0 is rested, 100 is what a normal sleep clears, and it has no upper cap. */
  fatigue: number;
}

export type Need = 'calories' | 'hydration' | 'fatigue';

const NEEDS: readonly Need[] = ['calories', 'hydration', 'fatigue'];

/** Awake or asleep: each has its own fatigue ceiling for recovery in body content. */
export type RecoveryState = 'awake' | 'asleep';

/** Crossing one makes a need critical: it interrupts a long action and wears stamina recovery. */
export interface CriticalRule {
  readonly need: Need;
  readonly below?: number | undefined;
  readonly above?: number | undefined;
  readonly message: string;
}

/** 100% calories is this many kilocalories, and 100% hydration this many millilitres. */
export interface NourishmentScale {
  readonly kcal: number;
  readonly ml: number;
}

export const clamp = (v: number): number => Math.min(100, Math.max(0, v));

/** Fatigue is sleep debt and only has a floor; the other needs run from 0 to 100. */
const bound = (need: Need, v: number): number => (need === 'fatigue' ? Math.max(0, v) : clamp(v));

const isCritical = (needs: Needs, rule: CriticalRule): boolean =>
  (rule.below !== undefined && needs[rule.need] < rule.below) ||
  (rule.above !== undefined && needs[rule.need] > rule.above);

type NeedsFloor = Readonly<{ calories: number; hydration: number }>;

/** Health lost per game hour at the empty end of calories and of hydration; both add up. */
type HealthLoss = Readonly<{ starving: number; dehydrated: number }>;

/** Recovery per game hour while the gate is open, and the gate's limits, all from body content. */
interface Recovery {
  readonly perGameHour: number;
  readonly needsFloor: NeedsFloor;
  readonly fatigueCeiling: number;
}

/** The body as the recovery gate reads it. */
type RecoveryBody = Pick<
  HealthPool,
  'healthRecoveryPerGameHour' | 'healthRecoveryNeedsFloor' | 'healthRecoveryFatigueCeiling'
>;

/** Reads the gate's rate and limits from the body once, for a state. */
const recoveryOf = (body: RecoveryBody, state: RecoveryState, recoveryFactor = 1): Recovery => ({
  perGameHour: body.healthRecoveryPerGameHour * recoveryFactor,
  needsFloor: body.healthRecoveryNeedsFloor,
  fatigueCeiling: body.healthRecoveryFatigueCeiling(state),
});

/** The one gate deciding whether health and regions recover now. */
const healthRecovers = (needs: Needs, { needsFloor, fatigueCeiling }: Recovery): boolean =>
  needs.calories >= needsFloor.calories && needs.hydration >= needsFloor.hydration && needs.fatigue <= fatigueCeiling;

/** The recovery rate per game hour: `recovery.perGameHour` while the gate is open, else none. */
const healthRegenRate = (needs: Needs, recovery: Recovery): number =>
  healthRecovers(needs, recovery) ? recovery.perGameHour : 0;

/** Whether the needs let the body recover in this state: health and region damage come back, and wounds close by themselves. */
export const needsAllowRecovery = (needs: Needs, body: RecoveryBody, state: RecoveryState): boolean =>
  healthRegenRate(needs, recoveryOf(body, state)) > 0;

/** Health's rate per game hour for the needs and health as they are now. */
const healthRate = (needs: Needs, health: number, recovery: Recovery, loss: HealthLoss): number => {
  let rate = 0;
  if (needs.calories <= 0) {
    rate -= loss.starving;
  }
  if (needs.hydration <= 0) {
    rate -= loss.dehydrated;
  }
  if (rate < 0) {
    return rate;
  }
  return health < 100 ? healthRegenRate(needs, recovery) : 0;
};

/** What's draining health right now, for the death screen, as the core message that words it. */
export const causeOf = (needs: Needs): CoreMessageKey | undefined => {
  const thirst = needs.hydration <= 0;
  const hunger = needs.calories <= 0;
  if (thirst && hunger) {
    return 'causeThirstAndHunger';
  }
  if (thirst) {
    return 'causeThirst';
  }
  return hunger ? 'causeHunger' : undefined;
};

/** Hours until a value moving at `rate` per hour reaches `level`, if it's heading there. */
const hoursTo = (value: number, rate: number, level: number): number => {
  const h = (level - value) / rate;
  return rate !== 0 && h > 1e-12 ? h : Number.POSITIVE_INFINITY;
};

type Level = readonly [Need, number];

/** The levels where a rate changes: a need emptying, or a limit of the recovery gate. */
const levelsFor = ({ needsFloor, fatigueCeiling }: Recovery): readonly Level[] => [
  ['calories', 0],
  ['calories', needsFloor.calories],
  ['hydration', 0],
  ['hydration', needsFloor.hydration],
  ['fatigue', fatigueCeiling],
  ['fatigue', 0],
];

/** Hours until a need reaches the next level. */
const nextLevel = (needs: Needs, rates: Readonly<Record<Need, number>>, levels: readonly Level[]): number =>
  Math.min(...levels.map(([need, level]) => hoursTo(needs[need], rates[need], level)));

/** Puts a value that has just reached a level exactly on it, so rounding can't carry it past unnoticed. */
const snap = (needs: Needs, levels: readonly Level[]): void => {
  for (const [need, level] of levels) {
    if (Math.abs(needs[need] - level) < 1e-9) {
      needs[need] = level;
    }
  }
};

/**
 * Health's rate over the stretch that starts now: judged a moment ahead, so a need
 * sitting exactly on a threshold counts as the side it's heading to.
 */
const segmentRates = (
  needs: Needs,
  health: number,
  rates: Readonly<Record<Need, number>>,
  { recovery, loss }: { recovery: Recovery; loss: HealthLoss },
): { health: number; regionRecovery: number } => {
  const ahead = { ...needs };
  for (const need of NEEDS) {
    ahead[need] = bound(need, needs[need] + rates[need] * 1e-6);
  }
  return { health: healthRate(ahead, health, recovery, loss), regionRecovery: healthRegenRate(ahead, recovery) };
};

/** The body as the needs step uses it. */
export interface HealthPool {
  readonly health: number;
  readonly fatigueRisePerGameHour: number;
  /** Calories and hydration lost per game hour. */
  readonly needDrainPerGameHour: Readonly<{ calories: number; hydration: number }>;
  readonly healthLossPerGameHour: HealthLoss;
  readonly criticalNeeds: readonly CriticalRule[];
  readonly badlyHurt: Readonly<{ below: number; message: string }>;
  readonly healthRecoveryPerGameHour: number;
  readonly healthRecoveryNeedsFloor: NeedsFloor;
  healthRecoveryFatigueCeiling: (state: RecoveryState) => number;
  damageHealth: (amount: number) => number;
  restoreHealth: (amount: number) => void;
  recoverRegionDamage: (ratePerGameHour: number, gameHours: number, elapsedGameHours: number) => void;
}

export interface StepNeedsOptions {
  damageImmune?: boolean;
  /** Per game hour; resting and sleeping override fatigue's. Defaults to awake. */
  rates?: Readonly<Record<Need, number>>;
  /** Multiplies health and regional recovery: sleep's factor, or 1 awake. */
  recoveryFactor?: number;
  /** Picks the body's fatigue ceiling for recovery. Defaults to awake. */
  state?: RecoveryState;
  onSleepingRecovery?: ((before: Readonly<Needs>, after: Readonly<Needs>) => void) | undefined;
  interruptRest?: ((reason: string) => void) | undefined;
}

/** The rates while awake: fatigue accrues at the body's rate. */
export const awakeRates = (
  body: Pick<HealthPool, 'fatigueRisePerGameHour' | 'needDrainPerGameHour'>,
): Readonly<Record<Need, number>> => ({
  calories: -body.needDrainPerGameHour.calories,
  hydration: -body.needDrainPerGameHour.hydration,
  fatigue: body.fatigueRisePerGameHour,
});

/**
 * Advances needs, health and eligible regional recovery by `hours` game hours, in
 * place, exactly: the step is split wherever a rate changes. Returns the messages for needs that became critical
 * during the step. `damageImmune` suppresses health loss while preserving need decay
 * and recovery. Resource amounts belong to their resource store.
 */
export const stepNeeds = (
  needs: Needs,
  body: HealthPool,
  hours: number,
  {
    damageImmune = false,
    rates = awakeRates(body),
    recoveryFactor = 1,
    state = 'awake',
    onSleepingRecovery,
    interruptRest,
  }: StepNeedsOptions = {},
): string[] => {
  const before = { ...needs };
  const beforeHealth = body.health;
  let recovery = recoveryOf(body, state, recoveryFactor);
  let levels = [
    ...levelsFor(recovery),
    ...body.criticalNeeds.flatMap((rule) => [[rule.need, rule.below ?? rule.above!] as const]),
  ];
  const interrupted = new Set<string>();
  let left = hours;
  let elapsedGameHours = 0;
  while (left > 0 && body.health > 0) {
    const segment = segmentRates(needs, body.health, rates, { recovery, loss: body.healthLossPerGameHour });
    const healthRatePerHour = damageImmune ? Math.max(0, segment.health) : segment.health;
    const h = Math.min(
      left,
      nextLevel(needs, rates, levels),
      hoursTo(body.health, healthRatePerHour, 0),
      hoursTo(body.health, healthRatePerHour, 100),
      hoursTo(body.health, healthRatePerHour, body.badlyHurt.below),
    );
    const segmentBefore = { ...needs };
    const segmentHealthBefore = body.health;
    for (const need of NEEDS) {
      needs[need] = bound(need, needs[need] + rates[need] * h);
    }
    applySegmentHealth(healthRatePerHour, h, segment);
    snap(needs, levels);
    reportSleepingRecovery(segmentBefore);
    elapsedGameHours += h;
    left -= h;
    if (interruptRest) {
      const crossed = crossedCriticalNeed(segmentBefore, segmentHealthBefore);
      if (crossed) {
        interrupted.add(crossed);
        interruptRest(crossed);
        rates = awakeRates(body);
        state = 'awake';
        recovery = recoveryOf(body, state);
        levels = [...levelsFor(recovery)];
        interruptRest = undefined;
      }
    }
  }
  const messages = body.criticalNeeds
    .filter((rule) => !isCritical(before, rule) && isCritical(needs, rule))
    .map((rule) => rule.message);
  messages.push(...[...interrupted].filter((notice) => !messages.includes(notice)));
  const { below, message } = body.badlyHurt;
  if (beforeHealth >= below && body.health < below) {
    messages.push(message);
  }
  return messages;

  function reportSleepingRecovery(segmentBefore: Needs): void {
    if (state === 'asleep' && segmentBefore.fatigue > needs.fatigue) {
      onSleepingRecovery?.(segmentBefore, { ...needs });
    }
  }

  function applySegmentHealth(
    healthRatePerHour: number,
    h: number,
    segment: { health: number; regionRecovery: number },
  ) {
    const healthChange = healthRatePerHour * h;
    if (segment.regionRecovery > 0) {
      body.recoverRegionDamage(segment.regionRecovery, h, elapsedGameHours);
    }
    if (healthChange < 0) {
      body.damageHealth(-healthChange);
    } else {
      body.restoreHealth(healthChange);
    }
  }

  function crossedCriticalNeed(segmentBefore: Needs, healthBefore: number): string | undefined {
    const ahead = { ...needs };
    for (const need of NEEDS) {
      ahead[need] = bound(need, needs[need] + rates[need] * 1e-6);
    }
    const crossed = body.criticalNeeds.find((rule) => !isCritical(segmentBefore, rule) && isCritical(ahead, rule));
    if (crossed) {
      return crossed.message;
    }
    if (healthBefore > body.badlyHurt.below && body.health <= body.badlyHurt.below) {
      return body.badlyHurt.message;
    }
    return undefined;
  }
};

/** Stamina recovers slower while any need is critical. */
export const anyCriticalNeed = (needs: Needs, critical: readonly CriticalRule[]): boolean =>
  critical.some((rule) => isCritical(needs, rule));

/** Charges exertion only for the actual debit, regardless of which action requested it. */
export const applyExertion = (needs: Needs, paid: number, costs: Readonly<Record<Need, number>>): number => {
  const foodCost = paid * costs.calories;
  const foodShare = foodCost > 0 ? Math.min(1, needs.calories / foodCost) : 1;
  needs.calories = bound('calories', needs.calories - foodCost);
  needs.hydration = bound('hydration', needs.hydration - paid * costs.hydration);
  needs.fatigue = bound('fatigue', needs.fatigue + paid * costs.fatigue);
  return foodShare;
};

/** What eating or drinking something gives, in percent. */
const nourishment = (
  food: { calories: number; water: number },
  full: NourishmentScale,
): { calories: number; hydration: number } => ({
  calories: (food.calories / full.kcal) * 100,
  hydration: (food.water / full.ml) * 100,
});

/** Eats or drinks something that isn't rotten, in place. */
export const consume = (needs: Needs, food: { calories: number; water: number }, full: NourishmentScale): void => {
  const gain = nourishment(food, full);
  needs.calories = clamp(needs.calories + gain.calories);
  needs.hydration = clamp(needs.hydration + gain.hydration);
};
