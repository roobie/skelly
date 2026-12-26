import { authoringIssues } from '@skelly/engine/content';
import { describe, expect, it } from 'vitest';
import { baseContentSources } from './baseContentFiles.ts';
import { baseRegistryWith, baseRegistry as cloneBaseRegistry } from './baseRegistry.ts';
import { buildFixtureRegistry as buildRegistry, FIXTURE_MATERIAL, fixtureBreach } from './economyFixtures.ts';

const base = baseContentSources();
const baseRegistry = cloneBaseRegistry();

describe('material-cycle and world-route admission', () => {
  it('rejects a gainful cycle through removable boarding take-apart', () => {
    const source = 'boarding-cycle-fixture.json';
    const data = {
      items: [{ id: 'fixture_plank', name: 'Fixture plank', category: 'material', weight: 1, size: [1, 1] }],
      skills: [
        { id: 'fixture_crafting', capability: 'crafting', name: 'Crafting', training: { craftingTierOffset: 1 } },
      ],
      recipeCategories: [{ id: 'fixture_fixtures', label: 'Fixtures', order: 1 }],
      boardings: [
        {
          id: 'fixture_boarding',
          name: 'Fixture boarding',
          fits: 'door',
          color: '#7a5534',
          thicknessBlocks: 0.12,
          boards: [{ from: 0.15, height: 0.1 }],
          takeApart: {
            timeGameMinutes: 5,
            skill: 'crafting',
            yields: [{ item: 'fixture_plank', count: 3, fractions: [0.5, 1], rounding: 'floor' }],
          },
        },
      ],
      recipes: [
        {
          id: 'fixture_board_door',
          category: 'fixture_fixtures',
          tags: [],
          searchTerms: [],
          result: { boarding: 'fixture_boarding', count: 1 },
          placementReviewOrder: 'spot-first',
          timeGameMinutes: 5,
          skills: {},
          qualities: {},
          components: [[{ item: 'fixture_plank', count: 2 }]],
        },
      ],
    };
    expect(buildRegistry([{ source, data }]).issues).toContainEqual(
      expect.objectContaining({
        source,
        message: expect.stringContaining('craft-and-take-apart cycle returns more material than it consumes:'),
      }),
    );
  });

  it('rejects a gainful cycle through block fallsTo.yields', () => {
    const material = baseRegistry.blockMaterials.values().next().value!;
    const blockSource = 'block-falls-cycle-fixture.json';
    const blockData = {
      items: [{ id: 'fixture_wood', name: 'Fixture wood', category: 'material', weight: 1, size: [1, 1] }],
      blockMaterials: [
        {
          ...material,
          id: 'fixture_fall_material',
          fallsTo: { yields: [{ item: 'fixture_wood', count: 3 }] },
          rubble: [{ item: 'fixture_wood', count: 1 }],
          flammability: undefined,
        },
      ],
      blocks: [
        {
          id: 'fixture_fall_block',
          name: 'Fixture fall block',
          color: '#7a5534',
          solid: true,
          opaque: true,
          material: 'fixture_fall_material',
        },
      ],
      recipeCategories: [{ id: 'fixture_fixtures', label: 'Fixtures', order: 1 }],
      recipes: [
        {
          id: 'fixture_build_fall_block',
          category: 'fixture_fixtures',
          tags: [],
          searchTerms: [],
          result: { block: 'fixture_fall_block', count: 1 },
          placementReviewOrder: 'spot-first',
          timeGameMinutes: 5,
          skills: {},
          qualities: {},
          components: [[{ item: 'fixture_wood', count: 2 }]],
        },
      ],
    };
    expect(
      buildRegistry([...base, { source: blockSource, data: blockData }]).issues.filter(
        (issue) => issue.source === blockSource,
      ),
    ).toContainEqual(
      expect.objectContaining({
        source: blockSource,
        message: expect.stringContaining('craft-and-take-apart cycle returns more material than it consumes:'),
      }),
    );
  });

  it('rejects a gainful cycle through furniture ruin.debris', () => {
    const ruinSource = 'furniture-ruin-cycle-fixture.json';
    const ruinData = {
      items: [{ id: 'fixture_metal', name: 'Fixture metal', category: 'material', weight: 1, size: [1, 1] }],
      furniture: [
        {
          id: 'fixture_ruin_piece',
          name: 'Fixture ruin piece',
          size: [1, 1, 1],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          ruin: { debris: [{ item: 'fixture_metal', count: 3 }] },
        },
      ],
      recipeCategories: [{ id: 'fixture_fixtures', label: 'Fixtures', order: 1 }],
      recipes: [
        {
          id: 'fixture_build_ruin_piece',
          category: 'fixture_fixtures',
          tags: [],
          searchTerms: [],
          result: { entity: 'fixture_ruin_piece', count: 1 },
          placementReviewOrder: 'review-first',
          timeGameMinutes: 5,
          skills: {},
          qualities: {},
          components: [[{ item: 'fixture_metal', count: 2 }]],
        },
      ],
    };
    expect(buildRegistry([{ source: ruinSource, data: ruinData }]).issues).toContainEqual(
      expect.objectContaining({
        source: ruinSource,
        message: expect.stringContaining('craft-and-take-apart cycle returns more material than it consumes:'),
      }),
    );
  });

  it('treats uncraftable world furniture ruin debris as finite harvest rather than a cycle', () => {
    const harvestSource = 'finite-world-harvest-fixture.json';
    const harvestData = {
      items: [{ id: 'fixture_metal', name: 'Fixture metal', category: 'material', weight: 1, size: [1, 1] }],
      furniture: [
        {
          id: 'fixture_uncraftable_wreck',
          name: 'Fixture uncraftable wreck',
          size: [1, 1, 1],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          ruin: { debris: [{ item: 'fixture_metal', count: 99 }] },
        },
      ],
    };
    expect(buildRegistry([{ source: harvestSource, data: harvestData }]).issues).toEqual([]);
  });

  it('uses maximum rounded recovery at attainable skill and tool levels in cycle validation', () => {
    const boardingSource = 'rounded-boarding-fixture.json';
    const boardingData = {
      items: [{ id: 'fixture_plank', name: 'Fixture plank', category: 'material', weight: 1, size: [1, 1] }],
      skills: [
        { id: 'fixture_crafting', capability: 'crafting', name: 'Crafting', training: { craftingTierOffset: 1 } },
      ],
      recipeCategories: [{ id: 'fixture_fixtures', label: 'Fixtures', order: 1 }],
      boardings: [
        {
          id: 'fixture_rounded_boarding',
          name: 'Fixture rounded boarding',
          fits: 'door',
          color: '#7a5534',
          thicknessBlocks: 0.12,
          boards: [{ from: 0.15, height: 0.1 }],
          takeApart: {
            timeGameMinutes: 5,
            skill: 'crafting',
            // Max rounded recovery is floor(3 * 0.5) = 1 < 2 input planks, so this is strictly lossy.
            yields: [{ item: 'fixture_plank', count: 3, fractions: [0.25, 0.5], rounding: 'floor' }],
          },
        },
      ],
      recipes: [
        {
          id: 'fixture_board_rounded',
          category: 'fixture_fixtures',
          tags: [],
          searchTerms: [],
          result: { boarding: 'fixture_rounded_boarding', count: 1 },
          placementReviewOrder: 'spot-first',
          timeGameMinutes: 5,
          skills: {},
          qualities: {},
          components: [[{ item: 'fixture_plank', count: 2 }]],
        },
      ],
    };
    expect(buildRegistry([{ source: boardingSource, data: boardingData }]).issues).toEqual([]);

    const toolBonusData = (toolLevel: number) => ({
      items: [
        { id: 'fixture_plank', name: 'Fixture plank', category: 'material', weight: 1, size: [1, 1] },
        {
          id: 'fixture_lever',
          name: 'Fixture lever',
          category: 'tool',
          weight: 1,
          size: [1, 1],
          tool: { qualities: { prying: toolLevel } },
        },
        {
          id: 'fixture_crate',
          name: 'Fixture crate',
          category: 'misc',
          weight: 1,
          size: [1, 1],
          disassembly: {
            timeGameMinutes: 5,
            skill: 'crafting',
            yields: [
              {
                item: 'fixture_plank',
                count: 4,
                fractions: [0.25, 0.5],
                rounding: 'floor',
                // Level 1 bonus -> floor(4 * 0.5) = 2 (balanced); level 3 bonus -> floor(4 * 1.0) = 4 (gain).
                toolModifier: { quality: 'prying', bonusByLevel: [0, 0.25, 0.5] },
              },
            ],
          },
        },
      ],
      skills: [
        { id: 'fixture_crafting', capability: 'crafting', name: 'Crafting', training: { craftingTierOffset: 1 } },
      ],
      recipeCategories: [{ id: 'fixture_materials', label: 'Materials', order: 1 }],
      recipes: [
        {
          id: 'fixture_make_crate',
          category: 'fixture_materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_crate', count: 1 },
          timeGameMinutes: 5,
          skills: {},
          qualities: {},
          components: [[{ item: 'fixture_plank', count: 2 }]],
        },
      ],
    });
    expect(buildRegistry([{ source: 'tool-bonus-bounded.json', data: toolBonusData(1) }]).issues).toEqual([]);
    expect(buildRegistry([{ source: 'tool-bonus-gain.json', data: toolBonusData(3) }]).issues).toContainEqual(
      expect.objectContaining({
        source: 'tool-bonus-gain.json',
        message: expect.stringContaining('craft-and-take-apart cycle returns more material than it consumes:'),
      }),
    );
  });

  it('follows runtime block break yields and facingBlocks placement outputs without impossible ops', () => {
    const material = baseRegistry.blockMaterials.values().next().value!;
    // Non-rubble block with fallsTo.yields (1 plank) never yields material.rubble (3 planks) on direct break.
    const standingSource = 'standing-falls-yields-fixture.json';
    const standingData = {
      items: [{ id: 'fixture_wood', name: 'Fixture wood', category: 'material', weight: 1, size: [1, 1] }],
      blockMaterials: [
        {
          ...material,
          id: 'fixture_nonrubble_material',
          fallsTo: { yields: [{ item: 'fixture_wood', count: 1 }] },
          rubble: [{ item: 'fixture_wood', count: 3 }],
          flammability: undefined,
        },
      ],
      blocks: [
        {
          id: 'fixture_standing_wall',
          name: 'Fixture standing wall',
          color: '#7a5534',
          solid: true,
          opaque: true,
          material: 'fixture_nonrubble_material',
        },
      ],
      recipeCategories: [{ id: 'fixture_fixtures', label: 'Fixtures', order: 1 }],
      recipes: [
        {
          id: 'fixture_build_standing_wall',
          category: 'fixture_fixtures',
          tags: [],
          searchTerms: [],
          result: { block: 'fixture_standing_wall', count: 1 },
          placementReviewOrder: 'spot-first',
          timeGameMinutes: 5,
          skills: {},
          qualities: {},
          components: [[{ item: 'fixture_wood', count: 2 }]],
        },
      ],
    };
    expect(
      buildRegistry([...base, { source: standingSource, data: standingData }]).issues.filter(
        (issue) => issue.source === standingSource,
      ),
    ).toEqual([]);

    // Unbreakable, non-crumbling standing block never yields its own material.rubble directly; only its fallen remnant
    // rubble is attainable. Flipping breakable or crumblesUnderLoad makes the larger direct rubble attainable and flags gain.
    const unbreakableCase = (flags: { breakable: boolean; crumblesUnderLoad: boolean }) => {
      const source = 'unbreakable-block-fixture.json';
      const data = {
        items: [{ id: 'fixture_wood', name: 'Fixture wood', category: 'material', weight: 1, size: [1, 1] }],
        blockMaterials: [
          {
            ...material,
            id: 'fixture_remnant_material',
            breakable: false,
            crumblesUnderLoad: false,
            fallsTo: { yields: [{ item: 'fixture_wood', count: 1 }] },
            rubble: [{ item: 'fixture_wood', count: 1 }],
            flammability: undefined,
          },
          {
            ...material,
            id: 'fixture_slab_material',
            breakable: flags.breakable,
            crumblesUnderLoad: flags.crumblesUnderLoad,
            fallsTo: { block: 'fixture_remnant_block' },
            rubble: [{ item: 'fixture_wood', count: 3 }],
            flammability: undefined,
          },
        ],
        blocks: [
          {
            id: 'fixture_remnant_block',
            name: 'Fixture remnant',
            color: '#665544',
            solid: true,
            opaque: true,
            material: 'fixture_remnant_material',
          },
          {
            id: 'fixture_slab_block',
            name: 'Fixture slab',
            color: '#776655',
            solid: true,
            opaque: true,
            material: 'fixture_slab_material',
          },
        ],
        recipeCategories: [{ id: 'fixture_fixtures', label: 'Fixtures', order: 1 }],
        recipes: [
          {
            id: 'fixture_build_slab',
            category: 'fixture_fixtures',
            tags: [],
            searchTerms: [],
            result: { block: 'fixture_slab_block', count: 1 },
            placementReviewOrder: 'spot-first',
            timeGameMinutes: 5,
            skills: {},
            qualities: {},
            components: [[{ item: 'fixture_wood', count: 2 }]],
          },
        ],
      };
      return buildRegistry([...base, { source, data }]).issues.filter((issue) => issue.source === source);
    };
    expect(unbreakableCase({ breakable: false, crumblesUnderLoad: false })).toEqual([]);
    expect(unbreakableCase({ breakable: true, crumblesUnderLoad: false })).toContainEqual(
      expect.objectContaining({ message: expect.stringContaining('more material than it consumes') }),
    );
    expect(unbreakableCase({ breakable: false, crumblesUnderLoad: true })).toContainEqual(
      expect.objectContaining({ message: expect.stringContaining('more material than it consumes') }),
    );

    // With facingBlocks, runtime only places facingBlocks.x or facingBlocks.z, never result.block.
    const facingSource = 'facing-blocks-fixture.json';
    const facingData = {
      items: [{ id: 'fixture_wood', name: 'Fixture wood', category: 'material', weight: 1, size: [1, 1] }],
      blockMaterials: [
        {
          ...material,
          id: 'fixture_heavy_material',
          structural: true,
          fallsTo: { yields: [{ item: 'fixture_wood', count: 5 }] },
          rubble: [{ item: 'fixture_wood', count: 5 }],
          flammability: undefined,
        },
        {
          ...material,
          id: 'fixture_beam_material',
          structural: true,
          fallsTo: { yields: [{ item: 'fixture_wood', count: 1 }] },
          rubble: [{ item: 'fixture_wood', count: 1 }],
          flammability: undefined,
        },
      ],
      blocks: [
        {
          id: 'fixture_unused_result',
          name: 'Fixture unused result',
          color: '#7a5534',
          solid: true,
          opaque: true,
          material: 'fixture_heavy_material',
          loadPath: { kind: 'beam', axis: 'x', span: 4 },
        },
        {
          id: 'fixture_beam_x',
          name: 'Fixture beam X',
          color: '#7a5534',
          solid: true,
          opaque: true,
          material: 'fixture_beam_material',
          loadPath: { kind: 'beam', axis: 'x', span: 4 },
        },
        {
          id: 'fixture_beam_z',
          name: 'Fixture beam Z',
          color: '#7a5534',
          solid: true,
          opaque: true,
          material: 'fixture_beam_material',
          loadPath: { kind: 'beam', axis: 'z', span: 4 },
        },
      ],
      recipeCategories: [{ id: 'fixture_fixtures', label: 'Fixtures', order: 1 }],
      recipes: [
        {
          id: 'fixture_build_beam',
          category: 'fixture_fixtures',
          tags: [],
          searchTerms: [],
          result: { block: 'fixture_unused_result', count: 1 },
          facingBlocks: { x: 'fixture_beam_x', z: 'fixture_beam_z' },
          placementReviewOrder: 'spot-first',
          timeGameMinutes: 5,
          skills: {},
          qualities: {},
          components: [[{ item: 'fixture_wood', count: 2 }]],
        },
      ],
    };
    expect(
      buildRegistry([...base, { source: facingSource, data: facingData }]).issues.filter(
        (issue) => issue.source === facingSource,
      ),
    ).toEqual([]);
  });

  it('accounts for seeded housing parts and factory-installed comesWith components in cycle validation', () => {
    const housingCase = (
      slots: readonly Record<string, unknown>[],
      inputCount: number,
      debris?: readonly { item: string; count: number }[],
    ) => ({
      items: [{ id: 'fixture_coil', name: 'Fixture coil', category: 'material', weight: 1, size: [1, 1] }],
      partBlueprints: [{ id: 'fixture_blueprint', slots }],
      furniture: [
        {
          id: 'fixture_housing',
          name: 'Fixture housing',
          size: [1, 1, 1],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          takeApart: { parts: 'fixture_blueprint' },
          ...(debris ? { ruin: { debris } } : {}),
        },
      ],
      recipeCategories: [{ id: 'fixture_fixtures', label: 'Fixtures', order: 1 }],
      recipes: [
        {
          id: 'fixture_build_housing',
          category: 'fixture_fixtures',
          tags: [],
          searchTerms: [],
          result: { entity: 'fixture_housing', count: 1 },
          placementReviewOrder: 'review-first',
          timeGameMinutes: 5,
          skills: {},
          qualities: {},
          components: [[{ item: 'fixture_coil', count: inputCount }]],
        },
      ],
    });
    const seededSlot = (id: string) => ({
      id,
      name: id,
      accepts: ['fixture_coil'],
      initial: { item: 'fixture_coil', condition: [0.8, 1] },
      service: { timeGameMinutes: 2 },
    });
    const emptySlot = (id: string) => ({
      id,
      name: id,
      accepts: ['fixture_coil'],
      service: { timeGameMinutes: 2 },
    });

    // Two seeded slots on a housing crafted from one coil gain stock.
    expect(
      buildRegistry([{ source: 'seeded-gain.json', data: housingCase([seededSlot('a'), seededSlot('b')], 1) }]).issues,
    ).toContainEqual(
      expect.objectContaining({
        source: 'seeded-gain.json',
        message: expect.stringContaining('craft-and-take-apart cycle returns more material than it consumes:'),
      }),
    );

    // One seeded slot coexisting with two debris coils on a housing crafted from two coils gains stock.
    expect(
      buildRegistry([
        {
          source: 'seeded-plus-debris.json',
          data: housingCase([seededSlot('a')], 2, [{ item: 'fixture_coil', count: 2 }]),
        },
      ]).issues,
    ).toContainEqual(
      expect.objectContaining({
        source: 'seeded-plus-debris.json',
        message: expect.stringContaining('craft-and-take-apart cycle returns more material than it consumes:'),
      }),
    );

    // Empty slots accepting player-fitted replacements never count as generated stock.
    expect(
      buildRegistry([{ source: 'empty-housing.json', data: housingCase([emptySlot('a'), emptySlot('b')], 1) }]).issues,
    ).toEqual([]);

    // Crafting a device that comes with a removable cell and disassembling it back to its casing mints cells.
    const comesWithGain = {
      items: [
        { id: 'fixture_casing', name: 'Casing', category: 'material', weight: 1, size: [1, 1] },
        {
          id: 'fixture_cell',
          name: 'Cell',
          category: 'material',
          weight: 1,
          size: [1, 1],
          consumable: { capacity: 1 },
        },
        {
          id: 'fixture_lamp',
          name: 'Lamp',
          category: 'light',
          weight: 1,
          size: [1, 1],
          consumableSlot: {
            accepts: ['fixture_cell'],
            comesWith: 'fixture_cell',
            swapSimSeconds: 1,
            drainPerGameHour: 1,
          },
          disassembly: {
            timeGameMinutes: 2,
            skill: 'crafting',
            yields: [{ item: 'fixture_casing', count: 1, fractions: [0.5, 1], rounding: 'floor' }],
          },
        },
      ],
      skills: [
        { id: 'fixture_crafting', capability: 'crafting', name: 'Crafting', training: { craftingTierOffset: 1 } },
      ],
      recipeCategories: [{ id: 'fixture_materials', label: 'Materials', order: 1 }],
      recipes: [
        {
          id: 'fixture_make_lamp',
          category: 'fixture_materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_lamp', count: 1 },
          timeGameMinutes: 2,
          skills: {},
          qualities: {},
          components: [[{ item: 'fixture_casing', count: 1 }]],
        },
      ],
    };
    expect(buildRegistry([{ source: 'comes-with-gain.json', data: comesWithGain }]).issues).toContainEqual(
      expect.objectContaining({
        source: 'comes-with-gain.json',
        message: expect.stringContaining('craft-and-take-apart cycle returns more material than it consumes:'),
      }),
    );
  });

  it('keeps liquid-only component recipes outside the solid stock-dominance rule', () => {
    const source = 'liquid-only-cycle-fixture.json';
    const data = {
      liquids: [{ id: 'fixture_oil', name: 'Fixture oil', densityGramsPerMillilitre: 1 }],
      items: [
        {
          id: 'fixture_bottle',
          name: 'Fixture bottle',
          category: 'tool',
          weight: 1,
          size: [1, 1],
          vessel: { capacityMicrolitres: 100, accepts: ['fixture_oil'], initialContents: { kind: 'empty' } },
        },
        { id: 'fixture_wick', name: 'Fixture wick', category: 'material', weight: 1, size: [1, 1] },
        {
          id: 'fixture_lantern',
          name: 'Fixture lantern',
          category: 'misc',
          weight: 1,
          size: [1, 1],
          disassembly: {
            timeGameMinutes: 2,
            skill: 'crafting',
            yields: [{ item: 'fixture_wick', count: 2, fractions: [0.5, 1], rounding: 'floor' }],
            liquidRecovery: { fractions: [0.5, 1], rounding: 'floor' },
          },
        },
      ],
      skills: [
        { id: 'fixture_crafting', capability: 'crafting', name: 'Crafting', training: { craftingTierOffset: 1 } },
      ],
      recipeCategories: [{ id: 'fixture_supplies', label: 'Supplies', order: 1 }],
      recipes: [
        {
          id: 'fixture_make_lantern',
          category: 'fixture_supplies',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_lantern', count: 1 },
          timeGameMinutes: 2,
          skills: {},
          qualities: {},
          components: [[{ item: 'fixture_wick', count: 1 }], [{ liquid: 'fixture_oil', volumeMicrolitres: 50 }]],
        },
      ],
    };
    expect(buildRegistry([{ source, data }]).issues).toEqual([]);
  });

  it('catches wear resets on condition-bearing vehicle parts', () => {
    const vehicleBlueprint = [...baseRegistry.vehicleBlueprints.values()][0]!;
    const vehiclePart = vehicleBlueprint.fittings
      .map((fitting) => baseRegistry.items.get(fitting.part))
      .find(
        (item): item is NonNullable<typeof item> =>
          item !== undefined &&
          item.vehicle !== undefined &&
          !item.tool &&
          !item.weapon &&
          !item.firearm &&
          !item.wearable &&
          !item.container &&
          !item.consumable &&
          !item.consumableSlot &&
          !item.vessel &&
          !item.light &&
          !item.igniter,
      );
    expect(vehiclePart).toBeDefined();
    const validCategory = [...baseRegistry.recipeCategories.keys()][0]!;
    const vehiclePartResetRegistry = baseRegistryWith([
      {
        source: 'fixture-vehicle-part-reset.json',
        data: {
          recipes: [
            {
              id: 'refresh_vehicle_part',
              category: validCategory,
              tags: [],
              searchTerms: [],
              result: { item: vehiclePart!.id, count: 1 },
              timeGameMinutes: 3,
              skills: { crafting: 0 },
              qualities: {},
              components: [[{ item: vehiclePart!.id, count: 1 }]],
            },
          ],
        },
      },
    ]);
    expect(authoringIssues(vehiclePartResetRegistry)).toContainEqual(
      expect.objectContaining({
        source: 'fixture-vehicle-part-reset.json',
        message: expect.stringContaining('lossless wear or charge reset'),
      }),
    );
  });
});
