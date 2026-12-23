/**
 * The driver's side of a car the game's motion owner moves: its input, its view from the seat, its drawing between
 * simulation steps, its sound and its key prompts. It reads the simulation and asks it for things by the player's own
 * commands; nothing drawn or heard here reaches a simulated result.
 */

import type { Registry } from '@skelly/engine/content';
import type { ReplayActionPayload } from '@skelly/engine/input';
import { createExitKey, DRIVE_KEYS, type DriveKeys, EXIT_ACTION } from '@skelly/engine/input';
import type { Session } from '@skelly/engine/session';
import { vehicleVoiceParams } from '@skelly/engine/sound';
import type { ActionRefusal } from '@skelly/engine/text';
import { driverSeatOf, type VehicleInstances } from '@skelly/engine/vehicles';
import { CHUNK, type ViewShape } from '@skelly/engine/world';
import type { FigureSeat } from '../render/playerFigure.ts';
import type { DetachedView } from '../render/playView.ts';
import type { VehicleMeshes } from '../render/vehicles.ts';
import { type DrawnCar, readDrawnCar } from '../vehicle/drawnCar.ts';
import { DriveLook } from '../vehicle/driveLook.ts';
import { seatedFigureAt } from '../vehicle/driverSeat.ts';
import { firstPersonPose, seatedEyeOf } from '../vehicle/firstPersonView.ts';
import { LookAheadCircles } from '../vehicle/lookAhead.ts';
import { type Placement, placementOf } from '../vehicle/poseTrail.ts';
import { vehicleSoundStateOf } from '../vehicle/soundState.ts';
import type { VehicleVoiceFeed } from './audio.ts';
import type { CarContext, DriverConsumer } from './driverConsumer.ts';

export interface DriverPorts {
  /** Whether this run lets its player drive. */
  readonly open: () => boolean;
  /** Whether a debug tool holds the car the player sits in, which it then draws, sounds and steers itself. */
  readonly yielded: () => boolean;
  readonly registry: Registry;
  readonly blockSize: number;
  readonly vehicles: VehicleInstances;
  readonly seat: Session['seat'];
  readonly drive: Session['drive'];
  readonly nowSimSeconds: () => number;
  /** The blocks under a car, in block coordinates, which its tyres are heard on. */
  readonly blockAt: (x: number, y: number, z: number) => number;
  readonly meshes: Pick<VehicleMeshes, 'carry'>;
  readonly keyHeld: (action: string) => boolean;
  /** Whether a key press may act now: none may while time runs compressed or a prompt waits. */
  readonly admitted: () => boolean;
  /** Runs a command as the player's screen does, so a replay repeats it; why not, when refused. */
  readonly command: (payload: ReplayActionPayload) => ActionRefusal | undefined;
  readonly notice: (refusal: ActionRefusal) => void;
  readonly lookSensitivityRadiansPerPixel: number;
  readonly viewRadiusChunks: () => number;
}

export interface Driver extends DriverConsumer {
  /** The driving keys held, for the player tick to sample; undefined away from a wheel. */
  readonly driveKeys: DriveKeys | undefined;
  /** Takes a driving key's press; false for any other action, and away from a seat. */
  handleAction: (action: string) => boolean;
  handleRelease: (action: string) => boolean;
  /** Turns the view from the wheel by raw pointer movement; false while there is none. */
  look: (movementX: number, movementY: number) => boolean;
  /** Draws and sounds the cars, once a frame, after the simulation has stepped. */
  advance: () => void;
  /** The view from the wheel; undefined away from it. */
  readonly detachedView: DetachedView | undefined;
  /** Where the player's body sits in the car as drawn; undefined away from the wheel. */
  readonly avatarSeat: FigureSeat | undefined;
  readonly voices: readonly VehicleVoiceFeed[];
  /** What the keys do where the driver sits now; undefined while the car moves and away from the wheel. */
  readonly prompt: 'engineOff' | 'engineRunning' | undefined;
}

/** How fast a car at rest may still read, in metres a second, and be prompted as standing. */
const STANDING_SPEED = 0.5;

const speedOf = ({
  velocity: { x, y, z },
}: {
  readonly velocity: Readonly<{ x: number; y: number; z: number }>;
}): number => Math.hypot(x, y, z);

export const createDriver = (ports: DriverPorts): Driver => {
  const { registry, blockSize, vehicles, seat } = ports;
  const read = new Map<number, DrawnCar>();
  const look = new DriveLook(ports.lookSensitivityRadiansPerPixel);
  /** The builds drawn off where the simulation keeps them at the last frame. */
  let carried = new Set<number>();
  let view: DetachedView | undefined;
  let figure: FigureSeat | undefined;
  let voices: VehicleVoiceFeed[] = [];
  let prompt: Driver['prompt'];
  let clock: number | undefined;
  let circles: { readonly circles: LookAheadCircles; readonly radiusChunks: number } | undefined;

  const carContext = (): CarContext | undefined => {
    const { occupied } = seat;
    const vehicle = occupied && vehicles.get(occupied.vehicleId);
    if (!(ports.open() && !ports.yielded() && occupied && vehicle)) {
      return undefined;
    }
    return driverSeatOf(registry, vehicle)?.fittingId === occupied.fittingId ? 'driving' : 'seated';
  };

  const refused = (refusal: ActionRefusal | undefined): void => {
    if (refusal !== undefined) {
      ports.notice(refusal);
    }
  };
  /** A tap or hold may end after the keys that began it were refused. */
  const exitCommand = (kind: 'vehicle.seat-door' | 'vehicle.leave'): void => {
    if (ports.admitted()) {
      refused(ports.command({ kind }));
    }
  };
  const exitKey = createExitKey({
    held: () => ports.keyHeld(EXIT_ACTION),
    door: () => exitCommand('vehicle.seat-door'),
    leave: () => exitCommand('vehicle.leave'),
  });

  const heldDriveKeys = (): DriveKeys => {
    const held = (action: string): boolean => ports.keyHeld(action);
    return {
      throttle: held(DRIVE_KEYS.throttle),
      brake: held(DRIVE_KEYS.brake),
      left: held(DRIVE_KEYS.left),
      right: held(DRIVE_KEYS.right),
      starter: held(DRIVE_KEYS.starter),
    };
  };

  const carOf = (id: number): DrawnCar | undefined => {
    const vehicle = vehicles.get(id);
    if (!vehicle) {
      return undefined;
    }
    let car = read.get(id);
    if (car?.vehicle !== vehicle) {
      car = readDrawnCar(registry, vehicle, blockSize);
      read.set(id, car);
    }
    return car;
  };

  const lookAhead = (heading: number, speed: number, elapsedSimSeconds: number): ViewShape | undefined => {
    const radiusChunks = ports.viewRadiusChunks();
    if (circles?.radiusChunks !== radiusChunks) {
      circles = { circles: new LookAheadCircles({ radiusChunks, chunkMetres: CHUNK * blockSize }), radiusChunks };
    }
    return circles.circles.at({ heading, speed }, elapsedSimSeconds);
  };

  type State = NonNullable<ReturnType<Session['drive']['view']>>;

  /** The build between the last two physics steps, as far as the clock is through the next. */
  const drawnAt = ({ from, pose, share }: State): Placement => {
    const start = placementOf(from);
    const end = placementOf(pose);
    return { position: start.position.lerp(end.position, share), rotation: start.rotation.slerp(end.rotation, share) };
  };

  const carry = (id: number, car: DrawnCar, state: State, drawn: Placement): void => {
    ports.meshes.carry(
      id,
      car.carryAt(drawn, {
        wheels: state.wheels,
        steer: state.input.steer,
        input: state.input,
        clutchEngagement: state.clutchEngagement,
        speed: state.roadSpeed,
      }),
    );
    carried.add(id);
  };

  const voiceOf = (id: number, car: DrawnCar, state: State, drawn: Placement): VehicleVoiceFeed => {
    const sound = vehicleSoundStateOf({
      car: car.model,
      pose: { ...state.pose, speed: speedOf(state) },
      drive: state.reading,
      wheelPoses: state.wheels,
      input: state.input,
      source: { blockSize, blockAt: ports.blockAt },
      blocks: registry.blocks,
    });
    return {
      key: car.vehicle.placementKey,
      positionMetres: [drawn.position.x, drawn.position.y, drawn.position.z],
      occupied: seat.occupied?.vehicleId === id,
      params: vehicleVoiceParams(car.voices, sound),
    };
  };

  /** Takes the view and the body's place from the driver's seat of a car drawn at `drawn`. */
  const sitAtWheel = (state: State, drawn: Placement, elapsedSimSeconds: number): void => {
    const at = seat.place;
    if (!at) {
      return;
    }
    const speed = speedOf(state);
    look.settle(speed, elapsedSimSeconds);
    figure = seatedFigureAt(at.hips, drawn);
    const camera = firstPersonPose(drawn, seatedEyeOf(at.hips), look);
    const shape = lookAhead(Math.atan2(state.velocity.x, state.velocity.z), speed, elapsedSimSeconds);
    view = {
      position: [camera.position.x / blockSize, camera.position.y / blockSize, camera.position.z / blockSize],
      yaw: camera.yaw,
      pitch: camera.pitch,
      roll: camera.roll,
      ownEyes: true,
      ...(shape ? { meshShape: shape } : {}),
    };
    if (speed < STANDING_SPEED) {
      prompt = state.reading?.stopped ? 'engineOff' : 'engineRunning';
    }
  };

  /** Draws build `id` if it moves or is at the wheel, and sounds it if it runs or holds the player. */
  const show = (id: number, { atWheel, elapsedSimSeconds }: { atWheel: boolean; elapsedSimSeconds: number }): void => {
    const car = carOf(id);
    const state = car && ports.drive.view(id);
    if (!(car && state)) {
      return;
    }
    const drawn = drawnAt(state);
    if (atWheel || vehicles.carried(id)?.moving) {
      carry(id, car, state, drawn);
    }
    if (seat.occupied?.vehicleId === id || state.reading?.stopped === false) {
      voices.push(voiceOf(id, car, state, drawn));
    }
    if (atWheel) {
      sitAtWheel(state, drawn, elapsedSimSeconds);
    }
  };

  /** Whether a debug tool has build `id` as its own. */
  const theirs = (id: number): boolean => ports.yielded() && seat.occupied?.vehicleId === id;

  /** Whether build `id` may have something to show or be heard: it holds the player, moves or runs. */
  const lively = (id: number): boolean =>
    seat.occupied?.vehicleId === id ||
    vehicles.carried(id)?.moving === true ||
    vehicles.driven(id)?.powertrain?.running === true;

  /** Stands each build drawn off its place last frame, and not this one, back where the simulation keeps it. */
  const standRest = (before: ReadonlySet<number>): void => {
    for (const id of before) {
      if (!(carried.has(id) || theirs(id)) && vehicles.get(id)) {
        ports.meshes.carry(id, undefined);
      }
    }
  };

  const showCars = (wheel: number | undefined, elapsedSimSeconds: number): void => {
    const before = carried;
    carried = new Set();
    voices = [];
    prompt = undefined;
    const ids = ports.open() ? [...vehicles.records].map(([id]) => id) : [];
    for (const id of ids.filter((each) => lively(each) && !theirs(each))) {
      show(id, { atWheel: id === wheel, elapsedSimSeconds });
    }
    standRest(before);
  };

  return {
    get carContext() {
      return carContext();
    },
    get driveKeys() {
      return carContext() === 'driving' ? heldDriveKeys() : undefined;
    },
    handleAction(action) {
      if (carContext() === undefined || !action.startsWith('drive.')) {
        return false;
      }
      // A refused press is still the seat's: it must not reach the game on foot.
      if (!ports.admitted()) {
        return true;
      }
      if (action === EXIT_ACTION) {
        exitKey.press(performance.now());
      } else {
        ports.drive.press(action);
      }
      return true;
    },
    handleRelease(action) {
      if (carContext() === undefined) {
        return false;
      }
      if (action === EXIT_ACTION) {
        exitKey.release(performance.now());
        return true;
      }
      return ports.drive.release(action);
    },
    look(movementX, movementY) {
      if (!view) {
        return false;
      }
      look.turn(movementX, movementY);
      return true;
    },
    advance() {
      if (carContext() === undefined) {
        // The exit key's release reaches the game on foot, so its press is dropped here.
        exitKey.cancel();
      } else {
        exitKey.update(performance.now());
      }
      const now = ports.nowSimSeconds();
      const elapsedSimSeconds = now - (clock ?? now);
      clock = now;
      // Asked again, since the exit key may just have got the player out.
      const wheel = carContext() === 'driving' ? seat.occupied?.vehicleId : undefined;
      if (wheel === undefined) {
        view = undefined;
        figure = undefined;
        look.reset();
      }
      showCars(wheel, elapsedSimSeconds);
    },
    get detachedView() {
      return view;
    },
    get avatarSeat() {
      return figure;
    },
    get voices() {
      return voices;
    },
    get prompt() {
      return prompt;
    },
  };
};
