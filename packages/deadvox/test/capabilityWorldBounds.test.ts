import type { FurnitureDef, ItemDef, Registry } from '@skelly/engine/content';
import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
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
import { checkCatalogueReachability, checkStartReachability } from '@skelly/engine/internal/core/reachability/index.ts';
import {
  addFixedLootItemBounds,
  addStartKitBounds,
  extractLootTableBounds,
} from '@skelly/engine/internal/core/reachability/lootBounds.ts';
import {
  buildWorldClosureInput,
  foldSiteBounds,
  resolveStartBlockAtCell,
} from '@skelly/engine/internal/core/reachability/siteFold.ts';
import type { ComposedSiteDef } from '@skelly/engine/internal/core/schema/scenarios.ts';
import { sitePalette } from '@skelly/engine/internal/core/sitePalette.ts';
import { gameHours, gameMinutes, gameSeconds, simSeconds } from '@skelly/engine/internal/core/time.ts';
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
      (cell) => [cell[0] === 0 ? 'fx_burnable_log' : 'fx_burnable_override'],
    );

    const closure = computeClosure(buildWorldClosureInput({ registry: reg, bounds }));
    expect(closure.getInternalError()).toBeUndefined();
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

  const logs = { young: 'fx_young_log', broadleaf: 'fx_broad_log', conifer: 'fx_conifer_log' };

  /** A bare layout whose only trees are open ground's, and felling that pays one item per shape. */
  const fellingFixture = (
    openDensity: number,
    field: { ceiling?: number; floor?: number; gain?: number } = {},
    alter: (reg: Registry) => void = () => undefined,
  ) => {
    const reg = baseRegistry();
    reg.recipes.clear();
    for (const id of Object.values(logs)) {
      addItem(reg, id);
    }
    addItem(reg, 'fx_saw', { tool: { qualities: { sawing: 1 } } });
    const tuning = claimed(reg.siteGeneration, 'authoredSite')!;
    reg.siteGeneration.set(tuning.id, {
      ...tuning,
      vegetation: {
        ...tuning.vegetation,
        openDensity,
        openTreeMix: ['young', 'broadleaf'],
        forestDensityField: { ...tuning.vegetation.forestDensityField, ...field },
      },
    });
    const trunk = reg.blocks[sitePalette(reg).trees.trunk]!;
    const pays = (item: string) => ({ timeGameMinutes: gameSeconds(1), outputs: [{ item, count: 1 }] });
    trunk.fell = {
      qualities: { sawing: 1 },
      shapes: { young: pays(logs.young), broadleaf: pays(logs.broadleaf), conifer: pays(logs.conifer) },
    };
    const sample = structuredClone(reg.layouts.values().next().value!);
    reg.layouts.set('fx_open_ground', {
      ...sample,
      id: 'fx_open_ground',
      buildings: [],
      tracks: [],
      paving: [],
      vehicles: [],
      actors: [],
      hordes: [],
      showroom: undefined,
      population: undefined,
      woodlands: [],
      cover: undefined,
    });
    alter(reg);
    const { bounds } = foldSiteBounds(reg, 'fx_open_ground');
    addItemToBounds(bounds, { type: 'fx_saw', count: 1, origin: 'fixture' });
    const closure = computeClosure(buildWorldClosureInput({ registry: reg, bounds }));
    const reaches = (...demands: (readonly [string, bigint])[]) =>
      closure.queryGoal({
        directDemands: demands.map(([item, num]) => ({
          stock: itemStock(item, ZERO_INCLUSIVE),
          amount: { num, den: 1n },
        })),
        groups: [],
        requiredLevels: {},
      }).kind === 'feasible';
    return { reg, trees: BigInt(bounds.trees.get('tree') ?? 0), reaches };
  };

  it('fells only the trunk the claimed generator plants, never one an idle palette names', () => {
    const { reaches } = fellingFixture(0.5, {}, (reg) => {
      const tuning = claimed(reg.siteGeneration, 'authoredSite')!;
      const planted = reg.blocks[sitePalette(reg).trees.trunk]!;
      const idle = { ...planted, id: 'fx_idle_trunk' };
      reg.blockIds.set(idle.id, reg.blocks.push(idle) - 1);
      planted.fell = undefined;
      const { capability: _claim, ...unclaimed } = tuning;
      reg.siteGeneration.set('fx_idle_generation', {
        ...unclaimed,
        id: 'fx_idle_generation',
        palette: { ...tuning.palette, trees: { ...tuning.palette.trees, trunk: idle.id } },
      });
    });
    expect(reaches([logs.young, 1n])).toBe(false);
  });

  it.each([
    ['ceiling', { ceiling: 0 }],
    ['floor and gain', { floor: 0, gain: 0 }],
  ])('counts no tree where the density field %s keeps every draw empty', (_name, field) => {
    const { reg, reaches } = fellingFixture(0.5, field);
    expect(reaches([logs.young, 1n])).toBe(false);
    expect(foldSiteBounds(reg, 'forest').bounds.trees.get('tree') ?? 0).toBe(0);
    // A start's own density stands the forest's trees in place of the field.
    expect(foldSiteBounds(reg, 'forest', { startDensities: [0.5] }).bounds.trees.get('tree')).toBeGreaterThan(0);
  });

  it('reaches felled wood only where something is planted, open ground counting as planted', () => {
    expect(fellingFixture(0).reaches([logs.young, 1n])).toBe(false);
    const open = fellingFixture(0.5);
    expect(open.reaches([logs.young, 1n])).toBe(true);
    expect(open.reaches([logs.conifer, 1n])).toBe(false);
  });

  it('shares one stock of trees between the shapes, never one each', () => {
    const { trees, reaches } = fellingFixture(0.5);
    expect(reaches([logs.young, trees])).toBe(true);
    expect(reaches([logs.young, trees], [logs.broadleaf, 1n])).toBe(false);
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

  it('applies city start-placement fixedLoot and unions all start placements in catalogue mode without duplicating site stock (R2 Finding 10)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_city_common10');
    addItem(reg, 'fx_start_a_item10');
    addItem(reg, 'fx_start_b_item10');
    addItem(reg, 'fx_out10');
    addFixtureContainer(reg, 'fx_shelf10');
    makeSimpleTemplate(reg, 'fx_service_tpl10', [
      { furniture: 'fx_shelf10', items: [{ item: 'fx_city_common10', count: 1 }] },
    ]);
    makeSimpleTemplate(reg, 'fx_start_tpl10', [{ furniture: 'fx_shelf10' }]);

    const sampleCity = [...reg.scenarios.values()].find((s) => s.kind === 'assembledCity')!;
    expect(sampleCity).toBeDefined();
    if (sampleCity.kind !== 'assembledCity') {
      throw new Error('Expected assembledCity scenario');
    }
    reg.scenarios.set('fx_city10', {
      ...structuredClone(sampleCity),
      id: 'fx_city10',
      serviceTemplate: 'fx_service_tpl10',
      composition: undefined,
      city: {
        ...structuredClone(sampleCity.city),
        blocksX: 1,
        blocksZ: 1,
        rows: 1,
        fillRows: false,
        ring: undefined,
        lots: [],
        streetProps: [],
        perimeter: undefined,
        underground: [],
      },
      eventRules: [],
    });
    reg.recipes.set('fx_use_start_a10', {
      id: 'fx_use_start_a10',
      category: 'fixture',
      tags: [],
      searchTerms: [],
      result: { item: 'fx_out10', count: 1 },
      timeGameMinutes: gameMinutes(1),
      skills: {},
      qualities: {},
      components: [[{ item: 'fx_start_a_item10', count: 1 }]],
    });
    reg.recipes.set('fx_need_two_common10', {
      id: 'fx_need_two_common10',
      category: 'fixture',
      tags: [],
      searchTerms: [],
      result: { item: 'fx_out10', count: 1 },
      timeGameMinutes: gameMinutes(1),
      skills: {},
      qualities: {},
      components: [[{ item: 'fx_city_common10', count: 2 }]],
    });

    const sampleStart = structuredClone(reg.starts.values().next().value!);
    const basePlacement = {
      template: 'fx_start_tpl10',
      cell: [0, 0] as [number, number],
      spawn: [0, 0, 0] as [number, number, number],
      minimumOpenDescents: 0,
      descents: [],
    };
    const startNoFixed = {
      ...sampleStart,
      id: 'fx_s_none10',
      site: 'fx_city10',
      kit: [],
      recipes: ['fx_use_start_a10'],
      placement: { ...basePlacement },
    };
    const startA = {
      ...sampleStart,
      id: 'fx_s_a10',
      site: 'fx_city10',
      kit: [],
      recipes: ['fx_use_start_a10', 'fx_need_two_common10'],
      placement: {
        ...basePlacement,
        fixedLoot: [{ at: [0, 0, 1] as [number, number, number], items: [{ item: 'fx_start_a_item10', count: 1 }] }],
      },
    };
    const startB = {
      ...sampleStart,
      id: 'fx_s_b10',
      site: 'fx_city10',
      kit: [],
      recipes: ['fx_use_start_a10', 'fx_need_two_common10'],
      placement: {
        ...basePlacement,
        fixedLoot: [{ at: [0, 0, 1] as [number, number, number], items: [{ item: 'fx_start_b_item10', count: 1 }] }],
      },
    };

    // Negative control: without fixedLoot override, fx_start_a_item10 is absent.
    expect(
      checkStartReachability(reg, startNoFixed, { mode: 'any-alternative' }).presentItems.has('fx_start_a_item10'),
    ).toBe(false);

    // Positive control: single start with placement.fixedLoot reaches fx_start_a_item10 and admits its recipe.
    const singleRes = checkStartReachability(reg, startA, { mode: 'any-alternative' });
    expect(singleRes.presentItems.has('fx_start_a_item10')).toBe(true);
    expect(singleRes.executableRecipes.has('fx_use_start_a10')).toBe(true);

    // Catalogue mode across two starts sharing fx_city10 unions BOTH start placements without duplicating common site stock.
    const catRes = checkCatalogueReachability(reg, [startA, startB], { mode: 'any-alternative' });
    expect(catRes.presentItems.has('fx_start_a_item10')).toBe(true);
    expect(catRes.presentItems.has('fx_start_b_item10')).toBe(true);
    expect(catRes.presentItems.has('fx_city_common10')).toBe(true);
    expect(catRes.executableRecipes.has('fx_need_two_common10')).toBe(false);
  });

  it('resolves start fire and damage cells in half-metre block coordinates and covers admitted assembly variants (R2 Finding 11)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const baseBlock = structuredClone(reg.blocks.find((b) => b && b.id !== 'air')!);
    const addBlk = (id: string) => {
      const idx = reg.blocks.length;
      reg.blocks.push({ ...baseBlock, id, name: id, solid: true });
      reg.blockIds.set(id, idx);
    };
    addBlk('fx_tpl_blk11');
    addBlk('fx_var_a_blk11');
    addBlk('fx_var_b_blk11');
    addBlk('fx_var_zero_blk11');

    // Literal template at [2, 1, 2] metres (groundLayer = 0) -> stands at block [4, 2, 4], NOT [2, 1, 2].
    reg.templates.set('fx_tpl11', {
      id: 'fx_tpl11',
      lootContext: { tier: 'Tier1', usage: ['Residential'] },
      size: [1, 1, 1],
      palette: { b: 'fx_tpl_blk11' },
      layers: [['b']],
    });
    // Assembly at [4, 1, 4] metres -> stands at block [8, 2, 8] with two admitted variants + one zero-odds variant.
    reg.mapStyles.set('fx_style11', {
      id: 'fx_style11',
      bindings: {
        matA: { role: 'shell', block: 'fx_var_a_blk11' },
        matB: { role: 'shell', block: 'fx_var_b_blk11' },
        matZ: { role: 'shell', block: 'fx_var_zero_blk11' },
      },
    });
    reg.mapPieces.set('fx_p_a11', {
      id: 'fx_p_a11',
      lootContext: { tier: 'Tier1', usage: ['Residential'] },
      size: [1, 1, 1],
      style: 'fx_style11',
      palette: { a: { role: 'shell', material: 'matA' } },
      layers: [['a']],
      ownership: { layers: [['S']] },
      anchors: {},
      ports: [],
    });
    reg.mapPieces.set('fx_p_b11', {
      id: 'fx_p_b11',
      lootContext: { tier: 'Tier1', usage: ['Residential'] },
      size: [1, 1, 1],
      style: 'fx_style11',
      palette: { b: { role: 'shell', material: 'matB' } },
      layers: [['b']],
      ownership: { layers: [['S']] },
      anchors: {},
      ports: [],
    });
    reg.mapPieces.set('fx_p_zero11', {
      id: 'fx_p_zero11',
      lootContext: { tier: 'Tier1', usage: ['Residential'] },
      size: [1, 1, 1],
      style: 'fx_style11',
      aftermath: ['fxZeroTag11'],
      palette: { z: { role: 'shell', material: 'matZ' } },
      layers: [['z']],
      ownership: { layers: [['S']] },
      anchors: {},
      ports: [],
    });
    reg.mapAssemblies.set('fx_asm11', {
      id: 'fx_asm11',
      lootContext: { tier: 'Tier1', usage: ['Residential'] },
      aftermathOdds: { fxZeroTag11: 0 },
      size: [1, 1, 1],
      slots: [
        {
          id: 'core',
          at: [0, 0, 0],
          size: [1, 1, 1],
          turn: 0,
          choices: [
            { ref: { kind: 'piece', id: 'fx_p_a11' }, weight: 1 },
            { ref: { kind: 'piece', id: 'fx_p_b11' }, weight: 1 },
            { ref: { kind: 'piece', id: 'fx_p_zero11' }, weight: 1 },
          ],
        },
      ],
      joins: [],
      anchors: {},
      ports: [],
    });

    const sampleLayout = structuredClone(reg.layouts.values().next().value!);
    reg.layouts.set('fx_lay11', {
      ...sampleLayout,
      id: 'fx_lay11',
      ground: 0.5,
      buildings: [
        { template: 'fx_tpl11', position: [2, 1, 2], rotation: 0 },
        { template: 'fx_asm11', position: [4, 1, 4], rotation: 0 },
      ],
      vehicles: [],
      actors: [],
      hordes: [],
      showroom: undefined,
    });
    const sampleStart = structuredClone(reg.starts.values().next().value!);
    const start = {
      ...sampleStart,
      id: 'fx_s11',
      site: 'fx_lay11',
      kit: [],
      fires: [
        { cell: [4, 2, 4] as [number, number, number], strength: 5 },
        { cell: [8, 2, 8] as [number, number, number], strength: 4 },
      ],
      blockDamage: [{ cell: [8, 2, 8] as [number, number, number], damage: 12 }],
    };

    const resolver = resolveStartBlockAtCell(reg, start)!;
    expect(resolver).toBeDefined();
    expect(resolver([4, 2, 4])).toEqual(['fx_tpl_blk11']);
    expect(resolver([2, 1, 2])).not.toContain('fx_tpl_blk11');
    const asmBlocks = resolver([8, 2, 8]);
    expect(asmBlocks).toContain('fx_var_a_blk11');
    expect(asmBlocks).toContain('fx_var_b_blk11');
    expect(asmBlocks).not.toContain('fx_var_zero_blk11');

    const bounds = createWorldBounds();
    addStartKitBounds({ registry: reg }, bounds, start, resolver);
    expect(bounds.startFireStrengthByBlock.get('fx_tpl_blk11')).toBe(5);
    expect(bounds.startFireStrengthByBlock.get('fx_var_a_blk11')).toBe(4);
    expect(bounds.startFireStrengthByBlock.get('fx_var_b_blk11')).toBe(4);
    expect(bounds.startFireStrengthByBlock.has('fx_var_zero_blk11')).toBe(false);
    expect(bounds.blockDamagePoints.get('fx_var_a_blk11')).toBe(12);
    expect(bounds.blockDamagePoints.get('fx_var_b_blk11')).toBe(12);
  });

  it('resolves start fires on composed scenario sites via conservative site-block fallback (R3 Finding 5)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_scen_ash5');
    addItem(reg, 'fx_scen_out5');
    const sampleBlock = structuredClone(reg.blocks.find((b) => b.solid)!);
    const sampleMat = structuredClone(reg.blockMaterials.values().next().value!);
    reg.blockMaterials.set('fx_scen_char_mat5', {
      ...sampleMat,
      id: 'fx_scen_char_mat5',
      crumblesUnderLoad: false,
      rubbleClearTimeGameMinutes: gameMinutes(1),
      rubble: [{ item: 'fx_scen_ash5', count: 1 }],
      flammability: undefined,
    });
    reg.blockMaterials.set('fx_scen_burn_mat5', {
      ...sampleMat,
      id: 'fx_scen_burn_mat5',
      crumblesUnderLoad: false,
      rubbleClearTimeGameMinutes: gameMinutes(1),
      rubble: [],
      fallsTo: { block: 'fx_scen_burn5' },
      flammability: { ignitionStrength: 2, burnDurationGameMinutes: gameMinutes(1), burnsTo: 'fx_scen_char5' },
    });
    reg.blocks.push(
      { ...sampleBlock, id: 'fx_scen_char5', name: 'Scen Char 5', material: 'fx_scen_char_mat5', solid: true },
      {
        ...sampleBlock,
        id: 'fx_scen_burn5',
        name: 'Scen Burn 5',
        material: 'fx_scen_burn_mat5',
        solid: true,
        burnsTo: 'fx_scen_char5',
      },
    );
    reg.blockIds.set('fx_scen_char5', reg.blocks.length - 2);
    reg.blockIds.set('fx_scen_burn5', reg.blocks.length - 1);
    reg.templates.set('fx_scen_tpl5', {
      id: 'fx_scen_tpl5',
      lootContext: { tier: 'Tier1', usage: ['Residential'] },
      size: [1, 1, 1],
      palette: { b: 'fx_scen_burn5' },
      layers: [['b']],
    });
    const sampleScen = [...reg.scenarios.values()].find((s): s is ComposedSiteDef => s.kind === 'composedSite')!;
    const scen: ComposedSiteDef = {
      ...structuredClone(sampleScen),
      id: 'fx_scen_fire5',
      bounds: { x0: 0, x1: 16, z0: 0, z1: 16 },
      ground: 1,
      woodlands: [],
      links: [],
      population: { authoredMarkers: false, roaming: [] },
      eventRules: [],
      start: { ask: 'cabin', stand: 'door' },
      asks: [{ kind: 'place', id: 'cabin', template: 'fx_scen_tpl5', at: [0, 0], supplies: [] }],
    };
    reg.scenarios.set(scen.id, scen);
    reg.recipes.set('fx_scen_craft5', {
      id: 'fx_scen_craft5',
      category: 'fixture',
      tags: [],
      searchTerms: [],
      result: { item: 'fx_scen_out5', count: 1 },
      timeGameMinutes: gameMinutes(1),
      skills: {},
      qualities: {},
      components: [[{ item: 'fx_scen_ash5', count: 1 }]],
    });

    const sampleStart = structuredClone(reg.starts.values().next().value!);
    const runWithFire = (strength: number) => {
      const start = {
        ...sampleStart,
        id: `fx_scen_start5_${strength}`,
        site: scen.id,
        recipes: ['fx_scen_craft5'],
        kit: [],
        fires: [{ cell: [2, 2, 2] as [number, number, number], strength }],
      };
      return checkStartReachability(reg, start, {
        mode: 'any-alternative',
        recipeIds: new Set(['fx_scen_craft5']),
      });
    };

    // Positive control: scenario start fire > ignitionStrength ignites fx_scen_burn5 -> yields ash -> admits craft.
    const hot = runWithFire(5);
    expect(hot.internalErrors).toEqual([]);
    expect(hot.issues).toEqual([]);
    expect(hot.executableRecipes.has('fx_scen_craft5')).toBe(true);
    // Negative control: fire equal to ignitionStrength (2) does NOT strictly exceed 2 -> craft fails cleanly.
    const equal = runWithFire(2);
    expect(equal.internalErrors).toEqual([]);
    expect(equal.executableRecipes.has('fx_scen_craft5')).toBe(false);
    expect(equal.issues.map((i) => i.recipe)).toContain('fx_scen_craft5');
    // Negative control: weak fire (< ignitionStrength 2) cannot ignite fx_scen_burn5 -> craft fails cleanly.
    const weak = runWithFire(1);
    expect(weak.internalErrors).toEqual([]);
    expect(weak.executableRecipes.has('fx_scen_craft5')).toBe(false);
    expect(weak.issues.map((i) => i.recipe)).toContain('fx_scen_craft5');
  });

  it('includes authored layout track surfaces in literal-layout start-cell fallback without overriding solid buildings (R3 Finding 5)', () => {
    const reg = baseRegistry();
    const sampleBlock = structuredClone(reg.blocks.find((b) => b.solid)!);
    reg.blocks.push(
      { ...sampleBlock, id: 'fx_track_blk5', name: 'Track Block 5', solid: true },
      { ...sampleBlock, id: 'fx_stone_blk5', name: 'Stone Block 5', solid: true },
    );
    reg.blockIds.set('fx_track_blk5', reg.blocks.length - 2);
    reg.blockIds.set('fx_stone_blk5', reg.blocks.length - 1);
    reg.templates.set('fx_stone_tpl5', {
      id: 'fx_stone_tpl5',
      lootContext: { tier: 'Tier1', usage: ['Residential'] },
      size: [1, 1, 1],
      palette: { s: 'fx_stone_blk5' },
      layers: [['s']],
    });
    const sampleLayout = structuredClone(reg.layouts.values().next().value!);
    reg.layouts.set('fx_track_lay5', {
      ...sampleLayout,
      id: 'fx_track_lay5',
      ground: 0.5,
      buildings: [{ template: 'fx_stone_tpl5', position: [2, 0, 0], rotation: 0 }],
      paving: [],
      tracks: [
        {
          surface: 'fx_track_blk5',
          width: 2,
          points: [
            [0, 0],
            [10, 0],
          ],
        },
      ],
      vehicles: [],
      actors: [],
      hordes: [],
      showroom: undefined,
    });
    const sampleStart = structuredClone(reg.starts.values().next().value!);
    const start = {
      ...sampleStart,
      id: 'fx_track_s5',
      site: 'fx_track_lay5',
      kit: [],
      fires: [{ cell: [10, 0, 0] as [number, number, number], strength: 5 }],
    };

    const resolver = resolveStartBlockAtCell(reg, start)!;
    // Positive control: cell [10, 0, 0] (xm = 5.25m, zm = 0.25m) lies on the track -> includes track surface.
    expect(resolver([10, 0, 0])).toContain('fx_track_blk5');
    // Negative control 1: cell [10, 0, 20] (zm = 10.25m) is far off the track -> excludes track surface.
    expect(resolver([10, 0, 20])).not.toContain('fx_track_blk5');
    // Negative control 2: cell [4, 0, 0] is covered by solid building block -> only fx_stone_blk5, not track fallback.
    expect(resolver([4, 0, 0])).toEqual(['fx_stone_blk5']);
  });

  it('admits authored layout building access.approach.surface as block stock when tracks exist (Advisory C)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_appr_rubble');
    addItem(reg, 'fx_appr_out');
    const sampleBlock = structuredClone(reg.blocks.find((b) => b.solid)!);
    const sampleMat = structuredClone(reg.blockMaterials.values().next().value!);
    reg.blockMaterials.set('fx_appr_mat', {
      ...sampleMat,
      id: 'fx_appr_mat',
      breakable: true,
      crumblesUnderLoad: false,
      rubbleClearTimeGameMinutes: gameMinutes(1),
      rubble: [{ item: 'fx_appr_rubble', count: 1 }],
    });
    reg.blocks.push(
      { ...sampleBlock, id: 'fx_appr_surf', name: 'Approach Surface', material: 'fx_appr_mat', solid: true },
      { ...sampleBlock, id: 'fx_appr_wall', name: 'Approach Wall', solid: true },
      { ...sampleBlock, id: 'fx_appr_track', name: 'Approach Track', solid: true },
    );
    reg.blockIds.set('fx_appr_surf', reg.blocks.length - 3);
    reg.blockIds.set('fx_appr_wall', reg.blocks.length - 2);
    reg.blockIds.set('fx_appr_track', reg.blocks.length - 1);
    reg.templates.set('fx_appr_tpl', {
      id: 'fx_appr_tpl',
      lootContext: { tier: 'Tier1', usage: ['Residential'] },
      size: [1, 1, 1],
      palette: { w: 'fx_appr_wall' },
      layers: [['w']],
      access: {
        ground: 'fx_appr_wall',
        entrance: [0, 0, 0],
        front: 's',
        approach: { kind: 'trail', surface: 'fx_appr_surf', widthMetres: 2 },
        storeys: [],
        stairs: [],
      },
    });
    const sampleLayout = structuredClone(reg.layouts.values().next().value!);
    reg.layouts.set('fx_appr_lay_with_track', {
      ...sampleLayout,
      id: 'fx_appr_lay_with_track',
      buildings: [{ template: 'fx_appr_tpl', position: [2, 0, 0], rotation: 0 }],
      paving: [],
      tracks: [
        {
          surface: 'fx_appr_track',
          width: 2,
          points: [
            [0, 0],
            [10, 0],
          ],
        },
      ],
      vehicles: [],
      actors: [],
      hordes: [],
      showroom: undefined,
    });
    reg.layouts.set('fx_appr_lay_no_track', {
      ...reg.layouts.get('fx_appr_lay_with_track')!,
      id: 'fx_appr_lay_no_track',
      tracks: [],
    });

    // Positive control: layout with tracks admits building approach surface as block stock.
    const withTracks = foldSiteBounds(reg, 'fx_appr_lay_with_track');
    expect(withTracks.bounds.blocks.has('fx_appr_surf')).toBe(true);

    // Ablation negative control: ablating block:fx_appr_surf removes it from block stock.
    const ablated = foldSiteBounds(reg, 'fx_appr_lay_with_track', {
      withoutSources: new Set(['block:fx_appr_surf']),
    });
    expect(ablated.bounds.blocks.has('fx_appr_surf')).toBe(false);

    // No-tracks negative control: layout with no tracks does not generate approach links.
    const noTracks = foldSiteBounds(reg, 'fx_appr_lay_no_track');
    expect(noTracks.bounds.blocks.has('fx_appr_surf')).toBe(false);
  });

  it('offers a forest no water, as its terrain places none', () => {
    const reg = baseRegistry();
    const { terrain } = sitePalette(reg);
    const { blocks } = foldSiteBounds(reg, 'forest').bounds;
    expect(blocks.has(reg.blocks[terrain.grass]!.id)).toBe(true);
    expect(blocks.has(reg.blocks[terrain.water]!.id)).toBe(false);
  });
});
