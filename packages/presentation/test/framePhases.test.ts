import { expect, it } from 'vitest';
import { FramePhases } from '../src/presentation/framePhases.ts';
import { ShadowFrameAccumulator } from '../src/render/shadowFrameTimes.ts';

it('sums a phase over every call of a frame and starts afresh once taken', () => {
  let clock = 0;
  const phases = new FramePhases(() => clock);
  phases.time('pose', () => {
    clock += 3;
  });
  phases.time('pose', () => {
    clock += 4;
  });
  phases.actorTick('active', () => {
    clock += 5;
  });
  phases.actorTick('active', () => {
    clock += 1;
  });
  phases.actorTick('background', () => {
    clock += 2;
  });
  expect(phases.take()).toEqual({
    syncWorldRealMs: 0,
    poseRealMs: 7,
    activeActorTickRealMs: 6,
    activeActorTicks: 2,
    backgroundActorTickRealMs: 2,
    backgroundActorTicks: 1,
  });
  expect(phases.take().poseRealMs).toBe(0);
});

it('still counts a phase whose work throws, and passes the result through', () => {
  let clock = 0;
  const phases = new FramePhases(() => clock);
  expect(phases.time('syncWorld', () => 'drawn')).toBe('drawn');
  expect(() =>
    phases.time('syncWorld', () => {
      clock += 2;
      throw new Error('boom');
    }),
  ).toThrow('boom');
  expect(phases.take().syncWorldRealMs).toBe(2);
});

it('sums the shadow passes of every draw in a frame until reset', () => {
  const sums = new ShadowFrameAccumulator();
  sums.addMaps(2);
  sums.addItems({ cpuRealMs: 1, redraws: [1, 2] });
  sums.addMaps(3);
  sums.addItems({ cpuRealMs: 0.5, redraws: [4] });
  expect(sums.times).toEqual({ shadowMapsRealMs: 5, itemShadowRealMs: 1.5, itemShadowRedraws: 7 });
  sums.reset();
  expect(sums.times).toEqual({ shadowMapsRealMs: 0, itemShadowRealMs: 0, itemShadowRedraws: 0 });
});
