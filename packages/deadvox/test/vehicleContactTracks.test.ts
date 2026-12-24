import { readFileSync } from 'node:fs';
import { laidTrack } from '@skelly/engine/internal/core/vehicleCarModel.ts';
import { type DriveInput, IDLE_INPUT, steersByTracks } from '@skelly/engine/vehicles';
import { Quaternion, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import { CONTACT_MODEL_NAMES, type ContactModelName } from '../src/vehicleMotion/contactModels.ts';
import { FORWARD } from '../src/vehicleMotion/frameAxes.ts';
import { scale } from './snapshotTestSupport.ts';
import { type CarPose, VehicleBench } from './vehicleBench.ts';
import type { DrivableCar } from './vehicleRapierSupport.ts';
import {
  driveSpikeRegistry,
  FLAT,
  GROUND_BLOCK,
  type Ground,
  HARD,
  type ParkedCar,
  parkedCars,
  sourceOf,
} from './vehicleTestSupport.ts';

const LIFT_METRES = 0.2;
const SETTLE_SECONDS = 2;

/** The shipped build that steers by its tracks, found by that property. */
let tracked: ParkedCar;

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
  const found = parkedCars(driveSpikeRegistry()).find(({ model }) => steersByTracks(model));
  if (!found) {
    throw new Error('No shipped build steers by its tracks.');
  }
  tracked = found;
});

const noseOf = ({ rotation: q }: CarPose) =>
  new Vector3(...FORWARD).applyQuaternion(new Quaternion(q.x, q.y, q.z, q.w));

interface Trial {
  readonly car: DrivableCar;
  readonly contact: ContactModelName;
  readonly input: Partial<DriveInput>;
  readonly seconds: number;
  readonly ground?: Ground;
  readonly engineOff?: boolean;
}

/** The car settled on `ground`, then driven by `input` for `seconds`: where it began and ended, and how low it sank. */
const drive = ({ car, contact, input, seconds, ground = FLAT, engineOff = false }: Trial) => {
  const bench = new VehicleBench({ source: sourceOf(ground, HARD) });
  const placement = { ...car.placement, yaw: 0 };
  bench.addCar(car, { placement, lift: LIFT_METRES, contactModel: contact, stopped: engineOff });
  for (let tick = 0; tick < SETTLE_SECONDS / STEP_SECONDS; tick++) {
    bench.step();
  }
  const start = bench.carPose()!;
  bench.driveInput = { ...IDLE_INPUT, ...input };
  let lowest = 0;
  for (let tick = 0; tick < seconds / STEP_SECONDS; tick++) {
    bench.step();
    lowest = Math.min(lowest, bench.carPose()!.position.y - start.position.y);
  }
  const end = bench.carPose()!;
  bench.dispose();
  return { start, end, lowest };
};

describe('a build that steers by its tracks turns where it stands', () => {
  const turnSeconds = 2;
  const turnedRadians = 0.3;
  const staysPutMetres = 0.3;
  it('arcade: steer alone does not turn the build with its engine off', () => {
    const { start, end } = drive({
      car: tracked,
      contact: 'arcade',
      input: { steer: 1 },
      seconds: turnSeconds,
      engineOff: true,
    });
    expect(noseOf(start).angleTo(noseOf(end))).toBeLessThan(turnedRadians / 10);
  });

  for (const contact of CONTACT_MODEL_NAMES) {
    it(`${contact}: steer alone runs the tracks against each other, and the build yaws without travelling`, () => {
      for (const steer of [1, -1]) {
        const { start, end } = drive({ car: tracked, contact, input: { steer }, seconds: turnSeconds });
        const [from, to] = [noseOf(start), noseOf(end)];
        const turn = Math.atan2(from.clone().cross(to).y, from.dot(to));
        // Steering right turns the nose right, which is a negative turn about up.
        expect(turn * -steer, `steer ${steer}`).toBeGreaterThan(turnedRadians);
        expect(
          Math.hypot(end.position.x - start.position.x, end.position.z - start.position.z),
          `steer ${steer}`,
        ).toBeLessThan(staysPutMetres);
      }
    });
  }
});

describe('a track carries its build over a trench between its road wheels', () => {
  const block = scale.blockSize;
  const trenchBlocks = 4;
  const depthBlocks = 2;
  const crossSeconds = 6;

  /**
   * The tracked build on its sprockets, idlers and only the first and last road wheel of each track, so a long run of
   * each track has no wheel in it: with the belt laid round them, or on those wheels alone.
   */
  const sparse = (car: ParkedCar, belted: boolean): DrivableCar => {
    const sides = [1, -1].map((side) => {
      const wheels = car.model.wheels.filter(
        ({ trackSide, fittingId }) => trackSide === side && fittingId !== undefined,
      );
      const road = wheels.filter(({ sprung }) => sprung).sort((a, b) => b.axle[2] - a.axle[2]);
      const kept = wheels.filter((wheel) => !wheel.sprung || wheel === road[0] || wheel === road.at(-1));
      const bandMassKg = car.model.wheels
        .filter(({ trackSide, fittingId }) => trackSide === side && fittingId === undefined)
        .reduce((sum, { massKg }) => sum + massKg, 0);
      return belted ? laidTrack(kept, bandMassKg) : kept;
    });
    // With no build, so nothing of the wheels left out stays in the port's shape of the car.
    return { blueprint: car.blueprint, placement: car.placement, model: { ...car.model, wheels: sides.flat() } };
  };

  /** A trench across the build's way, just ahead of its tracks, and where the build's origin is once all of it is over. */
  const trenchAhead = ({ model, placement }: DrivableCar) => {
    const reach = (sign: 1 | -1) =>
      Math.max(...model.wheels.map(({ axle, rollingRadiusMetres }) => sign * axle[2] + rollingRadiusMetres));
    const from = Math.ceil((placement.position[2] + reach(1)) / block) + 2;
    const ground: Ground = (_x, z) => GROUND_BLOCK - (z >= from && z < from + trenchBlocks ? depthBlocks : 0);
    return { ground, clearZ: (from + trenchBlocks) * block + reach(-1) };
  };

  // A gentle throttle: the bare wheels keep their track's whole drive, and at full throttle a tyre that grips as a tyre
  // does carries them across at speed.
  const crossing = (car: DrivableCar, contact: ContactModelName) => {
    const { ground, clearZ } = trenchAhead(car);
    const { end, lowest } = drive({ car, contact, input: { throttle: 0.2 }, seconds: crossSeconds, ground });
    return { over: end.position.z > clearZ, lowest };
  };

  it('is wider than a road wheel and narrower than the run between the kept road wheels', () => {
    const { wheels } = sparse(tracked, false).model;
    const road = wheels.filter(({ sprung, trackSide }) => sprung && trackSide === 1);
    const gap = Math.abs(road[0]!.axle[2] - road[1]!.axle[2]);
    expect(trenchBlocks * block).toBeGreaterThan(2 * Math.max(...wheels.map((wheel) => wheel.rollingRadiusMetres)));
    expect(trenchBlocks * block).toBeLessThan(gap);
  });

  // The arcade model stands on rays and flies a trench this narrow on its wheels alone, so it cannot tell the two apart.
  it('raycast: the belted build drives over a trench its wheels alone drop into and stop in', () => {
    const belted = crossing(sparse(tracked, true), 'raycast');
    const bare = crossing(sparse(tracked, false), 'raycast');
    expect(bare.over, 'on its wheels alone').toBe(false);
    expect(belted.over, 'on its tracks').toBe(true);
    expect(belted.lowest).toBeGreaterThan(bare.lowest);
  });

  it('arcade: the belted build drives over the trench without sinking into it', () => {
    const { over, lowest } = crossing(sparse(tracked, true), 'arcade');
    expect(over).toBe(true);
    expect(lowest).toBeGreaterThan(-block);
  });
});
