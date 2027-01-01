// Charcoal is compact fuel, never free fuel: what content validation refuses of whatever hands it out.

import { describe, expect, it } from 'vitest';
import {
  BURN,
  CHAR,
  handRecipe,
  KILN,
  kiln,
  LOG,
  PITH,
  plain,
  processorContent,
  processRecipe,
} from './fixtures/processorFixture.ts';

const CLOD = 'charcoal_fixture_clod';

const wood = (burnTimeGameMinutes: number) => ({ fuel: { kind: 'wood', burnTimeGameMinutes } });
const charcoal = (grams: number, burnTimeGameMinutes: number) =>
  plain(CHAR, { weight: grams, fuel: { kind: 'charcoal', burnTimeGameMinutes } });

// Five 100 g logs of 10 minutes make two 100 g char of 6. A pith is heavy enough that the recipe on it never refuses.
const fuels = [plain(LOG, wood(10)), plain(PITH, { weight: 1000, ...wood(100) }), charcoal(100, 6)];

const refusals = (content: NonNullable<Parameters<typeof processorContent>[0]>) =>
  processorContent({ ...content, items: [...fuels, ...(content.items ?? [])] }).issues.map(
    ({ path, message }) => `${path}: ${message}`,
  );

const refusal = (end: string) => [expect.stringContaining(end)];

describe('what may make charcoal', () => {
  it('admits a process that loses mass and burn time', () => {
    expect(refusals({})).toEqual([]);
  });

  it('refuses a result as heavy as its charge', () => {
    // Two 250 g char weigh what five logs do.
    expect(refusals({ items: [charcoal(250, 6)] })).toEqual(refusal('.result: charcoal must weigh less'));
  });

  it('refuses a result that burns as long as its charge', () => {
    expect(refusals({ items: [charcoal(100, 25)] })).toEqual(refusal('.result: charcoal must burn for less'));
  });

  it('counts every input a recipe takes towards what it loses', () => {
    // More than either input alone in mass and burn time, and less than both.
    const both = processRecipe(BURN, {
      components: [[{ item: LOG, count: 1 }], [{ item: PITH, count: 1 }]],
      result: { item: CHAR, count: 1 },
    });
    expect(refusals({ items: [plain(PITH, wood(10)), charcoal(150, 15)], recipes: [both] })).toEqual([]);
  });

  it('holds the leanest alternative of an input to the loss', () => {
    const either = handRecipe('charcoal_fixture_either', {
      components: [
        [
          { item: LOG, count: 5 },
          { item: CLOD, count: 1 },
        ],
      ],
    });
    expect(refusals({ recipes: [either], items: [plain(CLOD, wood(10)), charcoal(200, 6)] })).toEqual(
      refusal('.result: charcoal must weigh less'),
    );
  });

  it('refuses a second route that takes what has no burn time', () => {
    const second = handRecipe('charcoal_fixture_second', { components: [[{ item: CLOD, count: 50 }]] });
    expect(refusals({ recipes: [second], items: [plain(CLOD)] })).toEqual(
      refusal('.components: what makes charcoal takes only fuel'),
    );
  });

  it('refuses charcoal given by anything but a recipe', () => {
    const debris = { ruin: { debris: [{ item: CHAR, count: 1 }] } };
    expect(refusals({ furniture: [kiln(KILN, debris)] })).toEqual(
      refusal('.ruin.debris: only a recipe gives charcoal'),
    );
  });
});
