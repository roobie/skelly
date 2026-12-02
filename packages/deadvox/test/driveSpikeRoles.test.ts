import { placedFittings } from '@skelly/engine/vehicles';
import { describe, expect, it } from 'vitest';
import { driverEyeOf } from '../src/debug/driveSpike/driveCamera.ts';
import { axlesOf, driveSpikeRegistry, parkedCars } from './driveSpikeSupport.ts';
import { registry } from './snapshotTestSupport.ts';

// A build with a steering wheel is a road car; a tracked build has none and steers by its tracks.
const roadCars = parkedCars().filter(({ vehicle }) =>
  placedFittings(registry, vehicle).some(({ capabilities }) => capabilities.includes('steering_control')),
);

const mean = (values: readonly number[]): number => values.reduce((sum, value) => sum + value, 0) / values.length;

describe('the wheel roles of shipped builds', () => {
  it('give every road car a driven wheel and steered wheels ahead of the middle of its wheels', () => {
    expect(roadCars.length).toBeGreaterThan(0);
    for (const { blueprint, model } of roadCars) {
      const steered = model.wheels.filter((wheel) => wheel.steered);
      expect(
        model.wheels.some((wheel) => wheel.driven),
        blueprint,
      ).toBe(true);
      expect(steered.length, blueprint).toBeGreaterThan(0);
      expect(mean(steered.map(({ axle }) => axle[2])), blueprint).toBeGreaterThan(
        mean(model.wheels.map(({ axle }) => axle[2])),
      );
    }
  });
});

describe('the six-wheel cargo truck the drive spike parks', () => {
  const truck = parkedCars(driveSpikeRegistry()).find(({ blueprint }) => blueprint === 'military_cargo_truck');

  it('finds six wheels on three axles, every one spun and driven, with only the front axle steered', () => {
    expect(truck, 'the cargo truck').toBeDefined();
    const { wheels } = truck!.model;
    const axles = axlesOf(truck!.model);
    expect(wheels).toHaveLength(6);
    expect(axles.map((axle) => axle.length)).toEqual([2, 2, 2]);
    expect(wheels.every(({ spins, driven }) => spins && driven)).toBe(true);
    axles.forEach((axle, order) => {
      expect(
        axle.map((index) => wheels[index]!.steered),
        `axle ${order}`,
      ).toEqual([order === 0, order === 0]);
    });
  });
});

describe('the driver seat', () => {
  it('is the seat nearest the steering wheel', () => {
    let checked = 0;
    for (const { blueprint, vehicle } of roadCars) {
      const placed = placedFittings(registry, vehicle);
      const wheel = placed.find(({ capabilities }) => capabilities.includes('steering_control'))!;
      const seats = placed
        .filter(({ capabilities }) => capabilities.includes('seat'))
        .map((seat) => seat.datums.hips ?? seat.centreOfMass)
        .map(([x, , z]) => ({ x, z, away: Math.hypot(x - wheel.centreOfMass[0], z - wheel.centreOfMass[2]) }));
      const eye = driverEyeOf(registry, vehicle);
      if (seats.length < 2 || !eye) {
        continue;
      }
      const driver = seats.find(({ x, z }) => x === eye[0] && z === eye[2])!;
      expect(driver.away, blueprint).toBeLessThanOrEqual(Math.min(...seats.map(({ away }) => away)));
      checked += 1;
    }
    expect(checked).toBeGreaterThan(0);
  });
});
