import { describe, expect, it } from 'vitest';
import { baseRegistry as cloneBaseRegistry } from './baseRegistry.ts';
import { buildFixtureRegistry as buildRegistry, FIXTURE_MATERIAL, fixtureBreach } from './economyFixtures.ts';
import {
  baseSupport,
  buildBitmaskGunFixtureData,
  buildSharedGunFixtureData,
  isFixtureModelCompRef,
  pickCombinations,
} from './fixtures/reversibleFamilyFixtures.ts';

const baseRegistry = cloneBaseRegistry();

describe('conservation shared primary partition reuse', () => {
  it('batches fitted source-membership queries across round-robin salvage routes without LRU thrashing', () => {
    const modelCount = 132;
    const guns = buildSharedGunFixtureData(baseRegistry, 'fixture_r20_f5', modelCount, 500);
    const makeRoundRobinSource = (source: string, prefix: string, tag: string, count: number) => ({
      source,
      data: {
        items: Array.from({ length: count }, (_item, i) => [
          {
            id: `${prefix}_src_${String(i).padStart(4, '0')}`,
            name: `${tag}S${i}`,
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
            consumable: { capacity: 10 },
            salvageTimeGameMinutes: 1,
            salvage: [{ item: `fixture_r20_f5_gun_${i % modelCount}`, count: 1 }],
          },
          {
            id: `${prefix}_dev_${String(i).padStart(4, '0')}`,
            name: `${tag}D${i}`,
            category: 'misc' as const,
            weight: 2,
            size: [1, 1] as [number, number],
            workInProgress: false,
            consumableSlot: {
              accepts: [`${prefix}_src_${String(i).padStart(4, '0')}`],
              comesWith: `${prefix}_src_${String(i).padStart(4, '0')}`,
              swapSimSeconds: 5,
              drainPerGameHour: 1,
            },
          },
        ]).flat(),
      },
    });
    const support = {
      source: 'fixture-r20-f5-support.json',
      data: {
        sounds: guns.sounds,
        models: guns.models,
        items: [...guns.attachItems, ...guns.gunItems],
      },
    };
    // 400 routes fit cleanly below 262,144 entries; adding sourceB (1,000 vs 4,000 routes) crosses the limit at the
    // exact same admission prefix, isolating diagnosis expansion across the extra 3,000 round-robin routes.
    const baseRoutes = makeRoundRobinSource('fixture-r20-f5-a.json', 'fixture_r20_f5_a', 'A', 400);
    const smallOversized = makeRoundRobinSource('fixture-r20-f5-b.json', 'fixture_r20_f5_b', 'B', 1000);
    const largeOversized = makeRoundRobinSource('fixture-r20-f5-b.json', 'fixture_r20_f5_b', 'B', 4000);

    const measure = (extra: readonly (typeof baseRoutes)[]) => {
      const originalSet = Map.prototype.set;
      let attachmentBigIntSets = 0;
      Map.prototype.set = function (key, value) {
        if (typeof key === 'string' && key.startsWith('fixture_r20_f5_att_item_') && typeof value === 'bigint') {
          attachmentBigIntSets += 1;
        }
        return originalSet.call(this, key, value);
      };
      try {
        const result = buildRegistry([baseSupport, support, baseRoutes, ...extra]);
        return { result, attachmentBigIntSets };
      } finally {
        Map.prototype.set = originalSet;
      }
    };

    expect(measure([]).result.issues).toEqual([]);
    const withSmallB = measure([smallOversized]);
    const withLargeB = measure([largeOversized]);
    for (const run of [withSmallB, withLargeB]) {
      expect(run.result.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-r20-f5-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(run.result.registry.items.has('fixture_r20_f5_a_src_0000')).toBe(true);
      expect(run.result.registry.items.has('fixture_r20_f5_b_src_0000')).toBe(false);
    }
    // LRU thrashing over 3,000 extra round-robin routes would add 1.5M+ attachment bigint writes; grouping adds ~0.
    expect(withLargeB.attachmentBigIntSets - withSmallB.attachmentBigIntSets).toBeLessThan(10_000);
  });

  it('reuses primary partition coverage across distinct debris pairs and rejects the costlier source', () => {
    // 139 models sharing 250 attachments; models 100..107 use bitmasks (250 singleton classes).
    // Source A places 450 furniture (models 0..107 bp + distinct 2-gun debris from 108..138 -> 163,350 entries).
    // Source B has 570 gun-0 recipes (143,640 entries). Combined must reject A and keep B in both orders.
    const guns = buildBitmaskGunFixtureData(baseRegistry, 'fixture_r21_f1', {
      modelCount: 139,
      attachmentCount: 250,
      bitmaskStart: 100,
      bitmaskBits: 8,
    });
    const debrisPairs = pickCombinations(
      Array.from({ length: 31 }, (_m, i) => 108 + i),
      2,
      450,
    );
    const support = {
      source: 'fixture-r21-f1-support.json',
      data: {
        sounds: guns.sounds,
        models: guns.models,
        items: [
          {
            id: 'fixture_r21_f1_raw',
            name: 'R21 F1 Raw',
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
            id: 'fixture_r21_f1_bp',
            slots: Array.from({ length: 108 }, (_s, i) => ({
              id: `slot_${i}`,
              name: `Slot ${i}`,
              accepts: [`fixture_r21_f1_gun_${i}`],
              initial: { item: `fixture_r21_f1_gun_${i}`, condition: [0.8, 1] as [number, number] },
              service: { timeGameMinutes: 1 },
            })),
          },
        ],
        furniture: debrisPairs.map((pair, idx) => ({
          id: `fixture_r21_f1_furn_${idx}`,
          name: `R21 F1 Furn ${idx}`,
          size: [1, 1, 1] as [number, number, number],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          takeApart: { parts: 'fixture_r21_f1_bp' },
          ruin: { debris: pair.map((m) => ({ item: `fixture_r21_f1_gun_${m}`, count: 1 })) },
        })),
      },
    };
    const sourceA = {
      source: 'fixture-r21-f1-a.json',
      data: {
        recipes: debrisPairs.map((_p, idx) => ({
          id: `fixture_r21_f1_place_${idx}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { entity: `fixture_r21_f1_furn_${idx}`, count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r21_f1_raw', count: 1 }]],
        })),
      },
    };
    const sourceB = {
      source: 'fixture-r21-f1-b.json',
      data: {
        recipes: Array.from({ length: 570 }, (_r, idx) => ({
          id: `fixture_r21_f1_craft_${idx}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_r21_f1_gun_0', count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r21_f1_raw', count: 1 }]],
        })),
      },
    };

    expect(buildRegistry([baseSupport, support, sourceA]).issues).toEqual([]);
    expect(buildRegistry([baseSupport, support, sourceB]).issues).toEqual([]);
    for (const ordered of [
      [baseSupport, support, sourceA, sourceB],
      [baseSupport, support, sourceB, sourceA],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-r21-f1-a.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(built.registry.recipes.has('fixture_r21_f1_place_0')).toBe(false);
      expect(built.registry.recipes.has('fixture_r21_f1_craft_0')).toBe(true);
    }
  });

  it('selects the solo-exceeding source first when winner refinement exhausts its heap budget', () => {
    // 7 bitmask models (0..6) create 128 singleton partition classes; 593 full models (7..599) mount all 128.
    const guns = buildBitmaskGunFixtureData(baseRegistry, 'fixture_r21_f2', {
      modelCount: 600,
      attachmentCount: 128,
      bitmaskStart: 0,
      bitmaskBits: 7,
    });
    const fullPool = Array.from({ length: 593 }, (_m, i) => 7 + i);
    const preheatCombos = pickCombinations(fullPool.slice(0, 70), 64, 130);
    const bystanderCount = 80;
    const makeBlueprint = (id: string, modelIndices: readonly number[]) => ({
      id,
      slots: modelIndices.map((m, i) => ({
        id: `slot_${i}`,
        name: `Slot ${i}`,
        accepts: [`fixture_r21_f2_gun_${m}`],
        initial: { item: `fixture_r21_f2_gun_${m}`, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      })),
    });
    const makeFurn = (id: string, bpId: string) => ({
      id,
      name: id,
      size: [1, 1, 1] as [number, number, number],
      color: '#808080',
      massKg: 5,
      breach: fixtureBreach(),
      material: FIXTURE_MATERIAL,
      takeApart: { parts: bpId },
    });
    const makePlaceRecipe = (id: string, entity: string) => ({
      id,
      category: 'materials',
      tags: [],
      searchTerms: [],
      result: { entity, count: 1 as const },
      placementReviewOrder: 'spot-first' as const,
      timeGameMinutes: 1,
      skills: { crafting: 0 },
      qualities: {},
      components: [[{ item: 'fixture_r21_f2_raw', count: 1 }]],
    });
    // 29 × 550-gun blueprints (sourceA only) + 1 × 429-gun blueprint shared with 80 bystanders exhaust refinement
    // budget down into the 80-entry stale window sitting strictly below sourceA's new upper (~407k) and above the
    // bystanders' live upper (~291k), so peekTopTwoLive finds top=sourceA and exhausts while searching for second.
    const sharedGunCounts = [...Array.from({ length: 29 }, () => 550), 429, ...Array.from({ length: 8 }, () => 375)];
    const sharedBlueprints = sharedGunCounts.map((len, j) =>
      makeBlueprint(`fixture_r21_f2_bp_sh_${j}`, fullPool.slice(j, j + len)),
    );
    const bystanderBlueprints = sharedBlueprints.slice(29, 35);
    const support = {
      source: 'fixture-r21-f2-support.json',
      data: {
        sounds: guns.sounds,
        models: guns.models,
        items: [
          {
            id: 'fixture_r21_f2_raw',
            name: 'R21 F2 Raw',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          {
            id: 'fixture_r21_f2_bm_seed',
            name: 'R21 F2 BM',
            category: 'misc' as const,
            weight: 5,
            size: [1, 1] as [number, number],
            workInProgress: false,
            salvageTimeGameMinutes: 1,
            salvage: Array.from({ length: 7 }, (_m, m) => ({ item: `fixture_r21_f2_gun_${m}`, count: 1 })),
          },
          ...guns.attachItems,
          ...guns.gunItems,
        ],
      },
    };
    // Split blueprint definitions across 4 valid-alone sources so no definition source exceeds 1,048,576 work.
    const bpDefSources = [0, 10, 20, 30].map((start, idx) => ({
      source: `fixture-r21-f2-bpdef-${idx}.json`,
      data: { partBlueprints: sharedBlueprints.slice(start, start + 10) },
    }));
    // Exhausts upfront partition work (128 × 8,192 = 1,048,576) across two valid-alone sources so every shared
    // blueprint enters selectRawLimitWinner unresolved.
    const makePreheat = (label: string, combos: readonly (readonly number[])[]) => ({
      source: `fixture-r21-f2-preheat-${label}.json`,
      data: {
        items: combos.map((combo, idx) => ({
          id: `fixture_r21_f2_pre_${label}_${idx}`,
          name: `P${label}${idx}`,
          category: 'misc' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: combo.map((m) => ({ item: `fixture_r21_f2_gun_${m}`, count: 1 })),
        })),
      },
    });
    const preheatA = makePreheat('a', preheatCombos.slice(0, 65));
    const preheatB = makePreheat('b', preheatCombos.slice(65));
    // sourceA places all 38 blueprints (~25k exact << 262,144, valid alone) so after bp_sh_29 resolves, its new
    // upper (~407k) stays strictly above the 80 stale bystander entries (~297k) while sourceB (262.6k) solo-exceeds.
    const sourceA = {
      source: 'fixture-r21-f2-a.json',
      data: {
        furniture: sharedBlueprints.map((bp, j) => makeFurn(`fixture_r21_f2_furn_a_sh_${j}`, bp.id)),
        recipes: [
          ...Array.from({ length: 5 }, (_r, idx) => ({
            id: `fixture_r21_f2_a_craft_${idx}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { item: 'fixture_r21_f2_gun_7', count: 1 },
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r21_f2_raw', count: 1 }]],
          })),
          ...sharedBlueprints.map((_bp, j) =>
            makePlaceRecipe(`fixture_r21_f2_a_place_sh_${j}`, `fixture_r21_f2_furn_a_sh_${j}`),
          ),
        ],
      },
    };
    // Exact solo offender: 2,020 × 130 = 262,600 > 262,144.
    const sourceB = {
      source: 'fixture-r21-f2-b.json',
      data: {
        recipes: Array.from({ length: 2020 }, (_r, idx) => ({
          id: `fixture_r21_f2_b_craft_${idx}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_r21_f2_gun_7', count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r21_f2_raw', count: 1 }]],
        })),
      },
    };
    const bystanders = Array.from({ length: bystanderCount }, (_c, k) => ({
      source: `fixture-r21-f2-c-${String(k).padStart(3, '0')}.json`,
      data: {
        furniture: bystanderBlueprints.map((bp, j) => makeFurn(`fixture_r21_f2_furn_c_${k}_sh_${j}`, bp.id)),
        recipes: bystanderBlueprints.map((_bp, j) =>
          makePlaceRecipe(`fixture_r21_f2_c_${k}_sh_${j}`, `fixture_r21_f2_furn_c_${k}_sh_${j}`),
        ),
      },
    }));

    for (const ordered of [
      [baseSupport, support, ...bpDefSources, preheatA, preheatB, sourceA, sourceB, ...bystanders],
      [baseSupport, support, ...bpDefSources, preheatB, preheatA, sourceB, ...bystanders, sourceA],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues[0]).toEqual(
        expect.objectContaining({
          source: 'fixture-r21-f2-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      );
      expect(built.registry.recipes.has('fixture_r21_f2_b_craft_0')).toBe(false);
    }
  });

  it('collects and activates each shared housing primary once across distinct debris pairs', () => {
    const primaryCount = 1200;
    const extraModelCount = 53;
    const totalModels = primaryCount + extraModelCount;
    const guns = buildSharedGunFixtureData(baseRegistry, 'fixture_r21_f3', 1, 1);
    const templateNode = guns.baseGunModel.gun!.attachments![0]!.node;
    const oneAttSlots = Array.from({ length: totalModels }, (_s, i) => ({
      id: `fixture_r21_f3_oslot_${i}`,
      mount: 'muzzle' as const,
      position: [0, 0, 0.3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    }));
    const oneAttMetas = Array.from({ length: totalModels }, (_a, i) => ({
      id: `fixture_r21_f3_oatt_${i}`,
      kind: 'muzzle-device' as const,
      mount: 'muzzle' as const,
      mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
      properties: {},
    }));
    const extraPairs = pickCombinations(
      Array.from({ length: extraModelCount }, (_m, i) => primaryCount + i),
      2,
      1300,
    );
    const baseModels = [
      ...oneAttMetas.map((meta, i) => ({
        ...guns.baseAttachAtomModel,
        id: `fixture_r21_f3_oatt_model_${i}`,
        gun: { attachment: meta },
      })),
      ...oneAttSlots.map((slot, i) => ({
        ...guns.baseGunAtomModel,
        id: `fixture_r21_f3_omodel_${i}`,
        collision: guns.baseAttachAtomModel.collision,
        gun: {
          ...guns.baseGunModel.gun!,
          attachmentSlots: [slot],
          attachments: [{ ...oneAttMetas[i]!, node: templateNode, mountedAt: slot.id }],
          compatibility: undefined,
          compatibilityPairs: undefined,
        },
      })),
    ];
    const baseItems = [
      {
        id: 'fixture_r21_f3_raw',
        name: 'R21 F3 Raw',
        category: 'material' as const,
        weight: 1,
        size: [1, 1] as [number, number],
        workInProgress: false,
      },
      ...oneAttMetas.map((_m, i) => ({
        id: `fixture_r21_f3_oatt_item_${i}`,
        name: `PA${i}`,
        category: 'misc' as const,
        weight: 10,
        size: [1, 1] as [number, number],
        workInProgress: false,
        model: `fixture_r21_f3_oatt_model_${i}`,
      })),
      ...oneAttSlots.map((_s, i) => ({
        id: `fixture_r21_f3_ogun_${i}`,
        name: `PG${i}`,
        category: 'weapon' as const,
        weight: 1000,
        size: guns.firearmDonor.size,
        firearm: guns.firearmDonor.firearm,
        workInProgress: false,
        model: `fixture_r21_f3_omodel_${i}`,
      })),
    ];
    const blueprint = {
      id: 'fixture_r21_f3_bp',
      slots: Array.from({ length: primaryCount }, (_s, i) => ({
        id: `slot_${i}`,
        name: `Slot ${i}`,
        accepts: [`fixture_r21_f3_ogun_${i}`],
        initial: { item: `fixture_r21_f3_ogun_${i}`, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      })),
    };

    const measureEntities = (entityCount: number) => {
      const slice = extraPairs.slice(0, entityCount);
      const support = {
        source: 'fixture-r21-f3-support.json',
        data: {
          sounds: guns.sounds,
          models: baseModels,
          items: baseItems,
          partBlueprints: [blueprint],
          furniture: slice.map((pair, idx) => ({
            id: `fixture_r21_f3_furn_${String(idx).padStart(4, '0')}`,
            name: `R21 F3 Furn ${idx}`,
            size: [1, 1, 1] as [number, number, number],
            color: '#808080',
            massKg: 5,
            breach: fixtureBreach(),
            material: FIXTURE_MATERIAL,
            takeApart: { parts: 'fixture_r21_f3_bp' },
            ruin: { debris: pair.map((m) => ({ item: `fixture_r21_f3_ogun_${m}`, count: 1 })) },
          })),
        },
      };
      const placers = {
        source: 'fixture-r21-f3-placers.json',
        data: {
          recipes: slice.map((_p, idx) => ({
            id: `fixture_r21_f3_place_${String(idx).padStart(4, '0')}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { entity: `fixture_r21_f3_furn_${String(idx).padStart(4, '0')}`, count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r21_f3_raw', count: 1 }]],
          })),
        },
      };
      const originalGet = Map.prototype.get;
      let primaryKeyGets = 0;
      Map.prototype.get = function (key) {
        if (isFixtureModelCompRef(key, 'fixture_r21_f3_omodel_')) {
          primaryKeyGets += 1;
        }
        return originalGet.call(this, key);
      };
      try {
        return { built: buildRegistry([baseSupport, support, placers]), primaryKeyGets };
      } finally {
        Map.prototype.get = originalGet;
      }
    };

    const run260 = measureEntities(260);
    const run1300 = measureEntities(1300);
    for (const run of [run260, run1300]) {
      expect(run.built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-r21-f3-placers.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
    }
    // Scanning all 1,200 primary components per distinct pair added 3.2M+ Map.get calls; batching adds < 50k.
    expect(run1300.primaryKeyGets - run260.primaryKeyGets).toBeLessThan(50_000);
  });

  it('propagates participating block gain witnesses once in linear SCC order', () => {
    const donorBlockMaterial = [...baseRegistry.blockMaterials.values()][0]!;
    const donorSounds = [
      ...new Set([donorBlockMaterial.blowSounds.noDamage, donorBlockMaterial.blowSounds.damage]),
    ].map((id) => baseRegistry.sounds.get(id)!);

    const measureChain = (intermediateCount: number) => {
      const totalBlocks = intermediateCount + 1;
      const support = {
        source: 'fixture-r21-f5-support.json',
        data: {
          sounds: donorSounds,
          items: [
            {
              id: 'fixture_r21_f5_in',
              name: 'R21 F5 In',
              category: 'material' as const,
              weight: 1,
              size: [1, 1] as [number, number],
              workInProgress: false,
            },
          ],
          blockMaterials: [
            {
              ...donorBlockMaterial,
              id: 'fixture_r21_f5_step_mat',
              breakable: false,
              crumblesUnderLoad: false,
              flammability: undefined,
              rubble: [],
              fallsTo: { block: `fixture_r21_f5_b_${totalBlocks - 1}` },
            },
            {
              ...donorBlockMaterial,
              id: 'fixture_r21_f5_gain_mat',
              breakable: true,
              crumblesUnderLoad: false,
              flammability: undefined,
              rubble: [{ item: 'fixture_r21_f5_in', count: 2 }],
              fallsTo: { block: `fixture_r21_f5_b_${totalBlocks - 1}` },
            },
          ],
          blocks: Array.from({ length: totalBlocks }, (_b, i) => ({
            id: `fixture_r21_f5_b_${i}`,
            name: `R21 F5 B ${i}`,
            color: '#7a5534',
            solid: true,
            opaque: true,
            material: i + 1 < totalBlocks ? 'fixture_r21_f5_step_mat' : 'fixture_r21_f5_gain_mat',
            ...(i + 1 < totalBlocks ? { fallsTo: { block: `fixture_r21_f5_b_${i + 1}` } } : {}),
          })),
        },
      };
      const placer = {
        source: 'fixture-r21-f5-placer.json',
        data: {
          recipes: [
            {
              id: 'fixture_r21_f5_place',
              category: 'materials',
              tags: [],
              searchTerms: [],
              result: { block: 'fixture_r21_f5_b_0', count: 1 as const },
              placementReviewOrder: 'spot-first' as const,
              timeGameMinutes: 1,
              skills: { crafting: 0 },
              qualities: {},
              components: [[{ item: 'fixture_r21_f5_in', count: 1 }]],
            },
          ],
        },
      };
      const originalGet = Map.prototype.get;
      let blockTokenGets = 0;
      Map.prototype.get = function (key) {
        if (typeof key === 'string' && key.startsWith('@block:fixture_r21_f5_b_')) {
          blockTokenGets += 1;
        }
        return originalGet.call(this, key);
      };
      try {
        return { built: buildRegistry([baseSupport, support, placer]), blockTokenGets };
      } finally {
        Map.prototype.get = originalGet;
      }
    };

    const run256 = measureChain(256);
    const run512 = measureChain(512);
    for (const run of [run256, run512]) {
      expect(run.built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-r21-f5-placer.json',
          message: expect.stringContaining('craft-and-take-apart cycle returns more material than it consumes'),
        }),
      ]);
    }
    // Quadratic predecessor traversal gave 36,481 / 138,497 Map.get calls (3.8x); topological propagation stays ~2.0x.
    expect(run512.blockTokenGets).toBeLessThan(15_000);
    expect(run512.blockTokenGets).toBeLessThan(run256.blockTokenGets * 2.5);
  });

  it('keeps the shared heavy-component blueprint primary even when ordinary debris has more base keys', () => {
    const guns = buildBitmaskGunFixtureData(baseRegistry, 'fixture_r22_f1', {
      modelCount: 139,
      attachmentCount: 250,
      bitmaskStart: 100,
      bitmaskBits: 8,
    });
    const debrisPairs = pickCombinations(
      Array.from({ length: 31 }, (_m, i) => 108 + i),
      2,
      450,
    );
    // 108 ordinary debris items + 2 debris guns = 110 base keys > blueprint's 108 base keys.
    const ordinaryDebrisItems = Array.from({ length: 108 }, (_d, i) => ({
      id: `fixture_r22_f1_ord_${i}`,
      name: `OD${i}`,
      category: 'material' as const,
      weight: 1,
      size: [1, 1] as [number, number],
      workInProgress: false,
    }));
    const support = {
      source: 'fixture-r22-f1-support.json',
      data: {
        sounds: guns.sounds,
        models: guns.models,
        items: [
          {
            id: 'fixture_r22_f1_raw',
            name: 'R22 F1 Raw',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...ordinaryDebrisItems,
          ...guns.attachItems,
          ...guns.gunItems,
        ],
        partBlueprints: [
          {
            id: 'fixture_r22_f1_bp',
            slots: Array.from({ length: 108 }, (_s, i) => ({
              id: `slot_${i}`,
              name: `Slot ${i}`,
              accepts: [`fixture_r22_f1_gun_${i}`],
              initial: { item: `fixture_r22_f1_gun_${i}`, condition: [0.8, 1] as [number, number] },
              service: { timeGameMinutes: 1 },
            })),
          },
        ],
        furniture: debrisPairs.map((pair, idx) => ({
          id: `fixture_r22_f1_furn_${idx}`,
          name: `R22 F1 Furn ${idx}`,
          size: [1, 1, 1] as [number, number, number],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          takeApart: { parts: 'fixture_r22_f1_bp' },
          ruin: {
            debris: [
              ...pair.map((m) => ({ item: `fixture_r22_f1_gun_${m}`, count: 1 })),
              ...ordinaryDebrisItems.map((item) => ({ item: item.id, count: 1 })),
            ],
          },
        })),
      },
    };
    // Exact entries: A = 211,950 (valid alone), B = 226,800 (valid alone, costlier).
    const sourceA = {
      source: 'fixture-r22-f1-a.json',
      data: {
        recipes: debrisPairs.map((_p, idx) => ({
          id: `fixture_r22_f1_place_${idx}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { entity: `fixture_r22_f1_furn_${idx}`, count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r22_f1_raw', count: 1 }]],
        })),
      },
    };
    const sourceB = {
      source: 'fixture-r22-f1-b.json',
      data: {
        recipes: Array.from({ length: 900 }, (_r, idx) => ({
          id: `fixture_r22_f1_craft_${idx}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_r22_f1_gun_0', count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r22_f1_raw', count: 1 }]],
        })),
      },
    };

    expect(buildRegistry([baseSupport, support, sourceA]).issues).toEqual([]);
    expect(buildRegistry([baseSupport, support, sourceB]).issues).toEqual([]);
    for (const ordered of [
      [baseSupport, support, sourceA, sourceB],
      [baseSupport, support, sourceB, sourceA],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-r22-f1-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(built.registry.recipes.has('fixture_r22_f1_place_0')).toBe(true);
      expect(built.registry.recipes.has('fixture_r22_f1_craft_0')).toBe(false);
    }
  });

  it('deduplicates shared rubble chunks when collecting solo-offender block dependencies', () => {
    const donorBlockMaterial = [...baseRegistry.blockMaterials.values()][0]!;
    const donorSounds = [
      ...new Set([donorBlockMaterial.blowSounds.noDamage, donorBlockMaterial.blowSounds.damage]),
    ].map((id) => baseRegistry.sounds.get(id)!);

    const measureSoloChain = (size: number) => {
      const rubbleItems = Array.from({ length: size }, (_r, i) => ({
        id: `fixture_r22_f3_rub_${i}`,
        name: `R${i}`,
        category: 'material' as const,
        weight: 1,
        size: [1, 1] as [number, number],
        workInProgress: false,
      }));
      const support = {
        source: 'fixture-r22-f3-support.json',
        data: {
          sounds: donorSounds,
          items: [
            {
              id: 'fixture_r22_f3_in',
              name: 'R22 F3 In',
              category: 'material' as const,
              weight: 1,
              size: [1, 1] as [number, number],
              workInProgress: false,
            },
            ...rubbleItems,
          ],
          blockMaterials: [
            {
              ...donorBlockMaterial,
              id: 'fixture_r22_f3_shared_mat',
              breakable: true,
              crumblesUnderLoad: false,
              flammability: undefined,
              rubble: rubbleItems.map((item) => ({ item: item.id, count: 1 })),
              fallsTo: { block: `fixture_r22_f3_b_${size - 1}` },
            },
          ],
          blocks: Array.from({ length: size }, (_b, i) => ({
            id: `fixture_r22_f3_b_${i}`,
            name: `B${i}`,
            color: '#7a5534',
            solid: true,
            opaque: true,
            material: 'fixture_r22_f3_shared_mat',
            ...(i + 1 < size ? { fallsTo: { block: `fixture_r22_f3_b_${i + 1}` } } : {}),
          })),
        },
      };
      const makePlacer = (label: string, blockIndex: number) => ({
        source: `fixture-r22-f3-placer-${label}.json`,
        data: {
          recipes: [
            {
              id: `fixture_r22_f3_place_${label}`,
              category: 'materials',
              tags: [],
              searchTerms: [],
              result: { block: `fixture_r22_f3_b_${blockIndex}`, count: 1 as const },
              placementReviewOrder: 'spot-first' as const,
              timeGameMinutes: 1,
              skills: { crafting: 0 },
              qualities: {},
              components: [[{ item: 'fixture_r22_f3_in', count: 1 }]],
            },
          ],
        },
      });
      const placerA = makePlacer('a', 0);
      const placerB = makePlacer('b', 1);

      const originalSetHas = Set.prototype.has;
      let rubbleItemSetHas = 0;
      Set.prototype.has = function (key) {
        if (typeof key === 'string' && key.startsWith('fixture_r22_f3_rub_')) {
          rubbleItemSetHas += 1;
        }
        return originalSetHas.call(this, key);
      };
      try {
        return { built: buildRegistry([baseSupport, support, placerA, placerB]), rubbleItemSetHas };
      } finally {
        Set.prototype.has = originalSetHas;
      }
    };

    const run512 = measureSoloChain(512);
    const run1024 = measureSoloChain(1024);
    for (const run of [run512, run1024]) {
      expect(run.built.issues.map((i) => i.source).sort()).toEqual([
        'fixture-r22-f3-placer-a.json',
        'fixture-r22-f3-placer-b.json',
      ]);
      for (const issue of run.built.issues) {
        expect(issue.message).toContain('material-cycle analysis exceeded its work limit');
      }
    }
    // Rescanning the shared rubble chunk per block gave 523,776 / 2,096,128 Set.has checks (4x); deduplicating stays O(N).
    expect(run1024.rubbleItemSetHas).toBeLessThan(30_000);
    expect(run1024.rubbleItemSetHas).toBeLessThan(run512.rubbleItemSetHas * 2.5);
  });

  it('preserves primary partition reuse across alternating shared blueprints during winner refinement', () => {
    const guns = buildBitmaskGunFixtureData(baseRegistry, 'fixture_r23_f1', {
      modelCount: 313,
      attachmentCount: 500,
      bitmaskStart: 290,
      bitmaskBits: 9,
    });
    const debrisCombos = pickCombinations(
      Array.from({ length: 12 }, (_m, i) => 301 + i),
      4,
      260,
    );
    const makeAlternatingBp = (id: string, lastModel: number) => ({
      id,
      slots: Array.from({ length: 300 }, (_s, i) => {
        const m = i < 299 ? i : lastModel;
        return {
          id: `slot_${i}`,
          name: `Slot ${i}`,
          accepts: [`fixture_r23_f1_gun_${m}`],
          initial: { item: `fixture_r23_f1_gun_${m}`, condition: [0.8, 1] as [number, number] },
          service: { timeGameMinutes: 1 },
        };
      }),
    });
    const support = {
      source: 'fixture-r23-f1-support.json',
      data: {
        sounds: guns.sounds,
        models: guns.models,
        items: [
          {
            id: 'fixture_r23_f1_raw',
            name: 'R23 F1 Raw',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...guns.attachItems,
          ...guns.gunItems,
        ],
        partBlueprints: [makeAlternatingBp('fixture_r23_f1_bp_0', 299), makeAlternatingBp('fixture_r23_f1_bp_1', 300)],
        furniture: debrisCombos.map((combo, idx) => ({
          id: `fixture_r23_f1_furn_${idx}`,
          name: `R23 F1 Furn ${idx}`,
          size: [1, 1, 1] as [number, number, number],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          takeApart: { parts: `fixture_r23_f1_bp_${idx % 2}` },
          ruin: {
            debris: combo.map((m) => ({ item: `fixture_r23_f1_gun_${m}`, count: 1 })),
          },
        })),
      },
    };
    // Exact entries: A = 209,820 (valid alone), B = 228,410 (valid alone, costlier).
    const sourceA = {
      source: 'fixture-r23-f1-a.json',
      data: {
        recipes: debrisCombos.map((_c, idx) => ({
          id: `fixture_r23_f1_place_${idx}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { entity: `fixture_r23_f1_furn_${idx}`, count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r23_f1_raw', count: 1 }]],
        })),
      },
    };
    const sourceB = {
      source: 'fixture-r23-f1-b.json',
      data: {
        recipes: Array.from({ length: 455 }, (_r, idx) => ({
          id: `fixture_r23_f1_craft_${idx}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_r23_f1_gun_0', count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r23_f1_raw', count: 1 }]],
        })),
      },
    };

    expect(buildRegistry([baseSupport, support, sourceA]).issues).toEqual([]);
    expect(buildRegistry([baseSupport, support, sourceB]).issues).toEqual([]);
    for (const ordered of [
      [baseSupport, support, sourceA, sourceB],
      [baseSupport, support, sourceB, sourceA],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-r23-f1-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(built.registry.recipes.has('fixture_r23_f1_place_0')).toBe(true);
      expect(built.registry.recipes.has('fixture_r23_f1_craft_0')).toBe(false);
    }
  });
});
