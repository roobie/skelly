import { realTimestamp } from '@skelly/engine/sim';
import { describe, expect, it, vi } from 'vitest';
import type { DebugRuntime, FrameObservation, WorldCounts } from '../src/presentation/debugInterface.ts';
import { FrameObserver } from '../src/presentation/frameObserver.ts';
import { FramePhases } from '../src/presentation/framePhases.ts';
import { NO_SHADOW_FRAME_TIMES } from '../src/render/shadowFrameTimes.ts';

const setup = (options: { renderer?: boolean; observing?: boolean } = {}) => {
  const { renderer = true, observing = true } = options;
  const seen: FrameObservation[] = [];
  const mood = { drawCount: 0, renderScale: 1, adaptiveActive: false, onGpuResult: undefined };
  const state = { paused: false, position: [0, 0, 0] as [number, number, number] };
  const clock = vi.fn(() => 0);
  const phases = new FramePhases(clock);
  const worldCounts = vi.fn(
    (): WorldCounts => ({ position: state.position, pending: 0, holes: 0, entities: 0, actors: 0 }),
  );
  const debug = {
    observesFrames: observing,
    observeFrame: (observation: FrameObservation) => seen.push(observation),
    observeGpuResult: () => undefined,
  };
  const observer = new FrameObserver({
    mood: renderer ? mood : undefined,
    shadows: { shadowFrame: NO_SHADOW_FRAME_TIMES },
    phases,
    drawSubmission: () => null,
    worldCounts,
    measures: () => ({ simulationRealMs: 1, renderRealMs: 1, meshingQueueRealMs: 0 }),
    simulationPaused: () => state.paused,
    debug: () => debug as unknown as DebugRuntime,
  });
  const frame = (at: number): void => {
    observer.begin();
    observer.end(realTimestamp(at), 1);
  };
  return { frame, seen, mood, state, clock, phases, worldCounts };
};

describe('frame observer', () => {
  it('copies the world position so the player moving on cannot change an earlier sample', () => {
    const { frame, seen, state } = setup();
    frame(0);
    state.position[0] = 99;
    expect(seen[0]?.world?.position).toEqual([0, 0, 0]);
  });

  it('reports the simulation pause itself, not only the menu', () => {
    const { frame, seen, state } = setup();
    state.paused = true;
    frame(0);
    expect(seen[0]?.paused).toBe(true);
  });

  it('names a draw only when one began, and tells a skipped draw from play without a renderer', () => {
    const { frame, seen, mood } = setup();
    mood.drawCount = 1;
    frame(0);
    frame(16);
    mood.drawCount = 2;
    frame(32);
    expect(seen.map(({ drawId, drawSkipped }) => ({ drawId, drawSkipped }))).toEqual([
      { drawId: 1, drawSkipped: false },
      { drawId: null, drawSkipped: true },
      { drawId: 2, drawSkipped: false },
    ]);
    const rendererless = setup({ renderer: false });
    rendererless.frame(0);
    expect(rendererless.seen[0]).toMatchObject({ drawId: null, drawSkipped: false });
  });

  it('reads the world about once a second', () => {
    const { frame, seen } = setup();
    frame(0);
    frame(500);
    frame(1000);
    expect(seen.map((observed) => observed.world !== undefined)).toEqual([true, false, true]);
  });

  it('builds and measures nothing for a frame nobody records', () => {
    const { frame, seen, clock, phases, worldCounts } = setup({ observing: false });
    frame(0);
    const started = phases.begin();
    phases.end('pose', started);
    expect(seen).toEqual([]);
    expect(clock).not.toHaveBeenCalled();
    expect(worldCounts).not.toHaveBeenCalled();
  });
});
