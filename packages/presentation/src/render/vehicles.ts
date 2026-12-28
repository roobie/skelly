import type { Registry } from '@skelly/engine/content';
import type { Inventory, Item } from '@skelly/engine/inventory';
import type { ColumnReveal } from '@skelly/engine/mesh';
import type { SkyBounds } from '@skelly/engine/sky';
import {
  applyPose,
  blockingBoxes,
  fuelLevel,
  fuelTanksOf,
  invertPose,
  parkedPlacementOf,
  projectVehicleParts,
  type RigidPose,
  seatedPose,
  stowedKit,
  swingClock,
  type VehicleInstances,
  VehicleOccupancy,
  type VehiclePartProjection,
  vehiclePartPoses,
} from '@skelly/engine/vehicles';
import { CHUNK, toChunk, type Vec3 } from '@skelly/engine/world';
import type { ModelBox } from '@skelly/thing-core/schema';
import { Box3, type BufferGeometry, Group, type Material, Matrix4, Mesh, type Object3D, Vector3 } from 'three';
import { cabModelOf } from '../vehicle/cab.ts';
import { standingNeedlesOf } from '../vehicle/carDrawing.ts';
import { type ItemLook, itemFinishLook, itemFinishName, itemLook, partBand, partMarks } from './itemLook.ts';
import {
  applyItemStateLook,
  disposeItemState,
  disposeItemStateMaterials,
  materialLook,
  takeStateGeometry,
} from './itemStateLook.ts';
import type { ModelLibrary } from './models.ts';
import { setShadowCasterClass } from './shadowCasterClasses.ts';
import { type SharedCopy, SharedSkyMaterials } from './sharedSkyMaterials.ts';
import { addSkyCellAnchors, OwnGeometry } from './skyAnchor.ts';
import { freezeMatrices } from './staticMatrices.ts';
import { isFinished, type VehicleFinishes } from './vehicleFinishes.ts';
import { blockedBy, type Lighting, lightingOf, relight, type Surface, samePose } from './vehicleRelight.ts';

type Vehicle = NonNullable<ReturnType<VehicleInstances['get']>>;
type PartPose = VehiclePartProjection['pose'];

/** One item stowed in a part's slot, and how it looks. */
interface Kit {
  readonly slot: string;
  readonly item: Item;
  readonly look: ItemLook;
}

/**
 * What a build is drawn from beyond content and the renderer's own settings, which last as long as the renderer: its
 * record, which the instance store replaces on every change to the build; what the projection and the paint read of
 * its parts' items, which an item may change in place, a holder's contents included; the kit stowed in its parts'
 * slots, as of an inventory version; whether finishes show; and the part and kit models it lacks. A build is drawn
 * once none of those is still to arrive (`ModelLibrary.awaiting`; `VehicleMeshes.inUse` says when it cannot wait), so
 * while the build waits for none and the rest stands, so does its drawing, and it needs no projection.
 */
interface DrawnFrom {
  readonly vehicle: Vehicle;
  /** Per fitting, as `itemFinishName` paints it, and the identity and band its marks show. */
  readonly items: readonly (readonly [
    type: string,
    cargo: Item['cargo'],
    finish: string | undefined,
    uid: number,
    band: number | undefined,
  ])[];
  /**
   * Per fitting, its stowed kit's slots and look keys. Kit changes in place inside the fitted item, which no record
   * replacement shows, but always with the inventory's version; so it is read again only once that has moved.
   */
  readonly kit: readonly string[];
  readonly kitVersion: number;
  readonly finished: boolean;
  readonly lacking: readonly string[];
}

/** A sync starts no further first drawing once its first drawings have anchored this many vertices. */
const FIRST_DRAWING_VERTICES = 20_000;

/** What one sync draws the builds as of. */
interface Frame {
  readonly vehicles: VehicleInstances;
  readonly light: VehicleOccupancy;
  readonly simSeconds: number;
  readonly version: number;
  readonly seatedIn: number | undefined;
}

/** How long a frame spends bringing anchors up to date, across every build. */
const RELIGHT_MS = 2;

/** Starts one frame's share of relighting, giving what says, between two runs of it, that the share is spent. */
type RelightSlice = () => () => boolean;

const timeSlice: RelightSlice = () => {
  const until = performance.now() + RELIGHT_MS;
  return () => performance.now() >= until;
};

/** Anchors on their way to a build's newest poses. */
interface Relight {
  readonly run: Generator<undefined, void>;
  readonly to: Lighting;
  /** The sync that asked for it, which spends nothing on it: that frame already pays for the change itself. */
  readonly asked: number;
}

interface RenderedVehicle {
  /** `drawingOf` what is drawn, which a part swinging leaves alone. */
  readonly drawing: string;
  /** What the drawing was last found to stand for; a change that leaves the drawing alone updates it. */
  drawnFrom: DrawnFrom;
  readonly group: Group;
  /** The geometry anchored for this build alone and its holds on shared materials, given up with it. */
  readonly owned: readonly Pick<BufferGeometry, 'dispose'>[];
  /** Each drawn part's posing group by fitting id, which a swing moves without a rebuild. */
  readonly posed: ReadonlyMap<string, Group>;
  readonly surfaces: readonly Surface[];
  /** What the anchors as they are were read from. */
  lit: Lighting;
  relight?: Relight | undefined;
  /** The parts posed off where they are saved at the last frame, which the next frame stands right once they rest. */
  swung: ReadonlySet<string>;
  /** The simulation's pose the group is drawn at, when no mover draws it. */
  stood?: RigidPose | undefined;
  readonly needles: Needles | undefined;
}

/**
 * A drawing's needles. What each shows turns it on the part it rests on, so it is written into the frozen matrix alone,
 * inside the pose that part gives it.
 */
interface Needles {
  readonly ids: ReadonlySet<string>;
  readonly at: ReturnType<typeof standingNeedlesOf>;
  /** The fuel the matrices stand at; undefined once something has posed the parts afresh. */
  shown?: number | undefined;
  /**
   * What the tanks were last read as of. Fuel changes in place in a tank's item, with no new record: a pour or a draw
   * moves the inventory's version, and a running engine's burn replaces the build's driven state.
   */
  read?: {
    readonly vehicle: Vehicle;
    readonly version: number;
    readonly driven: ReturnType<VehicleInstances['driven']>;
    readonly fuel: number;
  };
}

/**
 * A fitting as it is drawn: values only, so what draws it holds nothing it could change the build through.
 */
export interface DrawnPart {
  readonly fittingId: string;
  readonly model: string | undefined;
  readonly finish: ReturnType<typeof itemFinishLook>;
  readonly marks: ReturnType<typeof partMarks>;
  readonly transform: VehiclePartProjection['transform'];
  readonly pose: PartPose;
  readonly kit: readonly { readonly look: ItemLook; readonly pose: PartPose }[];
}

const drawnPart = (registry: Registry, part: VehiclePartProjection, kit: readonly Kit[]): DrawnPart => ({
  fittingId: part.fittingId,
  model: part.model,
  finish: itemFinishLook(registry, part.item),
  marks: partMarks(registry, part.item),
  transform: part.transform,
  pose: part.pose,
  kit: kit.map(({ slot, item, look }) => ({
    look,
    pose: seatedPose(registry, { owner: part.item.type, slot, item: item.type, mirror: part.transform.mirror }),
  })),
});

const materialsOf = (mesh: Mesh): Material[] => (Array.isArray(mesh.material) ? mesh.material : [mesh.material]);

/** Everything the drawn models come from; the parts' saved poses only say where the same models stand. */
const drawingOf = (
  parts: readonly VehiclePartProjection[],
  { items, kit, finished, lacking }: Pick<DrawnFrom, 'items' | 'kit' | 'finished' | 'lacking'>,
): string =>
  JSON.stringify([
    items,
    kit,
    finished,
    lacking,
    parts.map(({ fittingId, item, model, transform }) => [
      fittingId,
      item.uid,
      model,
      transform.position,
      transform.yaw,
      transform.mirror,
    ]),
  ]);

/** Each mesh under a build's posing groups, with what stands it there. */
const surfacesOf = (posed: ReadonlyMap<string, Group>): Surface[] => {
  const surfaces: Surface[] = [];
  for (const [fittingId, root] of posed) {
    root.traverse((mesh) => {
      if (mesh instanceof Mesh) {
        const chain: Matrix4[] = [];
        for (let node: Object3D = mesh; node !== root; node = node.parent!) {
          chain.unshift(node.matrix.clone());
        }
        surfaces.push({ fittingId, mesh, chain });
      }
    });
  }
  return surfaces;
};

const poseMatrix = ({ rotation: r, translation: t }: PartPose | RigidPose, into: Matrix4): Matrix4 =>
  into.set(r[0], r[1], r[2], t[0], r[3], r[4], r[5], t[1], r[6], r[7], r[8], t[2], 0, 0, 0, 1);

/** Stands a part's posing group at `pose`; a rigid pose decomposes with unit scale. */
const setPose = (posed: Group, pose: PartPose): void => {
  poseMatrix(pose, new Matrix4()).decompose(posed.position, posed.quaternion, posed.scale);
};

/** The box round everything `parts` draw where the build is parked, in world metres. */
const parkedReach = (parts: readonly VehiclePartProjection[]): Box3 => {
  const reach = new Box3();
  const corner = new Vector3();
  for (const { min, max } of parts.flatMap(blockingBoxes)) {
    reach.expandByPoint(corner.set(...min));
    reach.expandByPoint(corner.set(...max));
  }
  return reach;
};

/** A part's pose as a three.js parent of its placed model, or a stowed item's as the parent of its model. */
const posedHolder = (pose: PartPose): Group => {
  const posed = new Group();
  setPose(posed, pose);
  return posed;
};

/**
 * A part's stowed kit at the part's site, each model held at its seated pose (`seatedPose`). The site is never
 * mirrored, even for a far twin's part, since kit is never reflected; the pose already stands it at the reflected slot.
 */
export const kitSite = (
  site: { readonly position: Readonly<Vec3>; readonly yaw: number },
  kit: readonly { readonly pose: PartPose; readonly model: Object3D }[],
): Group | undefined => {
  if (kit.length === 0) {
    return undefined;
  }
  const group = new Group();
  group.position.set(...site.position);
  group.rotation.y = site.yaw;
  for (const { pose, model } of kit) {
    model.traverse((object) => {
      object.castShadow = true;
      object.receiveShadow = true;
    });
    const holder = posedHolder(pose);
    holder.add(model);
    group.add(holder);
  }
  return group;
};

/** A fitting's stowed kit and how each item looks. */
const kitOf = (registry: Registry, item: Item): Kit[] =>
  stowedKit(registry, item).flatMap(({ slot, item: stowed }) => {
    const look = itemLook(registry, stowed);
    return look ? [{ slot, item: stowed, look }] : [];
  });

/** What a fitting's kit is drawn from, to tell it apart from the kit drawn. */
const kitKey = (kit: readonly Kit[]): string => kit.map(({ slot, look }) => `${slot}=${look.key}`).join('|');

/** A build's parts where it is placed, as they are drawn. */
export const vehicleDrawing = (
  registry: Registry,
  vehicleId: number,
  vehicle: Vehicle,
  blockSize: number,
): readonly DrawnPart[] =>
  projectVehicleParts(registry, vehicleId, vehicle, blockSize).map((part) =>
    drawnPart(registry, part, kitOf(registry, part.item)),
  );

/**
 * The side of a drawn build a viewer at `viewer`, in world metres, stands at, as a yaw about the middle of its parts.
 * The drawing stands where the build is placed, so the viewer of a build carried to `pose` is brought back with it.
 */
export const facingYaw = (drawn: readonly DrawnPart[], viewer: Readonly<Vec3>, pose: RigidPose | undefined): number => {
  const [x, , z] = pose ? applyPose(invertPose(pose), viewer) : viewer;
  const middle = (axis: 0 | 2) =>
    drawn.reduce((sum, { transform }) => sum + transform.position[axis], 0) / drawn.length;
  return Math.atan2(x - middle(0), z - middle(2));
};

/** A build drawn away from where it is parked, as world-metre transforms over how it is drawn parked. */
export interface VehicleCarry {
  /** Moves the whole build. */
  readonly body: Matrix4;
  /** Moves single parts by fitting id before `body` does, such as a wheel turned about its axle. */
  readonly parts: ReadonlyMap<string, Matrix4>;
}

/** Occupied production vehicle parts, grouped per instance so one changed build leaves its neighbours intact. */
export class VehicleMeshes {
  readonly group = new Group();
  private readonly rendered = new Map<number, RenderedVehicle>();
  private readonly carries = new Map<number, VehicleCarry>();
  private readonly registry: Registry;
  private readonly models: ModelLibrary;
  private readonly blockSize: number;
  private readonly finishes: Pick<VehicleFinishes, 'enabled' | 'dress'> | undefined;
  private readonly reveal: ColumnReveal | undefined;
  /** Each build's `parkedReach`, as of the record it was projected from. */
  private readonly reaches = new Map<number, { readonly vehicle: Vehicle; readonly box: Box3 }>();
  private readonly materials = new SharedSkyMaterials();
  private readonly drawnBox = new Box3();
  private readonly drawnPose = new Matrix4();
  private occupied: { vehicles: VehicleInstances; light: VehicleOccupancy } | undefined;
  /** What each build that waits for models to be drawn was last found to be drawn from. */
  private readonly waiting = new Map<number, DrawnFrom>();
  /** The vertices first drawings have anchored in this sync. */
  private anchored = 0;
  private syncs = 0;
  /** The inventory's version at the last sync. */
  private version = 0;
  private readonly slice: RelightSlice;
  /** The vehicles' `revision` and `builtRevision` as the reaches were last checked against them. */
  private reachRevision = 0;
  private reachBuilt = 0;

  constructor(
    registry: Registry,
    models: ModelLibrary,
    blockSize: number,
    {
      finishes,
      reveal,
      slice = timeSlice,
    }: {
      finishes?: Pick<VehicleFinishes, 'enabled' | 'dress'> | undefined;
      reveal?: ColumnReveal | undefined;
      /** A frame's share of relighting; by default a few milliseconds. */
      slice?: RelightSlice | undefined;
    } = {},
  ) {
    setShadowCasterClass(this.group, 'vehicles');
    this.registry = registry;
    this.models = models;
    this.blockSize = blockSize;
    this.finishes = finishes;
    this.reveal = reveal;
    this.slice = slice;
  }

  groupFor(id: number): Object3D | undefined {
    return this.rendered.get(id)?.group;
  }

  /**
   * The box, along the world's axes and in metres, round points of build `id`'s own frame where the build is drawn now:
   * parked, stood where the simulation has it, or carried. Undefined for no points.
   */
  drawnBounds(id: number, vehicle: Vehicle, points: readonly Readonly<Vec3>[]): ModelBox | undefined {
    if (points.length === 0) {
      return undefined;
    }
    const { position, yaw } = parkedPlacementOf(vehicle, this.blockSize);
    const parked = new Matrix4().makeRotationY(yaw).setPosition(...position);
    // A build not yet drawn, as one never yet in a shown column, has no matrix to read.
    const drawn = this.rendered.get(id)?.group.matrix ?? this.movedTo(id);
    const frame = drawn ? parked.premultiply(drawn) : parked;
    const box = new Box3();
    const point = new Vector3();
    for (const at of points) {
      box.expandByPoint(point.set(...at).applyMatrix4(frame));
    }
    return { min: box.min.toArray(), max: box.max.toArray() };
  }

  /**
   * Draws build `id` carried by `carry` until another call changes it, or where the simulation has it once `carry` is
   * undefined. A rebuild keeps the carry, so the build does not jump back while it is carried.
   */
  carry(id: number, carry: VehicleCarry | undefined): void {
    const rendered = this.rendered.get(id);
    if (carry) {
      this.carries.set(id, carry);
    } else {
      this.carries.delete(id);
      // The parked matrices are composed again from the untouched position, rotation and scale.
      if (rendered) {
        freezeMatrices(rendered.group);
        rendered.stood = undefined;
      }
    }
    if (rendered) {
      if (rendered.needles) {
        rendered.needles.shown = undefined;
      }
      this.applyCarry(id, rendered);
    }
  }

  /** Writes the carry into the frozen matrices alone, so the parked pose stays in each node's position and rotation. */
  private applyCarry(id: number, rendered: RenderedVehicle): void {
    const { group, posed, needles } = rendered;
    const carry = this.carries.get(id);
    if (!carry) {
      this.standAt(rendered, this.occupied?.vehicles.carried(id)?.pose);
      this.standNeedles(rendered, id);
      return;
    }
    group.matrix.copy(carry.body);
    group.matrixWorldNeedsUpdate = true;
    for (const [fittingId, part] of posed) {
      const moved = carry.parts.get(fittingId);
      if (moved) {
        part.matrix.compose(part.position, part.quaternion, part.scale);
        if (needles?.ids.has(fittingId)) {
          part.matrix.multiply(moved);
        } else {
          part.matrix.premultiply(moved);
        }
      } else {
        part.updateMatrix();
      }
      part.matrixWorldNeedsUpdate = true;
    }
  }

  /** Draws a build no mover draws where the simulation has it, which a load may give away from where it is placed. */
  private standAt(rendered: RenderedVehicle, pose: RigidPose | undefined): void {
    if (rendered.stood === pose) {
      return;
    }
    const { group } = rendered;
    if (pose) {
      poseMatrix(pose, group.matrix);
    } else {
      group.updateMatrix();
    }
    group.matrixWorldNeedsUpdate = true;
    rendered.stood = pose;
  }

  /** Stands a standing build's needles at what its tanks hold, reading them only once something may have changed it. */
  private standNeedles({ needles, posed }: RenderedVehicle, id: number): void {
    const vehicles = this.occupied?.vehicles;
    const vehicle = vehicles?.get(id);
    if (!(needles && vehicles && vehicle)) {
      return;
    }
    const driven = vehicles.driven(id);
    const { version } = this;
    if (needles.read?.vehicle !== vehicle || needles.read.version !== version || needles.read.driven !== driven) {
      const fuel = fuelLevel(this.registry, fuelTanksOf(this.registry, vehicle));
      needles.read = { vehicle, version, driven, fuel };
    }
    const { fuel } = needles.read;
    if (fuel === needles.shown) {
      return;
    }
    needles.shown = fuel;
    for (const [fittingId, matrix] of needles.at(fuel)) {
      const part = posed.get(fittingId);
      if (part) {
        part.matrix.compose(part.position, part.quaternion, part.scale).multiply(matrix);
        part.matrixWorldNeedsUpdate = true;
      }
    }
  }

  /** Stands parts at `poses` within the build, and has its needles shown afresh, which that undoes. */
  private standParts({ posed, needles }: RenderedVehicle, poses: Iterable<readonly [string, PartPose]>): void {
    for (const [fittingId, pose] of poses) {
      const part = posed.get(fittingId);
      if (part) {
        setPose(part, pose);
        freezeMatrices(part);
      }
    }
    if (needles) {
      needles.shown = undefined;
    }
  }

  /** The needles a drawing of `vehicle` poses; nothing for a build that shows no value. */
  private needlesOf(vehicle: Vehicle): Needles | undefined {
    const { gauges } = cabModelOf(this.registry, vehicle);
    if (gauges.length === 0) {
      return undefined;
    }
    return {
      ids: new Set(gauges.map(({ fittingId }) => fittingId)),
      at: standingNeedlesOf(parkedPlacementOf(vehicle, this.blockSize), gauges),
    };
  }

  /** How build `id` is drawn moved from where it is parked: carried, or stood where the simulation has it. */
  private movedTo(id: number): Matrix4 | undefined {
    const carried = this.occupied?.vehicles.carried(id)?.pose;
    return this.carries.get(id)?.body ?? (carried && poseMatrix(carried, this.drawnPose));
  }

  /** Whether any column build `id` reaches into is shown, judged by where it is drawn. */
  private shows(id: number, parked: Box3, reveal: ColumnReveal): boolean {
    if (parked.isEmpty()) {
      return true;
    }
    const moved = this.movedTo(id);
    const box = this.drawnBox.copy(parked);
    if (moved) {
      box.applyMatrix4(moved);
    }
    const column = (metres: number) => toChunk(Math.floor(metres / this.blockSize));
    for (let x = column(box.min.x); x <= column(box.max.x); x++) {
      for (let z = column(box.min.z); z <= column(box.max.z); z++) {
        if (reveal.isRevealed(x * CHUNK, z * CHUNK)) {
          return true;
        }
      }
    }
    return false;
  }

  /**
   * Draws the inventory's vehicles as they stand at sim second `time`, which a part swinging open or shut is timed by,
   * with the kit stowed in them as the inventory's `version` says it last changed. `seatedIn` is the build the player
   * sits in.
   */
  sync({ vehicles, version }: Pick<Inventory, 'vehicles' | 'version'>, time: number, seatedIn?: number): void {
    if (this.occupied?.vehicles === vehicles) {
      this.forgetRestowedReaches(vehicles);
    } else {
      this.occupied = { vehicles, light: VehicleOccupancy.of(this.registry, vehicles, this.blockSize, 'light') };
      this.reaches.clear();
      this.reachRevision = vehicles.revision;
      this.reachBuilt = vehicles.builtRevision;
    }
    this.anchored = 0;
    this.syncs += 1;
    this.version = version;
    const live = new Set<number>();
    const frame = { vehicles, light: this.occupied.light, simSeconds: time, version, seatedIn };
    for (const [id, vehicle] of vehicles.records) {
      live.add(id);
      this.syncVehicle(id, vehicle, frame);
    }
    this.removeMissing(live);
    this.advanceRelights();
  }

  /** Spends one frame's share on the shown builds whose anchors are behind their poses, one build after another. */
  private advanceRelights(): void {
    let spent: (() => boolean) | undefined;
    for (const rendered of this.rendered.values()) {
      const { relight: job, group } = rendered;
      if (!job || job.asked === this.syncs || group.parent !== this.group) {
        continue;
      }
      spent ??= this.slice();
      while (!job.run.next().done) {
        if (spent()) {
          return;
        }
      }
      rendered.lit = job.to;
      rendered.relight = undefined;
    }
  }

  /**
   * Forgets the reach of each build whose kit may have changed (`VehicleInstances.restowed`), which no new record tells
   * of. A build under way is named at every step too, which builds nothing and so is passed over.
   */
  private forgetRestowedReaches(vehicles: VehicleInstances): void {
    if (vehicles.builtRevision !== this.reachBuilt) {
      this.reachBuilt = vehicles.builtRevision;
      const changed = vehicles.changesSince(this.reachRevision);
      if (changed) {
        for (const id of changed) {
          this.reaches.delete(id);
        }
      } else {
        this.reaches.clear();
      }
    }
    this.reachRevision = vehicles.revision;
  }

  /**
   * Whether build `id` is in use, sat in or drawn by a mover. Such a build is never left undrawn: its first drawing
   * waits for no turn, it is made as soon as any part model is in, and it is drawn once more when the rest have arrived
   * or failed.
   */
  private inUse(id: number, { vehicles, seatedIn }: Frame): boolean {
    return id === seatedIn || this.carries.has(id) || vehicles.carried(id)?.moving === true;
  }

  /**
   * Takes build `id` out of the scene, or puts it back, as its columns are shown; false while it is hidden, when it is
   * left as last drawn.
   */
  private showInScene(id: number, vehicle: Vehicle, project: () => readonly VehiclePartProjection[]): boolean {
    let reach = this.reaches.get(id);
    if (this.reveal && reach?.vehicle !== vehicle) {
      reach = { vehicle, box: parkedReach(project()) };
      this.reaches.set(id, reach);
    }
    const shown = !this.reveal || this.shows(id, reach!.box, this.reveal);
    const previous = this.rendered.get(id);
    if (!previous) {
      return shown;
    }
    if (!shown) {
      this.group.remove(previous.group);
      this.applyCarry(id, previous);
    } else if (previous.group.parent !== this.group) {
      this.group.add(previous.group);
      previous.group.matrixWorldNeedsUpdate = true;
    }
    return shown;
  }

  private syncVehicle(id: number, vehicle: ReturnType<VehicleInstances['get']>, frame: Frame): void {
    if (!vehicle) {
      return;
    }
    let projected: readonly VehiclePartProjection[] | undefined;
    const project = () => {
      projected ??= projectVehicleParts(this.registry, id, vehicle, this.blockSize);
      return projected;
    };
    if (!this.showInScene(id, vehicle, project)) {
      return;
    }
    const previous = this.rendered.get(id);
    const held = this.waiting.get(id);
    if (!held && previous && this.stands(previous.drawnFrom, vehicle, frame.version)) {
      // Its kit was read again and found standing, so it is not read again until the inventory next changes.
      if (previous.drawnFrom.kitVersion !== frame.version) {
        previous.drawnFrom = { ...previous.drawnFrom, kitVersion: frame.version };
      }
      this.pose(previous, id, frame);
      return;
    }
    const needed = !previous && this.inUse(id, frame);
    const turnSpent = !(previous || needed) && this.anchored >= FIRST_DRAWING_VERTICES;
    const stillWaits =
      !needed &&
      held &&
      this.stands(held, vehicle, frame.version) &&
      held.lacking.some((model) => this.models.awaiting(model));
    if (stillWaits) {
      this.waiting.set(id, { ...held, kitVersion: frame.version });
    }
    if (!(turnSpent || stillWaits)) {
      this.redraw(id, vehicle, project(), frame);
    } else if (previous) {
      this.pose(previous, id, frame);
    }
  }

  /** Stands a drawn build's swinging parts and its place as the simulation and any mover have them. */
  private pose(rendered: RenderedVehicle, id: number, { vehicles, simSeconds }: Frame): void {
    this.swing(rendered, id, vehicles, simSeconds);
    this.applyCarry(id, rendered);
  }

  private redraw(id: number, vehicle: Vehicle, parts: readonly VehiclePartProjection[], frame: Frame): void {
    const { light, version } = frame;
    const previous = this.rendered.get(id);
    const kits = parts.map(({ item }) => kitOf(this.registry, item));
    const drawnFrom = this.drawnFrom(vehicle, parts, kits, version);
    // Until every model is in or given up, a build drawn before keeps its drawing and a new one is not drawn, unless
    // it is in use.
    const awaited = drawnFrom.lacking.some((model) => this.models.awaiting(model));
    if (awaited) {
      this.waiting.set(id, drawnFrom);
      // With no part to draw yet, an empty drawing would pass for the one drawn at once.
      const atOnce =
        !previous && this.inUse(id, frame) && parts.some(({ model }) => model && this.models.hasPart(model));
      if (!atOnce) {
        if (previous) {
          this.pose(previous, id, frame);
        }
        return;
      }
    }
    // A build that waits for nothing more is forgotten only once it is drawn, so a drawing that fails is tried again.
    const settle = () => {
      if (!awaited) {
        this.waiting.delete(id);
      }
    };
    const drawing = drawingOf(parts, drawnFrom);
    if (previous?.drawing === drawing) {
      settle();
      previous.drawnFrom = drawnFrom;
      this.restand(previous, parts, id, light);
      this.pose(previous, id, frame);
      return;
    }
    const lit = lightingOf(id, parts, light, this.blockSize);
    const { vertices, ...assembled } = this.assemble(parts, kits, lit);
    const rendered: RenderedVehicle = {
      drawing,
      drawnFrom,
      lit,
      ...assembled,
      swung: new Set(previous?.swung),
      needles: this.needlesOf(vehicle),
    };
    settle();
    // Dropped only now, so what the two drawings share is not freed and made again between them.
    if (previous) {
      this.drop(previous);
    } else {
      this.anchored += vertices;
    }
    this.group.add(rendered.group);
    this.rendered.set(id, rendered);
    this.pose(rendered, id, frame);
  }

  /**
   * Stands a drawing's parts at their saved poses, at once, and asks for the anchors to follow. A swing under way or a
   * carry then moves them from there, but neither is needed: one that ended unseen leaves nothing to set the part by.
   */
  private restand(
    rendered: RenderedVehicle,
    parts: readonly VehiclePartProjection[],
    id: number,
    light: VehicleOccupancy,
  ): void {
    const { poses } = rendered.relight?.to ?? rendered.lit;
    const moved = parts.filter(({ fittingId, pose }) => !samePose(poses.get(fittingId)!, pose));
    if (moved.length === 0) {
      return;
    }
    this.standParts(
      rendered,
      moved.map(({ fittingId, pose }) => [fittingId, pose]),
    );
    // Always from what the anchors are, never from a target a dropped run did not reach.
    const to = lightingOf(id, parts, light, this.blockSize);
    rendered.relight = { to, asked: this.syncs, run: relight(rendered.surfaces, rendered.lit, to, this.blockSize) };
  }

  /** A drawing of a build, finished outside the scene; one that fails gives up all it took. */
  private assemble(
    parts: readonly VehiclePartProjection[],
    kits: readonly (readonly Kit[])[],
    { boxes, cells }: Lighting,
  ): Pick<RenderedVehicle, 'group' | 'posed' | 'owned' | 'surfaces'> & { readonly vertices: number } {
    const posed = new Map<string, Group>();
    const group = new Group();
    const owned: Pick<BufferGeometry, 'dispose'>[] = [];
    try {
      for (const [index, part] of parts.entries()) {
        const partPose = this.drawPart(drawnPart(this.registry, part, kits[index]!));
        if (partPose) {
          group.add(partPose);
          posed.set(part.fittingId, partPose);
        }
      }
      // A vehicle's parts move only when a swing, a carry or a change of pose moves them, each composing them again.
      freezeMatrices(group);
      // Anchored as the build stands saved, so a swinging part samples the sky from where it comes to rest.
      const vertices = this.anchorToSky(group, owned, { blocked: blockedBy(cells), own: [...boxes.values()].flat() });
      return { group, posed, owned, surfaces: surfacesOf(posed), vertices };
    } catch (error) {
      disposeItemState(group);
      for (const resource of owned) {
        resource.dispose();
      }
      throw error;
    }
  }

  /**
   * A build drawn by itself, away from the world and its sky, parked as `vehicleDrawing` gives it. Its models load as
   * the world's do, so one drawn before they arrive lacks them until it is drawn again.
   */
  depict(parts: readonly DrawnPart[]): { readonly model: Group; readonly dispose: () => void } {
    const model = new Group();
    try {
      for (const part of parts) {
        // No coat: it mirrors the world's sky, which this drawing is away from.
        const partPose = this.drawPart(part, { coat: false });
        if (partPose) {
          model.add(partPose);
        }
      }
    } catch (error) {
      disposeItemState(model);
      throw error;
    }
    return { model, dispose: () => disposeItemState(model) };
  }

  /** A part's posing group, holding its placed model and its stowed kit; nothing until its model loads. */
  private drawPart(part: DrawnPart, { coat } = { coat: true }): Group | undefined {
    const model = part.model === undefined ? undefined : this.models.part(part.model);
    if (!model) {
      return undefined;
    }
    model.traverse((object) => {
      object.castShadow = true;
      object.receiveShadow = true;
    });
    // The part's pose is not in the build's group yet, so a failure releases the part here.
    try {
      this.dress(model, part, coat);
      const holder = new Group();
      holder.position.set(...part.transform.position);
      holder.rotation.y = part.transform.yaw;
      holder.scale.x = part.transform.mirror ? -1 : 1;
      holder.add(model);
      const partPose = posedHolder(part.pose);
      partPose.add(holder);
      const kitHolder = this.kitHolder(part);
      if (kitHolder) {
        partPose.add(kitHolder);
      }
      return partPose;
    } catch (error) {
      disposeItemState(model);
      throw error;
    }
  }

  private drawnFrom(
    vehicle: Vehicle,
    parts: readonly VehiclePartProjection[],
    kits: readonly (readonly Kit[])[],
    version: number,
  ): DrawnFrom {
    const kitModels = kits
      .flat()
      .flatMap(({ look }) => [look.model, ...look.slots.flatMap(({ model }) => model ?? [])]);
    return {
      vehicle,
      items: vehicle.fittings.map(
        ({ item }) =>
          [
            item.type,
            item.cargo,
            itemFinishName(this.registry, item),
            item.uid,
            partBand(this.registry, item),
          ] as const,
      ),
      kit: kits.map(kitKey),
      kitVersion: version,
      finished: this.finishes?.enabled ?? false,
      lacking: [...parts.flatMap(({ model }) => model ?? []), ...kitModels].filter((model) => !this.models.has(model)),
    };
  }

  /**
   * Whether `vehicle` stands as it was drawn from `drawn`, so its drawing does too. Its kit is read again only once the
   * inventory has changed since `drawn` was.
   */
  private stands(drawn: DrawnFrom, vehicle: Vehicle, version: number): boolean {
    return (
      drawn.vehicle === vehicle &&
      drawn.finished === (this.finishes?.enabled ?? false) &&
      vehicle.fittings.every(({ item }, index) => {
        const [type, cargo, finish, uid, band] = drawn.items[index]!;
        return (
          item.type === type &&
          item.cargo === cargo &&
          item.uid === uid &&
          partBand(this.registry, item) === band &&
          itemFinishName(this.registry, item) === finish
        );
      }) &&
      (drawn.kitVersion === version ||
        vehicle.fittings.every(({ item }, index) => kitKey(kitOf(this.registry, item)) === drawn.kit[index]))
    );
  }

  /**
   * A part's stowed kit, each item's own look, inside the part's posing group so it swings and is carried with the
   * part. Kit behind a shut closure is drawn too, as a swing keeps the drawing: leaving it out would mean changing the
   * drawing as each swing starts and ends. The cost is the draws the closure hides.
   */
  private kitHolder({ transform, kit }: DrawnPart): Group | undefined {
    const dressed: { pose: PartPose; model: Object3D }[] = [];
    try {
      for (const { look, pose } of kit) {
        const model = this.models.partLook(look);
        if (model) {
          applyItemStateLook(model, look, this.registry);
          dressed.push({ pose, model });
        }
      }
    } catch (error) {
      for (const { model } of dressed) {
        disposeItemState(model);
      }
      throw error;
    }
    return kitSite(transform, dressed);
  }

  /**
   * Stands every part of build `id` where the simulation's swings have reached at `time`: the engine sets a part off
   * when it completes, so what is drawn and what admission calls settled are one clock. A part just come to rest is
   * stood once more at where it is saved.
   */
  private swing(rendered: RenderedVehicle, id: number, vehicles: VehicleInstances, time: number): void {
    const vehicle = vehicles.get(id)!;
    const held = new Map<string, number>();
    for (const { id: fittingId } of vehicle.fittings) {
      const swing = vehicles.swingingAt(id, fittingId, time) ? vehicles.swingOf(id, fittingId) : undefined;
      if (swing) {
        held.set(fittingId, swingClock(swing, time));
      }
    }
    if (held.size === 0 && rendered.swung.size === 0) {
      return;
    }
    // A drawing kept while the build's new models arrive may show a part that has since come off, which has no pose.
    this.standParts(rendered, vehiclePartPoses(this.registry, vehicle, this.blockSize, held));
    rendered.swung = new Set(held.keys());
  }

  private dress(model: Object3D, { finish, marks, model: modelId }: DrawnPart, coat: boolean): void {
    if ((finish || marks) && modelId !== undefined) {
      const state = { ...(finish ? { finish } : {}), ...(marks ? { marks } : {}) };
      applyItemStateLook(model, { model: modelId, state, slots: [], hidden: [], key: '' }, this.registry);
    }
    // After the paint, which copies its material as a plain standard one and would drop a finished copy's coat.
    if (coat && this.finishes?.enabled) {
      this.finishes.dress(model);
    }
  }

  /**
   * Moves each part's sky sample out of the light-blocking cells its own vehicle adds to the sky field (see
   * `addSkyCellAnchors`), so a parked car shades the ground under it without darkening its own body. Only its own
   * cells and geometry count, as they alone follow from what it is drawn from (`DrawnFrom`); a neighbour shades it
   * through the field instead.
   */
  private anchorToSky(
    group: Group,
    owned: Pick<BufferGeometry, 'dispose'>[],
    { blocked, own }: { blocked: (x: number, y: number, z: number) => boolean; own: readonly SkyBounds[] },
  ): number {
    group.updateWorldMatrix(true, true);
    const meshes: Mesh[] = [];
    group.traverse((object) => {
      if (object instanceof Mesh) {
        meshes.push(object);
      }
    });
    const copies = new Map<Material, SharedCopy>();
    for (const material of meshes.flatMap(materialsOf)) {
      if (!copies.has(material)) {
        // A finished copy of a state copy carries the state's mark, so the coat is part of the look too.
        const look = `${materialLook(material)}:${isFinished(material)}`;
        const copy = this.materials.take(look, material);
        owned.push(copy);
        copies.set(material, copy);
      }
    }
    // The anchored copies stand in for any state-owned material, which nothing draws once they do.
    disposeItemStateMaterials(group);
    const anchored = (material: Material): Material => copies.get(material)!.material;
    const ownGeometry = new OwnGeometry(own);
    let vertices = 0;
    for (const mesh of meshes) {
      // A marked part's geometry is already this drawing's own, and passes to the build here.
      const geometry = takeStateGeometry(mesh.geometry) ? mesh.geometry : mesh.geometry.clone();
      owned.push(geometry);
      vertices += geometry.getAttribute('position').count;
      addSkyCellAnchors(geometry, {
        toWorld: mesh.matrixWorld,
        blocked,
        own: ownGeometry,
        blockSize: this.blockSize,
      });
      mesh.geometry = geometry;
      mesh.material = Array.isArray(mesh.material) ? mesh.material.map(anchored) : anchored(mesh.material);
    }
    return vertices;
  }

  private drop(rendered: RenderedVehicle): void {
    this.group.remove(rendered.group);
    for (const resource of rendered.owned) {
      resource.dispose();
    }
  }

  private removeMissing(live: ReadonlySet<number>): void {
    for (const [id, rendered] of this.rendered) {
      if (!live.has(id)) {
        this.drop(rendered);
        this.rendered.delete(id);
      }
    }
    // A carry may outlive its build, or name one never drawn, so it goes with the builds it names.
    for (const kept of [this.carries, this.reaches, this.waiting]) {
      for (const id of kept.keys()) {
        if (!live.has(id)) {
          kept.delete(id);
        }
      }
    }
  }

  dispose(): void {
    for (const rendered of this.rendered.values()) {
      this.drop(rendered);
    }
    this.group.clear();
    this.rendered.clear();
    this.carries.clear();
    this.reaches.clear();
    this.waiting.clear();
  }
}
