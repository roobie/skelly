import { type FurnitureDef, signFace } from '@skelly/engine/content';
import type { ColumnReveal } from '@skelly/engine/mesh';
import {
  type BlockEntities,
  type BlockEntity,
  CHUNK,
  type DoorPanelBox,
  doorBarBox,
  doorBoardingBoxes,
  type Facing,
  isBodyDoor,
  type PoweredLight,
  panelFor,
  poseKey,
  rotationOf,
  toChunk,
  type Vec3,
  type WindowPart,
  windowParts,
} from '@skelly/engine/world';
import {
  BoxGeometry,
  type BufferGeometry,
  Color,
  EdgesGeometry,
  Float32BufferAttribute,
  Group,
  InstancedMesh,
  LineSegments,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { doorDetail } from './doorDetail.ts';
import { furnitureDetail } from './furnitureDetail.ts';
import { withHeightFog } from './heightFog.ts';
import { setShadowCasterClass, shadowCasterClass } from './shadowCasterClasses.ts';
import { castsAndReceives } from './shadowFlags.ts';
import type { SignLettering } from './signLettering.ts';
import { addSkyAnchors } from './skyAnchor.ts';
import { freezeMatrices } from './staticMatrices.ts';
import { stockShapeStep } from './stockShape.ts';
import {
  type ContentVehicleView,
  loadingModels,
  vehicleLookModels,
  vehicleModel,
  workshopLift,
} from './workshopVehicle.ts';

/** Boxes are a touch smaller than their cells so their faces don't fight with walls. */
const INSET = 0.02;
const BODY_DOOR_SHADE = 0.62;
const BODY_DOOR_HANDLE_COLOR = '#c6b98e';
const BODY_DOOR_HANDLE_SIZE_M = { alongWidth: 0.1, acrossWidth: 0.06, height: 0.22 } as const;
const BODY_DOOR_HANDLE_EDGE_OFFSET_M = 0.14;
const HATCH_FROM_HINGE: Record<Facing, Vec3> = { n: [0, 0, 1], s: [0, 0, -1], e: [-1, 0, 0], w: [1, 0, 0] };

function markerEdges(): EdgesGeometry {
  const box = new BoxGeometry(1, 1, 1);
  const edges = new EdgesGeometry(box);
  box.dispose();
  const positions = edges.getAttribute('position');
  const normals = new Float32Array(positions.count * 3);
  for (let edge = 0; edge < positions.count; edge += 2) {
    // The midpoint's two nonzero axes bisect the adjacent faces, not the endpoint's three faces.
    const x = positions.getX(edge) + positions.getX(edge + 1);
    const y = positions.getY(edge) + positions.getY(edge + 1);
    const z = positions.getZ(edge) + positions.getZ(edge + 1);
    const length = Math.hypot(x, y, z);
    normals.set([x / length, y / length, z / length], edge * 3);
    normals.set([x / length, y / length, z / length], (edge + 1) * 3);
  }
  edges.setAttribute('normal', new Float32BufferAttribute(normals, 3));
  return edges;
}

interface Piece {
  readonly pose: string;
  /** The models of a content vehicle look its mesh was staged without; it restages once one of them loads. */
  readonly loading?: readonly string[] | undefined;
  /** A loose piece's mesh is drawn itself; a batched one's meshes supply its parts' look and transforms. */
  readonly mesh: Group | Mesh;
  /** The batches a piece that never moves between syncs is drawn in, one for each mesh part's look. */
  readonly batches?: readonly BatchPart[];
  /** The column its lowest corner stands in, which decides whether it is revealed. */
  readonly column: RevealColumn;
}

/** One mesh part of a batched piece, in the batch matching its geometry, material, shadow flags and sector. */
interface BatchPart {
  readonly entity: BlockEntity;
  readonly owner: Piece;
  readonly mesh: Mesh;
  readonly batch: string;
}

/** The drawn pieces whose lowest corner stands in one chunk column, which `ColumnReveal` reveals as a whole. */
interface RevealColumn {
  readonly key: string;
  /** The column's lowest corner, in blocks. */
  readonly x: number;
  readonly z: number;
  revealed: boolean;
  readonly pieces: Set<BlockEntity>;
}

interface Batch {
  readonly members: readonly BatchPart[];
  readonly mesh: InstancedMesh;
}

export class FurnitureMeshes {
  readonly group = new Group();
  private readonly geometry = new BoxGeometry(1, 1, 1);
  private readonly materials = new Map<string, MeshLambertMaterial>();
  private readonly anchoredMaterials = new Map<MeshLambertMaterial, MeshLambertMaterial>();
  private readonly shapeGeometries = new Map<string, BufferGeometry>();
  private readonly doorGeometries = new Map<string, BufferGeometry>();
  private readonly blockSize: number;
  private readonly marker = new LineSegments(
    markerEdges(),
    withHeightFog(new MeshLambertMaterial({ color: '#ffe36e', depthTest: true }), 'furniture'),
  );
  private entities: BlockEntities | undefined;
  private markedUid: string | undefined;
  private markedOpen: boolean | undefined;
  /** The piece `mark` outlined and the definition it used, so a sync that changes the piece can redraw its outline. */
  private marked: { readonly entity: BlockEntity; readonly definition: FurnitureDef | undefined } | undefined;
  private drawn = -1;
  private glowing = new Set<BlockEntity>();
  private drawnReveal = -1;
  private readonly reveal: ColumnReveal | undefined;
  private readonly sectorBlocks: number | undefined;
  private readonly content: ContentVehicleView | undefined;
  private readonly lettering: SignLettering | undefined;
  /** The model library version the content vehicle looks were last checked for arrived models at. */
  private drawnModels = -1;
  private readonly pieces = new Map<BlockEntity, Piece>();
  private readonly columns = new Map<string, RevealColumn>();
  /** Every drawn mesh part of each batch, revealed or not. */
  private readonly batched = new Map<string, Set<BatchPart>>();
  private readonly batches = new Map<string, Batch>();

  /**
   * `sectorChunks` is the side of the square area one batch of standing pieces covers; without it one batch covers
   * the world. `content` draws vehicle looks from the content registry's fitted part models. `lettering` letters sign
   * faces, and this owner disposes it; without it signs stay plain.
   */
  constructor(
    blockSize: number,
    reveal?: ColumnReveal,
    {
      sectorChunks,
      content,
      lettering,
    }: { sectorChunks?: number; content?: ContentVehicleView; lettering?: SignLettering | undefined } = {},
  ) {
    this.blockSize = blockSize;
    this.reveal = reveal;
    this.sectorBlocks = sectorChunks === undefined ? undefined : sectorChunks * CHUNK;
    this.content = content;
    this.lettering = lettering;
    this.marker.visible = false;
    this.marker.receiveShadow = true;
    this.group.add(this.marker);
  }

  /** Marks the selected furniture using its visible panel pose when it has a door. */
  mark(entity: BlockEntity | undefined, definition?: FurnitureDef): void {
    if (entity && this.reveal && !this.reveal.isRevealed(entity.pos[0], entity.pos[2])) {
      this.mark(undefined);
      return;
    }
    if (entity && `furniture:${entity.uid}` === this.markedUid && entity.open === this.markedOpen) {
      return;
    }
    this.markedUid = entity ? `furniture:${entity.uid}` : undefined;
    this.markedOpen = entity?.open;
    this.marked = entity ? { entity, definition } : undefined;
    if (!entity) {
      this.marker.visible = false;
      return;
    }
    const s = this.blockSize;
    if (definition?.door) {
      const panel = panelFor(entity, definition, s);
      const sin = Math.sin(panel.rotationY);
      const cos = Math.cos(panel.rotationY);
      const centerX = panel.center[0] * cos + panel.center[2] * sin;
      const centerZ = -panel.center[0] * sin + panel.center[2] * cos;
      const width = Math.abs(panel.size[0] * cos) + Math.abs(panel.size[2] * sin);
      const depth = Math.abs(panel.size[0] * sin) + Math.abs(panel.size[2] * cos);
      this.marker.scale.set(width + 0.035, panel.size[1] + 0.035, depth + 0.035);
      this.marker.position.set(panel.pivot[0] + centerX, panel.pivot[1] + panel.center[1], panel.pivot[2] + centerZ);
    } else {
      const [x, y, z] = entity.pos;
      const [w, h, d] = entity.size;
      this.marker.scale.set(w * s + 0.035, h * s + 0.035, d * s + 0.035);
      this.marker.position.set((x + w / 2) * s, (y + h / 2) * s, (z + d / 2) * s);
    }
    this.marker.visible = true;
  }

  /** Marks another interaction owner using its display or pick bounds. */
  markBounds(
    uid: string | undefined,
    position: readonly [number, number, number],
    size: readonly [number, number, number],
  ): void {
    this.markedUid = uid;
    this.markedOpen = undefined;
    this.marked = undefined;
    if (!uid || (this.reveal && !this.reveal.isRevealed(position[0] / this.blockSize, position[2] / this.blockSize))) {
      this.marker.visible = false;
      return;
    }
    this.marker.scale.set(size[0] + 0.035, size[1] + 0.035, size[2] + 0.035);
    this.marker.position.set(...position);
    this.marker.visible = true;
  }

  private hiddenPieceUids: ReadonlySet<number> = new Set();

  /**
   * Rebuilds the meshes of pieces added, moved, turned, opened or closed, and keeps the rest. Parts of pieces that
   * never move between syncs are drawn as one instanced batch per geometry, material, shadow flags and sector, so a
   * frame draws, culls and updates a batch rather than each part; a batch whose revealed members did not change is kept.
   * Every explored piece stays in memory, so a sync looks only at the pieces `standingChangesSince` names and the columns whose
   * reveal changed, and draws what looking at every piece would.
   */
  sync(
    entities: BlockEntities,
    poweredLights: readonly PoweredLight[] = [],
    hiddenPieceUids: ReadonlySet<number> = new Set(),
  ): void {
    const glowChanged = new Set([
      ...this.updateGlow(entities, poweredLights),
      ...this.updateHidden(entities, hiddenPieceUids),
    ]);
    const revealVersion = this.reveal?.revealVersion ?? 0;
    const modelsVersion = this.content?.models.version ?? 0;
    const modelsArrived = modelsVersion !== this.drawnModels;
    if (
      entities === this.entities &&
      entities.standing === this.drawn &&
      revealVersion === this.drawnReveal &&
      !modelsArrived &&
      glowChanged.size === 0
    ) {
      return;
    }
    const since = entities === this.entities ? entities.standingChangesSince(this.drawn) : undefined;
    this.drawnModels = modelsVersion;
    this.entities = entities;
    this.drawn = entities.standing;
    const redraw = new Set<string>();
    const changed = new Set(since === undefined ? [...this.pieces.keys(), ...entities.all] : since);
    for (const entity of glowChanged) {
      changed.add(entity);
    }
    if (modelsArrived) {
      this.addPiecesAwaitingModels(changed);
    }
    for (const entity of changed) {
      this.restage(entity, entities, redraw);
    }
    if (revealVersion !== this.drawnReveal) {
      this.drawnReveal = revealVersion;
      this.recheckReveal(redraw);
    }
    for (const key of redraw) {
      this.redrawBatch(key, entities);
    }
    this.remarkChanged(changed, entities);
    if (this.group.children.at(-1) !== this.marker) {
      this.group.add(this.marker);
    }
  }

  /**
   * `mark` keeps its outline while the same piece stays targeted, so whatever moves, turns or reshapes the outlined
   * piece must redraw it here, the one place every standing change reaches. The target owner decides on its next
   * `mark` whether a piece that left the world stays targeted.
   */
  private remarkChanged(changed: ReadonlySet<BlockEntity>, entities: BlockEntities): void {
    const { marked } = this;
    if (!(marked && changed.has(marked.entity))) {
      return;
    }
    const { entity, definition } = marked;
    this.markedUid = undefined;
    if (entities.byUid(entity.uid) === entity) {
      this.mark(entity, definition);
    }
  }

  private updateHidden(entities: BlockEntities, hidden: ReadonlySet<number>): Set<BlockEntity> {
    const changed = new Set<BlockEntity>();
    for (const uid of new Set([...this.hiddenPieceUids, ...hidden])) {
      const entity = entities.byUid(uid);
      if (entity && this.hiddenPieceUids.has(uid) !== hidden.has(uid)) {
        changed.add(entity);
      }
    }
    this.hiddenPieceUids = new Set(hidden);
    return changed;
  }

  private updateGlow(entities: BlockEntities, poweredLights: readonly PoweredLight[]): Set<BlockEntity> {
    const glowing = new Set<BlockEntity>();
    for (const { body } of poweredLights) {
      const entity = body && entities.atOrigin(body.min);
      if (
        entity &&
        body?.min.every((value, axis) => entity.pos[axis] === value) &&
        entities.defOf(entity).power?.light?.emissive
      ) {
        glowing.add(entity);
      }
    }
    const changed = new Set(
      [...this.glowing, ...glowing].filter((entity) => this.glowing.has(entity) !== glowing.has(entity)),
    );
    this.glowing = glowing;
    return changed;
  }

  /** Keeps an entity's piece while its pose is unchanged and its mesh is current, else rebuilds it, or drops it once the entity stops standing. */
  private restage(entity: BlockEntity, entities: BlockEntities, redraw: Set<string>): void {
    const definition = entities.defOf(entity);
    const step = definition.stockAppearance ? `:stock:${stockShapeStep(entity, definition)}` : '';
    const pose =
      entities.stands(entity) && !this.hiddenPieceUids.has(entity.uid)
        ? `${poseKey(entity, entities.wearOf(entity))}:${this.glowing.has(entity)}${step}`
        : undefined;
    const kept = this.pieces.get(entity);
    if (kept !== undefined && kept.pose === pose && !this.awaitedModelLoaded(kept)) {
      return;
    }
    if (kept) {
      this.unstage(entity, kept, redraw);
    }
    if (pose !== undefined) {
      const def = entities.defOf(entity);
      const loading = def.vehicle && this.content ? loadingModels(def.vehicle, this.content) : undefined;
      this.stage(entity, { ...this.piece(entity, def, pose), loading }, redraw);
    }
  }

  /** Adds each piece staged without a model, which `restage` keeps unless one of them has loaded. */
  private addPiecesAwaitingModels(changed: Set<BlockEntity>): void {
    for (const [entity, piece] of this.pieces) {
      if (piece.loading?.length) {
        changed.add(entity);
      }
    }
  }

  /** Whether a model the piece was staged without has loaded since, so only the wrecks that use it are drawn again. */
  private awaitedModelLoaded(piece: Piece): boolean {
    const models = this.content?.models;
    return models !== undefined && (piece.loading?.some((model) => models.has(model)) ?? false);
  }

  private stage(entity: BlockEntity, piece: Piece, redraw: Set<string>): void {
    this.pieces.set(entity, piece);
    piece.column.pieces.add(entity);
    if (piece.batches === undefined) {
      piece.mesh.visible = piece.column.revealed;
      // A staged piece stands where it was built until a change restages it as a fresh mesh, so its
      // subtree never moves in place.
      freezeMatrices(piece.mesh);
      this.group.add(piece.mesh);
      return;
    }
    for (const part of piece.batches) {
      let members = this.batched.get(part.batch);
      if (!members) {
        members = new Set();
        this.batched.set(part.batch, members);
      }
      members.add(part);
      redraw.add(part.batch);
    }
  }

  private unstage(entity: BlockEntity, piece: Piece, redraw: Set<string>): void {
    this.pieces.delete(entity);
    piece.column.pieces.delete(entity);
    if (piece.column.pieces.size === 0) {
      this.columns.delete(piece.column.key);
    }
    if (piece.batches === undefined) {
      this.group.remove(piece.mesh);
      return;
    }
    for (const part of piece.batches) {
      const members = this.batched.get(part.batch)!;
      members.delete(part);
      if (members.size === 0) {
        this.batched.delete(part.batch);
      }
      redraw.add(part.batch);
    }
  }

  /** Shows or hides the pieces of each column whose reveal changed. */
  private recheckReveal(redraw: Set<string>): void {
    for (const column of this.columns.values()) {
      const revealed = this.revealedAt(column.x, column.z);
      if (revealed === column.revealed) {
        continue;
      }
      column.revealed = revealed;
      for (const entity of column.pieces) {
        const piece = this.pieces.get(entity)!;
        if (piece.batches === undefined) {
          piece.mesh.visible = revealed;
        } else {
          for (const part of piece.batches) {
            redraw.add(part.batch);
          }
        }
      }
    }
  }

  /**
   * Draws a batch's revealed pieces in the order `all` lists them, keeping the drawn batch when they are the same and
   * disposing it otherwise.
   */
  private redrawBatch(key: string, entities: BlockEntities): void {
    const partsByEntity = new Map<BlockEntity, BatchPart[]>();
    for (const part of this.batched.get(key) ?? []) {
      if (!part.owner.column.revealed) {
        continue;
      }
      const parts = partsByEntity.get(part.entity) ?? [];
      parts.push(part);
      partsByEntity.set(part.entity, parts);
    }
    const members = entities.listed(partsByEntity.keys()).flatMap((entity) => partsByEntity.get(entity)!);
    const kept = this.batches.get(key);
    if (kept && sameMembers(kept.members, members)) {
      return;
    }
    if (kept) {
      this.group.remove(kept.mesh);
      kept.mesh.dispose();
      this.batches.delete(key);
    }
    if (members.length > 0) {
      const batch = { members, mesh: batchMesh(members) };
      this.batches.set(key, batch);
      this.group.add(batch.mesh);
    }
  }

  private piece(entity: BlockEntity, def: FurnitureDef, pose: string): Omit<Piece, 'loading'> {
    const column = this.columnOf(entity);
    const mesh = castsAndReceives(this.meshFor(entity, def));
    mesh.traverse((part) => {
      // Paint casts no shadow of its own; the board under it does.
      part.castShadow &&= part.userData.paint !== true;
    });
    if (def.vehicle) {
      setShadowCasterClass(mesh, 'vehicles');
    } else if (def.door || def.window) {
      setShadowCasterClass(mesh, 'leaves');
    }
    if (!standsStill(entity, def)) {
      return { pose, mesh, column };
    }
    mesh.updateMatrixWorld(true);
    const sector = this.sectorBlocks
      ? `${Math.floor(entity.pos[0] / this.sectorBlocks)}:${Math.floor(entity.pos[2] / this.sectorBlocks)}`
      : '';
    const batches: BatchPart[] = [];
    const piece: Piece = { pose, mesh, batches, column };
    mesh.traverse((part) => {
      if (!(part instanceof Mesh)) {
        return;
      }
      part.matrix.copy(part.matrixWorld);
      batches.push({
        entity,
        owner: piece,
        mesh: part,
        batch: `${part.geometry.uuid}:${part.material.uuid}:${part.castShadow}:${part.receiveShadow}:${sector}`,
      });
    });
    return piece;
  }

  private columnOf(entity: BlockEntity): RevealColumn {
    const x = toChunk(entity.pos[0]) * CHUNK;
    const z = toChunk(entity.pos[2]) * CHUNK;
    const key = `${x},${z}`;
    let column = this.columns.get(key);
    if (!column) {
      column = { key, x, z, revealed: this.revealedAt(x, z), pieces: new Set() };
      this.columns.set(key, column);
    }
    return column;
  }

  private revealedAt(x: number, z: number): boolean {
    return this.reveal?.isRevealed(x, z) ?? true;
  }

  /**
   * Frees the batches, then each geometry and material this owner made, once. Pieces from `pieceMesh` borrow those,
   * so they go with it; vehicle and lift parts belong to their modules (workshopVehicle.ts) and stay.
   */
  dispose(): void {
    for (const { mesh } of this.batches.values()) {
      mesh.dispose();
    }
    this.batches.clear();
    this.batched.clear();
    this.pieces.clear();
    this.glowing.clear();
    this.columns.clear();
    this.group.clear();
    const geometries = new Set<BufferGeometry>([
      this.geometry,
      this.marker.geometry,
      ...this.shapeGeometries.values(),
      ...this.doorGeometries.values(),
    ]);
    const materials = new Set<MeshLambertMaterial>([
      this.marker.material,
      ...this.materials.values(),
      ...this.anchoredMaterials.values(),
    ]);
    for (const geometry of geometries) {
      geometry.dispose();
    }
    for (const material of materials) {
      material.dispose();
    }
    this.shapeGeometries.clear();
    this.doorGeometries.clear();
    this.materials.clear();
    this.anchoredMaterials.clear();
    this.lettering?.dispose();
  }

  /** A piece built as it would stand, for drawing it away from the world; it shares this owner's geometry and materials. */
  pieceMesh(entity: BlockEntity, def: FurnitureDef): Group | Mesh {
    return this.meshFor(entity, def);
  }

  /** Every model a piece of `def` is drawn with. */
  modelsOf(def: FurnitureDef): string[] {
    return def.vehicle && this.content ? vehicleLookModels(def.vehicle, this.content.registry) : [];
  }

  private meshFor(entity: BlockEntity, def: FurnitureDef): Group | Mesh {
    const material = this.material(def.color);
    if (def.id === 'workshop_lift') {
      return this.bodyGlowMesh(entity, def, workshopLift(entity, this.blockSize));
    }
    if (def.vehicle) {
      return vehicleModel(entity, def.vehicle, { blockSize: this.blockSize, content: this.content });
    }
    if (def.corpse) {
      return new Group(); // Drawn as its figure (`src/render/corpseFigures.ts`, `CorpseFigures`).
    }
    if (def.window) {
      return this.window(entity, def);
    }
    if (def.door) {
      return this.bodyGlowMesh(entity, def, this.door(entity, material, def));
    }
    return this.standingMesh(entity, def);
  }

  private window(entity: BlockEntity, def: FurnitureDef): Group {
    const group = new Group();
    const spec = def.window!;
    const glassKey = `glass:${def.id}`;
    let glass = this.materials.get(glassKey);
    if (!glass) {
      glass = withHeightFog(
        new MeshLambertMaterial({
          color: spec.glass.color,
          transparent: true,
          opacity: spec.glass.opacity,
          depthWrite: false,
        }),
        'furniture',
      );
      this.materials.set(glassKey, glass);
    }
    const boarding = this.entities?.boardingOf(entity);
    const parts = windowParts(entity, def, this.blockSize, boarding);
    const wood = this.damageLook(entity, this.material(def.color), def);
    const materials: Record<WindowPart['kind'], MeshLambertMaterial> = {
      frame: wood,
      sash: wood,
      pane: glass,
      // Blows on a boarded window land on its boards, so they show the wear; there are boards only with a boarding.
      board: this.damageLook(entity, this.material(boarding?.color ?? def.color), def),
      batten: this.material(boarding?.battens?.color ?? def.color),
      curtain: this.material(boarding?.color ?? def.color),
    };
    const add = (box: DoorPanelBox, material: MeshLambertMaterial): Mesh => {
      const pivot = new Group();
      pivot.position.set(...box.pivot);
      pivot.rotation.y = box.rotationY;
      const mesh = new Mesh(this.geometry, material);
      mesh.position.set(...box.center);
      mesh.scale.set(...box.size);
      pivot.add(mesh);
      group.add(pivot);
      return mesh;
    };
    for (const { kind, box } of parts) {
      const mesh = add(box, materials[kind]);
      if (kind === 'pane') {
        mesh.userData.transmitsLight = true;
        mesh.castShadow = false;
      }
    }
    const sash = parts.find((part) => part.kind === 'sash')!;
    const alongX = entity.facing === 'n' || entity.facing === 's';
    const across = 0;
    const normal = 2;
    const hardware = spec.hardwareSizeBlocks * this.blockSize;
    const latch: DoorPanelBox = { ...sash.box, center: [...sash.box.center], size: [hardware, hardware, hardware] };
    const width = entity.size[alongX ? 0 : 2] * this.blockSize;
    latch.center[across] =
      (spec.hinge === 'high' ? -1 : 1) * (width - (spec.frameWidthBlocks + spec.sashWidthBlocks) * this.blockSize);
    latch.center[1] = (entity.size[1] * this.blockSize) / 2;
    const outward = spec.inside === 'front' ? -1 : 1;
    latch.center[normal] = (outward * (spec.thicknessBlocks * this.blockSize + hardware)) / 2;
    latch.size[entity.window!.latched ? 1 : across] = hardware * 2;
    add(latch, this.material(spec.hardwareColor));
    if (entity.window!.frameRemnants) {
      const bottom = parts.filter((part) => part.kind === 'frame').at(-2)!.box;
      const remnants: DoorPanelBox = { ...bottom, center: [...bottom.center], size: [...bottom.size] };
      remnants.size[1] = spec.remnantHeightBlocks * this.blockSize;
      remnants.size[normal] = spec.glass.thicknessBlocks * this.blockSize;
      remnants.center[1] += (bottom.size[1] + remnants.size[1]) / 2;
      add(remnants, glass);
    }
    return group;
  }

  /** The mesh of a plain piece that `standsStill`, with its lettering; doors and windows contribute their own parts. */
  private standingMesh(entity: BlockEntity, def: FurnitureDef): Group | Mesh {
    const vertexColors = Boolean(def.stockAppearance || def.appearance || tintedShape(drawnShape(def, 0)));
    const base = this.damageLook(entity, this.material(vertexColors ? '#ffffff' : def.color, vertexColors), def);
    const material = this.bodyGlow(entity, def, base);
    if (!(def.stockAppearance || def.appearance || def.shape)) {
      return this.box(entity, material);
    }
    const shaped = this.shaped(entity, def, material);
    const face = this.lettering && signFace(def);
    if (!(this.lettering && face)) {
      return shaped;
    }
    const lettering = new Mesh(
      this.lettering.geometry(def.id, face, def.size),
      this.inkMaterial(this.lettering.inkFor(def.shape?.[0]?.color ?? def.color)),
    );
    lettering.position.copy(shaped.position);
    lettering.quaternion.copy(shaped.quaternion);
    lettering.scale.copy(shaped.scale);
    lettering.userData.paint = true;
    const group = new Group();
    group.add(shaped, lettering);
    return group;
  }

  /** The atlas-mapped material lettering in `ink` is drawn with, one per ink, so signs share materials and shader programs. */
  private inkMaterial(ink: string): MeshLambertMaterial {
    const key = `ink:${ink}`;
    let material = this.materials.get(key);
    if (!material) {
      material = withHeightFog(
        new MeshLambertMaterial({ color: ink, map: this.lettering!.texture, alphaTest: 0.5 }),
        'furniture',
      );
      material.defines = { SKY_ANCHOR: '' };
      this.materials.set(key, material);
    }
    return material;
  }

  private bodyGlowMesh(entity: BlockEntity, def: FurnitureDef, mesh: Group | Mesh): Group | Mesh {
    mesh.traverse((part) => {
      if (part instanceof Mesh && part.material instanceof MeshLambertMaterial) {
        part.material = this.bodyGlow(entity, def, part.material);
      }
    });
    return mesh;
  }

  private bodyGlow(entity: BlockEntity, def: FurnitureDef, base: MeshLambertMaterial): MeshLambertMaterial {
    const light = def.power?.light;
    if (!(this.glowing.has(entity) && light?.emissive)) {
      return base;
    }
    const key = `${base.uuid}:${light.color}:${light.emissive}`;
    let material = this.materials.get(key);
    if (!material) {
      material = withHeightFog(
        new MeshLambertMaterial({
          color: base.color,
          vertexColors: base.vertexColors,
          emissive: light.color,
          emissiveIntensity: light.emissive,
        }),
        'furniture',
      );
      material.defines = { ...base.defines };
      this.materials.set(key, material);
    }
    return material;
  }

  private material(color: string, vertexColors = false): MeshLambertMaterial {
    const key = `${color}:${vertexColors}`;
    let material = this.materials.get(key);
    if (!material) {
      material = withHeightFog(new MeshLambertMaterial({ color, vertexColors }), 'furniture');
      this.materials.set(key, material);
    }
    return material;
  }

  /** `material` for shaped geometry, which carries sky anchors (see `addSkyAnchors`). */
  private anchored(material: MeshLambertMaterial): MeshLambertMaterial {
    let result = this.anchoredMaterials.get(material);
    if (!result) {
      result = withHeightFog(
        new MeshLambertMaterial({
          color: material.color,
          vertexColors: material.vertexColors,
          emissive: material.emissive,
          emissiveIntensity: material.emissiveIntensity,
        }),
        'furniture',
      );
      result.defines = { SKY_ANCHOR: '' };
      this.anchoredMaterials.set(material, result);
    }
    return result;
  }

  private box(entity: BlockEntity, material: MeshLambertMaterial): Mesh<BufferGeometry, MeshLambertMaterial> {
    const s = this.blockSize;
    const [x, y, z] = entity.pos;
    const [w, h, d] = entity.size;
    const mesh = new Mesh(this.geometry, material);
    mesh.scale.set(w * s - INSET, h * s - INSET / 2, d * s - INSET);
    mesh.position.set((x + w / 2) * s, (y + h / 2) * s, (z + d / 2) * s);
    return mesh;
  }

  private shaped(
    entity: BlockEntity,
    def: FurnitureDef,
    material: MeshLambertMaterial,
  ): Mesh<BufferGeometry, MeshLambertMaterial> {
    const step = stockShapeStep(entity, def);
    const key = def.stockAppearance ? `${def.id}:stock:${step}` : def.id;
    const shape = drawnShape(def, step);
    let geometry = this.shapeGeometries.get(key);
    if (!geometry) {
      const [width, , depth] = def.size;
      const tinted = def.stockAppearance !== undefined || tintedShape(shape);
      const parts = shape.map(({ position, size, color }) => {
        const [x, y, z] = position;
        const [w, h, d] = size;
        const part = new BoxGeometry(w, h, d).translate(x + w / 2 - width / 2, y + h / 2, z + d / 2 - depth / 2);
        if (tinted) {
          const paint = new Color(color ?? def.color);
          const { count } = part.getAttribute('position');
          part.setAttribute(
            'color',
            new Float32BufferAttribute(Array.from({ length: count }, () => [paint.r, paint.g, paint.b]).flat(), 3),
          );
        }
        return part;
      });
      geometry = def.appearance ? furnitureDetail(def) : mergeGeometries(parts, false);
      for (const part of parts) {
        part.dispose();
      }
      if (!geometry) {
        throw new Error(`could not merge furniture shape "${def.id}"`);
      }
      addSkyAnchors(geometry, def.size);
      geometry.computeBoundingBox();
      geometry.computeBoundingSphere();
      this.shapeGeometries.set(key, geometry);
    }

    const [x, y, z] = entity.pos;
    const [width, height, depth] = entity.size;
    const [right, up, back] = rotationOf(entity).map((axis) => new Vector3(...axis));
    const piece = new Mesh(geometry, this.anchored(material));
    piece.quaternion.setFromRotationMatrix(new Matrix4().makeBasis(right!, up!, back!));
    // The model stands on its own bottom centre, so its middle sits half its own height along its up axis.
    piece.position
      .set(x + width / 2, y + height / 2, z + depth / 2)
      .addScaledVector(up!, -def.size[1] / 2)
      .multiplyScalar(this.blockSize);
    piece.scale.setScalar(this.blockSize);
    return piece;
  }

  /**
   * `plain` moved toward its material's broken tint once a leaf is broken, or toward the damage look the piece has
   * reached before that; no look authored leaves it.
   */
  private damageLook(entity: BlockEntity, plain: MeshLambertMaterial, body: FurnitureDef): MeshLambertMaterial {
    const material = this.entities?.registry.furnitureMaterials.get(body.material);
    const wear = this.entities?.wearOf(entity) ?? 0;
    const worn = wear > 0 ? material?.damaged?.[wear - 1] : undefined;
    const look = entity.broken ? material?.broken : worn;
    if (!look) {
      return plain;
    }
    return this.material(
      `#${plain.color.clone().lerp(new Color(look.tint), look.strength).getHexString()}`,
      plain.vertexColors,
    );
  }

  /** A panel across the doorway, hinged at its low end along the wall, or a hatch's panel. */
  private door(entity: BlockEntity, plain: MeshLambertMaterial, body: FurnitureDef): Group {
    const box = panelFor(entity, body, this.blockSize);
    const bodyDoor = isBodyDoor(body);
    const material = this.damageLook(entity, plain, body);
    const panelMaterial = bodyDoor
      ? this.material(`#${new Color(material.color).multiplyScalar(BODY_DOOR_SHADE).getHexString()}`)
      : material;
    const pivot = new Group();
    pivot.position.set(...box.pivot);
    pivot.rotation.y = box.rotationY;
    if (body.door?.detail) {
      pivot.add(this.detailedLeaf(entity, body, box));
    } else {
      const panel = new Mesh(this.geometry, panelMaterial);
      panel.scale.set(...box.size);
      panel.position.set(...box.center);
      pivot.add(panel);
    }
    this.addDoorBar(pivot, entity, box);
    this.addDoorBoarding(pivot, entity, box);
    if (bodyDoor) {
      pivot.add(this.bodyDoorHandle(entity, box));
    }
    if (!body.shape) {
      return pivot;
    }
    const shaped = this.shaped(
      entity,
      body,
      tintedShape(drawnShape(body, 0)) ? this.damageLook(entity, this.material('#ffffff', true), body) : material,
    );
    if (!bodyDoor) {
      // A doorway leaf's planks or bars hang on the hinge, so they swing open with it.
      shaped.position.sub(pivot.position);
      pivot.add(shaped);
      return pivot;
    }
    const assembly = new Group();
    assembly.add(shaped);
    assembly.add(pivot);
    return assembly;
  }

  private addDoorBar(pivot: Group, entity: BlockEntity, box: ReturnType<typeof panelFor>): void {
    const look = entity.bar && this.entities?.registry.items.get(entity.bar.item)?.doorBar?.look;
    if (!look) {
      return;
    }
    const bar = new Mesh(this.geometry, this.material(look.color));
    const { center, size } = doorBarBox(entity, box, look.thickness);
    bar.scale.set(...size);
    bar.position.set(...center);
    pivot.add(bar);
  }

  /** Boards hang on the hinge group, so they swing open with the leaf they are nailed to. */
  private addDoorBoarding(pivot: Group, entity: BlockEntity, box: ReturnType<typeof panelFor>): void {
    const boarding = this.entities?.boardingOf(entity);
    if (!boarding) {
      return;
    }
    const material = this.material(boarding.color);
    for (const { center, size } of doorBoardingBoxes(entity, box, boarding, this.blockSize)) {
      const board = new Mesh(this.geometry, material);
      board.scale.set(...size);
      board.position.set(...center);
      pivot.add(board);
    }
  }

  private bodyDoorHandle(entity: BlockEntity, box: DoorPanelBox): Mesh {
    const alongX = entity.facing === 'n' || entity.facing === 's';
    const faceOutward = entity.facing === 'n' || entity.facing === 'w' ? -1 : 1;
    const handle = new Mesh(this.geometry, this.material(BODY_DOOR_HANDLE_COLOR));
    handle.scale.set(
      alongX ? BODY_DOOR_HANDLE_SIZE_M.alongWidth : BODY_DOOR_HANDLE_SIZE_M.acrossWidth,
      BODY_DOOR_HANDLE_SIZE_M.height,
      alongX ? BODY_DOOR_HANDLE_SIZE_M.acrossWidth : BODY_DOOR_HANDLE_SIZE_M.alongWidth,
    );
    const position = [...box.center] as [number, number, number];
    if (alongX) {
      position[0] += box.size[0] / 2 - BODY_DOOR_HANDLE_EDGE_OFFSET_M;
      position[2] += faceOutward * (box.size[2] / 2 + handle.scale.z / 2);
    } else {
      position[2] += box.size[2] / 2 - BODY_DOOR_HANDLE_EDGE_OFFSET_M;
      position[0] += faceOutward * (box.size[0] / 2 + handle.scale.x / 2);
    }
    handle.position.set(...position);
    return handle;
  }

  /** A leaf or hatch drawn with its definition's detail in place of the plain panel, in the same one draw. */
  private detailedLeaf(entity: BlockEntity, body: FurnitureDef, box: DoorPanelBox): Mesh {
    const hatch = body.door?.hatch === true;
    const [fromHinge, alongHinge] = leafAxes(entity, hatch);
    const through = new Vector3().crossVectors(fromHinge, alongHinge);
    const size = new Vector3(...box.size);
    const extents = [fromHinge, alongHinge, through].map((axis) => Math.abs(size.dot(axis))) as Vec3;
    const key = `${body.id}|${extents.map((extent) => extent.toFixed(4))}`;
    let geometry = this.doorGeometries.get(key);
    if (!geometry) {
      geometry = doorDetail(body, extents);
      this.doorGeometries.set(key, geometry);
    }
    const leaf = new Mesh(geometry, this.damageLook(entity, this.material('#ffffff', true), body));
    leaf.quaternion.setFromRotationMatrix(new Matrix4().makeBasis(fromHinge, alongHinge, through));
    leaf.position.set(...box.center);
    if (hatch && !entity.open) {
      // A shut hatch sits down in its frame, so its ring and hinges stay inside its cells.
      leaf.position.y -= geometry.boundingBox!.max.z - extents[2] / 2;
    }
    return leaf;
  }
}

type ShapeBox = NonNullable<FurnitureDef['shape']>[number];

/** The boxes a shaped piece is drawn as at stock `step`, with its slot sockets and cable sockets on them. */
const drawnShape = (def: FurnitureDef, step: number): readonly ShapeBox[] => [
  ...((def.stockAppearance ? def.stockAppearance.steps[step]!.shape : def.shape) ?? []),
  ...(def.slotAnchors ?? []).flatMap(({ socketShape }) => socketShape ?? []),
  ...(def.power?.sockets ?? []).flatMap(({ shape }) => shape ?? []),
];

const tintedShape = (shape: readonly ShapeBox[]): boolean => shape.some((box) => box.color);

/** Open doors and windows swing, vehicles and the lift move their parts, and corpses are drawn elsewhere; the rest keeps still. */
const standsStill = (entity: BlockEntity, def: FurnitureDef): boolean =>
  def.id !== 'workshop_lift' &&
  !def.vehicle &&
  !def.corpse &&
  !(def.door && entity.open) &&
  !(def.window && entity.window?.open === true);

const sameMembers = (kept: readonly BatchPart[], list: readonly BatchPart[]): boolean =>
  kept.length === list.length && kept.every((part, index) => part === list[index]);

/** One instanced draw of `members`, which share a geometry and material, each at its own mesh's transform. */
const batchMesh = (members: readonly BatchPart[]): InstancedMesh => {
  const { geometry, material, castShadow, receiveShadow } = members[0]!.mesh;
  const batch = new InstancedMesh(geometry, material, members.length);
  const kind = shadowCasterClass(members[0]!.mesh);
  setShadowCasterClass(batch, members.every(({ mesh }) => shadowCasterClass(mesh) === kind) ? kind : 'other');
  batch.castShadow = castShadow;
  batch.receiveShadow = receiveShadow;
  for (const [index, part] of members.entries()) {
    batch.setMatrixAt(index, part.mesh.matrix);
  }
  batch.computeBoundingBox();
  batch.computeBoundingSphere();
  freezeMatrices(batch);
  return batch;
};

/** Unit axes of a leaf's panel: away from its hinge edge, and along that edge. */
function leafAxes(entity: BlockEntity, hatch: boolean): [Vector3, Vector3] {
  const northSouth = entity.facing === 'n' || entity.facing === 's';
  const across = northSouth ? new Vector3(1, 0, 0) : new Vector3(0, 0, 1);
  if (!hatch) {
    // A doorway leaf hangs on its low end, so it reaches away from the hinge along the doorway.
    return [across, new Vector3(0, 1, 0)];
  }
  // A hatch's hinge edge is on its facing side; open, it stands up on that edge.
  return [entity.open ? new Vector3(0, 1, 0) : new Vector3(...HATCH_FROM_HINGE[entity.facing]), across];
}
