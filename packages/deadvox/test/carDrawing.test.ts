import { sinCosOf } from '@skelly/engine/math';
import { type CarModel, IDLE_INPUT, STRAIGHT_AHEAD, suspensionOf } from '@skelly/engine/vehicles';
import { INDICATION_STOPS } from '@skelly/motion/indication';
import { type Motion, TURN_STOPS } from '@skelly/motion/motion';
import type { VehicleCarry } from '@skelly/presentation/debug';
import {
  gaugesOf,
  type PedalReading,
  pedalReadingOf,
  pedalsOf,
  steeringWheelsOf,
} from '@skelly/presentation/internal/vehicle/cab.ts';
import type { CabState } from '@skelly/presentation/internal/vehicle/carDrawing.ts';
import { carryOf, drawnAt, type Placement } from '@skelly/presentation/vehicles';
import { Euler, Matrix4, Quaternion, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import type { CarPose } from './vehicleBench.ts';

const CLOSE = 6;

const turned = (yaw: number, pitch = 0, roll = 0): Quaternion =>
  new Quaternion().setFromEuler(new Euler(pitch, yaw, roll, 'YXZ'));

const poseAt = (position: Vector3, rotation: Quaternion): CarPose => ({
  position: { x: position.x, y: position.y, z: position.z },
  rotation: { x: rotation.x, y: rotation.y, z: rotation.z, w: rotation.w },
  heading: 0,
  velocity: { x: 0, y: 0, z: 0 },
  speed: 0,
  angularSpeed: 0,
  angularVelocity: { x: 0, y: 0, z: 0 },
});

const forwardOf = (rotation: Quaternion): Vector3 => new Vector3(0, 0, 1).applyQuaternion(rotation);

describe('a car drawn part way through a step', () => {
  const start = new Vector3(1, 2, 3);
  const rotation = turned(Math.PI / 2);
  const moved = start.clone().addScaledVector(forwardOf(rotation), 0.5);

  it('draws the start of the step at share 0 and where the step left the car at share 1', () => {
    const step = { from: poseAt(start, rotation), pose: poseAt(moved, rotation) };

    expect(drawnAt({ ...step, share: 0 }).position.distanceTo(start)).toBeCloseTo(0, CLOSE);
    expect(drawnAt({ ...step, share: 1 }).position.distanceTo(moved)).toBeCloseTo(0, CLOSE);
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
    // biome-ignore lint/style/useNamingConvention: the released quantity's name.
    gauges: { speed, fuel_level: 0 },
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

  it('holds the clutch pedal down as far as the drive has the clutch out', () => {
    expect(pedalReadingOf(IDLE_INPUT, 0).clutch).toBe(1);
    expect(pedalReadingOf(IDLE_INPUT, 0.25).clutch).toBe(0.75);
    expect(pedalReadingOf(IDLE_INPUT, 1).clutch).toBe(0);
    expect(pedalReadingOf({ ...IDLE_INPUT, brake: 0.4, throttle: 0.6 }, 1)).toMatchObject({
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
