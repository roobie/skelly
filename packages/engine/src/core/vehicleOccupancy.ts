import type { ModelBox } from '@skelly/thing-core/schema';
import type { Registry } from './content.ts';
import type { Vec3 } from './coords.ts';
import type { SkyBlocker } from './skylight.ts';
import type { VehicleInstances } from './vehicleInstances.ts';
import { cellsOfBox, standingParts, type VehiclePartProjection } from './vehicleProjection.ts';

export const vehiclePartAt = (
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
  cell: Readonly<Vec3>,
): VehiclePartProjection | undefined => {
  for (const part of standingParts(registry, vehicles, blockSize)) {
    if (
      part.boxes.some(({ min, max }) =>
        cell.every(
          (value, axis) => value >= Math.floor(min[axis]! / blockSize) && value < Math.ceil(max[axis]! / blockSize),
        ),
      )
    ) {
      return part;
    }
  }
  return undefined;
};
/** Physical cells derived from the same occupied fitting boxes as rendering and picking. */

export function* vehicleCells(
  registry: Registry,
  vehicles: VehicleInstances,
  blockSize: number,
): IterableIterator<Vec3> {
  for (const { boxes } of standingParts(registry, vehicles, blockSize)) {
    for (const box of boxes) {
      yield* cellsOfBox(box, blockSize);
    }
  }
}
/** Derived physical cells from the same occupied fitting boxes as rendering and picking. */

export type VehicleObstructionChannel = 'sight' | 'light' | 'sound' | 'combat';
interface OccupiedVehicleCell {
  readonly at: Readonly<Vec3>;
  readonly owners: Set<number>;
  strength: number;
}
/** A warmed cell query over one channel; its key is the collection revision, never a stale part snapshot. */

export class VehicleOccupancy {
  /** Each occupied cell's owners, and the largest share of the channel its parts stop there. */
  private readonly cells = new Map<number, Map<number, Map<number, OccupiedVehicleCell>>>();
  // Preserve first-claim order for blocker runs independently of the numeric lookup index.
  private readonly orderedCells: OccupiedVehicleCell[] = [];
  private seenVersion = -1;
  private runs: { version: number; boxes: readonly SkyBlocker[] } = { version: -1, boxes: [] };

  private readonly registry: Registry;
  private readonly vehicles: VehicleInstances;
  private readonly blockSize: number;
  private readonly channel: VehicleObstructionChannel | undefined;

  constructor(registry: Registry, vehicles: VehicleInstances, blockSize: number, channel?: VehicleObstructionChannel) {
    this.registry = registry;
    this.vehicles = vehicles;
    this.blockSize = blockSize;
    this.channel = channel;
  }

  /** The vehicle collection's revision, which every answer here follows. */
  get version(): number {
    return this.vehicles.version;
  }

  isSolid(x: number, y: number, z: number): boolean {
    this.rebuild();
    return this.cells.get(x)?.get(y)?.has(z) ?? false;
  }

  /**
   * The occupied cells as vertical runs of one strength, one box per unbroken run in a column, in blocks; a run's
   * shade is the share of the channel its cells stop.
   */
  boxes(): readonly SkyBlocker[] {
    this.rebuild();
    if (this.runs.version !== this.seenVersion) {
      const columns = new Map<string, { y: number; strength: number }[]>();
      for (const {
        at: [x, y, z],
        strength,
      } of this.orderedCells) {
        const column = `${x},${z}`;
        const heights = columns.get(column);
        if (heights) {
          heights.push({ y, strength });
        } else {
          columns.set(column, [{ y, strength }]);
        }
      }
      const boxes: SkyBlocker[] = [];
      for (const [column, heights] of columns) {
        const [x, z] = column.split(',').map(Number) as [number, number];
        heights.sort((a, b) => a.y - b.y);
        let start = 0;
        for (let at = 1; at <= heights.length; at++) {
          const [previous, next] = [heights[at - 1]!, heights[at]];
          if (next?.y !== previous.y + 1 || next.strength !== previous.strength) {
            boxes.push({
              min: [x, heights[start]!.y, z],
              max: [x + 1, previous.y + 1, z + 1],
              shade: previous.strength,
            });
            start = at;
          }
        }
      }
      this.runs = { version: this.seenVersion, boxes };
    }
    return this.runs.boxes;
  }

  /** Solid because of some vehicle other than this one, so a car's own body can be ignored without ignoring its neighbours. */
  isSolidExcept(vehicleId: number, x: number, y: number, z: number): boolean {
    this.rebuild();
    const owners = this.cells.get(x)?.get(y)?.get(z)?.owners;
    return owners !== undefined && [...owners].some((owner) => owner !== vehicleId);
  }

  /** Solid because of this vehicle, whatever else shares the cell. */
  isSolidFor(vehicleId: number, x: number, y: number, z: number): boolean {
    this.rebuild();
    return this.cells.get(x)?.get(y)?.get(z)?.owners.has(vehicleId) ?? false;
  }

  private rebuild(): void {
    if (this.seenVersion === this.vehicles.version) {
      return;
    }
    this.cells.clear();
    this.orderedCells.length = 0;
    for (const part of standingParts(this.registry, this.vehicles, this.blockSize)) {
      const strength = this.shareOf(part);
      if (strength > 0) {
        this.claimCells(part.vehicleId, part.boxes, strength);
      }
    }
    this.seenVersion = this.vehicles.version;
  }

  /** How much of the channel a part stops: all of it with no channel, its content share or flag otherwise. */
  shareOf(part: VehiclePartProjection): number {
    return this.channel ? Number(this.registry.items.get(part.item.type)?.vehicle?.obstruction[this.channel] ?? 0) : 1;
  }

  private claimCells(vehicleId: number, boxes: readonly ModelBox[], strength: number): void {
    for (const box of boxes) {
      for (const [x, y, z] of cellsOfBox(box, this.blockSize)) {
        let ys = this.cells.get(x);
        if (!ys) {
          ys = new Map();
          this.cells.set(x, ys);
        }
        let zs = ys.get(y);
        if (!zs) {
          zs = new Map();
          ys.set(y, zs);
        }
        const cell = zs.get(z);
        if (cell) {
          cell.owners.add(vehicleId);
          cell.strength = Math.max(cell.strength, strength);
        } else {
          const claimed: OccupiedVehicleCell = { at: [x, y, z], owners: new Set([vehicleId]), strength };
          zs.set(z, claimed);
          this.orderedCells.push(claimed);
        }
      }
    }
  }
}
