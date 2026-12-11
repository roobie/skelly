import { PressHoldInput, RELOAD_GESTURE_MS } from '@skelly/engine/input';

export const EXIT_ACTION = 'debug.drive-leave';

export interface ExitKey {
  press: (at: number) => void;
  release: (at: number) => void;
  /** Call once per frame: a press held past the threshold gets out. */
  update: (at: number) => void;
  cancel: () => void;
}

/**
 * One key works the door and gets out, as one key opens a door and goes through it on foot: a tap opens or shuts the
 * door, so getting out takes a hold and a door is never left by a stray press.
 */
export function createExitKey(actions: { held: () => boolean; door: () => void; leave: () => void }): ExitKey {
  const gesture = new PressHoldInput<string>({
    holdRealMs: () => RELOAD_GESTURE_MS.hold,
    tap: actions.door,
    hold: actions.leave,
  });
  return {
    press: (at) => gesture.keyDown(EXIT_ACTION, at),
    release: (at) => gesture.keyUp(EXIT_ACTION, at),
    update(at) {
      // The keyboard drops a press it cancels (focus lost, another context) without its release, so a press the key no
      // longer holds is dropped here before it can time out into getting out.
      if (!actions.held()) {
        gesture.cancel();
      }
      gesture.update(at);
    },
    cancel: () => gesture.cancel(),
  };
}
