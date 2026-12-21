import type { ContentFile } from '@skelly/engine/content';
import { PATTERN_SETTINGS } from '@skelly/engine/internal/core/schema/blocks.ts';
import { BLEND_CLASS_LIMIT, blendClasses } from '@skelly/engine/internal/core/softEdge.ts';
import { describe, expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';

// What natural ground content must keep true for the shader and the walking surface to agree with it. Every block,
// profile and setting below is the test's own, so authored content is free to change; the names of a pattern's colours
// come from the schema, which is the contract under test.

type Block = NonNullable<ContentFile['blocks']>[number];
type SiteGeneration = NonNullable<ContentFile['siteGeneration']>[number];

const issueLines = (issues: readonly { path: string; message: string }[]): string[] =>
  issues.map(({ path, message }) => `${path}: ${message}`);

const issuesOfBlocks = (blocks: Block[]): string[] =>
  issueLines(buildFixtureRegistry([{ source: 'fixture-blocks.json', data: { blocks } }]).issues);

/** A block drawn by one of the self-colouring patterns, carrying exactly the settings the schema names for it. */
const unchanged = (): void => undefined;

const patterned = (id: string, pattern: keyof typeof PATTERN_SETTINGS, change: (block: Block) => void = unchanged) => {
  const names = PATTERN_SETTINGS[pattern];
  const block: Block = {
    id,
    name: id,
    color: '#8a7a60',
    solid: true,
    pattern,
    patternColors: Object.fromEntries(names.colors.map((name, at) => [name, `#${(at + 4).toString(16)}0a0c0`])),
    patternValues: Object.fromEntries(names.values.map((name) => [name, 0.5])),
  } as Block;
  change(block);
  return block;
};

describe('self-colouring pattern settings', () => {
  it('compare by name, so key order is no difference', () => {
    const second = patterned('fixture_second', 'rock', (block) => {
      block.patternColors = Object.fromEntries(Object.entries(block.patternColors!).reverse());
    });
    expect(issuesOfBlocks([patterned('fixture_first', 'rock'), second])).toEqual([]);
  });

  it.each([
    [
      'a colour',
      (block: Block) => {
        block.patternColors![PATTERN_SETTINGS.rock.colors[0]] = '#123456';
      },
    ],
    [
      'a value',
      (block: Block) => {
        block.patternValues![PATTERN_SETTINGS.rock.values[0]] = 0.01;
      },
    ],
    [
      'the block colour the shader measures shading against',
      (block: Block) => {
        block.color = '#c0c0c0';
      },
    ],
  ])('refuse blocks of one pattern that differ in %s', (_what, change) => {
    const issues = issuesOfBlocks([
      patterned('fixture_first', 'rock'),
      patterned('fixture_second', 'rock', (block) => {
        change(block);
      }),
    ]);
    expect(issues.filter((issue) => issue.includes('colour and settings must match'))).toHaveLength(1);
  });

  it('refuse a colour the pattern does not name', () => {
    const issues = issuesOfBlocks([
      patterned('fixture_first', 'scree', (block) => {
        block.patternColors!.unnamed = '#000000';
      }),
    ]);
    expect(issues.some((issue) => issue.includes('"scree" blocks need exactly'))).toBe(true);
  });

  it.each([
    ['a self-colouring pattern', (block: Block) => Object.assign(block, { color: '#000000' })],
    ['a soft border', (block: Block) => Object.assign(block, { softEdge: true, pattern: undefined, color: '#000000' })],
  ])('refuse a black base colour, which shading cannot be read back from, for %s', (_what, change) => {
    const issues = issuesOfBlocks([patterned('fixture_dark', 'scree', (block) => change(block))]);
    expect(issues.some((issue) => issue.includes('is black'))).toBe(true);
  });

  it('accept a dark base colour that is not black', () => {
    const issues = issuesOfBlocks([
      patterned('fixture_dim', 'scree', (block) => Object.assign(block, { color: '#1f1f1f' })),
    ]);
    expect(issues.some((issue) => issue.includes('is black'))).toBe(false);
  });
});

describe('soft borders', () => {
  const soft = (id: string, color: string, pattern?: Block['pattern']): Block =>
    ({ id, name: id, color, solid: true, softEdge: true, pattern }) as Block;

  it('give blocks that draw alike one class, and leave the rest hard', () => {
    const { registry } = buildFixtureRegistry([
      {
        source: 'fixture-blocks.json',
        data: {
          blocks: [
            soft('fixture_a', '#808040'),
            soft('fixture_a_twin', '#808040'),
            soft('fixture_b', '#408080'),
            { ...soft('fixture_hard', '#808040'), softEdge: false },
          ],
        },
      },
    ]);
    const { of } = blendClasses(registry);
    const classOf = (id: string) => of[registry.blockIds.get(id)!]!;
    expect(classOf('fixture_a')).not.toBe(0);
    expect(classOf('fixture_a')).toBe(classOf('fixture_a_twin'));
    expect(classOf('fixture_a')).not.toBe(classOf('fixture_b'));
    expect(classOf('fixture_hard')).toBe(0);
  });

  it('refuse more looks than a word can name', () => {
    const blocks = Array.from({ length: BLEND_CLASS_LIMIT + 1 }, (_, count) =>
      soft(`fixture_${count}`, `#00${(count + 8).toString(16)}0c0`),
    );
    expect(issuesOfBlocks(blocks).some((issue) => issue.includes('looks may fray'))).toBe(true);
  });
});

describe('cover mixes', () => {
  const Profile = 'fixture_class';
  const ground = (id: string, change: Partial<Block> = {}): Block =>
    ({
      id,
      name: id,
      color: '#808080',
      material: 'soil',
      solid: true,
      rampLength: 0,
      ...change,
    }) as Block;

  /** The base stack with the test's blocks and one profile of its own, whose mix and surface `profile` shapes. */
  const issuesAfter = (
    blocks: Block[],
    profile: (entry: SiteGeneration['vegetation']['regionProfiles'][string]) => void,
  ): string[] => {
    const files = structuredClone(baseContentSources());
    (files.find(({ source }) => source === 'natural-blocks.json')!.data as ContentFile).blocks!.push(...blocks);
    const world = (files.find(({ source }) => source === 'site-generation.json')!.data as ContentFile)
      .siteGeneration![0]!;
    const entry = {
      density: 0,
      treeMix: ['young'],
      surface: 'fixture_ground',
      mix: {
        fallback: 'fixture_fallback',
        layers: [
          {
            coreAbove: 0.6,
            edgeAbove: 0.5,
            octaves: 2,
            seedSalt: 1,
            surface: 'fixture_layer',
            wavelengthMetres: 5,
          },
        ],
        reachMetres: 8,
      },
    } as SiteGeneration['vegetation']['regionProfiles'][string];
    profile(entry);
    world.vegetation.regionProfiles[Profile] = entry;
    return issueLines(buildFixtureRegistry(files).issues);
  };

  const walkable = [ground('fixture_ground'), ground('fixture_fallback'), ground('fixture_layer')];
  const liquid = {
    pace: [0.8, 0.6, 0.4],
    verticalMetresPerSimSecond: 1,
    eyeClearanceMetres: 0.2,
    surface: { shelf: { brightness: 1.2, pattern: 'rough' }, deep: { brightness: 0.6, pattern: 'none' } },
  } as Block['liquid'];
  const walking = (issues: string[]) => issues.filter((issue) => issue.includes(Profile));

  it('accept surfaces that walk as the class surface does', () => {
    expect(walking(issuesAfter(walkable, unchanged))).toEqual([]);
  });

  it('read an omitted ramp length and a stated zero as the same hard ground', () => {
    const omitting = (id: string): Block => {
      const { rampLength: _stated, ...omitted } = ground(id);
      return omitted as Block;
    };
    // Once as the mix surface and once as the class surface the mix must keep walkable.
    expect(walking(issuesAfter([walkable[0]!, walkable[1]!, omitting('fixture_layer')], unchanged))).toEqual([]);
    expect(walking(issuesAfter([omitting('fixture_ground'), walkable[1]!, walkable[2]!], unchanged))).toEqual([]);
  });

  it.each([
    ['eases rises differently', { rampLength: 4 }, 'must ease rises'],
    ['is not solid', { solid: false }, 'must be solid'],
    ['is shaped differently', { liquid }, 'must be shaped'],
  ] as const)('refuse a mix surface that %s from the class surface', (_what, change, message) => {
    const issues = issuesAfter([...walkable.slice(0, 2), ground('fixture_layer', change)], unchanged);
    expect(walking(issues).filter((issue) => issue.includes(message))).toHaveLength(1);
  });

  it('refuse a different block for ground whose slopes come only from its own block', () => {
    const own = (id: string) => ground(id, { rampLength: 4, slopesFrom: 'own' });
    const issues = issuesAfter([own('fixture_ground'), own('fixture_fallback'), own('fixture_layer')], unchanged);
    expect(walking(issues).filter((issue) => issue.includes('only from its own block')).length).toBeGreaterThan(0);
  });

  it('refuse a fallback that is no block', () => {
    const issues = issuesAfter(walkable, (entry) => {
      entry.mix!.fallback = 'no_such_block';
    });
    expect(issues.some((issue) => issue.endsWith('no block "no_such_block"'))).toBe(true);
  });

  it('refuse a mix on a class that names no surface to keep walkable', () => {
    const issues = issuesAfter(walkable, (entry) => {
      entry.surface = undefined;
    });
    expect(issues.some((issue) => issue.includes('a mix lies on the class surface'))).toBe(true);
  });
});
