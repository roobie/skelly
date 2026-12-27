// Item models (`packages/deadvox/DESIGN.md`, "Piles and item models"): glTF binaries in the base pack, loaded once
// with three.js's GLTFLoader. Each is prepared twice: on the ground as it rests, centred
// over the origin, for piles; and held at its grip in the data-selected pose.
// Until a model has loaded, or if it can't, its items show as if they had none.

import type { ModelDef, Registry } from '@skelly/engine/content';
import { attachmentFrame } from '@skelly/engine/pose';
import { MATERIALS } from '@skelly/thing-core/materials';
import {
  Bone,
  Box3,
  BufferAttribute,
  type BufferGeometry,
  Group,
  type LoadingManager,
  type Material,
  MathUtils,
  Matrix4,
  Mesh,
  Object3D,
  SkinnedMesh,
  Vector3,
} from 'three';
import { type GLTF, GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { clone as cloneSkeleton } from 'three/addons/utils/SkeletonUtils.js';
import { bundledAssetUrl, type PackAssetFiles } from '../presentation/bundledAssets.ts';
import { asParseFailure, type Cancel, type FetchRetry, retrying } from './fetchRetry.ts';
import { type ActionPartPath, actionPartPaths, cloneHeldModel, type HeldModel, namedNodes } from './firearmModel.ts';
import { compositionKey, type ItemLook, type ItemLookSlot } from './itemLook.ts';
import { fittedStateGroup, forgetStateLook } from './itemStateLook.ts';
import { applyModelMaterials } from './modelMaterials.ts';
import { frameWearHeight } from './partWear.ts';

/**
 * A fixture's model URLs keyed by the model's `file`, or the product's bundled ones (`PresentationAssets`, `models`).
 */
export type ModelFiles = Readonly<Record<string, string>> | { readonly packAssets: PackAssetFiles };

/** The graphics tunables that shape how models are fetched (`packages/engine/src/core/schema/graphics.ts`). */
export interface ModelLoading {
  readonly modelLoadConcurrency: number;
  readonly modelFetchRetry: FetchRetry;
}

export interface GroundModelPart {
  readonly geometry: BufferGeometry;
  readonly material: Material | Material[];
  /** Transform from the prepared ground-model root to this mesh. */
  readonly matrix: Matrix4;
}

interface Prepared {
  ground: Object3D;
  groundParts: readonly GroundModelPart[];
  held: Object3D;
  /** The file's scene in its own frame, for drawing this model as another model's part. */
  scene: Object3D;
}

/** A slot in a composed model: its frame, and the fitted part's model inside it while one is fitted. */
interface ComposedSlot {
  readonly frame: Object3D;
  readonly model?: Object3D;
  readonly modelId?: string;
}

export interface ComposedHeld extends HeldModel {
  readonly slots: Partial<Record<string, ComposedSlot>>;
}

/** Hides the baked geometry of item-owned slots: an item's look draws what is really fitted there instead. */
const hideSlotNodes = (def: ModelDef, scene: Object3D, parser: Parameters<typeof namedNodes>[1]): void => {
  const names = [
    ...Object.values(def.gun?.slots ?? {}).flatMap((slot) => (slot ? [slot.node] : [])),
    ...(def.gun?.attachments ?? []).map(({ node }) => node),
  ];
  for (const node of namedNodes(scene, parser, names)) {
    node.visible = false;
  }
};

/** The frame a slot's `at` and `turn` place a part in: the base model's file frame. */
export const fittedPartFrame = (slot: ItemLookSlot): Group => {
  const frame = new Group();
  const transform = attachmentFrame(slot);
  frame.position.fromArray(transform.at);
  frame.quaternion.fromArray(transform.rotation);
  return frame;
};

/** The empty object marking where a held light shines from. */
export const LENS = 'lens';

/**
 * Wraps a copy of the model so the wrapper's origin is at `origin` in the model's
 * metres, with a `LENS` marker at `lens` if given.
 */
const around = (scene: Object3D, origin: Vector3, lens?: Vector3): Group => {
  const copy = scene.clone();
  const offset = new Group();
  offset.position.copy(origin).negate();
  offset.add(copy);
  if (lens) {
    const marker = new Object3D();
    marker.name = LENS;
    marker.position.copy(lens);
    offset.add(marker);
  }
  return new Group().add(offset);
};

/** Bounds of what is drawn: hidden slot geometry doesn't hold a model off the ground. */
export const visibleBounds = (object: Object3D): Box3 => {
  object.updateMatrixWorld(true);
  const box = new Box3();
  object.traverseVisible((child) => {
    if (child instanceof SkinnedMesh) {
      child.computeBoundingBox();
      child.computeBoundingSphere();
      box.union(child.boundingBox!.clone().applyMatrix4(child.matrixWorld));
    } else if (child instanceof Mesh) {
      child.geometry.computeBoundingBox();
      box.union(child.geometry.boundingBox!.clone().applyMatrix4(child.matrixWorld));
    }
  });
  return box;
};

/** Hides what an item has shed; the glb names each primitive's piece in its extras. */
const hideShed = (root: Object3D, hidden: ItemLook['hidden']): void => {
  if (hidden.length === 0) {
    return;
  }
  root.traverse((child) => {
    if (child instanceof Mesh && hidden.includes(child.geometry.userData.piece)) {
      child.visible = false;
    }
  });
};

/** Keep glTF's material identity through palette application and scene cloning, including its implicit default. */
export const indexModelMaterials = (gltf: GLTF): GLTF => {
  gltf.scene.traverse((node) => {
    const nodeIndex = gltf.parser.associations.get(node)?.nodes;
    if (nodeIndex !== undefined) {
      node.userData.itemNodeName = gltf.parser.json.nodes[nodeIndex]?.name;
    }
    if (node instanceof Mesh) {
      for (const material of Array.isArray(node.material) ? node.material : [node.material]) {
        forgetStateLook(material);
        material.userData.itemMaterialIndex =
          gltf.parser.associations.get(material)?.materials ?? gltf.parser.json.materials?.length ?? 0;
      }
    }
  });
  return gltf;
};

/**
 * A painted primitive's vertex colour is its voxel shade clamped to glTF's 0..1, which flattens the light shades; its
 * `_SHADE` attribute (three.js lower-cases it) holds the shade itself, so the primitive draws that instead.
 */
const drawShades = (scene: Object3D): void => {
  scene.traverse((node) => {
    if (!(node instanceof Mesh)) {
      return;
    }
    const geometry: BufferGeometry = node.geometry;
    const shade = geometry.getAttribute('_shade');
    if (!shade) {
      return;
    }
    const colour = new Float32Array(shade.count * 3);
    for (let vertex = 0; vertex < shade.count; vertex++) {
      colour.fill(shade.getX(vertex), vertex * 3, vertex * 3 + 3);
    }
    geometry.setAttribute('color', new BufferAttribute(colour, 3));
  });
};

/** Both forms of a loaded model. */
export const prepareModel = (def: ModelDef, scene: Object3D): Prepared => {
  drawShades(scene);
  applyModelMaterials(scene, MATERIALS);
  if (def.itemPresentation?.recipes) {
    frameWearHeight(scene);
  }
  const box = visibleBounds(scene);
  const centre = box.getCenter(new Vector3());
  // On the ground: turned as it rests, then centred on x and z over the origin and resting on y = 0.
  // Standing upright raises the model's +z, so it stands on its -z end. Lying down, its long side turns onto x,
  // which pile layout and the other ground views take as a model's length.
  const size = box.getSize(new Vector3());
  const quarterTurn = new Matrix4().makeRotationY(def.rest === 'upright' || size.z > size.x ? Math.PI / 2 : 0);
  const rest = def.rest === 'upright' ? quarterTurn.multiply(new Matrix4().makeRotationX(-Math.PI / 2)) : quarterTurn;
  const rested = box.clone().applyMatrix4(rest);
  const restedCentre = rested.getCenter(new Vector3());
  const ground = around(scene, new Vector3(restedCentre.x, rested.min.y, restedCentre.z));
  modelFrame(ground, 'ground').quaternion.setFromRotationMatrix(rest);
  // Held: the grip at the origin, turned and rolled as the entry says, then oriented by its hold pose.
  // The lens is the `lens` anchor, else the `flame` anchor, else the middle of the model's front (+z) end.
  const anchor = def.anchors?.lens ?? def.anchors?.flame;
  const lens = anchor ? new Vector3(...anchor) : new Vector3(centre.x, centre.y, box.max.z);
  const turned = around(scene, def.grip ? new Vector3(...def.grip.at) : centre, lens);
  const [tx, ty, tz] = def.grip?.turn ?? [0, 0, 0];
  turned.rotation.set(MathUtils.degToRad(tx), MathUtils.degToRad(ty), MathUtils.degToRad(tz), 'XYZ');
  turned.rotateZ(MathUtils.degToRad(def.roll ?? 0));
  const held = new Group().add(turned);
  ground.updateMatrixWorld(true);
  const groundParts: GroundModelPart[] = [];
  ground.traverseVisible((object) => {
    if (object instanceof Mesh) {
      groundParts.push({ geometry: object.geometry, material: object.material, matrix: object.matrixWorld.clone() });
    }
  });
  // The held axes put the working end on +z: the forward hold turns it to the view's front, the upright hold raises it.
  if (def.hold === 'upright') {
    held.rotation.set(-Math.PI / 2, Math.PI / 2, 0, 'YXZ');
  } else {
    held.rotation.y = Math.PI;
  }
  return { ground, groundParts, held, scene };
};

/** `around`'s offset group, whose frame is the model file's: ground → offset; held → turned → offset. */
const modelFrame = (root: Object3D, form: 'ground' | 'held'): Object3D =>
  form === 'ground' ? root.children[0]! : root.children[0]!.children[0]!;

/** A held copy's group in the model file's own frame, for points authored in that frame. */
export const heldModelFrame = (root: Object3D): Object3D => modelFrame(root, 'held');

/** A ground copy's group in the model file's own frame, for points authored in that frame. */
export const groundModelFrame = (root: Object3D): Object3D => modelFrame(root, 'ground');

export const instantiateSkin = (scene: Object3D) => {
  const root = cloneSkeleton(scene);
  const bones = new Map<string, Bone>();
  const meshes: SkinnedMesh[] = [];
  root.traverse((node) => {
    if (node instanceof Bone) {
      if (bones.has(node.name)) {
        throw new Error(`Duplicate skin joint ${node.name}`);
      }
      node.updateMatrix();
      node.matrixAutoUpdate = false;
      bones.set(node.name, node);
    }
    if (node instanceof SkinnedMesh) {
      meshes.push(node);
    }
  });
  if (meshes.length === 0) {
    throw new Error('Model has no skin');
  }
  return {
    root,
    bones,
    /** Desired joint frames in the model root's frame; preserve solver scale and shear. */
    pose(frames: ReadonlyMap<string, Matrix4>): void {
      root.updateMatrixWorld(true);
      const desired = new Map<Bone, Matrix4>();
      for (const [name, bone] of bones) {
        const frame = frames.get(name);
        if (!frame?.elements.every(Number.isFinite) || frame.determinant() === 0) {
          throw new Error(`Invalid or missing joint frame ${name}`);
        }
        desired.set(bone, root.matrixWorld.clone().multiply(frame));
      }
      for (const [bone, world] of desired) {
        const { parent } = bone;
        const parentWorld = parent instanceof Bone ? desired.get(parent)! : (parent?.matrixWorld ?? new Matrix4());
        bone.matrix.copy(parentWorld).invert().multiply(world);
        bone.matrixWorldNeedsUpdate = true;
      }
      visibleBounds(root);
    },
    bounds: () => visibleBounds(root),
    dispose(): void {
      for (const skeleton of new Set(meshes.map((mesh) => mesh.skeleton))) {
        skeleton.dispose();
      }
    },
  };
};

/** A loader whose parse failures are tagged, so a retry of the fetch can tell them from transport failures. */
const parseTaggingLoader = (manager?: LoadingManager): GLTFLoader => {
  const loader = new GLTFLoader(manager);
  const parse = loader.parse.bind(loader);
  loader.parse = (data, path, onLoad, onError) => {
    try {
      parse(data, path, onLoad, (error) => onError?.(asParseFailure(error) as ErrorEvent));
    } catch (error) {
      throw asParseFailure(error); // GLTFLoader's load forwards a synchronous throw to its error callback.
    }
  };
  return loader;
};

export class ModelLibrary {
  /** Goes up each time a model loads, so what's drawn can catch up. */
  version = 0;
  private readonly ready = new Map<string, Prepared & { actionParts: readonly ActionPartPath[] }>();
  private readonly skins = new Map<string, Object3D>();
  /** Undecorated ground meshes by `compositionKey`, so items that differ only in state are built once. */
  private readonly composedGround = new Map<string, Object3D>();
  private readonly pending: [ModelDef, string][];
  private next = 0;
  /** The models with a file to load that have neither loaded nor failed for good. */
  private readonly unsettled: Set<string>;
  private readonly cancels = new Set<Cancel>();
  private readonly loadNext: () => void;
  /** Starts as many loads as run at once. */
  private readonly start: () => void;
  private stopped = false;

  /** `report` hears about models that can't be drawn; it's never called during construction. */
  constructor(registry: Registry, report: (message: string) => void, files: ModelFiles, loading: ModelLoading) {
    const loader = parseTaggingLoader();
    const packAssets = typeof files.packAssets === 'object' ? files.packAssets : undefined;
    this.pending = [...registry.models.values()].flatMap((def) => {
      const url = packAssets
        ? bundledAssetUrl(packAssets, registry.modelOrigins.get(def.id)?.source, def.file)
        : (files as Readonly<Record<string, string>>)[def.file];
      if (url === undefined) {
        queueMicrotask(() => report(`model "${def.id}": no file "${def.file}" in the pack`));
        return [];
      }
      return [[def, url] as [ModelDef, string]];
    });
    this.unsettled = new Set(this.pending.map(([def]) => def.id));
    const load = retrying<GLTF>(
      (target, onLoad, onError) => loader.load(target, onLoad, undefined, onError),
      loading.modelFetchRetry,
      (seconds, then) => {
        const timer = setTimeout(then, seconds * 1000);
        return () => clearTimeout(timer);
      },
    );
    this.loadNext = (): void => {
      const entry = this.pending[this.next];
      this.next += 1;
      if (entry === undefined) {
        return;
      }
      const [def, url] = entry;
      const finish = () => {
        this.unsettled.delete(def.id);
        this.loadNext();
      };
      const cancel = load(
        url,
        (gltf) => {
          try {
            indexModelMaterials(gltf);
            let skinned = false;
            gltf.scene.traverse((node) => {
              if (node instanceof SkinnedMesh) {
                skinned = true;
              }
            });
            if (skinned) {
              applyModelMaterials(gltf.scene, MATERIALS);
              this.skins.set(def.id, gltf.scene);
              this.version += 1;
              return;
            }
            const actionParts = actionPartPaths(gltf.scene, def.gun?.action, gltf.parser, def.gun);
            hideSlotNodes(def, gltf.scene, gltf.parser);
            this.ready.set(def.id, { ...prepareModel(def, gltf.scene), actionParts });
            this.version += 1;
          } catch (error) {
            report(`model "${def.id}" didn't load: ${error instanceof Error ? error.message : String(error)}`);
          } finally {
            finish();
          }
        },
        (error) => {
          report(`model "${def.id}" didn't load: ${error instanceof Error ? error.message : String(error)}`);
          finish();
        },
      );
      this.cancels.add(cancel);
    };
    this.start = (): void => {
      for (let slot = 0; slot < loading.modelLoadConcurrency; slot += 1) {
        this.loadNext();
      }
    };
    this.start();
  }

  /**
   * Stops loading until a model is next asked for: pending retries are dropped, and late loader callbacks neither
   * publish, report nor load on.
   */
  dispose(): void {
    for (const cancel of this.cancels) {
      cancel();
    }
    this.cancels.clear();
    this.stopped = true;
  }

  /** Loads again what `dispose` left unsettled: a `pagehide` disposes of a view that may play on. */
  private resume(): void {
    if (!this.stopped) {
      return;
    }
    this.stopped = false;
    this.pending.splice(0, this.pending.length, ...this.pending.filter(([def]) => this.unsettled.has(def.id)));
    this.next = 0;
    this.start();
  }

  private request(id: string): void {
    this.resume();
    const index = this.pending.findIndex(([def]) => def.id === id);
    if (index >= this.next) {
      const [entry] = this.pending.splice(index, 1);
      this.pending.splice(this.next, 0, entry!);
    }
  }

  private requestLook(look: ItemLook): void {
    this.request(look.model);
    for (const slot of look.slots) {
      if (slot.model !== undefined) {
        this.request(slot.model);
      }
    }
  }

  has(id: string): boolean {
    this.request(id);
    return this.ready.has(id) || this.skins.has(id);
  }

  /**
   * Whether a model that is not loaded may still arrive. Not so once its fetch or parse has failed past its retries,
   * or if the pack has no file for it, so whatever waits for it draws without it.
   */
  awaiting(id: string): boolean {
    this.request(id);
    return this.unsettled.has(id);
  }

  /** Shared geometry/material parts and their prepared-ground transforms for instanced rendering. */
  groundParts(id: string): readonly GroundModelPart[] | undefined {
    this.request(id);
    return this.ready.get(id)?.groundParts;
  }

  /** A copy on the ground as its model rests: centred over its origin, resting on y = 0. */
  ground(id: string): Object3D | undefined {
    this.request(id);
    return this.ready.get(id)?.ground.clone();
  }

  /** A copy held at its grip in the model's configured pose. */
  held(id: string): HeldModel | undefined {
    this.request(id);
    const prepared = this.ready.get(id);
    return prepared ? cloneHeldModel(prepared.held, prepared.actionParts) : undefined;
  }

  /** Whether `part` has a copy to give: not until the model loads, and never for a skinned one. */
  hasPart(id: string): boolean {
    this.request(id);
    return this.ready.has(id);
  }

  /** A copy of a model in its own file frame, as another model's part; undefined until it loads. */
  part(id: string): Object3D | undefined {
    this.request(id);
    return this.ready.get(id)?.scene.clone();
  }

  /** An independently posed skin; never prepared as a rigid ground or held model. */
  skinned(id: string): ReturnType<typeof instantiateSkin> | undefined {
    this.request(id);
    const scene = this.skins.get(id);
    return scene ? instantiateSkin(scene) : undefined;
  }

  /** A part model's bounds in its own file frame. */
  partBounds(id: string): Box3 | undefined {
    this.request(id);
    const prepared = this.ready.get(id);
    return prepared && visibleBounds(prepared.scene);
  }

  /** An item's look held at its grip: the base model with each loaded part at its slot. */
  heldLook(look: ItemLook): ComposedHeld | undefined {
    this.requestLook(look);
    const prepared = this.ready.get(look.model);
    if (!prepared) {
      return undefined;
    }
    const held = cloneHeldModel(prepared.held, prepared.actionParts);
    hideShed(held.root, look.hidden);
    return { ...held, slots: this.attachParts(modelFrame(held.root, 'held'), look) };
  }

  /** An item's look in its model's own file frame, with whatever is fitted, as a worn figure model draws it. */
  partLook(look: ItemLook): Object3D | undefined {
    this.requestLook(look);
    const prepared = this.ready.get(look.model);
    if (!prepared) {
      return undefined;
    }
    const root = new Group().add(prepared.scene.clone());
    hideShed(root, look.hidden);
    this.attachParts(root, look);
    return root;
  }

  /** An item's look on the ground, resting on y = 0 with whatever is fitted; built once per composition. */
  groundLook(look: ItemLook): Object3D | undefined {
    this.requestLook(look);
    const composition = compositionKey(look);
    const cached = this.composedGround.get(composition);
    if (cached) {
      return cached.clone();
    }
    const prepared = this.ready.get(look.model);
    if (!prepared) {
      return undefined;
    }
    const root = prepared.ground.clone();
    hideShed(root, look.hidden);
    const frame = modelFrame(root, 'ground');
    const slots = Object.values(this.attachParts(frame, look));
    if (slots.some((slot) => slot?.model)) {
      frame.position.y -= visibleBounds(root).min.y;
    }
    if (look.slots.every((slot) => slot.model === undefined || this.ready.has(slot.model))) {
      this.composedGround.set(composition, root); // A part still loading would leave this look incomplete.
    }
    return root.clone();
  }

  private attachParts(frame: Object3D, look: ItemLook): ComposedHeld['slots'] {
    const slots: ComposedHeld['slots'] = {};
    for (const slot of look.slots) {
      const group = fittedPartFrame(slot);
      group.name = fittedStateGroup(slot.slot);
      const model = slot.model === undefined ? undefined : this.part(slot.model);
      if (model) {
        group.add(model);
      }
      frame.add(group);
      slots[slot.slot] = { frame: group, ...(model ? { model, modelId: slot.model } : {}) };
    }
    return slots;
  }
}
