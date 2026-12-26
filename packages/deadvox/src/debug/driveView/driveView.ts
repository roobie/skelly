/**
 * The debug views of the car the player sits in: from behind it, and at its wheel, pedals and gauges. The game owns the
 * drive, the car's drawing and the plain view from the seat; this only stands the camera elsewhere.
 */

import type { SeatAim } from '@skelly/engine/session';
import { playerTuning } from '@skelly/engine/sim';
import type { DebugHooks, DetachedView } from '@skelly/presentation/debug';
import { type CabModel, drawnAt, readDrawnCar, seatedAim, seatedEyeOf } from '@skelly/presentation/vehicles';
import { DRIVE_CAMERA_MODES, DriveCamera, pedalsVantage } from './driveCamera.ts';
import { pivotsCentre } from './pivotsCentre.ts';

export interface DriveDebugView {
  /** Takes the camera key, which moves to the next view, the game's own from the seat among them; false for another action. */
  handleAction: (action: string) => boolean;
  cycle: () => void;
  /** Stands the view a look link names (`chase`, `wheel`, `pedals` or `gauges`); the seat's own for any other. */
  show: (name: string) => void;
  /** Places the camera; call once per drawn frame, after the simulation has stepped. */
  advance: () => void;
  /** Turns the free look by pointer movement in pixels. */
  turn: (movementX: number, movementY: number) => void;
  /** The camera while a view other than the game's own shows; undefined otherwise, and on foot. */
  readonly view: DetachedView | undefined;
  /** What the player aims along from their seat; undefined while the view is not from their eyes. */
  readonly seatAim: SeatAim | undefined;
}

/** The camera at the part of the cab a look link names; false when the build has no such part. */
const showPart = (
  camera: DriveCamera,
  cab: CabModel,
  eye: readonly [number, number, number],
  name: string,
): boolean => {
  const [wheel] = cab.steeringWheels;
  const pedals = pivotsCentre(cab.pedals);
  const gauges = pivotsCentre(cab.gauges);
  if (name === 'wheel' && wheel) {
    camera.showWheel(eye, wheel.turn.axis);
  } else if (name === 'pedals' && pedals) {
    camera.showFrom(pedalsVantage(pedals), pedals);
  } else if (name === 'gauges' && gauges) {
    camera.showPoint(eye, gauges);
  } else {
    return false;
  }
  return true;
};

export const createDriveDebugView = (hooks: DebugHooks): DriveDebugView => {
  const { registry, config } = hooks.engine;
  const { blockSize } = config.scale;
  const camera = new DriveCamera(playerTuning(registry).aim.lookSensitivityRadiansPerPixel);
  let view: DetachedView | undefined;
  /** A look link's view, held until the player is in the seat it is seen from. */
  let wanted: string | undefined;
  let clock: number | undefined;

  /** The car and seat the player is in. */
  const aboard = () => {
    const { occupied, place } = hooks.seat;
    const vehicle = occupied && hooks.inventory.vehicles.get(occupied.vehicleId);
    const state = occupied && hooks.drive.view(occupied.vehicleId);
    return occupied && vehicle && state && place ? { occupied, vehicle, state, place } : undefined;
  };

  const cycle = (): void => {
    // One head looks from every view, so what it looked at in the view left is kept in the one entered.
    const { yaw, pitch } = camera.isGameView ? hooks.driveLook : camera.look;
    camera.cycle();
    Object.assign(camera.isGameView ? hooks.driveLook : camera.look, { yaw, pitch });
  };

  return {
    handleAction(action) {
      if (action !== 'debug.drive-camera') {
        return false;
      }
      cycle();
      return true;
    },
    cycle,
    show(name) {
      wanted = name;
    },
    advance() {
      const now = hooks.sim.time;
      const simSeconds = now - (clock ?? now);
      clock = now;
      const at = aboard();
      if (!at) {
        view = undefined;
        camera.look.sitIn(undefined);
        camera.leave();
        return;
      }
      const { occupied, vehicle, state, place } = at;
      const eye = seatedEyeOf(place.hips);
      if (wanted !== undefined) {
        const mode = DRIVE_CAMERA_MODES.find((known) => known === wanted);
        if (!showPart(camera, readDrawnCar(registry, vehicle, blockSize).cab, eye, wanted) && mode) {
          camera.show(mode);
        }
        wanted = undefined;
      }
      camera.look.sitIn(occupied.fittingId);
      if (camera.isGameView) {
        view = undefined;
        return;
      }
      // A passenger has no road to watch, so their look is not drawn back to it at speed, as in the game's own seats.
      const driving = hooks.seat.driverOf(occupied.vehicleId) === occupied.fittingId;
      const { x, y, z } = state.velocity;
      const speed = driving ? Math.hypot(x, y, z) : 0;
      const { position, yaw, pitch, roll, ownEyes } = camera.view(drawnAt(state), eye, simSeconds, speed);
      view = {
        position: [position.x / blockSize, position.y / blockSize, position.z / blockSize],
        yaw,
        pitch,
        roll,
        ...(ownEyes ? { ownEyes } : {}),
      };
    },
    turn(movementX, movementY) {
      camera.look.turn(movementX, movementY);
    },
    get view() {
      return view;
    },
    get seatAim() {
      const { place } = hooks.seat;
      return view?.ownEyes && place ? seatedAim(place.hips, camera.look) : undefined;
    },
  };
};
