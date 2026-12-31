// Sound upper bounds for practice gain (awake and waiting), stepwise binary64 rounding, and finiteness guards.

import { innateAttributes } from '../attributes.ts';
import { claimed } from '../capabilities.ts';
import { practiceForNextLevel } from '../character.ts';
import type { ItemDef, Registry } from '../content.ts';
import {
  bitLength,
  ONE_RAT,
  type Rational,
  rat,
  ratAdd,
  ratCompare,
  ratFromNumber,
  ratMul,
  ZERO_RAT,
} from '../exactLinear.ts';
import { ATTRIBUTE_AVERAGE, ATTRIBUTE_FLOOR, type AttributeFeed, effectBounds } from '../modifiers.ts';

const f64View = new DataView(new ArrayBuffer(8));
const MAX_VALUE_RAT = ratFromNumber(Number.MAX_VALUE)!;
const MIN_VALUE_RAT: Rational = Object.freeze({ num: 1n, den: 1n << 1074n });
const TWO_U_RAT: Rational = Object.freeze({ num: 1n, den: 1n << 52n });
const MAX_ENUMERATED_ORDERS = 64;

const ratAbs = (q: Rational): Rational => (q.num < 0n ? { num: -q.num, den: q.den } : q);
const compareRatDesc = (a: Rational, b: Rational): number => {
  const cmp = ratCompare(b, a);
  if (cmp > 0n) {
    return 1;
  }
  return cmp < 0n ? -1 : 0;
};

/** Next larger finite binary64 above `value >= 0`, or undefined past `Number.MAX_VALUE`. */
export const nextUpBinary64 = (value: number): number | undefined => {
  if (!Number.isFinite(value) || value < 0 || value === Number.MAX_VALUE) {
    return undefined;
  }
  if (value === 0) {
    return Number.MIN_VALUE;
  }
  f64View.setFloat64(0, value, false);
  f64View.setBigUint64(0, f64View.getBigUint64(0, false) + 1n, false);
  return f64View.getFloat64(0, false);
};

/** Smallest finite binary64 at or above the exact non-negative rational `q`, including subnormals. */
export const ceilBinary64 = (q: Rational): number | undefined => {
  if (q.num < 0n || ratCompare(q, MAX_VALUE_RAT) > 0n) {
    return undefined;
  }
  if (q.num === 0n) {
    return 0;
  }
  if (ratCompare(q, MIN_VALUE_RAT) <= 0n) {
    return Number.MIN_VALUE;
  }
  let e = bitLength(q.num) - bitLength(q.den);
  const atOrAbove = e >= 0 ? q.num >= q.den << BigInt(e) : q.num << BigInt(-e) >= q.den;
  if (!atOrAbove) {
    e -= 1;
  }
  let p = Math.max(-1074, e - 52);
  let m =
    p >= 0 ? (q.num + (q.den << BigInt(p)) - 1n) / (q.den << BigInt(p)) : ((q.num << BigInt(-p)) + q.den - 1n) / q.den;
  if (p === -1074 && m < 1n << 52n) {
    f64View.setBigUint64(0, m, false);
    return f64View.getFloat64(0, false);
  }
  if (m === 1n << 53n) {
    m >>= 1n;
    p += 1;
  }
  const exp = p + 52;
  if (exp > 1023) {
    return undefined;
  }
  f64View.setBigUint64(0, (BigInt(exp + 1023) << 52n) | (m & ((1n << 52n) - 1n)), false);
  return f64View.getFloat64(0, false);
};

const stepUp = (value: number, steps: number): number | undefined => {
  let current: number | undefined = value;
  for (let i = 0; i < steps; i += 1) {
    current = current === undefined ? undefined : nextUpBinary64(current);
  }
  return current;
};

interface TargetItemContrib {
  readonly itemId: string;
  readonly multiplyProduct: Rational;
  readonly posAdd: Rational;
  readonly absAdd: Rational;
  readonly count: number;
  readonly rawEntries: readonly { readonly multiply: number; readonly add: number }[];
}

interface ModifierSummary {
  readonly multBound: number;
  readonly posAddBound: number;
  readonly absAddBound: number;
  readonly hasAny: boolean;
  readonly wornSlotChoices: readonly (readonly TargetItemContrib[])[];
  readonly heldChoices: readonly { readonly contrib: TargetItemContrib; readonly copies: 1 | 2 }[];
}

export interface PracticeModifierState {
  readonly registry: Registry;
  readonly startAttributes?: Readonly<Record<string, number>> | undefined;
  readonly presentItems: ReadonlySet<string>;
  readonly presentModifierItems?: ReadonlySet<string> | undefined;
  readonly mayHaveTwo: (itemType: string) => boolean;
  readonly extraHeldItems?: readonly { readonly type: string; readonly count: number }[] | undefined;
}

type ItemModifier = NonNullable<ItemDef['modifiers']>[number];

const parseModifierMatch = (
  mod: ItemModifier,
  when: 'worn' | 'wielded',
  targetKind: 'effect' | 'attribute',
  targetName: string,
): { multiply: number; add: number; multRat: Rational; addRat: Rational } | 'skip' | 'unrecognised' => {
  if ((mod.while !== 'worn' && mod.while !== 'wielded') || (mod.effect === undefined && mod.attribute === undefined)) {
    return 'unrecognised';
  }
  const matches =
    mod.while === when && (targetKind === 'effect' ? mod.effect === targetName : mod.attribute === targetName);
  if (!matches) {
    return 'skip';
  }
  const multiply = mod.multiply ?? 1;
  const add = mod.add ?? 0;
  const multRat = ratFromNumber(multiply);
  const addRat = ratFromNumber(add);
  return multRat && addRat ? { multiply, add, multRat, addRat } : 'unrecognised';
};

const extractTargetContrib = (
  def: ItemDef,
  when: 'worn' | 'wielded',
  targetKind: 'effect' | 'attribute',
  targetName: string,
): TargetItemContrib | 'unrecognised' | undefined => {
  if (!def.modifiers?.length) {
    return undefined;
  }
  let multProd = ONE_RAT;
  let posAdd = ZERO_RAT;
  let absAdd = ZERO_RAT;
  const rawEntries: { multiply: number; add: number }[] = [];
  for (const mod of def.modifiers) {
    const parsed = parseModifierMatch(mod, when, targetKind, targetName);
    if (parsed === 'unrecognised') {
      return 'unrecognised';
    }
    if (parsed === 'skip') {
      continue;
    }
    const mag = ratAbs(parsed.multRat);
    multProd = ratMul(multProd, ratCompare(mag, ONE_RAT) > 0n ? mag : ONE_RAT);
    if (parsed.addRat.num > 0n) {
      posAdd = ratAdd(posAdd, parsed.addRat);
    }
    absAdd = ratAdd(absAdd, ratAbs(parsed.addRat));
    rawEntries.push({ multiply: parsed.multiply, add: parsed.add });
  }
  return rawEntries.length > 0
    ? { itemId: def.id, multiplyProduct: multProd, posAdd, absAdd, count: rawEntries.length, rawEntries }
    : undefined;
};

interface CollectedModifiers {
  readonly byWearSlot: Map<string, TargetItemContrib[]>;
  readonly heldChoices: { contrib: TargetItemContrib; copies: 1 | 2 }[];
}

const addItemModifierChoices = (params: {
  state: PracticeModifierState;
  def: ItemDef;
  targetKind: 'effect' | 'attribute';
  targetName: string;
  extraCount: number;
  collected: CollectedModifiers;
}): boolean => {
  const { state, def, targetKind, targetName, extraCount, collected } = params;
  if (def.wearable?.slot && state.presentItems.has(def.id)) {
    const worn = extractTargetContrib(def, 'worn', targetKind, targetName);
    if (worn === 'unrecognised') {
      return false;
    }
    if (worn) {
      const list = collected.byWearSlot.get(def.wearable.slot) ?? [];
      list.push(worn);
      collected.byWearSlot.set(def.wearable.slot, list);
    }
  }
  const wielded = extractTargetContrib(def, 'wielded', targetKind, targetName);
  if (wielded === 'unrecognised') {
    return false;
  }
  if (wielded) {
    const twoCopies = state.mayHaveTwo(def.id) || extraCount >= 2;
    collected.heldChoices.push({ contrib: wielded, copies: twoCopies ? 2 : 1 });
  }
  return true;
};

const collectModifierChoices = (
  state: PracticeModifierState,
  targetKind: 'effect' | 'attribute',
  targetName: string,
): CollectedModifiers | 'unrecognised' => {
  const baseItems = state.presentModifierItems ?? state.presentItems;
  const collected: CollectedModifiers = { byWearSlot: new Map(), heldChoices: [] };
  if (baseItems.size === 0 && !(state.extraHeldItems && state.extraHeldItems.length > 0)) {
    return collected;
  }
  const extraCounts = new Map<string, number>();
  for (const extra of state.extraHeldItems ?? []) {
    if (state.registry.items.get(extra.type)?.modifiers?.length) {
      extraCounts.set(extra.type, (extraCounts.get(extra.type) ?? 0) + extra.count);
    }
  }
  const candidates = extraCounts.size === 0 ? baseItems : new Set<string>([...baseItems, ...extraCounts.keys()]);
  for (const itemId of candidates) {
    const def = state.registry.items.get(itemId);
    if (
      def &&
      !addItemModifierChoices({
        state,
        def,
        targetKind,
        targetName,
        extraCount: extraCounts.get(itemId) ?? 0,
        collected,
      })
    ) {
      return 'unrecognised';
    }
  }
  return collected;
};

const maxSlotContrib = (choices: readonly TargetItemContrib[]) => {
  let mult = ONE_RAT;
  let pos = ZERO_RAT;
  let abs = ZERO_RAT;
  let maxCount = 0;
  for (const c of choices) {
    if (ratCompare(c.multiplyProduct, mult) > 0n) {
      mult = c.multiplyProduct;
    }
    if (ratCompare(c.posAdd, pos) > 0n) {
      pos = c.posAdd;
    }
    if (ratCompare(c.absAdd, abs) > 0n) {
      abs = c.absAdd;
    }
    maxCount = Math.max(maxCount, c.count);
  }
  return { mult, pos, abs, count: maxCount };
};

const topTwoHeldContribs = (
  heldChoices: readonly { readonly contrib: TargetItemContrib; readonly copies: 1 | 2 }[],
) => {
  const mults: Rational[] = [];
  const poss: Rational[] = [];
  const abss: Rational[] = [];
  const counts: number[] = [];
  for (const { contrib, copies } of heldChoices) {
    for (let i = 0; i < copies; i += 1) {
      mults.push(contrib.multiplyProduct);
      poss.push(contrib.posAdd);
      abss.push(contrib.absAdd);
      counts.push(contrib.count);
    }
  }
  mults.sort(compareRatDesc);
  poss.sort(compareRatDesc);
  abss.sort(compareRatDesc);
  counts.sort((a, b) => b - a);
  let mult = ONE_RAT;
  let pos = ZERO_RAT;
  let abs = ZERO_RAT;
  let count = 0;
  for (let i = 0; i < Math.min(2, mults.length); i += 1) {
    mult = ratMul(mult, mults[i]!);
    pos = ratAdd(pos, poss[i]!);
    abs = ratAdd(abs, abss[i]!);
    count += counts[i]!;
  }
  return { mult, pos, abs, count };
};

const summarizeTargetModifiers = (
  state: PracticeModifierState,
  targetKind: 'effect' | 'attribute',
  targetName: string,
): ModifierSummary | 'overflow' | 'unrecognised' => {
  const collected = collectModifierChoices(state, targetKind, targetName);
  if (collected === 'unrecognised') {
    return 'unrecognised';
  }
  let multExact = ONE_RAT;
  let posAddExact = ZERO_RAT;
  let absAddExact = ZERO_RAT;
  let maxCount = 0;
  for (const choices of collected.byWearSlot.values()) {
    const slotMax = maxSlotContrib(choices);
    multExact = ratMul(multExact, slotMax.mult);
    posAddExact = ratAdd(posAddExact, slotMax.pos);
    absAddExact = ratAdd(absAddExact, slotMax.abs);
    maxCount += slotMax.count;
  }
  if (collected.heldChoices.length > 0) {
    const held = topTwoHeldContribs(collected.heldChoices);
    multExact = ratMul(multExact, held.mult);
    posAddExact = ratAdd(posAddExact, held.pos);
    absAddExact = ratAdd(absAddExact, held.abs);
    maxCount += held.count;
  }
  const multCeil = ceilBinary64(multExact);
  const posCeil = ceilBinary64(posAddExact);
  const absCeil = ceilBinary64(absAddExact);
  if (multCeil === undefined || posCeil === undefined || absCeil === undefined) {
    return 'overflow';
  }
  const extraOps = Math.max(0, maxCount - 1);
  const multBound = stepUp(multCeil, extraOps);
  const posAddBound = posCeil === 0 ? 0 : stepUp(posCeil, extraOps);
  const absAddBound = absCeil === 0 ? 0 : stepUp(absCeil, extraOps);
  if (multBound === undefined || posAddBound === undefined || absAddBound === undefined) {
    return 'overflow';
  }
  return {
    multBound,
    posAddBound,
    absAddBound,
    hasAny: collected.byWearSlot.size > 0 || collected.heldChoices.length > 0,
    wornSlotChoices: [...collected.byWearSlot.values()],
    heldChoices: collected.heldChoices,
  };
};

const permuteInto = (
  items: readonly TargetItemContrib[],
  prefix: TargetItemContrib[],
  used: boolean[],
  out: TargetItemContrib[][],
): boolean => {
  if (prefix.length === items.length) {
    out.push([...prefix]);
    return out.length <= MAX_ENUMERATED_ORDERS;
  }
  for (let i = 0; i < items.length; i += 1) {
    if (used[i]) {
      continue;
    }
    used[i] = true;
    prefix.push(items[i]!);
    const ok = permuteInto(items, prefix, used, out);
    prefix.pop();
    used[i] = false;
    if (!ok) {
      return false;
    }
  }
  return true;
};

const expandHeldCombos = (
  baseCombos: readonly TargetItemContrib[][],
  heldUnits: readonly TargetItemContrib[],
): TargetItemContrib[][] | undefined => {
  const out: TargetItemContrib[][] = [];
  for (const base of baseCombos) {
    out.push(base);
    for (let i = 0; i < heldUnits.length; i += 1) {
      out.push([...base, heldUnits[i]!]);
      for (let j = i + 1; j < heldUnits.length; j += 1) {
        out.push([...base, heldUnits[i]!, heldUnits[j]!]);
      }
      if (out.length > MAX_ENUMERATED_ORDERS) {
        return undefined;
      }
    }
  }
  return out;
};

const enumerateAttributeOrders = (summary: ModifierSummary): readonly (readonly TargetItemContrib[])[] | undefined => {
  let combos: TargetItemContrib[][] = [[]];
  for (const slotChoices of summary.wornSlotChoices) {
    const next: TargetItemContrib[][] = [];
    for (const base of combos) {
      next.push(base);
      for (const choice of slotChoices) {
        next.push([...base, choice]);
      }
      if (next.length > MAX_ENUMERATED_ORDERS) {
        return undefined;
      }
    }
    combos = next;
  }
  const heldUnits = summary.heldChoices.flatMap(({ contrib, copies }) =>
    copies === 2 ? [contrib, contrib] : [contrib],
  );
  const withHeld = expandHeldCombos(combos, heldUnits);
  if (!withHeld) {
    return undefined;
  }
  const orders: TargetItemContrib[][] = [];
  for (const combo of withHeld) {
    if (!permuteInto(combo, [], new Array<boolean>(combo.length).fill(false), orders)) {
      return undefined;
    }
  }
  return orders;
};

const evalExponentByOrders = (
  summary: ModifierSummary,
  innateValue: number,
  exponent: number,
): number | 'unbounded' => {
  const orders = enumerateAttributeOrders(summary);
  if (!orders) {
    return 'unbounded';
  }
  let best = 0;
  for (const order of orders) {
    let prod = 1;
    let sum = 0;
    for (const bundle of order) {
      for (const entry of bundle.rawEntries) {
        prod *= entry.multiply;
        sum += entry.add;
      }
    }
    const rawVal = innateValue * prod + sum;
    const factor = Number.isFinite(rawVal)
      ? (Math.max(ATTRIBUTE_FLOOR, rawVal) / ATTRIBUTE_AVERAGE) ** exponent
      : Number.NaN;
    if (!Number.isFinite(factor) || factor < 0) {
      return 'unbounded';
    }
    best = Math.max(best, factor);
  }
  return best;
};

const boundExponentFeed = (
  summary: ModifierSummary,
  innateValue: number,
  prodCeil: number,
  exponent: number,
): number | 'unbounded' => {
  if (!summary.hasAny) {
    const factor = (Math.max(ATTRIBUTE_FLOOR, innateValue) / ATTRIBUTE_AVERAGE) ** exponent;
    return Number.isFinite(factor) && factor >= 0 ? factor : 'unbounded';
  }
  if (exponent === 0) {
    return 1;
  }
  if (exponent === 1) {
    const posCeil = ceilBinary64(ratAdd(ratFromNumber(prodCeil)!, ratFromNumber(summary.posAddBound)!));
    return posCeil === undefined
      ? 'unbounded'
      : (ceilBinary64(ratMul(ratFromNumber(Math.max(ATTRIBUTE_FLOOR, posCeil))!, rat(1n, BigInt(ATTRIBUTE_AVERAGE)))) ??
          'unbounded');
  }
  return evalExponentByOrders(summary, innateValue, exponent);
};

const evaluateAttributeFactorBound = (
  state: PracticeModifierState,
  attribute: string,
  feed: AttributeFeed,
  innateValue: number,
): number | 'unbounded' | 'unrecognised' => {
  const summary = summarizeTargetModifiers(state, 'attribute', attribute);
  if (summary === 'unrecognised') {
    return 'unrecognised';
  }
  if (summary === 'overflow') {
    return 'unbounded';
  }
  const innateRat = ratFromNumber(innateValue);
  const multRat = ratFromNumber(summary.multBound);
  const absAddRat = ratFromNumber(summary.absAddBound);
  const prodCeil = innateRat && multRat ? ceilBinary64(ratMul(innateRat, multRat)) : undefined;
  if (
    !(absAddRat && prodCeil !== undefined && ceilBinary64(ratAdd(ratFromNumber(prodCeil)!, absAddRat)) !== undefined)
  ) {
    return 'unbounded';
  }
  if ('contest' in feed) {
    const maxFactor = Math.max(0, ...feed.contest.map((point) => Math.abs(point.factor)));
    return Number.isFinite(maxFactor) ? maxFactor : 'unbounded';
  }
  return boundExponentFeed(summary, innateValue, prodCeil, feed.exponent);
};

export interface PracticeAwardInput {
  readonly skill: string;
  readonly from: number;
  readonly tier: number;
  readonly rawAmount: number;
}

export type PracticeBoundResult =
  | { readonly kind: 'ok'; readonly gain: Rational | 'unbounded'; readonly via: 'awake' | 'waiting' }
  | { readonly kind: 'internal' };

const waitingConversionAlwaysZero = (registry: Registry): boolean =>
  (claimed(registry.skillProgression, 'progression')?.recoveryConditions ?? []).some((feed) =>
    feed.curve.every((point) => point.factor <= 0),
  );

/** `practiceForNextLevel` returning `Infinity` when a partial fixture registry omits `skillProgression`. */
export const safePracticeForNextLevel = (registry: Registry, level: number): number =>
  claimed(registry.skillProgression, 'progression') ? practiceForNextLevel(registry, level) : Number.POSITIVE_INFINITY;

const maxWindowThreshold = (registry: Registry, from: number, tier: number): number | undefined => {
  let maxThreshold = 0;
  for (let level = from; level < tier; level += 1) {
    const threshold = safePracticeForNextLevel(registry, level);
    if (!Number.isFinite(threshold)) {
      return undefined;
    }
    maxThreshold = Math.max(maxThreshold, threshold);
  }
  return maxThreshold;
};

const scaleByAttributes = (state: PracticeModifierState, rawAmount: number): number | 'unbounded' | 'internal' => {
  const attrFeeds = claimed(state.registry.skillProgression, 'progression')?.attributes?.practice;
  if (!attrFeeds) {
    return rawAmount;
  }
  const innates = innateAttributes(state.registry, state.startAttributes);
  let scaled = rawAmount;
  for (const [attribute, feed] of Object.entries(attrFeeds)) {
    if (feed === undefined) {
      continue;
    }
    const factor = evaluateAttributeFactorBound(state, attribute, feed, innates[attribute] ?? ATTRIBUTE_AVERAGE);
    if (factor === 'unrecognised') {
      return 'internal';
    }
    if (factor === 'unbounded') {
      return 'unbounded';
    }
    const next = ceilBinary64(ratMul(ratFromNumber(scaled)!, ratFromNumber(factor)!));
    if (next === undefined) {
      return 'unbounded';
    }
    scaled = next;
  }
  return scaled;
};

const applyEffectModifiersAndBound = (
  state: PracticeModifierState,
  scaled: number,
): number | 'unbounded' | 'internal' => {
  const summary = summarizeTargetModifiers(state, 'effect', 'practice.gain');
  if (summary === 'unrecognised') {
    return 'internal';
  }
  if (summary === 'overflow') {
    return 'unbounded';
  }
  const prod = ceilBinary64(ratMul(ratFromNumber(scaled)!, ratFromNumber(summary.multBound)!));
  if (prod === undefined) {
    return 'unbounded';
  }
  const prodRat = ratFromNumber(prod)!;
  if (ceilBinary64(ratAdd(prodRat, ratFromNumber(summary.absAddBound)!)) === undefined) {
    return 'unbounded';
  }
  const rawG = ceilBinary64(ratAdd(prodRat, ratFromNumber(summary.posAddBound)!));
  if (rawG === undefined) {
    return 'unbounded';
  }
  const [minBound, maxBound] = effectBounds('practice.gain');
  const g = Math.max(minBound, Math.min(maxBound, rawG));
  return Number.isFinite(g) ? g : 'unbounded';
};

/** Computes the sound per-award gain bound `gHat` (or `'unbounded'` / `0`) following ADR 0017. */
export const boundPracticeGain = (state: PracticeModifierState, award: PracticeAwardInput): PracticeBoundResult => {
  const via: 'awake' | 'waiting' = state.registry.skills.get(award.skill)?.waitingRecovery ? 'waiting' : 'awake';
  if (award.rawAmount === 0) {
    return { kind: 'ok', gain: ZERO_RAT, via };
  }
  if (!Number.isFinite(award.rawAmount) || award.rawAmount < 0) {
    return { kind: 'ok', gain: 'unbounded', via };
  }
  if (via === 'waiting') {
    return { kind: 'ok', gain: waitingConversionAlwaysZero(state.registry) ? ZERO_RAT : 'unbounded', via };
  }
  const maxThreshold = maxWindowThreshold(state.registry, award.from, award.tier);
  if (maxThreshold === undefined) {
    return { kind: 'ok', gain: 'unbounded', via };
  }
  const scaled = scaleByAttributes(state, award.rawAmount);
  if (scaled === 'internal') {
    return { kind: 'internal' };
  }
  if (scaled === 'unbounded') {
    return { kind: 'ok', gain: 'unbounded', via };
  }
  const g = applyEffectModifiersAndBound(state, scaled);
  if (g === 'internal') {
    return { kind: 'internal' };
  }
  if (g === 'unbounded') {
    return { kind: 'ok', gain: 'unbounded', via };
  }
  if (g === 0) {
    return { kind: 'ok', gain: ZERO_RAT, via };
  }
  const gRat = ratFromNumber(g)!;
  const accSum = ratAdd(ratFromNumber(maxThreshold)!, gRat);
  if (ratCompare(accSum, MAX_VALUE_RAT) > 0n) {
    return { kind: 'ok', gain: 'unbounded', via };
  }
  const scaledUlp = ratMul(TWO_U_RAT, accSum);
  const unitSlack = ratCompare(scaledUlp, MIN_VALUE_RAT) > 0n ? scaledUlp : MIN_VALUE_RAT;
  const steps = BigInt(Math.max(0, award.tier - award.from) + 1);
  return { kind: 'ok', gain: ratAdd(gRat, ratMul({ num: steps, den: 1n }, unitSlack)), via };
};
