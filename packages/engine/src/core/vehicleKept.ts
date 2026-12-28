/**
 * Shapes of a vehicle job kept from one judgement to the next, as what a part job would move is judged again on every
 * step the player takes. Only what follows from the build and the fittings asked about is kept as it is. What the
 * world, the piles or a body decide is asked each time, or kept with what was read and checked against it.
 */
import type { Registry } from './content.ts';
import { stowedKit } from './stowage.ts';
import type { VehicleInstance, VehicleInstances } from './vehicleInstances.ts';

/** Past this many, a new shape drops them all: the candidates of one build are far fewer. */
const LIMIT = 256;

export class KeptGeometry {
  private readonly held = new Map<string, unknown>();
  private vehicles: VehicleInstances | undefined;
  private revision = 0;
  private vehicleId = 0;

  /** What `make` gives for `key` on build `vehicleId` as it stands; a change to any build drops all that was kept. */
  get<T>(vehicles: VehicleInstances, vehicleId: number, key: string, make: () => T): T {
    if (this.vehicles !== vehicles || this.revision !== vehicles.revision || this.vehicleId !== vehicleId) {
      this.held.clear();
      this.vehicles = vehicles;
      this.revision = vehicles.revision;
      this.vehicleId = vehicleId;
    }
    if (this.held.has(key)) {
      return this.held.get(key) as T;
    }
    if (this.held.size >= LIMIT) {
      this.held.clear();
    }
    const made = make();
    this.held.set(key, made);
    return made;
  }
}

/** What the fittings' shapes follow from, their items' identities left out so that equal spares share them. */
export const shapeKey = (registry: Registry, fittings: VehicleInstance['fittings']): string =>
  JSON.stringify(
    fittings.map(({ item, ...placement }) => [
      placement,
      item.type,
      item.cargo,
      stowedKit(registry, item).map(({ slot, item: kit }) => [slot, kit.type]),
    ]),
  );
