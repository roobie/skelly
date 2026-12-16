import { SOFT_CCD_PREDICTION_METRES } from '@skelly/engine/vehicles';
import type { Body } from '@skelly/engine/world';
import {
  type ImpactApi,
  type ImpactBody,
  type ImpactCollider,
  type ImpactWorld,
  PARTICIPANT_GROUPS,
} from './groups.ts';

type Vec3 = readonly [number, number, number];

/** A participant's body in the vehicle world: a dynamic box that carries the participant's content mass. */
export interface BodyProxy {
  readonly body: ImpactBody;
  readonly collider: ImpactCollider;
  /** The fixed body and joint of a bear trap's hold, while one holds the participant. */
  hold: { readonly fixed: ImpactBody; readonly joint: ReturnType<ImpactWorld['createImpulseJoint']> } | undefined;
}

/** The centre of an engine body's box in metres, from its base centre in blocks. */
export const centreMetres = (body: Body, blockSize: number): Vec3 => [
  body.pos[0] * blockSize,
  (body.pos[1] + body.height / 2) * blockSize,
  body.pos[2] * blockSize,
];

/** Makes a participant's proxy at its engine place. Locomotion, gravity and sleep are the engine's, never the solver's. */
export const createProxy = (
  { api, world, blockSize }: { api: ImpactApi; world: ImpactWorld; blockSize: number },
  body: Body,
  massKg: number,
): BodyProxy => {
  const [x, y, z] = centreMetres(body, blockSize);
  const rigid = world.createRigidBody(
    api.RigidBodyDesc.dynamic()
      .setTranslation(x, y, z)
      .lockRotations()
      .setGravityScale(0)
      .setCanSleep(false)
      .setCcdEnabled(false)
      .setSoftCcdPrediction(SOFT_CCD_PREDICTION_METRES)
      .setAdditionalMass(massKg),
  );
  const collider = world.createCollider(
    api.ColliderDesc.cuboid(
      body.halfWidth * blockSize,
      (body.height / 2) * blockSize,
      (body.halfDepth ?? body.halfWidth) * blockSize,
    )
      .setDensity(0)
      .setRestitution(0)
      // The engine owns a body's friction with the ground, as the deceleration of its contact velocity; a solver
      // friction on top would slow a pushed body twice, by an amount that depends on the substep it lands in.
      .setFriction(0)
      .setFrictionCombineRule(api.CoefficientCombineRule.Min)
      .setCollisionGroups(PARTICIPANT_GROUPS),
    rigid,
  );
  return { body: rigid, collider, hold: undefined };
};

/** A proxy as a saved vehicle world knows it, by solver handle. */
export interface ProxyBinding {
  readonly body: number;
  readonly collider: number;
  readonly hold: { readonly fixed: number; readonly joint: number } | undefined;
}

export const bindingOf = ({ body, collider, hold }: BodyProxy): ProxyBinding => ({
  body: body.handle,
  collider: collider.handle,
  hold: hold && { fixed: hold.fixed.handle, joint: hold.joint.handle },
});

/** The proxy a restored world already holds, with its hold: nothing is created. */
export const proxyFrom = (world: ImpactWorld, { body, collider, hold }: ProxyBinding): BodyProxy => ({
  body: world.getRigidBody(body),
  collider: world.getCollider(collider),
  hold: hold && { fixed: world.getRigidBody(hold.fixed), joint: world.getImpulseJoint(hold.joint) },
});

export const removeProxy = (world: ImpactWorld, proxy: BodyProxy): void => {
  release(world, proxy);
  world.removeRigidBody(proxy.body);
};

/** Fixes the proxy where it stands, by a joint to a fixed body: the stand-in for a trap that holds it. */
export const holdProxy = (api: ImpactApi, world: ImpactWorld, proxy: BodyProxy): void => {
  if (proxy.hold) {
    return;
  }
  const { x, y, z } = proxy.body.translation();
  const fixed = world.createRigidBody(api.RigidBodyDesc.fixed().setTranslation(x, y, z));
  const origin = { x: 0, y: 0, z: 0 };
  const turn = { x: 0, y: 0, z: 0, w: 1 };
  const joint = world.createImpulseJoint(api.JointData.fixed(origin, turn, origin, turn), fixed, proxy.body, true);
  proxy.hold = { fixed, joint };
};

/** Lets go of a held proxy. */
export const release = (world: ImpactWorld, proxy: BodyProxy): void => {
  if (proxy.hold) {
    world.removeImpulseJoint(proxy.hold.joint, true);
    world.removeRigidBody(proxy.hold.fixed);
    proxy.hold = undefined;
  }
};

/** Puts the proxy at the engine body's place with `velocity` in metres a second, ready for the solve. */
export const placeProxy = (proxy: BodyProxy, body: Body, blockSize: number, velocity: Vec3): void => {
  const [x, y, z] = centreMetres(body, blockSize);
  proxy.body.setTranslation({ x, y, z }, true);
  proxy.body.setLinvel({ x: velocity[0], y: velocity[1], z: velocity[2] }, true);
};
