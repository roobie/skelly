import { describe, expect, it } from 'vitest';
import { Character } from '../src/core/character.ts';
import { buildRegistry } from '../src/core/content.ts';
import { type Modifier, modified } from '../src/core/modifiers.ts';
import { anyCriticalNeed, applyExertion, type Needs } from '../src/core/needs.ts';
import { ResourcePools } from '../src/core/resourcePools.ts';
import { gameSeconds, simSeconds } from '../src/core/time.ts';

const POOL = 'fixture_exertion';
const MANA = 'fixture_mana';
const feeds = [
  {
    input: 'anyCriticalNeed',
    curve: [
      { at: 0, factor: 1 },
      { at: 1, factor: 0.4 },
    ],
  },
];
const built = buildRegistry([
  {
    source: 'fixture.json',
    data: {
      pools: [
        {
          id: POOL,
          name: 'Fixture exertion',
          maximum: 20,
          recovery: { clock: 'sim', perSimSecond: 4 },
          depletionDelaySimSeconds: 2,
          conditions: { recovery: feeds },
        },
        { id: MANA, name: 'Fixture mana', maximum: 20, recovery: { clock: 'game', perGameHour: 3600 } },
      ],
    },
  },
]);
if (built.issues.length > 0) {
  throw new Error(JSON.stringify(built.issues));
}
const fresh = (modifiers: Modifier[] = []) => {
  const actor = new Character(built.registry, { modifierSource: () => modifiers });
  actor.initializeMagic({ abilities: [], pools: [{ pool: POOL }, { pool: MANA }] });
  return actor;
};
const inputs = { calories: 80, hydration: 70, fatigue: 20, anyCriticalNeed: 0 };
const recover = (
  actor: Character,
  sim: number,
  game = sim,
  { eligible, critical = 0 }: { eligible?: (pool: string) => boolean; critical?: number } = {},
) => actor.resources.recover(gameSeconds(game), simSeconds(sim), eligible, { ...inputs, anyCriticalNeed: critical });

describe('actor resource store', () => {
  it('refuses full costs atomically and reports bounded partial payment', () => {
    const actor = fresh();
    const paidEvents: number[] = [];
    actor.resources.onDebit(POOL, (paid) => paidEvents.push(paid));
    const before = actor.snapshotState();
    expect(actor.resources.debit(POOL, 21)).toBe(0);
    expect(actor.snapshotState()).toEqual(before);
    expect(actor.resources.debit(POOL, 21, 'partial')).toBe(20);
    expect(actor.poolAmount(POOL)).toBe(0);
    expect(actor.resources.debit(POOL, 1, 'partial')).toBe(0);
    expect(paidEvents).toEqual([20]);
  });

  it('starts depletion delay only on positive to empty, never on a zero retry', () => {
    const actor = fresh();
    actor.resources.debit(POOL, 20);
    recover(actor, 1);
    expect(actor.resources.delay(POOL)).toBe(1);
    actor.resources.debit(POOL, 1, 'partial');
    expect(actor.resources.delay(POOL)).toBe(1);
    recover(actor, 1.5);
    expect(actor.resources.delay(POOL)).toBe(0);
    expect(actor.poolAmount(POOL)).toBe(2);
  });

  it('long recovery and split recovery agree across delay and mixed clocks', () => {
    const a = fresh();
    const b = fresh();
    for (const actor of [a, b]) {
      actor.resources.debit(POOL, 20);
      actor.resources.debit(MANA, 20);
    }
    recover(a, 3, 9);
    for (let i = 0; i < 12; i++) {
      recover(b, 0.25, 0.75);
    }
    expect(a.snapshotState()).toEqual(b.snapshotState());
    expect(a.poolAmount(POOL)).toBe(4);
    expect(a.poolAmount(MANA)).toBe(9);
  });

  it('active exertion pauses only its pool and depletion delay', () => {
    const actor = fresh();
    actor.resources.debit(POOL, 20);
    actor.resources.debit(MANA, 20);
    recover(actor, 3, 6, { eligible: (pool) => pool !== POOL });
    expect(actor.resources.delay(POOL)).toBe(2);
    expect(actor.poolAmount(POOL)).toBe(0);
    expect(actor.poolAmount(MANA)).toBe(6);
  });

  it('maximum changes retain excess rather than spending or refilling it', () => {
    const modifiers: Modifier[] = [];
    const actor = fresh(modifiers);
    const paidEvents: number[] = [];
    actor.resources.onDebit(POOL, (paid) => paidEvents.push(paid));
    modifiers.push({ source: 'fixture', effect: 'pool.maximum', multiply: 0.5 });
    expect(actor.poolMaximum(POOL)).toBe(10);
    expect(actor.poolAmount(POOL)).toBe(20);
    recover(actor, 1);
    expect(actor.poolAmount(POOL)).toBe(16);
    modifiers.length = 0;
    expect(actor.poolAmount(POOL)).toBe(16);
    expect(paidEvents).toEqual([]);
  });

  it('restores amount and delay without refilling and isolates two actors', () => {
    const a = fresh();
    a.resources.debit(POOL, 20);
    recover(a, 0.75);
    const b = Character.restoreState(built.registry, a.snapshotState());
    expect(b.snapshotState()).toEqual(a.snapshotState());
    recover(a, 1.5);
    expect(b.poolAmount(POOL)).toBe(0);
    recover(b, 1.5);
    expect(b.snapshotState()).toEqual(a.snapshotState());
    expect(() => b.initializeMagic({ abilities: [], pools: [{ pool: POOL }] })).toThrow();
  });

  it('applies any-critical wear once and scopes it to its consumer', () => {
    const rules = [
      { need: 'calories' as const, below: 10, message: 'Fixture' },
      { need: 'hydration' as const, below: 10, message: 'Fixture' },
      { need: 'fatigue' as const, above: 10, message: 'Fixture' },
    ];
    const critical: Needs = { calories: 0, hydration: 0, fatigue: 20 };
    expect(anyCriticalNeed(critical, rules)).toBe(true);
    const actor = fresh();
    actor.resources.debit(POOL, 10);
    actor.resources.debit(MANA, 10);
    recover(actor, 1, 1, { critical: Number(anyCriticalNeed(critical, rules)) });
    expect(actor.poolAmount(POOL)).toBeCloseTo(11.6);
    expect(actor.poolAmount(MANA)).toBe(11);
    expect(modified('practice.gain', 1, actor)).toBe(1);
  });

  it('metabolism charges actual paid only, including zero and bounded needs', () => {
    const actor = fresh();
    const needs: Needs = { calories: 1, hydration: 1, fatigue: 101 };
    const cost = { calories: 1, hydration: 1, fatigue: 2 };
    const paid = actor.resources.debit(POOL, 100, 'partial');
    applyExertion(needs, paid, cost);
    expect(needs).toEqual({ calories: 0, hydration: 0, fatigue: 141 });
    applyExertion(needs, actor.resources.debit(POOL, 1, 'partial'), cost);
    expect(needs.fatigue).toBe(141);
  });

  it('skill feeds raise both maximum and recovery through the shared resolver', () => {
    const original = built.registry.pools.get(POOL)!;
    const skills = {
      maximum: { inventoryManagement: { expert: 2, halfLifeLevels: 2 } },
      recovery: { inventoryManagement: { expert: 2, halfLifeLevels: 2 } },
    };
    const pools = new Map(built.registry.pools).set(POOL, { ...original, skills });
    let level = 0;
    const store = new ResourcePools({ pools }, { skillLevel: () => level });
    store.initialize([{ pool: POOL }]);
    const maximum = store.maximum(POOL)!;
    store.debit(POOL, 10);
    store.recover(gameSeconds(0), simSeconds(0.1), undefined, inputs);
    const unskilled = store.amount(POOL)!;
    store.debit(POOL, unskilled - 10);
    level = 5;
    expect(store.maximum(POOL)).toBeGreaterThan(maximum);
    expect(store.amount(POOL)).toBe(10);
    store.recover(gameSeconds(0), simSeconds(0.1), undefined, inputs);
    expect(store.amount(POOL)).toBeGreaterThan(unskilled);
  });

  it('rejects malformed condition inputs, knots and factors at content admission', () => {
    for (const feed of [
      { input: 'unknown', curve: [{ at: 0, factor: 1 }] },
      {
        input: 'calories',
        curve: [
          { at: 2, factor: 1 },
          { at: 1, factor: 0 },
        ],
      },
      { input: 'calories', curve: [{ at: 0, factor: -1 }] },
      { input: 'calories', curve: [{ at: 0, factor: Number.POSITIVE_INFINITY }] },
    ]) {
      const result = buildRegistry([
        {
          source: 'bad.json',
          data: {
            pools: [
              {
                id: 'fixture',
                name: 'Fixture',
                maximum: 10,
                recovery: { clock: 'sim', perSimSecond: 1 },
                conditions: { recovery: [feed] },
              },
            ],
          },
        },
      ]);
      expect(result.issues.length).toBeGreaterThan(0);
    }
  });

  it('rejects invalid amounts and impossible saved delay', () => {
    const actor = fresh();
    for (const amount of [-1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(() => actor.resources.debit(POOL, amount)).toThrow();
    }
    const saved = structuredClone(actor.snapshotState());
    saved.pools[POOL]!.depletionDelayRemainingSimSeconds = 1;
    expect(() => Character.restoreState(built.registry, saved)).toThrow();
  });
});
