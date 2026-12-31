import { ONE_RAT, type Rational, rat } from '@skelly/engine/internal/core/exactLinear.ts';
import {
  type BalanceContext,
  DEFAULT_BALANCE_LIMITS,
  solveBalance,
} from '@skelly/engine/internal/core/reachability/balance.ts';
import {
  type BalanceDemand,
  type BalanceGoal,
  type BalanceLimits,
  emptyVesselStock,
  itemStock,
  liquidStock,
  type Operation,
  type Stock,
  stockKey,
  type Threshold,
  ZERO_INCLUSIVE,
  ZERO_STRICT,
} from '@skelly/engine/internal/core/reachability/contract.ts';
import { describe, expect, it } from 'vitest';

const int = (n: number): Rational => ({ num: BigInt(n), den: 1n });

const makeOp = (partial: Partial<Operation> & { readonly id: string }): Operation => ({
  kind: 'craft',
  origin: { section: 'recipes', id: partial.id, path: `recipes:${partial.id}` },
  source: partial.id,
  requires: [],
  consumes: [],
  mints: [],
  transitions: [],
  empties: [],
  awards: [],
  ...partial,
});

const makeContext = (opts: {
  stocks?: readonly { readonly stock: Stock; readonly bound: Rational }[];
  ops?: readonly Operation[];
  thresholds?: Readonly<Record<string, readonly Threshold[]>>;
  vesselsNeedingEmptyRow?: readonly string[];
  startingSkills?: Readonly<Record<string, number>>;
  skillThreshold?: (skill: string, level: number) => number;
  retainedPolicy?: readonly BalanceDemand[];
  limits?: BalanceLimits;
}): BalanceContext => {
  const finiteStockBounds = new Map<string, Rational>();
  const finiteStocks = new Map<string, Stock>();
  for (const { stock, bound } of opts.stocks ?? []) {
    const key = stockKey(stock);
    finiteStockBounds.set(key, bound);
    finiteStocks.set(key, stock);
  }
  const itemThresholds = new Map<string, readonly Threshold[]>();
  for (const [id, list] of Object.entries(opts.thresholds ?? {})) {
    itemThresholds.set(id, list);
  }
  return {
    admittedOps: opts.ops ?? [],
    finiteStockBounds,
    finiteStocks,
    itemThresholds,
    vesselsNeedingEmptyRow: new Set(opts.vesselsNeedingEmptyRow ?? []),
    startingSkills: opts.startingSkills ?? {},
    skillThreshold: opts.skillThreshold ?? (() => 10),
    retainedPolicy: opts.retainedPolicy,
    limits: opts.limits,
  };
};

describe('capability balance LP', () => {
  it('rejects repeated component groups competing for the sole token even on the fast path', () => {
    const token = itemStock('fx_token');
    const goal: BalanceGoal = {
      directDemands: [],
      groups: [
        { alternatives: [{ stock: token, amount: ONE_RAT }] },
        { alternatives: [{ stock: token, amount: ONE_RAT }] },
      ],
      requiredLevels: {},
    };
    const oneToken = makeContext({ stocks: [{ stock: token, bound: ONE_RAT }] });
    expect(solveBalance(oneToken, goal).kind).toBe('shortfall');
    const twoTokens = makeContext({ stocks: [{ stock: token, bound: int(2) }] });
    expect(solveBalance(twoTokens, goal)).toEqual({ kind: 'feasible' });
  });

  it('rejects cumulative skill thresholds when each level is affordable alone but not all together', () => {
    const widget = itemStock('fx_widget');
    const trainOp = makeOp({
      id: 'op_train',
      consumes: [{ alternatives: [{ stock: widget, amount: ONE_RAT }] }],
      awards: [{ skill: 'fxSkill', from: 0, tier: 3, rawAmount: 10, gain: int(10), via: 'awake' }],
    });
    const goal: BalanceGoal = { directDemands: [], groups: [], requiredLevels: { fxSkill: 2 } };
    const oneWidget = makeContext({
      stocks: [{ stock: widget, bound: ONE_RAT }],
      ops: [trainOp],
      skillThreshold: () => 10,
    });
    expect(solveBalance(oneWidget, goal).kind).toBe('shortfall');
    const twoWidgets = makeContext({
      stocks: [{ stock: widget, bound: int(2) }],
      ops: [trainOp],
      skillThreshold: () => 10,
    });
    expect(solveBalance(twoWidgets, goal)).toEqual({ kind: 'feasible' });
  });

  it('rejects shared-role conflict when one finite item is both component and training input', () => {
    const stock = itemStock('fx_part');
    const trainOp = makeOp({
      id: 'op_train_part',
      consumes: [{ alternatives: [{ stock, amount: ONE_RAT }] }],
      awards: [{ skill: 'fxSkill', from: 0, tier: 2, rawAmount: 10, gain: int(10), via: 'awake' }],
    });
    const goal: BalanceGoal = {
      directDemands: [{ stock, amount: ONE_RAT }],
      groups: [],
      requiredLevels: { fxSkill: 1 },
    };
    expect(solveBalance(makeContext({ stocks: [{ stock, bound: ONE_RAT }], ops: [trainOp] }), goal).kind).toBe(
      'shortfall',
    );
    expect(solveBalance(makeContext({ stocks: [{ stock, bound: int(2) }], ops: [trainOp] }), goal)).toEqual({
      kind: 'feasible',
    });
  });

  it('rejects multi-group alternatives when splitting still exceeds combined stock', () => {
    const a = itemStock('fx_a');
    const b = itemStock('fx_b');
    const group = {
      alternatives: [
        { stock: a, amount: ONE_RAT },
        { stock: b, amount: ONE_RAT },
      ],
    };
    const goal: BalanceGoal = { directDemands: [], groups: [group, group, group], requiredLevels: {} };
    const scarce = makeContext({
      stocks: [
        { stock: a, bound: ONE_RAT },
        { stock: b, bound: ONE_RAT },
      ],
    });
    expect(solveBalance(scarce, goal).kind).toBe('shortfall');
    const enough = makeContext({
      stocks: [
        { stock: a, bound: int(2) },
        { stock: b, bound: ONE_RAT },
      ],
    });
    expect(solveBalance(enough, goal)).toEqual({ kind: 'feasible' });
  });

  it('prevents practice awarded to skill A from funding skill B', () => {
    const opA = makeOp({
      id: 'op_skill_a',
      awards: [{ skill: 'fxSkillA', from: 0, tier: 5, rawAmount: 50, gain: int(50), via: 'awake' }],
    });
    const goal: BalanceGoal = { directDemands: [], groups: [], requiredLevels: { fxSkillB: 1 } };
    expect(solveBalance(makeContext({ ops: [opA] }), goal).kind).toBe('shortfall');
    const opB = makeOp({
      id: 'op_skill_b',
      awards: [{ skill: 'fxSkillB', from: 0, tier: 5, rawAmount: 50, gain: int(50), via: 'awake' }],
    });
    expect(solveBalance(makeContext({ ops: [opA, opB] }), goal)).toEqual({ kind: 'feasible' });
  });

  it('allows reading a book and spending it as a component, but rejects using the sole token for both book and recipe', () => {
    const token = itemStock('fx_token');
    const book = itemStock('fx_book');
    const craftBook = makeOp({
      id: 'op_craft_book',
      consumes: [{ alternatives: [{ stock: token, amount: ONE_RAT }] }],
      mints: [{ stock: book, amount: ONE_RAT }],
    });

    // Read book, then consume the book itself as component: feasible with U_book = 1.
    const readThenSpend: BalanceGoal = {
      directDemands: [{ stock: book, amount: ONE_RAT }],
      groups: [],
      requiredLevels: {},
      book: 'fx_book',
    };
    expect(solveBalance(makeContext({ stocks: [{ stock: book, bound: ONE_RAT }] }), readThenSpend)).toEqual({
      kind: 'feasible',
    });

    // Sole token makes the book, and taught recipe also needs the token: infeasible with 1 token, feasible with 2.
    const soleTokenGoal: BalanceGoal = {
      directDemands: [{ stock: token, amount: ONE_RAT }],
      groups: [],
      requiredLevels: {},
      book: 'fx_book',
    };
    const oneToken = makeContext({
      stocks: [
        { stock: token, bound: ONE_RAT },
        { stock: book, bound: int(0) },
      ],
      ops: [craftBook],
    });
    expect(solveBalance(oneToken, soleTokenGoal).kind).toBe('shortfall');
    const twoTokens = makeContext({
      stocks: [
        { stock: token, bound: int(2) },
        { stock: book, bound: int(0) },
      ],
      ops: [craftBook],
    });
    expect(solveBalance(twoTokens, soleTokenGoal)).toEqual({ kind: 'feasible' });
  });

  it('rejects consuming one filled burnable lamp as both solid component and liquid, but allows burning alone or pouring into a receiver', () => {
    const lamp = itemStock('fx_lamp');
    const emptyLamp = emptyVesselStock('fx_lamp');
    const fuel = liquidStock('fx_fuel');
    const burnOp = makeOp({
      id: 'op_burn_lamp',
      kind: 'liquidBurn',
      consumes: [{ alternatives: [{ stock: fuel, amount: int(500) }] }],
      empties: [{ vessel: 'fx_lamp', credit: ONE_RAT }],
    });
    const baseStocks = [
      { stock: lamp, bound: ONE_RAT },
      { stock: emptyLamp, bound: int(0) },
      { stock: fuel, bound: int(500) },
    ];

    // Burning empties the lamp for a solid-only goal.
    const solidOnly: BalanceGoal = {
      directDemands: [{ stock: lamp, amount: ONE_RAT, requireEmpty: true }],
      groups: [],
      requiredLevels: {},
    };
    expect(
      solveBalance(makeContext({ stocks: baseStocks, ops: [burnOp], vesselsNeedingEmptyRow: ['fx_lamp'] }), solidOnly),
    ).toEqual({ kind: 'feasible' });

    // Burning spends the liquid, so solid lamp + fuel in one goal is infeasible.
    const bothGoal: BalanceGoal = {
      directDemands: [
        { stock: lamp, amount: ONE_RAT, requireEmpty: true },
        { stock: fuel, amount: int(100) },
      ],
      groups: [],
      requiredLevels: {},
    };
    expect(
      solveBalance(makeContext({ stocks: baseStocks, ops: [burnOp], vesselsNeedingEmptyRow: ['fx_lamp'] }), bothGoal)
        .kind,
    ).toBe('shortfall');

    // Control: adding a zero-cost pour into a distinct receiver makes solid lamp + fuel feasible.
    const pourOp = makeOp({
      id: 'op_pour_lamp',
      kind: 'liquidPour',
      empties: [{ vessel: 'fx_lamp', credit: ONE_RAT }],
    });
    expect(
      solveBalance(
        makeContext({ stocks: baseStocks, ops: [burnOp, pourOp], vesselsNeedingEmptyRow: ['fx_lamp'] }),
        bothGoal,
      ),
    ).toEqual({ kind: 'feasible' });
  });

  it('enforces exact allocation on mixed item/liquid craft-draw emptying credits', () => {
    const jar = itemStock('fx_jar');
    const emptyJar = emptyVesselStock('fx_jar');
    const token = itemStock('fx_token');
    const widget = itemStock('fx_widget');
    const water = liquidStock('fx_water');

    // Craft A makes widget from 1 token (no emptying credit) OR 500 water (credits 1 empty jar).
    const craftA = makeOp({
      id: 'op_craft_a',
      consumes: [
        {
          alternatives: [
            { stock: token, amount: ONE_RAT, requireEmpty: true },
            {
              stock: water,
              amount: int(500),
              empties: [{ vessel: 'fx_jar', credit: ONE_RAT }],
            },
          ],
        },
      ],
      mints: [{ stock: widget, amount: ONE_RAT }],
    });
    const ctx = makeContext({
      stocks: [
        { stock: jar, bound: ONE_RAT },
        { stock: emptyJar, bound: int(0) },
        { stock: token, bound: ONE_RAT },
        { stock: widget, bound: int(0) },
        { stock: water, bound: int(500) },
      ],
      ops: [craftA],
      vesselsNeedingEmptyRow: ['fx_jar'],
    });

    // Goal B needs widget + empty jar + 500 water: infeasible (token gives no credit; water alt spends the water).
    const impossibleGoal: BalanceGoal = {
      directDemands: [
        { stock: widget, amount: ONE_RAT },
        { stock: jar, amount: ONE_RAT, requireEmpty: true },
        { stock: water, amount: int(500) },
      ],
      groups: [],
      requiredLevels: {},
    };
    expect(solveBalance(ctx, impossibleGoal).kind).toBe('shortfall');

    // Control: without requiring water in Goal B, Craft A's liquid alternative empties the jar cleanly.
    const controlGoal: BalanceGoal = {
      directDemands: [
        { stock: widget, amount: ONE_RAT },
        { stock: jar, amount: ONE_RAT, requireEmpty: true },
      ],
      groups: [],
      requiredLevels: {},
    };
    expect(solveBalance(ctx, controlGoal)).toEqual({ kind: 'feasible' });
  });

  it('reports reachability-internal on pivot limits, magnitude limits, and tampered primal, dual, and row-scale certificates', () => {
    const a = itemStock('fx_a');
    const b = itemStock('fx_b');
    const convert = makeOp({
      id: 'op_convert',
      consumes: [{ alternatives: [{ stock: a, amount: rat(3n, 2n) }] }],
      mints: [{ stock: b, amount: ONE_RAT }],
    });
    const feasibleCtx = (limits: BalanceLimits) =>
      makeContext({
        stocks: [
          { stock: a, bound: int(3) },
          { stock: b, bound: int(0) },
        ],
        ops: [convert],
        limits,
      });
    const shortfallCtx = (limits: BalanceLimits) =>
      makeContext({
        stocks: [
          { stock: a, bound: ONE_RAT },
          { stock: b, bound: int(0) },
        ],
        ops: [convert],
        limits,
      });
    const goal: BalanceGoal = {
      directDemands: [{ stock: b, amount: ONE_RAT }],
      groups: [],
      requiredLevels: {},
    };

    expect(
      solveBalance(feasibleCtx({ ...DEFAULT_BALANCE_LIMITS, maxPivots: 0, testSkipFastPath: true }), goal),
    ).toEqual({ kind: 'internal', reason: 'pivot-limit' });
    expect(
      solveBalance(feasibleCtx({ ...DEFAULT_BALANCE_LIMITS, maxBigIntBits: 1, testSkipFastPath: true }), {
        directDemands: [{ stock: b, amount: int(10) }],
        groups: [],
        requiredLevels: {},
      }),
    ).toEqual({ kind: 'internal', reason: 'magnitude-limit' });
    expect(
      solveBalance(feasibleCtx({ ...DEFAULT_BALANCE_LIMITS, testSkipFastPath: true, testTamper: 'primal' }), goal),
    ).toEqual({ kind: 'internal', reason: 'invalid-certificate' });
    expect(
      solveBalance(shortfallCtx({ ...DEFAULT_BALANCE_LIMITS, testSkipFastPath: true, testTamper: 'dual' }), goal),
    ).toEqual({ kind: 'internal', reason: 'invalid-certificate' });
    expect(
      solveBalance(shortfallCtx({ ...DEFAULT_BALANCE_LIMITS, testSkipFastPath: true, testTamper: 'rowScale' }), goal),
    ).toEqual({ kind: 'internal', reason: 'invalid-certificate' });
  });

  it('orders scarce stocks in descending y_s * U_s then key order and enforces retained policy demands', () => {
    const saw = itemStock('fxSaw', ZERO_STRICT);
    const sawAll = itemStock('fxSaw', ZERO_INCLUSIVE);
    const goal: BalanceGoal = {
      directDemands: [{ stock: sawAll, amount: ONE_RAT }],
      groups: [],
      requiredLevels: {},
    };
    const ctx = makeContext({
      stocks: [
        { stock: sawAll, bound: ONE_RAT },
        { stock: saw, bound: ONE_RAT },
      ],
      thresholds: { fxSaw: [ZERO_INCLUSIVE, ZERO_STRICT] },
      retainedPolicy: [{ stock: saw, amount: ONE_RAT }],
    });
    const result = solveBalance(ctx, goal);
    expect(result.kind).toBe('shortfall');
    if (result.kind === 'shortfall') {
      expect(result.scarce.length).toBeGreaterThan(0);
      expect(result.scarce[0]).toEqual(sawAll);
    }
  });
});
