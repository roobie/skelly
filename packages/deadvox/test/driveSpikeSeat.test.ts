import { driverSeatOf } from '@skelly/engine/vehicles';
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { carryOf } from '../src/debug/driveSpike/carDrawing.ts';
import { driverSeatAt } from '../src/debug/driveSpike/driverSeat.ts';
import { PoseTrail } from '../src/debug/driveSpike/poseTrail.ts';
import type { CarPose } from '../src/debug/driveSpike/spikeWorld.ts';
import { parkedCars } from './driveSpikeSupport.ts';
import { registry } from './snapshotTestSupport.ts';

const CLOSE = 6;
const UP = new Vector3(0, 1, 0);

const poseAt = (position: Vector3, turn: Euler): CarPose => {
  const rotation = new Quaternion().setFromEuler(turn);
  return {
    position: { x: position.x, y: position.y, z: position.z },
    rotation: { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w },
    heading: 0,
    velocity: { x: 0, y: 0, z: 0 },
    speed: 0,
    angularSpeed: 0,
    angularVelocity: { x: 0, y: 0, z: 0 },
  };
};

describe('the driver seat of a driven car', () => {
  it('rides in the build as it is drawn between two steps, facing where the car does', () => {
    const seated = parkedCars().flatMap(({ blueprint, vehicle, model, placement }) => {
      const hips = driverSeatOf(registry, vehicle)?.hips;
      return hips ? [{ blueprint, model, placement, hips }] : [];
    });
    expect(seated.length).toBeGreaterThan(0);
    // The car turns, climbs and leans through the step, so a seat that kept the parked turn or level would show.
    const trail = new PoseTrail();
    trail.record(poseAt(new Vector3(3, 12, -4), new Euler(0.1, 0.4, -0.2, 'YXZ')));
    const stepEnd = poseAt(new Vector3(5, 13, -1), new Euler(-0.3, 1.9, 0.25, 'YXZ'));

    for (const { blueprint, model, placement, hips } of seated) {
      const parkedHips = new Vector3(...hips).applyMatrix4(
        new Matrix4().compose(
          new Vector3(...placement.position),
          new Quaternion().setFromAxisAngle(UP, placement.yaw),
          new Vector3(1, 1, 1),
        ),
      );
      // Only the body's carry is read, so the build needs no cab parts.
      const carry = carryOf(placement, { ...model, steeringWheels: [], pedals: [], gauges: [] });
      for (const share of [0, 0.5, 1]) {
        const drawn = trail.drawn(stepEnd, share);
        const seat = driverSeatAt(hips, drawn);
        const carried = parkedHips
          .clone()
          .applyMatrix4(
            carry(drawn, [], { steer: 0, pedals: { clutch: 0, brake: 0, throttle: 0 }, gauges: { speed: 0 } }).body,
          );
        const turn = new Quaternion(...seat.rotation);
        const label = `${blueprint} at share ${share}`;

        expect(new Vector3(...seat.hipsMetres).distanceTo(carried), label).toBeCloseTo(0, CLOSE);
        // A figure faces −z before its seat turns it.
        expect(
          new Vector3(0, 0, -1).applyQuaternion(turn).distanceTo(new Vector3(0, 0, 1).applyQuaternion(drawn.rotation)),
          `${label} facing`,
        ).toBeCloseTo(0, CLOSE);
        expect(
          UP.clone().applyQuaternion(turn).distanceTo(UP.clone().applyQuaternion(drawn.rotation)),
          `${label} up`,
        ).toBeCloseTo(0, CLOSE);
      }
    }
  });
});
