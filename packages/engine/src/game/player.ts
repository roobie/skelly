// The player's body and movement, specified in metres and converted to blocks.

import { claimed } from '../core/capabilities.ts';
import type { Registry } from '../core/content.ts';
import type { Vec3 } from '../core/coords.ts';
import { type EffectActor, modified, UNSKILLED } from '../core/modifiers.ts';
import type { Body, PhysicsParams } from '../core/physics.ts';
import type { PlayerState } from '../core/playerState.ts';
import type { Scale } from '../core/scale.ts';
import type { PlayerDef, SenseDef } from '../core/schema.ts';
import { freezeSnapshot } from '../core/snapshotData.ts';

export const playerSenseTuning = (registry: Registry): SenseDef => {
  const tuning = claimed(registry.senses, 'player');
  if (!tuning) {
    throw new Error('Missing player sense tuning');
  }
  return tuning;
};

export const physicsFor = (scale: Scale, tuning: PlayerDef): PhysicsParams => ({
  gravity: tuning.gravityMetresPerSimSecondSquared / scale.blockSize,
  stepHeight: tuning.stepHeight / scale.blockSize,
});

/** A player body at (x, y, z) in blocks, sized for the block size. */
export const createPlayerBody = (scale: Scale, pos: Vec3, tuning: PlayerDef): Body => ({
  pos: [...pos],
  vel: [0, 0, 0],
  halfWidth: tuning.halfWidth / scale.blockSize,
  height: tuning.height / scale.blockSize,
  onGround: false,
});

export const snapshotPlayer = (
  body: Body,
  { snipingAdsUid, ...state }: Omit<PlayerState, 'body'>,
): Readonly<PlayerState> =>
  freezeSnapshot({
    body: {
      pos: [...body.pos],
      vel: [...body.vel],
      halfWidth: body.halfWidth,
      height: body.height,
      onGround: body.onGround,
      ...(body.buried ? { buried: body.buried.map((cell) => [...cell] as Vec3) } : {}),
    },
    ...state,
    ...(snipingAdsUid === undefined ? {} : { snipingAdsUid }),
  });

export const restorePlayer = (state: PlayerState): PlayerState => ({
  body: {
    pos: [...state.body.pos],
    vel: [...state.body.vel],
    halfWidth: state.body.halfWidth,
    height: state.body.height,
    onGround: state.body.onGround,
    ...(state.body.buried ? { buried: state.body.buried.map((cell) => [...cell] as Vec3) } : {}),
  },
  yaw: state.yaw,
  pitch: state.pitch,
  walk: state.walk,
  stance: state.stance,
  stanceTransition: state.stanceTransition ? { ...state.stanceTransition } : null,
  sprinting: state.sprinting,
  firearmReadyWalking: state.firearmReadyWalking,
  snipingAdsUid: state.snipingAdsUid,
  handlingPausedForKnockout: state.handlingPausedForKnockout,
  ladder: state.ladder && { ...state.ladder },
  seat: state.seat && { ...state.seat },
  ...(state.driver && { driver: structuredClone(state.driver) }),
});

export interface MoveIntent {
  /** Held lateral lean: opposing keys cancel. */
  lean?: number;
  forward: number; // -1..1
  right: number; // -1..1
  /** The jump binding is held; `steer` takes it as a request to launch. */
  jump: boolean;
  /** Edges of the jump binding since the last tick; absent, `jump` alone tells them. */
  jumpPressed?: boolean;
  jumpReleased?: boolean;
  /** The held jump ended because its owner changed, not because the player let go. */
  jumpCancelled?: boolean;
  sprint: boolean;
  /** Walk instead of jog. Sprinting wins over walking. */
  walk: boolean;
  /** A lowered stance's pace from the loaded base/mod content; it overrides walking and sprinting pace. */
  stanceSpeed?: number | undefined;
  /** Directional pace factors from the loaded base/mod content. */
  directionalSpeed?: { sideways: number; backward: number } | undefined;
  /** Edge-triggered dominant-hand use; the player tick consumes this once. */
  useDominant?: boolean;
  /** Held dominant trigger: debug firearms repeat on it and a charged melee swing holds on it. */
  useDominantHeld?: boolean;
  /** Edge-triggered off-hand use; the player tick consumes this once. */
  useOff?: boolean;
  /** The off hand's use is held, as `useDominantHeld` is for the dominant one. */
  useOffHeld?: boolean;
  /** Speed factor from load and handling (paceFactor); 1 when absent. */
  pace?: number;
  /** On a ladder: not airborne, and `climb` reads the steered velocity. */
  onLadder?: boolean;
  inWater?: boolean;
}

/** How much a carried weight alone slows the player. */
export const loadPace = (grams: number, tuning: PlayerDef['load']): number => {
  const over = Math.max(0, grams - tuning.light) / (tuning.heavy - tuning.light);
  return Math.max(tuning.slowest, 1 - (1 - tuning.slowest) * over);
};

const paceFactor = (grams: number, handling: boolean, tuning: PlayerDef['load']): number =>
  loadPace(grams, tuning) * (handling ? tuning.handlingScale : 1);

export const movementPace = (
  intent: MoveIntent,
  {
    grams,
    handling,
    readyMovementFactor,
    movementSpeed,
    stanceSpeed,
    directionalSpeed,
  }: {
    grams: number;
    handling: boolean;
    readyMovementFactor: number;
    movementSpeed: number;
    stanceSpeed: number | undefined;
    directionalSpeed: { sideways: number; backward: number };
  },
  tuning: PlayerDef,
): MoveIntent => ({
  ...intent,
  stanceSpeed,
  directionalSpeed,
  pace: paceFactor(grams, handling, tuning.load) * movementSpeed * readyMovementFactor,
});

/**
 * Sets the body's horizontal velocity from the intent and view yaw; starts a jump if grounded. An airborne body keeps
 * the velocity it left the ground with (`packages/deadvox/DESIGN.md`, "Moving in the air"); a ladder climber is not airborne.
 */
export const steer = (
  body: Body,
  scale: Scale,
  { yaw, intent, actor = UNSKILLED }: { yaw: number; intent: MoveIntent; actor?: EffectActor },
  tuning: PlayerDef,
): void => {
  if (!(body.onGround || intent.onLadder || intent.inWater)) {
    return;
  }
  let { forward, right } = intent;
  const len = Math.hypot(forward, right);
  const direction = intent.directionalSpeed;
  const forwardFactor = forward < 0 ? (direction?.backward ?? 1) : 1;
  const sidewaysFactor = direction?.sideways ?? 1;
  const axisWeight = Math.abs(forward) + Math.abs(right);
  const directionFactor =
    axisWeight === 0 ? 1 : (Math.abs(forward) * forwardFactor + Math.abs(right) * sidewaysFactor) / axisWeight;
  if (len > 1) {
    forward /= len;
    right /= len;
  }
  let pace: number = tuning.jog;
  if (intent.walk) {
    pace = tuning.walk;
  }
  if (intent.stanceSpeed !== undefined) {
    pace = intent.stanceSpeed;
  } else if (intent.sprint) {
    pace = tuning.sprint;
  }
  const resolvedPace = intent.onLadder ? pace : modified('movement.speed', pace, actor, tuning.movement);
  const speed = (resolvedPace * (intent.pace ?? 1) * directionFactor) / scale.blockSize;
  const sin = Math.sin(yaw);
  const cos = Math.cos(yaw);
  // yaw 0 looks down -z; +x is to the right.
  body.vel[0] = (-sin * forward + cos * right) * speed;
  body.vel[2] = (-cos * forward - sin * right) * speed;
  if (intent.jump && body.onGround) {
    const launch = modified('movement.jumpSpeed', tuning.jump, actor, {
      ...tuning.jumpEffects,
      maximum: tuning.jumpEffects?.maximumMetresPerSimSecond,
    });
    body.vel[1] = launch / scale.blockSize;
  }
};
