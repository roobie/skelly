import type { FurnitureDef, GunModelDef, ItemDef, Registry } from '@skelly/engine/content';
import { footprintFitsRail, railFootprint } from '@skelly/engine/internal/core/firearmFitting.ts';
import { ModelSchema } from '@skelly/engine/internal/core/schema.ts';
import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import {
  attachmentWorkSkill,
  FirearmAttachmentHandling,
} from '@skelly/engine/internal/game/firearmAttachmentHandling.ts';
import { defOf, HandlingQueue, Inventory, type Item, SLING_SLOT } from '@skelly/engine/inventory';
import { opticViewSettings } from '@skelly/engine/pose';
import { bindReach, Character, type HandedCharacter } from '@skelly/engine/sim';
import { safeParse } from 'valibot';
import { describe, expect, it, vi } from 'vitest';
import { baseRegistry as loadBaseRegistry } from './baseRegistry.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { FIXTURE_MATERIAL, fixtureBreach } from './economyFixtures.ts';
import { firearmCertifying } from './firearmAttachmentFixture.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';

type Pair = NonNullable<GunModelDef['compatibilityPairs']>[number];
type Choice = Pair[number];

const baseRegistry = loadBaseRegistry();

/** The fitting rules are exercised against foregrip rails beside a default attachment, so the gun carries both. */
const makeFixture = (
  character?: HandedCharacter,
  prepareRegistry?: (registry: Registry) => void,
  firearmType = firearmCertifying(baseRegistry, 'foregrip', { defaults: true }),
) => {
  const registry: Registry = {
    ...baseRegistry,
    furniture: new Map(baseRegistry.furniture),
    items: new Map(baseRegistry.items),
    models: new Map(baseRegistry.models),
  };
  prepareRegistry?.(registry);
  const modelId = defOf(registry, firearmType).model!;
  const entry = registry.models.get(modelId)!;
  const model = entry.gun!;
  const attachmentType = [...registry.items.values()].find((candidate) => {
    const attachmentModel = candidate.model === undefined ? undefined : registry.models.get(candidate.model);
    return attachmentModel?.gun?.attachment?.kind === 'foregrip';
  })!.id;
  const inventory = new Inventory(registry, undefined, undefined, character);
  const firearm = inventory.create(firearmType);
  const foregrip = inventory.create(attachmentType);
  const withModel = (change: (model: GunModelDef) => GunModelDef): void => {
    registry.models.set(modelId, { ...entry, gun: change(model) });
  };
  return { registry, model, modelId, inventory, firearm, foregrip, withModel };
};

/** The first two bottom-rail slots the export certifies for the foregrip, so a multi-notch span stays on the rail. */
const bottomRailSlots = (model: GunModelDef): string[] =>
  (model.attachmentSlots ?? [])
    .filter((slot) => slot.mount === 'rail-bottom' && model.compatibility?.[slot.id]?.includes('foregrip'))
    .map((slot) => slot.id)
    .slice(0, 2);

const pair = (a: Choice, b: Choice): Pair => [b, a];

const CANDIDATE_CABINET = 'test_attachment_candidate_cabinet';

const makeCandidateFixture = (attachmentCount: number, includeOutOfReach = false) => {
  const fixture = makeFixture(undefined, (registry) => {
    const cabinet: FurnitureDef = {
      id: CANDIDATE_CABINET,
      name: 'Test attachment cabinet',
      size: [1, 1, 1],
      color: '#444444',
      container: {
        pockets: [{ grid: [attachmentCount * 4 + 8, 4], handlingSimSeconds: simSeconds(0) }],
        wideReason: 'Test-owned grid for candidate discovery',
      },
      breach: fixtureBreach(),
      material: FIXTURE_MATERIAL,
    };
    registry.furniture.set(cabinet.id, cabinet);
  });
  const slot = bottomRailSlots(fixture.model)[0]!;
  const defaultSlot = fixture.model.attachments![0]!.mountedAt;
  fixture.withModel((model) => ({
    ...model,
    compatibility: { ...model.compatibility, [slot]: ['foregrip'] },
    compatibilityPairs: [pair([slot, 'foregrip'], [defaultSlot, fixture.model.attachments![0]!.id])],
  }));
  const queue = new HandlingQueue(fixture.inventory);
  const handling = new FirearmAttachmentHandling(fixture.inventory, queue, () => [0, 0, 0]);
  if (!fixture.inventory.add(fixture.firearm, { kind: 'hand', side: 'right' })) {
    throw new Error('Fixture firearm could not be held');
  }
  const nearby = fixture.inventory.furnish({
    type: CANDIDATE_CABINET,
    pos: [0, 0, 0],
    size: [1, 1, 1],
    facing: 'n',
  });
  const remote = includeOutOfReach
    ? fixture.inventory.furnish({ type: CANDIDATE_CABINET, pos: [20, 0, 0], size: [1, 1, 1], facing: 'n' })
    : undefined;
  if (!nearby || (includeOutOfReach && !remote)) {
    throw new Error('Fixture cabinets could not be placed');
  }
  fixture.inventory.entities.markSearched(nearby);
  if (remote) {
    fixture.inventory.entities.markSearched(remote);
  }
  let playerPosition: [number, number, number] = [0, 0, 0];
  bindReach({
    chestHeightMetres: FIXTURE_CHEST_METRES,
    inventory: fixture.inventory,
    get position() {
      return playerPosition;
    },
    blockSize: 1,
    clock: BASE_CLOCK,
  });
  const attachments = [
    fixture.foregrip,
    ...Array.from({ length: attachmentCount - 1 }, () => fixture.inventory.create(fixture.foregrip.type)),
  ];
  for (const attachment of attachments) {
    if (!fixture.inventory.add(attachment, { kind: 'furniture', entity: nearby, pocket: 0 })) {
      throw new Error('A fixture attachment could not be placed in the nearby cabinet');
    }
  }
  const sling = fixture.inventory.create('weapon_sling');
  if (!fixture.inventory.add(sling, { kind: 'furniture', entity: nearby, pocket: 0 })) {
    throw new Error('Fixture sling could not be placed in the nearby cabinet');
  }
  let remoteAttachment: Item | undefined;
  let remoteSling: Item | undefined;
  if (remote) {
    playerPosition = [20, 0, 0];
    remoteAttachment = fixture.inventory.create(fixture.foregrip.type);
    remoteSling = fixture.inventory.create('weapon_sling');
    if (
      !(
        fixture.inventory.add(remoteAttachment, { kind: 'furniture', entity: remote, pocket: 0 }) &&
        fixture.inventory.add(remoteSling, { kind: 'furniture', entity: remote, pocket: 0 })
      )
    ) {
      throw new Error('Out-of-reach fixture items could not be placed');
    }
    playerPosition = [0, 0, 0];
  }
  return { ...fixture, slot, handling, attachments, sling, remoteAttachment, remoteSling };
};

/** A firearm in hand or on the ground with a certified free bottom-rail slot, and a foregrip on the ground. */
const handlingFixture = (location: 'hand' | 'pile', character?: HandedCharacter) => {
  const fixture = makeFixture(character);
  const slot = bottomRailSlots(fixture.model)[0]!;
  const defaultSlot = fixture.model.attachments![0]!.mountedAt;
  fixture.withModel((model) => ({
    ...model,
    compatibility: { ...model.compatibility, [slot]: ['foregrip'] },
    compatibilityPairs: [pair([slot, 'foregrip'], [defaultSlot, fixture.model.attachments![0]!.id])],
  }));
  const queue = new HandlingQueue(fixture.inventory);
  const handling = new FirearmAttachmentHandling(fixture.inventory, queue, () => [0, 0, 0]);
  const firearmTarget =
    location === 'hand'
      ? { kind: 'hand' as const, side: 'right' as const }
      : { kind: 'pile' as const, pos: [0, 0, 0] as [number, number, number] };
  if (
    !(
      fixture.inventory.add(fixture.firearm, firearmTarget) &&
      fixture.inventory.add(fixture.foregrip, { kind: 'pile', pos: [0, 0, 0] })
    )
  ) {
    throw new Error('Fixture items could not be placed for handling');
  }
  return { ...fixture, slot, queue, handling };
};
const SINGLE_FIT_DENIED = /does not certify foregrip/;
const PAIR_FIT_DENIED = /combined attachment fit/;
const NOTCH_FIT_DENIED = /does not fit the exported notches/;
const OVERLAP_DENIED = /footprints overlap/;

const fitAttachmentInFixture = (inventory: Inventory, firearm: Item, slot: string, attachment: Item): void => {
  inventory.fitSlot(firearm, slot, attachment);
};

const baseOpticFitsFirearm = (opticDefinition: ItemDef, firearmDefinition: ItemDef): boolean => {
  const inventory = new Inventory(baseRegistry);
  const firearm = inventory.create(firearmDefinition.id);
  const optic = inventory.create(opticDefinition.id);
  const firearmModel = baseRegistry.models.get(firearmDefinition.model!);
  for (const slot of firearmModel?.gun?.attachmentSlots ?? []) {
    if (firearm.slots?.[slot.id]) {
      inventory.fitSlot(firearm, slot.id, undefined);
    }
  }
  const pile = { kind: 'pile' as const, pos: [0, 0, 0] as [number, number, number] };
  if (!(inventory.add(firearm, pile) && inventory.add(optic, pile))) {
    throw new Error('Base firearm and optic could not be placed for fitting');
  }
  const handling = new FirearmAttachmentHandling(inventory, new HandlingQueue(inventory), () => [0, 0, 0]);
  return (firearmModel?.gun?.attachmentSlots ?? []).some(
    (slot) => slot.mount === 'rail-top' && handling.fitReason(firearm, slot.id, optic) === undefined,
  );
};

describe('certified firearm fitting', () => {
  it('denies a dynamic fit without its per-slot certificate', () => {
    const fixture = makeFixture();
    const slot = bottomRailSlots(fixture.model)[0]!;
    fixture.withModel((model) => ({ ...model, compatibility: { ...model.compatibility, [slot]: [] } }));

    expect(() => fitAttachmentInFixture(fixture.inventory, fixture.firearm, slot, fixture.foregrip)).toThrow(
      SINGLE_FIT_DENIED,
    );
  });

  it('requires a pair certificate when fitting beside an installed default', () => {
    const fixture = makeFixture();
    const slot = bottomRailSlots(fixture.model)[0]!;
    fixture.withModel((model) => ({
      ...model,
      compatibility: { ...model.compatibility, [slot]: ['foregrip'] },
      compatibilityPairs: [],
    }));

    expect(() => fitAttachmentInFixture(fixture.inventory, fixture.firearm, slot, fixture.foregrip)).toThrow(
      PAIR_FIT_DENIED,
    );
  });

  it('rejects footprints that leave the exported rail notches', () => {
    const fixture = makeFixture();
    const [slot, omitted] = bottomRailSlots(fixture.model);
    const gripModelId = defOf(fixture.registry, fixture.foregrip.type).model!;
    const gripModel = fixture.registry.models.get(gripModelId)!;
    fixture.registry.models.set(gripModelId, {
      ...gripModel,
      gun: {
        ...gripModel.gun,
        attachment: {
          ...gripModel.gun!.attachment!,
          properties: { ...gripModel.gun!.attachment!.properties, railSpanNotches: { minOffset: 0, maxOffset: 1 } },
        },
      },
    });
    fixture.withModel((model) => ({
      ...model,
      attachmentSlots: model.attachmentSlots!.filter(({ id }) => id !== omitted),
      compatibility: { ...model.compatibility, [slot!]: ['foregrip'] },
    }));

    expect(() => fitAttachmentInFixture(fixture.inventory, fixture.firearm, slot!, fixture.foregrip)).toThrow(
      NOTCH_FIT_DENIED,
    );
  });

  it('fits and removes by handling when the firearm is held or on the ground', () => {
    for (const location of ['hand', 'pile'] as const) {
      const { slot, queue, handling, ...fixture } = handlingFixture(location);

      expect(handling.fit(fixture.firearm.uid, slot, fixture.foregrip.uid)).toBeUndefined();
      expect(fixture.firearm.slots?.[slot]).toBeUndefined();
      queue.tick(1);
      expect(fixture.firearm.slots?.[slot]).toBe(fixture.foregrip);

      expect(handling.remove(fixture.firearm.uid, slot)).toBeUndefined();
      queue.tick(1);
      expect(fixture.firearm.slots?.[slot]).toBeUndefined();
      expect(fixture.inventory.locate(fixture.foregrip)?.kind).toBe('pile');
    }
  });

  it('fits a sling to a long gun by handling and keeps it fitted while the gun is slung', () => {
    const inventory = new Inventory(baseRegistry);
    const queue = new HandlingQueue(inventory);
    const handling = new FirearmAttachmentHandling(inventory, queue, () => [0, 0, 0]);
    const shotgun = inventory.create('pump_shotgun');
    const sling = inventory.create('weapon_sling');
    inventory.add(shotgun, { kind: 'hand', side: 'right' });
    inventory.add(sling, { kind: 'pile', pos: [0, 0, 0] });

    expect(handling.fit(shotgun.uid, SLING_SLOT, sling.uid)).toBeUndefined();
    queue.tick(10);
    expect(shotgun.slots?.[SLING_SLOT]).toBe(sling);
    expect(inventory.move(shotgun, { kind: 'worn' }).ok).toBe(true);
    expect(handling.remove(shotgun.uid, SLING_SLOT)).toBeDefined();
    expect(shotgun.slots?.[SLING_SLOT]).toBe(sling);

    inventory.move(shotgun, { kind: 'hand', side: 'right' });
    expect(handling.remove(shotgun.uid, SLING_SLOT)).toBeUndefined();
    queue.tick(10);
    expect(shotgun.slots?.[SLING_SLOT]).toBeUndefined();
  });

  it('visits inventory entries linearly when listing many attachment candidates', () => {
    const visits = (attachmentCount: number): number => {
      const fixture = makeCandidateFixture(attachmentCount);
      const originalItems = fixture.inventory.items.bind(fixture.inventory);
      let entryVisits = 0;
      const iterator = vi.spyOn(fixture.inventory, 'items').mockImplementation(function* () {
        for (const entry of originalItems()) {
          entryVisits += 1;
          yield entry;
        }
      });
      try {
        expect(fixture.handling.candidates(fixture.firearm.uid, fixture.slot)).toHaveLength(attachmentCount);
      } finally {
        iterator.mockRestore();
      }
      return entryVisits;
    };

    const small = visits(16);
    const medium = visits(32);
    const large = visits(64);
    expect(medium).toBeLessThanOrEqual(small * 2.2);
    expect(large).toBeLessThanOrEqual(medium * 2.2);
  });

  it('offers attachments in corpse garment pockets but requires looting a worn attachment before fitting', () => {
    const fixture = makeCandidateFixture(1);
    const garmentId = 'fixture_wearable_attachment';
    fixture.registry.items.set(garmentId, {
      ...defOf(fixture.registry, fixture.foregrip.type),
      id: garmentId,
      wearable: defOf(fixture.registry, 'jacket').wearable,
      container: { pockets: [{ grid: [40, 4], handlingSimSeconds: simSeconds(0) }] },
    });
    const body = [...fixture.registry.furniture.values()].find((definition) => definition.corpse)!;
    const corpse = {
      ...body,
      id: 'fixture_attachment_corpse',
      corpse: { figure: body.corpse!.figure, worn: [garmentId] },
    };
    fixture.registry.furniture.set(corpse.id, corpse);
    fixture.inventory.furnish({ type: corpse.id, pos: [0, 0, 1], size: corpse.size, facing: 'n' }, [
      { type: fixture.foregrip.type, count: 1, condition: 1 },
    ]);
    const deadBody = [...fixture.inventory.deadBodies.values()].find(
      (record) => 'type' in record.look && record.look.type === corpse.id,
    )!;
    fixture.inventory.markDeadBodySearched(deadBody.id);
    const garment = Object.values(deadBody.worn)[0]!;
    const attachment = garment.pockets![0]![0]!.item;

    const candidates = fixture.handling.candidates(fixture.firearm.uid, fixture.slot);
    expect(candidates).toContain(attachment);
    expect(candidates).not.toContain(garment);
    expect(fixture.inventory.move(garment, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
    expect(fixture.handling.candidates(fixture.firearm.uid, fixture.slot)).toContain(garment);
  });

  it('returns native reachable attachments and slings but excludes out-of-reach candidates', () => {
    const fixture = makeCandidateFixture(2, true);
    expect(fixture.remoteAttachment).toBeDefined();
    expect(fixture.remoteSling).toBeDefined();

    expect(
      fixture.handling
        .candidates(fixture.firearm.uid, fixture.slot)
        .map(({ uid }) => uid)
        .sort((a, b) => a - b),
    ).toEqual(fixture.attachments.map(({ uid }) => uid).sort((a, b) => a - b));
    expect(fixture.handling.candidates(fixture.firearm.uid, SLING_SLOT).map(({ uid }) => uid)).toEqual([
      fixture.sling.uid,
    ]);
  });

  it('times attachment fitting and removal by Firearms Combat, not Inventory Management', () => {
    const durations = (firearmsCombat: number, inventoryManagement: number) => {
      const character = new Character(baseRegistry);
      character.skills.firearms_combat = firearmsCombat;
      character.skills.inventory_management = inventoryManagement;
      const { firearm, foregrip, slot, queue, handling } = handlingFixture('hand', character);
      const fitRefusal = handling.fit(firearm.uid, slot, foregrip.uid);
      if (fitRefusal) {
        throw new Error(fitRefusal);
      }
      const fit = queue.jobs[0]!.duration;
      queue.tick(fit);
      const removeRefusal = handling.remove(firearm.uid, slot);
      if (removeRefusal) {
        throw new Error(removeRefusal);
      }
      return { fit, remove: queue.jobs[0]!.duration };
    };
    const untrained = durations(0, 0);
    const trained = durations(10, 0);

    expect(trained.fit).toBeLessThan(untrained.fit);
    expect(trained.remove).toBeLessThan(untrained.remove);
    expect(durations(0, 10)).toEqual(untrained);
  });

  it('refuses a suppressor fit below its authored fit skill level but removes one at no skill', () => {
    const character = new Character(baseRegistry);
    const fixture = makeFixture(
      character,
      undefined,
      firearmCertifying(baseRegistry, 'suppressor', { defaults: false }),
    );
    const suppressorType = [...fixture.registry.items.values()].find((item) => {
      const model = item.model === undefined ? undefined : fixture.registry.models.get(item.model);
      return model?.gun?.attachment?.kind === 'suppressor';
    })?.id;
    if (!suppressorType) {
      throw new Error('Fixture registry needs a suppressor');
    }
    const effects = defOf(fixture.registry, suppressorType).firearmAttachmentEffects;
    if (effects?.kind !== 'suppressor') {
      throw new Error('Fixture suppressor needs suppressor attachment effects');
    }
    expect(effects.fitSkillLevel).toBeGreaterThan(0);
    const skill = attachmentWorkSkill(fixture.registry);
    character.skills[skill] = effects.fitSkillLevel - 1;
    const suppressor = fixture.inventory.create(suppressorType);
    const suppressorId = fixture.registry.models.get(defOf(fixture.registry, suppressor.type).model!)!.gun!.attachment!
      .id;
    const slot = fixture.model.attachmentSlots?.find(
      ({ id }) => fixture.model.compatibility?.[id]?.includes(suppressorId) && !fixture.firearm.slots?.[id],
    )?.id;
    if (!slot) {
      throw new Error('Fixture rifle needs a free suppressor mount');
    }
    const queue = new HandlingQueue(fixture.inventory);
    const handling = new FirearmAttachmentHandling(fixture.inventory, queue, () => [0, 0, 0]);
    if (
      !(
        fixture.inventory.add(fixture.firearm, { kind: 'hand', side: 'right' }) &&
        fixture.inventory.add(suppressor, { kind: 'pile', pos: [0, 0, 0] })
      )
    ) {
      throw new Error('Fixture suppressor could not be placed');
    }

    expect(handling.fit(fixture.firearm.uid, slot, suppressor.uid)).toBe(effects.fitRefusal);
    expect(queue.jobs).toHaveLength(0);

    character.skills[skill] = effects.fitSkillLevel;
    expect(handling.fit(fixture.firearm.uid, slot, suppressor.uid)).toBeUndefined();
    queue.tick(10);
    expect(fixture.firearm.slots?.[slot]).toBe(suppressor);

    character.skills[skill] = 0;
    expect(handling.remove(fixture.firearm.uid, slot)).toBeUndefined();
    queue.tick(10);
    expect(fixture.firearm.slots?.[slot]).toBeUndefined();
  });

  it('keeps an optic with an unavailable view out of fitting with its own refusal', () => {
    const fixture = makeFixture(undefined, undefined, firearmCertifying(baseRegistry, 'optic'));
    const slotFor = (attachmentId: string | undefined) =>
      fixture.model.attachmentSlots!.find(
        ({ id }) => attachmentId !== undefined && fixture.model.compatibility?.[id]?.includes(attachmentId),
      );
    const attachmentOf = (item: ItemDef) =>
      item.model === undefined ? undefined : fixture.registry.models.get(item.model)?.gun?.attachment;
    const viewable = [...fixture.registry.items.values()].find((item) => {
      const attachment = attachmentOf(item);
      return attachment?.kind === 'optic' && item.opticView === undefined && slotFor(attachment.id) !== undefined;
    });
    if (!viewable) {
      throw new Error('Fixture firearm needs a compatible optic with a view');
    }
    // The test owns the mark, so it does not depend on shipped content carrying one.
    fixture.registry.items.set(viewable.id, { ...viewable, opticView: 'unavailable' });
    const firearmSlot = slotFor(attachmentOf(viewable)!.id)!;
    if (fixture.firearm.slots?.[firearmSlot.id]) {
      fixture.inventory.fitSlot(fixture.firearm, firearmSlot.id, undefined);
    }
    const marked = fixture.inventory.create(viewable.id);
    const queue = new HandlingQueue(fixture.inventory);
    const handling = new FirearmAttachmentHandling(fixture.inventory, queue, () => [0, 0, 0]);
    if (
      !(
        fixture.inventory.add(fixture.firearm, { kind: 'hand', side: 'right' }) &&
        fixture.inventory.add(marked, { kind: 'pile', pos: [0, 0, 0] })
      )
    ) {
      throw new Error('Fixture items could not be placed for optic handling');
    }

    expect(handling.candidates(fixture.firearm.uid, firearmSlot.id)).not.toContain(marked);
    expect(handling.fit(fixture.firearm.uid, firearmSlot.id, marked.uid)).toBe(
      fixture.registry.ui.get('core')!.actionText.attachments.viewUnavailable,
    );
    expect(queue.jobs).toHaveLength(0);
  });

  it('lets every base optic with a supported view fit at least one base firearm', () => {
    const firearms = [...baseRegistry.items.values()].filter((item) => item.firearm && item.model);
    const optics = [...baseRegistry.items.values()].filter((item) => {
      const model = item.model === undefined ? undefined : baseRegistry.models.get(item.model);
      return model?.gun?.attachment?.kind === 'optic' && opticViewSettings(item, model) !== undefined;
    });
    if (!(firearms.length > 0 && optics.length > 0)) {
      throw new Error('Base content needs firearms and optics');
    }

    for (const optic of optics) {
      expect(
        firearms.some((firearm) => baseOpticFitsFirearm(optic, firearm)),
        optic.id,
      ).toBe(true);
    }
  });

  it('rejects two fitted rail footprints that overlap', () => {
    const fixture = makeFixture();
    const [firstSlot, secondSlot] = bottomRailSlots(fixture.model);
    const gripModelId = defOf(fixture.registry, fixture.foregrip.type).model!;
    const gripModel = fixture.registry.models.get(gripModelId)!;
    fixture.registry.models.set(gripModelId, {
      ...gripModel,
      gun: {
        ...gripModel.gun,
        attachment: {
          ...gripModel.gun!.attachment!,
          properties: { ...gripModel.gun!.attachment!.properties, railSpanNotches: { minOffset: 0, maxOffset: 1 } },
        },
      },
    });
    const second = fixture.inventory.create(fixture.foregrip.type);
    fixture.withModel((model) => ({
      ...model,
      compatibility: { ...model.compatibility, [firstSlot!]: ['foregrip'], [secondSlot!]: ['foregrip'] },
      compatibilityPairs: [
        pair([firstSlot!, 'foregrip'], [secondSlot!, 'foregrip']),
        pair([fixture.model.attachments![0]!.mountedAt, fixture.model.attachments![0]!.id], [firstSlot!, 'foregrip']),
        pair([fixture.model.attachments![0]!.mountedAt, fixture.model.attachments![0]!.id], [secondSlot!, 'foregrip']),
      ],
    }));
    fitAttachmentInFixture(fixture.inventory, fixture.firearm, firstSlot!, fixture.foregrip);

    expect(() => fitAttachmentInFixture(fixture.inventory, fixture.firearm, secondSlot!, second)).toThrow(
      OVERLAP_DENIED,
    );
  });

  it('rejects unsafe rail notch indices and huge spans in schema admission and footprintFitsRail without looping', () => {
    const fixture = makeFixture();
    const gunModel = fixture.registry.models.get(fixture.modelId)!;
    const railSlot = gunModel.gun!.attachmentSlots!.find((slot) => slot.railId && slot.notchIndex !== undefined)!;
    const gripModel = fixture.registry.models.get(defOf(fixture.registry, fixture.foregrip.type).model!)!;

    // 2^53 is an IEEE-754 integer whose +1 increment does not advance; schema and runtime must both reject it.
    const unsafeNotch = Number.MAX_SAFE_INTEGER + 1;
    expect(
      safeParse(ModelSchema, {
        ...gunModel,
        gun: {
          ...gunModel.gun!,
          attachmentSlots: gunModel.gun!.attachmentSlots!.map((slot) =>
            slot.id === railSlot.id ? { ...slot, notchIndex: unsafeNotch } : slot,
          ),
        },
      }).success,
    ).toBe(false);

    const unsafeSpanParse = safeParse(ModelSchema, {
      ...gripModel,
      gun: {
        ...gripModel.gun!,
        attachment: {
          ...gripModel.gun!.attachment!,
          properties: {
            ...gripModel.gun!.attachment!.properties,
            railSpanNotches: { minOffset: -unsafeNotch, maxOffset: 0 },
          },
        },
      },
    });
    expect(unsafeSpanParse.success).toBe(false);

    const overflowSpanParse = safeParse(ModelSchema, {
      ...gripModel,
      gun: {
        ...gripModel.gun!,
        attachment: {
          ...gripModel.gun!.attachment!,
          properties: {
            ...gripModel.gun!.attachment!.properties,
            railSpanNotches: { minOffset: -Number.MAX_SAFE_INTEGER, maxOffset: 10 },
          },
        },
      },
    });
    expect(overflowSpanParse.success).toBe(false);
    if (!overflowSpanParse.success) {
      expect(overflowSpanParse.issues.map((issue) => issue.message)).toContain(
        'notch offset span must be a safe whole number',
      );
    }

    // Runtime rail fitting rejects unsafe endpoints and huge spans in O(1) without looping, while admitting valid MAX_SAFE_INTEGER notches.
    const maxSafeModel = {
      ...gunModel,
      gun: {
        ...gunModel.gun!,
        attachmentSlots: [
          ...gunModel.gun!.attachmentSlots!,
          {
            ...railSlot,
            id: 'fixture_max_safe_slot',
            railId: 'fixture_safe_rail',
            notchIndex: Number.MAX_SAFE_INTEGER,
          },
        ],
      },
    };
    expect(footprintFitsRail(maxSafeModel, { railId: 'fixture_safe_rail', min: unsafeNotch, max: unsafeNotch })).toBe(
      false,
    );
    expect(
      footprintFitsRail(maxSafeModel, {
        railId: 'fixture_safe_rail',
        min: Number.MAX_SAFE_INTEGER,
        max: Number.MAX_SAFE_INTEGER + 2,
      }),
    ).toBe(false);
    expect(footprintFitsRail(maxSafeModel, { railId: 'fixture_safe_rail', min: 0, max: 1_000_000_000 })).toBe(false);
    expect(
      footprintFitsRail(maxSafeModel, {
        railId: 'fixture_safe_rail',
        min: Number.MAX_SAFE_INTEGER,
        max: Number.MAX_SAFE_INTEGER,
      }),
    ).toBe(true);

    const overflowGripModelId = defOf(fixture.registry, fixture.foregrip.type).model!;
    fixture.registry.models.set(overflowGripModelId, {
      ...gripModel,
      gun: {
        ...gripModel.gun!,
        attachment: {
          ...gripModel.gun!.attachment!,
          properties: {
            ...gripModel.gun!.attachment!.properties,
            railSpanNotches: { minOffset: 0, maxOffset: 1 },
          },
        },
      },
    });
    expect(railFootprint(fixture.registry, maxSafeModel, 'fixture_max_safe_slot', fixture.foregrip)).toBeUndefined();
  });
});
