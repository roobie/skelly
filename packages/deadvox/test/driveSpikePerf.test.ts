import { expect, it } from 'vitest';
import { HITCH_FACTOR, type PerfSample, summarise } from '../src/debug/driveSpike/perfRecorder.ts';

const sample = (frameRealMs: number, extra: Partial<PerfSample> = {}): PerfSample => ({
  frameRealMs,
  spikeRealMs: 0,
  steps: 1,
  solverRealMs: 0,
  contactRealMs: 0,
  rebuilds: 0,
  rebuildCollectRealMs: 0,
  rebuildCollidersRealMs: 0,
  x: 0,
  y: 0,
  z: 0,
  speed: 0,
  ...extra,
});

const rebuildAt = (frameRealMs: number, x: number): PerfSample => sample(frameRealMs, { rebuilds: 1, x });

it('reports nearest-rank percentiles, and sets the hitch bar from the median frame', () => {
  const samples = Array.from({ length: 100 }, (_, index) => sample(index + 1));
  const { frameRealMsPercentiles, hitchThresholdRealMs } = summarise(samples);
  expect(frameRealMsPercentiles).toMatchObject({ p50: 50, p90: 90, p99: 99 });
  expect(hitchThresholdRealMs).toBe(HITCH_FACTOR * 50);
});

it('tells which hitch frames ran a rebuild, and which rebuild frames hitched', () => {
  const steady = Array.from({ length: 20 }, () => sample(10));
  const summary = summarise([
    ...steady,
    rebuildAt(60, 0), // hitch with a rebuild
    sample(60), // hitch without one
    rebuildAt(10, 7), // rebuild that stayed smooth
  ]);
  expect(summary).toMatchObject({
    hitchFrames: 2,
    hitchFramesWithRebuild: 1,
    hitchShareWithRebuild: 0.5,
    rebuildFrames: 2,
    rebuildFramesThatHitched: 1,
  });
});

it('measures the metres between successive rebuilds and ranks the worst frames', () => {
  const samples = [sample(10), rebuildAt(30, 0), sample(10), rebuildAt(20, 7), rebuildAt(40, 22)];
  const { rebuildSpacingMetres, worstFrames, rebuilds } = summarise(samples);
  expect(rebuilds).toBe(3);
  expect(rebuildSpacingMetres).toEqual({ mean: 11, min: 7, max: 15 });
  expect(worstFrames.slice(0, 2).map(({ index, frameRealMs }) => [index, frameRealMs])).toEqual([
    [4, 40],
    [1, 30],
  ]);
});

it('has no hitch share and no spacing when nothing hitched or rebuilt', () => {
  const summary = summarise([sample(10), sample(10)]);
  expect(summary.hitchShareWithRebuild).toBeUndefined();
  expect(summary.rebuildSpacingMetres).toBeUndefined();
});
