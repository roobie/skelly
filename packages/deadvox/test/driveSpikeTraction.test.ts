// The raycast model's drive held to what the parts of the test's own builds say it should do (`tractionOf`): a launch
// in a gear the tyres bind and one the engine binds, in a gear that pulls only just past its tyres and in one whose
// wheelspin reaches the redline, and the steepest grade in a gear the clutch binds and one the tyres bind. See
// `docs/vehicle-feasibility.md`, "Traction probe".
import { readFileSync } from 'node:fs';
import type { DriveRange, GearTraction, TractionLimit } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import type { CarModel } from '../src/debug/driveSpike/carModel.ts';
import { HAND_SHIFTED_CAR } from '../src/debug/driveSpike/contactReplay.ts';
import { LAP_LIFT_METRES } from '../src/debug/driveSpike/lap.ts';
import { GROUND_BLOCK } from './driveSpikeSupport.ts';
import {
  climbs,
  gradesAround,
  LAUNCH_BAND,
  launchOf,
  type ProbedCar,
  predictionOf,
  readLaunch,
} from './driveSpikeTraction.ts';
import { scale } from './snapshotTestSupport.ts';

/** The test's own build, shifted by hand: the tyres bind its first gear, and the engine and the clutch its third. */
const CAR: ProbedCar = {
  blueprint: 'the hand-shifted test car',
  model: HAND_SHIFTED_CAR,
  placement: { position: [0, (GROUND_BLOCK + 1) * scale.blockSize, 0], yaw: 0 },
  liftMetres: LAP_LIFT_METRES,
};

const PREDICTED = predictionOf(CAR);

/** The first gear the prediction says `limit` binds, by `of`; on a grade, one the probe holds to a grade it must climb. */
const boundBy = (of: 'launchLimit' | 'gradeLimit', limit: TractionLimit): GearTraction => {
  const gear = PREDICTED.find(
    (traction) => traction[of] === limit && (of === 'launchLimit' || gradesAround(traction).climbed !== undefined),
  );
  if (!gear) {
    throw new Error(`the test's build has no gear whose ${of} is ${limit}`);
  }
  return gear;
};

/**
 * How far past its tyres' grip the first gear pulls in a gear that pulls just past them. The spare torque then spins the
 * tyres up only slowly, so the wheels come to turn the engine at idle while its torque there no longer spins them.
 */
const JUST_PAST_GRIP = 1.1;
/**
 * And in a gear that pulls far past them, as the cargo trucks' low first does. The spare torque spins the wheels to
 * the redline while the build is still slow, so the redline must hold the wheels there and not drop the drive.
 */
const FAR_PAST_GRIP = 2;

/** The test's build with both its axles driven and coupled, and a low range. */
const COUPLED_ALL_WHEEL: CarModel = (() => {
  const drive = HAND_SHIFTED_CAR.drive!;
  const rear = drive.legs[0]!;
  const [frontLeg, rearLeg] = [0, 1];
  return {
    ...HAND_SHIFTED_CAR,
    wheels: HAND_SHIFTED_CAR.wheels.map((wheel) => ({ ...wheel, leg: wheel.leg === undefined ? frontLeg : rearLeg })),
    drive: {
      ...drive,
      lowRange: 2.5,
      legs: [
        { ...rear, fittingId: 'front-axle', share: 1 / 2 },
        { ...rear, share: 1 / 2 },
      ],
      couplings: [{ outputs: [[frontLeg], [rearLeg]] }],
    },
  };
})();

/** `car` with its gearbox scaled so its first gear in `range` pulls `past` times what its tyres hold in it. */
const pullingPastGrip = (car: ProbedCar, range: DriveRange, past: number): { car: ProbedCar; first: GearTraction } => {
  const isFirst = (traction: GearTraction) => traction.range === range && traction.gear === 1;
  const { pullNewtons, gripNewtons } = predictionOf(car).find(isFirst)!;
  const by = (past * gripNewtons) / pullNewtons;
  const { gearbox } = car.model.drive!;
  const model: CarModel = {
    ...car.model,
    drive: {
      ...car.model.drive!,
      gearbox: {
        ...gearbox,
        ratios: gearbox.ratios.map((ratio) => ratio * by),
        reverseRatio: gearbox.reverseRatio * by,
      },
    },
  };
  const scaled = { ...car, model };
  return { car: scaled, first: predictionOf(scaled).find(isFirst)! };
};

describe('the grades the traction probe holds a gear to', () => {
  it('holds a gear to fail no grade past a band it stalls on, up which its tyres pull it away again', () => {
    const clutchBound = boundBy('gradeLimit', 'clutch');
    const [gradeability, holdGrade, bandTop] = [0.2, 0.7, 0.22];
    // It stalls on a narrow band just past its gradeability, narrower than the probe's margin.
    const banded: GearTraction = {
      ...clutchBound,
      startGrade: gradeability,
      holdGrade,
      gradeability,
      pullsAwayUp: (rise) => rise <= gradeability || (rise >= bandTop && rise <= holdGrade),
    };
    expect(banded.pullsAwayUp(gradesAround(banded).failed)).toBe(false);
  });
});

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

describe('the raycast model against the drive its parts predict', () => {
  it.each(['grip', 'torque'] as const)('launches as hard as predicted in a gear %s binds', (limit) => {
    const gear = boundBy('launchLimit', limit);
    const measured = launchOf(CAR, 'raycast', gear);
    expect(measured).toBeDefined();
    expect(Math.abs(measured! / gear.launchAcceleration - 1)).toBeLessThan(LAUNCH_BAND);
  });

  it.each([
    ['rear-driven car in high range', CAR, 'high'],
    ['coupled all-wheel-driven car in low range', { ...CAR, model: COUPLED_ALL_WHEEL }, 'low'],
  ] as const)('launches as hard as its tyres hold in a gear that pulls just past them: the %s', (_, build, range) => {
    const { car, first } = pullingPastGrip(build, range, JUST_PAST_GRIP);
    expect(first.launchLimit).toBe('grip');
    const measured = launchOf(car, 'raycast', first);
    expect(measured).toBeDefined();
    expect(Math.abs(measured! / first.launchAcceleration - 1)).toBeLessThan(LAUNCH_BAND);
  });

  it('launches as hard as its tyres hold in a gear whose wheelspin reaches the redline', () => {
    const { car, first } = pullingPastGrip({ ...CAR, model: COUPLED_ALL_WHEEL }, 'low', FAR_PAST_GRIP);
    const { acceleration, redlined } = readLaunch(car, 'raycast', first);
    expect(redlined, 'the wheelspin reached the redline').toBe(true);
    expect(acceleration).toBeDefined();
    expect(Math.abs(acceleration! / first.launchAcceleration - 1)).toBeLessThan(LAUNCH_BAND);
  });

  it.each(['clutch', 'grip'] as const)('climbs as steep a grade as predicted in a gear %s binds', (limit) => {
    const gear = boundBy('gradeLimit', limit);
    const { climbed, failed } = gradesAround(gear);
    expect(climbed).toBeDefined();
    expect(climbs(CAR, 'raycast', gear, climbed!)).toBe(true);
    expect(climbs(CAR, 'raycast', gear, failed)).toBe(false);
  });
});
