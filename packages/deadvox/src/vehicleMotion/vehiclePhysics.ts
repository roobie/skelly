import { worldGravity } from '@skelly/engine/sim';
import { CHUNK, NOT_LOADED } from '@skelly/engine/world';
import type { VehiclePhysics } from '@skelly/presentation/play';
import { awaitRapier, ColliderDesc, Cylinder, Ray, RigidBodyDesc, TriMeshFlags, World } from '../core/rapier.ts';
import { createRapierPort } from './rapierPort.ts';
import { DEFAULT_REACH, TILE_BLOCKS } from './terrainColliders.ts';
import { simulationTerrainSource } from './terrainSource.ts';

// biome-ignore lint/style/useNamingConvention: the port takes the solver's bindings under their own names.
const api = { World, RigidBodyDesc, ColliderDesc, TriMeshFlags, Ray, Cylinder };

const physics: VehiclePhysics = ({ simulationWorld, registry, config }) => {
  const { blockSize, minCy } = config.scale;
  // A car's ground must lie in the columns a run publishes around it, or its step would wait for ever.
  const columnsOut = Math.ceil((Math.ceil(DEFAULT_REACH.halfMetres / blockSize) + TILE_BLOCKS) / CHUNK);
  if (columnsOut > config.radiusChunks) {
    throw new Error(`Vehicles read ground ${columnsOut} chunks out, beyond the view radius`);
  }
  const source = simulationTerrainSource({ terrain: simulationWorld, blocks: registry.blocks, blockSize, minCy });
  return {
    port: createRapierPort({ api, registry, source, gravity: worldGravity(registry) }),
    columnPublished: (cx, cz) => simulationWorld.getChunk(cx, minCy, cz) !== NOT_LOADED,
  };
};

/** Loads the physics binary; a run is started only with what this returns, so no car starts without its solver. */
export const loadVehiclePhysics = async (): Promise<VehiclePhysics> => {
  await awaitRapier();
  return physics;
};
