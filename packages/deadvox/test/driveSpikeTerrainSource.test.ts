import { SimulationTerrain } from '@skelly/engine/internal/core/simulationTerrain.ts';
import { RenderWorld } from '@skelly/engine/internal/game/renderWorld.ts';
import { CHUNK, sitePalette, terrainSolid } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { generatedAhead, sourceOf } from '../src/debug/driveSpike/terrainSource.ts';
import { solidAt } from '../src/debug/driveSpike/terrainSurfaces.ts';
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

it('looks ahead only as far as the ground is generated along the heading, and no further than asked', () => {
  const world = new RenderWorld();
  for (const cz of [0, 1]) {
    for (const chunk of terrain.generateColumn(0, cz)) {
      world.addChunk(chunk);
    }
  }
  const columnMetres = CHUNK * scale.blockSize;
  const at = { x: columnMetres / 2, y: scale.blockSize, z: columnMetres / 2 };
  const ahead = (heading: { x: number; z: number }, limit: number) =>
    generatedAhead({ world, config: { scale } }, at, heading, limit);

  expect(Math.abs(ahead({ x: 0, z: 1 }, columnMetres * 8) - columnMetres * 1.5)).toBeLessThan(columnMetres / 2);
  expect(Math.abs(ahead({ x: 1, z: 0 }, columnMetres * 8) - columnMetres * 0.5)).toBeLessThan(columnMetres / 2);
  expect(ahead({ x: 0, z: 1 }, columnMetres)).toBe(columnMetres);
});

it('reads rows outside the world as open, generated or not', () => {
  const source = sourceOf({ world: new RenderWorld(), registry, config: { scale } });

  expect(solidAt(source, 0, top + 1, 0)).toBe(false);
  expect(solidAt(source, 0, bottom - 1, 0)).toBe(false);
});
