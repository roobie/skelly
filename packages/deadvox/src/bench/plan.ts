// Which configurations the benchmark runs, and where results are kept between the
// page reloads that separate runs (each run starts from a fresh page and GPU state).

import type { ItemDef } from '@skelly/engine/content';
import type { ActorRenderMode } from '@skelly/engine/session';
import type { StorageStats } from '@skelly/engine/sim';
import type { FrameStats, SampleStats } from './stats.ts';

export interface BenchConfig {
  blockSize: number;
  radiusM: number;
  /** The run's ground slopes, forced off or on; absent leaves them as the run's start asks. */
  ramps?: boolean;
}

/**
 * Each config twice, slopes off and then on, back to back: the pair shares its world, route and phases, so the
 * difference between its two runs is what slopes cost. The hash `rampCost` asks for it.
 */
export const rampCostPlan = (plan: readonly BenchConfig[]): BenchConfig[] =>
  plan.flatMap((config) => [
    { ...config, ramps: false },
    { ...config, ramps: true },
  ]);

/** The game's 0.5 m blocks at each view distance on offer. Compare sizes with `#{plan:[1,96,0.5,96]}`. */
export const DEFAULT_PLAN: readonly BenchConfig[] = [64, 96, 128].map((radiusM) => ({ blockSize: 0.5, radiusM }));

export const ACTIVE_SHAMBLER_TARGET = 60;
export const BACKGROUND_SHAMBLER_BENCH_RING_METRES = [80, 90] as const;
export const DEFAULT_SHAMBLER_COUNTS = [ACTIVE_SHAMBLER_TARGET, ACTIVE_SHAMBLER_TARGET + 300] as const;
const MAX_SHAMBLER_COUNT = 500;

/** Unique shambler counts, one per run; undefined if any is not a whole number from 1 to the cap. */
export const parseShamblerCounts = (counts: readonly number[]): number[] | undefined =>
  counts.length > 0 &&
  counts.every((n) => Number.isSafeInteger(n) && n > 0 && n <= MAX_SHAMBLER_COUNT) &&
  new Set(counts).size === counts.length
    ? [...counts]
    : undefined;

const SHAMBLER_SEED_PATTERN = /^-?\d+$/;
export const parseShamblerSeed = (text: string): number | undefined => {
  if (!SHAMBLER_SEED_PATTERN.test(text)) {
    return undefined;
  }
  const seed = Number(text);
  return Number.isInteger(seed) && seed >= -2_147_483_648 && seed <= 2_147_483_647 ? seed : undefined;
};

/**
 * Reads a plan written as block size and radius pairs, as in `[1,64,0.5,96]`; returns undefined if anything is
 * malformed. The hash holds no nested arrays, so the pairs are flat.
 */
export const parsePlan = (pairs: readonly number[]): BenchConfig[] | undefined => {
  const plan = Array.from({ length: Math.ceil(pairs.length / 2) }, (_, entry) => ({
    blockSize: pairs[2 * entry]!,
    radiusM: pairs[2 * entry + 1] ?? Number.NaN,
  }));
  const valid = plan.every(
    ({ blockSize, radiusM }) => [1, 0.5, 0.25].includes(blockSize) && radiusM >= 16 && radiusM <= 512,
  );
  return valid && plan.length > 0 ? plan : undefined;
};

/** CPU milliseconds per frame spent streaming, simulating and submitting the render (not GPU time). */
interface WorkStats {
  work: SampleStats;
}

export interface MovingStats extends FrameStats, WorkStats {
  /** Most columns near the player still unmeshed in any frame. */
  holesMax: number;
  /** Fraction of frames with any unmeshed column near the player. */
  holeFraction: number;
}

export interface RunResult {
  blockSize: number;
  radiusM: number;
  radiusChunks: number;
  /** Whether the ground had its eased slopes. */
  ramps: boolean;
  load: { realSeconds: number; timedOut: boolean };
  /** Triangles in all the terrain held once the view radius had loaded, in and out of view. */
  terrainTriangles: number;
  memory: StorageStats;
  gen: SampleStats;
  meshMs: SampleStats;
  meshTriangles: SampleStats;
  look: FrameStats & WorkStats & { drawCalls: number; triangles: number };
  /**
   * Milliseconds for `renderer.render` until the GPU has drawn the frame (a one-pixel
   * read waits for it), while looking around: the CPU's submit and the GPU's drawing,
   * one after the other.
   */
  render: SampleStats;
  jog: MovingStats;
  sprint: MovingStats;
  /** The tab was hidden during the run, so its frame times are unreliable. */
  interrupted: boolean;
}

export interface Environment {
  userAgent: string;
  cores: number;
  /** GiB, rounded by the browser; Chromium only. */
  deviceMemory?: number;
  gpu: string;
  canvas: string;
  pixelRatio: number;
}

export interface ShamblerRunResult {
  n: number;
  active?: number;
  background?: number;
  seed: number;
  /** Which renderer drew the zombies. */
  actors: ActorRenderMode;
  frame: FrameStats;
  actorTick: SampleStats;
  backgroundTick?: SampleStats;
  renderSubmit: SampleStats;
  /** CPU ms in the actor renderer's own sync() (pose + matrix/texture writes for 'detailed'; ActorMeshes'
   * instance-matrix writes for 'boxes'). */
  actorSync: SampleStats;
  /** Scene-pass renderer.info.render.calls/.triangles from one measured frame — the population is fixed
   * for the whole run, so any one measured frame is representative. Post runs sample before the later
   * full-screen passes reset the renderer counters. */
  draws: number;
  triangles: number;
  holesMax: number;
  holeFraction: number;
  interrupted: boolean;
}

export interface BenchRecord {
  startedAt: string;
  quick: boolean;
  /** What stood around spawn. */
  site: string;
  /** The exact first-look tree workload, retained in the exported JSON. */
  forest?: {
    seed: number;
    density: number | null;
    densityField: { wavelengthMetres: number; seedSalt: number; floor: number; gain: number; ceiling: number } | null;
    extentMetres: number;
    cellMetres: number;
    shapeMix: readonly string[];
    foliage: 'passable-opaque';
    routes: {
      heading: readonly [number, number];
      lookSeconds: number;
      jogSeconds: number;
      jogMetresPerSecond: number;
      sprintSeconds: number;
      sprintMetresPerSecond: number;
    };
  };
  /** Time of day as "HH:MM", from the run's start. */
  time: string;
  post?: boolean;
  /** Made-light and detailed-shambler population that shared the full-phase scene. */
  lightWorkload?: {
    active: number;
    activeAfterSprint?: number;
    carried: number;
    dropped: number;
    pointLightSlots: number;
    shamblers: number;
    actors: ActorRenderMode;
    settings: Record<
      string,
      Pick<
        NonNullable<ItemDef['light']>,
        'color' | 'emissive' | 'intensity' | 'radius' | 'seenFrom' | 'burnTimeGameHours'
      >
    >;
  };
  env?: Environment;
  runs: RunResult[];
  shamblers?: ShamblerRunResult[];
}

const KEY = 'skelly.bench.v3';

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;

// A record this code did not write would mix runs measured under other rules into one comparison.
const isRecord = (value: unknown): value is BenchRecord =>
  isObject(value) &&
  typeof value.startedAt === 'string' &&
  typeof value.quick === 'boolean' &&
  typeof value.site === 'string' &&
  typeof value.time === 'string' &&
  Array.isArray(value.runs) &&
  value.runs.every((run) => isObject(run) && isObject(run.render) && typeof run.ramps === 'boolean') &&
  (value.shamblers === undefined ||
    (Array.isArray(value.shamblers) &&
      value.shamblers.every(
        (run) =>
          isObject(run) &&
          typeof run.actors === 'string' &&
          isObject(run.actorSync) &&
          typeof run.draws === 'number' &&
          typeof run.triangles === 'number',
      )));

// Storage can be unavailable (private windows, blocked site data); callers show why.
export const loadRecord = (): BenchRecord | undefined => {
  try {
    const text = globalThis.localStorage.getItem(KEY);
    const parsed: unknown = text === null ? undefined : JSON.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

export const saveRecord = (record: BenchRecord): boolean => {
  try {
    globalThis.localStorage.setItem(KEY, JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
};
