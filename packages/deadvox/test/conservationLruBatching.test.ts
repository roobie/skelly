import { describe, expect, it } from 'vitest';
import { baseRegistry as cloneBaseRegistry } from './baseRegistry.ts';
import { buildFixtureRegistry as buildRegistry } from './economyFixtures.ts';
import { baseSupport, buildSharedGunFixtureData } from './fixtures/reversibleFamilyFixtures.ts';

const baseRegistry = cloneBaseRegistry();

describe('conservation round-robin fitted LRU batching', () => {
  it('avoids LRU thrashing across distinct round-robin model and leaf-consumable pairs', () => {
    const modelCount = 132;
    const batteryCount = 31;
    const variantCount = 4000;
    const guns = buildSharedGunFixtureData(baseRegistry, 'fixture_r21_f4', modelCount, 500);
    const batteries = Array.from({ length: batteryCount }, (_b, b) => ({
      id: `fixture_r21_f4_bat_${b}`,
      name: `BT${b}`,
      category: 'material' as const,
      weight: 1,
      size: [1, 1] as [number, number],
      workInProgress: false,
      consumable: { capacity: 10 },
    }));
    const variants = Array.from({ length: variantCount }, (_v, i) => {
      const batId = `fixture_r21_f4_bat_${Math.floor(i / modelCount)}`;
      return {
        id: `fixture_r21_f4_var_${String(i).padStart(4, '0')}`,
        name: `V${i}`,
        category: 'weapon' as const,
        weight: 1000,
        size: guns.firearmDonor.size,
        firearm: guns.firearmDonor.firearm,
        workInProgress: false,
        model: `fixture_r21_f4_model_${i % modelCount}`,
        consumableSlot: {
          accepts: [batId],
          comesWith: batId,
          swapSimSeconds: 5,
          drainPerGameHour: 1,
        },
      };
    });
    const makeSalvageRoutes = (spec: {
      readonly source: string;
      readonly prefix: string;
      readonly tag: string;
      readonly count: number;
    }) => ({
      source: spec.source,
      data: {
        items: Array.from({ length: spec.count }, (_r, idx) => ({
          id: `${spec.prefix}_src_${String(idx).padStart(4, '0')}`,
          name: `${spec.tag}${idx}`,
          category: 'misc' as const,
          weight: 2,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: [{ item: `fixture_r21_f4_var_${String(idx).padStart(4, '0')}`, count: 1 }],
        })),
      },
    });
    const baseRoutes = makeSalvageRoutes({
      source: 'fixture-r21-f4-a.json',
      prefix: 'fixture_r21_f4_a',
      tag: 'RA',
      count: 400,
    });
    const smallB = makeSalvageRoutes({
      source: 'fixture-r21-f4-b.json',
      prefix: 'fixture_r21_f4_b',
      tag: 'RB',
      count: 1000,
    });
    const largeB = makeSalvageRoutes({
      source: 'fixture-r21-f4-b.json',
      prefix: 'fixture_r21_f4_b',
      tag: 'RB',
      count: 4000,
    });

    // Extra holder model that reaches every battery through a mounted attachment's comesWith chain so Case B tests
    // prewarmFittedItemSignatures when batteries are model-reachable targets.
    const holderTemplateNode = guns.baseGunModel.gun!.attachments![0]!.node;
    const holderSlots = batteries.map((_b, b) => ({
      id: `fixture_r21_f4_hslot_${b}`,
      mount: 'muzzle' as const,
      position: [0, 0, 0.3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    }));
    const holderMetas = batteries.map((_b, b) => ({
      id: `fixture_r21_f4_hatt_${b}`,
      kind: 'muzzle-device' as const,
      mount: 'muzzle' as const,
      mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
      properties: {},
    }));
    const holderModels = [
      ...holderMetas.map((meta, b) => ({
        ...guns.baseAttachAtomModel,
        id: `fixture_r21_f4_hatt_model_${b}`,
        gun: { attachment: meta },
      })),
      {
        ...guns.baseGunAtomModel,
        id: 'fixture_r21_f4_holder_model',
        collision: guns.baseAttachAtomModel.collision,
        gun: {
          ...guns.baseGunModel.gun!,
          attachmentSlots: holderSlots,
          attachments: holderSlots.map((slot, b) => ({
            ...holderMetas[b]!,
            node: holderTemplateNode,
            mountedAt: slot.id,
          })),
          compatibility: undefined,
          compatibilityPairs: undefined,
        },
      },
    ];
    const holderItems = holderMetas.map((_m, b) => ({
      id: `fixture_r21_f4_holder_att_${b}`,
      name: `HA${b}`,
      category: 'misc' as const,
      weight: 5,
      size: [1, 1] as [number, number],
      workInProgress: false,
      model: `fixture_r21_f4_hatt_model_${b}`,
      consumableSlot: {
        accepts: [`fixture_r21_f4_bat_${b}`],
        comesWith: `fixture_r21_f4_bat_${b}`,
        swapSimSeconds: 5,
        drainPerGameHour: 1,
      },
    }));

    const measureCase = (mountBatteriesOnOtherModel: boolean) => {
      const support = {
        source: 'fixture-r21-f4-support.json',
        data: {
          sounds: guns.sounds,
          models: mountBatteriesOnOtherModel ? [...guns.models, ...holderModels] : guns.models,
          items: [...guns.attachItems, ...batteries, ...(mountBatteriesOnOtherModel ? holderItems : []), ...variants],
        },
      };
      const runWith = (extra: readonly (typeof baseRoutes)[]) => {
        const originalSet = Map.prototype.set;
        let attachmentBigIntSets = 0;
        Map.prototype.set = function (key, value) {
          if (typeof key === 'string' && key.startsWith('fixture_r21_f4_att_item_') && typeof value === 'bigint') {
            attachmentBigIntSets += 1;
          }
          return originalSet.call(this, key, value);
        };
        try {
          return { built: buildRegistry([baseSupport, support, baseRoutes, ...extra]), attachmentBigIntSets };
        } finally {
          Map.prototype.set = originalSet;
        }
      };
      expect(runWith([]).built.issues).toEqual([]);
      const runSmall = runWith([smallB]);
      const runLarge = runWith([largeB]);
      for (const run of [runSmall, runLarge]) {
        expect(run.built.issues).toEqual([
          expect.objectContaining({
            source: 'fixture-r21-f4-b.json',
            message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
          }),
        ]);
        expect(run.built.registry.items.has('fixture_r21_f4_a_src_0000')).toBe(true);
        expect(run.built.registry.items.has('fixture_r21_f4_b_src_0000')).toBe(false);
      }
      expect(runLarge.attachmentBigIntSets - runSmall.attachmentBigIntSets).toBeLessThan(10_000);
    };

    measureCase(false);
    measureCase(true);
  });

  it('avoids LRU thrashing across consumable wrappers around distinct model variants', () => {
    const modelCount = 132;
    const variantCount = 1200;
    const guns = buildSharedGunFixtureData(baseRegistry, 'fixture_r22_f2', modelCount, 500);
    const variants = Array.from({ length: variantCount }, (_v, i) => ({
      id: `fixture_r22_f2_var_${String(i).padStart(4, '0')}`,
      name: `V${i}`,
      category: 'weapon' as const,
      weight: 1000,
      size: guns.firearmDonor.size,
      firearm: guns.firearmDonor.firearm,
      workInProgress: false,
      model: `fixture_r22_f2_model_${i % modelCount}`,
      consumable: { capacity: 10 },
    }));
    const templateNode = guns.baseGunModel.gun!.attachments![0]!.node;
    const wrapperSlot = {
      id: 'fixture_r22_f2_wslot',
      mount: 'muzzle' as const,
      position: [0, 0, 0.3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    };
    const wrapperMeta = {
      id: 'fixture_r22_f2_watt',
      kind: 'muzzle-device' as const,
      mount: 'muzzle' as const,
      mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
      properties: {},
    };
    const directWrapperModels = [
      { ...guns.baseAttachAtomModel, id: 'fixture_r22_f2_watt_model', gun: { attachment: wrapperMeta } },
      {
        ...guns.baseGunAtomModel,
        id: 'fixture_r22_f2_wrap_model',
        collision: guns.baseAttachAtomModel.collision,
        gun: {
          ...guns.baseGunModel.gun!,
          attachmentSlots: [wrapperSlot],
          attachments: [{ ...wrapperMeta, node: templateNode, mountedAt: wrapperSlot.id }],
          compatibility: undefined,
          compatibilityPairs: undefined,
        },
      },
    ];
    const directWrapperAttItem = {
      id: 'fixture_r22_f2_watt_item',
      name: 'WA0',
      category: 'misc' as const,
      weight: 5,
      size: [1, 1] as [number, number],
      workInProgress: false,
      model: 'fixture_r22_f2_watt_model',
    };
    const makeSalvageRoutes = (spec: {
      readonly source: string;
      readonly prefix: string;
      readonly tag: string;
      readonly count: number;
    }) => ({
      source: spec.source,
      data: {
        items: Array.from({ length: spec.count }, (_r, idx) => ({
          id: `${spec.prefix}_src_${String(idx).padStart(4, '0')}`,
          name: `${spec.tag}${idx}`,
          category: 'misc' as const,
          weight: 2,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: [{ item: `fixture_r22_f2_wrap_${String(idx).padStart(4, '0')}`, count: 1 }],
        })),
      },
    });
    const baseRoutes = makeSalvageRoutes({
      source: 'fixture-r22-f2-a.json',
      prefix: 'fixture_r22_f2_a',
      tag: 'RA',
      count: 400,
    });
    const smallB = makeSalvageRoutes({
      source: 'fixture-r22-f2-b.json',
      prefix: 'fixture_r22_f2_b',
      tag: 'RB',
      count: 550,
    });
    const largeB = makeSalvageRoutes({
      source: 'fixture-r22-f2-b.json',
      prefix: 'fixture_r22_f2_b',
      tag: 'RB',
      count: 1200,
    });

    const makeWrapper = (i: number, directModelKind: 'none' | 'tiny' | 'equal') => {
      const varId = `fixture_r22_f2_var_${String(i).padStart(4, '0')}`;
      const modelId = directModelKind === 'tiny' ? 'fixture_r22_f2_wrap_model' : 'fixture_r22_f2_model_0';
      const wrapperBase =
        directModelKind === 'none'
          ? {
              category: 'misc' as const,
              weight: 2,
              size: [1, 1] as [number, number],
            }
          : {
              category: 'weapon' as const,
              weight: 1000,
              size: guns.firearmDonor.size,
              firearm: guns.firearmDonor.firearm,
              model: modelId,
            };
      return {
        id: `fixture_r22_f2_wrap_${String(i).padStart(4, '0')}`,
        name: `W${i}`,
        ...wrapperBase,
        workInProgress: false,
        consumableSlot: {
          accepts: [varId],
          comesWith: varId,
          swapSimSeconds: 5,
          drainPerGameHour: 1,
        },
      };
    };

    // Case 'none': ordinary wrapper around consumable gun variant (O(1) disjoint count reuse).
    // Case 'tiny': wrapper also mounts a 1-attachment direct model.
    // Case 'equal': wrapper mounts a 500-attachment direct model tying the round-robin indirect models in size.
    const measureCase = (directModelKind: 'none' | 'tiny' | 'equal') => {
      const wrappers = Array.from({ length: variantCount }, (_w, i) => makeWrapper(i, directModelKind));
      const support = {
        source: 'fixture-r22-f2-support.json',
        data: {
          sounds: guns.sounds,
          models: directModelKind === 'tiny' ? [...guns.models, ...directWrapperModels] : guns.models,
          items: [
            ...guns.attachItems,
            ...(directModelKind === 'tiny' ? [directWrapperAttItem] : []),
            ...variants,
            ...wrappers,
          ],
        },
      };
      const runWith = (extra: readonly (typeof baseRoutes)[]) => {
        const originalSet = Map.prototype.set;
        let attachmentBigIntSets = 0;
        Map.prototype.set = function (key, value) {
          if (typeof key === 'string' && key.startsWith('fixture_r22_f2_att_item_') && typeof value === 'bigint') {
            attachmentBigIntSets += 1;
          }
          return originalSet.call(this, key, value);
        };
        try {
          return { built: buildRegistry([baseSupport, support, baseRoutes, ...extra]), attachmentBigIntSets };
        } finally {
          Map.prototype.set = originalSet;
        }
      };
      expect(runWith([]).built.issues).toEqual([]);
      const runSmall = runWith([smallB]);
      const runLarge = runWith([largeB]);
      for (const run of [runSmall, runLarge]) {
        expect(run.built.issues).toEqual([
          expect.objectContaining({
            source: 'fixture-r22-f2-b.json',
            message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
          }),
        ]);
        expect(run.built.registry.items.has('fixture_r22_f2_a_src_0000')).toBe(true);
        expect(run.built.registry.items.has('fixture_r22_f2_b_src_0000')).toBe(false);
      }
      // Without decomposed wrapper batching / disjoint count reuse, 550 vs 1,200 routes added +325,000+ writes.
      expect(runLarge.attachmentBigIntSets - runSmall.attachmentBigIntSets).toBeLessThan(10_000);
    };

    measureCase('none');
    measureCase('tiny');
    measureCase('equal');
  });
});
