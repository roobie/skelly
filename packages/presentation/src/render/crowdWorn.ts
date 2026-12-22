import type { Inventory, Item } from '@skelly/engine/inventory';
import { type CrowdFit, runStepped, type Stepped, steppedOnce, wornFigureFit } from '@skelly/engine/pose';
import { type RealSeconds, realSeconds } from '@skelly/engine/sim';
import {
  BackSide,
  Box3,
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
  type Object3D,
  type Side,
  Sphere,
} from 'three';
import { CROWD_VERTEX_DECLARATIONS } from './crowd.ts';
import { cachedWearFit, type FitBody, type FittedPart, type WrappedPart } from './crowdWearFit.ts';
import { dollReference, ProfileRows, tessellate, WRAP_VERTEX_DECLARATIONS } from './crowdWrap.ts';
import { frameAllowance, type RealClock } from './frameBudget.ts';
import { patchHeightFog } from './heightFog.ts';
import type { ItemStateLook } from './itemLook.ts';
import { disposeItemStateMaterials } from './itemStateLook.ts';
import type { ModelLibrary } from './models.ts';
import { SHADOW_CROWD_LAYER } from './shadowFlags.ts';
import { drawnModels, wornEntries, wornPart } from './wornModels.ts';

export interface CrowdWardrobe {
  readonly inventory: Pick<Inventory, 'registry' | 'version'>;
  readonly models: Pick<ModelLibrary, 'version' | 'has' | 'part' | 'partLook'>;
}

type Worn = Readonly<Record<string, Item | undefined>>;
interface Wearer {
  readonly body: FitBody;
  readonly worn: Worn;
  /** Measuring and splitting still to do before the parts named by their keys can be drawn wrapped. */
  waiting: Map<string, Stepped<FittedPart | undefined>>;
  /**
   * The fits of parts whose work is done but that are not drawn yet. They wait to go on with the wearer's last part, so
   * the wrapped look appears at once, unless something redresses the wearer first and puts them on beside the stand-ins
   * of parts still waiting.
   */
  prepared: Map<string, FittedPart | undefined>;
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
  /** Where on its wearer it is drawn: a new look there keeps this one on until its own wrap is ready. */
  place: string;
  /** The wrapped part's row in the shared profile texture. */
  profileRow?: number;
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
  /** The look's own extent in its model frame, which a rigid load rests along. */
  readonly box: Box3;
  dirty: boolean;
}
type Drawn = ReturnType<typeof wornEntries>[number];
/**
 * A part to draw, with its finished fit, or without one while its wrap is still being worked out or, when `loading`,
 * while its models load.
 */
interface Part {
  readonly place: string;
  readonly drawn: Drawn;
  readonly fit: CrowdFit;
  readonly fitted?: FittedPart;
  readonly loading?: true;
}

/**
 * The real time a play frame may spend fitting garments to bodies it has not dressed before: a small share of a frame
 * at 60 Hz, since a new wearer usually arrives far off, and frames of its box fit there cost less than a hitch. The last step
 * admitted runs past it, and the longest steps take about as long again.
 */
const FITTING_REAL_SECONDS_PER_FRAME = realSeconds(0.0015);

// The affine fit needs only three rows. Its spare row carries the pose address,
// so all parts of a look can share one instance buffer, even across skeletons.
// A wrapped part keeps only its authored placement there and names its body's profile row instead of a bone.
const declarations = /* glsl */ `
${CROWD_VERTEX_DECLARATIONS}
attribute mat4 wearFit;
#define crowdSlot wearFit[0].w
${WRAP_VERTEX_DECLARATIONS}
`;
const begin = /* glsl */ `
wearSolve();
vec3 transformed = wearPosition;
`;
const normals = /* glsl */ `
#include <beginnormal_vertex>
wearSolve();
objectNormal = wearNormal;
`;

const posedMaterial = (
  material: Material,
  texture: DataTexture,
  profiles: { value: DataTexture },
  colour: boolean,
): Material => {
  // One shadow pass draws plain and mirrored placements together, so it keeps both sides.
  material.shadowSide = DoubleSide;
  material.userData.capsuleCrowd = true;
  material.customProgramCacheKey = () => 'crowd-worn';
  material.onBeforeCompile = (shader) => {
    if (colour) {
      patchHeightFog(shader, 'mob');
    }
    shader.uniforms.crowdBoneTexture = { value: texture };
    shader.uniforms.wearProfileTexture = profiles;
    shader.vertexShader = `${declarations}\n${shader.vertexShader}`
      .replace('#include <beginnormal_vertex>', normals)
      .replace('#include <begin_vertex>', begin);
  };
  return material;
};

const flipped: Record<Side, Side> = { [FrontSide]: BackSide, [BackSide]: FrontSide, [DoubleSide]: DoubleSide };

const attributes = (capacity: number) => new InstancedBufferAttribute(new Float32Array(16 * capacity), 16);
const pass = (): Pass => ({ meshes: [], attributes: attributes(1) });

const write = (array: Float32Array, offset: number, { row, matrix, bone, wrap, profileRow, mirrored }: Instance) => {
  const wrapped = wrap !== undefined && profileRow !== undefined;
  (wrapped ? wrap.local : matrix).toArray(array, offset);
  array[offset + 3] = row;
  array[offset + 7] = wrapped ? -1 - profileRow : bone;
  array[offset + 11] = mirrored ? -1 : 1;
};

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
  for (const instance of batch.instances) {
    const { row, wearer, mirrored } = instance;
    if (!wearer.revealed || ('selected' in drawn ? !drawn.selected.has(row) : drawn.mirrored !== mirrored)) {
      continue;
    }
    write(target.attributes.array as Float32Array, count * 16, instance);
    count += 1;
  }
  target.attributes.needsUpdate = true;
  for (const mesh of target.meshes) {
    mesh.geometry.instanceCount = count;
    mesh.visible = count > 0;
  }
};

// A wrapped fit measures the doll's own models, so it waits for them as for the garment's.
const neededModels = (drawn: Drawn, fit: CrowdFit) => [
  ...drawnModels(drawn),
  ...(fit.wrap?.doll ?? []).map(({ model }) => model),
];

/** The meshes a model draws, in a fixed order, each with its place in the model up to date. */
const visibleMeshes = (model: Object3D | undefined) => {
  const meshes: Mesh[] = [];
  model?.updateMatrixWorld(true);
  model?.traverseVisible((node) => {
    if (node instanceof Mesh) {
      meshes.push(node);
    }
  });
  return meshes;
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
  private readonly profiles = new ProfileRows();
  /** Split geometry by shape and placement, kept when its last wearer leaves: the look comes back with the next one. */
  private readonly splits = new Map<string, readonly BufferGeometry[]>();
  private readonly unfinished = new Map<number, Wearer>();
  private readonly now: RealClock;
  /** Steps of measuring and splitting done, so loading can tell slow work from none. */
  completed = 0;

  constructor(wardrobe: CrowdWardrobe, texture: DataTexture, now: RealClock = () => performance.now()) {
    this.wardrobe = wardrobe;
    this.texture = texture;
    this.now = now;
    posedMaterial(this.depth, texture, this.profiles.uniform, false);
    posedMaterial(this.distance, texture, this.profiles.uniform, false);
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

  // A wrapped look bends its faces, so it keeps its own finer copy of the geometry, split where its placement in
  // the fit box crosses the profile's steps. That placement and the box's size are the same for every wearer of
  // the look on one fit and figure entry, so those wearers share the copy. Of a look's state only a supply's fill
  // scales or hides a piece, so looks that differ in other state, such as wear, share it too.
  private split(look: Drawn['look'], wrap: WrappedPart): Stepped<readonly BufferGeometry[]> {
    const { models, inventory } = this.wardrobe;
    const { model, hidden, slots, state } = look;
    const fill = (id: string | undefined, of: ItemStateLook | undefined) =>
      id !== undefined &&
      inventory.registry.models.get(id)?.itemPresentation?.supply.kind === 'fill' &&
      typeof of?.supply === 'number'
        ? of.supply
        : undefined;
    const fills = [fill(model, state), ...slots.map((slot) => fill(slot.model, slot.state))];
    const shape = [model, hidden, slots.map(({ state: _state, ...slot }) => slot), fills];
    const key = JSON.stringify([shape, wrap.local.elements, wrap.fit.size, wrap.fit.wrap]);
    return steppedOnce(this.splits, key, function* () {
      const pieces: BufferGeometry[] = [];
      const part = wornPart(models, look, inventory.registry);
      for (const { geometry, matrixWorld } of visibleMeshes(part)) {
        const placed: BufferGeometry = geometry.clone().applyMatrix4(matrixWorld);
        yield;
        pieces.push(yield* tessellate(placed, wrap));
        placed.dispose();
      }
      if (part) {
        disposeItemStateMaterials(part);
      }
      return pieces;
    });
  }

  private *batchFor(look: Drawn['look'], wrap: WrappedPart | undefined): Stepped<Batch | undefined> {
    const key = wrap ? JSON.stringify([look.key, wrap.local.elements, wrap.fit.size, wrap.fit.wrap]) : look.key;
    const held = this.batches.get(key);
    if (held) {
      return held;
    }
    yield;
    const pieces = wrap && (yield* this.split(look, wrap));
    yield;
    // Another wearer's work may have made the batch in the meantime.
    const existing = this.batches.get(key);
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
    const box = new Box3();
    const copy = (mirror: boolean) => (material: Material) => {
      const posed = posedMaterial(material.clone(), this.texture, this.profiles.uniform, true);
      if (mirror) {
        posed.side = flipped[posed.side];
      }
      return posed;
    };
    for (const [n, node] of visibleMeshes(model).entries()) {
      const source: BufferGeometry = pieces?.[n] ?? node.geometry.clone().applyMatrix4(node.matrixWorld);
      if (!pieces) {
        source.computeBoundingSphere();
        source.computeBoundingBox();
      }
      bounds.union(source.boundingSphere!);
      box.union(source.boundingBox!);
      for (const [target, mirror] of [
        [colour, false],
        [mirrored, true],
      ] as const) {
        const materials = Array.isArray(node.material) ? node.material.map(copy(mirror)) : copy(mirror)(node.material);
        this.addMesh(target, source, materials, false);
      }
    }
    disposeItemStateMaterials(model);
    const batch: Batch = { colour, mirrored, shadows: [], bounds, box, instances: new Set(), dirty: true };
    this.ensureShadows(batch);
    this.batches.set(key, batch);
    return batch;
  }

  // Everything slow a part needs before it can be drawn, then its fit. Each stage keeps its result, so once they are
  // all at hand this ends on its first step.
  private *prepare(body: FitBody, fit: CrowdFit, { entry, look }: Drawn): Stepped<FittedPart | undefined> {
    const reference = yield* dollReference(this.wardrobe.models, fit);
    const load = fit.rigidAt ? (yield* this.batchFor(look, undefined))?.box : undefined;
    const fitted = yield* cachedWearFit(body, fit, entry, { reference, load });
    if (fitted) {
      yield* this.batchFor(look, fitted.wrap);
    }
    return fitted;
  }

  // A part's box fit measures nothing, so it is at hand at once and stands in until the wrap is ready.
  private boxFit(body: FitBody, fit: CrowdFit, { entry, look }: Drawn): FittedPart | undefined {
    const load = fit.rigidAt ? runStepped(this.batchFor(look, undefined))?.box : undefined;
    return runStepped(cachedWearFit(body, fit, entry, { load }));
  }

  /**
   * Goes on with the waiting measuring and splitting for `budget` of real time, one wearer after another, and dresses
   * each in its wrapped parts once they are all ready. True when none is left.
   */
  step(budget: RealSeconds): boolean {
    const fits = frameAllowance(budget, this.now);
    for (const [row, wearer] of this.unfinished) {
      for (const [part, work] of wearer.waiting) {
        if (!this.advance(wearer, part, work, fits)) {
          return false;
        }
      }
      if (!fits()) {
        return false;
      }
      this.unfinished.delete(row);
      this.redress(row, wearer.body, wearer.worn);
    }
    return true;
  }

  // Works on one part while the frame allows; true once its fit is done.
  private advance(wearer: Wearer, part: string, work: Stepped<FittedPart | undefined>, fits: () => boolean) {
    for (;;) {
      if (!fits()) {
        return false;
      }
      this.completed += 1;
      const next = work.next();
      if (next.done) {
        wearer.waiting.delete(part);
        wearer.prepared.set(part, next.value);
        return true;
      }
    }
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
    this.redress(row, body, worn);
  }

  private redress(row: number, body: FitBody, worn: Worn): void {
    if (Object.keys(worn).length === 0) {
      this.free(row);
      return;
    }
    const { inventory, models } = this.wardrobe;
    const previous = this.wearers.get(row);
    // Work done for another body fits nothing on this one.
    const carried = previous?.body === body ? previous : undefined;
    const { registry } = inventory;
    const under = wornFigureFit(registry, worn);
    const pending: string[] = [];
    const waiting: Wearer['waiting'] = new Map();
    const places = new Map<string, number>();
    const parts = Object.entries(worn).flatMap(([slot, item]) => {
      const bindings = registry.wearSlots.get(slot)?.crowdFit;
      if (!(item && bindings)) {
        return [];
      }
      return wornEntries(registry, item, under).flatMap((drawn): Part[] => {
        const fit = bindings[drawn.entry.frame];
        if (!fit) {
          return [];
        }
        const spot = JSON.stringify([slot, drawn.entry.frame]);
        const nth = places.get(spot) ?? 0;
        places.set(spot, nth + 1);
        const part = { place: `${spot}${nth}`, drawn, fit };
        const missing = neededModels(drawn, fit).filter((id) => !models.has(id));
        pending.push(...missing);
        if (missing.length > 0) {
          return [{ ...part, loading: true }];
        }
        return this.settle(carried, body, part, waiting);
      });
    });
    const key = JSON.stringify(
      parts.map(({ place, drawn, fitted, loading }) => [
        place,
        drawn.entry,
        drawn.look.key,
        fitted !== undefined,
        loading === true,
      ]),
    );
    const prepared: Wearer['prepared'] = new Map();
    const stamp = { version: inventory.version, modelVersion: models.version, pending, waiting, prepared };
    if (carried?.worn === worn && carried.key === key) {
      this.queue(row, Object.assign(carried, stamp));
      return;
    }
    const kept = this.keep(carried, parts);
    this.free(row);
    const revealed = previous?.revealed ?? true;
    const wearer: Wearer = { body, worn, key, ...stamp, instances: [], revealed, reach: 0 };
    this.wearers.set(row, wearer);
    this.queue(row, wearer);
    for (const part of parts) {
      const instance = kept.get(part.place);
      if (instance) {
        this.wear(wearer, instance, body);
      } else if (!part.loading) {
        this.dress(wearer, row, body, part);
      }
    }
  }

  /** The part with its fit once its work is done; until then its work, begun or going on, waits in `waiting`. */
  private settle(carried: Wearer | undefined, body: FitBody, part: Part, waiting: Wearer['waiting']): Part[] {
    const { place, drawn, fit } = part;
    const id = JSON.stringify([place, drawn.entry, drawn.look.key]);
    if (carried?.prepared.has(id)) {
      const fitted = carried.prepared.get(id);
      return fitted ? [{ ...part, fitted }] : [];
    }
    // A part already under way goes on where it stopped, however often its wearer's other models arrive.
    const started = carried?.waiting.get(id);
    const work = started ?? this.prepare(body, fit, drawn);
    const first = started ? undefined : work.next();
    if (first?.done) {
      return first.value ? [{ ...part, fitted: first.value }] : [];
    }
    waiting.set(id, work);
    return [part];
  }

  // A part whose models are loading or that is still being fitted keeps what was drawn in its place, so no frame shows
  // it missing. The kept instances leave their old wearer, so freeing it keeps their profile rows.
  private keep(carried: Wearer | undefined, parts: readonly Part[]) {
    const shown = new Map((carried?.instances ?? []).map((instance) => [instance.place, instance]));
    const kept = new Map(
      parts.flatMap(({ place, fitted }) => {
        const instance = fitted ? undefined : shown.get(place);
        return instance ? [[place, instance] as const] : [];
      }),
    );
    if (carried) {
      carried.instances = carried.instances.filter((instance) => kept.get(instance.place) !== instance);
    }
    return kept;
  }

  private queue(row: number, wearer: Wearer) {
    if (wearer.waiting.size > 0) {
      this.unfinished.set(row, wearer);
    } else {
      this.unfinished.delete(row);
    }
  }

  private dress(wearer: Wearer, row: number, body: FitBody, { place, drawn, fit, fitted: done }: Part) {
    const fitted = done ?? this.boxFit(body, fit, drawn);
    const batch = fitted && runStepped(this.batchFor(drawn.look, fitted.wrap));
    if (!batch) {
      return;
    }
    const placement = fitted.wrap?.local ?? fitted.matrix;
    const instance: Instance = { ...fitted, wearer, batch, row, place, mirrored: placement.determinant() < 0 };
    if (fitted.wrap) {
      instance.profileRow = this.profiles.acquire(fitted.wrap, body.scale);
    }
    this.wear(wearer, instance, body);
  }

  private wear(wearer: Wearer, instance: Instance, body: FitBody) {
    const { batch } = instance;
    const sphere = batch.bounds.clone().applyMatrix4(instance.matrix);
    wearer.reach = Math.max(wearer.reach, (sphere.center.length() + sphere.radius) * body.scale);
    instance.wearer = wearer;
    wearer.instances.push(instance);
    batch.instances.add(instance);
    batch.dirty = true;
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
        if (instance.wrap) {
          this.profiles.release(instance.wrap.profile);
        }
      }
      this.wearers.delete(row);
      this.unfinished.delete(row);
    }
  }

  flush() {
    this.step(FITTING_REAL_SECONDS_PER_FRAME);
    // A wearer still being fitted may yet wear an empty batch: its work makes batches before its parts go on, and
    // one it found made may lose its last wearer meanwhile. So empty batches wait until no wearer is being fitted.
    const fitting = this.unfinished.size > 0;
    for (const [key, batch] of this.batches) {
      if (batch.instances.size === 0 && !fitting) {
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
    this.unfinished.clear();
    this.splits.clear();
    this.profiles.dispose();
    this.depth.dispose();
    this.distance.dispose();
  }
}
