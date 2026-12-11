import type { SkyBlocker } from './skylight.ts';

/**
 * Standing vehicles' blocking boxes on one obstruction channel, the blockers that are neither blocks nor standing pieces;
 * `version` is the occupancy's revision (`vehicleOccupancy.ts`, `VehicleOccupancy.version`), which moves whenever
 * `boxes` may on any channel.
 */
export interface VehicleOccluders {
  readonly version: number;
  readonly boxes: () => readonly SkyBlocker[];
}

const boxKey = ({ min, max, shade }: SkyBlocker): string => `${min.join()},${max.join()},${shade}`;

/**
 * One consumer's cursor over occluders, as `FurnitureBoundsView` is over standing pieces: it keeps the boxes it last
 * saw, so a cache stales only around the bounds a change left and the bounds it took.
 */
export class OccluderBoundsView {
  private source: VehicleOccluders | undefined;
  private scanned = false;
  private seen: number | undefined;
  private held = new Map<string, { box: SkyBlocker; count: number }>();
  private current: readonly SkyBlocker[] = [];

  constructor(source?: VehicleOccluders) {
    this.source = source;
  }

  /** Swaps the source; the next refresh hands over every box in which the new one differs from the old. */
  setSource(source: VehicleOccluders | undefined): void {
    this.source = source;
    this.scanned = false;
  }

  /**
   * Hands `changed` each box that left or arrived since the last refresh or record, its old and its new bounds alike.
   * Returns whether the source moved on, which can change what it blocks on another channel without moving a box here.
   */
  refresh(changed: (box: SkyBlocker) => void): boolean {
    return this.scan(changed);
  }

  /**
   * Takes the source's boxes as they stand without handing any over, for a consumer to which what already stands is
   * no change, so its next refresh reports only what moves after this.
   */
  record(): void {
    this.scan(undefined);
  }

  /** The boxes as of the last refresh or record. */
  boxes(): readonly SkyBlocker[] {
    return this.current;
  }

  private scan(changed: ((box: SkyBlocker) => void) | undefined): boolean {
    const version = this.source?.version;
    if (this.scanned && version === this.seen) {
      return false;
    }
    const boxes = [...(this.source?.boxes() ?? [])];
    const held = new Map<string, { box: SkyBlocker; count: number }>();
    for (const box of boxes) {
      const key = boxKey(box);
      held.set(key, { box, count: (held.get(key)?.count ?? 0) + 1 });
    }
    for (const [key, { box, count }] of held) {
      if (this.held.get(key)?.count !== count) {
        changed?.(box);
      }
    }
    for (const [key, { box }] of this.held) {
      if (!held.has(key)) {
        changed?.(box);
      }
    }
    this.held = held;
    this.current = boxes;
    this.seen = version;
    this.scanned = true;
    return true;
  }
}
