import { authoringIssues } from '@skelly/engine/content';
import { addFactoryCreatedItems, MAX_DEFAULT_FITTED_NODES } from '@skelly/engine/internal/core/items.ts';
import { reversibleFamilyIssues } from '@skelly/engine/internal/core/reversibleFamilies.ts';
import { describe, expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { baseRegistry as cloneBaseRegistry, overlayContent } from './baseRegistry.ts';
import { buildFixtureRegistry as buildRegistry, FIXTURE_MATERIAL, fixtureBreach } from './economyFixtures.ts';
import { baseSupport, checkReversibleFamily, defaultAttachmentFixture } from './fixtures/reversibleFamilyFixtures.ts';

const base = baseContentSources();
const baseRegistry = cloneBaseRegistry();

describe('reversible family authoring checks', () => {
  it('keeps reversible-family checks in authoringIssues, not buildRegistry, and rejects lossless wear/burn reset', () => {
    const toolLoop = checkReversibleFamily({
      items: [
        {
          id: 'fixture_kit',
          name: 'Fixture kit',
          category: 'tool',
          weight: 200,
          size: [1, 1],
          tool: { qualities: { wrenching: 1 } },
          disassembly: {
            timeGameMinutes: 5,
            skill: 'crafting',
            yields: [
              { item: 'part_a', count: 1, fractions: [0.5, 1], rounding: 'floor' },
              { item: 'fastener', count: 2, fractions: [0.5, 1], rounding: 'floor' },
            ],
          },
        },
      ],
      recipes: [
        {
          id: 'make_fixture_kit',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_kit', count: 1 },
          timeGameMinutes: 5,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'part_a', count: 1 }], [{ item: 'fastener', count: 2 }]],
        },
      ],
    });
    expect(toolLoop.buildIssues).toEqual([]);
    expect(toolLoop.authoring).toEqual([
      expect.objectContaining({
        path: 'recipes[0].result',
        message: expect.stringContaining('lossless wear or charge reset'),
      }),
    ]);

    const burnLoop = checkReversibleFamily({
      items: [
        {
          id: 'fixture_flare',
          name: 'Fixture flare',
          category: 'light',
          weight: 100,
          size: [1, 1],
          light: { radius: 4, seenFrom: 20, color: '#ffffff', intensity: 1, burnTimeGameHours: 2 },
          disassembly: {
            timeGameMinutes: 5,
            skill: 'crafting',
            yields: [{ item: 'part_a', count: 1, fractions: [0.5, 1], rounding: 'floor' }],
          },
        },
      ],
      recipes: [
        {
          id: 'make_fixture_flare',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_flare', count: 1 },
          timeGameMinutes: 5,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'part_a', count: 1 }]],
        },
      ],
    });
    expect(burnLoop.buildIssues).toEqual([]);
    expect(burnLoop.authoring.map(({ message }) => message)).toEqual([
      expect.stringContaining('lossless wear or charge reset'),
    ]);

    const lossyTool = checkReversibleFamily({
      items: [
        {
          id: 'fixture_lossy_kit',
          name: 'Fixture lossy kit',
          category: 'tool',
          weight: 200,
          size: [1, 1],
          tool: { qualities: { wrenching: 1 } },
          disassembly: {
            timeGameMinutes: 5,
            skill: 'crafting',
            yields: [
              { item: 'part_a', count: 1, fractions: [0.5, 1], rounding: 'floor' },
              { item: 'fastener', count: 1, fractions: [0.5, 1], rounding: 'floor' },
            ],
          },
        },
      ],
      recipes: [
        {
          id: 'make_fixture_lossy_kit',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_lossy_kit', count: 1 },
          timeGameMinutes: 5,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'part_a', count: 1 }], [{ item: 'fastener', count: 2 }]],
        },
      ],
    });
    expect(lossyTool.buildIssues).toEqual([]);
    expect(lossyTool.authoring).toEqual([]);
  });

  it('catches batch per-unit rounding inflation that turns a degradable batch lossless', () => {
    const batchInflation = checkReversibleFamily({
      items: [
        {
          id: 'fixture_paired_tool',
          name: 'Fixture paired tool',
          category: 'tool',
          weight: 100,
          size: [1, 1],
          tool: { qualities: { wrenching: 1 } },
          disassembly: {
            timeGameMinutes: 5,
            skill: 'crafting',
            yields: [
              // Per unit: ceil(2 * 0.6) = 2; across batch count 2 => 4 === 4 fasteners, and 2 * 1 = 2 === 2 part_a.
              { item: 'part_a', count: 1, fractions: [0.5, 1], rounding: 'floor' },
              { item: 'fastener', count: 2, fractions: [0.5, 0.6], rounding: 'ceil' },
            ],
          },
        },
      ],
      recipes: [
        {
          id: 'make_fixture_paired_tool',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_paired_tool', count: 2 },
          timeGameMinutes: 5,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'part_a', count: 2 }], [{ item: 'fastener', count: 4 }]],
        },
      ],
    });
    expect(batchInflation.buildIssues).toEqual([]);
    expect(batchInflation.authoring.map(({ message }) => message)).toEqual([
      expect.stringContaining('lossless wear or charge reset'),
    ]);
  });

  it('catches alternative-substitution loops within a recipe', () => {
    const altSub = checkReversibleFamily({
      items: [
        {
          id: 'fixture_strap',
          name: 'Fixture strap',
          category: 'misc',
          weight: 50,
          size: [1, 1],
          disassembly: {
            timeGameMinutes: 5,
            skill: 'crafting',
            yields: [{ item: 'part_b', count: 1, fractions: [0.5, 1], rounding: 'floor' }],
          },
        },
      ],
      recipes: [
        {
          id: 'make_fixture_strap',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_strap', count: 1 },
          timeGameMinutes: 5,
          skills: { crafting: 0 },
          qualities: {},
          components: [
            [
              { item: 'part_a', count: 1 },
              { item: 'part_b', count: 1 },
            ],
            [{ item: 'fastener', count: 1 }],
          ],
        },
      ],
    });
    expect(altSub.buildIssues).toEqual([]);
    expect(altSub.authoring.map(({ message }) => message)).toEqual([expect.stringContaining('alternative')]);
  });

  it('catches replenishable-input charge resets', () => {
    const cellReset = checkReversibleFamily({
      items: [
        {
          id: 'fixture_pack',
          name: 'Fixture pack',
          category: 'misc',
          weight: 100,
          size: [1, 1],
          disassembly: {
            timeGameMinutes: 5,
            skill: 'crafting',
            yields: [{ item: 'cell', count: 1, fractions: [0.5, 1], rounding: 'floor' }],
          },
        },
      ],
      recipes: [
        {
          id: 'make_fixture_pack',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_pack', count: 1 },
          timeGameMinutes: 5,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'cell', count: 1 }], [{ item: 'fastener', count: 1 }]],
        },
      ],
    });
    expect(cellReset.buildIssues).toEqual([]);
    expect(cellReset.authoring.map(({ message }) => message)).toEqual([expect.stringContaining('replenishable')]);
  });

  it('catches destructive salvage that dominates intact disassembly', () => {
    const salvageBeatsDisassembly = checkReversibleFamily({
      items: [
        {
          id: 'fixture_dual',
          name: 'Fixture dual',
          category: 'misc',
          weight: 100,
          size: [1, 1],
          disassembly: {
            timeGameMinutes: 5,
            skill: 'crafting',
            yields: [{ item: 'part_a', count: 1, fractions: [0.5, 1], rounding: 'floor' }],
          },
          salvageTimeGameMinutes: 5,
          salvage: [{ item: 'part_a', count: 1 }],
        },
      ],
    });
    expect(salvageBeatsDisassembly.buildIssues).toEqual([]);
    expect(salvageBeatsDisassembly.authoring.map(({ path }) => path)).toEqual(['items[0].salvage']);
  });

  it('catches lossless boarding round-trips', () => {
    const losslessBoarding = checkReversibleFamily({
      boardings: [
        {
          id: 'fixture_boarding',
          name: 'Fixture boarding',
          fits: 'door',
          color: '#aa8855',
          thicknessBlocks: 0.1,
          boards: [{ from: 0.2, height: 0.2 }],
          takeApart: {
            timeGameMinutes: 5,
            skill: 'crafting',
            yields: [
              { item: 'part_a', count: 2, fractions: [0.5, 1], rounding: 'floor' },
              { item: 'fastener', count: 4, fractions: [0.5, 1], rounding: 'floor' },
            ],
          },
        },
      ],
      recipes: [
        {
          id: 'place_fixture_boarding',
          category: 'materials',
          tags: [],
          searchTerms: [],
          placementReviewOrder: 'spot-first',
          result: { boarding: 'fixture_boarding', count: 1 },
          timeGameMinutes: 5,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'part_a', count: 2 }], [{ item: 'fastener', count: 4 }]],
        },
      ],
    });
    expect(losslessBoarding.buildIssues).toEqual([]);
    expect(losslessBoarding.authoring.map(({ message }) => message)).toEqual([
      expect.stringContaining('lossless wear or charge reset'),
    ]);
  });

  it('admits bounded exchanges and passes on base content', () => {
    const bounded = checkReversibleFamily({
      items: [
        {
          id: 'fixture_bundle',
          name: 'Fixture bundle',
          category: 'material',
          weight: 50,
          size: [1, 1],
          disassembly: {
            timeGameMinutes: 5,
            skill: 'crafting',
            yields: [
              { item: 'fastener', count: 2, fractions: [0.5, 1], rounding: 'floor' },
              { item: 'part_a', count: 1, fractions: [0.5, 1], rounding: 'floor' },
            ],
          },
        },
      ],
      recipes: [
        {
          id: 'assemble_fixture_bundle',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_bundle', count: 2 },
          timeGameMinutes: 5,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fastener', count: 5 }], [{ item: 'part_a', count: 1 }]],
        },
      ],
    });
    expect(bounded.buildIssues).toEqual([]);
    expect(bounded.authoring).toEqual([]);
    expect(reversibleFamilyIssues(baseRegistry)).toEqual([]);
  });

  it('catches degradable input wear resets through non-degradable wrappers', () => {
    // Plain non-degradable wrapper around a worn knife returns a fresh knife at condition 1.
    const degradableInput = checkReversibleFamily({
      items: [
        {
          id: 'fixture_knife',
          name: 'Fixture knife',
          category: 'tool',
          weight: 100,
          size: [1, 2],
          tool: { qualities: { cutting: 1 } },
        },
        {
          id: 'fixture_plain_bundle',
          name: 'Fixture plain bundle',
          category: 'material',
          weight: 100,
          size: [1, 2],
          disassembly: {
            timeGameMinutes: 2,
            skill: 'crafting',
            yields: [{ item: 'fixture_knife', count: 1, fractions: [0.5, 1], rounding: 'floor' }],
          },
        },
      ],
      recipes: [
        {
          id: 'wrap_fixture_knife',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_plain_bundle', count: 1 },
          timeGameMinutes: 2,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_knife', count: 1 }]],
        },
      ],
    });
    expect(degradableInput.buildIssues).toEqual([]);
    expect(degradableInput.authoring.map(({ message }) => message)).toEqual([expect.stringContaining('lossless')]);
  });

  it('catches factory-installed comesWith regeneration resets', () => {
    // Consuming an empty comesWith device and regenerating it via disassembly mints a fresh fitted cell.
    const comesWithRegen = checkReversibleFamily({
      items: [
        {
          id: 'fixture_device',
          name: 'Fixture device',
          category: 'light',
          weight: 100,
          size: [1, 2],
          consumableSlot: { accepts: ['cell'], comesWith: 'cell', swapSimSeconds: 1, drainPerGameHour: 1 },
        },
        {
          id: 'fixture_rig',
          name: 'Fixture rig',
          category: 'misc',
          weight: 120,
          size: [1, 2],
          disassembly: {
            timeGameMinutes: 3,
            skill: 'crafting',
            yields: [{ item: 'fixture_device', count: 1, fractions: [0.5, 1], rounding: 'floor' }],
          },
        },
      ],
      recipes: [
        {
          id: 'make_fixture_rig',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_rig', count: 1 },
          timeGameMinutes: 3,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_device', count: 1 }], [{ item: 'fastener', count: 1 }]],
        },
      ],
    });
    expect(comesWithRegen.buildIssues).toEqual([]);
    expect(comesWithRegen.authoring.map(({ message }) => message)).toEqual([expect.stringContaining('replenishable')]);
  });

  it('catches non-in-place unpack resets for replenishable inputs', () => {
    // Packaging a depleted cell and unpacking it non-in-place creates a fresh full cell.
    const unpackCellReset = checkReversibleFamily({
      items: [
        {
          id: 'fixture_cell_box',
          name: 'Fixture cell box',
          category: 'misc',
          weight: 50,
          size: [1, 1],
          unpack: { item: 'cell', count: 1, simSeconds: 1 },
        },
      ],
      recipes: [
        {
          id: 'pack_fixture_cell',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_cell_box', count: 1 },
          timeGameMinutes: 2,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'cell', count: 1 }], [{ item: 'fastener', count: 1 }]],
        },
      ],
    });
    expect(unpackCellReset.buildIssues).toEqual([]);
    expect(unpackCellReset.authoring.map(({ message }) => message)).toEqual([expect.stringContaining('replenishable')]);
  });

  it('catches mixed-batch route splits across distinct output units', () => {
    // 1 part_a + 1 part_b -> 2 degradable tools; disassembly gives 1 part_a, salvage gives 1 part_b.
    // Neither route alone covers both inputs and neither dominates the other, but 1 disassembly + 1 salvage resets wear.
    const mixedBatch = checkReversibleFamily({
      items: [
        {
          id: 'fixture_split_tool',
          name: 'Fixture split tool',
          category: 'tool',
          weight: 100,
          size: [1, 1],
          tool: { qualities: { wrenching: 1 } },
          disassembly: {
            timeGameMinutes: 3,
            skill: 'crafting',
            yields: [{ item: 'part_a', count: 1, fractions: [0.5, 1], rounding: 'floor' }],
          },
          salvageTimeGameMinutes: 3,
          salvage: [{ item: 'part_b', count: 1 }],
        },
      ],
      recipes: [
        {
          id: 'make_fixture_split_tool',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_split_tool', count: 2 },
          timeGameMinutes: 5,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'part_a', count: 1 }], [{ item: 'part_b', count: 1 }]],
        },
      ],
    });
    expect(mixedBatch.buildIssues).toEqual([]);
    expect(mixedBatch.authoring.map(({ message }) => message)).toEqual([
      expect.stringContaining('disassembly + salvage'),
    ]);
  });

  it('bounds disassembly recovery checks by attainable tool quality levels', () => {
    // Tool bonus requiring level 3 does not flag when only a level-1 provider exists, and flags once level 3 exists.
    const bonusCase = (providerLevel: number) =>
      checkReversibleFamily({
        items: [
          {
            id: 'fixture_driver',
            name: 'Fixture driver',
            category: 'tool',
            weight: 100,
            size: [1, 1],
            tool: { qualities: { screwing: providerLevel } },
          },
          {
            id: 'fixture_gizmo',
            name: 'Fixture gizmo',
            category: 'tool',
            weight: 100,
            size: [1, 1],
            tool: { qualities: { wrenching: 1 } },
            disassembly: {
              timeGameMinutes: 3,
              skill: 'crafting',
              yields: [
                {
                  item: 'part_a',
                  count: 2,
                  fractions: [0.25, 0.5],
                  rounding: 'floor',
                  toolModifier: { quality: 'screwing', bonusByLevel: [0, 0.25, 0.5] },
                },
              ],
            },
          },
        ],
        recipes: [
          {
            id: 'make_fixture_gizmo',
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { item: 'fixture_gizmo', count: 1 },
            timeGameMinutes: 3,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'part_a', count: 2 }]],
          },
        ],
      });
    expect(bonusCase(1).buildIssues).toEqual([]);
    expect(bonusCase(1).authoring).toEqual([]);
    expect(bonusCase(3).buildIssues).toEqual([]);
    expect(bonusCase(3).authoring.map(({ message }) => message)).toEqual([
      expect.stringContaining('lossless wear or charge reset'),
    ]);
  });

  it('catches cross-recipe alternative substitution across a producing family while admitting shared intact outputs', () => {
    const familyCase = (intactYieldItem: 'part_a' | 'fastener') =>
      checkReversibleFamily({
        items: [
          {
            id: 'fixture_family_strap',
            name: 'Fixture family strap',
            category: 'misc',
            weight: 50,
            size: [1, 1],
            disassembly: {
              timeGameMinutes: 3,
              skill: 'crafting',
              yields: [{ item: intactYieldItem, count: 1, fractions: [0.5, 1], rounding: 'floor' }],
            },
          },
        ],
        recipes: [
          {
            id: 'make_strap_from_a',
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { item: 'fixture_family_strap', count: 1 },
            timeGameMinutes: 3,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'part_a', count: 1 }], [{ item: 'fastener', count: 1 }]],
          },
          {
            id: 'make_strap_from_b',
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { item: 'fixture_family_strap', count: 1 },
            timeGameMinutes: 3,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'part_b', count: 1 }], [{ item: 'fastener', count: 1 }]],
          },
        ],
      });

    const crossSub = familyCase('part_a');
    expect(crossSub.buildIssues).toEqual([]);
    expect(crossSub.authoring).toEqual([
      expect.objectContaining({
        path: 'recipes[1].components',
        message: expect.stringContaining('alternative'),
      }),
    ]);

    const sharedOutput = familyCase('fastener');
    expect(sharedOutput.buildIssues).toEqual([]);
    expect(sharedOutput.authoring).toEqual([]);
  });

  it('catches large-batch and repeated single-unit mixed-route wear resets without search-limit bypass', () => {
    // 200 A + 1 B + 1 C -> 202 degradable tools; splitting 200 disassembly / 1 salvage / 1 unpack restores every input.
    const largeBatch = checkReversibleFamily({
      items: [
        {
          id: 'fixture_large_split',
          name: 'Fixture large split',
          category: 'tool',
          weight: 100,
          size: [1, 1],
          tool: { qualities: { wrenching: 1 } },
          disassembly: {
            timeGameMinutes: 3,
            skill: 'crafting',
            yields: [{ item: 'part_a', count: 1, fractions: [0.5, 1], rounding: 'floor' }],
          },
          salvageTimeGameMinutes: 3,
          salvage: [{ item: 'part_b', count: 1 }],
          unpack: { item: 'fastener', count: 1, simSeconds: 1 },
        },
      ],
      recipes: [
        {
          id: 'make_large_split',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_large_split', count: 202 },
          timeGameMinutes: 5,
          skills: { crafting: 0 },
          qualities: {},
          components: [
            [{ item: 'part_a', count: 200 }],
            [{ item: 'part_b', count: 1 }],
            [{ item: 'fastener', count: 1 }],
          ],
        },
      ],
    });
    expect(largeBatch.buildIssues).toEqual([]);
    expect(largeBatch.authoring.map(({ message }) => message)).toEqual([
      expect.stringContaining('lossless wear or charge reset'),
    ]);

    // 1 A + 1 B -> 1 degradable tool; disassembly returns 2 A, salvage returns 2 B.
    // Crafting twice, disassembling one and salvaging the other restores all inputs at zero net material gain.
    const repeatedSingle = checkReversibleFamily({
      items: [
        {
          id: 'fixture_repeat_split',
          name: 'Fixture repeat split',
          category: 'tool',
          weight: 100,
          size: [1, 1],
          tool: { qualities: { wrenching: 1 } },
          disassembly: {
            timeGameMinutes: 3,
            skill: 'crafting',
            yields: [{ item: 'part_a', count: 2, fractions: [0.5, 1], rounding: 'floor' }],
          },
          salvageTimeGameMinutes: 3,
          salvage: [{ item: 'part_b', count: 2 }],
        },
      ],
      recipes: [
        {
          id: 'make_repeat_split',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_repeat_split', count: 1 },
          timeGameMinutes: 5,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'part_a', count: 1 }], [{ item: 'part_b', count: 1 }]],
        },
      ],
    });
    expect(repeatedSingle.buildIssues).toEqual([]);
    expect(repeatedSingle.authoring.map(({ message }) => message)).toEqual([
      expect.stringContaining('disassembly + salvage'),
    ]);
  });

  it('catches default firearm attachment conservation gain', () => {
    const { attachmentItem, validCategory, civilianRifle } = defaultAttachmentFixture(baseRegistry);
    const gunSource = 'fixture-default-attachment-loop.json';
    const gunBuild = buildRegistry([
      ...base,
      {
        source: gunSource,
        data: {
          items: [civilianRifle],
          itemEconomy: [{ id: civilianRifle.id, usage: [], tiers: [], notLoot: true }],
          recipes: [
            {
              id: 'fixture_print_gun_from_sight',
              category: validCategory,
              tags: [],
              searchTerms: [],
              result: { item: civilianRifle.id, count: 1 },
              timeGameMinutes: 5,
              skills: { crafting: 0 },
              qualities: {},
              components: [[{ item: attachmentItem.id, count: 1 }]],
            },
          ],
        },
      },
    ]);
    expect(gunBuild.issues.filter((issue) => issue.source === gunSource)).toEqual([
      expect.objectContaining({ message: expect.stringContaining('more material than it consumes') }),
    ]);
  });

  it('catches default firearm attachment wear resets on an admitted recipe', () => {
    const { firearmWithDefaults, validCategory, civilianRifle } = defaultAttachmentFixture(baseRegistry);
    const expected = new Map<string, bigint>();
    addFactoryCreatedItems(baseRegistry, expected, firearmWithDefaults.id, 1);
    const components = [...expected].map(([id, count]) => [
      { item: id === firearmWithDefaults.id ? civilianRifle.id : id, count: Number(count) },
    ]);
    const resetSource = 'fixture-default-attachment-reset.json';
    const gunResetBuild = buildRegistry([
      ...base,
      {
        source: resetSource,
        data: {
          items: [civilianRifle],
          itemEconomy: [{ id: civilianRifle.id, usage: [], tiers: [], notLoot: true }],
          recipes: [
            {
              id: 'fixture_refresh_gun_with_defaults',
              category: validCategory,
              tags: [],
              searchTerms: [],
              result: { item: civilianRifle.id, count: 1 },
              timeGameMinutes: 5,
              skills: { crafting: 0 },
              qualities: {},
              components,
            },
          ],
        },
      },
    ]);
    expect(gunResetBuild.issues).toEqual([]);
    expect(authoringIssues(gunResetBuild.registry)).toContainEqual(
      expect.objectContaining({
        source: resetSource,
        message: expect.stringContaining('lossless wear or charge reset'),
      }),
    );
  });

  it('rejects stacking items with per-instance fitted slots', () => {
    const stackedDevice = checkReversibleFamily({
      items: [
        {
          id: 'fixture_stacked_device',
          name: 'Fixture stacked device',
          category: 'light',
          weight: 100,
          size: [1, 1],
          stack: 2,
          consumableSlot: { accepts: ['cell'], comesWith: 'cell', swapSimSeconds: 1, drainPerGameHour: 1 },
        },
        {
          id: 'fixture_stockpiled_device',
          name: 'Fixture stockpiled device',
          category: 'light',
          weight: 100,
          size: [1, 1],
          stockpileStack: 2,
          consumableSlot: { accepts: ['cell'], comesWith: 'cell', swapSimSeconds: 1, drainPerGameHour: 1 },
        },
      ],
    });
    expect(stackedDevice.buildIssues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'items[0].stack',
          message: expect.stringContaining('cannot stack'),
        }),
        expect.objectContaining({
          path: 'items[1].stockpileStack',
          message: expect.stringContaining('cannot stack'),
        }),
      ]),
    );
  });

  it('counts factory-created fitted children per instance on admitted items', () => {
    const singleBuilt = buildRegistry([
      baseSupport,
      {
        source: 'fixture-admitted-fitted-count.json',
        data: {
          items: [
            {
              id: 'fixture_single_device',
              name: 'Fixture single device',
              category: 'light',
              weight: 100,
              size: [1, 1],
              consumableSlot: { accepts: ['cell'], comesWith: 'cell', swapSimSeconds: 1, drainPerGameHour: 1 },
            },
          ],
        },
      },
    ]);
    expect(singleBuilt.issues).toEqual([]);
    const createdDevices = new Map<string, bigint>();
    addFactoryCreatedItems(singleBuilt.registry, createdDevices, 'fixture_single_device', 3);
    expect(createdDevices).toEqual(
      new Map<string, bigint>([
        ['fixture_single_device', 3n],
        ['cell', 3n],
      ]),
    );
    const createdParts = new Map<string, bigint>();
    addFactoryCreatedItems(singleBuilt.registry, createdParts, 'part_a', 3);
    expect(createdParts).toEqual(new Map<string, bigint>([['part_a', 3n]]));
  });

  it('catches direct self-craft wear resets without recovery routes', () => {
    const selfCraft = checkReversibleFamily({
      items: [
        {
          id: 'fixture_worn_wrench',
          name: 'Fixture worn wrench',
          category: 'tool',
          weight: 100,
          size: [1, 1],
          tool: { qualities: { wrenching: 1 } },
        },
      ],
      recipes: [
        {
          id: 'recondition_fixture_wrench',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_worn_wrench', count: 1 },
          timeGameMinutes: 5,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_worn_wrench', count: 1 }]],
        },
      ],
    });
    expect(selfCraft.buildIssues).toEqual([]);
    expect(selfCraft.authoring.map(({ message }) => message)).toEqual([
      expect.stringContaining('lossless wear or charge reset'),
    ]);
  });

  it('catches cross-recipe wear resets across multiple producing recipes', () => {
    const crossRecipe = checkReversibleFamily({
      items: [
        {
          id: 'fixture_cross_wrench',
          name: 'Fixture cross wrench',
          category: 'tool',
          weight: 100,
          size: [1, 1],
          tool: { qualities: { wrenching: 1 } },
          salvageTimeGameMinutes: 3,
          salvage: [
            { item: 'part_a', count: 1 },
            { item: 'part_b', count: 1 },
          ],
        },
      ],
      recipes: [
        {
          id: 'make_cross_wrench_a',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_cross_wrench', count: 1 },
          timeGameMinutes: 5,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'part_a', count: 2 }]],
        },
        {
          id: 'make_cross_wrench_b',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_cross_wrench', count: 1 },
          timeGameMinutes: 5,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'part_b', count: 2 }]],
        },
      ],
    });
    expect(crossRecipe.buildIssues).toEqual([]);
    expect(crossRecipe.authoring.map(({ message }) => message)).toEqual([
      expect.stringContaining('lossless wear or charge reset'),
    ]);
  });

  it('catches direct and nested-package replenishable resets', () => {
    const directCell = checkReversibleFamily({
      recipes: [
        {
          id: 'refresh_fixture_cell',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'cell', count: 1 },
          timeGameMinutes: 3,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'cell', count: 1 }], [{ item: 'fastener', count: 1 }]],
        },
      ],
    });
    expect(directCell.buildIssues).toEqual([]);
    expect(directCell.authoring.map(({ message }) => message)).toEqual([expect.stringContaining('replenishable')]);

    // Lossy craft -> outer package -> inner package -> fresh cell still regenerates the depleted cell.
    const nestedCell = checkReversibleFamily({
      items: [
        {
          id: 'fixture_inner_cell_pkg',
          name: 'Fixture inner cell pkg',
          category: 'misc',
          weight: 50,
          size: [1, 1],
          unpack: { item: 'cell', count: 1, simSeconds: 1 },
        },
        {
          id: 'fixture_outer_cell_pkg',
          name: 'Fixture outer cell pkg',
          category: 'misc',
          weight: 60,
          size: [1, 1],
          unpack: { item: 'fixture_inner_cell_pkg', count: 1, simSeconds: 1 },
        },
      ],
      recipes: [
        {
          id: 'pack_nested_cell',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_outer_cell_pkg', count: 1 },
          timeGameMinutes: 3,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'cell', count: 1 }], [{ item: 'fastener', count: 1 }]],
        },
      ],
    });
    expect(nestedCell.buildIssues).toEqual([]);
    expect(nestedCell.authoring.map(({ message }) => message)).toEqual([expect.stringContaining('replenishable')]);
  });

  it('catches nested-package alternative substitution', () => {
    // Lossy craft [part_a | part_b] + fastener -> outer package -> inner package -> part_a still allows substitution.
    const nestedAlt = checkReversibleFamily({
      items: [
        {
          id: 'fixture_inner_alt_pkg',
          name: 'Fixture inner alt pkg',
          category: 'misc',
          weight: 50,
          size: [1, 1],
          unpack: { item: 'part_a', count: 1, simSeconds: 1 },
        },
        {
          id: 'fixture_outer_alt_pkg',
          name: 'Fixture outer alt pkg',
          category: 'misc',
          weight: 60,
          size: [1, 1],
          unpack: { item: 'fixture_inner_alt_pkg', count: 1, simSeconds: 1 },
        },
      ],
      recipes: [
        {
          id: 'pack_nested_alt',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_outer_alt_pkg', count: 1 },
          timeGameMinutes: 3,
          skills: { crafting: 0 },
          qualities: {},
          components: [
            [
              { item: 'part_a', count: 1 },
              { item: 'part_b', count: 1 },
            ],
            [{ item: 'fastener', count: 1 }],
          ],
        },
      ],
    });
    expect(nestedAlt.buildIssues).toEqual([]);
    expect(nestedAlt.authoring.map(({ message }) => message)).toEqual([expect.stringContaining('alternative')]);
  });

  it('catches indirect wear resets across recovery-fed crafting', () => {
    const indirectWrench = checkReversibleFamily({
      items: [
        {
          id: 'fixture_indirect_wrench',
          name: 'Fixture indirect wrench',
          category: 'tool',
          weight: 100,
          size: [1, 1],
          tool: { qualities: { wrenching: 1 } },
        },
        {
          id: 'fixture_billet',
          name: 'Fixture billet',
          category: 'material',
          weight: 100,
          size: [1, 1],
        },
      ],
      recipes: [
        {
          id: 'melt_fixture_wrench',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_billet', count: 1 },
          timeGameMinutes: 5,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_indirect_wrench', count: 1 }]],
        },
        {
          id: 'forge_fixture_wrench',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_indirect_wrench', count: 1 },
          timeGameMinutes: 5,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_billet', count: 1 }]],
        },
      ],
    });
    expect(indirectWrench.buildIssues).toEqual([]);
    expect(indirectWrench.authoring.map(({ message }) => message)).toEqual([
      expect.stringContaining('lossless wear or charge reset'),
    ]);
  });

  it('catches self-recovery wear resets without recipes', () => {
    const selfSalvage = checkReversibleFamily({
      items: [
        {
          id: 'fixture_self_salvage_wrench',
          name: 'Fixture self salvage wrench',
          category: 'tool',
          weight: 100,
          size: [1, 1],
          tool: { qualities: { wrenching: 1 } },
          salvageTimeGameMinutes: 2,
          salvage: [{ item: 'fixture_self_salvage_wrench', count: 1 }],
        },
      ],
    });
    expect(selfSalvage.buildIssues).toEqual([]);
    expect(selfSalvage.authoring.map(({ message }) => message)).toEqual([
      expect.stringContaining('lossless wear or charge reset'),
    ]);

    const selfUnpack = checkReversibleFamily({
      items: [
        {
          id: 'fixture_self_unpack_wrench',
          name: 'Fixture self unpack wrench',
          category: 'tool',
          weight: 100,
          size: [1, 1],
          tool: { qualities: { wrenching: 1 } },
          unpack: { item: 'fixture_self_unpack_wrench', count: 1, simSeconds: 1 },
        },
      ],
    });
    expect(selfUnpack.buildIssues).toEqual([]);
    expect(selfUnpack.authoring.map(({ message }) => message)).toEqual([
      expect.stringContaining('lossless wear or charge reset'),
    ]);
  });

  it('catches recovery-only wrapper in-place condition resets while allowing pure in-place cycles', () => {
    // Recovery-only condition reset: worn tool salvages to an ordinary wrapper at condition 1,
    // which unpacks in place back into the tool while preserving condition 1.
    const recoveryWrapperReset = checkReversibleFamily({
      items: [
        {
          id: 'fixture_wrapped_tool',
          name: 'Wrapped wrench',
          category: 'tool',
          weight: 200,
          size: [1, 2],
          tool: { qualities: { wrenching: 1 } },
          salvageTimeGameMinutes: 2,
          salvage: [{ item: 'fixture_tool_wrapper', count: 1 }],
        },
        {
          id: 'fixture_tool_wrapper',
          name: 'Wrench sleeve',
          category: 'misc',
          weight: 200,
          size: [1, 2],
          unpack: { item: 'fixture_wrapped_tool', count: 1, simSeconds: 1, inPlace: true },
        },
      ],
    });
    expect(recoveryWrapperReset.buildIssues).toEqual([]);
    expect(recoveryWrapperReset.authoring.map(({ message }) => message)).toEqual([
      expect.stringContaining('lossless wear or charge reset'),
    ]);

    // Purely state-preserving in-place cycle keeps the same item instance and condition without resetting it.
    const pureInPlace = checkReversibleFamily({
      items: [
        {
          id: 'fixture_sheathed_tool',
          name: 'Sheathed wrench',
          category: 'misc',
          weight: 200,
          size: [1, 2],
          unpack: { item: 'fixture_drawn_tool', count: 1, simSeconds: 1, inPlace: true },
        },
        {
          id: 'fixture_drawn_tool',
          name: 'Drawn wrench',
          category: 'tool',
          weight: 200,
          size: [1, 2],
          tool: { qualities: { wrenching: 1 } },
          unpack: { item: 'fixture_sheathed_tool', count: 1, simSeconds: 1, inPlace: true },
        },
      ],
    });
    expect(pureInPlace.buildIssues).toEqual([]);
    expect(pureInPlace.authoring).toEqual([]);
  });

  it('shares runtime serving perishability and exposure-transfer semantics in reversible-family audits', () => {
    const perishableFood = {
      id: 'fixture_perishable_stew',
      name: 'Fixture perishable stew',
      category: 'food' as const,
      weight: 100,
      size: [1, 1] as [number, number],
      food: {
        calories: 200,
        water: 100,
        consumeSimSeconds: 2,
        rotsAfterGameHours: 24,
        goingOffFraction: 0.5,
        poisonHealth: 10,
      },
    };
    const emptyBowl = {
      id: 'fixture_empty_bowl',
      name: 'Fixture empty bowl',
      category: 'misc' as const,
      weight: 50,
      size: [1, 1] as [number, number],
    };
    const filledBowl = {
      id: 'fixture_stew_bowl',
      name: 'Fixture stew bowl',
      category: 'food' as const,
      weight: 150,
      size: [1, 1] as [number, number],
      serving: { food: 'fixture_perishable_stew', empty: 'fixture_empty_bowl' },
    };

    // A filled bowl owns food exposure via `serving.food` even without its own `food` block; re-crafting refreshes it.
    const bowlSelfCraft = checkReversibleFamily({
      items: [perishableFood, emptyBowl, filledBowl],
      recipes: [
        {
          id: 'reheat_fixture_bowl',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_stew_bowl', count: 1 },
          timeGameMinutes: 3,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_stew_bowl', count: 1 }]],
        },
      ],
    });
    expect(bowlSelfCraft.buildIssues).toEqual([]);
    expect(bowlSelfCraft.authoring.map(({ message }) => message)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('lossless wear or charge reset'),
        expect.stringContaining('replenishable'),
      ]),
    );

    // Opening a perishable serving in place into its perishable payload preserves exposure rather than minting fresh food.
    const preservedServingUnpack = checkReversibleFamily({
      items: [
        {
          ...perishableFood,
          unpack: { item: 'fixture_stew_bowl', count: 1, simSeconds: 1, inPlace: true },
        },
        emptyBowl,
        {
          ...filledBowl,
          unpack: { item: 'fixture_perishable_stew', count: 1, simSeconds: 1, inPlace: true },
        },
      ],
    });
    expect(preservedServingUnpack.buildIssues).toEqual([]);
    expect(preservedServingUnpack.authoring).toEqual([]);

    // Non-in-place unpack between perishable items also preserves top-level food exposure (`Unpacking.createOutput`).
    const preservedNonInPlaceFood = checkReversibleFamily({
      items: [
        {
          ...perishableFood,
          unpack: { item: 'fixture_perishable_pack', count: 1, simSeconds: 1 },
        },
        {
          id: 'fixture_perishable_pack',
          name: 'Stew pack',
          category: 'food',
          weight: 100,
          size: [1, 1],
          food: {
            calories: 200,
            water: 100,
            consumeSimSeconds: 2,
            rotsAfterGameHours: 24,
            goingOffFraction: 0.5,
            poisonHealth: 10,
          },
          unpack: { item: 'fixture_perishable_stew', count: 1, simSeconds: 1 },
        },
      ],
    });
    expect(preservedNonInPlaceFood.buildIssues).toEqual([]);
    expect(preservedNonInPlaceFood.authoring).toEqual([]);
  });

  it('catches wear resets on condition-bearing housing parts', () => {
    const housingPartReset = checkReversibleFamily({
      items: [
        {
          id: 'fixture_relay_core',
          name: 'Fixture relay core',
          category: 'material',
          weight: 100,
          size: [1, 1],
        },
      ],
      partBlueprints: [
        {
          id: 'fixture_relay_bp',
          failure: { among: ['relay'] },
          slots: [
            {
              id: 'relay',
              name: 'Relay',
              accepts: ['fixture_relay_core'],
              initial: { item: 'fixture_relay_core', condition: [0.8, 1] },
              failed: { item: 'fixture_relay_core', condition: [0.1, 0.2] },
              service: { timeGameMinutes: 2 },
            },
          ],
        },
      ],
      recipes: [
        {
          id: 'refresh_relay_core',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_relay_core', count: 1 },
          timeGameMinutes: 3,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_relay_core', count: 1 }]],
        },
      ],
    });
    expect(housingPartReset.buildIssues).toEqual([]);
    expect(housingPartReset.authoring.map(({ message }) => message)).toEqual([
      expect.stringContaining('lossless wear or charge reset'),
    ]);
  });

  it('keeps distinct facingBlocks targets separate when only one facing variant is breakable', () => {
    const material = baseRegistry.blockMaterials.values().next().value!;
    const blowSounds = [...new Set([material.blowSounds.noDamage, material.blowSounds.damage])].map(
      (id) => baseRegistry.sounds.get(id)!,
    );
    const facingSeparation = checkReversibleFamily({
      sounds: blowSounds,
      blockMaterials: [
        {
          ...material,
          id: 'fixture_beam_x_mat',
          structural: true,
          breakable: true,
          crumblesUnderLoad: false,
          fallsTo: { yields: [{ item: 'part_a', count: 1 }] },
          rubble: [{ item: 'part_a', count: 1 }],
          flammability: undefined,
        },
        {
          ...material,
          id: 'fixture_beam_z_mat',
          structural: true,
          breakable: false,
          crumblesUnderLoad: false,
          fallsTo: { yields: [{ item: 'part_a', count: 2 }] },
          rubble: [{ item: 'part_a', count: 2 }],
          flammability: undefined,
        },
      ],
      blocks: [
        {
          id: 'fixture_sep_beam_x',
          name: 'Fixture sep beam X',
          color: '#7a5534',
          solid: true,
          opaque: true,
          material: 'fixture_beam_x_mat',
          loadPath: { kind: 'beam', axis: 'x', span: 4 },
        },
        {
          id: 'fixture_sep_beam_z',
          name: 'Fixture sep beam Z',
          color: '#7a5534',
          solid: true,
          opaque: true,
          material: 'fixture_beam_z_mat',
          loadPath: { kind: 'beam', axis: 'z', span: 4 },
        },
      ],
      recipes: [
        {
          id: 'place_fixture_sep_beam',
          category: 'materials',
          tags: [],
          searchTerms: [],
          placementReviewOrder: 'spot-first',
          result: { block: 'fixture_sep_beam_x', count: 1 },
          facingBlocks: { x: 'fixture_sep_beam_x', z: 'fixture_sep_beam_z' },
          timeGameMinutes: 5,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'part_a', count: 2 }]],
        },
      ],
    });
    expect(facingSeparation.buildIssues).toEqual([]);
    expect(facingSeparation.authoring).toEqual([]);
  });

  it('preserves exact bigint conservation above Number.MAX_SAFE_INTEGER', () => {
    const maxSafe = Number.MAX_SAFE_INTEGER;
    const bigLossless = checkReversibleFamily({
      items: [
        {
          id: 'fixture_big_lossless',
          name: 'Fixture big lossless',
          category: 'tool',
          weight: 100,
          size: [1, 1],
          tool: { qualities: { wrenching: 1 } },
          salvageTimeGameMinutes: 3,
          salvage: [
            { item: 'part_a', count: maxSafe },
            { item: 'part_a', count: 2 },
          ],
        },
      ],
      recipes: [
        {
          id: 'make_big_lossless',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_big_lossless', count: 1 },
          timeGameMinutes: 5,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'part_a', count: maxSafe }], [{ item: 'part_a', count: 2 }]],
        },
      ],
    });
    expect(bigLossless.buildIssues).toEqual([]);
    expect(bigLossless.authoring.map(({ message }) => message)).toEqual([
      expect.stringContaining('lossless wear or charge reset'),
    ]);

    const bigLossy = checkReversibleFamily({
      items: [
        {
          id: 'fixture_big_lossy',
          name: 'Fixture big lossy',
          category: 'tool',
          weight: 100,
          size: [1, 1],
          tool: { qualities: { wrenching: 1 } },
          salvageTimeGameMinutes: 3,
          salvage: [
            { item: 'part_a', count: maxSafe },
            { item: 'part_a', count: 3 },
            { item: 'part_a', count: 1 },
          ],
        },
      ],
      recipes: [
        {
          id: 'make_big_lossy',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_big_lossy', count: 1 },
          timeGameMinutes: 5,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'part_a', count: maxSafe }], [{ item: 'part_a', count: 5 }]],
        },
      ],
    });
    expect(bigLossy.buildIssues).toEqual([]);
    expect(bigLossy.authoring).toEqual([]);
  });

  it('rejects cyclic default-fitted slot dependencies at registry admission', () => {
    const comesWithCycle = checkReversibleFamily({
      items: [
        {
          id: 'fixture_cycle_a',
          name: 'Cycle alpha',
          category: 'light',
          weight: 50,
          size: [1, 1],
          consumable: { capacity: 100 },
          consumableSlot: {
            accepts: ['fixture_cycle_b'],
            comesWith: 'fixture_cycle_b',
            swapSimSeconds: 1,
            drainPerGameHour: 1,
          },
        },
        {
          id: 'fixture_cycle_b',
          name: 'Cycle beta',
          category: 'light',
          weight: 50,
          size: [1, 1],
          consumable: { capacity: 100 },
          consumableSlot: {
            accepts: ['fixture_cycle_a'],
            comesWith: 'fixture_cycle_a',
            swapSimSeconds: 1,
            drainPerGameHour: 1,
          },
        },
      ],
    });
    expect(comesWithCycle.buildIssues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'items[0].consumableSlot.comesWith',
          message: expect.stringContaining('default fitted slots loop'),
        }),
        expect.objectContaining({
          path: 'items[1].consumableSlot.comesWith',
          message: expect.stringContaining('default fitted slots loop'),
        }),
      ]),
    );

    // Self-referential gun attachment model: a gun model declaring itself as a standalone attachment mounted on itself.
    const firearmWithDefaults = [...baseRegistry.items.values()].find((item) => {
      const attachments = item.model ? baseRegistry.models.get(item.model)?.gun?.attachments : undefined;
      return (attachments?.length ?? 0) >= 1;
    });
    expect(firearmWithDefaults).toBeDefined();
    const baseGunModel = baseRegistry.models.get(firearmWithDefaults!.model!)!;
    const firstAttachment = baseGunModel.gun!.attachments![0]!;
    const { node: _node, mountedAt: _mountedAt, ...attachmentFields } = firstAttachment;
    const selfAttachProperties =
      attachmentFields.mount !== 'muzzle' && attachmentFields.properties.railSpanNotches === undefined
        ? { ...attachmentFields.properties, railSpanNotches: { minOffset: 0, maxOffset: 0 } }
        : attachmentFields.properties;
    const cyclicGunModel = {
      ...baseGunModel,
      id: 'fixture_cyclic_gun_model',
      gun: {
        ...baseGunModel.gun!,
        attachment: {
          ...attachmentFields,
          id: 'fixture_self_attach',
          properties: selfAttachProperties,
        },
        attachments: [{ ...firstAttachment, id: 'fixture_self_attach' }],
        ...(baseGunModel.gun!.compatibility === undefined
          ? {}
          : {
              compatibility: {
                ...baseGunModel.gun!.compatibility,
                [firstAttachment.mountedAt]: ['fixture_self_attach'],
              },
            }),
      },
    };
    const gunLoopSource = 'fixture-cyclic-gun-model.json';
    const gunLoopBuild = buildRegistry([
      ...base,
      {
        source: gunLoopSource,
        data: {
          models: [cyclicGunModel],
          items: [
            {
              id: 'fixture_cyclic_gun',
              name: 'Fixture cyclic gun',
              category: 'weapon',
              size: firearmWithDefaults!.size,
              firearm: firearmWithDefaults!.firearm,
              model: cyclicGunModel.id,
            },
          ],
          itemEconomy: [{ id: 'fixture_cyclic_gun', usage: [], tiers: [], notLoot: true }],
        },
      },
    ]);
    expect(gunLoopBuild.issues.filter((issue) => issue.source === gunLoopSource)).toContainEqual(
      expect.objectContaining({
        path: 'items[0].model',
        message: expect.stringContaining('default fitted slots loop'),
      }),
    );
  });

  it('rejects packaged cyclic default-fitted items and their ancestors without factory recursion', () => {
    const packagedCycle = checkReversibleFamily({
      forms: [{ id: 'fixture_unit', name: 'Unit', countLine: '{count} units' }],
      items: [
        {
          id: 'fixture_holder_box',
          name: 'Holder box',
          category: 'misc',
          weight: 50,
          size: [2, 2],
          container: {
            holds: { forms: ['fixture_unit'] },
            pockets: [{ layout: 'pile', handlingSimSeconds: 1 }],
            maxCount: 4,
          },
        },
        {
          id: 'fixture_pkg_parent',
          name: 'Pkg parent',
          category: 'light',
          weight: 50,
          size: [1, 1],
          form: 'fixture_unit',
          packaging: { holder: 'fixture_holder_box', count: 1 },
          consumableSlot: {
            accepts: ['fixture_pkg_loop_a'],
            comesWith: 'fixture_pkg_loop_a',
            swapSimSeconds: 1,
            drainPerGameHour: 1,
          },
        },
        {
          id: 'fixture_pkg_loop_a',
          name: 'Loop A',
          category: 'light',
          weight: 50,
          size: [1, 1],
          form: 'fixture_unit',
          packaging: { holder: 'fixture_holder_box', count: 1 },
          consumable: { capacity: 100 },
          consumableSlot: {
            accepts: ['fixture_pkg_loop_b'],
            comesWith: 'fixture_pkg_loop_b',
            swapSimSeconds: 1,
            drainPerGameHour: 1,
          },
        },
        {
          id: 'fixture_pkg_loop_b',
          name: 'Loop B',
          category: 'light',
          weight: 50,
          size: [1, 1],
          consumable: { capacity: 100 },
          consumableSlot: {
            accepts: ['fixture_pkg_loop_a'],
            comesWith: 'fixture_pkg_loop_a',
            swapSimSeconds: 1,
            drainPerGameHour: 1,
          },
        },
      ],
    });
    expect(packagedCycle.buildIssues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'items[2].consumableSlot.comesWith',
          message: expect.stringContaining('default fitted slots loop'),
        }),
        expect.objectContaining({
          path: 'items[3].consumableSlot.comesWith',
          message: expect.stringContaining('default fitted slots loop'),
        }),
      ]),
    );
  });

  it('rejects cross-file packaged default-fitted cycles cleanly without throwing on rebuild', () => {
    const built = buildRegistry([
      baseSupport,
      {
        source: 'fixture-pkg-parent.json',
        data: {
          forms: [{ id: 'fixture_xfile_unit', name: 'Unit', countLine: '{count} units' }],
          items: [
            {
              id: 'fixture_xfile_holder',
              name: 'Holder box',
              category: 'misc',
              weight: 50,
              size: [2, 2],
              container: {
                holds: { forms: ['fixture_xfile_unit'] },
                pockets: [{ layout: 'pile', handlingSimSeconds: 1 }],
                maxCount: 4,
              },
            },
            {
              id: 'fixture_xfile_parent',
              name: 'Pkg parent',
              category: 'light',
              weight: 50,
              size: [1, 1],
              form: 'fixture_xfile_unit',
              packaging: { holder: 'fixture_xfile_holder', count: 1 },
              consumableSlot: {
                accepts: ['fixture_xfile_loop_a'],
                comesWith: 'fixture_xfile_loop_a',
                swapSimSeconds: 1,
                drainPerGameHour: 1,
              },
            },
          ],
        },
      },
      {
        source: 'fixture-pkg-cycle.json',
        data: {
          items: [
            {
              id: 'fixture_xfile_loop_a',
              name: 'Loop A',
              category: 'light',
              weight: 50,
              size: [1, 1],
              consumable: { capacity: 100 },
              consumableSlot: {
                accepts: ['fixture_xfile_loop_b'],
                comesWith: 'fixture_xfile_loop_b',
                swapSimSeconds: 1,
                drainPerGameHour: 1,
              },
            },
            {
              id: 'fixture_xfile_loop_b',
              name: 'Loop B',
              category: 'light',
              weight: 50,
              size: [1, 1],
              consumable: { capacity: 100 },
              consumableSlot: {
                accepts: ['fixture_xfile_loop_a'],
                comesWith: 'fixture_xfile_loop_a',
                swapSimSeconds: 1,
                drainPerGameHour: 1,
              },
            },
          ],
        },
      },
    ]);
    expect(built.issues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          source: 'fixture-pkg-cycle.json',
          message: expect.stringContaining('default fitted slots loop'),
        }),
        expect.objectContaining({
          source: 'fixture-pkg-parent.json',
          message: expect.stringContaining('fixture_xfile_loop_a'),
        }),
      ]),
    );
  });

  it('rejects unsafe stack limits beyond Number.MAX_SAFE_INTEGER at schema admission', () => {
    const unsafeLimit = Number.MAX_SAFE_INTEGER + 5;
    const unsafeStacks = checkReversibleFamily({
      items: [
        {
          id: 'fixture_unsafe_stack',
          name: 'Unsafe stack',
          category: 'material',
          weight: 1,
          size: [1, 1],
          stack: unsafeLimit,
        },
        {
          id: 'fixture_unsafe_stockpile',
          name: 'Unsafe stockpile',
          category: 'material',
          weight: 1,
          size: [1, 1],
          stockpileStack: unsafeLimit,
        },
      ],
    });
    expect(unsafeStacks.buildIssues).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: 'items[0].stack',
          message: expect.stringContaining('safe integer'),
        }),
        expect.objectContaining({
          path: 'items[1].stockpileStack',
          message: expect.stringContaining('safe integer'),
        }),
      ]),
    );
  });

  it('rejects perishable-to-nonperishable in-place unpacking at registry admission', () => {
    const dropPerishability = checkReversibleFamily({
      items: [
        {
          id: 'fixture_perishable_tin',
          name: 'Perishable tin',
          category: 'food',
          weight: 100,
          size: [1, 1],
          food: {
            calories: 200,
            water: 100,
            consumeSimSeconds: 2,
            rotsAfterGameHours: 24,
            goingOffFraction: 0.5,
            poisonHealth: 10,
          },
          unpack: { item: 'fixture_dry_bar', count: 1, simSeconds: 1, inPlace: true },
        },
        {
          id: 'fixture_dry_bar',
          name: 'Dry bar',
          category: 'food',
          weight: 100,
          size: [1, 1],
          food: {
            calories: 200,
            water: 0,
            consumeSimSeconds: 2,
          },
        },
      ],
    });
    expect(dropPerishability.buildIssues).toContainEqual(
      expect.objectContaining({
        path: 'items[0].unpack.item',
        message: expect.stringContaining('in-place opening cannot drop perishability'),
      }),
    );
  });

  it('scales across deep cyclic intact-recovery chains without exponential traversal', () => {
    const depth = 35;
    const chainItems = Array.from({ length: depth }, (_, i) => {
      const next = i + 1 < depth ? `fixture_chain_${i + 1}` : `fixture_chain_${i}`;
      const label = `C${String.fromCharCode(65 + Math.floor(i / 10))}${i % 10}`;
      return {
        id: `fixture_chain_${i}`,
        name: label,
        category: 'misc' as const,
        weight: 50,
        size: [1, 1] as [number, number],
        unpack: { item: next, count: 1, simSeconds: 1 },
        ...(i + 1 < depth
          ? {
              disassembly: {
                timeGameMinutes: 2,
                skill: 'crafting',
                yields: [{ item: next, count: 1, fractions: [0.5, 1], rounding: 'floor' as const }],
              },
            }
          : {}),
      };
    });
    const deepChain = checkReversibleFamily({
      items: chainItems,
      recipes: [
        {
          id: 'make_deep_chain_root',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_chain_0', count: 1 },
          timeGameMinutes: 3,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'part_a', count: 1 }], [{ item: 'fastener', count: 1 }]],
        },
      ],
    });
    expect(deepChain.buildIssues).toEqual([]);
    expect(deepChain.authoring).toEqual([]);
  });

  it('catches destructive salvage dominating intact disassembly through nested packages without merging exclusive routes', () => {
    const dominatedViaPackage = checkReversibleFamily({
      items: [
        {
          id: 'fixture_bolt',
          name: 'Fixture bolt',
          category: 'material',
          weight: 5,
          size: [1, 1],
          stack: 10,
        },
        {
          id: 'fixture_double_box',
          name: 'Double box',
          category: 'misc',
          weight: 50,
          size: [1, 1],
          unpack: { item: 'fixture_bolt', count: 2, simSeconds: 1 },
        },
        {
          id: 'fixture_pkg_salvage_item',
          name: 'Pkg salvage item',
          category: 'misc',
          weight: 100,
          size: [1, 1],
          disassembly: {
            timeGameMinutes: 3,
            skill: 'crafting',
            yields: [{ item: 'fixture_bolt', count: 1, fractions: [0.5, 1], rounding: 'floor' }],
          },
          salvageTimeGameMinutes: 2,
          salvage: [{ item: 'fixture_double_box', count: 1 }],
        },
      ],
    });
    expect(dominatedViaPackage.buildIssues).toEqual([]);
    expect(dominatedViaPackage.authoring).toEqual([
      expect.objectContaining({
        path: 'items[2].salvage',
        message: expect.stringContaining('matches or exceeds max intact disassembly'),
      }),
    ]);

    // Mutually exclusive routes on a single salvaged box (1 part_a OR 1 part_b) cannot jointly match 1 part_a + 1 part_b.
    const exclusiveBoxSafe = checkReversibleFamily({
      items: [
        {
          id: 'fixture_exclusive_box',
          name: 'Choice box',
          category: 'misc',
          weight: 50,
          size: [1, 1],
          unpack: { item: 'part_a', count: 1, simSeconds: 1 },
          disassembly: {
            timeGameMinutes: 2,
            skill: 'crafting',
            yields: [{ item: 'part_b', count: 1, fractions: [0.5, 1], rounding: 'floor' }],
          },
        },
        {
          id: 'fixture_exclusive_source',
          name: 'Choice source',
          category: 'misc',
          weight: 100,
          size: [1, 1],
          disassembly: {
            timeGameMinutes: 3,
            skill: 'crafting',
            yields: [
              { item: 'part_a', count: 1, fractions: [0.5, 1], rounding: 'floor' },
              { item: 'part_b', count: 1, fractions: [0.5, 1], rounding: 'floor' },
            ],
          },
          salvageTimeGameMinutes: 2,
          salvage: [{ item: 'fixture_exclusive_box', count: 1 }],
        },
      ],
    });
    expect(exclusiveBoxSafe.buildIssues).toEqual([]);
    expect(exclusiveBoxSafe.authoring).toEqual([]);
  });

  it('handles 12,000-node cyclic unpack graphs iteratively without call-stack overflow', () => {
    const size = 12_000;
    const items = Array.from({ length: size }, (_, i) => ({
      id: `fixture_huge_cycle_${i}`,
      name: `C${i}`,
      category: 'misc' as const,
      weight: 10,
      size: [1, 1] as [number, number],
      unpack: { item: `fixture_huge_cycle_${(i + 1) % size}`, count: 1, simSeconds: 1 },
    }));
    const cycle = checkReversibleFamily({ items });
    expect(cycle.buildIssues).toEqual([]);
    expect(cycle.authoring).toEqual([]);
  });

  it('checks 12,000-node acyclic unpack chains without quadratic transitive reach materialization', () => {
    const size = 12_000;
    const items = Array.from({ length: size }, (_, i) => ({
      id: `fixture_long_chain_${i}`,
      name: `L${i}`,
      category: 'misc' as const,
      weight: 10,
      size: [1, 1] as [number, number],
      unpack: { item: i + 1 < size ? `fixture_long_chain_${i + 1}` : 'part_b', count: 1, simSeconds: 1 },
    }));
    const chain = checkReversibleFamily({
      items,
      recipes: [
        {
          id: 'make_long_chain_head',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_long_chain_0', count: 1 },
          timeGameMinutes: 3,
          skills: { crafting: 0 },
          qualities: {},
          components: [
            [
              { item: 'part_a', count: 1 },
              { item: 'part_b', count: 1 },
            ],
            [{ item: 'fastener', count: 1 }],
          ],
        },
      ],
    });
    expect(chain.buildIssues).toEqual([]);
    expect(chain.authoring.map(({ message }) => message)).toEqual([expect.stringContaining('alternative')]);
  });

  it.each([false, true])(
    'catches destructive salvage dominating intact unpack routes (unrelated disassembly: %s)',
    (withUnrelatedDisassembly) => {
      const dominatedUnpack = checkReversibleFamily({
        items: [
          {
            id: 'fixture_unpack_bolt',
            name: 'Fixture unpack bolt',
            category: 'material',
            weight: 5,
            size: [1, 1],
            stack: 10,
          },
          {
            id: 'fixture_double_pack',
            name: 'Double pack',
            category: 'misc',
            weight: 50,
            size: [1, 1],
            unpack: { item: 'fixture_unpack_bolt', count: 2, simSeconds: 1 },
          },
          {
            id: 'fixture_unpack_salvage_src',
            name: 'Unpack salvage source',
            category: 'misc',
            weight: 100,
            size: [1, 1],
            unpack: { item: 'fixture_unpack_bolt', count: 1, simSeconds: 1 },
            ...(withUnrelatedDisassembly
              ? {
                  disassembly: {
                    timeGameMinutes: 3,
                    skill: 'crafting',
                    yields: [{ item: 'part_b', count: 1, fractions: [0.5, 1], rounding: 'floor' as const }],
                  },
                }
              : {}),
            salvageTimeGameMinutes: 2,
            salvage: [{ item: 'fixture_double_pack', count: 1 }],
          },
        ],
      });
      expect(dominatedUnpack.buildIssues).toEqual([]);
      expect(dominatedUnpack.authoring).toContainEqual(
        expect.objectContaining({
          path: 'items[2].salvage',
          message: expect.stringContaining('matches or exceeds intact unpack'),
        }),
      );
    },
  );

  it('catches block-break charge resets', () => {
    const material = baseRegistry.blockMaterials.values().next().value!;
    const blowSounds = [...new Set([material.blowSounds.noDamage, material.blowSounds.damage])].map(
      (id) => baseRegistry.sounds.get(id)!,
    );
    const blockCellReset = checkReversibleFamily({
      sounds: blowSounds,
      blockMaterials: [
        {
          ...material,
          id: 'fixture_cell_block_mat',
          breakable: true,
          crumblesUnderLoad: false,
          fallsTo: { yields: [{ item: 'cell', count: 1 }] },
          rubble: [{ item: 'cell', count: 1 }],
          flammability: undefined,
        },
      ],
      blocks: [
        {
          id: 'fixture_cell_block',
          name: 'Fixture cell block',
          color: '#336699',
          solid: true,
          opaque: true,
          material: 'fixture_cell_block_mat',
        },
      ],
      recipes: [
        {
          id: 'place_cell_block',
          category: 'materials',
          tags: [],
          searchTerms: [],
          placementReviewOrder: 'spot-first',
          result: { block: 'fixture_cell_block', count: 1 },
          timeGameMinutes: 3,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'cell', count: 1 }]],
        },
      ],
    });
    expect(blockCellReset.buildIssues).toEqual([]);
    expect(blockCellReset.authoring.map(({ message }) => message)).toEqual(
      expect.arrayContaining([
        expect.stringContaining('lossless wear or charge reset'),
        expect.stringContaining('replenishable'),
      ]),
    );
  });

  it('catches housing alternative substitution even when ruin debris is present', () => {
    // Adding ruin debris to a housing must not suppress intact seeded-part alternative substitution checks.
    const housingSubWithDebris = checkReversibleFamily({
      partBlueprints: [
        {
          id: 'fixture_debris_housing_bp',
          slots: [
            {
              id: 'core',
              name: 'Core',
              accepts: ['part_a'],
              initial: { item: 'part_a', condition: [0.8, 1] },
              service: { timeGameMinutes: 2 },
            },
          ],
        },
      ],
      furniture: [
        {
          id: 'fixture_debris_housing',
          name: 'Fixture debris housing',
          size: [1, 1, 1],
          color: '#556677',
          massKg: 10,
          material: FIXTURE_MATERIAL,
          breach: fixtureBreach(),
          takeApart: { parts: 'fixture_debris_housing_bp' },
          ruin: { debris: [{ item: 'fastener', count: 1 }] },
        },
      ],
      recipes: [
        {
          id: 'build_debris_housing',
          category: 'materials',
          tags: [],
          searchTerms: [],
          placementReviewOrder: 'spot-first',
          result: { entity: 'fixture_debris_housing', count: 1 },
          timeGameMinutes: 5,
          skills: { crafting: 0 },
          qualities: {},
          components: [
            [
              { item: 'part_a', count: 1 },
              { item: 'part_b', count: 1 },
            ],
            [{ item: 'fastener', count: 2 }],
          ],
        },
      ],
    });
    expect(housingSubWithDebris.buildIssues).toEqual([]);
    expect(housingSubWithDebris.authoring.map(({ message }) => message)).toContainEqual(
      expect.stringContaining('alternative'),
    );
  });

  it('catches destructive salvage dominating intact disassembly via factory-fitted outputs', () => {
    // Salvage returning a device that comesWith a removable cell dominates intact disassembly returning only that cell.
    const fittedDominance = checkReversibleFamily({
      items: [
        {
          id: 'fixture_cell_carrier',
          name: 'Fixture cell carrier',
          category: 'light',
          weight: 100,
          size: [1, 1],
          consumableSlot: { accepts: ['cell'], comesWith: 'cell', swapSimSeconds: 1, drainPerGameHour: 1 },
        },
        {
          id: 'fixture_salvage_carrier',
          name: 'Fixture salvage carrier',
          category: 'misc',
          weight: 120,
          size: [1, 1],
          disassembly: {
            timeGameMinutes: 3,
            skill: 'crafting',
            yields: [{ item: 'cell', count: 1, fractions: [0.5, 1], rounding: 'floor' }],
          },
          salvageTimeGameMinutes: 3,
          salvage: [{ item: 'fixture_cell_carrier', count: 1 }],
        },
      ],
    });
    expect(fittedDominance.buildIssues).toEqual([]);
    expect(fittedDominance.authoring).toContainEqual(
      expect.objectContaining({
        path: 'items[1].salvage',
        message: expect.stringContaining('matches or exceeds'),
      }),
    );
  });

  it('rejects a packaged firearm whose default attachment has no registered item without throwing', () => {
    const { firearmWithDefaults } = defaultAttachmentFixture(baseRegistry);
    const gunModel = baseRegistry.models.get(firearmWithDefaults.model!)!;
    const packagedUnresolvedGun = checkReversibleFamily({
      forms: [{ id: 'fixture_gun_unit', name: 'Unit', countLine: '{count} units' }],
      models: [gunModel],
      items: [
        {
          id: 'fixture_gun_case',
          name: 'Gun case',
          category: 'misc',
          weight: 50,
          size: [4, 4],
          container: {
            holds: { forms: ['fixture_gun_unit'] },
            pockets: [{ layout: 'pile', handlingSimSeconds: 1 }],
            maxCount: 2,
          },
        },
        {
          id: 'fixture_packaged_gun',
          name: 'Packaged gun',
          category: 'weapon',
          size: firearmWithDefaults.size,
          firearm: firearmWithDefaults.firearm,
          model: gunModel.id,
          form: 'fixture_gun_unit',
          packaging: { holder: 'fixture_gun_case', count: 1 },
        },
      ],
    });
    expect(packagedUnresolvedGun.buildIssues).toContainEqual(
      expect.objectContaining({
        path: 'items[1].model',
        message: expect.stringContaining('no item model registered for attachment'),
      }),
    );
  });

  it('rejects a packaged serving whose food item is missing without throwing', () => {
    const packagedMissingServing = checkReversibleFamily({
      forms: [{ id: 'fixture_serving_unit', name: 'Unit', countLine: '{count} units' }],
      items: [
        {
          id: 'fixture_serving_crate',
          name: 'Serving crate',
          category: 'misc',
          weight: 50,
          size: [2, 2],
          container: {
            holds: { forms: ['fixture_serving_unit'] },
            pockets: [{ layout: 'pile', handlingSimSeconds: 1 }],
            maxCount: 2,
          },
        },
        {
          id: 'fixture_packaged_serving',
          name: 'Packaged serving',
          category: 'food',
          weight: 50,
          size: [1, 1],
          form: 'fixture_serving_unit',
          packaging: { holder: 'fixture_serving_crate', count: 1 },
          serving: { food: 'missing_fixture_food', empty: 'part_a' },
        },
      ],
    });
    expect(packagedMissingServing.buildIssues).toContainEqual(
      expect.objectContaining({
        path: 'items[1].serving.food',
      }),
    );
  });

  it('validates packaged paper map holder admission and capacity without throwing', () => {
    const mapHolder = {
      id: 'fixture_map_tube',
      name: 'Map tube',
      category: 'misc' as const,
      weight: 50,
      size: [2, 2] as [number, number],
      container: {
        holds: { forms: ['fixture_map_unit'] },
        pockets: [{ layout: 'pile' as const, handlingSimSeconds: 1 }],
        maxCount: 2,
        maxMassGrams: 15,
      },
    };
    const validMap = checkReversibleFamily({
      forms: [{ id: 'fixture_map_unit', name: 'Unit', countLine: '{count} units' }],
      items: [
        mapHolder,
        {
          id: 'fixture_packaged_map',
          name: 'Packaged map',
          category: 'misc',
          weight: 10,
          size: [1, 1],
          paperMap: true,
          form: 'fixture_map_unit',
          packaging: { holder: 'fixture_map_tube', count: 1 },
        },
      ],
    });
    expect(validMap.buildIssues).toEqual([]);

    const wrongHolder = checkReversibleFamily({
      forms: [{ id: 'fixture_map_unit', name: 'Unit', countLine: '{count} units' }],
      items: [
        {
          id: 'fixture_packaged_map_bad_holder',
          name: 'Packaged map',
          category: 'misc',
          weight: 10,
          size: [1, 1],
          paperMap: true,
          form: 'fixture_map_unit',
          packaging: { holder: 'nonexistent_map_tube', count: 1 },
        },
      ],
    });
    expect(wrongHolder.buildIssues).toContainEqual(expect.objectContaining({ path: 'items[0].packaging.holder' }));

    const heavyMap = checkReversibleFamily({
      forms: [{ id: 'fixture_map_unit', name: 'Unit', countLine: '{count} units' }],
      items: [
        mapHolder,
        {
          id: 'fixture_packaged_heavy_map',
          name: 'Heavy map',
          category: 'misc',
          weight: 20,
          size: [1, 1],
          paperMap: true,
          form: 'fixture_map_unit',
          packaging: { holder: 'fixture_map_tube', count: 1 },
        },
      ],
    });
    expect(heavyMap.buildIssues).toContainEqual(expect.objectContaining({ path: 'items[1].packaging.count' }));
  });

  it('reports malformed packaging capacity dependencies as validation issues without throwing', () => {
    const missingVolume = checkReversibleFamily({
      forms: [{ id: 'fixture_vol_unit', name: 'Unit', countLine: '{count} units' }],
      items: [
        {
          id: 'fixture_vol_holder',
          name: 'Volume holder',
          category: 'misc',
          weight: 50,
          size: [2, 2],
          container: {
            holds: { forms: ['fixture_vol_unit'] },
            pockets: [{ layout: 'pile', handlingSimSeconds: 1 }],
            maxVolumeCm3: 100,
          },
        },
        {
          id: 'fixture_no_volume_item',
          name: 'No volume item',
          category: 'material',
          weight: 10,
          size: [1, 1],
          form: 'fixture_vol_unit',
          packaging: { holder: 'fixture_vol_holder', count: 1 },
        },
      ],
    });
    expect(missingVolume.buildIssues).toContainEqual(
      expect.objectContaining({
        path: 'items[0].container.maxVolumeCm3',
        message: expect.stringContaining('fixture_no_volume_item'),
      }),
    );

    const missingMassDeps = checkReversibleFamily({
      forms: [{ id: 'fixture_mass_unit', name: 'Unit', countLine: '{count} units' }],
      items: [
        {
          id: 'fixture_mass_holder',
          name: 'Mass holder',
          category: 'misc',
          weight: 50,
          size: [2, 2],
          container: {
            holds: { forms: ['fixture_mass_unit'] },
            pockets: [{ layout: 'pile', handlingSimSeconds: 1 }],
            maxMassGrams: 100,
          },
        },
        {
          id: 'fixture_no_weight_item',
          name: 'No weight item',
          category: 'material',
          size: [1, 1],
          form: 'fixture_mass_unit',
          packaging: { holder: 'fixture_mass_holder', count: 1 },
        },
        {
          id: 'fixture_missing_model_item',
          name: 'Missing model item',
          category: 'material',
          weight: 10,
          model: 'nonexistent_fixture_model',
          size: [1, 2],
          form: 'fixture_mass_unit',
          packaging: { holder: 'fixture_mass_holder', count: 1 },
        },
        {
          id: 'fixture_missing_liquid_vessel',
          name: 'Missing liquid vessel',
          category: 'misc',
          weight: 10,
          size: [2, 1],
          vessel: {
            capacityMicrolitres: 500_000,
            accepts: 'any',
            initialContents: { kind: 'filled', liquid: 'nonexistent_fixture_liquid', volumeMicrolitres: 100_000 },
          },
          form: 'fixture_mass_unit',
          packaging: { holder: 'fixture_mass_holder', count: 1 },
        },
      ],
    });
    expect(missingMassDeps.buildIssues).toContainEqual(expect.objectContaining({ path: 'items[1].weight' }));
    expect(missingMassDeps.buildIssues).toContainEqual(expect.objectContaining({ path: 'items[2].model' }));
    expect(missingMassDeps.buildIssues).toContainEqual(
      expect.objectContaining({ path: 'items[3].vessel.initialContents' }),
    );
  });

  it('validates deep acyclic default-fitted chains iteratively without overflowing the call stack', () => {
    const count = 12_000;
    const chainItems = Array.from({ length: count }, (_, index) => {
      const next = index + 1 < count ? `fixture_deep_chain_${index + 1}` : undefined;
      return {
        id: `fixture_deep_chain_${index}`,
        name: `DC${index.toString(36)}`,
        category: 'light' as const,
        weight: 10,
        size: [1 + (index % 120), 1 + Math.floor(index / 120)] as [number, number],
        ...(index > 0 ? { consumable: { capacity: 10 } } : {}),
        ...(next
          ? { consumableSlot: { accepts: [next], comesWith: next, swapSimSeconds: 1, drainPerGameHour: 1 } }
          : {}),
        ...(index === 0 ? { form: 'fixture_chain_unit', packaging: { holder: 'fixture_chain_holder', count: 1 } } : {}),
      };
    });
    const built = checkReversibleFamily({
      forms: [{ id: 'fixture_chain_unit', name: 'Unit', countLine: '{count} units' }],
      items: [
        {
          id: 'fixture_chain_holder',
          name: 'Chain holder',
          category: 'misc',
          weight: 50,
          size: [2, 2],
          container: {
            holds: { forms: ['fixture_chain_unit'] },
            pockets: [{ layout: 'pile', handlingSimSeconds: 1 }],
            maxMassGrams: 100,
          },
        },
        ...chainItems,
      ],
    });
    expect(built.buildIssues).toContainEqual(
      expect.objectContaining({
        path: 'items[1].packaging.count',
        message: expect.stringContaining('holds fewer than 1'),
      }),
    );
    expect(built.buildIssues).toContainEqual(
      expect.objectContaining({
        path: 'items[2].consumableSlot',
        message: expect.stringContaining('a consumable cannot draw on a consumable of its own'),
      }),
    );
    expect(built.buildIssues).toContainEqual(
      expect.objectContaining({
        path: 'items[1].consumableSlot.comesWith',
        message: expect.stringContaining(`default fitted slot expansion exceeds ${MAX_DEFAULT_FITTED_NODES} items`),
      }),
    );
  });

  it('rejects deep default-fitted slot cycles iteratively without overflowing the call stack', () => {
    const count = 12_000;
    const cycleItems = Array.from({ length: count }, (_, index) => {
      const next = `fixture_deep_cycle_${(index + 1) % count}`;
      return {
        id: `fixture_deep_cycle_${index}`,
        name: `Deep cycle ${index}`,
        category: 'light' as const,
        weight: 10,
        size: [1 + (index % 120), 1 + Math.floor(index / 120)] as [number, number],
        consumable: { capacity: 10 },
        consumableSlot: { accepts: [next], comesWith: next, swapSimSeconds: 1, drainPerGameHour: 1 },
        ...(index === 0 ? { form: 'fixture_deep_unit', packaging: { holder: 'fixture_deep_holder', count: 1 } } : {}),
      };
    });
    const deepCycle = checkReversibleFamily({
      forms: [{ id: 'fixture_deep_unit', name: 'Unit', countLine: '{count} units' }],
      items: [
        {
          id: 'fixture_deep_holder',
          name: 'Deep holder',
          category: 'misc',
          weight: 50,
          size: [2, 2],
          container: {
            holds: { forms: ['fixture_deep_unit'] },
            pockets: [{ layout: 'pile', handlingSimSeconds: 1 }],
            maxCount: 2,
          },
        },
        ...cycleItems,
      ],
    });
    expect(deepCycle.buildIssues).toContainEqual(
      expect.objectContaining({
        path: 'items[1].consumableSlot.comesWith',
        message: expect.stringContaining('default fitted slots loop'),
      }),
    );
  });

  it('checks alternative substitution over a deep multiplying unpack chain with saturated counts', () => {
    const depth = 2000;
    const chainItems = Array.from({ length: depth }, (_, index) => ({
      id: `fixture_mult_chain_${index}`,
      name: `C${index.toString(36)}`,
      category: 'material' as const,
      weight: 1,
      size: [1 + (index % 4), 1 + (Math.floor(index / 4) % 4)] as [number, number],
      stack: 2,
      ...(index + 1 < depth ? { unpack: { item: `fixture_mult_chain_${index + 1}`, count: 2, simSeconds: 1 } } : {}),
    }));
    const tailId = `fixture_mult_chain_${depth - 1}`;
    const deepUnpack = checkReversibleFamily({
      items: [
        { id: 'fixture_catalyst', name: 'Catalyst', category: 'material', weight: 1, size: [1, 1] },
        { id: 'fixture_inert_result', name: 'Inert result', category: 'material', weight: 1, size: [1, 2] },
        ...chainItems,
      ],
      recipes: [
        {
          id: 'fixture_inert_with_chain_alts',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_inert_result', count: 1 },
          timeGameMinutes: 2,
          skills: { crafting: 0 },
          qualities: {},
          components: [
            [{ item: 'fixture_catalyst', count: 1 }],
            Array.from({ length: 200 }, (_, index) => ({ item: `fixture_mult_chain_${index * 10}`, count: 1 })),
          ],
        },
        {
          id: 'fixture_craft_chain_root',
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_mult_chain_0', count: 1 },
          timeGameMinutes: 2,
          skills: { crafting: 0 },
          qualities: {},
          components: [
            [{ item: 'fixture_catalyst', count: 1 }],
            [{ item: tailId, count: 2 }],
            [
              { item: tailId, count: 1 },
              { item: 'part_a', count: 1 },
            ],
          ],
        },
      ],
    });
    expect(deepUnpack.buildIssues).toEqual([]);
    expect(deepUnpack.authoring).toEqual([
      expect.objectContaining({
        path: 'recipes[1].components',
        message: expect.stringContaining('allowing alternative substitution'),
      }),
    ]);
  });

  it('computes family alternative items in linear time for large single-target inert families', () => {
    const recipeCount = 2000;
    const inputItems = Array.from({ length: recipeCount }, (_, index) => ({
      id: `fixture_inert_in_${index}`,
      name: `I${index.toString(36)}`,
      category: 'material' as const,
      weight: 10,
      size: [1 + (index % 4), 1 + (Math.floor(index / 4) % 4)] as [number, number],
    }));
    const recipes = Array.from({ length: recipeCount }, (_, index) => ({
      id: `fixture_inert_make_${index}`,
      category: 'materials',
      tags: [],
      searchTerms: [],
      result: { item: 'fixture_shared_inert', count: 1 },
      timeGameMinutes: 2,
      skills: { crafting: 0 },
      qualities: {},
      components: [[{ item: `fixture_inert_in_${index}`, count: 1 }]],
    }));
    const largeFamily = checkReversibleFamily({
      items: [
        { id: 'fixture_shared_inert', name: 'Shared inert', category: 'material', weight: 10, size: [1, 1] },
        ...inputItems,
      ],
      recipes,
    });
    expect(largeFamily.buildIssues).toEqual([]);
    expect(largeFamily.authoring).toEqual([]);
  });

  it('catches destructive salvage dominating a zero-yield intact disassembly route', () => {
    const zeroYieldIntact = checkReversibleFamily({
      items: [
        {
          id: 'fixture_zero_intact',
          name: 'Zero intact',
          category: 'misc',
          weight: 100,
          size: [1, 1],
          disassembly: {
            timeGameMinutes: 3,
            skill: 'crafting',
            yields: [{ item: 'part_a', count: 1, fractions: [0.5, 0.99], rounding: 'floor' }],
          },
          salvageTimeGameMinutes: 3,
          salvage: [{ item: 'part_a', count: 1 }],
        },
      ],
    });
    expect(zeroYieldIntact.buildIssues).toEqual([]);
    expect(zeroYieldIntact.authoring).toContainEqual(
      expect.objectContaining({
        path: 'items[0].salvage',
        message: expect.stringContaining('matches or exceeds'),
      }),
    );
  });

  it('evaluates only achievable housing failure outcomes for alternative substitution and replenishable resets', () => {
    // Part A: single failure-eligible slot (initial: A, failed: empty) can never yield A at runtime.
    const vanishesOnFailure = checkReversibleFamily({
      items: [
        {
          id: 'fixture_vanish_cell',
          name: 'Fixture vanish cell',
          category: 'misc',
          weight: 20,
          size: [1, 1],
          consumable: { capacity: 10 },
        },
        { id: 'fixture_vanish_alt', name: 'Fixture vanish alt', category: 'material', weight: 20, size: [1, 1] },
      ],
      partBlueprints: [
        {
          id: 'fixture_vanish_bp',
          failure: { among: ['slot_0'] },
          slots: [
            {
              id: 'slot_0',
              name: 'Slot 0',
              accepts: ['fixture_vanish_cell'],
              initial: { item: 'fixture_vanish_cell', condition: [0.8, 1] },
              service: { timeGameMinutes: 2 },
            },
          ],
        },
      ],
      furniture: [
        {
          id: 'fixture_vanish_housing',
          name: 'Fixture vanish housing',
          size: [1, 1, 1],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          takeApart: { parts: 'fixture_vanish_bp' },
        },
      ],
      recipeCategories: [{ id: 'fixture_vanish_cat', label: 'Vanish Housing', order: 1 }],
      recipes: [
        {
          id: 'fixture_build_vanish_housing',
          category: 'fixture_vanish_cat',
          tags: [],
          searchTerms: [],
          placementReviewOrder: 'spot-first',
          result: { entity: 'fixture_vanish_housing', count: 1 },
          timeGameMinutes: 5,
          skills: {},
          qualities: {},
          components: [
            [
              { item: 'fixture_vanish_cell', count: 1 },
              { item: 'fixture_vanish_alt', count: 1 },
            ],
          ],
        },
      ],
    });
    expect(vanishesOnFailure.buildIssues).toEqual([]);
    expect(vanishesOnFailure.authoring).toEqual([]);

    // Part B: single failure-eligible slot (initial: empty, failed: A) with no takeApart.yield DOES yield A.
    const spawnsOnFailure = checkReversibleFamily({
      items: [
        { id: 'fixture_spawn_part', name: 'Fixture spawn part', category: 'material', weight: 20, size: [1, 1] },
        { id: 'fixture_spawn_alt', name: 'Fixture spawn alt', category: 'material', weight: 20, size: [1, 1] },
      ],
      partBlueprints: [
        {
          id: 'fixture_spawn_bp',
          failure: { among: ['slot_0'] },
          slots: [
            {
              id: 'slot_0',
              name: 'Slot 0',
              accepts: ['fixture_spawn_part'],
              failed: { item: 'fixture_spawn_part', condition: [0.1, 0.2] },
              service: { timeGameMinutes: 2 },
            },
          ],
        },
      ],
      furniture: [
        {
          id: 'fixture_spawn_housing',
          name: 'Fixture spawn housing',
          size: [1, 1, 1],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          takeApart: { parts: 'fixture_spawn_bp' },
        },
      ],
      recipeCategories: [{ id: 'fixture_spawn_cat', label: 'Spawn Housing', order: 1 }],
      recipes: [
        {
          id: 'fixture_build_spawn_housing',
          category: 'fixture_spawn_cat',
          tags: [],
          searchTerms: [],
          placementReviewOrder: 'spot-first',
          result: { entity: 'fixture_spawn_housing', count: 1 },
          timeGameMinutes: 5,
          skills: {},
          qualities: {},
          components: [
            [
              { item: 'fixture_spawn_part', count: 1 },
              { item: 'fixture_spawn_alt', count: 1 },
            ],
            [{ item: 'fastener', count: 1 }],
          ],
        },
      ],
    });
    expect(spawnsOnFailure.buildIssues).toEqual([]);
    expect(spawnsOnFailure.authoring.map(({ message }) => message)).toContainEqual(
      expect.stringContaining('alternative substitution'),
    );
  });

  it('does not treat empty-to-item housing slot bookkeeping tokens as material gain when real items balance', () => {
    const emptyDualFailure = checkReversibleFamily({
      items: [
        {
          id: 'fixture_dual_fail_part',
          name: 'Fixture dual fail part',
          category: 'material',
          weight: 20,
          size: [1, 1],
        },
      ],
      partBlueprints: [
        {
          id: 'fixture_dual_fail_bp',
          failure: { among: ['slot_0', 'slot_1'] },
          slots: [
            {
              id: 'slot_0',
              name: 'Slot 0',
              accepts: ['fixture_dual_fail_part'],
              failed: { item: 'fixture_dual_fail_part', condition: [0.1, 0.2] },
              service: { timeGameMinutes: 2 },
            },
            {
              id: 'slot_1',
              name: 'Slot 1',
              accepts: ['fixture_dual_fail_part'],
              failed: { item: 'fixture_dual_fail_part', condition: [0.1, 0.2] },
              service: { timeGameMinutes: 2 },
            },
          ],
        },
      ],
      furniture: [
        {
          id: 'fixture_dual_fail_housing',
          name: 'Fixture dual fail housing',
          size: [1, 1, 1],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          takeApart: { parts: 'fixture_dual_fail_bp' },
        },
      ],
      recipeCategories: [{ id: 'fixture_dual_fail_cat', label: 'Dual Fail Housing', order: 1 }],
      recipes: [
        {
          id: 'fixture_build_dual_fail_housing',
          category: 'fixture_dual_fail_cat',
          tags: [],
          searchTerms: [],
          placementReviewOrder: 'spot-first',
          result: { entity: 'fixture_dual_fail_housing', count: 1 },
          timeGameMinutes: 5,
          skills: {},
          qualities: {},
          components: [[{ item: 'fixture_dual_fail_part', count: 1 }]],
        },
      ],
    });
    expect(emptyDualFailure.buildIssues).toEqual([]);
    expect(emptyDualFailure.authoring).toContainEqual(
      expect.objectContaining({
        path: 'recipes[0].result',
        message: expect.stringContaining('lossless wear or charge reset'),
      }),
    );
  });

  it('accounts for intact window pane shards and frame recovery in conservation and reversible family audits, while ignoring initially missing panes', () => {
    const sound = baseRegistry.sounds.values().next().value!;
    const makeWindowData = (opts: {
      initialPane: 'intact' | 'missing';
      shardCount: number;
      withFrameTakeApart: boolean;
    }) => ({
      sounds: [sound],
      items: [
        {
          id: 'fixture_window_shard',
          name: 'Fixture window shard',
          category: 'material',
          weight: 50,
          size: [1, 1],
          stack: 10,
          groundHazard: 'sharp',
        },
      ],
      furniture: [
        {
          id: 'fixture_craftable_window',
          name: 'Fixture craftable window',
          size: [2, 2, 1],
          color: '#778899',
          massKg: 15,
          material: FIXTURE_MATERIAL,
          breach: fixtureBreach(),
          window: {
            inside: 'front',
            hinge: 'low',
            thicknessBlocks: 0.2,
            frameWidthBlocks: 0.1,
            sashWidthBlocks: 0.1,
            passageLeewayMetres: 0.1,
            openTurnRadians: 1.5,
            handlingSimSeconds: 1,
            initialPane: opts.initialPane,
            initialLatched: false,
            minimumForce: 1,
            breakForce: 5,
            forceTaken: 2,
            shards: { item: 'fixture_window_shard', count: opts.shardCount },
            impactSound: sound.id,
            shatterSound: sound.id,
            glass: { color: '#aaccff', opacity: 0.4, thicknessBlocks: 0.05 },
            hardwareColor: '#555555',
            hardwareSizeBlocks: 0.05,
            remnantHeightBlocks: 0.1,
          },
          ...(opts.withFrameTakeApart
            ? {
                takeApart: {
                  yield: {
                    timeGameMinutes: 3,
                    skill: 'crafting',
                    yields: [{ item: 'part_a', count: 1, fractions: [0.5, 1] as [number, number], rounding: 'floor' }],
                  },
                },
              }
            : {}),
        },
      ],
      recipes: [
        {
          id: 'fixture_build_window',
          category: 'materials',
          tags: [],
          searchTerms: [],
          placementReviewOrder: 'spot-first',
          result: { entity: 'fixture_craftable_window', count: 1 },
          timeGameMinutes: 5,
          skills: { crafting: 0 },
          qualities: {},
          components: [
            [{ item: 'fixture_window_shard', count: 1 }],
            ...(opts.withFrameTakeApart ? [[{ item: 'part_a', count: 1 }]] : []),
          ],
        },
      ],
    });

    const intactGain = checkReversibleFamily(
      makeWindowData({ initialPane: 'intact', shardCount: 2, withFrameTakeApart: false }),
    );
    expect(intactGain.buildIssues).toContainEqual(
      expect.objectContaining({
        message: expect.stringContaining('craft-and-take-apart cycle returns more material than it consumes'),
      }),
    );

    const intactResetWithFrame = checkReversibleFamily(
      makeWindowData({ initialPane: 'intact', shardCount: 1, withFrameTakeApart: true }),
    );
    expect(intactResetWithFrame.buildIssues).toEqual([]);
    expect(intactResetWithFrame.authoring).toContainEqual(
      expect.objectContaining({
        path: 'recipes[0].result',
        message: expect.stringContaining('lossless wear or charge reset'),
      }),
    );

    const missingPane = checkReversibleFamily(
      makeWindowData({ initialPane: 'missing', shardCount: 2, withFrameTakeApart: false }),
    );
    expect(missingPane.buildIssues).toEqual([]);
    expect(missingPane.authoring).toEqual([]);
  });

  it('skips uncraftable furniture in wear-reset graph construction and bounds oversized craftable reset graphs', () => {
    const groupCount = 1000;
    const partItems = Array.from({ length: groupCount }, (_, i) => ({
      id: `fixture_reset_part_${i}`,
      name: `Reset part ${i}`,
      category: 'material' as const,
      weight: 10,
      size: [1, 1] as [number, number],
      workInProgress: false,
    }));
    const slots = Array.from({ length: groupCount }, (_, i) => ({
      id: `slot_${i}`,
      name: `Slot ${i}`,
      accepts: [`fixture_reset_part_${i}`],
      initial: { item: `fixture_reset_part_${i}`, condition: [0.8, 1] as [number, number] },
      failed: { item: `fixture_reset_part_${i}`, condition: [0.1, 0.2] as [number, number] },
      service: { timeGameMinutes: 1 },
    }));
    const blueprint = {
      id: 'fixture_shared_1000_bp',
      failure: { among: slots.map(({ id }) => id) },
      slots,
    };
    const makeFurniture = (count: number) =>
      Array.from({ length: count }, (_, i) => ({
        id: `fixture_shared_housing_${i}`,
        name: `Shared housing ${i}`,
        size: [1, 1, 1],
        color: '#808080',
        massKg: 5,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
        takeApart: { parts: 'fixture_shared_1000_bp' },
      }));

    // 1,000 uncraftable furniture definitions sharing a 1,000-group blueprint must not expand in the reset graph.
    const uncraftable = checkReversibleFamily({
      items: partItems,
      partBlueprints: [blueprint],
      furniture: makeFurniture(1000),
    });
    expect(uncraftable.buildIssues).toEqual([]);
    expect(uncraftable.authoring).toEqual([]);

    // 40 craftable furniture definitions sharing the same 1,000-group blueprint (> 65,536 reset ops) must bound cleanly.
    const craftableFurniture = makeFurniture(40);
    const craftable = checkReversibleFamily({
      items: partItems,
      partBlueprints: [blueprint],
      furniture: craftableFurniture,
      recipes: craftableFurniture.map(({ id }, i) => ({
        id: `fixture_build_shared_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        placementReviewOrder: 'spot-first',
        result: { entity: id, count: 1 },
        timeGameMinutes: 5,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: 'fastener', count: 1 }]],
      })),
    });
    expect(craftable.buildIssues).toContainEqual(
      expect.objectContaining({
        message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
      }),
    );
    // Directly exercise reversibleFamilyIssues on an unpruned registry with 40 craftable 1,000-group housings.
    const validCategory = [...baseRegistry.recipeCategories.keys()][0]!;
    const validMaterial = [...baseRegistry.furnitureMaterials.keys()][0]!;
    const validItem = [...baseRegistry.items.keys()][0]!;
    const unvalidated = overlayContent(cloneBaseRegistry(), [
      {
        source: 'fixture-bounded-reset-graph.json',
        data: {
          items: partItems,
          partBlueprints: [blueprint],
          furniture: craftableFurniture.map((furn) => ({ ...furn, material: validMaterial })),
          recipes: craftableFurniture.map(({ id }, i) => ({
            id: `fixture_build_shared_${i}`,
            category: validCategory,
            tags: [],
            searchTerms: [],
            placementReviewOrder: 'spot-first',
            result: { entity: id, count: 1 },
            timeGameMinutes: 5,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: validItem, count: 1 }]],
          })),
        },
      },
    ]);
    expect(reversibleFamilyIssues(unvalidated)).toContainEqual(
      expect.objectContaining({
        message: expect.stringContaining('cannot verify reversible wear/charge safety within solver limits'),
      }),
    );
  });

  it('prunes irrelevant unpack chains and shares dominance work budgets across exclusive-route audits', () => {
    const chainLen = 2000;
    const chainItems = Array.from({ length: chainLen }, (_, i) => ({
      id: `fixture_dom_chain_${i}`,
      name: `DC${i}`,
      category: 'misc' as const,
      weight: 10,
      size: [1, 1] as [number, number],
      workInProgress: false,
      ...(i + 1 < chainLen ? { unpack: { item: `fixture_dom_chain_${i + 1}`, count: 1, simSeconds: 1 } } : {}),
    }));
    const unrelatedTargets = Array.from({ length: 1000 }, (_, i) => ({
      id: `fixture_dom_unrel_${i}`,
      name: `DU${i}`,
      category: 'material' as const,
      weight: 5,
      size: [1, 1] as [number, number],
      workInProgress: false,
    }));
    const unrelatedSalvagers = Array.from({ length: 1000 }, (_, i) => ({
      id: `fixture_dom_src_${i}`,
      name: `DS${i}`,
      category: 'misc' as const,
      weight: 20,
      size: [1, 1] as [number, number],
      workInProgress: false,
      salvageTimeGameMinutes: 1,
      salvage: [{ item: 'fixture_dom_chain_0', count: 1 }],
      disassembly: {
        timeGameMinutes: 2,
        skill: 'crafting',
        yields: [
          {
            item: `fixture_dom_unrel_${i}`,
            count: 1,
            fractions: [0.5, 1] as [number, number],
            rounding: 'floor' as const,
          },
        ],
      },
    }));
    const pruned = overlayContent(cloneBaseRegistry(), [
      {
        source: 'fixture-dom-pruned.json',
        data: { items: [...chainItems, ...unrelatedTargets, ...unrelatedSalvagers] },
      },
    ]);
    expect(reversibleFamilyIssues(pruned)).toEqual([]);

    // Distinct queries that traverse the shared chain exhaust the shared dominance traversal budget cleanly.
    const reachableSalvagers = Array.from({ length: 600 }, (_, i) => ({
      id: `fixture_dom_reach_${i}`,
      name: `DR${i}`,
      category: 'misc' as const,
      weight: 20,
      size: [1, 1] as [number, number],
      workInProgress: false,
      salvageTimeGameMinutes: 1,
      salvage: [{ item: 'fixture_dom_chain_0', count: 1 }],
      disassembly: {
        timeGameMinutes: 2,
        skill: 'crafting',
        yields: [
          {
            item: `fixture_dom_chain_${chainLen - 1}`,
            count: 2 + i,
            fractions: [0.5, 1] as [number, number],
            rounding: 'floor' as const,
          },
        ],
      },
    }));
    const bounded = overlayContent(cloneBaseRegistry(), [
      {
        source: 'fixture-dom-budget.json',
        data: { items: [...chainItems, ...reachableSalvagers] },
      },
    ]);
    expect(reversibleFamilyIssues(bounded)).toContainEqual(
      expect.objectContaining({
        section: 'items',
        path: '.salvage',
        message: expect.stringContaining('cannot verify salvage dominance'),
      }),
    );
  });
});
