import { REVERSE_GEAR } from '@skelly/engine/vehicles';
import { Quaternion, Vector3 } from 'three';
import type { RevoluteImpulseJoint } from '../../core/rapier.ts';
import type { WheelFitting } from './carModel.ts';
import type { ContactContext, ContactModel } from './contactModel.ts';
import { type DriveInput, STRAIGHT_AHEAD, type WheelPose } from './driveInput.ts';
import { STEP_SECONDS } from './spikeWorld.ts';
import { LEFT } from './vehicleFrame.ts';
import { driveEffort } from './wheelDrive.ts';

const TUNING = {
  topSpeed: 10,
  reverseTopSpeed: 4,
  /** How hard a driven wheel's motor holds its target speed, and how hard any wheel's brake holds it still. */
  motorFactor: 4000,
  brakeFactor: 6000,
  maxMotorTorque: 6000,
  friction: 1.2,
  /** Solver passes within each iteration, while this model is active: its light wheels on a heavy hull gain energy at the default. */
  internalPgsIterations: 16,
} as const;

const QUARTER_TURN_ABOUT_Z = { x: 0, y: 0, z: Math.SQRT1_2, w: Math.SQRT1_2 };

/**
 * Wheels are in a collision group of their own and meet everything but each other: the stations of a track's belt
 * overlap their neighbours, and wheels that pushed each other apart would tear the belt.
 */
const WHEEL_GROUP = 0x00_02;
const WHEEL_COLLISION_GROUPS = (WHEEL_GROUP << 16) | (0xff_ff & ~WHEEL_GROUP);

/**
 * A probe, not a driving model: each wheel a cylinder body on a revolute joint to the hull, spun by a velocity motor.
 * It has no springs and no steering. What it answers is whether solid wheels climb, snag on or tunnel through a step
 * in the terrain colliders, which a ray cast model cannot show. The hull body keeps the whole car's mass, so each
 * wheel's mass counts twice.
 */
export const createJointedModel = ({ api, world, body, car }: ContactContext): ContactModel => {
  const { RigidBodyDesc, ColliderDesc, JointData } = api;
  const { x: qx, y: qy, z: qz, w: qw } = body.rotation();
  const q = new Quaternion(qx, qy, qz, qw);
  const position = new Vector3().copy(body.translation());
  const spins = car.wheels.map(() => 0);
  const { integrationParameters: solver } = world;
  const defaultPgsIterations = solver.numInternalPgsIterations;
  solver.numInternalPgsIterations = TUNING.internalPgsIterations;

  // The model drives no powertrain, so of the box it keeps only which way the driver last put it.
  let astern = false;
  const rigs = car.wheels.map((wheel) => {
    const { x, y, z } = new Vector3(...wheel.axle).applyQuaternion(q).add(position);
    const wheelBody = world.createRigidBody(
      RigidBodyDesc.dynamic().setTranslation(x, y, z).setRotation(body.rotation()).setCcdEnabled(true),
    );
    const collider = world.createCollider(
      ColliderDesc.cylinder(wheel.widthMetres / 2, wheel.rollingRadiusMetres)
        .setRotation(QUARTER_TURN_ABOUT_Z)
        .setMass(wheel.massKg)
        .setCollisionGroups(WHEEL_COLLISION_GROUPS)
        .setFriction(TUNING.friction),
      wheelBody,
    );
    const [ax, ay, az] = wheel.axle;
    const joint = world.createImpulseJoint(
      JointData.revolute({ x: ax, y: ay, z: az }, { x: 0, y: 0, z: 0 }, { x: 1, y: 0, z: 0 }),
      body,
      wheelBody,
      true,
    ) as RevoluteImpulseJoint;
    joint.setMotorMaxForce(TUNING.maxMotorTorque);
    // The hull carries no wheel boxes, but a wheel still overlaps its arch, so the pair must not push each other apart.
    joint.setContactsEnabled(false);
    return { wheel, wheelBody, collider, joint };
  });

  /** A pair whose boxes overlap may still have no contact points, so only a manifold with points counts. */
  const touches = (collider: (typeof rigs)[number]['collider']): boolean => {
    let touching = false;
    world.contactPairsWith(collider, (other) => {
      world.contactPair(collider, other, (manifold) => {
        touching ||= manifold.numContacts() > 0;
      });
    });
    return touching;
  };

  /** The motor's target and strength: a brake holds the wheel still, a driven wheel chases the throttle's speed. */
  const motorFor = (wheel: WheelFitting, input: DriveInput): readonly [number, number] => {
    if (input.brake > 0 || input.handbrake) {
      return [0, TUNING.brakeFactor];
    }
    const effort = driveEffort(wheel, input, astern);
    // A lifted throttle coasts, as it does under the other models, rather than braking.
    if (effort === 0) {
      return [0, 0];
    }
    // The gear is the driver's, not the wheel's: a track run backwards to turn the build runs as fast as the other.
    const top = astern ? TUNING.reverseTopSpeed : TUNING.topSpeed;
    return [(effort * top) / wheel.rollingRadiusMetres, TUNING.motorFactor];
  };

  return {
    step(input: DriveInput) {
      if (input.shift !== undefined) {
        astern = input.shift === REVERSE_GEAR;
      }
      for (const { wheel, joint } of rigs) {
        joint.configureMotorVelocity(...motorFor(wheel, input));
      }
      const { x, y, z, w } = body.rotation();
      const axis = LEFT.clone().applyQuaternion(new Quaternion(x, y, z, w));
      const hullSpin = new Vector3().copy(body.angvel());
      rigs.forEach(({ wheelBody }, index) => {
        const relative = new Vector3().copy(wheelBody.angvel()).sub(hullSpin);
        spins[index] = spins[index]! + relative.dot(axis) * STEP_SECONDS;
      });
    },
    wheelPoses(): readonly WheelPose[] {
      return rigs.map(({ collider }, index) => ({
        steer: STRAIGHT_AHEAD,
        spinRadians: spins[index]!,
        suspensionMetres: 0,
        inContact: touches(collider),
      }));
    },
    dispose() {
      solver.numInternalPgsIterations = defaultPgsIterations;
      for (const { wheelBody } of rigs) {
        world.removeRigidBody(wheelBody);
      }
    },
  };
};
