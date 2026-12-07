import type { ModelBox } from '@skelly/thing-core/schema';
import type { Registry } from './content.ts';
import type { VehicleInstances } from './vehicleInstances.ts';
import { passableParts, standingParts, type VehiclePartProjection } from './vehicleProjection.ts';

/**
 * Every vehicle's occupied part projections, where each build is: the standing builds' rebuilt only when the
 * collection's revision changes, and the others' when one of them has moved.
 */
export class VehicleParts {
  private projected: readonly VehiclePartProjection[] = [];
  private standing: readonly VehiclePartProjection[] = [];
  private seenVersion = -1;
  private seenMotion = -1;

  private readonly registry: Registry;
  private readonly vehicles: VehicleInstances;
  private readonly blockSize: number;

  constructor(registry: Registry, vehicles: VehicleInstances, blockSize: number) {
    this.registry = registry;
    this.vehicles = vehicles;
    this.blockSize = blockSize;
  }

  all(): readonly VehiclePartProjection[] {
    const { version, motion } = this.vehicles;
    if (this.seenVersion === version && this.seenMotion === motion) {
      return this.projected;
    }
    if (this.seenVersion !== version) {
      this.standing = [...standingParts(this.registry, this.vehicles, this.blockSize)];
    }
    const passable = [...passableParts(this.registry, this.vehicles, this.blockSize)];
    this.projected = passable.length === 0 ? this.standing : [...this.standing, ...passable];
    this.seenVersion = version;
    this.seenMotion = motion;
    return this.projected;
  }

  /** One vehicle's part boxes in world metres; none for an unknown vehicle. */
  boxesOf(vehicleId: number): readonly ModelBox[] {
    return this.all()
      .filter((part) => part.vehicleId === vehicleId)
      .flatMap(({ boxes }) => boxes);
  }
}
