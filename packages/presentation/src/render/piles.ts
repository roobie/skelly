// Piles on the ground (`packages/deadvox/DESIGN.md`, "Piles and item models"). An item with a model lies at its place in
// the pile's grid (core/pileLayout.ts); everything else is one low bundle per pile,
// taller the more it holds.

import {
  defOf,
  type EffectivePileDisplay,
  effectivePileDisplays,
  FLAT_FLOOR,
  type Inventory,
  type Item,
  mountedAxes,
  PILE_BUNDLE_WIDTH,
  type PileFloor,
  type PileScatterPlacement,
  type Placed,
  pileBundleBase,
  SPENT_CASE_SCATTER_CAP,
  sharpGroundAt,
} from '@skelly/engine/inventory';
import type { ColumnReveal } from '@skelly/engine/mesh';
import type { Vec3 } from '@skelly/engine/world';
import {
  Box3,
  BoxGeometry,
  Color,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  MeshLambertMaterial,
  Object3D,
  Vector3,
} from 'three';
import { CASE_PLACEHOLDER_GEOMETRY, CASE_PLACEHOLDER_MATERIAL } from './caseVisual.ts';
import { withHeightFog } from './heightFog.ts';
import { type ItemLook, itemLook } from './itemLook.ts';
import { applyItemStateLook, disposeItemState } from './itemStateLook.ts';
import { ModelFlames } from './modelFlame.ts';
import { type GroundModelPart, groundModelFrame, LENS, type ModelLibrary } from './models.ts';
import { castsAndReceives } from './shadowFlags.ts';
import { freezeMatrices } from './staticMatrices.ts';

interface CasePose {
  readonly position: readonly [number, number, number];
  readonly rotation: readonly [number, number, number];
}

interface CasePlan {
  readonly key: string;
  readonly modelId: string | undefined;
  readonly sources: { readonly itemType: string; count: number }[];
  readonly poses: CasePose[];
  readonly itemUids: number[];
}

interface CaseVisual {
  readonly meshes: InstancedMesh[];
  planKey: string | undefined;
}

/** What one pile drew, kept while the pile's look stays the same. */
interface PileRecord {
  readonly signature: string;
  readonly objects: Object3D[];
  readonly models: {
    readonly uid: number;
    readonly model: Object3D;
    readonly bounds: Box3;
    readonly lenses: readonly number[];
    readonly flame: Vector3 | undefined;
  }[];
  bundle: { readonly bounds: Box3; readonly uids: readonly number[] } | undefined;
}

const partUids = (item: Item): number[] => [
  item.uid,
  ...Object.values(item.slots ?? {}).flatMap((child) => (child ? partUids(child) : [])),
];

/** Everything a pile's drawn objects and lookups depend on besides the models loaded. */
const pileSignature = (display: EffectivePileDisplay, looks: readonly (ItemLook | undefined)[]): string =>
  JSON.stringify([
    display.layout.models.map(({ placed, at, yaw }, index) => [
      partUids(placed.item),
      at,
      yaw,
      looks[index]?.key,
      placed.item.on === true,
    ]),
    display.bundlePosition,
    display.bundleHeight,
    display.layout.bundle.map(({ item }) => item.uid),
  ]);

/** The floor piles rest on, and a version that moves whenever that floor may have changed. */
export interface PileGround {
  readonly floor: PileFloor;
  readonly version: () => number;
}

/** Ground with no slopes, where piles rest on their cells' floors. */
export const FLAT_GROUND: PileGround = { floor: FLAT_FLOOR, version: () => 0 };

export class PileMeshes {
  readonly group = new Group();
  private readonly geometry = new BoxGeometry(1, 1, 1);
  private readonly material = withHeightFog(new MeshLambertMaterial({ color: 0x5a_50_46 }), 'piles');
  private readonly glowstickGeometry: BoxGeometry;
  private readonly glowstickMaterial = new MeshBasicMaterial({ color: 0xff_ff_ff, toneMapped: false });
  private glowsticks: InstancedMesh;
  private readonly shardMaterial = withHeightFog(
    new MeshLambertMaterial({ color: 0xaf_ea_f3, emissive: 0x28_46_52 }),
    'piles',
  );
  private shards = new InstancedMesh(this.geometry, this.shardMaterial, 1);
  private readonly blockSize: number;
  private readonly models: ModelLibrary | undefined;
  private readonly seed: number;
  private readonly reveal: ColumnReveal | undefined;
  private drawn = '';
  private drawnEntitiesVersion = 0;
  private mountedKeys = new Set<string>();
  private recordsModelsVersion = 0;
  private readonly records = new Map<string, PileRecord>();
  private readonly itemBounds = new Map<number, Box3>();
  private readonly itemModels = new Map<number, Object3D>();
  private readonly flames = new ModelFlames('pile-light-flame');
  /** Where each drawn flame burns, in world metres. */
  private readonly flamePositions = new Map<number, Vector3>();

  /** The model drawn for a piled item, if it has a loaded one. */
  drawnModel(uid: number): Object3D | undefined {
    return this.itemModels.get(uid);
  }

  /** A transient copy of a piled item's final look for a gravity-drop presentation. */
  fallModel(uid: number): Object3D | undefined {
    const model = this.itemModels.get(uid)?.clone();
    model?.traverse((part) => {
      part.matrixAutoUpdate = true;
    });
    return model;
  }

  private readonly beamLenses = new Map<number, Object3D>();

  beamPoseOf(item: Item, position: Vector3, direction: Vector3): boolean {
    const lens = this.beamLenses.get(item.uid);
    if (!lens) {
      return false;
    }
    lens.getWorldPosition(position);
    direction.set(0, 0, -1).transformDirection(lens.matrixWorld);
    return true;
  }

  /** Sets `out` to where a lit item on the ground burns, if it is drawn with a flame. */
  lightPositionOf(item: Item, out: Vector3): boolean {
    const at = this.flamePositions.get(item.uid);
    if (!at) {
      return false;
    }
    out.copy(at);
    return true;
  }

  boundsFor(uid: number): { position: [number, number, number]; size: [number, number, number] } | undefined {
    const bounds = this.itemBounds.get(uid);
    return (
      bounds && {
        position: bounds.getCenter(new Vector3()).toArray(),
        size: bounds.getSize(new Vector3()).toArray(),
      }
    );
  }
  private readonly caseVisuals = new Map<string, CaseVisual>();

  constructor(blockSize: number, models?: ModelLibrary, seed = 1, reveal?: ColumnReveal) {
    this.blockSize = blockSize;
    this.models = models;
    this.seed = seed;
    this.reveal = reveal;
    this.glowstickGeometry = new BoxGeometry(blockSize * 0.36, blockSize * 0.06, blockSize * 0.06);
    this.glowsticks = new InstancedMesh(this.glowstickGeometry, this.glowstickMaterial, 1);
    freezeMatrices(this.glowsticks);
  }

  /**
   * Redraws the piles whose look changed when inventory, models, transient throw visibility or the ground they rest on
   * changed; keeps the rest.
   */
  sync(inventory: Inventory, hiddenItemUids: ReadonlySet<number> = new Set(), ground: PileGround = FLAT_GROUND): void {
    const hidden = [...hiddenItemUids].sort((a, b) => a - b).join(',');
    const modelsVersion = this.models?.version ?? 0;
    const version = `${inventory.version}:${modelsVersion}:${hidden}:${this.reveal?.revealVersion ?? 0}:${ground.version()}`;
    if (version === this.drawn) {
      if (this.drawnEntitiesVersion !== inventory.entities.version) {
        this.syncMounted(inventory, hiddenItemUids);
        this.drawnEntitiesVersion = inventory.entities.version;
      }
      return;
    }
    this.drawn = version;
    this.drawnEntitiesVersion = inventory.entities.version;
    if (modelsVersion !== this.recordsModelsVersion) {
      this.recordsModelsVersion = modelsVersion;
      this.releaseRecords(() => true);
    }
    this.beamLenses.clear();
    this.itemBounds.clear();
    this.itemModels.clear();
    this.flamePositions.clear();
    const casePlans = new Map<string, CasePlan>();
    const displays = effectivePileDisplays(inventory, {
      blockSize: this.blockSize,
      worldSeed: this.seed,
      hasModel: (id) => this.models?.has(id) ?? false,
      floor: ground.floor,
      hiddenItemUids,
    });
    const present = new Set(this.syncMounted(inventory, hiddenItemUids));
    for (const [key, display] of displays) {
      if (this.reveal && !this.reveal.isRevealed(display.visiblePile.pos[0], display.visiblePile.pos[2])) {
        continue;
      }
      present.add(key);
      this.drawPile(inventory, key, display, casePlans);
    }
    this.releaseRecords((key) => !present.has(key));
    const visibleCaseVisuals = new Set<string>();
    for (const plan of casePlans.values()) {
      this.drawCasePlan(plan, visibleCaseVisuals);
    }
    this.drawSharpEdges(inventory, ground.floor);
    this.drawEmissiveLights(inventory, hiddenItemUids, ground.floor);
    if (this.glowsticks.count > 0) {
      this.group.add(this.glowsticks);
    } else {
      this.group.remove(this.glowsticks);
    }
    this.releaseHiddenCaseVisuals(visibleCaseVisuals);
  }

  private releaseHiddenCaseVisuals(visible: ReadonlySet<string>): void {
    for (const [key, visual] of this.caseVisuals) {
      if (visible.has(key)) {
        continue;
      }
      this.releaseCaseVisual(visual);
      this.caseVisuals.delete(key);
    }
  }

  /**
   * Releases owned instanced buffers and each drawn item's private state copies, its marked geometry among them; model
   * geometry and materials remain shared with ModelLibrary.
   */
  dispose(): void {
    for (const visual of this.caseVisuals.values()) {
      this.releaseCaseVisual(visual);
    }
    this.caseVisuals.clear();
    this.beamLenses.clear();
    this.itemBounds.clear();
    this.itemModels.clear();
    this.flamePositions.clear();
    for (const record of this.records.values()) {
      this.releaseRecord(record);
    }
    this.records.clear();
    this.group.clear();
    this.flames.dispose();
    this.shards.dispose();
    this.shardMaterial.dispose();
    this.geometry.dispose();
    this.material.dispose();
    this.glowstickGeometry.dispose();
    this.glowstickMaterial.dispose();
    this.drawn = '';
    this.drawnEntitiesVersion = 0;
    this.mountedKeys.clear();
  }

  /** Keeps the pile's drawn objects while its look is unchanged; otherwise draws them anew. */
  private drawPile(
    inventory: Inventory,
    key: string,
    display: EffectivePileDisplay,
    casePlans: Map<string, CasePlan>,
  ): void {
    const looks = display.layout.models.map((piled) => itemLook(inventory.registry, piled.placed.item));
    const signature = pileSignature(display, looks);
    let record = this.records.get(key);
    if (record?.signature !== signature) {
      if (record) {
        this.releaseRecord(record);
      }
      record = this.buildRecord(inventory, display, looks, signature);
      this.records.set(key, record);
      for (const object of record.objects) {
        // A record's objects are built where they stand and replaced whole when the pile's look changes.
        freezeMatrices(object);
        this.group.add(object);
      }
    }
    for (const { uid, model, bounds, lenses, flame } of record.models) {
      this.itemModels.set(uid, model);
      this.itemBounds.set(uid, bounds.clone());
      for (const part of lenses) {
        this.beamLenses.set(part, model.getObjectByName(LENS)!);
      }
      if (flame) {
        this.flamePositions.set(uid, flame.clone());
      }
    }
    if (record.bundle) {
      const bounds = record.bundle.bounds.clone();
      for (const uid of record.bundle.uids) {
        this.itemBounds.set(uid, bounds);
      }
    }
    this.planSpentCases(inventory, key, display.scatter, casePlans);
  }

  private syncMounted(inventory: Inventory, hidden: ReadonlySet<number>): Set<string> {
    for (const key of this.mountedKeys) {
      for (const { uid } of this.records.get(key)?.models ?? []) {
        this.itemModels.delete(uid);
        this.itemBounds.delete(uid);
      }
    }
    const present = new Set<string>();
    this.drawMounted(inventory, hidden, present);
    for (const key of this.mountedKeys) {
      if (!present.has(key)) {
        const record = this.records.get(key);
        if (record) {
          this.releaseRecord(record);
          this.records.delete(key);
        }
      }
    }
    this.mountedKeys = present;
    return present;
  }

  private drawMounted(inventory: Inventory, hidden: ReadonlySet<number>, present: Set<string>): void {
    for (const { item, anchor } of inventory.mounted) {
      const support = inventory.resolveFace(anchor);
      if (
        !support ||
        hidden.has(item.uid) ||
        (this.reveal && !this.reveal.isRevealed(support.cell[0], support.cell[2]))
      ) {
        continue;
      }
      const key = `mounted:${item.uid}`;
      const look = itemLook(inventory.registry, item);
      if (!look) {
        continue;
      }
      present.add(key);
      const signature = JSON.stringify([look, support.point, support.normal]);
      let record = this.records.get(key);
      if (record?.signature !== signature) {
        if (record) {
          this.releaseRecord(record);
          this.records.delete(key);
        }
        const model = this.mountedModel(inventory, look, support);
        if (!model) {
          continue;
        }
        const bounds = new Box3().setFromObject(model);
        record = {
          signature,
          objects: [model],
          models: [{ uid: item.uid, model, bounds, lenses: [], flame: undefined }],
          bundle: undefined,
        };
        this.records.set(key, record);
        this.group.add(model);
      }
      const drawn = record.models[0]!;
      this.itemModels.set(item.uid, drawn.model);
      this.itemBounds.set(item.uid, drawn.bounds.clone());
    }
  }

  /** The look in its model's own frame, its `support` anchor on the face point, so its backing sits flush. */
  private mountedModel(
    inventory: Inventory,
    look: ItemLook,
    face: { readonly point: Vec3; readonly normal: Vec3 },
  ): Object3D | undefined {
    const backing = inventory.registry.models.get(look.model)?.anchors?.support;
    const part = backing && this.models?.partLook(look);
    if (!part) {
      return undefined;
    }
    applyItemStateLook(part, look, inventory.registry);
    part.position.set(-backing[0], -backing[1], -backing[2]);
    const model = new Group().add(part);
    model.position.set(...(face.point.map((value) => value * this.blockSize) as Vec3));
    const [level, out, across] = mountedAxes(face.normal).map((axis) => new Vector3(...axis));
    model.quaternion.setFromRotationMatrix(new Matrix4().makeBasis(level!, out!, across!));
    castsAndReceives(model);
    freezeMatrices(model);
    return model;
  }

  private releaseRecords(which: (key: string) => boolean): void {
    for (const [key, record] of this.records) {
      if (which(key)) {
        this.releaseRecord(record);
        this.records.delete(key);
      }
    }
  }

  private releaseRecord(record: PileRecord): void {
    for (const object of record.objects) {
      this.group.remove(object);
      disposeItemState(object);
    }
  }

  private buildRecord(
    inventory: Inventory,
    display: EffectivePileDisplay,
    looks: readonly (ItemLook | undefined)[],
    signature: string,
  ): PileRecord {
    const record: PileRecord = { signature, objects: [], models: [], bundle: undefined };
    try {
      this.drawModels(inventory, display.layout.models, looks, record);
      if (display.bundlePosition && display.bundleHeight !== undefined) {
        this.drawBundle(display.layout.bundle, display.bundlePosition, display.bundleHeight, record);
      }
    } catch (error) {
      // Not yet in the records, so nothing else would release what it drew.
      this.releaseRecord(record);
      throw error;
    }
    return record;
  }

  /** Each item as its own look, so a rifle on the ground shows the magazine it really has. */
  private drawModels(
    inventory: Inventory,
    models: EffectivePileDisplay['layout']['models'],
    looks: readonly (ItemLook | undefined)[],
    record: PileRecord,
  ): void {
    for (const [index, piled] of models.entries()) {
      const { placed, at, yaw } = piled;
      const { item } = placed;
      const look = looks[index];
      const model = look && this.models?.groundLook(look);
      if (!(model && look)) {
        continue;
      }
      applyItemStateLook(model, look, inventory.registry);
      model.position.set(...at);
      model.rotation.y = yaw;
      record.objects.push(castsAndReceives(model));
      const lenses: number[] = [];
      if (model.getObjectByName(LENS)) {
        const remember = (part: Item): void => {
          if (defOf(inventory.registry, part.type).light?.beam) {
            lenses.push(part.uid);
          }
          for (const child of Object.values(part.slots ?? {})) {
            if (child) {
              remember(child);
            }
          }
        };
        remember(item);
      }
      const bounds = new Box3().setFromObject(model);
      const flame = this.flames.onModel(inventory.registry, item, model, groundModelFrame);
      record.models.push({ uid: item.uid, model, bounds, lenses, flame });
    }
  }

  private planSpentCases(
    inventory: Inventory,
    pileKey: string,
    placements: readonly PileScatterPlacement[],
    plans: Map<string, CasePlan>,
  ): void {
    for (const { item, position, rotation } of placements) {
      const modelId = defOf(inventory.registry, item.type).model;
      const key = `${pileKey}\u001f${modelId ?? ''}`;
      let plan = plans.get(key);
      if (!plan) {
        plan = { key, modelId, sources: [], poses: [], itemUids: [] };
        plans.set(key, plan);
      }
      const source = plan.sources.find(({ itemType }) => itemType === item.type);
      if (source) {
        source.count += 1;
      } else {
        plan.sources.push({ itemType: item.type, count: 1 });
      }
      plan.poses.push({ position, rotation });
      plan.itemUids.push(item.uid);
    }
  }

  private drawCasePlan(plan: CasePlan, visibleCaseVisuals: Set<string>): void {
    const parts = plan.modelId ? this.models?.groundParts(plan.modelId) : undefined;
    const fallback = !parts?.length;
    const visualKey = `${plan.key}\u001f${fallback ? 'fallback' : 'model'}`;
    visibleCaseVisuals.add(visualKey);
    let visual = this.caseVisuals.get(visualKey);
    if (!visual) {
      visual = {
        meshes: this.createCaseMeshes(parts, fallback),
        planKey: undefined,
      };
      this.caseVisuals.set(visualKey, visual);
    }
    const planKey = plan.sources.map(({ itemType, count }) => `${itemType}:${count}`).join('|');
    if (visual.planKey !== planKey) {
      this.updateCaseMatrices(visual.meshes, plan.poses, parts, fallback);
      visual.planKey = planKey;
    }
    for (const mesh of visual.meshes) {
      mesh.visible = mesh.count > 0;
      this.group.add(castsAndReceives(mesh));
      if (!mesh.geometry.boundingBox) {
        mesh.geometry.computeBoundingBox();
      }
      const matrix = new Matrix4();
      for (const [index, uid] of plan.itemUids.entries()) {
        mesh.getMatrixAt(index, matrix);
        const bounds = mesh.geometry.boundingBox!.clone().applyMatrix4(matrix);
        const prior = this.itemBounds.get(uid);
        if (prior) {
          prior.union(bounds);
        } else {
          this.itemBounds.set(uid, bounds);
        }
      }
    }
  }

  private createCaseMeshes(parts: readonly GroundModelPart[] | undefined, fallback: boolean): InstancedMesh[] {
    const meshes = fallback
      ? [new InstancedMesh(CASE_PLACEHOLDER_GEOMETRY, CASE_PLACEHOLDER_MATERIAL, SPENT_CASE_SCATTER_CAP)]
      : parts!.map((part) => new InstancedMesh(part.geometry, part.material, SPENT_CASE_SCATTER_CAP));
    for (const mesh of meshes) {
      freezeMatrices(mesh);
    }
    return meshes;
  }

  private updateCaseMatrices(
    meshes: readonly InstancedMesh[],
    poses: readonly CasePose[],
    parts: readonly GroundModelPart[] | undefined,
    fallback: boolean,
  ): void {
    const transform = new Object3D();
    const matrix = new Matrix4();
    for (const [partIndex, mesh] of meshes.entries()) {
      mesh.count = poses.length;
      for (let index = 0; index < poses.length; index++) {
        const pose = poses[index]!;
        transform.position.set(...pose.position);
        transform.rotation.set(...pose.rotation);
        transform.updateMatrix();
        if (fallback) {
          matrix.copy(transform.matrix);
        } else {
          matrix.multiplyMatrices(transform.matrix, parts![partIndex]!.matrix);
        }
        mesh.setMatrixAt(index, matrix);
      }
      mesh.instanceMatrix.needsUpdate = true;
      if (poses.length > 0) {
        mesh.computeBoundingSphere();
      }
    }
  }

  private releaseCaseVisual(visual: CaseVisual): void {
    for (const mesh of visual.meshes) {
      this.group.remove(mesh);
      mesh.dispose();
    }
  }

  /** The throw hides its moving model, not the danger already committed at its destination. */
  private drawSharpEdges(inventory: Inventory, floor: PileFloor): void {
    const cells = [...inventory.piles.values()].filter(
      ({ pos }) => (!this.reveal || this.reveal.isRevealed(pos[0], pos[2])) && sharpGroundAt(inventory, pos),
    );
    const fragments = [
      [0.09, 0.19, 0.7],
      [0.12, 0.64, -0.4],
      [0.27, 0.89, 0.1],
      [0.73, 0.91, 0.6],
      [0.9, 0.54, 1.3],
      [0.91, 0.29, -1.1],
      [0.62, 0.09, 0.35],
      [0.42, 0.12, -0.5],
    ] as const;
    const count = cells.length * fragments.length;
    if (count > this.shards.instanceMatrix.count) {
      this.group.remove(this.shards);
      this.shards.dispose();
      this.shards = new InstancedMesh(this.geometry, this.shardMaterial, count);
    }
    this.shards.count = count;
    if (!count) {
      this.group.remove(this.shards);
      return;
    }
    const fragment = new Object3D();
    const size = this.blockSize;
    let index = 0;
    for (const { pos } of cells) {
      for (const [x, z, angle] of fragments) {
        const y = floor(pos, [x - 0.065, z - 0.065], [x + 0.065, z + 0.065]);
        fragment.position.set((pos[0] + x) * size, (y + 0.018) * size, (pos[2] + z) * size);
        fragment.scale.set(0.12 * size, 0.025 * size, 0.045 * size);
        fragment.rotation.set(0.25, angle, 0);
        fragment.updateMatrix();
        this.shards.setMatrixAt(index, fragment.matrix);
        index += 1;
      }
    }
    this.shards.instanceMatrix.needsUpdate = true;
    this.shards.computeBoundingSphere();
    this.group.add(this.shards);
  }

  private drawEmissiveLights(inventory: Inventory, hiddenItemUids: ReadonlySet<number>, floor: PileFloor): void {
    const sources = [...inventory.piles.values()].flatMap((pile) =>
      pile.items.flatMap(({ item }) => {
        if (hiddenItemUids.has(item.uid) || (this.reveal && !this.reveal.isRevealed(pile.pos[0], pile.pos[2]))) {
          return [];
        }
        const definition = defOf(inventory.registry, item.type);
        const { light } = definition;
        const bundleVisible = definition.model === undefined || !this.models?.has(definition.model);
        return item.on && bundleVisible && light?.emissive !== undefined && light.burning?.drop === 'stay'
          ? [{ pile, light, uid: item.uid }]
          : [];
      }),
    );
    if (sources.length > this.glowsticks.count) {
      this.group.remove(this.glowsticks);
      this.glowsticks.dispose();
      this.glowsticks = new InstancedMesh(this.glowstickGeometry, this.glowstickMaterial, sources.length);
      freezeMatrices(this.glowsticks);
    }
    this.glowsticks.count = sources.length;
    const transform = new Object3D();
    for (const [index, { pile, light, uid }] of sources.entries()) {
      transform.position.set(
        (pile.pos[0] + 0.5) * this.blockSize,
        (pileBundleBase(pile.pos, floor) + 0.15) * this.blockSize,
        (pile.pos[2] + 0.5) * this.blockSize,
      );
      transform.rotation.set(0, (index * Math.PI) / 4, 0);
      transform.updateMatrix();
      this.glowsticks.setMatrixAt(index, transform.matrix);
      if (!this.glowstickGeometry.boundingBox) {
        this.glowstickGeometry.computeBoundingBox();
      }
      const bounds = this.glowstickGeometry.boundingBox!.clone().applyMatrix4(transform.matrix);
      const prior = this.itemBounds.get(uid);
      if (prior) {
        prior.union(bounds);
      } else {
        this.itemBounds.set(uid, bounds);
      }
      const color = new Color(light.color).multiplyScalar(light.emissive!);
      this.glowsticks.setColorAt(index, color);
    }
    this.glowsticks.instanceMatrix.needsUpdate = true;
    if (this.glowsticks.instanceColor) {
      this.glowsticks.instanceColor.needsUpdate = true;
    }
  }

  private drawBundle(
    bundle: readonly Placed[],
    position: readonly [number, number, number],
    height: number,
    record: PileRecord,
  ): void {
    if (bundle.length === 0) {
      return;
    }
    const mesh = new Mesh(this.geometry, this.material);
    mesh.scale.set(this.blockSize * PILE_BUNDLE_WIDTH, height, this.blockSize * PILE_BUNDLE_WIDTH);
    mesh.position.set(...position);
    record.objects.push(castsAndReceives(mesh));
    record.bundle = { bounds: new Box3().setFromObject(mesh), uids: bundle.map(({ item }) => item.uid) };
  }
}
