/**
 * Which jobs a build's parts can't do for a place they need filled: a part's brakes and its steering, and an engine's
 * starting, running and charging, name those places in content (`src/core/schema/items.ts`, `VehiclePlaceNeedsSchema`),
 * so a part taken off stops doing its job.
 */
import { claimed } from './capabilities.ts';
import type { Registry } from './content.ts';
import type { VehiclePlaceNeeds } from './schema.ts';
import { fillText } from './textTemplate.ts';
import { type VehicleInstance, vehicleSiteName } from './vehicleInstances.ts';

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

/**
 * The empty places that cost the engine that drives the build each of its jobs, in the build's site order; `start`
 * holds those of `run`, as an engine that can't run can't start.
 */
export interface MissingForEngine {
  readonly start: readonly string[];
  readonly run: readonly string[];
  readonly charge: readonly string[];
}

export const missingForEngine = (registry: Registry, vehicle: VehicleInstance): MissingForEngine => {
  // The first engine in the build, as `vehicleFuel.ts`, `engineOf`, takes it.
  const fitted = vehicle.fittings.find(({ item }) => registry.items.get(item.type)?.vehicle?.engine);
  const needs = fitted && registry.items.get(fitted.item.type)!.vehicle!.engine!.needs;
  const lacking = (places: VehiclePlaceNeeds | undefined): string[] =>
    fitted && places ? unfilledPlaces(vehicle, fitted.id, places) : [];
  const run = lacking(needs?.run);
  const own = new Set([...run, ...lacking(needs?.start)]);
  return {
    start: vehicle.sites.flatMap(({ id }) => (own.has(id) ? [id] : [])),
    run,
    charge: lacking(needs?.charge),
  };
};

/** The places' names as one list, as content joins them. */
export const placeList = (registry: Registry, vehicle: VehicleInstance, places: readonly string[]): string => {
  const { partList } = claimed(registry.ui, 'interface')!.screenText.vehicle;
  return places
    .map((id) => vehicleSiteName(registry, vehicle.sites.find((site) => site.id === id)!.site!))
    .reduce((list, part) => fillText(partList, { list, part }));
};
