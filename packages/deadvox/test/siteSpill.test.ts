import { onOriginalFloor, placedSpills } from '@skelly/engine/internal/core/siteSpill.ts';
import { placedPieces } from '@skelly/engine/internal/core/templates.ts';
import { bundledModIdsFromUrl, selectBundledMods } from '@skelly/engine/packs';
import { configFromUrl } from '@skelly/engine/session';
import { createWorldSetup, toChunk } from '@skelly/engine/world';
import { ChunkMeshes } from '@skelly/presentation/render';
import { expect, it } from 'vitest';
import manifest from '../mods/skelly.deadvox.scenario.holdout.spill-look/pack/manifest.json' with { type: 'json' };
import { productModIntake } from '../src/product/mods.ts';
import { ragdollSweepViewer } from '../src/product/ragdoll.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';
import { quietMesherSource } from './fixtures/quietMesherSource.ts';

const query = new URLSearchParams({ 'start-mod': manifest.id });
const { content } = withReusedBuilds(() =>
  selectBundledMods(productModIntake, bundledModIdsFromUrl(query), [], {
    startMod: { form: 'id', id: manifest.id },
  }),
);
const config = configFromUrl(query, { debug: true }, content, ragdollSweepViewer);
const { registry } = content;
const { blockSize } = config.scale;
const setup = createWorldSetup(config, new ChunkMeshes(blockSize, registry), quietMesherSource());
const placements = setup.site!.authoredPlacements!;

it('a rotated lab can have no spill or spills at different benches, reproducible by seed', () => {
  const rolls = [1, 2, 4, 6, 11].map((seed) => placedSpills(seed, placements, blockSize));
  expect(rolls.some((row) => row.length === 0)).toBe(true);
  expect(new Set(rolls.flat().map((spill) => spill.pos.join(','))).size).toBeGreaterThan(1);
  expect(new Set(rolls.map((row) => row.map((spill) => spill.id).join('|'))).size).toBeGreaterThan(2);
  expect(placedSpills(config.seed, placements, blockSize)).toEqual(setup.siteSpills);
});

it('the look faces a pool on the original floor beside the damaged bench, only when published', () => {
  const { simulationWorld: world, spawn } = setup;
  const [x, y, z] = spawn.pos.map((value) => value / blockSize) as [number, number, number];
  const spill = setup.siteSpills.find(({ pos, radiusMetres }) => {
    const dx = pos[0] - x;
    const dz = pos[2] - z;
    const ahead = -Math.sin(spawn.yaw) * dx - Math.cos(spawn.yaw) * dz;
    const across = Math.cos(spawn.yaw) * dx - Math.sin(spawn.yaw) * dz;
    return pos[1] === y && ahead * blockSize > radiusMetres && Math.abs(across) * blockSize < radiusMetres;
  });
  expect(spill).toBeDefined();
  const pool = spill!;
  expect(pool.floor.length).toBeGreaterThan(1);
  expect(onOriginalFloor(pool, world, registry)).toBe(false);
  for (const {
    cell: [bx, , bz],
  } of pool.floor) {
    world.arrive(toChunk(bx), toChunk(bz));
  }
  expect(onOriginalFloor(pool, world, registry)).toBe(true);
  const bench = placements.flatMap(placedPieces).find((piece) => {
    if (!piece.spill) {
      return false;
    }
    const [bx, , bz] = piece.pos;
    return (
      Math.hypot(
        Math.max(bx - pool.pos[0], 0, pool.pos[0] - bx - piece.size[0]),
        Math.max(bz - pool.pos[2], 0, pool.pos[2] - bz - piece.size[2]),
      ) *
        blockSize <=
      pool.radiusMetres + 1e-8
    );
  })!;
  const spawned = setup
    .site!.furnitureIn(toChunk(bench.pos[0]), toChunk(bench.pos[2]))
    .find(({ spec }) => spec.pos.join(',') === bench.pos.join(','));
  expect(spawned?.wear).toBe(pool.wear);
  const {
    cell: [bx, , bz],
  } = pool.floor[0]!;
  world.unload(toChunk(bx), toChunk(bz));
  expect(onOriginalFloor(pool, world, registry)).toBe(false);
  world.arrive(toChunk(bx), toChunk(bz));
  expect(onOriginalFloor(pool, world, registry)).toBe(true);
});
