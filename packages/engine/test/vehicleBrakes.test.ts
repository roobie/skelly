import { describe, expect, it } from 'vitest';
import { brakesOf, brakeTorque } from '../src/core/vehicleBrakes.ts';

const FRONT = { torqueNewtonMetres: 1200 };
const REAR = { torqueNewtonMetres: 800, handbrakeNewtonMetres: 500 };

/** A car whose front wheels each rest on a braked strut, and whose rear wheels share a braked axle with the handbrake. */
const placed = [
  { id: 'body', supportedBy: [] },
  { id: 'strut_far', supportedBy: ['body'], brake: FRONT },
  { id: 'strut_near', supportedBy: ['body'], brake: FRONT },
  { id: 'rear_axle', supportedBy: ['body'], brake: REAR },
  { id: 'front_far', supportedBy: ['strut_far'] },
  { id: 'front_near', supportedBy: ['strut_near'] },
  { id: 'rear_far', supportedBy: ['rear_axle'] },
  { id: 'rear_near', supportedBy: ['rear_axle'] },
];
const WHEELS = ['front_far', 'front_near', 'rear_far', 'rear_near'];

describe('brakes on parts', () => {
  it('holds each wheel by the brake of the part it rests on, an axle sharing its own between its wheels', () => {
    const [frontFar, frontNear, rearFar, rearNear] = brakesOf(placed, WHEELS);
    expect(frontFar!.pedal).toBe(FRONT.torqueNewtonMetres);
    expect(frontNear!.pedal).toBe(FRONT.torqueNewtonMetres);
    expect(rearFar!.pedal + rearNear!.pedal).toBe(REAR.torqueNewtonMetres);
    expect(rearFar!.pedal).toBe(rearNear!.pedal);
  });

  it('reaches only the wheels of the part with a handbrake', () => {
    const brakes = brakesOf(placed, WHEELS);
    expect(brakes.map(({ handbrake }) => handbrake > 0)).toEqual([false, false, true, true]);
    expect(brakes[2]!.handbrake + brakes[3]!.handbrake).toBe(REAR.handbrakeNewtonMetres);
  });

  it('holds a track by the brake of the sprocket it runs round, shared among the stations of its band', () => {
    const tracked = [
      { id: 'hull', supportedBy: [] },
      { id: 'sprocket', supportedBy: ['hull'], brake: REAR },
      { id: 'road_wheel', supportedBy: ['hull'] },
      { id: 'track', supportedBy: ['sprocket', 'road_wheel'] },
    ];
    const band = brakesOf(tracked, ['track', 'track', 'track', undefined]);
    expect(band.slice(0, 3).reduce((sum, { pedal }) => sum + pedal, 0)).toBeCloseTo(REAR.torqueNewtonMetres, 9);
    expect(band[3]).toEqual({ pedal: 0, handbrake: 0 });
  });

  it('brakes a wheel once, at the part it rests on, when that part rests on another braked part', () => {
    const stacked = placed.map((fitting) =>
      fitting.id.startsWith('strut_') ? { ...fitting, supportedBy: ['rear_axle'] } : fitting,
    );
    expect(brakesOf(stacked, WHEELS)).toEqual(brakesOf(placed, WHEELS));
  });

  it('presses a brake by the pedal, or fully by the handbrake, whichever holds harder', () => {
    const brake = { pedal: 400, handbrake: 250 };
    expect(brakeTorque(brake, 0, false)).toBe(0);
    expect(brakeTorque(brake, 0.5, false)).toBe(200);
    expect(brakeTorque(brake, 0.5, true)).toBe(250);
    expect(brakeTorque(brake, 1, true)).toBe(400);
  });
});
