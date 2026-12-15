// @vitest-environment happy-dom
import { realTimestamp } from '@skelly/engine/sim';
import { expect, it, vi } from 'vitest';
import type { Engine } from '../src/presentation/engine.ts';
import { WorldLoading } from '../src/presentation/worldLoading.ts';
import { mountWorldLoading } from '../src/ui/worldLoading.ts';

it('offers reload without ending a slow load, hides the notice on progress and keeps real-error handling armed', () => {
  document.body.innerHTML = '<div id="world-loading"></div><span id="startup-progress"></span>';
  let unmeshed = 1;
  const engine = {
    config: { readyRadiusChunks: 1 },
    meshes: { version: 0 },
    streamer: {
      loadingWorkUnits: 1,
      unmeshedColumns: () => unmeshed,
      ungeneratedColumns: () => unmeshed,
    },
  } as unknown as Engine;
  const loading = new WorldLoading(engine, 1);
  const text = {
    loading: 'loading fixture',
    slow: 'slow fixture',
    failed: 'failure {error}',
    reload: 'reload fixture',
  };
  const draw = mountWorldLoading(loading, text);
  const check = (now: number) => {
    loading.check([0, 0, 0], realTimestamp(now), { prepareDraw: () => false });
    draw();
  };
  const mask = document.getElementById('world-loading')!;
  const reload = () => document.getElementById('world-loading-reload') as HTMLButtonElement;
  const message = () => document.getElementById('world-loading-message')!.textContent;
  const reloadPage = vi.spyOn(location, 'reload').mockImplementation(() => undefined);
  check(0);
  check(1000);
  expect(mask.hidden).toBe(false);
  expect(reload().hidden).toBe(false);
  expect(message()).toBe(text.slow);
  reload().click();
  expect(reloadPage).toHaveBeenCalledOnce();
  expect(loading.state).toBe('slow');
  unmeshed = 0;
  check(1000);
  expect(reload().hidden).toBe(true);
  expect(message()).toBe(text.loading);
  check(2000);
  globalThis.dispatchEvent(new ErrorEvent('error', { error: new Error('driver fixture failed') }));
  expect(loading.state).toBe('failed');
  expect(reload().hidden).toBe(false);
  expect(message()).toContain('driver fixture failed');
  reloadPage.mockRestore();
});
