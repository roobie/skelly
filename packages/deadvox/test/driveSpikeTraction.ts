import { type GearTraction, peakRevsOf, tractionOf } from '@skelly/engine/vehicles';
import type { CarModel, ParkedPlacement } from '../src/debug/driveSpike/carModel.ts';
import { CONTACT_MODELS } from '../src/debug/driveSpike/contactModels.ts';
import { type DriveInput, IDLE_INPUT } from '../src/debug/driveSpike/driveInput.ts';
import { TRACTION_WORLD } from '../src/debug/driveSpike/driveline.ts';
import { SpikeWorld, STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';
import { api, FLAT, settleInLow, sourceOf } from './driveSpikeSupport.ts';

/**
 * The traction probe: a build's drive in one range and gear on the bench, against what its parts say it should do
 * (`tractionOf`). See `docs/vehicle-feasibility.md`, "Traction probe".
 */

/** The contact models that drive a build through its powertrain; the jointed one chases a speed instead. */
export const POWERTRAIN_MODELS = ['raycast', 'arcade'] as const;
export type PowertrainModel = (typeof POWERTRAIN_MODELS)[number];

/** A build to probe: what the bench calls it, its model, where it stands, and how high above the ground it is set down. */
export interface ProbedCar {
  readonly blueprint: string;
  readonly model: CarModel;
  readonly placement: ParkedPlacement;
  readonly liftMetres: number;
}

/** The prediction for every range and gear of a build that drives its wheels. */
export const predictionOf = ({ model }: Pick<ProbedCar, 'model'>): GearTraction[] =>
  model.drive ? tractionOf({ ...model, drive: model.drive }, TRACTION_WORLD) : [];

/**
 * How far a measured launch may stray from the predicted one, as a share of it. The prediction leaves out only what the
 * parts do not state: the tyre's slip below its peak, the suspension's pitch and the drag of the first metre.
 */
export const LAUNCH_BAND = 0.1;
/** How far the probe's grades stand below and above the predicted gradeability, as a share of it. */
const GRADE_BAND = 0.15;
/**
 * And by this much more rise over run, whatever the gradeability: pulling away costs a build a fixed share of speed
 * as its tyres take up the slack and it rolls back a little, which matters most where the clutch leaves little margin.
 */
const GRADE_SLACK = 0.03;

/** How near its tyres' grip, as a share of it, a gear's pull on the level leaves which of them spins to chance. */
const GRIP_EDGE = 0.1;

/**
 * Whether a gear's pull on the level is within `GRIP_EDGE` of what its tyres hold. Which of its driven tyres spin
 * is then settled by what the prediction leaves out, such as the drive's torque leaning the body onto one of them, so
 * wheelspin may bring a manual box's shaft to idle speed in time or leave its clutch slipping until the engine stalls.
 */
const atEdgeOfGrip = ({ pullNewtons, gripNewtons }: GearTraction): boolean =>
  Math.abs(pullNewtons / gripNewtons - 1) < GRIP_EDGE;

/** How far from a predicted grade the probe's grades stand. */
const marginOf = (grade: number): number => grade * GRADE_BAND + GRADE_SLACK;

/**
 * The grades the probe holds a gear to: one it must climb, and one it must not. It holds none it must climb where the
 * prediction says it climbs none, or where the tyres bind the climb in a gear at the edge of its grip. A gear the
 * clutch binds may stall on a band of grades past its gradeability and pull away again up steeper ones, on which its
 * tyres spin, so where the prediction pulls it away up the grade just past its gradeability, the one it must not
 * climb lies past the steepest it keeps climbing.
 */
export const gradesAround = (traction: GearTraction): { readonly climbed?: number; readonly failed: number } => {
  const { gradeability, gradeLimit, holdGrade, pullsAwayUp } = traction;
  const margin = marginOf(gradeability);
  const unsettled = gradeLimit === 'grip' && atEdgeOfGrip(traction);
  const past = gradeability + margin;
  return {
    ...(gradeability > 0 && !unsettled ? { climbed: Math.max(0, gradeability - margin) } : {}),
    failed: pullsAwayUp(past) ? holdGrade + marginOf(holdGrade) : past,
  };
};

/** Long enough on the brake for the build to come down. */
const SETTLE_SECONDS = 1;
/** The tyres take a few steps to build their slip and the body to pitch back, so the launch is read from after them. */
const LAUNCH_FROM_SECONDS = 0.1;
const LAUNCH_FOR_SECONDS = 0.8;
/**
 * The share of a gear's redline speed the launch is read up to: a short gear runs out of revs within the span, and
 * drag grows with speed while the prediction leaves it out.
 */
const LAUNCH_UP_TO_REDLINE = 0.5;
/** How far a build must get up a grade, and the time it has, for the probe to count the grade climbed. */
const CLIMB_METRES = 1;
const CLIMB_SECONDS = 6;

/**
 * The build in `gear` of `range`, its driver shifting, on level ground or one leaned to `grade`, after its first step
 * from the brake at full throttle. A model may hold a braked build still without driving it, so the gear is read from
 * that step. An automatic box picks its own gear on that step, and a build whose first gear flares its wheels to the
 * redline within it may already be in second, so only its range is held to the ask. The build is put in gear on the
 * level and the bench leans to `grade` as the brake lets go, so it pulls away from rest whatever its brakes hold.
 */
const pullingAway = (
  car: ProbedCar,
  contact: PowertrainModel,
  { range, gear }: Pick<GearTraction, 'range' | 'gear'>,
  grade = 0,
): SpikeWorld => {
  const spike = new SpikeWorld({ api, source: sourceOf(FLAT), surface: 'ramps', handShifted: true });
  spike.addCar(car.model, { ...car.placement, yaw: 0 }, car.liftMetres, CONTACT_MODELS[contact]);
  const braked: DriveInput = { ...IDLE_INPUT, brake: 1 };
  // The car comes down first: a wheel still in the air spins as at speed, and a box refuses a gear it would overrev.
  spike.driveInput = braked;
  for (let tick = 0; tick < SETTLE_SECONDS / STEP_SECONDS; tick++) {
    spike.step();
  }
  if (range === 'low') {
    settleInLow(spike);
  }
  // A manual box leaves the drive open for its shift, so the launch waits on the brake until the shift is done.
  const { gearbox } = car.model.drive!;
  const shiftSeconds = gearbox.shift === 'manual' ? gearbox.shiftSimSeconds : 0;
  for (let tick = 0; tick <= Math.ceil(shiftSeconds / STEP_SECONDS); tick++) {
    spike.driveInput = tick === 0 ? { ...braked, shift: gear } : braked;
    spike.step();
  }
  spike.lean(grade);
  spike.driveInput = { ...IDLE_INPUT, throttle: 1 };
  spike.step();
  const { gear: geared, range: ranged = 'high' } = spike.driveReading() ?? {};
  if ((gearbox.shift === 'manual' && geared !== gear) || ranged !== range) {
    throw new Error(`the bench could not put ${car.blueprint} in gear ${gear} of its ${range} range`);
  }
  return spike;
};

/**
 * The acceleration from rest on the level, in metres a second squared, at full throttle in one range and gear, or none
 * when the engine left its peak torque before the probe could read it.
 *
 * A launch the tyres bind is read over the whole span: the tyres should hold the build to their grip whatever the
 * engine's revs do once wheelspin has closed the clutch. One the engine binds is predicted at its peak torque, which a
 * manual box's slipping clutch holds it at until the driven wheels turn it there, so it is read only while that clutch
 * slips. An automatic box picks its own gears, so it is read throughout. Every launch is read only up to a
 * share of the redline speed of the gear it pulled away in (`LAUNCH_UP_TO_REDLINE`).
 */
export const launchOf = (car: ProbedCar, contact: PowertrainModel, traction: GearTraction): number | undefined =>
  readLaunch(car, contact, traction).acceleration;

/** A launch as `launchOf` reads it, and whether the engine was at its redline on any step it read. */
export const readLaunch = (
  car: ProbedCar,
  contact: PowertrainModel,
  traction: GearTraction,
): { readonly acceleration: number | undefined; readonly redlined: boolean } => {
  const spike = pullingAway(car, contact, traction);
  const { engine } = car.model.drive!;
  const peakRevs = peakRevsOf(engine);
  const speedOf = () => spike.carPose()!.velocity.z;
  const [from, until] = [LAUNCH_FROM_SECONDS / STEP_SECONDS, (LAUNCH_FROM_SECONDS + LAUNCH_FOR_SECONDS) / STEP_SECONDS];
  const manual = car.model.drive!.gearbox.shift === 'manual';
  /** Whether the drive is still as the prediction has it pulling away. */
  const asPredicted = (): boolean => {
    if (!manual) {
      return true;
    }
    const reading = spike.driveReading();
    return reading?.gear === traction.gear && (traction.launchLimit === 'grip' || reading.revs === peakRevs);
  };
  let start: { tick: number; speed: number } | undefined;
  let end: { tick: number; speed: number } | undefined;
  let redlined = false;
  for (let tick = 2; tick <= until; tick++) {
    spike.step();
    if (tick < from) {
      continue;
    }
    if (speedOf() > traction.redlineSpeed * LAUNCH_UP_TO_REDLINE || !asPredicted()) {
      break;
    }
    start ??= { tick, speed: speedOf() };
    end = { tick, speed: speedOf() };
    redlined ||= spike.driveReading()?.revs === engine.redlineRevs;
  }
  spike.dispose();
  return {
    acceleration:
      start && end && end.tick > start.tick
        ? (end.speed - start.speed) / ((end.tick - start.tick) * STEP_SECONDS)
        : undefined,
    redlined,
  };
};

/** Whether the build pulls away from rest up `grade` in one range and gear, and keeps climbing without stalling. */
export const climbs = (car: ProbedCar, contact: PowertrainModel, traction: GearTraction, grade: number): boolean => {
  const spike = pullingAway(car, contact, traction, grade);
  const start = spike.carPose()!.position.z;
  let stalled = false;
  for (let tick = 0; tick < CLIMB_SECONDS / STEP_SECONDS; tick++) {
    spike.step();
    stalled ||= spike.driveReading()?.stalled ?? false;
  }
  const { position, velocity } = spike.carPose()!;
  spike.dispose();
  return !stalled && position.z - start >= CLIMB_METRES && velocity.z > 0;
};
