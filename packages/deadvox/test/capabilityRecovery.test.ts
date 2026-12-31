import { buildRegistry, type ItemDef, type Registry } from '@skelly/engine/content';
import { CONSUMABLE_SLOT } from '@skelly/engine/internal/core/consumable.ts';
import { consumableCovers, drainOver } from '@skelly/engine/internal/core/consumableSlot.ts';
import { parsedFiles } from '@skelly/engine/internal/core/content.ts';
import { craftWorkDuration } from '@skelly/engine/internal/core/crafting.ts';
import { disassemblyLiquidOutputs } from '@skelly/engine/internal/core/disassembly.ts';
import { ONE_RAT, type Rational } from '@skelly/engine/internal/core/exactLinear.ts';
import { packed } from '@skelly/engine/internal/core/holders.ts';
import { Inventory } from '@skelly/engine/internal/core/inventory.ts';
import { ItemFactory } from '@skelly/engine/internal/core/items.ts';
import { validLiquidRecoveryChoices } from '@skelly/engine/internal/core/liquids.ts';
import { parkedVehicleIssues } from '@skelly/engine/internal/core/parkedVehicles.ts';
import {
  addActorToBounds,
  addItemToBounds,
  addVehicleToBounds,
  createWorldBounds,
} from '@skelly/engine/internal/core/reachability/bounds.ts';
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
import { checkReachability } from '@skelly/engine/internal/core/reachability/index.ts';
import {
  addFixedLootItemBounds,
  addStartKitBounds,
  extractLootTableBounds,
} from '@skelly/engine/internal/core/reachability/lootBounds.ts';
import { buildOperations } from '@skelly/engine/internal/core/reachability/operations.ts';
import { buildWorldClosureInput } from '@skelly/engine/internal/core/reachability/siteFold.ts';
import { ItemSchema } from '@skelly/engine/internal/core/schema/items.ts';
import { gameMinutes, gamePerHour, gameSeconds, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { safeParse } from 'valibot';
import { describe, expect, it } from 'vitest';
import { baseSources } from '../src/product/content.ts';
import { baseRegistry } from './baseRegistry.ts';
import { fixtureLootContext } from './economyFixtures.ts';

const SHARED_PARSED = parsedFiles();
const int = (n: number): Rational => ({ num: BigInt(n), den: 1n });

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

const buildRecursiveFittedFixture = (base: Registry) => {
  const baseVehItem = base.items.get('car_battery')!;
  const baseVehModel = structuredClone(base.models.get(baseVehItem.model!)!);
  const drops = structuredClone(baseVehItem.vehicle!.drops!);
  const firearmDonor = [...base.items.values()].find((item) => {
    const model = item.model ? base.models.get(item.model) : undefined;
    return Boolean(item.firearm && model?.gun?.attachments?.length && model.gun.attachmentSlots?.length);
  })!;
  const baseGunModel = base.models.get(firearmDonor.model!)!;
  const templateAttachment = baseGunModel.gun!.attachments![0]!;
  const templateAttachItem = [...base.items.values()].find(
    (item) => item.model && base.models.get(item.model)?.gun?.attachment?.id === templateAttachment.id,
  )!;
  const { parts: _attParts, ...baseAttachAtomModel } = structuredClone(base.models.get(templateAttachItem.model!)!);
  const slotId = 'fx_fc_att_slot';
  const attId = 'fx_fc_mid_att';
  const slotDef = {
    id: slotId,
    mount: 'muzzle' as const,
    position: [0, 0, 0.2] as [number, number, number],
    direction: [0, 0, 1] as [number, number, number],
    up: [0, 1, 0] as [number, number, number],
  };
  const attMeta = {
    id: attId,
    kind: 'muzzle-device' as const,
    mount: 'muzzle' as const,
    mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
    properties: {},
  };
  const defaultGunSection = {
    attachmentSlots: [slotDef],
    attachments: [{ ...attMeta, node: templateAttachment.node, mountedAt: slotId }],
  };
  const partBox = [{ min: [0, 0, 0] as [number, number, number], max: [0.4, 0.4, 0.4] as [number, number, number] }];
  const noObstruction = { sight: false, light: 0, sound: false, combat: false } as const;
  const recipeCat = base.recipeCategories.keys().next().value!;
  const baseWholeBp = structuredClone(base.vehicleBlueprints.get('hatchback')!);
  const baseShellFitting = baseWholeBp.fittings.find((f) => f.supportedBy.length === 0)!;
  const baseShellItem = structuredClone(base.items.get(baseShellFitting.part)!);
  const clonedHatchbackFittings = baseWholeBp.fittings.map((f) => ({
    ...f,
    part: f.part === baseShellFitting.part ? 'fx_fc_shell' : f.part,
    ...(f.site === undefined
      ? {}
      : {
          site: {
            ...f.site,
            provider: f.site.provider === baseShellFitting.part ? 'fx_fc_shell' : f.site.provider,
          },
        }),
  }));
  const sampleActor = structuredClone([...base.actors.values()].find((a) => a.severedItems !== null)!);
  const firstBone = Object.keys(sampleActor.severedItems!)[0]!;
  const firstEntry = sampleActor.severedItems![firstBone]![0]!;
  const data = {
    forms: [{ id: 'fx_fc_form', name: 'Fixture assemblies', countLine: '{count} fixture assemblies' }],
    vehicleMounts: [{ id: 'fx_fc_mp', name: 'FC Mount', capability: 'storage' }],
    models: [
      { ...baseAttachAtomModel, id: 'fx_fc_mid_m', gun: { attachment: attMeta } },
      {
        ...baseVehModel,
        id: 'fx_fc_outer_m',
        motion: undefined,
        parts: { body: { massKg: 0.5, centreOfMass: [0, 0, 0], collision: partBox } },
        gun: defaultGunSection,
        stowage: {
          seats: [{ standard: 'fx_fc_std', frame: { position: [0, 0, 0], normal: [0, 0, 1], up: [0, 1, 0] } }],
        },
      },
      {
        ...baseVehModel,
        id: 'fx_fc_part_m',
        motion: undefined,
        parts: { body: { massKg: 1, centreOfMass: [0, 0, 0], collision: partBox } },
        gun: defaultGunSection,
        stowage: {
          slots: [
            {
              id: 'kit',
              accepts: ['fx_fc_std'],
              envelope: { min: [-0.5, -0.5, -0.5], max: [0.5, 0.5, 0.5] },
              frame: { position: [0, 0, 0], normal: [0, 0, 1], up: [0, 1, 0] },
            },
          ],
        },
      },
    ],
    items: [
      {
        id: 'fx_fc_inner',
        name: 'Fixture FC Inner Cell',
        category: 'material',
        weight: 20,
        size: [1, 1],
        workInProgress: false,
        consumable: { capacity: 10 },
      },
      {
        id: 'fx_fc_mid',
        name: 'Fixture FC Mid Module',
        category: 'misc',
        weight: 50,
        size: [1, 1],
        workInProgress: false,
        model: 'fx_fc_mid_m',
        consumableSlot: {
          accepts: ['fx_fc_inner'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(1),
          comesWith: 'fx_fc_inner',
        },
      },
      {
        id: 'fx_fc_box',
        name: 'FC Crate',
        category: 'bag',
        weight: 100,
        size: [2, 2],
        workInProgress: false,
        container: {
          holds: { forms: ['fx_fc_form'], oneKind: true },
          pockets: [{ layout: 'pile', handlingSimSeconds: 1 }],
          maxCount: 2,
        },
      },
      {
        id: 'fx_fc_outer',
        name: 'Fixture FC Outer Assembly',
        category: 'misc',
        size: [2, 2],
        workInProgress: false,
        model: 'fx_fc_outer_m',
        form: 'fx_fc_form',
        packaging: { holder: 'fx_fc_box', count: 1 },
      },
      {
        ...baseShellItem,
        id: 'fx_fc_shell',
        name: 'Fixture FC Shell',
        vehicle: {
          ...baseShellItem.vehicle!,
          sites: { ...baseShellItem.vehicle?.sites, fxr6rack: { main: 'Main' } },
        },
      },
      {
        id: 'fx_fc_part',
        name: 'Fixture FC Vehicle Part',
        category: 'misc',
        size: [2, 2],
        workInProgress: false,
        model: 'fx_fc_part_m',
        container: { pockets: [{ slot: 'kit', layout: 'pile', handlingSimSeconds: simSeconds(1) }] },
        vehicle: { mount: 'fx_fc_mp', capabilities: ['storage'], obstruction: noObstruction, drops },
      },
      {
        id: 'fx_fc_raw',
        name: 'Fixture FC Raw Stock',
        category: 'material',
        weight: 10,
        size: [1, 1],
        workInProgress: false,
      },
      {
        id: 'fx_fc_out',
        name: 'Fixture FC Output',
        category: 'material',
        weight: 10,
        size: [1, 1],
        workInProgress: false,
      },
    ],
    vehicleBlueprints: [
      {
        id: 'fx_fc_veh_bp',
        name: 'Probe 3 Car',
        fittings: [
          ...clonedHatchbackFittings,
          {
            id: 'part',
            part: 'fx_fc_part',
            at: [0, 10, 0],
            supportedBy: [baseShellFitting.id],
            site: { provider: 'fx_fc_shell', key: 'fxr6rack', position: 'main' },
            service: { mount: 'fx_fc_mp', qualities: {}, timeGameMinutes: gameMinutes(1) },
          },
        ],
      },
      {
        id: 'fx_fc_veh_stowed_bp',
        name: 'Probe 3 Stowed Car',
        fittings: [
          ...clonedHatchbackFittings,
          {
            id: 'part',
            part: 'fx_fc_part',
            at: [0, 10, 0],
            supportedBy: [baseShellFitting.id],
            site: { provider: 'fx_fc_shell', key: 'fxr6rack', position: 'main' },
            service: { mount: 'fx_fc_mp', qualities: {}, timeGameMinutes: gameMinutes(1) },
            stowed: { kit: 'fx_fc_outer' },
          },
        ],
      },
    ],
    recipes: [
      {
        id: 'fx_fc_craft_outer',
        category: recipeCat,
        tags: [],
        searchTerms: [],
        result: { item: 'fx_fc_outer', count: 1 },
        timeGameMinutes: gameMinutes(1),
        skills: {},
        qualities: {},
        components: [[{ item: 'fx_fc_raw', count: 1 }]],
      },
      {
        id: 'fx_fc_use_one_inner',
        category: recipeCat,
        tags: [],
        searchTerms: [],
        result: { item: 'fx_fc_out', count: 1 },
        timeGameMinutes: gameMinutes(1),
        skills: {},
        qualities: {},
        components: [[{ item: 'fx_fc_inner', count: 1 }]],
      },
      {
        id: 'fx_fc_use_two_inners',
        category: recipeCat,
        tags: [],
        searchTerms: [],
        result: { item: 'fx_fc_out', count: 1 },
        timeGameMinutes: gameMinutes(1),
        skills: {},
        qualities: {},
        components: [[{ item: 'fx_fc_inner', count: 2 }]],
      },
    ],
    actors: [
      {
        ...sampleActor,
        id: 'fx_fc_actor',
        figureOf: sampleActor.figureOf ?? sampleActor.id,
        capability: undefined,
        loot: undefined,
        outfitBag: undefined,
        severedItems: { [firstBone]: [{ ...firstEntry, item: 'fx_fc_outer' }] },
      },
    ],
  };
  return {
    built: buildRegistry([...baseSources, { source: 'fx-probe3.json', data }], { parsed: SHARED_PARSED }),
    slotId,
  };
};

const buildPackagedVesselFixture = (base: Registry) => {
  const recipeCat = base.recipeCategories.keys().next().value!;
  const liquidId = base.liquids.keys().next().value!;
  const data = {
    forms: [{ id: 'fx_pv_form', name: 'Fixture vials', countLine: '{count} fixture vials' }],
    items: [
      {
        id: 'fx_pv_holder',
        name: 'PV Case',
        category: 'bag',
        weight: 100,
        size: [2, 2],
        workInProgress: false,
        container: {
          holds: { forms: ['fx_pv_form'], oneKind: true },
          pockets: [{ layout: 'pile', handlingSimSeconds: 1 }],
          maxCount: 2,
        },
      },
      {
        id: 'fx_pv_vial',
        name: 'PV Vial',
        category: 'misc',
        weight: 150,
        size: [1, 1],
        workInProgress: false,
        form: 'fx_pv_form',
        vessel: {
          capacityMicrolitres: 500,
          accepts: [liquidId],
          initialContents: { kind: 'filled', liquid: liquidId, volumeMicrolitres: 500 },
        },
        packaging: { holder: 'fx_pv_holder', count: 1 },
      },
      {
        id: 'fx_pv_liq_out',
        name: 'PV Liq Out',
        category: 'material',
        weight: 10,
        size: [1, 1],
        workInProgress: false,
      },
      {
        id: 'fx_pv_solid_out',
        name: 'PV Solid Out',
        category: 'material',
        weight: 10,
        size: [1, 1],
        workInProgress: false,
      },
      {
        id: 'fx_pv_cell',
        name: 'PV Cell',
        category: 'misc',
        weight: 20,
        size: [1, 1],
        workInProgress: false,
        form: 'fx_pv_form',
        consumable: { capacity: 1, rechargeable: { microjoulesPerCharge: 10 } },
        packaging: { holder: 'fx_pv_holder', count: 1 },
      },
      {
        id: 'fx_pv_tool',
        name: 'PV Tool',
        category: 'tool',
        weight: 200,
        size: [2, 1],
        workInProgress: false,
        tool: { qualities: { fxpvchargeq: 1 } },
        consumableSlot: {
          accepts: ['fx_pv_cell'],
          swapSimSeconds: 1,
          drainPerGameHour: 6.6,
        },
      },
    ],
    loot: [
      {
        id: 'fx_pv_table',
        rolls: [1, 1],
        entries: [{ id: 'e1', item: 'fx_pv_vial', weight: 1 }],
      },
    ],
    itemEconomy: [
      {
        id: 'fx_pv_vial',
        usage: ['Residential', 'Industrial', 'Medical', 'Hunting', 'Police', 'Military', 'Infected'],
        tiers: ['Tier1', 'Tier2', 'Tier3'],
        notLoot: false,
      },
    ],
    recipes: [
      {
        id: 'fx_pv_use_liquid',
        category: recipeCat,
        tags: [],
        searchTerms: [],
        result: { item: 'fx_pv_liq_out', count: 1 },
        timeGameMinutes: 1,
        skills: {},
        qualities: {},
        components: [[{ liquid: liquidId, volumeMicrolitres: 250 }]],
      },
      {
        id: 'fx_pv_use_solid',
        category: recipeCat,
        tags: [],
        searchTerms: [],
        result: { item: 'fx_pv_solid_out', count: 1 },
        timeGameMinutes: 1,
        skills: {},
        qualities: {},
        components: [[{ item: 'fx_pv_vial', count: 1 }]],
      },
      {
        id: 'fx_pv_use_charge',
        category: recipeCat,
        tags: [],
        searchTerms: [],
        result: { item: 'fx_pv_solid_out', count: 1 },
        timeGameMinutes: 5,
        skills: {},
        qualities: { fxpvchargeq: 1 },
        components: [[{ item: 'fx_pv_liq_out', count: 1 }]],
      },
    ],
  };
  return {
    built: buildRegistry([...baseSources, { source: 'fx-packaged-vessel.json', data }], { parsed: SHARED_PARSED }),
    liquidId,
  };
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
    expect(oneWrench.getInternalError()).toBeUndefined();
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
    expect(twoWrenches.getInternalError()).toBeUndefined();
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
    expect(stationOnly.getInternalError()).toBeUndefined();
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
    expect(withHandheld.getInternalError()).toBeUndefined();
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
    expect(res.getInternalError()).toBeUndefined();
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

    expect(res.getInternalError()).toBeUndefined();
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
    expect(noReceiver.getInternalError()).toBeUndefined();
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
    expect(withReceiver.getInternalError()).toBeUndefined();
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
    expect(soleRemovable.getInternalError()).toBeUndefined();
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
    expect(permRes.getInternalError()).toBeUndefined();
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
    const one = runWithCount(1);
    expect(one.getInternalError()).toBeUndefined();
    expect(one.admittedRecipes.has('fx_multi_craft')).toBe(false);
    // Positive control: 2 copies suffice (1 consumed + 1 retained supplying both fxCut and fxPry).
    const two = runWithCount(2);
    expect(two.getInternalError()).toBeUndefined();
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
    expect(one.getInternalError()).toBeUndefined();
    expect(one.admittedOps.has('pieceTakeApart:fx_twin_bench')).toBe(false);
    expect(one.presentItems.has('fx_twin_part')).toBe(false);

    // Positive control: two identical standing benches supply each other and record stationQuality evidence.
    const two = runWithBenches(2);
    expect(two.getInternalError()).toBeUndefined();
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
    const oneEach = runWithCounts(1, 1);
    expect(oneEach.getInternalError()).toBeUndefined();
    expect(oneEach.admittedRecipes.has('fx_two_prov_craft')).toBe(false);
    // Positive controls: a single extra copy of either A or B covers both qualities and admits the recipe.
    const extraA = runWithCounts(2, 1);
    expect(extraA.getInternalError()).toBeUndefined();
    expect(extraA.admittedRecipes.has('fx_two_prov_craft')).toBe(true);
    const extraB = runWithCounts(1, 2);
    expect(extraB.getInternalError()).toBeUndefined();
    expect(extraB.admittedRecipes.has('fx_two_prov_craft')).toBe(true);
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
    expect(both.getInternalError()).toBeUndefined();
    expect(both.drawableLiquids.has('fx_rec_a8')).toBe(true);
    expect(both.drawableLiquids.has('fx_rec_b8')).toBe(true);
    expect(both.admittedRecipes.has('fx_use_both8')).toBe(true);

    // Negative control: without a receiver for fx_rec_b8, only fx_rec_a8 is recovered and fx_use_both8 fails.
    const onlyA = run(false);
    expect(onlyA.getInternalError()).toBeUndefined();
    expect(onlyA.drawableLiquids.has('fx_rec_a8')).toBe(true);
    expect(onlyA.drawableLiquids.has('fx_rec_b8')).toBe(false);
    expect(onlyA.admittedRecipes.has('fx_use_both8')).toBe(false);
  });

  it('aggregates repeated same-liquid component groups per result unit and skips indivisible volumes (R4 Finding 5)', () => {
    const reg = baseRegistry();
    reg.recipes.clear();
    const sampleLiq = structuredClone(reg.liquids.values().next().value!);
    reg.liquids.set('fx_sum_liq', { ...sampleLiq, id: 'fx_sum_liq', name: 'Sum Liquid' });
    addItem(reg, 'fx_sum_solid');
    addItem(reg, 'fx_sum_out');
    addItem(reg, 'fx_sum_donor', {
      disassembly: {
        skill: 'crafting',
        timeGameMinutes: gameMinutes(1),
        qualities: {},
        yields: [{ item: 'fx_sum_solid', count: 2, fractions: [0.5, 1], rounding: 'floor' }],
        liquidRecovery: { fractions: [0.5, 1], rounding: 'floor' },
      },
    });
    addItem(reg, 'fx_indiv_donor', {
      disassembly: {
        skill: 'crafting',
        timeGameMinutes: gameMinutes(1),
        qualities: {},
        yields: [{ item: 'fx_sum_solid', count: 2, fractions: [0.5, 1], rounding: 'floor' }],
        liquidRecovery: { fractions: [0.5, 1], rounding: 'floor' },
      },
    });
    addItem(reg, 'fx_sum_jug', {
      vessel: {
        capacityMicrolitres: 2000,
        accepts: ['fx_sum_liq'],
        initialContents: { kind: 'filled', liquid: 'fx_sum_liq', volumeMicrolitres: 1000 },
      },
    });
    addItem(reg, 'fx_sum_rx', {
      vessel: { capacityMicrolitres: 2000, accepts: ['fx_sum_liq'], initialContents: { kind: 'empty' } },
    });
    for (const id of ['fx_sum_donor', 'fx_indiv_donor', 'fx_sum_jug', 'fx_sum_rx']) {
      expect(safeParse(ItemSchema, reg.items.get(id)).success).toBe(true);
    }
    // Single-result donor consumes TWO mandatory groups of 500 uL each -> 1,000 uL embedded per unit;
    // at skill 0 (fraction 0.5) recovery yields 500 uL (vs 250 uL if only one group were recorded).
    reg.recipes.set('fx_craft_sum_donor', {
      id: 'fx_craft_sum_donor',
      category: 'fixture',
      tags: [],
      searchTerms: [],
      result: { item: 'fx_sum_donor', count: 1 },
      timeGameMinutes: gameMinutes(1),
      skills: {},
      qualities: {},
      components: [
        [{ liquid: 'fx_sum_liq', volumeMicrolitres: 500 }],
        [{ liquid: 'fx_sum_liq', volumeMicrolitres: 500 }],
      ],
    });
    // Indivisible control: count 2 with 501 uL (501 % 2 !== 0) -> nextLiquidPerUnit skips it -> 0 uL embedded!
    reg.recipes.set('fx_craft_indiv_donor', {
      id: 'fx_craft_indiv_donor',
      category: 'fixture',
      tags: [],
      searchTerms: [],
      result: { item: 'fx_indiv_donor', count: 2 },
      timeGameMinutes: gameMinutes(1),
      skills: {},
      qualities: {},
      components: [[{ liquid: 'fx_sum_liq', volumeMicrolitres: 501 }]],
    });
    reg.recipes.set('fx_final_sum_craft', {
      id: 'fx_final_sum_craft',
      category: 'fixture',
      tags: [],
      searchTerms: [],
      result: { item: 'fx_sum_out', count: 1 },
      timeGameMinutes: gameMinutes(1),
      skills: {},
      qualities: {},
      components: [[{ item: 'fx_sum_solid', count: 1 }], [{ liquid: 'fx_sum_liq', volumeMicrolitres: 500 }]],
    });
    reg.recipes.set('fx_final_over_craft', {
      id: 'fx_final_over_craft',
      category: 'fixture',
      tags: [],
      searchTerms: [],
      result: { item: 'fx_sum_out', count: 1 },
      timeGameMinutes: gameMinutes(1),
      skills: {},
      qualities: {},
      components: [[{ item: 'fx_sum_solid', count: 1 }], [{ liquid: 'fx_sum_liq', volumeMicrolitres: 501 }]],
    });

    const bounds = createWorldBounds();
    addItemToBounds(bounds, {
      type: 'fx_sum_jug',
      count: 1,
      mayBeEmpty: false,
      filledLiquid: { liquid: 'fx_sum_liq', minVolume: 1000, maxVolume: 1000 },
      origin: 'test',
    });
    addItemToBounds(bounds, { type: 'fx_sum_rx', count: 1, origin: 'test' });
    const res = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds,
        startingKnownRecipes: new Set(['fx_craft_sum_donor', 'fx_final_sum_craft', 'fx_final_over_craft']),
      }),
    );
    expect(res.getInternalError()).toBeUndefined();
    expect(res.admittedRecipes.has('fx_final_sum_craft')).toBe(true);
    expect(res.admittedRecipes.has('fx_final_over_craft')).toBe(false);

    // Indivisible negative control: no liquidRecover op is emitted for fx_indiv_donor.
    const ops = buildOperations({ registry: reg });
    expect(ops.some((o) => o.id === 'liquidRecover:disassembly:fx_indiv_donor')).toBe(false);
  });

  it('mints and extracts recursive factory-fitted children across recipes, fixed loot, kits, vehicles, actors, and packages using merged-content-valid fixtures (R4 Finding 4, R6 Finding 7)', () => {
    const { built, slotId } = buildRecursiveFittedFixture(baseRegistry());
    expect(built.issues).toEqual([]);
    const reg = built.registry;

    // Runtime check: factory-creating fx_fc_outer builds outer -> mid (attachment) -> inner (consumable), and packs into fx_fc_box.
    const factory = new ItemFactory();
    const created = factory.create(reg, 'fx_fc_outer');
    expect(created.slots?.[slotId]?.type).toBe('fx_fc_mid');
    expect(created.slots?.[slotId]?.slots?.consumable?.type).toBe('fx_fc_inner');
    const holder = packed(factory, reg, 'fx_fc_box', created);
    expect(holder.pockets?.[0]?.[0]?.item.type).toBe('fx_fc_outer');

    // 1. Recipe output mints recursive grandchild fx_fc_inner (exact count 1, NOT 2).
    const craftBounds = createWorldBounds();
    addItemToBounds(craftBounds, { type: 'fx_fc_raw', count: 1, origin: 'test' });
    const craftRes = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: craftBounds,
        recipeIds: new Set(['fx_fc_craft_outer', 'fx_fc_use_one_inner', 'fx_fc_use_two_inners']),
        startingKnownRecipes: new Set(['fx_fc_craft_outer', 'fx_fc_use_one_inner', 'fx_fc_use_two_inners']),
      }),
    );
    expect(craftRes.getInternalError()).toBeUndefined();
    expect(craftRes.admittedRecipes.has('fx_fc_use_one_inner')).toBe(true);
    expect(craftRes.admittedRecipes.has('fx_fc_use_two_inners')).toBe(false);

    // 2. Loose fixed loot extracts outer -> mid -> inner with exact count 1 (no double-counting).
    const lootBounds = createWorldBounds();
    addFixedLootItemBounds(
      { registry: reg },
      lootBounds,
      { item: 'fx_fc_outer', count: 1, loose: true, placement: 'surface' },
      { origin: 'test' },
    );
    expect(lootBounds.items.get('fx_fc_mid')?.count).toBe(1);
    expect(lootBounds.items.get('fx_fc_inner')?.count).toBe(1);

    // 3. Multiplicity control: two separate 1-unit packages extract 2 boxes + 2 outer -> 2 mid -> 2 inner.
    const pkgBounds = createWorldBounds();
    addFixedLootItemBounds(
      { registry: reg },
      pkgBounds,
      { item: 'fx_fc_outer', count: 2, placement: 'surface' },
      { origin: 'test' },
    );
    expect(pkgBounds.items.get('fx_fc_box')?.count).toBe(2);
    expect(pkgBounds.items.get('fx_fc_outer')?.count).toBe(2);
    expect(pkgBounds.items.get('fx_fc_mid')?.count).toBe(2);
    expect(pkgBounds.items.get('fx_fc_inner')?.count).toBe(2);

    // 4. Start kit extracts recursive grandchild fx_fc_inner cleanly with exact count 1.
    const sampleStart = structuredClone(reg.starts.values().next().value!);
    const kitBounds = createWorldBounds();
    addStartKitBounds({ registry: reg }, kitBounds, {
      ...sampleStart,
      id: 'fx_fc_kit_start',
      kit: [{ id: 'o1', item: 'fx_fc_outer', destination: { kind: 'pile', pos: [0, 0, 0] } }],
    });
    expect(kitBounds.items.get('fx_fc_mid')?.count).toBe(1);
    expect(kitBounds.items.get('fx_fc_inner')?.count).toBe(1);

    // 5. scope: 'items' seed extracts recursive grandchild fx_fc_inner cleanly.
    const seedRes = checkReachability(reg, {
      mode: 'any-alternative',
      siteIds: [],
      itemIds: new Set(['fx_fc_outer']),
      startingKnownRecipes: new Set(['fx_fc_use_one_inner', 'fx_fc_use_two_inners']),
      recipeIds: new Set(['fx_fc_use_one_inner', 'fx_fc_use_two_inners']),
    });
    expect(seedRes.internalErrors).toEqual([]);
    expect(seedRes.presentItems.has('fx_fc_inner')).toBe(true);
    expect(seedRes.executableRecipes.has('fx_fc_use_one_inner')).toBe(true);
    expect(seedRes.executableRecipes.has('fx_fc_use_two_inners')).toBe(false);

    // 6. Vehicle stowed cargo and removed vehicle part both mint recursive factory-fitted grandchildren.
    expect(
      parkedVehicleIssues(reg, [
        { blueprint: 'fx_fc_veh_bp', placementKey: 'pkfc1' },
        { blueprint: 'fx_fc_veh_stowed_bp', placementKey: 'pkfc2' },
      ]),
    ).toEqual([]);
    const stowedBounds = createWorldBounds();
    addVehicleToBounds(stowedBounds, { blueprint: 'fx_fc_veh_stowed_bp' }, 1);
    const stowedClosure = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: stowedBounds,
        recipeIds: new Set(['fx_fc_use_one_inner', 'fx_fc_use_two_inners']),
        startingKnownRecipes: new Set(['fx_fc_use_one_inner', 'fx_fc_use_two_inners']),
      }),
    );
    expect(stowedClosure.getInternalError()).toBeUndefined();
    expect(stowedClosure.admittedRecipes.has('fx_fc_use_two_inners')).toBe(true);

    const partOnlyBounds = createWorldBounds();
    addVehicleToBounds(partOnlyBounds, { blueprint: 'fx_fc_veh_bp' }, 1);
    const partOnlyClosure = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: partOnlyBounds,
        recipeIds: new Set(['fx_fc_use_one_inner', 'fx_fc_use_two_inners']),
        startingKnownRecipes: new Set(['fx_fc_use_one_inner', 'fx_fc_use_two_inners']),
      }),
    );
    expect(partOnlyClosure.getInternalError()).toBeUndefined();
    expect(partOnlyClosure.admittedRecipes.has('fx_fc_use_one_inner')).toBe(true);
    expect(partOnlyClosure.admittedRecipes.has('fx_fc_use_two_inners')).toBe(false);

    // 7. Actor severed item extracts recursive grandchild fx_fc_inner cleanly with exact count 1.
    const actorBounds = createWorldBounds();
    addActorToBounds(actorBounds, 'fx_fc_actor', 1);
    const actorClosure = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: actorBounds,
        recipeIds: new Set(['fx_fc_use_one_inner', 'fx_fc_use_two_inners']),
        startingKnownRecipes: new Set(['fx_fc_use_one_inner', 'fx_fc_use_two_inners']),
      }),
    );
    expect(actorClosure.getInternalError()).toBeUndefined();
    expect(actorClosure.presentItems.has('fx_fc_inner')).toBe(true);
    expect(actorClosure.admittedRecipes.has('fx_fc_use_one_inner')).toBe(true);
    expect(actorClosure.admittedRecipes.has('fx_fc_use_two_inners')).toBe(false);
  });

  it('preserves packaged vessel liquid contents and fixed-row overrides across fixed and rolled loot (R6 Finding 1)', () => {
    const { built, liquidId } = buildPackagedVesselFixture(baseRegistry());
    expect(built.issues).toEqual([]);
    const reg = built.registry;

    // Runtime check: Inventory.createRolled preserves factory liquid contents inside the packed holder.
    const inv = new Inventory(reg);
    const packedVial = inv.createRolled({ type: 'fx_pv_vial', count: 1, condition: 1, holder: 'fx_pv_holder' });
    expect(packedVial.type).toBe('fx_pv_holder');
    expect(packedVial.pockets?.[0]?.[0]?.item.liquidContents).toEqual({
      kind: 'filled',
      liquid: liquidId,
      volumeMicrolitres: 500,
    });

    const liqOnly = new Set(['fx_pv_use_liquid']);
    const solidOnly = new Set(['fx_pv_use_solid']);

    // 1. Fixed packaged loot: liquid recipe admits AND filled vessel cannot satisfy empty-vessel solid component
    // when no recipe drains the vial.
    const fixedBounds = createWorldBounds();
    addFixedLootItemBounds(
      { registry: reg },
      fixedBounds,
      { item: 'fx_pv_vial', count: 1, placement: 'surface' },
      { origin: 'test' },
    );
    const fixedLiqClosure = computeClosure(
      buildWorldClosureInput({ registry: reg, bounds: fixedBounds, recipeIds: liqOnly, startingKnownRecipes: liqOnly }),
    );
    expect(fixedLiqClosure.getInternalError()).toBeUndefined();
    expect(fixedLiqClosure.drawableLiquids.has(liquidId)).toBe(true);
    expect(fixedLiqClosure.admittedRecipes.has('fx_pv_use_liquid')).toBe(true);

    const fixedSolidClosure = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: fixedBounds,
        recipeIds: solidOnly,
        startingKnownRecipes: solidOnly,
      }),
    );
    expect(fixedSolidClosure.getInternalError()).toBeUndefined();
    expect(fixedSolidClosure.admittedRecipes.has('fx_pv_use_solid')).toBe(false);

    // 2. Rolled packaged loot: identical preservation of factory-filled liquid and non-empty vessel state.
    const rolledBounds = extractLootTableBounds({ registry: reg }, 'fx_pv_table', {
      context: fixtureLootContext(),
      required: true,
      topLevel: true,
      origin: 'test',
    });
    const rolledLiqClosure = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: rolledBounds,
        recipeIds: liqOnly,
        startingKnownRecipes: liqOnly,
      }),
    );
    expect(rolledLiqClosure.getInternalError()).toBeUndefined();
    expect(rolledLiqClosure.admittedRecipes.has('fx_pv_use_liquid')).toBe(true);

    const rolledSolidClosure = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: rolledBounds,
        recipeIds: solidOnly,
        startingKnownRecipes: solidOnly,
      }),
    );
    expect(rolledSolidClosure.getInternalError()).toBeUndefined();
    expect(rolledSolidClosure.admittedRecipes.has('fx_pv_use_solid')).toBe(false);

    // 3. Fixed-row override (`liquidContents: { kind: 'empty' }`): drops liquid and unlocks solid-component consumption.
    const emptyOverrideBounds = createWorldBounds();
    addFixedLootItemBounds(
      { registry: reg },
      emptyOverrideBounds,
      { item: 'fx_pv_vial', count: 1, placement: 'surface', liquidContents: { kind: 'empty' } },
      { origin: 'test' },
    );
    const both = new Set(['fx_pv_use_liquid', 'fx_pv_use_solid']);
    const emptyClosure = computeClosure(
      buildWorldClosureInput({
        registry: reg,
        bounds: emptyOverrideBounds,
        recipeIds: both,
        startingKnownRecipes: both,
      }),
    );
    expect(emptyClosure.getInternalError()).toBeUndefined();
    expect(emptyClosure.admittedRecipes.has('fx_pv_use_liquid')).toBe(false);
    expect(emptyClosure.admittedRecipes.has('fx_pv_use_solid')).toBe(true);

    // 4. Packaged rechargeable fixed loot preserves fractional `charges` (R7 Delta Finding 1):
    // capacity 1, 10 uJ/charge, authored charge 0.56 -> runtime consumableCovers accepts 0.55 draw (5 min @ 6.6/h).
    const packedCell = inv.createRolled({
      type: 'fx_pv_cell',
      count: 1,
      condition: 1,
      charge: 0.56,
      holder: 'fx_pv_holder',
    });
    const unpackedCell = packedCell.pockets![0]![0]!.item;
    expect(unpackedCell.charges).toBe(0.56);
    expect(unpackedCell.batteryMicrojoules).toBeUndefined();
    const loadedTool = {
      ...inv.create('fx_pv_tool'),
      slots: { [CONSUMABLE_SLOT]: unpackedCell },
    };
    const recipeDrain = drainOver(
      reg,
      loadedTool,
      gameSeconds(
        craftWorkDuration(reg, reg.recipes.get('fx_pv_use_charge')!, { skills: {}, knownRecipes: new Set() }),
      ),
    );
    expect(recipeDrain).toBeCloseTo(0.55, 10);
    expect(consumableCovers(reg, loadedTool, recipeDrain)).toBe(true);

    const runPackagedCharge = (charge: number) => {
      const b = createWorldBounds();
      addFixedLootItemBounds(
        { registry: reg },
        b,
        { item: 'fx_pv_cell', count: 1, charge, placement: 'surface' },
        { origin: 'test' },
      );
      addItemToBounds(b, { type: 'fx_pv_tool', count: 1, origin: 'test' });
      addItemToBounds(b, { type: 'fx_pv_liq_out', count: 1, origin: 'test' });
      return computeClosure(
        buildWorldClosureInput({
          registry: reg,
          bounds: b,
          recipeIds: new Set(['fx_pv_use_charge']),
          startingKnownRecipes: new Set(['fx_pv_use_charge']),
        }),
      );
    };

    const fractionalPass = runPackagedCharge(0.56);
    expect(fractionalPass.getInternalError()).toBeUndefined();
    expect(fractionalPass.itemCharge.get('fx_pv_cell')).toBe(5);
    expect(fractionalPass.admittedRecipes.has('fx_pv_use_charge')).toBe(true);

    const fractionalFail = runPackagedCharge(0.54);
    expect(fractionalFail.getInternalError()).toBeUndefined();
    expect(fractionalFail.admittedRecipes.has('fx_pv_use_charge')).toBe(false);
  });
});
