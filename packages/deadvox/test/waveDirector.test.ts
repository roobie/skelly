// The wave director is expanded from the seed on every load, so a save replays only if the same seed and content
// always compose the same rules; these cases keep that and the director's bounds without pinning any seeded value.
import type { EventRuleDef, WavesDef } from '@skelly/engine/internal/core/schema/scenarios.ts';
import { gameHours } from '@skelly/engine/internal/core/time.ts';
import { composeWaves } from '@skelly/engine/internal/core/waveDirector.ts';
import { describe, expect, it } from 'vitest';

const ANCHORS = { east: [40, 1, 0], west: [-40, 1, 0], north: [0, 1, 40] } as const;
const BUDGET = 12;
const SEEDS = [1, 2, 3, 5, 8, 13, 21, 34];
const DAY = 24;

/** Fixture tuning only: a probe most slots, a big wave every few, and a late, scarce heavy kind. */
const director = (change: Partial<WavesDef> = {}): WavesDef => ({
  edges: ['east', 'west', 'north'],
  horizonGameHours: gameHours(30 * DAY),
  slotGameHours: gameHours(DAY),
  threat: [
    { atGameHours: gameHours(0), threat: 10 },
    { atGameHours: gameHours(20 * DAY), threat: 40 },
  ],
  beats: [
    {
      id: 'big',
      firstSlot: 2,
      gaps: [
        { slots: 3, weight: 1 },
        { slots: 4, weight: 1 },
      ],
      share: [0.6, 0.9],
      within: { fromGameHours: gameHours(14), toGameHours: gameHours(20) },
      phases: ['night'],
    },
    {
      id: 'probe',
      firstSlot: 0,
      gaps: [
        { slots: 1, weight: 3 },
        { slots: 2, weight: 1 },
      ],
      share: [0.1, 0.3],
      within: { fromGameHours: gameHours(12), toGameHours: gameHours(22) },
    },
  ],
  roster: [
    { actor: 'fixture_walker', cost: 1, unlockGameHours: gameHours(0) },
    { actor: 'fixture_runner', cost: 2, unlockGameHours: gameHours(3 * DAY) },
    { actor: 'fixture_brute', cost: 4, unlockGameHours: gameHours(8 * DAY), most: 2 },
  ],
  ...change,
});

const compose = (seed: number, waves = director()) =>
  composeWaves({ seed, scenarioId: 'fixture_site', waves, anchors: ANCHORS, hordeCountBudget: BUDGET });

const effectOf = (rule: EventRuleDef) => rule.effects[0]!;
const total = (rule: EventRuleDef) => effectOf(rule).members.reduce((sum, { count }) => sum + count, 0);

describe('wave director', () => {
  it('holds only the slots starting before a beat’s phase deadline to its phases, in its held window', () => {
    const beat = director().beats[0]!;
    const deadline = gameHours(10 * DAY);
    const heldWithin = { fromGameHours: gameHours(1), toGameHours: gameHours(2) };
    const waves = director({ beats: [{ ...beat, phasesUntilGameHours: deadline, heldWithin }] });
    const rules = SEEDS.flatMap((seed) => compose(seed, waves));
    const slotStart = (rule: EventRuleDef) => Number(rule.id.split(':')[2]) * waves.slotGameHours;
    const held = rules.filter((rule) => slotStart(rule) < deadline);
    expect(held.length).toBeGreaterThan(0);
    expect(held.length).toBeLessThan(rules.length);
    for (const rule of rules) {
      const [from, to] =
        slotStart(rule) < deadline
          ? [heldWithin.fromGameHours, heldWithin.toGameHours]
          : [beat.within.fromGameHours, beat.within.toGameHours];
      expect(rule.conditions).toEqual(slotStart(rule) < deadline ? [{ kind: 'dayPhase', phases: beat.phases }] : []);
      expect(rule.trigger.afterGameHours - slotStart(rule)).toBeGreaterThanOrEqual(from);
      expect(rule.trigger.afterGameHours - slotStart(rule)).toBeLessThanOrEqual(to);
    }
  });

  it('composes the same waves from the same seed', () => {
    for (const seed of SEEDS) {
      expect(compose(seed)).toEqual(compose(seed));
    }
    expect(new Set(SEEDS.map((seed) => JSON.stringify(compose(seed)))).size).toBeGreaterThan(1);
  });

  it('keeps arrival times and edges when roster costs or the threat curve change', () => {
    const base = director();
    // Every slot still affords its cheapest kind, so both tunings compose the same slots.
    const retuned = director({
      threat: base.threat.map((knot) => ({ ...knot, threat: knot.threat * 2 })),
      roster: base.roster.map((row) => ({ ...row, cost: row.cost * 1.5 })),
    });
    let membersMoved = false;
    for (const seed of SEEDS) {
      const before = compose(seed, base);
      const after = compose(seed, retuned);
      expect(after.map(({ id }) => id)).toEqual(before.map(({ id }) => id));
      before.forEach((rule, index) => {
        const other = after[index]!;
        expect(other.trigger).toEqual(rule.trigger);
        expect(effectOf(other).at).toEqual(effectOf(rule).at);
        membersMoved ||= JSON.stringify(effectOf(other).members) !== JSON.stringify(effectOf(rule).members);
      });
    }
    expect(membersMoved).toBe(true);
  });

  it('never releases more than the horde count budget, an actor before its unlock, or more than a row’s most', () => {
    const waves = director({ threat: [{ atGameHours: gameHours(0), threat: 50 * BUDGET }] });
    const rows = new Map(waves.roster.map((row) => [row.actor, row]));
    const rules = SEEDS.flatMap((seed) => compose(seed, waves));
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) {
      expect(total(rule)).toBeLessThanOrEqual(BUDGET);
      for (const { actor, count } of effectOf(rule).members) {
        const row = rows.get(actor)!;
        expect(row.unlockGameHours).toBeLessThanOrEqual(rule.trigger.afterGameHours);
        expect(count).toBeLessThanOrEqual(row.most ?? BUDGET);
      }
    }
    expect(rules.some((rule) => total(rule) === BUDGET)).toBe(true);
  });

  it('spreads un-held waves’ due times over their whole arrival window', () => {
    // Every un-held slot of every seed is a uniform draw, so all of them missing a quarter of the window is negligible.
    const waves = director();
    const probe = waves.beats.find(({ id }) => id === 'probe')!;
    const { fromGameHours: from, toGameHours: to } = probe.within;
    const quarter = (to - from) / 4;
    const offsets = SEEDS.flatMap((seed) => compose(seed, waves))
      .filter((rule) => rule.conditions.length === 0)
      .map((rule) => rule.trigger.afterGameHours - Number(rule.id.split(':')[2]) * waves.slotGameHours);
    expect(offsets.some((offset) => offset < from + quarter)).toBe(true);
    expect(offsets.some((offset) => offset > to - quarter)).toBe(true);
  });

  it('gives a slot two beats land in to the beat authored first', () => {
    const [big, probe] = director().beats;
    // Both beats land in every slot, so every slot is contested.
    const everySlot = { firstSlot: 0, gaps: [{ slots: 1, weight: 1 }] };
    const beats = [
      { ...big!, ...everySlot },
      { ...probe!, ...everySlot },
    ];
    for (const order of [beats, [...beats].reverse()]) {
      const rules = compose(SEEDS[0]!, director({ beats: order }));
      expect(rules.length).toBeGreaterThan(0);
      expect(rules.every(({ id }) => id.startsWith(`wave:${order[0]!.id}:`))).toBe(true);
    }
  });

  it('fields a kind in every wave due after its unlock and in none before, whatever the seed', () => {
    // Once the capped walker is drawn the brute is the only kind open, and every wave affords both.
    const unlock = gameHours(8 * DAY);
    const waves = director({
      threat: [{ atGameHours: gameHours(0), threat: 20 }],
      roster: [
        { actor: 'fixture_walker', cost: 1, unlockGameHours: gameHours(0), most: 1 },
        { actor: 'fixture_brute', cost: 1, unlockGameHours: unlock },
      ],
    });
    const rules = SEEDS.flatMap((seed) => compose(seed, waves));
    const fieldsBrute = (rule: EventRuleDef) => effectOf(rule).members.some(({ actor }) => actor === 'fixture_brute');
    expect(rules.some((rule) => rule.trigger.afterGameHours < unlock)).toBe(true);
    expect(rules.some((rule) => rule.trigger.afterGameHours >= unlock)).toBe(true);
    for (const rule of rules) {
      expect(fieldsBrute(rule)).toBe(rule.trigger.afterGameHours >= unlock);
    }
  });

  it('fields a kind whose cost the wave’s whole threat share just affords', () => {
    const waves = director({
      threat: [{ atGameHours: gameHours(0), threat: 4 }],
      beats: director().beats.map((beat) => ({ ...beat, share: [1, 1] as [number, number] })),
      roster: [{ actor: 'fixture_brute', cost: 4, unlockGameHours: gameHours(0) }],
    });
    const rules = SEEDS.flatMap((seed) => compose(seed, waves));
    expect(rules.length).toBeGreaterThan(0);
    for (const rule of rules) {
      expect(effectOf(rule).members).toEqual([{ actor: 'fixture_brute', count: 1 }]);
    }
  });
});
