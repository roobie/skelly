import { clamp } from './bodyFrame.ts';
import { type ContactContext, type ContactModel, MAX_STEER_RADIANS } from './contactModel.ts';
import type { DriveInput, WheelPose } from './driveInput.ts';

/** The suspension's own choices; what a car weighs and where its weight sits come from the build. */
const TUNING = {
  suspensionHz: 2,
  /** 1 is critically damped. */
  dampingRatio: 0.7,
  /** A spring has this much room to extend beyond where the parked wheel sits, before the wheel leaves the ground. */
  extensionMetres: 0.15,
  /** And this much to compress. */
  compressionMetres: 0.2,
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

const GRAVITY = 9.81;
const DOWN = { x: 0, y: -1, z: 0 };
/** Rapier turns a wheel about this axis; the vehicle frame has its left on +x, so a wheel's own right-hand axis is -x. */
const AXLE = { x: -1, y: 0, z: 0 };

/**
 * How much of the car's weight each wheel carries, from where the build's centre of mass sits between the axles: the
 * front and rear groups split it by the lever arms, and a group's wheels share its load evenly.
 */
const wheelLoads = (axleZ: readonly number[], centreZ: number, massKg: number): number[] => {
  const meanZ = axleZ.reduce((sum, z) => sum + z, 0) / axleZ.length;
  const front = axleZ.filter((z) => z >= meanZ);
  const rear = axleZ.filter((z) => z < meanZ);
  if (rear.length === 0) {
    return axleZ.map(() => massKg / axleZ.length);
  }
  const frontZ = front.reduce((sum, z) => sum + z, 0) / front.length;
  const rearZ = rear.reduce((sum, z) => sum + z, 0) / rear.length;
  const frontShare = clamp((centreZ - rearZ) / (frontZ - rearZ), 0, 1);
  return axleZ.map((z) =>
    z >= meanZ ? (massKg * frontShare) / front.length : (massKg * (1 - frontShare)) / rear.length,
  );
};

/**
 * The car on Rapier's ray-cast vehicle controller: one dynamic body, a spring-damper ray per wheel and tyre friction at
 * the contact. Each spring is sized to the load its wheel carries, so the heavier end sits no lower and rings no slower,
 * and the controller's friction then lets the weight placement show in how the car grips and turns. Steering, drive
 * and braking follow each wheel's `steered` and `driven` roles read from the build. A car with no throttle, brake or
 * handbrake is held by a parking brake, so it does not roll off a slope.
 */
export const createRaycastModel = ({ world, body, car }: ContactContext): ContactModel => {
  const controller = world.createVehicleController(body);
  const loads = wheelLoads(
    car.wheels.map(({ axle }) => axle[2]),
    car.centreOfMass[2],
    car.massKg,
  );
  const driven = car.wheels.filter(({ driven: isDriven }) => isDriven).length;
  const sag = GRAVITY / (2 * Math.PI * TUNING.suspensionHz) ** 2;
  const rest = sag + TUNING.extensionMetres;
  const steerAngles = car.wheels.map(() => 0);

  car.wheels.forEach(({ axle, rollingRadiusMetres }, index) => {
    // The ray starts above the axle by the spring's length at the parked sag, so the hub rests at the axle.
    controller.addWheel({ x: axle[0], y: axle[1] + rest - sag, z: axle[2] }, DOWN, AXLE, rest, rollingRadiusMetres);
    // The controller multiplies a spring's force by the chassis mass, so these are per unit of it.
    const stiffness = (2 * Math.PI * TUNING.suspensionHz) ** 2 * (loads[index]! / car.massKg);
    const damping = 2 * TUNING.dampingRatio * Math.sqrt(stiffness);
    controller.setWheelSuspensionStiffness(index, stiffness);
    controller.setWheelSuspensionCompression(index, damping);
    controller.setWheelSuspensionRelaxation(index, damping);
    controller.setWheelMaxSuspensionTravel(index, rest + TUNING.compressionMetres);
    controller.setWheelMaxSuspensionForce(index, loads[index]! * GRAVITY * 4);
    controller.setWheelFrictionSlip(index, TUNING.frictionSlip);
  });

  return {
    step(input: DriveInput) {
      const direction = input.reverse ? -1 : 1;
      const held = input.throttle === 0 && input.brake === 0 && !input.handbrake;
      const top = direction > 0 ? TUNING.topSpeed : TUNING.reverseTopSpeed;
      const pulling = input.throttle * direction * controller.currentVehicleSpeed() < top;
      // The controller's impulses do not wake a chassis that slept while parked.
      if (!held) {
        body.wakeUp();
      }
      car.wheels.forEach((wheel, index) => {
        const share = loads[index]!;
        const thrust =
          wheel.driven && pulling
            ? (input.throttle * direction * TUNING.engineAccel * car.massKg) / Math.max(1, driven)
            : 0;
        const brake = Math.max(
          input.brake * TUNING.brakeDecel,
          input.handbrake && wheel.driven ? TUNING.handbrakeDecel : 0,
          held ? TUNING.parkingDecel : 0,
        );
        steerAngles[index] = wheel.steered ? -input.steer * MAX_STEER_RADIANS : 0;
        controller.setWheelEngineForce(index, thrust);
        controller.setWheelBrake(index, brake * share);
        controller.setWheelSteering(index, steerAngles[index]!);
      });
      controller.updateVehicle(world.timestep);
    },
    wheelPoses(): readonly WheelPose[] {
      return car.wheels.map((_, index) => ({
        steerRadians: steerAngles[index]!,
        spinRadians: controller.wheelRotation(index) ?? 0,
        suspensionMetres: rest - (controller.wheelSuspensionLength(index) ?? rest) - sag,
      }));
    },
    dispose() {
      world.removeVehicleController(controller);
    },
  };
};
