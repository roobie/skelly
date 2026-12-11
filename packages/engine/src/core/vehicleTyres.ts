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
const SLIP_SPEED_FLOOR = 1;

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

/**
 * A tyre whose rim and ground all move slower than this, in metres a second, is standing. It is a switch between two
 * ways of reading one tyre, not a property of it: below the speed slip is measured against (`SLIP_SPEED_FLOOR`) the
 * slip law alone makes force only while the tyre slides, so a standing tyre also keeps the strain it has gathered;
 * one that moves faster than a parked body rocks on its springs is rolling or sliding off, and lets it go.
 */
const STANDING_SPEED = 0.25;

/** How far a standing tyre's contact has slipped over the ground since it came to stand, in metres along and across. */
export interface TyreCreep {
  readonly along: number;
  readonly across: number;
}

export const NO_CREEP: TyreCreep = { along: 0, across: 0 };

/**
 * A tyre's creep after a step that moved it as `motion` says. Its force follows how fast it slips, so on that alone a
 * tyre holds a slope only while it slides down it, and a parked build crawls downhill for as long as it stands there. A
 * standing tyre really holds by how far its tread is strained, so the slip it has gathered is kept and won back
 * (`creepRecovery`) as a tread of its relaxation length springs back. A tyre that rolls freely slips by nothing along
 * itself and gathers none there. The creep is held within what brings the tyre to its peak slip on its own, since past
 * that the tyre slides and has nothing more to strain against; a tyre that moves off drops it.
 */
export const tyreCreep = (
  { longitudinal, lateral }: VehicleTyre,
  creep: TyreCreep,
  motion: TyreMotion,
  timestepSeconds: number,
): TyreCreep => {
  if (Math.max(Math.abs(motion.along), Math.abs(motion.across), Math.abs(motion.surface)) >= STANDING_SPEED) {
    return NO_CREEP;
  }
  const along = creep.along + (motion.along - motion.surface) * timestepSeconds;
  const across = creep.across + motion.across * timestepSeconds;
  const [alongShare, acrossShare] = [
    along / (longitudinal.peakSlip * longitudinal.relaxationMetres),
    across / (lateral.peakSlip * lateral.relaxationMetres),
  ];
  const strained = Math.sqrt(alongShare * alongShare + acrossShare * acrossShare);
  return strained > 1 ? { along: along / strained, across: across / strained } : { along, across };
};

/**
 * The speed along and across that a standing tyre answers on top of the ground's own, in metres a second, so its force
 * also pulls back the creep it has gathered. A tread strained by its relaxation length pushes as hard as one sliding at
 * the slip speed floor, which makes the tread a spring whose stiffness is the tyre's slip stiffness over its relaxation
 * length, as a real tyre's is.
 */
export const creepRecovery = (
  { longitudinal, lateral }: VehicleTyre,
  creep: TyreCreep,
): Pick<TyreMotion, 'along' | 'across'> => ({
  along: (SLIP_SPEED_FLOOR * creep.along) / longitudinal.relaxationMetres,
  across: (SLIP_SPEED_FLOOR * creep.across) / lateral.relaxationMetres,
});

/**
 * What a standing tyre's strained tread pushes with on its own, in newtons. A contact model that holds a tyre's push to
 * what stops the motion it answers lets this act on top of the stop: a spring's push does not wait for motion, so a
 * held tyre comes to rest where its tread's spring meets the pull on it, at any step.
 */
export const creepPush = (tyre: VehicleTyre, loadNewtons: number, creep: TyreCreep): TyreForce =>
  tyreForce(tyre, loadNewtons, { ...creepRecovery(tyre, creep), surface: 0 });
