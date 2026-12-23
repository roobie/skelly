import { createExitKey, DRIVE_KEYS, DriveControls, type DriveKeys, EXIT_ACTION } from '@skelly/engine/input';
import { atan2Of } from '@skelly/engine/math';
import { getBuildRevision } from '@skelly/engine/packs';
import { seatRefusalText } from '@skelly/engine/session';
import { playerTuning, worldGravity } from '@skelly/engine/sim';
import { type VehicleVoices, vehicleVoiceParams } from '@skelly/engine/sound';
import { countText, decimalText, hundredthsText, percentText } from '@skelly/engine/text';
import {
  type CarModel,
  type CarriedVehicle,
  carModelOf,
  type DriveInput,
  type DriveReading,
  driverSeatOf,
  IDENTITY_POSE,
  NEUTRAL_GEAR,
  type ParkedPlacement,
  parkedPlacementOf,
  REVERSE_GEAR,
  type RigidPose,
  type VehicleInstance,
  vehicleName,
} from '@skelly/engine/vehicles';
import { CHUNK, solidAt, type ViewShape } from '@skelly/engine/world';
import type { CarContext, DebugHooks, DetachedView, FigureSeat } from '@skelly/presentation/debug';
import {
  type CabModel,
  cabModelOf,
  carryOf,
  forwardOf,
  LookAheadCircles,
  type Placement,
  PoseTrail,
  pedalReadingOf,
  placementOf,
  seatedEyeOf,
  seatedFigureAt,
  vehicleSoundStateOf,
  voicesOfCar,
} from '@skelly/presentation/vehicles';
import type { Vector3 } from 'three';
// biome-ignore lint/performance/noNamespaceImport: the seam's bindings are handed to the spike world whole, as its api.
import * as rapier from '../../core/rapier.ts';
import { CONTACT_MODEL_NAMES, CONTACT_MODELS, type ContactModelName } from '../../vehicleMotion/contactModels.ts';
import type { TerrainSource } from '../../vehicleMotion/terrainSurfaces.ts';
import { skyRendererIdentity } from '../skyRouteObserver.ts';
import { bodyCarriedBy, CarRest } from './carRest.ts';
import { DRIVE_CAMERA_MODES, DriveCamera, pedalsVantage } from './driveCamera.ts';
import { PARKED_INPUT } from './driveInput.ts';
import { createDriverRoute } from './driverRoute.ts';
import { carContextOf } from './drivesCar.ts';
import { finishOf, LAP_LIFT_METRES, type Lap, lapJson, parseLap, storedLap, storeLap } from './lap.ts';
import { PerfRecorder, perfReportJson, rampLengthsOf } from './perfRecorder.ts';
import { pivotsCentre } from './pivotsCentre.ts';
import { type CarPose, SpikeWorld } from './spikeWorld.ts';
import { drawnAhead, generatedAhead, sourceOf } from './terrainSource.ts';
import { SpikeWireframe } from './wireframe.ts';

const LIFT_METRES = 1;
/** A reset sets the car down just clear of the ground, so it settles instead of starting inside it. */
const RESET_LIFT_METRES = 0.2;
/** A reset looks for ground from this many blocks above the car down, so a car sunk into a slope comes up onto it. */
const RESET_SEARCH_BLOCKS = 4;

/** The top of the highest solid block under `at`, searching down from a little above it, in metres. */
const groundUnder = (source: TerrainSource, at: Vector3): number | undefined => {
  const { blockSize: s } = source;
  const [x, z] = [Math.floor(at.x / s), Math.floor(at.z / s)];
  for (let y = Math.floor(at.y / s) + RESET_SEARCH_BLOCKS; y >= source.minBlockY; y--) {
    if (solidAt(source, x, y, z)) {
      return (y + 1) * s;
    }
  }
  return undefined;
};

/** The car upright where `pose` is, facing its heading. */
const uprightAt = (source: TerrainSource, { position, rotation }: Placement): ParkedPlacement => {
  const forward = forwardOf(rotation);
  return {
    position: [position.x, groundUnder(source, position) ?? position.y, position.z],
    yaw: atan2Of(forward.x, forward.z),
  };
};

/** The car the spike drives: its build as parked, read as a body, and which seat drives it. */
interface TakenCar {
  readonly id: number;
  /** The build as it was read; another instance says it has changed since. */
  readonly vehicle: VehicleInstance;
  /** The build's placement key, which a recorded lap names its car by. */
  readonly key: string;
  readonly name: string;
  readonly parked: ParkedPlacement;
  readonly model: CarModel;
  readonly cab: CabModel;
  readonly carry: ReturnType<typeof carryOf>;
  /** What its parts sound like; empty for a build whose parts carry no voice data. */
  readonly voices: VehicleVoices;
  /** The fitting of the seat that drives the build. */
  readonly driverSeatId: string;
}

/**
 * A lap is recorded or replayed from a fresh world, so both runs make the same Rapier calls in the same order from
 * the same start, which is what lets a replay land on the recording's pose to the bit.
 */
type Recorder =
  | { readonly kind: 'idle' }
  | { readonly kind: 'recording'; readonly car: string; readonly start: ParkedPlacement; readonly steps: DriveInput[] }
  | { readonly kind: 'replaying'; readonly lap: Lap; at: number };

const IDLE: Recorder = { kind: 'idle' };

const LAP_FILE_NAME = 'drive-spike-lap.json';
const PERF_FILE_NAME = 'drive-spike-perf.json';

/** The debug panel's file hand-off, which renders the link and the file field the browser needs. */
export interface JsonFiles {
  /** Offers `json` to the player as a file download named `name`. */
  readonly offer: (name: string, json: string) => void;
  /** Asks the player for a JSON file and reads it; resolves undefined when none is chosen. */
  readonly choose: () => Promise<string | undefined>;
}

export interface DriveSpike {
  /**
   * Lifts the parked build nearest the player into the spike world, drops it there and seats the player at its wheel,
   * in the view named `view` when it names one. A build with no driver's seat is refused.
   */
  takeNearestCar: (view?: string) => Promise<void>;
  /** Puts the taken car down again, where it is, under the next contact model. */
  cycleModel: () => void;
  /** Starts recording a lap from where the car stands, or stops and keeps the one being recorded. */
  toggleRecording: () => void;
  /** Starts recording real frame and step costs, or stops and offers the report as a JSON file. */
  togglePerfRecording: () => void;
  /** Drives the last lap again from its start, on the current contact model. */
  replay: () => Promise<void>;
  /** Keeps the last lap in browser storage and offers it as a JSON file. */
  saveLap: () => void;
  /** Reads a lap from a chosen JSON file, to replay next. */
  loadLap: () => Promise<void>;
  /** Shows or hides the collider and terrain patch wireframes. */
  toggleWireframe: () => void;
  /** Meshes the full disc led ahead of the car along its velocity while the player drives, or around the view again. */
  toggleLookAhead: () => void;
  /** Whether the player sits in the taken car's driver's seat right now, which alone drives it. */
  readonly driving: boolean;
  /** The input context of the seat the player has in the taken car, whose keys belong to the spike; undefined otherwise. */
  readonly carContext: CarContext | undefined;
  /** Handles a key of the car's contexts; false for any other action. */
  handleAction: (action: string) => boolean;
  /** Handles the release of a driving key that acts on its release; false for any other action. */
  handleRelease: (action: string) => boolean;
  /** Turns the free look by pointer movement in pixels while the player sits in the taken car. */
  look: (movementX: number, movementY: number) => void;
  /** Steps the spike on the simulation clock; call once per drawn frame, after the simulation has stepped. */
  advance: () => void;
  /** The driving readout's line while the player drives; undefined on foot. */
  readout: () => string | undefined;
  /** The recorder's state and the kept lap, for the panel. */
  readonly lapState: string;
  readonly perfState: string;
  readonly model: ContactModelName;
  readonly wireframe: boolean;
  readonly lookAhead: boolean;
  /** The build in the spike world, or undefined before one is taken. */
  readonly car: string | undefined;
  /** The camera while the player sits in the taken car; undefined while they are on foot. */
  readonly view: DetachedView | undefined;
  /** The occupied seat as the car is drawn, which the avatar is drawn sitting in; undefined on foot. */
  readonly seat: FigureSeat | undefined;
}

/** The gear as the readout names it. */
const gearText = (gear: number): string => {
  if (gear === REVERSE_GEAR) {
    return 'R';
  }
  return gear === NEUTRAL_GEAR ? 'N' : countText(gear);
};

/** What the readout says of the drive: the gear, the range on a build with two, and the engine's speed. */
const driveTexts = ({ gear, range, stopped, revs }: DriveReading): string[] => [
  `gear ${gearText(gear)}`,
  ...(range ? [`range ${range}`] : []),
  stopped ? 'engine off' : `${countText(revs)} rpm`,
];

/**
 * The drive spike's one entry: a Rapier world beside the game's, fed from the simulation's terrain and parked
 * builds. The taken build's own meshes follow the car, so one car shows; the wireframes stay as a debugging overlay.
 * It saves nothing, and the simulation reads one thing from it: where the taken build is, which the car's body alone
 * owns, so the build blocks and is picked where the car is and never where it was parked.
 */
export const createDriveSpike = (hooks: DebugHooks, files: JsonFiles): DriveSpike => {
  // Starts on the model the spike settled on, so a drive needs no toggling first.
  let contact: ContactModelName = 'raycast';
  let world: SpikeWorld | undefined;
  let source: TerrainSource | undefined;
  let taken: TakenCar | undefined;
  let view: DetachedView | undefined;
  let seat: FigureSeat | undefined;
  /** A seat a load restored is being taken up again, which waits for Rapier. */
  let resuming = false;
  let clock: number | undefined;
  let recorder: Recorder = IDLE;
  let lap: Lap | undefined;
  let perf: PerfRecorder | undefined;
  let lookAheadOn = true;
  /** The look-ahead circles for the view radius they were made for. */
  let circles: { readonly circles: LookAheadCircles; readonly radiusChunks: number } | undefined;
  const wireframe = new SpikeWireframe(hooks.engine.scene);
  const controls = new DriveControls();
  const trail = new PoseTrail();
  const rest = new CarRest();
  const { blockSize } = hooks.engine.config.scale;
  const { registry } = hooks.engine;
  const camera = new DriveCamera(playerTuning(registry).aim.lookSensitivityRadiansPerPixel);

  const label = (action: string): string => hooks.keyboard.registry.label(action);

  const carContext = (): CarContext | undefined => carContextOf(hooks.sim, hooks.seat.occupied, taken);
  const driving = (): boolean => carContext() === 'driving';
  const seated = (): boolean => carContext() !== undefined;
  /** The player drove at the last frame, so leaving the wheel by any way is seen once. */
  let drove = false;

  const nearestBuild = (): { id: number; vehicle: VehicleInstance } | undefined => {
    const [px, , pz] = hooks.body.pos;
    let nearest: { id: number; distance: number } | undefined;
    for (const [id, vehicle] of hooks.inventory.vehicles.records) {
      const distance = Math.hypot(vehicle.origin[0] - px, vehicle.origin[2] - pz);
      if (!nearest || distance < nearest.distance) {
        nearest = { id, distance };
      }
    }
    const vehicle = nearest && hooks.inventory.vehicles.get(nearest.id);
    return nearest && vehicle && { id: nearest.id, vehicle };
  };

  const buildKeyed = (key: string): { id: number; vehicle: VehicleInstance } | undefined => {
    for (const [id, vehicle] of hooks.inventory.vehicles.records) {
      if (vehicle.placementKey === key) {
        return { id, vehicle };
      }
    }
    return undefined;
  };

  /**
   * Tells the simulation where `carried` puts build `id`, or that it stands where it is parked again. A build whose
   * last part was taken off since the spike took it has ended, and is nobody's to carry.
   */
  const carryBuild = (id: number, carried: CarriedVehicle | undefined): void => {
    const { vehicles } = hooks.inventory;
    if (vehicles.get(id)) {
      vehicles.carry(id, carried);
    }
  };

  /** Hands the simulation `car`'s build where the car is in `spike`, or where it came to rest. */
  const carry = (spike: SpikeWorld, car: TakenCar): void => {
    const pose = spike.carPose();
    if (pose) {
      carryBuild(car.id, rest.carried(car.parked, pose));
    }
  };

  /**
   * Gives up the car held until now, meshes and all: `leave` keeps its build where the car is, and `park` hands it
   * back to where it is parked, as the debug commands that move cars about do.
   */
  const giveUp = (id: number, previous: 'leave' | 'park'): void => {
    const carried = hooks.inventory.vehicles.carried(id);
    if (previous === 'park') {
      carryBuild(id, undefined);
    } else if (carried) {
      carryBuild(id, { pose: carried.pose, moving: false });
    }
    hooks.vehicleMeshes.carry(id, undefined);
  };

  /**
   * Makes `build` the taken car, driven from the seat `driverSeatId`, leaving the player in whatever seat they have.
   */
  const adopt = (
    { id, vehicle }: { id: number; vehicle: VehicleInstance },
    previous: 'leave' | 'park',
    driverSeatId: string,
  ): TakenCar => {
    if (taken && taken.id !== id) {
      giveUp(taken.id, previous);
      // The lever is the car's own: one newly taken has its handbrake off, not as the last car's was left.
      if (controls.state().handbrake) {
        controls.press('drive.handbrake');
      }
    }
    taken = readBuild({ id, vehicle }, driverSeatId);
    return taken;
  };

  /**
   * The debug take: makes `build` the taken car and seats the player at its wheel; undefined, with a notice, for a
   * build with no driver's seat.
   */
  const take = (build: { id: number; vehicle: VehicleInstance }, previous: 'leave' | 'park'): TakenCar | undefined => {
    const driverSeat = driverSeatOf(registry, build.vehicle);
    if (!driverSeat || hooks.seat.sit(build.id) === 'noSeat') {
      hooks.showNotice('This build has no seat to drive from');
      return undefined;
    }
    return adopt(build, previous, driverSeat.fittingId);
  };

  /** What the spike reads off build `id` as it is now, driven from the seat `driverSeatId`. */
  const readBuild = ({ id, vehicle }: { id: number; vehicle: VehicleInstance }, driverSeatId: string): TakenCar => {
    const model = carModelOf(registry, vehicle);
    const parked = parkedPlacementOf(vehicle, blockSize);
    const cab = cabModelOf(registry, vehicle);
    return {
      id,
      vehicle,
      key: vehicle.placementKey,
      name: vehicleName(registry, vehicle),
      parked,
      model,
      cab,
      carry: carryOf(parked, { ...model, ...cab }),
      voices: voicesOfCar(registry, vehicle, model),
      driverSeatId,
    };
  };

  /**
   * Reads the held car again once its build has changed, as when a part is fitted or taken off: everything the spike
   * reads off a build is read once, and the simulation gives a changed build a new instance.
   */
  const followBuild = (spike: SpikeWorld): void => {
    const vehicle = taken && hooks.inventory.vehicles.get(taken.id);
    if (!(taken && vehicle) || vehicle === taken.vehicle) {
      return;
    }
    const old = taken.model;
    taken = readBuild({ id: taken.id, vehicle }, driverSeatOf(registry, vehicle)?.fittingId ?? taken.driverSeatId);
    // A swung door changes the build but not the car, whose contact with the ground goes on undisturbed.
    if (JSON.stringify(taken.model) === JSON.stringify(old)) {
      return;
    }
    interrupt();
    const carried = hooks.inventory.vehicles.carried(taken.id);
    const stands = carried?.pose ?? IDENTITY_POSE;
    const hold = !carried?.moving;
    spike.refit(taken.model, hold, CONTACT_MODELS[contact]);
    rest.clear();
    if (hold) {
      rest.keep(stands);
    }
    carry(spike, taken);
    trail.clear();
  };

  const heldKeys = (): DriveKeys => ({
    throttle: hooks.keyboard.held(DRIVE_KEYS.throttle),
    brake: hooks.keyboard.held(DRIVE_KEYS.brake),
    left: hooks.keyboard.held(DRIVE_KEYS.left),
    right: hooks.keyboard.held(DRIVE_KEYS.right),
    starter: hooks.keyboard.held(DRIVE_KEYS.starter),
  });

  /** What follows the car starts over from wherever the car has been set down, the simulation's build with it. */
  const followAfresh = (spike: SpikeWorld, car: TakenCar, keptAt?: RigidPose): void => {
    rest.clear();
    if (keptAt) {
      rest.keep(keptAt);
    }
    carry(spike, car);
    // The car was put down, not driven here.
    hooks.seat.forgetTravel();
    trail.clear();
    controls.reset();
    camera.snap();
  };

  /** Puts `car` down with its engine stopped unless `running`. */
  const putDown = (
    spike: SpikeWorld,
    car: TakenCar,
    { placement, liftMetres, running }: { placement: ParkedPlacement; liftMetres: number; running: boolean },
  ): void => {
    const add = running ? spike.addCar : spike.addStoppedCar;
    add.call(spike, car.model, placement, liftMetres, CONTACT_MODELS[contact]);
    followAfresh(spike, car);
  };

  /**
   * Sets the driven car upright where `pose` is, under the chosen contact model. It stays the same car, so a stopped
   * engine still needs its starter: no key but the starter's starts an engine.
   */
  const setUpright = (spike: SpikeWorld, car: TakenCar, ground: TerrainSource, pose: CarPose): void => {
    spike.moveCar(uprightAt(ground, placementOf(pose)), RESET_LIFT_METRES, CONTACT_MODELS[contact]);
    followAfresh(spike, car);
  };

  /** Ends a replay whose input has run out, and says whether it reproduced the recording. */
  const finishReplay = (spike: SpikeWorld, played: Lap): void => {
    recorder = IDLE;
    controls.reset();
    const pose = spike.carPose();
    const { model, finish } = played.recorded;
    if (!pose || model !== contact) {
      hooks.showNotice(`Replay done on ${contact}`);
    } else if (finishOf(pose) === finish) {
      hooks.showNotice('Replay matches the recording');
    } else {
      hooks.showNotice('Replay differs from the recording');
    }
  };

  /** The input for the next step: the replayed lap's while it lasts, else the driver's keys or the parking hold. */
  const nextInput = (spike: SpikeWorld): DriveInput => {
    if (recorder.kind === 'replaying') {
      const step = recorder.lap.steps[recorder.at];
      if (step) {
        recorder.at += 1;
        return step;
      }
      finishReplay(spike, recorder.lap);
    }
    return driving() ? controls.step(heldKeys()) : PARKED_INPUT;
  };

  const openWorld = (): SpikeWorld => {
    source ??= sourceOf(hooks.engine);
    const spike = new SpikeWorld({ api: rapier, source, gravity: worldGravity(registry), handShifted: true });
    spike.onStepTiming = (timing) => perf?.step(timing);
    spike.onRebuild = (timing) => perf?.rebuild(timing);
    spike.beforeStep = () => {
      const pose = spike.carPose();
      if (pose) {
        trail.record(pose);
      }
      spike.driveInput = nextInput(spike);
      if (recorder.kind === 'recording') {
        recorder.steps.push(spike.driveInput);
      }
    };
    spike.afterStep = () => {
      const pose = spike.carPose();
      if (taken && pose && rest.step(spike.driveInput, taken.model, pose)) {
        spike.release();
      }
    };
    return spike;
  };

  const perfText = (): string => (perf ? `recording ${countText(perf.frames)} frames` : 'off');

  /** Ends a performance recording and offers its report; what it measured depends on the settings it started with. */
  const stopPerf = (): void => {
    if (!perf) {
      return;
    }
    const recording = perf;
    perf = undefined;
    if (recording.frames === 0) {
      hooks.showNotice('Performance recording kept no frames');
      return;
    }
    files.offer(PERF_FILE_NAME, perfReportJson(recording.report()));
    hooks.showNotice(`Performance report of ${countText(recording.frames)} frames offered`);
  };

  const startPerf = (car: TakenCar): void => {
    const { renderer, config } = hooks.engine;
    perf = new PerfRecorder({
      contactModel: contact,
      car: car.name,
      carKey: car.key,
      buildRevision: getBuildRevision(),
      site: config.site,
      seed: config.seed,
      lapReplay: recorder.kind === 'replaying',
      lookAhead: lookAheadOn,
      rampLengths: rampLengthsOf(registry.blocks),
      hardware: renderer && skyRendererIdentity(renderer),
    });
    hooks.showNotice(`Recording performance; ${label('debug.drive-spike-perf')} stops`);
  };

  /**
   * Sets `car` down at `start` in a fresh world with its engine running, as recording and replaying a lap both need: a
   * lap is driven from its first step.
   */
  const restartAt = (car: TakenCar, start: ParkedPlacement): void => {
    stopPerf();
    world?.dispose();
    world = openWorld();
    putDown(world, car, { placement: start, liftMetres: LAP_LIFT_METRES, running: true });
  };

  /** Drops a recording or replay, and a performance recording, that something else moved the car under. */
  const interrupt = (): void => {
    stopPerf();
    if (recorder.kind === 'recording') {
      hooks.showNotice('Lap recording dropped');
    } else if (recorder.kind === 'replaying') {
      hooks.showNotice('Replay stopped');
      // The driver takes over from the replayed input with the pedal closed and the wheel centred, as when a lap runs out.
      controls.reset();
    }
    recorder = IDLE;
  };

  /** The readout's driveline and throttle parts. */
  const driveText = (spike: SpikeWorld): string[] => {
    const drive = spike.driveReading();
    return [
      ...(drive ? driveTexts(drive) : []),
      `throttle ${percentText(spike.driveInput.throttle * 100)}`,
      ...(spike.driveInput.handbrake ? ['handbrake on'] : []),
      // A replayed lap's throttle is its recorded opening, which the setting does not shape.
      ...(recorder.kind === 'replaying' ? [] : [`setting ${percentText(controls.throttleSettingPercent)}`]),
    ];
  };

  const recorderText = (): string => {
    if (recorder.kind === 'recording') {
      return `recording ${countText(recorder.steps.length)}`;
    }
    if (recorder.kind === 'replaying') {
      return `replaying ${countText(recorder.at)}/${countText(recorder.lap.steps.length)}`;
    }
    return lap ? `lap of ${countText(lap.steps.length)} steps` : 'no lap';
  };

  const stopRecording = (): void => {
    const pose = world?.carPose();
    if (recorder.kind !== 'recording' || !pose) {
      return;
    }
    const { car, start, steps } = recorder;
    lap = { car, start, steps, recorded: { model: contact, finish: finishOf(pose) } };
    recorder = IDLE;
    hooks.showNotice(`Lap recorded: ${countText(steps.length)} steps; ${label('debug.drive-spike-replay')} replays`);
  };

  /** Hands the view back to the avatar and leaves the car held where it stopped. */
  const letGo = (): void => {
    interrupt();
    // The next drive of this car, or of another, starts with the wheel centred and the pedal shut, not where this one left them.
    controls.reset();
    view = undefined;
    seat = undefined;
    // The exit key's release reaches the game on foot, not the spike, so its press is dropped here.
    exitKey.cancel();
  };

  /**
   * Gets the player out beside the car, which stays held where it stopped; refused while the car moves, while the door
   * by the seat is shut and where there is no room to.
   */
  const leave = (): void => {
    const outcome = hooks.seat.leave();
    if (outcome === 'left') {
      letGo();
    } else {
      hooks.showNotice(seatRefusalText(registry, outcome));
    }
  };

  /** Opens or shuts the door by the driver's seat, as a tap on it from outside does. */
  const door = (): void => {
    const outcome = hooks.seat.door();
    if (outcome === 'noDoor') {
      hooks.showNotice('This seat has no door');
    } else if (outcome !== 'operating') {
      hooks.showNotice(outcome.refusal);
    }
  };

  const exitKey = createExitKey({ held: () => hooks.keyboard.held(EXIT_ACTION), door, leave });

  /**
   * Takes up a seat the player got into on foot or a load restored, in a build the spike does not hold: the player stays
   * in that seat, and the car is held exactly where and how the build stands, until the driver asks it to start.
   */
  const resume = async (id: number): Promise<void> => {
    const vehicle = hooks.inventory.vehicles.get(id);
    if (!vehicle) {
      return;
    }
    await rapier.awaitRapier();
    // The wait can outlast the seat or the build, which a load or a death replaces.
    if (hooks.seat.occupied?.vehicleId !== id || hooks.inventory.vehicles.get(id) !== vehicle) {
      return;
    }
    world ??= openWorld();
    interrupt();
    const stands = hooks.inventory.vehicles.carried(id)?.pose ?? IDENTITY_POSE;
    const driverSeat = driverSeatOf(registry, vehicle);
    if (!driverSeat) {
      return;
    }
    const car = adopt({ id, vehicle }, 'leave', driverSeat.fittingId);
    world.addHeldCar(car.model, bodyCarriedBy(car.parked, stands), CONTACT_MODELS[contact]);
    followAfresh(world, car, stands);
  };

  /**
   * Drops what only a driver holds once the player leaves the wheel, lets go of the view once they no longer sit in the
   * car, as when they die or the seat's build is gone, so the game gets the input back, and takes up a seat the player
   * got into on foot or a load restored.
   */
  const followSeat = (): void => {
    const drives = driving();
    if (drove && !drives) {
      interrupt();
      controls.reset();
    }
    drove = drives;
    if (!seated() && view) {
      letGo();
    }
    const { occupied } = hooks.seat;
    if (occupied && occupied.vehicleId !== taken?.id && !resuming) {
      resuming = true;
      void resume(occupied.vehicleId).finally(() => {
        resuming = false;
      });
    }
  };

  const reset = (): void => {
    const pose = world?.carPose();
    if (!(world && taken && pose && source)) {
      return;
    }
    interrupt();
    setUpright(world, taken, source, pose);
  };

  const cycleCamera = (): void => {
    camera.cycle();
  };

  const route = createDriverRoute({
    controls,
    exitKey,
    replaying: () => recorder.kind === 'replaying',
    reset,
    cycleCamera,
    now: () => performance.now(),
  });

  /**
   * The look-ahead circle for a car with `pose`, eased over `simSeconds`; undefined while the view meshes its own
   * disc. The circles are made anew when the view radius has changed.
   */
  const lookAheadFor = (pose: CarPose, simSeconds: number): ViewShape | undefined => {
    if (!lookAheadOn) {
      return undefined;
    }
    const { radiusChunks, scale } = hooks.engine.config;
    if (circles?.radiusChunks !== radiusChunks) {
      circles = { circles: new LookAheadCircles({ radiusChunks, chunkMetres: CHUNK * scale.blockSize }), radiusChunks };
    }
    return circles.circles.at(pose, simSeconds);
  };

  /** Draws the taken build at the car's pose between the last two steps, and points the camera at it. */
  const draw = (spike: SpikeWorld, car: TakenCar, simSeconds: number): void => {
    const pose = spike.carPose();
    if (!pose) {
      return;
    }
    const drawn = trail.drawn(pose, spike.stepShare);
    hooks.vehicleMeshes.carry(
      car.id,
      car.carry(drawn, spike.wheelPoses(), {
        steer: spike.appliedSteer,
        pedals: pedalReadingOf(spike.driveInput, spike.clutchEngagement()),
        gauges: { speed: spike.speedometerSpeed() },
      }),
    );
    const at = seated() ? hooks.seat.place : undefined;
    if (!at) {
      return;
    }
    seat = seatedFigureAt(at.hips, drawn);
    const { position, yaw, pitch, roll, ownEyes } = camera.view(drawn, seatedEyeOf(at.hips), simSeconds, pose.speed);
    const shape = lookAheadFor(pose, simSeconds);
    view = {
      position: [position.x / blockSize, position.y / blockSize, position.z / blockSize],
      yaw,
      pitch,
      roll,
      ...(ownEyes ? { ownEyes } : {}),
      ...(shape ? { meshShape: shape } : {}),
    };
  };

  /** Sounds the car while the player sits in it, and mutes one nobody sits in. */
  const sound = (spike: SpikeWorld, car: TakenCar, terrain: TerrainSource): void => {
    const pose = spike.carPose();
    if (!(seated() && pose)) {
      hooks.vehicleAudio.feed([]);
      return;
    }
    const state = vehicleSoundStateOf({
      car: car.model,
      pose,
      drive: spike.driveReading(),
      wheelPoses: spike.wheelPoses(),
      input: spike.driveInput,
      source: terrain,
      blocks: registry.blocks,
    });
    const { x, y, z } = pose.position;
    hooks.vehicleAudio.feed([
      { key: car.key, positionMetres: [x, y, z], occupied: true, params: vehicleVoiceParams(car.voices, state) },
    ]);
  };

  /** Aims the camera at the part of `car` a look link names (`wheel`, `pedals` or `gauges`); false when it has none. */
  const showPart = (
    { cab }: TakenCar,
    eye: readonly [number, number, number],
    viewName: string | undefined,
  ): boolean => {
    const [wheel] = cab.steeringWheels;
    const pedals = pivotsCentre(cab.pedals);
    const gauges = pivotsCentre(cab.gauges);
    if (viewName === 'wheel' && wheel) {
      camera.showWheel(eye, wheel.turn.axis);
    } else if (viewName === 'pedals' && pedals) {
      camera.showFrom(pedalsVantage(pedals), pedals);
    } else if (viewName === 'gauges' && gauges) {
      camera.showPoint(eye, gauges);
    } else {
      return false;
    }
    return true;
  };

  return {
    async takeNearestCar(viewName) {
      const build = nearestBuild();
      if (!build) {
        hooks.showNotice('No parked vehicle to take');
        return;
      }
      await rapier.awaitRapier();
      world ??= openWorld();
      interrupt();
      // Taking the car already held is getting back in, which leaves its engine as it was.
      const running = taken?.id === build.id && world.powertrain?.state().running === true;
      const car = take(build, 'park');
      if (!car) {
        return;
      }
      putDown(world, car, { placement: car.parked, liftMetres: LIFT_METRES, running });
      const mode = DRIVE_CAMERA_MODES.find((known) => known === viewName);
      // The take has just seated the player at the wheel.
      if (!showPart(car, seatedEyeOf(hooks.seat.place!.hips), viewName) && mode) {
        camera.show(mode);
      }
      const exit = label(EXIT_ACTION);
      hooks.showNotice(`Driving ${car.name}; ${exit} opens the door, hold ${exit} to get out`);
    },
    cycleModel() {
      const pose = world?.carPose();
      if (!(world && taken && pose && source)) {
        hooks.showNotice('Take a car before changing the contact model');
        return;
      }
      interrupt();
      contact = CONTACT_MODEL_NAMES[(CONTACT_MODEL_NAMES.indexOf(contact) + 1) % CONTACT_MODEL_NAMES.length]!;
      setUpright(world, taken, source, pose);
      hooks.showNotice(`Spike contact model: ${contact}`);
    },
    toggleRecording() {
      if (recorder.kind === 'recording') {
        stopRecording();
        return;
      }
      const pose = world?.carPose();
      const build = taken && hooks.inventory.vehicles.get(taken.id);
      if (!(taken && build && pose && source)) {
        hooks.showNotice('Take a car before recording a lap');
        return;
      }
      const car = driving() ? taken : take({ id: taken.id, vehicle: build }, 'park');
      if (!car) {
        return;
      }
      const start = uprightAt(source, placementOf(pose));
      restartAt(car, start);
      recorder = { kind: 'recording', car: car.key, start, steps: [] };
      hooks.showNotice(`Recording a lap; ${label('debug.drive-spike-record')} stops`);
    },
    togglePerfRecording() {
      if (perf) {
        stopPerf();
      } else if (taken && driving() && world?.carPresent) {
        startPerf(taken);
      } else {
        hooks.showNotice('Drive a car before recording performance');
      }
    },
    async replay() {
      stopRecording();
      lap ??= storedLap();
      if (!lap) {
        hooks.showNotice('No lap to replay');
        return;
      }
      const build = buildKeyed(lap.car);
      if (!build) {
        hooks.showNotice('The lap’s vehicle is not in this world');
        return;
      }
      await rapier.awaitRapier();
      const car = take(build, 'park');
      if (!car) {
        return;
      }
      restartAt(car, lap.start);
      recorder = { kind: 'replaying', lap, at: 0 };
      // The keys are held and pressed before the lap takes the car, which they must not act on afterwards.
      controls.reset();
      hooks.showNotice(`Replaying a lap on ${contact}`);
    },
    saveLap() {
      if (!lap) {
        hooks.showNotice('No lap to save');
        return;
      }
      files.offer(LAP_FILE_NAME, lapJson(lap));
      hooks.showNotice(storeLap(lap) ? 'Lap saved' : 'Lap offered as a file; browser storage refused it');
    },
    async loadLap() {
      try {
        const text = await files.choose();
        if (text !== undefined) {
          const chosen = parseLap(text);
          lap = chosen;
          storeLap(chosen);
          hooks.showNotice(`Lap loaded; ${label('debug.drive-spike-replay')} replays`);
        }
      } catch (error) {
        hooks.showNotice(`Lap not loaded: ${error instanceof Error ? error.message : String(error)}`);
      }
    },
    get carContext() {
      return carContext();
    },
    handleAction: route.press,
    handleRelease: route.release,
    toggleWireframe() {
      wireframe.shown = !wireframe.shown;
    },
    toggleLookAhead() {
      // A performance recording names one mesh shape, so a switch ends it.
      stopPerf();
      lookAheadOn = !lookAheadOn;
      hooks.showNotice(lookAheadOn ? 'Spike view: meshing the circle ahead' : 'Spike view: meshing the full circle');
    },
    look(movementX, movementY) {
      if (seated()) {
        camera.look.turn(movementX, movementY);
      }
    },
    advance() {
      exitKey.update(performance.now());
      followSeat();
      if (!world) {
        return;
      }
      followBuild(world);
      const simSeconds = hooks.sim.time - (clock ?? hooks.sim.time);
      clock = hooks.sim.time;
      const startedRealMs = performance.now();
      perf?.begin(startedRealMs);
      const steps = world.advance(hooks.sim.time);
      if (taken && steps > 0) {
        carry(world, taken);
      }
      if (taken && source) {
        draw(world, taken, simSeconds);
        sound(world, taken, source);
      }
      const pose = world.carPose();
      wireframe.update(taken?.model, pose, world);
      if (perf && pose) {
        const spikeRealMs = performance.now() - startedRealMs;
        const { position, speed } = pose;
        const { config } = hooks.engine;
        const heading = forwardOf(placementOf(pose).rotation);
        // The look-ahead circle reaches past the view radius, so ground ahead is measured as far as it could mesh it.
        const limitMetres = 2 * config.radiusM;
        perf.end(spikeRealMs, {
          position,
          speed,
          generatedAheadMetres: generatedAhead(hooks.engine, position, heading, limitMetres),
          drawnAheadMetres: drawnAhead(hooks.engine, position, heading, limitMetres),
        });
      }
    },
    readout() {
      const pose = world?.carPose();
      if (!(driving() && world && pose)) {
        return;
      }
      const wheels = world.wheelPoses();
      const solver = world.meanSolverRealMs;
      return [
        `${decimalText(pose.speed)} m/s`,
        ...driveText(world),
        `wheels ${countText(wheels.filter(({ inContact }) => inContact).length)}/${countText(wheels.length)}`,
        `solver ${solver === undefined ? '-' : hundredthsText(solver)} ms`,
        camera.mode,
        contact,
        recorderText(),
        ...(lookAheadOn ? [`look ahead ${decimalText(circles?.circles.leadMetres ?? 0)} m`] : []),
        ...(perf ? [`perf ${countText(perf.frames)}`] : []),
      ].join(' · ');
    },
    get lapState() {
      return recorderText();
    },
    get perfState() {
      return perfText();
    },
    get model() {
      return contact;
    },
    get wireframe() {
      return wireframe.shown;
    },
    get lookAhead() {
      return lookAheadOn;
    },
    get car() {
      return taken?.name;
    },
    get driving() {
      return driving();
    },
    get view() {
      return view;
    },
    get seat() {
      return seat;
    },
  };
};
