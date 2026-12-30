import type { FurnitureDef, ItemDef, Registry } from '@skelly/engine/content';
import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import { ONE_RAT, type Rational } from '@skelly/engine/internal/core/exactLinear.ts';
import { damageAtCondition } from '@skelly/engine/internal/core/items.ts';
import { solveBalance } from '@skelly/engine/internal/core/reachability/balance.ts';
import {
  addItemToBounds,
  addPlacedToBounds,
  createWorldBounds,
} from '@skelly/engine/internal/core/reachability/bounds.ts';
import { computeClosure } from '@skelly/engine/internal/core/reachability/closure.ts';
import {
  entityOrBlockRepairGap,
  itemRepairGap,
  itemWornByEnvironmentalImpact,
  meleeWeaponWearsOnContact,
  repairOpportunitiesForGap,
} from '@skelly/engine/internal/core/reachability/condition.ts';
import {
  itemStock,
  type Operation,
  repairOpportunityStock,
  type Stock,
  stockKey,
  ZERO_INCLUSIVE,
  ZERO_STRICT,
} from '@skelly/engine/internal/core/reachability/contract.ts';
import { diagnoseRecipes } from '@skelly/engine/internal/core/reachability/diagnostics.ts';
import { buildOperations, compatibleAttachmentsForGun } from '@skelly/engine/internal/core/reachability/operations.ts';
import { buildWorldClosureInput } from '@skelly/engine/internal/core/reachability/siteFold.ts';
import { gameMinutes } from '@skelly/engine/internal/core/time.ts';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';

const int = (n: number): Rational => ({ num: BigInt(n), den: 1n });

const addItem = (reg: Registry, id: string, extra: Partial<ItemDef> = {}): void => {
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

describe('capability condition thresholds and repair bounds', () => {
  it('computes exact decimal repair opportunities (0.5 -> 1 by 0.1 = 6) and marks sub-ULP gains unbounded', () => {
    const gap = itemRepairGap(0.5, 1);
    expect(repairOpportunitiesForGap(gap, 0.1, 1)).toBe(6n);
    expect(repairOpportunitiesForGap(gap, Number.MIN_VALUE, 1)).toBe('unbounded');
    expect(repairOpportunitiesForGap(itemRepairGap(1, 1), 0.1, 1)).toBe(0n);

    // Furniture/terrain repair gap uses represented damageAtCondition.
    const durability = 100;
    const ceiling = 0.85;
    const floorDamage = damageAtCondition(ceiling, durability);
    const dmgGap = entityOrBlockRepairGap(floorDamage + 25, ceiling, durability);
    expect(repairOpportunitiesForGap(dmgGap, 10, durability)).toBe(3n);
  });

  it('keeps >=0 and >0 distinct and ensures repair transitions never create items in the total row', () => {
    const totalStock = itemStock('fx_tool', ZERO_INCLUSIVE);
    const usableStock = itemStock('fx_tool', ZERO_STRICT);
    const oppStock = repairOpportunityStock('fx_tool', 'fx_repair');
    const repairOp: Operation = {
      id: 'recipe:fx_repair',
      kind: 'repair',
      origin: { section: 'recipes', id: 'fx_repair', path: 'recipes:fx_repair' },
      source: 'recipe:fx_repair',
      requires: [],
      consumes: [],
      mints: [],
      transitions: [{ type: 'fx_tool', ceiling: 0.9, opportunity: oppStock }],
      empties: [],
      awards: [],
    };
    const makeCtx = (totalCount: number) => ({
      admittedOps: [repairOp],
      finiteStockBounds: new Map([
        [stockKey(totalStock), int(totalCount)],
        [stockKey(usableStock), int(0)],
        [stockKey(oppStock), int(10)],
      ]),
      finiteStocks: new Map<string, Stock>([
        [stockKey(totalStock), totalStock],
        [stockKey(usableStock), usableStock],
        [stockKey(oppStock), oppStock],
      ]),
      itemThresholds: new Map([['fx_tool', [ZERO_INCLUSIVE, ZERO_STRICT, { value: 0.9, strict: false }]]]),
      vesselsNeedingEmptyRow: new Set<string>(),
      startingSkills: {},
      skillThreshold: () => 10,
    });

    // Broken tool satisfies component demand (>=0) directly, and 1 usable tool after repair.
    expect(
      solveBalance(makeCtx(1), {
        directDemands: [{ stock: totalStock, amount: ONE_RAT }],
        groups: [],
        requiredLevels: {},
      }),
    ).toEqual({
      kind: 'feasible',
    });
    expect(
      solveBalance(makeCtx(1), {
        directDemands: [{ stock: usableStock, amount: ONE_RAT }],
        groups: [],
        requiredLevels: {},
      }),
    ).toEqual({
      kind: 'feasible',
    });
    // Mutant check: 1 repairable tool cannot become 2 usable tools even with 10 repair opportunities.
    expect(
      solveBalance(makeCtx(1), {
        directDemands: [{ stock: usableStock, amount: int(2) }],
        groups: [],
        requiredLevels: {},
      }).kind,
    ).toBe('shortfall');
    // Positive control: 2 tools can both be repaired to usable.
    expect(
      solveBalance(makeCtx(2), {
        directDemands: [{ stock: usableStock, amount: int(2) }],
        groups: [],
        requiredLevels: {},
      }),
    ).toEqual({
      kind: 'feasible',
    });
  });

  it('caps repair training when no recurring damage path exists and lifts the cap under environmental landing wear', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const prog = claimed(reg.skillProgression, 'progression')!;
    reg.skillProgression.set(prog.id, { ...prog, practicePerLevel: 100, attributes: {} });
    for (const [existingId, existing] of reg.skills) {
      if (existing.capability === 'crafting') {
        reg.skills.set(existingId, { ...existing, capability: undefined });
      }
    }
    reg.skills.set('fx_repair_skill', {
      id: 'fx_repair_skill',
      name: 'Repair',
      capability: 'crafting',
      training: { craftingTierOffset: 4 },
    });

    const body = claimed(reg.body, 'player')!;
    const landingRegion = body.landing.regions[0]!.region;
    const landingSlot = body.coverage[landingRegion][0]!;

    // Non-wearable item: cannot suffer environmental landing wear -> repair opportunities stay finite.
    addItem(reg, 'fx_gadget');
    reg.recipes.set('fx_repair_gadget', {
      id: 'fx_repair_gadget',
      category: 'fixture_category',
      tags: [],
      searchTerms: [],
      result: { item: 'fx_gadget', count: 1 },
      kind: 'repair',
      repair: { skill: 'crafting', amount: 0.5, perSkill: 0 },
      timeGameMinutes: gameMinutes(40),
      skills: { crafting: 0 },
      qualities: {},
      components: [],
    });
    const gadgetTotal = itemStock('fx_gadget', ZERO_INCLUSIVE);
    const gadgetOpp = repairOpportunityStock('fx_gadget', 'fx_repair_gadget');
    const ops = buildOperations({ registry: reg });

    // Only 1 repair opportunity (40 practice < 100 threshold): cannot reach level 1.
    const finiteClosure = computeClosure({
      registry: reg,
      operations: ops,
      finiteStockBounds: new Map([
        [stockKey(gadgetTotal), ONE_RAT],
        [stockKey(gadgetOpp), ONE_RAT],
      ]),
      finiteStocks: new Map<string, Stock>([
        [stockKey(gadgetTotal), gadgetTotal],
        [stockKey(gadgetOpp), gadgetOpp],
      ]),
      initialPresentItems: new Set(['fx_gadget']),
      initialUsableItems: new Set(['fx_gadget']),
      initialPlacedTypes: new Set(),
      startingKnownRecipes: new Set(['fx_repair_gadget']),
    });
    expect(finiteClosure.getInternalError()).toBeUndefined();
    expect(finiteClosure.achievableSkillLevels.get('fx_repair_skill')).toBe(0);

    // Control 1: 3 initial opportunities (3 * 40 >= 100) reaches level 1.
    const enoughClosure = computeClosure({
      registry: reg,
      operations: ops,
      finiteStockBounds: new Map([
        [stockKey(gadgetTotal), ONE_RAT],
        [stockKey(gadgetOpp), int(3)],
      ]),
      finiteStocks: new Map<string, Stock>([
        [stockKey(gadgetTotal), gadgetTotal],
        [stockKey(gadgetOpp), gadgetOpp],
      ]),
      initialPresentItems: new Set(['fx_gadget']),
      initialUsableItems: new Set(['fx_gadget']),
      initialPlacedTypes: new Set(),
      startingKnownRecipes: new Set(['fx_repair_gadget']),
    });
    expect(enoughClosure.achievableSkillLevels.get('fx_repair_skill')).toBeGreaterThanOrEqual(1);

    // Control 2: wearable item exposed to environmental landing impact (no actors) gets recurring wear -> unbounded repair opportunities!
    addItem(reg, 'fx_boots', {
      wearable: { slot: landingSlot, encumbrance: 0, warmth: 0, wearPerDamage: 0.05 },
    });
    expect(itemWornByEnvironmentalImpact(reg, 'fx_boots')).toBe(true);
    expect(meleeWeaponWearsOnContact(reg, 'fx_boots')).toBe(false);
    reg.recipes.set('fx_repair_boots', {
      id: 'fx_repair_boots',
      category: 'fixture_category',
      tags: [],
      searchTerms: [],
      result: { item: 'fx_boots', count: 1 },
      kind: 'repair',
      repair: { skill: 'crafting', amount: 0.5, perSkill: 0 },
      timeGameMinutes: gameMinutes(40),
      skills: { crafting: 0 },
      qualities: {},
      components: [],
    });
    const bootsTotal = itemStock('fx_boots', ZERO_INCLUSIVE);
    const bootsOpp = repairOpportunityStock('fx_boots', 'fx_repair_boots');
    const landingClosure = computeClosure({
      registry: reg,
      operations: buildOperations({ registry: reg }),
      finiteStockBounds: new Map([
        [stockKey(bootsTotal), ONE_RAT],
        [stockKey(bootsOpp), int(0)],
      ]),
      finiteStocks: new Map<string, Stock>([
        [stockKey(bootsTotal), bootsTotal],
        [stockKey(bootsOpp), bootsOpp],
      ]),
      initialPresentItems: new Set(['fx_boots']),
      initialUsableItems: new Set(['fx_boots']),
      initialPlacedTypes: new Set(),
      startingKnownRecipes: new Set(['fx_repair_boots']),
    });
    expect(landingClosure.damageableBy.get('fx_boots')?.has('environmentalImpact')).toBe(true);
    expect(landingClosure.achievableSkillLevels.get('fx_repair_skill')).toBeGreaterThanOrEqual(1);
  });

  it('initializes bounded zero repair opportunities for pristine non-wearing items through buildWorldClosureInput (Finding 4)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const playerBody = claimed(reg.body, 'player')!;
    const landingRegion = playerBody.landing.regions.find((r) => r.weight > 0)!.region;
    const landingSlot = playerBody.coverage[landingRegion][0]!;
    const baseCrafting = structuredClone(reg.skills.get('crafting')!);
    reg.skills.set('crafting', { ...baseCrafting, training: { ...baseCrafting.training, craftingTierOffset: 3 } });
    addItem(reg, 'fx_pristine_gear');
    addItem(reg, 'fx_patch_mat');
    reg.recipes.set('fx_repair_pristine', {
      id: 'fx_repair_pristine',
      category: 'fixture_category',
      tags: [],
      searchTerms: [],
      result: { item: 'fx_pristine_gear', count: 1 },
      kind: 'repair',
      repair: { skill: 'crafting', amount: 0.25, perSkill: 0 },
      timeGameMinutes: gameMinutes(120),
      skills: { crafting: 0 },
      qualities: {},
      components: [[{ item: 'fx_patch_mat', count: 1 }]],
    });

    // Negative control: pristine non-wearing item through buildWorldClosureInput cannot admit repair or award practice.
    const pristineBounds = createWorldBounds();
    addItemToBounds(pristineBounds, {
      type: 'fx_pristine_gear',
      count: 1,
      minCondition: 1,
      maxCondition: 1,
      origin: 'test',
    });
    addItemToBounds(pristineBounds, {
      type: 'fx_patch_mat',
      count: 5,
      minCondition: 1,
      maxCondition: 1,
      origin: 'test',
    });
    const pristineInput = buildWorldClosureInput({
      registry: reg,
      bounds: pristineBounds,
      startingKnownRecipes: new Set(['fx_repair_pristine']),
    });
    const pristineClosure = computeClosure(pristineInput);
    expect(pristineClosure.getInternalError()).toBeUndefined();
    expect(pristineClosure.admittedRecipes.has('fx_repair_pristine')).toBe(false);
    expect(pristineClosure.achievableSkillLevels.get('crafting') ?? 0).toBe(0);
    const diag = diagnoseRecipes({
      registry: reg,
      closureInput: pristineInput,
      closure: pristineClosure,
      diagnosedRecipeIds: ['fx_repair_pristine'],
      mode: 'any-alternative',
      allowBooks: true,
    });
    expect(diag).toContainEqual(
      expect.objectContaining({
        recipe: 'fx_repair_pristine',
        code: 'repair-no-damage-path',
      }),
    );

    // Positive control 1: initially damaged copy yields bounded repair opportunities and admits repair.
    const damagedBounds = createWorldBounds();
    addItemToBounds(damagedBounds, {
      type: 'fx_pristine_gear',
      count: 1,
      minCondition: 0.5,
      maxCondition: 0.5,
      origin: 'test',
    });
    addItemToBounds(damagedBounds, {
      type: 'fx_patch_mat',
      count: 5,
      minCondition: 1,
      maxCondition: 1,
      origin: 'test',
    });
    const damagedClosure = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: damagedBounds,
        startingKnownRecipes: new Set(['fx_repair_pristine']),
      }),
    );
    expect(damagedClosure.admittedRecipes.has('fx_repair_pristine')).toBe(true);
    expect(damagedClosure.achievableSkillLevels.get('crafting') ?? 0).toBeGreaterThanOrEqual(1);

    // Positive control 2: giving the pristine item a reachable damage source (landing wear) admits repair.
    addItem(reg, 'fx_pristine_gear', {
      wearable: { slot: landingSlot, encumbrance: 0, warmth: 0, wearPerDamage: 0.05 },
    });
    const wearingClosure = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: pristineBounds,
        startingKnownRecipes: new Set(['fx_repair_pristine']),
      }),
    );
    expect(wearingClosure.damageableBy.get('fx_pristine_gear')?.has('environmentalImpact')).toBe(true);
    expect(wearingClosure.admittedRecipes.has('fx_repair_pristine')).toBe(true);
  });

  it('unlocks sub-ULP repair opportunities only after housing removal or attachment shot is admitted (R2 Finding 4)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const baseCrafting = structuredClone(reg.skills.get('crafting')!);
    reg.skills.set('crafting', { ...baseCrafting, training: { ...baseCrafting.training, craftingTierOffset: 3 } });
    const prog = structuredClone(claimed(reg.skillProgression, 'progression')!);
    reg.skillProgression.set(prog.id, { ...prog, practicePerLevel: 10 });

    // Part A: worn removable housing part with Number.MIN_VALUE repair gain.
    addItem(reg, 'fx_subulp_hpart');
    addItem(reg, 'fx_subulp_mat');
    addItem(reg, 'fx_subulp_wrench', { tool: { qualities: { fxSubUlpQ: 1 } } });
    reg.partBlueprints.set('fx_subulp_bp', {
      id: 'fx_subulp_bp',
      slots: [
        {
          id: 'core',
          name: 'Core',
          accepts: ['fx_subulp_hpart'],
          initial: { item: 'fx_subulp_hpart', condition: [0.5, 0.5] },
          service: { timeGameMinutes: gameMinutes(1), skills: {}, qualities: { fxSubUlpQ: 1 } },
        },
      ],
    });
    const baseFurn = structuredClone(reg.furniture.values().next().value!);
    const housingFurn: FurnitureDef = {
      ...baseFurn,
      id: 'fx_subulp_housing',
      name: 'SubULP Housing',
      breach: { ...baseFurn.breach, minimumStrength: 10_000 },
      workstation: undefined,
      power: undefined,
      charger: undefined,
      takeApart: { parts: 'fx_subulp_bp' },
    };
    reg.furniture.set('fx_subulp_housing', housingFurn);
    reg.recipes.set('fx_rep_subulp_hpart', {
      id: 'fx_rep_subulp_hpart',
      category: 'fixture_category',
      tags: [],
      searchTerms: [],
      result: { item: 'fx_subulp_hpart', count: 1 },
      kind: 'repair',
      repair: { skill: 'crafting', amount: Number.MIN_VALUE, perSkill: 0 },
      timeGameMinutes: gameMinutes(60),
      skills: { crafting: 0 },
      qualities: {},
      components: [[{ item: 'fx_subulp_mat', count: 1 }]],
    });

    const runHousing = (withWrench: boolean) => {
      const bounds = createWorldBounds();
      addPlacedToBounds(bounds, {
        furniture: 'fx_subulp_housing',
        count: 1,
        removable: false,
        nonEssential: true,
        origin: 'test',
      });
      addItemToBounds(bounds, { type: 'fx_subulp_mat', count: 5, origin: 'test' });
      if (withWrench) {
        addItemToBounds(bounds, { type: 'fx_subulp_wrench', count: 1, origin: 'test' });
      }
      return computeClosure(
        buildWorldClosureInput({
          registry: reg,
          bounds,
          startingKnownRecipes: new Set(['fx_rep_subulp_hpart']),
        }),
      );
    };

    // Negative control: without removal tool (and with unsmashable breach strength), worn part stays sealed.
    const sealed = runHousing(false);
    expect(sealed.getInternalError()).toBeUndefined();
    expect(sealed.admittedRecipes.has('fx_rep_subulp_hpart')).toBe(false);
    // Positive control: adding removal tool admits removal, unlocking unbounded sub-ULP repair & practice.
    const removed = runHousing(true);
    expect(removed.getInternalError()).toBeUndefined();
    expect(removed.admittedRecipes.has('fx_rep_subulp_hpart')).toBe(true);
    expect(removed.achievableSkillLevels.get('crafting') ?? 0).toBeGreaterThanOrEqual(1);

    // Part B: gun attachment shot wear with Number.MIN_VALUE repair gain.
    const attachment = [...reg.items.values()].find((i) => (i.firearmAttachmentEffects?.wearPerShot ?? 0) > 0)!;
    expect(attachment).toBeDefined();
    const gun = [...reg.items.values()].find(
      (i) =>
        i.firearm &&
        i.model !== undefined &&
        reg.models.get(i.model)?.gun?.calibre !== undefined &&
        compatibleAttachmentsForGun(reg, i).includes(attachment.id),
    )!;
    expect(gun).toBeDefined();
    const gunCalibre = reg.models.get(gun.model!)!.gun!.calibre!;
    const ammo = [...reg.items.values()].find((i) => i.ammo?.calibre === gunCalibre)!;
    expect(ammo).toBeDefined();

    reg.recipes.set('fx_rep_subulp_att', {
      id: 'fx_rep_subulp_att',
      category: 'fixture_category',
      tags: [],
      searchTerms: [],
      result: { item: attachment.id, count: 1 },
      kind: 'repair',
      repair: { skill: 'crafting', amount: Number.MIN_VALUE, perSkill: 0 },
      timeGameMinutes: gameMinutes(60),
      skills: { crafting: 0 },
      qualities: {},
      components: [[{ item: 'fx_subulp_mat', count: 1 }]],
    });

    const runShot = (withAmmo: boolean) => {
      const bounds = createWorldBounds();
      addItemToBounds(bounds, { type: gun.id, count: 1, origin: 'test' });
      addItemToBounds(bounds, { type: attachment.id, count: 1, origin: 'test' });
      addItemToBounds(bounds, { type: 'fx_subulp_mat', count: 5, origin: 'test' });
      if (withAmmo) {
        addItemToBounds(bounds, { type: ammo.id, count: 1, origin: 'test' });
      }
      return computeClosure(
        buildWorldClosureInput({
          registry: reg,
          bounds,
          startingKnownRecipes: new Set(['fx_rep_subulp_att']),
        }),
      );
    };

    // Negative control: without compatible ammo, shot op stays unadmitted and attachment repair stays blocked.
    const noShot = runShot(false);
    expect(noShot.getInternalError()).toBeUndefined();
    expect(noShot.admittedRecipes.has('fx_rep_subulp_att')).toBe(false);
    // Positive control: adding ammo admits the shot op, unlocking unbounded sub-ULP attachment repair.
    const shotRes = runShot(true);
    expect(shotRes.admittedRecipes.has('fx_rep_subulp_att')).toBe(true);
    expect(shotRes.achievableSkillLevels.get('crafting') ?? 0).toBeGreaterThanOrEqual(1);
  });
});
