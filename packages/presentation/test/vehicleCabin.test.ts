import type { VehicleVoiceParams } from '@skelly/engine/sound';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VehicleSynth } from '../src/presentation/vehicleSynth.ts';

type Spy = ReturnType<typeof vi.fn>;

/** A node that accepts every call a synth makes on it: params, connections and starts. */
const node = (): unknown =>
  new Proxy(() => undefined, {
    get: (_target, name) => (name === 'connect' ? (to: unknown) => to : node()),
    apply: () => node(),
    set: () => true,
  });

/** A context of such nodes whose biquad filters keep what their frequency is set to; no audio worklet, so the engine is silent. */
const contextRecordingFilters = (): { context: BaseAudioContext; frequencySets: Spy } => {
  const frequencySets = vi.fn();
  const own: Record<string, unknown> = {
    currentTime: 0,
    sampleRate: 8000,
    createBuffer: () => ({ getChannelData: () => [] }),
    createBiquadFilter: () => {
      const filter: Record<string | symbol, unknown> = { frequency: { setValueAtTime: frequencySets } };
      return new Proxy(filter, { get: (target, name) => (name in target ? target[name] : node()) });
    },
  };
  const context = new Proxy(own, {
    get: (target, name) => {
      if (typeof name === 'string' && name in target) {
        return target[name];
      }
      return typeof name === 'string' && name.startsWith('create') ? node : undefined;
    },
  }) as unknown as BaseAudioContext;
  return { context, frequencySets };
};

const voiceWithCabin = (lowpassHz: number): VehicleVoiceParams =>
  ({
    engine: { voice: { cabin: { lowpassHz, gain: 0.5 }, body: [], virtualBass: { hz: 100, gain: 0 } } },
    tyres: {},
  }) as unknown as VehicleVoiceParams;

describe('a vehicle voice heard from inside', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("muffles through its engine voice's cabin lowpass, which a voice heard from outside has none of", () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const inside = contextRecordingFilters();
    new VehicleSynth(inside.context, true).update(voiceWithCabin(1234));
    expect(inside.frequencySets).toHaveBeenCalledWith(1234, 0);

    const outside = contextRecordingFilters();
    new VehicleSynth(outside.context).update(voiceWithCabin(1234));
    expect(outside.frequencySets).not.toHaveBeenCalledWith(1234, 0);
  });
});
