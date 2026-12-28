import { fabricGrain, fabricOf } from '@skelly/presentation/internal/render/fabricGrain.ts';
import { glowingCopy } from '@skelly/presentation/internal/render/itemEmissive.ts';
import { applyItemStateLook } from '@skelly/presentation/internal/render/itemStateLook.ts';
import { MaterialPatches } from '@skelly/presentation/internal/render/materialPatches.ts';
import {
  applyModelMaterials,
  modelMaterialWarmUp,
  partPictureWarmUp,
} from '@skelly/presentation/internal/render/modelMaterials.ts';
import { indexModelMaterials, prepareModel } from '@skelly/presentation/internal/render/models.ts';
import { partWear } from '@skelly/presentation/internal/render/partWear.ts';
import { skyAnchoredCopy } from '@skelly/presentation/internal/render/skyAnchor.ts';
import { VehicleFinishes } from '@skelly/presentation/internal/render/vehicleFinishes.ts';
import { MATERIALS } from '@skelly/thing-core/materials';
import {
  BoxGeometry,
  Group,
  InstancedMesh,
  type Loader,
  type Material,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  NormalBlending,
  type Object3D,
  SRGBColorSpace,
  Texture,
} from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { describe, expect, it, vi } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { thingModels } from './thingModels.ts';

const table = {
  fixture: {
    colour: [0.8, 0.4, 0.2] as [number, number, number],
    finish: { metallic: 0.3, roughness: 0.6 },
  },
};

it('prepares exported material references from shared content without losing the authored shade', () => {
  const [reference] = Object.entries(MATERIALS);
  if (!reference) {
    throw new Error('The shared material table has no fixture candidate');
  }
  const [materialId, definition] = reference;
  const material = new MeshStandardMaterial({
    color: 0xff_ff_ff,
    roughness: definition.finish.roughness === 0 ? 1 : 0,
    metalness: definition.finish.metallic === 0 ? 1 : 0,
  });
  const colourMultiplier = [0.5, 1, 0.25];
  material.userData = { materialId, colourMultiplier };
  const scene = new Group().add(new Mesh(new BoxGeometry(), material));
  prepareModel(
    { id: 'fixture', file: 'assets/models/fixture.glb', parts: { body: { massKg: 1, centreOfMass: [0, 0, 0] } } },
    scene,
  );
  const srgbToLinear = (value: number) => (value <= 0.040_45 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4);
  for (const [index, channel] of material.color.toArray().entries()) {
    expect(channel).toBeCloseTo(srgbToLinear(definition.colour[index]! * colourMultiplier[index]!));
  }
  expect(material.metalness).toBe(definition.finish.metallic);
  expect(material.roughness).toBe(definition.finish.roughness);
  const before = material.color.clone();
  applyModelMaterials(scene, MATERIALS);
  expect(material.color).toEqual(before);
});

it('draws a sheened material with its sheen, keeping one prepared copy per shared loaded material', () => {
  const sheened = {
    coated: {
      colour: [0.2, 0.2, 0.2] as [number, number, number],
      finish: { ...table.fixture.finish, sheen: { colour: [1, 0.5, 0] as [number, number, number], roughness: 0.4 } },
    },
  };
  const loaded = new MeshStandardMaterial();
  loaded.userData = { materialId: 'coated', colourMultiplier: [1, 1, 1] };
  const meshes = [new Mesh(new BoxGeometry(), loaded), new Mesh(new BoxGeometry(), loaded)];
  applyModelMaterials(new Group().add(...meshes), sheened);
  const [first, second] = meshes.map((mesh) => mesh.material);
  expect(first).toBeInstanceOf(MeshPhysicalMaterial);
  expect(second).toBe(first);
  const coated = first as MeshPhysicalMaterial;
  expect(coated.sheen).toBeGreaterThan(0);
  expect(coated.sheenRoughness).toBe(0.4);
  expect(coated.sheenColor.getHex(SRGBColorSpace)).toBe(0xff_80_00);
});

const MAP_KEY = /map$/i;

// What three.js keys a mesh's program on, short of scene-wide state (lights, fog, target, tone mapper). It includes
// the material's customProgramCacheKey(), which carries the keys of the patches applied to it.
const programKey = (mesh: Mesh, material: Material): string => {
  const fields = material as unknown as Record<string, unknown>;
  const maps = Object.keys(fields)
    .filter((key) => MAP_KEY.test(key) && fields[key])
    .map((key) => `${key}:${(fields[key] as Texture).channel}`)
    .sort();
  const { geometry } = mesh;
  return JSON.stringify([
    material.type,
    material.side,
    material.transparent || material.blending !== NormalBlending || material.alphaToCoverage,
    material.toneMapped,
    material.vertexColors,
    material.alphaTest > 0,
    material.alphaHash,
    material.premultipliedAlpha,
    material.dithering,
    fields.flatShading,
    fields.fog,
    Number(fields.sheen ?? 0) > 0,
    Number(fields.clearcoat ?? 0) > 0,
    maps,
    mesh instanceof InstancedMesh && mesh.instanceColor !== null,
    mesh.constructor.name,
    ['normal', 'tangent', 'color'].map((name) => geometry.getAttribute(name)?.itemSize),
    Object.keys(geometry.morphAttributes).sort(),
    Object.keys(material.defines ?? {}).sort(),
    material.customProgramCacheKey(),
    fabricOf(material) !== undefined,
  ]);
};

it('warm-up stand-ins share a program with every material the pack models draw, lit or not, held, piled or fitted', async () => {
  const imageLoader = {
    isImageBitmapLoader: true,
    load(_url: string, onLoad: (image: ImageBitmap) => void) {
      onLoad({ width: 8, height: 8 } as ImageBitmap);
    },
  };
  Object.defineProperty(globalThis, 'self', { configurable: true, value: globalThis });
  // Embedded images bypass the manager's handlers, and node has no image decoder, so the parser's own
  // texture loader is stubbed; otherwise textured materials would load without their map.
  const loader = new GLTFLoader().register((parser) => {
    (parser as unknown as { textureLoader: Loader }).textureLoader = imageLoader as unknown as Loader;
    return { name: 'stub_images' };
  });
  const files = thingModels().map(({ glb }) => glb);
  expect(files).not.toHaveLength(0);
  const scenes = await Promise.all(
    files.map(async (glb) => (await loader.parseAsync(Uint8Array.from(glb).buffer, '')).scene),
  );
  const meshes: Mesh[] = [];
  for (const scene of scenes) {
    applyModelMaterials(scene, MATERIALS);
    scene.traverse((object) => object instanceof Mesh && meshes.push(object));
  }
  const drawn = meshes.flatMap((mesh) =>
    (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).flatMap((material: Material) => [
      [mesh, material] as const,
      ...(material instanceof MeshStandardMaterial ? [[mesh, glowingCopy(material, 0xff_00_00, 2)] as const] : []),
    ]),
  );
  const fitted = meshes.flatMap((mesh) =>
    (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).map(
      (material: Material) => [mesh, skyAnchoredCopy(material)] as const,
    ),
  );
  for (const scene of [
    { instanced: false, skyAnchored: false },
    { instanced: true, skyAnchored: true },
  ]) {
    const warm = modelMaterialWarmUp(scene).children as Mesh[];
    expect(warm.every((mesh) => !mesh.visible)).toBe(true);
    const warmed = new Set(warm.map((mesh) => programKey(mesh, mesh.material as Material)));
    const keys = [
      ...drawn.flatMap(([mesh, material]) =>
        (scene.instanced ? [mesh, new InstancedMesh(mesh.geometry, material, 1)] : [mesh]).map((shown) =>
          programKey(shown, material),
        ),
      ),
      ...(scene.skyAnchored ? fitted.map(([mesh, material]) => programKey(mesh, material)) : []),
    ];
    expect([...new Set(keys)].filter((key) => !warmed.has(key))).toEqual([]);
  }
  const patches = new MaterialPatches();
  const finishes = new VehicleFinishes({ texture: new Texture(), update: vi.fn() }, 0.25, patches);
  finishes.setEnabled(true);
  const finishedMeshes = meshes.map((mesh) => mesh.clone());
  const finishedModel = new Group().add(...finishedMeshes);
  finishes.dress(finishedModel);
  expect(finishedMeshes.some((mesh) => Number((mesh.material as MeshPhysicalMaterial).clearcoat ?? 0) > 0)).toBe(true);
  // Vehicles draw sky-anchored copies of what they are dressed in.
  for (const mesh of finishedMeshes) {
    mesh.material = Array.isArray(mesh.material) ? mesh.material.map(skyAnchoredCopy) : skyAnchoredCopy(mesh.material);
  }
  const warmUp = modelMaterialWarmUp({
    instanced: false,
    skyAnchored: true,
    finishedVariants: finishes.warmUpVariants,
  });
  patches.apply(warmUp);
  patches.apply(finishedModel);
  const warmedFinishes = new Set(
    (warmUp.children as Mesh[]).map((mesh) => programKey(mesh, mesh.material as Material)),
  );
  const finishedKeys = finishedMeshes.flatMap((mesh) =>
    (Array.isArray(mesh.material) ? mesh.material : [mesh.material]).map((material: Material) =>
      programKey(mesh, material),
    ),
  );
  expect([...new Set(finishedKeys)].filter((key) => !warmedFinishes.has(key))).toEqual([]);
});

it('warm-up stand-ins share a program with every marked vehicle part, fitted, piled, held and finished', async () => {
  const registry = baseRegistry();
  const parts = new Set([...registry.items.values()].flatMap((def) => (def.vehicle && def.model ? [def.model] : [])));
  const sources = thingModels().filter(({ id }) => parts.has(id));
  expect(sources).not.toHaveLength(0);
  const loader = new GLTFLoader();
  const patches = new MaterialPatches();
  patches.add(fabricGrain);
  patches.add(partWear);
  const finishes = new VehicleFinishes({ texture: new Texture(), update: vi.fn() }, 0.25, patches);
  finishes.setEnabled(true);
  const keysOf = (root: Object3D): string[] => {
    patches.apply(root);
    const keys: string[] = [];
    root.traverse((object) => {
      if (object instanceof Mesh) {
        for (const material of [object.material].flat() as Material[]) {
          keys.push(programKey(object, material));
        }
      }
    });
    return keys;
  };
  const anchored = (root: Object3D): Object3D => {
    root.traverse((object) => {
      if (object instanceof Mesh) {
        const copies = [object.material].flat().map(skyAnchoredCopy);
        object.material = Array.isArray(object.material) ? copies : copies[0]!;
      }
    });
    return root;
  };
  const loose = new Group();
  const fitted = new Group();
  const coated = new Group();
  const loaded = await Promise.all(
    sources.map(async ({ id, glb }) => ({ id, gltf: await loader.parseAsync(Uint8Array.from(glb).buffer, '') })),
  );
  for (const { id, gltf } of loaded) {
    const { scene } = gltf;
    indexModelMaterials(gltf);
    prepareModel(registry.models.get(id)!, scene);
    const look = { model: id, state: { marks: { offsets: [1, 2] as const, band: 0 } }, slots: [], hidden: [], key: '' };
    applyItemStateLook(scene, look as never, registry);
    const finished = scene.clone();
    finishes.dress(finished);
    loose.add(scene);
    fitted.add(anchored(scene.clone()));
    coated.add(anchored(finished));
  }
  const missing = (keys: string[], scene: { instanced: boolean; skyAnchored: boolean }) => {
    const warm = modelMaterialWarmUp({ ...scene, finishedVariants: finishes.warmUpVariants });
    const warmed = new Set(keysOf(warm));
    return [...new Set(keys)].filter((key) => !warmed.has(key));
  };
  expect(missing(keysOf(loose), { instanced: false, skyAnchored: false })).toEqual([]);
  // The Work on picture draws the parts loose, on a renderer that warms only these stand-ins.
  const pictured = new Set(keysOf(partPictureWarmUp()));
  expect([...new Set(keysOf(loose))].filter((key) => !pictured.has(key))).toEqual([]);
  expect(
    missing([...keysOf(loose), ...keysOf(fitted), ...keysOf(coated)], { instanced: true, skyAnchored: true }),
  ).toEqual([]);
});

describe('material reference validation', () => {
  it('rejects unknown material IDs and malformed colour multipliers', () => {
    for (const metadata of [
      { materialId: 'unknown', colourMultiplier: [1, 1, 1] },
      { materialId: 'fixture', colourMultiplier: [1, 1] },
      { materialId: 'fixture' },
      { colourMultiplier: [1, 1, 1] },
    ]) {
      const material = new MeshStandardMaterial();
      material.userData = metadata;
      expect(() => applyModelMaterials(new Group().add(new Mesh(new BoxGeometry(), material)), table)).toThrow();
    }
  });

  it('rejects fabric extras on a material outside the library that name no known kind or lack a grain', () => {
    for (const fabric of [
      { kind: 'satin', grain: 0.002, relief: 0.5, noise: 0.1, crease: 0.2, fold: 0.07 },
      { kind: 'woven', relief: 0.5, noise: 0.1, crease: 0.2, fold: 0.07 },
    ]) {
      const material = new MeshStandardMaterial();
      material.userData = { fabric };
      expect(() => applyModelMaterials(new Group().add(new Mesh(new BoxGeometry(), material)), table)).toThrow(
        'unusable fabric extras',
      );
    }
  });
});
