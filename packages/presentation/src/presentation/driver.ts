/**
 * The seated player's side of a car the game's motion owner moves: the driving input, the view from the seat, the car's
 * drawing between simulation steps, its sound and the driver's key prompts. It only reads the simulation and passes it
 * the driving keys; nothing drawn or heard here reaches a simulated result.
 */

import type { Registry } from '@skelly/engine/content';
import { DRIVE_KEYS, type DriveKeys } from '@skelly/engine/input';
import type { Session } from '@skelly/engine/session';
import { vehicleVoiceParams } from '@skelly/engine/sound';
import { type StarterRefusal, starterRefusal, type VehicleInstances } from '@skelly/engine/vehicles';
import { CHUNK, type ViewShape } from '@skelly/engine/world';
import type { FigureSeat } from '../render/playerFigure.ts';
import type { DetachedView } from '../render/playView.ts';
import type { VehicleMeshes } from '../render/vehicles.ts';
import { type DrawnCar, readDrawnCar } from '../vehicle/drawnCar.ts';
import { DriveLook } from '../vehicle/driveLook.ts';
import { seatedFigureAt } from '../vehicle/driverSeat.ts';
import { type CameraPose, firstPersonPose, seatedAim, seatedEyeOf } from '../vehicle/firstPersonView.ts';
import { instrumentPose } from '../vehicle/instrumentView.ts';
import { LookAheadCircles } from '../vehicle/lookAhead.ts';
import { drawnAt, type Placement } from '../vehicle/poseTrail.ts';
import { vehicleSoundStateOf } from '../vehicle/soundState.ts';
import type { VehicleVoiceFeed } from './audio.ts';
import type { CarContext, DriverConsumer } from './driverConsumer.ts';

/** How the player's seat lets them act on the car: at its wheel or only sitting in it; undefined out of a car. */
export const carContextOf = (
  seat: Pick<Session['seat'], 'occupied' | 'driverOf'>,
  vehicles: Pick<VehicleInstances, 'get'>,
): CarContext | undefined => {
  const { occupied } = seat;
  if (!(occupied && vehicles.get(occupied.vehicleId))) {
    return undefined;
  }
  return seat.driverOf(occupied.vehicleId) === occupied.fittingId ? 'driving' : 'seated';
};

export interface DriverPorts {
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
  /** Whether `admitted` would refuse, asked without its effect on the clock. */
  readonly keysRefused: () => boolean;
  readonly lookSensitivityRadiansPerPixel: number;
  readonly viewRadiusChunks: () => number;
}

export interface Driver extends DriverConsumer {
  /** The driving keys held, for the player tick to sample; undefined away from a wheel. */
  readonly driveKeys: DriveKeys | undefined;
  /** Takes a driving key's press; false for any other action, and away from a seat. */
  handleAction: (action: string) => boolean;
  handleRelease: (action: string) => boolean;
  /** Turns the view from the seat by raw pointer movement; false while there is none. */
  look: (movementX: number, movementY: number) => boolean;
  /** Where the seated player's head is turned, for another view of the seat to take over and hand back. */
  readonly driveLook: DriveLook;
  /** Draws and sounds the cars, once a frame, after the simulation has stepped. */
  advance: () => void;
  /** The view from the seat, or out through the instrument looked through; undefined on foot. */
  readonly detachedView: DetachedView | undefined;
  /** The view from the seat while `detachedView` is out of an instrument, where the player still hears from. */
  readonly seatedView: DetachedView | undefined;
  /** Where the player's body sits in the car as drawn; undefined on foot. */
  readonly avatarSeat: FigureSeat | undefined;
  readonly voices: readonly VehicleVoiceFeed[];
  /**
   * What the wheel says while the car stands with its engine stopped: the starter's key prompt, or in its place why the
   * starter would be refused.
   */
  readonly prompt: 'engineOff' | StarterRefusal | undefined;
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
  let seated: DetachedView | undefined;
  let figure: FigureSeat | undefined;
  let voices: VehicleVoiceFeed[] = [];
  let prompt: Driver['prompt'];
  let clock: number | undefined;
  let circles: { readonly circles: LookAheadCircles; readonly radiusChunks: number } | undefined;

  const carContext = (): CarContext | undefined => carContextOf(seat, vehicles);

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

  /** How the player sits in the car shown to them, and the simulated time since the last frame. */
  interface Aboard {
    readonly context: CarContext;
    readonly elapsedSimSeconds: number;
  }

  /** Takes the view and the body's place from the occupied seat of a car drawn at `drawn`. */
  const sitIn = (state: State, drawn: Placement, { context, elapsedSimSeconds }: Aboard): void => {
    const at = seat.place;
    if (!at) {
      return;
    }
    const speed = speedOf(state);
    const instrument = seat.observing;
    // Only the driver's look is drawn back to the road as the car speeds up: a passenger has no road to watch, and
    // must be able to turn to the driver's seat to reach the brake of a moving car. A head at an instrument stays as
    // it was, so leaning back shows what was left.
    if (!instrument) {
      look.settle(context === 'driving' ? speed : 0, elapsedSimSeconds);
    }
    figure = seatedFigureAt(at.hips, drawn);
    const shape = lookAhead(Math.atan2(state.velocity.x, state.velocity.z), speed, elapsedSimSeconds);
    const viewFrom = (camera: CameraPose): DetachedView => ({
      position: [camera.position.x / blockSize, camera.position.y / blockSize, camera.position.z / blockSize],
      yaw: camera.yaw,
      pitch: camera.pitch,
      roll: camera.roll,
      ownEyes: true,
      ...(shape ? { meshShape: shape } : {}),
    });
    seated = viewFrom(firstPersonPose(drawn, seatedEyeOf(at.hips), look));
    view = instrument ? { ...viewFrom(instrumentPose(drawn, instrument)), instrument: instrument.field } : seated;
  };

  /**
   * Answered by the press's own check, not by the last reading: a build with no engine has none. A running engine is
   * never refused, as the starter only switches it off.
   */
  const promptFor = (id: number, state: State, context: CarContext): Driver['prompt'] => {
    if (
      !(context === 'driving' && speedOf(state) < STANDING_SPEED) ||
      vehicles.driven(id)?.powertrain?.running === true
    ) {
      return undefined;
    }
    // A key is offered only while one could act.
    return starterRefusal(registry, vehicles.get(id)!) ?? (ports.keysRefused() ? undefined : 'engineOff');
  };

  /** Draws build `id` if it moves or holds the player, and sounds it if it runs or holds them. */
  const show = (id: number, aboard: Aboard | undefined): void => {
    const car = carOf(id);
    const state = car && ports.drive.view(id);
    if (!(car && state)) {
      return;
    }
    const drawn = drawnAt(state);
    if (aboard || vehicles.carried(id)?.moving) {
      carry(id, car, state, drawn);
    }
    if (seat.occupied?.vehicleId === id || state.reading?.stopped === false) {
      voices.push(voiceOf(id, car, state, drawn));
    }
    if (aboard) {
      sitIn(state, drawn, aboard);
      prompt = promptFor(id, state, aboard.context);
    }
  };

  /** Whether build `id` may have something to show or be heard: it holds the player, moves or runs. */
  const lively = (id: number): boolean =>
    seat.occupied?.vehicleId === id ||
    vehicles.carried(id)?.moving === true ||
    vehicles.driven(id)?.powertrain?.running === true;

  /** Stands each build drawn off its place last frame, and not this one, back where the simulation keeps it. */
  const standRest = (before: ReadonlySet<number>): void => {
    for (const id of before) {
      if (!carried.has(id) && vehicles.get(id)) {
        ports.meshes.carry(id, undefined);
      }
    }
  };

  const showCars = (aboard: (Aboard & { readonly vehicleId: number }) | undefined): void => {
    const before = carried;
    carried = new Set();
    voices = [];
    prompt = undefined;
    const ids = [...vehicles.records].map(([id]) => id);
    for (const id of ids.filter(lively)) {
      show(id, id === aboard?.vehicleId ? aboard : undefined);
    }
    standRest(before);
  };

  return {
    driveLook: look,
    get carContext() {
      return carContext();
    },
    get seatAim() {
      const at = seat.place;
      return view && at && carContext() ? seatedAim(at.hips, look) : undefined;
    },
    get driveKeys() {
      return carContext() === 'driving' ? heldDriveKeys() : undefined;
    },
    handleAction(action) {
      if (carContext() === undefined || !action.startsWith('drive.')) {
        return false;
      }
      // A refused press is still the seat's: it must not reach the game on foot.
      if (ports.admitted()) {
        ports.drive.press(action);
      }
      return true;
    },
    handleRelease(action) {
      return carContext() !== undefined && ports.drive.release(action);
    },
    look(movementX, movementY) {
      if (!view) {
        return false;
      }
      // An instrument is fixed in the hull: the pointer moves nothing while looking through it.
      if (!seat.observing) {
        look.turn(movementX, movementY);
      }
      return true;
    },
    advance() {
      const now = ports.nowSimSeconds();
      const elapsedSimSeconds = now - (clock ?? now);
      clock = now;
      const context = carContext();
      const vehicleId = seat.occupied?.vehicleId;
      const aboard =
        context === undefined || vehicleId === undefined ? undefined : { vehicleId, context, elapsedSimSeconds };
      if (!aboard) {
        view = undefined;
        seated = undefined;
        figure = undefined;
        look.reset();
      }
      look.sitIn(seat.occupied?.fittingId);
      showCars(aboard);
    },
    get detachedView() {
      return view;
    },
    get seatedView() {
      return seated;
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
