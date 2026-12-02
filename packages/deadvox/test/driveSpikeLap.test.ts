import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { CONTACT_MODEL_NAMES, CONTACT_MODELS, type ContactModelName } from '../src/debug/driveSpike/contactModels.ts';
import type { DriveInput } from '../src/debug/driveSpike/driveInput.ts';
import { finishOf, LAP_LIFT_METRES, type Lap, lapJson, parseLap } from '../src/debug/driveSpike/lap.ts';
import { SpikeWorld } from '../src/debug/driveSpike/spikeWorld.ts';
import { DEFAULT_RAMP_RUN_CELLS } from '../src/debug/driveSpike/terrainSurfaces.ts';
import { api, FLAT, type ParkedCar, sourceOf, wheeledCars } from './driveSpikeSupport.ts';

const STEPS = 240;
const MOVED_METRES = 1;

/** Input that changes every step, so a replay fed even one step out of line ends elsewhere. */
const varied = (index: number): DriveInput => ({
  throttle: index % 90 < 60 ? 1 : 0.37,
  brake: index % 90 >= 80 ? 0.5 : 0,
  steer: 0.3 * Math.sin(index / 17),
  handbrake: false,
  reverse: false,
});

/** Drives `steps` from `start` in a fresh world, as recording and replaying a lap both do. */
const drive = ({ model, placement }: ParkedCar, contact: ContactModelName, steps: readonly DriveInput[]) => {
  const spike = new SpikeWorld({ api, source: sourceOf(FLAT), surface: 'voxels' });
  spike.addCar(model, placement, LAP_LIFT_METRES, CONTACT_MODELS[contact]);
  for (const input of steps) {
    spike.driveInput = input;
    spike.step();
  }
  const pose = spike.carPose()!;
  spike.dispose();
  return pose;
};

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

describe('drive spike lap', () => {
  it.each(CONTACT_MODEL_NAMES)(
    'replays a lap read back from its JSON onto the recorded pose bit for bit, %s',
    (contact) => {
      const [car] = wheeledCars(1);
      const steps = Array.from({ length: STEPS }, (_, index) => varied(index));
      const recorded = drive(car!, contact, steps);
      const lap: Lap = {
        car: car!.blueprint,
        start: car!.placement,
        steps,
        recorded: {
          model: contact,
          surface: 'voxels',
          rampRunCells: DEFAULT_RAMP_RUN_CELLS,
          finish: finishOf(recorded),
        },
      };
      const loaded = parseLap(lapJson(lap));
      const replayed = drive(car!, contact, loaded.steps);

      const [x, , z] = car!.placement.position;
      expect(Math.hypot(recorded.position.x - x, recorded.position.z - z)).toBeGreaterThan(MOVED_METRES);
      expect(finishOf(replayed)).toBe(loaded.recorded.finish);
    },
  );

  it('refuses a lap whose step holds a value of the wrong kind', () => {
    const [car] = wheeledCars(1);
    const lap: Lap = {
      car: car!.blueprint,
      start: car!.placement,
      steps: [varied(0)],
      recorded: { model: 'arcade', surface: 'voxels', rampRunCells: DEFAULT_RAMP_RUN_CELLS, finish: '0' },
    };
    const text = lapJson(lap).replace('[1,0,0,0,0]', '[1,0,0,"on",0]');

    expect(() => parseLap(text)).toThrow();
  });
});
