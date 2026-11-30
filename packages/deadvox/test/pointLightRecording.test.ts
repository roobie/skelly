import { realTimestamp } from '@skelly/engine/sim';
import { expect, it } from 'vitest';
import { ShadowRedrawRecorder } from '../src/debug/shadowRedraws.ts';
import { SUN_SHADOW_FIXTURE } from './lookFixture.ts';

it('exports both lamp modes and redraw/no-redraw frame costs in the existing recording', () => {
  let mode: 'maps' | 'capsules' = 'maps';
  let redrawCount = 1;
  const recorder = new ShadowRedrawRecorder({
    engine: { config: { debug: true, startId: 'fixture', seed: 1 } } as ConstructorParameters<
      typeof ShadowRedrawRecorder
    >[0]['engine'],
    sim: { paused: false, compression: { c: 1 } },
    tuning: SUN_SHADOW_FIXTURE,
    pointLights: () => ({
      mode,
      fixtures: false,
      redrawCount,
      redraws: [redrawCount],
      faces: redrawCount * 6,
      cpuRealMs: redrawCount ? 2 : 0.1,
      gpuFrameRealMs: null,
      capsules: [mode === 'maps' ? 0 : 1],
      items: [{ carried: true, intensity: 1, position: [0, 0, 0] }],
    }),
  });
  recorder.frameDrawn(realTimestamp(10));
  mode = 'capsules';
  redrawCount = 0;
  recorder.frameDrawn(realTimestamp(30));
  const result = recorder.export({ build: 'fixture', url: '/fixture' });
  expect(result.rows.map((row) => row.pointLights?.mode)).toEqual(['maps', 'capsules']);
  expect(result.rows.map((row) => row.pointLights?.redrawCount)).toEqual([1, 0]);
  expect(result.rows.map((row) => row.pointLights?.cpuRealMs)).toEqual([2, 0.1]);
  expect(result.rows.map((row) => row.elapsedRealMs)).toEqual([null, 20]);
});
