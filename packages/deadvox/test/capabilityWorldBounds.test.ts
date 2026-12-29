import type { FurnitureDef, ItemDef, Registry } from '@skelly/engine/content';
import { ONE_RAT } from '@skelly/engine/internal/core/exactLinear.ts';
import { addEventRuleActorBounds, addWaveActorBounds } from '@skelly/engine/internal/core/reachability/actorBounds.ts';
import {
  addActorToBounds,
  addCount,
  addItemToBounds,
  boundPoolDraws,
  createWorldBounds,
  mulCount,
} from '@skelly/engine/internal/core/reachability/bounds.ts';
import { computeClosure } from '@skelly/engine/internal/core/reachability/closure.ts';
import { itemStock, ZERO_INCLUSIVE } from '@skelly/engine/internal/core/reachability/contract.ts';
import { diagnoseRecipes } from '@skelly/engine/internal/core/reachability/diagnostics.ts';
import {
  addFixedLootItemBounds,
  addStartKitBounds,
  extractLootTableBounds,
} from '@skelly/engine/internal/core/reachability/lootBounds.ts';
import { buildWorldClosureInput, foldSiteBounds } from '@skelly/engine/internal/core/reachability/siteFold.ts';
import { gameHours, gameMinutes, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';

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
  reg.itemEconomy.set(id, {
    id,
    tiers: ['Tier1'],
    usage: ['Industrial', 'Infected', 'Residential'],
    notLoot: false,
  });
};

const makeSimpleTemplate = (
  reg: Registry,
  id: string,
  pieces: {
    readonly furniture: string;
    readonly items?: readonly { readonly item: string; readonly count?: number }[];
  }[],
  settlementKinds?: readonly string[],
): void => {
  const palette: Record<
    string,
    string | { furniture: string; items?: { item: string; count: number; placement: 'surface' }[] }
  > = { '.': 'air' };
  const rowChars = ['.', '.', '.'];
  for (let idx = 0; idx < pieces.length && idx < 3; idx += 1) {
    const ch = String.fromCharCode(97 + idx);
    const p = pieces[idx]!;
    palette[ch] = {
      furniture: p.furniture,
      ...(p.items && p.items.length > 0
        ? { items: p.items.map((i) => ({ item: i.item, count: i.count ?? 1, placement: 'surface' as const })) }
        : {}),
    };
    rowChars[idx] = ch;
  }
  reg.templates.set(id, {
    id,
    lootContext: { tier: 'Tier1', usage: ['Industrial'] },
    ...(settlementKinds ? { eligibility: { settlementKinds: [...settlementKinds] } } : {}),
    size: [3, 1, 3],
    palette,
    layers: [['...', rowChars.join(''), '...']],
  });
};

const addFixtureContainer = (reg: Registry, id: string): FurnitureDef => {
  const base = structuredClone(reg.furniture.values().next().value!);
  const furn: FurnitureDef = {
    ...base,
    id,
    name: id,
    size: [1, 1, 1],
    shape: undefined,
    solidFill: undefined,
    door: undefined,
    window: undefined,
    mount: undefined,
    container: { pockets: [{ grid: [4, 4], handlingSimSeconds: simSeconds(1) }] },
    power: undefined,
    workstation: undefined,
    takeApart: undefined,
  };
  reg.furniture.set(id, furn);
  return furn;
};

describe('capability world-source upper bounds', () => {
  it('enforces quota-forced pool rows with zero weight and honors atMost caps', () => {
    const bForced = createWorldBounds();
    bForced.items.set('fx_forced_part', {
      count: 1,
      usableCount: 1,
      minCondition: 1,
      maxCondition: 1,
      maxCharge: undefined,
      emptyCount: 1,
      filledCount: 0,
      minFillByLiquid: new Map(),
      filledLiquids: new Set(),
      conditionBands: new Map([[1, 1]]),
      origins: new Set(['fx:forced']),
    });
    const bWeighted = createWorldBounds();
    bWeighted.items.set('fx_common_part', {
      count: 1,
      usableCount: 1,
      minCondition: 1,
      maxCondition: 1,
      maxCharge: undefined,
      emptyCount: 1,
      filledCount: 0,
      minFillByLiquid: new Map(),
      filledLiquids: new Set(),
      conditionBands: new Map([[1, 1]]),
      origins: new Set(['fx:weighted']),
    });
    const bCapped = createWorldBounds();
    bCapped.items.set('fx_capped_part', {
      count: 1,
      usableCount: 1,
      minCondition: 1,
      maxCondition: 1,
      maxCharge: undefined,
      emptyCount: 1,
      filledCount: 0,
      minFillByLiquid: new Map(),
      filledLiquids: new Set(),
      conditionBands: new Map([[1, 1]]),
      origins: new Set(['fx:capped']),
    });

    // Zero-weight choice with atLeast: 2 MUST still appear 2 times; weighted capped choice is bounded by atMost: 1.
    const combined = boundPoolDraws(
      [
        { weight: 0, atLeast: 2, atMost: 2, bounds: bForced },
        { weight: 10, atLeast: 0, atMost: 1, bounds: bCapped },
        { weight: 10, atLeast: 0, atMost: undefined, bounds: bWeighted },
      ],
      5,
    );
    expect(combined.items.get('fx_forced_part')?.count).toBe(2);
    expect(combined.items.get('fx_capped_part')?.count).toBe(1);
    expect(combined.items.get('fx_common_part')?.count).toBe(3);

    // Control: zero-weight choice with atLeast: 0 contributes nothing.
    const noQuota = boundPoolDraws(
      [
        { weight: 0, atLeast: 0, atMost: undefined, bounds: bForced },
        { weight: 10, atLeast: 0, atMost: undefined, bounds: bWeighted },
      ],
      5,
    );
    expect(noQuota.items.get('fx_forced_part')).toBeUndefined();
    expect(noQuota.items.get('fx_common_part')?.count).toBe(5);
  });

  it('multiplies repeated city row templates and sums independently optional compound children', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_city_bolt');
    addItem(reg, 'fx_opt_a');
    addItem(reg, 'fx_opt_b');
    addFixtureContainer(reg, 'fx_shelf');

    const sampleCity = [...reg.scenarios.values()].find((s) => s.kind === 'assembledCity');
    expect(sampleCity).toBeDefined();
    makeSimpleTemplate(
      reg,
      'fx_city_shop',
      [{ furniture: 'fx_shelf', items: [{ item: 'fx_city_bolt', count: 1 }] }],
      sampleCity?.kind === 'assembledCity' ? [sampleCity.city.settlementKind] : undefined,
    );
    makeSimpleTemplate(reg, 'fx_service_tpl', []);
    makeSimpleTemplate(reg, 'fx_opt_tpl_a', [{ furniture: 'fx_shelf', items: [{ item: 'fx_opt_a', count: 1 }] }]);
    makeSimpleTemplate(reg, 'fx_opt_tpl_b', [{ furniture: 'fx_shelf', items: [{ item: 'fx_opt_b', count: 1 }] }]);

    reg.mapPools.set('fx_city_pool', {
      id: 'fx_city_pool',
      choices: [{ ref: { kind: 'template', id: 'fx_city_shop' }, weight: 1 }],
    });

    if (sampleCity?.kind === 'assembledCity') {
      reg.scenarios.set('fx_city_test', {
        ...structuredClone(sampleCity),
        id: 'fx_city_test',
        serviceTemplate: 'fx_service_tpl',
        composition: undefined,
        city: {
          ...structuredClone(sampleCity.city),
          blocksX: 1,
          blocksZ: 1,
          rows: 1,
          blockX: 12,
          blockZ: 12,
          pad: 1,
          gap: 1,
          bounds: undefined,
          pool: 'fx_city_pool',
          fillRows: true,
          ring: undefined,
          lots: [],
          streetProps: [],
          perimeter: undefined,
          underground: [],
        },
      });
      const foldedCity = foldSiteBounds(reg, 'fx_city_test');
      const boltCount = foldedCity.bounds.items.get('fx_city_bolt')?.count;
      // 4 cells ([-1,0] x [-1,0]) * multiple placements per row must exceed 1 (never deduplicated to 1).
      expect(boltCount).toBeGreaterThanOrEqual(4);
    }

    const sampleComposed = [...reg.scenarios.values()].find((s) => s.kind === 'composedSite');
    expect(sampleComposed).toBeDefined();
    if (sampleComposed?.kind === 'composedSite') {
      reg.scenarios.set('fx_composed_test', {
        ...structuredClone(sampleComposed),
        id: 'fx_composed_test',
        asks: [
          {
            kind: 'compound',
            id: 'fx_opt_group_a',
            chance: 0.25,
            cellMetres: 4,
            size: [4, 4],
            children: [{ id: 'a', template: 'fx_opt_tpl_a', at: [0, 0], rotation: 0, part: 'building' }],
          },
          {
            kind: 'compound',
            id: 'fx_opt_group_b',
            chance: 0.25,
            cellMetres: 4,
            size: [4, 4],
            children: [{ id: 'b', template: 'fx_opt_tpl_b', at: [0, 0], rotation: 0, part: 'building' }],
          },
        ],
        links: [],
        eventRules: [],
        waves: undefined,
      });
      const foldedComp = foldSiteBounds(reg, 'fx_composed_test');
      expect(foldedComp.bounds.items.get('fx_opt_a')?.count).toBe(1);
      expect(foldedComp.bounds.items.get('fx_opt_b')?.count).toBe(1);
    }
  });

  it('extracts packaged holders with units, loaded magazines, and actor corpse/wave sources', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_box');
    addItem(reg, 'fx_nail', {
      packaging: { holder: 'fx_box', count: 20 },
    });
    addItem(reg, 'fx_corpse_drop');
    reg.loot.set('fx_pack_table', {
      id: 'fx_pack_table',
      rolls: [1, 2],
      entries: [{ id: 'e_nail', item: 'fx_nail', weight: 10, count: [1, 2] }],
    });
    reg.loot.set('fx_corpse_table', {
      id: 'fx_corpse_table',
      rolls: [1, 1],
      entries: [{ id: 'e_drop', item: 'fx_corpse_drop', weight: 10, count: [1, 1] }],
    });

    const lootBounds = extractLootTableBounds({ registry: reg }, 'fx_pack_table', {
      context: { tier: 'Tier1', usage: ['Industrial'] },
      required: true,
      topLevel: true,
      origin: 'test:loot',
    });
    // 2 rolls * max count 2 = 4 boxes and 80 nails.
    expect(lootBounds.items.get('fx_box')?.count).toBe(4);
    expect(lootBounds.items.get('fx_nail')?.count).toBe(80);

    // Fixed loose packaging omits the holder.
    const looseBounds = createWorldBounds();
    addFixedLootItemBounds(
      { registry: reg },
      looseBounds,
      { item: 'fx_nail', count: 3, loose: true },
      { origin: 'test:loose' },
    );
    expect(looseBounds.items.get('fx_box')).toBeUndefined();
    expect(looseBounds.items.get('fx_nail')?.count).toBe(3);

    // Actor waves & event releases expand corpse drops once per bounded actor copy.
    const baseActor = structuredClone(reg.actors.values().next().value!);
    reg.actors.set('fx_raider', {
      ...baseActor,
      id: 'fx_raider',
      loot: 'fx_corpse_table',
      dismember: { chance: 0, headOnKillChance: 0 },
    });
    const actorBounds = createWorldBounds();
    addActorToBounds(actorBounds, 'fx_raider', 1);
    addEventRuleActorBounds(actorBounds, [
      {
        effects: [{ kind: 'releaseHorde', members: [{ actor: 'fx_raider', count: 2 }] }],
      },
    ]);
    addWaveActorBounds(
      actorBounds,
      {
        slotGameHours: gameHours(24),
        horizonGameHours: gameHours(24),
        threat: [
          { atGameHours: gameHours(0), threat: 10 },
          { atGameHours: gameHours(24), threat: 10 },
        ],
        beats: [
          {
            id: 'b1',
            firstSlot: 0,
            within: { fromGameHours: gameHours(0), toGameHours: gameHours(24) },
            share: [1, 1],
          },
        ],
        roster: [{ actor: 'fx_raider', cost: 5, unlockGameHours: gameHours(0), most: 2 }],
      } as never,
      10,
    );
    const closureInput = buildWorldClosureInput({ registry: reg, bounds: actorBounds });
    // 1 initial + 2 event + 2 wave = 5 actors -> 5 corpse drops.
    expect(closureInput.finiteStockBounds.get('item:fx_corpse_drop:>=0')).toEqual({ num: 5n, den: 1n });
  });

  it('models block burning and rubble clearing while refusing block-level burnsTo overrides outside rubbleBlockIds', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_charcoal');
    addItem(reg, 'fx_special_ash');

    const baseMat = structuredClone(reg.blockMaterials.values().next().value!);
    const baseBlock = structuredClone(reg.blocks.find((b) => b && b.id !== 'air')!);

    // Material A: burnsTo 'fx_ash_rubble' (material-level -> IN rubbleBlockIds -> rubbleClearWork accepts it).
    reg.blockMaterials.set('fx_mat_ash', {
      ...baseMat,
      id: 'fx_mat_ash',
      breakable: false,
      crumblesUnderLoad: false,
      fallsTo: { yields: [] },
      flammability: undefined,
      rubble: [{ item: 'fx_charcoal', count: 1 }],
    });
    reg.blockMaterials.set('fx_mat_wood_burn', {
      ...baseMat,
      id: 'fx_mat_wood_burn',
      breakable: false,
      crumblesUnderLoad: false,
      fallsTo: { yields: [] },
      flammability: {
        ignitionStrength: 2,
        burnDurationGameMinutes: gameMinutes(5),
        burnsTo: 'fx_ash_rubble',
      },
      rubble: [],
    });
    // Material B: non-rubble target for a block-level `burnsTo` override (NOT referenced by any material.flammability.burnsTo or fallsTo).
    reg.blockMaterials.set('fx_mat_override_target', {
      ...baseMat,
      id: 'fx_mat_override_target',
      breakable: false,
      crumblesUnderLoad: false,
      fallsTo: { yields: [] },
      flammability: undefined,
      rubble: [{ item: 'fx_special_ash', count: 1 }],
    });

    const pushBlock = (id: string, material: string, burnsTo?: string): void => {
      const idx = reg.blocks.length;
      (reg.blocks as unknown[]).push({ ...baseBlock, id, material, solid: true, burnsTo });
      reg.blockIds.set(id, idx);
    };
    pushBlock('fx_ash_rubble', 'fx_mat_ash');
    pushBlock('fx_override_remnant', 'fx_mat_override_target');
    pushBlock('fx_burnable_log', 'fx_mat_wood_burn');
    pushBlock('fx_burnable_override', 'fx_mat_wood_burn', 'fx_override_remnant');

    const bounds = createWorldBounds();
    bounds.blocks.set('fx_burnable_log', 1);
    bounds.blocks.set('fx_burnable_override', 1);

    const sampleStart = structuredClone(reg.starts.values().next().value!);
    addStartKitBounds(
      { registry: reg },
      bounds,
      {
        ...sampleStart,
        id: 'fx_fire_start',
        kit: [],
        fires: [
          { cell: [0, 0, 0], strength: 5 },
          { cell: [1, 0, 0], strength: 5 },
        ],
      },
      (cell) => (cell[0] === 0 ? 'fx_burnable_log' : 'fx_burnable_override'),
    );

    const closure = computeClosure(buildWorldClosureInput({ registry: reg, bounds }));
    // Material-level burnsTo is in rubbleBlockIds -> burn + rubbleClear yields fx_charcoal.
    expect(closure.admittedOps.has('blockBurn:fx_burnable_log')).toBe(true);
    expect(closure.admittedOps.has('rubbleClear:fx_ash_rubble')).toBe(true);
    expect(
      closure.queryGoal({
        directDemands: [{ stock: itemStock('fx_charcoal', ZERO_INCLUSIVE), amount: ONE_RAT }],
        groups: [],
        requiredLevels: {},
      }).kind,
    ).toBe('feasible');

    // Block-level burnsTo override is NOT in rubbleBlockIds -> rubbleClear is NOT admitted, fx_special_ash unreachable.
    expect(closure.admittedOps.has('blockBurn:fx_burnable_override')).toBe(true);
    expect(closure.admittedOps.has('rubbleClear:fx_override_remnant')).toBe(false);
    expect(closure.presentItems.has('fx_special_ash')).toBe(false);
  });

  it('preserves exact BigInt counts above MAX_SAFE_INTEGER and reports overflow as reachability-internal (Finding 6)', () => {
    const bigA = 1n << 60n;
    const bigProduct = mulCount(bigA, bigA);
    expect(bigProduct).toBe(1n << 120n);
    if (typeof bigProduct !== 'bigint') {
      throw new Error('Expected exact BigInt product');
    }
    expect(addCount(bigProduct, 1n)).toBe((1n << 120n) + 1n);

    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_big_item');
    const exactBounds = createWorldBounds();
    addItemToBounds(exactBounds, {
      type: 'fx_big_item',
      count: bigProduct,
      minCondition: 1,
      maxCondition: 1,
      origin: 'test',
    });
    const exactClosure = computeClosure(buildWorldClosureInput({ registry: reg, bounds: exactBounds }));
    expect(exactClosure.getInternalError()).toBeUndefined();
    expect(
      exactClosure.queryGoal({
        directDemands: [{ stock: itemStock('fx_big_item', ZERO_INCLUSIVE), amount: { num: bigProduct, den: 1n } }],
        groups: [],
        requiredLevels: {},
      }).kind,
    ).toBe('feasible');
    expect(
      exactClosure.queryGoal({
        directDemands: [{ stock: itemStock('fx_big_item', ZERO_INCLUSIVE), amount: { num: bigProduct + 1n, den: 1n } }],
        groups: [],
        requiredLevels: {},
      }).kind,
    ).toBe('shortfall');

    // Beyond MAX_COUNT_BITS (8192), arithmetic produces 'overflow' (never 'unbounded') and surfaces reachability-internal.
    const overflowed = mulCount(1n << 5000n, 1n << 5000n);
    expect(overflowed).toBe('overflow');
    const overflowBounds = createWorldBounds();
    addItemToBounds(overflowBounds, {
      type: 'fx_big_item',
      count: overflowed,
      minCondition: 1,
      maxCondition: 1,
      origin: 'test',
    });
    const overflowInput = buildWorldClosureInput({ registry: reg, bounds: overflowBounds });
    const overflowClosure = computeClosure(overflowInput);
    expect(overflowClosure.getInternalError()?.reason).toBe('magnitude-limit');
    const diag = diagnoseRecipes({
      registry: reg,
      closureInput: overflowInput,
      closure: overflowClosure,
      diagnosedRecipeIds: [],
      mode: 'any-alternative',
      allowBooks: true,
    });
    expect(diag).toContainEqual(expect.objectContaining({ code: 'reachability-internal' }));
  });
});
