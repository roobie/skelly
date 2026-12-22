import { readFileSync } from 'node:fs';
import type { CarModel } from '@skelly/engine/vehicles';
import {
  type DriveInput,
  type DriveReading,
  IDLE_INPUT,
  STRAIGHT_AHEAD,
  type WheelPose,
} from '@skelly/engine/vehicles';
import { vehicleSoundStateOf } from '@skelly/presentation/vehicles';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { SpikeWorld } from '../src/debug/driveSpike/spikeWorld.ts';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import { CONTACT_MODELS } from '../src/vehicleMotion/contactModels.ts';
import { api, FIXTURE_BLOCKS, FLAT, GRAVITY, parkedCars, sourceOf } from './driveSpikeSupport.ts';

const pose = {
  position: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
  heading: 0,
  velocity: { x: 0, y: 0, z: 0 },
  speed: 0,
  angularSpeed: 0,
  angularVelocity: { x: 0, y: 0, z: 0 },
};

const engineAt = (drive: DriveReading, input: DriveInput) =>
  vehicleSoundStateOf({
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
    const engine = engineAt({ gear: 1, revs: 3000, stopped: false, clutchEngagement: 1, torques: [] }, IDLE_INPUT);
    expect(engine?.revolutionRate).toBe(50);
  });

  it('has no engine to sound while it is stopped, whatever the throttle', () => {
    const engine = engineAt(
      { gear: 1, revs: 0, stopped: true, clutchEngagement: 0, torques: [] },
      { ...IDLE_INPUT, throttle: 1 },
    );
    expect(engine).toBeUndefined();
  });

  it('hears a wheel grip when its contact model states no slip, however hard the driver brakes', () => {
    const [car] = parkedCars();
    const unslipped: WheelPose = { steer: STRAIGHT_AHEAD, spinRadians: 0, suspensionMetres: 0, inContact: true };
    const { wheels } = vehicleSoundStateOf({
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
  const pullSeconds = 1;
  /** Too little grip along the tyre for the drive to move the car by, so a driven wheel spins where it stands. */
  const slickAlong = 0.02;
  /** More grip along the tyre than the drive can use, so a driven wheel pulls the car away without spinning. */
  const stickyAlong = 4;

  beforeAll(async () => {
    await awaitRapier(readFileSync(rapierWasmUrl()));
  });

  type Wheel = CarModel['wheels'][number];
  const isDriven = ({ leg }: Wheel) => leg !== undefined;
  const partlyDriven = (fitted: readonly Wheel[]) => fitted.some(isDriven) && !fitted.every(isDriven);

  /**
   * The slip each wheel is heard by at the end of a pull at full throttle from rest, on a build with driven and undriven
   * wheels whose driven tyres grip along by `friction`.
   */
  const pullAway = (friction: number): { driven: number[]; rolling: number[] } => {
    const car = parkedCars().find((parked) => partlyDriven(parked.model.wheels));
    if (!car) {
      throw new Error('No parked build has both driven and undriven wheels');
    }
    const regripped = ({ tyre, ...wheel }: Wheel): Wheel => ({
      ...wheel,
      tyre: { ...tyre, longitudinal: { ...tyre.longitudinal, friction } },
    });
    const model: CarModel = {
      ...car.model,
      wheels: car.model.wheels.map((wheel) => (isDriven(wheel) ? regripped(wheel) : wheel)),
    };
    const source = sourceOf(FLAT);
    const spike = new SpikeWorld({ api, source, gravity: GRAVITY });
    spike.addCar(model, { ...car.placement, yaw: 0 }, 0, CONTACT_MODELS.raycast);
    const drive = (input: DriveInput, seconds: number) => {
      spike.driveInput = input;
      for (let tick = 0; tick < seconds / STEP_SECONDS; tick++) {
        spike.step();
      }
    };
    drive(IDLE_INPUT, settleSeconds);
    drive({ ...IDLE_INPUT, throttle: 1 }, pullSeconds);
    const { wheels } = vehicleSoundStateOf({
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
    return { driven: slips(true), rolling: slips(false) };
  };

  it('hears the driven wheels spun on the spot slip, and the wheels that only roll grip', () => {
    const { driven, rolling } = pullAway(slickAlong);
    expect(Math.min(...driven)).toBeGreaterThan(Math.max(...rolling));
  });

  it('hears driven wheels that pull the car away within their grip slip less than the same wheels spun', () => {
    const gripping = pullAway(stickyAlong).driven;
    const spun = pullAway(slickAlong).driven;
    expect(Math.max(...gripping)).toBeLessThan(Math.min(...spun));
  });
});
