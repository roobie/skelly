// biome-ignore-all lint/suspicious/noMisplacedAssertion: the shared scan assertions are called only by tests.

import { readFileSync } from 'node:fs';
import { AuthoredSite } from '@skelly/engine/internal/core/authoredSite.ts';
import { StressCity } from '@skelly/engine/internal/core/city.ts';
import { compareCodeUnits } from '@skelly/engine/internal/core/codeUnitOrder.ts';
import { ColumnIndex } from '@skelly/engine/internal/core/columnIndex.ts';
import type { Registry } from '@skelly/engine/internal/core/content.ts';
import { CHUNK } from '@skelly/engine/internal/core/coords.ts';
import type { SiteLayoutDef } from '@skelly/engine/internal/core/schema.ts';
import {
  columnArea,
  furnitureSpawns,
  grow,
  placedFurniture,
  type Rect,
  rectsOverlap,
  type Site,
} from '@skelly/engine/internal/core/site.ts';
import type { Placement } from '@skelly/engine/internal/core/templates.ts';
import { makeScale, toChunk, type Vec3 } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';

type Column = readonly [number, number];
type PlacementSite = Pick<Site, 'furnitureIn' | 'supplySourcesIn' | 'lootPointsIn'> & {
  readonly seed: number;
  readonly registry: Registry;
  readonly placements: readonly Placement[];
};

const base = baseContentSources().filter(({ source }) => !source.startsWith('layouts') && source !== 'starts.json');
const loneHouse = (
  JSON.parse(readFileSync('mods/skelly.deadvox.scenario.lone-house/layouts.json', 'utf8')) as {
    layouts: SiteLayoutDef[];
  }
).layouts[0]!;
// Anchors on both sides of a column seam and below the origin, two to a column, so per-column order is observable.
const seam = CHUNK * 0.5;
const layout: SiteLayoutDef = {
  ...loneHouse,
  // The house moved to straddle a column seam on both axes, so its pieces cross columns in x and in z.
  buildings: loneHouse.buildings.map((building, index) =>
    index === 0 ? { ...building, position: [building.position[0], building.position[1], 60] } : building,
  ),
  actors: [
    { type: 'shambler', position: [seam - 1, 25, seam + 3], chance: 1 },
    { type: 'shambler', position: [seam + 1, 25, seam + 3], chance: 1 },
    { type: 'shambler', position: [seam - 2, 25, seam + 4], chance: 1 },
    { type: 'shambler', position: [-3, 25, -5], chance: 1 },
    ...loneHouse.actors,
  ],
  hordes: [
    { id: 'west', position: [seam - 3, 25, seam - 3], members: [2, 2] },
    { id: 'east', position: [seam + 3, 25, seam - 3], members: [2, 2] },
    { id: 'west_again', position: [seam - 4, 25, seam - 4], members: [2, 2] },
    { id: 'below_origin', position: [-4, 25, -2], members: [2, 2] },
  ],
};
const { registry } = buildFixtureRegistry([...base, { source: 'layout-test.json', data: { layouts: [loneHouse] } }]);
const scale = makeScale(0.5);
const blocks = ([x, y, z]: readonly number[]): Vec3 => [
  Math.floor(x! / 0.5),
  Math.floor(y! / 0.5),
  Math.floor(z! / 0.5),
];
const columnOf = (pos: Readonly<Vec3>): Column => [toChunk(pos[0]), toChunk(pos[2])];
const inColumn = (pos: Readonly<Vec3>, [cx, cz]: Column) => toChunk(pos[0]) === cx && toChunk(pos[2]) === cz;
const sharesColumn = (positions: readonly Readonly<Vec3>[]) =>
  new Set(positions.map((pos) => columnOf(pos).join(','))).size < positions.length;
const columnsOf = ({ x0, z0, x1, z1 }: Rect): Column[] => {
  const columns: Column[] = [];
  for (let cx = toChunk(x0) - 1; cx <= toChunk(x1); cx++) {
    for (let cz = toChunk(z0) - 1; cz <= toChunk(z1); cz++) {
      columns.push([cx, cz]);
    }
  }
  return columns;
};

/** Checks a site's placement furniture and supply sources against a scan of every piece and loot point. */
const expectPlacementScan = (site: PlacementSite, columns: readonly Column[], extent: Rect) => {
  const placed = site.placements.flatMap(placedFurniture);
  const pieces = placed.map(({ piece }) => piece);
  const points = columns.flatMap(([cx, cz]) => site.lootPointsIn(cx, cz));
  const footprints = [
    ...pieces.map(({ pos, size }) => ({
      pos,
      area: { x0: pos[0], z0: pos[2], x1: pos[0] + size[0], z1: pos[2] + size[2] },
    })),
    ...points.map(({ destination: pos }) => ({
      pos,
      area: { x0: pos[0], z0: pos[2], x1: pos[0] + 1, z1: pos[2] + 1 },
    })),
  ];
  const scannedSources = (area: Rect) =>
    [
      ...new Map(
        footprints
          .filter((footprint) => rectsOverlap(area, footprint.area))
          .map(({ pos }) => [columnOf(pos).join(','), columnOf(pos)] as const),
      ).values(),
    ].sort(([ax, az], [bx, bz]) => ax - bx || az - bz);
  // Pieces reaching past their origin column on each axis are what the index must file under more than one column.
  expect(pieces.some(({ pos, size }) => toChunk(pos[0]) !== toChunk(pos[0] + size[0] - 1))).toBe(true);
  expect(pieces.some(({ pos, size }) => toChunk(pos[2]) !== toChunk(pos[2] + size[2] - 1))).toBe(true);

  for (const column of columns) {
    const [cx, cz] = column;
    expect(site.furnitureIn(cx, cz), `furniture in ${column}`).toEqual(
      furnitureSpawns(
        site,
        placed.filter(({ piece }) => inColumn(piece.pos, column)),
        site.lootPointsIn(cx, cz),
      ),
    );
    expect(site.supplySourcesIn(columnArea(cx, cz)), `supply sources of ${column}`).toEqual(
      scannedSources(columnArea(cx, cz)),
    );
  }
  // Far wider than the site, so the query spans more columns than the index files under, whatever the content.
  const wide = grow(extent, CHUNK * 64);
  expect(site.supplySourcesIn(wide)).toEqual(scannedSources(wide));
};

it('answers every column of an authored site exactly as a whole-site scan does, in the same order', () => {
  const site = new AuthoredSite(3, registry, scale, layout);
  const [x0, , z0] = blocks([-8, 0, -8]);
  const [x1, , z1] = blocks([layout.bounds.x1, 0, layout.bounds.z1]);
  const extent = { x0, z0, x1, z1 };
  const columns = columnsOf(extent);
  expect(sharesColumn(site.actorSpawns.map(({ spawn }) => spawn.pos))).toBe(true);
  expect(sharesColumn(layout.hordes!.map(({ position }) => blocks(position)))).toBe(true);
  expectPlacementScan(site, columns, extent);
  for (const column of columns) {
    const [cx, cz] = column;
    expect(site.actorsIn(cx, cz), `actors in ${column}`).toEqual(
      site.actorSpawns.map(({ spawn }) => spawn).filter((spawn) => inColumn(spawn.pos, column)),
    );
    expect(
      site.hordesIn(cx, cz).map(({ id }) => id),
      `hordes in ${column}`,
    ).toEqual(
      layout.hordes!.filter(({ position }) => inColumn(blocks(position), column)).map(({ id }) => `${layout.id}_${id}`),
    );
  }
});

it('answers every column of a city exactly as a whole-site scan does, in the same order', () => {
  const city = new StressCity(3, registry, scale);
  const pieces = city.placements.flatMap(placedFurniture).map(({ piece }) => piece);
  const extent = {
    x0: Math.min(...pieces.map(({ pos }) => pos[0])),
    z0: Math.min(...pieces.map(({ pos }) => pos[2])),
    x1: Math.max(...pieces.map(({ pos, size }) => pos[0] + size[0])),
    z1: Math.max(...pieces.map(({ pos, size }) => pos[2] + size[2])),
  };
  expectPlacementScan(city, columnsOf(extent), extent);
});

it('yields only the items filed under the queried columns, on the narrow and the wide path alike', () => {
  const items = [
    { id: 'west', columns: { x0: -3, z0: 0, x1: -2, z1: 1 } },
    { id: 'seam', columns: { x0: 0, z0: 0, x1: 2, z1: 1 } },
    { id: 'east', columns: { x0: 5, z0: 0, x1: 6, z1: 2 } },
  ];
  const index = new ColumnIndex(items, ({ columns }) => columns);
  // Two columns take the narrow path; the far-reaching range spans more columns than are filed, taking the wide one.
  for (const range of [
    { x0: 0, z0: 0, x1: 2, z1: 1 },
    { x0: 1, z0: -64, x1: 64, z1: 64 },
  ]) {
    const expected = items.flatMap((item) => {
      const x = Math.max(0, Math.min(range.x1, item.columns.x1) - Math.max(range.x0, item.columns.x0));
      const z = Math.max(0, Math.min(range.z1, item.columns.z1) - Math.max(range.z0, item.columns.z0));
      return Array.from({ length: x * z }, () => item.id);
    });
    expect(
      [...index.across(range)].map(({ id }) => id).sort(compareCodeUnits),
      `across ${JSON.stringify(range)}`,
    ).toEqual(expected.sort(compareCodeUnits));
  }
});

it('files a moved member last in its new columns and leaves lists handed out before the move as they were', () => {
  const at = new Map([
    ['a', { x0: 0, z0: 0, x1: 2, z1: 1 }],
    ['b', { x0: 1, z0: 0, x1: 2, z1: 1 }],
  ]);
  const index = new ColumnIndex(['a', 'b'], (id) => at.get(id)!);
  const held = index.in(1, 0);
  at.set('a', { x0: 1, z0: 0, x1: 3, z1: 1 });
  index.put('a');
  expect(index.in(1, 0), 'the moved member, last').toEqual(['b', 'a']);
  index.remove('b');

  expect(held, 'a list handed out before the move').toEqual(['a', 'b']);
  expect(index.in(0, 0), 'the column the member left').toEqual([]);
  expect(index.in(1, 0), 'the column the removed member left').toEqual(['a']);
  expect(index.in(2, 0), 'the column the member reached').toEqual(['a']);
});
