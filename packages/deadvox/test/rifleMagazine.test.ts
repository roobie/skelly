import { RELOAD_GESTURE_MS } from '@skelly/engine/input';
import type { InventoryState } from '@skelly/engine/internal/core/inventory.ts';
import { magazineWellCalibre } from '@skelly/engine/internal/core/magazine.ts';
import {
  FirearmMechanics,
  type FirearmShotInput,
  firearmModelForType,
} from '@skelly/engine/internal/game/firearmHandling.ts';
import { MagazineHandling } from '@skelly/engine/internal/game/magazineHandling.ts';
import { type ReloadBinding, ReloadInput } from '@skelly/engine/internal/game/reloadInput.ts';
import { HandlingQueue, Inventory, type Item } from '@skelly/engine/inventory';
import type { Vec3 } from '@skelly/engine/world';
import { describe, expect, it, vi } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { chargedRifle, rifleAmmunition, settle } from './rifleFixture.ts';

const registry = baseRegistry();
const pose = {
  feet: [0, 1, 0] as Vec3,
  eye: [0, 4, 0] as Vec3,
  yaw: 0,
  pitch: 0,
  aimFrame: { yaw: 0, pitch: 0 },
  blockSize: 0.5,
  ready: true,
  sprinting: false,
};
const shot = (item: Item, simTime: number): FirearmShotInput => ({ ...pose, item, seed: 71, simTime });

const rig = (content = registry) => {
  const inventory = new Inventory(content);
  const queue = new HandlingQueue(inventory);
  let fired = 0;
  // Clearing `grounded` takes the pose away, so nothing leaving the rifle can drop at the player's feet.
  const world = { grounded: true };
  const mechanics = new FirearmMechanics(inventory, queue, {
    blockSize: pose.blockSize,
    isSolid: (_x, y, _z) => y < pose.feet[1],
    pose: () => (world.grounded ? { ...pose, feet: [...pose.feet], eye: [...pose.eye] } : undefined),
    onEjection: () => undefined,
    onCommittedShot: () => {
      fired += 1;
    },
  });
  return { inventory, queue, mechanics, world, fired: () => fired };
};

/** The empty AR in hand, and a worn bag holding one magazine loaded round by round per entry of `loads`. */
const carrying = (loads: readonly number[]) => {
  const rigged = rig();
  const { inventory, queue } = rigged;
  const { magazine: magazineType, cartridge } = rifleAmmunition(registry, 'rifle_assault');
  const magazines = new MagazineHandling(inventory, queue, { feet: () => pose.feet, reloadFactor: () => 1 });
  const bag = inventory.create('hiking_backpack');
  const pocket = { kind: 'pocket', owner: bag, pocket: 0 } as const;
  const hand = { kind: 'hand', side: 'right' } as const;
  const total = loads.reduce((sum, rounds) => sum + rounds, 0);
  const must = (ok: boolean, step: string): void => {
    if (!ok) {
      throw new Error(`Magazine fixture could not ${step}`);
    }
  };
  must(inventory.add(bag, { kind: 'worn' }) && inventory.add(inventory.create(cartridge, total), pocket), 'pack');
  const loaded = loads.map((rounds): Item => {
    const magazine = inventory.create(magazineType);
    must(inventory.add(magazine, hand), 'hold a magazine');
    for (let round = 0; round < rounds; round++) {
      must(magazines.loadNext(magazine.uid, 0) === undefined, 'load a round');
      settle(queue);
    }
    must(inventory.move(magazine, pocket).ok, 'pocket a magazine');
    return magazine;
  });
  const rifle = inventory.create('rifle_assault');
  must(inventory.add(rifle, hand), 'hold the rifle');
  return { ...rigged, cartridge, pocket, rifle, loaded, total };
};

describe('magazine-fed rifles', () => {
  it('conserves rounds across carried, loaded, chambered, dropped and fired through fire, charge and change', () => {
    const { inventory, queue, mechanics, fired, cartridge, rifle, loaded, total } = carrying([5, 3]);
    const [first, spare] = loaded;
    // Every round is a loose cartridge (carried or on the ground), in a magazine, in the chamber, or fired.
    const rounds = (): number =>
      [...inventory.items()].reduce(
        (sum, { item }) =>
          sum +
          (item.type === cartridge ? item.count : 0) +
          (item.cartridges?.length ?? 0) +
          (item.firearm?.roundType === undefined ? 0 : 1),
        fired(),
      );
    expect(rounds()).toBe(total);
    let time = 1;
    // Each step reports whether it was admitted: a shot fired, or a handling job queued without refusal.
    const change = () => mechanics.loadNext(rifle.uid, time) === undefined;
    const charge = () => mechanics.cock(rifle.uid, time) === undefined;
    const fire = () => mechanics.fire(shot(rifle, time));
    const steps: [string, () => boolean][] = [
      ['insert the fullest magazine', change],
      ['charge', charge],
      ['fire', fire],
      ['fire again', fire],
      ['charge a live round out', charge],
      ['change to the spare, now fuller', change],
      ['charge the next live round out', charge],
      ['fire from the spare', fire],
    ];
    for (const [step, act] of steps) {
      expect([step, act()]).toEqual([step, true]);
      settle(queue);
      time += 1;
      mechanics.advanceTo(time);
      expect([step, rounds()]).toEqual([step, total]);
    }
    expect(fired()).toBe(3);
    expect(rifle.slots?.magazine).toBe(spare);
    expect(inventory.locate(first!)?.kind).toBe('pocket');
  });

  it('reloads with the fullest carried magazine, even one holding fewer rounds than the fitted one', () => {
    const { inventory, queue, mechanics, rifle, loaded } = carrying([1, 2, 3]);
    const [lightest, middle, fullest] = loaded;
    expect(mechanics.loadNext(rifle.uid, 0)).toBeUndefined();
    settle(queue);
    expect(rifle.slots?.magazine).toBe(fullest);

    // The fullest carried magazine wins independently of the fitted one (`CONTROLS.md`, "Reload, rack, remove").
    expect(mechanics.loadNext(rifle.uid, 0)).toBeUndefined();
    settle(queue);
    expect(rifle.slots?.magazine).toBe(middle);
    expect([fullest, lightest].map((magazine) => inventory.locate(magazine!)?.kind)).toEqual(['pocket', 'pocket']);
  });

  it('takes a removal and an insertion each for their own part of a change, so a removal alone is quicker', () => {
    const { queue, mechanics, rifle } = carrying([1, 2]);
    const queued = (refusal: string | undefined): number => {
      expect(refusal).toBeUndefined();
      const { duration } = queue.jobs[0]!;
      settle(queue);
      return duration;
    };
    const insertion = queued(mechanics.loadNext(rifle.uid, 0));
    const change = queued(mechanics.loadNext(rifle.uid, 0));
    const removal = queued(mechanics.removeMagazine(rifle.uid, 0));
    expect(change).toBeCloseTo(removal + insertion, 9);
    expect(Math.max(removal, insertion)).toBeLessThan(change);
  });

  it('removes the fitted magazine to a pocket or else the ground, and keeps it fitted with nowhere to put it', () => {
    const { inventory, queue, mechanics, world, pocket, rifle, loaded } = carrying([3]);
    const [magazine] = loaded;
    const insert = () => {
      expect(mechanics.loadNext(rifle.uid, 0)).toBeUndefined();
      settle(queue);
      expect(rifle.slots?.magazine).toBe(magazine);
    };
    const remove = () => {
      expect(mechanics.removeMagazine(rifle.uid, 0)).toBeUndefined();
      settle(queue);
    };
    insert();
    remove();
    expect(rifle.slots?.magazine).toBeUndefined();
    expect(inventory.locate(magazine!)?.kind).toBe('pocket');

    insert();
    world.grounded = false;
    remove();
    expect(rifle.slots?.magazine).toBe(magazine);
    expect(magazine!.cartridges).toHaveLength(3);

    world.grounded = true;
    expect(inventory.move(pocket.owner, { kind: 'pile', pos: pose.feet }).ok).toBe(true);
    remove();
    expect(rifle.slots?.magazine).toBeUndefined();
    expect(inventory.locate(magazine!)?.kind).toBe('pile');
  });

  it('undoes a magazine change, keeping both magazines, when the removed one has nowhere to go', () => {
    const { inventory, queue, mechanics, world, pocket, rifle, loaded } = carrying([1, 3]);
    const [lighter, fuller] = loaded;
    // Set the fuller magazine down so the lighter one goes in, then pick it back up.
    expect(inventory.move(fuller!, { kind: 'pile', pos: pose.feet }).ok).toBe(true);
    expect(mechanics.loadNext(rifle.uid, 0)).toBeUndefined();
    settle(queue);
    expect(rifle.slots?.magazine).toBe(lighter);
    expect(inventory.move(fuller!, pocket).ok).toBe(true);
    const pocketed = inventory.locate(fuller!);

    world.grounded = false;
    expect(mechanics.loadNext(rifle.uid, 0)).toBeUndefined();
    settle(queue);
    expect(rifle.slots?.magazine).toBe(lighter);
    expect(inventory.locate(fuller!)).toEqual(pocketed);
    expect([lighter!.cartridges, fuller!.cartridges].map((rounds) => rounds?.length)).toEqual([1, 3]);
  });

  it('starts one magazine change per R hold, which neither repeats nor cancels on release', () => {
    const reload = new ReloadInput();
    const binding: ReloadBinding = {
      uid: 1,
      busy: () => false,
      oneAction: true,
      load: vi.fn(() => true),
      rack: vi.fn(),
      remove: vi.fn(),
      cancelLoad: vi.fn(),
    };
    reload.keyDown(0, binding);
    const held = Math.max(RELOAD_GESTURE_MS.hold, RELOAD_GESTURE_MS.doublePress);
    reload.advance(held, binding);
    reload.advance(held * 4, binding);
    reload.keyUp(held * 5);
    expect(binding.load).toHaveBeenCalledOnce();
    expect(binding.cancelLoad).not.toHaveBeenCalled();
    expect(binding.remove).not.toHaveBeenCalled();
  });

  it('press-checks a held rifle as a handling job that changes nothing but shutting the cover its rack sprang', () => {
    const { inventory, queue, mechanics } = rig();
    const { rifle } = chargedRifle(inventory, queue, mechanics);
    expect(rifle.firearm?.portCoverOpen).toBe(true);
    const before = inventory.snapshotState();
    expect(mechanics.pressCheckableUid()).toBe(rifle.uid);
    expect(mechanics.pressCheck(rifle.uid)).toBeUndefined();
    expect(queue.busy).toBe(true);
    settle(queue);
    const shut = structuredClone(before);
    shut.hands.right!.firearm!.portCoverOpen = undefined;
    // toEqual reads an undefined field as absent, so this is the snapshot with the cover shut.
    expect(inventory.snapshotState()).toEqual(shut);
  });

  it('offers no press check on a gun without a magazine, even one whose model carries the clip', () => {
    const clipped = baseRegistry();
    const { pressCheck } = firearmModelForType('rifle_assault', clipped)!.gun!;
    const pumpModelId = clipped.items.get('pump_shotgun')!.model!;
    const pumpModel = clipped.models.get(pumpModelId)!;
    clipped.models.set(pumpModelId, { ...pumpModel, gun: { ...pumpModel.gun!, pressCheck } });
    const { inventory, queue, mechanics } = rig(clipped);
    const pump = inventory.create('pump_shotgun');
    expect(inventory.add(pump, { kind: 'hand', side: 'right' })).toBe(true);
    expect(mechanics.pressCheckableUid()).toBeUndefined();
    expect(mechanics.pressCheck(pump.uid)).toBeDefined();
    expect(queue.busy).toBe(false);
  });

  it('offers the press check of a held gun that has one, whichever gun went into the hands first', () => {
    const unclipped = baseRegistry();
    const pistolModelId = unclipped.items.get('pistol_service')!.model!;
    const pistolModel = unclipped.models.get(pistolModelId)!;
    const { pressCheck: _clip, ...pistolGun } = pistolModel.gun!;
    unclipped.models.set(pistolModelId, { ...pistolModel, gun: pistolGun });
    // A gun without a magazine is never offered, so only a magazine-fed one can hide the rifle.
    expect(magazineWellCalibre(unclipped, 'pistol_service')).toBeDefined();
    for (const rifleFirst of [true, false]) {
      const { inventory, mechanics } = rig(unclipped);
      const rifle = inventory.create('rifle_assault');
      const pistol = inventory.create('pistol_service');
      const held = rifleFirst ? [rifle, pistol] : [pistol, rifle];
      expect(inventory.add(held[0]!, { kind: 'hand', side: 'right' })).toBe(true);
      expect(inventory.add(held[1]!, { kind: 'hand', side: 'left' })).toBe(true);
      expect(mechanics.pressCheckableUid()).toBe(rifle.uid);
    }
  });

  it('restores the fitted magazine and chamber, and refuses a magazine or round of another calibre', () => {
    const { inventory, queue, mechanics } = rig();
    const { rifle } = chargedRifle(inventory, queue, mechanics);
    const saved = JSON.parse(JSON.stringify(inventory.snapshotState())) as InventoryState;
    expect(Inventory.restoreState(registry, saved).snapshotState()).toEqual(saved);
    const other = rifleAmmunition(registry, 'rifle_ak');
    const held = (state: InventoryState) => Object.values(state.hands).find((item) => item?.uid === rifle.uid)!;
    const corruptions: ((state: InventoryState) => void)[] = [
      (state) => {
        held(state).slots!.magazine = { ...held(state).slots!.magazine!, type: other.magazine, cartridges: [] };
      },
      (state) => {
        held(state).firearm!.roundType = other.cartridge;
      },
      (state) => {
        held(state).slots!.magazine!.uid = held(state).uid;
      },
    ];
    for (const corrupt of corruptions) {
      const state = structuredClone(saved);
      corrupt(state);
      expect(() => Inventory.restoreState(registry, state)).toThrow();
    }
  });
});
