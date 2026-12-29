// Exact cumulative stock-balance LP solver with fast path, scaled integer simplex, and independent verification.

import { compareCodeUnits } from '../codeUnitOrder.ts';
import {
  bitLength,
  lcm,
  ONE_RAT,
  type Rational,
  rat,
  ratAdd,
  ratAddReducedBounded,
  ratCompare,
  ratFromNumber,
  ratMul,
  ratMulBounded,
  type SparseTableau,
  setTableauCell,
  sparseEnteringColumn,
  sparseLeavingRow,
  sparsePivot,
  ZERO_RAT,
} from '../exactLinear.ts';
import {
  type BalanceDemand,
  type BalanceGoal,
  type BalanceLimits,
  type BalanceResult,
  compareThreshold,
  emptyVesselStock,
  itemStock,
  meetsThreshold,
  type Operation,
  type Stock,
  stockKey,
  type Threshold,
  ZERO_INCLUSIVE,
} from './contract.ts';

const NEG_ONE: Rational = Object.freeze({ num: -1n, den: 1n });

export const DEFAULT_BALANCE_LIMITS: BalanceLimits = Object.freeze({
  maxPivots: 10_000,
  maxNonZeros: 1_000_000,
  maxBigIntBits: 8192,
});

export interface BalanceProducerIndex {
  readonly byStockKey: ReadonlyMap<string, readonly Operation[]>;
  readonly finiteAwardsBySkill: ReadonlyMap<string, readonly Operation[]>;
  readonly unboundedAwardsBySkill: ReadonlyMap<string, readonly Operation[]>;
}

export interface BalanceContext {
  readonly admittedOps: readonly Operation[];
  readonly getAdmittedOps?: (() => readonly Operation[]) | undefined;
  readonly excludeOpId?: string | undefined;
  readonly producerIndex?: BalanceProducerIndex | undefined;
  readonly getProducerIndex?: (() => BalanceProducerIndex) | undefined;
  readonly finiteStockBounds: ReadonlyMap<string, Rational>;
  readonly finiteStocks: ReadonlyMap<string, Stock>;
  readonly itemThresholds: ReadonlyMap<string, readonly Threshold[]>;
  readonly vesselsNeedingEmptyRow: ReadonlySet<string>;
  readonly startingSkills: Readonly<Record<string, number>>;
  readonly skillThreshold: (skill: string, level: number) => number;
  readonly retainedPolicy?: readonly BalanceDemand[] | undefined;
  readonly limits?: BalanceLimits | undefined;
}

export interface TrackedBalanceResult {
  readonly result: BalanceResult;
  readonly touchedOpIds: ReadonlySet<string>;
}

interface RationalRow {
  readonly coeffs: Map<number, Rational>;
  readonly rhs: Rational;
  readonly stock?: Stock | undefined;
  readonly stockKey?: string | undefined;
  readonly skillLevel?: string | undefined;
}

interface RationalModel {
  readonly numVars: number;
  readonly tCol: number;
  readonly rows: readonly RationalRow[];
}

interface ColumnLayout {
  readonly numVars: number;
  readonly tCol: number;
  readonly goalAltCols: readonly (readonly number[])[];
  readonly opXCol: readonly number[];
  readonly opAltCols: readonly (readonly (readonly number[])[])[];
  readonly pColsBySkillLevel: ReadonlyMap<string, readonly number[]>;
  readonly pColsByOpAward: ReadonlyMap<string, readonly number[]>;
}

interface ModelBuildState {
  readonly ctx: BalanceContext;
  readonly ops: readonly Operation[];
  readonly relevantStocks: ReadonlySet<string>;
  readonly goal: BalanceGoal;
  readonly layout: ColumnLayout;
  readonly rows: RationalRow[];
}

interface RelevantSlice {
  readonly ops: readonly Operation[];
  readonly opIds: ReadonlySet<string>;
  readonly touchedOpIds: ReadonlySet<string>;
  readonly relevantStocks: ReadonlySet<string>;
  readonly skillWindows: readonly SkillWindow[];
  readonly needed: ReadonlyMap<string, ReadonlySet<number>>;
  readonly unboundedCovered: ReadonlySet<string>;
}

const negRat = (q: Rational): Rational => ({ num: -q.num, den: q.den });

const addCoeff = (map: Map<number, Rational>, col: number, delta: Rational): void => {
  if (delta.num === 0n) {
    return;
  }
  const prev = map.get(col);
  const next = prev ? ratAdd(prev, delta) : delta;
  if (next.num === 0n) {
    map.delete(col);
  } else {
    map.set(col, next);
  }
};

const addStockDemand = (out: Map<string, Rational>, key: string, amount: Rational): void => {
  if (amount.num === 0n) {
    return;
  }
  const prev = out.get(key);
  out.set(key, prev ? ratAdd(prev, amount) : amount);
};

const expandDemand = (
  ctx: BalanceContext,
  demand: BalanceDemand,
  emit: (key: string, amount: Rational) => void,
): void => {
  if (demand.amount.num === 0n) {
    return;
  }
  const { stock, amount } = demand;
  if (stock.dim !== 'item') {
    const key = stockKey(stock);
    if (ctx.finiteStockBounds.has(key)) {
      emit(key, amount);
    }
    return;
  }
  for (const threshold of ctx.itemThresholds.get(stock.type) ?? [ZERO_INCLUSIVE]) {
    if (compareThreshold(threshold, stock.atLeast) <= 0) {
      const key = stockKey(itemStock(stock.type, threshold));
      if (ctx.finiteStockBounds.has(key)) {
        emit(key, amount);
      }
    }
  }
  if (demand.requireEmpty && ctx.vesselsNeedingEmptyRow.has(stock.type)) {
    const evKey = stockKey(emptyVesselStock(stock.type));
    if (ctx.finiteStockBounds.has(evKey)) {
      emit(evKey, amount);
    }
  }
};

const addFastDemand = (ctx: BalanceContext, total: Map<string, Rational>, demand: BalanceDemand): boolean => {
  const trial = new Map<string, Rational>();
  expandDemand(ctx, demand, (key, amount) => addStockDemand(trial, key, amount));
  for (const [key, amount] of trial) {
    const next = total.has(key) ? ratAdd(total.get(key)!, amount) : amount;
    if (ratCompare(next, ctx.finiteStockBounds.get(key)!) > 0n) {
      return false;
    }
  }
  for (const [key, amount] of trial) {
    addStockDemand(total, key, amount);
  }
  return true;
};

const tryFastPathGroups = (
  ctx: BalanceContext,
  total: Map<string, Rational>,
  groups: BalanceGoal['groups'],
): boolean => {
  for (const group of groups) {
    if (group.alternatives.length === 1 && !addFastDemand(ctx, total, group.alternatives[0]!)) {
      return false;
    }
  }
  return groups.every(
    (group) => group.alternatives.length === 1 || group.alternatives.some((alt) => addFastDemand(ctx, total, alt)),
  );
};

const tryFastPath = (ctx: BalanceContext, goal: BalanceGoal): boolean => {
  for (const [skill, needed] of Object.entries(goal.requiredLevels)) {
    if (needed > (ctx.startingSkills[skill] ?? 0)) {
      return false;
    }
  }
  if (goal.book !== undefined) {
    const bookBound = ctx.finiteStockBounds.get(stockKey(itemStock(goal.book, ZERO_INCLUSIVE)));
    if (bookBound !== undefined && ratCompare(ONE_RAT, bookBound) > 0n) {
      return false;
    }
  }
  const total = new Map<string, Rational>();
  for (const demand of [...goal.directDemands, ...(ctx.retainedPolicy ?? [])]) {
    if (!addFastDemand(ctx, total, demand)) {
      return false;
    }
  }
  return tryFastPathGroups(ctx, total, goal.groups);
};

const addItemMintToRows = (
  ctx: BalanceContext,
  stockRowOf: ReadonlyMap<string, RationalRow>,
  xCol: number,
  mint: Operation['mints'][number] & { readonly stock: Extract<Stock, { dim: 'item' }> },
): void => {
  const neg = negRat(mint.amount);
  const maxCond = mint.maxCondition ?? 1;
  for (const threshold of ctx.itemThresholds.get(mint.stock.type) ?? [ZERO_INCLUSIVE]) {
    const row = meetsThreshold(maxCond, threshold)
      ? stockRowOf.get(stockKey(itemStock(mint.stock.type, threshold)))
      : undefined;
    if (row) {
      addCoeff(row.coeffs, xCol, neg);
    }
  }
  if (mint.mayBeEmpty !== false && ctx.vesselsNeedingEmptyRow.has(mint.stock.type)) {
    const evRow = stockRowOf.get(stockKey(emptyVesselStock(mint.stock.type)));
    if (evRow) {
      addCoeff(evRow.coeffs, xCol, neg);
    }
  }
};

const addMintToStockRows = (
  ctx: BalanceContext,
  stockRowOf: ReadonlyMap<string, RationalRow>,
  xCol: number,
  mint: Operation['mints'][number],
): void => {
  if (mint.amount.num === 0n) {
    return;
  }
  if (mint.stock.dim === 'item') {
    addItemMintToRows(
      ctx,
      stockRowOf,
      xCol,
      mint as Operation['mints'][number] & { readonly stock: Extract<Stock, { dim: 'item' }> },
    );
    return;
  }
  const row = stockRowOf.get(stockKey(mint.stock));
  if (row) {
    addCoeff(row.coeffs, xCol, negRat(mint.amount));
  }
};

interface SkillWindow {
  readonly skill: string;
  readonly levels: readonly number[];
}

const collectSkillWindows = (ctx: BalanceContext, goal: BalanceGoal): SkillWindow[] => {
  const out: SkillWindow[] = [];
  for (const [skill, target] of Object.entries(goal.requiredLevels).sort(([a], [b]) => compareCodeUnits(a, b))) {
    const start = ctx.startingSkills[skill] ?? 0;
    if (target <= start) {
      continue;
    }
    const levels: number[] = [];
    for (let level = start; level < target; level += 1) {
      levels.push(level);
    }
    out.push({ skill, levels });
  }
  return out;
};

const markUnboundedAwardLevels = (
  award: Operation['awards'][number],
  levels: ReadonlySet<number>,
  covered: Set<string>,
): void => {
  for (const level of levels) {
    if (level >= award.from && level < award.tier) {
      covered.add(`${award.skill}:${level}`);
    }
  }
};

const emitMintStockOutputs = (
  ctx: Pick<BalanceContext, 'itemThresholds' | 'vesselsNeedingEmptyRow'>,
  mint: Operation['mints'][number],
  emit: (key: string) => void,
): void => {
  if (mint.amount.num <= 0n) {
    return;
  }
  if (mint.stock.dim !== 'item') {
    emit(stockKey(mint.stock));
    return;
  }
  const maxCond = mint.maxCondition ?? 1;
  for (const th of ctx.itemThresholds.get(mint.stock.type) ?? [ZERO_INCLUSIVE]) {
    if (meetsThreshold(maxCond, th)) {
      emit(stockKey(itemStock(mint.stock.type, th)));
    }
  }
  if (mint.mayBeEmpty !== false && ctx.vesselsNeedingEmptyRow.has(mint.stock.type)) {
    emit(stockKey(emptyVesselStock(mint.stock.type)));
  }
};

const emitOpEmptyOutputs = (op: Operation, emit: (key: string) => void): void => {
  for (const credit of op.empties) {
    emit(stockKey(emptyVesselStock(credit.vessel)));
  }
  for (const group of op.consumes) {
    for (const alt of group.alternatives) {
      for (const credit of alt.empties ?? []) {
        emit(stockKey(emptyVesselStock(credit.vessel)));
      }
    }
  }
};

const emitOpStockOutputs = (
  ctx: Pick<BalanceContext, 'itemThresholds' | 'vesselsNeedingEmptyRow'>,
  op: Operation,
  emit: (key: string) => void,
): void => {
  for (const mint of op.mints) {
    emitMintStockOutputs(ctx, mint, emit);
  }
  for (const tr of op.transitions) {
    for (const th of (ctx.itemThresholds.get(tr.type) ?? [ZERO_INCLUSIVE]).slice(1)) {
      if (meetsThreshold(tr.ceiling, th)) {
        emit(stockKey(itemStock(tr.type, th)));
      }
    }
  }
  emitOpEmptyOutputs(op, emit);
};

const pushUniqueMapList = (map: Map<string, Operation[]>, key: string, op: Operation, seen: Set<string>): void => {
  if (seen.has(key)) {
    return;
  }
  seen.add(key);
  const list = map.get(key);
  if (list) {
    list.push(op);
  } else {
    map.set(key, [op]);
  }
};

const indexOperationInto = (
  ctx: Pick<BalanceContext, 'itemThresholds' | 'vesselsNeedingEmptyRow'>,
  index: {
    readonly byStockKey: Map<string, Operation[]>;
    readonly finiteAwardsBySkill: Map<string, Operation[]>;
    readonly unboundedAwardsBySkill: Map<string, Operation[]>;
  },
  op: Operation,
): void => {
  const seenStocks = new Set<string>();
  emitOpStockOutputs(ctx, op, (key) => pushUniqueMapList(index.byStockKey, key, op, seenStocks));
  const seenFinite = new Set<string>();
  const seenUnbounded = new Set<string>();
  for (const award of op.awards) {
    if (award.gain === 'unbounded') {
      pushUniqueMapList(index.unboundedAwardsBySkill, award.skill, op, seenUnbounded);
    } else if (award.gain.num > 0n) {
      pushUniqueMapList(index.finiteAwardsBySkill, award.skill, op, seenFinite);
    }
  }
};

export const appendOpToProducerIndex = (
  ctx: Pick<BalanceContext, 'itemThresholds' | 'vesselsNeedingEmptyRow'>,
  index: BalanceProducerIndex,
  op: Operation,
): void => {
  indexOperationInto(
    ctx,
    index as {
      readonly byStockKey: Map<string, Operation[]>;
      readonly finiteAwardsBySkill: Map<string, Operation[]>;
      readonly unboundedAwardsBySkill: Map<string, Operation[]>;
    },
    op,
  );
};

export const buildBalanceProducerIndex = (
  ctx: Pick<BalanceContext, 'admittedOps' | 'itemThresholds' | 'vesselsNeedingEmptyRow'>,
): BalanceProducerIndex => {
  const index = {
    byStockKey: new Map<string, Operation[]>(),
    finiteAwardsBySkill: new Map<string, Operation[]>(),
    unboundedAwardsBySkill: new Map<string, Operation[]>(),
  };
  for (const op of ctx.admittedOps) {
    indexOperationInto(ctx, index, op);
  }
  return index;
};

const coverUnboundedForOp = (
  op: Operation,
  skill: string,
  levels: ReadonlySet<number>,
  covered: Set<string>,
): boolean => {
  const before = covered.size;
  for (const award of op.awards) {
    if (award.skill === skill && award.gain === 'unbounded') {
      markUnboundedAwardLevels(award, levels, covered);
    }
  }
  return covered.size > before;
};

const findUnboundedCoveredFromIndex = (
  index: BalanceProducerIndex,
  needed: ReadonlyMap<string, ReadonlySet<number>>,
  excludeOpId: string | undefined,
): { readonly covered: Set<string>; readonly opIds: Set<string> } => {
  const covered = new Set<string>();
  const opIds = new Set<string>();
  for (const [skill, levels] of needed) {
    for (const op of index.unboundedAwardsBySkill.get(skill) ?? []) {
      if (op.id !== excludeOpId && coverUnboundedForOp(op, skill, levels, covered)) {
        opIds.add(op.id);
      }
    }
  }
  return { covered, opIds };
};

const seedSliceDemands = (ctx: BalanceContext, goal: BalanceGoal, pushStock: (key: string) => void): void => {
  for (const demand of [...goal.directDemands, ...(ctx.retainedPolicy ?? [])]) {
    expandDemand(ctx, demand, pushStock);
  }
  for (const group of goal.groups) {
    for (const alt of group.alternatives) {
      expandDemand(ctx, alt, pushStock);
    }
  }
  if (goal.book !== undefined) {
    const bookKey = stockKey(itemStock(goal.book, ZERO_INCLUSIVE));
    if (ctx.finiteStockBounds.has(bookKey)) {
      pushStock(bookKey);
    }
  }
};

const seedSliceSkillOps = (params: {
  readonly index: BalanceProducerIndex;
  readonly skillWindows: readonly SkillWindow[];
  readonly unboundedCovered: ReadonlySet<string>;
  readonly pushOp: (op: Operation) => void;
}): void => {
  const { index, skillWindows, unboundedCovered, pushOp } = params;
  for (const { skill, levels } of skillWindows) {
    const activeLevels = levels.filter((lvl) => !unboundedCovered.has(`${skill}:${lvl}`));
    if (activeLevels.length === 0) {
      continue;
    }
    for (const op of index.finiteAwardsBySkill.get(skill) ?? []) {
      const covers = op.awards.some(
        (a) =>
          a.skill === skill &&
          a.gain !== 'unbounded' &&
          a.gain.num > 0n &&
          activeLevels.some((lvl) => lvl >= a.from && lvl < a.tier),
      );
      if (covers) {
        pushOp(op);
      }
    }
  }
};

const expandOpToSlice = (ctx: BalanceContext, op: Operation, pushStock: (key: string) => void): void => {
  for (const group of op.consumes) {
    for (const alt of group.alternatives) {
      expandDemand(ctx, alt, pushStock);
    }
  }
  for (const tr of op.transitions) {
    const oppKey = stockKey(tr.opportunity);
    if (ctx.finiteStockBounds.has(oppKey)) {
      pushStock(oppKey);
    }
  }
};

interface SliceDedupScope {
  readonly ctx: BalanceContext;
  readonly relevantStocks: ReadonlySet<string>;
  readonly needed: ReadonlyMap<string, ReadonlySet<number>>;
  readonly unboundedCovered: ReadonlySet<string>;
}

const opGroupSig = (scope: SliceDedupScope, group: Operation['consumes'][number]): string => {
  const exact = group.alternatives.some((alt) => (alt.empties?.length ?? 0) > 0) ? '1' : '0';
  const alts = group.alternatives.map((alt) => {
    const terms: string[] = [];
    expandDemand(scope.ctx, alt, (key, amount) => {
      if (scope.relevantStocks.has(key)) {
        terms.push(`${key}:${amount.num}/${amount.den}`);
      }
    });
    for (const e of alt.empties ?? []) {
      const ek = stockKey(emptyVesselStock(e.vessel));
      if (scope.relevantStocks.has(ek)) {
        terms.push(`-${ek}:${e.credit.num}/${e.credit.den}`);
      }
    }
    return terms.join(',');
  });
  return `${exact}[${alts.join('|')}]`;
};

const opSliceSignature = (scope: SliceDedupScope, op: Operation): string => {
  const { ctx, relevantStocks, needed, unboundedCovered } = scope;
  const groups = op.consumes.map((g) => opGroupSig(scope, g));
  const mints: string[] = [];
  for (const m of op.mints) {
    emitMintStockOutputs(ctx, m, (key) => {
      if (relevantStocks.has(key)) {
        mints.push(`${key}:${m.amount.num}/${m.amount.den}`);
      }
    });
  }
  const trans: string[] = [];
  for (const tr of op.transitions) {
    const ok = stockKey(tr.opportunity);
    const opp = relevantStocks.has(ok) ? ok : '';
    const ths = (ctx.itemThresholds.get(tr.type) ?? [ZERO_INCLUSIVE])
      .slice(1)
      .filter((th) => meetsThreshold(tr.ceiling, th))
      .map((th) => stockKey(itemStock(tr.type, th)))
      .filter((k) => relevantStocks.has(k));
    if (opp || ths.length > 0) {
      trans.push(`${opp}>${ths.join(',')}`);
    }
  }
  const empties = op.empties
    .map((e) => ({ k: stockKey(emptyVesselStock(e.vessel)), c: e.credit }))
    .filter((e) => relevantStocks.has(e.k))
    .map((e) => `${e.k}:${e.c.num}/${e.c.den}`);
  const awards: string[] = [];
  for (const a of op.awards) {
    if (a.gain === 'unbounded' || a.gain.num <= 0n) {
      continue;
    }
    const lvls = [...(needed.get(a.skill) ?? [])].filter(
      (l) => l >= a.from && l < a.tier && !unboundedCovered.has(`${a.skill}:${l}`),
    );
    if (lvls.length > 0) {
      awards.push(`${a.skill}:${lvls.join(',')}:${a.gain.num}/${a.gain.den}`);
    }
  }
  return `${groups.join(';')}#${mints.join(',')}#${trans.join(',')}#${empties.join(',')}#${awards.join(',')}`;
};

const deduplicateSliceOps = (scope: SliceDedupScope, ops: readonly Operation[]): Operation[] => {
  const seen = new Set<string>();
  const out: Operation[] = [];
  for (const op of ops) {
    const sig = opSliceSignature(scope, op);
    if (!seen.has(sig)) {
      seen.add(sig);
      out.push(op);
    }
  }
  return out;
};

const collectRelevantSlice = (ctx: BalanceContext, goal: BalanceGoal, index: BalanceProducerIndex): RelevantSlice => {
  const skillWindows = collectSkillWindows(ctx, goal);
  const needed = new Map<string, Set<number>>(skillWindows.map(({ skill, levels }) => [skill, new Set(levels)]));
  const { covered: unboundedCovered, opIds: unboundedOpIds } = findUnboundedCoveredFromIndex(
    index,
    needed,
    ctx.excludeOpId,
  );
  const relevantStocks = new Set<string>();
  const relevantOps = new Set<Operation>();
  const stockQueue: string[] = [];
  const opQueue: Operation[] = [];

  const pushStock = (key: string): void => {
    if (!relevantStocks.has(key)) {
      relevantStocks.add(key);
      stockQueue.push(key);
    }
  };
  const pushOp = (op: Operation): void => {
    if (op.id !== ctx.excludeOpId && !relevantOps.has(op)) {
      relevantOps.add(op);
      opQueue.push(op);
    }
  };

  seedSliceDemands(ctx, goal, pushStock);
  seedSliceSkillOps({ index, skillWindows, unboundedCovered, pushOp });

  while (stockQueue.length > 0 || opQueue.length > 0) {
    while (stockQueue.length > 0) {
      for (const op of index.byStockKey.get(stockQueue.pop()!) ?? []) {
        pushOp(op);
      }
    }
    while (opQueue.length > 0) {
      expandOpToSlice(ctx, opQueue.pop()!, pushStock);
    }
  }

  const sortedOps = [...relevantOps].sort((a, b) => compareCodeUnits(a.id, b.id));
  const ops = deduplicateSliceOps({ ctx, relevantStocks, needed, unboundedCovered }, sortedOps);
  const opIds = new Set(ops.map((op) => op.id));
  const touchedOpIds = unboundedOpIds.size === 0 ? opIds : new Set([...opIds, ...unboundedOpIds]);
  return {
    ops,
    opIds,
    touchedOpIds,
    relevantStocks,
    skillWindows,
    needed,
    unboundedCovered,
  };
};

const assignPracticeColumnsForAward = (params: {
  award: Operation['awards'][number];
  levels: ReadonlySet<number>;
  unboundedCovered: ReadonlySet<string>;
  alloc: () => number;
  pColsBySkillLevel: Map<string, number[]>;
}): number[] => {
  const cols: number[] = [];
  for (const level of params.levels) {
    const slKey = `${params.award.skill}:${level}`;
    if (level < params.award.from || level >= params.award.tier || params.unboundedCovered.has(slKey)) {
      continue;
    }
    const col = params.alloc();
    cols.push(col);
    const list = params.pColsBySkillLevel.get(slKey) ?? [];
    list.push(col);
    params.pColsBySkillLevel.set(slKey, list);
  }
  return cols;
};

const assignColumns = (
  ops: readonly Operation[],
  goal: BalanceGoal,
  needed: ReadonlyMap<string, ReadonlySet<number>>,
  unboundedCovered: ReadonlySet<string>,
): ColumnLayout => {
  let nextCol = 0;
  const alloc = (): number => {
    const col = nextCol;
    nextCol += 1;
    return col;
  };
  const tCol = alloc();
  const goalAltCols = goal.groups.map((group) => group.alternatives.map(alloc));
  const opXCol = ops.map(alloc);
  const opAltCols = ops.map((op) => op.consumes.map((group) => group.alternatives.map(alloc)));
  const pColsBySkillLevel = new Map<string, number[]>();
  const pColsByOpAward = new Map<string, number[]>();

  for (let opIdx = 0; opIdx < ops.length; opIdx += 1) {
    for (let awardIdx = 0; awardIdx < ops[opIdx]!.awards.length; awardIdx += 1) {
      const award = ops[opIdx]!.awards[awardIdx]!;
      const levels = award.gain !== 'unbounded' && award.gain.num > 0n ? needed.get(award.skill) : undefined;
      if (!levels) {
        continue;
      }
      const cols = assignPracticeColumnsForAward({ award, levels, unboundedCovered, alloc, pColsBySkillLevel });
      if (cols.length > 0) {
        pColsByOpAward.set(`${opIdx}:${awardIdx}`, cols);
      }
    }
  }
  return { numVars: nextCol, tCol, goalAltCols, opXCol, opAltCols, pColsBySkillLevel, pColsByOpAward };
};

const makeSumRow = (
  lhsCol: number,
  lhsCoeff: Rational,
  sumCols: readonly number[],
  sumCoeff: Rational,
): RationalRow => {
  const coeffs = new Map<number, Rational>([[lhsCol, lhsCoeff]]);
  for (const col of sumCols) {
    addCoeff(coeffs, col, sumCoeff);
  }
  return { coeffs, rhs: ZERO_RAT };
};

const addAlternativeRows = ({ rows, ops, goal, layout }: ModelBuildState): void => {
  for (let j = 0; j < goal.groups.length; j += 1) {
    rows.push(makeSumRow(layout.tCol, ONE_RAT, layout.goalAltCols[j]!, NEG_ONE));
  }
  for (let opIdx = 0; opIdx < ops.length; opIdx += 1) {
    const op = ops[opIdx]!;
    const xCol = layout.opXCol[opIdx]!;
    for (let j = 0; j < op.consumes.length; j += 1) {
      const altCols = layout.opAltCols[opIdx]![j]!;
      rows.push(makeSumRow(xCol, ONE_RAT, altCols, NEG_ONE));
      if (op.consumes[j]!.alternatives.some((alt) => (alt.empties?.length ?? 0) > 0)) {
        rows.push(makeSumRow(xCol, NEG_ONE, altCols, ONE_RAT));
      }
    }
  }
};

const addOpConsumeAndEmptyTerms = (
  ctx: BalanceContext,
  stockRowOf: ReadonlyMap<string, RationalRow>,
  op: Operation,
  altColsByGroup: readonly (readonly number[])[],
): void => {
  for (let j = 0; j < op.consumes.length; j += 1) {
    for (let a = 0; a < op.consumes[j]!.alternatives.length; a += 1) {
      const alt = op.consumes[j]!.alternatives[a]!;
      const zCol = altColsByGroup[j]![a]!;
      expandDemand(ctx, alt, (key, amount) => {
        const row = stockRowOf.get(key);
        if (row) {
          addCoeff(row.coeffs, zCol, amount);
        }
      });
      for (const credit of alt.empties ?? []) {
        const evRow = stockRowOf.get(stockKey(emptyVesselStock(credit.vessel)));
        if (evRow) {
          addCoeff(evRow.coeffs, zCol, negRat(credit.credit));
        }
      }
    }
  }
};

const addOpTransitionAndWholeEmptyTerms = (
  ctx: BalanceContext,
  stockRowOf: ReadonlyMap<string, RationalRow>,
  op: Operation,
  xCol: number,
): void => {
  for (const tr of op.transitions) {
    const oppRow = stockRowOf.get(stockKey(tr.opportunity));
    if (oppRow) {
      addCoeff(oppRow.coeffs, xCol, ONE_RAT);
    }
    const thresholds = ctx.itemThresholds.get(tr.type) ?? [ZERO_INCLUSIVE];
    for (let idx = 1; idx < thresholds.length; idx += 1) {
      const row = meetsThreshold(tr.ceiling, thresholds[idx]!)
        ? stockRowOf.get(stockKey(itemStock(tr.type, thresholds[idx]!)))
        : undefined;
      if (row) {
        addCoeff(row.coeffs, xCol, NEG_ONE);
      }
    }
  }
  for (const credit of op.empties) {
    const evRow = stockRowOf.get(stockKey(emptyVesselStock(credit.vessel)));
    if (evRow) {
      addCoeff(evRow.coeffs, xCol, negRat(credit.credit));
    }
  }
};

const addStockRows = ({ rows, ctx, ops, relevantStocks, goal, layout }: ModelBuildState): void => {
  const stockRowOf = new Map<string, RationalRow>();
  for (const key of [...relevantStocks].sort(compareCodeUnits)) {
    const rhs = ctx.finiteStockBounds.get(key);
    if (rhs === undefined) {
      continue;
    }
    stockRowOf.set(key, {
      coeffs: new Map(),
      rhs,
      stock: ctx.finiteStocks.get(key),
      stockKey: key,
    });
  }
  const addDemandCol = (col: number, demand: BalanceDemand): void => {
    expandDemand(ctx, demand, (key, amount) => {
      const row = stockRowOf.get(key);
      if (row) {
        addCoeff(row.coeffs, col, amount);
      }
    });
  };
  for (const demand of [...goal.directDemands, ...(ctx.retainedPolicy ?? [])]) {
    addDemandCol(layout.tCol, demand);
  }
  for (let j = 0; j < goal.groups.length; j += 1) {
    for (let a = 0; a < goal.groups[j]!.alternatives.length; a += 1) {
      addDemandCol(layout.goalAltCols[j]![a]!, goal.groups[j]!.alternatives[a]!);
    }
  }
  for (let opIdx = 0; opIdx < ops.length; opIdx += 1) {
    const op = ops[opIdx]!;
    const xCol = layout.opXCol[opIdx]!;
    addOpConsumeAndEmptyTerms(ctx, stockRowOf, op, layout.opAltCols[opIdx]!);
    for (const mint of op.mints) {
      addMintToStockRows(ctx, stockRowOf, xCol, mint);
    }
    addOpTransitionAndWholeEmptyTerms(ctx, stockRowOf, op, xCol);
  }
  for (const row of stockRowOf.values()) {
    if (row.coeffs.size > 0) {
      rows.push(row);
    }
  }
};

const addPracticeRows = (
  state: ModelBuildState,
  skillWindows: readonly SkillWindow[],
  unboundedCovered: ReadonlySet<string>,
): void => {
  const { rows, ctx, ops, layout } = state;
  for (const [key, cols] of layout.pColsByOpAward) {
    const [opStr, awardStr] = key.split(':');
    const opIdx = Number(opStr);
    const award = ops[opIdx]!.awards[Number(awardStr)]!;
    if (award.gain !== 'unbounded') {
      rows.push(makeSumRow(layout.opXCol[opIdx]!, negRat(award.gain), cols, ONE_RAT));
    }
  }
  for (const { skill, levels } of skillWindows) {
    for (const level of levels) {
      const slKey = `${skill}:${level}`;
      if (unboundedCovered.has(slKey)) {
        continue;
      }
      const threshold = ctx.skillThreshold(skill, level);
      if (!Number.isFinite(threshold)) {
        rows.push({ coeffs: new Map([[layout.tCol, ONE_RAT]]), rhs: ZERO_RAT, skillLevel: slKey });
        continue;
      }
      const row = makeSumRow(
        layout.tCol,
        ratFromNumber(threshold)!,
        layout.pColsBySkillLevel.get(slKey) ?? [],
        NEG_ONE,
      );
      rows.push({ ...row, skillLevel: slKey });
    }
  }
};

const addBookRow = ({ rows, ctx, ops, goal, layout }: ModelBuildState): void => {
  if (goal.book === undefined) {
    return;
  }
  const bookStock = itemStock(goal.book, ZERO_INCLUSIVE);
  const bookKey = stockKey(bookStock);
  const bookBound = ctx.finiteStockBounds.get(bookKey);
  if (bookBound === undefined) {
    return;
  }
  const coeffs = new Map<number, Rational>([[layout.tCol, ONE_RAT]]);
  for (let opIdx = 0; opIdx < ops.length; opIdx += 1) {
    for (const mint of ops[opIdx]!.mints) {
      if (mint.stock.dim === 'item' && mint.stock.type === goal.book && mint.amount.num > 0n) {
        addCoeff(coeffs, layout.opXCol[opIdx]!, negRat(mint.amount));
      }
    }
  }
  rows.push({ coeffs, rhs: bookBound, stock: bookStock, stockKey: bookKey });
};

const buildRationalModelFromSlice = (ctx: BalanceContext, goal: BalanceGoal, slice: RelevantSlice): RationalModel => {
  const { ops, relevantStocks, skillWindows, needed, unboundedCovered } = slice;
  const layout = assignColumns(ops, goal, needed, unboundedCovered);
  const rows: RationalRow[] = [{ coeffs: new Map([[layout.tCol, ONE_RAT]]), rhs: ONE_RAT }];
  const state: ModelBuildState = { ctx, ops, relevantStocks, goal, layout, rows };
  addAlternativeRows(state);
  addStockRows(state);
  addPracticeRows(state, skillWindows, unboundedCovered);
  addBookRow(state);
  return { numVars: layout.numVars, tCol: layout.tCol, rows };
};

const buildScaledTableau = (
  model: RationalModel,
  limits: BalanceLimits,
):
  | { readonly tableau: SparseTableau; readonly rowScales: readonly bigint[]; readonly scaleCol: number }
  | undefined => {
  const numRows = model.rows.length;
  const scaleCol = model.numVars + numRows;
  const columns = scaleCol + 1;
  const tableau: SparseTableau = {
    rows: Array.from({ length: numRows }, () => new Map<number, bigint>()),
    rhs: new Array<bigint>(numRows).fill(0n),
    colRows: Array.from({ length: columns }, () => new Set<number>()),
    objective: new Map<number, bigint>([
      [model.tCol, -1n],
      [scaleCol, 1n],
    ]),
    objectiveRhs: 0n,
    basis: Array.from({ length: numRows }, (_, r) => model.numVars + r),
    columns,
    nonZeros: 0,
    objectiveScaleCol: scaleCol,
  };
  const rowScales: bigint[] = [];
  for (let r = 0; r < numRows; r += 1) {
    const row = model.rows[r]!;
    let scale = row.rhs.den;
    for (const coeff of row.coeffs.values()) {
      scale = lcm(scale, coeff.den);
      if (bitLength(scale) > limits.maxBigIntBits) {
        return undefined;
      }
    }
    rowScales.push(scale);
    const scaledRhs = (scale / row.rhs.den) * row.rhs.num;
    if (bitLength(scaledRhs) > limits.maxBigIntBits) {
      return undefined;
    }
    tableau.rhs[r] = scaledRhs;
    for (const [col, coeff] of row.coeffs) {
      const scaled = (scale / coeff.den) * coeff.num;
      if (bitLength(scaled) > limits.maxBigIntBits) {
        return undefined;
      }
      setTableauCell(tableau, r, col, scaled);
    }
    setTableauCell(tableau, r, model.numVars + r, 1n);
    if (tableau.nonZeros > limits.maxNonZeros) {
      return undefined;
    }
  }
  return { tableau, rowScales, scaleCol };
};

const checkRowPrimal = (
  row: RationalRow,
  primal: readonly Rational[],
  maxBits: number,
): 'ok' | 'invalid' | 'magnitude' => {
  let lhs: Rational = ZERO_RAT;
  for (const [col, coeff] of row.coeffs) {
    const val = primal[col]!;
    if (val.num === 0n) {
      continue;
    }
    const term = ratMulBounded(coeff, val, maxBits);
    const next = term && ratAddReducedBounded(lhs, term, maxBits);
    if (!next) {
      return 'magnitude';
    }
    lhs = next;
  }
  return ratCompare(lhs, row.rhs) <= 0n ? 'ok' : 'invalid';
};

const verifyPrimal = (
  model: RationalModel,
  primal: readonly Rational[],
  maxBits: number,
): 'ok' | 'invalid' | 'magnitude' => {
  if (primal.length !== model.numVars || primal.some((v) => v.num < 0n)) {
    return 'invalid';
  }
  const tVal = primal[model.tCol]!;
  if (tVal.num !== tVal.den || tVal.num <= 0n) {
    return 'invalid';
  }
  for (const row of model.rows) {
    const status = checkRowPrimal(row, primal, maxBits);
    if (status !== 'ok') {
      return status;
    }
  }
  return 'ok';
};

const accumulateDualRow = (row: RationalRow, y: Rational, colSums: Rational[], maxBits: number): boolean => {
  for (const [col, coeff] of row.coeffs) {
    const term = ratMulBounded(y, coeff, maxBits);
    const next = term && ratAddReducedBounded(colSums[col]!, term, maxBits);
    if (!next) {
      return false;
    }
    colSums[col] = next;
  }
  return true;
};

const checkDualColumnBounds = (model: RationalModel, colSums: readonly Rational[]): boolean =>
  colSums.every((sum, col) => ratCompare(sum, col === model.tCol ? ONE_RAT : ZERO_RAT) >= 0n);

const verifyDual = (
  model: RationalModel,
  dual: readonly Rational[],
  maxBits: number,
): 'ok' | 'invalid' | 'magnitude' => {
  if (dual.length !== model.rows.length || dual.some((y) => y.num < 0n)) {
    return 'invalid';
  }
  const colSums = new Array<Rational>(model.numVars).fill(ZERO_RAT);
  let objSum: Rational = ZERO_RAT;
  for (let r = 0; r < model.rows.length; r += 1) {
    const y = dual[r]!;
    if (y.num === 0n) {
      continue;
    }
    const row = model.rows[r]!;
    const bTerm = row.rhs.num === 0n ? ZERO_RAT : ratMulBounded(y, row.rhs, maxBits);
    const nextObj = bTerm && ratAddReducedBounded(objSum, bTerm, maxBits);
    if (!(nextObj && accumulateDualRow(row, y, colSums, maxBits))) {
      return 'magnitude';
    }
    objSum = nextObj;
  }
  return ratCompare(objSum, ONE_RAT) < 0n && checkDualColumnBounds(model, colSums) ? 'ok' : 'invalid';
};

const extractScarceStocks = (model: RationalModel, dual: readonly Rational[]): Stock[] => {
  const weighted = new Map<string, { stock: Stock; weight: Rational }>();
  for (let r = 0; r < model.rows.length; r += 1) {
    const y = dual[r]!;
    const row = model.rows[r]!;
    if (y.num <= 0n || !row.stock || !row.stockKey) {
      continue;
    }
    const term = ratMul(y, row.rhs);
    const existing = weighted.get(row.stockKey);
    if (existing) {
      existing.weight = ratAdd(existing.weight, term);
    } else {
      weighted.set(row.stockKey, { stock: row.stock, weight: term });
    }
  }
  return [...weighted.entries()]
    .sort(([keyA, a], [keyB, b]) => {
      const cmp = ratCompare(b.weight, a.weight);
      if (cmp > 0n) {
        return 1;
      }
      if (cmp < 0n) {
        return -1;
      }
      return compareCodeUnits(keyA, keyB);
    })
    .map(([, entry]) => entry.stock);
};

type SimplexOutcome =
  | { readonly kind: 'reachedOne' }
  | { readonly kind: 'optimal'; readonly finalMult: bigint }
  | {
      readonly kind: 'internal';
      readonly reason: 'pivot-limit' | 'magnitude-limit' | 'invalid-certificate' | 'unbounded';
    };

const runSimplex = (tableau: SparseTableau, scaleCol: number, limits: BalanceLimits): SimplexOutcome => {
  for (let pivot = 0; pivot < limits.maxPivots; pivot += 1) {
    const mult = tableau.objective.get(scaleCol) ?? 0n;
    if (mult <= 0n) {
      return { kind: 'internal', reason: 'invalid-certificate' };
    }
    if (tableau.objectiveRhs >= mult) {
      return { kind: 'reachedOne' };
    }
    const entering = sparseEnteringColumn(tableau.objective, scaleCol);
    if (entering < 0) {
      return { kind: 'optimal', finalMult: mult };
    }
    const leaving = sparseLeavingRow(tableau, entering);
    if (leaving < 0) {
      return { kind: 'internal', reason: 'unbounded' };
    }
    if (!sparsePivot(tableau, entering, leaving, limits)) {
      return { kind: 'internal', reason: 'magnitude-limit' };
    }
  }
  const finalMult = tableau.objective.get(scaleCol) ?? 0n;
  if (finalMult <= 0n) {
    return { kind: 'internal', reason: 'invalid-certificate' };
  }
  return tableau.objectiveRhs >= finalMult ? { kind: 'reachedOne' } : { kind: 'internal', reason: 'pivot-limit' };
};

const verifyFeasibleResult = (
  verifyModel: RationalModel,
  tableau: SparseTableau,
  limits: BalanceLimits,
): BalanceResult => {
  const primal = new Array<Rational>(verifyModel.numVars).fill(ZERO_RAT);
  for (let r = 0; r < tableau.basis.length; r += 1) {
    const col = tableau.basis[r]!;
    if (col < verifyModel.numVars) {
      const coeff = tableau.rows[r]!.get(col) ?? 0n;
      if (coeff <= 0n) {
        return { kind: 'internal', reason: 'invalid-certificate' };
      }
      primal[col] = rat(tableau.rhs[r]!, coeff);
    }
  }
  if (limits.testTamper === 'primal') {
    primal[verifyModel.tCol] = { num: 2n, den: 1n };
  }
  const verdict = verifyPrimal(verifyModel, primal, limits.maxBigIntBits);
  if (verdict === 'ok') {
    return { kind: 'feasible' };
  }
  return { kind: 'internal', reason: verdict === 'magnitude' ? 'magnitude-limit' : 'invalid-certificate' };
};

const opTouchesActiveSkill = (op: Operation, activeSkillLevels: ReadonlySet<string>): boolean => {
  for (const award of op.awards) {
    if (award.gain !== 'unbounded' && award.gain.num <= 0n) {
      continue;
    }
    const prefix = `${award.skill}:`;
    for (const slKey of activeSkillLevels) {
      if (slKey.startsWith(prefix)) {
        const lvl = Number(slKey.slice(prefix.length));
        if (lvl >= award.from && lvl < award.tier) {
          return true;
        }
      }
    }
  }
  return false;
};

interface ActiveDualTargets {
  readonly activeStockDuals: ReadonlyMap<string, Rational>;
  readonly activeSkillDuals: ReadonlyMap<string, Rational>;
}

const collectActiveDualTargets = (verifyModel: RationalModel, dual: readonly Rational[]): ActiveDualTargets => {
  const activeStockDuals = new Map<string, Rational>();
  const activeSkillDuals = new Map<string, Rational>();
  for (let r = 0; r < verifyModel.rows.length; r += 1) {
    const y = dual[r]!;
    if (y.num <= 0n) {
      continue;
    }
    const row = verifyModel.rows[r]!;
    if (row.stockKey) {
      const prev = activeStockDuals.get(row.stockKey);
      activeStockDuals.set(row.stockKey, prev ? ratAdd(prev, y) : y);
    }
    if (row.skillLevel) {
      const prev = activeSkillDuals.get(row.skillLevel);
      activeSkillDuals.set(row.skillLevel, prev ? ratAdd(prev, y) : y);
    }
  }
  return { activeStockDuals, activeSkillDuals };
};

const opHasPositiveDualBenefit = (ctx: BalanceContext, op: Operation, targets: ActiveDualTargets): boolean => {
  if (targets.activeStockDuals.size > 0) {
    let touches = false;
    emitOpStockOutputs(ctx, op, (key) => {
      if (targets.activeStockDuals.has(key)) {
        touches = true;
      }
    });
    if (touches) {
      return true;
    }
  }
  return targets.activeSkillDuals.size > 0 && opTouchesActiveSkill(op, new Set(targets.activeSkillDuals.keys()));
};

const addBoundedProduct = (acc: Rational, y: Rational, mult: Rational, maxBits: number): Rational | undefined => {
  const prod = ratMulBounded(y, mult, maxBits);
  return prod ? ratAddReducedBounded(acc, prod, maxBits) : undefined;
};

const dualOpMintAndEmptyBenefit = (
  ctx: BalanceContext,
  op: Operation,
  activeStockDuals: ReadonlyMap<string, Rational>,
  maxBits: number,
): Rational | undefined => {
  let benefit: Rational = ZERO_RAT;
  for (const m of op.mints) {
    let ok = true;
    emitMintStockOutputs(ctx, m, (key) => {
      const y = ok ? activeStockDuals.get(key) : undefined;
      if (!y) {
        return;
      }
      const next = addBoundedProduct(benefit, y, m.amount, maxBits);
      if (next) {
        benefit = next;
      } else {
        ok = false;
      }
    });
    if (!ok) {
      return undefined;
    }
  }
  for (const e of op.empties) {
    const y = activeStockDuals.get(stockKey(emptyVesselStock(e.vessel)));
    if (y) {
      const next = addBoundedProduct(benefit, y, e.credit, maxBits);
      if (!next) {
        return undefined;
      }
      benefit = next;
    }
  }
  return benefit;
};

const singleTransitionBenefit = (
  ctx: BalanceContext,
  tr: Operation['transitions'][number],
  activeStockDuals: ReadonlyMap<string, Rational>,
  maxBits: number,
): Rational | undefined => {
  let acc: Rational = ZERO_RAT;
  for (const th of (ctx.itemThresholds.get(tr.type) ?? [ZERO_INCLUSIVE]).slice(1)) {
    const y = meetsThreshold(tr.ceiling, th) ? activeStockDuals.get(stockKey(itemStock(tr.type, th))) : undefined;
    if (y) {
      const next = addBoundedProduct(acc, y, ONE_RAT, maxBits);
      if (!next) {
        return undefined;
      }
      acc = next;
    }
  }
  const yOpp = activeStockDuals.get(stockKey(tr.opportunity));
  return yOpp ? addBoundedProduct(acc, yOpp, NEG_ONE, maxBits) : acc;
};

const dualOpTransitionBenefit = (
  ctx: BalanceContext,
  op: Operation,
  activeStockDuals: ReadonlyMap<string, Rational>,
  maxBits: number,
): Rational | undefined => {
  let benefit: Rational = ZERO_RAT;
  for (const tr of op.transitions) {
    const term = singleTransitionBenefit(ctx, tr, activeStockDuals, maxBits);
    const next = term && ratAddReducedBounded(benefit, term, maxBits);
    if (!next) {
      return undefined;
    }
    benefit = next;
  }
  return benefit;
};

const maxAwardSkillDual = (
  award: Operation['awards'][number],
  activeSkillDuals: ReadonlyMap<string, Rational>,
): Rational => {
  let maxY: Rational = ZERO_RAT;
  const prefix = `${award.skill}:`;
  for (const [slKey, y] of activeSkillDuals) {
    if (slKey.startsWith(prefix)) {
      const lvl = Number(slKey.slice(prefix.length));
      if (lvl >= award.from && lvl < award.tier && ratCompare(y, maxY) > 0n) {
        maxY = y;
      }
    }
  }
  return maxY;
};

const dualOpAwardBenefit = (
  op: Operation,
  activeSkillDuals: ReadonlyMap<string, Rational>,
  maxBits: number,
): Rational | undefined => {
  let benefit: Rational = ZERO_RAT;
  for (const award of op.awards) {
    const maxY = maxAwardSkillDual(award, activeSkillDuals);
    if (maxY.num > 0n) {
      if (award.gain === 'unbounded') {
        return undefined;
      }
      const next = addBoundedProduct(benefit, maxY, award.gain, maxBits);
      if (!next) {
        return undefined;
      }
      benefit = next;
    }
  }
  return benefit;
};

const dualOpBenefit = (
  ctx: BalanceContext,
  op: Operation,
  targets: ActiveDualTargets,
  maxBits: number,
): Rational | undefined => {
  const b1 = dualOpMintAndEmptyBenefit(ctx, op, targets.activeStockDuals, maxBits);
  const b2 = b1 && dualOpTransitionBenefit(ctx, op, targets.activeStockDuals, maxBits);
  const b12 = b1 && b2 && ratAddReducedBounded(b1, b2, maxBits);
  const b3 = b12 && dualOpAwardBenefit(op, targets.activeSkillDuals, maxBits);
  return b12 && b3 ? ratAddReducedBounded(b12, b3, maxBits) : undefined;
};

const dualAltNetCost = (
  ctx: BalanceContext,
  alt: Operation['consumes'][number]['alternatives'][number],
  activeStockDuals: ReadonlyMap<string, Rational>,
  maxBits: number,
): Rational | undefined => {
  let net: Rational = ZERO_RAT;
  let ok = true;
  expandDemand(ctx, alt, (key, amount) => {
    const y = ok ? activeStockDuals.get(key) : undefined;
    if (!y) {
      return;
    }
    const next = addBoundedProduct(net, y, amount, maxBits);
    if (next) {
      net = next;
    } else {
      ok = false;
    }
  });
  for (const e of alt.empties ?? []) {
    const y = ok ? activeStockDuals.get(stockKey(emptyVesselStock(e.vessel))) : undefined;
    if (y) {
      const next = addBoundedProduct(net, y, negRat(e.credit), maxBits);
      if (next) {
        net = next;
      } else {
        ok = false;
      }
    }
  }
  return ok ? net : undefined;
};

const dualGroupMinCost = (
  ctx: BalanceContext,
  group: Operation['consumes'][number],
  activeStockDuals: ReadonlyMap<string, Rational>,
  maxBits: number,
): Rational | undefined => {
  let best: Rational | undefined;
  for (const alt of group.alternatives) {
    const altNet = dualAltNetCost(ctx, alt, activeStockDuals, maxBits);
    if (!altNet) {
      return undefined;
    }
    if (!best || ratCompare(altNet, best) < 0n) {
      best = altNet;
    }
  }
  return best;
};

const omittedOpSatisfiesDual = (
  ctx: BalanceContext,
  op: Operation,
  targets: ActiveDualTargets,
  maxBits: number,
): boolean => {
  if (!opHasPositiveDualBenefit(ctx, op, targets)) {
    return true;
  }
  const benefit = dualOpBenefit(ctx, op, targets, maxBits);
  if (!benefit) {
    return false;
  }
  let minCost: Rational = ZERO_RAT;
  for (const group of op.consumes) {
    if (group.alternatives.length === 0) {
      return true;
    }
    const best = dualGroupMinCost(ctx, group, targets.activeStockDuals, maxBits);
    const next = best && ratAddReducedBounded(minCost, best, maxBits);
    if (!next) {
      return false;
    }
    minCost = next;
  }
  return ratCompare(minCost, benefit) >= 0n;
};

const omittedOpsSatisfyDual = (params: {
  readonly ctx: BalanceContext;
  readonly verifyModel: RationalModel;
  readonly dual: readonly Rational[];
  readonly includedOpIds: ReadonlySet<string>;
  readonly maxBits: number;
}): boolean => {
  const { ctx, verifyModel, dual, includedOpIds, maxBits } = params;
  const targets = collectActiveDualTargets(verifyModel, dual);
  if (targets.activeStockDuals.size === 0 && targets.activeSkillDuals.size === 0) {
    return true;
  }
  const ops = ctx.getAdmittedOps?.() ?? ctx.admittedOps;
  for (const op of ops) {
    if (op.id !== ctx.excludeOpId && !includedOpIds.has(op.id) && !omittedOpSatisfiesDual(ctx, op, targets, maxBits)) {
      return false;
    }
  }
  return true;
};

const verifyShortfallResult = (params: {
  ctx: BalanceContext;
  verifyModel: RationalModel;
  includedOpIds: ReadonlySet<string>;
  tableau: SparseTableau;
  rowScales: readonly bigint[];
  finalMult: bigint;
  limits: BalanceLimits;
}): BalanceResult => {
  const { ctx, verifyModel, includedOpIds, tableau, rowScales, finalMult, limits } = params;
  const dual: Rational[] = [];
  for (let r = 0; r < verifyModel.rows.length; r += 1) {
    const objSlack = tableau.objective.get(verifyModel.numVars + r) ?? 0n;
    const scale = limits.testTamper === 'rowScale' && objSlack > 0n ? rowScales[r]! + 1n : rowScales[r]!;
    dual.push(rat(scale * objSlack, finalMult));
  }
  if (limits.testTamper === 'dual' && dual.length > 0) {
    const posIdx = dual.findIndex((y) => y.num > 0n);
    if (posIdx >= 0) {
      dual[posIdx] = ZERO_RAT;
    } else {
      dual[0] = ONE_RAT;
    }
  }
  const verdict = verifyDual(verifyModel, dual, limits.maxBigIntBits);
  if (verdict === 'ok') {
    if (!omittedOpsSatisfyDual({ ctx, verifyModel, dual, includedOpIds, maxBits: limits.maxBigIntBits })) {
      return { kind: 'internal', reason: 'invalid-certificate' };
    }
    return { kind: 'shortfall', scarce: extractScarceStocks(verifyModel, dual) };
  }
  return { kind: 'internal', reason: verdict === 'magnitude' ? 'magnitude-limit' : 'invalid-certificate' };
};

const EMPTY_OP_IDS: ReadonlySet<string> = new Set();

export const solveBalanceTracked = (ctx: BalanceContext, goal: BalanceGoal): TrackedBalanceResult => {
  const limits = ctx.limits ?? DEFAULT_BALANCE_LIMITS;
  if (!(limits.testSkipFastPath || limits.testTamper) && tryFastPath(ctx, goal)) {
    return { result: { kind: 'feasible' }, touchedOpIds: EMPTY_OP_IDS };
  }
  const index = ctx.getProducerIndex?.() ?? ctx.producerIndex ?? buildBalanceProducerIndex(ctx);
  const slice = collectRelevantSlice(ctx, goal, index);
  const built = buildScaledTableau(buildRationalModelFromSlice(ctx, goal, slice), limits);
  if (!built) {
    return { result: { kind: 'internal', reason: 'magnitude-limit' }, touchedOpIds: slice.touchedOpIds };
  }
  const outcome = runSimplex(built.tableau, built.scaleCol, limits);
  if (outcome.kind === 'internal') {
    return { result: outcome, touchedOpIds: slice.touchedOpIds };
  }
  const verifyModel = buildRationalModelFromSlice(ctx, goal, slice);
  const result =
    outcome.kind === 'reachedOne'
      ? verifyFeasibleResult(verifyModel, built.tableau, limits)
      : verifyShortfallResult({
          ctx,
          verifyModel,
          includedOpIds: slice.opIds,
          tableau: built.tableau,
          rowScales: built.rowScales,
          finalMult: outcome.finalMult,
          limits,
        });
  return { result, touchedOpIds: slice.touchedOpIds };
};

export const solveBalance = (ctx: BalanceContext, goal: BalanceGoal): BalanceResult =>
  solveBalanceTracked(ctx, goal).result;
