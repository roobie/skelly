import { describe, expect, it } from 'vitest';
import { IDLE_INPUT } from '../src/debug/driveSpike/driveInput.ts';
import { spikeSoundState } from '../src/debug/driveSpike/soundState.ts';

const pose = {
  position: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
  heading: 0,
  velocity: { x: 0, y: 0, z: 0 },
  speed: 0,
  angularSpeed: 0,
};

describe('the drive spike sound state', () => {
  it("gives the engine the driveline's revolutions per minute as the per-second rate a voice's range is in", () => {
    const state = spikeSoundState({
      car: { wheels: [] },
      pose,
      drive: { gear: 1, revs: 3000, stalled: false, torques: [] },
      wheelPoses: [],
      input: IDLE_INPUT,
      source: { blockAt: () => 0, blockSize: 1 },
      blocks: [],
    });
    expect(state.engine.revolutionRate).toBe(50);
  });
});
