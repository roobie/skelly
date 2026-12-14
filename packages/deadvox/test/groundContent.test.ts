import type { ContentFile } from '@skelly/engine/content';
import { BLEND_CLASS_LIMIT, blendClasses } from '@skelly/engine/internal/core/softEdge.ts';
import { describe, expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';

// What natural ground content must keep true for the shader and the walking surface to agree with it; the surfaces
// themselves are `packages/mods/skelly.natural-world/natural-blocks.jsonnet`.
const base = baseContentSources();

type Block = NonNullable<ContentFile['blocks']>[number];
type SiteGeneration = NonNullable<ContentFile['siteGeneration']>[number];

/** The base stack with `edit` applied to a copy of the natural blocks and the site generation entry. */
const issuesAfter = (edit: (blocks: Block[], world: SiteGeneration) => void): string[] => {
  const files = structuredClone(base);
  const blocks = (files.find(({ source }) => source === 'natural-blocks.json')!.data as ContentFile).blocks!;
  const world = (files.find(({ source }) => source === 'site-generation.json')!.data as ContentFile)
    .siteGeneration![0]!;
  edit(blocks, world);
  return buildFixtureRegistry(files).issues.map(({ path, message }) => `${path}: ${message}`);
};

const block = (blocks: Block[], id: string): Block => blocks.find((candidate) => candidate.id === id)!;

describe('self-colouring pattern settings', () => {
  it('accepts the stack as authored', () => {
    expect(issuesAfter(() => undefined)).toEqual([]);
  });

  it('compares settings by name, so key order is no difference', () => {
    const issues = issuesAfter((blocks) => {
      const heather = block(blocks, 'rock_heather');
      heather.patternColors = Object.fromEntries(Object.entries(heather.patternColors!).reverse());
    });
    expect(issues).toEqual([]);
  });

  it.each([
    [
      'a colour',
      (heather: Block) => {
        heather.patternColors!.gap = '#123456';
      },
    ],
    [
      'a value',
      (heather: Block) => {
        heather.patternValues!.bloom = 0.01;
      },
    ],
    [
      'the block colour the shader measures shading against',
      (heather: Block) => {
        heather.color = '#101010';
      },
    ],
  ])('refuses blocks of one pattern that differ in %s', (_what, change) => {
    const issues = issuesAfter((blocks) => change(block(blocks, 'rock_heather')));
    expect(issues.filter((issue) => issue.includes('colour and settings must match'))).toHaveLength(1);
  });

  it('refuses a colour the pattern does not name', () => {
    const issues = issuesAfter((blocks) => {
      block(blocks, 'rock').patternColors!.dark = '#000000';
    });
    expect(issues.some((issue) => issue.includes('"rock" blocks need exactly'))).toBe(true);
  });
});

describe('soft borders', () => {
  it('give blocks that draw alike one class, and leave the rest hard', () => {
    const { registry } = buildFixtureRegistry(base);
    const { of } = blendClasses(registry);
    const classOf = (id: string) => of[registry.blockIds.get(id)!]!;
    expect(classOf('heather')).not.toBe(0);
    expect(classOf('heather')).toBe(classOf('rock_heather'));
    expect(classOf('grass')).toBe(classOf('rock_grass'));
    expect(classOf('heather')).not.toBe(classOf('grass'));
    expect(classOf('sand')).toBe(0);
  });

  it('refuse more looks than a word can name', () => {
    const issues = issuesAfter((blocks) => {
      for (let count = 0; count <= BLEND_CLASS_LIMIT; count++) {
        blocks.push({
          id: `fray_${count}`,
          name: 'Fray',
          color: `#0000${count.toString(16).padStart(2, '0')}`,
          material: 'soil',
          solid: true,
          softEdge: true,
        });
      }
    });
    expect(issues.some((issue) => issue.includes('looks may fray'))).toBe(true);
  });
});

describe('cover mixes', () => {
  const rock = (world: SiteGeneration) => world.vegetation.regionProfiles.rock!;

  it('refuse a surface that eases rises differently from the class surface, so a mix never changes the walking ground', () => {
    const issues = issuesAfter((_blocks, world) => {
      rock(world).mix!.layers[0]!.surface = 'heather';
    });
    expect(issues.filter((issue) => issue.includes('must ease rises as the class surface'))).toHaveLength(1);
  });

  it('refuse a fallback that is no block', () => {
    const issues = issuesAfter((_blocks, world) => {
      rock(world).mix!.fallback = 'no_such_block';
    });
    expect(issues.some((issue) => issue.endsWith('no block "no_such_block"'))).toBe(true);
  });

  it('refuse a mix on a class that names no surface to keep walkable', () => {
    const issues = issuesAfter((_blocks, world) => {
      rock(world).surface = undefined;
    });
    expect(issues.some((issue) => issue.includes('a mix lies on the class surface'))).toBe(true);
  });
});
