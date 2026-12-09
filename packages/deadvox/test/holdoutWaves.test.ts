// BR's rulings on Holdout's wave pacing (`docs/holdout.md`, "Waves and attention") hold for any tuning, so these cases
// check them on Holdout's own director: on every wave a few seeds compose, or on its arrival windows, never on which
// waves a seed happens to compose.
import { type Registry, requireDayCycle } from '@skelly/engine/content';
import type { EventRuleDef } from '@skelly/engine/internal/core/schema/scenarios.ts';
import { gameHours } from '@skelly/engine/internal/core/time.ts';
import { composeWaves } from '@skelly/engine/internal/core/waveDirector.ts';
import { selectBundledMods } from '@skelly/engine/packs';
import { dayPhaseAt } from '@skelly/engine/sim';
import { expect, it } from 'vitest';
import { productModIntake } from '../src/product/mods.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';

const SEEDS = [1, 2, 3, 5];
const DAY = 24;
const DAY_SECONDS = gameHours(DAY);

const holdout = (mod: string) => {
  const selected = withReusedBuilds(() => selectBundledMods(productModIntake, [mod]));
  const { registry } = selected.content;
  const scenario = registry.scenarios.get('holdout')!;
  if (scenario.kind !== 'composedSite' || !scenario.waves || scenario.hordeCountBudget === undefined) {
    throw new Error('Holdout is a composed site with a wave director');
  }
  const { waves, hordeCountBudget } = scenario;
  const anchors = Object.fromEntries(waves.edges.map((edge, index) => [edge, [index, 0, 0] as const]));
  const compose = (seed: number): EventRuleDef[] =>
    composeWaves({ seed, scenarioId: scenario.id, waves, anchors, hordeCountBudget });
  return { issues: selected.issues, registry, waves, compose };
};

const beatOf = (rule: EventRuleDef) => rule.id.split(':')[1];
const slotOf = (rule: EventRuleDef) => Number(rule.id.split(':')[2]);
const STEP = gameHours(0.05);

/** Day phases by time since Holdout's run started, which begins at its start row's time of day. */
const runClock = (registry: Registry) => {
  const cycle = requireDayCycle(registry);
  const startOfDay = registry.starts.get('holdout')!.startTimeGameTimeOfDay!;
  const phase = (sinceStart: number) => dayPhaseAt(cycle, startOfDay + sinceStart).phase;
  /** When a wave due at `due` and held to night is released. */
  const nightRelease = (due: number) => {
    let released = due;
    while (phase(released) !== 'night') {
      released += STEP;
    }
    return released;
  };
  const timeOfDay = (sinceStart: number) => (((startOfDay + sinceStart) % DAY_SECONDS) + DAY_SECONDS) % DAY_SECONDS;
  return { phase, nightRelease, timeOfDay };
};

it('holds every Holdout wave to night for the first five days and no wave after', () => {
  const { issues, compose } = holdout('skelly.deadvox.scenario.holdout.play');
  expect(issues).toEqual([]);
  const deadline = gameHours(5 * DAY);
  const rules = SEEDS.flatMap(compose);
  expect(rules.some((rule) => rule.trigger.afterGameHours < deadline)).toBe(true);
  expect(rules.some((rule) => rule.trigger.afterGameHours >= deadline)).toBe(true);
  for (const rule of rules) {
    expect(rule.conditions).toEqual(
      rule.trigger.afterGameHours < deadline ? [{ kind: 'dayPhase', phases: ['night'] }] : [],
    );
  }
});

it('brings Holdout’s first probe on the first night and no big wave before three days', () => {
  const { issues, registry, compose } = holdout('skelly.deadvox.scenario.holdout.play');
  expect(issues).toEqual([]);
  const { phase, nightRelease } = runClock(registry);
  let firstNightEnd = nightRelease(0);
  while (phase(firstNightEnd) === 'night') {
    firstNightEnd += STEP;
  }
  for (const seed of SEEDS) {
    const rules = compose(seed);
    const [first] = rules;
    expect(beatOf(first!)).toBe('probe');
    expect(nightRelease(first!.trigger.afterGameHours)).toBeLessThan(firstNightEnd);
    const big = rules.filter((candidate) => beatOf(candidate) === 'big');
    expect(big.length).toBeGreaterThan(0);
    for (const rule of big) {
      expect(rule.trigger.afterGameHours).toBeGreaterThanOrEqual(gameHours(3 * DAY));
    }
  }
});

it('releases every Holdout wave inside its own slot, so none skips or doubles into a neighbouring one', () => {
  const { issues, registry, waves, compose } = holdout('skelly.deadvox.scenario.holdout.play');
  expect(issues).toEqual([]);
  const { nightRelease } = runClock(registry);
  for (const rule of SEEDS.flatMap(compose)) {
    const released =
      rule.conditions.length > 0 ? nightRelease(rule.trigger.afterGameHours) : rule.trigger.afterGameHours;
    expect(released).toBeGreaterThanOrEqual(slotOf(rule) * waves.slotGameHours);
    expect(released).toBeLessThan((slotOf(rule) + 1) * waves.slotGameHours);
  }
});

it('lets Holdout waves after the night hold be due in the small hours as well as by day', () => {
  // The director spreads due times over a beat's whole window (`test/waveDirector.test.ts`, "spreads un-held waves’ due
  // times over their whole arrival window"), so the window itself must reach both; its closing instant alone never
  // counts, as a window ending at midnight reaches no small hour.
  const { issues, registry, waves } = holdout('skelly.deadvox.scenario.holdout.play');
  expect(issues).toEqual([]);
  const { phase, timeOfDay } = runClock(registry);
  for (const beat of waves.beats) {
    const slotStart =
      Math.max(beat.firstSlot, Math.ceil((beat.phasesUntilGameHours ?? 0) / waves.slotGameHours)) * waves.slotGameHours;
    const dues: number[] = [];
    for (let after: number = beat.within.fromGameHours; after < beat.within.toGameHours; after += STEP) {
      dues.push(slotStart + after);
    }
    expect(dues.some((due) => phase(due) === 'night' && timeOfDay(due) < DAY_SECONDS / 2)).toBe(true);
    expect(dues.some((due) => phase(due) === 'day')).toBe(true);
  }
});

it('brings the Holdout debug look’s first wave within a minute of real time, whatever the time of day', () => {
  const { issues, registry, compose } = holdout('skelly.deadvox.scenario.holdout.debug');
  expect(issues).toEqual([]);
  const minute = 60 * requireDayCycle(registry).clockRatio;
  for (const seed of SEEDS) {
    const [first] = compose(seed);
    expect(first!.trigger.afterGameHours).toBeLessThanOrEqual(minute);
    expect(first!.conditions).toEqual([]);
  }
});
