import type { ModelDef, Registry } from '@skelly/engine/content';
import { Color, type Material, Mesh, MeshStandardMaterial, type Object3D } from 'three';
import { glowingCopy } from './itemEmissive.ts';
import type { ItemLook, ItemStateLook } from './itemLook.ts';
import { paintedCopy } from './modelMaterials.ts';

/** A material or geometry private to one decorated model; never a library's. */
interface StateResource {
  dispose: () => void;
}
const owned = new WeakSet<StateResource>();
type Acquire = <T extends StateResource>(resource: T) => T;
const release = (resource: StateResource): void => {
  if (owned.delete(resource)) {
    resource.dispose();
  }
};
/** Marks a state copy in its user data, which three.js carries into every clone of the copy. */
const STATE_LOOK = 'stateLook';
/** What `material` draws: the same for copies a state look made alike, and any other material's own. */
export const materialLook = (material: Material): string => material.userData[STATE_LOOK] ?? material.uuid;
/** A loaded file's own extras land in the user data too, so a material is loaded without the mark. */
export const forgetStateLook = (material: Material): void => {
  delete material.userData[STATE_LOOK];
};
export const fittedStateGroup = (slot: string): string => `item-slot:${slot}`;

const tintFor = (material: Material, model: ModelDef, state: ItemStateLook, registry: Registry) => {
  const presentation = model.itemPresentation;
  if (!presentation || state.wear === undefined) {
    return;
  }
  const index = material.userData.itemMaterialIndex as number;
  const classId = presentation.materials[index];
  const band = registry.itemWear.get(presentation.wear)?.bands[state.wear];
  const tint = classId === undefined ? undefined : band?.tints[classId];
  if (!tint) {
    throw new Error(`Missing item material class or wear tint in model ${model.id}`);
  }
  return tint;
};

/** One part's decoration: what it shows, and where its private copies are recorded. */
interface Dressing {
  readonly model: ModelDef;
  readonly state: ItemStateLook;
  readonly registry: Registry;
  readonly acquire: Acquire;
}

const copyMaterial = (material: Material, { model, state, registry, acquire }: Dressing): Material => {
  if (!(material instanceof MeshStandardMaterial)) {
    return material;
  }
  const tint = tintFor(material, model, state, registry);
  const glowing = state.on && state.supply !== 'absent' && material.name === model.emissiveMaterial;
  const glow = glowing ? state.glow : undefined;
  // The mark names the material's paint area; a copy has one finish for all its areas until #2106.
  const finish = typeof material.userData.paintable === 'string' ? state.finish : undefined;
  if (!(tint || glow || finish)) {
    return material;
  }
  const painted = finish ? paintedCopy(material, finish) : material;
  let copy: MeshStandardMaterial;
  if (glow) {
    copy = acquire(glowingCopy(painted, glow.color, glow.intensity));
    // The paint copy only fed the glow copy.
    if (finish) {
      painted.dispose();
    }
  } else {
    copy = acquire(finish ? painted : material.clone());
  }
  // Wear draws over the paint.
  if (tint) {
    copy.color.lerp(new Color(tint.color), tint.mix);
  }
  // Everything done to `material` above, so copies that come out alike can be told (`materialLook`).
  copy.userData = { ...copy.userData, [STATE_LOOK]: JSON.stringify([materialLook(material), finish, glow, tint]) };
  return copy;
};

const fillPiece = (part: Object3D, name: string): Object3D | undefined => {
  let found = part.getObjectByName(name);
  part.traverse((object) => {
    if (object.userData.itemNodeName === name) {
      found = object;
    }
  });
  return found;
};

const applyPart = (part: Object3D, dressing: Dressing): void => {
  const { model, state } = dressing;
  const visit = (object: Object3D): void => {
    if (object !== part && object.name.startsWith('item-slot:')) {
      return;
    }
    if (object instanceof Mesh) {
      const copy = (material: Material) => copyMaterial(material, dressing);
      object.material = Array.isArray(object.material) ? object.material.map(copy) : copy(object.material);
    }
    for (const child of object.children) {
      visit(child);
    }
  };
  visit(part);
  const supply = model.itemPresentation?.supply;
  if (supply?.kind === 'fill' && typeof state.supply === 'number') {
    const fill = fillPiece(part, supply.piece);
    const band = supply.bands[state.supply];
    if (fill && band) {
      fill.scale[supply.axis] *= band.scale;
      fill.visible = band.scale > 0;
    }
  }
};

/**
 * Each part owns its copies: tinting a fitted light must not tint its parent or the model library. A failure releases
 * every copy made so far, attached or not, so the caller has only its own model to drop.
 */
export const applyItemStateLook = (root: Object3D, look: ItemLook, registry: Registry): void => {
  const acquired: StateResource[] = [];
  const acquire: Acquire = (resource) => {
    owned.add(resource);
    acquired.push(resource);
    return resource;
  };
  const apply = (part: Object3D, modelId: string, state: ItemStateLook | undefined): void => {
    const model = registry.models.get(modelId);
    if (state && model) {
      applyPart(part, { model, state, registry, acquire });
    }
  };
  try {
    apply(root, look.model, look.state);
    for (const slot of look.slots) {
      const part = root.getObjectByName(fittedStateGroup(slot.slot));
      if (part && slot.model) {
        apply(part, slot.model, slot.state);
      }
    }
  } catch (error) {
    for (const resource of acquired) {
      release(resource);
    }
    throw error;
  }
};

/**
 * Releases the state-owned materials under `root`, never shared library or flame materials, and keeps its private
 * geometry: for a drawing that hands its geometry on to copies of other materials.
 */
export const disposeItemStateMaterials = (root: Object3D): void => {
  root.traverse((object) => {
    if (object instanceof Mesh) {
      for (const material of Array.isArray(object.material) ? object.material : [object.material]) {
        release(material);
      }
    }
  });
};

/** Releases everything state-owned under `root`, when the model itself is dropped. */
export const disposeItemState = (root: Object3D): void => {
  disposeItemStateMaterials(root);
  root.traverse((object) => {
    if (object instanceof Mesh) {
      release(object.geometry);
    }
  });
};
