/**
 * Which missing parts keep a factory build from driving, by the judgement the simulation drives by
 * (`vehicleDriveline.ts`, `drivesAWheel`): a build that drives any wheel or track, however badly, misses nothing.
 */
import type { Registry } from './content.ts';
import { driveFittingOf } from './vehicleBlueprint.ts';
import { driveReachOf } from './vehicleCarModel.ts';
import { admitDrive, type DriveSite, drivesAWheel } from './vehicleDriveline.ts';
import type { VehicleInstance } from './vehicleInstances.ts';

/** An empty place, and the part the factory fits there. */
export interface DrivePlace {
  readonly id: string;
  readonly part: string;
}

/** The empty places of the shortest verified factory route: filling them lets the build drive. */
export interface MissingForDrive {
  /** The places needed whatever else is chosen, from the engine towards the ground, supports before what they carry. */
  readonly shared: readonly DrivePlace[];
  /** Wheels or tracks of which any one completes `shared`; none, or at least two, in the build's site order. */
  readonly alternatives: readonly DrivePlace[];
}

type DriveFitting = ReturnType<typeof driveFittingOf>;

/** A way back to drive: a wheel or band, and the empty places it takes, the last of them `end` if `end` is empty. */
interface Route {
  readonly end: string;
  readonly places: readonly string[];
  readonly order: readonly number[];
}

/** Where `parts` admitted at `sites` get the drive to, or nothing where their drive is unsound. */
const reachOf = (sites: readonly DriveSite[], parts: readonly DriveFitting[]) => {
  const admission = admitDrive(sites, parts);
  return admission.ok ? driveReachOf(admission.topology, parts) : undefined;
};

const drives = (reach: ReturnType<typeof reachOf>): boolean =>
  reach !== undefined && drivesAWheel([...reach.roadWheels, ...reach.runs].map(({ leg }) => leg));

/**
 * The wheels and bands the factory build drives, each with the first part whose final drive the factory's drive reaches
 * it by. A route goes through that carrier alone, so one that another carrier could give in fewer places is not looked
 * for.
 */
const drivenEnds = (factory: readonly DriveFitting[]) => {
  const reach = reachOf(factory, factory);
  const ends = [
    ...(reach?.roadWheels.map(({ part, leg }) => ({ end: part.id, leg })) ?? []),
    ...(reach?.runs.map(({ track, leg }) => ({ end: track.id, leg })) ?? []),
  ];
  return ends.flatMap(({ end, leg }) =>
    leg === undefined ? [] : [{ end, carrier: reach!.plan!.legs[leg]!.fittingId }],
  );
};

const byOrder = (a: Route, b: Route): number => {
  if (a.places.length !== b.places.length) {
    return a.places.length - b.places.length;
  }
  const differs = a.order.findIndex((at, index) => at !== b.order[index]);
  return differs < 0 ? 0 : a.order[differs]! - b.order[differs]!;
};

/** Whether two routes take the same places but for their wheel or track, which both lack. */
const differInEnd = (a: Route, b: Route): boolean => {
  const rest = a.places.filter((id) => id !== a.end);
  return (
    b.places.length === a.places.length &&
    b.places.includes(b.end) &&
    rest.length === b.places.length - 1 &&
    rest.every((id) => id !== b.end && b.places.includes(id))
  );
};

/**
 * The shortest verified factory route for a build to drive again, or nothing for one that drives already, or whose own
 * drive admission refuses, or has no factory blueprint to say what its empty places take, or has no factory part that
 * would help. Each candidate is a wheel or band the factory drives, the places on its drive back to the engine and
 * everything those rest on; it counts only if the build with its own parts and just those added drives, so an unrelated
 * part that does not fit hides nothing.
 */
export const missingForDrive = (registry: Registry, vehicle: VehicleInstance): MissingForDrive | undefined => {
  const fitted = vehicle.fittings.map(({ item, ...fitting }) =>
    driveFittingOf(registry, { ...fitting, part: item.type }),
  );
  const live = reachOf(vehicle.sites, fitted);
  // No route is walked over links admission refuses: they may loop.
  if (!live || drives(live)) {
    return undefined;
  }
  const factory = registry.vehicleBlueprints.get(vehicle.blueprint ?? '')?.fittings;
  if (!factory) {
    return undefined;
  }
  const partAt = new Map(factory.map(({ id, part }) => [id, part]));
  const siteOf = new Map(vehicle.sites.map((site, index) => [site.id, { site, index }]));
  const occupant = new Map(fitted.map((fitting) => [fitting.id, fitting]));

  /** The empty places on the way from the engine to `end` driven by `carrier`, or none known where one has no part. */
  const routeTo = (end: string, carrier: string): Route | undefined => {
    const chain: string[] = [];
    // The live build's drive was admitted above, which refuses loops in the sites' links, so the walk ends.
    for (let at: string | undefined = carrier; at !== undefined; at = siteOf.get(at)?.site.drive?.from) {
      chain.unshift(at);
    }
    const seen = new Set<string>();
    const places: string[] = [];
    const visit = (id: string): void => {
      if (seen.has(id)) {
        return;
      }
      seen.add(id);
      (occupant.get(id) ?? siteOf.get(id)?.site)?.supportedBy.forEach(visit);
      if (!occupant.has(id)) {
        places.push(id);
      }
    };
    [...chain, end].forEach(visit);
    if (!places.every((id) => siteOf.has(id) && partAt.has(id))) {
      return undefined;
    }
    return { end, places, order: places.map((id) => siteOf.get(id)!.index).sort((a, b) => a - b) };
  };

  const completes = ({ places }: Route): boolean =>
    drives(
      reachOf(vehicle.sites, [
        ...fitted,
        ...places.map((id) => driveFittingOf(registry, { ...siteOf.get(id)!.site, part: partAt.get(id)! })),
      ]),
    );

  const [best, ...others] = drivenEnds(factory.map((fitting) => driveFittingOf(registry, fitting)))
    .flatMap(({ end, carrier }) => routeTo(end, carrier) ?? [])
    .filter(completes)
    .sort(byOrder);
  if (!best) {
    return undefined;
  }
  const place = (id: string): DrivePlace => ({ id, part: partAt.get(id)! });
  const alike = best.places.includes(best.end) ? others.filter((other) => differInEnd(best, other)) : [];
  return alike.length === 0
    ? { shared: best.places.map(place), alternatives: [] }
    : {
        shared: best.places.filter((id) => id !== best.end).map(place),
        alternatives: [best, ...alike].map(({ end }) => place(end)),
      };
};
