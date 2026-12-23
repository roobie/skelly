/**
 * A drive through the game's own motion owner and physics, on a page whose hash asks for it. The game itself samples
 * no driving keys yet, so this hands them to the player tick, and seats the player at a wheel.
 */

import { createExitKey, DRIVE_KEYS, type DriveKeys, EXIT_ACTION } from '@skelly/engine/input';
import { seatRefusalText } from '@skelly/engine/session';
import { driverSeatOf } from '@skelly/engine/vehicles';
import type { CarContext, DebugHooks } from '@skelly/presentation/debug';

/** The hash's `drive` value that asks for this drive. */
export const GAME_DRIVE = 'game';

export interface GameDrive {
  readonly carContext: CarContext | undefined;
  /** The driving keys held, for the player tick to sample; undefined away from a wheel. */
  readonly driveKeys: DriveKeys | undefined;
  /** Seats the player at the wheel of the nearest parked build. */
  takeNearestCar: () => void;
  handleAction: (action: string) => boolean;
  handleRelease: (action: string) => boolean;
  /** Each frame, for the exit key's hold. */
  advance: () => void;
}

export function createGameDrive(hooks: DebugHooks): GameDrive {
  const { registry } = hooks.engine;
  const { vehicles } = hooks.inventory;

  const carContext = (): CarContext | undefined => {
    const { occupied } = hooks.seat;
    const vehicle = occupied && vehicles.get(occupied.vehicleId);
    if (!(occupied && vehicle)) {
      return undefined;
    }
    return driverSeatOf(registry, vehicle)?.fittingId === occupied.fittingId ? 'driving' : 'seated';
  };

  const exitKey = createExitKey({
    held: () => hooks.keyboard.held(EXIT_ACTION),
    door: () => {
      const outcome = hooks.seat.door();
      if (outcome === 'noDoor') {
        hooks.showNotice('This seat has no door');
      } else if (outcome !== 'operating') {
        hooks.showNotice(outcome.refusal);
      }
    },
    leave: () => {
      const outcome = hooks.seat.leave();
      if (outcome !== 'left') {
        hooks.showNotice(seatRefusalText(registry, outcome));
      }
    },
  });

  const keysHeld = (): DriveKeys => {
    const held = (action: string) => hooks.keyboard.held(action);
    return {
      throttle: held(DRIVE_KEYS.throttle),
      brake: held(DRIVE_KEYS.brake),
      left: held(DRIVE_KEYS.left),
      right: held(DRIVE_KEYS.right),
      starter: held(DRIVE_KEYS.starter),
    };
  };

  return {
    get carContext() {
      return carContext();
    },
    get driveKeys() {
      return carContext() === 'driving' ? keysHeld() : undefined;
    },
    takeNearestCar() {
      const [px, , pz] = hooks.body.pos;
      const away = (origin: readonly number[]) => (origin[0]! - px) ** 2 + (origin[2]! - pz) ** 2;
      const [nearest] = [...vehicles.records]
        .filter(([, vehicle]) => driverSeatOf(registry, vehicle))
        .sort(([, a], [, b]) => away(a.origin) - away(b.origin));
      if (!nearest || hooks.seat.sit(nearest[0]) !== 'seated') {
        hooks.showNotice('No build to drive here');
      }
    },
    handleAction(action) {
      if (carContext() === undefined || !action.startsWith('drive.')) {
        return false;
      }
      if (action === EXIT_ACTION) {
        exitKey.press(performance.now());
      } else {
        hooks.drive.press(action);
      }
      return true;
    },
    handleRelease(action) {
      if (action === EXIT_ACTION) {
        exitKey.release(performance.now());
        return true;
      }
      return hooks.drive.release(action);
    },
    advance: () => exitKey.update(performance.now()),
  };
}
