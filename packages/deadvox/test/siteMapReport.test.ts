import type { PointStock, StockLine, Vec3 } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { productModIntake } from '../src/product/mods.ts';
import { type Destination, destinations } from '../src/siteMapInspect.ts';
import { siteMapContent, siteMapModel } from '../src/siteMapModel.ts';
import { buildReport, pointRows, type ReportPoint } from '../src/siteMapReport.ts';
import { actorPossibilities, projectedStock, unavailableStock } from '../src/siteMapStock.ts';
import { readSiteMapUrl } from '../src/siteMapUrl.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';
import { BIG, FIXED, point, registryFixture, SEED, shelfAt, sourceOf } from './stockFixtures.ts';

const page = 'https://example.test/skelly/map.html?start-mod=skelly.deadvox.scenario.map-stock-look';
const world = { seed: 7, site: 'a_site' };

const smallModel = () => {
  const state = readSiteMapUrl(new URL(page).searchParams);
  return siteMapModel(
    withReusedBuilds(() => siteMapContent(productModIntake, state)),
    state,
  );
};

const availableStock = (model: ReturnType<typeof smallModel>) => {
  if (model.stock.kind !== 'available') {
    throw new Error('An authored site furnishes its placements');
  }
  return model.stock;
};

const lineOf = ({ rolled, provenance }: StockLine) => ({
  item: rolled.type,
  count: rolled.count,
  provenance,
  holder: rolled.holder ?? null,
});

/** A destination that stands for a building index, so a report that mistook a list offset for it would show. */
const destinationAt = (index: number): Destination =>
  ({ index, template: `template ${index}`, ask: `ask ${index}`, group: '', pool: undefined }) as Destination;

/** A point whose position names the building it belongs to. */
const pointOf = (building: number, over: Partial<PointStock> = {}): PointStock => {
  const at: Vec3 = [building, 1, 1];
  return {
    source: point('container', at, { kind: 'empty' }),
    piece: 'crate',
    published: true,
    stocked: [],
    rejected: [],
    failed: [],
    error: undefined,
    ...over,
  };
};

describe('site map report', () => {
  it('reads each building by its own index, and keeps its points as the cached stock holds them', () => {
    const model = smallModel();
    const stock = availableStock(model);
    const shown = destinations(model);
    expect(shown.length).toBeGreaterThan(0);
    const report = buildReport(model, shown, world);
    expect(report.buildings.map(({ index }) => index)).toEqual(shown.map(({ index }) => index));
    for (const building of report.buildings) {
      const cached = stock.of(building.index);
      expect(building.stock!.totals).toEqual(cached.totals);
      expect(building.stock!.points).toEqual(
        cached.points.map(({ source, piece, published, stocked, rejected, failed, error }) => ({
          channel: source.channel,
          piece: piece ?? null,
          position: [...source.position],
          published,
          stocked: stocked.map(lineOf),
          rejected: rejected.map(lineOf),
          failed: failed.map(lineOf),
          error: error ?? null,
        })),
      );
    }
    const reportedLines = report.buildings.flatMap(({ stock: built }) => built!.points.flatMap((p) => p.stocked));
    expect(reportedLines.length).toBeGreaterThan(0);
  });

  it('tells buildings apart by index when the list offset differs', () => {
    const model = {
      ...smallModel(),
      stock: {
        kind: 'available' as const,
        of: (index: number) => ({
          points: [pointOf(index)],
          totals: { stocked: [], rejected: [], failed: [] },
          error: undefined,
        }),
      },
    };
    const report = buildReport(model, [destinationAt(5), destinationAt(2)], world);
    expect(report.buildings.map(({ index, stock }) => [index, stock!.points[0]!.position[0]])).toEqual([
      [5, 5],
      [2, 2],
    ]);
  });

  it('survives a JSON round trip unchanged, with nothing left undefined', () => {
    const model = smallModel();
    const shown = destinations(model);
    const report = buildReport(model, shown, world);
    expect(shown.length).toBeGreaterThan(0);
    expect(report.buildings.map(({ index }) => index)).toEqual(shown.map(({ index }) => index));
    expect(JSON.parse(JSON.stringify(report))).toStrictEqual(report);
  });

  it('keeps a furnishing error and the diagnostic lines of an unpublished column, apart from the stock totals', () => {
    const registry = registryFixture();
    const fits = shelfAt(2);
    const tooSmall = shelfAt(5);
    const points = [
      point('container', fits.pos, { kind: 'fixed', items: [{ item: FIXED, count: 1 }] }),
      point('container', tooSmall.pos, { kind: 'fixed', items: [{ item: BIG, count: 1 }] }),
    ];
    const stock = projectedStock(
      { ...sourceOf(registry, [fits, tooSmall], points), seed: SEED, registry },
      () => points,
    );
    const [building] = buildReport({ ...smallModel(), stock }, [destinationAt(0)], world).buildings;
    const reported = building!.stock!;
    expect(reported.points.map(({ published }) => published)).toEqual([false, false]);
    expect(reported.points.flatMap(({ stocked }) => stocked)).not.toEqual([]);
    expect(reported.totals.stocked).toEqual([]);
    expect(reported.totals.failed.map(({ type }) => type)).toEqual([BIG]);
    expect(reported.points.flatMap(({ failed }) => failed.map(({ item }) => item))).toEqual([BIG]);
    expect(JSON.parse(JSON.stringify(building))).toStrictEqual(building);
  });

  it('keeps a point that stocks nothing and a building whose loot cannot be rolled', () => {
    const model = {
      ...smallModel(),
      stock: {
        kind: 'available' as const,
        of: (index: number) =>
          index === 0
            ? {
                points: [pointOf(0, { error: 'cannot place' })],
                totals: { stocked: [], rejected: [], failed: [] },
                error: undefined,
              }
            : { points: [], totals: { stocked: [], rejected: [], failed: [] }, error: 'cannot roll' },
      },
    };
    const [empty, broken] = buildReport(model, [destinationAt(0), destinationAt(1)], world).buildings;
    expect(empty!.stock!.points).toHaveLength(1);
    expect(empty!.stock!.points[0]!.stocked).toEqual([]);
    expect(empty!.stock!.points[0]!.error).toBe('cannot place');
    expect(broken!.stock!.error).toBe('cannot roll');
  });

  it('names every row of an unpublished point a diagnostic, and a published point plainly', () => {
    const line = (item: string): ReportPoint['stocked'][number] => ({
      item,
      count: 2,
      provenance: 'fixed',
      holder: null,
    });
    const reported = (published: boolean, over: Partial<ReportPoint>): ReportPoint => ({
      channel: 'container',
      piece: 'crate',
      position: [1, 2, 3],
      published,
      stocked: [],
      rejected: [],
      failed: [],
      error: null,
      ...over,
    });
    const full = { stocked: [line('a')], rejected: [line('b')], failed: [line('c')], error: 'boom' };
    const outcomes = (subject: ReportPoint) => pointRows(subject).map(({ outcome, item }) => [outcome, item]);

    expect(outcomes(reported(true, full))).toEqual([
      ['stocked', 'a'],
      ['rejected', 'b'],
      ['failed', 'c'],
      ['error', 'boom'],
    ]);
    expect(outcomes(reported(false, full))).toEqual([
      ['diagnostic stocked', 'a'],
      ['diagnostic rejected', 'b'],
      ['diagnostic failed', 'c'],
      ['diagnostic error', 'boom'],
    ]);
    expect(outcomes(reported(true, {}))).toEqual([['empty', '']]);
    expect(outcomes(reported(false, {}))).toEqual([['diagnostic empty', '']]);
    expect(pointRows(reported(false, { failed: [line('c')] }))[0]).toMatchObject({ item: 'c', count: 2, holder: '' });
  });

  it('gives an unavailable site its reason and no stock, apart from a building that holds nothing', () => {
    const model = smallModel();
    const shown = destinations(model);
    expect(shown.length).toBeGreaterThan(0);
    const report = buildReport({ ...model, stock: unavailableStock('closed for the test') }, shown, world);
    expect(report.unavailable).toBe('closed for the test');
    expect(report.buildings.map(({ index }) => index)).toEqual(shown.map(({ index }) => index));
    expect(report.buildings.every(({ stock }) => stock === null)).toBe(true);
    expect(buildReport(model, shown, world).unavailable).toBeNull();
  });

  it('reports the same possible actor loot the pinned panel groups', () => {
    const model = smallModel();
    const shown = destinations(model);
    const report = buildReport(model, shown, world);
    const expected = shown.flatMap((destination) =>
      actorPossibilities(model.content.registry, model.inspection!.actorSpawns, destination),
    );
    expect(expected.length).toBeGreaterThan(0);
    expect(report.buildings.flatMap(({ actors }) => actors)).toEqual(expected);
  });
});
