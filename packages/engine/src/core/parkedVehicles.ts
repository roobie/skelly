import { cargoSpaceItem } from './cargoSpace.ts';
import { batteryCapacityMicrojoules } from './consumable.ts';
import type { Registry } from './content.ts';
import { ItemFactory } from './items.ts';
import { vesselAccepts } from './liquids.ts';
import { escrowIssue } from './loot.ts';
import type { LayoutVehicle, VehicleBlueprintDef, VehicleFittingDef } from './schema.ts';
import { fallenWith, loadVehicleBlueprint, supportProblems } from './vehicleBlueprint.ts';
import { blueprintSites, buildProblem, copyVehiclePlacement } from './vehicleInstances.ts';
import { driverSeatAmong } from './vehicleSeat.ts';
import { keepsAllItMustLose, mostItCouldLose } from './vehicleState.ts';

type ParkedVehicle = Pick<
  LayoutVehicle,
  'blueprint' | 'placementKey' | 'wear' | 'liquids' | 'charge' | 'open' | 'stock' | 'removed' | 'state'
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
 * What is wrong with the parts a parked vehicle says are gone: one the blueprint lacks or
 * names twice, one also given a state only a fitted part has, none left, or one a kept part rests on. A vehicle with a
 * state loses what rests on a part with it, as its draw has it, so only one the placement also keeps is refused.
 */
const removedIssues = (
  vehicle: Pick<ParkedVehicle, 'wear' | 'liquids' | 'charge' | 'open' | 'stock' | 'removed' | 'state'>,
  blueprint: { readonly id: string; readonly fittings: readonly VehicleFittingDef[] },
): [path: string, message: string][] => {
  const removed = vehicle.removed ?? [];
  const gone = vehicle.state === undefined ? new Set(removed) : fallenWith(blueprint.fittings, removed);
  const states = [
    ['worn', Object.keys(vehicle.wear ?? {})],
    ['filled', Object.keys(vehicle.liquids ?? {})],
    ['charged', Object.keys(vehicle.charge ?? {})],
    ['open', vehicle.open ?? []],
    ['stocked', Object.keys(vehicle.stock ?? {})],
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
  const fallen = states.flatMap(([state, ids]): [string, string][] =>
    ids
      .filter((id) => gone.has(id) && !removed.includes(id))
      .map((id) => ['.removed', `"${id}" rests on a removed part, so it cannot also stand ${state}`]),
  );
  const kept = blueprint.fittings.filter(({ id }) => !gone.has(id));
  if (kept.length === 0) {
    return [...issues, ['.removed', `takes every part of "${blueprint.id}", so no vehicle is left`]];
  }
  return [...issues, ...fallen, ...supportProblems(kept).map((message): [string, string] => ['.removed', message])];
};

/** Why the build of `blueprint` without `gone`, with `open` standing open, could not be held. */
const buildWithout = (
  registry: Registry,
  blueprint: VehicleBlueprintDef,
  gone: ReadonlySet<string>,
  open: readonly string[],
): string | undefined => {
  const { id, fittings } = blueprint;
  const factory = new ItemFactory();
  return buildProblem(registry, {
    blueprint: id,
    sites: blueprintSites(blueprint),
    fittings: fittings
      .filter((fitting) => !gone.has(fitting.id))
      .map((fitting) => ({
        ...copyVehiclePlacement(fitting),
        ...(open.includes(fitting.id) && { open: true as const }),
        item: fitting.cargo
          ? cargoSpaceItem(factory, registry, fitting.part, fitting.cargo)
          : factory.create(registry, fitting.part),
      })),
  });
};

/**
 * Why a blueprint is no whole vehicle: only one that rolls, has an engine, carries a battery to start it and seats a
 * driver who can get in is parked, judged before anything is taken off it.
 */
const wholenessProblems = (registry: Registry, id: string): readonly string[] => {
  const { fittings } = registry.vehicleBlueprints.get(id)!;
  const roles = fittings.map(({ part }) => registry.items.get(part)?.vehicle);
  const driver = driverSeatAmong(loadVehicleBlueprint(registry, id).fittings);
  const wayIn = fittings.find((fitting) => fitting.id === driver?.id)?.wayIn;
  return [
    ...(roles.some((role) => role?.capabilities.some((c) => c === 'wheel' || c === 'track'))
      ? []
      : ['has nothing to roll on']),
    ...(roles.some((role) => role?.engine) ? [] : ['has no engine']),
    ...(roles.some((role) => role?.capabilities.includes('battery')) ? [] : ['has no battery']),
    ...(wayIn?.length ? [] : ["has no driver's seat with a way in"]),
  ];
};

/** What is wrong with the state a parked vehicle names, for this blueprint and what is set on it by hand. */
const stateIssues = (registry: Registry, vehicle: ParkedVehicle): [path: string, message: string][] => {
  if (vehicle.state === undefined) {
    return [];
  }
  const state = registry.vehicleStates.get(vehicle.state);
  if (!state) {
    return [['.state', `no vehicle state "${vehicle.state}"`]];
  }
  const blueprint = registry.vehicleBlueprints.get(vehicle.blueprint)!;
  if (keepsAllItMustLose(registry, state, blueprint, vehicle)) {
    return [['.state', `"${state.id}" must take a part of ${state.mustTake.join(' or ')}, and all of them are kept`]];
  }
  const worst = mostItCouldLose(registry, state, blueprint, vehicle);
  const problem = buildWithout(registry, blueprint, worst, vehicle.open ?? []);
  // Stock has nowhere to go on a part the draw took, and only some seeds would take it.
  const stocked = Object.keys(vehicle.stock ?? {})
    .filter((id) => worst.has(id))
    .map((id): [string, string] => [`.stock.${id}`, `"${state.id}" can take "${id}", so it cannot be stocked`]);
  return [
    ...stocked,
    ...(problem === undefined
      ? []
      : [['.state', `"${state.id}" can leave no build of "${blueprint.id}": ${problem}`] as [string, string]]),
  ];
};

/** Why `count` of `item` cannot be packed as ordinary stock, if it cannot. */
const stockIssue = (registry: Registry, item: string, count = 1): string | undefined => {
  const def = registry.items.get(item);
  if (!def) {
    return `no item "${item}"`;
  }
  const escrow = escrowIssue(def);
  if (escrow) {
    return escrow;
  }
  try {
    new ItemFactory().create(registry, item, count);
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
  return undefined;
};

/**
 * What is wrong with one parked vehicle's own state: a blueprint content lacks or that is no whole vehicle, a fitting it
 * lacks, a fill it refuses, a part stood open that does not open, parts gone that cannot be, or a state it cannot be in.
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
    ...Object.entries(vehicle.stock ?? {}).flatMap(([fittingId, entries]): [string, string][] => {
      const fitting = blueprint.fittings.find(({ id }) => id === fittingId);
      const path = `.stock.${fittingId}`;
      if (!fitting) {
        return [[path, missing(fittingId)]];
      }
      if (!(fitting.cargo || registry.items.get(fitting.part)?.container)) {
        return [[path, `"${fitting.part}" holds no items`]];
      }
      return entries.flatMap(({ item, count }): [string, string][] => {
        const issue = stockIssue(registry, item, count);
        return issue ? [[path, issue]] : [];
      });
    }),
    ...removedIssues(vehicle, blueprint),
    ...wholenessProblems(registry, blueprint.id).map((why): [string, string] => [
      '.blueprint',
      `"${blueprint.id}" ${why}, so it is no whole vehicle`,
    ]),
    ...stateIssues(registry, vehicle),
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
