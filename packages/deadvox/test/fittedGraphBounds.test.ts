import { authoringIssues } from '@skelly/engine/content';
import { housingContentIssues } from '@skelly/engine/internal/core/housing.ts';
import {
  addFactoryFittedChildren,
  containerRoom,
  ItemFactory,
  MAX_DEFAULT_FITTED_NODES,
  weightOf,
} from '@skelly/engine/internal/core/items.ts';
import { reversibleFamilyIssues } from '@skelly/engine/internal/core/reversibleFamilies.ts';
import { gameMinutes } from '@skelly/engine/internal/core/time.ts';
import { describe, expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { baseRegistry as cloneBaseRegistry, overlayContent } from './baseRegistry.ts';
import { buildFixtureRegistry as buildRegistry, FIXTURE_MATERIAL, fixtureBreach } from './economyFixtures.ts';
import { baseSupport, checkReversibleFamily } from './fixtures/reversibleFamilyFixtures.ts';

const ARRAY_INDEX_KEY = /^\d+$/;
const base = baseContentSources();
const baseRegistry = cloneBaseRegistry();

describe('fitted graph and housing admission bounds', () => {
  it('reports cyclic comesWith items referenced by actorOutfits fixed carried and worn entries without throwing', () => {
    const baseOutfit = [...baseRegistry.actorOutfits.values()][0]!;
    const outfitCycle = buildRegistry([
      ...base,
      {
        source: 'fixture-outfit-cycle.json',
        data: {
          items: [
            {
              id: 'fixture_outfit_cycle_a',
              name: 'Fixture outfit cycle A',
              category: 'light',
              weight: 50,
              size: [1, 1],
              consumable: { capacity: 10 },
              consumableSlot: {
                accepts: ['fixture_outfit_cycle_b'],
                comesWith: 'fixture_outfit_cycle_b',
                swapSimSeconds: 1,
                drainPerGameHour: 1,
              },
            },
            {
              id: 'fixture_outfit_cycle_b',
              name: 'Fixture outfit cycle B',
              category: 'light',
              weight: 50,
              size: [1, 1],
              consumable: { capacity: 10 },
              consumableSlot: {
                accepts: ['fixture_outfit_cycle_a'],
                comesWith: 'fixture_outfit_cycle_a',
                swapSimSeconds: 1,
                drainPerGameHour: 1,
              },
            },
          ],
          actorOutfits: [
            {
              ...baseOutfit,
              id: 'fixture_cyclic_supply_outfit',
              worn: {
                head: { item: 'fixture_outfit_cycle_a', charge: 1 },
              },
              carried: {
                kind: 'fixed',
                items: [{ item: 'fixture_outfit_cycle_a', charge: 1 }],
              },
            },
          ],
        },
      },
    ]);
    expect(outfitCycle.issues).toContainEqual(
      expect.objectContaining({
        path: 'items[0].consumableSlot.comesWith',
        message: expect.stringContaining('default fitted slots loop'),
      }),
    );
  });

  it('bounds binary-diamond default-fitted DAGs in admission, factory creation, and DAG aggregation', () => {
    const firearmWithTwoAttachments = [...baseRegistry.items.values()].find((item) => {
      const attachments = item.model ? baseRegistry.models.get(item.model)?.gun?.attachments : undefined;
      return (attachments?.length ?? 0) >= 2;
    });
    const firearmDonor =
      firearmWithTwoAttachments ??
      [...baseRegistry.items.values()].find((item) => {
        const attachments = item.model ? baseRegistry.models.get(item.model)?.gun?.attachments : undefined;
        return (attachments?.length ?? 0) >= 1;
      });
    expect(firearmDonor).toBeDefined();
    const baseGunModel = baseRegistry.models.get(firearmDonor!.model!)!;
    const templateAttachment = baseGunModel.gun!.attachments![0]!;
    const templateSlot = baseGunModel.gun!.attachmentSlots!.find((slot) => slot.id === templateAttachment.mountedAt)!;
    const { node: _node, mountedAt: _mountedAt, ...attachmentFields } = templateAttachment;
    const attachProperties =
      attachmentFields.mount !== 'muzzle' && attachmentFields.properties.railSpanNotches === undefined
        ? { ...attachmentFields.properties, railSpanNotches: { minOffset: 0, maxOffset: 0 } }
        : attachmentFields.properties;
    const depth = 60;
    const diamondSlots = [
      {
        ...templateSlot,
        id: 'slotA',
        ...(templateSlot.railId === undefined ? {} : { railId: 'fixture_rail_a', notchIndex: 0 }),
      },
      {
        ...templateSlot,
        id: 'slotB',
        ...(templateSlot.railId === undefined ? {} : { railId: 'fixture_rail_b', notchIndex: 0 }),
      },
    ];
    const hasCompatibility = baseGunModel.gun!.compatibility !== undefined;
    const models = Array.from({ length: depth }, (_, level) => {
      const attachId = `fixture_diamond_attach_${level}`;
      const nextAttachId = `fixture_diamond_attach_${level + 1}`;
      const isLeaf = level === depth - 1;
      const compatibility = isLeaf ? {} : { slotA: [nextAttachId], slotB: [nextAttachId] };
      return {
        ...baseGunModel,
        id: `fixture_diamond_model_${level}`,
        gun: {
          ...baseGunModel.gun!,
          attachment: {
            ...attachmentFields,
            id: attachId,
            properties: attachProperties,
          },
          attachmentSlots: isLeaf ? [] : diamondSlots,
          attachments: isLeaf
            ? []
            : [
                { ...templateAttachment, id: nextAttachId, mountedAt: 'slotA' },
                { ...templateAttachment, id: nextAttachId, mountedAt: 'slotB' },
              ],
          compatibilityPairs: undefined,
          ...(hasCompatibility ? { compatibility } : {}),
        },
      };
    });
    const items = Array.from({ length: depth }, (_, level) => ({
      id: `fixture_diamond_item_${level}`,
      name: `Diamond ${level}`,
      category: 'weapon' as const,
      size: [1 + (level % 6), 1 + Math.floor(level / 6)] as [number, number],
      firearm: firearmDonor!.firearm,
      model: `fixture_diamond_model_${level}`,
      workInProgress: false,
    }));
    const built = buildRegistry([
      ...base,
      {
        source: 'fixture-diamond-dag.json',
        data: { models, items },
      },
    ]);
    expect(built.issues).toContainEqual(
      expect.objectContaining({
        path: 'items[0].model',
        message: expect.stringContaining(`default fitted slot expansion exceeds ${MAX_DEFAULT_FITTED_NODES} items`),
      }),
    );

    const unvalidated = overlayContent(cloneBaseRegistry(), [
      { source: 'fixture-diamond-dag.json', data: { models, items } },
    ]);
    expect(() => new ItemFactory().create(unvalidated, 'fixture_diamond_item_0')).toThrow(
      `Default fitted slot expansion for "fixture_diamond_item_0" exceeds ${MAX_DEFAULT_FITTED_NODES} items`,
    );

    const balance = new Map<string, bigint>();
    addFactoryFittedChildren(unvalidated, balance, 'fixture_diamond_item_0', 1n);
    expect(balance.get(`fixture_diamond_item_${depth - 1}`)).toBe(1n << BigInt(depth - 1));
    expect(balance.get('fixture_diamond_item_1')).toBe(2n);
  });

  it('handles 10,000-slot housing blueprints with all slots in failure.among without quadratic blowup', () => {
    const slotCount = 10_000;
    const slots = Array.from({ length: slotCount }, (_, index) => ({
      id: `slot_${index}`,
      name: `Slot ${index}`,
      accepts: ['fixture_housing_ok', 'fixture_housing_bad'],
      initial: { item: 'fixture_housing_ok', condition: [0.8, 1] as [number, number] },
      failed: { item: 'fixture_housing_bad', condition: [0.1, 0.2] as [number, number] },
      service: { timeGameMinutes: 2 },
    }));
    const built = buildRegistry([
      ...base,
      {
        source: 'fixture-huge-housing.json',
        data: {
          items: [
            { id: 'fixture_housing_ok', name: 'Housing OK', category: 'material', weight: 10, size: [1, 1] },
            { id: 'fixture_housing_bad', name: 'Housing Bad', category: 'material', weight: 10, size: [1, 2] },
          ],
          partBlueprints: [
            {
              id: 'fixture_huge_housing_bp',
              failure: { among: slots.map(({ id }) => id) },
              slots,
            },
          ],
          furniture: [
            {
              id: 'fixture_huge_housing',
              name: 'Fixture huge housing',
              size: [1, 1, 1],
              color: '#808080',
              massKg: 5,
              breach: fixtureBreach(),
              material: FIXTURE_MATERIAL,
              takeApart: { parts: 'fixture_huge_housing_bp' },
            },
          ],
          recipeCategories: [{ id: 'fixture_huge_cat', label: 'Huge Housing', order: 1 }],
          recipes: [
            {
              id: 'fixture_build_huge_housing',
              category: 'fixture_huge_cat',
              tags: [],
              searchTerms: [],
              placementReviewOrder: 'spot-first' as const,
              result: { entity: 'fixture_huge_housing', count: 1 },
              timeGameMinutes: 10,
              skills: {},
              qualities: {},
              components: [
                [{ item: 'fixture_housing_ok', count: slotCount - 1 }],
                [{ item: 'fixture_housing_bad', count: 1 }],
              ],
            },
          ],
        },
      },
    ]);
    expect(built.issues.filter(({ source }) => source === 'fixture-huge-housing.json')).toEqual([]);
    const authoring = authoringIssues(built.registry).filter(({ source }) => source === 'fixture-huge-housing.json');
    expect(authoring).toContainEqual(
      expect.objectContaining({
        path: 'recipes[0].result',
        message: expect.stringContaining('lossless wear or charge reset'),
      }),
    );
  });

  it('bounds diagnostics and work on a 2,000-recipe family whose shared target returns all unique inputs', () => {
    const recipeCount = 2000;
    const inputItems = Array.from({ length: recipeCount }, (_, index) => ({
      id: `fixture_sat_in_${index}`,
      name: `SI${index.toString(36)}`,
      category: 'material' as const,
      weight: 10,
      size: [1 + (index % 4), 1 + (Math.floor(index / 4) % 4)] as [number, number],
    }));
    const recipes = Array.from({ length: recipeCount }, (_, index) => ({
      id: `fixture_sat_make_${index}`,
      category: 'materials',
      tags: [],
      searchTerms: [],
      result: { item: 'fixture_sat_target', count: 1 },
      timeGameMinutes: 2,
      skills: { crafting: 0 },
      qualities: {},
      components: [[{ item: 'fastener', count: 1 }], [{ item: `fixture_sat_in_${index}`, count: 1 }]],
    }));
    const saturated = checkReversibleFamily({
      items: [
        {
          id: 'fixture_sat_target',
          name: 'Saturated target',
          category: 'misc',
          weight: 500,
          size: [2, 2],
          disassembly: {
            timeGameMinutes: 2,
            skill: 'crafting',
            yields: inputItems.map(({ id }) => ({
              item: id,
              count: 1,
              fractions: [0.5, 1] as [number, number],
              rounding: 'floor' as const,
            })),
          },
        },
        ...inputItems,
      ],
      recipes,
    });
    expect(saturated.buildIssues).toEqual([]);
    expect(saturated.authoring.length).toBeLessThanOrEqual(257);
    expect(saturated.authoring).toContainEqual(
      expect.objectContaining({
        message: expect.stringContaining('reversible family issues omitted'),
      }),
    );
  });

  it('matches runtime IEEE-754 mass accumulation for packaged vessels with initial liquid and fitted slots', () => {
    const firearmDonor = [...baseRegistry.items.values()].find((item) => {
      const attachments = item.model ? baseRegistry.models.get(item.model)?.gun?.attachments : undefined;
      return (attachments?.length ?? 0) >= 1;
    });
    expect(firearmDonor).toBeDefined();
    const baseGunModel = baseRegistry.models.get(firearmDonor!.model!)!;
    const templateAttachment = baseGunModel.gun!.attachments![0]!;
    const templateSlot = baseGunModel.gun!.attachmentSlots!.find((slot) => slot.id === templateAttachment.mountedAt)!;
    const templateAttachItem = [...baseRegistry.items.values()].find(
      (item) =>
        item.model !== undefined && baseRegistry.models.get(item.model)?.gun?.attachment?.id === templateAttachment.id,
    )!;
    const baseAttachModel = baseRegistry.models.get(templateAttachItem.model!)!;
    const { parts: _gunParts, ...baseGunAtomModel } = baseGunModel;
    const { parts: _attachParts, ...baseAttachAtomModel } = baseAttachModel;
    const fixtureAttachment = {
      id: 'fixture_float_attach',
      kind: templateSlot.mount === 'muzzle' ? ('muzzle-device' as const) : ('iron-sight' as const),
      mount: templateSlot.mount,
      mountFrame: templateAttachment.mountFrame,
      properties: templateSlot.mount === 'muzzle' ? {} : { railSpanNotches: { minOffset: 0, maxOffset: 0 } },
    };

    const liquidGrams = (200 * 1) / 1000;
    const expectedMassGrams = 0.1 + liquidGrams + 0.3;
    expect(expectedMassGrams).toBeGreaterThan(0.6);
    expect(0.1 + (liquidGrams + 0.3)).toBe(0.6);

    const buildWithLimit = (maxMassGrams: number) =>
      buildRegistry([
        ...base,
        {
          source: `fixture-float-mass-${maxMassGrams}.json`,
          data: {
            liquids: [{ id: 'fixture_float_liquid', name: 'Fixture float liquid', densityGramsPerMillilitre: 1 }],
            forms: [{ id: 'fixture_float_form', name: 'Float unit', countLine: '{count} units' }],
            models: [
              {
                ...baseAttachAtomModel,
                id: 'fixture_float_attach_model',
                gun: { attachment: fixtureAttachment },
              },
              {
                ...baseGunAtomModel,
                id: 'fixture_float_vessel_model',
                gun: {
                  ...baseGunModel.gun!,
                  attachmentSlots: [templateSlot],
                  attachments: [{ ...fixtureAttachment, node: templateAttachment.node, mountedAt: templateSlot.id }],
                  compatibilityPairs: undefined,
                  ...(baseGunModel.gun!.compatibility === undefined
                    ? {}
                    : { compatibility: { [templateSlot.id]: ['fixture_float_attach'] } }),
                },
              },
            ],
            items: [
              {
                id: 'fixture_float_attach_item',
                name: 'Fixture float attach',
                category: 'misc',
                weight: 0.3,
                size: [1, 1],
                model: 'fixture_float_attach_model',
                workInProgress: false,
              },
              {
                id: 'fixture_float_holder',
                name: 'Fixture float holder',
                category: 'misc',
                weight: 10,
                size: [2, 2],
                container: {
                  holds: { forms: ['fixture_float_form'] },
                  pockets: [{ layout: 'pile', handlingSimSeconds: 1 }],
                  maxCount: 2,
                  maxMassGrams,
                },
              },
              {
                id: 'fixture_float_vessel',
                name: 'Fixture float vessel',
                category: 'misc',
                weight: 0.1,
                size: [1, 2],
                form: 'fixture_float_form',
                model: 'fixture_float_vessel_model',
                workInProgress: false,
                vessel: {
                  capacityMicrolitres: 1000,
                  accepts: ['fixture_float_liquid'],
                  initialContents: { kind: 'filled' as const, liquid: 'fixture_float_liquid', volumeMicrolitres: 200 },
                },
                packaging: { holder: 'fixture_float_holder', count: 1 },
              },
            ],
          },
        },
      ]);

    const boundary = buildWithLimit(0.6);
    expect(boundary.issues).toContainEqual(
      expect.objectContaining({
        path: 'items[2].packaging.count',
        message: expect.stringContaining('holds fewer than 1'),
      }),
    );

    const roomy = buildWithLimit(expectedMassGrams);
    expect(roomy.issues.filter(({ source }) => source === `fixture-float-mass-${expectedMassGrams}.json`)).toEqual([]);
    const factory = new ItemFactory();
    const holderContainerRoomy = roomy.registry.items.get('fixture_float_holder')!.container!;
    const holderContainerAtBoundary = { ...holderContainerRoomy, maxMassGrams: 0.6 };
    const vesselRoomy = factory.create(roomy.registry, 'fixture_float_vessel');
    expect(weightOf(roomy.registry, vesselRoomy)).toBe(expectedMassGrams);
    expect(containerRoom(roomy.registry, holderContainerAtBoundary, [], vesselRoomy)).toBe(0);
    expect(containerRoom(roomy.registry, holderContainerRoomy, [], vesselRoomy)).toBeGreaterThanOrEqual(1);
  });

  it('reports a clean content issue without crashing when an automatic debugStartKit item has cyclic comesWith', () => {
    const wearSlot = [...baseRegistry.wearSlots.keys()][0]!;
    const templateStart = [...baseRegistry.starts.values()][0]!;
    const built = buildRegistry([
      ...base,
      {
        source: 'fixture-cyclic-debug-kit.json',
        data: {
          items: [
            {
              id: 'fixture_cyclic_debug_kit',
              name: 'Cyclic debug kit',
              category: 'clothing',
              weight: 50,
              size: [1, 1],
              wearable: { slot: wearSlot, encumbrance: 0 },
              debugStartKit: true,
              consumable: { capacity: 10 },
              consumableSlot: {
                accepts: ['fixture_cyclic_debug_cell'],
                comesWith: 'fixture_cyclic_debug_cell',
                swapSimSeconds: 1,
                drainPerGameHour: 1,
              },
            },
            {
              id: 'fixture_cyclic_debug_cell',
              name: 'Cyclic debug cell',
              category: 'misc',
              weight: 10,
              size: [1, 1],
              consumable: { capacity: 10 },
              consumableSlot: {
                accepts: ['fixture_cyclic_debug_kit'],
                comesWith: 'fixture_cyclic_debug_kit',
                swapSimSeconds: 1,
                drainPerGameHour: 1,
              },
            },
          ],
          starts: [
            {
              ...templateStart,
              id: 'fixture_empty_debug_start',
              defaultForSite: undefined,
              startTimeGameTimeOfDay: '10:00',
              kit: [],
              reentry: { ...templateStart.reentry, kit: [] },
            },
          ],
        },
      },
    ]);
    expect(built.issues).toContainEqual(
      expect.objectContaining({
        source: 'fixture-cyclic-debug-kit.json',
        path: 'items[0].consumableSlot.comesWith',
        message: expect.stringContaining('default fitted slots loop'),
      }),
    );
    expect(built.issues).toContainEqual(
      expect.objectContaining({
        source: 'fixture-cyclic-debug-kit.json',
        path: 'items[0].debugStartKit',
        message: expect.stringContaining('Default fitted slot loop'),
      }),
    );
  });

  it('returns an attributed validation issue instead of overflowing the stack on oversized housing material graphs', () => {
    const side = 256;
    const pairItems = Array.from({ length: side }, (_, i) => ({
      id: `fixture_big_bp_item_${i}`,
      name: `Big BP item ${i}`,
      category: 'material',
      weight: 10,
      size: [1, 1],
    }));
    const slots: {
      id: string;
      name: string;
      accepts: string[];
      initial: { item: string; condition: [number, number] };
      failed: { item: string; condition: [number, number] };
      service: { timeGameMinutes: number };
    }[] = [];
    const among: string[] = [];
    for (let i = 0; i < side; i += 1) {
      for (let j = 0; j < side; j += 1) {
        const id = `s_${i}_${j}`;
        among.push(id);
        slots.push({
          id,
          name: id,
          accepts: i === j ? [`fixture_big_bp_item_${i}`] : [`fixture_big_bp_item_${i}`, `fixture_big_bp_item_${j}`],
          initial: { item: `fixture_big_bp_item_${i}`, condition: [0.8, 1] as [number, number] },
          failed: { item: `fixture_big_bp_item_${j}`, condition: [0.1, 0.2] as [number, number] },
          service: { timeGameMinutes: 1 },
        });
      }
    }
    const oversized = buildRegistry([
      baseSupport,
      {
        source: 'fixture-oversized-housing-graph.json',
        data: {
          items: pairItems,
          partBlueprints: [{ id: 'fixture_65536_bp', failure: { among }, slots }],
          furniture: [
            {
              id: 'fixture_65536_housing',
              name: 'Fixture 65536 housing',
              size: [1, 1, 1],
              color: '#808080',
              massKg: 5,
              breach: fixtureBreach(),
              material: FIXTURE_MATERIAL,
              takeApart: { parts: 'fixture_65536_bp' },
            },
          ],
          recipes: [
            {
              id: 'fixture_build_65536_housing',
              category: 'materials',
              tags: [],
              searchTerms: [],
              placementReviewOrder: 'spot-first',
              result: { entity: 'fixture_65536_housing', count: 1 },
              timeGameMinutes: 5,
              skills: { crafting: 0 },
              qualities: {},
              components: [[{ item: 'fixture_big_bp_item_0', count: 1 }]],
            },
          ],
        },
      },
    ]);
    expect(oversized.issues).toContainEqual(
      expect.objectContaining({
        source: 'fixture-oversized-housing-graph.json',
        path: 'recipes[0].result',
        message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
      }),
    );
  });

  it('validates housing requirements without quadratic scans when a slot accepts many parts', () => {
    const count = 500;
    const accepted = Array.from({ length: count }, (_, i) => `fixture_acc_part_${i}`);
    let acceptsIndexReads = 0;
    const watchedAccepts = new Proxy(accepted, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && ARRAY_INDEX_KEY.test(prop)) {
          acceptsIndexReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const producer = [...baseRegistry.powerDevices.values()].find((d) => d.kind === 'generator')!;
    const reg = cloneBaseRegistry();
    for (const id of accepted) {
      reg.items.set(id, {
        id,
        name: id,
        category: 'material',
        weight: 10,
        size: [1, 1],
        workInProgress: false,
      });
    }
    reg.partBlueprints.set('fixture_wide_accept_bp', {
      id: 'fixture_wide_accept_bp',
      slots: [
        {
          id: 'wide_slot',
          name: 'Wide slot',
          accepts: watchedAccepts,
          initial: { item: accepted[0]!, condition: [0.8, 1] },
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    const baseFurn = [...baseRegistry.furniture.values()][0]!;
    reg.furniture.set('fixture_wide_accept_gen', {
      ...baseFurn,
      id: 'fixture_wide_accept_gen',
      takeApart: { parts: 'fixture_wide_accept_bp' },
      power: {
        device: producer.id,
        fuelLitres: 0,
        enabled: false,
        requires: [{ slot: 'wide_slot', parts: [...accepted].reverse(), minimum: 0.5 }],
      },
    });
    expect(
      housingContentIssues(reg).filter(({ id }) => id === 'fixture_wide_accept_bp' || id === 'fixture_wide_accept_gen'),
    ).toEqual([]);
    // Indexed membership reads slot.accepts linearly (index construction + slot validation), never O(N^2).
    expect(acceptsIndexReads).toBeLessThanOrEqual(count * 4);
  });

  it('bounds cumulative expanded entries when many craftable furniture definitions share a large fixed-part blueprint', () => {
    const fixedPartCount = 1000;
    const furnitureCount = 400;
    const partItems = Array.from({ length: fixedPartCount }, (_, i) => ({
      id: `fixture_fixed_part_${i}`,
      name: `Fixed part ${i}`,
      category: 'material' as const,
      weight: 10,
      size: [1, 1] as [number, number],
      workInProgress: false,
    }));
    const blueprint = {
      id: 'fixture_fixed_1000_bp',
      slots: Array.from({ length: fixedPartCount }, (_, i) => ({
        id: `fixed_slot_${i}`,
        name: `Fixed slot ${i}`,
        accepts: [`fixture_fixed_part_${i}`],
        initial: { item: `fixture_fixed_part_${i}`, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      })),
    };
    const makeFurniture = (material: string) =>
      Array.from({ length: furnitureCount }, (_, i) => ({
        id: `fixture_fixed_housing_${i}`,
        name: `Fixed housing ${i}`,
        size: [1, 1, 1] as [number, number, number],
        color: '#808080',
        massKg: 5,
        breach: fixtureBreach(),
        material,
        takeApart: { parts: 'fixture_fixed_1000_bp' },
      }));
    const makeRecipes = (category: string, inputItem: string) =>
      Array.from({ length: furnitureCount }, (_, i) => ({
        id: `fixture_build_fixed_housing_${i}`,
        category,
        tags: [],
        searchTerms: [],
        placementReviewOrder: 'spot-first' as const,
        result: { entity: `fixture_fixed_housing_${i}`, count: 1 as const },
        timeGameMinutes: 5,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: inputItem, count: 1 }]],
      }));

    // 400 craftable furniture × 1,000 fixed parts = 400,000 entries (> entry budget) with only 800 ops (< op budget).
    const built = buildRegistry([
      baseSupport,
      {
        source: 'fixture-shared-fixed-bp.json',
        data: {
          items: partItems,
          partBlueprints: [blueprint],
          furniture: makeFurniture(FIXTURE_MATERIAL),
          recipes: makeRecipes('materials', 'fixture_fixed_part_0'),
        },
      },
    ]);
    expect(built.issues).toContainEqual(
      expect.objectContaining({
        source: 'fixture-shared-fixed-bp.json',
        message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
      }),
    );

    const validCategory = [...baseRegistry.recipeCategories.keys()][0]!;
    const validMaterial = [...baseRegistry.furnitureMaterials.keys()][0]!;
    const validItem = [...baseRegistry.items.keys()][0]!;
    const unvalidated = overlayContent(cloneBaseRegistry(), [
      {
        source: 'fixture-shared-fixed-bp-audit.json',
        data: {
          items: partItems,
          partBlueprints: [blueprint],
          furniture: makeFurniture(validMaterial),
          recipes: makeRecipes(validCategory, validItem),
        },
      },
    ]);
    expect(reversibleFamilyIssues(unvalidated)).toContainEqual(
      expect.objectContaining({
        section: 'recipes',
        path: '.result',
        message: expect.stringContaining('cannot verify remaining reversible family checks within traversal limits'),
      }),
    );
  });

  it('attributes solver linearization limits to the offending source so unrelated sources survive buildRegistry', () => {
    const built = buildRegistry([
      baseSupport,
      {
        source: 'fixture-unrelated-salvage.json',
        data: {
          items: [
            {
              id: 'fixture_unrelated_junk',
              name: 'Unrelated junk',
              category: 'material',
              weight: 10,
              size: [1, 1],
            },
            {
              id: 'fixture_unrelated_salvage_item',
              name: 'Salvage target',
              category: 'material',
              weight: 20,
              size: [1, 1],
              salvage: [{ item: 'fixture_unrelated_junk', count: 1 }],
              salvageTimeGameMinutes: 1,
            },
          ],
        },
      },
      {
        source: 'fixture-oversized-linearization.json',
        data: {
          items: [
            {
              id: 'fixture_lin_hub',
              name: 'Fixture lin hub',
              category: 'material',
              weight: 10,
              size: [1, 1],
            },
          ],
          recipes: Array.from({ length: 17 }, (_, i) => ({
            id: `fixture_lin_alt_${i}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { item: 'fixture_lin_hub', count: 1 },
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [Array.from({ length: 1000 }, () => ({ item: 'fixture_lin_hub', count: 1 }))],
          })),
        },
      },
    ]);
    expect(built.issues).toEqual([
      expect.objectContaining({
        source: 'fixture-oversized-linearization.json',
        message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
      }),
    ]);
    expect(built.registry.items.has('fixture_unrelated_salvage_item')).toBe(true);
    expect(built.registry.items.has('fixture_lin_hub')).toBe(false);
  });

  it('bounds amplified housing missing-anchor diagnostics without stack overflow while attributing every broken source', () => {
    const slotCount = 512;
    const blueprint = {
      id: 'fixture_512_anchor_bp',
      slots: Array.from({ length: slotCount }, (_, i) => ({
        id: `anchor_slot_${i}`,
        name: `Anchor slot ${i}`,
        accepts: ['fastener'],
        initial: { item: 'fastener', condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      })),
    };
    const makeBrokenFurniture = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, i) => ({
        id: `${prefix}_${i}`,
        name: `${prefix} ${i}`,
        size: [1, 1, 1] as [number, number, number],
        color: '#808080',
        massKg: 5,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
        takeApart: { parts: 'fixture_512_anchor_bp' },
        slotAnchors: [
          {
            slot: 'anchor_slot_0',
            position: [0, 0, 0] as [number, number, number],
            pickSize: [0.1, 0.1, 0.1] as [number, number, number],
          },
        ],
      }));
    const built = buildRegistry([
      baseSupport,
      {
        source: 'fixture-shared-anchor-bp.json',
        data: { partBlueprints: [blueprint] },
      },
      {
        source: 'fixture-broken-anchors-a.json',
        data: { furniture: makeBrokenFurniture('fixture_anchor_a', 299) },
      },
      {
        source: 'fixture-broken-anchors-b.json',
        data: { furniture: makeBrokenFurniture('fixture_anchor_b', 1) },
      },
    ]);
    expect(built.issues.length).toBeLessThan(2000);
    expect(built.issues.some(({ source }) => source === 'fixture-broken-anchors-a.json')).toBe(true);
    expect(built.issues.some(({ source }) => source === 'fixture-broken-anchors-b.json')).toBe(true);
    expect(built.registry.partBlueprints.has('fixture_512_anchor_bp')).toBe(true);
  });

  it('attributes cumulative cross-component linearization exhaustion to the responsible source so an earlier source survives', () => {
    const sourceA = {
      source: 'fixture-cumulative-source-a.json',
      data: {
        items: [
          {
            id: 'fixture_cum_stock_a',
            name: 'Cum A',
            category: 'material' as const,
            weight: 10,
            size: [1, 1] as [number, number],
          },
        ],
        recipes: [
          {
            id: 'fixture_cum_a_single',
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { item: 'fixture_cum_stock_a', count: 1 as const },
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [Array.from({ length: 1000 }, () => ({ item: 'fixture_cum_stock_a', count: 1 }))],
          },
        ],
      },
    };
    const sourceB = {
      source: 'fixture-cumulative-source-b.json',
      data: {
        items: [
          {
            id: 'fixture_cum_stock_b1',
            name: 'Cum B1',
            category: 'material' as const,
            weight: 10,
            size: [1, 1] as [number, number],
          },
          {
            id: 'fixture_cum_stock_b2',
            name: 'Cum B2',
            category: 'material' as const,
            weight: 10,
            size: [1, 1] as [number, number],
          },
        ],
        recipes: Array.from({ length: 17 }, (_, i) => {
          const stock = i < 9 ? 'fixture_cum_stock_b1' : 'fixture_cum_stock_b2';
          return {
            id: `fixture_cum_b_${i}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { item: stock, count: 1 as const },
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [Array.from({ length: 999 }, () => ({ item: stock, count: 1 }))],
          };
        }),
      },
    };

    for (const orderedSources of [
      [baseSupport, sourceA, sourceB],
      [baseSupport, sourceB, sourceA],
    ]) {
      const built = buildRegistry(orderedSources);
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-cumulative-source-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(built.registry.items.has('fixture_cum_stock_a')).toBe(true);
      expect(built.registry.items.has('fixture_cum_stock_b1')).toBe(false);
    }
  });
});
