import type { DriveReading } from '@skelly/engine/vehicles';
import { describe, expect, it } from 'vitest';
import { type DriveInput, IDLE_INPUT } from '../src/debug/driveSpike/driveInput.ts';
import { spikeSoundState } from '../src/debug/driveSpike/soundState.ts';

const pose = {
  position: { x: 0, y: 0, z: 0 },
  rotation: { x: 0, y: 0, z: 0, w: 1 },
  heading: 0,
  velocity: { x: 0, y: 0, z: 0 },
  speed: 0,
  angularSpeed: 0,
};

const engineAt = (drive: DriveReading, input: DriveInput) =>
  spikeSoundState({
    car: { wheels: [] },
    pose,
    drive,
    wheelPoses: [],
    input,
    source: { blockAt: () => 0, blockSize: 1 },
    blocks: [],
  }).engine;

describe('the drive spike sound state', () => {
  it("gives the engine the driveline's revolutions per minute as the per-second rate a voice's range is in", () => {
    const engine = engineAt({ gear: 1, revs: 3000, stalled: false, torques: [] }, IDLE_INPUT);
    expect(engine?.revolutionRate).toBe(50);
  });

  it('has no engine to sound once it has stalled, whatever the throttle', () => {
    const engine = engineAt({ gear: 1, revs: 0, stalled: true, torques: [] }, { ...IDLE_INPUT, throttle: 1 });
    expect(engine).toBeUndefined();
  });
});
