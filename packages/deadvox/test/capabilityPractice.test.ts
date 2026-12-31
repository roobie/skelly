import type { ItemDef, Registry } from '@skelly/engine/content';
import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import { Character } from '@skelly/engine/internal/core/character.ts';
import { ONE_RAT, type Rational, ratFromNumber } from '@skelly/engine/internal/core/exactLinear.ts';
import { ATTRIBUTE_AVERAGE, modified } from '@skelly/engine/internal/core/modifiers.ts';
import { createWorldBounds } from '@skelly/engine/internal/core/reachability/bounds.ts';
import { computeClosure } from '@skelly/engine/internal/core/reachability/closure.ts';
import { itemStock, type Stock, stockKey } from '@skelly/engine/internal/core/reachability/contract.ts';
import { buildOperations } from '@skelly/engine/internal/core/reachability/operations.ts';
import { boundPracticeGain, ceilBinary64 } from '@skelly/engine/internal/core/reachability/practice.ts';
import { buildWorldClosureInput } from '@skelly/engine/internal/core/reachability/siteFold.ts';
import { gameMinutes } from '@skelly/engine/internal/core/time.ts';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';

const int = (n: number): Rational => ({ num: BigInt(n), den: 1n });

const fixtureRegistry = (): Registry => {
  const reg = baseRegistry();
  reg.recipes.clear();
  return reg;
};

const addSimpleItem = (reg: Registry, id: string, extra: Partial<ItemDef> = {}): void => {
  reg.items.set(id, {
    id,
    workInProgress: false,
    name: id,
    category: 'material',
    weight: 1,
    size: [1, 1],
    ...extra,
  });
};

const configureProgression = (
  reg: Registry,
  opts: {
    practicePerLevel?: number;
    attributes?: Record<string, { exponent: number }>;
    zeroRecoveryCondition?: boolean;
  },
): void => {
  const prog = claimed(reg.skillProgression, 'progression')!;
  reg.skillProgression.set(prog.id, {
    ...prog,
    ...(opts.practicePerLevel === undefined ? {} : { practicePerLevel: opts.practicePerLevel }),
    ...(opts.attributes === undefined ? {} : { attributes: { ...prog.attributes, practice: opts.attributes } }),
    ...(opts.zeroRecoveryCondition
      ? {
          recoveryConditions: [
            {
              input: 'calories',
              interpolation: 'step',
              curve: [
                { at: 0, factor: 0 },
                { at: 100, factor: 0 },
              ],
            },
          ],
        }
      : {}),
  });
};

const addSkill = (reg: Registry, id: string, waiting = false, claimCrafting = false): void => {
  if (claimCrafting) {
    for (const [existingId, existing] of reg.skills) {
      if (existing.capability === 'crafting') {
        reg.skills.set(existingId, { ...existing, capability: undefined });
      }
    }
  }
  reg.skills.set(id, {
    id,
    name: id,
    ...(claimCrafting ? { capability: 'crafting' as const } : {}),
    training: { craftingTierOffset: 4 },
    ...(waiting ? { waitingRecovery: { levelsPerFullRecovery: 0.5 } } : {}),
  });
};

const ratToNumber = (r: Rational): number => Number(r.num) / Number(r.den);

describe('capability practice bounds and triggers', () => {
  it('returns zero gain for zero raw awards even with positive additive practice modifiers', () => {
    const reg = fixtureRegistry();
    addSkill(reg, 'fx_skill');
    addSimpleItem(reg, 'fx_charm', {
      modifiers: [{ effect: 'practice.gain', while: 'wielded', add: 500 }],
    });
    const res = boundPracticeGain(
      { registry: reg, presentItems: new Set(['fx_charm']), mayHaveTwo: () => false },
      { skill: 'fx_skill', from: 0, tier: 4, rawAmount: 0 },
    );
    expect(res).toEqual({ kind: 'ok', gain: { num: 0n, den: 1n }, via: 'awake' });
  });

  it('bounds order-free multipliers above every runtime equipment order', () => {
    const reg = fixtureRegistry();
    addSkill(reg, 'fx_skill');
    configureProgression(reg, { practicePerLevel: 100, attributes: {} });
    const mults = [1.1, 1.3, 1.7] as const;
    addSimpleItem(reg, 'fx_hat', {
      wearable: { slot: 'head', encumbrance: 0, warmth: 0 },
      modifiers: [{ effect: 'practice.gain', while: 'worn', multiply: mults[0] }],
    });
    addSimpleItem(reg, 'fx_m1', {
      modifiers: [{ effect: 'practice.gain', while: 'wielded', multiply: mults[1] }],
    });
    addSimpleItem(reg, 'fx_m2', {
      modifiers: [{ effect: 'practice.gain', while: 'wielded', multiply: mults[2] }],
    });
    const bound = boundPracticeGain(
      { registry: reg, presentItems: new Set(['fx_hat', 'fx_m1', 'fx_m2']), mayHaveTwo: () => false },
      { skill: 'fx_skill', from: 0, tier: 2, rawAmount: 10 },
    );
    expect(bound.kind).toBe('ok');
    if (bound.kind === 'ok' && bound.gain !== 'unbounded') {
      const orders = [
        [mults[0], mults[1], mults[2]],
        [mults[0], mults[2], mults[1]],
        [mults[1], mults[0], mults[2]],
        [mults[1], mults[2], mults[0]],
        [mults[2], mults[0], mults[1]],
        [mults[2], mults[1], mults[0]],
      ];
      for (const order of orders) {
        const runtimeGain = modified('practice.gain', 10, {
          modifiers: order.map((multiply, idx) => ({ effect: 'practice.gain', source: `m${idx}`, multiply })),
        });
        expect(ratToNumber(bound.gain)).toBeGreaterThanOrEqual(runtimeGain);
      }
    }
  });

  it('rejects a skill level requiring three simultaneously wielded items and allows it with two held plus one worn', () => {
    const reg = fixtureRegistry();
    addSkill(reg, 'fx_skill', false, true);
    configureProgression(reg, { practicePerLevel: 100, attributes: {} });
    addSimpleItem(reg, 'fx_token');
    addSimpleItem(reg, 'fx_out');
    for (const id of ['fx_w1', 'fx_w2', 'fx_w3']) {
      addSimpleItem(reg, id, {
        modifiers: [{ effect: 'practice.gain', while: 'wielded', add: 40 }],
      });
    }
    reg.recipes.set('fx_train', {
      id: 'fx_train',
      category: 'fixture_category',
      tags: [],
      searchTerms: [],
      result: { item: 'fx_out', count: 1 },
      timeGameMinutes: gameMinutes(1),
      skills: { crafting: 0 },
      qualities: {},
      components: [[{ item: 'fx_token', count: 1 }]],
    });

    const stocks = new Map<string, Rational>([
      [stockKey(itemStock('fx_token')), ONE_RAT],
      [stockKey(itemStock('fx_w1')), ONE_RAT],
      [stockKey(itemStock('fx_w2')), ONE_RAT],
      [stockKey(itemStock('fx_w3')), ONE_RAT],
      [stockKey(itemStock('fx_out')), int(0)],
    ]);
    const stockObjs = new Map<string, Stock>([
      [stockKey(itemStock('fx_token')), itemStock('fx_token')],
      [stockKey(itemStock('fx_w1')), itemStock('fx_w1')],
      [stockKey(itemStock('fx_w2')), itemStock('fx_w2')],
      [stockKey(itemStock('fx_w3')), itemStock('fx_w3')],
      [stockKey(itemStock('fx_out')), itemStock('fx_out')],
    ]);

    // 1 + 40 + 40 = 81 < 100 (three wielded cannot stack; max two hands).
    const threeHeld = computeClosure({
      registry: reg,
      operations: buildOperations({ registry: reg }),
      finiteStockBounds: stocks,
      finiteStocks: stockObjs,
      initialPresentItems: new Set(['fx_token', 'fx_w1', 'fx_w2', 'fx_w3']),
      initialUsableItems: new Set(['fx_token', 'fx_w1', 'fx_w2', 'fx_w3']),
      initialPlacedTypes: new Set(),
      startingKnownRecipes: new Set(['fx_train']),
    });
    expect(threeHeld.getInternalError()).toBeUndefined();
    expect(threeHeld.achievableSkillLevels.get('fx_skill')).toBe(0);

    // Control: making fx_w3 wearable with a worn modifier lets 2 held + 1 worn reach 1 + 120 = 121 >= 100.
    addSimpleItem(reg, 'fx_w3', {
      wearable: { slot: 'head', encumbrance: 0, warmth: 0 },
      modifiers: [{ effect: 'practice.gain', while: 'worn', add: 40 }],
    });
    const twoHeldOneWorn = computeClosure({
      registry: reg,
      operations: buildOperations({ registry: reg }),
      finiteStockBounds: stocks,
      finiteStocks: stockObjs,
      initialPresentItems: new Set(['fx_token', 'fx_w1', 'fx_w2', 'fx_w3']),
      initialUsableItems: new Set(['fx_token', 'fx_w1', 'fx_w2', 'fx_w3']),
      initialPlacedTypes: new Set(),
      startingKnownRecipes: new Set(['fx_train']),
    });
    expect(twoHeldOneWorn.achievableSkillLevels.get('fx_skill')).toBeGreaterThanOrEqual(1);
  });

  it('credits a crafted output item as a wielded practice modifier on its own admitted award', () => {
    const reg = fixtureRegistry();
    addSkill(reg, 'fx_skill', false, true);
    configureProgression(reg, { practicePerLevel: 50, attributes: {} });
    addSimpleItem(reg, 'fx_token');
    addSimpleItem(reg, 'fx_charm', {
      modifiers: [{ effect: 'practice.gain', while: 'wielded', add: 60 }],
    });
    reg.recipes.set('fx_make_charm', {
      id: 'fx_make_charm',
      category: 'fixture_category',
      tags: [],
      searchTerms: [],
      result: { item: 'fx_charm', count: 1 },
      timeGameMinutes: gameMinutes(1),
      skills: { crafting: 0 },
      qualities: {},
      components: [[{ item: 'fx_token', count: 1 }]],
    });
    const tokenStock = itemStock('fx_token');
    const charmStock = itemStock('fx_charm');
    const res = computeClosure({
      registry: reg,
      operations: buildOperations({ registry: reg }),
      finiteStockBounds: new Map([
        [stockKey(tokenStock), ONE_RAT],
        [stockKey(charmStock), int(0)],
      ]),
      finiteStocks: new Map([
        [stockKey(tokenStock), tokenStock],
        [stockKey(charmStock), charmStock],
      ]),
      initialPresentItems: new Set(['fx_token']),
      initialUsableItems: new Set(['fx_token']),
      initialPlacedTypes: new Set(),
      startingKnownRecipes: new Set(['fx_make_charm']),
    });
    // Base raw award is 1 (< 50), but wielding the newly crafted charm adds 60 -> reaches level 1.
    expect(res.achievableSkillLevels.get('fx_skill')).toBeGreaterThanOrEqual(1);
  });

  it('recomputes admitted gains when mayHaveTwo flips true for a wielded practice modifier', () => {
    const reg = fixtureRegistry();
    addSkill(reg, 'fx_skill', false, true);
    configureProgression(reg, { practicePerLevel: 100, attributes: {} });
    addSimpleItem(reg, 'fx_token');
    addSimpleItem(reg, 'fx_ore');
    addSimpleItem(reg, 'fx_out');
    addSimpleItem(reg, 'fx_charm', {
      modifiers: [{ effect: 'practice.gain', while: 'wielded', add: 60 }],
    });
    reg.recipes.set('fx_train', {
      id: 'fx_train',
      category: 'fixture_category',
      tags: [],
      searchTerms: [],
      result: { item: 'fx_out', count: 1 },
      timeGameMinutes: gameMinutes(1),
      skills: { crafting: 0 },
      qualities: {},
      components: [[{ item: 'fx_token', count: 1 }]],
    });
    reg.recipes.set('fx_clone_charm', {
      id: 'fx_clone_charm',
      category: 'fixture_category',
      tags: [],
      searchTerms: [],
      result: { item: 'fx_charm', count: 1 },
      timeGameMinutes: gameMinutes(1),
      skills: {},
      qualities: {},
      components: [[{ item: 'fx_ore', count: 1 }]],
    });
    const tokenStock = itemStock('fx_token');
    const oreStock = itemStock('fx_ore');
    const charmStock = itemStock('fx_charm');
    const outStock = itemStock('fx_out');
    const makeStocks = (oreCount: number) => ({
      bounds: new Map([
        [stockKey(tokenStock), ONE_RAT],
        [stockKey(oreStock), int(oreCount)],
        [stockKey(charmStock), ONE_RAT],
        [stockKey(outStock), int(0)],
      ]),
      objs: new Map<string, Stock>([
        [stockKey(tokenStock), tokenStock],
        [stockKey(oreStock), oreStock],
        [stockKey(charmStock), charmStock],
        [stockKey(outStock), outStock],
      ]),
    });

    // With 1 charm only (no ore to make a second): 1 + 60 = 61 < 100 -> level 0.
    const oneCharm = makeStocks(0);
    const resOne = computeClosure({
      registry: reg,
      operations: buildOperations({ registry: reg }),
      finiteStockBounds: oneCharm.bounds,
      finiteStocks: oneCharm.objs,
      initialPresentItems: new Set(['fx_token', 'fx_charm']),
      initialUsableItems: new Set(['fx_token', 'fx_charm']),
      initialPlacedTypes: new Set(),
      startingKnownRecipes: new Set(['fx_train', 'fx_clone_charm']),
    });
    expect(resOne.getInternalError()).toBeUndefined();
    expect(resOne.mayHaveTwo('fx_charm')).toBe(false);
    expect(resOne.achievableSkillLevels.get('fx_skill')).toBe(0);

    // With 1 ore, fx_clone_charm mints a 2nd charm -> mayHaveTwo flips true -> 1 + 120 = 121 >= 100 -> level 1!
    const twoCharms = makeStocks(1);
    const resTwo = computeClosure({
      registry: reg,
      operations: buildOperations({ registry: reg }),
      finiteStockBounds: twoCharms.bounds,
      finiteStocks: twoCharms.objs,
      initialPresentItems: new Set(['fx_token', 'fx_ore', 'fx_charm']),
      initialUsableItems: new Set(['fx_token', 'fx_ore', 'fx_charm']),
      initialPlacedTypes: new Set(),
      startingKnownRecipes: new Set(['fx_train', 'fx_clone_charm']),
    });
    expect(resTwo.mayHaveTwo('fx_charm')).toBe(true);
    expect(resTwo.achievableSkillLevels.get('fx_skill')).toBeGreaterThanOrEqual(1);
  });

  it('handles subnormal intermediate attribute scaling without falling below the runtime result', () => {
    const reg = fixtureRegistry();
    addSkill(reg, 'fx_skill');
    reg.attributes.set('fxA1', { id: 'fxA1', name: 'A1' });
    reg.attributes.set('fxA2', { id: 'fxA2', name: 'A2' });
    configureProgression(reg, {
      practicePerLevel: 3.5e-16,
      attributes: { fxA1: { exponent: 1074 }, fxA2: { exponent: 1023 } },
    });
    const startAttributes = { fxA1: ATTRIBUTE_AVERAGE / 2, fxA2: ATTRIBUTE_AVERAGE * 2 };
    const char = new Character(reg);
    char.initializeAttributes(startAttributes);
    char.awardPractice('fx_skill', 0.6, 2);
    expect(char.skills.fx_skill).toBe(1);

    const bound = boundPracticeGain(
      { registry: reg, startAttributes, presentItems: new Set(), mayHaveTwo: () => false },
      { skill: 'fx_skill', from: 0, tier: 2, rawAmount: 0.6 },
    );
    expect(bound.kind).toBe('ok');
    if (bound.kind === 'ok' && bound.gain !== 'unbounded') {
      expect(ratToNumber(bound.gain)).toBeGreaterThanOrEqual(3.5e-16);
    }
    expect(ceilBinary64(ratFromNumber(Number.MIN_VALUE)!)).toBe(Number.MIN_VALUE);
  });

  it('marks accumulator overflow as unbounded so runtime overflow levels are never falsely rejected', () => {
    const reg = fixtureRegistry();
    addSkill(reg, 'fx_skill');
    configureProgression(reg, { practicePerLevel: 4e307, attributes: {} });
    const bound = boundPracticeGain(
      { registry: reg, presentItems: new Set(), mayHaveTwo: () => false },
      { skill: 'fx_skill', from: 0, tier: 4, rawAmount: 1.5e308 },
    );
    expect(bound).toEqual({ kind: 'ok', gain: 'unbounded', via: 'awake' });
  });

  it('classifies waiting recovery as unbounded when conversion is positive, zero when condition factor is always zero, and always tier-capped', () => {
    const reg = fixtureRegistry();
    addSkill(reg, 'fx_wait', true);
    const positive = boundPracticeGain(
      { registry: reg, presentItems: new Set(), mayHaveTwo: () => false },
      { skill: 'fx_wait', from: 0, tier: 3, rawAmount: 5 },
    );
    expect(positive).toEqual({ kind: 'ok', gain: 'unbounded', via: 'waiting' });

    configureProgression(reg, { zeroRecoveryCondition: true });
    const zeroFactor = boundPracticeGain(
      { registry: reg, presentItems: new Set(), mayHaveTwo: () => false },
      { skill: 'fx_wait', from: 0, tier: 3, rawAmount: 5 },
    );
    expect(zeroFactor).toEqual({ kind: 'ok', gain: { num: 0n, den: 1n }, via: 'waiting' });
  });

  it('admits unarmed melee contact against pieces and keeps blocking strictly hostile-only', () => {
    const reg = fixtureRegistry();
    const meleeSkill = claimed(reg.skills, 'meleeCombat')!;

    // No hostile guardable strike (landing damage only) -> meleeBlock is not emitted; piece contact trains via unarmed.
    const noHostileOps = buildOperations({
      registry: reg,
      hasStrikablePiece: true,
      hasHostileGuardableStrike: false,
    });
    expect(noHostileOps.some((op) => op.id === 'trigger:meleeBlock')).toBe(false);
    expect(noHostileOps.some((op) => op.id === 'trigger:meleeContact')).toBe(true);

    const emptyWorld = buildWorldClosureInput({ registry: reg, bounds: createWorldBounds() });

    const noHostileClosure = computeClosure({
      registry: reg,
      operations: noHostileOps,
      finiteStockBounds: emptyWorld.finiteStockBounds,
      finiteStocks: emptyWorld.finiteStocks,
      initialPresentItems: new Set(),
      initialUsableItems: new Set(),
      initialPlacedTypes: new Set(),
      hasStrikablePiece: true,
    });
    expect(noHostileClosure.admittedOps.has('trigger:meleeContact')).toBe(true);
    expect(noHostileClosure.achievableSkillLevels.get(meleeSkill.id)!).toBeGreaterThan(0);

    // Positive control: hostile guardable strike admits trigger:meleeBlock with empty hands (no weapon).
    const hostileOps = buildOperations({
      registry: reg,
      hasHostileGuardableStrike: true,
      maxGuardableDamage: 10,
    });
    expect(hostileOps.some((op) => op.id === 'trigger:meleeBlock')).toBe(true);
    const hostileClosure = computeClosure({
      registry: reg,
      operations: hostileOps,
      finiteStockBounds: emptyWorld.finiteStockBounds,
      finiteStocks: emptyWorld.finiteStocks,
      initialPresentItems: new Set(),
      initialUsableItems: new Set(),
      initialPlacedTypes: new Set(),
    });
    expect(hostileClosure.getInternalError()).toBeUndefined();
    expect(hostileClosure.admittedOps.has('trigger:meleeBlock')).toBe(true);
    expect(hostileClosure.achievableSkillLevels.get(meleeSkill.id)!).toBeGreaterThan(0);
    // Unarmed contact wears no item.
    expect(hostileClosure.damageableBy.size).toBe(0);
    // Cross-skill isolation: melee awards must not raise crafting skill level.
    const craftingSkill = claimed(reg.skills, 'crafting')!;
    expect(hostileClosure.achievableSkillLevels.get(craftingSkill.id)).toBe(0);
  });
});
