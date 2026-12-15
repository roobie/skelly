import { type AimStep, assertAimState } from '@skelly/engine/internal/core/aim.ts';
import { ejectSeconds } from '@skelly/engine/internal/core/firearmAction.ts';
import { firearmsSkillEffects } from '@skelly/engine/internal/core/firearmsSkill.ts';
import { UNSKILLED } from '@skelly/engine/internal/core/modifiers.ts';
import { pelletShot } from '@skelly/engine/internal/core/pellets.ts';
import { SAVE_SCHEMA_VERSION } from '@skelly/engine/internal/core/saveFormat.ts';
import type { FirearmShotInput } from '@skelly/engine/internal/game/firearmHandling.ts';
import { adjustLookPitch, LOOK_PITCH_LIMIT } from '@skelly/engine/internal/game/playerControls.ts';
import type { Item } from '@skelly/engine/inventory';
import { type FirearmShotEffect, firearmHandlingFor, spentCaseItemId } from '@skelly/engine/inventory';
import {
  decodeSave,
  encodeSave,
  type SaveContentQuery,
  type SaveSnapshot,
  type SaveVersionComponents,
} from '@skelly/engine/save';
import { createSession, IDLE } from '@skelly/engine/session';
import { dominantSide, firearmsCombatTuning, offSide, reachTuning } from '@skelly/engine/sim';
import { makeScale, World } from '@skelly/engine/world';
import { drawnFirearm } from '@skelly/presentation/internal/presentation/drawnFirearm.ts';
import { contentLookup as lookupSaveContent } from '@skelly/presentation/ui';
import { expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { firearmWithDefaults } from './firearmAttachmentFixture.ts';
import { presentationFlight } from './itemFlightFixture.ts';
import { PLAYER } from './playerFixture.ts';
import { chargedRifle, rifleAmmunition, rifleInHand, settle } from './rifleFixture.ts';

const registry = baseRegistry();
const version: SaveVersionComponents = {
  simulationHash: 'a'.repeat(64),
  schemaVersion: SAVE_SCHEMA_VERSION,
  generators: {
    worldgen: 'worldgen-v2',
    'bodyPlan.humanoid': 'humanoid-figure-v1',
    'bodyPlan.fused-mass': 'fused-mass-figure-v1',
  },
  contentPacks: [{ id: 'deadvox.base', version: '1', canonicalHash: '0'.repeat(64) }],
};
const contentLookup = (...query: SaveContentQuery): boolean => lookupSaveContent(registry, ...query);
const session = (
  effects: FirearmShotEffect[],
  restore?: Readonly<SaveSnapshot>,
  look: { pitch: number } = { pitch: restore?.character.player.pitch ?? 0 },
  options: {
    readonly firing?: boolean;
    readonly adjustPitch?: boolean;
    readonly readyHeld?: boolean | (() => boolean);
    readonly active?: boolean;
    readonly handedness?: 'right' | 'left';
    readonly registry?: typeof registry;
  } = {},
) =>
  createSession({
    registry: options.registry ?? registry,
    handedness: options.handedness,
    actorFigureFiles: stackActorFigureFiles(options.registry ?? registry),
    world: new World(),
    isSolid: (_x, y) => y < 0,
    isOpaque: () => false,
    scale: makeScale(0.5),
    seed: 71,
    start: 0,
    spawn: [0, 0, 0],
    ready: () => true,
    controls: {
      active: () => options.active ?? options.firing ?? false,
      automaticFireHeld: () => options.firing ?? false,
      readyHeld: () => (typeof options.readyHeld === 'function' ? options.readyHeld() : (options.readyHeld ?? false)),
      intent: () => IDLE,
      yaw: () => 0,
      pitch: () => look.pitch,
      ...(options.adjustPitch === false
        ? {}
        : {
            adjustPitch: (delta) => {
              const adjusted = adjustLookPitch(look.pitch, delta);
              look.pitch = adjusted.pitch;
              return adjusted.applied;
            },
          }),
      walking: () => false,
      descending: () => false,
    },
    audio: { play: () => undefined },
    notice: () => undefined,
    onRead: () => undefined,
    onFirearmEjection: (effect) => effects.push(effect),
    ...(restore ? { restore } : {}),
  });

it('runtime firearm skill sliders tune the held gun and reset when its save is loaded', () => {
  const original = session([]);
  const rifle = original.inventory.create('rifle_assault');
  if (!original.inventory.add(rifle, { kind: 'hand', side: 'right' })) {
    throw new Error('could not put the test rifle in the right hand');
  }
  const contentTuning = structuredClone(registry.items.get('rifle_assault')!.firearm!.skillZeroHandling!);
  const changed = {
    ...original.firearmsSkillZeroHandling,
    automaticFollowup: {
      ...original.firearmsSkillZeroHandling.automaticFollowup,
      recoilKickScale: original.firearmsSkillZeroHandling.automaticFollowup.recoilKickScale + 1,
    },
  };
  expect(original.firearmsSkillZeroTarget).toBe(registry.items.get('rifle_assault')!.name);
  original.setFirearmsSkillZeroHandling(changed);
  expect(original.firearmsSkillZeroHandling).toEqual(changed);
  expect(registry.items.get('rifle_assault')!.firearm!.skillZeroHandling).toEqual(contentTuning);
  const saved = original.snapshot({ worldId: 'world', characterId: 'character' });
  expect(JSON.stringify(saved)).not.toContain('skillZeroHandling');
  expect(session([], saved).firearmsSkillZeroHandling).toEqual(contentTuning);
});

it('saves and restores fitted attachment identity and a nested light battery', async () => {
  const firearm = firearmWithDefaults(registry);
  const firearmModel = registry.models.get(firearm.model!)!;
  const [defaultAttachment] = firearmModel.gun?.attachments ?? [];
  const defaultItem =
    defaultAttachment &&
    [...registry.items.values()].find((item) => {
      const model = item.model === undefined ? undefined : registry.models.get(item.model);
      return model?.gun?.attachment?.id === defaultAttachment.id;
    });
  if (!(defaultAttachment && defaultItem)) {
    throw new Error('The firearm export has no registered default attachment');
  }
  const original = session([]);
  const rifle = original.inventory.create(firearm.id);
  const optic = rifle.slots?.[defaultAttachment.mountedAt];
  const flashlight = original.inventory.create('flashlight');
  const battery = flashlight.slots?.consumable;
  if (!(optic && battery)) {
    throw new Error('fitted-item fixtures were not created');
  }
  optic.condition = 0.43;
  battery.charges = 0.37;
  if (
    !(
      original.inventory.add(rifle, { kind: 'hand', side: 'right' }) &&
      original.inventory.add(flashlight, { kind: 'hand', side: 'left' })
    )
  ) {
    throw new Error('could not put fitted-item save fixtures in the hands');
  }

  const bytes = await encodeSave(original.snapshot({ worldId: 'world', characterId: 'character' }), {
    generation: 1,
    version,
    worldOptions: { blockSize: 0.5, startId: 'gauntlet', site: 'gauntlet', storeys: 1, density: null },
  });
  const decoded = await decodeSave(bytes, { version, contentLookup });
  const restored = session([], decoded.snapshot);
  const restoredOptic = restored.inventory.hands.right?.slots?.[defaultAttachment.mountedAt];
  const restoredBattery = restored.inventory.hands.left?.slots?.consumable;
  if (!(restoredOptic && restoredBattery)) {
    throw new Error('fitted-item save state did not restore its children');
  }

  expect([restoredOptic.uid, restoredOptic.type, restoredOptic.condition]).toEqual([
    optic.uid,
    optic.type,
    optic.condition,
  ]);
  expect([restoredBattery.uid, restoredBattery.type, restoredBattery.charges]).toEqual([
    battery.uid,
    battery.type,
    battery.charges,
  ]);
});

it('committed shots use the held firearm skill-zero recoil factors', () => {
  const sourceGun = registry.items.get('rifle_assault')!;
  const makeFixture = (id: string, weight: number, recoilKickScale: number) => {
    const firearm = structuredClone(sourceGun.firearm!);
    const skillZeroHandling = firearm.skillZeroHandling!;
    return {
      ...structuredClone(sourceGun),
      id,
      name: id,
      weight,
      firearm: {
        ...firearm,
        skillZeroHandling: {
          ...skillZeroHandling,
          singleShot: { ...skillZeroHandling.singleShot, recoilKickScale },
        },
      },
    };
  };
  const fixtureRegistry = { ...registry, items: new Map(registry.items) };
  fixtureRegistry.items.set('fixture_light_firearm', makeFixture('fixture_light_firearm', 1000, 2));
  fixtureRegistry.items.set('fixture_heavy_firearm', makeFixture('fixture_heavy_firearm', 8000, 8));

  const recoilScales = ['fixture_light_firearm', 'fixture_heavy_firearm'].map((type) => {
    const runtime = session([], undefined, undefined, { registry: fixtureRegistry });
    const firearm = chargedRifle(runtime.inventory, runtime.queue, runtime.firearms, {
      type,
      magazines: runtime.magazines,
    }).rifle;
    const didFire = runtime.firearms.fire({
      item: firearm,
      seed: 71,
      simTime: 0,
      feet: [0, 0, 0],
      eye: [0, PLAYER.eye / 0.5, 0],
      yaw: 0,
      pitch: 0,
      aimFrame: runtime.aim.frame,
      blockSize: 0.5,
      ready: true,
      sprinting: false,
    });
    expect(didFire).toBe(true);
    const baseKick = firearmHandlingFor(firearm, fixtureRegistry).recoilKickRadians!;
    return runtime.aim.snapshotState().recoilPitch / baseKick;
  });

  expect(recoilScales[0]).not.toBe(recoilScales[1]);
});

it('a codec save restores the immediate aim frame, recoil and next pellet rays', async () => {
  const original = session([]);
  const prior: AimStep = {
    dt: 1 / 60,
    velocity: [1.2, 0, -0.4],
    blockSize: 0.5,
    yaw: Math.PI - 0.02,
    pitch: 0.1,
    variance: 1,
    firing: false,
    recoilRecoveryRate: 1,
    stridePhase: 0,
  };
  original.aim.advance(prior);
  original.aim.recordShot(129, 0.02);
  const snapshot = original.snapshot({ worldId: 'world', characterId: 'character' });
  expect(
    [snapshot.character.aim.wobbleNoise.yaw, snapshot.character.aim.wobbleNoise.pitch].some(
      (axis) => axis.raw !== 0 || axis.smooth !== 0,
    ),
  ).toBe(true);
  const bytes = await encodeSave(snapshot, {
    generation: 1,
    version,
    worldOptions: { blockSize: 0.5, startId: 'gauntlet', site: 'gauntlet', storeys: 1, density: null },
  });
  const decoded = await decodeSave(bytes, { version, contentLookup });
  const resumed = session([], decoded.snapshot);
  expect(resumed.aim.frame).toEqual(original.aim.frame);
  const next: AimStep = { ...prior, yaw: -Math.PI + 0.03, pitch: 0.12 };
  const originalFrame = original.aim.advance(next);
  const resumedFrame = resumed.aim.advance(next);
  expect(resumedFrame).toEqual(originalFrame);

  const withoutWobbleState = structuredClone(snapshot) as SaveSnapshot;
  Reflect.deleteProperty(withoutWobbleState.character.aim, 'wobbleNoise');
  await expect(
    encodeSave(withoutWobbleState, {
      generation: 1,
      version,
      worldOptions: { blockSize: 0.5, startId: 'gauntlet', site: 'gauntlet', storeys: 1, density: null },
    }),
  ).rejects.toThrow();
  const resumedWithoutWobbleState = session([], withoutWobbleState);
  expect(resumedWithoutWobbleState.aim.advance(next)).not.toEqual(originalFrame);
  const ammo = registry.items.get('shell_12_gauge_00_buck')!.ammo!;
  const firearm = registry.items.get('pump_shotgun')!.firearm!;
  expect(
    pelletShot({
      ammo,
      firearm,
      origin: [1, 2, 3],
      yaw: 0.2,
      pitch: -0.1,
      aimFrame: resumedFrame,
      seed: 83,
      key: 'resume',
    }),
  ).toEqual(
    pelletShot({
      ammo,
      firearm,
      origin: [1, 2, 3],
      yaw: 0.2,
      pitch: -0.1,
      aimFrame: originalFrame,
      seed: 83,
      key: 'resume',
    }),
  );
});

it('keeps headless session recoil valid when held fire has no view-pitch control', () => {
  const headless = session([], undefined, { pitch: LOOK_PITCH_LIMIT }, { firing: true, adjustPitch: false });
  const followup = firearmsSkillEffects(UNSKILLED, firearmsCombatTuning(registry), 'automaticFollowup');
  for (let shot = 0; shot < 80; shot++) {
    headless.aim.recordShot(shot, 0.035, followup.recoilKickScale);
    headless.frame(1 / 60);
    assertAimState(headless.aim.snapshotState());
  }
});

it('a codec save preserves the session-shifted view pitch after over-limit recoil', async () => {
  const look = { pitch: 0 };
  const original = session([], undefined, look);
  original.aim.recordShot(1, 0.3);
  original.frame(0.1);
  expect(look.pitch).toBeGreaterThan(0);
  const saved = original.snapshot({ worldId: 'world', characterId: 'character' });
  const bytes = await encodeSave(saved, {
    generation: 1,
    version,
    worldOptions: { blockSize: 0.5, startId: 'testhouse', site: 'testHouse', storeys: 1, density: 0.75 },
  });
  const decoded = await decodeSave(bytes, { version, contentLookup });
  const resumed = session([], decoded.snapshot);
  expect(decoded.snapshot.character.player.pitch).toBeCloseTo(look.pitch, 8);
  expect(resumed.restoredLook?.pitch).toBeCloseTo(look.pitch, 8);
});

it('advances firearm readiness from simulation time while the stance input is held', () => {
  const original = session([], undefined, undefined, { readyHeld: true, active: true });
  const rifle = original.inventory.create('rifle_assault');
  expect(original.inventory.add(rifle, { kind: 'hand', side: 'right' })).toBe(true);
  original.frame(1 / 60);
  const { readying } = rifle.firearm!;
  const { duration } = readying!;
  expect(original.firearms.isReady(rifle.uid)).toBe(false);
  original.frame(duration);
  expect(original.firearms.isReady(rifle.uid)).toBe(true);
});

it.each(['right', 'left'] as const)(
  'lowers a firearm moved out of the %s main hand while ready remains held',
  (handedness) => {
    const original = session([], undefined, undefined, { readyHeld: true, active: true, handedness });
    const { inventory, firearms } = original;
    const gun = inventory.create('pistol_service');
    const off = handedness === 'right' ? 'left' : 'right';
    expect(inventory.add(gun, { kind: 'hand', side: handedness })).toBe(true);
    original.frame(1 / 60);
    expect(gun.firearm?.readying).toBeDefined();
    original.frame(gun.firearm!.readying!.duration);
    expect(firearms.isReady(gun.uid)).toBe(true);

    expect(inventory.move(gun, { kind: 'hand', side: off }).ok).toBe(true);
    original.frame(1 / 60);
    expect(firearms.readyProgress(gun.uid)).toBe(0);

    expect(inventory.add(inventory.create('flashlight'), { kind: 'hand', side: handedness })).toBe(true);
    original.frame(1 / 60);
    expect(firearms.readyProgress(gun.uid)).toBe(0);
  },
);

it('keeps a ready pump shotgun ready through racking and loading, then fires without raising again', async () => {
  const original = session([], undefined, undefined, { readyHeld: true, active: true });
  const shotgun = original.inventory.create('pump_shotgun');
  const shells = original.inventory.create('shell_12_gauge_00_buck', 3);
  expect(original.inventory.add(shotgun, { kind: 'hand', side: 'right' })).toBe(true);
  expect(original.inventory.add(shells, { kind: 'hand', side: 'left' })).toBe(true);

  expect(original.firearms.load(shells, original.sim.time)).toBeUndefined();
  original.queue.tick(original.queue.remaining);
  expect(shotgun.firearm?.tube).toContain(shells.type);
  original.frame(1 / 60);
  const readying = shotgun.firearm?.readying;
  expect(readying).toBeDefined();
  original.frame(readying!.duration);
  expect(original.firearms.isReady(shotgun.uid)).toBe(true);

  const finishHandling = () => {
    while (original.queue.busy) {
      original.frame(1 / 60);
    }
  };
  const shotInput = () => ({
    item: shotgun,
    seed: 71,
    simTime: original.sim.time,
    feet: original.feet(),
    eye: [0, PLAYER.eye / 0.5, 0] as [number, number, number],
    yaw: 0,
    pitch: 0,
    aimFrame: original.aim.frame,
    blockSize: 0.5,
    ready: original.firearms.isReady(shotgun.uid),
    sprinting: false,
  });
  const readyAfterEachAction: boolean[] = [];
  expect(original.firearms.cock(shotgun.uid, original.sim.time)).toBeUndefined();
  expect(original.firearms.fire(shotInput())).toBe(false);
  original.frame(1 / 60);
  const rackSnapshot = original.snapshot({ worldId: 'world', characterId: 'character' });
  const rackBytes = await encodeSave(rackSnapshot, {
    generation: 1,
    version,
    worldOptions: { blockSize: 0.5, startId: 'gauntlet', site: 'gauntlet', storeys: 1, density: null },
  });
  const rackDecoded = await decodeSave(rackBytes, { version, contentLookup });
  const resumed = session([], rackDecoded.snapshot, undefined, { readyHeld: true, active: true });
  expect(resumed.firearms.isReady(shotgun.uid)).toBe(true);
  finishHandling();
  readyAfterEachAction.push(original.firearms.isReady(shotgun.uid));

  expect(original.firearms.load(shells, original.sim.time)).toBeUndefined();
  expect(original.firearms.fire(shotInput())).toBe(false);
  finishHandling();
  readyAfterEachAction.push(original.firearms.isReady(shotgun.uid));
  expect(readyAfterEachAction).toEqual([true, true]);
  expect(original.firearms.fire(shotInput())).toBe(true);
});

it('releasing ready during a rack lowers the shotgun', () => {
  const stance = { held: true };
  const original = session([], undefined, undefined, { readyHeld: () => stance.held, active: true });
  const shotgun = original.inventory.create('pump_shotgun');
  const shells = original.inventory.create('shell_12_gauge_00_buck');
  expect(original.inventory.add(shotgun, { kind: 'hand', side: 'right' })).toBe(true);
  expect(original.inventory.add(shells, { kind: 'hand', side: 'left' })).toBe(true);
  expect(original.firearms.load(shells, original.sim.time)).toBeUndefined();
  original.queue.tick(original.queue.remaining);
  original.frame(1 / 60);
  const readying = shotgun.firearm?.readying;
  expect(readying).toBeDefined();
  original.frame(readying!.duration);
  expect(original.firearms.isReady(shotgun.uid)).toBe(true);

  expect(original.firearms.cock(shotgun.uid, original.sim.time)).toBeUndefined();
  original.frame(1 / 60);
  stance.held = false;
  while (original.queue.busy) {
    original.frame(1 / 60);
  }
  expect(original.firearms.isReady(shotgun.uid)).toBe(false);
});

it('loading a magazine round, changing the magazine and charging each train firearms handling', () => {
  const runtime = session([], undefined, undefined, { active: true });
  const { inventory, magazines, firearms } = runtime;
  const rifle = inventory.create('rifle_assault');
  const { magazine: magazineType, cartridge } = rifleAmmunition(registry, rifle.type);
  const magazine = inventory.create(magazineType);
  const bag = inventory.create('hiking_backpack');
  const pocket = { kind: 'pocket', owner: bag, pocket: 0 } as const;
  const hand = { kind: 'hand', side: 'right' } as const;
  expect(
    inventory.add(bag, { kind: 'worn' }) &&
      inventory.add(inventory.create(cartridge, 2), pocket) &&
      inventory.add(magazine, hand),
  ).toBe(true);
  const trains = (act: () => string | undefined): boolean => {
    const level = runtime.character.skills.firearms_combat!;
    const practice = runtime.character.practice.firearms_combat!;
    expect(act()).toBeUndefined();
    settle(runtime.queue, () => runtime.frame(1 / 60));
    const after = runtime.character.skills.firearms_combat!;
    return after > level || (after === level && runtime.character.practice.firearms_combat! > practice);
  };
  expect(trains(() => magazines.loadNext(magazine.uid, runtime.sim.time))).toBe(true);
  expect(inventory.move(magazine, pocket).ok && inventory.add(rifle, hand)).toBe(true);
  expect(trains(() => firearms.loadNext(rifle.uid, runtime.sim.time))).toBe(true);
  expect(trains(() => firearms.cock(rifle.uid, runtime.sim.time))).toBe(true);
});

it('keeps a ready rifle ready through a magazine change, a charge and a press check', () => {
  const original = session([], undefined, undefined, { readyHeld: true, active: true });
  // Inserting into the empty rifle is the same magazine-change job as a swap.
  const { rifle, magazine } = rifleInHand(original.inventory, original.queue, { magazines: original.magazines });
  original.frame(1 / 60);
  original.frame(rifle.firearm!.readying!.duration);
  expect(original.firearms.isReady(rifle.uid)).toBe(true);
  const readyAfter = (act: () => string | undefined): boolean => {
    expect(act()).toBeUndefined();
    settle(original.queue, () => original.frame(1 / 60));
    return original.firearms.isReady(rifle.uid);
  };
  expect(readyAfter(() => original.firearms.loadNext(rifle.uid, original.sim.time))).toBe(true);
  expect(rifle.slots?.magazine).toBe(magazine);
  expect(readyAfter(() => original.firearms.cock(rifle.uid, original.sim.time))).toBe(true);
  expect(readyAfter(() => original.firearms.pressCheck(rifle.uid))).toBe(true);
});

it('a press check raises a lowered rifle to unsighted fire and lowers it after', () => {
  const original = session([], undefined, undefined, { readyHeld: false, active: true });
  const { rifle } = rifleInHand(original.inventory, original.queue, { magazines: original.magazines });
  original.frame(1 / 60);
  expect(original.firearms.isReady(rifle.uid)).toBe(false);
  expect(original.firearms.pressCheck(rifle.uid)).toBeUndefined();
  original.frame(1 / 60);
  original.frame(rifle.firearm!.readying!.duration);
  expect(original.queue.busy).toBe(true);
  expect(original.firearms.isReady(rifle.uid)).toBe(true);
  settle(original.queue, () => original.frame(1 / 60));
  original.frame(rifle.firearm!.readying!.duration);
  expect(original.firearms.isReady(rifle.uid)).toBe(false);
});

it('a press check raises and draws the gun it checks, not the gun in the dominant hand', () => {
  const original = session([], undefined, undefined, { readyHeld: false, active: true });
  const { inventory } = original;
  // A gun without a magazine has no press check, so the rifle in the off hand is the only one to check.
  const pump = inventory.create('pump_shotgun');
  const rifle = inventory.create('rifle_assault');
  expect(inventory.add(pump, { kind: 'hand', side: dominantSide(inventory.character) })).toBe(true);
  expect(inventory.add(rifle, { kind: 'hand', side: offSide(inventory.character) })).toBe(true);
  expect(original.firearms.pressCheck(rifle.uid)).toBeUndefined();
  original.frame(1 / 60);
  const raise = rifle.firearm?.readying;
  expect(raise).toBeDefined();
  original.frame(raise!.duration);
  expect(original.queue.busy).toBe(true);
  expect(original.firearms.isReady(rifle.uid)).toBe(true);
  expect(original.firearms.isReady(pump.uid)).toBe(false);
  expect(drawnFirearm(original)?.item).toBe(rifle);
});

it('an off-hand press check while ready is held leaves that gun lowered, as only the main hand readies', () => {
  const original = session([], undefined, undefined, { readyHeld: true, active: true });
  const { inventory } = original;
  const rifle = inventory.create('rifle_assault');
  expect(inventory.add(rifle, { kind: 'hand', side: offSide(inventory.character) })).toBe(true);
  expect(original.firearms.pressCheck(rifle.uid)).toBeUndefined();
  original.frame(1 / 60);
  original.frame(rifle.firearm!.readying!.duration);
  expect(original.firearms.isReady(rifle.uid)).toBe(true);
  settle(original.queue, () => original.frame(1 / 60));
  original.frame(1 / 60);
  expect(original.firearms.readyProgress(rifle.uid)).toBe(0);
  expect(drawnFirearm(original)).toBeUndefined();
});

it('a gun that leaves the hand mid press check is no longer drawn, and its check ends', () => {
  const original = session([], undefined, undefined, { readyHeld: false, active: true });
  const { inventory } = original;
  const pump = inventory.create('pump_shotgun');
  const rifle = inventory.create('rifle_assault');
  expect(inventory.add(pump, { kind: 'hand', side: dominantSide(inventory.character) })).toBe(true);
  expect(inventory.add(rifle, { kind: 'hand', side: offSide(inventory.character) })).toBe(true);
  expect(original.firearms.pressCheck(rifle.uid)).toBeUndefined();
  original.frame(1 / 60);
  expect(original.pressCheckedFirearm()).toBe(rifle);
  expect(inventory.move(rifle, { kind: 'pile', pos: inventory.dropFeet()! }).ok).toBe(true);
  // A screen move applies between ticks, so the view must drop the gun before the firearm tick ends the check.
  expect(drawnFirearm(original)?.item).toBe(pump);
  original.frame(1 / 60);
  expect(original.queue.busy).toBe(false);
});

it('a gun that leaves the hand mid cover shut ends the job, and its cover stays open', () => {
  const original = session([], undefined, undefined, { active: true });
  const { inventory } = original;
  const rifle = sessionRifle(original, 4);
  expect(rifle.firearm?.portCoverOpen, 'the charging rack sprang it').toBe(true);
  expect(original.firearms.shutCover(rifle.uid)).toBeUndefined();
  original.frame(1 / 60);
  expect(original.queue.busy).toBe(true);
  expect(inventory.move(rifle, { kind: 'pile', pos: inventory.dropFeet()! }).ok).toBe(true);
  original.frame(1 / 60);
  expect(original.queue.busy).toBe(false);
  expect(rifle.firearm?.portCoverOpen, 'no hand shut it').toBe(true);
});

it('a codec save keeps the fitted magazine and the chambered round, so the next shot is the same', async () => {
  const original = session([]);
  const rifle = sessionRifle(original, 4);
  expect(original.firearms.fire(rifleShot(rifle))).toBe(true);
  original.firearms.advanceTo(1);
  const bytes = await encodeSave(original.snapshot({ worldId: 'world', characterId: 'character' }), {
    generation: 1,
    version,
    worldOptions: { blockSize: 0.5, startId: 'testhouse', site: 'testHouse', storeys: 1, density: 0.75 },
  });
  const resumed = session([], (await decodeSave(bytes, { version, contentLookup })).snapshot);
  const restored = resumed.inventory.itemByUid(rifle.uid)!;
  expect(restored.firearm?.roundType).toBeDefined();
  expect(restored.firearm?.roundType).toBe(rifle.firearm?.roundType);
  expect(restored.slots).toEqual(rifle.slots);
  expect(resumed.firearms.fire(rifleShot(restored, 2))).toBe(true);
  expect(original.firearms.fire(rifleShot(rifle, 2))).toBe(true);
  resumed.firearms.advanceTo(3);
  original.firearms.advanceTo(3);
  expect(restored.firearm?.roundType).toBe(rifle.firearm?.roundType);
  expect(restored.slots).toEqual(rifle.slots);
});

it('a rack or a shot springs the port cover open, a codec save keeps it open, and a hand shuts it', async () => {
  const original = session([], undefined, undefined, { active: true });
  const rifle = sessionRifle(original, 4);
  expect(registry.models.get(registry.items.get(rifle.type)!.model!)?.gun?.portCover).toBeDefined();
  expect(rifle.firearm?.portCoverOpen, 'the charging rack sprang it').toBe(true);
  expect(original.firearms.shutCover(rifle.uid)).toBeUndefined();
  settle(original.queue, () => original.frame(1 / 60));
  expect(rifle.firearm?.portCoverOpen).toBeUndefined();
  expect(original.firearms.shutCoverUid()).toBeUndefined();
  expect(original.firearms.fire(rifleShot(rifle, original.sim.time))).toBe(true);
  expect(rifle.firearm?.portCoverOpen, 'the shot sprang it').toBe(true);
  settle(original.queue, () => original.frame(1 / 60));
  original.frame(1);
  const bytes = await encodeSave(original.snapshot({ worldId: 'world', characterId: 'character' }), {
    generation: 1,
    version,
    worldOptions: { blockSize: 0.5, startId: 'testhouse', site: 'testHouse', storeys: 1, density: 0.75 },
  });
  const resumed = session([], (await decodeSave(bytes, { version, contentLookup })).snapshot, undefined, {
    active: true,
  });
  const restored = resumed.inventory.itemByUid(rifle.uid)!;
  expect(restored.firearm?.portCoverOpen).toBe(true);
  expect(resumed.firearms.shutCoverUid()).toBe(restored.uid);
  expect(resumed.firearms.pressCheck(restored.uid)).toBeUndefined();
  // A loaded game waits paused for the player to resume; the check then raises the lowered gun to unsighted fire.
  resumed.sim.paused = false;
  resumed.frame(1 / 60);
  resumed.frame(restored.firearm!.readying!.duration);
  settle(resumed.queue, () => resumed.frame(1 / 60));
  expect(restored.firearm?.portCoverOpen, 'the press check shut it').toBeUndefined();
  expect(resumed.firearms.shutCover(restored.uid)).toBeDefined();
});

it('a codec save between two shots keeps the next shot an automatic follow-up', async () => {
  const original = session([]);
  const rifle = sessionRifle(original, 4);
  const { roundsPerSimSecond } = firearmHandlingFor(rifle, registry);
  if (roundsPerSimSecond === undefined) {
    throw new Error('Follow-up save fixture needs an exported automatic cadence');
  }
  expect(original.firearms.fire(rifleShot(rifle))).toBe(true);
  const next = 1 / roundsPerSimSecond;
  original.firearms.advanceTo(next);
  const bytes = await encodeSave(original.snapshot({ worldId: 'world', characterId: 'character' }), {
    generation: 1,
    version,
    worldOptions: { blockSize: 0.5, startId: 'testhouse', site: 'testHouse', storeys: 1, density: 0.75 },
  });
  const resumed = session([], (await decodeSave(bytes, { version, contentLookup })).snapshot);
  const uninterrupted = original.firearms.handlingShotKind(rifle.uid, next);
  expect(uninterrupted).toBe('automaticFollowup');
  expect(resumed.firearms.handlingShotKind(rifle.uid, next)).toBe(uninterrupted);
});

it('a codec save resumes firearm ready progress', async () => {
  const original = session([], undefined, undefined, { readyHeld: true });
  const rifle = original.inventory.create('rifle_assault');
  expect(original.inventory.add(rifle, { kind: 'hand', side: 'right' })).toBe(true);
  original.firearms.advanceReadiness(0, rifle.uid, true);
  const { readying } = rifle.firearm!;
  const { duration } = readying!;
  original.firearms.advanceReadiness(duration / 2, rifle.uid, true);
  const progress = structuredClone(readying);
  const bytes = await encodeSave(original.snapshot({ worldId: 'world', characterId: 'character' }), {
    generation: 1,
    version,
    worldOptions: { blockSize: 0.5, startId: 'gauntlet', site: 'gauntlet', storeys: 1, density: null },
  });
  const decoded = await decodeSave(bytes, { version, contentLookup });
  const resumed = session([], decoded.snapshot, undefined, { readyHeld: true });
  expect(resumed.inventory.itemByUid(rifle.uid)?.firearm?.readying).toEqual(progress);
  expect(resumed.firearms.isReady(rifle.uid)).toBe(false);
});

const rifleShot = (rifle: Item, simTime = 0): FirearmShotInput => ({
  item: rifle,
  seed: 71,
  simTime,
  feet: [0, 0, 0],
  eye: [0, PLAYER.eye / 0.5, 0],
  yaw: 0,
  pitch: 0,
  aimFrame: { yaw: 0, pitch: 0 },
  blockSize: 0.5,
  ready: true,
  sprinting: false,
});
const sessionRifle = (runtime: ReturnType<typeof session>, rounds?: number): Item =>
  chargedRifle(runtime.inventory, runtime.queue, runtime.firearms, {
    magazines: runtime.magazines,
    ...(rounds === undefined ? {} : { rounds }),
  }).rifle;

it('holds an active automatic firearm cycle through unconsciousness', () => {
  const runtime = session([]);
  const rifle = sessionRifle(runtime);
  const { action, calibre } = firearmHandlingFor(rifle, registry);
  if (!action.fire) {
    throw new Error('AR knockout fixture needs exported automatic action data');
  }
  const cycleSeconds = action.fire.durationSimSeconds;
  const frameSeconds = 1 / 60;
  expect(runtime.firearms.fire(rifleShot(rifle))).toBe(true);
  const framesBeforeKnockout = Math.max(1, Math.floor(cycleSeconds / 2 / frameSeconds));
  for (let frame = 0; frame < framesBeforeKnockout; frame += 1) {
    runtime.frame(frameSeconds);
  }
  runtime.sim.body.impact(0, 'torso', { shockDamage: runtime.sim.body.shock });
  for (let frame = 0; frame < Math.ceil((cycleSeconds + frameSeconds) / frameSeconds); frame += 1) {
    runtime.frame(frameSeconds);
  }

  const spentCases = () => [...runtime.inventory.items()].filter(({ item }) => item.type === spentCaseItemId(calibre));
  const pausedCycle = runtime.inventory.itemByUid(rifle.uid)?.firearm?.cycle;
  expect(runtime.sim.body.unconscious).toBe(true);
  expect(pausedCycle).toBeDefined();
  expect(pausedCycle!.elapsed).toBeGreaterThan(0);
  expect(pausedCycle!.elapsed).toBeLessThan(cycleSeconds);

  runtime.sim.body.advance(runtime.sim.body.tuning.knockoutSimSeconds);
  expect(runtime.sim.body.unconscious).toBe(false);
  const remainingSeconds = cycleSeconds - pausedCycle!.elapsed;
  const remainingFrames = Math.ceil((remainingSeconds + frameSeconds) / frameSeconds);
  for (let frame = 0; frame < remainingFrames && runtime.inventory.itemByUid(rifle.uid)?.firearm?.cycle; frame += 1) {
    runtime.frame(frameSeconds);
  }

  expect(runtime.inventory.itemByUid(rifle.uid)?.firearm?.cycle).toBeUndefined();
  const landingAt = rifle.firearm?.landings?.[0]?.at;
  expect(landingAt).toBeDefined();
  runtime.firearms.advanceTo(landingAt!);
  expect(spentCases()).toHaveLength(1);
});

it('a knockout codec save preserves an automatic cycle’s remaining frames', async () => {
  const frameSeconds = 1 / 60;
  const prepare = (effects: FirearmShotEffect[]) => {
    const runtime = session(effects);
    const rifle = sessionRifle(runtime);
    const { action } = firearmHandlingFor(rifle, registry);
    if (!action.fire) {
      throw new Error('AR knockout save fixture needs exported automatic action data');
    }
    expect(runtime.firearms.fire(rifleShot(rifle))).toBe(true);
    const framesBeforeKnockout = Math.max(1, Math.floor(action.fire.durationSimSeconds / 2 / frameSeconds));
    for (let frame = 0; frame < framesBeforeKnockout; frame += 1) {
      runtime.frame(frameSeconds);
    }
    runtime.sim.body.impact(0, 'torso', { shockDamage: runtime.sim.body.shock });
    const framesIntoKnockout = Math.min(
      30,
      Math.max(1, Math.floor((runtime.sim.body.tuning.knockoutSimSeconds * 60) / 2)),
    );
    for (let frame = 0; frame < framesIntoKnockout; frame += 1) {
      runtime.frame(frameSeconds);
    }
    expect(runtime.sim.body.unconscious).toBe(true);
    return { runtime, rifle, cycleSeconds: action.fire.durationSimSeconds };
  };
  const continuous = prepare([]);
  const saved = prepare([]);
  const savedBytes = await encodeSave(saved.runtime.snapshot({ worldId: 'world', characterId: 'character' }), {
    generation: 1,
    version,
    worldOptions: { blockSize: 0.5, startId: 'testhouse', site: 'testHouse', storeys: 1, density: 0.75 },
  });
  const decoded = await decodeSave(savedBytes, { version, contentLookup });
  const resumed = session([], decoded.snapshot);
  const continuousCycle = continuous.runtime.inventory.itemByUid(continuous.rifle.uid)?.firearm?.cycle;
  const resumedCycle = resumed.inventory.itemByUid(continuous.rifle.uid)?.firearm?.cycle;
  expect(continuousCycle).toBeDefined();
  expect(resumedCycle).toBeDefined();
  expect(continuousCycle!.elapsed).toBe(resumedCycle!.elapsed);

  const framesUntilCycleEnds = (runtime: ReturnType<typeof session>): number => {
    runtime.sim.body.advance(runtime.sim.body.tuning.knockoutSimSeconds);
    runtime.sim.paused = false;
    expect(runtime.sim.body.unconscious).toBe(false);
    let frames = 0;
    while (runtime.inventory.itemByUid(continuous.rifle.uid)?.firearm?.cycle && frames < 20) {
      runtime.frame(frameSeconds);
      frames += 1;
    }
    expect(runtime.inventory.itemByUid(continuous.rifle.uid)?.firearm?.cycle).toBeUndefined();
    return frames;
  };
  expect(continuousCycle!.duration).toBe(continuous.cycleSeconds);
  expect(framesUntilCycleEnds(resumed)).toBe(framesUntilCycleEnds(continuous.runtime));
});

it('a mid-flight codec save preserves its landing without transient arc launch data', async () => {
  const original = session([]);
  const rifle = sessionRifle(original);
  const { action, calibre } = firearmHandlingFor(rifle, registry);
  if (!action.fire) {
    throw new Error('AR save fixture needs exported automatic action data');
  }
  const ejectTime = ejectSeconds(action, 'fire');
  expect(original.firearms.fire(rifleShot(rifle))).toBe(true);
  const frameSeconds = 1 / 60;
  for (let frame = 0; frame < 120 && original.sim.time < ejectTime + frameSeconds; frame += 1) {
    original.frame(frameSeconds);
  }
  const pending = rifle.firearm?.landings?.[0];
  expect(pending).toBeDefined();
  expect(pending).not.toHaveProperty('origin');
  expect(pending).not.toHaveProperty('startedAtSimSeconds');
  expect(pending).not.toHaveProperty('modelId');
  expect(original.sim.time).toBeGreaterThan(ejectTime);
  expect(original.sim.time).toBeLessThan(pending!.at);
  const saved = original.snapshot({ worldId: 'world', characterId: 'character' });
  const bytes = await encodeSave(saved, {
    generation: 1,
    version,
    worldOptions: { blockSize: 0.5, startId: 'testhouse', site: 'testHouse', storeys: 1, density: 0.75 },
  });
  const resumed = session([], (await decodeSave(bytes, { version, contentLookup })).snapshot);
  resumed.sim.paused = false;
  const cases = (runtime: ReturnType<typeof session>) =>
    [...runtime.inventory.items()]
      .filter(({ item }) => item.type === spentCaseItemId(calibre))
      .map(({ item: { uid, count } }) => ({ uid, count }));
  const resumedLanding = resumed.inventory.itemByUid(rifle.uid)?.firearm?.landings?.[0];
  expect(resumedLanding).toEqual(pending);
  expect(cases(original)).toEqual([]);
  expect(cases(resumed)).toEqual([]);
  const advanceSessionToLanding = (runtime: ReturnType<typeof session>) => {
    for (let frame = 0; frame < 120 && runtime.sim.time < pending!.at; frame += 1) {
      runtime.frame(frameSeconds);
    }
    expect(runtime.sim.time).toBeGreaterThanOrEqual(pending!.at);
  };
  advanceSessionToLanding(resumed);
  expect(cases(resumed)).toEqual([{ uid: expect.any(Number), count: 1 }]);
  advanceSessionToLanding(original);
  expect(cases(resumed)).toEqual(cases(original));
  expect(cases(resumed)).toEqual([{ uid: expect.any(Number), count: 1 }]);
});

it('rejects an unknown item type in a pending firearm landing', async () => {
  const original = session([]);
  const rifle = sessionRifle(original);
  const { action } = firearmHandlingFor(rifle, registry);
  if (!action.fire) {
    throw new Error('AR save fixture needs exported automatic action data');
  }
  expect(original.firearms.fire(rifleShot(rifle))).toBe(true);
  const ejectTime = ejectSeconds(action, 'fire');
  for (let frame = 0; frame < 120 && original.sim.time < ejectTime + 1 / 60; frame += 1) {
    original.frame(1 / 60);
  }
  const snapshot = structuredClone(original.snapshot({ worldId: 'world', characterId: 'character' })) as SaveSnapshot;
  const savedRifle = snapshot.character.inventory.hands.right;
  if (!savedRifle?.firearm?.landings?.length) {
    throw new Error('Pending case fixture did not eject');
  }
  savedRifle.firearm.landings[0]!.type = 'not_a_real_item';
  const bytes = await encodeSave(snapshot, {
    generation: 1,
    version,
    worldOptions: { blockSize: 0.5, startId: 'testhouse', site: 'testHouse', storeys: 1, density: 0.75 },
  });
  await expect(decodeSave(bytes, { version, contentLookup })).rejects.toThrow('Unknown item content id');
});

it('hides a committed pile item during its arc and lands at its current model position', async () => {
  const { Group } = await import('three');
  const { ItemThrows } = await import('@skelly/presentation/internal/render/itemThrows.ts');
  const { PileMeshes } = await import('@skelly/presentation/internal/render/piles.ts');
  const runtime = session([]);
  const rifle = sessionRifle(runtime);
  const target = { kind: 'pile' as const, pos: [2, 0, 0] as [number, number, number] };
  const placed = runtime.throwCharge.place(rifle, 'right', target);
  expect(placed.landed).toBe(true);
  if (!placed.landed) {
    throw new Error('Throw fixture did not enter its pile');
  }
  expect(runtime.inventory.locate(rifle)).toMatchObject({ kind: 'pile' });
  const snapshot = runtime.inventory.snapshotState();
  let ready = false;
  const models = {
    version: 0,
    has: () => ready,
    groundLook: () => new Group(),
  } as unknown as import('@skelly/presentation/internal/render/models.ts').ModelLibrary;
  const throws = new ItemThrows(registry, models, 0.5);
  const piles = new PileMeshes(0.5, models);
  const startedAtSimSeconds = runtime.sim.time;
  const flightSimSeconds = reachTuning(registry).throwFlightSimSeconds;
  const landingAt = startedAtSimSeconds + flightSimSeconds;
  throws.spawn(
    {
      item: rifle,
      itemUid: placed.item.uid,
      flight: presentationFlight,
      origin: [0, 1, 0],
      startedAtSimSeconds,
      landingAt,
    },
    runtime.inventory,
  );

  ready = true;
  models.version += 1;
  throws.update(startedAtSimSeconds + flightSimSeconds / 2, runtime.inventory);
  piles.sync(runtime.inventory, throws.hiddenItemUids);
  expect(throws.hiddenItemUids.has(placed.item.uid)).toBe(true);
  expect(piles.group.children.some((object) => object instanceof Group)).toBe(false);

  throws.update(landingAt, runtime.inventory);
  piles.sync(runtime.inventory, throws.hiddenItemUids);
  const pileModel = piles.group.children.find((object) => object instanceof Group);
  expect(throws.activeCount).toBe(0);
  expect(throws.hiddenItemUids.has(placed.item.uid)).toBe(false);
  expect(pileModel).toBeDefined();
  expect(throws.group.children[0]!.position.distanceTo(pileModel!.position)).toBeLessThan(1e-5);
  expect(runtime.inventory.snapshotState()).toEqual(snapshot);

  const bytes = await encodeSave(runtime.snapshot({ worldId: 'world', characterId: 'character' }), {
    generation: 1,
    version,
    worldOptions: { blockSize: 0.5, startId: 'testhouse', site: 'testHouse', storeys: 1, density: 0.75 },
  });
  const saved = await decodeSave(bytes, { version, contentLookup });
  const resumed = session([], saved.snapshot);
  expect(resumed.inventory.locate(resumed.inventory.itemByUid(placed.item.uid)!)).toMatchObject({ kind: 'pile' });
  piles.dispose();
  throws.dispose();
});

it('a codec save before ejectAt restores one pending case and lands it exactly once', async () => {
  const originalEffects: FirearmShotEffect[] = [];
  const original = session(originalEffects);
  const rifle = sessionRifle(original);
  const { action, calibre } = firearmHandlingFor(rifle, registry);
  if (!action.fire) {
    throw new Error('AR save fixture needs exported automatic action data');
  }
  const ejectTime = ejectSeconds(action, 'fire');
  const cycleTime = action.fire.durationSimSeconds;
  expect(original.firearms.fire(rifleShot(rifle))).toBe(true);
  original.frame(ejectTime / 2);
  original.firearms.advanceTo(original.sim.time);
  const saved = original.snapshot({ worldId: 'world', characterId: 'character' });
  const bytes = await encodeSave(saved, {
    generation: 1,
    version,
    worldOptions: { blockSize: 0.5, startId: 'testhouse', site: 'testHouse', storeys: 1, density: 0.75 },
  });
  const decoded = await decodeSave(bytes, { version, contentLookup });
  const restoredEffects: FirearmShotEffect[] = [];
  const restored = session(restoredEffects, decoded.snapshot);
  const cases = (runtime: ReturnType<typeof session>) =>
    [...runtime.inventory.items()]
      .filter(({ item }) => item.type === spentCaseItemId(calibre))
      .map(({ item: { uid, count } }) => ({ uid, count }));
  expect(cases(restored)).toEqual([]);
  restored.firearms.advanceTo(ejectTime - 1e-6);
  expect(cases(restored)).toEqual([]);
  restored.firearms.advanceTo(ejectTime);
  const landingAt = restored.inventory.itemByUid(rifle.uid)?.firearm?.landings?.[0]?.at;
  expect(landingAt).toBeDefined();
  expect(cases(restored)).toEqual([]);
  restored.firearms.advanceTo(landingAt! - 1e-6);
  expect(cases(restored)).toEqual([]);
  restored.firearms.advanceTo(landingAt!);
  const ejected = cases(restored);
  expect(ejected).toEqual([{ uid: expect.any(Number), count: 1 }]);
  restored.firearms.advanceTo(cycleTime);
  restored.firearms.advanceTo(cycleTime * 2);
  expect(cases(restored)).toEqual(ejected);
  expect(restoredEffects).toHaveLength(1);
  original.firearms.advanceTo(ejectTime);
  original.firearms.advanceTo(landingAt!);
  expect(cases(original)).toEqual(ejected);
  expect(restoredEffects).toEqual(originalEffects);
  expect(restored.audioState()).toEqual(original.audioState());
  expect(saved.character.inventory.hands.right?.firearm?.chamber).toBe('case');
});
