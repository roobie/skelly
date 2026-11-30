import { realTimestamp } from '@skelly/engine/sim';
import { expect, it, vi } from 'vitest';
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
      liveFixtureLights: 0,
      liveFixtureCapsules: 0,
      capsuleCpuRealMs: 0,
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

it('measures each fixture pose off then on, discarding warm-up and summarizing only retained steady rows', () => {
  const plan = {
    warmupFrames: 1,
    sampleFrames: 2,
    poses: [
      { id: 'near', crowd: 'near' as const, position: [0, 0, 0] as [number, number, number], yaw: 0, pitch: 0 },
      { id: 'far', crowd: 'out-of-reach' as const, position: [1, 0, 0] as [number, number, number], yaw: 0, pitch: 0 },
    ],
  };
  let fixtures = false;
  let cpuRealMs = 0;
  const prepare = vi.fn((_pose: (typeof plan.poses)[number], enabled: boolean) => {
    fixtures = enabled;
  });
  const finished = vi.fn();
  const recorder = new ShadowRedrawRecorder({
    engine: { config: { debug: true, startId: 'fixture', seed: 1 } } as ConstructorParameters<
      typeof ShadowRedrawRecorder
    >[0]['engine'],
    sim: { paused: true, compression: { c: 1 } },
    tuning: { ...SUN_SHADOW_FIXTURE, redrawTrace: { ...SUN_SHADOW_FIXTURE.redrawTrace, rowCap: 12 } },
    pointLights: () => ({
      mode: 'capsules',
      fixtures,
      liveFixtureLights: 3,
      liveFixtureCapsules: fixtures ? 2 : 0,
      capsuleCpuRealMs: cpuRealMs,
      cpuRealMs,
      gpuFrameRealMs: null,
      capsules: [],
      redraws: [],
      redrawCount: 0,
      items: [],
      faces: 0,
    }),
  });
  expect(recorder.startFixtureMeasurement(plan, prepare, finished)).toBe(true);
  expect(recorder.startFixtureMeasurement(plan, prepare, finished)).toBe(false);
  for (let frame = 0; frame < 12; frame++) {
    cpuRealMs = [999, 2, 6][frame % 3]!;
    recorder.frameDrawn(realTimestamp(frame * 10));
  }
  expect(prepare.mock.calls.map(([pose, enabled]) => [pose.id, enabled])).toEqual([
    ['near', false],
    ['near', true],
    ['far', false],
    ['far', true],
  ]);
  expect(finished).toHaveBeenCalledOnce();
  expect(recorder.measuringFixtures).toBe(false);
  const result = recorder.export({ build: 'fixture', url: '/fixture' });
  expect(result.rows).toHaveLength(8);
  expect(result.fixtureMeasurement).toMatchObject({ complete: true, expectedSamples: 8, retainedSamples: 8 });
  expect(result.fixtureMeasurement!.summary).toHaveLength(4);
  for (const group of result.fixtureMeasurement!.summary) {
    expect(group.frames).toBe(2);
    expect(group.cpuRealMs).toEqual({ samples: 2, median: 4, p95: 6 });
    expect(group.capsuleCpuRealMs).toEqual(group.cpuRealMs);
    expect(group.frameRealMs).toEqual({ samples: 2, median: 10, p95: 10 });
    expect(group.gpuFrameRealMs).toEqual({ samples: 0, median: null, p95: null });
  }
  expect(result.rows.every((row) => row.measurement!.fixtures === row.pointLights!.fixtures)).toBe(true);
  expect(() => recorder.startFixtureMeasurement({ ...plan, sampleFrames: 4 }, prepare, finished)).toThrow(
    'ring capacity',
  );
});
