import type { FurnitureDef, ItemDef, RecipeDef, Registry } from '@skelly/engine/content';
import { isBodyDoor } from '@skelly/engine/internal/core/blockEntities.ts';
import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import { housingContentIssues } from '@skelly/engine/internal/core/housing.ts';
import { PowerNetwork } from '@skelly/engine/internal/core/power.ts';
import {
  addItemToBounds,
  addPlacedToBounds,
  addVehicleToBounds,
  boundPoolDraws,
  createWorldBounds,
  mergeWorldBounds,
  scaleWorldBounds,
} from '@skelly/engine/internal/core/reachability/bounds.ts';
import { computeClosure } from '@skelly/engine/internal/core/reachability/closure.ts';
import { diagnoseRecipes } from '@skelly/engine/internal/core/reachability/diagnostics.ts';
import { evaluateCompetingLoadNotes } from '@skelly/engine/internal/core/reachability/power.ts';
import { buildWorldClosureInput, foldSiteBounds } from '@skelly/engine/internal/core/reachability/siteFold.ts';
import { partNeedsLiftingGear } from '@skelly/engine/internal/core/reachability/staticIndex.ts';
import { FurnitureSchema, PartBlueprintSchema } from '@skelly/engine/internal/core/schema/furniture.ts';
import { gameMinutes, gamePerHour, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { safeParse } from 'valibot';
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
    mount: undefined,
    door: undefined,
    window: undefined,
    climbable: undefined,
    scenarioGoal: undefined,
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
    expect(noCable.getInternalError()).toBeUndefined();
    expect(noCable.operationalMachines.has('fx_machine')).toBe(false);
    expect(noCable.admittedRecipes.has('fx_machine_job')).toBe(false);

    addItemToBounds(sepBounds, { type: 'fx_cable_item', count: 1, origin: 'test' });
    const withCable = computeClosure(
      buildWorldClosureInput({ registry: reg, bounds: sepBounds, startingKnownRecipes: new Set(['fx_machine_job']) }),
    );
    expect(withCable.operationalMachines.has('fx_machine')).toBe(true);
    expect(withCable.admittedRecipes.has('fx_machine_job')).toBe(true);
  });

  it('evaluates housing failure states separately, checks noncritical requirements, and forbids self-sparing (Advisory F)', () => {
    const reg = baseRegistry();
    makePowerFixture(reg);
    addItem(reg, 'fx_part_a');
    addItem(reg, 'fx_part_b');
    addItem(reg, 'fx_part_alt');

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
          { slot: 'slot_b', parts: ['fx_part_b'], minimum: 0.5, critical: true },
        ],
      },
    });
    // Separate legal housing testing a noncritical requirement: slot_nc starts healthy with fx_part_a,
    // fails critically on fx_part_a@0, and also requires noncritical fx_part_a >= 0.8 (so fx_part_alt alone fails!).
    reg.partBlueprints.set('fx_noncrit_bp', {
      id: 'fx_noncrit_bp',
      slots: [
        {
          id: 'slot_nc',
          name: 'Slot NC',
          accepts: ['fx_part_a', 'fx_part_alt'],
          initial: { item: 'fx_part_a', condition: [1, 1] },
          failed: { item: 'fx_part_a', condition: [0, 0] },
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
      failure: { among: ['slot_nc'] },
    });
    addFurniture(reg, 'fx_noncrit_gen', {
      takeApart: { parts: 'fx_noncrit_bp' },
      power: {
        device: 'fx_supply_500',
        fuelLitres: 0,
        enabled: true,
        requires: [
          { slot: 'slot_nc', parts: ['fx_part_a', 'fx_part_alt'], minimum: 0.5, critical: true },
          { slot: 'slot_nc', parts: ['fx_part_a'], minimum: 0.8 },
        ],
      },
    });
    expect(housingContentIssues(reg)).toEqual([]);

    // 1. One housing, zero external spares: neither failure state is restorable & self-sparing is forbidden.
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
    expect(resOne.getInternalError()).toBeUndefined();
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
    expect(resTwo.getInternalError()).toBeUndefined();
    expect(resTwo.operationalMachines.has('fx_machine')).toBe(true);

    // 3. Noncritical requirement check on a legal housing: fx_part_alt satisfies critical only -> rejected; fx_part_a passes.
    const runNonCrit = (spare: string) => {
      const b = createWorldBounds();
      b.power.wiredGrids.add('g_nc');
      addPlacedToBounds(b, {
        furniture: 'fx_noncrit_gen',
        count: 1,
        removable: false,
        nonEssential: true,
        origin: 't',
      });
      addPlacedToBounds(b, { furniture: 'fx_machine', count: 1, removable: false, nonEssential: true, origin: 't' });
      b.power.authoredDevices.set('d_nc', {
        id: 'd_nc',
        furniture: 'fx_noncrit_gen',
        grid: 'g_nc',
        unwired: false,
        wear: 0,
        stored: undefined,
        fixed: true,
        origin: 't',
      });
      b.power.authoredDevices.set('d_ncm', {
        id: 'd_ncm',
        furniture: 'fx_machine',
        grid: 'g_nc',
        unwired: false,
        wear: 0,
        stored: undefined,
        fixed: true,
        origin: 't',
      });
      addItemToBounds(b, { type: spare, count: 1, origin: 't' });
      return computeClosure(buildWorldClosureInput({ registry: reg, bounds: b }));
    };
    const altOnly = runNonCrit('fx_part_alt');
    expect(altOnly.getInternalError()).toBeUndefined();
    expect(altOnly.operationalMachines.has('fx_machine')).toBe(false);
    const fullPart = runNonCrit('fx_part_a');
    expect(fullPart.getInternalError()).toBeUndefined();
    expect(fullPart.operationalMachines.has('fx_machine')).toBe(true);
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
    addItemToBounds(lowChargeBounds, { type: 'fx_cell', count: 1, maxCharge: 10 * 3_600_000_000, origin: 't' });
    const lowRes = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: lowChargeBounds,
        startingKnownRecipes: new Set(['fx_drill_job']),
      }),
    );
    expect(lowRes.getInternalError()).toBeUndefined();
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
    expect(vehHeavyRes.getInternalError()).toBeUndefined();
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
    const noTrain = runOrder(false, false);
    expect(noTrain.getInternalError()).toBeUndefined();
    expect(noTrain.admittedRecipes.has('fx_drill_job3')).toBe(false);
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
    expect(oneKit.getInternalError()).toBeUndefined();
    expect(oneKit.operationalMachines.has('fx_mach_f11')).toBe(false);
    expect(oneKit.admittedRecipes.has('fx_mach_job11')).toBe(false);

    // Positive control: 2 craftable identical producers serve 600W and admit the machine recipe.
    const twoKits = runWithKits(2);
    expect(twoKits.operationalMachines.has('fx_mach_f11')).toBe(true);
    expect(twoKits.admittedRecipes.has('fx_mach_job11')).toBe(true);
  });

  it('restores a single housing via repair-and-return of its own worn part without spares (R2 Finding 5)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_worn_core5');
    addItem(reg, 'fx_rep_kit5');
    reg.powerDevices.set('fx_sup5', { id: 'fx_sup5', kind: 'inexhaustible', priority: 1, outputWatts: 500 });
    reg.powerDevices.set('fx_load5', { id: 'fx_load5', kind: 'consumer', priority: 1, demandWatts: 200 });
    reg.partBlueprints.set('fx_bp5', {
      id: 'fx_bp5',
      slots: [
        {
          id: 'core',
          name: 'Core',
          accepts: ['fx_worn_core5'],
          initial: { item: 'fx_worn_core5', condition: [1, 1] },
          failed: { item: 'fx_worn_core5', condition: [0.3, 0.3] },
          service: { timeGameMinutes: gameMinutes(1), skills: {}, qualities: {} },
        },
      ],
      failure: { among: ['core'] },
    });
    addFurniture(reg, 'fx_hgen5', {
      takeApart: { parts: 'fx_bp5' },
      power: {
        device: 'fx_sup5',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'core', parts: ['fx_worn_core5'], minimum: 0.7, critical: true }],
      },
    });
    addFurniture(reg, 'fx_mach5', {
      workstation: { id: 'fx_ws5', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fx_load5', fuelLitres: 0, enabled: true },
    });
    addRecipe(reg, 'fx_rep_core5', {
      result: { item: 'fx_worn_core5', count: 1 },
      repair: { skill: 'crafting', amount: 0.5, perSkill: 0, ceiling: 'pristine' },
      skills: { crafting: 0 },
      components: [[{ item: 'fx_rep_kit5', count: 1 }]],
    });
    addRecipe(reg, 'fx_rep_low_ceil5', {
      result: { item: 'fx_worn_core5', count: 1 },
      repair: { skill: 'crafting', amount: 0.5, perSkill: 0 },
      skills: { crafting: 0 },
      components: [[{ item: 'fx_rep_kit5', count: 1 }]],
    });

    const run = (repairKits: number, known: readonly string[] = ['fx_rep_core5']) => {
      const bounds = createWorldBounds();
      bounds.power.wiredGrids.add('g5');
      addPlacedToBounds(bounds, { furniture: 'fx_hgen5', count: 1, removable: false, nonEssential: true, origin: 't' });
      addPlacedToBounds(bounds, { furniture: 'fx_mach5', count: 1, removable: false, nonEssential: true, origin: 't' });
      bounds.power.authoredDevices.set('d_h5', {
        id: 'd_h5',
        furniture: 'fx_hgen5',
        grid: 'g5',
        unwired: false,
        stored: undefined,
        wear: 0,
        fixed: true,
        origin: 't',
      });
      bounds.power.authoredDevices.set('d_m5', {
        id: 'd_m5',
        furniture: 'fx_mach5',
        grid: 'g5',
        unwired: false,
        stored: undefined,
        wear: 0,
        fixed: true,
        origin: 't',
      });
      if (repairKits > 0) {
        addItemToBounds(bounds, { type: 'fx_rep_kit5', count: repairKits, origin: 't' });
      }
      return computeClosure(
        buildWorldClosureInput({
          registry: reg,
          bounds,
          startingKnownRecipes: new Set(known),
        }),
      );
    };

    // Negative controls: 0 repair kits cannot restore the worn core, and default worn ceiling (0.6 < 0.7) cannot meet 0.7.
    const zeroKits = run(0);
    expect(zeroKits.getInternalError()).toBeUndefined();
    expect(zeroKits.operationalMachines.has('fx_mach5')).toBe(false);
    const lowCeil = run(1, ['fx_rep_low_ceil5']);
    expect(lowCeil.getInternalError()).toBeUndefined();
    expect(lowCeil.operationalMachines.has('fx_mach5')).toBe(false);
    // Positive control: with 1 repair kit and a pristine-ceiling repair, removing, repairing, and reinstalling restores it.
    const repaired = run(1);
    expect(repaired.getInternalError()).toBeUndefined();
    expect(repaired.operationalMachines.has('fx_mach5')).toBe(true);
  });

  it('preserves authored power producer multiplicity across scaling, pool bounds, and repeated assembly slots (R2 Finding 8)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    reg.powerDevices.set('fx_mov_gen8', { id: 'fx_mov_gen8', kind: 'inexhaustible', priority: 1, outputWatts: 300 });
    reg.powerDevices.set('fx_load500_8', { id: 'fx_load500_8', kind: 'consumer', priority: 1, demandWatts: 500 });
    addFurniture(reg, 'fx_gen_f8', {
      size: [1, 1, 1],
      power: { device: 'fx_mov_gen8', fuelLitres: 0, enabled: true },
    });
    addFurniture(reg, 'fx_mach_f8', {
      size: [1, 1, 1],
      workstation: { id: 'fx_ws8', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fx_load500_8', fuelLitres: 0, enabled: true },
    });

    // Runtime PowerNetwork control: 1x300W refuses 500W, 2x300W serves 500W.
    const tuning = claimed(reg.powerTuning, 'power')!;
    const runtimeServes = (copies: number) => {
      const devices = [
        {
          id: 'mach',
          type: 'fx_load500_8',
          enabled: true,
          fuelUnits: 0,
          storedMicrojoules: 0,
          powered: false,
          restartBlocked: false,
          running: false,
          starts: 0,
        },
        ...Array.from({ length: copies }, (_, i) => ({
          id: `g${i}`,
          type: 'fx_mov_gen8',
          enabled: true,
          fuelUnits: 0,
          storedMicrojoules: 0,
          powered: false,
          restartBlocked: false,
          running: false,
          starts: 0,
        })),
      ];
      const net = new PowerNetwork(
        { registry: reg, tuning, cycle: BASE_DAY_CYCLE, clock: BASE_CLOCK, available: () => true },
        {
          atGameMilliseconds: 0,
          devices,
          links: Array.from({ length: copies }, (_, i) => ({ from: 'mach', to: `g${i}` })),
        },
      );
      net.rebalance();
      return net.wouldServe('mach');
    };
    expect(runtimeServes(1)).toBe(false);
    expect(runtimeServes(2)).toBe(true);

    // 1. Repeated template via scaleWorldBounds and boundPoolDraws (no producer recipe).
    reg.templates.set('fx_gen_tpl8', {
      id: 'fx_gen_tpl8',
      lootContext: { tier: 'Tier1', usage: ['Industrial'] },
      size: [1, 1, 1],
      palette: { g: { furniture: 'fx_gen_f8' } },
      layers: [['g']],
    });
    reg.templates.set('fx_mach_tpl8', {
      id: 'fx_mach_tpl8',
      lootContext: { tier: 'Tier1', usage: ['Industrial'] },
      size: [1, 1, 1],
      palette: { m: { furniture: 'fx_mach_f8' } },
      layers: [['m']],
    });
    const sampleLayout = structuredClone(reg.layouts.values().next().value!);
    reg.layouts.set('fx_gen_lay8', {
      ...sampleLayout,
      id: 'fx_gen_lay8',
      buildings: [{ template: 'fx_gen_tpl8', position: [0, 0.5, 0], rotation: 0 }],
      vehicles: [],
      actors: [],
      hordes: [],
      showroom: undefined,
    });
    reg.layouts.set('fx_mach_lay8', {
      ...sampleLayout,
      id: 'fx_mach_lay8',
      buildings: [{ template: 'fx_mach_tpl8', position: [0, 0.5, 0], rotation: 0 }],
      vehicles: [],
      actors: [],
      hordes: [],
      showroom: undefined,
    });

    const oneGenBounds = foldSiteBounds(reg, 'fx_gen_lay8').bounds;
    const machBounds = foldSiteBounds(reg, 'fx_mach_lay8').bounds;
    expect(oneGenBounds.power.authoredDevices.size).toBe(1);
    expect(machBounds.power.authoredDevices.size).toBe(1);

    const evalWithGenBounds = (genB: ReturnType<typeof createWorldBounds>) => {
      const combined = createWorldBounds();
      mergeWorldBounds(combined, machBounds, 'add');
      mergeWorldBounds(combined, genB, 'add');
      return computeClosure(buildWorldClosureInput({ registry: reg, bounds: combined })).operationalMachines.has(
        'fx_mach_f8',
      );
    };
    expect(evalWithGenBounds(scaleWorldBounds(oneGenBounds, 1))).toBe(false);
    expect(evalWithGenBounds(scaleWorldBounds(oneGenBounds, 2))).toBe(true);
    expect(
      evalWithGenBounds(boundPoolDraws([{ weight: 1, atLeast: 0, atMost: undefined, bounds: oneGenBounds }], 2)),
    ).toBe(true);

    // 2. Repeated assembly slots placing the same piece on one assembly grid.
    const styleId = reg.mapStyles.keys().next().value!;
    reg.mapPieces.set('fx_gen_piece8', {
      id: 'fx_gen_piece8',
      lootContext: { tier: 'Tier1', usage: ['Industrial'] },
      size: [1, 1, 1],
      style: styleId,
      palette: { g: { furniture: 'fx_gen_f8' } },
      layers: [['g']],
      ownership: { layers: [['S']] },
      anchors: {},
      ports: [],
    });
    reg.mapPieces.set('fx_mach_piece8', {
      id: 'fx_mach_piece8',
      lootContext: { tier: 'Tier1', usage: ['Industrial'] },
      size: [1, 1, 1],
      style: styleId,
      palette: { m: { furniture: 'fx_mach_f8' } },
      layers: [['m']],
      ownership: { layers: [['S']] },
      anchors: {},
      ports: [],
    });
    reg.mapAssemblies.set('fx_asm8', {
      id: 'fx_asm8',
      lootContext: { tier: 'Tier1', usage: ['Industrial'] },
      size: [3, 1, 1],
      slots: [
        {
          id: 's0',
          at: [0, 0, 0],
          size: [1, 1, 1],
          turn: 0,
          choices: [{ ref: { kind: 'piece', id: 'fx_gen_piece8' }, weight: 1 }],
        },
        {
          id: 's1',
          at: [1, 0, 0],
          size: [1, 1, 1],
          turn: 0,
          choices: [{ ref: { kind: 'piece', id: 'fx_gen_piece8' }, weight: 1 }],
        },
        {
          id: 's2',
          at: [2, 0, 0],
          size: [1, 1, 1],
          turn: 0,
          choices: [{ ref: { kind: 'piece', id: 'fx_mach_piece8' }, weight: 1 }],
        },
      ],
      joins: [],
      anchors: {},
      ports: [],
    });
    reg.layouts.set('fx_asm_lay8', {
      ...sampleLayout,
      id: 'fx_asm_lay8',
      buildings: [{ template: 'fx_asm8', position: [0, 0.5, 0], rotation: 0 }],
      vehicles: [],
      actors: [],
      hordes: [],
      showroom: undefined,
    });
    const asmRes = computeClosure(
      buildWorldClosureInput({ registry: reg, bounds: foldSiteBounds(reg, 'fx_asm_lay8').bounds }),
    );
    expect(asmRes.operationalMachines.has('fx_mach_f8')).toBe(true);
  });

  it('surfaces scaled power rate overflow as reachability-internal instead of throwing uncaught (R2 Finding 9)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    reg.powerDevices.set('fx_huge_gen9', {
      id: 'fx_huge_gen9',
      kind: 'inexhaustible',
      priority: 1,
      outputWatts: 5_000_000_000_000,
    });
    reg.powerDevices.set('fx_huge_load9', {
      id: 'fx_huge_load9',
      kind: 'consumer',
      priority: 1,
      demandWatts: 6_000_000_000_000,
    });
    reg.powerDevices.set('fx_fit_load9', {
      id: 'fx_fit_load9',
      kind: 'consumer',
      priority: 1,
      demandWatts: 5_000_000_000_000,
    });
    addFurniture(reg, 'fx_huge_gen_f9', {
      power: { device: 'fx_huge_gen9', fuelLitres: 0, enabled: true },
    });
    addFurniture(reg, 'fx_huge_mach9', {
      workstation: { id: 'fx_huge_ws9', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fx_huge_load9', fuelLitres: 0, enabled: true },
    });
    addFurniture(reg, 'fx_fit_mach9a', {
      workstation: { id: 'fx_fit_ws9a', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fx_fit_load9', fuelLitres: 0, enabled: true },
    });
    addFurniture(reg, 'fx_fit_mach9b', {
      workstation: { id: 'fx_fit_ws9b', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fx_fit_load9', fuelLitres: 0, enabled: true },
    });

    // Overflow case: 2 x 5e12 W producer for a 6e12 W consumer exceeds exactUnits safe-integer limit -> reachability-internal.
    const overBounds = createWorldBounds();
    overBounds.power.wiredGrids.add('g9');
    addPlacedToBounds(overBounds, {
      furniture: 'fx_huge_gen_f9',
      count: 2,
      removable: false,
      nonEssential: true,
      origin: 't',
    });
    addPlacedToBounds(overBounds, {
      furniture: 'fx_huge_mach9',
      count: 1,
      removable: false,
      nonEssential: true,
      origin: 't',
    });
    overBounds.power.authoredDevices.set('d_gen9', {
      id: 'd_gen9',
      furniture: 'fx_huge_gen_f9',
      grid: 'g9',
      unwired: false,
      stored: undefined,
      wear: 0,
      fixed: false,
      count: 2,
      origin: 't',
    });
    overBounds.power.authoredDevices.set('d_mach9', {
      id: 'd_mach9',
      furniture: 'fx_huge_mach9',
      grid: 'g9',
      unwired: false,
      stored: undefined,
      wear: 0,
      fixed: true,
      count: 1,
      origin: 't',
    });
    const overInput = buildWorldClosureInput({ registry: reg, bounds: overBounds });
    const overClosure = computeClosure(overInput);
    expect(overClosure.getInternalError()?.reason).toBe('magnitude-limit');
    const overDiag = diagnoseRecipes({
      registry: reg,
      closureInput: overInput,
      closure: overClosure,
      diagnosedRecipeIds: [],
      mode: 'any-alternative',
      allowBooks: true,
    });
    expect(overDiag).toContainEqual(expect.objectContaining({ code: 'reachability-internal' }));

    // Control: two switchable 5e12 W consumers only need 1 x 5e12 W producer each -> no false overflow!
    const okBounds = createWorldBounds();
    okBounds.power.wiredGrids.add('g9ok');
    addPlacedToBounds(okBounds, {
      furniture: 'fx_huge_gen_f9',
      count: 2,
      removable: false,
      nonEssential: true,
      origin: 't',
    });
    addPlacedToBounds(okBounds, {
      furniture: 'fx_fit_mach9a',
      count: 1,
      removable: false,
      nonEssential: true,
      origin: 't',
    });
    addPlacedToBounds(okBounds, {
      furniture: 'fx_fit_mach9b',
      count: 1,
      removable: false,
      nonEssential: true,
      origin: 't',
    });
    okBounds.power.authoredDevices.set('d_gen9ok', {
      id: 'd_gen9ok',
      furniture: 'fx_huge_gen_f9',
      grid: 'g9ok',
      unwired: false,
      stored: undefined,
      wear: 0,
      fixed: false,
      count: 2,
      origin: 't',
    });
    okBounds.power.authoredDevices.set('d_m9a', {
      id: 'd_m9a',
      furniture: 'fx_fit_mach9a',
      grid: 'g9ok',
      unwired: false,
      stored: undefined,
      wear: 0,
      fixed: true,
      count: 1,
      origin: 't',
    });
    okBounds.power.authoredDevices.set('d_m9b', {
      id: 'd_m9b',
      furniture: 'fx_fit_mach9b',
      grid: 'g9ok',
      unwired: false,
      stored: undefined,
      wear: 0,
      fixed: true,
      count: 1,
      origin: 't',
    });
    const okClosure = computeClosure(buildWorldClosureInput({ registry: reg, bounds: okBounds }));
    expect(okClosure.getInternalError()).toBeUndefined();
    expect(okClosure.operationalMachines.has('fx_fit_mach9a')).toBe(true);
    expect(okClosure.operationalMachines.has('fx_fit_mach9b')).toBe(true);
  });

  it('admits 2-slot A<->B cross-slot housing exchange and repair-and-return while forbidding single-housing self-sparing (Option 1b, R4 Findings 2 & 7)', () => {
    const reg = baseRegistry();
    makePowerFixture(reg);
    addItem(reg, 'fx_x_a');
    addItem(reg, 'fx_x_b');
    addItem(reg, 'fx_x_repmat');

    // Legal housing fixture: slot s1 accepts only fx_x_a (seeded failure), slot s2 accepts [fx_x_a, fx_x_b]
    // and starts healthy with fx_x_a. With 1 loose fx_x_b, runtime moves fx_x_a from s2 -> s1 and puts fx_x_b in s2.
    reg.partBlueprints.set('fx_bp_xchg', {
      id: 'fx_bp_xchg',
      slots: [
        {
          id: 's1',
          name: 'Slot 1',
          accepts: ['fx_x_a'],
          initial: { item: 'fx_x_a', condition: [1, 1] },
          failed: { item: 'fx_x_a', condition: [0.1, 0.1] },
          service: { qualities: {}, skills: {}, timeGameMinutes: gameMinutes(1) },
        },
        {
          id: 's2',
          name: 'Slot 2',
          accepts: ['fx_x_a', 'fx_x_b'],
          initial: { item: 'fx_x_a', condition: [1, 1] },
          service: { qualities: {}, skills: {}, timeGameMinutes: gameMinutes(1) },
        },
      ],
      failure: { among: ['s1'] },
    });
    addFurniture(reg, 'fx_xchg_gen', {
      takeApart: { parts: 'fx_bp_xchg' },
      power: {
        device: 'fx_supply_500',
        fuelLitres: 0,
        enabled: true,
        requires: [
          { slot: 's1', parts: ['fx_x_a'], minimum: 0.5, critical: true },
          { slot: 's2', parts: ['fx_x_a', 'fx_x_b'], minimum: 0.5 },
        ],
      },
    });
    // Disjoint 2-slot legal housing (s1: fx_x_a, s2: fx_x_b) to prove missing-part rejection & repair-and-return.
    reg.partBlueprints.set('fx_bp_disj', {
      id: 'fx_bp_disj',
      slots: [
        {
          id: 's1',
          name: 'Slot 1',
          accepts: ['fx_x_a'],
          initial: { item: 'fx_x_a', condition: [1, 1] },
          failed: { item: 'fx_x_a', condition: [0.1, 0.1] },
          service: { qualities: {}, skills: {}, timeGameMinutes: gameMinutes(1) },
        },
        {
          id: 's2',
          name: 'Slot 2',
          accepts: ['fx_x_b'],
          initial: { item: 'fx_x_b', condition: [1, 1] },
          failed: { item: 'fx_x_b', condition: [0.1, 0.1] },
          service: { qualities: {}, skills: {}, timeGameMinutes: gameMinutes(1) },
        },
      ],
      failure: { among: ['s1', 's2'] },
    });
    addFurniture(reg, 'fx_disj_gen', {
      takeApart: { parts: 'fx_bp_disj' },
      power: {
        device: 'fx_supply_500',
        fuelLitres: 0,
        enabled: true,
        requires: [
          { slot: 's1', parts: ['fx_x_a'], minimum: 0.5, critical: true },
          { slot: 's2', parts: ['fx_x_b'], minimum: 0.5, critical: true },
        ],
      },
    });
    addFurniture(reg, 'fx_xchg_mach', {
      workstation: { id: 'fx_ws_xchg', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fx_load_400', fuelLitres: 0, enabled: true },
    });
    addRecipe(reg, 'fx_rep_x_a', {
      result: { item: 'fx_x_a', count: 1 },
      repair: { skill: 'crafting', amount: 0.6, perSkill: 0 },
      components: [[{ item: 'fx_x_repmat', count: 1 }]],
    });
    expect(housingContentIssues(reg)).toEqual([]);

    const runHousing = (opts: {
      readonly gen: string;
      readonly count?: number;
      readonly items?: readonly string[];
      readonly known?: readonly string[];
    }) => {
      const bounds = createWorldBounds();
      bounds.power.wiredGrids.add('g_x');
      addPlacedToBounds(bounds, {
        furniture: opts.gen,
        count: opts.count ?? 1,
        removable: false,
        nonEssential: true,
        origin: 't',
      });
      addPlacedToBounds(bounds, {
        furniture: 'fx_xchg_mach',
        count: 1,
        removable: false,
        nonEssential: true,
        origin: 't',
      });
      bounds.power.authoredDevices.set('d_xgen', {
        id: 'd_xgen',
        furniture: opts.gen,
        grid: 'g_x',
        unwired: false,
        stored: undefined,
        wear: 0,
        fixed: true,
        count: 1,
        origin: 't',
      });
      bounds.power.authoredDevices.set('d_xmach', {
        id: 'd_xmach',
        furniture: 'fx_xchg_mach',
        grid: 'g_x',
        unwired: false,
        stored: undefined,
        wear: 0,
        fixed: true,
        count: 1,
        origin: 't',
      });
      for (const item of opts.items ?? []) {
        addItemToBounds(bounds, { type: item, count: 1, origin: 't' });
      }
      return computeClosure(
        buildWorldClosureInput({
          registry: reg,
          bounds,
          startingKnownRecipes: new Set(opts.known ?? []),
        }),
      );
    };

    // 1. A<->B cross-slot exchange passes with 1 loose fx_x_b (no internal error).
    const xchg = runHousing({ gen: 'fx_xchg_gen', items: ['fx_x_b'] });
    expect(xchg.getInternalError()).toBeUndefined();
    expect(xchg.operationalMachines.has('fx_xchg_mach')).toBe(true);

    // 2. Single disjoint housing with zero spares fails (preserves :initial self-sparing prohibition).
    const noSpare = runHousing({ gen: 'fx_disj_gen' });
    expect(noSpare.getInternalError()).toBeUndefined();
    expect(noSpare.operationalMachines.has('fx_xchg_mach')).toBe(false);

    // 3. Independent donor housing (2 copies) restores the broken slot cleanly.
    const twoCopies = runHousing({ gen: 'fx_disj_gen', count: 2 });
    expect(twoCopies.getInternalError()).toBeUndefined();
    expect(twoCopies.operationalMachines.has('fx_xchg_mach')).toBe(true);

    // 4. Repair-and-return restores failed s1 on a single housing when repair material is present.
    const repaired = runHousing({ gen: 'fx_disj_gen', items: ['fx_x_repmat'], known: ['fx_rep_x_a'] });
    expect(repaired.getInternalError()).toBeUndefined();
    expect(repaired.operationalMachines.has('fx_xchg_mach')).toBe(true);
  });

  it('selects peak solar phase using exact integer milliwatts and flags solar rate overflow (R4 Finding 3)', () => {
    const reg = baseRegistry();
    makePowerFixture(reg);
    // Two solar devices whose float64 sum rounds identically at night and day (8_796_093_022_208.004 W),
    // while exact BigInt milliwatts differ by 1 mW: night = ...003 mW (< demand), day = ...004 mW (=== demand).
    const half = 4_398_046_511_104;
    reg.powerDevices.set('fx_sol_a', {
      id: 'fx_sol_a',
      kind: 'solar',
      priority: 1,
      outputWatts: { night: half, dawn: 0, day: half, dusk: 0 },
    });
    reg.powerDevices.set('fx_sol_b_ok', {
      id: 'fx_sol_b_ok',
      kind: 'solar',
      priority: 1,
      outputWatts: { night: half + 0.003, dawn: 0, day: half + 0.004, dusk: 0 },
    });
    reg.powerDevices.set('fx_sol_b_short', {
      id: 'fx_sol_b_short',
      kind: 'solar',
      priority: 1,
      outputWatts: { night: half + 0.003, dawn: 0, day: half + 0.003, dusk: 0 },
    });
    reg.powerDevices.set('fx_sol_overflow', {
      id: 'fx_sol_overflow',
      kind: 'solar',
      priority: 1,
      outputWatts: { night: 0, dawn: 0, day: 1e16, dusk: 0 },
    });
    reg.powerDevices.set('fx_sol_load', {
      id: 'fx_sol_load',
      kind: 'consumer',
      priority: 1,
      demandWatts: half * 2 + 0.004,
    });
    addFurniture(reg, 'fx_sol_a_f', { power: { device: 'fx_sol_a', fuelLitres: 0, enabled: true } });
    addFurniture(reg, 'fx_sol_b_ok_f', { power: { device: 'fx_sol_b_ok', fuelLitres: 0, enabled: true } });
    addFurniture(reg, 'fx_sol_b_short_f', { power: { device: 'fx_sol_b_short', fuelLitres: 0, enabled: true } });
    addFurniture(reg, 'fx_sol_ov_f', { power: { device: 'fx_sol_overflow', fuelLitres: 0, enabled: true } });
    addFurniture(reg, 'fx_sol_mach_f', {
      workstation: { id: 'fx_ws_sol', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fx_sol_load', fuelLitres: 0, enabled: true },
    });

    const runSolar = (secondSolar: string) => {
      const bounds = createWorldBounds();
      bounds.power.wiredGrids.add('g_sol');
      for (const furn of ['fx_sol_a_f', secondSolar, 'fx_sol_mach_f']) {
        addPlacedToBounds(bounds, { furniture: furn, count: 1, removable: false, nonEssential: true, origin: 't' });
        bounds.power.authoredDevices.set(`d_${furn}`, {
          id: `d_${furn}`,
          furniture: furn,
          grid: 'g_sol',
          unwired: false,
          stored: undefined,
          wear: 0,
          fixed: true,
          count: 1,
          origin: 't',
        });
      }
      return computeClosure(buildWorldClosureInput({ registry: reg, bounds }));
    };

    // Sanity check: naive float64 addition collapses night and day sums to the same float.
    expect(half + (half + 0.003)).toBe(half + (half + 0.004));

    // Positive control: BigInt peak selection picks day (...004 mW) and runs the machine cleanly.
    const exactOk = runSolar('fx_sol_b_ok_f');
    expect(exactOk.getInternalError()).toBeUndefined();
    expect(exactOk.operationalMachines.has('fx_sol_mach_f')).toBe(true);

    // Negative control: 1 mW short (...003 mW in all phases) refuses cleanly with no internal error.
    const shortRes = runSolar('fx_sol_b_short_f');
    expect(shortRes.getInternalError()).toBeUndefined();
    expect(shortRes.operationalMachines.has('fx_sol_mach_f')).toBe(false);

    // Overflow control: non-exact huge solar rate raises magnitude-limit instead of silent precision loss.
    const ovRes = runSolar('fx_sol_ov_f');
    expect(ovRes.getInternalError()?.reason).toBe('magnitude-limit');
    expect(ovRes.operationalMachines.has('fx_sol_mach_f')).toBe(false);
  });

  it('rejects non-round-tripping scaled power rates instead of over-crediting supply by one unit (R3 Finding 3)', () => {
    const reg = baseRegistry();
    makePowerFixture(reg);
    // 3 * 3_000_000_000_000.001 W = 9_000_000_000_000_003 mW, which rounds in float64 to 9_000_000_000_000.004 W!
    reg.powerDevices.set('fx_prec_gen_bad', {
      id: 'fx_prec_gen_bad',
      kind: 'inexhaustible',
      priority: 1,
      outputWatts: 3_000_000_000_000.001,
    });
    // 3 * 3_000_000_000_000.002 W = 9_000_000_000_000_006 mW -> exact float64 9_000_000_000_000.006 W (>= 9e12.004).
    reg.powerDevices.set('fx_prec_gen_ok', {
      id: 'fx_prec_gen_ok',
      kind: 'inexhaustible',
      priority: 1,
      outputWatts: 3_000_000_000_000.002,
    });
    reg.powerDevices.set('fx_prec_load', {
      id: 'fx_prec_load',
      kind: 'consumer',
      priority: 1,
      demandWatts: 9_000_000_000_000.004,
    });
    addFurniture(reg, 'fx_prec_gen_bad_f', { power: { device: 'fx_prec_gen_bad', fuelLitres: 0, enabled: true } });
    addFurniture(reg, 'fx_prec_gen_ok_f', { power: { device: 'fx_prec_gen_ok', fuelLitres: 0, enabled: true } });
    addFurniture(reg, 'fx_prec_mach', {
      workstation: { id: 'fx_ws_prec', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fx_prec_load', fuelLitres: 0, enabled: true },
    });

    const runWithGen = (genFurn: string) => {
      const bounds = createWorldBounds();
      bounds.power.wiredGrids.add('g_prec');
      addPlacedToBounds(bounds, { furniture: genFurn, count: 3, removable: false, nonEssential: true, origin: 't' });
      addPlacedToBounds(bounds, {
        furniture: 'fx_prec_mach',
        count: 1,
        removable: false,
        nonEssential: true,
        origin: 't',
      });
      bounds.power.authoredDevices.set('d_pgen', {
        id: 'd_pgen',
        furniture: genFurn,
        grid: 'g_prec',
        unwired: false,
        stored: undefined,
        wear: 0,
        fixed: true,
        count: 3,
        origin: 't',
      });
      bounds.power.authoredDevices.set('d_pmach', {
        id: 'd_pmach',
        furniture: 'fx_prec_mach',
        grid: 'g_prec',
        unwired: false,
        stored: undefined,
        wear: 0,
        fixed: true,
        count: 1,
        origin: 't',
      });
      return computeClosure(buildWorldClosureInput({ registry: reg, bounds }));
    };

    // Unrepresentable 1-unit rounding mismatch must NOT falsely serve the machine; it raises magnitude-limit.
    const bad = runWithGen('fx_prec_gen_bad_f');
    expect(bad.operationalMachines.has('fx_prec_mach')).toBe(false);
    expect(bad.getInternalError()?.reason).toBe('magnitude-limit');

    // Control: exact round-tripping aggregate rate serves the machine cleanly.
    const ok = runWithGen('fx_prec_gen_ok_f');
    expect(ok.getInternalError()).toBeUndefined();
    expect(ok.operationalMachines.has('fx_prec_mach')).toBe(true);
  });

  it('mints factory-filled vessel liquid when removing a seeded housing part and gates it on removal (R3 Finding 9)', () => {
    const reg = baseRegistry();
    makePowerFixture(reg);
    addLiquid(reg, 'fx_coolant9');
    addItem(reg, 'fx_hrem_tool9', { tool: { qualities: { fxHRem9: 1 } } });
    addItem(reg, 'fx_coolant_cart9', {
      vessel: {
        capacityMicrolitres: 500,
        accepts: ['fx_coolant9'],
        initialContents: { kind: 'filled', liquid: 'fx_coolant9', volumeMicrolitres: 500 },
      },
    });
    reg.partBlueprints.set('fx_bp_liq9', {
      id: 'fx_bp_liq9',
      slots: [
        {
          id: 'cartridge',
          name: 'Cartridge',
          accepts: ['fx_coolant_cart9'],
          initial: { item: 'fx_coolant_cart9', condition: [1, 1] },
          service: { qualities: { fxHRem9: 1 }, skills: {}, timeGameMinutes: gameMinutes(1) },
        },
      ],
    });
    const sampleFurn9 = structuredClone(reg.furniture.values().next().value!);
    addFurniture(reg, 'fx_liq_housing9', {
      breach: { ...sampleFurn9.breach, minimumStrength: 10_000 },
      takeApart: { parts: 'fx_bp_liq9' },
      power: {
        device: 'fx_supply_500',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'cartridge', parts: ['fx_coolant_cart9'] }],
      },
    });
    expect(housingContentIssues(reg)).toEqual([]);
    addRecipe(reg, 'fx_use_coolant9', {
      result: { item: 'fx_out', count: 1 },
      components: [[{ liquid: 'fx_coolant9', volumeMicrolitres: 500 }]],
    });
    addRecipe(reg, 'fx_too_much_coolant9', {
      result: { item: 'fx_out', count: 1 },
      components: [[{ liquid: 'fx_coolant9', volumeMicrolitres: 600 }]],
    });

    const run = (withTool: boolean) => {
      const bounds = createWorldBounds();
      addPlacedToBounds(bounds, {
        furniture: 'fx_liq_housing9',
        count: 1,
        removable: false,
        nonEssential: true,
        origin: 't',
      });
      if (withTool) {
        addItemToBounds(bounds, { type: 'fx_hrem_tool9', count: 1, origin: 't' });
      }
      return computeClosure(
        buildWorldClosureInput({
          registry: reg,
          bounds,
          startingKnownRecipes: new Set(['fx_use_coolant9', 'fx_too_much_coolant9']),
        }),
      );
    };

    // Negative control: without removal tool (and with unsmashable breach strength), cartridge and liquid stay locked.
    const locked = run(false);
    expect(locked.getInternalError()).toBeUndefined();
    expect(locked.presentItems.has('fx_coolant_cart9')).toBe(false);
    expect(locked.drawableLiquids.has('fx_coolant9')).toBe(false);
    expect(locked.admittedRecipes.has('fx_use_coolant9')).toBe(false);

    // Positive control: with removal tool, housingPartRemove supplies the vessel and its exact 500 uL liquid.
    const open = run(true);
    expect(open.getInternalError()).toBeUndefined();
    expect(open.presentItems.has('fx_coolant_cart9')).toBe(true);
    expect(open.drawableLiquids.has('fx_coolant9')).toBe(true);
    expect(open.admittedRecipes.has('fx_use_coolant9')).toBe(true);
    expect(open.admittedRecipes.has('fx_too_much_coolant9')).toBe(false);
  });

  it('admits furniture ruin debris, housingPartRuin without service tools, cascading ruin, and breachable door support-loss vs direct exclusion (R4 Finding 1, Probe 5, R5 Finding 1)', () => {
    const reg = baseRegistry();
    makePowerFixture(reg);
    addItem(reg, 'fx_ruin_debris');
    addItem(reg, 'fx_ruin_part');
    addItem(reg, 'fx_door_part');
    addItem(reg, 'fx_ruin_cell', { consumable: { capacity: 100 } });
    addItem(reg, 'fx_ruin_part_fitted', {
      consumableSlot: {
        accepts: ['fx_ruin_cell'],
        swapSimSeconds: simSeconds(1),
        drainPerGameHour: gamePerHour(10),
        comesWith: 'fx_ruin_cell',
      },
    });
    addItem(reg, 'fx_ruin_lock_tool', { tool: { qualities: { fxlockq: 1 } } });
    const sampleMelee = [...reg.items.values()].find((i) => i.weapon?.melee !== undefined)!.weapon!.melee!;
    addItem(reg, 'fx_ruin_sledge', {
      weapon: {
        melee: {
          ...structuredClone(sampleMelee),
          type: 'blunt',
          damage: 20,
          impulse: 500,
        },
      },
    });
    const matKey = [...reg.furnitureMaterials.keys()][0]!;
    reg.furnitureMaterials.set('fx_ruin_mat', {
      ...structuredClone(reg.furnitureMaterials.get(matKey)!),
      id: 'fx_ruin_mat',
      resistance: { blunt: 0.1 },
    });
    reg.partBlueprints.set('fx_bp_ruin', {
      id: 'fx_bp_ruin',
      slots: [
        {
          id: 'core',
          name: 'Core',
          accepts: ['fx_ruin_part', 'fx_ruin_part_fitted'],
          initial: { item: 'fx_ruin_part_fitted', condition: [1, 1] },
          service: { qualities: { fxlockq: 1 }, skills: {}, timeGameMinutes: gameMinutes(1) },
        },
      ],
    });
    reg.partBlueprints.set('fx_bp_door_ruin', {
      id: 'fx_bp_door_ruin',
      slots: [
        {
          id: 'latch',
          name: 'Latch',
          accepts: ['fx_door_part'],
          initial: { item: 'fx_door_part', condition: [1, 1] },
          service: { qualities: { fxlockq: 1 }, skills: {}, timeGameMinutes: gameMinutes(1) },
        },
      ],
    });
    const addCleanSolid = (id: string, extra: Partial<FurnitureDef> = {}): void => {
      reg.furniture.set(id, {
        id,
        name: id,
        size: [1, 1, 1],
        color: '#888888',
        material: 'fx_ruin_mat',
        solid: true,
        breach: { minimumStrength: 1, durability: 60 },
        ...extra,
      });
    };
    // Strong housing (minimumStrength 400): unarmed cannot break it, sledge (500 * 0.9 = 450 >= 400) can!
    addCleanSolid('fx_strong_housing', {
      breach: { minimumStrength: 400, durability: 60 },
      ruin: { debris: [{ item: 'fx_ruin_debris', count: 1 }] },
      takeApart: { parts: 'fx_bp_ruin' },
    });
    // Fragile solid supporter (minimumStrength 1): unarmed can break it -> cascades liftable or supported pieces.
    addCleanSolid('fx_fragile_sup', {
      breach: { minimumStrength: 1, durability: 60 },
    });
    // Strong solid supporter (minimumStrength 400): requires sledge to break, gating support-loss cascade.
    addCleanSolid('fx_strong_sup', {
      breach: { minimumStrength: 400, durability: 60 },
    });
    addCleanSolid('fx_unsmash_housing', {
      breach: { minimumStrength: 99_999, durability: 60 },
      ruin: { debris: [{ item: 'fx_ruin_debris', count: 1 }] },
      takeApart: { parts: 'fx_bp_ruin' },
      massKg: 5,
    });
    // Legal non-body breachable door with a parts blueprint and NO ruin.debris (required by FurnitureSchema).
    const sampleDoor = [...reg.furniture.values()].find((f) => f.door !== undefined && !isBodyDoor(f))!.door!;
    addCleanSolid('fx_breach_door', {
      breach: { minimumStrength: 1, durability: 60 },
      takeApart: { parts: 'fx_bp_door_ruin' },
      door: structuredClone(sampleDoor),
    });
    expect(isBodyDoor(reg.furniture.get('fx_breach_door')!)).toBe(false);
    for (const id of ['fx_bp_ruin', 'fx_bp_door_ruin']) {
      expect(safeParse(PartBlueprintSchema, reg.partBlueprints.get(id)).issues ?? []).toEqual([]);
    }
    for (const id of ['fx_strong_housing', 'fx_fragile_sup', 'fx_strong_sup', 'fx_unsmash_housing', 'fx_breach_door']) {
      expect(safeParse(FurnitureSchema, reg.furniture.get(id)).issues ?? []).toEqual([]);
    }
    addRecipe(reg, 'fx_craft_from_fitted_cell', {
      result: { item: 'fx_out', count: 1 },
      components: [[{ item: 'fx_ruin_cell', count: 1 }]],
    });
    expect(housingContentIssues(reg)).toEqual([]);

    // 1. Without sledge or lock tool: strong housing resists bare hands -> no debris, no part, no fitted cell.
    const lockedBounds = createWorldBounds();
    addPlacedToBounds(lockedBounds, {
      furniture: 'fx_strong_housing',
      count: 1,
      removable: false,
      nonEssential: true,
      origin: 't',
    });
    const locked = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: lockedBounds,
        startingKnownRecipes: new Set(['fx_craft_from_fitted_cell']),
      }),
    );
    expect(locked.getInternalError()).toBeUndefined();
    expect(locked.presentItems.has('fx_ruin_debris')).toBe(false);
    expect(locked.presentItems.has('fx_ruin_part_fitted')).toBe(false);
    expect(locked.presentItems.has('fx_ruin_cell')).toBe(false);

    // 2. With sledge (and still NO lock tool): furnitureRuin + housingPartRuin yields debris, part, AND factory-fitted cell (R4 #1 + #4)!
    addItemToBounds(lockedBounds, { type: 'fx_ruin_sledge', count: 1, origin: 't' });
    const smashed = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: lockedBounds,
        startingKnownRecipes: new Set(['fx_craft_from_fitted_cell']),
      }),
    );
    expect(smashed.getInternalError()).toBeUndefined();
    expect(smashed.presentItems.has('fx_ruin_debris')).toBe(true);
    expect(smashed.presentItems.has('fx_ruin_part_fitted')).toBe(true);
    expect(smashed.presentItems.has('fx_ruin_cell')).toBe(true);
    expect(smashed.admittedRecipes.has('fx_craft_from_fitted_cell')).toBe(true);

    // 3. Cascading support-loss ruin (Probe 5): unsmashable liftable housing placed alongside fragile solid supporter ruins!
    const cascBounds = createWorldBounds();
    addPlacedToBounds(cascBounds, {
      furniture: 'fx_unsmash_housing',
      count: 1,
      removable: false,
      nonEssential: true,
      origin: 't',
    });
    const aloneUnsmash = computeClosure(buildWorldClosureInput({ registry: reg, bounds: cascBounds }));
    expect(aloneUnsmash.getInternalError()).toBeUndefined();
    expect(aloneUnsmash.presentItems.has('fx_ruin_debris')).toBe(false);

    addPlacedToBounds(cascBounds, {
      furniture: 'fx_fragile_sup',
      count: 1,
      removable: false,
      nonEssential: true,
      origin: 't',
    });
    const cascaded = computeClosure(buildWorldClosureInput({ registry: reg, bounds: cascBounds }));
    expect(cascaded.getInternalError()).toBeUndefined();
    expect(cascaded.presentItems.has('fx_ruin_debris')).toBe(true);
    expect(cascaded.presentItems.has('fx_ruin_part_fitted')).toBe(true);

    // 4. Direct breachable-door exclusion: direct strikes break the door leaf instead of ruining its housed part.
    const doorAloneBounds = createWorldBounds();
    addPlacedToBounds(doorAloneBounds, {
      furniture: 'fx_breach_door',
      count: 1,
      removable: false,
      nonEssential: true,
      origin: 't',
    });
    addItemToBounds(doorAloneBounds, { type: 'fx_ruin_sledge', count: 1, origin: 't' });
    const doorAlone = computeClosure(buildWorldClosureInput({ registry: reg, bounds: doorAloneBounds }));
    expect(doorAlone.getInternalError()).toBeUndefined();
    expect(doorAlone.presentItems.has('fx_door_part')).toBe(false);

    // 5. Support-loss destruction of a breachable door (R5 Finding 1): losing a solid support ruins the fastened door
    // and releases its housed part without service tools, gated by what can actually break the support.
    const doorGatedBounds = createWorldBounds();
    addPlacedToBounds(doorGatedBounds, {
      furniture: 'fx_breach_door',
      count: 1,
      removable: false,
      nonEssential: true,
      origin: 't',
    });
    addPlacedToBounds(doorGatedBounds, {
      furniture: 'fx_strong_sup',
      count: 1,
      removable: false,
      nonEssential: true,
      origin: 't',
    });
    const doorGatedNoSledge = computeClosure(buildWorldClosureInput({ registry: reg, bounds: doorGatedBounds }));
    expect(doorGatedNoSledge.getInternalError()).toBeUndefined();
    expect(doorGatedNoSledge.presentItems.has('fx_door_part')).toBe(false);

    addItemToBounds(doorGatedBounds, { type: 'fx_ruin_sledge', count: 1, origin: 't' });
    const doorGatedWithSledge = computeClosure(buildWorldClosureInput({ registry: reg, bounds: doorGatedBounds }));
    expect(doorGatedWithSledge.getInternalError()).toBeUndefined();
    expect(doorGatedWithSledge.presentItems.has('fx_door_part')).toBe(true);
  });

  it('transports movable battery energy from a producer on Grid A to a fixed machine on disconnected Grid B without a cable (Advisory A)', () => {
    const reg = baseRegistry();
    makePowerFixture(reg);
    reg.powerDevices.set('fx_mob_bat_dev', {
      id: 'fx_mob_bat_dev',
      kind: 'battery',
      priority: 2,
      capacityWh: 1000,
      chargeEfficiency: 1,
      dischargeEfficiency: 1,
    });
    addFurniture(reg, 'fx_mob_bat', {
      massKg: 5,
      power: { device: 'fx_mob_bat_dev', fuelLitres: 0, enabled: true },
    });
    addFurniture(reg, 'fx_fixed_bat', {
      massKg: 500,
      power: { device: 'fx_mob_bat_dev', fuelLitres: 0, enabled: true },
    });

    const runGrid = (opts: { readonly withProducerOnA: boolean; readonly movableBattery: boolean }) => {
      const bounds = createWorldBounds();
      bounds.power.wiredGrids.add('grid_a');
      bounds.power.wiredGrids.add('grid_b');
      const batFurn = opts.movableBattery ? 'fx_mob_bat' : 'fx_fixed_bat';
      addPlacedToBounds(bounds, { furniture: batFurn, count: 1, removable: false, nonEssential: true, origin: 't' });
      addPlacedToBounds(bounds, {
        furniture: 'fx_machine',
        count: 1,
        removable: false,
        nonEssential: true,
        origin: 't',
      });
      bounds.power.authoredDevices.set('d_bat', {
        id: 'd_bat',
        furniture: batFurn,
        grid: 'grid_a',
        unwired: false,
        stored: 0,
        wear: 0,
        fixed: !opts.movableBattery,
        origin: 't',
      });
      bounds.power.authoredDevices.set('d_mach', {
        id: 'd_mach',
        furniture: 'fx_machine',
        grid: 'grid_b',
        unwired: false,
        stored: undefined,
        wear: 0,
        fixed: true,
        origin: 't',
      });
      if (opts.withProducerOnA) {
        addPlacedToBounds(bounds, {
          furniture: 'fx_source',
          count: 1,
          removable: false,
          nonEssential: true,
          origin: 't',
        });
        bounds.power.authoredDevices.set('d_src', {
          id: 'd_src',
          furniture: 'fx_source',
          grid: 'grid_a',
          unwired: false,
          stored: undefined,
          wear: 0,
          fixed: true,
          origin: 't',
        });
      }
      return computeClosure(
        buildWorldClosureInput({ registry: reg, bounds, startingKnownRecipes: new Set(['fx_machine_job']) }),
      );
    };

    // Positive control: empty movable battery charges on Grid A and powers fixed machine on disconnected Grid B.
    const carried = runGrid({ withProducerOnA: true, movableBattery: true });
    expect(carried.getInternalError()).toBeUndefined();
    expect(carried.operationalMachines.has('fx_machine')).toBe(true);
    expect(carried.admittedRecipes.has('fx_machine_job')).toBe(true);

    // Negative control 1: no producer on Grid A -> empty movable battery stays empty -> machine stays unpowered.
    const noProd = runGrid({ withProducerOnA: false, movableBattery: true });
    expect(noProd.getInternalError()).toBeUndefined();
    expect(noProd.operationalMachines.has('fx_machine')).toBe(false);

    // Negative control 2: fixed battery on Grid A cannot move to disconnected Grid B without a cable.
    const fixedBat = runGrid({ withProducerOnA: true, movableBattery: false });
    expect(fixedBat.getInternalError()).toBeUndefined();
    expect(fixedBat.operationalMachines.has('fx_machine')).toBe(false);
  });
});

const addLiquid = (reg: Registry, id: string): void => {
  const sample = structuredClone(reg.liquids.values().next().value!);
  reg.liquids.set(id, { ...sample, id, name: id });
};
