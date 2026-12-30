/** A parked build read as the rigid body on wheels that a contact model drives. */

import type { Registry } from './content.ts';
import type { VehicleTyre } from './schema.ts';
import { type PlacedFitting, rollingRadius } from './vehicleBlueprint.ts';
import { brakesOf, type WheelBrake } from './vehicleBrakes.ts';
import { engineWear, failedFittings, runningGearWear, topGearOf } from './vehicleCondition.ts';
import {
  type DriveLocks,
  type DrivePlan,
  driveLocksOf,
  driveReachOf,
  lockWheelsOf,
  workingDrive,
} from './vehicleDriveline.ts';
import { engineFitting } from './vehicleFuel.ts';
import { buildDrive, type VehicleInstance } from './vehicleInstances.ts';
import { unmetPlaces } from './vehicleNeeds.ts';
import type { ParkedPlacement } from './vehiclePose.ts';
import { assembledBuild, yawForFacing } from './vehicleProjection.ts';
import { type AntiRollBar, type SuspensionBeam, springsOf, suspensionOf } from './vehicleSuspension.ts';

type Vec3 = readonly [number, number, number];
type Box = PlacedFitting['collision'][number];

/**
 * One thing a build stands on as the contact model needs it, in the vehicle frame: z forward, y up, x across. It is a
 * road wheel, a wheel a track runs round, or a station of a track's belt between two of those.
 */
export interface WheelFitting {
  /** The fitting drawn at this wheel; a belt station has none. */
  readonly fittingId?: string;
  /** The wheel's axle, the point its model origin sits at. */
  readonly axle: Vec3;
  /** From the axle to what meets the ground: the rim, or under a wheel in a track the outside of the band. */
  readonly rollingRadiusMetres: number;
  /** How wide the wheel stands across the vehicle. */
  readonly widthMetres: number;
  readonly massKg: number;
  /** How it grips: its own tyre's, or for a wheel in a track, the track's. */
  readonly tyre: VehicleTyre;
  /** The blueprint turns this fitting about its axle (the model frame's x axis) as the vehicle travels. */
  readonly spins: boolean;
  /** A wheel takes the role from its support chain (wheel, hub, axle), as a fitting resting on a steered one is steered. */
  readonly steered: boolean;
  /**
   * The leg of the build's drive plan that drives it (`CarModel.drive`), or none when nothing does. It takes the leg
   * from the drive links, so stripping a shaft leaves the wheels it fed undriven.
   */
  readonly leg: number | undefined;
  /**
   * Whether it hangs from the suspension and is drawn riding it, as a road wheel does. A sprocket or an idler is fixed
   * to the hull and only turns, though a contact model springs it like any other wheel.
   */
  readonly sprung: boolean;
  /** How soft its spring is, as `springsOf` reads it; without one the contact model's own holds it. */
  readonly springCyclesPerSimSecond?: number;
  /**
   * For a wheel in a track, the side of the build its track runs on: 1 to the left of the middle of the build's
   * tracks, -1 to the right, 0 on it. A build steers by driving the two sides apart, so a lone track cannot. Absent on
   * a wheel in no track.
   */
  readonly trackSide?: -1 | 0 | 1;
  /**
   * The fittings at this wheel's hub, such as a brake disc and its caliper, which are drawn steering and riding with
   * it. Absent on a wheel with none.
   */
  readonly hubParts?: readonly HubPart[];
  /** Extra rolling resistance from worn running gear, as a share of the load on the wheel; absent on sound gear. */
  readonly drag?: number;
}

/** A fitting at a wheel's hub. */
export interface HubPart {
  readonly fittingId: string;
  /** The blueprint turns it with the wheel; a caliper or brake shoes stand still. */
  readonly spins: boolean;
}

/** A parked build read as a rigid body at rest, in its own frame and in metres. */
export interface CarModel {
  readonly massKg: number;
  readonly centreOfMass: Vec3;
  /** The inertia about the centre of mass, on the vehicle's x, y and z axes, stowed kit included. */
  readonly inertiaDiagonal: Vec3;
  /** Every fitting's collision boxes at rest. */
  readonly boxes: readonly Box[];
  /** The boxes of every fitting but the wheels and tracks, for a contact model that rolls on something other than their boxes. */
  readonly hullBoxes: readonly Box[];
  readonly wheels: readonly WheelFitting[];
  /** The engine and what it drives the wheels through, or none for a build with no engine. */
  readonly drive: DrivePlan | undefined;
  /** The beams its suspension parts couple wheels by, indexed into `wheels`; a wheel on none hangs on its own spring. */
  readonly beams: readonly SuspensionBeam[];
  /** The anti-roll bars its axles carry across pairs of wheels, indexed into `wheels`, as stiff as their parts state. */
  readonly bars: readonly AntiRollBar[];
  /** What its braked parts hold each wheel back with, indexed like `wheels`; a wheel on no such part is unbraked. */
  readonly brakes: readonly WheelBrake[];
}

/** The fittings that carry `capability` and everything resting on them. */
const resting = (placed: readonly PlacedFitting[], capability: PlacedFitting['capabilities'][number]) => {
  const carried = new Set(placed.filter((fitting) => fitting.capabilities.includes(capability)).map(({ id }) => id));
  for (let grown = true; grown; ) {
    grown = false;
    for (const { id, supportedBy } of placed) {
      if (!carried.has(id) && supportedBy.some((support) => carried.has(support))) {
        carried.add(id);
        grown = true;
      }
    }
  }
  return carried;
};

const mean = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

const between = (from: Vec3, to: Vec3, share: number): Vec3 => [
  from[0] + (to[0] - from[0]) * share,
  from[1] + (to[1] - from[1]) * share,
  from[2] + (to[2] - from[2]) * share,
];

/**
 * A track laid round `wrapped`, as what the build stands on from its front to its back: the wheels the track runs
 * round, and between each two of them the stations of its belt. The band runs straight from one wheel to the next, so
 * a station is a wheel of the size the band has there, and the stations stand no further apart than their radius,
 * which leaves the lip of a step or the far side of a trench no gap to rise into. The stations share the band's mass.
 *
 * @internal Exported for tests, which lay a belt round fewer wheels than a shipped build has.
 */
export const laidTrack = (wrapped: readonly WheelFitting[], bandMassKg: number): WheelFitting[] => {
  const run = [...wrapped].sort((a, b) => b.axle[2] - a.axle[2]);
  const spans = run.slice(1).map((to, index) => {
    const from = run[index]!;
    // Not `Math.hypot`, which engines round differently; a square root of a sum is exact arithmetic in every engine.
    const [rise, ahead] = [to.axle[1] - from.axle[1], to.axle[2] - from.axle[2]];
    const length = Math.sqrt(rise * rise + ahead * ahead);
    const radius = Math.min(from.rollingRadiusMetres, to.rollingRadiusMetres);
    return { from, to, stations: radius > 0 ? Math.max(0, Math.ceil(length / radius) - 1) : 0 };
  });
  const stationCount = spans.reduce((sum, { stations }) => sum + stations, 0);
  return run.flatMap((wheel, index): WheelFitting[] => {
    const span = spans[index];
    if (!span) {
      return [wheel];
    }
    const { from, to, stations } = span;
    return [
      wheel,
      ...Array.from({ length: stations }, (_, station): WheelFitting => {
        const share = (station + 1) / (stations + 1);
        return {
          axle: between(from.axle, to.axle, share),
          rollingRadiusMetres: from.rollingRadiusMetres + (to.rollingRadiusMetres - from.rollingRadiusMetres) * share,
          widthMetres: from.widthMetres + (to.widthMetres - from.widthMetres) * share,
          massKg: bandMassKg / stationCount,
          tyre: from.tyre,
          spins: false,
          steered: false,
          leg: from.leg,
          sprung: false,
          ...(from.trackSide === undefined ? {} : { trackSide: from.trackSide }),
          ...(from.drag === undefined ? {} : { drag: from.drag }),
        };
      }),
    ];
  });
};

/**
 * The parts at each wheel's hub, by the wheel's fitting id. A part is at a hub when it stands on the wheel's axle line,
 * within the wheel's width, and rests on what the wheel rests on or on the wheel itself. Between a pair of twinned
 * wheels it belongs to the nearer, and a wheel taken off claims none.
 */
const hubPartsOf = (
  placed: readonly PlacedFitting[],
  wheels: readonly WheelFitting[],
  at: ReadonlyMap<string, Vec3>,
  spinning: ReadonlySet<string>,
): ReadonlyMap<string, readonly HubPart[]> => {
  const byId = new Map(placed.map((fitting) => [fitting.id, fitting]));
  const wheelIds = new Set(wheels.flatMap(({ fittingId }) => fittingId ?? []));
  const sameLine = (a: number, b: number) => Math.abs(a - b) < 1e-6;
  const hubs = new Map<string, HubPart[]>();
  for (const { id, supportedBy, capabilities } of placed) {
    if (wheelIds.has(id) || capabilities.includes('wheel') || capabilities.includes('track')) {
      continue;
    }
    const [x, y, z] = at.get(id)!;
    const holding = wheels.filter(({ fittingId, axle, widthMetres }) => {
      const wheel = fittingId === undefined ? undefined : byId.get(fittingId);
      return (
        wheel !== undefined &&
        sameLine(y, axle[1]) &&
        sameLine(z, axle[2]) &&
        Math.abs(x - axle[0]) <= widthMetres / 2 &&
        supportedBy.some((support) => support === wheel.id || wheel.supportedBy.includes(support))
      );
    });
    const [nearest] = holding.sort((a, b) => Math.abs(x - a.axle[0]) - Math.abs(x - b.axle[0]));
    if (nearest) {
      const wheel = nearest.fittingId!;
      hubs.set(wheel, [...(hubs.get(wheel) ?? []), { fittingId: id, spins: spinning.has(id) }]);
    }
  }
  return hubs;
};

/**
 * Reads a parked build as a body at rest, in the vehicle frame: its fittings' own collision, and the mass, mass centre
 * and inertia of the build with the kit it holds.
 */
export const carModelOf = (registry: Registry, vehicle: VehicleInstance): CarModel => {
  const { fittings: placed, massKg, centreOfMass, inertiaDiagonal } = assembledBuild(registry, vehicle);
  const failed = failedFittings(vehicle);
  // A steered part that has failed, or is short of what it needs, steers nothing that rests on it.
  const steered = resting(
    placed.map((part) => {
      const needs = registry.items.get(part.part)?.vehicle?.steeringNeeds;
      return failed.has(part.id) || (needs && unmetPlaces(vehicle, part.id, needs).length > 0)
        ? { ...part, capabilities: part.capabilities.filter((capability) => capability !== 'steered') }
        : part;
    }),
    'steered',
  );
  const topology = buildDrive(vehicle, placed);
  const working = failed.size > 0 ? workingDrive(topology, failed) : topology;
  const { plan: drive, roadWheels: onRoad, runs: onTracks } = driveReachOf(working, placed);
  /** What a wheel, or a track and what it wraps, takes of the drive and the drag its running gear adds. */
  const worn = (ids: readonly string[], leg: number | undefined) => {
    const { drag, cut } = runningGearWear(registry, vehicle, ids);
    return { leg: cut ? undefined : leg, ...(drag > 0 && { drag }) };
  };
  const authored = registry.vehicleBlueprints.get(vehicle.blueprint ?? '')?.fittings ?? [];
  const tracks = placed.filter(({ capabilities }) => capabilities.includes('track'));
  const at = new Map(vehicle.fittings.map((fitting) => [fitting.id, fitting.at]));
  /** A wheel grips by its own tyre, and a wheel in a track by the track's, which is what meets the ground. */
  const tyreOf = ({ id, tyre }: PlacedFitting): VehicleTyre => {
    if (!tyre) {
      throw new Error(`Fitting ${id} is a wheel or a track with no tyre, which validation requires`);
    }
    return tyre;
  };
  const spinning = new Set(authored.flatMap(({ id, spin }) => (spin === true ? [id] : [])));
  const wheelOf = (fitting: PlacedFitting, leg: number | undefined, grip: PlacedFitting = fitting): WheelFitting => ({
    fittingId: fitting.id,
    tyre: tyreOf(grip),
    axle: [...at.get(fitting.id)!],
    rollingRadiusMetres: rollingRadius(at.get(fitting.id)!, fitting.collision),
    widthMetres:
      Math.max(...fitting.collision.map(({ max }) => max[0])) - Math.min(...fitting.collision.map(({ min }) => min[0])),
    massKg: fitting.massKg,
    spins: spinning.has(fitting.id),
    steered: steered.has(fitting.id),
    leg,
    sprung: fitting.capabilities.includes('wheel'),
  });
  const roadRims = onRoad.map(({ part, leg }): WheelFitting => {
    const { leg: kept, ...drag } = worn([part.id], leg);
    return { ...wheelOf(part, kept), ...drag };
  });
  const trackRims = onTracks.map(({ track, wrapped, leg }) => {
    const { leg: kept, ...drag } = worn([track.id, ...wrapped.map(({ id }) => id)], leg);
    return { track, rims: wrapped.map((fitting): WheelFitting => ({ ...wheelOf(fitting, kept, track), ...drag })) };
  });
  const hubs = hubPartsOf(placed, [...roadRims, ...trackRims.flatMap(({ rims }) => rims)], at, spinning);
  const withHubs = (rim: WheelFitting): WheelFitting => {
    const hubParts = hubs.get(rim.fittingId!);
    return hubParts ? { ...rim, hubParts } : rim;
  };
  const runs = trackRims.map(({ track, rims }) => {
    // The build stands on the band, which reaches below the rims it runs under by its own thickness.
    const lowestRim = Math.min(...rims.map(({ axle, rollingRadiusMetres }) => axle[1] - rollingRadiusMetres));
    const bandMetres = Math.max(0, lowestRim - Math.min(...track.collision.map(({ min }) => min[1])));
    return { track, bandMetres, rims: rims.map(withHubs), x: mean(rims.map(({ axle }) => axle[0])) };
  });
  const middle = mean(runs.map(({ x }) => x));
  const bands = runs.map(({ track, bandMetres, rims, x }) => ({
    track,
    stations: laidTrack(
      rims.map((rim) => ({
        ...rim,
        rollingRadiusMetres: rim.rollingRadiusMetres + bandMetres,
        trackSide: Math.sign(x - middle) as -1 | 0 | 1,
      })),
      track.massKg,
    ),
  }));
  const runningGear = new Set([...tracks.map(({ id }) => id), ...tracks.flatMap(({ supportedBy }) => supportedBy)]);
  const roadWheels = roadRims.map(withHubs);
  const unsprung = [...roadWheels, ...bands.flatMap(({ stations }) => stations)];
  const springs = springsOf(placed, unsprung);
  const wheels = unsprung.map((wheel, index) => {
    const spring = springs[index];
    return spring === undefined ? wheel : { ...wheel, springCyclesPerSimSecond: spring };
  });
  // A road wheel turns on its own; everything a band runs under turns with the band.
  const turning = [
    ...roadWheels.map(({ fittingId }) => fittingId),
    ...bands.flatMap(({ track, stations }) => stations.map(() => track.id)),
  ];
  const { beams, bars } = suspensionOf(placed, wheels);
  // In the order of `wheels`, which the locks' ends are read by.
  const lockLegs = lockWheelsOf(
    vehicle.sites,
    roadWheels,
    bands.flatMap(({ stations }) => stations),
  );
  /** The stages a build's locks engage in are those of its parts as fitted, whatever has failed among them. */
  const locksOf = (): DriveLocks | undefined => {
    if (!(drive && topology.some(({ lockable }) => lockable))) {
      return undefined;
    }
    if (working === topology) {
      return driveLocksOf(topology, lockLegs);
    }
    const fitted = driveReachOf(topology, placed);
    const road = fitted.roadWheels.map(({ part, leg }) => ({ fittingId: part.id, leg }));
    return driveLocksOf(topology, lockWheelsOf(vehicle.sites, road, fitted.runs), {
      drive: working,
      wheels: lockLegs,
    });
  };
  const locks = locksOf();
  const engine = engineFitting(registry, vehicle);
  const box = drive?.gearboxId === undefined ? undefined : vehicle.fittings.find(({ id }) => id === drive.gearboxId);
  const gears = drive?.gearbox?.ratios.length ?? 0;
  const topGear = box ? topGearOf(registry, box.item, gears) : gears;
  const wear = { ...(engine && engineWear(registry, engine.item)), ...(topGear < gears && { topGear }) };
  const plan = drive && {
    ...drive,
    ...(locks && { locks }),
    ...(Object.keys(wear).length > 0 && { condition: wear }),
  };
  return {
    massKg,
    centreOfMass,
    inertiaDiagonal,
    boxes: placed.flatMap(({ collision }) => collision),
    hullBoxes: placed
      .filter(({ id, capabilities }) => !(capabilities.includes('wheel') || runningGear.has(id)))
      .flatMap(({ collision }) => collision),
    wheels,
    drive: plan,
    beams,
    bars,
    brakes: brakesOf(placed, turning, (holder, wheel) => {
      if (failed.has(holder)) {
        return false;
      }
      const needs = placed.find(({ id }) => id === holder)?.brake?.needs;
      const position = vehicle.sites.find(({ id }) => id === wheel)?.site?.position;
      return !needs || unmetPlaces(vehicle, holder, needs, position).length === 0;
    }),
  };
};

/** Where the build is parked, in the frame the game draws it by. */
export const parkedPlacementOf = (vehicle: VehicleInstance, blockSize: number): ParkedPlacement => ({
  position: [vehicle.origin[0] * blockSize, vehicle.origin[1] * blockSize, vehicle.origin[2] * blockSize],
  yaw: yawForFacing(vehicle.facing),
});
