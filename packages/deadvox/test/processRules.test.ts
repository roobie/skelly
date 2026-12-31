import {
  chargedRecipe,
  processDoneAt,
  processDurationMs,
  processPending,
} from '@skelly/engine/internal/core/processRules.ts';
import { ItemFactory } from '@skelly/engine/internal/core/items.ts';
import { describe, expect, it } from 'vitest';
import { BIG_KILN, BURN, KILN, LOG, PITH, processorContent } from './fixtures/processorFixture.ts';

const { registry } = processorContent();
const burn = registry.recipes.get(BURN)!;
const charge = (...stacks: [string, number][]) => {
  const factory = new ItemFactory();
  return stacks.map(([type, count]) => factory.create(registry, type, count));
};

describe('which recipe a chamber holds the charge of', () => {
  it.each([
    ['the exact charge', KILN, charge([LOG, 5]), BURN],
    ['the charge in two stacks', KILN, charge([LOG, 2], [LOG, 3]), BURN],
    ['less than the charge', KILN, charge([LOG, 4]), undefined],
    ['more than the charge', KILN, charge([LOG, 6]), undefined],
    ['something besides the charge', KILN, charge([LOG, 5], [PITH, 1]), undefined],
    ['nothing', KILN, [], undefined],
    ['the charge in a processor the recipe does not name', BIG_KILN, charge([LOG, 5]), undefined],
  ])('%s', (_, processor, items, recipe) => {
    expect(chargedRecipe(registry, processor, items)?.id).toBe(recipe);
  });
});

describe('when a firing finishes', () => {
  const duration = processDurationMs(burn);

  it('is its duration after it starts, and no instant past what a number keeps', () => {
    expect(processDoneAt(burn, 1000)).toBe(1000 + duration);
    expect(processDoneAt(burn, Number.MAX_SAFE_INTEGER)).toBeUndefined();
  });

  it.each([
    ['due now', 0, false],
    ['overdue', -1, false],
    ['just ahead', 1, true],
    ['the whole duration ahead', duration, true],
    ['further than a firing lasts', duration + 1, false],
  ])('a saved finish %s', (_, ahead, pending) => {
    expect(processPending(burn, 5000 + ahead, 5000)).toBe(pending);
  });
});
