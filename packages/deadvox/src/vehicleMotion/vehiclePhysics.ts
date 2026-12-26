import { worldGravity } from '@skelly/engine/sim';
import { CHUNK, NOT_LOADED } from '@skelly/engine/world';
import type { VehiclePhysics } from '@skelly/presentation/play';
import {
  awaitRapier,
  ColliderDesc,
  Cylinder,
  Ray,
  RigidBodyDesc,
  ShapeType,
  TriMeshFlags,
  World,
} from '../core/rapier.ts';
import { createRapierPort, groundColumns } from './rapierPort.ts';
import { DEFAULT_REACH } from './terrainColliders.ts';
import { simulationTerrainSource } from './terrainSource.ts';

// biome-ignore lint/style/useNamingConvention: the port takes the solver's bindings under their own names.
const api = { World, RigidBodyDesc, ColliderDesc, ShapeType, TriMeshFlags, Ray, Cylinder };

const physics: VehiclePhysics = ({ simulationWorld, registry, config }) => {
  const { blockSize, minCy } = config.scale;
  const source = simulationTerrainSource({ terrain: simulationWorld, blocks: registry.blocks, blockSize, minCy });
  // A car's ground must lie in the columns a run publishes around it, or its step would wait for ever. Every place a
  // car's centre takes in column 0 is one of these blocks.
  const columnsOut = Math.max(
    ...Array.from({ length: CHUNK }, (_, block) => {
      const at = (block + 0.5) * blockSize;
      const columns = groundColumns(source, { x: at, y: 0, z: at }, DEFAULT_REACH);
      return Math.max(...columns.flatMap(([cx, cz]) => [Math.abs(cx), Math.abs(cz)]));
    }),
  );
  if (columnsOut > config.radiusChunks) {
    throw new Error(`Vehicles read ground ${columnsOut} chunks out, beyond the view radius`);
  }
  const port = createRapierPort({ api, registry, source, gravity: worldGravity(registry) });
  return {
    port,
    columnPublished: (cx, cz) => simulationWorld.getChunk(cx, minCy, cz) !== NOT_LOADED,
    colliderLines: () => port.world()?.debugRender(),
  };
};

/** Loads the physics binary; a run is started only with what this returns, so no car starts without its solver. */
export const loadVehiclePhysics = async (): Promise<VehiclePhysics> => {
  await awaitRapier();
  return physics;
};
