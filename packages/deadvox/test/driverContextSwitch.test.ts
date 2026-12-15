// @vitest-environment happy-dom

import { BindingRegistry } from '@skelly/engine/input';
import { bindingConflict } from '@skelly/engine/internal/game/bindingRegistry.ts';
import { controlsCardRows } from '@skelly/presentation/internal/presentation/controls.ts';
import { drivingContextFor, isDriverCommandFor } from '@skelly/presentation/internal/presentation/driverConsumer.ts';
import { type InputCommand, KeyboardInput } from '@skelly/presentation/internal/presentation/inputBindings.ts';
import { describe, expect, it } from 'vitest';
import { INPUT_BINDINGS } from '../src/product/controls.ts';

const key = (code: string, repeat = false) => ({
  code,
  shiftKey: false,
  altKey: false,
  ctrlKey: false,
  metaKey: false,
  repeat,
  isComposing: false,
  timeStamp: 0,
});

/** The shipped bindings with the driver's context and routing chosen exactly as play chooses them. */
const rig = () => {
  const store = new Map<string, string>();
  const registry = new BindingRegistry(INPUT_BINDINGS, {
    getItem: (name) => store.get(name) ?? null,
    setItem: (name, value) => void store.set(name, value),
    removeItem: (name) => void store.delete(name),
  });
  const consumer = { drivesAvatar: false };
  const keyboard = new KeyboardInput(registry);
  keyboard.context = () => ({ debug: true, context: drivingContextFor(consumer) ?? 'play' });
  const delivered: InputCommand[] = [];
  keyboard.command = (command) => {
    if (isDriverCommandFor(consumer, command.action)) {
      delivered.push(command);
    }
  };
  const code = (action: string) => registry.chords(action)[0]!.code;
  return { keyboard, consumer, delivered, code };
};

describe('the driving context follows the driver consumer', () => {
  it('shows no driving key while a restored seat is pending, and takes keys once the consumer drives', () => {
    const { keyboard, consumer, delivered, code } = rig();
    const throttle = code('drive.throttle');

    keyboard.press(key(throttle));
    expect(keyboard.held('drive.throttle')).toBe(false);
    keyboard.release(key(throttle));
    expect(delivered).toEqual([]);

    consumer.drivesAvatar = true;
    keyboard.press(key(throttle));
    expect(keyboard.held('drive.throttle')).toBe(true);
    expect(delivered.map(({ action, phase }) => `${action} ${phase}`)).toEqual(['drive.throttle down']);
  });

  it('drops a key held into the car at handoff and suppresses it through re-entry until it is released and pressed again', () => {
    const { keyboard, consumer, delivered, code } = rig();
    const throttle = code('drive.throttle');
    consumer.drivesAvatar = true;
    keyboard.press(key(throttle));
    delivered.length = 0;

    consumer.drivesAvatar = false;
    keyboard.sync();
    expect(keyboard.held('drive.throttle')).toBe(false);

    consumer.drivesAvatar = true;
    keyboard.sync();
    keyboard.press(key(throttle, true));
    expect(keyboard.held('drive.throttle')).toBe(false);

    keyboard.release(key(throttle));
    expect(delivered).toEqual([]);
    keyboard.press(key(throttle));
    expect(delivered.map(({ action, phase }) => `${action} ${phase}`)).toEqual(['drive.throttle down']);
  });

  it('hands a release made after the car went to the outgoing context no stale release', () => {
    const { keyboard, consumer, delivered, code } = rig();
    const throttle = code('drive.throttle');
    consumer.drivesAvatar = true;
    keyboard.press(key(throttle));
    delivered.length = 0;

    consumer.drivesAvatar = false;
    keyboard.release(key(throttle));
    expect(delivered).toEqual([]);
  });

  it('drops the debug gate held across either side of the car', () => {
    const { keyboard, consumer, code } = rig();
    const gate = code('debug.gate');

    keyboard.press(key(gate));
    expect(keyboard.held('debug.gate')).toBe(true);
    consumer.drivesAvatar = true;
    keyboard.sync();
    expect(keyboard.held('debug.gate')).toBe(false);

    keyboard.release(key(gate));
    keyboard.press(key(gate));
    expect(keyboard.held('debug.gate')).toBe(true);
    consumer.drivesAvatar = false;
    keyboard.sync();
    expect(keyboard.held('debug.gate')).toBe(false);
  });
});

describe('the driving rows are player controls', () => {
  const driveIds = INPUT_BINDINGS.filter(({ id }) => id.startsWith('drive.')).map(({ id }) => id);
  const benchIds = INPUT_BINDINGS.filter(
    ({ id }) => id.startsWith('debug.drive-') && !id.startsWith('debug.drive-spike'),
  ).map(({ id }) => id);

  it('lists every driving row in a player run and keeps the bench-only rows out of it', () => {
    const listed = controlsCardRows(new BindingRegistry(INPUT_BINDINGS)).map(({ id }) => id);

    expect(driveIds.length).toBeGreaterThan(0);
    expect(benchIds.length).toBeGreaterThan(0);
    expect(driveIds.filter((id) => !listed.includes(id))).toEqual([]);
    expect(benchIds.filter((id) => listed.includes(id))).toEqual([]);
  });

  it('keeps the shipped keys free of conflicts in a player run and in a debug run', () => {
    expect(bindingConflict(INPUT_BINDINGS, new Map(), false)).toBeUndefined();
    expect(bindingConflict(INPUT_BINDINGS, new Map(), true)).toBeUndefined();
  });
});
