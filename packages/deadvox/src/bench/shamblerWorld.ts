import type { Registry } from '@skelly/engine/content';
import {
  BlockEntities,
  CHUNK,
  chunksFor,
  createTerrainEvaluator,
  Forest,
  layoutVehicleQueries,
  makeScale,
  TEMPLATE_BLOCK_SIZE,
  terrainShapeOf,
  toChunk,
  World,
} from '@skelly/engine/world';
import { BACKGROUND_SHAMBLER_BENCH_RING_METRES } from './plan.ts';
import type { ShamblerPlacementWorld } from './shamblerPlacement.ts';

const [, PLACEMENT_RING_METRES] = BACKGROUND_SHAMBLER_BENCH_RING_METRES;
const PLAYER_SEARCH_METRES = 6;
const COLUMN_MARGIN_METRES = CHUNK * TEMPLATE_BLOCK_SIZE;

export interface HeadlessShamblerWorld extends ShamblerPlacementWorld {
  world: World;
  entities: BlockEntities;
  loadedColumns: number;
  loadedChunks: number;
}

/**
 * Generates the actual seeded forest columns needed by the placement ring, plus
 * one full chunk of margin. It uses the same core terrain, stamping, furniture,
 * ground-height and solidity seams as the browser engine. The forest's floor is flat, so `hills` asks for the natural
 * relief instead: only ground with rises has slopes whose cost a bench can show.
 */
export const createHeadlessShamblerWorld = (
  seed: number,
  registry: Registry,
  { hills = false }: { hills?: boolean } = {},
): HeadlessShamblerWorld => {
  const scale = makeScale(TEMPLATE_BLOCK_SIZE);
  const site = new Forest(seed, registry, scale);
  const world = new World();
  const entities = new BlockEntities(registry);
  const block = (id: string): number => registry.blockIds.get(id)!;
  const blocks = {
    grass: block('grass'),
    dirt: block('dirt'),
    rock: block('stone'),
    sand: block('sand'),
    water: block('water'),
  };
  const terrain = createTerrainEvaluator({
    seed,
    blocks,
    shape: terrainShapeOf(registry),
    scale,
    site: hills ? { kind: 'natural' } : site.terrain,
    structures: [],
  });
  const engineWorld: HeadlessShamblerWorld = {
    registry,
    config: { scale },
    spawn: site.spawn,
    groundAt: terrain.groundAt,
    ...layoutVehicleQueries({ world, registry, entities, site: 'forest', blockSize: scale.blockSize }),
    world,
    entities,
    loadedColumns: 0,
    loadedChunks: 0,
  };

  const playerSafetyMetres = PLACEMENT_RING_METRES + COLUMN_MARGIN_METRES + PLAYER_SEARCH_METRES;
  const radiusChunks = chunksFor(scale, playerSafetyMetres);
  const centerX = toChunk(Math.floor(site.spawn.pos[0] / scale.blockSize));
  const centerZ = toChunk(Math.floor(site.spawn.pos[2] / scale.blockSize));
  for (let cz = centerZ - radiusChunks; cz <= centerZ + radiusChunks; cz++) {
    for (let cx = centerX - radiusChunks; cx <= centerX + radiusChunks; cx++) {
      const column = terrain.generateColumn(cx, cz);
      for (const chunk of column) {
        world.addChunk(chunk);
      }
      engineWorld.loadedColumns += 1;
      engineWorld.loadedChunks += column.length;
    }
  }

  return engineWorld;
};
