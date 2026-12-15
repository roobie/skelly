import type { FrameObservation } from '@skelly/presentation/debug';
import { describe, expect, it } from 'vitest';
import { type PlayPerfHeader, PlayPerfRecorder } from '../src/debug/playPerf/recorder.ts';

const header = (frameCap: number): PlayPerfHeader => ({
  buildRevision: 'test',
  site: 'site',
  seed: 1,
  calendarStart: 0,
  viewRadiusM: 1,
  blockSize: 1,
  hardware: null,
  graphics: {},
  frameCap,
});

const frame = (drawId: number, startRealMs: number, over: Partial<FrameObservation> = {}): FrameObservation => ({
  drawId,
  startRealMs,
  paused: false,
  renderScale: 1,
  adaptiveScale: false,
  draws: { calls: 10, triangles: 100, drawingBufferWidth: 800, drawingBufferHeight: 600 },
  workRealMs: 2,
  simulationRealMs: 1,
  renderRealMs: 1,
  meshingQueueRealMs: 0,
  phases: {
    syncWorldRealMs: 0,
    poseRealMs: 0,
    activeActorTickRealMs: 0,
    activeActorTicks: 0,
    backgroundActorTickRealMs: 0,
    backgroundActorTicks: 0,
    shadowMapsRealMs: 0,
    itemShadowRealMs: 0,
    itemShadowRedraws: 0,
  },
  world: undefined,
  ...over,
});

const recordAt = (starts: readonly number[], cap = 100): PlayPerfRecorder => {
  const recorder = new PlayPerfRecorder(header(cap), 0);
  for (const [index, start] of starts.entries()) {
    recorder.observeFrame(frame(index + 1, start));
  }
  return recorder;
};

describe('play performance recorder', () => {
  it('gives each frame the interval from its start to the next frame, so the interval is the draw before it', () => {
    const { columns } = recordAt([0, 10, 40]).report();
    expect(columns.intervalRealMs).toEqual([10, 30]);
  });

  it('drops the frame still pending when the recording stops', () => {
    expect(recordAt([0, 10, 20]).report().frames).toBe(2);
  });

  it('stops keeping frames at the cap and drops the pending one', () => {
    const recorder = recordAt([0, 10, 20, 30], 2);
    expect(recorder.full).toBe(true);
    recorder.observeFrame(frame(9, 40));
    expect(recorder.report().frames).toBe(2);
  });

  it('attaches a late GPU time to the draw that was timed, whether or not its frame is still pending', () => {
    const recorder = new PlayPerfRecorder(header(10), 0);
    recorder.observeFrame(frame(1, 0));
    recorder.observeFrame(frame(2, 10));
    recorder.observeFrame(frame(4, 20));
    recorder.observeGpuResult({ drawId: 1, gpuRealMs: 3, scale: 1 });
    recorder.observeGpuResult({ drawId: 4, gpuRealMs: 5, scale: 1 });
    recorder.observeFrame(frame(5, 30));
    expect(recorder.report().columns.gpuRealMs).toEqual([3, null, 5]);
  });

  it('ignores a GPU time measured at another scale than the frame it names, or for a draw it does not hold', () => {
    const recorder = recordAt([0, 10, 20]);
    recorder.observeGpuResult({ drawId: 1, gpuRealMs: 3, scale: 0.5 });
    recorder.observeGpuResult({ drawId: 99, gpuRealMs: 3, scale: 1 });
    expect(recorder.report().columns.gpuRealMs).toEqual([null, null]);
  });

  it('keeps an interrupted frame out of every segment and splits the segment around it', () => {
    const recorder = new PlayPerfRecorder(header(10), 0);
    for (const [index, start] of [0, 10, 20].entries()) {
      recorder.observeFrame(frame(index + 1, start));
    }
    recorder.interrupt('visibility-change', 100);
    for (const [index, start] of [500, 510, 520].entries()) {
      recorder.observeFrame(frame(index + 4, start));
    }
    const report = recorder.report();
    expect(report.frames).toBe(5);
    expect(report.interruptedFrames).toBe(1);
    expect(report.segments.map((segment) => segment.frames)).toEqual([2, 2]);
    expect(report.segments.every((segment) => (segment.intervalRealMs?.max ?? 0) < 100)).toBe(true);
  });

  it('splits segments where the scale, pause state or resolution changes, and notes each change', () => {
    const recorder = new PlayPerfRecorder(header(10), 0);
    recorder.observeFrame(frame(1, 0));
    recorder.observeFrame(frame(2, 10));
    recorder.observeFrame(frame(3, 20, { renderScale: 0.5 }));
    recorder.observeFrame(frame(4, 30, { renderScale: 0.5, paused: true }));
    recorder.observeFrame(
      frame(5, 40, {
        renderScale: 0.5,
        paused: true,
        draws: { calls: 1, triangles: 1, drawingBufferWidth: 400, drawingBufferHeight: 300 },
      }),
    );
    recorder.observeFrame(frame(6, 50));
    const report = recorder.report();
    expect(report.segments.map((segment) => segment.frames)).toEqual([2, 1, 1, 1]);
    expect(report.events.map((event) => event.kind)).toEqual([
      'scale-change',
      'pause',
      'resolution-change',
      'scale-change',
      'resume',
      'resolution-change',
    ]);
  });

  it('summarises known intervals and phase values', () => {
    const recorder = new PlayPerfRecorder(header(10), 0);
    recorder.observeFrame(frame(1, 0, { workRealMs: 4 }));
    recorder.observeFrame(frame(2, 10, { workRealMs: 6 }));
    recorder.observeFrame(frame(3, 30, { workRealMs: 8, renderRealMs: null }));
    recorder.observeFrame(frame(4, 40));
    const [segment] = recorder.report().segments;
    expect(segment?.frames).toBe(3);
    expect(segment?.intervalRealMs?.p50).toBe(10);
    expect(segment?.intervalRealMs?.max).toBe(20);
    expect(segment?.intervalRealMs?.mean).toBeCloseTo(40 / 3);
    expect(segment?.means.workRealMs).toBe(6);
    expect(segment?.means.renderRealMs).toBe(1);
    expect(segment?.means.gpuRealMs).toBeNull();
  });

  it('reports an empty recording with no segments', () => {
    const report = recordAt([0]).report();
    expect(report.frames).toBe(0);
    expect(report.segments).toEqual([]);
  });
});
