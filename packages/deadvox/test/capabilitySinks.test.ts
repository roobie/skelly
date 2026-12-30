import type { FurnitureDef, ItemDef, RecipeDef, Registry } from '@skelly/engine/content';
import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import { housingContentIssues } from '@skelly/engine/internal/core/housing.ts';
import { DEFAULT_BALANCE_LIMITS } from '@skelly/engine/internal/core/reachability/balance.ts';
import {
  addItemToBounds,
  addPlacedToBounds,
  addVehicleToBounds,
  createWorldBounds,
} from '@skelly/engine/internal/core/reachability/bounds.ts';
import { computeClosure } from '@skelly/engine/internal/core/reachability/closure.ts';
import { diagnoseRecipes } from '@skelly/engine/internal/core/reachability/diagnostics.ts';
import { checkReachability } from '@skelly/engine/internal/core/reachability/index.ts';
import { buildWorldClosureInput } from '@skelly/engine/internal/core/reachability/siteFold.ts';
import { checkSourceSinkLints } from '@skelly/engine/internal/core/reachability/sourceSinks.ts';
import { spentCaseId } from '@skelly/engine/internal/core/reachability/staticIndex.ts';
import { gameMinutes, gamePerHour, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';

const NO_OBSTRUCTION = { sight: false, light: 0, sound: false, combat: false } as const;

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

const addFurniture = (reg: Registry, id: string, extra: Partial<FurnitureDef> = {}): void => {
  const sample = structuredClone(reg.furniture.values().next().value!);
  reg.furniture.set(id, {
    ...sample,
    id,
    name: id,
    size: [1, 1, 1],
    workstation: undefined,
    power: undefined,
    charger: undefined,
    takeApart: undefined,
    door: undefined,
    ...extra,
  });
};

const addRecipe = (reg: Registry, id: string, extra: Partial<RecipeDef> = {}): void => {
  reg.recipes.set(id, {
    id,
    category: 'fixture',
    tags: [],
    searchTerms: [],
    result: { item: 'fx_out', count: 1 },
    timeGameMinutes: gameMinutes(1),
    skills: {},
    qualities: {},
    components: [],
    ...extra,
  });
};

describe('evidence-based source and sink lints (Contract D)', () => {
  it('credits only component alternatives that can actually execute in a multi-alternative recipe', () => {
    const run = (altACount: number) => {
      const reg = baseRegistry();
      reg.recipes.clear();
      addItem(reg, 'fx_alt_a');
      addItem(reg, 'fx_alt_b');
      addItem(reg, 'fx_out', { food: { calories: 100, water: 0, consumeSimSeconds: simSeconds(1) } });
      addRecipe(reg, 'fx_multi_alt', {
        result: { item: 'fx_out', count: 1 },
        components: [
          [
            { item: 'fx_alt_a', count: 2 },
            { item: 'fx_alt_b', count: 1 },
          ],
        ],
      });

      const bounds = createWorldBounds();
      addItemToBounds(bounds, { type: 'fx_alt_a', count: altACount, minCondition: 1, maxCondition: 1, origin: 't' });
      addItemToBounds(bounds, { type: 'fx_alt_b', count: 1, minCondition: 1, maxCondition: 1, origin: 't' });
      const closure = computeClosure(
        buildWorldClosureInput({
          registry: reg,
          bounds,
          startingKnownRecipes: new Set(['fx_multi_alt']),
        }),
      );
      expect(closure.admittedRecipes.has('fx_multi_alt')).toBe(true);
      return checkSourceSinkLints(reg, { bounds, closure });
    };

    // With only 1 copy of fx_alt_a, the 2-count alternative cannot execute, so fx_alt_a is still an orphan.
    const red = run(1);
    expect(red.map((i) => ({ code: i.code, path: i.path }))).toContainEqual({
      code: 'orphan-source',
      path: 'items:fx_alt_a',
    });

    // Control: 2 copies let the alternative execute, crediting fx_alt_a as a sink.
    const green = run(2);
    expect(green.find((i) => i.path === 'items:fx_alt_a')).toBeUndefined();
  });

  it('does not credit a handheld tool for a quality supplied by every reachable mandatory workstation provider', () => {
    const run = (stationHasQuality: boolean) => {
      const reg = baseRegistry();
      reg.recipes.clear();
      addItem(reg, 'fx_hand_clamp', { tool: { qualities: { fxClamping: 1 } } });
      addItem(reg, 'fx_stock');
      addItem(reg, 'fx_out', { food: { calories: 100, water: 0, consumeSimSeconds: simSeconds(1) } });
      addFurniture(reg, 'fx_bench', {
        workstation: {
          id: 'fx_bench_ws',
          qualities: stationHasQuality ? { fxClamping: 1 } : {},
          workFactorBonus: 0,
        },
      });
      addRecipe(reg, 'fx_bench_job', {
        result: { item: 'fx_out', count: 1 },
        workstation: 'fx_bench_ws',
        qualities: { fxClamping: 1 },
        components: [[{ item: 'fx_stock', count: 1 }]],
      });

      const bounds = createWorldBounds();
      addPlacedToBounds(bounds, { furniture: 'fx_bench', count: 1, removable: false, nonEssential: true, origin: 't' });
      addItemToBounds(bounds, { type: 'fx_hand_clamp', count: 1, minCondition: 1, maxCondition: 1, origin: 't' });
      addItemToBounds(bounds, { type: 'fx_stock', count: 1, minCondition: 1, maxCondition: 1, origin: 't' });

      const closure = computeClosure(
        buildWorldClosureInput({
          registry: reg,
          bounds,
          startingKnownRecipes: new Set(['fx_bench_job']),
        }),
      );
      expect(closure.admittedRecipes.has('fx_bench_job')).toBe(true);
      return checkSourceSinkLints(reg, { bounds, closure });
    };

    // Mandatory workstation already supplies fxClamping: 1 on every reachable provider -> handheld clamp is shadowed.
    const shadowed = run(true);
    expect(shadowed.map((i) => ({ code: i.code, path: i.path }))).toContainEqual({
      code: 'orphan-source',
      path: 'items:fx_hand_clamp',
    });

    // Control: station lacks fxClamping -> handheld clamp actively participates and is not an orphan.
    const active = run(false);
    expect(active.find((i) => i.path === 'items:fx_hand_clamp')).toBeUndefined();
  });

  it('rejects orphan housing parts whose host slot cannot be serviced, and credits them once serviceable', () => {
    const run = (includeTool: boolean) => {
      const reg = baseRegistry();
      reg.recipes.clear();
      addItem(reg, 'fx_housing_part');
      addItem(reg, 'fx_service_wrench', { tool: { qualities: { fxServiceQ: 1 } } });
      reg.partBlueprints.set('fx_housing_bp', {
        id: 'fx_housing_bp',
        slots: [
          {
            id: 'core',
            name: 'Core',
            accepts: ['fx_housing_part'],
            service: { timeGameMinutes: gameMinutes(1), skills: {}, qualities: { fxServiceQ: 1 } },
          },
        ],
      });
      addFurniture(reg, 'fx_housing_box', {
        takeApart: { parts: 'fx_housing_bp' },
      });

      const bounds = createWorldBounds();
      addPlacedToBounds(bounds, {
        furniture: 'fx_housing_box',
        count: 1,
        removable: false,
        nonEssential: true,
        origin: 't',
      });
      addItemToBounds(bounds, { type: 'fx_housing_part', count: 1, minCondition: 1, maxCondition: 1, origin: 't' });
      if (includeTool) {
        addItemToBounds(bounds, {
          type: 'fx_service_wrench',
          count: 1,
          minCondition: 1,
          maxCondition: 1,
          origin: 't',
        });
      }
      const closure = computeClosure(buildWorldClosureInput({ registry: reg, bounds }));
      return checkSourceSinkLints(reg, { bounds, closure });
    };

    expect(run(false).map((i) => i.path)).toContain('items:fx_housing_part');
    expect(run(true).find((i) => i.path === 'items:fx_housing_part')).toBeUndefined();
  });

  it('rejects orphan vehicle parts whose mount host cannot be serviced, and credits them once serviceable', () => {
    const run = (includeWrench: boolean) => {
      const reg = baseRegistry();
      reg.recipes.clear();
      addItem(reg, 'fx_chassis', { vehicle: { capabilities: [], obstruction: NO_OBSTRUCTION } });
      addItem(reg, 'fx_spare_wheel', {
        vehicle: {
          capabilities: ['wheel'],
          mount: 'fx_wheel_mount',
          obstruction: NO_OBSTRUCTION,
          service: { mount: 'fx_wheel_mount', qualities: { fxLugQ: 1 }, timeGameMinutes: gameMinutes(1) },
        },
      });
      addItem(reg, 'fx_lug_wrench', { tool: { qualities: { fxLugQ: 1 } } });
      reg.vehicleBlueprints.set('fx_cart', {
        id: 'fx_cart',
        name: 'fx_cart',
        fittings: [
          { id: 'body', part: 'fx_chassis', at: [0, 0, 0], supportedBy: [] },
          {
            id: 'wheel',
            part: 'fx_spare_wheel',
            at: [0, 0, 0],
            supportedBy: ['body'],
            service: { mount: 'fx_wheel_mount', qualities: { fxLugQ: 1 }, timeGameMinutes: gameMinutes(1) },
          },
        ],
      });

      const bounds = createWorldBounds();
      addVehicleToBounds(bounds, { blueprint: 'fx_cart', removed: ['wheel'] }, 1);
      addItemToBounds(bounds, { type: 'fx_spare_wheel', count: 1, minCondition: 1, maxCondition: 1, origin: 't' });
      if (includeWrench) {
        addItemToBounds(bounds, { type: 'fx_lug_wrench', count: 1, minCondition: 1, maxCondition: 1, origin: 't' });
      }
      const closure = computeClosure(buildWorldClosureInput({ registry: reg, bounds }));
      return checkSourceSinkLints(reg, { bounds, closure });
    };

    expect(run(false).map((i) => i.path)).toContain('items:fx_spare_wheel');
    expect(run(true).find((i) => i.path === 'items:fx_spare_wheel')).toBeUndefined();
  });

  it('checks key/lock/forcing and cable compatibility lints cleanly', () => {
    const run = (opts: {
      readonly placeLockedDoor: boolean;
      readonly includeKey: boolean;
      readonly includeSocket: boolean;
    }) => {
      const reg = baseRegistry();
      reg.recipes.clear();
      const sampleCable = [...reg.items.values()].find((i) => i.cable !== undefined)?.cable;
      addItem(reg, 'fx_key', { key: { lock: 'fx_lock_1' } });
      addItem(reg, 'fx_cable', {
        cable: sampleCable
          ? structuredClone(sampleCable)
          : {
              lengthMetres: 10,
              plugSimSeconds: simSeconds(1),
              unplugSimSeconds: simSeconds(1),
              plugSound: 's',
              unplugSound: 's',
              snapSound: 's',
              look: { color: '#111111', thickness: 0.02, plug: [{ position: [0, 0, 0], size: [0.05, 0.05, 0.05] }] },
            },
      });
      const sampleDoor = [...reg.furniture.values()].find((f) => f.door !== undefined)?.door;
      addFurniture(reg, 'fx_door', {
        door: sampleDoor ? { ...structuredClone(sampleDoor), methods: {} } : undefined,
      });
      reg.powerDevices.set('fx_pwr', { id: 'fx_pwr', kind: 'inexhaustible', priority: 1, outputWatts: 500 });
      addFurniture(reg, 'fx_socketed', {
        power: {
          device: 'fx_pwr',
          fuelLitres: 0,
          enabled: true,
          sockets: [{ position: [0, 0, 0], pickSize: [0.2, 0.2, 0.2] }],
        },
      });

      const bounds = createWorldBounds();
      if (opts.placeLockedDoor) {
        addPlacedToBounds(bounds, {
          furniture: 'fx_door',
          count: 1,
          removable: false,
          nonEssential: false,
          lockId: 'fx_lock_1',
          lockedLockId: 'fx_lock_1',
          origin: 't',
        });
      }
      if (opts.includeKey) {
        addItemToBounds(bounds, { type: 'fx_key', count: 1, minCondition: 1, maxCondition: 1, origin: 't' });
      }
      if (opts.includeSocket) {
        addPlacedToBounds(bounds, {
          furniture: 'fx_socketed',
          count: 1,
          removable: false,
          nonEssential: true,
          origin: 't',
        });
      }
      addItemToBounds(bounds, { type: 'fx_cable', count: 1, minCondition: 1, maxCondition: 1, origin: 't' });

      const closure = computeClosure(buildWorldClosureInput({ registry: reg, bounds }));
      return checkSourceSinkLints(reg, { bounds, closure });
    };

    // Unmatched key and cable without socketed furniture are orphans.
    const unmatched = run({ placeLockedDoor: false, includeKey: true, includeSocket: false });
    expect(unmatched.map((i) => i.path)).toContain('items:fx_key');
    expect(unmatched.map((i) => i.path)).toContain('items:fx_cable');

    // Locked door with neither key nor forcing route emits lock-unopenable.
    const unopenable = run({ placeLockedDoor: true, includeKey: false, includeSocket: true });
    expect(unopenable.map((i) => i.code)).toContain('lock-unopenable');
    expect(unopenable.find((i) => i.path === 'items:fx_cable')).toBeUndefined();

    // Matching key + socketed furniture resolves both.
    const resolved = run({ placeLockedDoor: true, includeKey: true, includeSocket: true });
    expect(resolved).toEqual([]);
  });

  it('exempts spent brass cases from orphan-source lints', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const gun = [...reg.items.values()].find((i) => i.firearm && i.model && reg.models.get(i.model)?.gun?.calibre);
    expect(gun).toBeDefined();
    const calibre = reg.models.get(gun!.model!)!.gun!.calibre!;
    const brassId = spentCaseId(calibre);
    if (!reg.items.has(brassId)) {
      addItem(reg, brassId);
    }

    const bounds = createWorldBounds();
    addItemToBounds(bounds, { type: gun!.id, count: 1, minCondition: 1, maxCondition: 1, origin: 't' });
    addItemToBounds(bounds, { type: brassId, count: 1, minCondition: 1, maxCondition: 1, origin: 't' });
    const closure = computeClosure(buildWorldClosureInput({ registry: reg, bounds }));
    const issues = checkSourceSinkLints(reg, { bounds, closure });
    expect(issues.find((i) => i.path === `items:${brassId}`)).toBeUndefined();
  });

  it('reports Contract B dead alternatives under all-alternatives mode while passing any-alternative mode', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_present');
    addItem(reg, 'fx_missing');
    addItem(reg, 'fx_out');
    addRecipe(reg, 'fx_mixed_alts', {
      result: { item: 'fx_out', count: 1 },
      components: [
        [
          { item: 'fx_present', count: 1 },
          { item: 'fx_missing', count: 1 },
        ],
      ],
    });

    const anyRes = checkReachability(reg, {
      mode: 'any-alternative',
      siteIds: [],
      itemIds: new Set(['fx_present']),
      startingKnownRecipes: new Set(['fx_mixed_alts']),
    });
    expect(anyRes.issues).toEqual([]);

    const allRes = checkReachability(reg, {
      mode: 'all-alternatives',
      siteIds: [],
      itemIds: new Set(['fx_present']),
      startingKnownRecipes: new Set(['fx_mixed_alts']),
    });
    expect(allRes.issues).toEqual([
      expect.objectContaining({
        recipe: 'fx_mixed_alts',
        path: '.components[0][1].item',
        code: 'alternative-unavailable',
      }),
    ]);
  });

  it('keeps Contract B source-level when two groups compete for one finite item while Contract A reports stock-shortfall (Finding 12)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_sole_bolt');
    addItem(reg, 'fx_out');
    addRecipe(reg, 'fx_two_groups', {
      result: { item: 'fx_out', count: 1 },
      components: [[{ item: 'fx_sole_bolt', count: 1 }], [{ item: 'fx_sole_bolt', count: 1 }]],
    });

    const bounds = createWorldBounds();
    addItemToBounds(bounds, { type: 'fx_sole_bolt', count: 1, minCondition: 1, maxCondition: 1, origin: 'test' });
    const closureInput = buildWorldClosureInput({
      registry: reg,
      bounds,
      startingKnownRecipes: new Set(['fx_two_groups']),
    });
    const closure = computeClosure(closureInput);
    expect(closure.admittedRecipes.has('fx_two_groups')).toBe(false);

    // Contract B (all-alternatives): every authored alternative has a source -> 0 issues (joint shortfall belongs to Contract A).
    const contractB = diagnoseRecipes({
      registry: reg,
      closureInput,
      closure,
      diagnosedRecipeIds: ['fx_two_groups'],
      mode: 'all-alternatives',
      allowBooks: true,
    });
    expect(contractB).toEqual([]);

    // Contract A (any-alternative): joint shortfall is reported.
    const contractA = diagnoseRecipes({
      registry: reg,
      closureInput,
      closure,
      diagnosedRecipeIds: ['fx_two_groups'],
      mode: 'any-alternative',
      allowBooks: true,
    });
    expect(contractA).toContainEqual(
      expect.objectContaining({
        recipe: 'fx_two_groups',
        code: 'stock-shortfall',
      }),
    );
  });

  it('credits an available solid alternative after filtering an unavailable liquid alternative in the same group (Finding 14)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const sampleLiq = structuredClone(reg.liquids.values().next().value!);
    reg.liquids.set('fx_missing_liq14', { ...sampleLiq, id: 'fx_missing_liq14', name: 'Missing Liq 14' });
    addItem(reg, 'fx_unavail_solid14');
    addItem(reg, 'fx_avail_solid14');
    addItem(reg, 'fx_meal14', { food: { calories: 100, water: 0, consumeSimSeconds: simSeconds(1) } });
    addRecipe(reg, 'fx_liq_or_solid14', {
      result: { item: 'fx_meal14', count: 1 },
      components: [
        [
          { liquid: 'fx_missing_liq14', volumeMicrolitres: 100 },
          { item: 'fx_unavail_solid14', count: 1 },
          { item: 'fx_avail_solid14', count: 1 },
        ],
      ],
    });

    const bounds = createWorldBounds();
    addItemToBounds(bounds, { type: 'fx_avail_solid14', count: 1, minCondition: 1, maxCondition: 1, origin: 'test' });
    const closure = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds,
        startingKnownRecipes: new Set(['fx_liq_or_solid14']),
      }),
    );
    expect(closure.admittedRecipes.has('fx_liq_or_solid14')).toBe(true);
    const ev = closure.evidenceOf('recipe:fx_liq_or_solid14');
    expect(ev.alternatives).toContainEqual({ group: 0, index: 2, eligible: true });
    expect(ev.alternatives).toContainEqual({ group: 0, index: 1, eligible: false });
    const lints = checkSourceSinkLints(reg, { bounds, closure });
    expect(lints.find((i) => i.path === 'items:fx_avail_solid14')).toBeUndefined();
  });

  it('propagates late pivot-limit internal errors during post-closure evidence and suppresses partial verdicts (Finding 5)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_fast_a5');
    addItem(reg, 'fx_raw_a5');
    addItem(reg, 'fx_raw_b5');
    addItem(reg, 'fx_meal5', { food: { calories: 100, water: 0, consumeSimSeconds: simSeconds(1) } });
    // Two independent 6-step chains: closure admits each step and fx_multi5 (via fx_fast_a5 + fx_b6_5)
    // within fewer pivots than pinning fx_a6_5 alongside fx_b6_5 during post-closure evidence.
    let prevA = 'fx_raw_a5';
    let prevB = 'fx_raw_b5';
    const known = new Set<string>(['fx_multi5']);
    for (let i = 1; i <= 6; i += 1) {
      const nextA = `fx_a${i}_5`;
      const nextB = `fx_b${i}_5`;
      addItem(reg, nextA);
      addItem(reg, nextB);
      addRecipe(reg, `fx_step_a${i}_5`, {
        result: { item: nextA, count: 1 },
        components: [[{ item: prevA, count: 1 }]],
      });
      addRecipe(reg, `fx_step_b${i}_5`, {
        result: { item: nextB, count: 1 },
        components: [[{ item: prevB, count: 1 }]],
      });
      known.add(`fx_step_a${i}_5`);
      known.add(`fx_step_b${i}_5`);
      prevA = nextA;
      prevB = nextB;
    }
    addRecipe(reg, 'fx_multi5', {
      result: { item: 'fx_meal5', count: 1 },
      components: [
        [
          { item: 'fx_fast_a5', count: 1 },
          { item: 'fx_a6_5', count: 1 },
        ],
        [{ item: 'fx_b6_5', count: 1 }],
      ],
    });

    const bounds = createWorldBounds();
    addItemToBounds(bounds, { type: 'fx_fast_a5', count: 1, minCondition: 1, maxCondition: 1, origin: 'test' });
    addItemToBounds(bounds, { type: 'fx_raw_a5', count: 1, minCondition: 1, maxCondition: 1, origin: 'test' });
    addItemToBounds(bounds, { type: 'fx_raw_b5', count: 1, minCondition: 1, maxCondition: 1, origin: 'test' });
    const baseInput = buildWorldClosureInput({
      registry: reg,
      bounds,
      startingKnownRecipes: known,
    });

    // Closure admits every chain step and fx_multi5 (via fx_fast_a5 + fx_b6_5) within 16 pivots: NO closure error yet.
    const closure = computeClosure({ ...baseInput, limits: { ...DEFAULT_BALANCE_LIMITS, maxPivots: 16 } });
    expect(closure.getInternalError()).toBeUndefined();
    expect(closure.admittedRecipes.has('fx_multi5')).toBe(true);

    // Subsequent sink evidence pins fx_a6_5 alongside fx_b6_5, exceeding maxPivots=16 -> late internal error!
    const sinks = checkSourceSinkLints(reg, { bounds, closure });
    expect(closure.getInternalError()?.reason).toBe('pivot-limit');
    expect(sinks).toEqual([expect.objectContaining({ code: 'reachability-internal' })]);
    const diag = diagnoseRecipes({
      registry: reg,
      closureInput: baseInput,
      closure,
      diagnosedRecipeIds: [...known],
      mode: 'any-alternative',
      allowBooks: true,
    });
    expect(diag).toEqual([expect.objectContaining({ code: 'reachability-internal' })]);
  });

  it('credits admitted loose and filler vessel transfers under Contract D without requiring a liquid consumer (R2 Finding 13)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const sampleLiq = structuredClone(reg.liquids.values().next().value!);
    reg.liquids.set('fx_xfer_liq13', { ...sampleLiq, id: 'fx_xfer_liq13', name: 'Transfer Liq 13' });
    const pour = { incrementMicrolitres: 100, microlitresPerSimSecond: 100 } as const;
    addItem(reg, 'fx_src_jar13', {
      vessel: {
        capacityMicrolitres: 1000,
        accepts: ['fx_xfer_liq13'],
        pour,
        initialContents: { kind: 'filled', liquid: 'fx_xfer_liq13', volumeMicrolitres: 500 },
      },
    });
    addItem(reg, 'fx_np_src13', {
      vessel: {
        capacityMicrolitres: 1000,
        accepts: ['fx_xfer_liq13'],
        initialContents: { kind: 'filled', liquid: 'fx_xfer_liq13', volumeMicrolitres: 500 },
      },
    });
    addItem(reg, 'fx_dst_jar13', {
      vessel: {
        capacityMicrolitres: 1000,
        accepts: ['fx_xfer_liq13'],
        initialContents: { kind: 'empty' },
      },
    });

    // Positive 1: filled pourable source + distinct empty compatible receiver -> both credited via liquidPourLoose.
    const pairBounds = createWorldBounds();
    addItemToBounds(pairBounds, {
      type: 'fx_src_jar13',
      count: 1,
      mayBeEmpty: false,
      filledLiquid: { liquid: 'fx_xfer_liq13', minVolume: 500, maxVolume: 500 },
      origin: 'test',
    });
    addItemToBounds(pairBounds, { type: 'fx_dst_jar13', count: 1, mayBeEmpty: true, origin: 'test' });
    const pairClosure = computeClosure(buildWorldClosureInput({ registry: reg, bounds: pairBounds }));
    expect(pairClosure.admittedOps.has('liquidPourLoose:fx_src_jar13:fx_xfer_liq13')).toBe(true);
    const pairLints = checkSourceSinkLints(reg, { bounds: pairBounds, closure: pairClosure });
    expect(pairLints.find((i) => i.path === 'items:fx_src_jar13')).toBeUndefined();
    expect(pairLints.find((i) => i.path === 'items:fx_dst_jar13')).toBeUndefined();

    // Negative 1: sole pourable vessel with no distinct receiver -> orphan-source.
    const soloBounds = createWorldBounds();
    addItemToBounds(soloBounds, {
      type: 'fx_src_jar13',
      count: 1,
      mayBeEmpty: false,
      filledLiquid: { liquid: 'fx_xfer_liq13', minVolume: 500, maxVolume: 500 },
      origin: 'test',
    });
    const soloClosure = computeClosure(buildWorldClosureInput({ registry: reg, bounds: soloBounds }));
    expect(soloClosure.admittedOps.has('liquidPourLoose:fx_src_jar13:fx_xfer_liq13')).toBe(false);
    expect(checkSourceSinkLints(reg, { bounds: soloBounds, closure: soloClosure }).map((i) => i.path)).toContain(
      'items:fx_src_jar13',
    );

    // Negative 2: non-pourable source + empty receiver -> transfer cannot run -> both remain orphans.
    const npBounds = createWorldBounds();
    addItemToBounds(npBounds, {
      type: 'fx_np_src13',
      count: 1,
      mayBeEmpty: false,
      filledLiquid: { liquid: 'fx_xfer_liq13', minVolume: 500, maxVolume: 500 },
      origin: 'test',
    });
    addItemToBounds(npBounds, { type: 'fx_dst_jar13', count: 1, mayBeEmpty: true, origin: 'test' });
    const npClosure = computeClosure(buildWorldClosureInput({ registry: reg, bounds: npBounds }));
    const npLintPaths = checkSourceSinkLints(reg, { bounds: npBounds, closure: npClosure }).map((i) => i.path);
    expect(npLintPaths).toContain('items:fx_np_src13');
    expect(npLintPaths).toContain('items:fx_dst_jar13');

    // Positive 2: filled pourable source + vehicle with filler port and fitted tank receiver -> donor credited via liquidPourFiller.
    const sampleModel = structuredClone(reg.models.values().next().value!);
    reg.models.set('fx_filler_m13', {
      ...sampleModel,
      id: 'fx_filler_m13',
      fillers: [
        {
          id: 'port',
          frame: { position: [0, 0, 0], normal: [0, 1, 0], up: [0, 0, 1] },
          envelope: { min: [-0.1, -0.1, -0.1], max: [0.1, 0.1, 0.1] },
        },
      ],
    });
    addItem(reg, 'fx_body13', { model: 'fx_filler_m13', vehicle: { capabilities: [], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_fitted_tank13', {
      vessel: { capacityMicrolitres: 5000, accepts: ['fx_xfer_liq13'], initialContents: { kind: 'empty' } },
      vehicle: { capabilities: ['fuel'], obstruction: NO_OBSTRUCTION },
    });
    reg.vehicleBlueprints.set('fx_filler_car13', {
      id: 'fx_filler_car13',
      name: 'Filler Car 13',
      fittings: [
        { id: 'body', part: 'fx_body13', at: [0, 0, 0], supportedBy: [], fillers: { port: 'tank' } },
        { id: 'tank', part: 'fx_fitted_tank13', at: [0, 0, 0], supportedBy: ['body'] },
      ],
    });
    const fillerBounds = createWorldBounds();
    addVehicleToBounds(fillerBounds, { blueprint: 'fx_filler_car13' }, 1);
    addItemToBounds(fillerBounds, {
      type: 'fx_src_jar13',
      count: 1,
      mayBeEmpty: false,
      filledLiquid: { liquid: 'fx_xfer_liq13', minVolume: 500, maxVolume: 500 },
      origin: 'test',
    });
    const fillerClosure = computeClosure(buildWorldClosureInput({ registry: reg, bounds: fillerBounds }));
    expect([...fillerClosure.admittedOps.keys()].some((id) => id.startsWith('liquidPourFiller:fx_src_jar13:'))).toBe(
      true,
    );
    const fillerLints = checkSourceSinkLints(reg, { bounds: fillerBounds, closure: fillerClosure });
    expect(fillerLints.find((i) => i.path === 'items:fx_src_jar13')).toBeUndefined();
  });

  it('refuses Contract D tool credit for an unpowered slotted tool while exempting sharpening recipes (R2 Finding 14)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_hand_saw14', { tool: { qualities: { fxCut14: 1 } } });
    addItem(reg, 'fx_saw_bat14', { consumable: { capacity: 100 } });
    addItem(reg, 'fx_elec_saw14', {
      tool: { qualities: { fxCut14: 1 } },
      consumableSlot: {
        accepts: ['fx_saw_bat14'],
        swapSimSeconds: simSeconds(1),
        drainPerGameHour: gamePerHour(60),
      },
    });
    addItem(reg, 'fx_blade14');
    addItem(reg, 'fx_meal14', { food: { calories: 100, water: 0, consumeSimSeconds: simSeconds(1) } });
    addRecipe(reg, 'fx_cut_job14', {
      result: { item: 'fx_meal14', count: 1 },
      timeGameMinutes: gameMinutes(10),
      qualities: { fxCut14: 1 },
      components: [],
    });

    const run = (opts: { readonly withBattery: boolean; readonly sharpen?: boolean }) => {
      const bounds = createWorldBounds();
      addItemToBounds(bounds, { type: 'fx_hand_saw14', count: 1, origin: 'test' });
      addItemToBounds(bounds, { type: 'fx_elec_saw14', count: 1, origin: 'test' });
      if (opts.withBattery) {
        addItemToBounds(bounds, { type: 'fx_saw_bat14', count: 1, maxCharge: 100, origin: 'test' });
      }
      const known = new Set<string>(['fx_cut_job14']);
      if (opts.sharpen) {
        addItemToBounds(bounds, { type: 'fx_blade14', count: 1, minCondition: 0.5, maxCondition: 0.5, origin: 'test' });
        known.add('fx_sharpen_job14');
      }
      const closure = computeClosure(buildWorldClosureInput({ registry: reg, bounds, startingKnownRecipes: known }));
      return { closure, lints: checkSourceSinkLints(reg, { bounds, closure }) };
    };

    // Negative control: recipe admits via manual fx_hand_saw14, but unpowered fx_elec_saw14 cannot participate -> orphan!
    const unpowered = run({ withBattery: false });
    expect(unpowered.closure.admittedRecipes.has('fx_cut_job14')).toBe(true);
    expect(unpowered.lints.map((i) => i.path)).toContain('items:fx_elec_saw14');
    expect(unpowered.lints.find((i) => i.path === 'items:fx_hand_saw14')).toBeUndefined();

    // Positive control: adding charged battery allows fx_elec_saw14 to participate -> no longer an orphan.
    const powered = run({ withBattery: true });
    expect(powered.lints.find((i) => i.path === 'items:fx_elec_saw14')).toBeUndefined();

    // Sharpening exemption: sharpening recipes do not consume tool energy, so unpowered fx_elec_saw14 IS credited.
    addRecipe(reg, 'fx_sharpen_job14', {
      activation: 'sharpen',
      result: { item: 'fx_blade14', count: 1 },
      repair: { skill: 'crafting', amount: 0.2, perSkill: 0 },
      timeGameMinutes: gameMinutes(10),
      qualities: { fxCut14: 1 },
      components: [],
    });
    const sharpened = run({ withBattery: false, sharpen: true });
    expect(sharpened.closure.admittedRecipes.has('fx_sharpen_job14')).toBe(true);
    expect(sharpened.lints.find((i) => i.path === 'items:fx_elec_saw14')).toBeUndefined();
  });

  it('requires a reachable generator endpoint before admitting generatorRefuel, emptying credit, or sink credit (R3 Finding 7)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const sampleLiq = structuredClone(reg.liquids.values().next().value!);
    reg.liquids.set('fx_gfuel7', { ...sampleLiq, id: 'fx_gfuel7', name: 'Gen Fuel 7' });
    reg.powerDevices.set('fx_gen_dev7', {
      id: 'fx_gen_dev7',
      kind: 'generator',
      priority: 1,
      outputWatts: 500,
      tank: { liquid: 'fx_gfuel7', capacityLitres: 10 },
      burnLitresPerGameHour: gamePerHour(1),
    });
    addFurniture(reg, 'fx_gen_furn7', { power: { device: 'fx_gen_dev7', fuelLitres: 0, enabled: true } });
    addItem(reg, 'fx_gcan7', {
      vessel: {
        capacityMicrolitres: 5000,
        accepts: ['fx_gfuel7'],
        pour: { incrementMicrolitres: 100, microlitresPerSimSecond: 100 },
        initialContents: { kind: 'filled', liquid: 'fx_gfuel7', volumeMicrolitres: 2000 },
      },
    });
    addItem(reg, 'fx_gout7');
    addRecipe(reg, 'fx_consume_empty_gcan7', {
      result: { item: 'fx_gout7', count: 1 },
      components: [[{ item: 'fx_gcan7', count: 1 }]],
    });

    const run = (opts: { readonly placeGenerator: boolean; readonly knowEmptyRecipe: boolean }) => {
      const bounds = createWorldBounds();
      addItemToBounds(bounds, {
        type: 'fx_gcan7',
        count: 1,
        mayBeEmpty: false,
        filledLiquid: { liquid: 'fx_gfuel7', minVolume: 2000, maxVolume: 2000 },
        origin: 'test',
      });
      if (opts.placeGenerator) {
        addPlacedToBounds(bounds, {
          furniture: 'fx_gen_furn7',
          count: 1,
          removable: false,
          nonEssential: true,
          origin: 'test',
        });
      }
      const closure = computeClosure(
        buildWorldClosureInput({
          registry: reg,
          bounds,
          startingKnownRecipes: opts.knowEmptyRecipe ? new Set(['fx_consume_empty_gcan7']) : new Set(),
        }),
      );
      const lints = checkSourceSinkLints(reg, { bounds, closure });
      return { closure, lints };
    };

    // Negative control: unused generator definition alone must NOT admit generatorRefuel, empty credit, or hide orphan.
    const noGen = run({ placeGenerator: false, knowEmptyRecipe: true });
    expect(noGen.closure.getInternalError()).toBeUndefined();
    expect(noGen.closure.admittedOps.has('generatorRefuel:fx_gcan7:fx_gfuel7')).toBe(false);
    expect(noGen.closure.admittedRecipes.has('fx_consume_empty_gcan7')).toBe(false);
    const noGenOrphan = run({ placeGenerator: false, knowEmptyRecipe: false });
    expect(noGenOrphan.closure.getInternalError()).toBeUndefined();
    expect(noGenOrphan.lints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(noGenOrphan.lints.map((i) => i.path)).toContain('items:fx_gcan7');

    // Positive control: placing a compatible generator admits generatorRefuel, empties the can, and clears orphan.
    const withGen = run({ placeGenerator: true, knowEmptyRecipe: true });
    expect(withGen.closure.getInternalError()).toBeUndefined();
    expect(withGen.closure.admittedOps.has('generatorRefuel:fx_gcan7:fx_gfuel7')).toBe(true);
    expect(withGen.closure.admittedRecipes.has('fx_consume_empty_gcan7')).toBe(true);
    const withGenSink = run({ placeGenerator: true, knowEmptyRecipe: false });
    expect(withGenSink.closure.getInternalError()).toBeUndefined();
    expect(withGenSink.lints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(withGenSink.lints.find((i) => i.path === 'items:fx_gcan7')).toBeUndefined();
  });

  it('credits vessels from transfer and liquidRecover evidence rather than raw generator fuel membership (R4 Finding 6)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const sampleLiq = structuredClone(reg.liquids.values().next().value!);
    reg.liquids.set('fx_fuel_r4', { ...sampleLiq, id: 'fx_fuel_r4', name: 'Fuel R4' });
    reg.liquids.set('fx_other_r4', { ...sampleLiq, id: 'fx_other_r4', name: 'Other R4' });
    reg.powerDevices.set('fx_gen_r4', {
      id: 'fx_gen_r4',
      kind: 'generator',
      priority: 1,
      outputWatts: 500,
      tank: { liquid: 'fx_fuel_r4', capacityLitres: 10 },
      burnLitresPerGameHour: gamePerHour(1),
    });
    addFurniture(reg, 'fx_gen_furn_r4', { power: { device: 'fx_gen_r4', fuelLitres: 0, enabled: true } });
    // Non-pourable filled vessel holding generator fuel: cannot refuel generator, must stay orphan.
    addItem(reg, 'fx_sealed_fuel_r4', {
      vessel: {
        capacityMicrolitres: 2000,
        accepts: ['fx_fuel_r4'],
        initialContents: { kind: 'filled', liquid: 'fx_fuel_r4', volumeMicrolitres: 1000 },
      },
    });
    // Non-pourable empty vessel accepting recovered liquid: receives via liquidRecover -> credited.
    addItem(reg, 'fx_recv_np_r4', {
      vessel: {
        capacityMicrolitres: 2000,
        accepts: ['fx_fuel_r4'],
        initialContents: { kind: 'empty' },
      },
    });
    // Incompatible empty vessel: stays orphan.
    addItem(reg, 'fx_recv_other_r4', {
      vessel: {
        capacityMicrolitres: 2000,
        accepts: ['fx_other_r4'],
        initialContents: { kind: 'empty' },
      },
    });
    addItem(reg, 'fx_scrap_r4');
    addItem(reg, 'fx_donor_r4', {
      disassembly: {
        skill: 'crafting',
        timeGameMinutes: gameMinutes(1),
        qualities: {},
        yields: [{ item: 'fx_scrap_r4', count: 1, fractions: [1], rounding: 'floor' }],
        liquidRecovery: { fractions: [1], rounding: 'floor' },
      },
    });

    // Part A: placed generator + non-pourable filled vessel -> vessel CANNOT participate -> stays orphan!
    const genBounds = createWorldBounds();
    addPlacedToBounds(genBounds, {
      furniture: 'fx_gen_furn_r4',
      count: 1,
      removable: false,
      nonEssential: true,
      origin: 'test',
    });
    addItemToBounds(genBounds, {
      type: 'fx_sealed_fuel_r4',
      count: 1,
      mayBeEmpty: false,
      filledLiquid: { liquid: 'fx_fuel_r4', minVolume: 1000, maxVolume: 1000 },
      origin: 'test',
    });
    const genClosure = computeClosure(buildWorldClosureInput({ registry: reg, bounds: genBounds }));
    expect(genClosure.getInternalError()).toBeUndefined();
    const genLints = checkSourceSinkLints(reg, { bounds: genBounds, closure: genClosure });
    expect(genLints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(genLints.map((i) => i.path)).toContain('items:fx_sealed_fuel_r4');

    // Part B: non-pourable empty vessel receiving liquidRecover output (with zero recipes consuming the liquid) -> credited!
    const recBounds = createWorldBounds();
    addItemToBounds(recBounds, { type: 'fx_donor_r4', count: 1, origin: 'test' });
    recBounds.embeddedLiquids.set('fx_donor_r4', [{ liquid: 'fx_fuel_r4', volumeMicrolitres: 500 }]);
    addItemToBounds(recBounds, { type: 'fx_recv_np_r4', count: 1, origin: 'test' });
    addItemToBounds(recBounds, { type: 'fx_recv_other_r4', count: 1, origin: 'test' });
    const recClosure = computeClosure(buildWorldClosureInput({ registry: reg, bounds: recBounds }));
    expect(recClosure.getInternalError()).toBeUndefined();
    expect(recClosure.admittedOps.has('liquidRecover:disassembly:fx_donor_r4')).toBe(true);
    const recLints = checkSourceSinkLints(reg, { bounds: recBounds, closure: recClosure });
    expect(recLints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(recLints.find((i) => i.path === 'items:fx_recv_np_r4')).toBeUndefined();
    expect(recLints.map((i) => i.path)).toContain('items:fx_recv_other_r4');
  });

  it('does not credit a unique service tool for an empty housing slot with no obtainable part (Advisory E)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_unobtainable_part_e');
    addItem(reg, 'fx_unique_tool_e', { tool: { qualities: { fxHousingQE: 1 } } });
    reg.partBlueprints.set('fx_empty_bp_e', {
      id: 'fx_empty_bp_e',
      slots: [
        {
          id: 'empty_slot',
          name: 'Empty Slot',
          accepts: ['fx_unobtainable_part_e'],
          service: { qualities: { fxHousingQE: 1 }, skills: {}, timeGameMinutes: gameMinutes(1) },
        },
      ],
    });
    addFurniture(reg, 'fx_empty_housing_e', { takeApart: { parts: 'fx_empty_bp_e' } });
    expect(housingContentIssues(reg)).toEqual([]);

    const run = (withPart: boolean) => {
      const bounds = createWorldBounds();
      addPlacedToBounds(bounds, {
        furniture: 'fx_empty_housing_e',
        count: 1,
        removable: false,
        nonEssential: true,
        origin: 'test',
      });
      addItemToBounds(bounds, { type: 'fx_unique_tool_e', count: 1, origin: 'test' });
      if (withPart) {
        addItemToBounds(bounds, { type: 'fx_unobtainable_part_e', count: 1, origin: 'test' });
      }
      const closure = computeClosure(buildWorldClosureInput({ registry: reg, bounds }));
      const lints = checkSourceSinkLints(reg, { bounds, closure });
      return { closure, lints };
    };

    // Negative control: empty slot + absent part -> unique service tool has no legal service action -> orphan!
    const absent = run(false);
    expect(absent.closure.getInternalError()).toBeUndefined();
    expect(absent.lints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(absent.lints.map((i) => i.path)).toContain('items:fx_unique_tool_e');

    // Positive control: adding an obtainable spare part enables fitting -> unique service tool is credited.
    const present = run(true);
    expect(present.closure.getInternalError()).toBeUndefined();
    expect(present.lints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(present.lints.find((i) => i.path === 'items:fx_unique_tool_e')).toBeUndefined();
  });

  it('strips unrestorable surelyGone supports when evaluating vehicle addon sinks (Probe 4)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const cell = claimed(reg.inventory, 'player')!.cellMetres;
    const baseModel = structuredClone(reg.models.get(reg.items.get('car_battery')!.model!)!);
    const addPartModel = (id: string, max: [number, number, number]) => {
      reg.models.set(id, {
        ...baseModel,
        id,
        parts: {
          body: { massKg: 1, centreOfMass: [0, 0, 0], voxelGrain: cell, collision: [{ min: [0, 0, 0], max }] },
        },
      });
    };
    addPartModel('fx_frame_p4_m', [4 * cell, cell, 3 * cell]);
    addPartModel('fx_panel_p4_m', [4 * cell, cell, 3 * cell]);
    addPartModel('fx_addon_p4_m', [cell, cell, cell]);
    addItem(reg, 'fx_frame_p4', {
      model: 'fx_frame_p4_m',
      vehicle: { capabilities: [], obstruction: NO_OBSTRUCTION },
    });
    addItem(reg, 'fx_panel_p4', {
      model: 'fx_panel_p4_m',
      vehicle: { mount: 'fx_pm_p4', capabilities: ['load_floor'], obstruction: NO_OBSTRUCTION },
    });
    addItem(reg, 'fx_addon_p4', {
      model: 'fx_addon_p4_m',
      vehicle: {
        capabilities: [],
        obstruction: NO_OBSTRUCTION,
        service: { mount: 'fx_am_p4', qualities: {}, timeGameMinutes: gameMinutes(1) },
        addon: { requires: 'load_floor' },
      },
    });
    // Blueprint 1: panel has NO service mount -> once removed (surelyGone), it is UNRESTORABLE.
    reg.vehicleBlueprints.set('fx_bp_unrestorable_p4', {
      id: 'fx_bp_unrestorable_p4',
      name: 'Unrestorable P4',
      fittings: [
        { id: 'frame', part: 'fx_frame_p4', at: [0, 0, 0], supportedBy: [] },
        { id: 'panel', part: 'fx_panel_p4', at: [0, cell, 0], supportedBy: ['frame'] },
      ],
    });
    // Blueprint 2: panel HAS a service mount -> once removed, it IS restorable when loose panel is present.
    reg.vehicleBlueprints.set('fx_bp_restorable_p4', {
      id: 'fx_bp_restorable_p4',
      name: 'Restorable P4',
      fittings: [
        { id: 'frame', part: 'fx_frame_p4', at: [0, 0, 0], supportedBy: [] },
        {
          id: 'panel',
          part: 'fx_panel_p4',
          at: [0, cell, 0],
          supportedBy: ['frame'],
          service: { mount: 'fx_pm_p4', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
      ],
    });

    // Negative control: unrestorable surelyGone support -> addon has no legal placement -> reported as orphan!
    const negBounds = createWorldBounds();
    addVehicleToBounds(negBounds, { blueprint: 'fx_bp_unrestorable_p4', removed: ['panel'] }, 1);
    addItemToBounds(negBounds, { type: 'fx_addon_p4', count: 1, origin: 'test' });
    const negClosure = computeClosure(buildWorldClosureInput({ registry: reg, bounds: negBounds }));
    expect(negClosure.getInternalError()).toBeUndefined();
    const negLints = checkSourceSinkLints(reg, { bounds: negBounds, closure: negClosure });
    expect(negLints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(negLints.map((i) => i.path)).toContain('items:fx_addon_p4');

    // Positive control: restorable support + present replacement panel -> addon can be fitted -> NOT orphan!
    const posBounds = createWorldBounds();
    addVehicleToBounds(posBounds, { blueprint: 'fx_bp_restorable_p4', removed: ['panel'] }, 1);
    addItemToBounds(posBounds, { type: 'fx_panel_p4', count: 1, origin: 'test' });
    addItemToBounds(posBounds, { type: 'fx_addon_p4', count: 1, origin: 'test' });
    const posClosure = computeClosure(buildWorldClosureInput({ registry: reg, bounds: posBounds }));
    expect(posClosure.getInternalError()).toBeUndefined();
    const posLints = checkSourceSinkLints(reg, { bounds: posBounds, closure: posClosure });
    expect(posLints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(posLints.find((i) => i.path === 'items:fx_addon_p4')).toBeUndefined();
  });
});
