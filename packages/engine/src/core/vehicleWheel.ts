/**
 * One wheel's spin through one step: the drive turns it, its tyre pushes the car and is pushed back by it, and the
 * brakes and rolling resistance hold it back. Rapier-free, with the speeds and masses a contact model measures passed
 * in, so its invariants are testable without a physics engine (`packages/deadvox/docs/decisions/0015-handling-on-parts.md`).
 */

export interface WheelSpin {
  /** Radians a second, positive along the nose. */
  readonly rate: number;
  /** Kilograms square metres. */
  readonly inertia: number;
  readonly radiusMetres: number;
}

export interface WheelTorques {
  /** Newton metres the drive turns the wheel with; negative holds it back. */
  readonly drive: number;
  /** The most newton metres the brakes and rolling resistance hold the wheel back with, never turning it the other way. */
  readonly held: number;
}

/** The ground under a wheel in contact. */
export interface WheelGround {
  /** The car's speed along the wheel at the contact. */
  readonly along: number;
  /** The car's effective mass along the wheel at the contact, as this wheel's share of it. */
  readonly carMassKg: number;
  /** The force the tyre pushes the car along with when its rim moves at `rimSpeed`; it is capped here, not in the tyre. */
  readonly push: (rimSpeed: number) => number;
}

export interface WheelStepped {
  /** The impulse along the wheel the tyre applies to the car; the wheel takes the opposite. */
  readonly impulse: number;
  readonly rate: number;
}

/** `rate` brought towards zero by `by`, and no further. */
const held = (rate: number, by: number): number => rate - Math.sign(rate) * Math.min(Math.abs(rate), by);

/**
 * The impulse that brings the wheel's rim to the car's speed at the contact, with the brakes holding the wheel. The
 * speed the rim and the car differ by falls as the impulse grows, because the wheel's reaction slows its rim and the
 * push speeds the car, so one impulse closes the gap; it is the one of the three ranges of a held wheel (turning
 * forward, locked, turning back) that its own range contains.
 */
const matchingImpulse = (driven: number, wheel: WheelSpin, holding: number, ground: WheelGround): number => {
  const { inertia, radiusMetres: radius } = wheel;
  const { along, carMassKg } = ground;
  const wheelMassKg = 1 / (1 / carMassKg + (radius * radius) / inertia);
  const turning = (sign: 1 | -1) => ((driven - sign * holding) * radius - along) * wheelMassKg;
  const locked = -along * carMassKg;
  const forward = turning(1);
  if (driven - (forward * radius) / inertia > holding) {
    return forward;
  }
  if (Math.abs(driven - (locked * radius) / inertia) <= holding) {
    return locked;
  }
  return turning(-1);
};

/**
 * The rate a wheel turns at once the drive has turned it and its brakes have held it, before its tyre pushes back: the
 * rim its tyre's push is worked out from. The brakes come first because a drive they hold moves nothing: a locked wheel
 * that a coupling turns against its brake stays locked, and its tyre must still push against the slide, not with it.
 */
export const heldRate = (wheel: WheelSpin, { drive, held: hold }: WheelTorques, timestepSeconds: number): number =>
  held(wheel.rate + (drive * timestepSeconds) / wheel.inertia, (hold * timestepSeconds) / wheel.inertia);

/**
 * Steps one wheel. In the air it only turns under the drive, held back by its brakes. On the ground its tyre pushes the
 * car by the force its slip gives, but by no more than takes the rim and the car to one speed, so a wheel and the ground
 * settle together instead of overshooting; a brake that holds a locked wheel lets it push the car to rest.
 */
export const wheelStep = (
  wheel: WheelSpin,
  applied: WheelTorques,
  timestepSeconds: number,
  ground?: WheelGround,
): WheelStepped => {
  const driven = wheel.rate + (applied.drive * timestepSeconds) / wheel.inertia;
  const holding = (applied.held * timestepSeconds) / wheel.inertia;
  const free = heldRate(wheel, applied, timestepSeconds);
  if (!ground) {
    return { impulse: 0, rate: free };
  }
  const reach = matchingImpulse(driven, wheel, holding, ground);
  const wanted = ground.push(free * wheel.radiusMetres) * timestepSeconds;
  const impulse = reach >= 0 ? Math.min(Math.max(wanted, 0), reach) : Math.max(Math.min(wanted, 0), reach);
  return { impulse, rate: held(driven - (impulse * wheel.radiusMetres) / wheel.inertia, holding) };
};

/**
 * The rate a lifted wheel turns at when a belt holds it to the wheels of its track on the ground: the mean of their rim
 * speeds over its own radius. The belt is one band, so a wheel the ground has left runs with it instead of spinning up
 * on its own; with no wheel of the track grounded there is no belt speed to follow.
 */
export const beltRate = (radiusMetres: number, groundedRimSpeeds: readonly number[]): number | undefined =>
  groundedRimSpeeds.length === 0
    ? undefined
    : groundedRimSpeeds.reduce((sum, speed) => sum + speed, 0) / groundedRimSpeeds.length / radiusMetres;

/** The wheels of the same track as the wheel at `index` that are on the ground; none for a wheel of no track. */
export const groundedTrackMates = (
  trackSides: readonly (number | undefined)[],
  index: number,
  grounded: (index: number) => boolean,
): number[] =>
  trackSides[index] === undefined
    ? []
    : trackSides.flatMap((side, other) => (side === trackSides[index] && grounded(other) ? [other] : []));

/**
 * How many times the torque it is given a wheel of a track passes to the ground. A track's sprocket drives and brakes
 * the band, not a wheel, and the drive and the brakes give every wheel the band runs under the same share of it; the
 * band carries the whole of that to the ground as one force along it, through the wheels it rests on there. Each of
 * those passes an even part of the band's force, which at its own radius is this many times its share, and a wheel the
 * band has lifted passes none, so the band pushes as hard whichever of its wheels touch. A wheel of no track, or of a
 * track wholly in the air, passes what it is given.
 */
export const beltGain = (
  trackSides: readonly (number | undefined)[],
  radii: readonly number[],
  index: number,
  grounded: (index: number) => boolean,
): number => {
  const resting = groundedTrackMates(trackSides, index, grounded).length;
  if (resting === 0) {
    return 1;
  }
  if (!grounded(index)) {
    return 0;
  }
  const leverage = trackSides.reduce<number>(
    (sum, side, wheel) => (side === trackSides[index] ? sum + 1 / radii[wheel]! : sum),
    0,
  );
  return (radii[index]! * leverage) / resting;
};

/** Whether the ground holds a wheel, directly or through the belt of its track: the belt is on the ground if any of its wheels is. */
export const beltHeld = (
  trackSides: readonly (number | undefined)[],
  index: number,
  grounded: (index: number) => boolean,
): boolean => grounded(index) || groundedTrackMates(trackSides, index, grounded).length > 0;
