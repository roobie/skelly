// Shared exact rational arithmetic and sparse integer simplex tableau kernel.
// Used by material-cycle detection and static capability stock-balance solving.

export interface Rational {
  readonly num: bigint;
  readonly den: bigint;
}

export const ZERO_RAT: Rational = Object.freeze({ num: 0n, den: 1n });
export const ONE_RAT: Rational = Object.freeze({ num: 1n, den: 1n });

export const gcd = (left: bigint, right: bigint): bigint => {
  let a = left < 0n ? -left : left;
  let b = right < 0n ? -right : right;
  while (b !== 0n) {
    [a, b] = [b, a % b];
  }
  return a;
};

export const lcm = (left: bigint, right: bigint): bigint => {
  if (left === 0n || right === 0n) {
    return 0n;
  }
  const a = left < 0n ? -left : left;
  const b = right < 0n ? -right : right;
  return (a / gcd(a, b)) * b;
};

export const bitLength = (value: bigint): number => {
  const abs = value < 0n ? -value : value;
  if (abs < 0x1_0000_0000n) {
    return abs === 0n ? 0 : 32 - Math.clz32(Number(abs));
  }
  const hex = abs.toString(16);
  return (hex.length - 1) * 4 + (32 - Math.clz32(Number.parseInt(hex[0]!, 16)));
};

export const rat = (num: bigint, den = 1n): Rational => {
  if (den === 0n) {
    throw new RangeError('Rational denominator must be non-zero');
  }
  if (num === 0n) {
    return ZERO_RAT;
  }
  const signedNum = den < 0n ? -num : num;
  const positiveDen = den < 0n ? -den : den;
  const g = gcd(signedNum, positiveDen);
  return { num: signedNum / g, den: positiveDen / g };
};

const floatBuffer = new ArrayBuffer(8);
const floatView = new DataView(floatBuffer);

/** Exact lossless conversion from any finite IEEE-754 binary64 number to a reduced rational. */
export const ratFromNumber = (value: number): Rational | undefined => {
  if (!Number.isFinite(value)) {
    return undefined;
  }
  if (value === 0) {
    return ZERO_RAT;
  }
  floatView.setFloat64(0, value, false);
  const hi = floatView.getUint32(0, false);
  const lo = floatView.getUint32(4, false);
  const negative = hi >>> 31 !== 0;
  const expBits = (hi >>> 20) & 0x7_ff;
  let mant = (BigInt(hi & 0xf_ff_ff) << 32n) | BigInt(lo);
  let exp: number;
  if (expBits === 0) {
    exp = -1074;
  } else {
    mant |= 1n << 52n;
    exp = expBits - 1075;
  }
  while ((mant & 1n) === 0n) {
    mant >>= 1n;
    exp += 1;
  }
  const signed = negative ? -mant : mant;
  return exp >= 0 ? { num: signed << BigInt(exp), den: 1n } : { num: signed, den: 1n << BigInt(-exp) };
};

const exceedsRatBits = (num: bigint, den: bigint, maxBits: number): boolean =>
  bitLength(num) > maxBits || bitLength(den) > maxBits;

export const ratScaleBounded = (right: Rational, factor: bigint, maxBits: number): Rational | undefined => {
  if (bitLength(factor) > maxBits) {
    return undefined;
  }
  if (factor === 1n) {
    return right;
  }
  if (factor === 0n || right.num === 0n) {
    return ZERO_RAT;
  }
  const fG = gcd(factor, right.den);
  const num = right.num * (factor / fG);
  const den = right.den / fG;
  return exceedsRatBits(num, den, maxBits) ? undefined : { num, den };
};

export const ratAddCoprimeBounded = (left: Rational, right: Rational, maxBits: number): Rational | undefined => {
  const rawDen = left.den * right.den;
  if (bitLength(rawDen) > maxBits) {
    return undefined;
  }
  const rawNum = left.num * right.den + right.num * left.den;
  if (rawNum === 0n) {
    return ZERO_RAT;
  }
  return bitLength(rawNum) > maxBits ? undefined : { num: rawNum, den: rawDen };
};

export const ratAddReducedBounded = (left: Rational, right: Rational, maxBits: number): Rational | undefined => {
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
    return ZERO_RAT;
  }
  const k = gcd(rawNum, g);
  const num = rawNum / k;
  const den = rawDen / k;
  return exceedsRatBits(num, den, maxBits) ? undefined : { num, den };
};

export const ratAddScaledBounded = (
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

export const ratMulBounded = (left: Rational, right: Rational, maxBits: number): Rational | undefined => {
  if (left.num === 0n || right.num === 0n) {
    return ZERO_RAT;
  }
  const g1 = gcd(left.num, right.den);
  const g2 = gcd(right.num, left.den);
  const num = (left.num / g1) * (right.num / g2);
  const den = (left.den / g2) * (right.den / g1);
  return exceedsRatBits(num, den, maxBits) ? undefined : { num, den };
};

export const ratDivIntBounded = (value: Rational, divisor: bigint, maxBits: number): Rational | undefined => {
  if (bitLength(divisor) > maxBits) {
    return undefined;
  }
  if (value.num === 0n) {
    return ZERO_RAT;
  }
  const g = gcd(value.num, divisor);
  const num = value.num / g;
  const den = value.den * (divisor / g);
  return exceedsRatBits(num, den, maxBits) ? undefined : { num, den };
};

export const ratAdd = (left: Rational, right: Rational): Rational => {
  if (left.num === 0n) {
    return right;
  }
  if (right.num === 0n) {
    return left;
  }
  const g = gcd(left.den, right.den);
  const num = left.num * (right.den / g) + right.num * (left.den / g);
  if (num === 0n) {
    return ZERO_RAT;
  }
  const den = (left.den / g) * right.den;
  const k = gcd(num, g);
  return { num: num / k, den: den / k };
};

export const ratMul = (left: Rational, right: Rational): Rational => {
  if (left.num === 0n || right.num === 0n) {
    return ZERO_RAT;
  }
  const g1 = gcd(left.num, right.den);
  const g2 = gcd(right.num, left.den);
  return { num: (left.num / g1) * (right.num / g2), den: (left.den / g2) * (right.den / g1) };
};

export const ratDiv = (left: Rational, right: Rational): Rational => {
  if (right.num === 0n) {
    throw new RangeError('Division by zero rational');
  }
  return ratMul(left, right.num < 0n ? { num: -right.den, den: -right.num } : { num: right.den, den: right.num });
};

export const ratCompare = (left: Rational, right: Rational): bigint => left.num * right.den - right.num * left.den;

export interface SparseTableauLimits {
  readonly maxNonZeros: number;
  readonly maxBigIntBits: number;
}

export interface SparseTableau {
  rows: Map<number, bigint>[];
  rhs: bigint[];
  colRows: Set<number>[];
  objective: Map<number, bigint>;
  objectiveRhs: bigint;
  basis: number[];
  columns: number;
  nonZeros: number;
  /** Optional objective scale multiplier column M (never enters the basis; scales objective & duals). */
  objectiveScaleCol?: number | undefined;
}

interface PivotContext {
  pivotEntries: readonly [number, bigint][];
  pivotRhs: bigint;
  divisor: bigint;
  multiplier: bigint;
}

export const setTableauCell = (state: SparseTableau, rowIdx: number, col: number, value: bigint): void => {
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

export const reduceSparseRow = (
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

export const sparseEnteringColumn = (objective: ReadonlyMap<number, bigint>, excludedCol?: number): number => {
  let entering = -1;
  for (const [col, value] of objective) {
    if (col !== excludedCol && value < 0n && (entering < 0 || col < entering)) {
      entering = col;
    }
  }
  return entering;
};

export const sparseLeavingRow = (state: SparseTableau, entering: number): number => {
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
  limits: SparseTableauLimits,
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

export const sparsePivot = (
  state: SparseTableau,
  entering: number,
  leaving: number,
  limits: SparseTableauLimits,
): boolean => {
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
