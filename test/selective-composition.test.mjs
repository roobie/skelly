import assert from 'node:assert/strict';
import { test } from 'node:test';
import { irreversibleItem, reversibleFurniture, reversibleItem } from '../tools/content/lib/selective-composition.ts';

const FRACTIONS = [0.5, 0.75, 1];
const WEAR_RESET_ERROR = /degradable reversible build cannot recover 100%/;
const LOSSY_SALVAGE_ERROR = /strictly lossy/;

test('reversibleItem synchronizes fixed parts, enforces batch per-unit rounding, and excludes alternatives and consumables', () => {
  const { item, recipe } = reversibleItem({
    item: { id: 'bracket_pair', name: 'Bracket pair', category: 'material', size: [1, 1] },
    recipe: {
      id: 'make_bracket_pair',
      category: 'materials',
      tags: ['metal'],
      resultCount: 2,
      timeGameMinutes: 8,
      skills: { crafting: 0 },
      qualities: { hammering: 1 },
    },
    fixedParts: [
      { item: 'scrap_metal', count: 5 },
      { item: 'nails', count: 4, recoverable: 3 },
    ],
    alternatives: [
      [
        { item: 'rope', count: 1 },
        { item: 'nylon_cord', count: 1 },
      ],
    ],
    consumables: [{ item: 'duct_tape', count: 1 }],
    degradable: true,
    recovery: {
      timeGameMinutes: 4,
      skill: 'crafting',
      qualities: { screwing: 1 },
      fractions: FRACTIONS,
      rounding: 'floor',
    },
  });

  assert.deepEqual(recipe.result, { item: 'bracket_pair', count: 2 });
  assert.equal(recipe.components.length, 4);
  assert.deepEqual(item.disassembly, {
    timeGameMinutes: 4,
    skill: 'crafting',
    qualities: { screwing: 1 },
    yields: [
      { item: 'scrap_metal', count: 2, fractions: FRACTIONS, rounding: 'floor' },
      { item: 'nails', count: 1, fractions: FRACTIONS, rounding: 'floor' },
    ],
  });
});

test('reversibleItem and reversibleFurniture reject lossless wear-reset on degradable assemblies', () => {
  assert.throws(
    () =>
      reversibleItem({
        item: { id: 'wear_tool', name: 'Wear tool', category: 'tool', size: [1, 2] },
        recipe: {
          id: 'make_wear_tool',
          category: 'tools',
          tags: ['wood'],
          timeGameMinutes: 5,
          skills: { crafting: 0 },
          qualities: {},
        },
        fixedParts: [{ item: 'wooden_plank', count: 2 }],
        degradable: true,
        recovery: {
          timeGameMinutes: 5,
          skill: 'crafting',
          qualities: { hammering: 1 },
          fractions: FRACTIONS,
          rounding: 'floor',
        },
      }),
    WEAR_RESET_ERROR,
  );

  assert.throws(
    () =>
      reversibleFurniture({
        furniture: { id: 'wear_bench', name: 'Wear bench', size: [2, 2, 1], color: '#886644' },
        recipe: {
          id: 'build_wear_bench',
          category: 'fixtures',
          tags: ['wood'],
          placementReviewOrder: 'review-first',
          timeGameMinutes: 10,
          skills: { crafting: 0 },
          qualities: { hammering: 1 },
        },
        fixedParts: [{ item: 'wooden_plank', count: 2 }],
        recovery: {
          timeGameMinutes: 5,
          skill: 'crafting',
          qualities: { hammering: 1 },
          fractions: FRACTIONS,
          rounding: 'floor',
        },
      }),
    WEAR_RESET_ERROR,
  );
});

test('irreversibleItem emits lossy salvage with no disassembly and rejects lossless salvage', () => {
  const { item, recipe } = irreversibleItem({
    item: { id: 'glued_block', name: 'Glued block', category: 'material', size: [1, 1] },
    recipe: {
      id: 'make_glued_block',
      category: 'materials',
      tags: ['wood'],
      timeGameMinutes: 6,
      skills: { crafting: 0 },
      qualities: {},
    },
    fixedParts: [{ item: 'wooden_plank', count: 2 }],
    consumables: [{ item: 'duct_tape', count: 1 }],
    salvageTimeGameMinutes: 4,
    salvage: [{ item: 'wood_offcut', count: 1 }],
  });

  assert.equal('disassembly' in item, false);
  assert.equal(item.salvageTimeGameMinutes, 4);
  assert.deepEqual(item.salvage, [{ item: 'wood_offcut', count: 1 }]);
  assert.equal(recipe.components.length, 2);

  assert.throws(
    () =>
      irreversibleItem({
        item: { id: 'lossless_salvage', name: 'Lossless salvage', category: 'material', size: [1, 1] },
        recipe: {
          id: 'make_lossless_salvage',
          category: 'materials',
          tags: ['wood'],
          timeGameMinutes: 6,
          skills: { crafting: 0 },
          qualities: {},
        },
        fixedParts: [{ item: 'wooden_plank', count: 2 }],
        salvageTimeGameMinutes: 4,
        salvage: [{ item: 'wooden_plank', count: 2 }],
      }),
    LOSSY_SALVAGE_ERROR,
  );
});
