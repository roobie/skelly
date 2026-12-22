/**
 * Cars with wheels taken off, built as the game builds them. A car short of a wheel may stand on the rest or lean on its
 * hull, so only what physics requires of either is held.
 */

import { readFileSync } from 'node:fs';
import {
  type CarModel,
  carModelOf,
  type DriveInput,
  IDLE_INPUT,
  type ParkedPlacement,
  parkedPlacementOf,
  restingLoadShares,
  type WheelFitting,
} from '@skelly/engine/vehicles';
import { Quaternion, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { PARKED_INPUT } from '../src/debug/driveSpike/driveInput.ts';
import { SpikeWorld } from '../src/debug/driveSpike/spikeWorld.ts';
import { ARCADE_TUNING } from '../src/vehicleMotion/arcadeModel.ts';
import { type ContactContext, STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import { CONTACT_MODEL_NAMES, CONTACT_MODELS, type ContactModelName } from '../src/vehicleMotion/contactModels.ts';
import { RAYCAST_TUNING } from '../src/vehicleMotion/raycastModel.ts';
import { api, driveSpikeRegistry, FLAT, GRAVITY, GROUND_BLOCK, sourceOf } from './driveSpikeSupport.ts';
import { createRuntime, scale } from './snapshotTestSupport.ts';

const LIFT_METRES = 0.2;
/**
 * The softest spring here damps at 0.7 of critical at 2 Hz, so its swing dies at 8.8 a second, and a mode of half that
 * frequency at a quarter of that rate: from the drop's height to under a millimetre takes three seconds at the slowest.
 */
const REST_SECONDS = 5;
const STAYS_SECONDS = 3;
const STILL_METRES = 0.01;
const DRIVE_SECONDS = 3;
const STOPPED_SPEED = 0.05;
/** How far the solver lets a hull that rests on the ground sink into it or hover over it. */
const TOUCHING_METRES = 0.02;
const GROUND_METRES = (GROUND_BLOCK + 1) * scale.blockSize;

type Lost = 'oneFront' | 'oneRear' | 'bothFront' | 'all';

const isFront = ({ axle }: WheelFitting): boolean => axle[2] > 0;

const WHEELS_LOST: Record<Lost, (wheels: readonly WheelFitting[]) => readonly WheelFitting[]> = {
  oneFront: (wheels) => wheels.filter(isFront).slice(0, 1),
  oneRear: (wheels) => wheels.filter((wheel) => !isFront(wheel)).slice(0, 1),
  bothFront: (wheels) => wheels.filter(isFront),
  all: (wheels) => wheels,
};

interface ShortCar {
  readonly model: CarModel;
  readonly placement: ParkedPlacement;
}

const content = driveSpikeRegistry();

const buildOf = (blueprint: string, absent: readonly string[]): ShortCar => {
  const { inventory } = createRuntime(undefined, false, undefined, { registry: content });
  const id = inventory.registerVehicle(
    { placementKey: 'short.car', blueprint, origin: [0, GROUND_BLOCK + 1, 0], facing: 'n' },
    absent,
  );
  const vehicle = inventory.vehicles.get(id)!;
  return { model: carModelOf(content, vehicle), placement: parkedPlacementOf(vehicle, scale.blockSize) };
};

const shortOf = (blueprint: string, lost: Lost): ShortCar => {
  const absent = WHEELS_LOST[lost](buildOf(blueprint, []).model.wheels).map(({ fittingId }) => fittingId!);
  return buildOf(blueprint, absent);
};

/** A car dropped from standing height, its engine running or not, with what a test reads of it. */
const dropped = ({ model, placement }: ShortCar, contact: ContactModelName, engine: 'running' | 'off') => {
  const spike = new SpikeWorld({ api, source: sourceOf(FLAT), gravity: GRAVITY });
  let context: ContactContext | undefined;
  const add = engine === 'running' ? spike.addCar.bind(spike) : spike.addStoppedCar.bind(spike);
  add(model, { ...placement, yaw: 0 }, LIFT_METRES, (given) => {
    context = given;
    return CONTACT_MODELS[contact](given);
  });
  const { body, world } = context!;
  const run = (input: DriveInput, seconds: number, each: () => void = () => undefined): void => {
    spike.driveInput = input;
    for (let tick = 0; tick < seconds / STEP_SECONDS; tick++) {
      spike.step();
      each();
    }
  };
  const turn = () => new Quaternion().copy(body.rotation());
  const position = () => new Vector3().copy(body.translation());
  /** Whether every number of the car's motion and of its wheels is one. */
  const finite = (): boolean => {
    const pose = spike.carPose()!;
    return [
      ...[pose.position, pose.velocity, pose.angularVelocity, pose.rotation].flatMap((each) => [
        each.x,
        each.y,
        each.z,
      ]),
      ...spike
        .wheelPoses()
        .flatMap((wheel) => [wheel.spinRadians, wheel.suspensionMetres, wheel.loadNewtons ?? 0, wheel.slip ?? 0]),
    ].every(Number.isFinite);
  };
  const omega = 2 * Math.PI * (contact === 'arcade' ? ARCADE_TUNING.suspensionHz : RAYCAST_TUNING.suspensionHz);
  const shares = restingLoadShares(model.wheels, model.centreOfMass);
  /** How far each wheel's spring is pressed in. */
  const compressions = (): number[] =>
    spike.wheelPoses().map(({ inContact, suspensionMetres }) => {
      const free = contact === 'arcade' ? ARCADE_TUNING.travelMetres / 2 : GRAVITY / (omega * omega);
      return inContact ? Math.max(0, free + suspensionMetres) : 0;
    });
  /** The car's motion, height and springs, in joules. */
  const energy = (): number => {
    const velocity = new Vector3().copy(body.linvel());
    const spin = new Vector3().copy(body.angvel()).applyQuaternion(turn().invert());
    const [ix, iy, iz] = model.inertiaDiagonal;
    const height = new Vector3(...model.centreOfMass).applyQuaternion(turn()).add(position()).y;
    const pressed = compressions();
    const springs = pressed.reduce((sum, x, index) => sum + (omega * omega * shares[index]! * x * x) / 2, 0);
    const bars = model.bars.reduce((sum, { ends: [a, b], stiffness }) => {
      const apart = contact === 'raycast' ? pressed[a]! - pressed[b]! : 0;
      return sum + (stiffness * apart * apart) / 2;
    }, 0);
    return (
      model.massKg * (velocity.lengthSq() / 2 + GRAVITY * height + springs) +
      (ix * spin.x * spin.x + iy * spin.y * spin.y + iz * spin.z * spin.z) / 2 +
      bars
    );
  };
  /**
   * The most a step of a car at rest may add: the weight lifted through the penetration the solver allows, one step's
   * fall, and a semi-implicit step's own error on a spring, `(omega dt)^2 / 2` of the energy the drop gave it.
   */
  const tolerance =
    model.massKg *
    (GRAVITY * world.integrationParameters.normalizedAllowedLinearError +
      (GRAVITY * STEP_SECONDS) ** 2 / 2 +
      ((omega * STEP_SECONDS) ** 2 / 2) * GRAVITY * LIFT_METRES);
  /** How far above the ground the lowest corner of the hull is. */
  const hullClearance = (): number =>
    Math.min(
      ...model.hullBoxes.flatMap(({ min, max }) =>
        [min[0], max[0]].flatMap((x) =>
          [min[1], max[1]].flatMap((y) =>
            [min[2], max[2]].map((z) => new Vector3(x, y, z).applyQuaternion(turn()).add(position()).y),
          ),
        ),
      ),
    ) - GROUND_METRES;
  return { spike, run, position, finite, energy, tolerance, hullClearance };
};

beforeAll(async () => {
  await awaitRapier(readFileSync(rapierWasmUrl()));
});

const CASES = [
  ['saloon', 'oneFront'],
  ['saloon', 'oneRear'],
  ['saloon', 'bothFront'],
  ['saloon', 'all'],
  // Its axles are one piece each, so a wheel gone leaves a beam short of an end, and its rear still drives.
  ['classic_4x4', 'oneFront'],
  ['classic_4x4', 'bothFront'],
] as const;

describe('a car short of wheels', () => {
  for (const contact of CONTACT_MODEL_NAMES) {
    it.each(CASES)(
      `${contact}: a %s short of %s comes to rest, stays there gaining no energy and stays finite when driven`,
      (blueprint, lost) => {
        const car = shortOf(blueprint, lost);
        const parked = dropped(car, contact, 'off');
        let finite = true;
        let rise = Number.NEGATIVE_INFINITY;
        let last: number | undefined;
        // The handbrake keeps the body awake, so a creep shows.
        const watch = () => {
          finite &&= parked.finite();
          const now = parked.energy();
          rise = Math.max(rise, last === undefined ? rise : now - last);
          last = now;
        };
        parked.run(PARKED_INPUT, REST_SECONDS, watch);
        const rested = parked.position();
        parked.run(PARKED_INPUT, STAYS_SECONDS, watch);
        const moved = parked.position().distanceTo(rested);
        parked.spike.dispose();

        const driven = dropped(car, contact, 'running');
        driven.run({ ...IDLE_INPUT, throttle: 1, steer: 1 }, DRIVE_SECONDS, () => {
          finite &&= driven.finite();
        });
        driven.spike.dispose();

        expect(finite).toBe(true);
        expect(rise).toBeLessThan(parked.tolerance);
        expect(moved).toBeLessThan(STILL_METRES);
      },
    );

    it(`${contact}: a front-driven car with both front wheels gone rests on its hull and does not drive`, () => {
      const car = shortOf('saloon', 'bothFront');
      expect(car.model.wheels.every(({ leg }) => leg === undefined)).toBe(true);
      const trial = dropped(car, contact, 'running');
      trial.run(IDLE_INPUT, REST_SECONDS);
      // Its centre of mass is ahead of the wheels it has left, so the ground must hold its nose.
      const clearance = trial.hullClearance();
      const rested = trial.position();
      let fastest = 0;
      trial.run({ ...IDLE_INPUT, throttle: 1 }, DRIVE_SECONDS, () => {
        const { x, z } = trial.spike.carPose()!.velocity;
        fastest = Math.max(fastest, Math.sqrt(x * x + z * z));
      });
      const moved = trial.position().distanceTo(rested);
      trial.spike.dispose();
      expect(Math.abs(clearance)).toBeLessThan(TOUCHING_METRES);
      expect(fastest).toBeLessThan(STOPPED_SPEED);
      expect(moved).toBeLessThan(STOPPED_SPEED * DRIVE_SECONDS);
    });
  }
});
