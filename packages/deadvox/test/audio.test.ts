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

/** A node that accepts every call a voice makes on it. */
const anyNode = (): unknown =>
  new Proxy(() => undefined, {
    get: (_target, name) => (name === 'connect' ? (to: unknown) => to : anyNode()),
    apply: () => anyNode(),
    set: () => true,
  });

/** A running context that counts the panners and worklet modules asked of it. */
const countingContext = () => {
  const counts = { panners: 0, modules: 0 };
  const own: Record<string, unknown> = {
    state: 'running',
    sampleRate: 48_000,
    currentTime: 0,
    destination: {},
    listener: { setPosition: () => undefined, setOrientation: () => undefined },
    audioWorklet: {
      addModule: () => {
        counts.modules++;
        return Promise.resolve();
      },
    },
    resume: () => Promise.resolve(),
    createBuffer: () => ({ getChannelData: () => [] }),
    createPanner: () => {
      counts.panners++;
      return anyNode();
    },
  };
  const context = new Proxy(own, {
    get: (target, name) =>
      typeof name === 'string' && name in target
        ? target[name]
        : typeof name === 'string' && name.startsWith('create')
          ? anyNode
          : undefined,
  });
  return { context, counts };
};

describe('GameAudio vehicle voices', () => {
  const audioOn = (context: unknown): GameAudio => {
    vi.stubGlobal('AudioContext', function AudioContextStub() {
      return context;
    });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const audio = new GameAudio({
      registry: { sounds: new Map(), soundOrigins: new Map(), ui: base.ui, body: base.body } as never,
      blockSize: 1,
      isSolid: () => false,
      tuning: senseTuning,
      report: () => undefined,
      files: { packs: [], urls: {} },
    });
    audio.unlock();
    return audio;
  };
  const feed = (occupied: boolean): Parameters<GameAudio['updateVehicleVoices']>[0] => [
    { key: 'car', positionMetres: [3, 0, 0], occupied, params: {} },
  ];

  it('loads the engine processor when the context is made, before any voice asks for it', () => {
    const { context, counts } = countingContext();
    audioOn(context);
    expect(counts.modules).toBe(1);
  });

  it('plays the engine of the car the listener sits in head-locked, where one outside is placed in the world', () => {
    const { context, counts } = countingContext();
    const audio = audioOn(context);
    audio.updateVehicleVoices(feed(true));
    expect(counts.panners).toBe(0);
    audio.updateVehicleVoices(feed(false));
    expect(counts.panners).toBe(1);
  });
});
