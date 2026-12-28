import { FABRIC_KINDS, type MaterialDef, MaterialReferenceSchema, surfaceOf } from '@skelly/thing-core/materials';
import {
  BufferGeometry,
  DataTexture,
  DoubleSide,
  Float32BufferAttribute,
  FrontSide,
  Group,
  InstancedMesh,
  type Material,
  Mesh,
  MeshPhysicalMaterial,
  MeshStandardMaterial,
  type Object3D,
  SRGBColorSpace,
} from 'three';
import { parse } from 'valibot';
import { checkFabric } from './fabricGrain.ts';
import { glowingCopy } from './itemEmissive.ts';
import { markSurface, STAND_IN_RECIPE } from './partWear.ts';
import { skyAnchoredCopy } from './skyAnchor.ts';
import { freezeMatrices } from './staticMatrices.ts';

/** Three.js's own copy cannot cross from standard to physical: it reads physical fields the source lacks. */
export const physicalCopy = (material: MeshStandardMaterial): MeshPhysicalMaterial => {
  const physical = new MeshPhysicalMaterial({
    name: material.name,
    color: material.color,
    map: material.map,
    side: material.side,
    vertexColors: material.vertexColors,
    flatShading: material.flatShading,
    roughness: material.roughness,
    metalness: material.metalness,
    opacity: material.opacity,
    transparent: material.transparent,
    depthWrite: material.depthWrite,
  });
  physical.userData = material.userData;
  return physical;
};

/** Only the physical material draws a sheen, so a sheened definition swaps the loader's standard one for it. */
const sheenable = (material: MeshStandardMaterial): MeshPhysicalMaterial =>
  material instanceof MeshPhysicalMaterial ? material : physicalCopy(material);

export type Coat = NonNullable<MaterialDef['finish']['clearcoat']>;

/** Kept in user data, which every copy of a material carries, so a paint's coat, or its lack of one, travels with it. */
const COAT = 'clearcoat';

/** The clear coat of the library entry `material` wears, which only vehicle finishes draw. */
export const coatOf = (material: Material): Coat | undefined => material.userData[COAT] as Coat | undefined;

/** Draws a library entry on `loaded`, the one way an authored material and a painted copy both get their surface. */
const surfaced = (
  loaded: MeshStandardMaterial,
  definition: MaterialDef,
  colourMultiplier: readonly [number, number, number],
): MeshStandardMaterial => {
  const { opacity, transparent, depthWrite, sheen, clearcoat } = surfaceOf(definition.finish);
  const material = sheen ? sheenable(loaded) : loaded;
  if (sheen && material instanceof MeshPhysicalMaterial) {
    material.sheen = 1;
    material.sheenColor.setRGB(...sheen.colour, SRGBColorSpace);
    material.sheenRoughness = sheen.roughness;
  }
  material.color.setRGB(
    definition.colour[0] * colourMultiplier[0],
    definition.colour[1] * colourMultiplier[1],
    definition.colour[2] * colourMultiplier[2],
    SRGBColorSpace,
  );
  material.metalness = definition.finish.metallic;
  material.roughness = definition.finish.roughness;
  material.opacity = opacity;
  material.transparent = transparent;
  material.depthWrite = depthWrite;
  if (clearcoat) {
    material.userData[COAT] = clearcoat;
  } else {
    delete material.userData[COAT];
  }
  // A painted copy draws its new finish's grain, not the one the export wrote in the extras.
  material.userData.fabric = definition.finish.fabric;
  return material;
};

/**
 * A copy of `material` wearing a library entry whole. It starts from a plain standard copy, so an authored sheen
 * doesn't outlast a finish that has none.
 */
export const paintedCopy = (material: MeshStandardMaterial, definition: MaterialDef): MeshStandardMaterial =>
  surfaced(new MeshStandardMaterial().copy(material), definition, [1, 1, 1]);

const applyMaterial = (loaded: Material, table: Readonly<Record<string, MaterialDef>>): Material => {
  if (!(Object.hasOwn(loaded.userData, 'materialId') || Object.hasOwn(loaded.userData, 'colourMultiplier'))) {
    checkFabric(loaded);
    return loaded;
  }
  const { materialId, colourMultiplier } = parse(MaterialReferenceSchema, {
    materialId: loaded.userData.materialId,
    colourMultiplier: loaded.userData.colourMultiplier,
  });
  const definition = Object.hasOwn(table, materialId) ? table[materialId] : undefined;
  if (!(definition && loaded instanceof MeshStandardMaterial)) {
    throw new Error(`Unsupported model material ${materialId}`);
  }
  return surfaced(loaded, definition, colourMultiplier);
};

export const applyModelMaterials = (scene: Object3D, table: Readonly<Record<string, MaterialDef>>): void => {
  // Meshes that shared a loaded material keep sharing its prepared one.
  const prepared = new Map<Material, Material>();
  const prepare = (material: Material): Material => {
    let result = prepared.get(material);
    if (result === undefined) {
      result = applyMaterial(material, table);
      prepared.set(material, result);
    }
    return result;
  };
  scene.traverse((object) => {
    if (object instanceof Mesh) {
      object.material = Array.isArray(object.material) ? object.material.map(prepare) : prepare(object.material);
    }
  });
};

/** A sheened stand-in; all fabric kinds and grain numbers share its program. */
const fabricStandIn = (kind: (typeof FABRIC_KINDS)[number]): MeshPhysicalMaterial => {
  const material = new MeshPhysicalMaterial({ sheen: 1 });
  material.userData.fabric = { kind, grain: 1, relief: 0, noise: 0, crease: 0, fold: 1 };
  return material;
};

/**
 * The forms vehicle parts' models come in: opaque, glass and cloth, all one-sided and untextured. Another form
 * compiles on first draw.
 */
const partForms = (): MeshStandardMaterial[] => [
  new MeshStandardMaterial(),
  new MeshStandardMaterial({ transparent: true }),
  fabricStandIn(FABRIC_KINDS[0]),
];

// Exported models carry positions and normals, and three.js keys a program on both.
const standInGeometry = (position: number[], normal: number[]): BufferGeometry =>
  new BufferGeometry()
    .setAttribute('position', new Float32BufferAttribute(position, 3))
    .setAttribute('normal', new Float32BufferAttribute(normal, 3));

/**
 * One mesh for each program a drawing of vehicle parts away from the world takes: every form, bare and marked, with
 * no sky anchor and no coat. A renderer of its own draws them once, so each holds a triangle.
 */
export const partPictureWarmUp = (): Group => {
  const geometry = standInGeometry([0, 0, 0, 1, 0, 0, 0, 1, 0], [0, 0, 1, 0, 0, 1, 0, 0, 1]);
  const marked = partForms();
  for (const material of marked) {
    markSurface(material, STAND_IN_RECIPE);
  }
  const group = new Group();
  for (const material of [...partForms(), ...marked]) {
    group.add(new Mesh(geometry, material));
  }
  return group;
};

/**
 * Hidden meshes holding one material for each shader program variant an exported model's material takes, so the
 * scene's warm-up compiles them before any model has loaded. A model material varies the program only by see-through,
 * double-sidedness, a colour texture, a sheen and fabric grain (colour, finish, grain kind, grain numbers and texels are
 * uniforms), and a lit item's glow adds its own. Fabric warms only opaque and one-sided, the form models wear it in,
 * because extra program variants are costly to compile. `instanced` adds the instanced copies ground piles draw with,
 * `skyAnchored` the sky-anchored copies vehicles draw with, and `finishedVariants` the finished copies vehicles draw
 * with while that option is on, anchored as vehicles anchor them, so turning it on compiles nothing. Finished copies
 * come from the base variants only, because the modelMaterials test refuses a finish that has a fabric. Content outside
 * these variants compiles on first draw, which `packages/deadvox/test/modelMaterials.test.ts` checks the pack against.
 */
export const modelMaterialWarmUp = ({
  instanced,
  skyAnchored,
  finishedVariants,
}: {
  instanced: boolean;
  skyAnchored: boolean;
  finishedVariants?: ((plain: MeshStandardMaterial) => readonly Material[]) | undefined;
}): Group => {
  const texture = new DataTexture(new Uint8Array([255, 255, 255, 255]), 1, 1);
  const base = [false, true].flatMap((transparent) =>
    [FrontSide, DoubleSide].flatMap((side) => [
      ...[null, texture].map((map) => new MeshStandardMaterial({ transparent, side, map })),
      new MeshPhysicalMaterial({ transparent, side, sheen: 1 }),
    ]),
  );
  const variants = [...base, fabricStandIn(FABRIC_KINDS[0])];
  const geometry = standInGeometry([], []);
  const meshes: Mesh[] = variants.flatMap((plain) =>
    [plain, glowingCopy(plain, 0xff_ff_ff, 1)].flatMap((material) =>
      instanced
        ? [new Mesh(geometry, material), new InstancedMesh(geometry, material, 1)]
        : [new Mesh(geometry, material)],
    ),
  );
  if (skyAnchored) {
    meshes.push(...variants.map((plain) => new Mesh(geometry, skyAnchoredCopy(plain))));
  }
  for (const material of finishedVariants ? base.flatMap(finishedVariants) : []) {
    meshes.push(new Mesh(geometry, skyAnchoredCopy(material)));
  }
  const parts = partForms();
  for (const material of parts) {
    markSurface(material, STAND_IN_RECIPE);
    meshes.push(new Mesh(geometry, material));
    if (skyAnchored) {
      meshes.push(new Mesh(geometry, skyAnchoredCopy(material)));
    }
  }
  // Paint and glass take a coat; cloth does not.
  for (const material of finishedVariants ? parts.slice(0, 2).flatMap(finishedVariants) : []) {
    meshes.push(new Mesh(geometry, skyAnchoredCopy(material)));
  }
  const group = new Group();
  for (const mesh of meshes) {
    mesh.receiveShadow = true;
    mesh.visible = false;
    group.add(mesh);
  }
  freezeMatrices(group);
  return group;
};
