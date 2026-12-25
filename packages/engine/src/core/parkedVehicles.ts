import { batteryCapacityMicrojoules } from './consumable.ts';
import type { Registry } from './content.ts';
import { vesselAccepts } from './liquids.ts';
import type { LayoutVehicle, VehicleFittingDef } from './schema.ts';
import { supportProblems } from './vehicleBlueprint.ts';

type ParkedVehicle = Pick<
  LayoutVehicle,
  'blueprint' | 'placementKey' | 'wear' | 'liquids' | 'charge' | 'open' | 'removed'
>;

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
 * What is wrong with the parts a parked vehicle or a furniture vehicle look says are gone: one the blueprint lacks or
 * names twice, one also given a state only a fitted part has, none left, or one a kept part rests on.
 */
export const removedIssues = (
  vehicle: Pick<ParkedVehicle, 'wear' | 'liquids' | 'charge' | 'open' | 'removed'>,
  blueprint: { readonly id: string; readonly fittings: readonly VehicleFittingDef[] },
): [path: string, message: string][] => {
  const removed = vehicle.removed ?? [];
  const states = [
    ['worn', Object.keys(vehicle.wear ?? {})],
    ['filled', Object.keys(vehicle.liquids ?? {})],
    ['charged', Object.keys(vehicle.charge ?? {})],
    ['open', vehicle.open ?? []],
  ] as const;
  const issues = removed.flatMap((fittingId, index): [string, string][] => {
    const path = `.removed[${index}]`;
    if (!blueprint.fittings.some(({ id }) => id === fittingId)) {
      return [[path, `no fitting "${fittingId}" on the blueprint`]];
    }
    if (removed.indexOf(fittingId) !== index) {
      return [[path, `"${fittingId}" is named twice`]];
    }
    return states.flatMap(([state, ids]): [string, string][] =>
      ids.includes(fittingId) ? [[path, `"${fittingId}" is gone, so it cannot also stand ${state}`]] : [],
    );
  });
  const kept = blueprint.fittings.filter(({ id }) => !removed.includes(id));
  if (kept.length === 0) {
    return [...issues, ['.removed', `takes every part of "${blueprint.id}", so no vehicle is left`]];
  }
  return [...issues, ...supportProblems(kept).map((message): [string, string] => ['.removed', message])];
};

/**
 * What is wrong with one parked vehicle's own state: a blueprint content lacks, a fitting it lacks, a fill it refuses, a
 * part stood open that does not open, or parts gone that cannot be.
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
    ...Object.keys(vehicle.charge ?? {}).flatMap((fittingId): [string, string][] => {
      const part = partOf(fittingId);
      if (part === undefined) {
        return [[`.charge.${fittingId}`, missing(fittingId)]];
      }
      return batteryCapacityMicrojoules(registry, part) === undefined
        ? [[`.charge.${fittingId}`, `"${part}" holds no charge`]]
        : [];
    }),
    ...(vehicle.open ?? []).flatMap((fittingId, index): [string, string][] => {
      const part = partOf(fittingId);
      if (part === undefined) {
        return [[`.open[${index}]`, missing(fittingId)]];
      }
      return registry.items.get(part)?.vehicle?.opening ? [] : [[`.open[${index}]`, `"${part}" does not open`]];
    }),
    ...removedIssues(vehicle, blueprint),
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
