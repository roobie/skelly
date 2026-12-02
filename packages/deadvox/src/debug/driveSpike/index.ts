import { getBuildRevision } from '@skelly/engine/packs';
import { playerTuning } from '@skelly/engine/sim';
import { countText, decimalText, hundredthsText } from '@skelly/engine/text';
import { type VehicleInstance, vehicleName } from '@skelly/engine/vehicles';
import { CHUNK, type ViewShape } from '@skelly/engine/world';
import type { DebugHooks, DetachedView } from '@skelly/presentation/debug';
import { Fog, type Vector3 } from 'three';
// biome-ignore lint/performance/noNamespaceImport: the seam's bindings are handed to the spike world whole, as its api.
import * as rapier from '../../core/rapier.ts';
import { skyRendererIdentity } from '../skyRouteObserver.ts';
import { carryOf } from './carDrawing.ts';
import { type CarModel, carModelOf, type ParkedPlacement, parkedPlacementOf } from './carModel.ts';
import { CONTACT_MODEL_NAMES, CONTACT_MODELS, type ContactModelName } from './contactModels.ts';
import { DriveCamera, driverEyeOf } from './driveCamera.ts';
import { DriveControls, type DriveKeys } from './driveControls.ts';
import { type DriveInput, PARKED_INPUT } from './driveInput.ts';
import { HeadingOrders } from './headingOrder.ts';
import { finishOf, LAP_LIFT_METRES, type Lap, lapJson, parseLap, storedLap, storeLap } from './lap.ts';
import { LookAheadCircles } from './lookAhead.ts';
import { type MeshShapeKind, PerfRecorder, perfReportJson } from './perfRecorder.ts';
import { forwardOf, type Placement, PoseTrail, placementOf } from './poseTrail.ts';
import { type CarPose, SpikeWorld } from './spikeWorld.ts';
import { drawnAhead, generatedAhead, sourceOf } from './terrainSource.ts';
import {
  DEFAULT_RAMP_RUN_CELLS,
  RAMP_RUN_CELLS_RANGE,
  SURFACE_KINDS,
  type SurfaceKind,
  surfaceName,
  type TerrainSource,
} from './terrainSurfaces.ts';
import { halfDiagonalFovOf, type ViewArc, ViewArcs } from './viewArc.ts';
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
    if (source.solid(x, y, z)) {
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
    yaw: Math.atan2(forward.x, forward.z),
  };
};

/** The car the spike drives: its build as parked, read as a body, and where its driver sits. */
interface TakenCar {
  readonly id: number;
  /** The build's placement key, which a recorded lap names its car by. */
  readonly key: string;
  readonly name: string;
  readonly parked: ParkedPlacement;
  readonly model: CarModel;
  readonly eye: readonly [number, number, number] | undefined;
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
  /** Lifts the parked build nearest the player into the spike world, drops it there and puts the player at the wheel. */
  takeNearestCar: () => Promise<void>;
  cycleSurface: () => void;
  /** Lengthens (1) or shortens (-1) the run a ramp spreads a one-block rise over, within `RAMP_RUN_CELLS_RANGE`. */
  stepRampRun: (direction: 1 | -1) => void;
  /** Puts the taken car down again, where it is, under the next contact model. */
  cycleModel: () => void;
  /** Starts recording a lap from where the car stands, or stops and keeps the one being recorded. */
  toggleRecording: () => void;
  /** Starts recording real frame and step costs, or stops and offers the report as a JSON file. */
  togglePerfRecording: () => void;
  /** Drives the last lap again from its start, on the current contact model and terrain collider. */
  replay: () => Promise<void>;
  /** Keeps the last lap in browser storage and offers it as a JSON file. */
  saveLap: () => void;
  /** Reads a lap from a chosen JSON file, to replay next. */
  loadLap: () => Promise<void>;
  /** Shows or hides the collider and terrain patch wireframes. */
  toggleWireframe: () => void;
  /** Meshes terrain only in the view arc while the player drives, or in the full disc again. */
  toggleViewArc: () => void;
  /** Meshes the full disc led ahead of the car along its velocity while the player drives, or around the view again. */
  toggleLookAhead: () => void;
  /** Generates and meshes the terrain ahead along the car's velocity first while the player drives, or nearest first. */
  toggleHeadingFirst: () => void;
  /** Handles a key of the debug-driving context; false for any other action. */
  handleAction: (action: string) => boolean;
  /** Turns the driver's free look by pointer movement in pixels while the player drives. */
  look: (movementX: number, movementY: number) => void;
  /** Steps the spike on the simulation clock; call once per drawn frame, after the simulation has stepped. */
  advance: () => void;
  /** The driving readout's line while the player drives; undefined on foot. */
  readout: () => string | undefined;
  /** The recorder's state and the kept lap, for the panel. */
  readonly lapState: string;
  readonly perfState: string;
  readonly surface: SurfaceKind;
  /** The cells the ramps surface spreads a one-block rise over. */
  readonly rampRunCells: number;
  readonly model: ContactModelName;
  readonly wireframe: boolean;
  readonly viewArc: boolean;
  readonly lookAhead: boolean;
  readonly headingFirst: boolean;
  /** The build in the spike world, or undefined before one is taken. */
  readonly car: string | undefined;
  /** The camera while the player drives; undefined while they are on foot. */
  readonly view: DetachedView | undefined;
}

const DRIVE_KEYS = {
  throttle: 'debug.drive-throttle',
  brake: 'debug.drive-brake',
  left: 'debug.drive-steer-left',
  right: 'debug.drive-steer-right',
  handbrake: 'debug.drive-handbrake',
} as const satisfies Record<keyof DriveKeys, string>;

/**
 * The drive spike's one entry: a Rapier world beside the game's, fed from the simulation's terrain and parked
 * builds. The taken build's own meshes follow the car, so one car shows; the wireframes stay as a debugging overlay.
 * It saves nothing and the simulation never reads it.
 */
export const createDriveSpike = (hooks: DebugHooks, files: JsonFiles): DriveSpike => {
  let surface: SurfaceKind = SURFACE_KINDS[0];
  let rampRunCells = DEFAULT_RAMP_RUN_CELLS;
  let contact: ContactModelName = CONTACT_MODEL_NAMES[0]!;
  let world: SpikeWorld | undefined;
  let source: TerrainSource | undefined;
  let taken: TakenCar | undefined;
  let view: DetachedView | undefined;
  let driving = false;
  let clock: number | undefined;
  let recorder: Recorder = IDLE;
  let lap: Lap | undefined;
  let perf: PerfRecorder | undefined;
  let meshShape: MeshShapeKind = 'disc';
  /** The arcs of the view's mesh budget, for the camera's field they were made for. */
  let arcs: { readonly arcs: ViewArcs; readonly halfDiagonalFov: number } | undefined;
  /** The look-ahead circles for the camera's field they were made for. */
  let circles: { readonly circles: LookAheadCircles; readonly halfDiagonalFov: number } | undefined;
  let headingFirstOn = false;
  const headingOrders = new HeadingOrders();
  const wireframe = new SpikeWireframe(hooks.engine.scene);
  const controls = new DriveControls();
  const trail = new PoseTrail();
  const { blockSize } = hooks.engine.config.scale;
  const { registry } = hooks.engine;
  const camera = new DriveCamera(playerTuning(registry).aim.lookSensitivityRadiansPerPixel);

  const label = (action: string): string => hooks.keyboard.registry.label(action);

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

  /** Makes `build` the taken car, handing the previous one's meshes back to where it is parked. */
  const take = ({ id, vehicle }: { id: number; vehicle: VehicleInstance }): TakenCar => {
    if (taken && taken.id !== id) {
      hooks.vehicleMeshes.carry(taken.id, undefined);
    }
    taken = {
      id,
      key: vehicle.placementKey,
      name: vehicleName(registry, vehicle),
      parked: parkedPlacementOf(vehicle, blockSize),
      model: carModelOf(registry, vehicle),
      eye: driverEyeOf(registry, vehicle),
    };
    return taken;
  };

  const heldKeys = (): DriveKeys => ({
    throttle: hooks.keyboard.held(DRIVE_KEYS.throttle),
    brake: hooks.keyboard.held(DRIVE_KEYS.brake),
    left: hooks.keyboard.held(DRIVE_KEYS.left),
    right: hooks.keyboard.held(DRIVE_KEYS.right),
    handbrake: hooks.keyboard.held(DRIVE_KEYS.handbrake),
  });

  const putDown = (spike: SpikeWorld, car: TakenCar, placement: ParkedPlacement, liftMetres: number): void => {
    spike.addCar(car.model, placement, liftMetres, CONTACT_MODELS[contact]);
    trail.clear();
    controls.reset();
    camera.snap();
  };

  /** Ends a replay whose input has run out, and says whether it reproduced the recording. */
  const finishReplay = (spike: SpikeWorld, played: Lap): void => {
    recorder = IDLE;
    controls.reset();
    const pose = spike.carPose();
    const { model, surface: recordedOn, rampRunCells: recordedRun, finish } = played.recorded;
    const ranOn = surfaceName(surface, rampRunCells);
    if (!pose || model !== contact || surfaceName(recordedOn, recordedRun) !== ranOn) {
      hooks.showNotice(`Replay done on ${contact} over ${ranOn}`);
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
    return driving ? controls.step(heldKeys(), trail.forwardSpeed()) : PARKED_INPUT;
  };

  const openWorld = (): SpikeWorld => {
    source ??= sourceOf(hooks.engine);
    const spike = new SpikeWorld({ api: rapier, source, surface, rampRunCells });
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
      surface,
      rampRunCells,
      contactModel: contact,
      car: car.name,
      carKey: car.key,
      buildRevision: getBuildRevision(),
      site: config.site,
      seed: config.seed,
      lapReplay: recorder.kind === 'replaying',
      meshShape,
      headingFirst: headingFirstOn,
      hardware: renderer && skyRendererIdentity(renderer),
    });
    hooks.showNotice(`Recording performance; ${label('debug.drive-spike-perf')} stops`);
  };

  /** Sets `car` down at `start` in a fresh world, as recording and replaying a lap both need. */
  const restartAt = (car: TakenCar, start: ParkedPlacement): void => {
    stopPerf();
    world?.dispose();
    world = openWorld();
    putDown(world, car, start, LAP_LIFT_METRES);
  };

  /** Drops a recording or replay, and a performance recording, that something else moved the car under. */
  const interrupt = (): void => {
    stopPerf();
    if (recorder.kind === 'recording') {
      hooks.showNotice('Lap recording dropped');
    } else if (recorder.kind === 'replaying') {
      hooks.showNotice('Replay stopped');
    }
    recorder = IDLE;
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
    lap = { car, start, steps, recorded: { model: contact, surface, rampRunCells, finish: finishOf(pose) } };
    recorder = IDLE;
    hooks.showNotice(`Lap recorded: ${countText(steps.length)} steps; ${label('debug.drive-spike-replay')} replays`);
  };

  /** Hands the view back to the avatar, which stood untouched meanwhile, and leaves the car held where it stopped. */
  const leave = (): void => {
    interrupt();
    driving = false;
    view = undefined;
  };

  const reset = (): void => {
    const pose = world?.carPose();
    if (!(world && taken && pose && source)) {
      return;
    }
    interrupt();
    putDown(world, taken, uprightAt(source, placementOf(pose)), RESET_LIFT_METRES);
  };

  const cycleCamera = (): void => {
    camera.cycle();
    if (camera.mode === 'seat' && !taken?.eye) {
      hooks.showNotice('This build has no seat to view from');
    }
  };

  const halfDiagonalFov = (): number => halfDiagonalFovOf(hooks.engine.camera.fov, hooks.engine.camera.aspect);

  /** The bearing the car at `car` faces, as `Math.atan2(x, z)`. */
  const facingOf = (car: Placement): number => {
    const forward = forwardOf(car.rotation);
    return Math.atan2(forward.x, forward.z);
  };

  /** The view arc for a car at `car` moving at `speed` m/s, made anew when the camera's field has changed. */
  const arcFor = (car: Placement, speed: number): ViewArc => {
    const field = halfDiagonalFov();
    if (arcs?.halfDiagonalFov !== field) {
      arcs = { arcs: new ViewArcs(hooks.engine.config.radiusChunks, field), halfDiagonalFov: field };
    }
    return arcs.arcs.at(facingOf(car), speed, camera.look.yaw);
  };

  /**
   * The look-ahead circle for a car at `car` with `pose`, eased over `simSeconds`; undefined while it is the view's own
   * disc. The circles are made anew when the camera's field has changed.
   */
  const lookAheadFor = (car: Placement, pose: CarPose, simSeconds: number): ViewShape | undefined => {
    const { config, scene } = hooks.engine;
    const chunkMetres = CHUNK * config.scale.blockSize;
    const field = halfDiagonalFov();
    if (circles?.halfDiagonalFov !== field) {
      const bounds = { radiusChunks: config.radiusChunks, chunkMetres, halfDiagonalFov: field };
      circles = { circles: new LookAheadCircles(bounds), halfDiagonalFov: field };
    }
    // Past the fog's end everything shows the fog's colour, so that is as far as the look can see.
    const sightMetres = scene.fog instanceof Fog ? scene.fog.far : config.radiusM;
    const motion = { speed: pose.speed, heading: pose.heading, facing: facingOf(car), lookYaw: camera.look.yaw };
    return circles.circles.at(motion, sightMetres / chunkMetres, simSeconds);
  };

  /** The columns the view meshes in the chosen shape; undefined for the view's own disc. */
  const meshShapeFor = (car: Placement, pose: CarPose, simSeconds: number): ViewShape | undefined => {
    if (meshShape === 'view arc') {
      return arcFor(car, pose.speed);
    }
    return meshShape === 'look ahead' ? lookAheadFor(car, pose, simSeconds) : undefined;
  };

  /** Makes `kind` the meshed shape, or the disc again when it already is. */
  const toggleShape = (kind: Exclude<MeshShapeKind, 'disc'>, notice: string): void => {
    // A performance recording names one mesh shape, so a switch ends it as a surface change does.
    stopPerf();
    meshShape = meshShape === kind ? 'disc' : kind;
    hooks.showNotice(meshShape === kind ? notice : 'Spike view: meshing the full circle');
  };

  /** Draws the taken build at the car's pose between the last two steps, and points the camera at it. */
  const draw = (spike: SpikeWorld, car: TakenCar, simSeconds: number): void => {
    const pose = spike.carPose();
    if (!pose) {
      return;
    }
    const drawn = trail.drawn(pose, spike.stepShare);
    hooks.vehicleMeshes.carry(car.id, carryOf(car.parked, drawn, car.model.wheels, spike.wheelPoses()));
    if (!driving) {
      return;
    }
    const { position, yaw, pitch, roll } = camera.view(drawn, car.eye, simSeconds, pose.speed);
    const shape = meshShapeFor(drawn, pose, simSeconds);
    view = {
      position: [position.x / blockSize, position.y / blockSize, position.z / blockSize],
      yaw,
      pitch,
      roll,
      ...(shape ? { meshShape: shape } : {}),
      ...(headingFirstOn ? { meshOrder: headingOrders.at(pose.heading, pose.speed) } : {}),
    };
  };

  return {
    async takeNearestCar() {
      const build = nearestBuild();
      if (!build) {
        hooks.showNotice('No parked vehicle to take');
        return;
      }
      await rapier.awaitRapier();
      world ??= openWorld();
      interrupt();
      const car = take(build);
      putDown(world, car, car.parked, LIFT_METRES);
      driving = true;
      hooks.showNotice(`Driving ${car.name}; ${label('debug.drive-leave')} leaves`);
    },
    cycleSurface() {
      interrupt();
      surface = SURFACE_KINDS[(SURFACE_KINDS.indexOf(surface) + 1) % SURFACE_KINDS.length]!;
      world?.setSurface(surface);
      hooks.showNotice(`Spike terrain: ${surface}`);
    },
    stepRampRun(direction) {
      const stepped = Math.min(RAMP_RUN_CELLS_RANGE.max, Math.max(RAMP_RUN_CELLS_RANGE.min, rampRunCells + direction));
      if (stepped !== rampRunCells && surface === 'ramps') {
        interrupt();
      }
      rampRunCells = stepped;
      world?.setRampRunCells(rampRunCells);
      hooks.showNotice(`Spike ramp length: ${countText(rampRunCells)} ${rampRunCells === 1 ? 'cell' : 'cells'}`);
    },
    cycleModel() {
      const pose = world?.carPose();
      if (!(world && taken && pose && source)) {
        hooks.showNotice('Take a car before changing the contact model');
        return;
      }
      interrupt();
      contact = CONTACT_MODEL_NAMES[(CONTACT_MODEL_NAMES.indexOf(contact) + 1) % CONTACT_MODEL_NAMES.length]!;
      putDown(world, taken, uprightAt(source, placementOf(pose)), RESET_LIFT_METRES);
      hooks.showNotice(`Spike contact model: ${contact}`);
    },
    toggleRecording() {
      if (recorder.kind === 'recording') {
        stopRecording();
        return;
      }
      const pose = world?.carPose();
      if (!(taken && pose && source)) {
        hooks.showNotice('Take a car before recording a lap');
        return;
      }
      const start = uprightAt(source, placementOf(pose));
      restartAt(taken, start);
      recorder = { kind: 'recording', car: taken.key, start, steps: [] };
      driving = true;
      hooks.showNotice(`Recording a lap; ${label('debug.drive-spike-record')} stops`);
    },
    togglePerfRecording() {
      if (perf) {
        stopPerf();
      } else if (taken && driving && world?.carPresent) {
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
      restartAt(take(build), lap.start);
      recorder = { kind: 'replaying', lap, at: 0 };
      driving = true;
      hooks.showNotice(`Replaying a lap on ${contact} over ${surfaceName(surface, rampRunCells)}`);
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
    handleAction(action) {
      if (action === 'debug.drive-leave') {
        leave();
      } else if (action === 'debug.drive-reset') {
        reset();
      } else if (action === 'debug.drive-camera') {
        cycleCamera();
      } else {
        // The held keys are read on each step, so their presses need nothing more.
        return Object.values(DRIVE_KEYS).includes(action as (typeof DRIVE_KEYS)[keyof DriveKeys]);
      }
      return true;
    },
    toggleWireframe() {
      wireframe.shown = !wireframe.shown;
    },
    toggleViewArc() {
      toggleShape('view arc', 'Spike view: meshing the view arc');
    },
    toggleLookAhead() {
      toggleShape('look ahead', 'Spike view: meshing the circle ahead');
    },
    toggleHeadingFirst() {
      // A performance recording names one meshing order, so a switch ends it as a surface change does.
      stopPerf();
      headingFirstOn = !headingFirstOn;
      hooks.showNotice(headingFirstOn ? 'Spike view: meshing ahead first' : 'Spike view: meshing nearest first');
    },
    look(movementX, movementY) {
      if (driving) {
        camera.look.turn(movementX, movementY);
      }
    },
    advance() {
      // A dead player drives nothing, so the game's menus get the input back.
      if (hooks.sim.dead) {
        leave();
      }
      if (!world) {
        return;
      }
      const simSeconds = hooks.sim.time - (clock ?? hooks.sim.time);
      clock = hooks.sim.time;
      const startedRealMs = performance.now();
      perf?.begin(startedRealMs);
      world.advance(hooks.sim.time);
      if (taken) {
        draw(world, taken, simSeconds);
      }
      const pose = world.carPose();
      wireframe.update(taken?.model, pose, world.terrainPatch);
      if (perf && pose) {
        const spikeRealMs = performance.now() - startedRealMs;
        const { position, speed } = pose;
        const { config } = hooks.engine;
        const heading = forwardOf(placementOf(pose).rotation);
        // The arc and the look-ahead circle reach past the view radius, so ground ahead is measured as far as either
        // could mesh it.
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
      if (!(driving && world && pose)) {
        return;
      }
      const wheels = world.wheelPoses();
      const solver = world.meanSolverRealMs;
      return [
        `${decimalText(pose.speed)} m/s`,
        `wheels ${countText(wheels.filter(({ inContact }) => inContact).length)}/${countText(wheels.length)}`,
        `solver ${solver === undefined ? '-' : hundredthsText(solver)} ms`,
        camera.mode,
        contact,
        surfaceName(surface, rampRunCells),
        recorderText(),
        ...(meshShape === 'disc' ? [] : [meshShape]),
        ...(view?.meshOrder ? ['ahead first'] : []),
        ...(perf ? [`perf ${countText(perf.frames)}`] : []),
      ].join(' · ');
    },
    get lapState() {
      return recorderText();
    },
    get perfState() {
      return perfText();
    },
    get surface() {
      return surface;
    },
    get rampRunCells() {
      return rampRunCells;
    },
    get model() {
      return contact;
    },
    get wireframe() {
      return wireframe.shown;
    },
    get viewArc() {
      return meshShape === 'view arc';
    },
    get lookAhead() {
      return meshShape === 'look ahead';
    },
    get headingFirst() {
      return headingFirstOn;
    },
    get car() {
      return taken?.name;
    },
    get view() {
      return view;
    },
  };
};
