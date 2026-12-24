import { DriveControls } from '@skelly/engine/input';
import { describe, expect, it } from 'vitest';
import { createDriverRoute } from '../src/debug/driveSpike/driverRoute.ts';
import { NO_KEYS, STEERING } from './driveSpikeKeys.ts';

const rig = () => {
  const controls = new DriveControls(STEERING);
  const calls: string[] = [];
  const state = { replaying: false };
  const route = createDriverRoute({
    controls,
    replaying: () => state.replaying,
    reset: () => void calls.push('reset'),
    cycleCamera: () => void calls.push('camera'),
  });
  return { controls, calls, state, route };
};

describe('the driver route', () => {
  it('takes the driving keys during a replay without acting on them, and acts on them again once it ends', () => {
    const { controls, state, route } = rig();
    route.press('drive.throttle-down');
    const setting = controls.throttleSettingPercent;

    state.replaying = true;
    expect(route.press('drive.range')).toBe(true);
    expect(route.press('drive.throttle-up')).toBe(true);
    expect(route.release('drive.throttle-up')).toBe(true);
    expect(controls.throttleSettingPercent).toBe(setting);
    expect(controls.step(NO_KEYS).changeRange).toBeUndefined();

    state.replaying = false;
    expect(route.press('drive.range')).toBe(true);
    expect(controls.step(NO_KEYS).changeRange).toBe(true);
    route.press('drive.throttle-up');
    route.release('drive.throttle-up');
    expect(controls.throttleSettingPercent).toBeGreaterThan(setting);
  });

  it('leaves an action it does not own to the caller', () => {
    const { route } = rig();

    expect(route.press('debug.gate')).toBe(false);
    expect(route.press('world.interact')).toBe(false);
    expect(route.release('debug.gate')).toBe(false);
  });

  it('still lets a replay be righted and its view cycled', () => {
    const { calls, state, route } = rig();
    state.replaying = true;

    route.press('debug.drive-reset');
    route.press('debug.drive-camera');

    expect(calls).toEqual(['reset', 'camera']);
  });
});
