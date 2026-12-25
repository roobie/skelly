import { SimulationTerrain } from '@skelly/engine/internal/core/simulationTerrain.ts';
import { RenderWorld } from '@skelly/engine/internal/game/renderWorld.ts';
import { CHUNK, sitePalette, solidAt, terrainSolid } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { sourceOf } from '../src/debug/driveSpike/terrainSource.ts';
import { fixtureTerrain } from './fixtures/terrain.ts';
import { registry, scale } from './snapshotTestSupport.ts';

const terrain = fixtureTerrain({ scale, floor: 0, blocks: sitePalette(registry).terrain });
const bottom = scale.minCy * CHUNK;
const top = (scale.maxCy + 1) * CHUNK - 1;

it('collides with a column the render world generated but the simulation has not published, as real ground', () => {
  const simulationWorld = new SimulationTerrain(terrain);
  const world = new RenderWorld();
  for (const chunk of terrain.generateColumn(5, 5)) {
    world.addChunk(chunk);
  }
  const source = sourceOf({ world, registry, config: { scale } });
  const [x, z] = [5 * CHUNK + 1, 5 * CHUNK + 1];

  expect(terrainSolid(simulationWorld, registry)(x, top, z)).toBe(true);
  expect(solidAt(source, x, bottom, z)).toBe(true);
  expect(solidAt(source, x, top, z)).toBe(false);
});

it('reads a column nothing has generated as solid, so the car never falls through', () => {
  const source = sourceOf({ world: new RenderWorld(), registry, config: { scale } });

  expect(solidAt(source, 9 * CHUNK, scale.maxCy * CHUNK, 9 * CHUNK)).toBe(true);
});

it('reads rows outside the world as open, generated or not', () => {
  const source = sourceOf({ world: new RenderWorld(), registry, config: { scale } });

  expect(solidAt(source, 0, top + 1, 0)).toBe(false);
  expect(solidAt(source, 0, bottom - 1, 0)).toBe(false);
});
