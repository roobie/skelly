/**
 * Which jobs a build's parts can't do for a place they need filled: a part's brakes and its steering, and an engine's
 * starting, running and charging, name those places in content (`src/core/schema/items.ts`, `VehiclePlaceNeedsSchema`),
 * so a part taken off stops doing its job.
 */
import { claimed } from './capabilities.ts';
import type { Registry } from './content.ts';
import type { VehiclePlaceNeeds } from './schema.ts';
import { fillText } from './textTemplate.ts';
import { failedFittings } from './vehicleCondition.ts';
import { type VehicleInstance, vehicleSiteName } from './vehicleInstances.ts';

type Build = Pick<VehicleInstance, 'sites' | 'fittings'>;

/** The build's places among those the part fitted at `holder` needs, filled or not. */
const neededPlaces = (
  { sites }: Build,
  holder: string,
  needs: VehiclePlaceNeeds,
  position: string | undefined,
): string[] =>
  sites
    .filter(
      ({ site, supportedBy }) =>
        needs.some(
          ({ key, provider }) =>
            site?.key === key && (provider === undefined ? supportedBy.includes(holder) : site.provider === provider),
        ) &&
        (position === undefined || site?.position === undefined || site.position === position),
    )
    .map(({ id }) => id);

/**
 * The build's empty places among those the part fitted at `holder` needs; with `position`, those of one side and those
 * both sides share. A build with no such place, as one whose axle draws no brake parts, lacks nothing.
 */
export const unfilledPlaces = (build: Build, holder: string, needs: VehiclePlaceNeeds, position?: string): string[] => {
  const filled = new Set(build.fittings.map(({ id }) => id));
  return neededPlaces(build, holder, needs, position).filter((id) => !filled.has(id));
};

/** As `unfilledPlaces`, the places whose fitted part has failed. */
export const failedPlaces = (build: Build, holder: string, needs: VehiclePlaceNeeds, position?: string): string[] => {
  const failed = failedFittings(build);
  return neededPlaces(build, holder, needs, position).filter((id) => failed.has(id));
};

/** The places that can't do their job, empty or failed. */
export const unmetPlaces = (build: Build, holder: string, needs: VehiclePlaceNeeds, position?: string): string[] => [
  ...unfilledPlaces(build, holder, needs, position),
  ...failedPlaces(build, holder, needs, position),
];

/** The empty places that cost a build braking or steering, each once, in the build's site order. */
export interface MissingForControl {
  readonly brakes: readonly string[];
  readonly steering: readonly string[];
}

const controlPlaces = (
  registry: Registry,
  vehicle: VehicleInstance,
  places: typeof unfilledPlaces,
): MissingForControl => {
  const lacking = (needsOf: (type: string) => VehiclePlaceNeeds | undefined): string[] => {
    const found = new Set(
      vehicle.fittings.flatMap(({ id, item }) => {
        const needs = needsOf(item.type);
        return needs ? places(vehicle, id, needs) : [];
      }),
    );
    return vehicle.sites.flatMap(({ id }) => (found.has(id) ? [id] : []));
  };
  return {
    brakes: lacking((type) => registry.items.get(type)?.vehicle?.brake?.needs),
    steering: lacking((type) => registry.items.get(type)?.vehicle?.steeringNeeds),
  };
};

export const missingForControl = (registry: Registry, vehicle: VehicleInstance): MissingForControl =>
  controlPlaces(registry, vehicle, unfilledPlaces);

/**
 * The fitted parts that cost a build braking or steering by having failed: what a braked or a steered part needs, and
 * that part itself, which still holds up what rests on it.
 */
export const failedForControl = (registry: Registry, vehicle: VehicleInstance): MissingForControl => {
  const needed = controlPlaces(registry, vehicle, failedPlaces);
  const failed = failedFittings(vehicle);
  const withHolders = (places: readonly string[], does: (type: string) => boolean): string[] => {
    const found = new Set(places);
    for (const { id, item } of vehicle.fittings) {
      if (failed.has(id) && does(item.type)) {
        found.add(id);
      }
    }
    return vehicle.sites.flatMap(({ id }) => (found.has(id) ? [id] : []));
  };
  return {
    brakes: withHolders(needed.brakes, (type) => registry.items.get(type)?.vehicle?.brake !== undefined),
    steering: withHolders(needed.steering, (type) =>
      Boolean(registry.items.get(type)?.vehicle?.capabilities.includes('steered')),
    ),
  };
};

export type EngineJob = 'start' | 'run' | 'charge';

/**
 * The empty places that cost the engine that drives the build `job`, in the build's site order; those of `start` hold
 * those of `run`, as an engine that can't run can't start.
 */
const enginePlaces = (
  registry: Registry,
  vehicle: VehicleInstance,
  job: EngineJob,
  found: typeof unfilledPlaces,
): string[] => {
  // The first engine in the build, as `vehicleFuel.ts`, `engineOf`, takes it.
  const fitted = vehicle.fittings.find(({ item }) => registry.items.get(item.type)?.vehicle?.engine);
  const needs = fitted && registry.items.get(fitted.item.type)!.vehicle!.engine!.needs;
  if (!needs) {
    return [];
  }
  const places = job === 'start' ? [...(needs.start ?? []), ...(needs.run ?? [])] : (needs[job] ?? []);
  return found(vehicle, fitted.id, places);
};

export const missingForEngine = (registry: Registry, vehicle: VehicleInstance, job: EngineJob): string[] =>
  enginePlaces(registry, vehicle, job, unfilledPlaces);

/** The fitted parts that cost the engine `job` by having failed. */
export const failedForEngine = (registry: Registry, vehicle: VehicleInstance, job: EngineJob): string[] =>
  enginePlaces(registry, vehicle, job, failedPlaces);

/** The places' names as one list, as content joins them. */
export const placeList = (registry: Registry, vehicle: VehicleInstance, places: readonly string[]): string => {
  const { partList } = claimed(registry.ui, 'interface')!.screenText.vehicle;
  return places
    .map((id) => vehicleSiteName(registry, vehicle.sites.find((site) => site.id === id)!.site!))
    .reduce((list, part) => fillText(partList, { list, part }));
};
