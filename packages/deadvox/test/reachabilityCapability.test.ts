import {
  buildStaticIndex,
  checkHoldoutStructuralFloor,
  checkHoldoutZeroBook,
  checkReachability,
  checkSourceSinkLints,
  checkStartReachability,
  type FurnitureDef,
  type ItemDef,
  type RecipeDef,
} from '@skelly/engine/content';
import type { Actor } from '@skelly/engine/internal/core/actorState.ts';
import { authoredLayoutIssues } from '@skelly/engine/internal/core/authoredLayout.ts';
import { bashBlock } from '@skelly/engine/internal/core/blockDamage.ts';
import { CONSUMABLE_SLOT, drawConsumable } from '@skelly/engine/internal/core/consumable.ts';
import { consumableCovers, drainOver } from '@skelly/engine/internal/core/consumableSlot.ts';
import { authoringReuse, validateContent } from '@skelly/engine/internal/core/content.ts';
import { setInitialFill } from '@skelly/engine/internal/core/fill.ts';
import { assertCraftedLiquids, type Item, repairCeiling } from '@skelly/engine/internal/core/items.ts';
import { fixedItemIssue } from '@skelly/engine/internal/core/placementLoot.ts';
import type { ReachPlayer } from '@skelly/engine/internal/core/reach.ts';
import { spentCaseId, vehicleFittingSpecKey } from '@skelly/engine/internal/core/reachabilityIndex.ts';
import { evaluatePowerState, type StaticPowerNode } from '@skelly/engine/internal/core/reachabilityPower.ts';
import type { ComposedSiteDef } from '@skelly/engine/internal/core/schema/scenarios.ts';
import type { StartDef } from '@skelly/engine/internal/core/schema/starts.ts';
import type { SiteLayoutDef } from '@skelly/engine/internal/core/schema.ts';
import { gameHours, gameMinutes, gamePerHour, simRate, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { vehicleContentIssues } from '@skelly/engine/internal/core/vehicleBlueprint.ts';
import { parkedRoom } from '@skelly/engine/internal/core/vehicleProjection.ts';
import { downedBodyPlan } from '@skelly/engine/internal/game/downedBody.ts';
import { Inventory, planCraft } from '@skelly/engine/inventory';
import { bindReach, pryPlan } from '@skelly/engine/sim';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { fixtureEconomy, fixtureLootContext } from './economyFixtures.ts';
import { fixtureReentry } from './fixtures/debugStarts.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';

const assertValidContent = (data: Record<string, unknown>): void => {
  const issues = validateContent({ source: 'fixture.json', data });
  if (issues.length > 0) {
    throw new Error(`Invalid fixture content:\n${issues.map((i) => `${i.path}: ${i.message}`).join('\n')}`);
  }
};

const putItem = (registry: ReturnType<typeof fresh>, def: ItemDef): void => {
  assertValidContent({ items: [def] });
  registry.items.set(def.id, def);
};

const putFurniture = (registry: ReturnType<typeof fresh>, def: FurnitureDef): void => {
  assertValidContent({ furniture: [def] });
  registry.furniture.set(def.id, def);
};

const putRecipe = (registry: ReturnType<typeof fresh>, def: RecipeDef): void => {
  assertValidContent({ recipes: [def] });
  registry.recipes.set(def.id, def);
};

const putLoot = (
  registry: ReturnType<typeof fresh>,
  def: NonNullable<ReturnType<ReturnType<typeof fresh>['loot']['get']>>,
): void => {
  assertValidContent({ loot: [def] });
  registry.loot.set(def.id, def);
};

const putPowerDevice = (
  registry: ReturnType<typeof fresh>,
  def: NonNullable<ReturnType<ReturnType<typeof fresh>['powerDevices']['get']>>,
): void => {
  assertValidContent({ powerDevices: [def] });
  registry.powerDevices.set(def.id, def);
};

const putVehicleState = (
  registry: ReturnType<typeof fresh>,
  def: NonNullable<ReturnType<ReturnType<typeof fresh>['vehicleStates']['get']>>,
): void => {
  assertValidContent({ vehicleStates: [def] });
  registry.vehicleStates.set(def.id, def);
};

const putVehicleMount = (
  registry: ReturnType<typeof fresh>,
  def: NonNullable<ReturnType<ReturnType<typeof fresh>['vehicleMounts']['get']>>,
): void => {
  assertValidContent({ vehicleMounts: [def] });
  registry.vehicleMounts.set(def.id, def);
};

const putVehicleBlueprint = (
  registry: ReturnType<typeof fresh>,
  def: NonNullable<ReturnType<ReturnType<typeof fresh>['vehicleBlueprints']['get']>>,
): void => {
  assertValidContent({ vehicleBlueprints: [def] });
  registry.vehicleBlueprints.set(def.id, def);
};

const putValidLayout = (registry: ReturnType<typeof fresh>, def: SiteLayoutDef): void => {
  assertValidContent({ layouts: [def] });
  const issues = authoredLayoutIssues(def, registry);
  if (issues.length > 0) {
    throw new Error(`Invalid fixture layout "${def.id}":\n${issues.map(([p, m]) => `${p}: ${m}`).join('\n')}`);
  }
  registry.layouts.set(def.id, def);
};

const setFixturePlayerBandAt = (registry: ReturnType<typeof fresh>, from: number, word: string): string => {
  const playerInv = [...registry.inventory.values()].find((i) => i.capability === 'player')!;
  const { color } = playerInv.conditionBands[0]!;
  const updated = {
    ...playerInv,
    repairCeiling: 'fixture_band_pristine',
    conditionBands: [
      { from: 0, word: 'fixture_band_low', color },
      { from, word, color },
      { from: 1, word: 'fixture_band_pristine', color },
    ],
  };
  assertValidContent({ inventory: [updated] });
  registry.inventory.set(updated.id, updated);
  return word;
};

const fixtureLightVehicleKit = (registry: ReturnType<typeof fresh>, mountId = 'fixture_light_mount') => {
  const car = structuredClone(baseline.vehicleBlueprints.get('hatchback')!);
  const wheelFit = car.fittings.find(
    (f) => f.service && baseline.items.get(f.part)!.vehicle!.capabilities.includes('wheel'),
  )!;
  const wheelItem = baseline.items.get(wheelFit.part)!;
  const { stowed: _kit, service: _noService, site: _noSite, spin: _noSpin, ...bareFit } = wheelFit;
  const {
    service: _noPartSvc,
    addon: _noAddon,
    opening: _noOpen,
    tyre: _noTyre,
    tyreVoice: _noTyreVoice,
    ...vehBase
  } = wheelItem.vehicle!;
  registry.vehicleMounts.set(mountId, { id: mountId, name: mountId, capability: 'light' });
  return { car, wheelItem, bareFit, vehBase, mountId };
};

const putParkedVehicleTemplate = (
  registry: ReturnType<typeof fresh>,
  id: string,
  vehicle: { readonly blueprint: string; readonly facing: 'n' | 'e' | 's' | 'w'; readonly removed?: readonly string[] },
): void => {
  const floorBlock = baseline.blocks.find((block) => block.solid)!.id;
  const [width, height, depth] = parkedRoom(
    registry,
    { blueprint: vehicle.blueprint, facing: vehicle.facing },
    0.5,
  ).size;
  const template = {
    id,
    lootContext: fixtureLootContext(),
    size: [width, height + 1, depth] as [number, number, number],
    palette: {
      F: floorBlock,
      V: {
        vehicle: {
          blueprint: vehicle.blueprint,
          facing: vehicle.facing,
          ...(vehicle.removed === undefined ? {} : { removed: [...vehicle.removed] }),
        },
      },
    },
    layers: [
      Array.from({ length: depth }, () => 'F'.repeat(width)),
      ...Array.from({ length: height }, () => Array.from({ length: depth }, () => 'V'.repeat(width))),
    ],
  };
  assertValidContent({ templates: [template] });
  registry.templates.set(id, template);
};

const ALWAYS_FULL_FRACTIONS = [0.5, 1];
const ONE_SOCKET = [
  { position: [0, 0, 0] as [number, number, number], pickSize: [0.2, 0.2, 0.2] as [number, number, number] },
];
const TWO_SOCKETS = [...ONE_SOCKET, ...ONE_SOCKET];
const THREE_SOCKETS = [...TWO_SOCKETS, ...ONE_SOCKET];

const baseline = baseRegistry();

const fresh = () => {
  const cloned: Record<string, unknown> = { ...baseline };
  for (const [key, value] of Object.entries(baseline)) {
    if (value instanceof Map) {
      cloned[key] = new Map([...value].map(([id, definition]) => [id, structuredClone(definition)]));
    } else if (Array.isArray(value)) {
      cloned[key] = structuredClone(value);
    }
  }
  const registry = cloned as unknown as ReturnType<typeof baseRegistry>;
  putFurniture(registry, {
    ...registry.furniture.get('crate')!,
    id: 'fixture_box',
    size: [1, 1, 1],
    shape: [{ position: [0, 0, 0], size: [1, 1, 1] }],
    ruin: undefined,
    takeApart: undefined,
  });
  return registry;
};

const materialItem = (id: string, extra: Partial<ItemDef> = {}): ItemDef => ({
  id,
  workInProgress: false,
  name: id,
  category: 'material',
  weight: 1,
  size: [1, 1],
  ...extra,
});

const plainRecipe = (id: string, resultItem: string, extra: Partial<RecipeDef> = {}): RecipeDef => ({
  id,
  category: 'fixture_category',
  tags: [],
  searchTerms: [],
  result: { item: resultItem, count: 1 },
  timeGameMinutes: gameMinutes(1),
  skills: {},
  qualities: {},
  components: [],
  ...extra,
});

const minimalStart = (id: string, site: string, extra: Partial<StartDef> = {}): StartDef => ({
  id,
  reentry: fixtureReentry(),
  abilities: [],
  pools: [],
  site,
  kit: [],
  wounds: [],
  skills: {},
  recipes: [],
  ...extra,
});

const simpleLayout = (id: string, templateId: string, extra: Partial<SiteLayoutDef> = {}): SiteLayoutDef => ({
  id,
  lootContext: fixtureLootContext(),
  demo: false,
  bounds: { x0: 0, z0: 0, x1: 8, z1: 8 },
  ground: 0,
  terrain: [],
  buildings: [{ template: templateId, position: [1, 0, 1], rotation: 0 }],
  player: { position: [0.5, 0.5, 0.5], bearing: 0 },
  actors: [],
  woodlands: [],
  tracks: [],
  ...extra,
});

const makeFixturePiece = (
  registry: ReturnType<typeof fresh>,
  id: string,
  spec: {
    readonly size: [number, number, number];
    readonly layers: string[][];
    readonly palette: NonNullable<ReturnType<typeof registry.mapPieces.get>>['palette'];
    readonly style?: string | undefined;
  },
) => ({
  id,
  lootContext: fixtureLootContext(),
  size: spec.size,
  style: spec.style ?? baseline.mapStyles.keys().next().value!,
  layers: spec.layers,
  palette: spec.palette,
  ownership: {
    layers: spec.layers.map((layer) =>
      layer.map((row) =>
        [...row]
          .map((ch) => {
            if (ch === '.') {
              return '.';
            }
            const entry = spec.palette[ch];
            return entry && 'spawn' in entry && entry.spawn !== undefined ? '.' : 'S';
          })
          .join(''),
      ),
    ),
  },
  anchors: {},
  ports: [],
});

const makeSingleSlotChoiceAssembly = (id: string, slotSize: [number, number, number], pieceIds: readonly string[]) => ({
  id,
  lootContext: fixtureLootContext(),
  size: slotSize,
  slots: [
    {
      id: 'only_slot',
      at: [0, 0, 0] as [number, number, number],
      size: slotSize,
      turn: 0 as const,
      choices: pieceIds.map((pieceId) => ({ ref: { kind: 'piece' as const, id: pieceId }, weight: 1 })),
    },
  ],
  joins: [],
  anchors: {},
  ports: [],
});

const findDamagingBlockAndWeapon = (
  registry: ReturnType<typeof fresh>,
): { readonly block: (typeof registry.blocks)[number]; readonly weapon: ItemDef } => {
  const excluded = new Set(['grass', 'dirt', 'rock']);
  for (const block of registry.blocks) {
    const mat = block.solid ? registry.blockMaterials.get(block.material) : undefined;
    if (!(mat?.breakable && mat.durability >= 20) || excluded.has(block.id)) {
      continue;
    }
    const weapon = [...registry.items.values()].find((item) => {
      const melee = item.weapon?.melee;
      if (!(melee && Object.hasOwn(mat.resistance, melee.type))) {
        return false;
      }
      const hit = bashBlock({ material: mat, damage: 0 }, { strength: melee.impulse, kind: melee.type });
      return hit.outcome === 'damaged' && hit.damage > 0 && hit.damage < mat.durability;
    });
    if (weapon) {
      return { block, weapon };
    }
  }
  throw new Error('Expected a breakable non-terrain block and damaging melee weapon in baseline content');
};

const pileKit = (
  entries: readonly {
    readonly id: string;
    readonly item: string;
    readonly count?: number;
    readonly condition?: number;
    readonly fill?: number;
  }[],
): StartDef['kit'] =>
  entries.map((entry) => ({
    ...entry,
    destination: { kind: 'pile' as const, pos: [1, 0, 1] as [number, number, number] },
  }));

const setProgression = (
  registry: ReturnType<typeof fresh>,
  patch: Partial<NonNullable<ReturnType<typeof registry.skillProgression.get>>>,
): void => {
  const row = [...registry.skillProgression.values()].find((entry) => entry.capability === 'progression')!;
  registry.skillProgression.set(row.id, { ...row, ...patch });
};

const noWorld = { sites: new Set<string>() };

describe('runtime-faithful capability validation', () => {
  it('blocks cross-site leaks under strict site scoping and rejects components only reachable without tools', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    for (const id of ['fixture_a', 'fixture_b', 'fixture_ab', 'fixture_locked_part', 'fixture_uses_locked']) {
      putItem(registry, materialItem(id));
    }
    putItem(
      registry,
      materialItem('fixture_locked_donor', {
        disassembly: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: { fixturespecialsaw: 2 },
          yields: [{ item: 'fixture_locked_part', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
        },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_special_saw', { category: 'tool', tool: { qualities: { fixturespecialsaw: 2 } } }),
    );
    registry.templates.set('fixture_tpl_a', {
      id: 'fixture_tpl_a',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['C']],
      palette: {
        C: {
          furniture: 'fixture_box',
          items: [
            { item: 'fixture_a', count: 1 },
            { item: 'fixture_locked_donor', count: 1 },
          ],
        },
      },
    });
    registry.templates.set('fixture_tpl_b', {
      id: 'fixture_tpl_b',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['C']],
      palette: { C: { furniture: 'fixture_box', items: [{ item: 'fixture_b', count: 1 }] } },
    });
    registry.layouts.set('site_a', simpleLayout('site_a', 'fixture_tpl_a'));
    registry.layouts.set('site_b', simpleLayout('site_b', 'fixture_tpl_b'));
    registry.recipes.set(
      'fixture_combine',
      plainRecipe('fixture_combine', 'fixture_ab', {
        components: [[{ item: 'fixture_a', count: 1 }], [{ item: 'fixture_b', count: 1 }]],
      }),
    );
    registry.recipes.set(
      'fixture_needs_locked_part',
      plainRecipe('fixture_needs_locked_part', 'fixture_uses_locked', {
        components: [[{ item: 'fixture_locked_part', count: 1 }]],
        coreStage: 0,
        skillUnlock: { skill: 'crafting', level: 0 },
      }),
    );

    // Cross-site scoping
    const start = minimalStart('start_a', 'site_a', { recipes: ['fixture_combine'] });
    const wholeStack = checkStartReachability(registry, start, { recipes: new Set(['fixture_combine']) });
    expect(wholeStack.issues).toEqual([]);
    expect(wholeStack.toolReachable.has('fixture_ab')).toBe(true);

    const siteScoped = checkStartReachability(registry, start, {
      sites: new Set(['site_a']),
      recipes: new Set(['fixture_combine']),
    });
    expect(siteScoped.toolReachable.has('fixture_ab')).toBe(false);
    expect(siteScoped.issues).toContainEqual(
      expect.objectContaining({ recipe: 'fixture_combine', path: '.components[1][0].item' }),
    );

    // Component only obtainable via unavailable disassembly tool fails checkReachability AND checkHoldoutZeroBook.
    const lockedStart = minimalStart('locked_start', 'site_a', { recipes: ['fixture_needs_locked_part'] });
    const lockedFail = checkStartReachability(registry, lockedStart, {
      sites: new Set(['site_a']),
      recipes: new Set(['fixture_needs_locked_part']),
    });
    expect(lockedFail.issues).toContainEqual(
      expect.objectContaining({ recipe: 'fixture_needs_locked_part', path: '.components[0][0].item' }),
    );
    const zbFail = checkHoldoutZeroBook(registry, lockedStart, { recipes: new Set(['fixture_needs_locked_part']) });
    expect(zbFail.issues).toContainEqual(
      expect.objectContaining({
        code: 'zero-book-core-recipe',
        path: 'recipes:fixture_needs_locked_part.components[0][0].item',
      }),
    );

    // Providing the required disassembly tool clears the operational component diagnostic.
    const unlockedStart = minimalStart('unlocked_start', 'site_a', {
      recipes: ['fixture_needs_locked_part'],
      kit: pileKit([{ id: 'saw', item: 'fixture_special_saw', count: 1 }]),
    });
    expect(
      checkStartReachability(registry, unlockedStart, {
        sites: new Set(['site_a']),
        recipes: new Set(['fixture_needs_locked_part']),
      }).issues,
    ).toEqual([]);
  });

  it('enforces loot-context tier and usage admission on rolled tables', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    registry.items.set('fixture_mil_item', materialItem('fixture_mil_item'));
    registry.itemEconomy.set('fixture_mil_item', {
      id: 'fixture_mil_item',
      tiers: ['Tier4'],
      usage: ['Military'],
      notLoot: false,
    });
    registry.loot.set('fixture_mil_table', {
      id: 'fixture_mil_table',
      rolls: [1, 1],
      entries: [{ id: 'mil', item: 'fixture_mil_item', weight: 1 }],
    });
    registry.templates.set('fixture_ctx_tpl', {
      id: 'fixture_ctx_tpl',
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      size: [1, 1, 1],
      layers: [['C']],
      palette: { C: { furniture: 'fixture_box', loot: 'fixture_mil_table' } },
    });
    registry.layouts.set(
      'fixture_ctx_site',
      simpleLayout('fixture_ctx_site', 'fixture_ctx_tpl', {
        lootContext: { usage: ['Residential'], tier: 'Tier1' },
      }),
    );

    expect(
      checkReachability(registry, new Set(), { sites: new Set(['fixture_ctx_site']) }).found.has('fixture_mil_item'),
    ).toBe(false);

    registry.templates.get('fixture_ctx_tpl')!.lootContext = { usage: ['Military'], tier: 'Tier4' };
    registry.layouts.get('fixture_ctx_site')!.lootContext = { usage: ['Military'], tier: 'Tier4' };
    expect(
      checkReachability(registry, new Set(), { sites: new Set(['fixture_ctx_site']) }).found.has('fixture_mil_item'),
    ).toBe(true);
  });

  it('tracks finite stock without duplicating intermediates, repeated groups, competing furniture recovery, or cross-role pools', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    setProgression(registry, { practicePerLevel: 10, attributes: undefined });
    for (const id of [
      'fixture_token',
      'fixture_part_a',
      'fixture_part_b',
      'fixture_out_a',
      'fixture_out_b',
      'fixture_pair_out',
      'fixture_ruin_mat',
      'fixture_intact_mat',
      'fixture_ruin_out',
      'fixture_intact_out',
      'fixture_mech_out',
    ]) {
      registry.items.set(id, materialItem(id, { stack: 10 }));
      registry.itemEconomy.set(id, { id, ...fixtureEconomy(), notLoot: false });
    }

    // 1. Alternative intermediates from 1 token: each branch gives 3 + 3 = 6 < 10; cannot run both branches on 1 token.
    registry.recipes.set(
      'fixture_to_part_a',
      plainRecipe('fixture_to_part_a', 'fixture_part_a', {
        timeGameMinutes: gameMinutes(3),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_token', count: 1 }]],
      }),
    );
    registry.recipes.set(
      'fixture_from_part_a',
      plainRecipe('fixture_from_part_a', 'fixture_out_a', {
        timeGameMinutes: gameMinutes(3),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_part_a', count: 1 }]],
      }),
    );
    registry.recipes.set(
      'fixture_to_part_b',
      plainRecipe('fixture_to_part_b', 'fixture_part_b', {
        timeGameMinutes: gameMinutes(3),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_token', count: 1 }]],
      }),
    );
    registry.recipes.set(
      'fixture_from_part_b',
      plainRecipe('fixture_from_part_b', 'fixture_out_b', {
        timeGameMinutes: gameMinutes(3),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_part_b', count: 1 }]],
      }),
    );
    const branchKnown = ['fixture_to_part_a', 'fixture_from_part_a', 'fixture_to_part_b', 'fixture_from_part_b'];
    const oneTok = minimalStart('alt_one', 'city', {
      recipes: branchKnown,
      kit: pileKit([{ id: 'tok', item: 'fixture_token', count: 1 }]),
    });
    expect(checkStartReachability(registry, oneTok, noWorld).skills.get('crafting') ?? 0).toBe(0);

    const twoTok = minimalStart('alt_two', 'city', {
      recipes: branchKnown,
      kit: pileKit([{ id: 'tok', item: 'fixture_token', count: 2 }]),
    });
    expect(checkStartReachability(registry, twoTok, noWorld).skills.get('crafting')).toBe(1);

    // 2. Repeated component groups [[token, 1], [token, 1]] require 2 tokens, not 1.
    registry.recipes.set(
      'fixture_pair',
      plainRecipe('fixture_pair', 'fixture_pair_out', {
        timeGameMinutes: gameMinutes(10),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_token', count: 1 }], [{ item: 'fixture_token', count: 1 }]],
      }),
    );
    const pairOne = minimalStart('pair_one', 'city', {
      recipes: ['fixture_pair'],
      kit: pileKit([{ id: 'tok', item: 'fixture_token', count: 1 }]),
    });
    expect(
      checkStartReachability(registry, pairOne, { ...noWorld, recipes: new Set(['fixture_pair']) }).skills.get(
        'crafting',
      ) ?? 0,
    ).toBe(0);
    const pairTwo = minimalStart('pair_two', 'city', {
      recipes: ['fixture_pair'],
      kit: pileKit([{ id: 'tok', item: 'fixture_token', count: 2 }]),
    });
    expect(
      checkStartReachability(registry, pairTwo, { ...noWorld, recipes: new Set(['fixture_pair']) }).skills.get(
        'crafting',
      ),
    ).toBe(1);

    // 3. Mutually exclusive furniture ruin vs take-apart: 1 piece yields either ruin OR intact (6 < 10), 2 yield both (12 >= 10).
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_dual_furn',
      ruin: { debris: [{ item: 'fixture_ruin_mat', count: 1 }] },
      takeApart: {
        yield: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          yields: [{ item: 'fixture_intact_mat', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
        },
      },
    });
    registry.recipes.set(
      'fixture_use_ruin',
      plainRecipe('fixture_use_ruin', 'fixture_ruin_out', {
        timeGameMinutes: gameMinutes(6),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_ruin_mat', count: 1 }]],
      }),
    );
    registry.recipes.set(
      'fixture_use_intact',
      plainRecipe('fixture_use_intact', 'fixture_intact_out', {
        timeGameMinutes: gameMinutes(6),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_intact_mat', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_one_dual', {
      id: 'fixture_one_dual',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['D']],
      palette: { D: { furniture: 'fixture_dual_furn' } },
    });
    registry.templates.set('fixture_two_dual', {
      id: 'fixture_two_dual',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['DD']],
      palette: { D: { furniture: 'fixture_dual_furn' } },
    });
    registry.layouts.set('site_one_dual', simpleLayout('site_one_dual', 'fixture_one_dual'));
    registry.layouts.set('site_two_dual', simpleLayout('site_two_dual', 'fixture_two_dual'));
    const dualScope = new Set(['fixture_use_ruin', 'fixture_use_intact']);
    expect(
      checkStartReachability(registry, minimalStart('dual_1', 'site_one_dual', { recipes: [...dualScope] }), {
        sites: new Set(['site_one_dual']),
        recipes: dualScope,
      }).skills.get('crafting') ?? 0,
    ).toBe(0);
    expect(
      checkStartReachability(registry, minimalStart('dual_2', 'site_two_dual', { recipes: [...dualScope] }), {
        sites: new Set(['site_two_dual']),
        recipes: dualScope,
      }).skills.get('crafting'),
    ).toBe(1);

    // 4. Shared finite stock across two competing skill roles (crafting vs mechanics): 2 tokens (5m each) raise at most 1 role; 4 raise both.
    registry.recipes.set(
      'fixture_craft_tok',
      plainRecipe('fixture_craft_tok', 'fixture_out_a', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_token', count: 1 }]],
      }),
    );
    registry.recipes.set(
      'fixture_mech_tok',
      plainRecipe('fixture_mech_tok', 'fixture_mech_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { mechanics: 0 },
        components: [[{ item: 'fixture_token', count: 1 }]],
      }),
    );
    const sharedScope = new Set(['fixture_craft_tok', 'fixture_mech_tok']);
    const sharedTwo = checkStartReachability(
      registry,
      minimalStart('shared_2', 'city', {
        recipes: [...sharedScope],
        kit: pileKit([{ id: 'tok', item: 'fixture_token', count: 2 }]),
      }),
      { ...noWorld, recipes: sharedScope },
    );
    expect((sharedTwo.skills.get('crafting') ?? 0) + (sharedTwo.skills.get('mechanics') ?? 0)).toBe(1);

    const sharedFour = checkStartReachability(
      registry,
      minimalStart('shared_4', 'city', {
        recipes: [...sharedScope],
        kit: pileKit([{ id: 'tok', item: 'fixture_token', count: 4 }]),
      }),
      { ...noWorld, recipes: sharedScope },
    );
    expect(sharedFour.skills.get('crafting')).toBe(1);
    expect(sharedFour.skills.get('mechanics')).toBe(1);

    // 5. Replenishing wave actor dropping fixture_token also advances crafting to tier 1.
    registry.loot.set('fixture_wave_drop', {
      id: 'fixture_wave_drop',
      rolls: [1, 1],
      entries: [{ id: 'tok', item: 'fixture_token', weight: 1 }],
    });
    const shambler = registry.actors.get('shambler')!;
    registry.actors.set('fixture_wave_actor', { ...shambler, id: 'fixture_wave_actor', loot: 'fixture_wave_drop' });
    const baseComposed = [...baseline.scenarios.values()].find(
      (candidate): candidate is ComposedSiteDef => candidate.kind === 'composedSite',
    )!;
    registry.scenarios.set('fixture_wave_site', {
      ...structuredClone(baseComposed),
      id: 'fixture_wave_site',
      asks: [],
      eventRules: [],
      waves: {
        ...structuredClone(baseComposed.waves!),
        roster: [{ actor: 'fixture_wave_actor', cost: 1, unlockGameHours: gameHours(0) }],
      },
    });
    const waveResult = checkStartReachability(
      registry,
      minimalStart('wave_start', 'fixture_wave_site', { recipes: ['fixture_craft_tok'] }),
      { sites: new Set(['fixture_wave_site']), recipes: new Set(['fixture_craft_tok']) },
    );
    expect(waveResult.skills.get('crafting')).toBe(1);
  });

  it('enforces tier-cap discard, forward-only eligibility, waiting-recovery conversion, and separate firearm shot/hit tiers', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    setProgression(registry, { practicePerLevel: 10, attributes: undefined, recoveryConditions: [] });
    registry.items.set('fixture_token', materialItem('fixture_token', { stack: 10 }));
    registry.items.set('fixture_huge_out', materialItem('fixture_huge_out'));
    registry.items.set('fixture_l1_out', materialItem('fixture_l1_out'));

    // 1. Excess tier-1 practice is discarded at tier 1: a single 500-minute tier-1 craft reaches level 1, NEVER level 2.
    registry.recipes.set(
      'fixture_huge_t1',
      plainRecipe('fixture_huge_t1', 'fixture_huge_out', {
        timeGameMinutes: gameMinutes(500),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_token', count: 1 }]],
      }),
    );
    const hugeStart = minimalStart('huge_start', 'city', {
      recipes: ['fixture_huge_t1'],
      kit: pileKit([{ id: 'tok', item: 'fixture_token', count: 1 }]),
    });
    expect(
      checkStartReachability(registry, hugeStart, { ...noWorld, recipes: new Set(['fixture_huge_t1']) }).skills.get(
        'crafting',
      ),
    ).toBe(1);

    // 2. No retroactive training: a known level-1 recipe (50m) cannot train from level 0 when level-0 stock gives only 5m (< 10).
    registry.recipes.set(
      'fixture_small_l0',
      plainRecipe('fixture_small_l0', 'fixture_huge_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_token', count: 1 }]],
      }),
    );
    registry.recipes.set(
      'fixture_big_l1',
      plainRecipe('fixture_big_l1', 'fixture_l1_out', {
        timeGameMinutes: gameMinutes(50),
        skills: { crafting: 1 },
        components: [],
      }),
    );
    const noRetro = checkStartReachability(
      registry,
      minimalStart('retro_start', 'city', {
        recipes: ['fixture_small_l0', 'fixture_big_l1'],
        kit: pileKit([{ id: 'tok', item: 'fixture_token', count: 1 }]),
      }),
      { ...noWorld, recipes: new Set(['fixture_small_l0', 'fixture_big_l1']) },
    );
    expect(noRetro.skills.get('crafting') ?? 0).toBe(0);

    // 3. waitingRecovery converts via Character.convertSleepingRecovery and refuses when recovery factor is 0.
    const craftingSkill = registry.skills.get('crafting')!;
    registry.skills.set('crafting', {
      ...craftingSkill,
      waitingRecovery: { levelsPerFullRecovery: 2 },
    });
    const waitingOk = checkStartReachability(registry, hugeStart, {
      ...noWorld,
      recipes: new Set(['fixture_huge_t1']),
    });
    expect(waitingOk.skills.get('crafting')).toBe(1);

    setProgression(registry, {
      recoveryConditions: [
        {
          input: 'hydration',
          interpolation: 'step',
          curve: [
            { at: 0, factor: 0 },
            { at: 100, factor: 0 },
          ],
        },
      ],
    });
    const waitingZero = checkStartReachability(registry, hugeStart, {
      ...noWorld,
      recipes: new Set(['fixture_huge_t1']),
    });
    expect(waitingZero.skills.get('crafting') ?? 0).toBe(0);

    // 4. Fixture-owned melee & firearm training tiers: separate shotTier vs hitTier and hostile-only block.
    setProgression(registry, { recoveryConditions: [] });
    const melee = registry.skills.get('melee_combat')!;
    registry.skills.set('melee_combat', {
      ...melee,
      training: {
        ...melee.training!,
        activities: {
          ...melee.training!.activities,
          hit: { practice: 1, tier: 2 },
          block: { practice: 1, tier: 4 },
        },
      },
    });
    const firearms = registry.skills.get('firearms_combat')!;
    registry.skills.set('firearms_combat', {
      ...firearms,
      training: {
        ...firearms.training!,
        activities: {
          ...firearms.training!.activities,
          readying: { practicePerSimSecond: simRate(1), tier: 1 },
          handling: { practice: 1, tier: 2 },
          attachment: { practice: 1, tier: 2 },
          shot: { practice: 5, tier: 3 },
          hit: { practice: 5, tier: 4 },
        },
      },
    });
    registry.templates.set('fixture_wall_tpl', {
      id: 'fixture_wall_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['C']],
      palette: { C: { furniture: 'crate' } },
    });
    registry.layouts.set('fixture_peaceful', simpleLayout('fixture_peaceful', 'fixture_wall_tpl'));

    // Actor-free solid world: melee hit=2 (not block=4); dry gun handling=2; gun+ammo reaches shotTier=3 (not hitTier=4).
    const peaceful = checkReachability(registry, new Set(), { sites: new Set(['fixture_peaceful']) });
    expect(peaceful.skills.get('meleeCombat')).toBe(2);

    const gunDry = minimalStart('gun_dry', 'fixture_peaceful', {
      kit: [{ id: 'g', item: 'revolver_357', destination: { kind: 'hand', role: 'dominant' } }],
    });
    expect(
      checkStartReachability(registry, gunDry, { sites: new Set(['fixture_peaceful']) }).skills.get('firearmsCombat'),
    ).toBe(2);

    const gunShotOnly = minimalStart('gun_shot', 'fixture_peaceful', {
      kit: pileKit([
        { id: 'g', item: 'revolver_357', count: 1 },
        { id: 'a', item: 'cartridge_357_h_magnum', count: 200 },
      ]),
    });
    expect(
      checkStartReachability(registry, gunShotOnly, { sites: new Set(['fixture_peaceful']) }).skills.get(
        'firearmsCombat',
      ),
    ).toBe(3);

    // Adding a hostile actor unlocks melee block=4 AND firearm hitTier=4.
    registry.layouts.get('fixture_peaceful')!.actors = [{ type: 'shambler', position: [3, 0, 3] }];
    expect(
      checkReachability(registry, new Set(), { sites: new Set(['fixture_peaceful']) }).skills.get('meleeCombat'),
    ).toBe(4);
    expect(
      checkStartReachability(registry, gunShotOnly, { sites: new Set(['fixture_peaceful']) }).skills.get(
        'firearmsCombat',
      ),
    ).toBe(4);
  });

  it('requires reachable targets, real repair definitions, damage/wear paths, and repair ceilings for repair practice', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    setProgression(registry, { practicePerLevel: 10, attributes: undefined });
    registry.items.set('fixture_inert_target', materialItem('fixture_inert_target'));
    registry.items.set('fixture_club', { ...registry.items.get('baseball_bat')!, id: 'fixture_club' });
    putItem(
      registry,
      materialItem('fixture_scrap_box', {
        stack: 10,
        disassembly: {
          timeGameMinutes: gameMinutes(60),
          skill: 'crafting',
          yields: [{ item: 'fixture_inert_target', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
        },
      }),
    );
    registry.recipes.set(
      'fixture_repair_inert',
      plainRecipe('fixture_repair_inert', 'fixture_inert_target', {
        kind: 'repair',
        repair: { amount: 0.2, perSkill: 0, skill: 'crafting' },
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [],
      }),
    );

    // 1. Missing target cannot execute or train repair.
    const noTarget = checkStartReachability(
      registry,
      minimalStart('repair_none', 'city', { recipes: ['fixture_repair_inert'] }),
      { ...noWorld, recipes: new Set(['fixture_repair_inert']) },
    );
    expect(noTarget.executableRecipes.has('fixture_repair_inert')).toBe(false);
    expect(noTarget.skills.get('crafting') ?? 0).toBe(0);

    // 2. Pristine inert target (condition: 1) has no wear path -> 0 repair runs; disassembly gives 0 practice.
    const pristineStart = minimalStart('repair_pristine', 'city', {
      recipes: ['fixture_repair_inert'],
      kit: pileKit([
        { id: 't1', item: 'fixture_inert_target', count: 1, condition: 1 },
        { id: 'd1', item: 'fixture_scrap_box', count: 10 },
      ]),
    });
    expect(
      checkStartReachability(registry, pristineStart, {
        ...noWorld,
        recipes: new Set(['fixture_repair_inert']),
      }).skills.get('crafting') ?? 0,
    ).toBe(0);

    // 3. Finite damaged target bounded by repair ceiling: (ceiling - 0.1) allows only 1 repair of +0.2 (5 < 10 -> lvl 0),
    // while (ceiling - 0.3) allows 2 repairs (+0.2 then +0.1 to ceiling, 10 >= 10 -> lvl 1).
    const ceiling = repairCeiling(registry, registry.recipes.get('fixture_repair_inert')!);
    const slightDamage = minimalStart('repair_slight', 'city', {
      recipes: ['fixture_repair_inert'],
      kit: pileKit([{ id: 't1', item: 'fixture_inert_target', count: 1, condition: Math.max(0.05, ceiling - 0.1) }]),
    });
    expect(
      checkStartReachability(registry, slightDamage, {
        ...noWorld,
        recipes: new Set(['fixture_repair_inert']),
      }).skills.get('crafting') ?? 0,
    ).toBe(0);

    const heavierDamage = minimalStart('repair_heavy', 'city', {
      recipes: ['fixture_repair_inert'],
      kit: pileKit([{ id: 't1', item: 'fixture_inert_target', count: 1, condition: Math.max(0.05, ceiling - 0.3) }]),
    });
    expect(
      checkStartReachability(registry, heavierDamage, {
        ...noWorld,
        recipes: new Set(['fixture_repair_inert']),
      }).skills.get('crafting'),
    ).toBe(1);

    // 4. Melee weapon with wearPerHit on a solid world IS repeatable repair practice.
    registry.recipes.set(
      'fixture_repair_club',
      plainRecipe('fixture_repair_club', 'fixture_club', {
        kind: 'repair',
        repair: { amount: 0.2, perSkill: 0, skill: 'crafting' },
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [],
      }),
    );
    registry.templates.set('fixture_solid_tpl', {
      id: 'fixture_solid_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['C']],
      palette: { C: { furniture: 'crate' } },
    });
    registry.layouts.set('fixture_solid_site', simpleLayout('fixture_solid_site', 'fixture_solid_tpl'));
    const clubStart = minimalStart('club_start', 'fixture_solid_site', {
      recipes: ['fixture_repair_club'],
      kit: [{ id: 'c1', item: 'fixture_club', count: 1, destination: { kind: 'hand', role: 'dominant' } }],
    });
    expect(
      checkStartReachability(registry, clubStart, {
        sites: new Set(['fixture_solid_site']),
        recipes: new Set(['fixture_repair_club']),
      }).skills.get('crafting'),
    ).toBe(1);
  });

  it('emits spent cases only with matching ammo or valid 6-chamber cylinder cases, and honors emptySlots', () => {
    const registry = fresh();
    registry.recipes.clear();
    const calibre = registry.models.get(registry.items.get('revolver_357')!.model!)!.gun!.calibre!;
    const caseId = spentCaseId(calibre);

    const gunOnly = minimalStart('gun_only', 'city', {
      kit: [{ id: 'g', item: 'revolver_357', destination: { kind: 'hand', role: 'dominant' } }],
    });
    expect(checkStartReachability(registry, gunOnly, noWorld).toolReachable.has(caseId)).toBe(false);

    const gunWithRound = minimalStart('gun_round', 'city', {
      kit: [
        { id: 'g', item: 'revolver_357', destination: { kind: 'hand', role: 'dominant' } },
        { id: 'a', item: 'cartridge_357_h_magnum', count: 1, destination: { kind: 'hand', role: 'off' } },
      ],
    });
    expect(checkStartReachability(registry, gunWithRound, noWorld).toolReachable.has(caseId)).toBe(true);

    const gunWithCylinderCase = minimalStart('gun_cyl', 'city', {
      kit: [
        {
          id: 'g',
          item: 'revolver_357',
          destination: { kind: 'hand', role: 'dominant' },
          cylinder: {
            chambers: [
              { state: 'case' },
              { state: 'empty' },
              { state: 'empty' },
              { state: 'empty' },
              { state: 'empty' },
              { state: 'empty' },
            ],
            aligned: 0,
            open: false,
            cocked: false,
          },
        },
      ],
    });
    expect(checkStartReachability(registry, gunWithCylinderCase, noWorld).toolReachable.has(caseId)).toBe(true);

    const emptyFlashlight = minimalStart('empty_flash', 'city', {
      kit: [
        {
          id: 'f',
          item: 'flashlight',
          emptySlots: ['consumable'],
          destination: { kind: 'hand', role: 'dominant' },
        },
      ],
    });
    expect(checkStartReachability(registry, emptyFlashlight, noWorld).toolReachable.has('aa_battery')).toBe(false);

    const stockedFlashlight = minimalStart('stocked_flash', 'city', {
      kit: [{ id: 'f', item: 'flashlight', destination: { kind: 'hand', role: 'dominant' } }],
    });
    expect(checkStartReachability(registry, stockedFlashlight, noWorld).toolReachable.has('aa_battery')).toBe(true);
  });

  it('prevents sole self-gated workstation/tool bootstrapping, allows two identical handhelds, and enforces support removal refusal', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    for (const id of ['fixture_part_out', 'fixture_bonus_out', 'fixture_bench_part', 'fixture_table_wood']) {
      registry.items.set(id, materialItem(id));
    }
    putItem(
      registry,
      materialItem('fixture_self_tool', {
        category: 'tool',
        stack: 5,
        tool: { qualities: { fixturecut: 2 } },
        disassembly: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: { fixturecut: 2 },
          yields: [
            { item: 'fixture_part_out', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' },
            {
              item: 'fixture_bonus_out',
              count: 1,
              fractions: [0.5, 0.9],
              rounding: 'floor',
              toolModifier: { quality: 'fixturefine', bonusByLevel: [0.5] },
            },
          ],
        },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_other_cutter', { category: 'tool', tool: { qualities: { fixturecut: 2 } } }),
    );
    putItem(
      registry,
      materialItem('fixture_handheld_fine', { category: 'tool', tool: { qualities: { fixturefine: 1 } } }),
    );

    // 1. One handheld tool cannot disassemble itself; TWO identical handheld copies CAN disassemble one copy.
    const selfOne = checkStartReachability(
      registry,
      minimalStart('self_1', 'city', { kit: pileKit([{ id: 't', item: 'fixture_self_tool', count: 1 }]) }),
      noWorld,
    );
    expect(selfOne.toolReachable.has('fixture_part_out')).toBe(false);

    const selfTwo = checkStartReachability(
      registry,
      minimalStart('self_2', 'city', { kit: pileKit([{ id: 't', item: 'fixture_self_tool', count: 2 }]) }),
      noWorld,
    );
    expect(selfTwo.toolReachable.has('fixture_part_out')).toBe(true);

    // 2. A workstation satisfies mandatory quality, NOT handheld-only toolModifier; handheld fine tool boosts fraction 0.5 -> 1.0.
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cut_bench',
      workstation: { id: 'fixture_cut_ws', qualities: { fixturecut: 2, fixturefine: 3 }, workFactorBonus: 0 },
      takeApart: {
        yield: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: { fixturecut: 2 },
          yields: [{ item: 'fixture_bench_part', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
        },
      },
    });
    registry.templates.set('fixture_one_bench_tpl', {
      id: 'fixture_one_bench_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_cut_bench' } },
    });
    registry.layouts.set('fixture_one_bench_site', simpleLayout('fixture_one_bench_site', 'fixture_one_bench_tpl'));

    // 3. Sole self-gated workstation cannot supply its own take-apart quality, while 2 copies CAN dismantle one copy.
    const soleBench = checkReachability(registry, new Set(), { sites: new Set(['fixture_one_bench_site']) });
    expect(soleBench.toolReachable.has('fixture_bench_part')).toBe(false);

    registry.templates.set('fixture_two_bench_tpl', {
      id: 'fixture_two_bench_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['BB']],
      palette: { B: { furniture: 'fixture_cut_bench' } },
    });
    registry.layouts.set('fixture_two_bench_site', simpleLayout('fixture_two_bench_site', 'fixture_two_bench_tpl'));
    const twoBenches = checkReachability(registry, new Set(), { sites: new Set(['fixture_two_bench_site']) });
    expect(twoBenches.toolReachable.has('fixture_bench_part')).toBe(true);

    const withStation = checkReachability(registry, new Set(), {
      sites: new Set(['fixture_one_bench_site']),
      items: new Set(['fixture_self_tool']),
    });
    expect(withStation.toolReachable.has('fixture_part_out')).toBe(true);
    expect(withStation.toolReachable.has('fixture_bonus_out')).toBe(false);

    const withHandheld = checkReachability(registry, new Set(), {
      sites: new Set(['fixture_one_bench_site']),
      items: new Set(['fixture_self_tool', 'fixture_other_cutter', 'fixture_handheld_fine']),
    });
    expect(withHandheld.toolReachable.has('fixture_bonus_out')).toBe(true);

    // 4. Irremovable supporting piece: piece supporting an un-clearable fixed non-ruinable piece cannot be taken apart.
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_base_table',
      ruin: undefined,
      takeApart: {
        yield: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          yields: [{ item: 'fixture_table_wood', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
        },
      },
    });
    registry.furniture.set('fixture_stuck_anvil', {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_stuck_anvil',
      massKg: undefined,
      ruin: undefined,
      takeApart: undefined,
    });
    registry.templates.set('fixture_stacked_tpl', {
      id: 'fixture_stacked_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 2, 1],
      layers: [['T'], ['A']],
      palette: {
        T: { furniture: 'fixture_base_table' },
        A: { furniture: 'fixture_stuck_anvil', fixed: true },
      },
    });
    registry.layouts.set('fixture_stacked_site', simpleLayout('fixture_stacked_site', 'fixture_stacked_tpl'));
    expect(
      checkReachability(registry, new Set(), { sites: new Set(['fixture_stacked_site']) }).toolReachable.has(
        'fixture_table_wood',
      ),
    ).toBe(false);

    registry.templates.get('fixture_stacked_tpl')!.layers = [['T'], ['.']];
    expect(
      checkReachability(registry, new Set(), { sites: new Set(['fixture_stacked_site']) }).toolReachable.has(
        'fixture_table_wood',
      ),
    ).toBe(true);
  });

  it('peels only serviceable parked vehicle parts in supportedBy order with required service qualities', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    const { car, wheelItem, bareFit, vehBase, mountId } = fixtureLightVehicleKit(registry);
    registry.items.set('fixture_v_inner', {
      ...wheelItem,
      id: 'fixture_v_inner',
      vehicle: {
        ...vehBase,
        mount: mountId,
        capabilities: ['light'],
        group: undefined,
        sites: { outer: 'Outer slot' },
      },
    });
    registry.items.set('fixture_v_outer', {
      ...wheelItem,
      id: 'fixture_v_outer',
      vehicle: { ...vehBase, mount: mountId, capabilities: ['light'], group: undefined },
    });
    registry.items.set('fixture_v_welded', {
      ...wheelItem,
      id: 'fixture_v_welded',
      vehicle: { ...vehBase, mount: undefined, capabilities: ['light'], group: undefined },
    });
    putItem(
      registry,
      materialItem('fixture_outer_tool', { category: 'tool', tool: { qualities: { fixtureunboltouter: 1 } } }),
    );
    putItem(
      registry,
      materialItem('fixture_inner_tool', { category: 'tool', tool: { qualities: { fixtureunboltinner: 1 } } }),
    );
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_bp',
      fittings: [
        { ...bareFit, id: 'welded', part: 'fixture_v_welded', supportedBy: [], service: undefined },
        {
          ...bareFit,
          id: 'inner',
          part: 'fixture_v_inner',
          supportedBy: [],
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixtureunboltinner: 1 } },
        },
        {
          ...bareFit,
          id: 'outer',
          part: 'fixture_v_outer',
          supportedBy: ['inner'],
          site: { provider: 'fixture_v_inner', key: 'outer' },
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixtureunboltouter: 1 } },
        },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);
    registry.templates.set('fixture_pad_tpl', {
      id: 'fixture_pad_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['C']],
      palette: { C: { furniture: 'crate' } },
    });
    putValidLayout(
      registry,
      simpleLayout('fixture_garage', 'fixture_pad_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [{ blueprint: 'fixture_bp', placementKey: 'v1', position: [12, 0.5, 12], facing: 'n', removed: [] }],
      }),
    );

    const innerToolOnly = checkReachability(registry, new Set(), {
      sites: new Set(['fixture_garage']),
      items: new Set(['fixture_inner_tool']),
    });
    expect(innerToolOnly.toolReachable.has('fixture_v_inner')).toBe(false);
    expect(innerToolOnly.toolReachable.has('fixture_v_outer')).toBe(false);
    expect(innerToolOnly.toolReachable.has('fixture_v_welded')).toBe(false);

    const bothTools = checkReachability(registry, new Set(), {
      sites: new Set(['fixture_garage']),
      items: new Set(['fixture_outer_tool', 'fixture_inner_tool']),
    });
    expect(bothTools.toolReachable.has('fixture_v_outer')).toBe(true);
    expect(bothTools.toolReachable.has('fixture_v_inner')).toBe(true);
    expect(bothTools.toolReachable.has('fixture_v_welded')).toBe(false);

    // Parts whose model mass exceeds their `vehiclePartKinds` `handKilograms` limit cannot be removed by hand,
    // blocking both the heavy outer part itself and the inner part it rests on.
    const heavyModel = baseline.items.get('starter_motor_light')!.model!;
    registry.items.set('fixture_v_outer', {
      ...wheelItem,
      id: 'fixture_v_outer',
      model: heavyModel,
      vehicle: { ...vehBase, mount: mountId, capabilities: ['light'], group: undefined },
    });
    expect(vehicleContentIssues(registry)).toEqual([]);
    registry.vehiclePartKinds.clear();
    registry.vehiclePartKinds.set('fixture_heavy_limit', { id: 'fixture_heavy_limit', handKilograms: 0.001 });
    const heavyBlocked = checkReachability(registry, new Set(), {
      sites: new Set(['fixture_garage']),
      items: new Set(['fixture_outer_tool', 'fixture_inner_tool']),
    });
    expect(heavyBlocked.toolReachable.has('fixture_v_outer')).toBe(false);
    expect(heavyBlocked.toolReachable.has('fixture_v_inner')).toBe(false);
  });

  it('bounds power cover by generator fuel, solar phase drops, cable/socket topology, charger delivery, preemption, and non-circular parts', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    registry.items.set('fixture_machined', materialItem('fixture_machined'));
    registry.items.set('fixture_coil', materialItem('fixture_coil'));
    registry.items.set('fixture_cell', materialItem('fixture_cell', { consumable: { capacity: 100 } }));
    registry.items.set(
      'fixture_recharge_cell',
      materialItem('fixture_recharge_cell', {
        consumable: { capacity: 100, rechargeable: { microjoulesPerCharge: 1_800_000_000 } },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_driver', {
        category: 'tool',
        tool: { qualities: { fixturedrive: 1 } },
        consumableSlot: {
          accepts: ['fixture_cell', 'fixture_recharge_cell'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(600),
        },
      }),
    );
    registry.powerDevices.set('fixture_gen_dev', {
      id: 'fixture_gen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 500,
      burnLitresPerGameHour: 1,
    });
    registry.powerDevices.set('fixture_small_gen_dev', {
      id: 'fixture_small_gen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 200,
      burnLitresPerGameHour: 1,
    });
    registry.powerDevices.set('fixture_solar_dev', {
      id: 'fixture_solar_dev',
      kind: 'solar',
      priority: 0,
      outputWatts: { night: 0, dawn: 0, day: 500, dusk: 0 },
    });
    registry.powerDevices.set('fixture_batt_dev', {
      id: 'fixture_batt_dev',
      kind: 'battery',
      priority: 1,
      capacityWh: 100,
      chargeEfficiency: 1,
      dischargeEfficiency: 1,
    });
    registry.powerDevices.set('fixture_tiny_batt_dev', {
      id: 'fixture_tiny_batt_dev',
      kind: 'battery',
      priority: 1,
      capacityWh: 10,
      chargeEfficiency: 1,
      dischargeEfficiency: 1,
    });
    registry.powerDevices.set('fixture_hog_dev', {
      id: 'fixture_hog_dev',
      kind: 'consumer',
      priority: 1,
      demandWatts: 400,
    });
    registry.powerDevices.set('fixture_mill_dev', {
      id: 'fixture_mill_dev',
      kind: 'consumer',
      priority: 5,
      demandWatts: 300,
    });
    registry.powerDevices.set('fixture_charger_dev', {
      id: 'fixture_charger_dev',
      kind: 'consumer',
      priority: 2,
      demandWatts: 100,
    });
    const baseFurn = registry.furniture.get('fixture_box')!;
    const oneSocket = [
      { position: [0, 0, 0] as [number, number, number], pickSize: [0.2, 0.2, 0.2] as [number, number, number] },
    ];
    const twoSockets = [...oneSocket, ...oneSocket];
    registry.furniture.set('fixture_gen', {
      ...baseFurn,
      id: 'fixture_gen',
      power: { device: 'fixture_gen_dev', fuelLitres: 10, enabled: true, sockets: oneSocket },
    });
    registry.furniture.set('fixture_short_gen', {
      ...baseFurn,
      id: 'fixture_short_gen',
      power: { device: 'fixture_gen_dev', fuelLitres: 0.05, enabled: true, sockets: oneSocket },
    });
    registry.furniture.set('fixture_small_gen', {
      ...baseFurn,
      id: 'fixture_small_gen',
      power: { device: 'fixture_small_gen_dev', fuelLitres: 10, enabled: true, sockets: oneSocket },
    });
    registry.furniture.set('fixture_solar', {
      ...baseFurn,
      id: 'fixture_solar',
      power: { device: 'fixture_solar_dev', fuelLitres: 0, enabled: true, sockets: oneSocket },
    });
    registry.furniture.set('fixture_batt', {
      ...baseFurn,
      id: 'fixture_batt',
      power: { device: 'fixture_batt_dev', fuelLitres: 0, enabled: true },
    });
    registry.furniture.set('fixture_tiny_batt', {
      ...baseFurn,
      id: 'fixture_tiny_batt',
      power: { device: 'fixture_tiny_batt_dev', fuelLitres: 0, enabled: true },
    });
    registry.furniture.set('fixture_hog', {
      ...baseFurn,
      id: 'fixture_hog',
      power: { device: 'fixture_hog_dev', fuelLitres: 0, enabled: true },
    });
    registry.furniture.set('fixture_mill', {
      ...baseFurn,
      id: 'fixture_mill',
      workstation: { id: 'fixture_mill_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_mill_dev', fuelLitres: 0, enabled: false, sockets: oneSocket },
    });
    registry.furniture.set('fixture_charger', {
      ...baseFurn,
      id: 'fixture_charger',
      container: { pockets: [{ grid: [2, 2], handlingSimSeconds: simSeconds(1) }], accepts: ['fixture_recharge_cell'] },
      charger: { pocket: 0, efficiency: 1 },
      power: { device: 'fixture_charger_dev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_mill_job', 'fixture_machined', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_mill_ws',
        qualities: { fixturedrive: 1 },
      }),
    );

    const driverKit = (fill = 1): StartDef['kit'] => [
      { id: 'd', item: 'fixture_driver', destination: { kind: 'hand', role: 'dominant' } },
      { id: 'c', item: 'fixture_cell', fill, destination: { kind: 'slot', parent: 'd', slot: 'consumable' } },
    ];

    // 1. Preemption: 500W gen + 400W priority-1 hog leaves 100W for 300W machine -> rejects.
    registry.templates.set('fixture_power_tpl', {
      id: 'fixture_power_tpl',
      lootContext: fixtureLootContext(),
      size: [3, 1, 1],
      layers: [['GHM']],
      palette: { G: { furniture: 'fixture_gen' }, H: { furniture: 'fixture_hog' }, M: { furniture: 'fixture_mill' } },
    });
    registry.layouts.set('fixture_power_site', simpleLayout('fixture_power_site', 'fixture_power_tpl'));
    const overloaded = checkStartReachability(
      registry,
      minimalStart('pwr_start', 'fixture_power_site', { recipes: ['fixture_mill_job'], kit: driverKit(1) }),
      { sites: new Set(['fixture_power_site']), recipes: new Set(['fixture_mill_job']) },
    );
    expect(overloaded.operationalMachines.has('fixture_mill')).toBe(false);
    expect(overloaded.issues).toContainEqual(expect.objectContaining({ path: '.workstation' }));

    // 2. Generator fuel exhaustion: 0.05L @ 1L/h = 3 game-min cover -> 2-min craft passes, 5-min craft fails!
    registry.templates.set('fixture_short_gen_tpl', {
      id: 'fixture_short_gen_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_short_gen' }, M: { furniture: 'fixture_mill' } },
    });
    registry.layouts.set('fixture_short_gen_site', simpleLayout('fixture_short_gen_site', 'fixture_short_gen_tpl'));
    registry.recipes.get('fixture_mill_job')!.timeGameMinutes = gameMinutes(2);
    expect(
      checkStartReachability(
        registry,
        minimalStart('gen_short_ok', 'fixture_short_gen_site', { recipes: ['fixture_mill_job'], kit: driverKit(1) }),
        { sites: new Set(['fixture_short_gen_site']), recipes: new Set(['fixture_mill_job']) },
      ).issues,
    ).toEqual([]);
    registry.recipes.get('fixture_mill_job')!.timeGameMinutes = gameMinutes(5);
    expect(
      checkStartReachability(
        registry,
        minimalStart('gen_short_fail', 'fixture_short_gen_site', { recipes: ['fixture_mill_job'], kit: driverKit(1) }),
        { sites: new Set(['fixture_short_gen_site']), recipes: new Set(['fixture_mill_job']) },
      ).issues,
    ).toContainEqual(expect.objectContaining({ path: '.workstation' }));

    // 3. Solar without battery stops at phase drop: 1h craft passes during day, 20h craft fails!
    registry.templates.set('fixture_solar_tpl', {
      id: 'fixture_solar_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['SM']],
      palette: { S: { furniture: 'fixture_solar' }, M: { furniture: 'fixture_mill' } },
    });
    registry.layouts.set('fixture_solar_site', simpleLayout('fixture_solar_site', 'fixture_solar_tpl'));
    registry.items.get('fixture_cell')!.consumable!.capacity = 100_000;
    registry.recipes.get('fixture_mill_job')!.timeGameMinutes = gameMinutes(60);
    expect(
      checkStartReachability(
        registry,
        minimalStart('solar_ok', 'fixture_solar_site', { recipes: ['fixture_mill_job'], kit: driverKit(1) }),
        { sites: new Set(['fixture_solar_site']), recipes: new Set(['fixture_mill_job']) },
      ).issues,
    ).toEqual([]);
    registry.recipes.get('fixture_mill_job')!.timeGameMinutes = gameMinutes(20 * 60);
    expect(
      checkStartReachability(
        registry,
        minimalStart('solar_fail', 'fixture_solar_site', { recipes: ['fixture_mill_job'], kit: driverKit(1) }),
        { sites: new Set(['fixture_solar_site']), recipes: new Set(['fixture_mill_job']) },
      ).issues,
    ).toContainEqual(expect.objectContaining({ path: '.workstation' }));

    // 4. Battery-only 100Wh at 300W = 20-min cover; tool fuel duration check.
    registry.items.get('fixture_cell')!.consumable!.capacity = 100;
    registry.recipes.get('fixture_mill_job')!.timeGameMinutes = gameMinutes(10);
    registry.templates.set('fixture_batt_tpl', {
      id: 'fixture_batt_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['BM']],
      palette: { B: { furniture: 'fixture_batt', stored: 1 }, M: { furniture: 'fixture_mill' } },
    });
    registry.layouts.set('fixture_batt_site', simpleLayout('fixture_batt_site', 'fixture_batt_tpl'));
    expect(
      checkStartReachability(
        registry,
        minimalStart('batt_ok', 'fixture_batt_site', { recipes: ['fixture_mill_job'], kit: driverKit(1) }),
        { sites: new Set(['fixture_batt_site']), recipes: new Set(['fixture_mill_job']) },
      ).issues,
    ).toEqual([]);
    expect(
      checkStartReachability(
        registry,
        minimalStart('batt_low_tool', 'fixture_batt_site', { recipes: ['fixture_mill_job'], kit: driverKit(0.2) }),
        { sites: new Set(['fixture_batt_site']), recipes: new Set(['fixture_mill_job']) },
      ).issues,
    ).toContainEqual(expect.objectContaining({ path: '.qualities.fixturedrive' }));
    registry.recipes.get('fixture_mill_job')!.timeGameMinutes = gameMinutes(30);
    registry.items.get('fixture_cell')!.consumable!.capacity = 500;
    expect(
      checkStartReachability(
        registry,
        minimalStart('batt_over', 'fixture_batt_site', { recipes: ['fixture_mill_job'], kit: driverKit(1) }),
        { sites: new Set(['fixture_batt_site']), recipes: new Set(['fixture_mill_job']) },
      ).issues,
    ).toContainEqual(expect.objectContaining({ path: '.workstation' }));

    // 5. Three isolated networks (200W gen1, 200W gen2, 300W mill): 1 cable fails; 2 cables with 1-socket mill fails;
    // 2 cables with 2-socket mill succeeds!
    registry.recipes.get('fixture_mill_job')!.timeGameMinutes = gameMinutes(10);
    registry.templates.set('fixture_sgen_tpl', {
      id: 'fixture_sgen_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['G']],
      palette: { G: { furniture: 'fixture_small_gen' } },
    });
    registry.templates.set('fixture_mill_only_tpl', {
      id: 'fixture_mill_only_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['M']],
      palette: { M: { furniture: 'fixture_mill' } },
    });
    registry.layouts.set(
      'fixture_three_net_site',
      simpleLayout('fixture_three_net_site', 'fixture_sgen_tpl', {
        buildings: [
          { template: 'fixture_sgen_tpl', position: [1, 0, 1], rotation: 0 },
          { template: 'fixture_sgen_tpl', position: [3, 0, 1], rotation: 0 },
          { template: 'fixture_mill_only_tpl', position: [5, 0, 1], rotation: 0 },
        ],
      }),
    );
    const makeThreeNetStart = (cables: number) =>
      minimalStart(`three_${cables}`, 'fixture_three_net_site', {
        recipes: ['fixture_mill_job'],
        kit: [
          ...driverKit(1),
          ...Array.from({ length: cables }, (_, i) => ({
            id: `cab_${i}`,
            item: 'power_cable',
            destination: { kind: 'pile' as const, pos: [1, 0, 1] as [number, number, number] },
          })),
        ],
      });
    // 1 cable can bridge at most 2 networks (200W < 300W).
    expect(
      checkStartReachability(registry, makeThreeNetStart(1), {
        sites: new Set(['fixture_three_net_site']),
      }).operationalMachines.has('fixture_mill'),
    ).toBe(false);
    // 2 cables with 1-socket mill still cannot form a 3-node tree (sum sockets = 3 < 4).
    expect(
      checkStartReachability(registry, makeThreeNetStart(2), {
        sites: new Set(['fixture_three_net_site']),
      }).operationalMachines.has('fixture_mill'),
    ).toBe(false);
    // Giving the mill 2 sockets (sum sockets = 4 >= 4) bridges all 3 networks with 2 cables (400W >= 300W)!
    registry.furniture.get('fixture_mill')!.power!.sockets = twoSockets;
    expect(
      checkStartReachability(registry, makeThreeNetStart(2), {
        sites: new Set(['fixture_three_net_site']),
      }).operationalMachines.has('fixture_mill'),
    ).toBe(true);
    // Still fails with only 1 cable even with 2 sockets.
    expect(
      checkStartReachability(registry, makeThreeNetStart(1), {
        sites: new Set(['fixture_three_net_site']),
      }).operationalMachines.has('fixture_mill'),
    ).toBe(false);

    // 6. Finite charger energy delivery: 10Wh battery powering 100W charger delivers 36_000_000 uJ = 20 charge units
    // (NOT full 100). A 1.5-min craft (15 units) passes; an 8-min craft (80 units) fails!
    registry.templates.set('fixture_charge_tpl', {
      id: 'fixture_charge_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['BC']],
      palette: { B: { furniture: 'fixture_tiny_batt', stored: 1 }, C: { furniture: 'fixture_charger' } },
    });
    registry.layouts.set('fixture_charge_site', simpleLayout('fixture_charge_site', 'fixture_charge_tpl'));
    putRecipe(
      registry,
      plainRecipe('fixture_driver_only', 'fixture_machined', {
        timeGameMinutes: gameMinutes(1.5),
        qualities: { fixturedrive: 1 },
      }),
    );
    const chargeStart = minimalStart('charge_start', 'fixture_charge_site', {
      recipes: ['fixture_driver_only'],
      kit: [
        { id: 'd', item: 'fixture_driver', destination: { kind: 'hand', role: 'dominant' } },
        {
          id: 'c',
          item: 'fixture_recharge_cell',
          fill: 0,
          destination: { kind: 'slot', parent: 'd', slot: 'consumable' },
        },
      ],
    });
    expect(
      checkStartReachability(registry, chargeStart, {
        sites: new Set(['fixture_charge_site']),
        recipes: new Set(['fixture_driver_only']),
      }).issues,
    ).toEqual([]);
    registry.recipes.get('fixture_driver_only')!.timeGameMinutes = gameMinutes(8);
    expect(
      checkStartReachability(registry, chargeStart, {
        sites: new Set(['fixture_charge_site']),
        recipes: new Set(['fixture_driver_only']),
      }).issues,
    ).toContainEqual(expect.objectContaining({ path: '.qualities.fixturedrive' }));

    // 7. Non-circular power-plant housing part failure cannot bootstrap its own repair part or self-cannibalize.
    registry.partBlueprints.set('fixture_gen_parts', {
      id: 'fixture_gen_parts',
      slots: [
        {
          id: 'coil',
          name: 'Coil',
          accepts: ['fixture_coil'],
          initial: { item: 'fixture_coil', condition: [0.5, 1] },
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
        {
          id: 'rotor',
          name: 'Rotor',
          accepts: ['fixture_coil'],
          initial: { item: 'fixture_coil', condition: [0.5, 1] },
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
      failure: { among: ['coil', 'rotor'] },
    });
    registry.furniture.set('fixture_gen', {
      ...registry.furniture.get('fixture_gen')!,
      takeApart: { parts: 'fixture_gen_parts' },
      power: {
        device: 'fixture_gen_dev',
        fuelLitres: 10,
        enabled: true,
        sockets: oneSocket,
        requires: [{ slot: 'coil', parts: ['fixture_coil'], critical: true }],
      },
    });
    registry.templates.set('fixture_gen_only_tpl', {
      id: 'fixture_gen_only_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['G']],
      palette: { G: { furniture: 'fixture_gen' } },
    });
    registry.layouts.set(
      'fixture_unwired_site',
      simpleLayout('fixture_unwired_site', 'fixture_gen_only_tpl', {
        buildings: [
          { template: 'fixture_gen_only_tpl', position: [1, 0, 1], rotation: 0 },
          { template: 'fixture_mill_only_tpl', position: [5, 0, 1], rotation: 0 },
        ],
      }),
    );
    registry.recipes.set(
      'fixture_make_coil',
      plainRecipe('fixture_make_coil', 'fixture_coil', { workstation: 'fixture_mill_ws' }),
    );
    const circularStart = minimalStart('circular_start', 'fixture_unwired_site', {
      recipes: ['fixture_make_coil', 'fixture_mill_job'],
      kit: [...driverKit(1), { id: 'cab', item: 'power_cable', destination: { kind: 'pile', pos: [1, 0, 1] } }],
    });
    expect(
      checkStartReachability(registry, circularStart, {
        sites: new Set(['fixture_unwired_site']),
      }).operationalMachines.has('fixture_mill'),
    ).toBe(false);
    circularStart.kit.push({ id: 'sp', item: 'fixture_coil', destination: { kind: 'pile', pos: [1, 0, 1] } });
    expect(
      checkStartReachability(registry, circularStart, {
        sites: new Set(['fixture_unwired_site']),
      }).operationalMachines.has('fixture_mill'),
    ).toBe(true);
  });

  it('proves Holdout structural floor physical chain with positive controls and isolated mutations', () => {
    const scenario = baseline.scenarios.get('holdout') as ComposedSiteDef;
    const start = baseline.starts.get('holdout')!;
    expect(checkHoldoutStructuralFloor(baseline, scenario, start).issues).toEqual([]);

    const buildFloorFixture = () => {
      const registry = fresh();
      const mutatedScenario = registry.scenarios.get('holdout') as ComposedSiteDef;
      putItem(registry, materialItem('fixture_wb_fastener'));
      const plankNeed = 4;
      const fastenerNeed = 2;
      for (const recipe of registry.recipes.values()) {
        if ('entity' in recipe.result && recipe.result.entity === 'workbench') {
          recipe.components = [
            [{ item: 'wooden_plank', count: plankNeed }],
            [{ item: 'fixture_wb_fastener', count: fastenerNeed }],
          ];
          recipe.qualities = { hammering: 1, sawing: 1 };
          recipe.skills = {};
          recipe.workstation = undefined;
        }
      }
      registry.templates.set('fixture_empty_house', {
        id: 'fixture_empty_house',
        lootContext: fixtureLootContext(),
        size: [1, 1, 1],
        layers: [['.']],
        palette: {},
      });
      putFurniture(registry, {
        ...registry.furniture.get('fixture_box')!,
        id: 'fixture_plank_chair',
        takeApart: {
          yield: {
            timeGameMinutes: gameMinutes(1),
            skill: 'crafting',
            qualities: { hammering: 1 },
            yields: [{ item: 'wooden_plank', count: plankNeed, fractions: [0.99, 1], rounding: 'ceil' }],
          },
        },
      });
      const baseSupplies = [
        { item: 'hammer', count: 1 },
        { item: 'fixture_wb_fastener', count: fastenerNeed },
      ];
      registry.templates.set('fixture_saw_shed', {
        id: 'fixture_saw_shed',
        lootContext: fixtureLootContext(),
        size: [2, 1, 1],
        layers: [['SH']],
        palette: {
          S: {
            furniture: 'fixture_box',
            items: [{ item: 'hand_saw', count: 1 }, ...baseSupplies],
          },
          H: { furniture: 'fixture_plank_chair' },
        },
      });
      registry.mapPools.set('fixture_floor_pool', {
        id: 'fixture_floor_pool',
        choices: [{ ref: { kind: 'template', id: 'fixture_saw_shed' }, weight: 1 }],
      });
      mutatedScenario.asks = [
        {
          kind: 'compound',
          id: 'fixture_camp',
          chance: 1,
          cellMetres: 4,
          size: [4, 4],
          children: [{ id: 'only_pool', pool: 'fixture_floor_pool', at: [0, 0], rotation: 0, part: 'building' }],
        },
      ];
      return { registry, mutatedScenario, plankNeed, baseSupplies };
    };

    // Positive control: single-choice pool with saw, hammer, fixture fasteners, and sufficient plank chair passes.
    const control = buildFloorFixture();
    expect(checkHoldoutStructuralFloor(control.registry, control.mutatedScenario, start).issues).toEqual([]);

    // Negative control: chair yielding fewer planks than the owned workbench requirement passes plank discovery
    // but fails the workbench witness.
    const shortPlank = buildFloorFixture();
    shortPlank.registry.furniture.get('fixture_plank_chair')!.takeApart!.yield!.yields[0]!.count =
      shortPlank.plankNeed - 1;
    const shortPlankIssues = checkHoldoutStructuralFloor(
      shortPlank.registry,
      shortPlank.mutatedScenario,
      start,
    ).issues.map(({ code }) => code);
    expect(shortPlankIssues).not.toContain('holdout-floor-plank');
    expect(shortPlankIssues).toContain('holdout-floor-workbench');

    // Mutation 1 (pool gap): adding empty house to pool fails sawing & plank via recursive intersection.
    const poolGap = buildFloorFixture();
    poolGap.registry.mapPools.get('fixture_floor_pool')!.choices.push({
      ref: { kind: 'template', id: 'fixture_empty_house' },
      weight: 1,
    });
    const poolFail = checkHoldoutStructuralFloor(poolGap.registry, poolGap.mutatedScenario, start);
    expect(poolFail.issues.map(({ code }) => code)).toContain('holdout-floor-sawing');
    expect(poolFail.issues.map(({ code }) => code)).toContain('holdout-floor-plank');

    // Mutation 2 (isolated random-loot exclusion): remove fixed hand_saw while placing a Residential/Tier1
    // random loot table containing hand_saw -> random loot would rescue holdout-floor-sawing if enabled, so it MUST fail.
    const randomOnlySaw = buildFloorFixture();
    randomOnlySaw.registry.itemEconomy.set('hand_saw', {
      id: 'hand_saw',
      ...fixtureEconomy(),
      notLoot: false,
    });
    putLoot(randomOnlySaw.registry, {
      id: 'fixture_random_saw_table',
      rolls: [1, 1],
      entries: [{ id: 'saw', item: 'hand_saw', weight: 1 }],
    });
    randomOnlySaw.registry.templates.get('fixture_saw_shed')!.palette.S = {
      furniture: 'fixture_box',
      loot: 'fixture_random_saw_table',
      items: [...randomOnlySaw.baseSupplies],
    };
    expect(
      checkHoldoutStructuralFloor(randomOnlySaw.registry, randomOnlySaw.mutatedScenario, start).issues.map(
        ({ code }) => code,
      ),
    ).toContain('holdout-floor-sawing');

    // Mutation 2b (isolated destructive hand_saw salvage protection): require a component whose ONLY source is
    // hand_saw.salvage -> fails with 1 hand_saw (preserved intact), passes with 2 copies (one preserved, one salvaged).
    const sawSalvage = buildFloorFixture();
    putItem(sawSalvage.registry, materialItem('fixture_saw_scrap'));
    const sawDef = sawSalvage.registry.items.get('hand_saw')!;
    sawDef.salvage = [...(sawDef.salvage ?? []), { item: 'fixture_saw_scrap', count: 1 }];
    sawSalvage.registry.recipes.get('build_workbench')!.components = [
      ...sawSalvage.registry.recipes.get('build_workbench')!.components,
      [{ item: 'fixture_saw_scrap', count: 1 }],
    ];
    expect(
      checkHoldoutStructuralFloor(sawSalvage.registry, sawSalvage.mutatedScenario, start).issues.map(
        ({ code }) => code,
      ),
    ).toContain('holdout-floor-workbench');
    sawSalvage.registry.templates.get('fixture_saw_shed')!.palette.S = {
      furniture: 'fixture_box',
      items: [{ item: 'hand_saw', count: 2 }, ...sawSalvage.baseSupplies],
    };
    expect(checkHoldoutStructuralFloor(sawSalvage.registry, sawSalvage.mutatedScenario, start).issues).toEqual([]);

    // Mutation 3 (isolated essential-shelter exclusion): marking plank chair fixed fails holdout-floor-plank.
    const fixedChair = buildFloorFixture();
    fixedChair.registry.templates.get('fixture_saw_shed')!.palette.H = {
      furniture: 'fixture_plank_chair',
      fixed: true,
    };
    expect(
      checkHoldoutStructuralFloor(fixedChair.registry, fixedChair.mutatedScenario, start).issues.map(
        ({ code }) => code,
      ),
    ).toContain('holdout-floor-plank');

    // Mutation 3b (essential-shelter exclusion on workbench witness): non-essential plank chair passes
    // holdout-floor-plank, while a fixed essential piece is the SOLE ruin source of a workbench material ->
    // holdout-floor-workbench MUST fail; unfixing the piece passes.
    const essentialWorkbench = buildFloorFixture();
    putItem(essentialWorkbench.registry, materialItem('fixture_shelter_beam'));
    putFurniture(essentialWorkbench.registry, {
      ...essentialWorkbench.registry.furniture.get('fixture_box')!,
      id: 'fixture_essential_post',
      ruin: { debris: [{ item: 'fixture_shelter_beam', count: 1 }] },
    });
    essentialWorkbench.registry.recipes.get('build_workbench')!.components = [
      ...essentialWorkbench.registry.recipes.get('build_workbench')!.components,
      [{ item: 'fixture_shelter_beam', count: 1 }],
    ];
    const essTpl = essentialWorkbench.registry.templates.get('fixture_saw_shed')!;
    essTpl.size = [3, 1, 1];
    essTpl.layers = [['SHP']];
    essTpl.palette.P = { furniture: 'fixture_essential_post', fixed: true };
    const essFailCodes = checkHoldoutStructuralFloor(
      essentialWorkbench.registry,
      essentialWorkbench.mutatedScenario,
      start,
    ).issues.map(({ code }) => code);
    expect(essFailCodes).not.toContain('holdout-floor-plank');
    expect(essFailCodes).toContain('holdout-floor-workbench');
    essTpl.palette.P = { furniture: 'fixture_essential_post' };
    expect(
      checkHoldoutStructuralFloor(essentialWorkbench.registry, essentialWorkbench.mutatedScenario, start).issues,
    ).toEqual([]);

    // Mutation 4: pre-existing clamping workbench cannot mask build_workbench requiring clamping.
    const circularBench = buildFloorFixture();
    circularBench.registry.recipes.delete('build_sawhorse');
    circularBench.registry.templates.get('fixture_saw_shed')!.size = [3, 1, 1];
    circularBench.registry.templates.get('fixture_saw_shed')!.layers = [['SHW']];
    circularBench.registry.templates.get('fixture_saw_shed')!.palette.W = { furniture: 'workbench' };
    circularBench.registry.recipes.get('build_workbench')!.qualities = {
      ...circularBench.registry.recipes.get('build_workbench')!.qualities,
      clamping: 1,
    };
    expect(
      checkHoldoutStructuralFloor(circularBench.registry, circularBench.mutatedScenario, start).issues.map(
        ({ code }) => code,
      ),
    ).toContain('holdout-floor-workbench');

    // Mutation 4b: workbench itself must supply clamping rather than borrowing it from a separately craftable sawhorse.
    const borrowedClamp = buildFloorFixture();
    const wbFurn = borrowedClamp.registry.furniture.get('workbench')!;
    const { clamping: _removedClamp, ...wbOtherQualities } = wbFurn.workstation!.qualities;
    wbFurn.workstation = { ...wbFurn.workstation!, qualities: wbOtherQualities };
    const sawhorseRecipe = borrowedClamp.registry.recipes.get('build_sawhorse')!;
    sawhorseRecipe.components = [[{ item: 'wooden_plank', count: 1 }]];
    sawhorseRecipe.qualities = { hammering: 1, sawing: 1 };
    sawhorseRecipe.skills = {};
    sawhorseRecipe.workstation = undefined;
    expect(
      checkHoldoutStructuralFloor(borrowedClamp.registry, borrowedClamp.mutatedScenario, start).issues.map(
        ({ code }) => code,
      ),
    ).toContain('holdout-floor-workbench');

    // Mutation 5: non-hand_saw sawing tool fails holdout-floor-sawing.
    const wrongSaw = buildFloorFixture();
    putItem(
      wrongSaw.registry,
      materialItem('fixture_alt_saw', { category: 'tool', tool: { qualities: { sawing: 2 } } }),
    );
    wrongSaw.registry.templates.get('fixture_saw_shed')!.palette.S = {
      furniture: 'fixture_box',
      items: [{ item: 'fixture_alt_saw', count: 1 }, ...wrongSaw.baseSupplies],
    };
    expect(
      checkHoldoutStructuralFloor(wrongSaw.registry, wrongSaw.mutatedScenario, start).issues.map(({ code }) => code),
    ).toContain('holdout-floor-sawing');

    // Mutation 6 (guaranteed placed block recovery): guaranteed placed breakable block rubble appears in floor closure.
    const blockFloor = buildFloorFixture();
    const stoneBlock = blockFloor.registry.blocks.find((block) => {
      const mat = block.solid ? blockFloor.registry.blockMaterials.get(block.material) : undefined;
      return Boolean(mat?.breakable && mat.rubble.some((row) => row.item === 'rubble_stone'));
    })!;
    expect(
      checkHoldoutStructuralFloor(blockFloor.registry, blockFloor.mutatedScenario, start).toolReachable.has(
        'rubble_stone',
      ),
    ).toBe(false);
    const blkTpl = blockFloor.registry.templates.get('fixture_saw_shed')!;
    blkTpl.size = [3, 1, 1];
    blkTpl.layers = [['SHW']];
    blkTpl.palette.W = stoneBlock.id;
    assertValidContent({ templates: [blkTpl] });
    expect(
      checkHoldoutStructuralFloor(blockFloor.registry, blockFloor.mutatedScenario, start).toolReachable.has(
        'rubble_stone',
      ),
    ).toBe(true);

    // Mutation 7 (fixed-loot damaged bins in guaranteed structural floor): requiring crafting:1 on workbench with
    // a fixed-placement inert damaged repair target as the sole training source must succeed (matching start-kit
    // behavior), while a pristine fixed target cannot be repaired and fails holdout-floor-workbench.
    const damagedFloor = buildFloorFixture();
    setProgression(damagedFloor.registry, { practicePerLevel: 5, attributes: undefined });
    putItem(damagedFloor.registry, materialItem('fixture_floor_inert'));
    putRecipe(
      damagedFloor.registry,
      plainRecipe('fixture_floor_train_repair', 'fixture_floor_inert', {
        kind: 'repair',
        repair: { amount: 0.2, perSkill: 0, skill: 'crafting' },
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
      }),
    );
    damagedFloor.registry.recipes.get('build_workbench')!.skills = { crafting: 1 };
    const damagedStart = { ...start, recipes: [...start.recipes, 'fixture_floor_train_repair'] };
    damagedFloor.registry.templates.get('fixture_saw_shed')!.palette.S = {
      furniture: 'fixture_box',
      items: [
        { item: 'hand_saw', count: 1 },
        { item: 'fixture_floor_inert', count: 1, condition: 0.3 },
        ...damagedFloor.baseSupplies,
      ],
    };
    expect(
      checkHoldoutStructuralFloor(damagedFloor.registry, damagedFloor.mutatedScenario, damagedStart).issues,
    ).toEqual([]);
    damagedFloor.registry.templates.get('fixture_saw_shed')!.palette.S = {
      furniture: 'fixture_box',
      items: [
        { item: 'hand_saw', count: 1 },
        { item: 'fixture_floor_inert', count: 1, condition: 1 },
        ...damagedFloor.baseSupplies,
      ],
    };
    expect(
      checkHoldoutStructuralFloor(damagedFloor.registry, damagedFloor.mutatedScenario, damagedStart).issues.map(
        ({ code }) => code,
      ),
    ).toContain('holdout-floor-workbench');

    // Mutation 8 (exact order-statistic damage intersection across pool alternatives):
    // Pool branch A has inert copies at [0.9, 0.3], branch B has [0.3], repair ceiling is 0.8 ->
    // bottom-up repair pairing preserves the guaranteed 0.3 copy across both branches (workbench succeeds),
    // whereas [0.9, 0.3] ∩ [0.9] has no guaranteed repairable copy (fails). Conversely, top-down upper-tail
    // pairing of [0.9, 0] ∩ [0.9] preserves a working hand_saw (passes), while [0.9, 0] ∩ [0] has only a
    // broken hand_saw (fails holdout-floor-sawing).
    const makeIntersectionCase = (branchAConditions: readonly number[], branchBConditions: readonly number[]) => {
      const fx = buildFloorFixture();
      setProgression(fx.registry, { practicePerLevel: 5, attributes: undefined });
      const ceilWord = setFixturePlayerBandAt(fx.registry, 0.8, 'fixture_floor_ceil_80');
      putItem(fx.registry, materialItem('fixture_floor_inert'));
      putRecipe(
        fx.registry,
        plainRecipe('fixture_floor_train_repair', 'fixture_floor_inert', {
          kind: 'repair',
          repair: { amount: 0.2, perSkill: 0, skill: 'crafting', ceiling: ceilWord },
          timeGameMinutes: gameMinutes(5),
          skills: { crafting: 0 },
        }),
      );
      fx.registry.recipes.get('build_workbench')!.skills = { crafting: 1 };
      const mkTpl = (id: string, conditions: readonly number[]) => {
        fx.registry.templates.set(id, {
          id,
          lootContext: fixtureLootContext(),
          size: [2, 1, 1],
          layers: [['SH']],
          palette: {
            S: {
              furniture: 'fixture_box',
              items: [
                { item: 'hand_saw', count: 1 },
                ...conditions.map((condition) => ({ item: 'fixture_floor_inert', count: 1, condition })),
                ...fx.baseSupplies,
              ],
            },
            H: { furniture: 'fixture_plank_chair' },
          },
        });
      };
      mkTpl('fixture_floor_isect_a', branchAConditions);
      mkTpl('fixture_floor_isect_b', branchBConditions);
      fx.registry.mapPools.set('fixture_floor_pool', {
        id: 'fixture_floor_pool',
        choices: [
          { ref: { kind: 'template', id: 'fixture_floor_isect_a' }, weight: 1 },
          { ref: { kind: 'template', id: 'fixture_floor_isect_b' }, weight: 1 },
        ],
      });
      const isectStart = { ...start, recipes: [...start.recipes, 'fixture_floor_train_repair'] };
      return checkHoldoutStructuralFloor(fx.registry, fx.mutatedScenario, isectStart).issues.map(({ code }) => code);
    };
    expect(makeIntersectionCase([0.9, 0.3], [0.3])).toEqual([]);
    expect(makeIntersectionCase([0.9, 0.3], [0.9])).toContain('holdout-floor-workbench');

    const makeHighCondIntersectionCase = (
      branchAConditions: readonly number[],
      branchBConditions: readonly number[],
    ) => {
      const fx = buildFloorFixture();
      const mkTpl = (id: string, conditions: readonly number[]) => {
        fx.registry.templates.set(id, {
          id,
          lootContext: fixtureLootContext(),
          size: [2, 1, 1],
          layers: [['SH']],
          palette: {
            S: {
              furniture: 'fixture_box',
              items: [
                ...conditions.map((condition) => ({ item: 'hand_saw', count: 1, condition })),
                ...fx.baseSupplies,
              ],
            },
            H: { furniture: 'fixture_plank_chair' },
          },
        });
      };
      mkTpl('fixture_fl_hi_a', branchAConditions);
      mkTpl('fixture_fl_hi_b', branchBConditions);
      fx.registry.mapPools.set('fixture_floor_pool', {
        id: 'fixture_floor_pool',
        choices: [
          { ref: { kind: 'template', id: 'fixture_fl_hi_a' }, weight: 1 },
          { ref: { kind: 'template', id: 'fixture_fl_hi_b' }, weight: 1 },
        ],
      });
      return checkHoldoutStructuralFloor(fx.registry, fx.mutatedScenario, start).issues.map(({ code }) => code);
    };
    expect(makeHighCondIntersectionCase([0.9, 0], [0.9])).toEqual([]);
    expect(makeHighCondIntersectionCase([0.9, 0], [0])).toContain('holdout-floor-sawing');
  });

  it('preserves rotated fixedLoot coordinates, repeated leaf multiplicity, styles, empty fill, and odds-keyed floor memos', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    for (const id of [
      'fixture_rot_loot',
      'fixture_dup_token',
      'fixture_empty_fill_item',
      'fixture_odds_a',
      'fixture_odds_b',
    ]) {
      registry.items.set(id, materialItem(id, { stack: 10 }));
      registry.itemEconomy.set(id, { id, ...fixtureEconomy(), notLoot: false });
    }

    const baseStyleId = baseline.mapStyles.keys().next().value!;
    const sampleStyle = structuredClone(baseline.mapStyles.get(baseStyleId)!);
    const makePiece = (
      id: string,
      spec: {
        readonly size: [number, number, number];
        readonly layers: string[][];
        readonly palette: NonNullable<ReturnType<typeof registry.mapPieces.get>>['palette'];
        readonly extra?: Partial<NonNullable<ReturnType<typeof registry.mapPieces.get>>>;
      },
    ) => ({
      id,
      lootContext: fixtureLootContext(),
      size: spec.size,
      style: baseStyleId,
      layers: spec.layers,
      palette: spec.palette,
      ownership: {
        layers: spec.layers.map((layer) =>
          layer.map((row) =>
            [...row]
              .map((ch) => {
                if (ch === '.') {
                  return '.';
                }
                const entry = spec.palette[ch];
                return entry && 'spawn' in entry && entry.spawn !== undefined ? '.' : 'S';
              })
              .join(''),
          ),
        ),
      },
      anchors: {},
      ports: [],
      ...spec.extra,
    });

    // 1. Nested rotated fixedLoot override: 2x1x1 piece with box at leaf-local (1,0,0) placed with turn=1 in 1x1x2 assembly
    // maps to root coordinate (0,0,1) (`turned([2,1,1], 1, 1, 0) = [0, 1]`).
    registry.mapPieces.set(
      'fixture_rot_piece',
      makePiece('fixture_rot_piece', {
        size: [2, 1, 1],
        layers: [['.B']],
        palette: { B: { furniture: 'fixture_box' } },
      }),
    );
    registry.mapAssemblies.set('fixture_rot_asm', {
      id: 'fixture_rot_asm',
      lootContext: fixtureLootContext(),
      size: [1, 1, 2],
      slots: [
        {
          id: 'rot_slot',
          at: [0, 0, 0],
          size: [1, 1, 2],
          turn: 1,
          choices: [{ ref: { kind: 'piece', id: 'fixture_rot_piece' }, weight: 1 }],
        },
      ],
      joins: [],
      anchors: {},
      ports: [],
    });
    // Leaf-local [1,0,0] does NOT match rotated root coordinate [0,0,1].
    registry.layouts.set(
      'site_rot_wrong',
      simpleLayout('site_rot_wrong', 'fixture_rot_asm', {
        buildings: [
          {
            template: 'fixture_rot_asm',
            position: [1, 0, 1],
            rotation: 0,
            fixedLoot: [{ at: [1, 0, 0], items: [{ item: 'fixture_rot_loot', count: 1 }] }],
          },
        ],
      }),
    );
    expect(
      checkReachability(registry, new Set(), { sites: new Set(['site_rot_wrong']) }).found.has('fixture_rot_loot'),
    ).toBe(false);

    // Rotated root coordinate [0,0,1] DOES match!
    registry.layouts.set(
      'site_rot_right',
      simpleLayout('site_rot_right', 'fixture_rot_asm', {
        buildings: [
          {
            template: 'fixture_rot_asm',
            position: [1, 0, 1],
            rotation: 0,
            fixedLoot: [{ at: [0, 0, 1], items: [{ item: 'fixture_rot_loot', count: 1 }] }],
          },
        ],
      }),
    );
    expect(
      checkReachability(registry, new Set(), { sites: new Set(['site_rot_right']) }).found.has('fixture_rot_loot'),
    ).toBe(true);

    // 2. Repeated leaf multiplicity: same piece placed in two slots yields finiteItemCaps = 2, not 1.
    registry.mapPieces.set(
      'fixture_tok_piece',
      makePiece('fixture_tok_piece', {
        size: [1, 1, 1],
        layers: [['B']],
        palette: { B: { furniture: 'fixture_box', items: [{ item: 'fixture_dup_token', count: 1 }] } },
      }),
    );
    registry.mapAssemblies.set('fixture_dup_asm', {
      id: 'fixture_dup_asm',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      slots: [
        {
          id: 's1',
          at: [0, 0, 0],
          size: [1, 1, 1],
          turn: 0,
          choices: [{ ref: { kind: 'piece', id: 'fixture_tok_piece' }, weight: 1 }],
        },
        {
          id: 's2',
          at: [1, 0, 0],
          size: [1, 1, 1],
          turn: 0,
          choices: [{ ref: { kind: 'piece', id: 'fixture_tok_piece' }, weight: 1 }],
        },
      ],
      joins: [],
      anchors: {},
      ports: [],
    });
    registry.layouts.set('site_dup', simpleLayout('site_dup', 'fixture_dup_asm'));
    expect(
      checkReachability(registry, new Set(), { sites: new Set(['site_dup']) }).world.finiteItemCaps.get(
        'fixture_dup_token',
      ),
    ).toBe(2);

    // 3. Style override respected on piece block role.
    const solidBlockIds = registry.blocks.filter((b) => b.solid).map((b) => b.id);
    const blockA = solidBlockIds[0]!;
    const blockB = solidBlockIds[1]!;
    registry.mapStyles.set('fixture_style_a', {
      ...sampleStyle,
      id: 'fixture_style_a',
      bindings: { ...sampleStyle.bindings, fixturewallmat: { role: 'shell', block: blockA } },
    });
    registry.mapStyles.set('fixture_style_b', {
      ...sampleStyle,
      id: 'fixture_style_b',
      bindings: { ...sampleStyle.bindings, fixturewallmat: { role: 'shell', block: blockB } },
    });
    registry.mapPieces.set(
      'fixture_styled_piece',
      makePiece('fixture_styled_piece', {
        size: [1, 1, 1],
        layers: [['W']],
        palette: { W: { role: 'shell', material: 'fixturewallmat' } },
        extra: { style: 'fixture_style_a' },
      }),
    );
    registry.mapAssemblies.set('fixture_styled_asm', {
      id: 'fixture_styled_asm',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      slots: [
        {
          id: 's',
          at: [0, 0, 0],
          size: [1, 1, 1],
          turn: 0,
          choices: [{ ref: { kind: 'piece', id: 'fixture_styled_piece', style: 'fixture_style_b' }, weight: 1 }],
        },
      ],
      joins: [],
      anchors: {},
      ports: [],
    });
    registry.layouts.set('site_styled', simpleLayout('site_styled', 'fixture_styled_asm'));
    const styledWorld = checkReachability(registry, new Set(), { sites: new Set(['site_styled']) }).world;
    expect(styledWorld.placedBlocks.has(blockB)).toBe(true);
    expect(styledWorld.placedBlocks.has(blockA)).toBe(false);

    // 4. Fill ask with rest.emptyShare: 1 contributes nothing from rest.pool.
    registry.templates.set('fixture_fill_tpl', {
      id: 'fixture_fill_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box', items: [{ item: 'fixture_empty_fill_item', count: 1 }] } },
    });
    registry.mapPools.set('fixture_fill_pool', {
      id: 'fixture_fill_pool',
      choices: [{ ref: { kind: 'template', id: 'fixture_fill_tpl' }, weight: 1 }],
    });
    const baseComposed = [...baseline.scenarios.values()].find(
      (candidate): candidate is ComposedSiteDef => candidate.kind === 'composedSite',
    )!;
    registry.scenarios.set('fixture_empty_fill_site', {
      ...structuredClone(baseComposed),
      id: 'fixture_empty_fill_site',
      eventRules: [],
      waves: undefined,
      asks: [
        {
          kind: 'fill',
          id: 'fill_1',
          cellMetres: 8,
          mix: [],
          rest: { pool: 'fixture_fill_pool', emptyShare: 1 },
        },
      ],
    });
    expect(
      checkReachability(registry, new Set(), { sites: new Set(['fixture_empty_fill_site']) }).found.has(
        'fixture_empty_fill_item',
      ),
    ).toBe(false);

    // 5. Differing inherited aftermathOdds do not pollute guaranteedSourceBundle memo.
    const aftermathTag = baseline.aftermathTags.keys().next().value!;
    registry.mapPieces.set(
      'fixture_odds_piece_a',
      makePiece('fixture_odds_piece_a', {
        size: [1, 1, 1],
        layers: [['B']],
        palette: { B: { furniture: 'fixture_box', items: [{ item: 'fixture_odds_a', count: 1 }] } },
        extra: { aftermath: [aftermathTag] },
      }),
    );
    registry.mapPieces.set(
      'fixture_odds_piece_b',
      makePiece('fixture_odds_piece_b', {
        size: [1, 1, 1],
        layers: [['B']],
        palette: { B: { furniture: 'fixture_box', items: [{ item: 'fixture_odds_b', count: 1 }] } },
      }),
    );
    registry.mapAssemblies.set('fixture_odds_leaf_asm', {
      id: 'fixture_odds_leaf_asm',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      slots: [
        {
          id: 'pick',
          at: [0, 0, 0],
          size: [1, 1, 1],
          turn: 0,
          choices: [
            { ref: { kind: 'piece', id: 'fixture_odds_piece_a' }, weight: 1 },
            { ref: { kind: 'piece', id: 'fixture_odds_piece_b' }, weight: 1 },
          ],
        },
      ],
      joins: [],
      anchors: {},
      ports: [],
    });
    registry.mapAssemblies.set('fixture_odds_wrap_zero', {
      id: 'fixture_odds_wrap_zero',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      aftermathOdds: { [aftermathTag]: 0 },
      slots: [
        {
          id: 'w',
          at: [0, 0, 0],
          size: [1, 1, 1],
          turn: 0,
          choices: [{ ref: { kind: 'assembly', id: 'fixture_odds_leaf_asm' }, weight: 1 }],
        },
      ],
      joins: [],
      anchors: {},
      ports: [],
    });
    registry.mapAssemblies.set('fixture_odds_wrap_both', {
      id: 'fixture_odds_wrap_both',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      aftermathOdds: { [aftermathTag]: 1 },
      slots: [
        {
          id: 'w',
          at: [0, 0, 0],
          size: [1, 1, 1],
          turn: 0,
          choices: [{ ref: { kind: 'assembly', id: 'fixture_odds_leaf_asm' }, weight: 1 }],
        },
      ],
      joins: [],
      anchors: {},
      ports: [],
    });
    const oddsScenario: ComposedSiteDef = {
      ...structuredClone(baseComposed),
      id: 'fixture_odds_site',
      eventRules: [],
      waves: undefined,
      asks: [
        { kind: 'place', id: 'p_both', template: 'fixture_odds_wrap_both', supplies: [], at: [0, 0] },
        { kind: 'place', id: 'p_zero', template: 'fixture_odds_wrap_zero', supplies: [], at: [10, 0] },
      ],
    };
    const oddsFloor = checkHoldoutStructuralFloor(registry, oddsScenario, minimalStart('s', 'fixture_odds_site'));
    // wrap_both intersects {a} ∩ {b} = ∅; wrap_zero zeroes out a, so {b} MUST survive without memo contamination!
    expect(oddsFloor.toolReachable.has('fixture_odds_b')).toBe(true);
    expect(oddsFloor.toolReachable.has('fixture_odds_a')).toBe(false);
  });

  it('enforces loose packaging, embedded liquid recovery eligibility, and rolled fill ranges', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    registry.items.set('fixture_holder', materialItem('fixture_holder'));
    registry.items.set(
      'fixture_pack_item',
      materialItem('fixture_pack_item', {
        stack: 20,
        packaging: { holder: 'fixture_holder', count: 10 },
      }),
    );
    registry.itemEconomy.set('fixture_pack_item', { id: 'fixture_pack_item', ...fixtureEconomy(), notLoot: false });
    registry.itemEconomy.set('fixture_holder', { id: 'fixture_holder', ...fixtureEconomy(), notLoot: false });

    // 1. Loose packaged item does NOT produce holder, while packaged spawn DOES.
    registry.templates.set('fixture_loose_tpl', {
      id: 'fixture_loose_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: {
        B: { furniture: 'fixture_box', items: [{ item: 'fixture_pack_item', count: 1, loose: true }] },
      },
    });
    registry.layouts.set('site_loose', simpleLayout('site_loose', 'fixture_loose_tpl'));
    expect(
      checkReachability(registry, new Set(), { sites: new Set(['site_loose']) }).toolReachable.has('fixture_holder'),
    ).toBe(false);

    // 2. Rolled packaged fill range [0.5, 0.5] on pack of 10 yields finiteItemCaps = 5, NOT 10.
    registry.loot.set('fixture_half_pack_table', {
      id: 'fixture_half_pack_table',
      rolls: [1, 1],
      entries: [{ id: 'p', item: 'fixture_pack_item', weight: 1, fill: [0.5, 0.5] }],
    });
    registry.templates.set('fixture_rolled_pack_tpl', {
      id: 'fixture_rolled_pack_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box', loot: 'fixture_half_pack_table' } },
    });
    registry.layouts.set('site_rolled_pack', simpleLayout('site_rolled_pack', 'fixture_rolled_pack_tpl'));
    const rolledPack = checkReachability(registry, new Set(), { sites: new Set(['site_rolled_pack']) });
    expect(rolledPack.toolReachable.has('fixture_holder')).toBe(true);
    expect(rolledPack.world.finiteItemCaps.get('fixture_pack_item')).toBe(5);

    // 3. Fixed craftedLiquids requires eligible disassembly tool AND fillable vessel to become usable liquid.
    const liquidId = baseline.liquids.keys().next().value!;
    putItem(registry, materialItem('fixture_liq_out'));
    putItem(registry, materialItem('fixture_soaked_rag'));
    putItem(
      registry,
      materialItem('fixture_liq_tool', { category: 'tool', tool: { qualities: { fixturedraintool: 1 } } }),
    );
    putItem(
      registry,
      materialItem('fixture_empty_jug', {
        vessel: {
          capacityMicrolitres: 1_000_000,
          accepts: [liquidId],
          initialContents: { kind: 'empty' },
          pour: { incrementMicrolitres: 100_000, microlitresPerSimSecond: 100_000 },
        },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_soaked_item', {
        disassembly: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: { fixturedraintool: 1 },
          yields: [{ item: 'fixture_soaked_rag', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
          liquidRecovery: { fractions: ALWAYS_FULL_FRACTIONS, rounding: 'floor' },
        },
      }),
    );
    registry.recipes.set(
      'fixture_use_liq',
      plainRecipe('fixture_use_liq', 'fixture_liq_out', {
        components: [[{ liquid: liquidId, volumeMicrolitres: 100 }]],
      }),
    );
    registry.templates.set('fixture_liq_tpl', {
      id: 'fixture_liq_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: {
        B: {
          furniture: 'fixture_box',
          items: [
            {
              item: 'fixture_soaked_item',
              count: 1,
              craftedLiquids: [{ liquid: liquidId, volumeMicrolitres: 1000 }],
            },
          ],
        },
      },
    });
    registry.layouts.set('site_liq', simpleLayout('site_liq', 'fixture_liq_tpl'));

    // Without tool or vessel: liquid NOT reachable.
    expect(
      checkReachability(registry, new Set(['fixture_use_liq']), { sites: new Set(['site_liq']) }).toolReachable.has(
        'fixture_liq_out',
      ),
    ).toBe(false);
    // With tool only (no fillable vessel): liquid STILL NOT reachable.
    expect(
      checkReachability(registry, new Set(['fixture_use_liq']), {
        sites: new Set(['site_liq']),
        items: new Set(['fixture_liq_tool']),
      }).toolReachable.has('fixture_liq_out'),
    ).toBe(false);
    // With vessel only (no tool): liquid STILL NOT reachable.
    expect(
      checkReachability(registry, new Set(['fixture_use_liq']), {
        sites: new Set(['site_liq']),
        items: new Set(['fixture_empty_jug']),
      }).toolReachable.has('fixture_liq_out'),
    ).toBe(false);
    // With BOTH tool AND fillable vessel: liquid IS recovered and recipe executes!
    expect(
      checkReachability(registry, new Set(['fixture_use_liq']), {
        sites: new Set(['site_liq']),
        items: new Set(['fixture_liq_tool', 'fixture_empty_jug']),
      }).toolReachable.has('fixture_liq_out'),
    ).toBe(true);
  });

  it('proves production Holdout zero-book core progression and rejects double-deletions and deleted machine recipes', () => {
    const start = baseline.starts.get('holdout')!;
    const ok = checkHoldoutZeroBook(baseline, start);
    expect(ok.issues).toEqual([]);
    expect(ok.skills.get('crafting') ?? 0).toBeGreaterThanOrEqual(1);
    expect(ok.skills.get('mechanics') ?? 0).toBeGreaterThanOrEqual(2);

    // 1. Deleting BOTH coreStage AND skillUnlock on build_workbench fails workbench witness.
    const noWorkbench = fresh();
    const wb = noWorkbench.recipes.get('build_workbench')!;
    wb.coreStage = undefined;
    wb.skillUnlock = undefined;
    expect(checkHoldoutZeroBook(noWorkbench, start).issues.map(({ code }) => code)).toContain(
      'zero-book-witness-workbench',
    );

    // 1b. Stripping clamping from workbench fails workbench witness even while sawhorse still provides clamping.
    const noClampWb = fresh();
    const wbFurn = noClampWb.furniture.get('workbench')!;
    const { clamping: _removedClamp, ...wbRestQualities } = wbFurn.workstation!.qualities;
    wbFurn.workstation = { ...wbFurn.workstation!, qualities: wbRestQualities };
    expect(checkHoldoutZeroBook(noClampWb, start).issues.map(({ code }) => code)).toContain(
      'zero-book-witness-workbench',
    );

    // 2. Deleting BOTH coreStage AND skillUnlock on build_plank_wall fails independent plank-wall witness!
    const noWall = fresh();
    const wall = noWall.recipes.get('build_plank_wall')!;
    wall.coreStage = undefined;
    wall.skillUnlock = undefined;
    expect(checkHoldoutZeroBook(noWall, start).issues.map(({ code }) => code)).toContain(
      'zero-book-witness-plank-wall',
    );

    // 3. Deleting a powered machine's build recipe completely from registry.recipes still fails machine witness!
    const noMachineRecipe = fresh();
    for (const [id, recipe] of [...noMachineRecipe.recipes]) {
      if ('entity' in recipe.result && recipe.result.entity === 'site_saw_bench') {
        noMachineRecipe.recipes.delete(id);
      }
    }
    expect(checkHoldoutZeroBook(noMachineRecipe, start).issues.map(({ code }) => code)).toContain(
      'zero-book-witness-machine-craft',
    );

    // 4. Removing mechanics:0 bridge recipes fails mechanics witness.
    const noBridge = fresh();
    for (const recipe of noBridge.recipes.values()) {
      if (recipe.skills.mechanics === 0) {
        recipe.skills = { ...recipe.skills, mechanics: 1 };
      }
    }
    expect(checkHoldoutZeroBook(noBridge, start).issues.map(({ code }) => code)).toContain(
      'zero-book-witness-mechanics-skill',
    );

    // 5. Leaving coreStage set while deleting skillUnlock fails zero-book-core-missing-unlock.
    const missingUnlock = fresh();
    missingUnlock.recipes.get('build_workbench')!.skillUnlock = undefined;
    expect(checkHoldoutZeroBook(missingUnlock, start).issues.map(({ code }) => code)).toContain(
      'zero-book-core-missing-unlock',
    );
  });

  it('rejects vacuous sinks: empty any-vessel, unserviceable vehicle mount, under-leveled tool, unexecutable recipe, and passive emissions', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    registry.items.set('fixture_orphan', materialItem('fixture_orphan'));
    registry.items.set('fixture_passive_can', materialItem('fixture_passive_can'));
    registry.items.set(
      'fixture_serving_item',
      materialItem('fixture_serving_item', { serving: { food: 'apple', empty: 'fixture_passive_can' } }),
    );
    registry.items.set(
      'fixture_empty_any_jug',
      materialItem('fixture_empty_any_jug', {
        vessel: {
          capacityMicrolitres: 1_000_000,
          accepts: 'any',
          initialContents: { kind: 'empty' },
          pour: { incrementMicrolitres: 100_000, microlitresPerSimSecond: 100_000 },
        },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_weak_tool', { category: 'tool', tool: { qualities: { fixturesinkq: 1 } } }),
    );
    putItem(
      registry,
      materialItem('fixture_strong_tool', { category: 'tool', tool: { qualities: { fixturesinkq: 2 } } }),
    );
    putItem(registry, materialItem('fixture_unexec_in'));
    putItem(registry, materialItem('fixture_unexec_out'));
    putItem(registry, materialItem('fixture_sink_out'));
    const { car, wheelItem, bareFit, vehBase } = fixtureLightVehicleKit(registry);
    putVehicleMount(registry, { id: 'fixture_locked_mount', name: 'fixture_locked_mount', capability: 'light' });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_unserviceable_part',
      vehicle: {
        ...vehBase,
        mount: 'fixture_locked_mount',
        capabilities: ['structure', 'light'],
        group: undefined,
      },
    });
    registry.itemEconomy.set('fixture_unserviceable_part', {
      id: 'fixture_unserviceable_part',
      notLoot: false,
      ...fixtureEconomy(),
    });
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_locked_bp',
      fittings: [{ ...bareFit, id: 'locked', part: 'fixture_unserviceable_part', supportedBy: [], service: undefined }],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);
    putRecipe(registry, plainRecipe('fixture_needs_q2', 'fixture_sink_out', { qualities: { fixturesinkq: 2 } }));
    // Unexecutable recipe (unknown + requires missing workstation) must NOT rescue fixture_unexec_in.
    registry.recipes.set(
      'fixture_unexecutable',
      plainRecipe('fixture_unexecutable', 'fixture_unexec_out', {
        workstation: 'nonexistent_station',
        components: [[{ item: 'fixture_unexec_in', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_sink_tpl', {
      id: 'fixture_sink_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    putValidLayout(
      registry,
      simpleLayout('fixture_sink_site', 'fixture_sink_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          { blueprint: 'fixture_locked_bp', placementKey: 'v1', position: [12, 0.5, 12], facing: 'n', removed: [] },
        ],
      }),
    );

    const start = minimalStart('sink_start', 'fixture_sink_site', {
      recipes: ['fixture_needs_q2'],
      kit: pileKit([
        { id: 'o', item: 'fixture_orphan', count: 1 },
        { id: 's', item: 'fixture_serving_item', count: 1 },
        { id: 'a', item: 'cartridge_357_h_magnum', count: 1 },
        { id: 'j', item: 'fixture_empty_any_jug', count: 1 },
        { id: 'wt', item: 'fixture_weak_tool', count: 1 },
        { id: 'st', item: 'fixture_strong_tool', count: 1 },
        { id: 'ui', item: 'fixture_unexec_in', count: 1 },
        { id: 'vp', item: 'fixture_unserviceable_part', count: 1 },
      ]),
    });
    const res1 = checkStartReachability(registry, start, { sites: new Set(['fixture_sink_site']) });
    const lints1 = checkSourceSinkLints(registry, res1).map(({ path }) => path);
    expect(lints1).toContain('items:fixture_orphan');
    expect(lints1).toContain('items:cartridge_357_h_magnum');
    expect(lints1).toContain('items:fixture_empty_any_jug');
    expect(lints1).toContain('items:fixture_weak_tool');
    expect(lints1).toContain('items:fixture_unexec_in');
    expect(lints1).toContain('items:fixture_unserviceable_part');
    expect(lints1).not.toContain('items:fixture_strong_tool');
    expect(lints1).not.toContain('items:fixture_passive_can');

    // Adding the matching firearm clears the ammo lint; explicitly placing the passive can flags it!
    start.kit.push(
      { id: 'g', item: 'revolver_357', destination: { kind: 'pile', pos: [1, 0, 1] } },
      { id: 'c', item: 'fixture_passive_can', destination: { kind: 'pile', pos: [1, 0, 1] } },
    );
    const res2 = checkStartReachability(registry, start, { sites: new Set(['fixture_sink_site']) });
    const lints2 = checkSourceSinkLints(registry, res2).map(({ path }) => path);
    expect(lints2).not.toContain('items:cartridge_357_h_magnum');
    expect(lints2).toContain('items:fixture_passive_can');
  });

  it('scales linearly on reversed dependency chains as verified by deterministic closure operation counts', () => {
    const runChain = (depth: number) => {
      const registry = fresh();
      registry.recipes.clear();
      registry.layouts.clear();
      registry.scenarios.clear();
      for (let i = 0; i <= depth; i += 1) {
        registry.items.set(`chain_item_${i}`, materialItem(`chain_item_${i}`));
      }
      const known = new Set<string>();
      // Insert recipes in reverse order (depth down to 1) so a naive rescan would take O(N^2) recipe checks.
      for (let i = depth; i >= 1; i -= 1) {
        const id = `chain_recipe_${i}`;
        known.add(id);
        registry.recipes.set(
          id,
          plainRecipe(id, `chain_item_${i}`, {
            components: [[{ item: `chain_item_${i - 1}`, count: 1 }]],
          }),
        );
      }
      return checkReachability(registry, known, {
        ...noWorld,
        items: new Set(['chain_item_0']),
      });
    };

    const r100 = runChain(100);
    const r500 = runChain(500);
    expect(r100.issues).toEqual([]);
    expect(r500.issues).toEqual([]);
    expect(r500.toolReachable.has('chain_item_500')).toBe(true);
    expect(r500.executableRecipes.size).toBe(500);
    // 5x deeper chain must scale linearly (~5x evaluations, NOT quadratic ~25x).
    expect(r500.stats.recipeEvaluations / r100.stats.recipeEvaluations).toBeLessThan(6);
    expect(r500.stats.itemPropagations / r100.stats.itemPropagations).toBeLessThan(6);
    expect(r500.stats.recipeEvaluations).toBeLessThanOrEqual(2500);
  });

  it('preserves mutually exclusive loot rolls and assembly alternatives across finite training and power grids', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    setProgression(registry, { practicePerLevel: 10, attributes: undefined });
    for (const id of ['fixture_loot_a', 'fixture_loot_b', 'fixture_out_a', 'fixture_out_b', 'fixture_fuel_flask']) {
      putItem(registry, materialItem(id, { stack: 10 }));
      registry.itemEconomy.set(id, { id, ...fixtureEconomy(), notLoot: false });
    }
    const fuelLiquid = 'gasoline';
    putItem(
      registry,
      materialItem('fixture_fuel_flask', {
        vessel: {
          capacityMicrolitres: 500_000,
          accepts: [fuelLiquid],
          initialContents: { kind: 'filled', liquid: fuelLiquid, volumeMicrolitres: 500_000 },
          pour: { incrementMicrolitres: 100_000, microlitresPerSimSecond: 100_000 },
        },
      }),
    );
    registry.itemEconomy.set('power_cable', { id: 'power_cable', ...fixtureEconomy(), notLoot: false });

    // 1. One-roll loot table with A vs B (6m each, threshold 10m): 1 roll stays level 0, 2 rolls reach level 1.
    putLoot(registry, {
      id: 'fixture_competing_roll',
      rolls: [1, 1],
      entries: [
        { id: 'a', item: 'fixture_loot_a', weight: 1 },
        { id: 'b', item: 'fixture_loot_b', weight: 1 },
      ],
    });
    putRecipe(
      registry,
      plainRecipe('fixture_train_a', 'fixture_out_a', {
        timeGameMinutes: gameMinutes(6),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_loot_a', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_train_b', 'fixture_out_b', {
        timeGameMinutes: gameMinutes(6),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_loot_b', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_roll_tpl', {
      id: 'fixture_roll_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box', loot: 'fixture_competing_roll' } },
    });
    registry.layouts.set('site_roll', simpleLayout('site_roll', 'fixture_roll_tpl'));
    const rollScope = new Set(['fixture_train_a', 'fixture_train_b']);
    expect(
      checkStartReachability(registry, minimalStart('roll_1', 'site_roll', { recipes: [...rollScope] }), {
        sites: new Set(['site_roll']),
        recipes: rollScope,
      }).skills.get('crafting') ?? 0,
    ).toBe(0);
    registry.loot.get('fixture_competing_roll')!.rolls = [2, 2];
    expect(
      checkStartReachability(registry, minimalStart('roll_2', 'site_roll', { recipes: [...rollScope] }), {
        sites: new Set(['site_roll']),
        recipes: rollScope,
      }).skills.get('crafting'),
    ).toBe(1);

    // 2. Exclusive assembly alternative generator vs machine on the same wired grid must NOT power the machine.
    putPowerDevice(registry, {
      id: 'fixture_excl_gen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 500,
      burnLitresPerGameHour: 1,
      tank: { liquid: fuelLiquid, capacityLitres: 5 },
    });
    putPowerDevice(registry, {
      id: 'fixture_excl_mill_dev',
      kind: 'consumer',
      priority: 1,
      demandWatts: 300,
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_excl_gen',
      power: { device: 'fixture_excl_gen_dev', fuelLitres: 2, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_excl_dry_gen',
      power: { device: 'fixture_excl_gen_dev', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_excl_mill',
      workstation: { id: 'fixture_excl_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_excl_mill_dev', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
    });
    const baseStyleId = baseline.mapStyles.keys().next().value!;
    const makeSimplePiece = (id: string, furn: string) => ({
      id,
      lootContext: fixtureLootContext(),
      size: [1, 1, 1] as [number, number, number],
      style: baseStyleId,
      layers: [['P']],
      palette: { P: { furniture: furn } },
      ownership: { layers: [['S']] },
      anchors: {},
      ports: [],
    });
    registry.mapPieces.set('fixture_excl_gen_piece', makeSimplePiece('fixture_excl_gen_piece', 'fixture_excl_gen'));
    registry.mapPieces.set('fixture_excl_mill_piece', makeSimplePiece('fixture_excl_mill_piece', 'fixture_excl_mill'));
    registry.mapAssemblies.set('fixture_excl_asm', {
      id: 'fixture_excl_asm',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      slots: [
        {
          id: 'pick_one',
          at: [0, 0, 0],
          size: [1, 1, 1],
          turn: 0,
          choices: [
            { ref: { kind: 'piece', id: 'fixture_excl_gen_piece' }, weight: 1 },
            { ref: { kind: 'piece', id: 'fixture_excl_mill_piece' }, weight: 1 },
          ],
        },
      ],
      joins: [],
      anchors: {},
      ports: [],
    });
    registry.layouts.set('site_excl_asm', simpleLayout('site_excl_asm', 'fixture_excl_asm'));
    expect(
      checkReachability(registry, new Set(), { sites: new Set(['site_excl_asm']) }).operationalMachines.has(
        'fixture_excl_mill',
      ),
    ).toBe(false);

    // Non-exclusive (separate slots on same wired assembly) DOES power the machine.
    registry.mapAssemblies.set('fixture_both_asm', {
      id: 'fixture_both_asm',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      slots: [
        {
          id: 's_gen',
          at: [0, 0, 0],
          size: [1, 1, 1],
          turn: 0,
          choices: [{ ref: { kind: 'piece', id: 'fixture_excl_gen_piece' }, weight: 1 }],
        },
        {
          id: 's_mill',
          at: [1, 0, 0],
          size: [1, 1, 1],
          turn: 0,
          choices: [{ ref: { kind: 'piece', id: 'fixture_excl_mill_piece' }, weight: 1 }],
        },
      ],
      joins: [],
      anchors: {},
      ports: [],
    });
    registry.layouts.set('site_both_asm', simpleLayout('site_both_asm', 'fixture_both_asm'));
    expect(
      checkReachability(registry, new Set(), { sites: new Set(['site_both_asm']) }).operationalMachines.has(
        'fixture_excl_mill',
      ),
    ).toBe(true);

    // 3. One-roll loot table with cable vs generator fuel cannot simultaneously wire and fuel an unwired dry generator.
    putLoot(registry, {
      id: 'fixture_cable_or_fuel',
      rolls: [1, 1],
      entries: [
        { id: 'c', item: 'power_cable', weight: 1 },
        { id: 'f', item: 'fixture_fuel_flask', weight: 1 },
      ],
    });
    registry.templates.set('fixture_dry_gen_tpl', {
      id: 'fixture_dry_gen_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['G']],
      palette: { G: { furniture: 'fixture_excl_dry_gen' } },
    });
    registry.templates.set('fixture_mill_box_tpl', {
      id: 'fixture_mill_box_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['MB']],
      palette: {
        M: { furniture: 'fixture_excl_mill' },
        B: { furniture: 'fixture_box', loot: 'fixture_cable_or_fuel' },
      },
    });
    registry.layouts.set(
      'site_cable_or_fuel',
      simpleLayout('site_cable_or_fuel', 'fixture_dry_gen_tpl', {
        buildings: [
          { template: 'fixture_dry_gen_tpl', position: [1, 0, 1], rotation: 0 },
          { template: 'fixture_mill_box_tpl', position: [4, 0, 1], rotation: 0 },
        ],
      }),
    );
    expect(
      checkReachability(registry, new Set(), { sites: new Set(['site_cable_or_fuel']) }).operationalMachines.has(
        'fixture_excl_mill',
      ),
    ).toBe(false);
    registry.loot.get('fixture_cable_or_fuel')!.rolls = [2, 2];
    expect(
      checkReachability(registry, new Set(), { sites: new Set(['site_cable_or_fuel']) }).operationalMachines.has(
        'fixture_excl_mill',
      ),
    ).toBe(true);
  });

  it('bounds finite tool disassembly, tool cartridges, generator fuel, craftable cables, and craftable filled vessels', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    setProgression(registry, { practicePerLevel: 10, attributes: undefined });
    for (const id of [
      'fixture_self_part',
      'fixture_self_out',
      'fixture_wire_stock',
      'fixture_fuel_seed',
      'fixture_out_prod',
    ]) {
      putItem(registry, materialItem(id, { stack: 10 }));
    }

    // 1. Two identical self-gated disassembly tools: 2 copies yield 1 part (6m < 10 -> lvl 0); 3 copies yield 2 (12m -> lvl 1).
    putItem(
      registry,
      materialItem('fixture_self_cutter', {
        category: 'tool',
        stack: 5,
        tool: { qualities: { fixtureselfcut: 2 } },
        disassembly: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: { fixtureselfcut: 2 },
          yields: [{ item: 'fixture_self_part', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
        },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_use_self_part', 'fixture_self_out', {
        timeGameMinutes: gameMinutes(6),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_self_part', count: 1 }]],
      }),
    );
    expect(
      checkStartReachability(
        registry,
        minimalStart('self_2', 'city', {
          recipes: ['fixture_use_self_part'],
          kit: pileKit([{ id: 't', item: 'fixture_self_cutter', count: 2 }]),
        }),
        { ...noWorld, recipes: new Set(['fixture_use_self_part']) },
      ).skills.get('crafting') ?? 0,
    ).toBe(0);
    expect(
      checkStartReachability(
        registry,
        minimalStart('self_3', 'city', {
          recipes: ['fixture_use_self_part'],
          kit: pileKit([{ id: 't', item: 'fixture_self_cutter', count: 3 }]),
        }),
        { ...noWorld, recipes: new Set(['fixture_use_self_part']) },
      ).skills.get('crafting'),
    ).toBe(1);

    // 2. Renewable components + finite tool cartridge is NOT infinitely repeatable (1 cell -> 5m lvl 0; 2 cells -> 10m lvl 1).
    putItem(registry, materialItem('fixture_cartridge', { stack: 5, consumable: { capacity: 60 } }));
    putItem(
      registry,
      materialItem('fixture_cartridge_tool', {
        category: 'tool',
        tool: { qualities: { fixturecartq: 1 } },
        consumableSlot: {
          accepts: ['fixture_cartridge'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(600),
        },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cart_train', 'fixture_out_prod', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        qualities: { fixturecartq: 1 },
        components: [],
      }),
    );
    expect(
      checkStartReachability(
        registry,
        minimalStart('cart_1', 'city', {
          recipes: ['fixture_cart_train'],
          kit: pileKit([
            { id: 't', item: 'fixture_cartridge_tool', count: 1 },
            { id: 'c', item: 'fixture_cartridge', count: 1 },
          ]),
        }),
        { ...noWorld, recipes: new Set(['fixture_cart_train']) },
      ).skills.get('crafting') ?? 0,
    ).toBe(0);
    expect(
      checkStartReachability(
        registry,
        minimalStart('cart_2', 'city', {
          recipes: ['fixture_cart_train'],
          kit: pileKit([
            { id: 't', item: 'fixture_cartridge_tool', count: 1 },
            { id: 'c', item: 'fixture_cartridge', count: 2 },
          ]),
        }),
        { ...noWorld, recipes: new Set(['fixture_cart_train']) },
      ).skills.get('crafting'),
    ).toBe(1);

    // 3. Renewable components + finite generator fuel is NOT infinitely repeatable (0.1L = 6m -> 1 run = 5m lvl 0; 0.25L -> lvl 1).
    putPowerDevice(registry, {
      id: 'fixture_fin_gen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 500,
      burnLitresPerGameHour: 1,
      tank: { liquid: 'gasoline', capacityLitres: 5 },
    });
    putPowerDevice(registry, {
      id: 'fixture_small_fin_gen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 200,
      burnLitresPerGameHour: 1,
    });
    putPowerDevice(registry, {
      id: 'fixture_fin_mill_dev',
      kind: 'consumer',
      priority: 1,
      demandWatts: 300,
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_fin_gen',
      power: { device: 'fixture_fin_gen_dev', fuelLitres: 0.1, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_fin_mill',
      workstation: { id: 'fixture_fin_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_fin_mill_dev', fuelLitres: 0, enabled: false, sockets: TWO_SOCKETS },
    });
    registry.templates.set('fixture_fin_pwr_tpl', {
      id: 'fixture_fin_pwr_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_fin_gen' }, M: { furniture: 'fixture_fin_mill' } },
    });
    registry.layouts.set('site_fin_pwr', simpleLayout('site_fin_pwr', 'fixture_fin_pwr_tpl'));
    putRecipe(
      registry,
      plainRecipe('fixture_pwr_train', 'fixture_out_prod', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        workstation: 'fixture_fin_ws',
        components: [],
      }),
    );
    expect(
      checkStartReachability(registry, minimalStart('fin_pwr_1', 'site_fin_pwr', { recipes: ['fixture_pwr_train'] }), {
        sites: new Set(['site_fin_pwr']),
        recipes: new Set(['fixture_pwr_train']),
      }).skills.get('crafting') ?? 0,
    ).toBe(0);
    registry.furniture.get('fixture_fin_gen')!.power!.fuelLitres = 0.25;
    expect(
      checkStartReachability(registry, minimalStart('fin_pwr_2', 'site_fin_pwr', { recipes: ['fixture_pwr_train'] }), {
        sites: new Set(['site_fin_pwr']),
        recipes: new Set(['fixture_pwr_train']),
      }).skills.get('crafting'),
    ).toBe(1);

    // 4. Finite craftable power_cable: 1 wire stock yields at most 1 cable (cannot bridge 3 networks); 2 stocks bridge all 3.
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_small_fin_gen',
      power: { device: 'fixture_small_fin_gen_dev', fuelLitres: 5, enabled: true, sockets: ONE_SOCKET },
    });
    registry.templates.set('fixture_sgen_a_tpl', {
      id: 'fixture_sgen_a_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['G']],
      palette: { G: { furniture: 'fixture_small_fin_gen' } },
    });
    registry.templates.set('fixture_mill_solo_tpl', {
      id: 'fixture_mill_solo_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['M']],
      palette: { M: { furniture: 'fixture_fin_mill' } },
    });
    registry.layouts.set(
      'site_craft_cable',
      simpleLayout('site_craft_cable', 'fixture_sgen_a_tpl', {
        buildings: [
          { template: 'fixture_sgen_a_tpl', position: [1, 0, 1], rotation: 0 },
          { template: 'fixture_sgen_a_tpl', position: [3, 0, 1], rotation: 0 },
          { template: 'fixture_mill_solo_tpl', position: [5, 0, 1], rotation: 0 },
        ],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_make_cable', 'power_cable', {
        components: [[{ item: 'fixture_wire_stock', count: 1 }]],
      }),
    );
    expect(
      checkStartReachability(
        registry,
        minimalStart('cab_1', 'site_craft_cable', {
          recipes: ['fixture_make_cable'],
          kit: pileKit([{ id: 'w', item: 'fixture_wire_stock', count: 1 }]),
        }),
        { sites: new Set(['site_craft_cable']), recipes: new Set(['fixture_make_cable']) },
      ).operationalMachines.has('fixture_fin_mill'),
    ).toBe(false);
    expect(
      checkStartReachability(
        registry,
        minimalStart('cab_2', 'site_craft_cable', {
          recipes: ['fixture_make_cable'],
          kit: pileKit([{ id: 'w', item: 'fixture_wire_stock', count: 2 }]),
        }),
        { sites: new Set(['site_craft_cable']), recipes: new Set(['fixture_make_cable']) },
      ).operationalMachines.has('fixture_fin_mill'),
    ).toBe(true);

    // 5. Finite craftable initially-filled vessel: 1 seed crafts 50_000 uL (= 3m cover: 2m passes, 5m fails); 2 seeds pass 5m.
    putItem(
      registry,
      materialItem('fixture_crafted_flask', {
        vessel: {
          capacityMicrolitres: 50_000,
          accepts: ['gasoline'],
          initialContents: { kind: 'filled', liquid: 'gasoline', volumeMicrolitres: 50_000 },
          pour: { incrementMicrolitres: 50_000, microlitresPerSimSecond: 50_000 },
        },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_craft_flask', 'fixture_crafted_flask', {
        components: [[{ item: 'fixture_fuel_seed', count: 1 }]],
      }),
    );
    registry.furniture.get('fixture_fin_gen')!.power!.fuelLitres = 0;
    putRecipe(
      registry,
      plainRecipe('fixture_mill_short', 'fixture_out_prod', {
        timeGameMinutes: gameMinutes(2),
        workstation: 'fixture_fin_ws',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_mill_long', 'fixture_out_prod', {
        timeGameMinutes: gameMinutes(5),
        workstation: 'fixture_fin_ws',
      }),
    );
    const flaskScope = new Set(['fixture_craft_flask', 'fixture_mill_short', 'fixture_mill_long']);
    const oneSeed = checkStartReachability(
      registry,
      minimalStart('seed_1', 'site_fin_pwr', {
        recipes: [...flaskScope],
        kit: pileKit([{ id: 's', item: 'fixture_fuel_seed', count: 1 }]),
      }),
      { sites: new Set(['site_fin_pwr']), recipes: flaskScope },
    );
    expect(oneSeed.executableRecipes.has('fixture_mill_short')).toBe(true);
    expect(oneSeed.issues).toContainEqual(
      expect.objectContaining({ recipe: 'fixture_mill_long', path: '.workstation' }),
    );
    const twoSeeds = checkStartReachability(
      registry,
      minimalStart('seed_2', 'site_fin_pwr', {
        recipes: [...flaskScope],
        kit: pileKit([{ id: 's', item: 'fixture_fuel_seed', count: 2 }]),
      }),
      { sites: new Set(['site_fin_pwr']), recipes: flaskScope },
    );
    expect(twoSeeds.issues).toEqual([]);
  });

  it('explores competing finite training allocations, deep chains (>4 steps), and wide multi-alternative recipes', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    setProgression(registry, { practicePerLevel: 10, attributes: undefined });
    for (const id of ['fixture_tok', 'fixture_dead', 'fixture_mid', 'fixture_final', 'fixture_wide_out']) {
      putItem(registry, materialItem(id));
    }

    // 1. Competing allocation counterexample: 1 token with 6m dead-end vs 5m intermediate + 5m follow-up MUST reach lvl 1.
    putRecipe(
      registry,
      plainRecipe('fixture_dead_end', 'fixture_dead', {
        timeGameMinutes: gameMinutes(6),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_tok', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_chain_1', 'fixture_mid', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_tok', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_chain_2', 'fixture_final', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_mid', count: 1 }]],
      }),
    );
    const competeScope = new Set(['fixture_dead_end', 'fixture_chain_1', 'fixture_chain_2']);
    expect(
      checkStartReachability(
        registry,
        minimalStart('compete', 'city', {
          recipes: [...competeScope],
          kit: pileKit([{ id: 't', item: 'fixture_tok', count: 1 }]),
        }),
        { ...noWorld, recipes: competeScope },
      ).skills.get('crafting'),
    ).toBe(1);

    // 2. Deep 6-step dependency chain (>4 steps) where only the 6th step awards training practice.
    const deepScope = new Set<string>();
    for (let i = 0; i <= 6; i += 1) {
      putItem(registry, materialItem(`fixture_deep_${i}`));
    }
    for (let i = 1; i <= 6; i += 1) {
      const id = `fixture_deep_step_${i}`;
      deepScope.add(id);
      putRecipe(
        registry,
        plainRecipe(id, `fixture_deep_${i}`, {
          timeGameMinutes: gameMinutes(i === 6 ? 10 : 1),
          skills: i === 6 ? { crafting: 0 } : {},
          components: [[{ item: `fixture_deep_${i - 1}`, count: 1 }]],
        }),
      );
    }
    expect(
      checkStartReachability(
        registry,
        minimalStart('deep', 'city', {
          recipes: [...deepScope],
          kit: pileKit([{ id: 's', item: 'fixture_deep_0', count: 1 }]),
        }),
        { ...noWorld, recipes: deepScope },
      ).skills.get('crafting'),
    ).toBe(1);

    // 3. Wide 2-group x 4-alternative (16 combinations) recipe where only the 4th alternatives exist in kit.
    for (let i = 0; i < 4; i += 1) {
      putItem(registry, materialItem(`fixture_wa_${i}`));
      putItem(registry, materialItem(`fixture_wb_${i}`));
    }
    putRecipe(
      registry,
      plainRecipe('fixture_wide', 'fixture_wide_out', {
        timeGameMinutes: gameMinutes(10),
        skills: { crafting: 0 },
        components: [
          [0, 1, 2, 3].map((i) => ({ item: `fixture_wa_${i}`, count: 1 })),
          [0, 1, 2, 3].map((i) => ({ item: `fixture_wb_${i}`, count: 1 })),
        ],
      }),
    );
    expect(
      checkStartReachability(
        registry,
        minimalStart('wide', 'city', {
          recipes: ['fixture_wide'],
          kit: pileKit([
            { id: 'a3', item: 'fixture_wa_3', count: 1 },
            { id: 'b3', item: 'fixture_wb_3', count: 1 },
          ]),
        }),
        { ...noWorld, recipes: new Set(['fixture_wide']) },
      ).skills.get('crafting'),
    ).toBe(1);
  });

  it('unifies repair diagnostics, preserves exact damaged bins and furniture wear, and validates actor/material wear paths', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    setProgression(registry, { practicePerLevel: 25, attributes: undefined });
    putItem(registry, materialItem('fixture_rep_item'));
    putRecipe(
      registry,
      plainRecipe('fixture_rep_item_rec', 'fixture_rep_item', {
        kind: 'repair',
        repair: { amount: 0.2, perSkill: 0, skill: 'crafting' },
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [],
      }),
    );

    // 1. Missing target and pristine target produce explicit repair diagnostics from checkStartReachability.
    const missingDiag = checkStartReachability(
      registry,
      minimalStart('rep_missing', 'city', { recipes: ['fixture_rep_item_rec'] }),
      { ...noWorld, recipes: new Set(['fixture_rep_item_rec']) },
    );
    expect(missingDiag.issues).toContainEqual(
      expect.objectContaining({ recipe: 'fixture_rep_item_rec', code: 'repair-target-missing', path: '.repair' }),
    );
    const pristineDiag = checkStartReachability(
      registry,
      minimalStart('rep_pristine', 'city', {
        recipes: ['fixture_rep_item_rec'],
        kit: pileKit([{ id: 't', item: 'fixture_rep_item', count: 1, condition: 1 }]),
      }),
      { ...noWorld, recipes: new Set(['fixture_rep_item_rec']) },
    );
    expect(pristineDiag.issues).toContainEqual(
      expect.objectContaining({ recipe: 'fixture_rep_item_rec', code: 'repair-no-damage-path', path: '.repair' }),
    );

    // 2. Exact damaged-item bins [ceiling-0.1, ceiling-0.5] (1 + 3 = 4 repairs = 20m, NOT 2 * 3 = 6 repairs = 30m).
    const ceiling = repairCeiling(registry, registry.recipes.get('fixture_rep_item_rec')!);
    const binsStart = minimalStart('rep_bins', 'city', {
      recipes: ['fixture_rep_item_rec'],
      kit: pileKit([
        { id: 't1', item: 'fixture_rep_item', count: 1, condition: Math.max(0.05, ceiling - 0.1) },
        { id: 't2', item: 'fixture_rep_item', count: 1, condition: Math.max(0.05, ceiling - 0.5) },
      ]),
    });
    const binsAt25 = checkStartReachability(registry, binsStart, {
      ...noWorld,
      recipes: new Set(['fixture_rep_item_rec']),
    });
    expect(binsAt25.issues).toEqual([]);
    expect(binsAt25.skills.get('crafting') ?? 0).toBe(0);
    setProgression(registry, { practicePerLevel: 20, attributes: undefined });
    expect(
      checkStartReachability(registry, binsStart, {
        ...noWorld,
        recipes: new Set(['fixture_rep_item_rec']),
      }).skills.get('crafting'),
    ).toBe(1);

    // 3. Exact authored furniture wear + actor bash strength & recurrence checks.
    setProgression(registry, { practicePerLevel: 10, attributes: undefined });
    const baseFurnMat = registry.furnitureMaterials.values().next().value!;
    const shambler = registry.actors.get('shambler')!;
    const bashClass = registry.meleeClasses.get(shambler.bashStrike!)!;
    const bashKind = bashClass.body!.damageKind;
    registry.furnitureMaterials.set('fixture_armour_mat', {
      ...structuredClone(baseFurnMat),
      id: 'fixture_armour_mat',
      resistance: { ...baseFurnMat.resistance, [bashKind]: 0 },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_armour_wall',
      material: 'fixture_armour_mat',
      breach: { durability: 100, minimumStrength: 50 },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_rep_wall', 'fixture_rep_item', {
        kind: 'repair',
        repair: { entity: 'fixture_armour_wall', amount: 20, perSkill: 0, skill: 'crafting' },
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [],
      }),
    );
    const wallCeiling = repairCeiling(registry, registry.recipes.get('fixture_rep_wall')!);
    const lowWear = Math.min(0.95, 1 - wallCeiling + 0.1);
    const highWear = Math.min(0.95, 1 - wallCeiling + 0.35);
    registry.templates.set('fixture_wear_tpl', {
      id: 'fixture_wear_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['W']],
      palette: { W: { furniture: 'fixture_armour_wall', wear: lowWear } },
    });
    registry.layouts.set('site_wear', simpleLayout('site_wear', 'fixture_wear_tpl'));
    // Authored wear 0.1 past ceiling floor (= 1 repair = 5m < 10 -> lvl 0); wear 0.35 past ceiling floor (= 2 repairs = 10m -> lvl 1).
    expect(
      checkStartReachability(registry, minimalStart('wear_low', 'site_wear', { recipes: ['fixture_rep_wall'] }), {
        sites: new Set(['site_wear']),
        recipes: new Set(['fixture_rep_wall']),
      }).skills.get('crafting') ?? 0,
    ).toBe(0);
    registry.templates.get('fixture_wear_tpl')!.palette.W = { furniture: 'fixture_armour_wall', wear: highWear };
    expect(
      checkStartReachability(registry, minimalStart('wear_hi', 'site_wear', { recipes: ['fixture_rep_wall'] }), {
        sites: new Set(['site_wear']),
        recipes: new Set(['fixture_rep_wall']),
      }).skills.get('crafting'),
    ).toBe(1);

    // Weak actor (impulse 10 < minimumStrength 50) yields repair-no-damage-path; strong non-replenishing actor clears
    // diagnostic without granting infinite practice; strong wave actor grants recurring repair practice.
    registry.templates.get('fixture_wear_tpl')!.palette.W = { furniture: 'fixture_armour_wall' };
    registry.meleeClasses.set('fixture_weak_bash', {
      ...structuredClone(bashClass),
      id: 'fixture_weak_bash',
      body: { damageKind: bashKind, damage: 5, impulse: 10 },
    });
    registry.meleeClasses.set('fixture_strong_bash', {
      ...structuredClone(bashClass),
      id: 'fixture_strong_bash',
      body: { damageKind: bashKind, damage: 20, impulse: 60 },
    });
    registry.actors.set('fixture_weak_actor', {
      ...structuredClone(shambler),
      id: 'fixture_weak_actor',
      bashStrike: 'fixture_weak_bash',
    });
    registry.actors.set('fixture_strong_actor', {
      ...structuredClone(shambler),
      id: 'fixture_strong_actor',
      bashStrike: 'fixture_strong_bash',
    });
    registry.layouts.get('site_wear')!.actors = [{ type: 'fixture_weak_actor', position: [3, 0, 3] }];
    const weakRes = checkStartReachability(
      registry,
      minimalStart('weak_bash', 'site_wear', { recipes: ['fixture_rep_wall'] }),
      { sites: new Set(['site_wear']), recipes: new Set(['fixture_rep_wall']) },
    );
    expect(weakRes.issues).toContainEqual(expect.objectContaining({ code: 'repair-no-damage-path' }));
    expect(weakRes.skills.get('crafting') ?? 0).toBe(0);

    registry.layouts.get('site_wear')!.actors = [{ type: 'fixture_strong_actor', position: [3, 0, 3] }];
    const finiteStrongRes = checkStartReachability(
      registry,
      minimalStart('strong_once', 'site_wear', { recipes: ['fixture_rep_wall'] }),
      { sites: new Set(['site_wear']), recipes: new Set(['fixture_rep_wall']) },
    );
    expect(finiteStrongRes.issues).toEqual([]);
    expect(finiteStrongRes.skills.get('crafting') ?? 0).toBe(0);

    // Lowering the threshold to 5m proves a single strong finite actor earns finite bash-repair practice (lvl 1),
    // yet remains finite (cannot reach lvl 2 at 5m/lvl), whereas wave actors reach lvl 2+ repeatedly.
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    expect(
      checkStartReachability(registry, minimalStart('strong_once_5m', 'site_wear', { recipes: ['fixture_rep_wall'] }), {
        sites: new Set(['site_wear']),
        recipes: new Set(['fixture_rep_wall']),
      }).skills.get('crafting'),
    ).toBe(1);
    setProgression(registry, { practicePerLevel: 10, attributes: undefined });

    const baseComposed = [...baseline.scenarios.values()].find(
      (candidate): candidate is ComposedSiteDef => candidate.kind === 'composedSite',
    )!;
    registry.scenarios.set('site_strong_waves', {
      ...structuredClone(baseComposed),
      id: 'site_strong_waves',
      eventRules: [],
      asks: [{ kind: 'place', id: 'wall', template: 'fixture_wear_tpl', supplies: [], at: [0, 0] }],
      waves: {
        ...structuredClone(baseComposed.waves!),
        roster: [{ actor: 'fixture_strong_actor', cost: 1, unlockGameHours: gameHours(0) }],
      },
    });
    expect(
      checkStartReachability(
        registry,
        minimalStart('strong_wave', 'site_strong_waves', { recipes: ['fixture_rep_wall'] }),
        { sites: new Set(['site_strong_waves']), recipes: new Set(['fixture_rep_wall']) },
      ).skills.get('crafting'),
    ).toBe(1);

    // 4. Impervious wearable ignores actor damage kind -> repair-no-damage-path; removing imperviousTo clears it.
    const actorAttackKinds = (shambler.attack?.moves ?? [])
      .map((m) => registry.meleeClasses.get(m.strike)?.body?.damageKind)
      .filter((k): k is string => k !== undefined);
    const sampleWearSlot = [...baseline.items.values()].find((item) => item.wearable)?.wearable?.slot ?? 'torso';
    putItem(
      registry,
      materialItem('fixture_imperv_coat', {
        category: 'clothing',
        wearable: {
          slot: sampleWearSlot,
          encumbrance: 1,
          wearPerDamage: 0.05,
          imperviousTo: [...new Set(actorAttackKinds)],
        },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_rep_coat', 'fixture_imperv_coat', {
        kind: 'repair',
        repair: { amount: 0.2, perSkill: 0, skill: 'crafting' },
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [],
      }),
    );
    registry.layouts.get('site_wear')!.actors = [{ type: 'shambler', position: [3, 0, 3] }];
    const coatStart = minimalStart('coat_s', 'site_wear', {
      recipes: ['fixture_rep_coat'],
      kit: pileKit([{ id: 'c', item: 'fixture_imperv_coat', count: 1, condition: 1 }]),
    });
    expect(
      checkStartReachability(registry, coatStart, {
        sites: new Set(['site_wear']),
        recipes: new Set(['fixture_rep_coat']),
      }).issues,
    ).toContainEqual(expect.objectContaining({ code: 'repair-no-damage-path' }));
    registry.items.get('fixture_imperv_coat')!.wearable!.imperviousTo = undefined;
    expect(
      checkStartReachability(registry, coatStart, {
        sites: new Set(['site_wear']),
        recipes: new Set(['fixture_rep_coat']),
      }).issues,
    ).toEqual([]);
  });

  it('preserves full competing-consumer priority ordering and finds multi-provider cable pairs past high-socket distractors', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    putPowerDevice(registry, { id: 'fixture_p_10w', kind: 'inexhaustible', priority: 0, outputWatts: 10 });
    putPowerDevice(registry, { id: 'fixture_p_7w', kind: 'consumer', priority: 1, demandWatts: 7 });
    putPowerDevice(registry, { id: 'fixture_p_6w', kind: 'consumer', priority: 1, demandWatts: 6 });
    putPowerDevice(registry, { id: 'fixture_p_4w', kind: 'consumer', priority: 1, demandWatts: 4 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_f_10w',
      power: { device: 'fixture_p_10w', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_f_7w',
      power: { device: 'fixture_p_7w', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_f_6w',
      power: { device: 'fixture_p_6w', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_f_4w_target',
      workstation: { id: 'fixture_p_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_p_4w', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
    });

    // 1. Priority counterexample: 10W supply, 7W existing 'b', 4W target 'z', equal priority.
    // Helper 'c' (6W, sorts AFTER 'b'): admits 'b' (7W), leaves 3W -> 'z' fails!
    // Helper 'a' (6W, sorts BEFORE 'b'): admits 'a' (6W), skips 'b', leaves 4W -> 'z' succeeds!
    // With BOTH 'c' and 'a' present as helpers, grouping MUST keep 'a' and 'c' distinct so 'a' is found!
    const evalNodes = (nodes: readonly StaticPowerNode[]) =>
      evaluatePowerState({
        registry,
        index: buildStaticIndex(registry),
        powerWorld: { nodes, wiredGrids: new Set() },
        craftableEntities: new Set(),
        reachableItems: new Set(['power_cable']),
        filledLiquids: new Set(),
        liquidVolumeMicrolitres: new Map(),
        skills: new Map(),
        canMeetQualities: () => true,
        cableCount: 1,
        directCableCount: 1,
      });
    const baseGridNodes: StaticPowerNode[] = [
      { id: 'b', furniture: 'fixture_f_7w', grid: 'base', storedShare: 0 },
      { id: 'z', furniture: 'fixture_f_4w_target', grid: 'base', storedShare: 0 },
    ];
    const helperC: StaticPowerNode[] = [
      { id: 'c', furniture: 'fixture_f_6w', grid: 'hc', storedShare: 0 },
      { id: 'c_sup', furniture: 'fixture_f_10w', grid: 'hc', storedShare: 0 },
    ];
    const helperA: StaticPowerNode[] = [
      { id: 'a', furniture: 'fixture_f_6w', grid: 'ha', storedShare: 0 },
      { id: 'a_sup', furniture: 'fixture_f_10w', grid: 'ha', storedShare: 0 },
    ];
    expect(evalNodes([...baseGridNodes, ...helperC]).operationalMachines.has('fixture_f_4w_target')).toBe(false);
    expect(evalNodes([...baseGridNodes, ...helperA]).operationalMachines.has('fixture_f_4w_target')).toBe(true);
    expect(evalNodes([...baseGridNodes, ...helperC, ...helperA]).operationalMachines.has('fixture_f_4w_target')).toBe(
      true,
    );

    // 2. Genuinely distinct helper groups exceeding the power subset cap (see
    // `packages/engine/src/core/reachabilityPower.ts`, `MAX_POWER_SUBSETS`): 40 distinct 4-socket distractors
    // (111W..150W provider paired on the same grid with a priority-0 111W..150W competing load -> passes raw
    // peak-supply pruning yet contributes 0W spare) + 2 high-output 1-socket providers (160W). Descending-peak
    // search finds the 320W >= 300W pair immediately; removing the 160W providers exhausts `MAX_POWER_SUBSETS`
    // across 3-helper combinations and reports an explicit unproven target instead of silent unreachability.
    const fourSockets = [...TWO_SOCKETS, ...TWO_SOCKETS];
    putPowerDevice(registry, { id: 'fixture_hi_gen_dev', kind: 'inexhaustible', priority: 0, outputWatts: 160 });
    putPowerDevice(registry, { id: 'fixture_pair_mill_dev', kind: 'consumer', priority: 1, demandWatts: 300 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_hi_prov_gen',
      power: { device: 'fixture_hi_gen_dev', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pair_mill',
      workstation: { id: 'fixture_pair_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_pair_mill_dev', fuelLitres: 0, enabled: false, sockets: fourSockets },
    });
    const distinctDistractors: StaticPowerNode[] = [];
    for (let i = 0; i < 40; i += 1) {
      const watts = 111 + i;
      const devId = `fixture_dist_gen_dev_${i}`;
      const loadDevId = `fixture_dist_load_dev_${i}`;
      const furnId = `fixture_dist_gen_${i}`;
      const loadFurnId = `fixture_dist_load_${i}`;
      putPowerDevice(registry, { id: devId, kind: 'inexhaustible', priority: 0, outputWatts: watts });
      putPowerDevice(registry, { id: loadDevId, kind: 'consumer', priority: 0, demandWatts: watts });
      putFurniture(registry, {
        ...registry.furniture.get('fixture_box')!,
        id: furnId,
        power: { device: devId, fuelLitres: 0, enabled: true, sockets: fourSockets },
      });
      putFurniture(registry, {
        ...registry.furniture.get('fixture_box')!,
        id: loadFurnId,
        power: { device: loadDevId, fuelLitres: 0, enabled: true },
      });
      distinctDistractors.push(
        { id: `d_${i}`, furniture: furnId, grid: `g_dist_${i}`, storedShare: 0 },
        { id: `dl_${i}`, furniture: loadFurnId, grid: `g_dist_${i}`, storedShare: 0 },
      );
    }
    const pairNodes: StaticPowerNode[] = [
      { id: 't_mill', furniture: 'fixture_pair_mill', grid: 'g_mill', storedShare: 0 },
      ...distinctDistractors,
      { id: 'p_1', furniture: 'fixture_hi_prov_gen', grid: 'g_hi_1', storedShare: 0 },
      { id: 'p_2', furniture: 'fixture_hi_prov_gen', grid: 'g_hi_2', storedShare: 0 },
    ];
    const pairEval = evaluatePowerState({
      registry,
      index: buildStaticIndex(registry),
      powerWorld: { nodes: pairNodes, wiredGrids: new Set() },
      craftableEntities: new Set(),
      reachableItems: new Set(['power_cable']),
      filledLiquids: new Set(),
      liquidVolumeMicrolitres: new Map(),
      skills: new Map(),
      canMeetQualities: () => true,
      cableCount: 3,
      directCableCount: 3,
    });
    expect(pairEval.operationalMachines.has('fixture_pair_mill')).toBe(true);
    expect(pairEval.unprovenTargets.has('fixture_pair_mill')).toBe(false);

    const exhaustedEval = evaluatePowerState({
      registry,
      index: buildStaticIndex(registry),
      powerWorld: {
        nodes: [
          { id: 't_mill', furniture: 'fixture_pair_mill', grid: 'g_mill', storedShare: 0 },
          ...distinctDistractors,
        ],
        wiredGrids: new Set(),
      },
      craftableEntities: new Set(),
      reachableItems: new Set(['power_cable']),
      filledLiquids: new Set(),
      liquidVolumeMicrolitres: new Map(),
      skills: new Map(),
      canMeetQualities: () => true,
      cableCount: 3,
      directCableCount: 3,
    });
    expect(exhaustedEval.operationalMachines.has('fixture_pair_mill')).toBe(false);
    expect(exhaustedEval.unprovenTargets.has('fixture_pair_mill')).toBe(true);
  });

  it('bounds solar fast-forward by intra-cycle deficits and heterogeneous per-battery states without phantom precharge', () => {
    const registry = fresh();
    registry.dayCycle = undefined; // Exact 6h per phase: night, dawn, day, dusk.
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    putItem(registry, materialItem('fixture_solar_out'));

    // 1. Intra-cycle solar deficit: 100Wh battery, 10W consumer, solar {night:0, dawn:10, day:19, dusk:10} ->
    // -60Wh night, +54Wh day (-6Wh net/day). Depletes during cycle 8 (~7.74 days), NEVER 16+ days!
    putPowerDevice(registry, {
      id: 'fixture_sol_deficit_dev',
      kind: 'solar',
      priority: 0,
      outputWatts: { night: 0, dawn: 10, day: 19, dusk: 10 },
    });
    putPowerDevice(registry, {
      id: 'fixture_sol_bat_dev',
      kind: 'battery',
      priority: 1,
      capacityWh: 100,
      chargeEfficiency: 1,
      dischargeEfficiency: 1,
    });
    putPowerDevice(registry, {
      id: 'fixture_sol_mill_dev',
      kind: 'consumer',
      priority: 2,
      demandWatts: 10,
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sol_deficit',
      power: { device: 'fixture_sol_deficit_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sol_bat',
      power: { device: 'fixture_sol_bat_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sol_mill',
      workstation: { id: 'fixture_sol_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_sol_mill_dev', fuelLitres: 0, enabled: false },
    });
    const deficitEval = evaluatePowerState({
      registry,
      index: buildStaticIndex(registry),
      powerWorld: {
        nodes: [
          { id: 's', furniture: 'fixture_sol_deficit', grid: 'g', storedShare: 0 },
          { id: 'b', furniture: 'fixture_sol_bat', grid: 'g', storedShare: 1 },
          { id: 'm', furniture: 'fixture_sol_mill', grid: 'g', storedShare: 0 },
        ],
        wiredGrids: new Set(),
      },
      craftableEntities: new Set(),
      reachableItems: new Set(),
      filledLiquids: new Set(),
      liquidVolumeMicrolitres: new Map(),
      skills: new Map(),
      canMeetQualities: () => true,
      cableCount: 0,
      directCableCount: 0,
    });
    const deficitCover = deficitEval.maxCoverGameSecondsByFurniture.get('fixture_sol_mill') ?? 0;
    expect(deficitCover).toBeGreaterThan(7 * 86_400);
    expect(deficitCover).toBeLessThan(8 * 86_400);

    // 2. Heterogeneous multi-battery shift distinguishing per-battery vs total-Wh monotonicity:
    // Solar {night:0, dawn:10, day:25, dusk:10}, mill 10W (no extra idle load).
    // Bat A (priority 1, cap 200Wh, start 0, chargeEff 1, dischargeEff 0.1); Bat B (priority 2, cap 100Wh, start 100, eff 1/1).
    // Starting at night, Cycle 1 goes (0,100) [total 100Wh] -> (90,40) [total 130Wh > 100Wh!], so a total-Wh check
    // wrongly reports Infinity. Exact per-battery simulation (with idle precharge filling Bat A to 200Wh = 20Wh usable)
    // yields finite cover: Day 1 (200,100) -> Night 1 (-2h A, -4h B => 0,60) -> Day 2 (+90 A => 90,60) ->
    // Night 2 (-0.9h A, -5.1h B => 0,9) -> Day 3 (+90 A => 90,9) -> Night 3 (-0.9h A, -0.9h B => dies at 1.8h).
    // Total from dawn/day precharge: 6h dawn + 6h day + 6h dusk + 6h night + 6h dawn + 6h day + 6h dusk + 6h night +
    // 6h dawn + 6h day + 6h dusk + 1.8h night = 67.8h (244,080s), or from day: 61.8h (222,480s).
    putPowerDevice(registry, {
      id: 'fixture_het_sol_dev',
      kind: 'solar',
      priority: 0,
      outputWatts: { night: 0, dawn: 10, day: 25, dusk: 10 },
    });
    putPowerDevice(registry, {
      id: 'fixture_het_idle_dev',
      kind: 'consumer',
      priority: 1,
      demandWatts: 10,
    });
    putPowerDevice(registry, {
      id: 'fixture_het_bat_a_dev',
      kind: 'battery',
      priority: 1,
      capacityWh: 200,
      chargeEfficiency: 1,
      dischargeEfficiency: 0.1,
    });
    putPowerDevice(registry, {
      id: 'fixture_het_bat_b_dev',
      kind: 'battery',
      priority: 2,
      capacityWh: 100,
      chargeEfficiency: 1,
      dischargeEfficiency: 1,
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_het_sol',
      power: { device: 'fixture_het_sol_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_het_idle',
      power: { device: 'fixture_het_idle_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_het_bat_a',
      power: { device: 'fixture_het_bat_a_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_het_bat_b',
      power: { device: 'fixture_het_bat_b_dev', fuelLitres: 0, enabled: true },
    });
    const hetEval = evaluatePowerState({
      registry,
      index: buildStaticIndex(registry),
      powerWorld: {
        nodes: [
          { id: 's', furniture: 'fixture_het_sol', grid: 'g', storedShare: 0 },
          { id: 'ba', furniture: 'fixture_het_bat_a', grid: 'g', storedShare: 0 },
          { id: 'bb', furniture: 'fixture_het_bat_b', grid: 'g', storedShare: 1 },
          { id: 'm', furniture: 'fixture_sol_mill', grid: 'g', storedShare: 0 },
        ],
        wiredGrids: new Set(),
      },
      craftableEntities: new Set(),
      reachableItems: new Set(),
      filledLiquids: new Set(),
      liquidVolumeMicrolitres: new Map(),
      skills: new Map(),
      canMeetQualities: () => true,
      cableCount: 0,
      directCableCount: 0,
    });
    const hetCover = hetEval.maxCoverGameSecondsByFurniture.get('fixture_sol_mill') ?? 0;
    expect(Number.isFinite(hetCover)).toBe(true);
    expect(hetCover).toBeGreaterThan(240_000);
    expect(hetCover).toBeLessThan(246_000);

    // 3a. Runtime restartBlocked parity: 5W day solar + 10W enabled idle consumer + 100Wh empty battery + 10W mill.
    // Because the 10W idle consumer becomes restartBlocked when shed and stays blocked until storageFull (100Wh),
    // the battery accumulates across days up to just below 100Wh; starting the unblocked 10W mill there runs ~12h
    // (6h day at -5W = 30Wh + 6h dusk + 1h night at -10W = 70Wh -> 43,200s), matching runtime PowerNetwork.
    putPowerDevice(registry, {
      id: 'fixture_weak_sol_dev',
      kind: 'solar',
      priority: 0,
      outputWatts: { night: 0, dawn: 0, day: 5, dusk: 0 },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_weak_sol',
      power: { device: 'fixture_weak_sol_dev', fuelLitres: 0, enabled: true },
    });
    const weakIdleEval = evaluatePowerState({
      registry,
      index: buildStaticIndex(registry),
      powerWorld: {
        nodes: [
          { id: 's', furniture: 'fixture_weak_sol', grid: 'g', storedShare: 0 },
          { id: 'i', furniture: 'fixture_het_idle', grid: 'g', storedShare: 0 },
          { id: 'b', furniture: 'fixture_sol_bat', grid: 'g', storedShare: 0 },
          { id: 'm', furniture: 'fixture_sol_mill', grid: 'g', storedShare: 0 },
        ],
        wiredGrids: new Set(),
      },
      craftableEntities: new Set(),
      reachableItems: new Set(),
      filledLiquids: new Set(),
      liquidVolumeMicrolitres: new Map(),
      skills: new Map(),
      canMeetQualities: () => true,
      cableCount: 0,
      directCableCount: 0,
    });
    const weakIdleCover = weakIdleEval.maxCoverGameSecondsByFurniture.get('fixture_sol_mill') ?? 0;
    expect(weakIdleCover).toBeGreaterThan(43_000);
    expect(weakIdleCover).toBeLessThanOrEqual(43_201);

    // 3b. No phantom precharge when idle consumer is NOT restartBlocked during day:
    // 5W day solar + 4W enabled idle consumer + 100Wh empty battery + 10W mill. During day the 4W idle runs (+1W -> +6Wh);
    // at dusk/night the 4W idle drains the 6Wh back to 0Wh every cycle (never accumulating to 100Wh).
    // Starting the 10W mill at end of day (6Wh) lasts only 6Wh / 14W = 0.428h (1,543s) at dusk or 6Wh / 9W = 0.667h (2,400s) in day!
    putPowerDevice(registry, {
      id: 'fixture_small_idle_dev',
      kind: 'consumer',
      priority: 1,
      demandWatts: 4,
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_small_idle',
      power: { device: 'fixture_small_idle_dev', fuelLitres: 0, enabled: true },
    });
    const resetIdleEval = evaluatePowerState({
      registry,
      index: buildStaticIndex(registry),
      powerWorld: {
        nodes: [
          { id: 's', furniture: 'fixture_weak_sol', grid: 'g', storedShare: 0 },
          { id: 'i', furniture: 'fixture_small_idle', grid: 'g', storedShare: 0 },
          { id: 'b', furniture: 'fixture_sol_bat', grid: 'g', storedShare: 0 },
          { id: 'm', furniture: 'fixture_sol_mill', grid: 'g', storedShare: 0 },
        ],
        wiredGrids: new Set(),
      },
      craftableEntities: new Set(),
      reachableItems: new Set(),
      filledLiquids: new Set(),
      liquidVolumeMicrolitres: new Map(),
      skills: new Map(),
      canMeetQualities: () => true,
      cableCount: 0,
      directCableCount: 0,
    });
    const resetIdleCover = resetIdleEval.maxCoverGameSecondsByFurniture.get('fixture_sol_mill') ?? 0;
    expect(resetIdleCover).toBeGreaterThan(0);
    expect(resetIdleCover).toBeLessThan(3000);

    // 4. Solar cycle cap exhaustion reports unprovenTargets rather than silently returning truncated elapsed time:
    // Bat A (10Wh) hits ceiling every day (disabling ceiling-free drain skip) while Bat B (1000Wh) drains 3Wh/day
    // across enough cycles to exceed `packages/engine/src/core/reachabilityPower.ts`, `MAX_SOLAR_CYCLES`.
    putPowerDevice(registry, {
      id: 'fixture_cap_sol_dev',
      kind: 'solar',
      priority: 0,
      outputWatts: { night: 0, dawn: 10, day: 19.5, dusk: 10 },
    });
    putPowerDevice(registry, {
      id: 'fixture_cap_bat_a_dev',
      kind: 'battery',
      priority: 1,
      capacityWh: 10,
      chargeEfficiency: 1,
      dischargeEfficiency: 1,
    });
    putPowerDevice(registry, {
      id: 'fixture_cap_bat_b_dev',
      kind: 'battery',
      priority: 2,
      capacityWh: 1000,
      chargeEfficiency: 1,
      dischargeEfficiency: 1,
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cap_sol',
      power: { device: 'fixture_cap_sol_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cap_bat_a',
      power: { device: 'fixture_cap_bat_a_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cap_bat_b',
      power: { device: 'fixture_cap_bat_b_dev', fuelLitres: 0, enabled: true },
    });
    const solarCapEval = evaluatePowerState({
      registry,
      index: buildStaticIndex(registry),
      powerWorld: {
        nodes: [
          { id: 's', furniture: 'fixture_cap_sol', grid: 'g', storedShare: 0 },
          { id: 'ba', furniture: 'fixture_cap_bat_a', grid: 'g', storedShare: 1 },
          { id: 'bb', furniture: 'fixture_cap_bat_b', grid: 'g', storedShare: 1 },
          { id: 'm', furniture: 'fixture_sol_mill', grid: 'g', storedShare: 0 },
        ],
        wiredGrids: new Set(),
      },
      craftableEntities: new Set(),
      reachableItems: new Set(),
      filledLiquids: new Set(),
      liquidVolumeMicrolitres: new Map(),
      skills: new Map(),
      canMeetQualities: () => true,
      cableCount: 0,
      directCableCount: 0,
    });
    expect(solarCapEval.unprovenTargets.has('fixture_sol_mill')).toBe(true);
  });

  it('prevents embedded liquid recovery from double-counting across salvage, disassembly, and closure waves', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    putItem(registry, materialItem('fixture_emb_rag'));
    putItem(registry, materialItem('fixture_emb_out'));
    putItem(registry, materialItem('fixture_emb_seed'));
    putItem(
      registry,
      materialItem('fixture_emb_tool', { category: 'tool', tool: { qualities: { fixtureembdrain: 1 } } }),
    );
    putItem(
      registry,
      materialItem('fixture_emb_jug', {
        vessel: {
          capacityMicrolitres: 1_000_000,
          accepts: ['gasoline'],
          initialContents: { kind: 'empty' },
          pour: { incrementMicrolitres: 50_000, microlitresPerSimSecond: 50_000 },
        },
      }),
    );
    // Single donor with 100_000 uL gasoline (6m max at 1L/h): salvage recovers 50_000 uL (3m), disassembly 80_000 uL (4.8m).
    // Even after crafting fixture_emb_tool triggers a second closure wave, max fuel MUST be 80_000 uL (4.8m), NOT 130_000 uL!
    putItem(
      registry,
      materialItem('fixture_emb_donor', {
        salvage: [{ item: 'fixture_emb_rag', count: 1 }],
        salvageTimeGameMinutes: gameMinutes(1),
        salvageLiquidRecovery: { skill: 'crafting', fractions: [0.5, 1], rounding: 'floor' },
        disassembly: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: { fixtureembdrain: 1 },
          yields: [{ item: 'fixture_emb_rag', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
          liquidRecovery: { fractions: [0.8, 1], rounding: 'floor' },
        },
      }),
    );
    putPowerDevice(registry, {
      id: 'fixture_emb_gen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 500,
      burnLitresPerGameHour: 1,
      tank: { liquid: 'gasoline', capacityLitres: 5 },
    });
    putPowerDevice(registry, {
      id: 'fixture_emb_mill_dev',
      kind: 'consumer',
      priority: 1,
      demandWatts: 300,
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_emb_gen',
      power: { device: 'fixture_emb_gen_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_emb_mill',
      workstation: { id: 'fixture_emb_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_emb_mill_dev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_craft_emb_tool', 'fixture_emb_tool', {
        components: [[{ item: 'fixture_emb_seed', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_emb_job_4m', 'fixture_emb_out', {
        timeGameMinutes: gameMinutes(4),
        workstation: 'fixture_emb_ws',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_emb_job_6m', 'fixture_emb_out', {
        timeGameMinutes: gameMinutes(6),
        workstation: 'fixture_emb_ws',
      }),
    );
    registry.templates.set('fixture_emb_tpl', {
      id: 'fixture_emb_tpl',
      lootContext: fixtureLootContext(),
      size: [3, 1, 1],
      layers: [['GMB']],
      palette: {
        G: { furniture: 'fixture_emb_gen' },
        M: { furniture: 'fixture_emb_mill' },
        B: {
          furniture: 'fixture_box',
          items: [
            {
              item: 'fixture_emb_donor',
              count: 1,
              craftedLiquids: [{ liquid: 'gasoline', volumeMicrolitres: 100_000 }],
            },
          ],
        },
      },
    });
    registry.layouts.set('site_emb', simpleLayout('site_emb', 'fixture_emb_tpl'));
    const scope = new Set(['fixture_craft_emb_tool', 'fixture_emb_job_4m', 'fixture_emb_job_6m']);
    const result = checkStartReachability(
      registry,
      minimalStart('emb_start', 'site_emb', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'j', item: 'fixture_emb_jug', count: 1 },
          { id: 's', item: 'fixture_emb_seed', count: 1 },
        ]),
      }),
      { sites: new Set(['site_emb']), recipes: scope },
    );
    expect(result.executableRecipes.has('fixture_emb_job_4m')).toBe(true);
    expect(result.issues).toContainEqual(
      expect.objectContaining({ recipe: 'fixture_emb_job_6m', path: '.workstation' }),
    );
  });

  it('requires concrete accessible operations for vacant vehicle mounts, empty fuel vessels, multi-quality donors, and housing parts', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();

    // (a) Vacant vehicle mount missing service quality vs tool present.
    const {
      car: vacCar,
      wheelItem: vacWheelItem,
      bareFit: vacBareFit,
      vehBase: vacVehBase,
    } = fixtureLightVehicleKit(registry, 'fixture_vac_mount');
    const { drive: _vacNoDrive, ...vacCleanFit } = vacBareFit;
    registry.items.set('fixture_vac_frame', {
      ...vacWheelItem,
      id: 'fixture_vac_frame',
      vehicle: { ...vacVehBase, mount: undefined, capabilities: ['light'], group: undefined },
    });
    registry.items.set('fixture_vac_part', {
      ...vacWheelItem,
      id: 'fixture_vac_part',
      vehicle: { ...vacVehBase, mount: 'fixture_vac_mount', capabilities: ['light'], group: undefined },
    });
    putItem(registry, materialItem('fixture_vac_tool', { category: 'tool', tool: { qualities: { fixturevacq: 1 } } }));
    putVehicleBlueprint(registry, {
      ...vacCar,
      id: 'fixture_vac_bp',
      fittings: [
        {
          ...vacCleanFit,
          id: 'frame',
          part: 'fixture_vac_frame',
          supportedBy: [],
        },
        {
          ...vacCleanFit,
          id: 'vac_slot',
          part: 'fixture_vac_part',
          supportedBy: [],
          service: { mount: 'fixture_vac_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturevacq: 1 } },
        },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);

    // (b) Empty pourable vessel with compatible dry generator but NO reachable gasoline vs filled gasoline source.
    putPowerDevice(registry, {
      id: 'fixture_sink_gen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 500,
      burnLitresPerGameHour: 1,
      tank: { liquid: 'gasoline', capacityLitres: 5 },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sink_gen',
      power: { device: 'fixture_sink_gen_dev', fuelLitres: 0, enabled: true },
    });
    putItem(
      registry,
      materialItem('fixture_empty_gas_can', {
        vessel: {
          capacityMicrolitres: 500_000,
          accepts: ['gasoline'],
          initialContents: { kind: 'empty' },
          pour: { incrementMicrolitres: 50_000, microlitresPerSimSecond: 50_000 },
        },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_full_gas_can', {
        vessel: {
          capacityMicrolitres: 500_000,
          accepts: ['gasoline'],
          initialContents: { kind: 'filled', liquid: 'gasoline', volumeMicrolitres: 500_000 },
          pour: { incrementMicrolitres: 50_000, microlitresPerSimSecond: 50_000 },
        },
      }),
    );

    // (c) Tool matching 1 quality of a 2-quality disassembly whose 2nd quality is missing vs present.
    putItem(registry, materialItem('fixture_two_q_out'));
    putItem(
      registry,
      materialItem('fixture_two_q_donor', {
        disassembly: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: { fixtureqone: 1, fixtureqtwo: 1 },
          yields: [{ item: 'fixture_two_q_out', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
        },
      }),
    );
    putItem(registry, materialItem('fixture_tool_one', { category: 'tool', tool: { qualities: { fixtureqone: 1 } } }));
    putItem(registry, materialItem('fixture_tool_two', { category: 'tool', tool: { qualities: { fixtureqtwo: 1 } } }));

    // (d) Furniture housing part whose slot service quality & skill are missing vs met.
    putItem(registry, materialItem('fixture_house_part'));
    putItem(
      registry,
      materialItem('fixture_house_tool', { category: 'tool', tool: { qualities: { fixturehouseq: 1 } } }),
    );
    registry.partBlueprints.set('fixture_house_bp', {
      id: 'fixture_house_bp',
      slots: [
        {
          id: 'core',
          name: 'Core',
          accepts: ['fixture_house_part'],
          service: { timeGameMinutes: gameMinutes(1), qualities: { fixturehouseq: 1 }, skills: { mechanics: 1 } },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_house_host',
      takeApart: { parts: 'fixture_house_bp' },
    });

    registry.templates.set('fixture_r29_tpl', {
      id: 'fixture_r29_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GH']],
      palette: { G: { furniture: 'fixture_sink_gen' }, H: { furniture: 'fixture_house_host' } },
    });
    putValidLayout(
      registry,
      simpleLayout('site_r29', 'fixture_r29_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_vac_bp',
            placementKey: 'v_vac',
            position: [12, 0.5, 12],
            facing: 'n',
            removed: ['vac_slot'],
          },
        ],
      }),
    );

    // Negative controls: all 4 items are flagged as orphan sources when their operational prerequisites are missing.
    const negStart = minimalStart('r29_neg', 'site_r29', {
      kit: pileKit([
        { id: 'vp', item: 'fixture_vac_part', count: 1 },
        { id: 'gc', item: 'fixture_empty_gas_can', count: 1 },
        { id: 'dn', item: 'fixture_two_q_donor', count: 1 },
        { id: 't1', item: 'fixture_tool_one', count: 1 },
        { id: 'hp', item: 'fixture_house_part', count: 1 },
      ]),
    });
    const negLints = checkSourceSinkLints(
      registry,
      checkStartReachability(registry, negStart, { sites: new Set(['site_r29']) }),
    ).map(({ path }) => path);
    expect(negLints).toContain('items:fixture_vac_part');
    expect(negLints).toContain('items:fixture_empty_gas_can');
    expect(negLints).toContain('items:fixture_tool_one');
    expect(negLints).toContain('items:fixture_house_part');

    // Positive controls: satisfying each prerequisite clears its corresponding lint!
    const mechSkillId = [...registry.skills.values()].find((s) => s.capability === 'mechanics')!.id;
    const posStart = minimalStart('r29_pos', 'site_r29', {
      skills: { [mechSkillId]: 1 },
      kit: pileKit([
        { id: 'vp', item: 'fixture_vac_part', count: 1 },
        { id: 'vt', item: 'fixture_vac_tool', count: 1 },
        { id: 'gc', item: 'fixture_empty_gas_can', count: 1 },
        { id: 'fg', item: 'fixture_full_gas_can', count: 1 },
        { id: 'dn', item: 'fixture_two_q_donor', count: 1 },
        { id: 't1', item: 'fixture_tool_one', count: 1 },
        { id: 't2', item: 'fixture_tool_two', count: 1 },
        { id: 'hp', item: 'fixture_house_part', count: 1 },
        { id: 'ht', item: 'fixture_house_tool', count: 1 },
      ]),
    });
    const posLints = checkSourceSinkLints(
      registry,
      checkStartReachability(registry, posStart, { sites: new Set(['site_r29']) }),
    ).map(({ path }) => path);
    expect(posLints).not.toContain('items:fixture_vac_part');
    expect(posLints).not.toContain('items:fixture_empty_gas_can');
    expect(posLints).not.toContain('items:fixture_tool_one');
    expect(posLints).not.toContain('items:fixture_house_part');
  });

  it('handles mixed fixed/alternative grids, blocker-displacing helpers, and global target ordering across supply drops', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    const baseStyleId = baseline.mapStyles.keys().next().value!;
    const makePiece = (id: string, furn: string) => ({
      id,
      lootContext: fixtureLootContext(),
      size: [1, 1, 1] as [number, number, number],
      style: baseStyleId,
      layers: [['P']],
      palette: { P: { furniture: furn } },
      ownership: { layers: [['S']] },
      anchors: {},
      ports: [],
    });

    // Mixed fixed machine + optional generator/chair alternative on the same wired grid must terminate without
    // stack overflow and power the machine on the generator branch.
    putPowerDevice(registry, { id: 'fixture_r31_gen_dev', kind: 'inexhaustible', priority: 0, outputWatts: 500 });
    putPowerDevice(registry, { id: 'fixture_r31_mill_dev', kind: 'consumer', priority: 1, demandWatts: 300 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r31_gen',
      power: { device: 'fixture_r31_gen_dev', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r31_mill',
      workstation: { id: 'fixture_r31_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_r31_mill_dev', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
    });
    registry.mapPieces.set('fixture_r31_mill_p', makePiece('fixture_r31_mill_p', 'fixture_r31_mill'));
    registry.mapPieces.set('fixture_r31_gen_p', makePiece('fixture_r31_gen_p', 'fixture_r31_gen'));
    registry.mapPieces.set('fixture_r31_chair_p', makePiece('fixture_r31_chair_p', 'fixture_box'));
    registry.mapAssemblies.set('fixture_r31_asm', {
      id: 'fixture_r31_asm',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      slots: [
        {
          id: 'fixed_machine',
          at: [0, 0, 0],
          size: [1, 1, 1],
          turn: 0,
          choices: [{ ref: { kind: 'piece', id: 'fixture_r31_mill_p' }, weight: 1 }],
        },
        {
          id: 'opt_gen',
          at: [1, 0, 0],
          size: [1, 1, 1],
          turn: 0,
          choices: [
            { ref: { kind: 'piece', id: 'fixture_r31_gen_p' }, weight: 1 },
            { ref: { kind: 'piece', id: 'fixture_r31_chair_p' }, weight: 1 },
          ],
        },
      ],
      joins: [],
      anchors: {},
      ports: [],
    });
    registry.layouts.set('site_r31', simpleLayout('site_r31', 'fixture_r31_asm'));
    expect(
      checkReachability(registry, new Set(), { sites: new Set(['site_r31']) }).operationalMachines.has(
        'fixture_r31_mill',
      ),
    ).toBe(true);

    // Pure competing-consumer helper (no provider, 1 socket) displaces an earlier 7W blocker so a 4W target fits
    // on a 10W base grid (6W admitted, 7W skipped, 4W admitted).
    putPowerDevice(registry, { id: 'fixture_r39_10w_dev', kind: 'inexhaustible', priority: 0, outputWatts: 10 });
    putPowerDevice(registry, { id: 'fixture_r39_7w_dev', kind: 'consumer', priority: 1, demandWatts: 7 });
    putPowerDevice(registry, { id: 'fixture_r39_6w_dev', kind: 'consumer', priority: 1, demandWatts: 6 });
    putPowerDevice(registry, { id: 'fixture_r39_4w_dev', kind: 'consumer', priority: 1, demandWatts: 4 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r39_10w',
      power: { device: 'fixture_r39_10w_dev', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r39_7w',
      power: { device: 'fixture_r39_7w_dev', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r39_6w',
      power: { device: 'fixture_r39_6w_dev', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r39_4w_target',
      workstation: { id: 'fixture_r39_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_r39_4w_dev', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
    });
    const r39Nodes: StaticPowerNode[] = [
      { id: 'sup', furniture: 'fixture_r39_10w', grid: 'base', storedShare: 0 },
      { id: 'b', furniture: 'fixture_r39_7w', grid: 'base', storedShare: 0 },
      { id: 'z', furniture: 'fixture_r39_4w_target', grid: 'base', storedShare: 0 },
      { id: 'a', furniture: 'fixture_r39_6w', grid: 'helper_pure_consumer', storedShare: 0 },
    ];
    expect(
      evaluatePowerState({
        registry,
        index: buildStaticIndex(registry),
        powerWorld: { nodes: r39Nodes, wiredGrids: new Set() },
        craftableEntities: new Set(),
        reachableItems: new Set(['power_cable']),
        filledLiquids: new Set(),
        liquidVolumeMicrolitres: new Map(),
        skills: new Map(),
        canMeetQualities: () => true,
        cableCount: 0,
        directCableCount: 0,
      }).operationalMachines.has('fixture_r39_4w_target'),
    ).toBe(false);
    expect(
      evaluatePowerState({
        registry,
        index: buildStaticIndex(registry),
        powerWorld: { nodes: r39Nodes, wiredGrids: new Set() },
        craftableEntities: new Set(),
        reachableItems: new Set(['power_cable']),
        filledLiquids: new Set(),
        liquidVolumeMicrolitres: new Map(),
        skills: new Map(),
        canMeetQualities: () => true,
        cableCount: 1,
        directCableCount: 1,
      }).operationalMachines.has('fixture_r39_4w_target'),
    ).toBe(true);

    // Target-order reversal across a 16W -> 8W supply transition. Listing standalone target 'd' BEFORE 'b' must
    // NOT deduplicate 'b' away: on helper grid (a, c, e = 4W each; 8W inext + 8W finite gen), 'd' sheds when supply
    // drops to 8W (a,c admitted), whereas 'b' stays powered forever (a,b admitted).
    putPowerDevice(registry, { id: 'fixture_r310_8w_inf_dev', kind: 'inexhaustible', priority: 0, outputWatts: 8 });
    putPowerDevice(registry, {
      id: 'fixture_r310_8w_gen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 8,
      burnLitresPerGameHour: 1,
      tank: { liquid: 'gasoline', capacityLitres: 5 },
    });
    putPowerDevice(registry, { id: 'fixture_r310_4w_load_dev', kind: 'consumer', priority: 1, demandWatts: 4 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r310_8w_inf',
      power: { device: 'fixture_r310_8w_inf_dev', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r310_8w_gen',
      power: { device: 'fixture_r310_8w_gen_dev', fuelLitres: 0.25, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r310_4w_load',
      power: { device: 'fixture_r310_4w_load_dev', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    const r310Eval = evaluatePowerState({
      registry,
      index: buildStaticIndex(registry),
      powerWorld: {
        nodes: [
          { id: 'd', furniture: 'fixture_r39_4w_target', grid: undefined, storedShare: 0 },
          { id: 'b', furniture: 'fixture_r39_4w_target', grid: undefined, storedShare: 0 },
          { id: 'h_inf', furniture: 'fixture_r310_8w_inf', grid: 'helper', storedShare: 0 },
          { id: 'h_gen', furniture: 'fixture_r310_8w_gen', grid: 'helper', storedShare: 0 },
          { id: 'a', furniture: 'fixture_r310_4w_load', grid: 'helper', storedShare: 0 },
          { id: 'c', furniture: 'fixture_r310_4w_load', grid: 'helper', storedShare: 0 },
          { id: 'e', furniture: 'fixture_r310_4w_load', grid: 'helper', storedShare: 0 },
        ],
        wiredGrids: new Set(),
      },
      craftableEntities: new Set(),
      reachableItems: new Set(['power_cable']),
      filledLiquids: new Set(),
      liquidVolumeMicrolitres: new Map(),
      skills: new Map(),
      canMeetQualities: () => true,
      cableCount: 1,
      directCableCount: 1,
    });
    expect(r310Eval.maxCoverGameSecondsByFurniture.get('fixture_r39_4w_target')).toBe(Number.POSITIVE_INFINITY);
  });

  it('couples multi-fuel rolls, fuel-vs-component rolls, exclusive actor drops, and shared generator/charger budgets', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    setProgression(registry, { practicePerLevel: 10, attributes: undefined });
    const baseStyleId = baseline.mapStyles.keys().next().value!;

    // Single loot roll gives either gasoline OR diesel. Two 200W dry generators (one gas, one diesel) + 300W
    // machine must NOT both run from the single exclusive roll; 2 independent rolls succeed.
    putItem(
      registry,
      materialItem('fixture_r32_gas_can', {
        vessel: {
          capacityMicrolitres: 1_000_000,
          accepts: ['gasoline'],
          initialContents: { kind: 'filled', liquid: 'gasoline', volumeMicrolitres: 1_000_000 },
          pour: { incrementMicrolitres: 50_000, microlitresPerSimSecond: 50_000 },
        },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_r32_dsl_can', {
        vessel: {
          capacityMicrolitres: 1_000_000,
          accepts: ['diesel'],
          initialContents: { kind: 'filled', liquid: 'diesel', volumeMicrolitres: 1_000_000 },
          pour: { incrementMicrolitres: 50_000, microlitresPerSimSecond: 50_000 },
        },
      }),
    );
    registry.itemEconomy.set('fixture_r32_gas_can', { id: 'fixture_r32_gas_can', ...fixtureEconomy(), notLoot: false });
    registry.itemEconomy.set('fixture_r32_dsl_can', { id: 'fixture_r32_dsl_can', ...fixtureEconomy(), notLoot: false });
    putPowerDevice(registry, {
      id: 'fixture_r32_gas_gen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 200,
      burnLitresPerGameHour: 1,
      tank: { liquid: 'gasoline', capacityLitres: 5 },
    });
    putPowerDevice(registry, {
      id: 'fixture_r32_dsl_gen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 200,
      burnLitresPerGameHour: 1,
      tank: { liquid: 'diesel', capacityLitres: 5 },
    });
    putPowerDevice(registry, { id: 'fixture_r32_300w_dev', kind: 'consumer', priority: 1, demandWatts: 300 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r32_gas_gen',
      power: { device: 'fixture_r32_gas_gen_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r32_dsl_gen',
      power: { device: 'fixture_r32_dsl_gen_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r32_300w_mill',
      workstation: { id: 'fixture_r32_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_r32_300w_dev', fuelLitres: 0, enabled: false },
    });
    putLoot(registry, {
      id: 'fixture_r32_dual_fuel_roll',
      rolls: [1, 1],
      entries: [
        { id: 'g', item: 'fixture_r32_gas_can', weight: 1 },
        { id: 'd', item: 'fixture_r32_dsl_can', weight: 1 },
      ],
    });
    registry.templates.set('fixture_r32_fuel_tpl', {
      id: 'fixture_r32_fuel_tpl',
      lootContext: fixtureLootContext(),
      size: [4, 1, 1],
      layers: [['GDMB']],
      palette: {
        G: { furniture: 'fixture_r32_gas_gen' },
        D: { furniture: 'fixture_r32_dsl_gen' },
        M: { furniture: 'fixture_r32_300w_mill' },
        B: { furniture: 'fixture_box', loot: 'fixture_r32_dual_fuel_roll' },
      },
    });
    registry.layouts.set('site_r32_fuel', simpleLayout('site_r32_fuel', 'fixture_r32_fuel_tpl'));
    expect(
      checkReachability(registry, new Set(), { sites: new Set(['site_r32_fuel']) }).operationalMachines.has(
        'fixture_r32_300w_mill',
      ),
    ).toBe(false);
    registry.loot.get('fixture_r32_dual_fuel_roll')!.rolls = [2, 2];
    expect(
      checkReachability(registry, new Set(), { sites: new Set(['site_r32_fuel']) }).operationalMachines.has(
        'fixture_r32_300w_mill',
      ),
    ).toBe(true);

    // Single roll gives either generator fuel OR training component; finite training must NOT claim both.
    putItem(registry, materialItem('fixture_r32_comp'));
    putItem(registry, materialItem('fixture_r32_out'));
    registry.itemEconomy.set('fixture_r32_comp', { id: 'fixture_r32_comp', ...fixtureEconomy(), notLoot: false });
    putPowerDevice(registry, { id: 'fixture_r32_150w_dev', kind: 'consumer', priority: 1, demandWatts: 150 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r32_150w_mill',
      workstation: { id: 'fixture_r32_150_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_r32_150w_dev', fuelLitres: 0, enabled: false },
    });
    putLoot(registry, {
      id: 'fixture_r32_fuel_or_comp',
      rolls: [1, 1],
      entries: [
        { id: 'f', item: 'fixture_r32_gas_can', weight: 1 },
        { id: 'c', item: 'fixture_r32_comp', weight: 1 },
      ],
    });
    putRecipe(
      registry,
      plainRecipe('fixture_r32_train_rec', 'fixture_r32_out', {
        timeGameMinutes: gameMinutes(10),
        skills: { crafting: 0 },
        workstation: 'fixture_r32_150_ws',
        components: [[{ item: 'fixture_r32_comp', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_r32_fc_tpl', {
      id: 'fixture_r32_fc_tpl',
      lootContext: fixtureLootContext(),
      size: [3, 1, 1],
      layers: [['GMB']],
      palette: {
        G: { furniture: 'fixture_r32_gas_gen' },
        M: { furniture: 'fixture_r32_150w_mill' },
        B: { furniture: 'fixture_box', loot: 'fixture_r32_fuel_or_comp' },
      },
    });
    registry.layouts.set('site_r32_fc', simpleLayout('site_r32_fc', 'fixture_r32_fc_tpl'));
    const fcScope = new Set(['fixture_r32_train_rec']);
    expect(
      checkStartReachability(registry, minimalStart('fc_1', 'site_r32_fc', { recipes: [...fcScope] }), {
        sites: new Set(['site_r32_fc']),
        recipes: fcScope,
      }).skills.get('crafting') ?? 0,
    ).toBe(0);
    registry.loot.get('fixture_r32_fuel_or_comp')!.rolls = [2, 2];
    expect(
      checkStartReachability(registry, minimalStart('fc_2', 'site_r32_fc', { recipes: [...fcScope] }), {
        sites: new Set(['site_r32_fc']),
        recipes: fcScope,
      }).skills.get('crafting'),
    ).toBe(1);

    // Mutually exclusive assembly variants spawning different actors preserve choice provenance into actor drops.
    putItem(registry, materialItem('fixture_r32_drop_a'));
    putItem(registry, materialItem('fixture_r32_drop_b'));
    putItem(registry, materialItem('fixture_r32_drop_ab'));
    registry.itemEconomy.set('fixture_r32_drop_a', { id: 'fixture_r32_drop_a', ...fixtureEconomy(), notLoot: false });
    registry.itemEconomy.set('fixture_r32_drop_b', { id: 'fixture_r32_drop_b', ...fixtureEconomy(), notLoot: false });
    putLoot(registry, {
      id: 'fixture_r32_loot_a',
      rolls: [1, 1],
      entries: [{ id: 'a', item: 'fixture_r32_drop_a', weight: 1 }],
    });
    putLoot(registry, {
      id: 'fixture_r32_loot_b',
      rolls: [1, 1],
      entries: [{ id: 'b', item: 'fixture_r32_drop_b', weight: 1 }],
    });
    const baseShambler = registry.actors.get('shambler')!;
    registry.actors.set('fixture_r32_actor_a', {
      ...structuredClone(baseShambler),
      id: 'fixture_r32_actor_a',
      loot: 'fixture_r32_loot_a',
    });
    registry.actors.set('fixture_r32_actor_b', {
      ...structuredClone(baseShambler),
      id: 'fixture_r32_actor_b',
      loot: 'fixture_r32_loot_b',
    });
    putRecipe(
      registry,
      plainRecipe('fixture_r32_both_drops', 'fixture_r32_drop_ab', {
        timeGameMinutes: gameMinutes(10),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_r32_drop_a', count: 1 }], [{ item: 'fixture_r32_drop_b', count: 1 }]],
      }),
    );
    registry.mapPieces.set('fixture_r32_pa', {
      id: 'fixture_r32_pa',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      style: baseStyleId,
      layers: [['A']],
      palette: { A: { spawn: 'fixture_r32_actor_a', chance: 1 } },
      ownership: { layers: [['A']] },
      anchors: {},
      ports: [],
    });
    registry.mapPieces.set('fixture_r32_pb', {
      id: 'fixture_r32_pb',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      style: baseStyleId,
      layers: [['B']],
      palette: { B: { spawn: 'fixture_r32_actor_b', chance: 1 } },
      ownership: { layers: [['A']] },
      anchors: {},
      ports: [],
    });
    registry.mapAssemblies.set('fixture_r32_actor_asm', {
      id: 'fixture_r32_actor_asm',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      slots: [
        {
          id: 'pick_actor',
          at: [0, 0, 0],
          size: [1, 1, 1],
          turn: 0,
          choices: [
            { ref: { kind: 'piece', id: 'fixture_r32_pa' }, weight: 1 },
            { ref: { kind: 'piece', id: 'fixture_r32_pb' }, weight: 1 },
          ],
        },
      ],
      joins: [],
      anchors: {},
      ports: [],
    });
    registry.layouts.set('site_r32_actors', simpleLayout('site_r32_actors', 'fixture_r32_actor_asm'));
    const dropScope = new Set(['fixture_r32_both_drops']);
    expect(
      checkStartReachability(registry, minimalStart('actor_excl', 'site_r32_actors', { recipes: [...dropScope] }), {
        sites: new Set(['site_r32_actors']),
        recipes: dropScope,
      }).skills.get('crafting') ?? 0,
    ).toBe(0);
    // Positive control: placing both pieces in separate slots makes both actor drops jointly reachable.
    registry.mapAssemblies.set('fixture_r32_actor_both', {
      id: 'fixture_r32_actor_both',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      slots: [
        {
          id: 'pick_a',
          at: [0, 0, 0],
          size: [1, 1, 1],
          turn: 0,
          choices: [{ ref: { kind: 'piece', id: 'fixture_r32_pa' }, weight: 1 }],
        },
        {
          id: 'pick_b',
          at: [1, 0, 0],
          size: [1, 1, 1],
          turn: 0,
          choices: [{ ref: { kind: 'piece', id: 'fixture_r32_pb' }, weight: 1 }],
        },
      ],
      joins: [],
      anchors: {},
      ports: [],
    });
    registry.layouts.set('site_r32_actors_both', simpleLayout('site_r32_actors_both', 'fixture_r32_actor_both'));
    expect(
      checkStartReachability(
        registry,
        minimalStart('actor_both', 'site_r32_actors_both', { recipes: [...dropScope] }),
        { sites: new Set(['site_r32_actors_both']), recipes: dropScope },
      ).skills.get('crafting'),
    ).toBe(1);

    // Two distinct machine furniture types sharing one 6-minute generator (0.1 L at 1 L/h = 6m), each with a
    // 5-minute recipe (threshold 10m): CANNOT spend 5m on each machine from one 6m generator! At 0.17 L (10.2m) it succeeds.
    putPowerDevice(registry, { id: 'fixture_r33_m2_dev', kind: 'consumer', priority: 1, demandWatts: 150 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r33_shared_gen',
      power: { device: 'fixture_r32_gas_gen_dev', fuelLitres: 0.1, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r33_mill_b',
      workstation: { id: 'fixture_r33_ws_b', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_r33_m2_dev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_r33_rec_a', 'fixture_r32_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        workstation: 'fixture_r32_150_ws',
        components: [],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_r33_rec_b', 'fixture_r32_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        workstation: 'fixture_r33_ws_b',
        components: [],
      }),
    );
    registry.templates.set('fixture_r33_tpl', {
      id: 'fixture_r33_tpl',
      lootContext: fixtureLootContext(),
      size: [3, 1, 1],
      layers: [['GAB']],
      palette: {
        G: { furniture: 'fixture_r33_shared_gen' },
        A: { furniture: 'fixture_r32_150w_mill' },
        B: { furniture: 'fixture_r33_mill_b' },
      },
    });
    registry.layouts.set('site_r33', simpleLayout('site_r33', 'fixture_r33_tpl'));
    const r33Scope = new Set(['fixture_r33_rec_a', 'fixture_r33_rec_b']);
    expect(
      checkStartReachability(registry, minimalStart('shared_6m', 'site_r33', { recipes: [...r33Scope] }), {
        sites: new Set(['site_r33']),
        recipes: r33Scope,
      }).skills.get('crafting') ?? 0,
    ).toBe(0);
    registry.furniture.get('fixture_r33_shared_gen')!.power!.fuelLitres = 0.18;
    expect(
      checkStartReachability(registry, minimalStart('shared_10m', 'site_r33', { recipes: [...r33Scope] }), {
        sites: new Set(['site_r33']),
        recipes: r33Scope,
      }).skills.get('crafting'),
    ).toBe(1);

    // Charger + machine sharing one 6-minute generator cannot double-spend the same 6m fuel for both charging
    // an empty cell (50 units @ 1.08e9 uJ/charge at 150W eff 1 = 360s = 6m) AND running a 5m machine craft (threshold 10m).
    putItem(
      registry,
      materialItem('fixture_r33_cell', {
        consumable: { capacity: 50, rechargeable: { microjoulesPerCharge: 1_080_000_000 } },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_r33_driver', {
        category: 'tool',
        tool: { qualities: { fixturer33q: 1 } },
        consumableSlot: {
          accepts: ['fixture_r33_cell'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(600),
        },
      }),
    );
    putPowerDevice(registry, { id: 'fixture_r33_chg_dev', kind: 'consumer', priority: 1, demandWatts: 150 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r33_charger',
      container: { pockets: [{ grid: [2, 2], handlingSimSeconds: simSeconds(1) }], accepts: ['fixture_r33_cell'] },
      charger: { pocket: 0, efficiency: 1 },
      power: { device: 'fixture_r33_chg_dev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_r33_tool_rec', 'fixture_r32_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        qualities: { fixturer33q: 1 },
        components: [],
      }),
    );
    registry.furniture.get('fixture_r33_shared_gen')!.power!.fuelLitres = 0.1; // 6 minutes total
    registry.templates.set('fixture_r33_chg_tpl', {
      id: 'fixture_r33_chg_tpl',
      lootContext: fixtureLootContext(),
      size: [4, 1, 1],
      layers: [['GACB']],
      palette: {
        G: { furniture: 'fixture_r33_shared_gen' },
        A: { furniture: 'fixture_r32_150w_mill' },
        C: { furniture: 'fixture_r33_charger' },
        B: { furniture: 'fixture_box', items: [{ item: 'fixture_r33_cell', count: 1, charge: 0 }] },
      },
    });
    registry.layouts.set('site_r33_chg', simpleLayout('site_r33_chg', 'fixture_r33_chg_tpl'));
    const r33ChgScope = new Set(['fixture_r33_rec_a', 'fixture_r33_tool_rec']);
    const chgStart = minimalStart('shared_chg', 'site_r33_chg', {
      recipes: [...r33ChgScope],
      kit: pileKit([{ id: 'drv', item: 'fixture_r33_driver', count: 1 }]),
    });
    expect(
      checkStartReachability(registry, chgStart, {
        sites: new Set(['site_r33_chg']),
        recipes: r33ChgScope,
      }).skills.get('crafting') ?? 0,
    ).toBe(0);
    registry.furniture.get('fixture_r33_shared_gen')!.power!.fuelLitres = 0.2; // 12 minutes covers 6m charge + 5m mill
    expect(
      checkStartReachability(registry, chgStart, {
        sites: new Set(['site_r33_chg']),
        recipes: r33ChgScope,
      }).skills.get('crafting'),
    ).toBe(1);
  });

  it('bounds competing craftable cable and vessel producers constructively and tracks recovered multiplicity', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    putItem(registry, materialItem('fixture_r34_wire', { stack: 10 }));
    putItem(registry, materialItem('fixture_r34_seed', { stack: 10 }));
    putItem(registry, materialItem('fixture_r34_out'));
    putItem(
      registry,
      materialItem('fixture_r34_gas_jug_a', {
        vessel: {
          capacityMicrolitres: 100_000,
          accepts: ['gasoline'],
          initialContents: { kind: 'filled', liquid: 'gasoline', volumeMicrolitres: 100_000 },
          pour: { incrementMicrolitres: 50_000, microlitresPerSimSecond: 50_000 },
        },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_r34_gas_jug_b', {
        vessel: {
          capacityMicrolitres: 100_000,
          accepts: ['gasoline'],
          initialContents: { kind: 'filled', liquid: 'gasoline', volumeMicrolitres: 100_000 },
          pour: { incrementMicrolitres: 50_000, microlitresPerSimSecond: 50_000 },
        },
      }),
    );

    // Two competing wire -> power_cable recipes sharing 1 wire MUST produce at most 1 cable (2-cable grid fails);
    // providing 2 wires succeeds.
    putRecipe(
      registry,
      plainRecipe('fixture_r34_cable_a', 'power_cable', { components: [[{ item: 'fixture_r34_wire', count: 1 }]] }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_r34_cable_b', 'power_cable', { components: [[{ item: 'fixture_r34_wire', count: 1 }]] }),
    );
    putPowerDevice(registry, { id: 'fixture_r34_gen_dev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_r34_mill_dev', kind: 'consumer', priority: 1, demandWatts: 350 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r34_gen',
      power: { device: 'fixture_r34_gen_dev', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r34_mill',
      workstation: { id: 'fixture_r34_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_r34_mill_dev', fuelLitres: 0, enabled: false, sockets: TWO_SOCKETS },
    });
    registry.templates.set('fixture_r34_g1', {
      id: 'fixture_r34_g1',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['G']],
      palette: { G: { furniture: 'fixture_r34_gen' } },
    });
    registry.templates.set('fixture_r34_m', {
      id: 'fixture_r34_m',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['M']],
      palette: { M: { furniture: 'fixture_r34_mill' } },
    });
    registry.layouts.set('site_r34_cables', {
      ...simpleLayout('site_r34_cables', 'fixture_r34_m'),
      buildings: [
        { template: 'fixture_r34_m', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_r34_g1', position: [3, 0, 1], rotation: 0 },
        { template: 'fixture_r34_g1', position: [5, 0, 1], rotation: 0 },
      ],
    });
    const cabScope = new Set(['fixture_r34_cable_a', 'fixture_r34_cable_b']);
    expect(
      checkStartReachability(
        registry,
        minimalStart('wire_1', 'site_r34_cables', {
          recipes: [...cabScope],
          kit: pileKit([{ id: 'w', item: 'fixture_r34_wire', count: 1 }]),
        }),
        { sites: new Set(['site_r34_cables']), recipes: cabScope },
      ).operationalMachines.has('fixture_r34_mill'),
    ).toBe(false);
    expect(
      checkStartReachability(
        registry,
        minimalStart('wire_2', 'site_r34_cables', {
          recipes: [...cabScope],
          kit: pileKit([{ id: 'w', item: 'fixture_r34_wire', count: 2 }]),
        }),
        { sites: new Set(['site_r34_cables']), recipes: cabScope },
      ).operationalMachines.has('fixture_r34_mill'),
    ).toBe(true);

    // Two competing seed -> filled-vessel recipes sharing 1 seed (0.1 L = 6m at 1 L/h) cannot fund an 8m craft!
    putRecipe(
      registry,
      plainRecipe('fixture_r34_jug_a', 'fixture_r34_gas_jug_a', {
        components: [[{ item: 'fixture_r34_seed', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_r34_jug_b', 'fixture_r34_gas_jug_b', {
        components: [[{ item: 'fixture_r34_seed', count: 1 }]],
      }),
    );
    putPowerDevice(registry, {
      id: 'fixture_r34_drygen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 500,
      burnLitresPerGameHour: 1,
      tank: { liquid: 'gasoline', capacityLitres: 5 },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r34_drygen',
      power: { device: 'fixture_r34_drygen_dev', fuelLitres: 0, enabled: true },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_r34_job_8m', 'fixture_r34_out', {
        timeGameMinutes: gameMinutes(8),
        workstation: 'fixture_r34_ws',
      }),
    );
    registry.templates.set('fixture_r34_fuel_tpl', {
      id: 'fixture_r34_fuel_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_r34_drygen' }, M: { furniture: 'fixture_r34_mill' } },
    });
    registry.layouts.set('site_r34_fuel', simpleLayout('site_r34_fuel', 'fixture_r34_fuel_tpl'));
    const fuelScope = new Set(['fixture_r34_jug_a', 'fixture_r34_jug_b', 'fixture_r34_job_8m']);
    expect(
      checkStartReachability(
        registry,
        minimalStart('seed_1', 'site_r34_fuel', {
          recipes: [...fuelScope],
          kit: pileKit([{ id: 's', item: 'fixture_r34_seed', count: 1 }]),
        }),
        { sites: new Set(['site_r34_fuel']), recipes: fuelScope },
      ).executableRecipes.has('fixture_r34_job_8m'),
    ).toBe(false);
    expect(
      checkStartReachability(
        registry,
        minimalStart('seed_2', 'site_r34_fuel', {
          recipes: [...fuelScope],
          kit: pileKit([{ id: 's', item: 'fixture_r34_seed', count: 2 }]),
        }),
        { sites: new Set(['site_r34_fuel']), recipes: fuelScope },
      ).executableRecipes.has('fixture_r34_job_8m'),
    ).toBe(true);

    // Non-craftable tool recovered from two distinct donors supports self-disassembly (2 copies); non-craftable
    // cable recovered from salvage powers a 1-cable grid.
    putItem(registry, materialItem('fixture_r34_tool_scrap'));
    putItem(
      registry,
      materialItem('fixture_r34_recov_tool', {
        category: 'tool',
        tool: { qualities: { fixturer34selfq: 1 } },
        disassembly: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: { fixturer34selfq: 1 },
          yields: [{ item: 'fixture_r34_tool_scrap', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
        },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_r34_donor_a', {
        salvage: [{ item: 'fixture_r34_recov_tool', count: 1 }],
        salvageTimeGameMinutes: gameMinutes(1),
      }),
    );
    putItem(
      registry,
      materialItem('fixture_r34_donor_b', {
        salvage: [{ item: 'fixture_r34_recov_tool', count: 1 }],
        salvageTimeGameMinutes: gameMinutes(1),
      }),
    );
    putItem(
      registry,
      materialItem('fixture_r34_cable_donor', {
        salvage: [{ item: 'power_cable', count: 1 }],
        salvageTimeGameMinutes: gameMinutes(1),
      }),
    );
    expect(
      checkStartReachability(
        registry,
        minimalStart('recov_1', 'city', { kit: pileKit([{ id: 'da', item: 'fixture_r34_donor_a', count: 1 }]) }),
        noWorld,
      ).toolReachable.has('fixture_r34_tool_scrap'),
    ).toBe(false);
    expect(
      checkStartReachability(
        registry,
        minimalStart('recov_2', 'city', {
          kit: pileKit([
            { id: 'da', item: 'fixture_r34_donor_a', count: 1 },
            { id: 'db', item: 'fixture_r34_donor_b', count: 1 },
          ]),
        }),
        noWorld,
      ).toolReachable.has('fixture_r34_tool_scrap'),
    ).toBe(true);

    putPowerDevice(registry, { id: 'fixture_r34_150w_dev', kind: 'consumer', priority: 1, demandWatts: 150 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r34_150_mill',
      workstation: { id: 'fixture_r34_150_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_r34_150w_dev', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
    });
    registry.templates.set('fixture_r34_m150', {
      id: 'fixture_r34_m150',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['M']],
      palette: { M: { furniture: 'fixture_r34_150_mill' } },
    });
    registry.layouts.set('site_r34_1cab', {
      ...simpleLayout('site_r34_1cab', 'fixture_r34_m150'),
      buildings: [
        { template: 'fixture_r34_m150', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_r34_g1', position: [3, 0, 1], rotation: 0 },
      ],
    });
    expect(
      checkStartReachability(
        registry,
        minimalStart('recov_cab', 'site_r34_1cab', {
          kit: pileKit([{ id: 'cd', item: 'fixture_r34_cable_donor', count: 1 }]),
        }),
        { sites: new Set(['site_r34_1cab']) },
      ).operationalMachines.has('fixture_r34_150_mill'),
    ).toBe(true);
  });

  it('tracks fuelled-tool identity, per-cell bins, cross-unlock witnesses, partial exhaustion, and firearm deduplication', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    setProgression(registry, { practicePerLevel: 10, attributes: undefined });
    putItem(registry, materialItem('fixture_r35_out'));

    // One fuelled tool providing TWO required qualities draws charge ONCE (50 units for 5m at 600/h), not twice.
    putItem(registry, materialItem('fixture_r35_cell', { consumable: { capacity: 100 } }));
    putItem(
      registry,
      materialItem('fixture_r35_combo_tool', {
        category: 'tool',
        tool: { qualities: { fixturer35qa: 1, fixturer35qb: 1 } },
        consumableSlot: {
          accepts: ['fixture_r35_cell'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(600),
        },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_r35_dual_q', 'fixture_r35_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        qualities: { fixturer35qa: 1, fixturer35qb: 1 },
        components: [],
      }),
    );
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    const comboScope = new Set(['fixture_r35_dual_q']);
    registry.templates.set('fixture_r35_single_50', {
      id: 'fixture_r35_single_50',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box', items: [{ item: 'fixture_r35_cell', count: 1, charge: 0.5 }] } },
    });
    registry.layouts.set('site_r35_single', simpleLayout('site_r35_single', 'fixture_r35_single_50'));
    expect(
      checkStartReachability(
        registry,
        minimalStart('combo_1', 'site_r35_single', {
          recipes: [...comboScope],
          kit: pileKit([{ id: 't', item: 'fixture_r35_combo_tool', count: 1 }]),
        }),
        { sites: new Set(['site_r35_single']), recipes: comboScope },
      ).skills.get('crafting'),
    ).toBe(1);

    // Individual cell bins [60, 40] vs [50, 50] on the SAME cell item type for a 50-drain craft (2 runs = 10m):
    // [60, 40] permits only 1 run (residual 10 and 40 < 50 -> lvl 0), whereas [50, 50] permits 2 runs (-> lvl 1).
    setProgression(registry, { practicePerLevel: 10, attributes: undefined });
    registry.templates.set('fixture_r35_bins_60_40', {
      id: 'fixture_r35_bins_60_40',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: {
        B: {
          furniture: 'fixture_box',
          items: [
            { item: 'fixture_r35_cell', count: 1, charge: 0.6 },
            { item: 'fixture_r35_cell', count: 1, charge: 0.4 },
          ],
        },
      },
    });
    registry.templates.set('fixture_r35_bins_50_50', {
      id: 'fixture_r35_bins_50_50',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: {
        B: {
          furniture: 'fixture_box',
          items: [
            { item: 'fixture_r35_cell', count: 1, charge: 0.5 },
            { item: 'fixture_r35_cell', count: 1, charge: 0.5 },
          ],
        },
      },
    });
    registry.layouts.set('site_r35_60_40', simpleLayout('site_r35_60_40', 'fixture_r35_bins_60_40'));
    registry.layouts.set('site_r35_50_50', simpleLayout('site_r35_50_50', 'fixture_r35_bins_50_50'));
    expect(
      checkStartReachability(
        registry,
        minimalStart('bins_60_40', 'site_r35_60_40', {
          recipes: [...comboScope],
          kit: pileKit([{ id: 't', item: 'fixture_r35_combo_tool', count: 1 }]),
        }),
        { sites: new Set(['site_r35_60_40']), recipes: comboScope },
      ).skills.get('crafting') ?? 0,
    ).toBe(0);
    expect(
      checkStartReachability(
        registry,
        minimalStart('bins_50_50', 'site_r35_50_50', {
          recipes: [...comboScope],
          kit: pileKit([{ id: 't', item: 'fixture_r35_combo_tool', count: 1 }]),
        }),
        { sites: new Set(['site_r35_50_50']), recipes: comboScope },
      ).skills.get('crafting'),
    ).toBe(1);

    // Cross-unlock frontier preservation: 1 token, 11m terminal lvl-0 craft vs 10m intermediate-producing lvl-0
    // craft (threshold 10m), plus a lvl-1 unlocked recipe using the intermediate (10m) to reach lvl 2.
    putItem(registry, materialItem('fixture_r36_tok'));
    putItem(registry, materialItem('fixture_r36_inter'));
    putItem(registry, materialItem('fixture_r36_l2_out'));
    putRecipe(
      registry,
      plainRecipe('fixture_r36_term', 'fixture_r35_out', {
        timeGameMinutes: gameMinutes(11),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_r36_tok', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_r36_bridge', 'fixture_r36_inter', {
        timeGameMinutes: gameMinutes(10),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_r36_tok', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_r36_lvl1', 'fixture_r36_l2_out', {
        timeGameMinutes: gameMinutes(20),
        skillUnlock: { skill: 'crafting', level: 1 },
        skills: { crafting: 1 },
        components: [[{ item: 'fixture_r36_inter', count: 1 }]],
      }),
    );
    const r36Scope = new Set(['fixture_r36_term', 'fixture_r36_bridge', 'fixture_r36_lvl1']);
    const r36Res = checkStartReachability(
      registry,
      minimalStart('cross_unlock', 'city', {
        recipes: ['fixture_r36_term', 'fixture_r36_bridge'],
        kit: pileKit([{ id: 'tok', item: 'fixture_r36_tok', count: 1 }]),
      }),
      { ...noWorld, recipes: r36Scope },
    );
    expect(r36Res.skills.get('crafting')).toBe(2);
    expect(r36Res.executableRecipes.has('fixture_r36_lvl1')).toBe(true);

    // Partial-progress exhaustion still reports unproven-skill-search when one role advances while another
    // role in the same component exhausts `packages/engine/src/core/reachabilitySkills.ts`, `MAX_SKILL_SEARCH_STATES`
    // without reaching its goal.
    putItem(registry, materialItem('fixture_exh_shared', { stack: 20 }));
    const exhRecipes = new Set<string>();
    putRecipe(
      registry,
      plainRecipe('fixture_exh_craft_win', 'fixture_r35_out', {
        timeGameMinutes: gameMinutes(10),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_exh_shared', count: 1 }]],
      }),
    );
    exhRecipes.add('fixture_exh_craft_win');
    putRecipe(
      registry,
      plainRecipe('fixture_exh_craft_l1', 'fixture_r35_out', {
        timeGameMinutes: gameMinutes(1),
        skills: { crafting: 1 },
        components: [[{ item: 'fixture_r36_tok', count: 1 }]],
      }),
    );
    exhRecipes.add('fixture_exh_craft_l1');
    putRecipe(
      registry,
      plainRecipe('fixture_exh_mech_goal', 'fixture_r35_out', {
        timeGameMinutes: gameMinutes(1),
        skills: { mechanics: 1 },
        components: [],
      }),
    );
    exhRecipes.add('fixture_exh_mech_goal');
    // 14 distinct 1m mechanics recipes each spending 1 fixture_exh_shared into a distinct intermediate, with 9 total
    // tokens: optimistic filter sees 9m < 10m? Give 11 tokens (optimistic 11m >= 10m), but make each recipe require
    // an exclusive pair of 2 tokens (so 11 tokens can only run 5 crafts = 5m < 10m, yet >4096 distinct subsets exist).
    const exhKit: { id: string; item: string; count: number }[] = [{ id: 's', item: 'fixture_exh_shared', count: 11 }];
    for (let i = 0; i < 14; i += 1) {
      const tokId = `fixture_exh_tok_${i}`;
      const outId = `fixture_exh_out_${i}`;
      const recId = `fixture_exh_m_${i}`;
      putItem(registry, materialItem(tokId, { stack: 10 }));
      putItem(registry, materialItem(outId, { stack: 10 }));
      exhKit.push({ id: `k_${i}`, item: tokId, count: 1 });
      putRecipe(
        registry,
        plainRecipe(recId, outId, {
          timeGameMinutes: gameMinutes(1),
          skills: { mechanics: 0 },
          components: [[{ item: 'fixture_exh_shared', count: 2 }], [{ item: tokId, count: 1 }]],
        }),
      );
      exhRecipes.add(recId);
    }
    const exhRes = checkStartReachability(
      registry,
      minimalStart('exh_partial', 'city', { recipes: [...exhRecipes], kit: pileKit(exhKit) }),
      { ...noWorld, recipes: exhRecipes },
    );
    expect(exhRes.skills.get('crafting')).toBe(1);
    expect(exhRes.unproven).toContainEqual(expect.objectContaining({ code: 'unproven-skill-search' }));

    // Two compatible gun types + 1 cartridge (5-pt shot, 10-pt threshold) MUST NOT double-award to 10 points,
    // and zero-valued repeatable activity MUST NOT raise tier.
    const firearmsSkill = [...registry.skills.values()].find((s) => s.capability === 'firearmsCombat')!;
    const meleeSkill = [...registry.skills.values()].find((s) => s.capability === 'meleeCombat')!;
    registry.skills.set(firearmsSkill.id, {
      ...structuredClone(firearmsSkill),
      training: {
        ...structuredClone(firearmsSkill.training!),
        activities: {
          ...structuredClone(firearmsSkill.training!.activities),
          readying: { practicePerSimSecond: simRate(0), tier: 2 },
          handling: { practice: 0, tier: 2 },
          attachment: { practice: 0, tier: 2 },
          shot: { practice: 5, tier: 3 },
          hit: { practice: 0, tier: 4 },
        },
      },
    });
    registry.skills.set(meleeSkill.id, {
      ...structuredClone(meleeSkill),
      training: {
        ...structuredClone(meleeSkill.training!),
        activities: {
          ...structuredClone(meleeSkill.training!.activities),
          hit: { practice: 0, tier: 3 },
          block: { practice: 0, tier: 4 },
        },
      },
    });
    const baseGun = registry.items.get('revolver_357')!;
    registry.items.set('fixture_r37_gun_b', { ...structuredClone(baseGun), id: 'fixture_r37_gun_b' });
    const twoGunsOneRound = checkStartReachability(
      registry,
      minimalStart('two_guns_1r', 'city', {
        kit: pileKit([
          { id: 'g1', item: 'revolver_357', count: 1 },
          { id: 'g2', item: 'fixture_r37_gun_b', count: 1 },
          { id: 'a1', item: 'cartridge_357_h_magnum', count: 1 },
        ]),
      }),
      noWorld,
    );
    expect(twoGunsOneRound.skills.get('firearmsCombat') ?? 0).toBe(0);
    expect(twoGunsOneRound.skills.get('meleeCombat') ?? 0).toBe(0);

    const twoGunsTwoRounds = checkStartReachability(
      registry,
      minimalStart('two_guns_2r', 'city', {
        kit: pileKit([
          { id: 'g1', item: 'revolver_357', count: 1 },
          { id: 'g2', item: 'fixture_r37_gun_b', count: 1 },
          { id: 'a2', item: 'cartridge_357_h_magnum', count: 2 },
        ]),
      }),
      noWorld,
    );
    expect(twoGunsTwoRounds.skills.get('firearmsCombat')).toBe(1);
  });

  it('models finite attachment wear training, consumed repair targets, multi-copy/compound donors, and burn-time units', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });

    // Pristine wearable attachment + compatible gun + exact finite ammo wears the attachment below its repair
    // ceiling and awards finite repair practice (-> lvl 1).
    const baseSup = registry.items.get('real_suppressor')!;
    const wearPerShot =
      baseSup.firearmAttachmentEffects?.kind === 'suppressor' ? baseSup.firearmAttachmentEffects.wearPerShot : 0;
    expect(wearPerShot).toBeGreaterThan(0);
    const supRepair = plainRecipe('fixture_r38_rep_sup', 'real_suppressor', {
      kind: 'repair',
      repair: { amount: 0.2, perSkill: 0, skill: 'crafting' },
      timeGameMinutes: gameMinutes(5),
      skills: { crafting: 0 },
      components: [],
    });
    putRecipe(registry, supRepair);
    const supCeiling = repairCeiling(registry, supRepair);
    const shotsNeeded = Math.floor(Math.max(0, 1 - supCeiling) / wearPerShot) + 1;
    const supIndex = buildStaticIndex(registry);
    const rifleId = supIndex.firearmsAcceptingAttachment.get('real_suppressor')![0]!;
    const rifleCalibre = supIndex.firearmCalibre.get(rifleId)!;
    const magId = supIndex.magazinesByCalibre.get(rifleCalibre)?.[0];
    const ammoId = supIndex.ammoByCalibre.get(rifleCalibre)![0]!;
    const supScope = new Set(['fixture_r38_rep_sup']);
    expect(
      checkStartReachability(
        registry,
        minimalStart('sup_wear_train', 'city', {
          recipes: [...supScope],
          kit: pileKit([
            { id: 'g', item: rifleId, count: 1 },
            ...(magId ? [{ id: 'm', item: magId, count: 1 }] : []),
            { id: 's', item: 'real_suppressor', count: 1, condition: 1 },
            { id: 'a', item: ammoId, count: shotsNeeded },
          ]),
        }),
        { ...noWorld, recipes: supScope },
      ).skills.get('crafting'),
    ).toBe(1);
    // Negative control: one fewer round cannot cross the repair ceiling -> stays lvl 0.
    expect(
      checkStartReachability(
        registry,
        minimalStart('sup_wear_short', 'city', {
          recipes: [...supScope],
          kit: pileKit([
            { id: 'g', item: rifleId, count: 1 },
            ...(magId ? [{ id: 'm', item: magId, count: 1 }] : []),
            { id: 's', item: 'real_suppressor', count: 1, condition: 1 },
            { id: 'a', item: ammoId, count: Math.max(1, shotsNeeded - 1) },
          ]),
        }),
        { ...noWorld, recipes: supScope },
      ).skills.get('crafting') ?? 0,
    ).toBe(0);

    // Consuming the sole repair target (both finite-damaged AND recurring-wear) removes its repair opportunity.
    setProgression(registry, { practicePerLevel: 10, attributes: undefined });
    putItem(registry, materialItem('fixture_r38_part'));
    putItem(registry, materialItem('fixture_r38_out'));
    putItem(
      registry,
      materialItem('fixture_r38_req_tool', { category: 'tool', tool: { qualities: { fixturer38q: 1 } } }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_r38_spend_part', 'fixture_r38_req_tool', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_r38_part', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_r38_rep_part', 'fixture_r38_part', {
        kind: 'repair',
        repair: { amount: 0.2, perSkill: 0, skill: 'crafting' },
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        qualities: { fixturer38q: 1 },
        components: [],
      }),
    );
    const partScope = new Set(['fixture_r38_spend_part', 'fixture_r38_rep_part']);
    const partCeiling = repairCeiling(registry, registry.recipes.get('fixture_r38_rep_part')!);
    expect(
      checkStartReachability(
        registry,
        minimalStart('consumed_target', 'city', {
          recipes: [...partScope],
          kit: pileKit([{ id: 'p', item: 'fixture_r38_part', count: 1, condition: Math.max(0.1, partCeiling - 0.15) }]),
        }),
        { ...noWorld, recipes: partScope },
      ).skills.get('crafting') ?? 0,
    ).toBe(0);
    // Recurring-wear repair also requires the target to remain present in stock: spending the sole suppressor to craft
    // the tool required by its own repair MUST NOT unlock recurring repair practice even with replenishing ammo!
    putRecipe(
      registry,
      plainRecipe('fixture_r38_spend_sup', 'fixture_r38_req_tool', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'real_suppressor', count: 1 }]],
      }),
    );
    registry.recipes.get('fixture_r38_rep_sup')!.qualities = { fixturer38q: 1 };
    putRecipe(
      registry,
      plainRecipe('fixture_r38_free_ammo', ammoId, {
        timeGameMinutes: gameMinutes(1),
        skills: {},
        components: [],
      }),
    );
    const recSupScope = new Set(['fixture_r38_spend_sup', 'fixture_r38_rep_sup', 'fixture_r38_free_ammo']);
    expect(
      checkStartReachability(
        registry,
        minimalStart('consumed_rec_sup', 'city', {
          recipes: [...recSupScope],
          kit: pileKit([
            { id: 'g', item: rifleId, count: 1 },
            ...(magId ? [{ id: 'm', item: magId, count: 1 }] : []),
            { id: 's', item: 'real_suppressor', count: 1, condition: 1 },
          ]),
        }),
        { ...noWorld, recipes: recSupScope },
      ).skills.get('crafting') ?? 0,
    ).toBe(0);

    // Non-stackable fixed donor with count: 2 contributes 2x liquid; compound donor holding BOTH diesel and
    // gasoline (in canonical ascending liquid-id order) recovers both atomically in one disassembly, funding
    // both operational admission and finite dual-fuel skill training while respecting donor consumption.
    putItem(registry, materialItem('fixture_r312_rag'));
    putItem(registry, materialItem('fixture_r312_out'));
    putItem(
      registry,
      materialItem('fixture_r312_gas_jug', {
        vessel: {
          capacityMicrolitres: 1_000_000,
          accepts: ['gasoline'],
          initialContents: { kind: 'empty' },
          pour: { incrementMicrolitres: 50_000, microlitresPerSimSecond: 50_000 },
        },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_r312_dsl_jug', {
        vessel: {
          capacityMicrolitres: 1_000_000,
          accepts: ['diesel'],
          initialContents: { kind: 'empty' },
          pour: { incrementMicrolitres: 50_000, microlitresPerSimSecond: 50_000 },
        },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_r312_donor', {
        disassembly: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: {},
          yields: [{ item: 'fixture_r312_rag', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
          liquidRecovery: { fractions: ALWAYS_FULL_FRACTIONS, rounding: 'floor' },
        },
      }),
    );
    putPowerDevice(registry, {
      id: 'fixture_r312_gas_gen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 200,
      burnLitresPerGameHour: 1,
      tank: { liquid: 'gasoline', capacityLitres: 5 },
    });
    putPowerDevice(registry, {
      id: 'fixture_r312_dsl_gen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 200,
      burnLitresPerGameHour: 1,
      tank: { liquid: 'diesel', capacityLitres: 5 },
    });
    putPowerDevice(registry, { id: 'fixture_r312_300w_dev', kind: 'consumer', priority: 1, demandWatts: 300 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r312_gas_gen',
      power: { device: 'fixture_r312_gas_gen_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r312_dsl_gen',
      power: { device: 'fixture_r312_dsl_gen_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r312_300w_mill',
      workstation: { id: 'fixture_r312_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_r312_300w_dev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_r312_job_10m', 'fixture_r312_out', {
        timeGameMinutes: gameMinutes(10),
        skills: { crafting: 0 },
        workstation: 'fixture_r312_ws',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_r312_consume_donor', 'fixture_r312_out', {
        timeGameMinutes: gameMinutes(10),
        skills: { crafting: 0 },
        workstation: 'fixture_r312_ws',
        components: [[{ item: 'fixture_r312_donor', count: 1 }]],
      }),
    );
    const compoundDonorRow = {
      item: 'fixture_r312_donor',
      count: 2,
      craftedLiquids: [
        { liquid: 'diesel', volumeMicrolitres: 200_000 },
        { liquid: 'gasoline', volumeMicrolitres: 200_000 },
      ],
    };
    registry.itemEconomy.set('fixture_r312_donor', { id: 'fixture_r312_donor', ...fixtureEconomy(), notLoot: false });
    expect(fixedItemIssue(registry, compoundDonorRow, fixtureLootContext())).toBeUndefined();
    expect(() =>
      assertCraftedLiquids(registry, {
        uid: 1,
        type: 'fixture_r312_donor',
        count: 1,
        condition: 1,
        craftedLiquids: compoundDonorRow.craftedLiquids,
      }),
    ).not.toThrow();
    const compoundTpl = {
      id: 'fixture_r312_tpl',
      lootContext: fixtureLootContext(),
      size: [4, 1, 1] as [number, number, number],
      layers: [['GDMB']],
      palette: {
        G: { furniture: 'fixture_r312_gas_gen' },
        D: { furniture: 'fixture_r312_dsl_gen' },
        M: { furniture: 'fixture_r312_300w_mill' },
        B: {
          furniture: 'fixture_box',
          items: [compoundDonorRow],
        },
      },
    };
    assertValidContent({ templates: [compoundTpl] });
    registry.templates.set('fixture_r312_tpl', compoundTpl);
    registry.layouts.set('site_r312', simpleLayout('site_r312', 'fixture_r312_tpl'));
    setProgression(registry, { practicePerLevel: 10, attributes: undefined });
    const r312Scope = new Set(['fixture_r312_job_10m']);
    const r312Res = checkStartReachability(
      registry,
      minimalStart('r312_multi', 'site_r312', {
        recipes: [...r312Scope],
        kit: pileKit([
          { id: 'gj', item: 'fixture_r312_gas_jug', count: 1 },
          { id: 'dj', item: 'fixture_r312_dsl_jug', count: 1 },
        ]),
      }),
      { sites: new Set(['site_r312']), recipes: r312Scope },
    );
    // 2 donors x 100,000 uL = 200,000 uL (12m) of BOTH diesel AND gasoline -> 10m job executes and trains crafting to 1!
    expect(r312Res.executableRecipes.has('fixture_r312_job_10m')).toBe(true);
    expect(r312Res.skills.get('crafting')).toBe(1);
    // Donor consumption control: consuming 1 of the 2 donors as a component leaves only 1 donor (6m < 10m) -> fails!
    const donorSpendScope = new Set(['fixture_r312_consume_donor']);
    const donorSpendRes = checkStartReachability(
      registry,
      minimalStart('r312_spend_donor', 'site_r312', {
        recipes: [...donorSpendScope],
        kit: pileKit([
          { id: 'gj', item: 'fixture_r312_gas_jug', count: 1 },
          { id: 'dj', item: 'fixture_r312_dsl_jug', count: 1 },
        ]),
      }),
      { sites: new Set(['site_r312']), recipes: donorSpendScope },
    );
    expect(donorSpendRes.executableRecipes.has('fixture_r312_consume_donor')).toBe(false);
    expect(donorSpendRes.skills.get('crafting') ?? 0).toBe(0);
    // Negative control: 1 donor yields only 100,000 uL (6m < 10m) -> 10m job fails admission and training!
    (
      registry.templates.get('fixture_r312_tpl')!.palette.B as {
        items: { count: number }[];
      }
    ).items[0]!.count = 1;
    const r312Single = checkStartReachability(
      registry,
      minimalStart('r312_single', 'site_r312', {
        recipes: [...r312Scope],
        kit: pileKit([
          { id: 'gj', item: 'fixture_r312_gas_jug', count: 1 },
          { id: 'dj', item: 'fixture_r312_dsl_jug', count: 1 },
        ]),
      }),
      { sites: new Set(['site_r312']), recipes: r312Scope },
    );
    expect(r312Single.executableRecipes.has('fixture_r312_job_10m')).toBe(false);
    expect(r312Single.skills.get('crafting') ?? 0).toBe(0);

    // Burn-time light donor without a consumable slot always spawns unburned (authored fixed loot rejects `charge`):
    // 100,000 uL at level-0 recovery fraction 0.5 yields 50,000 uL (3m < 4m), while 200,000 uL yields 100,000 uL (6m >= 4m).
    putItem(
      registry,
      materialItem('fixture_r312_candle_donor', {
        light: {
          radius: 4,
          seenFrom: 8,
          intensity: 1,
          color: '#ffaa44',
          burnTimeGameHours: gameHours(1),
        },
        disassembly: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: {},
          yields: [{ item: 'fixture_r312_rag', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
          liquidRecovery: { fractions: ALWAYS_FULL_FRACTIONS, rounding: 'floor' },
        },
      }),
    );
    expect(
      fixedItemIssue(registry, { item: 'fixture_r312_candle_donor', count: 1, charge: 0.5 }, fixtureLootContext()),
    ).toBeDefined();
    putPowerDevice(registry, { id: 'fixture_r312_150w_dev', kind: 'consumer', priority: 1, demandWatts: 150 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r312_150_mill',
      workstation: { id: 'fixture_r312_150_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_r312_150w_dev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_r312_burn_4m', 'fixture_r312_out', {
        timeGameMinutes: gameMinutes(4),
        workstation: 'fixture_r312_150_ws',
      }),
    );
    const burnDonorRow = {
      item: 'fixture_r312_candle_donor',
      count: 1,
      craftedLiquids: [{ liquid: 'gasoline', volumeMicrolitres: 100_000 }],
    };
    expect(fixedItemIssue(registry, burnDonorRow, fixtureLootContext())).toBeUndefined();
    const burnTpl = {
      id: 'fixture_r312_burn_tpl',
      lootContext: fixtureLootContext(),
      size: [3, 1, 1] as [number, number, number],
      layers: [['GMB']],
      palette: {
        G: { furniture: 'fixture_r312_gas_gen' },
        M: { furniture: 'fixture_r312_150_mill' },
        B: {
          furniture: 'fixture_box',
          items: [burnDonorRow],
        },
      },
    };
    assertValidContent({ templates: [burnTpl] });
    registry.templates.set('fixture_r312_burn_tpl', burnTpl);
    registry.layouts.set('site_r312_burn', simpleLayout('site_r312_burn', 'fixture_r312_burn_tpl'));
    const burnScope = new Set(['fixture_r312_burn_4m']);
    expect(
      checkStartReachability(
        registry,
        minimalStart('r312_burn', 'site_r312_burn', {
          recipes: [...burnScope],
          kit: pileKit([{ id: 'gj', item: 'fixture_r312_gas_jug', count: 1 }]),
        }),
        { sites: new Set(['site_r312_burn']), recipes: burnScope },
      ).executableRecipes.has('fixture_r312_burn_4m'),
    ).toBe(false);
    // Positive control: 200,000 uL unburned donor recovers 100,000 uL = 6m >= 4m -> succeeds.
    burnDonorRow.craftedLiquids[0]!.volumeMicrolitres = 200_000;
    expect(
      checkStartReachability(
        registry,
        minimalStart('r312_burn_full', 'site_r312_burn', {
          recipes: [...burnScope],
          kit: pileKit([{ id: 'gj', item: 'fixture_r312_gas_jug', count: 1 }]),
        }),
        { sites: new Set(['site_r312_burn']), recipes: burnScope },
      ).executableRecipes.has('fixture_r312_burn_4m'),
    ).toBe(true);
  });

  it('keeps essential structural pieces standing-only, detects cross-slot obstruction, and rejects single craftable self-sinks', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    setProgression(registry, { practicePerLevel: 10, attributes: undefined });
    const baseStyleId = baseline.mapStyles.keys().next().value!;

    // Mixed essential + non-essential copy of the same furniture type in Holdout structural floor:
    // ONLY the non-essential copy is destructible (1 ruin yield = 5m < 10m -> lvl-1 recipe unreachable), whereas
    // two non-essential copies reach lvl 1 and unlock the lvl-1 recipe!
    putItem(registry, materialItem('fixture_r313_scrap'));
    putItem(registry, materialItem('fixture_r313_out'));
    putItem(registry, materialItem('fixture_r313_l1_out'));
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r313_post',
      ruin: { debris: [{ item: 'fixture_r313_scrap', count: 1 }] },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_r313_rec', 'fixture_r313_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_r313_scrap', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_r313_l1_rec', 'fixture_r313_l1_out', {
        timeGameMinutes: gameMinutes(1),
        skills: { crafting: 1 },
        components: [],
      }),
    );
    // Essential fixed shelter post paired with a non-essential ordinary copy of the same furniture type.
    registry.templates.set('fixture_r313_mixed_tpl', {
      id: 'fixture_r313_mixed_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['FP']],
      palette: { F: { furniture: 'fixture_r313_post', fixed: true }, P: { furniture: 'fixture_r313_post' } },
    });
    registry.templates.set('fixture_r313_free_tpl', {
      id: 'fixture_r313_free_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['PP']],
      palette: { P: { furniture: 'fixture_r313_post' } },
    });
    const baseComposed = [...baseline.scenarios.values()].find(
      (candidate): candidate is ComposedSiteDef => candidate.kind === 'composedSite',
    )!;
    const mixedScenario: ComposedSiteDef = {
      ...structuredClone(baseComposed),
      id: 'site_r313_mixed',
      eventRules: [],
      asks: [{ kind: 'place', id: 'shelter', template: 'fixture_r313_mixed_tpl', supplies: [], at: [0, 0] }],
    };
    const freeScenario: ComposedSiteDef = {
      ...structuredClone(baseComposed),
      id: 'site_r313_free',
      eventRules: [],
      asks: [{ kind: 'place', id: 'shelter', template: 'fixture_r313_free_tpl', supplies: [], at: [0, 0] }],
    };
    registry.scenarios.set('site_r313_mixed', mixedScenario);
    registry.scenarios.set('site_r313_free', freeScenario);
    const r313Scope = new Set(['fixture_r313_rec', 'fixture_r313_l1_rec']);
    expect(
      checkHoldoutStructuralFloor(
        registry,
        mixedScenario,
        minimalStart('r313_mix', 'site_r313_mixed', { recipes: [...r313Scope] }),
        { recipes: r313Scope },
      ).toolReachable.has('fixture_r313_l1_out'),
    ).toBe(false);
    expect(
      checkHoldoutStructuralFloor(
        registry,
        freeScenario,
        minimalStart('r313_free', 'site_r313_free', { recipes: [...r313Scope] }),
        { recipes: r313Scope },
      ).toolReachable.has('fixture_r313_l1_out'),
    ).toBe(true);

    // Cross-slot assembly obstruction: plank furniture in lower slot is blocked by a fixed furniture piece
    // standing directly on top of it in an upper sibling slot of the same assembly -> plank-furniture witness MUST fail
    // (and passes when the upper slot is clear)!
    putFurniture(registry, {
      ...registry.furniture.get('crate')!,
      id: 'fixture_r313_crate',
      size: [1, 1, 1],
      shape: [{ position: [0, 0, 0], size: [1, 1, 1] }],
      takeApart: {
        yield: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: { sawing: 1 },
          yields: [{ item: 'wooden_plank', count: 2, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
        },
      },
    });
    registry.mapPieces.set('fixture_r313_lower', {
      id: 'fixture_r313_lower',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      style: baseStyleId,
      layers: [['C']],
      palette: { C: { furniture: 'fixture_r313_crate' } },
      ownership: { layers: [['S']] },
      anchors: {},
      ports: [],
    });
    registry.mapPieces.set('fixture_r313_upper', {
      id: 'fixture_r313_upper',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      style: baseStyleId,
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box', fixed: true } },
      ownership: { layers: [['S']] },
      anchors: {},
      ports: [],
    });
    registry.mapPieces.set('fixture_r313_upper_air', {
      id: 'fixture_r313_upper_air',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      style: baseStyleId,
      layers: [['.']],
      palette: {},
      ownership: { layers: [['A']] },
      anchors: {},
      ports: [],
    });
    registry.mapAssemblies.set('fixture_r313_cross_asm', {
      id: 'fixture_r313_cross_asm',
      lootContext: fixtureLootContext(),
      size: [1, 2, 1],
      slots: [
        {
          id: 'low',
          at: [0, 0, 0],
          size: [1, 1, 1],
          turn: 0,
          choices: [{ ref: { kind: 'piece', id: 'fixture_r313_lower' }, weight: 1 }],
        },
        {
          id: 'high',
          at: [0, 1, 0],
          size: [1, 1, 1],
          turn: 0,
          choices: [{ ref: { kind: 'piece', id: 'fixture_r313_upper' }, weight: 1 }],
        },
      ],
      joins: [],
      anchors: {},
      ports: [],
    });
    registry.mapAssemblies.set('fixture_r313_clear_asm', {
      ...structuredClone(registry.mapAssemblies.get('fixture_r313_cross_asm')!),
      id: 'fixture_r313_clear_asm',
      slots: [
        {
          id: 'low',
          at: [0, 0, 0],
          size: [1, 1, 1],
          turn: 0,
          choices: [{ ref: { kind: 'piece', id: 'fixture_r313_lower' }, weight: 1 }],
        },
        {
          id: 'high',
          at: [0, 1, 0],
          size: [1, 1, 1],
          turn: 0,
          choices: [{ ref: { kind: 'piece', id: 'fixture_r313_upper_air' }, weight: 1 }],
        },
      ],
    });
    const crossScenario: ComposedSiteDef = {
      ...structuredClone(baseComposed),
      id: 'site_r313_cross',
      eventRules: [],
      asks: [{ kind: 'place', id: 'shelter', template: 'fixture_r313_cross_asm', supplies: [], at: [0, 0] }],
    };
    const clearScenario: ComposedSiteDef = {
      ...structuredClone(baseComposed),
      id: 'site_r313_clear',
      eventRules: [],
      asks: [{ kind: 'place', id: 'shelter', template: 'fixture_r313_clear_asm', supplies: [], at: [0, 0] }],
    };
    registry.scenarios.set('site_r313_cross', crossScenario);
    registry.scenarios.set('site_r313_clear', clearScenario);
    const crossFloor = checkHoldoutStructuralFloor(
      registry,
      crossScenario,
      minimalStart('r313_cross', 'site_r313_cross', {
        kit: pileKit([{ id: 'hs', item: 'hand_saw', count: 1 }]),
      }),
    );
    expect(crossFloor.issues.map(({ code }) => code)).toContain('holdout-floor-plank');
    const clearFloor = checkHoldoutStructuralFloor(
      registry,
      clearScenario,
      minimalStart('r313_clear', 'site_r313_clear', {
        kit: pileKit([{ id: 'hs', item: 'hand_saw', count: 1 }]),
      }),
    );
    expect(clearFloor.issues.map(({ code }) => code)).not.toContain('holdout-floor-plank');

    // Single craftable self-dismantling cutter (1 finite token -> 1 cutter whose only sink is self-disassembly)
    // is rejected as an orphan; 2 tokens provide a surviving cutter and clear the lint. Same for a single craftable
    // self-gated workstation (tool whose sole sink is taking apart that workstation) and a cutting tool with only
    // resisted blocks.
    putItem(registry, materialItem('fixture_r314_tok', { stack: 10 }));
    putItem(registry, materialItem('fixture_r314_scrap'));
    putItem(
      registry,
      materialItem('fixture_r314_cutter', {
        category: 'tool',
        tool: { qualities: { fixturer314selfcut: 1 } },
        disassembly: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: { fixturer314selfcut: 1 },
          yields: [{ item: 'fixture_r314_scrap', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
        },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_r314_craft_cutter', 'fixture_r314_cutter', {
        components: [[{ item: 'fixture_r314_tok', count: 1 }]],
      }),
    );
    putItem(
      registry,
      materialItem('fixture_r314_ws_tool', {
        category: 'tool',
        tool: { qualities: { fixturer314wstool: 1 } },
      }),
    );
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r314_ws_furn',
      workstation: { id: 'fixture_r314_ws', qualities: { fixturer314ws: 1 }, workFactorBonus: 0 },
      takeApart: {
        yield: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: { fixturer314ws: 1, fixturer314wstool: 1 },
          yields: [{ item: 'fixture_r314_scrap', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
        },
      },
    });
    putItem(registry, materialItem('fixture_r314_ws_tok', { stack: 10 }));
    putRecipe(
      registry,
      plainRecipe('fixture_r314_craft_ws', 'fixture_r314_scrap', {
        result: { entity: 'fixture_r314_ws_furn', count: 1 },
        placementReviewOrder: 'spot-first',
        components: [[{ item: 'fixture_r314_ws_tok', count: 1 }]],
      }),
    );
    const baseBlowtorchCut = registry.items.get('blowtorch')!.tool!.cut!;
    const weakCut = { ...baseBlowtorchCut, strength: 0.01 };
    putItem(
      registry,
      materialItem('fixture_r314_torch', {
        category: 'tool',
        tool: { qualities: {}, cut: weakCut },
      }),
    );
    const resistedBlock = registry.blocks.find((b) => {
      const m = registry.blockMaterials.get(b.material);
      return (
        b.solid &&
        m !== undefined &&
        bashBlock({ material: m, damage: 0 }, { strength: weakCut.strength, kind: weakCut.damageKind }).outcome ===
          'resisted'
      );
    })!;
    const strongCut = { ...baseBlowtorchCut, strength: 1000 };
    const cuttableBlock = registry.blocks.find((b) => {
      const m = registry.blockMaterials.get(b.material);
      return (
        b.solid &&
        m !== undefined &&
        bashBlock({ material: m, damage: 0 }, { strength: strongCut.strength, kind: strongCut.damageKind }).outcome !==
          'resisted'
      );
    })!;
    registry.templates.set('fixture_r314_unbreak_tpl', {
      id: 'fixture_r314_unbreak_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: resistedBlock.id },
    });
    registry.layouts.set('site_r314_unbreak', simpleLayout('site_r314_unbreak', 'fixture_r314_unbreak_tpl'));
    const r314Scope = new Set(['fixture_r314_craft_cutter', 'fixture_r314_craft_ws']);
    const singleReach = checkStartReachability(
      registry,
      minimalStart('r314_single', 'site_r314_unbreak', {
        recipes: [...r314Scope],
        kit: pileKit([
          { id: 't1', item: 'fixture_r314_tok', count: 1 },
          { id: 'w1', item: 'fixture_r314_ws_tok', count: 1 },
          { id: 'wt', item: 'fixture_r314_ws_tool', count: 1 },
          { id: 'ct', item: 'fixture_r314_torch', count: 1 },
        ]),
      }),
      { sites: new Set(['site_r314_unbreak']), recipes: r314Scope },
    );
    const singleLints = checkSourceSinkLints(registry, singleReach, { recipes: r314Scope }).map(({ path }) => path);
    expect(singleLints).toContain('items:fixture_r314_cutter');
    expect(singleLints).toContain('items:fixture_r314_ws_tool');
    expect(singleLints).toContain('items:fixture_r314_torch');

    // Positive control: 2 tokens yield 2 cutters and 2 workstations (surviving providers clear both orphans),
    // and a strong-enough cutting tool against a cuttable block clears the cutting-tool orphan.
    registry.items.get('fixture_r314_torch')!.tool!.cut = strongCut;
    registry.templates.get('fixture_r314_unbreak_tpl')!.palette.B = cuttableBlock.id;
    const doubleReach = checkStartReachability(
      registry,
      minimalStart('r314_double', 'site_r314_unbreak', {
        recipes: [...r314Scope],
        kit: pileKit([
          { id: 't2', item: 'fixture_r314_tok', count: 2 },
          { id: 'w2', item: 'fixture_r314_ws_tok', count: 2 },
          { id: 'wt', item: 'fixture_r314_ws_tool', count: 1 },
          { id: 'ct', item: 'fixture_r314_torch', count: 1 },
        ]),
      }),
      { sites: new Set(['site_r314_unbreak']), recipes: r314Scope },
    );
    const doubleLints = checkSourceSinkLints(registry, doubleReach, { recipes: r314Scope }).map(({ path }) => path);
    expect(doubleLints).not.toContain('items:fixture_r314_cutter');
    expect(doubleLints).not.toContain('items:fixture_r314_ws_tool');
    expect(doubleLints).not.toContain('items:fixture_r314_torch');
  });

  it('enforces compatible operational recipe witnesses across exclusive slots, loot rolls, and zero-book machines', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    for (const id of ['fixture_jw_a', 'fixture_jw_b', 'fixture_jw_out']) {
      putItem(registry, materialItem(id, { stack: 10 }));
      registry.itemEconomy.set(id, { id, ...fixtureEconomy(), notLoot: false });
    }
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_jw_ws_furn',
      workstation: { id: 'fixture_jw_ws', qualities: {}, workFactorBonus: 0 },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_jw_slot_rec', 'fixture_jw_out', {
        workstation: 'fixture_jw_ws',
        components: [[{ item: 'fixture_jw_a', count: 1 }]],
      }),
    );
    registry.mapPieces.set(
      'fixture_jw_comp_piece',
      makeFixturePiece(registry, 'fixture_jw_comp_piece', {
        size: [1, 1, 1],
        layers: [['B']],
        palette: { B: { furniture: 'fixture_box', items: [{ item: 'fixture_jw_a', count: 1 }] } },
      }),
    );
    registry.mapPieces.set(
      'fixture_jw_ws_piece',
      makeFixturePiece(registry, 'fixture_jw_ws_piece', {
        size: [1, 1, 1],
        layers: [['W']],
        palette: { W: { furniture: 'fixture_jw_ws_furn' } },
      }),
    );
    registry.templates.set('fixture_jw_both_tpl', {
      id: 'fixture_jw_both_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['BW']],
      palette: {
        B: { furniture: 'fixture_box', items: [{ item: 'fixture_jw_a', count: 1 }] },
        W: { furniture: 'fixture_jw_ws_furn' },
      },
    });
    registry.mapAssemblies.set(
      'fixture_jw_split_asm',
      makeSingleSlotChoiceAssembly('fixture_jw_split_asm', [1, 1, 1], ['fixture_jw_comp_piece', 'fixture_jw_ws_piece']),
    );
    registry.layouts.set('site_jw_split', simpleLayout('site_jw_split', 'fixture_jw_split_asm'));
    registry.layouts.set('site_jw_both', simpleLayout('site_jw_both', 'fixture_jw_both_tpl'));

    // Mutually exclusive component vs workstation in one assembly slot must NOT enter executableRecipes.
    const slotScope = new Set(['fixture_jw_slot_rec']);
    const splitRes = checkStartReachability(
      registry,
      minimalStart('jw_split', 'site_jw_split', { recipes: [...slotScope] }),
      { sites: new Set(['site_jw_split']), recipes: slotScope },
    );
    expect(splitRes.executableRecipes.has('fixture_jw_slot_rec')).toBe(false);
    expect(splitRes.issues.some((i) => i.recipe === 'fixture_jw_slot_rec')).toBe(true);
    // Positive control: component and workstation coexist in the same placement.
    const bothRes = checkStartReachability(
      registry,
      minimalStart('jw_both', 'site_jw_both', { recipes: [...slotScope] }),
      { sites: new Set(['site_jw_both']), recipes: slotScope },
    );
    expect(bothRes.executableRecipes.has('fixture_jw_slot_rec')).toBe(true);
    expect(bothRes.issues).toEqual([]);

    // Single loot roll supplying either of two mandatory components must NOT admit the recipe; 2 rolls succeed.
    putRecipe(
      registry,
      plainRecipe('fixture_jw_pair_rec', 'fixture_jw_out', {
        components: [[{ item: 'fixture_jw_a', count: 1 }], [{ item: 'fixture_jw_b', count: 1 }]],
      }),
    );
    putLoot(registry, {
      id: 'fixture_jw_roll_1',
      rolls: [1, 1],
      entries: [
        { id: 'a', item: 'fixture_jw_a', weight: 1 },
        { id: 'b', item: 'fixture_jw_b', weight: 1 },
      ],
    });
    registry.templates.set('fixture_jw_roll_tpl', {
      id: 'fixture_jw_roll_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box', loot: 'fixture_jw_roll_1' } },
    });
    registry.layouts.set('site_jw_roll', simpleLayout('site_jw_roll', 'fixture_jw_roll_tpl'));
    const pairScope = new Set(['fixture_jw_pair_rec']);
    const oneRollRes = checkStartReachability(
      registry,
      minimalStart('jw_roll_1', 'site_jw_roll', { recipes: [...pairScope] }),
      { sites: new Set(['site_jw_roll']), recipes: pairScope },
    );
    expect(oneRollRes.executableRecipes.has('fixture_jw_pair_rec')).toBe(false);
    expect(oneRollRes.issues.some((i) => i.recipe === 'fixture_jw_pair_rec')).toBe(true);
    registry.loot.get('fixture_jw_roll_1')!.rolls = [2, 2];
    const twoRollRes = checkStartReachability(
      registry,
      minimalStart('jw_roll_2', 'site_jw_roll', { recipes: [...pairScope] }),
      { sites: new Set(['site_jw_roll']), recipes: pairScope },
    );
    expect(twoRollRes.executableRecipes.has('fixture_jw_pair_rec')).toBe(true);
    expect(twoRollRes.issues).toEqual([]);

    // Zero-book machine witness rejects a powered machine whose only recipe depends on mutually exclusive rolls.
    registry.loot.get('fixture_jw_roll_1')!.rolls = [1, 1];
    putPowerDevice(registry, { id: 'fixture_jw_inf_gen', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_jw_mill_dev', kind: 'consumer', priority: 1, demandWatts: 50 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_jw_gen_furn',
      power: { device: 'fixture_jw_inf_gen', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_jw_machine',
      workstation: { id: 'fixture_jw_mws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_jw_mill_dev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_jw_build_machine', 'fixture_jw_out', {
        result: { entity: 'fixture_jw_machine', count: 1 },
        placementReviewOrder: 'spot-first',
        skillUnlock: { skill: 'crafting', level: 0 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_jw_machine_job', 'fixture_jw_out', {
        workstation: 'fixture_jw_mws',
        skillUnlock: { skill: 'crafting', level: 0 },
        components: [[{ item: 'fixture_jw_a', count: 1 }], [{ item: 'fixture_jw_b', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_jw_zb_tpl', {
      id: 'fixture_jw_zb_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GB']],
      palette: {
        G: { furniture: 'fixture_jw_gen_furn' },
        B: { furniture: 'fixture_box', loot: 'fixture_jw_roll_1' },
      },
    });
    registry.layouts.set('site_jw_zb', simpleLayout('site_jw_zb', 'fixture_jw_zb_tpl'));
    const zbRecipes = new Set(['fixture_jw_build_machine', 'fixture_jw_machine_job']);
    const zbFail = checkHoldoutZeroBook(registry, minimalStart('jw_zb', 'site_jw_zb'), { recipes: zbRecipes });
    expect(
      zbFail.issues.some(
        (i) => i.code === 'zero-book-witness-machine-recipe' && i.path === 'furniture:fixture_jw_machine.workstation',
      ),
    ).toBe(true);
    registry.loot.get('fixture_jw_roll_1')!.rolls = [2, 2];
    const zbPass = checkHoldoutZeroBook(registry, minimalStart('jw_zb2', 'site_jw_zb'), { recipes: zbRecipes });
    expect(
      zbPass.issues.some(
        (i) => i.code === 'zero-book-witness-machine-recipe' && i.path === 'furniture:fixture_jw_machine.workstation',
      ),
    ).toBe(false);
  });

  it('preserves finite actor outfits, occupant multiplicity, fill-pool counts, and exclusive block/actor provenance', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    const baseActor = [...registry.actors.values()].find((a) => a.wearSlots.length > 0)!;
    const wearSlot = baseActor.wearSlots[0]!;
    const baseWearable = [...registry.items.values()].find((item) => item.wearable?.slot === wearSlot)!;
    for (const id of ['fixture_pr_oa', 'fixture_pr_ob']) {
      putItem(registry, { ...structuredClone(baseWearable), id, name: id });
      registry.itemEconomy.set(id, { id, ...fixtureEconomy(), notLoot: false });
    }
    for (const id of [
      'fixture_pr_occa',
      'fixture_pr_occb',
      'fixture_pr_p1',
      'fixture_pr_p2',
      'fixture_pr_p3',
      'fixture_pr_patch',
      'fixture_pr_out',
    ]) {
      putItem(registry, materialItem(id, { stack: 10 }));
      registry.itemEconomy.set(id, { id, ...fixtureEconomy(), notLoot: false });
    }

    // 1. Single ordinary non-replenishing layout actor with two positive-weight outfits cannot supply BOTH outfits.
    registry.actorOutfits.set('fixture_pr_outfit_a', {
      id: 'fixture_pr_outfit_a',
      worn: { [wearSlot]: { item: 'fixture_pr_oa' } },
    });
    registry.actorOutfits.set('fixture_pr_outfit_b', {
      id: 'fixture_pr_outfit_b',
      worn: { [wearSlot]: { item: 'fixture_pr_ob' } },
    });
    registry.outfitMixes.set('fixture_pr_mix', {
      id: 'fixture_pr_mix',
      entries: [
        { outfit: 'fixture_pr_outfit_a', weight: 1 },
        { outfit: 'fixture_pr_outfit_b', weight: 1 },
      ],
    });
    const plainActor = { ...structuredClone(baseActor), id: 'fixture_pr_actor', loot: undefined, severedItems: {} };
    registry.actors.set(plainActor.id, plainActor);
    putRecipe(
      registry,
      plainRecipe('fixture_pr_both_outfits', 'fixture_pr_out', {
        components: [[{ item: 'fixture_pr_oa', count: 1 }], [{ item: 'fixture_pr_ob', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_pr_empty', {
      id: 'fixture_pr_empty',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['.']],
      palette: {},
    });
    const oneActorLayout = simpleLayout('site_pr_outfit_1', 'fixture_pr_empty', {
      actors: [{ type: 'fixture_pr_actor', position: [2, 0, 2], outfitMix: 'fixture_pr_mix' }],
    });
    const twoActorLayout = simpleLayout('site_pr_outfit_2', 'fixture_pr_empty', {
      actors: [
        { type: 'fixture_pr_actor', position: [2, 0, 2], outfitMix: 'fixture_pr_mix' },
        { type: 'fixture_pr_actor', position: [3, 0, 2], outfitMix: 'fixture_pr_mix' },
      ],
    });
    registry.layouts.set('site_pr_outfit_1', oneActorLayout);
    registry.layouts.set('site_pr_outfit_2', twoActorLayout);
    const outfitScope = new Set(['fixture_pr_both_outfits']);
    expect(
      checkStartReachability(registry, minimalStart('pr_o1', 'site_pr_outfit_1', { recipes: [...outfitScope] }), {
        sites: new Set(['site_pr_outfit_1']),
        recipes: outfitScope,
      }).executableRecipes.has('fixture_pr_both_outfits'),
    ).toBe(false);
    expect(
      checkStartReachability(registry, minimalStart('pr_o2', 'site_pr_outfit_2', { recipes: [...outfitScope] }), {
        sites: new Set(['site_pr_outfit_2']),
        recipes: outfitScope,
      }).executableRecipes.has('fixture_pr_both_outfits'),
    ).toBe(true);

    // 2. Composed occupant draws ([1,1] over 2 actors cannot yield both; [2,2] of 1 actor supplies count 2)
    // and fill rows (2 buildings from 3-member pool yield any 2, not all 3; 2 from 1-member pool yield count 2).
    const baseComposed = [...baseline.scenarios.values()].find((s): s is ComposedSiteDef => s.kind === 'composedSite')!;
    putLoot(registry, {
      id: 'fixture_pr_occ_a_loot',
      rolls: [1, 1],
      entries: [{ id: 'a', item: 'fixture_pr_occa', weight: 1 }],
    });
    putLoot(registry, {
      id: 'fixture_pr_occ_b_loot',
      rolls: [1, 1],
      entries: [{ id: 'b', item: 'fixture_pr_occb', weight: 1 }],
    });
    const dropActorA = { ...structuredClone(plainActor), id: 'fixture_pr_occ_a', loot: 'fixture_pr_occ_a_loot' };
    const dropActorB = { ...structuredClone(plainActor), id: 'fixture_pr_occ_b', loot: 'fixture_pr_occ_b_loot' };
    registry.actors.set(dropActorA.id, dropActorA);
    registry.actors.set(dropActorB.id, dropActorB);
    putRecipe(
      registry,
      plainRecipe('fixture_pr_occ_both', 'fixture_pr_out', {
        components: [[{ item: 'fixture_pr_occa', count: 1 }], [{ item: 'fixture_pr_occb', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_pr_occ_two_a', 'fixture_pr_out', {
        components: [[{ item: 'fixture_pr_occa', count: 2 }]],
      }),
    );
    for (const [tplId, itemId] of [
      ['fixture_pr_tpl_1', 'fixture_pr_p1'],
      ['fixture_pr_tpl_2', 'fixture_pr_p2'],
      ['fixture_pr_tpl_3', 'fixture_pr_p3'],
    ] as const) {
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [1, 1, 1],
        layers: [['B']],
        palette: { B: { furniture: 'fixture_box', items: [{ item: itemId, count: 1 }] } },
      });
    }
    registry.mapPools.set('fixture_pr_pool3', {
      id: 'fixture_pr_pool3',
      choices: [
        { ref: { kind: 'template', id: 'fixture_pr_tpl_1' }, weight: 1 },
        { ref: { kind: 'template', id: 'fixture_pr_tpl_2' }, weight: 1 },
        { ref: { kind: 'template', id: 'fixture_pr_tpl_3' }, weight: 1 },
      ],
    });
    registry.mapPools.set('fixture_pr_pool1', {
      id: 'fixture_pr_pool1',
      choices: [{ ref: { kind: 'template', id: 'fixture_pr_tpl_1' }, weight: 1 }],
    });
    putRecipe(
      registry,
      plainRecipe('fixture_pr_all3', 'fixture_pr_out', {
        components: [
          [{ item: 'fixture_pr_p1', count: 1 }],
          [{ item: 'fixture_pr_p2', count: 1 }],
          [{ item: 'fixture_pr_p3', count: 1 }],
        ],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_pr_any2', 'fixture_pr_out', {
        components: [[{ item: 'fixture_pr_p1', count: 1 }], [{ item: 'fixture_pr_p2', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_pr_two_p1', 'fixture_pr_out', {
        components: [[{ item: 'fixture_pr_p1', count: 2 }]],
      }),
    );
    const makeComposed = (id: string, asks: ComposedSiteDef['asks']): ComposedSiteDef => ({
      ...structuredClone(baseComposed),
      id,
      eventRules: [],
      population: { authoredMarkers: false, roaming: [] },
      asks,
    });
    const occOneSite = makeComposed('site_pr_occ1', [
      {
        kind: 'compound',
        id: 'c1',
        chance: 1,
        cellMetres: 4,
        size: [4, 4],
        children: [{ id: 'ch', template: 'fixture_pr_empty', at: [0, 0], rotation: 0, part: 'building' }],
        occupants: {
          count: [1, 1],
          actors: [
            { actor: 'fixture_pr_occ_a', weight: 1 },
            { actor: 'fixture_pr_occ_b', weight: 1 },
          ],
        },
      },
    ]);
    const occTwoSameSite = makeComposed('site_pr_occ2', [
      {
        kind: 'compound',
        id: 'c2',
        chance: 1,
        cellMetres: 4,
        size: [4, 4],
        children: [{ id: 'ch', template: 'fixture_pr_empty', at: [0, 0], rotation: 0, part: 'building' }],
        occupants: {
          count: [2, 2],
          actors: [{ actor: 'fixture_pr_occ_a', weight: 1 }],
        },
      },
    ]);
    const fill3Site = makeComposed('site_pr_fill3', [
      {
        kind: 'fill',
        id: 'f3',
        cellMetres: 4,
        mix: [{ pool: 'fixture_pr_pool3', count: 2 }],
        rest: { pool: 'fixture_pr_pool3', emptyShare: 1 },
      },
    ]);
    const fill1Site = makeComposed('site_pr_fill1', [
      {
        kind: 'fill',
        id: 'f1',
        cellMetres: 4,
        mix: [{ pool: 'fixture_pr_pool1', count: 2 }],
        rest: { pool: 'fixture_pr_pool1', emptyShare: 1 },
      },
    ]);
    for (const s of [occOneSite, occTwoSameSite, fill3Site, fill1Site]) {
      registry.scenarios.set(s.id, s);
    }
    const occScope = new Set(['fixture_pr_occ_both', 'fixture_pr_occ_two_a']);
    const occ1Res = checkStartReachability(
      registry,
      minimalStart('pr_oc1', 'site_pr_occ1', { recipes: [...occScope] }),
      {
        sites: new Set(['site_pr_occ1']),
        recipes: occScope,
      },
    );
    expect(occ1Res.executableRecipes.has('fixture_pr_occ_both')).toBe(false);
    expect(occ1Res.executableRecipes.has('fixture_pr_occ_two_a')).toBe(false);
    const occ2Res = checkStartReachability(
      registry,
      minimalStart('pr_oc2', 'site_pr_occ2', { recipes: [...occScope] }),
      {
        sites: new Set(['site_pr_occ2']),
        recipes: occScope,
      },
    );
    expect(occ2Res.executableRecipes.has('fixture_pr_occ_two_a')).toBe(true);

    const fillScope = new Set(['fixture_pr_all3', 'fixture_pr_any2', 'fixture_pr_two_p1']);
    const f3Res = checkStartReachability(
      registry,
      minimalStart('pr_f3', 'site_pr_fill3', { recipes: [...fillScope] }),
      {
        sites: new Set(['site_pr_fill3']),
        recipes: fillScope,
      },
    );
    expect(f3Res.executableRecipes.has('fixture_pr_all3')).toBe(false);
    expect(f3Res.executableRecipes.has('fixture_pr_any2')).toBe(true);
    const f1Res = checkStartReachability(
      registry,
      minimalStart('pr_f1', 'site_pr_fill1', { recipes: [...fillScope] }),
      {
        sites: new Set(['site_pr_fill1']),
        recipes: fillScope,
      },
    );
    expect(f1Res.executableRecipes.has('fixture_pr_two_p1')).toBe(true);

    // 3. Variant-only placed block cannot fund a repair whose component exists only in the sibling variant.
    const { block: breakableBlock, weapon: bashHammer } = findDamagingBlockAndWeapon(registry);
    putRecipe(
      registry,
      plainRecipe('fixture_pr_rep_blk', 'fixture_pr_out', {
        kind: 'repair',
        repair: { block: breakableBlock.id, amount: 0.2, perSkill: 0, skill: 'crafting' },
        components: [[{ item: 'fixture_pr_patch', count: 1 }]],
      }),
    );
    const baseStyle = structuredClone(baseline.mapStyles.values().next().value!);
    registry.mapStyles.set('fixture_pr_blk_style', {
      ...baseStyle,
      id: 'fixture_pr_blk_style',
      bindings: { ...baseStyle.bindings, fixtureprblk: { role: 'shell', block: breakableBlock.id } },
    });
    registry.mapPieces.set(
      'fixture_pr_var_patch_piece',
      makeFixturePiece(registry, 'fixture_pr_var_patch_piece', {
        size: [1, 1, 1],
        layers: [['B']],
        palette: { B: { furniture: 'fixture_box', items: [{ item: 'fixture_pr_patch', count: 1 }] } },
      }),
    );
    registry.mapPieces.set(
      'fixture_pr_var_blk_piece',
      makeFixturePiece(registry, 'fixture_pr_var_blk_piece', {
        size: [1, 1, 1],
        layers: [['W']],
        palette: { W: { role: 'shell', material: 'fixtureprblk' } },
        style: 'fixture_pr_blk_style',
      }),
    );
    registry.templates.set('fixture_pr_var_same', {
      id: 'fixture_pr_var_same',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['BW']],
      palette: {
        B: { furniture: 'fixture_box', items: [{ item: 'fixture_pr_patch', count: 1 }] },
        W: breakableBlock.id,
      },
    });
    registry.mapAssemblies.set(
      'fixture_pr_blk_asm',
      makeSingleSlotChoiceAssembly(
        'fixture_pr_blk_asm',
        [1, 1, 1],
        ['fixture_pr_var_patch_piece', 'fixture_pr_var_blk_piece'],
      ),
    );
    registry.layouts.set('site_pr_blk_split', simpleLayout('site_pr_blk_split', 'fixture_pr_blk_asm'));
    registry.layouts.set('site_pr_blk_same', simpleLayout('site_pr_blk_same', 'fixture_pr_var_same'));
    const blkRepScope = new Set(['fixture_pr_rep_blk']);
    expect(
      checkStartReachability(
        registry,
        minimalStart('pr_bs', 'site_pr_blk_split', {
          recipes: [...blkRepScope],
          kit: pileKit([{ id: 'h', item: bashHammer.id, count: 1 }]),
        }),
        { sites: new Set(['site_pr_blk_split']), recipes: blkRepScope },
      ).executableRecipes.has('fixture_pr_rep_blk'),
    ).toBe(false);
    expect(
      checkStartReachability(
        registry,
        minimalStart('pr_bo', 'site_pr_blk_same', {
          recipes: [...blkRepScope],
          kit: pileKit([{ id: 'h', item: bashHammer.id, count: 1 }]),
        }),
        { sites: new Set(['site_pr_blk_same']), recipes: blkRepScope },
      ).executableRecipes.has('fixture_pr_rep_blk'),
    ).toBe(true);

    // 4. Variant-only damaging actor cannot fund wearable repair whose component exists only in the sibling variant.
    const hostileActor = [...registry.actors.values()].find((a) => (a.attack?.moves.length ?? 0) > 0)!;
    putItem(
      registry,
      materialItem('fixture_pr_wearable', {
        category: 'clothing',
        wearable: { slot: wearSlot, encumbrance: 1, wearPerDamage: 0.05 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_pr_rep_wear', 'fixture_pr_wearable', {
        kind: 'repair',
        repair: { amount: 0.2, perSkill: 0, skill: 'crafting' },
        components: [[{ item: 'fixture_pr_patch', count: 1 }]],
      }),
    );
    registry.mapPieces.set(
      'fixture_pr_var_actor_piece',
      makeFixturePiece(registry, 'fixture_pr_var_actor_piece', {
        size: [1, 1, 1],
        layers: [['A']],
        palette: { A: { spawn: hostileActor.id, chance: 1 } },
      }),
    );
    registry.templates.set('fixture_pr_var_actor_same', {
      id: 'fixture_pr_var_actor_same',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['BA']],
      palette: {
        B: { furniture: 'fixture_box', items: [{ item: 'fixture_pr_patch', count: 1 }] },
        A: { spawn: hostileActor.id, chance: 1 },
      },
    });
    registry.mapAssemblies.set(
      'fixture_pr_actor_asm',
      makeSingleSlotChoiceAssembly(
        'fixture_pr_actor_asm',
        [1, 1, 1],
        ['fixture_pr_var_patch_piece', 'fixture_pr_var_actor_piece'],
      ),
    );
    registry.layouts.set('site_pr_act_split', simpleLayout('site_pr_act_split', 'fixture_pr_actor_asm'));
    registry.layouts.set('site_pr_act_same', simpleLayout('site_pr_act_same', 'fixture_pr_var_actor_same'));
    const wearRepScope = new Set(['fixture_pr_rep_wear']);
    const wearKit = pileKit([{ id: 'w', item: 'fixture_pr_wearable', count: 1, condition: 1 }]);
    expect(
      checkStartReachability(
        registry,
        minimalStart('pr_as', 'site_pr_act_split', { recipes: [...wearRepScope], kit: wearKit }),
        { sites: new Set(['site_pr_act_split']), recipes: wearRepScope },
      ).executableRecipes.has('fixture_pr_rep_wear'),
    ).toBe(false);
    expect(
      checkStartReachability(
        registry,
        minimalStart('pr_ao', 'site_pr_act_same', { recipes: [...wearRepScope], kit: wearKit }),
        { sites: new Set(['site_pr_act_same']), recipes: wearRepScope },
      ).executableRecipes.has('fixture_pr_rep_wear'),
    ).toBe(true);
  });

  it('preserves explicit zero balances on exactly depleted generators and batteries across distinct consumers', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    setProgression(registry, { practicePerLevel: 10, attributes: undefined });
    putItem(registry, materialItem('fixture_ez_out'));
    putPowerDevice(registry, {
      id: 'fixture_ez_gen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 100,
      burnLitresPerGameHour: 1,
      tank: { liquid: 'gasoline', capacityLitres: 5 },
    });
    putPowerDevice(registry, {
      id: 'fixture_ez_bat_dev',
      kind: 'battery',
      priority: 0,
      capacityWh: 20,
      chargeEfficiency: 1,
      dischargeEfficiency: 1,
    });
    putPowerDevice(registry, { id: 'fixture_ez_m_dev', kind: 'consumer', priority: 1, demandWatts: 60 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_ez_gen_5m',
      power: { device: 'fixture_ez_gen_dev', fuelLitres: 5 / 60, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_ez_gen_10m',
      power: { device: 'fixture_ez_gen_dev', fuelLitres: 10 / 60, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_ez_bat',
      power: { device: 'fixture_ez_bat_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_ez_ma',
      workstation: { id: 'fixture_ez_wsa', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_ez_m_dev', fuelLitres: 0, enabled: false },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_ez_mb',
      workstation: { id: 'fixture_ez_wsb', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_ez_m_dev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_ez_job_a', 'fixture_ez_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        workstation: 'fixture_ez_wsa',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_ez_job_b', 'fixture_ez_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        workstation: 'fixture_ez_wsb',
      }),
    );
    const ezScope = new Set(['fixture_ez_job_a', 'fixture_ez_job_b']);
    const runSupply = (id: string, supplyFurn: string, stored?: number) => {
      registry.templates.set(`tpl_${id}`, {
        id: `tpl_${id}`,
        lootContext: fixtureLootContext(),
        size: [3, 1, 1],
        layers: [['SAB']],
        palette: {
          S: { furniture: supplyFurn, ...(stored === undefined ? {} : { stored }) },
          A: { furniture: 'fixture_ez_ma' },
          B: { furniture: 'fixture_ez_mb' },
        },
      });
      registry.layouts.set(`site_${id}`, simpleLayout(`site_${id}`, `tpl_${id}`));
      return checkStartReachability(registry, minimalStart(id, `site_${id}`, { recipes: [...ezScope] }), {
        sites: new Set([`site_${id}`]),
        recipes: ezScope,
      }).skills.get('crafting');
    };
    // Exact 5-minute generator fuel (5/60 L at 1 L/h) cannot serve both distinct 5m consumers; 10m succeeds.
    expect(runSupply('ez_gen_5m', 'fixture_ez_gen_5m') ?? 0).toBe(0);
    expect(runSupply('ez_gen_10m', 'fixture_ez_gen_10m')).toBe(1);
    // Exact 5-minute battery charge (5 Wh at 60W) cannot serve both distinct 5m consumers; 10 Wh succeeds.
    expect(runSupply('ez_bat_5m', 'fixture_ez_bat', 0.25) ?? 0).toBe(0);
    expect(runSupply('ez_bat_10m', 'fixture_ez_bat', 0.5)).toBe(1);
  });

  it('shares constructive operating resources, cell bins, >32 alternatives, surviving tools, and reports constructive exhaustion', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    putItem(registry, materialItem('fixture_cc_cell', { consumable: { capacity: 100 } }));
    putItem(
      registry,
      materialItem('fixture_cc_tool', {
        category: 'tool',
        tool: { qualities: { fixtureccq: 1 } },
        consumableSlot: {
          accepts: ['fixture_cc_cell'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(600),
        },
      }),
    );
    for (const id of ['fixture_cc_a', 'fixture_cc_b', 'fixture_cc_out']) {
      putItem(registry, materialItem(id, { stack: 10 }));
    }
    putPowerDevice(registry, { id: 'fixture_cc_gen', kind: 'inexhaustible', priority: 0, outputWatts: 100 });
    putPowerDevice(registry, { id: 'fixture_cc_mdev', kind: 'consumer', priority: 1, demandWatts: 150 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cc_gen_f',
      power: { device: 'fixture_cc_gen', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cc_mill_f',
      workstation: { id: 'fixture_cc_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_cc_mdev', fuelLitres: 0, enabled: false, sockets: TWO_SOCKETS },
    });
    // 2-cable topology: two separate unwired 100W 1-socket generators must BOTH wire into the 150W 2-socket mill.
    registry.templates.set('fixture_cc_g_tpl', {
      id: 'fixture_cc_g_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['G']],
      palette: { G: { furniture: 'fixture_cc_gen_f' } },
    });
    registry.templates.set('fixture_cc_m_tpl', {
      id: 'fixture_cc_m_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['M']],
      palette: { M: { furniture: 'fixture_cc_mill_f' } },
    });
    // 1. Alternatives A and B sharing 1 tool cell sufficient for only 1 run cannot produce 2 cables.
    putRecipe(
      registry,
      plainRecipe('fixture_cc_cable_alt', 'power_cable', {
        timeGameMinutes: gameMinutes(5),
        qualities: { fixtureccq: 1 },
        components: [
          [
            { item: 'fixture_cc_a', count: 1 },
            { item: 'fixture_cc_b', count: 1 },
          ],
        ],
      }),
    );
    registry.templates.set('fixture_cc_box_1cell', {
      id: 'fixture_cc_box_1cell',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: {
        B: {
          furniture: 'fixture_box',
          items: [
            { item: 'fixture_cc_tool', count: 1 },
            { item: 'fixture_cc_a', count: 1 },
            { item: 'fixture_cc_b', count: 1 },
            { item: 'fixture_cc_cell', count: 1, charge: 0.5 },
          ],
        },
      },
    });
    const makeTwoCableLayout = (id: string, boxTpl: string): SiteLayoutDef => ({
      ...simpleLayout(id, 'fixture_cc_g_tpl'),
      buildings: [
        { template: 'fixture_cc_g_tpl', position: [1, 0, 1], rotation: 0, wired: false },
        { template: 'fixture_cc_g_tpl', position: [3, 0, 1], rotation: 0, wired: false },
        { template: 'fixture_cc_m_tpl', position: [5, 0, 1], rotation: 0, wired: false },
        { template: boxTpl, position: [1, 0, 4], rotation: 0, wired: false },
      ],
    });
    registry.layouts.set('site_cc_1cell', makeTwoCableLayout('site_cc_1cell', 'fixture_cc_box_1cell'));
    const altScope = new Set(['fixture_cc_cable_alt']);
    expect(
      checkStartReachability(registry, minimalStart('cc_1', 'site_cc_1cell', { recipes: [...altScope] }), {
        sites: new Set(['site_cc_1cell']),
        recipes: altScope,
      }).operationalMachines.has('fixture_cc_mill_f'),
    ).toBe(false);

    // 2. Heterogeneous cell bins [60, 40] vs [50, 50] for 50-unit drain (constructive cables + self-disassembly sink).
    registry.templates.set('fixture_cc_box_60_40', {
      id: 'fixture_cc_box_60_40',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: {
        B: {
          furniture: 'fixture_box',
          items: [
            { item: 'fixture_cc_tool', count: 1 },
            { item: 'fixture_cc_a', count: 2 },
            { item: 'fixture_cc_cell', count: 1, charge: 0.6 },
            { item: 'fixture_cc_cell', count: 1, charge: 0.4 },
          ],
        },
      },
    });
    registry.templates.set('fixture_cc_box_50_50', {
      id: 'fixture_cc_box_50_50',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: {
        B: {
          furniture: 'fixture_box',
          items: [
            { item: 'fixture_cc_tool', count: 1 },
            { item: 'fixture_cc_a', count: 2 },
            { item: 'fixture_cc_cell', count: 1, charge: 0.5 },
            { item: 'fixture_cc_cell', count: 1, charge: 0.5 },
          ],
        },
      },
    });
    registry.layouts.set('site_cc_60_40', makeTwoCableLayout('site_cc_60_40', 'fixture_cc_box_60_40'));
    registry.layouts.set('site_cc_50_50', makeTwoCableLayout('site_cc_50_50', 'fixture_cc_box_50_50'));
    expect(
      checkStartReachability(registry, minimalStart('cc_6040', 'site_cc_60_40', { recipes: [...altScope] }), {
        sites: new Set(['site_cc_60_40']),
        recipes: altScope,
      }).operationalMachines.has('fixture_cc_mill_f'),
    ).toBe(false);
    expect(
      checkStartReachability(registry, minimalStart('cc_5050', 'site_cc_50_50', { recipes: [...altScope] }), {
        sites: new Set(['site_cc_50_50']),
        recipes: altScope,
      }).operationalMachines.has('fixture_cc_mill_f'),
    ).toBe(true);
    // Same [60, 40] vs [50, 50] cell-bin check on a self-dismantling tool sink:
    // [60, 40] builds only 1 copy (cannot self-dismantle -> flagged orphan); [50, 50] builds 2 copies (clears lint).
    putItem(
      registry,
      materialItem('fixture_cc_self_tool', {
        category: 'tool',
        tool: { qualities: { fixtureccself: 1 } },
        disassembly: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: { fixtureccself: 1 },
          yields: [{ item: 'fixture_cc_out', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
        },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cc_craft_self', 'fixture_cc_self_tool', {
        timeGameMinutes: gameMinutes(5),
        qualities: { fixtureccq: 1 },
        components: [[{ item: 'fixture_cc_a', count: 1 }]],
      }),
    );
    const selfSinkScope = new Set(['fixture_cc_craft_self']);
    const sink6040 = checkStartReachability(
      registry,
      minimalStart('cc_s6040', 'site_cc_60_40', { recipes: [...selfSinkScope] }),
      { sites: new Set(['site_cc_60_40']), recipes: selfSinkScope },
    );
    expect(checkSourceSinkLints(registry, sink6040, { recipes: selfSinkScope }).map(({ path }) => path)).toContain(
      'items:fixture_cc_self_tool',
    );
    const sink5050 = checkStartReachability(
      registry,
      minimalStart('cc_s5050', 'site_cc_50_50', { recipes: [...selfSinkScope] }),
      { sites: new Set(['site_cc_50_50']), recipes: selfSinkScope },
    );
    expect(checkSourceSinkLints(registry, sink5050, { recipes: selfSinkScope }).map(({ path }) => path)).not.toContain(
      'items:fixture_cc_self_tool',
    );

    // 3. Recipe with 33 alternatives where only alternative #33 has 2 copies passes without silent cutoff.
    const alts33: { item: string; count: number }[] = [];
    const kit33: { id: string; item: string; count: number }[] = [];
    for (let i = 1; i <= 33; i += 1) {
      const id = `fixture_cc_alt_${String(i).padStart(2, '0')}`;
      putItem(registry, materialItem(id, { stack: 10 }));
      alts33.push({ item: id, count: 1 });
      kit33.push({ id: `k_${i}`, item: id, count: i === 33 ? 2 : 1 });
    }
    putRecipe(
      registry,
      plainRecipe('fixture_cc_33alt', 'power_cable', {
        components: [alts33],
      }),
    );
    registry.templates.set('fixture_cc_empty_box', {
      id: 'fixture_cc_empty_box',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    registry.layouts.set('site_cc_33', makeTwoCableLayout('site_cc_33', 'fixture_cc_empty_box'));
    const scope33 = new Set(['fixture_cc_33alt']);
    const res33 = checkStartReachability(
      registry,
      minimalStart('cc_33', 'site_cc_33', { recipes: [...scope33], kit: pileKit(kit33) }),
      { sites: new Set(['site_cc_33']), recipes: scope33 },
    );
    expect(res33.operationalMachines.has('fixture_cc_mill_f')).toBe(true);
    expect(res33.unproven).toEqual([]);

    // 4. Surviving tool consumed by another operation in the constructive chain requires a second copy.
    putItem(
      registry,
      materialItem('fixture_cc_surv_tool', { category: 'tool', tool: { qualities: { fixturesurvq: 1 } } }),
    );
    putItem(registry, materialItem('fixture_cc_inter', { stack: 10 }));
    putRecipe(
      registry,
      plainRecipe('fixture_cc_make_inter', 'fixture_cc_inter', {
        components: [[{ item: 'fixture_cc_surv_tool', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cc_use_inter', 'fixture_cc_out', {
        qualities: { fixturesurvq: 1 },
        components: [[{ item: 'fixture_cc_inter', count: 1 }]],
      }),
    );
    const survScope = new Set(['fixture_cc_make_inter', 'fixture_cc_use_inter']);
    expect(
      checkStartReachability(
        registry,
        minimalStart('cc_surv_1', 'site_cc_33', {
          recipes: [...survScope],
          kit: pileKit([{ id: 'st', item: 'fixture_cc_surv_tool', count: 1 }]),
        }),
        { ...noWorld, recipes: survScope },
      ).executableRecipes.has('fixture_cc_use_inter'),
    ).toBe(false);
    expect(
      checkStartReachability(
        registry,
        minimalStart('cc_surv_2', 'site_cc_33', {
          recipes: [...survScope],
          kit: pileKit([{ id: 'st', item: 'fixture_cc_surv_tool', count: 2 }]),
        }),
        { ...noWorld, recipes: survScope },
      ).executableRecipes.has('fixture_cc_use_inter'),
    ).toBe(true);

    // 5. Genuine constructive-exhaustion regression: 7 disjoint 3-budget odd-hole gadgets where each triangle has
    // 3 1-roll budgets ({x0,x1}, {x1,x2}, {x2,x0}) and crafting `fixture_exh_mid` needs 2 of any x_j.
    // Integer max = 7 (at most 1 pair per triangle), LP dual UB = 7 * 1.5 = 10.5 >= 8, so requiring 8
    // forces DFS to hit `packages/engine/src/core/reachabilityConstructive.ts`, `MAX_CONSTRUCTIVE_STATES` and surface `unproven-constructive-bound`.
    putItem(registry, materialItem('fixture_exh_mid', { stack: 20 }));
    putItem(registry, materialItem('fixture_exh_fin'));
    const exhRecipes = new Set<string>(['fixture_exh_final']);
    const exhPalette: Record<string, { furniture: string; loot: string }> = {};
    const exhRow: string[] = [];
    let symCode = 65;
    for (let k = 0; k < 7; k += 1) {
      const xIds = [0, 1, 2].map((j) => `fixture_exh_x_${k}_${j}`);
      for (const xId of xIds) {
        putItem(registry, materialItem(xId, { stack: 10 }));
        registry.itemEconomy.set(xId, { id: xId, ...fixtureEconomy(), notLoot: false });
        const recId = `fixture_exh_rec_${xId}`;
        putRecipe(
          registry,
          plainRecipe(recId, 'fixture_exh_mid', {
            components: [[{ item: xId, count: 2 }]],
          }),
        );
        exhRecipes.add(recId);
      }
      for (let e = 0; e < 3; e += 1) {
        const tblId = `fixture_exh_tbl_${k}_${e}`;
        putLoot(registry, {
          id: tblId,
          rolls: [1, 1],
          entries: [
            { id: 'u', item: xIds[e]!, weight: 1 },
            { id: 'v', item: xIds[(e + 1) % 3]!, weight: 1 },
          ],
        });
        const sym = String.fromCharCode(symCode);
        symCode += 1;
        exhRow.push(sym);
        exhPalette[sym] = { furniture: 'fixture_box', loot: tblId };
      }
    }
    putRecipe(
      registry,
      plainRecipe('fixture_exh_final', 'fixture_exh_fin', {
        components: [[{ item: 'fixture_exh_mid', count: 8 }]],
      }),
    );
    registry.templates.set('fixture_exh_tpl', {
      id: 'fixture_exh_tpl',
      lootContext: fixtureLootContext(),
      size: [exhRow.length, 1, 1],
      layers: [[exhRow.join('')]],
      palette: exhPalette,
    });
    registry.layouts.set('site_exh', simpleLayout('site_exh', 'fixture_exh_tpl'));
    const exhRes = checkStartReachability(registry, minimalStart('cc_exh', 'site_exh', { recipes: [...exhRecipes] }), {
      sites: new Set(['site_exh']),
      recipes: exhRecipes,
    });
    expect(exhRes.executableRecipes.has('fixture_exh_final')).toBe(false);
    expect(exhRes.unproven).toContainEqual(expect.objectContaining({ code: 'unproven-constructive-bound' }));
  });

  it('searches compatible constructible power bundles, simulates load-bearing relays, and catches full-storage solar restarts', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    for (const id of ['fixture_pw_tok', 'fixture_pw_out']) {
      putItem(registry, materialItem(id, { stack: 10 }));
    }
    putItem(
      registry,
      materialItem('fixture_pw_gas_jug', {
        vessel: {
          capacityMicrolitres: 100_000,
          accepts: ['gasoline'],
          initialContents: { kind: 'filled', liquid: 'gasoline', volumeMicrolitres: 100_000 },
          pour: { incrementMicrolitres: 50_000, microlitresPerSimSecond: 50_000 },
        },
      }),
    );
    // 1. Competing constructible producers: 1 token crafts EITHER 200W GenA OR 200W GenB -> 300W machine fails; 2 pass.
    putPowerDevice(registry, { id: 'fixture_pw_200a_dev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_pw_200b_dev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_pw_300m_dev', kind: 'consumer', priority: 1, demandWatts: 300 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pw_gen_a',
      power: { device: 'fixture_pw_200a_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pw_gen_b',
      power: { device: 'fixture_pw_200b_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pw_mill_300',
      workstation: { id: 'fixture_pw_ws300', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_pw_300m_dev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_pw_craft_a', 'fixture_pw_out', {
        result: { entity: 'fixture_pw_gen_a', count: 1 },
        placementReviewOrder: 'spot-first',
        components: [[{ item: 'fixture_pw_tok', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_pw_craft_b', 'fixture_pw_out', {
        result: { entity: 'fixture_pw_gen_b', count: 1 },
        placementReviewOrder: 'spot-first',
        components: [[{ item: 'fixture_pw_tok', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_pw_300_tpl', {
      id: 'fixture_pw_300_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['M']],
      palette: { M: { furniture: 'fixture_pw_mill_300' } },
    });
    registry.layouts.set('site_pw_300', simpleLayout('site_pw_300', 'fixture_pw_300_tpl'));
    const compScope = new Set(['fixture_pw_craft_a', 'fixture_pw_craft_b']);
    expect(
      checkStartReachability(
        registry,
        minimalStart('pw_1tok', 'site_pw_300', {
          recipes: [...compScope],
          kit: pileKit([{ id: 't', item: 'fixture_pw_tok', count: 1 }]),
        }),
        { sites: new Set(['site_pw_300']), recipes: compScope },
      ).operationalMachines.has('fixture_pw_mill_300'),
    ).toBe(false);
    expect(
      checkStartReachability(
        registry,
        minimalStart('pw_2tok', 'site_pw_300', {
          recipes: [...compScope],
          kit: pileKit([{ id: 't', item: 'fixture_pw_tok', count: 2 }]),
        }),
        { sites: new Set(['site_pw_300']), recipes: compScope },
      ).operationalMachines.has('fixture_pw_mill_300'),
    ).toBe(true);

    // 2. Unnecessary fuel burn & craft cost spending generator fuel:
    // GenLow (0.5 L/h) vs GenHigh (5 L/h) on 100W machine with 0.1 L fuel -> selecting GenLow alone gives 12m (>10m)!
    putPowerDevice(registry, {
      id: 'fixture_pw_low_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 200,
      burnLitresPerGameHour: 0.5,
      tank: { liquid: 'gasoline', capacityLitres: 5 },
    });
    putPowerDevice(registry, {
      id: 'fixture_pw_high_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 200,
      burnLitresPerGameHour: 5,
      tank: { liquid: 'gasoline', capacityLitres: 5 },
    });
    putPowerDevice(registry, { id: 'fixture_pw_100m_dev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pw_gen_low',
      power: { device: 'fixture_pw_low_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pw_gen_high',
      power: { device: 'fixture_pw_high_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pw_mill_100',
      workstation: { id: 'fixture_pw_ws100', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_pw_100m_dev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_pw_craft_low', 'fixture_pw_out', {
        result: { entity: 'fixture_pw_gen_low', count: 1 },
        placementReviewOrder: 'spot-first',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_pw_craft_high', 'fixture_pw_out', {
        result: { entity: 'fixture_pw_gen_high', count: 1 },
        placementReviewOrder: 'spot-first',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_pw_job_10m', 'fixture_pw_out', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_pw_ws100',
      }),
    );
    registry.templates.set('fixture_pw_100_tpl', {
      id: 'fixture_pw_100_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['M']],
      palette: { M: { furniture: 'fixture_pw_mill_100' } },
    });
    registry.layouts.set('site_pw_100', simpleLayout('site_pw_100', 'fixture_pw_100_tpl'));
    const burnScope = new Set(['fixture_pw_craft_low', 'fixture_pw_craft_high', 'fixture_pw_job_10m']);
    expect(
      checkStartReachability(
        registry,
        minimalStart('pw_low_only', 'site_pw_100', {
          recipes: [...burnScope],
          kit: pileKit([{ id: 'j', item: 'fixture_pw_gas_jug', count: 1 }]),
        }),
        { sites: new Set(['site_pw_100']), recipes: burnScope },
      ).executableRecipes.has('fixture_pw_job_10m'),
    ).toBe(true);

    // Craft cost spending generator fuel: crafting GenLow consumes 0.1 L gasoline -> with 2 jugs (0.2 L total),
    // only 0.1 L residual remains (12m at 0.5 L/h): 10m job passes, 20m job fails!
    registry.recipes.get('fixture_pw_craft_low')!.components = [[{ liquid: 'gasoline', volumeMicrolitres: 100_000 }]];
    putRecipe(
      registry,
      plainRecipe('fixture_pw_job_20m', 'fixture_pw_out', {
        timeGameMinutes: gameMinutes(20),
        workstation: 'fixture_pw_ws100',
      }),
    );
    const fuelCostScope = new Set(['fixture_pw_craft_low', 'fixture_pw_job_10m', 'fixture_pw_job_20m']);
    const fuelCostRes = checkStartReachability(
      registry,
      minimalStart('pw_fuel_cost', 'site_pw_100', {
        recipes: [...fuelCostScope],
        kit: pileKit([
          { id: 'j1', item: 'fixture_pw_gas_jug', count: 1 },
          { id: 'j2', item: 'fixture_pw_gas_jug', count: 1 },
        ]),
      }),
      { sites: new Set(['site_pw_100']), recipes: fuelCostScope },
    );
    expect(fuelCostRes.executableRecipes.has('fixture_pw_job_10m')).toBe(true);
    expect(fuelCostRes.executableRecipes.has('fixture_pw_job_20m')).toBe(false);

    // 3. Load-bearing relay required for topology contributes its electrical demand (9W < 10W fails; inert relay passes).
    const ThreeSockets = [...ONE_SOCKET, ...ONE_SOCKET, ...ONE_SOCKET];
    putPowerDevice(registry, { id: 'fixture_rl_5w_dev', kind: 'inexhaustible', priority: 0, outputWatts: 5 });
    putPowerDevice(registry, { id: 'fixture_rl_10w_dev', kind: 'consumer', priority: 2, demandWatts: 10 });
    putPowerDevice(registry, { id: 'fixture_rl_1w_dev', kind: 'consumer', priority: 1, demandWatts: 1 });
    putPowerDevice(registry, { id: 'fixture_rl_inert_dev', kind: 'switch', priority: 1 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_rl_gen5',
      power: { device: 'fixture_rl_5w_dev', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_rl_target10',
      workstation: { id: 'fixture_rl_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_rl_10w_dev', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_rl_load_relay',
      power: { device: 'fixture_rl_1w_dev', fuelLitres: 0, enabled: true, sockets: ThreeSockets },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_rl_inert_relay',
      power: { device: 'fixture_rl_inert_dev', fuelLitres: 0, enabled: true, sockets: ThreeSockets },
    });
    const evalRelay = (relayFurn: string) =>
      evaluatePowerState({
        registry,
        index: buildStaticIndex(registry),
        powerWorld: {
          nodes: [
            { id: 'g1', furniture: 'fixture_rl_gen5', grid: undefined, storedShare: 0 },
            { id: 'g2', furniture: 'fixture_rl_gen5', grid: undefined, storedShare: 0 },
            { id: 'r1', furniture: relayFurn, grid: undefined, storedShare: 0 },
            { id: 't1', furniture: 'fixture_rl_target10', grid: undefined, storedShare: 0 },
          ],
          wiredGrids: new Set(),
        },
        craftableEntities: new Set(),
        reachableItems: new Set(['power_cable']),
        filledLiquids: new Set(),
        skills: new Map(),
        canMeetQualities: () => true,
        directCableCount: 3,
        cableCount: 3,
        directLiquidVolumeMicrolitres: new Map(),
        liquidVolumeMicrolitres: new Map(),
      });
    expect(evalRelay('fixture_rl_load_relay').operationalMachines.has('fixture_rl_target10')).toBe(false);
    expect(evalRelay('fixture_rl_inert_relay').operationalMachines.has('fixture_rl_target10')).toBe(true);

    // 4. Full-storage restart invalidates solar infinity:
    // 6h phases, 30W day solar, 5W machine, enabled higher-priority 31W competitor, empty 300 Wh battery (eff 1).
    registry.dayCycle = undefined;
    putPowerDevice(registry, {
      id: 'fixture_sr_solar_dev',
      kind: 'solar',
      priority: 0,
      outputWatts: { night: 0, dawn: 0, day: 30, dusk: 0 },
    });
    putPowerDevice(registry, {
      id: 'fixture_sr_bat_dev',
      kind: 'battery',
      priority: 0,
      capacityWh: 300,
      chargeEfficiency: 1,
      dischargeEfficiency: 1,
    });
    putPowerDevice(registry, { id: 'fixture_sr_comp_dev', kind: 'consumer', priority: 1, demandWatts: 31 });
    putPowerDevice(registry, { id: 'fixture_sr_mill_dev', kind: 'consumer', priority: 2, demandWatts: 5 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sr_solar',
      power: { device: 'fixture_sr_solar_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sr_bat',
      power: { device: 'fixture_sr_bat_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sr_comp',
      power: { device: 'fixture_sr_comp_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sr_mill',
      workstation: { id: 'fixture_sr_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_sr_mill_dev', fuelLitres: 0, enabled: false },
    });
    const evalSolarRestart = (withCompetitor: boolean) => {
      const nodes: StaticPowerNode[] = [
        { id: 's', furniture: 'fixture_sr_solar', grid: 'g', storedShare: 0 },
        { id: 'b', furniture: 'fixture_sr_bat', grid: 'g', storedShare: 0 },
        { id: 'm', furniture: 'fixture_sr_mill', grid: 'g', storedShare: 0 },
        ...(withCompetitor ? [{ id: 'c', furniture: 'fixture_sr_comp', grid: 'g', storedShare: 0 }] : []),
      ];
      return evaluatePowerState({
        registry,
        index: buildStaticIndex(registry),
        powerWorld: { nodes, wiredGrids: new Set(['g']) },
        craftableEntities: new Set(),
        reachableItems: new Set(),
        filledLiquids: new Set(),
        skills: new Map(),
        canMeetQualities: () => true,
        directCableCount: 0,
        cableCount: 0,
        directLiquidVolumeMicrolitres: new Map(),
        liquidVolumeMicrolitres: new Map(),
      });
    };
    const withCompCover = evalSolarRestart(true).maxCoverGameSecondsByFurniture.get('fixture_sr_mill')!;
    expect(withCompCover).toBeGreaterThan(0);
    expect(Number.isFinite(withCompCover)).toBe(true);
    expect(evalSolarRestart(false).maxCoverGameSecondsByFurniture.get('fixture_sr_mill')).toBe(
      Number.POSITIVE_INFINITY,
    );
  });

  it('preserves optimistic skill upper bounds, incidental spent-case shots, mixed-ammo suppressor wear, and authored terrain surfaces', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    setProgression(registry, { practicePerLevel: 10, attributes: undefined });

    // 1. Multi-row variant summing: one variant with TWO separate containers each holding 1 token + sibling variant
    // with 1 token and another relevant item must NOT underestimate 1+1 as max(1,1)=1 and prune the 10m goal.
    for (const id of ['fixture_sk_tok', 'fixture_sk_alt', 'fixture_sk_out']) {
      putItem(registry, materialItem(id, { stack: 10 }));
    }
    putRecipe(
      registry,
      plainRecipe('fixture_sk_5m', 'fixture_sk_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_sk_tok', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_sk_alt_rec', 'fixture_sk_out', {
        timeGameMinutes: gameMinutes(1),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_sk_alt', count: 1 }]],
      }),
    );
    registry.mapPieces.set(
      'fixture_sk_var_two_boxes_piece',
      makeFixturePiece(registry, 'fixture_sk_var_two_boxes_piece', {
        size: [2, 1, 1],
        layers: [['AB']],
        palette: {
          A: { furniture: 'fixture_box', items: [{ item: 'fixture_sk_tok', count: 1 }] },
          B: { furniture: 'fixture_box', items: [{ item: 'fixture_sk_tok', count: 1 }] },
        },
      }),
    );
    registry.mapPieces.set(
      'fixture_sk_var_other_piece',
      makeFixturePiece(registry, 'fixture_sk_var_other_piece', {
        size: [2, 1, 1],
        layers: [['B.']],
        palette: {
          B: {
            furniture: 'fixture_box',
            items: [
              { item: 'fixture_sk_tok', count: 1 },
              { item: 'fixture_sk_alt', count: 1 },
            ],
          },
        },
      }),
    );
    registry.mapAssemblies.set(
      'fixture_sk_asm',
      makeSingleSlotChoiceAssembly(
        'fixture_sk_asm',
        [2, 1, 1],
        ['fixture_sk_var_two_boxes_piece', 'fixture_sk_var_other_piece'],
      ),
    );
    registry.layouts.set('site_sk_var', simpleLayout('site_sk_var', 'fixture_sk_asm'));
    const varScope = new Set(['fixture_sk_5m', 'fixture_sk_alt_rec']);
    expect(
      checkStartReachability(registry, minimalStart('sk_var', 'site_sk_var', { recipes: [...varScope] }), {
        sites: new Set(['site_sk_var']),
        recipes: varScope,
      }).skills.get('crafting'),
    ).toBe(1);

    // 2. Two independently powered stations sharing the same workstation ID can run consecutive 5m crafts (10m total).
    putPowerDevice(registry, {
      id: 'fixture_sk_gen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 100,
      burnLitresPerGameHour: 1,
      tank: { liquid: 'gasoline', capacityLitres: 5 },
    });
    putPowerDevice(registry, { id: 'fixture_sk_m_dev', kind: 'consumer', priority: 1, demandWatts: 50 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sk_gen5',
      power: { device: 'fixture_sk_gen_dev', fuelLitres: 5 / 60, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sk_mill_a',
      workstation: { id: 'fixture_sk_shared_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_sk_m_dev', fuelLitres: 0, enabled: false },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sk_mill_b',
      workstation: { id: 'fixture_sk_shared_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_sk_m_dev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_sk_ws_5m', 'fixture_sk_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        workstation: 'fixture_sk_shared_ws',
      }),
    );
    registry.templates.set('fixture_sk_grid_a', {
      id: 'fixture_sk_grid_a',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_sk_gen5' }, M: { furniture: 'fixture_sk_mill_a' } },
    });
    registry.templates.set('fixture_sk_grid_b', {
      id: 'fixture_sk_grid_b',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_sk_gen5' }, M: { furniture: 'fixture_sk_mill_b' } },
    });
    registry.layouts.set('site_sk_dual_ws', {
      ...simpleLayout('site_sk_dual_ws', 'fixture_sk_grid_a'),
      buildings: [
        { template: 'fixture_sk_grid_a', position: [1, 0, 1], rotation: 0, grid: 'grid_a' },
        { template: 'fixture_sk_grid_b', position: [1, 0, 4], rotation: 0, grid: 'grid_b' },
      ],
    });
    const dualWsScope = new Set(['fixture_sk_ws_5m']);
    expect(
      checkStartReachability(registry, minimalStart('sk_dws', 'site_sk_dual_ws', { recipes: [...dualWsScope] }), {
        sites: new Set(['site_sk_dual_ws']),
        recipes: dualWsScope,
      }).skills.get('crafting'),
    ).toBe(1);

    // 3. Incidental firearm shots producing spent cases with ZERO firearm practice:
    // 1 cartridge + 2 compatible guns satisfies 1 spent case (-> lvl 1) but NOT 2 spent cases (-> lvl 0).
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    const firearmsSkill = [...registry.skills.values()].find((s) => s.capability === 'firearmsCombat')!;
    registry.skills.set(firearmsSkill.id, {
      ...structuredClone(firearmsSkill),
      training: {
        ...structuredClone(firearmsSkill.training!),
        activities: {
          ...structuredClone(firearmsSkill.training!.activities),
          readying: { practicePerSimSecond: simRate(0), tier: 1 },
          handling: { practice: 0, tier: 1 },
          attachment: { practice: 0, tier: 1 },
          shot: { practice: 0, tier: 1 },
          hit: { practice: 0, tier: 1 },
        },
      },
    });
    const rev = registry.items.get('revolver_357')!;
    registry.items.set('fixture_sk_rev_b', { ...structuredClone(rev), id: 'fixture_sk_rev_b' });
    const revCase = spentCaseId(buildStaticIndex(registry).firearmCalibre.get('revolver_357')!);
    putRecipe(
      registry,
      plainRecipe('fixture_sk_case_1', 'fixture_sk_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: revCase, count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_sk_case_2', 'fixture_sk_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: revCase, count: 2 }]],
      }),
    );
    const twoGunsKit = pileKit([
      { id: 'g1', item: 'revolver_357', count: 1 },
      { id: 'g2', item: 'fixture_sk_rev_b', count: 1 },
      { id: 'a1', item: 'cartridge_357_h_magnum', count: 1 },
    ]);
    expect(
      checkStartReachability(
        registry,
        minimalStart('sk_case_1', 'city', { recipes: ['fixture_sk_case_1'], kit: twoGunsKit }),
        { ...noWorld, recipes: new Set(['fixture_sk_case_1']) },
      ).skills.get('crafting'),
    ).toBe(1);
    expect(
      checkStartReachability(
        registry,
        minimalStart('sk_case_2', 'city', { recipes: ['fixture_sk_case_2'], kit: twoGunsKit }),
        { ...noWorld, recipes: new Set(['fixture_sk_case_2']) },
      ).skills.get('crafting') ?? 0,
    ).toBe(0);

    // 4. Mixed compatible ammunition & mutually exclusive ammunition for suppressor wear (both admission and training):
    const sup = registry.items.get('real_suppressor')!;
    const supRep = plainRecipe('fixture_sk_sup3_rep', 'real_suppressor', {
      kind: 'repair',
      repair: { amount: 0.2, perSkill: 0, skill: 'crafting' },
      timeGameMinutes: gameMinutes(5),
      skills: { crafting: 0 },
      components: [],
    });
    putRecipe(registry, supRep);
    // Tune wearPerShot directly on this isolated registry's suppressor so exactly 3 shots cross the repair ceiling.
    const targetCeiling = repairCeiling(registry, supRep);
    const tunedWear = (1 - targetCeiling) / 2.5;
    if (sup.firearmAttachmentEffects?.kind !== 'suppressor') {
      throw new Error('Expected suppressor attachment effects');
    }
    sup.firearmAttachmentEffects.wearPerShot = tunedWear;
    const supIdx = buildStaticIndex(registry);
    const rifleId = supIdx.firearmsAcceptingAttachment.get('real_suppressor')![0]!;
    const cal = supIdx.firearmCalibre.get(rifleId)!;
    const magId = supIdx.magazinesByCalibre.get(cal)?.[0];
    const baseAmmoId = supIdx.ammoByCalibre.get(cal)![0]!;
    const baseAmmo = registry.items.get(baseAmmoId)!;
    const ammoA = { ...structuredClone(baseAmmo), id: 'fixture_sk_ammo_a' };
    const ammoB = { ...structuredClone(baseAmmo), id: 'fixture_sk_ammo_b' };
    registry.items.set(ammoA.id, ammoA);
    registry.items.set(ammoB.id, ammoB);
    registry.itemEconomy.set(ammoA.id, { id: ammoA.id, ...fixtureEconomy(), notLoot: false });
    registry.itemEconomy.set(ammoB.id, { id: ammoB.id, ...fixtureEconomy(), notLoot: false });
    const sup3Scope = new Set(['fixture_sk_sup3_rep']);
    // Positive control: 2 rounds of ammo A + 1 round of compatible ammo B = 3 shots -> admission + crafting lvl 1.
    const mixedAmmoRes = checkStartReachability(
      registry,
      minimalStart('sk_sup_mix', 'city', {
        recipes: [...sup3Scope],
        kit: pileKit([
          { id: 'g', item: rifleId, count: 1 },
          ...(magId ? [{ id: 'm', item: magId, count: 1 }] : []),
          { id: 's', item: 'real_suppressor', count: 1, condition: 1 },
          { id: 'aa', item: 'fixture_sk_ammo_a', count: 2 },
          { id: 'ab', item: 'fixture_sk_ammo_b', count: 1 },
        ]),
      }),
      { ...noWorld, recipes: sup3Scope },
    );
    expect(mixedAmmoRes.executableRecipes.has('fixture_sk_sup3_rep')).toBe(true);
    expect(mixedAmmoRes.skills.get('crafting')).toBe(1);
    // Negative control: single loot roll yields EITHER 2 rounds of ammo A OR 2 rounds of ammo B (marginal sum 4 >= 3,
    // but neither branch reaches 3) -> rejected in BOTH admission and training!
    putLoot(registry, {
      id: 'fixture_sk_excl_ammo',
      rolls: [1, 1],
      entries: [
        { id: 'a', item: 'fixture_sk_ammo_a', weight: 1, count: [2, 2] },
        { id: 'b', item: 'fixture_sk_ammo_b', weight: 1, count: [2, 2] },
      ],
    });
    registry.templates.set('fixture_sk_ammo_tpl', {
      id: 'fixture_sk_ammo_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box', loot: 'fixture_sk_excl_ammo' } },
    });
    registry.layouts.set('site_sk_ammo_excl', simpleLayout('site_sk_ammo_excl', 'fixture_sk_ammo_tpl'));
    const exclAmmoRes = checkStartReachability(
      registry,
      minimalStart('sk_sup_excl', 'site_sk_ammo_excl', {
        recipes: [...sup3Scope],
        kit: pileKit([
          { id: 'g', item: rifleId, count: 1 },
          ...(magId ? [{ id: 'm', item: magId, count: 1 }] : []),
          { id: 's', item: 'real_suppressor', count: 1, condition: 1 },
        ]),
      }),
      { sites: new Set(['site_sk_ammo_excl']), recipes: sup3Scope },
    );
    expect(exclAmmoRes.executableRecipes.has('fixture_sk_sup3_rep')).toBe(false);
    expect(exclAmmoRes.skills.get('crafting') ?? 0).toBe(0);

    // 5. Authored layout paving and track terrain surfaces supply valid cutting sinks and repair targets.
    const customMatId = 'fixture_custom_surf_mat';
    const baseMat = registry.blockMaterials.values().next().value!;
    registry.blockMaterials.set(customMatId, {
      ...structuredClone(baseMat),
      id: customMatId,
      breakable: true,
      durability: 100,
      minimumStrength: 0.005,
      resistance: Object.fromEntries(Object.keys(baseMat.resistance).map((k) => [k, 0])),
      rubble: [],
    });
    const customBlockId = 'fixture_custom_paving_block';
    const baseBlock = registry.blocks.find((b) => b.solid)!;
    const customBlock = { ...structuredClone(baseBlock), id: customBlockId, material: customMatId };
    registry.blocks.push(customBlock);
    registry.blockIds.set(customBlockId, registry.blocks.length - 1);
    const baseCut = registry.items.get('blowtorch')!.tool!.cut!;
    putItem(
      registry,
      materialItem('fixture_sk_custom_cutter', {
        category: 'tool',
        tool: { qualities: {}, cut: { ...baseCut, strength: 0.01 } },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_sk_rep_paving', 'fixture_sk_out', {
        kind: 'repair',
        repair: { block: customBlockId, amount: 0.2, perSkill: 0, skill: 'crafting' },
      }),
    );
    registry.templates.set('fixture_sk_empty_surf', {
      id: 'fixture_sk_empty_surf',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['.']],
      palette: {},
    });
    // Without the custom paving/track surface: repair recipe fails and low-strength cutter has no cuttable sink.
    registry.layouts.set('site_sk_no_surf', simpleLayout('site_sk_no_surf', 'fixture_sk_empty_surf'));
    // With custom paving surface only: repair recipe executes and cutter clears cutting-sink check.
    registry.layouts.set(
      'site_sk_paving_surf',
      simpleLayout('site_sk_paving_surf', 'fixture_sk_empty_surf', {
        paving: [{ rect: { x0: 0, z0: 0, x1: 4, z1: 4 }, surface: customBlockId }],
      }),
    );
    // With custom track surface only: repair recipe also executes and cutter clears cutting-sink check.
    registry.layouts.set(
      'site_sk_track_surf',
      simpleLayout('site_sk_track_surf', 'fixture_sk_empty_surf', {
        tracks: [
          {
            points: [
              [0, 0],
              [4, 4],
            ],
            width: 2,
            surface: customBlockId,
          },
        ],
      }),
    );
    const surfScope = new Set(['fixture_sk_rep_paving']);
    const cutterKit = pileKit([{ id: 'ct', item: 'fixture_sk_custom_cutter', count: 1 }]);
    const noSurfRes = checkStartReachability(
      registry,
      minimalStart('sk_ns', 'site_sk_no_surf', { recipes: [...surfScope], kit: cutterKit }),
      {
        sites: new Set(['site_sk_no_surf']),
        recipes: surfScope,
      },
    );
    expect(noSurfRes.executableRecipes.has('fixture_sk_rep_paving')).toBe(false);
    expect(checkSourceSinkLints(registry, noSurfRes, { recipes: surfScope }).map(({ path }) => path)).toContain(
      'items:fixture_sk_custom_cutter',
    );
    const pavingRes = checkStartReachability(
      registry,
      minimalStart('sk_ps', 'site_sk_paving_surf', { recipes: [...surfScope], kit: cutterKit }),
      { sites: new Set(['site_sk_paving_surf']), recipes: surfScope },
    );
    expect(pavingRes.executableRecipes.has('fixture_sk_rep_paving')).toBe(true);
    expect(checkSourceSinkLints(registry, pavingRes, { recipes: surfScope }).map(({ path }) => path)).not.toContain(
      'items:fixture_sk_custom_cutter',
    );
    const trackRes = checkStartReachability(
      registry,
      minimalStart('sk_ts', 'site_sk_track_surf', { recipes: [...surfScope], kit: cutterKit }),
      {
        sites: new Set(['site_sk_track_surf']),
        recipes: surfScope,
      },
    );
    expect(trackRes.executableRecipes.has('fixture_sk_rep_paving')).toBe(true);
    expect(checkSourceSinkLints(registry, trackRes, { recipes: surfScope }).map(({ path }) => path)).not.toContain(
      'items:fixture_sk_custom_cutter',
    );
  });

  it('guides nested sub-roll deficits across genuinely competing reachable branches', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_opt_out'));
    putItem(registry, materialItem('fixture_opt_precursor'));
    putItem(
      registry,
      materialItem('fixture_opt_jug', {
        vessel: {
          capacityMicrolitres: 1_000_000,
          accepts: ['gasoline'],
          initialContents: { kind: 'filled', liquid: 'gasoline', volumeMicrolitres: 1_000_000 },
        },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_opt_med_jug', {
        vessel: {
          capacityMicrolitres: 100_000,
          accepts: ['gasoline'],
          initialContents: { kind: 'filled', liquid: 'gasoline', volumeMicrolitres: 100_000 },
        },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_opt_tiny_jug', {
        vessel: {
          capacityMicrolitres: 50_000,
          accepts: ['gasoline'],
          initialContents: { kind: 'filled', liquid: 'gasoline', volumeMicrolitres: 50_000 },
        },
      }),
    );
    for (const id of ['fixture_opt_jug', 'fixture_opt_med_jug', 'fixture_opt_tiny_jug', 'fixture_opt_precursor']) {
      registry.itemEconomy.set(id, { id, ...fixtureEconomy(), notLoot: false });
    }
    // Both competing branches enter the constructive cone and are independently executable (direct 50 mL jug and
    // 1-precursor -> 100 mL synthesized jug), while neither alone covers the 500 mL job.
    putRecipe(
      registry,
      plainRecipe('fixture_opt_synth_fuel', 'fixture_opt_med_jug', {
        components: [[{ item: 'fixture_opt_precursor', count: 1 }]],
      }),
    );
    putLoot(registry, {
      id: 'fixture_opt_leaf',
      rolls: [1, 1],
      entries: [
        { id: 't', item: 'fixture_opt_tiny_jug', weight: 10 },
        { id: 'p', item: 'fixture_opt_precursor', weight: 10 },
        { id: 'j', item: 'fixture_opt_jug', weight: 1 },
      ],
    });
    putLoot(registry, {
      id: 'fixture_opt_mid',
      rolls: [1, 1],
      entries: [
        { id: 't', item: 'fixture_opt_tiny_jug', weight: 10 },
        { id: 'p', item: 'fixture_opt_precursor', weight: 10 },
        { id: 'l', table: 'fixture_opt_leaf', weight: 1 },
      ],
    });
    putLoot(registry, {
      id: 'fixture_opt_outer',
      rolls: [1, 1],
      entries: [
        { id: 't', item: 'fixture_opt_tiny_jug', weight: 10 },
        { id: 'p', item: 'fixture_opt_precursor', weight: 10 },
        { id: 'm', table: 'fixture_opt_mid', weight: 1 },
      ],
    });
    putPowerDevice(registry, {
      id: 'fixture_opt_gen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 200,
      burnLitresPerGameHour: 1,
      tank: { liquid: 'gasoline', capacityLitres: 5 },
    });
    putPowerDevice(registry, { id: 'fixture_opt_mill_dev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_opt_gen',
      power: { device: 'fixture_opt_gen_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_opt_mill',
      workstation: { id: 'fixture_opt_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_opt_mill_dev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_opt_job', 'fixture_opt_out', {
        timeGameMinutes: gameMinutes(30),
        workstation: 'fixture_opt_ws',
      }),
    );
    registry.templates.set('fixture_opt_nested_tpl', {
      id: 'fixture_opt_nested_tpl',
      lootContext: fixtureLootContext(),
      size: [3, 1, 1],
      layers: [['GML']],
      palette: {
        G: { furniture: 'fixture_opt_gen' },
        M: { furniture: 'fixture_opt_mill' },
        L: { furniture: 'fixture_box', loot: 'fixture_opt_outer' },
      },
    });
    registry.layouts.set('site_opt_nested', simpleLayout('site_opt_nested', 'fixture_opt_nested_tpl'));
    const nestedScope = new Set(['fixture_opt_synth_fuel', 'fixture_opt_job']);
    const nestedRes = checkStartReachability(
      registry,
      minimalStart('opt_nested', 'site_opt_nested', { recipes: [...nestedScope] }),
      { sites: new Set(['site_opt_nested']), recipes: nestedScope },
    );
    expect(nestedRes.unproven).toEqual([]);
    expect(nestedRes.executableRecipes.has('fixture_opt_synth_fuel')).toBe(true);
    expect(nestedRes.executableRecipes.has('fixture_opt_job')).toBe(true);

    // Negative control: removing the deep full jug leaves both competing branches executable yet insufficient for the job.
    registry.loot.get('fixture_opt_leaf')!.entries = registry.loot
      .get('fixture_opt_leaf')!
      .entries.filter((entry) => entry.id !== 'j');
    const missingDeepRes = checkStartReachability(
      registry,
      minimalStart('opt_nested_miss', 'site_opt_nested', { recipes: [...nestedScope] }),
      { sites: new Set(['site_opt_nested']), recipes: nestedScope },
    );
    expect(missingDeepRes.executableRecipes.has('fixture_opt_synth_fuel')).toBe(true);
    expect(missingDeepRes.executableRecipes.has('fixture_opt_job')).toBe(false);
  });

  it('preserves zero-power-resource infinite witnesses when incidental finite devices share the grid', () => {
    const registry = fresh();
    putPowerDevice(registry, {
      id: 'fixture_opt_gen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 200,
      burnLitresPerGameHour: 1,
      tank: { liquid: 'gasoline', capacityLitres: 5 },
    });
    putPowerDevice(registry, { id: 'fixture_opt_mill_dev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putPowerDevice(registry, { id: 'fixture_opt_inf_dev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, {
      id: 'fixture_opt_bat_dev',
      kind: 'battery',
      priority: 1,
      capacityWh: 100,
      chargeEfficiency: 1,
      dischargeEfficiency: 1,
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_opt_gen',
      power: { device: 'fixture_opt_gen_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_opt_inf_solid',
      power: { device: 'fixture_opt_inf_dev', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_opt_bat',
      power: { device: 'fixture_opt_bat_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_opt_mill_sock',
      workstation: { id: 'fixture_opt_ws_sock', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_opt_mill_dev', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
    });

    const incidentalNodes: StaticPowerNode[] = [
      { id: 'n_mill', furniture: 'fixture_opt_mill_sock', grid: 'g0', storedShare: 0 },
      { id: 'n_inf', furniture: 'fixture_opt_inf_solid', grid: 'g0', storedShare: 0 },
      { id: 'n_gen', furniture: 'fixture_opt_gen', grid: 'g0', storedShare: 0 },
      { id: 'n_bat', furniture: 'fixture_opt_bat', grid: 'g0', storedShare: 0.5 },
    ];
    const incidentalEval = evaluatePowerState({
      registry,
      index: buildStaticIndex(registry),
      powerWorld: {
        nodes: incidentalNodes,
        wiredGrids: new Set(['g0']),
        exclusiveResourceGroups: new Map(),
      },
      filledLiquids: new Set(),
      liquidVolumeMicrolitres: new Map(),
      directLiquidVolumeMicrolitres: new Map(),
      craftableEntities: new Set(),
      reachableItems: new Set(),
      canMeetQualities: () => true,
      cableCount: 0,
      directCableCount: 0,
      directPlacedCableCount: 0,
      skills: new Map(),
    });
    const incidentalWitnesses = incidentalEval.witnessesByFurniture?.get('fixture_opt_mill_sock') ?? [];
    expect(incidentalWitnesses.some((w) => w.isZeroPowerResourceInfinite && w.tankLiquids.length === 0)).toBe(true);
  });

  it('retains non-consumable infinite power helpers alongside higher-output consumable ones', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_opt_out'));
    putItem(registry, materialItem('fixture_opt_scrap'));
    putPowerDevice(registry, { id: 'fixture_opt_mill_dev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putPowerDevice(registry, { id: 'fixture_opt_inf_dev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_opt_inf_big_dev', kind: 'inexhaustible', priority: 0, outputWatts: 400 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_opt_inf_consumable',
      power: { device: 'fixture_opt_inf_big_dev', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
      takeApart: {
        yield: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          yields: [{ item: 'fixture_opt_scrap', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
        },
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_opt_inf_solid',
      power: { device: 'fixture_opt_inf_dev', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_opt_mill_sock',
      workstation: { id: 'fixture_opt_ws_sock', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_opt_mill_dev', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_opt_scrap_job', 'fixture_opt_out', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_opt_ws_sock',
        components: [[{ item: 'fixture_opt_scrap', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_opt_cons_m_tpl', {
      id: 'fixture_opt_cons_m_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['M']],
      palette: { M: { furniture: 'fixture_opt_mill_sock' } },
    });
    registry.templates.set('fixture_opt_cons_c_tpl', {
      id: 'fixture_opt_cons_c_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['C']],
      palette: { C: { furniture: 'fixture_opt_inf_consumable' } },
    });
    registry.templates.set('fixture_opt_cons_s_tpl', {
      id: 'fixture_opt_cons_s_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['S']],
      palette: { S: { furniture: 'fixture_opt_inf_solid' } },
    });
    registry.layouts.set('site_opt_cons', {
      ...simpleLayout('site_opt_cons', 'fixture_opt_cons_m_tpl'),
      buildings: [
        { template: 'fixture_opt_cons_m_tpl', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_opt_cons_c_tpl', position: [3, 0, 1], rotation: 0 },
        { template: 'fixture_opt_cons_s_tpl', position: [5, 0, 1], rotation: 0 },
      ],
    });
    const consScope = new Set(['fixture_opt_scrap_job']);
    const consRes = checkStartReachability(
      registry,
      minimalStart('opt_cons', 'site_opt_cons', {
        recipes: [...consScope],
        kit: pileKit([{ id: 'cab', item: 'power_cable', count: 1 }]),
      }),
      { sites: new Set(['site_opt_cons']), recipes: consScope },
    );
    expect(consRes.unproven).toEqual([]);
    expect(consRes.executableRecipes.has('fixture_opt_scrap_job')).toBe(true);

    // Wired-grid consumable inexhaustible provider: alone rejects a recipe needing its scrap, while alongside a solid grid passes.
    registry.templates.set('fixture_opt_wired_cons_tpl', {
      id: 'fixture_opt_wired_cons_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['MC']],
      palette: {
        M: { furniture: 'fixture_opt_mill_sock' },
        C: { furniture: 'fixture_opt_inf_consumable' },
      },
    });
    registry.templates.set('fixture_opt_wired_solid_tpl', {
      id: 'fixture_opt_wired_solid_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['MS']],
      palette: {
        M: { furniture: 'fixture_opt_mill_sock' },
        S: { furniture: 'fixture_opt_inf_solid' },
      },
    });
    registry.layouts.set(
      'site_opt_wired_cons_only',
      simpleLayout('site_opt_wired_cons_only', 'fixture_opt_wired_cons_tpl'),
    );
    const wiredConsOnly = checkStartReachability(
      registry,
      minimalStart('opt_wired_cons_only', 'site_opt_wired_cons_only', { recipes: [...consScope] }),
      { sites: new Set(['site_opt_wired_cons_only']), recipes: consScope },
    );
    expect(wiredConsOnly.executableRecipes.has('fixture_opt_scrap_job')).toBe(false);
    registry.layouts.set('site_opt_wired_cons_and_solid', {
      ...simpleLayout('site_opt_wired_cons_and_solid', 'fixture_opt_wired_cons_tpl'),
      buildings: [
        { template: 'fixture_opt_wired_cons_tpl', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_opt_wired_solid_tpl', position: [4, 0, 1], rotation: 0 },
      ],
    });
    const wiredConsAndSolid = checkStartReachability(
      registry,
      minimalStart('opt_wired_cons_and_solid', 'site_opt_wired_cons_and_solid', { recipes: [...consScope] }),
      { sites: new Set(['site_opt_wired_cons_and_solid']), recipes: consScope },
    );
    expect(wiredConsAndSolid.unproven).toEqual([]);
    expect(wiredConsAndSolid.executableRecipes.has('fixture_opt_scrap_job')).toBe(true);
  });

  it('preserves non-dominated placed machine witnesses across distinct exclusive choice groups', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_opt_out'));
    putItem(registry, materialItem('fixture_opt_comp'));
    putPowerDevice(registry, { id: 'fixture_opt_mill_dev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putPowerDevice(registry, { id: 'fixture_opt_inf_dev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_opt_inf_solid',
      power: { device: 'fixture_opt_inf_dev', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_opt_mill_sock',
      workstation: { id: 'fixture_opt_ws_sock', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_opt_mill_dev', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_opt_group_job', 'fixture_opt_out', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_opt_ws_sock',
        components: [[{ item: 'fixture_opt_comp', count: 1 }]],
      }),
    );
    registry.mapPieces.set(
      'fixture_opt_piece_mill',
      makeFixturePiece(registry, 'fixture_opt_piece_mill', {
        size: [2, 1, 1],
        layers: [['MI']],
        palette: {
          M: { furniture: 'fixture_opt_mill_sock' },
          I: { furniture: 'fixture_opt_inf_solid' },
        },
      }),
    );
    registry.mapPieces.set(
      'fixture_opt_piece_comp',
      makeFixturePiece(registry, 'fixture_opt_piece_comp', {
        size: [2, 1, 1],
        layers: [['B.']],
        palette: {
          B: { furniture: 'fixture_box', items: [{ item: 'fixture_opt_comp', count: 1 }] },
        },
      }),
    );
    registry.mapPieces.set(
      'fixture_opt_piece_empty',
      makeFixturePiece(registry, 'fixture_opt_piece_empty', {
        size: [2, 1, 1],
        layers: [['..']],
        palette: {},
      }),
    );
    registry.mapAssemblies.set(
      'fixture_opt_asm_a',
      makeSingleSlotChoiceAssembly(
        'fixture_opt_asm_a',
        [2, 1, 1],
        ['fixture_opt_piece_mill', 'fixture_opt_piece_comp'],
      ),
    );
    registry.mapAssemblies.set(
      'fixture_opt_asm_b',
      makeSingleSlotChoiceAssembly(
        'fixture_opt_asm_b',
        [2, 1, 1],
        ['fixture_opt_piece_mill', 'fixture_opt_piece_empty'],
      ),
    );
    registry.layouts.set('site_opt_group_a_only', simpleLayout('site_opt_group_a_only', 'fixture_opt_asm_a'));
    registry.layouts.set('site_opt_groups', {
      ...simpleLayout('site_opt_groups', 'fixture_opt_asm_a'),
      buildings: [
        { template: 'fixture_opt_asm_a', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_opt_asm_b', position: [5, 0, 1], rotation: 0 },
      ],
    });
    const grpScope = new Set(['fixture_opt_group_job']);
    // Negative control: group A alone makes the mill and component mutually exclusive.
    const onlyARes = checkStartReachability(
      registry,
      minimalStart('opt_grp_a', 'site_opt_group_a_only', { recipes: [...grpScope] }),
      { sites: new Set(['site_opt_group_a_only']), recipes: grpScope },
    );
    expect(onlyARes.executableRecipes.has('fixture_opt_group_job')).toBe(false);

    // Group B's mill must remain non-dominated so A:comp can combine with B:mill.
    const grpRes = checkStartReachability(
      registry,
      minimalStart('opt_grp', 'site_opt_groups', { recipes: [...grpScope] }),
      { sites: new Set(['site_opt_groups']), recipes: grpScope },
    );
    expect(grpRes.unproven).toEqual([]);
    expect(grpRes.executableRecipes.has('fixture_opt_group_job')).toBe(true);
  });

  it('advances skills whose only training path requires a powered workstation', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_opt_out'));
    putPowerDevice(registry, { id: 'fixture_opt_mill_dev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putPowerDevice(registry, { id: 'fixture_opt_inf_dev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_opt_inf_solid',
      power: { device: 'fixture_opt_inf_dev', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_opt_mill_sock',
      workstation: { id: 'fixture_opt_ws_sock', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_opt_mill_dev', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
    });
    setProgression(registry, { practicePerLevel: 10, attributes: undefined });
    putRecipe(
      registry,
      plainRecipe('fixture_opt_pwr_train', 'fixture_opt_out', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_opt_ws_sock',
        skills: { crafting: 0 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_opt_lvl1_out', 'fixture_opt_out', {
        skills: { crafting: 1 },
      }),
    );
    registry.templates.set('fixture_opt_pwr_skill_tpl', {
      id: 'fixture_opt_pwr_skill_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['MI']],
      palette: {
        M: { furniture: 'fixture_opt_mill_sock' },
        I: { furniture: 'fixture_opt_inf_solid' },
      },
    });
    registry.layouts.set('site_opt_pwr_skill', simpleLayout('site_opt_pwr_skill', 'fixture_opt_pwr_skill_tpl'));
    const pwrSkillScope = new Set(['fixture_opt_pwr_train', 'fixture_opt_lvl1_out']);
    const pwrSkillRes = checkStartReachability(
      registry,
      minimalStart('opt_pwr_skill', 'site_opt_pwr_skill', { recipes: [...pwrSkillScope] }),
      { sites: new Set(['site_opt_pwr_skill']), recipes: pwrSkillScope },
    );
    expect(pwrSkillRes.skills.get('crafting')).toBeGreaterThanOrEqual(1);
    expect(pwrSkillRes.executableRecipes.has('fixture_opt_lvl1_out')).toBe(true);
  });

  it('couples teaching-book acquisition with recipe stock across mutually exclusive loot rolls and placements', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_bk_comp'));
    putItem(registry, materialItem('fixture_bk_out'));
    putItem(
      registry,
      materialItem('fixture_bk_manual', {
        book: {
          title: 'Fixture Manual',
          recipes: ['fixture_bk_rec'],
          readingGameMinutes: gameMinutes(5),
        },
      }),
    );
    for (const id of ['fixture_bk_comp', 'fixture_bk_manual']) {
      registry.itemEconomy.set(id, { id, ...fixtureEconomy(), notLoot: false });
    }
    putRecipe(
      registry,
      plainRecipe('fixture_bk_rec', 'fixture_bk_out', {
        components: [[{ item: 'fixture_bk_comp', count: 1 }]],
      }),
    );
    putLoot(registry, {
      id: 'fixture_bk_roll',
      rolls: [1, 1],
      entries: [
        { id: 'b', item: 'fixture_bk_manual', weight: 1 },
        { id: 'c', item: 'fixture_bk_comp', weight: 1 },
      ],
    });
    registry.templates.set('fixture_bk_roll_tpl', {
      id: 'fixture_bk_roll_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box', loot: 'fixture_bk_roll' } },
    });
    registry.layouts.set('site_bk_roll', simpleLayout('site_bk_roll', 'fixture_bk_roll_tpl'));
    const scope = new Set(['fixture_bk_rec']);

    // Mutually exclusive loot roll: book OR component -> recipe cannot execute.
    const exclRoll = checkStartReachability(registry, minimalStart('bk_excl_roll', 'site_bk_roll'), {
      sites: new Set(['site_bk_roll']),
      recipes: scope,
    });
    expect(exclRoll.executableRecipes.has('fixture_bk_rec')).toBe(false);

    // Positive control: two rolls can yield both the book and the component.
    registry.loot.get('fixture_bk_roll')!.rolls = [2, 2];
    const twoRoll = checkStartReachability(registry, minimalStart('bk_two_roll', 'site_bk_roll'), {
      sites: new Set(['site_bk_roll']),
      recipes: scope,
    });
    expect(twoRoll.unproven).toEqual([]);
    expect(twoRoll.executableRecipes.has('fixture_bk_rec')).toBe(true);

    // Mutually exclusive placement choice: piece A has book, piece B has component.
    registry.mapPieces.set(
      'fixture_bk_piece_book',
      makeFixturePiece(registry, 'fixture_bk_piece_book', {
        size: [1, 1, 1],
        layers: [['B']],
        palette: { B: { furniture: 'fixture_box', items: [{ item: 'fixture_bk_manual', count: 1 }] } },
      }),
    );
    registry.mapPieces.set(
      'fixture_bk_piece_comp',
      makeFixturePiece(registry, 'fixture_bk_piece_comp', {
        size: [1, 1, 1],
        layers: [['B']],
        palette: { B: { furniture: 'fixture_box', items: [{ item: 'fixture_bk_comp', count: 1 }] } },
      }),
    );
    registry.mapAssemblies.set(
      'fixture_bk_asm',
      makeSingleSlotChoiceAssembly('fixture_bk_asm', [1, 1, 1], ['fixture_bk_piece_book', 'fixture_bk_piece_comp']),
    );
    registry.layouts.set('site_bk_asm', simpleLayout('site_bk_asm', 'fixture_bk_asm'));
    const exclAsm = checkStartReachability(registry, minimalStart('bk_excl_asm', 'site_bk_asm'), {
      sites: new Set(['site_bk_asm']),
      recipes: scope,
    });
    expect(exclAsm.executableRecipes.has('fixture_bk_rec')).toBe(false);

    // Positive control: independent book in starting kit lets the placement choice supply the component.
    const indepBook = checkStartReachability(
      registry,
      minimalStart('bk_indep', 'site_bk_asm', { kit: pileKit([{ id: 'bk', item: 'fixture_bk_manual', count: 1 }]) }),
      { sites: new Set(['site_bk_asm']), recipes: scope },
    );
    expect(indepBook.unproven).toEqual([]);
    expect(indepBook.executableRecipes.has('fixture_bk_rec')).toBe(true);
  });

  it('couples finite skill training consumption with residual stock required by unlocked recipes', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 10, attributes: undefined });
    putItem(registry, materialItem('fixture_tr_mat'));
    putItem(registry, materialItem('fixture_tr_junk'));
    putItem(registry, materialItem('fixture_tr_goal'));
    putRecipe(
      registry,
      plainRecipe('fixture_tr_train', 'fixture_tr_junk', {
        timeGameMinutes: gameMinutes(10),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_tr_mat', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_tr_target', 'fixture_tr_goal', {
        skillUnlock: { skill: 'crafting', level: 1 },
        skills: { crafting: 1 },
        components: [[{ item: 'fixture_tr_mat', count: 1 }]],
      }),
    );
    const makeSite = (id: string, matCount: number): void => {
      const tplId = `${id}_tpl`;
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [1, 1, 1],
        layers: [['B']],
        palette: { B: { furniture: 'fixture_box', items: [{ item: 'fixture_tr_mat', count: matCount }] } },
      });
      registry.layouts.set(id, simpleLayout(id, tplId));
    };
    makeSite('site_tr_one', 1);
    makeSite('site_tr_two', 2);
    const scope = new Set(['fixture_tr_train', 'fixture_tr_target']);

    // One copy: training can reach crafting 1, but consumes the sole material so the unlocked target cannot execute.
    const oneRes = checkStartReachability(
      registry,
      minimalStart('tr_one', 'site_tr_one', { recipes: ['fixture_tr_train'] }),
      { sites: new Set(['site_tr_one']), recipes: scope },
    );
    expect(oneRes.skills.get('crafting')).toBeGreaterThanOrEqual(1);
    expect(oneRes.executableRecipes.has('fixture_tr_target')).toBe(false);

    // Positive control: two copies allow training AND executing the unlocked recipe.
    const twoRes = checkStartReachability(
      registry,
      minimalStart('tr_two', 'site_tr_two', { recipes: ['fixture_tr_train'] }),
      { sites: new Set(['site_tr_two']), recipes: scope },
    );
    expect(twoRes.unproven).toEqual([]);
    expect(twoRes.executableRecipes.has('fixture_tr_target')).toBe(true);
  });

  it('keeps zero-input crafting conditional on exclusive tool provenance instead of leaking global replenishment', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_cr_a'));
    putItem(registry, materialItem('fixture_cr_b'));
    putItem(registry, materialItem('fixture_cr_out_a2'));
    putItem(registry, materialItem('fixture_cr_out_ab'));
    putItem(
      registry,
      materialItem('fixture_cr_tool', {
        category: 'tool',
        tool: { qualities: { fixturecrq: 1 } },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cr_make_a', 'fixture_cr_a', {
        qualities: { fixturecrq: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cr_a2', 'fixture_cr_out_a2', {
        components: [[{ item: 'fixture_cr_a', count: 2 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cr_ab', 'fixture_cr_out_ab', {
        components: [[{ item: 'fixture_cr_a', count: 1 }], [{ item: 'fixture_cr_b', count: 1 }]],
      }),
    );
    registry.mapPieces.set(
      'fixture_cr_piece_tool',
      makeFixturePiece(registry, 'fixture_cr_piece_tool', {
        size: [1, 1, 1],
        layers: [['B']],
        palette: { B: { furniture: 'fixture_box', items: [{ item: 'fixture_cr_tool', count: 1 }] } },
      }),
    );
    registry.mapPieces.set(
      'fixture_cr_piece_b',
      makeFixturePiece(registry, 'fixture_cr_piece_b', {
        size: [1, 1, 1],
        layers: [['B']],
        palette: { B: { furniture: 'fixture_box', items: [{ item: 'fixture_cr_b', count: 1 }] } },
      }),
    );
    registry.mapAssemblies.set(
      'fixture_cr_asm',
      makeSingleSlotChoiceAssembly('fixture_cr_asm', [1, 1, 1], ['fixture_cr_piece_tool', 'fixture_cr_piece_b']),
    );
    registry.layouts.set('site_cr_excl', simpleLayout('site_cr_excl', 'fixture_cr_asm'));
    const scope = new Set(['fixture_cr_make_a', 'fixture_cr_a2', 'fixture_cr_ab']);

    // Inside the tool branch, repeated zero-input crafting still supplies multiple copies of A,
    // while A must NOT leak globally to combine with the mutually exclusive B branch.
    const exclRes = checkStartReachability(registry, minimalStart('cr_excl', 'site_cr_excl', { recipes: [...scope] }), {
      sites: new Set(['site_cr_excl']),
      recipes: scope,
    });
    expect(exclRes.unproven).toEqual([]);
    expect(exclRes.executableRecipes.has('fixture_cr_a2')).toBe(true);
    expect(exclRes.executableRecipes.has('fixture_cr_ab')).toBe(false);

    // Positive control: adding an independent B allows A + B via the tool branch.
    const indepRes = checkStartReachability(
      registry,
      minimalStart('cr_indep', 'site_cr_excl', {
        recipes: [...scope],
        kit: pileKit([{ id: 'b', item: 'fixture_cr_b', count: 1 }]),
      }),
      { sites: new Set(['site_cr_excl']), recipes: scope },
    );
    expect(indepRes.unproven).toEqual([]);
    expect(indepRes.executableRecipes.has('fixture_cr_ab')).toBe(true);
  });

  it('reserves distinct physical cells for simultaneous powered tools while allowing one tool to supply multiple qualities', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_pc_out'));
    putItem(
      registry,
      materialItem('fixture_pc_cell', {
        consumable: { capacity: 100, rechargeable: { microjoulesPerCharge: 1_800_000_000 } },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_pc_t1', {
        category: 'tool',
        tool: { qualities: { fixturepcq1: 1 } },
        consumableSlot: {
          accepts: ['fixture_pc_cell'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(10),
        },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_pc_t2', {
        category: 'tool',
        tool: { qualities: { fixturepcq2: 1 } },
        consumableSlot: {
          accepts: ['fixture_pc_cell'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(10),
        },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_pc_combo', {
        category: 'tool',
        tool: { qualities: { fixturepcq1: 1, fixturepcq2: 1 } },
        consumableSlot: {
          accepts: ['fixture_pc_cell'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(10),
        },
      }),
    );
    putPowerDevice(registry, { id: 'fixture_pc_inf_dev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_pc_chg_dev', kind: 'consumer', priority: 1, demandWatts: 50 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pc_inf',
      power: { device: 'fixture_pc_inf_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pc_chg',
      charger: { pocket: 0, efficiency: 1 },
      power: { device: 'fixture_pc_chg_dev', fuelLitres: 0, enabled: false },
    });
    registry.templates.set('fixture_pc_chg_tpl', {
      id: 'fixture_pc_chg_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['IC']],
      palette: {
        I: { furniture: 'fixture_pc_inf' },
        C: { furniture: 'fixture_pc_chg' },
      },
    });
    registry.layouts.set('site_pc_chg', simpleLayout('site_pc_chg', 'fixture_pc_chg_tpl'));
    putRecipe(
      registry,
      plainRecipe('fixture_pc_dual', 'fixture_pc_out', {
        timeGameMinutes: gameMinutes(60),
        qualities: { fixturepcq1: 1, fixturepcq2: 1 },
      }),
    );
    const scope = new Set(['fixture_pc_dual']);

    // One physical cell cannot power two simultaneous tools even with 10x individual charge capacity.
    const oneCellNoCharger = checkStartReachability(
      registry,
      minimalStart('pc_1c', 'site_pc_chg', {
        recipes: [...scope],
        kit: pileKit([
          { id: 't1', item: 'fixture_pc_t1', count: 1 },
          { id: 't2', item: 'fixture_pc_t2', count: 1 },
          { id: 'c1', item: 'fixture_pc_cell', count: 1, fill: 1 },
        ]),
      }),
      { sites: new Set(), recipes: scope },
    );
    expect(oneCellNoCharger.executableRecipes.has('fixture_pc_dual')).toBe(false);

    // An infinite charger still cannot turn one physical cell into two simultaneously loaded cells.
    const oneCellWithCharger = checkStartReachability(
      registry,
      minimalStart('pc_1c_chg', 'site_pc_chg', {
        recipes: [...scope],
        kit: pileKit([
          { id: 't1', item: 'fixture_pc_t1', count: 1 },
          { id: 't2', item: 'fixture_pc_t2', count: 1 },
          { id: 'c1', item: 'fixture_pc_cell', count: 1, fill: 1 },
        ]),
      }),
      { sites: new Set(['site_pc_chg']), recipes: scope },
    );
    expect(oneCellWithCharger.executableRecipes.has('fixture_pc_dual')).toBe(false);

    // Positive control: two physical cells power both tools simultaneously.
    const twoCells = checkStartReachability(
      registry,
      minimalStart('pc_2c', 'site_pc_chg', {
        recipes: [...scope],
        kit: pileKit([
          { id: 't1', item: 'fixture_pc_t1', count: 1 },
          { id: 't2', item: 'fixture_pc_t2', count: 1 },
          { id: 'c1', item: 'fixture_pc_cell', count: 2, fill: 1 },
        ]),
      }),
      { sites: new Set(), recipes: scope },
    );
    expect(twoCells.unproven).toEqual([]);
    expect(twoCells.executableRecipes.has('fixture_pc_dual')).toBe(true);

    // Positive control: one multi-quality tool requires only one physical cell.
    const singleMultiTool = checkStartReachability(
      registry,
      minimalStart('pc_combo', 'site_pc_chg', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'tc', item: 'fixture_pc_combo', count: 1 },
          { id: 'c1', item: 'fixture_pc_cell', count: 1, fill: 1 },
        ]),
      }),
      { sites: new Set(), recipes: scope },
    );
    expect(singleMultiTool.unproven).toEqual([]);
    expect(singleMultiTool.executableRecipes.has('fixture_pc_dual')).toBe(true);
  });

  it('binds zero-book powered machine witnesses to each specific machine furniture type even when workstation ids match', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_zbm_out'));
    putPowerDevice(registry, { id: 'fixture_zbm_inf_dev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, {
      id: 'fixture_zbm_bat_dev',
      kind: 'battery',
      priority: 1,
      capacityWh: 10,
      chargeEfficiency: 1,
      dischargeEfficiency: 1,
    });
    putPowerDevice(registry, { id: 'fixture_zbm_ok_dev', kind: 'consumer', priority: 2, demandWatts: 100 });
    putPowerDevice(registry, { id: 'fixture_zbm_starved_dev', kind: 'consumer', priority: 2, demandWatts: 300 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_zbm_inf',
      power: { device: 'fixture_zbm_inf_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_zbm_bat',
      power: { device: 'fixture_zbm_bat_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_zbm_m_ok',
      workstation: { id: 'fixture_zbm_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_zbm_ok_dev', fuelLitres: 0, enabled: false },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_zbm_m_starved',
      workstation: { id: 'fixture_zbm_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_zbm_starved_dev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_zbm_build_ok', 'fixture_zbm_out', {
        result: { entity: 'fixture_zbm_m_ok', count: 1 },
        placementReviewOrder: 'spot-first',
        skillUnlock: { skill: 'crafting', level: 0 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_zbm_build_starved', 'fixture_zbm_out', {
        result: { entity: 'fixture_zbm_m_starved', count: 1 },
        placementReviewOrder: 'spot-first',
        skillUnlock: { skill: 'crafting', level: 0 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_zbm_job', 'fixture_zbm_out', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_zbm_ws',
        skillUnlock: { skill: 'crafting', level: 0 },
      }),
    );
    registry.templates.set('fixture_zbm_tpl', {
      id: 'fixture_zbm_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['IB']],
      palette: {
        I: { furniture: 'fixture_zbm_inf' },
        B: { furniture: 'fixture_zbm_bat', stored: 1 },
      },
    });
    registry.layouts.set('site_zbm', simpleLayout('site_zbm', 'fixture_zbm_tpl'));
    const scope = new Set(['fixture_zbm_build_ok', 'fixture_zbm_build_starved', 'fixture_zbm_job']);

    // 10 Wh battery gives fixture_zbm_m_starved (300 W - 200 W = 100 W net draw) only 6 min of positive cover (< 10 min job),
    // while fixture_zbm_m_ok (100 W) runs indefinitely on the same workstation id.
    const starvedRes = checkHoldoutZeroBook(registry, minimalStart('zbm_starved', 'site_zbm'), { recipes: scope });
    expect(
      starvedRes.issues.some(
        (i) =>
          i.code === 'zero-book-witness-machine-recipe' && i.path === 'furniture:fixture_zbm_m_starved.workstation',
      ),
    ).toBe(true);
    expect(
      starvedRes.issues.some(
        (i) => i.code === 'zero-book-witness-machine-recipe' && i.path === 'furniture:fixture_zbm_m_ok.workstation',
      ),
    ).toBe(false);

    // Positive control: 50 Wh battery gives 30 min of cover (>= 10 min job), clearing the issue.
    putPowerDevice(registry, {
      id: 'fixture_zbm_bat_dev',
      kind: 'battery',
      priority: 1,
      capacityWh: 50,
      chargeEfficiency: 1,
      dischargeEfficiency: 1,
    });
    const okRes = checkHoldoutZeroBook(registry, minimalStart('zbm_ok', 'site_zbm'), { recipes: scope });
    expect(
      okRes.issues.some(
        (i) =>
          i.code === 'zero-book-witness-machine-recipe' && i.path === 'furniture:fixture_zbm_m_starved.workstation',
      ),
    ).toBe(false);
  });

  it('pools identical independent finite power grids across consecutive jobs without exceeding combined fuel', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_pl_m1'));
    putItem(registry, materialItem('fixture_pl_m2'));
    putItem(registry, materialItem('fixture_pl_m3'));
    putPowerDevice(registry, {
      id: 'fixture_pl_gen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 200,
      burnLitresPerGameHour: 1,
    });
    putPowerDevice(registry, { id: 'fixture_pl_mill_dev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pl_gen',
      power: { device: 'fixture_pl_gen_dev', fuelLitres: 0.5, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pl_mill',
      workstation: { id: 'fixture_pl_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_pl_mill_dev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_pl_r1', 'fixture_pl_m1', {
        timeGameMinutes: gameMinutes(30),
        workstation: 'fixture_pl_ws',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_pl_r2', 'fixture_pl_m2', {
        timeGameMinutes: gameMinutes(30),
        workstation: 'fixture_pl_ws',
        components: [[{ item: 'fixture_pl_m1', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_pl_r3', 'fixture_pl_m3', {
        timeGameMinutes: gameMinutes(30),
        workstation: 'fixture_pl_ws',
        components: [[{ item: 'fixture_pl_m2', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_pl_tpl', {
      id: 'fixture_pl_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: {
        G: { furniture: 'fixture_pl_gen' },
        M: { furniture: 'fixture_pl_mill' },
      },
    });
    registry.layouts.set('site_pl_two', {
      ...simpleLayout('site_pl_two', 'fixture_pl_tpl'),
      buildings: [
        { template: 'fixture_pl_tpl', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_pl_tpl', position: [5, 0, 1], rotation: 0 },
      ],
    });
    const scope = new Set(['fixture_pl_r1', 'fixture_pl_r2', 'fixture_pl_r3']);
    const res = checkStartReachability(registry, minimalStart('pl_two', 'site_pl_two', { recipes: [...scope] }), {
      sites: new Set(['site_pl_two']),
      recipes: scope,
    });
    expect(res.unproven).toEqual([]);
    expect(res.executableRecipes.has('fixture_pl_r2')).toBe(true);
    expect(res.executableRecipes.has('fixture_pl_r3')).toBe(false);
  });

  it('enumerates multi-copy craftable power providers when single copies fall short of demand', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_cp_part'));
    putItem(registry, materialItem('fixture_cp_out'));
    putPowerDevice(registry, { id: 'fixture_cp_mill_dev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putPowerDevice(registry, { id: 'fixture_cp_60w_dev', kind: 'inexhaustible', priority: 0, outputWatts: 60 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cp_mill',
      workstation: { id: 'fixture_cp_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_cp_mill_dev', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cp_gen60',
      power: { device: 'fixture_cp_60w_dev', fuelLitres: 0, enabled: true, sockets: TWO_SOCKETS },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_cp_build_60', 'fixture_cp_out', {
        result: { entity: 'fixture_cp_gen60', count: 1 },
        placementReviewOrder: 'spot-first',
        components: [[{ item: 'fixture_cp_part', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cp_job', 'fixture_cp_out', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_cp_ws',
      }),
    );
    registry.templates.set('fixture_cp_mill_tpl', {
      id: 'fixture_cp_mill_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['M']],
      palette: { M: { furniture: 'fixture_cp_mill' } },
    });
    registry.layouts.set('site_cp', {
      ...simpleLayout('site_cp', 'fixture_cp_mill_tpl'),
      buildings: [{ template: 'fixture_cp_mill_tpl', position: [1, 0, 1], rotation: 0, wired: false }],
    });

    // Multi-copy craftable provider: 1 x 60 W < 100 W fails; 2 x 60 W = 120 W >= 100 W succeeds.
    const multiScope = new Set(['fixture_cp_build_60', 'fixture_cp_job']);
    const oneCopy = checkStartReachability(
      registry,
      minimalStart('cp_1', 'site_cp', {
        recipes: [...multiScope],
        kit: pileKit([
          { id: 'p', item: 'fixture_cp_part', count: 1 },
          { id: 'c', item: 'power_cable', count: 2 },
        ]),
      }),
      { sites: new Set(['site_cp']), recipes: multiScope },
    );
    expect(oneCopy.executableRecipes.has('fixture_cp_job')).toBe(false);
    const twoCopies = checkStartReachability(
      registry,
      minimalStart('cp_2', 'site_cp', {
        recipes: [...multiScope],
        kit: pileKit([
          { id: 'p', item: 'fixture_cp_part', count: 2 },
          { id: 'c', item: 'power_cable', count: 2 },
        ]),
      }),
      { sites: new Set(['site_cp']), recipes: multiScope },
    );
    expect(twoCopies.unproven).toEqual([]);
    expect(twoCopies.executableRecipes.has('fixture_cp_job')).toBe(true);
  });

  it('retains incomparable construction-cost power witnesses across competing recipe materials', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_cp_mat_a'));
    putItem(registry, materialItem('fixture_cp_mat_b'));
    putItem(registry, materialItem('fixture_cp_out'));
    putPowerDevice(registry, { id: 'fixture_cp_mill_dev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putPowerDevice(registry, { id: 'fixture_cp_200w_dev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cp_mill',
      workstation: { id: 'fixture_cp_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_cp_mill_dev', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cp_gen_a',
      power: { device: 'fixture_cp_200w_dev', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cp_gen_b',
      power: { device: 'fixture_cp_200w_dev', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_cp_build_a', 'fixture_cp_out', {
        result: { entity: 'fixture_cp_gen_a', count: 1 },
        placementReviewOrder: 'spot-first',
        components: [[{ item: 'fixture_cp_mat_a', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cp_build_b', 'fixture_cp_out', {
        result: { entity: 'fixture_cp_gen_b', count: 1 },
        placementReviewOrder: 'spot-first',
        components: [[{ item: 'fixture_cp_mat_b', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cp_uses_a', 'fixture_cp_out', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_cp_ws',
        components: [[{ item: 'fixture_cp_mat_a', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_cp_mill_tpl', {
      id: 'fixture_cp_mill_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['M']],
      palette: { M: { furniture: 'fixture_cp_mill' } },
    });
    registry.layouts.set('site_cp_incomp', {
      ...simpleLayout('site_cp_incomp', 'fixture_cp_mill_tpl'),
      buildings: [{ template: 'fixture_cp_mill_tpl', position: [1, 0, 1], rotation: 0, wired: false }],
    });

    // Incomparable construction costs: fixture_cp_gen_a (mat_a) must not prune fixture_cp_gen_b (mat_b).
    const incompScope = new Set(['fixture_cp_build_a', 'fixture_cp_build_b', 'fixture_cp_uses_a']);
    const onlyMatA = checkStartReachability(
      registry,
      minimalStart('cp_a', 'site_cp_incomp', {
        recipes: [...incompScope],
        kit: pileKit([
          { id: 'a', item: 'fixture_cp_mat_a', count: 1 },
          { id: 'c', item: 'power_cable', count: 1 },
        ]),
      }),
      { sites: new Set(['site_cp_incomp']), recipes: incompScope },
    );
    expect(onlyMatA.executableRecipes.has('fixture_cp_uses_a')).toBe(false);
    const bothMats = checkStartReachability(
      registry,
      minimalStart('cp_ab', 'site_cp_incomp', {
        recipes: [...incompScope],
        kit: pileKit([
          { id: 'a', item: 'fixture_cp_mat_a', count: 1 },
          { id: 'b', item: 'fixture_cp_mat_b', count: 1 },
          { id: 'c', item: 'power_cable', count: 1 },
        ]),
      }),
      { sites: new Set(['site_cp_incomp']), recipes: incompScope },
    );
    expect(bothMats.unproven).toEqual([]);
    expect(bothMats.executableRecipes.has('fixture_cp_uses_a')).toBe(true);
  });

  it('keeps dismantlable inert power relays concrete so a recipe cannot both rely on and salvage the same relay', () => {
    const registry = fresh();
    const threeSockets = [...ONE_SOCKET, ...ONE_SOCKET, ...ONE_SOCKET];
    putItem(registry, materialItem('fixture_dr_scrap'));
    putItem(registry, materialItem('fixture_dr_out'));
    putPowerDevice(registry, { id: 'fixture_dr_5w_dev', kind: 'inexhaustible', priority: 0, outputWatts: 5 });
    putPowerDevice(registry, { id: 'fixture_dr_10w_dev', kind: 'consumer', priority: 1, demandWatts: 10 });
    putPowerDevice(registry, { id: 'fixture_dr_sw_dev', kind: 'switch', priority: 1 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_dr_gen5',
      power: { device: 'fixture_dr_5w_dev', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_dr_mill10',
      workstation: { id: 'fixture_dr_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_dr_10w_dev', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_dr_relay',
      power: { device: 'fixture_dr_sw_dev', fuelLitres: 0, enabled: true, sockets: threeSockets },
      takeApart: {
        yield: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          yields: [{ item: 'fixture_dr_scrap', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
        },
      },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_dr_job', 'fixture_dr_out', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_dr_ws',
        components: [[{ item: 'fixture_dr_scrap', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_dr_one_tpl', {
      id: 'fixture_dr_one_tpl',
      lootContext: fixtureLootContext(),
      size: [4, 1, 1],
      layers: [['GGMR']],
      palette: {
        G: { furniture: 'fixture_dr_gen5' },
        M: { furniture: 'fixture_dr_mill10' },
        R: { furniture: 'fixture_dr_relay' },
      },
    });
    registry.templates.set('fixture_dr_two_tpl', {
      id: 'fixture_dr_two_tpl',
      lootContext: fixtureLootContext(),
      size: [5, 1, 1],
      layers: [['GGMRR']],
      palette: {
        G: { furniture: 'fixture_dr_gen5' },
        M: { furniture: 'fixture_dr_mill10' },
        R: { furniture: 'fixture_dr_relay' },
      },
    });
    registry.layouts.set('site_dr_one', {
      ...simpleLayout('site_dr_one', 'fixture_dr_one_tpl'),
      buildings: [{ template: 'fixture_dr_one_tpl', position: [1, 0, 1], rotation: 0, wired: false }],
    });
    registry.layouts.set('site_dr_two', {
      ...simpleLayout('site_dr_two', 'fixture_dr_two_tpl'),
      buildings: [{ template: 'fixture_dr_two_tpl', position: [1, 0, 1], rotation: 0, wired: false }],
    });
    const scope = new Set(['fixture_dr_job']);

    // One relay cannot both bridge two 5 W supplies to the 10 W mill AND be dismantled for its scrap.
    const oneRelay = checkStartReachability(
      registry,
      minimalStart('dr_one', 'site_dr_one', {
        recipes: [...scope],
        kit: pileKit([{ id: 'c', item: 'power_cable', count: 3 }]),
      }),
      { sites: new Set(['site_dr_one']), recipes: scope },
    );
    expect(oneRelay.executableRecipes.has('fixture_dr_job')).toBe(false);

    // Positive control 1: spare scrap leaves the sole relay intact.
    const spareScrap = checkStartReachability(
      registry,
      minimalStart('dr_spare', 'site_dr_one', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'c', item: 'power_cable', count: 3 },
          { id: 's', item: 'fixture_dr_scrap', count: 1 },
        ]),
      }),
      { sites: new Set(['site_dr_one']), recipes: scope },
    );
    expect(spareScrap.unproven).toEqual([]);
    expect(spareScrap.executableRecipes.has('fixture_dr_job')).toBe(true);

    // Positive control 2: a second relay lets one be dismantled while the other bridges power.
    const twoRelays = checkStartReachability(
      registry,
      minimalStart('dr_two', 'site_dr_two', {
        recipes: [...scope],
        kit: pileKit([{ id: 'c', item: 'power_cable', count: 3 }]),
      }),
      { sites: new Set(['site_dr_two']), recipes: scope },
    );
    expect(twoRelays.unproven).toEqual([]);
    expect(twoRelays.executableRecipes.has('fixture_dr_job')).toBe(true);
  });

  it('charges powered quality machines once for the exact operation duration without double-debiting', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_qm_mid'));
    putItem(registry, materialItem('fixture_qm_out'));
    putPowerDevice(registry, {
      id: 'fixture_qm_gen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 200,
      burnLitresPerGameHour: 1,
    });
    putPowerDevice(registry, { id: 'fixture_qm_load_dev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_qm_mill',
      workstation: { id: 'fixture_qm_ws', qualities: { fixtureqmill: 1 }, workFactorBonus: 0 },
      power: { device: 'fixture_qm_load_dev', fuelLitres: 0, enabled: false },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_qm_qbench',
      workstation: { id: 'fixture_qm_qws', qualities: { fixtureqsep: 1 }, workFactorBonus: 0 },
      power: { device: 'fixture_qm_load_dev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_qm_same', 'fixture_qm_out', {
        timeGameMinutes: gameMinutes(30),
        workstation: 'fixture_qm_ws',
        qualities: { fixtureqmill: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_qm_step1', 'fixture_qm_mid', {
        timeGameMinutes: gameMinutes(20),
        qualities: { fixtureqsep: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_qm_step2', 'fixture_qm_out', {
        timeGameMinutes: gameMinutes(20),
        qualities: { fixtureqsep: 1 },
        components: [[{ item: 'fixture_qm_mid', count: 1 }]],
      }),
    );

    const makeGenSite = (id: string, machineId: string, fuelLitres: number): void => {
      const genId = `${id}_gen`;
      const tplId = `${id}_tpl`;
      putFurniture(registry, {
        ...registry.furniture.get('fixture_box')!,
        id: genId,
        power: { device: 'fixture_qm_gen_dev', fuelLitres, enabled: true },
      });
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [2, 1, 1],
        layers: [['GM']],
        palette: { G: { furniture: genId }, M: { furniture: machineId } },
      });
      registry.layouts.set(id, simpleLayout(id, tplId));
    };

    // Case A: machine providing both workstation and quality with exact 30 min fuel passes (no double-debit); 29.4 min fails.
    makeGenSite('site_qm_exact', 'fixture_qm_mill', 0.5);
    makeGenSite('site_qm_short', 'fixture_qm_mill', 0.49);
    const sameScope = new Set(['fixture_qm_same']);
    const exactRes = checkStartReachability(
      registry,
      minimalStart('qm_exact', 'site_qm_exact', { recipes: [...sameScope] }),
      { sites: new Set(['site_qm_exact']), recipes: sameScope },
    );
    expect(exactRes.unproven).toEqual([]);
    expect(exactRes.executableRecipes.has('fixture_qm_same')).toBe(true);
    const shortRes = checkStartReachability(
      registry,
      minimalStart('qm_short', 'site_qm_short', { recipes: [...sameScope] }),
      { sites: new Set(['site_qm_short']), recipes: sameScope },
    );
    expect(shortRes.executableRecipes.has('fixture_qm_same')).toBe(false);

    // Case B: independent powered quality provider is debited for the full duration of each chained operation.
    makeGenSite('site_qm_10m', 'fixture_qm_qbench', 10 / 60);
    makeGenSite('site_qm_30m', 'fixture_qm_qbench', 30 / 60);
    makeGenSite('site_qm_40m', 'fixture_qm_qbench', 40 / 60);
    const sepScope = new Set(['fixture_qm_step1', 'fixture_qm_step2']);
    const tenMin = checkStartReachability(registry, minimalStart('qm_10', 'site_qm_10m', { recipes: [...sepScope] }), {
      sites: new Set(['site_qm_10m']),
      recipes: sepScope,
    });
    expect(tenMin.executableRecipes.has('fixture_qm_step1')).toBe(false);

    const thirtyMin = checkStartReachability(
      registry,
      minimalStart('qm_30', 'site_qm_30m', { recipes: [...sepScope] }),
      { sites: new Set(['site_qm_30m']), recipes: sepScope },
    );
    expect(thirtyMin.executableRecipes.has('fixture_qm_step1')).toBe(true);
    expect(thirtyMin.executableRecipes.has('fixture_qm_step2')).toBe(false);

    const fortyMin = checkStartReachability(
      registry,
      minimalStart('qm_40', 'site_qm_40m', { recipes: [...sepScope] }),
      { sites: new Set(['site_qm_40m']), recipes: sepScope },
    );
    expect(fortyMin.unproven).toEqual([]);
    expect(fortyMin.executableRecipes.has('fixture_qm_step2')).toBe(true);
  });

  it('allocates power-source replacement parts jointly across broken slots, recipes, and failure.among', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_sp_part'));
    putItem(registry, materialItem('fixture_sp_out'));
    putItem(
      registry,
      materialItem('fixture_sp_driver', {
        category: 'tool',
        tool: { qualities: { fixturespdrv: 1 } },
      }),
    );
    putPowerDevice(registry, {
      id: 'fixture_sp_gen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 200,
      burnLitresPerGameHour: 1,
    });
    putPowerDevice(registry, { id: 'fixture_sp_mill_dev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sp_mill',
      workstation: { id: 'fixture_sp_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_sp_mill_dev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_sp_job', 'fixture_sp_out', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_sp_ws',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_sp_eat_part', 'fixture_sp_out', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_sp_ws',
        components: [[{ item: 'fixture_sp_part', count: 1 }]],
      }),
    );

    const configureGen = (
      bpId: string,
      opts: {
        readonly failureAmong?: readonly string[];
        readonly serviceQualities?: Record<string, number>;
        readonly requiredSlots: readonly string[];
      },
    ): void => {
      registry.partBlueprints.set(bpId, {
        id: bpId,
        slots: opts.requiredSlots.map((slotId) => ({
          id: slotId,
          name: slotId,
          accepts: ['fixture_sp_part'],
          ...(opts.failureAmong
            ? { initial: { item: 'fixture_sp_part', condition: [0.5, 1] as [number, number] } }
            : {}),
          service: {
            timeGameMinutes: gameMinutes(1),
            qualities: opts.serviceQualities ?? {},
            skills: {},
          },
        })),
        ...(opts.failureAmong ? { failure: { among: [...opts.failureAmong] } } : {}),
      });
      putFurniture(registry, {
        ...registry.furniture.get('fixture_box')!,
        id: `${bpId}_gen`,
        takeApart: { parts: bpId },
        power: {
          device: 'fixture_sp_gen_dev',
          fuelLitres: 5,
          enabled: true,
          requires: opts.requiredSlots.map((slot) => ({ slot, parts: ['fixture_sp_part'], critical: true })),
        },
      });
      registry.templates.set(`${bpId}_tpl`, {
        id: `${bpId}_tpl`,
        lootContext: fixtureLootContext(),
        size: [2, 1, 1],
        layers: [['GM']],
        palette: { G: { furniture: `${bpId}_gen` }, M: { furniture: 'fixture_sp_mill' } },
      });
      registry.layouts.set(`site_${bpId}`, simpleLayout(`site_${bpId}`, `${bpId}_tpl`));
    };

    // Case A: two independently failable required slots accepting the same part need two replacement parts.
    configureGen('fixture_sp_both', { requiredSlots: ['coil_a', 'coil_b'] });
    const jobScope = new Set(['fixture_sp_job']);
    const onePartTwoSlots = checkStartReachability(
      registry,
      minimalStart('sp_1p_2s', 'site_fixture_sp_both', {
        recipes: [...jobScope],
        kit: pileKit([{ id: 'p', item: 'fixture_sp_part', count: 1 }]),
      }),
      { sites: new Set(['site_fixture_sp_both']), recipes: jobScope },
    );
    expect(onePartTwoSlots.executableRecipes.has('fixture_sp_job')).toBe(false);
    const twoPartsTwoSlots = checkStartReachability(
      registry,
      minimalStart('sp_2p_2s', 'site_fixture_sp_both', {
        recipes: [...jobScope],
        kit: pileKit([{ id: 'p', item: 'fixture_sp_part', count: 2 }]),
      }),
      { sites: new Set(['site_fixture_sp_both']), recipes: jobScope },
    );
    expect(twoPartsTwoSlots.unproven).toEqual([]);
    expect(twoPartsTwoSlots.executableRecipes.has('fixture_sp_job')).toBe(true);

    // Case B: a recipe cannot consume the sole spare needed to repair the generator powering its workstation.
    configureGen('fixture_sp_one', { requiredSlots: ['coil_a'] });
    const eatScope = new Set(['fixture_sp_eat_part']);
    const onePartEat = checkStartReachability(
      registry,
      minimalStart('sp_eat_1', 'site_fixture_sp_one', {
        recipes: [...eatScope],
        kit: pileKit([{ id: 'p', item: 'fixture_sp_part', count: 1 }]),
      }),
      { sites: new Set(['site_fixture_sp_one']), recipes: eatScope },
    );
    expect(onePartEat.executableRecipes.has('fixture_sp_eat_part')).toBe(false);
    const twoPartsEat = checkStartReachability(
      registry,
      minimalStart('sp_eat_2', 'site_fixture_sp_one', {
        recipes: [...eatScope],
        kit: pileKit([{ id: 'p', item: 'fixture_sp_part', count: 2 }]),
      }),
      { sites: new Set(['site_fixture_sp_one']), recipes: eatScope },
    );
    expect(twoPartsEat.unproven).toEqual([]);
    expect(twoPartsEat.executableRecipes.has('fixture_sp_eat_part')).toBe(true);

    // Case C: failure.among caps concurrent failures to one spare, while enforcing the slot's service quality.
    configureGen('fixture_sp_among', {
      requiredSlots: ['coil_a', 'coil_b'],
      failureAmong: ['coil_a', 'coil_b'],
      serviceQualities: { fixturespdrv: 1 },
    });
    const amongNoTool = checkStartReachability(
      registry,
      minimalStart('sp_among_nt', 'site_fixture_sp_among', {
        recipes: [...jobScope],
        kit: pileKit([{ id: 'p', item: 'fixture_sp_part', count: 1 }]),
      }),
      { sites: new Set(['site_fixture_sp_among']), recipes: jobScope },
    );
    expect(amongNoTool.executableRecipes.has('fixture_sp_job')).toBe(false);
    const amongWithTool = checkStartReachability(
      registry,
      minimalStart('sp_among_ok', 'site_fixture_sp_among', {
        recipes: [...jobScope],
        kit: pileKit([
          { id: 'p', item: 'fixture_sp_part', count: 1 },
          { id: 'd', item: 'fixture_sp_driver', count: 1 },
        ]),
      }),
      { sites: new Set(['site_fixture_sp_among']), recipes: jobScope },
    );
    expect(amongWithTool.unproven).toEqual([]);
    expect(amongWithTool.executableRecipes.has('fixture_sp_job')).toBe(true);
  });

  it('mirrors runtime integer microjoule rounding when simulating sub-wattage battery charging', () => {
    const registry = fresh();
    putPowerDevice(registry, { id: 'fixture_sb_001w', kind: 'inexhaustible', priority: 0, outputWatts: 0.001 });
    putPowerDevice(registry, { id: 'fixture_sb_002w', kind: 'inexhaustible', priority: 0, outputWatts: 0.002 });
    putPowerDevice(registry, {
      id: 'fixture_sb_bat_dev',
      kind: 'battery',
      priority: 1,
      capacityWh: 1,
      chargeEfficiency: 0.5,
      dischargeEfficiency: 1,
    });
    putPowerDevice(registry, { id: 'fixture_sb_load_dev', kind: 'consumer', priority: 2, demandWatts: 1 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sb_src_001',
      power: { device: 'fixture_sb_001w', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sb_src_002',
      power: { device: 'fixture_sb_002w', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sb_bat',
      power: { device: 'fixture_sb_bat_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sb_load',
      workstation: { id: 'fixture_sb_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_sb_load_dev', fuelLitres: 0, enabled: false },
    });

    const evalWithSource = (sourceFurn: string) =>
      evaluatePowerState({
        registry,
        index: buildStaticIndex(registry),
        powerWorld: {
          nodes: [
            { id: 's', furniture: sourceFurn, grid: 'g0', storedShare: 0 },
            { id: 'b', furniture: 'fixture_sb_bat', grid: 'g0', storedShare: 0 },
            { id: 'm', furniture: 'fixture_sb_load', grid: 'g0', storedShare: 0 },
          ],
          wiredGrids: new Set(['g0']),
          exclusiveResourceGroups: new Map(),
        },
        filledLiquids: new Set(),
        liquidVolumeMicrolitres: new Map(),
        directLiquidVolumeMicrolitres: new Map(),
        craftableEntities: new Set(),
        reachableItems: new Set(),
        canMeetQualities: () => true,
        cableCount: 0,
        directCableCount: 0,
        directPlacedCableCount: 0,
        skills: new Map(),
      });

    // At 50% efficiency, 0.001 W (= 1 uJ/ms) truncates to 0 uJ/ms stored; 0.002 W (= 2 uJ/ms) stores 1 uJ/ms.
    expect(evalWithSource('fixture_sb_src_001').operationalMachines.has('fixture_sb_load')).toBe(false);
    expect(evalWithSource('fixture_sb_src_002').operationalMachines.has('fixture_sb_load')).toBe(true);
  });

  it('preserves incomparable residual allocations across pooled independent finite grids', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_pa_m1'));
    putItem(registry, materialItem('fixture_pa_m2'));
    putItem(registry, materialItem('fixture_pa_m3'));
    putItem(registry, materialItem('fixture_pa_m4'));
    putPowerDevice(registry, {
      id: 'fixture_pa_gen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 200,
      burnLitresPerGameHour: 1,
    });
    putPowerDevice(registry, { id: 'fixture_pa_mill_dev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pa_gen',
      power: { device: 'fixture_pa_gen_dev', fuelLitres: 0.5, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pa_mill',
      workstation: { id: 'fixture_pa_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_pa_mill_dev', fuelLitres: 0, enabled: false },
    });
    // Two 30-min grids + forced 12m -> 12m -> 24m chain: packing both 12m jobs onto one grid leaves 30m for 24m;
    // greedy splitting leaves (18m, 18m) and fails. A 36m final job still fails (> 30m single-grid ceiling).
    putRecipe(
      registry,
      plainRecipe('fixture_pa_r1', 'fixture_pa_m1', {
        timeGameMinutes: gameMinutes(12),
        workstation: 'fixture_pa_ws',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_pa_r2', 'fixture_pa_m2', {
        timeGameMinutes: gameMinutes(12),
        workstation: 'fixture_pa_ws',
        components: [[{ item: 'fixture_pa_m1', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_pa_r3_ok', 'fixture_pa_m3', {
        timeGameMinutes: gameMinutes(24),
        workstation: 'fixture_pa_ws',
        components: [[{ item: 'fixture_pa_m2', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_pa_r3_over', 'fixture_pa_m4', {
        timeGameMinutes: gameMinutes(36),
        workstation: 'fixture_pa_ws',
        components: [[{ item: 'fixture_pa_m2', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_pa_tpl', {
      id: 'fixture_pa_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_pa_gen' }, M: { furniture: 'fixture_pa_mill' } },
    });
    registry.layouts.set('site_pa', {
      ...simpleLayout('site_pa', 'fixture_pa_tpl'),
      buildings: [
        { template: 'fixture_pa_tpl', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_pa_tpl', position: [5, 0, 1], rotation: 0 },
      ],
    });
    const scope = new Set(['fixture_pa_r1', 'fixture_pa_r2', 'fixture_pa_r3_ok', 'fixture_pa_r3_over']);
    const res = checkStartReachability(registry, minimalStart('pa', 'site_pa', { recipes: [...scope] }), {
      sites: new Set(['site_pa']),
      recipes: scope,
    });
    expect(res.unproven).toEqual([]);
    expect(res.executableRecipes.has('fixture_pa_r3_ok')).toBe(true);
    expect(res.executableRecipes.has('fixture_pa_r3_over')).toBe(false);
  });

  it('preserves exclusive non-power provenance during power symmetry reduction', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_sym_rare'));
    putItem(registry, materialItem('fixture_sym_out'));
    putPowerDevice(registry, { id: 'fixture_sym_inf_dev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_sym_mill_dev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sym_gen',
      power: { device: 'fixture_sym_inf_dev', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sym_mill',
      workstation: { id: 'fixture_sym_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_sym_mill_dev', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_sym_build_mill', 'fixture_sym_out', {
        result: { entity: 'fixture_sym_mill', count: 1 },
        placementReviewOrder: 'spot-first',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_sym_job', 'fixture_sym_out', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_sym_ws',
        components: [[{ item: 'fixture_sym_rare', count: 1 }]],
      }),
    );
    registry.mapPieces.set(
      'fixture_sym_p_gen_only',
      makeFixturePiece(registry, 'fixture_sym_p_gen_only', {
        size: [2, 1, 1],
        layers: [['G.']],
        palette: { G: { furniture: 'fixture_sym_gen' } },
      }),
    );
    registry.mapPieces.set(
      'fixture_sym_p_gen_rare',
      makeFixturePiece(registry, 'fixture_sym_p_gen_rare', {
        size: [2, 1, 1],
        layers: [['GB']],
        palette: {
          G: { furniture: 'fixture_sym_gen' },
          B: { furniture: 'fixture_box', items: [{ item: 'fixture_sym_rare', count: 1 }] },
        },
      }),
    );
    registry.mapPieces.set(
      'fixture_sym_p_rare_only',
      makeFixturePiece(registry, 'fixture_sym_p_rare_only', {
        size: [2, 1, 1],
        layers: [['.B']],
        palette: { B: { furniture: 'fixture_box', items: [{ item: 'fixture_sym_rare', count: 1 }] } },
      }),
    );
    registry.mapAssemblies.set(
      'fixture_sym_asm_ok',
      makeSingleSlotChoiceAssembly(
        'fixture_sym_asm_ok',
        [2, 1, 1],
        ['fixture_sym_p_gen_only', 'fixture_sym_p_gen_rare'],
      ),
    );
    registry.mapAssemblies.set(
      'fixture_sym_asm_excl',
      makeSingleSlotChoiceAssembly(
        'fixture_sym_asm_excl',
        [2, 1, 1],
        ['fixture_sym_p_gen_only', 'fixture_sym_p_rare_only'],
      ),
    );
    registry.templates.set('fixture_sym_mill_tpl', {
      id: 'fixture_sym_mill_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['M']],
      palette: { M: { furniture: 'fixture_sym_mill' } },
    });

    // Case A: cabled helper choice variants (variant 0: gen only; variant 1: identical gen + mandatory component).
    registry.layouts.set('site_sym_helper_ok', {
      ...simpleLayout('site_sym_helper_ok', 'fixture_sym_mill_tpl'),
      buildings: [
        { template: 'fixture_sym_mill_tpl', position: [1, 0, 1], rotation: 0, wired: false },
        { template: 'fixture_sym_asm_ok', position: [4, 0, 1], rotation: 0, wired: false },
      ],
    });
    registry.layouts.set('site_sym_helper_excl', {
      ...simpleLayout('site_sym_helper_excl', 'fixture_sym_mill_tpl'),
      buildings: [
        { template: 'fixture_sym_mill_tpl', position: [1, 0, 1], rotation: 0, wired: false },
        { template: 'fixture_sym_asm_excl', position: [4, 0, 1], rotation: 0, wired: false },
      ],
    });
    const helperScope = new Set(['fixture_sym_job']);
    const helperOk = checkStartReachability(
      registry,
      minimalStart('sym_h_ok', 'site_sym_helper_ok', {
        recipes: [...helperScope],
        kit: pileKit([{ id: 'c', item: 'power_cable', count: 1 }]),
      }),
      { sites: new Set(['site_sym_helper_ok']), recipes: helperScope },
    );
    expect(helperOk.unproven).toEqual([]);
    expect(helperOk.executableRecipes.has('fixture_sym_job')).toBe(true);
    const helperExcl = checkStartReachability(
      registry,
      minimalStart('sym_h_excl', 'site_sym_helper_excl', {
        recipes: [...helperScope],
        kit: pileKit([{ id: 'c', item: 'power_cable', count: 1 }]),
      }),
      { sites: new Set(['site_sym_helper_excl']), recipes: helperScope },
    );
    expect(helperExcl.executableRecipes.has('fixture_sym_job')).toBe(false);

    // Case B: non-finite wired base choice variants for a crafted machine joining the wired grid.
    registry.layouts.set('site_sym_wired_ok', simpleLayout('site_sym_wired_ok', 'fixture_sym_asm_ok'));
    registry.layouts.set('site_sym_wired_excl', simpleLayout('site_sym_wired_excl', 'fixture_sym_asm_excl'));
    const wiredScope = new Set(['fixture_sym_build_mill', 'fixture_sym_job']);
    const wiredOk = checkStartReachability(
      registry,
      minimalStart('sym_w_ok', 'site_sym_wired_ok', { recipes: [...wiredScope] }),
      { sites: new Set(['site_sym_wired_ok']), recipes: wiredScope },
    );
    expect(wiredOk.unproven).toEqual([]);
    expect(wiredOk.executableRecipes.has('fixture_sym_job')).toBe(true);
    const wiredExcl = checkStartReachability(
      registry,
      minimalStart('sym_w_excl', 'site_sym_wired_excl', { recipes: [...wiredScope] }),
      { sites: new Set(['site_sym_wired_excl']), recipes: wiredScope },
    );
    expect(wiredExcl.executableRecipes.has('fixture_sym_job')).toBe(false);
  });

  it('accounts for solar battery charging efficiency in constructible copy bounds', () => {
    const registry = fresh();
    registry.dayCycle = undefined;
    putItem(registry, materialItem('fixture_sc_panel_part'));
    putItem(registry, materialItem('fixture_sc_out'));
    // 12h lit (dawn+day) at 100W, 12h dark (dusk+night) at 0W, 100W load, 50% chargeEff / 100% dischargeEff.
    // Two panels store 600 Wh vs 1200 Wh night deficit (fail infinite cover); three store 1200 Wh (sustain cycle).
    putPowerDevice(registry, {
      id: 'fixture_sc_solar_dev',
      kind: 'solar',
      priority: 0,
      outputWatts: { night: 0, dawn: 100, day: 100, dusk: 0 },
    });
    putPowerDevice(registry, {
      id: 'fixture_sc_bat_dev',
      kind: 'battery',
      priority: 0,
      capacityWh: 2000,
      chargeEfficiency: 0.5,
      dischargeEfficiency: 1,
    });
    putPowerDevice(registry, { id: 'fixture_sc_mill100_dev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sc_panel',
      power: { device: 'fixture_sc_solar_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sc_bat',
      power: { device: 'fixture_sc_bat_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sc_mill100',
      workstation: { id: 'fixture_sc_ws100', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_sc_mill100_dev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_sc_build_panel', 'fixture_sc_out', {
        result: { entity: 'fixture_sc_panel', count: 1 },
        placementReviewOrder: 'spot-first',
        components: [[{ item: 'fixture_sc_panel_part', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_sc_long_job', 'fixture_sc_out', {
        timeGameMinutes: gameMinutes(7200),
        workstation: 'fixture_sc_ws100',
      }),
    );
    registry.templates.set('fixture_sc_solar_tpl', {
      id: 'fixture_sc_solar_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['BM']],
      palette: {
        B: { furniture: 'fixture_sc_bat', stored: 0.25 },
        M: { furniture: 'fixture_sc_mill100' },
      },
    });
    registry.layouts.set('site_sc_solar', simpleLayout('site_sc_solar', 'fixture_sc_solar_tpl'));
    const solarScope = new Set(['fixture_sc_build_panel', 'fixture_sc_long_job']);
    const twoPanels = checkStartReachability(
      registry,
      minimalStart('sc_2p', 'site_sc_solar', {
        recipes: [...solarScope],
        kit: pileKit([{ id: 'p', item: 'fixture_sc_panel_part', count: 2 }]),
      }),
      { sites: new Set(['site_sc_solar']), recipes: solarScope },
    );
    expect(twoPanels.executableRecipes.has('fixture_sc_long_job')).toBe(false);
    const threePanels = checkStartReachability(
      registry,
      minimalStart('sc_3p', 'site_sc_solar', {
        recipes: [...solarScope],
        kit: pileKit([{ id: 'p', item: 'fixture_sc_panel_part', count: 3 }]),
      }),
      { sites: new Set(['site_sc_solar']), recipes: solarScope },
    );
    expect(threePanels.unproven).toEqual([]);
    expect(threePanels.executableRecipes.has('fixture_sc_long_job')).toBe(true);
  });

  it('reports socket-provider copy-cap truncation when constructible copies exceed the cap', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_sc_gen_part'));
    putItem(registry, materialItem('fixture_sc_out'));
    // 9 x 10W 2-socket providers + 9 cables power an unwired 90W machine; 18 x 10W for 180W exceeds copy cap and emits unproven.
    putPowerDevice(registry, { id: 'fixture_sc_10w_dev', kind: 'inexhaustible', priority: 0, outputWatts: 10 });
    putPowerDevice(registry, { id: 'fixture_sc_90w_dev', kind: 'consumer', priority: 1, demandWatts: 90 });
    putPowerDevice(registry, { id: 'fixture_sc_180w_dev', kind: 'consumer', priority: 1, demandWatts: 180 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sc_gen10',
      power: { device: 'fixture_sc_10w_dev', fuelLitres: 0, enabled: true, sockets: TWO_SOCKETS },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sc_mill90',
      workstation: { id: 'fixture_sc_ws90', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_sc_90w_dev', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sc_mill180',
      workstation: { id: 'fixture_sc_ws180', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_sc_180w_dev', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_sc_build_gen10', 'fixture_sc_out', {
        result: { entity: 'fixture_sc_gen10', count: 1 },
        placementReviewOrder: 'spot-first',
        components: [[{ item: 'fixture_sc_gen_part', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_sc_job90', 'fixture_sc_out', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_sc_ws90',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_sc_job180', 'fixture_sc_out', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_sc_ws180',
      }),
    );
    registry.templates.set('fixture_sc_m90_tpl', {
      id: 'fixture_sc_m90_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['M']],
      palette: { M: { furniture: 'fixture_sc_mill90' } },
    });
    registry.templates.set('fixture_sc_m180_tpl', {
      id: 'fixture_sc_m180_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['M']],
      palette: { M: { furniture: 'fixture_sc_mill180' } },
    });
    registry.layouts.set('site_sc_90', {
      ...simpleLayout('site_sc_90', 'fixture_sc_m90_tpl'),
      buildings: [{ template: 'fixture_sc_m90_tpl', position: [1, 0, 1], rotation: 0, wired: false }],
    });
    registry.layouts.set('site_sc_180', {
      ...simpleLayout('site_sc_180', 'fixture_sc_m180_tpl'),
      buildings: [{ template: 'fixture_sc_m180_tpl', position: [1, 0, 1], rotation: 0, wired: false }],
    });
    const scope90 = new Set(['fixture_sc_build_gen10', 'fixture_sc_job90']);
    const eightCopies = checkStartReachability(
      registry,
      minimalStart('sc_8', 'site_sc_90', {
        recipes: [...scope90],
        kit: pileKit([
          { id: 'p', item: 'fixture_sc_gen_part', count: 8 },
          { id: 'c', item: 'power_cable', count: 9 },
        ]),
      }),
      { sites: new Set(['site_sc_90']), recipes: scope90 },
    );
    expect(eightCopies.executableRecipes.has('fixture_sc_job90')).toBe(false);
    const nineCopies = checkStartReachability(
      registry,
      minimalStart('sc_9', 'site_sc_90', {
        recipes: [...scope90],
        kit: pileKit([
          { id: 'p', item: 'fixture_sc_gen_part', count: 9 },
          { id: 'c', item: 'power_cable', count: 9 },
        ]),
      }),
      { sites: new Set(['site_sc_90']), recipes: scope90 },
    );
    expect(nineCopies.unproven).toEqual([]);
    expect(nineCopies.executableRecipes.has('fixture_sc_job90')).toBe(true);

    const scope180 = new Set(['fixture_sc_build_gen10', 'fixture_sc_job180']);
    const overCap = checkStartReachability(
      registry,
      minimalStart('sc_18', 'site_sc_180', {
        recipes: [...scope180],
        kit: pileKit([
          { id: 'p', item: 'fixture_sc_gen_part', count: 18 },
          { id: 'c', item: 'power_cable', count: 18 },
        ]),
      }),
      { sites: new Set(['site_sc_180']), recipes: scope180 },
    );
    expect(overCap.unproven.some((d) => d.code === 'unproven-power-subset')).toBe(true);
  });

  it('prevents cannibalizing initially working required housing slots via quality-provider and charger paths', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_hc_part'));
    putItem(registry, materialItem('fixture_hc_mid'));
    putItem(registry, materialItem('fixture_hc_out'));
    putItem(
      registry,
      materialItem('fixture_hc_cell', {
        consumable: { capacity: 100, rechargeable: { microjoulesPerCharge: 1_800_000_000 } },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_hc_drill', {
        category: 'tool',
        tool: { qualities: { fixturehcd: 1 } },
        consumableSlot: {
          accepts: ['fixture_hc_cell'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(600),
        },
      }),
    );
    putPowerDevice(registry, { id: 'fixture_hc_inf_dev', kind: 'inexhaustible', priority: 0, outputWatts: 500 });
    putPowerDevice(registry, { id: 'fixture_hc_qbench_dev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putPowerDevice(registry, {
      id: 'fixture_hc_chg_dev',
      kind: 'consumer',
      priority: 1,
      demandWatts: 100,
    });
    // Parts-only housing: no ruin, no takeApart.yield, no seeded failure, noncritical required slot starting intact.
    registry.partBlueprints.set('fixture_hc_bp', {
      id: 'fixture_hc_bp',
      slots: [
        {
          id: 'coil',
          name: 'coil',
          accepts: ['fixture_hc_part'],
          initial: { item: 'fixture_hc_part', condition: [1, 1] },
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_hc_gen',
      takeApart: { parts: 'fixture_hc_bp' },
      power: {
        device: 'fixture_hc_inf_dev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'coil', parts: ['fixture_hc_part'] }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_hc_qbench',
      workstation: { id: 'fixture_hc_qws', qualities: { fixturehcq: 1 }, workFactorBonus: 0 },
      power: { device: 'fixture_hc_qbench_dev', fuelLitres: 0, enabled: false },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_hc_charger',
      container: { pockets: [{ grid: [2, 2], handlingSimSeconds: simSeconds(1) }], accepts: ['fixture_hc_cell'] },
      charger: { pocket: 0, efficiency: 1 },
      power: { device: 'fixture_hc_chg_dev', fuelLitres: 0, enabled: false },
    });

    // Path 1 (quality provider): consuming fixture_hc_part cannot strip the generator powering fixture_hc_qbench.
    putRecipe(
      registry,
      plainRecipe('fixture_hc_qjob', 'fixture_hc_out', {
        timeGameMinutes: gameMinutes(10),
        qualities: { fixturehcq: 1 },
        components: [[{ item: 'fixture_hc_part', count: 1 }]],
      }),
    );
    // Path 2 (charger): step 1 strips fixture_hc_part & drains cell to 0; step 2 requires recharging cell afterward.
    putRecipe(
      registry,
      plainRecipe('fixture_hc_cstep1', 'fixture_hc_mid', {
        timeGameMinutes: gameMinutes(10),
        qualities: { fixturehcd: 1 },
        components: [[{ item: 'fixture_hc_part', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_hc_cstep2', 'fixture_hc_out', {
        timeGameMinutes: gameMinutes(10),
        qualities: { fixturehcd: 1 },
        components: [[{ item: 'fixture_hc_mid', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_hc_tpl', {
      id: 'fixture_hc_tpl',
      lootContext: fixtureLootContext(),
      size: [3, 1, 1],
      layers: [['GQC']],
      palette: {
        G: { furniture: 'fixture_hc_gen' },
        Q: { furniture: 'fixture_hc_qbench' },
        C: { furniture: 'fixture_hc_charger' },
      },
    });
    registry.layouts.set('site_hc', simpleLayout('site_hc', 'fixture_hc_tpl'));

    const qScope = new Set(['fixture_hc_qjob']);
    const qNoSpare = checkStartReachability(registry, minimalStart('hc_q_no', 'site_hc', { recipes: [...qScope] }), {
      sites: new Set(['site_hc']),
      recipes: qScope,
    });
    expect(qNoSpare.executableRecipes.has('fixture_hc_qjob')).toBe(false);
    const qWithSpare = checkStartReachability(
      registry,
      minimalStart('hc_q_ok', 'site_hc', {
        recipes: [...qScope],
        kit: pileKit([{ id: 'p', item: 'fixture_hc_part', count: 1 }]),
      }),
      { sites: new Set(['site_hc']), recipes: qScope },
    );
    expect(qWithSpare.unproven).toEqual([]);
    expect(qWithSpare.executableRecipes.has('fixture_hc_qjob')).toBe(true);

    const cScope = new Set(['fixture_hc_cstep1', 'fixture_hc_cstep2']);
    const cNoSpare = checkStartReachability(
      registry,
      minimalStart('hc_c_no', 'site_hc', {
        recipes: [...cScope],
        kit: pileKit([
          { id: 'd', item: 'fixture_hc_drill', count: 1 },
          { id: 'cell', item: 'fixture_hc_cell', count: 1 },
        ]),
      }),
      { sites: new Set(['site_hc']), recipes: cScope },
    );
    expect(cNoSpare.executableRecipes.has('fixture_hc_cstep2')).toBe(false);
    const cWithSpare = checkStartReachability(
      registry,
      minimalStart('hc_c_ok', 'site_hc', {
        recipes: [...cScope],
        kit: pileKit([
          { id: 'd', item: 'fixture_hc_drill', count: 1 },
          { id: 'cell', item: 'fixture_hc_cell', count: 1 },
          { id: 'p', item: 'fixture_hc_part', count: 1 },
        ]),
      }),
      { sites: new Set(['site_hc']), recipes: cScope },
    );
    expect(cWithSpare.unproven).toEqual([]);
    expect(cWithSpare.executableRecipes.has('fixture_hc_cstep2')).toBe(true);
  });

  it('invalidates power closure when an alternate or deferred recipe adds copies of an existing service part', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_inv_part'));
    putItem(registry, materialItem('fixture_inv_ore'));
    putItem(registry, materialItem('fixture_inv_ingot'));
    putItem(registry, materialItem('fixture_inv_train_mat'));
    putItem(registry, materialItem('fixture_inv_alt_mat'));
    putItem(registry, materialItem('fixture_inv_out'));
    putPowerDevice(registry, {
      id: 'fixture_inv_gen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 200,
      burnLitresPerGameHour: 1,
    });
    putPowerDevice(registry, { id: 'fixture_inv_mill_dev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_inv_bp', {
      id: 'fixture_inv_bp',
      slots: ['coil_a', 'coil_b'].map((slotId) => ({
        id: slotId,
        name: slotId,
        accepts: ['fixture_inv_part'],
        service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
      })),
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_inv_gen',
      takeApart: { parts: 'fixture_inv_bp' },
      power: {
        device: 'fixture_inv_gen_dev',
        fuelLitres: 5,
        enabled: true,
        requires: [
          { slot: 'coil_a', parts: ['fixture_inv_part'], critical: true },
          { slot: 'coil_b', parts: ['fixture_inv_part'], critical: true },
        ],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_inv_mill',
      workstation: { id: 'fixture_inv_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_inv_mill_dev', fuelLitres: 0, enabled: false },
    });
    setProgression(registry, { practicePerLevel: 10, attributes: undefined });
    putRecipe(
      registry,
      plainRecipe('fixture_inv_train', 'fixture_inv_ingot', {
        timeGameMinutes: gameMinutes(10),
        components: [[{ item: 'fixture_inv_ore', count: 1 }]],
        skills: { crafting: 0 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_inv_train_b', 'fixture_inv_out', {
        timeGameMinutes: gameMinutes(10),
        components: [[{ item: 'fixture_inv_train_mat', count: 1 }]],
        skills: { crafting: 0 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_inv_craft_part', 'fixture_inv_part', {
        skillUnlock: { skill: 'crafting', level: 1 },
        components: [[{ item: 'fixture_inv_ingot', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_inv_alt_part', 'fixture_inv_part', {
        skillUnlock: { skill: 'crafting', level: 1 },
        components: [[{ item: 'fixture_inv_alt_mat', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_inv_direct_part', 'fixture_inv_part', {
        components: [[{ item: 'fixture_inv_ore', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_inv_job', 'fixture_inv_out', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_inv_ws',
      }),
    );
    registry.templates.set('fixture_inv_tpl', {
      id: 'fixture_inv_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_inv_gen' }, M: { furniture: 'fixture_inv_mill' } },
    });
    registry.layouts.set('site_inv', simpleLayout('site_inv', 'fixture_inv_tpl'));

    // Case A: 1 direct part already in state.items (fails 2-slot power); skill-unlocked recipe adds 2nd copy and re-evaluates power.
    const deferredScope = new Set(['fixture_inv_train', 'fixture_inv_craft_part', 'fixture_inv_job']);
    const deferredOk = checkStartReachability(
      registry,
      minimalStart('inv_def_ok', 'site_inv', {
        recipes: ['fixture_inv_train', 'fixture_inv_job'],
        kit: pileKit([
          { id: 'p', item: 'fixture_inv_part', count: 1 },
          { id: 'o', item: 'fixture_inv_ore', count: 1 },
        ]),
      }),
      { sites: new Set(['site_inv']), recipes: deferredScope },
    );
    expect(deferredOk.unproven).toEqual([]);
    expect(deferredOk.executableRecipes.has('fixture_inv_job')).toBe(true);
    const deferredFail = checkStartReachability(
      registry,
      minimalStart('inv_def_fail', 'site_inv', {
        recipes: ['fixture_inv_train', 'fixture_inv_job'],
        kit: pileKit([{ id: 'p', item: 'fixture_inv_part', count: 1 }]),
      }),
      { sites: new Set(['site_inv']), recipes: deferredScope },
    );
    expect(deferredFail.executableRecipes.has('fixture_inv_job')).toBe(false);

    // Case B: part is already craftable (only 1 copy via ore); skill-unlocked alternate recipe adds 2nd copy via alt_mat.
    const altScope = new Set([
      'fixture_inv_train_b',
      'fixture_inv_direct_part',
      'fixture_inv_alt_part',
      'fixture_inv_job',
    ]);
    const altOk = checkStartReachability(
      registry,
      minimalStart('inv_alt_ok', 'site_inv', {
        recipes: ['fixture_inv_train_b', 'fixture_inv_direct_part', 'fixture_inv_job'],
        kit: pileKit([
          { id: 'o', item: 'fixture_inv_ore', count: 1 },
          { id: 't', item: 'fixture_inv_train_mat', count: 1 },
          { id: 'a', item: 'fixture_inv_alt_mat', count: 1 },
        ]),
      }),
      { sites: new Set(['site_inv']), recipes: altScope },
    );
    expect(altOk.unproven).toEqual([]);
    expect(altOk.executableRecipes.has('fixture_inv_job')).toBe(true);

    // Negative control: without alt_mat, only 1 part can be produced from 1 ore, so 2 slots fail.
    const altFail = checkStartReachability(
      registry,
      minimalStart('inv_alt_fail', 'site_inv', {
        recipes: ['fixture_inv_train_b', 'fixture_inv_direct_part', 'fixture_inv_job'],
        kit: pileKit([
          { id: 'o', item: 'fixture_inv_ore', count: 1 },
          { id: 't', item: 'fixture_inv_train_mat', count: 1 },
        ]),
      }),
      { sites: new Set(['site_inv']), recipes: altScope },
    );
    expect(altFail.executableRecipes.has('fixture_inv_job')).toBe(false);
  });

  it('supports mixed powered-workstation, powered-quality, and fuelled-tool combinations during skill training', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_sq_out'));
    putItem(
      registry,
      materialItem('fixture_sq_cell', {
        consumable: { capacity: 100 },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_sq_hand_tool', {
        category: 'tool',
        tool: { qualities: { fixturesqhand: 1 } },
        consumableSlot: {
          accepts: ['fixture_sq_cell'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(300),
        },
      }),
    );
    putPowerDevice(registry, {
      id: 'fixture_sq_gen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 200,
      burnLitresPerGameHour: 1,
    });
    putPowerDevice(registry, { id: 'fixture_sq_m1_dev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putPowerDevice(registry, { id: 'fixture_sq_m2_dev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sq_gen1',
      power: { device: 'fixture_sq_gen_dev', fuelLitres: 0.5, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sq_gen2_ok',
      power: { device: 'fixture_sq_gen_dev', fuelLitres: 0.5, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sq_gen2_low',
      power: { device: 'fixture_sq_gen_dev', fuelLitres: 0.05, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sq_primary',
      workstation: { id: 'fixture_sq_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_sq_m1_dev', fuelLitres: 0, enabled: false },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sq_qbench',
      workstation: { id: 'fixture_sq_qws', qualities: { fixturesqq: 1 }, workFactorBonus: 0 },
      power: { device: 'fixture_sq_m2_dev', fuelLitres: 0, enabled: false },
    });
    setProgression(registry, { practicePerLevel: 10, attributes: undefined });
    // Scenario A: powered primary workstation + independently powered quality bench.
    putRecipe(
      registry,
      plainRecipe('fixture_sq_train_dual_m', 'fixture_sq_out', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_sq_ws',
        qualities: { fixturesqq: 1 },
        skills: { crafting: 0 },
      }),
    );
    // Scenario B: fuelled handheld tool + independently powered quality bench.
    putRecipe(
      registry,
      plainRecipe('fixture_sq_train_hand_m', 'fixture_sq_out', {
        timeGameMinutes: gameMinutes(10),
        qualities: { fixturesqhand: 1, fixturesqq: 1 },
        skills: { crafting: 0 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_sq_unlocked', 'fixture_sq_out', {
        skillUnlock: { skill: 'crafting', level: 1 },
      }),
    );
    registry.templates.set('fixture_sq_p1_tpl', {
      id: 'fixture_sq_p1_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GP']],
      palette: { G: { furniture: 'fixture_sq_gen1' }, P: { furniture: 'fixture_sq_primary' } },
    });
    registry.templates.set('fixture_sq_q_ok_tpl', {
      id: 'fixture_sq_q_ok_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GQ']],
      palette: { G: { furniture: 'fixture_sq_gen2_ok' }, Q: { furniture: 'fixture_sq_qbench' } },
    });
    registry.templates.set('fixture_sq_q_low_tpl', {
      id: 'fixture_sq_q_low_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GQ']],
      palette: { G: { furniture: 'fixture_sq_gen2_low' }, Q: { furniture: 'fixture_sq_qbench' } },
    });
    registry.layouts.set('site_sq_ok', {
      ...simpleLayout('site_sq_ok', 'fixture_sq_p1_tpl'),
      buildings: [
        { template: 'fixture_sq_p1_tpl', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_sq_q_ok_tpl', position: [5, 0, 1], rotation: 0 },
      ],
    });
    registry.layouts.set('site_sq_low', {
      ...simpleLayout('site_sq_low', 'fixture_sq_p1_tpl'),
      buildings: [
        { template: 'fixture_sq_p1_tpl', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_sq_q_low_tpl', position: [5, 0, 1], rotation: 0 },
      ],
    });

    const dualScope = new Set(['fixture_sq_train_dual_m', 'fixture_sq_unlocked']);
    const dualOk = checkStartReachability(
      registry,
      minimalStart('sq_dual_ok', 'site_sq_ok', { recipes: ['fixture_sq_train_dual_m'] }),
      { sites: new Set(['site_sq_ok']), recipes: dualScope },
    );
    expect(dualOk.unproven).toEqual([]);
    expect(dualOk.executableRecipes.has('fixture_sq_unlocked')).toBe(true);
    const dualLow = checkStartReachability(
      registry,
      minimalStart('sq_dual_low', 'site_sq_low', { recipes: ['fixture_sq_train_dual_m'] }),
      { sites: new Set(['site_sq_low']), recipes: dualScope },
    );
    expect(dualLow.executableRecipes.has('fixture_sq_unlocked')).toBe(false);

    const handScope = new Set(['fixture_sq_train_hand_m', 'fixture_sq_unlocked']);
    const handOk = checkStartReachability(
      registry,
      minimalStart('sq_hand_ok', 'site_sq_ok', {
        recipes: ['fixture_sq_train_hand_m'],
        kit: pileKit([
          { id: 't', item: 'fixture_sq_hand_tool', count: 1 },
          { id: 'c', item: 'fixture_sq_cell', count: 1 },
        ]),
      }),
      { sites: new Set(['site_sq_ok']), recipes: handScope },
    );
    expect(handOk.unproven).toEqual([]);
    expect(handOk.executableRecipes.has('fixture_sq_unlocked')).toBe(true);
    const handNoCell = checkStartReachability(
      registry,
      minimalStart('sq_hand_nocell', 'site_sq_ok', {
        recipes: ['fixture_sq_train_hand_m'],
        kit: pileKit([{ id: 't', item: 'fixture_sq_hand_tool', count: 1 }]),
      }),
      { sites: new Set(['site_sq_ok']), recipes: handScope },
    );
    expect(handNoCell.executableRecipes.has('fixture_sq_unlocked')).toBe(false);
    const handLowPower = checkStartReachability(
      registry,
      minimalStart('sq_hand_lowp', 'site_sq_low', {
        recipes: ['fixture_sq_train_hand_m'],
        kit: pileKit([
          { id: 't', item: 'fixture_sq_hand_tool', count: 1 },
          { id: 'c', item: 'fixture_sq_cell', count: 1 },
        ]),
      }),
      { sites: new Set(['site_sq_low']), recipes: handScope },
    );
    expect(handLowPower.executableRecipes.has('fixture_sq_unlocked')).toBe(false);
  });

  it('retains faster powered workstations when duration governs an independent finite quality machine', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_spw_out'));
    putPowerDevice(registry, { id: 'fixture_spw_inf_dev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, {
      id: 'fixture_spw_gen_dev',
      kind: 'generator',
      priority: 0,
      outputWatts: 200,
      burnLitresPerGameHour: 1,
    });
    putPowerDevice(registry, { id: 'fixture_spw_ws_dev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putPowerDevice(registry, { id: 'fixture_spw_q_dev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_spw_inf',
      power: { device: 'fixture_spw_inf_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_spw_gen_fast',
      power: { device: 'fixture_spw_gen_dev', fuelLitres: 0.5, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_spw_gen_q12',
      power: { device: 'fixture_spw_gen_dev', fuelLitres: 0.2, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_spw_gen_q8',
      power: { device: 'fixture_spw_gen_dev', fuelLitres: 0.13, enabled: true },
    });
    // Case A: slow unpowered workstation (bonus 0 -> 20m) alongside faster powered workstation (bonus 0.5 -> 10m).
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_spw_slow_unp',
      workstation: { id: 'fixture_spw_ws_a', qualities: {}, workFactorBonus: 0 },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_spw_fast_pwr_a',
      workstation: { id: 'fixture_spw_ws_a', qualities: {}, workFactorBonus: 0.5 },
      power: { device: 'fixture_spw_ws_dev', fuelLitres: 0, enabled: false },
    });
    // Case B: slow zero-cost powered workstation (bonus 0 -> 20m) ordered before faster finite powered workstation (bonus 0.5 -> 10m).
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_spw_a_slow_pwr',
      workstation: { id: 'fixture_spw_ws_b', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_spw_ws_dev', fuelLitres: 0, enabled: false },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_spw_z_fast_pwr',
      workstation: { id: 'fixture_spw_ws_b', qualities: {}, workFactorBonus: 0.5 },
      power: { device: 'fixture_spw_ws_dev', fuelLitres: 0, enabled: false },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_spw_qbench',
      workstation: { id: 'fixture_spw_qws', qualities: { fixturespwq: 1 }, workFactorBonus: 0 },
      power: { device: 'fixture_spw_q_dev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_spw_job_a', 'fixture_spw_out', {
        timeGameMinutes: gameMinutes(20),
        workstation: 'fixture_spw_ws_a',
        qualities: { fixturespwq: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_spw_job_b', 'fixture_spw_out', {
        timeGameMinutes: gameMinutes(20),
        workstation: 'fixture_spw_ws_b',
        qualities: { fixturespwq: 1 },
      }),
    );
    registry.templates.set('fixture_spw_a_tpl', {
      id: 'fixture_spw_a_tpl',
      lootContext: fixtureLootContext(),
      size: [3, 1, 1],
      layers: [['SGF']],
      palette: {
        S: { furniture: 'fixture_spw_slow_unp' },
        G: { furniture: 'fixture_spw_gen_fast' },
        F: { furniture: 'fixture_spw_fast_pwr_a' },
      },
    });
    registry.templates.set('fixture_spw_b_slow_tpl', {
      id: 'fixture_spw_b_slow_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['IS']],
      palette: { I: { furniture: 'fixture_spw_inf' }, S: { furniture: 'fixture_spw_a_slow_pwr' } },
    });
    registry.templates.set('fixture_spw_b_fast_tpl', {
      id: 'fixture_spw_b_fast_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GF']],
      palette: { G: { furniture: 'fixture_spw_gen_fast' }, F: { furniture: 'fixture_spw_z_fast_pwr' } },
    });
    registry.templates.set('fixture_spw_q12_tpl', {
      id: 'fixture_spw_q12_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GQ']],
      palette: { G: { furniture: 'fixture_spw_gen_q12' }, Q: { furniture: 'fixture_spw_qbench' } },
    });
    registry.templates.set('fixture_spw_q8_tpl', {
      id: 'fixture_spw_q8_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GQ']],
      palette: { G: { furniture: 'fixture_spw_gen_q8' }, Q: { furniture: 'fixture_spw_qbench' } },
    });

    registry.layouts.set('site_spw_a_ok', {
      ...simpleLayout('site_spw_a_ok', 'fixture_spw_a_tpl'),
      buildings: [
        { template: 'fixture_spw_a_tpl', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_spw_q12_tpl', position: [6, 0, 1], rotation: 0 },
      ],
    });
    registry.layouts.set('site_spw_a_fail', {
      ...simpleLayout('site_spw_a_fail', 'fixture_spw_a_tpl'),
      buildings: [
        { template: 'fixture_spw_a_tpl', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_spw_q8_tpl', position: [6, 0, 1], rotation: 0 },
      ],
    });
    const scopeA = new Set(['fixture_spw_job_a']);
    const resAOk = checkStartReachability(
      registry,
      minimalStart('spw_a_ok', 'site_spw_a_ok', { recipes: [...scopeA] }),
      {
        sites: new Set(['site_spw_a_ok']),
        recipes: scopeA,
      },
    );
    expect(resAOk.unproven).toEqual([]);
    expect(resAOk.executableRecipes.has('fixture_spw_job_a')).toBe(true);
    const resAFail = checkStartReachability(
      registry,
      minimalStart('spw_a_fail', 'site_spw_a_fail', { recipes: [...scopeA] }),
      { sites: new Set(['site_spw_a_fail']), recipes: scopeA },
    );
    expect(resAFail.executableRecipes.has('fixture_spw_job_a')).toBe(false);

    registry.layouts.set('site_spw_b_ok', {
      ...simpleLayout('site_spw_b_ok', 'fixture_spw_b_slow_tpl'),
      buildings: [
        { template: 'fixture_spw_b_slow_tpl', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_spw_b_fast_tpl', position: [4, 0, 1], rotation: 0 },
        { template: 'fixture_spw_q12_tpl', position: [7, 0, 1], rotation: 0 },
      ],
    });
    registry.layouts.set('site_spw_b_fail', {
      ...simpleLayout('site_spw_b_fail', 'fixture_spw_b_slow_tpl'),
      buildings: [
        { template: 'fixture_spw_b_slow_tpl', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_spw_b_fast_tpl', position: [4, 0, 1], rotation: 0 },
        { template: 'fixture_spw_q8_tpl', position: [7, 0, 1], rotation: 0 },
      ],
    });
    const scopeB = new Set(['fixture_spw_job_b']);
    const resBOk = checkStartReachability(
      registry,
      minimalStart('spw_b_ok', 'site_spw_b_ok', { recipes: [...scopeB] }),
      {
        sites: new Set(['site_spw_b_ok']),
        recipes: scopeB,
      },
    );
    expect(resBOk.unproven).toEqual([]);
    expect(resBOk.executableRecipes.has('fixture_spw_job_b')).toBe(true);
    const resBFail = checkStartReachability(
      registry,
      minimalStart('spw_b_fail', 'site_spw_b_fail', { recipes: [...scopeB] }),
      { sites: new Set(['site_spw_b_fail']), recipes: scopeB },
    );
    expect(resBFail.executableRecipes.has('fixture_spw_job_b')).toBe(false);
  });

  it('reports unproven when pooled witness binding enumeration hits MAX_WITNESS_BINDINGS', () => {
    const threeSockets = [...ONE_SOCKET, ...ONE_SOCKET, ...ONE_SOCKET];
    const runPoolCase = (leafCount: number) => {
      const hubCount = leafCount - 1;
      const registry = fresh();
      putItem(registry, materialItem('fixture_bt_seed'));
      putItem(registry, materialItem('fixture_bt_m1'));
      putItem(registry, materialItem('fixture_bt_m2'));
      putItem(registry, materialItem('fixture_bt_out'));
      // Tree-socket uniqueness: 1-socket mill + 1-socket 100W leaves + 3-socket 10W hubs with
      // (leafCount + hubCount) cables uniquely forces exactly leafCount leaves and hubCount hubs.
      putPowerDevice(registry, {
        id: 'fixture_bt_leaf_dev',
        kind: 'generator',
        priority: 0,
        outputWatts: 100,
        burnLitresPerGameHour: 1,
      });
      putPowerDevice(registry, {
        id: 'fixture_bt_hub_dev',
        kind: 'generator',
        priority: 0,
        outputWatts: 10,
        burnLitresPerGameHour: 1,
      });
      putPowerDevice(registry, {
        id: 'fixture_bt_mdev',
        kind: 'consumer',
        priority: 1,
        demandWatts: leafCount * 100 + hubCount * 10,
      });
      putFurniture(registry, {
        ...registry.furniture.get('fixture_box')!,
        id: 'fixture_bt_leaf',
        power: { device: 'fixture_bt_leaf_dev', fuelLitres: 0.3, enabled: true, sockets: ONE_SOCKET },
      });
      putFurniture(registry, {
        ...registry.furniture.get('fixture_box')!,
        id: 'fixture_bt_hub',
        power: { device: 'fixture_bt_hub_dev', fuelLitres: 0.3, enabled: true, sockets: threeSockets },
      });
      putFurniture(registry, {
        ...registry.furniture.get('fixture_box')!,
        id: 'fixture_bt_mill',
        workstation: { id: 'fixture_bt_ws', qualities: {}, workFactorBonus: 0 },
        power: { device: 'fixture_bt_mdev', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
      });
      registry.templates.set('fixture_bt_ltpl', {
        id: 'fixture_bt_ltpl',
        lootContext: fixtureLootContext(),
        size: [1, 1, 1],
        layers: [['L']],
        palette: { L: { furniture: 'fixture_bt_leaf' } },
      });
      registry.templates.set('fixture_bt_htpl', {
        id: 'fixture_bt_htpl',
        lootContext: fixtureLootContext(),
        size: [1, 1, 1],
        layers: [['H']],
        palette: { H: { furniture: 'fixture_bt_hub' } },
      });
      registry.templates.set('fixture_bt_mtpl', {
        id: 'fixture_bt_mtpl',
        lootContext: fixtureLootContext(),
        size: [1, 1, 1],
        layers: [['M']],
        palette: { M: { furniture: 'fixture_bt_mill' } },
      });
      const buildings: NonNullable<SiteLayoutDef['buildings']>[number][] = [
        { template: 'fixture_bt_mtpl', position: [1, 0, 5], rotation: 0, wired: false },
      ];
      for (let i = 0; i < leafCount * 2; i += 1) {
        buildings.push({ template: 'fixture_bt_ltpl', position: [1 + i * 2, 0, 1], rotation: 0, wired: false });
      }
      for (let i = 0; i < hubCount * 2; i += 1) {
        buildings.push({ template: 'fixture_bt_htpl', position: [1 + i * 2, 0, 3], rotation: 0, wired: false });
      }
      const siteId = `site_bt_${leafCount}`;
      registry.layouts.set(siteId, {
        ...simpleLayout(siteId, 'fixture_bt_mtpl'),
        bounds: { x0: 0, z0: 0, x1: 40, z1: 8 },
        buildings,
      });
      // Step 1 (6m, 1 seed) splits both pools into equal (18m, 12m) halves. Step 2 (11m) preserves
      // all 18m copies for Step 3 (15m) only on the very last binding (all 12m copies):
      // leafCount=7 stays within `packages/engine/src/core/reachabilityPower.ts`, `MAX_WITNESS_BINDINGS`
      // (exact, succeeds); leafCount=8 exceeds `packages/engine/src/core/reachabilityPower.ts`,
      // `MAX_WITNESS_BINDINGS` (truncated -> unproven).
      putRecipe(
        registry,
        plainRecipe('fixture_bt_step1', 'fixture_bt_m1', {
          timeGameMinutes: gameMinutes(6),
          workstation: 'fixture_bt_ws',
          components: [[{ item: 'fixture_bt_seed', count: 1 }]],
        }),
      );
      putRecipe(
        registry,
        plainRecipe('fixture_bt_step2', 'fixture_bt_m2', {
          timeGameMinutes: gameMinutes(11),
          workstation: 'fixture_bt_ws',
          components: [[{ item: 'fixture_bt_m1', count: 1 }]],
        }),
      );
      putRecipe(
        registry,
        plainRecipe('fixture_bt_step3', 'fixture_bt_out', {
          timeGameMinutes: gameMinutes(15),
          workstation: 'fixture_bt_ws',
          components: [[{ item: 'fixture_bt_m2', count: 1 }]],
        }),
      );
      const scope = new Set(['fixture_bt_step1', 'fixture_bt_step2', 'fixture_bt_step3']);
      return checkStartReachability(
        registry,
        minimalStart(`bt_${leafCount}`, siteId, {
          recipes: [...scope],
          kit: pileKit([
            { id: 'c', item: 'power_cable', count: leafCount + hubCount },
            { id: 's', item: 'fixture_bt_seed', count: 1 },
          ]),
        }),
        { sites: new Set([siteId]), recipes: scope },
      );
    };

    const exact56 = runPoolCase(7);
    expect(exact56.unproven).toEqual([]);
    expect(exact56.executableRecipes.has('fixture_bt_step3')).toBe(true);

    const truncated72 = runPoolCase(8);
    expect(truncated72.executableRecipes.has('fixture_bt_step3')).toBe(false);
    expect(truncated72.unproven.some((d) => d.code === 'unproven-constructive-bound')).toBe(true);
  });

  it('preserves distinct finite serviceable generators across sequential operations', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_sg_coil'));
    putItem(registry, materialItem('fixture_sg_mid'));
    putItem(registry, materialItem('fixture_sg_out'));
    putPowerDevice(registry, {
      id: 'fixture_sg_gdev',
      kind: 'generator',
      priority: 0,
      outputWatts: 100,
      burnLitresPerGameHour: 1,
    });
    putPowerDevice(registry, { id: 'fixture_sg_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_sg_bp', {
      id: 'fixture_sg_bp',
      failure: { among: ['coil'] },
      slots: [
        {
          id: 'coil',
          name: 'coil',
          accepts: ['fixture_sg_coil'],
          initial: { item: 'fixture_sg_coil', condition: [0.5, 1] },
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sg_gen',
      takeApart: { parts: 'fixture_sg_bp' },
      power: {
        device: 'fixture_sg_gdev',
        fuelLitres: 0.2,
        enabled: true,
        sockets: ONE_SOCKET,
        requires: [{ slot: 'coil', parts: ['fixture_sg_coil'], critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sg_mill',
      workstation: { id: 'fixture_sg_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_sg_mdev', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_sg_step1', 'fixture_sg_mid', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_sg_ws',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_sg_step2', 'fixture_sg_out', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_sg_ws',
        components: [[{ item: 'fixture_sg_mid', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_sg_gtpl', {
      id: 'fixture_sg_gtpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['G']],
      palette: { G: { furniture: 'fixture_sg_gen' } },
    });
    registry.templates.set('fixture_sg_mtpl', {
      id: 'fixture_sg_mtpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['M']],
      palette: { M: { furniture: 'fixture_sg_mill' } },
    });
    registry.layouts.set('site_sg', {
      ...simpleLayout('site_sg', 'fixture_sg_mtpl'),
      buildings: [
        { template: 'fixture_sg_mtpl', position: [1, 0, 1], rotation: 0, wired: false },
        { template: 'fixture_sg_gtpl', position: [3, 0, 1], rotation: 0, wired: false },
        { template: 'fixture_sg_gtpl', position: [5, 0, 1], rotation: 0, wired: false },
      ],
    });
    const scope = new Set(['fixture_sg_step1', 'fixture_sg_step2']);
    const twoParts = checkStartReachability(
      registry,
      minimalStart('sg_ok', 'site_sg', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'c', item: 'power_cable', count: 1 },
          { id: 'p', item: 'fixture_sg_coil', count: 2 },
        ]),
      }),
      { sites: new Set(['site_sg']), recipes: scope },
    );
    expect(twoParts.unproven).toEqual([]);
    expect(twoParts.executableRecipes.has('fixture_sg_step2')).toBe(true);

    const onePart = checkStartReachability(
      registry,
      minimalStart('sg_one', 'site_sg', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'c', item: 'power_cable', count: 1 },
          { id: 'p', item: 'fixture_sg_coil', count: 1 },
        ]),
      }),
      { sites: new Set(['site_sg']), recipes: scope },
    );
    expect(onePart.executableRecipes.has('fixture_sg_step2')).toBe(false);
  });

  it('preserves conditional furniture removal provenance during variant symmetry reduction', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_vs_rare'));
    putItem(registry, materialItem('fixture_vs_junk'));
    putItem(registry, materialItem('fixture_vs_out'));
    putItem(
      registry,
      materialItem('fixture_vs_pry', {
        category: 'tool',
        tool: { qualities: { fixturevsq: 1 } },
      }),
    );
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_vs_target',
      ruin: undefined,
      takeApart: {
        yield: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          yields: [{ item: 'fixture_vs_rare', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
        },
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_vs_dummy',
      ruin: undefined,
      takeApart: {
        yield: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          yields: [{ item: 'fixture_vs_junk', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
        },
      },
    });
    registry.furniture.set('fixture_vs_immovable', {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_vs_immovable',
      massKg: undefined,
      ruin: undefined,
      takeApart: undefined,
    });
    registry.furniture.set('fixture_vs_removable', {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_vs_removable',
      massKg: undefined,
      ruin: undefined,
      takeApart: {
        yield: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: { fixturevsq: 1 },
          yields: [{ item: 'fixture_vs_junk', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
        },
      },
    });
    putPowerDevice(registry, { id: 'fixture_vs_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 100 });
    putPowerDevice(registry, { id: 'fixture_vs_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_vs_gen',
      power: { device: 'fixture_vs_gdev', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_vs_mill',
      workstation: { id: 'fixture_vs_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_vs_mdev', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_vs_job', 'fixture_vs_out', {
        workstation: 'fixture_vs_ws',
        components: [[{ item: 'fixture_vs_rare', count: 1 }]],
      }),
    );
    // Variant 0 blocks target with immovable and dummy with removable; Variant 1 swaps the blockers.
    // Both have identical generators and fixedFurniture/removableFurniture inventories and differ only in
    // conditionalRemovals, so power-variant symmetry reduction must keep Variant 1's generator distinct.
    registry.mapPieces.set(
      'fixture_vs_p_blocked',
      makeFixturePiece(registry, 'fixture_vs_p_blocked', {
        size: [3, 2, 1],
        layers: [['TDG'], ['IR.']],
        palette: {
          T: { furniture: 'fixture_vs_target' },
          D: { furniture: 'fixture_vs_dummy' },
          G: { furniture: 'fixture_vs_gen' },
          I: { furniture: 'fixture_vs_immovable', fixed: true },
          R: { furniture: 'fixture_vs_removable', fixed: true },
        },
      }),
    );
    registry.mapPieces.set(
      'fixture_vs_p_clearable',
      makeFixturePiece(registry, 'fixture_vs_p_clearable', {
        size: [3, 2, 1],
        layers: [['TDG'], ['RI.']],
        palette: {
          T: { furniture: 'fixture_vs_target' },
          D: { furniture: 'fixture_vs_dummy' },
          G: { furniture: 'fixture_vs_gen' },
          I: { furniture: 'fixture_vs_immovable', fixed: true },
          R: { furniture: 'fixture_vs_removable', fixed: true },
        },
      }),
    );
    registry.mapAssemblies.set(
      'fixture_vs_asm_ok',
      makeSingleSlotChoiceAssembly('fixture_vs_asm_ok', [3, 2, 1], ['fixture_vs_p_blocked', 'fixture_vs_p_clearable']),
    );
    registry.mapAssemblies.set(
      'fixture_vs_asm_fail',
      makeSingleSlotChoiceAssembly('fixture_vs_asm_fail', [3, 2, 1], ['fixture_vs_p_blocked', 'fixture_vs_p_blocked']),
    );
    registry.templates.set('fixture_vs_mtpl', {
      id: 'fixture_vs_mtpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['M']],
      palette: { M: { furniture: 'fixture_vs_mill' } },
    });
    registry.layouts.set('site_vs_ok', {
      ...simpleLayout('site_vs_ok', 'fixture_vs_asm_ok'),
      bounds: { x0: 0, z0: 0, x1: 10, z1: 8 },
      buildings: [
        { template: 'fixture_vs_asm_ok', position: [1, 0, 1], rotation: 0, wired: false },
        { template: 'fixture_vs_mtpl', position: [6, 0, 1], rotation: 0, wired: false },
      ],
    });
    registry.layouts.set('site_vs_fail', {
      ...simpleLayout('site_vs_fail', 'fixture_vs_asm_fail'),
      bounds: { x0: 0, z0: 0, x1: 10, z1: 8 },
      buildings: [
        { template: 'fixture_vs_asm_fail', position: [1, 0, 1], rotation: 0, wired: false },
        { template: 'fixture_vs_mtpl', position: [6, 0, 1], rotation: 0, wired: false },
      ],
    });
    const scope = new Set(['fixture_vs_job']);
    const okRes = checkStartReachability(
      registry,
      minimalStart('vs_ok', 'site_vs_ok', {
        recipes: [...scope],
        kit: pileKit([
          { id: 't', item: 'fixture_vs_pry', count: 1 },
          { id: 'c', item: 'power_cable', count: 1 },
        ]),
      }),
      { sites: new Set(['site_vs_ok']), recipes: scope },
    );
    expect(okRes.unproven).toEqual([]);
    expect(okRes.executableRecipes.has('fixture_vs_job')).toBe(true);

    const failRes = checkStartReachability(
      registry,
      minimalStart('vs_fail', 'site_vs_fail', {
        recipes: [...scope],
        kit: pileKit([
          { id: 't', item: 'fixture_vs_pry', count: 1 },
          { id: 'c', item: 'power_cable', count: 1 },
        ]),
      }),
      { sites: new Set(['site_vs_fail']), recipes: scope },
    );
    expect(failRes.executableRecipes.has('fixture_vs_job')).toBe(false);
  });

  it('accounts for inter-phase solar recharge across consecutive dark stretches', () => {
    const registry = fresh();
    registry.dayCycle = undefined;
    putItem(registry, materialItem('fixture_sat_part'));
    putItem(registry, materialItem('fixture_sat_out'));
    // Four equal 6h phases: 0 / 100 / 0 / 1000 W, 100W load, 650 Wh ideal storage.
    // One panel cannot recharge during the 100W phase to bridge the second dark phase; two can.
    putPowerDevice(registry, {
      id: 'fixture_sat_solar_dev',
      kind: 'solar',
      priority: 0,
      outputWatts: { night: 0, dawn: 100, day: 0, dusk: 1000 },
    });
    putPowerDevice(registry, {
      id: 'fixture_sat_bat_dev',
      kind: 'battery',
      priority: 0,
      capacityWh: 650,
      chargeEfficiency: 1,
      dischargeEfficiency: 1,
    });
    putPowerDevice(registry, { id: 'fixture_sat_mill_dev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sat_panel',
      power: { device: 'fixture_sat_solar_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sat_bat',
      power: { device: 'fixture_sat_bat_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sat_mill',
      workstation: { id: 'fixture_sat_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_sat_mill_dev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_sat_build_panel', 'fixture_sat_out', {
        result: { entity: 'fixture_sat_panel', count: 1 },
        placementReviewOrder: 'spot-first',
        components: [[{ item: 'fixture_sat_part', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_sat_job', 'fixture_sat_out', {
        timeGameMinutes: gameMinutes(4320),
        workstation: 'fixture_sat_ws',
      }),
    );
    registry.templates.set('fixture_sat_tpl', {
      id: 'fixture_sat_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['BM']],
      palette: {
        B: { furniture: 'fixture_sat_bat', stored: 1 },
        M: { furniture: 'fixture_sat_mill' },
      },
    });
    registry.layouts.set('site_sat', simpleLayout('site_sat', 'fixture_sat_tpl'));
    const scope = new Set(['fixture_sat_build_panel', 'fixture_sat_job']);
    const onePanel = checkStartReachability(
      registry,
      minimalStart('sat_1', 'site_sat', {
        recipes: [...scope],
        kit: pileKit([{ id: 'p', item: 'fixture_sat_part', count: 1 }]),
      }),
      { sites: new Set(['site_sat']), recipes: scope },
    );
    expect(onePanel.executableRecipes.has('fixture_sat_job')).toBe(false);

    const twoPanels = checkStartReachability(
      registry,
      minimalStart('sat_2', 'site_sat', {
        recipes: [...scope],
        kit: pileKit([{ id: 'p', item: 'fixture_sat_part', count: 2 }]),
      }),
      { sites: new Set(['site_sat']), recipes: scope },
    );
    expect(twoPanels.unproven).toEqual([]);
    expect(twoPanels.executableRecipes.has('fixture_sat_job')).toBe(true);
  });

  it('supports multi-day battery precharging under a weak inexhaustible producer', () => {
    const registry = fresh();
    registry.dayCycle = undefined;
    putItem(registry, materialItem('fixture_pre_part'));
    putItem(registry, materialItem('fixture_pre_out'));
    // 50W inexhaustible source + 100W consumer needing 72h (7200Wh) + craftable 2400Wh ideal batteries.
    // 1 battery supplies 50*72 + 2400 = 6000Wh (< 7200Wh); 2 precharged batteries supply 8400Wh (>= 7200Wh).
    putPowerDevice(registry, { id: 'fixture_pre_src_dev', kind: 'inexhaustible', priority: 0, outputWatts: 50 });
    putPowerDevice(registry, {
      id: 'fixture_pre_bat_dev',
      kind: 'battery',
      priority: 0,
      capacityWh: 2400,
      chargeEfficiency: 1,
      dischargeEfficiency: 1,
    });
    putPowerDevice(registry, { id: 'fixture_pre_mill_dev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pre_src',
      power: { device: 'fixture_pre_src_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pre_bat',
      power: { device: 'fixture_pre_bat_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pre_mill',
      workstation: { id: 'fixture_pre_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_pre_mill_dev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_pre_build_bat', 'fixture_pre_out', {
        result: { entity: 'fixture_pre_bat', count: 1 },
        placementReviewOrder: 'spot-first',
        components: [[{ item: 'fixture_pre_part', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_pre_job72', 'fixture_pre_out', {
        timeGameMinutes: gameMinutes(4320),
        workstation: 'fixture_pre_ws',
      }),
    );
    registry.templates.set('fixture_pre_tpl', {
      id: 'fixture_pre_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['SM']],
      palette: {
        S: { furniture: 'fixture_pre_src' },
        M: { furniture: 'fixture_pre_mill' },
      },
    });
    registry.layouts.set('site_pre', simpleLayout('site_pre', 'fixture_pre_tpl'));
    const scope = new Set(['fixture_pre_build_bat', 'fixture_pre_job72']);
    const oneBat = checkStartReachability(
      registry,
      minimalStart('pre_1', 'site_pre', {
        recipes: [...scope],
        kit: pileKit([{ id: 'p', item: 'fixture_pre_part', count: 1 }]),
      }),
      { sites: new Set(['site_pre']), recipes: scope },
    );
    expect(oneBat.executableRecipes.has('fixture_pre_job72')).toBe(false);

    const twoBats = checkStartReachability(
      registry,
      minimalStart('pre_2', 'site_pre', {
        recipes: [...scope],
        kit: pileKit([{ id: 'p', item: 'fixture_pre_part', count: 2 }]),
      }),
      { sites: new Set(['site_pre']), recipes: scope },
    );
    expect(twoBats.unproven).toEqual([]);
    expect(twoBats.executableRecipes.has('fixture_pre_job72')).toBe(true);
  });

  it('does not let an incompatible conditional infinite provider suppress socket copy-cap truncation', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_cc_small_part'));
    putItem(registry, materialItem('fixture_cc_sole_mat'));
    putItem(registry, materialItem('fixture_cc_out'));
    putPowerDevice(registry, { id: 'fixture_cc_10w_dev', kind: 'inexhaustible', priority: 0, outputWatts: 10 });
    putPowerDevice(registry, { id: 'fixture_cc_180w_dev', kind: 'inexhaustible', priority: 0, outputWatts: 180 });
    putPowerDevice(registry, { id: 'fixture_cc_mill_dev', kind: 'consumer', priority: 1, demandWatts: 180 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cc_gen10',
      power: { device: 'fixture_cc_10w_dev', fuelLitres: 0, enabled: true, sockets: TWO_SOCKETS },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cc_gen180',
      power: { device: 'fixture_cc_180w_dev', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cc_mill',
      workstation: { id: 'fixture_cc_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_cc_mill_dev', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_cc_build_small', 'fixture_cc_out', {
        result: { entity: 'fixture_cc_gen10', count: 1 },
        placementReviewOrder: 'spot-first',
        components: [[{ item: 'fixture_cc_small_part', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cc_build_big', 'fixture_cc_out', {
        result: { entity: 'fixture_cc_gen180', count: 1 },
        placementReviewOrder: 'spot-first',
        components: [[{ item: 'fixture_cc_sole_mat', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cc_job', 'fixture_cc_out', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_cc_ws',
        components: [[{ item: 'fixture_cc_sole_mat', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_cc_tpl', {
      id: 'fixture_cc_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['M']],
      palette: { M: { furniture: 'fixture_cc_mill' } },
    });
    registry.layouts.set('site_cc', {
      ...simpleLayout('site_cc', 'fixture_cc_tpl'),
      buildings: [{ template: 'fixture_cc_tpl', position: [1, 0, 1], rotation: 0, wired: false }],
    });
    const scope = new Set(['fixture_cc_build_small', 'fixture_cc_build_big', 'fixture_cc_job']);

    // Big provider gives conditional infinite cover in isolation but steals fixture_cc_sole_mat;
    // compatible 18 x 10W path exceeds copy cap -> must report unproven-power-subset.
    const capped = checkStartReachability(
      registry,
      minimalStart('cc_cap', 'site_cc', {
        recipes: [...scope],
        kit: pileKit([
          { id: 's', item: 'fixture_cc_small_part', count: 18 },
          { id: 'c', item: 'power_cable', count: 18 },
          { id: 'm', item: 'fixture_cc_sole_mat', count: 1 },
        ]),
      }),
      { sites: new Set(['site_cc']), recipes: scope },
    );
    expect(capped.unproven.some((d) => d.code === 'unproven-power-subset')).toBe(true);

    // Negative control: fewer copies than needed (exceeding `packages/engine/src/core/reachabilityPower.ts`,
    // `MAX_CRAFTED_COPIES_PER_TYPE` is infeasible) -> cleanly rejected without unproven.
    const infeasibleCap = checkStartReachability(
      registry,
      minimalStart('cc_16', 'site_cc', {
        recipes: [...scope],
        kit: pileKit([
          { id: 's', item: 'fixture_cc_small_part', count: 16 },
          { id: 'c', item: 'power_cable', count: 18 },
          { id: 'm', item: 'fixture_cc_sole_mat', count: 1 },
        ]),
      }),
      { sites: new Set(['site_cc']), recipes: scope },
    );
    expect(infeasibleCap.unproven).toEqual([]);
    expect(infeasibleCap.executableRecipes.has('fixture_cc_job')).toBe(false);

    // Positive control: 2 sole_mat lets big provider and job coexist cleanly.
    const twoMats = checkStartReachability(
      registry,
      minimalStart('cc_ok', 'site_cc', {
        recipes: [...scope],
        kit: pileKit([
          { id: 's', item: 'fixture_cc_small_part', count: 16 },
          { id: 'c', item: 'power_cable', count: 1 },
          { id: 'm', item: 'fixture_cc_sole_mat', count: 2 },
        ]),
      }),
      { sites: new Set(['site_cc']), recipes: scope },
    );
    expect(twoMats.unproven).toEqual([]);
    expect(twoMats.executableRecipes.has('fixture_cc_job')).toBe(true);
  });

  it('invalidates power closure when a newly powered recipe supplies non-rechargeable tool consumables', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_fc_raw'));
    putItem(registry, materialItem('fixture_fc_part'));
    putItem(registry, materialItem('fixture_fc_mid'));
    putItem(registry, materialItem('fixture_fc_out'));
    putItem(
      registry,
      materialItem('fixture_fc_cell', {
        consumable: { capacity: 100 },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_fc_torch', {
        category: 'tool',
        tool: { qualities: { fixturefcw: 1 } },
        consumableSlot: {
          accepts: ['fixture_fc_cell'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(600),
        },
      }),
    );
    putPowerDevice(registry, { id: 'fixture_fc_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_fc_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_fc_bp', {
      id: 'fixture_fc_bp',
      failure: { among: ['coil'] },
      slots: [
        {
          id: 'coil',
          name: 'coil',
          accepts: ['fixture_fc_part'],
          initial: { item: 'fixture_fc_part', condition: [0.5, 1] },
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_fc_gen',
      takeApart: { parts: 'fixture_fc_bp' },
      power: {
        device: 'fixture_fc_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'coil', parts: ['fixture_fc_part'], critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_fc_lathe',
      workstation: { id: 'fixture_fc_ws_lathe', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_fc_mdev', fuelLitres: 0, enabled: false },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_fc_mill',
      workstation: { id: 'fixture_fc_ws_mill', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_fc_mdev', fuelLitres: 0, enabled: false },
    });
    // 1 initial cell makes 1 service part (repairing lathe's gen). Lathe then produces additional cells
    // so a 2nd service part can repair mill's gen (which also needs lathe's mid output).
    putRecipe(
      registry,
      plainRecipe('fixture_fc_make_part', 'fixture_fc_part', {
        timeGameMinutes: gameMinutes(10),
        qualities: { fixturefcw: 1 },
        components: [[{ item: 'fixture_fc_raw', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_fc_make_cell', 'fixture_fc_cell', {
        timeGameMinutes: gameMinutes(5),
        workstation: 'fixture_fc_ws_lathe',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_fc_make_mid', 'fixture_fc_mid', {
        timeGameMinutes: gameMinutes(5),
        workstation: 'fixture_fc_ws_lathe',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_fc_final', 'fixture_fc_out', {
        timeGameMinutes: gameMinutes(5),
        workstation: 'fixture_fc_ws_mill',
        components: [[{ item: 'fixture_fc_mid', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_fc_t1', {
      id: 'fixture_fc_t1',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GL']],
      palette: { G: { furniture: 'fixture_fc_gen' }, L: { furniture: 'fixture_fc_lathe' } },
    });
    registry.templates.set('fixture_fc_t2', {
      id: 'fixture_fc_t2',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_fc_gen' }, M: { furniture: 'fixture_fc_mill' } },
    });
    registry.layouts.set('site_fc', {
      ...simpleLayout('site_fc', 'fixture_fc_t1'),
      buildings: [
        { template: 'fixture_fc_t1', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_fc_t2', position: [4, 0, 1], rotation: 0 },
      ],
    });
    const baseKit = pileKit([
      { id: 't', item: 'fixture_fc_torch', count: 1 },
      { id: 'c', item: 'fixture_fc_cell', count: 1 },
      { id: 'r', item: 'fixture_fc_raw', count: 2 },
    ]);
    const fullScope = new Set([
      'fixture_fc_make_part',
      'fixture_fc_make_cell',
      'fixture_fc_make_mid',
      'fixture_fc_final',
    ]);
    const withCellRoute = checkStartReachability(
      registry,
      minimalStart('fc_ok', 'site_fc', { recipes: [...fullScope], kit: baseKit }),
      { sites: new Set(['site_fc']), recipes: fullScope },
    );
    expect(withCellRoute.unproven).toEqual([]);
    expect(withCellRoute.executableRecipes.has('fixture_fc_final')).toBe(true);

    const noCellScope = new Set(['fixture_fc_make_part', 'fixture_fc_make_mid', 'fixture_fc_final']);
    const withoutCellRoute = checkStartReachability(
      registry,
      minimalStart('fc_no', 'site_fc', { recipes: [...noCellScope], kit: baseKit }),
      { sites: new Set(['site_fc']), recipes: noCellScope },
    );
    expect(withoutCellRoute.executableRecipes.has('fixture_fc_final')).toBe(false);
  });

  it('prevents a later quality-machine service repair from consuming an earlier quality tool regardless of quality order', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_qs_out'));
    putItem(
      registry,
      materialItem('fixture_qs_wrench', {
        category: 'tool',
        tool: { qualities: { fixtureqshand: 1 } },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_qs_cell', {
        consumable: { capacity: 100 },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_qs_driver', {
        category: 'tool',
        tool: { qualities: { fixtureqshand: 1 } },
        consumableSlot: {
          accepts: ['fixture_qs_cell'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(100),
        },
      }),
    );
    putPowerDevice(registry, { id: 'fixture_qs_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_qs_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_qs_bp', {
      id: 'fixture_qs_bp',
      failure: { among: ['coil'] },
      slots: [
        {
          id: 'coil',
          name: 'coil',
          accepts: ['fixture_qs_wrench'],
          initial: { item: 'fixture_qs_wrench', condition: [0.5, 1] },
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_qs_gen',
      takeApart: { parts: 'fixture_qs_bp' },
      power: {
        device: 'fixture_qs_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'coil', parts: ['fixture_qs_wrench'], critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_qs_qbench',
      workstation: { id: 'fixture_qs_qws', qualities: { fixtureqsmach: 1 }, workFactorBonus: 0 },
      power: { device: 'fixture_qs_mdev', fuelLitres: 0, enabled: false },
    });
    setProgression(registry, { practicePerLevel: 10, attributes: undefined });
    putRecipe(
      registry,
      plainRecipe('fixture_qs_hand_first', 'fixture_qs_out', {
        timeGameMinutes: gameMinutes(10),
        qualities: { fixtureqshand: 1, fixtureqsmach: 1 },
        skills: { crafting: 0 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_qs_mach_first', 'fixture_qs_out', {
        timeGameMinutes: gameMinutes(10),
        qualities: { fixtureqsmach: 1, fixtureqshand: 1 },
        skills: { crafting: 0 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_qs_unlocked', 'fixture_qs_out', {
        skillUnlock: { skill: 'crafting', level: 1 },
      }),
    );
    registry.templates.set('fixture_qs_tpl', {
      id: 'fixture_qs_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GQ']],
      palette: { G: { furniture: 'fixture_qs_gen' }, Q: { furniture: 'fixture_qs_qbench' } },
    });
    registry.layouts.set('site_qs', simpleLayout('site_qs', 'fixture_qs_tpl'));

    for (const trainId of ['fixture_qs_hand_first', 'fixture_qs_mach_first'] as const) {
      const scope = new Set([trainId, 'fixture_qs_unlocked']);
      // 1 wrench only: servicing gen consumes the sole wrench -> both constructive admission and skill training fail.
      const oneWrench = checkStartReachability(
        registry,
        minimalStart(`qs_1_${trainId}`, 'site_qs', {
          recipes: [trainId],
          kit: pileKit([{ id: 'w', item: 'fixture_qs_wrench', count: 1 }]),
        }),
        { sites: new Set(['site_qs']), recipes: scope },
      );
      expect(oneWrench.executableRecipes.has(trainId)).toBe(false);
      expect(oneWrench.executableRecipes.has('fixture_qs_unlocked')).toBe(false);

      // 2 wrenches: 1 repairs gen, 1 survives for fixtureqshand -> both pass regardless of quality order.
      const twoWrenches = checkStartReachability(
        registry,
        minimalStart(`qs_2_${trainId}`, 'site_qs', {
          recipes: [trainId],
          kit: pileKit([{ id: 'w', item: 'fixture_qs_wrench', count: 2 }]),
        }),
        { sites: new Set(['site_qs']), recipes: scope },
      );
      expect(twoWrenches.unproven).toEqual([]);
      expect(twoWrenches.executableRecipes.has(trainId)).toBe(true);
      expect(twoWrenches.executableRecipes.has('fixture_qs_unlocked')).toBe(true);

      // 1 wrench + fuelled driver + cell: wrench repairs gen, driver supplies fixtureqshand -> both orders pass.
      const withAlt = checkStartReachability(
        registry,
        minimalStart(`qs_alt_${trainId}`, 'site_qs', {
          recipes: [trainId],
          kit: pileKit([
            { id: 'w', item: 'fixture_qs_wrench', count: 1 },
            { id: 'd', item: 'fixture_qs_driver', count: 1 },
            { id: 'c', item: 'fixture_qs_cell', count: 1 },
          ]),
        }),
        { sites: new Set(['site_qs']), recipes: scope },
      );
      expect(withAlt.unproven).toEqual([]);
      expect(withAlt.executableRecipes.has(trainId)).toBe(true);
      expect(withAlt.executableRecipes.has('fixture_qs_unlocked')).toBe(true);
    }
  });

  it('allows a ready conditional zero-resource quality machine to supply constructive service qualities', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_cs_coil'));
    putItem(registry, materialItem('fixture_cs_fuse'));
    putItem(registry, materialItem('fixture_cs_out'));
    putPowerDevice(registry, { id: 'fixture_cs_inf_dev', kind: 'inexhaustible', priority: 0, outputWatts: 500 });
    putPowerDevice(registry, { id: 'fixture_cs_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    // Intact parts-only inexhaustible generator powering svc_bench (conditional zero-resource, not unconditional).
    registry.partBlueprints.set('fixture_cs_intact_bp', {
      id: 'fixture_cs_intact_bp',
      slots: [
        {
          id: 'coil',
          name: 'coil',
          accepts: ['fixture_cs_coil'],
          initial: { item: 'fixture_cs_coil', condition: [1, 1] },
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    // Broken generator requiring service quality fixturesvcal (provided ONLY by svc_bench) + fixture_cs_fuse.
    registry.partBlueprints.set('fixture_cs_broken_bp', {
      id: 'fixture_cs_broken_bp',
      failure: { among: ['fuse'] },
      slots: [
        {
          id: 'fuse',
          name: 'fuse',
          accepts: ['fixture_cs_fuse'],
          initial: { item: 'fixture_cs_fuse', condition: [0.5, 1] },
          service: { timeGameMinutes: gameMinutes(1), qualities: { fixturesvcal: 1 }, skills: {} },
        },
      ],
    });
    // Variant broken generator requiring fixture_cs_coil itself (stripping intact gen disables svc_bench).
    registry.partBlueprints.set('fixture_cs_cannibal_bp', {
      id: 'fixture_cs_cannibal_bp',
      failure: { among: ['coil'] },
      slots: [
        {
          id: 'coil',
          name: 'coil',
          accepts: ['fixture_cs_coil'],
          initial: { item: 'fixture_cs_coil', condition: [0.5, 1] },
          service: { timeGameMinutes: gameMinutes(1), qualities: { fixturesvcal: 1 }, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cs_intact_gen',
      takeApart: { parts: 'fixture_cs_intact_bp' },
      power: {
        device: 'fixture_cs_inf_dev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'coil', parts: ['fixture_cs_coil'] }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cs_svc_bench',
      workstation: { id: 'fixture_cs_svc_ws', qualities: { fixturesvcal: 1 }, workFactorBonus: 0 },
      power: { device: 'fixture_cs_mdev', fuelLitres: 0, enabled: false },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cs_broken_gen',
      takeApart: { parts: 'fixture_cs_broken_bp' },
      power: {
        device: 'fixture_cs_inf_dev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'fuse', parts: ['fixture_cs_fuse'], critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cs_cannibal_gen',
      takeApart: { parts: 'fixture_cs_cannibal_bp' },
      power: {
        device: 'fixture_cs_inf_dev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'coil', parts: ['fixture_cs_coil'], critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cs_mill',
      workstation: { id: 'fixture_cs_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_cs_mdev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_cs_job', 'fixture_cs_out', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_cs_ws',
      }),
    );
    registry.templates.set('fixture_cs_svc_tpl', {
      id: 'fixture_cs_svc_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GS']],
      palette: { G: { furniture: 'fixture_cs_intact_gen' }, S: { furniture: 'fixture_cs_svc_bench' } },
    });
    registry.templates.set('fixture_cs_ok_tpl', {
      id: 'fixture_cs_ok_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['BM']],
      palette: { B: { furniture: 'fixture_cs_broken_gen' }, M: { furniture: 'fixture_cs_mill' } },
    });
    registry.templates.set('fixture_cs_can_tpl', {
      id: 'fixture_cs_can_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['BM']],
      palette: { B: { furniture: 'fixture_cs_cannibal_gen' }, M: { furniture: 'fixture_cs_mill' } },
    });
    registry.layouts.set('site_cs_ok', {
      ...simpleLayout('site_cs_ok', 'fixture_cs_svc_tpl'),
      buildings: [
        { template: 'fixture_cs_svc_tpl', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_cs_ok_tpl', position: [4, 0, 1], rotation: 0 },
      ],
    });
    registry.layouts.set('site_cs_can', {
      ...simpleLayout('site_cs_can', 'fixture_cs_svc_tpl'),
      buildings: [
        { template: 'fixture_cs_svc_tpl', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_cs_can_tpl', position: [4, 0, 1], rotation: 0 },
      ],
    });
    const scope = new Set(['fixture_cs_job']);
    const okRes = checkStartReachability(
      registry,
      minimalStart('cs_ok', 'site_cs_ok', {
        recipes: [...scope],
        kit: pileKit([{ id: 'f', item: 'fixture_cs_fuse', count: 1 }]),
      }),
      { sites: new Set(['site_cs_ok']), recipes: scope },
    );
    expect(okRes.unproven).toEqual([]);
    expect(okRes.executableRecipes.has('fixture_cs_job')).toBe(true);

    // Negative control: cannibalizing intact_gen's sole coil disables svc_bench so fixturesvcal is lost.
    const cannibalRes = checkStartReachability(
      registry,
      minimalStart('cs_can', 'site_cs_can', { recipes: [...scope] }),
      { sites: new Set(['site_cs_can']), recipes: scope },
    );
    expect(cannibalRes.executableRecipes.has('fixture_cs_job')).toBe(false);
  });

  it('discovers a constructible faster workstation through contested deficit search when a slow station is already active', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_fs_chassis'));
    putItem(registry, materialItem('fixture_fs_part'));
    putItem(registry, materialItem('fixture_fs_out'));
    putPowerDevice(registry, {
      id: 'fixture_fs_gdev',
      kind: 'generator',
      priority: 0,
      outputWatts: 200,
      burnLitresPerGameHour: 1,
    });
    putPowerDevice(registry, { id: 'fixture_fs_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_fs_slow',
      workstation: { id: 'fixture_fs_ws', qualities: {}, workFactorBonus: 0 },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_fs_fast',
      workstation: { id: 'fixture_fs_ws', qualities: {}, workFactorBonus: 0.5 },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_fs_gen12',
      power: { device: 'fixture_fs_gdev', fuelLitres: 0.2, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_fs_gen8',
      power: { device: 'fixture_fs_gdev', fuelLitres: 0.13, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_fs_qbench',
      workstation: { id: 'fixture_fs_qws', qualities: { fixturefsq: 1 }, workFactorBonus: 0 },
      power: { device: 'fixture_fs_mdev', fuelLitres: 0, enabled: false },
    });
    // Contested construction of fast station: distractor also consumes chassis inside job's cone
    // (producing fixture_fs_part), so normalizeState cannot eagerly build fixture_fs_fast.
    putRecipe(
      registry,
      plainRecipe('fixture_fs_build_fast', 'fixture_fs_out', {
        result: { entity: 'fixture_fs_fast', count: 1 },
        placementReviewOrder: 'spot-first',
        components: [[{ item: 'fixture_fs_chassis', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_fs_distractor', 'fixture_fs_part', {
        components: [[{ item: 'fixture_fs_chassis', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_fs_job', 'fixture_fs_out', {
        timeGameMinutes: gameMinutes(20),
        workstation: 'fixture_fs_ws',
        qualities: { fixturefsq: 1 },
        components: [[{ item: 'fixture_fs_part', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_fs_slow_tpl', {
      id: 'fixture_fs_slow_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['S']],
      palette: { S: { furniture: 'fixture_fs_slow' } },
    });
    registry.templates.set('fixture_fs_q12_tpl', {
      id: 'fixture_fs_q12_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GQ']],
      palette: { G: { furniture: 'fixture_fs_gen12' }, Q: { furniture: 'fixture_fs_qbench' } },
    });
    registry.templates.set('fixture_fs_q8_tpl', {
      id: 'fixture_fs_q8_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GQ']],
      palette: { G: { furniture: 'fixture_fs_gen8' }, Q: { furniture: 'fixture_fs_qbench' } },
    });
    registry.layouts.set('site_fs_ok', {
      ...simpleLayout('site_fs_ok', 'fixture_fs_slow_tpl'),
      buildings: [
        { template: 'fixture_fs_slow_tpl', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_fs_q12_tpl', position: [4, 0, 1], rotation: 0 },
      ],
    });
    registry.layouts.set('site_fs_short', {
      ...simpleLayout('site_fs_short', 'fixture_fs_slow_tpl'),
      buildings: [
        { template: 'fixture_fs_slow_tpl', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_fs_q8_tpl', position: [4, 0, 1], rotation: 0 },
      ],
    });
    const scope = new Set(['fixture_fs_build_fast', 'fixture_fs_distractor', 'fixture_fs_job']);

    const withFast = checkStartReachability(
      registry,
      minimalStart('fs_ok', 'site_fs_ok', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'c', item: 'fixture_fs_chassis', count: 1 },
          { id: 'p', item: 'fixture_fs_part', count: 1 },
        ]),
      }),
      { sites: new Set(['site_fs_ok']), recipes: scope },
    );
    expect(withFast.unproven).toEqual([]);
    expect(withFast.executableRecipes.has('fixture_fs_job')).toBe(true);

    const noChassis = checkStartReachability(
      registry,
      minimalStart('fs_no_mat', 'site_fs_ok', {
        recipes: [...scope],
        kit: pileKit([{ id: 'p', item: 'fixture_fs_part', count: 1 }]),
      }),
      { sites: new Set(['site_fs_ok']), recipes: scope },
    );
    expect(noChassis.executableRecipes.has('fixture_fs_job')).toBe(false);

    const shortPower = checkStartReachability(
      registry,
      minimalStart('fs_short', 'site_fs_short', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'c', item: 'fixture_fs_chassis', count: 1 },
          { id: 'p', item: 'fixture_fs_part', count: 1 },
        ]),
      }),
      { sites: new Set(['site_fs_short']), recipes: scope },
    );
    expect(shortPower.executableRecipes.has('fixture_fs_job')).toBe(false);
  });

  it('rejects infeasible coupled surviving-furniture slot and service-part bundles cleanly', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_cd_core'));
    putItem(registry, materialItem('fixture_cd_ore'));
    putItem(registry, materialItem('fixture_cd_out'));
    putPowerDevice(registry, { id: 'fixture_cd_inf_dev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_cd_mdev', kind: 'consumer', priority: 1, demandWatts: 500 });
    registry.partBlueprints.set('fixture_cd_intact_bp', {
      id: 'fixture_cd_intact_bp',
      slots: [
        {
          id: 'core',
          name: 'core',
          accepts: ['fixture_cd_core'],
          initial: { item: 'fixture_cd_core', condition: [1, 1] },
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    registry.partBlueprints.set('fixture_cd_broken_bp', {
      id: 'fixture_cd_broken_bp',
      slots: ['core_a', 'core_b'].map((slotId) => ({
        id: slotId,
        name: slotId,
        accepts: ['fixture_cd_core'],
        service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
      })),
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cd_intact',
      takeApart: { parts: 'fixture_cd_intact_bp' },
      power: {
        device: 'fixture_cd_inf_dev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'core', parts: ['fixture_cd_core'] }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cd_broken',
      takeApart: { parts: 'fixture_cd_broken_bp' },
      power: {
        device: 'fixture_cd_inf_dev',
        fuelLitres: 0,
        enabled: true,
        requires: [
          { slot: 'core_a', parts: ['fixture_cd_core'], critical: true },
          { slot: 'core_b', parts: ['fixture_cd_core'], critical: true },
        ],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cd_mill',
      workstation: { id: 'fixture_cd_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_cd_mdev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_cd_make_core', 'fixture_cd_core', {
        components: [[{ item: 'fixture_cd_ore', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cd_job', 'fixture_cd_out', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_cd_ws',
      }),
    );
    // 500W mill needs all 3 x 200W generators (2 intact + 1 broken requiring 2 cores).
    // Stripping either intact generator destroys its power, so only 1 crafted core from 1 ore fails cleanly.
    registry.templates.set('fixture_cd_tpl', {
      id: 'fixture_cd_tpl',
      lootContext: fixtureLootContext(),
      size: [4, 1, 1],
      layers: [['IIBM']],
      palette: {
        I: { furniture: 'fixture_cd_intact' },
        B: { furniture: 'fixture_cd_broken' },
        M: { furniture: 'fixture_cd_mill' },
      },
    });
    registry.layouts.set('site_cd', simpleLayout('site_cd', 'fixture_cd_tpl'));
    const scope = new Set(['fixture_cd_make_core', 'fixture_cd_job']);

    const oneOre = checkStartReachability(
      registry,
      minimalStart('cd_1', 'site_cd', {
        recipes: [...scope],
        kit: pileKit([{ id: 'o', item: 'fixture_cd_ore', count: 1 }]),
      }),
      { sites: new Set(['site_cd']), recipes: scope },
    );
    expect(oneOre.unproven).toEqual([]);
    expect(oneOre.executableRecipes.has('fixture_cd_job')).toBe(false);

    const twoOre = checkStartReachability(
      registry,
      minimalStart('cd_2', 'site_cd', {
        recipes: [...scope],
        kit: pileKit([{ id: 'o', item: 'fixture_cd_ore', count: 2 }]),
      }),
      { sites: new Set(['site_cd']), recipes: scope },
    );
    expect(twoOre.unproven).toEqual([]);
    expect(twoOre.executableRecipes.has('fixture_cd_job')).toBe(true);
  });

  it('keeps mutually exclusive template-parked vehicles separate across placement alternatives', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    const { car, wheelItem, bareFit, vehBase, mountId } = fixtureLightVehicleKit(registry);
    const addCarVariant = (tag: string, partId: string) => {
      registry.items.set(partId, {
        ...wheelItem,
        id: partId,
        vehicle: { ...vehBase, mount: mountId, capabilities: ['light'], group: undefined },
      });
      const bpId = `fixture_vp_bp_${tag}`;
      putVehicleBlueprint(registry, {
        ...car,
        id: bpId,
        fittings: [
          {
            ...bareFit,
            id: `fit_${tag}`,
            part: partId,
            supportedBy: [],
            service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixturevpq: 1 } },
          },
        ],
      });
      const tplId = `fixture_vp_tpl_${tag}`;
      putParkedVehicleTemplate(registry, tplId, { blueprint: bpId, facing: 'n' });
      return tplId;
    };
    const tplA = addCarVariant('a', 'fixture_vp_part_a');
    const tplB = addCarVariant('b', 'fixture_vp_part_b');
    expect(vehicleContentIssues(registry)).toEqual([]);
    putItem(
      registry,
      materialItem('fixture_vp_tool', {
        category: 'tool',
        tool: { qualities: { fixturevpq: 1 } },
      }),
    );
    putItem(registry, materialItem('fixture_vp_out_a'));
    putItem(registry, materialItem('fixture_vp_out_b'));
    putItem(registry, materialItem('fixture_vp_out_both'));
    putRecipe(
      registry,
      plainRecipe('fixture_vp_use_a', 'fixture_vp_out_a', {
        components: [[{ item: 'fixture_vp_part_a', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_vp_use_b', 'fixture_vp_out_b', {
        components: [[{ item: 'fixture_vp_part_b', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_vp_use_both', 'fixture_vp_out_both', {
        components: [[{ item: 'fixture_vp_part_a', count: 1 }], [{ item: 'fixture_vp_part_b', count: 1 }]],
      }),
    );
    registry.mapPools.set('fixture_vp_pool', {
      id: 'fixture_vp_pool',
      choices: [
        { ref: { kind: 'template', id: tplA }, weight: 1 },
        { ref: { kind: 'template', id: tplB }, weight: 1 },
      ],
    });
    const baseComposed = [...baseline.scenarios.values()].find(
      (candidate): candidate is ComposedSiteDef => candidate.kind === 'composedSite',
    )!;
    registry.scenarios.set('site_vp', {
      ...structuredClone(baseComposed),
      id: 'site_vp',
      asks: [{ kind: 'place', id: 'fixture_vp_yard', pool: 'fixture_vp_pool', supplies: [] }],
    });
    const scope = new Set(['fixture_vp_use_a', 'fixture_vp_use_b', 'fixture_vp_use_both']);
    const result = checkStartReachability(
      registry,
      minimalStart('vp_start', 'site_vp', {
        recipes: [...scope],
        kit: pileKit([{ id: 't', item: 'fixture_vp_tool', count: 1 }]),
      }),
      { sites: new Set(['site_vp']), recipes: scope },
    );
    expect(result.unproven).toEqual([]);
    expect(result.executableRecipes.has('fixture_vp_use_a')).toBe(true);
    expect(result.executableRecipes.has('fixture_vp_use_b')).toBe(true);
    expect(result.executableRecipes.has('fixture_vp_use_both')).toBe(false);
  });

  it('preserves replenishing liquid entries across bundle session cache hits', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_rl_kit'));
    putItem(registry, materialItem('fixture_rl_out'));
    putItem(
      registry,
      materialItem('fixture_rl_gas_bottle', {
        vessel: {
          capacityMicrolitres: 500_000,
          accepts: ['gasoline'],
          initialContents: { kind: 'filled', liquid: 'gasoline', volumeMicrolitres: 500_000 },
          pour: { incrementMicrolitres: 50_000, microlitresPerSimSecond: 50_000 },
        },
      }),
    );
    putPowerDevice(registry, { id: 'fixture_rl_aux_dev', kind: 'inexhaustible', priority: 0, outputWatts: 100 });
    putPowerDevice(registry, {
      id: 'fixture_rl_gdev',
      kind: 'generator',
      priority: 0,
      outputWatts: 100,
      burnLitresPerGameHour: 1,
      tank: { liquid: 'gasoline', capacityLitres: 5 },
    });
    putPowerDevice(registry, { id: 'fixture_rl_m1_dev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putPowerDevice(registry, { id: 'fixture_rl_m2_dev', kind: 'consumer', priority: 1, demandWatts: 150 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_rl_aux',
      power: { device: 'fixture_rl_aux_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_rl_gen',
      power: { device: 'fixture_rl_gdev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_rl_m1',
      workstation: { id: 'fixture_rl_ws1', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_rl_m1_dev', fuelLitres: 0, enabled: false },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_rl_m2',
      workstation: { id: 'fixture_rl_ws2', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_rl_m2_dev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_rl_build_aux', 'fixture_rl_out', {
        result: { entity: 'fixture_rl_aux', count: 1 },
        placementReviewOrder: 'spot-first',
        components: [[{ item: 'fixture_rl_kit', count: 1 }]],
      }),
    );
    putRecipe(registry, plainRecipe('fixture_rl_make_gas', 'fixture_rl_gas_bottle'));
    // Building 1 (m1, 100W) needs only crafted fixture_rl_aux with neededLiquids = [], priming bundleSessionCache.
    // Building 2 (m2, 150W + dry gas gen 100W) asks for the same crafted fixture_rl_aux with neededLiquids = ['gasoline'].
    putRecipe(
      registry,
      plainRecipe('fixture_rl_short_job', 'fixture_rl_out', {
        timeGameMinutes: gameMinutes(3),
        workstation: 'fixture_rl_ws1',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_rl_long_job', 'fixture_rl_out', {
        timeGameMinutes: gameMinutes(30),
        workstation: 'fixture_rl_ws2',
      }),
    );
    registry.templates.set('fixture_rl_b1_tpl', {
      id: 'fixture_rl_b1_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['A.']],
      palette: { A: { furniture: 'fixture_rl_m1' } },
    });
    registry.templates.set('fixture_rl_b2_tpl', {
      id: 'fixture_rl_b2_tpl',
      lootContext: fixtureLootContext(),
      size: [3, 1, 1],
      layers: [['GB.']],
      palette: { G: { furniture: 'fixture_rl_gen' }, B: { furniture: 'fixture_rl_m2' } },
    });
    registry.layouts.set('site_rl', {
      ...simpleLayout('site_rl', 'fixture_rl_b1_tpl'),
      buildings: [
        { template: 'fixture_rl_b1_tpl', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_rl_b2_tpl', position: [4, 0, 1], rotation: 0 },
      ],
    });

    const withGasScope = new Set([
      'fixture_rl_build_aux',
      'fixture_rl_make_gas',
      'fixture_rl_short_job',
      'fixture_rl_long_job',
    ]);
    const withGas = checkStartReachability(
      registry,
      minimalStart('rl_yes', 'site_rl', {
        recipes: [...withGasScope],
        kit: pileKit([{ id: 'k', item: 'fixture_rl_kit', count: 1 }]),
      }),
      { sites: new Set(['site_rl']), recipes: withGasScope },
    );
    expect(withGas.unproven).toEqual([]);
    expect(withGas.executableRecipes.has('fixture_rl_short_job')).toBe(true);
    expect(withGas.executableRecipes.has('fixture_rl_long_job')).toBe(true);

    const noGasScope = new Set(['fixture_rl_build_aux', 'fixture_rl_short_job', 'fixture_rl_long_job']);
    const noGas = checkStartReachability(
      registry,
      minimalStart('rl_no', 'site_rl', {
        recipes: [...noGasScope],
        kit: pileKit([{ id: 'k', item: 'fixture_rl_kit', count: 1 }]),
      }),
      { sites: new Set(['site_rl']), recipes: noGasScope },
    );
    expect(noGas.unproven).toEqual([]);
    expect(noGas.executableRecipes.has('fixture_rl_short_job')).toBe(true);
    expect(noGas.executableRecipes.has('fixture_rl_long_job')).toBe(false);
  });

  it('orders pre-bundle liquid production before contested generator construction that consumes the same tool', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_pb_tool', { category: 'tool', tool: { qualities: { fixturepbq: 1 } } }));
    putItem(registry, materialItem('fixture_pb_empty_can'));
    putItem(
      registry,
      materialItem('fixture_pb_full_can', {
        vessel: {
          capacityMicrolitres: 500_000,
          accepts: ['gasoline'],
          initialContents: { kind: 'filled', liquid: 'gasoline', volumeMicrolitres: 500_000 },
          pour: { incrementMicrolitres: 50_000, microlitresPerSimSecond: 50_000 },
        },
      }),
    );
    putItem(registry, materialItem('fixture_pb_out'));
    putPowerDevice(registry, {
      id: 'fixture_pb_gdev',
      kind: 'generator',
      priority: 0,
      outputWatts: 200,
      burnLitresPerGameHour: 1,
      tank: { liquid: 'gasoline', capacityLitres: 5 },
    });
    putPowerDevice(registry, { id: 'fixture_pb_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pb_gen',
      power: { device: 'fixture_pb_gdev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pb_mill',
      workstation: { id: 'fixture_pb_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_pb_mdev', fuelLitres: 0, enabled: false },
    });
    // Filling fuel needs fixture_pb_tool as a quality, while building the generator consumes fixture_pb_tool.
    putRecipe(
      registry,
      plainRecipe('fixture_pb_fill', 'fixture_pb_full_can', {
        qualities: { fixturepbq: 1 },
        components: [[{ item: 'fixture_pb_empty_can', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_pb_build_gen', 'fixture_pb_out', {
        result: { entity: 'fixture_pb_gen', count: 1 },
        placementReviewOrder: 'spot-first',
        components: [[{ item: 'fixture_pb_tool', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_pb_job', 'fixture_pb_out', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_pb_ws',
      }),
    );
    registry.templates.set('fixture_pb_tpl', {
      id: 'fixture_pb_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['M.']],
      palette: { M: { furniture: 'fixture_pb_mill' } },
    });
    registry.layouts.set('site_pb', simpleLayout('site_pb', 'fixture_pb_tpl'));
    const scope = new Set(['fixture_pb_fill', 'fixture_pb_build_gen', 'fixture_pb_job']);

    const ordered = checkStartReachability(
      registry,
      minimalStart('pb_ok', 'site_pb', {
        recipes: [...scope],
        kit: pileKit([
          { id: 't', item: 'fixture_pb_tool', count: 1 },
          { id: 'c', item: 'fixture_pb_empty_can', count: 1 },
        ]),
      }),
      { sites: new Set(['site_pb']), recipes: scope },
    );
    expect(ordered.unproven).toEqual([]);
    expect(ordered.executableRecipes.has('fixture_pb_job')).toBe(true);

    const noCan = checkStartReachability(
      registry,
      minimalStart('pb_no_can', 'site_pb', {
        recipes: [...scope],
        kit: pileKit([{ id: 't', item: 'fixture_pb_tool', count: 1 }]),
      }),
      { sites: new Set(['site_pb']), recipes: scope },
    );
    expect(noCan.executableRecipes.has('fixture_pb_job')).toBe(false);
  });

  it('requires a single compatible witness for joint surviving furniture rather than merging incompatible equal-liquid optima', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_sw_part'));
    putItem(registry, materialItem('fixture_sw_out'));
    putPowerDevice(registry, { id: 'fixture_sw_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_sw_mdev', kind: 'consumer', priority: 1, demandWatts: 500 });
    registry.partBlueprints.set('fixture_sw_broken_bp', {
      id: 'fixture_sw_broken_bp',
      slots: [
        {
          id: 'core',
          name: 'core',
          accepts: ['fixture_sw_part'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    const yieldRoute = {
      yield: {
        timeGameMinutes: gameMinutes(1),
        skill: 'crafting' as const,
        qualities: {},
        yields: [{ item: 'fixture_sw_part', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' as const }],
      },
    };
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sw_gen_a',
      takeApart: yieldRoute,
      power: { device: 'fixture_sw_gdev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sw_gen_b',
      takeApart: yieldRoute,
      power: { device: 'fixture_sw_gdev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sw_gen_c',
      takeApart: { parts: 'fixture_sw_broken_bp' },
      power: {
        device: 'fixture_sw_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'core', parts: ['fixture_sw_part'], critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sw_mill',
      workstation: { id: 'fixture_sw_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_sw_mdev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_sw_job', 'fixture_sw_out', {
        timeGameMinutes: gameMinutes(5),
        workstation: 'fixture_sw_ws',
      }),
    );
    // 500W mill needs all three 200W generators (gen_a + gen_b + repaired gen_c = 600W).
    // Stripping gen_a leaves gen_b surviving and stripping gen_b leaves gen_a surviving, but NO single
    // witness leaves both gen_a and gen_b surviving while supplying fixture_sw_part for gen_c.
    registry.templates.set('fixture_sw_tight_tpl', {
      id: 'fixture_sw_tight_tpl',
      lootContext: fixtureLootContext(),
      size: [4, 1, 1],
      layers: [['ABCM']],
      palette: {
        A: { furniture: 'fixture_sw_gen_a' },
        B: { furniture: 'fixture_sw_gen_b' },
        C: { furniture: 'fixture_sw_gen_c' },
        M: { furniture: 'fixture_sw_mill' },
      },
    });
    registry.templates.set('fixture_sw_extra_a_tpl', {
      id: 'fixture_sw_extra_a_tpl',
      lootContext: fixtureLootContext(),
      size: [5, 1, 1],
      layers: [['AABCM']],
      palette: {
        A: { furniture: 'fixture_sw_gen_a' },
        B: { furniture: 'fixture_sw_gen_b' },
        C: { furniture: 'fixture_sw_gen_c' },
        M: { furniture: 'fixture_sw_mill' },
      },
    });
    registry.layouts.set('site_sw_tight', simpleLayout('site_sw_tight', 'fixture_sw_tight_tpl'));
    registry.layouts.set('site_sw_extra_a', simpleLayout('site_sw_extra_a', 'fixture_sw_extra_a_tpl'));
    const scope = new Set(['fixture_sw_job']);

    const tightNoPart = checkStartReachability(
      registry,
      minimalStart('sw_tight_0', 'site_sw_tight', { recipes: [...scope] }),
      { sites: new Set(['site_sw_tight']), recipes: scope },
    );
    expect(tightNoPart.unproven).toEqual([]);
    expect(tightNoPart.executableRecipes.has('fixture_sw_job')).toBe(false);

    const tightLoosePart = checkStartReachability(
      registry,
      minimalStart('sw_tight_1', 'site_sw_tight', {
        recipes: [...scope],
        kit: pileKit([{ id: 'p', item: 'fixture_sw_part', count: 1 }]),
      }),
      { sites: new Set(['site_sw_tight']), recipes: scope },
    );
    expect(tightLoosePart.unproven).toEqual([]);
    expect(tightLoosePart.executableRecipes.has('fixture_sw_job')).toBe(true);

    const extraGenA = checkStartReachability(
      registry,
      minimalStart('sw_extra_a', 'site_sw_extra_a', { recipes: [...scope] }),
      { sites: new Set(['site_sw_extra_a']), recipes: scope },
    );
    expect(extraGenA.unproven).toEqual([]);
    expect(extraGenA.executableRecipes.has('fixture_sw_job')).toBe(true);
  });

  it('allows multiple crafted batteries to store surplus from a strong finite generator for long jobs', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_fb_kit'));
    putItem(registry, materialItem('fixture_fb_out'));
    putPowerDevice(registry, {
      id: 'fixture_fb_gdev',
      kind: 'generator',
      priority: 0,
      outputWatts: 200,
      burnLitresPerGameHour: 1,
    });
    putPowerDevice(registry, {
      id: 'fixture_fb_bdev',
      kind: 'battery',
      priority: 1,
      capacityWh: 2400,
      chargeEfficiency: 1,
      dischargeEfficiency: 1,
    });
    putPowerDevice(registry, { id: 'fixture_fb_mdev', kind: 'consumer', priority: 2, demandWatts: 100 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_fb_gen',
      power: { device: 'fixture_fb_gdev', fuelLitres: 48, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_fb_batt',
      power: { device: 'fixture_fb_bdev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_fb_mill',
      workstation: { id: 'fixture_fb_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_fb_mdev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_fb_build_batt', 'fixture_fb_out', {
        result: { entity: 'fixture_fb_batt', count: 1 },
        placementReviewOrder: 'spot-first',
        components: [[{ item: 'fixture_fb_kit', count: 1 }]],
      }),
    );
    // 48h generator (200W) feeds 100W load + 100W surplus (4800 Wh total):
    // 1 battery (2400 Wh = maxDayWh) yields 72h < 90h; 2 batteries (4800 Wh) yield 96h >= 90h.
    putRecipe(
      registry,
      plainRecipe('fixture_fb_job', 'fixture_fb_out', {
        timeGameMinutes: gameHours(90),
        workstation: 'fixture_fb_ws',
      }),
    );
    registry.templates.set('fixture_fb_tpl', {
      id: 'fixture_fb_tpl',
      lootContext: fixtureLootContext(),
      size: [3, 1, 1],
      layers: [['GM.']],
      palette: { G: { furniture: 'fixture_fb_gen' }, M: { furniture: 'fixture_fb_mill' } },
    });
    registry.layouts.set('site_fb', simpleLayout('site_fb', 'fixture_fb_tpl'));
    const scope = new Set(['fixture_fb_build_batt', 'fixture_fb_job']);

    const oneBatt = checkStartReachability(
      registry,
      minimalStart('fb_1', 'site_fb', {
        recipes: [...scope],
        kit: pileKit([{ id: 'k', item: 'fixture_fb_kit', count: 1 }]),
      }),
      { sites: new Set(['site_fb']), recipes: scope },
    );
    expect(oneBatt.unproven).toEqual([]);
    expect(oneBatt.executableRecipes.has('fixture_fb_job')).toBe(false);

    const twoBatt = checkStartReachability(
      registry,
      minimalStart('fb_2', 'site_fb', {
        recipes: [...scope],
        kit: pileKit([{ id: 'k', item: 'fixture_fb_kit', count: 2 }]),
      }),
      { sites: new Set(['site_fb']), recipes: scope },
    );
    expect(twoBatt.unproven).toEqual([]);
    expect(twoBatt.executableRecipes.has('fixture_fb_job')).toBe(true);
  });

  it('peels a removable upper vehicle blocker to reach a required lower fitting when all tools are already present', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    const { car, wheelItem, bareFit, vehBase, mountId } = fixtureLightVehicleKit(registry);

    registry.items.set('fixture_vpeel_lower', {
      ...wheelItem,
      id: 'fixture_vpeel_lower',
      vehicle: {
        ...vehBase,
        mount: mountId,
        capabilities: ['light'],
        group: undefined,
        sites: { upper: 'Upper slot' },
      },
    });
    registry.items.set('fixture_vpeel_upper', {
      ...wheelItem,
      id: 'fixture_vpeel_upper',
      vehicle: { ...vehBase, mount: mountId, capabilities: ['light'], group: undefined },
    });
    putItem(
      registry,
      materialItem('fixture_vpeel_tool_lower', { category: 'tool', tool: { qualities: { fixturevplower: 1 } } }),
    );
    putItem(
      registry,
      materialItem('fixture_vpeel_tool_upper', { category: 'tool', tool: { qualities: { fixturevpupper: 1 } } }),
    );
    putItem(registry, materialItem('fixture_vpeel_out'));
    putItem(registry, materialItem('fixture_vpeel_train_out'));

    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_vpeel_bp',
      fittings: [
        {
          ...bareFit,
          id: 'lower',
          part: 'fixture_vpeel_lower',
          supportedBy: [],
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixturevplower: 1 } },
        },
        {
          ...bareFit,
          id: 'upper',
          part: 'fixture_vpeel_upper',
          supportedBy: ['lower'],
          site: { provider: 'fixture_vpeel_lower', key: 'upper' },
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixturevpupper: 1 } },
        },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);
    putRecipe(
      registry,
      plainRecipe('fixture_vpeel_train', 'fixture_vpeel_train_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_vpeel_lower', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_vpeel_job0', 'fixture_vpeel_out', {
        components: [[{ item: 'fixture_vpeel_lower', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_vpeel_skill1_free', 'fixture_vpeel_out', {
        skills: { crafting: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_vpeel_job1', 'fixture_vpeel_out', {
        skills: { crafting: 1 },
        components: [[{ item: 'fixture_vpeel_lower', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_vpeel_tpl', {
      id: 'fixture_vpeel_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    putValidLayout(
      registry,
      simpleLayout('site_vpeel', 'fixture_vpeel_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [{ blueprint: 'fixture_vpeel_bp', placementKey: 'v_peel', position: [12, 0.5, 12], facing: 'n' }],
      }),
    );
    putValidLayout(
      registry,
      simpleLayout('site_vpeel_two', 'fixture_vpeel_tpl', {
        bounds: { x0: 0, z0: 0, x1: 32, z1: 24 },
        vehicles: [
          { blueprint: 'fixture_vpeel_bp', placementKey: 'v_peel_1', position: [10, 0.5, 12], facing: 'n' },
          { blueprint: 'fixture_vpeel_bp', placementKey: 'v_peel_2', position: [18, 0.5, 12], facing: 'n' },
        ],
      }),
    );
    const scope = new Set([
      'fixture_vpeel_train',
      'fixture_vpeel_job0',
      'fixture_vpeel_skill1_free',
      'fixture_vpeel_job1',
    ]);

    const bothToolsOneCar = checkStartReachability(
      registry,
      minimalStart('vpeel_both_one', 'site_vpeel', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'tl', item: 'fixture_vpeel_tool_lower', count: 1 },
          { id: 'tu', item: 'fixture_vpeel_tool_upper', count: 1 },
        ]),
      }),
      { sites: new Set(['site_vpeel']), recipes: scope },
    );
    expect(bothToolsOneCar.unproven).toEqual([]);
    expect(bothToolsOneCar.executableRecipes.has('fixture_vpeel_job0')).toBe(true);
    expect(bothToolsOneCar.executableRecipes.has('fixture_vpeel_skill1_free')).toBe(true);
    // Competing residual control: finite training consumes the sole peeled lower part.
    expect(bothToolsOneCar.executableRecipes.has('fixture_vpeel_job1')).toBe(false);

    const bothToolsTwoCars = checkStartReachability(
      registry,
      minimalStart('vpeel_both_two', 'site_vpeel_two', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'tl', item: 'fixture_vpeel_tool_lower', count: 1 },
          { id: 'tu', item: 'fixture_vpeel_tool_upper', count: 1 },
        ]),
      }),
      { sites: new Set(['site_vpeel_two']), recipes: scope },
    );
    expect(bothToolsTwoCars.unproven).toEqual([]);
    expect(bothToolsTwoCars.executableRecipes.has('fixture_vpeel_job1')).toBe(true);

    const onlyLowerTool = checkStartReachability(
      registry,
      minimalStart('vpeel_lower_only', 'site_vpeel_two', {
        recipes: [...scope],
        kit: pileKit([{ id: 'tl', item: 'fixture_vpeel_tool_lower', count: 1 }]),
      }),
      { sites: new Set(['site_vpeel_two']), recipes: scope },
    );
    expect(onlyLowerTool.executableRecipes.has('fixture_vpeel_job0')).toBe(false);
    expect(onlyLowerTool.executableRecipes.has('fixture_vpeel_skill1_free')).toBe(false);
    expect(onlyLowerTool.executableRecipes.has('fixture_vpeel_job1')).toBe(false);
  });

  it('preserves joint wreck draw compatibility across mustTake groups and optional blocker cargo', () => {
    const registry = fresh();
    const { car, wheelItem, bareFit, vehBase, mountId } = fixtureLightVehicleKit(registry);
    const bracketItem = baseline.items.get('cab_over_field_car_jerry_can_bracket')!;
    const jerryCanItem = baseline.items.get('jerry_can')!;

    const makeVehPart = (id: string, group: string | undefined, withMount = true) => {
      registry.items.set(id, {
        ...wheelItem,
        id,
        vehicle: {
          ...vehBase,
          mount: withMount ? mountId : undefined,
          capabilities: ['light'],
          group,
        },
      });
    };
    makeVehPart('fixture_wd_part_a', 'wdgrpa');
    makeVehPart('fixture_wd_part_b', 'wdgrpb');
    makeVehPart('fixture_wd_under', undefined);
    registry.items.set('fixture_wd_blocker', {
      ...structuredClone(bracketItem),
      id: 'fixture_wd_blocker',
      vehicle: { ...structuredClone(bracketItem.vehicle!), mount: undefined, group: 'wdgrpblocker' },
    });
    makeVehPart('fixture_wd_dummy', 'wdgrpdummy', false);
    putItem(registry, materialItem('fixture_wd_kit_item', { model: jerryCanItem.model }));
    putItem(registry, materialItem('fixture_wd_tool', { category: 'tool', tool: { qualities: { fixturewdq: 1 } } }));
    putItem(registry, materialItem('fixture_wd_out'));

    // Subtest A: 2 mustTake groups => 1 wreck can supply A or B individually, never both together.
    registry.vehicleStates.set('fixture_wd_state_must', {
      id: 'fixture_wd_state_must',
      severitySwing: 0,
      groups: { wdgrpa: { gone: 0.5 }, wdgrpb: { gone: 0.5 } },
      mustTake: ['wdgrpa', 'wdgrpb'],
      condition: { mean: 0.8, spread: 0.1 },
      damaged: { share: 0, mean: 0.5, spread: 0.1 },
      fuel: { dry: 1, most: 0 },
      battery: { flat: 1, most: 0 },
      kit: 1,
    });
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_wd_bp_must',
      fittings: [
        {
          ...bareFit,
          id: 'fit_a',
          part: 'fixture_wd_part_a',
          supportedBy: [],
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixturewdq: 1 } },
        },
        {
          ...bareFit,
          id: 'fit_b',
          part: 'fixture_wd_part_b',
          supportedBy: [],
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixturewdq: 1 } },
        },
      ],
    });
    putRecipe(
      registry,
      plainRecipe('fixture_wd_use_a', 'fixture_wd_out', { components: [[{ item: 'fixture_wd_part_a', count: 1 }]] }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_wd_use_b', 'fixture_wd_out', { components: [[{ item: 'fixture_wd_part_b', count: 1 }]] }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_wd_use_ab', 'fixture_wd_out', {
        components: [[{ item: 'fixture_wd_part_a', count: 1 }], [{ item: 'fixture_wd_part_b', count: 1 }]],
      }),
    );

    // Subtest B: non-removable optional blocker holding stowed kit resting on removable `under`.
    // Either blocker is gone (under unblocked, kit lost) or blocker stays (kit present, under blocked).
    registry.vehicleStates.set('fixture_wd_state_blk', {
      id: 'fixture_wd_state_blk',
      severitySwing: 0,
      groups: { wdgrpblocker: { gone: 0.5 }, wdgrpdummy: { gone: 1 } },
      mustTake: ['wdgrpdummy'],
      condition: { mean: 0.8, spread: 0.1 },
      damaged: { share: 0, mean: 0.5, spread: 0.1 },
      fuel: { dry: 1, most: 0 },
      battery: { flat: 1, most: 0 },
      kit: 1,
    });
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_wd_bp_blk',
      fittings: [
        {
          ...bareFit,
          id: 'fit_under',
          part: 'fixture_wd_under',
          supportedBy: [],
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixturewdq: 1 } },
        },
        {
          ...bareFit,
          id: 'fit_blocker',
          part: 'fixture_wd_blocker',
          supportedBy: ['fit_under'],
          stowed: { can: 'fixture_wd_kit_item' },
        },
        {
          ...bareFit,
          id: 'fit_dummy',
          part: 'fixture_wd_dummy',
          supportedBy: [],
        },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);
    putRecipe(
      registry,
      plainRecipe('fixture_wd_use_under', 'fixture_wd_out', {
        components: [[{ item: 'fixture_wd_under', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_wd_use_kit', 'fixture_wd_out', {
        components: [[{ item: 'fixture_wd_kit_item', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_wd_use_both_uk', 'fixture_wd_out', {
        components: [[{ item: 'fixture_wd_under', count: 1 }], [{ item: 'fixture_wd_kit_item', count: 1 }]],
      }),
    );

    registry.templates.set('fixture_wd_box_tpl', {
      id: 'fixture_wd_box_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    const wreckSpec = (bp: string, state: string, key: string, x = 12) => ({
      blueprint: bp,
      state,
      placementKey: key,
      position: [x, 0.5, 12] as [number, number, number],
      facing: 'n' as const,
    });
    putValidLayout(
      registry,
      simpleLayout('site_wd_must_1', 'fixture_wd_box_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [wreckSpec('fixture_wd_bp_must', 'fixture_wd_state_must', 'm1')],
      }),
    );
    putValidLayout(
      registry,
      simpleLayout('site_wd_must_2', 'fixture_wd_box_tpl', {
        bounds: { x0: 0, z0: 0, x1: 32, z1: 24 },
        vehicles: [
          wreckSpec('fixture_wd_bp_must', 'fixture_wd_state_must', 'm1', 10),
          wreckSpec('fixture_wd_bp_must', 'fixture_wd_state_must', 'm2', 18),
        ],
      }),
    );
    putValidLayout(
      registry,
      simpleLayout('site_wd_blk_1', 'fixture_wd_box_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [wreckSpec('fixture_wd_bp_blk', 'fixture_wd_state_blk', 'b1')],
      }),
    );
    putValidLayout(
      registry,
      simpleLayout('site_wd_blk_2', 'fixture_wd_box_tpl', {
        bounds: { x0: 0, z0: 0, x1: 32, z1: 24 },
        vehicles: [
          wreckSpec('fixture_wd_bp_blk', 'fixture_wd_state_blk', 'b1', 10),
          wreckSpec('fixture_wd_bp_blk', 'fixture_wd_state_blk', 'b2', 18),
        ],
      }),
    );

    const mustScope = new Set(['fixture_wd_use_a', 'fixture_wd_use_b', 'fixture_wd_use_ab']);
    const must1 = checkStartReachability(
      registry,
      minimalStart('wd_m1', 'site_wd_must_1', {
        recipes: [...mustScope],
        kit: pileKit([{ id: 't', item: 'fixture_wd_tool', count: 1 }]),
      }),
      { sites: new Set(['site_wd_must_1']), recipes: mustScope },
    );
    expect(must1.unproven).toEqual([]);
    expect(must1.executableRecipes.has('fixture_wd_use_a')).toBe(true);
    expect(must1.executableRecipes.has('fixture_wd_use_b')).toBe(true);
    expect(must1.executableRecipes.has('fixture_wd_use_ab')).toBe(false);

    const must2 = checkStartReachability(
      registry,
      minimalStart('wd_m2', 'site_wd_must_2', {
        recipes: [...mustScope],
        kit: pileKit([{ id: 't', item: 'fixture_wd_tool', count: 1 }]),
      }),
      { sites: new Set(['site_wd_must_2']), recipes: mustScope },
    );
    expect(must2.unproven).toEqual([]);
    expect(must2.executableRecipes.has('fixture_wd_use_ab')).toBe(true);

    const blkScope = new Set(['fixture_wd_use_under', 'fixture_wd_use_kit', 'fixture_wd_use_both_uk']);
    const blk1 = checkStartReachability(
      registry,
      minimalStart('wd_b1', 'site_wd_blk_1', {
        recipes: [...blkScope],
        kit: pileKit([{ id: 't', item: 'fixture_wd_tool', count: 1 }]),
      }),
      { sites: new Set(['site_wd_blk_1']), recipes: blkScope },
    );
    expect(blk1.unproven).toEqual([]);
    expect(blk1.executableRecipes.has('fixture_wd_use_under')).toBe(true);
    expect(blk1.executableRecipes.has('fixture_wd_use_kit')).toBe(true);
    expect(blk1.executableRecipes.has('fixture_wd_use_both_uk')).toBe(false);

    const blk2 = checkStartReachability(
      registry,
      minimalStart('wd_b2', 'site_wd_blk_2', {
        recipes: [...blkScope],
        kit: pileKit([{ id: 't', item: 'fixture_wd_tool', count: 1 }]),
      }),
      { sites: new Set(['site_wd_blk_2']), recipes: blkScope },
    );
    expect(blk2.unproven).toEqual([]);
    expect(blk2.executableRecipes.has('fixture_wd_use_both_uk')).toBe(true);
  });

  it('blocks vehicle part removal behind a shut non-opening cover unless the cover can be removed', () => {
    const registry = fresh();
    const { car, wheelItem, bareFit, vehBase: closedVehBase, mountId } = fixtureLightVehicleKit(registry);
    const openingFit = car.fittings.find((f) => baseline.items.get(f.part)?.vehicle?.opening !== undefined)!;
    const openingItem = baseline.items.get(openingFit.part)!;
    const bracketItem = baseline.items.get('cab_over_field_car_jerry_can_bracket')!;
    const jerryCanItem = baseline.items.get('jerry_can')!;
    const openMountId = openingItem.vehicle!.mount ?? 'fixture_cov_open_mount';
    if (!registry.vehicleMounts.has(openMountId)) {
      putVehicleMount(registry, {
        id: openMountId,
        name: openMountId,
        capability: openingItem.vehicle!.capabilities[0]!,
      });
    }

    registry.items.set('fixture_cov_closed_panel', {
      ...wheelItem,
      id: 'fixture_cov_closed_panel',
      vehicle: { ...closedVehBase, mount: mountId, capabilities: ['light'], group: undefined },
    });
    registry.items.set('fixture_cov_perm_panel', {
      ...wheelItem,
      id: 'fixture_cov_perm_panel',
      vehicle: { ...closedVehBase, mount: mountId, capabilities: ['light'], group: undefined },
    });
    registry.items.set('fixture_cov_perm_tray', {
      ...structuredClone(bracketItem),
      id: 'fixture_cov_perm_tray',
      vehicle: { ...structuredClone(bracketItem.vehicle!), mount: undefined, group: undefined },
    });
    registry.items.set('fixture_cov_open_panel', {
      ...structuredClone(openingItem),
      id: 'fixture_cov_open_panel',
      vehicle: { ...structuredClone(openingItem.vehicle!), mount: openMountId, group: undefined },
    });
    registry.items.set('fixture_cov_bat_closed', {
      ...wheelItem,
      id: 'fixture_cov_bat_closed',
      vehicle: { ...closedVehBase, mount: mountId, capabilities: ['light'], group: undefined },
    });
    registry.items.set('fixture_cov_bat_open', {
      ...wheelItem,
      id: 'fixture_cov_bat_open',
      vehicle: { ...closedVehBase, mount: mountId, capabilities: ['light'], group: undefined },
    });
    putItem(registry, materialItem('fixture_cov_stowed', { model: jerryCanItem.model }));
    putItem(registry, materialItem('fixture_cov_light', { category: 'tool', tool: { qualities: { fixturecovl: 1 } } }));
    putItem(registry, materialItem('fixture_cov_heavy', { category: 'tool', tool: { qualities: { fixturecovh: 1 } } }));
    putItem(registry, materialItem('fixture_cov_out'));

    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_cov_bp',
      fittings: [
        {
          ...bareFit,
          id: 'cover_closed',
          part: 'fixture_cov_closed_panel',
          supportedBy: [],
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixturecovh: 1 } },
        },
        {
          ...bareFit,
          id: 'bat_closed',
          part: 'fixture_cov_bat_closed',
          supportedBy: [],
          behind: 'cover_closed',
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixturecovl: 1 } },
        },
        {
          ...bareFit,
          id: 'cover_openable',
          part: 'fixture_cov_open_panel',
          supportedBy: [],
          service: { mount: openMountId, timeGameMinutes: gameMinutes(1), qualities: { fixturecovh: 1 } },
        },
        {
          ...bareFit,
          id: 'bat_openable',
          part: 'fixture_cov_bat_open',
          supportedBy: [],
          behind: 'cover_openable',
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixturecovl: 1 } },
        },
        {
          ...bareFit,
          id: 'cover_perm',
          part: 'fixture_cov_perm_panel',
          supportedBy: [],
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixturecovunreach: 1 } },
        },
        {
          ...bareFit,
          id: 'tray_perm',
          part: 'fixture_cov_perm_tray',
          supportedBy: [],
          behind: 'cover_perm',
          stowed: { can: 'fixture_cov_stowed' },
        },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);
    putRecipe(
      registry,
      plainRecipe('fixture_cov_use_closed', 'fixture_cov_out', {
        components: [[{ item: 'fixture_cov_bat_closed', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cov_use_open', 'fixture_cov_out', {
        components: [[{ item: 'fixture_cov_bat_open', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cov_use_stowed', 'fixture_cov_out', {
        components: [[{ item: 'fixture_cov_stowed', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_cov_tpl', {
      id: 'fixture_cov_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    putValidLayout(
      registry,
      simpleLayout('site_cov_intact', 'fixture_cov_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [{ blueprint: 'fixture_cov_bp', placementKey: 'v_cov', position: [12, 0.5, 12], facing: 'n' }],
      }),
    );
    putValidLayout(
      registry,
      simpleLayout('site_cov_stripped', 'fixture_cov_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_cov_bp',
            placementKey: 'v_cov',
            position: [12, 0.5, 12],
            facing: 'n',
            removed: ['cover_closed', 'cover_perm'],
          },
        ],
      }),
    );
    const scope = new Set(['fixture_cov_use_closed', 'fixture_cov_use_open', 'fixture_cov_use_stowed']);

    // Light tool alone opens cover_openable, cannot peel cover_closed, and cannot reach tray_perm.
    const lightOnly = checkStartReachability(
      registry,
      minimalStart('cov_light', 'site_cov_intact', {
        recipes: [...scope],
        kit: pileKit([{ id: 'l', item: 'fixture_cov_light', count: 1 }]),
      }),
      { sites: new Set(['site_cov_intact']), recipes: scope },
    );
    expect(lightOnly.unproven).toEqual([]);
    expect(lightOnly.executableRecipes.has('fixture_cov_use_open')).toBe(true);
    expect(lightOnly.executableRecipes.has('fixture_cov_use_closed')).toBe(false);
    expect(lightOnly.executableRecipes.has('fixture_cov_use_stowed')).toBe(false);

    // Adding heavy tool lets the player remove cover_closed to reach bat_closed, while cover_perm stays shut.
    const heavyAndLight = checkStartReachability(
      registry,
      minimalStart('cov_both', 'site_cov_intact', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'l', item: 'fixture_cov_light', count: 1 },
          { id: 'h', item: 'fixture_cov_heavy', count: 1 },
        ]),
      }),
      { sites: new Set(['site_cov_intact']), recipes: scope },
    );
    expect(heavyAndLight.unproven).toEqual([]);
    expect(heavyAndLight.executableRecipes.has('fixture_cov_use_closed')).toBe(true);
    expect(heavyAndLight.executableRecipes.has('fixture_cov_use_stowed')).toBe(false);

    // Pre-removed covers unblock both bat_closed (with light tool alone) and tray_perm's stowed cargo.
    const preRemoved = checkStartReachability(
      registry,
      minimalStart('cov_rem', 'site_cov_stripped', {
        recipes: [...scope],
        kit: pileKit([{ id: 'l', item: 'fixture_cov_light', count: 1 }]),
      }),
      { sites: new Set(['site_cov_stripped']), recipes: scope },
    );
    expect(preRemoved.unproven).toEqual([]);
    expect(preRemoved.executableRecipes.has('fixture_cov_use_closed')).toBe(true);
    expect(preRemoved.executableRecipes.has('fixture_cov_use_stowed')).toBe(true);
  });

  it('mirrors drawVehicleState exclusions, strict fuel upper bounds, and recovered battery charge across pools', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    const { car, wheelItem, bareFit, vehBase } = fixtureLightVehicleKit(registry);
    const engineFit = car.fittings.find((f) => baseline.items.get(f.part)?.vehicle?.engine !== undefined)!;
    const {
      site: _noEngSite,
      drive: _noEngDrive,
      stowed: _noEngStowed,
      service: _noEngService,
      ...cleanEngineFit
    } = engineFit;
    const bracketItem = baseline.items.get('cab_over_field_car_jerry_can_bracket')!;
    const jerryCanItem = baseline.items.get('jerry_can')!;
    putVehicleMount(registry, { id: 'fixture_vd_bat_mount', name: 'fixture_vd_bat_mount', capability: 'battery' });

    // Verify vehicleFittingSpecKey distinguishes distinct wear, liquids, and charge values.
    expect(vehicleFittingSpecKey({ blueprint: 'b', charge: { bat: 0.2 } })).not.toBe(
      vehicleFittingSpecKey({ blueprint: 'b', charge: { bat: 0.8 } }),
    );
    expect(vehicleFittingSpecKey({ blueprint: 'b', wear: { bat: 0.2 } })).not.toBe(
      vehicleFittingSpecKey({ blueprint: 'b', wear: { bat: 0.8 } }),
    );
    expect(
      vehicleFittingSpecKey({
        blueprint: 'b',
        liquids: { tank: { liquid: 'gasoline', volumeMicrolitres: 100 } },
      }),
    ).not.toBe(
      vehicleFittingSpecKey({
        blueprint: 'b',
        liquids: { tank: { liquid: 'gasoline', volumeMicrolitres: 200 } },
      }),
    );

    const engineItem = baseline.items.get(engineFit.part)!;
    const engineFuel = engineItem.vehicle!.engine!.fuel;
    registry.items.set('fixture_vd_holder', {
      ...structuredClone(bracketItem),
      id: 'fixture_vd_holder',
      vehicle: { ...structuredClone(bracketItem.vehicle!), mount: undefined, group: undefined },
    });
    registry.items.set('fixture_vd_tank', {
      ...wheelItem,
      id: 'fixture_vd_tank',
      vehicle: { ...vehBase, mount: undefined, capabilities: ['fuel'], group: undefined },
      vessel: {
        capacityMicrolitres: 1000,
        accepts: [engineFuel],
        initialContents: { kind: 'empty' },
        pour: { incrementMicrolitres: 1, microlitresPerSimSecond: 100 },
      },
    });
    registry.items.set('fixture_vd_bat', {
      ...wheelItem,
      id: 'fixture_vd_bat',
      vehicle: { ...vehBase, mount: 'fixture_vd_bat_mount', capabilities: ['battery'], group: undefined },
      consumable: {
        capacity: 100,
        rechargeable: { microjoulesPerCharge: 1000 },
      },
    });
    registry.items.set('fixture_vd_dummy', {
      ...wheelItem,
      id: 'fixture_vd_dummy',
      vehicle: { ...vehBase, mount: undefined, capabilities: ['light'], group: 'vddummy' },
    });
    putItem(registry, materialItem('fixture_vd_kit_named', { model: jerryCanItem.model }));
    putItem(registry, materialItem('fixture_vd_kit_unnamed', { model: jerryCanItem.model }));
    putItem(registry, materialItem('fixture_vd_wrench', { category: 'tool', tool: { qualities: { fixturevdw: 1 } } }));
    putItem(
      registry,
      materialItem('fixture_vd_drill', {
        category: 'tool',
        tool: { qualities: { fixturevdd: 1 } },
        consumableSlot: {
          accepts: ['fixture_vd_bat'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(600),
        },
      }),
    );
    putItem(registry, materialItem('fixture_vd_out'));
    putItem(registry, materialItem('fixture_vd_train_out'));

    registry.vehicleStates.set('fixture_vd_state_fuel', {
      id: 'fixture_vd_state_fuel',
      severitySwing: 0,
      groups: { vddummy: { gone: 1 } },
      mustTake: ['vddummy'],
      condition: { mean: 0.8, spread: 0.1 },
      damaged: { share: 0, mean: 0.5, spread: 0.1 },
      fuel: { dry: 0, most: 0.5 },
      battery: { flat: 1, most: 1 },
      kit: 0,
    });
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_vd_bp_kit',
      fittings: [
        {
          ...bareFit,
          id: 'holdernamed',
          part: 'fixture_vd_holder',
          supportedBy: [],
          stowed: { can: 'fixture_vd_kit_named' },
        },
        {
          ...bareFit,
          id: 'holderunnamed',
          part: 'fixture_vd_holder',
          supportedBy: [],
          stowed: { can: 'fixture_vd_kit_unnamed' },
        },
        { ...bareFit, id: 'dummy', part: 'fixture_vd_dummy', supportedBy: [] },
      ],
    });
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_vd_bp_tank',
      fittings: [
        { ...cleanEngineFit, id: 'eng', supportedBy: [] },
        { ...bareFit, id: 'tank', part: 'fixture_vd_tank', supportedBy: [] },
        { ...bareFit, id: 'dummy', part: 'fixture_vd_dummy', supportedBy: [] },
      ],
    });
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_vd_bp_bat',
      fittings: [
        {
          ...bareFit,
          id: 'bat',
          part: 'fixture_vd_bat',
          supportedBy: [],
          service: { mount: 'fixture_vd_bat_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturevdw: 1 } },
        },
        { ...bareFit, id: 'dummy', part: 'fixture_vd_dummy', supportedBy: [] },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);

    putRecipe(
      registry,
      plainRecipe('fixture_vd_use_named_kit', 'fixture_vd_out', {
        components: [[{ item: 'fixture_vd_kit_named', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_vd_use_unnamed_kit', 'fixture_vd_out', {
        components: [[{ item: 'fixture_vd_kit_unnamed', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_vd_need_1ul', 'fixture_vd_out', {
        components: [[{ liquid: engineFuel, volumeMicrolitres: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_vd_need_499ul', 'fixture_vd_out', {
        components: [[{ liquid: engineFuel, volumeMicrolitres: 499 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_vd_need_500ul', 'fixture_vd_out', {
        components: [[{ liquid: engineFuel, volumeMicrolitres: 500 }]],
      }),
    );
    // 5 min @ 600/h = 50 charge (required during finite training, keeping repeatable floor at 0).
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    putRecipe(
      registry,
      plainRecipe('fixture_vd_train', 'fixture_vd_train_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        qualities: { fixturevdd: 1 },
      }),
    );
    // 5 min @ 600/h = 50 charge; 7 min @ 600/h = 70 charge; 1 min @ 600/h = 10 charge.
    putRecipe(
      registry,
      plainRecipe('fixture_vd_drill_50', 'fixture_vd_out', {
        timeGameMinutes: gameMinutes(5),
        qualities: { fixturevdd: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_vd_drill_70', 'fixture_vd_out', {
        timeGameMinutes: gameMinutes(7),
        qualities: { fixturevdd: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_vd_drill_10_s1', 'fixture_vd_out', {
        timeGameMinutes: gameMinutes(1),
        skills: { crafting: 1 },
        qualities: { fixturevdd: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_vd_drill_50_s1', 'fixture_vd_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 1 },
        qualities: { fixturevdd: 1 },
      }),
    );

    registry.templates.set('fixture_vd_box_tpl', {
      id: 'fixture_vd_box_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });

    // Kit exclusion: state.kit = 0 clears holder_unnamed, but hand-worn holder_named keeps its kit.
    putValidLayout(
      registry,
      simpleLayout('site_vd_kit', 'fixture_vd_box_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_vd_bp_kit',
            state: 'fixture_vd_state_fuel',
            placementKey: 'vk',
            position: [12, 0.5, 12],
            facing: 'n',
            wear: { holdernamed: 0.8 },
          },
        ],
      }),
    );
    const kitScope = new Set(['fixture_vd_use_named_kit', 'fixture_vd_use_unnamed_kit']);
    const kitRes = checkStartReachability(registry, minimalStart('vd_kit', 'site_vd_kit', { recipes: [...kitScope] }), {
      sites: new Set(['site_vd_kit']),
      recipes: kitScope,
    });
    expect(kitRes.unproven).toEqual([]);
    expect(kitRes.executableRecipes.has('fixture_vd_use_named_kit')).toBe(true);
    expect(kitRes.executableRecipes.has('fixture_vd_use_unnamed_kit')).toBe(false);

    // Fuel exclusion + strict `< 1` upper bound: hand-worn tank stays empty; unnamed tank gets floor(MAX_RNG_NEXT*0.5*1000) = 499 uL.
    putValidLayout(
      registry,
      simpleLayout('site_vd_tank_named', 'fixture_vd_box_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_vd_bp_tank',
            state: 'fixture_vd_state_fuel',
            placementKey: 'vtn',
            position: [12, 0.5, 12],
            facing: 'n',
            wear: { tank: 0.8 },
          },
        ],
      }),
    );
    putValidLayout(
      registry,
      simpleLayout('site_vd_tank_unnamed', 'fixture_vd_box_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_vd_bp_tank',
            state: 'fixture_vd_state_fuel',
            placementKey: 'vtu',
            position: [12, 0.5, 12],
            facing: 'n',
          },
        ],
      }),
    );
    const fuelScope = new Set(['fixture_vd_need_1ul', 'fixture_vd_need_499ul', 'fixture_vd_need_500ul']);
    const namedTankRes = checkStartReachability(
      registry,
      minimalStart('vd_tn', 'site_vd_tank_named', { recipes: [...fuelScope] }),
      { sites: new Set(['site_vd_tank_named']), recipes: fuelScope },
    );
    expect(namedTankRes.executableRecipes.has('fixture_vd_need_1ul')).toBe(false);

    const unnamedTankRes = checkStartReachability(
      registry,
      minimalStart('vd_tu', 'site_vd_tank_unnamed', { recipes: [...fuelScope] }),
      { sites: new Set(['site_vd_tank_unnamed']), recipes: fuelScope },
    );
    expect(unnamedTankRes.unproven).toEqual([]);
    expect(unnamedTankRes.executableRecipes.has('fixture_vd_need_499ul')).toBe(true);
    expect(unnamedTankRes.executableRecipes.has('fixture_vd_need_500ul')).toBe(false);

    // Recovered battery charge across constructive (skill 0) and skill-1 pools:
    // charge: { bat: 0 } and state.battery.flat = 1 both yield 0 charge; charge: { bat: 0.6 } yields 60.
    const batKit = pileKit([
      { id: 'w', item: 'fixture_vd_wrench', count: 1 },
      { id: 'd', item: 'fixture_vd_drill', count: 1 },
    ]);
    const batScope = new Set([
      'fixture_vd_train',
      'fixture_vd_drill_50',
      'fixture_vd_drill_70',
      'fixture_vd_drill_10_s1',
      'fixture_vd_drill_50_s1',
    ]);
    putValidLayout(
      registry,
      simpleLayout('site_vd_bat_zero', 'fixture_vd_box_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_vd_bp_bat',
            placementKey: 'vb0',
            position: [12, 0.5, 12],
            facing: 'n',
            charge: { bat: 0 },
          },
        ],
      }),
    );
    putValidLayout(
      registry,
      simpleLayout('site_vd_bat_flat', 'fixture_vd_box_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_vd_bp_bat',
            state: 'fixture_vd_state_fuel',
            placementKey: 'vbf',
            position: [12, 0.5, 12],
            facing: 'n',
          },
        ],
      }),
    );
    putValidLayout(
      registry,
      simpleLayout('site_vd_bat_60', 'fixture_vd_box_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_vd_bp_bat',
            placementKey: 'vb6',
            position: [12, 0.5, 12],
            facing: 'n',
            charge: { bat: 0.6 },
          },
        ],
      }),
    );
    putValidLayout(
      registry,
      simpleLayout('site_vd_bat_100', 'fixture_vd_box_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_vd_bp_bat',
            placementKey: 'vb100',
            position: [12, 0.5, 12],
            facing: 'n',
            charge: { bat: 1 },
          },
        ],
      }),
    );
    const batZero = checkStartReachability(
      registry,
      minimalStart('vd_b0', 'site_vd_bat_zero', { recipes: [...batScope], kit: batKit }),
      { sites: new Set(['site_vd_bat_zero']), recipes: batScope },
    );
    expect(batZero.executableRecipes.has('fixture_vd_drill_50')).toBe(false);
    expect(batZero.executableRecipes.has('fixture_vd_drill_10_s1')).toBe(false);
    expect(batZero.executableRecipes.has('fixture_vd_drill_50_s1')).toBe(false);

    const batFlat = checkStartReachability(
      registry,
      minimalStart('vd_bf', 'site_vd_bat_flat', { recipes: [...batScope], kit: batKit }),
      { sites: new Set(['site_vd_bat_flat']), recipes: batScope },
    );
    expect(batFlat.executableRecipes.has('fixture_vd_drill_50')).toBe(false);
    expect(batFlat.executableRecipes.has('fixture_vd_drill_10_s1')).toBe(false);
    expect(batFlat.executableRecipes.has('fixture_vd_drill_50_s1')).toBe(false);

    const bat60 = checkStartReachability(
      registry,
      minimalStart('vd_b6', 'site_vd_bat_60', { recipes: [...batScope], kit: batKit }),
      { sites: new Set(['site_vd_bat_60']), recipes: batScope },
    );
    expect(bat60.unproven).toEqual([]);
    expect(bat60.executableRecipes.has('fixture_vd_drill_50')).toBe(true);
    expect(bat60.executableRecipes.has('fixture_vd_drill_70')).toBe(false);
    // Training consumes 50 of 60 recovered charge, leaving 10 for drill_10_s1 but not 50 for drill_50_s1.
    expect(bat60.executableRecipes.has('fixture_vd_drill_10_s1')).toBe(true);
    expect(bat60.executableRecipes.has('fixture_vd_drill_50_s1')).toBe(false);

    const bat100 = checkStartReachability(
      registry,
      minimalStart('vd_b100', 'site_vd_bat_100', { recipes: [...batScope], kit: batKit }),
      { sites: new Set(['site_vd_bat_100']), recipes: batScope },
    );
    expect(bat100.unproven).toEqual([]);
    expect(bat100.executableRecipes.has('fixture_vd_drill_50_s1')).toBe(true);
  });

  it('discovers contested constructible and choice-variant workstation quality providers for service repairs and take-apart blockers', () => {
    const registry = fresh();
    // Subtest A: generator service repair quality supplied only by a contested constructible bench.
    putItem(registry, materialItem('fixture_q9_part'));
    putItem(registry, materialItem('fixture_q9_mat'));
    putItem(registry, materialItem('fixture_q9_out'));
    putPowerDevice(registry, { id: 'fixture_q9_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_q9_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_q9_bp', {
      id: 'fixture_q9_bp',
      slots: [
        {
          id: 'core',
          name: 'core',
          accepts: ['fixture_q9_part'],
          service: { timeGameMinutes: gameMinutes(1), qualities: { fixtureq9svc: 1 }, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_q9_svc_bench',
      workstation: { id: 'fixture_q9_svc_ws', qualities: { fixtureq9svc: 1 }, workFactorBonus: 0 },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_q9_gen',
      takeApart: { parts: 'fixture_q9_bp' },
      power: {
        device: 'fixture_q9_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'core', parts: ['fixture_q9_part'], critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_q9_mill',
      workstation: { id: 'fixture_q9_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_q9_mdev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_q9_build_bench', 'fixture_q9_out', {
        result: { entity: 'fixture_q9_svc_bench', count: 1 },
        placementReviewOrder: 'spot-first',
        components: [[{ item: 'fixture_q9_mat', count: 1 }]],
      }),
    );
    // Distractor contests fixture_q9_mat inside fixture_q9a_job's cone by producing fixture_q9_part.
    putRecipe(
      registry,
      plainRecipe('fixture_q9_distractor', 'fixture_q9_part', {
        components: [[{ item: 'fixture_q9_mat', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_q9a_job', 'fixture_q9_out', {
        timeGameMinutes: gameMinutes(5),
        workstation: 'fixture_q9_ws',
      }),
    );
    registry.templates.set('fixture_q9a_tpl', {
      id: 'fixture_q9a_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_q9_gen' }, M: { furniture: 'fixture_q9_mill' } },
    });
    registry.layouts.set('site_q9a', simpleLayout('site_q9a', 'fixture_q9a_tpl'));
    const scopeA = new Set(['fixture_q9_build_bench', 'fixture_q9_distractor', 'fixture_q9a_job']);

    const svcWithBench = checkStartReachability(
      registry,
      minimalStart('q9a_yes', 'site_q9a', {
        recipes: [...scopeA],
        kit: pileKit([
          { id: 'p', item: 'fixture_q9_part', count: 1 },
          { id: 'm', item: 'fixture_q9_mat', count: 1 },
        ]),
      }),
      { sites: new Set(['site_q9a']), recipes: scopeA },
    );
    expect(svcWithBench.unproven).toEqual([]);
    expect(svcWithBench.executableRecipes.has('fixture_q9a_job')).toBe(true);

    const svcNoBenchMat = checkStartReachability(
      registry,
      minimalStart('q9a_no', 'site_q9a', {
        recipes: [...scopeA],
        kit: pileKit([{ id: 'p', item: 'fixture_q9_part', count: 1 }]),
      }),
      { sites: new Set(['site_q9a']), recipes: scopeA },
    );
    expect(svcNoBenchMat.executableRecipes.has('fixture_q9a_job')).toBe(false);

    // Subtest B: take-apart blocker quality supplied only by a choice-variant workstation.
    putItem(registry, materialItem('fixture_q9_target'));
    putItem(registry, materialItem('fixture_q9_scrap'));
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_q9_alt_bench',
      workstation: { id: 'fixture_q9_alt_ws', qualities: { fixtureq9blk: 1 }, workFactorBonus: 0 },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_q9_blocker',
      massKg: undefined,
      ruin: undefined,
      takeApart: {
        yield: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: { fixtureq9blk: 1 },
          yields: [{ item: 'fixture_q9_scrap', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
        },
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_q9_donor',
      takeApart: {
        yield: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: {},
          yields: [{ item: 'fixture_q9_target', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
        },
      },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_q9b_job', 'fixture_q9_out', {
        components: [[{ item: 'fixture_q9_target', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_q9_stack_tpl', {
      id: 'fixture_q9_stack_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 2, 1],
      layers: [['D'], ['B']],
      palette: { D: { furniture: 'fixture_q9_donor' }, B: { furniture: 'fixture_q9_blocker', fixed: true } },
    });
    const pieceBench = makeFixturePiece(registry, 'fixture_q9_piece_bench', {
      size: [1, 1, 1],
      layers: [['W']],
      palette: { W: { furniture: 'fixture_q9_alt_bench' } },
    });
    const pieceEmpty = makeFixturePiece(registry, 'fixture_q9_piece_empty', {
      size: [1, 1, 1],
      layers: [['E']],
      palette: { E: { furniture: 'fixture_box' } },
    });
    registry.mapPieces.set(pieceBench.id, pieceBench);
    registry.mapPieces.set(pieceEmpty.id, pieceEmpty);
    registry.mapAssemblies.set(
      'fixture_q9_asm_with_bench',
      makeSingleSlotChoiceAssembly('fixture_q9_asm_with_bench', [1, 1, 1], [pieceEmpty.id, pieceBench.id]),
    );
    registry.mapAssemblies.set(
      'fixture_q9_asm_empty_only',
      makeSingleSlotChoiceAssembly('fixture_q9_asm_empty_only', [1, 1, 1], [pieceEmpty.id]),
    );
    registry.mapPools.set('fixture_q9_stack_pool', {
      id: 'fixture_q9_stack_pool',
      choices: [{ ref: { kind: 'template', id: 'fixture_q9_stack_tpl' }, weight: 1 }],
    });
    registry.mapPools.set('fixture_q9_bench_pool', {
      id: 'fixture_q9_bench_pool',
      choices: [{ ref: { kind: 'assembly', id: 'fixture_q9_asm_with_bench' }, weight: 1 }],
    });
    registry.mapPools.set('fixture_q9_empty_pool', {
      id: 'fixture_q9_empty_pool',
      choices: [{ ref: { kind: 'assembly', id: 'fixture_q9_asm_empty_only' }, weight: 1 }],
    });
    const baseComposed = [...baseline.scenarios.values()].find(
      (candidate): candidate is ComposedSiteDef => candidate.kind === 'composedSite',
    )!;
    registry.scenarios.set('site_q9b_yes', {
      ...structuredClone(baseComposed),
      id: 'site_q9b_yes',
      asks: [
        { kind: 'place', id: 'stack_place', pool: 'fixture_q9_stack_pool', supplies: [] },
        { kind: 'place', id: 'bench_place', pool: 'fixture_q9_bench_pool', supplies: [] },
      ],
    });
    registry.scenarios.set('site_q9b_no', {
      ...structuredClone(baseComposed),
      id: 'site_q9b_no',
      asks: [
        { kind: 'place', id: 'stack_place', pool: 'fixture_q9_stack_pool', supplies: [] },
        { kind: 'place', id: 'bench_place', pool: 'fixture_q9_empty_pool', supplies: [] },
      ],
    });
    const scopeB = new Set(['fixture_q9b_job']);

    const blkWithChoiceBench = checkStartReachability(
      registry,
      minimalStart('q9b_yes', 'site_q9b_yes', { recipes: [...scopeB] }),
      { sites: new Set(['site_q9b_yes']), recipes: scopeB },
    );
    expect(blkWithChoiceBench.unproven).toEqual([]);
    expect(blkWithChoiceBench.executableRecipes.has('fixture_q9b_job')).toBe(true);

    const blkNoChoiceBench = checkStartReachability(
      registry,
      minimalStart('q9b_no', 'site_q9b_no', { recipes: [...scopeB] }),
      { sites: new Set(['site_q9b_no']), recipes: scopeB },
    );
    expect(blkNoChoiceBench.executableRecipes.has('fixture_q9b_job')).toBe(false);
  });

  it('discovers a contested faster workstation when an intermediate recipe hits a joint fuelled-tool cell conflict', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_ij_chassis'));
    putItem(registry, materialItem('fixture_ij_part'));
    putItem(registry, materialItem('fixture_ij_mid'));
    putItem(registry, materialItem('fixture_ij_out'));
    putItem(registry, materialItem('fixture_ij_cell', { consumable: { capacity: 200 } }));
    putItem(
      registry,
      materialItem('fixture_ij_tool_a', {
        category: 'tool',
        tool: { qualities: { fixtureijqa: 1 } },
        consumableSlot: {
          accepts: ['fixture_ij_cell'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(600),
        },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_ij_tool_b', {
        category: 'tool',
        tool: { qualities: { fixtureijqb: 1 } },
        consumableSlot: {
          accepts: ['fixture_ij_cell'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(600),
        },
      }),
    );
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_ij_slow',
      workstation: { id: 'fixture_ij_ws', qualities: {}, workFactorBonus: 0 },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_ij_fast',
      workstation: { id: 'fixture_ij_ws', qualities: {}, workFactorBonus: 0.5 },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_ij_build_fast', 'fixture_ij_out', {
        result: { entity: 'fixture_ij_fast', count: 1 },
        placementReviewOrder: 'spot-first',
        components: [[{ item: 'fixture_ij_chassis', count: 1 }]],
      }),
    );
    // Distractor consumes chassis inside fixture_ij_final's cone, keeping build_fast contested.
    putRecipe(
      registry,
      plainRecipe('fixture_ij_distractor', 'fixture_ij_part', {
        components: [[{ item: 'fixture_ij_chassis', count: 1 }]],
      }),
    );
    // At slow station (20m), each tool needs 200 charge: individually satisfied by the 200-charge cell,
    // but jointly impossible on [200, 100]. At fast station (10m), 100 + 100 fits [200, 100].
    putRecipe(
      registry,
      plainRecipe('fixture_ij_inter', 'fixture_ij_mid', {
        timeGameMinutes: gameMinutes(20),
        workstation: 'fixture_ij_ws',
        qualities: { fixtureijqa: 1, fixtureijqb: 1 },
        components: [[{ item: 'fixture_ij_part', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_ij_final', 'fixture_ij_out', {
        components: [[{ item: 'fixture_ij_mid', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_ij_cells_ok', {
      id: 'fixture_ij_cells_ok',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['SB']],
      palette: {
        S: { furniture: 'fixture_ij_slow' },
        B: {
          furniture: 'fixture_box',
          items: [
            { item: 'fixture_ij_cell', count: 1, charge: 1 },
            { item: 'fixture_ij_cell', count: 1, charge: 0.5 },
          ],
        },
      },
    });
    registry.templates.set('fixture_ij_cells_short', {
      id: 'fixture_ij_cells_short',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['SB']],
      palette: {
        S: { furniture: 'fixture_ij_slow' },
        B: {
          furniture: 'fixture_box',
          items: [
            { item: 'fixture_ij_cell', count: 1, charge: 1 },
            { item: 'fixture_ij_cell', count: 1, charge: 0.25 },
          ],
        },
      },
    });
    registry.layouts.set('site_ij_ok', simpleLayout('site_ij_ok', 'fixture_ij_cells_ok'));
    registry.layouts.set('site_ij_short', simpleLayout('site_ij_short', 'fixture_ij_cells_short'));
    const scope = new Set(['fixture_ij_build_fast', 'fixture_ij_distractor', 'fixture_ij_inter', 'fixture_ij_final']);
    const baseTools = [
      { id: 'ta', item: 'fixture_ij_tool_a', count: 1 },
      { id: 'tb', item: 'fixture_ij_tool_b', count: 1 },
      { id: 'p', item: 'fixture_ij_part', count: 1 },
    ];

    const withFast = checkStartReachability(
      registry,
      minimalStart('ij_yes', 'site_ij_ok', {
        recipes: [...scope],
        kit: pileKit([...baseTools, { id: 'c', item: 'fixture_ij_chassis', count: 1 }]),
      }),
      { sites: new Set(['site_ij_ok']), recipes: scope },
    );
    expect(withFast.unproven).toEqual([]);
    expect(withFast.executableRecipes.has('fixture_ij_final')).toBe(true);

    const noFast = checkStartReachability(
      registry,
      minimalStart('ij_no_fast', 'site_ij_ok', { recipes: [...scope], kit: pileKit(baseTools) }),
      { sites: new Set(['site_ij_ok']), recipes: scope },
    );
    expect(noFast.executableRecipes.has('fixture_ij_final')).toBe(false);

    const shortCell = checkStartReachability(
      registry,
      minimalStart('ij_short', 'site_ij_short', {
        recipes: [...scope],
        kit: pileKit([...baseTools, { id: 'c', item: 'fixture_ij_chassis', count: 1 }]),
      }),
      { sites: new Set(['site_ij_short']), recipes: scope },
    );
    expect(shortCell.executableRecipes.has('fixture_ij_final')).toBe(false);
  });

  it('rejects a quality-machine service repair that consumes the sole cable needed by an earlier paid workstation in constructive and skill solvers', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    putItem(registry, materialItem('fixture_pc_out'));
    putItem(registry, materialItem('fixture_pc_train_out'));
    putItem(registry, materialItem('fixture_pc_token'));
    putPowerDevice(registry, { id: 'fixture_pc_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 500 });
    putPowerDevice(registry, { id: 'fixture_pc_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_pc_qbp', {
      id: 'fixture_pc_qbp',
      slots: [
        {
          id: 'lead',
          name: 'lead',
          accepts: ['power_cable'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pc_gen',
      power: { device: 'fixture_pc_gdev', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pc_mill',
      workstation: { id: 'fixture_pc_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_pc_mdev', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pc_qgen',
      takeApart: { parts: 'fixture_pc_qbp' },
      power: {
        device: 'fixture_pc_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'lead', parts: ['power_cable'], critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pc_qbench',
      workstation: { id: 'fixture_pc_qws', qualities: { fixturepcq: 1 }, workFactorBonus: 0 },
      power: { device: 'fixture_pc_mdev', fuelLitres: 0, enabled: false },
    });
    // Finite training itself requires the bridged primary mill AND the cable-repaired quality bench.
    putRecipe(
      registry,
      plainRecipe('fixture_pc_train', 'fixture_pc_train_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        workstation: 'fixture_pc_ws',
        qualities: { fixturepcq: 1 },
        components: [[{ item: 'fixture_pc_token', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_pc_job0', 'fixture_pc_out', {
        timeGameMinutes: gameMinutes(5),
        workstation: 'fixture_pc_ws',
        qualities: { fixturepcq: 1 },
      }),
    );
    // Skill-1 target needs no station itself, isolating whether finite training cleared the cable conflict + left a residual token.
    putRecipe(
      registry,
      plainRecipe('fixture_pc_job1', 'fixture_pc_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 1 },
        components: [[{ item: 'fixture_pc_token', count: 1 }]],
      }),
    );
    // Grid 1: intact generator with socket -> bridges to unwired primary mill using 1 cable.
    // Grid 2: broken generator requiring 1 power_cable service replacement -> powers quality bench.
    registry.templates.set('fixture_pc_g_tpl', {
      id: 'fixture_pc_g_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['G']],
      palette: { G: { furniture: 'fixture_pc_gen' } },
    });
    registry.templates.set('fixture_pc_q_tpl', {
      id: 'fixture_pc_q_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['BQ']],
      palette: { B: { furniture: 'fixture_pc_qgen' }, Q: { furniture: 'fixture_pc_qbench' } },
    });
    registry.templates.set('fixture_pc_m_tpl', {
      id: 'fixture_pc_m_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['M']],
      palette: { M: { furniture: 'fixture_pc_mill' } },
    });
    registry.layouts.set('site_pc', {
      ...simpleLayout('site_pc', 'fixture_pc_g_tpl'),
      buildings: [
        { template: 'fixture_pc_g_tpl', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_pc_q_tpl', position: [3, 0, 1], rotation: 0 },
        { template: 'fixture_pc_m_tpl', position: [6, 0, 1], rotation: 0, wired: false },
      ],
    });
    const scope = new Set(['fixture_pc_train', 'fixture_pc_job0', 'fixture_pc_job1']);

    const oneCable = checkStartReachability(
      registry,
      minimalStart('pc_1', 'site_pc', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'c1', item: 'power_cable', count: 1 },
          { id: 't', item: 'fixture_pc_token', count: 2 },
        ]),
      }),
      { sites: new Set(['site_pc']), recipes: scope },
    );
    expect(oneCable.unproven).toEqual([]);
    expect(oneCable.executableRecipes.has('fixture_pc_job0')).toBe(false);
    expect(oneCable.executableRecipes.has('fixture_pc_job1')).toBe(false);

    // Competing residual control: 2 cables allow training, but 1 token leaves none for job1.
    const twoCablesOneToken = checkStartReachability(
      registry,
      minimalStart('pc_2_1t', 'site_pc', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'c', item: 'power_cable', count: 2 },
          { id: 't', item: 'fixture_pc_token', count: 1 },
        ]),
      }),
      { sites: new Set(['site_pc']), recipes: scope },
    );
    expect(twoCablesOneToken.unproven).toEqual([]);
    expect(twoCablesOneToken.executableRecipes.has('fixture_pc_job0')).toBe(true);
    expect(twoCablesOneToken.executableRecipes.has('fixture_pc_job1')).toBe(false);

    const twoCablesTwoTokens = checkStartReachability(
      registry,
      minimalStart('pc_2_2t', 'site_pc', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'c', item: 'power_cable', count: 2 },
          { id: 't', item: 'fixture_pc_token', count: 2 },
        ]),
      }),
      { sites: new Set(['site_pc']), recipes: scope },
    );
    expect(twoCablesTwoTokens.unproven).toEqual([]);
    expect(twoCablesTwoTokens.executableRecipes.has('fixture_pc_job0')).toBe(true);
    expect(twoCablesTwoTokens.executableRecipes.has('fixture_pc_job1')).toBe(true);
  });

  it('enforces mutually exclusive housing slot contents and failure.among budgets across slots', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    for (const id of [
      'fixture_ha_good_a',
      'fixture_ha_bad_a',
      'fixture_ha_good_b',
      'fixture_ha_bad_b',
      'fixture_ha_out',
      'fixture_ha_train_out',
    ]) {
      putItem(registry, materialItem(id));
    }
    registry.partBlueprints.set('fixture_ha_bp', {
      id: 'fixture_ha_bp',
      failure: { among: ['slot_a', 'slot_b'] },
      slots: [
        {
          id: 'slot_a',
          name: 'Slot A',
          accepts: ['fixture_ha_good_a', 'fixture_ha_bad_a'],
          initial: { item: 'fixture_ha_good_a', condition: [1, 1] },
          failed: { item: 'fixture_ha_bad_a', condition: [0.5, 0.5] },
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
        {
          id: 'slot_b',
          name: 'Slot B',
          accepts: ['fixture_ha_good_b', 'fixture_ha_bad_b'],
          initial: { item: 'fixture_ha_good_b', condition: [1, 1] },
          failed: { item: 'fixture_ha_bad_b', condition: [0.5, 0.5] },
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_ha_host',
      takeApart: { parts: 'fixture_ha_bp' },
    });
    // Finite training consumes a housing-extracted part directly, keeping repeatable floor at 0.
    putRecipe(
      registry,
      plainRecipe('fixture_ha_train_good', 'fixture_ha_train_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_ha_good_a', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_ha_train_bad', 'fixture_ha_train_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_ha_bad_a', count: 1 }]],
      }),
    );
    const pairs: readonly [string, string, string][] = [
      ['same_slot', 'fixture_ha_good_a', 'fixture_ha_bad_a'],
      ['both_fail', 'fixture_ha_bad_a', 'fixture_ha_bad_b'],
      ['both_good', 'fixture_ha_good_a', 'fixture_ha_good_b'],
      ['one_each', 'fixture_ha_good_a', 'fixture_ha_bad_b'],
    ];
    for (const [tag, first, second] of pairs) {
      putRecipe(
        registry,
        plainRecipe(`fixture_ha_${tag}_0`, 'fixture_ha_out', {
          components: [[{ item: first, count: 1 }], [{ item: second, count: 1 }]],
        }),
      );
    }
    const postTrainTargets: readonly [string, string][] = [
      ['good_a', 'fixture_ha_good_a'],
      ['bad_a', 'fixture_ha_bad_a'],
      ['good_b', 'fixture_ha_good_b'],
      ['bad_b', 'fixture_ha_bad_b'],
    ];
    for (const [tag, item] of postTrainTargets) {
      putRecipe(
        registry,
        plainRecipe(`fixture_ha_after_${tag}_1`, 'fixture_ha_out', {
          skills: { crafting: 1 },
          components: [[{ item, count: 1 }]],
        }),
      );
    }
    registry.templates.set('fixture_ha_one_tpl', {
      id: 'fixture_ha_one_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['H']],
      palette: { H: { furniture: 'fixture_ha_host' } },
    });
    registry.templates.set('fixture_ha_two_tpl', {
      id: 'fixture_ha_two_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['HH']],
      palette: { H: { furniture: 'fixture_ha_host' } },
    });
    registry.layouts.set('site_ha_1', simpleLayout('site_ha_1', 'fixture_ha_one_tpl'));
    registry.layouts.set('site_ha_2', simpleLayout('site_ha_2', 'fixture_ha_two_tpl'));

    const goodTrainScope = new Set([
      'fixture_ha_train_good',
      ...pairs.map(([tag]) => `fixture_ha_${tag}_0`),
      ...postTrainTargets.map(([tag]) => `fixture_ha_after_${tag}_1`),
    ]);
    const oneHostGood = checkStartReachability(
      registry,
      minimalStart('ha_1_good', 'site_ha_1', { recipes: [...goodTrainScope] }),
      { sites: new Set(['site_ha_1']), recipes: goodTrainScope },
    );
    expect(oneHostGood.unproven).toEqual([]);
    expect(oneHostGood.executableRecipes.has('fixture_ha_same_slot_0')).toBe(false);
    expect(oneHostGood.executableRecipes.has('fixture_ha_both_fail_0')).toBe(false);
    expect(oneHostGood.executableRecipes.has('fixture_ha_both_good_0')).toBe(false);
    expect(oneHostGood.executableRecipes.has('fixture_ha_one_each_0')).toBe(true);
    // Training consumed slot_a=good_a: residual host can only yield slot_b=bad_b.
    expect(oneHostGood.executableRecipes.has('fixture_ha_after_good_a_1')).toBe(false);
    expect(oneHostGood.executableRecipes.has('fixture_ha_after_bad_a_1')).toBe(false);
    expect(oneHostGood.executableRecipes.has('fixture_ha_after_good_b_1')).toBe(false);
    expect(oneHostGood.executableRecipes.has('fixture_ha_after_bad_b_1')).toBe(true);

    const twoHostsGood = checkStartReachability(
      registry,
      minimalStart('ha_2_good', 'site_ha_2', { recipes: [...goodTrainScope] }),
      { sites: new Set(['site_ha_2']), recipes: goodTrainScope },
    );
    expect(twoHostsGood.unproven).toEqual([]);
    for (const [tag] of pairs) {
      expect(twoHostsGood.executableRecipes.has(`fixture_ha_${tag}_0`)).toBe(true);
    }
    for (const [tag] of postTrainTargets) {
      expect(twoHostsGood.executableRecipes.has(`fixture_ha_after_${tag}_1`)).toBe(true);
    }

    const badTrainScope = new Set([
      'fixture_ha_train_bad',
      ...postTrainTargets.map(([tag]) => `fixture_ha_after_${tag}_1`),
    ]);
    const oneHostBad = checkStartReachability(
      registry,
      minimalStart('ha_1_bad', 'site_ha_1', { recipes: [...badTrainScope] }),
      { sites: new Set(['site_ha_1']), recipes: badTrainScope },
    );
    expect(oneHostBad.unproven).toEqual([]);
    // Training consumed slot_a=bad_a (using the failure.among slot): residual host can only yield slot_b=good_b.
    expect(oneHostBad.executableRecipes.has('fixture_ha_after_good_a_1')).toBe(false);
    expect(oneHostBad.executableRecipes.has('fixture_ha_after_bad_a_1')).toBe(false);
    expect(oneHostBad.executableRecipes.has('fixture_ha_after_bad_b_1')).toBe(false);
    expect(oneHostBad.executableRecipes.has('fixture_ha_after_good_b_1')).toBe(true);

    const twoHostsBad = checkStartReachability(
      registry,
      minimalStart('ha_2_bad', 'site_ha_2', { recipes: [...badTrainScope] }),
      { sites: new Set(['site_ha_2']), recipes: badTrainScope },
    );
    expect(twoHostsBad.unproven).toEqual([]);
    for (const [tag] of postTrainTargets) {
      expect(twoHostsBad.executableRecipes.has(`fixture_ha_after_${tag}_1`)).toBe(true);
    }
  });

  it('deducts service-repair cables from cached bundle availability and seeds post-reservation cable deficits', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_cc_out'));
    putItem(registry, materialItem('fixture_cc_mat'));
    putItem(
      registry,
      materialItem('fixture_cc_wrench', { category: 'tool', tool: { qualities: { fixtureccsvc: 1 } } }),
    );
    putPowerDevice(registry, { id: 'fixture_cc_gmain', kind: 'inexhaustible', priority: 0, outputWatts: 100 });
    putPowerDevice(registry, { id: 'fixture_cc_gaux', kind: 'inexhaustible', priority: 0, outputWatts: 60 });
    putPowerDevice(registry, { id: 'fixture_cc_msmall', kind: 'consumer', priority: 1, demandWatts: 80 });
    putPowerDevice(registry, { id: 'fixture_cc_mbig', kind: 'consumer', priority: 1, demandWatts: 150 });
    registry.partBlueprints.set('fixture_cc_bp', {
      id: 'fixture_cc_bp',
      slots: [
        {
          id: 'lead',
          name: 'lead',
          accepts: ['power_cable'],
          service: { timeGameMinutes: gameMinutes(1), qualities: { fixtureccsvc: 1 }, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cc_gbroken',
      takeApart: { parts: 'fixture_cc_bp' },
      power: {
        device: 'fixture_cc_gmain',
        fuelLitres: 0,
        enabled: true,
        sockets: TWO_SOCKETS,
        requires: [{ slot: 'lead', parts: ['power_cable'], critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cc_gaux_f',
      power: { device: 'fixture_cc_gaux', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cc_mill_small',
      workstation: { id: 'fixture_cc_ws_small', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_cc_msmall', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cc_mill_big',
      workstation: { id: 'fixture_cc_ws_big', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_cc_mbig', fuelLitres: 0, enabled: false, sockets: TWO_SOCKETS },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_cc_make_cable', 'power_cable', {
        components: [[{ item: 'fixture_cc_mat', count: 1 }]],
      }),
    );
    // Contests fixture_cc_mat inside the service-repair quality cone so make_cable needs a deficit seed.
    putRecipe(
      registry,
      plainRecipe('fixture_cc_make_wrench', 'fixture_cc_wrench', {
        components: [[{ item: 'fixture_cc_mat', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cc_job_small', 'fixture_cc_out', {
        timeGameMinutes: gameMinutes(5),
        workstation: 'fixture_cc_ws_small',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cc_job_big', 'fixture_cc_out', {
        timeGameMinutes: gameMinutes(5),
        workstation: 'fixture_cc_ws_big',
      }),
    );
    for (const [tplId, furnId] of [
      ['fixture_cc_gb_tpl', 'fixture_cc_gbroken'],
      ['fixture_cc_ga_tpl', 'fixture_cc_gaux_f'],
      ['fixture_cc_ms_tpl', 'fixture_cc_mill_small'],
      ['fixture_cc_mb_tpl', 'fixture_cc_mill_big'],
    ] as const) {
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [1, 1, 1],
        layers: [['X']],
        palette: { X: { furniture: furnId } },
      });
    }
    registry.layouts.set('site_cc', {
      ...simpleLayout('site_cc', 'fixture_cc_gb_tpl'),
      buildings: [
        { template: 'fixture_cc_gb_tpl', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_cc_ga_tpl', position: [3, 0, 1], rotation: 0 },
        { template: 'fixture_cc_ms_tpl', position: [5, 0, 1], rotation: 0, wired: false },
        { template: 'fixture_cc_mb_tpl', position: [7, 0, 1], rotation: 0, wired: false },
      ],
    });
    const scope = new Set([
      'fixture_cc_make_cable',
      'fixture_cc_make_wrench',
      'fixture_cc_job_small',
      'fixture_cc_job_big',
    ]);

    // Cache-reuse check: 2 cables cover small (1 service + 1 bridge) but must not leak into big (1 service + 2 bridges).
    const twoCables = checkStartReachability(
      registry,
      minimalStart('cc_2', 'site_cc', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'w', item: 'fixture_cc_wrench', count: 1 },
          { id: 'c', item: 'power_cable', count: 2 },
        ]),
      }),
      { sites: new Set(['site_cc']), recipes: scope },
    );
    expect(twoCables.unproven).toEqual([]);
    expect(twoCables.executableRecipes.has('fixture_cc_job_small')).toBe(true);
    expect(twoCables.executableRecipes.has('fixture_cc_job_big')).toBe(false);

    const threeCables = checkStartReachability(
      registry,
      minimalStart('cc_3', 'site_cc', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'w', item: 'fixture_cc_wrench', count: 1 },
          { id: 'c', item: 'power_cable', count: 3 },
        ]),
      }),
      { sites: new Set(['site_cc']), recipes: scope },
    );
    expect(threeCables.unproven).toEqual([]);
    expect(threeCables.executableRecipes.has('fixture_cc_job_big')).toBe(true);

    // Deficit-seeding check: 1 cable + 1 contested mat discovers make_cable for small (1 service + 1 bridge).
    const oneCableWithMat = checkStartReachability(
      registry,
      minimalStart('cc_1_mat', 'site_cc', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'w', item: 'fixture_cc_wrench', count: 1 },
          { id: 'c', item: 'power_cable', count: 1 },
          { id: 'm', item: 'fixture_cc_mat', count: 1 },
        ]),
      }),
      { sites: new Set(['site_cc']), recipes: scope },
    );
    expect(oneCableWithMat.unproven).toEqual([]);
    expect(oneCableWithMat.executableRecipes.has('fixture_cc_job_small')).toBe(true);
    expect(oneCableWithMat.executableRecipes.has('fixture_cc_job_big')).toBe(false);

    const oneCableNoMat = checkStartReachability(
      registry,
      minimalStart('cc_1_nomat', 'site_cc', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'w', item: 'fixture_cc_wrench', count: 1 },
          { id: 'c', item: 'power_cable', count: 1 },
        ]),
      }),
      { sites: new Set(['site_cc']), recipes: scope },
    );
    expect(oneCableNoMat.executableRecipes.has('fixture_cc_job_small')).toBe(false);
  });

  it('seeds alternative station witnesses for an already-active intermediate workstation when service repair destroys its quality tool', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_iw_tool_a', { category: 'tool', tool: { qualities: { fixtureiwq: 1 } } }));
    putItem(registry, materialItem('fixture_iw_spare_b'));
    putItem(registry, materialItem('fixture_iw_svc', { category: 'tool', tool: { qualities: { fixtureiwsvc: 1 } } }));
    putItem(registry, materialItem('fixture_iw_mat'));
    putItem(registry, materialItem('fixture_iw_mid'));
    putItem(registry, materialItem('fixture_iw_out'));
    putPowerDevice(registry, { id: 'fixture_iw_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_iw_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_iw_bp', {
      id: 'fixture_iw_bp',
      slots: [
        {
          id: 'core',
          name: 'core',
          accepts: ['fixture_iw_tool_a', 'fixture_iw_spare_b'],
          service: { timeGameMinutes: gameMinutes(1), qualities: { fixtureiwsvc: 1 }, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_iw_gen',
      takeApart: { parts: 'fixture_iw_bp' },
      power: {
        device: 'fixture_iw_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'core', parts: ['fixture_iw_tool_a', 'fixture_iw_spare_b'], critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_iw_mill',
      workstation: { id: 'fixture_iw_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_iw_mdev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_iw_make_b', 'fixture_iw_spare_b', {
        components: [[{ item: 'fixture_iw_mat', count: 1 }]],
      }),
    );
    // Contests fixture_iw_mat so fixture_iw_make_b is not eagerly applied without a witness deficit seed.
    putRecipe(
      registry,
      plainRecipe('fixture_iw_make_svc', 'fixture_iw_svc', {
        components: [[{ item: 'fixture_iw_mat', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_iw_inter', 'fixture_iw_mid', {
        timeGameMinutes: gameMinutes(5),
        workstation: 'fixture_iw_ws',
        qualities: { fixtureiwq: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_iw_final', 'fixture_iw_out', {
        components: [[{ item: 'fixture_iw_mid', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_iw_tpl', {
      id: 'fixture_iw_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_iw_gen' }, M: { furniture: 'fixture_iw_mill' } },
    });
    registry.layouts.set('site_iw', simpleLayout('site_iw', 'fixture_iw_tpl'));
    const scope = new Set(['fixture_iw_make_b', 'fixture_iw_make_svc', 'fixture_iw_inter', 'fixture_iw_final']);

    const withMat = checkStartReachability(
      registry,
      minimalStart('iw_yes', 'site_iw', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'a', item: 'fixture_iw_tool_a', count: 1 },
          { id: 's', item: 'fixture_iw_svc', count: 1 },
          { id: 'm', item: 'fixture_iw_mat', count: 1 },
        ]),
      }),
      { sites: new Set(['site_iw']), recipes: scope },
    );
    expect(withMat.unproven).toEqual([]);
    expect(withMat.executableRecipes.has('fixture_iw_final')).toBe(true);

    const withoutMat = checkStartReachability(
      registry,
      minimalStart('iw_no', 'site_iw', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'a', item: 'fixture_iw_tool_a', count: 1 },
          { id: 's', item: 'fixture_iw_svc', count: 1 },
        ]),
      }),
      { sites: new Set(['site_iw']), recipes: scope },
    );
    expect(withoutMat.executableRecipes.has('fixture_iw_final')).toBe(false);
  });

  it('completes 8-blocker wreck enumeration and emits unproven-vehicle-draw when 9 blockers exceed the draw cap', () => {
    const registry = fresh();
    const { car, wheelItem, bareFit, vehBase, mountId } = fixtureLightVehicleKit(registry);

    putItem(
      registry,
      materialItem('fixture_wdcap_tool', { category: 'tool', tool: { qualities: { fixturewdcap: 1 } } }),
    );
    putItem(registry, materialItem('fixture_wdcap_out'));
    for (let i = 0; i < 9; i++) {
      registry.items.set(`fixture_wdcap_blk_${i}`, {
        ...wheelItem,
        id: `fixture_wdcap_blk_${i}`,
        vehicle: { ...vehBase, mount: undefined, capabilities: ['light'], group: `wdcap_opt_${i}` },
      });
      registry.items.set(`fixture_wdcap_tgt_${i}`, {
        ...wheelItem,
        id: `fixture_wdcap_tgt_${i}`,
        vehicle: { ...vehBase, mount: mountId, capabilities: ['light'], group: `wdcap_keep_${i}` },
      });
    }
    const stateGroups: Record<string, { gone: number }> = {};
    const mustTakeGroups: string[] = [];
    for (let i = 0; i < 9; i++) {
      stateGroups[`wdcap_opt_${i}`] = { gone: 0.5 };
      stateGroups[`wdcap_keep_${i}`] = { gone: 0 };
      mustTakeGroups.push(`wdcap_opt_${i}`);
    }
    putVehicleState(registry, {
      id: 'fixture_wdcap_state',
      severitySwing: 0,
      groups: stateGroups,
      mustTake: mustTakeGroups,
      condition: { mean: 0.8, spread: 0.1 },
      damaged: { share: 0, mean: 0.5, spread: 0.1 },
      fuel: { dry: 1, most: 0 },
      battery: { flat: 1, most: 0 },
      kit: 0,
    });
    const buildBp = (id: string, count: number) => {
      const fittings: typeof car.fittings = [];
      for (let i = 0; i < count; i++) {
        fittings.push(
          {
            ...bareFit,
            id: `tgt_${i}`,
            part: `fixture_wdcap_tgt_${i}`,
            supportedBy: [],
            service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixturewdcap: 1 } },
          },
          {
            ...bareFit,
            id: `blk_${i}`,
            part: `fixture_wdcap_blk_${i}`,
            supportedBy: [`tgt_${i}`],
          },
        );
      }
      putVehicleBlueprint(registry, { ...car, id, fittings });
    };
    buildBp('fixture_wdcap_bp8', 8);
    buildBp('fixture_wdcap_bp9', 9);
    expect(vehicleContentIssues(registry)).toEqual([]);
    putRecipe(
      registry,
      plainRecipe('fixture_wdcap_use_t0', 'fixture_wdcap_out', {
        components: [[{ item: 'fixture_wdcap_tgt_0', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_wdcap_tpl', {
      id: 'fixture_wdcap_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    putValidLayout(
      registry,
      simpleLayout('site_wdcap_8', 'fixture_wdcap_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_wdcap_bp8',
            state: 'fixture_wdcap_state',
            placementKey: 'v8',
            position: [12, 0.5, 12],
            facing: 'n',
          },
        ],
      }),
    );
    putValidLayout(
      registry,
      simpleLayout('site_wdcap_9', 'fixture_wdcap_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_wdcap_bp9',
            state: 'fixture_wdcap_state',
            placementKey: 'v9',
            position: [12, 0.5, 12],
            facing: 'n',
          },
        ],
      }),
    );
    const scope = new Set(['fixture_wdcap_use_t0']);
    const kit = pileKit([{ id: 't', item: 'fixture_wdcap_tool', count: 1 }]);

    const eightRes = checkStartReachability(
      registry,
      minimalStart('wdcap_8', 'site_wdcap_8', { recipes: [...scope], kit }),
      { sites: new Set(['site_wdcap_8']), recipes: scope },
    );
    expect(eightRes.unproven).toEqual([]);
    expect(eightRes.executableRecipes.has('fixture_wdcap_use_t0')).toBe(true);

    const nineRes = checkStartReachability(
      registry,
      minimalStart('wdcap_9', 'site_wdcap_9', { recipes: [...scope], kit }),
      { sites: new Set(['site_wdcap_9']), recipes: scope },
    );
    expect(nineRes.unproven.some((u) => u.code === 'unproven-vehicle-draw')).toBe(true);
  });

  it('preserves original eligible mustTake units carried by an always-gone support', () => {
    const registry = fresh();
    const { car, wheelItem, bareFit, vehBase, mountId } = fixtureLightVehicleKit(registry);

    const makePart = (id: string, group: string, withMount: boolean) => {
      registry.items.set(id, {
        ...wheelItem,
        id,
        vehicle: { ...vehBase, mount: withMount ? mountId : undefined, capabilities: ['light'], group },
      });
    };
    makePart('fixture_mt_sup', 'mtsup', false);
    makePart('fixture_mt_a', 'mtreq', false);
    makePart('fixture_mt_b', 'mtreq', true);
    putItem(registry, materialItem('fixture_mt_tool', { category: 'tool', tool: { qualities: { fixturemtq: 1 } } }));
    putItem(registry, materialItem('fixture_mt_out'));

    putVehicleState(registry, {
      id: 'fixture_mt_state',
      severitySwing: 0,
      groups: { mtsup: { gone: 1 }, mtreq: { gone: 0.1 } },
      mustTake: ['mtreq'],
      condition: { mean: 0.8, spread: 0.1 },
      damaged: { share: 0, mean: 0.5, spread: 0.1 },
      fuel: { dry: 1, most: 0 },
      battery: { flat: 1, most: 0 },
      kit: 0,
    });
    // Only `a` and `b` are eligible in `mustTake`: discarding `a` before mandatory-loss selection would force `b` gone.
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_mt_bp_with_a',
      fittings: [
        { ...bareFit, id: 'sup', part: 'fixture_mt_sup', supportedBy: [] },
        { ...bareFit, id: 'a', part: 'fixture_mt_a', supportedBy: ['sup'] },
        {
          ...bareFit,
          id: 'b',
          part: 'fixture_mt_b',
          supportedBy: [],
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixturemtq: 1 } },
        },
      ],
    });
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_mt_bp_only_b',
      fittings: [
        { ...bareFit, id: 'sup', part: 'fixture_mt_sup', supportedBy: [] },
        {
          ...bareFit,
          id: 'b',
          part: 'fixture_mt_b',
          supportedBy: [],
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixturemtq: 1 } },
        },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);
    putRecipe(
      registry,
      plainRecipe('fixture_mt_use_b', 'fixture_mt_out', {
        components: [[{ item: 'fixture_mt_b', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_mt_tpl', {
      id: 'fixture_mt_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    putValidLayout(
      registry,
      simpleLayout('site_mt_a', 'fixture_mt_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_mt_bp_with_a',
            state: 'fixture_mt_state',
            placementKey: 'vma',
            position: [12, 0.5, 12],
            facing: 'n',
          },
        ],
      }),
    );
    putValidLayout(
      registry,
      simpleLayout('site_mt_b', 'fixture_mt_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_mt_bp_only_b',
            state: 'fixture_mt_state',
            placementKey: 'vmb',
            position: [12, 0.5, 12],
            facing: 'n',
          },
        ],
      }),
    );
    const scope = new Set(['fixture_mt_use_b']);
    const kit = pileKit([{ id: 't', item: 'fixture_mt_tool', count: 1 }]);

    const withA = checkStartReachability(registry, minimalStart('mt_a', 'site_mt_a', { recipes: [...scope], kit }), {
      sites: new Set(['site_mt_a']),
      recipes: scope,
    });
    expect(withA.unproven).toEqual([]);
    // Unit `a` (cascading with `sup`) satisfies mustTake so `b` can stay intact.
    expect(withA.executableRecipes.has('fixture_mt_use_b')).toBe(true);

    // Negative control: removing `a` alone leaves `b` as the sole mustTake candidate, forcing `b` gone despite gone < 1.
    const onlyB = checkStartReachability(registry, minimalStart('mt_b', 'site_mt_b', { recipes: [...scope], kit }), {
      sites: new Set(['site_mt_b']),
      recipes: scope,
    });
    expect(onlyB.executableRecipes.has('fixture_mt_use_b')).toBe(false);
  });

  it('gates stowed cargo, tank fuel, and vacant mount sinks behind tool-gated shut non-opening covers', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    const { car, wheelItem, bareFit: rawBareFit, vehBase: closedVehBase, mountId } = fixtureLightVehicleKit(registry);
    const engineFit = car.fittings.find((f) => baseline.items.get(f.part)!.vehicle!.engine !== undefined)!;
    const engineFuel = baseline.items.get(engineFit.part)!.vehicle!.engine!.fuel;
    const { drive: _noDrive, ...bareFit } = rawBareFit;
    const {
      site: _noEngSite,
      drive: _noEngDrive,
      stowed: _noEngStowed,
      service: _noEngService,
      ...cleanEngineFit
    } = engineFit;
    registry.vehicleMounts.set('fixture_cg_vac_mount', {
      id: 'fixture_cg_vac_mount',
      name: 'fixture_cg_vac_mount',
      capability: 'light',
    });

    registry.items.set('fixture_cg_panel', {
      ...wheelItem,
      id: 'fixture_cg_panel',
      vehicle: { ...closedVehBase, mount: mountId, capabilities: ['light'], group: undefined },
    });
    const seatsOf = (type: string) => baseline.models.get(baseline.items.get(type)?.model ?? '')?.stowage?.seats ?? [];
    const shippedKit = baseline.items.get(
      [...baseline.items.values()].find(
        ({ id, container, vessel }) => !(container || vessel) && seatsOf(id).length > 0,
      )!.id,
    )!;
    const stowSeat = seatsOf(shippedKit.id)[0]!;
    const trayModel = structuredClone(baseline.models.get(wheelItem.model!)!);
    registry.models.set('fixture_cg_tray_model', {
      ...trayModel,
      id: 'fixture_cg_tray_model',
      stowage: {
        slots: [
          {
            id: 'bin',
            accepts: [stowSeat.standard],
            envelope: { min: [0, -1, -1], max: [1, 1, 1] },
            frame: { position: [0.25, 0.5, 0.75], normal: [0, 0, 1], up: [0, 1, 0] },
          },
        ],
      },
    });
    registry.items.set('fixture_cg_tray', {
      ...wheelItem,
      id: 'fixture_cg_tray',
      model: 'fixture_cg_tray_model',
      container: {
        pockets: [{ name: 'Tray bin', layout: 'pile', slot: 'bin', handlingSimSeconds: simSeconds(1) }],
      },
      vehicle: { ...closedVehBase, mount: undefined, capabilities: ['light'], group: undefined },
    });
    registry.items.set('fixture_cg_tank', {
      ...wheelItem,
      id: 'fixture_cg_tank',
      vehicle: { ...closedVehBase, mount: undefined, capabilities: ['fuel'], group: undefined },
      vessel: {
        capacityMicrolitres: 1000,
        accepts: [engineFuel],
        initialContents: { kind: 'empty' },
        pour: { incrementMicrolitres: 1, microlitresPerSimSecond: 100 },
      },
    });
    registry.items.set('fixture_cg_spare', {
      ...wheelItem,
      id: 'fixture_cg_spare',
      vehicle: { ...closedVehBase, mount: 'fixture_cg_vac_mount', capabilities: ['light'], group: undefined },
    });
    putItem(registry, materialItem('fixture_cg_cargo', { model: shippedKit.model }));
    putItem(
      registry,
      materialItem('fixture_cg_cover_tool', { category: 'tool', tool: { qualities: { fixturecgcov: 1 } } }),
    );
    putItem(
      registry,
      materialItem('fixture_cg_vac_tool', { category: 'tool', tool: { qualities: { fixturecgvac: 1 } } }),
    );
    putItem(registry, materialItem('fixture_cg_train_out'));
    putItem(registry, materialItem('fixture_cg_out'));

    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_cg_bp',
      fittings: [
        { ...cleanEngineFit, id: 'eng', supportedBy: [] },
        {
          ...bareFit,
          id: 'cover',
          part: 'fixture_cg_panel',
          supportedBy: [],
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixturecgcov: 1 } },
        },
        {
          ...bareFit,
          id: 'tray',
          part: 'fixture_cg_tray',
          supportedBy: [],
          behind: 'cover',
          stowed: { bin: 'fixture_cg_cargo' },
        },
        {
          ...bareFit,
          id: 'tank',
          part: 'fixture_cg_tank',
          supportedBy: [],
          behind: 'cover',
        },
        {
          ...bareFit,
          id: 'vac_site',
          part: 'fixture_cg_spare',
          supportedBy: [],
          behind: 'cover',
          service: { mount: 'fixture_cg_vac_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturecgvac: 1 } },
        },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);
    putRecipe(
      registry,
      plainRecipe('fixture_cg_train', 'fixture_cg_train_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_cg_cargo', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cg_use_cargo_0', 'fixture_cg_out', {
        components: [[{ item: 'fixture_cg_cargo', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cg_use_fuel_0', 'fixture_cg_out', {
        components: [[{ liquid: engineFuel, volumeMicrolitres: 100 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cg_use_fuel_1', 'fixture_cg_out', {
        skills: { crafting: 1 },
        components: [[{ liquid: engineFuel, volumeMicrolitres: 100 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cg_use_cargo_1', 'fixture_cg_out', {
        skills: { crafting: 1 },
        components: [[{ item: 'fixture_cg_cargo', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_cg_tpl', {
      id: 'fixture_cg_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    putValidLayout(
      registry,
      simpleLayout('site_cg_1', 'fixture_cg_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_cg_bp',
            placementKey: 'vcg1',
            position: [12, 0.5, 12],
            facing: 'n',
            removed: ['vac_site'],
            liquids: { tank: { liquid: engineFuel, volumeMicrolitres: 500 } },
          },
        ],
      }),
    );
    putValidLayout(
      registry,
      simpleLayout('site_cg_2', 'fixture_cg_tpl', {
        bounds: { x0: 0, z0: 0, x1: 32, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_cg_bp',
            placementKey: 'vcg1',
            position: [10, 0.5, 12],
            facing: 'n',
            removed: ['vac_site'],
            liquids: { tank: { liquid: engineFuel, volumeMicrolitres: 500 } },
          },
          {
            blueprint: 'fixture_cg_bp',
            placementKey: 'vcg2',
            position: [18, 0.5, 12],
            facing: 'n',
            removed: ['vac_site'],
            liquids: { tank: { liquid: engineFuel, volumeMicrolitres: 500 } },
          },
        ],
      }),
    );
    const scope = new Set([
      'fixture_cg_train',
      'fixture_cg_use_cargo_0',
      'fixture_cg_use_fuel_0',
      'fixture_cg_use_fuel_1',
      'fixture_cg_use_cargo_1',
    ]);

    // Without cover tool: shut non-opening cover blocks cargo, fuel, training, and vacant mount sink.
    const noCoverTool = checkStartReachability(
      registry,
      minimalStart('cg_no_tool', 'site_cg_1', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'sp', item: 'fixture_cg_spare', count: 1 },
          { id: 'vt', item: 'fixture_cg_vac_tool', count: 1 },
        ]),
      }),
      { sites: new Set(['site_cg_1']), recipes: scope },
    );
    expect(noCoverTool.unproven).toEqual([]);
    expect(noCoverTool.executableRecipes.has('fixture_cg_use_cargo_0')).toBe(false);
    expect(noCoverTool.executableRecipes.has('fixture_cg_use_fuel_0')).toBe(false);
    expect(noCoverTool.executableRecipes.has('fixture_cg_use_fuel_1')).toBe(false);
    expect(checkSourceSinkLints(registry, noCoverTool, { recipes: scope }).map(({ path }) => path)).toContain(
      'items:fixture_cg_spare',
    );

    // With cover tool on 1 vehicle: cargo + fuel unlock, training consumes the 1 cargo so fuel_1 passes while cargo_1 fails, and vacant mount sink clears.
    const withCoverTool1 = checkStartReachability(
      registry,
      minimalStart('cg_tool_1', 'site_cg_1', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'sp', item: 'fixture_cg_spare', count: 1 },
          { id: 'vt', item: 'fixture_cg_vac_tool', count: 1 },
          { id: 'ct', item: 'fixture_cg_cover_tool', count: 1 },
        ]),
      }),
      { sites: new Set(['site_cg_1']), recipes: scope },
    );
    expect(withCoverTool1.unproven).toEqual([]);
    expect(withCoverTool1.executableRecipes.has('fixture_cg_use_cargo_0')).toBe(true);
    expect(withCoverTool1.executableRecipes.has('fixture_cg_use_fuel_0')).toBe(true);
    expect(withCoverTool1.executableRecipes.has('fixture_cg_use_fuel_1')).toBe(true);
    expect(withCoverTool1.executableRecipes.has('fixture_cg_use_cargo_1')).toBe(false);
    expect(checkSourceSinkLints(registry, withCoverTool1, { recipes: scope }).map(({ path }) => path)).not.toContain(
      'items:fixture_cg_spare',
    );

    // With cover tool on 2 vehicles: cargo_1 also passes.
    const withCoverTool2 = checkStartReachability(
      registry,
      minimalStart('cg_tool_2', 'site_cg_2', {
        recipes: [...scope],
        kit: pileKit([{ id: 'ct', item: 'fixture_cg_cover_tool', count: 1 }]),
      }),
      { sites: new Set(['site_cg_2']), recipes: scope },
    );
    expect(withCoverTool2.unproven).toEqual([]);
    expect(withCoverTool2.executableRecipes.has('fixture_cg_use_cargo_1')).toBe(true);
  });

  it('preserves prerequisite vehicle blocker peels during exact skill-search fallback when the blocker part is outside the item cone', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    const { car, wheelItem, bareFit, vehBase, mountId } = fixtureLightVehicleKit(registry);

    registry.items.set('fixture_dom_upper', {
      ...wheelItem,
      id: 'fixture_dom_upper',
      vehicle: { ...vehBase, mount: mountId, capabilities: ['light'], group: undefined },
    });
    registry.items.set('fixture_dom_lower', {
      ...wheelItem,
      id: 'fixture_dom_lower',
      vehicle: {
        ...vehBase,
        mount: mountId,
        capabilities: ['light'],
        group: undefined,
        sites: { upper: 'Upper slot' },
      },
    });
    putItem(registry, materialItem('fixture_dom_shared'));
    putItem(registry, materialItem('fixture_dom_tu', { category: 'tool', tool: { qualities: { fixturedomu: 1 } } }));
    putItem(registry, materialItem('fixture_dom_tl', { category: 'tool', tool: { qualities: { fixturedoml: 1 } } }));
    putItem(registry, materialItem('fixture_dom_train_out'));
    putItem(registry, materialItem('fixture_dom_out'));

    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_dom_bp',
      fittings: [
        {
          ...bareFit,
          id: 'lower',
          part: 'fixture_dom_lower',
          supportedBy: [],
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixturedoml: 1 } },
        },
        {
          ...bareFit,
          id: 'upper',
          part: 'fixture_dom_upper',
          supportedBy: ['lower'],
          site: { provider: 'fixture_dom_lower', key: 'upper' },
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixturedomu: 1 } },
        },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);
    // Greedy training consumes fixture_dom_shared, forcing exact-search fallback onto the peel path whose upper part is unused.
    putRecipe(
      registry,
      plainRecipe('fixture_dom_train_greedy', 'fixture_dom_train_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_dom_shared', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_dom_train_peel', 'fixture_dom_train_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_dom_lower', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_dom_target', 'fixture_dom_out', {
        skills: { crafting: 1 },
        components: [[{ item: 'fixture_dom_shared', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_dom_tpl', {
      id: 'fixture_dom_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    putValidLayout(
      registry,
      simpleLayout('site_dom', 'fixture_dom_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [{ blueprint: 'fixture_dom_bp', placementKey: 'vdom', position: [12, 0.5, 12], facing: 'n' }],
      }),
    );
    const scope = new Set(['fixture_dom_train_greedy', 'fixture_dom_train_peel', 'fixture_dom_target']);

    const bothTools = checkStartReachability(
      registry,
      minimalStart('dom_yes', 'site_dom', {
        recipes: [...scope],
        kit: pileKit([
          { id: 's', item: 'fixture_dom_shared', count: 1 },
          { id: 'tu', item: 'fixture_dom_tu', count: 1 },
          { id: 'tl', item: 'fixture_dom_tl', count: 1 },
        ]),
      }),
      { sites: new Set(['site_dom']), recipes: scope },
    );
    expect(bothTools.unproven).toEqual([]);
    expect(bothTools.executableRecipes.has('fixture_dom_target')).toBe(true);

    const noUpperTool = checkStartReachability(
      registry,
      minimalStart('dom_no', 'site_dom', {
        recipes: [...scope],
        kit: pileKit([
          { id: 's', item: 'fixture_dom_shared', count: 1 },
          { id: 'tl', item: 'fixture_dom_tl', count: 1 },
        ]),
      }),
      { sites: new Set(['site_dom']), recipes: scope },
    );
    expect(noUpperTool.executableRecipes.has('fixture_dom_target')).toBe(false);
  });

  it('disables a generator whose required housing slot was stripped during finite training even when the final recipe omits that part', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    putItem(registry, materialItem('fixture_strip_fuse'));
    putItem(registry, materialItem('fixture_strip_train_out'));
    putItem(registry, materialItem('fixture_strip_out'));
    putPowerDevice(registry, { id: 'fixture_strip_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_strip_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_strip_bp', {
      id: 'fixture_strip_bp',
      slots: [
        {
          id: 'fuse',
          name: 'fuse',
          accepts: ['fixture_strip_fuse'],
          initial: { item: 'fixture_strip_fuse', condition: [1, 1] },
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_strip_gen',
      takeApart: { parts: 'fixture_strip_bp' },
      power: {
        device: 'fixture_strip_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'fuse', parts: ['fixture_strip_fuse'] }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_strip_mill',
      workstation: { id: 'fixture_strip_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_strip_mdev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_strip_train', 'fixture_strip_train_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_strip_fuse', count: 1 }]],
      }),
    );
    // Final recipe uses the powered mill but does not extract fixture_strip_fuse itself.
    putRecipe(
      registry,
      plainRecipe('fixture_strip_final', 'fixture_strip_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 1 },
        workstation: 'fixture_strip_ws',
      }),
    );
    registry.templates.set('fixture_strip_1_tpl', {
      id: 'fixture_strip_1_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_strip_gen' }, M: { furniture: 'fixture_strip_mill' } },
    });
    registry.templates.set('fixture_strip_g_tpl', {
      id: 'fixture_strip_g_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['G']],
      palette: { G: { furniture: 'fixture_strip_gen' } },
    });
    registry.layouts.set('site_strip_1', simpleLayout('site_strip_1', 'fixture_strip_1_tpl'));
    registry.layouts.set('site_strip_2', {
      ...simpleLayout('site_strip_2', 'fixture_strip_1_tpl'),
      buildings: [
        { template: 'fixture_strip_1_tpl', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_strip_g_tpl', position: [5, 0, 1], rotation: 0 },
      ],
    });
    const scope = new Set(['fixture_strip_train', 'fixture_strip_final']);

    const oneGen = checkStartReachability(registry, minimalStart('strip_1', 'site_strip_1', { recipes: [...scope] }), {
      sites: new Set(['site_strip_1']),
      recipes: scope,
    });
    expect(oneGen.unproven).toEqual([]);
    expect(oneGen.executableRecipes.has('fixture_strip_final')).toBe(false);

    const twoGens = checkStartReachability(registry, minimalStart('strip_2', 'site_strip_2', { recipes: [...scope] }), {
      sites: new Set(['site_strip_2']),
      recipes: scope,
    });
    expect(twoGens.unproven).toEqual([]);
    expect(twoGens.executableRecipes.has('fixture_strip_final')).toBe(true);
  });

  it('clamps consumable cell bins when service repairs install a charged cell and rejects invalidated deferred cell reservations', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    putItem(
      registry,
      materialItem('fixture_sc_cell', {
        consumable: { capacity: 100, rechargeable: { microjoulesPerCharge: 1000 } },
      }),
    );
    // 6 min @ 600/h = 60 charge per craft.
    putItem(
      registry,
      materialItem('fixture_sc_drill', {
        category: 'tool',
        tool: { qualities: { fixturesca: 1 } },
        consumableSlot: {
          accepts: ['fixture_sc_cell'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(600),
        },
      }),
    );
    putItem(registry, materialItem('fixture_sc_train_out'));
    putItem(registry, materialItem('fixture_sc_out'));
    putPowerDevice(registry, { id: 'fixture_sc_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_sc_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_sc_bp', {
      id: 'fixture_sc_bp',
      slots: [
        {
          id: 'cell',
          name: 'cell',
          accepts: ['fixture_sc_cell'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sc_gen',
      takeApart: { parts: 'fixture_sc_bp' },
      power: {
        device: 'fixture_sc_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'cell', parts: ['fixture_sc_cell'], critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sc_qbench',
      workstation: { id: 'fixture_sc_qws', qualities: { fixturescz: 1 }, workFactorBonus: 0 },
      power: { device: 'fixture_sc_mdev', fuelLitres: 0, enabled: false },
    });
    // Subtest A: training installs 1 cell in fixture_sc_gen AND drains 60 charge from remaining cell;
    // final job drains another 60 charge -> requires 3 cells total (1 installed + 2 for 120 charge), not 2.
    putRecipe(
      registry,
      plainRecipe('fixture_sc_train', 'fixture_sc_train_out', {
        timeGameMinutes: gameMinutes(6),
        skills: { crafting: 0 },
        qualities: { fixturesca: 1, fixturescz: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_sc_final', 'fixture_sc_out', {
        timeGameMinutes: gameMinutes(6),
        skills: { crafting: 1 },
        qualities: { fixturesca: 1 },
      }),
    );
    // Subtest B: single craft declares drill quality (fixturesca) BEFORE quality-machine service repair (fixturescz).
    putRecipe(
      registry,
      plainRecipe('fixture_sc_single_0', 'fixture_sc_out', {
        timeGameMinutes: gameMinutes(6),
        qualities: { fixturesca: 1, fixturescz: 1 },
      }),
    );
    registry.templates.set('fixture_sc_tpl', {
      id: 'fixture_sc_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GQ']],
      palette: { G: { furniture: 'fixture_sc_gen' }, Q: { furniture: 'fixture_sc_qbench' } },
    });
    registry.layouts.set('site_sc', simpleLayout('site_sc', 'fixture_sc_tpl'));
    const scope = new Set(['fixture_sc_train', 'fixture_sc_final', 'fixture_sc_single_0']);

    const oneCell = checkStartReachability(
      registry,
      minimalStart('sc_1', 'site_sc', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'd', item: 'fixture_sc_drill', count: 1 },
          { id: 'c', item: 'fixture_sc_cell', count: 1 },
        ]),
      }),
      { sites: new Set(['site_sc']), recipes: scope },
    );
    expect(oneCell.unproven).toEqual([]);
    expect(oneCell.executableRecipes.has('fixture_sc_single_0')).toBe(false);
    expect(oneCell.executableRecipes.has('fixture_sc_final')).toBe(false);

    const twoCells = checkStartReachability(
      registry,
      minimalStart('sc_2', 'site_sc', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'd', item: 'fixture_sc_drill', count: 1 },
          { id: 'c', item: 'fixture_sc_cell', count: 2 },
        ]),
      }),
      { sites: new Set(['site_sc']), recipes: scope },
    );
    expect(twoCells.unproven).toEqual([]);
    expect(twoCells.executableRecipes.has('fixture_sc_single_0')).toBe(true);
    expect(twoCells.executableRecipes.has('fixture_sc_final')).toBe(false);

    const threeCells = checkStartReachability(
      registry,
      minimalStart('sc_3', 'site_sc', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'd', item: 'fixture_sc_drill', count: 1 },
          { id: 'c', item: 'fixture_sc_cell', count: 3 },
        ]),
      }),
      { sites: new Set(['site_sc']), recipes: scope },
    );
    expect(threeCells.unproven).toEqual([]);
    expect(threeCells.executableRecipes.has('fixture_sc_final')).toBe(true);
  });

  it('preserves extracted housing part condition for minimum-condition service gates and item repair targets', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    const topBand = [...registry.inventory.values()]
      .find((i) => i.capability === 'player')!
      .conditionBands.at(-1)!.word;
    putItem(registry, materialItem('fixture_hc_fuse'));
    putItem(registry, materialItem('fixture_hc_patch'));
    putItem(registry, materialItem('fixture_hc_token'));
    putItem(registry, materialItem('fixture_hc_train_out'));
    putItem(registry, materialItem('fixture_hc_out'));
    putPowerDevice(registry, { id: 'fixture_hc_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_hc_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_hc_donor_bp', {
      id: 'fixture_hc_donor_bp',
      slots: [
        {
          id: 'fuse',
          name: 'fuse',
          accepts: ['fixture_hc_fuse'],
          initial: { item: 'fixture_hc_fuse', condition: [0.2, 0.2] },
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    registry.partBlueprints.set('fixture_hc_gen_bp', {
      id: 'fixture_hc_gen_bp',
      slots: [
        {
          id: 'fuse',
          name: 'fuse',
          accepts: ['fixture_hc_fuse'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_hc_donor',
      takeApart: { parts: 'fixture_hc_donor_bp' },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_hc_gen',
      takeApart: { parts: 'fixture_hc_gen_bp' },
      power: {
        device: 'fixture_hc_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'fuse', parts: ['fixture_hc_fuse'], minimum: 0.8, critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_hc_mill',
      workstation: { id: 'fixture_hc_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_hc_mdev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_hc_job0', 'fixture_hc_out', {
        timeGameMinutes: gameMinutes(5),
        workstation: 'fixture_hc_ws',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_hc_train', 'fixture_hc_train_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        workstation: 'fixture_hc_ws',
        components: [[{ item: 'fixture_hc_token', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_hc_job1', 'fixture_hc_out', {
        skills: { crafting: 1 },
        components: [[{ item: 'fixture_hc_token', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_hc_tpl', {
      id: 'fixture_hc_tpl',
      lootContext: fixtureLootContext(),
      size: [3, 1, 1],
      layers: [['DGM']],
      palette: {
        D: { furniture: 'fixture_hc_donor' },
        G: { furniture: 'fixture_hc_gen' },
        M: { furniture: 'fixture_hc_mill' },
      },
    });
    registry.layouts.set('site_hc', simpleLayout('site_hc', 'fixture_hc_tpl'));
    const noRepairScope = new Set(['fixture_hc_job0', 'fixture_hc_train', 'fixture_hc_job1']);

    // Without a repair recipe, the donor housing's 0.2-condition fuse fails the generator's minimum: 0.8 requirement.
    const noRepair = checkStartReachability(
      registry,
      minimalStart('hc_no_rep', 'site_hc', {
        recipes: [...noRepairScope],
        kit: pileKit([{ id: 't', item: 'fixture_hc_token', count: 2 }]),
      }),
      { sites: new Set(['site_hc']), recipes: noRepairScope },
    );
    expect(noRepair.unproven).toEqual([]);
    expect(noRepair.executableRecipes.has('fixture_hc_job0')).toBe(false);
    expect(noRepair.executableRecipes.has('fixture_hc_job1')).toBe(false);

    // Adding an item repair recipe allows repairing the worn housing fuse up to >= 0.8 before installing it.
    putRecipe(
      registry,
      plainRecipe('fixture_hc_repair_fuse', 'fixture_hc_fuse', {
        kind: 'repair',
        repair: { amount: 0.8, perSkill: 0, skill: 'crafting', ceiling: topBand },
        timeGameMinutes: gameMinutes(1),
        components: [[{ item: 'fixture_hc_patch', count: 1 }]],
      }),
    );
    const withRepairScope = new Set([...noRepairScope, 'fixture_hc_repair_fuse']);

    const repairNoPatch = checkStartReachability(
      registry,
      minimalStart('hc_rep_nopatch', 'site_hc', {
        recipes: [...withRepairScope],
        kit: pileKit([{ id: 't', item: 'fixture_hc_token', count: 2 }]),
      }),
      { sites: new Set(['site_hc']), recipes: withRepairScope },
    );
    expect(repairNoPatch.executableRecipes.has('fixture_hc_job0')).toBe(false);
    expect(repairNoPatch.executableRecipes.has('fixture_hc_job1')).toBe(false);

    const repairOneToken = checkStartReachability(
      registry,
      minimalStart('hc_rep_1t', 'site_hc', {
        recipes: [...withRepairScope],
        kit: pileKit([
          { id: 'p', item: 'fixture_hc_patch', count: 1 },
          { id: 't', item: 'fixture_hc_token', count: 1 },
        ]),
      }),
      { sites: new Set(['site_hc']), recipes: withRepairScope },
    );
    expect(repairOneToken.unproven).toEqual([]);
    expect(repairOneToken.executableRecipes.has('fixture_hc_repair_fuse')).toBe(true);
    expect(repairOneToken.executableRecipes.has('fixture_hc_job0')).toBe(true);
    // Competing residual control: training consumes the sole token.
    expect(repairOneToken.executableRecipes.has('fixture_hc_job1')).toBe(false);

    const repairTwoTokens = checkStartReachability(
      registry,
      minimalStart('hc_rep_2t', 'site_hc', {
        recipes: [...withRepairScope],
        kit: pileKit([
          { id: 'p', item: 'fixture_hc_patch', count: 1 },
          { id: 't', item: 'fixture_hc_token', count: 2 },
        ]),
      }),
      { sites: new Set(['site_hc']), recipes: withRepairScope },
    );
    expect(repairTwoTokens.unproven).toEqual([]);
    expect(repairTwoTokens.executableRecipes.has('fixture_hc_job1')).toBe(true);
  });

  it('rounds rechargeable-cell expenditures up to integer microjoules in both constructive and skill solvers', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    putItem(
      registry,
      materialItem('fixture_uj_cell_1', {
        consumable: { capacity: 1, rechargeable: { microjoulesPerCharge: 1 } },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_uj_cell_2', {
        consumable: { capacity: 1, rechargeable: { microjoulesPerCharge: 2 } },
      }),
    );
    // 5 min @ 6/h = 0.5 charge: ceil(0.5 * 1) = 1 uJ (depletes cell_1 in 1 craft), ceil(0.5 * 2) = 1 uJ (2 crafts on cell_2).
    putItem(
      registry,
      materialItem('fixture_uj_tool', {
        category: 'tool',
        tool: { qualities: { fixtureujq: 1 } },
        consumableSlot: {
          accepts: ['fixture_uj_cell_1', 'fixture_uj_cell_2'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(6),
        },
      }),
    );
    putItem(registry, materialItem('fixture_uj_mid'));
    putItem(registry, materialItem('fixture_uj_out'));
    putRecipe(
      registry,
      plainRecipe('fixture_uj_step1', 'fixture_uj_mid', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        qualities: { fixtureujq: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_uj_step2', 'fixture_uj_out', {
        timeGameMinutes: gameMinutes(5),
        qualities: { fixtureujq: 1 },
        components: [[{ item: 'fixture_uj_mid', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_uj_job1', 'fixture_uj_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 1 },
        qualities: { fixtureujq: 1 },
      }),
    );
    registry.templates.set('fixture_uj_tpl', {
      id: 'fixture_uj_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    registry.layouts.set('site_uj', simpleLayout('site_uj', 'fixture_uj_tpl'));
    const scope = new Set(['fixture_uj_step1', 'fixture_uj_step2', 'fixture_uj_job1']);

    const oneMicrojoule = checkStartReachability(
      registry,
      minimalStart('uj_1', 'site_uj', {
        recipes: [...scope],
        kit: pileKit([
          { id: 't', item: 'fixture_uj_tool', count: 1 },
          { id: 'c', item: 'fixture_uj_cell_1', count: 1 },
        ]),
      }),
      { sites: new Set(['site_uj']), recipes: scope },
    );
    expect(oneMicrojoule.unproven).toEqual([]);
    expect(oneMicrojoule.executableRecipes.has('fixture_uj_step1')).toBe(true);
    expect(oneMicrojoule.executableRecipes.has('fixture_uj_step2')).toBe(false);
    expect(oneMicrojoule.executableRecipes.has('fixture_uj_job1')).toBe(false);

    const twoMicrojoules = checkStartReachability(
      registry,
      minimalStart('uj_2', 'site_uj', {
        recipes: [...scope],
        kit: pileKit([
          { id: 't', item: 'fixture_uj_tool', count: 1 },
          { id: 'c', item: 'fixture_uj_cell_2', count: 1 },
        ]),
      }),
      { sites: new Set(['site_uj']), recipes: scope },
    );
    expect(twoMicrojoules.unproven).toEqual([]);
    expect(twoMicrojoules.executableRecipes.has('fixture_uj_step1')).toBe(true);
    expect(twoMicrojoules.executableRecipes.has('fixture_uj_step2')).toBe(true);
    expect(twoMicrojoules.executableRecipes.has('fixture_uj_job1')).toBe(true);
  });

  it('seeds contested producers for cross-witness cable and service-part deficits', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_cw_out'));
    putItem(registry, materialItem('fixture_cw_copper'));
    putItem(registry, materialItem('fixture_cw_part'));
    putItem(registry, materialItem('fixture_cw_ore'));
    putPowerDevice(registry, { id: 'fixture_cw_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 500 });
    putPowerDevice(registry, { id: 'fixture_cw_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });

    // Subtest A: primary mill needs 1 bridge cable, independent quality bench needs 1 replacement cable;
    // starting with 1 cable + contested recipe producing a 2nd cable.
    registry.partBlueprints.set('fixture_cw_cab_bp', {
      id: 'fixture_cw_cab_bp',
      slots: [
        {
          id: 'lead',
          name: 'lead',
          accepts: ['power_cable'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cw_gen',
      power: { device: 'fixture_cw_gdev', fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cw_mill',
      workstation: { id: 'fixture_cw_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_cw_mdev', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cw_qgen',
      takeApart: { parts: 'fixture_cw_cab_bp' },
      power: {
        device: 'fixture_cw_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'lead', parts: ['power_cable'], critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cw_qbench',
      workstation: { id: 'fixture_cw_qws', qualities: { fixturecwq: 1 }, workFactorBonus: 0 },
      power: { device: 'fixture_cw_mdev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_cw_make_cable', 'power_cable', {
        components: [[{ item: 'fixture_cw_copper', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cw_cab_job', 'fixture_cw_out', {
        timeGameMinutes: gameMinutes(5),
        workstation: 'fixture_cw_ws',
        qualities: { fixturecwq: 1 },
      }),
    );
    registry.templates.set('fixture_cw_g_tpl', {
      id: 'fixture_cw_g_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['G']],
      palette: { G: { furniture: 'fixture_cw_gen' } },
    });
    registry.templates.set('fixture_cw_q_tpl', {
      id: 'fixture_cw_q_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['BQ']],
      palette: { B: { furniture: 'fixture_cw_qgen' }, Q: { furniture: 'fixture_cw_qbench' } },
    });
    registry.templates.set('fixture_cw_m_tpl', {
      id: 'fixture_cw_m_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['M']],
      palette: { M: { furniture: 'fixture_cw_mill' } },
    });
    registry.layouts.set('site_cw_cab', {
      ...simpleLayout('site_cw_cab', 'fixture_cw_g_tpl'),
      buildings: [
        { template: 'fixture_cw_g_tpl', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_cw_q_tpl', position: [3, 0, 1], rotation: 0 },
        { template: 'fixture_cw_m_tpl', position: [6, 0, 1], rotation: 0, wired: false },
      ],
    });
    const cabScope = new Set(['fixture_cw_make_cable', 'fixture_cw_cab_job']);

    const cabWithProducer = checkStartReachability(
      registry,
      minimalStart('cw_cab_yes', 'site_cw_cab', {
        recipes: [...cabScope],
        kit: pileKit([
          { id: 'c1', item: 'power_cable', count: 1 },
          { id: 'cu', item: 'fixture_cw_copper', count: 1 },
        ]),
      }),
      { sites: new Set(['site_cw_cab']), recipes: cabScope },
    );
    expect(cabWithProducer.unproven).toEqual([]);
    expect(cabWithProducer.executableRecipes.has('fixture_cw_cab_job')).toBe(true);

    const cabNoProducer = checkStartReachability(
      registry,
      minimalStart('cw_cab_no', 'site_cw_cab', {
        recipes: [...cabScope],
        kit: pileKit([{ id: 'c1', item: 'power_cable', count: 1 }]),
      }),
      { sites: new Set(['site_cw_cab']), recipes: cabScope },
    );
    expect(cabNoProducer.executableRecipes.has('fixture_cw_cab_job')).toBe(false);

    // Subtest B: two distinct broken generators competing for 1 service replacement part + contested producer.
    registry.partBlueprints.set('fixture_cw_part_bp', {
      id: 'fixture_cw_part_bp',
      slots: [
        {
          id: 'core',
          name: 'core',
          accepts: ['fixture_cw_part'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cw_pgen',
      takeApart: { parts: 'fixture_cw_part_bp' },
      power: {
        device: 'fixture_cw_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'core', parts: ['fixture_cw_part'], critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cw_pmill',
      workstation: { id: 'fixture_cw_pws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_cw_mdev', fuelLitres: 0, enabled: false },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cw_pqbench',
      workstation: { id: 'fixture_cw_pqws', qualities: { fixturecwpq: 1 }, workFactorBonus: 0 },
      power: { device: 'fixture_cw_mdev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_cw_make_part', 'fixture_cw_part', {
        components: [[{ item: 'fixture_cw_ore', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cw_part_job', 'fixture_cw_out', {
        timeGameMinutes: gameMinutes(5),
        workstation: 'fixture_cw_pws',
        qualities: { fixturecwpq: 1 },
      }),
    );
    registry.templates.set('fixture_cw_pm_tpl', {
      id: 'fixture_cw_pm_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_cw_pgen' }, M: { furniture: 'fixture_cw_pmill' } },
    });
    registry.templates.set('fixture_cw_pq_tpl', {
      id: 'fixture_cw_pq_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GQ']],
      palette: { G: { furniture: 'fixture_cw_pgen' }, Q: { furniture: 'fixture_cw_pqbench' } },
    });
    registry.layouts.set('site_cw_part', {
      ...simpleLayout('site_cw_part', 'fixture_cw_pm_tpl'),
      buildings: [
        { template: 'fixture_cw_pm_tpl', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_cw_pq_tpl', position: [4, 0, 1], rotation: 0 },
      ],
    });
    const partScope = new Set(['fixture_cw_make_part', 'fixture_cw_part_job']);

    const partWithProducer = checkStartReachability(
      registry,
      minimalStart('cw_part_yes', 'site_cw_part', {
        recipes: [...partScope],
        kit: pileKit([
          { id: 'p1', item: 'fixture_cw_part', count: 1 },
          { id: 'o1', item: 'fixture_cw_ore', count: 1 },
        ]),
      }),
      { sites: new Set(['site_cw_part']), recipes: partScope },
    );
    expect(partWithProducer.unproven).toEqual([]);
    expect(partWithProducer.executableRecipes.has('fixture_cw_part_job')).toBe(true);

    const partNoProducer = checkStartReachability(
      registry,
      minimalStart('cw_part_no', 'site_cw_part', {
        recipes: [...partScope],
        kit: pileKit([{ id: 'p1', item: 'fixture_cw_part', count: 1 }]),
      }),
      { sites: new Set(['site_cw_part']), recipes: partScope },
    );
    expect(partNoProducer.executableRecipes.has('fixture_cw_part_job')).toBe(false);
  });

  it('prevents repair recipes from consuming their own damaged target during machine activation and explores alternative witnesses', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    const topBand = [...registry.inventory.values()]
      .find((i) => i.capability === 'player')!
      .conditionBands.at(-1)!.word;
    putItem(registry, materialItem('fixture_rt_fuse'));
    putItem(registry, materialItem('fixture_rt_out'));
    putPowerDevice(registry, { id: 'fixture_rt_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_rt_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_rt_gen_bp', {
      id: 'fixture_rt_gen_bp',
      slots: [
        {
          id: 'fuse',
          name: 'fuse',
          accepts: ['fixture_rt_fuse'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_rt_broken_gen',
      takeApart: { parts: 'fixture_rt_gen_bp' },
      power: {
        device: 'fixture_rt_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'fuse', parts: ['fixture_rt_fuse'], minimum: 0.5, critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_rt_intact_gen',
      power: { device: 'fixture_rt_gdev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_rt_mill',
      workstation: { id: 'fixture_rt_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_rt_mdev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_rt_repair', 'fixture_rt_fuse', {
        kind: 'repair',
        repair: { amount: 0.4, perSkill: 0, skill: 'crafting', ceiling: topBand },
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        workstation: 'fixture_rt_ws',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_rt_job1', 'fixture_rt_out', {
        skills: { crafting: 1 },
      }),
    );
    registry.templates.set('fixture_rt_broken_tpl', {
      id: 'fixture_rt_broken_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_rt_broken_gen' }, M: { furniture: 'fixture_rt_mill' } },
    });
    registry.templates.set('fixture_rt_intact_tpl', {
      id: 'fixture_rt_intact_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_rt_intact_gen' }, M: { furniture: 'fixture_rt_mill' } },
    });
    registry.layouts.set('site_rt_broken', simpleLayout('site_rt_broken', 'fixture_rt_broken_tpl'));
    registry.layouts.set('site_rt_alt', {
      ...simpleLayout('site_rt_alt', 'fixture_rt_broken_tpl'),
      buildings: [
        { template: 'fixture_rt_broken_tpl', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_rt_intact_tpl', position: [4, 0, 1], rotation: 0 },
      ],
    });
    const scope = new Set(['fixture_rt_repair', 'fixture_rt_job1']);

    // One 0.6-condition fuse + broken generator: installing it leaves no loose repair target.
    const oneFuseBroken = checkStartReachability(
      registry,
      minimalStart('rt_1_broken', 'site_rt_broken', {
        recipes: [...scope],
        kit: pileKit([{ id: 'f1', item: 'fixture_rt_fuse', count: 1, condition: 0.6 }]),
      }),
      { sites: new Set(['site_rt_broken']), recipes: scope },
    );
    expect(oneFuseBroken.unproven).toEqual([]);
    expect(oneFuseBroken.executableRecipes.has('fixture_rt_repair')).toBe(false);
    expect(oneFuseBroken.executableRecipes.has('fixture_rt_job1')).toBe(false);

    // Two 0.6-condition fuses + broken generator: one activates the generator, the second is repaired.
    const twoFusesBroken = checkStartReachability(
      registry,
      minimalStart('rt_2_broken', 'site_rt_broken', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'f1', item: 'fixture_rt_fuse', count: 1, condition: 0.6 },
          { id: 'f2', item: 'fixture_rt_fuse', count: 1, condition: 0.6 },
        ]),
      }),
      { sites: new Set(['site_rt_broken']), recipes: scope },
    );
    expect(twoFusesBroken.unproven).toEqual([]);
    expect(twoFusesBroken.executableRecipes.has('fixture_rt_repair')).toBe(true);
    expect(twoFusesBroken.executableRecipes.has('fixture_rt_job1')).toBe(true);

    // One 0.6-condition fuse + one pristine fuse: installing the pristine fuse preserves the damaged repair target.
    const pristineAndDamagedBroken = checkStartReachability(
      registry,
      minimalStart('rt_pristine_and_dmg_broken', 'site_rt_broken', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'f1', item: 'fixture_rt_fuse', count: 1, condition: 0.6 },
          { id: 'f2', item: 'fixture_rt_fuse', count: 1, condition: 1 },
        ]),
      }),
      { sites: new Set(['site_rt_broken']), recipes: scope },
    );
    expect(pristineAndDamagedBroken.unproven).toEqual([]);
    expect(pristineAndDamagedBroken.executableRecipes.has('fixture_rt_repair')).toBe(true);
    expect(pristineAndDamagedBroken.executableRecipes.has('fixture_rt_job1')).toBe(true);

    // One 0.6-condition fuse + alternative intact power witness: repair keeps its target loose.
    const oneFuseAlt = checkStartReachability(
      registry,
      minimalStart('rt_1_alt', 'site_rt_alt', {
        recipes: [...scope],
        kit: pileKit([{ id: 'f1', item: 'fixture_rt_fuse', count: 1, condition: 0.6 }]),
      }),
      { sites: new Set(['site_rt_alt']), recipes: scope },
    );
    expect(oneFuseAlt.unproven).toEqual([]);
    expect(oneFuseAlt.executableRecipes.has('fixture_rt_repair')).toBe(true);
    expect(oneFuseAlt.executableRecipes.has('fixture_rt_job1')).toBe(true);
  });

  it('does not prune finite skill training whose only damaged repair target sits inside a donor housing', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    const topBand = [...registry.inventory.values()]
      .find((i) => i.capability === 'player')!
      .conditionBands.at(-1)!.word;
    putItem(registry, materialItem('fixture_hr_fuse'));
    putItem(registry, materialItem('fixture_hr_patch'));
    putItem(registry, materialItem('fixture_hr_out'));
    registry.partBlueprints.set('fixture_hr_donor_bp', {
      id: 'fixture_hr_donor_bp',
      slots: [
        {
          id: 'fuse',
          name: 'fuse',
          accepts: ['fixture_hr_fuse'],
          initial: { item: 'fixture_hr_fuse', condition: [0.2, 0.2] },
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_hr_donor',
      takeApart: { parts: 'fixture_hr_donor_bp' },
    });
    // Include an unconditional pristine fuse producer too so the test also proves replenishing pristine items
    // do not prevent the skill cone from pulling worn donor-housing sources.
    putRecipe(registry, plainRecipe('fixture_hr_free_fuse', 'fixture_hr_fuse'));
    putRecipe(
      registry,
      plainRecipe('fixture_hr_repair', 'fixture_hr_fuse', {
        kind: 'repair',
        repair: { amount: 0.8, perSkill: 0, skill: 'crafting', ceiling: topBand },
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_hr_patch', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_hr_job1', 'fixture_hr_out', {
        skills: { crafting: 1 },
      }),
    );
    registry.templates.set('fixture_hr_donor_tpl', {
      id: 'fixture_hr_donor_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['D']],
      palette: { D: { furniture: 'fixture_hr_donor' } },
    });
    registry.templates.set('fixture_hr_empty_tpl', {
      id: 'fixture_hr_empty_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    registry.layouts.set('site_hr_donor', simpleLayout('site_hr_donor', 'fixture_hr_donor_tpl'));
    registry.layouts.set('site_hr_empty', simpleLayout('site_hr_empty', 'fixture_hr_empty_tpl'));
    const scope = new Set(['fixture_hr_free_fuse', 'fixture_hr_repair', 'fixture_hr_job1']);

    const withDonorAndPatch = checkStartReachability(
      registry,
      minimalStart('hr_ok', 'site_hr_donor', {
        recipes: [...scope],
        kit: pileKit([{ id: 'p', item: 'fixture_hr_patch', count: 1 }]),
      }),
      { sites: new Set(['site_hr_donor']), recipes: scope },
    );
    expect(withDonorAndPatch.unproven).toEqual([]);
    expect(withDonorAndPatch.skills.get('crafting') ?? 0).toBeGreaterThanOrEqual(1);
    expect(withDonorAndPatch.executableRecipes.has('fixture_hr_job1')).toBe(true);

    const noPatch = checkStartReachability(
      registry,
      minimalStart('hr_nopatch', 'site_hr_donor', { recipes: [...scope] }),
      { sites: new Set(['site_hr_donor']), recipes: scope },
    );
    expect(noPatch.executableRecipes.has('fixture_hr_job1')).toBe(false);

    const noDonor = checkStartReachability(
      registry,
      minimalStart('hr_nodonor', 'site_hr_empty', {
        recipes: [...scope],
        kit: pileKit([{ id: 'p', item: 'fixture_hr_patch', count: 1 }]),
      }),
      { sites: new Set(['site_hr_empty']), recipes: scope },
    );
    expect(noDonor.executableRecipes.has('fixture_hr_job1')).toBe(false);
  });

  it('preserves physical-copy identity across condition and charge attachments in constructive and skill solvers', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    putItem(
      registry,
      materialItem('fixture_id_cell', {
        consumable: { capacity: 10, rechargeable: { microjoulesPerCharge: 10 } },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_id_tool', {
        category: 'tool',
        tool: { qualities: { fixtureidq: 1 } },
        consumableSlot: {
          accepts: ['fixture_id_cell'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(60),
        },
      }),
    );
    putItem(registry, materialItem('fixture_id_train_out'));
    putItem(registry, materialItem('fixture_id_out'));
    putPowerDevice(registry, { id: 'fixture_id_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_id_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_id_gen_bp', {
      id: 'fixture_id_gen_bp',
      slots: [
        {
          id: 'cell',
          name: 'cell',
          accepts: ['fixture_id_cell'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_id_gen',
      takeApart: { parts: 'fixture_id_gen_bp' },
      power: {
        device: 'fixture_id_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'cell', parts: ['fixture_id_cell'], minimum: 0.8, critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_id_mill',
      workstation: { id: 'fixture_id_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_id_mdev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_id_job0', 'fixture_id_out', {
        timeGameMinutes: gameMinutes(5),
        workstation: 'fixture_id_ws',
        qualities: { fixtureidq: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_id_train', 'fixture_id_train_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        workstation: 'fixture_id_ws',
        qualities: { fixtureidq: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_id_job1', 'fixture_id_out', {
        skills: { crafting: 1 },
      }),
    );
    registry.templates.set('fixture_id_tpl', {
      id: 'fixture_id_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_id_gen' }, M: { furniture: 'fixture_id_mill' } },
    });
    registry.layouts.set('site_id', simpleLayout('site_id', 'fixture_id_tpl'));
    const scope = new Set(['fixture_id_job0', 'fixture_id_train', 'fixture_id_job1']);

    // Pristine FULL cell + damaged EMPTY cell: generator must take the pristine full cell, leaving only an empty cell.
    const bundledImpossible = checkStartReachability(
      registry,
      minimalStart('id_bad', 'site_id', {
        recipes: [...scope],
        kit: pileKit([
          { id: 't', item: 'fixture_id_tool', count: 1 },
          { id: 'c1', item: 'fixture_id_cell', count: 1, condition: 1, fill: 1 },
          { id: 'c2', item: 'fixture_id_cell', count: 1, condition: 0.2, fill: 0 },
        ]),
      }),
      { sites: new Set(['site_id']), recipes: scope },
    );
    expect(bundledImpossible.unproven).toEqual([]);
    expect(bundledImpossible.executableRecipes.has('fixture_id_job0')).toBe(false);
    expect(bundledImpossible.executableRecipes.has('fixture_id_job1')).toBe(false);

    // Pristine EMPTY cell + damaged FULL cell: pristine empty cell fixes generator; damaged full cell powers tool.
    const splitPossible = checkStartReachability(
      registry,
      minimalStart('id_ok', 'site_id', {
        recipes: [...scope],
        kit: pileKit([
          { id: 't', item: 'fixture_id_tool', count: 1 },
          { id: 'c1', item: 'fixture_id_cell', count: 1, condition: 1, fill: 0 },
          { id: 'c2', item: 'fixture_id_cell', count: 1, condition: 0.2, fill: 1 },
        ]),
      }),
      { sites: new Set(['site_id']), recipes: scope },
    );
    expect(splitPossible.unproven).toEqual([]);
    expect(splitPossible.executableRecipes.has('fixture_id_job0')).toBe(true);
    expect(splitPossible.executableRecipes.has('fixture_id_job1')).toBe(true);
  });

  it('preserves vehicle fitting wear on recovery for minimum-condition service gates and item repair targets', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    const topBand = [...registry.inventory.values()]
      .find((i) => i.capability === 'player')!
      .conditionBands.at(-1)!.word;
    const { car, wheelItem, bareFit, vehBase, mountId } = fixtureLightVehicleKit(registry);

    registry.items.set('fixture_vw_part', {
      ...wheelItem,
      id: 'fixture_vw_part',
      vehicle: { ...vehBase, mount: mountId, capabilities: ['light'], group: undefined },
    });
    putItem(registry, materialItem('fixture_vw_tool', { category: 'tool', tool: { qualities: { fixturevwq: 1 } } }));
    putItem(registry, materialItem('fixture_vw_out'));
    putPowerDevice(registry, { id: 'fixture_vw_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_vw_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_vw_gen_bp', {
      id: 'fixture_vw_gen_bp',
      slots: [
        {
          id: 'part',
          name: 'part',
          accepts: ['fixture_vw_part'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_vw_gen',
      takeApart: { parts: 'fixture_vw_gen_bp' },
      power: {
        device: 'fixture_vw_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'part', parts: ['fixture_vw_part'], minimum: 0.8, critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_vw_mill',
      workstation: { id: 'fixture_vw_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_vw_mdev', fuelLitres: 0, enabled: false },
    });
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_vw_bp',
      fittings: [
        {
          ...bareFit,
          id: 'fitpart',
          part: 'fixture_vw_part',
          supportedBy: [],
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixturevwq: 1 } },
        },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);
    putRecipe(
      registry,
      plainRecipe('fixture_vw_job0', 'fixture_vw_out', {
        timeGameMinutes: gameMinutes(5),
        workstation: 'fixture_vw_ws',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_vw_job1', 'fixture_vw_out', {
        skills: { crafting: 1 },
      }),
    );
    registry.templates.set('fixture_vw_tpl', {
      id: 'fixture_vw_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_vw_gen' }, M: { furniture: 'fixture_vw_mill' } },
    });
    putValidLayout(
      registry,
      simpleLayout('site_vw_worn', 'fixture_vw_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_vw_bp',
            placementKey: 'vww',
            position: [12, 0.5, 12],
            facing: 'n',
            wear: { fitpart: 0.8 },
          },
        ],
      }),
    );
    putValidLayout(
      registry,
      simpleLayout('site_vw_fresh', 'fixture_vw_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_vw_bp',
            placementKey: 'vwf',
            position: [12, 0.5, 12],
            facing: 'n',
            wear: { fitpart: 0.1 },
          },
        ],
      }),
    );
    const kit = pileKit([{ id: 't', item: 'fixture_vw_tool', count: 1 }]);
    const noRepairScope = new Set(['fixture_vw_job0', 'fixture_vw_job1']);

    // Hand-set wear 0.8 => condition 0.2, below generator's 0.8 minimum.
    const wornNoRepair = checkStartReachability(
      registry,
      minimalStart('vw_worn_no', 'site_vw_worn', { recipes: [...noRepairScope], kit }),
      { sites: new Set(['site_vw_worn']), recipes: noRepairScope },
    );
    expect(wornNoRepair.unproven).toEqual([]);
    expect(wornNoRepair.executableRecipes.has('fixture_vw_job0')).toBe(false);

    // Hand-set wear 0.1 => condition 0.9 >= 0.8.
    const freshNoRepair = checkStartReachability(
      registry,
      minimalStart('vw_fresh', 'site_vw_fresh', { recipes: [...noRepairScope], kit }),
      { sites: new Set(['site_vw_fresh']), recipes: noRepairScope },
    );
    expect(freshNoRepair.unproven).toEqual([]);
    expect(freshNoRepair.executableRecipes.has('fixture_vw_job0')).toBe(true);

    // Adding a repair recipe both repairs the recovered worn part for the generator and grants skill practice.
    putRecipe(
      registry,
      plainRecipe('fixture_vw_repair', 'fixture_vw_part', {
        kind: 'repair',
        repair: { amount: 0.8, perSkill: 0, skill: 'crafting', ceiling: topBand },
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
      }),
    );
    const withRepairScope = new Set(['fixture_vw_job0', 'fixture_vw_job1', 'fixture_vw_repair']);
    const wornWithRepair = checkStartReachability(
      registry,
      minimalStart('vw_worn_rep', 'site_vw_worn', { recipes: [...withRepairScope], kit }),
      { sites: new Set(['site_vw_worn']), recipes: withRepairScope },
    );
    expect(wornWithRepair.unproven).toEqual([]);
    expect(wornWithRepair.executableRecipes.has('fixture_vw_repair')).toBe(true);
    expect(wornWithRepair.executableRecipes.has('fixture_vw_job0')).toBe(true);
    expect(wornWithRepair.executableRecipes.has('fixture_vw_job1')).toBe(true);
  });

  it('does not double-credit factory liquid when uncovering a stowed vessel or peeling a vehicle tank', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    const { car, wheelItem, bareFit, vehBase: closedVehBase, mountId } = fixtureLightVehicleKit(registry);
    const engineFit = car.fittings.find((f) => baseline.items.get(f.part)!.vehicle!.engine !== undefined)!;
    const engineFuel = baseline.items.get(engineFit.part)!.vehicle!.engine!.fuel;
    const bracketItem = baseline.items.get('cab_over_field_car_jerry_can_bracket')!;
    const jerryCanItem = baseline.items.get('jerry_can')!;
    registry.vehicleMounts.set('fixture_vl_fuel_mount', {
      id: 'fixture_vl_fuel_mount',
      name: 'fixture_vl_fuel_mount',
      capability: 'fuel',
    });

    registry.items.set('fixture_vl_panel', {
      ...wheelItem,
      id: 'fixture_vl_panel',
      vehicle: { ...closedVehBase, mount: mountId, capabilities: ['light'], group: undefined },
    });
    registry.items.set('fixture_vl_tray', {
      ...structuredClone(bracketItem),
      id: 'fixture_vl_tray',
      vehicle: { ...structuredClone(bracketItem.vehicle!), group: undefined },
    });
    registry.items.set('fixture_vl_tank', {
      ...wheelItem,
      id: 'fixture_vl_tank',
      vehicle: { ...closedVehBase, mount: 'fixture_vl_fuel_mount', capabilities: ['fuel'], group: undefined },
      vessel: {
        capacityMicrolitres: 100,
        accepts: [engineFuel],
        initialContents: { kind: 'filled', liquid: engineFuel, volumeMicrolitres: 100 },
        pour: { incrementMicrolitres: 1, microlitresPerSimSecond: 100 },
      },
    });
    putItem(registry, {
      ...structuredClone(jerryCanItem),
      id: 'fixture_vl_jug',
      vessel: {
        capacityMicrolitres: 100,
        accepts: ['water'],
        initialContents: { kind: 'filled', liquid: 'water', volumeMicrolitres: 100 },
        pour: { incrementMicrolitres: 1, microlitresPerSimSecond: 100 },
      },
    });
    putItem(registry, materialItem('fixture_vl_tool', { category: 'tool', tool: { qualities: { fixturevlq: 1 } } }));
    putItem(registry, materialItem('fixture_vl_out'));

    const { site: _engSite, ...bareEngFit } = engineFit;
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_vl_bp',
      fittings: [
        { ...bareEngFit, id: 'eng', supportedBy: [] },
        {
          ...bareFit,
          id: 'cover',
          part: 'fixture_vl_panel',
          supportedBy: [],
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixturevlq: 1 } },
        },
        {
          ...bareFit,
          id: 'tray',
          part: 'fixture_vl_tray',
          supportedBy: [],
          behind: 'cover',
          stowed: { can: 'fixture_vl_jug' },
          stowedFill: { can: [0.5, 0.5] },
        },
        {
          ...bareFit,
          id: 'tank',
          part: 'fixture_vl_tank',
          supportedBy: [],
          service: { mount: 'fixture_vl_fuel_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturevlq: 1 } },
        },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);

    putRecipe(
      registry,
      plainRecipe('fixture_vl_water_50', 'fixture_vl_out', {
        components: [[{ liquid: 'water', volumeMicrolitres: 50 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_vl_water_51', 'fixture_vl_out', {
        components: [[{ liquid: 'water', volumeMicrolitres: 51 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_vl_water_150', 'fixture_vl_out', {
        components: [[{ liquid: 'water', volumeMicrolitres: 150 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_vl_fuel_50', 'fixture_vl_out', {
        components: [[{ liquid: engineFuel, volumeMicrolitres: 50 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_vl_fuel_51', 'fixture_vl_out', {
        components: [[{ liquid: engineFuel, volumeMicrolitres: 51 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_vl_fuel_150', 'fixture_vl_out', {
        components: [[{ liquid: engineFuel, volumeMicrolitres: 150 }]],
      }),
    );
    registry.templates.set('fixture_vl_tpl', {
      id: 'fixture_vl_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    putValidLayout(
      registry,
      simpleLayout('site_vl', 'fixture_vl_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_vl_bp',
            placementKey: 'vvl',
            position: [12, 0.5, 12],
            facing: 'n',
            liquids: { tank: { liquid: engineFuel, volumeMicrolitres: 50 } },
          },
        ],
      }),
    );
    const scope = new Set([
      'fixture_vl_water_50',
      'fixture_vl_water_51',
      'fixture_vl_water_150',
      'fixture_vl_fuel_50',
      'fixture_vl_fuel_51',
      'fixture_vl_fuel_150',
    ]);
    const res = checkStartReachability(
      registry,
      minimalStart('vl_check', 'site_vl', {
        recipes: [...scope],
        kit: pileKit([{ id: 't', item: 'fixture_vl_tool', count: 1 }]),
      }),
      { sites: new Set(['site_vl']), recipes: scope },
    );
    expect(res.unproven).toEqual([]);
    expect(res.executableRecipes.has('fixture_vl_water_50')).toBe(true);
    expect(res.executableRecipes.has('fixture_vl_water_51')).toBe(false);
    expect(res.executableRecipes.has('fixture_vl_water_150')).toBe(false);
    expect(res.executableRecipes.has('fixture_vl_fuel_50')).toBe(true);
    expect(res.executableRecipes.has('fixture_vl_fuel_51')).toBe(false);
    expect(res.executableRecipes.has('fixture_vl_fuel_150')).toBe(false);
  });

  it('scales explicit vessel fills against vessel capacity while keeping omitted fills at factory volume', () => {
    const registry = fresh();
    const { car, wheelItem, bareFit, vehBase: closedVehBase, mountId } = fixtureLightVehicleKit(registry);
    const bracketItem = baseline.items.get('cab_over_field_car_jerry_can_bracket')!;
    const jerryCanItem = baseline.items.get('jerry_can')!;

    putItem(registry, {
      ...structuredClone(jerryCanItem),
      id: 'fixture_fd_jug',
      vessel: {
        capacityMicrolitres: 100,
        accepts: ['water'],
        initialContents: { kind: 'filled', liquid: 'water', volumeMicrolitres: 40 },
        pour: { incrementMicrolitres: 1, microlitresPerSimSecond: 100 },
      },
    });
    registry.items.set('fixture_fd_panel', {
      ...wheelItem,
      id: 'fixture_fd_panel',
      vehicle: { ...closedVehBase, mount: mountId, capabilities: ['light'], group: undefined },
    });
    registry.items.set('fixture_fd_tray', {
      ...structuredClone(bracketItem),
      id: 'fixture_fd_tray',
      vehicle: { ...structuredClone(bracketItem.vehicle!), group: undefined },
    });
    putItem(registry, materialItem('fixture_fd_tool', { category: 'tool', tool: { qualities: { fixturefdq: 1 } } }));
    putItem(registry, materialItem('fixture_fd_out'));

    for (const vol of [40, 50, 51, 100]) {
      putRecipe(
        registry,
        plainRecipe(`fixture_fd_${vol}`, 'fixture_fd_out', {
          components: [[{ liquid: 'water', volumeMicrolitres: vol }]],
        }),
      );
    }
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_fd_bp',
      fittings: [
        {
          ...bareFit,
          id: 'cover',
          part: 'fixture_fd_panel',
          supportedBy: [],
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixturefdq: 1 } },
        },
        {
          ...bareFit,
          id: 'tray',
          part: 'fixture_fd_tray',
          supportedBy: [],
          behind: 'cover',
          stowed: { can: 'fixture_fd_jug' },
          stowedFill: { can: [0.5, 0.5] },
        },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);
    registry.templates.set('fixture_fd_tpl', {
      id: 'fixture_fd_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    putValidLayout(registry, simpleLayout('site_fd_empty', 'fixture_fd_tpl'));
    putValidLayout(
      registry,
      simpleLayout('site_fd_veh', 'fixture_fd_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_fd_bp',
            placementKey: 'vfd',
            position: [12, 0.5, 12],
            facing: 'n',
          },
        ],
      }),
    );
    const scope = new Set(['fixture_fd_40', 'fixture_fd_50', 'fixture_fd_51', 'fixture_fd_100']);

    // Explicit fill 0.5 of 100 uL capacity => 50 uL (not 0.5 * 40 = 20 uL).
    const halfFill = checkStartReachability(
      registry,
      minimalStart('fd_half', 'site_fd_empty', {
        recipes: [...scope],
        kit: pileKit([{ id: 'j', item: 'fixture_fd_jug', count: 1, fill: 0.5 }]),
      }),
      { sites: new Set(['site_fd_empty']), recipes: scope },
    );
    expect(halfFill.unproven).toEqual([]);
    expect(halfFill.executableRecipes.has('fixture_fd_50')).toBe(true);
    expect(halfFill.executableRecipes.has('fixture_fd_51')).toBe(false);

    // Omitted fill retains factory volume (40 uL).
    const omittedFill = checkStartReachability(
      registry,
      minimalStart('fd_omitted', 'site_fd_empty', {
        recipes: [...scope],
        kit: pileKit([{ id: 'j', item: 'fixture_fd_jug', count: 1 }]),
      }),
      { sites: new Set(['site_fd_empty']), recipes: scope },
    );
    expect(omittedFill.unproven).toEqual([]);
    expect(omittedFill.executableRecipes.has('fixture_fd_40')).toBe(true);
    expect(omittedFill.executableRecipes.has('fixture_fd_50')).toBe(false);

    // Explicit fill 1 fills to full capacity (100 uL), distinct from omitted fill.
    const fullFill = checkStartReachability(
      registry,
      minimalStart('fd_full', 'site_fd_empty', {
        recipes: [...scope],
        kit: pileKit([{ id: 'j', item: 'fixture_fd_jug', count: 1, fill: 1 }]),
      }),
      { sites: new Set(['site_fd_empty']), recipes: scope },
    );
    expect(fullFill.unproven).toEqual([]);
    expect(fullFill.executableRecipes.has('fixture_fd_100')).toBe(true);

    // Covered stowed vessel with explicit stowedFill [0.5, 0.5] also scales against capacity (50 uL).
    const vehHalfFill = checkStartReachability(
      registry,
      minimalStart('fd_veh', 'site_fd_veh', {
        recipes: [...scope],
        kit: pileKit([{ id: 't', item: 'fixture_fd_tool', count: 1 }]),
      }),
      { sites: new Set(['site_fd_veh']), recipes: scope },
    );
    expect(vehHalfFill.unproven).toEqual([]);
    expect(vehHalfFill.executableRecipes.has('fixture_fd_50')).toBe(true);
    expect(vehHalfFill.executableRecipes.has('fixture_fd_51')).toBe(false);
  });

  it('treats donor housing ranges as half-open, checks service minimums exactly, and preserves cache-key precision', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    putItem(registry, materialItem('fixture_ho_part'));
    putItem(registry, materialItem('fixture_ho_train_out'));
    putItem(registry, materialItem('fixture_ho_out'));
    putPowerDevice(registry, { id: 'fixture_ho_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_ho_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });

    const makeDonor = (id: string, condition: [number, number]) => {
      registry.partBlueprints.set(`${id}_bp`, {
        id: `${id}_bp`,
        slots: [
          {
            id: 'part',
            name: 'part',
            accepts: ['fixture_ho_part'],
            initial: { item: 'fixture_ho_part', condition },
            service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
          },
        ],
      });
      putFurniture(registry, {
        ...registry.furniture.get('fixture_box')!,
        id,
        takeApart: { parts: `${id}_bp` },
      });
    };
    makeDonor('fixture_ho_donor_open', [0.2, 0.8]);
    makeDonor('fixture_ho_donor_exact', [0.8, 0.8]);
    makeDonor('fixture_ho_donor_eps', [0.8 - 1e-10, 0.8 - 1e-10]);
    makeDonor('fixture_ho_donor_mid', [0.800_000_2, 0.800_000_2]);

    const makeGenAndMill = (suffix: string, minimum: number) => {
      registry.partBlueprints.set(`fixture_ho_gen_${suffix}_bp`, {
        id: `fixture_ho_gen_${suffix}_bp`,
        slots: [
          {
            id: 'part',
            name: 'part',
            accepts: ['fixture_ho_part'],
            service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
          },
        ],
      });
      putFurniture(registry, {
        ...registry.furniture.get('fixture_box')!,
        id: `fixture_ho_gen_${suffix}`,
        takeApart: { parts: `fixture_ho_gen_${suffix}_bp` },
        power: {
          device: 'fixture_ho_gdev',
          fuelLitres: 0,
          enabled: true,
          requires: [{ slot: 'part', parts: ['fixture_ho_part'], minimum, critical: true }],
        },
      });
      putFurniture(registry, {
        ...registry.furniture.get('fixture_box')!,
        id: `fixture_ho_mill_${suffix}`,
        workstation: { id: `fixture_ho_ws_${suffix}`, qualities: {}, workFactorBonus: 0 },
        power: { device: 'fixture_ho_mdev', fuelLitres: 0, enabled: false },
      });
    };
    makeGenAndMill('08', 0.8);
    makeGenAndMill('low', 0.800_000_1);
    makeGenAndMill('high', 0.800_000_4);

    putRecipe(
      registry,
      plainRecipe('fixture_ho_job0', 'fixture_ho_out', {
        timeGameMinutes: gameMinutes(5),
        workstation: 'fixture_ho_ws_08',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_ho_train', 'fixture_ho_train_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        workstation: 'fixture_ho_ws_08',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_ho_job1', 'fixture_ho_out', {
        skills: { crafting: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_ho_low', 'fixture_ho_out', {
        timeGameMinutes: gameMinutes(5),
        workstation: 'fixture_ho_ws_low',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_ho_high', 'fixture_ho_out', {
        timeGameMinutes: gameMinutes(5),
        workstation: 'fixture_ho_ws_high',
      }),
    );

    const makeSite = (siteId: string, donorId: string) => {
      const tplId = `tpl_${siteId}`;
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [3, 1, 1],
        layers: [['DGM']],
        palette: {
          D: { furniture: donorId },
          G: { furniture: 'fixture_ho_gen_08' },
          M: { furniture: 'fixture_ho_mill_08' },
        },
      });
      putValidLayout(registry, simpleLayout(siteId, tplId));
    };
    makeSite('site_ho_open', 'fixture_ho_donor_open');
    makeSite('site_ho_exact', 'fixture_ho_donor_exact');
    makeSite('site_ho_eps', 'fixture_ho_donor_eps');

    const scope08 = new Set(['fixture_ho_job0', 'fixture_ho_train', 'fixture_ho_job1']);
    // Half-open [0.2, 0.8] never reaches 0.8.
    const openRes = checkStartReachability(
      registry,
      minimalStart('ho_open', 'site_ho_open', { recipes: [...scope08] }),
      { sites: new Set(['site_ho_open']), recipes: scope08 },
    );
    expect(openRes.unproven).toEqual([]);
    expect(openRes.executableRecipes.has('fixture_ho_job0')).toBe(false);
    expect(openRes.executableRecipes.has('fixture_ho_job1')).toBe(false);

    // Degenerate [0.8, 0.8] reaches 0.8.
    const exactRes = checkStartReachability(
      registry,
      minimalStart('ho_exact', 'site_ho_exact', { recipes: [...scope08] }),
      { sites: new Set(['site_ho_exact']), recipes: scope08 },
    );
    expect(exactRes.unproven).toEqual([]);
    expect(exactRes.executableRecipes.has('fixture_ho_job0')).toBe(true);
    expect(exactRes.executableRecipes.has('fixture_ho_job1')).toBe(true);

    // Strictly below 0.8 (0.8 - 1e-10) is rejected without epsilon slack.
    const epsRes = checkStartReachability(registry, minimalStart('ho_eps', 'site_ho_eps', { recipes: [...scope08] }), {
      sites: new Set(['site_ho_eps']),
      recipes: scope08,
    });
    expect(epsRes.unproven).toEqual([]);
    expect(epsRes.executableRecipes.has('fixture_ho_job0')).toBe(false);
    expect(epsRes.executableRecipes.has('fixture_ho_job1')).toBe(false);

    // Shared bundle cache distinguishes 0.8000001 vs 0.8000004 given a 0.8000002 donor in one run.
    registry.templates.set('fixture_ho_cache_a', {
      id: 'fixture_ho_cache_a',
      lootContext: fixtureLootContext(),
      size: [3, 1, 1],
      layers: [['DGM']],
      palette: {
        D: { furniture: 'fixture_ho_donor_mid' },
        G: { furniture: 'fixture_ho_gen_low' },
        M: { furniture: 'fixture_ho_mill_low' },
      },
    });
    registry.templates.set('fixture_ho_cache_b', {
      id: 'fixture_ho_cache_b',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: {
        G: { furniture: 'fixture_ho_gen_high' },
        M: { furniture: 'fixture_ho_mill_high' },
      },
    });
    registry.layouts.set('site_ho_cache', {
      ...simpleLayout('site_ho_cache', 'fixture_ho_cache_a'),
      buildings: [
        { template: 'fixture_ho_cache_a', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_ho_cache_b', position: [5, 0, 1], rotation: 0 },
      ],
    });
    const cacheScope = new Set(['fixture_ho_low', 'fixture_ho_high']);
    const cacheRes = checkStartReachability(
      registry,
      minimalStart('ho_cache', 'site_ho_cache', { recipes: [...cacheScope] }),
      { sites: new Set(['site_ho_cache']), recipes: cacheScope },
    );
    expect(cacheRes.unproven).toEqual([]);
    expect(cacheRes.executableRecipes.has('fixture_ho_low')).toBe(true);
    expect(cacheRes.executableRecipes.has('fixture_ho_high')).toBe(false);
  });

  it('rounds rechargeable cutting-tool expenditures per strike in constructive and skill solvers', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    const bands = [...registry.inventory.values()].find((i) => i.capability === 'player')!.conditionBands;
    const midIdx = bands.findIndex(
      (_, i) => i + 1 < bands.length && bands[i + 1]!.from > 0.5 && bands[i + 1]!.from < 0.99,
    );
    const midBand = bands[midIdx]!;
    const durability = 10_000;
    const repairRecipe = plainRecipe('fixture_mc_repair', 'fixture_mc_out', {
      kind: 'repair',
      repair: { block: 'fixture_mc_block', amount: 10, perSkill: 0, skill: 'crafting', ceiling: midBand.word },
      timeGameMinutes: gameMinutes(5),
      skills: { crafting: 0 },
    });
    const ceilVal = repairCeiling(registry, repairRecipe);
    const repairFloor = (1 - ceilVal) * durability;
    // Choose per-strike damage so 1 strike stays below repairFloor while 2 strikes cross it (kMin = 2).
    const strikeEff = Math.ceil(repairFloor * 0.6);
    expect(strikeEff).toBeLessThan(repairFloor);
    expect(strikeEff * 2).toBeGreaterThan(repairFloor);
    expect(strikeEff * 2).toBeLessThan(durability);

    const baseCut = registry.items.get('blowtorch')!.tool!.cut!;
    const baseMat = registry.blockMaterials.values().next().value!;
    const resist: Record<string, number> = {
      ...Object.fromEntries(Object.keys(baseMat.resistance).map((k) => [k, 100_000])),
      blunt: 100_000,
      slashing: 100_000,
      piercing: 100_000,
      [baseCut.damageKind]: 0,
    };
    registry.blockMaterials.set('fixture_mc_mat', {
      ...structuredClone(baseMat),
      id: 'fixture_mc_mat',
      breakable: true,
      durability,
      minimumStrength: strikeEff,
      resistance: resist,
      rubble: [],
    });
    const baseBlock = registry.blocks.find((b) => b.solid)!;
    registry.blocks.push({ ...structuredClone(baseBlock), id: 'fixture_mc_block', material: 'fixture_mc_mat' });
    registry.blockIds.set('fixture_mc_block', registry.blocks.length - 1);

    const clockRatio = registry.dayCycle?.clockRatio ?? 1;
    putItem(
      registry,
      materialItem('fixture_mc_cell_1', {
        consumable: { capacity: 1, rechargeable: { microjoulesPerCharge: 1 } },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_mc_cell_2', {
        consumable: { capacity: 2, rechargeable: { microjoulesPerCharge: 1 } },
      }),
    );
    // 0.5 charges per strike at 1 uJ/charge: each strike spends ceil(0.5 * 1) = 1 uJ, so 2 strikes need 2 uJ.
    putItem(
      registry,
      materialItem('fixture_mc_cutter', {
        category: 'tool',
        tool: {
          qualities: {},
          cut: { ...baseCut, strength: strikeEff, strikeIntervalSimSeconds: simSeconds(1) },
        },
        consumableSlot: {
          accepts: ['fixture_mc_cell_1', 'fixture_mc_cell_2'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour((0.5 * 3600) / clockRatio),
        },
      }),
    );
    putItem(registry, materialItem('fixture_mc_out'));
    putRecipe(registry, repairRecipe);
    putRecipe(
      registry,
      plainRecipe('fixture_mc_job1', 'fixture_mc_out', {
        skills: { crafting: 1 },
      }),
    );
    registry.templates.set('fixture_mc_tpl', {
      id: 'fixture_mc_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: 'fixture_mc_block' },
    });
    registry.layouts.set('site_mc', simpleLayout('site_mc', 'fixture_mc_tpl'));
    const scope = new Set(['fixture_mc_repair', 'fixture_mc_job1']);

    const oneUj = checkStartReachability(
      registry,
      minimalStart('mc_1uj', 'site_mc', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'c', item: 'fixture_mc_cutter', count: 1 },
          { id: 'b', item: 'fixture_mc_cell_1', count: 1 },
        ]),
      }),
      { sites: new Set(['site_mc']), recipes: scope },
    );
    expect(oneUj.unproven).toEqual([]);
    expect(oneUj.executableRecipes.has('fixture_mc_repair')).toBe(false);
    expect(oneUj.executableRecipes.has('fixture_mc_job1')).toBe(false);

    const twoUj = checkStartReachability(
      registry,
      minimalStart('mc_2uj', 'site_mc', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'c', item: 'fixture_mc_cutter', count: 1 },
          { id: 'b', item: 'fixture_mc_cell_2', count: 1 },
        ]),
      }),
      { sites: new Set(['site_mc']), recipes: scope },
    );
    expect(twoUj.unproven).toEqual([]);
    expect(twoUj.executableRecipes.has('fixture_mc_repair')).toBe(true);
    expect(twoUj.executableRecipes.has('fixture_mc_job1')).toBe(true);
  });

  it('matches runtime multiplication and flooring order when quantizing start-cell microjoules', () => {
    const registry = fresh();
    // capacity 5, 20 uJ/charge => 100 uJ full; runtime floor(0.58 * (5 * 20)) = 57 uJ, not floor((0.58 * 5) * 20) = 58 uJ.
    putItem(
      registry,
      materialItem('fixture_qz_cell', {
        consumable: { capacity: 5, rechargeable: { microjoulesPerCharge: 20 } },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_qz_tool', {
        category: 'tool',
        tool: { qualities: { fixtureqzq: 1 } },
        consumableSlot: {
          accepts: ['fixture_qz_cell'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(60),
        },
      }),
    );
    putItem(registry, materialItem('fixture_qz_out'));
    // 2.9 min @ 60/h = 2.9 charges = 58 uJ; 2.85 min @ 60/h = 2.85 charges = 57 uJ.
    putRecipe(
      registry,
      plainRecipe('fixture_qz_58', 'fixture_qz_out', {
        timeGameMinutes: gameMinutes(2.9),
        qualities: { fixtureqzq: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_qz_57', 'fixture_qz_out', {
        timeGameMinutes: gameMinutes(2.85),
        qualities: { fixtureqzq: 1 },
      }),
    );
    registry.templates.set('fixture_qz_tpl', {
      id: 'fixture_qz_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    registry.layouts.set('site_qz', simpleLayout('site_qz', 'fixture_qz_tpl'));
    const scope = new Set(['fixture_qz_57', 'fixture_qz_58']);

    const res = checkStartReachability(
      registry,
      minimalStart('qz_check', 'site_qz', {
        recipes: [...scope],
        kit: pileKit([
          { id: 't', item: 'fixture_qz_tool', count: 1 },
          { id: 'c', item: 'fixture_qz_cell', count: 1, fill: 0.58 },
        ]),
      }),
      { sites: new Set(['site_qz']), recipes: scope },
    );
    expect(res.unproven).toEqual([]);
    expect(res.executableRecipes.has('fixture_qz_57')).toBe(true);
    expect(res.executableRecipes.has('fixture_qz_58')).toBe(false);
  });

  it('requires a joint branch witness for vacant vehicle mount sinks rather than independent marginal availability', () => {
    const registry = fresh();
    const { car, wheelItem, bareFit, vehBase: closedVehBase, mountId } = fixtureLightVehicleKit(registry);

    registry.vehicleMounts.set('fixture_vs_mount', {
      id: 'fixture_vs_mount',
      name: 'fixture_vs_mount',
      capability: 'light',
    });
    registry.items.set('fixture_vs_panel', {
      ...wheelItem,
      id: 'fixture_vs_panel',
      vehicle: { ...closedVehBase, mount: mountId, capabilities: ['light'], group: undefined },
    });
    registry.items.set('fixture_vs_spare', {
      ...wheelItem,
      id: 'fixture_vs_spare',
      vehicle: { ...closedVehBase, mount: 'fixture_vs_mount', capabilities: ['light'], group: undefined },
    });
    putItem(
      registry,
      materialItem('fixture_vs_wrench', { category: 'tool', tool: { qualities: { fixturevscov: 1 } } }),
    );
    putItem(
      registry,
      materialItem('fixture_vs_inst_tool', { category: 'tool', tool: { qualities: { fixturevsinst: 1 } } }),
    );
    registry.itemEconomy.set('fixture_vs_spare', { id: 'fixture_vs_spare', notLoot: false, ...fixtureEconomy() });
    registry.itemEconomy.set('fixture_vs_wrench', { id: 'fixture_vs_wrench', notLoot: false, ...fixtureEconomy() });

    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_vs_bp',
      fittings: [
        {
          ...bareFit,
          id: 'frame',
          part: 'fixture_vs_panel',
          supportedBy: [],
        },
        {
          ...bareFit,
          id: 'cover',
          part: 'fixture_vs_panel',
          supportedBy: [],
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixturevscov: 1 } },
        },
        {
          ...bareFit,
          id: 'vac_site',
          part: 'fixture_vs_spare',
          supportedBy: [],
          behind: 'cover',
          service: { mount: 'fixture_vs_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturevsinst: 1 } },
        },
      ],
    });
    // Last-cover negative control: once vac_site is absent, peeling cover removes the last part and ends the vehicle.
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_vs_last_cover_bp',
      fittings: [
        {
          ...bareFit,
          id: 'cover',
          part: 'fixture_vs_panel',
          supportedBy: [],
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixturevscov: 1 } },
        },
        {
          ...bareFit,
          id: 'vac_site',
          part: 'fixture_vs_spare',
          supportedBy: [],
          behind: 'cover',
          service: { mount: 'fixture_vs_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturevsinst: 1 } },
        },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);

    putLoot(registry, {
      id: 'fixture_vs_excl_loot',
      rolls: [1, 1],
      entries: [
        { id: 'e_spare', item: 'fixture_vs_spare', weight: 1 },
        { id: 'e_wrench', item: 'fixture_vs_wrench', weight: 1 },
      ],
    });
    registry.templates.set('fixture_vs_excl_tpl', {
      id: 'fixture_vs_excl_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box', loot: 'fixture_vs_excl_loot' } },
    });
    registry.templates.set('fixture_vs_plain_tpl', {
      id: 'fixture_vs_plain_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    putValidLayout(
      registry,
      simpleLayout('site_vs_excl', 'fixture_vs_excl_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_vs_bp',
            placementKey: 'vvs1',
            position: [12, 0.5, 12],
            facing: 'n',
            removed: ['vac_site'],
          },
        ],
      }),
    );
    putValidLayout(
      registry,
      simpleLayout('site_vs_co', 'fixture_vs_plain_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_vs_bp',
            placementKey: 'vvs2',
            position: [12, 0.5, 12],
            facing: 'n',
            removed: ['vac_site'],
          },
        ],
      }),
    );
    putValidLayout(
      registry,
      simpleLayout('site_vs_last_cover', 'fixture_vs_plain_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_vs_last_cover_bp',
            placementKey: 'vvs3',
            position: [12, 0.5, 12],
            facing: 'n',
            removed: ['vac_site'],
          },
        ],
      }),
    );
    const scope = new Set<string>();

    // Exclusive roll drops EITHER spare OR cover-removal wrench: no single branch can install the spare.
    const exclusive = checkStartReachability(
      registry,
      minimalStart('vs_excl', 'site_vs_excl', {
        recipes: [],
        kit: pileKit([{ id: 'it', item: 'fixture_vs_inst_tool', count: 1 }]),
      }),
      { sites: new Set(['site_vs_excl']), recipes: scope },
    );
    expect(exclusive.unproven).toEqual([]);
    expect(checkSourceSinkLints(registry, exclusive, { recipes: scope }).map(({ path }) => path)).toContain(
      'items:fixture_vs_spare',
    );

    // Co-available control: both spare and cover-removal wrench present in the same branch clear the orphan.
    const coAvailable = checkStartReachability(
      registry,
      minimalStart('vs_co', 'site_vs_co', {
        recipes: [],
        kit: pileKit([
          { id: 'it', item: 'fixture_vs_inst_tool', count: 1 },
          { id: 'sp', item: 'fixture_vs_spare', count: 1 },
          { id: 'wr', item: 'fixture_vs_wrench', count: 1 },
        ]),
      }),
      { sites: new Set(['site_vs_co']), recipes: scope },
    );
    expect(coAvailable.unproven).toEqual([]);
    expect(checkSourceSinkLints(registry, coAvailable, { recipes: scope }).map(({ path }) => path)).not.toContain(
      'items:fixture_vs_spare',
    );

    // Last-cover negative control: peeling the sole remaining cover ends the vehicle, leaving no site to fit the spare.
    const lastCoverEnds = checkStartReachability(
      registry,
      minimalStart('vs_last_cover', 'site_vs_last_cover', {
        recipes: [],
        kit: pileKit([
          { id: 'it', item: 'fixture_vs_inst_tool', count: 1 },
          { id: 'sp', item: 'fixture_vs_spare', count: 1 },
          { id: 'wr', item: 'fixture_vs_wrench', count: 1 },
        ]),
      }),
      { sites: new Set(['site_vs_last_cover']), recipes: scope },
    );
    expect(lastCoverEnds.unproven).toEqual([]);
    expect(checkSourceSinkLints(registry, lastCoverEnds, { recipes: scope }).map(({ path }) => path)).toContain(
      'items:fixture_vs_spare',
    );
  });

  it('seeds only missing individual qualities on multi-quality intermediate recipes before escalating to joint contention', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();

    for (const id of [
      'fixture_dq_mat',
      'fixture_dq_tool1a',
      'fixture_dq_tool1b',
      'fixture_dq_tool1c',
      'fixture_dq_tool1d',
      'fixture_dq_tool2',
      'fixture_dq_rep_tool',
      'fixture_dq_club',
    ]) {
      registry.itemEconomy.set(id, { id, ...fixtureEconomy(), notLoot: false });
    }
    putItem(registry, materialItem('fixture_dq_mat', { stack: 20 }));
    for (const id of ['fixture_dq_tool1a', 'fixture_dq_tool1b', 'fixture_dq_tool1c', 'fixture_dq_tool1d']) {
      putItem(registry, materialItem(id, { category: 'tool', tool: { qualities: { dqone: 1 } } }));
    }
    putItem(registry, materialItem('fixture_dq_tool2', { category: 'tool', tool: { qualities: { dqtwo: 1 } } }));
    putItem(registry, materialItem('fixture_dq_rep_tool', { category: 'tool', tool: { qualities: { dqrep: 1 } } }));

    const baseWall = registry.furniture.get('crate')!;
    registry.furniture.set('fixture_dq_door', {
      ...structuredClone(baseWall),
      id: 'fixture_dq_door',
      name: 'fixture_dq_door',
      workstation: undefined,
      power: undefined,
    });
    const baseClub = [...registry.items.values()].find(
      (item) =>
        item.weapon?.melee !== undefined && item.weapon.melee.impulse >= (baseWall.breach?.minimumStrength ?? 0),
    )!;
    putItem(registry, {
      ...structuredClone(baseClub),
      id: 'fixture_dq_club',
      name: 'fixture_dq_club',
      tool: undefined,
    });

    putRecipe(registry, {
      ...plainRecipe('fixture_dq_build_door', 'fixture_dq_mat', {
        qualities: { dqone: 1, dqtwo: 1 },
        components: [[{ item: 'fixture_dq_mat', count: 2 }]],
      }),
      placementReviewOrder: 'review-first',
      result: { entity: 'fixture_dq_door', count: 1 },
    });
    putRecipe(registry, {
      ...plainRecipe('fixture_dq_repair_door', 'fixture_dq_mat', {
        qualities: { dqrep: 1 },
        components: [[{ item: 'fixture_dq_mat', count: 1 }]],
      }),
      kind: 'repair',
      repair: { skill: 'crafting', amount: 20, perSkill: 10, entity: 'fixture_dq_door' },
    });

    registry.loot.set('fixture_dq_loot_d', {
      id: 'fixture_dq_loot_d',
      rolls: [1, 1],
      entries: [
        { id: 'e1a', item: 'fixture_dq_tool1a', weight: 1 },
        { id: 'e2', item: 'fixture_dq_tool2', weight: 1 },
      ],
    });
    for (const id of ['fixture_dq_loot_a', 'fixture_dq_loot_b', 'fixture_dq_loot_c']) {
      registry.loot.set(id, {
        id,
        rolls: [6, 6],
        entries: [
          { id: 'e1a', item: 'fixture_dq_tool1a', weight: 1 },
          { id: 'e1b', item: 'fixture_dq_tool1b', weight: 1 },
          { id: 'e1c', item: 'fixture_dq_tool1c', weight: 1 },
          { id: 'e1d', item: 'fixture_dq_tool1d', weight: 1 },
        ],
      });
    }
    registry.templates.set('fixture_dq_tpl', {
      id: 'fixture_dq_tpl',
      lootContext: fixtureLootContext(),
      size: [4, 1, 1],
      layers: [['ABCD']],
      palette: {
        A: { furniture: 'fixture_box', loot: 'fixture_dq_loot_d' },
        B: { furniture: 'fixture_box', loot: 'fixture_dq_loot_a' },
        C: { furniture: 'fixture_box', loot: 'fixture_dq_loot_b' },
        D: { furniture: 'fixture_box', loot: 'fixture_dq_loot_c' },
      },
    });
    registry.layouts.set('site_dq', simpleLayout('site_dq', 'fixture_dq_tpl'));

    const scope = new Set(['fixture_dq_build_door', 'fixture_dq_repair_door']);
    const result = checkStartReachability(
      registry,
      minimalStart('dq', 'site_dq', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'm', item: 'fixture_dq_mat', count: 6 },
          { id: 't1', item: 'fixture_dq_tool1a', count: 1 },
          { id: 'tr', item: 'fixture_dq_rep_tool', count: 1 },
          { id: 'cl', item: 'fixture_dq_club', count: 1 },
        ]),
      }),
      { sites: new Set(['site_dq']), recipes: scope },
    );
    expect(result.unproven).toEqual([]);
    expect(result.executableRecipes.has('fixture_dq_build_door')).toBe(true);
    expect(result.executableRecipes.has('fixture_dq_repair_door')).toBe(true);
  });

  it('branches across incomparable cell bins when a powered recipe consumes a cell as a component', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    putItem(
      registry,
      materialItem('fixture_cc2_cell', {
        consumable: { capacity: 10, rechargeable: { microjoulesPerCharge: 100 } },
      }),
    );
    putItem(registry, materialItem('fixture_cc2_out'));
    putItem(registry, materialItem('fixture_cc2_out2'));
    putPowerDevice(registry, { id: 'fixture_cc2_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_cc2_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_cc2_gen_bp', {
      id: 'fixture_cc2_gen_bp',
      slots: [
        {
          id: 'cell',
          name: 'cell',
          accepts: ['fixture_cc2_cell'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cc2_gen',
      takeApart: { parts: 'fixture_cc2_gen_bp' },
      power: {
        device: 'fixture_cc2_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'cell', parts: ['fixture_cc2_cell'], minimum: 0.8, critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cc2_mill',
      workstation: { id: 'fixture_cc2_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_cc2_mdev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_cc2_craft', 'fixture_cc2_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        workstation: 'fixture_cc2_ws',
        components: [[{ item: 'fixture_cc2_cell', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cc2_job1', 'fixture_cc2_out2', {
        skills: { crafting: 1 },
        components: [[{ item: 'fixture_cc2_out', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_cc2_tpl', {
      id: 'fixture_cc2_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_cc2_gen' }, M: { furniture: 'fixture_cc2_mill' } },
    });
    registry.layouts.set('site_cc2', simpleLayout('site_cc2', 'fixture_cc2_tpl'));
    const scope = new Set(['fixture_cc2_craft', 'fixture_cc2_job1']);

    // Pristine empty cell + damaged full cell: consuming the damaged cell leaves the pristine cell for the generator.
    const mixed = checkStartReachability(
      registry,
      minimalStart('cc2_mixed', 'site_cc2', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'c_pristine_empty', item: 'fixture_cc2_cell', count: 1, fill: 0, condition: 1 },
          { id: 'c_dmg_full', item: 'fixture_cc2_cell', count: 1, fill: 1, condition: 0.4 },
        ]),
      }),
      { sites: new Set(['site_cc2']), recipes: scope },
    );
    expect(mixed.unproven).toEqual([]);
    expect(mixed.executableRecipes.has('fixture_cc2_craft')).toBe(true);
    expect(mixed.executableRecipes.has('fixture_cc2_job1')).toBe(true);

    // Negative control: two damaged full cells cannot meet the generator's 0.8 minimum.
    const bothDamaged = checkStartReachability(
      registry,
      minimalStart('cc2_both_dmg', 'site_cc2', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'c1', item: 'fixture_cc2_cell', count: 1, fill: 1, condition: 0.4 },
          { id: 'c2', item: 'fixture_cc2_cell', count: 1, fill: 1, condition: 0.4 },
        ]),
      }),
      { sites: new Set(['site_cc2']), recipes: scope },
    );
    expect(bothDamaged.unproven).toEqual([]);
    expect(bothDamaged.executableRecipes.has('fixture_cc2_craft')).toBe(false);
    expect(bothDamaged.executableRecipes.has('fixture_cc2_job1')).toBe(false);

    // Negative control: one pristine empty cell cannot both power the generator and be consumed.
    const singlePristine = checkStartReachability(
      registry,
      minimalStart('cc2_one', 'site_cc2', {
        recipes: [...scope],
        kit: pileKit([{ id: 'c1', item: 'fixture_cc2_cell', count: 1, fill: 0, condition: 1 }]),
      }),
      { sites: new Set(['site_cc2']), recipes: scope },
    );
    expect(singlePristine.unproven).toEqual([]);
    expect(singlePristine.executableRecipes.has('fixture_cc2_craft')).toBe(false);
    expect(singlePristine.executableRecipes.has('fixture_cc2_job1')).toBe(false);
  });

  it('caps repaired condition upper bounds at the repair ceiling during practice', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    const bands = [...registry.inventory.values()].find((i) => i.capability === 'player')!.conditionBands;
    const midIdx = bands.findIndex(
      (_, i) => i + 1 < bands.length && bands[i + 1]!.from >= 0.4 && bands[i + 1]!.from <= 0.75,
    );
    const midBand = bands[midIdx]!;
    putItem(registry, materialItem('fixture_rc_part'));
    putItem(registry, materialItem('fixture_rc_out'));
    registry.itemEconomy.set('fixture_rc_part', { id: 'fixture_rc_part', notLoot: false, ...fixtureEconomy() });
    const repairRec = plainRecipe('fixture_rc_repair', 'fixture_rc_part', {
      kind: 'repair',
      repair: { amount: 0.2, perSkill: 0, skill: 'crafting', ceiling: midBand.word },
      timeGameMinutes: gameMinutes(5),
      skills: { crafting: 0 },
    });
    const ceilVal = repairCeiling(registry, repairRec);
    const highMin = Math.min(0.95, ceilVal + 0.15);
    expect(highMin).toBeGreaterThan(ceilVal);
    expect(highMin).toBeLessThan(0.96);

    putPowerDevice(registry, { id: 'fixture_rc_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_rc_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_rc_gen_bp', {
      id: 'fixture_rc_gen_bp',
      slots: [
        {
          id: 'part',
          name: 'part',
          accepts: ['fixture_rc_part'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_rc_gen',
      takeApart: { parts: 'fixture_rc_gen_bp' },
      power: {
        device: 'fixture_rc_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'part', parts: ['fixture_rc_part'], minimum: highMin, critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_rc_mill',
      workstation: { id: 'fixture_rc_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_rc_mdev', fuelLitres: 0, enabled: false },
    });
    putRecipe(registry, repairRec);
    putRecipe(
      registry,
      plainRecipe('fixture_rc_job1', 'fixture_rc_out', {
        skills: { crafting: 1 },
        workstation: 'fixture_rc_ws',
      }),
    );

    putLoot(registry, {
      id: 'fixture_rc_loot_one',
      rolls: [1, 1],
      entries: [{ id: 'p', item: 'fixture_rc_part', weight: 1, condition: [0.2, 0.96] }],
    });
    putLoot(registry, {
      id: 'fixture_rc_loot_two',
      rolls: [2, 2],
      entries: [{ id: 'p', item: 'fixture_rc_part', weight: 1, condition: [0.2, 0.96] }],
    });
    registry.templates.set('fixture_rc_tpl_one', {
      id: 'fixture_rc_tpl_one',
      lootContext: fixtureLootContext(),
      size: [3, 1, 1],
      layers: [['BGM']],
      palette: {
        B: { furniture: 'fixture_box', loot: 'fixture_rc_loot_one' },
        G: { furniture: 'fixture_rc_gen' },
        M: { furniture: 'fixture_rc_mill' },
      },
    });
    registry.templates.set('fixture_rc_tpl_two', {
      id: 'fixture_rc_tpl_two',
      lootContext: fixtureLootContext(),
      size: [3, 1, 1],
      layers: [['BGM']],
      palette: {
        B: { furniture: 'fixture_box', loot: 'fixture_rc_loot_two' },
        G: { furniture: 'fixture_rc_gen' },
        M: { furniture: 'fixture_rc_mill' },
      },
    });
    registry.layouts.set('site_rc_one', simpleLayout('site_rc_one', 'fixture_rc_tpl_one'));
    registry.layouts.set('site_rc_two', simpleLayout('site_rc_two', 'fixture_rc_tpl_two'));
    const scope = new Set(['fixture_rc_repair', 'fixture_rc_job1']);

    // One copy in [0.2, 0.96]: repairing it for practice caps its post-repair upper bound at ceilVal < highMin.
    const oneCopy = checkStartReachability(registry, minimalStart('rc_one', 'site_rc_one', { recipes: [...scope] }), {
      sites: new Set(['site_rc_one']),
      recipes: scope,
    });
    expect(oneCopy.unproven).toEqual([]);
    expect(oneCopy.executableRecipes.has('fixture_rc_repair')).toBe(true);
    expect(oneCopy.executableRecipes.has('fixture_rc_job1')).toBe(false);

    // Positive control: two copies let one earn practice (< ceilVal) while the second rolls >= highMin for the generator.
    const twoCopies = checkStartReachability(registry, minimalStart('rc_two', 'site_rc_two', { recipes: [...scope] }), {
      sites: new Set(['site_rc_two']),
      recipes: scope,
    });
    expect(twoCopies.unproven).toEqual([]);
    expect(twoCopies.executableRecipes.has('fixture_rc_repair')).toBe(true);
    expect(twoCopies.executableRecipes.has('fixture_rc_job1')).toBe(true);
  });

  it('preserves fixed-loot charge quantization separately from start-kit fill quantization', () => {
    const registry = fresh();
    // capacity 5, 20 uJ/charge: fixed-loot charge 0.58 yields raw charges 2.9 -> batteryEnergy 58 uJ,
    // whereas start-kit fill 0.58 yields setInitialFill floor(0.58 * 100) = 57 uJ.
    putItem(
      registry,
      materialItem('fixture_flq_cell', {
        consumable: { capacity: 5, rechargeable: { microjoulesPerCharge: 20 } },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_flq_tool_bare', {
        category: 'tool',
        tool: { qualities: { fixtureflqq: 1 } },
        consumableSlot: {
          accepts: ['fixture_flq_cell'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(60),
        },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_flq_tool', {
        category: 'tool',
        tool: { qualities: { fixtureflqq: 1 } },
        consumableSlot: {
          accepts: ['fixture_flq_cell'],
          comesWith: 'fixture_flq_cell',
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(60),
        },
      }),
    );
    putItem(registry, materialItem('fixture_flq_out'));
    putRecipe(
      registry,
      plainRecipe('fixture_flq_57', 'fixture_flq_out', {
        timeGameMinutes: gameMinutes(2.85),
        qualities: { fixtureflqq: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_flq_58', 'fixture_flq_out', {
        timeGameMinutes: gameMinutes(2.9),
        qualities: { fixtureflqq: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_flq_59', 'fixture_flq_out', {
        timeGameMinutes: gameMinutes(2.95),
        qualities: { fixtureflqq: 1 },
      }),
    );
    registry.templates.set('fixture_flq_tpl', {
      id: 'fixture_flq_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    registry.layouts.set('site_flq_empty', simpleLayout('site_flq_empty', 'fixture_flq_tpl'));
    registry.layouts.set(
      'site_flq_loose',
      simpleLayout('site_flq_loose', 'fixture_flq_tpl', {
        buildings: [
          {
            template: 'fixture_flq_tpl',
            position: [1, 0, 1],
            rotation: 0,
            fixedLoot: [{ at: [0, 0, 0], items: [{ item: 'fixture_flq_cell', count: 1, charge: 0.58 }] }],
          },
        ],
      }),
    );
    registry.layouts.set(
      'site_flq_fitted',
      simpleLayout('site_flq_fitted', 'fixture_flq_tpl', {
        buildings: [
          {
            template: 'fixture_flq_tpl',
            position: [1, 0, 1],
            rotation: 0,
            fixedLoot: [{ at: [0, 0, 0], items: [{ item: 'fixture_flq_tool', count: 1, charge: 0.58 }] }],
          },
        ],
      }),
    );
    const scope = new Set(['fixture_flq_57', 'fixture_flq_58', 'fixture_flq_59']);

    const fixedLoose = checkStartReachability(
      registry,
      minimalStart('flq_loose', 'site_flq_loose', {
        recipes: [...scope],
        kit: pileKit([{ id: 't', item: 'fixture_flq_tool_bare', count: 1 }]),
      }),
      { sites: new Set(['site_flq_loose']), recipes: scope },
    );
    expect(fixedLoose.unproven).toEqual([]);
    expect(fixedLoose.executableRecipes.has('fixture_flq_58')).toBe(true);
    expect(fixedLoose.executableRecipes.has('fixture_flq_59')).toBe(false);

    const fixedFitted = checkStartReachability(
      registry,
      minimalStart('flq_fitted', 'site_flq_fitted', { recipes: [...scope] }),
      { sites: new Set(['site_flq_fitted']), recipes: scope },
    );
    expect(fixedFitted.unproven).toEqual([]);
    expect(fixedFitted.executableRecipes.has('fixture_flq_58')).toBe(true);
    expect(fixedFitted.executableRecipes.has('fixture_flq_59')).toBe(false);

    const startFill = checkStartReachability(
      registry,
      minimalStart('flq_start', 'site_flq_empty', {
        recipes: [...scope],
        kit: pileKit([
          { id: 't', item: 'fixture_flq_tool_bare', count: 1 },
          { id: 'c', item: 'fixture_flq_cell', count: 1, fill: 0.58 },
        ]),
      }),
      { sites: new Set(['site_flq_empty']), recipes: scope },
    );
    expect(startFill.unproven).toEqual([]);
    expect(startFill.executableRecipes.has('fixture_flq_57')).toBe(true);
    expect(startFill.executableRecipes.has('fixture_flq_58')).toBe(false);

    // Fixed-loot rechargeable cell at charge 0.585 (raw 2.925 charges) satisfies a single 2.91-charge first draw
    // without pre-flooring to 58 uJ (2.9 charges), while a follow-up draw after a 0.05-charge first step sees the
    // quantized post-draw microjoules (floor(2.925 * 20) - ceil(0.05 * 20) = 57 uJ = 2.85 charges, not 2.86).
    putItem(registry, materialItem('fixture_flq_mid'));
    putRecipe(
      registry,
      plainRecipe('fixture_flq_291', 'fixture_flq_out', {
        timeGameMinutes: gameMinutes(2.91),
        qualities: { fixtureflqq: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_flq_293', 'fixture_flq_out', {
        timeGameMinutes: gameMinutes(2.93),
        qualities: { fixtureflqq: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_flq_step1', 'fixture_flq_mid', {
        timeGameMinutes: gameMinutes(0.05),
        qualities: { fixtureflqq: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_flq_step2_ok', 'fixture_flq_out', {
        timeGameMinutes: gameMinutes(2.85),
        qualities: { fixtureflqq: 1 },
        components: [[{ item: 'fixture_flq_mid', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_flq_step2_over', 'fixture_flq_out', {
        timeGameMinutes: gameMinutes(2.86),
        qualities: { fixtureflqq: 1 },
        components: [[{ item: 'fixture_flq_mid', count: 1 }]],
      }),
    );
    // Confirm runtime matches: unquantized raw 2.925 covers 2.91, and after 0.05 draw it covers 2.85 but not 2.86.
    const rawCell: Item = { uid: 1, type: 'fixture_flq_cell', count: 1, condition: 1, charges: 0.585 * 5 };
    const rawDev: Item = {
      uid: 2,
      type: 'fixture_flq_tool_bare',
      count: 1,
      condition: 1,
      slots: { [CONSUMABLE_SLOT]: rawCell },
    };
    expect(consumableCovers(registry, rawDev, drainOver(registry, rawDev, gameMinutes(2.91)))).toBe(true);
    expect(consumableCovers(registry, rawDev, drainOver(registry, rawDev, gameMinutes(2.93)))).toBe(false);
    drawConsumable(registry, rawCell, drainOver(registry, rawDev, gameMinutes(0.05)));
    expect(consumableCovers(registry, rawDev, drainOver(registry, rawDev, gameMinutes(2.85)))).toBe(true);
    expect(consumableCovers(registry, rawDev, drainOver(registry, rawDev, gameMinutes(2.86)))).toBe(false);

    putValidLayout(
      registry,
      simpleLayout('site_flq_loose_585', 'fixture_flq_tpl', {
        buildings: [
          {
            template: 'fixture_flq_tpl',
            position: [1, 0, 1],
            rotation: 0,
            fixedLoot: [{ at: [0, 0, 0], items: [{ item: 'fixture_flq_cell', count: 1, charge: 0.585 }] }],
          },
        ],
      }),
    );
    putValidLayout(
      registry,
      simpleLayout('site_flq_fitted_585', 'fixture_flq_tpl', {
        buildings: [
          {
            template: 'fixture_flq_tpl',
            position: [1, 0, 1],
            rotation: 0,
            fixedLoot: [{ at: [0, 0, 0], items: [{ item: 'fixture_flq_tool', count: 1, charge: 0.585 }] }],
          },
        ],
      }),
    );
    const scope585 = new Set([
      'fixture_flq_291',
      'fixture_flq_293',
      'fixture_flq_step1',
      'fixture_flq_step2_ok',
      'fixture_flq_step2_over',
    ]);
    for (const [tag, siteId, kitItems] of [
      ['loose_585', 'site_flq_loose_585', [{ id: 't', item: 'fixture_flq_tool_bare', count: 1 }]],
      ['fitted_585', 'site_flq_fitted_585', []],
    ] as const) {
      const res585 = checkStartReachability(
        registry,
        minimalStart(`flq_${tag}`, siteId, { recipes: [...scope585], kit: pileKit(kitItems) }),
        { sites: new Set([siteId]), recipes: scope585 },
      );
      expect(res585.unproven).toEqual([]);
      expect(res585.executableRecipes.has('fixture_flq_291')).toBe(true);
      expect(res585.executableRecipes.has('fixture_flq_293')).toBe(false);
      expect(res585.executableRecipes.has('fixture_flq_step2_ok')).toBe(true);
      expect(res585.executableRecipes.has('fixture_flq_step2_over')).toBe(false);
    }
  });

  it('rounds loot condition bounds to hundredths to match runtime rollOnce', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_lr_part'));
    putItem(registry, materialItem('fixture_lr_out'));
    registry.itemEconomy.set('fixture_lr_part', { id: 'fixture_lr_part', notLoot: false, ...fixtureEconomy() });
    putPowerDevice(registry, { id: 'fixture_lr_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_lr_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_lr_gen_bp', {
      id: 'fixture_lr_gen_bp',
      slots: [
        {
          id: 'part',
          name: 'part',
          accepts: ['fixture_lr_part'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    for (const [id, minimum] of [
      ['fixture_lr_gen_80', 0.8],
      ['fixture_lr_gen_803', 0.803],
    ] as const) {
      putFurniture(registry, {
        ...registry.furniture.get('fixture_box')!,
        id,
        takeApart: { parts: 'fixture_lr_gen_bp' },
        power: {
          device: 'fixture_lr_gdev',
          fuelLitres: 0,
          enabled: true,
          requires: [{ slot: 'part', parts: ['fixture_lr_part'], minimum, critical: true }],
        },
      });
    }
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_lr_mill',
      workstation: { id: 'fixture_lr_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_lr_mdev', fuelLitres: 0, enabled: false },
    });
    putRecipe(registry, plainRecipe('fixture_lr_job', 'fixture_lr_out', { workstation: 'fixture_lr_ws' }));
    putLoot(registry, {
      id: 'fixture_lr_loot_804',
      rolls: [1, 1],
      entries: [{ id: 'p', item: 'fixture_lr_part', weight: 1, condition: [0.804, 0.804] }],
    });
    putLoot(registry, {
      id: 'fixture_lr_loot_796',
      rolls: [1, 1],
      entries: [{ id: 'p', item: 'fixture_lr_part', weight: 1, condition: [0.796, 0.796] }],
    });

    const runCase = (id: string, loot: string, gen: string) => {
      const tplId = `fixture_lr_tpl_${id}`;
      const siteId = `site_lr_${id}`;
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [3, 1, 1],
        layers: [['BGM']],
        palette: {
          B: { furniture: 'fixture_box', loot },
          G: { furniture: gen },
          M: { furniture: 'fixture_lr_mill' },
        },
      });
      putValidLayout(registry, simpleLayout(siteId, tplId));
      const scope = new Set(['fixture_lr_job']);
      return checkStartReachability(registry, minimalStart(`lr_${id}`, siteId, { recipes: [...scope] }), {
        sites: new Set([siteId]),
        recipes: scope,
      });
    };

    // [0.804, 0.804] rounds to 0.80: fails minimum 0.803, passes minimum 0.80.
    const r804Fail = runCase('804_fail', 'fixture_lr_loot_804', 'fixture_lr_gen_803');
    expect(r804Fail.unproven).toEqual([]);
    expect(r804Fail.executableRecipes.has('fixture_lr_job')).toBe(false);

    const r804Pass = runCase('804_pass', 'fixture_lr_loot_804', 'fixture_lr_gen_80');
    expect(r804Pass.unproven).toEqual([]);
    expect(r804Pass.executableRecipes.has('fixture_lr_job')).toBe(true);

    // [0.796, 0.796] rounds to 0.80: passes minimum 0.80, fails minimum 0.803.
    const r796Pass = runCase('796_pass', 'fixture_lr_loot_796', 'fixture_lr_gen_80');
    expect(r796Pass.unproven).toEqual([]);
    expect(r796Pass.executableRecipes.has('fixture_lr_job')).toBe(true);

    const r796Fail = runCase('796_fail', 'fixture_lr_loot_796', 'fixture_lr_gen_803');
    expect(r796Fail.unproven).toEqual([]);
    expect(r796Fail.executableRecipes.has('fixture_lr_job')).toBe(false);
  });

  it('preserves exact wear-roundtrip arithmetic for drawn vehicle condition bounds', () => {
    const registry = fresh();
    const { car, wheelItem, bareFit, vehBase, mountId } = fixtureLightVehicleKit(registry);
    registry.items.set('fixture_vw_frame', {
      ...wheelItem,
      id: 'fixture_vw_frame',
      vehicle: { ...vehBase, mount: mountId, capabilities: ['light'], group: undefined },
    });
    registry.items.set('fixture_vw_part', {
      ...wheelItem,
      id: 'fixture_vw_part',
      vehicle: { ...vehBase, mount: mountId, capabilities: ['light'], group: undefined },
    });
    putItem(registry, materialItem('fixture_vw_out'));
    putPowerDevice(registry, { id: 'fixture_vw_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_vw_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_vw_gen_bp', {
      id: 'fixture_vw_gen_bp',
      slots: [
        {
          id: 'part',
          name: 'part',
          accepts: ['fixture_vw_part'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    for (const [id, minimum] of [
      ['fixture_vw_gen_20', 0.2],
      ['fixture_vw_gen_19', 0.19],
    ] as const) {
      putFurniture(registry, {
        ...registry.furniture.get('fixture_box')!,
        id,
        takeApart: { parts: 'fixture_vw_gen_bp' },
        power: {
          device: 'fixture_vw_gdev',
          fuelLitres: 0,
          enabled: true,
          requires: [{ slot: 'part', parts: ['fixture_vw_part'], minimum, critical: true }],
        },
      });
    }
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_vw_mill',
      workstation: { id: 'fixture_vw_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_vw_mdev', fuelLitres: 0, enabled: false },
    });
    putRecipe(registry, plainRecipe('fixture_vw_job', 'fixture_vw_out', { workstation: 'fixture_vw_ws' }));

    registry.items.set('fixture_vw_dummy', {
      ...wheelItem,
      id: 'fixture_vw_dummy',
      vehicle: { ...vehBase, mount: mountId, capabilities: ['light'], group: 'vwdummy' },
    });
    // Constant draw mean 0.2 -> worn = 1 - 0.2 -> condition = 1 - worn = 0.19999999999999996 < 0.2.
    putVehicleState(registry, {
      id: 'fixture_vw_state',
      severitySwing: 0,
      groups: { vwdummy: { gone: 0.5 } },
      mustTake: ['vwdummy'],
      condition: { mean: 0.2, spread: 0 },
      damaged: { share: 0, mean: 0.2, spread: 0 },
      fuel: { dry: 1, most: 0 },
      battery: { flat: 1, most: 0 },
      kit: 0,
    });
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_vw_bp',
      fittings: [
        { ...bareFit, id: 'frame', part: 'fixture_vw_frame', supportedBy: [] },
        { ...bareFit, id: 'dummy', part: 'fixture_vw_dummy', supportedBy: [] },
        {
          ...bareFit,
          id: 'donor',
          part: 'fixture_vw_part',
          supportedBy: [],
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: {} },
        },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);

    const runCase = (id: string, gen: string) => {
      const tplId = `fixture_vw_tpl_${id}`;
      const siteId = `site_vw_${id}`;
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [2, 1, 1],
        layers: [['GM']],
        palette: { G: { furniture: gen }, M: { furniture: 'fixture_vw_mill' } },
      });
      putValidLayout(
        registry,
        simpleLayout(siteId, tplId, {
          bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
          vehicles: [
            {
              blueprint: 'fixture_vw_bp',
              placementKey: `vvw_${id}`,
              position: [12, 0.5, 12],
              facing: 'n',
              state: 'fixture_vw_state',
            },
          ],
        }),
      );
      const scope = new Set(['fixture_vw_job']);
      return checkStartReachability(registry, minimalStart(`vw_${id}`, siteId, { recipes: [...scope] }), {
        sites: new Set([siteId]),
        recipes: scope,
      });
    };

    const atExact02 = runCase('exact_20', 'fixture_vw_gen_20');
    expect(atExact02.unproven).toEqual([]);
    expect(atExact02.executableRecipes.has('fixture_vw_job')).toBe(false);

    const at019 = runCase('at_19', 'fixture_vw_gen_19');
    expect(at019.unproven).toEqual([]);
    expect(at019.executableRecipes.has('fixture_vw_job')).toBe(true);
  });

  it('requires a surviving vehicle and surviving supports for occupied and vacant vehicle mounts', () => {
    const registry = fresh();
    const { car, wheelItem, bareFit, vehBase, mountId } = fixtureLightVehicleKit(registry);
    registry.vehicleMounts.set('fixture_os_mount', {
      id: 'fixture_os_mount',
      name: 'fixture_os_mount',
      capability: 'light',
    });
    registry.items.set('fixture_os_frame', {
      ...wheelItem,
      id: 'fixture_os_frame',
      vehicle: {
        ...vehBase,
        mount: mountId,
        capabilities: ['light'],
        group: undefined,
        sites: { slot: 'Fixture slot' },
      },
    });
    registry.items.set('fixture_os_seat', {
      ...wheelItem,
      id: 'fixture_os_seat',
      vehicle: { ...vehBase, mount: mountId, capabilities: ['light'], group: undefined },
    });
    registry.items.set('fixture_os_wheel', {
      ...wheelItem,
      id: 'fixture_os_wheel',
      vehicle: { ...vehBase, mount: 'fixture_os_mount', capabilities: ['light'], group: undefined },
    });
    registry.items.set('fixture_os_spare', {
      ...wheelItem,
      id: 'fixture_os_spare',
      vehicle: { ...vehBase, mount: 'fixture_os_mount', capabilities: ['light'], group: undefined },
    });
    putItem(registry, materialItem('fixture_os_wrench', { category: 'tool', tool: { qualities: { fixtureosw: 1 } } }));
    for (const id of ['fixture_os_wheel', 'fixture_os_spare', 'fixture_os_wrench']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    putRecipe(
      registry,
      plainRecipe('fixture_os_make_spare', 'fixture_os_spare', {
        components: [[{ item: 'fixture_os_frame', count: 1 }]],
      }),
    );

    // 1. Sole occupied fitting: peeling it calls endVehicle, so neither another spare nor the same part can be reinstalled.
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_os_sole_bp',
      fittings: [
        {
          ...bareFit,
          id: 'only_wheel',
          part: 'fixture_os_wheel',
          supportedBy: [],
          service: { mount: 'fixture_os_mount', timeGameMinutes: gameMinutes(1), qualities: { fixtureosw: 1 } },
        },
      ],
    });
    // 2. Two-part vehicle: frame survives while only_wheel is swapped.
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_os_with_frame_bp',
      fittings: [
        { ...bareFit, id: 'frame', part: 'fixture_os_frame', supportedBy: [] },
        {
          ...bareFit,
          id: 'only_wheel',
          part: 'fixture_os_wheel',
          supportedBy: ['frame'],
          site: { provider: 'fixture_os_frame', key: 'slot' },
          service: { mount: 'fixture_os_mount', timeGameMinutes: gameMinutes(1), qualities: { fixtureosw: 1 } },
        },
      ],
    });
    // 3. Vacant site supported by removable frame + unrelated seat: peeling frame to craft spare destroys vac_site's support.
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_os_peeled_sup_bp',
      fittings: [
        {
          ...bareFit,
          id: 'frame',
          part: 'fixture_os_frame',
          supportedBy: [],
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixtureosw: 1 } },
        },
        { ...bareFit, id: 'seat', part: 'fixture_os_seat', supportedBy: [] },
        {
          ...bareFit,
          id: 'vac_site',
          part: 'fixture_os_spare',
          supportedBy: ['frame'],
          site: { provider: 'fixture_os_frame', key: 'slot' },
          service: { mount: 'fixture_os_mount', timeGameMinutes: gameMinutes(1), qualities: { fixtureosw: 1 } },
        },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);

    for (const [id, vehicle] of [
      [
        'sole',
        {
          blueprint: 'fixture_os_sole_bp',
          placementKey: 'vos_sole',
          position: [12, 0.5, 12] as [number, number, number],
          facing: 'n' as const,
        },
      ],
      [
        'framed',
        {
          blueprint: 'fixture_os_with_frame_bp',
          placementKey: 'vos_framed',
          position: [12, 0.5, 12] as [number, number, number],
          facing: 'n' as const,
        },
      ],
      [
        'peeled_sup',
        {
          blueprint: 'fixture_os_peeled_sup_bp',
          placementKey: 'vos_peeled_sup',
          position: [12, 0.5, 12] as [number, number, number],
          facing: 'n' as const,
          removed: ['vac_site'],
        },
      ],
    ] satisfies [string, NonNullable<ReturnType<typeof simpleLayout>['vehicles']>[number]][]) {
      const tplId = `fixture_os_tpl_${id}`;
      const siteId = `site_os_${id}`;
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [1, 1, 1],
        layers: [['B']],
        palette: { B: { furniture: 'fixture_box' } },
      });
      putValidLayout(
        registry,
        simpleLayout(siteId, tplId, { bounds: { x0: 0, z0: 0, x1: 24, z1: 24 }, vehicles: [vehicle] }),
      );
    }

    const emptyScope = new Set<string>();
    const soleRes = checkStartReachability(
      registry,
      minimalStart('os_sole', 'site_os_sole', {
        recipes: [],
        kit: pileKit([
          { id: 'w', item: 'fixture_os_wrench', count: 1 },
          { id: 's', item: 'fixture_os_spare', count: 1 },
        ]),
      }),
      { sites: new Set(['site_os_sole']), recipes: emptyScope },
    );
    expect(soleRes.unproven).toEqual([]);
    const soleOrphans = checkSourceSinkLints(registry, soleRes, { recipes: emptyScope }).map(({ path }) => path);
    // Removal quality still credits the wrench, while both spares lack a surviving vehicle to mount onto.
    expect(soleOrphans).not.toContain('items:fixture_os_wrench');
    expect(soleOrphans).toContain('items:fixture_os_spare');
    expect(soleOrphans).toContain('items:fixture_os_wheel');

    const framedRes = checkStartReachability(
      registry,
      minimalStart('os_framed', 'site_os_framed', {
        recipes: [],
        kit: pileKit([
          { id: 'w', item: 'fixture_os_wrench', count: 1 },
          { id: 's', item: 'fixture_os_spare', count: 1 },
        ]),
      }),
      { sites: new Set(['site_os_framed']), recipes: emptyScope },
    );
    expect(framedRes.unproven).toEqual([]);
    const framedOrphans = checkSourceSinkLints(registry, framedRes, { recipes: emptyScope }).map(({ path }) => path);
    expect(framedOrphans).not.toContain('items:fixture_os_spare');
    expect(framedOrphans).not.toContain('items:fixture_os_wheel');

    const peeledSupScope = new Set(['fixture_os_make_spare']);
    const peeledSupRes = checkStartReachability(
      registry,
      minimalStart('os_peeled_sup', 'site_os_peeled_sup', {
        recipes: [...peeledSupScope],
        kit: pileKit([{ id: 'w', item: 'fixture_os_wrench', count: 1 }]),
      }),
      { sites: new Set(['site_os_peeled_sup']), recipes: peeledSupScope },
    );
    expect(peeledSupRes.unproven).toEqual([]);
    expect(checkSourceSinkLints(registry, peeledSupRes, { recipes: peeledSupScope }).map(({ path }) => path)).toContain(
      'items:fixture_os_spare',
    );
  });

  it('validates vacant vehicle support assignments against runtime site provider rules', () => {
    const registry = fresh();
    const { car, wheelItem, bareFit, vehBase, mountId } = fixtureLightVehicleKit(registry);
    registry.vehicleMounts.set('fixture_vp_sup_mount', {
      id: 'fixture_vp_sup_mount',
      name: 'fixture_vp_sup_mount',
      capability: 'light',
    });
    registry.vehicleMounts.set('fixture_vp_child_mount', {
      id: 'fixture_vp_child_mount',
      name: 'fixture_vp_child_mount',
      capability: 'light',
    });
    registry.items.set('fixture_vp_frame', {
      ...wheelItem,
      id: 'fixture_vp_frame',
      vehicle: {
        ...vehBase,
        mount: mountId,
        capabilities: ['light'],
        group: undefined,
        sites: { support: 'Support slot' },
      },
    });
    registry.items.set('fixture_vp_prov_a', {
      ...wheelItem,
      id: 'fixture_vp_prov_a',
      vehicle: {
        ...vehBase,
        mount: 'fixture_vp_sup_mount',
        capabilities: ['light'],
        group: undefined,
        sites: { child: 'Child slot' },
      },
    });
    registry.items.set('fixture_vp_other_b', {
      ...wheelItem,
      id: 'fixture_vp_other_b',
      vehicle: { ...vehBase, mount: 'fixture_vp_sup_mount', capabilities: ['light'], group: undefined },
    });
    registry.items.set('fixture_vp_child_spare', {
      ...wheelItem,
      id: 'fixture_vp_child_spare',
      vehicle: { ...vehBase, mount: 'fixture_vp_child_mount', capabilities: ['light'], group: undefined },
    });
    putItem(registry, materialItem('fixture_vp_wrench', { category: 'tool', tool: { qualities: { fixturevpw: 1 } } }));
    for (const id of ['fixture_vp_prov_a', 'fixture_vp_other_b', 'fixture_vp_child_spare', 'fixture_vp_wrench']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }

    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_vp_bp',
      fittings: [
        { ...bareFit, id: 'frame', part: 'fixture_vp_frame', supportedBy: [] },
        {
          ...bareFit,
          id: 'sup',
          part: 'fixture_vp_prov_a',
          supportedBy: ['frame'],
          site: { provider: 'fixture_vp_frame', key: 'support' },
          service: { mount: 'fixture_vp_sup_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturevpw: 1 } },
        },
        {
          ...bareFit,
          id: 'child',
          part: 'fixture_vp_child_spare',
          supportedBy: ['sup'],
          site: { provider: 'fixture_vp_prov_a', key: 'child' },
          service: { mount: 'fixture_vp_child_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturevpw: 1 } },
        },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);

    registry.templates.set('fixture_vp_tpl', {
      id: 'fixture_vp_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    putValidLayout(
      registry,
      simpleLayout('site_vp', 'fixture_vp_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_vp_bp',
            placementKey: 'vvp_1',
            position: [12, 0.5, 12],
            facing: 'n',
            removed: ['sup', 'child'],
          },
        ],
      }),
    );
    const scope = new Set<string>();

    // Negative: fixture_vp_other_b shares sup's mount but is not child's site.provider fixture_vp_prov_a.
    const wrongSupport = checkStartReachability(
      registry,
      minimalStart('vp_wrong', 'site_vp', {
        recipes: [],
        kit: pileKit([
          { id: 'w', item: 'fixture_vp_wrench', count: 1 },
          { id: 'b', item: 'fixture_vp_other_b', count: 1 },
          { id: 'c', item: 'fixture_vp_child_spare', count: 1 },
        ]),
      }),
      { sites: new Set(['site_vp']), recipes: scope },
    );
    expect(wrongSupport.unproven).toEqual([]);
    expect(checkSourceSinkLints(registry, wrongSupport, { recipes: scope }).map(({ path }) => path)).toContain(
      'items:fixture_vp_child_spare',
    );

    // Positive: fixture_vp_prov_a satisfies vehicleSitesIssues and admits fixture_vp_child_spare.
    const rightSupport = checkStartReachability(
      registry,
      minimalStart('vp_right', 'site_vp', {
        recipes: [],
        kit: pileKit([
          { id: 'w', item: 'fixture_vp_wrench', count: 1 },
          { id: 'a', item: 'fixture_vp_prov_a', count: 1 },
          { id: 'c', item: 'fixture_vp_child_spare', count: 1 },
        ]),
      }),
      { sites: new Set(['site_vp']), recipes: scope },
    );
    expect(rightSupport.unproven).toEqual([]);
    expect(checkSourceSinkLints(registry, rightSupport, { recipes: scope }).map(({ path }) => path)).not.toContain(
      'items:fixture_vp_child_spare',
    );
  });

  it('prunes stock-infeasible support prefixes and reports unproven-vehicle-mount on cap truncation', () => {
    const registry = fresh();
    const { car, wheelItem, bareFit, vehBase, mountId } = fixtureLightVehicleKit(registry);
    registry.vehicleMounts.set('fixture_se_sup_mount', {
      id: 'fixture_se_sup_mount',
      name: 'fixture_se_sup_mount',
      capability: 'light',
    });
    registry.vehicleMounts.set('fixture_se_target_mount', {
      id: 'fixture_se_target_mount',
      name: 'fixture_se_target_mount',
      capability: 'light',
    });
    const supIds = Array.from({ length: 8 }, (_, i) => `sup${i}`);
    registry.items.set('fixture_se_frame', {
      ...wheelItem,
      id: 'fixture_se_frame',
      vehicle: {
        ...vehBase,
        mount: mountId,
        capabilities: ['light'],
        group: undefined,
        sites: {
          ...Object.fromEntries(supIds.map((id) => [id, `Support slot ${id}`])),
          target: 'Target slot',
        },
      },
    });
    for (const id of ['fixture_se_a', 'fixture_se_b', 'fixture_se_c1', 'fixture_se_c2']) {
      registry.items.set(id, {
        ...wheelItem,
        id,
        size: [1, 1],
        vehicle: { ...vehBase, mount: 'fixture_se_sup_mount', capabilities: ['light'], group: undefined },
      });
    }
    registry.items.set('fixture_se_target', {
      ...wheelItem,
      id: 'fixture_se_target',
      size: [1, 1],
      vehicle: { ...vehBase, mount: 'fixture_se_target_mount', capabilities: ['light'], group: undefined },
    });
    putItem(registry, materialItem('fixture_se_wrench', { category: 'tool', tool: { qualities: { fixturesew: 1 } } }));
    for (const id of [
      'fixture_se_a',
      'fixture_se_b',
      'fixture_se_c1',
      'fixture_se_c2',
      'fixture_se_target',
      'fixture_se_wrench',
    ]) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }

    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_se_bp',
      fittings: [
        { ...bareFit, id: 'frame', part: 'fixture_se_frame', supportedBy: [] },
        ...supIds.map((id) => ({
          ...bareFit,
          id,
          part: 'fixture_se_b',
          supportedBy: ['frame'],
          site: { provider: 'fixture_se_frame', key: id },
          service: { mount: 'fixture_se_sup_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturesew: 1 } },
        })),
        {
          ...bareFit,
          id: 'target',
          part: 'fixture_se_target',
          supportedBy: ['frame', ...supIds],
          site: { provider: 'fixture_se_frame', key: 'target' },
          service: { mount: 'fixture_se_target_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturesew: 1 } },
        },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);

    // 1. Stock-pruned enumeration: 1x A and 8x B across 8 vacant supports stays within the support-prefix combo cap
    // (see `packages/engine/src/core/reachability.ts`, `MAX_SUPPORT_SPARE_COMBOS`) and proves target.
    registry.templates.set('fixture_se_tpl_pruned', {
      id: 'fixture_se_tpl_pruned',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    const seVehicle = {
      blueprint: 'fixture_se_bp',
      placementKey: 'vse_1',
      position: [12, 0.5, 12] as [number, number, number],
      facing: 'n' as const,
      removed: [...supIds, 'target'],
    };
    putValidLayout(
      registry,
      simpleLayout('site_se_pruned', 'fixture_se_tpl_pruned', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [seVehicle],
      }),
    );
    const emptyScope = new Set<string>();
    const prunedRes = checkStartReachability(
      registry,
      minimalStart('se_pruned', 'site_se_pruned', {
        recipes: [],
        kit: pileKit([
          { id: 'w', item: 'fixture_se_wrench', count: 1 },
          { id: 'a', item: 'fixture_se_a', count: 1 },
          { id: 'b', item: 'fixture_se_b', count: 8 },
          { id: 't', item: 'fixture_se_target', count: 1 },
        ]),
      }),
      { sites: new Set(['site_se_pruned']), recipes: emptyScope },
    );
    expect(prunedRes.unproven).toEqual([]);
    expect(checkSourceSinkLints(registry, prunedRes, { recipes: emptyScope })).toEqual([]);

    // 2. Cap truncation: two mutually exclusive branches each supply 8 copies (c1 vs c2+target). All 2^8 combos pass
    // per-item bounds, so every retained prefix up to `MAX_SUPPORT_SPARE_COMBOS` picks c1 on sup0 (mutually exclusive
    // with target), emitting unproven.
    const seStyleId = registry.mapStyles.keys().next().value!;
    registry.mapPieces.set('fixture_se_piece_c1', {
      id: 'fixture_se_piece_c1',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      style: seStyleId,
      layers: [['B']],
      palette: {
        B: {
          furniture: 'fixture_box',
          groundLoot: { kind: 'fixed', items: [{ item: 'fixture_se_c1', count: 8 }] },
        },
      },
      ownership: { layers: [['.']] },
      anchors: {},
      ports: [],
    });
    registry.mapPieces.set('fixture_se_piece_c2', {
      id: 'fixture_se_piece_c2',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      style: seStyleId,
      layers: [['B']],
      palette: {
        B: {
          furniture: 'fixture_box',
          groundLoot: {
            kind: 'fixed',
            items: [
              { item: 'fixture_se_c2', count: 8 },
              { item: 'fixture_se_target', count: 1 },
            ],
          },
        },
      },
      ownership: { layers: [['.']] },
      anchors: {},
      ports: [],
    });
    registry.mapAssemblies.set('fixture_se_asm', {
      id: 'fixture_se_asm',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      slots: [
        {
          id: 'pick',
          at: [0, 0, 0],
          size: [1, 1, 1],
          turn: 0,
          choices: [
            { ref: { kind: 'piece', id: 'fixture_se_piece_c1' }, weight: 1 },
            { ref: { kind: 'piece', id: 'fixture_se_piece_c2' }, weight: 1 },
          ],
        },
      ],
      joins: [],
      anchors: {},
      ports: [],
    });
    putValidLayout(registry, {
      ...simpleLayout('site_se_trunc', 'fixture_se_tpl_pruned', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [seVehicle],
      }),
      buildings: [
        { template: 'fixture_se_tpl_pruned', position: [1, 0, 1], rotation: 0 },
        { template: 'fixture_se_asm', position: [4, 0, 1], rotation: 0 },
      ],
    });
    const truncRes = checkStartReachability(
      registry,
      minimalStart('se_trunc', 'site_se_trunc', {
        recipes: [],
        kit: pileKit([{ id: 'w', item: 'fixture_se_wrench', count: 1 }]),
      }),
      { sites: new Set(['site_se_trunc']), recipes: emptyScope },
    );
    expect(truncRes.unproven).toEqual([]);
    const truncLints = checkSourceSinkLints(registry, truncRes, { recipes: emptyScope });
    expect(truncLints).toContainEqual(
      expect.objectContaining({ code: 'unproven-vehicle-mount', path: 'items:fixture_se_target' }),
    );
  });

  it('credits factory tank contents on dry vehicle fuel draws without double-crediting drawn fuel', () => {
    const registry = fresh();
    const { car, wheelItem, bareFit, vehBase, mountId } = fixtureLightVehicleKit(registry);
    const engineFit = car.fittings.find((f) => baseline.items.get(f.part)!.vehicle!.engine !== undefined)!;
    const engineFuel = baseline.items.get(engineFit.part)!.vehicle!.engine!.fuel;
    const otherLiquid = [...registry.liquids.keys()].find((l) => l !== engineFuel)!;
    const baseTank = [...registry.items.values()].find((item) => item.vessel !== undefined)!;
    registry.items.set('fixture_ft_tank_same', {
      ...wheelItem,
      id: 'fixture_ft_tank_same',
      vehicle: { ...vehBase, mount: undefined, capabilities: ['fuel'], group: undefined },
      vessel: {
        ...baseTank.vessel!,
        capacityMicrolitres: 100,
        accepts: [engineFuel],
        initialContents: { kind: 'filled', liquid: engineFuel, volumeMicrolitres: 100 },
      },
    });
    registry.items.set('fixture_ft_tank_other', {
      ...wheelItem,
      id: 'fixture_ft_tank_other',
      vehicle: { ...vehBase, mount: undefined, capabilities: ['fuel'], group: undefined },
      vessel: {
        ...baseTank.vessel!,
        capacityMicrolitres: 100,
        accepts: [engineFuel, otherLiquid],
        initialContents: { kind: 'filled', liquid: otherLiquid, volumeMicrolitres: 100 },
      },
    });
    registry.items.set('fixture_ft_frame', {
      ...wheelItem,
      id: 'fixture_ft_frame',
      vehicle: { ...vehBase, mount: mountId, capabilities: ['light'], group: undefined },
    });
    putItem(registry, materialItem('fixture_ft_out'));
    putRecipe(
      registry,
      plainRecipe('fixture_ft_use_100', 'fixture_ft_out', {
        components: [[{ liquid: engineFuel, volumeMicrolitres: 100 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_ft_use_120', 'fixture_ft_out', {
        components: [[{ liquid: engineFuel, volumeMicrolitres: 120 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_ft_use_other', 'fixture_ft_out', {
        components: [[{ liquid: otherLiquid, volumeMicrolitres: 100 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_ft_use_drawn', 'fixture_ft_out', {
        components: [[{ liquid: engineFuel, volumeMicrolitres: 40 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_ft_use_both', 'fixture_ft_out', {
        components: [
          [{ liquid: otherLiquid, volumeMicrolitres: 100 }],
          [{ liquid: engineFuel, volumeMicrolitres: 40 }],
        ],
      }),
    );

    registry.items.set('fixture_ft_dummy', {
      ...wheelItem,
      id: 'fixture_ft_dummy',
      vehicle: { ...vehBase, mount: mountId, capabilities: ['light'], group: 'ftdummy' },
    });
    putVehicleState(registry, {
      id: 'fixture_ft_state',
      severitySwing: 0,
      groups: { ftdummy: { gone: 0.5 } },
      mustTake: ['ftdummy'],
      condition: { mean: 1, spread: 0 },
      damaged: { share: 0, mean: 1, spread: 0 },
      fuel: { dry: 0.5, most: 0.5 },
      battery: { flat: 1, most: 0 },
      kit: 0,
    });
    const cleanEngineFit = { ...engineFit, drive: undefined, site: undefined, stowed: undefined, service: undefined };
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_ft_bp_same',
      fittings: [
        { ...cleanEngineFit, id: 'eng', supportedBy: [] },
        { ...bareFit, id: 'dummy', part: 'fixture_ft_dummy', supportedBy: [] },
        { ...bareFit, id: 'tank', part: 'fixture_ft_tank_same', supportedBy: [] },
      ],
    });
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_ft_bp_other',
      fittings: [
        { ...cleanEngineFit, id: 'eng', supportedBy: [] },
        { ...bareFit, id: 'dummy', part: 'fixture_ft_dummy', supportedBy: [] },
        { ...bareFit, id: 'tank', part: 'fixture_ft_tank_other', supportedBy: [] },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);

    for (const [id, blueprint] of [
      ['same', 'fixture_ft_bp_same'],
      ['other', 'fixture_ft_bp_other'],
    ] as const) {
      const tplId = `fixture_ft_tpl_${id}`;
      const siteId = `site_ft_${id}`;
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [1, 1, 1],
        layers: [['B']],
        palette: { B: { furniture: 'fixture_box' } },
      });
      putValidLayout(
        registry,
        simpleLayout(siteId, tplId, {
          bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
          vehicles: [
            {
              blueprint,
              placementKey: `vft_${id}`,
              position: [12, 0.5, 12],
              facing: 'n',
              state: 'fixture_ft_state',
            },
          ],
        }),
      );
    }

    // Same liquid: dry draw keeps factory 100 uL (passes 100 uL), never double-credits 100 + 49 (fails 120 uL).
    const sameScope = new Set(['fixture_ft_use_100', 'fixture_ft_use_120']);
    const sameRes = checkStartReachability(
      registry,
      minimalStart('ft_same', 'site_ft_same', { recipes: [...sameScope] }),
      { sites: new Set(['site_ft_same']), recipes: sameScope },
    );
    expect(sameRes.unproven).toEqual([]);
    expect(sameRes.executableRecipes.has('fixture_ft_use_100')).toBe(true);
    expect(sameRes.executableRecipes.has('fixture_ft_use_120')).toBe(false);

    // Distinct liquids: dry draw keeps factory 100 uL otherLiquid, positive draw gives <= 49 uL engineFuel, never both.
    const otherScope = new Set(['fixture_ft_use_other', 'fixture_ft_use_drawn', 'fixture_ft_use_both']);
    const otherRes = checkStartReachability(
      registry,
      minimalStart('ft_other', 'site_ft_other', { recipes: [...otherScope] }),
      { sites: new Set(['site_ft_other']), recipes: otherScope },
    );
    expect(otherRes.unproven).toEqual([]);
    expect(otherRes.executableRecipes.has('fixture_ft_use_other')).toBe(true);
    expect(otherRes.executableRecipes.has('fixture_ft_use_drawn')).toBe(true);
    expect(otherRes.executableRecipes.has('fixture_ft_use_both')).toBe(false);
  });

  it('keeps passing housings without failure.among operational', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_hb_cell'));
    putItem(registry, materialItem('fixture_hb_out'));
    putPowerDevice(registry, { id: 'fixture_hb_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, {
      id: 'fixture_hb_bdev',
      kind: 'battery',
      priority: 1,
      capacityWh: 50,
      chargeEfficiency: 1,
      dischargeEfficiency: 1,
    });
    putPowerDevice(registry, { id: 'fixture_hb_mdev', kind: 'consumer', priority: 2, demandWatts: 100 });
    registry.partBlueprints.set('fixture_hb_gen_bp', {
      id: 'fixture_hb_gen_bp',
      slots: [
        {
          id: 'cell',
          name: 'cell',
          accepts: ['fixture_hb_cell'],
          initial: { item: 'fixture_hb_cell', condition: [0.8, 0.8] },
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    // Housing with passing initial part and NO failure.among starts working with 0 loose parts.
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_hb_gen',
      takeApart: { parts: 'fixture_hb_gen_bp' },
      power: {
        device: 'fixture_hb_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'cell', parts: ['fixture_hb_cell'], minimum: 0.5, critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_hb_bat',
      power: { device: 'fixture_hb_bdev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_hb_mill',
      workstation: { id: 'fixture_hb_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_hb_mdev', fuelLitres: 0, enabled: false },
    });
    putRecipe(registry, plainRecipe('fixture_hb_job', 'fixture_hb_out', { workstation: 'fixture_hb_ws' }));

    registry.templates.set('fixture_hb_tpl', {
      id: 'fixture_hb_tpl',
      lootContext: fixtureLootContext(),
      size: [12, 1, 1],
      layers: [['GMBBBBBBBBBB']],
      palette: {
        G: { furniture: 'fixture_hb_gen' },
        M: { furniture: 'fixture_hb_mill' },
        B: { furniture: 'fixture_hb_bat' },
      },
    });
    registry.layouts.set('site_hb', simpleLayout('site_hb', 'fixture_hb_tpl'));
    const scope = new Set(['fixture_hb_job']);
    const res = checkStartReachability(registry, minimalStart('hb_check', 'site_hb', { recipes: [...scope] }), {
      sites: new Set(['site_hb']),
      recipes: scope,
    });
    expect(res.unproven).toEqual([]);
    expect(res.executableRecipes.has('fixture_hb_job')).toBe(true);
  });

  it('prunes dominated risky relays when optional relay subsets exceed MAX_POWER_SUBSETS', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_pp_out'));
    // Jointly necessary generators (60 W + 70 W >= 100 W, neither sufficient alone) keep generator
    // domination from short-circuiting the risky-relay branch.
    putPowerDevice(registry, {
      id: 'fixture_pp_gdev_a',
      kind: 'generator',
      priority: 0,
      outputWatts: 60,
      tank: { liquid: 'petrol', capacityLitres: 10 },
      burnLitresPerGameHour: 1,
    });
    putPowerDevice(registry, {
      id: 'fixture_pp_gdev_b',
      kind: 'generator',
      priority: 0,
      outputWatts: 70,
      tank: { liquid: 'petrol', capacityLitres: 10 },
      burnLitresPerGameHour: 1,
    });
    putPowerDevice(registry, { id: 'fixture_pp_mdev', kind: 'consumer', priority: 2, demandWatts: 100 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pp_gen_a',
      power: { device: 'fixture_pp_gdev_a', fuelLitres: 5, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pp_gen_b',
      power: { device: 'fixture_pp_gdev_b', fuelLitres: 5, enabled: true, sockets: ONE_SOCKET },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_pp_mill',
      workstation: { id: 'fixture_pp_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_pp_mdev', fuelLitres: 0, enabled: false, sockets: ONE_SOCKET },
    });
    const buildings: NonNullable<SiteLayoutDef['buildings']> = [];
    const addBuilding = (tplId: string, furnId: string, x: number) => {
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [1, 1, 1],
        layers: [['X']],
        palette: { X: { furniture: furnId } },
      });
      buildings.push({ template: tplId, position: [x, 0, 1], rotation: 0 });
    };
    addBuilding('fixture_pp_tpl_mill', 'fixture_pp_mill', 1);
    addBuilding('fixture_pp_tpl_gen_a', 'fixture_pp_gen_a', 4);
    addBuilding('fixture_pp_tpl_gen_b', 'fixture_pp_gen_b', 7);
    // 15 distinct 3-socket risky relays (active lower-priority consumers with distinct demandWatts)
    // exceed `packages/engine/src/core/reachabilityPower.ts`, `MAX_POWER_SUBSETS` unless risky-relay pruning cuts them.
    for (let i = 0; i < 15; i += 1) {
      const devId = `fixture_pp_rdev_${i}`;
      const furnId = `fixture_pp_relay_${i}`;
      putPowerDevice(registry, { id: devId, kind: 'consumer', priority: 3, demandWatts: 10 + i });
      putFurniture(registry, {
        ...registry.furniture.get('fixture_box')!,
        id: furnId,
        power: { device: devId, fuelLitres: 0, enabled: true, sockets: THREE_SOCKETS },
      });
      addBuilding(`fixture_pp_tpl_r_${i}`, furnId, 10 + i * 3);
    }
    putRecipe(
      registry,
      plainRecipe('fixture_pp_job', 'fixture_pp_out', {
        workstation: 'fixture_pp_ws',
        timeGameMinutes: gameMinutes(10),
      }),
    );
    putValidLayout(registry, {
      ...simpleLayout('site_pp', 'fixture_pp_tpl_mill'),
      bounds: { x0: 0, z0: 0, x1: 60, z1: 8 },
      buildings,
    });
    const scope = new Set(['fixture_pp_job']);
    const res = checkStartReachability(
      registry,
      minimalStart('pp_check', 'site_pp', {
        recipes: [...scope],
        kit: pileKit([{ id: 'cables', item: 'power_cable', count: 17 }]),
      }),
      { sites: new Set(['site_pp']), recipes: scope },
    );
    expect(res.unproven).toEqual([]);
    expect(res.executableRecipes.has('fixture_pp_job')).toBe(true);
  });

  it('deduplicates multi-item service spends across all affected items in constructive and skill search', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    const topBand = [...registry.inventory.values()]
      .find((i) => i.capability === 'player')!
      .conditionBands.at(-1)!.word;
    putItem(registry, materialItem('fixture_ms_fuse'));
    putItem(registry, materialItem('fixture_ms_resistor'));
    putItem(registry, materialItem('fixture_ms_out'));
    putPowerDevice(registry, { id: 'fixture_ms_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_ms_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_ms_gen_bp', {
      id: 'fixture_ms_gen_bp',
      slots: [
        {
          id: 'fuse',
          name: 'fuse',
          accepts: ['fixture_ms_fuse'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
        {
          id: 'resistor',
          name: 'resistor',
          accepts: ['fixture_ms_resistor'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_ms_gen',
      takeApart: { parts: 'fixture_ms_gen_bp' },
      power: {
        device: 'fixture_ms_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [
          { slot: 'fuse', parts: ['fixture_ms_fuse'], minimum: 0.5, critical: true },
          { slot: 'resistor', parts: ['fixture_ms_resistor'], minimum: 0.5, critical: true },
        ],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_ms_mill',
      workstation: { id: 'fixture_ms_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_ms_mdev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_ms_repair', 'fixture_ms_fuse', {
        kind: 'repair',
        repair: { amount: 0.4, perSkill: 0, skill: 'crafting', ceiling: topBand },
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        workstation: 'fixture_ms_ws',
      }),
    );
    putRecipe(registry, plainRecipe('fixture_ms_job1', 'fixture_ms_out', { skills: { crafting: 1 } }));
    registry.templates.set('fixture_ms_tpl', {
      id: 'fixture_ms_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_ms_gen' }, M: { furniture: 'fixture_ms_mill' } },
    });
    putValidLayout(registry, simpleLayout('site_ms', 'fixture_ms_tpl'));
    const scope = new Set(['fixture_ms_repair', 'fixture_ms_job1']);

    // Spending the alphabetically-later resistor must preserve the branch that installed the pristine fuse.
    const feasible = checkStartReachability(
      registry,
      minimalStart('ms_ok', 'site_ms', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'f1', item: 'fixture_ms_fuse', count: 1, condition: 0.6 },
          { id: 'f2', item: 'fixture_ms_fuse', count: 1, condition: 1 },
          { id: 'r1', item: 'fixture_ms_resistor', count: 1, condition: 1 },
        ]),
      }),
      { sites: new Set(['site_ms']), recipes: scope },
    );
    expect(feasible.unproven).toEqual([]);
    expect(feasible.executableRecipes.has('fixture_ms_repair')).toBe(true);
    expect(feasible.executableRecipes.has('fixture_ms_job1')).toBe(true);

    // Negative control: one damaged fuse + one resistor leaves no loose repair target.
    const noSpare = checkStartReachability(
      registry,
      minimalStart('ms_short', 'site_ms', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'f1', item: 'fixture_ms_fuse', count: 1, condition: 0.6 },
          { id: 'r1', item: 'fixture_ms_resistor', count: 1, condition: 1 },
        ]),
      }),
      { sites: new Set(['site_ms']), recipes: scope },
    );
    expect(noSpare.unproven).toEqual([]);
    expect(noSpare.executableRecipes.has('fixture_ms_repair')).toBe(false);
    expect(noSpare.executableRecipes.has('fixture_ms_job1')).toBe(false);
  });

  it('orders cell spends ascending by charge and propagates spend-cap truncation as unproven', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    putItem(
      registry,
      materialItem('fixture_sl_cell', {
        consumable: { capacity: 100 },
      }),
    );
    const toolQuals: Record<string, number> = {};
    const toolKit: { id: string; item: string; count: number }[] = [];
    for (let i = 0; i < 16; i += 1) {
      const q = `fixtureslq${i}`;
      const tId = `fixture_sl_tool_${i}`;
      toolQuals[q] = 1;
      toolKit.push({ id: `t_${i}`, item: tId, count: 1 });
      putItem(
        registry,
        materialItem(tId, {
          category: 'tool',
          tool: { qualities: { [q]: 1 } },
          consumableSlot: {
            accepts: ['fixture_sl_cell'],
            swapSimSeconds: simSeconds(1),
            drainPerGameHour: gamePerHour(60),
          },
        }),
      );
    }
    putItem(registry, materialItem('fixture_sl_mid'));
    putItem(registry, materialItem('fixture_sl_out'));
    putPowerDevice(registry, { id: 'fixture_sl_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_sl_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    const slots = Array.from({ length: 16 }, (_, idx) => ({
      id: `c${idx}`,
      name: `c${idx}`,
      accepts: ['fixture_sl_cell'],
      service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
    }));
    registry.partBlueprints.set('fixture_sl_gen_bp', { id: 'fixture_sl_gen_bp', slots });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sl_gen16',
      takeApart: { parts: 'fixture_sl_gen_bp' },
      power: {
        device: 'fixture_sl_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: slots.map((s) => ({ slot: s.id, parts: ['fixture_sl_cell'], minimum: 0.9, critical: true })),
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sl_mill',
      workstation: { id: 'fixture_sl_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_sl_mdev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_sl_train', 'fixture_sl_mid', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_sl_cell', count: 1 }]],
        qualities: { fixtureslq0: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_sl_all16_tools', 'fixture_sl_out', {
        timeGameMinutes: gameMinutes(10),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_sl_cell', count: 1 }]],
        qualities: toolQuals,
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_sl_need16', 'fixture_sl_out', {
        skills: { crafting: 1 },
        workstation: 'fixture_sl_ws',
      }),
    );
    registry.templates.set('fixture_sl_tpl', {
      id: 'fixture_sl_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_sl_gen16' }, M: { furniture: 'fixture_sl_mill' } },
    });
    putValidLayout(registry, simpleLayout('site_sl', 'fixture_sl_tpl'));

    // 16 charged cells (increasing condition 0.10..0.85, decreasing fill 1.00..0.25) + 1 pristine empty cell.
    // All 16 charged cells are needed simultaneously by the 16 powered tools, so consuming the empty cell
    // (ordered first by ascending charge) is the unique feasible witness.
    const emptyFirstKit = [
      ...toolKit,
      ...Array.from({ length: 16 }, (_, i) => ({
        id: `chg_${i}`,
        item: 'fixture_sl_cell',
        count: 1,
        condition: 0.1 + i * 0.05,
        fill: 1 - i * 0.05,
      })),
      { id: 'empty_top', item: 'fixture_sl_cell', count: 1, condition: 1, fill: 0 },
    ];
    const scopeTools = new Set(['fixture_sl_all16_tools']);
    const toolsRes = checkStartReachability(
      registry,
      minimalStart('sl_empty_first', 'site_sl', { recipes: [...scopeTools], kit: pileKit(emptyFirstKit) }),
      { sites: new Set(['site_sl']), recipes: scopeTools },
    );
    expect(toolsRes.unproven).toEqual([]);
    expect(toolsRes.executableRecipes.has('fixture_sl_all16_tools')).toBe(true);

    // Truncation propagation: 16 high-condition cells fill the ascending-charge prefix up to
    // `packages/engine/src/core/reachabilityConstructive.ts`, `MAX_ITEM_SPEND_BRANCHES`, pushing the sole
    // low-condition cell past the cap; only spending that cell preserves all 16 high-condition cells for the generator,
    // so truncation must emit unproven.
    const scopeOk = new Set(['fixture_sl_train', 'fixture_sl_need16']);
    const truncKit = [
      { id: 'probe', item: 'fixture_sl_tool_0', count: 1 },
      ...Array.from({ length: 16 }, (_, i) => ({
        id: `hi_${i}`,
        item: 'fixture_sl_cell',
        count: 1,
        condition: 0.975 - i * 0.005,
        fill: 0.05 + i * 0.01,
      })),
      { id: 'low_hi_fill', item: 'fixture_sl_cell', count: 1, condition: 0.2, fill: 0.21 },
    ];
    const truncRes = checkStartReachability(
      registry,
      minimalStart('sl_trunc', 'site_sl', { recipes: [...scopeOk], kit: pileKit(truncKit) }),
      { sites: new Set(['site_sl']), recipes: scopeOk },
    );
    expect(truncRes.executableRecipes.has('fixture_sl_need16')).toBe(false);
    expect(
      truncRes.unproven.some((u) => u.code === 'unproven-constructive-bound' && u.path === 'recipe:fixture_sl_need16'),
    ).toBe(true);
  });

  it('bounds multi-cell component branching across 24 distinct binary-choice cell types and flags truncation', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    const cellIds: string[] = [];
    for (let i = 0; i < 24; i += 1) {
      const id = `fixture_cb_cell_${String(i).padStart(2, '0')}`;
      cellIds.push(id);
      putItem(registry, materialItem(id, { consumable: { capacity: 100 } }));
    }
    putItem(
      registry,
      materialItem('fixture_cb_probe', {
        category: 'tool',
        tool: { qualities: { fixturecbq: 1 } },
        consumableSlot: {
          accepts: cellIds,
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(12),
        },
      }),
    );
    putItem(registry, materialItem('fixture_cb_mid'));
    putItem(registry, materialItem('fixture_cb_out'));
    putPowerDevice(registry, { id: 'fixture_cb_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_cb_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    const cbSlots = cellIds.map((itemId, idx) => ({
      id: `c${idx}`,
      name: `c${idx}`,
      accepts: [itemId],
      service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
    }));
    registry.partBlueprints.set('fixture_cb_gen_bp', {
      id: 'fixture_cb_gen_bp',
      slots: cbSlots,
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cb_gen',
      takeApart: { parts: 'fixture_cb_gen_bp' },
      power: {
        device: 'fixture_cb_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: cbSlots.map((s, idx) => ({ slot: s.id, parts: [cellIds[idx]!], minimum: 0.9, critical: true })),
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cb_mill',
      workstation: { id: 'fixture_cb_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_cb_mdev', fuelLitres: 0, enabled: false },
    });
    // One recipe consuming 1 copy of each of 24 distinct binary-choice cell types (2^24 naive combinations).
    putRecipe(
      registry,
      plainRecipe('fixture_cb_all24', 'fixture_cb_mid', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: cellIds.map((item) => [{ item, count: 1 }]),
        qualities: { fixturecbq: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_cb_job1', 'fixture_cb_out', {
        skills: { crafting: 1 },
        workstation: 'fixture_cb_ws',
      }),
    );
    registry.templates.set('fixture_cb_tpl', {
      id: 'fixture_cb_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_cb_gen' }, M: { furniture: 'fixture_cb_mill' } },
    });
    putValidLayout(registry, simpleLayout('site_cb', 'fixture_cb_tpl'));

    // Two incomparable copies per cell: { fill: 0.1, condition: 1 } (branch 0) and { fill: 0.9, condition: 0.2 } (branch 1).
    const kitEntries = [
      { id: 'probe', item: 'fixture_cb_probe', count: 1 },
      ...cellIds.flatMap((item, i) => [
        { id: `a_${i}`, item, count: 1, fill: 0.1, condition: 1 },
        { id: `b_${i}`, item, count: 1, fill: 0.9, condition: 0.2 },
      ]),
    ];
    // Direct recipe completes rapidly within bounded frontier memory.
    const directScope = new Set(['fixture_cb_all24']);
    const directRes = checkStartReachability(
      registry,
      minimalStart('cb_direct', 'site_cb', { recipes: [...directScope], kit: pileKit(kitEntries) }),
      { sites: new Set(['site_cb']), recipes: directScope },
    );
    expect(directRes.unproven).toEqual([]);
    expect(directRes.executableRecipes.has('fixture_cb_all24')).toBe(true);

    // Follow-up needing the pristine copy of cell_00 requires branch 1 on cell_00, which sits past the combined
    // item-spend frontier cap (see `packages/engine/src/core/reachabilityConstructive.ts`, `MAX_ITEM_SPEND_BRANCHES`)
    // across 24 binary choices and must report unproven rather than a silent false negative.
    const gatedScope = new Set(['fixture_cb_all24', 'fixture_cb_job1']);
    const gatedRes = checkStartReachability(
      registry,
      minimalStart('cb_gated', 'site_cb', { recipes: [...gatedScope], kit: pileKit(kitEntries) }),
      { sites: new Set(['site_cb']), recipes: gatedScope },
    );
    expect(gatedRes.executableRecipes.has('fixture_cb_job1')).toBe(false);
    expect(
      gatedRes.unproven.some((u) => u.code === 'unproven-constructive-bound' && u.path === 'recipe:fixture_cb_job1'),
    ).toBe(true);
  });

  it('preserves disconnected vehicle conditions and hundredths loot grids across repair eligibility', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    const { car, wheelItem, bareFit, vehBase, mountId } = fixtureLightVehicleKit(registry);
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_dc_frame',
      vehicle: { ...vehBase, mount: mountId, capabilities: ['light'], group: undefined },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_dc_dummy',
      vehicle: { ...vehBase, mount: mountId, capabilities: ['light'], group: 'dcdummy' },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_dc_part',
      vehicle: { ...vehBase, mount: mountId, capabilities: ['light'], group: undefined },
    });
    putItem(registry, materialItem('fixture_dc_patch'));
    putItem(registry, materialItem('fixture_dc_out'));
    putPowerDevice(registry, { id: 'fixture_dc_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_dc_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_dc_gen_bp', {
      id: 'fixture_dc_gen_bp',
      slots: [
        {
          id: 'part',
          name: 'part',
          accepts: ['fixture_dc_part'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_dc_gen',
      takeApart: { parts: 'fixture_dc_gen_bp' },
      power: {
        device: 'fixture_dc_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'part', parts: ['fixture_dc_part'], minimum: 0.5, critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_dc_mill',
      workstation: { id: 'fixture_dc_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_dc_mdev', fuelLitres: 0, enabled: false },
    });
    putVehicleState(registry, {
      id: 'fixture_dc_state',
      severitySwing: 0,
      groups: { dcdummy: { gone: 0.5 } },
      mustTake: ['dcdummy'],
      condition: { mean: 0.9, spread: 0 },
      damaged: { share: 0.5, mean: 0.2, spread: 0 },
      fuel: { dry: 1, most: 0 },
      battery: { flat: 1, most: 0 },
      kit: 0,
    });
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_dc_bp',
      fittings: [
        { ...bareFit, id: 'frame', part: 'fixture_dc_frame', supportedBy: [] },
        { ...bareFit, id: 'dummy', part: 'fixture_dc_dummy', supportedBy: [] },
        {
          ...bareFit,
          id: 'donor',
          part: 'fixture_dc_part',
          supportedBy: [],
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: {} },
        },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);
    const bandAt06 = setFixturePlayerBandAt(registry, 0.6, 'fixture_dc_band_60');
    putRecipe(
      registry,
      plainRecipe('fixture_dc_rep_small', 'fixture_dc_part', {
        kind: 'repair',
        repair: { amount: 0.1, perSkill: 0, skill: 'crafting', ceiling: bandAt06 },
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_dc_patch', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_dc_rep_big', 'fixture_dc_part', {
        kind: 'repair',
        repair: { amount: 0.35, perSkill: 0, skill: 'crafting', ceiling: bandAt06 },
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_dc_patch', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_dc_job1', 'fixture_dc_out', {
        skills: { crafting: 1 },
        workstation: 'fixture_dc_ws',
      }),
    );
    registry.templates.set('fixture_dc_tpl', {
      id: 'fixture_dc_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_dc_gen' }, M: { furniture: 'fixture_dc_mill' } },
    });
    putValidLayout(
      registry,
      simpleLayout('site_dc', 'fixture_dc_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_dc_bp',
            placementKey: 'vdc_1',
            position: [12, 0.5, 12],
            facing: 'n',
            state: 'fixture_dc_state',
          },
        ],
      }),
    );
    const patchKit = pileKit([{ id: 'p', item: 'fixture_dc_patch', count: 1 }]);
    // Two discrete vehicle draws {~0.2, 0.9}: only ~0.2 can practice below ceiling 0.6, reaching ~0.3 < 0.5.
    const smallScope = new Set(['fixture_dc_rep_small', 'fixture_dc_job1']);
    const smallRes = checkStartReachability(
      registry,
      minimalStart('dc_small', 'site_dc', { recipes: [...smallScope], kit: patchKit }),
      { sites: new Set(['site_dc']), recipes: smallScope },
    );
    expect(smallRes.unproven).toEqual([]);
    expect(smallRes.executableRecipes.has('fixture_dc_job1')).toBe(false);

    // Positive control: repair gain 0.35 brings ~0.2 up to ~0.55 >= 0.5 after training.
    const bigScope = new Set(['fixture_dc_rep_big', 'fixture_dc_job1']);
    const bigRes = checkStartReachability(
      registry,
      minimalStart('dc_big', 'site_dc', { recipes: [...bigScope], kit: patchKit }),
      { sites: new Set(['site_dc']), recipes: bigScope },
    );
    expect(bigRes.unproven).toEqual([]);
    expect(bigRes.executableRecipes.has('fixture_dc_job1')).toBe(true);

    // Rounded hundredths loot [0.2, 0.9] with gain 0.004 and ceiling 0.60: highest eligible hundredth is 0.59,
    // which repairs to 0.594 (< 0.595, >= 0.594).
    putItem(registry, materialItem('fixture_lg_part'));
    putItem(registry, materialItem('fixture_lg_patch'));
    putItem(registry, materialItem('fixture_lg_out'));
    registry.itemEconomy.set('fixture_lg_part', { id: 'fixture_lg_part', notLoot: false, ...fixtureEconomy() });
    registry.partBlueprints.set('fixture_lg_gen_bp', {
      id: 'fixture_lg_gen_bp',
      slots: [
        {
          id: 'part',
          name: 'part',
          accepts: ['fixture_lg_part'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    for (const [id, minimum] of [
      ['fixture_lg_gen_595', 0.595],
      ['fixture_lg_gen_594', 0.594],
    ] as const) {
      putFurniture(registry, {
        ...registry.furniture.get('fixture_box')!,
        id,
        takeApart: { parts: 'fixture_lg_gen_bp' },
        power: {
          device: 'fixture_dc_gdev',
          fuelLitres: 0,
          enabled: true,
          requires: [{ slot: 'part', parts: ['fixture_lg_part'], minimum, critical: true }],
        },
      });
    }
    putLoot(registry, {
      id: 'fixture_lg_loot',
      rolls: [1, 1],
      entries: [{ id: 'p', item: 'fixture_lg_part', weight: 1, condition: [0.2, 0.9] }],
    });
    putRecipe(
      registry,
      plainRecipe('fixture_lg_repair', 'fixture_lg_part', {
        kind: 'repair',
        repair: { amount: 0.004, perSkill: 0, skill: 'crafting', ceiling: bandAt06 },
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_lg_patch', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_lg_job1', 'fixture_lg_out', {
        skills: { crafting: 1 },
        workstation: 'fixture_dc_ws',
      }),
    );
    const runLootGridCase = (tag: string, gen: string) => {
      const tplId = `fixture_lg_tpl_${tag}`;
      const siteId = `site_lg_${tag}`;
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [3, 1, 1],
        layers: [['BGM']],
        palette: {
          B: { furniture: 'fixture_box', loot: 'fixture_lg_loot' },
          G: { furniture: gen },
          M: { furniture: 'fixture_dc_mill' },
        },
      });
      putValidLayout(registry, simpleLayout(siteId, tplId));
      const scope = new Set(['fixture_lg_repair', 'fixture_lg_job1']);
      return checkStartReachability(
        registry,
        minimalStart(`lg_${tag}`, siteId, {
          recipes: [...scope],
          kit: pileKit([{ id: 'p', item: 'fixture_lg_patch', count: 1 }]),
        }),
        { sites: new Set([siteId]), recipes: scope },
      );
    };
    const lg595 = runLootGridCase('595', 'fixture_lg_gen_595');
    expect(lg595.unproven).toEqual([]);
    expect(lg595.executableRecipes.has('fixture_lg_job1')).toBe(false);

    const lg594 = runLootGridCase('594', 'fixture_lg_gen_594');
    expect(lg594.unproven).toEqual([]);
    expect(lg594.executableRecipes.has('fixture_lg_job1')).toBe(true);
  });

  it('rejects vacant support installation when the newly fitted non-opening support shuts away its dependent child', () => {
    const registry = fresh();
    const { car, wheelItem, bareFit, vehBase, mountId } = fixtureLightVehicleKit(registry);
    const openingDoor = [...baseline.items.values()].find((item) => item.vehicle?.opening && item.model)!;
    const { service: _dSvc, addon: _dAddon, ...openVehBase } = openingDoor.vehicle!;
    putVehicleMount(registry, {
      id: 'fixture_vc_sup_mount',
      name: 'fixture_vc_sup_mount',
      capability: 'light',
    });
    putVehicleMount(registry, {
      id: 'fixture_vc_child_mount',
      name: 'fixture_vc_child_mount',
      capability: 'light',
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_vc_frame',
      vehicle: {
        ...vehBase,
        mount: mountId,
        capabilities: ['light'],
        group: undefined,
        sites: { supslot: 'Sup slot' },
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_vc_sup_closed',
      vehicle: {
        ...vehBase,
        mount: 'fixture_vc_sup_mount',
        capabilities: ['light'],
        group: undefined,
        sites: { childslot: 'Child slot' },
      },
    });
    putItem(registry, {
      ...openingDoor,
      id: 'fixture_vc_sup_open',
      vehicle: {
        ...openVehBase,
        mount: 'fixture_vc_sup_mount',
        capabilities: ['light'],
        group: undefined,
        sites: { childslot: 'Child slot' },
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_vc_child_spare',
      vehicle: { ...vehBase, mount: 'fixture_vc_child_mount', capabilities: ['light'], group: undefined },
    });
    putItem(registry, materialItem('fixture_vc_wrench', { category: 'tool', tool: { qualities: { fixturevcw: 1 } } }));
    for (const id of ['fixture_vc_sup_closed', 'fixture_vc_sup_open', 'fixture_vc_child_spare', 'fixture_vc_wrench']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    const buildBp = (id: string, supPart: string) => {
      putVehicleBlueprint(registry, {
        ...car,
        id,
        fittings: [
          { ...bareFit, id: 'frame', part: 'fixture_vc_frame', supportedBy: [] },
          {
            ...bareFit,
            id: 'sup',
            part: supPart,
            supportedBy: ['frame'],
            site: { provider: 'fixture_vc_frame', key: 'supslot' },
            service: { mount: 'fixture_vc_sup_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturevcw: 1 } },
          },
          {
            ...bareFit,
            id: 'child',
            part: 'fixture_vc_child_spare',
            supportedBy: ['sup'],
            behind: 'sup',
            site: { provider: supPart, key: 'childslot' },
            service: { mount: 'fixture_vc_child_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturevcw: 1 } },
          },
        ],
      });
    };
    buildBp('fixture_vc_bp_closed', 'fixture_vc_sup_closed');
    buildBp('fixture_vc_bp_open', 'fixture_vc_sup_open');
    expect(vehicleContentIssues(registry)).toEqual([]);

    registry.templates.set('fixture_vc_tpl', {
      id: 'fixture_vc_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    const runCase = (tag: string, blueprint: string, supItem: string) => {
      const siteId = `site_vc_${tag}`;
      putValidLayout(
        registry,
        simpleLayout(siteId, 'fixture_vc_tpl', {
          bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
          vehicles: [
            {
              blueprint,
              placementKey: `vvc_${tag}`,
              position: [12, 0.5, 12],
              facing: 'n',
              removed: ['sup', 'child'],
            },
          ],
        }),
      );
      const scope = new Set<string>();
      const reach = checkStartReachability(
        registry,
        minimalStart(`vc_${tag}`, siteId, {
          recipes: [],
          kit: pileKit([
            { id: 'w', item: 'fixture_vc_wrench', count: 1 },
            { id: 's', item: supItem, count: 1 },
            { id: 'c', item: 'fixture_vc_child_spare', count: 1 },
          ]),
        }),
        { sites: new Set([siteId]), recipes: scope },
      );
      expect(reach.unproven).toEqual([]);
      return checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
    };
    // Non-opening vacant support installs shut and blocks child installation.
    expect(runCase('closed', 'fixture_vc_bp_closed', 'fixture_vc_sup_closed')).toContain(
      'items:fixture_vc_child_spare',
    );
    // Positive control: opening vacant support can be opened after installation, admitting child.
    expect(runCase('open', 'fixture_vc_bp_open', 'fixture_vc_sup_open')).not.toContain('items:fixture_vc_child_spare');
  });

  it('retains optional wreck-draw outcomes that remove a shut cover over a vacant serviceable site', () => {
    const registry = fresh();
    const { car, wheelItem, bareFit, vehBase, mountId } = fixtureLightVehicleKit(registry);
    putVehicleMount(registry, {
      id: 'fixture_wo_vac_mount',
      name: 'fixture_wo_vac_mount',
      capability: 'light',
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_wo_frame',
      vehicle: {
        ...vehBase,
        mount: mountId,
        capabilities: ['light'],
        group: undefined,
        sites: { coverslot: 'Cover slot', vacslot: 'Vac slot' },
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_wo_dummy',
      vehicle: { ...vehBase, mount: mountId, capabilities: ['light'], group: 'womust' },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_wo_cover',
      vehicle: { ...vehBase, mount: mountId, capabilities: ['light'], group: 'wocov' },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_wo_spare',
      vehicle: { ...vehBase, mount: 'fixture_wo_vac_mount', capabilities: ['light'], group: undefined },
    });
    putItem(
      registry,
      materialItem('fixture_wo_vac_tool', { category: 'tool', tool: { qualities: { fixturewovac: 1 } } }),
    );
    for (const id of ['fixture_wo_spare', 'fixture_wo_vac_tool']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    putVehicleState(registry, {
      id: 'fixture_wo_state_opt',
      severitySwing: 0,
      groups: { wocov: { gone: 0.5 }, womust: { gone: 0.5 } },
      mustTake: ['womust'],
      condition: { mean: 1, spread: 0 },
      damaged: { share: 0, mean: 1, spread: 0 },
      fuel: { dry: 1, most: 0 },
      battery: { flat: 1, most: 0 },
      kit: 0,
    });
    putVehicleState(registry, {
      id: 'fixture_wo_state_kept',
      severitySwing: 0,
      groups: { wocov: { gone: 0 }, womust: { gone: 0.5 } },
      mustTake: ['womust'],
      condition: { mean: 1, spread: 0 },
      damaged: { share: 0, mean: 1, spread: 0 },
      fuel: { dry: 1, most: 0 },
      battery: { flat: 1, most: 0 },
      kit: 0,
    });
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_wo_bp',
      fittings: [
        { ...bareFit, id: 'frame', part: 'fixture_wo_frame', supportedBy: [] },
        { ...bareFit, id: 'dummy', part: 'fixture_wo_dummy', supportedBy: [] },
        {
          ...bareFit,
          id: 'cover',
          part: 'fixture_wo_cover',
          supportedBy: ['frame'],
          site: { provider: 'fixture_wo_frame', key: 'coverslot' },
          service: { mount: mountId, timeGameMinutes: gameMinutes(1), qualities: { fixturewocov: 1 } },
        },
        {
          ...bareFit,
          id: 'vac_site',
          part: 'fixture_wo_spare',
          supportedBy: ['frame'],
          behind: 'cover',
          site: { provider: 'fixture_wo_frame', key: 'vacslot' },
          service: { mount: 'fixture_wo_vac_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturewovac: 1 } },
        },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);
    registry.templates.set('fixture_wo_tpl', {
      id: 'fixture_wo_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    const runCase = (tag: string, state: string) => {
      const siteId = `site_wo_${tag}`;
      putValidLayout(
        registry,
        simpleLayout(siteId, 'fixture_wo_tpl', {
          bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
          vehicles: [
            {
              blueprint: 'fixture_wo_bp',
              placementKey: `vwo_${tag}`,
              position: [12, 0.5, 12],
              facing: 'n',
              state,
              removed: ['vac_site'],
            },
          ],
        }),
      );
      const scope = new Set<string>();
      const reach = checkStartReachability(
        registry,
        minimalStart(`wo_${tag}`, siteId, {
          recipes: [],
          kit: pileKit([
            { id: 't', item: 'fixture_wo_vac_tool', count: 1 },
            { id: 's', item: 'fixture_wo_spare', count: 1 },
          ]),
        }),
        { sites: new Set([siteId]), recipes: scope },
      );
      expect(reach.unproven).toEqual([]);
      return checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
    };
    // Optional cover-absent wreck draw unlocks vac_site without needing a cover-removal tool.
    expect(runCase('opt', 'fixture_wo_state_opt')).not.toContain('items:fixture_wo_spare');
    // Negative control: when cover is never removed by wreck draw, vac_site remains inaccessible without cover tool.
    expect(runCase('kept', 'fixture_wo_state_kept')).toContain('items:fixture_wo_spare');
  });

  it('requires admissible physical placement and part service for free-placed vehicle add-ons', () => {
    const registry = fresh();
    const cell = registry.inventory.get('player')!.cellMetres;
    const { car, wheelItem, bareFit, vehBase } = fixtureLightVehicleKit(registry);
    const wheelModel = structuredClone(baseline.models.get(wheelItem.model!)!);
    putVehicleMount(registry, {
      id: 'fixture_ao_mount',
      name: 'fixture_ao_mount',
      capability: 'light',
    });
    putVehicleMount(registry, {
      id: 'fixture_ao_block_mount',
      name: 'fixture_ao_block_mount',
      capability: 'light',
    });
    registry.models.set('fixture_ao_floor_model', {
      ...wheelModel,
      id: 'fixture_ao_floor_model',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [cell, cell / 2, cell],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [2 * cell, cell, 2 * cell] }],
        },
      },
    });
    registry.models.set('fixture_ao_block_model', {
      ...wheelModel,
      id: 'fixture_ao_block_model',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [cell, 1.5 * cell, cell],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [2 * cell, cell, 2 * cell] }],
        },
      },
    });
    registry.models.set('fixture_ao_plate_model', {
      ...wheelModel,
      id: 'fixture_ao_plate_model',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [cell / 2, cell / 2, cell / 2],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [cell, cell, cell] }],
        },
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_ao_floor',
      model: 'fixture_ao_floor_model',
      vehicle: {
        ...vehBase,
        mount: undefined,
        capabilities: ['structure', 'load_floor'],
        group: undefined,
        sites: { blockslot: 'Block slot' },
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_ao_block',
      model: 'fixture_ao_block_model',
      vehicle: { ...vehBase, mount: 'fixture_ao_block_mount', capabilities: ['light'], group: undefined },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_ao_plate',
      model: 'fixture_ao_plate_model',
      vehicle: {
        ...vehBase,
        mount: 'fixture_ao_mount',
        capabilities: ['light'],
        group: undefined,
        addon: { requires: 'load_floor' },
        service: { mount: 'fixture_ao_mount', timeGameMinutes: gameMinutes(1), qualities: { fixtureaow: 1 } },
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_ao_nosvc',
      model: 'fixture_ao_plate_model',
      vehicle: {
        ...vehBase,
        mount: 'fixture_ao_mount',
        capabilities: ['light'],
        group: undefined,
        addon: { requires: 'load_floor' },
      },
    });
    putItem(registry, materialItem('fixture_ao_wrench', { category: 'tool', tool: { qualities: { fixtureaow: 1 } } }));
    putItem(registry, materialItem('fixture_ao_pry', { category: 'tool', tool: { qualities: { fixtureaopry: 1 } } }));
    for (const id of ['fixture_ao_plate', 'fixture_ao_nosvc', 'fixture_ao_wrench', 'fixture_ao_pry']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    const floorFit = {
      ...bareFit,
      id: 'floor',
      part: 'fixture_ao_floor',
      at: [0, 0, 0] as [number, number, number],
      supportedBy: [],
    };
    const blockFitBase = {
      ...bareFit,
      id: 'block',
      part: 'fixture_ao_block',
      at: [0, cell, 0] as [number, number, number],
      supportedBy: ['floor'],
    };
    putVehicleBlueprint(registry, { ...car, id: 'fixture_ao_bp_open', fittings: [floorFit] });
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_ao_bp_perm_blocked',
      fittings: [floorFit, blockFitBase],
    });
    // Distinct mount on `block` ensures `fixture_ao_plate` can only install via free-placement add-on peeling.
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_ao_bp_rem_blocked',
      fittings: [
        floorFit,
        {
          ...blockFitBase,
          site: { provider: 'fixture_ao_floor', key: 'blockslot' },
          service: {
            mount: 'fixture_ao_block_mount',
            timeGameMinutes: gameMinutes(1),
            qualities: { fixtureaopry: 1 },
          },
        },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);
    registry.templates.set('fixture_ao_tpl', {
      id: 'fixture_ao_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    const runCase = (tag: string, blueprint: string, item: string, extraTools: readonly string[] = []) => {
      const siteId = `site_ao_${tag}`;
      putValidLayout(
        registry,
        simpleLayout(siteId, 'fixture_ao_tpl', {
          bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
          vehicles: [{ blueprint, placementKey: `vao_${tag}`, position: [12, 0.5, 12], facing: 'n' }],
        }),
      );
      const scope = new Set<string>();
      const reach = checkStartReachability(
        registry,
        minimalStart(`ao_${tag}`, siteId, {
          recipes: [],
          kit: pileKit([
            { id: 'w', item: 'fixture_ao_wrench', count: 1 },
            { id: 'a', item, count: 1 },
            ...extraTools.map((t, i) => ({ id: `et_${i}`, item: t, count: 1 })),
          ]),
        }),
        { sites: new Set([siteId]), recipes: scope },
      );
      expect(reach.unproven).toEqual([]);
      return checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
    };
    // Add-on without vehicle.service is rejected even on an open load floor.
    expect(runCase('nosvc', 'fixture_ao_bp_open', 'fixture_ao_nosvc')).toContain('items:fixture_ao_nosvc');
    // Permanently obstructed load floor rejects add-on despite surviving load_floor capability.
    expect(runCase('perm', 'fixture_ao_bp_perm_blocked', 'fixture_ao_plate')).toContain('items:fixture_ao_plate');
    // Unobstructed load floor with service admits add-on.
    expect(runCase('open', 'fixture_ao_bp_open', 'fixture_ao_plate')).not.toContain('items:fixture_ao_plate');
    // Removable obstruction: rejected without removal tool, admitted with removal tool.
    expect(runCase('rem_no_tool', 'fixture_ao_bp_rem_blocked', 'fixture_ao_plate')).toContain('items:fixture_ao_plate');
    expect(runCase('rem_with_tool', 'fixture_ao_bp_rem_blocked', 'fixture_ao_plate', ['fixture_ao_pry'])).not.toContain(
      'items:fixture_ao_plate',
    );
  });

  it('retains infinite-charge physical cell reservations across quality deduplication in both acceptance orders', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    const rechg = { capacity: 100, rechargeable: { microjoulesPerCharge: 1_800_000_000 } };
    putItem(registry, materialItem('fixture_qr_cell_a', { consumable: rechg }));
    putItem(registry, materialItem('fixture_qr_cell_b', { consumable: rechg }));
    putItem(registry, materialItem('fixture_qr_out'));
    putItem(registry, materialItem('fixture_qr_out1'));
    const makeTool = (id: string, quality: string, accepts: string[]) =>
      materialItem(id, {
        category: 'tool',
        tool: { qualities: { [quality]: 1 } },
        consumableSlot: { accepts, swapSimSeconds: simSeconds(1), drainPerGameHour: gamePerHour(60) },
      });
    putItem(registry, makeTool('fixture_qr_t1_ab', 'fixtureqrq1', ['fixture_qr_cell_a', 'fixture_qr_cell_b']));
    putItem(registry, makeTool('fixture_qr_t1_ba', 'fixtureqrq1', ['fixture_qr_cell_b', 'fixture_qr_cell_a']));
    putItem(registry, makeTool('fixture_qr_t2_a', 'fixtureqrq2', ['fixture_qr_cell_a']));
    putPowerDevice(registry, { id: 'fixture_qr_inf_dev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_qr_chg_dev', kind: 'consumer', priority: 1, demandWatts: 50 });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_qr_inf',
      power: { device: 'fixture_qr_inf_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_qr_chg',
      container: {
        pockets: [{ grid: [2, 2], handlingSimSeconds: simSeconds(1) }],
        accepts: ['fixture_qr_cell_a', 'fixture_qr_cell_b'],
        maxCount: 1,
      },
      charger: { pocket: 0, efficiency: 1 },
      power: { device: 'fixture_qr_chg_dev', fuelLitres: 0, enabled: false },
    });
    registry.templates.set('fixture_qr_tpl', {
      id: 'fixture_qr_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['IC']],
      palette: { I: { furniture: 'fixture_qr_inf' }, C: { furniture: 'fixture_qr_chg' } },
    });
    putValidLayout(registry, simpleLayout('site_qr', 'fixture_qr_tpl'));
    putRecipe(
      registry,
      plainRecipe('fixture_qr_train', 'fixture_qr_out', {
        timeGameMinutes: gameMinutes(10),
        skills: { crafting: 0 },
        qualities: { fixtureqrq1: 1, fixtureqrq2: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_qr_lvl1', 'fixture_qr_out1', {
        timeGameMinutes: gameMinutes(10),
        skills: { crafting: 1 },
        qualities: { fixtureqrq1: 1, fixtureqrq2: 1 },
      }),
    );
    const scope = new Set(['fixture_qr_train', 'fixture_qr_lvl1']);
    const runOrder = (tag: string, t1: string, includeB: boolean) =>
      checkStartReachability(
        registry,
        minimalStart(`qr_${tag}`, 'site_qr', {
          recipes: [...scope],
          kit: pileKit([
            { id: 't1', item: t1, count: 1 },
            { id: 't2', item: 'fixture_qr_t2_a', count: 1 },
            { id: 'ca', item: 'fixture_qr_cell_a', count: 1, fill: 0 },
            ...(includeB ? [{ id: 'cb', item: 'fixture_qr_cell_b', count: 1, fill: 0 }] : []),
          ]),
        }),
        { sites: new Set(['site_qr']), recipes: scope },
      );

    for (const [tag, t1] of [
      ['ab', 'fixture_qr_t1_ab'],
      ['ba', 'fixture_qr_t1_ba'],
    ] as const) {
      const ok = runOrder(tag, t1, true);
      expect(ok.unproven).toEqual([]);
      expect(ok.executableRecipes.has('fixture_qr_train')).toBe(true);
      expect(ok.executableRecipes.has('fixture_qr_lvl1')).toBe(true);
    }
    // Negative control: one cell cannot power two simultaneous tools even with an infinite charger.
    const short = runOrder('one_cell', 'fixture_qr_t1_ab', false);
    expect(short.unproven).toEqual([]);
    expect(short.executableRecipes.has('fixture_qr_train')).toBe(false);
    expect(short.executableRecipes.has('fixture_qr_lvl1')).toBe(false);
  });

  it('preserves cell condition attachments when topping up infinitely charged cells', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    putItem(
      registry,
      materialItem('fixture_ic_cell', {
        consumable: { capacity: 100, rechargeable: { microjoulesPerCharge: 1_800_000_000 } },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_ic_tool', {
        category: 'tool',
        tool: { qualities: { fixtureicq: 1 } },
        consumableSlot: {
          accepts: ['fixture_ic_cell'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(60),
        },
      }),
    );
    putItem(registry, materialItem('fixture_ic_out'));
    putItem(registry, materialItem('fixture_ic_out1'));
    putPowerDevice(registry, { id: 'fixture_ic_inf_dev', kind: 'inexhaustible', priority: 0, outputWatts: 50 });
    putPowerDevice(registry, { id: 'fixture_ic_chg_dev', kind: 'consumer', priority: 1, demandWatts: 50 });
    putPowerDevice(registry, { id: 'fixture_ic_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 100 });
    putPowerDevice(registry, { id: 'fixture_ic_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_ic_gen_bp', {
      id: 'fixture_ic_gen_bp',
      slots: [
        {
          id: 'cell',
          name: 'cell',
          accepts: ['fixture_ic_cell'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_ic_inf',
      power: { device: 'fixture_ic_inf_dev', fuelLitres: 0, enabled: true },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_ic_chg',
      container: {
        pockets: [{ grid: [2, 2], handlingSimSeconds: simSeconds(1) }],
        accepts: ['fixture_ic_cell'],
        maxCount: 1,
      },
      charger: { pocket: 0, efficiency: 1 },
      power: { device: 'fixture_ic_chg_dev', fuelLitres: 0, enabled: false },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_ic_gen',
      takeApart: { parts: 'fixture_ic_gen_bp' },
      power: {
        device: 'fixture_ic_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'cell', parts: ['fixture_ic_cell'], minimum: 0.5, critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_ic_mill',
      workstation: { id: 'fixture_ic_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_ic_mdev', fuelLitres: 0, enabled: false },
    });
    registry.templates.set('fixture_ic_tpl_nochg', {
      id: 'fixture_ic_tpl_nochg',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_ic_gen' }, M: { furniture: 'fixture_ic_mill' } },
    });
    registry.templates.set('fixture_ic_tpl_chg', {
      id: 'fixture_ic_tpl_chg',
      lootContext: fixtureLootContext(),
      size: [4, 1, 1],
      layers: [['GMIC']],
      palette: {
        G: { furniture: 'fixture_ic_gen' },
        M: { furniture: 'fixture_ic_mill' },
        I: { furniture: 'fixture_ic_inf' },
        C: { furniture: 'fixture_ic_chg' },
      },
    });
    putValidLayout(registry, simpleLayout('site_ic_nochg', 'fixture_ic_tpl_nochg'));
    putValidLayout(registry, simpleLayout('site_ic_chg', 'fixture_ic_tpl_chg'));
    putRecipe(
      registry,
      plainRecipe('fixture_ic_job0', 'fixture_ic_out', {
        timeGameMinutes: gameMinutes(10),
        skills: { crafting: 0 },
        workstation: 'fixture_ic_ws',
        qualities: { fixtureicq: 1 },
        components: [[{ item: 'fixture_ic_cell', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_ic_job1', 'fixture_ic_out1', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 1 },
        workstation: 'fixture_ic_ws',
      }),
    );
    const scope = new Set(['fixture_ic_job0', 'fixture_ic_job1']);
    const runCase = (tag: string, site: string, pristineCond: number) =>
      checkStartReachability(
        registry,
        minimalStart(`ic_${tag}`, site, {
          recipes: [...scope],
          kit: pileKit([
            { id: 't', item: 'fixture_ic_tool', count: 1 },
            { id: 'c0', item: 'fixture_ic_cell', count: 1, condition: pristineCond, fill: 1 },
            { id: 'c1', item: 'fixture_ic_cell', count: 1, condition: 0.2, fill: 1 },
            { id: 'c2', item: 'fixture_ic_cell', count: 1, condition: 0.2, fill: 1 },
          ]),
        }),
        { sites: new Set([site]), recipes: scope },
      );

    for (const site of ['site_ic_nochg', 'site_ic_chg'] as const) {
      const ok = runCase(`ok_${site}`, site, 1);
      expect(ok.unproven).toEqual([]);
      expect(ok.executableRecipes.has('fixture_ic_job0')).toBe(true);
      expect(ok.executableRecipes.has('fixture_ic_job1')).toBe(true);

      const bad = runCase(`bad_${site}`, site, 0.2);
      expect(bad.unproven).toEqual([]);
      expect(bad.executableRecipes.has('fixture_ic_job0')).toBe(false);
      expect(bad.executableRecipes.has('fixture_ic_job1')).toBe(false);
    }

    // Replenishing damaged wave drops of the cell at condition 0.2 must preserve the explicit finite pristine
    // starting cell (condition 1.0) rather than collapsing it into infinite damaged stock, both with and without
    // an infinite charger; replacing that starting cell with condition 0.2 still fails both jobs.
    registry.itemEconomy.set('fixture_ic_cell', { id: 'fixture_ic_cell', notLoot: false, ...fixtureEconomy() });
    putLoot(registry, {
      id: 'fixture_ic_wave_drop',
      rolls: [1, 1],
      entries: [{ id: 'c', item: 'fixture_ic_cell', weight: 1, condition: [0.2, 0.2] }],
    });
    const shambler = registry.actors.get('shambler')!;
    registry.actors.set('fixture_ic_wave_actor', {
      ...shambler,
      id: 'fixture_ic_wave_actor',
      loot: 'fixture_ic_wave_drop',
    });
    const baseComposed = [...baseline.scenarios.values()].find(
      (candidate): candidate is ComposedSiteDef => candidate.kind === 'composedSite',
    )!;
    for (const [siteId, tplId] of [
      ['site_ic_wave_nochg', 'fixture_ic_tpl_nochg'],
      ['site_ic_wave_chg', 'fixture_ic_tpl_chg'],
    ] as const) {
      const poolId = `pool_${siteId}`;
      registry.mapPools.set(poolId, {
        id: poolId,
        choices: [{ ref: { kind: 'template', id: tplId }, weight: 1 }],
      });
      registry.scenarios.set(siteId, {
        ...structuredClone(baseComposed),
        id: siteId,
        asks: [
          {
            kind: 'compound',
            id: `cmp_${siteId}`,
            chance: 1,
            cellMetres: 4,
            size: [4, 4],
            children: [{ id: 'only', pool: poolId, at: [0, 0], rotation: 0, part: 'building' }],
          },
        ],
        eventRules: [],
        waves: {
          ...structuredClone(baseComposed.waves!),
          roster: [{ actor: 'fixture_ic_wave_actor', cost: 1, unlockGameHours: gameHours(0) }],
        },
      });
      const waveOk = runCase(`wave_ok_${siteId}`, siteId, 1);
      expect(waveOk.unproven).toEqual([]);
      expect(waveOk.executableRecipes.has('fixture_ic_job0')).toBe(true);
      expect(waveOk.executableRecipes.has('fixture_ic_job1')).toBe(true);

      const waveBad = runCase(`wave_bad_${siteId}`, siteId, 0.2);
      expect(waveBad.unproven).toEqual([]);
      expect(waveBad.executableRecipes.has('fixture_ic_job0')).toBe(false);
      expect(waveBad.executableRecipes.has('fixture_ic_job1')).toBe(false);
    }

    // Non-cell item with replenishing damaged wave drops (0.2) must likewise preserve an explicit finite pristine
    // starting copy (1.0) for a high-minimum service slot while failing when no pristine copy is present.
    putItem(registry, materialItem('fixture_rp_part'));
    putItem(registry, materialItem('fixture_rp_out'));
    registry.itemEconomy.set('fixture_rp_part', { id: 'fixture_rp_part', notLoot: false, ...fixtureEconomy() });
    registry.partBlueprints.set('fixture_rp_gen_bp', {
      id: 'fixture_rp_gen_bp',
      slots: [
        {
          id: 'part',
          name: 'part',
          accepts: ['fixture_rp_part'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_rp_gen',
      takeApart: { parts: 'fixture_rp_gen_bp' },
      power: {
        device: 'fixture_ic_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'part', parts: ['fixture_rp_part'], minimum: 0.9, critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_rp_mill',
      workstation: { id: 'fixture_rp_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_ic_mdev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_rp_job', 'fixture_rp_out', {
        workstation: 'fixture_rp_ws',
        components: [[{ item: 'fixture_rp_part', count: 1 }]],
      }),
    );
    putLoot(registry, {
      id: 'fixture_rp_wave_drop',
      rolls: [1, 1],
      entries: [{ id: 'p', item: 'fixture_rp_part', weight: 1, condition: [0.2, 0.2] }],
    });
    registry.actors.set('fixture_rp_wave_actor', {
      ...shambler,
      id: 'fixture_rp_wave_actor',
      loot: 'fixture_rp_wave_drop',
    });
    registry.templates.set('fixture_rp_tpl', {
      id: 'fixture_rp_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_rp_gen' }, M: { furniture: 'fixture_rp_mill' } },
    });
    registry.mapPools.set('pool_site_rp_wave', {
      id: 'pool_site_rp_wave',
      choices: [{ ref: { kind: 'template', id: 'fixture_rp_tpl' }, weight: 1 }],
    });
    registry.scenarios.set('site_rp_wave', {
      ...structuredClone(baseComposed),
      id: 'site_rp_wave',
      asks: [
        {
          kind: 'compound',
          id: 'cmp_site_rp_wave',
          chance: 1,
          cellMetres: 4,
          size: [4, 4],
          children: [{ id: 'only', pool: 'pool_site_rp_wave', at: [0, 0], rotation: 0, part: 'building' }],
        },
      ],
      eventRules: [],
      waves: {
        ...structuredClone(baseComposed.waves!),
        roster: [{ actor: 'fixture_rp_wave_actor', cost: 1, unlockGameHours: gameHours(0) }],
      },
    });
    const rpScope = new Set(['fixture_rp_job']);
    const rpOk = checkStartReachability(
      registry,
      minimalStart('rp_ok', 'site_rp_wave', {
        recipes: [...rpScope],
        kit: pileKit([{ id: 'p0', item: 'fixture_rp_part', count: 1, condition: 1 }]),
      }),
      { sites: new Set(['site_rp_wave']), recipes: rpScope },
    );
    expect(rpOk.unproven).toEqual([]);
    expect(rpOk.executableRecipes.has('fixture_rp_job')).toBe(true);
    const rpBad = checkStartReachability(
      registry,
      minimalStart('rp_bad', 'site_rp_wave', {
        recipes: [...rpScope],
        kit: pileKit([{ id: 'p0', item: 'fixture_rp_part', count: 1, condition: 0.2 }]),
      }),
      { sites: new Set(['site_rp_wave']), recipes: rpScope },
    );
    expect(rpBad.unproven).toEqual([]);
    expect(rpBad.executableRecipes.has('fixture_rp_job')).toBe(false);

    // Infinite damaged wave drops must not suppress finite pristine production from a separate material.
    putItem(registry, materialItem('fixture_rp_mat'));
    putRecipe(
      registry,
      plainRecipe('fixture_rp_craft_part', 'fixture_rp_part', {
        components: [[{ item: 'fixture_rp_mat', count: 1 }]],
      }),
    );
    const rpCraftScope = new Set(['fixture_rp_craft_part', 'fixture_rp_job']);
    const rpCraftOk = checkStartReachability(
      registry,
      minimalStart('rp_craft_ok', 'site_rp_wave', {
        recipes: [...rpCraftScope],
        kit: pileKit([
          { id: 'p0', item: 'fixture_rp_part', count: 1, condition: 0.2 },
          { id: 'm0', item: 'fixture_rp_mat', count: 1 },
        ]),
      }),
      { sites: new Set(['site_rp_wave']), recipes: rpCraftScope },
    );
    expect(rpCraftOk.unproven).toEqual([]);
    expect(rpCraftOk.executableRecipes.has('fixture_rp_job')).toBe(true);
    const rpCraftNoMat = checkStartReachability(
      registry,
      minimalStart('rp_craft_no_mat', 'site_rp_wave', {
        recipes: [...rpCraftScope],
        kit: pileKit([{ id: 'p0', item: 'fixture_rp_part', count: 1, condition: 0.2 }]),
      }),
      { sites: new Set(['site_rp_wave']), recipes: rpCraftScope },
    );
    expect(rpCraftNoMat.unproven).toEqual([]);
    expect(rpCraftNoMat.executableRecipes.has('fixture_rp_job')).toBe(false);
  });

  it('keeps copies from one loot roll on one shared condition draw while allowing independent rolls to differ', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    const bandAt06 = setFixturePlayerBandAt(registry, 0.6, 'fixture_sr_band_60');
    putItem(registry, materialItem('fixture_sr_fuse'));
    putItem(registry, materialItem('fixture_sr_out'));
    registry.itemEconomy.set('fixture_sr_fuse', { id: 'fixture_sr_fuse', notLoot: false, ...fixtureEconomy() });
    putPowerDevice(registry, { id: 'fixture_sr_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_sr_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_sr_gen_bp', {
      id: 'fixture_sr_gen_bp',
      slots: [
        {
          id: 'fuse',
          name: 'fuse',
          accepts: ['fixture_sr_fuse'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sr_gen',
      takeApart: { parts: 'fixture_sr_gen_bp' },
      power: {
        device: 'fixture_sr_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'fuse', parts: ['fixture_sr_fuse'], minimum: 0.8, critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sr_mill',
      workstation: { id: 'fixture_sr_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_sr_mdev', fuelLitres: 0, enabled: false },
    });
    putLoot(registry, {
      id: 'fixture_sr_one_roll',
      rolls: [1, 1],
      entries: [{ id: 'f', item: 'fixture_sr_fuse', count: [2, 2], weight: 1, condition: [0.2, 1] }],
    });
    putLoot(registry, {
      id: 'fixture_sr_two_rolls',
      rolls: [2, 2],
      entries: [{ id: 'f', item: 'fixture_sr_fuse', count: [1, 1], weight: 1, condition: [0.2, 1] }],
    });
    putRecipe(
      registry,
      plainRecipe('fixture_sr_repair', 'fixture_sr_fuse', {
        kind: 'repair',
        repair: { amount: 0.1, perSkill: 0, skill: 'crafting', ceiling: bandAt06 },
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        workstation: 'fixture_sr_ws',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_sr_job1', 'fixture_sr_out', {
        skills: { crafting: 1 },
        workstation: 'fixture_sr_ws',
      }),
    );
    const scope = new Set(['fixture_sr_repair', 'fixture_sr_job1']);
    const runLoot = (tag: string, lootId: string) => {
      const tplId = `fixture_sr_tpl_${tag}`;
      const siteId = `site_sr_${tag}`;
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [3, 1, 1],
        layers: [['BGM']],
        palette: {
          B: { furniture: 'fixture_box', loot: lootId },
          G: { furniture: 'fixture_sr_gen' },
          M: { furniture: 'fixture_sr_mill' },
        },
      });
      putValidLayout(registry, simpleLayout(siteId, tplId));
      return checkStartReachability(registry, minimalStart(`sr_${tag}`, siteId, { recipes: [...scope] }), {
        sites: new Set([siteId]),
        recipes: scope,
      });
    };

    // One roll of 2 fuses draws one shared condition: cannot be both >= 0.8 (generator) and < 0.6 (repair).
    const shared = runLoot('shared', 'fixture_sr_one_roll');
    expect(shared.unproven).toEqual([]);
    expect(shared.executableRecipes.has('fixture_sr_repair')).toBe(false);
    expect(shared.executableRecipes.has('fixture_sr_job1')).toBe(false);

    // Two independent rolls of 1 fuse each can draw >= 0.8 and < 0.6 independently.
    const indep = runLoot('indep', 'fixture_sr_two_rolls');
    expect(indep.unproven).toEqual([]);
    expect(indep.executableRecipes.has('fixture_sr_repair')).toBe(true);
    expect(indep.executableRecipes.has('fixture_sr_job1')).toBe(true);
  });

  it('preserves exact runtime hundredths addition order across chained repairs', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    const bandAt06 = setFixturePlayerBandAt(registry, 0.6, 'fixture_hr_band_60');
    putItem(registry, materialItem('fixture_hr_part'));
    putItem(registry, materialItem('fixture_hr_p1'));
    putItem(registry, materialItem('fixture_hr_p2'));
    putItem(registry, materialItem('fixture_hr_p3'));
    putItem(registry, materialItem('fixture_hr_out'));
    registry.itemEconomy.set('fixture_hr_part', { id: 'fixture_hr_part', notLoot: false, ...fixtureEconomy() });
    putPowerDevice(registry, { id: 'fixture_hr_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_hr_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_hr_gen_bp', {
      id: 'fixture_hr_gen_bp',
      slots: [
        {
          id: 'part',
          name: 'part',
          accepts: ['fixture_hr_part'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    for (const [id, minimum] of [
      ['fixture_hr_gen_595', 0.595],
      ['fixture_hr_gen_594', 0.594],
    ] as const) {
      putFurniture(registry, {
        ...registry.furniture.get('fixture_box')!,
        id,
        takeApart: { parts: 'fixture_hr_gen_bp' },
        power: {
          device: 'fixture_hr_gdev',
          fuelLitres: 0,
          enabled: true,
          requires: [{ slot: 'part', parts: ['fixture_hr_part'], minimum, critical: true }],
        },
      });
    }
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_hr_mill',
      workstation: { id: 'fixture_hr_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_hr_mdev', fuelLitres: 0, enabled: false },
    });
    putLoot(registry, {
      id: 'fixture_hr_loot',
      rolls: [1, 1],
      entries: [{ id: 'p', item: 'fixture_hr_part', weight: 1, condition: [0.01, 0.06] }],
    });
    // Under exact runtime addition order, (0.06 + 0.071) + 0.469 === 0.6 (ineligible for the third +0.004 repair
    // required to reach crafting 3), so the highest condition reaching crafting 3 from [0.01, 0.06] is
    // ((0.05 + 0.071) + 0.469) + 0.004 === 0.594, not 0.6.
    for (const [id, amount, patch, skillLevel] of [
      ['fixture_hr_r1', 0.071, 'fixture_hr_p1', 0],
      ['fixture_hr_r2', 0.469, 'fixture_hr_p2', 1],
      ['fixture_hr_r3', 0.004, 'fixture_hr_p3', 2],
    ] as const) {
      putRecipe(
        registry,
        plainRecipe(id, 'fixture_hr_part', {
          kind: 'repair',
          repair: { amount, perSkill: 0, skill: 'crafting', ceiling: bandAt06 },
          timeGameMinutes: gameMinutes(5 * (skillLevel + 1)),
          skills: { crafting: skillLevel },
          components: [[{ item: patch, count: 1 }]],
        }),
      );
    }
    putRecipe(
      registry,
      plainRecipe('fixture_hr_job', 'fixture_hr_out', {
        skills: { crafting: 3 },
        workstation: 'fixture_hr_ws',
      }),
    );
    const scope = new Set(['fixture_hr_r1', 'fixture_hr_r2', 'fixture_hr_r3', 'fixture_hr_job']);
    const runCase = (tag: string, gen: string) => {
      const tplId = `fixture_hr_tpl_${tag}`;
      const siteId = `site_hr_${tag}`;
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [3, 1, 1],
        layers: [['BGM']],
        palette: {
          B: { furniture: 'fixture_box', loot: 'fixture_hr_loot' },
          G: { furniture: gen },
          M: { furniture: 'fixture_hr_mill' },
        },
      });
      putValidLayout(registry, simpleLayout(siteId, tplId));
      return checkStartReachability(
        registry,
        minimalStart(`hr_${tag}`, siteId, {
          recipes: [...scope],
          kit: pileKit([
            { id: 'p1', item: 'fixture_hr_p1', count: 1 },
            { id: 'p2', item: 'fixture_hr_p2', count: 1 },
            { id: 'p3', item: 'fixture_hr_p3', count: 1 },
          ]),
        }),
        { sites: new Set([siteId]), recipes: scope },
      );
    };

    const tooHigh = runCase('595', 'fixture_hr_gen_595');
    expect(tooHigh.unproven).toEqual([]);
    expect(tooHigh.executableRecipes.has('fixture_hr_job')).toBe(false);

    const exact = runCase('594', 'fixture_hr_gen_594');
    expect(exact.unproven).toEqual([]);
    expect(exact.executableRecipes.has('fixture_hr_job')).toBe(true);
  });

  it('admits vacant mount installation that temporarily removes and reinstalls a covering support', () => {
    const registry = fresh();
    const { car, wheelItem, bareFit, vehBase, mountId } = fixtureLightVehicleKit(registry);
    for (const m of ['fixture_tp_a_mount', 'fixture_tp_b_mount', 'fixture_tp_c_mount'] as const) {
      putVehicleMount(registry, { id: m, name: m, capability: 'light' });
    }
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_tp_frame',
      vehicle: {
        ...vehBase,
        mount: mountId,
        capabilities: ['light'],
        group: undefined,
        sites: { aslot: 'A slot', bslot: 'B slot' },
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_tp_sup_a',
      vehicle: {
        ...vehBase,
        mount: 'fixture_tp_a_mount',
        capabilities: ['light'],
        group: undefined,
        sites: { cslot: 'C slot' },
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_tp_sup_b',
      vehicle: { ...vehBase, mount: 'fixture_tp_b_mount', capabilities: ['light'], group: undefined },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_tp_child',
      vehicle: { ...vehBase, mount: 'fixture_tp_c_mount', capabilities: ['light'], group: undefined },
    });
    putItem(registry, materialItem('fixture_tp_tool_a', { category: 'tool', tool: { qualities: { fixturetpa: 1 } } }));
    putItem(
      registry,
      materialItem('fixture_tp_tool_bc', { category: 'tool', tool: { qualities: { fixturetpbc: 1 } } }),
    );
    for (const id of [
      'fixture_tp_sup_a',
      'fixture_tp_sup_b',
      'fixture_tp_child',
      'fixture_tp_tool_a',
      'fixture_tp_tool_bc',
    ]) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_tp_bp',
      fittings: [
        { ...bareFit, id: 'frame', part: 'fixture_tp_frame', supportedBy: [] },
        {
          ...bareFit,
          id: 'sup_a',
          part: 'fixture_tp_sup_a',
          supportedBy: ['frame'],
          site: { provider: 'fixture_tp_frame', key: 'aslot' },
          service: { mount: 'fixture_tp_a_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturetpa: 1 } },
        },
        {
          ...bareFit,
          id: 'sup_b',
          part: 'fixture_tp_sup_b',
          supportedBy: ['frame'],
          behind: 'sup_a',
          site: { provider: 'fixture_tp_frame', key: 'bslot' },
          service: { mount: 'fixture_tp_b_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturetpbc: 1 } },
        },
        {
          ...bareFit,
          id: 'child',
          part: 'fixture_tp_child',
          supportedBy: ['sup_a', 'sup_b'],
          site: { provider: 'fixture_tp_sup_a', key: 'cslot' },
          service: { mount: 'fixture_tp_c_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturetpbc: 1 } },
        },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);
    registry.templates.set('fixture_tp_tpl', {
      id: 'fixture_tp_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    putValidLayout(
      registry,
      simpleLayout('site_tp', 'fixture_tp_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_tp_bp',
            placementKey: 'vtp_1',
            position: [12, 0.5, 12],
            facing: 'n',
            removed: ['sup_b', 'child'],
          },
        ],
      }),
    );
    const scope = new Set<string>();
    const runCase = (tag: string, includeToolA: boolean) => {
      const reach = checkStartReachability(
        registry,
        minimalStart(`tp_${tag}`, 'site_tp', {
          recipes: [],
          kit: pileKit([
            ...(includeToolA ? [{ id: 'ta', item: 'fixture_tp_tool_a', count: 1 }] : []),
            { id: 'tbc', item: 'fixture_tp_tool_bc', count: 1 },
            { id: 'sb', item: 'fixture_tp_sup_b', count: 1 },
            { id: 'ch', item: 'fixture_tp_child', count: 1 },
          ]),
        }),
        { sites: new Set(['site_tp']), recipes: scope },
      );
      expect(reach.unproven).toEqual([]);
      return checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
    };

    // Peel installed sup_a -> install sup_b -> reinstall sup_a from peeled copy -> install child.
    expect(runCase('ok', true)).not.toContain('items:fixture_tp_child');
    // Negative control: without sup_a's service tool, sup_a cannot be peeled so child stays orphaned.
    expect(runCase('no_tool_a', false)).toContain('items:fixture_tp_child');
  });

  it('retains jointly necessary multi-layer wreck obstructions over an add-on load floor', () => {
    const registry = fresh();
    const cell = registry.inventory.get('player')!.cellMetres;
    const { car, wheelItem, bareFit, vehBase } = fixtureLightVehicleKit(registry);
    const wheelModel = structuredClone(baseline.models.get(wheelItem.model!)!);
    putVehicleMount(registry, { id: 'fixture_ml_mount', name: 'fixture_ml_mount', capability: 'light' });
    registry.models.set('fixture_ml_slab_model', {
      ...wheelModel,
      id: 'fixture_ml_slab_model',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [cell, cell / 2, cell],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [2 * cell, cell, 2 * cell] }],
        },
      },
    });
    registry.models.set('fixture_ml_tall_model', {
      ...wheelModel,
      id: 'fixture_ml_tall_model',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [cell / 2, cell, cell / 2],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [cell, 2 * cell, cell] }],
        },
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_ml_floor',
      model: 'fixture_ml_slab_model',
      vehicle: {
        ...vehBase,
        mount: undefined,
        capabilities: ['structure', 'load_floor'],
        group: undefined,
        sites: { lowslot: 'Low slot' },
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_ml_dummy',
      model: 'fixture_ml_slab_model',
      vehicle: { ...vehBase, mount: undefined, capabilities: ['light'], group: 'mldummy' },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_ml_lower',
      model: 'fixture_ml_slab_model',
      vehicle: { ...vehBase, mount: undefined, capabilities: ['light'], group: 'mllow' },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_ml_upper',
      model: 'fixture_ml_slab_model',
      vehicle: { ...vehBase, mount: undefined, capabilities: ['light'], group: 'mlhigh' },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_ml_addon',
      model: 'fixture_ml_tall_model',
      vehicle: {
        ...vehBase,
        mount: 'fixture_ml_mount',
        capabilities: ['light'],
        group: undefined,
        addon: { requires: 'load_floor' },
        service: { mount: 'fixture_ml_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturemlw: 1 } },
      },
    });
    putItem(registry, materialItem('fixture_ml_wrench', { category: 'tool', tool: { qualities: { fixturemlw: 1 } } }));
    for (const id of ['fixture_ml_addon', 'fixture_ml_wrench']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_ml_bp',
      fittings: [
        { ...bareFit, id: 'floor', part: 'fixture_ml_floor', at: [0, 0, 0], supportedBy: [] },
        { ...bareFit, id: 'dummy', part: 'fixture_ml_dummy', at: [0, -2 * cell, 0], supportedBy: ['floor'] },
        { ...bareFit, id: 'lower', part: 'fixture_ml_lower', at: [0, cell, 0], supportedBy: ['floor'] },
        { ...bareFit, id: 'upper', part: 'fixture_ml_upper', at: [0, 2 * cell, 0], supportedBy: ['floor'] },
      ],
    });
    putVehicleState(registry, {
      id: 'fixture_ml_state_both',
      severitySwing: 0,
      groups: { mldummy: { gone: 0.5 }, mllow: { gone: 0.5 }, mlhigh: { gone: 0.5 } },
      mustTake: ['mldummy'],
      condition: { mean: 1, spread: 0 },
      damaged: { share: 0, mean: 1, spread: 0 },
      fuel: { dry: 1, most: 0 },
      battery: { flat: 1, most: 0 },
      kit: 0,
    });
    putVehicleState(registry, {
      id: 'fixture_ml_state_low_only',
      severitySwing: 0,
      groups: { mldummy: { gone: 0.5 }, mllow: { gone: 0.5 }, mlhigh: { gone: 0 } },
      mustTake: ['mldummy'],
      condition: { mean: 1, spread: 0 },
      damaged: { share: 0, mean: 1, spread: 0 },
      fuel: { dry: 1, most: 0 },
      battery: { flat: 1, most: 0 },
      kit: 0,
    });
    expect(vehicleContentIssues(registry)).toEqual([]);
    registry.templates.set('fixture_ml_tpl', {
      id: 'fixture_ml_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    const runCase = (tag: string, state: string) => {
      const siteId = `site_ml_${tag}`;
      putValidLayout(
        registry,
        simpleLayout(siteId, 'fixture_ml_tpl', {
          bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
          vehicles: [
            { blueprint: 'fixture_ml_bp', placementKey: `vml_${tag}`, position: [12, 0.5, 12], facing: 'n', state },
          ],
        }),
      );
      const scope = new Set<string>();
      const reach = checkStartReachability(
        registry,
        minimalStart(`ml_${tag}`, siteId, {
          recipes: [],
          kit: pileKit([
            { id: 'w', item: 'fixture_ml_wrench', count: 1 },
            { id: 'a', item: 'fixture_ml_addon', count: 1 },
          ]),
        }),
        { sites: new Set([siteId]), recipes: scope },
      );
      expect(reach.unproven).toEqual([]);
      return checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
    };

    // Both layers removable by wreck draw -> retains the both-gone outcome and admits the 2-cell-tall add-on.
    expect(runCase('both', 'fixture_ml_state_both')).not.toContain('items:fixture_ml_addon');
    // Negative control: upper layer stays -> vertical clearance capped at 1 cell -> 2-cell-tall add-on rejected.
    expect(runCase('low_only', 'fixture_ml_state_low_only')).toContain('items:fixture_ml_addon');

    // Mixed clearing (manual peel on lower + wreck loss on non-serviceable upper): wreck dominance must preserve
    // the upper-gone outcome even though the intact lower layer still covers the floor before manual removal.
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_ml_lower_svc',
      model: 'fixture_ml_slab_model',
      vehicle: { ...vehBase, mount: 'fixture_ml_mount', capabilities: ['light'], group: 'mllow' },
    });
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_ml_bp_mixed',
      fittings: [
        { ...bareFit, id: 'floor', part: 'fixture_ml_floor', at: [0, 0, 0], supportedBy: [] },
        { ...bareFit, id: 'dummy', part: 'fixture_ml_dummy', at: [0, -2 * cell, 0], supportedBy: ['floor'] },
        {
          ...bareFit,
          id: 'lower',
          part: 'fixture_ml_lower_svc',
          at: [0, cell, 0],
          supportedBy: ['floor'],
          site: { provider: 'fixture_ml_floor', key: 'lowslot' },
          service: { mount: 'fixture_ml_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturemlw: 1 } },
        },
        { ...bareFit, id: 'upper', part: 'fixture_ml_upper', at: [0, 2 * cell, 0], supportedBy: ['floor'] },
      ],
    });
    putVehicleState(registry, {
      id: 'fixture_ml_state_upper_only',
      severitySwing: 0,
      groups: { mldummy: { gone: 0.5 }, mllow: { gone: 0 }, mlhigh: { gone: 0.5 } },
      mustTake: ['mldummy'],
      condition: { mean: 1, spread: 0 },
      damaged: { share: 0, mean: 1, spread: 0 },
      fuel: { dry: 1, most: 0 },
      battery: { flat: 1, most: 0 },
      kit: 0,
    });
    expect(vehicleContentIssues(registry)).toEqual([]);
    const runMixed = (tag: string, state: string) => {
      const siteId = `site_ml_mix_${tag}`;
      putValidLayout(
        registry,
        simpleLayout(siteId, 'fixture_ml_tpl', {
          bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
          vehicles: [
            {
              blueprint: 'fixture_ml_bp_mixed',
              placementKey: `vmlm_${tag}`,
              position: [12, 0.5, 12],
              facing: 'n',
              state,
            },
          ],
        }),
      );
      const scope = new Set<string>();
      const reach = checkStartReachability(
        registry,
        minimalStart(`mlm_${tag}`, siteId, {
          recipes: [],
          kit: pileKit([
            { id: 'w', item: 'fixture_ml_wrench', count: 1 },
            { id: 'a', item: 'fixture_ml_addon', count: 1 },
          ]),
        }),
        { sites: new Set([siteId]), recipes: scope },
      );
      expect(reach.unproven).toEqual([]);
      return checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
    };
    expect(runMixed('upper_gone', 'fixture_ml_state_upper_only')).not.toContain('items:fixture_ml_addon');
    expect(runMixed('upper_intact', 'fixture_ml_state_low_only')).toContain('items:fixture_ml_addon');
  });

  it('enumerates alternative minimal add-on clearance peels when an earlier peel fails its joint witness', () => {
    const registry = fresh();
    const cell = registry.inventory.get('player')!.cellMetres;
    const { car, wheelItem, bareFit, vehBase } = fixtureLightVehicleKit(registry);
    const wheelModel = structuredClone(baseline.models.get(wheelItem.model!)!);
    for (const m of ['fixture_ap_mount', 'fixture_ap_blk_a_mount', 'fixture_ap_blk_b_mount'] as const) {
      putVehicleMount(registry, { id: m, name: m, capability: 'light' });
    }
    registry.models.set('fixture_ap_floor_model', {
      ...wheelModel,
      id: 'fixture_ap_floor_model',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [cell, cell / 2, cell],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [2 * cell, cell, 2 * cell] }],
        },
      },
    });
    registry.models.set('fixture_ap_half_model', {
      ...wheelModel,
      id: 'fixture_ap_half_model',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [cell / 2, cell / 2, cell],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [cell, cell, 2 * cell] }],
        },
      },
    });
    registry.models.set('fixture_ap_plate_model', {
      ...wheelModel,
      id: 'fixture_ap_plate_model',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [cell / 2, cell / 2, cell / 2],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [cell, cell, cell] }],
        },
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_ap_floor',
      model: 'fixture_ap_floor_model',
      vehicle: {
        ...vehBase,
        mount: undefined,
        capabilities: ['structure', 'load_floor'],
        group: undefined,
        sites: { slota: 'Slot A', slotb: 'Slot B' },
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_ap_blk_a',
      model: 'fixture_ap_half_model',
      vehicle: { ...vehBase, mount: 'fixture_ap_blk_a_mount', capabilities: ['light'], group: undefined },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_ap_blk_b',
      model: 'fixture_ap_half_model',
      vehicle: { ...vehBase, mount: 'fixture_ap_blk_b_mount', capabilities: ['light'], group: undefined },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_ap_plate',
      model: 'fixture_ap_plate_model',
      vehicle: {
        ...vehBase,
        mount: 'fixture_ap_mount',
        capabilities: ['light'],
        group: undefined,
        addon: { requires: 'load_floor' },
        service: { mount: 'fixture_ap_mount', timeGameMinutes: gameMinutes(1), qualities: { fixtureapw: 1 } },
      },
    });
    putItem(registry, materialItem('fixture_ap_wrench', { category: 'tool', tool: { qualities: { fixtureapw: 1 } } }));
    putItem(registry, materialItem('fixture_ap_tool_a', { category: 'tool', tool: { qualities: { fixtureapa: 1 } } }));
    putItem(registry, materialItem('fixture_ap_tool_b', { category: 'tool', tool: { qualities: { fixtureapb: 1 } } }));
    for (const id of ['fixture_ap_plate', 'fixture_ap_wrench', 'fixture_ap_tool_a', 'fixture_ap_tool_b']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    // Single-roll loot table makes tool_a and plate mutually exclusive while keeping both marginally reachable.
    // On fixture_ap_bp_ab, peeling {blk_a} is geometrically admissible first but fails its joint witness with plate,
    // forcing enumeration to continue to the alternative minimal peel {blk_b}.
    putLoot(registry, {
      id: 'fixture_ap_exclusive_loot',
      rolls: [1, 1],
      entries: [
        { id: 'ta', item: 'fixture_ap_tool_a', weight: 1 },
        { id: 'plate', item: 'fixture_ap_plate', weight: 1 },
      ],
    });
    const floorFit = {
      ...bareFit,
      id: 'floor',
      part: 'fixture_ap_floor',
      at: [0, 0, 0] as [number, number, number],
      supportedBy: [],
    };
    const blkAFit = {
      ...bareFit,
      id: 'blk_a',
      part: 'fixture_ap_blk_a',
      at: [0, cell, 0] as [number, number, number],
      supportedBy: ['floor'],
      site: { provider: 'fixture_ap_floor', key: 'slota' },
      service: { mount: 'fixture_ap_blk_a_mount', timeGameMinutes: gameMinutes(1), qualities: { fixtureapa: 1 } },
    };
    const blkBFit = {
      ...bareFit,
      id: 'blk_b',
      part: 'fixture_ap_blk_b',
      at: [cell, cell, 0] as [number, number, number],
      supportedBy: ['floor'],
      site: { provider: 'fixture_ap_floor', key: 'slotb' },
      service: { mount: 'fixture_ap_blk_b_mount', timeGameMinutes: gameMinutes(1), qualities: { fixtureapb: 1 } },
    };
    putVehicleBlueprint(registry, { ...car, id: 'fixture_ap_bp_ab', fittings: [floorFit, blkAFit, blkBFit] });
    putVehicleBlueprint(registry, { ...car, id: 'fixture_ap_bp_ba', fittings: [floorFit, blkBFit, blkAFit] });
    expect(vehicleContentIssues(registry)).toEqual([]);
    registry.templates.set('fixture_ap_tpl', {
      id: 'fixture_ap_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box', loot: 'fixture_ap_exclusive_loot' } },
    });
    const runCase = (tag: string, blueprint: string, includeToolB: boolean) => {
      const siteId = `site_ap_${tag}`;
      putValidLayout(
        registry,
        simpleLayout(siteId, 'fixture_ap_tpl', {
          bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
          vehicles: [{ blueprint, placementKey: `vap_${tag}`, position: [12, 0.5, 12], facing: 'n' }],
        }),
      );
      const scope = new Set<string>();
      const reach = checkStartReachability(
        registry,
        minimalStart(`ap_${tag}`, siteId, {
          recipes: [],
          kit: pileKit([
            { id: 'w', item: 'fixture_ap_wrench', count: 1 },
            ...(includeToolB ? [{ id: 'tb', item: 'fixture_ap_tool_b', count: 1 }] : []),
          ]),
        }),
        { sites: new Set([siteId]), recipes: scope },
      );
      expect(reach.unproven).toEqual([]);
      return checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
    };

    // With tool_b available alongside marginally reachable (but exclusive) tool_a, both fitting orders prove plate.
    expect(runCase('ab_ok', 'fixture_ap_bp_ab', true)).not.toContain('items:fixture_ap_plate');
    expect(runCase('ba_ok', 'fixture_ap_bp_ba', true)).not.toContain('items:fixture_ap_plate');
    // Negative control: without tool_b, only mutually exclusive tool_a exists, so plate stays orphaned in both orders.
    expect(runCase('ab_excl_only', 'fixture_ap_bp_ab', false)).toContain('items:fixture_ap_plate');
    expect(runCase('ba_excl_only', 'fixture_ap_bp_ba', false)).toContain('items:fixture_ap_plate');
  });

  it('binds cargo-space add-on mounts to obtainable same-vehicle or cross-vehicle fitted donors', () => {
    const registry = fresh();
    const cell = registry.inventory.get('player')!.cellMetres;
    const { car, wheelItem, bareFit, vehBase } = fixtureLightVehicleKit(registry);
    const wheelModel = structuredClone(baseline.models.get(wheelItem.model!)!);
    putVehicleMount(registry, { id: 'fixture_cp_mount', name: 'fixture_cp_mount', capability: 'light' });
    registry.models.set('fixture_cp_floor_model', {
      ...wheelModel,
      id: 'fixture_cp_floor_model',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [cell, cell / 2, cell],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [2 * cell, cell, 2 * cell] }],
        },
      },
    });
    registry.models.set('fixture_cp_box_model', {
      ...wheelModel,
      id: 'fixture_cp_box_model',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [cell / 2, cell / 2, cell / 2],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [cell, cell, cell] }],
        },
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_cp_floor',
      model: 'fixture_cp_floor_model',
      vehicle: {
        ...vehBase,
        mount: undefined,
        capabilities: ['structure', 'load_floor'],
        group: undefined,
        sites: { boxslot: 'Box slot', hostslot: 'Host slot' },
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_cp_box',
      model: 'fixture_cp_box_model',
      vehicle: {
        ...vehBase,
        mount: 'fixture_cp_mount',
        capabilities: ['light'],
        group: undefined,
        cargoSpace: { handlingSimSeconds: simSeconds(1) },
        addon: { requires: 'load_floor' },
        // Add-on mount requires fixture_cp_wrench (fixturecpw: 1), distinct from donor_box's fixture_cp_puller
        // and from fixture_cp_bp_host's vacant host_box site quality (fixture_cp_installer).
        service: { mount: 'fixture_cp_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturecpw: 1 } },
      },
    });
    putItem(registry, materialItem('fixture_cp_wrench', { category: 'tool', tool: { qualities: { fixturecpw: 1 } } }));
    putItem(
      registry,
      materialItem('fixture_cp_puller', { category: 'tool', tool: { qualities: { fixturecppull: 1 } } }),
    );
    putItem(
      registry,
      materialItem('fixture_cp_installer', { category: 'tool', tool: { qualities: { fixturecpinstall: 1 } } }),
    );
    for (const id of ['fixture_cp_box', 'fixture_cp_wrench', 'fixture_cp_puller', 'fixture_cp_installer']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    const floorFit = {
      ...bareFit,
      id: 'floor',
      part: 'fixture_cp_floor',
      at: [0, 0, 0] as [number, number, number],
      supportedBy: [],
    };
    const hostBoxFit = {
      ...bareFit,
      id: 'host_box',
      part: 'fixture_cp_box',
      mirror: undefined,
      at: [cell / 2, cell, cell / 2] as [number, number, number],
      cargo: [1, 1, 1] as [number, number, number],
      supportedBy: ['floor'],
      site: { provider: 'fixture_cp_floor', key: 'hostslot' },
      service: { mount: 'fixture_cp_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturecpinstall: 1 } },
    };
    const donorBoxFit = {
      ...bareFit,
      id: 'donor_box',
      part: 'fixture_cp_box',
      mirror: undefined,
      at: [cell / 2, cell, cell / 2] as [number, number, number],
      cargo: [1, 1, 1] as [number, number, number],
      supportedBy: ['floor'],
      site: { provider: 'fixture_cp_floor', key: 'boxslot' },
      service: { mount: 'fixture_cp_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturecppull: 1 } },
    };
    putVehicleBlueprint(registry, { ...car, id: 'fixture_cp_bp_host', fittings: [floorFit, hostBoxFit] });
    putVehicleBlueprint(registry, { ...car, id: 'fixture_cp_bp_donor', fittings: [floorFit, donorBoxFit] });
    expect(vehicleContentIssues(registry)).toEqual([]);
    registry.templates.set('fixture_cp_tpl', {
      id: 'fixture_cp_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    const runLayoutCase = (
      tag: string,
      vehicles: readonly { blueprint: string; position: [number, number, number]; removed?: readonly string[] }[],
      kitItems: readonly { id: string; item: string; count: number }[],
    ) => {
      const siteId = `site_cp_${tag}`;
      putValidLayout(
        registry,
        simpleLayout(siteId, 'fixture_cp_tpl', {
          bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
          vehicles: vehicles.map((v, idx) => ({
            blueprint: v.blueprint,
            placementKey: `vcp_${tag}_${idx}`,
            position: v.position,
            facing: 'n' as const,
            ...(v.removed ? { removed: [...v.removed] } : {}),
          })),
        }),
      );
      const scope = new Set<string>();
      const reach = checkStartReachability(
        registry,
        minimalStart(`cp_${tag}`, siteId, { recipes: [], kit: pileKit(kitItems) }),
        { sites: new Set([siteId]), recipes: scope },
      );
      expect(reach.unproven).toEqual([]);
      return checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
    };

    // 1. Loose unsized cargo-space item alone cannot install on open floor or into a vacant cargo site.
    const looseLints = runLayoutCase(
      'loose_only',
      [{ blueprint: 'fixture_cp_bp_host', position: [10, 0.5, 12], removed: ['host_box'] }],
      [
        { id: 'w', item: 'fixture_cp_wrench', count: 1 },
        { id: 'i', item: 'fixture_cp_installer', count: 1 },
        { id: 'b', item: 'fixture_cp_box', count: 1 },
      ],
    );
    expect(looseLints).toContain('items:fixture_cp_box');
    expect(looseLints).toContain('items:fixture_cp_wrench');
    expect(looseLints).toContain('items:fixture_cp_installer');

    // 2. Inaccessible fitted donor (missing puller) cannot lend dimensions to a loose unsized copy.
    const inaccLints = runLayoutCase(
      'inaccessible_donor',
      [
        { blueprint: 'fixture_cp_bp_host', position: [10, 0.5, 12], removed: ['host_box'] },
        { blueprint: 'fixture_cp_bp_donor', position: [18, 0.5, 12] },
      ],
      [
        { id: 'w', item: 'fixture_cp_wrench', count: 1 },
        { id: 'i', item: 'fixture_cp_installer', count: 1 },
        { id: 'b', item: 'fixture_cp_box', count: 1 },
      ],
    );
    expect(inaccLints).toContain('items:fixture_cp_box');
    expect(inaccLints).toContain('items:fixture_cp_wrench');
    expect(inaccLints).toContain('items:fixture_cp_installer');

    // 3. Same-vehicle cargo add-on (donor only, no loose box): peeling donor_box with puller lets it mount back
    // as a cargo add-on via wrench (only reachable through cargo add-on probes, not donor_box's own reinstall).
    const sameLints = runLayoutCase(
      'same_vehicle_donor',
      [{ blueprint: 'fixture_cp_bp_donor', position: [10, 0.5, 12] }],
      [
        { id: 'w', item: 'fixture_cp_wrench', count: 1 },
        { id: 'p', item: 'fixture_cp_puller', count: 1 },
      ],
    );
    expect(sameLints).not.toContain('items:fixture_cp_wrench');

    // 4. Donor alone cannot credit the host-specific vacant cargo site tool (fixture_cp_installer).
    const donorOnlyLints = runLayoutCase(
      'donor_only_no_host',
      [{ blueprint: 'fixture_cp_bp_donor', position: [10, 0.5, 12] }],
      [
        { id: 'i', item: 'fixture_cp_installer', count: 1 },
        { id: 'p', item: 'fixture_cp_puller', count: 1 },
      ],
    );
    expect(donorOnlyLints).toContain('items:fixture_cp_installer');

    // 5. Cross-vehicle donor (host vacant site + donor fitted box, no loose box, no add-on wrench):
    // fixture_cp_installer is credited ONLY by peeling donor_box and installing it on fixture_cp_bp_host.
    const crossLints = runLayoutCase(
      'cross_vehicle_donor',
      [
        { blueprint: 'fixture_cp_bp_host', position: [10, 0.5, 12], removed: ['host_box'] },
        { blueprint: 'fixture_cp_bp_donor', position: [18, 0.5, 12] },
      ],
      [
        { id: 'i', item: 'fixture_cp_installer', count: 1 },
        { id: 'p', item: 'fixture_cp_puller', count: 1 },
      ],
    );
    expect(crossLints).not.toContain('items:fixture_cp_installer');

    // 6. Mutually exclusive host and donor vehicles in a 1-draw pool cannot transfer cargo dimensions across branches.
    putParkedVehicleTemplate(registry, 'fixture_cp_tpl_host', {
      blueprint: 'fixture_cp_bp_host',
      facing: 'n',
      removed: ['host_box'],
    });
    putParkedVehicleTemplate(registry, 'fixture_cp_tpl_donor', {
      blueprint: 'fixture_cp_bp_donor',
      facing: 'n',
    });
    registry.mapPools.set('fixture_cp_excl_pool', {
      id: 'fixture_cp_excl_pool',
      choices: [
        { ref: { kind: 'template', id: 'fixture_cp_tpl_host' }, weight: 1 },
        { ref: { kind: 'template', id: 'fixture_cp_tpl_donor' }, weight: 1 },
      ],
    });
    const baseComposed = [...baseline.scenarios.values()].find(
      (candidate): candidate is ComposedSiteDef => candidate.kind === 'composedSite',
    )!;
    registry.scenarios.set('site_cp_exclusive', {
      ...structuredClone(baseComposed),
      id: 'site_cp_exclusive',
      asks: [{ kind: 'place', id: 'fixture_cp_excl_yard', pool: 'fixture_cp_excl_pool', supplies: [] }],
      eventRules: [],
      waves: undefined,
    });
    const exclScope = new Set<string>();
    const exclReach = checkStartReachability(
      registry,
      minimalStart('cp_exclusive', 'site_cp_exclusive', {
        recipes: [],
        kit: pileKit([
          { id: 'i', item: 'fixture_cp_installer', count: 1 },
          { id: 'p', item: 'fixture_cp_puller', count: 1 },
          { id: 'b', item: 'fixture_cp_box', count: 1 },
        ]),
      }),
      { sites: new Set(['site_cp_exclusive']), recipes: exclScope },
    );
    expect(exclReach.unproven).toEqual([]);
    const exclLints = checkSourceSinkLints(registry, exclReach, { recipes: exclScope }).map(({ path }) => path);
    expect(exclLints).toContain('items:fixture_cp_installer');
  });

  it('streams incomparable service-part bins with bounded cloning and flags unresolved service-spend truncation', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    const bandTop = setFixturePlayerBandAt(registry, 0.95, 'fixture_ss_band_95');
    putItem(registry, materialItem('fixture_ss_part'));
    putItem(registry, materialItem('fixture_ss_out'));
    putPowerDevice(registry, { id: 'fixture_ss_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_ss_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_ss_gen_bp', {
      id: 'fixture_ss_gen_bp',
      slots: [
        {
          id: 'part',
          name: 'part',
          accepts: ['fixture_ss_part'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_ss_gen',
      takeApart: { parts: 'fixture_ss_gen_bp' },
      power: {
        device: 'fixture_ss_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'part', parts: ['fixture_ss_part'], minimum: 0.1, critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_ss_mill',
      workstation: { id: 'fixture_ss_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_ss_mdev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_ss_repair', 'fixture_ss_part', {
        kind: 'repair',
        repair: { amount: 0.01, perSkill: 0, skill: 'crafting', ceiling: bandTop },
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        workstation: 'fixture_ss_ws',
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_ss_job1', 'fixture_ss_out', {
        skills: { crafting: 1 },
        workstation: 'fixture_ss_ws',
      }),
    );
    registry.templates.set('fixture_ss_tpl', {
      id: 'fixture_ss_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['GM']],
      palette: { G: { furniture: 'fixture_ss_gen' }, M: { furniture: 'fixture_ss_mill' } },
    });
    putValidLayout(registry, simpleLayout('site_ss', 'fixture_ss_tpl'));

    // 1. Deterministic bounded-work streaming check: 20 vs 80 mutually Pareto-incomparable point-condition bins
    // must clone the exact same bounded number of states in both constructive and skill solvers (see
    // `packages/engine/src/core/reachabilityConstructive.ts`, `MAX_ITEM_SPEND_BRANCHES`, and
    // `packages/engine/src/core/reachabilitySkills.ts`, `MAX_POOL_ITEM_SPEND_BRANCHES`).
    const scope = new Set(['fixture_ss_repair', 'fixture_ss_job1']);
    const runCount = (tag: string, count: number) =>
      checkStartReachability(
        registry,
        minimalStart(`ss_${tag}`, 'site_ss', {
          recipes: [...scope],
          kit: pileKit(
            Array.from({ length: count }, (_, i) => ({
              id: `p_${i}`,
              item: 'fixture_ss_part',
              count: 1,
              condition: Number((0.1 + i * 0.01).toFixed(2)),
            })),
          ),
        }),
        { sites: new Set(['site_ss']), recipes: scope },
      );
    const res20 = runCount('20', 20);
    const res80 = runCount('80', 80);
    expect(res20.unproven).toEqual([]);
    expect(res80.unproven).toEqual([]);
    expect(res20.executableRecipes.has('fixture_ss_repair')).toBe(true);
    expect(res20.executableRecipes.has('fixture_ss_job1')).toBe(true);
    expect(res80.executableRecipes.has('fixture_ss_repair')).toBe(true);
    expect(res80.executableRecipes.has('fixture_ss_job1')).toBe(true);
    expect(res20.stats.constructiveServiceSpendClones).toBeGreaterThan(0);
    expect(res20.stats.skillServiceSpendClones).toBeGreaterThan(0);
    expect(res80.stats.constructiveServiceSpendClones).toBe(res20.stats.constructiveServiceSpendClones);
    expect(res80.stats.skillServiceSpendClones).toBe(res20.stats.skillServiceSpendClones);

    // Negative control: copies all above repair ceiling cannot practice repair.
    const highRes = checkStartReachability(
      registry,
      minimalStart('ss_high', 'site_ss', {
        recipes: [...scope],
        kit: pileKit(
          Array.from({ length: 20 }, (_, i) => ({
            id: `h_${i}`,
            item: 'fixture_ss_part',
            count: 1,
            condition: Number((0.95 + i * 0.002).toFixed(3)),
          })),
        ),
      }),
      { sites: new Set(['site_ss']), recipes: scope },
    );
    expect(highRes.unproven).toEqual([]);
    expect(highRes.executableRecipes.has('fixture_ss_repair')).toBe(false);
    expect(highRes.executableRecipes.has('fixture_ss_job1')).toBe(false);

    // 2. Unresolved service-spend truncation in both constructive and skill solvers: 5 binary-choice cell service
    // slots overflow the service-spend frontier cap and spend cell_0's lower-charge (0.50-condition) copy on every
    // retained branch, leaving only the higher-condition copy; 4 slots stay within the cap and prove both jobs cleanly.
    setProgression(registry, { practicePerLevel: 10, attributes: undefined });
    const band80 = setFixturePlayerBandAt(registry, 0.8, 'fixture_ss_band_80');
    const cellIds = Array.from({ length: 5 }, (_, i) => `fixture_ss_c${i}`);
    for (const id of cellIds) {
      putItem(registry, materialItem(id, { consumable: { capacity: 100 } }));
    }
    putItem(registry, materialItem('fixture_ss_c1_out'));
    const buildTruncCase = (tag: string, slotCount: number, c0HighCond: number) => {
      const bpId = `fixture_ss_cgen_bp_${tag}`;
      const genId = `fixture_ss_cgen_${tag}`;
      const tplId = `fixture_ss_ctpl_${tag}`;
      const siteId = `site_ss_trunc_${tag}`;
      const repairId = `fixture_ss_crepair_${tag}`;
      const job1Id = `fixture_ss_cjob1_${tag}`;
      const slots = cellIds.slice(0, slotCount).map((item, idx) => ({
        id: `s${idx}`,
        name: `s${idx}`,
        accepts: [item],
        service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
      }));
      registry.partBlueprints.set(bpId, { id: bpId, slots });
      putFurniture(registry, {
        ...registry.furniture.get('fixture_box')!,
        id: genId,
        takeApart: { parts: bpId },
        power: {
          device: 'fixture_ss_gdev',
          fuelLitres: 0,
          enabled: true,
          requires: slots.map((s, idx) => ({ slot: s.id, parts: [cellIds[idx]!], minimum: 0.5, critical: true })),
        },
      });
      putRecipe(
        registry,
        plainRecipe(repairId, cellIds[0]!, {
          kind: 'repair',
          repair: { amount: 0.05, perSkill: 0, skill: 'crafting', ceiling: band80 },
          timeGameMinutes: gameMinutes(5),
          skills: { crafting: 0 },
          workstation: 'fixture_ss_ws',
        }),
      );
      putRecipe(
        registry,
        plainRecipe(job1Id, 'fixture_ss_c1_out', {
          skills: { crafting: 1 },
          workstation: 'fixture_ss_ws',
        }),
      );
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [2, 1, 1],
        layers: [['GM']],
        palette: { G: { furniture: genId }, M: { furniture: 'fixture_ss_mill' } },
      });
      putValidLayout(registry, simpleLayout(siteId, tplId));
      const caseScope = new Set([repairId, job1Id]);
      const kit = [
        // cell_0: lower-charge copy (fill:0.1, cond:0.50) sorts first; higher-charge copy (fill:0.9, cond:c0HighCond)
        // is Pareto-incomparable because cell_0 is the repair target (ignoreLowCond === false).
        { id: 'c0_low', item: cellIds[0]!, count: 1, condition: 0.5, fill: 0.1 },
        { id: 'c0_high', item: cellIds[0]!, count: 1, condition: c0HighCond, fill: 0.9 },
        ...cellIds.slice(1, slotCount).flatMap((item, idx) => [
          { id: `lo_${idx}`, item, count: 1, condition: 1, fill: 0.1 },
          { id: `hi_${idx}`, item, count: 1, condition: 0.5, fill: 0.9 },
        ]),
      ];
      return {
        repairId,
        job1Id,
        res: checkStartReachability(
          registry,
          minimalStart(`ss_trunc_${tag}`, siteId, { recipes: [...caseScope], kit: pileKit(kit) }),
          { sites: new Set([siteId]), recipes: caseScope },
        ),
      };
    };

    // Constructive truncation (c0HighCond=0.90 >= ceiling 0.80 -> every retained branch up to
    // `MAX_ITEM_SPEND_BRANCHES` leaves only non-repairable 0.90; see
    // `packages/engine/src/core/reachabilityConstructive.ts`, `MAX_ITEM_SPEND_BRANCHES`).
    const c5 = buildTruncCase('c5', 5, 0.9);
    expect(c5.res.executableRecipes.has(c5.repairId)).toBe(false);
    expect(
      c5.res.unproven.some((u) => u.code === 'unproven-constructive-bound' && u.path === `recipe:${c5.repairId}`),
    ).toBe(true);
    const c4 = buildTruncCase('c4', 4, 0.9);
    expect(c4.res.unproven).toEqual([]);
    expect(c4.res.executableRecipes.has(c4.repairId)).toBe(true);
    expect(c4.res.executableRecipes.has(c4.job1Id)).toBe(true);

    // Skill-solver truncation (c0HighCond=0.78 allows 1 repair to reach 0.80 so repair is executable, but reaching
    // crafting:1 requires 2 repairs on the truncated 0.50 copy).
    const s5 = buildTruncCase('s5', 5, 0.78);
    expect(s5.res.executableRecipes.has(s5.repairId)).toBe(true);
    expect(s5.res.executableRecipes.has(s5.job1Id)).toBe(false);
    expect(s5.res.unproven.some((u) => u.code === 'unproven-skill-search' && u.path === '.skills.crafting')).toBe(true);
    const s4 = buildTruncCase('s4', 4, 0.78);
    expect(s4.res.unproven).toEqual([]);
    expect(s4.res.executableRecipes.has(s4.repairId)).toBe(true);
    expect(s4.res.executableRecipes.has(s4.job1Id)).toBe(true);
  });

  it('retains exact IEEE-754 shared-roll repair preimages across chained repairs', () => {
    const registry = fresh();
    const bandTop = setFixturePlayerBandAt(registry, 0.95, 'fixture_bp_band_95');
    putItem(registry, materialItem('fixture_bp_fuse'));
    putItem(registry, materialItem('fixture_bp_patch'));
    putItem(registry, materialItem('fixture_bp_out'));
    registry.itemEconomy.set('fixture_bp_fuse', { id: 'fixture_bp_fuse', notLoot: false, ...fixtureEconomy() });
    putPowerDevice(registry, { id: 'fixture_bp_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_bp_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_bp_gen_bp', {
      id: 'fixture_bp_gen_bp',
      slots: [
        {
          id: 'fuse',
          name: 'fuse',
          accepts: ['fixture_bp_fuse'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_bp_gen',
      takeApart: { parts: 'fixture_bp_gen_bp' },
      power: {
        device: 'fixture_bp_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'fuse', parts: ['fixture_bp_fuse'], minimum: 0.26, critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_bp_mill',
      workstation: { id: 'fixture_bp_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_bp_mdev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_bp_repair', 'fixture_bp_fuse', {
        kind: 'repair',
        repair: { amount: 0.02, perSkill: 0, skill: 'crafting', ceiling: bandTop },
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_bp_patch', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_bp_job', 'fixture_bp_out', {
        skills: { crafting: 0 },
        workstation: 'fixture_bp_ws',
        components: [[{ item: 'fixture_bp_fuse', count: 1 }]],
      }),
    );
    putLoot(registry, {
      id: 'fixture_bp_loot_ok',
      rolls: [1, 1],
      entries: [{ id: 'f', item: 'fixture_bp_fuse', count: [2, 2], weight: 1, condition: [0.21, 0.22] }],
    });
    putLoot(registry, {
      id: 'fixture_bp_loot_low',
      rolls: [1, 1],
      entries: [{ id: 'f', item: 'fixture_bp_fuse', count: [2, 2], weight: 1, condition: [0.21, 0.21] }],
    });
    const scope = new Set(['fixture_bp_repair', 'fixture_bp_job']);
    const runLoot = (tag: string, lootId: string) => {
      const tplId = `fixture_bp_tpl_${tag}`;
      const siteId = `site_bp_${tag}`;
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [3, 1, 1],
        layers: [['BGM']],
        palette: {
          B: { furniture: 'fixture_box', loot: lootId },
          G: { furniture: 'fixture_bp_gen' },
          M: { furniture: 'fixture_bp_mill' },
        },
      });
      putValidLayout(registry, simpleLayout(siteId, tplId));
      return checkStartReachability(
        registry,
        minimalStart(`bp_${tag}`, siteId, {
          recipes: [...scope],
          kit: pileKit([{ id: 'patches', item: 'fixture_bp_patch', count: 2 }]),
        }),
        { sites: new Set([siteId]), recipes: scope },
      );
    };

    // (0.22 + 0.02) + 0.02 === 0.26 in IEEE-754 even though 0.26 - 0.02 exceeds 0.24.
    const ok = runLoot('ok', 'fixture_bp_loot_ok');
    expect(ok.unproven).toEqual([]);
    expect(ok.executableRecipes.has('fixture_bp_job')).toBe(true);

    // Negative control: [0.21, 0.21] only reaches 0.25 after two 0.02 repairs (< 0.26).
    const low = runLoot('low', 'fixture_bp_loot_low');
    expect(low.unproven).toEqual([]);
    expect(low.executableRecipes.has('fixture_bp_job')).toBe(false);

    // Bounded binary preimage search on 0.3 gain toward service minimum 0.9 (where 0.9 - 0.3 - 0.3 = 0.30000000000000004
    // and subnormal float preimages reach 0) must complete cleanly and still distinguish reachable vs unreachable chains.
    registry.furniture.get('fixture_bp_gen')!.power!.requires![0]!.minimum = 0.9;
    registry.recipes.get('fixture_bp_repair')!.repair!.amount = 0.3;
    putLoot(registry, {
      id: 'fixture_bp_loot_03_ok',
      rolls: [1, 1],
      entries: [{ id: 'f', item: 'fixture_bp_fuse', count: [2, 2], weight: 1, condition: [0.01, 0.01] }],
    });
    const runGain03 = (tag: string, patches: number) => {
      const tplId = `fixture_bp_tpl_03_${tag}`;
      const siteId = `site_bp_03_${tag}`;
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [3, 1, 1],
        layers: [['BGM']],
        palette: {
          B: { furniture: 'fixture_box', loot: 'fixture_bp_loot_03_ok' },
          G: { furniture: 'fixture_bp_gen' },
          M: { furniture: 'fixture_bp_mill' },
        },
      });
      putValidLayout(registry, simpleLayout(siteId, tplId));
      return checkStartReachability(
        registry,
        minimalStart(`bp_03_${tag}`, siteId, {
          recipes: [...scope],
          kit: pileKit([{ id: 'patches', item: 'fixture_bp_patch', count: patches }]),
        }),
        { sites: new Set([siteId]), recipes: scope },
      );
    };
    const gain03Ok = runGain03('ok', 3);
    expect(gain03Ok.unproven).toEqual([]);
    expect(gain03Ok.executableRecipes.has('fixture_bp_job')).toBe(true);
    const gain03Short = runGain03('short', 2);
    expect(gain03Short.unproven).toEqual([]);
    expect(gain03Short.executableRecipes.has('fixture_bp_job')).toBe(false);
  });

  it('supports vacant sized cargo-space supports backed by distinct removable donor copies', () => {
    const registry = fresh();
    const cell = registry.inventory.get('player')!.cellMetres;
    const { car, wheelItem, bareFit, vehBase } = fixtureLightVehicleKit(registry);
    const wheelModel = structuredClone(baseline.models.get(wheelItem.model!)!);
    for (const m of ['fixture_cs_box_mount', 'fixture_cs_child_mount'] as const) {
      putVehicleMount(registry, { id: m, name: m, capability: 'light' });
    }
    registry.models.set('fixture_cs_frame_model', {
      ...wheelModel,
      id: 'fixture_cs_frame_model',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [cell, cell / 2, cell / 2],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [2 * cell, cell, cell] }],
        },
      },
    });
    registry.models.set('fixture_cs_unit_model', {
      ...wheelModel,
      id: 'fixture_cs_unit_model',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [cell / 2, cell / 2, cell / 2],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [cell, cell, cell] }],
        },
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_cs_frame',
      model: 'fixture_cs_frame_model',
      vehicle: {
        ...vehBase,
        mount: undefined,
        capabilities: ['structure', 'load_floor'],
        group: undefined,
        sites: { boxa: 'Box A', boxb: 'Box B' },
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_cs_box',
      model: 'fixture_cs_unit_model',
      vehicle: {
        ...vehBase,
        mount: 'fixture_cs_box_mount',
        capabilities: ['light'],
        group: undefined,
        cargoSpace: { handlingSimSeconds: simSeconds(1) },
        addon: { requires: 'load_floor' },
        sites: { childslot: 'Child slot' },
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_cs_child',
      model: 'fixture_cs_unit_model',
      vehicle: {
        ...vehBase,
        mount: 'fixture_cs_child_mount',
        capabilities: ['light'],
        group: undefined,
      },
    });
    putItem(
      registry,
      materialItem('fixture_cs_box_tool', { category: 'tool', tool: { qualities: { fixturecsb: 1 } } }),
    );
    putItem(
      registry,
      materialItem('fixture_cs_child_tool', { category: 'tool', tool: { qualities: { fixturecsc: 1 } } }),
    );
    putItem(registry, materialItem('fixture_cs_puller', { category: 'tool', tool: { qualities: { fixturecsp: 1 } } }));
    for (const id of [
      'fixture_cs_box',
      'fixture_cs_child',
      'fixture_cs_box_tool',
      'fixture_cs_child_tool',
      'fixture_cs_puller',
    ]) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    const frameFit = {
      ...bareFit,
      id: 'frame',
      part: 'fixture_cs_frame',
      at: [0, 0, 0] as [number, number, number],
      supportedBy: [],
    };
    const boxAFit = {
      ...bareFit,
      id: 'box_a',
      part: 'fixture_cs_box',
      mirror: undefined,
      at: [cell / 2, cell, cell / 2] as [number, number, number],
      cargo: [1, 1, 1] as [number, number, number],
      supportedBy: ['frame'],
      site: { provider: 'fixture_cs_frame', key: 'boxa' },
      service: { mount: 'fixture_cs_box_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturecsb: 1 } },
    };
    const boxBFit = {
      ...boxAFit,
      id: 'box_b',
      at: [(3 * cell) / 2, cell, cell / 2] as [number, number, number],
      site: { provider: 'fixture_cs_frame', key: 'boxb' },
    };
    const singleChildFit = {
      ...bareFit,
      id: 'child',
      part: 'fixture_cs_child',
      at: [0, 2 * cell, 0] as [number, number, number],
      supportedBy: ['box_a'],
      site: { provider: 'fixture_cs_box', key: 'childslot' },
      service: { mount: 'fixture_cs_child_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturecsc: 1 } },
    };
    const dualChildFit = {
      ...singleChildFit,
      supportedBy: ['box_a', 'box_b'],
    };
    const donorBoxFit = {
      ...boxAFit,
      id: 'donor_box',
      service: { mount: 'fixture_cs_box_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturecsp: 1 } },
    };
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_cs_bp_single',
      fittings: [frameFit, boxAFit, singleChildFit],
    });
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_cs_bp_dual',
      fittings: [frameFit, boxAFit, boxBFit, dualChildFit],
    });
    putVehicleBlueprint(registry, { ...car, id: 'fixture_cs_bp_donor', fittings: [frameFit, donorBoxFit] });
    expect(vehicleContentIssues(registry)).toEqual([]);
    registry.templates.set('fixture_cs_tpl', {
      id: 'fixture_cs_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    const runCase = (opts: {
      readonly tag: string;
      readonly targetBp: string;
      readonly removed: readonly string[];
      readonly donorCount: number;
      readonly includePuller: boolean;
      readonly looseBoxes: number;
    }) => {
      const { tag, targetBp, removed, donorCount, includePuller, looseBoxes } = opts;
      const siteId = `site_cs_${tag}`;
      putValidLayout(
        registry,
        simpleLayout(siteId, 'fixture_cs_tpl', {
          bounds: { x0: 0, z0: 0, x1: 32, z1: 32 },
          vehicles: [
            {
              blueprint: targetBp,
              placementKey: `vcs_t_${tag}`,
              position: [8, 0.5, 12],
              facing: 'n',
              removed: [...removed],
            },
            ...Array.from({ length: donorCount }, (_, i) => ({
              blueprint: 'fixture_cs_bp_donor',
              placementKey: `vcs_d_${tag}_${i}`,
              position: [16 + i * 6, 0.5, 12] as [number, number, number],
              facing: 'n' as const,
            })),
          ],
        }),
      );
      const scope = new Set<string>();
      const reach = checkStartReachability(
        registry,
        minimalStart(`cs_${tag}`, siteId, {
          recipes: [],
          kit: pileKit([
            { id: 'c', item: 'fixture_cs_child', count: 1 },
            { id: 'bt', item: 'fixture_cs_box_tool', count: 1 },
            { id: 'ct', item: 'fixture_cs_child_tool', count: 1 },
            ...(includePuller ? [{ id: 'p', item: 'fixture_cs_puller', count: 1 }] : []),
            ...(looseBoxes > 0 ? [{ id: 'lb', item: 'fixture_cs_box', count: looseBoxes }] : []),
          ]),
        }),
        { sites: new Set([siteId]), recipes: scope },
      );
      expect(reach.unproven).toEqual([]);
      return checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
    };

    // Single vacant cargo support backed by 1 removable donor vehicle admits child.
    expect(
      runCase({
        tag: 'single_ok',
        targetBp: 'fixture_cs_bp_single',
        removed: ['box_a', 'child'],
        donorCount: 1,
        includePuller: true,
        looseBoxes: 0,
      }),
    ).not.toContain('items:fixture_cs_child');
    // Without puller, even loose unsized cargo boxes cannot supply the vacant cargo support.
    expect(
      runCase({
        tag: 'single_no_puller',
        targetBp: 'fixture_cs_bp_single',
        removed: ['box_a', 'child'],
        donorCount: 1,
        includePuller: false,
        looseBoxes: 3,
      }),
    ).toContain('items:fixture_cs_child');
    // Dual vacant cargo supports need 2 distinct sized donor copies: 1 donor + 5 loose unsized copies must fail.
    expect(
      runCase({
        tag: 'dual_one_donor',
        targetBp: 'fixture_cs_bp_dual',
        removed: ['box_a', 'box_b', 'child'],
        donorCount: 1,
        includePuller: true,
        looseBoxes: 5,
      }),
    ).toContain('items:fixture_cs_child');
    // Two distinct removable donor vehicles satisfy both vacant cargo supports and admit child.
    expect(
      runCase({
        tag: 'dual_two_donors',
        targetBp: 'fixture_cs_bp_dual',
        removed: ['box_a', 'box_b', 'child'],
        donorCount: 2,
        includePuller: true,
        looseBoxes: 0,
      }),
    ).not.toContain('items:fixture_cs_child');

    // Two identical fixture_cs_bp_dual vehicles each retaining box_a and lacking box_b/child: one physical copy can
    // donate its box_a to fill the other's vacant box_b and admit child, while a single copy cannot donate to itself.
    const runSameClassDual = (tag: string, copies: number) => {
      const siteId = `site_cs_same_${tag}`;
      putValidLayout(
        registry,
        simpleLayout(siteId, 'fixture_cs_tpl', {
          bounds: { x0: 0, z0: 0, x1: 32, z1: 32 },
          vehicles: Array.from({ length: copies }, (_, i) => ({
            blueprint: 'fixture_cs_bp_dual',
            placementKey: `vcs_same_${tag}_${i}`,
            position: [8 + i * 8, 0.5, 12] as [number, number, number],
            facing: 'n' as const,
            removed: ['box_b', 'child'],
          })),
        }),
      );
      const scope = new Set<string>();
      const reach = checkStartReachability(
        registry,
        minimalStart(`cs_same_${tag}`, siteId, {
          recipes: [],
          kit: pileKit([
            { id: 'c', item: 'fixture_cs_child', count: 1 },
            { id: 'bt', item: 'fixture_cs_box_tool', count: 1 },
            { id: 'ct', item: 'fixture_cs_child_tool', count: 1 },
          ]),
        }),
        { sites: new Set([siteId]), recipes: scope },
      );
      expect(reach.unproven).toEqual([]);
      return checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
    };
    expect(runSameClassDual('two_copies', 2)).not.toContain('items:fixture_cs_child');
    expect(runSameClassDual('one_copy', 1)).toContain('items:fixture_cs_child');
  });

  it('admits add-ons on a legitimately installed replacement load_floor host', () => {
    const registry = fresh();
    const cell = registry.inventory.get('player')!.cellMetres;
    const { car, wheelItem, bareFit, vehBase } = fixtureLightVehicleKit(registry);
    const wheelModel = structuredClone(baseline.models.get(wheelItem.model!)!);
    for (const m of ['fixture_rf_floor_mount', 'fixture_rf_plate_mount'] as const) {
      putVehicleMount(registry, { id: m, name: m, capability: 'light' });
    }
    registry.models.set('fixture_rf_slab_model', {
      ...wheelModel,
      id: 'fixture_rf_slab_model',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [cell, cell / 2, cell],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [2 * cell, cell, 2 * cell] }],
        },
      },
    });
    registry.models.set('fixture_rf_plate_model', {
      ...wheelModel,
      id: 'fixture_rf_plate_model',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [cell / 2, cell / 2, cell / 2],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [cell, cell, cell] }],
        },
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_rf_frame',
      model: 'fixture_rf_slab_model',
      vehicle: {
        ...vehBase,
        mount: undefined,
        capabilities: ['structure'],
        group: undefined,
        sites: { floorslot: 'Floor slot' },
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_rf_floor',
      model: 'fixture_rf_slab_model',
      vehicle: {
        ...vehBase,
        mount: 'fixture_rf_floor_mount',
        capabilities: ['light', 'load_floor'],
        group: undefined,
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_rf_plate',
      model: 'fixture_rf_plate_model',
      vehicle: {
        ...vehBase,
        mount: 'fixture_rf_plate_mount',
        capabilities: ['light'],
        group: undefined,
        addon: { requires: 'load_floor' },
        service: { mount: 'fixture_rf_plate_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturerfw: 1 } },
      },
    });
    putItem(registry, materialItem('fixture_rf_ftool', { category: 'tool', tool: { qualities: { fixturerff: 1 } } }));
    putItem(registry, materialItem('fixture_rf_wtool', { category: 'tool', tool: { qualities: { fixturerfw: 1 } } }));
    for (const id of ['fixture_rf_floor', 'fixture_rf_plate', 'fixture_rf_ftool', 'fixture_rf_wtool']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_rf_bp',
      fittings: [
        { ...bareFit, id: 'frame', part: 'fixture_rf_frame', at: [0, 0, 0], supportedBy: [] },
        {
          ...bareFit,
          id: 'floor',
          part: 'fixture_rf_floor',
          at: [0, cell, 0],
          supportedBy: ['frame'],
          site: { provider: 'fixture_rf_frame', key: 'floorslot' },
          service: { mount: 'fixture_rf_floor_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturerff: 1 } },
        },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);
    putLoot(registry, {
      id: 'fixture_rf_excl_loot',
      rolls: [1, 1],
      entries: [
        { id: 'fl', item: 'fixture_rf_floor', weight: 1 },
        { id: 'pl', item: 'fixture_rf_plate', weight: 1 },
      ],
    });
    registry.templates.set('fixture_rf_tpl', {
      id: 'fixture_rf_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    registry.templates.set('fixture_rf_tpl_excl', {
      id: 'fixture_rf_tpl_excl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box', loot: 'fixture_rf_excl_loot' } },
    });
    const runCase = (tag: string, tplId: string, kitItems: readonly { id: string; item: string; count: number }[]) => {
      const siteId = `site_rf_${tag}`;
      putValidLayout(
        registry,
        simpleLayout(siteId, tplId, {
          bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
          vehicles: [
            {
              blueprint: 'fixture_rf_bp',
              placementKey: `vrf_${tag}`,
              position: [12, 0.5, 12],
              facing: 'n',
              removed: ['floor'],
            },
          ],
        }),
      );
      const scope = new Set<string>();
      const reach = checkStartReachability(
        registry,
        minimalStart(`rf_${tag}`, siteId, { recipes: [], kit: pileKit(kitItems) }),
        { sites: new Set([siteId]), recipes: scope },
      );
      expect(reach.unproven).toEqual([]);
      return checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
    };

    // With replacement floor + floor tool + plate tool + plate, installing the floor unlocks the plate add-on sink.
    expect(
      runCase('ok', 'fixture_rf_tpl', [
        { id: 'f', item: 'fixture_rf_floor', count: 1 },
        { id: 'ft', item: 'fixture_rf_ftool', count: 1 },
        { id: 'wt', item: 'fixture_rf_wtool', count: 1 },
        { id: 'p', item: 'fixture_rf_plate', count: 1 },
      ]),
    ).not.toContain('items:fixture_rf_plate');
    // Missing replacement floor leaves plate orphaned.
    expect(
      runCase('no_floor', 'fixture_rf_tpl', [
        { id: 'ft', item: 'fixture_rf_ftool', count: 1 },
        { id: 'wt', item: 'fixture_rf_wtool', count: 1 },
        { id: 'p', item: 'fixture_rf_plate', count: 1 },
      ]),
    ).toContain('items:fixture_rf_plate');
    // Missing floor installation tool leaves plate orphaned.
    expect(
      runCase('no_ftool', 'fixture_rf_tpl', [
        { id: 'f', item: 'fixture_rf_floor', count: 1 },
        { id: 'wt', item: 'fixture_rf_wtool', count: 1 },
        { id: 'p', item: 'fixture_rf_plate', count: 1 },
      ]),
    ).toContain('items:fixture_rf_plate');
    // Floor and plate mutually exclusive in one single-roll loot table cannot coexist in a joint witness.
    expect(
      runCase('exclusive', 'fixture_rf_tpl_excl', [
        { id: 'ft', item: 'fixture_rf_ftool', count: 1 },
        { id: 'wt', item: 'fixture_rf_wtool', count: 1 },
      ]),
    ).toContain('items:fixture_rf_plate');

    // Sequential staged mount: install replacement floor with the sole floor tool first, then consume that floor tool
    // to craft the plate, then install the plate with the plate wrench -> neither plate nor plate wrench is orphaned.
    putRecipe(
      registry,
      plainRecipe('fixture_rf_craft_plate', 'fixture_rf_plate', {
        components: [[{ item: 'fixture_rf_ftool', count: 1 }]],
      }),
    );
    const runStaged = (tag: string, includeFloor: boolean) => {
      const siteId = `site_rf_staged_${tag}`;
      putValidLayout(
        registry,
        simpleLayout(siteId, 'fixture_rf_tpl', {
          bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
          vehicles: [
            {
              blueprint: 'fixture_rf_bp',
              placementKey: `vrf_s_${tag}`,
              position: [12, 0.5, 12],
              facing: 'n',
              removed: ['floor'],
            },
          ],
        }),
      );
      const scope = new Set(['fixture_rf_craft_plate']);
      const reach = checkStartReachability(
        registry,
        minimalStart(`rf_staged_${tag}`, siteId, {
          recipes: [...scope],
          kit: pileKit([
            ...(includeFloor ? [{ id: 'f', item: 'fixture_rf_floor', count: 1 }] : []),
            { id: 'ft', item: 'fixture_rf_ftool', count: 1 },
            { id: 'wt', item: 'fixture_rf_wtool', count: 1 },
          ]),
        }),
        { sites: new Set([siteId]), recipes: scope },
      );
      expect(reach.unproven).toEqual([]);
      expect(reach.executableRecipes.has('fixture_rf_craft_plate')).toBe(true);
      return checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
    };
    const stagedOk = runStaged('ok', true);
    expect(stagedOk).not.toContain('items:fixture_rf_plate');
    expect(stagedOk).not.toContain('items:fixture_rf_wtool');
    const stagedNoFloor = runStaged('no_floor', false);
    expect(stagedNoFloor).toContain('items:fixture_rf_plate');
    expect(stagedNoFloor).toContain('items:fixture_rf_wtool');

    // Coupled skill training residual & helper-recipe book knowledge:
    // (a) Plate crafted by a crafting:1 recipe where sole training material and replacement floor are mutually
    // exclusive in one roll must remain orphaned; co-available in two rolls clears both plate and plate wrench.
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    putItem(registry, materialItem('fixture_rf_train_mat'));
    putItem(registry, materialItem('fixture_rf_train_out'));
    putItem(registry, materialItem('fixture_rf_sk_seed'));
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_rf_plate_sk1',
      model: 'fixture_rf_plate_model',
      vehicle: {
        ...vehBase,
        mount: 'fixture_rf_plate_mount',
        capabilities: ['light'],
        group: undefined,
        addon: { requires: 'load_floor' },
        service: {
          mount: 'fixture_rf_plate_mount',
          timeGameMinutes: gameMinutes(1),
          qualities: { fixturerfw: 1 },
        },
      },
    });
    for (const id of ['fixture_rf_train_mat', 'fixture_rf_train_out', 'fixture_rf_sk_seed', 'fixture_rf_plate_sk1']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    expect(vehicleContentIssues(registry)).toEqual([]);
    putRecipe(
      registry,
      plainRecipe('fixture_rf_train_rec', 'fixture_rf_train_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_rf_train_mat', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_rf_craft_plate_sk1', 'fixture_rf_plate_sk1', {
        skills: { crafting: 1 },
        components: [[{ item: 'fixture_rf_sk_seed', count: 1 }]],
      }),
    );
    putLoot(registry, {
      id: 'fixture_rf_sk_one',
      rolls: [1, 1],
      entries: [
        { id: 'fl', item: 'fixture_rf_floor', weight: 1 },
        { id: 'tm', item: 'fixture_rf_train_mat', weight: 1 },
      ],
    });
    putLoot(registry, {
      id: 'fixture_rf_sk_two',
      rolls: [2, 2],
      entries: [
        { id: 'fl', item: 'fixture_rf_floor', weight: 1 },
        { id: 'tm', item: 'fixture_rf_train_mat', weight: 1 },
      ],
    });
    const runSkillCase = (tag: string, lootId: string) => {
      const tplId = `fixture_rf_sk_tpl_${tag}`;
      const siteId = `site_rf_sk_${tag}`;
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [1, 1, 1],
        layers: [['B']],
        palette: { B: { furniture: 'fixture_box', loot: lootId } },
      });
      putValidLayout(
        registry,
        simpleLayout(siteId, tplId, {
          bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
          vehicles: [
            {
              blueprint: 'fixture_rf_bp',
              placementKey: `vrf_sk_${tag}`,
              position: [12, 0.5, 12],
              facing: 'n',
              removed: ['floor'],
            },
          ],
        }),
      );
      const scope = new Set(['fixture_rf_train_rec', 'fixture_rf_craft_plate_sk1']);
      const reach = checkStartReachability(
        registry,
        minimalStart(`rf_sk_${tag}`, siteId, {
          recipes: [...scope],
          kit: pileKit([
            { id: 'ft', item: 'fixture_rf_ftool', count: 1 },
            { id: 'wt', item: 'fixture_rf_wtool', count: 1 },
            { id: 'sd', item: 'fixture_rf_sk_seed', count: 1 },
          ]),
        }),
        { sites: new Set([siteId]), recipes: scope },
      );
      expect(reach.unproven).toEqual([]);
      expect(reach.executableRecipes.has('fixture_rf_craft_plate_sk1')).toBe(true);
      return checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
    };
    const skExcl = runSkillCase('excl', 'fixture_rf_sk_one');
    expect(skExcl).toContain('items:fixture_rf_plate_sk1');
    expect(skExcl).toContain('items:fixture_rf_wtool');
    const skCo = runSkillCase('co', 'fixture_rf_sk_two');
    expect(skCo).not.toContain('items:fixture_rf_plate_sk1');
    expect(skCo).not.toContain('items:fixture_rf_wtool');

    // (b) Book-gated helper recipe crafting the plate where the manual and replacement floor are mutually exclusive
    // in one roll must not credit the plate or plate wrench; co-available in two rolls clears both.
    putItem(registry, materialItem('fixture_rf_book_seed'));
    putItem(
      registry,
      materialItem('fixture_rf_manual', {
        book: {
          title: 'Fixture RF Plate Manual',
          recipes: ['fixture_rf_book_craft'],
          readingGameMinutes: gameMinutes(5),
        },
      }),
    );
    for (const id of ['fixture_rf_book_seed', 'fixture_rf_manual']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    putRecipe(
      registry,
      plainRecipe('fixture_rf_book_craft', 'fixture_rf_plate', {
        components: [[{ item: 'fixture_rf_book_seed', count: 1 }]],
      }),
    );
    putLoot(registry, {
      id: 'fixture_rf_bk_one',
      rolls: [1, 1],
      entries: [
        { id: 'fl', item: 'fixture_rf_floor', weight: 1 },
        { id: 'bk', item: 'fixture_rf_manual', weight: 1 },
      ],
    });
    putLoot(registry, {
      id: 'fixture_rf_bk_two',
      rolls: [2, 2],
      entries: [
        { id: 'fl', item: 'fixture_rf_floor', weight: 1 },
        { id: 'bk', item: 'fixture_rf_manual', weight: 1 },
      ],
    });
    const runBookCase = (tag: string, lootId: string) => {
      const tplId = `fixture_rf_bk_tpl_${tag}`;
      const siteId = `site_rf_bk_${tag}`;
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [1, 1, 1],
        layers: [['B']],
        palette: { B: { furniture: 'fixture_box', loot: lootId } },
      });
      putValidLayout(
        registry,
        simpleLayout(siteId, tplId, {
          bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
          vehicles: [
            {
              blueprint: 'fixture_rf_bp',
              placementKey: `vrf_bk_${tag}`,
              position: [12, 0.5, 12],
              facing: 'n',
              removed: ['floor'],
            },
          ],
        }),
      );
      const scope = new Set(['fixture_rf_book_craft']);
      const reach = checkStartReachability(
        registry,
        minimalStart(`rf_bk_${tag}`, siteId, {
          recipes: [],
          kit: pileKit([
            { id: 'ft', item: 'fixture_rf_ftool', count: 1 },
            { id: 'wt', item: 'fixture_rf_wtool', count: 1 },
            { id: 'sd', item: 'fixture_rf_book_seed', count: 1 },
          ]),
        }),
        { sites: new Set([siteId]), recipes: scope },
      );
      expect(reach.unproven).toEqual([]);
      expect(reach.executableRecipes.has('fixture_rf_book_craft')).toBe(true);
      return checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
    };
    const bkExcl = runBookCase('excl', 'fixture_rf_bk_one');
    expect(bkExcl).toContain('items:fixture_rf_plate');
    expect(bkExcl).toContain('items:fixture_rf_wtool');
    const bkCo = runBookCase('co', 'fixture_rf_bk_two');
    expect(bkCo).not.toContain('items:fixture_rf_plate');
    expect(bkCo).not.toContain('items:fixture_rf_wtool');
  });

  it('prunes dominated add-on peel prefixes and flags peel-cap exhaustion without silent failure', () => {
    const registry = fresh();
    const cell = registry.inventory.get('player')!.cellMetres;
    const { car, wheelItem, bareFit, vehBase } = fixtureLightVehicleKit(registry);
    const wheelModel = structuredClone(baseline.models.get(wheelItem.model!)!);
    for (const m of ['fixture_p6_strip_mount', 'fixture_p6_plate_mount'] as const) {
      putVehicleMount(registry, { id: m, name: m, capability: 'light' });
    }
    const stripCount10 = 10;
    const stripCount9 = 9;
    const stripCount6 = 6;
    registry.models.set('fixture_p6_floor10_model', {
      ...wheelModel,
      id: 'fixture_p6_floor10_model',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [(stripCount10 * cell) / 2, cell / 2, cell / 2],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [stripCount10 * cell, cell, cell] }],
        },
      },
    });
    registry.models.set('fixture_p6_floor9_model', {
      ...wheelModel,
      id: 'fixture_p6_floor9_model',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [(stripCount9 * cell) / 2, cell / 2, cell / 2],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [stripCount9 * cell, cell, cell] }],
        },
      },
    });
    registry.models.set('fixture_p6_floor6_model', {
      ...wheelModel,
      id: 'fixture_p6_floor6_model',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [(stripCount6 * cell) / 2, cell / 2, cell / 2],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [stripCount6 * cell, cell, cell] }],
        },
      },
    });
    registry.models.set('fixture_p6_unit_model', {
      ...wheelModel,
      id: 'fixture_p6_unit_model',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [cell / 2, cell / 2, cell / 2],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [cell, cell, cell] }],
        },
      },
    });
    registry.models.set('fixture_p6_pair_model', {
      ...wheelModel,
      id: 'fixture_p6_pair_model',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [(1.9 * cell) / 2, cell / 2, cell / 2],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [1.9 * cell, cell, cell] }],
        },
      },
    });
    registry.models.set('fixture_p6_wide_model', {
      ...wheelModel,
      id: 'fixture_p6_wide_model',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [(2.9 * cell) / 2, cell / 2, cell / 2],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [2.9 * cell, cell, cell] }],
        },
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_p6_floor10',
      model: 'fixture_p6_floor10_model',
      vehicle: {
        ...vehBase,
        mount: undefined,
        capabilities: ['structure', 'load_floor'],
        group: undefined,
        sites: Object.fromEntries(Array.from({ length: stripCount10 }, (_, i) => [`s${i}`, `Strip ${i}`])),
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_p6_floor9',
      model: 'fixture_p6_floor9_model',
      vehicle: {
        ...vehBase,
        mount: undefined,
        capabilities: ['structure', 'load_floor'],
        group: undefined,
        sites: Object.fromEntries(Array.from({ length: stripCount9 }, (_, i) => [`s${i}`, `Strip ${i}`])),
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_p6_floor6',
      model: 'fixture_p6_floor6_model',
      vehicle: {
        ...vehBase,
        mount: undefined,
        capabilities: ['structure', 'load_floor'],
        group: undefined,
        sites: Object.fromEntries(Array.from({ length: stripCount6 }, (_, i) => [`s${i}`, `Strip ${i}`])),
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_p6_strip',
      model: 'fixture_p6_unit_model',
      vehicle: { ...vehBase, mount: 'fixture_p6_strip_mount', capabilities: ['light'], group: undefined },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_p6_plate',
      model: 'fixture_p6_unit_model',
      vehicle: {
        ...vehBase,
        mount: 'fixture_p6_plate_mount',
        capabilities: ['light'],
        group: undefined,
        addon: { requires: 'load_floor' },
        service: { mount: 'fixture_p6_plate_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturep6w: 1 } },
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_p6_pair_plate',
      model: 'fixture_p6_pair_model',
      vehicle: {
        ...vehBase,
        mount: 'fixture_p6_plate_mount',
        capabilities: ['light'],
        group: undefined,
        addon: { requires: 'load_floor' },
        service: { mount: 'fixture_p6_plate_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturep6w: 1 } },
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_p6_wide_plate',
      model: 'fixture_p6_wide_model',
      vehicle: {
        ...vehBase,
        mount: 'fixture_p6_plate_mount',
        capabilities: ['light'],
        group: undefined,
        addon: { requires: 'load_floor' },
        service: { mount: 'fixture_p6_plate_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturep6w: 1 } },
      },
    });
    putItem(registry, materialItem('fixture_p6_wrench', { category: 'tool', tool: { qualities: { fixturep6w: 1 } } }));
    putItem(
      registry,
      materialItem('fixture_p6_strip_tool', { category: 'tool', tool: { qualities: { fixturep6s: 1 } } }),
    );
    for (const id of [
      'fixture_p6_plate',
      'fixture_p6_pair_plate',
      'fixture_p6_wide_plate',
      'fixture_p6_wrench',
      'fixture_p6_strip_tool',
    ]) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    const makeStripsBp = (bpId: string, floorPart: string, count: number) => {
      putVehicleBlueprint(registry, {
        ...car,
        id: bpId,
        fittings: [
          { ...bareFit, id: 'floor', part: floorPart, at: [0, 0, 0], supportedBy: [] },
          ...Array.from({ length: count }, (_, i) => ({
            ...bareFit,
            id: `s${i}`,
            part: 'fixture_p6_strip',
            at: [i * cell, cell, 0] as [number, number, number],
            supportedBy: ['floor'],
            site: { provider: floorPart, key: `s${i}` },
            service: { mount: 'fixture_p6_strip_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturep6s: 1 } },
          })),
        ],
      });
    };
    makeStripsBp('fixture_p6_bp10', 'fixture_p6_floor10', stripCount10);
    makeStripsBp('fixture_p6_bp9', 'fixture_p6_floor9', stripCount9);
    makeStripsBp('fixture_p6_bp6', 'fixture_p6_floor6', stripCount6);
    expect(vehicleContentIssues(registry)).toEqual([]);

    // Part A: 10 individually removable strips where every singleton clears space, while strip_tool and plate are
    // mutually exclusive in one single-roll loot table -> prefix pruning cuts all dominated supersets cleanly so
    // the search proves unreachability without tripping the peel cap.
    putLoot(registry, {
      id: 'fixture_p6_excl_10',
      rolls: [1, 1],
      entries: [
        { id: 'st', item: 'fixture_p6_strip_tool', weight: 1 },
        { id: 'pl', item: 'fixture_p6_plate', weight: 1 },
      ],
    });
    registry.templates.set('fixture_p6_tpl_10', {
      id: 'fixture_p6_tpl_10',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box', loot: 'fixture_p6_excl_10' } },
    });
    putValidLayout(
      registry,
      simpleLayout('site_p6_10', 'fixture_p6_tpl_10', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [{ blueprint: 'fixture_p6_bp10', placementKey: 'vp6_10', position: [12, 0.5, 12], facing: 'n' }],
      }),
    );
    const scope10 = new Set<string>();
    const reach10 = checkStartReachability(
      registry,
      minimalStart('p6_10', 'site_p6_10', {
        recipes: [],
        kit: pileKit([{ id: 'w', item: 'fixture_p6_wrench', count: 1 }]),
      }),
      { sites: new Set(['site_p6_10']), recipes: scope10 },
    );
    expect(reach10.unproven).toEqual([]);
    const stats10 = { addonClearanceVisits: 0 };
    const lints10 = checkSourceSinkLints(registry, reach10, { recipes: scope10, stats: stats10 });
    expect(lints10.some((d) => d.code === 'unproven-vehicle-mount')).toBe(false);
    expect(lints10.some((d) => d.path === 'items:fixture_p6_plate' && d.code === 'orphan-source')).toBe(true);
    // Prefix pruning keeps add-on clearance subset traversal linear rather than exploring all 2^10 strip subsets.
    expect(stats10.addonClearanceVisits).toBeGreaterThan(0);
    expect(stats10.addonClearanceVisits).toBeLessThanOrEqual(64);

    // Part B: 9 strips where only triples of adjacent strips clear room for the 3-cell wide plate exceeds the peel
    // budget when strip_tool and wide_plate cannot coexist -> reports explicit unproven-vehicle-mount instead of
    // silently classifying the plate as orphaned; supplying both in kit finds the first triple cleanly before the cap.
    putLoot(registry, {
      id: 'fixture_p6_excl_9',
      rolls: [1, 1],
      entries: [
        { id: 'st', item: 'fixture_p6_strip_tool', weight: 1 },
        { id: 'wp', item: 'fixture_p6_wide_plate', weight: 1 },
      ],
    });
    registry.templates.set('fixture_p6_tpl_9_excl', {
      id: 'fixture_p6_tpl_9_excl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box', loot: 'fixture_p6_excl_9' } },
    });
    registry.templates.set('fixture_p6_tpl_9_ok', {
      id: 'fixture_p6_tpl_9_ok',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    putValidLayout(
      registry,
      simpleLayout('site_p6_9_excl', 'fixture_p6_tpl_9_excl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [{ blueprint: 'fixture_p6_bp9', placementKey: 'vp6_9e', position: [12, 0.5, 12], facing: 'n' }],
      }),
    );
    const reach9Excl = checkStartReachability(
      registry,
      minimalStart('p6_9_excl', 'site_p6_9_excl', {
        recipes: [],
        kit: pileKit([{ id: 'w', item: 'fixture_p6_wrench', count: 1 }]),
      }),
      { sites: new Set(['site_p6_9_excl']), recipes: scope10 },
    );
    const lints9Excl = checkSourceSinkLints(registry, reach9Excl, { recipes: scope10 });
    expect(
      lints9Excl.some((d) => d.code === 'unproven-vehicle-mount' && d.path === 'items:fixture_p6_wide_plate'),
    ).toBe(true);

    putValidLayout(
      registry,
      simpleLayout('site_p6_9_ok', 'fixture_p6_tpl_9_ok', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [{ blueprint: 'fixture_p6_bp9', placementKey: 'vp6_9o', position: [12, 0.5, 12], facing: 'n' }],
      }),
    );
    const reach9Ok = checkStartReachability(
      registry,
      minimalStart('p6_9_ok', 'site_p6_9_ok', {
        recipes: [],
        kit: pileKit([
          { id: 'w', item: 'fixture_p6_wrench', count: 1 },
          { id: 'st', item: 'fixture_p6_strip_tool', count: 1 },
          { id: 'wp', item: 'fixture_p6_wide_plate', count: 1 },
        ]),
      }),
      { sites: new Set(['site_p6_9_ok']), recipes: scope10 },
    );
    expect(reach9Ok.unproven).toEqual([]);
    const stats9Ok = { addonClearanceVisits: 0 };
    const lints9Ok = checkSourceSinkLints(registry, reach9Ok, { recipes: scope10, stats: stats9Ok });
    expect(lints9Ok.some((d) => d.path === 'items:fixture_p6_wide_plate')).toBe(false);
    expect(stats9Ok.addonClearanceVisits).toBeGreaterThan(0);
    expect(stats9Ok.addonClearanceVisits).toBeLessThanOrEqual(64);

    // Part C: 6 strips where only adjacent pairs clear room for the 2-cell pair_plate, while strip_tool and
    // pair_plate are mutually exclusive -> multi-element dominated-prefix pruning cuts all supersets of admissible
    // pairs so the full search completes cleanly under the visit budget instead of tripping the peel-visit cap
    // (`packages/engine/src/core/reachability.ts`, `MAX_ADDON_PEEL_VISITS`).
    putLoot(registry, {
      id: 'fixture_p6_excl_6',
      rolls: [1, 1],
      entries: [
        { id: 'st', item: 'fixture_p6_strip_tool', weight: 1 },
        { id: 'pp', item: 'fixture_p6_pair_plate', weight: 1 },
      ],
    });
    registry.templates.set('fixture_p6_tpl_6', {
      id: 'fixture_p6_tpl_6',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box', loot: 'fixture_p6_excl_6' } },
    });
    putValidLayout(
      registry,
      simpleLayout('site_p6_6', 'fixture_p6_tpl_6', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [{ blueprint: 'fixture_p6_bp6', placementKey: 'vp6_6', position: [12, 0.5, 12], facing: 'n' }],
      }),
    );
    const reach6 = checkStartReachability(
      registry,
      minimalStart('p6_6', 'site_p6_6', {
        recipes: [],
        kit: pileKit([{ id: 'w', item: 'fixture_p6_wrench', count: 1 }]),
      }),
      { sites: new Set(['site_p6_6']), recipes: scope10 },
    );
    expect(reach6.unproven).toEqual([]);
    const stats6 = { addonClearanceVisits: 0 };
    const lints6 = checkSourceSinkLints(registry, reach6, { recipes: scope10, stats: stats6 });
    expect(lints6.some((d) => d.code === 'unproven-vehicle-mount')).toBe(false);
    expect(lints6.some((d) => d.path === 'items:fixture_p6_pair_plate' && d.code === 'orphan-source')).toBe(true);
    expect(stats6.addonClearanceVisits).toBeGreaterThan(0);
    expect(stats6.addonClearanceVisits).toBeLessThanOrEqual(64);
  });

  it('canonicalizes implied support cascades during wreck-draw enumeration on deep layer chains', () => {
    const registry = fresh();
    const cell = registry.inventory.get('player')!.cellMetres;
    const { car, wheelItem, bareFit, vehBase } = fixtureLightVehicleKit(registry);
    const wheelModel = structuredClone(baseline.models.get(wheelItem.model!)!);
    putVehicleMount(registry, { id: 'fixture_wd_mount', name: 'fixture_wd_mount', capability: 'light' });
    registry.models.set('fixture_wd_slab_model', {
      ...wheelModel,
      id: 'fixture_wd_slab_model',
      parts: {
        body: {
          massKg: 1,
          centreOfMass: [cell / 2, cell / 2, cell / 2],
          voxelGrain: cell,
          collision: [{ min: [0, 0, 0], max: [cell, cell, cell] }],
        },
      },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_wd_floor',
      model: 'fixture_wd_slab_model',
      vehicle: { ...vehBase, mount: undefined, capabilities: ['structure', 'load_floor'], group: undefined },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_wd_dummy',
      model: 'fixture_wd_slab_model',
      vehicle: { ...vehBase, mount: undefined, capabilities: ['light'], group: 'wddummy' },
    });
    const depth = 14;
    for (let i = 0; i < depth; i += 1) {
      putItem(registry, {
        ...wheelItem,
        id: `fixture_wd_l${i}`,
        model: 'fixture_wd_slab_model',
        vehicle: { ...vehBase, mount: undefined, capabilities: ['light'], group: `wdg${i}` },
      });
    }
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_wd_addon',
      model: 'fixture_wd_slab_model',
      vehicle: {
        ...vehBase,
        mount: 'fixture_wd_mount',
        capabilities: ['light'],
        group: undefined,
        addon: { requires: 'load_floor' },
        service: { mount: 'fixture_wd_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturewdw: 1 } },
      },
    });
    putItem(registry, materialItem('fixture_wd_wrench', { category: 'tool', tool: { qualities: { fixturewdw: 1 } } }));
    for (const id of ['fixture_wd_addon', 'fixture_wd_wrench']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_wd_bp',
      fittings: [
        { ...bareFit, id: 'floor', part: 'fixture_wd_floor', at: [0, 0, 0], supportedBy: [] },
        { ...bareFit, id: 'dummy', part: 'fixture_wd_dummy', at: [0, -2 * cell, 0], supportedBy: ['floor'] },
        ...Array.from({ length: depth }, (_, i) => ({
          ...bareFit,
          id: `l${i}`,
          part: `fixture_wd_l${i}`,
          at: [0, (i + 1) * cell, 0] as [number, number, number],
          supportedBy: [i === 0 ? 'floor' : `l${i - 1}`],
        })),
      ],
    });
    const makeState = (id: string, l0Gone: number) => {
      const groups: Record<string, { gone: number }> = { wddummy: { gone: 0.5 } };
      for (let i = 0; i < depth; i += 1) {
        groups[`wdg${i}`] = { gone: i === 0 ? l0Gone : 0.5 };
      }
      putVehicleState(registry, {
        id,
        severitySwing: 0,
        groups,
        mustTake: ['wddummy'],
        condition: { mean: 1, spread: 0 },
        damaged: { share: 0, mean: 1, spread: 0 },
        fuel: { dry: 1, most: 0 },
        battery: { flat: 1, most: 0 },
        kit: 0,
      });
    };
    makeState('fixture_wd_state_clear', 0.5);
    makeState('fixture_wd_state_blocked', 0);
    expect(vehicleContentIssues(registry)).toEqual([]);
    registry.templates.set('fixture_wd_tpl', {
      id: 'fixture_wd_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    const runCase = (tag: string, state: string) => {
      const siteId = `site_wd_${tag}`;
      putValidLayout(
        registry,
        simpleLayout(siteId, 'fixture_wd_tpl', {
          bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
          vehicles: [
            { blueprint: 'fixture_wd_bp', placementKey: `vwd_${tag}`, position: [12, 0.5, 12], facing: 'n', state },
          ],
        }),
      );
      const scope = new Set<string>();
      const reach = checkStartReachability(
        registry,
        minimalStart(`wd_${tag}`, siteId, {
          recipes: [],
          kit: pileKit([
            { id: 'w', item: 'fixture_wd_wrench', count: 1 },
            { id: 'a', item: 'fixture_wd_addon', count: 1 },
          ]),
        }),
        { sites: new Set([siteId]), recipes: scope },
      );
      expect(reach.unproven).toEqual([]);
      return {
        paths: checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path),
        wreckDrawVisits: reach.stats.wreckDrawVisits,
      };
    };

    // 14 chained layers yield only 15 canonical gone sets (avoiding exponential duplicate draws) and admit the add-on.
    const clear = runCase('clear', 'fixture_wd_state_clear');
    expect(clear.paths).not.toContain('items:fixture_wd_addon');
    expect(clear.wreckDrawVisits).toBeGreaterThan(0);
    expect(clear.wreckDrawVisits).toBeLessThanOrEqual(128);
    // Negative control: keeping l0 intact still enumerates cleanly with no unproven diagnostic and orphans the add-on.
    const blocked = runCase('blocked', 'fixture_wd_state_blocked');
    expect(blocked.paths).toContain('items:fixture_wd_addon');
    expect(blocked.wreckDrawVisits).toBeGreaterThan(0);
    expect(blocked.wreckDrawVisits).toBeLessThanOrEqual(128);
  });

  it('requires a joint witness combining furniture housing, spare part, and service tool for housing sinks', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_h8_part'));
    putItem(registry, materialItem('fixture_h8_tool', { category: 'tool', tool: { qualities: { fixtureh8q: 1 } } }));
    for (const id of ['fixture_h8_part', 'fixture_h8_tool']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    registry.partBlueprints.set('fixture_h8_bp', {
      id: 'fixture_h8_bp',
      slots: [
        {
          id: 's0',
          name: 'Slot 0',
          accepts: ['fixture_h8_part'],
          service: { timeGameMinutes: gameMinutes(1), qualities: { fixtureh8q: 1 }, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_h8_housing',
      takeApart: { parts: 'fixture_h8_bp' },
    });
    putLoot(registry, {
      id: 'fixture_h8_one_roll',
      rolls: [1, 1],
      entries: [
        { id: 'p', item: 'fixture_h8_part', weight: 1 },
        { id: 't', item: 'fixture_h8_tool', weight: 1 },
      ],
    });
    putLoot(registry, {
      id: 'fixture_h8_two_rolls',
      rolls: [2, 2],
      entries: [
        { id: 'p', item: 'fixture_h8_part', weight: 1 },
        { id: 't', item: 'fixture_h8_tool', weight: 1 },
      ],
    });
    const runLoot = (tag: string, lootId: string) => {
      const tplId = `fixture_h8_tpl_${tag}`;
      const siteId = `site_h8_${tag}`;
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [2, 1, 1],
        layers: [['BH']],
        palette: {
          B: { furniture: 'fixture_box', loot: lootId },
          H: { furniture: 'fixture_h8_housing' },
        },
      });
      putValidLayout(registry, simpleLayout(siteId, tplId));
      const scope = new Set<string>();
      const reach = checkStartReachability(registry, minimalStart(`h8_${tag}`, siteId, { recipes: [] }), {
        sites: new Set([siteId]),
        recipes: scope,
      });
      expect(reach.unproven).toEqual([]);
      return checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
    };

    // Single-roll table makes spare part and service tool mutually exclusive -> neither can credit the housing sink.
    const oneRoll = runLoot('one_roll', 'fixture_h8_one_roll');
    expect(oneRoll).toContain('items:fixture_h8_part');
    expect(oneRoll).toContain('items:fixture_h8_tool');

    // Two independent rolls allow spare part and service tool to coexist -> both are credited by the housing sink.
    const twoRolls = runLoot('two_rolls', 'fixture_h8_two_rolls');
    expect(twoRolls).not.toContain('items:fixture_h8_part');
    expect(twoRolls).not.toContain('items:fixture_h8_tool');

    // Direct quality provider must not mask an inaccessible rolled tool of the same quality: adding a direct tool
    // credits the spare and the direct tool while leaving the mutually exclusive rolled tool orphaned.
    putItem(
      registry,
      materialItem('fixture_h8_direct_tool', { category: 'tool', tool: { qualities: { fixtureh8q: 1 } } }),
    );
    registry.itemEconomy.set('fixture_h8_direct_tool', {
      id: 'fixture_h8_direct_tool',
      notLoot: false,
      ...fixtureEconomy(),
    });
    const runLootWithDirectTool = (tag: string, lootId: string) => {
      const tplId = `fixture_h8_dt_tpl_${tag}`;
      const siteId = `site_h8_dt_${tag}`;
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [2, 1, 1],
        layers: [['BH']],
        palette: {
          B: { furniture: 'fixture_box', loot: lootId },
          H: { furniture: 'fixture_h8_housing' },
        },
      });
      putValidLayout(registry, simpleLayout(siteId, tplId));
      const scope = new Set<string>();
      const reach = checkStartReachability(
        registry,
        minimalStart(`h8_dt_${tag}`, siteId, {
          recipes: [],
          kit: pileKit([{ id: 'dt', item: 'fixture_h8_direct_tool', count: 1 }]),
        }),
        { sites: new Set([siteId]), recipes: scope },
      );
      expect(reach.unproven).toEqual([]);
      return checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
    };
    const oneRollMasked = runLootWithDirectTool('one_roll', 'fixture_h8_one_roll');
    expect(oneRollMasked).not.toContain('items:fixture_h8_part');
    expect(oneRollMasked).not.toContain('items:fixture_h8_direct_tool');
    expect(oneRollMasked).toContain('items:fixture_h8_tool');
    const twoRollsMasked = runLootWithDirectTool('two_rolls', 'fixture_h8_two_rolls');
    expect(twoRollsMasked).not.toContain('items:fixture_h8_part');
    expect(twoRollsMasked).not.toContain('items:fixture_h8_direct_tool');
    expect(twoRollsMasked).not.toContain('items:fixture_h8_tool');

    // Housing service skills must be coupled with the service branch's residual pool: requiring crafting:1 where
    // the sole training material and the spare part are mutually exclusive in one roll leaves spare and tool orphaned.
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    putItem(registry, materialItem('fixture_h8_train_mat'));
    putItem(registry, materialItem('fixture_h8_train_out'));
    for (const id of ['fixture_h8_train_mat', 'fixture_h8_train_out']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    putRecipe(
      registry,
      plainRecipe('fixture_h8_train_recipe', 'fixture_h8_train_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_h8_train_mat', count: 1 }]],
      }),
    );
    registry.partBlueprints.set('fixture_h8_skill_bp', {
      id: 'fixture_h8_skill_bp',
      slots: [
        {
          id: 's0',
          name: 'Slot 0',
          accepts: ['fixture_h8_part'],
          service: { timeGameMinutes: gameMinutes(1), qualities: { fixtureh8q: 1 }, skills: { crafting: 1 } },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_h8_skill_housing',
      takeApart: { parts: 'fixture_h8_skill_bp' },
    });
    putLoot(registry, {
      id: 'fixture_h8_skill_one_roll',
      rolls: [1, 1],
      entries: [
        { id: 'p', item: 'fixture_h8_part', weight: 1 },
        { id: 'm', item: 'fixture_h8_train_mat', weight: 1 },
      ],
    });
    putLoot(registry, {
      id: 'fixture_h8_skill_two_rolls',
      rolls: [2, 2],
      entries: [
        { id: 'p', item: 'fixture_h8_part', weight: 1 },
        { id: 'm', item: 'fixture_h8_train_mat', weight: 1 },
      ],
    });
    const runSkillLoot = (tag: string, lootId: string) => {
      const tplId = `fixture_h8_sk_tpl_${tag}`;
      const siteId = `site_h8_sk_${tag}`;
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [2, 1, 1],
        layers: [['BH']],
        palette: {
          B: { furniture: 'fixture_box', loot: lootId },
          H: { furniture: 'fixture_h8_skill_housing' },
        },
      });
      putValidLayout(registry, simpleLayout(siteId, tplId));
      const scope = new Set(['fixture_h8_train_recipe']);
      const reach = checkStartReachability(
        registry,
        minimalStart(`h8_sk_${tag}`, siteId, {
          recipes: [...scope],
          kit: pileKit([{ id: 't', item: 'fixture_h8_tool', count: 1 }]),
        }),
        { sites: new Set([siteId]), recipes: scope },
      );
      expect(reach.unproven).toEqual([]);
      const directLints = checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
      // Shallow copy preserves value-based witnessContext and produces identical joint-witness diagnostics.
      const copiedLints = checkSourceSinkLints(registry, { ...reach }, { recipes: scope }).map(({ path }) => path);
      expect(copiedLints).toEqual(directLints);
      return directLints;
    };
    const skillOneRoll = runSkillLoot('one_roll', 'fixture_h8_skill_one_roll');
    expect(skillOneRoll).toContain('items:fixture_h8_part');
    expect(skillOneRoll).toContain('items:fixture_h8_tool');
    const skillTwoRolls = runSkillLoot('two_rolls', 'fixture_h8_skill_two_rolls');
    expect(skillTwoRolls).not.toContain('items:fixture_h8_part');
    expect(skillTwoRolls).not.toContain('items:fixture_h8_tool');
  });

  it('credits only component alternatives that can actually execute in a multi-alternative recipe', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_alt_part'));
    putItem(registry, materialItem('fixture_alt_alt'));
    putItem(registry, materialItem('fixture_alt_out'));
    for (const id of ['fixture_alt_part', 'fixture_alt_alt', 'fixture_alt_out']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    putRecipe(
      registry,
      plainRecipe('fixture_alt_recipe', 'fixture_alt_out', {
        components: [
          [
            { item: 'fixture_alt_part', count: 2 },
            { item: 'fixture_alt_alt', count: 1 },
          ],
        ],
      }),
    );
    registry.templates.set('fixture_alt_tpl', {
      id: 'fixture_alt_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    putValidLayout(registry, simpleLayout('site_alt', 'fixture_alt_tpl'));
    const scope = new Set(['fixture_alt_recipe']);

    // 1x part + 1x alt executes via alt only -> alt is credited while the short 1x part remains orphaned.
    const shortPart = checkStartReachability(
      registry,
      minimalStart('alt_short', 'site_alt', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'p', item: 'fixture_alt_part', count: 1 },
          { id: 'a', item: 'fixture_alt_alt', count: 1 },
        ]),
      }),
      { sites: new Set(['site_alt']), recipes: scope },
    );
    expect(shortPart.unproven).toEqual([]);
    expect(shortPart.executableRecipes.has('fixture_alt_recipe')).toBe(true);
    const shortLints = checkSourceSinkLints(registry, shortPart, { recipes: scope }).map(({ path }) => path);
    expect(shortLints).not.toContain('items:fixture_alt_alt');
    expect(shortLints).toContain('items:fixture_alt_part');

    // Positive control: 2x part + 1x alt lets both alternatives execute and clears both items.
    const bothOk = checkStartReachability(
      registry,
      minimalStart('alt_both', 'site_alt', {
        recipes: [...scope],
        kit: pileKit([
          { id: 'p', item: 'fixture_alt_part', count: 2 },
          { id: 'a', item: 'fixture_alt_alt', count: 1 },
        ]),
      }),
      { sites: new Set(['site_alt']), recipes: scope },
    );
    expect(bothOk.unproven).toEqual([]);
    const bothLints = checkSourceSinkLints(registry, bothOk, { recipes: scope }).map(({ path }) => path);
    expect(bothLints).not.toContain('items:fixture_alt_alt');
    expect(bothLints).not.toContain('items:fixture_alt_part');

    // Grounded self-helper path: converting fixture_alt_out into 1 fixture_alt_part lets 1 part + 1 alt
    // craft via alt, convert output into a 2nd part, and then execute the 2-part alternative.
    putRecipe(
      registry,
      plainRecipe('fixture_alt_convert', 'fixture_alt_part', {
        components: [[{ item: 'fixture_alt_out', count: 1 }]],
      }),
    );
    const convScope = new Set(['fixture_alt_recipe', 'fixture_alt_convert']);
    const bootstrapped = checkStartReachability(
      registry,
      minimalStart('alt_boot', 'site_alt', {
        recipes: [...convScope],
        kit: pileKit([
          { id: 'p', item: 'fixture_alt_part', count: 1 },
          { id: 'a', item: 'fixture_alt_alt', count: 1 },
        ]),
      }),
      { sites: new Set(['site_alt']), recipes: convScope },
    );
    expect(bootstrapped.unproven).toEqual([]);
    const bootLints = checkSourceSinkLints(registry, bootstrapped, { recipes: convScope }).map(({ path }) => path);
    expect(bootLints).not.toContain('items:fixture_alt_alt');
    expect(bootLints).not.toContain('items:fixture_alt_part');

    // Negative control: 1 part alone without alt cannot bootstrap fixture_alt_out.
    const noAlt = checkStartReachability(
      registry,
      minimalStart('alt_no_boot', 'site_alt', {
        recipes: [...convScope],
        kit: pileKit([{ id: 'p', item: 'fixture_alt_part', count: 1 }]),
      }),
      { sites: new Set(['site_alt']), recipes: convScope },
    );
    expect(noAlt.executableRecipes.has('fixture_alt_recipe')).toBe(false);
    expect(checkSourceSinkLints(registry, noAlt, { recipes: convScope }).map(({ path }) => path)).toContain(
      'items:fixture_alt_part',
    );
  });

  it('matches runtime consumableCovers at exact charge boundaries for rechargeable and primary cells', () => {
    const registry = fresh();
    putItem(
      registry,
      materialItem('fixture_bc_rech', {
        consumable: {
          capacity: 1,
          rechargeable: { microjoulesPerCharge: 600 },
        },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_bc_prim', {
        consumable: { capacity: 1 },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_bc_tool_rech', {
        category: 'tool',
        tool: { qualities: { fixturebcr: 1 } },
        consumableSlot: {
          accepts: ['fixture_bc_rech'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(3),
        },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_bc_tool_prim', {
        category: 'tool',
        tool: { qualities: { fixturebcp: 1 } },
        consumableSlot: {
          accepts: ['fixture_bc_prim'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(3),
        },
      }),
    );
    putItem(registry, materialItem('fixture_bc_mid_r'));
    putItem(registry, materialItem('fixture_bc_out_r'));
    putItem(registry, materialItem('fixture_bc_mid_p'));
    putItem(registry, materialItem('fixture_bc_out_p'));

    putRecipe(
      registry,
      plainRecipe('fixture_bc_step1_r', 'fixture_bc_mid_r', {
        timeGameMinutes: gameMinutes(1),
        qualities: { fixturebcr: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_bc_step2_r', 'fixture_bc_out_r', {
        timeGameMinutes: gameMinutes(19),
        qualities: { fixturebcr: 1 },
        components: [[{ item: 'fixture_bc_mid_r', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_bc_step2_r_ok', 'fixture_bc_out_r', {
        timeGameMinutes: gameMinutes(18),
        qualities: { fixturebcr: 1 },
        components: [[{ item: 'fixture_bc_mid_r', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_bc_step1_p', 'fixture_bc_mid_p', {
        timeGameMinutes: gameMinutes(1),
        qualities: { fixturebcp: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_bc_step2_p', 'fixture_bc_out_p', {
        timeGameMinutes: gameMinutes(19),
        qualities: { fixturebcp: 1 },
        components: [[{ item: 'fixture_bc_mid_p', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_bc_step2_p_ok', 'fixture_bc_out_p', {
        timeGameMinutes: gameMinutes(18),
        qualities: { fixturebcp: 1 },
        components: [[{ item: 'fixture_bc_mid_p', count: 1 }]],
      }),
    );

    // Confirm runtime consumableCovers rejects 19m after 1m on both cells (0.95 < 0.9500000000000001) and accepts 18m.
    for (const [toolType, cellType, batteryMicrojoules] of [
      ['fixture_bc_tool_rech', 'fixture_bc_rech', 600],
      ['fixture_bc_tool_prim', 'fixture_bc_prim', undefined],
    ] as const) {
      const cell: Item = {
        uid: 1,
        type: cellType,
        count: 1,
        condition: 1,
        ...(batteryMicrojoules === undefined ? { charges: 1 } : { batteryMicrojoules }),
      };
      const device: Item = { uid: 2, type: toolType, count: 1, condition: 1, slots: { [CONSUMABLE_SLOT]: cell } };
      const step1Drain = drainOver(registry, device, gameMinutes(1));
      expect(consumableCovers(registry, device, step1Drain)).toBe(true);
      drawConsumable(registry, cell, step1Drain);
      expect(consumableCovers(registry, device, drainOver(registry, device, gameMinutes(19)))).toBe(false);
      expect(consumableCovers(registry, device, drainOver(registry, device, gameMinutes(18)))).toBe(true);
    }

    registry.templates.set('fixture_bc_tpl', {
      id: 'fixture_bc_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box' } },
    });
    putValidLayout(registry, simpleLayout('site_bc', 'fixture_bc_tpl'));

    const rechScope = new Set(['fixture_bc_step1_r', 'fixture_bc_step2_r', 'fixture_bc_step2_r_ok']);
    const rechRes = checkStartReachability(
      registry,
      minimalStart('bc_rech', 'site_bc', {
        recipes: [...rechScope],
        kit: pileKit([
          { id: 't', item: 'fixture_bc_tool_rech', count: 1 },
          { id: 'c', item: 'fixture_bc_rech', count: 1, fill: 1 },
        ]),
      }),
      { sites: new Set(['site_bc']), recipes: rechScope },
    );
    expect(rechRes.unproven).toEqual([]);
    expect(rechRes.executableRecipes.has('fixture_bc_step1_r')).toBe(true);
    expect(rechRes.executableRecipes.has('fixture_bc_step2_r')).toBe(false);
    expect(rechRes.executableRecipes.has('fixture_bc_step2_r_ok')).toBe(true);

    const primScope = new Set(['fixture_bc_step1_p', 'fixture_bc_step2_p', 'fixture_bc_step2_p_ok']);
    const primRes = checkStartReachability(
      registry,
      minimalStart('bc_prim', 'site_bc', {
        recipes: [...primScope],
        kit: pileKit([
          { id: 't', item: 'fixture_bc_tool_prim', count: 1 },
          { id: 'c', item: 'fixture_bc_prim', count: 1, fill: 1 },
        ]),
      }),
      { sites: new Set(['site_bc']), recipes: primScope },
    );
    expect(primRes.unproven).toEqual([]);
    expect(primRes.executableRecipes.has('fixture_bc_step1_p')).toBe(true);
    expect(primRes.executableRecipes.has('fixture_bc_step2_p')).toBe(false);
    expect(primRes.executableRecipes.has('fixture_bc_step2_p_ok')).toBe(true);
  });

  it('excludes zero-condition tools from craft, disassembly, housing, and vehicle service unless repairable', () => {
    const registry = fresh();
    const { car, wheelItem, bareFit, vehBase } = fixtureLightVehicleKit(registry);
    putVehicleMount(registry, { id: 'fixture_bt0_mount', name: 'fixture_bt0_mount', capability: 'light' });
    putItem(registry, materialItem('fixture_bt0_tool', { category: 'tool', tool: { qualities: { fixturebt0q: 1 } } }));
    putItem(registry, materialItem('fixture_bt0_out'));
    putItem(registry, materialItem('fixture_bt0_salv_out'));
    putItem(
      registry,
      materialItem('fixture_bt0_donor', {
        disassembly: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: { fixturebt0q: 1 },
          yields: [{ item: 'fixture_bt0_salv_out', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
        },
      }),
    );
    putItem(registry, materialItem('fixture_bt0_hpart'));
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_bt0_vframe',
      vehicle: { ...vehBase, mount: undefined, capabilities: ['light'], group: undefined },
    });
    putItem(registry, {
      ...wheelItem,
      id: 'fixture_bt0_vpart',
      vehicle: { ...vehBase, mount: 'fixture_bt0_mount', capabilities: ['light'], group: undefined },
    });
    putItem(registry, materialItem('fixture_bt0_rep_mat'));
    for (const id of [
      'fixture_bt0_tool',
      'fixture_bt0_out',
      'fixture_bt0_salv_out',
      'fixture_bt0_donor',
      'fixture_bt0_hpart',
      'fixture_bt0_vpart',
      'fixture_bt0_rep_mat',
    ]) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    registry.partBlueprints.set('fixture_bt0_hbp', {
      id: 'fixture_bt0_hbp',
      slots: [
        {
          id: 's0',
          name: 'Slot 0',
          accepts: ['fixture_bt0_hpart'],
          service: { timeGameMinutes: gameMinutes(1), qualities: { fixturebt0q: 1 }, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_bt0_housing',
      takeApart: { parts: 'fixture_bt0_hbp' },
    });
    putVehicleBlueprint(registry, {
      ...car,
      id: 'fixture_bt0_vbp',
      fittings: [
        { ...bareFit, id: 'frame', part: 'fixture_bt0_vframe', supportedBy: [] },
        {
          ...bareFit,
          id: 'vac_slot',
          part: 'fixture_bt0_vpart',
          supportedBy: [],
          service: { mount: 'fixture_bt0_mount', timeGameMinutes: gameMinutes(1), qualities: { fixturebt0q: 1 } },
        },
      ],
    });
    expect(vehicleContentIssues(registry)).toEqual([]);
    putRecipe(
      registry,
      plainRecipe('fixture_bt0_craft', 'fixture_bt0_out', {
        qualities: { fixturebt0q: 1 },
      }),
    );
    const topBand = [...registry.inventory.values()]
      .find((i) => i.capability === 'player')!
      .conditionBands.at(-1)!.word;
    putRecipe(
      registry,
      plainRecipe('fixture_bt0_repair', 'fixture_bt0_tool', {
        kind: 'repair',
        repair: { amount: 0.5, perSkill: 0, skill: 'crafting', ceiling: topBand },
        components: [[{ item: 'fixture_bt0_rep_mat', count: 1 }]],
      }),
    );
    registry.templates.set('fixture_bt0_tpl', {
      id: 'fixture_bt0_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['H']],
      palette: { H: { furniture: 'fixture_bt0_housing' } },
    });
    putValidLayout(
      registry,
      simpleLayout('site_bt0', 'fixture_bt0_tpl', {
        bounds: { x0: 0, z0: 0, x1: 24, z1: 24 },
        vehicles: [
          {
            blueprint: 'fixture_bt0_vbp',
            placementKey: 'vbt0',
            position: [12, 0.5, 12],
            facing: 'n',
            removed: ['vac_slot'],
          },
        ],
      }),
    );

    const runCase = (tag: string, condition: number, withRepairRecipe: boolean, withRepairMat: boolean) => {
      const scope = new Set(withRepairRecipe ? ['fixture_bt0_craft', 'fixture_bt0_repair'] : ['fixture_bt0_craft']);
      const reach = checkStartReachability(
        registry,
        minimalStart(`bt0_${tag}`, 'site_bt0', {
          recipes: [...scope],
          kit: pileKit([
            { id: 't', item: 'fixture_bt0_tool', count: 1, condition },
            { id: 'd', item: 'fixture_bt0_donor', count: 1 },
            { id: 'h', item: 'fixture_bt0_hpart', count: 1 },
            { id: 'v', item: 'fixture_bt0_vpart', count: 1 },
            ...(withRepairMat ? [{ id: 'm', item: 'fixture_bt0_rep_mat', count: 1 }] : []),
          ]),
        }),
        { sites: new Set(['site_bt0']), recipes: scope },
      );
      expect(reach.unproven).toEqual([]);
      const orphans = checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
      return { reach, orphans };
    };

    // Zero-condition tool with no repair path fails all 4 consumers.
    const broken = runCase('broken', 0, false, false);
    expect(broken.reach.executableRecipes.has('fixture_bt0_craft')).toBe(false);
    expect(broken.reach.toolReachable.has('fixture_bt0_salv_out')).toBe(false);
    expect(broken.orphans).toContain('items:fixture_bt0_donor');
    expect(broken.orphans).toContain('items:fixture_bt0_hpart');
    expect(broken.orphans).toContain('items:fixture_bt0_vpart');

    // Zero-condition tool with unexecutable repair recipe (missing repair material) still fails all 4.
    const unrep = runCase('unrep', 0, true, false);
    expect(unrep.reach.executableRecipes.has('fixture_bt0_craft')).toBe(false);
    expect(unrep.reach.toolReachable.has('fixture_bt0_salv_out')).toBe(false);
    expect(unrep.orphans).toContain('items:fixture_bt0_donor');
    expect(unrep.orphans).toContain('items:fixture_bt0_hpart');
    expect(unrep.orphans).toContain('items:fixture_bt0_vpart');

    // Positive control 1: working tool (condition 0.5) passes all 4.
    const working = runCase('working', 0.5, false, false);
    expect(working.reach.executableRecipes.has('fixture_bt0_craft')).toBe(true);
    expect(working.reach.toolReachable.has('fixture_bt0_salv_out')).toBe(true);
    expect(working.orphans).not.toContain('items:fixture_bt0_donor');
    expect(working.orphans).not.toContain('items:fixture_bt0_hpart');
    expect(working.orphans).not.toContain('items:fixture_bt0_vpart');

    // Positive control 2: zero-condition tool with executable repair path passes all 4.
    const repaired = runCase('repaired', 0, true, true);
    expect(repaired.reach.executableRecipes.has('fixture_bt0_craft')).toBe(true);
    expect(repaired.reach.toolReachable.has('fixture_bt0_salv_out')).toBe(true);
    expect(repaired.orphans).not.toContain('items:fixture_bt0_donor');
    expect(repaired.orphans).not.toContain('items:fixture_bt0_hpart');
    expect(repaired.orphans).not.toContain('items:fixture_bt0_vpart');
  });

  it('retains distinct cell charges and item conditions across uncapped placement alternatives without rounding collisions', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    const baseComposed = [...baseline.scenarios.values()].find(
      (candidate): candidate is ComposedSiteDef => candidate.kind === 'composedSite',
    )!;

    // (a) Primary cell charges immediately below and above required drain.
    putItem(registry, materialItem('fixture_sig_cell', { consumable: { capacity: 1 } }));
    putItem(
      registry,
      materialItem('fixture_sig_tool', {
        category: 'tool',
        tool: { qualities: { fixturesigq: 1 } },
        consumableSlot: {
          accepts: ['fixture_sig_cell'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(60),
        },
      }),
    );
    putItem(registry, materialItem('fixture_sig_out'));
    putItem(registry, materialItem('fixture_sig_train_out'));
    putRecipe(
      registry,
      plainRecipe('fixture_sig_need_mid', 'fixture_sig_out', {
        timeGameMinutes: gameMinutes(0.500_000_2),
        qualities: { fixturesigq: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_sig_need_hi', 'fixture_sig_out', {
        timeGameMinutes: gameMinutes(0.500_000_4),
        qualities: { fixturesigq: 1 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_sig_train', 'fixture_sig_train_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_sig_need_mid_sk1', 'fixture_sig_out', {
        timeGameMinutes: gameMinutes(0.500_000_2),
        skills: { crafting: 1 },
        qualities: { fixturesigq: 1 },
      }),
    );
    registry.templates.set('fixture_sig_tpl_low', {
      id: 'fixture_sig_tpl_low',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: {
        B: { furniture: 'fixture_box', items: [{ item: 'fixture_sig_cell', count: 1, charge: 0.500_000_1 }] },
      },
    });
    registry.templates.set('fixture_sig_tpl_high', {
      id: 'fixture_sig_tpl_high',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: {
        B: { furniture: 'fixture_box', items: [{ item: 'fixture_sig_cell', count: 1, charge: 0.500_000_3 }] },
      },
    });
    registry.mapPools.set('fixture_sig_cell_pool', {
      id: 'fixture_sig_cell_pool',
      choices: [
        { ref: { kind: 'template', id: 'fixture_sig_tpl_low' }, weight: 1 },
        { ref: { kind: 'template', id: 'fixture_sig_tpl_high' }, weight: 1 },
      ],
    });
    registry.scenarios.set('site_sig_cell', {
      ...structuredClone(baseComposed),
      id: 'site_sig_cell',
      asks: [{ kind: 'place', id: 'fixture_sig_yard', pool: 'fixture_sig_cell_pool', supplies: [] }],
      eventRules: [],
      waves: undefined,
    });
    const cellScope = new Set([
      'fixture_sig_need_mid',
      'fixture_sig_need_hi',
      'fixture_sig_train',
      'fixture_sig_need_mid_sk1',
    ]);
    const cellRes = checkStartReachability(
      registry,
      minimalStart('sig_cell', 'site_sig_cell', {
        recipes: [...cellScope],
        kit: pileKit([{ id: 't', item: 'fixture_sig_tool', count: 1 }]),
      }),
      { sites: new Set(['site_sig_cell']), recipes: cellScope },
    );
    expect(cellRes.unproven).toEqual([]);
    expect(cellRes.executableRecipes.has('fixture_sig_need_mid')).toBe(true);
    expect(cellRes.executableRecipes.has('fixture_sig_need_mid_sk1')).toBe(true);
    expect(cellRes.executableRecipes.has('fixture_sig_need_hi')).toBe(false);

    // (b) Non-cell damaged condition immediately below and above a housing minimum (0.79999 vs 0.80001 for 0.8).
    putItem(registry, materialItem('fixture_sig_part'));
    putPowerDevice(registry, { id: 'fixture_sig_gdev', kind: 'inexhaustible', priority: 0, outputWatts: 200 });
    putPowerDevice(registry, { id: 'fixture_sig_mdev', kind: 'consumer', priority: 1, demandWatts: 100 });
    registry.partBlueprints.set('fixture_sig_gbp', {
      id: 'fixture_sig_gbp',
      slots: [
        {
          id: 'core',
          name: 'Core',
          accepts: ['fixture_sig_part'],
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sig_gen',
      takeApart: { parts: 'fixture_sig_gbp' },
      power: {
        device: 'fixture_sig_gdev',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'core', parts: ['fixture_sig_part'], minimum: 0.8, critical: true }],
      },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_sig_mill',
      workstation: { id: 'fixture_sig_ws', qualities: {}, workFactorBonus: 0 },
      power: { device: 'fixture_sig_mdev', fuelLitres: 0, enabled: false },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_sig_ws_job', 'fixture_sig_out', {
        workstation: 'fixture_sig_ws',
      }),
    );
    registry.templates.set('fixture_sig_cond_low', {
      id: 'fixture_sig_cond_low',
      lootContext: fixtureLootContext(),
      size: [3, 1, 1],
      layers: [['BGM']],
      palette: {
        B: { furniture: 'fixture_box', items: [{ item: 'fixture_sig_part', count: 1, condition: 0.799_99 }] },
        G: { furniture: 'fixture_sig_gen' },
        M: { furniture: 'fixture_sig_mill' },
      },
    });
    registry.templates.set('fixture_sig_cond_high', {
      id: 'fixture_sig_cond_high',
      lootContext: fixtureLootContext(),
      size: [3, 1, 1],
      layers: [['BGM']],
      palette: {
        B: { furniture: 'fixture_box', items: [{ item: 'fixture_sig_part', count: 1, condition: 0.800_01 }] },
        G: { furniture: 'fixture_sig_gen' },
        M: { furniture: 'fixture_sig_mill' },
      },
    });
    registry.mapPools.set('fixture_sig_cond_pool', {
      id: 'fixture_sig_cond_pool',
      choices: [
        { ref: { kind: 'template', id: 'fixture_sig_cond_low' }, weight: 1 },
        { ref: { kind: 'template', id: 'fixture_sig_cond_high' }, weight: 1 },
      ],
    });
    registry.scenarios.set('site_sig_cond', {
      ...structuredClone(baseComposed),
      id: 'site_sig_cond',
      asks: [{ kind: 'place', id: 'fixture_sig_cond_yard', pool: 'fixture_sig_cond_pool', supplies: [] }],
      eventRules: [],
      waves: undefined,
    });
    const condScope = new Set(['fixture_sig_ws_job']);
    const condRes = checkStartReachability(
      registry,
      minimalStart('sig_cond', 'site_sig_cond', { recipes: [...condScope] }),
      { sites: new Set(['site_sig_cond']), recipes: condScope },
    );
    expect(condRes.unproven).toEqual([]);
    expect(condRes.executableRecipes.has('fixture_sig_ws_job')).toBe(true);
  });

  it('requires joint branch witnesses for item recovery, pourable vessels, and cutting tools', () => {
    const registry = fresh();
    const baseComposed = [...baseline.scenarios.values()].find(
      (candidate): candidate is ComposedSiteDef => candidate.kind === 'composedSite',
    )!;

    // (a) Two-quality item disassembly with direct tool 1 and mutually exclusive donor vs tool 2.
    putItem(registry, materialItem('fixture_jw_out'));
    putItem(
      registry,
      materialItem('fixture_jw_donor', {
        disassembly: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: { fixturejwq1: 1, fixturejwq2: 1 },
          yields: [{ item: 'fixture_jw_out', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
        },
      }),
    );
    putItem(registry, materialItem('fixture_jw_t1', { category: 'tool', tool: { qualities: { fixturejwq1: 1 } } }));
    putItem(registry, materialItem('fixture_jw_t2', { category: 'tool', tool: { qualities: { fixturejwq2: 1 } } }));
    for (const id of ['fixture_jw_out', 'fixture_jw_donor', 'fixture_jw_t1', 'fixture_jw_t2']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    putLoot(registry, {
      id: 'fixture_jw_rec_one',
      rolls: [1, 1],
      entries: [
        { id: 'd', item: 'fixture_jw_donor', weight: 1 },
        { id: 't2', item: 'fixture_jw_t2', weight: 1 },
      ],
    });
    putLoot(registry, {
      id: 'fixture_jw_rec_two',
      rolls: [2, 2],
      entries: [
        { id: 'd', item: 'fixture_jw_donor', weight: 1 },
        { id: 't2', item: 'fixture_jw_t2', weight: 1 },
      ],
    });
    const runRecoveryCase = (tag: string, lootId: string) => {
      const tplId = `fixture_jw_rec_tpl_${tag}`;
      const siteId = `site_jw_rec_${tag}`;
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [1, 1, 1],
        layers: [['B']],
        palette: { B: { furniture: 'fixture_box', loot: lootId } },
      });
      putValidLayout(registry, simpleLayout(siteId, tplId));
      const scope = new Set<string>();
      const reach = checkStartReachability(
        registry,
        minimalStart(`jw_rec_${tag}`, siteId, {
          recipes: [],
          kit: pileKit([{ id: 't1', item: 'fixture_jw_t1', count: 1 }]),
        }),
        { sites: new Set([siteId]), recipes: scope },
      );
      expect(reach.unproven).toEqual([]);
      return { reach, lints: checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path) };
    };
    const recExcl = runRecoveryCase('excl', 'fixture_jw_rec_one');
    expect(recExcl.reach.toolReachable.has('fixture_jw_out')).toBe(false);
    expect(recExcl.lints).not.toContain('items:fixture_jw_out');
    expect(recExcl.lints).toContain('items:fixture_jw_donor');
    expect(recExcl.lints).toContain('items:fixture_jw_t1');
    const recCo = runRecoveryCase('co', 'fixture_jw_rec_two');
    expect(recCo.reach.toolReachable.has('fixture_jw_out')).toBe(true);
    expect(recCo.lints).not.toContain('items:fixture_jw_donor');
    expect(recCo.lints).not.toContain('items:fixture_jw_t1');

    // (b) Empty gasoline vessel and sole gasoline source in opposing branches with a directly placed dry generator.
    putPowerDevice(registry, {
      id: 'fixture_jw_gdev',
      kind: 'generator',
      priority: 0,
      outputWatts: 500,
      burnLitresPerGameHour: 1,
      tank: { liquid: 'gasoline', capacityLitres: 5 },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_jw_gen',
      power: { device: 'fixture_jw_gdev', fuelLitres: 0, enabled: true },
    });
    putItem(
      registry,
      materialItem('fixture_jw_empty_can', {
        vessel: {
          capacityMicrolitres: 500_000,
          accepts: ['gasoline'],
          initialContents: { kind: 'empty' },
          pour: { incrementMicrolitres: 50_000, microlitresPerSimSecond: 50_000 },
        },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_jw_full_can', {
        vessel: {
          capacityMicrolitres: 500_000,
          accepts: ['gasoline'],
          initialContents: { kind: 'filled', liquid: 'gasoline', volumeMicrolitres: 500_000 },
          pour: { incrementMicrolitres: 50_000, microlitresPerSimSecond: 50_000 },
        },
      }),
    );
    for (const id of ['fixture_jw_empty_can', 'fixture_jw_full_can']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    putLoot(registry, {
      id: 'fixture_jw_liq_one',
      rolls: [1, 1],
      entries: [
        { id: 'e', item: 'fixture_jw_empty_can', weight: 1 },
        { id: 'f', item: 'fixture_jw_full_can', weight: 1 },
      ],
    });
    putLoot(registry, {
      id: 'fixture_jw_liq_two',
      rolls: [2, 2],
      entries: [
        { id: 'e', item: 'fixture_jw_empty_can', weight: 1 },
        { id: 'f', item: 'fixture_jw_full_can', weight: 1 },
      ],
    });
    const runVesselCase = (tag: string, lootId: string) => {
      const tplId = `fixture_jw_liq_tpl_${tag}`;
      const siteId = `site_jw_liq_${tag}`;
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [2, 1, 1],
        layers: [['BG']],
        palette: { B: { furniture: 'fixture_box', loot: lootId }, G: { furniture: 'fixture_jw_gen' } },
      });
      putValidLayout(registry, simpleLayout(siteId, tplId));
      const scope = new Set<string>();
      const reach = checkStartReachability(registry, minimalStart(`jw_liq_${tag}`, siteId, { recipes: [] }), {
        sites: new Set([siteId]),
        recipes: scope,
      });
      expect(reach.unproven).toEqual([]);
      return checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
    };
    expect(runVesselCase('excl', 'fixture_jw_liq_one')).toContain('items:fixture_jw_empty_can');
    expect(runVesselCase('co', 'fixture_jw_liq_two')).not.toContain('items:fixture_jw_empty_can');

    // (c) Cutting tool whose fuel cell and sole cuttable block lie in opposing placement branches.
    const baseCut = registry.items.get('blowtorch')!.tool!.cut!;
    const baseMat = registry.blockMaterials.values().next().value!;
    const resist: Record<string, number> = {
      ...Object.fromEntries(Object.keys(baseMat.resistance).map((k) => [k, 100_000])),
      blunt: 100_000,
      slashing: 100_000,
      piercing: 100_000,
      [baseCut.damageKind]: 0,
    };
    registry.blockMaterials.set('fixture_jw_cut_mat', {
      ...structuredClone(baseMat),
      id: 'fixture_jw_cut_mat',
      breakable: true,
      durability: 100,
      minimumStrength: 10,
      resistance: resist,
      rubble: [],
    });
    const baseBlock = registry.blocks.find((b) => b.solid)!;
    registry.blocks.push({ ...structuredClone(baseBlock), id: 'fixture_jw_cut_blk', material: 'fixture_jw_cut_mat' });
    registry.blockIds.set('fixture_jw_cut_blk', registry.blocks.length - 1);
    putItem(registry, materialItem('fixture_jw_cut_cell', { consumable: { capacity: 100 } }));
    putItem(
      registry,
      materialItem('fixture_jw_cutter', {
        category: 'tool',
        tool: { qualities: {}, cut: { ...baseCut, strength: 100, strikeIntervalSimSeconds: simSeconds(1) } },
        consumableSlot: {
          accepts: ['fixture_jw_cut_cell'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(60),
        },
      }),
    );
    for (const id of ['fixture_jw_cut_cell', 'fixture_jw_cutter']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    registry.templates.set('fixture_jw_cut_tpl_cell', {
      id: 'fixture_jw_cut_tpl_cell',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box', items: [{ item: 'fixture_jw_cut_cell', count: 1 }] } },
    });
    registry.templates.set('fixture_jw_cut_tpl_blk', {
      id: 'fixture_jw_cut_tpl_blk',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['W']],
      palette: { W: 'fixture_jw_cut_blk' },
    });
    registry.templates.set('fixture_jw_cut_tpl_both', {
      id: 'fixture_jw_cut_tpl_both',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['BW']],
      palette: {
        B: { furniture: 'fixture_box', items: [{ item: 'fixture_jw_cut_cell', count: 1 }] },
        W: 'fixture_jw_cut_blk',
      },
    });
    registry.templates.set('fixture_jw_cut_tpl_empty', {
      id: 'fixture_jw_cut_tpl_empty',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['.']],
      palette: {},
    });
    registry.mapPools.set('fixture_jw_cut_excl_pool', {
      id: 'fixture_jw_cut_excl_pool',
      choices: [
        { ref: { kind: 'template', id: 'fixture_jw_cut_tpl_cell' }, weight: 1 },
        { ref: { kind: 'template', id: 'fixture_jw_cut_tpl_blk' }, weight: 1 },
      ],
    });
    registry.mapPools.set('fixture_jw_cut_co_pool', {
      id: 'fixture_jw_cut_co_pool',
      choices: [
        { ref: { kind: 'template', id: 'fixture_jw_cut_tpl_both' }, weight: 1 },
        { ref: { kind: 'template', id: 'fixture_jw_cut_tpl_empty' }, weight: 1 },
      ],
    });
    const runCutCase = (tag: string, pool: string) => {
      const siteId = `site_jw_cut_${tag}`;
      registry.scenarios.set(siteId, {
        ...structuredClone(baseComposed),
        id: siteId,
        asks: [{ kind: 'place', id: `fixture_jw_cut_yard_${tag}`, pool, supplies: [] }],
        eventRules: [],
        waves: undefined,
      });
      const scope = new Set<string>();
      const reach = checkStartReachability(
        registry,
        minimalStart(`jw_cut_${tag}`, siteId, {
          recipes: [],
          kit: pileKit([{ id: 'c', item: 'fixture_jw_cutter', count: 1 }]),
        }),
        { sites: new Set([siteId]), recipes: scope },
      );
      expect(reach.unproven).toEqual([]);
      return checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
    };
    expect(runCutCase('excl', 'fixture_jw_cut_excl_pool')).toContain('items:fixture_jw_cutter');
    expect(runCutCase('co', 'fixture_jw_cut_co_pool')).not.toContain('items:fixture_jw_cutter');
  });

  it('credits non-direct tools for variant-only actor dismemberment and boarding take-apart only when co-available', () => {
    const registry = fresh();
    const baseComposed = [...baseline.scenarios.values()].find(
      (candidate): candidate is ComposedSiteDef => candidate.kind === 'composedSite',
    )!;
    registry.templates.set('fixture_va_empty', {
      id: 'fixture_va_empty',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['.']],
      palette: {},
    });

    // (a) Variant-only actor dismemberment + non-direct tool in same vs opposing placement variant.
    const baseActor = [...baseline.actors.values()].find((a) => a.downed?.dismember !== undefined)!;
    registry.actors.set('fixture_va_actor', {
      ...structuredClone(baseActor),
      id: 'fixture_va_actor',
      downed: {
        ...structuredClone(baseActor.downed!),
        dismember: { ...structuredClone(baseActor.downed!.dismember!), quality: 'fixturevaactq', level: 1 },
      },
    });
    putItem(
      registry,
      materialItem('fixture_va_act_tool', { category: 'tool', tool: { qualities: { fixturevaactq: 1 } } }),
    );
    registry.itemEconomy.set('fixture_va_act_tool', {
      id: 'fixture_va_act_tool',
      notLoot: false,
      ...fixtureEconomy(),
    });
    registry.templates.set('fixture_va_act_both', {
      id: 'fixture_va_act_both',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['AB']],
      palette: {
        A: { spawn: 'fixture_va_actor' },
        B: { furniture: 'fixture_box', items: [{ item: 'fixture_va_act_tool', count: 1 }] },
      },
    });
    registry.templates.set('fixture_va_act_only', {
      id: 'fixture_va_act_only',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['A']],
      palette: { A: { spawn: 'fixture_va_actor' } },
    });
    registry.templates.set('fixture_va_act_tool_only', {
      id: 'fixture_va_act_tool_only',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box', items: [{ item: 'fixture_va_act_tool', count: 1 }] } },
    });
    registry.mapPools.set('fixture_va_act_co', {
      id: 'fixture_va_act_co',
      choices: [
        { ref: { kind: 'template', id: 'fixture_va_act_both' }, weight: 1 },
        { ref: { kind: 'template', id: 'fixture_va_empty' }, weight: 1 },
      ],
    });
    registry.mapPools.set('fixture_va_act_excl', {
      id: 'fixture_va_act_excl',
      choices: [
        { ref: { kind: 'template', id: 'fixture_va_act_only' }, weight: 1 },
        { ref: { kind: 'template', id: 'fixture_va_act_tool_only' }, weight: 1 },
      ],
    });
    const runPoolLints = (tag: string, pool: string) => {
      const siteId = `site_va_${tag}`;
      registry.scenarios.set(siteId, {
        ...structuredClone(baseComposed),
        id: siteId,
        asks: [{ kind: 'place', id: `fixture_va_yard_${tag}`, pool, supplies: [] }],
        eventRules: [],
        waves: undefined,
      });
      const scope = new Set<string>();
      const reach = checkStartReachability(registry, minimalStart(`va_${tag}`, siteId, { recipes: [] }), {
        sites: new Set([siteId]),
        recipes: scope,
      });
      expect(reach.unproven).toEqual([]);
      return checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
    };
    expect(runPoolLints('act_co', 'fixture_va_act_co')).not.toContain('items:fixture_va_act_tool');
    expect(runPoolLints('act_excl', 'fixture_va_act_excl')).toContain('items:fixture_va_act_tool');

    // (b) Variant-only boarding take-apart + non-direct tool in same vs opposing placement variant.
    const baseBoarding = [...baseline.boardings.values()][0]!;
    const baseDoor = [...baseline.furniture.values()].find((f) => f.door !== undefined)!;
    putItem(registry, materialItem('fixture_va_brd_out'));
    putItem(
      registry,
      materialItem('fixture_va_brd_tool', { category: 'tool', tool: { qualities: { fixturevabrdq: 1 } } }),
    );
    for (const id of ['fixture_va_brd_out', 'fixture_va_brd_tool']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    registry.boardings.set('fixture_va_boarding', {
      ...structuredClone(baseBoarding),
      id: 'fixture_va_boarding',
      takeApart: {
        timeGameMinutes: gameMinutes(1),
        skill: 'crafting',
        qualities: { fixturevabrdq: 1 },
        yields: [{ item: 'fixture_va_brd_out', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
      },
    });
    putFurniture(registry, {
      ...structuredClone(baseDoor),
      id: 'fixture_va_door',
      size: [1, 1, 1],
      shape: [{ position: [0, 0, 0], size: [1, 1, 1] }],
      takeApart: undefined,
      ruin: undefined,
    });
    registry.templates.set('fixture_va_brd_both', {
      id: 'fixture_va_brd_both',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['DB']],
      palette: {
        D: { furniture: 'fixture_va_door', boarding: { type: 'fixture_va_boarding', side: 'front' } },
        B: { furniture: 'fixture_box', items: [{ item: 'fixture_va_brd_tool', count: 1 }] },
      },
    });
    registry.templates.set('fixture_va_brd_only', {
      id: 'fixture_va_brd_only',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['D']],
      palette: { D: { furniture: 'fixture_va_door', boarding: { type: 'fixture_va_boarding', side: 'front' } } },
    });
    registry.templates.set('fixture_va_brd_tool_only', {
      id: 'fixture_va_brd_tool_only',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_box', items: [{ item: 'fixture_va_brd_tool', count: 1 }] } },
    });
    registry.mapPools.set('fixture_va_brd_co', {
      id: 'fixture_va_brd_co',
      choices: [
        { ref: { kind: 'template', id: 'fixture_va_brd_both' }, weight: 1 },
        { ref: { kind: 'template', id: 'fixture_va_empty' }, weight: 1 },
      ],
    });
    registry.mapPools.set('fixture_va_brd_excl', {
      id: 'fixture_va_brd_excl',
      choices: [
        { ref: { kind: 'template', id: 'fixture_va_brd_only' }, weight: 1 },
        { ref: { kind: 'template', id: 'fixture_va_brd_tool_only' }, weight: 1 },
      ],
    });
    expect(runPoolLints('brd_co', 'fixture_va_brd_co')).not.toContain('items:fixture_va_brd_tool');
    expect(runPoolLints('brd_excl', 'fixture_va_brd_excl')).toContain('items:fixture_va_brd_tool');
  });

  it('does not credit a handheld tool for a quality supplied by every reachable mandatory workstation provider', () => {
    const registry = fresh();
    const baseComposed = [...baseline.scenarios.values()].find(
      (candidate): candidate is ComposedSiteDef => candidate.kind === 'composedSite',
    )!;
    putItem(registry, materialItem('fixture_wsq_tool', { category: 'tool', tool: { qualities: { fixturewsq: 1 } } }));
    putItem(registry, materialItem('fixture_wsq_out'));
    for (const id of ['fixture_wsq_tool', 'fixture_wsq_out']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_wsq_bench_full',
      workstation: { id: 'fixture_wsq_station', qualities: { fixturewsq: 1 }, workFactorBonus: 0.25 },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_wsq_bench_bare',
      workstation: { id: 'fixture_wsq_station', qualities: {}, workFactorBonus: 0 },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_wsq_job', 'fixture_wsq_out', {
        workstation: 'fixture_wsq_station',
        qualities: { fixturewsq: 1 },
      }),
    );
    registry.templates.set('fixture_wsq_tpl_full', {
      id: 'fixture_wsq_tpl_full',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['F']],
      palette: { F: { furniture: 'fixture_wsq_bench_full' } },
    });
    registry.templates.set('fixture_wsq_tpl_both', {
      id: 'fixture_wsq_tpl_both',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['FB']],
      palette: {
        F: { furniture: 'fixture_wsq_bench_full' },
        B: { furniture: 'fixture_wsq_bench_bare' },
      },
    });
    putValidLayout(registry, simpleLayout('site_wsq_full', 'fixture_wsq_tpl_full'));
    putValidLayout(registry, simpleLayout('site_wsq_both', 'fixture_wsq_tpl_both'));
    const scope = new Set(['fixture_wsq_job']);

    // Sole reachable workstation provider already supplies fixturewsq:1 -> direct handheld tool cannot participate.
    const fullOnly = checkStartReachability(
      registry,
      minimalStart('wsq_full', 'site_wsq_full', {
        recipes: [...scope],
        kit: pileKit([{ id: 't', item: 'fixture_wsq_tool', count: 1 }]),
      }),
      { sites: new Set(['site_wsq_full']), recipes: scope },
    );
    expect(fullOnly.unproven).toEqual([]);
    expect(fullOnly.executableRecipes.has('fixture_wsq_job')).toBe(true);
    expect(checkSourceSinkLints(registry, fullOnly, { recipes: scope }).map(({ path }) => path)).toContain(
      'items:fixture_wsq_tool',
    );

    // Adding a co-available workstation provider that omits fixturewsq lets the handheld tool participate.
    const withBare = checkStartReachability(
      registry,
      minimalStart('wsq_both', 'site_wsq_both', {
        recipes: [...scope],
        kit: pileKit([{ id: 't', item: 'fixture_wsq_tool', count: 1 }]),
      }),
      { sites: new Set(['site_wsq_both']), recipes: scope },
    );
    expect(withBare.unproven).toEqual([]);
    expect(checkSourceSinkLints(registry, withBare, { recipes: scope }).map(({ path }) => path)).not.toContain(
      'items:fixture_wsq_tool',
    );

    // Opposing branches: full workstation is direct, while bare workstation and handheld tool are mutually exclusive.
    registry.templates.set('fixture_wsq_tpl_bare_branch', {
      id: 'fixture_wsq_tpl_bare_branch',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['FB']],
      palette: {
        F: { furniture: 'fixture_wsq_bench_full' },
        B: { furniture: 'fixture_wsq_bench_bare' },
      },
    });
    registry.templates.set('fixture_wsq_tpl_tool_branch', {
      id: 'fixture_wsq_tpl_tool_branch',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['FT']],
      palette: {
        F: { furniture: 'fixture_wsq_bench_full' },
        T: { furniture: 'fixture_box', items: [{ item: 'fixture_wsq_tool', count: 1 }] },
      },
    });
    registry.mapPools.set('fixture_wsq_excl_pool', {
      id: 'fixture_wsq_excl_pool',
      choices: [
        { ref: { kind: 'template', id: 'fixture_wsq_tpl_bare_branch' }, weight: 1 },
        { ref: { kind: 'template', id: 'fixture_wsq_tpl_tool_branch' }, weight: 1 },
      ],
    });
    registry.scenarios.set('site_wsq_excl', {
      ...structuredClone(baseComposed),
      id: 'site_wsq_excl',
      asks: [{ kind: 'place', id: 'fixture_wsq_yard', pool: 'fixture_wsq_excl_pool', supplies: [] }],
      eventRules: [],
      waves: undefined,
    });
    const exclRes = checkStartReachability(
      registry,
      minimalStart('wsq_excl', 'site_wsq_excl', { recipes: [...scope] }),
      { sites: new Set(['site_wsq_excl']), recipes: scope },
    );
    expect(exclRes.unproven).toEqual([]);
    expect(checkSourceSinkLints(registry, exclRes, { recipes: scope }).map(({ path }) => path)).toContain(
      'items:fixture_wsq_tool',
    );
  });

  it('requires pristine tools for replenishing recovery and preserves higher-energy equal-charge rechargeable cells', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 0.1, attributes: undefined });

    // (a) Broken tool must not unlock a replenishing donor's recovery into unlimited stock.
    putItem(registry, materialItem('fixture_r17_rep_out', { stack: 10 }));
    putItem(
      registry,
      materialItem('fixture_r17_rep_donor', {
        disassembly: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: { fixturer17repq: 1 },
          yields: [{ item: 'fixture_r17_rep_out', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
        },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_r17_rep_tool', { category: 'tool', tool: { qualities: { fixturer17repq: 1 } } }),
    );
    putItem(registry, materialItem('fixture_r17_rep_final'));
    for (const id of ['fixture_r17_rep_out', 'fixture_r17_rep_donor', 'fixture_r17_rep_tool']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    putRecipe(
      registry,
      plainRecipe('fixture_r17_rep_need2', 'fixture_r17_rep_final', {
        components: [[{ item: 'fixture_r17_rep_out', count: 2 }]],
      }),
    );
    putLoot(registry, {
      id: 'fixture_r17_rep_loot',
      rolls: [1, 1],
      entries: [{ id: 'd', item: 'fixture_r17_rep_donor', weight: 1 }],
    });
    const baseActor = [...baseline.actors.values()].find((a) => a.loot !== undefined)!;
    registry.actors.set('fixture_r17_rep_actor', {
      ...structuredClone(baseActor),
      id: 'fixture_r17_rep_actor',
      capability: undefined,
      loot: 'fixture_r17_rep_loot',
    });
    const baseComposed = [...baseline.scenarios.values()].find(
      (candidate): candidate is ComposedSiteDef => candidate.kind === 'composedSite',
    )!;
    registry.templates.set('fixture_r17_rep_tpl', {
      id: 'fixture_r17_rep_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: {
        B: {
          furniture: 'fixture_box',
          items: [
            { item: 'fixture_r17_rep_out', count: 1 },
            { item: 'fixture_r17_rep_tool', count: 1, condition: 0 },
          ],
        },
      },
    });
    registry.mapPools.set('fixture_r17_rep_pool', {
      id: 'fixture_r17_rep_pool',
      choices: [{ ref: { kind: 'template', id: 'fixture_r17_rep_tpl' }, weight: 1 }],
    });
    registry.scenarios.set('site_r17_rep', {
      ...structuredClone(baseComposed),
      id: 'site_r17_rep',
      asks: [{ kind: 'place', id: 'fixture_r17_rep_yard', pool: 'fixture_r17_rep_pool', supplies: [] }],
      eventRules: [],
      waves: {
        ...structuredClone(baseComposed.waves!),
        roster: [{ actor: 'fixture_r17_rep_actor', cost: 1, unlockGameHours: gameHours(0) }],
      },
    });
    const repScope = new Set(['fixture_r17_rep_need2']);
    const brokenRep = checkStartReachability(
      registry,
      minimalStart('r17_rep_broken', 'site_r17_rep', { recipes: [...repScope] }),
      { sites: new Set(['site_r17_rep']), recipes: repScope },
    );
    expect(brokenRep.unproven).toEqual([]);
    expect(brokenRep.toolReachable.has('fixture_r17_rep_donor')).toBe(true);
    expect(brokenRep.toolReachable.has('fixture_r17_rep_out')).toBe(true);
    expect(brokenRep.toolReachable.has('fixture_r17_rep_tool')).toBe(true);
    expect(brokenRep.executableRecipes.has('fixture_r17_rep_need2')).toBe(false);
    // Positive control: pristine tool unlocks replenishing disassembly to reach 2 outputs.
    (
      registry.templates.get('fixture_r17_rep_tpl')!.palette.B as {
        items: { condition?: number }[];
      }
    ).items[1]!.condition = 1;
    const pristineRep = checkStartReachability(
      registry,
      minimalStart('r17_rep_pristine', 'site_r17_rep', { recipes: [...repScope] }),
      { sites: new Set(['site_r17_rep']), recipes: repScope },
    );
    expect(pristineRep.unproven).toEqual([]);
    expect(pristineRep.executableRecipes.has('fixture_r17_rep_need2')).toBe(true);

    // (b) Equal-charge rechargeable cells: fixed charge 0.29 (raw 28 uJ) vs start fill 0.295 (quantized 29 uJ)
    // at 100 uJ/charge. Step 1 consumes 1 cell as material + draws 0.1 (10 uJ); step 2 draws 0.185 (19 uJ).
    putItem(
      registry,
      materialItem('fixture_r17_rcell', {
        consumable: { capacity: 1, rechargeable: { microjoulesPerCharge: 100 } },
      }),
    );
    registry.itemEconomy.set('fixture_r17_rcell', {
      id: 'fixture_r17_rcell',
      notLoot: false,
      ...fixtureEconomy(),
    });
    putItem(
      registry,
      materialItem('fixture_r17_rtool', {
        category: 'tool',
        tool: { qualities: { fixturer17rq: 1 } },
        consumableSlot: {
          accepts: ['fixture_r17_rcell'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(60),
        },
      }),
    );
    putItem(registry, materialItem('fixture_r17_mid'));
    putItem(registry, materialItem('fixture_r17_end'));
    putRecipe(
      registry,
      plainRecipe('fixture_r17_step1', 'fixture_r17_mid', {
        timeGameMinutes: gameMinutes(0.1),
        skills: { crafting: 0 },
        qualities: { fixturer17rq: 1 },
        components: [[{ item: 'fixture_r17_rcell', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_r17_step2', 'fixture_r17_end', {
        timeGameMinutes: gameMinutes(0.185),
        qualities: { fixturer17rq: 1 },
        components: [[{ item: 'fixture_r17_mid', count: 1 }]],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_r17_step2_sk1', 'fixture_r17_end', {
        // At crafting: 1, work factor 1.1 scales 0.2035m to 0.185m (19 uJ), matching step2 at level 0.
        timeGameMinutes: gameMinutes(0.2035),
        skills: { crafting: 1 },
        qualities: { fixturer17rq: 1 },
        components: [[{ item: 'fixture_r17_mid', count: 1 }]],
      }),
    );
    // Runtime parity check: raw 0.29 cell drops to 18 uJ (< 19 uJ), quantized 0.295 cell drops to 19 uJ (>= 19 uJ).
    const rtInv = new Inventory(registry);
    const rawTool = rtInv.create('fixture_r17_rtool');
    const rawCell = rtInv.create('fixture_r17_rcell');
    rawCell.charges = 0.29;
    rawTool.slots = { [CONSUMABLE_SLOT]: rawCell };
    drawConsumable(registry, rawCell, 0.1);
    expect(consumableCovers(registry, rawTool, 0.185)).toBe(false);
    const quantTool = rtInv.create('fixture_r17_rtool');
    const quantCell = rtInv.create('fixture_r17_rcell');
    setInitialFill(registry, quantCell, 0.295);
    quantTool.slots = { [CONSUMABLE_SLOT]: quantCell };
    drawConsumable(registry, quantCell, 0.1);
    expect(consumableCovers(registry, quantTool, 0.185)).toBe(true);

    registry.templates.set('fixture_r17_rcell_tpl', {
      id: 'fixture_r17_rcell_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: {
        B: { furniture: 'fixture_box', items: [{ item: 'fixture_r17_rcell', count: 1, charge: 0.29 }] },
      },
    });
    putValidLayout(registry, simpleLayout('site_r17_rcell', 'fixture_r17_rcell_tpl'));
    const rcellScope = new Set(['fixture_r17_step1', 'fixture_r17_step2', 'fixture_r17_step2_sk1']);
    const mixedCellRes = checkStartReachability(
      registry,
      minimalStart('r17_rcell_mixed', 'site_r17_rcell', {
        recipes: [...rcellScope],
        kit: pileKit([
          { id: 't', item: 'fixture_r17_rtool', count: 1 },
          { id: 'c', item: 'fixture_r17_rcell', count: 1, fill: 0.295 },
        ]),
      }),
      { sites: new Set(['site_r17_rcell']), recipes: rcellScope },
    );
    expect(mixedCellRes.unproven).toEqual([]);
    expect(mixedCellRes.executableRecipes.has('fixture_r17_step2')).toBe(true);
    expect(mixedCellRes.executableRecipes.has('fixture_r17_step2_sk1')).toBe(true);

    // Negative control: two raw 0.29 cells leave at most 18 uJ after step 1 -> step 2 fails in both paths.
    registry.templates.set('fixture_r17_rcell_raw2_tpl', {
      id: 'fixture_r17_rcell_raw2_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: {
        B: { furniture: 'fixture_box', items: [{ item: 'fixture_r17_rcell', count: 2, charge: 0.29 }] },
      },
    });
    putValidLayout(registry, simpleLayout('site_r17_rcell_raw2', 'fixture_r17_rcell_raw2_tpl'));
    const raw2Res = checkStartReachability(
      registry,
      minimalStart('r17_rcell_raw2', 'site_r17_rcell_raw2', {
        recipes: [...rcellScope],
        kit: pileKit([{ id: 't', item: 'fixture_r17_rtool', count: 1 }]),
      }),
      { sites: new Set(['site_r17_rcell_raw2']), recipes: rcellScope },
    );
    expect(raw2Res.unproven).toEqual([]);
    expect(raw2Res.executableRecipes.has('fixture_r17_step1')).toBe(true);
    expect(raw2Res.executableRecipes.has('fixture_r17_step2')).toBe(false);
    expect(raw2Res.executableRecipes.has('fixture_r17_step2_sk1')).toBe(false);
  });

  it('honors empty vessel overrides and refuses to spend one filled vessel as both item component and liquid', () => {
    const registry = fresh();
    setProgression(registry, { practicePerLevel: 5, attributes: undefined });
    putPowerDevice(registry, {
      id: 'fixture_r17_v_gdev',
      kind: 'generator',
      priority: 0,
      outputWatts: 500,
      burnLitresPerGameHour: 1,
      tank: { liquid: 'gasoline', capacityLitres: 5 },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r17_v_gen',
      power: { device: 'fixture_r17_v_gdev', fuelLitres: 0, enabled: true },
    });
    putItem(
      registry,
      materialItem('fixture_r17_pour_can', {
        vessel: {
          capacityMicrolitres: 500_000,
          accepts: ['gasoline'],
          initialContents: { kind: 'filled', liquid: 'gasoline', volumeMicrolitres: 500_000 },
          pour: { incrementMicrolitres: 50_000, microlitresPerSimSecond: 50_000 },
        },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_r17_sealed_can', {
        vessel: {
          capacityMicrolitres: 500_000,
          accepts: ['gasoline'],
          initialContents: { kind: 'filled', liquid: 'gasoline', volumeMicrolitres: 500_000 },
        },
      }),
    );
    for (const id of ['fixture_r17_pour_can', 'fixture_r17_sealed_can']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }

    // (a) Start fill: 0 override on a pre-filled vessel alongside a dry generator and no gasoline -> orphan.
    registry.templates.set('fixture_r17_v_gen_tpl', {
      id: 'fixture_r17_v_gen_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['G']],
      palette: { G: { furniture: 'fixture_r17_v_gen' } },
    });
    putValidLayout(registry, simpleLayout('site_r17_v_gen', 'fixture_r17_v_gen_tpl'));
    const emptyScope = new Set<string>();
    const startEmptyReach = checkStartReachability(
      registry,
      minimalStart('r17_v_start_empty', 'site_r17_v_gen', {
        recipes: [],
        kit: pileKit([{ id: 'c', item: 'fixture_r17_pour_can', count: 1, fill: 0 }]),
      }),
      { sites: new Set(['site_r17_v_gen']), recipes: emptyScope },
    );
    expect(checkSourceSinkLints(registry, startEmptyReach, { recipes: emptyScope }).map(({ path }) => path)).toContain(
      'items:fixture_r17_pour_can',
    );

    // (b) Fixed liquidContents: empty override alongside dry generator and no gasoline -> orphan; default full -> clear.
    registry.templates.set('fixture_r17_v_fixed_empty_tpl', {
      id: 'fixture_r17_v_fixed_empty_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['BG']],
      palette: {
        B: {
          furniture: 'fixture_box',
          items: [{ item: 'fixture_r17_pour_can', count: 1, liquidContents: { kind: 'empty' } }],
        },
        G: { furniture: 'fixture_r17_v_gen' },
      },
    });
    putValidLayout(registry, simpleLayout('site_r17_v_fixed_empty', 'fixture_r17_v_fixed_empty_tpl'));
    const fixedEmptyReach = checkStartReachability(
      registry,
      minimalStart('r17_v_fixed_empty', 'site_r17_v_fixed_empty', { recipes: [] }),
      { sites: new Set(['site_r17_v_fixed_empty']), recipes: emptyScope },
    );
    expect(checkSourceSinkLints(registry, fixedEmptyReach, { recipes: emptyScope }).map(({ path }) => path)).toContain(
      'items:fixture_r17_pour_can',
    );

    // Non-pourable pre-filled vessel overridden empty alongside separate gasoline still stays orphan.
    registry.templates.set('fixture_r17_v_sealed_empty_tpl', {
      id: 'fixture_r17_v_sealed_empty_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['BG']],
      palette: {
        B: {
          furniture: 'fixture_box',
          items: [
            { item: 'fixture_r17_sealed_can', count: 1, liquidContents: { kind: 'empty' } },
            { item: 'fixture_r17_pour_can', count: 1 },
          ],
        },
        G: { furniture: 'fixture_r17_v_gen' },
      },
    });
    putValidLayout(registry, simpleLayout('site_r17_v_sealed_empty', 'fixture_r17_v_sealed_empty_tpl'));
    const sealedEmptyReach = checkStartReachability(
      registry,
      minimalStart('r17_v_sealed_empty', 'site_r17_v_sealed_empty', { recipes: [] }),
      { sites: new Set(['site_r17_v_sealed_empty']), recipes: emptyScope },
    );
    const sealedEmptyLints = checkSourceSinkLints(registry, sealedEmptyReach, { recipes: emptyScope }).map(
      ({ path }) => path,
    );
    expect(sealedEmptyLints).toContain('items:fixture_r17_sealed_can');
    expect(sealedEmptyLints).not.toContain('items:fixture_r17_pour_can');

    // (c) Recipe requiring both a vessel item and the liquid held inside it cannot double-count a single filled copy.
    putItem(registry, materialItem('fixture_r17_vc_out'));
    putItem(registry, materialItem('fixture_r17_vc_end'));
    putRecipe(
      registry,
      plainRecipe('fixture_r17_vc_job', 'fixture_r17_vc_out', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [
          [{ item: 'fixture_r17_pour_can', count: 1 }],
          [{ liquid: 'gasoline', volumeMicrolitres: 100_000 }],
        ],
      }),
    );
    putRecipe(
      registry,
      plainRecipe('fixture_r17_vc_sk1', 'fixture_r17_vc_end', {
        skills: { crafting: 1 },
      }),
    );
    // Runtime parity: crafting excludes the single filled vessel from solid component candidates.
    const rtInv = new Inventory(registry);
    expect(rtInv.add(rtInv.create('fixture_r17_pour_can'), { kind: 'hand', side: 'left' })).toBe(true);
    const rtReach = bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory: rtInv,
      position: [0, 0, 0],
      blockSize: 0.5,
      clock: BASE_CLOCK,
    })();
    expect(
      'missing' in
        planCraft(registry.recipes.get('fixture_r17_vc_job')!, rtReach, {
          skills: { crafting: 0 },
          knownRecipes: new Set(['fixture_r17_vc_job']),
        }),
    ).toBe(true);

    const vcScope = new Set(['fixture_r17_vc_job', 'fixture_r17_vc_sk1']);
    const vcOne = checkStartReachability(
      registry,
      minimalStart('r17_vc_one', 'site_r17_v_gen', {
        recipes: [...vcScope],
        kit: pileKit([{ id: 'c', item: 'fixture_r17_pour_can', count: 1 }]),
      }),
      { sites: new Set(['site_r17_v_gen']), recipes: vcScope },
    );
    expect(vcOne.unproven).toEqual([]);
    expect(vcOne.executableRecipes.has('fixture_r17_vc_job')).toBe(false);
    expect(vcOne.executableRecipes.has('fixture_r17_vc_sk1')).toBe(false);

    // Positive control: a second vessel lets one hold gasoline while the empty/other satisfies the component group.
    const vcTwo = checkStartReachability(
      registry,
      minimalStart('r17_vc_two', 'site_r17_v_gen', {
        recipes: [...vcScope],
        kit: pileKit([
          { id: 'c1', item: 'fixture_r17_pour_can', count: 1 },
          { id: 'c2', item: 'fixture_r17_pour_can', count: 1, fill: 0 },
        ]),
      }),
      { sites: new Set(['site_r17_v_gen']), recipes: vcScope },
    );
    expect(vcTwo.unproven).toEqual([]);
    expect(vcTwo.executableRecipes.has('fixture_r17_vc_job')).toBe(true);
    expect(vcTwo.executableRecipes.has('fixture_r17_vc_sk1')).toBe(true);
  });

  it('enforces self-exclusion on furniture take-apart and secondary workstation shadowing on handheld tools', () => {
    const registry = fresh();
    putItem(registry, materialItem('fixture_r17_s_scrap'));
    putItem(
      registry,
      materialItem('fixture_r17_s_tool', { category: 'tool', tool: { qualities: { fixturer17stool: 1 } } }),
    );
    putItem(
      registry,
      materialItem('fixture_r17_s_indep', { category: 'tool', tool: { qualities: { fixturer17sws: 1 } } }),
    );
    for (const id of ['fixture_r17_s_scrap', 'fixture_r17_s_tool', 'fixture_r17_s_indep']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r17_s_furn',
      workstation: { id: 'fixture_r17_s_ws', qualities: { fixturer17sws: 1 }, workFactorBonus: 0 },
      takeApart: {
        yield: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: { fixturer17sws: 1, fixturer17stool: 1 },
          yields: [{ item: 'fixture_r17_s_scrap', count: 1, fractions: ALWAYS_FULL_FRACTIONS, rounding: 'ceil' }],
        },
      },
    });
    putLoot(registry, {
      id: 'fixture_r17_s_one',
      rolls: [1, 1],
      entries: [
        { id: 't', item: 'fixture_r17_s_tool', weight: 1 },
        { id: 'i', item: 'fixture_r17_s_indep', weight: 1 },
      ],
    });
    putLoot(registry, {
      id: 'fixture_r17_s_two',
      rolls: [2, 2],
      entries: [
        { id: 't', item: 'fixture_r17_s_tool', weight: 1 },
        { id: 'i', item: 'fixture_r17_s_indep', weight: 1 },
      ],
    });
    const runFurnCase = (tag: string, layers: string[], loot: string) => {
      const tplId = `fixture_r17_s_tpl_${tag}`;
      const siteId = `site_r17_s_${tag}`;
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [layers[0]!.length, 1, 1],
        layers: [layers],
        palette: { B: { furniture: 'fixture_box', loot }, W: { furniture: 'fixture_r17_s_furn' } },
      });
      putValidLayout(registry, simpleLayout(siteId, tplId));
      const scope = new Set<string>();
      const reach = checkStartReachability(registry, minimalStart(`r17_s_${tag}`, siteId, { recipes: [] }), {
        sites: new Set([siteId]),
        recipes: scope,
      });
      expect(reach.unproven).toEqual([]);
      return checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
    };
    // (a) Single workstation + single roll offering tool OR independent provider -> workstation cannot lend itself.
    expect(runFurnCase('excl', ['BW'], 'fixture_r17_s_one')).toContain('items:fixture_r17_s_tool');
    // Positive controls: 2 rolls (tool + independent provider) OR 2 workstations (surviving copy provides quality).
    expect(runFurnCase('two_rolls', ['BW'], 'fixture_r17_s_two')).not.toContain('items:fixture_r17_s_tool');
    expect(runFurnCase('two_furn', ['BWW'], 'fixture_r17_s_one')).not.toContain('items:fixture_r17_s_tool');

    // (b) Secondary workstation supplying both qualities shadows a handheld tool covering only the first.
    putItem(
      registry,
      materialItem('fixture_r17_sh_q1', { category: 'tool', tool: { qualities: { fixturer17sh1: 1 } } }),
    );
    putItem(
      registry,
      materialItem('fixture_r17_sh_q2', { category: 'tool', tool: { qualities: { fixturer17sh2: 1 } } }),
    );
    putItem(registry, materialItem('fixture_r17_sh_out'));
    for (const id of ['fixture_r17_sh_q1', 'fixture_r17_sh_q2', 'fixture_r17_sh_out']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r17_sh_bench',
      workstation: {
        id: 'fixture_r17_sh_ws',
        qualities: { fixturer17sh1: 1, fixturer17sh2: 1 },
        workFactorBonus: 0,
      },
    });
    putRecipe(
      registry,
      plainRecipe('fixture_r17_sh_job', 'fixture_r17_sh_out', {
        qualities: { fixturer17sh1: 1, fixturer17sh2: 1 },
      }),
    );
    // Runtime parity: when the workstation is in reach to cover sh2, bestCraftAllocation excludes handheld sh1.
    const rtInv = new Inventory(registry);
    expect(rtInv.add(rtInv.create('fixture_r17_sh_q1'), { kind: 'hand', side: 'left' })).toBe(true);
    rtInv.entities.add({ type: 'fixture_r17_sh_bench', pos: [1, 0, 0], size: [1, 1, 1], facing: 'n' });
    const rtReach = bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory: rtInv,
      position: [0, 0, 0],
      blockSize: 0.5,
      clock: BASE_CLOCK,
    })();
    const rtPlan = planCraft(registry.recipes.get('fixture_r17_sh_job')!, rtReach, {
      skills: { crafting: 0 },
      knownRecipes: new Set(['fixture_r17_sh_job']),
    });
    expect('plan' in rtPlan && rtPlan.plan.tools.length === 0).toBe(true);

    registry.templates.set('fixture_r17_sh_tpl', {
      id: 'fixture_r17_sh_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['W']],
      palette: { W: { furniture: 'fixture_r17_sh_bench' } },
    });
    putValidLayout(registry, simpleLayout('site_r17_sh', 'fixture_r17_sh_tpl'));
    const shScope = new Set(['fixture_r17_sh_job']);
    const shadowedReach = checkStartReachability(
      registry,
      minimalStart('r17_sh_shadow', 'site_r17_sh', {
        recipes: [...shScope],
        kit: pileKit([{ id: 't1', item: 'fixture_r17_sh_q1', count: 1 }]),
      }),
      { sites: new Set(['site_r17_sh']), recipes: shScope },
    );
    expect(shadowedReach.unproven).toEqual([]);
    expect(shadowedReach.executableRecipes.has('fixture_r17_sh_job')).toBe(true);
    expect(checkSourceSinkLints(registry, shadowedReach, { recipes: shScope }).map(({ path }) => path)).toContain(
      'items:fixture_r17_sh_q1',
    );
    // Positive control: adding an independent handheld source of sh2 lets sh1 participate without the workstation.
    const unshadowedReach = checkStartReachability(
      registry,
      minimalStart('r17_sh_clear', 'site_r17_sh', {
        recipes: [...shScope],
        kit: pileKit([
          { id: 't1', item: 'fixture_r17_sh_q1', count: 1 },
          { id: 't2', item: 'fixture_r17_sh_q2', count: 1 },
        ]),
      }),
      { sites: new Set(['site_r17_sh']), recipes: shScope },
    );
    expect(unshadowedReach.unproven).toEqual([]);
    expect(checkSourceSinkLints(registry, unshadowedReach, { recipes: shScope }).map(({ path }) => path)).not.toContain(
      'items:fixture_r17_sh_q1',
    );
  });

  it('matches runtime rules for door forcing, broken actor-dismemberment tools, and paired item/world sinks', () => {
    const registry = fresh();
    const baseComposed = [...baseline.scenarios.values()].find(
      (candidate): candidate is ComposedSiteDef => candidate.kind === 'composedSite',
    )!;
    const baseDoor = [...baseline.furniture.values()].find((f) => f.door !== undefined)!;
    const baseMethod = Object.values(baseDoor.door!.methods)[0]!;

    // (a) Door forcing requires both a locked placement and a compatible consumable cell covering method fuel.
    putItem(registry, materialItem('fixture_r17_dcell', { consumable: { capacity: 1 } }));
    putItem(
      registry,
      materialItem('fixture_r17_dtool', {
        category: 'tool',
        tool: { qualities: { fixturer17pry: 1 } },
        consumableSlot: {
          accepts: ['fixture_r17_dcell'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(60),
        },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_r17_dbare', {
        category: 'tool',
        tool: { qualities: { fixturer17pry: 1 } },
      }),
    );
    putItem(registry, materialItem('fixture_r17_dkey', { key: { lock: 'fixture_r17_lock' } }));
    for (const id of ['fixture_r17_dcell', 'fixture_r17_dtool', 'fixture_r17_dbare', 'fixture_r17_dkey']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    putFurniture(registry, {
      ...structuredClone(baseDoor),
      id: 'fixture_r17_door',
      size: [1, 1, 1],
      shape: [{ position: [0, 0, 0], size: [1, 1, 1] }],
      takeApart: undefined,
      ruin: undefined,
      door: {
        ...structuredClone(baseDoor.door!),
        methods: {
          cut: { ...structuredClone(baseMethod), quality: 'fixturer17pry', level: 1, fuel: 0.5 },
        },
      },
    });
    // Runtime parity: pryPlan refuses unlocked doors, tools without consumableSlot, and undercharged cells.
    const pryInv = new Inventory(registry);
    const unlockedDoor = pryInv.furnish({
      type: 'fixture_r17_door',
      pos: [0, 0, 1],
      size: [1, 1, 1],
      facing: 'n',
    })!;
    const unlockedKeyedDoor = pryInv.furnish({
      type: 'fixture_r17_door',
      pos: [2, 0, 1],
      size: [1, 1, 1],
      facing: 'n',
      lock: { id: 'fixture_r17_lock', locked: false },
    })!;
    const lockedDoor = pryInv.furnish({
      type: 'fixture_r17_door',
      pos: [1, 0, 1],
      size: [1, 1, 1],
      facing: 'n',
      lock: { id: 'fixture_r17_lock', locked: true },
    })!;
    const pryTool = pryInv.create('fixture_r17_dtool');
    const pryCell = pryInv.create('fixture_r17_dcell');
    pryCell.charges = 0.2;
    pryTool.slots = { [CONSUMABLE_SLOT]: pryCell };
    expect(pryInv.add(pryTool, { kind: 'hand', side: 'left' })).toBe(true);
    expect(pryPlan(pryInv, unlockedDoor).ok).toBe(false);
    expect(pryPlan(pryInv, unlockedKeyedDoor).ok).toBe(false);
    expect(pryPlan(pryInv, lockedDoor).ok).toBe(false);
    pryCell.charges = 0.5;
    expect(pryPlan(pryInv, unlockedKeyedDoor).ok).toBe(false);
    expect(pryPlan(pryInv, lockedDoor).ok).toBe(true);

    const runDoorCase = (
      tag: string,
      doorEntry: Record<string, unknown>,
      kitEntries: { id: string; item: string; count: number; fill?: number }[],
    ) => {
      const tplId = `fixture_r17_d_tpl_${tag}`;
      const siteId = `site_r17_d_${tag}`;
      registry.templates.set(tplId, {
        id: tplId,
        lootContext: fixtureLootContext(),
        size: [1, 1, 1],
        layers: [['D']],
        palette: { D: doorEntry as never },
      });
      putValidLayout(registry, simpleLayout(siteId, tplId));
      const scope = new Set<string>();
      const reach = checkStartReachability(
        registry,
        minimalStart(`r17_d_${tag}`, siteId, { recipes: [], kit: pileKit(kitEntries) }),
        { sites: new Set([siteId]), recipes: scope },
      );
      expect(reach.unproven).toEqual([]);
      return checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
    };
    expect(
      runDoorCase('unlocked', { furniture: 'fixture_r17_door' }, [
        { id: 't', item: 'fixture_r17_dtool', count: 1 },
        { id: 'c', item: 'fixture_r17_dcell', count: 1, fill: 1 },
      ]),
    ).toContain('items:fixture_r17_dtool');
    const unlockedKeyedLints = runDoorCase(
      'unlocked_keyed',
      { furniture: 'fixture_r17_door', lock: { id: 'fixture_r17_lock', locked: false } },
      [
        { id: 't', item: 'fixture_r17_dtool', count: 1 },
        { id: 'c', item: 'fixture_r17_dcell', count: 1, fill: 1 },
        { id: 'k', item: 'fixture_r17_dkey', count: 1 },
      ],
    );
    expect(unlockedKeyedLints).toContain('items:fixture_r17_dtool');
    expect(unlockedKeyedLints).not.toContain('items:fixture_r17_dkey');
    expect(
      runDoorCase('bare', { furniture: 'fixture_r17_door', lock: { id: 'fixture_r17_lock', locked: true } }, [
        { id: 'b', item: 'fixture_r17_dbare', count: 1 },
        { id: 'c', item: 'fixture_r17_dcell', count: 1, fill: 1 },
      ]),
    ).toContain('items:fixture_r17_dbare');
    expect(
      runDoorCase('lowfuel', { furniture: 'fixture_r17_door', lock: { id: 'fixture_r17_lock', locked: true } }, [
        { id: 't', item: 'fixture_r17_dtool', count: 1 },
        { id: 'c', item: 'fixture_r17_dcell', count: 1, fill: 0.2 },
      ]),
    ).toContain('items:fixture_r17_dtool');
    expect(
      runDoorCase('ok', { furniture: 'fixture_r17_door', lock: { id: 'fixture_r17_lock', locked: true } }, [
        { id: 't', item: 'fixture_r17_dtool', count: 1 },
        { id: 'c', item: 'fixture_r17_dcell', count: 1, fill: 0.5 },
      ]),
    ).not.toContain('items:fixture_r17_dtool');

    // (b) Actor dismemberment matches runtime `packages/engine/src/game/downedBody.ts`, `carriedTool` (accepts condition 0).
    const baseActor = [...baseline.actors.values()].find((a) => a.downed?.dismember !== undefined)!;
    registry.actors.set('fixture_r17_act', {
      ...structuredClone(baseActor),
      id: 'fixture_r17_act',
      capability: undefined,
      downed: {
        ...structuredClone(baseActor.downed!),
        dismember: { ...structuredClone(baseActor.downed!.dismember!), quality: 'fixturer17actq', level: 1 },
      },
    });
    putItem(
      registry,
      materialItem('fixture_r17_act_tool', { category: 'tool', tool: { qualities: { fixturer17actq: 1 } } }),
    );
    registry.itemEconomy.set('fixture_r17_act_tool', {
      id: 'fixture_r17_act_tool',
      notLoot: false,
      ...fixtureEconomy(),
    });
    // Runtime parity: downedBodyPlan succeeds with a condition-0 carried tool.
    const actInv = new Inventory(registry);
    expect(actInv.add(actInv.create('fixture_r17_act_tool', 1, 0), { kind: 'hand', side: 'left' })).toBe(true);
    const rtActor = {
      incapacitated: true,
      type: registry.actors.get('fixture_r17_act')!,
      body: { pos: [0.5, 0, 1.5], halfWidth: 0.4, height: 0.5 },
    } as Actor;
    const rtPlayer: ReachPlayer = {
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory: actInv,
      position: [0.5, 0, 0.5],
      blockSize: 0.5,
      clock: BASE_CLOCK,
    };
    expect(downedBodyPlan(rtPlayer, rtActor, 'dismember').ok).toBe(true);
    registry.templates.set('fixture_r17_act_tpl', {
      id: 'fixture_r17_act_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['AB']],
      palette: {
        A: { spawn: 'fixture_r17_act' },
        B: { furniture: 'fixture_box', items: [{ item: 'fixture_r17_act_tool', count: 1, condition: 0 }] },
      },
    });
    putValidLayout(registry, simpleLayout('site_r17_act', 'fixture_r17_act_tpl'));
    const actScope = new Set<string>();
    const actReach = checkStartReachability(registry, minimalStart('r17_act', 'site_r17_act', { recipes: [] }), {
      sites: new Set(['site_r17_act']),
      recipes: actScope,
    });
    expect(actReach.unproven).toEqual([]);
    expect(checkSourceSinkLints(registry, actReach, { recipes: actScope }).map(({ path }) => path)).not.toContain(
      'items:fixture_r17_act_tool',
    );

    // (c) Paired item/world sinks reject mutually exclusive branches: cell/device, key/lock, cable/socket, attachment+ammo/firearm.
    putItem(registry, materialItem('fixture_r17_p_cell', { consumable: { capacity: 1 } }));
    putItem(
      registry,
      materialItem('fixture_r17_p_dev', {
        consumableSlot: {
          accepts: ['fixture_r17_p_cell'],
          swapSimSeconds: simSeconds(1),
          drainPerGameHour: gamePerHour(1),
        },
      }),
    );
    putItem(registry, materialItem('fixture_r17_p_key', { key: { lock: 'fixture_r17_p_lock' } }));
    const baseCable = [...baseline.items.values()].find((item) => item.cable !== undefined)!;
    putItem(registry, {
      ...structuredClone(baseCable),
      id: 'fixture_r17_p_cable',
      disassembly: undefined,
      salvage: undefined,
      unpack: undefined,
    });
    const baseIdx = buildStaticIndex(registry);
    const pairGunId = baseIdx.firearmsAcceptingAttachment.get('real_suppressor')![0]!;
    const pairCalibre = baseIdx.firearmCalibre.get(pairGunId)!;
    const pairAmmoId = baseIdx.ammoByCalibre.get(pairCalibre)![0]!;
    const pairSupDef = structuredClone(registry.items.get('real_suppressor')!);
    pairSupDef.disassembly = undefined;
    pairSupDef.salvage = undefined;
    pairSupDef.unpack = undefined;
    registry.items.set('real_suppressor', pairSupDef);
    const pairAmmoDef = structuredClone(registry.items.get(pairAmmoId)!);
    pairAmmoDef.disassembly = undefined;
    pairAmmoDef.salvage = undefined;
    pairAmmoDef.unpack = undefined;
    registry.items.set(pairAmmoId, pairAmmoDef);
    const baseSocketed = [...baseline.furniture.values()].find((f) => (f.power?.sockets?.length ?? 0) > 0)!;
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r17_p_sock',
      power: { device: baseSocketed.power!.device, fuelLitres: 0, enabled: true, sockets: ONE_SOCKET },
    });
    for (const id of [
      'fixture_r17_p_cell',
      'fixture_r17_p_dev',
      'fixture_r17_p_key',
      'fixture_r17_p_cable',
      'real_suppressor',
      pairAmmoId,
      pairGunId,
    ]) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    registry.templates.set('fixture_r17_p_empty', {
      id: 'fixture_r17_p_empty',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['.']],
      palette: {},
    });
    registry.templates.set('fixture_r17_p_items_a', {
      id: 'fixture_r17_p_items_a',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: {
        B: {
          furniture: 'fixture_box',
          items: [
            { item: 'fixture_r17_p_cell', count: 1 },
            { item: 'fixture_r17_p_key', count: 1 },
            { item: 'fixture_r17_p_cable', count: 1 },
            { item: 'real_suppressor', count: 1 },
            { item: pairAmmoId, count: 1 },
          ],
        },
      },
    });
    registry.templates.set('fixture_r17_p_hosts_b', {
      id: 'fixture_r17_p_hosts_b',
      lootContext: fixtureLootContext(),
      size: [3, 1, 1],
      layers: [['BDS']],
      palette: {
        B: {
          furniture: 'fixture_box',
          items: [
            { item: 'fixture_r17_p_dev', count: 1 },
            { item: pairGunId, count: 1 },
          ],
        },
        D: { furniture: 'fixture_r17_door', lock: { id: 'fixture_r17_p_lock', locked: true } },
        S: { furniture: 'fixture_r17_p_sock' },
      },
    });
    registry.templates.set('fixture_r17_p_both', {
      id: 'fixture_r17_p_both',
      lootContext: fixtureLootContext(),
      size: [3, 1, 1],
      layers: [['BDS']],
      palette: {
        B: {
          furniture: 'fixture_box',
          items: [
            { item: 'fixture_r17_p_cell', count: 1 },
            { item: 'fixture_r17_p_key', count: 1 },
            { item: 'fixture_r17_p_cable', count: 1 },
            { item: 'real_suppressor', count: 1 },
            { item: pairAmmoId, count: 1 },
            { item: 'fixture_r17_p_dev', count: 1 },
            { item: pairGunId, count: 1 },
          ],
        },
        D: { furniture: 'fixture_r17_door', lock: { id: 'fixture_r17_p_lock', locked: true } },
        S: { furniture: 'fixture_r17_p_sock' },
      },
    });
    registry.mapPools.set('fixture_r17_p_excl', {
      id: 'fixture_r17_p_excl',
      choices: [
        { ref: { kind: 'template', id: 'fixture_r17_p_items_a' }, weight: 1 },
        { ref: { kind: 'template', id: 'fixture_r17_p_hosts_b' }, weight: 1 },
      ],
    });
    registry.mapPools.set('fixture_r17_p_co', {
      id: 'fixture_r17_p_co',
      choices: [
        { ref: { kind: 'template', id: 'fixture_r17_p_both' }, weight: 1 },
        { ref: { kind: 'template', id: 'fixture_r17_p_empty' }, weight: 1 },
      ],
    });
    const runPairPool = (tag: string, pool: string) => {
      const siteId = `site_r17_p_${tag}`;
      registry.scenarios.set(siteId, {
        ...structuredClone(baseComposed),
        id: siteId,
        asks: [{ kind: 'place', id: `fixture_r17_p_yard_${tag}`, pool, supplies: [] }],
        eventRules: [],
        waves: undefined,
      });
      const scope = new Set<string>();
      const reach = checkStartReachability(registry, minimalStart(`r17_p_${tag}`, siteId, { recipes: [] }), {
        sites: new Set([siteId]),
        recipes: scope,
      });
      expect(reach.unproven).toEqual([]);
      return checkSourceSinkLints(registry, reach, { recipes: scope }).map(({ path }) => path);
    };
    const pairExcl = runPairPool('excl', 'fixture_r17_p_excl');
    for (const id of [
      'fixture_r17_p_cell',
      'fixture_r17_p_key',
      'fixture_r17_p_cable',
      'real_suppressor',
      pairAmmoId,
    ]) {
      expect(pairExcl).toContain(`items:${id}`);
    }
    const pairCo = runPairPool('co', 'fixture_r17_p_co');
    for (const id of [
      'fixture_r17_p_cell',
      'fixture_r17_p_key',
      'fixture_r17_p_cable',
      'real_suppressor',
      pairAmmoId,
    ]) {
      expect(pairCo).not.toContain(`items:${id}`);
    }

    // (d) Cached site-fragment merges (`RegistryReadMemo`) preserve direct door locks, locked door furniture, and filled vessels.
    putPowerDevice(registry, {
      id: 'fixture_r17_m_gdev',
      kind: 'generator',
      priority: 0,
      outputWatts: 500,
      burnLitresPerGameHour: 1,
      tank: { liquid: 'gasoline', capacityLitres: 5 },
    });
    putFurniture(registry, {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_r17_m_gen',
      power: { device: 'fixture_r17_m_gdev', fuelLitres: 0, enabled: true },
    });
    putItem(
      registry,
      materialItem('fixture_r17_m_can', {
        vessel: {
          capacityMicrolitres: 500_000,
          accepts: ['gasoline'],
          initialContents: { kind: 'filled', liquid: 'gasoline', volumeMicrolitres: 500_000 },
          pour: { incrementMicrolitres: 50_000, microlitresPerSimSecond: 50_000 },
        },
      }),
    );
    putItem(
      registry,
      materialItem('fixture_r17_m_sealed_empty', {
        vessel: {
          capacityMicrolitres: 500_000,
          accepts: ['gasoline'],
          initialContents: { kind: 'filled', liquid: 'gasoline', volumeMicrolitres: 500_000 },
        },
      }),
    );
    for (const id of ['fixture_r17_m_can', 'fixture_r17_m_sealed_empty']) {
      registry.itemEconomy.set(id, { id, notLoot: false, ...fixtureEconomy() });
    }
    registry.templates.set('fixture_r17_m_items_tpl', {
      id: 'fixture_r17_m_items_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: {
        B: {
          furniture: 'fixture_box',
          items: [
            { item: 'fixture_r17_dkey', count: 1 },
            { item: 'fixture_r17_dtool', count: 1 },
            { item: 'fixture_r17_dcell', count: 1, charge: 0.5 },
            { item: 'fixture_r17_m_can', count: 1 },
            { item: 'fixture_r17_m_sealed_empty', count: 1, liquidContents: { kind: 'empty' } },
          ],
        },
      },
    });
    registry.templates.set('fixture_r17_m_hosts_tpl', {
      id: 'fixture_r17_m_hosts_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['DG']],
      palette: {
        D: { furniture: 'fixture_r17_door', lock: { id: 'fixture_r17_lock', locked: true } },
        G: { furniture: 'fixture_r17_m_gen' },
      },
    });
    putValidLayout(registry, simpleLayout('site_r17_m_items', 'fixture_r17_m_items_tpl'));
    putValidLayout(registry, simpleLayout('site_r17_m_hosts', 'fixture_r17_m_hosts_tpl'));
    const memo = authoringReuse();
    // Warm one site fragment first so the two-site check exercises both cached-fragment retrieval and merge.
    checkReachability(registry, new Set(), {
      sites: new Set(['site_r17_m_items']),
      recipes: new Set(),
      reuse: memo,
    });
    const memoReach = checkReachability(registry, new Set(), {
      sites: new Set(['site_r17_m_items', 'site_r17_m_hosts']),
      recipes: new Set(),
      reuse: memo,
    });
    expect(memoReach.unproven).toEqual([]);
    const memoLints = checkSourceSinkLints(registry, memoReach, { recipes: new Set() }).map(({ path }) => path);
    expect(memoLints).not.toContain('items:fixture_r17_dkey');
    expect(memoLints).not.toContain('items:fixture_r17_dtool');
    expect(memoLints).not.toContain('items:fixture_r17_m_can');
    expect(memoLints).toContain('items:fixture_r17_m_sealed_empty');
  });
});
