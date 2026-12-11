import type { KeyboardInput } from './inputBindings.ts';

export const MAP_SLICE_ACTIONS = ['debug.map-slice-down', 'debug.map-slice-up', 'debug.map-slice-surface'] as const;
export type MapSliceAction = (typeof MAP_SLICE_ACTIONS)[number];
/** Seed stepping, which only the standalone map owns: over the game the seed is the run's. */
export const MAP_SEED_ACTIONS = ['debug.map-seed-previous', 'debug.map-seed-next'] as const;
type MapKey = Parameters<KeyboardInput['press']>[0];

/**
 * Lets the review-map page resolve the keys of the actions it owns through the same `KeyboardInput` the game uses, in
 * the review-map context, so chord and modifier rules stay the input boundary's. A handler returns true when the page
 * took the key, so the caller can keep it from the game; a key of an action the page does not own goes on to the game.
 */
export const mapPageKeys = <Action extends string>(
  input: KeyboardInput,
  actions: readonly Action[],
  run: (action: Action) => void,
) => {
  const owns = (action: string): action is Action => (actions as readonly string[]).includes(action);
  input.context = () => ({ context: 'review-map', debug: true });
  let delivered = false;
  input.command = ({ action, phase }) => {
    if (phase === 'down' && owns(action)) {
      delivered = true;
      run(action);
    }
  };
  const taken = new Set<string>();
  return {
    down(event: MapKey): boolean {
      delivered = false;
      input.press(event);
      if (delivered) {
        taken.add(event.code);
      }
      return delivered;
    },
    up(event: MapKey): boolean {
      input.release(event);
      return taken.delete(event.code);
    },
    /** The page's stand-in for the focus-loss cancellation `KeyboardInput.install` supplies, kept to one key route. */
    blurred: () => input.windowBlurred(),
    visibilityChanged: () => input.visibilityChanged(),
  };
};
