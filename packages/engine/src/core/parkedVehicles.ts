import type { Registry } from './content.ts';
import { vesselAccepts } from './liquids.ts';
import type { LayoutVehicle } from './schema.ts';

type ParkedVehicle = Pick<LayoutVehicle, 'blueprint' | 'placementKey' | 'wear' | 'liquids' | 'open'>;

/** Why a parked vehicle's fitted vessel cannot hold what its placement fills it with, if it cannot. */
const liquidIssue = (
  registry: Registry,
  part: string,
  { liquid, volumeMicrolitres }: { liquid: string; volumeMicrolitres: number },
): string | undefined => {
  const vessel = registry.items.get(part)?.vessel;
  if (!vessel) {
    return `"${part}" holds no liquid`;
  }
  if (!registry.liquids.has(liquid)) {
    return `no liquid "${liquid}"`;
  }
  if (!vesselAccepts(vessel, liquid)) {
    return `"${part}" does not take "${liquid}"`;
  }
  return volumeMicrolitres > vessel.capacityMicrolitres ? `more than "${part}" holds` : undefined;
};

/**
 * What is wrong with one parked vehicle's own state: a blueprint content lacks, a fitting it lacks, a fill it refuses or
 * a part stood open that does not open.
 */
const vehicleIssues = (registry: Registry, vehicle: ParkedVehicle): [path: string, message: string][] => {
  const blueprint = registry.vehicleBlueprints.get(vehicle.blueprint);
  if (!blueprint) {
    return [['.blueprint', `no vehicle blueprint "${vehicle.blueprint}"`]];
  }
  const partOf = (fittingId: string) => blueprint.fittings.find(({ id }) => id === fittingId)?.part;
  const missing = (fittingId: string) => `no fitting "${fittingId}" on the blueprint`;
  return [
    ...Object.keys(vehicle.wear ?? {}).flatMap((fittingId): [string, string][] =>
      partOf(fittingId) === undefined ? [[`.wear.${fittingId}`, missing(fittingId)]] : [],
    ),
    ...Object.entries(vehicle.liquids ?? {}).flatMap(([fittingId, amount]): [string, string][] => {
      const part = partOf(fittingId);
      const issue = part === undefined ? missing(fittingId) : liquidIssue(registry, part, amount);
      return issue ? [[`.liquids.${fittingId}`, issue]] : [];
    }),
    ...(vehicle.open ?? []).flatMap((fittingId, index): [string, string][] => {
      const part = partOf(fittingId);
      if (part === undefined) {
        return [[`.open[${index}]`, missing(fittingId)]];
      }
      return registry.items.get(part)?.vehicle?.opening ? [] : [[`.open[${index}]`, `"${part}" does not open`]];
    }),
  ];
};

/**
 * What is wrong with a site's parked vehicles, each issue with the vehicle's index in the list, a path under it and a
 * message: the vehicle's own state, or a placement key used twice, since a key is the vehicle's identity in a save.
 */
export const parkedVehicleIssues = (
  registry: Registry,
  vehicles: readonly ParkedVehicle[],
): (readonly [index: number, path: string, message: string])[] => {
  const keys = new Set<string>();
  return vehicles.flatMap((vehicle, index) => {
    const duplicate = keys.has(vehicle.placementKey);
    keys.add(vehicle.placementKey);
    return [
      ...(duplicate ? [['.placementKey', 'duplicate vehicle placement key'] as const] : []),
      ...vehicleIssues(registry, vehicle),
    ].map(([path, message]) => [index, path, message] as const);
  });
};
