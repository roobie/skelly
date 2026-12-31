import { describe, expect, it } from 'vitest';
import { medium, withBlocks } from './liquidSourceBlockFixture.ts';

const issuesFor = (over: Parameters<typeof medium>[1]) => withBlocks([medium('fixture_medium', over)]).issues;

describe('a block that declares a collectible liquid', () => {
  it('accepts a see-through passable medium, declared or unmarked', () => {
    expect(issuesFor({ collectsLiquid: 'fixture_brew' })).toEqual([]);
    expect(issuesFor({})).toEqual([]);
  });

  it.each([
    ['names no loaded liquid', { collectsLiquid: 'fixture_absent' }],
    ['is no liquid medium', { collectsLiquid: 'fixture_brew', liquid: undefined }],
    ['stops the body', { collectsLiquid: 'fixture_brew', solid: true }],
    ['stops sight', { collectsLiquid: 'fixture_brew', opaque: true }],
    [
      'draws a shape inside its cell',
      { collectsLiquid: 'fixture_brew', fencePosts: { widthBlocks: 0.1, spacingBlocks: 1 } },
    ],
  ])('is refused when the block %s', (_, over) => {
    expect(issuesFor(over)).toEqual([expect.objectContaining({ path: expect.stringContaining('.collectsLiquid') })]);
  });
});
