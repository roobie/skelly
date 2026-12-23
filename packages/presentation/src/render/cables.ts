// The plugs, lines and waiting coils of hand-plugged cables (`packages/deadvox/docs/electricity.md`, "Cable"), read
// from the pieces each frame. Nothing here is saved, collided with or written back.

import type { FurnitureDef, Registry } from '@skelly/engine/content';
import { defOf, type Inventory, type Item } from '@skelly/engine/inventory';
import type { ColumnReveal } from '@skelly/engine/mesh';
import {
  type BlockEntity,
  type CableEvent,
  CHUNK,
  rotationOf,
  socketDirections,
  socketPoints,
  type TerrainRead,
  terrainSolid,
  type Vec3,
  type World,
} from '@skelly/engine/world';
import {
  Box3,
  BoxGeometry,
  type BufferGeometry,
  Color,
  Float32BufferAttribute,
  Group,
  Matrix4,
  Mesh,
  MeshLambertMaterial,
  type Object3D,
  TorusGeometry,
  Vector3,
} from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { type CableGround, cableGround } from './cableCurve.ts';
import { CableLine } from './cableLine.ts';
import { withHeightFog } from './heightFog.ts';
import { itemLook } from './itemLook.ts';
import type { ModelLibrary } from './models.ts';
import type { PileGround } from './piles.ts';

const FORWARD = new Vector3(0, 0, 1);
/** Presentation estimate: how long a cable that came out lies where it fell before it is gone. */
const LOOSE_REAL_SECONDS = 1.6;
/** How far down a falling end looks for ground, in metres; it cannot fall further in its time. */
const FALL_METRES = 20;
/** Presentation estimate: the radius a coil without a model is drawn at. */
const COIL_RADIUS_METRES = 0.09;
/** An edit this near a cable, in blocks, can change what it lies on: a point's own cell and the ones beside it. */
const EDIT_REACH = 2;

type CableDef = NonNullable<ReturnType<typeof defOf>['cable']>;

/** Where a plug's tip seats, in metres, and the way its body points. */
interface PlugPose {
  readonly tip: Vector3;
  readonly outward: Vector3;
}

interface Span {
  readonly itemUid: number;
  readonly itemType: string;
  readonly from: PlugPose;
  /** The other end: a plug, or the point where the coil is held. */
  readonly to: PlugPose | Vector3;
}

interface Drawn {
  readonly line: CableLine;
  span: Span;
  stale: boolean;
}

interface FallingEnd {
  readonly at: Vector3;
  readonly plug?: { readonly mesh: Mesh; readonly outward: Vector3 };
  /** The end is still on the coil in a hand. */
  held: boolean;
  speed: number;
  resting: boolean;
}

interface Loose {
  readonly line: CableLine;
  readonly itemUid: number;
  readonly itemType: string;
  readonly ends: readonly [FallingEnd, FallingEnd];
  ageRealSeconds: number;
}

interface SocketEnd {
  readonly piece: number;
  readonly socket: number;
}

/** Whether a piece stands where it is drawn, so its sockets have a place. */
type Shown = (entity: BlockEntity | undefined) => entity is BlockEntity;

/** What a frame still draws; the rest is taken away. */
interface Kept {
  readonly spans: Set<number>;
  readonly plugs: Set<string>;
  readonly coils: Set<number>;
}

interface Coil {
  readonly key: string;
  readonly object: Object3D;
}

export interface CableMeshesOptions {
  readonly registry: Registry;
  readonly world: TerrainRead & Pick<World, 'watchChunks'>;
  readonly inventory: Inventory;
  readonly blockSize: number;
  readonly gravityMetresPerSimSecondSquared: number;
  readonly ground: PileGround;
  readonly models: Pick<ModelLibrary, 'groundLook' | 'version'>;
  readonly reveal?: ColumnReveal;
}

/** Where a held item is drawn, in metres; undefined while it is not drawn. */
export type HeldPoint = (item: Item) => Vector3 | undefined;

const isPlug = (end: PlugPose | Vector3): end is PlugPose => 'tip' in end;

const samePoint = (a: PlugPose | Vector3, b: PlugPose | Vector3): boolean =>
  isPlug(a) ? isPlug(b) && a.tip.equals(b.tip) && a.outward.equals(b.outward) : !isPlug(b) && a.equals(b);

/** How far the point (`x`, `z`) lies, across the ground, from the line between two ends. */
const distanceAcross = (x: number, z: number, a: Vector3, b: Vector3): number => {
  const [dx, dz] = [b.x - a.x, b.z - a.z];
  const square = dx * dx + dz * dz;
  const at = square === 0 ? 0 : Math.max(0, Math.min(1, ((x - a.x) * dx + (z - a.z) * dz) / square));
  return Math.hypot(a.x + dx * at - x, a.z + dz * at - z);
};

export class CableMeshes {
  readonly group = new Group();
  /** The lines drawn now, by the cable's item uid. */
  private readonly drawn = new Map<number, Drawn>();
  private readonly loose: Loose[] = [];
  private readonly spareLines: CableLine[] = [];
  private readonly plugs = new Map<string, Mesh>();
  private readonly coils = new Map<number, Coil>();
  private readonly plugGeometries = new Map<string, BufferGeometry>();
  private readonly lineMaterials = new Map<string, MeshLambertMaterial>();
  private readonly plugMaterial = withHeightFog(new MeshLambertMaterial({ vertexColors: true }), 'furniture');
  private readonly coilGeometries = new Map<string, TorusGeometry>();
  /** The laid cables and the sockets they join, as of the last frame. */
  private readonly laid = new Map<number, { readonly item: Item; readonly ends: readonly SocketEnd[] }>();
  /** The cable paid out behind a held coil, whose other end waits for the hands to be posed. */
  private lead: { readonly item: Item; readonly from: PlugPose } | undefined;
  private readonly events: { read: () => readonly CableEvent[] };
  private readonly ground: CableGround;
  private groundVersion = 0;
  private readonly options: CableMeshesOptions;

  constructor(options: CableMeshesOptions) {
    this.options = options;
    const { registry, world, inventory, blockSize, ground } = options;
    this.group.name = 'cables';
    this.events = inventory.entities.cableEvents.reader();
    // Terrain alone: a socket stands inside its own piece's cells, so a cable that lay on pieces would climb out of it.
    this.ground = cableGround({ blockSize, isSolid: terrainSolid(world, registry), floor: ground.floor });
    // Never taken off: `dispose` also runs when a hidden page saves, and play goes on from there.
    world.watchChunks((cx, _cy, cz, cell) => this.groundEdited(cx, cz, cell));
    // Drawn hidden, so the warm-up compiles the line's and the plug's programs before the first cable is laid.
    const cable = [...registry.items.values()].find((item) => item.cable);
    if (cable) {
      this.spare(this.newLine(cable.id));
      const plug = this.newPlug(cable.id, { tip: new Vector3(), outward: FORWARD });
      plug.visible = false;
      this.group.add(plug);
    }
  }

  /** Draws the laid cables, the plugs in standing pieces, the coils that wait at a socket and the cables that fall. */
  sync(dt: number, hiddenPieceUids: ReadonlySet<number>): void {
    const version = this.options.ground.version();
    if (version !== this.groundVersion) {
      this.groundVersion = version;
      for (const drawn of this.drawn.values()) {
        drawn.stale = true;
      }
    }
    const shown: Shown = (entity): entity is BlockEntity =>
      entity !== undefined &&
      this.options.inventory.entities.stands(entity) &&
      !hiddenPieceUids.has(entity.uid) &&
      (this.options.reveal?.isRevealed(entity.pos[0], entity.pos[2]) ?? true);
    this.releaseEnds(shown);
    const kept: Kept = { spans: new Set(), plugs: new Set(), coils: new Set() };
    this.readCables(kept, shown);
    this.drawLaid(kept, shown);
    this.readLead(kept, shown);
    this.dropReplugged();
    this.sweep(kept);
    this.dropLoose(dt);
  }

  /** Draws the lead and any loose cable still on a held coil, once the hands are posed for the frame. */
  syncHeld(heldPoint: HeldPoint): void {
    if (this.lead) {
      const { item, from } = this.lead;
      const hand = heldPoint(item);
      if (hand) {
        this.draw({ itemUid: item.uid, itemType: item.type, from, to: hand.clone() });
      } else {
        this.retire(item.uid);
      }
    }
    for (const { ends, itemUid, line, itemType } of this.loose) {
      const item = ends.some(({ held }) => held) ? this.options.inventory.itemByUid(itemUid) : undefined;
      const at = item && heldPoint(item);
      for (const end of ends) {
        if (at && end.held) {
          end.at.copy(at);
        }
      }
      const [from, to] = ends.map((end) => (end.plug ? { tip: end.at, outward: end.plug.outward } : end.at));
      this.stretch(line, itemType, from!, to!);
    }
  }

  /** A piece drawn away from its place, carried or falling, with the plugs that are in it. */
  withPlugs(piece: Object3D, entity: BlockEntity, def: FurnitureDef): Object3D {
    const { inventory } = this.options;
    const plugs = this.plugPoses(entity, def).flatMap((pose, socket) => {
      const plug = inventory.entities.plugAt(entity, socket);
      const item = plug?.kind === 'laid' ? plug.cable.item : plug && inventory.itemByUid(plug.itemUid);
      return item ? [this.newPlug(item.type, pose)] : [];
    });
    return plugs.length > 0 ? new Group().add(piece, ...plugs) : piece;
  }

  dispose(): void {
    this.sweep({ spans: new Set(), plugs: new Set(), coils: new Set() });
    for (const loose of this.loose.splice(0)) {
      this.clearLoose(loose);
    }
    for (const line of this.spareLines) {
      line.dispose();
    }
    for (const resource of [
      ...this.plugGeometries.values(),
      ...this.coilGeometries.values(),
      ...this.lineMaterials.values(),
      this.plugMaterial,
    ]) {
      resource.dispose();
    }
  }

  private readCables(kept: Kept, shown: Shown): void {
    this.laid.clear();
    for (const host of this.options.inventory.entities.cabled()) {
      for (const { item, socket, to } of host.cables ?? []) {
        if (to) {
          this.laid.set(item.uid, { item, ends: [{ piece: host.uid, socket }, to] });
        } else if (shown(host)) {
          this.showCoil(host, item, socket);
          kept.coils.add(item.uid);
        }
      }
    }
  }

  /** A piece that is carried has no place in the world, so only the end that still stands keeps its plug. */
  private drawLaid(kept: Kept, shown: Shown): void {
    const { entities } = this.options.inventory;
    for (const { item, ends } of this.laid.values()) {
      const [from, to] = ends.map(({ piece, socket }) => {
        const entity = entities.byUid(piece);
        return shown(entity) ? this.showPlug(kept, entity, socket, item.type) : undefined;
      });
      if (from && to) {
        this.draw({ itemUid: item.uid, itemType: item.type, from, to });
        kept.spans.add(item.uid);
      }
    }
  }

  private readLead(kept: Kept, shown: Shown): void {
    const { inventory } = this.options;
    const lead = inventory.entities.leadPiece();
    const item = lead && inventory.itemByUid(lead.lead.itemUid);
    this.lead = undefined;
    if (item && shown(lead.entity)) {
      this.lead = { item, from: this.showPlug(kept, lead.entity, lead.lead.socket, item.type) };
      kept.spans.add(item.uid);
    }
  }

  private cableOf(itemType: string): CableDef {
    return defOf(this.options.registry, itemType).cable!;
  }

  private plugPoses(entity: BlockEntity, def: FurnitureDef): PlugPose[] {
    const directions = socketDirections(entity, def);
    return socketPoints(entity, def).map((point, socket) => ({
      tip: new Vector3(...point).multiplyScalar(this.options.blockSize),
      outward: new Vector3(...directions[socket]!),
    }));
  }

  private newPlug(itemType: string, { tip, outward }: PlugPose): Mesh {
    let geometry = this.plugGeometries.get(itemType);
    if (!geometry) {
      const { look } = this.cableOf(itemType);
      const boxes = look.plug.map(({ position, size, color }) => {
        const box = new BoxGeometry(...size);
        box.translate(...(position.map((value, axis) => value + size[axis]! / 2) as Vec3));
        const { r, g, b } = new Color(color ?? look.color);
        const { count } = box.getAttribute('position');
        box.setAttribute('color', new Float32BufferAttribute(Array.from({ length: count }, () => [r, g, b]).flat(), 3));
        return box;
      });
      geometry = mergeGeometries(boxes)!;
      this.plugGeometries.set(itemType, geometry);
    }
    const mesh = new Mesh(geometry, this.plugMaterial);
    mesh.name = 'cable-plug';
    mesh.receiveShadow = true;
    mesh.position.copy(tip);
    mesh.quaternion.setFromUnitVectors(FORWARD, outward);
    return mesh;
  }

  /** Draws the plug in a standing piece's socket and tells where it seats. */
  private showPlug(kept: Kept, entity: BlockEntity, socket: number, itemType: string): PlugPose {
    const pose = this.plugPoses(entity, this.options.inventory.entities.defOf(entity))[socket]!;
    const key = `${entity.uid}:${socket}:${itemType}`;
    kept.plugs.add(key);
    const plug = this.plugs.get(key);
    if (plug) {
      plug.position.copy(pose.tip);
      plug.quaternion.setFromUnitVectors(FORWARD, pose.outward);
    } else {
      const made = this.newPlug(itemType, pose);
      this.plugs.set(key, made);
      this.group.add(made);
    }
    return pose;
  }

  /** Where the cable leaves an end: the back of its plug, or the point the coil is held at. */
  private tail(itemType: string, end: PlugPose | Vector3): Vec3 {
    if (!isPlug(end)) {
      return end.toArray();
    }
    const length = Math.max(...this.cableOf(itemType).look.plug.map(({ position, size }) => position[2] + size[2]));
    return end.tip.clone().addScaledVector(end.outward, length).toArray();
  }

  private lineMaterial(itemType: string): MeshLambertMaterial {
    const { color } = this.cableOf(itemType).look;
    let material = this.lineMaterials.get(color);
    if (!material) {
      material = withHeightFog(new MeshLambertMaterial({ color }), 'furniture');
      this.lineMaterials.set(color, material);
    }
    return material;
  }

  private newLine(itemType: string): CableLine {
    const material = this.lineMaterial(itemType);
    const line = this.spareLines.pop() ?? new CableLine(material);
    line.mesh.material = material;
    this.group.add(line.mesh);
    return line;
  }

  private stretch(line: CableLine, itemType: string, from: PlugPose | Vector3, to: PlugPose | Vector3): void {
    const { lengthMetres, look } = this.cableOf(itemType);
    line.draw({
      from: this.tail(itemType, from),
      to: this.tail(itemType, to),
      length: lengthMetres,
      thickness: look.thickness,
      ground: this.ground,
    });
  }

  /** Redraws a cable's line only when an end moved or the ground under it changed. */
  private draw(span: Span): void {
    let drawn = this.drawn.get(span.itemUid);
    if (drawn && !drawn.stale && samePoint(drawn.span.from, span.from) && samePoint(drawn.span.to, span.to)) {
      return;
    }
    if (!drawn) {
      drawn = { line: this.newLine(span.itemType), span, stale: false };
      this.drawn.set(span.itemUid, drawn);
    }
    drawn.span = span;
    drawn.stale = false;
    this.stretch(drawn.line, span.itemType, span.from, span.to);
  }

  /** A changed cell, or a column that arrived or left, makes the lines over it redraw. */
  private groundEdited(cx: number, cz: number, cell: Readonly<Vec3> | undefined): void {
    const { blockSize } = this.options;
    const [x, z, reach] = cell
      ? [cell[0] + 0.5, cell[2] + 0.5, EDIT_REACH]
      : [(cx + 0.5) * CHUNK, (cz + 0.5) * CHUNK, CHUNK + EDIT_REACH];
    for (const drawn of this.drawn.values()) {
      const { from, to } = drawn.span;
      const [a, b] = [from, to].map((end) => (isPlug(end) ? end.tip : end)) as [Vector3, Vector3];
      drawn.stale ||= distanceAcross(x * blockSize, z * blockSize, a, b) <= reach * blockSize;
    }
  }

  /** A coil waiting at a socket hangs in front of it, or beside the plug that has taken the socket since. */
  private showCoil(host: BlockEntity, item: Item, socket: number): void {
    const { models, registry, inventory } = this.options;
    const { entities } = inventory;
    const taken = entities.plugAt(host, socket) !== undefined;
    const key = [host.uid, host.pos, host.facing, host.tip, socket, taken, models.version].join(':');
    const shown = this.coils.get(item.uid);
    if (shown?.key === key) {
      return;
    }
    shown?.object.removeFromParent();
    const { tip, outward } = this.plugPoses(host, entities.defOf(host))[socket]!;
    const [right, up, back] = rotationOf(host).map((axis) => new Vector3(...axis)) as [Vector3, Vector3, Vector3];
    const look = itemLook(registry, item);
    const model = (look && models.groundLook(look)) ?? this.plainCoil(item.type);
    const bounds = new Box3().setFromObject(model);
    const centre = bounds.getCenter(new Vector3());
    const size = bounds.getSize(new Vector3());
    model.position.sub(centre);
    const object = new Group().add(model);
    object.quaternion.setFromRotationMatrix(new Matrix4().makeBasis(right, up, back));
    const clear = Math.max(size.x, size.y, size.z) / 2;
    object.position.copy(tip).addScaledVector(outward, clear);
    if (taken) {
      object.position.addScaledVector(Math.abs(outward.dot(right)) > 0.5 ? back : right, clear * 2);
    }
    object.name = 'cable-coil';
    this.group.add(object);
    this.coils.set(item.uid, { key, object });
  }

  /** The coil while its model has not loaded, or when its item names none. */
  private plainCoil(itemType: string): Mesh {
    let geometry = this.coilGeometries.get(itemType);
    if (!geometry) {
      const { thickness } = this.cableOf(itemType).look;
      geometry = new TorusGeometry(COIL_RADIUS_METRES, thickness * 2, 6, 20);
      this.coilGeometries.set(itemType, geometry);
    }
    return new Mesh(geometry, this.lineMaterial(itemType));
  }

  /** Returns a line to the spares. */
  private retire(itemUid: number): void {
    const drawn = this.drawn.get(itemUid);
    if (drawn) {
      this.drawn.delete(itemUid);
      this.spare(drawn.line);
    }
  }

  private spare(line: CableLine): void {
    line.mesh.visible = false;
    this.spareLines.push(line);
  }

  /** Takes away everything drawn that the frame did not keep. */
  private sweep(kept: Kept): void {
    for (const uid of this.drawn.keys()) {
      if (!kept.spans.has(uid)) {
        this.retire(uid);
      }
    }
    for (const [key, plug] of this.plugs) {
      if (!kept.plugs.has(key)) {
        plug.removeFromParent();
        this.plugs.delete(key);
      }
    }
    for (const [uid, { object }] of this.coils) {
      if (!kept.coils.has(uid)) {
        object.removeFromParent();
        this.coils.delete(uid);
      }
    }
  }

  /**
   * Lets go of the cables that came out since the last frame. A cable unplugged by hand stays in the hand, so only a
   * pull-out, an over-stretch or a coil let go of drops its ends.
   */
  private releaseEnds(shown: Shown): void {
    for (const { kind, itemUid, itemType } of this.events.read()) {
      const held = this.inHand(itemUid);
      // A cable falls once: a plug pulled by hand and a coil let go in one frame tell of it twice.
      if ((kind !== 'snap' && !(kind === 'unplug' && !held)) || this.loose.some((loose) => loose.itemUid === itemUid)) {
        continue;
      }
      const ends = this.lastEnds(itemUid, shown);
      if (!ends) {
        continue;
      }
      this.retire(itemUid);
      const line = this.newLine(itemType);
      const falling = ends.map((end): FallingEnd => {
        const mesh = isPlug(end) ? this.newPlug(itemType, end) : undefined;
        if (mesh) {
          this.group.add(mesh);
        }
        return {
          at: isPlug(end) ? end.tip.clone() : end.clone(),
          ...(mesh && isPlug(end) ? { plug: { mesh, outward: end.outward } } : {}),
          held: held && !isPlug(end),
          speed: 0,
          resting: false,
        };
      }) as [FallingEnd, FallingEnd];
      this.loose.push({ line, itemUid, itemType, ends: falling, ageRealSeconds: 0 });
    }
  }

  private inHand(itemUid: number): boolean {
    return Object.values(this.options.inventory.hands).some((item) => item?.uid === itemUid);
  }

  /** A cable plugged in again is drawn as that, so what fell from it goes at once. */
  private dropReplugged(): void {
    const paidOut = this.options.inventory.entities.leadPiece()?.lead.itemUid;
    for (const loose of [...this.loose]) {
      if (loose.itemUid === paidOut || this.laid.has(loose.itemUid)) {
        this.removeLoose(loose);
      }
    }
  }

  /** The ends a cable had when it was last seen; a laid one that a carried piece hid had them at its sockets. */
  private lastEnds(itemUid: number, shown: Shown): readonly (PlugPose | Vector3)[] | undefined {
    const span = this.drawn.get(itemUid)?.span;
    if (span) {
      return [span.from, span.to];
    }
    const { entities } = this.options.inventory;
    const ends = this.laid.get(itemUid)?.ends.flatMap(({ piece, socket }) => {
      const entity = entities.byUid(piece);
      return shown(entity) ? [this.plugPoses(entity, entities.defOf(entity))[socket]!] : [];
    });
    return ends?.length === 2 ? ends : undefined;
  }

  private dropLoose(dt: number): void {
    const step = Math.max(0, dt);
    for (const loose of [...this.loose]) {
      loose.ageRealSeconds += step;
      if (loose.ageRealSeconds >= LOOSE_REAL_SECONDS) {
        this.removeLoose(loose);
        continue;
      }
      const held = this.inHand(loose.itemUid);
      for (const end of loose.ends) {
        // An end whose coil has left the hand falls from where it was.
        end.held &&= held;
        if (!(end.held || end.resting)) {
          this.fall(end, step, this.cableOf(loose.itemType).look.thickness / 2);
        }
      }
    }
  }

  private fall(end: FallingEnd, dt: number, clearance: number): void {
    end.speed += this.options.gravityMetresPerSimSecondSquared * dt;
    const { x, y, z } = end.at;
    const floor = this.ground(x, z, y, y - FALL_METRES);
    const next = y - end.speed * dt;
    if (floor === 'blocked' || (floor !== undefined && next <= floor + clearance)) {
      end.at.y = floor === 'blocked' ? y : floor + clearance;
      end.resting = true;
    } else {
      end.at.y = next;
    }
    end.plug?.mesh.position.copy(end.at);
  }

  private removeLoose(loose: Loose): void {
    this.loose.splice(this.loose.indexOf(loose), 1);
    this.clearLoose(loose);
  }

  private clearLoose({ line, ends }: Loose): void {
    this.spare(line);
    for (const { plug } of ends) {
      plug?.mesh.removeFromParent();
    }
  }
}
