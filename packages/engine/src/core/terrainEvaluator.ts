import { smoothstep } from './authoredTerrain.mjs';
import { createAuthoredGround, createAuthoredTerrain } from './authoredTerrainEvaluator.ts';
import { createBaselineCover } from './baselineCover.ts';
import type { Chunk } from './chunk.ts';
import { cityRowStart } from './cityPlan.ts';
import { CHUNK, toChunk, type Vec3 } from './coords.ts';
import { createCoverMix } from './coverMix.ts';
import { createForestTerrain } from './forestTerrainEvaluator.ts';
import { cityRowDepth } from './settlementPools.ts';
import { type Rect, rectDistance } from './site.ts';
import { type BlockBox, stampChunk } from './structure.ts';
import { footprint, stampPlacement } from './templates.ts';
import type { CitySurfaceData, TerrainPlacement, TerrainPlan } from './terrainPlan.ts';
import type { TreePlacement } from './vegetation.ts';
import { createWeatheringTerrain } from './weatheringTerrainEvaluator.ts';
import { generateChunk, generateColumn, type Surface, terrainHeight, terrainTop, worldGroundAt } from './worldgen.ts';

export function stampCityTerrain(
  chunk: Chunk,
  structures: readonly BlockBox[],
  placements: readonly TerrainPlacement[],
): void {
  stampChunk(chunk, structures);
  const y0 = chunk.cy * CHUNK;
  for (const placement of placements) {
    if (placement.origin[1] < y0 + CHUNK && placement.origin[1] + placement.template.size[1] > y0) {
      stampPlacement(chunk, placement);
    }
  }
}
/** Whether a column lies on a street's paving: the authored rects, else the grid's own streets and alleys. Shared
 * by the city surface's top and a lot way's road search (`packages/engine/src/core/lotApproach.ts`, `cityLotWays`). */
export function cityPaving(grid: CitySurfaceData['grid'], core: Rect, bounds: Rect): (x: number, z: number) => boolean {
  const alleys = Array.from(
    { length: grid.rows / 2 - 1 },
    (_, pair) => cityRowStart(grid, pair * 2) + 2 * cityRowDepth(grid),
  );
  return (x, z) => {
    if (rectDistance(bounds, x, z) !== 0) {
      return false;
    }
    if (grid.paving) {
      return grid.paving.some((rect) => rect.x0 <= x && x < rect.x1 && rect.z0 <= z && z < rect.z1);
    }
    const central = (0 <= x && x < grid.street) || (0 <= z && z < grid.street);
    const localZ = mod(z, grid.street + grid.blockZ);
    const alley = alleys.some((start) => localZ >= start && localZ < start + grid.street);
    const street = mod(x, grid.street + grid.blockX) < grid.street || localZ < grid.street || alley;
    return central || (rectDistance(core, x, z) === 0 && street);
  };
}

export function createCitySurface(plan: CitySurfaceData, paving: number): Surface {
  const { grid, bounds, core, floor } = plan;
  const isPaved = cityPaving(grid, core, bounds);
  return {
    height: (x, z, natural) => {
      const distance = rectDistance(bounds, x, z);
      if (distance === 0) {
        return floor;
      }
      if (grid.flatSurroundings) {
        return floor;
      }
      if (distance >= grid.blend) {
        return natural;
      }
      return Math.round(natural + smoothstep(1 - distance / grid.blend) * (floor - natural));
    },
    top: (x, z) => {
      if (isPaved(x, z)) {
        return paving;
      }
      return plan.ways?.find(({ rect }) => rect.x0 <= x && x < rect.x1 && rect.z0 <= z && z < rect.z1)?.block;
    },
  };
}
const mod = (n: number, m: number) => ((n % m) + m) % m;

export function createTerrainEvaluator(plan: TerrainPlan) {
  const { site } = plan;
  let evaluated: {
    surface?: Surface;
    stamp?: (chunk: Chunk) => void;
    treesInColumn?: (cx: number, cz: number) => readonly TreePlacement[];
  };
  // One ground serves the terrain and its cover, so the site's tracks are indexed once.
  let ground: ReturnType<typeof createAuthoredGround> | undefined;
  switch (site.kind) {
    case 'natural':
      evaluated = {};
      break;
    case 'city': {
      const byColumn = new Map<string, TerrainPlacement[]>();
      for (const placement of site.placements) {
        const [width, depth] = footprint(placement);
        for (let cz = toChunk(placement.origin[2]); cz <= toChunk(placement.origin[2] + depth - 1); cz++) {
          for (let cx = toChunk(placement.origin[0]); cx <= toChunk(placement.origin[0] + width - 1); cx++) {
            const key = `${cx},${cz}`;
            const rows = byColumn.get(key) ?? [];
            rows.push(placement);
            byColumn.set(key, rows);
          }
        }
      }
      evaluated = {
        surface: createCitySurface(site.data, site.paving),
        stamp: (chunk) => stampCityTerrain(chunk, site.structures, byColumn.get(`${chunk.cx},${chunk.cz}`) ?? []),
      };
      break;
    }
    case 'authored':
      ground = createAuthoredGround(site.ground);
      evaluated = createAuthoredTerrain({
        ...site.data,
        ground,
        placements: site.placements,
      });
      break;
    case 'forest-flat':
      evaluated = createForestTerrain(site.data);
      break;
    case 'weathering-pad':
      evaluated = createWeatheringTerrain(site.data);
      break;
    default:
      throw new Error(`Unknown terrain mechanism: ${String((site as { kind: unknown }).kind)}`);
  }
  const stamp = (chunk: Chunk): void => {
    evaluated.stamp?.(chunk);
    for (const stage of site.stamps ?? []) {
      switch (stage.kind) {
        case 'boxes':
          stampChunk(chunk, stage.boxes);
          break;
        case 'placements':
          for (const placement of stage.placements) {
            stampPlacement(chunk, placement);
          }
          break;
        default:
          throw new Error(`Unknown terrain stamp: ${String((stage as { kind: unknown }).kind)}`);
      }
    }
  };
  const terrain = { ...plan, ...evaluated, stamp };
  const { surface } = evaluated;
  const cover =
    site.kind === 'authored' && site.cover && ground ? createBaselineCover({ ...site.cover, ground }) : undefined;
  if (
    surface &&
    cover &&
    ground &&
    site.kind === 'authored' &&
    site.cover &&
    site.cover.surfaces.size + site.cover.mixSurfaces.size > 0
  ) {
    const { surfaces, mixSurfaces, vegetation } = site.cover;
    const {
      blockSize: s,
      layout: { bounds },
      seed,
    } = ground.data;
    const { onPlot } = ground;
    const mixed = Object.entries(vegetation.regionProfiles).flatMap(([id, profile]) => (profile.mix ? [id] : []));
    // One sampler serves both: the mosaic asks only whether a point is in its own mixed class.
    const surfaceClassAt = cover.classAmong(new Set([...surfaces.keys(), ...mixed]));
    const mix = createCoverMix({
      seed,
      vegetation,
      classAt: surfaceClassAt,
      blockOf: (name) => mixSurfaces.get(name)!,
    });
    surface.biome = (x, z) => {
      const xm = (x + 0.5) * s;
      const zm = (z + 0.5) * s;
      if (xm < bounds.x0 || xm >= bounds.x1 || zm < bounds.z0 || zm >= bounds.z1) {
        return;
      }
      const id = surfaceClassAt(xm, zm);
      if (id === undefined || onPlot(xm, zm)) {
        return;
      }
      return mix.has(id) ? mix.topAt(id, xm, zm) : surfaces.get(id);
    };
  }
  const height = (x: number, z: number) => {
    const natural = terrainHeight(plan.seed, plan.shape, plan.scale, x, z);
    return surface ? surface.height(x, z, natural) : natural;
  };
  return {
    densityAt: (x: number, z: number) => cover?.densityAt(x, z) ?? 0,
    plan,
    surface,
    scale: plan.scale,
    /** The trees the plan stands over a column, as it stamps them; none where the mechanism grows none. */
    treesInColumn: (cx: number, cz: number): readonly TreePlacement[] => evaluated.treesInColumn?.(cx, cz) ?? [],
    height,
    top: (x: number, z: number) => terrainTop(terrain, x, z, height(x, z)),
    water: (x: number, z: number) => surface?.water?.(x, z),
    groundAt: (xm: number, zm: number) => worldGroundAt({ ...plan, surface, xm, zm }),
    generateBaseChunk: (cell: Vec3) => generateChunk(terrain, cell),
    generateChunk: (cell: Vec3) => {
      const chunk = generateChunk(terrain, cell);
      stampChunk(chunk, plan.structures);
      stamp(chunk);
      return chunk;
    },
    generateColumn: (cx: number, cz: number) => generateColumn(terrain, cx, cz, plan.structures),
  };
}

export type TerrainEvaluator = ReturnType<typeof createTerrainEvaluator>;
