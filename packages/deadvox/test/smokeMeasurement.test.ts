// @vitest-environment happy-dom
import type { DebugHooks } from '@skelly/presentation/debug';
import { describe, expect, it, vi } from 'vitest';
import { smokeMeasurement } from '../src/debug/smokeMeasurement.ts';

const fixture = () => {
  const smoke = {
    debug: false,
    enabled: true,
    path: 'march',
    phase: 'manual',
    eyeHeightOpticalDepth: undefined,
    sampleCapacity: 2,
    setPath(path: string) {
      this.path = path;
    },
    clearTimings: vi.fn(),
    timings: () => ({ frames: [], steps: [] }),
  };
  const measurement = { reset: vi.fn(), restore: vi.fn(), step: vi.fn(), tuning: {} };
  const hooks = {
    engine: { mood: { smoke }, config: { site: 'testHouseSmokeLook', startId: 'fixture', scale: { blockSize: 0.5 } } },
    body: { pos: [1, 2, 3] },
    input: { yaw: 1, pitch: 0.3 },
    sim: { paused: false },
    playerEyeHeightMetres: 1.7,
    measureSmoke: vi.fn(() => measurement),
  };
  let frozen = false;
  const download = vi.fn();
  const runner = smokeMeasurement(
    hooks as unknown as DebugHooks,
    {
      get: () => frozen,
      set: (value) => {
        frozen = value;
      },
    },
    download,
  );
  return { hooks, smoke, measurement, runner, download, frozen: () => frozen };
};

describe('smoke measurement cleanup', () => {
  it('replays the pre-play baseline but restores the separate state captured at the button press', () => {
    const f = fixture();
    const live = { ...f.measurement, reset: vi.fn(), restore: vi.fn() };
    f.hooks.measureSmoke.mockReturnValue(live);
    f.runner.start();
    expect(f.measurement.reset).toHaveBeenCalledOnce();
    expect(live.reset).not.toHaveBeenCalled();
    f.runner.stop();
    expect(live.restore).toHaveBeenCalledOnce();
    expect(f.measurement.restore).not.toHaveBeenCalled();
  });
  it.each(['cancel', 'step-error', 'context-error'] as const)(
    'restores all touched controls after %s and exports partial evidence',
    (mode) => {
      const f = fixture();
      const pos = [...f.hooks.body.pos];
      f.runner.start();
      expect(f.runner.running).toBe(true);
      expect(f.frozen()).toBe(true);
      expect(f.hooks.sim.paused).toBe(true);
      expect(f.smoke.debug).toBe(true);
      if (mode === 'cancel') {
        f.runner.stop();
      } else if (mode === 'context-error') {
        globalThis.dispatchEvent(new Event('error'));
      } else {
        f.measurement.step.mockImplementation(() => {
          throw new Error('test failure');
        });
        f.runner.frameDrawn();
      }
      expect(f.runner.running).toBe(false);
      expect(f.measurement.restore).toHaveBeenCalledOnce();
      expect(f.frozen()).toBe(false);
      expect(f.hooks.sim.paused).toBe(false);
      expect(f.hooks.body.pos).toEqual(pos);
      expect(f.hooks.input).toEqual({ yaw: 1, pitch: 0.3 });
      expect(f.smoke).toMatchObject({ debug: false, enabled: true, path: 'march', phase: 'manual' });
      expect(f.download).toHaveBeenCalledOnce();
      const result = JSON.parse(f.download.mock.calls[0]![1]);
      expect(result.status).not.toBe('complete');
      expect(result.phases).toHaveLength(1);
      globalThis.dispatchEvent(new Event('error'));
      expect(f.download).toHaveBeenCalledOnce();
    },
  );
});
