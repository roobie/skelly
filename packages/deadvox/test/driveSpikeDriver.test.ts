import { DriveControls, type DriveKeys } from '@skelly/engine/input';
import {
  DOUBLE_PRESS_STEPS,
  SETTING_MAX_PERCENT,
  SETTING_MIN_PERCENT,
  SETTING_STEP_PERCENT,
  ThrottlePedal,
} from '@skelly/engine/internal/game/throttlePedal.ts';
import { type DriveInput, REVERSE_GEAR, suspensionOf } from '@skelly/engine/vehicles';
import { INDICATION_STOPS } from '@skelly/motion/indication';
import { type Motion, TURN_STOPS } from '@skelly/motion/motion';
import type { VehicleCarry } from '@skelly/presentation/debug';
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { type CabState, carryOf } from '../src/debug/driveSpike/carDrawing.ts';
import {
  type CarModel,
  gaugesOf,
  type PedalReading,
  pedalReadingOf,
  pedalsOf,
  steeringWheelsOf,
} from '../src/debug/driveSpike/carModel.ts';
import { DRIVE_CAMERA_MODES, DriveCamera, type DriveCameraMode } from '../src/debug/driveSpike/driveCamera.ts';
import { IDLE_INPUT, STRAIGHT_AHEAD } from '../src/debug/driveSpike/driveInput.ts';
import { sinCosOf } from '../src/debug/driveSpike/exactTrig.ts';
import { type Placement, PoseTrail } from '../src/debug/driveSpike/poseTrail.ts';
import { type CarPose, STEP_SECONDS } from '../src/debug/driveSpike/spikeWorld.ts';
import { LONG_HOLD_STEPS, NO_KEYS } from './driveSpikeKeys.ts';

const CLOSE = 6;
const held = (keys: Partial<DriveKeys>, steps: number, controls: DriveControls): DriveInput[] =>
  Array.from({ length: steps }, () => controls.step({ ...NO_KEYS, ...keys }));

/** The pedal's openings over `steps` steps with the throttle key held or not. */
const pedalSteps = (pedal: ThrottlePedal, keyHeld: boolean, steps: number): number[] =>
  Array.from({ length: steps }, () => pedal.step(keyHeld));

/** A pedal set below full, so a fully opened pedal is told from one at its setting. */
const loweredPedal = (): ThrottlePedal => {
  const pedal = new ThrottlePedal();
  pedal.lower();
  return pedal;
};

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

  it('keeps the brake key a brake at a standstill, selecting no gear', () => {
    const input = new DriveControls().step({ ...NO_KEYS, brake: true });

    expect(input).toMatchObject({ throttle: 0, brake: 1 });
    expect(input.shift).toBeUndefined();
  });

  it('sends a shift with the next step alone, the last one asked for', () => {
    const controls = new DriveControls();
    controls.shift(2);
    controls.shift(REVERSE_GEAR);

    expect(controls.step(NO_KEYS).shift).toBe(REVERSE_GEAR);
    expect(controls.step(NO_KEYS).shift).toBeUndefined();
  });

  it('sends a change of range from its key with the next step alone', () => {
    const controls = new DriveControls();
    expect(controls.press('drive.range')).toBe(true);

    expect(controls.step(NO_KEYS).changeRange).toBe(true);
    expect(controls.step(NO_KEYS).changeRange).toBeUndefined();
  });

  it('centres the wheel, closes the pedal, forgets an unsent shift and a throttle press, and keeps the setting on reset', () => {
    const controls = new DriveControls();
    controls.press('drive.throttle-down');
    const setting = controls.throttleSettingPercent;
    controls.press('drive.throttle');
    held({ left: true, throttle: true }, LONG_HOLD_STEPS, controls);
    controls.shift(2);
    controls.press('drive.throttle');
    controls.reset();

    const input = controls.step(NO_KEYS);
    expect(input.steer).toBe(0);
    expect(input.shift).toBeUndefined();
    expect(input.throttle).toBe(0);
    expect(controls.throttleSettingPercent).toBe(setting);
    controls.press('drive.throttle');
    expect(held({ throttle: true }, LONG_HOLD_STEPS, controls).at(-1)?.throttle).toBe(setting / 100);
  });

  it('forgets a raise key pressed before a reset, so its release after a handoff steps nothing', () => {
    const controls = new DriveControls();
    controls.press('drive.throttle-down');
    const setting = controls.throttleSettingPercent;
    controls.press('drive.throttle-up');
    controls.reset();
    controls.release('drive.throttle-up');

    expect(controls.throttleSettingPercent).toBe(setting);
  });
});

describe('throttle pedal', () => {
  it('eases open to the setting while the key is held and springs shut sooner once it is let go', () => {
    const pedal = loweredPedal();
    const setting = pedal.settingPercent / 100;
    pedal.press();
    const opening = pedalSteps(pedal, true, LONG_HOLD_STEPS);
    const closing = pedalSteps(pedal, false, LONG_HOLD_STEPS);

    expect(opening[0]).toBeGreaterThan(0);
    expect(opening[0]).toBeLessThan(setting);
    expect(opening.at(-1)).toBe(setting);
    expect(opening.slice(opening.indexOf(setting)).every((value) => value === setting)).toBe(true);
    expect(closing.at(-1)).toBe(0);
    expect(closing.indexOf(0)).toBeLessThan(opening.indexOf(setting));
  });

  it('keeps the setting between its least and its greatest', () => {
    const pedal = new ThrottlePedal();
    const pastEitherEnd = (SETTING_MAX_PERCENT - SETTING_MIN_PERCENT) / SETTING_STEP_PERCENT + 1;
    for (let i = 0; i < pastEitherEnd; i++) {
      pedal.lower();
    }
    expect(pedal.settingPercent).toBe(SETTING_MIN_PERCENT);
    for (let i = 0; i < pastEitherEnd; i++) {
      pedal.raise();
    }
    expect(pedal.settingPercent).toBe(SETTING_MAX_PERCENT);
  });

  it('opens fully on a second press while held, and back to the setting after a release', () => {
    const pedal = loweredPedal();
    pedal.press();
    pedalSteps(pedal, true, 1);
    pedalSteps(pedal, false, 1);
    pedal.press();
    const full = pedalSteps(pedal, true, LONG_HOLD_STEPS);
    pedalSteps(pedal, false, LONG_HOLD_STEPS);
    pedal.press();
    const again = pedalSteps(pedal, true, LONG_HOLD_STEPS);

    expect(full.at(-1)).toBe(1);
    expect(again.at(-1)).toBe(pedal.settingPercent / 100);
  });

  it.each([
    { apart: 0, double: true },
    { apart: DOUBLE_PRESS_STEPS, double: true },
    { apart: DOUBLE_PRESS_STEPS + 1, double: false },
  ])('counts presses $apart steps apart as a double press: $double', ({ apart, double }) => {
    const pedal = loweredPedal();
    pedal.press();
    pedalSteps(pedal, false, apart);
    pedal.press();

    expect(pedalSteps(pedal, true, LONG_HOLD_STEPS).at(-1)).toBe(double ? 1 : pedal.settingPercent / 100);
  });

  it('counts no double press when the key is pressed again right after a hold longer than the window', () => {
    const pedal = loweredPedal();
    pedal.press();
    pedalSteps(pedal, true, DOUBLE_PRESS_STEPS + 1);
    pedalSteps(pedal, false, 1);
    pedal.press();

    expect(pedalSteps(pedal, true, LONG_HOLD_STEPS).at(-1)).toBe(pedal.settingPercent / 100);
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

describe('car drawing', () => {
  const wheels: CarModel['wheels'] = [
    {
      fittingId: 'wheel',
      axle: [0.8, 0.3, 1.2],
      rollingRadiusMetres: 0.3,
      widthMetres: 0.2,
      massKg: 20,
      tyre: {
        longitudinal: { friction: 1, peakSlip: 0.1, relaxationMetres: 0.3 },
        lateral: { friction: 1, peakSlip: 0.1, relaxationMetres: 0.3 },
      },
      spins: true,
      steered: true,
      leg: undefined,
      sprung: true,
    },
  ];
  const car = { wheels, beams: [], steeringWheels: [], pedals: [], gauges: [] };
  const cab = (steer: number, pedals: Partial<PedalReading> = {}, speed = 0): CabState => ({
    steer,
    pedals: { clutch: 0, brake: 0, throttle: 0, ...pedals },
    gauges: { speed },
  });
  const parked = { position: [20, 4, 7] as const, yaw: 1.1 };
  const drawn: Placement = { position: new Vector3(25, 6, 3), rotation: turned(-0.4, 0.2, 0.1) };
  const parkedPoint = (local: Vector3): Vector3 =>
    local
      .clone()
      .applyAxisAngle(new Vector3(0, 1, 0), parked.yaw)
      .add(new Vector3(...parked.position));
  const drawnPoint = (local: Vector3): Vector3 => local.clone().applyQuaternion(drawn.rotation).add(drawn.position);

  it('carries any point of the parked build to the same point of the car at its drawn pose', () => {
    const { body } = carryOf(parked, car)(drawn, [], cab(0));
    const local = new Vector3(-0.7, 1.3, 2.1);

    expect(parkedPoint(local).applyMatrix4(body).distanceTo(drawnPoint(local))).toBeCloseTo(0, CLOSE);
  });

  it('leaves a wheel at rest unmoved and keeps a turned wheel’s axle where its suspension puts it', () => {
    const carry = carryOf(parked, car);
    const rest = carry(
      drawn,
      [{ steer: STRAIGHT_AHEAD, spinRadians: 0, suspensionMetres: 0, inContact: true }],
      cab(0),
    );
    const unmoved = rest.parts.get('wheel')!.elements.map((value, index) => value - new Matrix4().elements[index]!);
    const lift = 0.05;
    const turnedWheel = carry(
      drawn,
      [{ steer: sinCosOf(0.4), spinRadians: 2, suspensionMetres: lift, inContact: true }],
      cab(-1),
    );
    const axle = new Vector3(...wheels[0]!.axle);
    const lifted = axle.clone().add(new Vector3(0, lift, 0));

    const turnedAxle = parkedPoint(axle).applyMatrix4(turnedWheel.parts.get('wheel')!);

    expect(Math.max(...unmoved.map(Math.abs))).toBeCloseTo(0, CLOSE);
    expect(turnedAxle.distanceTo(parkedPoint(lifted))).toBeCloseTo(0, CLOSE);
  });

  it('turns only a movable steering control about its column, clockwise for right up to its own lock', () => {
    const axis = { from: [1, 2, 3], to: [1, 3, 2] } as const;
    const motion = { stages: [{ kind: 'turn', axis, lock: 90, share: 1 }], stops: TURN_STOPS } as const;
    const fixed = { id: 'fixed', capabilities: ['steering_control'] } as const;
    const flap = { id: 'flap', capabilities: [], motion } as const;
    const steeringWheels = steeringWheelsOf([fixed, flap, { ...fixed, id: 'helm', motion }]);
    const hub = new Vector3(...axis.from);
    const top = hub.clone().add(new Vector3(0, 1, 1).normalize());
    const carry = carryOf(parked, { ...car, steeringWheels });
    const move = carry(drawn, [], cab(0)).parts.get('helm')!;
    for (const steer of [-1, -0.5, 0, 0.5, 1]) {
      const { parts } = carry(drawn, [], cab(steer));
      expect(parts.get('helm')).toBe(move);
      expect(parkedPoint(hub).applyMatrix4(move).distanceTo(parkedPoint(hub))).toBeCloseTo(0, CLOSE);
      const angle = (steer * Math.PI) / 2;
      const rim = hub.clone().lerp(top, Math.cos(angle));
      rim.x -= Math.sin(angle);
      expect(parkedPoint(top).applyMatrix4(move).distanceTo(parkedPoint(rim))).toBeCloseTo(0, CLOSE);
    }
    const without = { ...car, steeringWheels: steeringWheelsOf([fixed, flap]) };
    expect(carryOf(parked, without)(drawn, [], cab(1))).toEqual(carryOf(parked, car)(drawn, [], cab(0)));
  });

  it('poses no wheel the contact model left out', () => {
    const carry = carryOf(parked, car);
    const posed = carry(
      drawn,
      [{ steer: STRAIGHT_AHEAD, spinRadians: 1, suspensionMetres: 0, inContact: true }],
      cab(0),
    );
    expect(posed.parts.has('wheel')).toBe(true);
    expect(carry(drawn, [], cab(0)).parts.size).toBe(0);
  });

  /** A part on one hinge through `pin` about x, which lifts a point ahead of the pin as its clock runs. */
  const hinged = (angle: number, stops: Motion['stops']): Motion => ({
    stages: [{ kind: 'hinge', axis: { from: [0, 1, 1], to: [1, 1, 1] }, angle, share: 1 }],
    stops,
  });
  const pin = new Vector3(0, 1, 1);
  const tip = new Vector3(0, 1, 1.5);
  /**
   * Where the carry draws `tip` of part `id`, as an angle in degrees about the hinge from where it rests: positive the
   * way the hinge opens, and negative against it, so a part posed past either end of a travel under half a turn shows.
   */
  const tipDegrees = (posed: VehicleCarry, id: string): number => {
    const moved = parkedPoint(tip).applyMatrix4(posed.parts.get(id)!).sub(parkedPoint(pin));
    const rest = parkedPoint(tip).sub(parkedPoint(pin));
    const hingeAxis = parkedPoint(pin.clone().add(new Vector3(1, 0, 0))).sub(parkedPoint(pin));
    return (Math.atan2(hingeAxis.dot(rest.clone().cross(moved)), rest.dot(moved)) * 180) / Math.PI;
  };

  it('presses each pedal as far down as its own reading, from rest at none to pressed when floored', () => {
    const pressing = {
      stops: [
        { name: 'rest', clock: 0 },
        { name: 'pressed', clock: 1 },
      ],
    } as const;
    const pedals = pedalsOf([
      { id: 'brake', capabilities: ['brake_control'], motion: hinged(25, pressing.stops) },
      { id: 'throttle', capabilities: ['throttle_control'], motion: hinged(15, pressing.stops) },
      { id: 'clutch', capabilities: ['clutch_control'], motion: hinged(30, pressing.stops) },
      { id: 'flap', capabilities: [], motion: hinged(40, pressing.stops) },
    ]);
    const carry = carryOf(parked, { ...car, pedals });
    const at = (reading: Partial<PedalReading>) => {
      const posed = carry(drawn, [], cab(0, reading));
      return Object.fromEntries(['brake', 'throttle', 'clutch'].map((id) => [id, tipDegrees(posed, id)]));
    };

    expect(pedals.map(({ fittingId }) => fittingId)).toEqual(['brake', 'throttle', 'clutch']);
    for (const angle of Object.values(at({}))) {
      expect(angle).toBeCloseTo(0, CLOSE);
    }
    const floored = at({ brake: 1, throttle: 1 });
    expect(floored.brake).toBeCloseTo(25, CLOSE);
    expect(floored.throttle).toBeCloseTo(15, CLOSE);
    expect(floored.clutch).toBeCloseTo(0, CLOSE);
    const halfBrake = at({ brake: 0.5 });
    expect(halfBrake.brake).toBeCloseTo(12.5, CLOSE);
    expect(halfBrake.throttle).toBeCloseTo(0, CLOSE);
    const clutchOut = at({ clutch: 1 });
    expect(clutchOut.clutch).toBeCloseTo(30, CLOSE);
    expect(clutchOut.brake).toBeCloseTo(0, CLOSE);
  });

  it('holds the clutch pedal down as far as the drive has the clutch out, and up on a build with no drive', () => {
    const drive = { gear: 2, revs: 2000, stalled: false, torques: [] };
    expect(pedalReadingOf(IDLE_INPUT, { ...drive, clutchEngagement: 0 }).clutch).toBe(1);
    expect(pedalReadingOf(IDLE_INPUT, { ...drive, clutchEngagement: 0.25 }).clutch).toBe(0.75);
    expect(pedalReadingOf(IDLE_INPUT, { ...drive, clutchEngagement: 1 }).clutch).toBe(0);
    expect(pedalReadingOf(IDLE_INPUT, undefined).clutch).toBe(0);
    expect(pedalReadingOf({ ...IDLE_INPUT, brake: 0.4, throttle: 0.6 }, undefined)).toMatchObject({
      brake: 0.4,
      throttle: 0.6,
    });
  });

  it('stands a needle at what its dial shows of the car’s speed, on its stops beyond either end of the dial', () => {
    const indicates = {
      quantity: 'speed',
      unit: 'km/h',
      scale: [
        { value: 0, clock: 0 },
        { value: 120, clock: 1 },
      ],
    } as const;
    const gauges = gaugesOf([
      { id: 'needle', motion: hinged(160, INDICATION_STOPS), indicates },
      { id: 'flap', motion: hinged(40, INDICATION_STOPS) },
    ]);
    const carry = carryOf(parked, { ...car, gauges });
    const needleAt = (kilometresPerHour: number) =>
      tipDegrees(carry(drawn, [], cab(0, {}, kilometresPerHour / 3.6)), 'needle');

    expect(gauges.map(({ fittingId }) => fittingId)).toEqual(['needle']);
    expect(needleAt(0)).toBeCloseTo(0, CLOSE);
    expect(needleAt(60), 'half the dial').toBeCloseTo(80, CLOSE);
    expect(needleAt(90), 'three quarters of it').toBeCloseTo(120, CLOSE);
    expect(needleAt(200), 'past full scale').toBeCloseTo(160, CLOSE);
    expect(needleAt(-20), 'astern').toBeCloseTo(0, CLOSE);
  });

  it('draws a solid axle, and what rides on it, through both its wheels’ hubs', () => {
    const across = (x: number, fittingId: string) => ({ ...wheels[0]!, fittingId, axle: [x, 0.3, 1.2] as const });
    const axleCar = {
      steeringWheels: [],
      pedals: [],
      gauges: [],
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
    const poses = lifts.map((suspensionMetres) => ({
      steer: STRAIGHT_AHEAD,
      spinRadians: 0,
      suspensionMetres,
      inContact: true,
    }));
    const { parts } = carryOf(parked, axleCar)(drawn, poses, cab(0));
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
