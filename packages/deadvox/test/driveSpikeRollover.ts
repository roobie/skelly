import { type Stance, stanceOf } from '@skelly/engine/vehicles';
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
 * The share of its stance's side slope a build must stand on with every wheel down. A real build's springs and tyres
 * let it lean out before it tips, so a tilt table lifts its uphill wheels 8 to 18 per cent short of its static
 * stability factor; this leaves room for springs softer than a road car's.
 */
export const STANDS_UP_TO = 0.75;
/**
 * The share past which it must be on its side. A rigid build tips at its stance; a tyre's width carries its foot a
 * little outside the axle's end, which the stance leaves out.
 */
export const TIPS_BY = 1.1;

/**
 * Grip a tilt table's stop gives: the bench raises each tyre's friction to it, so the build tips rather than slides,
 * as a table's stop keeps it from sliding.
 */
const STOPPED_FRICTION = 3;

/** How long the build stands on the slope. */
const TILT_SECONDS = 4;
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
 * What a build does parked on its brake broadside across `slope`, rise over run, with its `side` downhill: it stands on
 * all its wheels, lifts some off the ground and holds them there, or rolls onto its side.
 */
export const onTiltTable = (
  car: ProbedCar,
  contact: ContactModelName,
  slope: number,
  side: 'left' | 'right',
): TiltOutcome => {
  // The bench leans gravity towards -z, so a build yawed a positive quarter turn faces +x with its left downhill.
  const spike = new SpikeWorld({ api, source: sourceOf(FLAT), surface: 'ramps', grade: slope });
  const yaw = side === 'left' ? Math.PI / 2 : -Math.PI / 2;
  spike.addCar(stopped(car.model), { ...car.placement, yaw }, car.liftMetres, CONTACT_MODELS[contact]);
  spike.driveInput = { ...IDLE_INPUT, brake: 1 };
  const held = Math.round(HELD_SECONDS / STEP_SECONDS);
  let lifted = 0;
  let outcome: TiltOutcome = 'stands';
  for (let tick = 0; tick < TILT_SECONDS / STEP_SECONDS && outcome !== 'tips'; tick++) {
    spike.step();
    lifted = spike.wheelPoses().some(({ inContact }) => !inContact) ? lifted + 1 : 0;
    if (upOf(spike.carPose()!).y < ON_ITS_SIDE) {
      outcome = 'tips';
    } else if (lifted >= held) {
      outcome = 'lifts';
    }
  }
  spike.dispose();
  return outcome;
};
