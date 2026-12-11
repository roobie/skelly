import {
  chargeOf,
  drainLight,
  inventoryLightSources,
  lightSenseSourceFor,
  SunExposureCache,
} from '@skelly/engine/internal/core/lights.ts';
import { slotsReason } from '@skelly/engine/internal/core/magazine.ts';
import { gameSeconds } from '@skelly/engine/internal/core/time.ts';
import { Inventory, toggleLight } from '@skelly/engine/inventory';
import { makeScale, type SolidAt } from '@skelly/engine/world';
import { HeldItems, LightPool, Shadows } from '@skelly/presentation/render';
import {
  DirectionalLight,
  Group,
  type Light,
  PerspectiveCamera,
  PointLight,
  Scene,
  Vector3,
  type WebGLRenderer,
} from 'three';
import { describe, expect, it } from 'vitest';
import { stackActorFigureFiles } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';
import { BASE_DAY_CYCLE, dayStateAtHour } from './dayPhaseFixture.ts';
import { firearmCertifying, withDefaultMountedLight } from './firearmAttachmentFixture.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import { SUN_SHADOW_FIXTURE } from './lookFixture.ts';
import { physicsFor } from './playerFixture.ts';
import { TEST_SENSE_TUNING } from './senseFixture.ts';
import { ActorSystem } from './zombieSystemFixture.ts';

const registry = baseRegistry();
const LIGHT_GUN = firearmCertifying(registry, 'flashlight-mount');
const SHAMBLER = registry.actors.get('shambler')!;
const SCALE = makeScale(0.5);
const POOL_TUNING = TEST_SENSE_TUNING.light;
const TEST_LIGHTS = [
  { id: 'test_light_1', intensity: 11 },
  { id: 'test_light_2', intensity: 22 },
  { id: 'test_light_3', intensity: 33 },
  { id: 'test_light_4', intensity: 44 },
  { id: 'test_light_5', intensity: 55 },
] as const;
const registryWithTestLights = () => {
  const items = new Map(registry.items);
  const source = registry.items.get('glowstick')!;
  for (const { id, intensity } of TEST_LIGHTS) {
    items.set(id, { ...source, id, name: id, light: { ...source.light!, intensity } });
  }
  return { ...registry, items };
};

describe('made-light point pool', () => {
  it('renders a fuelled oil lamp in hand and set down, then removes its exhausted source', () => {
    const inventory = new Inventory(registry);
    const lamp = inventory.create('oil_lamp');
    expect(inventory.add(lamp, { kind: 'hand', side: 'right' })).toBe(true);
    expect(toggleLight(registry, lamp, 0)).toBeUndefined();
    const pool = new LightPool(new Scene(), POOL_TUNING);
    const camera = new PerspectiveCamera();
    const held = {
      lightPositionOf: (_item: unknown, out: Vector3) => {
        out.set(0, 1, 0);
        return true;
      },
    };
    const update = () => pool.update(inventory, { held, camera, blockSize: 1, daylightScale: 1 });
    update();
    expect(pool.lights.some((light) => light.intensity > 0)).toBe(true);
    expect(inventoryLightSources(inventory, [0, 0, 0], 1.3)).toHaveLength(1);
    expect(inventory.move(lamp, { kind: 'pile', pos: [0, 0, 0] }).ok).toBe(true);
    update();
    expect(pool.lights.some((light) => light.intensity > 0)).toBe(true);
    expect(inventoryLightSources(inventory, [0, 0, 0], 1.3)).toHaveLength(1);
    const lasts = Math.ceil(
      chargeOf(registry, lamp)! / registry.items.get(lamp.type)!.light!.liquidFuel!.microlitresPerGameSecond,
    );
    expect(drainLight(registry, lamp, gameSeconds(lasts), lasts)).toBeDefined();
    expect(lamp.liquidContents).toEqual({ kind: 'empty' });
    update();
    expect(pool.lights.every((light) => light.intensity === 0)).toBe(true);
    expect(inventoryLightSources(inventory, [0, 0, 0], 1.3)).toEqual([]);
  });

  it('pruned sense sources match the full tree after moving, switching and draining lights', () => {
    const fixtureRegistry = { ...registry, items: new Map(registry.items) };
    const base = registry.items.get('glowstick')!;
    fixtureRegistry.items.set('test_stow_light', {
      ...base,
      id: 'test_stow_light',
      light: { ...base.light!, burning: { ...base.light!.burning!, stow: 'stay' } },
    });
    const mounted = withDefaultMountedLight(fixtureRegistry, LIGHT_GUN, 'flashlight');
    const inventory = new Inventory(mounted.registry);
    const backpack = inventory.create('school_backpack');
    const glow = inventory.create('test_stow_light');
    const gun = inventory.create(LIGHT_GUN);
    const flashlight = gun.slots![mounted.fitted.mountedAt]!;
    const cupboard = inventory.furnish({ type: 'kitchen_cupboard', pos: [0, 0, 0], size: [2, 2, 1], facing: 'n' }, [])!;
    inventory.entities.markSearched(cupboard);
    expect(inventory.add(backpack, { kind: 'worn' })).toBe(true);
    expect(inventory.add(glow, { kind: 'pocket', owner: backpack, pocket: 0 })).toBe(true);
    expect(inventory.add(gun, { kind: 'hand', side: 'right' })).toBe(true);
    const position: [number, number, number] = [4, 1, 0];
    const compare = () => {
      const plain = [...inventory.items()].flatMap(({ item, location, path }) => {
        const source = lightSenseSourceFor({
          registry: mounted.registry,
          item,
          location,
          path,
          playerPosition: position,
          eyeHeightMetres: 1.3,
        });
        return source ? [source] : [];
      });
      expect(inventoryLightSources(inventory, position, 1.3)).toEqual(plain);
      return plain;
    };
    expect(compare()).toEqual([]);
    expect(toggleLight(mounted.registry, glow, 0)).toBeUndefined();
    expect(toggleLight(mounted.registry, flashlight, 0)).toBeUndefined();
    expect(compare().some((source) => source.carried)).toBe(true);
    expect(inventory.move(glow, { kind: 'pile', pos: [3, 1, 0] }).ok).toBe(true);
    expect(compare().some((source) => !source.carried)).toBe(true);
    expect(inventory.move(gun, { kind: 'pile', pos: [6, 1, 0] }).ok).toBe(true);
    compare();
    expect(inventory.move(glow, { kind: 'furniture', entity: cupboard, pocket: 0 }).ok).toBe(true);
    expect(compare()).toEqual([]);
    expect(inventory.move(gun, { kind: 'hand', side: 'right' }).ok).toBe(true);
    expect(compare().length).toBeGreaterThan(0);
    const drainRate = mounted.registry.items.get(flashlight.type)!.consumableSlot!.drainPerGameHour;
    expect(
      drainLight(mounted.registry, flashlight, gameSeconds(chargeOf(mounted.registry, flashlight)! / drainRate)),
    ).toBeDefined();
    expect(compare()).toEqual([]);
    expect(inventory.move(backpack, { kind: 'pile', pos: [9, 1, 0] }).ok).toBe(true);
    expect(inventory.move(glow, { kind: 'pocket', owner: backpack, pocket: 0 }).ok).toBe(true);
    expect(compare()).toEqual([]);
  });
  it('scales a world body glow by the world daylight scale, not the camera adaptation', () => {
    const pool = new LightPool(new Scene(), POOL_TUNING);
    const inventory = new Inventory(registry);
    const held = new HeldItems(inventory, undefined, registry.figures.get('player')!, {
      nearPlaneMetres: 0.01,
      playerViewFovDegrees: 75,
    });
    const camera = new PerspectiveCamera();
    held.update(camera);
    const glow = { position: [1, 1, 1], color: '#7fff00', intensity: 2, radiusMetres: 5 } as const;
    const worldDaylightScale = 0.8;
    const daylightScale = 0.2;

    pool.update(inventory, { held, camera, blockSize: 1, daylightScale, worldDaylightScale, glows: [glow] });

    expect(pool.lights[0]!.intensity).toBeCloseTo(glow.intensity * worldDaylightScale);
  });

  it('draws no item cube maps for glow occupants that cannot illuminate the view, then refreshes on return', () => {
    const scene = new Scene();
    const camera = new PerspectiveCamera();
    const pool = new LightPool(scene, { heldLamps: 1, droppedLamps: 1, renderedFixtureLimit: 0 });
    const inventory = new Inventory(registry);
    let drawn = 0;
    const renderer = {
      shadowMap: {
        render(lights: Light[]) {
          drawn += lights.length;
          for (const light of lights) {
            (light as PointLight).shadow.needsUpdate = false;
          }
        },
      },
    } as unknown as WebGLRenderer;
    const chunks = { selectShadowCasters: () => 0, shadowInputs: () => [] } as unknown as ConstructorParameters<
      typeof Shadows
    >[3];
    const sun = { light: new DirectionalLight(), rig: new Group(), redraw: SUN_SHADOW_FIXTURE.redraw };
    const shadows = new Shadows(renderer, scene, sun, chunks);
    shadows.attachItems(
      pool.lights,
      () => pool.shadowBodies,
      {
        faceSize: 16,
        bias: 0,
        normalBiasMetres: 0,
        radius: 1,
        nearMetres: 0.1,
      },
      () => pool.itemVisible,
    );
    camera.fov = 75;
    camera.updateProjectionMatrix();
    const glows = [
      { position: [1, 1, -5] as [number, number, number], color: '#7fff00', intensity: 2, radiusMetres: 1 },
      { position: [2, 1, -5] as [number, number, number], color: '#7fff00', intensity: 2, radiusMetres: 1 },
    ];
    let visible = true;
    const frame = () => {
      camera.rotation.y = visible ? 0 : Math.PI;
      camera.updateMatrixWorld();
      for (const glow of glows) {
        glow.position[0]! += 0.1;
      }
      pool.update(inventory, {
        held: { lightPositionOf: () => false },
        camera,
        blockSize: 0.5,
        daylightScale: 1,
        glows,
      });
      scene.updateMatrixWorld(true);
      const previous = drawn;
      renderer.shadowMap.render([], scene, camera);
      return drawn - previous;
    };
    expect(frame()).toBe(glows.length);
    visible = false;
    expect(frame()).toBe(0);
    visible = true;
    expect(frame()).toBe(glows.length);
  });

  it('shares the active point pool with hands without adding shadow casters', () => {
    const scene = new Scene();
    const handScene = new Scene();
    const pool = new LightPool(scene, POOL_TUNING, handScene);
    const inventory = new Inventory(registry);
    const glowstick = inventory.create('glowstick');
    expect(toggleLight(registry, glowstick, 0)).toBeUndefined();
    expect(inventory.add(glowstick, { kind: 'hand', side: 'right' })).toBe(true);
    const held = new HeldItems(inventory, undefined, registry.figures.get('player')!, {
      nearPlaneMetres: 0.01,
      playerViewFovDegrees: 75,
    });
    const camera = new PerspectiveCamera();
    camera.position.set(2, 1, -3);
    held.update(camera);

    pool.update(inventory, { held, camera, blockSize: 1, daylightScale: 1 });

    const handLights = handScene.children.filter((child): child is PointLight => child instanceof PointLight);
    expect(handLights).toHaveLength(pool.size);
    expect(handLights[0]!.intensity).toBeGreaterThan(0);
    expect(handLights[0]!.position).toEqual(pool.lights[0]!.position);
    expect(handLights.every((light) => !light.castShadow)).toBe(true);
    const daylightScale = 0.2;
    pool.update(inventory, { held, camera, blockSize: 1, daylightScale, worldDaylightScale: 1 });
    expect(pool.lights[0]!.intensity).toBe(inventory.registry.items.get(glowstick.type)!.light!.intensity);
    expect(handLights[0]!.intensity).toBe(pool.lights[0]!.intensity);
    inventory.consume(glowstick);
    pool.update(inventory, { held, camera, blockSize: 1, daylightScale: 1 });
    expect(handLights.every((light) => light.intensity === 0)).toBe(true);
    held.dispose();
  });
  it.each(['right', 'left'] as const)('places a carried fixture light at its held %s-hand position', (side) => {
    const fixtureRegistry = registryWithTestLights();
    const scene = new Scene();
    const pool = new LightPool(scene, POOL_TUNING);
    const inventory = new Inventory(fixtureRegistry);
    const light = inventory.create(TEST_LIGHTS[0].id);
    expect(toggleLight(fixtureRegistry, light, 0)).toBeUndefined();
    expect(inventory.add(light, { kind: 'hand', side })).toBe(true);
    const held = new HeldItems(inventory, undefined, fixtureRegistry.figures.get('player')!, {
      nearPlaneMetres: 0.01,
      playerViewFovDegrees: 75,
    });
    const camera = new PerspectiveCamera();
    camera.position.set(2, 1, -3);
    held.update(camera);

    pool.update(inventory, { held, camera, blockSize: 1, daylightScale: 1 });

    const expected = new Vector3();
    expect(held.lightPositionOf(light, expected)).toBe(true);
    expect(pool.lights[0]!.intensity).toBeGreaterThan(0);
    expect(pool.lights[0]!.position.distanceTo(expected)).toBeLessThan(1e-9);
    held.dispose();
  });

  it('keeps a dropped lit glowstick in both the renderer set and zombie sense', () => {
    const scene = new Scene();
    const pool = new LightPool(scene, POOL_TUNING);
    const inventory = new Inventory(registry);
    const glowstick = inventory.create('glowstick');
    expect(inventory.add(glowstick, { kind: 'hand', side: 'right' })).toBe(true);
    expect(toggleLight(registry, glowstick, 0)).toBeUndefined();
    expect(inventory.move(glowstick, { kind: 'pile', pos: [3, 1, 0] }).ok).toBe(true);
    const entry = [...inventory.items()].find(({ item }) => item === glowstick)!;
    const source = lightSenseSourceFor({
      registry,
      item: glowstick,
      location: entry.location,
      path: entry.path,
      playerPosition: [50, 1, 50],
      eyeHeightMetres: 1.3,
    });
    expect(source?.carried).toBe(false);

    const camera = new PerspectiveCamera();
    camera.position.set(0, 1, 0);
    pool.update(inventory, {
      held: { lightPositionOf: () => false },
      camera,
      blockSize: SCALE.blockSize,
      daylightScale: 1,
    });
    expect(pool.lights[4]!.intensity).toBeGreaterThan(0);
    if (entry.location.kind !== 'pile') {
      throw new Error('Glowstick left its pile');
    }
    expect(pool.lights[4]!.position.x).toBeCloseTo((entry.location.pile.pos[0] + 0.5) * SCALE.blockSize);
    expect(pool.lights[4]!.position.z).toBeCloseTo((entry.location.pile.pos[2] + 0.5) * SCALE.blockSize);
    expect(pool.lights[4]!.position.x).toBeCloseTo(source!.pos[0] * SCALE.blockSize);
    expect(pool.lights[4]!.position.z).toBeCloseTo(source!.pos[2] * SCALE.blockSize);

    const floor = (_x: number, y: number) => y === 0;
    const actors = new ActorSystem({
      player: () => ({
        pos: [50, 1, 50],
        facing: [-1, 0, 0],
        movement: 'still',
        lit: false,
        lightSeenFrom: 40,
        eyeHeightMetres: 1.3,
        chestHeightMetres: FIXTURE_CHEST_METRES,
        lightSources: source ? [source] : [],
      }),
      isSolid: floor,
      isOpaque: floor,
      dayPhase: () => dayStateAtHour(0),
      blockSize: SCALE.blockSize,
      physics: physicsFor(SCALE),
      tuning: TEST_SENSE_TUNING,
      actorFigureFiles: stackActorFigureFiles(registry),
      hurtPlayer: () => undefined,
    });
    const id = actors.add(SHAMBLER, [0, 1, 0], [1, 0, 0]);
    actors.tick(1 / 60);
    expect(actors.store.get(id)!.agent!.mode).toBe('investigate');
    expect(actors.store.get(id)!.agent!.lastPerceived).toEqual(source?.pos);
  });

  it('follows a light switched on, dropped, moved and picked up between frames of one pool', () => {
    const pool = new LightPool(new Scene(), POOL_TUNING);
    const inventory = new Inventory(registry);
    const glowstick = inventory.create('glowstick');
    expect(inventory.add(glowstick, { kind: 'hand', side: 'right' })).toBe(true);
    const update = () =>
      pool.update(inventory, {
        held: { lightPositionOf: () => false },
        camera: new PerspectiveCamera(),
        blockSize: SCALE.blockSize,
        daylightScale: 1,
      });
    const carried = () => pool.lights[0]!;
    const dropped = () => pool.lights[4]!;
    update();
    expect(pool.lights.every((light) => light.intensity === 0)).toBe(true);
    expect(toggleLight(registry, glowstick, 0)).toBeUndefined();
    update();
    expect(carried().intensity).toBeGreaterThan(0);
    for (const x of [3, 6]) {
      expect(inventory.move(glowstick, { kind: 'pile', pos: [x, 1, 0] }).ok).toBe(true);
      update();
      expect(carried().intensity).toBe(0);
      expect(dropped().intensity).toBeGreaterThan(0);
      expect(dropped().position.x).toBeCloseTo((x + 0.5) * SCALE.blockSize);
    }
    expect(inventory.move(glowstick, { kind: 'hand', side: 'right' }).ok).toBe(true);
    update();
    expect(carried().intensity).toBeGreaterThan(0);
    expect(dropped().intensity).toBe(0);
  });

  it('shines a set-down light from the flame its pile draws', () => {
    const pool = new LightPool(new Scene(), POOL_TUNING);
    const inventory = new Inventory(registry);
    const glowstick = inventory.create('glowstick');
    expect(toggleLight(registry, glowstick, 0)).toBeUndefined();
    expect(inventory.add(glowstick, { kind: 'pile', pos: [3, 1, 0] })).toBe(true);
    const flame = new Vector3(1.7, 0.9, 0.2);
    pool.update(inventory, {
      held: { lightPositionOf: () => false },
      piles: {
        drawnModel: () => undefined,
        lightPositionOf: (item, out) => {
          out.copy(flame);
          return item === glowstick;
        },
      },
      camera: new PerspectiveCamera(),
      blockSize: SCALE.blockSize,
      daylightScale: 1,
    });
    expect(pool.lights[4]!.intensity).toBeGreaterThan(0);
    expect(pool.lights[4]!.position.distanceTo(flame)).toBeLessThan(1e-9);
  });

  it('shares exposure for carried pockets but excludes lights stored in furniture', () => {
    const mounted = withDefaultMountedLight(registryWithTestLights(), LIGHT_GUN, 'flashlight');
    const fixtureRegistry = mounted.registry;
    const inventory = new Inventory(fixtureRegistry);
    const backpack = inventory.create('school_backpack');
    expect(inventory.add(backpack, { kind: 'worn' })).toBe(true);
    const pocketLight = inventory.create('glowstick');
    expect(toggleLight(fixtureRegistry, pocketLight, 0)).toBeUndefined();
    expect(inventory.add(pocketLight, { kind: 'pocket', owner: backpack, pocket: 0 })).toBe(true);
    const pocketEntry = [...inventory.items()].find(({ item }) => item === pocketLight)!;
    const pocketSource = lightSenseSourceFor({
      registry: fixtureRegistry,
      item: pocketLight,
      location: pocketEntry.location,
      path: pocketEntry.path,
      playerPosition: [4, 1, 0],
      eyeHeightMetres: 1.3,
    });
    expect(pocketSource?.carried).toBe(true);

    const heldGun = inventory.create(LIGHT_GUN);
    expect(inventory.add(heldGun, { kind: 'hand', side: 'right' })).toBe(true);
    const mountedLight = heldGun.slots?.[mounted.fitted.mountedAt];
    if (!mountedLight) {
      throw new Error('Factory-created mounted light default is missing');
    }
    expect(slotsReason(fixtureRegistry, heldGun.type, heldGun.slots)).toBeUndefined();
    expect(toggleLight(fixtureRegistry, mountedLight, 0)).toBeUndefined();
    const mountedEntry = [...inventory.items()].find(({ item }) => item === mountedLight)!;
    const mountedSource = lightSenseSourceFor({
      registry: fixtureRegistry,
      item: mountedLight,
      location: mountedEntry.location,
      path: mountedEntry.path,
      playerPosition: [4, 1, 0],
      eyeHeightMetres: 1.3,
    });
    expect(mountedSource?.carried).toBe(true);
    const drainRate = fixtureRegistry.items.get(mountedLight.type)!.consumableSlot!.drainPerGameHour;
    expect(
      drainLight(fixtureRegistry, mountedLight, gameSeconds(chargeOf(fixtureRegistry, mountedLight)! / drainRate)),
    ).toBeDefined();
    expect(
      lightSenseSourceFor({
        registry: fixtureRegistry,
        item: mountedLight,
        location: mountedEntry.location,
        path: mountedEntry.path,
        playerPosition: [4, 1, 0],
        eyeHeightMetres: 1.3,
      }),
    ).toBeUndefined();

    const cupboard = inventory.furnish({ type: 'kitchen_cupboard', pos: [0, 0, 0], size: [2, 2, 1], facing: 'n' }, [])!;
    const storedLight = inventory.create('glowstick');
    expect(toggleLight(fixtureRegistry, storedLight, 0)).toBeUndefined();
    expect(inventory.add(storedLight, { kind: 'furniture', entity: cupboard, pocket: 0 })).toBe(true);
    const storedEntry = [...inventory.items()].find(({ item }) => item === storedLight)!;
    expect(
      lightSenseSourceFor({
        registry: fixtureRegistry,
        item: storedLight,
        location: storedEntry.location,
        path: storedEntry.path,
        playerPosition: [4, 1, 0],
        eyeHeightMetres: 1.3,
      }),
    ).toBeUndefined();

    const pool = new LightPool(new Scene(), POOL_TUNING);
    pool.update(inventory, {
      held: { lightPositionOf: () => false },
      camera: new PerspectiveCamera(),
      blockSize: SCALE.blockSize,
      daylightScale: 1,
    });
    expect(pool.lights[0]!.intensity).toBeGreaterThan(0);
    expect(pool.lights.filter((light) => light.intensity > 0)).toHaveLength(1);
  });

  it('uses daytime sky exposure for light gating, not direct sun angle', () => {
    const wallShadow: SolidAt = (_x, y, z) => y >= 0 && z === -1;
    const cycle = BASE_DAY_CYCLE;
    const exposed = (isOpaque: SolidAt, gameHours: number) =>
      new SunExposureCache(20, 0, isOpaque).isExposedAt([0.5, 1, 0.5], gameHours, cycle);
    const open = exposed(() => false, 12);
    const roofed = exposed((_x, y) => y === 2, 12);
    const shadow = exposed(wallShadow, 12);
    const night = exposed(() => false, 0);

    expect(open).toBe(true);
    expect(roofed).toBe(false);
    expect(shadow).toBe(true);
    expect(night).toBe(false);
  });

  it('keeps every shader-light slot allocated as sources change', () => {
    const scene = new Scene();
    const pool = new LightPool(scene, POOL_TUNING);
    const inventory = new Inventory(registry);
    const camera = new PerspectiveCamera();
    camera.position.set(0, 1, 0);
    const held = { lightPositionOf: () => false };
    const first = inventory.create('glowstick');
    expect(toggleLight(registry, first, 0)).toBeUndefined();
    inventory.add(first, { kind: 'pile', pos: [1, 0, 0] });

    pool.update(inventory, { held, camera, blockSize: 1, daylightScale: 1 });
    expect(pool.lights).toHaveLength(pool.size);
    expect(pool.lights.filter((light) => light.intensity > 0)).toHaveLength(1);

    inventory.consume(first);
    pool.update(inventory, { held, camera, blockSize: 1, daylightScale: 1 });
    expect(pool.lights).toHaveLength(pool.size);
    expect(pool.lights.every((light) => light.intensity === 0)).toBe(true);
  });

  it('assigns the carried partition to both hands and the first pockets, excluding a fifth source', () => {
    const fixtureRegistry = registryWithTestLights();
    const pool = new LightPool(new Scene(), POOL_TUNING);
    const inventory = new Inventory(fixtureRegistry);
    const camera = new PerspectiveCamera();
    const held = { lightPositionOf: () => false };
    const [rightId, leftId, ...pocketIds] = TEST_LIGHTS.map(({ id }) => id);
    const right = inventory.create(rightId!);
    const left = inventory.create(leftId!);
    const hoodie = inventory.create('hoodie');
    expect(inventory.add(right, { kind: 'hand', side: 'right' })).toBe(true);
    expect(inventory.add(left, { kind: 'hand', side: 'left' })).toBe(true);
    expect(inventory.add(hoodie, { kind: 'worn' })).toBe(true);
    const pocketed = pocketIds.map((id) => inventory.create(id));
    for (const item of pocketed) {
      expect(inventory.add(item, { kind: 'pocket', owner: hoodie, pocket: 0 })).toBe(true);
      expect(toggleLight(fixtureRegistry, item, 0)).toBeUndefined();
    }
    for (const item of [right, left]) {
      expect(toggleLight(fixtureRegistry, item, 0)).toBeUndefined();
    }

    pool.update(inventory, { held, camera, blockSize: 1, daylightScale: 1 });
    const pocketIntensities = [...inventory.items()]
      .filter(({ location }) => location.kind === 'pocket' && location.owner === hoodie)
      .map(({ item }) => fixtureRegistry.items.get(item.type)!.light!.intensity);
    const handIntensities = [right, left].map((item) => fixtureRegistry.items.get(item.type)!.light!.intensity);
    expect(pocketIntensities).toHaveLength(3);
    expect(pool.lights.filter((light) => light.intensity > 0).map((light) => light.intensity)).toEqual([
      ...handIntensities,
      ...pocketIntensities.slice(0, 2),
    ]);
  });

  it('assigns the dropped partition to the nearest four stay-lit lights', () => {
    const fixtureRegistry = registryWithTestLights();
    const pool = new LightPool(new Scene(), POOL_TUNING);
    const inventory = new Inventory(fixtureRegistry);
    const camera = new PerspectiveCamera();
    const held = { lightPositionOf: () => false };
    const distances = [5, 2, 9, 1, 4];
    for (const [index, { id }] of TEST_LIGHTS.entries()) {
      const item = inventory.create(id);
      expect(toggleLight(fixtureRegistry, item, 0)).toBeUndefined();
      expect(inventory.add(item, { kind: 'pile', pos: [distances[index]!, 0, 0] })).toBe(true);
    }

    pool.update(inventory, { held, camera, blockSize: 1, daylightScale: 1 });
    const selectedIntensities = pool.lights.map((light) => light.intensity).filter((intensity) => intensity > 0);
    const farthestIndex = distances.indexOf(Math.max(...distances));
    const nearestIntensities = TEST_LIGHTS.filter((_, index) => index !== farthestIndex).map(
      ({ intensity }) => intensity,
    );
    expect(selectedIntensities).toHaveLength(4);
    expect(new Set(selectedIntensities)).toEqual(new Set(nearestIntensities));
    expect(selectedIntensities).not.toContain(TEST_LIGHTS[farthestIndex]!.intensity);
  });

  it('lights body glows in the item slots that lights leave free, nearest first, never displacing a light', () => {
    const pool = new LightPool(new Scene(), POOL_TUNING);
    const inventory = new Inventory(registry);
    const camera = new PerspectiveCamera();
    const held = { lightPositionOf: () => false };
    const stick = inventory.create('glowstick');
    expect(toggleLight(registry, stick, 0)).toBeUndefined();
    inventory.add(stick, { kind: 'pile', pos: [1, 0, 0] });
    const stickIntensity = registry.items.get('glowstick')!.light!.intensity;
    // Distinct intensities name each glow; more glows than item slots, listed out of distance order.
    const glows = [...new Array(pool.size).keys()].map((index) => ({
      position: [pool.size - index + 2, 0, 0] as [number, number, number],
      color: '#9ad21e',
      intensity: 100 + index,
      radiusMetres: 3,
    }));

    pool.update(inventory, { held, camera, blockSize: 1, daylightScale: 1, glows });
    const lit = pool.lights.map((light) => light.intensity).filter((intensity) => intensity > 0);
    const glowLit = lit.filter((intensity) => intensity >= 100);
    const byDistance = [...glows].sort((a, b) => a.position[0] - b.position[0]);
    expect(lit).toContain(stickIntensity);
    expect(glowLit.length).toBeGreaterThan(0);
    expect(glowLit.length).toBeLessThan(glows.length);
    expect(new Set(glowLit)).toEqual(new Set(byDistance.slice(0, glowLit.length).map(({ intensity }) => intensity)));
  });
});
