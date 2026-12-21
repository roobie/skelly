import { type DriveControls, EXIT_ACTION, type ExitKey } from '@skelly/engine/input';

export interface DriverRouteParts {
  readonly controls: DriveControls;
  readonly exitKey: ExitKey;
  /** A replayed lap drives the car, so the live driving keys must change nothing while it runs. */
  readonly replaying: () => boolean;
  readonly reset: () => void;
  readonly cycleCamera: () => void;
  readonly now: () => number;
}

export interface DriverRoute {
  /** Handles a key of the driving context; false for any other action. */
  press: (action: string) => boolean;
  /** Handles the release of a driving key that acts on its release; false for any other action. */
  release: (action: string) => boolean;
}

/** Sends each driving action to its owner: the exit key, a bench command, or the pedals and gearing. */
export const createDriverRoute = (parts: DriverRouteParts): DriverRoute => ({
  press(action) {
    if (action === EXIT_ACTION) {
      parts.exitKey.press(parts.now());
    } else if (action === 'debug.drive-reset') {
      parts.reset();
    } else if (action === 'debug.drive-camera') {
      parts.cycleCamera();
    } else if (parts.replaying()) {
      return parts.controls.owns(action);
    } else {
      return parts.controls.press(action);
    }
    return true;
  },
  release(action) {
    if (action === EXIT_ACTION) {
      parts.exitKey.release(parts.now());
      return true;
    }
    return parts.controls.release(action);
  },
});
