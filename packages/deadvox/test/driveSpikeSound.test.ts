import { readFileSync } from 'node:fs';
import type { DriveReading } from '@skelly/engine/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import type { CarModel } from '../src/debug/driveSpike/carModel.ts';
import { CONTACT_MODELS } from '../src/debug/driveSpike/contactModels.ts';
import { type DriveInput, IDLE_INPUT, type WheelPose } from '../src/debug/driveSpike/driveInput.ts';
import { spikeSoundState } from '../src/debug/driveSpike/soundState.ts';
import { SpikeWorld, STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';
import { api, FIXTURE_BLOCKS, FLAT, parkedCars, sourceOf } from './driveSpikeSupport.ts';

const pose = {
  position: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
  heading: 0,
  velocity: { x: 0, y: 0, z: 0 },
  speed: 0,
  angularSpeed: 0,
};

const engineAt = (drive: DriveReading, input: DriveInput) =>
  spikeSoundState({
    car: { wheels: [] },
    pose,
    drive,
    wheelPoses: [],
    input,
    source: { blockAt: () => 0, blockSize: 1 },
    blocks: [],
  }).engine;

describe('the drive spike sound state', () => {
  it("gives the engine the driveline's revolutions per minute as the per-second rate a voice's range is in", () => {
    const engine = engineAt({ gear: 1, revs: 3000, stalled: false, torques: [] }, IDLE_INPUT);
    expect(engine?.revolutionRate).toBe(50);
  });

  it('has no engine to sound once it has stalled, whatever the throttle', () => {
    const engine = engineAt({ gear: 1, revs: 0, stalled: true, torques: [] }, { ...IDLE_INPUT, throttle: 1 });
    expect(engine).toBeUndefined();
  });

  it('hears a wheel grip when its contact model states no slip, however hard the driver brakes', () => {
    const [car] = parkedCars();
    const unslipped: WheelPose = { steerRadians: 0, spinRadians: 0, suspensionMetres: 0, inContact: true };
    const { wheels } = spikeSoundState({
      car: car!.model,
      pose: { ...pose, speed: 10 },
      drive: undefined,
      wheelPoses: car!.model.wheels.map(() => unslipped),
      input: { ...IDLE_INPUT, brake: 1, handbrake: true },
      source: sourceOf(FLAT),
      blocks: FIXTURE_BLOCKS,
    });
    expect(wheels.length).toBeGreaterThan(0);
    expect(wheels.every(({ slip }) => slip === 0)).toBe(true);
  });
});

describe('the drive spike sound state of a raycast car', () => {
  const settleSeconds = 2;
  const spinSeconds = 1;
  /** Too little grip along the tyre for the drive to move the car by, so a driven wheel spins where it stands. */
  const slickAlong = 0.02;

  beforeAll(async () => {
    await awaitRapier(readFileSync(rapierWasmUrl()));
  });

  type Wheel = CarModel['wheels'][number];
  const isDriven = ({ leg }: Wheel) => leg !== undefined;
  const slick = (wheel: Wheel): Wheel => ({
    ...wheel,
    tyre: { ...wheel.tyre, longitudinal: { ...wheel.tyre.longitudinal, friction: slickAlong } },
  });

  const partlyDriven = (fitted: readonly Wheel[]) => fitted.some(isDriven) && !fitted.every(isDriven);

  it('hears the driven wheels spun on the spot slip, and the wheels that only roll grip', () => {
    const car = parkedCars().find((parked) => partlyDriven(parked.model.wheels));
    expect(car, 'a build with driven and undriven wheels').toBeDefined();
    const model: CarModel = {
      ...car!.model,
      wheels: car!.model.wheels.map((wheel) => (isDriven(wheel) ? slick(wheel) : wheel)),
    };
    const source = sourceOf(FLAT);
    const spike = new SpikeWorld({ api, source, surface: 'voxels' });
    spike.addCar(model, { ...car!.placement, yaw: 0 }, 0, CONTACT_MODELS.raycast);
    const drive = (input: DriveInput, seconds: number) => {
      spike.driveInput = input;
      for (let tick = 0; tick < seconds / STEP_SECONDS; tick++) {
        spike.step();
      }
    };
    drive(IDLE_INPUT, settleSeconds);
    drive({ ...IDLE_INPUT, throttle: 1 }, spinSeconds);
    const { wheels } = spikeSoundState({
      car: model,
      pose: spike.carPose()!,
      drive: spike.driveReading(),
      wheelPoses: spike.wheelPoses(),
      input: spike.driveInput,
      source,
      blocks: FIXTURE_BLOCKS,
    });
    spike.dispose();
    const slips = (driven: boolean) =>
      model.wheels.flatMap((wheel, index) => (isDriven(wheel) === driven ? [wheels[index]!.slip] : []));
    expect(Math.min(...slips(true))).toBeGreaterThan(Math.max(...slips(false)));
  });
});
