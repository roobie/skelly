// The raycast model's tipping held to what the parts of the test's own build say (`stanceOf`): it keeps its uphill
// side down on a side slope well short of its stance and is on its side just past it, and a turn well inside its
// stance keeps every wheel on voxel ground. See `docs/vehicle-feasibility.md`, "Rollover probe".
import { readFileSync } from 'node:fs';
import { Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import type { CarModel } from '../src/debug/driveSpike/carModel.ts';
import { CONTACT_MODELS } from '../src/debug/driveSpike/contactModels.ts';
import { HAND_SHIFTED_CAR } from '../src/debug/driveSpike/contactReplay.ts';
import { IDLE_INPUT } from '../src/debug/driveSpike/driveInput.ts';
import { LAP_LIFT_METRES } from '../src/debug/driveSpike/lap.ts';
import { SpikeWorld, STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';
import { GRAVITY } from '../src/debug/driveSpike/vehicleFrame.ts';
import { rightOf } from './driveSpikeRide.ts';
import { onTiltTable, STANDS_UP_TO, stanceOfCar, TIPS_BY } from './driveSpikeRollover.ts';
import { api, cruise, FLAT, GROUND_BLOCK, sourceOf } from './driveSpikeSupport.ts';
import type { ProbedCar } from './driveSpikeTraction.ts';
import { scale } from './snapshotTestSupport.ts';

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

/** The stance the test's build is raised to: a top-heavy one, so it tips before a road tyre would let it slide. */
const STABILITY = 0.8;

/** The test's own build with its centre of mass raised until its stance tips it sideways at `STABILITY`. */
const TOP_HEAVY: CarModel = (() => {
  const { heightMetres, sideways } = stanceOfCar({ model: HAND_SHIFTED_CAR });
  const [x, y, z] = HAND_SHIFTED_CAR.centreOfMass;
  const raised = y - heightMetres + (heightMetres * sideways) / STABILITY;
  return { ...HAND_SHIFTED_CAR, centreOfMass: [x, raised, z] };
})();

const CAR: ProbedCar = {
  blueprint: 'the top-heavy test car',
  model: TOP_HEAVY,
  placement: { position: [0, (GROUND_BLOCK + 1) * scale.blockSize, 0], yaw: 0 },
  liftMetres: LAP_LIFT_METRES,
};

describe('the raycast model on the tilt table', () => {
  for (const side of ['left', 'right'] as const) {
    it(`keeps its uphill side down short of its stance, with its ${side} side downhill`, () => {
      expect(onTiltTable(CAR, 'raycast', STANDS_UP_TO, side)).toBe('stands');
    });

    it(`is on its side just past its stance, with its ${side} side downhill`, () => {
      expect(onTiltTable(CAR, 'raycast', TIPS_BY, side)).toBe('tips');
    });
  }
});

/** A turn's lateral acceleration, as a share of the stance, that leaves every wheel well loaded. */
const GENTLE_TURN = 0.3;
/** A steer tight enough to reach a gentle turn at a walking pace, on the flat ground's voxel seams at a slant. */
const STEER = 0.4;
/** The speed the turn starts at, and how fast it gathers, in metres a second each second: slow, so the turn is steady. */
const START_SPEED = 3;
const SPEED_RAMP = 0.3;
const TURN_SECONDS = 20;
/** Long enough for the build to come down and take up the turn before it is read. */
const SETTLE_SECONDS = 2;
/** The lateral acceleration is read as the change in velocity over this many steps, so one step's knock is not a turn. */
const LATERAL_WINDOW_STEPS = Math.ceil(0.25 / STEP_SECONDS);

it('keeps every raycast wheel on voxel ground through a turn well inside its stance', () => {
  const spike = new SpikeWorld({ api, source: sourceOf(FLAT), surface: 'voxels' });
  spike.addCar(TOP_HEAVY, CAR.placement, CAR.liftMetres, CONTACT_MODELS.raycast);
  const gentle = GENTLE_TURN * STABILITY * GRAVITY;
  const velocities: Vector3[] = [];
  let lateral = 0;
  let liftedAt: number | undefined;
  for (let tick = 0; tick < TURN_SECONDS / STEP_SECONDS && lateral < gentle && liftedAt === undefined; tick++) {
    const target = START_SPEED + SPEED_RAMP * tick * STEP_SECONDS;
    spike.driveInput = { ...IDLE_INPUT, steer: STEER, ...cruise(spike.carPose()!.speed, target) };
    spike.step();
    const pose = spike.carPose()!;
    velocities.push(new Vector3(pose.velocity.x, pose.velocity.y, pose.velocity.z));
    const then = velocities.at(-1 - LATERAL_WINDOW_STEPS);
    if (tick < SETTLE_SECONDS / STEP_SECONDS || !then) {
      continue;
    }
    const change = velocities.at(-1)!.clone().sub(then);
    lateral = Math.abs(change.dot(rightOf(pose))) / (LATERAL_WINDOW_STEPS * STEP_SECONDS);
    if (spike.wheelPoses().some(({ inContact }) => !inContact)) {
      liftedAt = lateral;
    }
  }
  spike.dispose();
  expect(liftedAt, 'the lateral acceleration a wheel left the ground at').toBeUndefined();
  expect(lateral, 'the turn reached a gentle lateral acceleration').toBeGreaterThanOrEqual(gentle);
});
