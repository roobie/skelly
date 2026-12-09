import { type Stance, stanceOf, standingAtRest } from '@skelly/engine/vehicles';
import type { CarModel } from '../src/debug/driveSpike/carModel.ts';
import { CONTACT_MODELS, type ContactModelName } from '../src/debug/driveSpike/contactModels.ts';
import { IDLE_INPUT } from '../src/debug/driveSpike/driveInput.ts';
import { SpikeWorld, STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';
import { upOf } from './driveSpikeRide.ts';
import { api, FLAT, sourceOf } from './driveSpikeSupport.ts';
import type { ProbedCar } from './driveSpikeTraction.ts';

/**
 * The tilt table: a build parked broadside on a side slope, against the slope its parts say tips it (`stanceOf`). See
 * `docs/vehicle-feasibility.md`, "Rollover probe".
 */

/** The stance a build's parts give it. */
export const stanceOfCar = ({ model }: Pick<ProbedCar, 'model'>): Stance => stanceOf(model.wheels, model.centreOfMass);

/**
 * The share of its stance's side slope a build must stand on with its uphill side down. A real build's springs and tyres
 * let it lean out before it tips, so a tilt table lifts its uphill wheels 8 to 18 per cent short of its static
 * stability factor; this leaves room for springs softer than a road car's.
 */
export const STANDS_UP_TO = 0.75;
/**
 * The share past which it must be on its side. A rigid build tips at its stance, but one balanced only just past it
 * falls slowly, so the table leans it a little further for it to be down within the hold.
 */
export const TIPS_BY = 1.1;

/**
 * Grip a tilt table's stop gives: the bench raises each tyre's friction to it, so the build tips rather than slides,
 * as a table's stop keeps it from sliding.
 */
const STOPPED_FRICTION = 3;

/** How long the build settles on the level before the table tilts. */
const SETTLE_SECONDS = 1;
/** How long the table takes to tilt to its slope: slowly, as a tilt table does, so the springs follow the lean. */
const TILT_SECONDS = 4;
/** How long the build then stands on the slope. */
const HOLD_SECONDS = 2;
/** How long a wheel must stay off the ground to count as lifted, so a settling bounce does not. */
const HELD_SECONDS = 0.5;
/** A build that has rolled this far over lies on its side: its up axis is within 30 degrees of level. */
const ON_ITS_SIDE = 0.5;

export type TiltOutcome = 'stands' | 'lifts' | 'tips';

const stopped = (model: CarModel): CarModel => ({
  ...model,
  wheels: model.wheels.map((wheel) => ({
    ...wheel,
    tyre: {
      longitudinal: { ...wheel.tyre.longitudinal, friction: STOPPED_FRICTION },
      lateral: { ...wheel.tyre.lateral, friction: STOPPED_FRICTION },
    },
  })),
});

/**
 * What a build does parked on its brake broadside across a slope `share` of the one its stance tips it at with its `side`
 * downhill (`Stance.leftDown`, `Stance.rightDown`), since a centre of mass off the middle tips it sooner one way: it stands with
 * its uphill side on the ground, lifts that whole side off and holds it there, or rolls onto its side. A tilt table
 * reads the lift of the whole uphill side, since one wheel can leave the ground early where one axle resists roll more
 * than its share; only the wheels the build stands on at rest count (`standingAtRest`), so a track's hanging idler does
 * not.
 */
export const onTiltTable = (
  car: ProbedCar,
  contact: ContactModelName,
  share: number,
  side: 'left' | 'right',
): TiltOutcome => {
  const stance = stanceOfCar(car);
  const slope = share * (side === 'left' ? stance.leftDown : stance.rightDown);
  // The bench leans gravity towards -z, so a build yawed a positive quarter turn faces +x with its left downhill.
  const spike = new SpikeWorld({ api, source: sourceOf(FLAT), surface: 'ramps' });
  const yaw = side === 'left' ? Math.PI / 2 : -Math.PI / 2;
  spike.addCar(stopped(car.model), { ...car.placement, yaw }, car.liftMetres, CONTACT_MODELS[contact]);
  spike.driveInput = { ...IDLE_INPUT, brake: 1 };
  const held = Math.round(HELD_SECONDS / STEP_SECONDS);
  const standing = standingAtRest(car.model.wheels);
  // The vehicle frame's +x is its left, so the uphill side is the one away from `side`.
  const uphill = car.model.wheels.flatMap(({ axle }, index) =>
    standing[index] && (side === 'left' ? axle[0] < 0 : axle[0] > 0) ? [index] : [],
  );
  if (uphill.length === 0) {
    throw new Error('the build stands on no wheel on its uphill side');
  }
  let lifted = 0;
  let outcome: TiltOutcome = 'stands';
  const [settle, tilt] = [SETTLE_SECONDS, TILT_SECONDS].map((seconds) => Math.round(seconds / STEP_SECONDS));
  const end = settle! + tilt! + Math.round(HOLD_SECONDS / STEP_SECONDS);
  for (let tick = 0; tick < end && outcome !== 'tips'; tick++) {
    spike.lean(slope * Math.min(1, Math.max(0, tick - settle!) / tilt!));
    spike.step();
    const wheels = spike.wheelPoses();
    lifted = uphill.every((index) => !wheels[index]!.inContact) ? lifted + 1 : 0;
    if (upOf(spike.carPose()!).y < ON_ITS_SIDE) {
      outcome = 'tips';
    } else if (lifted >= held) {
      outcome = 'lifts';
    }
  }
  spike.dispose();
  return outcome;
};
