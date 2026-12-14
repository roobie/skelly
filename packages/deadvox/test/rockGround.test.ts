import { readFileSync } from 'node:fs';
import { AuthoredSite } from '@skelly/engine/internal/core/authoredSite.ts';
import type { SiteLayoutDef } from '@skelly/engine/internal/core/schema.ts';
import { makeScale } from '@skelly/engine/world';
import { expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';
import { terrainFor } from './fixtures/terrain.ts';

// Exposed rock is a mosaic with knobs standing on it; see `packages/deadvox/docs/holdout.md`, "Land cover". Tracks keep
// their own surface and their clearance through all of it.
const scale = makeScale(0.5);
const base = baseContentSources().filter(({ source }) => !source.startsWith('layouts') && source !== 'starts.json');
const loneHouse = (
  JSON.parse(readFileSync('mods/skelly.deadvox.scenario.lone-house/layouts.json', 'utf8')) as {
    layouts: SiteLayoutDef[];
  }
).layouts[0]!;
const TRACK = loneHouse.tracks[0]!;
const trackX = TRACK.points[0]![0]!;

const rockSite = (knobs: boolean) => {
  const layout: SiteLayoutDef = {
    ...loneHouse,
    id: `rock_ground_${knobs ? 'knobs' : 'bare'}`,
    woodlands: [],
    cover: {
      slopeStepMetres: 2,
      breakup: { wavelengthMetres: 40, heightMetres: 0, slope: 0, waterMetres: 0 },
      rules: [{ id: 'all_rock', classes: ['rock'] }],
    },
    ...(knobs ? { knobs: true } : {}),
  };
  const { registry, issues } = buildFixtureRegistry([
    ...base,
    { source: 'layout-test.json', data: { layouts: [layout] } },
  ]);
  const own = issues.filter(({ source }) => source === 'layout-test.json');
  if (own.length > 0) {
    throw new Error(`fixture layout rejected: ${JSON.stringify(own)}`);
  }
  return new AuthoredSite(5, registry, scale, registry.layouts.get(layout.id)!);
};

interface Rect {
  x0: number;
  x1: number;
  z0: number;
  z1: number;
}
const knobsOf = (site: AuthoredSite) => (site.terrain as { data: { knobs: readonly { bounds: Rect }[] } }).data.knobs;

it('stands no knobs unless the layout asks for them', () => {
  expect(knobsOf(rockSite(false))).toEqual([]);
  expect(knobsOf(rockSite(true)).length).toBeGreaterThan(0);
});

it('keeps knob footprints clear of a track', () => {
  const half = TRACK.width / 2;
  const [zStart, zEnd] = [TRACK.points[0]![1]!, TRACK.points[1]![1]!];
  const along = knobsOf(rockSite(true)).filter(
    ({ bounds }) => bounds.z1 * scale.blockSize > zStart && bounds.z0 * scale.blockSize < zEnd,
  );
  expect(along.length).toBeGreaterThan(0);
  for (const { bounds } of along) {
    const [x0, x1] = [bounds.x0 * scale.blockSize, bounds.x1 * scale.blockSize];
    expect(x1 < trackX - half || x0 > trackX + half).toBe(true);
  }
});

it('mixes other ground into rock but never over a track surface', () => {
  const site = rockSite(true);
  const { surface } = terrainFor(site, site.registry, scale, site.seed);
  const trackBlock = site.registry.blockIds.get(TRACK.surface ?? 'dirt');
  const rockBlock = site.registry.blockIds.get('rock');
  const tops = new Set<number | undefined>();
  const trackCell = Math.floor(trackX / scale.blockSize);
  for (let x = 0; x < 256; x += 3) {
    for (let z = 60; z < 180; z += 3) {
      const top = surface!.top(x, z);
      if (Math.abs(x - trackCell) <= 1) {
        expect(top).toBe(trackBlock);
      } else {
        tops.add(top);
      }
    }
  }
  tops.delete(rockBlock);
  expect(tops.size).toBeGreaterThan(0);
});
