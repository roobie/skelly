import {
  checkHoldoutStructuralFloor,
  checkHoldoutZeroBook,
  checkReachability,
  checkSourceSinkLints,
  checkStartReachability,
  type ItemDef,
  type RecipeDef,
} from '@skelly/engine/content';
import { repairCeiling } from '@skelly/engine/internal/core/items.ts';
import { spentCaseId } from '@skelly/engine/internal/core/reachabilityIndex.ts';
import type { ComposedSiteDef } from '@skelly/engine/internal/core/schema/scenarios.ts';
import type { StartDef } from '@skelly/engine/internal/core/schema/starts.ts';
import type { SiteLayoutDef } from '@skelly/engine/internal/core/schema.ts';
import { gameHours, gameMinutes, gamePerHour, simRate, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';
import { fixtureEconomy, fixtureLootContext } from './economyFixtures.ts';
import { fixtureReentry } from './fixtures/debugStarts.ts';

const baseline = baseRegistry();
const mutableSections = [
  'items',
  'furniture',
  'itemEconomy',
  'loot',
  'actors',
  'templates',
  'mapPieces',
  'mapAssemblies',
  'mapPools',
  'mapStyles',
  'recipes',
  'layouts',
  'scenarios',
  'powerDevices',
  'partBlueprints',
  'vehicleBlueprints',
  'skills',
  'skillProgression',
] as const;

const fresh = () => {
  const registry = {
    ...baseline,
    ...Object.fromEntries(
      mutableSections.map((section) => [
        section,
        new Map([...baseline[section]].map(([id, definition]) => [id, structuredClone(definition)])),
      ]),
    ),
  };
  registry.furniture.set('fixture_box', {
    ...registry.furniture.get('crate')!,
    id: 'fixture_box',
    size: [1, 1, 1],
    shape: undefined,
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
  player: { position: [1, 0, 1], bearing: 0 },
  actors: [],
  woodlands: [],
  tracks: [],
  ...extra,
});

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
      registry.items.set(id, materialItem(id));
    }
    registry.items.set(
      'fixture_locked_donor',
      materialItem('fixture_locked_donor', {
        disassembly: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: { fixtureSpecialSaw: 2 },
          yields: [{ item: 'fixture_locked_part', count: 1, fractions: [1], rounding: 'floor' }],
        },
      }),
    );
    registry.items.set(
      'fixture_special_saw',
      materialItem('fixture_special_saw', { category: 'tool', tool: { qualities: { fixtureSpecialSaw: 2 } } }),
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
    registry.furniture.set('fixture_dual_furn', {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_dual_furn',
      ruin: { debris: [{ item: 'fixture_ruin_mat', count: 1 }] },
      takeApart: {
        yield: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          yields: [{ item: 'fixture_intact_mat', count: 1, fractions: [1], rounding: 'floor' }],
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
    registry.items.set(
      'fixture_scrap_box',
      materialItem('fixture_scrap_box', {
        stack: 10,
        disassembly: {
          timeGameMinutes: gameMinutes(60),
          skill: 'crafting',
          yields: [{ item: 'fixture_inert_target', count: 1, fractions: [1], rounding: 'floor' }],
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
    registry.items.set(
      'fixture_self_tool',
      materialItem('fixture_self_tool', {
        category: 'tool',
        stack: 5,
        tool: { qualities: { fixtureCut: 2 } },
        disassembly: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: { fixtureCut: 2 },
          yields: [
            { item: 'fixture_part_out', count: 1, fractions: [1], rounding: 'floor' },
            {
              item: 'fixture_bonus_out',
              count: 1,
              fractions: [0.5],
              rounding: 'floor',
              toolModifier: { quality: 'fixtureFine', bonusByLevel: [0.5] },
            },
          ],
        },
      }),
    );
    registry.items.set(
      'fixture_other_cutter',
      materialItem('fixture_other_cutter', { category: 'tool', tool: { qualities: { fixtureCut: 2 } } }),
    );
    registry.items.set(
      'fixture_handheld_fine',
      materialItem('fixture_handheld_fine', { category: 'tool', tool: { qualities: { fixtureFine: 1 } } }),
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
    registry.furniture.set('fixture_cut_bench', {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cut_bench',
      workstation: { id: 'fixture_cut_ws', qualities: { fixtureCut: 2, fixtureFine: 3 }, workFactorBonus: 0 },
      takeApart: {
        yield: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: { fixtureCut: 2 },
          yields: [{ item: 'fixture_bench_part', count: 1, fractions: [1], rounding: 'floor' }],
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
    registry.furniture.set('fixture_base_table', {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_base_table',
      ruin: undefined,
      takeApart: {
        yield: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          yields: [{ item: 'fixture_table_wood', count: 1, fractions: [1], rounding: 'floor' }],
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
    const sampleVehicle = structuredClone(baseline.items.get('starter_motor_light')!.vehicle!);
    for (const id of ['fixture_v_outer', 'fixture_v_inner']) {
      registry.items.set(id, materialItem(id, { vehicle: { ...structuredClone(sampleVehicle), mount: 'bolt' } }));
    }
    registry.items.set('fixture_v_welded', materialItem('fixture_v_welded'));
    registry.items.set(
      'fixture_outer_tool',
      materialItem('fixture_outer_tool', { category: 'tool', tool: { qualities: { fixtureUnboltOuter: 1 } } }),
    );
    registry.items.set(
      'fixture_inner_tool',
      materialItem('fixture_inner_tool', { category: 'tool', tool: { qualities: { fixtureUnboltInner: 1 } } }),
    );
    const sampleBp = structuredClone(baseline.vehicleBlueprints.values().next().value!);
    const sampleFitting = structuredClone(sampleBp.fittings[0]!);
    registry.vehicleBlueprints.set('fixture_bp', {
      ...sampleBp,
      id: 'fixture_bp',
      fittings: [
        { ...sampleFitting, id: 'welded', part: 'fixture_v_welded', supportedBy: [], service: undefined },
        {
          ...sampleFitting,
          id: 'inner',
          part: 'fixture_v_inner',
          supportedBy: [],
          service: { mount: 'bolt', timeGameMinutes: gameMinutes(1), qualities: { fixtureUnboltInner: 1 } },
        },
        {
          ...sampleFitting,
          id: 'outer',
          part: 'fixture_v_outer',
          supportedBy: ['inner'],
          service: { mount: 'bolt', timeGameMinutes: gameMinutes(1), qualities: { fixtureUnboltOuter: 1 } },
        },
      ],
    });
    registry.templates.set('fixture_pad_tpl', {
      id: 'fixture_pad_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['C']],
      palette: { C: { furniture: 'crate' } },
    });
    registry.layouts.set(
      'fixture_garage',
      simpleLayout('fixture_garage', 'fixture_pad_tpl', {
        vehicles: [{ blueprint: 'fixture_bp', placementKey: 'v1', position: [0, 0, 0], facing: 'n', removed: [] }],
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
    registry.items.set(
      'fixture_driver',
      materialItem('fixture_driver', {
        category: 'tool',
        tool: { qualities: { fixtureDrive: 1 } },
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
    registry.recipes.set(
      'fixture_mill_job',
      plainRecipe('fixture_mill_job', 'fixture_machined', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_mill_ws',
        qualities: { fixtureDrive: 1 },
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
    ).toContainEqual(expect.objectContaining({ path: '.qualities.fixtureDrive' }));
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
    registry.recipes.set(
      'fixture_driver_only',
      plainRecipe('fixture_driver_only', 'fixture_machined', {
        timeGameMinutes: gameMinutes(1.5),
        qualities: { fixtureDrive: 1 },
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
    ).toContainEqual(expect.objectContaining({ path: '.qualities.fixtureDrive' }));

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
      registry.templates.set('fixture_empty_house', {
        id: 'fixture_empty_house',
        lootContext: fixtureLootContext(),
        size: [1, 1, 1],
        layers: [['.']],
        palette: {},
      });
      registry.furniture.set('fixture_plank_chair', {
        ...registry.furniture.get('fixture_box')!,
        id: 'fixture_plank_chair',
        takeApart: {
          yield: {
            timeGameMinutes: gameMinutes(1),
            skill: 'crafting',
            qualities: { hammering: 1 },
            yields: [{ item: 'wooden_plank', count: 2, fractions: [1], rounding: 'floor' }],
          },
        },
      });
      registry.templates.set('fixture_saw_shed', {
        id: 'fixture_saw_shed',
        lootContext: fixtureLootContext(),
        size: [2, 1, 1],
        layers: [['SH']],
        palette: {
          S: {
            furniture: 'fixture_box',
            items: [
              { item: 'hand_saw', count: 1 },
              { item: 'hammer', count: 1 },
              { item: 'nails', count: 20 },
            ],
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
      return { registry, mutatedScenario };
    };

    // Positive control: single-choice pool with saw, hammer, nails, and non-essential plank chair passes cleanly!
    const control = buildFloorFixture();
    expect(checkHoldoutStructuralFloor(control.registry, control.mutatedScenario, start).issues).toEqual([]);

    // Mutation 1 (pool gap): adding empty house to pool fails sawing & plank via recursive intersection.
    const poolGap = buildFloorFixture();
    poolGap.registry.mapPools.get('fixture_floor_pool')!.choices.push({
      ref: { kind: 'template', id: 'fixture_empty_house' },
      weight: 1,
    });
    const poolFail = checkHoldoutStructuralFloor(poolGap.registry, poolGap.mutatedScenario, start);
    expect(poolFail.issues.map(({ code }) => code)).toContain('holdout-floor-sawing');
    expect(poolFail.issues.map(({ code }) => code)).toContain('holdout-floor-plank');

    // Mutation 2 (isolated random-loot exclusion & hand_saw salvage protection): removing plank chair while
    // adding workshop_tools random loot fails holdout-floor-plank (neither random loot nor hand_saw salvage masks it!).
    const noChair = buildFloorFixture();
    noChair.registry.templates.get('fixture_saw_shed')!.palette.H = {
      furniture: 'fixture_box',
      loot: 'workshop_tools',
    };
    const noChairFail = checkHoldoutStructuralFloor(noChair.registry, noChair.mutatedScenario, start);
    expect(noChairFail.issues.map(({ code }) => code)).toContain('holdout-floor-plank');

    // Mutation 3 (isolated essential-shelter exclusion, NO random loot): marking plank chair fixed fails holdout-floor-plank.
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

    // Mutation 4: pre-existing clamping workbench cannot mask build_workbench requiring clamping
    // (remove build_sawhorse so the placed workbench is the sole clamping provider in the scene).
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

    // Mutation 5: non-hand_saw sawing tool fails holdout-floor-sawing.
    const wrongSaw = buildFloorFixture();
    wrongSaw.registry.items.set(
      'fixture_alt_saw',
      materialItem('fixture_alt_saw', { category: 'tool', tool: { qualities: { sawing: 2 } } }),
    );
    wrongSaw.registry.templates.get('fixture_saw_shed')!.palette.S = {
      furniture: 'fixture_box',
      items: [
        { item: 'fixture_alt_saw', count: 1 },
        { item: 'hammer', count: 1 },
        { item: 'nails', count: 20 },
      ],
    };
    expect(
      checkHoldoutStructuralFloor(wrongSaw.registry, wrongSaw.mutatedScenario, start).issues.map(({ code }) => code),
    ).toContain('holdout-floor-sawing');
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
      ownership: { layers: spec.layers.map((layer) => layer.map((row) => row.replace(/[^.]/g, 'S'))) },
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
      bindings: { ...sampleStyle.bindings, fixtureWallMat: { role: 'shell', block: blockA } },
    });
    registry.mapStyles.set('fixture_style_b', {
      ...sampleStyle,
      id: 'fixture_style_b',
      bindings: { ...sampleStyle.bindings, fixtureWallMat: { role: 'shell', block: blockB } },
    });
    registry.mapPieces.set(
      'fixture_styled_piece',
      makePiece('fixture_styled_piece', {
        size: [1, 1, 1],
        layers: [['W']],
        palette: { W: { role: 'shell', material: 'fixtureWallMat' } },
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
    registry.items.set('fixture_liq_out', materialItem('fixture_liq_out'));
    registry.items.set(
      'fixture_liq_tool',
      materialItem('fixture_liq_tool', { category: 'tool', tool: { qualities: { fixtureDrainTool: 1 } } }),
    );
    registry.items.set(
      'fixture_empty_jug',
      materialItem('fixture_empty_jug', {
        vessel: {
          capacityMicrolitres: 1_000_000,
          accepts: [liquidId],
          initialContents: { kind: 'empty' },
          pour: { incrementMicrolitres: 100_000, microlitresPerSimSecond: 100_000 },
        },
      }),
    );
    registry.items.set(
      'fixture_soaked_item',
      materialItem('fixture_soaked_item', {
        disassembly: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: { fixtureDrainTool: 1 },
          yields: [],
          liquidRecovery: { fractions: [0.5], rounding: 'floor' },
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
    registry.items.set(
      'fixture_weak_tool',
      materialItem('fixture_weak_tool', { category: 'tool', tool: { qualities: { fixtureSinkQ: 1 } } }),
    );
    registry.items.set(
      'fixture_strong_tool',
      materialItem('fixture_strong_tool', { category: 'tool', tool: { qualities: { fixtureSinkQ: 2 } } }),
    );
    registry.items.set('fixture_unexec_in', materialItem('fixture_unexec_in'));
    registry.items.set('fixture_unexec_out', materialItem('fixture_unexec_out'));
    registry.items.set('fixture_sink_out', materialItem('fixture_sink_out'));
    const sampleVeh = structuredClone(baseline.items.get('starter_motor_light')!.vehicle!);
    registry.items.set(
      'fixture_unserviceable_part',
      materialItem('fixture_unserviceable_part', {
        vehicle: { ...structuredClone(sampleVeh), mount: 'fixture_locked_mount' },
      }),
    );
    const sampleBp = structuredClone(baseline.vehicleBlueprints.values().next().value!);
    const sampleFit = structuredClone(sampleBp.fittings[0]!);
    registry.vehicleBlueprints.set('fixture_locked_bp', {
      ...sampleBp,
      id: 'fixture_locked_bp',
      fittings: [
        { ...sampleFit, id: 'locked', part: 'fixture_unserviceable_part', supportedBy: [], service: undefined },
      ],
    });
    registry.recipes.set(
      'fixture_needs_q2',
      plainRecipe('fixture_needs_q2', 'fixture_sink_out', { qualities: { fixtureSinkQ: 2 } }),
    );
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
    registry.layouts.set(
      'fixture_sink_site',
      simpleLayout('fixture_sink_site', 'fixture_sink_tpl', {
        vehicles: [
          { blueprint: 'fixture_locked_bp', placementKey: 'v1', position: [0, 0, 0], facing: 'n', removed: [] },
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

  it('closes a 500-step reversed dependency chain incrementally via reverse indices without quadratic rescans', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    const depth = 500;
    for (let i = 0; i <= depth; i += 1) {
      registry.items.set(`chain_item_${i}`, materialItem(`chain_item_${i}`));
    }
    const known = new Set<string>();
    // Insert recipes in reverse order (500 down to 1) so a naive rescan would take O(N^2) recipe checks.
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
    const result = checkReachability(registry, known, {
      ...noWorld,
      items: new Set(['chain_item_0']),
    });
    expect(result.issues).toEqual([]);
    expect(result.toolReachable.has(`chain_item_${depth}`)).toBe(true);
    expect(result.executableRecipes.size).toBe(depth);
  });
});
