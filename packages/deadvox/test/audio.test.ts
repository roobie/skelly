import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import { GameAudio } from '@skelly/presentation/audio';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startupContent } from './baseRegistry.ts';
import { BASE_SENSE_TUNING } from './senseFixture.ts';

const base = startupContent().registry;

const senseTuning = {
  id: 'fixture_player',
  chestEyeFraction: 0.62,
  crouchProneHoldRealSeconds: 0.5,
  standing: { hearingRangeScale: 1, sightRangeScale: 1 },
  crouch: {
    hearingRangeScale: 0.5,
    sightRangeScale: 0.5,
  },
  prone: BASE_SENSE_TUNING.prone,
  wall: { hearingRangeScale: 0.5, gain: 0.5, cutoffHz: 1200, clearGain: 1, clearCutoffHz: 18_000 },
  footsteps: BASE_SENSE_TUNING.footsteps,
  vocalNoiseLifetimeSimSeconds: BASE_SENSE_TUNING.vocalNoiseLifetimeSimSeconds,
  actorVoice: BASE_SENSE_TUNING.actorVoice,
  light: {
    playerDaySightScale: 0,
    lureRangeScale: 0,
    throwMaxDistanceMetres: 8,
    throwChargeSimSeconds: simSeconds(1.25),
    throwMinimumHoldSimSeconds: simSeconds(0.8),
    throwStanceDropHoldRealSeconds: 1,
    wornLightToggleHoldRealSeconds: 1,
    renderedBeamLimit: 3,
    renderedFixtureLimit: 4,
    terrainFire: BASE_SENSE_TUNING.light.terrainFire,
    heldLamps: 2,
    droppedLamps: 2,
    capsuleShadow: { mobsPerLight: 1, capsulesPerMob: 1, emitterRadiusMetres: 0.1 },
    itemShadow: { faceSize: 256, bias: 0, normalBiasMetres: 0, radius: 1, nearMetres: 0.02 },
    throwArmSpeedMetresPerRealSecond: 6,
    throwArmEnergyJoules: 20,
    groundLight: { senseHeightMetres: 0.075, renderLiftMetres: 0.4 },
    illumination: {
      pointDecay: 1,
      nearFieldMetres: 4,
      readingThreshold: 0.6,
      reach: { cellBlocks: 1, rangeMetres: 8, viewRaysPerFrame: 1, viewBuildWorkPerFrame: 1 },
    },
  },
} as const;

afterEach(() => vi.unstubAllGlobals());

describe('GameAudio Web Audio compatibility', () => {
  it('updates Firefox-style listeners through their legacy transform methods', () => {
    const transforms: number[][] = [];
    class LegacyAudioContext {
      state = 'suspended';
      sampleRate = 48_000;
      destination = {};
      listener = {
        setPosition: (...values: number[]) => transforms.push(values),
        setOrientation: (...values: number[]) => transforms.push(values),
      };
      createGain() {
        return { gain: { value: 0 }, connect: () => undefined };
      }
      createBiquadFilter() {
        return { type: 'lowpass', frequency: { value: 0 }, connect: () => undefined, disconnect: () => undefined };
      }
      resume() {
        this.state = 'running';
        return Promise.resolve();
      }
    }
    vi.stubGlobal('AudioContext', LegacyAudioContext);
    const audio = new GameAudio({
      registry: { sounds: new Map(), soundOrigins: new Map(), ui: base.ui, body: base.body } as never,
      blockSize: 1,
      isSolid: () => false,
      tuning: senseTuning,
      report: () => undefined,
      files: { packs: [], urls: {} },
    });

    expect(() => audio.unlock()).not.toThrow();
    expect(transforms).toEqual([
      [0, 0, 0],
      [0, 0, -1, 0, 1, 0],
    ]);
    audio.updateListener([3, 4, 5], [1, 0, 0]);
    expect(transforms.slice(2)).toEqual([
      [3, 4, 5],
      [1, 0, 0, 0, 1, 0],
    ]);
  });
});
