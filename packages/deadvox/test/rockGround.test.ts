import { AuthoredSite } from '@skelly/engine/internal/core/authoredSite.ts';
import type { SiteLayoutDef } from '@skelly/engine/internal/core/schema.ts';
import { makeScale } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';
import { terrainFor } from './fixtures/terrain.ts';

// Exposed rock is a mosaic with knobs standing on it; see `packages/deadvox/docs/holdout.md`, "Land cover". Tracks keep
// their own surface and their clearance through all of it. The land is the test's own: flat, all rock class, one track
// straight across it, so every check names where it looks.
const scale = makeScale(0.5);
const base = baseContentSources().filter(({ source }) => !source.startsWith('layouts') && source !== 'starts.json');
const HALF = 40;
// Wide, so the knobs the scatter would have put on it are many and the clearance check can fail.
const TRACK = { width: 12, surface: 'dirt' };

const rockLayout = (id: string, options: { track: boolean; knobs: boolean }): SiteLayoutDef =>
  ({
    id,
    demo: true,
    lootContext: { usage: ['Residential'], tier: 'Tier1' },
    bounds: { x0: -HALF, z0: -HALF, x1: HALF, z1: HALF },
    ground: 21,
    terrain: [],
    tracks: options.track
      ? [
          {
            points: [
              [-HALF, 0],
              [HALF, 0],
            ],
            ...TRACK,
          },
        ]
      : [],
    buildings: [],
    player: { position: [-30, 21.5, 20], bearing: 0 },
    actors: [],
    woodlands: [],
    cover: {
      slopeStepMetres: 2,
      breakup: { wavelengthMetres: 40, heightMetres: 0, slope: 0, waterMetres: 0 },
      rules: [{ id: 'all_rock', classes: ['rock'] }],
    },
    ...(options.knobs ? { knobs: true } : {}),
  }) as SiteLayoutDef;

const siteOf = (options: { track: boolean; knobs: boolean }) => {
  const layout = rockLayout(`rock_ground_${options.track}_${options.knobs}`, options);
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

/** The block each cell of a square of the land shows, as the terrain evaluator resolves it. */
const tops = (site: AuthoredSite, keep: (xm: number, zm: number) => boolean) => {
  const { top } = terrainFor(site, site.registry, scale, site.seed);
  const found: { id: number; xm: number; zm: number }[] = [];
  const cells = Math.floor((HALF - 2) / scale.blockSize);
  for (let x = -cells; x < cells; x += 1) {
    for (let z = -cells; z < cells; z += 1) {
      const [xm, zm] = [(x + 0.5) * scale.blockSize, (z + 0.5) * scale.blockSize];
      if (keep(xm, zm)) {
        found.push({ id: top(x, z)!, xm, zm });
      }
    }
  }
  return found;
};
const awayFromTrack = (_xm: number, zm: number) => Math.abs(zm) > TRACK.width / 2 + 1;
const onTrack = (_xm: number, zm: number) => Math.abs(zm) < TRACK.width / 2 - scale.blockSize;

describe('the rock class on open ground', () => {
  const site = siteOf({ track: true, knobs: true });
  const profile = [...site.registry.siteGeneration.values()][0]!.vegetation.regionProfiles.rock!;
  const idOf = (name: string) => site.registry.blockIds.get(name)!;
  const surface = idOf(profile.surface!);
  const mixSurfaces = [...profile.mix!.layers.map((layer) => layer.surface), profile.mix!.fallback].map(idOf);

  it('shows its own surface and a different mixed one, and nothing outside its mix', () => {
    const shown = new Set(tops(site, awayFromTrack).map(({ id }) => id));
    expect(shown.has(surface)).toBe(true);
    expect([...shown].some((id) => id !== surface)).toBe(true);
    expect([...shown].filter((id) => id !== surface && !mixSurfaces.includes(id))).toEqual([]);
  });

  it('walks every mixed surface as the class surface, so the mix only changes how ground looks', () => {
    const walk = ({ rampLength, slopesFrom }: { rampLength?: number | undefined; slopesFrom?: unknown }) => ({
      rampLength,
      slopesFrom,
    });
    const shown = new Set(tops(site, awayFromTrack).map(({ id }) => id));
    for (const id of shown) {
      expect(walk(site.registry.blocks[id]!), site.registry.blocks[id]!.id).toEqual(
        walk(site.registry.blocks[surface]!),
      );
    }
  });

  it('keeps a track on its own surface along its whole length, where the mix would otherwise reach', () => {
    const trackBlock = idOf(TRACK.surface);
    const without = siteOf({ track: false, knobs: true });
    const along = (candidate: AuthoredSite) => tops(candidate, onTrack).map(({ id }) => id);
    expect(along(site).length).toBeGreaterThan(0);
    expect(along(site).every((id) => id === trackBlock)).toBe(true);
    // The same cells without the track are the mix, so the check above can fail.
    expect(along(without).some((id) => id !== trackBlock)).toBe(true);
  });

  it('stands no knobs unless the layout asks for them', () => {
    expect(knobsOf(siteOf({ track: true, knobs: false }))).toEqual([]);
    expect(knobsOf(site).length).toBeGreaterThan(0);
  });

  it('keeps knob footprints off the track', () => {
    const half = TRACK.width / 2;
    const strip = (rect: Rect) => rect.z1 * scale.blockSize > -half && rect.z0 * scale.blockSize < half;
    expect(knobsOf(siteOf({ track: false, knobs: true })).some(({ bounds }) => strip(bounds))).toBe(true);
    expect(knobsOf(site).filter(({ bounds }) => strip(bounds))).toEqual([]);
  });
});
