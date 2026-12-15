import type { Registry } from '@skelly/engine/content';
import {
  firearmAttachmentResponse,
  muzzleLoad,
  wearFirearmAttachments,
} from '@skelly/engine/internal/core/firearmAttachments.ts';
import { slotsReason } from '@skelly/engine/internal/core/magazine.ts';
import { FirearmMechanics } from '@skelly/engine/internal/game/firearmHandling.ts';
import { defOf, HandlingQueue, Inventory, weightOf } from '@skelly/engine/inventory';
import { describe, expect, it } from 'vitest';
import { baseRegistry as loadBaseRegistry } from './baseRegistry.ts';
import { firearmCertifyingItem, firearmWithDefaults, withDefaultAttachment } from './firearmAttachmentFixture.ts';

const baseRegistry = loadBaseRegistry();
const freshRegistry = () => ({
  ...baseRegistry,
  items: new Map(baseRegistry.items),
  models: new Map(baseRegistry.models),
});

const DEFAULTED_RIFLE = firearmWithDefaults(baseRegistry).id;

const exportedDefault = (registry: Registry) => {
  const firearmModel = registry.models.get(defOf(registry, DEFAULTED_RIFLE).model!)!;
  const [attachment] = firearmModel.gun?.attachments ?? [];
  if (!attachment) {
    throw new Error('Fixture firearm has no exported default attachment');
  }
  const item = [...registry.items.values()].find((candidate) => {
    const model = candidate.model === undefined ? undefined : registry.models.get(candidate.model);
    return model?.gun?.attachment?.id === attachment.id;
  });
  if (!(item?.model && item.weight !== undefined && registry.models.get(item.model)?.gun?.attachment)) {
    throw new Error('Fixture attachment has no registered standalone model');
  }
  return { attachment, item: { ...item, weight: item.weight }, modelId: item.model };
};

const fixture = (massKg = 0.4) => {
  const registry = freshRegistry();
  const exported = exportedDefault(registry);
  const item = { ...exported.item, weight: massKg * 1000 };
  registry.items.set(item.id, item);
  const inventory = new Inventory(registry);
  return { registry, inventory, rifle: inventory.create(DEFAULTED_RIFLE), ...exported, item };
};

/** The attachment fitted as a default, by default on a gun that certifies it and ships with none of its own. */
const attachmentFixture = (
  itemType: string,
  firearmType = firearmCertifyingItem(baseRegistry, itemType, { defaults: false }),
) => {
  const fitted = withDefaultAttachment(baseRegistry, firearmType, itemType);
  const inventory = new Inventory(fitted.registry);
  const rifle = inventory.create(firearmType);
  if (slotsReason(fitted.registry, rifle.type, rifle.slots)) {
    throw new Error('Factory-created fitted attachment is not accepted by slotsReason');
  }
  if (!inventory.add(rifle, { kind: 'hand', side: 'right' })) {
    throw new Error('Could not hold the fixture rifle');
  }
  return { ...fitted, inventory, rifle };
};

describe('muzzle load', () => {
  it('increases with attachment mass and mount distance from the grip', () => {
    const near = fixture();
    const nearLoad = muzzleLoad(near.registry, near.rifle)!;

    const heavy = fixture();
    heavy.registry.items.set(heavy.item.id, { ...heavy.item, weight: heavy.item.weight * 2 });
    const heavyLoad = muzzleLoad(heavy.registry, heavy.rifle)!;

    const farther = fixture();
    const rifleModelId = defOf(farther.registry, farther.rifle.type).model!;
    const rifleModel = farther.registry.models.get(rifleModelId)!;
    farther.registry.models.set(rifleModelId, {
      ...rifleModel,
      gun: {
        ...rifleModel.gun,
        attachmentSlots: rifleModel.gun!.attachmentSlots!.map((slot) =>
          slot.id === farther.attachment.mountedAt
            ? {
                ...slot,
                position: [slot.position[0] + 1, slot.position[1], slot.position[2]] as [number, number, number],
              }
            : slot,
        ),
      },
    });
    const fartherLoad = muzzleLoad(farther.registry, farther.rifle)!;

    expect(heavyLoad).toBeGreaterThan(nearLoad);
    expect(fartherLoad).toBeGreaterThan(nearLoad);
  });

  it('increases sway and raise time while reducing recovery and ready movement', () => {
    const lightFixture = fixture(0.01);
    const loadedFixture = fixture();
    expect(lightFixture.inventory.add(lightFixture.rifle, { kind: 'hand', side: 'right' })).toBe(true);
    expect(loadedFixture.inventory.add(loadedFixture.rifle, { kind: 'hand', side: 'right' })).toBe(true);
    const mechanicsFor = (inventory: Inventory) =>
      new FirearmMechanics(inventory, new HandlingQueue(inventory), {
        blockSize: 1,
        pose: () => undefined,
        onEjection: () => undefined,
      });
    const lightMechanics = mechanicsFor(lightFixture.inventory);
    const loadedMechanics = mechanicsFor(loadedFixture.inventory);
    const lighter = lightMechanics.skillZeroHandlingFor(lightFixture.rifle.uid);
    const lighterStance = lightMechanics.stanceEffectsFor(lightFixture.rifle.uid);
    expect(muzzleLoad(loadedFixture.registry, loadedFixture.rifle)).toBeGreaterThan(0);
    const loaded = loadedMechanics.skillZeroHandlingFor(loadedFixture.rifle.uid);
    const loadedStance = loadedMechanics.stanceEffectsFor(loadedFixture.rifle.uid);

    expect(loaded.singleShot.variance).toBeGreaterThan(lighter.singleShot.variance);
    expect(loaded.singleShot.recoilRecoveryScale).toBeLessThan(lighter.singleShot.recoilRecoveryScale);
    expect(loadedStance.raiseDurationSimSeconds).toBeGreaterThan(lighterStance.raiseDurationSimSeconds);
    expect(loadedStance.readyMovementFactor).toBeLessThan(lighterStance.readyMovementFactor);
  });

  it('wears a suppressor through the inventory so its version moves', () => {
    const { inventory, rifle } = attachmentFixture('real_suppressor');
    const before = inventory.version;
    wearFirearmAttachments(inventory, rifle);
    expect(inventory.version).toBeGreaterThan(before);
  });

  it('gives an improvised suppressor less recoil and noise reduction and faster wear', () => {
    const realFixture = attachmentFixture('real_suppressor');
    const real = realFixture.rifle.slots?.[realFixture.fitted.mountedAt];
    if (!real) {
      throw new Error('Factory-created suppressor default is missing');
    }
    const realResponse = firearmAttachmentResponse(realFixture.registry, realFixture.rifle);
    wearFirearmAttachments(realFixture.inventory, realFixture.rifle);
    const realWear = 1 - real.condition;
    const wornRealResponse = firearmAttachmentResponse(realFixture.registry, realFixture.rifle);

    const improvisedFixture = attachmentFixture('improvised_suppressor');
    const improvised = improvisedFixture.rifle.slots?.[improvisedFixture.fitted.mountedAt];
    if (!improvised) {
      throw new Error('Factory-created suppressor default is missing');
    }
    const improvisedResponse = firearmAttachmentResponse(improvisedFixture.registry, improvisedFixture.rifle);
    wearFirearmAttachments(improvisedFixture.inventory, improvisedFixture.rifle);

    expect(improvisedResponse.recoilScale).toBeGreaterThan(realResponse.recoilScale);
    expect(improvisedResponse.noiseFactor).toBeGreaterThan(realResponse.noiseFactor);
    expect(wornRealResponse.noiseFactor).toBeGreaterThan(realResponse.noiseFactor);
    expect(wornRealResponse.recoilScale).toBeGreaterThan(realResponse.recoilScale);
    expect(1 - improvised.condition).toBeGreaterThan(realWear);
  });

  it('maps the foregrip to improved aim and stance response', () => {
    const fitted = attachmentFixture('foregrip', firearmCertifyingItem(baseRegistry, 'foregrip'));

    const response = firearmAttachmentResponse(fitted.registry, fitted.rifle);

    expect(response.swayScale).toBeLessThan(1);
    expect(response.recoveryScale).toBeGreaterThan(1);
    expect(response.raiseScale).toBeLessThan(1);
    expect(response.swingScale).toBeGreaterThan(1);
  });

  it('uses an attachment atom authored weight in assembled inventory', () => {
    const { registry, rifle, item } = fixture();
    const original = weightOf(registry, rifle);
    registry.items.set(item.id, { ...item, weight: item.weight * 2 });

    expect(weightOf(registry, rifle)).toBeGreaterThan(original);
  });
});
