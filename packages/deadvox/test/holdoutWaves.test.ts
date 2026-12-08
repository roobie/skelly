// BR's rulings on Holdout's wave pacing (`docs/holdout.md`, "Waves and attention") hold for any tuning, so these cases
// compose Holdout's own director on a few seeds and check the rulings, not the seeded schedule they produce.
import { requireDayCycle } from '@skelly/engine/content';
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

const holdout = (mod: string) => {
  const selected = withReusedBuilds(() => selectBundledMods(productModIntake, [mod]));
  expect(selected.issues).toEqual([]);
  const { registry } = selected.content;
  const scenario = registry.scenarios.get('holdout')!;
  if (scenario.kind !== 'composedSite' || !scenario.waves || scenario.hordeCountBudget === undefined) {
    throw new Error('Holdout is a composed site with a wave director');
  }
  const { waves, hordeCountBudget } = scenario;
  const anchors = Object.fromEntries(waves.edges.map((edge, index) => [edge, [index, 0, 0] as const]));
  const compose = (seed: number): EventRuleDef[] =>
    composeWaves({ seed, scenarioId: scenario.id, waves, anchors, hordeCountBudget });
  return { registry, waves, compose };
};

const beatOf = (rule: EventRuleDef) => rule.id.split(':')[1];

it('holds every Holdout wave to night for the first five days and no wave after', () => {
  const { compose } = holdout('skelly.deadvox.scenario.holdout');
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
  const { registry, compose } = holdout('skelly.deadvox.scenario.holdout');
  const cycle = requireDayCycle(registry);
  const startOfDay = registry.starts.get('holdout')!.startTimeGameTimeOfDay!;
  const phase = (sinceStart: number) => dayPhaseAt(cycle, startOfDay + sinceStart).phase;
  const step = gameHours(0.05);
  let nightfall = 0;
  while (phase(nightfall) !== 'night') {
    nightfall += step;
  }
  let firstNightEnd = nightfall;
  while (phase(firstNightEnd) === 'night') {
    firstNightEnd += step;
  }
  for (const seed of SEEDS) {
    const rules = compose(seed);
    const [first] = rules;
    expect(beatOf(first!)).toBe('probe');
    let released = first!.trigger.afterGameHours;
    while (phase(released) !== 'night') {
      released += step;
    }
    expect(released).toBeLessThan(firstNightEnd);
    for (const rule of rules.filter((candidate) => beatOf(candidate) === 'big')) {
      expect(rule.trigger.afterGameHours).toBeGreaterThanOrEqual(gameHours(3 * DAY));
    }
  }
});

it('fields every Holdout roster kind in some wave', () => {
  const { waves, compose } = holdout('skelly.deadvox.scenario.holdout');
  const fielded = new Set(
    SEEDS.flatMap(compose).flatMap((rule) => rule.effects.flatMap(({ members }) => members.map(({ actor }) => actor))),
  );
  expect([...fielded].sort()).toEqual(waves.roster.map(({ actor }) => actor).sort());
});

it('brings the Holdout debug look’s first wave within a minute of real time, whatever the time of day', () => {
  const { registry, compose } = holdout('skelly.deadvox.scenario.holdout.debug');
  const minute = 60 * requireDayCycle(registry).clockRatio;
  for (const seed of SEEDS) {
    const [first] = compose(seed);
    expect(first!.trigger.afterGameHours).toBeLessThanOrEqual(minute);
    expect(first!.conditions).toEqual([]);
  }
});
