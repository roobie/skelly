/**
 * What a tyre pushes the car with, from how it slips on the ground: along the way it rolls by how much faster or slower
 * its surface runs than the ground, and across it by the angle it points away from where it travels. The part's own
 * grip (`vehicle.tyre`) says how fast the force grows with slip and where it stops. A contact model measures the motion
 * at each wheel and applies the force; this is free of Rapier and uses only exactly rounded arithmetic
 * (`packages/deadvox/docs/decisions/0008-deterministic-world.md`, "Decision").
 */
import type { VehicleTyre } from './schema.ts';

/**
 * The speed a slip is measured against at least, in metres a second. Slip is a ratio of speeds, so at a standstill it
 * is a ratio of nothing: a car crawling or parked would read as sliding at the first sideways nudge.
 */
export const SLIP_SPEED_FLOOR = 1;

/** How the ground moves under a tyre's contact, in the tyre's own directions. */
export interface TyreMotion {
  /** The car's speed at the contact along the way the tyre rolls, in metres a second. */
  readonly along: number;
  /** The car's speed at the contact across the tyre, along its axle. */
  readonly across: number;
  /** How fast the tyre's surface runs along the way it rolls: the wheel's turn times its rolling radius. */
  readonly surface: number;
}

/** What the ground pushes the car with at one contact, in newtons, along the way the tyre rolls and along its axle. */
export interface TyreForce {
  readonly along: number;
  readonly across: number;
}

/**
 * A tyre's slip along and across, each as a share of the slip its grip peaks at in that direction, and the two
 * together: below 1 the tyre grips, and past it the tyre slides.
 */
const slipOf = ({ longitudinal, lateral }: VehicleTyre, motion: TyreMotion) => {
  const rolling = Math.max(Math.abs(motion.along), Math.abs(motion.surface), SLIP_SPEED_FLOOR);
  const travelling = Math.max(Math.abs(motion.along), SLIP_SPEED_FLOOR);
  const along = (motion.surface - motion.along) / rolling / longitudinal.peakSlip;
  const across = -motion.across / travelling / lateral.peakSlip;
  // Not `Math.hypot`, which engines round differently; a square root of a sum is exact arithmetic in every engine.
  return { along, across, combined: Math.sqrt(along * along + across * across) };
};

/**
 * The force at a contact carrying `loadNewtons`. Each direction's force follows its slip up to its peak, and the two
 * together stay within the ellipse of the two frictions, so a tyre that is sliding sideways has less to push along with.
 * A tyre whose surface runs faster than the ground pushes the car forward; one sliding across the ground is pushed back
 * against its slide.
 */
export const tyreForce = (tyre: VehicleTyre, loadNewtons: number, motion: TyreMotion): TyreForce => {
  const slip = slipOf(tyre, motion);
  const share = slip.combined > 1 ? 1 / slip.combined : 1;
  return {
    along: slip.along * share * tyre.longitudinal.friction * loadNewtons,
    across: slip.across * share * tyre.lateral.friction * loadNewtons,
  };
};

/**
 * How far a tyre slips, as a share of the slip its grip peaks at: 0 rolling freely to 1, where it has no more grip to
 * give and slides. A tyre is heard by it, so its sound follows the slip its force does.
 */
export const tyreSlip = (tyre: VehicleTyre, motion: TyreMotion): number => Math.min(slipOf(tyre, motion).combined, 1);
