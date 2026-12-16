import { PressHoldInput } from './pressHoldInput.ts';
import { RELOAD_GESTURE_MS } from './reloadInput.ts';

export const EXIT_ACTION = 'drive.leave';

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
  // The keyboard drops a press it cancels (focus lost, another context) without its release. The key does not repeat,
  // so a new press means any press still pending was dropped, and a press the key no longer holds is dropped too, so
  // neither times out into getting out.
  return {
    press(at) {
      gesture.cancel();
      gesture.keyDown(EXIT_ACTION, at);
    },
    release: (at) => gesture.keyUp(EXIT_ACTION, at),
    update(at) {
      if (!actions.held()) {
        gesture.cancel();
      }
      gesture.update(at);
    },
    cancel: () => gesture.cancel(),
  };
}
