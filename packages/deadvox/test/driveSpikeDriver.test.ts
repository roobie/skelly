import { suspensionOf } from '@skelly/engine/vehicles';
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { carryOf } from '../src/debug/driveSpike/carDrawing.ts';
import type { CarModel } from '../src/debug/driveSpike/carModel.ts';
import { DRIVE_CAMERA_MODES, DriveCamera, type DriveCameraMode } from '../src/debug/driveSpike/driveCamera.ts';
import { DriveControls, type DriveKeys } from '../src/debug/driveSpike/driveControls.ts';
import type { DriveInput } from '../src/debug/driveSpike/driveInput.ts';
import { type Placement, PoseTrail } from '../src/debug/driveSpike/poseTrail.ts';
import { type CarPose, STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';

const NO_KEYS: DriveKeys = { throttle: false, brake: false, left: false, right: false, handbrake: false };
/** Well past any speed at which a key could pick a direction. */
const CRUISING = 10;
const CLOSE = 6;
/** Enough steps to settle any ramp the controls make. */
const LONG_HOLD_STEPS = Math.ceil(10 / STEP_SECONDS);

const held = (keys: Partial<DriveKeys>, steps: number, controls: DriveControls, speed = 0): DriveInput[] =>
  Array.from({ length: steps }, () => controls.step({ ...NO_KEYS, ...keys }, speed));

const turned = (yaw: number, pitch = 0, roll = 0): Quaternion =>
  new Quaternion().setFromEuler(new Euler(pitch, yaw, roll, 'YXZ'));

const poseAt = (position: Vector3, rotation: Quaternion): CarPose => ({
  position: { x: position.x, y: position.y, z: position.z },
  rotation: { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w },
  heading: 0,
  velocity: { x: 0, y: 0, z: 0 },
  speed: 0,
  angularSpeed: 0,
});

/** Where a camera at these look angles points, as the game's camera turns its −z axis. */
const lookDirection = ({ yaw, pitch, roll }: { yaw: number; pitch: number; roll: number }): Vector3 =>
  new Vector3(0, 0, -1).applyEuler(new Euler(pitch, yaw, roll, 'YXZ'));

const cameraUp = ({ yaw, pitch, roll }: { yaw: number; pitch: number; roll: number }): Vector3 =>
  new Vector3(0, 1, 0).applyEuler(new Euler(pitch, yaw, roll, 'YXZ'));

const forwardOf = (rotation: Quaternion): Vector3 => new Vector3(0, 0, 1).applyQuaternion(rotation);

describe('drive controls', () => {
  it('steers a little per step, reaches full lock when held and centres faster than it turned', () => {
    const controls = new DriveControls();
    const turning = held({ right: true }, LONG_HOLD_STEPS, controls).map(({ steer }) => steer);
    const centring = held({}, LONG_HOLD_STEPS, controls).map(({ steer }) => steer);

    expect(turning[0]).toBeGreaterThan(0);
    expect(turning[0]).toBeLessThan(1);
    expect(turning.at(-1)).toBe(1);
    expect(centring.at(-1)).toBe(0);
    expect(centring.indexOf(0)).toBeLessThan(turning.indexOf(1));
  });

  it('turns the other way at the turning rate once the wheel passes centre', () => {
    const controls = new DriveControls();
    held({ right: true }, LONG_HOLD_STEPS, controls);
    const across = held({ left: true }, LONG_HOLD_STEPS, controls).map(({ steer }) => steer);
    const fresh = held({ left: true }, LONG_HOLD_STEPS, new DriveControls()).map(({ steer }) => steer);
    const pastCentre = across.findIndex((steer) => steer < 0);

    expect(across.at(-1)).toBe(-1);
    expect(across[pastCentre + 1]! - across[pastCentre]!).toBeCloseTo(fresh[1]! - fresh[0]!, CLOSE);
  });

  it('brakes with the brake key while moving and selects reverse with it only once nearly stopped', () => {
    const controls = new DriveControls();
    const braking = controls.step({ ...NO_KEYS, brake: true }, CRUISING);
    const reversing = controls.step({ ...NO_KEYS, brake: true }, 0);

    expect(braking).toMatchObject({ throttle: 0, brake: 1, reverse: false });
    expect(reversing).toMatchObject({ throttle: 1, brake: 0, reverse: true });
  });

  it('brakes a reversing car with the throttle key and selects forward with it only once nearly stopped', () => {
    const controls = new DriveControls();
    controls.step({ ...NO_KEYS, brake: true }, 0);
    const braking = controls.step({ ...NO_KEYS, throttle: true }, -CRUISING);
    const forward = controls.step({ ...NO_KEYS, throttle: true }, 0);

    expect(braking).toMatchObject({ throttle: 0, brake: 1, reverse: true });
    expect(forward).toMatchObject({ throttle: 1, brake: 0, reverse: false });
  });

  it('centres the wheel and selects forward on reset', () => {
    const controls = new DriveControls();
    held({ brake: true, left: true }, LONG_HOLD_STEPS, controls);
    controls.reset();

    expect(controls.step(NO_KEYS, 0)).toMatchObject({ steer: 0, reverse: false });
  });
});

describe('pose trail', () => {
  const start = new Vector3(1, 2, 3);
  const rotation = turned(Math.PI / 2);
  const moved = start.clone().addScaledVector(forwardOf(rotation), 0.5);

  it('draws the start of the last step at share 0 and where the step left the car at share 1', () => {
    const trail = new PoseTrail();
    trail.record(poseAt(start.clone().addScaledVector(forwardOf(rotation), -0.5), rotation));
    trail.record(poseAt(start, rotation));

    expect(trail.drawn(poseAt(moved, rotation), 0).position.distanceTo(start)).toBeCloseTo(0, CLOSE);
    expect(trail.drawn(poseAt(moved, rotation), 1).position.distanceTo(moved)).toBeCloseTo(0, CLOSE);
  });

  it('reads speed along the car’s own forward axis, negative when it rolls backwards', () => {
    const forwards = new PoseTrail();
    forwards.record(poseAt(start, rotation));
    forwards.record(poseAt(moved, rotation));
    const backwards = new PoseTrail();
    backwards.record(poseAt(moved, rotation));
    backwards.record(poseAt(start, rotation));

    expect(forwards.forwardSpeed()).toBeCloseTo(0.5 / STEP_SECONDS, CLOSE);
    expect(backwards.forwardSpeed()).toBeCloseTo(-0.5 / STEP_SECONDS, CLOSE);
  });
});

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

describe('car drawing', () => {
  const wheels: CarModel['wheels'] = [
    {
      fittingId: 'wheel',
      axle: [0.8, 0.3, 1.2],
      rollingRadiusMetres: 0.3,
      widthMetres: 0.2,
      massKg: 20,
      tyre: { longitudinal: { friction: 1, peakSlip: 0.1 }, lateral: { friction: 1, peakSlip: 0.1 } },
      spins: true,
      steered: true,
      leg: undefined,
      sprung: true,
    },
  ];
  const car = { wheels, beams: [] };
  const parked = { position: [20, 4, 7] as const, yaw: 1.1 };
  const drawn: Placement = { position: new Vector3(25, 6, 3), rotation: turned(-0.4, 0.2, 0.1) };
  const parkedPoint = (local: Vector3): Vector3 =>
    local
      .clone()
      .applyAxisAngle(new Vector3(0, 1, 0), parked.yaw)
      .add(new Vector3(...parked.position));
  const drawnPoint = (local: Vector3): Vector3 => local.clone().applyQuaternion(drawn.rotation).add(drawn.position);

  it('carries any point of the parked build to the same point of the car at its drawn pose', () => {
    const { body } = carryOf(parked, drawn, car, []);
    const local = new Vector3(-0.7, 1.3, 2.1);

    expect(parkedPoint(local).applyMatrix4(body).distanceTo(drawnPoint(local))).toBeCloseTo(0, CLOSE);
  });

  it('leaves a wheel at rest unmoved and keeps a turned wheel’s axle where its suspension puts it', () => {
    const rest = carryOf(parked, drawn, car, [
      { steerRadians: 0, spinRadians: 0, suspensionMetres: 0, inContact: true },
    ]);
    const lift = 0.05;
    const turnedWheel = carryOf(parked, drawn, car, [
      { steerRadians: 0.4, spinRadians: 2, suspensionMetres: lift, inContact: true },
    ]);
    const axle = new Vector3(...wheels[0]!.axle);
    const lifted = axle.clone().add(new Vector3(0, lift, 0));

    const unmoved = rest.parts.get('wheel')!.elements.map((value, index) => value - new Matrix4().elements[index]!);
    const turnedAxle = parkedPoint(axle).applyMatrix4(turnedWheel.parts.get('wheel')!);

    expect(Math.max(...unmoved.map(Math.abs))).toBeCloseTo(0, CLOSE);
    expect(turnedAxle.distanceTo(parkedPoint(lifted))).toBeCloseTo(0, CLOSE);
  });

  it('poses no wheel the contact model left out', () => {
    expect(carryOf(parked, drawn, car, []).parts.size).toBe(0);
  });

  it('draws a solid axle, and what rides on it, through both its wheels’ hubs', () => {
    const across = (x: number, fittingId: string) => ({ ...wheels[0]!, fittingId, axle: [x, 0.3, 1.2] as const });
    const axleCar = {
      wheels: [across(0.8, 'far'), across(-0.8, 'near')],
      beams: suspensionOf(
        [
          { id: 'axle', supportedBy: [], suspension: { kind: 'solid', articulationMetres: 0.4, springTrackMetres: 1 } },
          { id: 'strut', supportedBy: ['axle'] },
          { id: 'far', supportedBy: ['axle'] },
          { id: 'near', supportedBy: ['strut'] },
        ],
        [across(0.8, 'far'), across(-0.8, 'near')],
      ).beams,
    };
    const lifts = [0.12, -0.04];
    const { parts } = carryOf(
      parked,
      drawn,
      axleCar,
      lifts.map((suspensionMetres) => ({ steerRadians: 0, spinRadians: 0, suspensionMetres, inContact: true })),
    );
    const hub = (index: number) => new Vector3(...axleCar.wheels[index]!.axle);
    const drawnHub = (index: number) => parkedPoint(hub(index).add(new Vector3(0, lifts[index]!, 0)));
    const carriedHub = (id: string, index: number) => parkedPoint(hub(index)).applyMatrix4(parts.get(id)!);
    const middle = (a: Vector3, b: Vector3) => a.clone().add(b).multiplyScalar(0.5);
    const direction = (a: Vector3, b: Vector3) => a.clone().sub(b).normalize();

    for (const id of ['axle', 'strut']) {
      const [far, near] = [carriedHub(id, 0), carriedHub(id, 1)];
      expect(middle(far, near).distanceTo(middle(drawnHub(0), drawnHub(1)))).toBeCloseTo(0, CLOSE);
      expect(direction(far, near).distanceTo(direction(drawnHub(0), drawnHub(1)))).toBeCloseTo(0, CLOSE);
    }
  });
});
