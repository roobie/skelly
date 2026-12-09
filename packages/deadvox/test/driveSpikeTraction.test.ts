// The raycast model's drive held to what the parts of the test's own build say it should do (`tractionOf`): a launch
// in a gear the tyres bind and one the engine binds, and the steepest grade in a gear the clutch binds and one the tyres
// bind. See `docs/vehicle-feasibility.md`, "Traction probe".
import { readFileSync } from 'node:fs';
import type { GearTraction, TractionLimit } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { HAND_SHIFTED_CAR } from '../src/debug/driveSpike/contactReplay.ts';
import { LAP_LIFT_METRES } from '../src/debug/driveSpike/lap.ts';
import { GROUND_BLOCK } from './driveSpikeSupport.ts';
import { climbs, gradesAround, LAUNCH_BAND, launchOf, type ProbedCar, predictionOf } from './driveSpikeTraction.ts';
import { scale } from './snapshotTestSupport.ts';

/** The test's own build, shifted by hand: the tyres bind its first gear, and the engine and the clutch its third. */
const CAR: ProbedCar = {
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

  it.each(['clutch', 'grip'] as const)('climbs as steep a grade as predicted in a gear %s binds', (limit) => {
    const gear = boundBy('gradeLimit', limit);
    const { climbed, failed } = gradesAround(gear);
    expect(climbed).toBeDefined();
    expect(climbs(CAR, 'raycast', gear, climbed!)).toBe(true);
    expect(climbs(CAR, 'raycast', gear, failed)).toBe(false);
  });
});
