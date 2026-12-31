import { buildRegistry, type FurnitureDef, type ItemDef, type RecipeDef, type Registry } from '@skelly/engine/content';
import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import { parsedFiles } from '@skelly/engine/internal/core/content.ts';
import { housingContentIssues } from '@skelly/engine/internal/core/housing.ts';
import { Inventory } from '@skelly/engine/internal/core/inventory.ts';
import { parkedVehicleIssues } from '@skelly/engine/internal/core/parkedVehicles.ts';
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
import { addStartKitBounds } from '@skelly/engine/internal/core/reachability/lootBounds.ts';
import { buildWorldClosureInput } from '@skelly/engine/internal/core/reachability/siteFold.ts';
import { checkSourceSinkLints } from '@skelly/engine/internal/core/reachability/sourceSinks.ts';
import { spentCaseId } from '@skelly/engine/internal/core/reachability/staticIndex.ts';
import { ItemSchema } from '@skelly/engine/internal/core/schema/items.ts';
import { gameMinutes, gamePerHour, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { safeParse } from 'valibot';
import { describe, expect, it } from 'vitest';
import { baseSources } from '../src/product/content.ts';
import { baseRegistry } from './baseRegistry.ts';

const SHARED_PARSED = parsedFiles();
const NO_OBSTRUCTION = { sight: false, light: 0, sound: false, combat: false } as const;

const addItem = (reg: Registry, id: string, extra: Partial<ItemDef> = {}): void => {
  const model = extra.model === undefined ? undefined : reg.models.get(extra.model);
  reg.items.set(id, {
    id,
    workInProgress: false,
    name: id,
    category: 'material',
    ...(model?.parts ? {} : { weight: 1 }),
    size: [1, 1],
    ...extra,
  });
};

const buildVehicleSinkOverlay = (base: Registry) => {
  const cell = claimed(base.inventory, 'player')!.cellMetres;
  const baseVehItem = base.items.get('car_battery')!;
  const baseModel = structuredClone(base.models.get(baseVehItem.model!)!);
  const drops = structuredClone(baseVehItem.vehicle!.drops!);
  const baseWholeBp = structuredClone(base.vehicleBlueprints.get('hatchback')!);
  const baseShellFitting = baseWholeBp.fittings.find((f) => f.supportedBy.length === 0)!;
  const baseShellItem = structuredClone(base.items.get(baseShellFitting.part)!);
  const clonedHatchbackFittings = baseWholeBp.fittings.map((f) => ({
    ...f,
    part: f.part === baseShellFitting.part ? 'fx_r6_shell_sinks' : f.part,
    ...(f.site === undefined
      ? {}
      : {
          site: {
            ...f.site,
            provider: f.site.provider === baseShellFitting.part ? 'fx_r6_shell_sinks' : f.site.provider,
          },
        }),
  }));
  const floorY = 40 * cell;
  const partModel = (id: string, max: [number, number, number]) => ({
    ...baseModel,
    id,
    motion: undefined,
    stowage: undefined,
    parts: {
      body: { massKg: 1, centreOfMass: [0, 0, 0], voxelGrain: cell, collision: [{ min: [0, 0, 0], max }] },
    },
  });
  const data = {
    vehicleMounts: [
      { id: 'fx_r5_am', name: 'R5 Addon Mount', capability: 'storage' },
      { id: 'fx_r6_m4a', name: 'R6 Site Zero Mount', capability: 'storage' },
      { id: 'fx_r6_m4b', name: 'R6 Site High Mount', capability: 'storage' },
      { id: 'fx_r6_m4c', name: 'R6 Shell Unsup Mount', capability: 'storage' },
      { id: 'fx_r6_am5', name: 'R6 No-Svc Addon Mount', capability: 'storage' },
      { id: 'fx_r8_m_floor', name: 'R8 Floor Mount', capability: 'structure' },
    ],
    models: [
      partModel('fx_r5_floor_m', [4 * cell, cell, 3 * cell]),
      partModel('fx_r5_block_m', [4 * cell, 2 * cell, 3 * cell]),
      partModel('fx_r5_addon_m', [cell, cell, cell]),
    ],
    items: [
      {
        ...baseShellItem,
        id: 'fx_r6_shell_sinks',
        name: 'R6 Sink Shell',
        vehicle: {
          ...baseShellItem.vehicle!,
          sites: { ...baseShellItem.vehicle?.sites, fxr6sinks: { a: 'Shell Bay A' } },
        },
      },
      {
        id: 'fx_r5_floor',
        name: 'R5 Floor',
        category: 'misc',
        size: [2, 2],
        workInProgress: false,
        model: 'fx_r5_floor_m',
        vehicle: {
          capabilities: ['load_floor', 'structure'],
          obstruction: NO_OBSTRUCTION,
          drops,
          sites: { bay: { a: 'Bay A', b: 'Bay B', c: 'Bay C' } },
        },
      },
      {
        id: 'fx_r5_blocker',
        name: 'R5 Blocker',
        category: 'misc',
        size: [2, 2],
        workInProgress: false,
        model: 'fx_r5_block_m',
        vehicle: { capabilities: ['structure'], obstruction: NO_OBSTRUCTION, drops },
      },
      {
        id: 'fx_r5_addon',
        name: 'R5 Addon',
        category: 'misc',
        size: [1, 1],
        workInProgress: false,
        model: 'fx_r5_addon_m',
        vehicle: {
          mount: 'fx_r5_am',
          capabilities: ['storage'],
          obstruction: NO_OBSTRUCTION,
          drops,
          service: { mount: 'fx_r5_am', qualities: {}, timeGameMinutes: gameMinutes(1) },
          addon: { requires: 'load_floor' },
        },
      },
      {
        id: 'fx_r6_spare_extra_q',
        name: 'Alpha Spare',
        category: 'misc',
        size: [1, 1],
        workInProgress: false,
        model: 'fx_r5_addon_m',
        vehicle: {
          mount: 'fx_r6_m4a',
          capabilities: ['storage'],
          obstruction: NO_OBSTRUCTION,
          drops,
          service: { mount: 'fx_r6_m4a', qualities: { fxr6unavailq: 1 }, timeGameMinutes: gameMinutes(1) },
        },
      },
      {
        id: 'fx_r6_spare_low_lvl',
        name: 'Beta Spare',
        category: 'misc',
        size: [1, 1],
        workInProgress: false,
        model: 'fx_r5_addon_m',
        vehicle: {
          mount: 'fx_r6_m4b',
          capabilities: ['storage'],
          obstruction: NO_OBSTRUCTION,
          drops,
          service: { mount: 'fx_r6_m4b', qualities: { fxr6siteq: 1 }, timeGameMinutes: gameMinutes(1) },
        },
      },
      {
        id: 'fx_r6_tool_lvl1',
        name: 'Alpha Key',
        category: 'tool',
        weight: 50,
        size: [1, 1],
        workInProgress: false,
        tool: { qualities: { fxr6siteq: 1 } },
      },
      {
        id: 'fx_r6_tool_lvl2',
        name: 'Beta Key',
        category: 'tool',
        weight: 50,
        size: [1, 1],
        workInProgress: false,
        tool: { qualities: { fxr6siteq: 2 } },
      },
      {
        id: 'fx_r6_nosvc_addon',
        name: 'Gamma Pod',
        category: 'misc',
        size: [1, 1],
        workInProgress: false,
        model: 'fx_r5_addon_m',
        vehicle: {
          mount: 'fx_r6_am5',
          capabilities: ['storage'],
          obstruction: NO_OBSTRUCTION,
          drops,
          addon: { requires: 'load_floor' },
        },
      },
      {
        id: 'fx_r6_shell_orig',
        name: 'Delta Box',
        category: 'misc',
        size: [1, 1],
        workInProgress: false,
        model: 'fx_r5_addon_m',
        vehicle: {
          mount: 'fx_r6_m4c',
          capabilities: ['storage'],
          obstruction: NO_OBSTRUCTION,
          drops,
        },
      },
      {
        id: 'fx_r6_addon_unsup',
        name: 'Epsilon Addon',
        category: 'misc',
        size: [1, 1],
        workInProgress: false,
        model: 'fx_r5_addon_m',
        vehicle: {
          mount: 'fx_r6_m4c',
          capabilities: ['storage'],
          obstruction: NO_OBSTRUCTION,
          drops,
          service: { mount: 'fx_r6_m4c', qualities: { fxr6unavailq: 1 }, timeGameMinutes: gameMinutes(1) },
          addon: { requires: 'load_floor' },
        },
      },
      {
        id: 'fx_r8_svc_floor',
        name: 'Serviceable Floor',
        category: 'misc',
        size: [2, 2],
        workInProgress: false,
        model: 'fx_r5_floor_m',
        vehicle: {
          mount: 'fx_r8_m_floor',
          capabilities: ['load_floor', 'structure'],
          obstruction: NO_OBSTRUCTION,
          drops,
          service: { mount: 'fx_r8_m_floor', qualities: {}, timeGameMinutes: 1 },
        },
      },
      {
        id: 'fx_r8_nonfloor_alt',
        name: 'Non-Floor Strut',
        category: 'misc',
        size: [2, 2],
        workInProgress: false,
        model: 'fx_r5_floor_m',
        vehicle: {
          mount: 'fx_r8_m_floor',
          capabilities: ['structure'],
          obstruction: NO_OBSTRUCTION,
          drops,
          service: { mount: 'fx_r8_m_floor', qualities: {}, timeGameMinutes: 1 },
        },
      },
    ],
    vehicleBlueprints: [
      {
        id: 'fx_r5_solo_floor_bp',
        name: 'First-Fitting Floor',
        fittings: [
          { id: 'floor', part: 'fx_r5_floor', at: [0, floorY, 0], supportedBy: [baseShellFitting.id] },
          ...clonedHatchbackFittings,
        ],
      },
      {
        id: 'fx_r5_blocked_floor_bp',
        name: 'First-Fitting Blocker',
        fittings: [
          { id: 'blocker', part: 'fx_r5_blocker', at: [0, floorY + cell, 0], supportedBy: ['floor'] },
          { id: 'floor', part: 'fx_r5_floor', at: [0, floorY, 0], supportedBy: [baseShellFitting.id] },
          ...clonedHatchbackFittings,
        ],
      },
      {
        id: 'fx_r6_site_auth_bp',
        name: 'Site Service Precedence Car',
        fittings: [
          ...clonedHatchbackFittings,
          { id: 'floor', part: 'fx_r5_floor', at: [0, floorY, 0], supportedBy: [baseShellFitting.id] },
          {
            id: 'slot_zero',
            part: 'fx_r6_spare_extra_q',
            at: [0, floorY + cell, 0],
            supportedBy: ['floor'],
            site: { provider: 'fx_r5_floor', key: 'bay', position: 'a' },
            service: { mount: 'fx_r6_m4a', qualities: {}, timeGameMinutes: gameMinutes(1) },
          },
          {
            id: 'slot_high',
            part: 'fx_r6_spare_low_lvl',
            at: [cell, floorY + cell, 0],
            supportedBy: ['floor'],
            site: { provider: 'fx_r5_floor', key: 'bay', position: 'b' },
            service: { mount: 'fx_r6_m4b', qualities: { fxr6siteq: 2 }, timeGameMinutes: gameMinutes(1) },
          },
          {
            id: 'slot_nosvc',
            part: 'fx_r6_nosvc_addon',
            at: [2 * cell, floorY + cell, 0],
            supportedBy: ['floor'],
            site: { provider: 'fx_r5_floor', key: 'bay', position: 'c' },
            service: { mount: 'fx_r6_am5', qualities: {}, timeGameMinutes: gameMinutes(1) },
          },
          {
            id: 'slot_shell_nosup',
            part: 'fx_r6_shell_orig',
            at: [6 * cell, floorY + cell, 0],
            supportedBy: [baseShellFitting.id],
            site: { provider: 'fx_r6_shell_sinks', key: 'fxr6sinks', position: 'a' },
            service: { mount: 'fx_r6_m4c', qualities: {}, timeGameMinutes: gameMinutes(1) },
          },
        ],
      },
      {
        id: 'fx_r8_mixed_sup_bp',
        name: 'Mixed Retained and Restored Support Car',
        fittings: [
          ...clonedHatchbackFittings,
          { id: 'floor', part: 'fx_r5_floor', at: [0, floorY, 0], supportedBy: [baseShellFitting.id] },
          {
            id: 'f2',
            part: 'fx_r8_svc_floor',
            at: [5 * cell, floorY, 0],
            supportedBy: [baseShellFitting.id],
            site: { provider: 'fx_r6_shell_sinks', key: 'fxr6sinks', position: 'a' },
            service: { mount: 'fx_r8_m_floor', qualities: {}, timeGameMinutes: 1 },
          },
          {
            id: 'slot_mixed',
            part: 'fx_r6_nosvc_addon',
            at: [0, floorY + cell, 0],
            supportedBy: ['floor', 'f2'],
            site: { provider: 'fx_r5_floor', key: 'bay', position: 'a' },
            service: { mount: 'fx_r6_am5', qualities: {}, timeGameMinutes: 1 },
          },
        ],
      },
    ],
  };
  return {
    built: buildRegistry([...baseSources, { source: 'fx-vehicle-sinks.json', data }], { parsed: SHARED_PARSED }),
    cell,
    floorY,
    shellId: baseShellFitting.id,
  };
};

let cachedVehicleSinkOverlay: ReturnType<typeof buildVehicleSinkOverlay> | undefined;
const getVehicleSinkOverlay = () => {
  cachedVehicleSinkOverlay ??= buildVehicleSinkOverlay(baseRegistry());
  return cachedVehicleSinkOverlay;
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
    expect(closure.getInternalError()).toBeUndefined();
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
    expect(soloClosure.getInternalError()).toBeUndefined();
    expect(soloClosure.admittedOps.has('liquidPourLoose:fx_src_jar13:fx_xfer_liq13')).toBe(false);
    const soloLints = checkSourceSinkLints(reg, { bounds: soloBounds, closure: soloClosure });
    expect(soloLints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(soloLints.map((i) => i.path)).toContain('items:fx_src_jar13');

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
    expect(npClosure.getInternalError()).toBeUndefined();
    const npLints = checkSourceSinkLints(reg, { bounds: npBounds, closure: npClosure });
    expect(npLints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    const npLintPaths = npLints.map((i) => i.path);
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
        yields: [{ item: 'fx_scrap_r4', count: 2, fractions: [0.5, 1], rounding: 'floor' }],
        liquidRecovery: { fractions: [0.5, 1], rounding: 'floor' },
      },
    });
    expect(safeParse(ItemSchema, reg.items.get('fx_donor_r4')).success).toBe(true);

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
    reg.vehicleMounts.set('fx_pm_p4', { id: 'fx_pm_p4', name: 'P4 Panel Mount', capability: 'load_floor' });
    reg.vehicleMounts.set('fx_am_p4', { id: 'fx_am_p4', name: 'P4 Addon Mount', capability: 'storage' });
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
        mount: 'fx_am_p4',
        capabilities: ['storage'],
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

  it('finds a use for a set of tie-downs wherever one cell of floor is left beside the factory space', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    // The fixture's own builds alone, so no other build's factory space has a say.
    reg.vehicleBlueprints.clear();
    const cell = claimed(reg.inventory, 'player')!.cellMetres;
    const baseModel = structuredClone(reg.models.get(reg.items.get('car_battery')!.model!)!);
    reg.models.set('fx_floor_m', {
      ...baseModel,
      id: 'fx_floor_m',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [0, 0, 0],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [4 * cell, cell, 3 * cell] }],
        },
      },
    });
    addItem(reg, 'fx_floor', {
      model: 'fx_floor_m',
      vehicle: { capabilities: ['load_floor'], obstruction: NO_OBSTRUCTION },
    });
    const floor = { id: 'floor', part: 'fx_floor', at: [0, 0, 0] as [number, number, number], supportedBy: [] };
    const factorySpace = {
      id: 'factory_space',
      part: 'cargo_space',
      at: [1.5 * cell, cell, 1.5 * cell] as [number, number, number],
      supportedBy: ['floor'],
      cargo: [3, 2, 3] as [number, number, number],
    };
    reg.vehicleBlueprints.set('fx_bp_strip', { id: 'fx_bp_strip', name: 'Strip', fittings: [floor, factorySpace] });
    reg.vehicleBlueprints.set('fx_bp_floorless', {
      id: 'fx_bp_floorless',
      name: 'Floorless',
      fittings: [{ ...floor, part: 'car_battery' }],
    });
    const orphaned = (blueprint: string): boolean => {
      const bounds = createWorldBounds();
      addVehicleToBounds(bounds, { blueprint }, 1);
      addItemToBounds(bounds, { type: 'cargo_space', count: 1, origin: 'test' });
      const closure = computeClosure(buildWorldClosureInput({ registry: reg, bounds }));
      expect(closure.getInternalError()).toBeUndefined();
      const lints = checkSourceSinkLints(reg, { bounds, closure });
      expect(lints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
      return lints.some((i) => i.path === 'items:cargo_space');
    };

    expect(orphaned('fx_bp_strip')).toBe(false);
    expect(orphaned('fx_bp_floorless')).toBe(true);
  });

  it('uses attained vessel fill provenance rather than factory initialContents defaults for Contract D (R5 Finding 2)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const sampleLiq = structuredClone(reg.liquids.values().next().value!);
    reg.liquids.set('fx_ovr_liq', { ...sampleLiq, id: 'fx_ovr_liq', name: 'Override Liquid' });
    addItem(reg, 'fx_ovr_food', { food: { calories: 100, water: 0, consumeSimSeconds: simSeconds(1) } });
    addItem(reg, 'fx_ovr_vessel_a', {
      vessel: {
        capacityMicrolitres: 1000,
        accepts: ['fx_ovr_liq'],
        initialContents: { kind: 'filled', liquid: 'fx_ovr_liq', volumeMicrolitres: 500 },
      },
    });
    addItem(reg, 'fx_ovr_vessel_b', {
      vessel: {
        capacityMicrolitres: 1000,
        accepts: ['fx_ovr_liq'],
        initialContents: { kind: 'filled', liquid: 'fx_ovr_liq', volumeMicrolitres: 500 },
      },
    });
    for (const id of ['fx_ovr_vessel_a', 'fx_ovr_vessel_b']) {
      expect(safeParse(ItemSchema, reg.items.get(id)).success).toBe(true);
    }
    addRecipe(reg, 'fx_ovr_drink', {
      result: { item: 'fx_ovr_food', count: 1 },
      components: [[{ liquid: 'fx_ovr_liq', volumeMicrolitres: 500 }]],
    });
    const sampleStart = structuredClone(reg.starts.values().next().value!);

    const runWithFillA = (fillA: number | undefined) => {
      const bounds = createWorldBounds();
      addStartKitBounds({ registry: reg }, bounds, {
        ...sampleStart,
        id: 'fx_ovr_start',
        kit: [
          {
            id: 'a',
            item: 'fx_ovr_vessel_a',
            ...(fillA === undefined ? {} : { fill: fillA }),
            destination: { kind: 'pile', pos: [0, 0, 0] },
          },
          { id: 'b', item: 'fx_ovr_vessel_b', destination: { kind: 'pile', pos: [0, 0, 0] } },
        ],
      });
      const closure = computeClosure(
        buildWorldClosureInput({
          registry: reg,
          bounds,
          startingKnownRecipes: new Set(['fx_ovr_drink']),
        }),
      );
      const lints = checkSourceSinkLints(reg, { bounds, closure });
      return { closure, lints };
    };

    // Empty override on A: B supplies the recipe liquid, while empty A cannot participate and remains orphan.
    const emptyA = runWithFillA(0);
    expect(emptyA.closure.getInternalError()).toBeUndefined();
    expect(emptyA.closure.admittedRecipes.has('fx_ovr_drink')).toBe(true);
    expect(emptyA.lints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(emptyA.lints.find((i) => i.path === 'items:fx_ovr_vessel_b')).toBeUndefined();
    expect(emptyA.lints.map((i) => i.path)).toContain('items:fx_ovr_vessel_a');

    // Control: without empty override, A is attained filled and credited alongside B.
    const filledA = runWithFillA(undefined);
    expect(filledA.closure.getInternalError()).toBeUndefined();
    expect(filledA.lints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(filledA.lints.find((i) => i.path === 'items:fx_ovr_vessel_a')).toBeUndefined();
    expect(filledA.lints.find((i) => i.path === 'items:fx_ovr_vessel_b')).toBeUndefined();
  });

  it('does not conflate factory-filled solid outputs with recovered embedded liquids on liquidRecover (R5 Finding 3)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const sampleLiq = structuredClone(reg.liquids.values().next().value!);
    reg.liquids.set('fx_cool_r5', { ...sampleLiq, id: 'fx_cool_r5', name: 'Coolant R5' });
    reg.liquids.set('fx_h2o_r5', { ...sampleLiq, id: 'fx_h2o_r5', name: 'Water R5' });
    addItem(reg, 'fx_sealed_h2o_r5', {
      vessel: {
        capacityMicrolitres: 500,
        accepts: ['fx_h2o_r5'],
        initialContents: { kind: 'filled', liquid: 'fx_h2o_r5', volumeMicrolitres: 500 },
      },
    });
    addItem(reg, 'fx_mixed_donor_r5', {
      disassembly: {
        skill: 'crafting',
        timeGameMinutes: gameMinutes(1),
        qualities: {},
        yields: [{ item: 'fx_sealed_h2o_r5', count: 2, fractions: [0.5, 1], rounding: 'floor' }],
        liquidRecovery: { fractions: [0.5, 1], rounding: 'floor' },
      },
    });
    addItem(reg, 'fx_cool_rx_r5', {
      vessel: { capacityMicrolitres: 1000, accepts: ['fx_cool_r5'], initialContents: { kind: 'empty' } },
    });
    addItem(reg, 'fx_h2o_rx_r5', {
      vessel: { capacityMicrolitres: 1000, accepts: ['fx_h2o_r5'], initialContents: { kind: 'empty' } },
    });
    addItem(reg, 'fx_h2o_pour_rx_r5', {
      vessel: {
        capacityMicrolitres: 1000,
        accepts: ['fx_h2o_r5'],
        pour: { incrementMicrolitres: 100, microlitresPerSimSecond: 100 },
        initialContents: { kind: 'empty' },
      },
    });
    for (const id of ['fx_sealed_h2o_r5', 'fx_mixed_donor_r5', 'fx_cool_rx_r5', 'fx_h2o_rx_r5', 'fx_h2o_pour_rx_r5']) {
      expect(safeParse(ItemSchema, reg.items.get(id)).success).toBe(true);
    }

    const bounds = createWorldBounds();
    addItemToBounds(bounds, { type: 'fx_mixed_donor_r5', count: 1, origin: 'test' });
    bounds.embeddedLiquids.set('fx_mixed_donor_r5', [{ liquid: 'fx_cool_r5', volumeMicrolitres: 500 }]);
    addItemToBounds(bounds, { type: 'fx_cool_rx_r5', count: 1, origin: 'test' });
    addItemToBounds(bounds, { type: 'fx_h2o_rx_r5', count: 1, origin: 'test' });
    addItemToBounds(bounds, { type: 'fx_h2o_pour_rx_r5', count: 1, origin: 'test' });

    const closure = computeClosure(buildWorldClosureInput({ registry: reg, bounds }));
    expect(closure.getInternalError()).toBeUndefined();
    expect(closure.admittedOps.has('liquidRecover:disassembly:fx_mixed_donor_r5')).toBe(true);
    expect(closure.readView.transferableLiquids.has('fx_h2o_r5')).toBe(false);
    const lints = checkSourceSinkLints(reg, { bounds, closure });
    expect(lints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(lints.find((i) => i.path === 'items:fx_cool_rx_r5')).toBeUndefined();
    expect(lints.map((i) => i.path)).toContain('items:fx_h2o_rx_r5');
    expect(lints.map((i) => i.path)).toContain('items:fx_h2o_pour_rx_r5');
  });

  it('credits eligible handheld bonus tools on disassembly and salvage liquid recovery while preserving self-exclusion and mode separation (R5 Finding 4)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const sampleLiq = structuredClone(reg.liquids.values().next().value!);
    reg.liquids.set('fx_bonus_liq', { ...sampleLiq, id: 'fx_bonus_liq', name: 'Bonus Liquid' });
    addItem(reg, 'fx_bonus_scrap');
    addItem(reg, 'fx_bonus_rx', {
      vessel: { capacityMicrolitres: 1000, accepts: ['fx_bonus_liq'], initialContents: { kind: 'empty' } },
    });
    addItem(reg, 'fx_dis_liq_tool', { tool: { qualities: { fxdisliqq: 1 } } });
    addItem(reg, 'fx_dis_solid_tool', { tool: { qualities: { fxdissolidq: 1 } } });
    addItem(reg, 'fx_sal_liq_tool', { tool: { qualities: { fxsalliqq: 1 } } });
    addItem(reg, 'fx_gate_tool', { tool: { qualities: { fxdisgateq: 1 } } });
    addItem(reg, 'fx_bonus_donor', {
      disassembly: {
        skill: 'crafting',
        timeGameMinutes: gameMinutes(1),
        qualities: { fxdisgateq: 1 },
        yields: [
          {
            item: 'fx_bonus_scrap',
            count: 2,
            fractions: [0.5, 1],
            rounding: 'floor',
            toolModifier: { quality: 'fxdissolidq', bonusByLevel: [0.5] },
          },
        ],
        liquidRecovery: {
          fractions: [0.5, 1],
          rounding: 'floor',
          toolModifier: { quality: 'fxdisliqq', bonusByLevel: [0.5] },
        },
      },
      salvage: [{ item: 'fx_bonus_scrap', count: 1 }],
      salvageTimeGameMinutes: gameMinutes(1),
      salvageLiquidRecovery: {
        skill: 'crafting',
        fractions: [0.5, 1],
        rounding: 'floor',
        toolModifier: { quality: 'fxsalliqq', bonusByLevel: [0.5] },
      },
    });
    addItem(reg, 'fx_self_donor', {
      tool: { qualities: { fxselfliqq: 1 } },
      salvage: [{ item: 'fx_bonus_scrap', count: 1 }],
      salvageTimeGameMinutes: gameMinutes(1),
      salvageLiquidRecovery: {
        skill: 'crafting',
        fractions: [0.5, 1],
        rounding: 'floor',
        toolModifier: { quality: 'fxselfliqq', bonusByLevel: [0.5] },
      },
    });
    for (const id of [
      'fx_bonus_donor',
      'fx_self_donor',
      'fx_dis_liq_tool',
      'fx_dis_solid_tool',
      'fx_sal_liq_tool',
      'fx_gate_tool',
    ]) {
      expect(safeParse(ItemSchema, reg.items.get(id)).issues ?? []).toEqual([]);
    }

    // 1. Without gate tool: only liquidRecover:salvage admits -> fx_sal_liq_tool is credited, while disassembly tools stay orphans!
    const salvageBounds = createWorldBounds();
    addItemToBounds(salvageBounds, { type: 'fx_bonus_donor', count: 1, origin: 'test' });
    salvageBounds.embeddedLiquids.set('fx_bonus_donor', [{ liquid: 'fx_bonus_liq', volumeMicrolitres: 500 }]);
    addItemToBounds(salvageBounds, { type: 'fx_bonus_rx', count: 1, origin: 'test' });
    addItemToBounds(salvageBounds, { type: 'fx_dis_liq_tool', count: 1, origin: 'test' });
    addItemToBounds(salvageBounds, { type: 'fx_dis_solid_tool', count: 1, origin: 'test' });
    addItemToBounds(salvageBounds, { type: 'fx_sal_liq_tool', count: 1, origin: 'test' });
    const salvageClosure = computeClosure(buildWorldClosureInput({ registry: reg, bounds: salvageBounds }));
    expect(salvageClosure.getInternalError()).toBeUndefined();
    expect(salvageClosure.admittedOps.has('liquidRecover:salvage:fx_bonus_donor')).toBe(true);
    expect(salvageClosure.admittedOps.has('liquidRecover:disassembly:fx_bonus_donor')).toBe(false);
    const salvageLints = checkSourceSinkLints(reg, { bounds: salvageBounds, closure: salvageClosure });
    expect(salvageLints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(salvageLints.find((i) => i.path === 'items:fx_sal_liq_tool')).toBeUndefined();
    expect(salvageLints.map((i) => i.path)).toContain('items:fx_dis_liq_tool');
    expect(salvageLints.map((i) => i.path)).toContain('items:fx_dis_solid_tool');

    // 2. Adding gate tool admits liquidRecover:disassembly -> fx_dis_liq_tool and fx_dis_solid_tool are credited!
    addItemToBounds(salvageBounds, { type: 'fx_gate_tool', count: 1, origin: 'test' });
    const disClosure = computeClosure(buildWorldClosureInput({ registry: reg, bounds: salvageBounds }));
    expect(disClosure.getInternalError()).toBeUndefined();
    expect(disClosure.admittedOps.has('liquidRecover:disassembly:fx_bonus_donor')).toBe(true);
    const disLints = checkSourceSinkLints(reg, { bounds: salvageBounds, closure: disClosure });
    expect(disLints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(disLints.find((i) => i.path === 'items:fx_dis_liq_tool')).toBeUndefined();
    expect(disLints.find((i) => i.path === 'items:fx_dis_solid_tool')).toBeUndefined();

    // 3. Self-exclusion control: sole copy of fx_self_donor cannot supply its own salvageLiquidRecovery bonus.
    const selfBounds = createWorldBounds();
    addItemToBounds(selfBounds, { type: 'fx_self_donor', count: 1, origin: 'test' });
    selfBounds.embeddedLiquids.set('fx_self_donor', [{ liquid: 'fx_bonus_liq', volumeMicrolitres: 500 }]);
    addItemToBounds(selfBounds, { type: 'fx_bonus_rx', count: 1, origin: 'test' });
    const selfClosure = computeClosure(buildWorldClosureInput({ registry: reg, bounds: selfBounds }));
    expect(selfClosure.getInternalError()).toBeUndefined();
    const recOp = selfClosure.admittedOps.get('liquidRecover:salvage:fx_self_donor');
    expect(recOp?.mints.find((m) => m.recovered && m.stock.dim === 'liquid')?.amount).toEqual({ num: 250n, den: 1n });
  });

  it('allocates disjoint stub UIDs for vehicle addon placement checks on merged-content-valid fixtures (R5 Finding 5, R6 Finding 7)', () => {
    const { built } = getVehicleSinkOverlay();
    expect(built.issues).toEqual([]);
    const reg = built.registry;
    expect(
      parkedVehicleIssues(reg, [
        { blueprint: 'fx_r5_solo_floor_bp', placementKey: 'pk5a' },
        { blueprint: 'fx_r5_blocked_floor_bp', placementKey: 'pk5b' },
      ]),
    ).toEqual([]);

    // Positive control: first-fitting-only load_floor is NOT dropped by UID collision -> addon is credited.
    const soloBounds = createWorldBounds();
    addVehicleToBounds(soloBounds, { blueprint: 'fx_r5_solo_floor_bp' }, 1);
    addItemToBounds(soloBounds, { type: 'fx_r5_addon', count: 1, origin: 'test' });
    const soloClosure = computeClosure(
      buildWorldClosureInput({ registry: reg, bounds: soloBounds, recipeIds: new Set() }),
    );
    expect(soloClosure.getInternalError()).toBeUndefined();
    const soloLints = checkSourceSinkLints(reg, { bounds: soloBounds, closure: soloClosure });
    expect(soloLints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(soloLints.find((i) => i.path === 'items:fx_r5_addon')).toBeUndefined();

    // Negative control: first-fitting blocker is NOT dropped by UID collision -> zero clearance -> addon stays orphan.
    const blockedBounds = createWorldBounds();
    addVehicleToBounds(blockedBounds, { blueprint: 'fx_r5_blocked_floor_bp' }, 1);
    addItemToBounds(blockedBounds, { type: 'fx_r5_addon', count: 1, origin: 'test' });
    const blockedClosure = computeClosure(
      buildWorldClosureInput({ registry: reg, bounds: blockedBounds, recipeIds: new Set() }),
    );
    expect(blockedClosure.getInternalError()).toBeUndefined();
    const blockedLints = checkSourceSinkLints(reg, { bounds: blockedBounds, closure: blockedClosure });
    expect(blockedLints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(blockedLints.map((i) => i.path)).toContain('items:fx_r5_addon');
  });

  it('uses authored site service authority over part service in vehicle mount sinks (R6 Finding 4, R7 Delta 4)', () => {
    const { built, cell, floorY, shellId } = getVehicleSinkOverlay();
    expect(built.issues).toEqual([]);
    const reg = built.registry;
    expect(
      parkedVehicleIssues(reg, [
        {
          blueprint: 'fx_r6_site_auth_bp',
          placementKey: 'pk4',
          removed: ['slot_zero', 'slot_high', 'slot_nosvc', 'slot_shell_nosup'],
        },
      ]),
    ).toEqual([]);

    // Runtime verification: site service overrides part service for extra quality and higher level,
    // while incompatible add-on support (shell lacks load_floor) is still refused.
    const inv = new Inventory(reg);
    const vehId = inv.registerVehicle(
      { blueprint: 'fx_r6_site_auth_bp', placementKey: 'pk4', origin: [0, 0, 0], facing: 'n' },
      ['slot_zero', 'slot_high', 'slot_shell_nosup'],
    );
    const spareZero = inv.create('fx_r6_spare_extra_q');
    inv.add(spareZero, { kind: 'pile', pos: [0, 0, 0] });
    const targetZero = {
      id: 'slot_zero',
      at: [0, floorY + cell, 0] as [number, number, number],
      supportedBy: ['floor'],
    };
    expect(inv.vehiclePlacementRefusal(vehId, targetZero, spareZero.uid)).toBeUndefined();
    expect(inv.vehicleAskedService(vehId, targetZero, spareZero.uid)?.qualities).toEqual({});

    const spareHigh = inv.create('fx_r6_spare_low_lvl');
    inv.add(spareHigh, { kind: 'pile', pos: [0, 0, 0] });
    const targetHigh = {
      id: 'slot_high',
      at: [cell, floorY + cell, 0] as [number, number, number],
      supportedBy: ['floor'],
    };
    expect(inv.vehiclePlacementRefusal(vehId, targetHigh, spareHigh.uid)).toBeUndefined();
    expect(inv.vehicleAskedService(vehId, targetHigh, spareHigh.uid)?.qualities).toEqual({ fxr6siteq: 2 });

    const unsupAddon = inv.create('fx_r6_addon_unsup');
    inv.add(unsupAddon, { kind: 'pile', pos: [0, 0, 0] });
    const targetShell = {
      id: 'slot_shell_nosup',
      at: [6 * cell, floorY + cell, 0] as [number, number, number],
      supportedBy: [shellId],
    };
    expect(inv.vehicleAskedService(vehId, targetShell, unsupAddon.uid)?.qualities).toEqual({});
    expect(inv.vehiclePlacementRefusal(vehId, targetShell, unsupAddon.uid)).toBeDefined();

    // 1. Overridden extra quality: site asks {}, item asks unavailable fxr6unavailq: 1 -> credited (not orphan).
    const extraQBounds = createWorldBounds();
    addVehicleToBounds(extraQBounds, { blueprint: 'fx_r6_site_auth_bp', removed: ['slot_zero'] }, 1);
    addItemToBounds(extraQBounds, { type: 'fx_r6_spare_extra_q', count: 1, origin: 'test' });
    const extraQClosure = computeClosure(
      buildWorldClosureInput({ registry: reg, bounds: extraQBounds, recipeIds: new Set() }),
    );
    expect(extraQClosure.getInternalError()).toBeUndefined();
    const extraQLints = checkSourceSinkLints(reg, { bounds: extraQBounds, closure: extraQClosure });
    expect(extraQLints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(extraQLints.find((i) => i.path === 'items:fx_r6_spare_extra_q')).toBeUndefined();

    // 2. Overridden lower level: site asks fxr6siteq: 2, item asks fxr6siteq: 1; level-1 tool is NOT enough.
    const lowToolBounds = createWorldBounds();
    addVehicleToBounds(lowToolBounds, { blueprint: 'fx_r6_site_auth_bp', removed: ['slot_high'] }, 1);
    addItemToBounds(lowToolBounds, { type: 'fx_r6_spare_low_lvl', count: 1, origin: 'test' });
    addItemToBounds(lowToolBounds, { type: 'fx_r6_tool_lvl1', count: 1, origin: 'test' });
    const lowToolClosure = computeClosure(
      buildWorldClosureInput({ registry: reg, bounds: lowToolBounds, recipeIds: new Set() }),
    );
    expect(lowToolClosure.getInternalError()).toBeUndefined();
    const lowToolLints = checkSourceSinkLints(reg, { bounds: lowToolBounds, closure: lowToolClosure });
    expect(lowToolLints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(lowToolLints.map((i) => i.path)).toContain('items:fx_r6_spare_low_lvl');

    // Positive control: level-2 tool meets site requirement -> spare AND tool are credited.
    const highToolBounds = createWorldBounds();
    addVehicleToBounds(highToolBounds, { blueprint: 'fx_r6_site_auth_bp', removed: ['slot_high'] }, 1);
    addItemToBounds(highToolBounds, { type: 'fx_r6_spare_low_lvl', count: 1, origin: 'test' });
    addItemToBounds(highToolBounds, { type: 'fx_r6_tool_lvl2', count: 1, origin: 'test' });
    const highToolClosure = computeClosure(
      buildWorldClosureInput({ registry: reg, bounds: highToolBounds, recipeIds: new Set() }),
    );
    expect(highToolClosure.getInternalError()).toBeUndefined();
    const highToolLints = checkSourceSinkLints(reg, { bounds: highToolBounds, closure: highToolClosure });
    expect(highToolLints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(highToolLints.find((i) => i.path === 'items:fx_r6_spare_low_lvl')).toBeUndefined();
    expect(highToolLints.find((i) => i.path === 'items:fx_r6_tool_lvl2')).toBeUndefined();

    // 3. Add-on support mismatch on site-service mount (R7 Delta 4): shell site lacks load_floor -> stays orphan.
    const unsupBounds = createWorldBounds();
    addVehicleToBounds(unsupBounds, { blueprint: 'fx_r6_site_auth_bp', removed: ['slot_shell_nosup'] }, 1);
    addItemToBounds(unsupBounds, { type: 'fx_r6_addon_unsup', count: 1, origin: 'test' });
    const unsupClosure = computeClosure(
      buildWorldClosureInput({ registry: reg, bounds: unsupBounds, recipeIds: new Set() }),
    );
    expect(unsupClosure.getInternalError()).toBeUndefined();
    const unsupLints = checkSourceSinkLints(reg, { bounds: unsupBounds, closure: unsupClosure });
    expect(unsupLints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(unsupLints.map((i) => i.path)).toContain('items:fx_r6_addon_unsup');
  });

  it('refuses free add-on sinks lacking item-level service while keeping authored-site mounts separate (R6 Finding 5)', () => {
    const { built, cell, floorY } = getVehicleSinkOverlay();
    expect(built.issues).toEqual([]);
    const reg = built.registry;

    // Runtime verification: free add-on placement without vehicle.service is refused despite open load_floor.
    const inv = new Inventory(reg);
    const vehId = inv.registerVehicle({
      blueprint: 'fx_r5_solo_floor_bp',
      placementKey: 'pk5',
      origin: [0, 0, 0],
      facing: 'n',
    });
    const freeItem = inv.create('fx_r6_nosvc_addon');
    inv.add(freeItem, { kind: 'pile', pos: [0, 0, 0] });
    expect(
      inv.vehiclePlacementRefusal(
        vehId,
        { id: 'free_addon_1', at: [0, floorY + cell, 0], supportedBy: ['floor'] },
        freeItem.uid,
      ),
    ).toBeDefined();

    // 1. Negative control: open load_floor with no authored site and no item-level vehicle.service -> stays orphan.
    const freeBounds = createWorldBounds();
    addVehicleToBounds(freeBounds, { blueprint: 'fx_r5_solo_floor_bp' }, 1);
    addItemToBounds(freeBounds, { type: 'fx_r6_nosvc_addon', count: 1, origin: 'test' });
    const freeClosure = computeClosure(
      buildWorldClosureInput({ registry: reg, bounds: freeBounds, recipeIds: new Set() }),
    );
    expect(freeClosure.getInternalError()).toBeUndefined();
    const freeLints = checkSourceSinkLints(reg, { bounds: freeBounds, closure: freeClosure });
    expect(freeLints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(freeLints.map((i) => i.path)).toContain('items:fx_r6_nosvc_addon');

    // 2. Positive control: authored service site matching mount still credits the same no-vehicle.service item.
    const siteBounds = createWorldBounds();
    addVehicleToBounds(siteBounds, { blueprint: 'fx_r6_site_auth_bp', removed: ['slot_nosvc'] }, 1);
    addItemToBounds(siteBounds, { type: 'fx_r6_nosvc_addon', count: 1, origin: 'test' });
    const siteClosure = computeClosure(
      buildWorldClosureInput({ registry: reg, bounds: siteBounds, recipeIds: new Set() }),
    );
    expect(siteClosure.getInternalError()).toBeUndefined();
    const siteLints = checkSourceSinkLints(reg, { bounds: siteBounds, closure: siteClosure });
    expect(siteLints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(siteLints.find((i) => i.path === 'items:fx_r6_nosvc_addon')).toBeUndefined();
  });

  it('credits add-on mounts with mixed retained and restored direct supports without requiring loose copies of retained parts (R8 Finding 1)', () => {
    const { built, cell, floorY, shellId } = getVehicleSinkOverlay();
    expect(built.issues).toEqual([]);
    const reg = built.registry;
    expect(
      parkedVehicleIssues(reg, [
        { blueprint: 'fx_r8_mixed_sup_bp', placementKey: 'pk8', removed: ['f2', 'slot_mixed'] },
      ]),
    ).toEqual([]);

    // Runtime verification: restoring only f2 with a load_floor part lets slot_mixed install cleanly
    // beside the already-installed nonremovable floor; a non-load_floor replacement for f2 refuses slot_mixed.
    const invPass = new Inventory(reg);
    const vehPass = invPass.registerVehicle(
      { blueprint: 'fx_r8_mixed_sup_bp', placementKey: 'pk8a', origin: [0, 0, 0], facing: 'n' },
      ['f2', 'slot_mixed'],
    );
    const f2Floor = invPass.create('fx_r8_svc_floor');
    const addonPass = invPass.create('fx_r6_nosvc_addon');
    invPass.add(f2Floor, { kind: 'pile', pos: [0, 0, 0] });
    invPass.add(addonPass, { kind: 'pile', pos: [0, 0, 0] });
    expect(
      invPass.vehicleTransfer({
        kind: 'install',
        vehicleId: vehPass,
        fittingId: 'f2',
        itemUid: f2Floor.uid,
        placement: { at: [5 * cell, floorY, 0], supportedBy: [shellId] },
      }),
    ).toBeUndefined();
    expect(
      invPass.vehicleTransfer({
        kind: 'install',
        vehicleId: vehPass,
        fittingId: 'slot_mixed',
        itemUid: addonPass.uid,
        placement: { at: [0, floorY + cell, 0], supportedBy: ['floor', 'f2'] },
      }),
    ).toBeUndefined();

    const invFail = new Inventory(reg);
    const vehFail = invFail.registerVehicle(
      { blueprint: 'fx_r8_mixed_sup_bp', placementKey: 'pk8b', origin: [0, 0, 0], facing: 'n' },
      ['f2', 'slot_mixed'],
    );
    const f2NonFloor = invFail.create('fx_r8_nonfloor_alt');
    const addonFail = invFail.create('fx_r6_nosvc_addon');
    invFail.add(f2NonFloor, { kind: 'pile', pos: [0, 0, 0] });
    invFail.add(addonFail, { kind: 'pile', pos: [0, 0, 0] });
    expect(
      invFail.vehicleTransfer({
        kind: 'install',
        vehicleId: vehFail,
        fittingId: 'f2',
        itemUid: f2NonFloor.uid,
        placement: { at: [5 * cell, floorY, 0], supportedBy: [shellId] },
      }),
    ).toBeUndefined();
    expect(
      invFail.vehiclePlacementRefusal(
        vehFail,
        { id: 'slot_mixed', at: [0, floorY + cell, 0], supportedBy: ['floor', 'f2'] },
        addonFail.uid,
      ),
    ).toBeDefined();

    const runWithReplacement = (replacementId?: string) => {
      const bounds = createWorldBounds();
      addVehicleToBounds(bounds, { blueprint: 'fx_r8_mixed_sup_bp', removed: ['f2', 'slot_mixed'] }, 1);
      addItemToBounds(bounds, { type: 'fx_r6_nosvc_addon', count: 1, origin: 'test' });
      if (replacementId) {
        addItemToBounds(bounds, { type: replacementId, count: 1, origin: 'test' });
      }
      const closure = computeClosure(buildWorldClosureInput({ registry: reg, bounds, recipeIds: new Set() }));
      const lints = checkSourceSinkLints(reg, { bounds, closure });
      return { closure, lints };
    };

    // 1. Missing f2 replacement: add-on stays orphan.
    const missing = runWithReplacement();
    expect(missing.closure.getInternalError()).toBeUndefined();
    expect(missing.lints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(missing.lints.map((i) => i.path)).toContain('items:fx_r6_nosvc_addon');

    // 2. Replacement for f2 lacks load_floor: add-on still stays orphan.
    const nonFloor = runWithReplacement('fx_r8_nonfloor_alt');
    expect(nonFloor.closure.getInternalError()).toBeUndefined();
    expect(nonFloor.lints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(nonFloor.lints.map((i) => i.path)).toContain('items:fx_r6_nosvc_addon');

    // 3. Replacement for f2 carries load_floor (without any loose copy of retained fx_r5_floor): add-on is credited.
    const credited = runWithReplacement('fx_r8_svc_floor');
    expect(credited.closure.getInternalError()).toBeUndefined();
    expect(credited.lints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(credited.lints.find((i) => i.path === 'items:fx_r6_nosvc_addon')).toBeUndefined();
  });

  it('credits compatible parts and fitted load floors on blueprint emptySites subject to service qualities', () => {
    const reg = baseRegistry();
    expect(reg.vehicleBlueprints.get('hoist')?.emptySites?.length ?? 0).toBeGreaterThan(0);

    // Negative control: without wrenching tool, mounting_plate cannot fit onto hoist emptySites -> stays orphan.
    const noToolBounds = createWorldBounds();
    addVehicleToBounds(noToolBounds, { blueprint: 'hoist' }, 1);
    addItemToBounds(noToolBounds, { type: 'mounting_plate', count: 1, origin: 'test' });
    const noToolClosure = computeClosure(
      buildWorldClosureInput({ registry: reg, bounds: noToolBounds, recipeIds: new Set() }),
    );
    expect(noToolClosure.getInternalError()).toBeUndefined();
    const noToolLints = checkSourceSinkLints(reg, { bounds: noToolBounds, closure: noToolClosure });
    expect(noToolLints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(noToolLints.map((i) => i.path)).toContain('items:mounting_plate');

    // Positive control: with wrenching tool, mounting_plate fits hoist emptySites and credits both plate and tool.
    const withToolBounds = createWorldBounds();
    addVehicleToBounds(withToolBounds, { blueprint: 'hoist' }, 1);
    addItemToBounds(withToolBounds, { type: 'mounting_plate', count: 1, origin: 'test' });
    addItemToBounds(withToolBounds, { type: 'wrench', count: 1, origin: 'test' });
    const withToolClosure = computeClosure(
      buildWorldClosureInput({ registry: reg, bounds: withToolBounds, recipeIds: new Set() }),
    );
    expect(withToolClosure.getInternalError()).toBeUndefined();
    const withToolLints = checkSourceSinkLints(reg, { bounds: withToolBounds, closure: withToolClosure });
    expect(withToolLints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(withToolLints.find((i) => i.path === 'items:mounting_plate')).toBeUndefined();
    expect(withToolLints.find((i) => i.path === 'items:wrench')).toBeUndefined();
  });
});
