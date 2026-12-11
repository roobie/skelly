import { placedFittings } from '@skelly/engine/vehicles';
import { describe, expect, it } from 'vitest';
import { driverEyeOf } from '../src/debug/driveSpike/driveCamera.ts';
import { axlesOf } from '../src/debug/driveSpike/vehicleFrame.ts';
import { steersByTracks } from '../src/debug/driveSpike/wheelDrive.ts';
import { driveSpikeRegistry, parkedCars } from './driveSpikeSupport.ts';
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
        model.wheels.some(({ leg }) => leg !== undefined),
        blueprint,
      ).toBe(true);
      expect(steered.length, blueprint).toBeGreaterThan(0);
      expect(mean(steered.map(({ axle }) => axle[2])), blueprint).toBeGreaterThan(
        mean(model.wheels.map(({ axle }) => axle[2])),
      );
    }
  });
});

describe('the builds the drive spike parks on its pad', () => {
  const content = driveSpikeRegistry();
  const onPad = new Set(content.layouts.get('driveSpike')?.vehicles?.map(({ blueprint }) => blueprint));
  const pad = parkedCars(content).filter(({ blueprint }) => onPad.has(blueprint));

  it('can each be driven and steered from a driver seat, by roles their content gives them', () => {
    expect(onPad.size).toBeGreaterThan(0);
    expect(pad.length).toBe(onPad.size);
    for (const { blueprint, vehicle, model } of pad) {
      expect(
        model.wheels.some(({ leg }) => leg !== undefined),
        `${blueprint} is driven`,
      ).toBe(true);
      expect(steersByTracks(model) || model.wheels.some(({ steered }) => steered), `${blueprint} steers`).toBe(true);
      expect(driverEyeOf(content, vehicle), `${blueprint} has a driver seat`).toBeDefined();
    }
  });

  it('include a build that steers by a driven track on each side and has no steered wheel', () => {
    const tracked = pad.filter(({ model }) => steersByTracks(model));
    expect(tracked.length).toBeGreaterThan(0);
    for (const { blueprint, model } of tracked) {
      expect(
        model.wheels.some(({ steered }) => steered),
        blueprint,
      ).toBe(false);
      // The band, not each wheel's own support chain, drives what it runs round: an idler rests on the hull side.
      expect(
        model.wheels.every(({ leg, trackSide }) => leg !== undefined || trackSide === undefined),
        blueprint,
      ).toBe(true);
    }
  });

  it('lay a belt between the wheels a track runs round, and draw a fitting only at the wheels', () => {
    for (const { blueprint, vehicle, model } of pad) {
      const fittings = new Set(placedFittings(content, vehicle).map(({ id }) => id));
      const inTracks = model.wheels.filter(({ trackSide }) => trackSide !== undefined);
      const stations = inTracks.filter(({ fittingId }) => fittingId === undefined);
      expect(stations.length > 0, blueprint).toBe(inTracks.length > 0);
      expect(
        model.wheels.every(({ fittingId, trackSide }) =>
          fittingId === undefined ? trackSide !== undefined : fittings.has(fittingId),
        ),
        blueprint,
      ).toBe(true);
    }
  });
});

describe('the cargo truck the drive spike parks', () => {
  const truck = parkedCars(driveSpikeRegistry()).find(({ blueprint }) => blueprint === 'military_cargo_truck');

  it('finds its wheels on more than two axles, every one spun and driven, with only the front axle steered', () => {
    expect(truck, 'the cargo truck').toBeDefined();
    const { wheels } = truck!.model;
    const axles = axlesOf(truck!.model);
    expect(axles.length).toBeGreaterThan(2);
    expect(wheels.every(({ spins, leg }) => spins && leg !== undefined)).toBe(true);
    axles.forEach((axle, order) => {
      expect(
        axle.every((index) => wheels[index]!.steered === (order === 0)),
        `axle ${order}`,
      ).toBe(true);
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
