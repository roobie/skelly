// @vitest-environment happy-dom

import { BindingRegistry, RELOAD_GESTURE_MS } from '@skelly/engine/input';
import { KeyboardInput } from '@skelly/presentation/internal/presentation/inputBindings.ts';
import { expect, it } from 'vitest';
import { createExitKey, EXIT_ACTION } from '../src/debug/driveSpike/exitKey.ts';

it('drops an exit press the keyboard cancels, and takes the next press as its own tap or hold', () => {
  const keyboard = new KeyboardInput(
    new BindingRegistry([
      {
        id: EXIT_ACTION,
        description: 'Fixture exit key',
        contexts: ['debug-driving'],
        defaults: [{ code: 'KeyF' }],
        commands: [{ id: EXIT_ACTION, kind: 'press' }],
      },
    ]),
  );
  keyboard.context = () => ({ context: 'debug-driving', debug: true });
  const done: string[] = [];
  let now = 0;
  const exit = createExitKey({
    held: () => keyboard.held(EXIT_ACTION),
    door: () => done.push('door'),
    leave: () => done.push('leave'),
  });
  keyboard.command = ({ action, phase }) => {
    if (action === EXIT_ACTION) {
      (phase === 'down' ? exit.press : exit.release)(now);
    }
  };
  const remove = keyboard.install();
  const canvas = document.createElement('canvas');
  document.body.append(canvas);
  const key = (type: 'keydown' | 'keyup') =>
    canvas.dispatchEvent(new KeyboardEvent(type, { bubbles: true, cancelable: true, code: 'KeyF' }));
  const holdPast = () => {
    now += RELOAD_GESTURE_MS.hold + 1;
    exit.update(now);
  };
  try {
    key('keydown');
    keyboard.cancel(undefined, false, 'window-blur');
    key('keyup');
    holdPast();
    expect(done).toEqual([]);

    key('keydown');
    holdPast();
    key('keyup');
    expect(done).toEqual(['leave']);

    // A tap straight after a cancelled press, before a frame updates the key, works the door.
    done.length = 0;
    key('keydown');
    keyboard.cancel(undefined, false, 'window-blur');
    key('keyup');
    now += RELOAD_GESTURE_MS.hold + 1;
    key('keydown');
    key('keyup');
    expect(done).toEqual(['door']);
  } finally {
    remove();
    canvas.remove();
  }
});
