import { DriveControls, type DriveKeys } from '@skelly/engine/input';
import { LOCKS_HOLD_STEPS } from '@skelly/engine/internal/game/driverControls.ts';
import {
  DOUBLE_PRESS_STEPS,
  SETTING_MAX_PERCENT,
  SETTING_MIN_PERCENT,
  SETTING_STEP_PERCENT,
  ThrottlePedal,
} from '@skelly/engine/internal/game/throttlePedal.ts';
import { type DriveInput, REVERSE_GEAR } from '@skelly/engine/vehicles';
import { describe, expect, it } from 'vitest';
import { LONG_HOLD_STEPS, NO_KEYS, STEERING } from './driveKeys.ts';

const CLOSE = 6;
const held = (keys: Partial<DriveKeys>, steps: number, controls: DriveControls): DriveInput[] =>
  Array.from({ length: steps }, () => controls.step({ ...NO_KEYS, ...keys }));

/** The pedal's openings over `steps` steps with the throttle key held or not. */
const pedalSteps = (pedal: ThrottlePedal, keyHeld: boolean, steps: number): number[] =>
  Array.from({ length: steps }, () => pedal.step(keyHeld));

/** A pedal set below full, so a fully opened pedal is told from one at its setting. */
const loweredPedal = (): ThrottlePedal => {
  const pedal = new ThrottlePedal();
  pedal.lower();
  return pedal;
};

describe('drive controls', () => {
  it('steers a little per step, reaches full lock when held and centres faster than it turned', () => {
    const controls = new DriveControls(STEERING);
    const turning = held({ right: true }, LONG_HOLD_STEPS, controls).map(({ steer }) => steer);
    const centring = held({}, LONG_HOLD_STEPS, controls).map(({ steer }) => steer);

    expect(turning[0]).toBeGreaterThan(0);
    expect(turning[0]).toBeLessThan(1);
    expect(turning.at(-1)).toBe(1);
    expect(centring.at(-1)).toBe(0);
    expect(centring.indexOf(0)).toBeLessThan(turning.indexOf(1));
  });

  it('turns the other way at the turning rate once the wheel passes centre', () => {
    const controls = new DriveControls(STEERING);
    held({ right: true }, LONG_HOLD_STEPS, controls);
    const across = held({ left: true }, LONG_HOLD_STEPS, controls).map(({ steer }) => steer);
    const fresh = held({ left: true }, LONG_HOLD_STEPS, new DriveControls(STEERING)).map(({ steer }) => steer);
    const pastCentre = across.findIndex((steer) => steer < 0);

    expect(across.at(-1)).toBe(-1);
    expect(across[pastCentre + 1]! - across[pastCentre]!).toBeCloseTo(fresh[1]! - fresh[0]!, CLOSE);
  });

  it('keeps the brake key a brake at a standstill, selecting no gear', () => {
    const input = new DriveControls(STEERING).step({ ...NO_KEYS, brake: true });

    expect(input).toMatchObject({ throttle: 0, brake: 1 });
    expect(input.shift).toBeUndefined();
  });

  it('sends a shift with the next step alone, the last one asked for', () => {
    const controls = new DriveControls(STEERING);
    controls.shift(2);
    controls.shift(REVERSE_GEAR);

    expect(controls.step(NO_KEYS).shift).toBe(REVERSE_GEAR);
    expect(controls.step(NO_KEYS).shift).toBeUndefined();
  });

  it('sends a change of range from its key with the next step alone', () => {
    const controls = new DriveControls(STEERING);
    expect(controls.press('drive.range')).toBe(true);

    expect(controls.step(NO_KEYS).changeRange).toBe(true);
    expect(controls.step(NO_KEYS).changeRange).toBeUndefined();
  });

  it('asks once of the locks, for the next stage on a tap’s release and for a release of all by a hold', () => {
    const controls = new DriveControls(STEERING);
    const asked = (steps: number, down: boolean) =>
      held({ locks: down }, steps, controls).flatMap(({ changeLocks, releaseLocks }) => [
        ...(changeLocks ? ['next'] : []),
        ...(releaseLocks ? ['release'] : []),
      ]);

    controls.press('drive.locks');
    expect(asked(LOCKS_HOLD_STEPS - 1, true), 'while the key is down').toEqual([]);
    controls.release('drive.locks');
    expect(asked(3, false), 'a tap').toEqual(['next']);

    controls.press('drive.locks');
    expect(asked(LOCKS_HOLD_STEPS + 3, true), 'a hold').toEqual(['release']);
    controls.release('drive.locks');
    expect(asked(3, false), 'the key coming up after a hold').toEqual([]);

    controls.press('drive.locks');
    controls.reset();
    controls.release('drive.locks');
    expect(asked(3, false), 'a press forgotten by a reset').toEqual([]);

    controls.press('drive.locks');
    expect([...asked(1, true), ...asked(LOCKS_HOLD_STEPS, false)], 'a key let go of with no release').toEqual([]);
  });

  it('centres the wheel, closes the pedal, forgets an unsent shift and a throttle press, and keeps the setting on reset', () => {
    const controls = new DriveControls(STEERING);
    controls.press('drive.throttle-down');
    const setting = controls.throttleSettingPercent;
    controls.press('drive.throttle');
    held({ left: true, throttle: true }, LONG_HOLD_STEPS, controls);
    controls.shift(2);
    controls.press('drive.throttle');
    controls.reset();

    const input = controls.step(NO_KEYS);
    expect(input.steer).toBe(0);
    expect(input.shift).toBeUndefined();
    expect(input.throttle).toBe(0);
    expect(controls.throttleSettingPercent).toBe(setting);
    controls.press('drive.throttle');
    expect(held({ throttle: true }, LONG_HOLD_STEPS, controls).at(-1)?.throttle).toBe(setting / 100);
  });

  it('forgets a raise key pressed before a reset, so its release after a handoff steps nothing', () => {
    const controls = new DriveControls(STEERING);
    controls.press('drive.throttle-down');
    const setting = controls.throttleSettingPercent;
    controls.press('drive.throttle-up');
    controls.reset();
    controls.release('drive.throttle-up');

    expect(controls.throttleSettingPercent).toBe(setting);
  });
});

describe('throttle pedal', () => {
  it('eases open to the setting while the key is held and springs shut sooner once it is let go', () => {
    const pedal = loweredPedal();
    const setting = pedal.settingPercent / 100;
    pedal.press();
    const opening = pedalSteps(pedal, true, LONG_HOLD_STEPS);
    const closing = pedalSteps(pedal, false, LONG_HOLD_STEPS);

    expect(opening[0]).toBeGreaterThan(0);
    expect(opening[0]).toBeLessThan(setting);
    expect(opening.at(-1)).toBe(setting);
    expect(opening.slice(opening.indexOf(setting)).every((value) => value === setting)).toBe(true);
    expect(closing.at(-1)).toBe(0);
    expect(closing.indexOf(0)).toBeLessThan(opening.indexOf(setting));
  });

  it('keeps the setting between its least and its greatest', () => {
    const pedal = new ThrottlePedal();
    const pastEitherEnd = (SETTING_MAX_PERCENT - SETTING_MIN_PERCENT) / SETTING_STEP_PERCENT + 1;
    for (let i = 0; i < pastEitherEnd; i++) {
      pedal.lower();
    }
    expect(pedal.settingPercent).toBe(SETTING_MIN_PERCENT);
    for (let i = 0; i < pastEitherEnd; i++) {
      pedal.raise();
    }
    expect(pedal.settingPercent).toBe(SETTING_MAX_PERCENT);
  });

  it('opens fully on a second press while held, and back to the setting after a release', () => {
    const pedal = loweredPedal();
    pedal.press();
    pedalSteps(pedal, true, 1);
    pedalSteps(pedal, false, 1);
    pedal.press();
    const full = pedalSteps(pedal, true, LONG_HOLD_STEPS);
    pedalSteps(pedal, false, LONG_HOLD_STEPS);
    pedal.press();
    const again = pedalSteps(pedal, true, LONG_HOLD_STEPS);

    expect(full.at(-1)).toBe(1);
    expect(again.at(-1)).toBe(pedal.settingPercent / 100);
  });

  it.each([
    { apart: 0, double: true },
    { apart: DOUBLE_PRESS_STEPS, double: true },
    { apart: DOUBLE_PRESS_STEPS + 1, double: false },
  ])('counts presses $apart steps apart as a double press: $double', ({ apart, double }) => {
    const pedal = loweredPedal();
    pedal.press();
    pedalSteps(pedal, false, apart);
    pedal.press();

    expect(pedalSteps(pedal, true, LONG_HOLD_STEPS).at(-1)).toBe(double ? 1 : pedal.settingPercent / 100);
  });

  it('counts no double press when the key is pressed again right after a hold longer than the window', () => {
    const pedal = loweredPedal();
    pedal.press();
    pedalSteps(pedal, true, DOUBLE_PRESS_STEPS + 1);
    pedalSteps(pedal, false, 1);
    pedal.press();

    expect(pedalSteps(pedal, true, LONG_HOLD_STEPS).at(-1)).toBe(pedal.settingPercent / 100);
  });
});
