import { describe, expect, it } from 'vitest';
import { type SweepRecord, sweepSummary } from '../src/siteMapSweep.ts';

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
  rows,
  relief: drawn.relief ?? [],
  unjoined: drawn.unjoined ?? [],
});
/** A fill class's destination at a bearing and distance. */
const shop = (bearing: number, distance = 100): Destination => ({ group: 'land', pool: 'shops', distance, bearing });
const home = (bearing = 0, distance = 10): Destination => ({ group: 'home', pool: undefined, distance, bearing });
const row = (asked: number, placed: number, failed: Partial<Pick<Row, 'crowded' | 'short'>> = {}): Row => ({
  ask: 'land',
  pool: 'shops',
  asked,
  placed,
  crowded: 0,
  short: 0,
  ...failed,
});
const key = (records: SweepRecord[], label: string) => sweepSummary(records).keys.find((one) => one.label === label)!;
const coverage = (records: SweepRecord[], label: string) =>
  Object.fromEntries(key(records, label).sectors.map(({ point, coverage: share }) => [point, share]));

describe('the seed sweep summary', () => {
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
      { seed: 2, refused: { ask: 'home' }, destinations: [], rows: [], relief: [], unjoined: [] },
      { seed: 3, error: 'no such start', destinations: [], rows: [], relief: [], unjoined: [] },
    ];
    const summary = sweepSummary(records);
    expect([summary.seeds, summary.built, summary.refused, summary.errored]).toEqual([3, 1, [2], [3]]);
    const homeKey = key(records, 'home');
    expect([homeKey.asked, homeKey.placed, homeKey.refusedSeeds, coverage(records, 'home').N]).toEqual([1, 1, 1, 1]);
    expect(homeKey.outliers).toEqual([{ seed: 2, reason: 'refused' }]);
    expect(summary.keys[0]!.outliers).toEqual([{ seed: 3, reason: 'error', detail: 'no such start' }]);
  });

  it('flags on the every-row a built seed whose relief left a row short, naming the row', () => {
    const lake = { row: 'lake', asked: 1, drawn: 0 };
    const hills = { row: 'hills', asked: 5, drawn: 5 };
    const every = key(
      [record(1, [home()], [], { relief: [hills] }), record(2, [home()], [], { relief: [hills, lake] })],
      'All destinations',
    );
    expect(every.outliers.filter(({ reason }) => reason === 'relief')).toEqual([
      { seed: 2, reason: 'relief', detail: 'lake 0 of 1' },
    ]);
  });

  it('flags on the every-row a built seed that left a road unjoined, naming the road and why', () => {
    const unjoined = { road: 'tracks', target: 'land:3,4', reason: 'no route' };
    const every = key([record(1, [home()]), record(2, [home()], [], { unjoined: [unjoined] })], 'All destinations');
    expect(every.outliers.filter(({ reason }) => reason === 'road')).toEqual([
      { seed: 2, reason: 'road', detail: 'tracks to land:3,4 (no route)' },
    ]);
  });

  it('sums records the same in whatever order the workers return them', () => {
    // Keys are ordered by the seed that first shows them, so the barn of seed 2 comes before the well of seed 4.
    const barn = { ...home(), group: 'barn' };
    const well = { ...home(), group: 'well' };
    const records = [
      record(1, [home(), shop(0, 100)], [row(1, 1)]),
      record(2, [home(), barn, shop(90, 300)], [row(1, 1, { crowded: 1 })]),
      record(3, [home(), shop(180, 120)], [row(1, 1)]),
      record(4, [home(), well, shop(270, 140)], [row(1, 0, { short: 1 })]),
      record(5, [home(), shop(0, 2000)], [row(1, 1)]),
    ];
    expect(sweepSummary([records[3]!, records[0]!, records[4]!, records[2]!, records[1]!])).toEqual(
      sweepSummary(records),
    );
  });
});
