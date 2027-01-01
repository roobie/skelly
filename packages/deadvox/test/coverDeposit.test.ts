import { buildRegistry, type ContentSource } from '@skelly/engine/content';
import { expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { baseRegistry } from './baseRegistry.ts';

/** Any deposit of the base game's ground cover; the rule holds for each. */
const { id: deposit } = baseRegistry().blocks.find((block) => block.dig)!;

interface Stamped {
  layouts?: { tracks: unknown[] }[];
  templates?: { palette: Record<string, unknown> }[];
}

const TRACK_SURFACE = /^layouts\[.*\.surface$/;
const PALETTE_ENTRY = /^templates\[.*\.palette/;

it('refuses a deposit of the ground cover that a site lays or a building stamps', () => {
  const sources: ContentSource[] = structuredClone(baseContentSources());
  const documents = sources.map(({ data }) => data as Stamped);
  const layout = documents.flatMap(({ layouts }) => layouts ?? [])[0]!;
  layout.tracks.push({
    points: [
      [0, 0],
      [8, 0],
    ],
    width: 1,
    surface: deposit,
  });
  documents.flatMap(({ templates }) => templates ?? [])[0]!.palette['¤'] = deposit;

  const paths = buildRegistry(sources).issues.map((issue) => issue.path);
  expect(paths.filter((path) => TRACK_SURFACE.test(path))).not.toEqual([]);
  expect(paths.filter((path) => PALETTE_ENTRY.test(path))).not.toEqual([]);
});
