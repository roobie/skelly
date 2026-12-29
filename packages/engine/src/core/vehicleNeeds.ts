/**
 * Which jobs a build's parts can't do for a place they need filled: a part's brakes and its steering name those places
 * in content (`src/core/schema/items.ts`, `VehiclePlaceNeedsSchema`), so a part taken off stops doing its job.
 */
import type { Registry } from './content.ts';
import type { VehiclePlaceNeeds } from './schema.ts';
import type { VehicleInstance } from './vehicleInstances.ts';

type Build = Pick<VehicleInstance, 'sites' | 'fittings'>;

/**
 * The build's empty places among those the part fitted at `holder` needs; with `position`, those of one side and those
 * both sides share. A build with no such place, as one whose axle draws no brake parts, lacks nothing.
 */
export const unfilledPlaces = (
  { sites, fittings }: Build,
  holder: string,
  needs: VehiclePlaceNeeds,
  position?: string,
): string[] => {
  const filled = new Set(fittings.map(({ id }) => id));
  return sites
    .filter(
      ({ id, site, supportedBy }) =>
        !filled.has(id) &&
        needs.some(
          ({ key, provider }) =>
            site?.key === key && (provider === undefined ? supportedBy.includes(holder) : site.provider === provider),
        ) &&
        (position === undefined || site?.position === undefined || site.position === position),
    )
    .map(({ id }) => id);
};

/** The empty places that cost a build braking or steering, each once, in the build's site order. */
export interface MissingForControl {
  readonly brakes: readonly string[];
  readonly steering: readonly string[];
}

export const missingForControl = (registry: Registry, vehicle: VehicleInstance): MissingForControl => {
  const lacking = (needsOf: (type: string) => VehiclePlaceNeeds | undefined): string[] => {
    const empty = new Set(
      vehicle.fittings.flatMap(({ id, item }) => {
        const needs = needsOf(item.type);
        return needs ? unfilledPlaces(vehicle, id, needs) : [];
      }),
    );
    return vehicle.sites.flatMap(({ id }) => (empty.has(id) ? [id] : []));
  };
  return {
    brakes: lacking((type) => registry.items.get(type)?.vehicle?.brake?.needs),
    steering: lacking((type) => registry.items.get(type)?.vehicle?.steeringNeeds),
  };
};
