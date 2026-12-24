import assert from 'node:assert/strict';
import { test } from 'node:test';
import { irreversibleItem, reversibleFurniture, reversibleItem } from '../tools/content/lib/selective-composition.ts';

const FRACTIONS = [0.5, 0.75, 1];
const WEAR_RESET_ERROR = /degradable reversible build cannot recover 100%/;
const LOSSY_SALVAGE_ERROR = /strictly lossy/;
const PREEXISTING_DISASSEMBLY_ERROR = /cannot carry intact disassembly/;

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

test('reversibleItem and reversibleFurniture reject lossless wear-reset caused by round and ceil recovery rounding', () => {
  // Batch of 2 consuming 2 planks -> 1 per unit; 1 * 0.75 rounds up to 1, returning all 2 planks across the batch.
  assert.throws(
    () =>
      reversibleItem({
        item: { id: 'rounded_pair', name: 'Rounded pair', category: 'tool', size: [1, 1] },
        recipe: {
          id: 'make_rounded_pair',
          category: 'tools',
          tags: ['wood'],
          resultCount: 2,
          timeGameMinutes: 6,
          skills: { crafting: 0 },
          qualities: {},
        },
        fixedParts: [{ item: 'wooden_plank', count: 2 }],
        degradable: true,
        recovery: {
          timeGameMinutes: 4,
          skill: 'crafting',
          qualities: { hammering: 1 },
          fractions: [0.5, 0.75],
          rounding: 'round',
        },
      }),
    WEAR_RESET_ERROR,
  );

  // Ceil turns 1 * 0.2 into 1, recovering the entire fixed input on a degradable furniture piece.
  assert.throws(
    () =>
      reversibleFurniture({
        furniture: { id: 'ceiled_bench', name: 'Ceiled bench', size: [1, 1, 1], color: '#886644' },
        recipe: {
          id: 'build_ceiled_bench',
          category: 'fixtures',
          tags: ['wood'],
          placementReviewOrder: 'review-first',
          timeGameMinutes: 8,
          skills: { crafting: 0 },
          qualities: { hammering: 1 },
        },
        fixedParts: [{ item: 'wooden_plank', count: 1 }],
        recovery: {
          timeGameMinutes: 4,
          skill: 'crafting',
          qualities: { hammering: 1 },
          fractions: [0.1, 0.2],
          rounding: 'ceil',
        },
      }),
    WEAR_RESET_ERROR,
  );

  // When rounded recovery stays strictly below input (round(3 * 0.6) = 2 < 3), the degradable build is admitted.
  const admitted = reversibleItem({
    item: { id: 'lossy_rounded', name: 'Lossy rounded', category: 'tool', size: [1, 1] },
    recipe: {
      id: 'make_lossy_rounded',
      category: 'tools',
      tags: ['wood'],
      timeGameMinutes: 6,
      skills: { crafting: 0 },
      qualities: {},
    },
    fixedParts: [{ item: 'wooden_plank', count: 3 }],
    degradable: true,
    recovery: {
      timeGameMinutes: 4,
      skill: 'crafting',
      qualities: { hammering: 1 },
      fractions: [0.3, 0.6],
      rounding: 'round',
    },
  });
  assert.equal(admitted.item.disassembly.yields[0]?.rounding, 'round');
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

  // Losing the consumable makes salvage strictly lossy even when fixed parts return in full.
  const losesConsumable = irreversibleItem({
    item: { id: 'taped_planks', name: 'Taped planks', category: 'material', size: [1, 1] },
    recipe: {
      id: 'make_taped_planks',
      category: 'materials',
      tags: ['wood'],
      timeGameMinutes: 6,
      skills: { crafting: 0 },
      qualities: {},
    },
    fixedParts: [{ item: 'wooden_plank', count: 2 }],
    consumables: [{ item: 'duct_tape', count: 1 }],
    salvageTimeGameMinutes: 4,
    salvage: [{ item: 'wooden_plank', count: 2 }],
  });
  assert.deepEqual(losesConsumable.item.salvage, [{ item: 'wooden_plank', count: 2 }]);

  // Returning fixed parts plus consumable dominates the complete selection.
  assert.throws(
    () =>
      irreversibleItem({
        item: { id: 'consumable_cycle', name: 'Consumable cycle', category: 'material', size: [1, 1] },
        recipe: {
          id: 'make_consumable_cycle',
          category: 'materials',
          tags: ['wood'],
          timeGameMinutes: 6,
          skills: { crafting: 0 },
          qualities: {},
        },
        fixedParts: [{ item: 'wooden_plank', count: 2 }],
        consumables: [{ item: 'duct_tape', count: 1 }],
        salvageTimeGameMinutes: 4,
        salvage: [
          { item: 'wooden_plank', count: 2 },
          { item: 'duct_tape', count: 1 },
        ],
      }),
    LOSSY_SALVAGE_ERROR,
  );

  // Dominating any single alternative choice creates a lossless cycle.
  assert.throws(
    () =>
      irreversibleItem({
        item: { id: 'alternative_cycle', name: 'Alternative cycle', category: 'material', size: [1, 1] },
        recipe: {
          id: 'make_alternative_cycle',
          category: 'materials',
          tags: ['wood'],
          timeGameMinutes: 6,
          skills: { crafting: 0 },
          qualities: {},
        },
        fixedParts: [{ item: 'wooden_plank', count: 2 }],
        alternatives: [
          [
            { item: 'rope', count: 1 },
            { item: 'nylon_cord', count: 1 },
          ],
        ],
        salvageTimeGameMinutes: 4,
        salvage: [
          { item: 'wooden_plank', count: 2 },
          { item: 'rope', count: 1 },
        ],
      }),
    LOSSY_SALVAGE_ERROR,
  );

  // Batch-scaled salvage (resultCount * salvage) dominating the complete selection is rejected.
  assert.throws(
    () =>
      irreversibleItem({
        item: { id: 'batch_salvage_cycle', name: 'Batch salvage cycle', category: 'material', size: [1, 1] },
        recipe: {
          id: 'make_batch_salvage_cycle',
          category: 'materials',
          tags: ['wood'],
          resultCount: 2,
          timeGameMinutes: 6,
          skills: { crafting: 0 },
          qualities: {},
        },
        fixedParts: [{ item: 'wooden_plank', count: 2 }],
        consumables: [{ item: 'duct_tape', count: 1 }],
        salvageTimeGameMinutes: 4,
        salvage: [
          { item: 'wooden_plank', count: 1 },
          { item: 'duct_tape', count: 1 },
        ],
      }),
    LOSSY_SALVAGE_ERROR,
  );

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

  assert.throws(
    () =>
      irreversibleItem({
        item: {
          id: 'leaked_disassembly',
          name: 'Leaked disassembly',
          category: 'material',
          size: [1, 1],
          // @ts-expect-error -- verify both compile-time type rejection and runtime guard
          disassembly: {
            timeGameMinutes: 4,
            skill: 'crafting',
            yields: [{ item: 'wood_offcut', count: 1, fractions: FRACTIONS, rounding: 'floor' }],
          },
        },
        recipe: {
          id: 'make_leaked_disassembly',
          category: 'materials',
          tags: ['wood'],
          timeGameMinutes: 6,
          skills: { crafting: 0 },
          qualities: {},
        },
        fixedParts: [{ item: 'wooden_plank', count: 2 }],
        salvageTimeGameMinutes: 4,
        salvage: [{ item: 'wood_offcut', count: 1 }],
      }),
    PREEXISTING_DISASSEMBLY_ERROR,
  );
});
