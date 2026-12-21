import type { Registry } from '@skelly/engine/content';
import {
  type AntiRollBar,
  assembledBuild,
  brakesOf,
  buildDrive,
  type DriveInput,
  type DrivePlan,
  type DriveReading,
  drivePlanOf,
  PEDAL_CONTROLS,
  type PedalControl,
  type PlacedFitting,
  rollingRadius,
  type SuspensionBeam,
  suspensionOf,
  type VehicleInstance,
  type VehicleTyre,
  type WheelBrake,
  yawForFacing,
} from '@skelly/engine/vehicles';
import { type Indication, indicatedClock, type QUANTITY_UNITS, type Quantity } from '@skelly/motion/indication';
import { type Motion, stopClock } from '@skelly/motion/motion';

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
  /**
   * For a wheel in a track, the side of the build its track runs on: 1 to the left of the middle of the build's
   * tracks, -1 to the right, 0 on it. A build steers by driving the two sides apart, so a lone track cannot. Absent on
   * a wheel in no track.
   */
  readonly trackSide?: -1 | 0 | 1;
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
  readonly steeringWheels: ReturnType<typeof steeringWheelsOf>;
  readonly pedals: ReturnType<typeof pedalsOf>;
  /** Its needles and whatever else moves to show a value. */
  readonly gauges: ReturnType<typeof gaugesOf>;
  /** What drives the wheels and how, or none for a build whose links reach no wheel. */
  readonly drive: DrivePlan | undefined;
  /** The beams its suspension parts couple wheels by, indexed into `wheels`; a wheel on none hangs on its own spring. */
  readonly beams: readonly SuspensionBeam[];
  /** The anti-roll bars its axles carry across pairs of wheels, indexed into `wheels`, as stiff as their parts state. */
  readonly bars: readonly AntiRollBar[];
  /** What its braked parts hold each wheel back with, indexed like `wheels`; a wheel on no such part is unbraked. */
  readonly brakes: readonly WheelBrake[];
}

/** Where a parked build stands: the vehicle frame's origin in metres and its turn about up. */
export interface ParkedPlacement {
  readonly position: Vec3;
  readonly yaw: number;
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

/** @internal Exported for tests with a mix of fixed controls and unrelated turns. */
export const steeringWheelsOf = (placed: readonly Pick<PlacedFitting, 'id' | 'capabilities' | 'motion'>[]) =>
  placed.flatMap(({ id, capabilities, motion }) => {
    const turn = motion?.stages[0];
    return capabilities.includes('steering_control') && turn?.kind === 'turn' ? [{ fittingId: id, turn }] : [];
  });

/**
 * The pedals of a build, each with the control it works and its clock at rest and floored.
 * @internal Exported for tests with a mix of pedals and other moving parts.
 */
export const pedalsOf = (placed: readonly Pick<PlacedFitting, 'id' | 'capabilities' | 'motion'>[]) =>
  placed.flatMap(({ id, capabilities, motion }) => {
    const control = PEDAL_CONTROLS.find((pedal) => capabilities.includes(pedal));
    return control && motion
      ? [{ fittingId: id, motion, control, rest: stopClock(motion, 'rest'), pressed: stopClock(motion, 'pressed') }]
      : [];
  });

/** How far each pedal is down, from 0 released to 1 floored. */
export interface PedalReading {
  readonly clutch: number;
  readonly brake: number;
  readonly throttle: number;
}

/**
 * The pedals as the driver's `input` and the `drive` leave them. The clutch works itself, so its pedal shows how far
 * the drive has the clutch out, and a build with no drive has it up.
 */
export const pedalReadingOf = ({ brake, throttle }: DriveInput, drive: DriveReading | undefined): PedalReading => ({
  clutch: 1 - (drive?.clutchEngagement ?? 1),
  brake,
  throttle,
});

/** How far `pedals` has the pedal of `control` down. */
const pressing = (control: PedalControl, pedals: PedalReading): number => {
  switch (control) {
    case 'brake_control':
      return pedals.brake;
    case 'throttle_control':
      return pedals.throttle;
    case 'clutch_control':
      return pedals.clutch;
    default: {
      const unhandled: never = control;
      throw new Error(`No pedal reading for ${String(unhandled)}`);
    }
  }
};

/** The clock that poses `pedal` as far down as `pedals` has it, beyond neither end of its travel. */
export const pedalClock = ({ control, rest, pressed }: CarModel['pedals'][number], pedals: PedalReading): number =>
  rest + Math.min(1, Math.max(0, pressing(control, pedals))) * (pressed - rest);

/** What the car shows on its gauges, each quantity in its SI unit: speed in metres a second. */
export type GaugeReading = { readonly [Q in Quantity]: number };

/** Each quantity's dial units from the SI unit `GaugeReading` holds it in. */
const DIAL_UNITS: { readonly [Q in Quantity]: Readonly<Record<(typeof QUANTITY_UNITS)[Q][number], number>> } = {
  speed: { 'km/h': 3.6 },
};

/** How many of the unit `indicates` is printed in make one of its quantity's SI unit. */
const dialPerSi = ({ quantity, unit }: Indication): number => {
  const perSi = (DIAL_UNITS[quantity] as Readonly<Record<string, number>>)[unit];
  if (perSi === undefined) {
    throw new Error(`No dial unit ${unit} for ${quantity}, which validation requires`);
  }
  return perSi;
};

/**
 * The parts of a build that show a value, picked by what they show and not by which part they are.
 * @internal Exported for tests.
 */
export const gaugesOf = (placed: readonly Pick<PlacedFitting, 'id' | 'motion' | 'indicates'>[]) =>
  placed.flatMap(({ id, motion, indicates }) =>
    motion && indicates ? [{ fittingId: id, motion, indicates, perSi: dialPerSi(indicates) }] : [],
  );

/** The clock that stands `gauge` at what `reading` says of its quantity, converted to the unit its dial is printed in. */
export const gaugeClock = ({ indicates, perSi }: CarModel['gauges'][number], reading: GaugeReading): number =>
  indicatedClock(indicates, reading[indicates.quantity] * perSi);

const mean = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

/** The middle of the pivots `parts` turn about, which a view aims at; none for no part that turns. */
export const pivotsCentre = (parts: readonly { readonly motion: Motion }[]): Vec3 | undefined => {
  const pivots = parts.flatMap(({ motion }) =>
    motion.stages.flatMap((stage) => (stage.kind === 'slide' ? [] : [stage.axis.from])).slice(0, 1),
  );
  return pivots.length === 0
    ? undefined
    : [mean(pivots.map(([x]) => x)), mean(pivots.map(([, y]) => y)), mean(pivots.map(([, , z]) => z))];
};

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
        };
      }),
    ];
  });
};

/**
 * Reads a parked build as a body at rest, in the vehicle frame: its fittings' own collision, and the mass, mass centre
 * and inertia of the build with the kit it holds.
 */
export const carModelOf = (registry: Registry, vehicle: VehicleInstance): CarModel => {
  const { fittings: placed, massKg, centreOfMass, inertiaDiagonal } = assembledBuild(registry, vehicle);
  const steered = resting(placed, 'steered');
  const drive = drivePlanOf(buildDrive(vehicle, placed));
  const legOf = (id: string): number | undefined => {
    const leg = drive?.legs.findIndex(({ carries }) => carries.has(id));
    return leg === undefined || leg < 0 ? undefined : leg;
  };
  const authored = registry.vehicleBlueprints.get(vehicle.blueprint ?? '')?.fittings ?? [];
  const tracks = placed.filter(({ capabilities }) => capabilities.includes('track'));
  // A track wraps what it rests on: its sprocket, its idler and its road wheels.
  const trackOf = new Map(tracks.flatMap((track) => track.supportedBy.map((id) => [id, track] as const)));
  /** A wheel grips by its own tyre, and a wheel in a track by the track's, which is what meets the ground. */
  const tyreOf = ({ id, tyre }: PlacedFitting): VehicleTyre => {
    if (!tyre) {
      throw new Error(`Fitting ${id} is a wheel or a track with no tyre, which validation requires`);
    }
    return tyre;
  };
  const wheelOf = (fitting: PlacedFitting, index: number, grip: PlacedFitting = fitting): WheelFitting => ({
    fittingId: fitting.id,
    tyre: tyreOf(grip),
    axle: [...vehicle.fittings[index]!.at],
    rollingRadiusMetres: rollingRadius(vehicle.fittings[index]!.at, fitting.collision),
    widthMetres:
      Math.max(...fitting.collision.map(({ max }) => max[0])) - Math.min(...fitting.collision.map(({ min }) => min[0])),
    massKg: fitting.massKg,
    spins: authored.some(({ id, spin }) => id === fitting.id && spin === true),
    steered: steered.has(fitting.id),
    leg: legOf(fitting.id),
    sprung: fitting.capabilities.includes('wheel'),
  });
  const wheelsOn = (track: PlacedFitting | undefined): WheelFitting[] =>
    placed.flatMap((fitting, index) =>
      trackOf.get(fitting.id) === track && (track !== undefined || fitting.capabilities.includes('wheel'))
        ? [wheelOf(fitting, index, track)]
        : [],
    );
  const runs = tracks.flatMap((track) => {
    const rims = wheelsOn(track);
    if (rims.length === 0) {
      return [];
    }
    // The build stands on the band, which reaches below the rims it runs under by its own thickness.
    const lowestRim = Math.min(...rims.map(({ axle, rollingRadiusMetres }) => axle[1] - rollingRadiusMetres));
    const bandMetres = Math.max(0, lowestRim - Math.min(...track.collision.map(({ min }) => min[1])));
    return [{ track, bandMetres, rims, x: mean(rims.map(({ axle }) => axle[0])) }];
  });
  const middle = mean(runs.map(({ x }) => x));
  const bands = runs.map(({ track, bandMetres, rims, x }) => ({
    track,
    stations: laidTrack(
      rims.map((rim) => ({
        ...rim,
        rollingRadiusMetres: rim.rollingRadiusMetres + bandMetres,
        // The sprocket drives the band, and the band every wheel it runs under.
        leg: legOf(track.id),
        trackSide: Math.sign(x - middle) as -1 | 0 | 1,
      })),
      track.massKg,
    ),
  }));
  const runningGear = new Set([...tracks.map(({ id }) => id), ...trackOf.keys()]);
  const roadWheels = wheelsOn(undefined);
  const wheels = [...roadWheels, ...bands.flatMap(({ stations }) => stations)];
  // A road wheel turns on its own; everything a band runs under turns with the band.
  const turning = [
    ...roadWheels.map(({ fittingId }) => fittingId),
    ...bands.flatMap(({ track, stations }) => stations.map(() => track.id)),
  ];
  const { beams, bars } = suspensionOf(placed, wheels);
  return {
    massKg,
    centreOfMass,
    inertiaDiagonal,
    boxes: placed.flatMap(({ collision }) => collision),
    hullBoxes: placed
      .filter(({ id, capabilities }) => !(capabilities.includes('wheel') || runningGear.has(id)))
      .flatMap(({ collision }) => collision),
    wheels,
    steeringWheels: steeringWheelsOf(placed),
    pedals: pedalsOf(placed),
    gauges: gaugesOf(placed),
    drive,
    beams,
    bars,
    brakes: brakesOf(placed, turning),
  };
};

/** Where the build is parked, in the frame the game draws it by. */
export const parkedPlacementOf = (vehicle: VehicleInstance, blockSize: number): ParkedPlacement => ({
  position: [vehicle.origin[0] * blockSize, vehicle.origin[1] * blockSize, vehicle.origin[2] * blockSize],
  yaw: yawForFacing(vehicle.facing),
});
