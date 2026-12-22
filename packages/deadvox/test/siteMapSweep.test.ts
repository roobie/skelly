import { startForSite } from '@skelly/engine/session';
import { buildRunSite } from '@skelly/engine/world';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { coverPercent, sampleCover } from '../src/siteMapCoverShare.ts';
import { compassPoint, destinations as mapDestinations } from '../src/siteMapInspect.ts';
import { drawnSite } from '../src/siteMapModel.ts';
import { type SweepRecord, siteRecord, sweepSeed, sweepSummary } from '../src/siteMapSweep.ts';
import { runSweep } from '../src/siteMapSweepRun.ts';
import { readSiteMapUrl } from '../src/siteMapUrl.ts';
import { fill, load, nearHuts, scenarioWith } from './fixtures/fillSite.ts';
import { makeConfig } from './fixtures/startupContent.ts';

type Destination = SweepRecord['destinations'][number];
type Row = SweepRecord['rows'][number];

const record = (
  seed: number,
  destinations: Destination[],
  rows: Row[] = [],
  drawn: Partial<Pick<SweepRecord, 'relief' | 'unjoined'>> = {},
): SweepRecord => ({
  seed,
  destinations,
  absent: [],
  rows,
  relief: drawn.relief ?? [],
  unjoined: drawn.unjoined ?? [],
});
/** A fill class's destination at a bearing and distance. */
const shop = (bearing: number, distance = 100): Destination => ({ group: 'land', pool: 'shops', distance, bearing });
const home = (bearing = 0, distance = 10): Destination => ({ group: 'home', pool: undefined, distance, bearing });
const row = (
  asked: number,
  placed: number,
  failed: Partial<Pick<Row, 'unclaimed' | 'undrawn' | 'crowded'>> = {},
): Row => ({
  ask: 'land',
  pool: 'shops',
  asked,
  placed,
  unclaimed: 0,
  undrawn: 0,
  crowded: 0,
  ...failed,
});
const key = (records: SweepRecord[], label: string) => sweepSummary(records).keys.find((one) => one.label === label)!;
const coverage = (records: SweepRecord[], label: string) =>
  Object.fromEntries(key(records, label).sectors.map(({ point, coverage: share }) => [point, share]));

describe('the sweep worker pool', () => {
  const workers: TestWorker[] = [];
  class TestWorker {
    onmessage?: (event: { data: { type: 'loaded' | 'ready' } | { type: 'seed'; record: SweepRecord } }) => void;
    seeds: number[] = [];
    constructor() {
      workers.push(this);
    }
    postMessage(message: { type: string; seed?: number }) {
      if (message.type === 'seed') {
        this.seeds.push(message.seed!);
      }
    }
    terminate = vi.fn();
  }
  const sweep = (from: number, to: number, known: SweepRecord[] = []) =>
    runSweep(readSiteMapUrl(new URLSearchParams()), { from, to }, vi.fn(), known);
  beforeEach(() => {
    workers.length = 0;
    vi.stubGlobal('navigator', { hardwareConcurrency: 16 });
    vi.stubGlobal('Worker', TestWorker);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('loads the next worker once the last one has its imports, while it still selects content', () => {
    const run = sweep(1, 2);
    expect(workers).toHaveLength(1);
    workers[0]!.onmessage!({ data: { type: 'loaded' } });
    expect(workers).toHaveLength(2);
    workers[0]!.onmessage!({ data: { type: 'ready' } });
    workers[1]!.onmessage!({ data: { type: 'ready' } });
    expect(workers.map(({ seeds }) => seeds)).toEqual([[1], [2]]);
    run.stop();
  });

  it('builds no seed the page has already read', () => {
    const run = sweep(1, 3, [record(2, [])]);
    workers[0]!.onmessage!({ data: { type: 'loaded' } });
    expect(workers).toHaveLength(2);
    workers[0]!.onmessage!({ data: { type: 'ready' } });
    workers[1]!.onmessage!({ data: { type: 'ready' } });
    expect(workers.flatMap(({ seeds }) => seeds)).toEqual([1, 3]);
    run.stop();
  });

  it('is done at once, with no worker, when the page has read every seed', () => {
    const report = vi.fn();
    runSweep(readSiteMapUrl(new URLSearchParams()), { from: 2, to: 2 }, report, [record(2, [])]);
    expect(workers).toHaveLength(0);
    expect(report).toHaveBeenCalledWith(expect.objectContaining({ state: 'done', total: 1 }));
  });

  it('terminates every worker on stop and reports nothing after', () => {
    const report = vi.fn();
    const run = runSweep(readSiteMapUrl(new URLSearchParams()), { from: 1, to: 4 }, report);
    workers[0]!.onmessage!({ data: { type: 'loaded' } });
    run.stop();
    expect(workers.map(({ terminate }) => terminate.mock.calls.length)).toEqual([1, 1]);
    const reports = report.mock.calls.length;
    workers[0]!.onmessage!({ data: { type: 'seed', record: record(1, []) } });
    workers[1]!.onmessage!({ data: { type: 'loaded' } });
    expect(workers).toHaveLength(2);
    expect(report).toHaveBeenCalledTimes(reports);
  });
});

describe('the seed sweep summary', () => {
  it('measures each compound building under its parent without counting another ask or refusal', () => {
    const yard = (id: string) => ({
      kind: 'compound',
      id,
      cellMetres: 40,
      size: [20, 20],
      children: [
        { id: 'wall', template: 'fixture_hut', at: [0, 0], rotation: 0, part: 'perimeter' },
        { id: 'hut', pool: 'huts', at: [5, 5], rotation: 0 },
        { id: 'hut_2', template: 'fixture_hut', at: [14, 14], rotation: 0 },
      ],
    });
    const scenario = scenarioWith([yard('yard'), yard('yard_2')]);
    const content = load(scenario);
    expect(content.issues).toEqual([]);
    const seed = 11;
    const config = {
      ...makeConfig(seed, 64),
      content,
      site: scenario.id,
      startId: startForSite(content, scenario.id, true).id,
    };
    const site = {
      content,
      config,
      start: undefined,
      ...drawnSite(buildRunSite(config, content.registry), content.registry),
    };
    const list = mapDestinations(site);
    const swept = sweepSeed(seed, () => site);
    const refused = { ...record(1, []), refused: { ask: 'yard' } };
    const { keys } = sweepSummary([swept, refused]);
    const [all, ...places] = keys;
    expect(all).toMatchObject({ asked: 3, placed: 3, distances: { count: 5 } });
    expect(places).toHaveLength(7);
    expect(new Set(places.map(({ label }) => label)).size).toBe(places.length);
    for (const group of ['yard', 'yard_2']) {
      const buildings = list.filter((one) => one.group === group);
      expect(buildings).toHaveLength(2);
      const index = places.findIndex(({ label }) => label === group);
      const parent = places[index]!;
      const distances = buildings.map(({ fromStart }) => fromStart!.distance);
      expect(parent).toMatchObject({
        asked: 1,
        placed: 1,
        distances: { count: 2, min: Math.min(...distances), max: Math.max(...distances) },
      });
      expect(parent.outliers).toEqual(group === 'yard' ? [{ seed: 1, reason: 'refused' }] : []);
      buildings.forEach(({ ask, fromStart }, i) => {
        const child = places[index + 1 + i]!;
        expect(child).toMatchObject({
          kind: 'place',
          label: ask,
          asked: 1,
          placed: 1,
          refusedSeeds: 0,
          outliers: [],
          distances: { count: 1, median: fromStart!.distance },
        });
        expect(child.sectors.filter(({ coverage: share }) => share > 0).map(({ point }) => point)).toEqual([
          compassPoint(fromStart!.bearing),
        ]);
      });
    }
  });

  it('distinguishes a single hit or miss from no hits or no misses in a large sample', () => {
    const total = 25_000;
    expect.soft(coverPercent(1, total)).not.toBe(coverPercent(0, total));
    expect.soft(coverPercent(total - 1, total)).not.toBe(coverPercent(total, total));
  });

  it('estimates baseline area across the whole layout and reports only successful seeds in seed order', () => {
    const cover = sampleCover({
      bounds: { x0: -15, x1: 15, z0: 2, z1: 5 },
      profiles: ['wood', 'dry', undefined],
      classAt: (x, z) => {
        if (x <= -15 || x >= 15 || z <= 2 || z >= 5) {
          throw new Error('Sample outside layout');
        }
        return x < 0 ? 'wood' : undefined;
      },
    });
    const complete = (seed: number) => ({ ...record(seed, []), cover });
    const summary = sweepSummary([
      complete(4),
      { ...complete(3), refused: { ask: 'home' } },
      { ...complete(1), error: 'failed' },
      complete(2),
    ]);
    expect(summary.cover.map(({ seed }) => seed)).toEqual([2, 4]);
    expect(summary.cover[0]!.counts.map(({ profile, count }) => [profile, count / cover.total])).toEqual([
      ['wood', 0.5],
      ['dry', 0],
      [undefined, 0.5],
    ]);
  });

  it('rates a value class by the asks of every row drawing from it, summed over the built seeds', () => {
    // A mix row and the rest row draw from one pool; cells no row claimed are no asks, so only the rows count.
    const shops = key(
      [
        record(1, [shop(0), shop(90)], [row(2, 2), row(3, 1, { crowded: 2 })]),
        record(2, [shop(0)], [row(2, 1, { crowded: 1 }), row(3, 3)]),
      ],
      'land · shops',
    );
    expect([shops.asked, shops.placed, shops.crowdedCells, shops.crowdedSeeds]).toEqual([10, 7, 3, 2]);
  });

  it('covers a sector by the share of seeds with one there, and splits sectors at the card compass points', () => {
    // Seed 1 has three shops north; 22.4° is still north and 22.5° is north-east, as the card names them.
    const records = [record(1, [shop(0), shop(10), shop(22.4)]), record(2, [shop(22.5)])];
    expect(coverage(records, 'land · shops')).toMatchObject({ N: 0.5, NE: 0.5, E: 0 });
    expect(key(records, 'land · shops').sectors[0]!.meanPerSeed).toBe(1.5);
  });

  it("flags a seed whose nearest destination of a key lies outside the sweep's fences, near or far", () => {
    const nearest = [100, 110, 120, 130, 140, 900, 5];
    const records = nearest.map((distance, index) => record(index + 1, [shop(0, distance), shop(0, 2000)]));
    expect(
      key(records, 'land · shops')
        .outliers.filter(({ reason }) => reason === 'near' || reason === 'far')
        .map(({ seed, reason }) => [seed, reason]),
    ).toEqual([
      [6, 'far'],
      [7, 'near'],
    ]);
    // Below four seeds quartiles mean nothing, so no seed is near or far.
    expect(key(records.slice(4), 'land · shops').outliers.filter(({ reason }) => reason !== 'gap')).toEqual([]);
  });

  it('flags a gap only in a sector most seeds fill', () => {
    // East holds a shop on three seeds of four; west on one, so lacking west is no gap.
    const records = [
      record(1, [shop(90), shop(270)]),
      record(2, [shop(90)]),
      record(3, [shop(90)]),
      record(4, [shop(180)]),
    ];
    expect(
      key(records, 'land · shops')
        .outliers.filter(({ reason }) => reason === 'gap')
        .map(({ seed, detail }) => [seed, detail]),
    ).toEqual([[4, 'E']]);
    // Below four seeds a share says nothing of what most seeds have.
    expect(key(records.slice(1), 'land · shops').outliers).toEqual([]);
  });

  it('counts refused and errored seeds apart, keeping them out of the rates and sectors', () => {
    const records: SweepRecord[] = [
      record(1, [home(0)]),
      { seed: 2, refused: { ask: 'home' }, destinations: [], absent: [], rows: [], relief: [], unjoined: [] },
      { seed: 3, error: 'no such start', destinations: [], absent: [], rows: [], relief: [], unjoined: [] },
    ];
    const summary = sweepSummary(records);
    expect([summary.seeds, summary.built, summary.refused, summary.errored]).toEqual([3, 1, [2], [3]]);
    const homeKey = key(records, 'home');
    expect([homeKey.asked, homeKey.placed, homeKey.refusedSeeds, coverage(records, 'home').N]).toEqual([1, 1, 1, 1]);
    expect(homeKey.outliers).toEqual([{ seed: 2, reason: 'refused' }]);
    expect(summary.keys[0]!.outliers).toEqual([{ seed: 3, reason: 'error', detail: 'no such start' }]);
  });

  it('counts a seed that left a compound out as absent, not as one that failed to place it', () => {
    const yard: Destination = { group: 'yard', pool: undefined, distance: 100, bearing: 0 };
    const records: SweepRecord[] = [
      record(1, [yard]),
      record(2, [yard]),
      record(3, [yard]),
      record(4, [yard]),
      { ...record(5, []), absent: ['yard'] },
      { seed: 6, refused: { ask: 'yard' }, destinations: [], absent: [], rows: [], relief: [], unjoined: [] },
    ];
    const found = key(records, 'yard');
    expect([found.asked, found.placed, found.absentSeeds, found.refusedSeeds]).toEqual([4, 4, 1, 1]);
    // Neither a sector share nor an outlier reads the seed that never asked for it.
    expect(coverage(records, 'yard').N).toBe(1);
    expect(found.outliers).toEqual([{ seed: 6, reason: 'refused' }]);
    // A compound no seed drew still has its row.
    expect(key([{ ...record(1, []), absent: ['yard'] }], 'yard').absentSeeds).toBe(1);
  });

  it('flags on the every-row a built seed whose relief left a row short, naming the row', () => {
    const lake = { row: 'lake', asked: 1, drawn: 0 };
    const hills = { row: 'hills', asked: 5, drawn: 5 };
    const every = key(
      [record(1, [home()], [], { relief: [hills] }), record(2, [home()], [], { relief: [hills, lake] })],
      'All destinations',
    );
    const flagged = every.outliers.filter(({ reason }) => reason === 'relief');
    expect(flagged).toEqual([expect.objectContaining({ seed: 2, reason: 'relief' })]);
    // The row ids are this case's own; the words around them are the panel's.
    expect(flagged[0]!.detail).toContain(lake.row);
    expect(flagged[0]!.detail).not.toContain(hills.row);
  });

  it('flags on the every-row a built seed that left a fill cell off the network, naming the road and why', () => {
    const unjoined = { road: 'tracks', kind: 'fill' as const, target: 'land:3,4', reason: 'no route' };
    const records = [record(1, [home()]), record(2, [home()], [], { unjoined: [unjoined] })];
    const flagged = key(records, 'All destinations').outliers.filter(({ reason }) => reason === 'road');
    expect(flagged).toEqual([expect.objectContaining({ seed: 2, reason: 'road' })]);
    // The road, target and reason are this case's own; the words around them are the panel's.
    for (const part of [unjoined.road, unjoined.target, unjoined.reason]) {
      expect(flagged[0]!.detail).toContain(part);
    }
    expect(sweepSummary(records).disconnected).toEqual([]);
  });

  it('counts a built seed that left a named ask off the network as disconnected, a failure apart from a cell', () => {
    const homeRoad = { road: 'dirt', kind: 'ask' as const, target: 'home', reason: 'no route' };
    const cell = { road: 'tracks', kind: 'fill' as const, target: 'land:3,4', reason: 'no route' };
    const summary = sweepSummary([
      record(1, [], [], { unjoined: [cell] }),
      record(2, [], [], { unjoined: [homeRoad, cell] }),
    ]);
    expect(summary.disconnected).toEqual([2]);
    const disconnected = summary.keys[0]!.outliers.filter(({ reason }) => reason === 'disconnected');
    expect(disconnected).toEqual([expect.objectContaining({ seed: 2 })]);
    expect(disconnected[0]!.detail).toContain(homeRoad.target);
    expect(disconnected[0]!.detail).not.toContain(cell.target);
  });

  it('sums records the same in whatever order the workers return them', () => {
    // Keys are ordered by the seed that first shows them, so the barn of seed 2 comes before the well of seed 4.
    const barn = { ...home(), group: 'barn' };
    const well = { ...home(), group: 'well' };
    const records = [
      record(1, [home(), shop(0, 100)], [row(1, 1)]),
      record(2, [home(), barn, shop(90, 300)], [row(1, 1, { crowded: 1 })]),
      record(3, [home(), shop(180, 120)], [row(1, 1)]),
      record(4, [home(), well, shop(270, 140)], [row(1, 0, { undrawn: 1 })]),
      record(5, [home(), shop(0, 2000)], [row(1, 1)]),
    ];
    expect(sweepSummary([records[3]!, records[0]!, records[4]!, records[2]!, records[1]!])).toEqual(
      sweepSummary(records),
    );
  });

  it('flags a seed short where a mix row claimed fewer cells than it asked, as its site composes them', () => {
    // The row's distance curve weights fewer cells than it asks, and its pool has no cap, so every cell it claims draws
    // a building; the rest row leaves the other cells open.
    const scenario = scenarioWith([fill({ mix: [nearHuts], rest: { pool: 'huts', emptyShare: 1 } })]);
    const content = load(scenario);
    expect(content.issues).toEqual([]);
    const seed = 11;
    // The game's own site build, which only the base content configures, on the fixture's registry.
    const config = {
      ...makeConfig(seed, 64),
      content,
      site: scenario.id,
      startId: startForSite(content, scenario.id, true).id,
    };
    const builtSite = () => {
      const built = buildRunSite(config, content.registry);
      return { content, config, start: undefined, ...drawnSite(built, content.registry) };
    };
    const swept = sweepSeed(seed, builtSite);
    expect(swept.error).toBeUndefined();
    const [mix] = swept.rows;
    expect(mix!.unclaimed).toBeGreaterThan(0);
    expect(mix!.undrawn).toBe(0);
    const land = key([swept], 'land · huts');
    expect(land.shortSeeds).toBe(1);
    expect(land.outliers).toContainEqual(expect.objectContaining({ seed, reason: 'short' }));
    const { buildRealMs: _built, ...built } = swept;
    expect(siteRecord(seed, builtSite())).toEqual(built);
  });
});
