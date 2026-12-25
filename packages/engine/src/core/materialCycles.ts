export interface MaterialChoice {
  item: string;
  count: number;
}

export interface MaterialOperationContributor {
  readonly owner: string;
  readonly section: 'items' | 'recipes';
  readonly id: string;
  readonly path: string;
}

export interface SharedOperationWeight {
  readonly groupKey: string;
  readonly linearOps: number;
  readonly nonZeros: number;
  readonly heaviestOp: MaterialOperation;
}

export interface SharedOperationAttribution {
  readonly owner: string;
  readonly linearOps: number;
  readonly nonZeros: number;
  readonly heaviestLinearOps: number;
  readonly heaviestNonZeros: number;
  readonly resolveOrigin: () => MaterialOperation;
}

export type SharedOperationDistributor = (
  weights: readonly SharedOperationWeight[],
) => readonly SharedOperationAttribution[];

export interface MaterialOperation {
  balance: ReadonlyMap<string, bigint>;
  /** Optional alternative input groups; each run consumes one chosen alternative from every group. */
  groups?: readonly (readonly MaterialChoice[])[] | undefined;
  section: 'items' | 'recipes';
  id: string;
  path: string;
  /** Optional provenance group (such as source file) used to attribute cumulative solver limits. */
  owner?: string | undefined;
  /**
   * Optional shared provenance contributors for world-recovery operations reached by multiple sources.
   * Solver-limit ranking splits this operation's weight equally across every contributor.
   */
  sharedOwners?: readonly MaterialOperationContributor[] | undefined;
  /**
   * Optional lazy shared-provenance group key resolved only when a solver limit is actually hit via
   * `MaterialCycleLimits.distributeShared`, avoiding upfront contributor materialization.
   */
  sharedGroupKey?: string | undefined;
  /** Marks world-recovery operations (block/furniture/boarding) so direct participating ops always lead gain witnesses. */
  isWorldRecovery?: boolean | undefined;
}

export type MaterialCycleResult =
  | { kind: 'balanced' }
  | { kind: 'gain'; operations: MaterialOperation[] }
  | { kind: 'limit'; operations: MaterialOperation[] };

export interface MaterialCycleLimits {
  maxOperations: number;
  maxStocks: number;
  maxPivots: number;
  maxNonZeros: number;
  maxBigIntBits: number;
  distributeShared?: SharedOperationDistributor | undefined;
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

interface GroupChoiceRef {
  readonly opIndex: number;
  readonly groupIndex: number;
  readonly choiceIndex: number;
}

interface StructuredPruneState {
  readonly ops: StructuredOp[];
  readonly producers: Map<string, number>;
  readonly negWatchers: Map<string, number[]>;
  readonly groupWatchers: Map<string, GroupChoiceRef[]>;
  readonly alive: Uint8Array;
  readonly groupLiveCount: Int32Array;
  readonly groupAliveCount: Int32Array[];
  readonly groupChoiceDead: Uint8Array[];
  readonly groupChoiceOffset: Int32Array[];
  readonly groupInlined: Uint8Array[];
  readonly deadStocks: string[];
  readonly singletons: { readonly opIndex: number; readonly groupIndex: number }[];
}

const addWatcher = (watchers: Map<string, number[]>, stock: string, opIndex: number): void => {
  const list = watchers.get(stock);
  if (list) {
    list.push(opIndex);
  } else {
    watchers.set(stock, [opIndex]);
  }
};

const addGroupWatcher = (groupWatchers: Map<string, GroupChoiceRef[]>, stock: string, ref: GroupChoiceRef): void => {
  const list = groupWatchers.get(stock);
  if (list) {
    list.push(ref);
  } else {
    groupWatchers.set(stock, [ref]);
  }
};

const indexOpGroupsForPrune = (
  opIndex: number,
  groups: readonly MaterialChoice[][],
  groupWatchers: Map<string, GroupChoiceRef[]>,
): { readonly aliveCounts: Int32Array; readonly choiceDead: Uint8Array; readonly choiceOffset: Int32Array } => {
  const aliveCounts = new Int32Array(groups.length);
  const choiceOffset = new Int32Array(groups.length);
  let totalChoices = 0;
  for (let g = 0; g < groups.length; g += 1) {
    const group = groups[g]!;
    aliveCounts[g] = group.length;
    choiceOffset[g] = totalChoices;
    for (let c = 0; c < group.length; c += 1) {
      addGroupWatcher(groupWatchers, group[c]!.item, { opIndex, groupIndex: g, choiceIndex: c });
    }
    totalChoices += group.length;
  }
  return { aliveCounts, choiceDead: new Uint8Array(totalChoices), choiceOffset };
};

const indexOpBalanceForPrune = (
  opIndex: number,
  balance: ReadonlyMap<string, bigint>,
  producers: Map<string, number>,
  negWatchers: Map<string, number[]>,
): void => {
  for (const [stock, n] of balance) {
    if (n > 0n) {
      producers.set(stock, (producers.get(stock) ?? 0) + 1);
    } else if (n < 0n) {
      addWatcher(negWatchers, stock, opIndex);
    }
  }
};

const collectInitialDeadStocks = (
  producers: ReadonlyMap<string, number>,
  negWatchers: ReadonlyMap<string, number[]>,
  groupWatchers: ReadonlyMap<string, GroupChoiceRef[]>,
): string[] => {
  const deadStocks: string[] = [];
  const seenDead = new Set<string>();
  for (const keys of [negWatchers.keys(), groupWatchers.keys()]) {
    for (const stock of keys) {
      if (!(producers.has(stock) || seenDead.has(stock))) {
        seenDead.add(stock);
        deadStocks.push(stock);
      }
    }
  }
  return deadStocks;
};

const buildStructuredPruneState = (ops: StructuredOp[]): StructuredPruneState => {
  const producers = new Map<string, number>();
  const negWatchers = new Map<string, number[]>();
  const groupWatchers = new Map<string, GroupChoiceRef[]>();
  const alive = new Uint8Array(ops.length).fill(1);
  const groupLiveCount = new Int32Array(ops.length);
  const groupAliveCount: Int32Array[] = [];
  const groupChoiceDead: Uint8Array[] = [];
  const groupChoiceOffset: Int32Array[] = [];
  const groupInlined: Uint8Array[] = [];
  for (let i = 0; i < ops.length; i += 1) {
    const op = ops[i]!;
    indexOpBalanceForPrune(i, op.balance, producers, negWatchers);
    groupLiveCount[i] = op.groups.length;
    const indexed = indexOpGroupsForPrune(i, op.groups, groupWatchers);
    groupAliveCount.push(indexed.aliveCounts);
    groupChoiceDead.push(indexed.choiceDead);
    groupChoiceOffset.push(indexed.choiceOffset);
    groupInlined.push(new Uint8Array(op.groups.length));
  }
  const deadStocks = collectInitialDeadStocks(producers, negWatchers, groupWatchers);
  return {
    ops,
    producers,
    negWatchers,
    groupWatchers,
    alive,
    groupLiveCount,
    groupAliveCount,
    groupChoiceDead,
    groupChoiceOffset,
    groupInlined,
    deadStocks,
    singletons: [],
  };
};

const decrementStructuredProducer = (state: StructuredPruneState, stock: string): void => {
  const next = (state.producers.get(stock) ?? 0) - 1;
  if (next > 0) {
    state.producers.set(stock, next);
    return;
  }
  state.producers.delete(stock);
  state.deadStocks.push(stock);
};

const killStructuredOp = (state: StructuredPruneState, opIndex: number): void => {
  if (!state.alive[opIndex]) {
    return;
  }
  state.alive[opIndex] = 0;
  for (const [stock, qty] of state.ops[opIndex]!.balance) {
    if (qty > 0n) {
      decrementStructuredProducer(state, stock);
    }
  }
};

const markStructuredGroupChoiceDead = (state: StructuredPruneState, ref: GroupChoiceRef): void => {
  const { opIndex, groupIndex, choiceIndex } = ref;
  if (!state.alive[opIndex] || state.groupInlined[opIndex]![groupIndex]) {
    return;
  }
  const deadSlot = state.groupChoiceOffset[opIndex]![groupIndex]! + choiceIndex;
  const deadFlags = state.groupChoiceDead[opIndex]!;
  if (deadFlags[deadSlot]) {
    return;
  }
  deadFlags[deadSlot] = 1;
  const rem = state.groupAliveCount[opIndex]![groupIndex]! - 1;
  state.groupAliveCount[opIndex]![groupIndex] = rem;
  if (rem === 0) {
    killStructuredOp(state, opIndex);
  } else if (rem === 1) {
    state.singletons.push({ opIndex, groupIndex });
  }
};

const processDeadStructuredStock = (state: StructuredPruneState, stock: string): void => {
  const negs = state.negWatchers.get(stock);
  if (negs) {
    state.negWatchers.delete(stock);
    for (const opIndex of negs) {
      if (state.alive[opIndex] && (state.ops[opIndex]!.balance.get(stock) ?? 0n) < 0n) {
        killStructuredOp(state, opIndex);
      }
    }
  }
  const refs = state.groupWatchers.get(stock);
  if (!refs) {
    return;
  }
  state.groupWatchers.delete(stock);
  for (const ref of refs) {
    markStructuredGroupChoiceDead(state, ref);
  }
};

const findSoleSurvivingChoice = (
  state: StructuredPruneState,
  opIndex: number,
  groupIndex: number,
): MaterialChoice | undefined => {
  const group = state.ops[opIndex]!.groups[groupIndex]!;
  const base = state.groupChoiceOffset[opIndex]![groupIndex]!;
  const deadFlags = state.groupChoiceDead[opIndex]!;
  for (let c = 0; c < group.length; c += 1) {
    if (!deadFlags[base + c]) {
      return group[c]!;
    }
  }
  return undefined;
};

const inlineSingletonGroup = (state: StructuredPruneState, opIndex: number, groupIndex: number): void => {
  if (!state.alive[opIndex] || state.groupInlined[opIndex]![groupIndex]) {
    return;
  }
  if (state.groupAliveCount[opIndex]![groupIndex]! <= 0) {
    killStructuredOp(state, opIndex);
    return;
  }
  state.groupInlined[opIndex]![groupIndex] = 1;
  state.groupLiveCount[opIndex] = state.groupLiveCount[opIndex]! - 1;
  const only = findSoleSurvivingChoice(state, opIndex, groupIndex);
  if (!only) {
    killStructuredOp(state, opIndex);
    return;
  }
  const op = state.ops[opIndex]!;
  const wasPositive = (op.balance.get(only.item) ?? 0n) > 0n;
  addBalance(op.balance, only.item, -BigInt(only.count));
  const nextVal = op.balance.get(only.item) ?? 0n;
  if (wasPositive && nextVal <= 0n) {
    decrementStructuredProducer(state, only.item);
  }
  if (nextVal < 0n) {
    if (!state.producers.has(only.item)) {
      killStructuredOp(state, opIndex);
      return;
    }
    addWatcher(state.negWatchers, only.item, opIndex);
  }
  if (op.balance.size === 0 && state.groupLiveCount[opIndex] === 0) {
    killStructuredOp(state, opIndex);
  }
};

const compactSurvivingGroups = (state: StructuredPruneState, opIndex: number): MaterialChoice[][] => {
  const op = state.ops[opIndex]!;
  const inlined = state.groupInlined[opIndex]!;
  const deadFlags = state.groupChoiceDead[opIndex]!;
  const offsets = state.groupChoiceOffset[opIndex]!;
  const nextGroups: MaterialChoice[][] = [];
  for (let g = 0; g < op.groups.length; g += 1) {
    if (inlined[g]) {
      continue;
    }
    const group = op.groups[g]!;
    const base = offsets[g]!;
    const surviving: MaterialChoice[] = [];
    for (let c = 0; c < group.length; c += 1) {
      if (!deadFlags[base + c]) {
        surviving.push(group[c]!);
      }
    }
    nextGroups.push(surviving);
  }
  return nextGroups;
};

/**
 * Inlines singleton component groups and removes operations and alternatives that require a stock
 * no surviving operation can produce, tracking live alternatives incrementally in O(V + E) time.
 */
const pruneStructured = (all: readonly MaterialOperation[]): StructuredOp[] => {
  const ops = all.map(toStructuredOp);
  const state = buildStructuredPruneState(ops);
  for (let i = 0; i < ops.length; i += 1) {
    if (ops[i]!.balance.size === 0 && state.groupLiveCount[i] === 0) {
      killStructuredOp(state, i);
    }
  }
  while (state.deadStocks.length > 0 || state.singletons.length > 0) {
    while (state.deadStocks.length > 0) {
      processDeadStructuredStock(state, state.deadStocks.pop()!);
    }
    if (state.singletons.length > 0) {
      const { opIndex, groupIndex } = state.singletons.pop()!;
      inlineSingletonGroup(state, opIndex, groupIndex);
    }
  }
  const kept: StructuredOp[] = [];
  for (let i = 0; i < ops.length; i += 1) {
    if (!state.alive[i]) {
      continue;
    }
    const op = ops[i]!;
    op.groups = compactSurvivingGroups(state, i);
    kept.push(op);
  }
  return kept;
};

interface LinearizeState {
  operations: LinearOp[];
  virtualStocks: Set<string>;
  nextVirtual: number;
}

interface LazyOriginRef {
  op?: MaterialOperation | undefined;
  resolveOrigin?: (() => MaterialOperation) | undefined;
}

const resolveLazyOrigin = (ref: LazyOriginRef): MaterialOperation => {
  if (!ref.op) {
    ref.op = ref.resolveOrigin!();
  }
  return ref.op;
};

interface OwnerLinearStats {
  total: number;
  heaviest: LazyOriginRef & { count: number };
}

const structuredLinearOpCount = (structured: StructuredOp): number => {
  if (structured.groups.length === 0) {
    return structured.balance.size > 0 ? 1 : 0;
  }
  let count = 1;
  for (const group of structured.groups) {
    count += group.length;
  }
  return count;
};

const compareCodeUnits = (a: string, b: string): number => {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
};

const compareOriginTie = (
  a: Pick<MaterialOperation, 'section' | 'id' | 'path'>,
  b: Pick<MaterialOperation, 'section' | 'id' | 'path'>,
): number => {
  const sectionRank = (b.section === 'recipes' ? 1 : 0) - (a.section === 'recipes' ? 1 : 0);
  if (sectionRank !== 0) {
    return sectionRank;
  }
  return compareCodeUnits(a.section, b.section) || compareCodeUnits(a.id, b.id) || compareCodeUnits(a.path, b.path);
};

const contributorOperation = (
  base: MaterialOperation,
  contributor: MaterialOperationContributor,
): MaterialOperation => ({
  balance: base.balance,
  ...(base.groups ? { groups: base.groups } : {}),
  section: contributor.section,
  id: contributor.id,
  path: contributor.path,
  owner: contributor.owner,
});

const isHeavierOrigin = (
  candidate: LazyOriginRef,
  count: number,
  current: LazyOriginRef & { count: number },
): boolean => {
  if (count !== current.count) {
    return count > current.count;
  }
  return compareOriginTie(resolveLazyOrigin(candidate), resolveLazyOrigin(current)) < 0;
};

const recordOwnerStats = (
  stats: Map<string, OwnerLinearStats>,
  key: string,
  ref: LazyOriginRef,
  count: number,
): void => {
  const existing = stats.get(key);
  if (!existing) {
    stats.set(key, { total: count, heaviest: { ...ref, count } });
    return;
  }
  existing.total += count;
  if (isHeavierOrigin(ref, count, existing.heaviest)) {
    existing.heaviest = { ...ref, count };
  }
};

type SharedLinearAgg = Map<
  readonly MaterialOperationContributor[],
  { total: number; heaviest: { op: MaterialOperation; count: number } }
>;

type GroupLinearAgg = Map<string, { total: number; heaviest: { op: MaterialOperation; count: number } }>;

interface LinearOwnerCollector {
  readonly stats: Map<string, OwnerLinearStats>;
  readonly sharedAgg: SharedLinearAgg;
  readonly groupAgg: GroupLinearAgg;
}

const recordStructuredOpOwners = (
  collector: LinearOwnerCollector,
  op: MaterialOperation,
  info: { readonly count: number; readonly fallbackKey: string },
): void => {
  const { count, fallbackKey } = info;
  if (op.sharedGroupKey !== undefined) {
    const existing = collector.groupAgg.get(op.sharedGroupKey);
    if (!existing) {
      collector.groupAgg.set(op.sharedGroupKey, { total: count, heaviest: { op, count } });
      return;
    }
    existing.total += count;
    if (isHeavierOrigin({ op }, count, existing.heaviest)) {
      existing.heaviest = { op, count };
    }
    return;
  }
  if (op.sharedOwners && op.sharedOwners.length > 0) {
    const existing = collector.sharedAgg.get(op.sharedOwners);
    if (!existing) {
      collector.sharedAgg.set(op.sharedOwners, { total: count, heaviest: { op, count } });
      return;
    }
    existing.total += count;
    if (isHeavierOrigin({ op }, count, existing.heaviest)) {
      existing.heaviest = { op, count };
    }
    return;
  }
  recordOwnerStats(collector.stats, op.owner ?? fallbackKey, { op }, count);
};

const mergeOwnerLinearShare = (
  stats: Map<string, OwnerLinearStats>,
  owner: string,
  ref: LazyOriginRef,
  share: { readonly total: number; readonly heaviestCount: number },
): void => {
  const existing = stats.get(owner);
  if (!existing) {
    stats.set(owner, { total: share.total, heaviest: { ...ref, count: share.heaviestCount } });
    return;
  }
  existing.total += share.total;
  if (isHeavierOrigin(ref, share.heaviestCount, existing.heaviest)) {
    existing.heaviest = { ...ref, count: share.heaviestCount };
  }
};

const flushGroupLinearOwners = (
  stats: Map<string, OwnerLinearStats>,
  groupAgg: GroupLinearAgg,
  distributeShared?: SharedOperationDistributor,
): boolean => {
  if (groupAgg.size === 0 || !distributeShared) {
    return false;
  }
  const weights: SharedOperationWeight[] = [];
  for (const [groupKey, agg] of groupAgg) {
    weights.push({ groupKey, linearOps: agg.total, nonZeros: agg.total, heaviestOp: agg.heaviest.op });
  }
  for (const entry of distributeShared(weights)) {
    mergeOwnerLinearShare(
      stats,
      entry.owner,
      { resolveOrigin: entry.resolveOrigin },
      { total: entry.linearOps, heaviestCount: entry.heaviestLinearOps },
    );
  }
  return true;
};

const flushSharedLinearOwners = (
  collector: LinearOwnerCollector,
  distributeShared?: SharedOperationDistributor,
): boolean => {
  for (const [sharedOwners, agg] of collector.sharedAgg) {
    const divisor = sharedOwners.length;
    const share = { total: agg.total / divisor, heaviestCount: agg.heaviest.count / divisor };
    for (const contributor of sharedOwners) {
      mergeOwnerLinearShare(
        collector.stats,
        contributor.owner,
        { op: contributorOperation(agg.heaviest.op, contributor) },
        share,
      );
    }
  }
  return flushGroupLinearOwners(collector.stats, collector.groupAgg, distributeShared);
};

const compareOwnerLinearStats = (a: OwnerLinearStats, b: OwnerLinearStats): number => {
  if (b.total !== a.total) {
    return b.total - a.total;
  }
  if (b.heaviest.count !== a.heaviest.count) {
    return b.heaviest.count - a.heaviest.count;
  }
  return compareOriginTie(resolveLazyOrigin(a.heaviest), resolveLazyOrigin(b.heaviest));
};

const rankOwnerStats = (
  stats: ReadonlyMap<string, OwnerLinearStats>,
  singleLazyWinner: boolean,
): MaterialOperation[] => {
  if (singleLazyWinner) {
    let best: OwnerLinearStats | undefined;
    for (const candidate of stats.values()) {
      if (!best || compareOwnerLinearStats(candidate, best) < 0) {
        best = candidate;
      }
    }
    return best ? [resolveLazyOrigin(best.heaviest)] : [];
  }
  return [...stats.values()].sort(compareOwnerLinearStats).map(({ heaviest }) => resolveLazyOrigin(heaviest));
};

const accumulateComponentLinearTotals = (
  component: readonly StructuredOp[],
  totals: Map<string, number>,
  sharedTotals: Map<readonly MaterialOperationContributor[], number>,
  groupTotals: Map<string, { total: number; op: MaterialOperation }>,
): void => {
  for (const op of component) {
    const count = structuredLinearOpCount(op);
    if (count <= 0) {
      continue;
    }
    if (op.origin.sharedGroupKey !== undefined) {
      const existing = groupTotals.get(op.origin.sharedGroupKey);
      if (existing) {
        existing.total += count;
      } else {
        groupTotals.set(op.origin.sharedGroupKey, { total: count, op: op.origin });
      }
    } else if (op.origin.sharedOwners && op.origin.sharedOwners.length > 0) {
      sharedTotals.set(op.origin.sharedOwners, (sharedTotals.get(op.origin.sharedOwners) ?? 0) + count);
    } else if (op.origin.owner !== undefined) {
      totals.set(op.origin.owner, (totals.get(op.origin.owner) ?? 0) + count);
    }
  }
};

const globalOwnerLinearTotals = (
  components: readonly (readonly StructuredOp[])[],
  distributeShared?: SharedOperationDistributor,
): Map<string, number> => {
  const totals = new Map<string, number>();
  const sharedTotals = new Map<readonly MaterialOperationContributor[], number>();
  const groupTotals = new Map<string, { total: number; op: MaterialOperation }>();
  for (const component of components) {
    accumulateComponentLinearTotals(component, totals, sharedTotals, groupTotals);
  }
  for (const [sharedOwners, total] of sharedTotals) {
    const share = total / sharedOwners.length;
    for (const contributor of sharedOwners) {
      totals.set(contributor.owner, (totals.get(contributor.owner) ?? 0) + share);
    }
  }
  if (groupTotals.size > 0 && distributeShared) {
    const weights: SharedOperationWeight[] = [];
    for (const [groupKey, { total, op }] of groupTotals) {
      weights.push({ groupKey, linearOps: total, nonZeros: total, heaviestOp: op });
    }
    for (const entry of distributeShared(weights)) {
      totals.set(entry.owner, (totals.get(entry.owner) ?? 0) + entry.linearOps);
    }
  }
  return totals;
};

const hasExplicitProvenance = (origin: MaterialOperation): boolean =>
  origin.owner !== undefined || Boolean(origin.sharedOwners?.length) || origin.sharedGroupKey !== undefined;

const rankStructuredComponentOrigins = (
  structuredComponent: readonly StructuredOp[],
  allComponents: readonly (readonly StructuredOp[])[],
  distributeShared?: SharedOperationDistributor,
): MaterialOperation[] => {
  if (structuredComponent.some(({ origin }) => hasExplicitProvenance(origin))) {
    const globalTotals = globalOwnerLinearTotals(allComponents, distributeShared);
    const collector: LinearOwnerCollector = { stats: new Map(), sharedAgg: new Map(), groupAgg: new Map() };
    for (const op of structuredComponent) {
      const count = structuredLinearOpCount(op);
      if (count <= 0) {
        continue;
      }
      const fallbackKey = `${op.origin.section}:${op.origin.id}`;
      recordStructuredOpOwners(collector, op.origin, { count, fallbackKey });
    }
    const usedLazy = flushSharedLinearOwners(collector, distributeShared);
    for (const [key, entry] of collector.stats) {
      entry.total = globalTotals.get(key) ?? entry.total;
    }
    return rankOwnerStats(collector.stats, usedLazy);
  }
  const counts = new Map<MaterialOperation, number>();
  for (const op of structuredComponent) {
    const count = structuredLinearOpCount(op);
    if (count > 0) {
      counts.set(op.origin, (counts.get(op.origin) ?? 0) + count);
    }
  }
  return [...counts.entries()]
    .sort(([opA, countA], [opB, countB]) => {
      if (countB !== countA) {
        return countB - countA;
      }
      return compareOriginTie(opA, opB);
    })
    .map(([origin]) => origin);
};

const rankGlobalLinearOwners = (
  components: readonly (readonly StructuredOp[])[],
  distributeShared?: SharedOperationDistributor,
): MaterialOperation[] => {
  const collector: LinearOwnerCollector = { stats: new Map(), sharedAgg: new Map(), groupAgg: new Map() };
  for (let componentIndex = 0; componentIndex < components.length; componentIndex += 1) {
    const fallbackKey = `@comp:${componentIndex}`;
    for (const op of components[componentIndex]!) {
      const count = structuredLinearOpCount(op);
      if (count > 0) {
        recordStructuredOpOwners(collector, op.origin, { count, fallbackKey });
      }
    }
  }
  const usedLazy = flushSharedLinearOwners(collector, distributeShared);
  return rankOwnerStats(collector.stats, usedLazy);
};

const appendLinearOp = (structured: StructuredOp, state: LinearizeState, maxOperations: number): boolean => {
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

type LinearizeResult =
  | {
      readonly ok: true;
      readonly operations: LinearOp[];
      readonly virtualStocks: Set<string>;
    }
  | { readonly ok: false };

/**
 * Encodes multi-alternative groups as an exact linear extended formulation: each group j gets one
 * virtual stock (weight 0 in the objective) consumed by the recipe and produced by each surviving
 * alternative. This preserves the feasible cone of the Cartesian expansion in linear size.
 */
const linearizeOperations = (structured: readonly StructuredOp[], limits: MaterialCycleLimits): LinearizeResult => {
  const state: LinearizeState = {
    operations: [],
    virtualStocks: new Set<string>(),
    nextVirtual: 0,
  };
  for (const op of structured) {
    if (!appendLinearOp(op, state, limits.maxOperations)) {
      return { ok: false };
    }
  }
  return {
    ok: true,
    operations: state.operations,
    virtualStocks: state.virtualStocks,
  };
};

const structuredStockAdjacency = (operations: readonly StructuredOp[]): Map<string, number[]> => {
  const opsByStock = new Map<string, number[]>();
  for (let index = 0; index < operations.length; index += 1) {
    const op = operations[index]!;
    for (const stock of op.balance.keys()) {
      addWatcher(opsByStock, stock, index);
    }
    for (const group of op.groups) {
      for (const { item } of group) {
        addWatcher(opsByStock, item, index);
      }
    }
  }
  return opsByStock;
};

const enqueueStructuredStockNeighbors = (
  stock: string,
  opsByStock: ReadonlyMap<string, number[]>,
  visited: { ops: Uint8Array; stocks: Set<string> },
  queue: number[],
): void => {
  if (visited.stocks.has(stock)) {
    return;
  }
  visited.stocks.add(stock);
  for (const neighbor of opsByStock.get(stock) ?? []) {
    if (!visited.ops[neighbor]) {
      visited.ops[neighbor] = 1;
      queue.push(neighbor);
    }
  }
};

const collectStructuredComponent = (
  start: number,
  operations: readonly StructuredOp[],
  opsByStock: ReadonlyMap<string, number[]>,
  visited: { ops: Uint8Array; stocks: Set<string> },
): StructuredOp[] => {
  const component: StructuredOp[] = [];
  const queue = [start];
  visited.ops[start] = 1;
  while (queue.length > 0) {
    const op = operations[queue.pop()!]!;
    component.push(op);
    for (const stock of op.balance.keys()) {
      enqueueStructuredStockNeighbors(stock, opsByStock, visited, queue);
    }
    for (const group of op.groups) {
      for (const { item } of group) {
        enqueueStructuredStockNeighbors(item, opsByStock, visited, queue);
      }
    }
  }
  return component;
};

const structuredConnectedComponents = (operations: readonly StructuredOp[]): StructuredOp[][] => {
  const opsByStock = structuredStockAdjacency(operations);
  const visited = { ops: new Uint8Array(operations.length), stocks: new Set<string>() };
  const components: StructuredOp[][] = [];
  for (let start = 0; start < operations.length; start += 1) {
    if (!visited.ops[start]) {
      components.push(collectStructuredComponent(start, operations, opsByStock, visited));
    }
  }
  return components;
};

const indexLinearDependencies = (
  operations: readonly LinearOp[],
): { producers: Map<string, number>; consumers: Map<string, number[]> } => {
  const producers = new Map<string, number>();
  const consumers = new Map<string, number[]>();
  for (let i = 0; i < operations.length; i += 1) {
    for (const [stock, n] of operations[i]!.balance) {
      if (n > 0n) {
        producers.set(stock, (producers.get(stock) ?? 0) + 1);
      } else if (n < 0n) {
        addWatcher(consumers, stock, i);
      }
    }
  }
  return { producers, consumers };
};

const hasUnproducedInput = (balance: ReadonlyMap<string, bigint>, producers: ReadonlyMap<string, number>): boolean => {
  for (const [stock, n] of balance) {
    if (n < 0n && !producers.has(stock)) {
      return true;
    }
  }
  return false;
};

const releaseLinearOutputs = (
  balance: ReadonlyMap<string, bigint>,
  state: {
    producers: Map<string, number>;
    consumers: ReadonlyMap<string, number[]>;
    alive: Uint8Array;
    queue: number[];
  },
): void => {
  for (const [stock, n] of balance) {
    if (n <= 0n) {
      continue;
    }
    const next = (state.producers.get(stock) ?? 0) - 1;
    if (next > 0) {
      state.producers.set(stock, next);
      continue;
    }
    state.producers.delete(stock);
    for (const consumer of state.consumers.get(stock) ?? []) {
      if (state.alive[consumer]) {
        state.alive[consumer] = 0;
        state.queue.push(consumer);
      }
    }
  }
};

const repeatableLinear = (all: readonly LinearOp[]): LinearOp[] => {
  const operations = all.filter(({ balance }) => balance.size > 0);
  const { producers, consumers } = indexLinearDependencies(operations);
  const alive = new Uint8Array(operations.length).fill(1);
  const queue: number[] = [];
  for (let i = 0; i < operations.length; i += 1) {
    if (hasUnproducedInput(operations[i]!.balance, producers)) {
      alive[i] = 0;
      queue.push(i);
    }
  }
  const state = { producers, consumers, alive, queue };
  while (queue.length > 0) {
    releaseLinearOutputs(operations[queue.pop()!]!.balance, state);
  }
  return operations.filter((_, i) => alive[i] === 1);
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

const exceedsRatBits = (num: bigint, den: bigint, maxBits: number): boolean =>
  bitLength(num) > maxBits || bitLength(den) > maxBits;

const ratScaleBounded = (right: Rational, factor: bigint, maxBits: number): Rational | undefined => {
  if (bitLength(factor) > maxBits) {
    return undefined;
  }
  if (factor === 1n) {
    return right;
  }
  const fG = gcd(factor, right.den);
  const num = right.num * (factor / fG);
  const den = right.den / fG;
  return exceedsRatBits(num, den, maxBits) ? undefined : { num, den };
};

const ratAddCoprimeBounded = (left: Rational, right: Rational, maxBits: number): Rational | undefined => {
  const rawDen = left.den * right.den;
  if (bitLength(rawDen) > maxBits) {
    return undefined;
  }
  const rawNum = left.num * right.den + right.num * left.den;
  if (rawNum === 0n) {
    return { num: 0n, den: 1n };
  }
  return bitLength(rawNum) > maxBits ? undefined : { num: rawNum, den: rawDen };
};

const ratAddReducedBounded = (left: Rational, right: Rational, maxBits: number): Rational | undefined => {
  const g = gcd(left.den, right.den);
  if (g === 1n) {
    return ratAddCoprimeBounded(left, right, maxBits);
  }
  const b1 = left.den / g;
  const d1 = right.den / g;
  const rawDen = left.den * d1;
  if (bitLength(rawDen) > maxBits + bitLength(g)) {
    return undefined;
  }
  const rawNum = left.num * d1 + right.num * b1;
  if (rawNum === 0n) {
    return { num: 0n, den: 1n };
  }
  const k = gcd(rawNum, g);
  const num = rawNum / k;
  const den = rawDen / k;
  return exceedsRatBits(num, den, maxBits) ? undefined : { num, den };
};

const ratAddScaledBounded = (
  left: Rational,
  right: Rational,
  factor: bigint,
  maxBits: number,
): Rational | undefined => {
  if (bitLength(factor) > maxBits) {
    return undefined;
  }
  if (right.num === 0n || factor === 0n) {
    return left;
  }
  const scaled = ratScaleBounded(right, factor, maxBits);
  if (!scaled) {
    return undefined;
  }
  return left.num === 0n ? scaled : ratAddReducedBounded(left, scaled, maxBits);
};

const ratDivIntBounded = (value: Rational, divisor: bigint, maxBits: number): Rational | undefined => {
  if (bitLength(divisor) > maxBits) {
    return undefined;
  }
  if (value.num === 0n) {
    return { num: 0n, den: 1n };
  }
  const g = gcd(value.num, divisor);
  const num = value.num / g;
  const den = value.den * (divisor / g);
  return exceedsRatBits(num, den, maxBits) ? undefined : { num, den };
};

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
  excludedObjectiveStocks?: ReadonlySet<string>,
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
    hasObjectiveWeight.push(
      !virtual &&
        (objectiveStocks === undefined || objectiveStocks.has(stock)) &&
        !(excludedObjectiveStocks?.has(stock) ?? false),
    );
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

const opWeightedSum = (
  terms: readonly [number, bigint][],
  prices: readonly Rational[],
  maxBits: number,
): Rational | undefined => {
  let sum: Rational = { num: 0n, den: 1n };
  for (const [stock, coeff] of terms) {
    const next = ratAddScaledBounded(sum, prices[stock]!, coeff, maxBits);
    if (!next) {
      return undefined;
    }
    sum = next;
  }
  return sum;
};

const verifyDualCertificate = (component: IndexedComponent, prices: readonly Rational[], maxBits: number): boolean => {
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
    const posSum = opWeightedSum(op.pos, prices, maxBits);
    const negSum = posSum ? opWeightedSum(op.neg, prices, maxBits) : undefined;
    if (!(posSum && negSum) || ratCompare(posSum, negSum) > 0n) {
      return false;
    }
  }
  return true;
};

const raiseVirtualPrices = (
  component: IndexedComponent,
  prices: Rational[],
  maxBits: number,
): 'changed' | 'unchanged' | 'exceeded' => {
  let changed = false;
  for (const [virtualIdx, producers] of component.altProducers) {
    let minChoice: Rational | undefined;
    for (const [itemIdx, coeff] of producers) {
      const cost = ratScaleBounded(prices[itemIdx]!, coeff, maxBits);
      if (!cost) {
        return 'exceeded';
      }
      if (minChoice === undefined || ratCompare(cost, minChoice) < 0n) {
        minChoice = cost;
      }
    }
    if (minChoice !== undefined && ratCompare(minChoice, prices[virtualIdx]!) > 0n) {
      prices[virtualIdx] = minChoice;
      changed = true;
    }
  }
  return changed ? 'changed' : 'unchanged';
};

const relaxSingleInputOp = (
  op: IndexedOp,
  prices: Rational[],
  maxBits: number,
): 'changed' | 'unchanged' | 'exceeded' => {
  if (op.neg.length !== 1) {
    return 'unchanged';
  }
  const [inputIdx, inputCount] = op.neg[0]!;
  const outputValue = opWeightedSum(op.pos, prices, maxBits);
  if (!outputValue) {
    return 'exceeded';
  }
  const needed = ratDivIntBounded(outputValue, inputCount, maxBits);
  if (!needed) {
    return 'exceeded';
  }
  if (ratCompare(needed, prices[inputIdx]!) > 0n) {
    prices[inputIdx] = needed;
    return 'changed';
  }
  return 'unchanged';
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
    const virtualStatus = raiseVirtualPrices(component, prices, maxBits);
    if (virtualStatus === 'exceeded') {
      return false;
    }
    let changed = virtualStatus === 'changed';
    for (const op of component.ops) {
      const opStatus = relaxSingleInputOp(op, prices, maxBits);
      if (opStatus === 'exceeded') {
        return false;
      }
      if (opStatus === 'changed') {
        changed = true;
      }
    }
    if (!changed) {
      return verifyDualCertificate(component, prices, maxBits);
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

const opFitsBigIntBits = (op: IndexedOp, maxBits: number): boolean => {
  if (bitLength(op.realSum) > maxBits) {
    return false;
  }
  for (const [, count] of op.neg) {
    if (bitLength(count) > maxBits) {
      return false;
    }
  }
  for (const [, count] of op.pos) {
    if (bitLength(count) > maxBits) {
      return false;
    }
  }
  return true;
};

const checkComponentTableauLimits = (
  component: IndexedComponent,
  constraints: number,
  limits: MaterialCycleLimits,
): boolean => {
  let initialNonZeros = constraints;
  for (const op of component.ops) {
    if (!opFitsBigIntBits(op, limits.maxBigIntBits)) {
      return false;
    }
    initialNonZeros += op.neg.length + op.pos.length + 1;
    if (initialNonZeros > limits.maxNonZeros) {
      return false;
    }
  }
  return true;
};

const buildSparseTableau = (component: IndexedComponent, limits: MaterialCycleLimits): SparseTableau | undefined => {
  const opCount = component.ops.length;
  const constraints = component.stockCount + 1;
  if (!checkComponentTableauLimits(component, constraints, limits)) {
    return undefined;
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

const isWorldRecoveryOp = (origin: MaterialOperation): boolean =>
  Boolean(origin.isWorldRecovery) || Boolean(origin.sharedOwners?.length) || origin.sharedGroupKey !== undefined;

/**
 * Deduplicates witness operations while placing directly participating operations before world-recovery operations
 * regardless of contributor count so a gain witness never leads with a pruned or representative placement origin.
 */
const deduplicateOrigins = (ops: readonly IndexedOp[], indices: readonly number[]): MaterialOperation[] => {
  const seen = new Set<MaterialOperation>();
  const direct: MaterialOperation[] = [];
  const recovery: MaterialOperation[] = [];
  for (const index of indices) {
    const { origin } = ops[index]!;
    if (!seen.has(origin)) {
      seen.add(origin);
      if (isWorldRecoveryOp(origin)) {
        recovery.push(origin);
      } else {
        direct.push(origin);
      }
    }
  }
  return [...direct, ...recovery];
};

interface OwnerComponentStat {
  linearOps: number;
  nonZeros: number;
  heaviest: LazyOriginRef & { linearOps: number; nonZeros: number };
}

const compareComponentStat = (
  a: { readonly linearOps: number; readonly nonZeros: number },
  b: { readonly linearOps: number; readonly nonZeros: number },
): number => b.linearOps - a.linearOps || b.nonZeros - a.nonZeros;

const isHeavierComponentOrigin = (
  candidate: LazyOriginRef,
  stat: { readonly linearOps: number; readonly nonZeros: number },
  current: LazyOriginRef & { readonly linearOps: number; readonly nonZeros: number },
): boolean => {
  const diff = compareComponentStat(stat, current);
  return diff < 0 || (diff === 0 && compareOriginTie(resolveLazyOrigin(candidate), resolveLazyOrigin(current)) < 0);
};

const recordOwnerComponentStat = (
  totals: Map<string, OwnerComponentStat>,
  key: string,
  ref: LazyOriginRef,
  delta: { readonly linearOps: number; readonly nonZeros: number },
): void => {
  const current = totals.get(key);
  if (!current) {
    totals.set(key, {
      linearOps: delta.linearOps,
      nonZeros: delta.nonZeros,
      heaviest: { ...ref, linearOps: delta.linearOps, nonZeros: delta.nonZeros },
    });
    return;
  }
  current.linearOps += delta.linearOps;
  current.nonZeros += delta.nonZeros;
  if (isHeavierComponentOrigin(ref, delta, current.heaviest)) {
    current.heaviest = { ...ref, linearOps: delta.linearOps, nonZeros: delta.nonZeros };
  }
};

const recordAggregatedComponentStat = <K>(
  aggMap: Map<K, OwnerComponentStat>,
  key: K,
  origin: MaterialOperation,
  stat: { readonly linearOps: number; readonly nonZeros: number },
): void => {
  const current = aggMap.get(key);
  if (!current) {
    aggMap.set(key, {
      linearOps: stat.linearOps,
      nonZeros: stat.nonZeros,
      heaviest: { op: origin, linearOps: stat.linearOps, nonZeros: stat.nonZeros },
    });
    return;
  }
  current.linearOps += stat.linearOps;
  current.nonZeros += stat.nonZeros;
  if (isHeavierComponentOrigin({ op: origin }, stat, current.heaviest)) {
    current.heaviest = { op: origin, linearOps: stat.linearOps, nonZeros: stat.nonZeros };
  }
};

const mergeOwnerComponentShare = (
  totals: Map<string, OwnerComponentStat>,
  owner: string,
  ref: LazyOriginRef,
  share: {
    readonly total: { readonly linearOps: number; readonly nonZeros: number };
    readonly heaviest: { readonly linearOps: number; readonly nonZeros: number };
  },
): void => {
  const current = totals.get(owner);
  if (!current) {
    totals.set(owner, { ...share.total, heaviest: { ...ref, ...share.heaviest } });
    return;
  }
  current.linearOps += share.total.linearOps;
  current.nonZeros += share.total.nonZeros;
  if (isHeavierComponentOrigin(ref, share.heaviest, current.heaviest)) {
    current.heaviest = { ...ref, ...share.heaviest };
  }
};

const flushGroupComponentOwners = (
  totals: Map<string, OwnerComponentStat>,
  groupAgg: ReadonlyMap<string, OwnerComponentStat>,
  distributeShared?: SharedOperationDistributor,
): boolean => {
  if (groupAgg.size === 0 || !distributeShared) {
    return false;
  }
  const weights: SharedOperationWeight[] = [];
  for (const [groupKey, agg] of groupAgg) {
    weights.push({
      groupKey,
      linearOps: agg.linearOps,
      nonZeros: agg.nonZeros,
      heaviestOp: resolveLazyOrigin(agg.heaviest),
    });
  }
  for (const entry of distributeShared(weights)) {
    mergeOwnerComponentShare(
      totals,
      entry.owner,
      { resolveOrigin: entry.resolveOrigin },
      {
        total: { linearOps: entry.linearOps, nonZeros: entry.nonZeros },
        heaviest: { linearOps: entry.heaviestLinearOps, nonZeros: entry.heaviestNonZeros },
      },
    );
  }
  return true;
};

const flushSharedComponentOwners = (
  totals: Map<string, OwnerComponentStat>,
  sharedAgg: ReadonlyMap<readonly MaterialOperationContributor[], OwnerComponentStat>,
  groupAgg: ReadonlyMap<string, OwnerComponentStat>,
  distributeShared?: SharedOperationDistributor,
): boolean => {
  for (const [sharedOwners, agg] of sharedAgg) {
    const divisor = sharedOwners.length;
    const share = {
      total: { linearOps: agg.linearOps / divisor, nonZeros: agg.nonZeros / divisor },
      heaviest: { linearOps: agg.heaviest.linearOps / divisor, nonZeros: agg.heaviest.nonZeros / divisor },
    };
    const baseOp = resolveLazyOrigin(agg.heaviest);
    for (const contributor of sharedOwners) {
      mergeOwnerComponentShare(totals, contributor.owner, { op: contributorOperation(baseOp, contributor) }, share);
    }
  }
  return flushGroupComponentOwners(totals, groupAgg, distributeShared);
};

const compareOwnerComponentStats = (a: OwnerComponentStat, b: OwnerComponentStat): number => {
  const ownerDiff = compareComponentStat(a, b);
  if (ownerDiff !== 0) {
    return ownerDiff;
  }
  const heaviestDiff = compareComponentStat(a.heaviest, b.heaviest);
  if (heaviestDiff !== 0) {
    return heaviestDiff;
  }
  return compareOriginTie(resolveLazyOrigin(a.heaviest), resolveLazyOrigin(b.heaviest));
};

const selectBestComponentOwner = (totals: ReadonlyMap<string, OwnerComponentStat>): MaterialOperation[] => {
  let best: OwnerComponentStat | undefined;
  for (const candidate of totals.values()) {
    if (!best || compareOwnerComponentStats(candidate, best) < 0) {
      best = candidate;
    }
  }
  return best ? [resolveLazyOrigin(best.heaviest)] : [];
};

const rankComponentOwners = (
  stats: ReadonlyMap<MaterialOperation, { readonly linearOps: number; readonly nonZeros: number }>,
  distributeShared?: SharedOperationDistributor,
): MaterialOperation[] => {
  const totals = new Map<string, OwnerComponentStat>();
  const sharedAgg = new Map<readonly MaterialOperationContributor[], OwnerComponentStat>();
  const groupAgg = new Map<string, OwnerComponentStat>();
  for (const [origin, stat] of stats) {
    if (origin.sharedGroupKey !== undefined) {
      recordAggregatedComponentStat(groupAgg, origin.sharedGroupKey, origin, stat);
    } else if (origin.sharedOwners && origin.sharedOwners.length > 0) {
      recordAggregatedComponentStat(sharedAgg, origin.sharedOwners, origin, stat);
    } else {
      const key = origin.owner ?? `${origin.section}:${origin.id}`;
      recordOwnerComponentStat(totals, key, { op: origin }, stat);
    }
  }
  if (flushSharedComponentOwners(totals, sharedAgg, groupAgg, distributeShared)) {
    return selectBestComponentOwner(totals);
  }
  return [...totals.values()].sort(compareOwnerComponentStats).map(({ heaviest }) => resolveLazyOrigin(heaviest));
};

const rankComponentOrigins = (
  ops: readonly IndexedOp[],
  distributeShared?: SharedOperationDistributor,
): MaterialOperation[] => {
  const stats = new Map<MaterialOperation, { linearOps: number; nonZeros: number }>();
  let hasOwner = false;
  for (const op of ops) {
    hasOwner ||= hasExplicitProvenance(op.origin);
    const entry = stats.get(op.origin);
    const nonZeros = op.neg.length + op.pos.length;
    if (entry) {
      entry.linearOps += 1;
      entry.nonZeros += nonZeros;
    } else {
      stats.set(op.origin, { linearOps: 1, nonZeros });
    }
  }
  if (hasOwner) {
    return rankComponentOwners(stats, distributeShared);
  }
  return [...stats.entries()]
    .sort(([opA, statA], [opB, statB]) => compareComponentStat(statA, statB) || compareOriginTie(opA, opB))
    .map(([origin]) => origin);
};

interface ComponentSolveOptions {
  readonly limits: MaterialCycleLimits;
  readonly objectiveStocks?: ReadonlySet<string> | undefined;
  readonly excludedObjectiveStocks?: ReadonlySet<string> | undefined;
}

const solveComponent = (
  operations: readonly LinearOp[],
  virtualStocks: ReadonlySet<string>,
  options: ComponentSolveOptions,
): MaterialCycleResult => {
  const { limits, objectiveStocks, excludedObjectiveStocks } = options;
  const component = indexComponent(operations, virtualStocks, objectiveStocks, excludedObjectiveStocks);
  if (component.stockCount > limits.maxStocks) {
    return { kind: 'limit', operations: rankComponentOrigins(component.ops, limits.distributeShared) };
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
    return { kind: 'limit', operations: rankComponentOrigins(component.ops, limits.distributeShared) };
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
      return { kind: 'limit', operations: rankComponentOrigins(component.ops, limits.distributeShared) };
    }
  }
  return { kind: 'limit', operations: rankComponentOrigins(component.ops, limits.distributeShared) };
};

interface StructuredSolveTracker {
  totalLinearOps: number;
  readonly components: readonly (readonly StructuredOp[])[];
  firstLimit?: MaterialOperation[];
  exhausted: boolean;
}

const solveStructuredComponent = (
  structuredComponent: readonly StructuredOp[],
  options: ComponentSolveOptions,
  tracker: StructuredSolveTracker,
): MaterialCycleResult | undefined => {
  const linearized = linearizeOperations(structuredComponent, options.limits);
  if (!linearized.ok) {
    tracker.firstLimit ??= rankStructuredComponentOrigins(
      structuredComponent,
      tracker.components,
      options.limits.distributeShared,
    );
    tracker.exhausted = true;
    return undefined;
  }
  tracker.totalLinearOps += linearized.operations.length;
  if (tracker.totalLinearOps > options.limits.maxOperations) {
    tracker.firstLimit ??= rankGlobalLinearOwners(tracker.components, options.limits.distributeShared);
    tracker.exhausted = true;
    return undefined;
  }
  const repeatable = repeatableLinear(linearized.operations);
  if (repeatable.length === 0) {
    return undefined;
  }
  for (const component of connectedComponents(repeatable)) {
    const result = solveComponent(component, linearized.virtualStocks, options);
    if (result.kind === 'gain') {
      return result;
    }
    if (result.kind === 'limit') {
      tracker.firstLimit ??= result.operations;
    }
  }
  return undefined;
};

/**
 * Exact stock dominance, not a weighted exchange rate between unlike items.
 * When `objectiveStocks` is provided, every stock still enforces non-negative net balance while only
 * stocks in `objectiveStocks` count toward strict positive gain. Stocks in `excludedObjectiveStocks`
 * retain their feasibility constraints without counting toward gain.
 */
export const materialCycle = (
  all: readonly MaterialOperation[],
  limits: Partial<MaterialCycleLimits> = {},
  objectiveStocks?: ReadonlySet<string>,
  excludedObjectiveStocks?: ReadonlySet<string>,
): MaterialCycleResult => {
  const resolved: MaterialCycleLimits = { ...DEFAULT_LIMITS, ...limits };
  const structured = pruneStructured(all);
  if (structured.length === 0) {
    return { kind: 'balanced' };
  }
  const options: ComponentSolveOptions = { limits: resolved, objectiveStocks, excludedObjectiveStocks };
  const components = structuredConnectedComponents(structured);
  const tracker: StructuredSolveTracker = { totalLinearOps: 0, components, exhausted: false };
  for (const structuredComponent of components) {
    if (tracker.exhausted) {
      break;
    }
    const gain = solveStructuredComponent(structuredComponent, options, tracker);
    if (gain) {
      return gain;
    }
  }
  return tracker.firstLimit ? { kind: 'limit', operations: tracker.firstLimit } : { kind: 'balanced' };
};
