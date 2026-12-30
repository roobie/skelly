import type { FurnitureDef, ItemDef, RecipeDef, Registry } from '@skelly/engine/content';
import { ONE_RAT } from '@skelly/engine/internal/core/exactLinear.ts';
import {
  addItemToBounds,
  addPlacedToBounds,
  addVehicleToBounds,
  createWorldBounds,
} from '@skelly/engine/internal/core/reachability/bounds.ts';
import { computeClosure } from '@skelly/engine/internal/core/reachability/closure.ts';
import { itemStock, ZERO_INCLUSIVE } from '@skelly/engine/internal/core/reachability/contract.ts';
import { addFixedLootItemBounds, addStartKitBounds } from '@skelly/engine/internal/core/reachability/lootBounds.ts';
import { buildWorldClosureInput } from '@skelly/engine/internal/core/reachability/siteFold.ts';
import { gameHours, gameMinutes, gamePerHour, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';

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

const addLiquid = (reg: Registry, id: string): void => {
  const sample = structuredClone(reg.liquids.values().next().value!);
  reg.liquids.set(id, { ...sample, id, name: id });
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

const addVehicleBlueprintWithTank = (
  reg: Registry,
  opts: {
    readonly blueprintId: string;
    readonly tankPart: string;
    readonly fuelLiquid: string;
    readonly removeQuality?: string;
    readonly withEngineAndBattery?: boolean;
  },
): void => {
  const sampleModel = structuredClone(reg.models.values().next().value!);
  reg.models.set('fx_filler_model', {
    ...sampleModel,
    id: 'fx_filler_model',
    fillers: [
      {
        id: 'port',
        frame: { position: [0, 0, 0], normal: [0, 1, 0], up: [0, 0, 1] },
        envelope: { min: [-0.1, -0.1, -0.1], max: [0.1, 0.1, 0.1] },
      },
    ],
  });
  addItem(reg, 'fx_body_panel', {
    model: 'fx_filler_model',
    vehicle: { capabilities: [], obstruction: NO_OBSTRUCTION },
  });
  addItem(reg, 'fx_seat', { vehicle: { capabilities: ['seat'], obstruction: NO_OBSTRUCTION } });
  const fittings: NonNullable<ReturnType<Registry['vehicleBlueprints']['get']>>['fittings'][number][] = [
    {
      id: 'body',
      part: 'fx_body_panel',
      at: [0, 0, 0],
      supportedBy: [],
      fillers: { port: 'tank' },
    },
    {
      id: 'seat',
      part: 'fx_seat',
      at: [0, 0, 0],
      supportedBy: ['body'],
    },
    {
      id: 'tank',
      part: opts.tankPart,
      at: [0, 0, 0],
      supportedBy: ['body'],
      service: {
        mount: 'fx_mount',
        qualities: opts.removeQuality ? { [opts.removeQuality]: 1 } : {},
        timeGameMinutes: gameMinutes(1),
      },
    },
  ];
  if (opts.withEngineAndBattery) {
    addItem(reg, 'fx_engine', {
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
          fuel: opts.fuelLiquid,
          idleLitresPerSimHour: 0.5,
          litresPerKilowattHour: 0.3,
          startWattHours: 1,
          chargingWatts: 500,
        },
      },
    });
    addItem(reg, 'fx_bat', {
      consumable: {
        capacity: 100,
        rechargeable: { microjoulesPerCharge: 3_600_000_000 },
      },
      vehicle: { capabilities: ['battery'], obstruction: NO_OBSTRUCTION },
    });
    fittings.push(
      { id: 'eng', part: 'fx_engine', at: [0, 0, 0], supportedBy: ['body'] },
      { id: 'bat', part: 'fx_bat', at: [0, 0, 0], supportedBy: ['body'] },
    );
  }
  reg.vehicleBlueprints.set(opts.blueprintId, {
    id: opts.blueprintId,
    name: opts.blueprintId,
    fittings,
  });
};

describe('capability liquids, vessels, fitted tanks, and lights', () => {
  it('draws from a loose non-pourable vessel for crafting without requiring vessel.pour', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addLiquid(reg, 'fx_solvent');
    addItem(reg, 'fx_widget');
    addItem(reg, 'fx_jar', {
      vessel: {
        capacityMicrolitres: 1000,
        accepts: ['fx_solvent'],
        initialContents: { kind: 'filled', liquid: 'fx_solvent', volumeMicrolitres: 500 },
      },
    });
    addRecipe(reg, 'fx_use_solvent', {
      result: { item: 'fx_widget', count: 1 },
      components: [[{ liquid: 'fx_solvent', volumeMicrolitres: 500 }]],
    });

    const bounds = createWorldBounds();
    addItemToBounds(bounds, {
      type: 'fx_jar',
      count: 1,
      mayBeEmpty: false,
      filledLiquid: { liquid: 'fx_solvent', minVolume: 500, maxVolume: 500 },
      origin: 'test',
    });

    const res = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds,
        startingKnownRecipes: new Set(['fx_use_solvent']),
      }),
    );
    expect(res.admittedRecipes.has('fx_use_solvent')).toBe(true);
    expect(res.presentItems.has('fx_widget')).toBe(true);
  });

  it('rejects double-use of a non-burnable filled vessel and accepts it with a pourable receiver', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addLiquid(reg, 'fx_oil');
    addItem(reg, 'fx_out');
    addItem(reg, 'fx_can', {
      vessel: {
        capacityMicrolitres: 1000,
        accepts: ['fx_oil'],
        initialContents: { kind: 'filled', liquid: 'fx_oil', volumeMicrolitres: 500 },
      },
    });
    addRecipe(reg, 'fx_double_use', {
      result: { item: 'fx_out', count: 1 },
      components: [[{ item: 'fx_can', count: 1 }], [{ liquid: 'fx_oil', volumeMicrolitres: 500 }]],
    });

    const bounds = createWorldBounds();
    addItemToBounds(bounds, {
      type: 'fx_can',
      count: 1,
      mayBeEmpty: false,
      filledLiquid: { liquid: 'fx_oil', minVolume: 500, maxVolume: 500 },
      origin: 'test',
    });

    const neg = computeClosure(
      buildWorldClosureInput({ registry: reg, bounds, startingKnownRecipes: new Set(['fx_double_use']) }),
    );
    expect(neg.getInternalError()).toBeUndefined();
    expect(neg.admittedRecipes.has('fx_double_use')).toBe(false);

    // Control: make vessel pourable and add an empty compatible receiver.
    reg.items.set('fx_can', {
      ...reg.items.get('fx_can')!,
      vessel: { ...reg.items.get('fx_can')!.vessel!, pour: POUR },
    });
    addItem(reg, 'fx_receiver', {
      vessel: { capacityMicrolitres: 1000, accepts: ['fx_oil'], pour: POUR, initialContents: { kind: 'empty' } },
    });
    addItemToBounds(bounds, { type: 'fx_receiver', count: 1, mayBeEmpty: true, origin: 'test' });
    const pos = computeClosure(
      buildWorldClosureInput({ registry: reg, bounds, startingKnownRecipes: new Set(['fx_double_use']) }),
    );
    expect(pos.admittedRecipes.has('fx_double_use')).toBe(true);
  });

  it('rejects double-use of a burnable filled lamp while allowing pourable transfer into an empty receiver', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addLiquid(reg, 'fx_lamp_oil');
    addItem(reg, 'fx_out');
    addItem(reg, 'fx_lighter', { igniter: { capacity: 10, perIgnition: 1 } });
    addItem(reg, 'fx_lamp', {
      vessel: {
        capacityMicrolitres: 1000,
        accepts: ['fx_lamp_oil'],
        initialContents: { kind: 'filled', liquid: 'fx_lamp_oil', volumeMicrolitres: 500 },
      },
      light: {
        radius: 4,
        seenFrom: 8,
        intensity: 1,
        color: '#ffffff',
        liquidFuel: { accepts: ['fx_lamp_oil'], microlitresPerGameSecond: 1 },
        burning: {
          ignition: 'firestarter',
          douse: true,
          sprint: 'stay',
          stow: 'douse',
          drop: 'stay',
          relight: true,
        },
      },
    });
    addRecipe(reg, 'fx_lamp_plus_oil', {
      result: { item: 'fx_out', count: 1 },
      components: [[{ item: 'fx_lamp', count: 1 }], [{ liquid: 'fx_lamp_oil', volumeMicrolitres: 500 }]],
    });

    const bounds = createWorldBounds();
    addItemToBounds(bounds, { type: 'fx_lighter', count: 1, maxCharge: 10, origin: 'test' });
    addItemToBounds(bounds, {
      type: 'fx_lamp',
      count: 1,
      mayBeEmpty: false,
      filledLiquid: { liquid: 'fx_lamp_oil', minVolume: 500, maxVolume: 500 },
      origin: 'test',
    });

    const neg = computeClosure(
      buildWorldClosureInput({ registry: reg, bounds, startingKnownRecipes: new Set(['fx_lamp_plus_oil']) }),
    );
    expect(neg.getInternalError()).toBeUndefined();
    // Burn is admitted on its own, yet cannot satisfy lamp + liquid simultaneously because burn consumes the oil.
    expect(neg.admittedOps.has('liquidBurn:fx_lamp:fx_lamp_oil')).toBe(true);
    expect(neg.admittedRecipes.has('fx_lamp_plus_oil')).toBe(false);

    // Control: make the same lamp pourable and add an empty receiver -> only the transfer route changes.
    reg.items.set('fx_lamp', {
      ...reg.items.get('fx_lamp')!,
      vessel: { ...reg.items.get('fx_lamp')!.vessel!, pour: POUR },
    });
    addItem(reg, 'fx_spare_bottle', {
      vessel: { capacityMicrolitres: 1000, accepts: ['fx_lamp_oil'], pour: POUR, initialContents: { kind: 'empty' } },
    });
    addItemToBounds(bounds, { type: 'fx_spare_bottle', count: 1, mayBeEmpty: true, origin: 'test' });

    const pos = computeClosure(
      buildWorldClosureInput({ registry: reg, bounds, startingKnownRecipes: new Set(['fx_lamp_plus_oil']) }),
    );
    expect(pos.admittedRecipes.has('fx_lamp_plus_oil')).toBe(true);
  });

  it('couples mixed item/liquid alternatives with vessel emptying in one LP solve', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addLiquid(reg, 'fx_acid');
    addItem(reg, 'fx_token');
    addItem(reg, 'fx_widget');
    addItem(reg, 'fx_final');
    addItem(reg, 'fx_jar', {
      vessel: {
        capacityMicrolitres: 500,
        accepts: ['fx_acid'],
        initialContents: { kind: 'filled', liquid: 'fx_acid', volumeMicrolitres: 500 },
      },
    });
    addRecipe(reg, 'fx_make_widget', {
      result: { item: 'fx_widget', count: 1 },
      components: [
        [
          { item: 'fx_token', count: 1 },
          { liquid: 'fx_acid', volumeMicrolitres: 500 },
        ],
      ],
    });
    addRecipe(reg, 'fx_goal_needs_liquid', {
      result: { item: 'fx_final', count: 1 },
      components: [
        [{ item: 'fx_widget', count: 1 }],
        [{ item: 'fx_jar', count: 1 }],
        [{ liquid: 'fx_acid', volumeMicrolitres: 500 }],
      ],
    });
    addRecipe(reg, 'fx_goal_no_liquid', {
      result: { item: 'fx_final', count: 1 },
      components: [[{ item: 'fx_widget', count: 1 }], [{ item: 'fx_jar', count: 1 }]],
    });

    const bounds = createWorldBounds();
    addItemToBounds(bounds, { type: 'fx_token', count: 1, origin: 'test' });
    addItemToBounds(bounds, {
      type: 'fx_jar',
      count: 1,
      mayBeEmpty: false,
      filledLiquid: { liquid: 'fx_acid', minVolume: 500, maxVolume: 500 },
      origin: 'test',
    });

    const res = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds,
        startingKnownRecipes: new Set(['fx_make_widget', 'fx_goal_needs_liquid', 'fx_goal_no_liquid']),
      }),
    );
    expect(res.getInternalError()).toBeUndefined();
    expect(res.admittedRecipes.has('fx_make_widget')).toBe(true);
    // Token alternative does not empty fx_jar, while acid alternative spends the acid that fx_goal_needs_liquid needs.
    expect(res.admittedRecipes.has('fx_goal_needs_liquid')).toBe(false);
    // Control: without demanding acid in goal B, craft A's liquid alternative empties the jar cleanly.
    expect(res.admittedRecipes.has('fx_goal_no_liquid')).toBe(true);
  });

  it('enforces the filler gate on a pourable lamp at a generator filler while permitting VESSEL_POUR and plain vessels', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addLiquid(reg, 'fx_petrol');
    addItem(reg, 'fx_out');
    addItem(reg, 'fx_pourable_lamp', {
      vessel: {
        capacityMicrolitres: 1000,
        accepts: ['fx_petrol'],
        pour: POUR,
        initialContents: { kind: 'filled', liquid: 'fx_petrol', volumeMicrolitres: 500 },
      },
      light: {
        radius: 4,
        seenFrom: 8,
        intensity: 1,
        color: '#ffffff',
        liquidFuel: { accepts: ['fx_petrol'], microlitresPerGameSecond: 1 },
        burning: {
          ignition: 'firestarter',
          douse: true,
          sprint: 'stay',
          stow: 'douse',
          drop: 'stay',
          relight: true,
        },
      },
    });
    addItem(reg, 'fx_plain_can', {
      vessel: {
        capacityMicrolitres: 1000,
        accepts: ['fx_petrol'],
        pour: POUR,
        initialContents: { kind: 'filled', liquid: 'fx_petrol', volumeMicrolitres: 500 },
      },
    });
    reg.powerDevices.set('fx_gen_dev', {
      id: 'fx_gen_dev',
      kind: 'generator',
      priority: 1,
      outputWatts: 1000,
      burnLitresPerGameHour: 1,
      tank: { liquid: 'fx_petrol', capacityLitres: 5 },
    });
    const baseFurn = structuredClone(reg.furniture.values().next().value!);
    const genFurn: FurnitureDef = {
      ...baseFurn,
      id: 'fx_gen',
      name: 'Fixture Gen',
      workstation: undefined,
      power: { device: 'fx_gen_dev', fuelLitres: 0, enabled: true },
    };
    reg.furniture.set('fx_gen', genFurn);
    addRecipe(reg, 'fx_consume_lamp', {
      result: { item: 'fx_out', count: 1 },
      components: [[{ item: 'fx_pourable_lamp', count: 1 }]],
    });
    addRecipe(reg, 'fx_consume_plain', {
      result: { item: 'fx_out', count: 1 },
      components: [[{ item: 'fx_plain_can', count: 1 }]],
    });

    // Negative: unlit pourable lamp at generator filler with no igniter and no other receiver.
    const lampBounds = createWorldBounds();
    addPlacedToBounds(lampBounds, { furniture: 'fx_gen', count: 1, removable: false, nonEssential: true, origin: 't' });
    addItemToBounds(lampBounds, {
      type: 'fx_pourable_lamp',
      count: 1,
      mayBeEmpty: false,
      filledLiquid: { liquid: 'fx_petrol', minVolume: 500, maxVolume: 500 },
      origin: 't',
    });
    const lampRes = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: lampBounds,
        startingKnownRecipes: new Set(['fx_consume_lamp']),
      }),
    );
    expect(lampRes.getInternalError()).toBeUndefined();
    expect(lampRes.admittedRecipes.has('fx_consume_lamp')).toBe(false);

    // Control 1: plain pourable vessel (primaryAction === 'none') passes the filler gate.
    const canBounds = createWorldBounds();
    addPlacedToBounds(canBounds, { furniture: 'fx_gen', count: 1, removable: false, nonEssential: true, origin: 't' });
    addItemToBounds(canBounds, {
      type: 'fx_plain_can',
      count: 1,
      mayBeEmpty: false,
      filledLiquid: { liquid: 'fx_petrol', minVolume: 500, maxVolume: 500 },
      origin: 't',
    });
    const canRes = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: canBounds,
        startingKnownRecipes: new Set(['fx_consume_plain']),
      }),
    );
    expect(canRes.admittedRecipes.has('fx_consume_plain')).toBe(true);

    // Control 2: unlit pourable lamp still pours via VESSEL_POUR into another loose receiver without an igniter.
    addItem(reg, 'fx_bucket', {
      vessel: { capacityMicrolitres: 1000, accepts: ['fx_petrol'], pour: POUR, initialContents: { kind: 'empty' } },
    });
    addItemToBounds(lampBounds, { type: 'fx_bucket', count: 1, mayBeEmpty: true, origin: 't' });
    const pourRes = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: lampBounds,
        startingKnownRecipes: new Set(['fx_consume_lamp']),
      }),
    );
    expect(pourRes.admittedRecipes.has('fx_consume_lamp')).toBe(true);
  });

  it('rejects fitted tank double-use via engine burn and rejects a sole removable tank as its own receiver', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addLiquid(reg, 'fx_diesel');
    addItem(reg, 'fx_out');
    addItem(reg, 'fx_tank', {
      vessel: {
        capacityMicrolitres: 10_000,
        accepts: ['fx_diesel'],
        pour: POUR,
        initialContents: { kind: 'filled', liquid: 'fx_diesel', volumeMicrolitres: 5000 },
      },
      vehicle: { capabilities: ['fuel'], obstruction: NO_OBSTRUCTION },
    });
    addRecipe(reg, 'fx_tank_only', {
      result: { item: 'fx_out', count: 1 },
      components: [[{ item: 'fx_tank', count: 1 }]],
    });
    addRecipe(reg, 'fx_tank_and_diesel', {
      result: { item: 'fx_out', count: 1 },
      components: [[{ item: 'fx_tank', count: 1 }], [{ liquid: 'fx_diesel', volumeMicrolitres: 5000 }]],
    });

    // 1. Fitted tank with runnable engine: burning empties tank for fx_tank_only, but spends fuel so fx_tank_and_diesel fails.
    addVehicleBlueprintWithTank(reg, {
      blueprintId: 'fx_veh_burn',
      tankPart: 'fx_tank',
      fuelLiquid: 'fx_diesel',
      withEngineAndBattery: true,
    });
    const burnBounds = createWorldBounds();
    addVehicleToBounds(burnBounds, { blueprint: 'fx_veh_burn' }, 1);
    const burnRes = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: burnBounds,
        startingKnownRecipes: new Set(['fx_tank_only', 'fx_tank_and_diesel']),
      }),
    );
    expect(burnRes.getInternalError()).toBeUndefined();
    expect(burnRes.admittedRecipes.has('fx_tank_only')).toBe(true);
    expect(burnRes.admittedRecipes.has('fx_tank_and_diesel')).toBe(false);

    // 2. Sole removable tank as its own receiver: no engine (cannot run), no other vessel -> cannot empty itself.
    addVehicleBlueprintWithTank(reg, {
      blueprintId: 'fx_veh_no_eng',
      tankPart: 'fx_tank',
      fuelLiquid: 'fx_diesel',
      withEngineAndBattery: false,
    });
    const soleBounds = createWorldBounds();
    addVehicleToBounds(soleBounds, { blueprint: 'fx_veh_no_eng' }, 1);
    const soleRes = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: soleBounds,
        startingKnownRecipes: new Set(['fx_tank_only']),
      }),
    );
    expect(soleRes.getInternalError()).toBeUndefined();
    expect(soleRes.admittedRecipes.has('fx_tank_only')).toBe(false);

    // Control: add a second, partially filled loose tank of the same type (so neither tank starts empty).
    addItemToBounds(soleBounds, {
      type: 'fx_tank',
      count: 1,
      mayBeEmpty: false,
      filledLiquid: { liquid: 'fx_diesel', minVolume: 1000, maxVolume: 1000 },
      origin: 'test:loose_partial',
    });
    const drainControl = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: soleBounds,
        startingKnownRecipes: new Set(['fx_tank_only']),
      }),
    );
    const admittedDrain = [...drainControl.admittedOps.values()].some(
      (op) => op.kind === 'liquidDrain' && op.id.includes(':fx_tank:fx_diesel'),
    );
    expect(admittedDrain).toBe(true);
    expect(drainControl.admittedRecipes.has('fx_tank_only')).toBe(true);
  });

  it('handles same-type permanently fitted tank pour and drain when mayHaveTwo is false', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addLiquid(reg, 'fx_kerosene');
    addItem(reg, 'fx_out');
    addItem(reg, 'fx_perm_tank', {
      vessel: {
        capacityMicrolitres: 5000,
        accepts: ['fx_kerosene'],
        pour: POUR,
        initialContents: { kind: 'empty' },
      },
      vehicle: { capabilities: ['fuel'], obstruction: NO_OBSTRUCTION },
    });
    addVehicleBlueprintWithTank(reg, {
      blueprintId: 'fx_veh_perm',
      tankPart: 'fx_perm_tank',
      fuelLiquid: 'fx_kerosene',
      removeQuality: 'fx_unobtainable_wrench',
    });
    addRecipe(reg, 'fx_use_tank', {
      result: { item: 'fx_out', count: 1 },
      components: [[{ item: 'fx_perm_tank', count: 1 }]],
    });
    addRecipe(reg, 'fx_use_kero', {
      result: { item: 'fx_out', count: 1 },
      components: [[{ liquid: 'fx_kerosene', volumeMicrolitres: 500 }]],
    });

    // Case A: 1 loose filled tank + 1 permanently fitted empty tank of the same type -> loose tank poured into fitted tank.
    const pourBounds = createWorldBounds();
    addVehicleToBounds(pourBounds, { blueprint: 'fx_veh_perm' }, 1);
    addItemToBounds(pourBounds, {
      type: 'fx_perm_tank',
      count: 1,
      mayBeEmpty: false,
      filledLiquid: { liquid: 'fx_kerosene', minVolume: 500, maxVolume: 500 },
      origin: 'test:loose',
    });
    const pourRes = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: pourBounds,
        startingKnownRecipes: new Set(['fx_use_tank']),
      }),
    );
    expect(pourRes.mayHaveTwo('fx_perm_tank')).toBe(false);
    expect(pourRes.admittedRecipes.has('fx_use_tank')).toBe(true);

    // Case B: 1 permanently fitted filled tank + 1 loose empty tank of the same type -> drained into loose tank, craft draws liquid.
    const drainBounds = createWorldBounds();
    addVehicleToBounds(
      drainBounds,
      { blueprint: 'fx_veh_perm', liquids: { tank: { liquid: 'fx_kerosene', volumeMicrolitres: 1000 } } },
      1,
    );
    addItemToBounds(drainBounds, { type: 'fx_perm_tank', count: 1, mayBeEmpty: true, origin: 'test:loose_empty' });
    const drainRes = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: drainBounds,
        startingKnownRecipes: new Set(['fx_use_kero']),
      }),
    );
    expect(drainRes.mayHaveTwo('fx_perm_tank')).toBe(false);
    expect(drainRes.admittedRecipes.has('fx_use_kero')).toBe(true);
  });

  it('separates initially lit kit lights, chargeless lights, and unlit firestarter lights', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addItem(reg, 'fx_match', { igniter: { capacity: 5, perIgnition: 1 } });
    addItem(reg, 'fx_candle', {
      light: {
        radius: 2,
        seenFrom: 6,
        intensity: 1,
        color: '#ffeeaa',
        burnTimeGameHours: gameHours(2),
        burning: {
          ignition: 'firestarter',
          douse: true,
          sprint: 'stay',
          stow: 'douse',
          drop: 'stay',
          relight: true,
        },
      },
    });
    addItem(reg, 'fx_glowstick', {
      light: { radius: 2, seenFrom: 6, intensity: 1, color: '#aaffaa' },
    });

    // 1. Initially lit kit candle needs no igniter; chargeless glowstick needs no igniter/cell.
    const litBounds = createWorldBounds();
    const sampleStart = structuredClone(reg.starts.values().next().value!);
    addStartKitBounds({ registry: reg }, litBounds, {
      ...sampleStart,
      id: 'fx_lit_start',
      kit: [
        { id: 'c1', item: 'fx_candle', lit: true, destination: { kind: 'hand', hand: 'right' } } as never,
        { id: 'g1', item: 'fx_glowstick', destination: { kind: 'hand', hand: 'left' } } as never,
      ],
    });
    const litRes = computeClosure(buildWorldClosureInput({ registry: reg, bounds: litBounds }));
    expect(litRes.litLights.has('fx_candle')).toBe(true);
    expect(litRes.litLights.has('fx_glowstick')).toBe(true);

    // 2. Unlit firestarter candle without igniter cannot be lit; adding igniter lights it.
    const unlitBounds = createWorldBounds();
    addItemToBounds(unlitBounds, { type: 'fx_candle', count: 1, origin: 'test' });
    const unlitRes = computeClosure(buildWorldClosureInput({ registry: reg, bounds: unlitBounds }));
    expect(unlitRes.litLights.has('fx_candle')).toBe(false);

    addItemToBounds(unlitBounds, { type: 'fx_match', count: 1, maxCharge: 5, origin: 'test' });
    const relitRes = computeClosure(buildWorldClosureInput({ registry: reg, bounds: unlitBounds }));
    expect(relitRes.litLights.has('fx_candle')).toBe(true);
    expect(
      relitRes.queryGoal({
        directDemands: [{ stock: itemStock('fx_candle', ZERO_INCLUSIVE), amount: ONE_RAT }],
        groups: [],
        requiredLevels: {},
      }).kind,
    ).toBe('feasible');
  });

  it('unlocks removable filled tank liquid on removal without double-use and preserves empty-vessel accounting (Finding 9)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addLiquid(reg, 'fx_rem_fuel9');
    addItem(reg, 'fx_wrench9', { tool: { qualities: { fxUnbolt9: 1 } } });
    addItem(reg, 'fx_body_nofiller9', { vehicle: { capabilities: [], obstruction: NO_OBSTRUCTION } });
    addItem(reg, 'fx_rem_tank9', {
      vessel: {
        capacityMicrolitres: 1000,
        accepts: ['fx_rem_fuel9'],
        initialContents: { kind: 'filled', liquid: 'fx_rem_fuel9', volumeMicrolitres: 1000 },
      },
      vehicle: { mount: 'fx_tank_m9', capabilities: ['fuel'], obstruction: NO_OBSTRUCTION },
    });
    addItem(reg, 'fx_out_fuel9');
    addItem(reg, 'fx_out_double9');
    addItem(reg, 'fx_out_empty9');
    addRecipe(reg, 'fx_use_fuel9', {
      result: { item: 'fx_out_fuel9', count: 1 },
      components: [[{ liquid: 'fx_rem_fuel9', volumeMicrolitres: 1000 }]],
    });
    addRecipe(reg, 'fx_double_fuel9', {
      result: { item: 'fx_out_double9', count: 1 },
      components: [[{ liquid: 'fx_rem_fuel9', volumeMicrolitres: 1500 }]],
    });
    addRecipe(reg, 'fx_consume_empty_tank9', {
      result: { item: 'fx_out_empty9', count: 1 },
      components: [[{ item: 'fx_rem_tank9', count: 1 }]],
    });
    // Blueprint has NO filler port on the body panel: the only way to draw the fuel is detaching the tank.
    reg.vehicleBlueprints.set('fx_nofiller_car9', {
      id: 'fx_nofiller_car9',
      name: 'No Filler Car 9',
      fittings: [
        { id: 'body', part: 'fx_body_nofiller9', at: [0, 0, 0], supportedBy: [] },
        {
          id: 'tank',
          part: 'fx_rem_tank9',
          at: [0, 0, 0],
          supportedBy: ['body'],
          service: { mount: 'fx_tank_m9', qualities: { fxUnbolt9: 1 }, timeGameMinutes: gameMinutes(1) },
        },
      ],
    });

    // Without removal tool, liquid remains nondrawable and tank is unremovable.
    const lockedBounds = createWorldBounds();
    addVehicleToBounds(lockedBounds, { blueprint: 'fx_nofiller_car9' }, 1);
    const lockedRes = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: lockedBounds,
        startingKnownRecipes: new Set(['fx_use_fuel9', 'fx_double_fuel9', 'fx_consume_empty_tank9']),
      }),
    );
    expect(lockedRes.getInternalError()).toBeUndefined();
    expect(lockedRes.drawableLiquids.has('fx_rem_fuel9')).toBe(false);
    expect(lockedRes.admittedRecipes.has('fx_use_fuel9')).toBe(false);
    expect(lockedRes.admittedRecipes.has('fx_consume_empty_tank9')).toBe(false);

    // With removal tool, removing the tank unlocks its 1000 mL without minting a second volume:
    // 1000 mL craft succeeds, 1500 mL craft fails, and emptying via fx_use_fuel9 admits fx_consume_empty_tank9.
    const openBounds = createWorldBounds();
    addVehicleToBounds(openBounds, { blueprint: 'fx_nofiller_car9' }, 1);
    addItemToBounds(openBounds, { type: 'fx_wrench9', count: 1, origin: 'test' });
    const openRes = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: openBounds,
        startingKnownRecipes: new Set(['fx_use_fuel9', 'fx_double_fuel9', 'fx_consume_empty_tank9']),
      }),
    );
    expect(openRes.getInternalError()).toBeUndefined();
    expect(openRes.drawableLiquids.has('fx_rem_fuel9')).toBe(true);
    expect(openRes.admittedRecipes.has('fx_use_fuel9')).toBe(true);
    expect(openRes.admittedRecipes.has('fx_double_fuel9')).toBe(false);
    expect(openRes.admittedRecipes.has('fx_consume_empty_tank9')).toBe(true);

    // Empty-vessel negative control: without any liquid consumer to drain the detached non-pourable tank,
    // fx_consume_empty_tank9 cannot obtain an empty tank.
    const noDrainRes = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: openBounds,
        startingKnownRecipes: new Set(['fx_consume_empty_tank9']),
      }),
    );
    expect(noDrainRes.getInternalError()).toBeUndefined();
    expect(noDrainRes.presentItems.has('fx_rem_tank9')).toBe(true);
    expect(noDrainRes.admittedRecipes.has('fx_consume_empty_tank9')).toBe(false);
  });

  it('extracts worn start-kit filled vessels, lit lights, and fitted children without quantity validation errors (R2 Finding 12)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addLiquid(reg, 'fx_oil12');
    addItem(reg, 'fx_worn_flask12', {
      vessel: {
        capacityMicrolitres: 1000,
        accepts: ['fx_oil12'],
        pour: POUR,
        initialContents: { kind: 'filled', liquid: 'fx_oil12', volumeMicrolitres: 1000 },
      },
    });
    addItem(reg, 'fx_worn_cell12', {
      consumable: { capacity: 100 },
    });
    addItem(reg, 'fx_worn_torch12', {
      consumableSlot: {
        accepts: ['fx_worn_cell12'],
        swapSimSeconds: simSeconds(1),
        drainPerGameHour: gamePerHour(10),
      },
      light: {
        radius: 4,
        seenFrom: 8,
        intensity: 1,
        color: '#ffffff',
        fuelPerGameHour: gamePerHour(10),
      },
    });

    const sampleStart = structuredClone(reg.starts.values().next().value!);
    const start = {
      ...sampleStart,
      id: 'fx_worn_kit12',
      kit: [
        {
          id: 'flask',
          item: 'fx_worn_flask12',
          condition: 0.5,
          fill: 0.4,
          destination: { kind: 'pile' as const, pos: [0, 0, 0] as [number, number, number] },
        },
        {
          id: 'torch',
          item: 'fx_worn_torch12',
          condition: 0.5,
          lit: true as const,
          destination: { kind: 'pile' as const, pos: [0, 0, 0] as [number, number, number] },
        },
        {
          id: 'cell',
          item: 'fx_worn_cell12',
          condition: 0.5,
          fill: 0.6,
          destination: { kind: 'slot' as const, parent: 'torch', slot: 'consumable' },
        },
      ],
    };

    const bounds = createWorldBounds();
    expect(() => addStartKitBounds({ registry: reg }, bounds, start)).not.toThrow();
    expect(bounds.items.get('fx_worn_flask12')?.minCondition).toBe(0.5);
    expect(bounds.items.get('fx_worn_flask12')?.filledLiquids.has('fx_oil12')).toBe(true);
    expect(bounds.liquids.get('fx_oil12')).toBe(400);
    expect(bounds.litLights.has('fx_worn_torch12')).toBe(true);
    expect(bounds.items.get('fx_worn_cell12')?.minCondition).toBe(0.5);
    expect(bounds.items.get('fx_worn_cell12')?.maxCharge).toBe(60);
  });

  it('admits player-fitted tank drain from authored fixed-loot fills and respects distinct-endpoint rules (R3 Finding 6)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    addLiquid(reg, 'fx_liq6');
    addItem(reg, 'fx_out6');
    const sampleModel = structuredClone(reg.models.values().next().value!);
    reg.models.set('fx_filler_m6', {
      ...sampleModel,
      id: 'fx_filler_m6',
      anchors: { ...(sampleModel.anchors ?? {}), filler: [0, 0, 0] },
    });
    addItem(reg, 'fx_body6', {
      model: 'fx_filler_m6',
      vehicle: { capabilities: [], obstruction: NO_OBSTRUCTION },
    });
    // Non-pourable replacement tank whose factory default is empty.
    addItem(reg, 'fx_np_tank6', {
      vessel: {
        capacityMicrolitres: 5000,
        accepts: ['fx_liq6'],
        initialContents: { kind: 'empty' },
      },
      vehicle: { mount: 'fx_tm6', capabilities: ['fuel'], obstruction: NO_OBSTRUCTION },
    });
    // Distinct pourable receiver.
    addItem(reg, 'fx_can6', {
      vessel: {
        capacityMicrolitres: 5000,
        accepts: ['fx_liq6'],
        pour: POUR,
        initialContents: { kind: 'empty' },
      },
    });
    // Non-pourable sealed bottle (cannot pour into fx_np_tank6).
    addItem(reg, 'fx_sealed_jug6', {
      vessel: {
        capacityMicrolitres: 5000,
        accepts: ['fx_liq6'],
        initialContents: { kind: 'filled', liquid: 'fx_liq6', volumeMicrolitres: 1000 },
      },
    });
    reg.vehicleBlueprints.set('fx_drain_car6', {
      id: 'fx_drain_car6',
      name: 'Drain Car 6',
      fittings: [
        { id: 'body', part: 'fx_body6', at: [0, 0, 0], supportedBy: [], fillers: { filler: 'tank' } },
        {
          id: 'tank',
          part: 'fx_np_tank6',
          at: [0, 0, 0],
          supportedBy: ['body'],
          service: { mount: 'fx_tm6', qualities: {}, timeGameMinutes: gameMinutes(1) },
        },
      ],
    });
    addRecipe(reg, 'fx_consume_tank6', {
      result: { item: 'fx_out6', count: 1 },
      components: [[{ item: 'fx_np_tank6', count: 1 }]],
    });

    const run = (opts: {
      readonly filledTankOverride: boolean;
      readonly withReceiver: boolean;
      readonly withSealedJug?: boolean;
      readonly mountAlreadyFilled?: boolean;
    }) => {
      const bounds = createWorldBounds();
      addVehicleToBounds(
        bounds,
        opts.mountAlreadyFilled ? { blueprint: 'fx_drain_car6' } : { blueprint: 'fx_drain_car6', removed: ['tank'] },
        1,
      );
      addFixedLootItemBounds(
        { registry: reg },
        bounds,
        {
          item: 'fx_np_tank6',
          count: 1,
          placement: 'surface',
          ...(opts.filledTankOverride
            ? { liquidContents: { kind: 'filled' as const, liquid: 'fx_liq6', volumeMicrolitres: 1000 } }
            : {}),
        },
        { origin: 'test' },
      );
      if (opts.withReceiver) {
        addItemToBounds(bounds, { type: 'fx_can6', count: 1, origin: 'test' });
      }
      if (opts.withSealedJug) {
        addItemToBounds(bounds, {
          type: 'fx_sealed_jug6',
          count: 1,
          mayBeEmpty: false,
          filledLiquid: { liquid: 'fx_liq6', minVolume: 1000, maxVolume: 1000 },
          origin: 'test',
        });
      }
      return computeClosure(
        buildWorldClosureInput({
          registry: reg,
          bounds,
          startingKnownRecipes: new Set(['fx_consume_tank6']),
        }),
      );
    };

    // Positive control: fixed-loot filled non-pourable tank + empty mount + distinct pourable receiver drains and empties.
    const drained = run({ filledTankOverride: true, withReceiver: true });
    expect([...drained.admittedOps.keys()].some((id) => id.includes(':fit:fx_np_tank6:fx_can6:fx_liq6'))).toBe(true);
    expect(drained.admittedRecipes.has('fx_consume_tank6')).toBe(true);

    // Same-type swap control: even when the vehicle starts with an installed empty tank of the same type,
    // fitting the loose filled copy drains it and makes the tank emptyable for consumption.
    const swapped = run({ filledTankOverride: true, withReceiver: true, mountAlreadyFilled: true });
    expect([...swapped.admittedOps.keys()].some((id) => id.includes(':fit:fx_np_tank6:fx_can6:fx_liq6'))).toBe(true);
    expect(swapped.admittedRecipes.has('fx_consume_tank6')).toBe(true);

    // Negative control 1: no distinct pourable receiver -> cannot drain -> cannot empty tank for consumption.
    const noRx = run({ filledTankOverride: true, withReceiver: false });
    expect(noRx.getInternalError()).toBeUndefined();
    expect([...noRx.admittedOps.keys()].some((id) => id.startsWith('liquidDrain:'))).toBe(false);
    expect(noRx.admittedRecipes.has('fx_consume_tank6')).toBe(false);

    // Negative control 2: empty tank + liquid trapped only in a separate non-pourable bottle -> no spurious drain.
    const trapped = run({ filledTankOverride: false, withReceiver: true, withSealedJug: true });
    expect(trapped.getInternalError()).toBeUndefined();
    expect([...trapped.admittedOps.keys()].some((id) => id.startsWith('liquidDrain:'))).toBe(false);
    expect([...trapped.admittedOps.keys()].some((id) => id.startsWith('liquidPour'))).toBe(false);
  });
});
