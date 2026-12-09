import { readFileSync } from 'node:fs';
import { AuthoredSite } from '@skelly/engine/internal/core/authoredSite.ts';
import { CHUNK } from '@skelly/engine/internal/core/coords.ts';
import type { SiteLayoutDef } from '@skelly/engine/internal/core/schema.ts';
import { columnArea, furnitureOf, type Rect, rectsOverlap } from '@skelly/engine/internal/core/site.ts';
import { placedPieces } from '@skelly/engine/internal/core/templates.ts';
import { makeScale, toChunk, type Vec3 } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';

const base = baseContentSources().filter(({ source }) => !source.startsWith('layouts') && source !== 'starts.json');
const loneHouse = (
  JSON.parse(readFileSync('mods/skelly.deadvox.scenario.lone-house/layouts.json', 'utf8')) as {
    layouts: SiteLayoutDef[];
  }
).layouts[0]!;
// Anchors on both sides of a column seam, two to a column, so per-column order is observable.
const seam = CHUNK * 0.5;
const layout: SiteLayoutDef = {
  ...loneHouse,
  actors: [
    { type: 'shambler', position: [seam - 1, 25, seam + 3], chance: 1 },
    { type: 'shambler', position: [seam + 1, 25, seam + 3], chance: 1 },
    { type: 'shambler', position: [seam - 2, 25, seam + 4], chance: 1 },
    ...loneHouse.actors,
  ],
  hordes: [
    { id: 'west', position: [seam - 3, 25, seam - 3], members: [2, 2] },
    { id: 'east', position: [seam + 3, 25, seam - 3], members: [2, 2] },
    { id: 'west_again', position: [seam - 4, 25, seam - 4], members: [2, 2] },
  ],
};
const { registry } = buildFixtureRegistry([...base, { source: 'layout-test.json', data: { layouts: [loneHouse] } }]);
const scale = makeScale(0.5);
const blocks = ([x, y, z]: readonly number[]): Vec3 => [
  Math.floor(x! / 0.5),
  Math.floor(y! / 0.5),
  Math.floor(z! / 0.5),
];
const inColumn = (pos: Readonly<Vec3>, [cx, cz]: readonly [number, number]) =>
  toChunk(pos[0]) === cx && toChunk(pos[2]) === cz;

it('answers every column of an authored site exactly as a whole-site scan does, in the same order', () => {
  const site = new AuthoredSite(3, registry, scale, layout);
  const bounds = blocks([layout.bounds.x0, 0, layout.bounds.z0]);
  const far = blocks([layout.bounds.x1, 0, layout.bounds.z1]);
  const columns: [number, number][] = [];
  for (let cx = toChunk(bounds[0]) - 1; cx <= toChunk(far[0]); cx++) {
    for (let cz = toChunk(bounds[2]) - 1; cz <= toChunk(far[2]); cz++) {
      columns.push([cx, cz]);
    }
  }
  const pieces = site.placements.flatMap(placedPieces);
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
          .map(({ pos }) => [`${toChunk(pos[0])},${toChunk(pos[2])}`, [toChunk(pos[0]), toChunk(pos[2])]] as const),
      ).values(),
    ].sort(([ax, az], [bx, bz]) => ax! - bx! || az! - bz!);
  // A piece reaching past its origin column is what the index must file under more than one column.
  expect(pieces.some(({ pos, size }) => toChunk(pos[0]) !== toChunk(pos[0] + size[0] - 1))).toBe(true);
  const actorColumns = new Set(
    site.actorSpawns.map(({ spawn }) => `${toChunk(spawn.pos[0])},${toChunk(spawn.pos[2])}`),
  );
  expect(actorColumns.size).toBeLessThan(site.actorSpawns.length);

  for (const column of columns) {
    const [cx, cz] = column;
    expect(site.furnitureIn(cx, cz), `furniture in ${column}`).toEqual(
      site.placements.flatMap((placement) => furnitureOf(site, placement, column, site.lootPointsIn(cx, cz))),
    );
    expect(site.actorsIn(cx, cz), `actors in ${column}`).toEqual(
      site.actorSpawns.map(({ spawn }) => spawn).filter((spawn) => inColumn(spawn.pos, column)),
    );
    expect(
      site.hordesIn(cx, cz).map(({ id }) => id),
      `hordes in ${column}`,
    ).toEqual(
      layout.hordes!.filter(({ position }) => inColumn(blocks(position), column)).map(({ id }) => `${layout.id}_${id}`),
    );
    expect(site.supplySourcesIn(columnArea(cx, cz)), `supply sources of ${column}`).toEqual(
      scannedSources(columnArea(cx, cz)),
    );
  }
  const whole = { x0: bounds[0], z0: bounds[2], x1: far[0], z1: far[2] };
  expect(site.supplySourcesIn(whole)).toEqual(scannedSources(whole));
});
