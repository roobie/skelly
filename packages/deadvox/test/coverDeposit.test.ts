import { buildRegistry, type ContentSource } from '@skelly/engine/content';
import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import { expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';

interface Mix {
  fallback: string;
  layers: { surface: string }[];
}
interface Stamped {
  siteGeneration?: { vegetation: { regionProfiles: Record<string, { surface?: string; mix?: Mix }> } }[];
  layouts?: { tracks: unknown[] }[];
  templates?: { palette: Record<string, unknown> }[];
}

const registry = baseRegistry();
const laid = new Set(
  Object.values(claimed(registry.siteGeneration, 'authoredSite')!.vegetation.regionProfiles).flatMap(({ mix }) =>
    mix ? [mix.fallback, ...mix.layers.map(({ surface }) => surface)] : [],
  ),
);
/** A deposit the base game's ground cover lays; the rule holds for each. */
const { id: deposit } = registry.blocks.find((block) => block.dig && laid.has(block.id))!;

const TRACK_SURFACE = /^layouts\[.*\.surface$/;
const PALETTE_ENTRY = /^templates\[.*\.palette/;

const documentsOf = (sources: ContentSource[]) => sources.map(({ data }) => data as Stamped);

const layTrack = (documents: Stamped[], surface: string) =>
  documents
    .flatMap(({ layouts }) => layouts ?? [])[0]!
    .tracks.push({
      points: [
        [0, 0],
        [8, 0],
      ],
      width: 1,
      surface,
    });

it('refuses a deposit of the ground cover that a site lays or a building stamps', () => {
  const sources: ContentSource[] = structuredClone(baseContentSources());
  const documents = documentsOf(sources);
  layTrack(documents, deposit);
  documents.flatMap(({ templates }) => templates ?? [])[0]!.palette['¤'] = deposit;

  const paths = buildRegistry(sources).issues.map((issue) => issue.path);
  expect(paths.filter((path) => TRACK_SURFACE.test(path))).not.toEqual([]);
  expect(paths.filter((path) => PALETTE_ENTRY.test(path))).not.toEqual([]);
});

it('lets a site lay a diggable block that a mixed class names but its mosaic never puts down', () => {
  const sources: ContentSource[] = structuredClone(baseContentSources());
  const documents = documentsOf(sources);
  const mixed = documents
    .flatMap(({ siteGeneration }) => siteGeneration ?? [])
    .flatMap(({ vegetation }) => Object.values(vegetation.regionProfiles))
    .filter(({ mix }) => mix?.layers.some(({ surface }) => surface === deposit));
  for (const profile of mixed) {
    for (const layer of profile.mix!.layers.filter(({ surface }) => surface === deposit)) {
      Object.assign(layer, { edgeAbove: 1, coreAbove: 1 });
    }
    profile.surface = deposit;
  }
  layTrack(documents, deposit);

  expect(mixed).not.toEqual([]);
  expect(buildRegistry(sources).issues.filter(({ path }) => TRACK_SURFACE.test(path))).toEqual([]);
});
