import type { DriveControls } from '@skelly/engine/input';

export interface DriverRouteParts {
  readonly controls: DriveControls;
  /** A replayed lap drives the car, so the live driving keys must change nothing while it runs. */
  readonly replaying: () => boolean;
  readonly reset: () => void;
  readonly cycleCamera: () => void;
}

export interface DriverRoute {
  /** Handles a key of the car's contexts; false for any other action. */
  press: (action: string) => boolean;
  /** Handles the release of a driving key that acts on its release; false for any other action. */
  release: (action: string) => boolean;
}

/** Sends each driving action to its owner: a bench command, or the pedals and gearing. */
export const createDriverRoute = (parts: DriverRouteParts): DriverRoute => ({
  press(action) {
    if (action === 'debug.drive-reset') {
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
  release: (action) => parts.controls.release(action),
});
