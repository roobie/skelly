import { Inventory, toggleLight } from '@skelly/engine/inventory';
import { HeldItems } from '@skelly/presentation/render';
import { PerspectiveCamera, Vector3 } from 'three';
import { expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { firearmCertifying, withDefaultMountedLight } from './firearmAttachmentFixture.ts';

const registry = baseRegistry();
const LIGHT_GUN = firearmCertifying(registry, 'flashlight-mount');

it('resolves the lens of a light mounted on a held weapon through the weapon model', () => {
  const mounted = withDefaultMountedLight(registry, LIGHT_GUN, 'flashlight');
  const inventory = new Inventory(mounted.registry);
  const gun = inventory.create(LIGHT_GUN);
  const light = gun.slots![mounted.fitted.mountedAt]!;
  expect(inventory.add(gun, { kind: 'hand', side: 'right' })).toBe(true);
  expect(toggleLight(mounted.registry, light, 0)).toBeUndefined();
  const held = new HeldItems(inventory, undefined, mounted.registry.figures.get('player')!, {
    nearPlaneMetres: 0.01,
    playerViewFovDegrees: 75,
  });
  held.update(new PerspectiveCamera());
  expect(held.lensOf(light, new Vector3())).toBe(true);
  held.dispose();
});

it('gives a light in a pocket of a held container no lens', () => {
  const inventory = new Inventory(registry);
  const bag = inventory.create('school_backpack');
  const light = inventory.create('flashlight');
  expect(inventory.add(bag, { kind: 'hand', side: 'right' })).toBe(true);
  expect(inventory.add(light, { kind: 'pocket', owner: bag, pocket: 0 })).toBe(true);
  expect(toggleLight(registry, light, 0)).toBeUndefined();
  const held = new HeldItems(inventory, undefined, registry.figures.get('player')!, {
    nearPlaneMetres: 0.01,
    playerViewFovDegrees: 75,
  });
  held.update(new PerspectiveCamera());
  expect(held.lensOf(light, new Vector3())).toBe(false);
  held.dispose();
});
