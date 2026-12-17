import { readFileSync } from 'node:fs';
import type { DriveInput } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { CONTACT_MODEL_NAMES, CONTACT_MODELS, type ContactModelName } from '../src/debug/driveSpike/contactModels.ts';
import { IDLE_INPUT } from '../src/debug/driveSpike/driveInput.ts';
import { finishOf, LAP_LIFT_METRES, type Lap, lapJson, parseLap } from '../src/debug/driveSpike/lap.ts';
import { SpikeWorld, STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';
import { api, FLAT, handShiftedCars, type ParkedCar, sourceOf } from './driveSpikeSupport.ts';

/** Steps on the brake while the car comes down: wheels in the air would spin up freely and never slip the clutch. */
const LANDING_STEPS = 60;
/** Steps past the box's and the engine's own times, so the stall and the start do not hang on one step. */
const SPARE_STEPS = 30;
/** Steps driven in first gear once the engine runs again: enough for the car to have moved. */
const AWAY_STEPS = 240;
const MOVED_METRES = 1;

const stepsIn = (seconds: number): number => Math.ceil(seconds / STEP_SECONDS);

/**
 * A lap on `car`'s own hand-shifted box: down onto the ground, top gear from a standstill until the clutch has slipped the engine dead, the
 * starter until it runs, then away in first. The pedals and the wheel change every step, so a replay fed even one step
 * out of line ends elsewhere.
 */
const stallRestartLap = ({ model, blueprint }: ParkedCar): DriveInput[] => {
  const { gearbox, engine } = model.drive!;
  if (gearbox.shift !== 'manual') {
    throw new Error(`${blueprint} does not shift by hand`);
  }
  const stalledBy = LANDING_STEPS + stepsIn(gearbox.shiftSimSeconds + gearbox.slipSimSeconds) + SPARE_STEPS;
  const startedBy = stalledBy + stepsIn(engine.startSimSeconds) + SPARE_STEPS;
  const shifts = new Map([
    [LANDING_STEPS, gearbox.ratios.length],
    [startedBy, 1],
  ]);
  return Array.from({ length: startedBy + AWAY_STEPS }, (_, index) => {
    const shift = shifts.get(index);
    const landing = index < LANDING_STEPS;
    const pedal = index % 90 < 60 ? 1 : 0.37;
    return {
      throttle: landing ? 0 : pedal,
      brake: landing || index % 90 >= 80 ? 0.5 : 0,
      steer: 0.3 * Math.sin(index / 17),
      handbrake: false,
      ...(shift === undefined ? {} : { shift }),
      // A change of range is one step's ask, so the lap must keep it; whether the car has a range to take is its build's.
      ...(index === startedBy ? { changeRange: true } : {}),
      starter: index >= stalledBy && index < startedBy,
    };
  });
};

/** Drives `steps` from `start` in a fresh world with the driver shifting, as recording and replaying a lap both do. */
const drive = ({ model, placement }: ParkedCar, contact: ContactModelName, steps: readonly DriveInput[]) => {
  const spike = new SpikeWorld({ api, source: sourceOf(FLAT), surface: 'voxels', handShifted: true });
  spike.addCar(model, placement, LAP_LIFT_METRES, CONTACT_MODELS[contact]);
  let stalled = false;
  for (const input of steps) {
    spike.driveInput = input;
    spike.step();
    stalled ||= spike.driveReading()?.stalled ?? false;
  }
  const pose = spike.carPose()!;
  spike.dispose();
  return { pose, stalled };
};

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

describe('drive spike lap', () => {
  it.each(CONTACT_MODEL_NAMES)(
    'replays a hand-shifted lap through a stall, read back from its JSON, onto the recorded pose bit for bit, %s',
    (contact) => {
      const [car] = handShiftedCars();
      const steps = stallRestartLap(car!);
      const recorded = drive(car!, contact, steps);
      const lap: Lap = {
        car: car!.blueprint,
        start: car!.placement,
        steps,
        recorded: { model: contact, surface: 'voxels', finish: finishOf(recorded.pose) },
      };
      const loaded = parseLap(lapJson(lap));
      const replayed = drive(car!, contact, loaded.steps);

      expect(loaded.steps).toEqual(steps);

      // The jointed model drives no powertrain, so it has no engine to stall.
      expect(recorded.stalled).toBe(contact !== 'jointed');
      const [x, , z] = car!.placement.position;
      expect(Math.hypot(recorded.pose.position.x - x, recorded.pose.position.z - z)).toBeGreaterThan(MOVED_METRES);
      expect(finishOf(replayed.pose)).toBe(loaded.recorded.finish);
    },
  );

  it('refuses a lap whose step holds a value of the wrong kind', () => {
    const [car] = handShiftedCars();
    const lap: Lap = {
      car: car!.blueprint,
      start: car!.placement,
      steps: [IDLE_INPUT],
      recorded: { model: 'arcade', surface: 'voxels', finish: '0' },
    };
    const kept = JSON.parse(lapJson(lap));
    const handbrakeAsText = { ...kept, steps: kept.steps.map((row: unknown[]) => row.with(3, 'on')) };

    expect(parseLap(JSON.stringify(kept)).steps).toEqual(lap.steps);
    expect(() => parseLap(JSON.stringify(handbrakeAsText))).toThrow();
  });
});
