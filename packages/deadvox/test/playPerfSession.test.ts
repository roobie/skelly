import type { DebugHooks, FrameObservation } from '@skelly/presentation/debug';
import { afterEach, expect, it, vi } from 'vitest';
import { createPlayPerf } from '../src/debug/playPerf/index.ts';

afterEach(() => vi.unstubAllGlobals());

const observation = (startRealMs: number): FrameObservation => ({
  drawId: null,
  drawSkipped: false,
  startRealMs,
  paused: false,
  renderScale: 1,
  adaptiveScale: false,
  draws: null,
  workRealMs: 1,
  simulationRealMs: 1,
  renderRealMs: null,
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
});

const session = () => {
  vi.stubGlobal('document', {
    visibilityState: 'visible',
    hasFocus: () => true,
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
  });
  vi.stubGlobal('addEventListener', vi.fn());
  vi.stubGlobal('removeEventListener', vi.fn());
  const earlier = vi.fn();
  const graphics = { values: {}, onChange: earlier as ((key: string, from: unknown, to: unknown) => void) | undefined };
  const hooks = {
    engine: { config: { scale: {} }, renderer: undefined, shadows: undefined, graphics },
    showNotice: vi.fn(),
  };
  const offered: { name: string; json: string }[] = [];
  const playPerf = createPlayPerf(
    hooks as unknown as DebugHooks,
    { offer: (name, json) => offered.push({ name, json }) },
    10,
  );
  return { playPerf, graphics, earlier, offered };
};

it('notes a graphics change made during a recording, still tells the earlier listener, and restores it on stop', () => {
  const { playPerf, graphics, earlier, offered } = session();
  playPerf.toggle();
  expect(graphics.onChange).not.toBe(earlier);
  graphics.onChange?.('renderScale', 1, 0.5);
  expect(earlier).toHaveBeenCalledWith('renderScale', 1, 0.5);
  playPerf.observeFrame(observation(0));
  playPerf.observeFrame(observation(10));
  playPerf.toggle();
  expect(graphics.onChange).toBe(earlier);
  const [file] = offered;
  const { events } = JSON.parse(file!.json) as { events: { kind: string; detail: { key: string } }[] };
  expect(events.map(({ kind, detail }) => [kind, detail.key])).toEqual([['setting-change', 'renderScale']]);
});
