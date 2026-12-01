import { CHUNK, terrainSolid } from '@skelly/engine/world';
import type { DebugHooks } from '@skelly/presentation/debug';
// biome-ignore lint/performance/noNamespaceImport: the seam's bindings are handed to the spike world whole, as its api.
import * as rapier from '../../core/rapier.ts';
import { type CarModel, carModelOf, type ParkedPlacement, parkedPlacementOf } from './carModel.ts';
import { CONTACT_MODEL_NAMES, CONTACT_MODELS, type ContactModelName } from './contactModels.ts';
import { SpikeWorld } from './spikeWorld.ts';
import type { BlockWindow, SurfaceKind, TerrainSource } from './terrainSurfaces.ts';
import { SpikeWireframe } from './wireframe.ts';

const LIFT_METRES = 1;
const SURFACES: readonly SurfaceKind[] = ['voxels', 'heightfield'];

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

export interface DriveSpike {
  /** Lifts the parked build nearest the player into the spike world and drops it there. */
  takeNearestCar: () => Promise<void>;
  cycleSurface: () => void;
  /** Drops the car in the world again under the next contact model. */
  cycleModel: () => void;
  /** Steps the spike on the simulation clock; call once per drawn frame, after the simulation has stepped. */
  advance: () => void;
  readonly surface: SurfaceKind;
  readonly model: ContactModelName;
  /** The build in the spike world, or undefined before one is taken. */
  readonly car: string | undefined;
}

/**
 * The drive spike's one entry: a Rapier world beside the game's, fed from the simulation's terrain and parked
 * builds and drawn as wireframes. It saves nothing and the simulation never reads it.
 */
export const createDriveSpike = (hooks: DebugHooks): DriveSpike => {
  let surface: SurfaceKind = SURFACES[0]!;
  let contact: ContactModelName = CONTACT_MODEL_NAMES[0]!;
  let world: SpikeWorld | undefined;
  let model: CarModel | undefined;
  let placement: ParkedPlacement | undefined;
  let car: string | undefined;
  const wireframe = new SpikeWireframe(hooks.engine.scene);
  const { blockSize } = hooks.engine.config.scale;
  const drop = () => {
    if (world && model && placement) {
      world.addCar(model, placement, LIFT_METRES, CONTACT_MODELS[contact]);
    }
  };

  const nearestBuild = () => {
    const [px, , pz] = hooks.body.pos;
    let nearest: { id: number; distance: number } | undefined;
    for (const [id, vehicle] of hooks.inventory.vehicles.records) {
      const distance = Math.hypot(vehicle.origin[0] - px, vehicle.origin[2] - pz);
      if (!nearest || distance < nearest.distance) {
        nearest = { id, distance };
      }
    }
    return nearest && hooks.inventory.vehicles.get(nearest.id);
  };

  return {
    async takeNearestCar() {
      const vehicle = nearestBuild();
      if (!vehicle) {
        hooks.showNotice('No parked vehicle to take');
        return;
      }
      await rapier.awaitRapier();
      world ??= new SpikeWorld({ api: rapier, source: sourceOf(hooks), surface });
      model = carModelOf(hooks.engine.registry, vehicle);
      placement = parkedPlacementOf(vehicle, blockSize);
      drop();
      car = vehicle.blueprint ?? vehicle.placementKey;
      hooks.showNotice(`Dropped ${car} into the spike world`);
    },
    cycleSurface() {
      surface = SURFACES[(SURFACES.indexOf(surface) + 1) % SURFACES.length]!;
      world?.setSurface(surface);
      hooks.showNotice(`Spike terrain: ${surface}`);
    },
    cycleModel() {
      contact = CONTACT_MODEL_NAMES[(CONTACT_MODEL_NAMES.indexOf(contact) + 1) % CONTACT_MODEL_NAMES.length]!;
      drop();
      hooks.showNotice(`Spike contact model: ${contact}`);
    },
    advance() {
      if (!world) {
        return;
      }
      world.advance(hooks.sim.time);
      wireframe.update(model, world.carPose(), world.terrainPatch);
    },
    get surface() {
      return surface;
    },
    get model() {
      return contact;
    },
    get car() {
      return car;
    },
  };
};
