import type { PlayerDef } from '@skelly/engine/content';
import { simRate, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { movementPace as paceWith, steer as steerWith } from '@skelly/engine/internal/game/player.ts';
import { createPlayerBody as bodyFor, physicsFor as paramsFor } from '@skelly/engine/sim';
import playerContent from '../../mods/skelly.body/player.json' with { type: 'json' };

export type { StanceToggle } from '@skelly/engine/internal/core/playerStance.ts';
export type { MoveIntent } from '@skelly/engine/sim';

export const PLAYER: PlayerDef = {
  id: 'player',
  capability: 'player',
  halfWidth: 0.3,
  height: playerContent.player[0]!.height,
  bodyMassKg: playerContent.player[0]!.bodyMassKg,
  eye: playerContent.player[0]!.eye,
  chestEyeFraction: playerContent.player[0]!.chestEyeFraction,
  walk: simRate(1.8),
  jog: simRate(4.3),
  sprint: simRate(6.5),
  jump: simRate(playerContent.player[0]!.jump),
  gravityMetresPerSimSecondSquared: playerContent.player[0]!.gravityMetresPerSimSecondSquared,
  reach: 4,
  debugBlockTool: playerContent.player[0]!.debugBlockTool,
  stepHeight: 0.5,
  walkableSlopeDegrees: 45,
  movement: { sidewaysSpeedScale: 0.7, backwardSpeedScale: 0.5 },
  lean: {
    offsetMetres: 0.1,
    rollDegrees: 12,
    enterSimSeconds: simSeconds(0.22),
    returnSimSeconds: simSeconds(0.18),
    movementSpeedScale: 0.65,
    wallMarginMetres: 0.02,
  },
  driveSteering: { turnPerSimSecond: 2.5, centrePerSimSecond: 4 },
  stanceChange: {
    standing: { crouching: simSeconds(0), prone: simSeconds(0) },
    crouching: { standing: simSeconds(0), prone: simSeconds(0) },
    prone: { crouching: simSeconds(0) },
  },
  crouch: { speedMetresPerSimSecond: simRate(1), bodyHeightMetres: 1.2 },
  prone: { speedMetresPerSimSecond: simRate(0.5), bodyHeightMetres: 0.6 },
  load: { light: 20_000, heavy: 40_000, slowest: 0.6, handlingScale: 0.5 },
  swim: playerContent.player[0]!.swim,
  // The file holds plain numbers where the validated definition holds branded seconds. Like the jump's, the
  // optional effect feeds are left out.
  ledge: (({ speedEffects: _speed, effortEffects: _effort, ...ledge }) => ledge)(
    playerContent.player[0]!.ledge,
  ) as unknown as PlayerDef['ledge'],
  aim: {
    lookSensitivityRadiansPerPixel: 0.0022,
    freeLook: { yawLimitRadians: 1, pitchLimitRadians: 0.5, returnRadiansPerRealSecond: 4 },
  },
};
export const AIM = {
  ...PLAYER.aim,
  moveYawPerSpeed: 0.0045,
  lookLagPerRadian: 0.035,
  lookSettleSimSeconds: simSeconds(0.22),
  recoilRecoverySimSeconds: simSeconds(0.34),
  maxOffsetRadians: 0.12,
};
export const WORLD_GRAVITY = PLAYER.gravityMetresPerSimSecondSquared;

export const physicsFor = (scale: Parameters<typeof paramsFor>[0], player: PlayerDef = PLAYER) =>
  paramsFor(scale, player);
export const createPlayerBody = (scale: Parameters<typeof bodyFor>[0], x: number, y: number, z: number) =>
  bodyFor(scale, [x, y, z], PLAYER);
export const steer = (
  body: Parameters<typeof steerWith>[0],
  scale: Parameters<typeof steerWith>[1],
  yaw: number,
  intent: Parameters<typeof steerWith>[2]['intent'],
) => steerWith(body, scale, { yaw, intent }, PLAYER);
export const movementPace = (...args: [Parameters<typeof paceWith>[0], Parameters<typeof paceWith>[1]]) =>
  paceWith(...args, PLAYER);
