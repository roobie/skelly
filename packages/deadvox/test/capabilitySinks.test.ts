import type { FurnitureDef, ItemDef, RecipeDef, Registry } from '@skelly/engine/content';
import {
  addItemToBounds,
  addPlacedToBounds,
  addVehicleToBounds,
  createWorldBounds,
} from '@skelly/engine/internal/core/reachability/bounds.ts';
import { computeClosure } from '@skelly/engine/internal/core/reachability/closure.ts';
import { checkReachability } from '@skelly/engine/internal/core/reachability/index.ts';
import { buildWorldClosureInput } from '@skelly/engine/internal/core/reachability/siteFold.ts';
import { checkSourceSinkLints } from '@skelly/engine/internal/core/reachability/sourceSinks.ts';
import { spentCaseId } from '@skelly/engine/internal/core/reachability/staticIndex.ts';
import { gameMinutes, simSeconds } from '@skelly/engine/internal/core/time.ts';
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
});
