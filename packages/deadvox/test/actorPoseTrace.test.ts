import { realTimestamp } from '@skelly/engine/sim';
import type { ActorPoseTraceSample } from '@skelly/presentation/render';
import { expect, it } from 'vitest';
import { ActorPoseTraceRecorder } from '../src/debug/actorPoseTrace.ts';

it('records only while enabled and exports the retained real-time window in frame order', () => {
  const tuning = { windowRealSeconds: 1, radiusMetres: 6 };
  const windowMs = tuning.windowRealSeconds * 1000;
  const metadata = { build: 'fixture-build', url: '/fixture', start: 'fixture_start', seed: 7 };
  let centreReads = 0;
  let samples = 0;
  const sample: ActorPoseTraceSample = {
    id: 7,
    agentMode: 'stroll',
    speed: 0.1,
    gaitPhase: 0.2,
    stanceWeight: 0,
    clipSet: 'standing',
    idleBlendSpeed: 0.4,
    idleBlendWeight: 0.75,
    rootTransform: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0],
  };
  const recorder = new ActorPoseTraceRecorder({
    tuning,
    centre: () => {
      centreReads += 1;
      return [1, 2, 3];
    },
    renderer: {
      poseTrace: (centre, radius) => {
        samples += 1;
        expect(centre).toEqual([1, 2, 3]);
        expect(radius).toBe(tuning.radiusMetres);
        return [sample];
      },
    },
  });
  recorder.frameDrawn(realTimestamp(0));
  expect(centreReads).toBe(0);
  expect(samples).toBe(0);
  recorder.toggle();
  for (const at of [0, windowMs / 2, windowMs * 2, windowMs * 2.5]) {
    recorder.frameDrawn(realTimestamp(at));
  }
  const output = JSON.parse(JSON.stringify(recorder.export(metadata)));
  expect(output.build).toBe(metadata.build);
  expect(output.tuning).toEqual(tuning);
  expect(output.rows.map((row: { frame: number }) => row.frame)).toEqual([2, 3]);
  expect(output.rows.every((row: { actors: unknown[] }) => row.actors.length > 0)).toBe(true);
  expect(output.rows[0].actors).toEqual([sample]);
  expect(recorder.frameCount).toBe(2);
  recorder.toggle();
  recorder.frameDrawn(realTimestamp(windowMs * 5));
  expect(samples).toBe(4);
  expect(centreReads).toBe(4);
  expect(recorder.frameCount).toBe(2);
  recorder.toggle();
  expect(recorder.frameCount).toBe(0);
});
