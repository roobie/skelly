// @vitest-environment happy-dom

import { BindingRegistry } from '@skelly/engine/input';
import { controlsCardRows } from '@skelly/presentation/internal/presentation/controls.ts';
import { type InputCommand, KeyboardInput } from '@skelly/presentation/internal/presentation/inputBindings.ts';
import { describe, expect, it } from 'vitest';
import { carContextOf } from '../src/debug/driveSpike/drivesCar.ts';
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

const CAR = 7;
const WHEEL = 'driver';

/**
 * The shipped bindings with the driver's context chosen by the spike's own readiness decision over a session state, not
 * from a flag set by hand.
 */
const rig = () => {
  const store = new Map<string, string>();
  const registry = new BindingRegistry(INPUT_BINDINGS, {
    getItem: (name) => store.get(name) ?? null,
    setItem: (name, value) => void store.set(name, value),
    removeItem: (name) => void store.delete(name),
  });
  const session: {
    dead: object | undefined;
    seatedIn: number | undefined;
    seat: string;
    taken: number | undefined;
  } = { dead: undefined, seatedIn: undefined, seat: WHEEL, taken: CAR };
  const carContext = () =>
    carContextOf(
      session,
      session.seatedIn === undefined ? undefined : { vehicleId: session.seatedIn, fittingId: session.seat },
      session.taken === undefined ? undefined : { id: session.taken, driverSeatId: WHEEL },
    );
  const keyboard = new KeyboardInput(registry);
  keyboard.context = () => ({ debug: true, context: carContext() ?? 'play' });
  const emitted: string[] = [];
  keyboard.command = ({ action, phase }: InputCommand) => void emitted.push(`${action} ${phase}`);
  const code = (action: string) => registry.chords(action)[0]!.code;
  return { keyboard, registry, session, emitted, code };
};

describe('the driving context follows the spike taking the player as driver', () => {
  it('shows no driving key at a wheel the spike has not taken, and takes keys once it has', () => {
    const { keyboard, session, emitted, code } = rig();
    const throttle = code('drive.throttle');

    session.seatedIn = CAR;
    session.taken = undefined;
    keyboard.press(key(throttle));
    expect(keyboard.held('drive.throttle')).toBe(false);
    keyboard.release(key(throttle));
    expect(emitted.filter((command) => command.startsWith('drive.'))).toEqual([]);

    session.taken = CAR;
    keyboard.press(key(throttle));
    expect(keyboard.held('drive.throttle')).toBe(true);
    expect(emitted.filter((command) => command.startsWith('drive.'))).toEqual(['drive.throttle down']);
  });

  it('shows no driving key for a seat in another vehicle or once the body is dead', () => {
    const { keyboard, session, code } = rig();
    const throttle = code('drive.throttle');

    session.seatedIn = CAR + 1;
    keyboard.press(key(throttle));
    expect(keyboard.held('drive.throttle')).toBe(false);
    keyboard.release(key(throttle));

    session.seatedIn = CAR;
    session.dead = { cause: 'test', time: 0 };
    keyboard.press(key(throttle));
    expect(keyboard.held('drive.throttle')).toBe(false);
  });

  it('gives a passenger the use key but no pedal, and the driver both', () => {
    const { keyboard, session, emitted, code } = rig();
    session.seatedIn = CAR;
    session.seat = 'passenger';
    for (const action of ['drive.throttle', 'drive.brake', 'world.interact']) {
      keyboard.press(key(code(action)));
      keyboard.release(key(code(action)));
    }
    expect(emitted).toEqual(['world.interact down', 'world.interact up']);

    emitted.length = 0;
    session.seat = WHEEL;
    keyboard.press(key(code('drive.throttle')));
    expect(keyboard.held('drive.throttle')).toBe(true);
  });

  it('drops a pedal held while the player moves out of the driver seat', () => {
    const { keyboard, session, code } = rig();
    session.seatedIn = CAR;
    keyboard.press(key(code('drive.throttle')));
    expect(keyboard.held('drive.throttle')).toBe(true);

    session.seat = 'passenger';
    keyboard.sync();
    expect(keyboard.held('drive.throttle')).toBe(false);
  });

  it('drops the use key held into or out of the car, so its press acts on nothing there', () => {
    const { keyboard, session, emitted, code } = rig();
    const use = code('world.interact');

    for (const seatedIn of [CAR, undefined]) {
      keyboard.press(key(use));
      session.seatedIn = seatedIn;
      keyboard.sync();
      expect(keyboard.held('world.interact')).toBe(false);
      emitted.length = 0;
      keyboard.release(key(use));
      expect(emitted).toEqual([]);
    }
  });

  it('keeps the debug gate held over a move to the wheel, so a pedal pressed there is still the gate’s', () => {
    const { keyboard, session, code } = rig();
    session.seatedIn = CAR;
    session.seat = 'passenger';
    keyboard.sync();
    keyboard.press(key(code('debug.gate')));

    session.seat = WHEEL;
    keyboard.sync();
    keyboard.press(key(code('drive.throttle')));

    expect(keyboard.held('debug.gate')).toBe(true);
    expect(keyboard.held('drive.throttle')).toBe(false);
  });

  it('drops a key held into the car at handoff and keeps it suppressed through re-entry until it is released and pressed again', () => {
    const { keyboard, session, emitted, code } = rig();
    const throttle = code('drive.throttle');
    session.seatedIn = CAR;
    keyboard.press(key(throttle));
    emitted.length = 0;

    session.seatedIn = undefined;
    keyboard.sync();
    expect(keyboard.held('drive.throttle')).toBe(false);

    session.seatedIn = CAR;
    keyboard.sync();
    // A fresh down, not an auto-repeat: only the block set at the handoff stops it.
    keyboard.press(key(throttle));
    expect(keyboard.held('drive.throttle')).toBe(false);

    keyboard.release(key(throttle));
    expect(emitted).toEqual([]);
    keyboard.press(key(throttle));
    expect(emitted).toEqual(['drive.throttle down']);
  });

  it('emits no release for a driving key let go after the car went to the outgoing context', () => {
    const { keyboard, session, emitted, code } = rig();
    const throttle = code('drive.throttle');
    session.seatedIn = CAR;
    keyboard.press(key(throttle));
    emitted.length = 0;

    session.seatedIn = undefined;
    keyboard.release(key(throttle));
    expect(emitted).toEqual([]);
  });

  it('drops the debug gate held across either side of the car', () => {
    const { keyboard, session, code } = rig();
    const gate = code('debug.gate');

    keyboard.press(key(gate));
    expect(keyboard.held('debug.gate')).toBe(true);
    session.seatedIn = CAR;
    keyboard.sync();
    expect(keyboard.held('debug.gate')).toBe(false);

    keyboard.release(key(gate));
    keyboard.press(key(gate));
    expect(keyboard.held('debug.gate')).toBe(true);
    session.seatedIn = undefined;
    keyboard.sync();
    expect(keyboard.held('debug.gate')).toBe(false);
  });

  it('keeps the held pedal and steering keys when the bench cycles the camera or rights the car', () => {
    const { keyboard, session, emitted, code } = rig();
    session.seatedIn = CAR;
    const held = ['drive.throttle', 'drive.steer-left'];
    for (const action of held) {
      keyboard.press(key(code(action)));
    }
    emitted.length = 0;

    for (const action of ['debug.drive-camera', 'debug.drive-reset']) {
      keyboard.press(key(code(action)));
      keyboard.release(key(code(action)));
    }

    expect(emitted).toEqual([
      'debug.drive-camera down',
      'debug.drive-camera up',
      'debug.drive-reset down',
      'debug.drive-reset up',
    ]);
    expect(held.filter((action) => !keyboard.held(action))).toEqual([]);
  });
});

describe('the driving rows are player controls', () => {
  const driveIds = INPUT_BINDINGS.filter(({ id }) => id.startsWith('drive.')).map(({ id }) => id);
  const benchIds = INPUT_BINDINGS.filter(
    ({ id }) => id.startsWith('debug.drive-') && !id.startsWith('debug.drive-spike'),
  ).map(({ id }) => id);

  it('resolves every driving action at the wheel and none of them on foot', () => {
    /** The actions that pressing `action`'s own key in `context` reaches, held or commanded. */
    const reached = (action: string, context: 'driving' | 'play'): string[] => {
      const { keyboard, registry, emitted, code } = rig();
      keyboard.context = () => ({ debug: false, context });
      const { modifier } = registry.chords(action)[0]!;
      const event = { ...key(code(action)), ...(modifier ? { [`${modifier}Key`]: true } : {}) };
      keyboard.press(event);
      const held = driveIds.filter((id) => keyboard.held(id));
      keyboard.release(event);
      return [...held, ...emitted.map((command) => command.split(' ')[0]!)];
    };

    expect(driveIds.length).toBeGreaterThan(0);
    expect(driveIds.filter((id) => !reached(id, 'driving').includes(id))).toEqual([]);
    expect(driveIds.flatMap((id) => reached(id, 'play').filter((other) => other.startsWith('drive.')))).toEqual([]);
  });

  it('lists every driving row in a player run and keeps the bench-only rows out of it', () => {
    const listed = controlsCardRows(new BindingRegistry(INPUT_BINDINGS)).map(({ id }) => id);

    expect(driveIds.length).toBeGreaterThan(0);
    expect(benchIds.length).toBeGreaterThan(0);
    expect(driveIds.filter((id) => !listed.includes(id))).toEqual([]);
    expect(benchIds.filter((id) => listed.includes(id))).toEqual([]);
  });
});
