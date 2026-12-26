/**
 * At or below this speed, in m/s, the look is the driver's alone: no bound and no return to centre, so a stopped or
 * creeping driver can look anywhere.
 * @internal Exported for tests.
 */
export const FREE_LOOK_SPEED = 1;
/** The yaw either side of straight ahead that the bound narrows toward at high speed: a glance at a side mirror. */
const NARROWEST_YAW_RADIANS = (20 * Math.PI) / 180;
/**
 * The speed past `FREE_LOOK_SPEED`, in m/s, at which the range has closed half way from a full circle to the
 * narrowest, so town speeds still allow a look across a junction.
 */
const HALF_NARROWED_SPEED = 7;
/** How quickly a look outside the speed's range is drawn back to its edge, slow enough to read as the head turning. */
const BOUND_SECONDS = 0.3;
/**
 * How quickly a look steered near the centre settles into it, as the time to close most of the gap: slow enough to
 * read as the head drifting home, not a snap.
 */
const CENTRE_SECONDS = 0.5;
/**
 * A look steered back within this much mouse travel of the centre eases into it. The radius is a reach of the hand,
 * so it is counted in pointer travel and turned into an angle through the look sensitivity, keeping the same hand
 * movement whatever the sensitivity. It is small, so a glance held a little off centre is not pulled home.
 * @internal Exported for tests.
 */
export const CENTRE_PIXELS = 50;
/** An easing never arrives, so a centring look this close takes the exact centre. */
const CENTRED_RADIANS = 1e-3;
/** Pitch stops short of straight up or down, where yaw would stop meaning a direction. */
const PITCH_LIMIT_RADIANS = 1.4;

const clamp = (value: number, limit: number): number => Math.max(-limit, Math.min(limit, value));

/** `angle` in (−π, π], so a look turned past behind the driver comes round the other side. */
const wrapped = (angle: number): number => angle - 2 * Math.PI * Math.ceil((angle - Math.PI) / (2 * Math.PI));

const eased = (from: number, to: number, seconds: number, lagSeconds: number): number =>
  from + (to - from) * (1 - Math.exp(-seconds / lagSeconds));

/**
 * How far either side of straight ahead the look may turn at `speed` m/s: a full circle until `FREE_LOOK_SPEED`, then
 * narrowing as the car goes faster.
 * @internal Exported for tests.
 */
export const yawRangeAt = (speed: number): number =>
  speed <= FREE_LOOK_SPEED
    ? Math.PI
    : NARROWEST_YAW_RADIANS + (Math.PI - NARROWEST_YAW_RADIANS) / (1 + (speed - FREE_LOOK_SPEED) / HALF_NARROWED_SPEED);

/**
 * The driver's look relative to the car's heading, turned by the mouse. It stays where the player leaves it; only a
 * moving car moves it on its own, centring a look the player steered back near the centre and holding it inside a
 * range that narrows with speed, so the faster the car goes the less free the look.
 */
export class DriveLook {
  /** Positive turns left, as the game's look does. */
  yaw = 0;
  /** Positive looks up. */
  pitch = 0;
  private centring = false;
  private seat: string | undefined;
  private readonly radiansPerPixel: number;

  /** `radiansPerPixel` is the game's look sensitivity. */
  constructor(radiansPerPixel: number) {
    this.radiansPerPixel = radiansPerPixel;
  }

  private get offset(): number {
    return Math.hypot(this.yaw, this.pitch);
  }

  /** Turns by pointer movement in pixels; a turn that ends nearer the centre and inside its radius starts centring. */
  turn(movementX: number, movementY: number): void {
    const before = this.offset;
    this.yaw = wrapped(this.yaw - movementX * this.radiansPerPixel);
    this.pitch = clamp(this.pitch - movementY * this.radiansPerPixel, PITCH_LIMIT_RADIANS);
    const after = this.offset;
    if (after !== before) {
      this.centring = after < before && after < CENTRE_PIXELS * this.radiansPerPixel;
    }
  }

  /** Carries on from `other`: where it looks and whether it is centring, not the seat it follows. */
  takeFrom(other: DriveLook): void {
    this.yaw = other.yaw;
    this.pitch = other.pitch;
    this.centring = other.centring;
  }

  /** Lets a car moving at `speed` m/s act on the look over `seconds` of simulation time. */
  settle(speed: number, seconds: number): void {
    if (speed <= FREE_LOOK_SPEED || seconds <= 0) {
      return;
    }
    const range = yawRangeAt(speed);
    if (Math.abs(this.yaw) > range) {
      this.yaw = eased(this.yaw, Math.sign(this.yaw) * range, seconds, BOUND_SECONDS);
    }
    if (!this.centring) {
      return;
    }
    this.yaw = eased(this.yaw, 0, seconds, CENTRE_SECONDS);
    this.pitch = eased(this.pitch, 0, seconds, CENTRE_SECONDS);
    if (this.offset < CENTRED_RADIANS) {
      this.reset();
    }
  }

  /**
   * Follows the seat the head is in, undefined out of the car. A move to another seat looks straight ahead, as getting
   * in does: the look that picked the seat points at nothing in particular from it.
   */
  sitIn(seat: string | undefined): void {
    if (this.seat !== undefined && seat !== undefined && seat !== this.seat) {
      this.reset();
    }
    this.seat = seat;
  }

  /** Looks straight ahead. */
  reset(): void {
    this.yaw = 0;
    this.pitch = 0;
    this.centring = false;
  }
}
