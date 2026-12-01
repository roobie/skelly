import { Quaternion, Vector3 } from 'three';
import { type ContactContext, type ContactModel, MAX_STEER_RADIANS } from './contactModel.ts';
import { type DriveInput, isIdle, type WheelPose } from './driveInput.ts';
import { FORWARD, GRAVITY, staticLoadShares } from './vehicleFrame.ts';

/**
 * The suspension's own choices; what a car weighs and where its weight sits come from the build.
 *
 * @internal Exported for tests, which hold the model to the deceleration and top speed it states.
 */
export const RAYCAST_TUNING = {
  suspensionHz: 2,
  /** 1 is critically damped. */
  dampingRatio: 0.7,
  /** The spring's length with the car parked: the hub hangs this far below where the ray starts. */
  parkedLengthMetres: 0.15,
  /** The most a spring pushes, as a multiple of the weight it carries. */
  peakForceFactor: 4,
  frictionSlip: 8,
  /** Drive force, as acceleration at full throttle for the whole car spread over its driven wheels. */
  engineAccel: 5,
  /** The engine stops pulling at this speed along the nose; drag is not modelled. */
  topSpeed: 10,
  reverseTopSpeed: 4,
  brakeDecel: 10,
  /** The wheels' brake at rest, so an idle car on a slope is held by its brakes rather than left to roll. */
  parkingDecel: 6,
  handbrakeDecel: 8,
} as const;

const DOWN = { x: 0, y: -1, z: 0 };
/** Rapier turns a wheel about this axis; the vehicle frame has its left on +x, so a wheel's own right-hand axis is -x. */
const AXLE = { x: -1, y: 0, z: 0 };

/**
 * The car on Rapier's ray-cast vehicle controller: one dynamic body, a spring-damper ray per wheel and tyre friction at
 * the contact. Each spring is sized to the load its wheel carries, so the heavier end sits no lower and rings no slower,
 * and the controller's friction then lets the weight placement show in how the car grips and turns. Steering, drive
 * and braking follow each wheel's `steered` and `driven` roles read from the build. A car with no throttle, brake or
 * handbrake is held by a parking brake, so it does not roll off a slope.
 */
export const createRaycastModel = ({ world, body, car }: ContactContext): ContactModel => {
  const controller = world.createVehicleController(body);
  const shares = staticLoadShares(
    car.wheels.map(({ axle }) => axle),
    car.centreOfMass,
  );
  const driven = car.wheels.filter(({ driven: isDriven }) => isDriven).length;
  const omega = 2 * Math.PI * RAYCAST_TUNING.suspensionHz;
  // A spring's length is its rest length less this sag under its share of the weight; the ray reaches no further than
  // the rest length, so a wheel can extend by the sag and no more before it leaves the ground.
  const sag = GRAVITY / omega ** 2;
  const rest = sag + RAYCAST_TUNING.parkedLengthMetres;
  const steerAngles = car.wheels.map(() => 0);

  car.wheels.forEach(({ axle, rollingRadiusMetres }, index) => {
    const share = shares[index]!;
    controller.addWheel(
      { x: axle[0], y: axle[1] + RAYCAST_TUNING.parkedLengthMetres, z: axle[2] },
      DOWN,
      AXLE,
      rest,
      rollingRadiusMetres,
    );
    // The controller multiplies a spring's and a damper's force by the chassis mass, so these are per unit of it.
    const damping = 2 * RAYCAST_TUNING.dampingRatio * omega * share;
    controller.setWheelSuspensionStiffness(index, omega ** 2 * share);
    controller.setWheelSuspensionCompression(index, damping);
    controller.setWheelSuspensionRelaxation(index, damping);
    controller.setWheelMaxSuspensionForce(index, share * car.massKg * GRAVITY * RAYCAST_TUNING.peakForceFactor);
    controller.setWheelFrictionSlip(index, RAYCAST_TUNING.frictionSlip);
  });

  return {
    step(input: DriveInput) {
      const direction = input.reverse ? -1 : 1;
      const held = isIdle(input);
      const top = direction > 0 ? RAYCAST_TUNING.topSpeed : RAYCAST_TUNING.reverseTopSpeed;
      // The controller's own speed flips sign while the car drives straight, so the speed along the nose is read here.
      const { x, y, z, w } = body.rotation();
      const nose = FORWARD.clone().applyQuaternion(new Quaternion(x, y, z, w));
      const pulling = direction * new Vector3().copy(body.linvel()).dot(nose) < top;
      // The controller's impulses do not wake a chassis that slept while parked.
      if (!held) {
        body.wakeUp();
      }
      car.wheels.forEach((wheel, index) => {
        const load = shares[index]! * car.massKg;
        const thrust =
          wheel.driven && pulling
            ? (input.throttle * direction * RAYCAST_TUNING.engineAccel * car.massKg) / Math.max(1, driven)
            : 0;
        const decel = Math.max(
          input.brake * RAYCAST_TUNING.brakeDecel,
          input.handbrake && wheel.driven ? RAYCAST_TUNING.handbrakeDecel : 0,
          held ? RAYCAST_TUNING.parkingDecel : 0,
        );
        steerAngles[index] = wheel.steered ? -input.steer * MAX_STEER_RADIANS : 0;
        controller.setWheelEngineForce(index, thrust);
        // A wheel's brake is the most impulse it may apply in one step, so a deceleration is its force times the step.
        controller.setWheelBrake(index, decel * load * world.timestep);
        controller.setWheelSteering(index, steerAngles[index]!);
      });
      controller.updateVehicle(world.timestep);
    },
    wheelPoses(): readonly WheelPose[] {
      return car.wheels.map((_, index) => ({
        steerRadians: steerAngles[index]!,
        spinRadians: controller.wheelRotation(index) ?? 0,
        suspensionMetres: RAYCAST_TUNING.parkedLengthMetres - (controller.wheelSuspensionLength(index) ?? rest),
        inContact: controller.wheelIsInContact(index),
      }));
    },
    dispose() {
      world.removeVehicleController(controller);
    },
  };
};
