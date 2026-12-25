import {
  checkHoldoutStructuralFloor,
  checkHoldoutZeroBook,
  checkReachability,
  checkSourceSinkLints,
  checkStartReachability,
  type ItemDef,
  type RecipeDef,
} from '@skelly/engine/content';
import { spentCaseId } from '@skelly/engine/internal/core/reachabilityIndex.ts';
import type { ComposedSiteDef } from '@skelly/engine/internal/core/schema/scenarios.ts';
import type { StartDef } from '@skelly/engine/internal/core/schema/starts.ts';
import type { SiteLayoutDef } from '@skelly/engine/internal/core/schema.ts';
import { gameHours, gameMinutes, gamePerHour, simSeconds } from '@skelly/engine/internal/core/time.ts';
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
  'recipes',
  'layouts',
  'scenarios',
  'powerDevices',
  'partBlueprints',
  'vehicleBlueprints',
  'skills',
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

const noWorld = { sites: new Set<string>() };

describe('runtime-faithful capability validation', () => {
  it('blocks cross-site leaks under strict site scoping while allowing whole-stack closure', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    for (const id of ['fixture_a', 'fixture_b', 'fixture_ab']) {
      registry.items.set(id, materialItem(id));
    }
    registry.templates.set('fixture_tpl_a', {
      id: 'fixture_tpl_a',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['C']],
      palette: { C: { furniture: 'fixture_box', items: [{ item: 'fixture_a', count: 1 }] } },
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

    const start = minimalStart('start_a', 'site_a', { recipes: ['fixture_combine'] });
    const wholeStack = checkStartReachability(registry, start);
    expect(wholeStack.issues).toEqual([]);
    expect(wholeStack.toolReachable.has('fixture_ab')).toBe(true);

    const siteScoped = checkStartReachability(registry, start, { sites: new Set(['site_a']) });
    expect(siteScoped.toolReachable.has('fixture_ab')).toBe(false);
    expect(siteScoped.issues).toContainEqual(
      expect.objectContaining({ recipe: 'fixture_combine', path: '.components[1][0].item' }),
    );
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

  it('bounds finite practice without double-counting shared finite inputs, while advancing on replenishing waves', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    for (const id of ['fixture_token', 'fixture_out_a', 'fixture_out_b', 'fixture_tier1_out']) {
      registry.items.set(id, materialItem(id));
      registry.itemEconomy.set(id, { id, ...fixtureEconomy(), notLoot: false });
    }
    // Two competing recipes both consume the same finite token (5 min practice each < threshold 10).
    registry.recipes.set(
      'fixture_finite_a',
      plainRecipe('fixture_finite_a', 'fixture_out_a', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_token', count: 1 }]],
      }),
    );
    registry.recipes.set(
      'fixture_finite_b',
      plainRecipe('fixture_finite_b', 'fixture_out_b', {
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [[{ item: 'fixture_token', count: 1 }]],
      }),
    );
    registry.recipes.set(
      'fixture_needs_l1',
      plainRecipe('fixture_needs_l1', 'fixture_tier1_out', {
        skills: {},
        skillUnlock: { skill: 'crafting', level: 1 },
        components: [[{ item: 'fixture_out_a', count: 1 }]],
      }),
    );
    const known = new Set(['fixture_finite_a', 'fixture_finite_b']);
    const start = minimalStart('finite_start', 'city', {
      recipes: [...known],
      kit: [{ id: 'tok', item: 'fixture_token', count: 1, destination: { kind: 'hand', role: 'dominant' } }],
    });

    // Only 1 token total: cannot run both recipes to reach 10 practice.
    const singleToken = checkStartReachability(registry, start, noWorld);
    expect(singleToken.skills.get('crafting') ?? 0).toBe(0);
    expect(singleToken.toolReachable.has('fixture_tier1_out')).toBe(false);

    // Giving 2 tokens reaches 10 practice -> crafting 1, but still cannot jump to level 2.
    start.kit[0]!.count = 2;
    const twoTokens = checkStartReachability(registry, start, noWorld);
    expect(twoTokens.skills.get('crafting')).toBe(1);
    expect(twoTokens.toolReachable.has('fixture_tier1_out')).toBe(true);

    // Replenishing wave actor dropping fixture_token also advances crafting to tier 1.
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
    const waveStart = minimalStart('wave_start', 'fixture_wave_site', { recipes: [...known] });
    const waveResult = checkStartReachability(registry, waveStart, { sites: new Set(['fixture_wave_site']) });
    expect(waveResult.skills.get('crafting')).toBe(1);
  });

  it('requires recurring wear for repeatable repair practice and awards zero practice on disassembly/take-apart', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    registry.items.set('fixture_inert_target', materialItem('fixture_inert_target'));
    registry.items.set('fixture_club', {
      ...registry.items.get('baseball_bat')!,
      id: 'fixture_club',
    });
    registry.items.set(
      'fixture_scrap_box',
      materialItem('fixture_scrap_box', {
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
        timeGameMinutes: gameMinutes(5),
        skills: { crafting: 0 },
        components: [],
      }),
    );
    const start = minimalStart('repair_start', 'city', {
      recipes: ['fixture_repair_inert'],
      kit: [
        { id: 't1', item: 'fixture_inert_target', count: 1, destination: { kind: 'hand', role: 'dominant' } },
        { id: 'd1', item: 'fixture_scrap_box', count: 10, destination: { kind: 'hand', role: 'off' } },
      ],
    });

    // Inert repair target has no recurring wear (capped at 1 run -> 5 < 10) and disassembly gives 0 practice.
    const inertResult = checkStartReachability(registry, start, noWorld);
    expect(inertResult.skills.get('crafting') ?? 0).toBe(0);

    // Melee weapon with wearPerHit on a solid world IS repeatable repair practice.
    registry.recipes.set(
      'fixture_repair_club',
      plainRecipe('fixture_repair_club', 'fixture_club', {
        kind: 'repair',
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
    const clubResult = checkStartReachability(registry, clubStart, { sites: new Set(['fixture_solid_site']) });
    expect(clubResult.skills.get('crafting')).toBe(1);
  });

  it('separates melee hit from hostile-only block training and gates firearm shot training on matching ammo', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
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
    registry.templates.set('fixture_wall_tpl', {
      id: 'fixture_wall_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['C']],
      palette: { C: { furniture: 'crate' } },
    });
    registry.layouts.set('fixture_peaceful', simpleLayout('fixture_peaceful', 'fixture_wall_tpl'));

    // Actor-free solid world allows melee hit (tier 2) but not hostile block (tier 4).
    const peaceful = checkReachability(registry, new Set(), { sites: new Set(['fixture_peaceful']) });
    expect(peaceful.skills.get('meleeCombat')).toBe(2);

    // Adding a hostile actor unlocks block (tier 4).
    registry.layouts.get('fixture_peaceful')!.actors = [{ type: 'shambler', position: [3, 0, 3] }];
    const hostile = checkReachability(registry, new Set(), { sites: new Set(['fixture_peaceful']) });
    expect(hostile.skills.get('meleeCombat')).toBe(4);

    // Firearm combat dry handling caps at tier 3; matching ammo + target unlocks hit training (tier 5).
    const gunOnly = minimalStart('gun_only_train', 'fixture_peaceful', {
      kit: [{ id: 'g', item: 'revolver_357', destination: { kind: 'hand', role: 'dominant' } }],
    });
    expect(
      checkStartReachability(registry, gunOnly, { sites: new Set(['fixture_peaceful']) }).skills.get('firearmsCombat'),
    ).toBe(3);

    const gunAndAmmo = minimalStart('gun_ammo_train', 'fixture_peaceful', {
      kit: [
        { id: 'g', item: 'revolver_357', destination: { kind: 'hand', role: 'dominant' } },
        { id: 'a', item: 'cartridge_357_h_magnum', count: 500, destination: { kind: 'hand', role: 'off' } },
      ],
    });
    expect(
      checkStartReachability(registry, gunAndAmmo, { sites: new Set(['fixture_peaceful']) }).skills.get(
        'firearmsCombat',
      ),
    ).toBe(5);
  });

  it('emits spent cases only with matching ammo or cylinder cases, and honors emptySlots', () => {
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
          cylinder: { chambers: [{ state: 'case' }], aligned: 0, open: false, cocked: false },
        },
      ],
    });
    expect(checkStartReachability(registry, gunWithCylinderCase, noWorld).toolReachable.has(caseId)).toBe(true);

    // emptySlots strips default-fitted children (e.g. flashlight battery), while a normal flashlight supplies one.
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

  it('prevents recovery self-bootstrapping, uses handheld-only tool modifiers, and enforces fractional rounding', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    registry.items.set('fixture_part_out', materialItem('fixture_part_out'));
    registry.items.set('fixture_bonus_out', materialItem('fixture_bonus_out'));
    registry.items.set(
      'fixture_self_tool',
      materialItem('fixture_self_tool', {
        category: 'tool',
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

    // Self alone cannot supply fixtureCut:2 to disassemble itself.
    const selfOnly = checkReachability(registry, new Set(), {
      ...noWorld,
      items: new Set(['fixture_self_tool']),
    });
    expect(selfOnly.toolReachable.has('fixture_part_out')).toBe(false);

    // A workstation providing fixtureCut:2 AND fixtureFine:3 satisfies mandatory quality,
    // but does NOT boost the handheld-only toolModifier (floor(1 * 0.5) = 0 -> no fixture_bonus_out).
    registry.furniture.set('fixture_cut_bench', {
      ...registry.furniture.get('fixture_box')!,
      id: 'fixture_cut_bench',
      workstation: { id: 'fixture_cut_ws', qualities: { fixtureCut: 2, fixtureFine: 3 }, workFactorBonus: 0 },
    });
    registry.templates.set('fixture_ws_tpl', {
      id: 'fixture_ws_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['B']],
      palette: { B: { furniture: 'fixture_cut_bench' } },
    });
    registry.layouts.set('fixture_ws_site', simpleLayout('fixture_ws_site', 'fixture_ws_tpl'));

    const withStation = checkReachability(registry, new Set(), {
      sites: new Set(['fixture_ws_site']),
      items: new Set(['fixture_self_tool']),
    });
    expect(withStation.toolReachable.has('fixture_part_out')).toBe(true);
    expect(withStation.toolReachable.has('fixture_bonus_out')).toBe(false);

    // Adding a handheld tool with fixture_fine:1 boosts fraction from 0.5 to 1.0 -> yields fixture_bonus_out.
    const withHandheld = checkReachability(registry, new Set(), {
      sites: new Set(['fixture_ws_site']),
      items: new Set(['fixture_self_tool', 'fixture_other_cutter', 'fixture_handheld_fine']),
    });
    expect(withHandheld.toolReachable.has('fixture_bonus_out')).toBe(true);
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

    // With inner tool only: outer blocks inner via supportedBy, so neither peels; welded is unserviceable.
    const innerToolOnly = checkReachability(registry, new Set(), {
      sites: new Set(['fixture_garage']),
      items: new Set(['fixture_inner_tool']),
    });
    expect(innerToolOnly.toolReachable.has('fixture_v_inner')).toBe(false);
    expect(innerToolOnly.toolReachable.has('fixture_v_outer')).toBe(false);
    expect(innerToolOnly.toolReachable.has('fixture_v_welded')).toBe(false);

    // With both tools: outer peels first, then inner; welded stays unserviceable.
    const bothTools = checkReachability(registry, new Set(), {
      sites: new Set(['fixture_garage']),
      items: new Set(['fixture_outer_tool', 'fixture_inner_tool']),
    });
    expect(bothTools.toolReachable.has('fixture_v_outer')).toBe(true);
    expect(bothTools.toolReachable.has('fixture_v_inner')).toBe(true);
    expect(bothTools.toolReachable.has('fixture_v_welded')).toBe(false);
  });

  it('enforces PowerNetwork.wouldServe preemption, battery cover, cable bridging, non-circular housing parts, and tool craftFuel duration', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.layouts.clear();
    registry.scenarios.clear();
    registry.items.set('fixture_machined', materialItem('fixture_machined'));
    registry.items.set('fixture_coil', materialItem('fixture_coil'));
    registry.items.set('fixture_cell', materialItem('fixture_cell', { consumable: { capacity: 100 } }));
    registry.items.set(
      'fixture_driver',
      materialItem('fixture_driver', {
        category: 'tool',
        tool: { qualities: { fixtureDrive: 1 } },
        consumableSlot: {
          accepts: ['fixture_cell'],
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
    registry.powerDevices.set('fixture_batt_dev', {
      id: 'fixture_batt_dev',
      kind: 'battery',
      priority: 1,
      capacityWh: 100,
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
    const baseFurn = registry.furniture.get('fixture_box')!;
    const socket = [
      { position: [0, 0, 0] as [number, number, number], pickSize: [0.2, 0.2, 0.2] as [number, number, number] },
    ];
    registry.furniture.set('fixture_gen', {
      ...baseFurn,
      id: 'fixture_gen',
      power: { device: 'fixture_gen_dev', fuelLitres: 10, enabled: true, sockets: socket },
    });
    registry.furniture.set('fixture_batt', {
      ...baseFurn,
      id: 'fixture_batt',
      power: { device: 'fixture_batt_dev', fuelLitres: 0, enabled: true },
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
      power: { device: 'fixture_mill_dev', fuelLitres: 0, enabled: false, sockets: socket },
    });
    registry.recipes.set(
      'fixture_mill_job',
      plainRecipe('fixture_mill_job', 'fixture_machined', {
        timeGameMinutes: gameMinutes(10),
        workstation: 'fixture_mill_ws',
        qualities: { fixtureDrive: 1 },
      }),
    );

    // Case 1: 500W gen + 400W priority-1 hog leaves only 100W for 300W machine -> wouldServe rejects!
    registry.templates.set('fixture_power_tpl', {
      id: 'fixture_power_tpl',
      lootContext: fixtureLootContext(),
      size: [3, 1, 1],
      layers: [['GHM']],
      palette: {
        G: { furniture: 'fixture_gen' },
        H: { furniture: 'fixture_hog' },
        M: { furniture: 'fixture_mill' },
      },
    });
    registry.layouts.set('fixture_power_site', simpleLayout('fixture_power_site', 'fixture_power_tpl'));
    const start = minimalStart('pwr_start', 'fixture_power_site', {
      recipes: ['fixture_mill_job'],
      kit: [
        { id: 'd', item: 'fixture_driver', destination: { kind: 'hand', role: 'dominant' } },
        { id: 'c', item: 'fixture_cell', fill: 1, destination: { kind: 'slot', parent: 'd', slot: 'consumable' } },
      ],
    });
    const overloaded = checkStartReachability(registry, start, { sites: new Set(['fixture_power_site']) });
    expect(overloaded.operationalMachines.has('fixture_mill')).toBe(false);
    expect(overloaded.issues).toContainEqual(expect.objectContaining({ path: '.workstation' }));

    // Case 2: Battery-only 100Wh at 300W load gives 20 game-min cover: 10-min job passes, 30-min job fails.
    registry.templates.set('fixture_batt_tpl', {
      id: 'fixture_batt_tpl',
      lootContext: fixtureLootContext(),
      size: [2, 1, 1],
      layers: [['BM']],
      palette: {
        B: { furniture: 'fixture_batt', stored: 1 },
        M: { furniture: 'fixture_mill' },
      },
    });
    registry.layouts.set('fixture_batt_site', simpleLayout('fixture_batt_site', 'fixture_batt_tpl'));
    const battStart = minimalStart('batt_start', 'fixture_batt_site', {
      recipes: ['fixture_mill_job'],
      kit: [
        { id: 'd', item: 'fixture_driver', destination: { kind: 'hand', role: 'dominant' } },
        { id: 'c', item: 'fixture_cell', fill: 1, destination: { kind: 'slot', parent: 'd', slot: 'consumable' } },
      ],
    });
    expect(checkStartReachability(registry, battStart, { sites: new Set(['fixture_batt_site']) }).issues).toEqual([]);

    // Nonzero but insufficient tool craftFuel (fill: 0.2 -> 20 charge, needs 100 for 10 min) fails quality check!
    battStart.kit[1]!.fill = 0.2;
    const lowFuel = checkStartReachability(registry, battStart, { sites: new Set(['fixture_batt_site']) });
    expect(lowFuel.issues).toContainEqual(expect.objectContaining({ path: '.qualities.fixtureDrive' }));

    // Full tool charge (fill: 1) but job duration 30 min exceeds 20-min battery cover -> fails workstation cover!
    battStart.kit[1]!.fill = 1;
    registry.recipes.get('fixture_mill_job')!.timeGameMinutes = gameMinutes(30);
    registry.items.get('fixture_cell')!.consumable!.capacity = 500;
    const lowBattery = checkStartReachability(registry, battStart, { sites: new Set(['fixture_batt_site']) });
    expect(lowBattery.issues).toContainEqual(expect.objectContaining({ path: '.workstation' }));

    // Case 3: Generator and machine in separate buildings cannot link without a power cable, and link once a cable is reachable.
    registry.recipes.get('fixture_mill_job')!.timeGameMinutes = gameMinutes(10);
    registry.templates.set('fixture_gen_only_tpl', {
      id: 'fixture_gen_only_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['G']],
      palette: { G: { furniture: 'fixture_gen' } },
    });
    registry.templates.set('fixture_mill_only_tpl', {
      id: 'fixture_mill_only_tpl',
      lootContext: fixtureLootContext(),
      size: [1, 1, 1],
      layers: [['M']],
      palette: { M: { furniture: 'fixture_mill' } },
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
    const unwiredStart = minimalStart('unwired_start', 'fixture_unwired_site', {
      recipes: ['fixture_mill_job'],
      kit: [
        { id: 'd', item: 'fixture_driver', destination: { kind: 'hand', role: 'dominant' } },
        { id: 'c', item: 'fixture_cell', fill: 1, destination: { kind: 'slot', parent: 'd', slot: 'consumable' } },
      ],
    });
    expect(
      checkStartReachability(registry, unwiredStart, {
        sites: new Set(['fixture_unwired_site']),
      }).operationalMachines.has('fixture_mill'),
    ).toBe(false);
    unwiredStart.kit.push({ id: 'cab', item: 'power_cable', destination: { kind: 'hand', role: 'off' } });
    expect(
      checkStartReachability(registry, unwiredStart, {
        sites: new Set(['fixture_unwired_site']),
      }).operationalMachines.has('fixture_mill'),
    ).toBe(true);

    // Case 4: Non-circular power-plant housing part failure cannot bootstrap its own repair part on its own machine,
    // nor cannibalize its own single-copy housing slot across multi-slot failure pools.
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
        sockets: socket,
        requires: [{ slot: 'coil', parts: ['fixture_coil'], critical: true }],
      },
    });
    registry.recipes.set(
      'fixture_make_coil',
      plainRecipe('fixture_make_coil', 'fixture_coil', { workstation: 'fixture_mill_ws' }),
    );
    const circularStart = minimalStart('circular_start', 'fixture_unwired_site', {
      recipes: ['fixture_make_coil', 'fixture_mill_job'],
      kit: [
        { id: 'd', item: 'fixture_driver', destination: { kind: 'hand', role: 'dominant' } },
        { id: 'c', item: 'fixture_cell', fill: 1, destination: { kind: 'slot', parent: 'd', slot: 'consumable' } },
        { id: 'cab', item: 'power_cable', destination: { kind: 'hand', role: 'off' } },
      ],
    });
    expect(
      checkStartReachability(registry, circularStart, {
        sites: new Set(['fixture_unwired_site']),
      }).operationalMachines.has('fixture_mill'),
    ).toBe(false);
    circularStart.kit.push({ id: 'sp', item: 'fixture_coil', destination: { kind: 'hand', role: 'off' } });
    expect(
      checkStartReachability(registry, circularStart, {
        sites: new Set(['fixture_unwired_site']),
      }).operationalMachines.has('fixture_mill'),
    ).toBe(true);
  });

  it('verifies production Holdout structural floor and rejects random-loot, pool-gap, and essential-shelter mutations', () => {
    const scenario = baseline.scenarios.get('holdout') as ComposedSiteDef;
    const start = baseline.starts.get('holdout')!;
    expect(checkHoldoutStructuralFloor(baseline, scenario, start).issues).toEqual([]);

    // Mutation proof: recursive intersection across a compound child pool rejects an alternative missing plank furniture.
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
          ],
        },
        H: { furniture: 'fixture_plank_chair' },
      },
    });
    registry.mapPools.set('fixture_mixed_pool', {
      id: 'fixture_mixed_pool',
      choices: [
        { ref: { kind: 'template', id: 'fixture_saw_shed' }, weight: 1 },
        { ref: { kind: 'template', id: 'fixture_empty_house' }, weight: 1 },
      ],
    });
    mutatedScenario.asks = [
      {
        kind: 'compound',
        id: 'fixture_camp',
        chance: 1,
        cellMetres: 4,
        size: [4, 4],
        children: [{ id: 'only_pool', pool: 'fixture_mixed_pool', at: [0, 0], rotation: 0, part: 'building' }],
      },
    ];
    // Pool mixes fixture_saw_shed and fixture_empty_house -> intersection drops hand_saw, hammer, and wooden_chair.
    const poolFail = checkHoldoutStructuralFloor(registry, mutatedScenario, start);
    expect(poolFail.issues.map(({ code }) => code)).toContain('holdout-floor-sawing');
    expect(poolFail.issues.map(({ code }) => code)).toContain('holdout-floor-plank');

    // Mutation proof: marking the only plank furniture as fixed (essential shelter) fails holdout-floor-plank,
    // even when random loot tables contain planks and saws.
    registry.mapPools.set('fixture_mixed_pool', {
      id: 'fixture_mixed_pool',
      choices: [{ ref: { kind: 'template', id: 'fixture_saw_shed' }, weight: 1 }],
    });
    registry.templates.get('fixture_saw_shed')!.palette.H = {
      furniture: 'fixture_plank_chair',
      fixed: true,
      loot: 'workshop_tools',
    };
    const essentialFail = checkHoldoutStructuralFloor(registry, mutatedScenario, start);
    expect(essentialFail.issues.map(({ code }) => code)).toContain('holdout-floor-plank');
  });

  it('proves production Holdout zero-book core progression and rejects double-deletion of coreStage and skillUnlock', () => {
    const start = baseline.starts.get('holdout')!;
    const ok = checkHoldoutZeroBook(baseline, start);
    expect(ok.issues).toEqual([]);
    expect(ok.skills.get('crafting') ?? 0).toBeGreaterThanOrEqual(1);
    expect(ok.skills.get('mechanics') ?? 0).toBeGreaterThanOrEqual(2);

    // Mutation proof 1: deleting BOTH coreStage AND skillUnlock on build_workbench cannot evade the witness.
    const noWorkbench = fresh();
    const wb = noWorkbench.recipes.get('build_workbench')!;
    wb.coreStage = undefined;
    wb.skillUnlock = undefined;
    const wbFail = checkHoldoutZeroBook(noWorkbench, start);
    expect(wbFail.issues.map(({ code }) => code)).toContain('zero-book-witness-workbench');

    // Mutation proof 2: removing mechanics:0 bridge recipes breaks mechanics zero-book witness.
    const noBridge = fresh();
    for (const recipe of noBridge.recipes.values()) {
      if (recipe.skills.mechanics === 0) {
        recipe.skills = { ...recipe.skills, mechanics: 1 };
      }
    }
    const bridgeFail = checkHoldoutZeroBook(noBridge, start);
    expect(bridgeFail.issues.map(({ code }) => code)).toContain('zero-book-witness-mechanics-skill');

    // Mutation proof 3: leaving coreStage set while deleting skillUnlock fails zero-book-core-missing-unlock.
    const missingUnlock = fresh();
    missingUnlock.recipes.get('build_workbench')!.skillUnlock = undefined;
    const unlockFail = checkHoldoutZeroBook(missingUnlock, start);
    expect(unlockFail.issues.map(({ code }) => code)).toContain('zero-book-core-missing-unlock');
  });

  it('flags orphan sources with no compatible sink and distinguishes passive emissions from explicit stock', () => {
    const registry = fresh();
    registry.recipes.clear();
    registry.items.set('fixture_orphan', materialItem('fixture_orphan'));
    registry.items.set('fixture_passive_can', materialItem('fixture_passive_can'));
    registry.items.set(
      'fixture_serving_item',
      materialItem('fixture_serving_item', {
        serving: { food: 'apple', empty: 'fixture_passive_can' },
      }),
    );

    // Orphan plain item fails; ammo without matching gun fails; passive serving.empty not placed/rolled is exempt.
    const start = minimalStart('sink_start', 'city', {
      kit: [
        { id: 'o', item: 'fixture_orphan', destination: { kind: 'hand', role: 'dominant' } },
        { id: 's', item: 'fixture_serving_item', destination: { kind: 'hand', role: 'off' } },
        { id: 'a', item: 'cartridge_357_h_magnum', count: 1, destination: { kind: 'hand', role: 'dominant' } },
      ],
    });
    const res1 = checkStartReachability(registry, start, noWorld);
    const lints1 = checkSourceSinkLints(registry, res1);
    expect(lints1.map(({ path }) => path)).toContain('items:fixture_orphan');
    expect(lints1.map(({ path }) => path)).toContain('items:cartridge_357_h_magnum');
    expect(lints1.map(({ path }) => path)).not.toContain('items:fixture_passive_can');

    // Adding the matching firearm clears the ammo lint; explicitly placing the passive can flags it!
    start.kit.push(
      { id: 'g', item: 'revolver_357', destination: { kind: 'hand', role: 'off' } },
      { id: 'c', item: 'fixture_passive_can', destination: { kind: 'hand', role: 'dominant' } },
    );
    const res2 = checkStartReachability(registry, start, noWorld);
    const lints2 = checkSourceSinkLints(registry, res2);
    expect(lints2.map(({ path }) => path)).not.toContain('items:cartridge_357_h_magnum');
    expect(lints2.map(({ path }) => path)).toContain('items:fixture_passive_can');
  });
});
