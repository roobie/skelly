/**
 * The spin of wheels that turn as one, a track's band or a lone wheel, through one step: the drive turns them, their
 * tyres push the car and are pushed back by it, and the brakes and rolling resistance hold them back. Rapier-free, with
 * the speeds and masses a contact model measures passed in, so its invariants are testable without a physics engine
 * (`packages/deadvox/docs/decisions/0015-handling-on-parts.md`).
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
 * Wheels that turn as one: a track's band and every wheel it runs under, or a lone wheel, which is a band of one. Their
 * speeds and forces are taken at the surface that meets the ground, so wheels of unlike radius add up.
 */
export interface BandSpin {
  /** Metres a second its surface moves, positive along the nose. */
  readonly speed: number;
  /** Its wheels' inertia felt at that surface: each one's inertia over its radius squared, summed, in kilograms. */
  readonly massKg: number;
}

/** What turns a band and what holds it back, in newtons at its surface: each wheel's torque over its radius, summed. */
export interface BandForces {
  readonly drive: number;
  /** The most its brakes and rolling resistance hold it back with, never turning it the other way. */
  readonly held: number;
}

export interface BandStepped {
  /** The impulse along each ground contact the band's tyres apply to the car; the band takes the opposite. */
  readonly impulses: readonly number[];
  readonly speed: number;
  /** The speed every tyre's push was worked out from (`heldSpeed`). */
  readonly free: number;
}

/**
 * The speed a band's surface moves at once the drive has turned it and its brakes have held it, before its tyres push
 * back: the speed every tyre's push is worked out from. The brakes come first because a drive they hold moves nothing:
 * a locked band that a coupling turns against its brake stays locked, and its tyres must still push against the slide.
 */
const heldSpeed = (band: BandSpin, { drive, held: hold }: BandForces, timestepSeconds: number): number =>
  held(band.speed + (drive * timestepSeconds) / band.massKg, (hold * timestepSeconds) / band.massKg);

/** The middle one of three numbers. */
const median = (a: number, b: number, c: number): number => Math.max(Math.min(a, b), Math.min(Math.max(a, b), c));

/**
 * Steps a band. In the air it only turns under the drive, held back by its brakes. On the ground each contact's tyre
 * pushes the car by the force its slip against the band gives, capped by its own grip, but by no more than takes its
 * contact and the band to one speed, so they settle together instead of overshooting; a brake that holds a locked band
 * lets it push the car to rest. Every contact meets the same band, so a contact the band's pull or its brakes unload
 * pushes only what its grip allows and the loaded ones take the rest, up to their own grip.
 *
 * The band ends the step at the speed its drive, its brakes and the contacts' reaction leave it, and each contact's push
 * is capped by that speed, so the speed is where the two agree. The more the band ends at, the more each contact may
 * push and the more the band is slowed, so there is one such speed. It is found exactly: what the contacts push is
 * straight between the speeds where a contact's cap meets its push or nothing, so one straight run between two of them
 * holds the answer.
 */
export const bandStep = (
  band: BandSpin,
  applied: BandForces,
  timestepSeconds: number,
  grounds: readonly WheelGround[],
): BandStepped => {
  const { massKg } = band;
  const driven = band.speed + (applied.drive * timestepSeconds) / massKg;
  const holding = (applied.held * timestepSeconds) / massKg;
  const free = heldSpeed(band, applied, timestepSeconds);
  if (grounds.length === 0) {
    return { impulses: [], speed: free, free };
  }
  const wanted = grounds.map((ground) => ground.push(free) * timestepSeconds);
  /** Each contact's push if the band ends at `speed`: what its tyre wants, but none that carries the car past the band. */
  const pushesAt = (ending: number): number[] =>
    grounds.map(({ along, carMassKg }, at) => median(0, wanted[at]!, (ending - along) * carMassKg));
  const pushedAt = (ending: number): number => pushesAt(ending).reduce((sum, impulse) => sum + impulse, 0);
  // Locked, the brakes hold whatever the contacts leave the band with up to what they can hold.
  const unlocked = driven - pushedAt(0) / massKg;
  if (Math.abs(unlocked) <= holding) {
    return { impulses: pushesAt(0), speed: 0, free };
  }
  // Turning, the band ends at the speed where it and what its brakes and contacts take from it agree.
  const target = driven - Math.sign(unlocked) * holding;
  const gap = (ending: number): number => ending + pushedAt(ending) / massKg - target;
  const bends = grounds
    .flatMap(({ along, carMassKg }, at) => [along, along + wanted[at]! / carMassKg])
    .sort((a, b) => a - b);
  // Past the outermost bends every push is spent or nothing, so the gap runs one for one with the speed.
  let speed = bends.at(-1)! - gap(bends.at(-1)!);
  for (let at = 0; at < bends.length; at++) {
    const upper = bends[at]!;
    const above = gap(upper);
    if (above >= 0) {
      if (at === 0) {
        speed = upper - above;
      } else {
        const lower = bends[at - 1]!;
        const below = gap(lower);
        speed = lower - (below * (upper - lower)) / (above - below);
      }
      break;
    }
  }
  return { impulses: pushesAt(speed), speed, free };
};

/** A wheel alone, as the band of one it is. */
const bandOf = ({ rate, inertia, radiusMetres }: WheelSpin): BandSpin => ({
  speed: rate * radiusMetres,
  massKg: inertia / (radiusMetres * radiusMetres),
});

const forcesOf = ({ drive, held: hold }: WheelTorques, { radiusMetres }: WheelSpin): BandForces => ({
  drive: drive / radiusMetres,
  held: hold / radiusMetres,
});

/** The rate a wheel turns at before its tyre pushes back; see `heldSpeed`. */
export const heldRate = (wheel: WheelSpin, applied: WheelTorques, timestepSeconds: number): number =>
  heldSpeed(bandOf(wheel), forcesOf(applied, wheel), timestepSeconds) / wheel.radiusMetres;

/** Steps one wheel, as the band of one it is; see `bandStep`. */
export const wheelStep = (
  wheel: WheelSpin,
  applied: WheelTorques,
  timestepSeconds: number,
  ground?: WheelGround,
): WheelStepped => {
  const { impulses, speed } = bandStep(
    bandOf(wheel),
    forcesOf(applied, wheel),
    timestepSeconds,
    ground ? [ground] : [],
  );
  return { impulse: impulses[0] ?? 0, rate: speed / wheel.radiusMetres };
};

/** The wheels of the same track as the wheel at `index` that are on the ground; none for a wheel of no track. */
const groundedTrackMates = (
  trackSides: readonly (number | undefined)[],
  index: number,
  grounded: (index: number) => boolean,
): number[] =>
  trackSides[index] === undefined
    ? []
    : trackSides.flatMap((side, other) => (side === trackSides[index] && grounded(other) ? [other] : []));

/** Whether the ground holds a wheel, directly or through the belt of its track: the belt is on the ground if any of its wheels is. */
export const beltHeld = (
  trackSides: readonly (number | undefined)[],
  index: number,
  grounded: (index: number) => boolean,
): boolean => grounded(index) || groundedTrackMates(trackSides, index, grounded).length > 0;
