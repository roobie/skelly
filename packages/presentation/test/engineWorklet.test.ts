import { afterEach, describe, expect, it, vi } from 'vitest';
import { VehicleSynth } from '../src/presentation/vehicleSynth.ts';

/** A node that accepts every call a synth makes on it: params, connections and starts. */
const node = (): unknown =>
  new Proxy(() => undefined, {
    get: (_target, name) => (name === 'connect' ? (to: unknown) => to : node()),
    apply: () => node(),
    set: () => true,
  });

/** A context whose `create*` calls give such nodes; a missing `audioWorklet` is how a non-secure page looks. */
const contextWith = (audioWorklet: unknown): BaseAudioContext => {
  const own: Record<string, unknown> = {
    audioWorklet,
    currentTime: 0,
    sampleRate: 8000,
    createBuffer: () => ({ getChannelData: () => [] }),
  };
  return new Proxy(own, {
    get: (target, name) => {
      if (typeof name === 'string' && name in target) {
        return target[name];
      }
      return typeof name === 'string' && name.startsWith('create') ? node : undefined;
    },
  }) as unknown as BaseAudioContext;
};

describe('engine worklet loading', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('stays silent and warns when the page has no audio worklet', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    let synth: VehicleSynth | undefined;
    expect(() => {
      synth = new VehicleSynth(contextWith(undefined));
    }).not.toThrow();
    await expect(synth?.ready).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('stays silent and warns when the worklet module fails to load', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const synth = new VehicleSynth(contextWith({ addModule: () => Promise.reject(new Error('no module')) }));
    await expect(synth.ready).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]?.[0]).toContain('did not load');
  });

  it('stays silent and warns when the worklet node cannot be made', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const synth = new VehicleSynth(contextWith({ addModule: () => Promise.resolve() }));
    await expect(synth.ready).resolves.toBeUndefined();
    expect(warn.mock.calls[0]?.[0]).toContain('could not start');
  });
});
