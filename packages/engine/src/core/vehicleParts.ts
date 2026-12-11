import type { ModelBox } from '@skelly/thing-core/schema';
import { boxColumns, ColumnIndex } from './columnIndex.ts';
import type { Registry } from './content.ts';
import { CHUNK, type Vec3 } from './coords.ts';
import type { VehicleInstances } from './vehicleInstances.ts';
import { blockingBoxes, projectBuild, type VehiclePartProjection } from './vehicleProjection.ts';

/**
 * One build's occupied parts where it is, the boxes they and their kit block with, and the bounds holding every box, in
 * world metres.
 */
interface ProjectedBuild {
  readonly parts: readonly VehiclePartProjection[];
  readonly boxes: readonly ModelBox[];
  /** Absent for a build whose parts have no box, which nothing can touch. */
  readonly bounds: ModelBox | undefined;
}

const NO_PARTS: readonly VehiclePartProjection[] = [];
const NO_BOXES: readonly ModelBox[] = [];

const boundsOf = (boxes: readonly ModelBox[]): ModelBox | undefined =>
  boxes.length === 0
    ? undefined
    : {
        min: [0, 1, 2].map((axis) => Math.min(...boxes.map(({ min }) => min[axis]!))) as Vec3,
        max: [0, 1, 2].map((axis) => Math.max(...boxes.map(({ max }) => max[axis]!))) as Vec3,
      };

const meets = ({ min, max }: ModelBox, low: Readonly<Vec3>, high: Readonly<Vec3>): boolean =>
  min.every((value, axis) => value <= high[axis]!) && max.every((value, axis) => value >= low[axis]!);

/**
 * Every build's occupied part projections where it is. A build is projected again only when the collection's
 * journal names it (`VehicleInstances.changesSince`), so a door on one car or a drive of another leaves the rest as
 * they were, and each build is filed by its bounds, so a bounded query asks only the builds near it.
 */
export class VehicleParts {
  private static readonly owners = new WeakMap<VehicleInstances, Map<number, VehicleParts>>();

  private readonly builds = new Map<number, ProjectedBuild>();
  /** Each build with bounds, filed by them in blocks, as a query asks. */
  private readonly index = new ColumnIndex<number>([], (vehicleId) => {
    const { min, max } = this.builds.get(vehicleId)!.bounds!;
    return boxColumns(this.toBlocks(min), this.toBlocks(max), CHUNK);
  });
  private seen = -1;

  private readonly registry: Registry;
  private readonly vehicles: VehicleInstances;
  private readonly blockSize: number;

  private constructor(registry: Registry, vehicles: VehicleInstances, blockSize: number) {
    this.registry = registry;
    this.vehicles = vehicles;
    this.blockSize = blockSize;
  }

  /**
   * The one projection of a collection at a scale, so reach, picking and the session share each build's projection
   * rather than each redoing it.
   */
  static of(registry: Registry, vehicles: VehicleInstances, blockSize: number): VehicleParts {
    let scales = VehicleParts.owners.get(vehicles);
    if (!scales) {
      scales = new Map();
      VehicleParts.owners.set(vehicles, scales);
    }
    let parts = scales.get(blockSize);
    if (!parts) {
      parts = new VehicleParts(registry, vehicles, blockSize);
      scales.set(blockSize, parts);
    } else if (parts.registry !== registry) {
      throw new Error('A vehicle collection is projected with one registry');
    }
    return parts;
  }

  /** One build's occupied parts where it is; none for an unknown build. */
  partsOf(vehicleId: number): readonly VehiclePartProjection[] {
    this.refresh();
    return this.builds.get(vehicleId)?.parts ?? NO_PARTS;
  }

  /** The boxes one build's parts and their kit block with, in world metres; none for an unknown build. */
  boxesOf(vehicleId: number): readonly ModelBox[] {
    this.refresh();
    return this.builds.get(vehicleId)?.boxes ?? NO_BOXES;
  }

  /** The builds whose bounds meet a box in world metres, by ascending id. */
  near(low: Readonly<Vec3>, high: Readonly<Vec3>): number[] {
    this.refresh();
    return [...new Set(this.index.across(boxColumns(this.toBlocks(low), this.toBlocks(high), CHUNK)))]
      .filter((vehicleId) => meets(this.builds.get(vehicleId)!.bounds!, low, high))
      .sort((a, b) => a - b);
  }

  private refresh(): void {
    const { revision } = this.vehicles;
    if (this.seen === revision) {
      return;
    }
    const changed = this.vehicles.changesSince(this.seen);
    if (!changed) {
      this.builds.clear();
      this.index.clear();
    }
    for (const vehicleId of new Set(changed ?? [...this.vehicles.records].map(([id]) => id))) {
      this.project(vehicleId);
    }
    this.seen = revision;
  }

  private project(vehicleId: number): void {
    this.builds.delete(vehicleId);
    this.index.remove(vehicleId);
    if (!this.vehicles.get(vehicleId)) {
      return;
    }
    const parts = projectBuild(this.registry, this.vehicles, this.blockSize, vehicleId);
    const boxes = parts.flatMap(blockingBoxes);
    const bounds = boundsOf(boxes);
    this.builds.set(vehicleId, { parts, boxes, bounds });
    if (bounds) {
      this.index.put(vehicleId);
    }
  }

  private toBlocks(point: Readonly<Vec3>): Vec3 {
    return point.map((value) => value / this.blockSize) as Vec3;
  }
}
