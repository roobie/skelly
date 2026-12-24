export interface MaterialChoice {
  item: string;
  count: number;
}

export interface MaterialOperation {
  balance: ReadonlyMap<string, bigint>;
  /** Optional alternative input groups; each run consumes one chosen alternative from every group. */
  groups?: readonly (readonly MaterialChoice[])[] | undefined;
  section: 'items' | 'recipes';
  id: string;
  path: string;
}

export type MaterialCycleResult =
  | { kind: 'balanced' }
  | { kind: 'gain'; operations: MaterialOperation[] }
  | { kind: 'limit' };

export interface MaterialCycleLimits {
  maxOperations: number;
  maxStocks: number;
  maxPivots: number;
  maxNonZeros: number;
  maxBigIntBits: number;
}

const DEFAULT_LIMITS: MaterialCycleLimits = {
  maxOperations: 16_384,
  maxStocks: 16_384,
  maxPivots: 10_000,
  maxNonZeros: 1_000_000,
  maxBigIntBits: 8192,
};

const gcd = (left: bigint, right: bigint): bigint => {
  let a = left < 0n ? -left : left;
  let b = right < 0n ? -right : right;
  while (b !== 0n) {
    [a, b] = [b, a % b];
  }
  return a;
};

const bitLength = (value: bigint): number => {
  const abs = value < 0n ? -value : value;
  return abs === 0n ? 0 : abs.toString(2).length;
};

const addBalance = (balance: Map<string, bigint>, item: string, delta: bigint): void => {
  const total = (balance.get(item) ?? 0n) + delta;
  if (total === 0n) {
    balance.delete(item);
  } else {
    balance.set(item, total);
  }
};

interface StructuredOp {
  balance: Map<string, bigint>;
  groups: MaterialChoice[][];
  origin: MaterialOperation;
}

interface LinearOp {
  balance: Map<string, bigint>;
  origin: MaterialOperation;
}

const toStructuredOp = (origin: MaterialOperation): StructuredOp => {
  const balance = new Map(origin.balance);
  const groups: MaterialChoice[][] = [];
  for (const group of origin.groups ?? []) {
    if (group.length === 1) {
      const only = group[0]!;
      addBalance(balance, only.item, -BigInt(only.count));
    } else if (group.length > 1) {
      groups.push(group.map((choice) => ({ ...choice })));
    }
  }
  return { balance, groups, origin };
};

const producedStocks = (ops: readonly { balance: ReadonlyMap<string, bigint> }[]): Set<string> => {
  const produced = new Set<string>();
  for (const { balance } of ops) {
    for (const [id, n] of balance) {
      if (n > 0n) {
        produced.add(id);
      }
    }
  }
  return produced;
};

const pruneStructuredOp = (op: StructuredOp, produced: ReadonlySet<string>): { keep: boolean; changed: boolean } => {
  const nextGroups: MaterialChoice[][] = [];
  let changed = false;
  for (const group of op.groups) {
    const alive = group.filter(({ item }) => produced.has(item) || (op.balance.get(item) ?? 0n) > 0n);
    if (alive.length === 0) {
      return { keep: false, changed: true };
    }
    if (alive.length === 1) {
      const only = alive[0]!;
      addBalance(op.balance, only.item, -BigInt(only.count));
      changed = true;
      continue;
    }
    changed = changed || alive.length !== group.length;
    nextGroups.push(alive);
  }
  if (op.balance.size === 0 && nextGroups.length === 0) {
    return { keep: false, changed: true };
  }
  if ([...op.balance].some(([id, n]) => n < 0n && !produced.has(id))) {
    return { keep: false, changed: true };
  }
  op.groups = nextGroups;
  return { keep: true, changed };
};

/**
 * Inlines singleton component groups and removes operations and alternatives that require a stock
 * no surviving operation can produce. Done before introducing virtual group stocks so dead
 * multi-alternative recipes allocate nothing.
 */
const pruneStructured = (all: readonly MaterialOperation[]): StructuredOp[] => {
  let ops = all.map(toStructuredOp);
  while (true) {
    const produced = producedStocks(ops);
    let changed = false;
    const retained: StructuredOp[] = [];
    for (const op of ops) {
      const step = pruneStructuredOp(op, produced);
      changed = changed || step.changed;
      if (step.keep) {
        retained.push(op);
      }
    }
    ops = retained;
    if (!changed) {
      return ops;
    }
  }
};

const appendLinearOp = (
  structured: StructuredOp,
  state: { operations: LinearOp[]; virtualStocks: Set<string>; nextVirtual: number },
  maxOperations: number,
): boolean => {
  const { balance, groups, origin } = structured;
  if (groups.length === 0) {
    if (balance.size > 0) {
      state.operations.push({ balance, origin });
    }
    return state.operations.length <= maxOperations;
  }
  const recipeBalance = new Map(balance);
  for (const group of groups) {
    const virtualId = `@alt:${state.nextVirtual}`;
    state.nextVirtual += 1;
    state.virtualStocks.add(virtualId);
    addBalance(recipeBalance, virtualId, -1n);
    for (const choice of group) {
      const choiceBalance = new Map<string, bigint>();
      addBalance(choiceBalance, choice.item, -BigInt(choice.count));
      addBalance(choiceBalance, virtualId, 1n);
      state.operations.push({ balance: choiceBalance, origin });
      if (state.operations.length > maxOperations) {
        return false;
      }
    }
  }
  if (recipeBalance.size > 0) {
    state.operations.push({ balance: recipeBalance, origin });
  }
  return state.operations.length <= maxOperations;
};

/**
 * Encodes multi-alternative groups as an exact linear extended formulation: each group j gets one
 * virtual stock (weight 0 in the objective) consumed by the recipe and produced by each surviving
 * alternative. This preserves the feasible cone of the Cartesian expansion in linear size.
 */
const linearizeOperations = (
  structured: readonly StructuredOp[],
  limits: MaterialCycleLimits,
): { operations: LinearOp[]; virtualStocks: Set<string> } | undefined => {
  const state = { operations: [] as LinearOp[], virtualStocks: new Set<string>(), nextVirtual: 0 };
  for (const op of structured) {
    if (!appendLinearOp(op, state, limits.maxOperations)) {
      return undefined;
    }
  }
  return { operations: state.operations, virtualStocks: state.virtualStocks };
};

const repeatableLinear = (all: readonly LinearOp[]): LinearOp[] => {
  let operations = all.filter(({ balance }) => balance.size > 0);
  while (true) {
    const produced = producedStocks(operations);
    const retained = operations.filter(({ balance }) => [...balance].every(([id, n]) => n >= 0n || produced.has(id)));
    if (retained.length === operations.length) {
      return retained;
    }
    operations = retained;
  }
};

const stockAdjacency = (operations: readonly LinearOp[]): Map<string, number[]> => {
  const opsByStock = new Map<string, number[]>();
  for (let index = 0; index < operations.length; index++) {
    for (const stock of operations[index]!.balance.keys()) {
      const list = opsByStock.get(stock);
      if (list) {
        list.push(index);
      } else {
        opsByStock.set(stock, [index]);
      }
    }
  }
  return opsByStock;
};

const collectComponent = (
  start: number,
  operations: readonly LinearOp[],
  opsByStock: ReadonlyMap<string, number[]>,
  visited: { ops: Uint8Array; stocks: Set<string> },
): LinearOp[] => {
  const component: LinearOp[] = [];
  const queue = [start];
  visited.ops[start] = 1;
  while (queue.length > 0) {
    const op = operations[queue.pop()!]!;
    component.push(op);
    for (const stock of op.balance.keys()) {
      if (visited.stocks.has(stock)) {
        continue;
      }
      visited.stocks.add(stock);
      for (const neighbor of opsByStock.get(stock)!) {
        if (!visited.ops[neighbor]) {
          visited.ops[neighbor] = 1;
          queue.push(neighbor);
        }
      }
    }
  }
  return component;
};

const connectedComponents = (operations: readonly LinearOp[]): LinearOp[][] => {
  const opsByStock = stockAdjacency(operations);
  const visited = { ops: new Uint8Array(operations.length), stocks: new Set<string>() };
  const components: LinearOp[][] = [];
  for (let start = 0; start < operations.length; start++) {
    if (!visited.ops[start]) {
      components.push(collectComponent(start, operations, opsByStock, visited));
    }
  }
  return components;
};

interface Rational {
  num: bigint;
  den: bigint;
}

const ratReduce = (num: bigint, den: bigint): Rational => {
  if (num === 0n) {
    return { num: 0n, den: 1n };
  }
  const divisor = gcd(num, den);
  return { num: num / divisor, den: den / divisor };
};

const ratAddScaled = (left: Rational, right: Rational, factor: bigint): Rational =>
  ratReduce(left.num * right.den + right.num * factor * left.den, left.den * right.den);

const ratCompare = (left: Rational, right: Rational): bigint => left.num * right.den - right.num * left.den;

interface IndexedOp {
  neg: [number, bigint][];
  pos: [number, bigint][];
  realSum: bigint;
  origin: MaterialOperation;
}

interface IndexedComponent {
  stockCount: number;
  isVirtual: boolean[];
  hasObjectiveWeight: boolean[];
  ops: IndexedOp[];
  altProducers: Map<number, [number, bigint][]>;
}

const recordAltProducer = (
  op: Pick<IndexedOp, 'neg' | 'pos'>,
  isVirtual: readonly boolean[],
  altProducers: Map<number, [number, bigint][]>,
): void => {
  if (op.pos.length !== 1 || op.neg.length !== 1) {
    return;
  }
  const [targetIdx, targetCoeff] = op.pos[0]!;
  if (!isVirtual[targetIdx] || targetCoeff !== 1n) {
    return;
  }
  const list = altProducers.get(targetIdx);
  if (list) {
    list.push(op.neg[0]!);
  } else {
    altProducers.set(targetIdx, [op.neg[0]!]);
  }
};

const indexComponent = (
  operations: readonly LinearOp[],
  virtualStocks: ReadonlySet<string>,
  objectiveStocks?: ReadonlySet<string>,
): IndexedComponent => {
  const stockIndex = new Map<string, number>();
  const isVirtual: boolean[] = [];
  const hasObjectiveWeight: boolean[] = [];
  const indexOf = (stock: string): number => {
    const existing = stockIndex.get(stock);
    if (existing !== undefined) {
      return existing;
    }
    const next = isVirtual.length;
    stockIndex.set(stock, next);
    const virtual = virtualStocks.has(stock);
    isVirtual.push(virtual);
    hasObjectiveWeight.push(!virtual && (objectiveStocks === undefined || objectiveStocks.has(stock)));
    return next;
  };

  const altProducers = new Map<number, [number, bigint][]>();
  const ops: IndexedOp[] = operations.map(({ balance, origin }) => {
    const neg: [number, bigint][] = [];
    const pos: [number, bigint][] = [];
    let realSum = 0n;
    for (const [stock, value] of balance) {
      const idx = indexOf(stock);
      if (value < 0n) {
        neg.push([idx, -value]);
      } else if (value > 0n) {
        pos.push([idx, value]);
      }
      if (hasObjectiveWeight[idx]) {
        realSum += value;
      }
    }
    const indexed: IndexedOp = { neg, pos, realSum, origin };
    recordAltProducer(indexed, isVirtual, altProducers);
    return indexed;
  });
  return { stockCount: isVirtual.length, isVirtual, hasObjectiveWeight, ops, altProducers };
};

const opWeightedSum = (terms: readonly [number, bigint][], prices: readonly Rational[]): Rational => {
  let sum: Rational = { num: 0n, den: 1n };
  for (const [stock, coeff] of terms) {
    sum = ratAddScaled(sum, prices[stock]!, coeff);
  }
  return sum;
};

const verifyDualCertificate = (component: IndexedComponent, prices: readonly Rational[]): boolean => {
  for (let i = 0; i < component.stockCount; i++) {
    const price = prices[i]!;
    if (component.hasObjectiveWeight[i]) {
      if (price.num < price.den) {
        return false;
      }
    } else if (price.num < 0n) {
      return false;
    }
  }
  for (const op of component.ops) {
    if (ratCompare(opWeightedSum(op.pos, prices), opWeightedSum(op.neg, prices)) > 0n) {
      return false;
    }
  }
  return true;
};

const raiseVirtualPrices = (component: IndexedComponent, prices: Rational[]): boolean => {
  let changed = false;
  for (const [virtualIdx, producers] of component.altProducers) {
    let minChoice: Rational | undefined;
    for (const [itemIdx, coeff] of producers) {
      const p = prices[itemIdx]!;
      const cost = ratReduce(p.num * coeff, p.den);
      if (minChoice === undefined || ratCompare(cost, minChoice) < 0n) {
        minChoice = cost;
      }
    }
    if (minChoice !== undefined && ratCompare(minChoice, prices[virtualIdx]!) > 0n) {
      prices[virtualIdx] = minChoice;
      changed = true;
    }
  }
  return changed;
};

/**
 * Fast exact Farkas-dual certificate pass: propagates exact rational lower bounds on stock prices
 * across single-input operations (all disassembly, salvage, unpack, rubble, ruin, and alternative
 * operations). When the resulting prices satisfy p >= w and p^T N <= 0 across every operation,
 * balancedness is proved without running simplex.
 */
const dualPriceBalanced = (component: IndexedComponent, maxBits: number): boolean => {
  const prices: Rational[] = component.hasObjectiveWeight.map((weighted) => ({ num: weighted ? 1n : 0n, den: 1n }));
  const maxPasses = Math.min(component.stockCount + 2, 256);
  for (let pass = 0; pass < maxPasses; pass++) {
    let changed = raiseVirtualPrices(component, prices);
    for (const op of component.ops) {
      if (op.neg.length !== 1) {
        continue;
      }
      const [inputIdx, inputCount] = op.neg[0]!;
      const outputValue = opWeightedSum(op.pos, prices);
      const needed = ratReduce(outputValue.num, outputValue.den * inputCount);
      if (bitLength(needed.num) > maxBits || bitLength(needed.den) > maxBits) {
        return false;
      }
      if (ratCompare(needed, prices[inputIdx]!) > 0n) {
        prices[inputIdx] = needed;
        changed = true;
      }
    }
    if (!changed) {
      return verifyDualCertificate(component, prices);
    }
  }
  return false;
};

interface SparseTableau {
  rows: Map<number, bigint>[];
  rhs: bigint[];
  colRows: Set<number>[];
  objective: Map<number, bigint>;
  objectiveRhs: bigint;
  basis: number[];
  columns: number;
  nonZeros: number;
}

interface PivotContext {
  pivotEntries: readonly [number, bigint][];
  pivotRhs: bigint;
  divisor: bigint;
  multiplier: bigint;
}

const setTableauCell = (state: SparseTableau, rowIdx: number, col: number, value: bigint): void => {
  const row = state.rows[rowIdx]!;
  const had = row.has(col);
  if (value === 0n) {
    if (had) {
      row.delete(col);
      state.colRows[col]!.delete(rowIdx);
      state.nonZeros -= 1;
    }
  } else {
    row.set(col, value);
    if (!had) {
      state.colRows[col]!.add(rowIdx);
      state.nonZeros += 1;
    }
  }
};

const reduceSparseRow = (
  entries: Map<number, bigint>,
  rhs: bigint,
  maxBits: number,
): { rhs: bigint; overflow: boolean } => {
  let divisor = rhs < 0n ? -rhs : rhs;
  if (divisor !== 1n) {
    for (const value of entries.values()) {
      divisor = gcd(divisor, value);
      if (divisor === 1n) {
        break;
      }
    }
  }
  let nextRhs = rhs;
  if (divisor > 1n) {
    nextRhs = rhs / divisor;
    for (const [col, value] of entries) {
      entries.set(col, value / divisor);
    }
  }
  if (bitLength(nextRhs) > maxBits) {
    return { rhs: nextRhs, overflow: true };
  }
  for (const value of entries.values()) {
    if (bitLength(value) > maxBits) {
      return { rhs: nextRhs, overflow: true };
    }
  }
  return { rhs: nextRhs, overflow: false };
};

const buildSparseTableau = (component: IndexedComponent, limits: MaterialCycleLimits): SparseTableau | undefined => {
  const opCount = component.ops.length;
  const constraints = component.stockCount + 1;
  let initialNonZeros = constraints;
  for (const op of component.ops) {
    initialNonZeros += op.neg.length + op.pos.length + 1;
    if (initialNonZeros > limits.maxNonZeros) {
      return undefined;
    }
  }
  const columns = opCount + constraints;
  const rows = Array.from({ length: constraints }, () => new Map<number, bigint>());
  const rhs = new Array<bigint>(constraints).fill(0n);
  const colRows = Array.from({ length: columns }, () => new Set<number>());
  const objective = new Map<number, bigint>();
  const state: SparseTableau = {
    rows,
    rhs,
    colRows,
    objective,
    objectiveRhs: 0n,
    basis: Array.from({ length: constraints }, (_, index) => opCount + index),
    columns,
    nonZeros: 0,
  };

  for (let opIdx = 0; opIdx < opCount; opIdx++) {
    const op = component.ops[opIdx]!;
    for (const [stock, count] of op.neg) {
      setTableauCell(state, stock, opIdx, count);
    }
    for (const [stock, count] of op.pos) {
      setTableauCell(state, stock, opIdx, -count);
    }
    setTableauCell(state, component.stockCount, opIdx, 1n);
    if (state.nonZeros > limits.maxNonZeros) {
      return undefined;
    }
    if (op.realSum !== 0n) {
      objective.set(opIdx, -op.realSum);
    }
  }
  for (let index = 0; index < constraints; index++) {
    setTableauCell(state, index, opCount + index, 1n);
    if (state.nonZeros > limits.maxNonZeros) {
      return undefined;
    }
  }
  rhs[component.stockCount] = 1n;
  return state;
};

const sparseEnteringColumn = (objective: ReadonlyMap<number, bigint>): number => {
  let entering = -1;
  for (const [col, value] of objective) {
    if (value < 0n && (entering < 0 || col < entering)) {
      entering = col;
    }
  }
  return entering;
};

const sparseLeavingRow = (state: SparseTableau, entering: number): number => {
  let leaving = -1;
  let bestCoeff = 0n;
  let bestRhs = 0n;
  for (const rowIdx of state.colRows[entering]!) {
    const coeff = state.rows[rowIdx]!.get(entering)!;
    if (coeff <= 0n) {
      continue;
    }
    const rowRhs = state.rhs[rowIdx]!;
    if (leaving < 0) {
      leaving = rowIdx;
      bestCoeff = coeff;
      bestRhs = rowRhs;
      continue;
    }
    const difference = rowRhs * bestCoeff - bestRhs * coeff;
    if (difference < 0n || (difference === 0n && state.basis[rowIdx]! < state.basis[leaving]!)) {
      leaving = rowIdx;
      bestCoeff = coeff;
      bestRhs = rowRhs;
    }
  }
  return leaving;
};

const pivotRowInto = (
  state: SparseTableau,
  rowIdx: number,
  ctx: PivotContext,
  limits: MaterialCycleLimits,
): boolean => {
  const row = state.rows[rowIdx]!;
  if (ctx.divisor !== 1n) {
    for (const [col, value] of row) {
      row.set(col, value * ctx.divisor);
    }
    state.rhs[rowIdx] = state.rhs[rowIdx]! * ctx.divisor;
  }
  for (const [col, pVal] of ctx.pivotEntries) {
    const next = (row.get(col) ?? 0n) - pVal * ctx.multiplier;
    setTableauCell(state, rowIdx, col, next);
  }
  state.rhs[rowIdx] = state.rhs[rowIdx]! - ctx.pivotRhs * ctx.multiplier;
  if (state.nonZeros > limits.maxNonZeros) {
    return false;
  }
  const reduced = reduceSparseRow(row, state.rhs[rowIdx]!, limits.maxBigIntBits);
  state.rhs[rowIdx] = reduced.rhs;
  return !reduced.overflow;
};

const pivotObjective = (state: SparseTableau, ctx: PivotContext, maxBits: number): boolean => {
  const { objective } = state;
  if (ctx.divisor !== 1n) {
    for (const [col, value] of objective) {
      objective.set(col, value * ctx.divisor);
    }
    state.objectiveRhs *= ctx.divisor;
  }
  for (const [col, pVal] of ctx.pivotEntries) {
    const next = (objective.get(col) ?? 0n) - pVal * ctx.multiplier;
    if (next === 0n) {
      objective.delete(col);
    } else {
      objective.set(col, next);
    }
  }
  state.objectiveRhs -= ctx.pivotRhs * ctx.multiplier;
  const reduced = reduceSparseRow(objective, state.objectiveRhs, maxBits);
  state.objectiveRhs = reduced.rhs;
  return !reduced.overflow;
};

const sparsePivot = (state: SparseTableau, entering: number, leaving: number, limits: MaterialCycleLimits): boolean => {
  const pivotRow = state.rows[leaving]!;
  const divisor = pivotRow.get(entering)!;
  const pivotRhs = state.rhs[leaving]!;
  const pivotEntries = [...pivotRow.entries()];
  const touched = [...state.colRows[entering]!];
  for (const rowIdx of touched) {
    if (rowIdx === leaving) {
      continue;
    }
    const multiplier = state.rows[rowIdx]!.get(entering)!;
    if (!pivotRowInto(state, rowIdx, { pivotEntries, pivotRhs, divisor, multiplier }, limits)) {
      return false;
    }
  }
  const objMult = state.objective.get(entering);
  if (
    objMult !== undefined &&
    !pivotObjective(state, { pivotEntries, pivotRhs, divisor, multiplier: objMult }, limits.maxBigIntBits)
  ) {
    return false;
  }
  state.basis[leaving] = entering;
  return true;
};

const deduplicateOrigins = (ops: readonly IndexedOp[], indices: readonly number[]): MaterialOperation[] => {
  const seen = new Set<MaterialOperation>();
  const result: MaterialOperation[] = [];
  for (const index of indices) {
    const { origin } = ops[index]!;
    if (!seen.has(origin)) {
      seen.add(origin);
      result.push(origin);
    }
  }
  return result;
};

const solveComponent = (
  operations: readonly LinearOp[],
  virtualStocks: ReadonlySet<string>,
  limits: MaterialCycleLimits,
  objectiveStocks?: ReadonlySet<string>,
): MaterialCycleResult => {
  const component = indexComponent(operations, virtualStocks, objectiveStocks);
  if (component.stockCount > limits.maxStocks) {
    return { kind: 'limit' };
  }
  const immediateGain = component.ops.find(({ neg, realSum }) => neg.length === 0 && realSum > 0n);
  if (immediateGain) {
    return { kind: 'gain', operations: [immediateGain.origin] };
  }
  if (dualPriceBalanced(component, limits.maxBigIntBits)) {
    return { kind: 'balanced' };
  }
  const state = buildSparseTableau(component, limits);
  if (!state) {
    return { kind: 'limit' };
  }
  // Bland's entering/leaving rules avoid degenerate cycling. Explicit work and coefficient bounds
  // fail validation closed rather than silently accepting unchecked stock.
  for (let iteration = 0; iteration < limits.maxPivots; iteration++) {
    const entering = sparseEnteringColumn(state.objective);
    if (entering < 0) {
      if (state.objectiveRhs <= 0n) {
        return { kind: 'balanced' };
      }
      const active = state.basis.flatMap((variable, index) =>
        variable < component.ops.length && state.rhs[index]! > 0n ? [variable] : [],
      );
      return { kind: 'gain', operations: deduplicateOrigins(component.ops, active) };
    }
    const leaving = sparseLeavingRow(state, entering);
    if (leaving < 0 || !sparsePivot(state, entering, leaving, limits)) {
      return { kind: 'limit' };
    }
  }
  return { kind: 'limit' };
};

/**
 * Exact stock dominance, not a weighted exchange rate between unlike items.
 * When `objectiveStocks` is provided, every stock still enforces non-negative net balance while only
 * stocks in `objectiveStocks` count toward strict positive gain.
 */
export const materialCycle = (
  all: readonly MaterialOperation[],
  limits: Partial<MaterialCycleLimits> = {},
  objectiveStocks?: ReadonlySet<string>,
): MaterialCycleResult => {
  const resolved: MaterialCycleLimits = { ...DEFAULT_LIMITS, ...limits };
  const structured = pruneStructured(all);
  if (structured.length === 0) {
    return { kind: 'balanced' };
  }
  const linearized = linearizeOperations(structured, resolved);
  if (!linearized) {
    return { kind: 'limit' };
  }
  const repeatable = repeatableLinear(linearized.operations);
  if (repeatable.length === 0) {
    return { kind: 'balanced' };
  }
  let sawLimit = false;
  for (const component of connectedComponents(repeatable)) {
    const result = solveComponent(component, linearized.virtualStocks, resolved, objectiveStocks);
    if (result.kind === 'gain') {
      return result;
    }
    if (result.kind === 'limit') {
      sawLimit = true;
    }
  }
  return sawLimit ? { kind: 'limit' } : { kind: 'balanced' };
};
