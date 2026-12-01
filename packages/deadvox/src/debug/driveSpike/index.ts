import { countText } from '@skelly/engine/text';
import { type VehicleInstance, vehicleName } from '@skelly/engine/vehicles';
import { CHUNK, terrainSolid } from '@skelly/engine/world';
import type { DebugHooks, DetachedView } from '@skelly/presentation/debug';
import type { Vector3 } from 'three';
// biome-ignore lint/performance/noNamespaceImport: the seam's bindings are handed to the spike world whole, as its api.
import * as rapier from '../../core/rapier.ts';
import { carryOf } from './carDrawing.ts';
import { type CarModel, carModelOf, type ParkedPlacement, parkedPlacementOf } from './carModel.ts';
import { CONTACT_MODEL_NAMES, CONTACT_MODELS, type ContactModelName } from './contactModels.ts';
import { DriveCamera, driverEyeOf } from './driveCamera.ts';
import { DriveControls, type DriveKeys } from './driveControls.ts';
import { PARKED_INPUT } from './driveInput.ts';
import { forwardOf, type Placement, PoseTrail, placementOf } from './poseTrail.ts';
import { SpikeWorld } from './spikeWorld.ts';
import {
  type BlockWindow,
  DEFAULT_RAMP_RUN_CELLS,
  RAMP_RUN_CELLS_RANGE,
  type SurfaceKind,
  type TerrainSource,
} from './terrainSurfaces.ts';
import { SpikeWireframe } from './wireframe.ts';

const LIFT_METRES = 1;
/** A reset sets the car down just clear of the ground, so it settles instead of starting inside it. */
const RESET_LIFT_METRES = 0.2;
/** A reset looks for ground from this many blocks above the car down, so a car sunk into a slope comes up onto it. */
const RESET_SEARCH_BLOCKS = 4;
const SURFACES: readonly SurfaceKind[] = ['voxels', 'heightfield', 'ramps'];

/** The terrain the simulation itself reads, so the spike's ground is what the player stands on. */
const sourceOf = (hooks: DebugHooks): TerrainSource => {
  const { simulationWorld, registry, config } = hooks.engine;
  const solid = terrainSolid(simulationWorld, registry);
  return {
    blockSize: config.scale.blockSize,
    minBlockY: config.scale.minCy * CHUNK,
    solid,
    watch: (changed) =>
      simulationWorld.watchChunks((cx, cy, cz, cell) => {
        const min = cell ?? [cx * CHUNK, cy * CHUNK, cz * CHUNK];
        const size = cell ? 1 : CHUNK;
        const window: BlockWindow = { min, max: [min[0] + size, min[1] + size, min[2] + size] };
        changed(window);
      }),
  };
};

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
  readonly name: string;
  readonly parked: ParkedPlacement;
  readonly model: CarModel;
  readonly eye: readonly [number, number, number] | undefined;
}

export interface DriveSpike {
  /** Lifts the parked build nearest the player into the spike world, drops it there and puts the player at the wheel. */
  takeNearestCar: () => Promise<void>;
  cycleSurface: () => void;
  /** Lengthens (1) or shortens (-1) the run a ramp spreads a one-block rise over, within `RAMP_RUN_CELLS_RANGE`. */
  stepRampRun: (direction: 1 | -1) => void;
  /** Puts the taken car down again, where it is, under the next contact model. */
  cycleModel: () => void;
  /** Handles a key of the debug-driving context; false for any other action. */
  handleAction: (action: string) => boolean;
  /** Steps the spike on the simulation clock; call once per drawn frame, after the simulation has stepped. */
  advance: () => void;
  readonly surface: SurfaceKind;
  /** The cells the ramps surface spreads a one-block rise over. */
  readonly rampRunCells: number;
  readonly model: ContactModelName;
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
export const createDriveSpike = (hooks: DebugHooks): DriveSpike => {
  let surface: SurfaceKind = SURFACES[0]!;
  let rampRunCells = DEFAULT_RAMP_RUN_CELLS;
  let contact: ContactModelName = CONTACT_MODEL_NAMES[0]!;
  let world: SpikeWorld | undefined;
  let source: TerrainSource | undefined;
  let taken: TakenCar | undefined;
  let view: DetachedView | undefined;
  let driving = false;
  let clock: number | undefined;
  const wireframe = new SpikeWireframe(hooks.engine.scene);
  const controls = new DriveControls();
  const trail = new PoseTrail();
  const camera = new DriveCamera();
  const { blockSize } = hooks.engine.config.scale;
  const { registry } = hooks.engine;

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

  const openWorld = (): SpikeWorld => {
    source ??= sourceOf(hooks);
    const spike = new SpikeWorld({ api: rapier, source, surface, rampRunCells });
    spike.beforeStep = () => {
      const pose = spike.carPose();
      if (pose) {
        trail.record(pose);
      }
      spike.driveInput = driving ? controls.step(heldKeys(), trail.forwardSpeed()) : PARKED_INPUT;
    };
    return spike;
  };

  /** Hands the view back to the avatar, which stood untouched meanwhile, and leaves the car held where it stopped. */
  const leave = (): void => {
    driving = false;
    view = undefined;
  };

  const reset = (): void => {
    const pose = world?.carPose();
    if (!(world && taken && pose && source)) {
      return;
    }
    putDown(world, taken, uprightAt(source, placementOf(pose)), RESET_LIFT_METRES);
  };

  const toggleCamera = (): void => {
    camera.toggle();
    if (camera.mode === 'seat' && !taken?.eye) {
      hooks.showNotice('This build has no seat to view from');
    }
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
    const { position, yaw, pitch, roll } = camera.view(drawn, car.eye, simSeconds);
    view = { position: [position.x / blockSize, position.y / blockSize, position.z / blockSize], yaw, pitch, roll };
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
      if (taken && taken.id !== build.id) {
        hooks.vehicleMeshes.carry(taken.id, undefined);
      }
      const { id, vehicle } = build;
      taken = {
        id,
        name: vehicleName(registry, vehicle),
        parked: parkedPlacementOf(vehicle, blockSize),
        model: carModelOf(registry, vehicle),
        eye: driverEyeOf(registry, vehicle),
      };
      putDown(world, taken, taken.parked, LIFT_METRES);
      driving = true;
      hooks.showNotice(`Driving ${taken.name}; ${hooks.keyboard.registry.label('debug.drive-leave')} leaves`);
    },
    cycleSurface() {
      surface = SURFACES[(SURFACES.indexOf(surface) + 1) % SURFACES.length]!;
      world?.setSurface(surface);
      hooks.showNotice(`Spike terrain: ${surface}`);
    },
    stepRampRun(direction) {
      rampRunCells = Math.min(RAMP_RUN_CELLS_RANGE.max, Math.max(RAMP_RUN_CELLS_RANGE.min, rampRunCells + direction));
      world?.setRampRunCells(rampRunCells);
      hooks.showNotice(`Spike ramp length: ${countText(rampRunCells)} ${rampRunCells === 1 ? 'cell' : 'cells'}`);
    },
    cycleModel() {
      const pose = world?.carPose();
      if (!(world && taken && pose && source)) {
        hooks.showNotice('Take a car before changing the contact model');
        return;
      }
      contact = CONTACT_MODEL_NAMES[(CONTACT_MODEL_NAMES.indexOf(contact) + 1) % CONTACT_MODEL_NAMES.length]!;
      putDown(world, taken, uprightAt(source, placementOf(pose)), RESET_LIFT_METRES);
      hooks.showNotice(`Spike contact model: ${contact}`);
    },
    handleAction(action) {
      if (action === 'debug.drive-leave') {
        leave();
      } else if (action === 'debug.drive-reset') {
        reset();
      } else if (action === 'debug.drive-camera') {
        toggleCamera();
      } else {
        // The held keys are read on each step, so their presses need nothing more.
        return Object.values(DRIVE_KEYS).includes(action as (typeof DRIVE_KEYS)[keyof DriveKeys]);
      }
      return true;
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
      world.advance(hooks.sim.time);
      if (taken) {
        draw(world, taken, simSeconds);
      }
      wireframe.update(taken?.model, world.carPose(), world.terrainPatch);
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
    get car() {
      return taken?.name;
    },
    get view() {
      return view;
    },
  };
};
