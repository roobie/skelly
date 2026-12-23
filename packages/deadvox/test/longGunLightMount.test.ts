import type { Registry } from '@skelly/engine/content';
import { craftActionHooks } from '@skelly/engine/internal/core/craftWork.ts';
import { chargeOf, inventoryLightSources } from '@skelly/engine/internal/core/lights.ts';
import { FirearmAttachmentHandling } from '@skelly/engine/internal/game/firearmAttachmentHandling.ts';
import { CraftCommands, HandlingQueue, Inventory, LIGHT_MOUNT_SLOT, toggleLight } from '@skelly/engine/inventory';
import { bindReach, Character, Survival } from '@skelly/engine/sim';
import { makeScale } from '@skelly/engine/world';
import { Flashlight } from '@skelly/presentation/internal/render/flashlight.ts';
import { LENS } from '@skelly/presentation/internal/render/models.ts';
import { HeldItems, type ModelLibrary, PileMeshes, PlayerMeshes } from '@skelly/presentation/render';
import { Group, Object3D, PerspectiveCamera, Scene, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { CALIBRATED_NEAR_FIELD_M } from './flashlightFixture.ts';
import { createPlayerBody } from './playerFixture.ts';
import { Simulation } from './simulationFixture.ts';

const SITE_KIND = 'fixture-strap';

// Fixture ids derived from real content so the model, lens and light come from authored data.
const fixtureRegistry = (): Registry => {
  const base = baseRegistry();
  const gun = base.items.get('pump_shotgun')!;
  const mount = base.items.get('taped_flashlight_mount')!;
  const items = new Map(base.items);
  items.set('fixture_gun', {
    ...gun,
    id: 'fixture_gun',
    lightMountSite: { kind: SITE_KIND, at: gun.lightMountSite!.at, turn: gun.lightMountSite!.turn },
  });
  items.set('fixture_bare_gun', { ...gun, id: 'fixture_bare_gun', lightMountSite: undefined });
  items.set('fixture_mount', { ...mount, id: 'fixture_mount', lightMount: { kind: SITE_KIND } });
  items.set('fixture_other_mount', { ...mount, id: 'fixture_other_mount', lightMount: { kind: 'fixture-other' } });
  const bag = base.items.get('school_backpack')!;
  const span = Math.max(...gun.size) * 2;
  items.set('fixture_bag', {
    ...bag,
    id: 'fixture_bag',
    container: {
      ...bag.container!,
      pockets: [{ ...bag.container!.pockets[0]!, grid: [span, span] }],
    },
  });
  return { ...base, items };
};

const setup = () => {
  const registry = fixtureRegistry();
  const inventory = new Inventory(registry);
  const queue = new HandlingQueue(inventory);
  const handling = new FirearmAttachmentHandling(inventory, queue, () => [0, 0, 0]);
  const sim = new Simulation({ seed: 1 });
  const survival = new Survival(sim, inventory, queue, {
    reach: bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory,
      position: [0, 0, 0],
      blockSize: 1,
      clock: BASE_CLOCK,
    }),
    feet: () => ({ kind: 'pile', pos: [0, 0, 0] }),
    notice: () => undefined,
    pour: () => undefined,
    readingLight: () => undefined,
    read: () => {
      throw new Error('Unexpected reading');
    },
  });
  return { registry, inventory, queue, handling, sim, survival };
};

const fitted = (inventory: Inventory) => {
  const gun = inventory.create('fixture_gun');
  const mount = inventory.create('fixture_mount');
  inventory.add(gun, { kind: 'hand', side: 'right' });
  inventory.add(mount, { kind: 'pile', pos: [0, 0, 0] });
  return { gun, mount };
};

describe('a light mount on a long gun', () => {
  it('requires and consumes a handheld flashlight when crafting the taped light item', () => {
    const base = fixtureRegistry();
    const authored = base.recipes.get('make_taped_flashlight_mount')!;
    const recipe = { ...authored, id: 'fixture_recipe', workstation: undefined, qualities: {} };
    const registry = { ...base, recipes: new Map(base.recipes).set(recipe.id, recipe) };
    const character = new Character(registry);
    const inventory = new Inventory(registry, undefined, undefined, character);
    character.learnRecipes([recipe.id]);
    const queue = new HandlingQueue(inventory);
    const sim = new Simulation({ seed: 1 });
    const position: [number, number, number] = [0, 0, 0];
    const reach = bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory,
      position,
      blockSize: 1,
      clock: BASE_CLOCK,
    });
    sim.actions.craft = craftActionHooks(inventory, character, reach, {
      feet: () => position,
      calendar: () => sim.calendar,
    });
    const commands = new CraftCommands({ inventory, character, sim, queue, reach });
    for (const alternatives of recipe.components) {
      const component = alternatives.find((part) => 'item' in part)!;
      if (component.item !== 'flashlight') {
        expect(inventory.add(inventory.create(component.item, component.count), { kind: 'pile', pos: position })).toBe(
          true,
        );
      }
    }
    expect(commands.start(recipe.id)).toMatchObject({ key: 'componentsShort' });
    const flashlight = inventory.create('flashlight');
    const batteryUid = flashlight.slots!.consumable!.uid;
    expect(inventory.add(flashlight, { kind: 'pile', pos: position })).toBe(true);
    expect(commands.start(recipe.id)).toBeUndefined();
    const work = inventory.hands.right!;
    expect(work.work!.components.some((component) => component.uid === flashlight.uid)).toBe(true);
    const inProgress = Inventory.restoreState(registry, structuredClone(inventory.snapshotState()) as never);
    expect(inProgress.itemByUid(flashlight.uid)?.slots?.consumable?.uid).toBe(batteryUid);
    sim.scheduler.advance(Math.ceil(work.work!.duration / sim.clock.ratio) + 1);
    expect(inventory.itemByUid(flashlight.uid)).toBeUndefined();
    expect(inventory.itemByUid(batteryUid)).toBeUndefined();
    expect([...inventory.items()].some(({ item }) => 'item' in recipe.result && item.type === recipe.result.item)).toBe(
      true,
    );
  });
  it('is fitted and removed through the timed attachment path', () => {
    const { inventory, queue, handling } = setup();
    const { gun, mount } = fitted(inventory);
    expect(handling.fit(gun.uid, LIGHT_MOUNT_SLOT, mount.uid)).toBeUndefined();
    expect(gun.slots?.[LIGHT_MOUNT_SLOT]).toBeUndefined();
    queue.tick(60);
    expect(gun.slots?.[LIGHT_MOUNT_SLOT]).toBe(mount);
    expect(handling.remove(gun.uid, LIGHT_MOUNT_SLOT)).toBeUndefined();
    queue.tick(60);
    expect(gun.slots?.[LIGHT_MOUNT_SLOT]).toBeUndefined();
  });

  it('refuses a mount whose kind the gun does not take', () => {
    const { inventory, handling } = setup();
    const { gun } = fitted(inventory);
    const other = inventory.create('fixture_other_mount');
    inventory.add(other, { kind: 'pile', pos: [0, 0, 0] });
    expect(handling.fit(gun.uid, LIGHT_MOUNT_SLOT, other.uid)).toBeTypeOf('string');
  });

  it('refuses a gun that content gives no place for a light', () => {
    const { inventory, handling } = setup();
    const bare = inventory.create('fixture_bare_gun');
    const mount = inventory.create('fixture_mount');
    inventory.add(bare, { kind: 'hand', side: 'right' });
    inventory.add(mount, { kind: 'pile', pos: [0, 0, 0] });
    expect(handling.fit(bare.uid, LIGHT_MOUNT_SLOT, mount.uid)).toBeTypeOf('string');
  });

  it('shines from the held gun and switches with the light toggle', () => {
    const { registry, inventory, queue, handling } = setup();
    const { gun, mount } = fitted(inventory);
    handling.fit(gun.uid, LIGHT_MOUNT_SLOT, mount.uid);
    queue.tick(60);
    const light = gun.slots![LIGHT_MOUNT_SLOT]!;
    expect(toggleLight(registry, light, 0)).toBeUndefined();
    expect(light.on).toBe(true);
    const held = new HeldItems(inventory, undefined, registry.figures.get('player')!, {
      nearPlaneMetres: 0.01,
      playerViewFovDegrees: 75,
    });
    held.update(new PerspectiveCamera());
    expect(held.lensOf(light, new Vector3())).toBe(true);
    held.dispose();
  });

  it('keeps a slung switched-on light draining and shining as the player moves', () => {
    const { registry, inventory, queue, handling, sim } = setup();
    const { gun, mount } = fitted(inventory);
    expect(handling.fit(gun.uid, LIGHT_MOUNT_SLOT, mount.uid)).toBeUndefined();
    queue.tick(60);
    const sling = inventory.create([...registry.items.values()].find((item) => item.sling)!.id);
    expect(inventory.add(sling, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    expect(handling.fit(gun.uid, 'sling', sling.uid)).toBeUndefined();
    queue.tick(60);
    expect(toggleLight(registry, mount)).toBeUndefined();
    expect(inventory.move(gun, { kind: 'worn' }).ok).toBe(true);
    const before = chargeOf(registry, mount)!;
    sim.scheduler.advance(1);
    expect(mount.on).toBe(true);
    expect(chargeOf(registry, mount)).toBeLessThan(before);
    const camera = new PerspectiveCamera();
    const held = new PlayerMeshes(1, registry.figures.get('player')!, registry.models, {
      version: 0,
      has: () => false,
      heldLook: () => undefined,
    } as unknown as ModelLibrary);
    const body = createPlayerBody(makeScale(1), 0, 0, 0);
    const sync = () =>
      held.sync({
        body,
        yaw: 0,
        pitch: 0,
        dt: 0,
        stance: 'standing',
        stepOffset: 0,
        gaitPhase: 0,
        moving: false,
        inventory,
      });
    const beam = new Flashlight(new Scene(), 1, CALIBRATED_NEAR_FIELD_M, false);
    sync();
    beam.update({ registry, inventory, held, camera, lit: mount });
    expect(beam.light.intensity).toBeGreaterThan(0);
    const start = beam.light.position.clone();
    camera.position.set(9, 8, 7);
    camera.rotation.set(0.5, 1, 0);
    beam.update({ registry, inventory, held, camera, lit: mount });
    expect(beam.light.position.distanceTo(start)).toBeLessThan(1e-8);
    body.pos = [4, 2, 3];
    sync();
    beam.update({ registry, inventory, held, camera, lit: mount });
    // The beam moves with the body to rounding: the figure's offsets are sums of content floats.
    expect(beam.light.position.clone().sub(start).toArray()).toEqual(body.pos.map((c) => expect.closeTo(c, 12)));
    expect(inventoryLightSources(inventory, [4, 2, 3], 1).some((source) => source.carried)).toBe(true);
    const bag = inventory.create('fixture_bag');
    expect(inventory.add(bag, { kind: 'worn' })).toBe(true);
    expect(inventory.move(gun, { kind: 'pocket', owner: bag, pocket: 0 }).ok).toBe(true);
    const baggedCharge = chargeOf(registry, mount)!;
    sim.scheduler.advance(1);
    expect(mount.on).toBe(true);
    expect(chargeOf(registry, mount)).toBeLessThan(baggedCharge);
    beam.update({ registry, inventory, held, camera, lit: mount });
    expect(beam.light.intensity).toBe(0);
    expect(inventoryLightSources(inventory, [4, 2, 3], 1)).toEqual([]);
    beam.dispose();
    held.dispose();
  });

  it('shines from a dropped gun ground pose only while switched on', () => {
    const { registry, inventory, queue, handling, sim } = setup();
    const { gun, mount } = fitted(inventory);
    expect(handling.fit(gun.uid, LIGHT_MOUNT_SLOT, mount.uid)).toBeUndefined();
    queue.tick(60);
    expect(toggleLight(registry, mount)).toBeUndefined();
    expect(inventory.move(gun, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
    const before = chargeOf(registry, mount)!;
    sim.scheduler.advance(1);
    expect(chargeOf(registry, mount)).toBeLessThan(before);
    const sources = inventoryLightSources(inventory, [0, 0, 0], 1);
    expect(sources).toHaveLength(1);
    expect(sources[0]!.carried).toBe(false);
    expect(sources[0]!.seenFrom).toBeGreaterThan(0);
    const ground = new Group();
    const lens = new Object3D();
    lens.name = LENS;
    lens.position.set(0.2, 0.1, 0);
    lens.rotation.x = Math.PI / 2;
    ground.add(lens);
    const models = { version: 1, has: () => true, groundLook: () => ground } as unknown as ModelLibrary;
    const piles = new PileMeshes(1, models);
    piles.sync(inventory);
    const held = new PlayerMeshes(1, registry.figures.get('player')!, registry.models, {
      version: 0,
      has: () => false,
      heldLook: () => undefined,
    } as unknown as ModelLibrary);
    const camera = new PerspectiveCamera();
    const beam = new Flashlight(new Scene(), 1, CALIBRATED_NEAR_FIELD_M, false);
    const update = () => beam.update({ registry, inventory, held, camera, lit: undefined, piles });
    update();
    expect(beam.light.intensity).toBeGreaterThan(0);
    expect(beam.light.position.distanceTo(lens.getWorldPosition(new Vector3()))).toBeLessThan(1e-8);
    const direction = new Vector3(0, 0, -1).transformDirection(lens.matrixWorld);
    expect(beam.light.target.position.clone().sub(beam.light.position).normalize().distanceTo(direction)).toBeLessThan(
      1e-8,
    );
    const start = beam.light.position.clone();
    camera.position.set(4, 2, 3);
    update();
    expect(beam.light.position.distanceTo(start)).toBeLessThan(1e-8);
    expect(toggleLight(registry, mount)).toBeUndefined();
    update();
    expect(beam.light.intensity).toBe(0);
    expect(inventoryLightSources(inventory, [0, 0, 0], 1)).toEqual([]);
    beam.dispose();
    held.dispose();
    piles.dispose();
  });

  it('swaps a fitted battery from the slot on its card and saves it without detaching the mount', () => {
    const { registry, inventory, queue, handling, survival, sim } = setup();
    const { gun, mount } = fitted(inventory);
    expect(handling.fit(gun.uid, LIGHT_MOUNT_SLOT, mount.uid)).toBeUndefined();
    queue.tick(60);
    expect(toggleLight(registry, mount)).toBeUndefined();
    sim.scheduler.advance(1);
    const old = mount.slots!.consumable!;
    const before = chargeOf(registry, old)!;
    const replacement = inventory.create(old.type);
    expect(inventory.add(replacement, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    // Both hands hold the gun, so the battery goes in through the light's slot on the card.
    expect(survival.loadConsumable(mount.uid, replacement.uid)).toBeUndefined();
    expect(mount.slots!.consumable).toBe(old);
    queue.tick(60);
    expect(gun.slots![LIGHT_MOUNT_SLOT]).toBe(mount);
    expect(mount.slots!.consumable).toBe(replacement);
    expect(chargeOf(registry, old)).toBe(before);
    expect(inventory.locate(old)?.kind).toBe('pile');
    const restored = Inventory.restoreState(registry, structuredClone(inventory.snapshotState()) as never);
    const saved = restored.itemByUid(gun.uid)!.slots![LIGHT_MOUNT_SLOT]!;
    expect(saved.uid).toBe(mount.uid);
    expect(saved.on).toBe(true);
    expect(saved.slots!.consumable!.uid).toBe(replacement.uid);
    expect(chargeOf(registry, saved)).toBe(chargeOf(registry, replacement));
  });

  it('takes a fitted battery out through the slot on its card to the chosen place, leaving the light empty and off', () => {
    const { registry, inventory, queue, handling, survival, sim } = setup();
    const { gun, mount } = fitted(inventory);
    expect(handling.fit(gun.uid, LIGHT_MOUNT_SLOT, mount.uid)).toBeUndefined();
    queue.tick(60);
    expect(toggleLight(registry, mount)).toBeUndefined();
    sim.scheduler.advance(1);
    const battery = mount.slots!.consumable!;
    const charge = chargeOf(registry, battery)!;
    expect(survival.unloadConsumableTo(mount.uid, { kind: 'pile', pos: [0, 0, 0] })).toBeUndefined();
    expect(mount.slots!.consumable).toBe(battery);
    queue.tick(60);
    expect(mount.slots!.consumable).toBeUndefined();
    expect(mount.on).toBe(false);
    expect(inventory.locate(battery)?.kind).toBe('pile');
    expect(chargeOf(registry, battery)).toBe(charge);
    expect(gun.slots![LIGHT_MOUNT_SLOT]).toBe(mount);
    const restored = Inventory.restoreState(registry, structuredClone(inventory.snapshotState()) as never);
    expect(restored.itemByUid(gun.uid)!.slots![LIGHT_MOUNT_SLOT]!.slots?.consumable).toBeUndefined();
    expect(survival.unloadConsumableTo(mount.uid, { kind: 'pile', pos: [0, 0, 0] })).toBeTypeOf('string');
  });
});
