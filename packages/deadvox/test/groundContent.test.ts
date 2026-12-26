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
  type Profile = SiteGeneration['vegetation']['regionProfiles'][string];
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

  const liquid = {
    pace: [0.8, 0.6, 0.4],
    verticalMetresPerSimSecond: 1,
    eyeClearanceMetres: 0.2,
    surface: { shelf: { brightness: 1.2, pattern: 'rough' }, deep: { brightness: 0.6, pattern: 'none' } },
  } as Block['liquid'];
  const omitting = (id: string): Block => {
    const { rampLength: _stated, ...omitted } = ground(id);
    return omitted as Block;
  };
  const own = (id: string): Block => ground(id, { rampLength: 4, slopesFrom: 'own' });

  /** One profile and the three blocks it names, all of its own; each part left out is sound walkable ground. */
  interface Situation {
    id: string;
    ground?: (id: string) => Block;
    fallback?: (id: string) => Block;
    layer?: (id: string) => Block;
    profile?: (entry: Profile) => void;
  }
  const walkable: Situation = { id: 'fixture_walkable' };
  const omittedLayer: Situation = { id: 'fixture_omitted_layer', layer: omitting };
  const omittedGround: Situation = { id: 'fixture_omitted_ground', ground: omitting };
  const eased: Situation = { id: 'fixture_eased', layer: (id) => ground(id, { rampLength: 4 }) };
  const hollow: Situation = { id: 'fixture_hollow', layer: (id) => ground(id, { solid: false }) };
  const wet: Situation = { id: 'fixture_wet', layer: (id) => ground(id, { liquid }) };
  const ownSlopes: Situation = { id: 'fixture_own_slopes', ground: own, fallback: own, layer: own };
  const noFallback: Situation = {
    id: 'fixture_no_fallback',
    profile: (entry) => {
      entry.mix!.fallback = 'no_such_block';
    },
  };
  const noSurface: Situation = {
    id: 'fixture_no_surface',
    profile: (entry) => {
      entry.surface = undefined;
    },
  };
  const situations = [walkable, omittedLayer, omittedGround, eased, hollow, wet, ownSlopes, noFallback, noSurface];

  /** The base stack with every situation's blocks and profile, built once since a build takes seconds. */
  const buildAll = () => {
    const files = structuredClone(baseContentSources());
    const blocks = (files.find(({ source }) => source === 'natural-blocks.json')!.data as ContentFile).blocks!;
    const { vegetation } = (files.find(({ source }) => source === 'site-generation.json')!.data as ContentFile)
      .siteGeneration![0]!;
    for (const { id, ground: onGround = ground, fallback = ground, layer = ground, profile } of situations) {
      blocks.push(onGround(`${id}_ground`), fallback(`${id}_fallback`), layer(`${id}_layer`));
      const entry = {
        density: 0,
        treeMix: ['young'],
        surface: `${id}_ground`,
        knobs: { density: 0, shapes: [`${id}_marker`] },
        mix: {
          fallback: `${id}_fallback`,
          layers: [
            { coreAbove: 0.6, edgeAbove: 0.5, octaves: 2, seedSalt: 1, surface: `${id}_layer`, wavelengthMetres: 5 },
          ],
          reachMetres: 8,
        },
      } as Profile;
      profile?.(entry);
      vegetation.regionProfiles[id] = entry;
    }
    return issueLines(buildFixtureRegistry(files).issues);
  };
  let built: string[] | undefined;

  const issuesOf = ({ id }: Situation): string[] => {
    built ??= buildAll();
    const named = built.filter((issue) => issue.includes(`.regionProfiles.${id}.`));
    // A profile that never reached the build would be accepted unjudged, so each one asks for a knob shape that is not
    // there, which the pass that judges its mix refuses.
    const judged = named.filter((issue) => issue.endsWith(`no knob shape "${id}_marker"`));
    if (judged.length !== 1) {
      throw new Error(`The build judged no profile ${id}`);
    }
    return named.filter((issue) => !judged.includes(issue));
  };

  it('accept surfaces that walk as the class surface does', () => {
    expect(issuesOf(walkable)).toEqual([]);
  });

  it('read an omitted ramp length and a stated zero as the same hard ground', () => {
    // Once as the mix surface and once as the class surface the mix must keep walkable.
    expect(issuesOf(omittedLayer)).toEqual([]);
    expect(issuesOf(omittedGround)).toEqual([]);
  });

  it.each([
    ['eases rises differently', eased, 'must ease rises'],
    ['is not solid', hollow, 'must be solid'],
    ['is shaped differently', wet, 'must be shaped'],
  ] as const)('refuse a mix surface that %s from the class surface', (_what, situation, message) => {
    expect(issuesOf(situation).filter((issue) => issue.includes(message))).toHaveLength(1);
  });

  it('refuse a different block for ground whose slopes come only from its own block', () => {
    expect(issuesOf(ownSlopes).filter((issue) => issue.includes('only from its own block')).length).toBeGreaterThan(0);
  });

  it('refuse a fallback that is no block', () => {
    expect(issuesOf(noFallback).some((issue) => issue.endsWith('no block "no_such_block"'))).toBe(true);
  });

  it('refuse a mix on a class that names no surface to keep walkable', () => {
    expect(issuesOf(noSurface).some((issue) => issue.includes('a mix lies on the class surface'))).toBe(true);
  });
});
