import { readFileSync } from 'node:fs';
import type { ContentSource } from '@skelly/engine/content';
import { pileLayout } from '@skelly/engine/internal/core/pileLayout.ts';
import {
  CONSUMABLE_SLOT,
  Inventory,
  PILE_GRID,
  type Pile,
  spentCaseItemId,
  toggleLight,
  wantedConsumable,
} from '@skelly/engine/inventory';
import type { Vec3 } from '@skelly/engine/world';
import { createCompass } from '@skelly/presentation/internal/render/compass.ts';
import { presentHeldDisplay } from '@skelly/presentation/internal/render/heldDisplay.ts';
import { itemLook } from '@skelly/presentation/internal/render/itemLook.ts';
import { applyItemStateLook, fittedStateGroup } from '@skelly/presentation/internal/render/itemStateLook.ts';
import {
  fittedPartFrame,
  groundModelFrame,
  heldModelFrame,
  indexModelMaterials,
  prepareModel,
} from '@skelly/presentation/internal/render/models.ts';
import { HeldItems, ModelLibrary, PileMeshes } from '@skelly/presentation/render';
import {
  Box3,
  BoxGeometry,
  BufferAttribute,
  type CircleGeometry,
  Color,
  Group,
  InstancedMesh,
  type Loader,
  LoadingManager,
  Mesh,
  MeshBasicMaterial,
  type MeshStandardMaterial,
  PerspectiveCamera,
  Quaternion,
  Raycaster,
  SRGBColorSpace,
  Vector3,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { buildFixtureRegistry as buildRegistry } from './economyFixtures.ts';
import { loadFigureModels } from './figureModels.ts';
import { firearmCertifyingItem } from './firearmAttachmentFixture.ts';
import { fitFixtureOptic } from './fixtures/debugStarts.ts';

import { modFileBytes } from './modFile.ts';
import { thingModels } from './thingModels.ts';

const MODEL_FILE = /^assets\/models\/[a-z0-9_]+\.glb$/;
const AXIS_INDEX = { x: 0, y: 1, z: 2 } as const;
const read = (source: string): ContentSource => ({ source, data: JSON.parse(readFileSync(source, 'utf8')) });
const imageLoader = {
  isImageBitmapLoader: true,
  load(_url: string, onLoad: (image: ImageBitmap) => void) {
    onLoad({ width: 8, height: 8 } as ImageBitmap);
  },
};
const loader = new GLTFLoader(new LoadingManager());
Object.defineProperty(globalThis, 'self', { configurable: true, value: globalThis });
loader.manager.addHandler(/.*/, imageLoader as unknown as Loader);
const parseGlb = async (bytes: Buffer) =>
  loader.parseAsync(Uint8Array.from(bytes).buffer, '').then(indexModelMaterials);
const isClearMesh = (object: import('three').Object3D): object is Mesh =>
  object instanceof Mesh &&
  (Array.isArray(object.material) ? object.material : [object.material]).every(
    (material) => material.transparent && material.opacity < 1,
  );
const flameVisible = (ray: Raycaster, objects: import('three').Object3D[], flame: import('three').Object3D): boolean =>
  ray.intersectObjects(objects, true).find(({ object }) => !isClearMesh(object))?.object === flame;
const anchorIsInBounds = (anchor: readonly [number, number, number], bounds: Box3): boolean =>
  (['x', 'y', 'z'] as const).every((axis) => {
    const coordinate = anchor[AXIS_INDEX[axis]];
    return coordinate >= bounds.min[axis] - 0.02 && coordinate <= bounds.max[axis] + 0.02;
  });
const { registry, issues } = buildRegistry([
  ...baseContentSources(),
  read('test/fixtures/packs/lamp/lamp.json'),
  {
    source: 'bundle-fixture',
    data: { items: [{ id: 'fixture_bundle', name: 'Bundle fixture', category: 'misc', weight: 1, size: [1, 2] }] },
  },
]);
const playerFigure = registry.figures.get('player')!;
const figureModels = await loadFigureModels(registry);

it('prepares every consumed thing recipe export for ground and held drawing with its grip at the hand origin', async () => {
  const models = thingModels();
  expect(models.length).toBeGreaterThan(0);
  await Promise.all(
    models.map(async ({ id, glb }) => {
      const definition = registry.models.get(id)!;
      const { scene } = await parseGlb(glb);
      const { ground, held, groundParts } = prepareModel(definition, scene);
      const groundBounds = new Box3().setFromObject(ground);
      expect(groundBounds.isEmpty(), id).toBe(false);
      expect(groundBounds.min.y, id).toBeCloseTo(0);
      expect(groundParts.length, id).toBeGreaterThan(0);
      expect(new Box3().setFromObject(held).isEmpty(), id).toBe(false);
      if (definition.grip) {
        held.updateMatrixWorld(true);
        const grip = heldModelFrame(held).localToWorld(new Vector3(...definition.grip.at));
        expect(grip.length(), id).toBeCloseTo(0);
      }
    }),
  );
});

it('rests the oil lamp on its base with its authored up axis upright', async () => {
  const definition = registry.models.get(registry.items.get('oil_lamp')!.model!)!;
  const { scene } = await parseGlb(modFileBytes(definition.file));
  const { ground } = prepareModel(definition, scene);
  ground.updateMatrixWorld(true);
  const frame = groundModelFrame(ground);
  const origin = frame.localToWorld(new Vector3());
  const up = frame
    .localToWorld(new Vector3(0, 1, 0))
    .sub(origin)
    .normalize();
  let baseNode: import('three').Object3D | undefined;
  ground.traverse((node) => {
    if (node.userData.itemNodeName === definition.parts!.base!.node) {
      baseNode = node;
    }
  });
  expect(baseNode).toBeDefined();
  expect(up.dot(new Vector3(0, 1, 0))).toBeCloseTo(1);
  expect(new Box3().setFromObject(baseNode!).min.y).toBeCloseTo(new Box3().setFromObject(ground).min.y);
});

it('keeps every authored fuel fill inside its clear shell and resolves its original glTF node name', async () => {
  const filled = [...registry.models.values()].filter((model) => model.itemPresentation?.supply.kind === 'fill');
  expect(filled.length).toBeGreaterThan(0);
  await Promise.all(
    filled.map(async (model) => {
      const { scene } = await parseGlb(modFileBytes(model.file));
      const { supply } = model.itemPresentation!;
      if (supply.kind !== 'fill') {
        throw new Error('Expected fill selector');
      }
      const shell = new Box3();
      let fill: import('three').Object3D | undefined;
      scene.updateMatrixWorld(true);
      scene.traverse((node) => {
        if (node.userData.itemNodeName === supply.piece) {
          fill = node;
        }
        if (
          node instanceof Mesh &&
          (Array.isArray(node.material) ? node.material : [node.material]).some(
            (material) => material.transparent && material.opacity < 1,
          )
        ) {
          shell.union(new Box3().setFromObject(node));
        }
      });
      expect(fill, model.id).toBeDefined();
      expect(shell.isEmpty(), model.id).toBe(false);
      expect(shell.containsBox(new Box3().setFromObject(fill!)), model.id).toBe(true);
    }),
  );
});

afterEach(() => vi.unstubAllGlobals());

it.each<[string, Vec3]>([
  ['right', [0.14, -0.13, -0.3]],
  ['left', [-0.14, -0.13, -0.3]],
])(
  'turns a %s-held compass screen to the eye, upright, with the whole model in front of the palm',
  async (_side, heldAt) => {
    const definition = registry.models.get('compass')!;
    const { scene } = await parseGlb(modFileBytes(definition.file));
    const { held } = prepareModel(definition, scene);
    // Every canvas call is a no-op: the test observes Three transforms, not painted pixels.
    const context = new Proxy({}, { get: () => vi.fn() });
    vi.stubGlobal('document', { createElement: () => ({ getContext: () => context }) });
    const compass = createCompass({
      root: held,
      display: definition.display!,
      needleMount: definition.anchors!.needle_mount!,
      dial: definition.dial!,
    });
    const hand = new Group().add(held);
    hand.position.set(...heldAt);
    const palm = presentHeldDisplay(held, definition.display!, heldAt);
    hand.add(palm);
    hand.updateMatrixWorld(true);
    const toEye = new Vector3(...heldAt).negate().normalize();
    const card = compass.group.getObjectByName('compass-live-dial')!;
    expect(card.getWorldDirection(new Vector3()).dot(toEye)).toBeGreaterThan(0.99);
    // The card's top is north, so at its default bearing it stands upright.
    const top = new Vector3(0, 1, 0).applyQuaternion(card.getWorldQuaternion(new Quaternion()));
    expect(top.y).toBeGreaterThan(0.9);
    const palmForward = new Vector3(0, 0, 1).applyQuaternion(palm.getWorldQuaternion(new Quaternion()));
    expect(palmForward.dot(toEye)).toBeGreaterThan(0.99);
    const handAt = new Vector3(...heldAt);
    let nearestToPalm = Number.POSITIVE_INFINITY;
    held.traverse((child) => {
      if (child instanceof Mesh) {
        const position = child.geometry.getAttribute('position');
        for (let index = 0; index < position.count; index += 1) {
          const vertex = new Vector3().fromBufferAttribute(position, index).applyMatrix4(child.matrixWorld);
          nearestToPalm = Math.min(nearestToPalm, vertex.sub(handAt).dot(toEye));
        }
      }
    });
    // The grip point is the palm's face, so nothing of the model sits behind it.
    expect(nearestToPalm).toBeGreaterThanOrEqual(-1e-6);
    compass.dispose();
  },
);

it.each(['right', 'left'] as const)('keeps the %s arm out of every sight line to a held compass card', async (side) => {
  const definition = registry.models.get('compass')!;
  const { scene } = await parseGlb(modFileBytes(definition.file));
  vi.stubGlobal('document', { createElement: () => ({ getContext: () => new Proxy({}, { get: () => vi.fn() }) }) });
  const inventory = new Inventory(registry);
  expect(inventory.add(inventory.create('compass'), { kind: 'hand', side })).toBeTruthy();
  const models = {
    version: 0,
    ...figureModels,
    has: (id: string) => id === definition.id || figureModels.has(id),
    heldLook: () => ({ root: prepareModel(definition, scene.clone()).held, parts: [], slots: {} }),
  } as unknown as ModelLibrary;
  const held = new HeldItems(inventory, models, playerFigure, { nearPlaneMetres: 0.01, playerViewFovDegrees: 75 });
  held.update(new PerspectiveCamera(), undefined, 0, { firearms: [] });
  const { scene: view } = held.warmUpTarget;
  view.updateMatrixWorld(true);
  const card = view.getObjectByName('compass-live-dial') as Mesh<CircleGeometry>;
  const arm = view.getObjectByName(`first-person-arm-${side}`)!;
  const eye = new Vector3();
  const raycaster = new Raycaster();
  // Sight lines from the eye to the card's rim and rings inside it.
  const blocked: string[] = [];
  for (const ring of [1, 0.66, 0.33]) {
    for (let step = 0; step < 24; step += 1) {
      const angle = (step / 24) * Math.PI * 2;
      const radius = card.geometry.parameters.radius * ring;
      const target = card.localToWorld(new Vector3(Math.cos(angle) * radius, Math.sin(angle) * radius, 0));
      raycaster.set(eye, target.clone().sub(eye).normalize());
      raycaster.far = target.distanceTo(eye);
      const [hit] = raycaster.intersectObject(arm, true);
      if (hit) {
        blocked.push(`${ring}@${step}: arm part ${hit.object.name}`);
      }
    }
  }
  expect(blocked).toEqual([]);
  held.dispose();
});

it.each(['right', 'left'] as const)('keeps the held oil lamp flame visible beyond the %s palm', async (side) => {
  const definition = registry.models.get(registry.items.get('oil_lamp')!.model!)!;
  const { scene } = await parseGlb(modFileBytes(definition.file));
  const inventory = new Inventory(registry);
  const lamp = inventory.create('oil_lamp');
  expect(inventory.add(lamp, { kind: 'hand', side })).toBe(true);
  expect(toggleLight(registry, lamp, 0)).toBeUndefined();
  const models = {
    version: 0,
    ...figureModels,
    has: (id: string) => id === definition.id || figureModels.has(id),
    heldLook: () => ({ root: prepareModel(definition, scene.clone()).held, parts: [], slots: {} }),
  } as unknown as ModelLibrary;
  const held = new HeldItems(inventory, models, playerFigure, { nearPlaneMetres: 0.01, playerViewFovDegrees: 75 });
  try {
    held.update(new PerspectiveCamera());
    const { scene: view, camera } = held.warmUpTarget;
    view.updateMatrixWorld(true);
    const flame = view.getObjectByName('held-light-flame')!;
    expect(flame).toBeDefined();
    const eye = camera.getWorldPosition(new Vector3());
    const target = flame.localToWorld(new Vector3(0, 0.35, 0));
    const ray = new Raycaster(eye, target.clone().sub(eye).normalize());
    expect(flameVisible(ray, view.children, flame)).toBe(true);
  } finally {
    held.dispose();
  }
});

it('paints every material a shipped vehicle part marks as paintable in the finish its fitting names', async () => {
  // Vehicles share models, so each pair is its own look: one bonnet is a taxi's yellow and a police car's blue.
  const looks = new Map(
    [...registry.vehicleBlueprints.values()].flatMap(({ fittings }) =>
      fittings.flatMap(({ part, finish }) => {
        const { model } = registry.items.get(part)!;
        return finish && model ? [[`${model} ${finish}`, { model, finishId: finish }] as const] : [];
      }),
    ),
  );
  let marked = 0;
  await Promise.all(
    [...looks.values()].map(async ({ model, finishId }) => {
      const { id: _id, ...finish } = registry.finishes.get(finishId)!;
      const { scene } = await parseGlb(modFileBytes(registry.models.get(model)!.file));
      applyItemStateLook(scene, { model, state: { finish }, slots: [], hidden: [], key: '' }, registry);
      const colour = new Color().setRGB(...finish.colour, SRGBColorSpace).getHex();
      scene.traverse((object) => {
        if (object instanceof Mesh && Object.hasOwn(object.material.userData, 'paintable')) {
          marked += 1;
          expect(object.material.color.getHex(), `${model}: ${object.material.name}`).toBe(colour);
        }
      });
    }),
  );
  expect(marked).toBeGreaterThan(0);
});

it('treats clear meshes as non-occluding but opaque meshes as occluding a held flame', () => {
  const flame = new Mesh(new BoxGeometry(1), new MeshBasicMaterial());
  flame.position.z = -2;
  const clear = new Mesh(new BoxGeometry(1), new MeshBasicMaterial({ transparent: true, opacity: 0.35 }));
  clear.position.z = -1;
  const opaque = new Mesh(new BoxGeometry(1), new MeshBasicMaterial());
  opaque.position.z = -1;
  const ray = new Raycaster(new Vector3(), new Vector3(0, 0, -1));
  for (const part of [flame, clear, opaque]) {
    part.updateMatrixWorld();
  }
  expect(flameVisible(ray, [clear, flame], flame)).toBe(true);
  expect(flameVisible(ray, [opaque, flame], flame)).toBe(false);
});

describe('piles with models', () => {
  const inventory = new Inventory(registry);
  const S = 0.5;
  const pile: Pile = {
    pos: [10, 4, -3],
    items: [
      // The lamp is 3 × 1 cells, long along the grid's x.
      { item: inventory.create('lamp'), x: 2, y: 1, rotated: false },
      { item: inventory.create('lamp'), x: 6, y: 2, rotated: true },
      { item: inventory.create('fixture_bundle'), x: 0, y: 4, rotated: false },
    ],
  };

  it('lays each item with a model at the middle of its cells, turned as it lies', () => {
    expect(issues).toEqual([]);
    const { models, bundle } = pileLayout(registry, pile, S);
    expect(models.map((m) => [m.model, m.at, m.yaw])).toEqual([
      ['lamp', [(10 + 3.5 / PILE_GRID.w) * S, 4 * S, (-3 + 1.5 / PILE_GRID.h) * S], 0],
      ['lamp', [(10 + 6.5 / PILE_GRID.w) * S, 4 * S, (-3 + 3.5 / PILE_GRID.h) * S], Math.PI / 2],
    ]);
    expect(bundle.map((p) => p.item.type)).toEqual(['fixture_bundle']);
  });

  it("keeps items in the bundle while their model can't be drawn", () => {
    const { models, bundle } = pileLayout(registry, pile, S, { hasModel: () => false });
    expect(models).toEqual([]);
    expect(bundle.map((p) => p.item.type)).toEqual(['lamp', 'lamp', 'fixture_bundle']);
  });

  it('turns an item whose long side is its height the other way', () => {
    const flashlight = registry.items.get('flashlight')!; // 1 × 2 cells
    const lamp = registry.models.get('lamp')!;
    const withModel = new Map(registry.items).set('flashlight', { ...flashlight, model: lamp.id });
    const layout = pileLayout(
      { ...registry, items: withModel },
      {
        pos: [0, 0, 0],
        items: [
          { item: inventory.create('flashlight'), x: 0, y: 0, rotated: false },
          { item: inventory.create('flashlight'), x: 2, y: 0, rotated: true },
        ],
      },
      S,
    );
    expect(layout.models.map((m) => m.yaw)).toEqual([Math.PI / 2, 0]);
  });

  it('keeps a glowstick’s lit look on its model, and uses a marker only for the bundle fallback', async () => {
    const definition = registry.items.get('glowstick')!;
    expect(definition.model).toBeDefined();
    const modelDefinition = registry.models.get(definition.model!)!;
    expect(modelDefinition.emissiveMaterial).toBeDefined();
    const { scene } = await parseGlb(modFileBytes(modelDefinition.file));
    const { ground } = prepareModel(modelDefinition, scene);
    expect(new Box3().setFromObject(ground).isEmpty()).toBe(false);
    let authoredTube = false;
    ground.traverse((object) => {
      if (!(object instanceof Mesh)) {
        return;
      }
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      authoredTube ||= materials.some((material) => material.name === modelDefinition.emissiveMaterial);
    });
    expect(authoredTube).toBe(true);

    const models = {
      version: 1,
      has: (id: string) => id === modelDefinition.id,
      groundLook: () => ground.clone(),
    } as unknown as import('@skelly/presentation/internal/render/models.ts').ModelLibrary;
    const render = (on: boolean, withModel = true) => {
      const source = withModel
        ? registry
        : {
            ...registry,
            items: new Map(registry.items).set('glowstick', { ...definition, model: undefined }),
          };
      const items = new Inventory(source);
      const glowstick = items.create('glowstick');
      if (on) {
        expect(toggleLight(source, glowstick, 0)).toBeUndefined();
      }
      expect(items.add(glowstick, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
      const piles = new PileMeshes(S, withModel ? models : undefined);
      piles.sync(items);
      return piles;
    };

    const unlit = render(false);
    expect(unlit.group.children.some((child) => child instanceof InstancedMesh)).toBe(false);
    unlit.dispose();

    const lit = render(true);
    const itemModel = lit.group.children.find((child) => !(child instanceof InstancedMesh))!;
    const modelBounds = new Box3().setFromObject(itemModel);
    let litTube: Mesh | undefined;
    itemModel.traverse((object) => {
      if (!(object instanceof Mesh)) {
        return;
      }
      const materials = Array.isArray(object.material) ? object.material : [object.material];
      if (materials.some((material) => material.name === modelDefinition.emissiveMaterial)) {
        litTube = object;
      }
    });
    expect(litTube).toBeDefined();
    const tubeBounds = new Box3().setFromObject(litTube!);
    expect(modelBounds.containsPoint(tubeBounds.min)).toBe(true);
    expect(modelBounds.containsPoint(tubeBounds.max)).toBe(true);
    const litMaterial = (Array.isArray(litTube!.material) ? litTube!.material : [litTube!.material]).find(
      (material) => material.name === modelDefinition.emissiveMaterial,
    ) as MeshStandardMaterial;
    expect(litMaterial.emissive.getHexString()).not.toBe('000000');
    expect(litMaterial.toneMapped).toBe(false);
    expect(lit.group.children.some((child) => child instanceof InstancedMesh)).toBe(false);
    lit.dispose();

    const bundle = render(true, false);
    const marker = bundle.group.children.find((child) => child instanceof InstancedMesh) as InstancedMesh;
    expect(marker).toBeDefined();
    expect((marker.material as MeshBasicMaterial).toneMapped).toBe(false);
    expect((marker.material as MeshBasicMaterial).vertexColors).toBe(false);
    bundle.dispose();
  });

  it('keeps a set-down flame burning upright over its model’s flame anchor, and shines from there', async () => {
    const flameLights = [...registry.items.values()].filter(
      ({ light, model }) =>
        light?.burning?.ignition === 'firestarter' &&
        light.flame !== undefined &&
        model !== undefined &&
        registry.models.get(model)?.anchors?.flame !== undefined,
    );
    expect(flameLights.length).toBeGreaterThan(0);
    const scenes = await Promise.all(
      flameLights.map(async ({ model }) => (await parseGlb(modFileBytes(registry.models.get(model!)!.file))).scene),
    );
    for (const [index, definition] of flameLights.entries()) {
      const modelDefinition = registry.models.get(definition.model!)!;
      const { ground } = prepareModel(modelDefinition, scenes[index]!);
      const models = {
        version: 1,
        has: (id: string) => id === modelDefinition.id,
        groundLook: () => ground.clone(),
      } as unknown as import('@skelly/presentation/internal/render/models.ts').ModelLibrary;
      const render = (on: boolean) => {
        const items = new Inventory(registry);
        const light = items.create(definition.id);
        if (on && definition.consumableSlot && !light.slots?.consumable) {
          items.fitSlot(light, CONSUMABLE_SLOT, items.create(wantedConsumable(registry, definition.id)));
        }
        if (on) {
          expect(toggleLight(registry, light, 0)).toBeUndefined();
        }
        expect(items.add(light, { kind: 'pile', pos: [2, 1, -1] })).toBe(true);
        const piles = new PileMeshes(S, models);
        piles.sync(items);
        const model = piles.group.children.find((child) => !(child instanceof InstancedMesh))!;
        return { piles, light, model, flame: model.getObjectByName('pile-light-flame') };
      };

      const unlit = render(false);
      expect(unlit.flame, definition.id).toBeUndefined();
      expect(unlit.piles.lightPositionOf(unlit.light, new Vector3()), definition.id).toBe(false);
      unlit.piles.dispose();

      const { piles, light, model, flame } = render(true);
      expect(flame, definition.id).toBeDefined();
      const at = new Vector3();
      expect(piles.lightPositionOf(light, at), definition.id).toBe(true);
      const anchor = groundModelFrame(model).localToWorld(new Vector3(...modelDefinition.anchors!.flame!));
      expect(at.distanceTo(anchor), definition.id).toBeLessThan(1e-9);
      const flameBounds = new Box3().setFromObject(flame!);
      const centre = flameBounds.getCenter(new Vector3());
      expect(flameBounds.min.y, definition.id).toBeCloseTo(at.y);
      expect(flameBounds.max.y - flameBounds.min.y, definition.id).toBeCloseTo(definition.light!.flame!.heightMetres);
      expect(centre.x, definition.id).toBeCloseTo(at.x);
      expect(centre.z, definition.id).toBeCloseTo(at.z);
      piles.dispose();
    }
  });
});

it('prepares integral-magazine manual exports and binds movers by glTF node index, not sanitized name', async () => {
  const models = [...registry.models.values()].filter(
    (model) => model.gun?.internalMagazine && model.gun.action && !model.gun.action.fire,
  );
  expect(models.length).toBeGreaterThan(0);
  await Promise.all(
    models.map(async (def) => {
      const gltf = await parseGlb(modFileBytes(def.file));
      expect(def.gun!.internalMagazine!.capacity).toBeGreaterThan(0);
      expect(def.gun?.calibre).toBeDefined();
      expect(def.gun?.sight?.kind).toBe('iron');
      expect(def.gun?.sight?.direction[2]).toBeGreaterThan(0);
      for (const part of Object.values(def.gun!.action!.parts)) {
        const index = gltf.parser.json.nodes.findIndex((node: { name?: string }) => node.name === part.node);
        expect(index).toBeGreaterThanOrEqual(0);
        let found = false;
        gltf.scene.traverse((object) => {
          if (gltf.parser.associations.get(object)?.nodes === index) {
            found = true;
            expect(object.name).not.toBe(part.node);
          }
        });
        expect(found, part.node).toBe(true);
        expect(part.modes).toEqual(['hand']);
        expect(part.motion.stages.length).toBeGreaterThan(0);
      }
      const raw = new Box3().setFromObject(gltf.scene);
      expect(def.anchors!.muzzle![2]).toBeCloseTo(raw.max.z, 5);
      const prepared = prepareModel(def, gltf.scene);
      const ground = new Box3().setFromObject(prepared.ground);
      expect(ground.min.y).toBeCloseTo(0, 9);
      expect(ground.max.x - ground.min.x).toBeCloseTo(raw.max.z - raw.min.z, 9);
      expect(new Box3().setFromObject(prepared.held).isEmpty()).toBe(false);
    }),
  );
});

it('bounds model fetches, advances after success and gives requested models priority', async () => {
  const template = registry.models.get('lamp')!;
  const defs = ['first', 'second', 'third', 'fourth'].map((id) => ({
    ...template,
    id,
    file: `assets/models/${id}.glb`,
  }));
  const callbacks = new Map<
    string,
    { onLoad: (gltf: Awaited<ReturnType<typeof parseGlb>>) => void; onError: () => void }
  >();
  const started: string[] = [];
  const spy = vi.spyOn(GLTFLoader.prototype, 'load').mockImplementation((url, onLoad, _onProgress, onError) => {
    started.push(url);
    callbacks.set(url, { onLoad, onError: () => onError!(new Error('fixture failure')) });
    return {} as GLTFLoader;
  });
  try {
    const reports: string[] = [];
    const models = new ModelLibrary(
      { ...registry, models: new Map(defs.map((def) => [def.id, def])) },
      (message) => reports.push(message),
      Object.fromEntries(defs.map((def) => [def.file, def.file])),
      { modelLoadConcurrency: 2, modelFetchRetry: { retries: 0, backoffRealSeconds: 0 } },
    );
    expect(started).toEqual(['assets/models/first.glb', 'assets/models/second.glb']);
    expect(models.has('fourth')).toBe(false);
    callbacks
      .get('assets/models/first.glb')!
      .onLoad(await parseGlb(readFileSync('test/fixtures/packs/lamp/assets/models/lamp.glb')));
    expect(started).toEqual(['assets/models/first.glb', 'assets/models/second.glb', 'assets/models/fourth.glb']);
    callbacks.get('assets/models/second.glb')!.onError();
    expect(started).toEqual([
      'assets/models/first.glb',
      'assets/models/second.glb',
      'assets/models/fourth.glb',
      'assets/models/third.glb',
    ]);
    callbacks.get('assets/models/fourth.glb')!.onError();
    callbacks.get('assets/models/third.glb')!.onError();
    expect(reports).toHaveLength(3);
    expect(models.version).toBe(1);
  } finally {
    spy.mockRestore();
  }
});

it("draws a grenade without the pin and lever it has shed, by the exported glb's piece names", async () => {
  const model = registry.items.get('frag_grenade')!.model!;
  const def = registry.models.get(model)!;
  const shed = [def.pin!.piece, def.lever!.piece];
  const loads: Promise<void>[] = [];
  const spy = vi.spyOn(GLTFLoader.prototype, 'load').mockImplementation((path, onLoad) => {
    loads.push(parseGlb(modFileBytes(path)).then(onLoad));
  });
  const models = new ModelLibrary(
    { ...registry, models: new Map([[model, def]]) },
    (message) => {
      throw new Error(message);
    },
    { [def.file]: def.file },
    { modelLoadConcurrency: 1, modelFetchRetry: { retries: 0, backoffRealSeconds: 0 } },
  );
  spy.mockRestore();
  await Promise.all(loads);
  const meshes: Mesh[] = [];
  models.groundLook({ model, slots: [], hidden: shed, key: 'shed' })!.traverse((child) => {
    if (child instanceof Mesh) {
      meshes.push(child);
    }
  });
  const isShed = ({ geometry: { userData } }: Mesh) => shed.includes(userData.piece);
  expect(shed.filter((name) => !meshes.some((mesh) => mesh.geometry.userData.piece === name))).toEqual([]);
  expect(meshes.some((mesh) => !isShed(mesh))).toBe(true);
  expect(meshes.filter((mesh) => mesh.visible === isShed(mesh))).toEqual([]);
});

it('places a fitted part where each look says, though the looks fit the same models', async () => {
  const def = registry.models.get('lamp')!;
  const loads: Promise<void>[] = [];
  const spy = vi.spyOn(GLTFLoader.prototype, 'load').mockImplementation((_path, onLoad) => {
    loads.push(parseGlb(readFileSync('test/fixtures/packs/lamp/assets/models/lamp.glb')).then(onLoad));
  });
  const models = new ModelLibrary(
    { ...registry, models: new Map([['lamp', def]]) },
    (message) => {
      throw new Error(message);
    },
    { [def.file]: def.file },
    { modelLoadConcurrency: 1, modelFetchRetry: { retries: 0, backoffRealSeconds: 0 } },
  );
  spy.mockRestore();
  await Promise.all(loads);
  const fittedAt = (x: number): number => {
    const slots = [{ slot: 'light_mount', at: [x, 0, 0] as Vec3, model: 'lamp' }];
    const root = models.groundLook({ model: 'lamp', slots, hidden: [], key: '' })!;
    return root.getObjectByName(fittedStateGroup('light_mount'))!.position.x;
  };
  expect([fittedAt(1), fittedAt(2)]).toEqual([1, 2]);
});

describe('model forms', () => {
  const load = async () => {
    const bytes = readFileSync('test/fixtures/packs/lamp/assets/models/lamp.glb');
    const gltf = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '');
    return prepareModel(registry.models.get('lamp')!, gltf.scene);
  };

  it('lies centred over its origin, resting on the ground', async () => {
    const { ground } = await load();
    const box = new Box3().setFromObject(ground);
    expect(box.min.y).toBeCloseTo(0);
    expect(box.getCenter(new Vector3()).x).toBeCloseTo(0);
    expect(box.getCenter(new Vector3()).z).toBeCloseTo(0);
    expect(box.max.x - box.min.x).toBeCloseTo(0.3); // its long side, +z in the file, turned onto x
  });

  it('stands a model that rests upright on its back end, its front end up and centred over its origin', async () => {
    const bytes = readFileSync('test/fixtures/packs/lamp/assets/models/lamp.glb');
    const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '');
    const raw = new Box3().setFromObject(scene);
    const { ground } = prepareModel({ ...registry.models.get('lamp')!, rest: 'upright' }, scene);
    ground.updateMatrixWorld(true);
    const box = new Box3().setFromObject(ground);
    expect(box.min.y).toBeCloseTo(0);
    expect(box.max.y - box.min.y).toBeCloseTo(raw.max.z - raw.min.z);
    expect(box.getCenter(new Vector3()).x).toBeCloseTo(0);
    expect(box.getCenter(new Vector3()).z).toBeCloseTo(0);
    const front = groundModelFrame(ground).localToWorld(new Vector3(0, 0, raw.max.z));
    expect(front.y).toBeCloseTo(box.max.y);
  });

  it('exposes shared ground mesh resources with the prepared root transforms for instancing', async () => {
    const { ground, groundParts } = await load();
    const meshes: Mesh[] = [];
    ground.traverse((object) => {
      if (object instanceof Mesh) {
        meshes.push(object);
      }
    });
    expect(groundParts).toHaveLength(meshes.length);
    expect(groundParts.length).toBeGreaterThan(0);
    const bounds = new Box3();
    for (const [index, part] of groundParts.entries()) {
      expect(part.geometry).toBe(meshes[index]!.geometry);
      expect(part.material).toBe(meshes[index]!.material);
      part.geometry.computeBoundingBox();
      bounds.union(part.geometry.boundingBox!.clone().applyMatrix4(part.matrix));
    }
    const groundBounds = new Box3().setFromObject(ground);
    expect(bounds.min.distanceTo(groundBounds.min)).toBeLessThan(1e-8);
    expect(bounds.max.distanceTo(groundBounds.max)).toBeLessThan(1e-8);
  });

  it('draws a painted primitive in its unclamped shade rather than its clamped vertex colour', async () => {
    const bytes = readFileSync('test/fixtures/packs/lamp/assets/models/lamp.glb');
    const { scene } = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '');
    const meshes: Mesh[] = [];
    scene.traverse((object) => {
      if (object instanceof Mesh) {
        meshes.push(object);
      }
    });
    const [painted] = meshes;
    const { count } = painted!.geometry.getAttribute('position');
    painted!.geometry.setAttribute('_shade', new BufferAttribute(new Float32Array(count).fill(1.2), 1));
    prepareModel(registry.models.get('lamp')!, scene);
    expect([...painted!.geometry.getAttribute('color').array]).toEqual(new Array(count * 3).fill(Math.fround(1.2)));
  });

  it('is held at its grip, pointing forward', async () => {
    const { held } = await load();
    held.updateMatrixWorld(true);
    // The fixture's box runs 0.3 m along z; the grip is 0.05 m from its back end.
    const box = new Box3().setFromObject(held);
    expect(box.min.z).toBeCloseTo(-0.25);
    expect(box.max.z).toBeCloseTo(0.05);
    expect(box.max.x - box.min.x).toBeCloseTo(0.1);
  });
});

describe('fitted attachment model frames', () => {
  it('maps every exported connector frame to the firearm slot frame', () => {
    const attachments = [...registry.models.values()].filter((model) => model.gun?.attachment);
    expect(attachments.length).toBeGreaterThan(0);
    for (const model of attachments) {
      const { mountFrame } = model.gun!.attachment!;
      const frame = fittedPartFrame({
        slot: 'fixture',
        at: [0, 0, 0],
        direction: [0, 1, 0],
        up: [1, 0, 0],
        mountFrame,
        model: model.id,
      });
      const normal = new Vector3(...mountFrame.normal).applyQuaternion(frame.quaternion);
      const up = new Vector3(...mountFrame.up).applyQuaternion(frame.quaternion);
      expect(normal.dot(new Vector3(0, -1, 0)), model.id).toBeCloseTo(1, 8);
      expect(up.dot(new Vector3(1, 0, 0)), model.id).toBeCloseTo(1, 8);
    }
  });

  it('keeps a fitted optic along the bore and seated on its rail', async () => {
    const hostType = firearmCertifyingItem(registry, 'optic_lpvo_1_6x');
    const firearm = registry.models.get(registry.items.get(hostType)!.model!)!;
    const inventory = new Inventory(registry);
    const rifle = inventory.create(hostType);
    fitFixtureOptic(inventory, rifle, 'optic_lpvo_1_6x');
    const look = itemLook(registry, rifle)!;
    const slot = look.slots.find(({ model }) => model === registry.items.get('optic_lpvo_1_6x')!.model)!;
    if (!(slot.model && slot.mountFrame)) {
      throw new Error('Fitted optic look is incomplete');
    }
    const mount = firearm.gun!.attachmentSlots!.find(({ id }) => id === slot.slot)!;
    const gunScene = (await parseGlb(modFileBytes(firearm.file))).scene;
    const opticScene = (await parseGlb(modFileBytes(registry.models.get(slot.model)!.file))).scene;
    const { held } = prepareModel(firearm, gunScene);
    const modelFrame = held.children[0]!.children[0]!;
    const fitted = fittedPartFrame(slot).add(opticScene);
    modelFrame.add(fitted);
    held.updateMatrixWorld(true);
    const origin = fitted.getWorldPosition(new Vector3());
    const bore = modelFrame
      .localToWorld(new Vector3(1, 0, 0))
      .sub(modelFrame.localToWorld(new Vector3()))
      .normalize();
    const tube = new Vector3(1, 0, 0).transformDirection(opticScene.matrixWorld);
    expect(tube.dot(bore)).toBeCloseTo(1, 6);

    const railNormal = modelFrame
      .localToWorld(new Vector3(...mount.direction))
      .sub(modelFrame.localToWorld(new Vector3()))
      .normalize();
    const railPosition = origin.dot(railNormal);
    const corners = new Box3().setFromObject(opticScene);
    const lowest = [
      new Vector3(corners.min.x, corners.min.y, corners.min.z),
      new Vector3(corners.min.x, corners.min.y, corners.max.z),
      new Vector3(corners.min.x, corners.max.y, corners.min.z),
      new Vector3(corners.min.x, corners.max.y, corners.max.z),
      new Vector3(corners.max.x, corners.min.y, corners.min.z),
      new Vector3(corners.max.x, corners.min.y, corners.max.z),
      new Vector3(corners.max.x, corners.max.y, corners.min.z),
      new Vector3(corners.max.x, corners.max.y, corners.max.z),
    ].reduce((min, point) => Math.min(min, point.dot(railNormal)), Number.POSITIVE_INFINITY);
    expect(lowest).toBeCloseTo(railPosition, 6);
  });
});

describe('fitted magazine model frame', () => {
  it('keeps the carried-magazine overlay aligned with the firearm export', async () => {
    const firearm = registry.models.get('rifle_assault');
    if (!firearm?.gun?.slots?.magazine) {
      throw new Error('Exported rifle has no magazine slot');
    }
    const look = itemLook(registry, new Inventory(registry).create('rifle_assault'));
    const slot = look?.slots.find(({ slot: id }) => id === 'magazine');
    if (!slot) {
      throw new Error('Rifle magazine look is incomplete');
    }
    const gltf = await parseGlb(modFileBytes(firearm.file));
    const node = gltf.parser.json.nodes.find(
      (candidate: { name?: string; translation?: number[] }) => candidate.name === 'magazine:magazine',
    ) as unknown as { translation?: number[] } | undefined;
    if (!node?.translation) {
      throw new Error('Exported rifle has no magazine node transform');
    }
    // The model JSON carries the node's translation rounded to the micrometre; the GLB keeps it unrounded.
    node.translation.forEach((coordinate, axis) => {
      expect(coordinate).toBeCloseTo(firearm.gun!.slots!.magazine!.at[axis]!, 6);
    });
    expect(slot.at).toEqual(firearm.gun.slots.magazine.at);
  });
});

describe('base pack melee', () => {
  // Melee models from every mod holding them: a mod's other tools carry no hold pose or strike anchor to check.
  const handToolMelee = ['crowbar', 'hammer', 'kitchen_knife', 'sledgehammer', 'wrench'];
  const meleeSources = ['hand-tools', 'household'].map((mod) => read(`../mods/skelly.${mod}/models-${mod}.json`));
  const heldModels = meleeSources.flatMap(({ data }) => (data as { models: { id: string }[] }).models);
  for (const id of handToolMelee) {
    if (!heldModels.some((model) => model.id === id)) {
      throw new Error(`no hand-tool model "${id}"`);
    }
  }
  const melee = buildRegistry([
    read('../mods/skelly.melee/models-melee.json'),
    {
      source: 'models-hand-tools.json',
      data: { models: heldModels.filter(({ id }) => handToolMelee.includes(id)) },
    },
  ]).registry;
  // A pack may hold models no melee weapon draws yet; only a drawn model must carry a hold and strike anchor.
  const drawn = new Set([...registry.items.values()].filter((item) => item.weapon?.melee).map((item) => item.model));
  const models = [...melee.models.values()].filter((model) => drawn.has(model.id));
  const heldAnchor = async (id: string, name: string): Promise<Vector3> => {
    const def = melee.models.get(id)!;
    const bytes = modFileBytes(def.file);
    const { scene } = await parseGlb(bytes);
    const { held } = prepareModel(def, scene);
    held.updateMatrixWorld(true);
    const offset = held.children[0]!.children[0]!;
    return new Vector3(...def.anchors![name]!).applyMatrix4(offset.matrixWorld);
  };

  it('maps melee weapons to models with attack-compatible hold poses', () => {
    expect(models.length).toBeGreaterThan(0);
    for (const model of models) {
      expect(['forward', 'upright']).toContain(model.hold);
    }

    const weapons = [...registry.items.values()].filter((item) => item.weapon?.melee);
    expect(weapons.length).toBeGreaterThan(0);
    for (const item of weapons) {
      expect(item.model, `${item.id} model`).toBeDefined();
      const model = melee.models.get(item.model!);
      expect(model, `${item.id} melee model`).toBeDefined();
      if (model!.hold === 'forward') {
        expect(item.weapon!.melee!.type, `${item.id} forward hold`).not.toBe('blunt');
      }
    }
  });

  it('requires a hold pose on the model a melee weapon draws, whichever file holds it', () => {
    const weapon = [...registry.items.values()].find((item) => item.weapon?.melee)!;
    const source = 'fixture-any-name.json';
    const issuesFor = (pose: object) =>
      buildRegistry([
        {
          source,
          data: {
            items: [{ ...weapon, id: 'fixture_club', model: 'fixture_club' }],
            models: [{ id: 'fixture_club', file: 'assets/models/fixture_club.glb', ...pose }],
          },
        },
      ]).issues;
    const missing = { source, path: 'items[0].model', message: 'melee model "fixture_club" has no hold pose' };

    expect(issuesFor({})).toContainEqual(missing);
    expect(issuesFor({ hold: models[0]!.hold })).not.toContainEqual(missing);
  });

  it.each(models.map((model) => [model.id, model] as const))(
    '%s loads, lies along z, and has usable palm and strike anchors at real-world scale',
    async (_, def) => {
      const bytes = modFileBytes(def.file);
      const { scene } = await parseGlb(bytes);
      const sourceBox = new Box3().setFromObject(scene);
      const { ground } = prepareModel(def, scene);
      ground.updateMatrixWorld(true);
      const groundBox = new Box3().setFromObject(ground);
      const grip = def.grip?.at;
      const strike = def.anchors?.strike;

      expect(grip).toBeDefined();
      expect(strike).toBeDefined();
      expect(strike![2]).toBeGreaterThan(grip![2]);
      const anchors = Object.values(def.anchors ?? {});
      expect(
        [grip!, ...anchors].every((anchor) => anchorIsInBounds(anchor, sourceBox)),
        `${def.id} anchors`,
      ).toBe(true);
      expect(groundBox.min.y).toBeCloseTo(0, 5);
      expect(groundBox.getCenter(new Vector3()).x).toBeCloseTo(0, 5);
      expect(groundBox.getCenter(new Vector3()).z).toBeCloseTo(0, 5);
      expect(sourceBox.isEmpty()).toBe(false);
      expect(def.file).toMatch(MODEL_FILE);
    },
  );

  it('points the hammer striking face forward and its claw back', async () => {
    const face = await heldAnchor('hammer', 'face');
    const claw = await heldAnchor('hammer', 'claw');
    expect(face.z).toBeLessThan(0);
    expect(claw.z).toBeGreaterThan(0);
  });

  it('points the machete cutting edge forward', async () => {
    const edge = await heldAnchor('machete', 'edge');
    expect(edge.z).toBeLessThan(0);
  });

  it('points the Kabar strike tip forward from its held grip', async () => {
    const strike = await heldAnchor('kabar', 'strike');
    expect(strike.z).toBeLessThan(0);
  });

  it('points the crowbar claw forward', async () => {
    const claw = await heldAnchor('crowbar', 'claw');
    expect(claw.z).toBeLessThan(0);
  });

  it('holds the pipe elbow forward while its shaft stays upright', async () => {
    const def = melee.models.get('steel_pipe')!;
    const bytes = modFileBytes(def.file);
    const { scene } = await parseGlb(bytes);
    const { held } = prepareModel(def, scene);
    held.updateMatrixWorld(true);
    const offset = held.children[0]!.children[0]!;
    const strike = new Vector3(...def.anchors!.strike!).applyMatrix4(offset.matrixWorld);
    expect(strike.y).toBeGreaterThan(0);
    expect(strike.z).toBeLessThan(0);
  });

  it.each(['forward', 'upright'] as const)(
    'preserves fixture scale and palm-to-strike displacement when held %s',
    (hold) => {
      const scene = new Mesh(new BoxGeometry(0.06, 0.12, 0.8));
      const grip: [number, number, number] = [0, 0, -0.3];
      const strike: [number, number, number] = [0, 0, 0.4];
      const { held, ground } = prepareModel({ id: 'fixture', file: 'fixture.glb', hold, grip: { at: grip } }, scene);
      held.updateMatrixWorld(true);
      const frame = heldModelFrame(held);
      expect(frame.localToWorld(new Vector3(...grip)).length()).toBeCloseTo(0);
      const contact = frame.localToWorld(new Vector3(...strike));
      expect(contact.length()).toBeCloseTo(strike[2] - grip[2]);
      expect(contact.x).toBeCloseTo(0);
      expect(hold === 'forward' ? contact.z : contact.y).toBeCloseTo(
        (hold === 'forward' ? -1 : 1) * (strike[2] - grip[2]),
      );
      const bounds = new Box3().setFromObject(ground);
      expect(bounds.min.y).toBeCloseTo(0);
      // The ground form turns the fixture's long side, its z, onto x.
      const { x, y, z } = new Box3().setFromObject(scene).getSize(new Vector3());
      const size = bounds.getSize(new Vector3());
      expect(size.x).toBeCloseTo(z);
      expect(size.y).toBeCloseTo(y);
      expect(size.z).toBeCloseTo(x);
    },
  );
});

describe('base pack modeled ammunition and spent cases', () => {
  it('links modeled ammo to a stackable spent-case item of the same calibre', () => {
    const cartridges = [...registry.items.values()].filter((item) => item.ammo && item.model);
    expect(cartridges.length).toBeGreaterThan(0);
    for (const loaded of cartridges) {
      const { calibre } = loaded.ammo!;
      const fired = registry.items.get(spentCaseItemId(calibre));
      expect(fired).toBeDefined();
      expect(registry.models.get(loaded.model!)?.gun?.calibre).toBe(calibre);
      expect(registry.models.get(fired!.model!)?.gun?.calibre).toBe(calibre);
      expect(loaded.stack).toBeGreaterThan(1);
      expect(fired!.stack).toBeGreaterThan(1);
    }
  });
  it('loads every ammunition and spent-case model through prepareModel resting on the ground, centred', async () => {
    const ids = new Set<string>();
    for (const item of registry.items.values()) {
      if (item.ammo && item.model) {
        ids.add(item.model);
        const fired = registry.items.get(spentCaseItemId(item.ammo.calibre));
        if (fired?.model) {
          ids.add(fired.model);
        }
      }
    }
    expect(ids.size).toBeGreaterThan(0);
    const loaded = await Promise.all(
      [...ids].map(async (id) => ({
        id,
        def: registry.models.get(id)!,
        ...(await parseGlb(modFileBytes(registry.models.get(id)!.file))),
      })),
    );
    for (const { id, def, scene } of loaded) {
      expect(def.gun?.calibre, id).toBeDefined();
      expect(def.grip, id).toBeUndefined();
      const { ground, groundParts } = prepareModel(def, scene);
      const bounds = new Box3().setFromObject(ground);
      const size = bounds.getSize(new Vector3());
      const centre = bounds.getCenter(new Vector3());
      expect(size.x, id).toBeGreaterThan(0);
      expect(size.y, id).toBeGreaterThan(0);
      expect(size.z, id).toBeGreaterThan(0);
      // Hand-held ammunition: well under half a metre on any axis.
      expect(Math.max(size.x, size.y, size.z), id).toBeLessThan(0.5);
      expect(bounds.min.y, id).toBeCloseTo(0, 7);
      expect(centre.x, id).toBeCloseTo(0, 7);
      expect(centre.z, id).toBeCloseTo(0, 7);
      expect(groundParts.length, id).toBeGreaterThan(0);
    }
  });
});

it('loads both exported STANAG magazine GLBs with the same body width', async () => {
  const sizes = await Promise.all(
    ['magazine_stanag_20', 'magazine_stanag_30'].map(async (id) => {
      const definition = registry.models.get(id);
      expect(definition).toBeDefined();
      const { scene } = await parseGlb(modFileBytes(definition!.file));
      scene.updateMatrixWorld(true);
      const size = new Box3().setFromObject(scene).getSize(new Vector3());
      expect(size.x).toBeGreaterThan(0);
      expect(size.y).toBeGreaterThan(0);
      expect(size.z).toBeGreaterThan(0);
      expect(size.x).toBeLessThan(size.z);
      expect(size.x).toBeLessThan(size.y);
      return size;
    }),
  );
  expect(sizes[0]!.x).toBeCloseTo(sizes[1]!.x, 7);
});

describe('base pack guns', () => {
  const firearms = registry;
  const { models } = firearms;
  const guns = [...models.values()].filter((m) => m.anchors?.muzzle);

  it.each(guns.map((m) => [m.id, m] as const))('%s is held muzzle forward, top up', async (_, def) => {
    const bytes = modFileBytes(def.file);
    const gltf = await new GLTFLoader().parseAsync(Uint8Array.from(bytes).buffer, '');
    if (gltf.parser.json.asset.generator === 'skelly gungen glb export') {
      expect(def.gun?.sight, `${def.id}: gun authoring tool exports need sight metadata`).toBeDefined();
    }
    const { held } = prepareModel(def, gltf.scene);
    held.updateMatrixWorld(true);
    // held > turned > offset: the offset group maps the file's coordinates into the hand's.
    const offset = held.children[0]!.children[0]!;
    const muzzle = new Vector3(...def.anchors!.muzzle!).applyMatrix4(offset.matrixWorld);
    // The files lie on their side; grip.turn stands them up, so the muzzle sits above the grip.
    expect(muzzle.z).toBeLessThan(-0.05);
    expect(muzzle.y).toBeGreaterThan(0.01);
    expect(Math.abs(muzzle.x)).toBeLessThan(0.02);
  });

  it('lays the debug AR model in piles', () => {
    const inventory = new Inventory(firearms);
    const { models: pileModels, bundle } = pileLayout(
      firearms,
      {
        pos: [0, 0, 0],
        items: [{ item: inventory.create('rifle_assault'), x: 0, y: 0, rotated: false }],
      },
      0.5,
    );
    expect(pileModels.map((model) => model.model)).toEqual(['rifle_assault']);
    expect(bundle).toEqual([]);
  });
});
