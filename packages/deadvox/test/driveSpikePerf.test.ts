import { expect, it } from 'vitest';
import {
  HITCH_FACTOR,
  type PerfContext,
  type PerfRebuild,
  PerfRecorder,
  type PerfSample,
  summarise,
} from '../src/debug/driveSpike/perfRecorder.ts';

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
  generatedAheadMetres: 0,
  drawnAheadMetres: 0,
  ...extra,
});

const rebuildFrame = (frameRealMs: number): PerfSample => sample(frameRealMs, { rebuilds: 1 });

const rebuildAt = (x: number, cause: PerfRebuild['cause'] = 'travel'): PerfRebuild => ({
  frame: 0,
  cause,
  x,
  y: 0,
  z: 0,
  collectRealMs: 0,
  collidersRealMs: 0,
  built: 0,
  dropped: 0,
  waiting: 0,
});

it('reports nearest-rank percentiles, and sets the hitch bar from the median frame', () => {
  const samples = Array.from({ length: 100 }, (_, index) => sample(index + 1));
  const { frameRealMsPercentiles, hitchThresholdRealMs } = summarise(samples, []);
  expect(frameRealMsPercentiles).toMatchObject({ p50: 50, p90: 90, p99: 99 });
  expect(hitchThresholdRealMs).toBe(HITCH_FACTOR * 50);
});

it('tells which hitch frames ran a rebuild, and which rebuild frames hitched', () => {
  const steady = Array.from({ length: 20 }, () => sample(10));
  const summary = summarise(
    [
      ...steady,
      rebuildFrame(60), // hitch with a rebuild
      sample(60), // hitch without one
      rebuildFrame(10), // rebuild that stayed smooth
    ],
    [],
  );
  expect(summary).toMatchObject({
    hitchFrames: 2,
    hitchFramesWithRebuild: 1,
    hitchShareWithRebuild: 0.5,
    rebuildFrames: 2,
    rebuildFramesThatHitched: 1,
  });
});

it('measures spacing from travel rebuilds only and ranks the worst frames', () => {
  const samples = [sample(10), sample(30), sample(10), sample(20), sample(40)];
  const rebuilds = [rebuildAt(0), rebuildAt(3, 'edit'), rebuildAt(7), rebuildAt(9, 'other'), rebuildAt(22)];
  const { travelRebuildSpacingMetres, worstFrames, rebuilds: counted } = summarise(samples, rebuilds);
  expect(counted).toBe(5);
  expect(travelRebuildSpacingMetres).toEqual({ mean: 11, min: 7, max: 15 });
  expect(worstFrames.slice(0, 2).map(({ index, frameRealMs }) => [index, frameRealMs])).toEqual([
    [4, 40],
    [1, 30],
  ]);
});

it('sets speed, terrain ahead, rebuild rate and the cost of one rebuild and one step beside the frame times', () => {
  const samples = [
    sample(500, { speed: 10, generatedAheadMetres: 60, steps: 2, solverRealMs: 4, contactRealMs: 2 }),
    sample(500, { speed: 28, generatedAheadMetres: 20, steps: 1, solverRealMs: 8, contactRealMs: 1 }),
    sample(1000, { speed: 27, generatedAheadMetres: 40, steps: 0 }),
  ];
  const rebuilds = [
    { ...rebuildAt(0), collectRealMs: 3, collidersRealMs: 4 },
    { ...rebuildAt(7), collectRealMs: 1, collidersRealMs: 1 },
    rebuildAt(9, 'edit'),
  ];
  expect(summarise(samples, rebuilds)).toMatchObject({
    medianSpeed: 27,
    maxSpeed: 28,
    leastGeneratedAheadMetres: 20,
    travelRebuildsPerRealSecond: 1,
    rebuildRealMs: { median: 2, max: 7 },
    stepRealMs: { median: 3, max: 9 },
  });
});

it('reports what was not seen as null, which JSON keeps, when nothing hitched, rebuilt or stepped', () => {
  const still = sample(10, { steps: 0 });
  const summary = JSON.parse(JSON.stringify(summarise([still, still], []))) as Record<string, unknown>;
  expect(summary).toMatchObject({
    hitchShareWithRebuild: null,
    travelRebuildSpacingMetres: null,
    rebuildRealMs: null,
    stepRealMs: null,
  });
  expect(summarise([], []).travelRebuildsPerRealSecond).toBeNull();
});

it('closes a frame at the next one, so a rebuild lands in the frame that ran it', () => {
  const context: PerfContext = {
    surface: 'voxels',
    rampRunCells: 1,
    contactModel: 'arcade',
    car: 'car',
    carKey: 'key',
    buildRevision: 'rev',
    site: 'site',
    seed: 1,
    lapReplay: false,
    lookAhead: false,
    hardware: undefined,
  };
  const pose = { position: { x: 1, y: 2, z: 3 }, speed: 4, generatedAheadMetres: 5, drawnAheadMetres: 5 };
  const update = { built: 1, dropped: 1, near: 0, waiting: 0, window: { min: [0, 0, 0], max: [1, 1, 1] } } as const;
  const recorder = new PerfRecorder(context);
  recorder.begin(100);
  recorder.step({ solverRealMs: 2, contactRealMs: 1 });
  recorder.rebuild({ ...update, cause: 'travel', centre: { x: 5, y: 0, z: 6 }, collectRealMs: 7, collidersRealMs: 8 });
  recorder.end(20, pose);
  expect(recorder.frames).toBe(0);
  recorder.begin(130);
  recorder.step({ solverRealMs: 3, contactRealMs: 1 });
  recorder.end(4, pose);
  recorder.begin(146);
  recorder.rebuild({ ...update, cause: 'edit', centre: { x: 9, y: 0, z: 9 }, collectRealMs: 1, collidersRealMs: 1 });
  recorder.end(1, pose); // the last frame never closes, so it and its rebuild are dropped
  const { samples, rebuilds, summary } = recorder.report();
  expect(samples).toHaveLength(2);
  expect(samples[0]).toMatchObject({
    frameRealMs: 30,
    spikeRealMs: 20,
    steps: 1,
    rebuilds: 1,
    rebuildCollectRealMs: 7,
    rebuildCollidersRealMs: 8,
  });
  expect(samples[1]).toMatchObject({ frameRealMs: 16, steps: 1, rebuilds: 0, solverRealMs: 3 });
  expect(rebuilds).toEqual([expect.objectContaining({ frame: 0, cause: 'travel', x: 5, z: 6 })]);
  expect(summary.rebuilds).toBe(samples.reduce((sum, { rebuilds: count }) => sum + count, 0));
});
