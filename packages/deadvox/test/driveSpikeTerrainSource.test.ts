import { SimulationTerrain } from '@skelly/engine/internal/core/simulationTerrain.ts';
import { RenderWorld } from '@skelly/engine/internal/game/renderWorld.ts';
import { CHUNK, terrainSolid } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { sourceOf } from '../src/debug/driveSpike/terrainSource.ts';
import { fixtureTerrain } from './fixtures/terrain.ts';
import { registry, scale } from './snapshotTestSupport.ts';

it('collides with a column the render world generated but the simulation has not published, as real ground', () => {
  const terrain = fixtureTerrain({ scale, floor: 0 });
  const simulationWorld = new SimulationTerrain(terrain);
  const world = new RenderWorld();
  for (const chunk of terrain.generateColumn(5, 5)) {
    world.addChunk(chunk);
  }
  const source = sourceOf({ world, simulationWorld, registry, config: { scale } });
  const [x, z] = [5 * CHUNK + 1, 5 * CHUNK + 1];
  const bottom = scale.minCy * CHUNK;
  const top = (scale.maxCy + 1) * CHUNK - 1;

  expect(terrainSolid(simulationWorld, registry)(x, top, z)).toBe(true);
  expect(source.solid(x, bottom, z)).toBe(true);
  expect(source.solid(x, top, z)).toBe(false);
});

it('reads a column nothing has generated as solid, so the car never falls through', () => {
  const simulationWorld = new SimulationTerrain(fixtureTerrain({ scale, floor: 0 }));
  const source = sourceOf({ world: new RenderWorld(), simulationWorld, registry, config: { scale } });

  expect(source.solid(9 * CHUNK, scale.maxCy * CHUNK, 9 * CHUNK)).toBe(true);
});
