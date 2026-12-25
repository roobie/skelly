import { authoringIssues } from '@skelly/engine/content';
import {
  addFactoryCreatedItems,
  buoyancyClassOf,
  defaultFittedEntries,
  ItemFactory,
  restoreItem,
  snapshotItem,
} from '@skelly/engine/internal/core/items.ts';
import { slotsReason } from '@skelly/engine/internal/core/magazine.ts';
import { describe, expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { baseRegistry as cloneBaseRegistry, overlayContent } from './baseRegistry.ts';
import { buildFixtureRegistry as buildRegistry } from './economyFixtures.ts';
import { baseSupport, defaultAttachmentFixture } from './fixtures/reversibleFamilyFixtures.ts';

const base = baseContentSources();
const baseRegistry = cloneBaseRegistry();

describe('fitted firearm and attachment admission', () => {
  it('catches default firearm attachment alternative substitution even with salvage', () => {
    const { firearmWithDefaults, attachmentItem, validCategory, civilianRifle } =
      defaultAttachmentFixture(baseRegistry);
    const firearmBuoyancy = buoyancyClassOf(baseRegistry, firearmWithDefaults.id)!.id;
    const firearmWithSalvage = buildRegistry([
      ...base,
      {
        source: 'fixture-firearm-salvage-sub.json',
        data: {
          items: [
            { id: 'fixture_alt_part', name: 'Fixture alt part', category: 'material', weight: 50, size: [1, 1] },
            {
              id: 'fixture_fastener',
              name: 'Fixture fastener',
              category: 'material',
              buoyancy: firearmBuoyancy,
              weight: 10,
              size: [1, 1],
            },
            {
              ...civilianRifle,
              id: 'fixture_salvage_rifle',
              name: 'Fixture salvage rifle',
              salvageTimeGameMinutes: 5,
              salvage: [{ item: 'fixture_fastener', count: 1 }],
            },
          ],
          itemEconomy: [
            { id: 'fixture_alt_part', usage: ['Residential'], tiers: ['Tier1'], notLoot: false },
            { id: 'fixture_fastener', usage: ['Residential'], tiers: ['Tier1'], notLoot: false },
            { id: 'fixture_salvage_rifle', usage: [], tiers: [], notLoot: true },
          ],
          recipes: [
            {
              id: 'fixture_build_salvage_rifle',
              category: validCategory,
              tags: [],
              searchTerms: [],
              result: { item: 'fixture_salvage_rifle', count: 1 },
              timeGameMinutes: 5,
              skills: { crafting: 0 },
              qualities: {},
              components: [
                [
                  { item: attachmentItem.id, count: 1 },
                  { item: 'fixture_alt_part', count: 1 },
                ],
                [{ item: 'fixture_fastener', count: 2 }],
              ],
            },
          ],
        },
      },
    ]);
    expect(firearmWithSalvage.issues).toEqual([]);
    expect(authoringIssues(firearmWithSalvage.registry)).toEqual([
      expect.objectContaining({
        source: 'fixture-firearm-salvage-sub.json',
        path: 'recipes[0].components',
        message: expect.stringContaining('alternative'),
      }),
    ]);
  });

  it.each(['consumable', 'magazine', 'sling', 'light-mount'] as const)(
    'rejects engine-reserved firearm attachment slot %s even without consumableSlot',
    (reservedSlot) => {
      const firearmDonor = [...baseRegistry.items.values()].find((item) => {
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

      const collisionFixture = {
        source: `fixture-slot-collision-${reservedSlot}.json`,
        data: {
          models: [
            {
              ...baseGunModel,
              id: 'fixture_slot_attach_a_model',
              gun: {
                ...baseGunModel.gun!,
                attachment: { ...attachmentFields, id: 'fixture_slot_attach_a', properties: attachProperties },
                attachmentSlots: [],
                attachments: [],
                compatibility: undefined,
                compatibilityPairs: undefined,
              },
            },
            {
              ...baseGunModel,
              id: 'fixture_slot_collider_model',
              gun: {
                ...baseGunModel.gun!,
                attachmentSlots: [{ ...templateSlot, id: reservedSlot }],
                attachments: [{ ...templateAttachment, id: 'fixture_slot_attach_a', mountedAt: reservedSlot }],
                compatibilityPairs: undefined,
                ...(baseGunModel.gun!.compatibility === undefined
                  ? {}
                  : {
                      compatibility: {
                        [reservedSlot]: ['fixture_slot_attach_a'],
                      },
                    }),
              },
            },
          ],
          items: [
            {
              id: 'fixture_slot_attach_a_item',
              name: 'Fixture attach A',
              category: 'misc',
              weight: 20,
              size: [1, 2],
              model: 'fixture_slot_attach_a_model',
              workInProgress: false,
            },
            {
              id: 'fixture_slot_collider',
              name: 'Fixture slot collider',
              category: 'weapon',
              weight: firearmDonor!.weight,
              size: firearmDonor!.size,
              firearm: firearmDonor!.firearm,
              model: 'fixture_slot_collider_model',
              workInProgress: false,
            },
          ],
        },
      };
      const built = buildRegistry([...base, collisionFixture]);
      expect(built.issues, reservedSlot).toContainEqual(
        expect.objectContaining({
          path: 'models[1].gun.attachmentSlots[0].id',
          message: expect.stringContaining(`attachment slot "${reservedSlot}" is reserved`),
        }),
      );
      expect(built.issues, reservedSlot).toContainEqual(
        expect.objectContaining({
          path: 'items[1].model',
          message: expect.stringContaining(`collides with reserved "${reservedSlot}" slot`),
        }),
      );

      const unvalidated = overlayContent(cloneBaseRegistry(), [collisionFixture]);
      const created = new ItemFactory().create(unvalidated, 'fixture_slot_collider');
      const runtimeEntries = Object.entries(created.slots ?? {}).map(([slot, child]) => ({ slot, item: child.type }));
      expect(defaultFittedEntries(unvalidated, unvalidated.items.get('fixture_slot_collider')!)).toEqual(
        runtimeEntries,
      );
    },
  );

  it('validates base firearm default fitted slots', () => {
    const firearmDonor = [...baseRegistry.items.values()].find((item) => {
      const attachments = item.model ? baseRegistry.models.get(item.model)?.gun?.attachments : undefined;
      return (attachments?.length ?? 0) >= 1;
    });
    expect(firearmDonor).toBeDefined();
    const validCreated = new ItemFactory().create(baseRegistry, firearmDonor!.id);
    expect(slotsReason(baseRegistry, firearmDonor!.id, validCreated.slots)).toBeUndefined();
  });

  it('rejects duplicate firearm attachment slot ids with conflicting mounts', () => {
    const firearmDonor = [...baseRegistry.items.values()].find((item) => {
      const attachments = item.model ? baseRegistry.models.get(item.model)?.gun?.attachments : undefined;
      return (attachments?.length ?? 0) >= 1;
    });
    expect(firearmDonor).toBeDefined();
    const baseGunModel = baseRegistry.models.get(firearmDonor!.model!)!;
    const templateAttachment = baseGunModel.gun!.attachments![0]!;
    const templateSlot = baseGunModel.gun!.attachmentSlots!.find((slot) => slot.id === templateAttachment.mountedAt)!;
    const conflictingSlot =
      templateSlot.mount === 'muzzle'
        ? { ...templateSlot, mount: 'rail-top' as const, railId: 'fixture_conflict_rail', notchIndex: 0 }
        : { ...templateSlot, mount: 'muzzle' as const, railId: undefined, notchIndex: undefined };
    const fixtureAttachment = {
      id: 'fixture_dup_slot_attach',
      kind: templateSlot.mount === 'muzzle' ? ('muzzle-device' as const) : ('iron-sight' as const),
      mount: templateSlot.mount,
      mountFrame: templateAttachment.mountFrame,
      properties: templateSlot.mount === 'muzzle' ? {} : { railSpanNotches: { minOffset: 0, maxOffset: 0 } },
    };
    const templateAttachItem = [...baseRegistry.items.values()].find(
      (item) =>
        item.model !== undefined && baseRegistry.models.get(item.model)?.gun?.attachment?.id === templateAttachment.id,
    )!;
    const { parts: _attachParts, ...baseAttachAtomModel } = baseRegistry.models.get(templateAttachItem.model!)!;
    const duplicateFixture = {
      source: 'fixture-duplicate-attachment-slot.json',
      data: {
        models: [
          {
            ...baseAttachAtomModel,
            id: 'fixture_dup_slot_attach_model',
            gun: { attachment: fixtureAttachment },
          },
          {
            ...baseGunModel,
            id: 'fixture_dup_slot_gun_model',
            gun: {
              ...baseGunModel.gun!,
              attachmentSlots: [conflictingSlot, templateSlot],
              attachments: [{ ...fixtureAttachment, node: templateAttachment.node, mountedAt: templateSlot.id }],
              compatibilityPairs: undefined,
              ...(baseGunModel.gun!.compatibility === undefined
                ? {}
                : { compatibility: { [templateSlot.id]: ['fixture_dup_slot_attach'] } }),
            },
          },
        ],
        items: [
          {
            id: 'fixture_dup_slot_attach_item',
            name: 'Fixture dup slot attach',
            category: 'misc',
            weight: 20,
            size: [1, 1],
            model: 'fixture_dup_slot_attach_model',
            workInProgress: false,
          },
          {
            id: 'fixture_dup_slot_gun',
            name: 'Fixture dup slot gun',
            category: 'weapon',
            weight: firearmDonor!.weight,
            size: firearmDonor!.size,
            firearm: firearmDonor!.firearm,
            model: 'fixture_dup_slot_gun_model',
            workInProgress: false,
          },
        ],
      },
    };
    const built = buildRegistry([...base, duplicateFixture]);
    expect(built.issues).toContainEqual(
      expect.objectContaining({
        source: 'fixture-duplicate-attachment-slot.json',
        path: 'models[1].gun.attachmentSlots',
        message: expect.stringContaining('attachment slot ids must be unique'),
      }),
    );

    // Without the duplicate-slot schema guard, ItemFactory creates an item that slotsReason rejects on restore.
    const unvalidated = cloneBaseRegistry();
    const attachModel = {
      ...baseAttachAtomModel,
      id: 'fixture_dup_slot_attach_model',
      gun: { attachment: fixtureAttachment },
    };
    unvalidated.models.set(attachModel.id, attachModel);
    unvalidated.models.set('fixture_dup_slot_gun_model', {
      ...baseGunModel,
      id: 'fixture_dup_slot_gun_model',
      gun: {
        ...baseGunModel.gun!,
        attachmentSlots: [conflictingSlot, templateSlot],
        attachments: [{ ...fixtureAttachment, node: templateAttachment.node, mountedAt: templateSlot.id }],
        compatibilityPairs: undefined,
        ...(baseGunModel.gun!.compatibility === undefined
          ? {}
          : { compatibility: { [templateSlot.id]: ['fixture_dup_slot_attach'] } }),
      },
    });
    unvalidated.items.set('fixture_dup_slot_attach_item', {
      id: 'fixture_dup_slot_attach_item',
      name: 'Fixture dup slot attach',
      category: 'misc',
      weight: 20,
      size: [1, 1],
      model: 'fixture_dup_slot_attach_model',
      workInProgress: false,
    });
    unvalidated.items.set('fixture_dup_slot_gun', {
      id: 'fixture_dup_slot_gun',
      name: 'Fixture dup slot gun',
      category: 'weapon',
      weight: firearmDonor!.weight,
      size: firearmDonor!.size,
      firearm: firearmDonor!.firearm,
      model: 'fixture_dup_slot_gun_model',
      workInProgress: false,
    });
    const created = new ItemFactory().create(unvalidated, 'fixture_dup_slot_gun');
    expect(slotsReason(unvalidated, 'fixture_dup_slot_gun', created.slots)).toContain(
      `Uncertified attachment in slot "${templateSlot.id}"`,
    );
  });

  it('rejects default firearm attachments whose standalone model mismatches the mount or overlaps another default footprint', () => {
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
    const muzzleSlot = {
      id: 'fixture_muzzle_slot',
      mount: 'muzzle' as const,
      position: [0, 0, 0.3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    };
    const bakedMuzzle = {
      id: 'fixture_mismatch_att',
      kind: 'muzzle-device' as const,
      mount: 'muzzle' as const,
      mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
      properties: {},
      node: templateAttachment.node,
      mountedAt: muzzleSlot.id,
    };
    const standaloneRail = {
      id: 'fixture_mismatch_att',
      kind: 'iron-sight' as const,
      mount: 'rail-top' as const,
      mountFrame: { normal: [0, 1, 0] as [number, number, number], up: [0, 0, 1] as [number, number, number] },
      properties: { railSpanNotches: { minOffset: 0, maxOffset: 0 } },
    };
    const mismatchFixture = {
      source: 'fixture-default-attachment-mount-mismatch.json',
      data: {
        models: [
          { ...baseAttachAtomModel, id: 'fixture_mismatch_att_model', gun: { attachment: standaloneRail } },
          {
            ...baseGunModel,
            id: 'fixture_mismatch_gun_model',
            gun: {
              ...baseGunModel.gun!,
              attachmentSlots: [muzzleSlot],
              attachments: [bakedMuzzle],
              compatibility: undefined,
              compatibilityPairs: undefined,
            },
          },
        ],
        items: [
          {
            id: 'fixture_mismatch_att_item',
            name: 'Mismatch att',
            category: 'misc',
            weight: 20,
            size: [1, 1],
            model: 'fixture_mismatch_att_model',
            workInProgress: false,
          },
          {
            id: 'fixture_mismatch_gun',
            name: 'Mismatch gun',
            category: 'weapon',
            weight: firearmDonor.weight,
            size: firearmDonor.size,
            firearm: firearmDonor.firearm,
            model: 'fixture_mismatch_gun_model',
            workInProgress: false,
          },
        ],
      },
    };

    // Pairwise rail overlap on standalone attachment models even when baked gun metadata uses narrow spans.
    const railSlotA = {
      id: 'fixture_rail_0',
      mount: 'rail-top' as const,
      position: [0, 0.1, 0] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
      railId: 'top',
      notchIndex: 0,
    };
    const railSlotB = { ...railSlotA, id: 'fixture_rail_1', notchIndex: 1 };
    const overlapFixture = {
      source: 'fixture-default-attachment-overlap.json',
      data: {
        models: [
          {
            ...baseAttachAtomModel,
            id: 'fixture_overlap_att_a_model',
            gun: {
              attachment: {
                ...standaloneRail,
                id: 'fixture_overlap_att_a',
                properties: { railSpanNotches: { minOffset: 0, maxOffset: 2 } },
              },
            },
          },
          {
            ...baseAttachAtomModel,
            id: 'fixture_overlap_att_b_model',
            gun: {
              attachment: {
                ...standaloneRail,
                id: 'fixture_overlap_att_b',
                properties: { railSpanNotches: { minOffset: 0, maxOffset: 0 } },
              },
            },
          },
          {
            ...baseGunModel,
            id: 'fixture_overlap_gun_model',
            gun: {
              ...baseGunModel.gun!,
              attachmentSlots: [railSlotA, railSlotB],
              attachments: [
                {
                  ...standaloneRail,
                  id: 'fixture_overlap_att_a',
                  node: templateAttachment.node,
                  mountedAt: railSlotA.id,
                },
                {
                  ...standaloneRail,
                  id: 'fixture_overlap_att_b',
                  node: templateAttachment.node,
                  mountedAt: railSlotB.id,
                },
              ],
              compatibility: undefined,
              compatibilityPairs: undefined,
            },
          },
        ],
        items: [
          {
            id: 'fixture_overlap_att_a_item',
            name: 'Overlap A',
            category: 'misc',
            weight: 20,
            size: [1, 1],
            model: 'fixture_overlap_att_a_model',
            workInProgress: false,
          },
          {
            id: 'fixture_overlap_att_b_item',
            name: 'Overlap B',
            category: 'misc',
            weight: 20,
            size: [1, 1],
            model: 'fixture_overlap_att_b_model',
            workInProgress: false,
          },
          {
            id: 'fixture_overlap_gun',
            name: 'Overlap gun',
            category: 'weapon',
            weight: firearmDonor.weight,
            size: firearmDonor.size,
            firearm: firearmDonor.firearm,
            model: 'fixture_overlap_gun_model',
            workInProgress: false,
          },
        ],
      },
    };
    const built = buildRegistry([...base, mismatchFixture, overlapFixture]);
    expect(built.issues).toContainEqual(
      expect.objectContaining({
        source: 'fixture-default-attachment-mount-mismatch.json',
        path: 'items[1].model',
        message: expect.stringContaining(`Uncertified attachment in slot "${muzzleSlot.id}"`),
      }),
    );
    expect(built.issues).toContainEqual(
      expect.objectContaining({
        source: 'fixture-default-attachment-overlap.json',
        path: 'items[2].model',
        message: expect.stringContaining('Attachment footprints overlap on rail'),
      }),
    );
  });

  it('rejects __proto__ attachment slot ids at admission and keeps factory, accounting, and restore consistent', () => {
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
    const protoSlot = {
      id: '__proto__',
      mount: 'muzzle' as const,
      position: [0, 0, 0.3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    };
    const protoAttachment = {
      id: 'fixture_proto_att',
      kind: 'muzzle-device' as const,
      mount: 'muzzle' as const,
      mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
      properties: {},
    };
    const protoFixture = {
      source: 'fixture-proto-slot.json',
      data: {
        models: [
          { ...baseAttachAtomModel, id: 'fixture_proto_att_model', gun: { attachment: protoAttachment } },
          {
            ...baseGunModel,
            id: 'fixture_proto_gun_model',
            gun: {
              ...baseGunModel.gun!,
              attachmentSlots: [protoSlot],
              attachments: [{ ...protoAttachment, node: templateAttachment.node, mountedAt: '__proto__' }],
              compatibility: undefined,
              compatibilityPairs: undefined,
            },
          },
        ],
        items: [
          {
            id: 'fixture_proto_att_item',
            name: 'Fixture proto att',
            category: 'misc',
            weight: 20,
            size: [1, 1],
            model: 'fixture_proto_att_model',
            workInProgress: false,
          },
          {
            id: 'fixture_proto_gun',
            name: 'Fixture proto gun',
            category: 'weapon',
            weight: firearmDonor.weight,
            size: firearmDonor.size,
            firearm: firearmDonor.firearm,
            model: 'fixture_proto_gun_model',
            workInProgress: false,
          },
        ],
      },
    };
    const built = buildRegistry([...base, protoFixture]);
    expect(built.issues).toContainEqual(
      expect.objectContaining({
        source: 'fixture-proto-slot.json',
        message: expect.stringContaining('Object.prototype'),
      }),
    );

    // Even on an unvalidated cloned registry, prototype-free dictionaries keep factory, accounting, and restore aligned.
    const unvalidated = cloneBaseRegistry();
    unvalidated.models.set('fixture_proto_att_model', {
      ...baseAttachAtomModel,
      id: 'fixture_proto_att_model',
      gun: { attachment: protoAttachment },
    });
    unvalidated.models.set('fixture_proto_gun_model', {
      ...baseGunModel,
      id: 'fixture_proto_gun_model',
      gun: {
        ...baseGunModel.gun!,
        attachmentSlots: [protoSlot],
        attachments: [{ ...protoAttachment, node: templateAttachment.node, mountedAt: '__proto__' }],
        compatibility: undefined,
        compatibilityPairs: undefined,
      },
    });
    unvalidated.items.set('fixture_proto_att_item', {
      id: 'fixture_proto_att_item',
      name: 'Fixture proto att',
      category: 'misc',
      weight: 20,
      size: [1, 1],
      model: 'fixture_proto_att_model',
      workInProgress: false,
    });
    const gunDef = {
      id: 'fixture_proto_gun',
      name: 'Fixture proto gun',
      category: 'weapon' as const,
      weight: firearmDonor.weight,
      size: firearmDonor.size,
      firearm: firearmDonor.firearm,
      model: 'fixture_proto_gun_model',
      workInProgress: false,
    };
    unvalidated.items.set(gunDef.id, gunDef);
    expect(defaultFittedEntries(unvalidated, gunDef)).toEqual([{ slot: '__proto__', item: 'fixture_proto_att_item' }]);
    const createdCounts = new Map<string, bigint>();
    addFactoryCreatedItems(unvalidated, createdCounts, gunDef.id, 1);
    expect(createdCounts.get('fixture_proto_att_item')).toBe(1n);
    const protoSlotKey = '__proto__';
    const created = new ItemFactory().create(unvalidated, gunDef.id);
    expect(Object.hasOwn(created.slots ?? {}, protoSlotKey)).toBe(true);
    expect(created.slots?.[protoSlotKey]?.type).toBe('fixture_proto_att_item');
    const restored = restoreItem(unvalidated, snapshotItem(created));
    expect(Object.hasOwn(restored.slots ?? {}, protoSlotKey)).toBe(true);
    expect(restored.slots?.[protoSlotKey]?.type).toBe('fixture_proto_att_item');
  });

  it('initializes and restores empty fitted slots on non-firearm default attachments that declare attachmentSlots', () => {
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
    const parentSlot = {
      id: 'fixture_nested_host_muzzle',
      mount: 'muzzle' as const,
      position: [0, 0, 0.3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    };
    const childSlot = {
      id: 'fixture_nested_child_muzzle',
      mount: 'muzzle' as const,
      position: [0, 0, 0.4] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    };
    const childAttachmentMeta = {
      id: 'fixture_nested_slot_att',
      kind: 'muzzle-device' as const,
      mount: 'muzzle' as const,
      mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
      properties: {},
    };
    const built = buildRegistry([
      baseSupport,
      {
        source: 'fixture-nested-slot-attachment.json',
        data: {
          sounds,
          models: [
            {
              ...baseAttachAtomModel,
              id: 'fixture_nested_att_model',
              gun: { attachment: childAttachmentMeta, attachmentSlots: [childSlot] },
            },
            {
              ...baseGunAtomModel,
              id: 'fixture_nested_gun_model',
              collision: baseAttachAtomModel.collision,
              gun: {
                ...baseGunModel.gun!,
                attachmentSlots: [parentSlot],
                attachments: [{ ...childAttachmentMeta, node: templateAttachment.node, mountedAt: parentSlot.id }],
                compatibility: undefined,
                compatibilityPairs: undefined,
              },
            },
          ],
          items: [
            {
              id: 'fixture_nested_att_item',
              name: 'Nested att',
              category: 'misc',
              weight: 30,
              size: [1, 1],
              model: 'fixture_nested_att_model',
              workInProgress: false,
            },
            {
              id: 'fixture_nested_gun_item',
              name: 'Nested gun',
              category: 'weapon',
              weight: 1000,
              size: firearmDonor.size,
              firearm: firearmDonor.firearm,
              model: 'fixture_nested_gun_model',
              workInProgress: false,
            },
          ],
        },
      },
    ]);
    expect(built.issues).toEqual([]);
    const created = new ItemFactory().create(built.registry, 'fixture_nested_gun_item');
    expect(created.slots?.[parentSlot.id]?.type).toBe('fixture_nested_att_item');
    expect(created.slots?.[parentSlot.id]?.slots).toEqual({});
    const restored = restoreItem(built.registry, snapshotItem(created));
    expect(restored.slots?.[parentSlot.id]?.type).toBe('fixture_nested_att_item');
    expect(restored.slots?.[parentSlot.id]?.slots).toEqual({});
  });
});
