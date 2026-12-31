import { buildRegistry, type FurnitureDef, type ItemDef, type RecipeDef, type Registry } from '@skelly/engine/content';
import { batteryEnergy } from '@skelly/engine/internal/core/consumable.ts';
import { parsedFiles } from '@skelly/engine/internal/core/content.ts';
import { ONE_RAT } from '@skelly/engine/internal/core/exactLinear.ts';
import { setInitialFill } from '@skelly/engine/internal/core/fill.ts';
import { partFailure } from '@skelly/engine/internal/core/housing.ts';
import { Inventory } from '@skelly/engine/internal/core/inventory.ts';
import { ItemFactory } from '@skelly/engine/internal/core/items.ts';
import { parkedVehicleIssues } from '@skelly/engine/internal/core/parkedVehicles.ts';
import {
  addItemToBounds,
  addPlacedToBounds,
  addVehicleToBounds,
  createWorldBounds,
} from '@skelly/engine/internal/core/reachability/bounds.ts';
import { computeClosure } from '@skelly/engine/internal/core/reachability/closure.ts';
import { itemStock, ZERO_INCLUSIVE } from '@skelly/engine/internal/core/reachability/contract.ts';
import { addStartKitBounds } from '@skelly/engine/internal/core/reachability/lootBounds.ts';
import { buildWorldClosureInput } from '@skelly/engine/internal/core/reachability/siteFold.ts';
import { checkSourceSinkLints } from '@skelly/engine/internal/core/reachability/sourceSinks.ts';
import { partNeedsLiftingGear } from '@skelly/engine/internal/core/reachability/staticIndex.ts';
import { extractVehicleSources } from '@skelly/engine/internal/core/reachability/vehicleSources.ts';
import { gameMinutes, gamePerHour, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { batteriesOf, startMicrojoules } from '@skelly/engine/internal/core/vehicleBattery.ts';
import { vehicleContentIssues, vehicleSitesIssues } from '@skelly/engine/internal/core/vehicleBlueprint.ts';
import { drawVehicleState } from '@skelly/engine/internal/core/vehicleState.ts';
import { BlockEntities } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { baseSources } from '../src/product/content.ts';
import { baseRegistry } from './baseRegistry.ts';

const SHARED_PARSED = parsedFiles();
const NO_OBSTRUCTION = { sight: false, light: 0, sound: false, combat: false } as const;
const POUR = { incrementMicrolitres: 100, microlitresPerSimSecond: 100 } as const;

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

const buildR6WreckAndChargeOverlay = (base: Registry) => {
  const exactRuntimeCond = 1 - (1 - 0.3);
  const baseVehItem = base.items.get('car_battery')!;
  const baseModel = structuredClone(base.models.get(baseVehItem.model!)!);
  const drops = structuredClone(baseVehItem.vehicle!.drops!);
  const baseFurn = structuredClone(base.furniture.values().next().value!);
  const recipeCat = base.recipeCategories.keys().next().value!;
  const baseWholeBp = structuredClone(base.vehicleBlueprints.get('hatchback')!);
  const baseShellFitting = baseWholeBp.fittings.find((f) => f.supportedBy.length === 0)!;
  const baseShellItem = structuredClone(base.items.get(baseShellFitting.part)!);
  const partBox = [{ min: [0, 0, 0] as [number, number, number], max: [0.3, 0.3, 0.3] as [number, number, number] }];
  const cleanFurn = {
    ...baseFurn,
    workstation: undefined,
    charger: undefined,
    door: undefined,
    window: undefined,
    container: undefined,
    stockAppearance: undefined,
    takeApart: undefined,
    power: undefined,
  };
  const data = {
    vehicleMounts: [
      { id: 'fx_r6_m_loss', name: 'R6 Loss Mount', capability: 'storage' },
      { id: 'fx_r6_m_spare', name: 'R6 Spare Mount', capability: 'storage' },
      { id: 'fx_r6_m_pack', name: 'R6 Pack Mount', capability: 'storage' },
    ],
    models: [
      {
        ...baseModel,
        id: 'fx_r6_part_m',
        motion: undefined,
        stowage: undefined,
        parts: { body: { massKg: 1, centreOfMass: [0, 0, 0], collision: partBox } },
      },
    ],
    items: [
      {
        ...baseShellItem,
        id: 'fx_r6_shell6',
        name: 'R6 Shell',
        vehicle: {
          ...baseShellItem.vehicle!,
          sites: { ...baseShellItem.vehicle?.sites, fxr6bay: { a: 'Bay A', b: 'Bay B' } },
        },
      },
      {
        id: 'fx_r6_loss3',
        name: 'R6 Loss',
        category: 'misc',
        size: [1, 1],
        workInProgress: false,
        model: 'fx_r6_part_m',
        vehicle: {
          mount: 'fx_r6_m_loss',
          group: 'fxr6grploss',
          capabilities: ['storage'],
          obstruction: NO_OBSTRUCTION,
          drops,
        },
      },
      {
        id: 'fx_r6_spare3',
        name: 'R6 Spare',
        category: 'misc',
        size: [1, 1],
        workInProgress: false,
        model: 'fx_r6_part_m',
        vehicle: { mount: 'fx_r6_m_spare', capabilities: ['storage'], obstruction: NO_OBSTRUCTION, drops },
      },
      {
        id: 'fx_r6_pack6',
        name: 'R6 Pack',
        category: 'misc',
        size: [1, 1],
        workInProgress: false,
        model: 'fx_r6_part_m',
        consumable: { capacity: 10, rechargeable: { microjoulesPerCharge: 1_000_000 } },
        vehicle: { mount: 'fx_r6_m_pack', capabilities: ['storage'], obstruction: NO_OBSTRUCTION, drops },
      },
      {
        id: 'fx_r6_drill6',
        name: 'R6 Drill',
        category: 'tool',
        weight: 500,
        size: [2, 1],
        workInProgress: false,
        tool: { qualities: { fxr6drillq: 1 } },
        consumableSlot: {
          accepts: ['fx_r6_pack6'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(12),
        },
      },
      {
        id: 'fx_r6_in36',
        name: 'R6 In',
        category: 'material',
        weight: 10,
        size: [1, 1],
        workInProgress: false,
      },
      {
        id: 'fx_r6_out36',
        name: 'R6 Out',
        category: 'material',
        weight: 10,
        size: [1, 1],
        workInProgress: false,
      },
    ],
    vehicleStates: [
      {
        id: 'fx_r6_state_cond3',
        severitySwing: 0,
        groups: { fxr6grploss: { gone: 1 } },
        mustTake: ['fxr6grploss'],
        condition: { mean: 0.3, spread: 0 },
        damaged: { share: 0, mean: 0.3, spread: 0 },
        fuel: { dry: 1, most: 0 },
        battery: { flat: 1, most: 0 },
        kit: 0,
      },
    ],
    vehicleBlueprints: [
      {
        id: 'fx_r6_bp3',
        name: 'R6 Condition Wreck',
        fittings: [
          ...baseWholeBp.fittings.map((f) => ({
            ...f,
            part: f.part === baseShellFitting.part ? 'fx_r6_shell6' : f.part,
            ...(f.site === undefined
              ? {}
              : {
                  site: {
                    ...f.site,
                    provider: f.site.provider === baseShellFitting.part ? 'fx_r6_shell6' : f.site.provider,
                  },
                }),
          })),
          {
            id: 'loss',
            part: 'fx_r6_loss3',
            at: [0, 10, 0],
            supportedBy: [baseShellFitting.id],
            site: { provider: 'fx_r6_shell6', key: 'fxr6bay', position: 'a' },
            service: { mount: 'fx_r6_m_loss', qualities: {}, timeGameMinutes: gameMinutes(1) },
          },
          {
            id: 'spare',
            part: 'fx_r6_spare3',
            at: [1, 10, 0],
            supportedBy: [baseShellFitting.id],
            site: { provider: 'fx_r6_shell6', key: 'fxr6bay', position: 'b' },
            service: { mount: 'fx_r6_m_spare', qualities: {}, timeGameMinutes: gameMinutes(1) },
          },
        ],
      },
      {
        id: 'fx_r6_bp6',
        name: 'R6 Non-Battery Rechargeable Car',
        fittings: [
          ...baseWholeBp.fittings.map((f) => ({
            ...f,
            part: f.part === baseShellFitting.part ? 'fx_r6_shell6' : f.part,
            ...(f.site === undefined
              ? {}
              : {
                  site: {
                    ...f.site,
                    provider: f.site.provider === baseShellFitting.part ? 'fx_r6_shell6' : f.site.provider,
                  },
                }),
          })),
          {
            id: 'loss',
            part: 'fx_r6_loss3',
            at: [0, 10, 0],
            supportedBy: [baseShellFitting.id],
            site: { provider: 'fx_r6_shell6', key: 'fxr6bay', position: 'a' },
            service: { mount: 'fx_r6_m_loss', qualities: {}, timeGameMinutes: gameMinutes(1) },
          },
          {
            id: 'pack',
            part: 'fx_r6_pack6',
            at: [1, 10, 0],
            supportedBy: [baseShellFitting.id],
            site: { provider: 'fx_r6_shell6', key: 'fxr6bay', position: 'b' },
            service: { mount: 'fx_r6_m_pack', qualities: {}, timeGameMinutes: gameMinutes(1) },
          },
        ],
      },
    ],
    partBlueprints: [
      {
        id: 'fx_r6_hbp3',
        slots: [
          {
            id: 'core',
            name: 'Core',
            accepts: ['fx_r6_spare3'],
            service: { timeGameMinutes: gameMinutes(1), skills: {}, qualities: {} },
          },
        ],
      },
    ],
    powerDevices: [
      { id: 'fx_r6_sup3', kind: 'inexhaustible', priority: 1, outputWatts: 500 },
      { id: 'fx_r6_load3', kind: 'consumer', priority: 1, demandWatts: 100 },
    ],
    furniture: [
      {
        ...cleanFurn,
        id: 'fx_r6_gen3_pass',
        name: 'R6 Gen Pass',
        takeApart: { parts: 'fx_r6_hbp3' },
        power: {
          device: 'fx_r6_sup3',
          fuelLitres: 0,
          enabled: true,
          requires: [{ slot: 'core', parts: ['fx_r6_spare3'], minimum: exactRuntimeCond, critical: true }],
        },
      },
      {
        ...cleanFurn,
        id: 'fx_r6_gen3_fail',
        name: 'R6 Gen Fail',
        takeApart: { parts: 'fx_r6_hbp3' },
        power: {
          device: 'fx_r6_sup3',
          fuelLitres: 0,
          enabled: true,
          requires: [{ slot: 'core', parts: ['fx_r6_spare3'], minimum: exactRuntimeCond + 1e-12, critical: true }],
        },
      },
      {
        ...cleanFurn,
        id: 'fx_r6_mach3',
        name: 'R6 Machine',
        workstation: { id: 'fx_r6_ws3', qualities: {}, workFactorBonus: 0 },
        power: { device: 'fx_r6_load3', fuelLitres: 0, enabled: true },
      },
    ],
    recipes: [
      {
        id: 'fx_r6_mach_recipe3',
        category: recipeCat,
        tags: [],
        searchTerms: [],
        result: { item: 'fx_r6_out36', count: 1 },
        timeGameMinutes: gameMinutes(5),
        skills: {},
        qualities: {},
        workstation: 'fx_r6_ws3',
        components: [[{ item: 'fx_r6_in36', count: 1 }]],
      },
      {
        id: 'fx_r6_drill_recipe6',
        category: recipeCat,
        tags: [],
        searchTerms: [],
        result: { item: 'fx_r6_out36', count: 1 },
        timeGameMinutes: gameMinutes(5),
        skills: {},
        qualities: { fxr6drillq: 1 },
        components: [[{ item: 'fx_r6_in36', count: 1 }]],
      },
    ],
  };
  return buildRegistry([...baseSources, { source: 'fx-r6-vehicles.json', data }], { parsed: SHARED_PARSED });
};

let cachedR6VehicleOverlay: ReturnType<typeof buildR6WreckAndChargeOverlay> | undefined;
const getR6VehicleOverlay = () => {
  cachedR6VehicleOverlay ??= buildR6WreckAndChargeOverlay(baseRegistry());
  return cachedR6VehicleOverlay;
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

const findHeavyVehiclePart = (reg: Registry): ItemDef => {
  for (const item of reg.items.values()) {
    if (partNeedsLiftingGear(reg, item.id)) {
      return item;
    }
  }
  throw new Error('Expected at least one vehicle part requiring lifting gear in baseRegistry');
};

describe('capability vehicles: cargo, covers, supports, grouped wreck losses, and lifting gear', () => {
  it('extracts stowed cargo when accessible and respects state.kit === 0', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_medkit');
    addItem(reg, 'fx_trunk', { vehicle: { capabilities: [], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_lid', {
      vehicle: {
        capabilities: [],
        obstruction: NO_OBSTRUCTION,
        opening: { handlingSimSeconds: simSeconds(1), verbs: { open: 'Open', close: 'Close' } },
      },
    });
    reg.vehicleBlueprints.set('fx_cargo_car', {
      id: 'fx_cargo_car',
      name: 'Cargo Car',
      fittings: [
        { id: 'lid', part: 'fx_lid', at: [0, 0, 0], supportedBy: [] },
        { id: 'trunk', part: 'fx_trunk', at: [0, 0, 0], supportedBy: [], behind: 'lid', stowed: { kit: 'fx_medkit' } },
      ],
    });
    reg.vehicleStates.set('fx_stripped_kit', {
      id: 'fx_stripped_kit',
      severitySwing: 0,
      groups: { body: { gone: 0 } },
      mustTake: ['body'],
      condition: { mean: 1, spread: 0 },
      damaged: { share: 0, mean: 0.5, spread: 0 },
      fuel: { dry: 1, most: 0 },
      battery: { flat: 1, most: 0 },
      kit: 0,
    });

    const bounds = createWorldBounds();
    addVehicleToBounds(bounds, { blueprint: 'fx_cargo_car' }, 1);
    const res = computeClosure(buildWorldClosureInput({ registry: reg, bounds }));
    expect(res.presentItems.has('fx_medkit')).toBe(true);

    const strippedBounds = createWorldBounds();
    addVehicleToBounds(strippedBounds, { blueprint: 'fx_cargo_car', state: 'fx_stripped_kit' }, 1);
    const strippedRes = computeClosure(buildWorldClosureInput({ registry: reg, bounds: strippedBounds }));
    expect(strippedRes.getInternalError()).toBeUndefined();
    expect(strippedRes.presentItems.has('fx_medkit')).toBe(false);
  });

  it('rejects part removal when grouped wreck losses force the target to fall with its blocker', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const heavySample = findHeavyVehiclePart(reg);
    addItem(reg, 'fx_target_part', {
      vehicle: { capabilities: [], group: 'gCoupled', obstruction: NO_OBSTRUCTION },
    });
    addItem(reg, 'fx_heavy_blocker', {
      model: heavySample.model,
      vehicle: {
        capabilities: heavySample.vehicle!.capabilities,
        group: 'gCoupled',
        obstruction: NO_OBSTRUCTION,
      },
    });
    addItem(reg, 'fx_independent_blocker', {
      model: heavySample.model,
      vehicle: {
        capabilities: heavySample.vehicle!.capabilities,
        group: 'gIndep',
        obstruction: NO_OBSTRUCTION,
      },
    });
    expect(partNeedsLiftingGear(reg, 'fx_heavy_blocker')).toBe(true);
    expect(partNeedsLiftingGear(reg, 'fx_independent_blocker')).toBe(true);

    addItem(reg, 'fx_decoy', {
      vehicle: { capabilities: [], group: 'gIndep', obstruction: NO_OBSTRUCTION },
    });
    // Coupled blueprint: heavy_blocker sits on target_part, and both belong to a `together: true` group.
    // Decoy satisfies `mustTake` independently so target_part is NOT `surelyGone`, yet heavy_blocker still
    // cannot be removed by wreck loss without taking target_part along with it!
    reg.vehicleBlueprints.set('fx_coupled_wreck', {
      id: 'fx_coupled_wreck',
      name: 'Coupled Wreck',
      fittings: [
        { id: 'decoy', part: 'fx_decoy', at: [0, 0, 0], supportedBy: [] },
        {
          id: 'target',
          part: 'fx_target_part',
          at: [0, 0, 0],
          supportedBy: [],
          service: { mount: 'fx_mount', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
        { id: 'blocker', part: 'fx_heavy_blocker', at: [0, 0, 0], supportedBy: ['target'] },
      ],
    });
    // Control blueprint: blocker is in an independent group that can be absent while target stays present.
    reg.vehicleBlueprints.set('fx_indep_wreck', {
      id: 'fx_indep_wreck',
      name: 'Independent Wreck',
      fittings: [
        {
          id: 'target',
          part: 'fx_target_part',
          at: [0, 0, 0],
          supportedBy: [],
          service: { mount: 'fx_mount', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
        { id: 'blocker', part: 'fx_independent_blocker', at: [0, 0, 0], supportedBy: ['target'] },
      ],
    });
    reg.vehicleStates.set('fx_wreck_state', {
      id: 'fx_wreck_state',
      severitySwing: 0,
      groups: {
        gCoupled: { gone: 0.5, together: true },
        gIndep: { gone: 0.5 },
      },
      mustTake: ['gCoupled', 'gIndep'],
      condition: { mean: 1, spread: 0 },
      damaged: { share: 0, mean: 0.5, spread: 0 },
      fuel: { dry: 1, most: 0 },
      battery: { flat: 1, most: 0 },
      kit: 1,
    });

    const coupledBounds = createWorldBounds();
    addVehicleToBounds(coupledBounds, { blueprint: 'fx_coupled_wreck', state: 'fx_wreck_state' }, 1);
    const coupledRes = computeClosure(buildWorldClosureInput({ registry: reg, bounds: coupledBounds }));
    expect(coupledRes.getInternalError()).toBeUndefined();
    expect(coupledRes.presentItems.has('fx_target_part')).toBe(false);

    const indepBounds = createWorldBounds();
    addVehicleToBounds(indepBounds, { blueprint: 'fx_indep_wreck', state: 'fx_wreck_state' }, 1);
    const indepRes = computeClosure(buildWorldClosureInput({ registry: reg, bounds: indepBounds }));
    expect(indepRes.presentItems.has('fx_target_part')).toBe(true);
  });

  it('refuses lifting-gear parts, enforces cover and support qualities, and multiplies repeated vehicles', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const heavySample = findHeavyVehiclePart(reg);
    addItem(reg, 'fx_wrench', { tool: { qualities: { fxUnbolt: 1 } } });
    addItem(reg, 'fx_heavy_engine', {
      model: heavySample.model,
      vehicle: {
        capabilities: heavySample.vehicle!.capabilities,
        obstruction: NO_OBSTRUCTION,
      },
    });
    expect(partNeedsLiftingGear(reg, 'fx_heavy_engine')).toBe(true);
    addItem(reg, 'fx_cover', {
      vehicle: {
        capabilities: [],
        obstruction: NO_OBSTRUCTION,
        service: { mount: 'fx_mount', qualities: { fxUnbolt: 1 }, timeGameMinutes: gameMinutes(2) },
      },
    });
    addItem(reg, 'fx_alternator', {
      vehicle: { capabilities: [], obstruction: NO_OBSTRUCTION },
    });
    addItem(reg, 'fx_fixed_trim', {
      vehicle: { capabilities: [], obstruction: NO_OBSTRUCTION },
    });
    reg.vehicleBlueprints.set('fx_service_car', {
      id: 'fx_service_car',
      name: 'Service Car',
      fittings: [
        {
          id: 'cover',
          part: 'fx_cover',
          at: [0, 0, 0],
          supportedBy: [],
          service: { mount: 'fx_mount', qualities: { fxUnbolt: 1 }, timeGameMinutes: gameMinutes(2) },
        },
        {
          id: 'alt',
          part: 'fx_alternator',
          at: [0, 0, 0],
          supportedBy: [],
          behind: 'cover',
          service: { mount: 'fx_mount', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
        {
          id: 'heavy',
          part: 'fx_heavy_engine',
          at: [0, 0, 0],
          supportedBy: [],
          service: { mount: 'fx_mount', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
        { id: 'trim', part: 'fx_fixed_trim', at: [0, 0, 0], supportedBy: [] },
      ],
    });

    // Without fx_wrench, cover cannot be removed so alternator is blocked; heavy engine and unserviceable trim are never removable.
    const noToolBounds = createWorldBounds();
    addVehicleToBounds(noToolBounds, { blueprint: 'fx_service_car' }, 1);
    const noToolRes = computeClosure(buildWorldClosureInput({ registry: reg, bounds: noToolBounds }));
    expect(noToolRes.getInternalError()).toBeUndefined();
    expect(noToolRes.presentItems.has('fx_alternator')).toBe(false);
    expect(noToolRes.presentItems.has('fx_heavy_engine')).toBe(false);
    expect(noToolRes.presentItems.has('fx_fixed_trim')).toBe(false);

    // With fx_wrench and 1 vehicle -> 1 alternator (mayHaveTwo false); heavy engine and unserviceable trim still refused.
    const oneVehBounds = createWorldBounds();
    addVehicleToBounds(oneVehBounds, { blueprint: 'fx_service_car' }, 1);
    addItemToBounds(oneVehBounds, { type: 'fx_wrench', count: 1, origin: 'test' });
    const oneVehRes = computeClosure(buildWorldClosureInput({ registry: reg, bounds: oneVehBounds }));
    expect(oneVehRes.getInternalError()).toBeUndefined();
    expect(oneVehRes.presentItems.has('fx_alternator')).toBe(true);
    expect(oneVehRes.mayHaveTwo('fx_alternator')).toBe(false);
    expect(oneVehRes.presentItems.has('fx_heavy_engine')).toBe(false);
    expect(oneVehRes.presentItems.has('fx_fixed_trim')).toBe(false);

    // With 2 identical vehicles -> mayHaveTwo('fx_alternator') flips true.
    const twoVehBounds = createWorldBounds();
    addVehicleToBounds(twoVehBounds, { blueprint: 'fx_service_car' }, 2);
    addItemToBounds(twoVehBounds, { type: 'fx_wrench', count: 1, origin: 'test' });
    const twoVehRes = computeClosure(buildWorldClosureInput({ registry: reg, bounds: twoVehBounds }));
    expect(twoVehRes.mayHaveTwo('fx_alternator')).toBe(true);
  });

  it('keeps stowed cargo, condition, battery charge, and tank fuel for hand-named fittings under zero-kit wrecks (Finding 8)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const sampleLiq = structuredClone(reg.liquids.values().next().value!);
    reg.liquids.set('fx_named_gas', { ...sampleLiq, id: 'fx_named_gas', name: 'Named Gas' });
    addItem(reg, 'fx_unique_med');
    addItem(reg, 'fx_trunk', { vehicle: { capabilities: [], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_glass', { vehicle: { group: 'glazing', capabilities: [], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_named_bat', {
      consumable: { capacity: 100, rechargeable: { microjoulesPerCharge: 1_000_000 } },
      vehicle: { capabilities: ['battery'], obstruction: NO_OBSTRUCTION },
    });
    addItem(reg, 'fx_named_tank', {
      vessel: {
        capacityMicrolitres: 1000,
        accepts: ['fx_named_gas'],
        initialContents: { kind: 'empty' },
      },
      vehicle: { capabilities: ['fuel'], obstruction: NO_OBSTRUCTION },
    });
    addItem(reg, 'fx_filled_tank', {
      vessel: {
        capacityMicrolitres: 1000,
        accepts: ['fx_named_gas'],
        initialContents: { kind: 'filled', liquid: 'fx_named_gas', volumeMicrolitres: 1000 },
      },
      vehicle: { capabilities: ['fuel'], obstruction: NO_OBSTRUCTION },
    });
    reg.vehicleBlueprints.set('fx_named_car', {
      id: 'fx_named_car',
      name: 'Named Car',
      fittings: [
        { id: 'glass', part: 'fx_glass', at: [0, 0, 0], supportedBy: [] },
        { id: 'trunk', part: 'fx_trunk', at: [0, 0, 0], supportedBy: [], stowed: { kit: 'fx_unique_med' } },
        {
          id: 'bat',
          part: 'fx_named_bat',
          at: [0, 0, 0],
          supportedBy: [],
          service: { mount: 'fx_bat_m', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
        {
          id: 'tank',
          part: 'fx_named_tank',
          at: [0, 0, 0],
          supportedBy: [],
          service: { mount: 'fx_tank_m', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
      ],
    });
    reg.vehicleBlueprints.set('fx_filled_tank_car', {
      id: 'fx_filled_tank_car',
      name: 'Factory Filled Tank Car',
      fittings: [
        { id: 'glass', part: 'fx_glass', at: [0, 0, 0], supportedBy: [] },
        {
          id: 'tank',
          part: 'fx_filled_tank',
          at: [0, 0, 0],
          supportedBy: [],
          service: { mount: 'fx_tank_m', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
      ],
    });
    reg.vehicleStates.set('fx_zero_kit_wreck', {
      id: 'fx_zero_kit_wreck',
      severitySwing: 0,
      groups: { glazing: { gone: 1 } },
      mustTake: ['glazing'],
      condition: { mean: 0.2, spread: 0 },
      damaged: { share: 0, mean: 0.2, spread: 0 },
      fuel: { dry: 1, most: 0 },
      battery: { flat: 1, most: 0 },
      kit: 0,
    });

    // Unnamed placement under zero-kit/dry/flat wreck drops cargo, fuel, and battery charge.
    const unnamedBounds = createWorldBounds();
    addVehicleToBounds(unnamedBounds, { blueprint: 'fx_named_car', state: 'fx_zero_kit_wreck' }, 1);
    const unnamedRes = computeClosure(buildWorldClosureInput({ registry: reg, bounds: unnamedBounds }));
    expect(unnamedRes.getInternalError()).toBeUndefined();
    expect(unnamedRes.presentItems.has('fx_unique_med')).toBe(false);
    expect(unnamedRes.drawableLiquids.has('fx_named_gas')).toBe(false);
    expect(unnamedRes.itemCharge.get('fx_named_bat') ?? 0).toBe(0);

    // Naming fittings via wear/liquids excludes them from random wreck draws: cargo kept, full charge & fuel retained.
    const namedBounds = createWorldBounds();
    addVehicleToBounds(
      namedBounds,
      {
        blueprint: 'fx_named_car',
        state: 'fx_zero_kit_wreck',
        wear: { trunk: 0.1, bat: 0.1 },
        liquids: { tank: { liquid: 'fx_named_gas', volumeMicrolitres: 1000 } },
      },
      1,
    );
    const namedRes = computeClosure(buildWorldClosureInput({ registry: reg, bounds: namedBounds }));
    expect(namedRes.presentItems.has('fx_unique_med')).toBe(true);
    expect(namedRes.drawableLiquids.has('fx_named_gas')).toBe(true);
    expect(namedRes.itemCharge.get('fx_named_bat')).toBe(100_000_000);

    // A tank with filled vessel.initialContents keeps its factory fill when drawVehicleState rolls dry (matches factoryVehicle).
    const filledBounds = createWorldBounds();
    addVehicleToBounds(filledBounds, { blueprint: 'fx_filled_tank_car', state: 'fx_zero_kit_wreck' }, 1);
    const filledRes = computeClosure(buildWorldClosureInput({ registry: reg, bounds: filledBounds }));
    expect(filledRes.drawableLiquids.has('fx_named_gas')).toBe(true);
  });

  it('enumerates compatible replacement engine, battery, and tank fits including restored filler transfer (Finding 10)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const sampleLiq = structuredClone(reg.liquids.values().next().value!);
    reg.liquids.set('fx_diesel10', { ...sampleLiq, id: 'fx_diesel10', name: 'Diesel 10' });
    reg.liquids.set('fx_gas10', { ...sampleLiq, id: 'fx_gas10', name: 'Gas 10' });
    const sampleModel = structuredClone(reg.models.values().next().value!);
    reg.models.set('fx_filler_m10', {
      ...sampleModel,
      id: 'fx_filler_m10',
      fillers: [
        {
          id: 'port',
          frame: { position: [0, 0, 0], normal: [0, 1, 0], up: [0, 0, 1] },
          envelope: { min: [-0.1, -0.1, -0.1], max: [0.1, 0.1, 0.1] },
        },
      ],
    });
    const sampleEng = [...reg.items.values()].find((i) => i.vehicle?.engine)!.vehicle!.engine!;
    addItem(reg, 'fx_body10', { model: 'fx_filler_m10', vehicle: { capabilities: [], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_seat10', { vehicle: { capabilities: ['seat'], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_orig_eng10', {
      vehicle: {
        mount: 'fx_eng_mnt10',
        capabilities: ['power'],
        obstruction: NO_OBSTRUCTION,
        engine: { ...structuredClone(sampleEng), fuel: 'fx_gas10' },
      },
    });
    addItem(reg, 'fx_alt_eng10', {
      vehicle: {
        mount: 'fx_eng_mnt10',
        capabilities: ['power'],
        obstruction: NO_OBSTRUCTION,
        engine: { ...structuredClone(sampleEng), fuel: 'fx_diesel10' },
      },
    });
    addItem(reg, 'fx_orig_bat10', {
      consumable: { capacity: 100, rechargeable: { microjoulesPerCharge: 1_000_000_000 } },
      vehicle: { mount: 'fx_bat_mnt10', capabilities: ['battery'], obstruction: NO_OBSTRUCTION },
    });
    addItem(reg, 'fx_alt_bat10', {
      consumable: { capacity: 100, rechargeable: { microjoulesPerCharge: 1_000_000_000 } },
      vehicle: { mount: 'fx_bat_mnt10', capabilities: ['battery'], obstruction: NO_OBSTRUCTION },
    });
    addItem(reg, 'fx_orig_tank10', {
      vessel: { capacityMicrolitres: 5000, accepts: ['fx_gas10'], initialContents: { kind: 'empty' } },
      vehicle: { mount: 'fx_tank_mnt10', capabilities: ['fuel'], obstruction: NO_OBSTRUCTION },
    });
    addItem(reg, 'fx_alt_tank10', {
      vessel: { capacityMicrolitres: 5000, accepts: ['fx_diesel10'], initialContents: { kind: 'empty' } },
      vehicle: { mount: 'fx_tank_mnt10', capabilities: ['fuel'], obstruction: NO_OBSTRUCTION },
    });
    addItem(reg, 'fx_diesel_jug10', {
      vessel: {
        capacityMicrolitres: 1000,
        accepts: ['fx_diesel10'],
        pour: POUR,
        initialContents: { kind: 'filled', liquid: 'fx_diesel10', volumeMicrolitres: 1000 },
      },
    });
    reg.vehicleBlueprints.set('fx_swap_car10', {
      id: 'fx_swap_car10',
      name: 'Swap Car 10',
      fittings: [
        { id: 'body', part: 'fx_body10', at: [0, 0, 0], supportedBy: [], fillers: { port: 'tank' } },
        { id: 'seat', part: 'fx_seat10', at: [0, 0, 0], supportedBy: ['body'] },
        {
          id: 'eng',
          part: 'fx_orig_eng10',
          at: [0, 0, 0],
          supportedBy: ['body'],
          service: { mount: 'fx_eng_mnt10', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
        {
          id: 'bat',
          part: 'fx_orig_bat10',
          at: [0, 0, 0],
          supportedBy: ['body'],
          service: { mount: 'fx_bat_mnt10', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
        {
          id: 'tank',
          part: 'fx_orig_tank10',
          at: [0, 0, 0],
          supportedBy: ['body'],
          service: { mount: 'fx_tank_mnt10', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
      ],
    });

    // Negative control: original engine/battery/tank removed and no compatible replacements -> not runnable, jug cannot empty via filler.
    const emptyBounds = createWorldBounds();
    addVehicleToBounds(emptyBounds, { blueprint: 'fx_swap_car10', removed: ['eng', 'bat', 'tank'] }, 1);
    addItemToBounds(emptyBounds, {
      type: 'fx_diesel_jug10',
      count: 1,
      mayBeEmpty: false,
      filledLiquid: { liquid: 'fx_diesel10', minVolume: 1000, maxVolume: 1000 },
      origin: 'test',
    });
    const emptyRes = computeClosure(buildWorldClosureInput({ registry: reg, bounds: emptyBounds }));
    expect(emptyRes.getInternalError()).toBeUndefined();
    expect(emptyRes.runnableVehicles.size).toBe(0);
    expect(
      emptyRes.queryGoal({
        directDemands: [{ stock: itemStock('fx_diesel_jug10', ZERO_INCLUSIVE), amount: ONE_RAT, requireEmpty: true }],
        groups: [],
        requiredLevels: {},
      }).kind,
    ).toBe('shortfall');

    // Positive control: compatible replacement engine, battery, and diesel tank make vehicle runnable and restore filler pour!
    const swapBounds = createWorldBounds();
    addVehicleToBounds(swapBounds, { blueprint: 'fx_swap_car10', removed: ['eng', 'bat', 'tank'] }, 1);
    addItemToBounds(swapBounds, { type: 'fx_alt_eng10', count: 1, origin: 'test' });
    addItemToBounds(swapBounds, { type: 'fx_alt_bat10', count: 1, maxCharge: 100_000_000_000, origin: 'test' });
    addItemToBounds(swapBounds, { type: 'fx_alt_tank10', count: 1, origin: 'test' });
    addItemToBounds(swapBounds, {
      type: 'fx_diesel_jug10',
      count: 1,
      mayBeEmpty: false,
      filledLiquid: { liquid: 'fx_diesel10', minVolume: 1000, maxVolume: 1000 },
      origin: 'test',
    });
    const swapRes = computeClosure(buildWorldClosureInput({ registry: reg, bounds: swapBounds }));
    expect(swapRes.runnableVehicles.size).toBe(1);
    expect(
      [...swapRes.admittedOps.keys()].some(
        (id) => id.startsWith('liquidPourFiller:fx_diesel_jug10:') && id.endsWith('fit:fx_alt_tank10:fx_diesel10'),
      ),
    ).toBe(true);
    expect(
      swapRes.queryGoal({
        directDemands: [{ stock: itemStock('fx_diesel_jug10', ZERO_INCLUSIVE), amount: ONE_RAT, requireEmpty: true }],
        groups: [],
        requiredLevels: {},
      }).kind,
    ).toBe('feasible');

    // Control (R2 Finding 15): identical compatible replacement inventory without a filler port on the body
    // does NOT admit the player-fitted liquidPourFiller operation.
    addItem(reg, 'fx_body_nofiller10', { vehicle: { capabilities: [], obstruction: NO_OBSTRUCTION } });
    reg.vehicleBlueprints.set('fx_swap_car10_nofiller', {
      ...structuredClone(reg.vehicleBlueprints.get('fx_swap_car10')!),
      id: 'fx_swap_car10_nofiller',
      fittings: reg.vehicleBlueprints
        .get('fx_swap_car10')!
        .fittings.map((f) => (f.id === 'body' ? { ...f, part: 'fx_body_nofiller10', fillers: undefined } : f)),
    });
    const noFillerBounds = createWorldBounds();
    addVehicleToBounds(noFillerBounds, { blueprint: 'fx_swap_car10_nofiller', removed: ['eng', 'bat', 'tank'] }, 1);
    addItemToBounds(noFillerBounds, { type: 'fx_alt_eng10', count: 1, origin: 'test' });
    addItemToBounds(noFillerBounds, { type: 'fx_alt_bat10', count: 1, maxCharge: 100_000_000_000, origin: 'test' });
    addItemToBounds(noFillerBounds, { type: 'fx_alt_tank10', count: 1, origin: 'test' });
    addItemToBounds(noFillerBounds, {
      type: 'fx_diesel_jug10',
      count: 1,
      mayBeEmpty: false,
      filledLiquid: { liquid: 'fx_diesel10', minVolume: 1000, maxVolume: 1000 },
      origin: 'test',
    });
    const noFillerRes = computeClosure(buildWorldClosureInput({ registry: reg, bounds: noFillerBounds }));
    expect(noFillerRes.getInternalError()).toBeUndefined();
    expect([...noFillerRes.admittedOps.keys()].some((id) => id.startsWith('liquidPourFiller:'))).toBe(false);
  });

  it('mints repair opportunities for removed worn vehicle parts and uses beta condition extrema (R2 Findings 2, 3)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_body23', { vehicle: { capabilities: [], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_trim23', { vehicle: { group: 'trim', capabilities: [], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_vpart23', { vehicle: { mount: 'fx_vp_m23', capabilities: [], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_rep_mat23');
    addItem(reg, 'fx_out23');
    addRecipe(reg, 'fx_rep_vpart23', {
      result: { item: 'fx_vpart23', count: 1 },
      repair: { skill: 'crafting', amount: 0.25, perSkill: 0 },
      skills: { crafting: 0 },
      components: [[{ item: 'fx_rep_mat23', count: 1 }]],
    });
    reg.vehicleBlueprints.set('fx_car23', {
      id: 'fx_car23',
      name: 'Car 23',
      fittings: [
        { id: 'body', part: 'fx_body23', at: [0, 0, 0], supportedBy: [] },
        { id: 'trim', part: 'fx_trim23', at: [0, 0, 0], supportedBy: ['body'] },
        {
          id: 'part',
          part: 'fx_vpart23',
          at: [0, 0, 0],
          supportedBy: ['body'],
          service: { mount: 'fx_vp_m23', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
      ],
    });
    reg.vehicleStates.set('fx_const_half23', {
      id: 'fx_const_half23',
      severitySwing: 0,
      groups: { trim: { gone: 1 } },
      mustTake: ['trim'],
      condition: { mean: 0.5, spread: 0 },
      damaged: { share: 0, mean: 0.5, spread: 0 },
      fuel: { dry: 1, most: 0 },
      battery: { flat: 1, most: 0 },
      kit: 0,
    });
    reg.vehicleStates.set('fx_beta_half23', {
      id: 'fx_beta_half23',
      severitySwing: 0,
      groups: { trim: { gone: 1 } },
      mustTake: ['trim'],
      condition: { mean: 0.5, spread: 0.1 },
      damaged: { share: 0, mean: 0.5, spread: 0.1 },
      fuel: { dry: 1, most: 0 },
      battery: { flat: 1, most: 0 },
      kit: 0,
    });
    reg.vehicleStates.set('fx_const_one23', {
      id: 'fx_const_one23',
      severitySwing: 0,
      groups: { trim: { gone: 1 } },
      mustTake: ['trim'],
      condition: { mean: 1, spread: 0.1 },
      damaged: { share: 0, mean: 1, spread: 0.1 },
      fuel: { dry: 1, most: 0 },
      battery: { flat: 1, most: 0 },
      kit: 0,
    });

    // R2 Finding 2: removed worn non-wearing part at condition 0.5 mints repair opportunities and admits repair.
    const wornBounds = createWorldBounds();
    addVehicleToBounds(wornBounds, { blueprint: 'fx_car23', state: 'fx_const_half23' }, 1);
    addItemToBounds(wornBounds, { type: 'fx_rep_mat23', count: 2, origin: 'test' });
    const wornRes = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: wornBounds,
        startingKnownRecipes: new Set(['fx_rep_vpart23']),
      }),
    );
    expect(wornRes.admittedRecipes.has('fx_rep_vpart23')).toBe(true);

    // Negative control (also checks mean === 1 constant endpoint for R2 Finding 3): pristine part yields 0 repair opps.
    const pristineBounds = createWorldBounds();
    addVehicleToBounds(pristineBounds, { blueprint: 'fx_car23', state: 'fx_const_one23' }, 1);
    addItemToBounds(pristineBounds, { type: 'fx_rep_mat23', count: 2, origin: 'test' });
    const pristineRes = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: pristineBounds,
        startingKnownRecipes: new Set(['fx_rep_vpart23']),
      }),
    );
    expect(pristineRes.getInternalError()).toBeUndefined();
    expect(pristineRes.admittedRecipes.has('fx_rep_vpart23')).toBe(false);

    // R2 Finding 3: Beta distribution with mean 0.5, spread 0.1 can reach > 0.7 and satisfy a 0.7 housing requirement,
    // whereas spread 0 is exact constant 0.5 and cannot satisfy 0.7 without a repair recipe.
    reg.recipes.clear();
    reg.powerDevices.set('fx_sup23', { id: 'fx_sup23', kind: 'inexhaustible', priority: 1, outputWatts: 500 });
    reg.powerDevices.set('fx_load23', { id: 'fx_load23', kind: 'consumer', priority: 1, demandWatts: 200 });
    reg.partBlueprints.set('fx_hbp23', {
      id: 'fx_hbp23',
      slots: [
        {
          id: 'core',
          name: 'Core',
          accepts: ['fx_vpart23'],
          service: { timeGameMinutes: gameMinutes(1), skills: {}, qualities: {} },
        },
      ],
    });
    const baseFurn = structuredClone(reg.furniture.values().next().value!);
    const housingFurn: FurnitureDef = {
      ...baseFurn,
      id: 'fx_hgen23',
      name: 'Housing Gen 23',
      workstation: undefined,
      charger: undefined,
      takeApart: { parts: 'fx_hbp23' },
      power: {
        device: 'fx_sup23',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'core', parts: ['fx_vpart23'], minimum: 0.7, critical: true }],
      },
    };
    const machFurn: FurnitureDef = {
      ...baseFurn,
      id: 'fx_mach23',
      name: 'Machine 23',
      charger: undefined,
      takeApart: undefined,
      workstation: { id: 'fx_ws23', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fx_load23', fuelLitres: 0, enabled: true },
    };
    reg.furniture.set('fx_hgen23', housingFurn);
    reg.furniture.set('fx_mach23', machFurn);

    const runHousingWithState = (stateId: string) => {
      const b = createWorldBounds();
      b.power.wiredGrids.add('g23');
      addPlacedToBounds(b, { furniture: 'fx_hgen23', count: 1, removable: false, nonEssential: true, origin: 't' });
      addPlacedToBounds(b, { furniture: 'fx_mach23', count: 1, removable: false, nonEssential: true, origin: 't' });
      b.power.authoredDevices.set('d_h23', {
        id: 'd_h23',
        furniture: 'fx_hgen23',
        grid: 'g23',
        unwired: false,
        stored: undefined,
        wear: 0,
        fixed: true,
        origin: 't',
      });
      b.power.authoredDevices.set('d_m23', {
        id: 'd_m23',
        furniture: 'fx_mach23',
        grid: 'g23',
        unwired: false,
        stored: undefined,
        wear: 0,
        fixed: true,
        origin: 't',
      });
      addVehicleToBounds(b, { blueprint: 'fx_car23', state: stateId }, 1);
      return computeClosure(buildWorldClosureInput({ registry: reg, bounds: b }));
    };

    const betaRes = runHousingWithState('fx_beta_half23');
    expect(betaRes.getInternalError()).toBeUndefined();
    expect(betaRes.operationalMachines.has('fx_mach23')).toBe(true);
    const constRes = runHousingWithState('fx_const_half23');
    expect(constRes.getInternalError()).toBeUndefined();
    expect(constRes.operationalMachines.has('fx_mach23')).toBe(false);
  });

  it('grants engine-burn emptying credit for compatible player-fitted filled tanks without a filler (R2 Finding 6)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const sampleLiq = structuredClone(reg.liquids.values().next().value!);
    reg.liquids.set('fx_diesel6', { ...sampleLiq, id: 'fx_diesel6', name: 'Diesel 6' });
    const sampleEng = [...reg.items.values()].find((i) => i.vehicle?.engine)!.vehicle!.engine!;
    addItem(reg, 'fx_body6', { vehicle: { capabilities: [], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_seat6', { vehicle: { capabilities: ['seat'], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_eng6', {
      vehicle: {
        capabilities: ['power'],
        obstruction: NO_OBSTRUCTION,
        engine: { ...structuredClone(sampleEng), fuel: 'fx_diesel6' },
      },
    });
    addItem(reg, 'fx_bat6', {
      consumable: { capacity: 100, rechargeable: { microjoulesPerCharge: 1_000_000_000 } },
      vehicle: { capabilities: ['battery'], obstruction: NO_OBSTRUCTION },
    });
    addItem(reg, 'fx_orig_tank6', {
      vessel: { capacityMicrolitres: 5000, accepts: ['fx_diesel6'], initialContents: { kind: 'empty' } },
      vehicle: { mount: 'fx_tank_m6', capabilities: ['fuel'], obstruction: NO_OBSTRUCTION },
    });
    // Non-pourable compatible replacement tank filled with diesel; no filler port or loose receiver exists.
    addItem(reg, 'fx_fit_tank6', {
      vessel: {
        capacityMicrolitres: 5000,
        accepts: ['fx_diesel6'],
        initialContents: { kind: 'filled', liquid: 'fx_diesel6', volumeMicrolitres: 1000 },
      },
      vehicle: { mount: 'fx_tank_m6', capabilities: ['fuel'], obstruction: NO_OBSTRUCTION },
    });
    addItem(reg, 'fx_wrench6', { tool: { qualities: { fxTankQ6: 1 } } });
    addItem(reg, 'fx_out6');
    addRecipe(reg, 'fx_consume_empty_tank6', {
      result: { item: 'fx_out6', count: 1 },
      components: [[{ item: 'fx_fit_tank6', count: 1 }]],
    });
    addRecipe(reg, 'fx_double_use6', {
      result: { item: 'fx_out6', count: 1 },
      components: [[{ item: 'fx_fit_tank6', count: 1 }], [{ liquid: 'fx_diesel6', volumeMicrolitres: 1000 }]],
    });
    reg.vehicleBlueprints.set('fx_burn_fit_car6', {
      id: 'fx_burn_fit_car6',
      name: 'Burn Fit Car 6',
      fittings: [
        { id: 'body', part: 'fx_body6', at: [0, 0, 0], supportedBy: [] },
        { id: 'seat', part: 'fx_seat6', at: [0, 0, 0], supportedBy: ['body'] },
        { id: 'eng', part: 'fx_eng6', at: [0, 0, 0], supportedBy: ['body'] },
        { id: 'bat', part: 'fx_bat6', at: [0, 0, 0], supportedBy: ['body'] },
        {
          id: 'tank',
          part: 'fx_orig_tank6',
          at: [0, 0, 0],
          supportedBy: ['body'],
          service: { mount: 'fx_tank_m6', qualities: { fxTankQ6: 1 }, timeGameMinutes: gameMinutes(1) },
        },
      ],
    });

    const run = (withWrench: boolean) => {
      const b = createWorldBounds();
      addVehicleToBounds(b, { blueprint: 'fx_burn_fit_car6', removed: ['tank'], charge: { bat: 1 } }, 1);
      addItemToBounds(b, {
        type: 'fx_fit_tank6',
        count: 1,
        mayBeEmpty: false,
        filledLiquid: { liquid: 'fx_diesel6', minVolume: 1000, maxVolume: 1000 },
        origin: 'test',
      });
      if (withWrench) {
        addItemToBounds(b, { type: 'fx_wrench6', count: 1, origin: 'test' });
      }
      return computeClosure(
        buildWorldClosureInput({
          registry: reg,
          bounds: b,
          startingKnownRecipes: new Set(['fx_consume_empty_tank6', 'fx_double_use6']),
        }),
      );
    };

    // Negative control: missing mount service quality prevents fitting/removing the replacement tank.
    const locked = run(false);
    expect(locked.getInternalError()).toBeUndefined();
    expect(locked.admittedRecipes.has('fx_consume_empty_tank6')).toBe(false);

    // Positive control: wrench enables fit + engine burn + removal, emptying the tank without double-spending its fuel.
    const open = run(true);
    expect(open.getInternalError()).toBeUndefined();
    expect([...open.admittedOps.keys()].some((id) => id.startsWith('vehicleEngineBurnFit:'))).toBe(true);
    expect(open.admittedRecipes.has('fx_consume_empty_tank6')).toBe(true);
    expect(open.admittedRecipes.has('fx_double_use6')).toBe(false);
  });

  it('preserves dry-draw factory tank fallback fuel for compatible replacement engines (R2 Finding 7)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const sampleLiq = structuredClone(reg.liquids.values().next().value!);
    reg.liquids.set('fx_gas7', { ...sampleLiq, id: 'fx_gas7', name: 'Gas 7' });
    reg.liquids.set('fx_diesel7', { ...sampleLiq, id: 'fx_diesel7', name: 'Diesel 7' });
    const sampleEng = [...reg.items.values()].find((i) => i.vehicle?.engine)!.vehicle!.engine!;
    addItem(reg, 'fx_body7', { vehicle: { capabilities: [], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_trim7', { vehicle: { group: 'trim', capabilities: [], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_seat7', { vehicle: { capabilities: ['seat'], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_bat7', {
      consumable: { capacity: 100, rechargeable: { microjoulesPerCharge: 1_000_000_000 } },
      vehicle: { capabilities: ['battery'], obstruction: NO_OBSTRUCTION },
    });
    addItem(reg, 'fx_gas_eng7', {
      vehicle: {
        mount: 'fx_eng_m7',
        capabilities: ['power'],
        obstruction: NO_OBSTRUCTION,
        engine: { ...structuredClone(sampleEng), fuel: 'fx_gas7' },
      },
    });
    addItem(reg, 'fx_diesel_eng7', {
      vehicle: {
        mount: 'fx_eng_m7',
        capabilities: ['power'],
        obstruction: NO_OBSTRUCTION,
        engine: { ...structuredClone(sampleEng), fuel: 'fx_diesel7' },
      },
    });
    // Permanently fitted dual-fuel tank whose factory fill is diesel; no filler port or loose diesel exists.
    addItem(reg, 'fx_dual_tank7', {
      vessel: {
        capacityMicrolitres: 5000,
        accepts: ['fx_gas7', 'fx_diesel7'],
        initialContents: { kind: 'filled', liquid: 'fx_diesel7', volumeMicrolitres: 2000 },
      },
      vehicle: { capabilities: ['fuel'], obstruction: NO_OBSTRUCTION },
    });
    const dualBp = {
      id: 'fx_dual_car7',
      name: 'Dual Car 7',
      fittings: [
        { id: 'body', part: 'fx_body7', at: [0, 0, 0] as [number, number, number], supportedBy: [] },
        { id: 'trim', part: 'fx_trim7', at: [0, 0, 0] as [number, number, number], supportedBy: ['body'] },
        { id: 'seat', part: 'fx_seat7', at: [0, 0, 0] as [number, number, number], supportedBy: ['body'] },
        { id: 'bat', part: 'fx_bat7', at: [0, 0, 0] as [number, number, number], supportedBy: ['body'] },
        { id: 'tank', part: 'fx_dual_tank7', at: [0, 0, 0] as [number, number, number], supportedBy: ['body'] },
        {
          id: 'eng',
          part: 'fx_gas_eng7',
          at: [0, 0, 0] as [number, number, number],
          supportedBy: ['body'],
          service: { mount: 'fx_eng_m7', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
      ],
    };
    reg.vehicleBlueprints.set('fx_dual_car7', dualBp);
    const mayDryState = {
      id: 'fx_may_dry7',
      severitySwing: 0,
      groups: { trim: { gone: 1 } },
      mustTake: ['trim'],
      condition: { mean: 1, spread: 0 },
      damaged: { share: 0, mean: 1, spread: 0 },
      fuel: { dry: 0.5, most: 0.5 },
      battery: { flat: 0, most: 1 },
      kit: 0,
    };
    reg.vehicleStates.set('fx_may_dry7', mayDryState);

    // Runtime control: drawVehicleState omits tank from drawn.liquids on a dry roll, leaving factory diesel intact.
    let sawDryRoll = false;
    for (let seed = 1; seed <= 64; seed += 1) {
      const drawn = drawVehicleState(
        reg,
        { state: mayDryState, blueprint: dualBp, placementKey: 'p7', hand: { removed: ['eng'], charge: { bat: 1 } } },
        seed,
      );
      if (drawn.liquids.tank === undefined) {
        sawDryRoll = true;
        break;
      }
    }
    expect(sawDryRoll).toBe(true);

    const runWithSpec = (extraSpec: { liquids?: Record<string, { liquid: string; volumeMicrolitres: number }> }) => {
      const b = createWorldBounds();
      addVehicleToBounds(
        b,
        { blueprint: 'fx_dual_car7', state: 'fx_may_dry7', removed: ['eng'], charge: { bat: 1 }, ...extraSpec },
        1,
      );
      addItemToBounds(b, { type: 'fx_diesel_eng7', count: 1, origin: 'test' });
      return computeClosure(buildWorldClosureInput({ registry: reg, bounds: b }));
    };

    // Positive control: dry roll preserves factory diesel, so the replacement diesel engine runs without loose diesel.
    expect(runWithSpec({}).runnableVehicles.size).toBe(1);
    // Negative control: hand-authored gasoline overrides factory diesel unconditionally -> replacement diesel cannot run.
    expect(
      runWithSpec({ liquids: { tank: { liquid: 'fx_gas7', volumeMicrolitres: 1000 } } }).runnableVehicles.size,
    ).toBe(0);
  });

  it('preserves exact integer microjoules for loose rechargeable batteries without charge-unit round-trip loss (R3 Finding 4)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const sampleLiq = structuredClone(reg.liquids.values().next().value!);
    reg.liquids.set('fx_fuel4', { ...sampleLiq, id: 'fx_fuel4', name: 'Fuel 4' });
    const sampleEng = [...reg.items.values()].find((i) => i.vehicle?.engine)!.vehicle!.engine!;
    addItem(reg, 'fx_body4', { vehicle: { capabilities: [], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_seat4', { vehicle: { capabilities: ['seat'], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_tank4', {
      vessel: {
        capacityMicrolitres: 5000,
        accepts: ['fx_fuel4'],
        initialContents: { kind: 'filled', liquid: 'fx_fuel4', volumeMicrolitres: 2000 },
      },
      vehicle: { capabilities: ['fuel'], obstruction: NO_OBSTRUCTION },
    });
    // 100 uJ full capacity; fill 0.295 quantizes via runtime setInitialFill to exactly 29 uJ (0.29 * 100 loses 1 uJ via float!).
    addItem(reg, 'fx_mj_bat4', {
      consumable: { capacity: 1, rechargeable: { microjoulesPerCharge: 100 } },
      vehicle: { mount: 'fx_bm4', capabilities: ['battery'], obstruction: NO_OBSTRUCTION },
    });
    const eng29 = { ...structuredClone(sampleEng), fuel: 'fx_fuel4', startWattHours: 29 / 3_600_000_000 };
    const eng30 = { ...structuredClone(sampleEng), fuel: 'fx_fuel4', startWattHours: 30 / 3_600_000_000 };
    expect(startMicrojoules(eng29)).toBe(29);
    expect(startMicrojoules(eng30)).toBe(30);

    // Runtime parity: verify setInitialFill + batteryEnergy gives exactly 29 uJ.
    const runtimeBat = new ItemFactory().create(reg, 'fx_mj_bat4', 1);
    setInitialFill(reg, runtimeBat, 0.295);
    expect(batteryEnergy(reg, runtimeBat)).toBe(29);

    addItem(reg, 'fx_eng29_4', { vehicle: { capabilities: ['power'], obstruction: NO_OBSTRUCTION, engine: eng29 } });
    addItem(reg, 'fx_eng30_4', { vehicle: { capabilities: ['power'], obstruction: NO_OBSTRUCTION, engine: eng30 } });

    const runForEngine = (enginePart: string) => {
      const bpId = `fx_car4_${enginePart}`;
      reg.vehicleBlueprints.set(bpId, {
        id: bpId,
        name: bpId,
        fittings: [
          { id: 'body', part: 'fx_body4', at: [0, 0, 0], supportedBy: [] },
          { id: 'seat', part: 'fx_seat4', at: [0, 0, 0], supportedBy: ['body'] },
          { id: 'tank', part: 'fx_tank4', at: [0, 0, 0], supportedBy: ['body'] },
          { id: 'eng', part: enginePart, at: [0, 0, 0], supportedBy: ['body'] },
          {
            id: 'bat',
            part: 'fx_mj_bat4',
            at: [0, 0, 0],
            supportedBy: ['body'],
            service: { mount: 'fx_bm4', qualities: {}, timeGameMinutes: gameMinutes(1) },
          },
        ],
      });
      const sampleStart = structuredClone(reg.starts.values().next().value!);
      const start = {
        ...sampleStart,
        id: `fx_start4_${enginePart}`,
        kit: [
          {
            id: 'bat_kit',
            item: 'fx_mj_bat4',
            fill: 0.295,
            destination: { kind: 'pile' as const, pos: [0, 0, 0] as [number, number, number] },
          },
        ],
      };
      const bounds = createWorldBounds();
      addStartKitBounds({ registry: reg }, bounds, start);
      addVehicleToBounds(bounds, { blueprint: bpId, removed: ['bat'] }, 1);
      return computeClosure(buildWorldClosureInput({ registry: reg, bounds }));
    };

    // Positive control: 29 uJ battery starts a 29 uJ engine without losing 1 uJ in float round-tripping.
    const eng29Res = runForEngine('fx_eng29_4');
    expect(eng29Res.getInternalError()).toBeUndefined();
    expect(eng29Res.runnableVehicles.size).toBe(1);
    // Negative control: 29 uJ battery cannot start a 30 uJ engine.
    const eng30Res = runForEngine('fx_eng30_4');
    expect(eng30Res.getInternalError()).toBeUndefined();
    expect(eng30Res.runnableVehicles.size).toBe(0);
  });

  it('accepts substitute site providers via runtime standsIn for replacement fits and Contract D mount sinks (R3 Finding 10)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const sampleLiq = structuredClone(reg.liquids.values().next().value!);
    reg.liquids.set('fx_fuel10', { ...sampleLiq, id: 'fx_fuel10', name: 'Fuel 10' });
    const sampleEng = [...reg.items.values()].find((i) => i.vehicle?.engine)!.vehicle!.engine!;
    addItem(reg, 'fx_body10', { vehicle: { capabilities: [], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_seat10', { vehicle: { capabilities: ['seat'], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_tank10', {
      vessel: {
        capacityMicrolitres: 5000,
        accepts: ['fx_fuel10'],
        initialContents: { kind: 'filled', liquid: 'fx_fuel10', volumeMicrolitres: 2000 },
      },
      vehicle: { capabilities: ['fuel'], obstruction: NO_OBSTRUCTION },
    });
    addItem(reg, 'fx_eng10', {
      vehicle: {
        capabilities: ['power'],
        obstruction: NO_OBSTRUCTION,
        engine: { ...structuredClone(sampleEng), fuel: 'fx_fuel10' },
      },
    });
    // Canonical site provider A, legal substitute provider B (same mount + same site), and non-substitute C.
    addItem(reg, 'fx_tray_a10', {
      vehicle: {
        mount: 'fx_tray_m10',
        capabilities: [],
        obstruction: NO_OBSTRUCTION,
        sites: { bay: { main: 'Main' } },
      },
    });
    addItem(reg, 'fx_tray_b10', {
      vehicle: {
        mount: 'fx_tray_m10',
        capabilities: [],
        obstruction: NO_OBSTRUCTION,
        sites: { bay: { main: 'Main' } },
      },
    });
    addItem(reg, 'fx_tray_c10', {
      vehicle: { mount: 'fx_tray_m10', capabilities: [], obstruction: NO_OBSTRUCTION },
    });
    addItem(reg, 'fx_rep_bat10', {
      consumable: { capacity: 100, rechargeable: { microjoulesPerCharge: 1_000_000_000 } },
      vehicle: { mount: 'fx_bat_m10', capabilities: ['battery'], obstruction: NO_OBSTRUCTION },
    });

    const makeBlueprint = (id: string, trayPart: string) => ({
      id,
      name: id,
      fittings: [
        { id: 'body', part: 'fx_body10', at: [0, 0, 0] as [number, number, number], supportedBy: [] },
        { id: 'seat', part: 'fx_seat10', at: [0, 0, 0] as [number, number, number], supportedBy: ['body'] },
        { id: 'tank', part: 'fx_tank10', at: [0, 0, 0] as [number, number, number], supportedBy: ['body'] },
        { id: 'eng', part: 'fx_eng10', at: [0, 0, 0] as [number, number, number], supportedBy: ['body'] },
        { id: 'tray', part: trayPart, at: [0, 0, 0] as [number, number, number], supportedBy: ['body'] },
        {
          id: 'bat',
          part: 'fx_rep_bat10',
          at: [0, 0, 0] as [number, number, number],
          supportedBy: ['tray'],
          site: { provider: 'fx_tray_a10', key: 'bay', position: 'main' },
          service: { mount: 'fx_bat_m10', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
      ],
    });

    const subBp = makeBlueprint('fx_sub_car10', 'fx_tray_b10');
    const badBp = makeBlueprint('fx_bad_car10', 'fx_tray_c10');
    reg.vehicleBlueprints.set(subBp.id, subBp);
    reg.vehicleBlueprints.set(badBp.id, badBp);

    // Runtime legality check: substitute B produces 0 site issues; non-substitute C fails site validation.
    const partMap = (bp: typeof subBp) => {
      const m = new Map(bp.fittings.map((f) => [f.id, f.part]));
      return (id: string) => m.get(id);
    };
    expect(vehicleSitesIssues(reg, subBp.fittings, partMap(subBp))).toEqual([]);
    expect(vehicleSitesIssues(reg, badBp.fittings, partMap(badBp)).length).toBeGreaterThan(0);

    const run = (bpId: string) => {
      const bounds = createWorldBounds();
      addVehicleToBounds(bounds, { blueprint: bpId, removed: ['bat'] }, 1);
      addItemToBounds(bounds, { type: 'fx_rep_bat10', count: 1, origin: 'test' });
      const closure = computeClosure(buildWorldClosureInput({ registry: reg, bounds }));
      const lints = checkSourceSinkLints(reg, { bounds, closure });
      return { closure, lints };
    };

    // Positive control: substitute provider B allows fitting fx_rep_bat10 and credits Contract D mount participation.
    const ok = run(subBp.id);
    expect(ok.closure.getInternalError()).toBeUndefined();
    expect(ok.closure.runnableVehicles.size).toBe(1);
    expect(ok.lints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(ok.lints.find((i) => i.path === 'items:fx_rep_bat10')).toBeUndefined();

    // Negative control: non-substitute provider C rejects the site fit and leaves fx_rep_bat10 orphaned.
    const bad = run(badBp.id);
    expect(bad.closure.getInternalError()).toBeUndefined();
    expect(bad.closure.runnableVehicles.size).toBe(0);
    expect(bad.lints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(bad.lints.map((i) => i.path)).toContain('items:fx_rep_bat10');
  });

  it('restores a missing filler-bearing panel to unlock tank draining and engine fueling (Advisory B)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const sampleLiq = structuredClone(reg.liquids.values().next().value!);
    reg.liquids.set('fx_fb_fuel', { ...sampleLiq, id: 'fx_fb_fuel', name: 'Filler Fuel' });
    const fillerSpec = [
      {
        id: 'filler',
        frame: {
          position: [0, 0, 0] as [number, number, number],
          normal: [0, 1, 0] as [number, number, number],
          up: [0, 0, 1] as [number, number, number],
        },
        envelope: {
          min: [-0.1, -0.1, -0.1] as [number, number, number],
          max: [0.1, 0.1, 0.1] as [number, number, number],
        },
      },
    ];
    const sampleModel = structuredClone(reg.models.values().next().value!);
    reg.models.set('fx_fb_panel_m', {
      ...sampleModel,
      id: 'fx_fb_panel_m',
      parts: undefined,
      fillers: fillerSpec,
    });
    const heavySample = [...reg.items.values()].find((i) => partNeedsLiftingGear(reg, i.id))!;
    reg.models.set('fx_fb_heavy_panel_m', {
      ...structuredClone(reg.models.get(heavySample.model!)!),
      id: 'fx_fb_heavy_panel_m',
      fillers: fillerSpec,
    });
    addItem(reg, 'fx_fb_frame', { vehicle: { capabilities: [], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_fb_panel', {
      model: 'fx_fb_panel_m',
      vehicle: { mount: 'fx_fb_pm', capabilities: [], obstruction: NO_OBSTRUCTION },
    });
    addItem(reg, 'fx_fb_heavy_panel', {
      model: 'fx_fb_heavy_panel_m',
      vehicle: { mount: 'fx_fb_pm', capabilities: [], obstruction: NO_OBSTRUCTION },
    });
    expect(partNeedsLiftingGear(reg, 'fx_fb_panel')).toBe(false);
    expect(partNeedsLiftingGear(reg, 'fx_fb_heavy_panel')).toBe(true);
    addItem(reg, 'fx_fb_tank', {
      vessel: {
        capacityMicrolitres: 10_000,
        accepts: ['fx_fb_fuel'],
        initialContents: { kind: 'filled', liquid: 'fx_fb_fuel', volumeMicrolitres: 5000 },
      },
      vehicle: { capabilities: ['fuel'], obstruction: NO_OBSTRUCTION },
    });
    addItem(reg, 'fx_fb_can', {
      vessel: { capacityMicrolitres: 10_000, accepts: ['fx_fb_fuel'], pour: POUR, initialContents: { kind: 'empty' } },
    });
    addItem(reg, 'fx_fb_out');
    addRecipe(reg, 'fx_fb_use_fuel', {
      result: { item: 'fx_fb_out', count: 1 },
      components: [[{ liquid: 'fx_fb_fuel', volumeMicrolitres: 1000 }]],
    });
    reg.vehicleBlueprints.set('fx_fb_car', {
      id: 'fx_fb_car',
      name: 'Filler Restore Car',
      fittings: [
        { id: 'frame', part: 'fx_fb_frame', at: [0, 0, 0], supportedBy: [] },
        {
          id: 'panel',
          part: 'fx_fb_panel',
          at: [0, 1, 0],
          supportedBy: ['frame'],
          fillers: { filler: 'tank' },
          service: { mount: 'fx_fb_pm', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
        { id: 'tank', part: 'fx_fb_tank', at: [0, 0, 1], supportedBy: ['frame'] },
      ],
    });

    const run = (panelItem: string | undefined) => {
      const bounds = createWorldBounds();
      addVehicleToBounds(bounds, { blueprint: 'fx_fb_car', removed: ['panel'] }, 1);
      addItemToBounds(bounds, { type: 'fx_fb_can', count: 1, origin: 'test' });
      if (panelItem) {
        addItemToBounds(bounds, { type: panelItem, count: 1, origin: 'test' });
      }
      return computeClosure(
        buildWorldClosureInput({
          registry: reg,
          bounds,
          startingKnownRecipes: new Set(['fx_fb_use_fuel']),
        }),
      );
    };

    // Negative control 1: missing filler panel with no replacement keeps tank undrainable.
    const noPanel = run(undefined);
    expect(noPanel.getInternalError()).toBeUndefined();
    expect(noPanel.admittedRecipes.has('fx_fb_use_fuel')).toBe(false);

    // Negative control 2: replacement panel requiring lifting gear cannot be fitted by hand.
    const heavyPanel = run('fx_fb_heavy_panel');
    expect(heavyPanel.getInternalError()).toBeUndefined();
    expect(heavyPanel.admittedRecipes.has('fx_fb_use_fuel')).toBe(false);

    // Positive control: hand-fittable replacement panel restores the filler cap and unlocks tank drain + craft!
    const restored = run('fx_fb_panel');
    expect(restored.getInternalError()).toBeUndefined();
    expect(restored.drawableLiquids.has('fx_fb_fuel')).toBe(true);
    expect(restored.admittedRecipes.has('fx_fb_use_fuel')).toBe(true);
  });

  it('maximizes pooled vehicle battery energy with exact bipartite matching across asymmetric mounts (Probe 1)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const sampleLiq = structuredClone(reg.liquids.values().next().value!);
    reg.liquids.set('fx_p1_fuel', { ...sampleLiq, id: 'fx_p1_fuel', name: 'P1 Fuel' });
    const sampleEng = [...reg.items.values()].find((i) => i.vehicle?.engine)!.vehicle!.engine!;
    addItem(reg, 'fx_p1_frame', { vehicle: { capabilities: [], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_p1_seat', { vehicle: { capabilities: ['seat'], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_p1_tank', {
      vessel: {
        capacityMicrolitres: 5000,
        accepts: ['fx_p1_fuel'],
        initialContents: { kind: 'filled', liquid: 'fx_p1_fuel', volumeMicrolitres: 5000 },
      },
      vehicle: { capabilities: ['fuel'], obstruction: NO_OBSTRUCTION },
    });
    // startWattHours: 1 Wh = 3_600_000_000 uJ (3.6e9 uJ); startMicrojoules rounds to 3_000_000_000 uJ with 3/3.6 Wh = 5/6 Wh.
    addItem(reg, 'fx_p1_eng', {
      vehicle: {
        capabilities: ['power'],
        obstruction: NO_OBSTRUCTION,
        engine: { ...structuredClone(sampleEng), fuel: 'fx_p1_fuel', startWattHours: 5 / 6 },
      },
    });
    expect(startMicrojoules(reg.items.get('fx_p1_eng')!.vehicle!.engine!)).toBe(3_000_000_000);
    // fx_p1_bed has 'load_floor', fx_p1_frame does not.
    // fx_p1_cell_shared (2.0e9 uJ) is a normal mount battery fitting BOTH b_wide and b_narrow.
    // fx_p1_cell_alt (1.5e9 uJ) is an addon battery requiring 'load_floor', fitting ONLY b_wide!
    addItem(reg, 'fx_p1_body', { vehicle: { capabilities: ['load_floor'], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_p1_cell_shared', {
      consumable: { capacity: 100, rechargeable: { microjoulesPerCharge: 20_000_000 } }, // 2.0e9 uJ total
      vehicle: {
        mount: 'fx_p1_mbat',
        capabilities: ['battery'],
        obstruction: NO_OBSTRUCTION,
      },
    });
    addItem(reg, 'fx_p1_cell_alt', {
      consumable: { capacity: 100, rechargeable: { microjoulesPerCharge: 15_000_000 } }, // 1.5e9 uJ total
      vehicle: {
        mount: 'fx_p1_mbat',
        capabilities: ['battery'],
        obstruction: NO_OBSTRUCTION,
        addon: { requires: 'load_floor' },
      },
    });
    // b_wide is listed FIRST (supported by fx_p1_body -> has both 'frame' and 'body' -> accepts shared 2.0e9 OR alt 1.5e9).
    // b_narrow is listed SECOND (supported by fx_p1_frame -> has ONLY 'frame' -> accepts ONLY shared 2.0e9).
    // Greedy picks shared (2.0e9) for b_wide, leaving 0 for b_narrow (total 2.0e9 < 3.0e9).
    // Exact Hungarian assigns alt (1.5e9) -> b_wide and shared (2.0e9) -> b_narrow (total 3.5e9 >= 3.0e9)!
    reg.vehicleBlueprints.set('fx_p1_car', {
      id: 'fx_p1_car',
      name: 'Battery Matching Car',
      fittings: [
        { id: 'frame', part: 'fx_p1_frame', at: [0, 0, 0], supportedBy: [] },
        { id: 'body', part: 'fx_p1_body', at: [1, 0, 0], supportedBy: ['frame'] },
        { id: 'seat', part: 'fx_p1_seat', at: [0, 1, 0], supportedBy: ['frame'] },
        { id: 'tank', part: 'fx_p1_tank', at: [0, 0, 1], supportedBy: ['frame'] },
        { id: 'eng', part: 'fx_p1_eng', at: [0, 1, 1], supportedBy: ['frame'] },
        {
          id: 'b_wide',
          part: 'fx_p1_cell_shared',
          at: [1, 1, 0],
          supportedBy: ['body'],
          service: { mount: 'fx_p1_mbat', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
        {
          id: 'b_narrow',
          part: 'fx_p1_cell_shared',
          at: [0, 1, 2],
          supportedBy: ['frame'],
          service: { mount: 'fx_p1_mbat', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
      ],
    });

    const run = (withAlt: boolean) => {
      const bounds = createWorldBounds();
      addVehicleToBounds(bounds, { blueprint: 'fx_p1_car', removed: ['b_wide', 'b_narrow'] }, 1);
      addItemToBounds(bounds, { type: 'fx_p1_cell_shared', count: 1, maxCharge: 2_000_000_000, origin: 'test' });
      if (withAlt) {
        addItemToBounds(bounds, { type: 'fx_p1_cell_alt', count: 1, maxCharge: 1_500_000_000, origin: 'test' });
      }
      return computeClosure(buildWorldClosureInput({ registry: reg, bounds }));
    };

    // Positive control: exact matching yields 3.5e9 uJ >= 3.0e9 uJ -> engine starts!
    const matched = run(true);
    expect(matched.getInternalError()).toBeUndefined();
    expect(matched.runnableVehicles.size).toBe(1);

    // Negative control: 1 shared cell alone yields only 2.0e9 uJ < 3.0e9 uJ -> engine cannot start.
    const single = run(false);
    expect(single.getInternalError()).toBeUndefined();
    expect(single.runnableVehicles.size).toBe(0);
  });

  it('allows restoring a missing vehicle support and site provider before fitting a dependent battery (Probe 2)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const sampleLiq = structuredClone(reg.liquids.values().next().value!);
    reg.liquids.set('fx_p2_fuel', { ...sampleLiq, id: 'fx_p2_fuel', name: 'P2 Fuel' });
    const sampleEng = [...reg.items.values()].find((i) => i.vehicle?.engine)!.vehicle!.engine!;
    addItem(reg, 'fx_p2_frame', { vehicle: { capabilities: [], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_p2_tray', {
      vehicle: {
        mount: 'fx_p2_mtray',
        capabilities: [],
        obstruction: NO_OBSTRUCTION,
        sites: { bay: { main: 'Main' } },
      },
    });
    addItem(reg, 'fx_p2_seat', { vehicle: { capabilities: ['seat'], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_p2_tank', {
      vessel: {
        capacityMicrolitres: 5000,
        accepts: ['fx_p2_fuel'],
        initialContents: { kind: 'filled', liquid: 'fx_p2_fuel', volumeMicrolitres: 5000 },
      },
      vehicle: { capabilities: ['fuel'], obstruction: NO_OBSTRUCTION },
    });
    addItem(reg, 'fx_p2_eng', {
      vehicle: {
        capabilities: ['power'],
        obstruction: NO_OBSTRUCTION,
        engine: { ...structuredClone(sampleEng), fuel: 'fx_p2_fuel', startWattHours: 0.5 },
      },
    });
    addItem(reg, 'fx_p2_bat', {
      consumable: { capacity: 100, rechargeable: { microjoulesPerCharge: 50_000_000 } },
      vehicle: { mount: 'fx_p2_mbat', capabilities: ['battery'], obstruction: NO_OBSTRUCTION },
    });
    reg.vehicleBlueprints.set('fx_p2_car', {
      id: 'fx_p2_car',
      name: 'Support Restore Car',
      fittings: [
        { id: 'frame', part: 'fx_p2_frame', at: [0, 0, 0], supportedBy: [] },
        { id: 'seat', part: 'fx_p2_seat', at: [0, 1, 0], supportedBy: ['frame'] },
        { id: 'tank', part: 'fx_p2_tank', at: [0, 0, 1], supportedBy: ['frame'] },
        { id: 'eng', part: 'fx_p2_eng', at: [0, 1, 1], supportedBy: ['frame'] },
        {
          id: 'tray',
          part: 'fx_p2_tray',
          at: [1, 0, 0],
          supportedBy: ['frame'],
          service: { mount: 'fx_p2_mtray', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
        {
          id: 'bat',
          part: 'fx_p2_bat',
          at: [1, 1, 0],
          supportedBy: ['tray'],
          site: { provider: 'fx_p2_tray', key: 'bay', position: 'main' },
          service: { mount: 'fx_p2_mbat', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
      ],
    });

    const run = (includeTray: boolean) => {
      const bounds = createWorldBounds();
      addVehicleToBounds(bounds, { blueprint: 'fx_p2_car', removed: ['tray', 'bat'] }, 1);
      addItemToBounds(bounds, { type: 'fx_p2_bat', count: 1, maxCharge: 5_000_000_000, origin: 'test' });
      if (includeTray) {
        addItemToBounds(bounds, { type: 'fx_p2_tray', count: 1, origin: 'test' });
      }
      return computeClosure(buildWorldClosureInput({ registry: reg, bounds }));
    };

    // Negative control: missing support tray without loose replacement keeps battery unfittable.
    const noTray = run(false);
    expect(noTray.getInternalError()).toBeUndefined();
    expect(noTray.runnableVehicles.size).toBe(0);

    // Positive control: loose replacement tray restores support & site provider, unlocking battery fit and engine start!
    const withTray = run(true);
    expect(withTray.getInternalError()).toBeUndefined();
    expect(withTray.runnableVehicles.size).toBe(1);
  });

  it('keeps vehicle support restoration polynomial and bounded on deep shared-support diamond DAGs (R5 Finding 6)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const levels = 24;
    const fittings = registerDiamondDagVehicle(reg, levels);
    expect(vehicleContentIssues(reg).filter((i) => i.id.startsWith('fx_dag_'))).toEqual([]);

    const extractBounds = createWorldBounds();
    addVehicleToBounds(extractBounds, { blueprint: 'fx_dag_bp', removed: ['root'] }, 1);
    const extracted = extractVehicleSources(reg, extractBounds);
    expect(extracted.vehicleDescriptors.length).toBe(1);
    const desc = extracted.vehicleDescriptors[0]!;
    expect(desc.restorableFittings.size).toBe(fittings.length);
    expect([...desc.restorableFittings.values()].every((r) => r.supportGroups.length <= fittings.length)).toBe(true);
    expect(desc.restorableFittings.get(`n_${levels}_a`)?.supportGroups.length).toBe(levels);

    // End-to-end positive & negative control: top part fits iff root and all intermediate levels are present.
    const runDag = (includeRoot: boolean) => {
      const bounds = createWorldBounds();
      addVehicleToBounds(bounds, { blueprint: 'fx_dag_bp', removed: ['root'] }, 1);
      for (let lvl = includeRoot ? 0 : 1; lvl <= levels; lvl += 1) {
        addItemToBounds(bounds, { type: `fx_dag_p_${lvl}`, count: 1, origin: 'test' });
      }
      const closure = computeClosure(buildWorldClosureInput({ registry: reg, bounds }));
      const lints = checkSourceSinkLints(reg, { bounds, closure });
      return { closure, lints };
    };

    const withRoot = runDag(true);
    expect(withRoot.closure.getInternalError()).toBeUndefined();
    expect(withRoot.lints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(withRoot.lints.find((i) => i.path === `items:fx_dag_p_${levels}`)).toBeUndefined();

    const noRoot = runDag(false);
    expect(noRoot.closure.getInternalError()).toBeUndefined();
    expect(noRoot.lints.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(noRoot.lints.map((i) => i.path)).toContain(`items:fx_dag_p_${levels}`);
  });

  it('applies runtime binary64 wear round-tripping to deterministic wreck-state condition endpoints (R6 Finding 3)', () => {
    const exactRuntimeCond = 1 - (1 - 0.3);
    expect(exactRuntimeCond).toBeGreaterThan(0.3);

    const built = getR6VehicleOverlay();
    expect(built.issues).toEqual([]);
    const reg = built.registry;
    expect(
      parkedVehicleIssues(reg, [{ blueprint: 'fx_r6_bp3', placementKey: 'pk3', state: 'fx_r6_state_cond3' }]),
    ).toEqual([]);

    // Runtime check: Inventory.factoryVehicle reconstructs 1 - (1 - 0.3) = 0.30000000000000004 and passes partFailure.
    const inv = new Inventory(reg, undefined, new BlockEntities(reg, 1));
    const builtVeh = inv.factoryVehicle(
      { blueprint: 'fx_r6_bp3', placementKey: 'pk3', origin: [0, 0, 0], facing: 'n' },
      { firstUid: 1, state: 'fx_r6_state_cond3' },
    );
    const spareFitting = builtVeh.fittings.find((f) => f.id === 'spare')!;
    expect(spareFitting.item.condition).toBe(exactRuntimeCond);
    expect(
      partFailure(reg.furniture.get('fx_r6_gen3_pass')!.power!.requires![0]!, {
        type: spareFitting.item.type,
        condition: spareFitting.item.condition,
      }),
    ).toBeUndefined();
    expect(
      partFailure(reg.furniture.get('fx_r6_gen3_fail')!.power!.requires![0]!, {
        type: spareFitting.item.type,
        condition: spareFitting.item.condition,
      }),
    ).toBe('insufficient');

    const runWithGen = (genId: string) => {
      const b = createWorldBounds();
      b.power.wiredGrids.add('g_r6_3');
      addPlacedToBounds(b, { furniture: genId, count: 1, removable: false, nonEssential: true, origin: 't' });
      addPlacedToBounds(b, { furniture: 'fx_r6_mach3', count: 1, removable: false, nonEssential: true, origin: 't' });
      b.power.authoredDevices.set('d_gen3', {
        id: 'd_gen3',
        furniture: genId,
        grid: 'g_r6_3',
        unwired: false,
        stored: undefined,
        wear: 0,
        fixed: true,
        origin: 't',
      });
      b.power.authoredDevices.set('d_mach3', {
        id: 'd_mach3',
        furniture: 'fx_r6_mach3',
        grid: 'g_r6_3',
        unwired: false,
        stored: undefined,
        wear: 0,
        fixed: true,
        origin: 't',
      });
      addVehicleToBounds(b, { blueprint: 'fx_r6_bp3', state: 'fx_r6_state_cond3' }, 1);
      addItemToBounds(b, { type: 'fx_r6_in36', count: 1, origin: 'test' });
      return computeClosure(
        buildWorldClosureInput({
          registry: reg,
          bounds: b,
          recipeIds: new Set(['fx_r6_mach_recipe3']),
          startingKnownRecipes: new Set(['fx_r6_mach_recipe3']),
        }),
      );
    };

    // Positive control: spare reaches 1 - (1 - 0.3) -> restores critical housing -> machine & recipe admit.
    const passRes = runWithGen('fx_r6_gen3_pass');
    expect(passRes.getInternalError()).toBeUndefined();
    expect(passRes.operationalMachines.has('fx_r6_mach3')).toBe(true);
    expect(passRes.admittedRecipes.has('fx_r6_mach_recipe3')).toBe(true);

    // Negative control: minimum strictly above 1 - (1 - 0.3) rejects the spare and keeps powered recipe unadmitted.
    const failRes = runWithGen('fx_r6_gen3_fail');
    expect(failRes.getInternalError()).toBeUndefined();
    expect(failRes.operationalMachines.has('fx_r6_mach3')).toBe(false);
    expect(failRes.admittedRecipes.has('fx_r6_mach_recipe3')).toBe(false);
  });

  it('respects authored zero charge on removed non-battery rechargeable vehicle parts without admitting them to vehicle battery charging (R6 Finding 6)', () => {
    const built = getR6VehicleOverlay();
    expect(built.issues).toEqual([]);
    const reg = built.registry;
    expect(
      parkedVehicleIssues(reg, [{ blueprint: 'fx_r6_bp3', placementKey: 'pk3', state: 'fx_r6_state_cond3' }]),
    ).toEqual([]);

    // Merged parked-vehicle check: authored charge on rechargeable non-battery storage part is legal.
    expect(
      parkedVehicleIssues(reg, [
        {
          blueprint: 'fx_r6_bp6',
          placementKey: 'pk6',
          charge: { pack: 0 },
        },
      ]),
    ).toEqual([]);

    // Runtime check: factoryVehicle applies charge: 0 and batteriesOf excludes non-battery storage part.
    const inv = new Inventory(reg, undefined, new BlockEntities(reg, 1));
    const builtVeh = inv.factoryVehicle(
      { blueprint: 'fx_r6_bp6', placementKey: 'pk6', origin: [0, 0, 0], facing: 'n' },
      { firstUid: 1, charge: { pack: 0 } },
    );
    const packFitting = builtVeh.fittings.find((f) => f.id === 'pack')!;
    expect(packFitting.item.batteryMicrojoules).toBe(0);
    const vehicleBatteries = batteriesOf(reg, builtVeh);
    expect(vehicleBatteries.length).toBeGreaterThan(0);
    expect(vehicleBatteries.some((b) => b.id === 'pack')).toBe(false);

    const fuelTankFitting = reg.vehicleBlueprints
      .get('fx_r6_bp6')!
      .fittings.find((f) => reg.items.get(f.part)?.vessel?.accepts?.includes('gasoline'))!;
    expect(fuelTankFitting).toBeDefined();

    const runWithVehicleSpec = (spec: {
      readonly blueprint: string;
      readonly state?: string;
      readonly charge?: Readonly<Record<string, number>>;
      readonly liquids?: Readonly<Record<string, { readonly liquid: string; readonly volumeMicrolitres: number }>>;
    }) => {
      const b = createWorldBounds();
      addVehicleToBounds(b, spec, 1);
      addItemToBounds(b, { type: 'fx_r6_drill6', count: 1, origin: 'test' });
      addItemToBounds(b, { type: 'fx_r6_in36', count: 1, origin: 'test' });
      return computeClosure(
        buildWorldClosureInput({
          registry: reg,
          bounds: b,
          recipeIds: new Set(['fx_r6_drill_recipe6']),
          startingKnownRecipes: new Set(['fx_r6_drill_recipe6']),
        }),
      );
    };

    // 1. Negative control: authored charge: 0 gives removed non-battery rechargeable part 0 energy,
    // even when the vehicle itself is runnable (engine + fuel + real car_battery charging) -> recipe refused.
    const flatRes = runWithVehicleSpec({
      blueprint: 'fx_r6_bp6',
      charge: { pack: 0 },
      liquids: { [fuelTankFitting.id]: { liquid: 'gasoline', volumeMicrolitres: 5_000_000 } },
    });
    expect(flatRes.getInternalError()).toBeUndefined();
    expect(flatRes.runnableVehicles.size).toBe(1);
    expect(flatRes.itemCharge.get('fx_r6_pack6')).toBe(0);
    expect(flatRes.admittedRecipes.has('fx_r6_drill_recipe6')).toBe(false);

    // 2. Positive control: authored charge: 1 funds the powered tool -> recipe admits.
    const chargedRes = runWithVehicleSpec({ blueprint: 'fx_r6_bp6', charge: { pack: 1 } });
    expect(chargedRes.getInternalError()).toBeUndefined();
    expect(chargedRes.admittedRecipes.has('fx_r6_drill_recipe6')).toBe(true);

    // 3. Wreck state with flat batteries but NO authored charge does NOT drain non-battery storage part -> recipe admits.
    const wreckNoOverrideRes = runWithVehicleSpec({ blueprint: 'fx_r6_bp6', state: 'fx_r6_state_cond3' });
    expect(wreckNoOverrideRes.getInternalError()).toBeUndefined();
    expect(wreckNoOverrideRes.admittedRecipes.has('fx_r6_drill_recipe6')).toBe(true);
  });
});

const registerDiamondDagVehicle = (
  reg: Registry,
  levels: number,
): NonNullable<ReturnType<Registry['vehicleBlueprints']['get']>>['fittings'][number][] => {
  const baseModel = structuredClone(reg.models.get(reg.items.get('car_battery')!.model!)!);
  reg.models.set('fx_dag_m', {
    ...baseModel,
    id: 'fx_dag_m',
    motion: undefined,
    stowage: undefined,
    parts: {
      body: {
        massKg: 1,
        centreOfMass: [0, 0, 0],
        collision: [{ min: [0, 0, 0], max: [0.3, 0.3, 0.3] }],
      },
    },
  });
  for (let lvl = 0; lvl <= levels; lvl += 1) {
    const mountId = `fx_dag_m_${lvl}`;
    reg.vehicleMounts.set(mountId, { id: mountId, name: `DAG Mount ${lvl}`, capability: 'structure' });
    addItem(reg, `fx_dag_p_${lvl}`, {
      model: 'fx_dag_m',
      vehicle: {
        mount: mountId,
        capabilities: ['structure'],
        obstruction: NO_OBSTRUCTION,
        ...(lvl < levels ? { sites: { next: { a: 'Left', b: 'Right' } } } : {}),
      },
    });
  }
  const fittings: NonNullable<ReturnType<Registry['vehicleBlueprints']['get']>>['fittings'][number][] = [
    {
      id: 'root',
      part: 'fx_dag_p_0',
      at: [0, 0, 0],
      supportedBy: [],
      service: { mount: 'fx_dag_m_0', qualities: {}, timeGameMinutes: gameMinutes(1) },
    },
  ];
  for (let lvl = 1; lvl <= levels; lvl += 1) {
    const supports = lvl === 1 ? ['root'] : [`n_${lvl - 1}_a`, `n_${lvl - 1}_b`];
    const provider = `fx_dag_p_${lvl - 1}`;
    for (const side of ['a', 'b'] as const) {
      fittings.push({
        id: `n_${lvl}_${side}`,
        part: `fx_dag_p_${lvl}`,
        at: [side === 'a' ? 0 : 1, lvl, 0],
        supportedBy: supports,
        site: { provider, key: 'next', position: side },
        service: { mount: `fx_dag_m_${lvl}`, qualities: {}, timeGameMinutes: gameMinutes(1) },
      });
    }
  }
  reg.vehicleBlueprints.set('fx_dag_bp', { id: 'fx_dag_bp', name: 'Diamond Support DAG', fittings });
  return fittings;
};
