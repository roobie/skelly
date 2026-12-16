import { gameHours } from '@skelly/engine/internal/core/time.ts';
import { percentile } from '@skelly/engine/math';
import { actorRendererFromUrl } from '@skelly/engine/session';
import { BLOCK_SIZE } from '@skelly/engine/world';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type BenchRecord,
  DEFAULT_PLAN,
  DEFAULT_SHAMBLER_COUNTS,
  parsePlan,
  parseShamblerCounts,
  parseShamblerSeed,
  type RunResult,
  type ShamblerRunResult,
} from '../src/bench/plan.ts';
import {
  HEADERS,
  markdownReport,
  markdownTable,
  RAMP_COST_HEADERS,
  RENDER_COLUMN_NOTE,
  rampCostRows,
  rampCosts,
  resultRow,
  SHAMBLER_HEADERS,
  shamblerResultRow,
  shamblerSummary,
} from '../src/bench/report.ts';
import { benchRefusal, benchRunFromUrl, loadNextRun } from '../src/bench/run.ts';
import { shamblerRefusalText, shamblerRunFromUrl } from '../src/bench/shamblers.ts';
import { readPageUrl } from '../src/pageUrl.ts';
import { frameStats } from '../src/timingStats.ts';

/** A bench run read the way the bench page reads it, from its query and hash. */
const benchPage = (address: string) => {
  const url = new URL(address, 'https://example.test/');
  const page = readPageUrl(url.search, url.hash);
  if (page.refused !== undefined) {
    throw new Error(`the bench page refuses ${page.refused} in ${address}`);
  }
  return page;
};
afterEach(() => vi.unstubAllGlobals());
const VIEW_RADIUS_M = 80;
const worldRun = (address: string) => benchRunFromUrl(benchPage(address).hash, VIEW_RADIUS_M);
const shamblerRun = (address: string) => shamblerRunFromUrl(benchPage(address).hash);

describe('bench stats', () => {
  it('takes nearest-rank percentiles', () => {
    const samples = [5, 1, 4, 2, 3];
    expect(percentile(samples, 0.5)).toBe(3);
    expect(percentile(samples, 0.95)).toBe(5);
    expect(percentile([], 0.5)).toBeNaN();
  });

  it('summarises frame times', () => {
    const stats = frameStats([10, 10, 20, 40]);
    expect(stats.fpsMean).toBeCloseTo(1000 / 20);
    expect(stats.msMax).toBe(40);
    expect(stats.slowFraction).toBe(0.5);
  });
});

describe('bench plan', () => {
  it('defaults and validates shambler benchmark counts and seed', () => {
    const defaults = shamblerRun('?bench=shamblers')!;
    expect(defaults).toMatchObject({
      counts: [...DEFAULT_SHAMBLER_COUNTS],
      index: 0,
      actors: actorRendererFromUrl(undefined),
      post: false,
    });
    expect(Number.isInteger(defaults.seed)).toBe(true);
    expect(shamblerRun(`?bench=shamblers#{seed:${defaults.seed}}`)).toEqual(defaults);
    // The count cap: every count up to the largest accepted one parses, and one more is refused.
    let low = Math.max(...DEFAULT_SHAMBLER_COUNTS);
    let high = Number.MAX_SAFE_INTEGER;
    expect(parseShamblerCounts([low])).toEqual([low]);
    expect(parseShamblerCounts([high])).toBeUndefined();
    while (high - low > 1) {
      const middle = Math.floor((low + high) / 2);
      if (parseShamblerCounts([middle])) {
        low = middle;
      } else {
        high = middle;
      }
    }
    const max = low;
    expect(parseShamblerCounts([1, max])).toEqual([1, max]);
    expect(parseShamblerCounts([max + 1])).toBeUndefined();
    expect(shamblerRun(`?bench=shamblers#{shamblers:[${max + 1}]}`)).toBeUndefined();
    expect(shamblerRun('?bench=shamblers#{seed:77,actors:detailed,shamblers:[10,25],i:1}')).toEqual({
      counts: [10, 25],
      index: 1,
      seed: 77,
      actors: 'detailed',
      post: false,
    });
    expect(parseShamblerSeed('-2147483648')).toBe(-2_147_483_648);
    expect(parseShamblerSeed('2147483647')).toBe(2_147_483_647);
    for (const nonsense of ['', '1.5', '2147483648', '-2147483649', '0x10', 'nope']) {
      expect(parseShamblerSeed(nonsense), nonsense).toBeUndefined();
    }
    for (const nonsense of [[], [0], [-1], [1.5], [10, 10]]) {
      expect(parseShamblerCounts(nonsense), String(nonsense)).toBeUndefined();
    }
    expect(shamblerRun('?bench=shamblers#{shamblers:[10],i:1}')).toBeUndefined();
    expect(shamblerRun('?bench=shamblers#{seed:2147483648}')).toBeUndefined();
  });

  it('carries the detailed population through each full phase run', () => {
    expect(worldRun('?bench=1#{actors:detailed,shamblers:[7]}').shamblers).toBe(7);
    expect(worldRun('?bench=1').shamblers).toBe(0);
    expect(worldRun('?bench=1#{shamblers:[7,8]}').shamblers).toBeUndefined();
  });

  it('reloads the next run with its query and hash, bar the run index, and shows the report after the last', () => {
    const start = new URL(
      '?bench=1&start-mod=fixture.bench.start#{seed:7,post:true,plan:[1,64,0.25,64],shamblers:[7]}',
      'https://example.test/deadvox/',
    );
    const written: string[] = [];
    const navigation: string[] = [];
    vi.stubGlobal('location', {
      href: start.href,
      search: start.search,
      hash: start.hash,
      reload: () => navigation.push('reload'),
      replace: (url: string) => navigation.push(`replace ${url}`),
    });
    vi.stubGlobal('history', {
      state: null,
      replaceState: (_state: unknown, _title: string, url: string) => written.push(url),
    });
    const first = benchPage(start.href);
    const run = benchRunFromUrl(first.hash, VIEW_RADIUS_M);
    expect(run).toMatchObject({ seed: 7, post: true, shamblers: 7 });
    loadNextRun(run.index, run.plan.length);
    expect(navigation).toEqual(['reload']);
    expect(written).toHaveLength(1);
    const next = benchPage(written[0]!);
    expect([...next.query]).toEqual([...first.query]);
    expect(next.hash).toEqual({ ...first.hash, i: 1 });
    expect(benchRunFromUrl(next.hash, VIEW_RADIUS_M)).toEqual({ ...run, index: 1 });
    navigation.length = 0;
    loadNextRun(1, run.plan.length);
    expect(navigation).toEqual(['replace ?bench=report']);
    expect(written).toHaveLength(1);
  });

  it('reads a plan as block size and radius pairs and rejects nonsense', () => {
    expect(parsePlan(DEFAULT_PLAN.flatMap(({ blockSize, radiusM }) => [blockSize, radiusM]))).toEqual(DEFAULT_PLAN);
    expect(parsePlan([0.5, 96])).toEqual([{ blockSize: 0.5, radiusM: 96 }]);
    expect(parsePlan([0.3, 96])).toBeUndefined();
    expect(parsePlan([1, 9999])).toBeUndefined();
    expect(parsePlan([0.5, 96, 0.5])).toBeUndefined();
    expect(parsePlan([])).toBeUndefined();
  });

  it('measures slope cost as each config with slopes off then on, at the view radius alone unless a plan is written', () => {
    expect(worldRun('?bench=1#{rampCost:true}').plan).toEqual([
      { blockSize: BLOCK_SIZE, radiusM: VIEW_RADIUS_M, ramps: false },
      { blockSize: BLOCK_SIZE, radiusM: VIEW_RADIUS_M, ramps: true },
    ]);
    expect(worldRun('?bench=1#{plan:[1,64,0.5,96],rampCost:true}').plan).toEqual([
      { blockSize: 1, radiusM: 64, ramps: false },
      { blockSize: 1, radiusM: 64, ramps: true },
      { blockSize: 0.5, radiusM: 96, ramps: false },
      { blockSize: 0.5, radiusM: 96, ramps: true },
    ]);
    expect(worldRun('?bench=1').plan.every((config) => config.ramps === undefined)).toBe(true);
  });

  it('runs each plan entry at each render scale back to back, and leaves the content scale without the key', () => {
    const run = worldRun('?bench=1#{post:true,plan:[1,64,0.5,96],renderScale:[1,0.5]}');
    expect(run.plan).toEqual([
      { blockSize: 1, radiusM: 64, renderScale: 1 },
      { blockSize: 1, radiusM: 64, renderScale: 0.5 },
      { blockSize: 0.5, radiusM: 96, renderScale: 1 },
      { blockSize: 0.5, radiusM: 96, renderScale: 0.5 },
    ]);
    expect(worldRun('?bench=1#{post:true,plan:[1,64]}').plan).toEqual([{ blockSize: 1, radiusM: 64 }]);
  });

  describe('refusal', () => {
    const bounds = { min: 0.5, max: 1 };
    const refusal = (address: string) => benchRefusal(worldRun(address), bounds);

    it('accepts scales inside the content bounds with post, and none at all', () => {
      expect(refusal('?bench=1#{post:true,renderScale:[1,0.5]}')).toBeUndefined();
      expect(refusal('?bench=1')).toBeUndefined();
    });

    it('refuses a scale without post', () => {
      expect(refusal('?bench=1#{renderScale:[1]}')).toEqual({ reason: 'needs-post' });
    });

    it('refuses the first out-of-range scale wherever it stands in the list, never clamping it', () => {
      expect(refusal('?bench=1#{post:true,renderScale:[1,0.75,0.25]}')).toEqual({
        reason: 'out-of-range',
        scale: 0.25,
        ...bounds,
      });
      expect(refusal('?bench=1#{post:true,renderScale:[1.5]}')).toMatchObject({ reason: 'out-of-range', scale: 1.5 });
    });

    it.each(['[]', '[1,1]'])('refuses the list %s as malformed', (list) => {
      expect(refusal(`?bench=1#{post:true,renderScale:${list}}`)).toEqual({ reason: 'malformed' });
    });

    it('refuses the key in the shambler bench with a reason of its own, not the counts one', () => {
      const { hash } = benchPage('?bench=shamblers#{renderScale:[1]}');
      expect(shamblerRunFromUrl(hash)).toBeUndefined();
      expect(shamblerRefusalText(hash)).not.toBe(shamblerRefusalText({ shamblers: [0] }));
    });
  });
});

const ROW_START = /^\| 0\.5 m \| 96 m \|/;
const SHAMBLER_ROW_START = /^\| 25 \| – \| 12 \|/;

describe('bench report', () => {
  const frames = { frames: 10, fpsMean: 60, msMedian: 16.7, msP95: 17, msP99: 20, msMax: 25, slowFraction: 0.1 };
  const result: RunResult = {
    blockSize: 0.5,
    radiusM: 96,
    radiusChunks: 6,
    renderScale: 0.75,
    resolution: {
      buffer: { width: 1600, height: 900 },
      rendererRatio: 2,
      devicePixelRatio: 3,
      target: { width: 1200, height: 675 },
      changed: false,
    },
    ramps: false,
    load: { realSeconds: 4.2, timedOut: false },
    terrainTriangles: 400_000,
    memory: {
      chunks: 100,
      bytesStored: 40 * 65_536,
      uniform: 60,
      bytesFull: 100 * 65_536,
      bytesUniform: 40 * 65_536,
      bytesPalette: 1_048_576,
    },
    gen: { count: 1, median: 3, p95: 4 },
    meshMs: { count: 1, median: 2, p95: 5 },
    meshTriangles: { count: 1, median: 1234, p95: 2000 },
    look: { ...frames, work: { count: 10, median: 4, p95: 6 }, drawCalls: 300, triangles: 123_456 },
    jog: { ...frames, work: { count: 10, median: 5, p95: 7.5 }, holesMax: 0, holeFraction: 0 },
    sprint: { ...frames, work: { count: 10, median: 6, p95: 9 }, holesMax: 3, holeFraction: 0.2 },
    render: { count: 10, median: 3, p95: 4.5 },
    interrupted: false,
  };

  it('formats a row per run with one cell per header', () => {
    const row = resultRow(result);
    expect(row).toHaveLength(HEADERS.length);
    expect(row[7]).toBe('2.5 / 6.3 / 1.0');
    expect(row[11]).toBe('300 / 123');
    expect(row[13]).toBe('17.0 / 10% / 3');
    expect(row[14]).toBe('6.0 / 7.5 / 9.0');
    expect(row[15]).toBe('3.0 / 4.5');
  });

  it('shows the scale, the scene target and the buffer a run drew at, and marks a resize during timing', () => {
    const [scale, target, buffer] = resultRow(result).slice(2, 5);
    expect([scale, target, buffer]).toEqual(['0.75', '1200×675', '1600×900 / 2 / 3']);
    const { renderScale: _scale, ...unscaled } = result;
    const { target: _target, ...bufferOnly } = result.resolution;
    const plain: RunResult = { ...unscaled, resolution: bufferOnly };
    expect(resultRow(plain).slice(2, 4)).toEqual(['–', '–']);
    const resized: RunResult = { ...result, resolution: { ...result.resolution, changed: true } };
    const unchanged = resultRow(result)[4]!;
    const marked = resultRow(resized)[4]!;
    expect(marked.startsWith(unchanged)).toBe(true);
    expect(marked.length).toBeGreaterThan(unchanged.length);
  });

  it('warns that a slope cost pair is not comparable when stable runs were drawn at different resolutions', () => {
    const reportWith = (partner: RunResult) =>
      markdownReport({ startedAt: 'now', quick: false, site: 'testHouse', time: '12:00', runs: [result, partner] });
    const on: RunResult = { ...result, ramps: true };
    expect(reportWith(on)).not.toContain('not comparable');
    const resized: RunResult = {
      ...on,
      resolution: { ...on.resolution, buffer: { width: 800, height: 450 }, target: { width: 600, height: 337 } },
    };
    expect(reportWith(resized)).toContain('not comparable');
  });

  it('puts the render column note in the pasted report', () => {
    const report = markdownReport({ startedAt: 'now', quick: false, site: 'testHouse', time: '12:00', runs: [result] });
    expect(report).toContain(RENDER_COLUMN_NOTE);
  });

  it('formats one report cell per shambler header and a pasteable summary', () => {
    const shambler: ShamblerRunResult = {
      n: 25,
      seed: 12,
      actors: 'boxes',
      frame: { ...frames, msMedian: 16.5, msP95: 19, slowFraction: 0.2 },
      actorTick: { count: 300, median: 0.4, p95: 0.8 },
      actorSync: { count: 900, median: 2.3, p95: 4.1 },
      renderSubmit: { count: 900, median: 1.1, p95: 2.2 },
      draws: 12,
      triangles: 365_000,
      holesMax: 3,
      holeFraction: 0.1,
      interrupted: false,
    };
    expect(shamblerResultRow(shambler)).toHaveLength(SHAMBLER_HEADERS.length);
    expect(shamblerResultRow(shambler)).toEqual([
      '25',
      '–',
      '12',
      'boxes',
      '16.5 / 19.0 / 20%',
      '0.4 / 0.8',
      '–',
      '2.3 / 4.1',
      '1.1 / 2.2',
      '12 / 365',
      '3 / 10%',
      'no',
    ]);
    expect(shamblerSummary([shambler])).toContain('N=25 active/background=–/– seed=12 actors=boxes');
    const report = markdownReport({
      startedAt: 'now',
      quick: false,
      site: 'testHouse',
      time: '12:00',
      runs: [],
      shamblers: [shambler],
    });
    expect(report).toContain('Shambler summary: N=25 active/background=–/– seed=12 actors=boxes');
    expect(report.split('\n')[2]).toMatch(SHAMBLER_ROW_START);
  });

  it('includes the light workload and content-owned values in a full-scene report', () => {
    const record: BenchRecord = {
      startedAt: 'fixture',
      quick: false,
      site: 'testHouse',
      time: '12:00',
      runs: [],
      lightWorkload: {
        active: 1,
        carried: 1,
        dropped: 0,
        pointLightSlots: 1,
        shamblers: 1,
        actors: 'detailed',
        settings: {
          fixture: {
            color: '#ffffff',
            emissive: 1,
            intensity: 1,
            radius: 1,
            seenFrom: 1,
            burnTimeGameHours: gameHours(1),
          },
        },
      },
    };
    expect(markdownReport(record)).toContain('Light workload:');
  });

  it('says what time of day it ran at', () => {
    const env = { userAgent: 'test', cores: 8, gpu: 'test', canvas: '1×1', pixelRatio: 1 };
    const report = markdownReport({
      startedAt: 'now',
      quick: false,
      site: 'testHouse',
      env,
      runs: [result],
      time: '23:30',
    });
    expect(report).toContain('- Time: 23:30');
  });

  it('renders a Markdown table', () => {
    const table = markdownTable({
      startedAt: 'now',
      quick: false,
      site: 'testHouse',
      time: '12:00',
      runs: [result],
    }).split('\n');
    expect(table).toHaveLength(3);
    expect(table[2]).toMatch(ROW_START);
  });

  it('compares slopes off and on only between runs of one block size and radius', () => {
    const on: RunResult = { ...result, ramps: true };
    const wider: RunResult = { ...on, radiusM: 128 };
    expect(rampCosts([result, on])).toEqual([{ off: result, on }]);
    expect(rampCosts([result, wider])).toEqual([]);
    expect(rampCosts([result])).toEqual([]);
    expect(rampCosts([on])).toEqual([]);
    expect(rampCosts([wider, on, result])).toEqual([{ off: result, on }]);
  });

  it('pairs slopes off and on at the same render scale when the scales interleave', () => {
    const off = (renderScale: number): RunResult => ({ ...result, renderScale });
    const on = (renderScale: number): RunResult => ({ ...off(renderScale), ramps: true });
    const runs = [off(1), off(0.5), on(1), on(0.5)];
    expect(rampCosts(runs)).toEqual([
      { off: off(1), on: on(1) },
      { off: off(0.5), on: on(0.5) },
    ]);
    expect(rampCosts([off(1), on(0.5)])).toEqual([]);
  });

  it('shows what slopes cost as a share for counts and times and in points for the share of slow frames', () => {
    const on: RunResult = {
      ...result,
      ramps: true,
      terrainTriangles: 500_000,
      jog: { ...result.jog, slowFraction: 0.125 },
    };
    const rows = rampCostRows({ off: result, on });
    for (const row of rows) {
      expect(row).toHaveLength(RAMP_COST_HEADERS.length);
    }
    const measured = rows.map(([, ...cells]) => cells);
    expect(measured).toContainEqual(['400', '500', '+25.0%']);
    expect(measured).toContainEqual(['10.0%', '12.5%', '+2.5 points']);
  });

  it('adds the slope cost to the copied Markdown only when a config ran both ways', () => {
    const record = { startedAt: 'now', quick: false, site: 'testHouse', time: '12:00' };
    const cost = `| ${RAMP_COST_HEADERS.join(' | ')} |`;
    expect(markdownReport({ ...record, runs: [result, { ...result, ramps: true }] })).toContain(cost);
    expect(markdownReport({ ...record, runs: [result, result] })).not.toContain(cost);
  });
});
