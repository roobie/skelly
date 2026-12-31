import {
  type MaterialChoice,
  type MaterialOperation,
  materialCycle,
} from '@skelly/engine/internal/core/materialCycles.ts';
import { describe, expect, it } from 'vitest';

const op = (
  id: string,
  balance: Record<string, number>,
  groups?: readonly (readonly MaterialChoice[])[],
): MaterialOperation => ({
  balance: new Map(Object.entries(balance).map(([item, count]) => [item, BigInt(count)])),
  ...(groups ? { groups } : {}),
  section: 'recipes',
  id,
  path: '.components',
});

const gcd = (left: bigint, right: bigint): bigint => {
  let a = left < 0n ? -left : left;
  let b = right < 0n ? -right : right;
  while (b !== 0n) {
    [a, b] = [b, a % b];
  }
  return a;
};

const expandCartesian = (all: readonly MaterialOperation[]): Map<string, bigint>[] => {
  const expanded: Map<string, bigint>[] = [];
  for (const entry of all) {
    let balances = [new Map(entry.balance)];
    for (const group of entry.groups ?? []) {
      balances = balances.flatMap((balance) =>
        group.map(({ item, count }) => {
          const next = new Map(balance);
          const total = (next.get(item) ?? 0n) - BigInt(count);
          if (total === 0n) {
            next.delete(item);
          } else {
            next.set(item, total);
          }
          return next;
        }),
      );
    }
    expanded.push(...balances);
  }
  return expanded;
};

const pruneDense = (expanded: readonly Map<string, bigint>[]): Map<string, bigint>[] => {
  let operations = expanded.filter((balance) => balance.size > 0);
  while (true) {
    const produced = new Set(operations.flatMap((balance) => [...balance].filter(([, n]) => n > 0n).map(([id]) => id)));
    const retained = operations.filter((balance) => [...balance].every(([id, n]) => n >= 0n || produced.has(id)));
    if (retained.length === operations.length) {
      return retained;
    }
    operations = retained;
  }
};

const reduceDenseRow = (row: bigint[]): void => {
  let divisor = 0n;
  for (const value of row) {
    divisor = gcd(divisor, value);
    if (divisor === 1n) {
      return;
    }
  }
  if (divisor > 1n) {
    for (let column = 0; column < row.length; column++) {
      row[column] = row[column]! / divisor;
    }
  }
};

interface DenseState {
  rows: bigint[][];
  objective: bigint[];
  basis: number[];
  columns: number;
}

const buildDenseState = (operations: readonly Map<string, bigint>[]): DenseState => {
  const items = [...new Set(operations.flatMap((balance) => [...balance.keys()]))];
  const constraints = items.length + 1;
  const columns = operations.length + constraints;
  const rows = items.map((item) => operations.map((balance) => -(balance.get(item) ?? 0n)));
  rows.push(operations.map(() => 1n));
  for (let index = 0; index < constraints; index++) {
    rows[index]!.push(...Array.from({ length: constraints }, (_, slack) => (slack === index ? 1n : 0n)));
    rows[index]!.push(index === constraints - 1 ? 1n : 0n);
  }
  const objective = operations.map((balance) => -[...balance.values()].reduce((sum, value) => sum + value, 0n));
  objective.push(...new Array<bigint>(constraints + 1).fill(0n));
  return {
    rows,
    objective,
    basis: Array.from({ length: constraints }, (_, index) => operations.length + index),
    columns,
  };
};

const denseLeavingRow = ({ rows, basis, columns }: DenseState, entering: number): number => {
  let leaving = -1;
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]!;
    if (row[entering]! <= 0n) {
      continue;
    }
    const previous = rows[leaving];
    const difference = previous ? row[columns]! * previous[entering]! - previous[columns]! * row[entering]! : -1n;
    if (difference < 0n || (difference === 0n && basis[index]! < basis[leaving]!)) {
      leaving = index;
    }
  }
  return leaving;
};

const densePivot = ({ rows, objective, basis, columns }: DenseState, entering: number, leaving: number): void => {
  const pivotRow = rows[leaving]!;
  const divisor = pivotRow[entering]!;
  for (const row of [...rows, objective]) {
    if (row === pivotRow || row[entering] === 0n) {
      continue;
    }
    const multiplier = row[entering]!;
    for (let column = 0; column <= columns; column++) {
      row[column] = row[column]! * divisor - pivotRow[column]! * multiplier;
    }
    reduceDenseRow(row);
  }
  basis[leaving] = entering;
};

// Baseline dense BigInt simplex with Cartesian alternative expansion, kept as the exact reference oracle.
const baselineDecision = (all: readonly MaterialOperation[]): 'balanced' | 'gain' | 'limit' => {
  const operations = pruneDense(expandCartesian(all));
  if (operations.length === 0) {
    return 'balanced';
  }
  const state = buildDenseState(operations);
  for (let iteration = 0; iteration < 10_000; iteration++) {
    const entering = state.objective.findIndex((value, index) => index < state.columns && value < 0n);
    if (entering < 0) {
      return state.objective[state.columns]! > 0n ? 'gain' : 'balanced';
    }
    const leaving = denseLeavingRow(state, entering);
    if (leaving < 0) {
      return 'limit';
    }
    densePivot(state, entering, leaving);
  }
  return 'limit';
};

const seededRng = (seed: number) => {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state / 0x1_00_00_00_00;
  };
};

const randomGraph = (rng: () => number, items: readonly string[]): MaterialOperation[] => {
  const ops: MaterialOperation[] = [];
  const count = 4 + Math.floor(rng() * 5);
  for (let idx = 0; idx < count; idx++) {
    const resultItem = items[Math.floor(rng() * items.length)]!;
    const resultCount = 1 + Math.floor(rng() * 3);
    const groupCount = 1 + Math.floor(rng() * 3);
    const groups: MaterialChoice[][] = Array.from({ length: groupCount }, () =>
      Array.from({ length: 1 + Math.floor(rng() * 2) }, () => ({
        item: items[Math.floor(rng() * items.length)]!,
        count: 1 + Math.floor(rng() * 3),
      })),
    );
    ops.push(op(`r${idx}`, { [resultItem]: resultCount }, groups));
  }
  return ops;
};

describe('exact material cycle solver', () => {
  it('matches the baseline dense simplex decision across crafted multi-alternative and catalyst witnesses', () => {
    const witnesses: { name: string; ops: MaterialOperation[]; expected: 'balanced' | 'gain' }[] = [
      {
        name: 'bounded multi-item exchange (fastener pack pattern)',
        ops: [
          op('pack', { fastenerPack: 2 }, [[{ item: 'nails', count: 5 }], [{ item: 'scrap', count: 1 }]]),
          op('unpack', { fastenerPack: -1, nails: 2, scrap: 1 }),
        ],
        expected: 'balanced',
      },
      {
        name: 'gainful multi-item exchange when pack costs too few nails',
        ops: [
          op('pack', { fastenerPack: 2 }, [[{ item: 'nails', count: 4 }], [{ item: 'scrap', count: 1 }]]),
          op('unpack', { fastenerPack: -1, nails: 2, scrap: 1 }),
        ],
        expected: 'gain',
      },
      {
        name: 'zero-net catalyst loop with no net gain',
        ops: [
          op('craftWithCatalyst', { product: 1, catalyst: 1 }, [
            [{ item: 'catalyst', count: 1 }],
            [{ item: 'raw', count: 1 }],
          ]),
          op('teardown', { product: -1, raw: 1 }),
        ],
        expected: 'balanced',
      },
      {
        name: 'catalyst gain hidden behind a multi-alternative group',
        ops: [
          op('craftAlt', { product: 1 }, [
            [
              { item: 'wood', count: 2 },
              { item: 'steel', count: 1 },
            ],
            [
              { item: 'glue', count: 1 },
              { item: 'bolt', count: 1 },
            ],
          ]),
          op('teardown', { product: -1, steel: 1, bolt: 2 }),
        ],
        expected: 'gain',
      },
      {
        name: 'coupled multi-input two-way balanced exchange requiring simplex',
        ops: [op('forward', { a: -2, b: -1, c: 1, d: 1 }), op('backward', { c: -1, d: -1, a: 1, b: 2 })],
        expected: 'balanced',
      },
      {
        name: 'coupled multi-input two-way gainful exchange',
        ops: [op('forward', { a: -2, b: -1, c: 1, d: 1 }), op('backward', { c: -1, d: -1, a: 2, b: 2 })],
        expected: 'gain',
      },
      {
        name: 'self-referential alternative recipe that returns net surplus',
        ops: [
          op('selfGain', { widget: 2 }, [
            [
              { item: 'widget', count: 1 },
              { item: 'unproducedOre', count: 1 },
            ],
          ]),
        ],
        expected: 'gain',
      },
      {
        name: 'disconnected balanced component beside a gainful component',
        ops: [
          op('balMake', { plank: -2, bench: 1 }),
          op('balBreak', { bench: -1, plank: 2 }),
          op('gainMake', { wire: -1, coil: 1 }),
          op('gainBreak', { coil: -1, wire: 2 }),
        ],
        expected: 'gain',
      },
    ];

    for (const witness of witnesses) {
      expect(baselineDecision(witness.ops), `baseline: ${witness.name}`).toBe(witness.expected);
      expect(materialCycle(witness.ops).kind, `solver: ${witness.name}`).toBe(witness.expected);
    }
  });

  it('matches the baseline dense simplex across randomized multi-alternative graphs', () => {
    const rng = seededRng(2631);
    const items = ['i0', 'i1', 'i2', 'i3', 'i4', 'i5'];
    let compared = 0;
    for (let trial = 0; trial < 80; trial++) {
      const ops = randomGraph(rng, items);
      const expected = baselineDecision(ops);
      expect(expected, `baseline trial ${trial}`).not.toBe('limit');
      expect(materialCycle(ops).kind, `trial ${trial}`).toBe(expected);
      compared += 1;
    }
    expect(compared).toBe(80);
  });

  it('pre-prunes unproduced multi-alternative recipes before allocating virtual stocks', () => {
    // 10 groups of 8 alternatives = 8^10 Cartesian combinations, with unproduced stocks in every group.
    const groups: MaterialChoice[][] = Array.from({ length: 10 }, (_, g) =>
      Array.from({ length: 8 }, (__, a) => ({ item: `raw_${g}_${a}`, count: 1 })),
    );
    const result = materialCycle([op('giantDeadRecipe', { finalItem: 1 }, groups)], { maxOperations: 64 });
    expect(result).toEqual({ kind: 'balanced' });
  });

  it('solves surviving high-alternative recipes without Cartesian blowup', () => {
    // 8 groups of 4 produced alternatives = 4^8 = 65,536 Cartesian combinations, linear in extended form.
    const ops: MaterialOperation[] = [];
    const groups: MaterialChoice[][] = [];
    for (let g = 0; g < 8; g++) {
      const group: MaterialChoice[] = [];
      for (let a = 0; a < 4; a++) {
        const name = `stock_${g}_${a}`;
        group.push({ item: name, count: 1 });
        ops.push(op(`revMake_${name}`, { base: -1, [name]: 1 }));
        ops.push(op(`revBreak_${name}`, { [name]: -1, base: 1 }));
      }
      groups.push(group);
    }
    ops.push(op('highAltBalanced', { assembly: 1 }, groups));
    ops.push(op('assemblyTeardown', { assembly: -1, base: 8 }));
    expect(materialCycle(ops)).toEqual({ kind: 'balanced' });

    const gainful = [...ops, op('assemblyOverYield', { assembly: -1, base: 9 })];
    expect(materialCycle(gainful).kind).toBe('gain');
  });

  it('fails closed with limit rather than balanced or gain when explicit work limits are exceeded', () => {
    const coupled: MaterialOperation[] = [
      op('f1', { a: -2, b: -1, c: 1, d: 1 }),
      op('b1', { c: -1, d: -1, a: 2, b: 2 }),
    ];
    for (const limits of [{ maxOperations: 1 }, { maxStocks: 2 }, { maxPivots: 0 }, { maxNonZeros: 4 }]) {
      const result = materialCycle(coupled, limits);
      expect(result.kind).toBe('limit');
      if (result.kind === 'limit') {
        expect(result.operations.length).toBeGreaterThan(0);
        expect(result.operations.every((entry) => coupled.includes(entry))).toBe(true);
      }
    }
    const largeCoeff: MaterialOperation[] = [
      op('f1', { a: -13, b: -17, c: 11, d: 7 }),
      op('b1', { c: -11, d: -7, a: 19, b: 23 }),
    ];
    expect(materialCycle(largeCoeff).kind).toBe('gain');
    const coeffLimit = materialCycle(largeCoeff, { maxBigIntBits: 4 });
    expect(coeffLimit.kind).toBe('limit');
    if (coeffLimit.kind === 'limit') {
      expect(coeffLimit.operations.length).toBeGreaterThan(0);
      expect(coeffLimit.operations.every((entry) => largeCoeff.includes(entry))).toBe(true);
    }
  });

  it('attributes solver limits to the responsible component rather than pruned or unrelated operations', () => {
    const unrelatedSalvage: MaterialOperation = {
      balance: new Map([
        ['dead_source', -1n],
        ['dead_scrap', 1n],
      ]),
      section: 'items',
      id: 'dead_source',
      path: '.salvage',
    };
    const balancedCycle: MaterialOperation[] = [op('bal_a', { x: -1, y: 1 }), op('bal_b', { y: -1, x: 1 })];
    const giantAlt = op('giant_alt_recipe', { loopStock: 1 }, [
      Array.from({ length: 12 }, () => ({ item: 'loopStock', count: 1 })),
    ]);
    for (const ops of [
      [unrelatedSalvage, ...balancedCycle, giantAlt],
      [giantAlt, unrelatedSalvage, ...balancedCycle],
    ]) {
      const result = materialCycle(ops, { maxOperations: 8 });
      expect(result.kind).toBe('limit');
      if (result.kind === 'limit') {
        expect(result.operations.map(({ id }) => id)).toEqual(['giant_alt_recipe']);
      }
    }

    const coupled: MaterialOperation[] = [
      op('coupled_f', { a: -2, b: -1, c: 1, d: 1 }),
      op('coupled_b', { c: -1, d: -1, a: 2, b: 2 }),
    ];
    const pivotLimit = materialCycle([unrelatedSalvage, ...balancedCycle, ...coupled], { maxPivots: 0 });
    expect(pivotLimit.kind).toBe('limit');
    if (pivotLimit.kind === 'limit') {
      expect(new Set(pivotLimit.operations.map(({ id }) => id))).toEqual(new Set(['coupled_f', 'coupled_b']));
    }
  });

  it('attributes cumulative cross-component limit exhaustion to the heaviest aggregate owner regardless of order', () => {
    // Owner A has one slightly larger operation; owner B has more total linear ops split across components.
    const ownedA: MaterialOperation = {
      ...op('owner_a_single', { stockA: 1 }, [Array.from({ length: 10 }, () => ({ item: 'stockA', count: 1 }))]),
      owner: 'source-a.json',
    };
    const ownedB: MaterialOperation[] = [
      {
        ...op('owner_b_1', { stockB1: 1 }, [Array.from({ length: 9 }, () => ({ item: 'stockB1', count: 1 }))]),
        owner: 'source-b.json',
      },
      {
        ...op('owner_b_2', { stockB1: 1 }, [Array.from({ length: 9 }, () => ({ item: 'stockB1', count: 1 }))]),
        owner: 'source-b.json',
      },
      {
        ...op('owner_b_3', { stockB2: 1 }, [Array.from({ length: 9 }, () => ({ item: 'stockB2', count: 1 }))]),
        owner: 'source-b.json',
      },
    ];
    for (const ops of [
      [ownedA, ...ownedB],
      [...ownedB, ownedA],
    ]) {
      // Tested both when all of owner B is visited before crossing maxOperations (35) and when
      // owner B's first component alone crosses the threshold while remaining components are unvisited (20).
      for (const maxOperations of [35, 20]) {
        const cumulative = materialCycle(ops, { maxOperations });
        expect(cumulative.kind).toBe('limit');
        if (cumulative.kind === 'limit') {
          expect(cumulative.operations[0]?.owner).toBe('source-b.json');
        }
      }
    }
  });

  it('scales to retained reversible 500-recipe graphs and catches an injected single-unit gain', () => {
    const ops: MaterialOperation[] = [];
    for (let i = 1; i <= 500; i++) {
      const parent = i === 1 ? 'rootStock' : `tier${i - 1}`;
      const child = `tier${i}`;
      ops.push(
        op(`craft_${i}`, { [child]: 1 }, [[{ item: parent, count: 1 }], [{ item: `fastener${i % 5}`, count: 1 }]]),
      );
      ops.push(op(`teardown_${i}`, { [child]: -1, [parent]: 1, [`fastener${i % 5}`]: 1 }));
    }
    for (let f = 0; f < 5; f++) {
      ops.push(op(`packF_${f}`, { [`fastener${f}`]: 1 }, [[{ item: 'rootStock', count: 1 }]]));
      ops.push(op(`unpackF_${f}`, { [`fastener${f}`]: -1, rootStock: 1 }));
    }
    expect(materialCycle(ops)).toEqual({ kind: 'balanced' });

    const withLeak = [...ops, op('leak500', { tier500: -1, tier499: 1, fastener0: 2 })];
    expect(materialCycle(withLeak).kind).toBe('gain');
  });

  it('restricts strict gain to objectiveStocks while still requiring non-negative balance on all stocks', () => {
    // 2 crafts of (a + b -> tool + reset), 1 disassembly (tool -> 2a), 1 salvage (tool -> 2b):
    // net item balance is 0, but @reset is strictly positive.
    const repeatReset: MaterialOperation[] = [
      op('craft', { a: -1, b: -1, '@target': 1, '@reset': 1 }),
      op('dis', { '@target': -1, a: 2 }),
      op('salv', { '@target': -1, b: 2 }),
    ];
    expect(materialCycle(repeatReset, {}, new Set(['@reset'])).kind).toBe('gain');

    // Surplus in an excluded stock without positive @reset does not trigger an objectiveStocks gain.
    const nonResetSurplus: MaterialOperation[] = [
      op('craft', { a: -1, '@target': 1 }),
      op('dis', { '@target': -1, a: 2 }),
    ];
    expect(materialCycle(nonResetSurplus, {}, new Set(['@reset']))).toEqual({ kind: 'balanced' });
  });

  it('excludes bookkeeping stocks from the gain objective while keeping their feasibility constraints', () => {
    // 2 empty housing-slot tokens produced, 1 spent on failure yielding `a`, recipe spends `a` for `@entity`.
    const emptySlotSurplus: MaterialOperation[] = [
      op('craft', { a: -1, '@entity': 1 }),
      op('open', { '@entity': -1, '@hfmin': -1, '@hfcap': 1, '@hslot': 2 }),
      op('fail', { '@hslot': -1, '@hfmin': 1, '@hfcap': -1, a: 1 }),
    ];
    const bookkeeping = new Set(['@hfmin', '@hfcap', '@hslot']);
    expect(materialCycle(emptySlotSurplus).kind).toBe('gain');
    expect(materialCycle(emptySlotSurplus, {}, undefined, bookkeeping)).toEqual({ kind: 'balanced' });

    // A genuine real-item surplus alongside bookkeeping surplus is still caught.
    const realGainWithBookkeeping: MaterialOperation[] = [
      op('craft', { a: -1, '@entity': 1 }),
      op('open', { '@entity': -1, '@hfmin': -1, '@hfcap': 1, '@hslot': 2 }),
      op('fail', { '@hslot': -1, '@hfmin': 1, '@hfcap': -1, a: 2 }),
    ];
    expect(materialCycle(realGainWithBookkeeping, {}, undefined, bookkeeping).kind).toBe('gain');

    // Bookkeeping stocks still enforce non-negative net balance (cannot spend unproduced tokens for real gain).
    const unbackedBookkeeping: MaterialOperation[] = [op('cheat', { '@hslot': -1, a: 1 })];
    expect(materialCycle(unbackedBookkeeping, {}, undefined, bookkeeping)).toEqual({ kind: 'balanced' });
  });

  it('prunes cascading producer loss across broad alternative groups in linear work', () => {
    const measureCascade = (chainLength: number) => {
      const ops: MaterialOperation[] = [];
      for (let i = 1; i <= chainLength; i++) {
        ops.push(op(`step_${i}`, { [`s_${i - 1}`]: -1, [`s_${i}`]: 1 }));
      }
      ops.push(
        op('broad', { target: 1 }, [
          Array.from({ length: chainLength }, (_c, idx) => ({ item: `s_${idx + 1}`, count: 1 })),
        ]),
      );
      const originalHas = Map.prototype.has;
      let stockHasLookups = 0;
      Map.prototype.has = function (key) {
        if (typeof key === 'string' && key.startsWith('s_')) {
          stockHasLookups += 1;
        }
        return originalHas.call(this, key);
      };
      try {
        return { result: materialCycle(ops), stockHasLookups };
      } finally {
        Map.prototype.has = originalHas;
      }
    };

    const run256 = measureCascade(256);
    const run512 = measureCascade(512);
    const run1024 = measureCascade(1024);
    for (const run of [run256, run512, run1024]) {
      expect(run.result).toEqual({ kind: 'balanced' });
    }
    // Re-filtering the broad group on each lost producer gave 33,664 / 132,864 / 527,872 lookups (4x per 2x N).
    expect(run1024.stockHasLookups).toBeLessThan(20_000);
    expect(run1024.stockHasLookups).toBeLessThan(run512.stockHasLookups * 2.5);
    expect(run512.stockHasLookups).toBeLessThan(run256.stockHasLookups * 2.5);

    // When one alternative survives, collapsing the broad group to its sole live choice still catches a gain.
    const survivingOps = (seedOutput: number): MaterialOperation[] => [
      op('step_1', { stock0: -1, stock1: 1 }),
      op('step_2', { stock1: -1, stock2: 1 }),
      op('seed', { target: -1, stock3: seedOutput }),
      op('broad', { target: 1 }, [
        [
          { item: 'stock1', count: 1 },
          { item: 'stock2', count: 1 },
          { item: 'stock3', count: 1 },
        ],
      ]),
    ];
    expect(materialCycle(survivingOps(1))).toEqual({ kind: 'balanced' });
    expect(materialCycle(survivingOps(2)).kind).toBe('gain');
  });

  it('aborts dual-price propagation cleanly when coprime denominators exceed maxBigIntBits', () => {
    const isPrime = (n: number): boolean => {
      if (n < 2 || n % 2 === 0) {
        return n === 2;
      }
      for (let d = 3; d * d <= n; d += 2) {
        if (n % d === 0) {
          return false;
        }
      }
      return true;
    };
    const nextPrimesAbove = (start: number, count: number): number[] => {
      const primes: number[] = [];
      for (let cand = start % 2 === 0 ? start + 1 : start; primes.length < count; cand += 2) {
        if (isPrime(cand)) {
          primes.push(cand);
        }
      }
      return primes;
    };
    const buildCoprimeGraph = (count: number): MaterialOperation[] => {
      const primes = nextPrimesAbove(1_000_000, count);
      const salvageBalance: Record<string, number> = { drain: -1 };
      const ops: MaterialOperation[] = [];
      for (let i = 0; i < count; i += 1) {
        const p = primes[i]!;
        const stock = `s_${i}`;
        ops.push(op(`refine_${i}`, { [stock]: -p, raw: p + 1 }));
        salvageBalance[stock] = 1;
      }
      ops.push(op('make_drain', { raw: -(count + 1), drain: 1 }));
      ops.push(op('salvage_drain', salvageBalance));
      return ops;
    };
    const maxBigIntBits = 8192;
    const observedBitLength = (str: string, radix?: number): number => {
      if (radix !== 2 && radix !== 16) {
        return 0;
      }
      const unsigned = str.startsWith('-') ? str.slice(1) : str;
      return radix === 2
        ? unsigned.length
        : (unsigned.length - 1) * 4 + (32 - Math.clz32(Number.parseInt(unsigned[0]!, 16)));
    };
    const measureCoprime = (count: number) => {
      const ops = buildCoprimeGraph(count);
      const originalToString = BigInt.prototype.toString;
      let maxObservedBits = 0;
      let largeBitChecks = 0;
      BigInt.prototype.toString = function (radix?: number) {
        const str = originalToString.call(this, radix);
        const bits = observedBitLength(str, radix);
        if (bits > maxObservedBits) {
          maxObservedBits = bits;
        }
        if (bits > 64) {
          largeBitChecks += 1;
        }
        return str;
      };
      try {
        return {
          result: materialCycle(ops, { maxPivots: 0, maxBigIntBits }),
          maxObservedBits,
          largeBitChecks,
        };
      } finally {
        BigInt.prototype.toString = originalToString;
      }
    };

    // Small coprime graphs still prove balanced via the dual-price shortcut even with maxPivots: 0.
    expect(measureCoprime(16).result).toEqual({ kind: 'balanced' });

    const run512 = measureCoprime(512);
    const run1024 = measureCoprime(1024);
    expect(run512.result.kind).toBe('limit');
    expect(run1024.result.kind).toBe('limit');
    // Unbounded accumulation reached 10,208 / 20,420 denominator bits; bounded accumulation stops at maxBigIntBits.
    expect(run512.maxObservedBits).toBeLessThanOrEqual(maxBigIntBits + 64);
    expect(run1024.maxObservedBits).toBeLessThanOrEqual(maxBigIntBits + 64);
    expect(run512.largeBitChecks).toBeGreaterThan(200);
    expect(run1024.largeBitChecks).toBe(run512.largeBitChecks);
  });

  it('fails closed with limit when an initial simplex objective sum exceeds maxBigIntBits', () => {
    // Every input coefficient fits 4 bits, while op `a` has initial objective sum -29 (5 bits).
    const balancedOps: MaterialOperation[] = [op('a', { x: -15, y: -15, z: 1 }), op('b', { x: 1, y: 1, z: -2 })];
    const limitedBalanced = materialCycle(balancedOps, { maxBigIntBits: 4, maxPivots: 1 });
    expect(limitedBalanced.kind).toBe('limit');
    if (limitedBalanced.kind === 'limit') {
      expect(limitedBalanced.operations.map(({ id }) => id)).toContain('a');
    }
    expect(materialCycle(balancedOps, { maxBigIntBits: 5, maxPivots: 1 })).toEqual({ kind: 'balanced' });

    // Same check when the initial objective sum is strictly positive and exceeds maxBigIntBits.
    const gainOps: MaterialOperation[] = [op('a', { x: 15, y: 15, z: -1 }), op('b', { x: -1, y: -1, z: 2 })];
    const limitedGain = materialCycle(gainOps, { maxBigIntBits: 4, maxPivots: 4 });
    expect(limitedGain.kind).toBe('limit');
    expect(materialCycle(gainOps, { maxBigIntBits: 5, maxPivots: 4 }).kind).toBe('gain');
  });
});
