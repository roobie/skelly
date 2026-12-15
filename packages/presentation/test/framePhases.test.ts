import { expect, it, vi } from 'vitest';
import { FramePhases } from '../src/presentation/framePhases.ts';
import { ShadowFrameAccumulator } from '../src/render/shadowFrameTimes.ts';

it('sums a phase over every bracket of a frame and starts afresh when reset', () => {
  let clock = 0;
  const phases = new FramePhases(() => clock);
  phases.measuring = true;
  for (const spent of [3, 4]) {
    const started = phases.begin();
    clock += spent;
    phases.end('pose', started);
  }
  for (const spent of [5, 1]) {
    phases.actorTick.begin('active');
    clock += spent;
    phases.actorTick.end('active');
  }
  phases.actorTick.begin('background');
  clock += 2;
  phases.actorTick.end('background');
  expect(phases.read()).toEqual({
    syncWorldRealMs: 0,
    poseRealMs: 7,
    activeActorTickRealMs: 6,
    activeActorTicks: 2,
    backgroundActorTickRealMs: 2,
    backgroundActorTicks: 1,
  });
  phases.reset();
  expect(phases.read().poseRealMs).toBe(0);
});

it('reads no clock and sums nothing while no recording is measuring', () => {
  const clock = vi.fn(() => 1);
  const phases = new FramePhases(clock);
  const started = phases.begin();
  phases.end('syncWorld', started);
  phases.actorTick.begin('active');
  phases.actorTick.end('active');
  expect(clock).not.toHaveBeenCalled();
  expect(phases.read().activeActorTicks).toBe(0);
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
