import {
  addFactoryCreatedItems,
  createFittedItemIndex,
  defaultFittedEntries,
  ItemFactory,
  indexedFittedDistinctCount,
  MAX_DEFAULT_FITTED_NODES,
} from '@skelly/engine/internal/core/items.ts';
import { reversibleFamilyIssues } from '@skelly/engine/internal/core/reversibleFamilies.ts';
import { describe, expect, it } from 'vitest';
import { baseRegistry as cloneBaseRegistry, overlayContent } from './baseRegistry.ts';
import {
  buildFixtureRegistry as buildRegistry,
  FIXTURE_MATERIAL,
  fixtureBreach,
  fixtureMaterials,
} from './economyFixtures.ts';
import {
  baseSupport,
  buildBitmaskGunFixtureData,
  buildSharedGunFixtureData,
  isFixtureModelCompRef,
  measureRubbleUncertaintyBuild,
  pickCombinations,
} from './fixtures/reversibleFamilyFixtures.ts';

const UPSTREAM_RECIPE_RESULT_PATH = /^recipes\[[1-9]\d*\]\.result$/;
const RECIPE_0_PATH = /^recipes\[0\]\./;
const RECIPE_1_PATH = /^recipes\[1\]\./;
const ARRAY_INDEX_KEY = /^\d+$/;
const baseRegistry = cloneBaseRegistry();

describe('conservation work-limit attribution', () => {
  it('attributes raw material budget exhaustion to the dominant source across the full registry regardless of order', () => {
    const rawInputs = {
      source: 'fixture-raw-budget-inputs.json',
      data: {
        items: [
          {
            id: 'fixture_raw_in_a',
            name: 'Raw A',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
          {
            id: 'fixture_raw_in_b',
            name: 'Raw B',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
        ],
      },
    };
    const makeRecipesSource = (source: string, prefix: string, inputItem: string, count: number) => ({
      source,
      data: {
        items: [
          {
            id: `${prefix}_out`,
            name: `${prefix}_out`,
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
        ],
        recipes: Array.from({ length: count }, (_, i) => ({
          id: `${prefix}_r_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: `${prefix}_out`, count: 1 as const },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [Array.from({ length: 1000 }, () => ({ item: inputItem, count: 1 }))],
        })),
      },
    });
    // Source A (135 × 1,001 entries) is valid alone; Source B (265 × 1,001 entries) exceeds the entry limit alone.
    const sourceA = makeRecipesSource('fixture-raw-a.json', 'fixture_raw_a', 'fixture_raw_in_a', 135);
    const sourceB = makeRecipesSource('fixture-raw-b.json', 'fixture_raw_b', 'fixture_raw_in_b', 265);
    for (const ordered of [
      [baseSupport, rawInputs, sourceA, sourceB],
      [baseSupport, rawInputs, sourceB, sourceA],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-raw-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(built.registry.recipes.has('fixture_raw_a_r_0')).toBe(true);
      expect(built.registry.recipes.has('fixture_raw_b_r_0')).toBe(false);
    }

    // Exhausting only the operation budget blames the op-heavy source even when another source holds more entries.
    const entryHeavySource = makeRecipesSource(
      'fixture-raw-entry-heavy.json',
      'fixture_raw_eh',
      'fixture_raw_in_a',
      120,
    );
    const makeSimpleOpsSource = (source: string, prefix: string, inputItem: string, count: number) => ({
      source,
      data: {
        items: [
          {
            id: `${prefix}_out`,
            name: `${prefix}_out`,
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
        ],
        recipes: Array.from({ length: count }, (_, i) => ({
          id: `${prefix}_r_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: `${prefix}_out`, count: 1 as const },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: inputItem, count: 1 }]],
        })),
      },
    });
    // Total ops = 120 + 33,000 + 32,700 = 65,820 (> 65,536); total entries = 120,120 + 66,000 + 65,400 = 251,520 (<= 262,144).
    const opsHeavyA = makeSimpleOpsSource('fixture-raw-ops-a.json', 'fixture_raw_oa', 'fixture_raw_in_a', 33_000);
    const opsHeavyB = makeSimpleOpsSource('fixture-raw-ops-b.json', 'fixture_raw_ob', 'fixture_raw_in_b', 32_700);
    for (const ordered of [
      [baseSupport, rawInputs, entryHeavySource, opsHeavyB, opsHeavyA],
      [baseSupport, rawInputs, opsHeavyA, opsHeavyB, entryHeavySource],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-raw-ops-a.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(built.registry.recipes.has('fixture_raw_eh_r_0')).toBe(true);
      expect(built.registry.recipes.has('fixture_raw_ob_r_0')).toBe(true);
      expect(built.registry.recipes.has('fixture_raw_oa_r_0')).toBe(false);
    }
  });

  it('screens multi-target furniture dominance via indexed destructive SCCs without quadratic destructive scans', () => {
    const validMaterial = [...baseRegistry.furnitureMaterials.keys()][0]!;
    const buildMultiTargetRegistry = (count: number, lastTakeApartCount: number) => {
      const items = Array.from({ length: count }, (_, i) => [
        {
          id: `fixture_mtd_b_${i}`,
          name: `MB${i}`,
          category: 'material' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        {
          id: `fixture_mtd_a_${i}`,
          name: `MA${i}`,
          category: 'misc' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
          unpack: { item: `fixture_mtd_b_${i}`, count: 1, simSeconds: 1 },
        },
      ]).flat();
      return overlayContent(cloneBaseRegistry(), [
        {
          source: 'fixture-multi-target-dominance.json',
          data: {
            items,
            furniture: [
              {
                id: 'fixture_mtd_furn',
                name: 'MTD Furn',
                size: [1, 1, 1],
                color: '#808080',
                massKg: 5,
                breach: fixtureBreach(),
                material: validMaterial,
                ruin: {
                  debris: Array.from({ length: count }, (_, i) => ({ item: `fixture_mtd_a_${i}`, count: 1 })),
                },
                takeApart: {
                  yield: {
                    timeGameMinutes: 2,
                    skill: 'crafting',
                    yields: Array.from({ length: count }, (_, i) => ({
                      item: `fixture_mtd_b_${i}`,
                      count: i + 1 === count ? lastTakeApartCount : 1,
                      fractions: [0.5, 1] as [number, number],
                      rounding: 'floor' as const,
                    })),
                  },
                },
              },
            ],
          },
        },
      ]);
    };

    const countMapIterations = (fn: () => void): number => {
      const original = Map.prototype[Symbol.iterator];
      let entriesYielded = 0;
      Map.prototype[Symbol.iterator] = function () {
        const inner = original.call(this);
        const next = inner.next.bind(inner);
        inner.next = () => {
          const step = next();
          if (!step.done) {
            entriesYielded += 1;
          }
          return step;
        };
        return inner;
      };
      try {
        fn();
      } finally {
        Map.prototype[Symbol.iterator] = original;
      }
      return entriesYielded;
    };

    const safe200 = buildMultiTargetRegistry(200, 2);
    const safe400 = buildMultiTargetRegistry(400, 2);
    let safe200Issues: ReturnType<typeof reversibleFamilyIssues> = [];
    let safe400Issues: ReturnType<typeof reversibleFamilyIssues> = [];
    const iters200 = countMapIterations(() => {
      safe200Issues = reversibleFamilyIssues(safe200);
    });
    const iters400 = countMapIterations(() => {
      safe400Issues = reversibleFamilyIssues(safe400);
    });
    expect(safe200Issues).toEqual([]);
    expect(safe400Issues).toEqual([]);
    // Unindexed destructive scans would add 400^2 - 200^2 = 120,000 Map iterations; indexed screening grows linearly.
    expect(iters400 - iters200).toBeLessThan(20_000);

    const dominating = buildMultiTargetRegistry(32, 1);
    expect(reversibleFamilyIssues(dominating)).toContainEqual(
      expect.objectContaining({
        section: 'furniture',
        id: 'fixture_mtd_furn',
        path: '.ruin.debris',
        message: expect.stringContaining('matches or exceeds max intact take-apart yield'),
      }),
    );
  });

  it('validates shared default-attachment models, recipes, and reversible audits with cached O(N) work', () => {
    const firearmDonor = [...baseRegistry.items.values()].find((item) => {
      const model = item.model ? baseRegistry.models.get(item.model) : undefined;
      return Boolean(item.firearm && model?.gun?.attachments?.length && model.gun.attachmentSlots?.length);
    })!;
    const baseGunModel = baseRegistry.models.get(firearmDonor.model!)!;
    const templateAttachment = baseGunModel.gun!.attachments![0]!;
    const templateAttachItem = [...baseRegistry.items.values()].find(
      (item) => item.model && baseRegistry.models.get(item.model)?.gun?.attachment?.id === templateAttachment.id,
    )!;
    const { parts: _attachParts, ...baseAttachAtomModel } = baseRegistry.models.get(templateAttachItem.model!)!;
    const { parts: _gunParts, ...baseGunAtomModel } = baseGunModel;
    const sounds = [...baseRegistry.sounds.values()];

    const makeSharedFixture = (itemCount: number, slotCount: number, distinctAttachments: boolean) => {
      const sharedSlots = Array.from({ length: slotCount }, (_, i) => ({
        id: `fixture_m_${i}`,
        mount: 'muzzle' as const,
        position: [0, 0, 0.3] as [number, number, number],
        direction: [0, 0, 1] as [number, number, number],
        up: [0, 1, 0] as [number, number, number],
      }));
      const attachCount = distinctAttachments ? slotCount : 1;
      const attachMetas = Array.from({ length: attachCount }, (_, i) => ({
        id: `fixture_shared_muzzle_att_${i}`,
        kind: 'muzzle-device' as const,
        mount: 'muzzle' as const,
        mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
        properties: {},
      }));
      const sharedAttachments = sharedSlots.map((slot, i) => ({
        ...attachMetas[distinctAttachments ? i : 0]!,
        node: templateAttachment.node,
        mountedAt: slot.id,
      }));
      const attachModels = attachMetas.map((meta, i) => ({
        ...baseAttachAtomModel,
        id: `fixture_shared_muzzle_model_${i}`,
        gun: { attachment: meta },
      }));
      const attachItems = attachMetas.map((_, i) => ({
        id: `fixture_shared_muzzle_item_${i}`,
        name: `Muz ${i}`,
        category: 'misc' as const,
        weight: 10,
        size: [1, 1] as [number, number],
        model: `fixture_shared_muzzle_model_${i}`,
        workInProgress: false,
      }));
      const sharedGuns = Array.from({ length: itemCount }, (_, i) => ({
        id: `fixture_shared_gun_${i}`,
        name: `G${i}`,
        category: 'weapon' as const,
        weight: 1000,
        size: firearmDonor.size,
        firearm: firearmDonor.firearm,
        model: 'fixture_shared_gun_model',
        workInProgress: false,
      }));
      const rawInputItem = {
        id: 'fixture_shared_raw_input',
        name: 'Shared raw input',
        category: 'material' as const,
        weight: 10,
        size: [1, 1] as [number, number],
        workInProgress: false,
      };
      const recipes = Array.from({ length: itemCount }, (_, i) => ({
        id: `fixture_craft_shared_gun_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { item: `fixture_shared_gun_${i}`, count: 1 as const },
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: rawInputItem.id, count: 1 }]],
      }));
      return [
        baseSupport,
        {
          source: 'fixture-shared-attachments.json',
          data: {
            sounds,
            models: [
              ...attachModels,
              {
                ...baseGunAtomModel,
                id: 'fixture_shared_gun_model',
                collision: baseAttachAtomModel.collision,
                gun: {
                  ...baseGunModel.gun!,
                  attachmentSlots: sharedSlots,
                  attachments: sharedAttachments,
                  compatibility: undefined,
                  compatibilityPairs: undefined,
                },
              },
            ],
            items: [rawInputItem, ...attachItems, ...sharedGuns],
            recipes,
          },
        },
      ];
    };

    const countItemMapEnumerations = <T>(fn: () => T): { result: T; itemValuesYielded: number } => {
      const originalValues = Map.prototype.values;
      let itemValuesYielded = 0;
      Map.prototype.values = function () {
        const inner = originalValues.call(this);
        if (!this.has('fixture_shared_gun_0')) {
          return inner;
        }
        const next = inner.next.bind(inner);
        inner.next = () => {
          const step = next();
          if (!step.done) {
            itemValuesYielded += 1;
          }
          return step;
        };
        return inner;
      };
      try {
        const result = fn();
        return { result, itemValuesYielded };
      } finally {
        Map.prototype.values = originalValues;
      }
    };

    // Distinct-mount shared model with recipes: uncached attachment lookups would enumerate >250k entries in admission
    // and >800k in reversible-family auditing at N=64; cached indexes stay strictly linear in item count.
    const distinctRun = countItemMapEnumerations(() => buildRegistry(makeSharedFixture(64, 64, true)));
    expect(distinctRun.result.issues).toEqual([]);
    expect(distinctRun.result.registry.items.has('fixture_shared_gun_63')).toBe(true);
    expect(distinctRun.itemValuesYielded).toBeLessThan(distinctRun.result.registry.items.size * 30);

    const sharedModel = distinctRun.result.registry.models.get('fixture_shared_gun_model')!;
    let attachmentIndexReads = 0;
    const rawAttachments = sharedModel.gun!.attachments!;
    sharedModel.gun!.attachments = new Proxy(rawAttachments, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && ARRAY_INDEX_KEY.test(prop)) {
          attachmentIndexReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const auditRun = countItemMapEnumerations(() => reversibleFamilyIssues(distinctRun.result.registry));
    expect(auditRun.result).toEqual([]);
    expect(auditRun.itemValuesYielded).toBeLessThan(distinctRun.result.registry.items.size * 10);
    // The scoped fitted index reads the shared model's attachment list once for the entire audit.
    expect(attachmentIndexReads).toBeLessThanOrEqual(64 * 2);

    // 1,000 items sharing a 1,000-slot default-attachment model with recipes also stays linearly bounded.
    const largeRun = countItemMapEnumerations(() => buildRegistry(makeSharedFixture(1000, 1000, false)));
    expect(largeRun.result.issues).toEqual([]);
    expect(largeRun.result.registry.items.has('fixture_shared_gun_999')).toBe(true);
    expect(largeRun.itemValuesYielded).toBeLessThan(largeRun.result.registry.items.size * 30);
    const largeAudit = countItemMapEnumerations(() => reversibleFamilyIssues(largeRun.result.registry));
    expect(largeAudit.result).toEqual([]);
    expect(largeAudit.itemValuesYielded).toBeLessThan(largeRun.result.registry.items.size * 10);
  });

  it('attributes shared world recovery costs order-independently when competing sources place the same furniture', () => {
    const validMaterial = fixtureMaterials()[0]!;
    const sharedSupport = {
      source: 'fixture-shared-world-support.json',
      data: {
        furnitureMaterials: [validMaterial],
        items: [
          {
            id: 'fixture_sw_input',
            name: 'SW Input',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
          {
            id: 'fixture_sw_debris',
            name: 'SW Debris',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
        ],
        furniture: [
          {
            id: 'fixture_sw_furn',
            name: 'Shared World Furniture',
            size: [1, 1, 1],
            color: '#808080',
            massKg: 5,
            breach: fixtureBreach(),
            material: validMaterial.id,
            ruin: { debris: [{ item: 'fixture_sw_debris', count: 1 }] },
          },
        ],
      },
    };
    const makeCompetingSource = (source: string, prefix: string) => ({
      source,
      data: {
        items: [
          {
            id: `${prefix}_out`,
            name: `${prefix}_out`,
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
        ],
        recipes: [
          ...Array.from({ length: 132 }, (_, i) => ({
            id: `${prefix}_r_${i}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { item: `${prefix}_out`, count: 1 as const },
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [Array.from({ length: 1000 }, () => ({ item: 'fixture_sw_input', count: 1 }))],
          })),
          {
            id: `${prefix}_place_furn`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { entity: 'fixture_sw_furn', count: 1 as const },
            placementReviewOrder: 'review-first',
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_sw_input', count: 1 }]],
          },
        ],
      },
    });
    const sourceA = makeCompetingSource('fixture-sw-a.json', 'fixture_sw_a');
    const sourceB = makeCompetingSource('fixture-sw-b.json', 'fixture_sw_b');
    const ab = buildRegistry([baseSupport, sharedSupport, sourceA, sourceB]);
    const ba = buildRegistry([baseSupport, sharedSupport, sourceB, sourceA]);
    expect(ab.issues).toHaveLength(1);
    expect(ba.issues).toHaveLength(1);
    expect(ab.issues[0]!.source).toBe(ba.issues[0]!.source);
    expect(ab.registry.recipes.has('fixture_sw_a_r_0')).toBe(ba.registry.recipes.has('fixture_sw_a_r_0'));
    expect(ab.registry.recipes.has('fixture_sw_b_r_0')).toBe(ba.registry.recipes.has('fixture_sw_b_r_0'));
    expect(ab.registry.recipes.has('fixture_sw_a_r_0') !== ab.registry.recipes.has('fixture_sw_b_r_0')).toBe(true);
  });

  it('accounts for duplicate salvage rows consistently across admission and raw-limit attribution', () => {
    const rawInputs = {
      source: 'fixture-dup-salvage-inputs.json',
      data: {
        items: [
          {
            id: 'fixture_ds_mat',
            name: 'DS Mat',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
          {
            id: 'fixture_ds_in',
            name: 'DS In',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
        ],
      },
    };
    // 300 salvage items × 1,000 identical rows collapse to 600 retained entries and fit comfortably alone.
    const dupSalvageSource = {
      source: 'fixture-dup-salvage-a.json',
      data: {
        items: Array.from({ length: 300 }, (_, i) => ({
          id: `fixture_ds_item_${i}`,
          name: `DS Item ${i}`,
          category: 'misc' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: Array.from({ length: 1000 }, () => ({ item: 'fixture_ds_mat', count: 1 })),
        })),
      },
    };
    // 265 recipes × 1,000 alternatives consume 265,265 retained entries and exceed the entry limit alone.
    const overEntriesSource = {
      source: 'fixture-dup-salvage-b.json',
      data: {
        items: [
          {
            id: 'fixture_ds_recipe_out',
            name: 'DS Recipe Out',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
        ],
        recipes: Array.from({ length: 265 }, (_, i) => ({
          id: `fixture_ds_r_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_ds_recipe_out', count: 1 as const },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [Array.from({ length: 1000 }, () => ({ item: 'fixture_ds_in', count: 1 }))],
        })),
      },
    };
    for (const ordered of [
      [baseSupport, rawInputs, dupSalvageSource, overEntriesSource],
      [baseSupport, rawInputs, overEntriesSource, dupSalvageSource],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-dup-salvage-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(built.registry.items.has('fixture_ds_item_0')).toBe(true);
      expect(built.registry.recipes.has('fixture_ds_r_0')).toBe(false);
    }

    // A single salvage item with 262,142 identical rows retains only 2 entries and succeeds in either order.
    const giantSingleSalvage = {
      source: 'fixture-giant-dup-salvage.json',
      data: {
        items: [
          {
            id: 'fixture_giant_dup_item',
            name: 'Giant Dup Salvage',
            category: 'misc',
            weight: 5,
            size: [1, 1],
            workInProgress: false,
            salvageTimeGameMinutes: 1,
            salvage: Array.from({ length: 262_142 }, () => ({ item: 'fixture_ds_mat', count: 1 })),
          },
        ],
      },
    };
    const smallSalvage = {
      source: 'fixture-small-salvage.json',
      data: {
        items: [
          {
            id: 'fixture_small_salvage_item',
            name: 'Small Salvage',
            category: 'misc',
            weight: 5,
            size: [1, 1],
            workInProgress: false,
            salvageTimeGameMinutes: 1,
            salvage: [{ item: 'fixture_ds_mat', count: 1 }],
          },
        ],
      },
    };
    for (const ordered of [
      [baseSupport, rawInputs, smallSalvage, giantSingleSalvage],
      [baseSupport, rawInputs, giantSingleSalvage, smallSalvage],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toEqual([]);
      expect(built.registry.items.has('fixture_giant_dup_item')).toBe(true);
      expect(built.registry.items.has('fixture_small_salvage_item')).toBe(true);
    }
  });

  it('caches shared block-material yield arrays across craftable blocks during raw-limit diagnosis', () => {
    const donorBlockMaterial = [...baseRegistry.blockMaterials.values()][0]!;
    const donorSounds = [
      ...new Set([donorBlockMaterial.blowSounds.noDamage, donorBlockMaterial.blowSounds.damage]),
    ].map((id) => baseRegistry.sounds.get(id)!);
    const sharedYieldLen = 2000;
    const countYieldArrayIterations = <T>(fn: () => T): { result: T; yieldsOnTargetLen: number } => {
      const original = Array.prototype[Symbol.iterator];
      let yieldsOnTargetLen = 0;
      Array.prototype[Symbol.iterator] = function () {
        const inner = original.call(this);
        if (this.length !== sharedYieldLen) {
          return inner;
        }
        const next = inner.next.bind(inner);
        inner.next = () => {
          const step = next();
          if (!step.done) {
            yieldsOnTargetLen += 1;
          }
          return step;
        };
        return inner;
      };
      try {
        const result = fn();
        return { result, yieldsOnTargetLen };
      } finally {
        Array.prototype[Symbol.iterator] = original;
      }
    };

    const dupMatSupport = {
      source: 'fixture-shared-bm-support.json',
      data: {
        sounds: donorSounds,
        items: [
          {
            id: 'fixture_sbm_mat',
            name: 'SBM Mat',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
        ],
        blockMaterials: [
          {
            ...donorBlockMaterial,
            id: 'fixture_sbm_material',
            breakable: false,
            crumblesUnderLoad: false,
            rubble: [],
            flammability: undefined,
            fallsTo: {
              yields: Array.from({ length: sharedYieldLen }, () => ({ item: 'fixture_sbm_mat', count: 1 })),
            },
          },
        ],
      },
    };
    const manyBlocks = {
      source: 'fixture-shared-bm-blocks.json',
      data: {
        blocks: Array.from({ length: 500 }, (_, i) => ({
          id: `fixture_sbm_block_${i}`,
          name: `SBM Block ${i}`,
          color: '#7a5534',
          solid: true,
          opaque: true,
          material: 'fixture_sbm_material',
        })),
        recipes: Array.from({ length: 500 }, (_, i) => ({
          id: `fixture_sbm_place_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { block: `fixture_sbm_block_${i}`, count: 1 as const },
          placementReviewOrder: 'spot-first',
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_sbm_mat', count: sharedYieldLen }]],
        })),
      },
    };
    const overEntries = {
      source: 'fixture-shared-bm-over.json',
      data: {
        items: [
          {
            id: 'fixture_sbm_over_out',
            name: 'SBM Over Out',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
        ],
        recipes: Array.from({ length: 265 }, (_, i) => ({
          id: `fixture_sbm_over_r_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_sbm_over_out', count: 1 as const },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [Array.from({ length: 1000 }, () => ({ item: 'fixture_sbm_mat', count: 1 }))],
        })),
      },
    };

    const dupRun = countYieldArrayIterations(() =>
      buildRegistry([baseSupport, dupMatSupport, manyBlocks, overEntries]),
    );
    expect(dupRun.result.issues).toEqual([
      expect.objectContaining({
        source: 'fixture-shared-bm-over.json',
        message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
      }),
    ]);
    expect(dupRun.result.registry.blocks.some((block) => block.id === 'fixture_sbm_block_499')).toBe(true);
    // Uncached diagnosis across 500 blocks would iterate 500 × 2,000 = 1,000,000 rows; cached collapse stays O(1) per block.
    expect(dupRun.yieldsOnTargetLen).toBeLessThan(20_000);

    // Distinct 2,000-row material shared across 200 blocks trips the entry budget (400k+ entries) and diagnoses in O(1) per block.
    const distinctMatSupport = {
      source: 'fixture-distinct-bm-support.json',
      data: {
        sounds: donorSounds,
        items: Array.from({ length: sharedYieldLen }, (_, i) => ({
          id: `fixture_dbm_mat_${i}`,
          name: `DBM ${i}`,
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        })),
        blockMaterials: [
          {
            ...donorBlockMaterial,
            id: 'fixture_dbm_material',
            breakable: false,
            crumblesUnderLoad: false,
            rubble: [],
            flammability: undefined,
            fallsTo: {
              yields: Array.from({ length: sharedYieldLen }, (_, i) => ({ item: `fixture_dbm_mat_${i}`, count: 1 })),
            },
          },
        ],
      },
    };
    const distinctBlocks = {
      source: 'fixture-distinct-bm-blocks.json',
      data: {
        blocks: Array.from({ length: 200 }, (_, i) => ({
          id: `fixture_dbm_block_${i}`,
          name: `DBM Block ${i}`,
          color: '#7a5534',
          solid: true,
          opaque: true,
          material: 'fixture_dbm_material',
        })),
        recipes: Array.from({ length: 200 }, (_, i) => ({
          id: `fixture_dbm_place_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { block: `fixture_dbm_block_${i}`, count: 1 as const },
          placementReviewOrder: 'spot-first',
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_dbm_mat_0', count: 1 }]],
        })),
      },
    };
    const distinctRun = countYieldArrayIterations(() =>
      buildRegistry([baseSupport, distinctMatSupport, distinctBlocks]),
    );
    expect(distinctRun.result.issues).toEqual([
      expect.objectContaining({
        source: 'fixture-distinct-bm-blocks.json',
        message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
      }),
    ]);
    expect(distinctRun.yieldsOnTargetLen).toBeLessThan(20_000);
  });

  it('bounds fitted-slot expansion memory on oversized consumable chains during admission and direct queries', () => {
    const chainLength = 4000;
    const chainItems = Array.from({ length: chainLength }, (_, i) => ({
      id: `fixture_chain_${i}`,
      name: `Chain ${i}`,
      category: 'misc' as const,
      weight: 1,
      size: [1, 1] as [number, number],
      workInProgress: false,
      ...(i + 1 < chainLength
        ? {
            consumableSlot: {
              accepts: [`fixture_chain_${i + 1}`],
              comesWith: `fixture_chain_${i + 1}`,
              swapSimSeconds: 5,
              drainPerGameHour: 1,
            },
          }
        : {}),
      ...(i > 0 ? { consumable: { capacity: 1 } } : {}),
    }));
    const chainMod = {
      source: 'fixture-oversized-chain.json',
      data: {
        items: chainItems,
        recipes: [
          {
            id: 'fixture_craft_chain_head',
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { item: 'fixture_chain_0', count: 1 as const },
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'part_a', count: 1 }]],
          },
        ],
      },
    };

    const countMapSets = <T>(fn: () => T): { result: T; mapSets: number } => {
      const originalSet = Map.prototype.set;
      let mapSets = 0;
      Map.prototype.set = function (key, value) {
        mapSets += 1;
        return originalSet.call(this, key, value);
      };
      try {
        const result = fn();
        return { result, mapSets };
      } finally {
        Map.prototype.set = originalSet;
      }
    };

    // Admission rejects the oversized chain without building N(N-1)/2 (~8M) transitive descendant maps.
    const admitted = countMapSets(() => buildRegistry([baseSupport, chainMod]));
    expect(admitted.result.issues).toContainEqual(
      expect.objectContaining({
        source: 'fixture-oversized-chain.json',
        message: expect.stringContaining(`default fitted slot expansion exceeds ${MAX_DEFAULT_FITTED_NODES} items`),
      }),
    );
    expect(admitted.result.registry.items.has('fixture_chain_0')).toBe(false);
    expect(admitted.mapSets).toBeLessThan(chainLength * 80);

    // Direct factory-count and scoped-index queries over an unvalidated 4,000-node chain also stay strictly O(V + E).
    const unvalidated = overlayContent(cloneBaseRegistry(), [chainMod]);
    const directCounts = new Map<string, bigint>();
    const directRun = countMapSets(() => addFactoryCreatedItems(unvalidated, directCounts, 'fixture_chain_0', 1));
    expect(directCounts.size).toBe(chainLength);
    expect(directRun.mapSets).toBeLessThan(chainLength * 10);

    const indexed = createFittedItemIndex(unvalidated);
    const indexedRun = countMapSets(() => indexedFittedDistinctCount(indexed, 'fixture_chain_0'));
    expect(indexedRun.result).toBe(chainLength - 1);
    expect(indexedRun.mapSets).toBeLessThan(chainLength * 10);
    expect(indexed.cachedEntries).toBe(0);
  });

  it('observes same-size registry overrides on default attachments after warming fitted item queries', () => {
    const reg = cloneBaseRegistry();
    const gun = [...reg.items.values()].find((item) => {
      const model = item.model ? reg.models.get(item.model) : undefined;
      return Boolean(item.firearm && model?.gun?.attachments?.length);
    })!;
    const gunModel = reg.models.get(gun.model!)!;
    const defaultAttachment = gunModel.gun!.attachments![0]!;
    const attachmentItem = [...reg.items.values()].find(
      (item) => item.model && reg.models.get(item.model)?.gun?.attachment?.id === defaultAttachment.id,
    )!;
    const beforeCounts = new Map<string, bigint>();
    addFactoryCreatedItems(reg, beforeCounts, gun.id, 1);
    expect(reversibleFamilyIssues(reg)).toEqual([]);

    const consumable = [...reg.items.values()].find((item) => item.consumable && !beforeCounts.has(item.id))!;
    const itemsSizeBefore = reg.items.size;
    const modelsSizeBefore = reg.models.size;
    const itemsRefBefore = reg.items;
    const modelsRefBefore = reg.models;

    overlayContent(reg, [
      {
        source: 'fixture-same-size-attachment-override.json',
        data: {
          items: [
            {
              ...attachmentItem,
              consumableSlot: {
                accepts: [consumable.id],
                comesWith: consumable.id,
                swapSimSeconds: 5,
                drainPerGameHour: 1,
              },
            },
          ],
        },
      },
    ]);

    expect(reg.items).toBe(itemsRefBefore);
    expect(reg.models).toBe(modelsRefBefore);
    expect(reg.items.size).toBe(itemsSizeBefore);
    expect(reg.models.size).toBe(modelsSizeBefore);

    const created = new ItemFactory().create(reg, gun.id);
    const fittedAttachment = created.slots?.[defaultAttachment.mountedAt];
    expect(fittedAttachment?.type).toBe(attachmentItem.id);
    expect(fittedAttachment?.slots?.consumable?.type).toBe(consumable.id);

    const countInTree = (node: typeof created): number => {
      let count = node.type === consumable.id ? 1 : 0;
      for (const child of Object.values(node.slots ?? {})) {
        count += countInTree(child);
      }
      return count;
    };
    const expectedConsumables = countInTree(created);
    expect(expectedConsumables).toBeGreaterThanOrEqual(1);

    const afterCounts = new Map<string, bigint>();
    addFactoryCreatedItems(reg, afterCounts, gun.id, 1);
    expect(afterCounts.get(consumable.id)).toBe(BigInt(expectedConsumables));
    expect(defaultFittedEntries(reg, reg.items.get(attachmentItem.id)!)).toContainEqual({
      slot: 'consumable',
      item: consumable.id,
    });
  });

  it('attributes shared single-item unpack collapse work order-independently across competing sources', () => {
    const rawSupport = {
      source: 'fixture-shared-unpack-support.json',
      data: {
        items: [
          {
            id: 'fixture_su_raw',
            name: 'SU Raw',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
        ],
      },
    };
    const makeCompeting = (source: string, prefix: string) => ({
      source,
      data: {
        items: [
          {
            id: `${prefix}_pack`,
            name: `${prefix} Pack`,
            category: 'misc' as const,
            weight: 2,
            size: [1, 1] as [number, number],
            workInProgress: false,
            unpack: { item: 'fixture_su_raw', count: 1, simSeconds: 1 },
          },
          {
            id: `${prefix}_salvage`,
            name: `${prefix} Salvage`,
            category: 'misc' as const,
            weight: 5,
            size: [1, 1] as [number, number],
            workInProgress: false,
            salvageTimeGameMinutes: 1,
            salvage: Array.from({ length: 524_290 }, () => ({ item: 'fixture_su_raw', count: 1 })),
          },
        ],
      },
    });
    const sourceA = makeCompeting('fixture-su-a.json', 'fixture_su_a');
    const sourceB = makeCompeting('fixture-su-b.json', 'fixture_su_b');
    const ab = buildRegistry([baseSupport, rawSupport, sourceA, sourceB]);
    const ba = buildRegistry([baseSupport, rawSupport, sourceB, sourceA]);
    expect(ab.issues).toHaveLength(1);
    expect(ba.issues).toHaveLength(1);
    expect(ab.issues[0]!.message).toContain('material-cycle analysis exceeded its work limit');
    expect(ba.issues[0]!.message).toContain('material-cycle analysis exceeded its work limit');
    expect(ab.issues[0]!.source).toBe(ba.issues[0]!.source);
    expect(ab.registry.items.has('fixture_su_a_pack')).toBe(ba.registry.items.has('fixture_su_a_pack'));
    expect(ab.registry.items.has('fixture_su_b_pack')).toBe(ba.registry.items.has('fixture_su_b_pack'));
    expect(ab.registry.items.has('fixture_su_a_pack') !== ab.registry.items.has('fixture_su_b_pack')).toBe(true);
  });

  it('ignores unreachable world tables and admission cache order when diagnosing work-limit blame', () => {
    const donorBlockMaterial = [...baseRegistry.blockMaterials.values()][0]!;
    const donorSounds = [
      ...new Set([donorBlockMaterial.blowSounds.noDamage, donorBlockMaterial.blowSounds.damage]),
    ].map((id) => baseRegistry.sounds.get(id)!);
    const support = {
      source: 'fixture-unused-mat-support.json',
      data: {
        sounds: donorSounds,
        items: [
          {
            id: 'fixture_um_raw',
            name: 'UM Raw',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
        ],
        blockMaterials: [
          {
            ...donorBlockMaterial,
            id: 'fixture_um_end_mat',
            breakable: false,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: [],
            fallsTo: { block: 'fixture_um_rubble_end' },
          },
        ],
        blocks: [
          {
            id: 'fixture_um_rubble_end',
            name: 'UM Rubble End',
            color: '#666666',
            solid: true,
            opaque: true,
            material: 'fixture_um_end_mat',
          },
        ],
      },
    };
    const sourceD = {
      source: 'fixture-um-d.json',
      data: {
        items: [
          {
            id: 'fixture_um_d_salvage',
            name: 'UM D Salvage',
            category: 'misc' as const,
            weight: 5,
            size: [1, 1] as [number, number],
            workInProgress: false,
            salvageTimeGameMinutes: 1,
            salvage: Array.from({ length: 524_290 }, () => ({ item: 'fixture_um_raw', count: 1 })),
          },
        ],
        blockMaterials: [
          {
            ...donorBlockMaterial,
            id: 'fixture_um_unused_material',
            breakable: false,
            crumblesUnderLoad: false,
            flammability: undefined,
            fallsTo: { block: 'fixture_um_rubble_end' },
            rubble: Array.from({ length: 524_290 }, () => ({ item: 'fixture_um_raw', count: 1 })),
          },
        ],
      },
    };
    const sourceE = {
      source: 'fixture-um-e.json',
      data: {
        items: [
          {
            id: 'fixture_um_e_salvage',
            name: 'UM E Salvage',
            category: 'misc' as const,
            weight: 5,
            size: [1, 1] as [number, number],
            workInProgress: false,
            salvageTimeGameMinutes: 1,
            salvage: Array.from({ length: 524_290 }, () => ({ item: 'fixture_um_raw', count: 1 })),
          },
        ],
      },
    };
    const de = buildRegistry([baseSupport, support, sourceD, sourceE]);
    const ed = buildRegistry([baseSupport, support, sourceE, sourceD]);
    expect(de.issues).toHaveLength(1);
    expect(ed.issues).toHaveLength(1);
    expect(de.issues[0]!.message).toContain('material-cycle analysis exceeded its work limit');
    expect(ed.issues[0]!.message).toContain('material-cycle analysis exceeded its work limit');
    expect(de.issues[0]!.source).toBe(ed.issues[0]!.source);
    expect(de.registry.items.has('fixture_um_d_salvage')).toBe(ed.registry.items.has('fixture_um_d_salvage'));
    expect(de.registry.items.has('fixture_um_e_salvage')).toBe(ed.registry.items.has('fixture_um_e_salvage'));
  });

  it('attributes shared block recovery costs by directed reachability without blaming downstream-only placers', () => {
    const donorBlockMaterial = [...baseRegistry.blockMaterials.values()][0]!;
    const donorSounds = [
      ...new Set([donorBlockMaterial.blowSounds.noDamage, donorBlockMaterial.blowSounds.damage]),
    ].map((id) => baseRegistry.sounds.get(id)!);
    const rubbleItemCount = 2000;
    const upstreamBlockCount = 200;
    const support = {
      source: 'fixture-dir-block-support.json',
      data: {
        sounds: donorSounds,
        items: [
          {
            id: 'fixture_db_input',
            name: 'DB Input',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
          ...Array.from({ length: rubbleItemCount }, (_, i) => ({
            id: `fixture_db_out_${i}`,
            name: `DB Out ${i}`,
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          })),
        ],
        blockMaterials: [
          {
            ...donorBlockMaterial,
            id: 'fixture_db_end_mat',
            breakable: false,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: [],
            fallsTo: { block: 'fixture_db_end' },
          },
          {
            ...donorBlockMaterial,
            id: 'fixture_db_heavy_mat',
            breakable: true,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: Array.from({ length: rubbleItemCount }, (_, i) => ({ item: `fixture_db_out_${i}`, count: 1 })),
            fallsTo: { block: 'fixture_db_end' },
          },
        ],
        blocks: [
          {
            id: 'fixture_db_end',
            name: 'DB End Block',
            color: '#666666',
            solid: true,
            opaque: true,
            material: 'fixture_db_end_mat',
          },
          ...Array.from({ length: upstreamBlockCount }, (_, i) => ({
            id: `fixture_db_up_${i}`,
            name: `DB Upstream ${i}`,
            color: '#7a5534',
            solid: true,
            opaque: true,
            material: 'fixture_db_heavy_mat',
          })),
        ],
      },
    };
    const makeUpstreamPlacer = (source: string, prefix: string) => ({
      source,
      data: {
        recipes: Array.from({ length: upstreamBlockCount }, (_, i) => ({
          id: `${prefix}_place_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { block: `fixture_db_up_${i}`, count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_db_input', count: 1 }]],
        })),
      },
    });
    const sourceA = makeUpstreamPlacer('fixture-db-a.json', 'fixture_db_a');
    const sourceB = makeUpstreamPlacer('fixture-db-b.json', 'fixture_db_b');
    const sourceC = {
      source: 'fixture-db-c.json',
      data: {
        recipes: Array.from({ length: 201 }, (_, i) => ({
          id: `fixture_db_c_end_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { block: 'fixture_db_end', count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_db_input', count: 1 }]],
        })),
      },
    };

    const alone = buildRegistry([baseSupport, support, sourceC]);
    expect(alone.issues).toEqual([]);
    expect(alone.registry.recipes.has('fixture_db_c_end_200')).toBe(true);

    for (const ordered of [
      [baseSupport, support, sourceA, sourceB, sourceC],
      [baseSupport, support, sourceC, sourceB, sourceA],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toHaveLength(2);
      expect(new Set(built.issues.map((issue) => issue.source))).toEqual(
        new Set(['fixture-db-a.json', 'fixture-db-b.json']),
      );
      expect(built.registry.recipes.has('fixture_db_c_end_200')).toBe(true);
      expect(built.registry.recipes.has('fixture_db_a_place_0')).toBe(false);
      expect(built.registry.recipes.has('fixture_db_b_place_0')).toBe(false);
    }
  });

  it('bounds diagnostic map allocations when many salvage items reference a heavily fitted item', () => {
    const attachmentCount = 500;
    const salvageItemCount = 3000;
    const firearmDonor = [...baseRegistry.items.values()].find((item) => {
      const model = item.model ? baseRegistry.models.get(item.model) : undefined;
      return Boolean(item.firearm && model?.gun?.attachments?.length && model.gun.attachmentSlots?.length);
    })!;
    const baseGunModel = baseRegistry.models.get(firearmDonor.model!)!;
    const templateAttachment = baseGunModel.gun!.attachments![0]!;
    const templateAttachItem = [...baseRegistry.items.values()].find(
      (item) => item.model && baseRegistry.models.get(item.model)?.gun?.attachment?.id === templateAttachment.id,
    )!;
    const { parts: _attachParts, ...baseAttachAtomModel } = baseRegistry.models.get(templateAttachItem.model!)!;
    const { parts: _gunParts, ...baseGunAtomModel } = baseGunModel;
    const sounds = [...baseRegistry.sounds.values()];
    const slots = Array.from({ length: attachmentCount }, (_, i) => ({
      id: `fixture_bf_slot_${i}`,
      mount: 'muzzle' as const,
      position: [0, 0, 0.3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    }));
    const attachMetas = Array.from({ length: attachmentCount }, (_, i) => ({
      id: `fixture_bf_att_${i}`,
      kind: 'muzzle-device' as const,
      mount: 'muzzle' as const,
      mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
      properties: {},
    }));
    const attachments = slots.map((slot, i) => ({
      ...attachMetas[i]!,
      node: templateAttachment.node,
      mountedAt: slot.id,
    }));
    const fittedSupport = {
      source: 'fixture-bounded-fitted-support.json',
      data: {
        sounds,
        models: [
          {
            ...baseGunAtomModel,
            id: 'fixture_bf_gun_model',
            collision: baseAttachAtomModel.collision,
            gun: {
              ...baseGunModel.gun!,
              attachmentSlots: slots,
              attachments,
              compatibility: undefined,
              compatibilityPairs: undefined,
            },
          },
          ...attachMetas.map((meta, i) => ({
            ...baseAttachAtomModel,
            id: `fixture_bf_att_model_${i}`,
            gun: { attachment: meta },
          })),
        ],
        items: [
          {
            id: 'fixture_bf_gun',
            name: 'BF Gun',
            category: 'weapon' as const,
            weight: 1000,
            size: firearmDonor.size,
            firearm: firearmDonor.firearm,
            workInProgress: false,
            model: 'fixture_bf_gun_model',
          },
          ...attachMetas.map((_, i) => ({
            id: `fixture_bf_att_item_${i}`,
            name: `BF Att ${i}`,
            category: 'misc' as const,
            weight: 10,
            size: [1, 1] as [number, number],
            workInProgress: false,
            model: `fixture_bf_att_model_${i}`,
          })),
        ],
      },
    };
    const manySalvage = {
      source: 'fixture-bounded-fitted-salvage.json',
      data: {
        items: Array.from({ length: salvageItemCount }, (_, i) => ({
          id: `fixture_bf_salvage_${i}`,
          name: `BF Salvage ${i}`,
          category: 'misc' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: [{ item: 'fixture_bf_gun', count: 1 }],
        })),
      },
    };
    const innocent = {
      source: 'fixture-bounded-fitted-innocent.json',
      data: {
        items: [
          {
            id: 'fixture_bf_innocent',
            name: 'BF Innocent',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
        ],
      },
    };

    const originalSet = Map.prototype.set;
    let mapSets = 0;
    Map.prototype.set = function (key, value) {
      mapSets += 1;
      return originalSet.call(this, key, value);
    };
    let built: ReturnType<typeof buildRegistry>;
    try {
      built = buildRegistry([baseSupport, fittedSupport, manySalvage, innocent]);
    } finally {
      Map.prototype.set = originalSet;
    }

    expect(built.issues).toEqual([
      expect.objectContaining({
        source: 'fixture-bounded-fitted-salvage.json',
        message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
      }),
    ]);
    expect(built.registry.items.has('fixture_bf_innocent')).toBe(true);
    expect(built.registry.items.has('fixture_bf_salvage_0')).toBe(false);
    // Retaining a 501-entry map per salvage item during diagnosis would exceed 1.5M additional Map.set calls alone.
    expect(mapSets).toBeLessThan(900_000);
  });

  it('ranks exact shared fitted-model retention instead of approximate upper bounds across competing sources', () => {
    const attachmentCount = 500;
    const gunCount = 1250;
    const firearmDonor = [...baseRegistry.items.values()].find((item) => {
      const model = item.model ? baseRegistry.models.get(item.model) : undefined;
      return Boolean(item.firearm && model?.gun?.attachments?.length && model.gun.attachmentSlots?.length);
    })!;
    const baseGunModel = baseRegistry.models.get(firearmDonor.model!)!;
    const templateAttachment = baseGunModel.gun!.attachments![0]!;
    const templateAttachItem = [...baseRegistry.items.values()].find(
      (item) => item.model && baseRegistry.models.get(item.model)?.gun?.attachment?.id === templateAttachment.id,
    )!;
    const { parts: _attachParts, ...baseAttachAtomModel } = baseRegistry.models.get(templateAttachItem.model!)!;
    const { parts: _gunParts, ...baseGunAtomModel } = baseGunModel;
    const sounds = [...baseRegistry.sounds.values()];
    const slots = Array.from({ length: attachmentCount }, (_, i) => ({
      id: `fixture_f1_slot_${i}`,
      mount: 'muzzle' as const,
      position: [0, 0, 0.3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    }));
    const attachMetas = Array.from({ length: attachmentCount }, (_, i) => ({
      id: `fixture_f1_att_${i}`,
      kind: 'muzzle-device' as const,
      mount: 'muzzle' as const,
      mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
      properties: {},
    }));
    const attachments = slots.map((slot, i) => ({
      ...attachMetas[i]!,
      node: templateAttachment.node,
      mountedAt: slot.id,
    }));
    const support = {
      source: 'fixture-f1-support.json',
      data: {
        sounds,
        models: [
          {
            ...baseGunAtomModel,
            id: 'fixture_f1_gun_model',
            collision: baseAttachAtomModel.collision,
            gun: {
              ...baseGunModel.gun!,
              attachmentSlots: slots,
              attachments,
              compatibility: undefined,
              compatibilityPairs: undefined,
            },
          },
          ...attachMetas.map((meta, i) => ({
            ...baseAttachAtomModel,
            id: `fixture_f1_att_model_${i}`,
            gun: { attachment: meta },
          })),
        ],
        items: [
          {
            id: 'fixture_f1_mat',
            name: 'F1 Mat',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...attachMetas.map((_, i) => ({
            id: `fixture_f1_att_item_${i}`,
            name: `F1 Att ${i}`,
            category: 'misc' as const,
            weight: 10,
            size: [1, 1] as [number, number],
            workInProgress: false,
            model: `fixture_f1_att_model_${i}`,
          })),
          ...Array.from({ length: gunCount }, (_, i) => ({
            id: `fixture_f1_gun_${i}`,
            name: `F1 Gun ${i}`,
            category: 'weapon' as const,
            weight: 1000,
            size: firearmDonor.size,
            firearm: firearmDonor.firearm,
            workInProgress: false,
            model: 'fixture_f1_gun_model',
          })),
        ],
      },
    };
    const sourceA = {
      source: 'fixture-f1-a.json',
      data: {
        items: [
          {
            id: 'fixture_f1_salvage_a',
            name: 'F1 Salvage A',
            category: 'misc' as const,
            weight: 5,
            size: [1, 1] as [number, number],
            workInProgress: false,
            salvageTimeGameMinutes: 1,
            salvage: Array.from({ length: gunCount }, (_, i) => ({ item: `fixture_f1_gun_${i}`, count: 1 })),
          },
        ],
      },
    };
    const sourceB = {
      source: 'fixture-f1-b.json',
      data: {
        items: Array.from({ length: 900 }, (_, i) => ({
          id: `fixture_f1_salvage_b_${i}`,
          name: `F1 Salvage B ${i}`,
          category: 'misc' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: [
            { item: 'fixture_f1_gun_0', count: 1 },
            { item: 'fixture_f1_mat', count: 1 },
          ],
        })),
      },
    };

    expect(buildRegistry([baseSupport, support, sourceA]).issues).toEqual([]);
    expect(buildRegistry([baseSupport, support, sourceB]).issues.map((i) => i.source)).toEqual(['fixture-f1-b.json']);
    for (const ordered of [
      [baseSupport, support, sourceA, sourceB],
      [baseSupport, support, sourceB, sourceA],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-f1-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(built.registry.items.has('fixture_f1_salvage_a')).toBe(true);
      expect(built.registry.items.has('fixture_f1_salvage_b_0')).toBe(false);
    }
  });

  it('attributes solver-stage shared world recovery order-independently across competing sources', () => {
    const validMaterial = fixtureMaterials()[0]!;
    const furnitureCount = 8;
    const support = {
      source: 'fixture-f2-support.json',
      data: {
        furnitureMaterials: [validMaterial],
        items: [
          {
            id: 'fixture_f2_raw',
            name: 'F2 Raw',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
        ],
        furniture: Array.from({ length: furnitureCount }, (_, i) => ({
          id: `fixture_f2_furn_${i}`,
          name: `F2 Furn ${i}`,
          size: [1, 1, 1] as [number, number, number],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: validMaterial.id,
          ruin: { debris: [{ item: 'fixture_f2_raw', count: 1 }] },
        })),
      },
    };
    const makeSource = (source: string, prefix: string, firstAltCount: number) => ({
      source,
      data: {
        recipes: Array.from({ length: furnitureCount }, (_, i) => ({
          id: `${prefix}_place_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { entity: `fixture_f2_furn_${i}`, count: 1 as const },
          placementReviewOrder: 'review-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [
            Array.from({ length: i === 0 ? firstAltCount : 1023 }, () => ({ item: 'fixture_f2_raw', count: 1 })),
          ],
        })),
      },
    });
    const sourceA = makeSource('fixture-f2-a.json', 'fixture_f2_a', 1023);
    const sourceB = makeSource('fixture-f2-b.json', 'fixture_f2_b', 1024);

    expect(buildRegistry([baseSupport, support, sourceA]).issues).toEqual([]);
    expect(buildRegistry([baseSupport, support, sourceB]).issues).toEqual([]);
    for (const ordered of [
      [baseSupport, support, sourceA, sourceB],
      [baseSupport, support, sourceB, sourceA],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-f2-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(built.registry.recipes.has('fixture_f2_a_place_0')).toBe(true);
      expect(built.registry.recipes.has('fixture_f2_b_place_0')).toBe(false);
    }
  });

  it('reuses decomposed model and consumable fitted summaries across distinct gun variants during diagnosis', () => {
    const attachmentCount = 500;
    const variantCount = 3000;
    const firearmDonor = [...baseRegistry.items.values()].find((item) => {
      const model = item.model ? baseRegistry.models.get(item.model) : undefined;
      return Boolean(item.firearm && model?.gun?.attachments?.length && model.gun.attachmentSlots?.length);
    })!;
    const baseGunModel = baseRegistry.models.get(firearmDonor.model!)!;
    const templateAttachment = baseGunModel.gun!.attachments![0]!;
    const templateAttachItem = [...baseRegistry.items.values()].find(
      (item) => item.model && baseRegistry.models.get(item.model)?.gun?.attachment?.id === templateAttachment.id,
    )!;
    const { parts: _attachParts, ...baseAttachAtomModel } = baseRegistry.models.get(templateAttachItem.model!)!;
    const { parts: _gunParts, ...baseGunAtomModel } = baseGunModel;
    const sounds = [...baseRegistry.sounds.values()];
    const slots = Array.from({ length: attachmentCount }, (_, i) => ({
      id: `fixture_f3_slot_${i}`,
      mount: 'muzzle' as const,
      position: [0, 0, 0.3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    }));
    const attachMetas = Array.from({ length: attachmentCount }, (_, i) => ({
      id: `fixture_f3_att_${i}`,
      kind: 'muzzle-device' as const,
      mount: 'muzzle' as const,
      mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
      properties: {},
    }));
    const attachments = slots.map((slot, i) => ({
      ...attachMetas[i]!,
      node: templateAttachment.node,
      mountedAt: slot.id,
    }));
    const support = {
      source: 'fixture-f3-support.json',
      data: {
        sounds,
        models: [
          {
            ...baseGunAtomModel,
            id: 'fixture_f3_gun_model',
            collision: baseAttachAtomModel.collision,
            gun: {
              ...baseGunModel.gun!,
              attachmentSlots: slots,
              attachments,
              compatibility: undefined,
              compatibilityPairs: undefined,
            },
          },
          // 131 distinct 500-attachment models queried first saturate the 65,536-entry LRU map cache before variants run.
          ...Array.from({ length: 131 }, (_, i) => ({
            ...baseGunAtomModel,
            id: `fixture_f3_sat_model_${String(i).padStart(3, '0')}`,
            collision: baseAttachAtomModel.collision,
            gun: {
              ...baseGunModel.gun!,
              attachmentSlots: slots,
              attachments,
              compatibility: undefined,
              compatibilityPairs: undefined,
            },
          })),
          ...attachMetas.map((meta, i) => ({
            ...baseAttachAtomModel,
            id: `fixture_f3_att_model_${i}`,
            gun: { attachment: meta },
          })),
        ],
        items: [
          {
            id: 'fixture_f3_batt',
            name: 'F3 Batt',
            category: 'material' as const,
            weight: 10,
            size: [1, 1] as [number, number],
            workInProgress: false,
            consumable: { capacity: 10 },
          },
          {
            id: 'fixture_f3_gun',
            name: 'F3 Gun',
            category: 'weapon' as const,
            weight: 1000,
            size: firearmDonor.size,
            firearm: firearmDonor.firearm,
            workInProgress: false,
            model: 'fixture_f3_gun_model',
          },
          ...Array.from({ length: 131 }, (_, i) => ({
            id: `fixture_f3_sat_gun_${String(i).padStart(3, '0')}`,
            name: `F3 Sat Gun ${i}`,
            category: 'weapon' as const,
            weight: 1000,
            size: firearmDonor.size,
            firearm: firearmDonor.firearm,
            workInProgress: false,
            model: `fixture_f3_sat_model_${String(i).padStart(3, '0')}`,
          })),
          ...attachMetas.map((_, i) => ({
            id: `fixture_f3_att_item_${i}`,
            name: `F3 Att ${i}`,
            category: 'misc' as const,
            weight: 10,
            size: [1, 1] as [number, number],
            workInProgress: false,
            model: `fixture_f3_att_model_${i}`,
          })),
          ...Array.from({ length: variantCount + 1000 }, (_, i) => ({
            id: `fixture_f3_var_${i}`,
            name: `FV${i}`,
            category: 'weapon' as const,
            weight: 1000,
            size: firearmDonor.size,
            firearm: firearmDonor.firearm,
            workInProgress: false,
            model: 'fixture_f3_gun_model',
            consumableSlot: {
              accepts: ['fixture_f3_batt'],
              comesWith: 'fixture_f3_batt',
              swapSimSeconds: 5,
              drainPerGameHour: 1,
            },
          })),
        ],
      },
    };
    const satSource = {
      source: 'fixture-f3-sat.json',
      data: {
        items: Array.from({ length: 131 }, (_, i) => ({
          id: `aaa_fixture_f3_sat_${String(i).padStart(3, '0')}`,
          name: `FS${i}`,
          category: 'misc' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: [{ item: `fixture_f3_sat_gun_${String(i).padStart(3, '0')}`, count: 1 }],
        })),
      },
    };
    const makeVariantSource = (count: number) => ({
      source: 'fixture-f3-variants.json',
      data: {
        items: Array.from({ length: count }, (_, i) => ({
          id: `zzz_fixture_f3_varsalv_${String(i).padStart(4, '0')}`,
          name: `VS${i}`,
          category: 'misc' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: [{ item: `fixture_f3_var_${i}`, count: 1 }],
        })),
      },
    });
    const ordinarySource = {
      source: 'fixture-f3-variants.json',
      data: {
        items: Array.from({ length: variantCount }, (_, i) => ({
          id: `zzz_fixture_f3_varsalv_${String(i).padStart(4, '0')}`,
          name: `VO${i}`,
          category: 'misc' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: [{ item: 'fixture_f3_batt', count: 1 }],
        })),
      },
    };

    const measure = (extraSources: readonly (typeof satSource)[]) => {
      const originalSet = Map.prototype.set;
      let attachmentBigIntSets = 0;
      Map.prototype.set = function (key, value) {
        if (typeof key === 'string' && key.startsWith('fixture_f3_att_item_') && typeof value === 'bigint') {
          attachmentBigIntSets += 1;
        }
        return originalSet.call(this, key, value);
      };
      try {
        const result = buildRegistry([baseSupport, support, satSource, ...extraSources]);
        return { result, attachmentBigIntSets };
      } finally {
        Map.prototype.set = originalSet;
      }
    };

    // Saturating prefix + ordinary battery salvages stay well under admission limits (0 issues), proving the
    // distinct fitted gun variants themselves cross the limit and are diagnosed. Comparing 1,000 vs 4,000 variants
    // hits the exact same admission prefix (~391 variants), isolating the 3,000 extra variants during diagnosis.
    const withOrdinary = measure([ordinarySource]);
    const withSmallVariants = measure([makeVariantSource(1000)]);
    const withLargeVariants = measure([makeVariantSource(variantCount + 1000)]);
    expect(withOrdinary.result.issues).toEqual([]);
    for (const run of [withSmallVariants, withLargeVariants]) {
      expect(run.result.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-f3-variants.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(run.result.registry.items.has('aaa_fixture_f3_sat_000')).toBe(true);
      expect(run.result.registry.items.has('zzz_fixture_f3_varsalv_0000')).toBe(false);
    }
    // Per-variant expansion during diagnosis would add 3,000 × 500 = 1.5M+ attachment bigint writes; decomposed caching adds ~0.
    expect(withLargeVariants.attachmentBigIntSets - withSmallVariants.attachmentBigIntSets).toBeLessThan(10_000);
  });

  it('compresses shared block chains and batches solo-unsatisfiable placers without quadratic rebuilds', () => {
    const donorBlockMaterial = [...baseRegistry.blockMaterials.values()][0]!;
    const donorSounds = [
      ...new Set([donorBlockMaterial.blowSounds.noDamage, donorBlockMaterial.blowSounds.damage]),
    ].map((id) => baseRegistry.sounds.get(id)!);
    const chainLength = 1024;
    const rubbleItems = 130;
    const placerCount = 16;
    const support = {
      source: 'fixture-f4-support.json',
      data: {
        sounds: donorSounds,
        items: [
          {
            id: 'fixture_f4_in',
            name: 'F4 In',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...Array.from({ length: rubbleItems }, (_, i) => ({
            id: `fixture_f4_rubble_${i}`,
            name: `F4 Rubble ${i}`,
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          })),
        ],
        blockMaterials: [
          {
            ...donorBlockMaterial,
            id: 'fixture_f4_mat',
            breakable: true,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: Array.from({ length: rubbleItems }, (_, i) => ({ item: `fixture_f4_rubble_${i}`, count: 1 })),
            fallsTo: { block: `fixture_f4_b_${chainLength - 1}` },
          },
        ],
        blocks: Array.from({ length: chainLength }, (_, i) => ({
          id: `fixture_f4_b_${i}`,
          name: `F4 B ${i}`,
          color: '#7a5534',
          solid: true,
          opaque: true,
          material: 'fixture_f4_mat',
          ...(i + 1 < chainLength ? { fallsTo: { block: `fixture_f4_b_${i + 1}` } } : {}),
        })),
      },
    };
    const placers = Array.from({ length: placerCount }, (_, i) => ({
      source: `fixture-f4-placer-${i}.json`,
      data: {
        items: [
          {
            id: `fixture_f4_unrelated_tool_${i}`,
            name: `F4T${i}`,
            category: 'tool' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
            tool: { qualities: { hammering: 1 } },
          },
        ],
        recipes: [
          {
            id: `fixture_f4_place_${i}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { block: 'fixture_f4_b_0', count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_f4_in', count: 1 }]],
          },
        ],
      },
    }));

    const originalClz32 = Math.clz32;
    let clz32Calls = 0;
    Math.clz32 = (value: number) => {
      clz32Calls += 1;
      return originalClz32(value);
    };
    let built: ReturnType<typeof buildRegistry>;
    try {
      built = buildRegistry([baseSupport, support, ...placers]);
    } finally {
      Math.clz32 = originalClz32;
    }

    expect(built.issues).toHaveLength(placerCount);
    expect(new Set(built.issues.map((issue) => issue.source))).toEqual(new Set(placers.map((p) => p.source)));
    for (const issue of built.issues) {
      expect(issue.message).toContain('material-cycle analysis exceeded its work limit');
    }
    // Distribution must actually run once per placer, while chain compression + batching keep it far below 138k calls.
    expect(clz32Calls).toBeGreaterThanOrEqual(placerCount);
    expect(clz32Calls).toBeLessThanOrEqual(placerCount * 4);
  });

  it('points block-limit diagnostics to an upstream recipe reaching the costly SCC instead of a terminal-only recipe', () => {
    const donorBlockMaterial = [...baseRegistry.blockMaterials.values()][0]!;
    const donorSounds = [
      ...new Set([donorBlockMaterial.blowSounds.noDamage, donorBlockMaterial.blowSounds.damage]),
    ].map((id) => baseRegistry.sounds.get(id)!);
    const rubbleItemCount = 2000;
    const upstreamBlockCount = 200;
    const support = {
      source: 'fixture-f5-support.json',
      data: {
        sounds: donorSounds,
        items: [
          {
            id: 'fixture_f5_in',
            name: 'F5 In',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...Array.from({ length: rubbleItemCount }, (_, i) => ({
            id: `fixture_f5_out_${i}`,
            name: `F5 Out ${i}`,
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          })),
        ],
        blockMaterials: [
          {
            ...donorBlockMaterial,
            id: 'fixture_f5_end_mat',
            breakable: false,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: [],
            fallsTo: { block: 'fixture_f5_end' },
          },
          {
            ...donorBlockMaterial,
            id: 'fixture_f5_heavy_mat',
            breakable: true,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: Array.from({ length: rubbleItemCount }, (_, i) => ({ item: `fixture_f5_out_${i}`, count: 1 })),
            fallsTo: { block: 'fixture_f5_end' },
          },
        ],
        blocks: [
          {
            id: 'fixture_f5_end',
            name: 'F5 End',
            color: '#666666',
            solid: true,
            opaque: true,
            material: 'fixture_f5_end_mat',
          },
          ...Array.from({ length: upstreamBlockCount }, (_, i) => ({
            id: `fixture_f5_up_${i}`,
            name: `F5 Up ${i}`,
            color: '#7a5534',
            solid: true,
            opaque: true,
            material: 'fixture_f5_heavy_mat',
          })),
        ],
      },
    };
    const mixedSource = {
      source: 'fixture-f5-mixed.json',
      data: {
        recipes: [
          {
            id: 'aaa_terminal',
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { block: 'fixture_f5_end', count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_f5_in', count: 1 }]],
          },
          ...Array.from({ length: upstreamBlockCount }, (_, i) => ({
            id: `fixture_f5_up_place_${i}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { block: `fixture_f5_up_${i}`, count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_f5_in', count: 1 }]],
          })),
        ],
      },
    };

    const built = buildRegistry([baseSupport, support, mixedSource]);
    expect(built.issues).toHaveLength(1);
    expect(built.issues[0]!.source).toBe('fixture-f5-mixed.json');
    expect(built.issues[0]!.path).not.toBe('recipes[0].result');
    expect(built.issues[0]!.path).toMatch(UPSTREAM_RECIPE_RESULT_PATH);
  });

  it('does not discard an innocent pruned placer when another source forms a gain cycle through shared furniture', () => {
    const validMaterial = fixtureMaterials()[0]!;
    const support = {
      source: 'fixture-r19-f1-support.json',
      data: {
        furnitureMaterials: [validMaterial],
        items: [
          {
            id: 'fixture_r19_f1_raw',
            name: 'F1 Raw',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          {
            id: 'fixture_r19_f1_rare',
            name: 'F1 Rare',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
        ],
        furniture: [
          {
            id: 'fixture_r19_f1_furn',
            name: 'F1 Furn',
            size: [1, 1, 1] as [number, number, number],
            color: '#808080',
            massKg: 5,
            breach: fixtureBreach(),
            material: validMaterial.id,
            ruin: { debris: [{ item: 'fixture_r19_f1_raw', count: 2 }] },
          },
        ],
      },
    };
    const innocentA = {
      source: 'fixture-r19-f1-a.json',
      data: {
        recipes: [
          {
            id: 'aaa_r19_f1_place_rare',
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { entity: 'fixture_r19_f1_furn', count: 1 as const },
            placementReviewOrder: 'review-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r19_f1_rare', count: 1 }]],
          },
        ],
      },
    };
    const gainfulB = {
      source: 'fixture-r19-f1-b.json',
      data: {
        recipes: [
          {
            id: 'zzz_r19_f1_place_raw',
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { entity: 'fixture_r19_f1_furn', count: 1 as const },
            placementReviewOrder: 'review-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r19_f1_raw', count: 1 }]],
          },
        ],
      },
    };

    expect(buildRegistry([baseSupport, support, innocentA]).issues).toEqual([]);
    for (const ordered of [
      [baseSupport, support, innocentA, gainfulB],
      [baseSupport, support, gainfulB, innocentA],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-r19-f1-b.json',
          message: expect.stringContaining('craft-and-take-apart cycle returns more material than it consumes'),
        }),
      ]);
      expect(built.issues[0]!.message).not.toContain('aaa_r19_f1_place_rare');
      expect(built.registry.recipes.has('aaa_r19_f1_place_rare')).toBe(true);
      expect(built.registry.recipes.has('zzz_r19_f1_place_raw')).toBe(false);
    }

    // Putting both placement recipes in the same source must still blame the participating recipe, not the pruned one.
    const combined = {
      source: 'fixture-r19-f1-both.json',
      data: { recipes: [...innocentA.data.recipes, ...gainfulB.data.recipes] },
    };
    const builtCombined = buildRegistry([baseSupport, support, combined]);
    expect(builtCombined.issues).toEqual([
      expect.objectContaining({
        source: 'fixture-r19-f1-both.json',
        path: expect.stringMatching(RECIPE_1_PATH),
        message: expect.stringContaining('craft-and-take-apart cycle returns more material than it consumes'),
      }),
    ]);
    expect(builtCombined.issues[0]!.message).not.toContain('aaa_r19_f1_place_rare');
  });

  it('omits unrelated earlier block seeds from shared-block gain witnesses', () => {
    const donorBlockMaterial = [...baseRegistry.blockMaterials.values()][0]!;
    const donorSounds = [
      ...new Set([donorBlockMaterial.blowSounds.noDamage, donorBlockMaterial.blowSounds.damage]),
    ].map((id) => baseRegistry.sounds.get(id)!);
    const support = {
      source: 'fixture-r20-f6-block-support.json',
      data: {
        sounds: donorSounds,
        items: [
          {
            id: 'fixture_r20_f6_raw',
            name: 'F6 Raw',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          {
            id: 'fixture_r20_f6_rare',
            name: 'F6 Rare',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
        ],
        blockMaterials: [
          {
            ...donorBlockMaterial,
            id: 'fixture_r20_f6_safe_mat',
            breakable: true,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: [{ item: 'fixture_r20_f6_rare', count: 1 }],
            fallsTo: { block: 'aaa_r20_f6_safe_block' },
          },
          {
            ...donorBlockMaterial,
            id: 'fixture_r20_f6_gain_mat',
            breakable: true,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: [{ item: 'fixture_r20_f6_raw', count: 2 }],
            fallsTo: { block: 'zzz_r20_f6_gain_block' },
          },
        ],
        blocks: [
          {
            id: 'aaa_r20_f6_safe_block',
            name: 'F6 Safe Block',
            color: '#666666',
            solid: true,
            opaque: true,
            material: 'fixture_r20_f6_safe_mat',
          },
          {
            id: 'zzz_r20_f6_gain_block',
            name: 'F6 Gain Block',
            color: '#7a5534',
            solid: true,
            opaque: true,
            material: 'fixture_r20_f6_gain_mat',
          },
        ],
      },
    };
    const innocentSeed = {
      source: 'fixture-r20-f6-innocent.json',
      data: {
        recipes: [
          {
            id: 'aaa_r20_f6_place_safe',
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { block: 'aaa_r20_f6_safe_block', count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r20_f6_rare', count: 1 }]],
          },
          {
            id: 'aab_r20_f6_place_gain_rare',
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { block: 'zzz_r20_f6_gain_block', count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r20_f6_rare', count: 1 }]],
          },
        ],
      },
    };
    const gainfulPlacer = {
      source: 'fixture-r20-f6-gain.json',
      data: {
        recipes: [
          {
            id: 'zzz_r20_f6_place_gain_raw',
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { block: 'zzz_r20_f6_gain_block', count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r20_f6_raw', count: 1 }]],
          },
        ],
      },
    };

    const built = buildRegistry([baseSupport, support, innocentSeed, gainfulPlacer]);
    expect(built.issues).toEqual([
      expect.objectContaining({
        source: 'fixture-r20-f6-gain.json',
        path: expect.stringMatching(RECIPE_0_PATH),
        message: expect.stringContaining('craft-and-take-apart cycle returns more material than it consumes'),
      }),
    ]);
    expect(built.issues[0]!.message).not.toContain('aaa_r20_f6_place_safe');
    expect(built.issues[0]!.message).not.toContain('aab_r20_f6_place_gain_rare');
    expect(built.registry.recipes.has('aaa_r20_f6_place_safe')).toBe(true);
    expect(built.registry.recipes.has('aab_r20_f6_place_gain_rare')).toBe(true);
    expect(built.registry.recipes.has('zzz_r20_f6_place_gain_raw')).toBe(false);
  });

  it('resolves uncertain aggregate limits via component partitions instead of blaming an exact cheaper source', () => {
    const attachmentCount = 500;
    const modelCount = 16;
    const firearmDonor = [...baseRegistry.items.values()].find((item) => {
      const model = item.model ? baseRegistry.models.get(item.model) : undefined;
      return Boolean(item.firearm && model?.gun?.attachments?.length && model.gun.attachmentSlots?.length);
    })!;
    const baseGunModel = baseRegistry.models.get(firearmDonor.model!)!;
    const templateAttachment = baseGunModel.gun!.attachments![0]!;
    const templateAttachItem = [...baseRegistry.items.values()].find(
      (item) => item.model && baseRegistry.models.get(item.model)?.gun?.attachment?.id === templateAttachment.id,
    )!;
    const { parts: _attachParts, ...baseAttachAtomModel } = baseRegistry.models.get(templateAttachItem.model!)!;
    const { parts: _gunParts, ...baseGunAtomModel } = baseGunModel;
    const sounds = [...baseRegistry.sounds.values()];
    const slots = Array.from({ length: attachmentCount }, (_slot, i) => ({
      id: `fixture_r19_f2_slot_${i}`,
      mount: 'muzzle' as const,
      position: [0, 0, 0.3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    }));
    const attachMetas = Array.from({ length: attachmentCount }, (_att, i) => ({
      id: `fixture_r19_f2_att_${i}`,
      kind: 'muzzle-device' as const,
      mount: 'muzzle' as const,
      mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
      properties: {},
    }));
    const attachments = slots.map((slot, i) => ({
      ...attachMetas[i]!,
      node: templateAttachment.node,
      mountedAt: slot.id,
    }));
    const support = {
      source: 'fixture-r19-f2-support.json',
      data: {
        sounds,
        models: [
          ...Array.from({ length: modelCount }, (_model, m) => ({
            ...baseGunAtomModel,
            id: `fixture_r19_f2_model_${m}`,
            collision: baseAttachAtomModel.collision,
            gun: {
              ...baseGunModel.gun!,
              attachmentSlots: slots,
              attachments,
              compatibility: undefined,
              compatibilityPairs: undefined,
            },
          })),
          ...attachMetas.map((meta, i) => ({
            ...baseAttachAtomModel,
            id: `fixture_r19_f2_att_model_${i}`,
            gun: { attachment: meta },
          })),
        ],
        items: [
          {
            id: 'fixture_r19_f2_raw',
            name: 'F2 Raw',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...attachMetas.map((_meta, i) => ({
            id: `fixture_r19_f2_att_item_${i}`,
            name: `F2 Att ${i}`,
            category: 'misc' as const,
            weight: 10,
            size: [1, 1] as [number, number],
            workInProgress: false,
            model: `fixture_r19_f2_att_model_${i}`,
          })),
          ...Array.from({ length: modelCount }, (_gun, m) => ({
            id: `fixture_r19_f2_gun_${m}`,
            name: `F2 Gun ${m}`,
            category: 'weapon' as const,
            weight: 1000,
            size: firearmDonor.size,
            firearm: firearmDonor.firearm,
            workInProgress: false,
            model: `fixture_r19_f2_model_${m}`,
          })),
        ],
      },
    };
    const exactSourceA = {
      source: 'fixture-r19-f2-a.json',
      data: {
        recipes: Array.from({ length: 300 }, (_recipe, i) => ({
          id: `fixture_r19_f2_craft_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_r19_f2_gun_0', count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r19_f2_raw', count: 1 }]],
        })),
      },
    };
    // 192 distinct 12-of-16 model combinations: exact aggregate entries 249,096 <= 262,144 while work exceeds 1,048,576.
    const combos: number[][] = [];
    const pickExcluded = (start: number, excluded: number[]): void => {
      if (combos.length >= 192) {
        return;
      }
      if (excluded.length === 4) {
        combos.push(Array.from({ length: modelCount }, (_m, m) => m).filter((m) => !excluded.includes(m)));
        return;
      }
      for (let i = start; i < modelCount && combos.length < 192; i += 1) {
        excluded.push(i);
        pickExcluded(i + 1, excluded);
        excluded.pop();
      }
    };
    pickExcluded(0, []);
    const salvageSources = Array.from({ length: 8 }, (_source, s) => ({
      source: `fixture-r19-f2-salv-${s}.json`,
      data: {
        items: Array.from({ length: 24 }, (_item, j) => ({
          id: `fixture_r19_f2_s_${s}_${j}`,
          name: `F2 S ${s} ${j}`,
          category: 'misc' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: combos[s * 24 + j]!.map((m) => ({ item: `fixture_r19_f2_gun_${m}`, count: 1 })),
        })),
      },
    }));

    const built = buildRegistry([baseSupport, support, exactSourceA, ...salvageSources]);
    expect(built.issues.length).toBeGreaterThan(0);
    for (const issue of built.issues) {
      expect(issue.source).not.toBe('fixture-r19-f2-a.json');
      expect(issue.message).toContain('material-cycle analysis exceeded its work limit');
    }
    expect(built.registry.recipes.has('fixture_r19_f2_craft_0')).toBe(true);
  });

  it('balances a long multi-placer block chain without materializing quadratic provenance or blaming unrelated sources', () => {
    const donorBlockMaterial = [...baseRegistry.blockMaterials.values()][0]!;
    const donorSounds = [
      ...new Set([donorBlockMaterial.blowSounds.noDamage, donorBlockMaterial.blowSounds.damage]),
    ].map((id) => baseRegistry.sounds.get(id)!);
    const chainLength = 1450;
    const support = {
      source: 'fixture-r19-f4-support.json',
      data: {
        sounds: donorSounds,
        items: [
          {
            id: 'fixture_r19_f4_in',
            name: 'F4 In',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          {
            id: 'fixture_r19_f4_out',
            name: 'F4 Out',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
        ],
        blockMaterials: [
          {
            ...donorBlockMaterial,
            id: 'fixture_r19_f4_mat',
            breakable: false,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: [],
            fallsTo: { block: `fixture_r19_f4_b_${String(chainLength - 1).padStart(4, '0')}` },
          },
        ],
        blocks: Array.from({ length: chainLength }, (_, i) => ({
          id: `fixture_r19_f4_b_${String(i).padStart(4, '0')}`,
          name: `F4 B ${i}`,
          color: '#7a5534',
          solid: true,
          opaque: true,
          material: 'fixture_r19_f4_mat',
          ...(i + 1 < chainLength ? { fallsTo: { block: `fixture_r19_f4_b_${String(i + 1).padStart(4, '0')}` } } : {}),
        })),
      },
    };
    const placers = Array.from({ length: chainLength }, (_, i) => ({
      source: `fixture-r19-f4-p-${String(i).padStart(4, '0')}.json`,
      data: {
        recipes: [
          {
            id: `fixture_r19_f4_place_${String(i).padStart(4, '0')}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { block: `fixture_r19_f4_b_${String(i).padStart(4, '0')}`, count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r19_f4_in', count: 1 }]],
          },
        ],
      },
    }));
    const unrelated = {
      source: 'fixture-r19-f4-unrelated.json',
      data: {
        recipes: Array.from({ length: 100 }, (_, i) => ({
          id: `fixture_r19_f4_u_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_r19_f4_out', count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r19_f4_in', count: 1 }]],
        })),
      },
    };

    const built = buildRegistry([baseSupport, support, ...placers, unrelated]);
    expect(built.issues).toEqual([]);
    expect(built.registry.recipes.has('fixture_r19_f4_u_0')).toBe(true);
  });

  it('avoids copying shared housing blueprint fixed keys per entity when diagnosing oversized entity routes', () => {
    // 1,005 fixed items × 260 entities = 262,080 entries without debris (<= 262,144); adding 1 debris item per
    // entity crosses the limit at 262,340 entries, proving multi-chunk merging actually drives diagnosis.
    const fixedItemCount = 1005;
    const entityCount = 260;
    const makeSupport = (withDebris: boolean) => ({
      source: 'fixture-r19-f5-support.json',
      data: {
        items: [
          {
            id: 'fixture_r19_f5_raw',
            name: 'F5 Raw',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...Array.from({ length: fixedItemCount }, (_, i) => ({
            id: `fixture_r19_f5_fixed_${i}`,
            name: `F5 Fixed ${i}`,
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          })),
        ],
        partBlueprints: [
          {
            id: 'fixture_r19_f5_bp',
            slots: Array.from({ length: fixedItemCount }, (_, i) => ({
              id: `slot_${i}`,
              name: `Slot ${i}`,
              accepts: [`fixture_r19_f5_fixed_${i}`],
              initial: { item: `fixture_r19_f5_fixed_${i}`, condition: [0.8, 1] as [number, number] },
              service: { timeGameMinutes: 1 },
            })),
          },
        ],
        furniture: Array.from({ length: entityCount }, (_, i) => ({
          id: `fixture_r19_f5_furn_${i}`,
          name: `F5 Furn ${i}`,
          size: [1, 1, 1] as [number, number, number],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          takeApart: { parts: 'fixture_r19_f5_bp' },
          ...(withDebris ? { ruin: { debris: [{ item: 'fixture_r19_f5_raw', count: 1 }] } } : {}),
        })),
      },
    });
    const heavyPlacers = {
      source: 'fixture-r19-f5-placers.json',
      data: {
        recipes: Array.from({ length: entityCount }, (_, i) => ({
          id: `fixture_r19_f5_place_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { entity: `fixture_r19_f5_furn_${i}`, count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r19_f5_raw', count: 1 }]],
        })),
      },
    };

    expect(buildRegistry([baseSupport, makeSupport(false), heavyPlacers]).issues).toEqual([]);

    const originalAdd = Set.prototype.add;
    let fixedKeySetAdds = 0;
    Set.prototype.add = function (value) {
      if (typeof value === 'string' && value.startsWith('fixture_r19_f5_fixed_')) {
        fixedKeySetAdds += 1;
      }
      return originalAdd.call(this, value);
    };
    let built: ReturnType<typeof buildRegistry>;
    try {
      built = buildRegistry([baseSupport, makeSupport(true), heavyPlacers]);
    } finally {
      Set.prototype.add = originalAdd;
    }

    expect(built.issues).toEqual([
      expect.objectContaining({
        source: 'fixture-r19-f5-placers.json',
        message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
      }),
    ]);
    // Must observe fixed-key processing once, while staying far below 260 × 1,005 = 261,300+ per-entity copies.
    expect(fixedKeySetAdds).toBeGreaterThanOrEqual(fixedItemCount);
    expect(fixedKeySetAdds).toBeLessThan(20_000);
  });

  it('counts a single leaf default consumable once when canceling a self-referencing salvage item', () => {
    const support = {
      source: 'fixture-r19-f6-support.json',
      data: {
        items: [
          {
            id: 'fixture_r19_f6_filler_in',
            name: 'F6 Filler In',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...Array.from({ length: 1300 }, (_, i) => ({
            id: `fixture_r19_f6_pad_${i}`,
            name: `F6 Pad ${i}`,
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          })),
        ],
      },
    };
    // Filler uses 260,200 entries (< 262,144), so adding sourceA + sourceB crosses the entry limit.
    const filler = {
      source: 'fixture-r19-f6-filler.json',
      data: {
        items: Array.from({ length: 200 }, (_bulk, i) => ({
          id: `fixture_r19_f6_bulk_${i}`,
          name: `F6 Bulk ${i}`,
          category: 'misc' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: Array.from({ length: 1300 }, (_pad, j) => ({ item: `fixture_r19_f6_pad_${j}`, count: 1 })),
        })),
      },
    };
    // Each battery salvages into one device whose default comesWith is that same battery: exact 1 retained entry each
    // (1,000 total; double-counting the leaf consumable would charge 2,000 entries and wrongly beat sourceB's 1,500).
    const sourceA = {
      source: 'fixture-r19-f6-a.json',
      data: {
        items: Array.from({ length: 1000 }, (_, i) => [
          {
            id: `fixture_r19_f6_batt_${i}`,
            name: `F6 Batt ${i}`,
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
            consumable: { capacity: 10 },
            salvageTimeGameMinutes: 1,
            salvage: [{ item: `fixture_r19_f6_dev_${i}`, count: 1 }],
          },
          {
            id: `fixture_r19_f6_dev_${i}`,
            name: `F6 Dev ${i}`,
            category: 'misc' as const,
            weight: 2,
            size: [1, 1] as [number, number],
            workInProgress: false,
            consumableSlot: {
              accepts: [`fixture_r19_f6_batt_${i}`],
              comesWith: `fixture_r19_f6_batt_${i}`,
              swapSimSeconds: 5,
              drainPerGameHour: 1,
            },
          },
        ]).flat(),
      },
    };
    const sourceB = {
      source: 'fixture-r19-f6-b.json',
      data: {
        items: Array.from({ length: 750 }, (_, i) => ({
          id: `fixture_r19_f6_plain_${i}`,
          name: `F6 Plain ${i}`,
          category: 'misc' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: [{ item: 'fixture_r19_f6_filler_in', count: 1 }],
        })),
      },
    };

    // filler (260,200) is always largest when present; drop filler out of the race by testing sourceA vs sourceB
    // against a shared single-source threshold via 200 small independent filler sources (1,301 entries each).
    const smallFillers = filler.data.items.map((item, idx) => ({
      source: `fixture-r19-f6-fill-${idx}.json`,
      data: { items: [item] },
    }));
    for (const ordered of [
      [baseSupport, support, ...smallFillers, sourceA, sourceB],
      [baseSupport, support, ...smallFillers, sourceB, sourceA],
    ]) {
      const built = buildRegistry(ordered);
      // sourceB (1,500 entries) is evicted first for exceeding the work limit (sourceA is 1,000, not double-counted
      // 2,000); surviving sourceA then reaches exact conservation where batt -> dev (+comesWith batt) is a real gain.
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-r19-f6-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
        expect.objectContaining({
          source: 'fixture-r19-f6-a.json',
          message: expect.stringContaining('returns more material than it consumes'),
        }),
      ]);
      expect(built.registry.items.has('fixture_r19_f6_plain_0')).toBe(false);
    }
  });

  it('attributes shared parallel block roots to the expensive chain recipe instead of a cheap sibling root', () => {
    const donorBlockMaterial = [...baseRegistry.blockMaterials.values()][0]!;
    const donorSounds = [
      ...new Set([donorBlockMaterial.blowSounds.noDamage, donorBlockMaterial.blowSounds.damage]),
    ].map((id) => baseRegistry.sounds.get(id)!);
    const chainLength = 1024;
    const rubbleItems = 130;
    const support = {
      source: 'fixture-r19-f7-support.json',
      data: {
        sounds: donorSounds,
        items: [
          {
            id: 'fixture_r19_f7_in',
            name: 'F7 In',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...Array.from({ length: rubbleItems }, (_, i) => ({
            id: `fixture_r19_f7_rubble_${i}`,
            name: `F7 Rubble ${i}`,
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          })),
        ],
        blockMaterials: [
          {
            ...donorBlockMaterial,
            id: 'fixture_r19_f7_cheap_mat',
            breakable: true,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: [{ item: 'fixture_r19_f7_rubble_0', count: 1 }],
            fallsTo: { block: 'fixture_r19_f7_cheap' },
          },
          {
            ...donorBlockMaterial,
            id: 'fixture_r19_f7_chain_mat',
            breakable: true,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: Array.from({ length: rubbleItems }, (_, i) => ({ item: `fixture_r19_f7_rubble_${i}`, count: 1 })),
            fallsTo: { block: `fixture_r19_f7_b_${chainLength - 1}` },
          },
        ],
        blocks: [
          {
            id: 'fixture_r19_f7_cheap',
            name: 'F7 Cheap',
            color: '#666666',
            solid: true,
            opaque: true,
            material: 'fixture_r19_f7_cheap_mat',
          },
          ...Array.from({ length: chainLength }, (_, i) => ({
            id: `fixture_r19_f7_b_${i}`,
            name: `F7 B ${i}`,
            color: '#7a5534',
            solid: true,
            opaque: true,
            material: 'fixture_r19_f7_chain_mat',
            ...(i + 1 < chainLength ? { fallsTo: { block: `fixture_r19_f7_b_${i + 1}` } } : {}),
          })),
        ],
      },
    };
    const makeSource = (idx: number) => ({
      source: `fixture-r19-f7-src-${idx}.json`,
      data: {
        recipes: [
          {
            id: `aaa_r19_f7_cheap_${idx}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { block: 'fixture_r19_f7_cheap', count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r19_f7_in', count: 1 }]],
          },
          {
            id: `zzz_r19_f7_chain_${idx}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { block: 'fixture_r19_f7_b_0', count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r19_f7_in', count: 1 }]],
          },
        ],
      },
    });

    const built = buildRegistry([baseSupport, support, makeSource(0), makeSource(1)]);
    expect(built.issues).toHaveLength(2);
    for (const issue of built.issues) {
      expect(issue.message).toContain('material-cycle analysis exceeded its work limit');
      expect(issue.path).toBe('recipes[1].result');
    }
  });

  it('resolves shared-blueprint multi-model entity triples via partition instead of blaming the cheaper source', () => {
    // 11 models sharing 500 attachments; 300 furniture (7 bp guns + 4 debris guns -> exact 154,200) vs 400 gun
    // recipes (exact 200,800). Shared partition evaluation proves A < B without exhausting refinement.
    const guns = buildSharedGunFixtureData(baseRegistry, 'fixture_r20_f1', 11, 500);
    const support = {
      source: 'fixture-r20-f1-support.json',
      data: {
        sounds: guns.sounds,
        models: guns.models,
        items: [
          {
            id: 'fixture_r20_f1_raw',
            name: 'R20 F1 Raw',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...guns.attachItems,
          ...guns.gunItems,
        ],
        partBlueprints: [
          {
            id: 'fixture_r20_f1_bp',
            slots: Array.from({ length: 7 }, (_s, i) => ({
              id: `slot_${i}`,
              name: `Slot ${i}`,
              accepts: [`fixture_r20_f1_gun_${i}`],
              initial: { item: `fixture_r20_f1_gun_${i}`, condition: [0.8, 1] as [number, number] },
              service: { timeGameMinutes: 1 },
            })),
          },
        ],
        furniture: Array.from({ length: 300 }, (_f, i) => ({
          id: `fixture_r20_f1_furn_${i}`,
          name: `R20 F1 Furn ${i}`,
          size: [1, 1, 1] as [number, number, number],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          takeApart: { parts: 'fixture_r20_f1_bp' },
          ruin: {
            debris: [7, 8, 9, 10].map((m) => ({ item: `fixture_r20_f1_gun_${m}`, count: 1 })),
          },
        })),
      },
    };
    const sourceA = {
      source: 'fixture-r20-f1-a.json',
      data: {
        recipes: Array.from({ length: 300 }, (_r, i) => ({
          id: `fixture_r20_f1_place_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { entity: `fixture_r20_f1_furn_${i}`, count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r20_f1_raw', count: 1 }]],
        })),
      },
    };
    const sourceB = {
      source: 'fixture-r20-f1-b.json',
      data: {
        recipes: Array.from({ length: 400 }, (_r, i) => ({
          id: `fixture_r20_f1_craft_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_r20_f1_gun_0', count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r20_f1_raw', count: 1 }]],
        })),
      },
    };

    for (const ordered of [
      [baseSupport, support, sourceA, sourceB],
      [baseSupport, support, sourceB, sourceA],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-r20-f1-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(built.registry.recipes.has('fixture_r20_f1_place_0')).toBe(true);
      expect(built.registry.recipes.has('fixture_r20_f1_craft_0')).toBe(false);
    }
  });

  it('refines equal-cost uncertain multi-model salvage sources without quadratic rescanning', () => {
    // 7 bitmask models (0..6) produce 128 singleton partition classes; 11 full models (7..17) mount all 128.
    // Every 6-full + 1-bitmask combo costs 832 partition work (2,040 combos = 1,697,280 > 1,048,576), leaving ~780
    // genuinely unresolved chunks (~390 per source) entering selectRawLimitWinner with equal bounds.
    const guns = buildBitmaskGunFixtureData(baseRegistry, 'fixture_r20_f2', {
      modelCount: 18,
      attachmentCount: 128,
      bitmaskStart: 0,
      bitmaskBits: 7,
    });
    const fullCombos = pickCombinations([7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17], 6, 462);
    const allCombos: number[][] = [];
    for (const full6 of fullCombos) {
      for (let b = 0; b < 7 && allCombos.length < 2040; b += 1) {
        allCombos.push([b, ...full6]);
      }
    }
    const support = {
      source: 'fixture-r20-f2-support.json',
      data: {
        sounds: guns.sounds,
        models: guns.models,
        items: [...guns.attachItems, ...guns.gunItems],
      },
    };
    const makeSalvageSource = (label: string, tag: string, parity: number) => ({
      source: `fixture-r20-f2-${label}.json`,
      data: {
        items: allCombos
          .filter((_c, idx) => idx % 2 === parity)
          .map((combo, idx) => ({
            id: `fixture_r20_f2_${label}_${String(idx).padStart(4, '0')}`,
            name: `${tag}${idx}`,
            category: 'misc' as const,
            weight: 5,
            size: [1, 1] as [number, number],
            workInProgress: false,
            salvageTimeGameMinutes: 1,
            salvage: combo.map((m) => ({ item: `fixture_r20_f2_gun_${m}`, count: 1 })),
          })),
      },
    });
    const srcA = makeSalvageSource('a', 'FA', 0);
    const srcB = makeSalvageSource('b', 'FB', 1);

    expect(buildRegistry([baseSupport, support, srcA]).issues).toEqual([]);
    expect(buildRegistry([baseSupport, support, srcB]).issues).toEqual([]);

    const runMeasured = (sources: Parameters<typeof buildRegistry>[0]) => {
      const originalSort = Array.prototype.sort;
      let refSortCalls = 0;
      let refInspections = 0;
      Array.prototype.sort = function (compareFn) {
        const sorted = originalSort.call(this, compareFn);
        if (this.length > 0 && typeof this[0] === 'object' && this[0] !== null && 'shareMultiplier' in this[0]) {
          refSortCalls += 1;
          for (const item of this) {
            const { kind } = item as { readonly kind: string };
            Object.defineProperty(item, 'kind', {
              configurable: true,
              enumerable: true,
              get() {
                refInspections += 1;
                return kind;
              },
            });
          }
        }
        return sorted;
      };
      try {
        return { built: buildRegistry(sources), refSortCalls, refInspections };
      } finally {
        Array.prototype.sort = originalSort;
      }
    };

    const first = runMeasured([baseSupport, support, srcA, srcB]);
    const second = runMeasured([baseSupport, support, srcB, srcA]);
    expect(first.built.issues).toHaveLength(1);
    expect(first.built.issues[0]!.message).toContain('material-cycle analysis exceeded its work limit');
    expect(second.built.issues.map((i) => [i.source, i.path])).toEqual(
      first.built.issues.map((i) => [i.source, i.path]),
    );
    // Both competing sources must enter iterative refinement (>= 2 sorted ref lists) and advance their cursors in
    // linear inspections (~2.3k vs 150k+ if refCursor reset to 0 on each lookup).
    for (const run of [first, second]) {
      expect(run.refSortCalls).toBeGreaterThanOrEqual(2);
      expect(run.refSortCalls).toBeLessThanOrEqual(6);
      expect(run.refInspections).toBeGreaterThan(700);
      expect(run.refInspections).toBeLessThan(10_000);
    }
  });

  it('keeps shared block uncertainty bounded across long chains with unresolved rubble chunks', () => {
    const donorBlockMaterial = [...baseRegistry.blockMaterials.values()][0]!;
    const donorSounds = [
      ...new Set([donorBlockMaterial.blowSounds.noDamage, donorBlockMaterial.blowSounds.damage]),
    ].map((id) => baseRegistry.sounds.get(id)!);
    // 8 bitmask models (0..7) create 256 singleton partition classes; 15 full models (8..22) mount all 256.
    // 1,050 distinct 4-full salvage combos consume 1,050 × 1,024 = 1,075,200 > 1,048,576 partition budget, leaving
    // every 5-full rubble chunk (cost 1,280) genuinely unresolved when creditPlacedBlocks runs.
    const guns = buildBitmaskGunFixtureData(baseRegistry, 'fixture_r20_f3', {
      modelCount: 23,
      attachmentCount: 256,
      bitmaskStart: 0,
      bitmaskBits: 8,
    });
    const fullPool = Array.from({ length: 15 }, (_m, i) => 8 + i);
    const salvageCombos = pickCombinations(fullPool, 4, 1050);
    const rubbleCombos = pickCombinations(fullPool, 5, 33);
    const chainLength = 2048;
    const salvageSource = {
      source: 'fixture-r20-f3-salvage.json',
      data: {
        items: salvageCombos.map((combo, idx) => ({
          id: `fixture_r20_f3_combo_${idx}`,
          name: `C${idx}`,
          category: 'misc' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: combo.map((m) => ({ item: `fixture_r20_f3_gun_${m}`, count: 1 })),
        })),
      },
    };
    const placers = Array.from({ length: chainLength }, (_p, i) => ({
      source: `fixture-r20-f3-p-${String(i).padStart(4, '0')}.json`,
      data: {
        recipes: [
          {
            id: `fixture_r20_f3_place_${String(i).padStart(4, '0')}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { block: `fixture_r20_f3_b_${i}`, count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r20_f3_in', count: 1 }]],
          },
        ],
      },
    }));

    const runBlockUncertainty = (rubbleVariantCount: number) => {
      const support = {
        source: 'fixture-r20-f3-support.json',
        data: {
          sounds: [...new Set([...guns.sounds, ...donorSounds])],
          models: guns.models,
          items: [
            {
              id: 'fixture_r20_f3_in',
              name: 'R20 F3 In',
              category: 'material' as const,
              weight: 1,
              size: [1, 1] as [number, number],
              workInProgress: false,
            },
            {
              id: 'fixture_r20_f3_bitmask_seed',
              name: 'BM',
              category: 'misc' as const,
              weight: 5,
              size: [1, 1] as [number, number],
              workInProgress: false,
              salvageTimeGameMinutes: 1,
              salvage: Array.from({ length: 8 }, (_m, m) => ({ item: `fixture_r20_f3_gun_${m}`, count: 1 })),
            },
            ...guns.attachItems,
            ...guns.gunItems,
          ],
          blockMaterials: Array.from({ length: rubbleVariantCount }, (_v, v) => ({
            ...donorBlockMaterial,
            id: `fixture_r20_f3_mat_${v}`,
            breakable: true,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: rubbleCombos[v]!.map((m) => ({ item: `fixture_r20_f3_gun_${m}`, count: 1 })),
            fallsTo: { block: `fixture_r20_f3_b_${chainLength - 1}` },
          })),
          blocks: Array.from({ length: chainLength }, (_b, i) => ({
            id: `fixture_r20_f3_b_${i}`,
            name: `R20 F3 B ${i}`,
            color: '#7a5534',
            solid: true,
            opaque: true,
            material: `fixture_r20_f3_mat_${i % rubbleVariantCount}`,
            ...(i + 1 < chainLength ? { fallsTo: { block: `fixture_r20_f3_b_${i + 1}` } } : {}),
          })),
        },
      };
      return measureRubbleUncertaintyBuild([baseSupport, support, salvageSource, ...placers]);
    };

    // Sub-case A: 1 shared unresolved 5-gun rubble chunk across 2,048 placers (repeated-chunk aggregation, not N^2).
    const single = runBlockUncertainty(1);
    expect(single.built.issues.some((issue) => issue.source === 'fixture-r20-f3-salvage.json')).toBe(true);
    expect(single.built.issues.some((issue) => issue.source === 'fixture-r20-f3-p-0000.json')).toBe(true);
    expect(single.rubbleConsumerMapCount).toBe(1);
    expect(single.rubbleConsumerWrites).toBeGreaterThanOrEqual(chainLength);
    expect(single.rubbleConsumerWrites).toBeLessThan(chainLength * 3);
    expect(single.dagChunkNodeSets).toBe(0);

    // Sub-case B: 33 distinct unresolved 5-gun rubble chunks × 2,048 placers = 67,584 > 65,536 (compact DAG).
    // Only block 0 (single-owner solo SCC) writes a direct consumer entry; the 2,047 shared SCCs stay compact.
    const compact = runBlockUncertainty(33);
    expect(compact.built.issues.some((issue) => issue.source === 'fixture-r20-f3-salvage.json')).toBe(true);
    expect(compact.built.issues.some((issue) => issue.source === 'fixture-r20-f3-p-0000.json')).toBe(true);
    expect(compact.dagChunkNodeSets).toBe(33);
    expect(compact.rubbleConsumerMapCount).toBeLessThanOrEqual(1);
    expect(compact.rubbleConsumerWrites).toBeLessThanOrEqual(1);
  });

  it('caches shared housing component keys and avoids rebuilding large component unions per entity', () => {
    // 1,200 distinct 1-attachment models in one shared housing blueprint across 260 entities with ruin debris.
    const modelCount = 1200;
    const entityCount = 260;
    const guns = buildSharedGunFixtureData(baseRegistry, 'fixture_r20_f4', 1, 1);
    const templateNode = guns.baseGunModel.gun!.attachments![0]!.node;
    const oneAttSlots = Array.from({ length: modelCount }, (_s, i) => ({
      id: `fixture_r20_f4_oslot_${i}`,
      mount: 'muzzle' as const,
      position: [0, 0, 0.3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    }));
    const oneAttMetas = Array.from({ length: modelCount }, (_a, i) => ({
      id: `fixture_r20_f4_oatt_${i}`,
      kind: 'muzzle-device' as const,
      mount: 'muzzle' as const,
      mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
      properties: {},
    }));
    const support = {
      source: 'fixture-r20-f4-support.json',
      data: {
        sounds: guns.sounds,
        models: [
          ...oneAttMetas.map((meta, i) => ({
            ...guns.baseAttachAtomModel,
            id: `fixture_r20_f4_oatt_model_${i}`,
            gun: { attachment: meta },
          })),
          ...oneAttSlots.map((slot, i) => ({
            ...guns.baseGunAtomModel,
            id: `fixture_r20_f4_omodel_${i}`,
            collision: guns.baseAttachAtomModel.collision,
            gun: {
              ...guns.baseGunModel.gun!,
              attachmentSlots: [slot],
              attachments: [{ ...oneAttMetas[i]!, node: templateNode, mountedAt: slot.id }],
              compatibility: undefined,
              compatibilityPairs: undefined,
            },
          })),
        ],
        items: [
          {
            id: 'fixture_r20_f4_raw',
            name: 'R20 F4 Raw',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...oneAttMetas.map((_m, i) => ({
            id: `fixture_r20_f4_oatt_item_${i}`,
            name: `OA${i}`,
            category: 'misc' as const,
            weight: 10,
            size: [1, 1] as [number, number],
            workInProgress: false,
            model: `fixture_r20_f4_oatt_model_${i}`,
          })),
          ...oneAttSlots.map((_s, i) => ({
            id: `fixture_r20_f4_ogun_${i}`,
            name: `OG${i}`,
            category: 'weapon' as const,
            weight: 1000,
            size: guns.firearmDonor.size,
            firearm: guns.firearmDonor.firearm,
            workInProgress: false,
            model: `fixture_r20_f4_omodel_${i}`,
          })),
        ],
        partBlueprints: [
          {
            id: 'fixture_r20_f4_bp',
            slots: Array.from({ length: modelCount }, (_s, i) => ({
              id: `slot_${i}`,
              name: `Slot ${i}`,
              accepts: [`fixture_r20_f4_ogun_${i}`],
              initial: { item: `fixture_r20_f4_ogun_${i}`, condition: [0.8, 1] as [number, number] },
              service: { timeGameMinutes: 1 },
            })),
          },
        ],
        furniture: Array.from({ length: entityCount }, (_f, i) => ({
          id: `fixture_r20_f4_furn_${i}`,
          name: `R20 F4 Furn ${i}`,
          size: [1, 1, 1] as [number, number, number],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          takeApart: { parts: 'fixture_r20_f4_bp' },
          ruin: { debris: [{ item: 'fixture_r20_f4_ogun_0', count: 1 }] },
        })),
      },
    };
    const placers = {
      source: 'fixture-r20-f4-placers.json',
      data: {
        recipes: Array.from({ length: entityCount }, (_r, i) => ({
          id: `fixture_r20_f4_place_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { entity: `fixture_r20_f4_furn_${i}`, count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r20_f4_raw', count: 1 }]],
        })),
      },
    };

    const originalAdd = Set.prototype.add;
    let compKeySetAdds = 0;
    Set.prototype.add = function (value) {
      if (isFixtureModelCompRef(value, 'fixture_r20_f4_omodel_')) {
        compKeySetAdds += 1;
      }
      return originalAdd.call(this, value);
    };
    let built: ReturnType<typeof buildRegistry>;
    try {
      built = buildRegistry([baseSupport, support, placers]);
    } finally {
      Set.prototype.add = originalAdd;
    }

    expect(built.issues).toEqual([
      expect.objectContaining({
        source: 'fixture-r20-f4-placers.json',
        message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
      }),
    ]);
    // Must cache primaryCompKeys once per chunk (1,200 adds) instead of rebuilding 260 × 1,200 = 312,000+ times.
    expect(compKeySetAdds).toBeGreaterThanOrEqual(modelCount);
    expect(compKeySetAdds).toBeLessThan(20_000);

    // Part B: distinct 5-model combinations sharing 500 attachments placed on furniture with a 6th-gun ruin debris
    // route must resolve via the shared component partition without allocating a separate 500-key union Set per
    // entity during diagnosis, and the extra debris route must directly drive the eviction outcome.
    const comboGuns = buildSharedGunFixtureData(baseRegistry, 'fixture_r20_f4b', 12, 500);
    const fiveCombos = pickCombinations(
      Array.from({ length: 12 }, (_m, m) => m),
      5,
      760,
    );
    const comboSupport = {
      source: 'fixture-r20-f4b-support.json',
      data: {
        sounds: comboGuns.sounds,
        models: comboGuns.models,
        items: [
          {
            id: 'fixture_r20_f4b_raw',
            name: 'R20 F4B Raw',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...comboGuns.attachItems,
          ...comboGuns.gunItems,
        ],
      },
    };
    const makeComboSource = (label: string, start: number, count: number, withDebris: boolean) => {
      const slice = fiveCombos.slice(start, start + count);
      return {
        source: `fixture-r20-f4b-${label}.json`,
        data: {
          partBlueprints: slice.map((combo, idx) => ({
            id: `fixture_r20_f4b_${label}_bp_${String(idx).padStart(3, '0')}`,
            slots: combo.map((m, s) => ({
              id: `slot_${s}`,
              name: `Slot ${s}`,
              accepts: [`fixture_r20_f4b_gun_${m}`],
              initial: { item: `fixture_r20_f4b_gun_${m}`, condition: [0.8, 1] as [number, number] },
              service: { timeGameMinutes: 1 },
            })),
          })),
          furniture: slice.map((combo, idx) => {
            const extraGun = Array.from({ length: 12 }, (_m, m) => m).find((m) => !combo.includes(m))!;
            return {
              id: `fixture_r20_f4b_${label}_furn_${String(idx).padStart(3, '0')}`,
              name: `R20 F4B ${label} Furn ${idx}`,
              size: [1, 1, 1] as [number, number, number],
              color: '#808080',
              massKg: 5,
              breach: fixtureBreach(),
              material: FIXTURE_MATERIAL,
              takeApart: { parts: `fixture_r20_f4b_${label}_bp_${String(idx).padStart(3, '0')}` },
              ...(withDebris ? { ruin: { debris: [{ item: `fixture_r20_f4b_gun_${extraGun}`, count: 1 }] } } : {}),
            };
          }),
          recipes: slice.map((_c, idx) => ({
            id: `fixture_r20_f4b_${label}_place_${String(idx).padStart(3, '0')}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { entity: `fixture_r20_f4b_${label}_furn_${String(idx).padStart(3, '0')}`, count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r20_f4b_raw', count: 1 }]],
          })),
        },
      };
    };
    const noDebrisA = makeComboSource('a', 0, 260, false);
    const noDebrisB = makeComboSource('b', 260, 270, false);
    const debrisA = makeComboSource('a', 0, 260, true);
    const debrisBSmall = makeComboSource('b', 260, 250, true);
    const debrisBLarge = makeComboSource('b', 260, 500, true);

    // Without ruin debris, B (270) outcosts A (260); adding 6th-gun debris to A flips eviction to A.
    const withoutDebris = buildRegistry([baseSupport, comboSupport, noDebrisA, noDebrisB]);
    expect(withoutDebris.issues).toEqual([expect.objectContaining({ source: 'fixture-r20-f4b-b.json' })]);
    const debrisFlip = buildRegistry([baseSupport, comboSupport, debrisA, noDebrisB]);
    expect(debrisFlip.issues).toEqual([expect.objectContaining({ source: 'fixture-r20-f4b-a.json' })]);

    const measureCombos = (sourceB: ReturnType<typeof makeComboSource>) => {
      let unionSetAttAdds = 0;
      Set.prototype.add = function (value) {
        if (typeof value === 'string' && value.startsWith('fixture_r20_f4b_att_item_')) {
          unionSetAttAdds += 1;
        }
        return originalAdd.call(this, value);
      };
      try {
        return { result: buildRegistry([baseSupport, comboSupport, debrisA, sourceB]), unionSetAttAdds };
      } finally {
        Set.prototype.add = originalAdd;
      }
    };
    const combosSmallB = measureCombos(debrisBSmall);
    const combosLargeB = measureCombos(debrisBLarge);
    expect(combosSmallB.result.issues).toEqual([
      expect.objectContaining({
        source: 'fixture-r20-f4b-a.json',
        message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
      }),
    ]);
    expect(combosLargeB.result.issues).toEqual([
      expect.objectContaining({
        source: 'fixture-r20-f4b-b.json',
        message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
      }),
    ]);
    expect(combosLargeB.result.registry.recipes.has('fixture_r20_f4b_a_place_000')).toBe(true);
    expect(combosLargeB.result.registry.recipes.has('fixture_r20_f4b_b_place_000')).toBe(false);
    // Per-entity 500-key union Set allocation during diagnosis would add 250 × 500 = 125,000+ Set.add calls; partition adds ~0.
    expect(combosLargeB.unionSetAttAdds - combosSmallB.unionSetAttAdds).toBeLessThan(10_000);
  });
});
