import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import { GameAudio } from '@skelly/presentation/audio';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { startupContent } from './baseRegistry.ts';
import { BASE_SENSE_TUNING } from './senseFixture.ts';

const base = startupContent().registry;

const senseTuning = {
  id: 'fixture_player',
  crouchProneHoldRealSeconds: 0.5,
  standing: { hearingRangeScale: 1, sightRangeScale: 1 },
  crouch: {
    hearingRangeScale: 0.5,
    sightRangeScale: 0.5,
  },
  prone: BASE_SENSE_TUNING.prone,
  wall: { hearingRangeScale: 0.5, gain: 0.5, cutoffHz: 1200, clearGain: 1, clearCutoffHz: 18_000 },
  footsteps: BASE_SENSE_TUNING.footsteps,
  engine: BASE_SENSE_TUNING.engine,
  noiseLifetimeSimSeconds: BASE_SENSE_TUNING.noiseLifetimeSimSeconds,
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

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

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
        counts.modules += 1;
        return Promise.resolve();
      },
    },
    resume: () => Promise.resolve(),
    createBuffer: () => ({ getChannelData: () => [] }),
    createPanner: () => {
      counts.panners += 1;
      return anyNode();
    },
  };
  const context = new Proxy(own, {
    get: (target, name) => {
      const key = String(name);
      return key in target || !key.startsWith('create') ? target[key] : anyNode;
    },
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

describe('GameAudio world loops', () => {
  /** Audio whose one sound is a horn, in a running context that makes these nodes. */
  const hornAudio = (nodes: object): GameAudio => {
    const { context } = countingContext();
    Object.assign(context, { createBuffer: () => ({ copyToChannel: () => undefined }), ...nodes });
    vi.stubGlobal('AudioContext', function AudioContextStub() {
      return context;
    });
    const sound = {
      id: 'horn',
      category: 'world',
      gain: 1,
      referenceMetres: 5,
      variants: [{ recipe: 'tone', jfxr: { sustain: 0.01 } }],
    };
    const audio = new GameAudio({
      registry: { sounds: new Map([['horn', sound]]), soundOrigins: new Map(), ui: base.ui, body: base.body } as never,
      blockSize: 1,
      isSolid: () => false,
      tuning: senseTuning,
      report: () => undefined,
      files: { packs: [], urls: {} },
    });
    audio.unlock();
    return audio;
  };
  const at = (key: string, metres: number) => ({
    key,
    event: 'horn' as never,
    positionMetres: [metres, 0, 0] as never,
  });

  it('keeps a far-carrying source at its level out to its reference distance, then fades it by distance', async () => {
    const panners: Record<string, unknown>[] = [];
    const audio = hornAudio({
      createPanner: () => {
        const panner: Record<string, unknown> = {
          setPosition: () => undefined,
          connect: () => undefined,
          disconnect: () => undefined,
        };
        panners.push(panner);
        return panner;
      },
    });
    audio.updateLoops([at('near', 2), at('far', 20)]);
    await vi.waitFor(() => expect(audio.heardSounds).toHaveLength(2));
    const [near, far] = [...audio.heardSounds].sort((a, b) => a.distanceMetres - b.distanceMetres);
    expect(far!.gain / near!.gain).toBeCloseTo(5 / 20);
    expect(panners.map((panner) => panner.refDistance)).toEqual([5, 5]);
  });

  it('plays a sound listed to play once a single time, and stops it when it leaves the list', async () => {
    const stopped: boolean[] = [];
    const audio = hornAudio({
      createBufferSource: () => ({
        connect: (to: unknown) => to,
        disconnect: () => undefined,
        start: () => undefined,
        stop(this: { loop?: boolean }) {
          stopped.push(this.loop === true);
        },
      }),
    });
    const listed = [at('hum', 2), { ...at('whine', 2), once: true }];
    audio.updateLoops(listed);
    await vi.waitFor(() => expect(audio.heardSounds).toHaveLength(2));
    // Listed on, a voice is neither started again nor stopped.
    audio.updateLoops(listed);
    await Promise.resolve();
    expect(audio.heardSounds).toHaveLength(2);
    expect(stopped).toEqual([]);
    audio.updateLoops([at('hum', 2)]);
    expect(stopped).toEqual([false]);
    audio.updateLoops([]);
    expect(stopped).toEqual([false, true]);
  });
});
