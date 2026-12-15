import type { ContentFile } from '@skelly/engine/content';
import { AuthoredSite } from '@skelly/engine/internal/core/authoredSite.ts';
import { type RampRead, rampField } from '@skelly/engine/internal/core/rampSurface.ts';
import type { SiteLayoutDef } from '@skelly/engine/internal/core/schema.ts';
import { makeScale } from '@skelly/engine/world';
import { describe, expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';
import { terrainFor } from './fixtures/terrain.ts';

// A cover class that mixes its surface and stands knobs keeps tracks on their own surface, clear of knobs, and keeps
// ground walking as the class surface does. The class, its blocks, its mix and its knob scatter are all the test's own,
// laid on flat land with one track straight across it, so every check names where it looks.
const scale = makeScale(0.5);
const base = baseContentSources().filter(({ source }) => !source.startsWith('layouts') && source !== 'starts.json');
const HALF = 40;
// Wide, so the knobs the scatter would have put on it are many and the clearance check can fail.
const TRACK = { width: 12, surface: 'fixture_track' };
const CLASS = 'fixture_rock';
const SURFACE = 'fixture_ground';
const MIXED = ['fixture_layer', 'fixture_fallback'];
const STONE = 'fixture_stone';

type Block = NonNullable<ContentFile['blocks']>[number];
const ground = (id: string, color: string): Block =>
  ({ id, name: id, color, material: 'soil', solid: true, rampLength: 4, slopesFrom: 'any' }) as Block;

/** The base stack with the fixture class, blocks and knob scatter added to its site generation. */
const fixtureStack = (options: { mix: boolean }) => {
  const files = structuredClone(base);
  (files.find(({ source }) => source === 'natural-blocks.json')!.data as ContentFile).blocks!.push(
    ground(SURFACE, '#808060'),
    ground(MIXED[0]!, '#607080'),
    ground(MIXED[1]!, '#708060'),
    ground(TRACK.surface, '#a09070'),
  );
  const { vegetation } = (files.find(({ source }) => source === 'site-generation.json')!.data as ContentFile)
    .siteGeneration![0]!;
  vegetation.knobs = {
    cellMetres: 4,
    jitterMetres: 1,
    shapes: { [STONE]: { boxes: [{ min: [0, 0, 0], max: [2, 2, 2] }] } },
  };
  // Authored classes name the shapes this scatter replaces, so they take the fixture's.
  for (const profile of Object.values(vegetation.regionProfiles)) {
    if (profile.knobs) {
      profile.knobs.shapes = [STONE];
    }
  }
  vegetation.regionProfiles[CLASS] = {
    density: 0,
    treeMix: ['young'],
    surface: SURFACE,
    ...(options.mix
      ? {
          // Knobs thin with the depth a mix measures, so the plain class stands none.
          knobs: { density: 0.8, shapes: [STONE] },
          mix: {
            reachMetres: 8,
            fallback: MIXED[1]!,
            layers: [
              {
                surface: MIXED[0]!,
                wavelengthMetres: 6,
                seedSalt: 3,
                octaves: 2,
                edgeAbove: 0.45,
                coreAbove: 0.45,
              },
              // Holds almost everywhere inside, so the class's own surface shows beside the mixed ones.
              { surface: SURFACE, wavelengthMetres: 4.5, seedSalt: 5, octaves: 2, edgeAbove: 0.85, coreAbove: 0 },
            ],
          },
        }
      : {}),
  };
  return files;
};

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
      rules: [{ id: 'all_rock', classes: [CLASS] }],
    },
    ...(options.knobs ? { knobs: true } : {}),
  }) as SiteLayoutDef;

const siteOf = (options: { track: boolean; knobs: boolean; mix?: boolean }) => {
  const mix = options.mix ?? true;
  const layout = rockLayout(`rock_ground_${options.track}_${options.knobs}_${mix}`, options);
  const { registry, issues } = buildFixtureRegistry([
    ...fixtureStack({ mix }),
    { source: 'layout-test.json', data: { layouts: [layout] } },
  ]);
  if (issues.length > 0) {
    throw new Error(`fixture rejected: ${JSON.stringify(issues)}`);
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

/** The slopes the land eases where a bank one block higher meets it from the west, found as the game finds them. */
const slopesBelowBank = (site: AuthoredSite) => {
  const terrain = terrainFor(site, site.registry, scale, site.seed);
  const read: RampRead = {
    blocks: site.registry.blocks,
    blockAt: (x, level, z) => (level < terrain.height(x, z) + (x < 0 ? 1 : 0) ? terrain.top(x, z)! : 0),
    hard: () => false,
  };
  const cells = Math.floor((HALF - 2) / scale.blockSize);
  const y = terrain.height(0, 0);
  return rampField(read, { min: [0, y, -cells], max: [cells, y + 1, cells] }).cells.map(
    ({ x, y: row, z, rises, diagonal }) => ({ x, y: row, z, rises, diagonal }),
  );
};

describe('a cover class that mixes its surface and stands knobs', () => {
  const site = siteOf({ track: true, knobs: true });
  const idOf = (name: string) => site.registry.blockIds.get(name)!;
  const [surface, ...mixSurfaces] = [SURFACE, ...MIXED].map(idOf) as [number, ...number[]];

  it('shows its own surface and a different mixed one, and nothing outside its mix', () => {
    const shown = new Set(tops(site, awayFromTrack).map(({ id }) => id));
    expect(shown.has(surface)).toBe(true);
    expect([...shown].some((id) => id !== surface)).toBe(true);
    expect([...shown].filter((id) => id !== surface && !mixSurfaces.includes(id))).toEqual([]);
  });

  it('eases the same slopes below a bank with the mix as without it, so the mix only changes how ground looks', () => {
    const plain = slopesBelowBank(siteOf({ track: true, knobs: true, mix: false }));
    expect(plain.length).toBeGreaterThan(0);
    expect(slopesBelowBank(site)).toEqual(plain);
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
