import type { Placement } from '@skelly/presentation/vehicles';
import { Euler, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { DRIVE_CAMERA_MODES, DriveCamera, type DriveCameraMode } from '../src/debug/driveSpike/driveCamera.ts';
import { STEP_SECONDS } from '../src/vehicleMotion/contactModel.ts';

const CLOSE = 6;

const turned = (yaw: number, pitch = 0, roll = 0): Quaternion =>
  new Quaternion().setFromEuler(new Euler(pitch, yaw, roll, 'YXZ'));

/** Where a camera at these look angles points, as the game's camera turns its −z axis. */
const lookDirection = ({ yaw, pitch, roll }: { yaw: number; pitch: number; roll: number }): Vector3 =>
  new Vector3(0, 0, -1).applyEuler(new Euler(pitch, yaw, roll, 'YXZ'));

const cameraUp = ({ yaw, pitch, roll }: { yaw: number; pitch: number; roll: number }): Vector3 =>
  new Vector3(0, 1, 0).applyEuler(new Euler(pitch, yaw, roll, 'YXZ'));

const forwardOf = (rotation: Quaternion): Vector3 => new Vector3(0, 0, 1).applyQuaternion(rotation);

describe('drive camera', () => {
  const car: Placement = { position: new Vector3(10, 5, -4), rotation: turned(0.8, 0.1, 0.3) };
  const eye = [-0.4, 1.2, 0] as const;
  const radiansPerPixel = 0.002;
  const cameraIn = (mode: DriveCameraMode): DriveCamera => {
    const camera = new DriveCamera(radiansPerPixel);
    while (camera.mode !== mode) {
      camera.cycle();
    }
    return camera;
  };

  it('cycles through every view and back to the one it started in', () => {
    const camera = new DriveCamera(radiansPerPixel);
    const visited = DRIVE_CAMERA_MODES.map(() => {
      const { mode } = camera;
      camera.cycle();
      return mode;
    });

    expect(new Set(visited)).toEqual(new Set(DRIVE_CAMERA_MODES));
    expect(camera.mode).toBe(visited[0]);
  });

  it('looks out of the seat along the car’s forward axis, rolling with it', () => {
    const view = cameraIn('seat').view(car, eye, 0, 0);
    const expected = new Vector3(...eye).applyQuaternion(car.rotation).add(car.position);

    expect(view.position.distanceTo(expected)).toBeCloseTo(0, CLOSE);
    expect(lookDirection(view).angleTo(forwardOf(car.rotation))).toBeCloseTo(0, CLOSE);
    expect(cameraUp(view).angleTo(new Vector3(0, 1, 0).applyQuaternion(car.rotation))).toBeCloseTo(0, CLOSE);
  });

  it('stands a look at the cab’s controls where it was put, aimed at them, until another view is shown', () => {
    const camera = new DriveCamera(radiansPerPixel);
    const [from, target] = [
      [0.2, 1.4, 0.9],
      [0.6, 1.2, 1.5],
    ] as const;
    camera.showFrom(from, target);
    const view = camera.view(car, eye, 0, 30);
    const toTarget = new Vector3(...target).sub(new Vector3(...from)).applyQuaternion(car.rotation);

    expect(view.position.distanceTo(new Vector3(...from).applyQuaternion(car.rotation).add(car.position))).toBeCloseTo(
      0,
      CLOSE,
    );
    expect(lookDirection(view).angleTo(toTarget)).toBeCloseTo(0, CLOSE);
    expect(view.ownEyes).toBeUndefined();
    camera.show('seat');
    expect(camera.view(car, eye, 0, 0).position.distanceTo(cameraIn('seat').view(car, eye, 0, 0).position)).toBeCloseTo(
      0,
      CLOSE,
    );
  });

  it('chases from behind and above the car and looks at it', () => {
    const view = cameraIn('chase').view(car, eye, 0, 0);
    const toCar = car.position.clone().sub(view.position);

    expect(toCar.clone().setY(0).dot(forwardOf(car.rotation))).toBeGreaterThan(0);
    expect(view.position.y).toBeGreaterThan(car.position.y);
    expect(lookDirection(view).angleTo(toCar)).toBeLessThan(Math.PI / 8);
  });

  it('lags behind a moving car on simulation time and holds still while none passes', () => {
    const camera = cameraIn('chase');
    const first = camera.view(car, eye, 0, 0).position;
    const ahead: Placement = { ...car, position: car.position.clone().addScaledVector(forwardOf(car.rotation), 5) };
    const paused = camera.view(ahead, eye, 0, 0).position;
    const caught = camera.view(ahead, eye, STEP_SECONDS, 0).position;
    const settled = cameraIn('chase').view(ahead, eye, 0, 0).position;

    expect(paused.distanceTo(first)).toBeCloseTo(0, CLOSE);
    expect(caught.distanceTo(settled)).toBeLessThan(first.distanceTo(settled));
    expect(caught.distanceTo(first)).toBeGreaterThan(0);
  });
});
