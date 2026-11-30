import type { SenseDef } from '@skelly/engine/content';
import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import { startupContent } from './baseRegistry.ts';

export const BASE_SENSE_TUNING: SenseDef = startupContent().registry.senses.get('player')!;

/** The bundled player row with only the values these fixtures deliberately set overridden. */
export const TEST_SENSE_TUNING: SenseDef = {
  ...BASE_SENSE_TUNING,
  wall: {
    ...BASE_SENSE_TUNING.wall,
    gain: 0.5,
    cutoffHz: 1200,
  },
  light: {
    ...BASE_SENSE_TUNING.light,
    throwMaxDistanceMetres: 8,
    throwMinimumHoldSimSeconds: simSeconds(0.8),
    throwStanceDropHoldRealSeconds: 1,
    wornLightToggleHoldRealSeconds: 1,
    renderedBeamLimit: 3,
    renderedFixtureLimit: 4,
    heldLamps: 4,
    droppedLamps: 4,
    capsuleShadow: { mobsPerLight: 1, capsulesPerMob: 1, emitterRadiusMetres: 0.1 },
    itemShadow: { faceSize: 256, bias: 0, normalBiasMetres: 0, radius: 1, nearMetres: 0.02 },
    throwArmSpeedMetresPerRealSecond: 6,
    throwArmEnergyJoules: 20,
  },
};
