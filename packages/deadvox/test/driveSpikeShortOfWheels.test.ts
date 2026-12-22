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
  type WheelFitting,
} from '@skelly/engine/vehicles';
import { Quaternion, Vector3 } from 'three';
import { beforeAll, describe, expect, it } from 'vitest';
import { awaitRapier, rapierWasmUrl } from '../src/core/rapier.ts';
import { PARKED_INPUT } from '../src/debug/driveSpike/driveInput.ts';
import { SpikeWorld } from '../src/debug/driveSpike/spikeWorld.ts';
import { type ContactContext, STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';
import { CONTACT_MODEL_NAMES, CONTACT_MODELS, type ContactModelName } from '../src/vehicleMotion/contactModels.ts';
import { api, driveSpikeRegistry, FLAT, GRAVITY, GROUND_BLOCK, sourceOf } from './driveSpikeSupport.ts';
import { createRuntime, scale } from './snapshotTestSupport.ts';

/** High enough that no spring is pressed at the start, so the car's height is all the energy it has. */
const LIFT_METRES = 0.2;
/**
 * The softest spring here damps at 0.7 of critical at 2 Hz, so its swing dies at 8.8 a second, and a mode of half that
 * frequency at a quarter of that rate: from the drop's height to under a millimetre takes three seconds at the slowest.
 */
const REST_SECONDS = 5;
const STAYS_SECONDS = 3;
const STILL_METRES = 0.01;
const STILL_RADIANS = 0.01;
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

const shortOf = (blueprint: string, lost: Lost): ShortCar & { readonly removed: number; readonly before: number } => {
  const { wheels } = buildOf(blueprint, []).model;
  const absent = WHEELS_LOST[lost](wheels).map(({ fittingId }) => fittingId!);
  const car = buildOf(blueprint, absent);
  return { ...car, removed: absent.length, before: wheels.length };
};

/** A car dropped from above its standing height, its engine running or not, with what a test reads of it. */
const dropped = ({ model, placement }: ShortCar, contact: ContactModelName, engine: 'running' | 'off') => {
  const spike = new SpikeWorld({ api, source: sourceOf(FLAT), gravity: GRAVITY });
  let context: ContactContext | undefined;
  const add = engine === 'running' ? spike.addCar.bind(spike) : spike.addStoppedCar.bind(spike);
  add(model, { ...placement, yaw: 0 }, LIFT_METRES, (given) => {
    context = given;
    return CONTACT_MODELS[contact](given);
  });
  const { body } = context!;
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
    const { position: at, velocity, angularVelocity, rotation } = spike.carPose()!;
    return [
      ...[at, velocity, angularVelocity, rotation].flatMap((each) => [each.x, each.y, each.z]),
      rotation.w,
      ...spike
        .wheelPoses()
        .flatMap(({ steer, spinRadians, suspensionMetres, loadNewtons, slip }) => [
          steer.sin,
          steer.cos,
          spinRadians,
          suspensionMetres,
          loadNewtons ?? 0,
          slip ?? 0,
        ]),
    ].every(Number.isFinite);
  };
  /**
   * The body's motion and height, in joules. What the springs hold is left out: they can only give back what they took
   * from these, so a car nothing drives never has more here than it was dropped with.
   */
  const energy = (): number => {
    const velocity = new Vector3().copy(body.linvel());
    const spin = new Vector3().copy(body.angvel()).applyQuaternion(turn().invert());
    const [ix, iy, iz] = model.inertiaDiagonal;
    const height = new Vector3(...model.centreOfMass).applyQuaternion(turn()).add(position()).y;
    return (
      model.massKg * (velocity.lengthSq() / 2 + GRAVITY * height) +
      (ix * spin.x * spin.x + iy * spin.y * spin.y + iz * spin.z * spin.z) / 2
    );
  };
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
  return { spike, run, position, turn, finite, energy, hullClearance };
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
  ['classic_4x4', 'all'],
] as const;

describe('a car short of wheels', () => {
  for (const contact of CONTACT_MODEL_NAMES) {
    it.each(CASES)(
      `${contact}: a %s short of %s comes to rest, stays there gaining no energy and stays finite when driven`,
      (blueprint, lost) => {
        const car = shortOf(blueprint, lost);
        expect(car.removed).toBeGreaterThan(0);
        expect(car.model.wheels).toHaveLength(car.before - car.removed);
        const parked = dropped(car, contact, 'off');
        const given = parked.energy();
        let finite = true;
        let most = Number.NEGATIVE_INFINITY;
        const watch = () => {
          finite &&= parked.finite();
          most = Math.max(most, parked.energy());
        };
        // The handbrake keeps the body awake, so a creep shows.
        parked.run(PARKED_INPUT, REST_SECONDS, watch);
        const [restedAt, restedTurn] = [parked.position(), parked.turn()];
        let moved = 0;
        let turned = 0;
        parked.run(PARKED_INPUT, STAYS_SECONDS, () => {
          watch();
          moved = Math.max(moved, parked.position().distanceTo(restedAt));
          turned = Math.max(turned, parked.turn().angleTo(restedTurn));
        });
        parked.spike.dispose();

        const driven = dropped(car, contact, 'running');
        driven.run({ ...IDLE_INPUT, throttle: 1, steer: 1 }, DRIVE_SECONDS, () => {
          finite &&= driven.finite();
        });
        driven.spike.dispose();

        expect(finite).toBe(true);
        expect(most).toBeLessThanOrEqual(given);
        expect(moved).toBeLessThan(STILL_METRES);
        expect(turned).toBeLessThan(STILL_RADIANS);
      },
    );

    it(`${contact}: a front-driven car with both front wheels gone rests on its hull and does not drive`, () => {
      const car = shortOf('saloon', 'bothFront');
      expect(car.removed).toBeGreaterThan(0);
      expect(car.model.wheels).toHaveLength(car.before - car.removed);
      expect(car.model.wheels.map(({ leg }) => leg)).toEqual([undefined, undefined]);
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

    it(`${contact}: a truck that drives on without its steered wheels goes the same way whatever is steered`, () => {
      const car = shortOf('military_cargo_truck', 'bothFront');
      expect(car.removed).toBeGreaterThan(0);
      expect(car.model.wheels).toHaveLength(car.before - car.removed);
      expect(car.model.wheels.some((wheel) => wheel.steered)).toBe(false);
      const drivenWith = (steer: number) => {
        const trial = dropped(car, contact, 'running');
        const start = trial.position();
        trial.run({ ...IDLE_INPUT, throttle: 1, steer }, DRIVE_SECONDS);
        const [end, turn] = [trial.position(), trial.turn()];
        trial.spike.dispose();
        return { went: end.clone().sub(start).setY(0).length(), end, turn };
      };
      const [straight, steered] = [drivenWith(0), drivenWith(1)];
      expect(straight.went).toBeGreaterThan(1);
      expect(steered.end.distanceTo(straight.end)).toBeLessThan(STILL_METRES);
      expect(steered.turn.angleTo(straight.turn)).toBeLessThan(STILL_RADIANS);
    });
  }
});
