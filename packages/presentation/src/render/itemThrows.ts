import { PILE_DISPLAY_KIND, type Registry } from '@skelly/engine/content';
import {
  cellCount,
  defOf,
  effectivePileDisplay,
  effectivePileItemPosition,
  FLAT_FLOOR,
  type Inventory,
  type Item,
  type ItemFlight,
  itemFlightPoint,
  PILE_GRID,
  type PileFloor,
} from '@skelly/engine/inventory';
import type { Vec3 } from '@skelly/engine/world';
import { BoxGeometry, Color, Group, Mesh, MeshBasicMaterial, MeshLambertMaterial, type Object3D, Vector3 } from 'three';
import { placeholderCaseMesh } from './caseVisual.ts';
import { withHeightFog } from './heightFog.ts';
import { itemLook } from './itemLook.ts';
import { applyItemStateLook, disposeItemState } from './itemStateLook.ts';
import type { ModelLibrary } from './models.ts';

const UP = new Vector3(0, 1, 0);
const RIGHT = new Vector3(1, 0, 0);

interface Flight {
  active: boolean;
  trajectory: ItemFlight;
  itemUid: number;
  startedAtSimSeconds: number;
  landingAt: number;
  readonly start: Vector3;
  readonly end: Vector3;
  readonly direction: Vector3;
  readonly group: Group;
  readonly bundle: Mesh;
  readonly emissive: Mesh;
  readonly emissiveMaterial: MeshBasicMaterial;
  modelVisual: boolean;
}

/** Transient presentation arc; inventory ownership is immediate and arcs do not resume after load. */
export class ItemThrows {
  readonly group = new Group();
  private readonly flights: Flight[] = [];
  private readonly geometry = new BoxGeometry(1, 1, 1);
  private readonly bundleMaterial = withHeightFog(new MeshLambertMaterial({ color: 0x5a_50_46 }), 'piles');
  private readonly models: Pick<ModelLibrary, 'groundLook' | 'has'> | undefined;
  private readonly registry: Registry;
  private readonly blockSize: number;
  private readonly seed: number;
  /** The floor piles rest on, so an arc ends where its item is drawn; the view gives it the session's. */
  pileFloor: PileFloor = FLAT_FLOOR;

  constructor(registry: Registry, models?: Pick<ModelLibrary, 'groundLook' | 'has'>, blockSize = 1, seed = 1) {
    this.registry = registry;
    this.models = models;
    this.blockSize = blockSize;
    this.seed = seed;
  }

  spawn(
    {
      origin: from,
      flight: trajectory,
      item,
      itemUid = item.uid,
      startedAtSimSeconds = 0,
      landingAt = startedAtSimSeconds + trajectory.durationSimSeconds,
    }: {
      origin: Vec3;
      flight: ItemFlight;
      item: Item;
      itemUid?: number;
      startedAtSimSeconds?: number;
      landingAt?: number;
    },
    inventory: Inventory,
  ): void {
    const flight = this.flights.find((candidate) => !candidate.active) ?? this.createFlight();
    flight.active = true;
    flight.trajectory = trajectory;
    flight.itemUid = itemUid;
    flight.startedAtSimSeconds = startedAtSimSeconds;
    flight.landingAt = landingAt;
    flight.start.set(...from);
    flight.end.set(...from);
    this.releaseModel(flight);
    flight.modelVisual = false;
    flight.emissive.visible = false;

    const definition = defOf(this.registry, item.type);
    flight.modelVisual = this.addModel(flight, item);
    if (!flight.modelVisual && definition.pileDisplay === PILE_DISPLAY_KIND.scatter) {
      flight.group.add(placeholderCaseMesh());
    } else if (!flight.modelVisual) {
      // Match PileMeshes' unmodeled-item fallback: a low, neutral bundle sized from item cells.
      const capacity = PILE_GRID.w * PILE_GRID.h;
      const height = 0.06 + 0.18 * Math.min(1, cellCount(this.registry, item) / capacity);
      flight.bundle.scale.set(this.blockSize * 0.7, height, this.blockSize * 0.7);
      flight.group.add(flight.bundle);
    }

    const { light } = definition;
    if (!flight.modelVisual && item.on && light?.emissive !== undefined && light.burning?.drop === 'stay') {
      flight.emissiveMaterial.color.set(new Color(light.color).multiplyScalar(light.emissive));
      flight.emissive.scale.set(this.blockSize * 0.36, this.blockSize * 0.06, this.blockSize * 0.06);
      flight.emissive.position.y = this.blockSize * 0.15;
      flight.emissive.visible = true;
      flight.group.add(flight.emissive);
    }

    flight.group.visible = true;
    this.update(startedAtSimSeconds, inventory);
  }

  update(simTime: number, inventory: Inventory): void {
    for (const flight of this.flights) {
      if (!flight.active) {
        continue;
      }
      const item = inventory.itemByUid(flight.itemUid);
      const location = item && inventory.locate(item);
      const otherHiddenItemUids = new Set(
        this.flights
          .filter(
            (candidate) => candidate.active && simTime < candidate.landingAt && candidate.itemUid !== flight.itemUid,
          )
          .map((candidate) => candidate.itemUid),
      );
      const projection =
        location?.kind === 'pile'
          ? effectivePileDisplay({
              registry: this.registry,
              pile: location.pile,
              blockSize: this.blockSize,
              worldSeed: this.seed,
              hasModel: (id) => this.models?.has(id) ?? false,
              floor: this.pileFloor,
              hiddenItemUids: otherHiddenItemUids,
            })
          : undefined;
      const destination = projection && item ? effectivePileItemPosition(projection, item) : undefined;
      if (!destination) {
        this.retire(flight);
        continue;
      }
      this.refreshModel(flight, item);
      flight.end.set(...destination);
      const duration = flight.landingAt - flight.startedAtSimSeconds;
      const progress = duration > 0 ? Math.max(0, (simTime - flight.startedAtSimSeconds) / duration) : 1;
      if (simTime >= flight.landingAt) {
        this.drawFlight(flight, 1);
        this.retire(flight);
        continue;
      }
      this.drawFlight(flight, progress);
    }
  }

  get activeCount(): number {
    return this.flights.filter((flight) => flight.active).length;
  }

  get hiddenItemUids(): ReadonlySet<number> {
    return new Set(this.flights.filter((flight) => flight.active).map((flight) => flight.itemUid));
  }

  /** The model drawn for an item in flight, if it is in flight with a loaded model. */
  drawn(itemUid: number): Object3D | undefined {
    return this.flights.find((flight) => flight.active && flight.modelVisual && flight.itemUid === itemUid)?.group;
  }

  dispose(): void {
    for (const flight of this.flights) {
      this.releaseModel(flight);
      flight.emissiveMaterial.dispose();
    }
    this.bundleMaterial.dispose();
    this.geometry.dispose();
    this.group.clear();
    this.flights.length = 0;
  }

  private createFlight(): Flight {
    const group = new Group();
    const bundle = new Mesh(this.geometry, this.bundleMaterial);
    const emissiveMaterial = new MeshBasicMaterial({ color: '#ffffff', toneMapped: false });
    const emissive = new Mesh(this.geometry, emissiveMaterial);
    const flight: Flight = {
      active: false,
      trajectory: { points: [[0, 0, 0]], durationSimSeconds: 0, landing: undefined },
      itemUid: 0,
      startedAtSimSeconds: 0,
      landingAt: 0,
      start: new Vector3(),
      end: new Vector3(),
      direction: new Vector3(),
      group,
      bundle,
      emissive,
      emissiveMaterial,
      modelVisual: false,
    };
    this.flights.push(flight);
    this.group.add(group);
    return flight;
  }

  /** Adds the item's look to the flight; false while it has no loaded model. */
  private addModel(flight: Flight, item: Item): boolean {
    const look = itemLook(this.registry, item);
    const model = look ? this.models?.groundLook(look) : undefined;
    if (!(look && model)) {
      return false;
    }
    model.name = look.key;
    applyItemStateLook(model, look, this.registry);
    flight.group.add(model);
    return true;
  }

  /** Redraws a modelled flight whose look changed in the air, as when a thrown grenade's fuse lights and it sheds its lever. */
  private refreshModel(flight: Flight, item: Item | undefined): void {
    if (!(item && flight.modelVisual) || itemLook(this.registry, item)?.key === flight.group.children[0]?.name) {
      return;
    }
    this.releaseModel(flight);
    this.addModel(flight, item);
  }

  private releaseModel(flight: Flight): void {
    disposeItemState(flight.group);
    flight.group.clear();
  }

  /** A flight over keeps its pooled group, hidden and holding nothing of the item. */
  private retire(flight: Flight): void {
    flight.active = false;
    flight.group.visible = false;
    this.releaseModel(flight);
  }

  private drawFlight(flight: Flight, progress: number): void {
    const point = itemFlightPoint(
      flight.start.toArray() as Vec3,
      flight.end.toArray() as Vec3,
      progress,
      flight.trajectory,
    );
    flight.group.position.set(...point);
    const nearby = itemFlightPoint(
      flight.start.toArray() as Vec3,
      flight.end.toArray() as Vec3,
      Math.max(0, progress - 0.001),
      flight.trajectory,
    );
    flight.direction.set(...point).sub(new Vector3(...nearby));
    if (flight.direction.lengthSq() === 0) {
      flight.direction.subVectors(flight.end, flight.start);
    }
    flight.group.quaternion.setFromUnitVectors(flight.modelVisual ? RIGHT : UP, flight.direction.normalize());
  }
}
