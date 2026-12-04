import { blockColors } from '@skelly/engine/content';
import type { Vec3 } from '@skelly/engine/internal/core/coords.ts';
import { buildMesh } from '@skelly/engine/internal/core/mesher.ts';
import {
  blockRamps,
  extractPadded,
  neighbourhoodOf,
  RAMP_BOX,
  rampReadFrom,
} from '@skelly/engine/internal/core/meshInput.ts';
import { rampField } from '@skelly/engine/internal/core/rampSurface.ts';
import type { StartDef } from '@skelly/engine/internal/core/schema/starts.ts';
import { gameTimeOfDay } from '@skelly/engine/internal/core/time.ts';
import { bundledModIdsFromUrl, type StartupContent, selectBundledMods, startModFromUrl } from '@skelly/engine/packs';
import { type GameConfig, requireStart } from '@skelly/engine/session';
import { createWorldSetup, siteGenerationOf, toChunk, World } from '@skelly/engine/world';
import { ChunkMeshes } from '@skelly/presentation/render';
import { describe, expect, it } from 'vitest';
import { type BenchRecord, DEFAULT_PLAN, loadRecord, saveRecord } from '../src/bench/plan.ts';
import { markdownReport } from '../src/bench/report.ts';
import {
  BENCH_WORKLOADS,
  benchGameConfig,
  benchHref,
  benchRunFromUrl,
  benchSiteLabel,
  benchStartConfig,
  forestWorkload,
  nextRunHash,
  rampCostHref,
  timeOfDayText,
} from '../src/bench/run.ts';
import { readPageUrl } from '../src/pageUrl.ts';
import { productModIntake } from '../src/product/mods.ts';
import { quietMesherSource } from './fixtures/quietMesherSource.ts';
import { configFromUrl, content } from './fixtures/startupContent.ts';

const FOREST_START: StartDef = {
  id: 'fixture_bench_forest_start',
  site: 'forest',
  seed: 31,
  storeys: 2,
  density: 0.25,
  startTimeGameTimeOfDay: gameTimeOfDay(23.5 * 3600),
  kit: [],
  wounds: [],
  skills: {},
  recipes: [],
  abilities: [],
  pools: [],
};

const VIEW_RADIUS_M = 80;

/** Content as a `start-mod` link that supplies `start` admits it. */
const startedAt = (start: StartDef): StartupContent => ({
  ...content,
  startModStart: start.id,
  registry: { ...content.registry, starts: new Map([...content.registry.starts, [start.id, start]]) },
});

/** The chunk columns within `reach` of `centre`. */
const columnsAround = ([cx, cz]: readonly [number, number], reach: number): [number, number][] => {
  const steps = Array.from({ length: 2 * reach + 1 }, (_, step) => step - reach);
  return steps.flatMap((dz) => steps.map((dx): [number, number] => [cx + dx, cz + dz]));
};

/** Mesh indices of the chunks next to `config`'s start that hold a slope, meshed without slopes and with them. */
const groundIndicesNearStart = (config: GameConfig, registry: StartupContent['registry']) => {
  const { blockSize, minCy, maxCy } = config.scale;
  const setup = createWorldSetup(config, new ChunkMeshes(blockSize, registry), quietMesherSource());
  const start = [
    toChunk(Math.floor(setup.spawn.pos[0] / blockSize)),
    toChunk(Math.floor(setup.spawn.pos[2] / blockSize)),
  ] as const;
  const world = new World();
  for (const column of columnsAround(start, 2)) {
    for (const chunk of setup.canonicalTerrain.terrain.generateColumn(...column)) {
      world.addChunk(chunk);
    }
  }
  const levels = Array.from({ length: maxCy - minCy + 1 }, (_, level) => minCy + level);
  const drawn = { off: 0, on: 0 };
  for (const at of columnsAround(start, 1).flatMap(([cx, cz]) => levels.map((cy): Vec3 => [cx, cy, cz]))) {
    const ramps = world.meshChunk(...at)
      ? rampField(rampReadFrom(neighbourhoodOf(world, at), blockRamps(registry)), RAMP_BOX)
      : undefined;
    if (ramps && ramps.cells.length > 0) {
      const padded = extractPadded(world, at);
      drawn.off += buildMesh(padded, blockColors(registry)).indices.length;
      drawn.on += buildMesh(padded, blockColors(registry), { ramps }).indices.length;
    }
  }
  return drawn;
};

describe('forest benchmark workload identity', () => {
  it('builds every run of a plan at the start mod row, with the seed and post from the hash', () => {
    const started = startedAt(FOREST_START);
    const hash = { seed: 7, post: true, plan: [0.5, 64, 1, 96] };
    const run = benchRunFromUrl(hash, VIEW_RADIUS_M);
    const next = benchRunFromUrl(nextRunHash(hash, run.index, run.plan.length)!, VIEW_RADIUS_M);
    expect(next).toMatchObject({ index: 1, post: true, seed: 7 });
    for (const each of [run, next]) {
      expect(benchGameConfig(each, started)).toMatchObject({
        startId: FOREST_START.id,
        site: FOREST_START.site,
        storeys: FOREST_START.storeys,
        density: FOREST_START.density,
        start: FOREST_START.startTimeGameTimeOfDay,
        seed: 7,
      });
    }
    expect(benchGameConfig(next, started).scale.blockSize).toBe(1);
    expect(timeOfDayText(benchGameConfig(run, started).start)).toBe('23:30');
  });

  it('turns slopes off then on across a slope-cost pair whatever the start asks, and leaves other runs to the start', () => {
    for (const ramps of [true, false]) {
      const started = startedAt({ ...FOREST_START, ...(ramps ? { ramps } : {}) });
      const hash = { rampCost: true };
      const off = benchRunFromUrl(hash, VIEW_RADIUS_M);
      const on = benchRunFromUrl(nextRunHash(hash, off.index, off.plan.length)!, VIEW_RADIUS_M);
      expect([off, on].map((run) => benchGameConfig(run, started).ramps)).toEqual([false, true]);
      expect(benchGameConfig(benchRunFromUrl({}, VIEW_RADIUS_M), started).ramps).toBe(ramps);
    }
  });

  it('builds a link without a start mod at the product default start, as the game does', () => {
    const product = requireStart(content, content.defaultStart);
    const config = benchStartConfig(content, 1, 64);
    const played = configFromUrl(new URLSearchParams(), { seed: 1 });
    expect(config).toMatchObject({ startId: product.id, site: played.site, start: played.start });
    expect(config).toMatchObject({ storeys: played.storeys, density: played.density });
  });

  it.each(Object.keys(BENCH_WORKLOADS) as (keyof typeof BENCH_WORKLOADS)[])(
    'runs the %s benchmark link on its own workload',
    (name) => {
      const read = readPageUrl(benchHref(content, name), '');
      expect(read.refused).toBeUndefined();
      expect(read.query.get('bench')).toBe(BENCH_WORKLOADS[name].bench);
      const selection = selectBundledMods(productModIntake, bundledModIdsFromUrl(read.query), [], {
        startMod: startModFromUrl(read.query),
      });
      expect(selection.issues).toEqual([]);
      const config = benchStartConfig(selection.content, 1, 64);
      expect({ site: config.site, time: timeOfDayText(config.start) }).toEqual({
        site: BENCH_WORKLOADS[name].site,
        time: BENCH_WORKLOADS[name].startTimeGameTimeOfDay,
      });
    },
  );

  it('measures slope cost on the world workload, whose ground near the start draws more triangles with slopes on', () => {
    const link = new URL(rampCostHref(content), 'http://bench.test/');
    const read = readPageUrl(link.search, link.hash);
    expect(read.refused).toBeUndefined();
    const selection = selectBundledMods(productModIntake, bundledModIdsFromUrl(read.query), [], {
      startMod: startModFromUrl(read.query),
    });
    expect(selection.issues).toEqual([]);
    const runs = benchRunFromUrl(read.hash, VIEW_RADIUS_M).plan.map((_, index) =>
      benchGameConfig(benchRunFromUrl({ ...read.hash, i: index }, VIEW_RADIUS_M), selection.content),
    );
    expect(runs.map((each) => each.site)).toEqual(runs.map(() => BENCH_WORKLOADS.world.site));
    expect(runs.map((each) => each.ramps)).toEqual([false, true]);
    const drawn = groundIndicesNearStart(runs[0]!, selection.content.registry);
    expect(drawn.on).toBeGreaterThan(drawn.off);
  });

  it('refuses a stored record of an unknown shape instead of resuming it', () => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: { getItem: () => JSON.stringify({ runs: 'old', startedAt: 3 }), setItem: () => undefined },
    });
    try {
      expect(loadRecord()).toBeUndefined();
    } finally {
      if (previous) {
        Object.defineProperty(globalThis, 'localStorage', previous);
      } else {
        Reflect.deleteProperty(globalThis, 'localStorage');
      }
    }
  });

  it('retains the seeded forest workload, with camera routes inside its extent at every plan radius, in both result export formats', () => {
    const run = benchRunFromUrl({ post: true }, VIEW_RADIUS_M);
    const config = benchGameConfig(run, startedAt({ ...FOREST_START, density: null }));
    const record: BenchRecord = {
      startedAt: 'first-look',
      quick: false,
      site: benchSiteLabel(config),
      time: timeOfDayText(config.start),
      forest: forestWorkload(content.registry, 1, config.density),
      runs: [],
    };
    const json = JSON.parse(JSON.stringify(record)) as BenchRecord;
    const { vegetation } = siteGenerationOf(content.registry);
    expect(json.forest).toMatchObject({
      seed: 1,
      density: null,
      densityField: vegetation.forestDensityField,
      extentMetres: 2 * vegetation.forestHalfExtentMetres,
      cellMetres: vegetation.treeCellMetres,
      foliage: 'passable-opaque',
      shapeMix: vegetation.forestTreeMix,
    });
    const route = json.forest!.routes;
    const distance = route.jogSeconds * route.jogMetresPerSecond + route.sprintSeconds * route.sprintMetresPerSecond;
    const radius = Math.max(...DEFAULT_PLAN.map(({ radiusM }) => radiusM));
    expect(distance + radius).toBeLessThan(json.forest!.extentMetres / 2);
    expect(markdownReport(json)).toContain(JSON.stringify(json.forest));
    // Production save/load between pages must preserve exactly the JSON export's workload.
    const previous = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
    let stored = '';
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: () => stored || null,
        setItem: (_key: string, value: string) => {
          stored = value;
        },
      },
    });
    try {
      expect(saveRecord(record)).toBe(true);
      expect(loadRecord()).toEqual(json);
    } finally {
      if (previous) {
        Object.defineProperty(globalThis, 'localStorage', previous);
      } else {
        Reflect.deleteProperty(globalThis, 'localStorage');
      }
    }
  });
});
