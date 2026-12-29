import type { FurnitureDef, ItemDef, RecipeDef, Registry } from '@skelly/engine/content';
import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import { PowerNetwork } from '@skelly/engine/internal/core/power.ts';
import {
  addItemToBounds,
  addPlacedToBounds,
  addVehicleToBounds,
  createWorldBounds,
} from '@skelly/engine/internal/core/reachability/bounds.ts';
import { computeClosure } from '@skelly/engine/internal/core/reachability/closure.ts';
import { evaluateCompetingLoadNotes } from '@skelly/engine/internal/core/reachability/power.ts';
import { buildWorldClosureInput } from '@skelly/engine/internal/core/reachability/siteFold.ts';
import { partNeedsLiftingGear } from '@skelly/engine/internal/core/reachability/staticIndex.ts';
import { gameMinutes, gamePerHour, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { BASE_CLOCK, BASE_DAY_CYCLE } from './dayPhaseFixture.ts';

const NO_OBSTRUCTION = { sight: false, light: 0, sound: false, combat: false } as const;
const POUR = { incrementMicrolitres: 100, microlitresPerSimSecond: 100 } as const;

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
  const base = structuredClone(reg.furniture.values().next().value!);
  reg.furniture.set(id, {
    ...base,
    id,
    name: id,
    workstation: undefined,
    power: undefined,
    charger: undefined,
    takeApart: undefined,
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

const makePowerFixture = (reg: Registry): void => {
  reg.recipes.clear();
  addItem(reg, 'fx_out');
  const sampleCable = [...reg.items.values()].find((i) => i.cable !== undefined)?.cable;
  addItem(reg, 'fx_cable_item', {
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
  reg.powerDevices.set('fx_supply_500', { id: 'fx_supply_500', kind: 'inexhaustible', priority: 1, outputWatts: 500 });
  reg.powerDevices.set('fx_load_400', { id: 'fx_load_400', kind: 'consumer', priority: 1, demandWatts: 400 });
  reg.powerDevices.set('fx_load_300', { id: 'fx_load_300', kind: 'consumer', priority: 1, demandWatts: 300 });

  addFurniture(reg, 'fx_source', {
    power: {
      device: 'fx_supply_500',
      fuelLitres: 0,
      enabled: true,
      sockets: [{ position: [0, 0, 0], pickSize: [0.2, 0.2, 0.2] }],
    },
  });
  addFurniture(reg, 'fx_machine', {
    workstation: { id: 'fx_machine_ws', qualities: {}, workFactorBonus: 0 },
    power: {
      device: 'fx_load_400',
      fuelLitres: 0,
      enabled: true,
      sockets: [{ position: [0, 0, 0], pickSize: [0.2, 0.2, 0.2] }],
    },
  });
  addFurniture(reg, 'fx_competing_load', {
    power: { device: 'fx_load_300', fuelLitres: 0, enabled: true },
  });
  addRecipe(reg, 'fx_machine_job', {
    result: { item: 'fx_out', count: 1 },
    workstation: 'fx_machine_ws',
  });
};

describe('capability power, housings, tool energy, and vehicle-engine charging', () => {
  it('switches off competing loads to serve a machine and reports competing-load conflicts as notes only', () => {
    const reg = baseRegistry();
    makePowerFixture(reg);

    const bounds = createWorldBounds();
    bounds.power.wiredGrids.add('g1');
    (bounds.power as { hasWiredRegion: boolean }).hasWiredRegion = true;
    addPlacedToBounds(bounds, { furniture: 'fx_source', count: 1, removable: false, nonEssential: true, origin: 't' });
    addPlacedToBounds(bounds, { furniture: 'fx_machine', count: 1, removable: false, nonEssential: true, origin: 't' });
    addPlacedToBounds(bounds, {
      furniture: 'fx_competing_load',
      count: 1,
      removable: false,
      nonEssential: true,
      origin: 't',
    });
    bounds.power.authoredDevices.set('d_src', {
      id: 'd_src',
      furniture: 'fx_source',
      grid: 'g1',
      unwired: false,
      wear: 0,
      stored: undefined,
      fixed: true,
      origin: 't',
    });
    bounds.power.authoredDevices.set('d_mach', {
      id: 'd_mach',
      furniture: 'fx_machine',
      grid: 'g1',
      unwired: false,
      wear: 0,
      stored: undefined,
      fixed: true,
      origin: 't',
    });
    bounds.power.authoredDevices.set('d_comp', {
      id: 'd_comp',
      furniture: 'fx_competing_load',
      grid: 'g1',
      unwired: false,
      wear: 0,
      stored: undefined,
      fixed: true,
      origin: 't',
    });

    const input = buildWorldClosureInput({
      registry: reg,
      bounds,
      startingKnownRecipes: new Set(['fx_machine_job']),
    });
    const res = computeClosure(input);
    // 500W supply serves 400W machine when 300W competing load is switched off.
    expect(res.operationalMachines.has('fx_machine')).toBe(true);
    expect(res.admittedRecipes.has('fx_machine_job')).toBe(true);

    // Explicit competing-load query emits a configuration note (400 + 300 > 500).
    const notes = evaluateCompetingLoadNotes({
      registry: reg,
      bounds,
      view: {
        presentItems: res.presentItems,
        usableItems: res.usableItems,
        placedTypes: res.placedTypes,
        admittedOps: res.admittedOps,
        operationalMachines: res.operationalMachines,
        runnableVehicles: res.runnableVehicles,
        drawableLiquids: res.drawableLiquids,
        transferableLiquids: res.readView.transferableLiquids,
        itemFilledLiquids: res.readView.itemFilledLiquids,
        litLights: res.litLights,
        itemCharge: res.itemCharge,
        achievableSkillLevels: res.achievableSkillLevels,
        mayHaveTwo: res.mayHaveTwo,
        handheldToolLevel: () => 0,
        stationQualityLevel: () => 0,
        mayReach: res.mayReach,
        queryGoal: res.queryGoal,
      },
      targets: ['fx_machine'],
      competingLoads: ['fx_competing_load'],
    });
    expect(notes.length).toBe(1);
    expect(notes[0]!.target).toBe('fx_machine');
  });

  it('connects built machines inside building wiring without a cable and requires a cable between separate grids', () => {
    const reg = baseRegistry();
    makePowerFixture(reg);
    addRecipe(reg, 'fx_build_machine', {
      result: { entity: 'fx_machine', count: 1 },
      components: [],
    });

    // 1. Built machine joins wired grid 'g_bldg' without needing any cable.
    const wiredBounds = createWorldBounds();
    wiredBounds.power.wiredGrids.add('g_bldg');
    (wiredBounds.power as { hasWiredRegion: boolean }).hasWiredRegion = true;
    addPlacedToBounds(wiredBounds, {
      furniture: 'fx_source',
      count: 1,
      removable: false,
      nonEssential: true,
      origin: 't',
    });
    wiredBounds.power.authoredDevices.set('d_src', {
      id: 'd_src',
      furniture: 'fx_source',
      grid: 'g_bldg',
      unwired: false,
      wear: 0,
      stored: undefined,
      fixed: true,
      origin: 't',
    });
    const builtRes = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: wiredBounds,
        startingKnownRecipes: new Set(['fx_build_machine', 'fx_machine_job']),
      }),
    );
    expect(builtRes.operationalMachines.has('fx_machine')).toBe(true);

    // 2. Fixed authored machine on separate grid 'g2' needs a reachable cable to reach source on 'g1'.
    const sepBounds = createWorldBounds();
    sepBounds.power.wiredGrids.add('g1');
    sepBounds.power.wiredGrids.add('g2');
    addPlacedToBounds(sepBounds, {
      furniture: 'fx_source',
      count: 1,
      removable: false,
      nonEssential: true,
      origin: 't',
    });
    addPlacedToBounds(sepBounds, {
      furniture: 'fx_machine',
      count: 1,
      removable: false,
      nonEssential: true,
      origin: 't',
    });
    sepBounds.power.authoredDevices.set('d_src', {
      id: 'd_src',
      furniture: 'fx_source',
      grid: 'g1',
      unwired: false,
      wear: 0,
      stored: undefined,
      fixed: true,
      origin: 't',
    });
    sepBounds.power.authoredDevices.set('d_mach', {
      id: 'd_mach',
      furniture: 'fx_machine',
      grid: 'g2',
      unwired: false,
      wear: 0,
      stored: undefined,
      fixed: true,
      origin: 't',
    });

    const noCable = computeClosure(
      buildWorldClosureInput({ registry: reg, bounds: sepBounds, startingKnownRecipes: new Set(['fx_machine_job']) }),
    );
    expect(noCable.operationalMachines.has('fx_machine')).toBe(false);
    expect(noCable.admittedRecipes.has('fx_machine_job')).toBe(false);

    addItemToBounds(sepBounds, { type: 'fx_cable_item', count: 1, origin: 'test' });
    const withCable = computeClosure(
      buildWorldClosureInput({ registry: reg, bounds: sepBounds, startingKnownRecipes: new Set(['fx_machine_job']) }),
    );
    expect(withCable.operationalMachines.has('fx_machine')).toBe(true);
    expect(withCable.admittedRecipes.has('fx_machine_job')).toBe(true);
  });

  it('evaluates housing failure states separately, checks noncritical requirements, and forbids self-sparing', () => {
    const reg = baseRegistry();
    makePowerFixture(reg);
    addItem(reg, 'fx_part_a');
    addItem(reg, 'fx_part_b');

    reg.partBlueprints.set('fx_housing_bp', {
      id: 'fx_housing_bp',
      slots: [
        {
          id: 'slot_a',
          name: 'Slot A',
          accepts: ['fx_part_a'],
          initial: { item: 'fx_part_a', condition: [1, 1] },
          failed: { item: 'fx_part_a', condition: [0, 0] },
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
        {
          id: 'slot_b',
          name: 'Slot B',
          accepts: ['fx_part_b'],
          initial: { item: 'fx_part_b', condition: [1, 1] },
          failed: { item: 'fx_part_b', condition: [0, 0] },
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
      failure: { among: ['slot_a', 'slot_b'] },
    });
    addFurniture(reg, 'fx_housing_gen', {
      takeApart: { parts: 'fx_housing_bp' },
      power: {
        device: 'fx_supply_500',
        fuelLitres: 0,
        enabled: true,
        requires: [
          { slot: 'slot_a', parts: ['fx_part_a'], minimum: 0.5, critical: true },
          { slot: 'slot_b', parts: ['fx_part_b'], minimum: 0.5 },
        ],
      },
    });

    // 1. One housing, zero external spares:
    //    - Neither failure state is restorable without a spare (proves states are NOT unioned & noncritical slot_b IS checked!).
    //    - Harvesting slot_a's initial part from THIS housing cannot act as its own spare!
    const oneHousing = createWorldBounds();
    oneHousing.power.wiredGrids.add('g1');
    addPlacedToBounds(oneHousing, {
      furniture: 'fx_housing_gen',
      count: 1,
      removable: false,
      nonEssential: true,
      origin: 't',
    });
    addPlacedToBounds(oneHousing, {
      furniture: 'fx_machine',
      count: 1,
      removable: false,
      nonEssential: true,
      origin: 't',
    });
    oneHousing.power.authoredDevices.set('d_h1', {
      id: 'd_h1',
      furniture: 'fx_housing_gen',
      grid: 'g1',
      unwired: false,
      wear: 0,
      stored: undefined,
      fixed: true,
      origin: 't',
    });
    oneHousing.power.authoredDevices.set('d_mach', {
      id: 'd_mach',
      furniture: 'fx_machine',
      grid: 'g1',
      unwired: false,
      wear: 0,
      stored: undefined,
      fixed: true,
      origin: 't',
    });
    const resOne = computeClosure(
      buildWorldClosureInput({ registry: reg, bounds: oneHousing, startingKnownRecipes: new Set(['fx_machine_job']) }),
    );
    expect(resOne.operationalMachines.has('fx_machine')).toBe(false);

    // 2. Two independent identical housings: one can donate a healthy part to restore the other!
    const twoHousings = createWorldBounds();
    twoHousings.power.wiredGrids.add('g1');
    addPlacedToBounds(twoHousings, {
      furniture: 'fx_housing_gen',
      count: 2,
      removable: false,
      nonEssential: true,
      origin: 't',
    });
    addPlacedToBounds(twoHousings, {
      furniture: 'fx_machine',
      count: 1,
      removable: false,
      nonEssential: true,
      origin: 't',
    });
    twoHousings.power.authoredDevices.set('d_h1', {
      id: 'd_h1',
      furniture: 'fx_housing_gen',
      grid: 'g1',
      unwired: false,
      wear: 0,
      stored: undefined,
      fixed: true,
      origin: 't',
    });
    twoHousings.power.authoredDevices.set('d_mach', {
      id: 'd_mach',
      furniture: 'fx_machine',
      grid: 'g1',
      unwired: false,
      wear: 0,
      stored: undefined,
      fixed: true,
      origin: 't',
    });
    const resTwo = computeClosure(
      buildWorldClosureInput({ registry: reg, bounds: twoHousings, startingKnownRecipes: new Set(['fx_machine_job']) }),
    );
    expect(resTwo.operationalMachines.has('fx_machine')).toBe(true);
  });

  it('applies tool energy, sharpening wheel exception, stationary chargers, and vehicle-engine charging', () => {
    const reg = baseRegistry();
    makePowerFixture(reg);
    addLiquid(reg, 'fx_gas');
    addItem(reg, 'fx_blade');
    const heavySample = [...reg.items.values()].find((i) => partNeedsLiftingGear(reg, i.id));
    expect(heavySample).toBeDefined();
    addItem(reg, 'fx_cell', {
      consumable: {
        capacity: 100,
        rechargeable: { microjoulesPerCharge: 3_600_000_000 },
      },
      vehicle: { capabilities: ['battery'], obstruction: NO_OBSTRUCTION },
    });
    // Heavy battery uses a model exceeding the default/battery hand-lifting limit so partNeedsLiftingGear is true.
    addItem(reg, 'fx_heavy_cell', {
      model: heavySample!.model,
      consumable: {
        capacity: 100,
        rechargeable: { microjoulesPerCharge: 3_600_000_000 },
      },
      vehicle: {
        capabilities: [...new Set([...heavySample!.vehicle!.capabilities, 'battery' as const])],
        obstruction: NO_OBSTRUCTION,
      },
    });
    expect(partNeedsLiftingGear(reg, 'fx_heavy_cell')).toBe(true);
    addItem(reg, 'fx_drill', {
      tool: { qualities: { fxDrill: 1 } },
      consumableSlot: {
        accepts: ['fx_cell', 'fx_heavy_cell'],
        swapSimSeconds: simSeconds(1),
        drainPerGameHour: gamePerHour(600),
      },
    });
    addItem(reg, 'fx_zero_draw_tool', {
      tool: { qualities: { fxZero: 1 } },
      consumableSlot: {
        accepts: ['fx_cell'],
        swapSimSeconds: simSeconds(1),
        drainPerGameHour: gamePerHour(0),
      },
    });
    addFurniture(reg, 'fx_charger', {
      container: { accepts: ['fx_cell'], pockets: [{ grid: [2, 2], handlingSimSeconds: simSeconds(1) }] },
      charger: { pocket: 0, efficiency: 0.9 },
      power: { device: 'fx_load_300', fuelLitres: 0, enabled: true },
    });
    addFurniture(reg, 'fx_unpowered_wheel', {
      workstation: { id: 'fx_wheel_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fx_load_400', fuelLitres: 0, enabled: true },
    });
    addRecipe(reg, 'fx_drill_job', {
      result: { item: 'fx_out', count: 1 },
      timeGameMinutes: gameMinutes(5),
      qualities: { fxDrill: 1 },
    });
    addRecipe(reg, 'fx_zero_job', {
      result: { item: 'fx_out', count: 1 },
      timeGameMinutes: gameMinutes(5),
      qualities: { fxZero: 1 },
    });
    addRecipe(reg, 'fx_sharpen_job', {
      activation: 'sharpen',
      result: { item: 'fx_blade', count: 1 },
      workstation: 'fx_wheel_ws',
      repair: { skill: 'crafting', amount: 0.2, perSkill: 0 },
      qualities: {},
    });

    // 1. Zero-draw tool with empty slot passes; unpowered machine used as sharpening wheel with empty qualities passes.
    const zeroBounds = createWorldBounds();
    addItemToBounds(zeroBounds, { type: 'fx_zero_draw_tool', count: 1, origin: 't' });
    addItemToBounds(zeroBounds, { type: 'fx_blade', count: 1, minCondition: 0.5, maxCondition: 0.5, origin: 't' });
    addPlacedToBounds(zeroBounds, {
      furniture: 'fx_unpowered_wheel',
      count: 1,
      removable: false,
      nonEssential: true,
      origin: 't',
    });
    zeroBounds.power.authoredDevices.set('d_wheel', {
      id: 'd_wheel',
      furniture: 'fx_unpowered_wheel',
      grid: 'g_dead',
      unwired: false,
      wear: 0,
      stored: undefined,
      fixed: true,
      origin: 't',
    });
    const zeroRes = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: zeroBounds,
        startingKnownRecipes: new Set(['fx_zero_job', 'fx_sharpen_job']),
      }),
    );
    expect(zeroRes.admittedRecipes.has('fx_zero_job')).toBe(true);
    expect(zeroRes.admittedRecipes.has('fx_sharpen_job')).toBe(true);

    // 2. Positive-but-insufficient charge (10 < 50 needed for 5 min * 600/hr) fails without charger/engine.
    const lowChargeBounds = createWorldBounds();
    addItemToBounds(lowChargeBounds, { type: 'fx_drill', count: 1, origin: 't' });
    addItemToBounds(lowChargeBounds, { type: 'fx_cell', count: 1, maxCharge: 10, origin: 't' });
    const lowRes = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: lowChargeBounds,
        startingKnownRecipes: new Set(['fx_drill_job']),
      }),
    );
    expect(lowRes.admittedRecipes.has('fx_drill_job')).toBe(false);

    // 3. Adding a serviced stationary charger raises cell charge to full -> fx_drill_job passes.
    const chargedBounds = createWorldBounds();
    chargedBounds.power.wiredGrids.add('g_chg');
    addItemToBounds(chargedBounds, { type: 'fx_drill', count: 1, origin: 't' });
    addItemToBounds(chargedBounds, { type: 'fx_cell', count: 1, maxCharge: 0, origin: 't' });
    addPlacedToBounds(chargedBounds, {
      furniture: 'fx_source',
      count: 1,
      removable: false,
      nonEssential: true,
      origin: 't',
    });
    addPlacedToBounds(chargedBounds, {
      furniture: 'fx_charger',
      count: 1,
      removable: false,
      nonEssential: true,
      origin: 't',
    });
    chargedBounds.power.authoredDevices.set('d_s', {
      id: 'd_s',
      furniture: 'fx_source',
      grid: 'g_chg',
      unwired: false,
      wear: 0,
      stored: undefined,
      fixed: true,
      origin: 't',
    });
    chargedBounds.power.authoredDevices.set('d_c', {
      id: 'd_c',
      furniture: 'fx_charger',
      grid: 'g_chg',
      unwired: false,
      wear: 0,
      stored: undefined,
      fixed: true,
      origin: 't',
    });
    const chargedRes = computeClosure(
      buildWorldClosureInput({ registry: reg, bounds: chargedBounds, startingKnownRecipes: new Set(['fx_drill_job']) }),
    );
    expect(chargedRes.admittedRecipes.has('fx_drill_job')).toBe(true);

    // 4. Vehicle engine charges a removable battery -> passes, while a lifting-gear battery cannot be removed -> fails!
    addItem(reg, 'fx_seat', { vehicle: { capabilities: ['seat'], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_eng', {
      vehicle: {
        capabilities: ['power'],
        obstruction: NO_OBSTRUCTION,
        engine: {
          idleRevs: 800,
          redlineRevs: 6000,
          torqueCurve: [
            [800, 100],
            [6000, 100],
          ],
          brakingNm: 20,
          startSimSeconds: simSeconds(1),
          fuel: 'fx_gas',
          idleLitresPerSimHour: 0.5,
          litresPerKilowattHour: 0.3,
          startWattHours: 1,
          chargingWatts: 500,
        },
      },
    });
    addItem(reg, 'fx_tank', {
      vessel: {
        capacityMicrolitres: 5000,
        accepts: ['fx_gas'],
        pour: POUR,
        initialContents: { kind: 'filled', liquid: 'fx_gas', volumeMicrolitres: 2000 },
      },
      vehicle: { capabilities: ['fuel'], obstruction: NO_OBSTRUCTION },
    });
    reg.vehicleBlueprints.set('fx_veh_chg_ok', {
      id: 'fx_veh_chg_ok',
      name: 'Removable Bat Car',
      fittings: [
        { id: 'seat', part: 'fx_seat', at: [0, 0, 0], supportedBy: [] },
        { id: 'eng', part: 'fx_eng', at: [0, 0, 0], supportedBy: [] },
        { id: 'tank', part: 'fx_tank', at: [0, 0, 0], supportedBy: [] },
        {
          id: 'bat',
          part: 'fx_cell',
          at: [0, 0, 0],
          supportedBy: [],
          service: { mount: 'fx_bat_mount', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
      ],
    });
    reg.vehicleBlueprints.set('fx_veh_chg_heavy', {
      id: 'fx_veh_chg_heavy',
      name: 'Heavy Bat Car',
      fittings: [
        { id: 'seat', part: 'fx_seat', at: [0, 0, 0], supportedBy: [] },
        { id: 'eng', part: 'fx_eng', at: [0, 0, 0], supportedBy: [] },
        { id: 'tank', part: 'fx_tank', at: [0, 0, 0], supportedBy: [] },
        {
          id: 'bat',
          part: 'fx_heavy_cell',
          at: [0, 0, 0],
          supportedBy: [],
          service: { mount: 'fx_bat_mount', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
      ],
    });

    const vehOkBounds = createWorldBounds();
    addItemToBounds(vehOkBounds, { type: 'fx_drill', count: 1, origin: 't' });
    addVehicleToBounds(vehOkBounds, { blueprint: 'fx_veh_chg_ok', charge: { bat: 0.1 } }, 1);
    const vehOkRes = computeClosure(
      buildWorldClosureInput({ registry: reg, bounds: vehOkBounds, startingKnownRecipes: new Set(['fx_drill_job']) }),
    );
    expect(vehOkRes.admittedRecipes.has('fx_drill_job')).toBe(true);

    const vehHeavyBounds = createWorldBounds();
    addItemToBounds(vehHeavyBounds, { type: 'fx_drill', count: 1, origin: 't' });
    addVehicleToBounds(vehHeavyBounds, { blueprint: 'fx_veh_chg_heavy', charge: { bat: 0.1 } }, 1);
    const vehHeavyRes = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: vehHeavyBounds,
        startingKnownRecipes: new Set(['fx_drill_job']),
      }),
    );
    expect(vehHeavyRes.admittedRecipes.has('fx_drill_job')).toBe(false);
  });

  it('reconsiders skill-dependent tool-fuel admissions in both operation orders when skills improve (Finding 3)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const baseCrafting = structuredClone(reg.skills.get('crafting')!);
    reg.skills.set('crafting', { ...baseCrafting, training: { ...baseCrafting.training, craftingTierOffset: 3 } });
    const prog = structuredClone(claimed(reg.skillProgression, 'progression')!);
    reg.skillProgression.set(prog.id, { ...prog, practicePerLevel: 10 });
    addItem(reg, 'fx_train_mat3');
    addItem(reg, 'fx_train_out3');
    addItem(reg, 'fx_drill_out3');
    addItem(reg, 'fx_small_cell3', { consumable: { capacity: 20 } });
    addItem(reg, 'fx_skill_drill3', {
      tool: { qualities: { fxDrill3: 1 } },
      consumableSlot: { accepts: ['fx_small_cell3'], swapSimSeconds: simSeconds(1), drainPerGameHour: gamePerHour(60) },
    });
    // At skill 0: duration = 22 min (needs 22 charge > 20). At skill 1: duration = 22 / 1.1 = 20 min (fits 20 charge).
    addRecipe(reg, 'fx_drill_job3', {
      result: { item: 'fx_drill_out3', count: 1 },
      timeGameMinutes: gameMinutes(22),
      skills: { crafting: 0 },
      qualities: { fxDrill3: 1 },
      components: [],
    });
    addRecipe(reg, 'fx_train_job3', {
      result: { item: 'fx_train_out3', count: 1 },
      timeGameMinutes: gameMinutes(20),
      skills: { crafting: 0 },
      qualities: {},
      components: [[{ item: 'fx_train_mat3', count: 1 }]],
    });

    const runOrder = (reverseOps: boolean, withTrainMat: boolean) => {
      const bounds = createWorldBounds();
      addItemToBounds(bounds, { type: 'fx_skill_drill3', count: 1, origin: 'test' });
      addItemToBounds(bounds, { type: 'fx_small_cell3', count: 1, maxCharge: 20, origin: 'test' });
      if (withTrainMat) {
        addItemToBounds(bounds, { type: 'fx_train_mat3', count: 1, origin: 'test' });
      }
      const input = buildWorldClosureInput({
        registry: reg,
        bounds,
        startingKnownRecipes: new Set(['fx_drill_job3', 'fx_train_job3']),
      });
      const operations = reverseOps ? [...input.operations].reverse() : input.operations;
      return computeClosure({ ...input, operations });
    };

    // Negative control: without training material, skill stays 0 and cell cannot cover level-0 duration.
    expect(runOrder(false, false).admittedRecipes.has('fx_drill_job3')).toBe(false);
    // Positive controls: both operation orders reconsider and admit fx_drill_job3 after crafting reaches level 1.
    expect(runOrder(false, true).admittedRecipes.has('fx_drill_job3')).toBe(true);
    expect(runOrder(true, true).admittedRecipes.has('fx_drill_job3')).toBe(true);
  });

  it('scales multiple identical crafted producers to meet consumer load with a runtime PowerNetwork control (Finding 11)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_gen_kit11');
    addItem(reg, 'fx_out11');
    reg.powerDevices.set('fx_small_gen11', {
      id: 'fx_small_gen11',
      kind: 'inexhaustible',
      priority: 1,
      outputWatts: 350,
    });
    reg.powerDevices.set('fx_heavy_load11', {
      id: 'fx_heavy_load11',
      kind: 'consumer',
      priority: 1,
      demandWatts: 600,
    });
    addFurniture(reg, 'fx_gen_f11', {
      power: { device: 'fx_small_gen11', fuelLitres: 0, enabled: true },
    });
    addFurniture(reg, 'fx_mach_f11', {
      workstation: { id: 'fx_ws11', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fx_heavy_load11', fuelLitres: 0, enabled: true },
    });
    addRecipe(reg, 'fx_build_gen11', {
      result: { entity: 'fx_gen_f11', count: 1 },
      components: [[{ item: 'fx_gen_kit11', count: 1 }]],
    });
    addRecipe(reg, 'fx_mach_job11', {
      workstation: 'fx_ws11',
      result: { item: 'fx_out11', count: 1 },
      components: [],
    });

    // Runtime PowerNetwork control: 1 producer (350W) refuses 600W consumer, 2 identical producers (700W) serve it.
    const tuning = claimed(reg.powerTuning, 'power')!;
    const makeRuntimeNet = (producers: number) => {
      const devices = [
        {
          id: 'mach',
          type: 'fx_heavy_load11',
          enabled: true,
          fuelUnits: 0,
          storedMicrojoules: 0,
          powered: false,
          restartBlocked: false,
          running: false,
          starts: 0,
        },
        ...Array.from({ length: producers }, (_, i) => ({
          id: `gen${i}`,
          type: 'fx_small_gen11',
          enabled: true,
          fuelUnits: 0,
          storedMicrojoules: 0,
          powered: false,
          restartBlocked: false,
          running: false,
          starts: 0,
        })),
      ];
      const links = Array.from({ length: producers }, (_, i) => ({ from: 'mach', to: `gen${i}` }));
      const net = new PowerNetwork(
        { registry: reg, tuning, cycle: BASE_DAY_CYCLE, clock: BASE_CLOCK, available: () => true },
        { atGameMilliseconds: 0, devices, links },
      );
      net.rebalance();
      return net.wouldServe('mach');
    };
    expect(makeRuntimeNet(1)).toBe(false);
    expect(makeRuntimeNet(2)).toBe(true);

    const runWithKits = (kits: number) => {
      const bounds = createWorldBounds();
      bounds.power.wiredGrids.add('g11');
      (bounds.power as { hasWiredRegion: boolean }).hasWiredRegion = true;
      bounds.power.authoredDevices.set('g11:mach', {
        id: 'g11:mach',
        furniture: 'fx_mach_f11',
        grid: 'g11',
        unwired: false,
        stored: undefined,
        wear: 0,
        fixed: true,
        origin: 'test',
      });
      addPlacedToBounds(bounds, {
        furniture: 'fx_mach_f11',
        count: 1,
        removable: false,
        nonEssential: false,
        origin: 'test',
      });
      addItemToBounds(bounds, { type: 'fx_gen_kit11', count: kits, origin: 'test' });
      return computeClosure(
        buildWorldClosureInput({
          registry: reg,
          bounds,
          startingKnownRecipes: new Set(['fx_build_gen11', 'fx_mach_job11']),
        }),
      );
    };

    // Negative control: 1 craftable producer cannot serve 600W.
    const oneKit = runWithKits(1);
    expect(oneKit.operationalMachines.has('fx_mach_f11')).toBe(false);
    expect(oneKit.admittedRecipes.has('fx_mach_job11')).toBe(false);

    // Positive control: 2 craftable identical producers serve 600W and admit the machine recipe.
    const twoKits = runWithKits(2);
    expect(twoKits.operationalMachines.has('fx_mach_f11')).toBe(true);
    expect(twoKits.admittedRecipes.has('fx_mach_job11')).toBe(true);
  });
});

const addLiquid = (reg: Registry, id: string): void => {
  const sample = structuredClone(reg.liquids.values().next().value!);
  reg.liquids.set(id, { ...sample, id, name: id });
};
