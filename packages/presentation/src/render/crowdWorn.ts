import type { Inventory, Item } from '@skelly/engine/inventory';
import { wornFigureFit } from '@skelly/engine/pose';
import {
  BackSide,
  type BufferGeometry,
  type DataTexture,
  DoubleSide,
  FrontSide,
  Group,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  type Material,
  Mesh,
  MeshDepthMaterial,
  MeshDistanceMaterial,
  type Side,
  Sphere,
} from 'three';
import { CROWD_VERTEX_DECLARATIONS } from './crowd.ts';
import { cachedWearFit, type FitBody, type FittedPart } from './crowdWearFit.ts';
import { patchHeightFog } from './heightFog.ts';
import { disposeItemState } from './itemStateLook.ts';
import type { ModelLibrary } from './models.ts';
import { SHADOW_CROWD_LAYER } from './shadowFlags.ts';
import { drawnModels, wornEntries, wornPart } from './wornModels.ts';

export interface CrowdWardrobe {
  readonly inventory: Pick<Inventory, 'registry' | 'version'>;
  readonly models: Pick<ModelLibrary, 'version' | 'has' | 'partLook'>;
}

type Worn = Readonly<Record<string, Item | undefined>>;
interface Wearer {
  readonly worn: Worn;
  version: number;
  pending: string[];
  modelVersion: number;
  key: string;
  instances: Instance[];
  revealed: boolean;
  reach: number;
}
interface Instance extends FittedPart {
  row: number;
  batch: Batch;
  wearer: Wearer;
  mirrored: boolean;
}
interface Pass {
  meshes: Mesh<InstancedBufferGeometry>[];
  attributes: InstancedBufferAttribute;
}
interface Batch {
  readonly instances: Set<Instance>;
  readonly colour: Pass;
  /** Mirrored placements turn the faces' winding over, so they draw apart with the culled side swapped. */
  readonly mirrored: Pass;
  readonly shadows: Pass[];
  readonly bounds: Sphere;
  dirty: boolean;
}

// The affine fit needs only three rows. Its spare row carries the pose address,
// so all parts of a look can share one instance buffer, even across skeletons.
const declarations = /* glsl */ `
${CROWD_VERTEX_DECLARATIONS}
attribute mat4 wearFit;
#define crowdSlot wearFit[0].w
mat4 wearBone() { return crowdBoneMatrix(crowdSlot, wearFit[1].w); }
`;
const begin = /* glsl */ `
vec3 transformed = (wearBone() * vec4(mat3(wearFit) * position + wearFit[3].xyz, 1.0)).xyz;
`;
const normals = /* glsl */ `
#include <beginnormal_vertex>
objectNormal = mat3(wearBone()) * transpose(inverse(mat3(wearFit))) * objectNormal * wearFit[2].w;
`;

const posedMaterial = (material: Material, texture: DataTexture, colour: boolean): Material => {
  // One shadow pass draws plain and mirrored placements together, so it keeps both sides.
  material.shadowSide = DoubleSide;
  material.userData.capsuleCrowd = true;
  material.customProgramCacheKey = () => 'crowd-worn';
  material.onBeforeCompile = (shader) => {
    if (colour) {
      patchHeightFog(shader, 'mob');
    }
    shader.uniforms.crowdBoneTexture = { value: texture };
    shader.vertexShader = `${declarations}\n${shader.vertexShader}`
      .replace('#include <beginnormal_vertex>', normals)
      .replace('#include <begin_vertex>', begin);
  };
  return material;
};

const flipped: Record<Side, Side> = { [FrontSide]: BackSide, [BackSide]: FrontSide, [DoubleSide]: DoubleSide };

const attributes = (capacity: number) => new InstancedBufferAttribute(new Float32Array(16 * capacity), 16);
const pass = (): Pass => ({ meshes: [], attributes: attributes(1) });

/** Packs the batch's drawn instances into `target`: the selected rows, or else those of one handedness. */
const pack = (batch: Batch, target: Pass, drawn: { selected: ReadonlySet<number> } | { mirrored: boolean }): void => {
  if (target.attributes.count < batch.instances.size) {
    target.attributes = attributes(2 ** Math.ceil(Math.log2(batch.instances.size)));
    for (const mesh of target.meshes) {
      mesh.geometry.dispose();
      mesh.geometry.setAttribute('wearFit', target.attributes);
    }
  }
  let count = 0;
  for (const { row, wearer, matrix, bone, mirrored } of batch.instances) {
    if (!wearer.revealed || ('selected' in drawn ? !drawn.selected.has(row) : drawn.mirrored !== mirrored)) {
      continue;
    }
    const offset = count * 16;
    count += 1;
    matrix.toArray(target.attributes.array, offset);
    target.attributes.array[offset + 3] = row;
    target.attributes.array[offset + 7] = bone;
    target.attributes.array[offset + 11] = mirrored ? -1 : 1;
  }
  target.attributes.needsUpdate = true;
  for (const mesh of target.meshes) {
    mesh.geometry.instanceCount = count;
    mesh.visible = count > 0;
  }
};

const disposeBatch = (batch: Batch) => {
  for (const mesh of [...batch.colour.meshes, ...batch.mirrored.meshes]) {
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      material.dispose();
    }
  }
  for (const source of [batch.colour, batch.mirrored, ...batch.shadows]) {
    for (const mesh of source.meshes) {
      mesh.removeFromParent();
      mesh.geometry.dispose();
    }
  }
};

export class CrowdWorn {
  readonly group = new Group();
  private readonly batches = new Map<string, Batch>();
  private shadowSlots = 1;
  private readonly wearers = new Map<number, Wearer>();
  private readonly wardrobe: CrowdWardrobe;
  private readonly texture: DataTexture;
  private readonly depth = new MeshDepthMaterial();
  private readonly distance = new MeshDistanceMaterial();

  constructor(wardrobe: CrowdWardrobe, texture: DataTexture) {
    this.wardrobe = wardrobe;
    this.texture = texture;
    posedMaterial(this.depth, texture, false);
    posedMaterial(this.distance, texture, false);
  }

  private addMesh(target: Pass, source: BufferGeometry, material: Material | Material[], shadow: boolean) {
    const geometry = new InstancedBufferGeometry();
    for (const [name, attribute] of Object.entries(source.attributes)) {
      geometry.setAttribute(name, attribute);
    }
    geometry.setAttribute('wearFit', target.attributes);
    geometry.setIndex(source.index);
    geometry.groups = source.groups;
    geometry.drawRange = source.drawRange;
    const mesh = new Mesh(geometry, material);
    mesh.visible = false;
    mesh.frustumCulled = false;
    mesh.receiveShadow = !shadow;
    if (shadow) {
      mesh.castShadow = true;
      mesh.layers.set(SHADOW_CROWD_LAYER);
      mesh.customDepthMaterial = this.depth;
      mesh.customDistanceMaterial = this.distance;
    }
    target.meshes.push(mesh);
    this.group.add(mesh);
  }

  private batchFor(look: ReturnType<typeof wornEntries>[number]['look']): Batch | undefined {
    const existing = this.batches.get(look.key);
    if (existing) {
      return existing;
    }
    const model = wornPart(this.wardrobe.models, look, this.wardrobe.inventory.registry);
    if (!model) {
      return;
    }
    const colour = pass();
    const mirrored = pass();
    const bounds = new Sphere();
    model.updateMatrixWorld(true);
    const copy = (mirror: boolean) => (material: Material) => {
      const posed = posedMaterial(material.clone(), this.texture, true);
      if (mirror) {
        posed.side = flipped[posed.side];
      }
      return posed;
    };
    // The batch draws its own copies, so the dressed model goes whether or not they are all made.
    try {
      model.traverseVisible((node) => {
        if (node instanceof Mesh) {
          const source: BufferGeometry = node.geometry.clone().applyMatrix4(node.matrixWorld);
          source.computeBoundingSphere();
          bounds.union(source.boundingSphere!);
          for (const [target, mirror] of [
            [colour, false],
            [mirrored, true],
          ] as const) {
            const materials = Array.isArray(node.material)
              ? node.material.map(copy(mirror))
              : copy(mirror)(node.material);
            this.addMesh(target, source, materials, false);
          }
        }
      });
    } finally {
      disposeItemState(model);
    }
    const batch: Batch = { colour, mirrored, shadows: [], bounds, instances: new Set(), dirty: true };
    this.ensureShadows(batch);
    this.batches.set(look.key, batch);
    return batch;
  }

  sync(row: number, body: FitBody, worn: Worn): void {
    const { inventory, models } = this.wardrobe;
    const previous = this.wearers.get(row);
    if (previous?.worn === worn && previous.version === inventory.version) {
      if (previous.pending.length === 0 || previous.modelVersion === models.version) {
        return;
      }
      previous.modelVersion = models.version;
      if (!previous.pending.some((id) => models.has(id))) {
        return;
      }
    }
    if (Object.keys(worn).length === 0) {
      this.free(row);
      return;
    }
    const { registry } = inventory;
    const under = wornFigureFit(registry, worn);
    const pending: string[] = [];
    const entries = Object.entries(worn).flatMap(([slot, item]) => {
      const bindings = registry.wearSlots.get(slot)?.crowdFit;
      if (!(item && bindings)) {
        return [];
      }
      return wornEntries(registry, item, under).flatMap((drawn) => {
        const fit = bindings[drawn.entry.frame];
        const fitted = fit && cachedWearFit(body, fit, drawn.entry);
        if (!fitted) {
          return [];
        }
        const missing = drawnModels(drawn).filter((id) => !models.has(id));
        pending.push(...missing);
        return missing.length > 0 ? [] : [{ slot, drawn, fitted }];
      });
    });
    const key = JSON.stringify(entries.map(({ slot, drawn }) => [slot, drawn.entry, drawn.look.key]));
    const stamp = { version: inventory.version, modelVersion: models.version, pending };
    if (previous?.worn === worn && previous.key === key) {
      Object.assign(previous, stamp);
      return;
    }
    this.free(row);
    const wearer: Wearer = { worn, key, ...stamp, instances: [], revealed: true, reach: 0 };
    this.wearers.set(row, wearer);
    for (const { drawn, fitted } of entries) {
      const batch = this.batchFor(drawn.look);
      if (batch) {
        const instance = { ...fitted, wearer, batch, row, mirrored: fitted.matrix.determinant() < 0 };
        const sphere = batch.bounds.clone().applyMatrix4(fitted.matrix);
        wearer.reach = Math.max(wearer.reach, (sphere.center.length() + sphere.radius) * body.scale);
        wearer.instances.push(instance);
        batch.instances.add(instance);
        batch.dirty = true;
      }
    }
  }

  reveal(row: number, revealed: boolean) {
    const wearer = this.wearers.get(row);
    if (wearer && wearer.revealed !== revealed) {
      wearer.revealed = revealed;
      for (const { batch } of wearer.instances) {
        batch.dirty = true;
      }
    }
  }

  shadowKey(row: number) {
    return this.wearers.get(row)?.key;
  }
  reach(row: number) {
    return this.wearers.get(row)?.reach ?? 0;
  }

  free(row: number) {
    const wearer = this.wearers.get(row);
    if (wearer) {
      for (const instance of wearer.instances) {
        instance.batch.instances.delete(instance);
        instance.batch.dirty = true;
      }
      this.wearers.delete(row);
    }
  }

  flush() {
    for (const [key, batch] of this.batches) {
      if (batch.instances.size === 0) {
        disposeBatch(batch);
        this.batches.delete(key);
      } else if (batch.dirty) {
        pack(batch, batch.colour, { mirrored: false });
        pack(batch, batch.mirrored, { mirrored: true });
        batch.dirty = false;
      }
    }
  }

  // The flat caster scan precedes selection, including the frame a late look first appears.
  private ensureShadows(batch: Batch) {
    while (batch.shadows.length < this.shadowSlots) {
      const shadow = pass();
      for (const mesh of batch.colour.meshes) {
        this.addMesh(shadow, mesh.geometry, mesh.material, true);
      }
      batch.shadows.push(shadow);
    }
  }

  reserveShadowSlots(slots: number) {
    this.shadowSlots = Math.max(this.shadowSlots, slots);
    for (const batch of this.batches.values()) {
      this.ensureShadows(batch);
    }
  }

  selectShadowCasters(slot: number, selected: ReadonlySet<number>) {
    for (const batch of this.batches.values()) {
      for (const shadow of batch.shadows) {
        for (const mesh of shadow.meshes) {
          mesh.visible = false;
        }
      }
      pack(batch, batch.shadows[slot]!, { selected });
    }
  }

  dispose() {
    for (const batch of this.batches.values()) {
      disposeBatch(batch);
    }
    this.batches.clear();
    this.wearers.clear();
    this.depth.dispose();
    this.distance.dispose();
  }
}
