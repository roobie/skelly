import type { ItemDef, Registry } from '@skelly/engine/content';
import { disassemblyLiquidOutputs } from '@skelly/engine/internal/core/disassembly.ts';
import { ONE_RAT, type Rational } from '@skelly/engine/internal/core/exactLinear.ts';
import { validLiquidRecoveryChoices } from '@skelly/engine/internal/core/liquids.ts';
import { addItemToBounds, createWorldBounds } from '@skelly/engine/internal/core/reachability/bounds.ts';
import { computeClosure } from '@skelly/engine/internal/core/reachability/closure.ts';
import {
  emptyVesselStock,
  itemStock,
  liquidStock,
  placedStock,
  type Stock,
  stockKey,
  ZERO_INCLUSIVE,
  ZERO_STRICT,
} from '@skelly/engine/internal/core/reachability/contract.ts';
import { diagnoseRecipes } from '@skelly/engine/internal/core/reachability/diagnostics.ts';
import { addFixedLootItemBounds } from '@skelly/engine/internal/core/reachability/lootBounds.ts';
import { buildOperations } from '@skelly/engine/internal/core/reachability/operations.ts';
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

describe('capability recovery, mayHaveTwo, and sink evidence', () => {
  it('forbids self-supplying disassembly on a sole tool and admits it with two identical copies', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_scrap');
    addItem(reg, 'fx_wrench', {
      tool: { qualities: { fxTurn: 1 } },
      disassembly: {
        skill: 'crafting',
        timeGameMinutes: gameMinutes(1),
        qualities: { fxTurn: 1 },
        yields: [{ item: 'fx_scrap', count: 1, fractions: [1], rounding: 'floor' }],
      },
    });
    const wrenchTotal = itemStock('fx_wrench', ZERO_INCLUSIVE);
    const wrenchUsable = itemStock('fx_wrench', ZERO_STRICT);
    const scrapStock = itemStock('fx_scrap', ZERO_INCLUSIVE);
    const ops = buildOperations({ registry: reg });

    // Mutant check: 1 wrench cannot take itself apart.
    const oneWrench = computeClosure({
      registry: reg,
      operations: ops,
      finiteStockBounds: new Map([
        [stockKey(wrenchTotal), ONE_RAT],
        [stockKey(wrenchUsable), ONE_RAT],
        [stockKey(scrapStock), int(0)],
      ]),
      finiteStocks: new Map<string, Stock>([
        [stockKey(wrenchTotal), wrenchTotal],
        [stockKey(wrenchUsable), wrenchUsable],
        [stockKey(scrapStock), scrapStock],
      ]),
      initialPresentItems: new Set(['fx_wrench']),
      initialUsableItems: new Set(['fx_wrench']),
      initialPlacedTypes: new Set(),
    });
    expect(oneWrench.mayHaveTwo('fx_wrench')).toBe(false);
    expect(oneWrench.admittedOps.has('disassembly:fx_wrench')).toBe(false);
    expect(oneWrench.presentItems.has('fx_scrap')).toBe(false);

    // Positive control: 2 identical wrenches -> mayHaveTwo is true, disassembly admitted, 1 wrench remains.
    const twoWrenches = computeClosure({
      registry: reg,
      operations: ops,
      finiteStockBounds: new Map([
        [stockKey(wrenchTotal), int(2)],
        [stockKey(wrenchUsable), int(2)],
        [stockKey(scrapStock), int(0)],
      ]),
      finiteStocks: new Map<string, Stock>([
        [stockKey(wrenchTotal), wrenchTotal],
        [stockKey(wrenchUsable), wrenchUsable],
        [stockKey(scrapStock), scrapStock],
      ]),
      initialPresentItems: new Set(['fx_wrench']),
      initialUsableItems: new Set(['fx_wrench']),
      initialPlacedTypes: new Set(),
    });
    expect(twoWrenches.mayHaveTwo('fx_wrench')).toBe(true);
    expect(twoWrenches.admittedOps.has('disassembly:fx_wrench')).toBe(true);
    expect(twoWrenches.presentItems.has('fx_scrap')).toBe(true);
  });

  it('rejects workstations as recovery yield modifiers and rejects yields that round to zero', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_part');
    // Base fraction 0.4 * 1 floors to 0; handheld tool modifier adds 0.6 -> floors to 1.
    addItem(reg, 'fx_crate', {
      disassembly: {
        skill: 'crafting',
        timeGameMinutes: gameMinutes(1),
        yields: [
          {
            item: 'fx_part',
            count: 1,
            fractions: [0.4],
            rounding: 'floor',
            toolModifier: { quality: 'fxPry', bonusByLevel: [0.6] },
          },
        ],
      },
    });
    addItem(reg, 'fx_prybar', { tool: { qualities: { fxPry: 1 } } });
    const baseFurn = structuredClone(reg.furniture.values().next().value!);
    reg.furniture.set('fx_bench', {
      ...baseFurn,
      id: 'fx_bench',
      name: 'Fixture Bench',
      workstation: { id: 'fx_bench_station', qualities: { fxPry: 1 }, workFactorBonus: 0 },
      power: undefined,
    });

    const crateStock = itemStock('fx_crate', ZERO_INCLUSIVE);
    const partStock = itemStock('fx_part', ZERO_INCLUSIVE);
    const ops = buildOperations({ registry: reg });

    // Workstation has fx_pry:1, but reachToolLevels accepts handheld tools only -> yield rounds to 0, not a source.
    const stationOnly = computeClosure({
      registry: reg,
      operations: ops,
      finiteStockBounds: new Map([
        [stockKey(crateStock), ONE_RAT],
        [stockKey(partStock), int(0)],
      ]),
      finiteStocks: new Map<string, Stock>([
        [stockKey(crateStock), crateStock],
        [stockKey(partStock), partStock],
      ]),
      initialPresentItems: new Set(['fx_crate']),
      initialUsableItems: new Set(['fx_crate']),
      initialPlacedTypes: new Set(['fx_bench']),
    });
    expect(stationOnly.presentItems.has('fx_part')).toBe(false);

    // Control: adding handheld fx_prybar raises yield to 1 -> fx_part becomes present.
    const withHandheld = computeClosure({
      registry: reg,
      operations: ops,
      finiteStockBounds: new Map([
        [stockKey(crateStock), ONE_RAT],
        [stockKey(partStock), int(0)],
      ]),
      finiteStocks: new Map<string, Stock>([
        [stockKey(crateStock), crateStock],
        [stockKey(partStock), partStock],
      ]),
      initialPresentItems: new Set(['fx_crate', 'fx_prybar']),
      initialUsableItems: new Set(['fx_crate', 'fx_prybar']),
      initialPlacedTypes: new Set(['fx_bench']),
    });
    expect(withHandheld.presentItems.has('fx_part')).toBe(true);
  });

  it('allows boarding removal to use its host station quality while piece take-apart excludes itself', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_plank');
    const baseFurn = structuredClone(reg.furniture.values().next().value!);
    reg.furniture.set('fx_station_door', {
      ...baseFurn,
      id: 'fx_station_door',
      name: 'Station Door',
      workstation: { id: 'fx_door_station', qualities: { fxUnbolt: 1 }, workFactorBonus: 0 },
      power: undefined,
      takeApart: {
        yield: {
          skill: 'crafting',
          timeGameMinutes: gameMinutes(1),
          qualities: { fxUnbolt: 1 },
          yields: [{ item: 'fx_plank', count: 1, fractions: [1], rounding: 'floor' }],
        },
      },
    });
    const baseBoarding = structuredClone(reg.boardings.values().next().value!);
    reg.boardings.set('fx_board', {
      ...baseBoarding,
      id: 'fx_board',
      name: 'Fixture Board',
      takeApart: {
        skill: 'crafting',
        timeGameMinutes: gameMinutes(1),
        qualities: { fxUnbolt: 1 },
        yields: [{ item: 'fx_plank', count: 1, fractions: [1], rounding: 'floor' }],
      },
    });

    const doorPlaced = placedStock('fx_station_door');
    const boardPlaced = placedStock('boarding:fx_board');
    const res = computeClosure({
      registry: reg,
      operations: buildOperations({ registry: reg }),
      finiteStockBounds: new Map([
        [stockKey(doorPlaced), ONE_RAT],
        [stockKey(boardPlaced), ONE_RAT],
      ]),
      finiteStocks: new Map<string, Stock>([
        [stockKey(doorPlaced), doorPlaced],
        [stockKey(boardPlaced), boardPlaced],
      ]),
      initialPresentItems: new Set(),
      initialUsableItems: new Set(),
      initialPlacedTypes: new Set(['fx_station_door', 'boarding:fx_board']),
    });
    // Self-excluding pieceTakeApart cannot use fx_station_door's own quality, while boardingRemove can!
    expect(res.admittedOps.has('pieceTakeApart:fx_station_door')).toBe(false);
    expect(res.admittedOps.has('boardingRemove:fx_board')).toBe(true);
    expect(res.presentItems.has('fx_plank')).toBe(true);
  });

  it('credits only executable alternatives and applies the mandatory-station-shadow rule in evidenceOf', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_cheap');
    addItem(reg, 'fx_scarce');
    addItem(reg, 'fx_result');
    addItem(reg, 'fx_hand_tool', { tool: { qualities: { fxClamp: 1 } } });
    const baseFurn = structuredClone(reg.furniture.values().next().value!);
    reg.furniture.set('fx_mandatory_bench', {
      ...baseFurn,
      id: 'fx_mandatory_bench',
      name: 'Mandatory Bench',
      workstation: { id: 'fx_bench_id', qualities: { fxClamp: 1 }, workFactorBonus: 0 },
      power: undefined,
    });
    reg.recipes.set('fx_alt_recipe', {
      id: 'fx_alt_recipe',
      category: 'fixture_category',
      tags: [],
      searchTerms: [],
      result: { item: 'fx_result', count: 1 },
      timeGameMinutes: gameMinutes(1),
      skills: {},
      qualities: { fxClamp: 1 },
      workstation: 'fx_bench_id',
      components: [
        [
          { item: 'fx_cheap', count: 1 },
          { item: 'fx_scarce', count: 2 },
        ],
      ],
    });

    const cheap = itemStock('fx_cheap');
    const scarce = itemStock('fx_scarce');
    const res = computeClosure({
      registry: reg,
      operations: buildOperations({ registry: reg }),
      finiteStockBounds: new Map([
        [stockKey(cheap), ONE_RAT],
        [stockKey(scarce), ONE_RAT],
      ]),
      finiteStocks: new Map<string, Stock>([
        [stockKey(cheap), cheap],
        [stockKey(scarce), scarce],
      ]),
      initialPresentItems: new Set(['fx_cheap', 'fx_scarce', 'fx_hand_tool']),
      initialUsableItems: new Set(['fx_cheap', 'fx_scarce', 'fx_hand_tool']),
      initialPlacedTypes: new Set(['fx_mandatory_bench']),
      startingKnownRecipes: new Set(['fx_alt_recipe']),
    });

    expect(res.admittedRecipes.has('fx_alt_recipe')).toBe(true);
    const ev = res.evidenceOf('recipe:fx_alt_recipe');
    // Alternative 0 (1 cheap) is eligible; alternative 1 (2 scarce when only 1 exists) is ineligible.
    expect(ev.alternatives).toEqual([
      { group: 0, index: 0, eligible: true },
      { group: 0, index: 1, eligible: false },
    ]);
    // Mandatory workstation already supplies fxClamp:1, so handheld fx_hand_tool is shadowed.
    expect(ev.providers.some((p) => p.role === 'station' && p.type === 'fx_mandatory_bench')).toBe(true);
    expect(ev.providers.some((p) => p.role === 'tool' && p.type === 'fx_hand_tool')).toBe(false);
  });

  it('recovers solid outputs without a receiver while requiring a compatible receiver for embedded liquid recovery', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const liquidId = [...reg.liquids.keys()][0]!;
    addItem(reg, 'fx_rag');
    addItem(reg, 'fx_wet_bundle', {
      disassembly: {
        skill: 'crafting',
        timeGameMinutes: gameMinutes(1),
        yields: [{ item: 'fx_rag', count: 1, fractions: [1], rounding: 'floor' }],
        liquidRecovery: { fractions: [1], rounding: 'floor' },
      },
    });
    addItem(reg, 'fx_cup', {
      vessel: {
        capacityMicrolitres: 1000,
        accepts: [liquidId],
        initialContents: { kind: 'empty' },
        pour: { incrementMicrolitres: 50, microlitresPerSimSecond: 200 },
      },
    });
    const bundleStock = itemStock('fx_wet_bundle');
    const ragStock = itemStock('fx_rag');
    const cupStock = itemStock('fx_cup');
    const liqStock = liquidStock(liquidId);
    const ops = buildOperations({
      registry: reg,
      embeddedLiquidsByItem: new Map([['fx_wet_bundle', [{ liquid: liquidId, volumeMicrolitres: 250 }]]]),
    });

    // Without a receiver: solid disassembly runs and mints fx_rag, but liquidRecover is not admitted.
    const noReceiver = computeClosure({
      registry: reg,
      operations: ops,
      finiteStockBounds: new Map([
        [stockKey(bundleStock), ONE_RAT],
        [stockKey(ragStock), int(0)],
        [stockKey(liqStock), int(0)],
      ]),
      finiteStocks: new Map<string, Stock>([
        [stockKey(bundleStock), bundleStock],
        [stockKey(ragStock), ragStock],
        [stockKey(liqStock), liqStock],
      ]),
      initialPresentItems: new Set(['fx_wet_bundle']),
      initialUsableItems: new Set(['fx_wet_bundle']),
      initialPlacedTypes: new Set(),
    });
    expect(noReceiver.presentItems.has('fx_rag')).toBe(true);
    expect(noReceiver.drawableLiquids.has(liquidId)).toBe(false);

    // Control: adding a compatible cup admits liquidRecover and makes the embedded liquid drawable.
    const withReceiver = computeClosure({
      registry: reg,
      operations: ops,
      finiteStockBounds: new Map([
        [stockKey(bundleStock), ONE_RAT],
        [stockKey(ragStock), int(0)],
        [stockKey(cupStock), ONE_RAT],
        [stockKey(liqStock), int(0)],
      ]),
      finiteStocks: new Map<string, Stock>([
        [stockKey(bundleStock), bundleStock],
        [stockKey(ragStock), ragStock],
        [stockKey(cupStock), cupStock],
        [stockKey(liqStock), liqStock],
      ]),
      initialPresentItems: new Set(['fx_wet_bundle', 'fx_cup']),
      initialUsableItems: new Set(['fx_wet_bundle', 'fx_cup']),
      initialPlacedTypes: new Set(),
    });
    expect(withReceiver.drawableLiquids.has(liquidId)).toBe(true);
    expect(
      withReceiver.queryGoal({
        directDemands: [{ stock: liqStock, amount: int(250) }],
        groups: [],
        requiredLevels: {},
      }),
    ).toEqual({ kind: 'feasible' });
  });

  it('enforces distinctLooseCopy for same-type fitted tanks without requiring mayHaveTwo when the fitted tank is permanent', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const liquidId = [...reg.liquids.keys()][0]!;
    addItem(reg, 'fx_tank', {
      vessel: {
        capacityMicrolitres: 2000,
        accepts: [liquidId],
        initialContents: { kind: 'empty' },
        pour: { incrementMicrolitres: 50, microlitresPerSimSecond: 200 },
      },
    });
    const tankTotal = itemStock('fx_tank', ZERO_INCLUSIVE);
    const tankUsable = itemStock('fx_tank', ZERO_STRICT);
    const tankEmpty = emptyVesselStock('fx_tank');
    const liqStock = liquidStock(liquidId);
    const removeOpId = 'vehicleRemove:fx_tank';
    const removeTankOp = {
      id: removeOpId,
      kind: 'partRemove' as const,
      origin: { section: 'items', id: 'fx_tank', path: 'items:fx_tank' },
      source: removeOpId,
      requires: [],
      consumes: [{ alternatives: [{ stock: placedStock('vehiclePart:fx_tank'), amount: ONE_RAT }] }],
      mints: [{ stock: tankTotal, amount: ONE_RAT, maxCondition: 1, mayBeEmpty: false }],
      transitions: [],
      empties: [],
      awards: [],
    };
    const partPlaced = placedStock('vehiclePart:fx_tank');

    // Case 1: sole removable tank (0 loose copies, 1 fitted removable tank) cannot drain into itself -> cannot empty.
    const soleRemovableOps = buildOperations({
      registry: reg,
      extraOperations: [removeTankOp],
      fittedTanks: [
        {
          id: 'tank_a',
          itemType: 'fx_tank',
          accepts: [liquidId],
          excludeRemovalOp: removeOpId,
          initialLiquids: [liquidId],
        },
      ],
    });
    const soleRemovable = computeClosure({
      registry: reg,
      operations: soleRemovableOps,
      finiteStockBounds: new Map([
        [stockKey(partPlaced), ONE_RAT],
        [stockKey(tankTotal), int(0)],
        [stockKey(tankUsable), int(0)],
        [stockKey(tankEmpty), int(0)],
        [stockKey(liqStock), int(500)],
      ]),
      finiteStocks: new Map<string, Stock>([
        [stockKey(partPlaced), partPlaced],
        [stockKey(tankTotal), tankTotal],
        [stockKey(tankUsable), tankUsable],
        [stockKey(tankEmpty), tankEmpty],
        [stockKey(liqStock), liqStock],
      ]),
      initialPresentItems: new Set(),
      initialUsableItems: new Set(),
      initialPlacedTypes: new Set(['vehiclePart:fx_tank']),
      initialMinVesselFill: new Map([[`fx_tank:${liquidId}`, int(500)]]),
      initialVesselsWithFilledSource: new Set(['fx_tank']),
      initialDrawableLiquids: new Set(),
    });
    expect(soleRemovable.admittedOps.has(`liquidDrain:tank_a:fx_tank:${liquidId}`)).toBe(false);
    expect(
      soleRemovable.queryGoal({
        directDemands: [{ stock: tankTotal, amount: ONE_RAT, requireEmpty: true }],
        groups: [],
        requiredLevels: {},
      }).kind,
    ).toBe('shortfall');

    // Case 2: permanently fitted filled tank + 1 loose empty tank of the same type -> mayHaveTwo is false, yet drain admits!
    const permOps = buildOperations({
      registry: reg,
      fittedTanks: [{ id: 'tank_perm', itemType: 'fx_tank', accepts: [liquidId], initialLiquids: [liquidId] }],
    });
    const permRes = computeClosure({
      registry: reg,
      operations: permOps,
      finiteStockBounds: new Map([
        [stockKey(tankTotal), ONE_RAT],
        [stockKey(tankUsable), ONE_RAT],
        [stockKey(tankEmpty), ONE_RAT],
        [stockKey(liqStock), int(500)],
      ]),
      finiteStocks: new Map<string, Stock>([
        [stockKey(tankTotal), tankTotal],
        [stockKey(tankUsable), tankUsable],
        [stockKey(tankEmpty), tankEmpty],
        [stockKey(liqStock), liqStock],
      ]),
      initialPresentItems: new Set(['fx_tank']),
      initialUsableItems: new Set(['fx_tank']),
      initialPlacedTypes: new Set(),
      initialMinVesselFill: new Map([[`fx_tank:${liquidId}`, int(500)]]),
      initialVesselsWithFilledSource: new Set(['fx_tank']),
      initialDrawableLiquids: new Set(),
    });
    expect(permRes.mayHaveTwo('fx_tank')).toBe(false);
    expect(permRes.admittedOps.has(`liquidDrain:tank_perm:fx_tank:${liquidId}`)).toBe(true);
    expect(permRes.drawableLiquids.has(liquidId)).toBe(true);
  });

  it('deduplicates retained multitool copies supplying multiple qualities (Finding 1)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_multi', { tool: { qualities: { fxCut: 1, fxPry: 1 } } });
    addItem(reg, 'fx_multi_out');
    reg.recipes.set('fx_multi_craft', {
      id: 'fx_multi_craft',
      category: 'fixture',
      tags: [],
      searchTerms: [],
      result: { item: 'fx_multi_out', count: 1 },
      timeGameMinutes: gameMinutes(1),
      skills: {},
      qualities: { fxCut: 1, fxPry: 1 },
      components: [[{ item: 'fx_multi', count: 1 }]],
    });
    const ops = buildOperations({ registry: reg });
    const multiTotal = itemStock('fx_multi', ZERO_INCLUSIVE);
    const multiUsable = itemStock('fx_multi', ZERO_STRICT);
    const outStock = itemStock('fx_multi_out', ZERO_INCLUSIVE);

    const runWithCount = (copies: number) =>
      computeClosure({
        registry: reg,
        operations: ops,
        finiteStockBounds: new Map([
          [stockKey(multiTotal), int(copies)],
          [stockKey(multiUsable), int(copies)],
          [stockKey(outStock), int(0)],
        ]),
        finiteStocks: new Map<string, Stock>([
          [stockKey(multiTotal), multiTotal],
          [stockKey(multiUsable), multiUsable],
          [stockKey(outStock), outStock],
        ]),
        initialPresentItems: new Set(['fx_multi']),
        initialUsableItems: new Set(['fx_multi']),
        initialPlacedTypes: new Set(),
        startingKnownRecipes: new Set(['fx_multi_craft']),
      });

    // Negative control: 1 copy cannot both be consumed and retained as tool.
    expect(runWithCount(1).admittedRecipes.has('fx_multi_craft')).toBe(false);
    // Positive control: 2 copies suffice (1 consumed + 1 retained supplying both fxCut and fxPry).
    const two = runWithCount(2);
    expect(two.admittedRecipes.has('fx_multi_craft')).toBe(true);
    expect(two.presentItems.has('fx_multi_out')).toBe(true);
  });

  it('allows two identical standing workstations to supply each other for take-apart (Finding 2)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_twin_part');
    const baseFurn = structuredClone(reg.furniture.values().next().value!);
    reg.furniture.set('fx_twin_bench', {
      ...baseFurn,
      id: 'fx_twin_bench',
      name: 'Twin Bench',
      workstation: { id: 'fx_twin_ws', qualities: { fxClamp: 1 }, workFactorBonus: 0 },
      power: undefined,
      takeApart: {
        yield: {
          skill: 'crafting',
          timeGameMinutes: gameMinutes(1),
          qualities: { fxClamp: 1 },
          yields: [{ item: 'fx_twin_part', count: 1, fractions: [1], rounding: 'floor' }],
        },
      },
    });
    const ops = buildOperations({ registry: reg });
    const benchPlaced = placedStock('fx_twin_bench');
    const partStock = itemStock('fx_twin_part', ZERO_INCLUSIVE);

    const runWithBenches = (count: number) =>
      computeClosure({
        registry: reg,
        operations: ops,
        finiteStockBounds: new Map([
          [stockKey(benchPlaced), int(count)],
          [stockKey(partStock), int(0)],
        ]),
        finiteStocks: new Map<string, Stock>([
          [stockKey(benchPlaced), benchPlaced],
          [stockKey(partStock), partStock],
        ]),
        initialPresentItems: new Set(),
        initialUsableItems: new Set(),
        initialPlacedTypes: new Set(['fx_twin_bench']),
      });

    // Negative control: a single standing bench cannot supply its own take-apart quality.
    const one = runWithBenches(1);
    expect(one.admittedOps.has('pieceTakeApart:fx_twin_bench')).toBe(false);
    expect(one.presentItems.has('fx_twin_part')).toBe(false);

    // Positive control: two identical standing benches supply each other and record stationQuality evidence.
    const two = runWithBenches(2);
    expect(two.admittedOps.has('pieceTakeApart:fx_twin_bench')).toBe(true);
    expect(two.presentItems.has('fx_twin_part')).toBe(true);
    expect(two.evidenceOf('pieceTakeApart:fx_twin_bench').providers).toContainEqual({
      role: 'stationQuality',
      type: 'fx_twin_bench',
    });
  });

  it('retains a spare copy when multiple consumed tool providers supply required qualities (R2 Finding 1)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_prov_a', { tool: { qualities: { fxSharedQ1: 1, fxSharedQ2: 1 } } });
    addItem(reg, 'fx_prov_b', { tool: { qualities: { fxSharedQ1: 1, fxSharedQ2: 1 } } });
    addItem(reg, 'fx_two_prov_out');
    reg.recipes.set('fx_two_prov_craft', {
      id: 'fx_two_prov_craft',
      category: 'fixture',
      tags: [],
      searchTerms: [],
      result: { item: 'fx_two_prov_out', count: 1 },
      timeGameMinutes: gameMinutes(1),
      skills: {},
      qualities: { fxSharedQ1: 1, fxSharedQ2: 1 },
      components: [[{ item: 'fx_prov_a', count: 1 }], [{ item: 'fx_prov_b', count: 1 }]],
    });
    const ops = buildOperations({ registry: reg });
    const aTotal = itemStock('fx_prov_a', ZERO_INCLUSIVE);
    const aUsable = itemStock('fx_prov_a', ZERO_STRICT);
    const bTotal = itemStock('fx_prov_b', ZERO_INCLUSIVE);
    const bUsable = itemStock('fx_prov_b', ZERO_STRICT);
    const outStock = itemStock('fx_two_prov_out', ZERO_INCLUSIVE);

    const runWithCounts = (aCount: number, bCount: number) =>
      computeClosure({
        registry: reg,
        operations: ops,
        finiteStockBounds: new Map([
          [stockKey(aTotal), int(aCount)],
          [stockKey(aUsable), int(aCount)],
          [stockKey(bTotal), int(bCount)],
          [stockKey(bUsable), int(bCount)],
          [stockKey(outStock), int(0)],
        ]),
        finiteStocks: new Map<string, Stock>([
          [stockKey(aTotal), aTotal],
          [stockKey(aUsable), aUsable],
          [stockKey(bTotal), bTotal],
          [stockKey(bUsable), bUsable],
          [stockKey(outStock), outStock],
        ]),
        initialPresentItems: new Set(['fx_prov_a', 'fx_prov_b']),
        initialUsableItems: new Set(['fx_prov_a', 'fx_prov_b']),
        initialPlacedTypes: new Set(),
        startingKnownRecipes: new Set(['fx_two_prov_craft']),
      });

    // Negative control: 1A + 1B leaves no unconsumed tool copy after reserving a tool UID.
    expect(runWithCounts(1, 1).admittedRecipes.has('fx_two_prov_craft')).toBe(false);
    // Positive controls: a single extra copy of either A or B covers both qualities and admits the recipe.
    expect(runWithCounts(2, 1).admittedRecipes.has('fx_two_prov_craft')).toBe(true);
    expect(runWithCounts(1, 2).admittedRecipes.has('fx_two_prov_craft')).toBe(true);
  });

  it('preserves shared multitool reservation past 64 tool types via equivalence-class collapsing (R3 Finding 1)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const count = 65;
    const ids: string[] = [];
    for (let i = 0; i < count; i += 1) {
      const id = `fx_mt_${i}`;
      ids.push(id);
      addItem(reg, id, { tool: { qualities: { fxMultiQ1: 1, fxMultiQ2: 1 } } });
    }
    addItem(reg, 'fx_mt_out');
    reg.recipes.set('fx_mt_craft', {
      id: 'fx_mt_craft',
      category: 'fixture',
      tags: [],
      searchTerms: [],
      result: { item: 'fx_mt_out', count: 1 },
      timeGameMinutes: gameMinutes(1),
      skills: {},
      qualities: { fxMultiQ1: 1, fxMultiQ2: 1 },
      components: ids.map((id) => [{ item: id, count: 1 }]),
    });
    const ops = buildOperations({ registry: reg });

    const runWithExtraFirst = (extraFirst: number) => {
      const finiteStockBounds = new Map<string, Rational>();
      const finiteStocks = new Map<string, Stock>();
      for (let i = 0; i < ids.length; i += 1) {
        const id = ids[i]!;
        const qty = i === 0 ? 1 + extraFirst : 1;
        const tot = itemStock(id, ZERO_INCLUSIVE);
        const usa = itemStock(id, ZERO_STRICT);
        finiteStockBounds.set(stockKey(tot), int(qty));
        finiteStockBounds.set(stockKey(usa), int(qty));
        finiteStocks.set(stockKey(tot), tot);
        finiteStocks.set(stockKey(usa), usa);
      }
      const outStock = itemStock('fx_mt_out', ZERO_INCLUSIVE);
      finiteStockBounds.set(stockKey(outStock), int(0));
      finiteStocks.set(stockKey(outStock), outStock);
      return computeClosure({
        registry: reg,
        operations: ops,
        finiteStockBounds,
        finiteStocks,
        initialPresentItems: new Set(ids),
        initialUsableItems: new Set(ids),
        initialPlacedTypes: new Set(),
        startingKnownRecipes: new Set(['fx_mt_craft']),
      });
    };

    // Negative control: 1 of each tool leaves no spare copy to retain across qualities.
    const noSpare = runWithExtraFirst(0);
    expect(noSpare.getInternalError()).toBeUndefined();
    expect(noSpare.admittedRecipes.has('fx_mt_craft')).toBe(false);

    // Positive control: a single extra copy of fx_mt_0 satisfies BOTH qualities simultaneously past 64 types.
    const oneSpare = runWithExtraFirst(1);
    expect(oneSpare.getInternalError()).toBeUndefined();
    expect(oneSpare.admittedRecipes.has('fx_mt_craft')).toBe(true);
  });

  it('reports reachability-internal instead of silently rejecting when retained-tool hitting sets overflow (R3 Finding 1)', () => {
    const buildTriangles = (triangles: number) => {
      const reg = baseRegistry();
      reg.recipes.clear();
      const ids: string[] = [];
      const qualities: Record<string, number> = {};
      for (let t = 0; t < triangles; t += 1) {
        const a = `fx_tri_${t}_a`;
        const b = `fx_tri_${t}_b`;
        const c = `fx_tri_${t}_c`;
        const q0 = `fxTriQ_${t}_0`;
        const q1 = `fxTriQ_${t}_1`;
        const q2 = `fxTriQ_${t}_2`;
        ids.push(a, b, c);
        addItem(reg, a, { tool: { qualities: { [q0]: 1, [q2]: 1 } } });
        addItem(reg, b, { tool: { qualities: { [q0]: 1, [q1]: 1 } } });
        addItem(reg, c, { tool: { qualities: { [q1]: 1, [q2]: 1 } } });
        qualities[q0] = 1;
        qualities[q1] = 1;
        qualities[q2] = 1;
      }
      addItem(reg, 'fx_tri_out');
      reg.recipes.set('fx_tri_craft', {
        id: 'fx_tri_craft',
        category: 'fixture',
        tags: [],
        searchTerms: [],
        result: { item: 'fx_tri_out', count: 1 },
        timeGameMinutes: gameMinutes(1),
        skills: {},
        qualities,
        components: ids.map((id) => [{ item: id, count: 1 }]),
      });
      const ops = buildOperations({ registry: reg });
      const finiteStockBounds = new Map<string, Rational>();
      const finiteStocks = new Map<string, Stock>();
      for (const id of ids) {
        const tot = itemStock(id, ZERO_INCLUSIVE);
        const usa = itemStock(id, ZERO_STRICT);
        finiteStockBounds.set(stockKey(tot), int(2));
        finiteStockBounds.set(stockKey(usa), int(2));
        finiteStocks.set(stockKey(tot), tot);
        finiteStocks.set(stockKey(usa), usa);
      }
      const outStock = itemStock('fx_tri_out', ZERO_INCLUSIVE);
      finiteStockBounds.set(stockKey(outStock), int(0));
      finiteStocks.set(stockKey(outStock), outStock);
      const input = {
        registry: reg,
        operations: ops,
        finiteStockBounds,
        finiteStocks,
        initialPresentItems: new Set(ids),
        initialUsableItems: new Set(ids),
        initialPlacedTypes: new Set<string>(),
        startingKnownRecipes: new Set(['fx_tri_craft']),
      };
      const closure = computeClosure(input);
      const diags = diagnoseRecipes({
        registry: reg,
        closureInput: input,
        closure,
        diagnosedRecipeIds: ['fx_tri_craft'],
        mode: 'any-alternative',
        allowBooks: true,
      });
      return { closure, diags };
    };

    // Control below limit: 3 disjoint triangles -> 3^3 = 27 <= 64 minimal hitting sets -> admitted cleanly.
    const within = buildTriangles(3);
    expect(within.closure.getInternalError()).toBeUndefined();
    expect(within.closure.admittedRecipes.has('fx_tri_craft')).toBe(true);
    expect(within.diags).toEqual([]);

    // Overflow: 7 disjoint triangles -> 3^7 = 2187 > 64 irreducible hitting sets -> reachability-internal.
    const overflow = buildTriangles(7);
    expect(overflow.closure.getInternalError()?.reason).toBe('tool-retention-limit');
    expect(overflow.diags).toContainEqual(expect.objectContaining({ code: 'reachability-internal' }));
  });

  it('recovers multiple embedded liquids from one donor in one take-apart and gates each on receiver eligibility (R3 Finding 8)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const sampleLiq = structuredClone(reg.liquids.values().next().value!);
    reg.liquids.set('fx_rec_a8', { ...sampleLiq, id: 'fx_rec_a8', name: 'Rec A8' });
    reg.liquids.set('fx_rec_b8', { ...sampleLiq, id: 'fx_rec_b8', name: 'Rec B8' });
    addItem(reg, 'fx_rec_scrap8');
    addItem(reg, 'fx_rec_out8');
    addItem(reg, 'fx_multi_donor8', {
      disassembly: {
        skill: 'crafting',
        timeGameMinutes: gameMinutes(1),
        qualities: {},
        yields: [{ item: 'fx_rec_scrap8', count: 1, fractions: [1], rounding: 'floor' }],
        liquidRecovery: { fractions: [1], rounding: 'floor' },
      },
    });
    addItem(reg, 'fx_rx_a8', {
      vessel: { capacityMicrolitres: 1000, accepts: ['fx_rec_a8'], initialContents: { kind: 'empty' } },
    });
    addItem(reg, 'fx_rx_b8', {
      vessel: { capacityMicrolitres: 1000, accepts: ['fx_rec_b8'], initialContents: { kind: 'empty' } },
    });
    reg.recipes.set('fx_use_both8', {
      id: 'fx_use_both8',
      category: 'fixture',
      tags: [],
      searchTerms: [],
      result: { item: 'fx_rec_out8', count: 1 },
      timeGameMinutes: gameMinutes(1),
      skills: {},
      qualities: {},
      components: [
        [{ liquid: 'fx_rec_a8', volumeMicrolitres: 500 }],
        [{ liquid: 'fx_rec_b8', volumeMicrolitres: 500 }],
      ],
    });

    // Runtime parity: one take-apart outputs both embedded liquids and accepts distinct receivers.
    const runtimeOutputs = disassemblyLiquidOutputs(
      reg,
      {
        uid: 1,
        type: 'fx_multi_donor8',
        count: 1,
        condition: 1,
        craftedLiquids: [
          { liquid: 'fx_rec_a8', volumeMicrolitres: 500 },
          { liquid: 'fx_rec_b8', volumeMicrolitres: 500 },
        ],
      },
      0,
      { operation: 'disassembly' },
    );
    expect(runtimeOutputs).toEqual([
      { liquid: 'fx_rec_a8', volumeMicrolitres: 500 },
      { liquid: 'fx_rec_b8', volumeMicrolitres: 500 },
    ]);
    expect(
      validLiquidRecoveryChoices(runtimeOutputs, {
        receivers: [
          { liquid: 'fx_rec_a8', uid: 2 },
          { liquid: 'fx_rec_b8', uid: 3 },
        ],
      }),
    ).toBe(true);

    const run = (withReceiverB: boolean) => {
      const bounds = createWorldBounds();
      addFixedLootItemBounds(
        { registry: reg },
        bounds,
        {
          item: 'fx_multi_donor8',
          count: 1,
          placement: 'surface',
          craftedLiquids: [
            { liquid: 'fx_rec_a8', volumeMicrolitres: 500 },
            { liquid: 'fx_rec_b8', volumeMicrolitres: 500 },
          ],
        },
        { origin: 'test' },
      );
      addItemToBounds(bounds, { type: 'fx_rx_a8', count: 1, origin: 'test' });
      if (withReceiverB) {
        addItemToBounds(bounds, { type: 'fx_rx_b8', count: 1, origin: 'test' });
      }
      return computeClosure(
        buildWorldClosureInput({
          registry: reg,
          bounds,
          startingKnownRecipes: new Set(['fx_use_both8']),
        }),
      );
    };

    // Positive control: 1 donor + both receivers recovers BOTH liquids together and admits fx_use_both8.
    const both = run(true);
    expect(both.drawableLiquids.has('fx_rec_a8')).toBe(true);
    expect(both.drawableLiquids.has('fx_rec_b8')).toBe(true);
    expect(both.admittedRecipes.has('fx_use_both8')).toBe(true);

    // Negative control: without a receiver for fx_rec_b8, only fx_rec_a8 is recovered and fx_use_both8 fails.
    const onlyA = run(false);
    expect(onlyA.drawableLiquids.has('fx_rec_a8')).toBe(true);
    expect(onlyA.drawableLiquids.has('fx_rec_b8')).toBe(false);
    expect(onlyA.admittedRecipes.has('fx_use_both8')).toBe(false);
  });
});
