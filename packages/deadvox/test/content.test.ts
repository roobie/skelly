import { readFileSync } from 'node:fs';
import {
  authoringIssues,
  BLOCK_PATTERNS,
  blockColors,
  buildRegistry as buildContentRegistry,
  CONTENT_SECTION_KEYS,
  ModelSchema,
  PATTERN_SETTINGS,
  requiredContentIssues,
} from '@skelly/engine/content';
import { BindingRegistry } from '@skelly/engine/input';
import { resolveSpawnTime } from '@skelly/engine/internal/core/clock.ts';
import { validateContent } from '@skelly/engine/internal/core/content.ts';
import { servingDef } from '@skelly/engine/internal/core/food.ts';
import { housingContentIssues } from '@skelly/engine/internal/core/housing.ts';
import {
  addFactoryCreatedItems,
  addFactoryFittedChildren,
  buoyancyClassOf,
  containerRoom,
  createFittedItemIndex,
  defaultFittedEntries,
  ItemFactory,
  indexedFittedDistinctCount,
  MAX_DEFAULT_FITTED_NODES,
  restoreItem,
  snapshotItem,
  weightOf,
} from '@skelly/engine/internal/core/items.ts';
import { corpseLootPoint, lootTypeIssue, militaryLootItems } from '@skelly/engine/internal/core/loot.ts';
import { slotsReason } from '@skelly/engine/internal/core/magazine.ts';
import { resolveBodyStrike } from '@skelly/engine/internal/core/meleeStrike.ts';
import { blockPatterns, blockWeatherability } from '@skelly/engine/internal/core/meshInput.ts';
import { checkReachability } from '@skelly/engine/internal/core/reachability.ts';
import { reversibleFamilyIssues } from '@skelly/engine/internal/core/reversibleFamilies.ts';
import {
  ARM_SEGMENTS,
  type ContentFile,
  ContentFileSchema,
  DayCycleSchema,
  type TemplateDef,
} from '@skelly/engine/internal/core/schema.ts';
import { ordinarySpawnWeights } from '@skelly/engine/internal/core/settlementSpawns.ts';
import { furnitureSpawns, lootPointsOf, placedFurniture } from '@skelly/engine/internal/core/site.ts';

const UPSTREAM_RECIPE_RESULT_PATH = /^recipes\[[1-9]\d*\]\.result$/;
const RECIPE_0_PATH = /^recipes\[0\]\./;
const RECIPE_1_PATH = /^recipes\[1\]\./;

const ARRAY_INDEX_KEY = /^\d+$/;

import { SKILL_LEVEL_MAX, SKILL_LEVEL_MIN } from '@skelly/engine/internal/core/skillLevels.ts';
import { templateSpawnClearanceIssues } from '@skelly/engine/internal/core/templateSpatial.ts';
import { compileTemplate } from '@skelly/engine/internal/core/templates.ts';
import { gameMinutes, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { Inventory } from '@skelly/engine/inventory';
import { compareCodeUnits } from '@skelly/engine/packs';
import { parseTimeOfDay } from '@skelly/engine/sim';
import { WEATHERING_RANGES } from '@skelly/engine/sky';
import { isBodyDoor, type Placement, sitePalette } from '@skelly/engine/world';
import { camoShaderConfig } from '@skelly/presentation/internal/render/surfacePatterns.ts';
import { ChunkMeshes } from '@skelly/presentation/render';
import { ShaderLib, type Vector3, type WebGLProgramParametersWithUniforms, type WebGLRenderer } from 'three';
import { safeParse } from 'valibot';
import { describe, expect, it } from 'vitest';
import { compileJsonnetFile } from '../../../tools/jsonnet/index.mjs';
import rawBaseDayCycle from '../../mods/skelly.day-cycle/dayCycle.json' with { type: 'json' };
import { controlIssues } from '../src/cli/controlIssues.ts';
import { INPUT_BINDINGS } from '../src/product/controls.ts';
import { baseContentSources } from './baseContentFiles.ts';
import { baseRegistryWith, baseRegistry as cloneBaseRegistry, overlayContent } from './baseRegistry.ts';
import {
  buildFixtureRegistry as buildRegistry,
  FIXTURE_MATERIAL,
  fixtureBreach,
  fixtureItemEconomy,
} from './economyFixtures.ts';
import { fixtureActorFigures } from './fixtures/actorFigures.ts';
import { defaultWeatheringId, fixtureIds } from './fixtures/capabilityIds.ts';
import { EXERTION_POOL_FIXTURE } from './simulationFixture.ts';

const CONTEXTUAL_KEY_LABEL = /^(?:[A-Za-z]+|[0-9]|[^\p{L}\p{N}\s]+)$/u;
const INPUT_GESTURE =
  /\b(?:hold|press|tap|click|double[ -]press|wield|activate|throw|scroll|wheel|drag|rotate|snap|spawn)\b/i;
const LMB_ALIAS = /\bLMB\b/i;
const RMB_ALIAS = /\bRMB\b/i;
const NO_FIRING_HOLD_KIND = /neither a grip part nor a stock part/;
const base = baseContentSources();
const baseBuild = buildRegistry(base);
const baseRegistry = baseBuild.registry;

describe('content-owned item and world policies', () => {
  it.each(['stack', 'stockpileStack'] as const)('refuses %s on an explosive with per-instance pin state', (field) => {
    const { issues } = buildRegistry([
      ...base,
      {
        source: 'fixture-stacked-explosive.json',
        data: {
          items: [
            {
              ...baseRegistry.items.get('frag_grenade')!,
              id: 'fixture_stacked_explosive',
              name: 'Fixture stacked explosive',
              [field]: 2,
            },
          ],
        },
      },
    ]);
    expect(issues).toEqual([
      expect.objectContaining({ source: 'fixture-stacked-explosive.json', path: `items[0].${field}` }),
    ]);
  });

  it('allows an explosive without a fragmentation casing', () => {
    const grenade = baseRegistry.items.get('frag_grenade')!;
    expect(
      validateContent({
        source: 'fixture.json',
        data: {
          items: [
            {
              ...grenade,
              id: 'fixture_breach_charge',
              name: 'Fixture breach charge',
              explosive: { ...grenade.explosive!, fragments: { ...grenade.explosive!.fragments, count: 0 } },
            },
          ],
        },
      }),
    ).toEqual([]);
  });

  it('requires an implemented blast selector and an explicit material kind', () => {
    const grenade = baseRegistry.items.get('frag_grenade')!;
    const explosive = grenade.explosive!;
    const { materialTargets: _targets, materialKind: _kind, ...bodyBlast } = explosive.blast;
    for (const blast of [
      { ...bodyBlast, materialKind: 'blast' },
      { ...bodyBlast, materialTargets: 'radial' },
      { ...explosive.blast, materialTargets: 'unimplemented' },
    ]) {
      expect(
        validateContent({
          source: 'fixture.json',
          data: { items: [{ ...grenade, explosive: { ...explosive, blast } }] },
        }).length,
      ).toBeGreaterThan(0);
    }
  });

  it('validates material blow kinds independently of body damage kinds', () => {
    const grenade = baseRegistry.items.get('frag_grenade')!;
    const explosive = grenade.explosive!;
    const { issues } = buildRegistry([
      ...base,
      {
        source: 'fixture-blast.json',
        data: {
          items: [
            {
              ...grenade,
              id: 'fixture_blast',
              name: 'Fixture blast',
              explosive: { ...explosive, blast: { ...explosive.blast, materialKind: 'unknown_material_kind' } },
            },
          ],
        },
      },
    ]);
    expect(issues).toEqual([
      expect.objectContaining({ source: 'fixture-blast.json', path: 'items[0].explosive.blast.materialKind' }),
    ]);
  });

  it.each([
    { corpse: { figure: 'fixture_figure', worn: [] }, solid: false },
    { vehicle: { blueprint: 'fixture_vehicle', removed: [], solidFill: 0.5 } },
  ])('refuses body glow on a separately rendered furniture path: %j', (look) => {
    const light = { color: '#ffd080', intensity: 1, radius: 2, seenFrom: 40 };
    const furniture = {
      id: 'fixture_glow',
      name: 'Fixture',
      size: [2, 3, 1],
      color: '#888888',
      material: FIXTURE_MATERIAL,
      breach: fixtureBreach(),
      ...look,
      power: { device: 'fixture_power', fuelLitres: 0, enabled: true, light },
    };
    expect(validateContent({ source: 'fixture.json', data: { furniture: [furniture] } })).toEqual([]);
    const glowing = { ...furniture, power: { ...furniture.power, light: { ...light, emissive: 0.7 } } };
    expect(validateContent({ source: 'fixture.json', data: { furniture: [glowing] } }).length).toBeGreaterThan(0);
  });
  it('refuses actor abilities without a runtime mechanism', () => {
    const actor = [...baseRegistry.actors.values()][0]!;
    for (const ability of [
      'leap',
      'scream',
      'explode',
      'heatAura',
      'lightEmitter',
      'armoured',
      'regenerate',
      'burrow',
    ]) {
      expect(safeParse(ContentFileSchema, { actors: [{ ...actor, abilities: [ability] }] }).success).toBe(false);
    }
  });

  it('requires explicit item policies, severed items and world liveness', () => {
    const item = structuredClone([...baseRegistry.items.values()][0]!) as Record<string, unknown>;
    expect(safeParse(ContentFileSchema, { items: [item] }).success).toBe(true);
    const { workInProgress: _workInProgress, ...missing } = item;
    expect(safeParse(ContentFileSchema, { items: [missing] }).success).toBe(false);
    const actor = { ...[...baseRegistry.actors.values()][0]! } as Record<string, unknown>;
    expect(safeParse(ContentFileSchema, { actors: [actor] }).success).toBe(true);
    actor.severedItems = undefined;
    expect(safeParse(ContentFileSchema, { actors: [actor] }).success).toBe(false);
    const world = { ...[...baseRegistry.siteGeneration.values()][0]! } as Record<string, unknown>;
    expect(safeParse(ContentFileSchema, { siteGeneration: [world] }).success).toBe(true);
    world.activeActorRadiusMetres = undefined;
    expect(safeParse(ContentFileSchema, { siteGeneration: [world] }).success).toBe(false);
  });

  it('requires an explicit set of actor wear slots, even for a body with none', () => {
    const { wearSlots: _slots, ...actor } = [...baseRegistry.actors.values()][0]!;
    expect(safeParse(ContentFileSchema, { actors: [{ ...actor, wearSlots: [] }] }).success).toBe(true);
    expect(safeParse(ContentFileSchema, { actors: [actor] }).success).toBe(false);
    const repeated = { ...actor, wearSlots: ['fixture_slot', 'fixture_slot'] };
    expect(safeParse(ContentFileSchema, { actors: [repeated] }).success).toBe(false);
  });

  it('requires a positive finite takeoff speed on each actor type', () => {
    const actor = [...baseRegistry.actors.values()][0]!;
    expect(safeParse(ContentFileSchema, { actors: [actor] }).success).toBe(true);
    for (const jumpMetresPerSimSecond of [undefined, 0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(safeParse(ContentFileSchema, { actors: [{ ...actor, jumpMetresPerSimSecond }] }).success).toBe(false);
    }
  });

  it('rejects an actor above the player capsule budget before rendering', () => {
    const actor = { ...baseRegistry.actors.get('shambler')!, id: 'fixture_capsule_actor', capability: undefined };
    const budget = baseRegistry.senses.get('player')!.light.capsuleShadow.capsulesPerMob;
    const capsule = { bone: 'fixture_bone', radius: 0.1 };
    const source = 'capsule-budget.json';
    const budgetIssues = (count: number) =>
      buildRegistry([
        ...base,
        {
          source,
          data: {
            actors: [{ ...actor, shadowCapsules: Array.from({ length: count }, () => capsule) }],
            actorFigures: fixtureActorFigures(actor),
          },
        },
      ]).issues;
    expect(budgetIssues(budget)).toEqual([]);
    expect(budgetIssues(budget + 1)).toEqual([
      {
        source,
        path: 'actors[0].shadowCapsules',
        message: `actor type "${actor.id}" has ${budget + 1} shadow capsules, exceeding capsulesPerMob ${budget}`,
      },
    ]);
  });

  it('validates severed-item references', () => {
    const actor = { ...structuredClone(baseRegistry.actors.get('shambler')!), loot: undefined };
    const bone = Object.keys(actor.severedItems!)[0]!;
    actor.severedItems = {};
    const support = {
      source: 'support.json',
      data: {
        sounds: [...new Set(Object.values(actor.sounds))].map((id) => baseRegistry.sounds.get(id)!),
        items: [
          {
            id: 'fixture_blade',
            workInProgress: false,
            name: 'Blade',
            category: 'tool',
            weight: 1,
            size: [1, 1],
            tool: { qualities: { [actor.downed!.dismember.quality]: 1 } },
          },
        ],
      },
    };
    actor.severedItems[bone] = [{ without: [], item: 'fixture_missing_part' }];
    const brokenReference = buildRegistry([support, { source: 'parts.json', data: { actors: [actor] } }]);
    expect(brokenReference.issues).toContainEqual({
      source: 'parts.json',
      path: `actors[0].severedItems.${bone}[0].item`,
      message: 'no item "fixture_missing_part"',
    });
  });

  it('requires exactly one runtime escrow definition without selecting its id', () => {
    const items = new Map([...baseRegistry.items].map(([id, item]) => [id, { ...item, workInProgress: false }]));
    const fixture = { ...items.values().next().value!, id: 'fixture_escrow', workInProgress: true };
    const issues = () => requiredContentIssues({ ...baseRegistry, items }).filter((issue) => issue.path === 'items');
    expect(issues()).not.toEqual([]);
    items.set(fixture.id, fixture);
    expect(issues()).toEqual([]);
    items.set('fixture_second_escrow', { ...fixture, id: 'fixture_second_escrow' });
    expect(issues()).not.toEqual([]);
  });
});
const baseSounds = {
  source: 'sounds.json',
  data: {
    soundFamilies: [...baseRegistry.soundFamilies.values()],
    sounds: [...baseRegistry.sounds.values()],
  },
};
const reachableLootItems = (root: string | undefined): { table: string; item: string }[] => {
  const found: { table: string; item: string }[] = [];
  const seen = new Set<string>();
  const pending = root === undefined ? [] : [root];
  while (pending.length > 0) {
    const table = baseRegistry.loot.get(pending.pop()!)!;
    if (!seen.has(table.id)) {
      seen.add(table.id);
      for (const { item, table: nested } of table.entries) {
        if (nested !== undefined) {
          pending.push(nested);
        } else if (item !== undefined) {
          found.push({ table: table.id, item });
        }
      }
    }
  }
  return found;
};
const invalidActorRegionIssues = (actorId: string, regionId: string, change: 'remove' | 'add') => {
  const actorFile = base.find((file) => file.source === 'enemies.json')!;
  const data = structuredClone(actorFile.data) as {
    actors: { id: string; regions: Record<string, number> }[];
  };
  const { regions } = data.actors.find(({ id }) => id === actorId)!;
  if (change === 'remove') {
    delete regions[regionId];
  } else {
    regions[regionId] = 1;
  }
  return validateContent({ source: actorFile.source, data });
};

it('rejects inventory names that collide within a category and footprint', () => {
  const item = (id: string, name: string) => ({ id, name, category: 'medical', weight: 1, size: [1, 1] });
  const sharedPrefix = 'Shared inventory name '.repeat(8);
  const collision = buildRegistry([
    {
      source: 'inventory-name-fixture.json',
      data: {
        items: [
          item('fixture_collision_a', `${sharedPrefix}alpha`),
          item('fixture_collision_b', `${sharedPrefix}beta`),
        ],
      },
    },
  ]).issues.filter((issue) => issue.message.includes('visible grid name'));
  const distinct = buildRegistry([
    {
      source: 'inventory-name-fixture.json',
      data: {
        items: [
          item('fixture_distinct_a', `Alpha ${sharedPrefix}`),
          item('fixture_distinct_b', `Beta ${sharedPrefix}`),
        ],
      },
    },
  ]).issues.filter((issue) => issue.message.includes('visible grid name'));

  expect(collision).toHaveLength(1);
  expect(collision[0]?.path).toContain('.name');
  expect(distinct).toHaveLength(0);
});

it('validates weathering profile bounds without pinning authored tuning', () => {
  const profile = baseRegistry.weathering.get(defaultWeatheringId)!;
  const validate = (candidate: typeof profile) =>
    validateContent({ source: 'weathering.json', data: { weathering: [candidate] } });
  expect(validate(profile)).toEqual([]);
  expect(validate({ ...profile, weatheringBlend: 1 })).not.toEqual([]);
  for (const [field, range] of Object.entries(WEATHERING_RANGES)) {
    expect(validate({ ...profile, [field]: range.min } as typeof profile)).toEqual([]);
    expect(validate({ ...profile, [field]: range.max } as typeof profile)).toEqual([]);
    expect(validate({ ...profile, [field]: range.min - 1 } as typeof profile)).not.toEqual([]);
    expect(validate({ ...profile, [field]: range.max + 1 } as typeof profile)).not.toEqual([]);
  }
  expect(validate({ ...profile, tintColor: 'blue' })).not.toEqual([]);
});

it('weathering applies to authored construction, not terrain or vegetation', () => {
  const vegetation = base.find(({ source }) => source === 'vegetation.json')!.data as ContentFile;
  const vegetationIds = (vegetation.blocks ?? []).map(({ id }) => baseRegistry.blockIds.get(id)!);
  const terrainIds = Object.values(sitePalette(baseRegistry).terrain);
  const naturalIds = [...vegetationIds, ...terrainIds];
  const naturalIdSet = new Set(naturalIds);
  const builtIds = baseRegistry.blocks.map((_, id) => id).filter((id) => id !== 0 && !naturalIdSet.has(id));
  const weatherability = blockWeatherability(baseRegistry);

  expect(naturalIds.length).toBeGreaterThan(0);
  expect(naturalIds.every((id) => weatherability[id] === 0)).toBe(true);
  expect(builtIds.length).toBeGreaterThan(0);
  expect(builtIds.some((id) => weatherability[id] === 1)).toBe(true);
});

it('rejects a layout that names an unknown weathering profile', () => {
  const file = base.find(({ data: candidateData }) => 'layouts' in (candidateData as Record<string, unknown>))!;
  const layoutData = structuredClone(file.data) as { layouts: { weatheringProfile?: string }[] };
  layoutData.layouts[0]!.weatheringProfile = 'not_a_weathering_profile';
  const weatheringFile = base.find(({ source }) => source === 'weathering.json')!;
  const result = buildRegistry([weatheringFile, { source: file.source, data: layoutData }]);
  expect(result.issues).toEqual(
    expect.arrayContaining([expect.objectContaining({ path: expect.stringContaining('.weatheringProfile') })]),
  );
});

interface WindowFrameRun {
  y: number;
  z: number;
  start: number;
  end: number;
}

const frameRunsInRow = (row: string, frame: string): { start: number; end: number }[] => {
  const runs: { start: number; end: number }[] = [];
  let start: number | undefined;
  for (const [x, cell] of Array.from(row).entries()) {
    if (cell === frame) {
      if (start === undefined) {
        start = x;
      }
    } else if (start !== undefined) {
      runs.push({ start, end: x });
      start = undefined;
    }
  }
  if (start !== undefined) {
    runs.push({ start, end: row.length });
  }
  return runs;
};

const windowFrameRuns = (definition: TemplateDef, frame: string): WindowFrameRun[] =>
  definition.layers.flatMap((layer, y) =>
    layer.flatMap((row, z) => frameRunsInRow(row, frame).map(({ start, end }) => ({ y, z, start, end }))),
  );

const firearmFixture = (skillZeroHandling: unknown) => ({
  id: 'fixture_skill_zero_gun',
  name: 'Fixture gun',
  category: 'weapon',
  weight: 1,
  size: [1, 1],
  firearm: { recoilKickRadians: 0.01, dispersionRadians: 0, shotSound: 'gunshot', handling: {}, skillZeroHandling },
});

const runHasAirOpening = (definition: TemplateDef, run: WindowFrameRun, air: string): boolean => {
  for (const adjacentY of [run.y - 1, run.y + 1]) {
    const row = definition.layers[adjacentY]?.[run.z];
    if (row?.slice(run.start, run.end).includes(air)) {
      return true;
    }
  }
  return false;
};

describe('content', () => {
  it('reports shapeless-door clearance issues in the authoring checks', () => {
    const { registry } = buildRegistry([
      {
        source: 'door-clearance-fixture.json',
        data: {
          blocks: [{ id: 'planks', name: 'Planks', color: '#ffffff', solid: true }],
          furniture: [
            {
              id: 'wood_door',
              name: 'Wood door',
              size: [2, 4, 1],
              color: '#7a5534',
              door: {
                methods: {},
                handlingSimSeconds: 0.5,
              },
            },
          ],
          templates: [
            {
              id: 'door_clearance_fixture',
              size: [6, 5, 4],
              palette: { '.': 'air', '#': 'planks', D: { furniture: 'wood_door', facing: 'n' } },
              layers: [
                ['######', '######', '######', '######'],
                ['......', '..DD..', '..##..', '......'],
                ['......', '..DD..', '..##..', '......'],
                ['......', '..DD..', '..##..', '......'],
                ['......', '..DD..', '..##..', '......'],
              ],
            },
          ],
        },
      },
    ]);

    expect(authoringIssues(registry)).toContainEqual(
      expect.objectContaining({ source: 'door-clearance-fixture.json', path: 'templates[0].pieces[0]' }),
    );
  });

  it('rejects a template marker whose actor envelope intersects a solid', () => {
    const fixture: TemplateDef = {
      id: 'spawn_clearance_fixture',
      lootContext: { usage: ['Residential'], tier: 'Tier1' },
      size: [4, 4, 4],
      palette: { '.': 'air', '#': 'planks', z: { spawn: 'amalgam' } },
      layers: [
        ['####', '####', '####', '####'],
        ['....', '#.z.', '....', '....'],
        ['....', '....', '....', '....'],
        ['....', '....', '....', '....'],
      ],
    };
    const compiled = compileTemplate(baseRegistry, fixture);
    const smallActorTemplate = compileTemplate(baseRegistry, {
      ...fixture,
      palette: { ...fixture.palette, z: { spawn: 'shambler' } },
    });

    expect(templateSpawnClearanceIssues(baseRegistry, smallActorTemplate)).toEqual([]);
    expect(templateSpawnClearanceIssues(baseRegistry, compiled).map(([path]) => path)).toEqual(['.spawns[0]']);
  });

  it('keeps military shambler spawns within camp authoring and preserves the shambler design', () => {
    const soldier = baseRegistry.actors.get('military_shambler')!;
    const templateSpawns = [...baseRegistry.templates.values()].flatMap((template) =>
      compileTemplate(baseRegistry, template)
        .spawns.filter(({ actor }) => actor === soldier.id)
        .map(() => template.id),
    );
    const layoutSpawns = [...baseRegistry.layouts.values()].flatMap((layout) =>
      layout.actors.some(({ type }) => type === soldier.id) ? [layout] : [],
    );
    const soldierSite = (id: string) => id.startsWith('camp_') || id.startsWith('crisis_hq');
    expect(templateSpawns.some((id) => id.startsWith('camp_'))).toBe(true);
    expect(templateSpawns.some((id) => id.startsWith('crisis_hq'))).toBe(true);
    expect(templateSpawns.every(soldierSite)).toBe(true);
    expect(layoutSpawns.length).toBeGreaterThan(0);
    expect(layoutSpawns.every((layout) => layout.buildings.some(({ template }) => template.startsWith('camp_')))).toBe(
      true,
    );

    const shambler = baseRegistry.actors.get('shambler')!;
    // Each type leaves its own severed parts.
    const sharedShamblerData = Object.fromEntries(
      Object.entries(shambler).filter(
        ([key]) => !['id', 'name', 'cause', 'loot', 'capability', 'severedItems'].includes(key),
      ),
    );
    expect(soldier).toMatchObject({ ...sharedShamblerData, authoredOnly: true });
    expect(soldier.loot).not.toBe(shambler.loot);
  });

  it('excludes authored-only kinds from ordinary settlement spawn weights', () => {
    const soldier = baseRegistry.actors.get('military_shambler')!;
    expect(ordinarySpawnWeights(baseRegistry).has(soldier.id)).toBe(false);
  });

  it('gives every actor kind only kit items its corpse can drop', () => {
    const dead = [...baseRegistry.actors.values()].flatMap((kind) => {
      const { context } = corpseLootPoint(kind.loot ?? '', 0, [0, 0, 0]);
      return reachableLootItems(kind.loot)
        .filter(({ item }) => lootTypeIssue(baseRegistry, item, context) !== undefined)
        .map(({ table, item }) => `${kind.id} → ${table} → ${item}`);
    });
    expect(dead).toEqual([]);
  });

  it('resolves spawn names against the day cycle of the last file that defines one', () => {
    const authored = rawBaseDayCycle.dayCycle;
    const modNoon = authored.noonGameTimeOfDay === '13:30' ? '14:30' : '13:30';
    const { registry } = buildRegistry([
      { source: 'base/dayCycle.json', data: { dayCycle: authored } },
      { source: 'mod/dayCycle.json', data: { dayCycle: { ...authored, noonGameTimeOfDay: modNoon } } },
    ]);
    expect(resolveSpawnTime(registry.dayCycle!, 'noon')).toBe(parseTimeOfDay(modNoon));
  });

  it('rejects sky keys that are out of cycle order or share an instant, naming the field', () => {
    const { keys } = rawBaseDayCycle.dayCycle;
    const swapped = [keys[0]!, keys[2]!, keys[1]!, ...keys.slice(3)];
    // The night's end and the dawn's start are one instant, which the blend cannot tell apart.
    const sharedInstant = keys.map((key, index) => (index === 3 ? { ...key, at: 1 } : key));
    // The last key at the dusk's end is the first key's instant a cycle later (nightfall).
    const wrapped = [...keys, { phase: 'dusk' as const, at: 1, look: 'day' as const }];
    const issuesFor = (candidate: typeof keys): string[] =>
      safeParse(DayCycleSchema, { ...rawBaseDayCycle.dayCycle, keys: candidate }).issues?.map((i) => i.message) ?? [];
    expect(issuesFor(swapped)).toContainEqual(expect.stringContaining('keys[2].at'));
    expect(issuesFor(sharedInstant)).toContainEqual(expect.stringContaining('keys[4].at'));
    expect(issuesFor(wrapped)).toContainEqual(expect.stringContaining(`keys[${keys.length}].at`));
  });

  it('rejects weather cloud-kind thresholds that fall instead of rising from fair to cloudy', () => {
    const { weather } = rawBaseDayCycle.dayCycle;
    const withThresholds = (fair: number, cloudy: number) => ({
      ...rawBaseDayCycle.dayCycle,
      weather: {
        ...weather,
        fair: { ...weather.fair, cloudiness: fair },
        cloudy: { ...weather.cloudy, cloudiness: cloudy },
      },
    });
    expect(safeParse(DayCycleSchema, withThresholds(0.2, 0.6)).success).toBe(true);
    expect(safeParse(DayCycleSchema, withThresholds(0.6, 0.2)).success).toBe(false);
  });

  it('rejects a look whose fog would end past the view radius in clear air, naming the look', () => {
    const { looks, weather } = rawBaseDayCycle.dayCycle;
    // At the view radius by default, so any clearing of the air pushes it past.
    const atRadius = {
      ...rawBaseDayCycle.dayCycle,
      looks: { ...looks, dawn: { ...looks.dawn, fogFar: 1 } },
      weather: { ...weather, fog: { ...weather.fog, farTighten: 0.5 } },
    };
    const issues = safeParse(DayCycleSchema, atRadius).issues?.map((i) => i.message) ?? [];
    expect(issues).toContainEqual(expect.stringContaining('looks.dawn.fogFar'));
  });

  it('keeps input instructions out of item descriptions', () => {
    const inputBindings = new BindingRegistry(INPUT_BINDINGS);
    const bindingLabels = [
      ...INPUT_BINDINGS.flatMap((binding) =>
        binding.defaults.map((_, index) => inputBindings.alternativeLabel(binding.id, index).split(' + ').at(-1)!),
      ),
      ...Object.values(baseRegistry.ui.get(fixtureIds.ui)!.screenText.pointerButtonLabels),
    ];
    const controlPatterns = [...new Set(bindingLabels)].map((label) => {
      const escaped = label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replaceAll(' ', '\\s+');
      if (CONTEXTUAL_KEY_LABEL.test(label)) {
        return new RegExp(`(?:${INPUT_GESTURE.source}\\s+|\\b(?:key|button)\\s+)${escaped}(?![\\p{L}\\p{N}])`, 'iu');
      }
      return new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'iu');
    });
    const buttonAliases = [LMB_ALIAS, RMB_ALIAS];
    const namesInput = (description: string) =>
      [...controlPatterns, ...buttonAliases].some((pattern) => pattern.test(description)) ||
      INPUT_GESTURE.test(description);
    expect(namesInput(`Hold ${inputBindings.label('firearm.reload')} to load`)).toBe(true);
    expect(namesInput(`${inputBindings.label('ui.main-menu-toggle')} key`)).toBe(true);
    expect(namesInput('LMB fires')).toBe(true);
    expect(namesInput('AR-pattern rifle')).toBe(false);
    expect(namesInput('A magazine that holds 30 rounds.')).toBe(false);
    const offenders = [...baseRegistry.items.values()].flatMap((item) =>
      item.description !== undefined && namesInput(item.description) ? [`${item.id}: ${item.description}`] : [],
    );
    expect(offenders).toEqual([]);
  });

  it('base content has no issues', () => {
    const { registry, issues } = baseBuild;
    expect(issues).toEqual([]);
    expect(registry.blocks[0]!.id).toBe('air');
    for (const id of ['grass', 'dirt', 'stone', 'sand']) {
      expect(registry.blockIds.has(id)).toBe(true);
    }
  });

  it('requires non-amalgam actor regions to match the anatomy keys exactly', () => {
    for (const [regionId, change] of [
      ['head', 'remove'],
      ['leftArmm', 'add'],
    ] as const) {
      expect(
        invalidActorRegionIssues('shambler', regionId, change).some(
          ({ message }) => message === 'actor region keys must match the model',
        ),
      ).toBe(true);
    }
  });

  it('requires unique ids within actor attack move lists', () => {
    const actorFile = base.find(({ source }) => source === 'enemies.json')!;
    const data = structuredClone(actorFile.data) as {
      actors: { id: string; attack: { moves: { id: string }[] } }[];
    };
    const {
      attack: { moves },
    } = data.actors.find(({ attack }) => attack.moves.length > 1)!;
    moves[1]!.id = moves[0]!.id;

    expect(
      validateContent({ source: actorFile.source, data }).some(
        ({ message }) => message === 'actor move ids must be unique',
      ),
    ).toBe(true);
  });

  it('rejects an acidSpit ability without tunables and tunables without the ability', () => {
    const actorFile = base.find(({ source }) => source === 'enemies.json')!;
    const issuesFor = (edit: (acid: { abilities: string[]; acidSpit?: unknown }) => void) => {
      const data = structuredClone(actorFile.data) as {
        actors: { id: string; abilities: string[]; acidSpit?: unknown }[];
      };
      edit(data.actors.find(({ id }) => id === 'acid_zombie')!);
      return validateContent({ source: actorFile.source, data }).map(({ message }) => message);
    };
    const mismatch = 'acidSpit tunables must match the acidSpit ability';

    expect(issuesFor(() => undefined)).not.toContain(mismatch);
    expect(
      issuesFor((acid) => {
        acid.acidSpit = undefined;
      }),
    ).toContain(mismatch);
    expect(
      issuesFor((acid) => {
        acid.abilities = [];
      }),
    ).toContain(mismatch);
  });

  it('keeps runner attack damage within the shambler damage ceilings', () => {
    const shambler = baseRegistry.actors.get('shambler')!;
    const runner = baseRegistry.actors.get('runner')!;
    type Actor = typeof shambler;
    type Move = NonNullable<Actor['attack']>['moves'][number];
    // Innate strength scales each strike, so the ceilings compare what each type actually deals.
    const damageOf = (actor: Actor) => (move: Move) => resolveBodyStrike(baseRegistry, move.strike, actor).damage;
    const highestShamblerDamage = Math.max(...shambler.attack!.moves.map(damageOf(shambler)));
    const weightedDamage = (actor: Actor) =>
      actor.attack!.moves.reduce((total, move) => total + damageOf(actor)(move) * move.weight, 0) /
      actor.attack!.moves.reduce((total, { weight }) => total + weight, 0);

    expect(runner.attack!.moves.length).toBeGreaterThan(0);
    expect(Math.max(...runner.attack!.moves.map(damageOf(runner)))).toBeLessThanOrEqual(highestShamblerDamage);
    expect(weightedDamage(runner)).toBeLessThanOrEqual(weightedDamage(shambler));
  });

  it('rejects negative and unknown bleeding region factors', () => {
    const body = baseRegistry.body.get('player')!;
    const withRegionFactor = (regionFactor: Record<string, number>) => ({
      ...body,
      bleeding: {
        ...body.bleeding,
        tiers: body.bleeding.tiers.map((tier) => (tier.id === 'arterial' ? { ...tier, regionFactor } : tier)),
      },
    });

    expect(validateContent({ source: 'body.json', data: { body: [withRegionFactor({ torso: -0.1 })] } })).not.toEqual(
      [],
    );
    expect(validateContent({ source: 'body.json', data: { body: [withRegionFactor({ chest: 1 })] } })).not.toEqual([]);
  });

  it('rejects a heartbeat sound that is missing or has more than one variant', () => {
    const body = baseRegistry.body.get('player')!;
    const [onlyVariant] = [...baseRegistry.sounds.values()][0]!.variants;
    const single = {
      ...[...baseRegistry.sounds.values()][0]!,
      id: 'heartbeat_fixture_single',
      variants: [onlyVariant],
    };
    const pair = { ...single, id: 'heartbeat_fixture_pair', variants: [onlyVariant, onlyVariant] };
    const events = [single.id, pair.id, 'heartbeat_fixture_absent'];
    const { issues } = buildRegistry([
      baseSounds,
      {
        source: 'heartbeat-fixture.json',
        data: {
          pools: [{ ...EXERTION_POOL_FIXTURE, id: body.resources.exertion }],
          sounds: [single, pair],
          wearSlots: [...baseRegistry.wearSlots.values()],
          body: events.map((event, index) => ({
            ...body,
            id: `heartbeat_fixture_${index}`,
            capability: undefined,
            heartbeat: { ...body.heartbeat, sounds: { slow: event, fast: single.id } },
          })),
        },
      },
    ]);

    expect(issues.filter(({ source }) => source === 'heartbeat-fixture.json').map(({ path }) => path)).toEqual([
      'body[1].heartbeat.sounds.slow',
      'body[2].heartbeat.sounds.slow',
    ]);
  });

  it('accepts a touch slot covering some regions only, and rejects one covering none', () => {
    const body = baseRegistry.body.get('player')!;
    const handSlot = body.touchFirst.hand;
    const withoutHandSlot = Object.fromEntries(
      Object.entries(body.coverage).map(([region, slots]) => [region, slots.filter((slot) => slot !== handSlot)]),
    );
    const messages = (candidate: typeof body) =>
      validateContent({ source: 'body.json', data: { body: [candidate] } }).map(({ message }) => message);

    expect(Object.values(body.coverage).some((slots) => !slots.includes(handSlot))).toBe(true);
    expect(messages(body)).toEqual([]);
    expect(messages({ ...body, coverage: withoutHandSlot as typeof body.coverage })).toEqual([
      expect.stringContaining('touchFirst.hand must name a slot that covers some region'),
    ]);
  });

  it('requires amalgam actor regions to match the manifest classes exactly', () => {
    for (const [regionId, change] of [
      ['member.leftLeg', 'remove'],
      ['member.leftArmm', 'add'],
    ] as const) {
      expect(
        invalidActorRegionIssues('amalgam', regionId, change).some(
          ({ message }) => message === 'actor region keys must match the model',
        ),
      ).toBe(true);
    }
  });

  it('rejects a non-positive firearms skill-zero handling value', () => {
    const source = base.find((file) => file.source === 'combat-policy.json')!;
    const data = structuredClone(source.data) as {
      combatPolicy: { firearms: { skillZeroHandling: { singleShot: { variance: number } } } }[];
    };
    data.combatPolicy[0]!.firearms.skillZeroHandling.singleShot.variance = 0;
    const { issues } = buildRegistry([{ source: source.source, data }]);
    expect(
      issues.some(
        ({ source: issueSource, path }) =>
          issueSource === source.source && path.endsWith('.firearms.skillZeroHandling.singleShot.variance'),
      ),
    ).toBe(true);
  });

  it('rejects skill curves that worsen their effect with practice or have no half-life', () => {
    const source = base.find((file) => file.source === 'combat-policy.json')!;
    interface Curve {
      expert: number;
      halfLifeLevels: number;
    }
    const data = structuredClone(source.data) as {
      combatPolicy: { firearms: { skills: Record<'reload' | 'rack' | 'readyMovement', Record<string, Curve>> } }[];
    };
    const { skills } = data.combatPolicy[0]!.firearms;
    // Reload time should fall and the ready gait should rise with practice; each curve here turns it around.
    skills.reload.firearmsCombat!.expert = 1.1;
    skills.readyMovement.firearmsCombat!.expert = 0.9;
    skills.rack.firearmsCombat!.halfLifeLevels = 0;
    const { issues } = buildRegistry([{ source: source.source, data }]);
    expect(issues.some(({ path }) => path.includes('.firearms.skills.reload'))).toBe(true);
    expect(issues.some(({ path }) => path.includes('.firearms.skills.readyMovement'))).toBe(true);
    expect(issues.some(({ path }) => path.includes('.firearms.skills.rack'))).toBe(true);
  });

  it('rejects invalid OU wobble tuning', () => {
    const source = base.find((file) => file.source === 'combat-policy.json')!;
    const data = structuredClone(source.data) as {
      combatPolicy: { firearms: Record<string, unknown> }[];
    };
    const { firearms } = data.combatPolicy[0]!;
    firearms.wobbleNoiseReversionRatePerSimSecond = 0;
    firearms.wobbleNoiseSigmaRadiansPerSqrtSecond = -0.01;
    firearms.wobbleNoiseSmoothingSimSeconds = 0;
    const { issues } = buildRegistry([{ source: source.source, data }]);

    expect(issues.some(({ path }) => path.endsWith('.firearms.wobbleNoiseReversionRatePerSimSecond'))).toBe(true);
    expect(issues.some(({ path }) => path.endsWith('.firearms.wobbleNoiseSigmaRadiansPerSqrtSecond'))).toBe(true);
    expect(issues.some(({ path }) => path.endsWith('.firearms.wobbleNoiseSmoothingSimSeconds'))).toBe(true);
  });

  it('rejects ranged mechanism tuning without case ejection or shot trace range', () => {
    const source = base.find((file) => file.source === 'ranged-tuning.json')!;
    const data = structuredClone(source.data) as { rangedTuning: Record<string, unknown>[] };
    Reflect.deleteProperty(data.rangedTuning[0]!, 'caseEjection');
    Reflect.deleteProperty(data.rangedTuning[0]!, 'shotTraceRangeBlocks');
    const { issues } = buildRegistry([{ source: source.source, data }]);
    expect(issues.some(({ path }) => path.endsWith('.caseEjection'))).toBe(true);
    expect(issues.some(({ path }) => path.endsWith('.shotTraceRangeBlocks'))).toBe(true);
  });

  it('rejects ammunition spread or firearm choke scale that is not authored', () => {
    // Both fields are required by the file schema, so parsing the two edited files finds them without a registry build.
    const files = structuredClone(base) as {
      source: string;
      data: { items?: { ammo?: Record<string, unknown>; firearm?: Record<string, unknown> }[] };
    }[];
    const ammunitionFile = files.find(({ data }) => data.items?.some((item) => item.ammo !== undefined))!;
    const firearmFile = files.find(({ data }) => data.items?.some((item) => item.firearm !== undefined))!;
    Reflect.deleteProperty(ammunitionFile.data.items!.find((item) => item.ammo !== undefined)!.ammo!, 'spreadDegrees');
    Reflect.deleteProperty(
      firearmFile.data.items!.find((item) => item.firearm !== undefined)!.firearm!,
      'pelletSpreadScale',
    );
    const issues = [...new Set([ammunitionFile, firearmFile])].flatMap(validateContent);
    expect(issues.some(({ path }) => path.endsWith('.ammo.spreadDegrees'))).toBe(true);
    expect(issues.some(({ path }) => path.endsWith('.firearm.pelletSpreadScale'))).toBe(true);
  });

  it('rejects firearm attachment effects without a per-shot wear', () => {
    const files = (
      structuredClone(base) as { source: string; data: { items?: { firearmAttachmentEffects?: object }[] } }[]
    ).filter(({ data }) => data.items);
    const attachment = files
      .flatMap((file) => file.data.items ?? [])
      .find((item) => item.firearmAttachmentEffects !== undefined);
    expect(attachment).toBeDefined();
    Reflect.deleteProperty(attachment!.firearmAttachmentEffects!, 'wearPerShot');
    const { issues } = buildRegistry(files);
    expect(issues.some(({ path }) => path.endsWith('.firearmAttachmentEffects.wearPerShot'))).toBe(true);
  });

  it('rejects an attachment whose model kind has effects but whose item authors none', () => {
    const data = {
      items: [
        {
          id: 'fixture_suppressor',
          name: 'Fixture suppressor',
          category: 'misc',
          weight: 1,
          size: [1, 2],
          model: 'fixture_suppressor',
        },
      ],
      models: [
        {
          id: 'fixture_suppressor',
          file: 'assets/models/fixture_suppressor.glb',
          gun: {
            attachment: {
              id: 'fixture-suppressor',
              kind: 'suppressor',
              mount: 'muzzle',
              mountFrame: { normal: [-1, 0, 0], up: [0, 1, 0] },
              properties: { noiseFactor: 0.25 },
            },
          },
        },
      ],
    };
    Object.assign(data.models[0]!, { collision: [{ min: [0, 0, 0], max: [1, 1, 1] }] });
    const { issues } = buildRegistry([{ source: 'effects-fixture.json', data }]);
    expect(issues.map(({ path }) => path)).toEqual(['items[0].firearmAttachmentEffects']);
  });

  it('rejects an item that lacks the handling time its kind needs', () => {
    type Raw = Record<string, unknown>;
    const at = (root: unknown, keys: string[]): unknown =>
      keys.reduce<unknown>((node, key) => (node as Raw | undefined)?.[key], root);
    // A dropped field is reported at its own path, except a food's rot fields, which are checked together on `.food`.
    // Rarest first, so a commoner field's drop cannot take the only item holding it.
    const drops: { field: string; reportedAt?: string }[] = [
      { field: 'food.poisonHealth', reportedAt: '.food' },
      { field: 'food.consumeSimSeconds' },
      { field: 'analgesic.takeSimSeconds' },
      { field: 'consumableSlot.swapSimSeconds' },
      { field: 'unpack.simSeconds' },
      { field: 'ammo.loadSimSeconds' },
      { field: 'ammo.stripSimSeconds' },
      { field: 'weapon.melee.contactFraction' },
      { field: 'weapon.melee.windupCapSimSeconds' },
      { field: 'firearm.roundLoadSimSeconds' },
      { field: 'firearm.handling.magazine' },
    ];
    // One build of the item files for all drops: each takes a distinct item that has the field, and each is reported by its own path.
    const files = (structuredClone(base) as { source: string; data: { items?: Raw[] } }[]).filter(
      ({ data }) => data.items,
    );
    const items = files.flatMap((file) => file.data.items ?? []);
    const used = new Set<Raw>();
    const dropped = drops.map(({ field, reportedAt }) => {
      const keys = field.split('.');
      const item = items.find((candidate) => !used.has(candidate) && at(candidate, keys) !== undefined);
      expect(item, field).toBeDefined();
      used.add(item!);
      Reflect.deleteProperty(at(item, keys.slice(0, -1)) as Raw, keys.at(-1)!);
      return reportedAt ?? `.${field}`;
    });
    const { issues } = buildRegistry(files);
    for (const path of dropped) {
      expect(
        issues.some((issue) => issue.path.endsWith(path)),
        path,
      ).toBe(true);
    }
  });

  it('rejects incomplete per-firearm skill-zero factors', () => {
    const issues = validateContent({
      source: 'fixture-firearm.json',
      data: {
        items: [
          firearmFixture({
            singleShot: { variance: 1, recoilKickScale: 1, recoilRecoveryScale: 1 },
          }),
        ],
      },
    });
    expect(issues.some(({ path }) => path.endsWith('.firearm.skillZeroHandling.automaticFollowup'))).toBe(true);
  });

  it('rejects a per-firearm skill-zero factor outside its supported range', () => {
    const issues = validateContent({
      source: 'fixture-firearm.json',
      data: {
        items: [
          firearmFixture({
            singleShot: { variance: 1, recoilKickScale: 101, recoilRecoveryScale: 1 },
            automaticFollowup: { variance: 1, recoilKickScale: 1, recoilRecoveryScale: 1 },
          }),
        ],
      },
    });
    expect(issues.some(({ path }) => path.endsWith('.firearm.skillZeroHandling.singleShot.recoilKickScale'))).toBe(
      true,
    );
  });

  it('rejects a negative configured light lure scale', () => {
    const sensesFile = base.find((file) => file.source === 'senses.json')!;
    const data = structuredClone(sensesFile.data) as { senses: { light: { lureRangeScale: number } }[] };
    data.senses[0]!.light.lureRangeScale = -1;

    const { issues } = buildRegistry([{ source: 'senses.json', data }]);
    expect(issues).toContainEqual(
      expect.objectContaining({ source: 'senses.json', path: 'senses[0].light.lureRangeScale' }),
    );
  });

  it('rejects an independent dispersion cone on a pump because pellets own the cone', () => {
    const source = 'pump-dispersion-fixture.json';
    const item = {
      id: 'fixture_pump',
      name: 'Fixture pump',
      category: 'weapon',
      weight: 1,
      size: [1, 1],
      firearm: {
        pump: true,
        recoilKickRadians: 0.01,
        dispersionRadians: 0.01,
        pelletSpreadScale: 1,
        shotSound: 'gunshot',
        rackSound: 'gunshot',
        rackForwardSound: 'gunshot',
        roundInsertSound: 'gunshot',
        caseDropSound: 'gunshot',
        handling: {},
        roundLoadSimSeconds: 1,
      },
    };
    const { issues } = buildRegistry([baseSounds, { source, data: { items: [item] } }]);
    expect(issues.map(({ path }) => path)).toContain('items[0].firearm.dispersionRadians');
    const { issues: zeroConeIssues } = buildRegistry([
      baseSounds,
      { source, data: { items: [{ ...item, firearm: { ...item.firearm, dispersionRadians: 0 } }] } },
    ]);
    expect(zeroConeIssues).toEqual([]);
  });

  it('requires a firearm dispersion cone while permitting a pump with no extra cone', () => {
    const source = 'firearm-dispersion-fixture.json';
    const item = {
      id: 'fixture_firearm',
      workInProgress: false,
      name: 'Fixture firearm',
      category: 'weapon',
      weight: 1,
      size: [1, 1],
      firearm: { recoilKickRadians: 0.01, pelletSpreadScale: 1, shotSound: 'gunshot', handling: {} },
    };
    const missing = validateContent({ source, data: { items: [item] } });
    expect(missing.map(({ path }) => path)).toContain('items[0].firearm.dispersionRadians');
    expect(
      validateContent({
        source,
        data: { items: [{ ...item, firearm: { ...item.firearm, dispersionRadians: 0 } }] },
      }),
    ).toEqual([]);
  });

  it('requires a suppressed shot sound on a firearm whose model can mount a suppressor', () => {
    const data = {
      items: [
        {
          id: 'fixture_gun',
          name: 'Fixture gun',
          category: 'weapon',
          weight: 1,
          size: [1, 1],
          model: 'fixture_gun',
          firearm: {
            recoilKickRadians: 0.01,
            dispersionRadians: 0,
            pelletSpreadScale: 1,
            shotSound: 'gunshot',
            rackSound: 'gunshot',
            handling: {},
          },
        },
        {
          id: 'fixture_suppressor',
          name: 'Fixture suppressor',
          category: 'misc',
          weight: 1,
          size: [1, 2],
          model: 'fixture_suppressor',
          firearmAttachmentEffects: {
            kind: 'suppressor',
            recoilReduction: 0.1,
            wearPerShot: 0.01,
            fitSkillLevel: 4,
            fitRefusal: "I can't fit this suppressor yet",
          },
        },
      ],
      models: [
        {
          id: 'fixture_gun',
          file: 'assets/models/fixture_gun.glb',
          gun: { compatibility: { 'barrel.muzzle.0': ['fixture-suppressor'] } },
        },
        {
          id: 'fixture_suppressor',
          file: 'assets/models/fixture_suppressor.glb',
          gun: {
            attachment: {
              id: 'fixture-suppressor',
              kind: 'suppressor',
              mount: 'muzzle',
              mountFrame: { normal: [-1, 0, 0], up: [0, 1, 0] },
              properties: { noiseFactor: 0.25 },
            },
          },
        },
      ],
    };
    for (const model of data.models) {
      Object.assign(model, { collision: [{ min: [0, 0, 0], max: [1, 1, 1] }] });
    }
    const source = 'suppressor-fixture.json';
    expect(buildRegistry([baseSounds, { source, data }]).issues).toContainEqual({
      source,
      path: 'items[0].firearm.suppressedShotSound',
      message: 'a suppressor-mountable firearm needs a suppressed shot sound',
    });

    const suppressed = structuredClone(data) as typeof data & {
      items: { firearm?: { suppressedShotSound?: string } }[];
    };
    suppressed.items[0]!.firearm!.suppressedShotSound = 'gunshot_m4_suppressed';
    expect(buildRegistry([baseSounds, { source, data: suppressed }]).issues).toEqual([]);
  });

  it.each([SKILL_LEVEL_MIN - 1, SKILL_LEVEL_MAX + 1])(
    'rejects recipe skill level %s outside the character scale',
    (level) => {
      const issues = validateContent({
        source: 'skill-level.json',
        data: {
          skills: [{ id: 'fixture_skill', name: 'Fixture skill' }],
          recipes: [
            {
              id: 'fixture_recipe',
              result: { item: 'rag', count: 1 },
              timeGameMinutes: 1,
              skills: Object.fromEntries([['crafting', level]]),
              qualities: {},
              components: [],
            },
          ],
        },
      });
      expect(issues.map(({ path }) => path)).toContain('recipes[0].skills.crafting');
    },
  );

  it('rejects disassembly fractions that extend beyond the character scale', () => {
    const issues = validateContent({
      source: 'skill-fractions.json',
      data: {
        items: [
          {
            id: 'fixture_tool',
            name: 'Fixture tool',
            category: 'tool',
            weight: 1,
            size: [1, 1],
            disassembly: {
              timeGameMinutes: 1,
              skill: 'crafting',
              yields: [
                {
                  item: 'rag',
                  count: 1,
                  fractions: Array.from({ length: SKILL_LEVEL_MAX + 2 }, (_, index) => index / (SKILL_LEVEL_MAX + 1)),
                  rounding: 'floor',
                },
              ],
            },
          },
        ],
      },
    });
    expect(issues.map(({ path }) => path)).toContain('items[0].disassembly.yields[0].fractions');
  });

  it('accepts restable furniture quality and rejects an out-of-range value', () => {
    const source = 'restable-furniture-fixture.json';
    const data: ContentFile = {
      furniture: [
        {
          id: 'fixture_chair',
          name: 'Chair',
          size: [1, 2, 1],
          color: '#123456',
          rest: { quality: 0.5 },
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
        },
        {
          id: 'fixture_sofa',
          name: 'Sofa',
          size: [4, 2, 2],
          color: '#654321',
          rest: { quality: 0.5, sleep: true },
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
        },
      ],
    };
    const accepted = buildRegistry([{ source, data }]);
    expect(accepted.issues).toEqual([]);
    expect(accepted.registry.furniture.has('fixture_chair')).toBe(true);
    expect(accepted.registry.furniture.has('fixture_sofa')).toBe(true);

    const invalid = structuredClone(data);
    invalid.furniture![0]!.rest!.quality = 1.5;
    const rejected = buildRegistry([{ source, data: invalid }]);
    expect(rejected.registry.furniture.has('fixture_chair')).toBe(false);
    expect(rejected.issues.length).toBeGreaterThan(0);
  });

  it('rejects movable furniture without an estimated mass', () => {
    const missingMass = buildContentRegistry([
      {
        source: 'missing-furniture-mass.json',
        data: {
          furniture: [
            {
              id: 'fixture_movable',
              name: 'Movable fixture',
              size: [1, 1, 1],
              color: '#123456',
              breach: fixtureBreach(),
              material: FIXTURE_MATERIAL,
            },
          ],
        },
      },
    ]);
    expect(missingMass.issues).toContainEqual({
      source: 'missing-furniture-mass.json',
      path: 'furniture[0].massKg',
      message: 'liftable furniture needs an estimated mass',
    });
  });

  it("checks a piece's take-apart yield references and admits exactly one take-apart route", () => {
    const source = 'take-apart-fixture.json';
    const takeApart = (item: string) => ({
      yield: {
        timeGameMinutes: 1,
        skill: 'crafting',
        yields: [{ item, count: 2, fractions: [0.5, 1], rounding: 'floor' }],
      },
    });
    const data = (route: object) => ({
      items: [{ id: 'fixture_offcut', name: 'Offcut', category: 'material', weight: 1, size: [1, 1] }],
      furniture: [
        {
          id: 'fixture_piece',
          name: 'Piece',
          size: [1, 1, 1],
          color: '#123456',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          takeApart: route,
        },
      ],
    });
    expect(buildRegistry([{ source, data: data(takeApart('fixture_offcut')) }]).issues).toEqual([]);
    expect(buildRegistry([{ source, data: data(takeApart('fixture_missing')) }]).issues).toContainEqual({
      source,
      path: 'furniture[0].takeApart.yield.yields[0].item',
      message: 'no item "fixture_missing"',
    });
    const bothRoutes = buildRegistry([
      { source, data: data({ ...takeApart('fixture_offcut'), parts: 'fixture_parts' }) },
    ]);
    expect(bothRoutes.registry.furniture.has('fixture_piece')).toBe(false);
    const neitherRoute = buildRegistry([{ source, data: data({}) }]);
    expect(neitherRoute.registry.furniture.has('fixture_piece')).toBe(false);
  });

  it('validates mandatory recovery tool qualities against tools and workstations while keeping unpack and yield modifiers handheld-only', () => {
    const source = 'recovery-qualities-fixture.json';
    const baseData = {
      items: [
        { id: 'fixture_part', name: 'Part', category: 'material', weight: 1, size: [1, 1], stack: 4 },
        {
          id: 'fixture_tool',
          name: 'Tool',
          category: 'tool',
          weight: 1,
          size: [1, 1],
          tool: { qualities: { screwing: 1 } },
        },
        {
          id: 'fixture_device',
          name: 'Device',
          category: 'misc',
          weight: 1,
          size: [1, 1],
          disassembly: {
            timeGameMinutes: 2,
            skill: 'crafting',
            qualities: { screwing: 1, clamping: 1 },
            yields: [
              {
                item: 'fixture_part',
                count: 1,
                fractions: [0.5, 1],
                rounding: 'floor',
                toolModifier: { quality: 'screwing', bonusByLevel: [0.25] },
              },
            ],
            liquidRecovery: {
              fractions: [0.5, 1],
              rounding: 'floor',
              toolModifier: { quality: 'screwing', bonusByLevel: [0.25] },
            },
          },
        },
        {
          id: 'fixture_pack',
          name: 'Pack',
          category: 'misc',
          weight: 1,
          size: [1, 1],
          unpack: { item: 'fixture_part', count: 1, simSeconds: 1, qualities: { screwing: 1 } },
        },
      ],
      furniture: [
        {
          id: 'fixture_bench',
          name: 'Bench',
          size: [1, 1, 1],
          color: '#123456',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          workstation: { id: 'fixture_bench', qualities: { clamping: 1 }, workFactorBonus: 0.1 },
          takeApart: {
            yield: {
              timeGameMinutes: 2,
              skill: 'crafting',
              qualities: { screwing: 1, clamping: 1 },
              yields: [
                {
                  item: 'fixture_part',
                  count: 1,
                  fractions: [0.5, 1],
                  rounding: 'floor',
                  toolModifier: { quality: 'screwing', bonusByLevel: [0.25] },
                },
              ],
            },
          },
        },
      ],
      boardings: [
        {
          id: 'fixture_boarding',
          name: 'Fixture boarding',
          fits: 'door',
          color: '#654321',
          thicknessBlocks: 0.1,
          boards: [{ from: 0, height: 1 }],
          takeApart: {
            timeGameMinutes: 2,
            skill: 'crafting',
            qualities: { screwing: 1, clamping: 1 },
            yields: [
              {
                item: 'fixture_part',
                count: 1,
                fractions: [0.5, 1],
                rounding: 'floor',
                toolModifier: { quality: 'screwing', bonusByLevel: [0.25] },
              },
            ],
          },
        },
      ],
    };
    expect(buildRegistry([{ source, data: baseData }]).issues).toEqual([]);

    const badItem = structuredClone(baseData);
    badItem.items[2]!.disassembly!.qualities = { welding: 1 } as never;
    expect(buildRegistry([{ source, data: badItem }]).issues).toContainEqual({
      source,
      path: 'items[2].disassembly.qualities.welding',
      message: 'no tool quality "welding"',
    });

    const badPiece = structuredClone(baseData);
    badPiece.furniture[0]!.takeApart!.yield!.qualities = { milling: 1 } as never;
    expect(buildRegistry([{ source, data: badPiece }]).issues).toContainEqual({
      source,
      path: 'furniture[0].takeApart.yield.qualities.milling',
      message: 'no tool quality "milling"',
    });

    const badBoarding = structuredClone(baseData);
    badBoarding.boardings[0]!.takeApart!.qualities = { forging: 1 } as never;
    expect(buildRegistry([{ source, data: badBoarding }]).issues).toContainEqual({
      source,
      path: 'boardings[0].takeApart.qualities.forging',
      message: 'no tool quality "forging"',
    });

    // Workstation-only quality (`clamping`) must be rejected by handheld-only consumers.
    const badUnpack = structuredClone(baseData);
    badUnpack.items[3]!.unpack!.qualities = { clamping: 1 } as never;
    expect(buildRegistry([{ source, data: badUnpack }]).issues).toContainEqual({
      source,
      path: 'items[3].unpack.qualities.clamping',
      message: 'no tool quality "clamping"',
    });

    const badItemModifier = structuredClone(baseData);
    badItemModifier.items[2]!.disassembly!.yields[0]!.toolModifier = { quality: 'clamping', bonusByLevel: [0.25] };
    expect(buildRegistry([{ source, data: badItemModifier }]).issues).toContainEqual({
      source,
      path: 'items[2].disassembly.yields[0].toolModifier.quality',
      message: 'no tool quality "clamping"',
    });

    const badLiquidModifier = structuredClone(baseData);
    badLiquidModifier.items[2]!.disassembly!.liquidRecovery!.toolModifier = {
      quality: 'clamping',
      bonusByLevel: [0.25],
    };
    expect(buildRegistry([{ source, data: badLiquidModifier }]).issues).toContainEqual({
      source,
      path: 'items[2].disassembly.liquidRecovery.toolModifier.quality',
      message: 'no tool quality "clamping"',
    });

    const badFurnitureModifier = structuredClone(baseData);
    badFurnitureModifier.furniture[0]!.takeApart!.yield!.yields[0]!.toolModifier = {
      quality: 'clamping',
      bonusByLevel: [0.25],
    };
    expect(buildRegistry([{ source, data: badFurnitureModifier }]).issues).toContainEqual({
      source,
      path: 'furniture[0].takeApart.yield.yields[0].toolModifier.quality',
      message: 'no tool quality "clamping"',
    });

    const badBoardingModifier = structuredClone(baseData);
    badBoardingModifier.boardings[0]!.takeApart!.yields[0]!.toolModifier = {
      quality: 'clamping',
      bonusByLevel: [0.25],
    };
    expect(buildRegistry([{ source, data: badBoardingModifier }]).issues).toContainEqual({
      source,
      path: 'boardings[0].takeApart.yields[0].toolModifier.quality',
      message: 'no tool quality "clamping"',
    });
  });

  it('keeps every sleep surface that is carried like a rug poorer than every fixed one', () => {
    const sleepers = [...baseRegistry.furniture.values()].filter((def) => def.rest?.sleep === true);
    const carried = sleepers.filter((def) => def.cover === true);
    const fixed = sleepers.filter((def) => def.cover !== true);
    expect(carried.length).toBeGreaterThan(0);
    expect(fixed.length).toBeGreaterThan(0);
    const bestCarried = Math.max(...carried.map((def) => def.rest!.quality));
    const worstFixed = Math.min(...fixed.map((def) => def.rest!.quality));
    expect(bestCarried).toBeLessThan(worstFixed);
  });

  it('rejects furniture shape boxes that leave the footprint on each axis', () => {
    const furniture = [
      {
        id: 'fixture_furniture_x',
        name: 'Fixture furniture',
        size: [1, 2, 1],
        color: '#123456',
        shape: [{ position: [0.5, 0.5, 0.25], size: [0.75, 0.5, 0.5] }],
        solidFill: 0.01,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
      },
      {
        id: 'fixture_furniture_y',
        name: 'Fixture furniture',
        size: [1, 2, 1],
        color: '#123456',
        shape: [{ position: [0.25, 1.5, 0.25], size: [0.5, 0.75, 0.5] }],
        solidFill: 0.01,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
      },
      {
        id: 'fixture_furniture_z',
        name: 'Fixture furniture',
        size: [1, 2, 1],
        color: '#123456',
        shape: [{ position: [0.25, 0.5, 0.5], size: [0.5, 0.5, 0.75] }],
        solidFill: 0.01,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
      },
    ];
    const issues = validateContent({ source: 'outside-furniture-shape.json', data: { furniture } });
    expect(issues.map(({ path }) => path)).toEqual(['furniture[0]', 'furniture[1]', 'furniture[2]']);
  });

  it('rejects a disassembly yield of its own input while accepting a distinct output', () => {
    const source = 'self-yield-fixture.json';
    const data: ContentFile = {
      items: [
        {
          id: 'fixture_input',
          workInProgress: false,
          name: 'Input part',
          category: 'tool',
          weight: 1,
          size: [1, 1],
          disassembly: {
            timeGameMinutes: gameMinutes(1),
            skill: 'crafting',
            yields: [{ item: 'fixture_input', count: 1, fractions: [0.5, 1], rounding: 'floor' }],
          },
        },
        {
          id: 'fixture_output',
          workInProgress: false,
          name: 'Output part',
          category: 'tool',
          weight: 1,
          size: [1, 1],
        },
      ],
    };
    const valid = structuredClone(data);
    valid.items![0]!.disassembly!.yields[0]!.item = 'fixture_output';
    const accepted = buildRegistry([{ source, data: valid }]);
    expect(accepted.issues).toEqual([]);
    expect(accepted.registry.items.has('fixture_input')).toBe(true);

    const rejected = buildRegistry([{ source, data }]);
    expect(rejected.issues).toContainEqual(
      expect.objectContaining({ source, path: 'items[0].disassembly.yields[0].item' }),
    );
    expect(rejected.registry.items.has('fixture_input')).toBe(false);
  });

  it('validates tool-quality references in disassembly yield modifiers', () => {
    const source = 'tool-quality-fixture.json';
    const { issues } = buildRegistry([
      {
        source,
        data: {
          items: [
            { id: 'fixture_output', name: 'Output', category: 'material', weight: 1, size: [1, 1] },
            {
              id: 'fixture_tool',
              name: 'Tool',
              category: 'tool',
              weight: 1,
              size: [1, 1],
              tool: { qualities: { shaping: 1 } },
              disassembly: {
                timeGameMinutes: 1,
                skill: 'crafting',
                yields: [
                  {
                    item: 'fixture_output',
                    count: 1,
                    fractions: [0.5, 1],
                    rounding: 'floor',
                    toolModifier: { quality: 'unknown_quality', bonusByLevel: [0.1] },
                  },
                ],
              },
            },
          ],
        },
      },
    ]);
    expect(issues).toContainEqual({
      source,
      path: 'items[1].disassembly.yields[0].toolModifier.quality',
      message: 'no tool quality "unknown_quality"',
    });
  });

  it('rejects books that teach a recipe absent from the merged registry', () => {
    const source = 'book-reference-fixture.json';
    const data: ContentFile = {
      items: [
        {
          id: 'book_reference_fixture',
          workInProgress: false,
          name: 'Fixture manual',
          category: 'book',
          weight: 1,
          size: [1, 1],
          book: { title: 'Fixture manual', recipes: ['missing_recipe'], readingGameMinutes: gameMinutes(1) },
        },
      ],
      recipes: [
        {
          id: 'fixture_recipe',
          category: 'fixture_category',
          tags: [],
          searchTerms: [],
          result: { item: 'book_reference_fixture', count: 1 },
          timeGameMinutes: gameMinutes(1),
          skills: {},
          qualities: {},
          components: [[{ item: 'book_reference_fixture', count: 1 }]],
        },
      ],
    };
    const result = buildRegistry([{ source, data }]);
    expect(result.issues).toContainEqual({
      source,
      path: 'items[0].book.recipes[0]',
      message: 'no recipe "missing_recipe"',
    });
    expect(result.registry.items.has('book_reference_fixture')).toBe(false);
  });

  it('rejects a site palette that names a missing block', () => {
    const source = 'site-generation-fixture.json';
    const data = structuredClone(base.find((file) => file.source === 'site-generation.json')!.data) as ContentFile;
    const entry = data.siteGeneration![0]!;
    entry.palette.terrain.rock = 'no_such_block';
    const { issues } = buildRegistry([{ source, data }]);
    expect(issues.map(({ path, message }) => `${path}: ${message}`)).toEqual(
      expect.arrayContaining(['siteGeneration[0].palette.terrain.rock: no block "no_such_block"']),
    );
  });

  it('rejects missing and liquid cover surfaces', () => {
    const files = structuredClone(base);
    const data = files.find((file) => file.source === 'site-generation.json')!.data as ContentFile;
    const entry = data.siteGeneration![0]!;
    for (const [id, surface] of [
      ['missing', 'no_such_block'],
      ['liquid', entry.palette.terrain.water],
    ] as const) {
      entry.vegetation.regionProfiles[id] = { density: 0, treeMix: ['young'], surface };
    }
    const paths = buildRegistry(files).issues.map(({ path }) => path);
    for (const id of ['missing', 'liquid']) {
      expect(paths).toContain(`siteGeneration[0].vegetation.regionProfiles.${id}.surface`);
    }
  });

  it('rejects a registry without site generation when a site palette is read', () => {
    const { registry } = buildRegistry([]);
    expect(() => sitePalette(registry)).toThrow('Missing site generation content');
  });

  it('rejects placement loot without a container and retains the same loot when a pocket exists', () => {
    const source = 'test/fixtures/content/loot-override-no-container.json';
    const data = JSON.parse(readFileSync(source, 'utf8')) as ContentFile;
    // Valid admission on both sides isolates the container-shape contract.
    const { lootContext } = data.templates![0]!;
    data.itemEconomy = [
      { id: data.items![0]!.id, usage: lootContext.usage, tiers: [lootContext.tier], notLoot: false },
    ];
    const rejected = buildRegistry([{ source, data }]);
    expect
      .soft(rejected.issues)
      .toEqual([{ source, path: 'templates[0].palette["Ω"].loot', message: 'has loot but no container to put it in' }]);
    expect.soft(rejected.registry.items.has('review_only_item')).toBe(false);
    // Only the container changes: shape/references and actual marked placement stay identical.
    const control = structuredClone(data);
    control.furniture![0]!.container = { pockets: [{ grid: [1, 1], handlingSimSeconds: simSeconds(1) }] };
    control.layouts = [
      {
        id: 'loot_fixture',
        lootContext,
        bounds: { x0: 0, z0: 0, x1: 16, z1: 16 },
        ground: 0,
        terrain: [],
        buildings: [{ template: 'shed', position: [0, 0, 0], rotation: 0 }],
        player: { position: [8, 0.5, 8], bearing: 0 },
        actors: [],
        woodlands: [],
        tracks: [],
      },
    ];
    const { registry, issues } = buildRegistry([{ source, data: control }]);
    expect(issues).toEqual([]);
    expect(checkReachability(registry).found.has('review_only_item')).toBe(true);
    const placement: Placement = {
      template: compileTemplate(registry, registry.templates.get('shed')!),
      origin: [0, 0, 0],
      turn: 0,
    };
    const spawned = furnitureSpawns(
      { seed: 1, registry },
      placedFurniture(placement),
      lootPointsOf(registry, 'fixture', placement, [0, 0]),
    ).find((piece) => piece.spec.type === 'review_pedestal')!;
    expect(spawned.loot.map((item) => item.type)).toEqual(['review_only_item']);
    const inventory = new Inventory(registry);
    const entity = inventory.furnish(spawned.spec, spawned.loot)!;
    expect(entity.pockets![0]!.map((placed) => placed.item.type)).toEqual(['review_only_item']);
  });

  it('registers the machete and Kabar as cutting melee tools and makes both findable', () => {
    const registry = baseRegistry;
    const machete = registry.items.get('machete')!;
    const kabar = registry.items.get('kabar')!;
    for (const [item, model] of [
      [machete, 'machete'],
      [kabar, 'kabar'],
    ] as const) {
      expect(item).toMatchObject({ category: 'tool', model, weapon: { melee: { type: 'cut' } } });
      expect(item.tool?.qualities.cutting).toBeGreaterThan(0);
    }
    for (const id of ['machete', 'kabar']) {
      expect(registry.loot.get('shed_tools')?.entries).toContainEqual({
        id,
        item: id,
        weight: 1,
        condition: [0.4, 1],
      });
    }
  });

  it('keeps player bodily cues out of actor-hearing noise', () => {
    const registry = baseRegistry;
    const steps = new Set(registry.blocks.flatMap(({ footsteps }) => (footsteps ? [footsteps.player] : [])));
    expect(steps.size).toBeGreaterThan(0);
    for (const id of ['player_nope', ...steps]) {
      const sound = registry.sounds.get(id)!;
      expect(sound.category, id).toBe('body');
      expect(sound.noise.enabled, id).toBe(false);
    }
  });

  it('validates optional per-sound wall tuning', () => {
    const sound = {
      id: 'fixture_wall_tuning',
      description: 'fixture wall tuning',
      variants: ['assets/audio/fixture.ogg'],
      gain: 0.7,
      pitchJitter: [1, 1],
      gainJitter: [1, 1],
      minIntervalSimSeconds: 0,
      category: 'world',
      noise: { enabled: false, radiusMetres: 1 },
      wall: { gain: 0.3, cutoffHz: 900 },
    };
    expect(validateContent({ source: 'fixture.json', data: { sounds: [sound] } })).toEqual([]);
    const invalid = validateContent({
      source: 'fixture.json',
      data: { sounds: [{ ...sound, wall: { gain: 1.1, cutoffHz: 0 } }] },
    });
    expect(invalid.map(({ path }) => path).sort()).toEqual(['sounds[0].wall.cutoffHz', 'sounds[0].wall.gain']);
  });

  it('validates the shambler search-duration range', () => {
    const actorPack = base.find(({ source }) => source === 'enemies.json')!;
    const data = structuredClone(actorPack.data) as {
      actors: Array<{ agent: { hearingModel: { searchSimSeconds: { min: number; max: number } } } }>;
    };
    data.actors[0]!.agent.hearingModel.searchSimSeconds = { min: 51, max: 50 };
    const issues = validateContent({ source: actorPack.source, data });
    expect(issues.map(({ message }) => message)).toContain('minimum search duration must not exceed maximum');
  });

  it('accepts an omitted inventory-management skill provider', () => {
    const withoutSkill = {
      ...baseRegistry,
      skills: new Map([...baseRegistry.skills].filter(([id]) => id !== fixtureIds.inventoryManagement)),
    };
    expect(requiredContentIssues(withoutSkill)).toEqual([]);
  });

  it('reports a missing fists melee class as a load error', () => {
    const withoutFists = {
      ...baseRegistry,
      meleeClasses: new Map([...baseRegistry.meleeClasses].filter(([id]) => id !== fixtureIds.unarmed)),
    };
    expect(requiredContentIssues(withoutFists)).toContainEqual({
      source: 'core content',
      path: 'meleeClasses',
      message: 'missing required capability "unarmed"',
    });
  });

  describe('default keys', () => {
    interface ControlRows {
      controls: { id: string; keys: { code: string; modifier?: string }[] }[];
    }
    // Control checks read only control rows, so the cases admit the controls file without the rest of base.
    const controlsFile = () => base.find(({ source }) => source === 'controls.json')!;
    const controlsIssues = (change: (rows: ControlRows['controls']) => void): string[] => {
      const file = controlsFile();
      const data = structuredClone(file.data) as ControlRows;
      change(data.controls);
      const built = buildRegistry([{ source: file.source, data }]);
      const baseSources = new Set(base.map(({ source }) => source));
      return [...built.issues, ...controlIssues(built.registry, built.origins, baseSources)].map(
        ({ message }) => message,
      );
    };

    it('accepts the base default keys', () => {
      expect(controlsIssues((rows) => rows.length)).toEqual([]);
    });

    it('refuses a controls row from a mod, since the game reads default keys from the base pack only', () => {
      const modRow = { id: 'mod.action', keys: [{ code: 'KeyJ' }] };
      const built = buildRegistry([controlsFile(), { source: 'mods/foo/controls.json', data: { controls: [modRow] } }]);
      const refused = controlIssues(built.registry, built.origins, new Set(base.map(({ source }) => source)));
      expect(refused.map(({ source }) => source)).toEqual(['mods/foo/controls.json']);
      expect(refused[0]?.message).toContain("mods can't yet");
    });

    it('reports an action left without a default key', () => {
      let removed = '';
      const messages = controlsIssues((rows) => {
        removed = rows.splice(0, 1)[0]!.id;
      });
      expect(messages).toContain(`action ${removed} has no default key`);
    });

    it('reports an action whose row has no keys once, as an action without a default key', () => {
      let emptied = '';
      const messages = controlsIssues((rows) => {
        emptied = rows[0]!.id;
        rows[0]!.keys = [];
      });
      expect(messages).toEqual([`action ${emptied} has no default key`]);
    });

    it('reports a default key for an unknown action', () => {
      expect(controlsIssues((rows) => rows.push({ id: 'movement.teleport', keys: [{ code: 'KeyZ' }] }))).toContain(
        'unknown action movement.teleport',
      );
    });

    it('reports an invalid key code', () => {
      expect(controlsIssues((rows) => rows[0]!.keys.splice(0, 1, { code: 'NotAKey' }))).toContain(
        'NotAKey: Unknown physical key',
      );
    });

    it.each(['ctrl', 'meta', 'alt'])('refuses the %s modifier in a default key', (modifier) => {
      const messages = controlsIssues((rows) => rows[0]!.keys.splice(0, 1, { code: 'KeyJ', modifier }));
      expect(messages.some((message) => message.startsWith(`${modifier}+KeyJ: `))).toBe(true);
    });

    it('reports default keys that conflict', () => {
      const messages = controlsIssues((rows) => {
        for (const row of rows) {
          row.keys = [{ code: 'KeyJ' }];
        }
      });
      expect(messages.some((message) => message.toLowerCase().includes('conflict'))).toBe(true);
    });
  });

  it('reports a missing day cycle as a load error', () => {
    expect(requiredContentIssues({ ...baseRegistry, dayCycle: undefined })).toContainEqual({
      source: 'core content',
      path: 'dayCycle',
      message: 'missing required day cycle',
    });
  });

  // Keep this registry minimal: the full base pack would cost a whole admission the override check does not read.
  it('lets a later file override a block without changing its runtime id', () => {
    const original = {
      source: 'base.json',
      data: { blocks: [{ id: 'grass', name: 'Grass', color: '#6b8e4e', solid: true }] },
    };
    const mod = {
      source: 'mod.json',
      data: { blocks: [{ id: 'grass', name: 'Dead grass', color: '#8a7a40', solid: true }] },
    };
    const before = buildRegistry([original]).registry;
    const after = buildRegistry([original, mod]).registry;
    expect(after.blockIds.get('grass')).toBe(before.blockIds.get('grass'));
    expect(after.blocks[after.blockIds.get('grass')!]!.name).toBe('Dead grass');
    expect(after.blocks.length).toBe(before.blocks.length);
  });

  it('reports mistakes and skips the broken file whole', () => {
    const bad = {
      source: 'bad.json',
      data: {
        blocks: [
          { id: 'Rock', name: 'Rock', color: 'grey', solid: true, hardnes: 3 },
          { id: 'ok', name: 'Fine', color: '#ffffff', solid: true },
          { id: 'ok', name: 'Again', color: '#ffffff', solid: true },
        ],
        items: [{ id: 'x', name: 'X', category: 'misc', weight: -1 }],
        lewt: [],
      },
    };
    const { registry, issues } = buildRegistry([bad]);
    expect(issues.map((i) => i.path).sort(compareCodeUnits)).toEqual([
      'blocks[0].color',
      'blocks[0].hardnes',
      'blocks[0].id',
      'items[0].size',
      'items[0].weight',
      'lewt',
    ]);
    expect(registry.blockIds.has('ok')).toBe(false);
  });

  it('requires sightCone on every actor type', () => {
    const missingCone = {
      source: 'missing-cone.json',
      data: {
        actors: [
          {
            id: 'missing_cone',
            name: 'Missing cone',
            regions: { head: 50, torso: 50, leftArm: 20, rightArm: 20, leftLeg: 20, rightLeg: 20 },
            speed: { wanderMetresPerSimSecond: 0.8, chaseMetresPerSimSecond: 2.5 },
            stepLength: 0.6,
            attack: {
              reach: 1,
              cooldownSimSeconds: 1.5,
              windupSimSeconds: 0.3,
              moves: [
                {
                  id: 'swipe',
                  weight: 1,
                  strike: baseRegistry.actors.get('shambler')!.bashStrike!,
                  hitRegions: [{ region: 'torso', weight: 1 }],
                },
              ],
            },
            dismember: { chance: 0.15, headOnKillChance: 0.25 },
            abilities: [],
            agent: { sight: 20, nightSight: 10, hearing: 1, hearingRange: { walk: 3, jog: 8, sprint: 15 } },
          },
        ],
      },
    };
    expect(validateContent(missingCone).map((issue) => issue.path)).toContain('actors[0].agent.sightCone');
  });

  it('requires stepLength on every actor type', () => {
    const missingStepLength = {
      source: 'missing-step-length.json',
      data: {
        actors: [
          {
            id: 'missing_step_length',
            name: 'Missing step length',
            regions: { head: 50, torso: 50, leftArm: 20, rightArm: 20, leftLeg: 20, rightLeg: 20 },
            speed: { wanderMetresPerSimSecond: 0.8, chaseMetresPerSimSecond: 2.5 },
            attack: {
              reach: 1,
              cooldownSimSeconds: 1.5,
              windupSimSeconds: 0.3,
              moves: [
                {
                  id: 'swipe',
                  weight: 1,
                  strike: baseRegistry.actors.get('shambler')!.bashStrike!,
                  hitRegions: [{ region: 'torso', weight: 1 }],
                },
              ],
            },
            dismember: { chance: 0.15, headOnKillChance: 0.25 },
            abilities: [],
            agent: {
              sight: 20,
              nightSight: 10,
              sightCone: 60,
              hearing: 1,
              hearingRange: { walk: 3, jog: 8, sprint: 15 },
            },
          },
        ],
      },
    };
    expect(validateContent(missingStepLength).map((issue) => issue.path)).toContain('actors[0].stepLength');
  });

  it('requires figureSeeds on every actor type but the amalgam, which must not define them', () => {
    const actorFile = base.find((file) => file.source === 'enemies.json')!;
    interface Authored {
      model: string;
      figureSeeds?: number[] | undefined;
    }
    const issuesAfter = (model: string, change: (actor: Authored) => void): string[] => {
      const data = structuredClone(actorFile.data) as { actors: Authored[] };
      change(data.actors.find((actor) => actor.model === model)!);
      return validateContent({ source: actorFile.source, data }).map((issue) => issue.path);
    };
    const seeded = (actor: Authored) => actor.figureSeeds!;

    expect(
      issuesAfter('humanoid', (actor) => {
        actor.figureSeeds = undefined;
      }),
    ).toContain('actors');
    expect(
      issuesAfter('humanoid', (actor) => {
        actor.figureSeeds = [];
      }),
    ).not.toEqual([]);
    expect(
      issuesAfter('humanoid', (actor) => {
        actor.figureSeeds = [seeded(actor)[0]!, seeded(actor)[0]!];
      }),
    ).not.toEqual([]);
    expect(
      issuesAfter('fused-mass', (actor) => {
        actor.figureSeeds = [1];
      }),
    ).not.toEqual([]);
  });

  it('reports a duplicate id within a file', () => {
    const block = { id: 'ok', material: FIXTURE_MATERIAL, name: 'Fine', color: '#ffffff', solid: true };
    const issues = validateContent({ source: 'dup.json', data: { blocks: [block, block] } });
    expect(issues).toEqual([{ source: 'dup.json', path: 'blocks[1].id', message: 'duplicate id "ok" in this file' }]);
  });

  it('creates every descriptor registry map even when its section has no definitions', () => {
    const { registry } = buildRegistry([]);
    const sections = CONTENT_SECTION_KEYS.filter((key) => key !== 'blocks');
    expect(sections.length).toBeGreaterThan(0);
    for (const section of sections) {
      expect(registry[section], section).toBeInstanceOf(Map);
    }
  });
});

describe('condition bands', () => {
  const baseRow = (base.find((file) => file.source === 'inventory.json')!.data as ContentFile).inventory![0]!;
  // The repair ceiling names one of the bands, so each case names its own last band.
  const withBands = (
    conditionBands: { from: number; word: string }[],
    repairCeiling = conditionBands.at(-1)?.word ?? baseRow.repairCeiling,
  ) =>
    buildRegistry([
      {
        source: 'bands.json',
        data: {
          inventory: [
            {
              ...baseRow,
              // Every band carries a blip colour; these cases are about bounds and words, so any valid one serves.
              conditionBands: conditionBands.map((band) => ({ color: '#808080', ...band })),
              repairCeiling,
            },
          ],
        },
      },
    ]).issues.map(({ path }) => path);

  it('refuses a repair ceiling that names no band', () => {
    expect(
      withBands(
        [
          { from: 0, word: 'a' },
          { from: 0.5, word: 'b' },
        ],
        'c',
      ),
    ).not.toEqual([]);
  });

  it("refuses a repair recipe's ceiling that names no band", () => {
    const stock = 'fixture_ceiling_stock';
    const issues = (ceiling: string) =>
      buildRegistry([
        {
          source: 'ceiling.json',
          data: {
            inventory: [baseRow],
            items: [{ id: stock, name: 'Fixture stock', category: 'material', size: [1, 1], weight: 1 }],
            recipeCategories: [{ id: 'fixture', label: 'Fixture', order: 0 }],
            recipes: [
              {
                id: 'fixture_ceiling_repair',
                category: 'fixture',
                tags: [],
                searchTerms: [],
                kind: 'repair',
                result: { item: stock, count: 1 },
                repair: { skill: 'crafting', amount: 0.2, perSkill: 0, ceiling },
                timeGameMinutes: 1,
                skills: {},
                qualities: {},
                components: [[{ item: stock, count: 1 }]],
              },
            ],
          },
        },
      ])
        .issues.filter(({ source }) => source === 'ceiling.json')
        .map(({ path }) => path);
    expect(issues('fixture_no_band').some((path) => path.endsWith('.repair.ceiling'))).toBe(true);
    expect(issues(baseRow.repairCeiling)).toEqual([]);
  });

  it('accepts bands that start at 0 and rise', () => {
    expect(
      withBands([
        { from: 0, word: 'a' },
        { from: 0.5, word: 'b' },
      ]),
    ).toEqual([]);
  });

  it.each([
    ['a gap below the first bound', [{ from: 0.2, word: 'a' }]],
    [
      'an overlap',
      [
        { from: 0, word: 'a' },
        { from: 0.5, word: 'b' },
        { from: 0.5, word: 'c' },
      ],
    ],
    [
      'unordered bounds',
      [
        { from: 0, word: 'a' },
        { from: 0.6, word: 'b' },
        { from: 0.3, word: 'c' },
      ],
    ],
    ['no bands', []],
  ])('rejects %s', (_label, bands) => {
    expect(withBands(bands)).not.toEqual([]);
  });
});

describe('content references', () => {
  it('admits bounded pile pockets and rejects geometry, missing capacity, split stockpiles and missing volume metadata', () => {
    const material = {
      id: 'fixture_pile_material',
      name: 'Pile material',
      category: 'misc',
      size: [1, 1],
      weight: 2,
      volumeCm3: 3,
    };
    const pocket = { layout: 'pile', handlingSimSeconds: 1 };
    const control = { stockpile: true, accepts: [material.id], maxVolumeCm3: 12, pockets: [pocket] };
    const build = (container: unknown, stock: unknown = material) =>
      buildRegistry([
        {
          source: 'pile-contract',
          data: {
            items: [
              stock,
              { id: 'fixture_pile_holder', name: 'Pile holder', category: 'misc', size: [1, 1], weight: 1, container },
            ],
          },
        },
      ]).issues;
    expect(build(control)).toEqual([]);
    for (const container of [
      { ...control, pockets: [{ ...pocket, grid: [1, 1] }] },
      { ...control, maxVolumeCm3: undefined },
      { ...control, pockets: [pocket, pocket] },
      { ...control, pockets: [{ grid: [1, 1], handlingSimSeconds: 1 }] },
    ]) {
      expect(build(container).length).toBeGreaterThan(0);
    }
    expect(build(control, { ...material, volumeCm3: undefined }).length).toBeGreaterThan(0);
  });

  it('uses the content container-width limit and requires a reason for wider pockets', () => {
    const content = {
      inventory: [
        {
          ...(base.find((file) => file.source === 'inventory.json')!.data as ContentFile).inventory![0],
          containerMaxWidthCells: 4,
        },
      ],
      items: [
        {
          id: 'fixture_at_limit',
          name: 'At limit',
          category: 'tool',
          weight: 1,
          size: [1, 1],
          container: { pockets: [{ grid: [4, 1], handlingSimSeconds: 1 }] },
        },
        {
          id: 'fixture_too_wide',
          name: 'Too wide',
          category: 'tool',
          weight: 1,
          size: [1, 1],
          container: { pockets: [{ grid: [5, 1], handlingSimSeconds: 1 }] },
        },
      ],
      furniture: [
        {
          id: 'fixture_wide_furniture',
          name: 'Too wide',
          size: [1, 1, 1],
          color: '#ffffff',
          container: { pockets: [{ grid: [5, 1], handlingSimSeconds: 1 }] },
        },
      ],
    };
    expect(buildRegistry([{ source: 'container-width.json', data: content }]).issues.map(({ path }) => path)).toEqual([
      'items[1].container.pockets[0].grid[0]',
      'furniture[0].container.pockets[0].grid[0]',
    ]);

    const exception = {
      inventory: content.inventory,
      furniture: [
        {
          ...content.furniture[0],
          container: { ...content.furniture[0]!.container, wideReason: 'This test needs a broader fixture.' },
        },
      ],
    };
    expect(buildRegistry([{ source: 'container-width-exception.json', data: exception }]).issues).toEqual([]);
  });

  it('bounds rigid pocket dimensions and total area, but leaves soft bags unbounded', () => {
    const item = (id: string, grids: number[][], rigid?: boolean) => ({
      id,
      name: id,
      category: 'tool',
      weight: 1,
      size: [2, 3],
      container: { rigid, pockets: grids.map((grid) => ({ grid, handlingSimSeconds: 1 })) },
    });
    const items = [
      item('fixture_rotated', [[3, 2]], true),
      item('fixture_long', [[4, 1]], true),
      item(
        'fixture_sum',
        [
          [2, 2],
          [2, 2],
        ],
        true,
      ),
      item('fixture_soft', [[4, 4]]),
      item('fixture_soft_explicit', [[4, 4]], false),
      item(
        'fixture_divided',
        [
          [2, 2],
          [1, 2],
        ],
        true,
      ),
    ];
    expect(buildRegistry([{ source: 'rigid.json', data: { items } }]).issues).toEqual([
      expect.objectContaining({ path: 'items[1].container.pockets' }),
      expect.objectContaining({ path: 'items[2].container.pockets' }),
    ]);
  });

  it('refuses placement loot whose table rolls a long gun that fits none of its pockets', () => {
    const gun = { id: 'fixture_long_gun', name: 'Long gun', category: 'weapon', weight: 1, size: [2, 9] };
    const lootContext = { usage: ['Residential'], tier: 'Tier1' };
    const locker = (grid: [number, number]) => ({
      inventory: (base.find((file) => file.source === 'inventory.json')!.data as ContentFile).inventory,
      items: [gun],
      // The locker's context admits the gun, which isolates the pocket-fit contract.
      itemEconomy: [{ id: gun.id, usage: lootContext.usage, tiers: [lootContext.tier], notLoot: false }],
      loot: [
        {
          id: 'fixture_guns',
          rolls: [1, 1],
          entries: [{ id: 'fixture_long_guns', table: 'fixture_long_guns', weight: 1 }],
        },
        { id: 'fixture_long_guns', rolls: [1, 1], entries: [{ id: gun.id, item: gun.id, weight: 1 }] },
      ],
      furniture: [
        {
          id: 'fixture_locker',
          name: 'Locker',
          size: [2, 4, 1],
          color: '#ffffff',
          container: { pockets: [{ grid, handlingSimSeconds: 1 }] },
        },
      ],
      templates: [
        {
          id: 'fixture_locker_template',
          lootContext,
          size: [2, 4, 1],
          palette: { L: { furniture: 'fixture_locker', loot: 'fixture_guns' } },
          layers: [['LL'], ['LL'], ['LL'], ['LL']],
        },
      ],
    });
    const [w, h] = gun.size as [number, number];
    expect(buildRegistry([{ source: 'locker.json', data: locker([h, w]) }]).issues).toEqual([]);
    expect(buildRegistry([{ source: 'locker.json', data: locker([h - 1, h - 1]) }]).issues).toContainEqual(
      expect.objectContaining({
        path: 'templates[0].palette["L"].loot',
        message: expect.stringContaining('fits no pocket'),
      }),
    );
  });

  it('refuses a footprint shorter than its model spans between grip and anchors', () => {
    // The refusal reads only the models and the player's cell size, so the models and inventory files are enough.
    const modelPack = base.filter(({ source }) => source.startsWith('models') || source === 'inventory.json');
    const modelRegistry = buildRegistry(modelPack).registry;
    const span = (id: string) => {
      const model = modelRegistry.models.get(id)!;
      const xs = [...Object.values(model.anchors ?? {}), ...(model.grip ? [model.grip.at] : [])].map(([x]) => x);
      return Math.max(...xs) - Math.min(...xs);
    };
    const longest = [...modelRegistry.models.keys()].sort((a, b) => span(b) - span(a))[0]!;
    const item = { id: 'fixture_stubby', name: 'Stubby', category: 'tool', weight: 1, size: [1, 1], model: longest };
    expect(buildRegistry([...modelPack, { source: 'stubby.json', data: { items: [item] } }]).issues).toContainEqual(
      expect.objectContaining({ source: 'stubby.json', path: 'items[0].size' }),
    );
  });

  const recipeDependencies = {
    source: 'recipe-component-items.json',
    data: {
      items: [
        { id: 'rag', name: 'Rag', category: 'material', weight: 1, size: [1, 1] },
        { id: 'nails', name: 'Nails', category: 'material', weight: 1, size: [1, 1] },
      ],
      skills: [{ id: 'crafting', capability: 'crafting', name: 'Crafting', training: { craftingTierOffset: 1 } }],
    },
  };

  const recipePack = {
    items: [
      {
        id: 'fixture_tool',
        name: 'Shaper',
        category: 'tool',
        weight: 1,
        size: [1, 1],
        tool: { qualities: Object.fromEntries([['custom_shaping', 1]]) },
        disassembly: {
          timeGameMinutes: 1,
          skill: 'crafting',
          yields: [{ item: 'rag', count: 1, fractions: [0.5, 1], rounding: 'floor' }],
        },
      },
    ],
    skills: [{ id: 'fixture_skill', name: 'Fixture skill' }],
    furniture: [
      {
        id: 'fixture_bench',
        name: 'Bench',
        size: [1, 1, 1],
        color: '#ffffff',
        workstation: {
          id: 'fixture_station',
          qualities: Object.fromEntries([
            ['custom_shaping', 2],
            ['fixture_sawing', 1],
          ]),
          workFactorBonus: 0.2,
        },
      },
      { id: 'fixture_plain_bench', name: 'Ordinary bench', size: [1, 1, 1], color: '#ffffff' },
    ],
    recipes: [
      {
        id: 'fixture_recipe',
        category: 'fixture_category',
        tags: [],
        searchTerms: [],
        result: { item: 'fixture_tool', count: 1 },
        timeGameMinutes: 2,
        skills: Object.fromEntries([['crafting', 0]]),
        qualities: Object.fromEntries([
          ['custom_shaping', 1],
          ['fixture_sawing', 1],
        ]),
        workstation: 'fixture_station',
        components: Array.from({ length: 10 }, () => [
          { item: 'rag', count: 1 },
          { item: 'nails', count: 1 },
        ]),
      },
    ],
  };

  // Skill tuning checks read only the given file's own skills.
  const craftingFile = () => base.find(({ source }) => source === 'crafting.json')!;
  const progressionFile = () => base.find(({ source }) => source === 'progression.json')!;

  it('rejects craftable content when the single crafting tier offset is missing', () => {
    const crafting = structuredClone(craftingFile().data) as {
      skills: { id: string; name: string; training?: unknown }[];
    };
    crafting.skills = crafting.skills.map(({ training, ...skill }) =>
      skill.id === 'crafting' ? skill : { ...skill, ...(training === undefined ? {} : { training }) },
    );
    const { issues } = buildRegistry([{ source: 'crafting.json', data: crafting }]);
    expect(
      issues.some((issue) => issue.source === 'crafting.json' && issue.message.includes('missing a training activity')),
    ).toBe(true);
  });

  it('rejects an inventory handling skill curve that leaves out a parameter', () => {
    const file = base.find(({ source }) => source === 'inventory.json')!;
    type Curve = Record<'expert' | 'halfLifeLevels', number>;
    const curveOf = (data: unknown) =>
      (data as { inventory: { handling: { skills: { inventoryManagement: Curve } } }[] }).inventory[0]!.handling.skills;
    for (const key of ['expert', 'halfLifeLevels'] as const) {
      const data = structuredClone(file.data);
      const { [key]: _omitted, ...rest } = curveOf(data).inventoryManagement;
      curveOf(data).inventoryManagement = rest as Curve;
      const { issues } = buildRegistry([{ source: 'inventory.json', data }]);
      expect(
        issues.some(({ path }) => path.includes('.handling.skills.inventoryManagement')),
        key,
      ).toBe(true);
    }
  });

  it('requires Inventory Management training to be untiered', () => {
    const baseActivity = baseRegistry.skills.get('inventory_management')?.training?.activities?.handling;
    expect(baseActivity?.practice).toBeDefined();
    expect(baseActivity?.tier).toBeUndefined();

    const progression = structuredClone(progressionFile().data) as {
      skills: { id: string; training?: { activities?: Record<string, { tier?: number }> } }[];
    };
    progression.skills.find(({ id }) => id === 'inventory_management')!.training!.activities!.handling!.tier = 1;
    const { issues } = buildRegistry([{ source: 'progression.json', data: progression }]);
    expect(issues.some((issue) => issue.message.includes('must be untiered'))).toBe(true);
  });

  it('requires a long-gun steadiness provider to practise its training activities', () => {
    const precision = {
      ...[...baseRegistry.skills.values()].find((skill) => skill.capability === 'longGunSteadiness')!,
      id: 'fixture_precision',
    };
    const firearms = baseRegistry.skills.get(fixtureIds.firearmsCombat)!;
    const source = (skills: unknown[]) => [{ source: 'fixture-steadiness', data: { skills } }];
    expect(buildRegistry(source([firearms, precision])).issues).toEqual([]);
    const { activities: _activities, ...training } = precision.training!;
    expect(buildRegistry(source([firearms, { ...precision, training }])).issues.length).toBeGreaterThan(0);
  });

  it('validates and merges a mod recipe/skill with declared IDs at exactly 1024 alternatives', () => {
    const { registry, issues } = buildRegistry([recipeDependencies, { source: 'recipe-mod.json', data: recipePack }]);
    expect(issues).toEqual([]);
    expect(registry.recipes.get('fixture_recipe')).toEqual({
      ...recipePack.recipes[0],
      timeGameMinutes: gameMinutes(recipePack.recipes[0]!.timeGameMinutes),
    });
    expect(registry.skills.get('fixture_skill')).toEqual(recipePack.skills[0]);
  });

  it('rejects a growing solid craft cycle even when its recipe offers a liquid alternative', () => {
    const source = {
      source: 'material-cycle-fixture.json',
      data: {
        liquids: [{ id: 'fixture_liquid', name: 'Fixture liquid', densityGramsPerMillilitre: 1 }],
        items: [
          {
            id: 'fixture_vessel',
            name: 'Fixture vessel',
            category: 'tool',
            weight: 1,
            size: [1, 1],
            vessel: { capacityMicrolitres: 10, accepts: ['fixture_liquid'], initialContents: { kind: 'empty' } },
          },
          { id: 'fixture_fabric', name: 'Fixture fabric', category: 'material', weight: 1, size: [1, 1] },
          {
            id: 'fixture_strip',
            name: 'Fixture strip',
            category: 'material',
            weight: 1,
            size: [1, 1],
            disassembly: {
              timeGameMinutes: 1,
              skill: 'crafting',
              yields: [{ item: 'fixture_fabric', count: 1, fractions: [0.5, 1], rounding: 'floor' }],
            },
          },
        ],
        skills: [
          {
            id: 'fixture_crafting',
            capability: 'crafting',
            name: 'Fixture crafting',
            training: { craftingTierOffset: 1 },
          },
        ],
        recipeCategories: [{ id: 'fixture_materials', label: 'Fixture materials', order: 1 }],
        recipes: [
          {
            id: 'fixture_cut_fabric',
            category: 'fixture_materials',
            tags: [],
            searchTerms: [],
            result: { item: 'fixture_strip', count: 2 },
            timeGameMinutes: 1,
            skills: Object.fromEntries([['crafting', 0]]),
            qualities: {},
            components: [
              [
                { item: 'fixture_fabric', count: 1 },
                { liquid: 'fixture_liquid', volumeMicrolitres: 2 },
              ],
            ],
          },
        ],
      },
    };
    expect(buildRegistry([source]).issues).toContainEqual(
      expect.objectContaining({
        source: source.source,
        message: expect.stringContaining('craft-and-take-apart cycle returns more material than it consumes:'),
      }),
    );
  });

  const materialCycleSource = (recovery: 'disassembly' | 'salvage' | 'unpack' | undefined, fasteners: number) => {
    const yields = [
      { item: 'fixture_material', count: 2 },
      ...(fasteners > 0 ? [{ item: 'fixture_fastener', count: 1 }] : []),
    ];
    return {
      source: 'material-stock-fixture.json',
      data: {
        items: [
          { id: 'fixture_material', name: 'Material', category: 'material', weight: 1, size: [1, 1], stack: 10 },
          { id: 'fixture_fastener', name: 'Fastener', category: 'material', weight: 1, size: [1, 1] },
          {
            id: 'fixture_assembly',
            name: 'Assembly',
            category: 'material',
            weight: 1,
            size: [1, 1],
            ...(recovery === 'disassembly'
              ? {
                  disassembly: {
                    timeGameMinutes: 1,
                    skill: 'crafting',
                    yields: yields.map((output) => ({ ...output, fractions: [0.5, 1], rounding: 'floor' })),
                  },
                }
              : {}),
            ...(recovery === 'salvage' ? { salvage: yields, salvageTimeGameMinutes: 1 } : {}),
            ...(recovery === 'unpack' ? { unpack: { ...yields[0]!, simSeconds: 1 } } : {}),
          },
        ],
        skills: [
          { id: 'fixture_crafting', capability: 'crafting', name: 'Crafting', training: { craftingTierOffset: 1 } },
        ],
        recipeCategories: [{ id: 'fixture_materials', label: 'Materials', order: 1 }],
        recipes: [
          {
            id: 'fixture_assemble',
            category: 'fixture_materials',
            tags: [],
            searchTerms: [],
            result: { item: 'fixture_assembly', count: 1 },
            timeGameMinutes: 1,
            skills: {},
            qualities: {},
            components: [
              [{ item: 'fixture_material', count: 1 }],
              ...(fasteners > 0 ? [[{ item: 'fixture_fastener', count: fasteners }]] : []),
            ],
          },
        ],
      },
    };
  };

  it('rejects a multi-input cycle that replenishes every input and gains one stock', () => {
    const { issues } = buildRegistry([materialCycleSource('disassembly', 1)]);
    expect(issues).toEqual([
      expect.objectContaining({
        source: 'material-stock-fixture.json',
        message: expect.stringContaining('craft-and-take-apart cycle returns more material than it consumes:'),
      }),
    ]);
  });

  it('accepts a loop that gains material but depletes fasteners even though it also produces fasteners', () => {
    expect(buildRegistry([materialCycleSource('disassembly', 2)]).issues).toEqual([]);
  });

  it.each([
    { returned: 2, gain: false },
    { returned: 3, gain: true },
  ])('checks joint recovery recipes at $returned returned per input', ({ returned, gain }) => {
    const source = materialCycleSource(undefined, 1);
    const recipe = source.data.recipes[0]!;
    source.data.recipes.push(
      ...['fixture_material', 'fixture_fastener'].map((item) => ({
        ...recipe,
        id: `fixture_recover_${item}`,
        result: { item, count: returned },
        components: [[{ item: 'fixture_assembly', count: 1 }]],
      })),
    );
    const { issues } = buildRegistry([source]);
    if (gain) {
      expect(issues).toEqual([
        expect.objectContaining({
          message: expect.stringContaining('craft-and-take-apart cycle returns more material than it consumes:'),
        }),
      ]);
    } else {
      expect(issues).toEqual([]);
    }
  });

  it.each(['salvage', 'unpack'] as const)('rejects a gainful recipe and %s cycle', (recovery) => {
    expect(buildRegistry([materialCycleSource(recovery, 0)]).issues).toEqual([
      expect.objectContaining({
        source: 'material-stock-fixture.json',
        message: expect.stringContaining('craft-and-take-apart cycle returns more material than it consumes:'),
      }),
    ]);
  });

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

  it.each([
    ['an unknown liquid', { liquid: 'fixture_absent' }, {}],
    ['a fill past its capacity', { capacityLitres: 1 }, { fuelLitres: 2 }],
    ['no fuel while switched on', {}, { fuelLitres: 0, enabled: true }],
    ['a tank and no filler to pour into', {}, { filler: undefined }],
  ])('refuses a generator with %s', (_label, tank, power) => {
    const device = [...baseRegistry.powerDevices.values()].find((entry) => entry.kind === 'generator' && entry.tank)!;
    const fuelled = [...baseRegistry.furniture.values()].find((entry) => entry.power?.device === device.id)!;
    const source = 'generator-tank-fixture.json';
    const data = {
      powerDevices: [{ ...device, id: 'fixture_tanked', tank: { ...(device as { tank: object }).tank, ...tank } }],
      furniture: [
        { ...fuelled, id: 'fixture_tanked_piece', power: { ...fuelled.power!, device: 'fixture_tanked', ...power } },
      ],
    };
    expect(buildRegistry([...base, { source, data }]).issues.filter((issue) => issue.source === source)).toHaveLength(
      1,
    );
  });

  it('refuses a filler on a piece that has no tank', () => {
    const piece = [...baseRegistry.furniture.values()].find((entry) => entry.power?.filler)!;
    const other = [...baseRegistry.powerDevices.values()].find((entry) => entry.kind === 'battery')!;
    const source = 'stray-filler-fixture.json';
    const data = {
      furniture: [
        { ...piece, id: 'fixture_stray_filler', power: { ...piece.power!, device: other.id, fuelLitres: 0 } },
      ],
    };
    expect(buildRegistry([...base, { source, data }]).issues.filter((issue) => issue.source === source)).toEqual([
      expect.objectContaining({ path: 'furniture[0].power.filler' }),
    ]);
  });

  it('refuses a recipe that builds a powered type which starts with fuel, so building never makes fuel', () => {
    const fuelled = [...baseRegistry.furniture.values()].find(({ power }) => (power?.fuelLitres ?? 0) > 0)!.id;
    const floodlight = base
      .flatMap(({ data }) => (data as { recipes?: { id: string }[] }).recipes ?? [])
      .find(({ id }) => id === 'build_floodlight')!;
    const recipe = { ...floodlight, id: 'fixture_build_fuelled', result: { entity: fuelled, count: 1 } };
    // The fixture lives in its own file, so its issues are told apart from the rest of the content's.
    const fixtureSource = 'fuelled-build-fixture.json';
    const baseline = buildRegistry(base).issues;
    const { issues } = buildRegistry([...base, { source: fixtureSource, data: { recipes: [recipe] } }]);
    expect(issues.filter((issue) => issue.source === fixtureSource)).toEqual([
      expect.objectContaining({
        path: 'recipes[0].result.entity',
        message: `builds "${fuelled}", whose type starts with fuel`,
      }),
    ]);
    expect(issues.filter((issue) => issue.source !== fixtureSource)).toEqual(baseline);
  });

  it('checks result, tool-quality and declared workstation references, not ordinary furniture IDs', () => {
    const data = {
      ...recipePack,
      recipes: [
        {
          ...recipePack.recipes[0]!,
          result: { item: 'missing_result', count: 1 },
          skills: { crafting: 0 },
          qualities: Object.fromEntries([
            ['custom_shaping', 1],
            ['missing_quality', 1],
          ]),
          workstation: 'fixture_plain_bench',
        },
      ],
    };
    const { registry, issues } = buildRegistry([recipeDependencies, { source: 'bad-recipe-mod.json', data }]);
    expect(issues.map(({ path, message }) => [path, message])).toEqual([
      ['recipes[0].result.item', 'no item "missing_result"'],
      ['recipes[0].qualities.missing_quality', 'no tool quality "missing_quality"'],
      ['recipes[0].workstation', 'no workstation "fixture_plain_bench"'],
    ]);
    expect(registry.recipes.has('fixture_recipe')).toBe(false);
    expect(registry.skills.has('fixture_skill')).toBe(false);
  });

  const fixture = {
    source: 'broken-reference.json',
    data: JSON.parse(readFileSync('test/fixtures/content/broken-reference.json', 'utf8')) as unknown,
  };
  const baseContent = (source: string) => base.find((file) => file.source === source)!.data as ContentFile;
  const actorSounds = {
    idle: 'shambler_idle',
    alert: 'shambler_alert',
    attack: 'shambler_attack',
    hurt: 'shambler_hurt',
  };
  const referenceDependencies = {
    source: 'reference-dependencies.json',
    data: {
      items: [{ id: 'fixture_non_battery', name: 'Not a battery', category: 'medical', weight: 1, size: [1, 1] }],
      skills: base.flatMap(({ data }) => (data as ContentFile).skills ?? []),
      sounds: baseContent('actors-sounds.json').sounds!.filter(({ id }) => Object.values(actorSounds).includes(id)),
    },
  };
  const paths = (issues: { path: string }[]) => issues.map((i) => i.path);

  it('requires a model material for an emissive modeled light', () => {
    const { issues } = buildRegistry([
      {
        source: 'emissive-light.json',
        data: {
          items: [
            {
              id: 'glowstick',
              name: 'Glowstick',
              category: 'light',
              weight: 1,
              size: [1, 1],
              model: 'glowstick',
              light: { radius: 1, seenFrom: 1, color: '#ffffff', intensity: 1, emissive: 1 },
            },
          ],
          models: [
            {
              id: 'glowstick',
              file: 'assets/models/glowstick.glb',
            },
          ],
        },
      },
    ]);

    expect(issues.some((issue) => issue.message === 'an emissive light model needs an emissive material')).toBe(true);
  });

  it('requires a held compass’s model to say where its display is, which way it faces and how its dial looks', () => {
    const displayIssues = (model: Record<string, unknown>) =>
      buildRegistry([
        {
          source: 'held-display.json',
          data: {
            items: [
              {
                id: 'fixture_compass',
                name: 'Fixture compass',
                category: 'tool',
                weight: 1,
                size: [1, 1],
                model: 'fixture_compass',
                heldDisplay: 'compass',
              },
            ],
            models: [{ id: 'fixture_compass', file: 'assets/models/compass.glb', ...model }],
          },
        },
      ]).issues.filter((issue) => issue.source === 'held-display.json');
    // biome-ignore lint/style/useNamingConvention: model anchors use content Ids.
    const needle = { anchors: { needle_mount: [0, 0.01, 0] } };
    const display = { at: [0, 0.01, 0], normal: [0, 1, 0], up: [0, 0, -1], size: [0.04, 0.04] };
    const dial = {
      face: 'plastic-white',
      ink: 'plastic-black',
      north: 'plastic-red',
      south: 'plastic-black',
      marks: ['N'],
      markHeight: 0.3,
      needleLength: 0.6,
      needleWidth: 0.2,
    };
    expect(displayIssues({ ...needle, dial }).map(({ message }) => message)).toEqual([
      'a held display needs a model with a display',
    ]);
    expect(displayIssues({ ...needle, display }).map(({ message }) => message)).toEqual([
      'a held compass needs a model with a dial',
    ]);
    expect(displayIssues({ ...needle, display, dial })).toEqual([]);
  });

  it.each([
    { salvage: false, disassembly: false },
    { salvage: true, disassembly: false },
    { salvage: false, disassembly: true },
    { salvage: true, disassembly: true },
  ])('does not infer recovery capabilities from a recipe: %j', ({ salvage, disassembly }) => {
    const { disassembly: composition, ...item } = structuredClone(recipePack.items[0]!);
    const data = {
      ...structuredClone(recipePack),
      items: [
        {
          ...item,
          ...(disassembly ? { disassembly: composition } : {}),
          ...(salvage ? { salvage: [{ item: 'nails', count: 1 }], salvageTimeGameMinutes: 1 } : {}),
        },
      ],
    };
    const { registry, issues } = buildRegistry([recipeDependencies, { source: 'recovery-recipe.json', data }]);
    expect(issues).toEqual([]);
    const result = registry.items.get(data.recipes[0]!.result.item)!;
    expect(Boolean(result.salvage)).toBe(salvage);
    expect(Boolean(result.disassembly)).toBe(disassembly);
  });

  it('reports a loot entry for a missing item, and drops the whole file', () => {
    const { registry, issues } = buildRegistry([fixture]);
    expect(issues).toEqual([
      { source: 'broken-reference.json', path: 'loot[0].entries[1].item', message: 'no item "golden_toilet"' },
    ]);
    expect(registry.items.has('fixture_trinket')).toBe(false);
    expect(registry.loot.has('fixture_drawer')).toBe(false);
  });

  it('drops files that relied on a dropped file', () => {
    const uses = {
      source: 'uses.json',
      data: {
        loot: [{ id: 'more', rolls: [1, 1], entries: [{ id: 'fixture_drawer', table: 'fixture_drawer', weight: 1 }] }],
      },
    };
    const retained = {
      source: 'retained-loot.json',
      data: {
        items: [{ id: 'retained_item', name: 'Retained', category: 'material', weight: 1, size: [1, 1] }],
        loot: [
          { id: 'retained_table', rolls: [1, 1], entries: [{ id: 'retained_item', item: 'retained_item', weight: 1 }] },
        ],
      },
    };
    const { registry, issues } = buildRegistry([fixture, uses, retained]);
    expect(issues.map((i) => i.source)).toEqual(['broken-reference.json', 'uses.json']);
    expect(registry.loot.has('more')).toBe(false);
    expect(registry.loot.has('retained_table')).toBe(true);
  });

  it('finds nested loot tables that loop', () => {
    const loop = {
      source: 'loop.json',
      data: {
        loot: [
          { id: 'a', rolls: [1, 1], entries: [{ id: 'b', table: 'b', weight: 1 }] },
          { id: 'b', rolls: [1, 1], entries: [{ id: 'a', table: 'a', weight: 1 }] },
        ],
      },
    };
    const { issues } = buildRegistry([loop]);
    expect(issues.map((i) => i.message)).toContain('nested tables loop: a → b → a');
  });

  it('requires search action noise to select a sound event with hearing noise', () => {
    const doorOpen = (base.find(({ source }) => source === 'structures-sounds.json')!.data as ContentFile).sounds!.find(
      ({ id }) => id === 'door_open',
    )!;
    const quietDoorOpen = { ...doorOpen, noise: { ...doorOpen.noise, enabled: false } };
    const quietPile = {
      source: 'quiet-pile.json',
      data: {
        furniture: [
          {
            id: 'fixture_quiet_pile',
            name: 'Fixture pile',
            size: [1, 1, 1],
            color: '#333333',
            searchNoise: { sound: 'door_open' },
          },
        ],
      },
    };
    const { issues } = buildRegistry([{ source: 'door-sound.json', data: { sounds: [quietDoorOpen] } }, quietPile]);
    expect(issues).toContainEqual({
      source: 'quiet-pile.json',
      path: 'furniture[0].searchNoise.sound',
      message: 'search sound must emit hearing noise',
    });
  });

  it('forbids ordinary salvage and recipes from producing authored Military-only supplies', () => {
    const military = militaryLootItems(baseRegistry);
    const baseFirearm = [...military]
      .map((id) => baseRegistry.items.get(id))
      .find((candidate) => candidate?.firearm !== undefined && candidate.model !== undefined);
    const baseCartridge = [...military]
      .map((id) => baseRegistry.items.get(id))
      .find((candidate) => candidate?.ammo !== undefined);
    const firearm = baseFirearm?.firearm;
    const firearmModel = baseFirearm?.model === undefined ? undefined : baseRegistry.models.get(baseFirearm.model);
    const ammo = baseCartridge?.ammo;
    if (firearm === undefined || firearmModel === undefined || ammo === undefined) {
      throw new Error('base content needs a magazine-fed firearm and matching cartridge for the fixture');
    }
    const item = 'fixture_rifle';
    const cartridge = 'fixture_cartridge';
    const armoury = {
      id: 'fixture_armoury',
      rolls: [1, 1],
      entries: [
        { id: item, item, weight: 1 },
        { id: cartridge, item: cartridge, weight: 1 },
      ],
    };
    const source = 'military-sources.json';
    const { issues } = buildRegistry([
      baseSounds,
      {
        source: 'military-fixture.json',
        data: {
          models: [
            {
              ...firearmModel,
              id: item,
              // The fixture registers no gun-part items, so its body parts name none.
              parts: Object.fromEntries(
                Object.entries(firearmModel.parts ?? {}).map(([id, { item: _item, ...part }]) => [id, part]),
              ),
              gun: { ...firearmModel.gun, attachments: [] },
            },
          ],
          items: [
            {
              id: item,
              name: 'Fixture rifle',
              category: 'weapon',
              size: [1, 1],
              firearm,
              model: item,
            },
            {
              id: cartridge,
              name: 'Fixture cartridge',
              category: 'material',
              weight: 1,
              size: [1, 1],
              ammo,
            },
          ],
          itemEconomy: [item, cartridge].map((id) => ({ id, usage: ['Military'], tiers: ['Tier2'], notLoot: false })),
        },
      },
      {
        source,
        data: {
          loot: [
            armoury,
            {
              id: 'fixture_shed_crate',
              rolls: [1, 1],
              entries: [
                { id: item, item, weight: 1 },
                { id: armoury.id, table: armoury.id, weight: 1 },
                { id: 'fixture_rag', item: 'fixture_rag', weight: 1 },
                { id: 'fixture_ammo_case', item: 'fixture_ammo_case', weight: 1 },
              ],
            },
            {
              id: 'fixture_ammo_crate',
              rolls: [1, 1],
              entries: [
                { id: item, item, weight: 1 },
                { id: armoury.id, table: armoury.id, weight: 1 },
              ],
            },
          ],
          skills: [{ id: 'fixture_crafting', name: 'Fixture crafting' }],
          items: [
            {
              id: 'fixture_scrap',
              name: 'Scrap',
              category: 'material',
              weight: 1,
              size: [1, 1],
              salvageTimeGameMinutes: gameMinutes(1),
              salvage: [{ item, count: 1 }],
            },
            {
              id: 'fixture_parts',
              name: 'Parts',
              category: 'material',
              weight: 1,
              size: [1, 1],
              disassembly: {
                timeGameMinutes: gameMinutes(1),
                skill: 'crafting',
                yields: [{ item, count: 1, fractions: [0.5, 1], rounding: 'floor' }],
              },
            },
            {
              id: 'fixture_ammo_case',
              name: 'Case',
              category: 'material',
              weight: 1,
              size: [1, 1],
              unpack: { item: 'fixture_box', count: 1, simSeconds: 1 },
            },
            {
              id: 'fixture_box',
              name: 'Box',
              category: 'material',
              weight: 1,
              size: [1, 1],
              unpack: { item: cartridge, count: 1, simSeconds: 1 },
              disassembly: {
                timeGameMinutes: gameMinutes(1),
                skill: 'crafting',
                yields: [{ item: 'fixture_rag', count: 1, fractions: [0.5, 1], rounding: 'floor' }],
              },
            },
            { id: 'fixture_rag', name: 'Rag', category: 'material', weight: 1, size: [1, 1] },
          ],
          itemEconomy: [
            ...['fixture_ammo_case', 'fixture_box'].map((id) => ({
              id,
              usage: ['Military'],
              tiers: ['Tier2'],
              notLoot: false,
            })),
            ...fixtureItemEconomy('fixture_scrap', 'fixture_parts', 'fixture_rag'),
          ],
          recipes: [
            {
              id: 'fixture_box_press',
              result: { item: 'fixture_box', count: 1 },
              timeGameMinutes: gameMinutes(1),
              components: [[{ item: 'fixture_rag', count: 1 }]],
              qualities: {},
              skills: {},
            },
          ],
        },
      },
    ]);
    const only = (id: string) => `"${id}" is military loot only`;
    expect(issues).toEqual([
      { source, path: 'items[0].salvage[0].item', message: `${only(item)}; salvage may not yield it` },
      { source, path: 'items[1].disassembly.yields[0].item', message: `${only(item)}; salvage may not yield it` },
      { source, path: 'recipes[0].result.item', message: `${only('fixture_box')}; no recipe may make it` },
    ]);
  });

  it('permits crafting and salvage of shared supplies even when Military is one authored usage', () => {
    const scrap = {
      id: 'fixture_scrap',
      name: 'Scrap',
      category: 'material',
      weight: 1,
      size: [1, 1],
      salvageTimeGameMinutes: 1,
      salvage: [{ item: 'fixture_shared', count: 1 }],
    };
    const shared = {
      id: 'fixture_shared',
      name: 'Shared',
      category: 'material',
      weight: 1,
      size: [1, 1],
      disassembly: {
        timeGameMinutes: 1,
        skill: 'crafting',
        yields: [{ item: scrap.id, count: 1, fractions: [0.5, 1], rounding: 'floor' }],
      },
    };
    const result = buildRegistry([
      {
        source: 'shared-fixture',
        data: {
          items: [scrap, shared],
          itemEconomy: [
            { id: scrap.id, usage: ['Residential'], tiers: ['Tier1'], notLoot: false },
            { id: shared.id, usage: ['Residential', 'Military'], tiers: ['Tier1'], notLoot: false },
          ],
          recipes: [
            {
              id: 'fixture_recipe',
              result: { item: shared.id, count: 1 },
              timeGameMinutes: 1,
              components: [[{ item: scrap.id, count: 1 }]],
              qualities: {},
              skills: {},
            },
          ],
        },
      },
    ]);
    expect(result.issues).toEqual([]);
    expect(result.registry.recipes.has('fixture_recipe')).toBe(true);
  });

  it('rejects a salvage list without an authored work time, and a work time without a salvage list', () => {
    const fields = { category: 'material', weight: 1, size: [1, 1] };
    const { issues } = buildRegistry([
      {
        source: 'salvage-time-fixture',
        data: {
          items: [
            { id: 'fixture_untimed', name: 'Untimed', ...fields, salvage: [{ item: 'fixture_bare', count: 1 }] },
            { id: 'fixture_orphan_time', name: 'Orphan', ...fields, salvageTimeGameMinutes: 1 },
            { id: 'fixture_bare', name: 'Bare', ...fields },
          ],
        },
      },
    ]);
    expect(issues.map(({ path }) => path)).toEqual([
      'items[0].salvageTimeGameMinutes',
      'items[1].salvageTimeGameMinutes',
    ]);
  });

  it('rejects initial recipe policy on a skill instead of silently retaining it', () => {
    const { issues } = buildRegistry([
      {
        source: 'starting-recipe-fixture',
        data: { skills: [{ id: 'fixture_skill', name: 'Fixture', startingRecipes: ['fixture_missing'] }] },
      },
    ]);
    expect(issues.map(({ path }) => path)).toEqual(['skills[0].startingRecipes']);
  });

  it('allows tables to hold candidates without becoming a second geography authority', () => {
    const source = 'military-site.json';
    const lootId = 'fixture_military_table';
    const furniture = {
      ...structuredClone(baseRegistry.furniture.get('crate')!),
      id: 'fixture_crate',
      material: FIXTURE_MATERIAL,
      takeApart: undefined,
    };
    const [width, height, depth] = furniture.size;
    const lootContext = { usage: ['Residential'], tier: 'Tier1' };
    const template = {
      id: 'fixture_nonmilitary_site',
      lootContext,
      size: [width, height, depth],
      palette: { C: { furniture: furniture.id, loot: lootId } },
      layers: Array.from({ length: height }, () => Array.from({ length: depth }, () => 'C'.repeat(width))),
    };
    const actor = structuredClone(baseRegistry.actors.get('shambler')!);
    actor.id = 'fixture_military_looter';
    actor.wearSlots = [];
    actor.footstepSound = undefined;
    actor.capability = undefined;
    actor.severedItems = {};
    actor.loot = lootId;
    const sounds = [...new Set([...Object.values(actor.sounds), ...Object.values(furniture.moveSounds!)])].map(
      (id) => baseRegistry.sounds.get(id)!,
    );
    const { quality, level } = actor.downed!.dismember;
    const result = buildRegistry([
      {
        source,
        data: {
          items: [
            {
              id: 'fixture_military_item',
              name: 'Fixture item',
              category: 'material',
              weight: 1,
              size: [1, 1],
            },
            { id: 'fixture_civil_item', name: 'Civil item', category: 'material', weight: 1, size: [1, 1] },
            {
              id: 'fixture_blade',
              name: 'Fixture blade',
              category: 'tool',
              weight: 1,
              size: [1, 1],
              tool: { qualities: { [quality]: level } },
            },
          ],
          itemEconomy: [
            { id: 'fixture_military_item', usage: ['Military'], tiers: ['Tier2'], notLoot: false },
            { id: 'fixture_civil_item', usage: lootContext.usage, tiers: [lootContext.tier], notLoot: false },
          ],
          // The table must still name one item the site admits, so the military candidate rides beside a civil one.
          loot: [
            {
              id: lootId,
              rolls: [1, 1],
              entries: [
                { id: 'fixture_military_item', item: 'fixture_military_item', weight: 1 },
                { id: 'fixture_civil_item', item: 'fixture_civil_item', weight: 1 },
              ],
            },
          ],
          furniture: [furniture],
          templates: [template],
          actors: [actor],
          actorFigures: fixtureActorFigures(actor),
          meleeClasses: [...new Set([actor.bashStrike!, ...actor.attack!.moves.map(({ strike }) => strike)])].map(
            (id) => baseRegistry.meleeClasses.get(id)!,
          ),
          sounds,
        },
      },
    ]);
    expect(result.issues).toEqual([]);
  });

  it('makes every military-only item reachable from the playtest layout', () => {
    const playtest = baseRegistry.layouts.get('playtest');
    if (playtest === undefined) {
      throw new Error('base content needs the playtest layout');
    }
    const registry = { ...baseRegistry, layouts: new Map([[playtest.id, playtest]]) };
    const { found } = checkReachability(registry);
    const military = [...militaryLootItems(registry)];
    expect(military.length).toBeGreaterThan(0);
    expect(military.filter((id) => !found.has(id))).toEqual([]);
  });

  it('checks furniture, actor and light references', () => {
    const mod = {
      source: 'mod.json',
      data: {
        furniture: [
          { id: 'safe', name: 'Safe', size: [1, 1, 1], color: '#333333' },
          {
            id: 'pry_door',
            name: 'Pry door',
            size: [1, 1, 1],
            color: '#333333',
            material: 'missing_material',
            door: {
              handlingSimSeconds: 0.4,
              methods: {
                pry: {
                  quality: 'prying',
                  level: 1,
                  strikeSound: 'lock_pry',
                  timeSimSeconds: 2,
                  skills: { mechanics: { expert: 0.5, halfLifeLevels: 4 } },
                  strikeIntervalSimSeconds: 1,
                },
              },
            },
          },
        ],
        actorFigures: fixtureActorFigures({ id: 'clerk', figureSeeds: [1] }),
        actors: [
          {
            id: 'clerk',
            name: 'Clerk',
            cause: 'a clerk',
            model: 'humanoid',
            wearSlots: ['fixture_missing_slot'],
            figureSeeds: [1],
            spawnWeight: 1,
            canJumpObstacles: true,
            jumpMetresPerSimSecond: 3,
            sounds: actorSounds,
            severedItems: {},
            severedImpulseScale: 1,
            severedSpurt: {
              droplets: 0,
              speedMetresPerRealSecond: 0,
              spreadFraction: 0,
              lifetimeRealSeconds: 0,
              partVelocityShare: 0,
            },
            regions: { head: 50, torso: 50, leftArm: 20, rightArm: 20, leftLeg: 20, rightLeg: 20 },
            stepLength: 0.6,
            eyeHeightMetres: 1.3,
            earHeightMetres: 1.3,
            chaseMotion: {
              swayDegrees: 25,
              swayIntervalSimSeconds: { min: 0.7, max: 1.1 },
              speedMultiplier: { min: 0.6, max: 1.2 },
              lurchSimSeconds: 1,
              stumbleChancePerSimSecond: 0.16,
              stumbleDurationSimSeconds: { min: 0.55, max: 0.75 },
              stumbleEaseSimSeconds: 0.2,
              stumbleSpeedFraction: 0.04,
              stumbleDecelerationMetresPerSimSecondSquared: 14,
            },
            attack: {
              reach: 1,
              grabBandMetres: 1.7,
              cooldownSimSeconds: 1.5,
              windupSimSeconds: 0.3,
              moves: [
                {
                  id: 'swipe',
                  motion: 'swing',
                  weight: 1,
                  strike: baseRegistry.actors.get('shambler')!.bashStrike!,
                  hitRegions: [{ region: 'torso', weight: 1 }],
                },
              ],
            },
            dismember: { chance: 0.15, headOnKillChance: 0.25 },
            deathFall: 'ragdoll',
            downed: {
              finishOff: { simSeconds: 3 },
              dismember: { simSeconds: 15, quality: 'missing_quality', level: 1 },
            },
            abilities: [],
            loot: 'till',
            speed: {
              ...baseRegistry.actors.get('shambler')!.speed,
              wanderMetresPerSimSecond: 0.8,
              chaseMetresPerSimSecond: 2.5,
            },
            motion: {
              bodyTurnDegreesPerSimSecond: 90,
              headTurnDegreesPerSimSecond: 120,
              movementAccelerationMetresPerSimSecondSquared: 4,
            },
            agent: {
              idleSound: baseRegistry.actors.get('shambler')!.agent!.idleSound,
              sight: 20,
              nightSight: 10,
              stimulusMemorySimSeconds: 1,
              spentLightMemorySimSeconds: 1,
              sightCone: 60,
              hordeSpacing: { innerMetres: 0.35, stepMetres: 0.38 },
              hordeStrayRadiusMetres: 6,
              hordeWanderLeashMetres: 18,
              hordeRiledSimSeconds: 180,
              hordeRiledNearMetres: 20,
              obstacleBashIntervalSimSeconds: { chase: 0, noise: 4, release: 0, investigate: 0 },
              hordeArrivalRadiusMetres: 30,
              hordeArrivalStallSimSeconds: 10,
              hordeArrivalProgressMetres: 0.5,
              hordeResistedBashHoldSimSeconds: 30,
              hearing: 1,
              hearingRange: { walk: 3, jog: 8, sprint: 15 },
              hearingModel: {
                farMultiplier: 2,
                bearingErrorRadians: 0.61,
                investigationDistanceMetres: 8,
                loudNoiseRadiusMetres: 10,
                hesitationSimSeconds: { min: 1, max: 1 },
                refusalSuspicionSimSeconds: 2,
                refusalLean: 0.75,
                alertCooldownSimSeconds: 10,
                chainRadiusMetres: 4,
                chainChance: 0.5,
                searchSimSeconds: { min: 40, max: 50 },
                searchRadiusMetres: 4,
                searchStrollSimSeconds: { min: 1, max: 3 },
              },
              wander: {
                obstacleWanderChance: 0.25,
                obstacleWanderDistanceMetres: 10,
                wayAroundReachMetres: 1.5,
                wayAroundMinGainFraction: 0.25,
                wayAroundProbeIntervalSimSeconds: 0.5,
                idleSimSeconds: { min: 3, max: 10 },
                strollSimSeconds: { min: 3, max: 12 },
                leashMetres: 12,
                lookIntervalSimSeconds: { min: 0.8, max: 1.8 },
                bodyLookArcDegrees: 150,
                headLookArcDegrees: 100,
              },
              speed: { backgroundStepMetres: 1 },
            },
          },
        ],
        meleeClasses: [baseRegistry.meleeClasses.get(baseRegistry.actors.get('shambler')!.bashStrike!)!],
        items: [
          {
            id: 'torch_lamp',
            name: 'Lamp',
            category: 'light',
            weight: 300,
            size: [1, 2],
            light: { radius: 5, seenFrom: 30, color: '#ffffff', intensity: 1 },
            consumableSlot: { accepts: ['fixture_non_battery'], drainPerGameHour: 1, swapSimSeconds: 1 },
          },
        ],
      },
    };
    expect(paths(buildRegistry([referenceDependencies, mod]).issues).sort(compareCodeUnits)).toEqual([
      'actors[0].downed.dismember.quality',
      'actors[0].loot',
      'actors[0].wearSlots[0]',
      'furniture[1].door.methods.pry.strikeSound',
      'furniture[1].material',
      'items[0].consumableSlot.accepts[0]',
    ]);
  });
});

const templateActorFile = base.find(({ source }) => source === 'enemies.json')!;
const templateShambler = {
  severedItems: {},
  ...Object.fromEntries(
    Object.entries(
      structuredClone(
        (templateActorFile.data as { actors: { id: string }[] }).actors.find(({ id }) => id === 'shambler')!,
      ),
    ).filter(([key]) => !['loot', 'severedItems', 'footstepSound', 'capability'].includes(key)),
  ),
  wearSlots: [],
};
const templateShamblerSoundIds = new Set(
  Object.values((templateShambler as { sounds?: Record<string, string> }).sounds ?? {}),
);
const templateSoundDefinitions = (
  base.find(({ source }) => source === 'actors-sounds.json')!.data as {
    sounds: { id: string }[];
  }
).sounds.filter(({ id }) => templateShamblerSoundIds.has(id));
const templateDismember = baseRegistry.actors.get('shambler')!.downed!.dismember;
const shamblerType = baseRegistry.actors.get('shambler')!;
const templateStrikes = [
  ...new Set([shamblerType.bashStrike!, ...shamblerType.attack!.moves.map(({ strike }) => strike)]),
].map((id) => baseRegistry.meleeClasses.get(id)!);
const templateBase = [
  {
    source: 'template-blocks.json',
    data: {
      blocks: [
        { id: 'brick', name: 'Brick', color: '#ffffff', solid: true },
        { id: 'planks', name: 'Planks', color: '#ffffff', solid: true },
        { id: 'window_frame', name: 'Window frame', color: '#ffffff', solid: true },
      ],
    },
  },
  {
    source: 'template-support.json',
    data: {
      furniture: [
        { id: 'fixture_door', name: 'Door', size: [1, 1, 1], color: '#7a5534' },
        { id: 'crate', name: 'Crate', size: [2, 2, 2], color: '#7a5534' },
      ],
      meleeClasses: templateStrikes,
      items: [
        {
          id: 'blade',
          name: 'Blade',
          category: 'tool',
          weight: 100,
          size: [1, 1],
          tool: { qualities: { [templateDismember.quality]: templateDismember.level } },
        },
      ],
    },
  },
  ...(templateSoundDefinitions.length > 0
    ? [{ source: 'template-sounds.json', data: { sounds: templateSoundDefinitions } }]
    : []),
  {
    source: 'template-enemies.json',
    data: {
      actors: [templateShambler],
      actorFigures: fixtureActorFigures(baseRegistry.actors.get('shambler')!),
    },
  },
];

describe('actor voice references', () => {
  const voiceSound = { ...templateSoundDefinitions[0]!, id: 'fixture_voice' };
  const voiced = (sounds: Record<string, string>) =>
    buildRegistry([
      ...templateBase.filter(({ source }) => source !== 'template-enemies.json'),
      { source: 'voice-sound.json', data: { sounds: [voiceSound] } },
      {
        source: 'voice-actor.json',
        data: {
          actors: [{ ...templateShambler, id: 'fixture_voiced', sounds }],
          actorFigures: fixtureActorFigures({
            ...baseRegistry.actors.get('shambler')!,
            id: 'fixture_voiced',
          }),
        },
      },
    ]).issues.map(({ path, message }) => `${path}: ${message}`);
  const voices = (attack: string) => ({
    idle: 'fixture_voice',
    alert: 'fixture_voice',
    attack,
    hurt: 'fixture_voice',
  });

  it('accepts an authored sound id as an actor voice, so a new voice needs content only', () => {
    expect(voiced(voices('fixture_voice'))).toEqual([]);
  });

  it('rejects an actor voice that names no sound', () => {
    expect(voiced(voices('fixture_missing_voice'))).toEqual([
      'actors[0].sounds.attack: no sound event "fixture_missing_voice"',
    ]);
  });
});

describe('templates', () => {
  const template = (layers: string[][], palette: Record<string, unknown>, size = [3, layers.length, 2]) => ({
    source: 'tpl.json',
    data: { templates: [{ id: 'hut', size, palette, layers }] },
  });
  /** The build's issues and validate's authoring issues together, as `validate` reports a template. */
  const checked = (sources: readonly { source: string; data: unknown }[]) => {
    const { registry, issues } = buildRegistry(sources);
    return [...issues, ...authoringIssues(registry)];
  };
  const check = (t: { source: string; data: unknown }) =>
    checked([...templateBase, t]).map((i) => `${i.path}: ${i.message}`);

  it('reports spatial template issues in the authoring checks, not the registry build', () => {
    const wall = ['#####', '#...#', '#...#', '#...#', '#####'];
    const sealed = {
      source: 'sealed-entrance.json',
      data: {
        templates: [
          {
            id: 'sealed_entrance',
            size: [5, 5, 5],
            palette: { '#': 'brick', '.': 'air' },
            layers: [
              ['#####', '#####', '#####', '#####', '#####'],
              wall,
              wall,
              wall,
              ['.....', '.....', '.....', '.....', '.....'],
            ],
            access: {
              ground: 'ground',
              entrance: [2.5, 1, 2.5],
              storeys: [{ id: 'ground', floor: 1 }],
              stairs: [],
            },
          },
        ],
      },
    };
    const { registry, issues } = buildRegistry([...templateBase, sealed]);
    expect(issues).toEqual([]);
    expect(authoringIssues(registry)).toContainEqual({
      source: 'sealed-entrance.json',
      path: 'templates[0].access.entrance',
      message: 'entrance must reach a standing opening at the footprint edge on the ground storey',
    });
  });

  it('keeps upright doors on template outer faces passable when opened', () => {
    const exteriorDoors = [...baseRegistry.templates.values()].flatMap((definition) => {
      const compiled = compileTemplate(baseRegistry, definition);
      const [width, , depth] = compiled.size;
      return compiled.pieces.filter((piece) => {
        const furniture = baseRegistry.furniture.get(piece.furniture)!;
        if (!furniture.door || furniture.door.hatch) {
          return false;
        }
        const [x, , z] = piece.pos;
        return x === 0 || z === 0 || x + piece.size[0] === width || z + piece.size[2] === depth;
      });
    });
    expect(exteriorDoors.length).toBeGreaterThan(0);
    for (const piece of exteriorDoors) {
      // A container front opens but keeps its body solid, sealing an exterior passage.
      expect(isBodyDoor(baseRegistry.furniture.get(piece.furniture)!), piece.furniture).toBe(false);
    }
  });

  it('leaves an open air cell beside every window-frame run', () => {
    const frameRuns = [...baseRegistry.templates.values()].flatMap((definition) => {
      const frame = Object.entries(definition.palette).find(([, value]) => value === 'window_frame')?.[0];
      if (frame === undefined) {
        return [];
      }
      const air = Object.entries(definition.palette).find(([, value]) => value === 'air')?.[0];
      expect(air, `${definition.id} window palette`).toBeDefined();
      if (air === undefined) {
        return [];
      }
      return windowFrameRuns(definition, frame).map((run) => ({ definition, run, air }));
    });
    expect(frameRuns.length).toBeGreaterThan(0);
    for (const { definition, run, air } of frameRuns) {
      expect(
        runHasAirOpening(definition, run, air),
        `${definition.id} window-frame run at layer ${run.y}, row ${run.z}`,
      ).toBe(true);
    }
  });

  it('accepts a well-formed template', () => {
    const t = template(
      [
        ['###', '#.#'],
        ['#D#', '#.#'],
      ],
      { '#': 'brick', '.': 'air', D: { furniture: 'fixture_door' } },
    );
    const doors = {
      source: 'doors.json',
      data: {
        furniture: [
          {
            id: 'fixture_door',
            name: 'Door',
            size: [1, 1, 1],
            color: '#7a5534',
            door: {
              methods: {},
              handlingSimSeconds: 0.5,
            },
          },
        ],
      },
    };
    expect(buildRegistry([...templateBase, doors, t]).issues).toEqual([]);
  });

  it('validates optional windows on template spawn markers', () => {
    const issues = check(
      template(
        [
          ['FFZ', 'FFA'],
          ['FFB', 'FF.'],
        ],
        {
          '.': 'air',
          F: { furniture: 'crate', window: { fromGameTimeOfDay: 'dusk' } },
          Z: { spawn: 'shambler', window: { fromGameTimeOfDay: 'dusk', toGameTimeOfDay: '06:30' } },
          A: { spawn: 'shambler', window: { fromGameTimeOfDay: 'sunset' } },
          B: { spawn: 'shambler', window: { fromGameTimeOfDay: 'dusk', toGameTimeOfDay: 'dusk' } },
        },
        [3, 2, 2],
      ),
    );
    expect(issues).toEqual(
      expect.arrayContaining([
        expect.stringContaining('from and to must differ'),
        expect.stringContaining('window" only goes with "spawn'),
      ]),
    );
    expect(issues.some((issue) => issue.includes('palette["A"]'))).toBe(true);
    expect(issues.some((issue) => issue.includes('palette["Z"]'))).toBe(false);
  });

  it('reports open floor-course wall cells without flagging doors or window frames', () => {
    const palette = {
      '#': 'brick',
      p: 'planks',
      '.': 'air',
      D: { furniture: 'fixture_door' },
      w: 'window_frame',
    };
    const valid = template(
      [
        ['###', '###', '###'],
        ['D#w', '#p#', '###'],
        ['###', '###', '###'],
      ],
      palette,
      [3, 3, 3],
    );
    expect(check(valid)).toEqual([]);

    const broken = structuredClone(valid);
    broken.data.templates[0]!.layers[1]![0] = 'D.w';
    expect(check(broken)).toContain(
      'templates[0].layers[1]: has an open exterior cell between matching "brick" wall courses',
    );
  });

  it('checks layer sizes and that characters are in the palette', () => {
    expect(check(template([['###', '#?#'], ['##']], { '#': 'brick' }))).toEqual([
      'templates[0].layers[0][1]: "?" is not in the palette',
      'templates[0].layers[1]: has 1 rows; size[2] is 2',
      'templates[0].layers[1][0]: has 2 cells; size[0] is 3',
    ]);
  });

  it('checks palette references', () => {
    const t = template([['abc', 'abc']], {
      a: 'unobtainium',
      b: { spawn: 'ghost' },
      c: { furniture: 'throne', loot: 'hoard' },
    });
    expect(check(t)).toEqual([
      'templates[0].palette["a"]: no block "unobtainium"',
      'templates[0].palette["b"].spawn: no actor type "ghost"',
      'templates[0].palette["c"].furniture: no furniture "throne"',
      'templates[0].palette["c"].loot: no loot table "hoard"',
    ]);
  });

  it('requires a solid host behind every wall mount in its palette facing', () => {
    const plaques = {
      source: 'wall-mount-fixture.json',
      data: {
        furniture: [
          {
            id: 'fixture_plaque',
            name: 'Fixture plaque',
            size: [1, 1, 1],
            color: '#99794c',
            mount: 'wall',
            solid: false,
            shape: [{ position: [0, 0, 0.875], size: [1, 1, 0.125] }],
          },
        ],
      },
    };
    for (const [facing, rows] of [
      ['n', ['...', '.P.', '.#.']],
      ['e', ['...', '#P.', '...']],
      ['s', ['.#.', '.P.', '...']],
      ['w', ['...', '.P#', '...']],
    ] as const) {
      const t = template(
        [[...rows]],
        { '.': 'air', '#': 'brick', P: { furniture: 'fixture_plaque', facing } },
        [3, 1, 3],
      );
      expect(buildRegistry([...templateBase, plaques, t]).issues).toEqual([]);
      t.data.templates[0]!.palette['#'] = 'air';
      expect(buildRegistry([...templateBase, plaques, t]).issues).toContainEqual({
        source: t.source,
        path: 'templates[0].palette["P"].furniture',
        message: 'wall mount at [1, 0, 1] needs a solid block behind its back face',
      });
    }
    expect(
      validateContent({
        source: plaques.source,
        data: { furniture: [{ ...plaques.data.furniture[0], mount: 'floor' }] },
      }),
    ).toContainEqual(expect.objectContaining({ path: 'furniture[0].mount' }));
  });

  it('requires a solid host behind every cell of a wide wall mount, not only its anchor', () => {
    const boards = {
      source: 'wide-wall-mount-fixture.json',
      data: {
        furniture: [
          {
            id: 'fixture_board',
            name: 'Fixture board',
            size: [3, 1, 1],
            color: '#2f3d33',
            mount: 'wall',
            solid: false,
            shape: [{ position: [0, 0, 0.875], size: [3, 1, 0.125] }],
          },
        ],
      },
    };
    const backed = (wall: string) =>
      template(
        [['BBB', wall]],
        { '.': 'air', '#': 'brick', B: { furniture: 'fixture_board', facing: 'n' } },
        [3, 1, 2],
      );
    expect(buildRegistry([...templateBase, boards, backed('###')]).issues).toEqual([]);
    const gap = backed('##.');
    expect(buildRegistry([...templateBase, boards, gap]).issues).toContainEqual({
      source: gap.source,
      path: 'templates[0].palette["B"].furniture',
      message: 'wall mount at [2, 0, 0] needs a solid block behind its back face',
    });
  });

  it('requires a solid host above every ceiling mount', () => {
    const lamps = {
      source: 'ceiling-mount-fixture.json',
      data: {
        furniture: [
          {
            id: 'fixture_lamp',
            name: 'Fixture lamp',
            size: [1, 1, 1],
            color: '#e7e2d2',
            mount: 'ceiling',
            solid: false,
            shape: [{ position: [0.4, 0.5, 0.4], size: [0.2, 0.5, 0.2] }],
          },
        ],
      },
    };
    const t = template([['.L.'], ['.#.']], { '.': 'air', '#': 'brick', L: { furniture: 'fixture_lamp' } }, [3, 2, 1]);
    expect(buildRegistry([...templateBase, lamps, t]).issues).toEqual([]);
    t.data.templates[0]!.palette['#'] = 'air';
    expect(buildRegistry([...templateBase, lamps, t]).issues).toContainEqual({
      source: t.source,
      path: 'templates[0].palette["L"].furniture',
      message: 'ceiling mount at [1, 0, 0] needs a solid block above it',
    });
  });

  it('needs every furniture mark to belong to a whole piece', () => {
    // A 2-wide crate marked on one cell only.
    const t = template([['C..', '...']], { C: { furniture: 'crate' }, '.': 'air' }, [3, 1, 2]);
    expect(check(t)).toEqual([
      'templates[0].palette["C"].furniture: the piece at [0, 0, 0] needs 2 × 2 × 2 cells marked "C"',
    ]);
  });

  it('explains a bad palette entry', () => {
    const t = template([['a']], { a: { furniture: 'crate', chance: 2 } }, [1, 1, 1]);
    expect(check(t)).toEqual([
      'templates[0].palette["a"].chance: must be 0 to 1',
      'templates[0].palette["a"]: "chance" only goes with "spawn"',
    ]);
  });
});

describe('content', () => {
  it('turns block colours into bytes', () => {
    const { registry } = buildRegistry([
      { source: 'a', data: { blocks: [{ id: 'r', name: 'R', color: '#ff8001', solid: true }] } },
    ]);
    expect([...blockColors(registry)]).toEqual([0, 0, 0, 255, 128, 1]);
  });

  it('turns block patterns into ids, none when omitted', () => {
    const { registry, issues } = buildRegistry([
      {
        source: 'a',
        data: {
          blocks: [
            { id: 'b', name: 'B', color: '#ffffff', solid: true, pattern: 'brick' },
            { id: 'p', name: 'P', color: '#ffffff', solid: true },
            { id: 'n', name: 'N', color: '#ffffff', solid: true, pattern: 'noise' },
          ],
        },
      },
    ]);
    expect(issues).toEqual([]);
    expect([...blockPatterns(registry)]).toEqual([
      0,
      BLOCK_PATTERNS.indexOf('brick'),
      0,
      BLOCK_PATTERNS.indexOf('noise'),
    ]);
  });

  it('rejects held-display capabilities without a renderer', () => {
    const items = ['watch', 'map'].map((heldDisplay, index) => ({
      id: `unrendered_display_${index}`,
      workInProgress: false,
      name: 'Unrendered display',
      category: 'material',
      weight: 1,
      size: [1, 1],
      heldDisplay,
    }));
    const issues = validateContent({ source: 'held-display-fixture.json', data: { items } });
    expect(issues.map(({ path }) => path)).toEqual(['items[0].heldDisplay', 'items[1].heldDisplay']);
  });

  it('reports an unknown block pattern like any other content error', () => {
    const issues = validateContent({
      source: 'a.json',
      data: {
        blocks: [{ id: 'x', material: FIXTURE_MATERIAL, name: 'X', color: '#ffffff', solid: true, pattern: 'marble' }],
      },
    });
    expect(issues.map((i) => i.path)).toEqual(['blocks[0].pattern']);
  });

  it('feeds registry camo overrides into the compiled chunk shader uniforms', () => {
    expect(() => camoShaderConfig([])).not.toThrow();
    const camo = baseRegistry.blocks.find(({ pattern }) => pattern === 'camo')!;
    const baseBlocks = base.find(({ source }) => source === 'manufactured-blocks.json')!;
    const palette = ['#123456', '#234567', '#345678', '#456789'] as const;
    const { registry, issues } = buildRegistry([
      baseBlocks,
      base.find(({ source }) => source === 'block-materials.json')!,
      base.find(({ source }) => source === 'buoyancy.json')!,
      base.find(({ source }) => source === 'materials-items.json')!,
      base.find(({ source }) => source === 'models-materials.json')!,
      baseSounds,
      {
        source: 'mod-camo.json',
        data: { blocks: [{ ...camo, color: '#56789a', patternPalette: palette, patternWashout: 0.37 }] },
      },
    ]);
    expect(issues).toEqual([]);
    const meshes = new ChunkMeshes(0.5, registry);
    const shader = {
      uniforms: {},
      vertexShader: ShaderLib.lambert.vertexShader,
      fragmentShader: ShaderLib.lambert.fragmentShader,
    } as WebGLProgramParametersWithUniforms;
    meshes.material.onBeforeCompile(shader, {} as WebGLRenderer);
    const paletteInput = shader.uniforms.uCamoPalette!.value as Float32Array;
    const colors: number[][] = [];
    for (let offset = 0; offset < paletteInput.length; offset += 3) {
      colors.push(Array.from(paletteInput.subarray(offset, offset + 3)));
    }
    expect(colors).toEqual(
      [
        [18 / 255, 52 / 255, 86 / 255],
        [35 / 255, 69 / 255, 103 / 255],
        [52 / 255, 86 / 255, 120 / 255],
        [69 / 255, 103 / 255, 137 / 255],
      ].map((color) => color.map(Math.fround)),
    );
    expect(shader.uniforms.uCamoWashout!.value).toBe(0.37);
    expect((shader.uniforms.uCamoBaseColor!.value as Vector3).toArray()).toEqual([86 / 255, 120 / 255, 154 / 255]);
  });

  it('rejects camo blocks with missing shader settings or a conflicting second palette', () => {
    const camo = baseRegistry.blocks.find(({ pattern }) => pattern === 'camo')!;
    const { patternPalette: _palette, ...withoutPalette } = camo;
    const noPalette = { ...withoutPalette, id: 'test_camo_no_palette' };
    const { patternWashout: _washout, ...withoutWashout } = camo;
    const noWashout = { ...withoutWashout, id: 'test_camo_no_washout' };
    const baseBlocks = base.find(({ source }) => source === 'manufactured-blocks.json')!;
    const issues = buildRegistry([
      baseBlocks,
      base.find(({ source }) => source === 'block-materials.json')!,
      baseSounds,
      {
        source: 'camo-contract.json',
        data: {
          blocks: [
            noPalette,
            noWashout,
            { ...camo, id: 'test_camo_palette_variant', patternPalette: ['#123456', '#123456', '#123456', '#123456'] },
            { ...camo, id: 'test_camo_washout_variant', patternWashout: 0.1 },
          ],
        },
      },
    ]).issues.filter(({ source }) => source === 'camo-contract.json');
    expect(issues).toHaveLength(4);
    expect(new Set(issues.map(({ path }) => path.split('.').at(-1)))).toEqual(
      new Set(['patternPalette', 'patternWashout']),
    );
    expect(
      issues.filter(({ path }) => ['blocks[2].patternPalette', 'blocks[3].patternWashout'].includes(path)),
    ).toHaveLength(2);
  });

  it('gives every base block a known pattern', () => {
    const patterns = blockPatterns(baseRegistry);
    expect(patterns).toHaveLength(baseRegistry.blocks.length);
    for (const [index, block] of baseRegistry.blocks.entries()) {
      expect(BLOCK_PATTERNS[patterns[index]!], block.id).toBeDefined();
    }
  });

  it('reports a figure whose model, joint anchor, arm or leg rig part or pivot is missing, or whose view shoulder is misplaced', () => {
    const figuresFile = base.find(({ source }) => source === 'figures-player.json')!;
    interface Part {
      model: string;
      joint: string;
      joints: Record<string, string>;
      clavicle: { model: string };
    }
    interface Rig {
      fore: { parts: string[]; pivot: string };
      hand: { parts: string[]; pivot: string };
      shoulderFromEye: [number, number, number];
    }
    const player = (figuresFile.data as { figures: Record<string, unknown>[] }).figures[0]!;
    const body = player.body as Part;
    const limbs = player.limbs as Record<string, Part>;
    const rig = player.armRig as Rig;
    const legRig = player.legRig as { shin: { part: string; pivot: string } };
    // One build for all fixture figures; each fixture breaks one reference, at its own path.
    const figures = [
      { body: { ...body, model: 'fixture_missing_model' } },
      { body: { ...body, joints: { ...body.joints, leftHip: 'fixture_missing_anchor' } } },
      { limbs: { ...limbs, rightArm: { ...limbs.rightArm!, joint: 'fixture_missing_anchor' } } },
      { armRig: { ...rig, fore: { ...rig.fore, parts: [...rig.fore.parts, 'fixture_missing_part'] } } },
      { armRig: { ...rig, hand: { ...rig.hand, pivot: 'fixture_missing_anchor' } } },
      {
        armRig: { ...rig, shoulderFromEye: [-rig.shoulderFromEye[0], rig.shoulderFromEye[1], rig.shoulderFromEye[2]] },
      },
      { legRig: { ...legRig, shin: { ...legRig.shin, part: 'fixture_missing_part' } } },
    ].map((change, index) => ({
      ...player,
      ...change,
      attachmentFrames: {},
      id: `fixture_figure_${index}`,
      capability: undefined,
    }));
    // Only the models the figure row names: the full base pack would cost a whole admission the check does not read.
    const mountedModels = Object.values(player.armRig as Record<string, { mount?: { model: string } }>).flatMap(
      (segment) => segment.mount?.model ?? [],
    );
    const figureModelIds = new Set([
      body.model,
      body.clavicle.model,
      ...Object.values(limbs).map(({ model }) => model),
      ...mountedModels,
    ]);
    const models = base.flatMap(
      ({ data }) => (data as { models?: { id: string }[] }).models?.filter(({ id }) => figureModelIds.has(id)) ?? [],
    );
    expect(models.map(({ id }) => id).sort()).toEqual([...figureModelIds].sort());
    const paths = buildContentRegistry([
      {
        source: 'figure-models.json',
        data: { models: models.map((model) => ({ ...model, itemPresentation: undefined })) },
      },
      { source: figuresFile.source, data: { figures: [player, ...figures] } },
    ]).issues.map(({ path }) => path);
    // Both arms share the arm rig and both legs the leg rig, so a broken rig name is reported once per limb.
    expect(paths).toEqual([
      'figures[1].body.model',
      'figures[2].body.joints.leftHip',
      'figures[3].limbs.rightArm.joint',
      `figures[4].armRig.fore.parts[${rig.fore.parts.length}]`,
      `figures[4].armRig.fore.parts[${rig.fore.parts.length}]`,
      'figures[5].armRig.hand.pivot',
      'figures[5].armRig.hand.pivot',
      'figures[6].armRig.shoulderFromEye',
      'figures[7].legRig.shin.part',
      'figures[7].legRig.shin.part',
    ]);
  });

  it('reports a body-point margin wider than the player body it is anchored in', () => {
    const figuresFile = base.find(({ source }) => source === 'figures-player.json')!;
    const playerFile = base.find(({ source }) => source === 'player.json')!;
    const figure = (figuresFile.data as { figures: Record<string, unknown>[] }).figures[0]!;
    const [player] = (playerFile.data as { player: { halfWidth: number }[] }).player;
    const clearance = figure.clearanceMetres as Record<string, number>;
    const paths = buildContentRegistry([
      playerFile,
      {
        source: figuresFile.source,
        data: { figures: [{ ...figure, clearanceMetres: { ...clearance, eye: player!.halfWidth } }] },
      },
    ]).issues.map(({ path }) => path);
    expect(paths.filter((path) => path.includes('clearanceMetres'))).toEqual(['figures[0].clearanceMetres.eye']);
  });

  it('reports an arm-model part that turns with no arm rig segment, or with more than one', () => {
    const figuresFile = base.find(({ source }) => source === 'figures-player.json')!;
    type Rig = Record<string, { parts: string[]; mount?: { model: string } }>;
    interface Model {
      id: string;
      parts: Record<string, unknown>;
    }
    const player = (figuresFile.data as { figures: Record<string, unknown>[] }).figures[0]!;
    const { body, limbs } = player as {
      body: { model: string; clavicle: { model: string } };
      limbs: Record<string, { model: string }>;
    };
    const baseModels = base.flatMap(({ data }) => (data as { models?: Model[] }).models ?? []);
    const modelOf = (id: string) => baseModels.find((model) => model.id === id)!;
    // The fixture arms keep the player arm's anchors, which the rest of the row names, and own every part name.
    const playerArm = modelOf(limbs.rightArm!.model);
    const [partShape] = Object.values(playerArm.parts);
    const playerRig = player.armRig as Rig;
    // A segment drawn from its own model keeps that model's parts; the rule checks each model's parts on their own.
    const armSegments = ARM_SEGMENTS.filter((segment) => playerRig[segment]!.mount === undefined);
    const segmentModels = ARM_SEGMENTS.flatMap((segment) => playerRig[segment]!.mount?.model ?? []);
    const segmentParts = Object.fromEntries(armSegments.map((segment) => [segment, `fixture_${segment}`]));
    const fixtureArm = (id: string, parts: string[]) => ({
      ...playerArm,
      id,
      parts: Object.fromEntries(parts.map((part) => [part, partShape])),
    });
    const rig = {
      ...playerRig,
      ...Object.fromEntries(
        armSegments.map((segment) => [segment, { ...playerRig[segment], parts: [segmentParts[segment]] }]),
      ),
    };
    const [firstSegment, lastSegment] = [armSegments[0]!, armSegments.at(-1)!];
    const armed = (model: string) => ({
      ...limbs,
      leftArm: { ...limbs.leftArm, model },
      rightArm: { ...limbs.rightArm, model },
    });
    const figures = [
      { limbs: armed('fixture_arm'), armRig: rig },
      { limbs: armed('fixture_arm_strapped'), armRig: rig },
      {
        limbs: armed('fixture_arm'),
        armRig: {
          ...rig,
          [lastSegment]: { ...rig[lastSegment], parts: [segmentParts[lastSegment], segmentParts[firstSegment]] },
        },
      },
    ].map((change, index) => ({ ...player, ...change, id: `fixture_figure_${index}`, capability: undefined }));
    const otherModelIds = new Set([
      body.model,
      body.clavicle.model,
      limbs.leftLeg!.model,
      limbs.rightLeg!.model,
      ...segmentModels,
    ]);
    const models = [
      ...[...otherModelIds].map(modelOf),
      fixtureArm('fixture_arm', Object.values(segmentParts)),
      fixtureArm('fixture_arm_strapped', [...Object.values(segmentParts), 'fixture_strap']),
    ];
    const paths = buildRegistry([
      { source: 'figure-models.json', data: { models } },
      { source: figuresFile.source, data: { figures } },
    ]).issues.map(({ path }) => path);
    // The first figure hangs every part once and stays clean, so each report below comes from the coverage rule.
    expect(paths).toEqual([
      'figures[1].limbs.leftArm.model',
      'figures[1].limbs.rightArm.model',
      `figures[2].armRig.${lastSegment}.parts[1]`,
    ]);
  });

  it('reports a two-handed firearm without authored hands, a seat left of the eye and a palm not square to its fingers', () => {
    const firearmsFile = base.find(({ source }) => source === 'models-firearms.json')!;
    interface Hold {
      palm: [number, number, number];
      fingers: [number, number, number];
    }
    interface Hands {
      seat: [number, number, number];
      firing: Hold;
    }
    const data = firearmsFile.data as { items: Record<string, unknown>[]; models: Record<string, unknown>[] };
    const gun = data.items.find((item) => item.firearm && item.twoHanded)!;
    const model = data.models.find(({ id }) => id === gun.model)!;
    const hands = model.hands as Hands;
    const { hands: _hands, ...bare } = model;
    const models = [
      { ...bare, id: 'fixture_no_hands' },
      { ...model, id: 'fixture_seat', hands: { ...hands, seat: [-hands.seat[0], hands.seat[1], hands.seat[2]] } },
      { ...model, id: 'fixture_palm', hands: { ...hands, firing: { ...hands.firing, fingers: hands.firing.palm } } },
    ];
    const items = [{ ...gun, id: 'fixture_no_hands_gun', name: 'Fixture gun', model: 'fixture_no_hands' }];
    // Map and site sections cost most of a full build and no hands check reads them, so the build leaves them out.
    // Keys then miss the doors those sections hold; the baseline build without the fixtures reports the same misses.
    const worldSections = new Set([
      'templates',
      'layouts',
      'mapPieces',
      'mapAssemblies',
      'mapPools',
      'mapStyles',
      'scenarios',
      'siteGeneration',
      'cityBenchmarks',
    ]);
    const sources = base.map(({ source, data: content }) => ({
      source,
      data: Object.fromEntries(Object.entries(content as object).filter(([section]) => !worldSections.has(section))),
    }));
    // The fixtures live in their own file, so dropping it on their issues leaves the rest of the content as it was.
    const fixtureSource = 'hands-fixture.json';
    const baseline = buildRegistry(sources).issues;
    const { issues } = buildRegistry([...sources, { source: fixtureSource, data: { items, models } }]);
    expect(issues.filter((issue) => issue.source === fixtureSource).map(({ path }) => path)).toEqual([
      'items[0].model',
      'models[1].hands.seat',
      'models[2].hands.firing',
    ]);
    expect(issues.filter((issue) => issue.source !== fixtureSource)).toEqual(baseline);
  });

  it('refuses a prone support hold that authors an orientation or finger pose, since it only moves the hand', () => {
    const gun = [...baseRegistry.models.values()].find((model) => model.hands?.proneSupport)!;
    expect(safeParse(ModelSchema, gun).success).toBe(true);
    for (const extra of [{ palm: [1, 0, 0] }, { fingers: [0, 1, 0] }, { pose: 'holding' }]) {
      const hands = { ...gun.hands!, proneSupport: { ...gun.hands!.proneSupport, ...extra } };
      expect(safeParse(ModelSchema, { ...gun, hands }).success, Object.keys(extra)[0]).toBe(false);
    }
  });

  it('requires a prone support hold on a stocked long gun but not on a free-held one', () => {
    const models = [...baseRegistry.models.values()].filter((candidate) => candidate.hands);
    const stocked = models.find((candidate) => candidate.hands!.butt && candidate.hands!.proneSupport)!;
    const freeHeld = models.find((candidate) => !candidate.hands!.butt)!;
    const { proneSupport: _removed, ...withoutProne } = stocked.hands!;
    // Map and site sections cost most of a full build and no hands check reads them; see the hands fixture test.
    const worldSections = new Set([
      'templates',
      'layouts',
      'mapPieces',
      'mapAssemblies',
      'mapPools',
      'mapStyles',
      'scenarios',
      'siteGeneration',
      'cityBenchmarks',
    ]);
    const sources = base.map(({ source, data: content }) => ({
      source,
      data: Object.fromEntries(Object.entries(content as object).filter(([section]) => !worldSections.has(section))),
    }));
    const fixtureSource = 'prone-hold-fixture.json';
    const fixtures = [
      { ...stocked, id: 'fixture_stocked_no_prone', hands: withoutProne },
      { ...freeHeld, id: 'fixture_free_held' },
    ];
    const { issues } = buildRegistry([...sources, { source: fixtureSource, data: { models: fixtures } }]);
    expect(issues.filter((issue) => issue.source === fixtureSource).map(({ path }) => path)).toEqual([
      'models[0].hands.proneSupport',
    ]);
  });

  it('requires standoff curves to have ordered, distinct interpolation endpoints', () => {
    const model = [...baseRegistry.models.values()].find((candidate) => candidate.hands)!;
    const accepts = (points: { pitchDegrees: number; metres: number }[]) =>
      safeParse(ModelSchema, {
        ...model,
        hands: { ...model.hands, adsStandoffByPitch: points },
      }).success;
    const first = { pitchDegrees: -30, metres: 0.4 };
    const last = { pitchDegrees: 30, metres: 0.2 };
    expect(accepts([first, last])).toBe(true);
    for (const invalid of [[], [first, first], [last, first]]) {
      expect(accepts(invalid)).toBe(false);
    }
  });

  it('gives a long gun the pistol-grip hold when its export has a grip part and the stock-wrist hold when it has a stock and no grip', () => {
    const longGuns = [...baseRegistry.models.values()]
      .filter((model) => model.hands?.butt)
      .map((model) => ({
        id: model.id,
        pose: model.hands!.firing.pose,
        grip: model.parts?.grip !== undefined,
        stock: model.parts?.stock !== undefined,
      }));
    expect(longGuns.some(({ pose }) => pose === 'pistolGrip')).toBe(true);
    expect(longGuns.some(({ pose }) => pose === 'stockWrist')).toBe(true);
    // Each hold names the exported part it closes on, so the hold is read back from the parts, not from a default.
    expect(
      longGuns.map(({ id, pose }) => ({ id, pistolGrip: pose === 'pistolGrip', stockWrist: pose === 'stockWrist' })),
    ).toEqual(longGuns.map(({ id, grip, stock }) => ({ id, pistolGrip: grip, stockWrist: stock && !grip })));
  });

  it('rejects a long gun whose export has neither a grip part nor a stock part', () => {
    expect(() => compileJsonnetFile('packages/deadvox/test/fixtures/jsonnet/long-gun-no-kind.jsonnet')).toThrow(
      NO_FIRING_HOLD_KIND,
    );
  });

  it('maps each authored pattern to its own pattern id, and none for a block that authors none', () => {
    const plain = baseRegistry.blocks.find(({ pattern, solid }) => solid && pattern === undefined)!;
    const { pattern: _pattern, patternPalette: _palette, patternWashout: _washout, ...template } = plain;
    // Camo and the self-colouring patterns also need shader settings, which their own tests cover.
    const authored = BLOCK_PATTERNS.filter((pattern) => pattern !== 'camo' && !(pattern in PATTERN_SETTINGS));
    const { registry, issues } = buildRegistry([
      base.find(({ source }) => source === 'manufactured-blocks.json')!,
      base.find(({ source }) => source === 'block-materials.json')!,
      base.find(({ source }) => source === 'buoyancy.json')!,
      base.find(({ source }) => source === 'materials-items.json')!,
      base.find(({ source }) => source === 'models-materials.json')!,
      baseSounds,
      {
        source: 'pattern-fixture.json',
        data: {
          blocks: [
            { ...template, id: 'fixture_unpatterned' },
            ...authored.map((pattern) => ({ ...template, id: `fixture_${pattern}`, pattern })),
          ],
        },
      },
    ]);
    expect(issues).toEqual([]);
    const patternOf = (id: string) => BLOCK_PATTERNS[blockPatterns(registry)[registry.blockIds.get(id)!]!];
    expect(patternOf('fixture_unpatterned')).toBe('none');
    for (const pattern of authored) {
      expect(patternOf(`fixture_${pattern}`)).toBe(pattern);
    }
  });

  it('keeps every spent case in the material category', () => {
    const spentCases = [...baseRegistry.items.values()].filter(({ id }) => id.startsWith('spent_case_'));
    expect(spentCases.length).toBeGreaterThan(0);
    for (const item of spentCases) {
      expect(item.category, item.id).toBe('material');
    }
  });
});

describe('a furniture kind that keeps food cold', () => {
  const { container, ...withoutStorage } = baseRegistry.furniture.get('fridge')!;
  const reports = (def: Record<string, unknown>) =>
    buildRegistry([
      ...base,
      { source: 'cold-store-fixture', data: { furniture: [{ ...def, id: 'fixture_cold_store' }] } },
    ]).issues.map(({ message }) => message);

  it('is refused without storage, or without a device that draws power', () => {
    expect(reports({ ...withoutStorage, container })).toEqual([]);
    expect(reports(withoutStorage)).toEqual(['a cold store needs a container']);
    expect(reports({ ...withoutStorage, container, power: undefined })).toEqual(['a cold store draws on a consumer']);
  });
});

describe('food that goes bad', () => {
  const rots = (id: string) => servingDef(baseRegistry, baseRegistry.items.get(id)!).food?.rotsAfterGameHours;

  it('keeps sealed in a tin and goes bad once the tin is opened, as juice does', () => {
    const tins = [...baseRegistry.items.values()].filter(({ unpack }) => unpack?.qualities?.opening);
    expect(tins.length).toBeGreaterThan(0);
    for (const { id, unpack } of tins) {
      expect([rots(id), rots(unpack!.item) !== undefined], id).toEqual([undefined, true]);
    }
    expect(rots('juice_carton')).toBeDefined();
  });
});

describe('reversible family authoring checks', () => {
  const baseSupport = {
    source: 'reversible-support.json',
    data: {
      recipeCategories: [{ id: 'materials', label: 'Materials', order: 0 }],
      skills: [
        {
          id: 'crafting',
          capability: 'crafting',
          name: 'Crafting',
          training: { craftingTierOffset: 0, activities: {} },
        },
      ],
      items: [
        { id: 'part_a', name: 'Part A', category: 'material', weight: 50, size: [1, 1] },
        { id: 'part_b', name: 'Part B', category: 'material', weight: 50, size: [1, 1] },
        { id: 'fastener', name: 'Fastener', category: 'material', weight: 10, size: [1, 1] },
        {
          id: 'cell',
          name: 'Cell',
          category: 'material',
          weight: 30,
          size: [1, 1],
          consumable: { capacity: 10, rechargeable: { microjoulesPerCharge: 100 } },
        },
      ],
    },
  };
  const check = (data: Record<string, unknown>) => {
    const built = buildRegistry([baseSupport, { source: 'reversible-fixture.json', data }]);
    return { buildIssues: built.issues, authoring: authoringIssues(built.registry) };
  };

  it('keeps reversible-family checks in authoringIssues, not buildRegistry, and rejects lossless wear/burn reset', () => {
    const toolLoop = check({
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

    const burnLoop = check({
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

    const lossyTool = check({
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
    const batchInflation = check({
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
    const altSub = check({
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
    const cellReset = check({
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
    const salvageBeatsDisassembly = check({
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
    const losslessBoarding = check({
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
    const bounded = check({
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
    const degradableInput = check({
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
    const comesWithRegen = check({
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
    const unpackCellReset = check({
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
    const mixedBatch = check({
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
      check({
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
      check({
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
    const largeBatch = check({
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
    const repeatedSingle = check({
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

  const defaultAttachmentFixture = () => {
    const firearmWithDefaults = [...baseRegistry.items.values()].find((item) => {
      const attachments = item.model ? baseRegistry.models.get(item.model)?.gun?.attachments : undefined;
      return (attachments?.length ?? 0) >= 2;
    });
    if (!firearmWithDefaults) {
      throw new Error('Expected a base firearm with at least two default attachments');
    }
    const gunAttachments = baseRegistry.models.get(firearmWithDefaults.model!)!.gun!.attachments!;
    const attachmentItem = gunAttachments
      .map((attachment) =>
        [...baseRegistry.items.values()].find(
          (item) =>
            item.model &&
            baseRegistry.models.get(item.model)?.gun?.attachment?.id === attachment.id &&
            !item.consumable &&
            !item.consumableSlot &&
            !item.igniter &&
            !item.food &&
            !item.vessel &&
            !item.light,
        ),
      )
      .find((item): item is NonNullable<typeof item> => item !== undefined);
    if (!attachmentItem) {
      throw new Error('Expected a standalone default attachment item');
    }
    const validCategory = [...baseRegistry.recipeCategories.keys()][0]!;
    const civilianRifle = {
      id: 'fixture_civilian_rifle',
      name: 'Fixture civilian rifle',
      category: 'weapon' as const,
      size: firearmWithDefaults.size,
      firearm: firearmWithDefaults.firearm,
      model: firearmWithDefaults.model,
    };
    return { firearmWithDefaults, attachmentItem, validCategory, civilianRifle };
  };

  it('catches default firearm attachment conservation gain', () => {
    const { attachmentItem, validCategory, civilianRifle } = defaultAttachmentFixture();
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
    const { firearmWithDefaults, validCategory, civilianRifle } = defaultAttachmentFixture();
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

  it('catches default firearm attachment alternative substitution even with salvage', () => {
    const { firearmWithDefaults, attachmentItem, validCategory, civilianRifle } = defaultAttachmentFixture();
    const firearmBuoyancy = buoyancyClassOf(baseRegistry, firearmWithDefaults.id)!.id;
    const firearmWithSalvage = buildRegistry([
      ...base,
      {
        source: 'fixture-firearm-salvage-sub.json',
        data: {
          items: [
            { id: 'fixture_alt_part', name: 'Fixture alt part', category: 'material', weight: 50, size: [1, 1] },
            {
              id: 'fixture_fastener',
              name: 'Fixture fastener',
              category: 'material',
              buoyancy: firearmBuoyancy,
              weight: 10,
              size: [1, 1],
            },
            {
              ...civilianRifle,
              id: 'fixture_salvage_rifle',
              name: 'Fixture salvage rifle',
              salvageTimeGameMinutes: 5,
              salvage: [{ item: 'fixture_fastener', count: 1 }],
            },
          ],
          itemEconomy: [
            { id: 'fixture_alt_part', usage: ['Residential'], tiers: ['Tier1'], notLoot: false },
            { id: 'fixture_fastener', usage: ['Residential'], tiers: ['Tier1'], notLoot: false },
            { id: 'fixture_salvage_rifle', usage: [], tiers: [], notLoot: true },
          ],
          recipes: [
            {
              id: 'fixture_build_salvage_rifle',
              category: validCategory,
              tags: [],
              searchTerms: [],
              result: { item: 'fixture_salvage_rifle', count: 1 },
              timeGameMinutes: 5,
              skills: { crafting: 0 },
              qualities: {},
              components: [
                [
                  { item: attachmentItem.id, count: 1 },
                  { item: 'fixture_alt_part', count: 1 },
                ],
                [{ item: 'fixture_fastener', count: 2 }],
              ],
            },
          ],
        },
      },
    ]);
    expect(firearmWithSalvage.issues).toEqual([]);
    expect(authoringIssues(firearmWithSalvage.registry)).toEqual([
      expect.objectContaining({
        source: 'fixture-firearm-salvage-sub.json',
        path: 'recipes[0].components',
        message: expect.stringContaining('alternative'),
      }),
    ]);
  });

  it('rejects stacking items with per-instance fitted slots', () => {
    const stackedDevice = check({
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
    const selfCraft = check({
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
    const crossRecipe = check({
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
    const directCell = check({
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
    const nestedCell = check({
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
    const nestedAlt = check({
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
    const indirectWrench = check({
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
    const selfSalvage = check({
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

    const selfUnpack = check({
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
    const recoveryWrapperReset = check({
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
    const pureInPlace = check({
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
    const bowlSelfCraft = check({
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
    const preservedServingUnpack = check({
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
    const preservedNonInPlaceFood = check({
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
    const housingPartReset = check({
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

  it('keeps distinct facingBlocks targets separate when only one facing variant is breakable', () => {
    const material = baseRegistry.blockMaterials.values().next().value!;
    const blowSounds = [...new Set([material.blowSounds.noDamage, material.blowSounds.damage])].map(
      (id) => baseRegistry.sounds.get(id)!,
    );
    const facingSeparation = check({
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
    const bigLossless = check({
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

    const bigLossy = check({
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
    const comesWithCycle = check({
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
    const packagedCycle = check({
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
    const unsafeStacks = check({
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
    const dropPerishability = check({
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
    const deepChain = check({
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
    const dominatedViaPackage = check({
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
    const exclusiveBoxSafe = check({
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
    const cycle = check({ items });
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
    const chain = check({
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
      const dominatedUnpack = check({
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
    const blockCellReset = check({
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
    const housingSubWithDebris = check({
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
    const fittedDominance = check({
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
    const { firearmWithDefaults } = defaultAttachmentFixture();
    const gunModel = baseRegistry.models.get(firearmWithDefaults.model!)!;
    const packagedUnresolvedGun = check({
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
    const packagedMissingServing = check({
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
    const validMap = check({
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

    const wrongHolder = check({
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

    const heavyMap = check({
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
    const missingVolume = check({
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

    const missingMassDeps = check({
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
    const built = check({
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
    const deepCycle = check({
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
    const deepUnpack = check({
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
    const largeFamily = check({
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
    const zeroYieldIntact = check({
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

  it('reports cyclic comesWith items referenced by actorOutfits fixed carried and worn entries without throwing', () => {
    const baseOutfit = [...baseRegistry.actorOutfits.values()][0]!;
    const outfitCycle = buildRegistry([
      ...base,
      {
        source: 'fixture-outfit-cycle.json',
        data: {
          items: [
            {
              id: 'fixture_outfit_cycle_a',
              name: 'Fixture outfit cycle A',
              category: 'light',
              weight: 50,
              size: [1, 1],
              consumable: { capacity: 10 },
              consumableSlot: {
                accepts: ['fixture_outfit_cycle_b'],
                comesWith: 'fixture_outfit_cycle_b',
                swapSimSeconds: 1,
                drainPerGameHour: 1,
              },
            },
            {
              id: 'fixture_outfit_cycle_b',
              name: 'Fixture outfit cycle B',
              category: 'light',
              weight: 50,
              size: [1, 1],
              consumable: { capacity: 10 },
              consumableSlot: {
                accepts: ['fixture_outfit_cycle_a'],
                comesWith: 'fixture_outfit_cycle_a',
                swapSimSeconds: 1,
                drainPerGameHour: 1,
              },
            },
          ],
          actorOutfits: [
            {
              ...baseOutfit,
              id: 'fixture_cyclic_supply_outfit',
              worn: {
                head: { item: 'fixture_outfit_cycle_a', charge: 1 },
              },
              carried: {
                kind: 'fixed',
                items: [{ item: 'fixture_outfit_cycle_a', charge: 1 }],
              },
            },
          ],
        },
      },
    ]);
    expect(outfitCycle.issues).toContainEqual(
      expect.objectContaining({
        path: 'items[0].consumableSlot.comesWith',
        message: expect.stringContaining('default fitted slots loop'),
      }),
    );
  });

  it('bounds binary-diamond default-fitted DAGs in admission, factory creation, and DAG aggregation', () => {
    const firearmWithTwoAttachments = [...baseRegistry.items.values()].find((item) => {
      const attachments = item.model ? baseRegistry.models.get(item.model)?.gun?.attachments : undefined;
      return (attachments?.length ?? 0) >= 2;
    });
    const firearmDonor =
      firearmWithTwoAttachments ??
      [...baseRegistry.items.values()].find((item) => {
        const attachments = item.model ? baseRegistry.models.get(item.model)?.gun?.attachments : undefined;
        return (attachments?.length ?? 0) >= 1;
      });
    expect(firearmDonor).toBeDefined();
    const baseGunModel = baseRegistry.models.get(firearmDonor!.model!)!;
    const templateAttachment = baseGunModel.gun!.attachments![0]!;
    const templateSlot = baseGunModel.gun!.attachmentSlots!.find((slot) => slot.id === templateAttachment.mountedAt)!;
    const { node: _node, mountedAt: _mountedAt, ...attachmentFields } = templateAttachment;
    const attachProperties =
      attachmentFields.mount !== 'muzzle' && attachmentFields.properties.railSpanNotches === undefined
        ? { ...attachmentFields.properties, railSpanNotches: { minOffset: 0, maxOffset: 0 } }
        : attachmentFields.properties;
    const depth = 60;
    const diamondSlots = [
      {
        ...templateSlot,
        id: 'slotA',
        ...(templateSlot.railId === undefined ? {} : { railId: 'fixture_rail_a', notchIndex: 0 }),
      },
      {
        ...templateSlot,
        id: 'slotB',
        ...(templateSlot.railId === undefined ? {} : { railId: 'fixture_rail_b', notchIndex: 0 }),
      },
    ];
    const hasCompatibility = baseGunModel.gun!.compatibility !== undefined;
    const models = Array.from({ length: depth }, (_, level) => {
      const attachId = `fixture_diamond_attach_${level}`;
      const nextAttachId = `fixture_diamond_attach_${level + 1}`;
      const isLeaf = level === depth - 1;
      const compatibility = isLeaf ? {} : { slotA: [nextAttachId], slotB: [nextAttachId] };
      return {
        ...baseGunModel,
        id: `fixture_diamond_model_${level}`,
        gun: {
          ...baseGunModel.gun!,
          attachment: {
            ...attachmentFields,
            id: attachId,
            properties: attachProperties,
          },
          attachmentSlots: isLeaf ? [] : diamondSlots,
          attachments: isLeaf
            ? []
            : [
                { ...templateAttachment, id: nextAttachId, mountedAt: 'slotA' },
                { ...templateAttachment, id: nextAttachId, mountedAt: 'slotB' },
              ],
          compatibilityPairs: undefined,
          ...(hasCompatibility ? { compatibility } : {}),
        },
      };
    });
    const items = Array.from({ length: depth }, (_, level) => ({
      id: `fixture_diamond_item_${level}`,
      name: `Diamond ${level}`,
      category: 'weapon' as const,
      size: [1 + (level % 6), 1 + Math.floor(level / 6)] as [number, number],
      firearm: firearmDonor!.firearm,
      model: `fixture_diamond_model_${level}`,
      workInProgress: false,
    }));
    const built = buildRegistry([
      ...base,
      {
        source: 'fixture-diamond-dag.json',
        data: { models, items },
      },
    ]);
    expect(built.issues).toContainEqual(
      expect.objectContaining({
        path: 'items[0].model',
        message: expect.stringContaining(`default fitted slot expansion exceeds ${MAX_DEFAULT_FITTED_NODES} items`),
      }),
    );

    const unvalidated = overlayContent(cloneBaseRegistry(), [
      { source: 'fixture-diamond-dag.json', data: { models, items } },
    ]);
    expect(() => new ItemFactory().create(unvalidated, 'fixture_diamond_item_0')).toThrow(
      `Default fitted slot expansion for "fixture_diamond_item_0" exceeds ${MAX_DEFAULT_FITTED_NODES} items`,
    );

    const balance = new Map<string, bigint>();
    addFactoryFittedChildren(unvalidated, balance, 'fixture_diamond_item_0', 1n);
    expect(balance.get(`fixture_diamond_item_${depth - 1}`)).toBe(1n << BigInt(depth - 1));
    expect(balance.get('fixture_diamond_item_1')).toBe(2n);
  });

  it('handles 10,000-slot housing blueprints with all slots in failure.among without quadratic blowup', () => {
    const slotCount = 10_000;
    const slots = Array.from({ length: slotCount }, (_, index) => ({
      id: `slot_${index}`,
      name: `Slot ${index}`,
      accepts: ['fixture_housing_ok', 'fixture_housing_bad'],
      initial: { item: 'fixture_housing_ok', condition: [0.8, 1] as [number, number] },
      failed: { item: 'fixture_housing_bad', condition: [0.1, 0.2] as [number, number] },
      service: { timeGameMinutes: 2 },
    }));
    const built = buildRegistry([
      ...base,
      {
        source: 'fixture-huge-housing.json',
        data: {
          items: [
            { id: 'fixture_housing_ok', name: 'Housing OK', category: 'material', weight: 10, size: [1, 1] },
            { id: 'fixture_housing_bad', name: 'Housing Bad', category: 'material', weight: 10, size: [1, 2] },
          ],
          partBlueprints: [
            {
              id: 'fixture_huge_housing_bp',
              failure: { among: slots.map(({ id }) => id) },
              slots,
            },
          ],
          furniture: [
            {
              id: 'fixture_huge_housing',
              name: 'Fixture huge housing',
              size: [1, 1, 1],
              color: '#808080',
              massKg: 5,
              breach: fixtureBreach(),
              material: FIXTURE_MATERIAL,
              takeApart: { parts: 'fixture_huge_housing_bp' },
            },
          ],
          recipeCategories: [{ id: 'fixture_huge_cat', label: 'Huge Housing', order: 1 }],
          recipes: [
            {
              id: 'fixture_build_huge_housing',
              category: 'fixture_huge_cat',
              tags: [],
              searchTerms: [],
              placementReviewOrder: 'spot-first' as const,
              result: { entity: 'fixture_huge_housing', count: 1 },
              timeGameMinutes: 10,
              skills: {},
              qualities: {},
              components: [
                [{ item: 'fixture_housing_ok', count: slotCount - 1 }],
                [{ item: 'fixture_housing_bad', count: 1 }],
              ],
            },
          ],
        },
      },
    ]);
    expect(built.issues.filter(({ source }) => source === 'fixture-huge-housing.json')).toEqual([]);
    const authoring = authoringIssues(built.registry).filter(({ source }) => source === 'fixture-huge-housing.json');
    expect(authoring).toContainEqual(
      expect.objectContaining({
        path: 'recipes[0].result',
        message: expect.stringContaining('lossless wear or charge reset'),
      }),
    );
  });

  it('bounds diagnostics and work on a 2,000-recipe family whose shared target returns all unique inputs', () => {
    const recipeCount = 2000;
    const inputItems = Array.from({ length: recipeCount }, (_, index) => ({
      id: `fixture_sat_in_${index}`,
      name: `SI${index.toString(36)}`,
      category: 'material' as const,
      weight: 10,
      size: [1 + (index % 4), 1 + (Math.floor(index / 4) % 4)] as [number, number],
    }));
    const recipes = Array.from({ length: recipeCount }, (_, index) => ({
      id: `fixture_sat_make_${index}`,
      category: 'materials',
      tags: [],
      searchTerms: [],
      result: { item: 'fixture_sat_target', count: 1 },
      timeGameMinutes: 2,
      skills: { crafting: 0 },
      qualities: {},
      components: [[{ item: 'fastener', count: 1 }], [{ item: `fixture_sat_in_${index}`, count: 1 }]],
    }));
    const saturated = check({
      items: [
        {
          id: 'fixture_sat_target',
          name: 'Saturated target',
          category: 'misc',
          weight: 500,
          size: [2, 2],
          disassembly: {
            timeGameMinutes: 2,
            skill: 'crafting',
            yields: inputItems.map(({ id }) => ({
              item: id,
              count: 1,
              fractions: [0.5, 1] as [number, number],
              rounding: 'floor' as const,
            })),
          },
        },
        ...inputItems,
      ],
      recipes,
    });
    expect(saturated.buildIssues).toEqual([]);
    expect(saturated.authoring.length).toBeLessThanOrEqual(257);
    expect(saturated.authoring).toContainEqual(
      expect.objectContaining({
        message: expect.stringContaining('reversible family issues omitted'),
      }),
    );
  });

  it('matches runtime IEEE-754 mass accumulation for packaged vessels with initial liquid and fitted slots', () => {
    const firearmDonor = [...baseRegistry.items.values()].find((item) => {
      const attachments = item.model ? baseRegistry.models.get(item.model)?.gun?.attachments : undefined;
      return (attachments?.length ?? 0) >= 1;
    });
    expect(firearmDonor).toBeDefined();
    const baseGunModel = baseRegistry.models.get(firearmDonor!.model!)!;
    const templateAttachment = baseGunModel.gun!.attachments![0]!;
    const templateSlot = baseGunModel.gun!.attachmentSlots!.find((slot) => slot.id === templateAttachment.mountedAt)!;
    const templateAttachItem = [...baseRegistry.items.values()].find(
      (item) =>
        item.model !== undefined && baseRegistry.models.get(item.model)?.gun?.attachment?.id === templateAttachment.id,
    )!;
    const baseAttachModel = baseRegistry.models.get(templateAttachItem.model!)!;
    const { parts: _gunParts, ...baseGunAtomModel } = baseGunModel;
    const { parts: _attachParts, ...baseAttachAtomModel } = baseAttachModel;
    const fixtureAttachment = {
      id: 'fixture_float_attach',
      kind: templateSlot.mount === 'muzzle' ? ('muzzle-device' as const) : ('iron-sight' as const),
      mount: templateSlot.mount,
      mountFrame: templateAttachment.mountFrame,
      properties: templateSlot.mount === 'muzzle' ? {} : { railSpanNotches: { minOffset: 0, maxOffset: 0 } },
    };

    const liquidGrams = (200 * 1) / 1000;
    const expectedMassGrams = 0.1 + liquidGrams + 0.3;
    expect(expectedMassGrams).toBeGreaterThan(0.6);
    expect(0.1 + (liquidGrams + 0.3)).toBe(0.6);

    const buildWithLimit = (maxMassGrams: number) =>
      buildRegistry([
        ...base,
        {
          source: `fixture-float-mass-${maxMassGrams}.json`,
          data: {
            liquids: [{ id: 'fixture_float_liquid', name: 'Fixture float liquid', densityGramsPerMillilitre: 1 }],
            forms: [{ id: 'fixture_float_form', name: 'Float unit', countLine: '{count} units' }],
            models: [
              {
                ...baseAttachAtomModel,
                id: 'fixture_float_attach_model',
                gun: { attachment: fixtureAttachment },
              },
              {
                ...baseGunAtomModel,
                id: 'fixture_float_vessel_model',
                gun: {
                  ...baseGunModel.gun!,
                  attachmentSlots: [templateSlot],
                  attachments: [{ ...fixtureAttachment, node: templateAttachment.node, mountedAt: templateSlot.id }],
                  compatibilityPairs: undefined,
                  ...(baseGunModel.gun!.compatibility === undefined
                    ? {}
                    : { compatibility: { [templateSlot.id]: ['fixture_float_attach'] } }),
                },
              },
            ],
            items: [
              {
                id: 'fixture_float_attach_item',
                name: 'Fixture float attach',
                category: 'misc',
                weight: 0.3,
                size: [1, 1],
                model: 'fixture_float_attach_model',
                workInProgress: false,
              },
              {
                id: 'fixture_float_holder',
                name: 'Fixture float holder',
                category: 'misc',
                weight: 10,
                size: [2, 2],
                container: {
                  holds: { forms: ['fixture_float_form'] },
                  pockets: [{ layout: 'pile', handlingSimSeconds: 1 }],
                  maxCount: 2,
                  maxMassGrams,
                },
              },
              {
                id: 'fixture_float_vessel',
                name: 'Fixture float vessel',
                category: 'misc',
                weight: 0.1,
                size: [1, 2],
                form: 'fixture_float_form',
                model: 'fixture_float_vessel_model',
                workInProgress: false,
                vessel: {
                  capacityMicrolitres: 1000,
                  accepts: ['fixture_float_liquid'],
                  initialContents: { kind: 'filled' as const, liquid: 'fixture_float_liquid', volumeMicrolitres: 200 },
                },
                packaging: { holder: 'fixture_float_holder', count: 1 },
              },
            ],
          },
        },
      ]);

    const boundary = buildWithLimit(0.6);
    expect(boundary.issues).toContainEqual(
      expect.objectContaining({
        path: 'items[2].packaging.count',
        message: expect.stringContaining('holds fewer than 1'),
      }),
    );

    const roomy = buildWithLimit(expectedMassGrams);
    expect(roomy.issues.filter(({ source }) => source === `fixture-float-mass-${expectedMassGrams}.json`)).toEqual([]);
    const factory = new ItemFactory();
    const holderContainerRoomy = roomy.registry.items.get('fixture_float_holder')!.container!;
    const holderContainerAtBoundary = { ...holderContainerRoomy, maxMassGrams: 0.6 };
    const vesselRoomy = factory.create(roomy.registry, 'fixture_float_vessel');
    expect(weightOf(roomy.registry, vesselRoomy)).toBe(expectedMassGrams);
    expect(containerRoom(roomy.registry, holderContainerAtBoundary, [], vesselRoomy)).toBe(0);
    expect(containerRoom(roomy.registry, holderContainerRoomy, [], vesselRoomy)).toBeGreaterThanOrEqual(1);
  });

  it('rejects every engine-reserved firearm attachment slot even without consumableSlot and validates base firearms', () => {
    const firearmDonor = [...baseRegistry.items.values()].find((item) => {
      const attachments = item.model ? baseRegistry.models.get(item.model)?.gun?.attachments : undefined;
      return (attachments?.length ?? 0) >= 1;
    });
    expect(firearmDonor).toBeDefined();
    const baseGunModel = baseRegistry.models.get(firearmDonor!.model!)!;
    const templateAttachment = baseGunModel.gun!.attachments![0]!;
    const templateSlot = baseGunModel.gun!.attachmentSlots!.find((slot) => slot.id === templateAttachment.mountedAt)!;
    const { node: _node, mountedAt: _mountedAt, ...attachmentFields } = templateAttachment;
    const attachProperties =
      attachmentFields.mount !== 'muzzle' && attachmentFields.properties.railSpanNotches === undefined
        ? { ...attachmentFields.properties, railSpanNotches: { minOffset: 0, maxOffset: 0 } }
        : attachmentFields.properties;

    for (const reservedSlot of ['consumable', 'magazine', 'sling', 'light-mount'] as const) {
      const collisionFixture = {
        source: `fixture-slot-collision-${reservedSlot}.json`,
        data: {
          models: [
            {
              ...baseGunModel,
              id: 'fixture_slot_attach_a_model',
              gun: {
                ...baseGunModel.gun!,
                attachment: { ...attachmentFields, id: 'fixture_slot_attach_a', properties: attachProperties },
                attachmentSlots: [],
                attachments: [],
                compatibility: undefined,
                compatibilityPairs: undefined,
              },
            },
            {
              ...baseGunModel,
              id: 'fixture_slot_collider_model',
              gun: {
                ...baseGunModel.gun!,
                attachmentSlots: [{ ...templateSlot, id: reservedSlot }],
                attachments: [{ ...templateAttachment, id: 'fixture_slot_attach_a', mountedAt: reservedSlot }],
                compatibilityPairs: undefined,
                ...(baseGunModel.gun!.compatibility === undefined
                  ? {}
                  : {
                      compatibility: {
                        [reservedSlot]: ['fixture_slot_attach_a'],
                      },
                    }),
              },
            },
          ],
          items: [
            {
              id: 'fixture_slot_attach_a_item',
              name: 'Fixture attach A',
              category: 'misc',
              weight: 20,
              size: [1, 2],
              model: 'fixture_slot_attach_a_model',
              workInProgress: false,
            },
            {
              id: 'fixture_slot_collider',
              name: 'Fixture slot collider',
              category: 'weapon',
              weight: firearmDonor!.weight,
              size: firearmDonor!.size,
              firearm: firearmDonor!.firearm,
              model: 'fixture_slot_collider_model',
              workInProgress: false,
            },
          ],
        },
      };
      const built = buildRegistry([...base, collisionFixture]);
      expect(built.issues, reservedSlot).toContainEqual(
        expect.objectContaining({
          path: 'models[1].gun.attachmentSlots[0].id',
          message: expect.stringContaining(`attachment slot "${reservedSlot}" is reserved`),
        }),
      );
      expect(built.issues, reservedSlot).toContainEqual(
        expect.objectContaining({
          path: 'items[1].model',
          message: expect.stringContaining(`collides with reserved "${reservedSlot}" slot`),
        }),
      );

      const unvalidated = overlayContent(cloneBaseRegistry(), [collisionFixture]);
      const created = new ItemFactory().create(unvalidated, 'fixture_slot_collider');
      const runtimeEntries = Object.entries(created.slots ?? {}).map(([slot, child]) => ({ slot, item: child.type }));
      expect(defaultFittedEntries(unvalidated, unvalidated.items.get('fixture_slot_collider')!)).toEqual(
        runtimeEntries,
      );
    }

    const validCreated = new ItemFactory().create(baseRegistry, firearmDonor!.id);
    expect(slotsReason(baseRegistry, firearmDonor!.id, validCreated.slots)).toBeUndefined();
  });

  it('reports a clean content issue without crashing when an automatic debugStartKit item has cyclic comesWith', () => {
    const wearSlot = [...baseRegistry.wearSlots.keys()][0]!;
    const templateStart = [...baseRegistry.starts.values()][0]!;
    const built = buildRegistry([
      ...base,
      {
        source: 'fixture-cyclic-debug-kit.json',
        data: {
          items: [
            {
              id: 'fixture_cyclic_debug_kit',
              name: 'Cyclic debug kit',
              category: 'clothing',
              weight: 50,
              size: [1, 1],
              wearable: { slot: wearSlot, encumbrance: 0 },
              debugStartKit: true,
              consumable: { capacity: 10 },
              consumableSlot: {
                accepts: ['fixture_cyclic_debug_cell'],
                comesWith: 'fixture_cyclic_debug_cell',
                swapSimSeconds: 1,
                drainPerGameHour: 1,
              },
            },
            {
              id: 'fixture_cyclic_debug_cell',
              name: 'Cyclic debug cell',
              category: 'misc',
              weight: 10,
              size: [1, 1],
              consumable: { capacity: 10 },
              consumableSlot: {
                accepts: ['fixture_cyclic_debug_kit'],
                comesWith: 'fixture_cyclic_debug_kit',
                swapSimSeconds: 1,
                drainPerGameHour: 1,
              },
            },
          ],
          starts: [
            {
              ...templateStart,
              id: 'fixture_empty_debug_start',
              defaultForSite: undefined,
              startTimeGameTimeOfDay: '10:00',
              kit: [],
              reentry: { ...templateStart.reentry, kit: [] },
            },
          ],
        },
      },
    ]);
    expect(built.issues).toContainEqual(
      expect.objectContaining({
        source: 'fixture-cyclic-debug-kit.json',
        path: 'items[0].consumableSlot.comesWith',
        message: expect.stringContaining('default fitted slots loop'),
      }),
    );
    expect(built.issues).toContainEqual(
      expect.objectContaining({
        source: 'fixture-cyclic-debug-kit.json',
        path: 'items[0].debugStartKit',
        message: expect.stringContaining('Default fitted slot loop'),
      }),
    );
  });

  it('evaluates only achievable housing failure outcomes for alternative substitution and replenishable resets', () => {
    // Part A: single failure-eligible slot (initial: A, failed: empty) can never yield A at runtime.
    const vanishesOnFailure = check({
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
    const spawnsOnFailure = check({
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
    const emptyDualFailure = check({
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

  it('rejects duplicate firearm attachment slot ids with conflicting mounts', () => {
    const firearmDonor = [...baseRegistry.items.values()].find((item) => {
      const attachments = item.model ? baseRegistry.models.get(item.model)?.gun?.attachments : undefined;
      return (attachments?.length ?? 0) >= 1;
    });
    expect(firearmDonor).toBeDefined();
    const baseGunModel = baseRegistry.models.get(firearmDonor!.model!)!;
    const templateAttachment = baseGunModel.gun!.attachments![0]!;
    const templateSlot = baseGunModel.gun!.attachmentSlots!.find((slot) => slot.id === templateAttachment.mountedAt)!;
    const conflictingSlot =
      templateSlot.mount === 'muzzle'
        ? { ...templateSlot, mount: 'rail-top' as const, railId: 'fixture_conflict_rail', notchIndex: 0 }
        : { ...templateSlot, mount: 'muzzle' as const, railId: undefined, notchIndex: undefined };
    const fixtureAttachment = {
      id: 'fixture_dup_slot_attach',
      kind: templateSlot.mount === 'muzzle' ? ('muzzle-device' as const) : ('iron-sight' as const),
      mount: templateSlot.mount,
      mountFrame: templateAttachment.mountFrame,
      properties: templateSlot.mount === 'muzzle' ? {} : { railSpanNotches: { minOffset: 0, maxOffset: 0 } },
    };
    const templateAttachItem = [...baseRegistry.items.values()].find(
      (item) =>
        item.model !== undefined && baseRegistry.models.get(item.model)?.gun?.attachment?.id === templateAttachment.id,
    )!;
    const { parts: _attachParts, ...baseAttachAtomModel } = baseRegistry.models.get(templateAttachItem.model!)!;
    const duplicateFixture = {
      source: 'fixture-duplicate-attachment-slot.json',
      data: {
        models: [
          {
            ...baseAttachAtomModel,
            id: 'fixture_dup_slot_attach_model',
            gun: { attachment: fixtureAttachment },
          },
          {
            ...baseGunModel,
            id: 'fixture_dup_slot_gun_model',
            gun: {
              ...baseGunModel.gun!,
              attachmentSlots: [conflictingSlot, templateSlot],
              attachments: [{ ...fixtureAttachment, node: templateAttachment.node, mountedAt: templateSlot.id }],
              compatibilityPairs: undefined,
              ...(baseGunModel.gun!.compatibility === undefined
                ? {}
                : { compatibility: { [templateSlot.id]: ['fixture_dup_slot_attach'] } }),
            },
          },
        ],
        items: [
          {
            id: 'fixture_dup_slot_attach_item',
            name: 'Fixture dup slot attach',
            category: 'misc',
            weight: 20,
            size: [1, 1],
            model: 'fixture_dup_slot_attach_model',
            workInProgress: false,
          },
          {
            id: 'fixture_dup_slot_gun',
            name: 'Fixture dup slot gun',
            category: 'weapon',
            weight: firearmDonor!.weight,
            size: firearmDonor!.size,
            firearm: firearmDonor!.firearm,
            model: 'fixture_dup_slot_gun_model',
            workInProgress: false,
          },
        ],
      },
    };
    const built = buildRegistry([...base, duplicateFixture]);
    expect(built.issues).toContainEqual(
      expect.objectContaining({
        source: 'fixture-duplicate-attachment-slot.json',
        path: 'models[1].gun.attachmentSlots',
        message: expect.stringContaining('attachment slot ids must be unique'),
      }),
    );

    // Without the duplicate-slot schema guard, ItemFactory creates an item that slotsReason rejects on restore.
    const unvalidated = cloneBaseRegistry();
    const attachModel = {
      ...baseAttachAtomModel,
      id: 'fixture_dup_slot_attach_model',
      gun: { attachment: fixtureAttachment },
    };
    unvalidated.models.set(attachModel.id, attachModel);
    unvalidated.models.set('fixture_dup_slot_gun_model', {
      ...baseGunModel,
      id: 'fixture_dup_slot_gun_model',
      gun: {
        ...baseGunModel.gun!,
        attachmentSlots: [conflictingSlot, templateSlot],
        attachments: [{ ...fixtureAttachment, node: templateAttachment.node, mountedAt: templateSlot.id }],
        compatibilityPairs: undefined,
        ...(baseGunModel.gun!.compatibility === undefined
          ? {}
          : { compatibility: { [templateSlot.id]: ['fixture_dup_slot_attach'] } }),
      },
    });
    unvalidated.items.set('fixture_dup_slot_attach_item', {
      id: 'fixture_dup_slot_attach_item',
      name: 'Fixture dup slot attach',
      category: 'misc',
      weight: 20,
      size: [1, 1],
      model: 'fixture_dup_slot_attach_model',
      workInProgress: false,
    });
    unvalidated.items.set('fixture_dup_slot_gun', {
      id: 'fixture_dup_slot_gun',
      name: 'Fixture dup slot gun',
      category: 'weapon',
      weight: firearmDonor!.weight,
      size: firearmDonor!.size,
      firearm: firearmDonor!.firearm,
      model: 'fixture_dup_slot_gun_model',
      workInProgress: false,
    });
    const created = new ItemFactory().create(unvalidated, 'fixture_dup_slot_gun');
    expect(slotsReason(unvalidated, 'fixture_dup_slot_gun', created.slots)).toContain(
      `Uncertified attachment in slot "${templateSlot.id}"`,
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

    const intactGain = check(makeWindowData({ initialPane: 'intact', shardCount: 2, withFrameTakeApart: false }));
    expect(intactGain.buildIssues).toContainEqual(
      expect.objectContaining({
        message: expect.stringContaining('craft-and-take-apart cycle returns more material than it consumes'),
      }),
    );

    const intactResetWithFrame = check(
      makeWindowData({ initialPane: 'intact', shardCount: 1, withFrameTakeApart: true }),
    );
    expect(intactResetWithFrame.buildIssues).toEqual([]);
    expect(intactResetWithFrame.authoring).toContainEqual(
      expect.objectContaining({
        path: 'recipes[0].result',
        message: expect.stringContaining('lossless wear or charge reset'),
      }),
    );

    const missingPane = check(makeWindowData({ initialPane: 'missing', shardCount: 2, withFrameTakeApart: false }));
    expect(missingPane.buildIssues).toEqual([]);
    expect(missingPane.authoring).toEqual([]);
  });

  it('returns an attributed validation issue instead of overflowing the stack on oversized housing material graphs', () => {
    const side = 256;
    const pairItems = Array.from({ length: side }, (_, i) => ({
      id: `fixture_big_bp_item_${i}`,
      name: `Big BP item ${i}`,
      category: 'material',
      weight: 10,
      size: [1, 1],
    }));
    const slots: {
      id: string;
      name: string;
      accepts: string[];
      initial: { item: string; condition: [number, number] };
      failed: { item: string; condition: [number, number] };
      service: { timeGameMinutes: number };
    }[] = [];
    const among: string[] = [];
    for (let i = 0; i < side; i += 1) {
      for (let j = 0; j < side; j += 1) {
        const id = `s_${i}_${j}`;
        among.push(id);
        slots.push({
          id,
          name: id,
          accepts: i === j ? [`fixture_big_bp_item_${i}`] : [`fixture_big_bp_item_${i}`, `fixture_big_bp_item_${j}`],
          initial: { item: `fixture_big_bp_item_${i}`, condition: [0.8, 1] as [number, number] },
          failed: { item: `fixture_big_bp_item_${j}`, condition: [0.1, 0.2] as [number, number] },
          service: { timeGameMinutes: 1 },
        });
      }
    }
    const oversized = buildRegistry([
      baseSupport,
      {
        source: 'fixture-oversized-housing-graph.json',
        data: {
          items: pairItems,
          partBlueprints: [{ id: 'fixture_65536_bp', failure: { among }, slots }],
          furniture: [
            {
              id: 'fixture_65536_housing',
              name: 'Fixture 65536 housing',
              size: [1, 1, 1],
              color: '#808080',
              massKg: 5,
              breach: fixtureBreach(),
              material: FIXTURE_MATERIAL,
              takeApart: { parts: 'fixture_65536_bp' },
            },
          ],
          recipes: [
            {
              id: 'fixture_build_65536_housing',
              category: 'materials',
              tags: [],
              searchTerms: [],
              placementReviewOrder: 'spot-first',
              result: { entity: 'fixture_65536_housing', count: 1 },
              timeGameMinutes: 5,
              skills: { crafting: 0 },
              qualities: {},
              components: [[{ item: 'fixture_big_bp_item_0', count: 1 }]],
            },
          ],
        },
      },
    ]);
    expect(oversized.issues).toContainEqual(
      expect.objectContaining({
        source: 'fixture-oversized-housing-graph.json',
        path: 'recipes[0].result',
        message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
      }),
    );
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
    const uncraftable = check({
      items: partItems,
      partBlueprints: [blueprint],
      furniture: makeFurniture(1000),
    });
    expect(uncraftable.buildIssues).toEqual([]);
    expect(uncraftable.authoring).toEqual([]);

    // 40 craftable furniture definitions sharing the same 1,000-group blueprint (> 65,536 reset ops) must bound cleanly.
    const craftableFurniture = makeFurniture(40);
    const craftable = check({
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

  it('validates housing requirements without quadratic scans when a slot accepts many parts', () => {
    const count = 500;
    const accepted = Array.from({ length: count }, (_, i) => `fixture_acc_part_${i}`);
    let acceptsIndexReads = 0;
    const watchedAccepts = new Proxy(accepted, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && ARRAY_INDEX_KEY.test(prop)) {
          acceptsIndexReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const producer = [...baseRegistry.powerDevices.values()].find((d) => d.kind === 'generator')!;
    const reg = cloneBaseRegistry();
    for (const id of accepted) {
      reg.items.set(id, {
        id,
        name: id,
        category: 'material',
        weight: 10,
        size: [1, 1],
        workInProgress: false,
      });
    }
    reg.partBlueprints.set('fixture_wide_accept_bp', {
      id: 'fixture_wide_accept_bp',
      slots: [
        {
          id: 'wide_slot',
          name: 'Wide slot',
          accepts: watchedAccepts,
          initial: { item: accepted[0]!, condition: [0.8, 1] },
          service: { timeGameMinutes: gameMinutes(1), qualities: {}, skills: {} },
        },
      ],
    });
    const baseFurn = [...baseRegistry.furniture.values()][0]!;
    reg.furniture.set('fixture_wide_accept_gen', {
      ...baseFurn,
      id: 'fixture_wide_accept_gen',
      takeApart: { parts: 'fixture_wide_accept_bp' },
      power: {
        device: producer.id,
        fuelLitres: 0,
        enabled: false,
        requires: [{ slot: 'wide_slot', parts: [...accepted].reverse(), minimum: 0.5 }],
      },
    });
    expect(
      housingContentIssues(reg).filter(({ id }) => id === 'fixture_wide_accept_bp' || id === 'fixture_wide_accept_gen'),
    ).toEqual([]);
    // Indexed membership reads slot.accepts linearly (index construction + slot validation), never O(N^2).
    expect(acceptsIndexReads).toBeLessThanOrEqual(count * 4);
  });

  it('bounds cumulative expanded entries when many craftable furniture definitions share a large fixed-part blueprint', () => {
    const fixedPartCount = 1000;
    const furnitureCount = 400;
    const partItems = Array.from({ length: fixedPartCount }, (_, i) => ({
      id: `fixture_fixed_part_${i}`,
      name: `Fixed part ${i}`,
      category: 'material' as const,
      weight: 10,
      size: [1, 1] as [number, number],
      workInProgress: false,
    }));
    const blueprint = {
      id: 'fixture_fixed_1000_bp',
      slots: Array.from({ length: fixedPartCount }, (_, i) => ({
        id: `fixed_slot_${i}`,
        name: `Fixed slot ${i}`,
        accepts: [`fixture_fixed_part_${i}`],
        initial: { item: `fixture_fixed_part_${i}`, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      })),
    };
    const makeFurniture = (material: string) =>
      Array.from({ length: furnitureCount }, (_, i) => ({
        id: `fixture_fixed_housing_${i}`,
        name: `Fixed housing ${i}`,
        size: [1, 1, 1] as [number, number, number],
        color: '#808080',
        massKg: 5,
        breach: fixtureBreach(),
        material,
        takeApart: { parts: 'fixture_fixed_1000_bp' },
      }));
    const makeRecipes = (category: string, inputItem: string) =>
      Array.from({ length: furnitureCount }, (_, i) => ({
        id: `fixture_build_fixed_housing_${i}`,
        category,
        tags: [],
        searchTerms: [],
        placementReviewOrder: 'spot-first' as const,
        result: { entity: `fixture_fixed_housing_${i}`, count: 1 as const },
        timeGameMinutes: 5,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: inputItem, count: 1 }]],
      }));

    // 400 craftable furniture × 1,000 fixed parts = 400,000 entries (> entry budget) with only 800 ops (< op budget).
    const built = buildRegistry([
      baseSupport,
      {
        source: 'fixture-shared-fixed-bp.json',
        data: {
          items: partItems,
          partBlueprints: [blueprint],
          furniture: makeFurniture(FIXTURE_MATERIAL),
          recipes: makeRecipes('materials', 'fixture_fixed_part_0'),
        },
      },
    ]);
    expect(built.issues).toContainEqual(
      expect.objectContaining({
        source: 'fixture-shared-fixed-bp.json',
        message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
      }),
    );

    const validCategory = [...baseRegistry.recipeCategories.keys()][0]!;
    const validMaterial = [...baseRegistry.furnitureMaterials.keys()][0]!;
    const validItem = [...baseRegistry.items.keys()][0]!;
    const unvalidated = overlayContent(cloneBaseRegistry(), [
      {
        source: 'fixture-shared-fixed-bp-audit.json',
        data: {
          items: partItems,
          partBlueprints: [blueprint],
          furniture: makeFurniture(validMaterial),
          recipes: makeRecipes(validCategory, validItem),
        },
      },
    ]);
    expect(reversibleFamilyIssues(unvalidated)).toContainEqual(
      expect.objectContaining({
        section: 'recipes',
        path: '.result',
        message: expect.stringContaining('cannot verify remaining reversible family checks within traversal limits'),
      }),
    );
  });

  it('attributes solver linearization limits to the offending source so unrelated sources survive buildRegistry', () => {
    const built = buildRegistry([
      baseSupport,
      {
        source: 'fixture-unrelated-salvage.json',
        data: {
          items: [
            {
              id: 'fixture_unrelated_junk',
              name: 'Unrelated junk',
              category: 'material',
              weight: 10,
              size: [1, 1],
            },
            {
              id: 'fixture_unrelated_salvage_item',
              name: 'Salvage target',
              category: 'material',
              weight: 20,
              size: [1, 1],
              salvage: [{ item: 'fixture_unrelated_junk', count: 1 }],
              salvageTimeGameMinutes: 1,
            },
          ],
        },
      },
      {
        source: 'fixture-oversized-linearization.json',
        data: {
          items: [
            {
              id: 'fixture_lin_hub',
              name: 'Fixture lin hub',
              category: 'material',
              weight: 10,
              size: [1, 1],
            },
          ],
          recipes: Array.from({ length: 17 }, (_, i) => ({
            id: `fixture_lin_alt_${i}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { item: 'fixture_lin_hub', count: 1 },
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [Array.from({ length: 1000 }, () => ({ item: 'fixture_lin_hub', count: 1 }))],
          })),
        },
      },
    ]);
    expect(built.issues).toEqual([
      expect.objectContaining({
        source: 'fixture-oversized-linearization.json',
        message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
      }),
    ]);
    expect(built.registry.items.has('fixture_unrelated_salvage_item')).toBe(true);
    expect(built.registry.items.has('fixture_lin_hub')).toBe(false);
  });

  it('bounds amplified housing missing-anchor diagnostics without stack overflow while attributing every broken source', () => {
    const slotCount = 512;
    const blueprint = {
      id: 'fixture_512_anchor_bp',
      slots: Array.from({ length: slotCount }, (_, i) => ({
        id: `anchor_slot_${i}`,
        name: `Anchor slot ${i}`,
        accepts: ['fastener'],
        initial: { item: 'fastener', condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      })),
    };
    const makeBrokenFurniture = (prefix: string, count: number) =>
      Array.from({ length: count }, (_, i) => ({
        id: `${prefix}_${i}`,
        name: `${prefix} ${i}`,
        size: [1, 1, 1] as [number, number, number],
        color: '#808080',
        massKg: 5,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
        takeApart: { parts: 'fixture_512_anchor_bp' },
        slotAnchors: [
          {
            slot: 'anchor_slot_0',
            position: [0, 0, 0] as [number, number, number],
            pickSize: [0.1, 0.1, 0.1] as [number, number, number],
          },
        ],
      }));
    const built = buildRegistry([
      baseSupport,
      {
        source: 'fixture-shared-anchor-bp.json',
        data: { partBlueprints: [blueprint] },
      },
      {
        source: 'fixture-broken-anchors-a.json',
        data: { furniture: makeBrokenFurniture('fixture_anchor_a', 299) },
      },
      {
        source: 'fixture-broken-anchors-b.json',
        data: { furniture: makeBrokenFurniture('fixture_anchor_b', 1) },
      },
    ]);
    expect(built.issues.length).toBeLessThan(2000);
    expect(built.issues.some(({ source }) => source === 'fixture-broken-anchors-a.json')).toBe(true);
    expect(built.issues.some(({ source }) => source === 'fixture-broken-anchors-b.json')).toBe(true);
    expect(built.registry.partBlueprints.has('fixture_512_anchor_bp')).toBe(true);
  });

  it('rejects default firearm attachments whose standalone model mismatches the mount or overlaps another default footprint', () => {
    const firearmDonor = [...baseRegistry.items.values()].find((item) => {
      const model = item.model ? baseRegistry.models.get(item.model) : undefined;
      return Boolean(item.firearm && model?.gun?.attachments?.length && model.gun.attachmentSlots?.length);
    })!;
    const baseGunModel = baseRegistry.models.get(firearmDonor.model!)!;
    const templateAttachment = baseGunModel.gun!.attachments![0]!;
    const templateAttachItem = [...baseRegistry.items.values()].find(
      (item) => item.model && baseRegistry.models.get(item.model)?.gun?.attachment?.id === templateAttachment.id,
    )!;
    const { parts: _attachParts, ...baseAttachAtomModel } = baseRegistry.models.get(templateAttachItem.model!)!;
    const muzzleSlot = {
      id: 'fixture_muzzle_slot',
      mount: 'muzzle' as const,
      position: [0, 0, 0.3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    };
    const bakedMuzzle = {
      id: 'fixture_mismatch_att',
      kind: 'muzzle-device' as const,
      mount: 'muzzle' as const,
      mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
      properties: {},
      node: templateAttachment.node,
      mountedAt: muzzleSlot.id,
    };
    const standaloneRail = {
      id: 'fixture_mismatch_att',
      kind: 'iron-sight' as const,
      mount: 'rail-top' as const,
      mountFrame: { normal: [0, 1, 0] as [number, number, number], up: [0, 0, 1] as [number, number, number] },
      properties: { railSpanNotches: { minOffset: 0, maxOffset: 0 } },
    };
    const mismatchFixture = {
      source: 'fixture-default-attachment-mount-mismatch.json',
      data: {
        models: [
          { ...baseAttachAtomModel, id: 'fixture_mismatch_att_model', gun: { attachment: standaloneRail } },
          {
            ...baseGunModel,
            id: 'fixture_mismatch_gun_model',
            gun: {
              ...baseGunModel.gun!,
              attachmentSlots: [muzzleSlot],
              attachments: [bakedMuzzle],
              compatibility: undefined,
              compatibilityPairs: undefined,
            },
          },
        ],
        items: [
          {
            id: 'fixture_mismatch_att_item',
            name: 'Mismatch att',
            category: 'misc',
            weight: 20,
            size: [1, 1],
            model: 'fixture_mismatch_att_model',
            workInProgress: false,
          },
          {
            id: 'fixture_mismatch_gun',
            name: 'Mismatch gun',
            category: 'weapon',
            weight: firearmDonor.weight,
            size: firearmDonor.size,
            firearm: firearmDonor.firearm,
            model: 'fixture_mismatch_gun_model',
            workInProgress: false,
          },
        ],
      },
    };

    // Pairwise rail overlap on standalone attachment models even when baked gun metadata uses narrow spans.
    const railSlotA = {
      id: 'fixture_rail_0',
      mount: 'rail-top' as const,
      position: [0, 0.1, 0] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
      railId: 'top',
      notchIndex: 0,
    };
    const railSlotB = { ...railSlotA, id: 'fixture_rail_1', notchIndex: 1 };
    const overlapFixture = {
      source: 'fixture-default-attachment-overlap.json',
      data: {
        models: [
          {
            ...baseAttachAtomModel,
            id: 'fixture_overlap_att_a_model',
            gun: {
              attachment: {
                ...standaloneRail,
                id: 'fixture_overlap_att_a',
                properties: { railSpanNotches: { minOffset: 0, maxOffset: 2 } },
              },
            },
          },
          {
            ...baseAttachAtomModel,
            id: 'fixture_overlap_att_b_model',
            gun: {
              attachment: {
                ...standaloneRail,
                id: 'fixture_overlap_att_b',
                properties: { railSpanNotches: { minOffset: 0, maxOffset: 0 } },
              },
            },
          },
          {
            ...baseGunModel,
            id: 'fixture_overlap_gun_model',
            gun: {
              ...baseGunModel.gun!,
              attachmentSlots: [railSlotA, railSlotB],
              attachments: [
                {
                  ...standaloneRail,
                  id: 'fixture_overlap_att_a',
                  node: templateAttachment.node,
                  mountedAt: railSlotA.id,
                },
                {
                  ...standaloneRail,
                  id: 'fixture_overlap_att_b',
                  node: templateAttachment.node,
                  mountedAt: railSlotB.id,
                },
              ],
              compatibility: undefined,
              compatibilityPairs: undefined,
            },
          },
        ],
        items: [
          {
            id: 'fixture_overlap_att_a_item',
            name: 'Overlap A',
            category: 'misc',
            weight: 20,
            size: [1, 1],
            model: 'fixture_overlap_att_a_model',
            workInProgress: false,
          },
          {
            id: 'fixture_overlap_att_b_item',
            name: 'Overlap B',
            category: 'misc',
            weight: 20,
            size: [1, 1],
            model: 'fixture_overlap_att_b_model',
            workInProgress: false,
          },
          {
            id: 'fixture_overlap_gun',
            name: 'Overlap gun',
            category: 'weapon',
            weight: firearmDonor.weight,
            size: firearmDonor.size,
            firearm: firearmDonor.firearm,
            model: 'fixture_overlap_gun_model',
            workInProgress: false,
          },
        ],
      },
    };
    const built = buildRegistry([...base, mismatchFixture, overlapFixture]);
    expect(built.issues).toContainEqual(
      expect.objectContaining({
        source: 'fixture-default-attachment-mount-mismatch.json',
        path: 'items[1].model',
        message: expect.stringContaining(`Uncertified attachment in slot "${muzzleSlot.id}"`),
      }),
    );
    expect(built.issues).toContainEqual(
      expect.objectContaining({
        source: 'fixture-default-attachment-overlap.json',
        path: 'items[2].model',
        message: expect.stringContaining('Attachment footprints overlap on rail'),
      }),
    );
  });

  it('rejects __proto__ attachment slot ids at admission and keeps factory, accounting, and restore consistent', () => {
    const firearmDonor = [...baseRegistry.items.values()].find((item) => {
      const model = item.model ? baseRegistry.models.get(item.model) : undefined;
      return Boolean(item.firearm && model?.gun?.attachments?.length && model.gun.attachmentSlots?.length);
    })!;
    const baseGunModel = baseRegistry.models.get(firearmDonor.model!)!;
    const templateAttachment = baseGunModel.gun!.attachments![0]!;
    const templateAttachItem = [...baseRegistry.items.values()].find(
      (item) => item.model && baseRegistry.models.get(item.model)?.gun?.attachment?.id === templateAttachment.id,
    )!;
    const { parts: _attachParts, ...baseAttachAtomModel } = baseRegistry.models.get(templateAttachItem.model!)!;
    const protoSlot = {
      id: '__proto__',
      mount: 'muzzle' as const,
      position: [0, 0, 0.3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    };
    const protoAttachment = {
      id: 'fixture_proto_att',
      kind: 'muzzle-device' as const,
      mount: 'muzzle' as const,
      mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
      properties: {},
    };
    const protoFixture = {
      source: 'fixture-proto-slot.json',
      data: {
        models: [
          { ...baseAttachAtomModel, id: 'fixture_proto_att_model', gun: { attachment: protoAttachment } },
          {
            ...baseGunModel,
            id: 'fixture_proto_gun_model',
            gun: {
              ...baseGunModel.gun!,
              attachmentSlots: [protoSlot],
              attachments: [{ ...protoAttachment, node: templateAttachment.node, mountedAt: '__proto__' }],
              compatibility: undefined,
              compatibilityPairs: undefined,
            },
          },
        ],
        items: [
          {
            id: 'fixture_proto_att_item',
            name: 'Fixture proto att',
            category: 'misc',
            weight: 20,
            size: [1, 1],
            model: 'fixture_proto_att_model',
            workInProgress: false,
          },
          {
            id: 'fixture_proto_gun',
            name: 'Fixture proto gun',
            category: 'weapon',
            weight: firearmDonor.weight,
            size: firearmDonor.size,
            firearm: firearmDonor.firearm,
            model: 'fixture_proto_gun_model',
            workInProgress: false,
          },
        ],
      },
    };
    const built = buildRegistry([...base, protoFixture]);
    expect(built.issues).toContainEqual(
      expect.objectContaining({
        source: 'fixture-proto-slot.json',
        message: expect.stringContaining('Object.prototype'),
      }),
    );

    // Even on an unvalidated cloned registry, prototype-free dictionaries keep factory, accounting, and restore aligned.
    const unvalidated = cloneBaseRegistry();
    unvalidated.models.set('fixture_proto_att_model', {
      ...baseAttachAtomModel,
      id: 'fixture_proto_att_model',
      gun: { attachment: protoAttachment },
    });
    unvalidated.models.set('fixture_proto_gun_model', {
      ...baseGunModel,
      id: 'fixture_proto_gun_model',
      gun: {
        ...baseGunModel.gun!,
        attachmentSlots: [protoSlot],
        attachments: [{ ...protoAttachment, node: templateAttachment.node, mountedAt: '__proto__' }],
        compatibility: undefined,
        compatibilityPairs: undefined,
      },
    });
    unvalidated.items.set('fixture_proto_att_item', {
      id: 'fixture_proto_att_item',
      name: 'Fixture proto att',
      category: 'misc',
      weight: 20,
      size: [1, 1],
      model: 'fixture_proto_att_model',
      workInProgress: false,
    });
    const gunDef = {
      id: 'fixture_proto_gun',
      name: 'Fixture proto gun',
      category: 'weapon' as const,
      weight: firearmDonor.weight,
      size: firearmDonor.size,
      firearm: firearmDonor.firearm,
      model: 'fixture_proto_gun_model',
      workInProgress: false,
    };
    unvalidated.items.set(gunDef.id, gunDef);
    expect(defaultFittedEntries(unvalidated, gunDef)).toEqual([{ slot: '__proto__', item: 'fixture_proto_att_item' }]);
    const createdCounts = new Map<string, bigint>();
    addFactoryCreatedItems(unvalidated, createdCounts, gunDef.id, 1);
    expect(createdCounts.get('fixture_proto_att_item')).toBe(1n);
    const protoSlotKey = '__proto__';
    const created = new ItemFactory().create(unvalidated, gunDef.id);
    expect(Object.hasOwn(created.slots ?? {}, protoSlotKey)).toBe(true);
    expect(created.slots?.[protoSlotKey]?.type).toBe('fixture_proto_att_item');
    const restored = restoreItem(unvalidated, snapshotItem(created));
    expect(Object.hasOwn(restored.slots ?? {}, protoSlotKey)).toBe(true);
    expect(restored.slots?.[protoSlotKey]?.type).toBe('fixture_proto_att_item');
  });

  it('attributes cumulative cross-component linearization exhaustion to the responsible source so an earlier source survives', () => {
    const sourceA = {
      source: 'fixture-cumulative-source-a.json',
      data: {
        items: [
          {
            id: 'fixture_cum_stock_a',
            name: 'Cum A',
            category: 'material' as const,
            weight: 10,
            size: [1, 1] as [number, number],
          },
        ],
        recipes: [
          {
            id: 'fixture_cum_a_single',
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { item: 'fixture_cum_stock_a', count: 1 as const },
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [Array.from({ length: 1000 }, () => ({ item: 'fixture_cum_stock_a', count: 1 }))],
          },
        ],
      },
    };
    const sourceB = {
      source: 'fixture-cumulative-source-b.json',
      data: {
        items: [
          {
            id: 'fixture_cum_stock_b1',
            name: 'Cum B1',
            category: 'material' as const,
            weight: 10,
            size: [1, 1] as [number, number],
          },
          {
            id: 'fixture_cum_stock_b2',
            name: 'Cum B2',
            category: 'material' as const,
            weight: 10,
            size: [1, 1] as [number, number],
          },
        ],
        recipes: Array.from({ length: 17 }, (_, i) => {
          const stock = i < 9 ? 'fixture_cum_stock_b1' : 'fixture_cum_stock_b2';
          return {
            id: `fixture_cum_b_${i}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { item: stock, count: 1 as const },
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [Array.from({ length: 999 }, () => ({ item: stock, count: 1 }))],
          };
        }),
      },
    };

    for (const orderedSources of [
      [baseSupport, sourceA, sourceB],
      [baseSupport, sourceB, sourceA],
    ]) {
      const built = buildRegistry(orderedSources);
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-cumulative-source-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(built.registry.items.has('fixture_cum_stock_a')).toBe(true);
      expect(built.registry.items.has('fixture_cum_stock_b1')).toBe(false);
    }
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

  it('initializes and restores empty fitted slots on non-firearm default attachments that declare attachmentSlots', () => {
    const firearmDonor = [...baseRegistry.items.values()].find((item) => {
      const model = item.model ? baseRegistry.models.get(item.model) : undefined;
      return Boolean(item.firearm && model?.gun?.attachments?.length && model.gun.attachmentSlots?.length);
    })!;
    const baseGunModel = baseRegistry.models.get(firearmDonor.model!)!;
    const templateAttachment = baseGunModel.gun!.attachments![0]!;
    const templateAttachItem = [...baseRegistry.items.values()].find(
      (item) => item.model && baseRegistry.models.get(item.model)?.gun?.attachment?.id === templateAttachment.id,
    )!;
    const { parts: _attachParts, ...baseAttachAtomModel } = baseRegistry.models.get(templateAttachItem.model!)!;
    const { parts: _gunParts, ...baseGunAtomModel } = baseGunModel;
    const sounds = [...baseRegistry.sounds.values()];
    const parentSlot = {
      id: 'fixture_nested_host_muzzle',
      mount: 'muzzle' as const,
      position: [0, 0, 0.3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    };
    const childSlot = {
      id: 'fixture_nested_child_muzzle',
      mount: 'muzzle' as const,
      position: [0, 0, 0.4] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    };
    const childAttachmentMeta = {
      id: 'fixture_nested_slot_att',
      kind: 'muzzle-device' as const,
      mount: 'muzzle' as const,
      mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
      properties: {},
    };
    const built = buildRegistry([
      baseSupport,
      {
        source: 'fixture-nested-slot-attachment.json',
        data: {
          sounds,
          models: [
            {
              ...baseAttachAtomModel,
              id: 'fixture_nested_att_model',
              gun: { attachment: childAttachmentMeta, attachmentSlots: [childSlot] },
            },
            {
              ...baseGunAtomModel,
              id: 'fixture_nested_gun_model',
              collision: baseAttachAtomModel.collision,
              gun: {
                ...baseGunModel.gun!,
                attachmentSlots: [parentSlot],
                attachments: [{ ...childAttachmentMeta, node: templateAttachment.node, mountedAt: parentSlot.id }],
                compatibility: undefined,
                compatibilityPairs: undefined,
              },
            },
          ],
          items: [
            {
              id: 'fixture_nested_att_item',
              name: 'Nested att',
              category: 'misc',
              weight: 30,
              size: [1, 1],
              model: 'fixture_nested_att_model',
              workInProgress: false,
            },
            {
              id: 'fixture_nested_gun_item',
              name: 'Nested gun',
              category: 'weapon',
              weight: 1000,
              size: firearmDonor.size,
              firearm: firearmDonor.firearm,
              model: 'fixture_nested_gun_model',
              workInProgress: false,
            },
          ],
        },
      },
    ]);
    expect(built.issues).toEqual([]);
    const created = new ItemFactory().create(built.registry, 'fixture_nested_gun_item');
    expect(created.slots?.[parentSlot.id]?.type).toBe('fixture_nested_att_item');
    expect(created.slots?.[parentSlot.id]?.slots).toEqual({});
    const restored = restoreItem(built.registry, snapshotItem(created));
    expect(restored.slots?.[parentSlot.id]?.type).toBe('fixture_nested_att_item');
    expect(restored.slots?.[parentSlot.id]?.slots).toEqual({});
  });

  it('attributes raw material budget exhaustion to the dominant source across the full registry regardless of order', () => {
    const rawInputs = {
      source: 'fixture-raw-budget-inputs.json',
      data: {
        items: [
          {
            id: 'fixture_raw_in_a',
            name: 'Raw A',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
          {
            id: 'fixture_raw_in_b',
            name: 'Raw B',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
        ],
      },
    };
    const makeRecipesSource = (source: string, prefix: string, inputItem: string, count: number) => ({
      source,
      data: {
        items: [
          {
            id: `${prefix}_out`,
            name: `${prefix}_out`,
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
        ],
        recipes: Array.from({ length: count }, (_, i) => ({
          id: `${prefix}_r_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: `${prefix}_out`, count: 1 as const },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [Array.from({ length: 1000 }, () => ({ item: inputItem, count: 1 }))],
        })),
      },
    });
    // Source A (135 × 1,001 entries) is valid alone; Source B (265 × 1,001 entries) exceeds the entry limit alone.
    const sourceA = makeRecipesSource('fixture-raw-a.json', 'fixture_raw_a', 'fixture_raw_in_a', 135);
    const sourceB = makeRecipesSource('fixture-raw-b.json', 'fixture_raw_b', 'fixture_raw_in_b', 265);
    for (const ordered of [
      [baseSupport, rawInputs, sourceA, sourceB],
      [baseSupport, rawInputs, sourceB, sourceA],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-raw-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(built.registry.recipes.has('fixture_raw_a_r_0')).toBe(true);
      expect(built.registry.recipes.has('fixture_raw_b_r_0')).toBe(false);
    }

    // Exhausting only the operation budget blames the op-heavy source even when another source holds more entries.
    const entryHeavySource = makeRecipesSource(
      'fixture-raw-entry-heavy.json',
      'fixture_raw_eh',
      'fixture_raw_in_a',
      120,
    );
    const makeSimpleOpsSource = (source: string, prefix: string, inputItem: string, count: number) => ({
      source,
      data: {
        items: [
          {
            id: `${prefix}_out`,
            name: `${prefix}_out`,
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
        ],
        recipes: Array.from({ length: count }, (_, i) => ({
          id: `${prefix}_r_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: `${prefix}_out`, count: 1 as const },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: inputItem, count: 1 }]],
        })),
      },
    });
    // Total ops = 120 + 33,000 + 32,700 = 65,820 (> 65,536); total entries = 120,120 + 66,000 + 65,400 = 251,520 (<= 262,144).
    const opsHeavyA = makeSimpleOpsSource('fixture-raw-ops-a.json', 'fixture_raw_oa', 'fixture_raw_in_a', 33_000);
    const opsHeavyB = makeSimpleOpsSource('fixture-raw-ops-b.json', 'fixture_raw_ob', 'fixture_raw_in_b', 32_700);
    for (const ordered of [
      [baseSupport, rawInputs, entryHeavySource, opsHeavyB, opsHeavyA],
      [baseSupport, rawInputs, opsHeavyA, opsHeavyB, entryHeavySource],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-raw-ops-a.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(built.registry.recipes.has('fixture_raw_eh_r_0')).toBe(true);
      expect(built.registry.recipes.has('fixture_raw_ob_r_0')).toBe(true);
      expect(built.registry.recipes.has('fixture_raw_oa_r_0')).toBe(false);
    }
  });

  it('screens multi-target furniture dominance via indexed destructive SCCs without quadratic destructive scans', () => {
    const validMaterial = [...baseRegistry.furnitureMaterials.keys()][0]!;
    const buildMultiTargetRegistry = (count: number, lastTakeApartCount: number) => {
      const items = Array.from({ length: count }, (_, i) => [
        {
          id: `fixture_mtd_b_${i}`,
          name: `MB${i}`,
          category: 'material' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        {
          id: `fixture_mtd_a_${i}`,
          name: `MA${i}`,
          category: 'misc' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
          unpack: { item: `fixture_mtd_b_${i}`, count: 1, simSeconds: 1 },
        },
      ]).flat();
      return overlayContent(cloneBaseRegistry(), [
        {
          source: 'fixture-multi-target-dominance.json',
          data: {
            items,
            furniture: [
              {
                id: 'fixture_mtd_furn',
                name: 'MTD Furn',
                size: [1, 1, 1],
                color: '#808080',
                massKg: 5,
                breach: fixtureBreach(),
                material: validMaterial,
                ruin: {
                  debris: Array.from({ length: count }, (_, i) => ({ item: `fixture_mtd_a_${i}`, count: 1 })),
                },
                takeApart: {
                  yield: {
                    timeGameMinutes: 2,
                    skill: 'crafting',
                    yields: Array.from({ length: count }, (_, i) => ({
                      item: `fixture_mtd_b_${i}`,
                      count: i + 1 === count ? lastTakeApartCount : 1,
                      fractions: [0.5, 1] as [number, number],
                      rounding: 'floor' as const,
                    })),
                  },
                },
              },
            ],
          },
        },
      ]);
    };

    const countMapIterations = (fn: () => void): number => {
      const original = Map.prototype[Symbol.iterator];
      let entriesYielded = 0;
      Map.prototype[Symbol.iterator] = function () {
        const inner = original.call(this);
        const next = inner.next.bind(inner);
        inner.next = () => {
          const step = next();
          if (!step.done) {
            entriesYielded += 1;
          }
          return step;
        };
        return inner;
      };
      try {
        fn();
      } finally {
        Map.prototype[Symbol.iterator] = original;
      }
      return entriesYielded;
    };

    const safe200 = buildMultiTargetRegistry(200, 2);
    const safe400 = buildMultiTargetRegistry(400, 2);
    let safe200Issues: ReturnType<typeof reversibleFamilyIssues> = [];
    let safe400Issues: ReturnType<typeof reversibleFamilyIssues> = [];
    const iters200 = countMapIterations(() => {
      safe200Issues = reversibleFamilyIssues(safe200);
    });
    const iters400 = countMapIterations(() => {
      safe400Issues = reversibleFamilyIssues(safe400);
    });
    expect(safe200Issues).toEqual([]);
    expect(safe400Issues).toEqual([]);
    // Unindexed destructive scans would add 400^2 - 200^2 = 120,000 Map iterations; indexed screening grows linearly.
    expect(iters400 - iters200).toBeLessThan(20_000);

    const dominating = buildMultiTargetRegistry(32, 1);
    expect(reversibleFamilyIssues(dominating)).toContainEqual(
      expect.objectContaining({
        section: 'furniture',
        id: 'fixture_mtd_furn',
        path: '.ruin.debris',
        message: expect.stringContaining('matches or exceeds max intact take-apart yield'),
      }),
    );
  });

  it('validates shared default-attachment models, recipes, and reversible audits with cached O(N) work', () => {
    const firearmDonor = [...baseRegistry.items.values()].find((item) => {
      const model = item.model ? baseRegistry.models.get(item.model) : undefined;
      return Boolean(item.firearm && model?.gun?.attachments?.length && model.gun.attachmentSlots?.length);
    })!;
    const baseGunModel = baseRegistry.models.get(firearmDonor.model!)!;
    const templateAttachment = baseGunModel.gun!.attachments![0]!;
    const templateAttachItem = [...baseRegistry.items.values()].find(
      (item) => item.model && baseRegistry.models.get(item.model)?.gun?.attachment?.id === templateAttachment.id,
    )!;
    const { parts: _attachParts, ...baseAttachAtomModel } = baseRegistry.models.get(templateAttachItem.model!)!;
    const { parts: _gunParts, ...baseGunAtomModel } = baseGunModel;
    const sounds = [...baseRegistry.sounds.values()];

    const makeSharedFixture = (itemCount: number, slotCount: number, distinctAttachments: boolean) => {
      const sharedSlots = Array.from({ length: slotCount }, (_, i) => ({
        id: `fixture_m_${i}`,
        mount: 'muzzle' as const,
        position: [0, 0, 0.3] as [number, number, number],
        direction: [0, 0, 1] as [number, number, number],
        up: [0, 1, 0] as [number, number, number],
      }));
      const attachCount = distinctAttachments ? slotCount : 1;
      const attachMetas = Array.from({ length: attachCount }, (_, i) => ({
        id: `fixture_shared_muzzle_att_${i}`,
        kind: 'muzzle-device' as const,
        mount: 'muzzle' as const,
        mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
        properties: {},
      }));
      const sharedAttachments = sharedSlots.map((slot, i) => ({
        ...attachMetas[distinctAttachments ? i : 0]!,
        node: templateAttachment.node,
        mountedAt: slot.id,
      }));
      const attachModels = attachMetas.map((meta, i) => ({
        ...baseAttachAtomModel,
        id: `fixture_shared_muzzle_model_${i}`,
        gun: { attachment: meta },
      }));
      const attachItems = attachMetas.map((_, i) => ({
        id: `fixture_shared_muzzle_item_${i}`,
        name: `Muz ${i}`,
        category: 'misc' as const,
        weight: 10,
        size: [1, 1] as [number, number],
        model: `fixture_shared_muzzle_model_${i}`,
        workInProgress: false,
      }));
      const sharedGuns = Array.from({ length: itemCount }, (_, i) => ({
        id: `fixture_shared_gun_${i}`,
        name: `G${i}`,
        category: 'weapon' as const,
        weight: 1000,
        size: firearmDonor.size,
        firearm: firearmDonor.firearm,
        model: 'fixture_shared_gun_model',
        workInProgress: false,
      }));
      const rawInputItem = {
        id: 'fixture_shared_raw_input',
        name: 'Shared raw input',
        category: 'material' as const,
        weight: 10,
        size: [1, 1] as [number, number],
        workInProgress: false,
      };
      const recipes = Array.from({ length: itemCount }, (_, i) => ({
        id: `fixture_craft_shared_gun_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { item: `fixture_shared_gun_${i}`, count: 1 as const },
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: rawInputItem.id, count: 1 }]],
      }));
      return [
        baseSupport,
        {
          source: 'fixture-shared-attachments.json',
          data: {
            sounds,
            models: [
              ...attachModels,
              {
                ...baseGunAtomModel,
                id: 'fixture_shared_gun_model',
                collision: baseAttachAtomModel.collision,
                gun: {
                  ...baseGunModel.gun!,
                  attachmentSlots: sharedSlots,
                  attachments: sharedAttachments,
                  compatibility: undefined,
                  compatibilityPairs: undefined,
                },
              },
            ],
            items: [rawInputItem, ...attachItems, ...sharedGuns],
            recipes,
          },
        },
      ];
    };

    const countItemMapEnumerations = <T>(fn: () => T): { result: T; itemValuesYielded: number } => {
      const originalValues = Map.prototype.values;
      let itemValuesYielded = 0;
      Map.prototype.values = function () {
        const inner = originalValues.call(this);
        if (!this.has('fixture_shared_gun_0')) {
          return inner;
        }
        const next = inner.next.bind(inner);
        inner.next = () => {
          const step = next();
          if (!step.done) {
            itemValuesYielded += 1;
          }
          return step;
        };
        return inner;
      };
      try {
        const result = fn();
        return { result, itemValuesYielded };
      } finally {
        Map.prototype.values = originalValues;
      }
    };

    // Distinct-mount shared model with recipes: uncached attachment lookups would enumerate >250k entries in admission
    // and >800k in reversible-family auditing at N=64; cached indexes stay strictly linear in item count.
    const distinctRun = countItemMapEnumerations(() => buildRegistry(makeSharedFixture(64, 64, true)));
    expect(distinctRun.result.issues).toEqual([]);
    expect(distinctRun.result.registry.items.has('fixture_shared_gun_63')).toBe(true);
    expect(distinctRun.itemValuesYielded).toBeLessThan(distinctRun.result.registry.items.size * 30);

    const sharedModel = distinctRun.result.registry.models.get('fixture_shared_gun_model')!;
    let attachmentIndexReads = 0;
    const rawAttachments = sharedModel.gun!.attachments!;
    sharedModel.gun!.attachments = new Proxy(rawAttachments, {
      get(target, prop, receiver) {
        if (typeof prop === 'string' && ARRAY_INDEX_KEY.test(prop)) {
          attachmentIndexReads += 1;
        }
        return Reflect.get(target, prop, receiver);
      },
    });
    const auditRun = countItemMapEnumerations(() => reversibleFamilyIssues(distinctRun.result.registry));
    expect(auditRun.result).toEqual([]);
    expect(auditRun.itemValuesYielded).toBeLessThan(distinctRun.result.registry.items.size * 10);
    // The scoped fitted index reads the shared model's attachment list once for the entire audit.
    expect(attachmentIndexReads).toBeLessThanOrEqual(64 * 2);

    // 1,000 items sharing a 1,000-slot default-attachment model with recipes also stays linearly bounded.
    const largeRun = countItemMapEnumerations(() => buildRegistry(makeSharedFixture(1000, 1000, false)));
    expect(largeRun.result.issues).toEqual([]);
    expect(largeRun.result.registry.items.has('fixture_shared_gun_999')).toBe(true);
    expect(largeRun.itemValuesYielded).toBeLessThan(largeRun.result.registry.items.size * 30);
    const largeAudit = countItemMapEnumerations(() => reversibleFamilyIssues(largeRun.result.registry));
    expect(largeAudit.result).toEqual([]);
    expect(largeAudit.itemValuesYielded).toBeLessThan(largeRun.result.registry.items.size * 10);
  });

  it('attributes shared world recovery costs order-independently when competing sources place the same furniture', () => {
    const validMaterial = [...baseRegistry.furnitureMaterials.values()][0]!;
    const sharedSupport = {
      source: 'fixture-shared-world-support.json',
      data: {
        furnitureMaterials: [validMaterial],
        items: [
          {
            id: 'fixture_sw_input',
            name: 'SW Input',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
          {
            id: 'fixture_sw_debris',
            name: 'SW Debris',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
        ],
        furniture: [
          {
            id: 'fixture_sw_furn',
            name: 'Shared World Furniture',
            size: [1, 1, 1],
            color: '#808080',
            massKg: 5,
            breach: fixtureBreach(),
            material: validMaterial.id,
            ruin: { debris: [{ item: 'fixture_sw_debris', count: 1 }] },
          },
        ],
      },
    };
    const makeCompetingSource = (source: string, prefix: string) => ({
      source,
      data: {
        items: [
          {
            id: `${prefix}_out`,
            name: `${prefix}_out`,
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
        ],
        recipes: [
          ...Array.from({ length: 132 }, (_, i) => ({
            id: `${prefix}_r_${i}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { item: `${prefix}_out`, count: 1 as const },
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [Array.from({ length: 1000 }, () => ({ item: 'fixture_sw_input', count: 1 }))],
          })),
          {
            id: `${prefix}_place_furn`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { entity: 'fixture_sw_furn', count: 1 as const },
            placementReviewOrder: 'review-first',
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_sw_input', count: 1 }]],
          },
        ],
      },
    });
    const sourceA = makeCompetingSource('fixture-sw-a.json', 'fixture_sw_a');
    const sourceB = makeCompetingSource('fixture-sw-b.json', 'fixture_sw_b');
    const ab = buildRegistry([baseSupport, sharedSupport, sourceA, sourceB]);
    const ba = buildRegistry([baseSupport, sharedSupport, sourceB, sourceA]);
    expect(ab.issues).toHaveLength(1);
    expect(ba.issues).toHaveLength(1);
    expect(ab.issues[0]!.source).toBe(ba.issues[0]!.source);
    expect(ab.registry.recipes.has('fixture_sw_a_r_0')).toBe(ba.registry.recipes.has('fixture_sw_a_r_0'));
    expect(ab.registry.recipes.has('fixture_sw_b_r_0')).toBe(ba.registry.recipes.has('fixture_sw_b_r_0'));
    expect(ab.registry.recipes.has('fixture_sw_a_r_0') !== ab.registry.recipes.has('fixture_sw_b_r_0')).toBe(true);
  });

  it('accounts for duplicate salvage rows consistently across admission and raw-limit attribution', () => {
    const rawInputs = {
      source: 'fixture-dup-salvage-inputs.json',
      data: {
        items: [
          {
            id: 'fixture_ds_mat',
            name: 'DS Mat',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
          {
            id: 'fixture_ds_in',
            name: 'DS In',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
        ],
      },
    };
    // 300 salvage items × 1,000 identical rows collapse to 600 retained entries and fit comfortably alone.
    const dupSalvageSource = {
      source: 'fixture-dup-salvage-a.json',
      data: {
        items: Array.from({ length: 300 }, (_, i) => ({
          id: `fixture_ds_item_${i}`,
          name: `DS Item ${i}`,
          category: 'misc' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: Array.from({ length: 1000 }, () => ({ item: 'fixture_ds_mat', count: 1 })),
        })),
      },
    };
    // 265 recipes × 1,000 alternatives consume 265,265 retained entries and exceed the entry limit alone.
    const overEntriesSource = {
      source: 'fixture-dup-salvage-b.json',
      data: {
        items: [
          {
            id: 'fixture_ds_recipe_out',
            name: 'DS Recipe Out',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
        ],
        recipes: Array.from({ length: 265 }, (_, i) => ({
          id: `fixture_ds_r_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_ds_recipe_out', count: 1 as const },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [Array.from({ length: 1000 }, () => ({ item: 'fixture_ds_in', count: 1 }))],
        })),
      },
    };
    for (const ordered of [
      [baseSupport, rawInputs, dupSalvageSource, overEntriesSource],
      [baseSupport, rawInputs, overEntriesSource, dupSalvageSource],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-dup-salvage-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(built.registry.items.has('fixture_ds_item_0')).toBe(true);
      expect(built.registry.recipes.has('fixture_ds_r_0')).toBe(false);
    }

    // A single salvage item with 262,142 identical rows retains only 2 entries and succeeds in either order.
    const giantSingleSalvage = {
      source: 'fixture-giant-dup-salvage.json',
      data: {
        items: [
          {
            id: 'fixture_giant_dup_item',
            name: 'Giant Dup Salvage',
            category: 'misc',
            weight: 5,
            size: [1, 1],
            workInProgress: false,
            salvageTimeGameMinutes: 1,
            salvage: Array.from({ length: 262_142 }, () => ({ item: 'fixture_ds_mat', count: 1 })),
          },
        ],
      },
    };
    const smallSalvage = {
      source: 'fixture-small-salvage.json',
      data: {
        items: [
          {
            id: 'fixture_small_salvage_item',
            name: 'Small Salvage',
            category: 'misc',
            weight: 5,
            size: [1, 1],
            workInProgress: false,
            salvageTimeGameMinutes: 1,
            salvage: [{ item: 'fixture_ds_mat', count: 1 }],
          },
        ],
      },
    };
    for (const ordered of [
      [baseSupport, rawInputs, smallSalvage, giantSingleSalvage],
      [baseSupport, rawInputs, giantSingleSalvage, smallSalvage],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toEqual([]);
      expect(built.registry.items.has('fixture_giant_dup_item')).toBe(true);
      expect(built.registry.items.has('fixture_small_salvage_item')).toBe(true);
    }
  });

  it('caches shared block-material yield arrays across craftable blocks during raw-limit diagnosis', () => {
    const donorBlockMaterial = [...baseRegistry.blockMaterials.values()][0]!;
    const donorSounds = [
      ...new Set([donorBlockMaterial.blowSounds.noDamage, donorBlockMaterial.blowSounds.damage]),
    ].map((id) => baseRegistry.sounds.get(id)!);
    const sharedYieldLen = 2000;
    const countYieldArrayIterations = <T>(fn: () => T): { result: T; yieldsOnTargetLen: number } => {
      const original = Array.prototype[Symbol.iterator];
      let yieldsOnTargetLen = 0;
      Array.prototype[Symbol.iterator] = function () {
        const inner = original.call(this);
        if (this.length !== sharedYieldLen) {
          return inner;
        }
        const next = inner.next.bind(inner);
        inner.next = () => {
          const step = next();
          if (!step.done) {
            yieldsOnTargetLen += 1;
          }
          return step;
        };
        return inner;
      };
      try {
        const result = fn();
        return { result, yieldsOnTargetLen };
      } finally {
        Array.prototype[Symbol.iterator] = original;
      }
    };

    const dupMatSupport = {
      source: 'fixture-shared-bm-support.json',
      data: {
        sounds: donorSounds,
        items: [
          {
            id: 'fixture_sbm_mat',
            name: 'SBM Mat',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
        ],
        blockMaterials: [
          {
            ...donorBlockMaterial,
            id: 'fixture_sbm_material',
            breakable: false,
            crumblesUnderLoad: false,
            rubble: [],
            flammability: undefined,
            fallsTo: {
              yields: Array.from({ length: sharedYieldLen }, () => ({ item: 'fixture_sbm_mat', count: 1 })),
            },
          },
        ],
      },
    };
    const manyBlocks = {
      source: 'fixture-shared-bm-blocks.json',
      data: {
        blocks: Array.from({ length: 500 }, (_, i) => ({
          id: `fixture_sbm_block_${i}`,
          name: `SBM Block ${i}`,
          color: '#7a5534',
          solid: true,
          opaque: true,
          material: 'fixture_sbm_material',
        })),
        recipes: Array.from({ length: 500 }, (_, i) => ({
          id: `fixture_sbm_place_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { block: `fixture_sbm_block_${i}`, count: 1 as const },
          placementReviewOrder: 'spot-first',
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_sbm_mat', count: sharedYieldLen }]],
        })),
      },
    };
    const overEntries = {
      source: 'fixture-shared-bm-over.json',
      data: {
        items: [
          {
            id: 'fixture_sbm_over_out',
            name: 'SBM Over Out',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
        ],
        recipes: Array.from({ length: 265 }, (_, i) => ({
          id: `fixture_sbm_over_r_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_sbm_over_out', count: 1 as const },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [Array.from({ length: 1000 }, () => ({ item: 'fixture_sbm_mat', count: 1 }))],
        })),
      },
    };

    const dupRun = countYieldArrayIterations(() =>
      buildRegistry([baseSupport, dupMatSupport, manyBlocks, overEntries]),
    );
    expect(dupRun.result.issues).toEqual([
      expect.objectContaining({
        source: 'fixture-shared-bm-over.json',
        message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
      }),
    ]);
    expect(dupRun.result.registry.blocks.some((block) => block.id === 'fixture_sbm_block_499')).toBe(true);
    // Uncached diagnosis across 500 blocks would iterate 500 × 2,000 = 1,000,000 rows; cached collapse stays O(1) per block.
    expect(dupRun.yieldsOnTargetLen).toBeLessThan(20_000);

    // Distinct 2,000-row material shared across 200 blocks trips the entry budget (400k+ entries) and diagnoses in O(1) per block.
    const distinctMatSupport = {
      source: 'fixture-distinct-bm-support.json',
      data: {
        sounds: donorSounds,
        items: Array.from({ length: sharedYieldLen }, (_, i) => ({
          id: `fixture_dbm_mat_${i}`,
          name: `DBM ${i}`,
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        })),
        blockMaterials: [
          {
            ...donorBlockMaterial,
            id: 'fixture_dbm_material',
            breakable: false,
            crumblesUnderLoad: false,
            rubble: [],
            flammability: undefined,
            fallsTo: {
              yields: Array.from({ length: sharedYieldLen }, (_, i) => ({ item: `fixture_dbm_mat_${i}`, count: 1 })),
            },
          },
        ],
      },
    };
    const distinctBlocks = {
      source: 'fixture-distinct-bm-blocks.json',
      data: {
        blocks: Array.from({ length: 200 }, (_, i) => ({
          id: `fixture_dbm_block_${i}`,
          name: `DBM Block ${i}`,
          color: '#7a5534',
          solid: true,
          opaque: true,
          material: 'fixture_dbm_material',
        })),
        recipes: Array.from({ length: 200 }, (_, i) => ({
          id: `fixture_dbm_place_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { block: `fixture_dbm_block_${i}`, count: 1 as const },
          placementReviewOrder: 'spot-first',
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_dbm_mat_0', count: 1 }]],
        })),
      },
    };
    const distinctRun = countYieldArrayIterations(() =>
      buildRegistry([baseSupport, distinctMatSupport, distinctBlocks]),
    );
    expect(distinctRun.result.issues).toEqual([
      expect.objectContaining({
        source: 'fixture-distinct-bm-blocks.json',
        message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
      }),
    ]);
    expect(distinctRun.yieldsOnTargetLen).toBeLessThan(20_000);
  });

  it('bounds fitted-slot expansion memory on oversized consumable chains during admission and direct queries', () => {
    const chainLength = 4000;
    const chainItems = Array.from({ length: chainLength }, (_, i) => ({
      id: `fixture_chain_${i}`,
      name: `Chain ${i}`,
      category: 'misc' as const,
      weight: 1,
      size: [1, 1] as [number, number],
      workInProgress: false,
      ...(i + 1 < chainLength
        ? {
            consumableSlot: {
              accepts: [`fixture_chain_${i + 1}`],
              comesWith: `fixture_chain_${i + 1}`,
              swapSimSeconds: 5,
              drainPerGameHour: 1,
            },
          }
        : {}),
      ...(i > 0 ? { consumable: { capacity: 1 } } : {}),
    }));
    const chainMod = {
      source: 'fixture-oversized-chain.json',
      data: {
        items: chainItems,
        recipes: [
          {
            id: 'fixture_craft_chain_head',
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { item: 'fixture_chain_0', count: 1 as const },
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'part_a', count: 1 }]],
          },
        ],
      },
    };

    const countMapSets = <T>(fn: () => T): { result: T; mapSets: number } => {
      const originalSet = Map.prototype.set;
      let mapSets = 0;
      Map.prototype.set = function (key, value) {
        mapSets += 1;
        return originalSet.call(this, key, value);
      };
      try {
        const result = fn();
        return { result, mapSets };
      } finally {
        Map.prototype.set = originalSet;
      }
    };

    // Admission rejects the oversized chain without building N(N-1)/2 (~8M) transitive descendant maps.
    const admitted = countMapSets(() => buildRegistry([baseSupport, chainMod]));
    expect(admitted.result.issues).toContainEqual(
      expect.objectContaining({
        source: 'fixture-oversized-chain.json',
        message: expect.stringContaining(`default fitted slot expansion exceeds ${MAX_DEFAULT_FITTED_NODES} items`),
      }),
    );
    expect(admitted.result.registry.items.has('fixture_chain_0')).toBe(false);
    expect(admitted.mapSets).toBeLessThan(chainLength * 80);

    // Direct factory-count and scoped-index queries over an unvalidated 4,000-node chain also stay strictly O(V + E).
    const unvalidated = overlayContent(cloneBaseRegistry(), [chainMod]);
    const directCounts = new Map<string, bigint>();
    const directRun = countMapSets(() => addFactoryCreatedItems(unvalidated, directCounts, 'fixture_chain_0', 1));
    expect(directCounts.size).toBe(chainLength);
    expect(directRun.mapSets).toBeLessThan(chainLength * 10);

    const indexed = createFittedItemIndex(unvalidated);
    const indexedRun = countMapSets(() => indexedFittedDistinctCount(indexed, 'fixture_chain_0'));
    expect(indexedRun.result).toBe(chainLength - 1);
    expect(indexedRun.mapSets).toBeLessThan(chainLength * 10);
    expect(indexed.cachedEntries).toBe(0);
  });

  it('observes same-size registry overrides on default attachments after warming fitted item queries', () => {
    const reg = cloneBaseRegistry();
    const gun = [...reg.items.values()].find((item) => {
      const model = item.model ? reg.models.get(item.model) : undefined;
      return Boolean(item.firearm && model?.gun?.attachments?.length);
    })!;
    const gunModel = reg.models.get(gun.model!)!;
    const defaultAttachment = gunModel.gun!.attachments![0]!;
    const attachmentItem = [...reg.items.values()].find(
      (item) => item.model && reg.models.get(item.model)?.gun?.attachment?.id === defaultAttachment.id,
    )!;
    const beforeCounts = new Map<string, bigint>();
    addFactoryCreatedItems(reg, beforeCounts, gun.id, 1);
    expect(reversibleFamilyIssues(reg)).toEqual([]);

    const consumable = [...reg.items.values()].find((item) => item.consumable && !beforeCounts.has(item.id))!;
    const itemsSizeBefore = reg.items.size;
    const modelsSizeBefore = reg.models.size;
    const itemsRefBefore = reg.items;
    const modelsRefBefore = reg.models;

    overlayContent(reg, [
      {
        source: 'fixture-same-size-attachment-override.json',
        data: {
          items: [
            {
              ...attachmentItem,
              consumableSlot: {
                accepts: [consumable.id],
                comesWith: consumable.id,
                swapSimSeconds: 5,
                drainPerGameHour: 1,
              },
            },
          ],
        },
      },
    ]);

    expect(reg.items).toBe(itemsRefBefore);
    expect(reg.models).toBe(modelsRefBefore);
    expect(reg.items.size).toBe(itemsSizeBefore);
    expect(reg.models.size).toBe(modelsSizeBefore);

    const created = new ItemFactory().create(reg, gun.id);
    const fittedAttachment = created.slots?.[defaultAttachment.mountedAt];
    expect(fittedAttachment?.type).toBe(attachmentItem.id);
    expect(fittedAttachment?.slots?.consumable?.type).toBe(consumable.id);

    const countInTree = (node: typeof created): number => {
      let count = node.type === consumable.id ? 1 : 0;
      for (const child of Object.values(node.slots ?? {})) {
        count += countInTree(child);
      }
      return count;
    };
    const expectedConsumables = countInTree(created);
    expect(expectedConsumables).toBeGreaterThanOrEqual(1);

    const afterCounts = new Map<string, bigint>();
    addFactoryCreatedItems(reg, afterCounts, gun.id, 1);
    expect(afterCounts.get(consumable.id)).toBe(BigInt(expectedConsumables));
    expect(defaultFittedEntries(reg, reg.items.get(attachmentItem.id)!)).toContainEqual({
      slot: 'consumable',
      item: consumable.id,
    });
  });

  it('attributes shared single-item unpack collapse work order-independently across competing sources', () => {
    const rawSupport = {
      source: 'fixture-shared-unpack-support.json',
      data: {
        items: [
          {
            id: 'fixture_su_raw',
            name: 'SU Raw',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
        ],
      },
    };
    const makeCompeting = (source: string, prefix: string) => ({
      source,
      data: {
        items: [
          {
            id: `${prefix}_pack`,
            name: `${prefix} Pack`,
            category: 'misc' as const,
            weight: 2,
            size: [1, 1] as [number, number],
            workInProgress: false,
            unpack: { item: 'fixture_su_raw', count: 1, simSeconds: 1 },
          },
          {
            id: `${prefix}_salvage`,
            name: `${prefix} Salvage`,
            category: 'misc' as const,
            weight: 5,
            size: [1, 1] as [number, number],
            workInProgress: false,
            salvageTimeGameMinutes: 1,
            salvage: Array.from({ length: 524_290 }, () => ({ item: 'fixture_su_raw', count: 1 })),
          },
        ],
      },
    });
    const sourceA = makeCompeting('fixture-su-a.json', 'fixture_su_a');
    const sourceB = makeCompeting('fixture-su-b.json', 'fixture_su_b');
    const ab = buildRegistry([baseSupport, rawSupport, sourceA, sourceB]);
    const ba = buildRegistry([baseSupport, rawSupport, sourceB, sourceA]);
    expect(ab.issues).toHaveLength(1);
    expect(ba.issues).toHaveLength(1);
    expect(ab.issues[0]!.message).toContain('material-cycle analysis exceeded its work limit');
    expect(ba.issues[0]!.message).toContain('material-cycle analysis exceeded its work limit');
    expect(ab.issues[0]!.source).toBe(ba.issues[0]!.source);
    expect(ab.registry.items.has('fixture_su_a_pack')).toBe(ba.registry.items.has('fixture_su_a_pack'));
    expect(ab.registry.items.has('fixture_su_b_pack')).toBe(ba.registry.items.has('fixture_su_b_pack'));
    expect(ab.registry.items.has('fixture_su_a_pack') !== ab.registry.items.has('fixture_su_b_pack')).toBe(true);
  });

  it('ignores unreachable world tables and admission cache order when diagnosing work-limit blame', () => {
    const donorBlockMaterial = [...baseRegistry.blockMaterials.values()][0]!;
    const donorSounds = [
      ...new Set([donorBlockMaterial.blowSounds.noDamage, donorBlockMaterial.blowSounds.damage]),
    ].map((id) => baseRegistry.sounds.get(id)!);
    const support = {
      source: 'fixture-unused-mat-support.json',
      data: {
        sounds: donorSounds,
        items: [
          {
            id: 'fixture_um_raw',
            name: 'UM Raw',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
        ],
        blockMaterials: [
          {
            ...donorBlockMaterial,
            id: 'fixture_um_end_mat',
            breakable: false,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: [],
            fallsTo: { block: 'fixture_um_rubble_end' },
          },
        ],
        blocks: [
          {
            id: 'fixture_um_rubble_end',
            name: 'UM Rubble End',
            color: '#666666',
            solid: true,
            opaque: true,
            material: 'fixture_um_end_mat',
          },
        ],
      },
    };
    const sourceD = {
      source: 'fixture-um-d.json',
      data: {
        items: [
          {
            id: 'fixture_um_d_salvage',
            name: 'UM D Salvage',
            category: 'misc' as const,
            weight: 5,
            size: [1, 1] as [number, number],
            workInProgress: false,
            salvageTimeGameMinutes: 1,
            salvage: Array.from({ length: 524_290 }, () => ({ item: 'fixture_um_raw', count: 1 })),
          },
        ],
        blockMaterials: [
          {
            ...donorBlockMaterial,
            id: 'fixture_um_unused_material',
            breakable: false,
            crumblesUnderLoad: false,
            flammability: undefined,
            fallsTo: { block: 'fixture_um_rubble_end' },
            rubble: Array.from({ length: 524_290 }, () => ({ item: 'fixture_um_raw', count: 1 })),
          },
        ],
      },
    };
    const sourceE = {
      source: 'fixture-um-e.json',
      data: {
        items: [
          {
            id: 'fixture_um_e_salvage',
            name: 'UM E Salvage',
            category: 'misc' as const,
            weight: 5,
            size: [1, 1] as [number, number],
            workInProgress: false,
            salvageTimeGameMinutes: 1,
            salvage: Array.from({ length: 524_290 }, () => ({ item: 'fixture_um_raw', count: 1 })),
          },
        ],
      },
    };
    const de = buildRegistry([baseSupport, support, sourceD, sourceE]);
    const ed = buildRegistry([baseSupport, support, sourceE, sourceD]);
    expect(de.issues).toHaveLength(1);
    expect(ed.issues).toHaveLength(1);
    expect(de.issues[0]!.message).toContain('material-cycle analysis exceeded its work limit');
    expect(ed.issues[0]!.message).toContain('material-cycle analysis exceeded its work limit');
    expect(de.issues[0]!.source).toBe(ed.issues[0]!.source);
    expect(de.registry.items.has('fixture_um_d_salvage')).toBe(ed.registry.items.has('fixture_um_d_salvage'));
    expect(de.registry.items.has('fixture_um_e_salvage')).toBe(ed.registry.items.has('fixture_um_e_salvage'));
  });

  it('attributes shared block recovery costs by directed reachability without blaming downstream-only placers', () => {
    const donorBlockMaterial = [...baseRegistry.blockMaterials.values()][0]!;
    const donorSounds = [
      ...new Set([donorBlockMaterial.blowSounds.noDamage, donorBlockMaterial.blowSounds.damage]),
    ].map((id) => baseRegistry.sounds.get(id)!);
    const rubbleItemCount = 2000;
    const upstreamBlockCount = 200;
    const support = {
      source: 'fixture-dir-block-support.json',
      data: {
        sounds: donorSounds,
        items: [
          {
            id: 'fixture_db_input',
            name: 'DB Input',
            category: 'material',
            weight: 1,
            size: [1, 1],
            workInProgress: false,
          },
          ...Array.from({ length: rubbleItemCount }, (_, i) => ({
            id: `fixture_db_out_${i}`,
            name: `DB Out ${i}`,
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          })),
        ],
        blockMaterials: [
          {
            ...donorBlockMaterial,
            id: 'fixture_db_end_mat',
            breakable: false,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: [],
            fallsTo: { block: 'fixture_db_end' },
          },
          {
            ...donorBlockMaterial,
            id: 'fixture_db_heavy_mat',
            breakable: true,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: Array.from({ length: rubbleItemCount }, (_, i) => ({ item: `fixture_db_out_${i}`, count: 1 })),
            fallsTo: { block: 'fixture_db_end' },
          },
        ],
        blocks: [
          {
            id: 'fixture_db_end',
            name: 'DB End Block',
            color: '#666666',
            solid: true,
            opaque: true,
            material: 'fixture_db_end_mat',
          },
          ...Array.from({ length: upstreamBlockCount }, (_, i) => ({
            id: `fixture_db_up_${i}`,
            name: `DB Upstream ${i}`,
            color: '#7a5534',
            solid: true,
            opaque: true,
            material: 'fixture_db_heavy_mat',
          })),
        ],
      },
    };
    const makeUpstreamPlacer = (source: string, prefix: string) => ({
      source,
      data: {
        recipes: Array.from({ length: upstreamBlockCount }, (_, i) => ({
          id: `${prefix}_place_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { block: `fixture_db_up_${i}`, count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_db_input', count: 1 }]],
        })),
      },
    });
    const sourceA = makeUpstreamPlacer('fixture-db-a.json', 'fixture_db_a');
    const sourceB = makeUpstreamPlacer('fixture-db-b.json', 'fixture_db_b');
    const sourceC = {
      source: 'fixture-db-c.json',
      data: {
        recipes: Array.from({ length: 201 }, (_, i) => ({
          id: `fixture_db_c_end_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { block: 'fixture_db_end', count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_db_input', count: 1 }]],
        })),
      },
    };

    const alone = buildRegistry([baseSupport, support, sourceC]);
    expect(alone.issues).toEqual([]);
    expect(alone.registry.recipes.has('fixture_db_c_end_200')).toBe(true);

    for (const ordered of [
      [baseSupport, support, sourceA, sourceB, sourceC],
      [baseSupport, support, sourceC, sourceB, sourceA],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toHaveLength(2);
      expect(new Set(built.issues.map((issue) => issue.source))).toEqual(
        new Set(['fixture-db-a.json', 'fixture-db-b.json']),
      );
      expect(built.registry.recipes.has('fixture_db_c_end_200')).toBe(true);
      expect(built.registry.recipes.has('fixture_db_a_place_0')).toBe(false);
      expect(built.registry.recipes.has('fixture_db_b_place_0')).toBe(false);
    }
  });

  it('bounds diagnostic map allocations when many salvage items reference a heavily fitted item', () => {
    const attachmentCount = 500;
    const salvageItemCount = 3000;
    const firearmDonor = [...baseRegistry.items.values()].find((item) => {
      const model = item.model ? baseRegistry.models.get(item.model) : undefined;
      return Boolean(item.firearm && model?.gun?.attachments?.length && model.gun.attachmentSlots?.length);
    })!;
    const baseGunModel = baseRegistry.models.get(firearmDonor.model!)!;
    const templateAttachment = baseGunModel.gun!.attachments![0]!;
    const templateAttachItem = [...baseRegistry.items.values()].find(
      (item) => item.model && baseRegistry.models.get(item.model)?.gun?.attachment?.id === templateAttachment.id,
    )!;
    const { parts: _attachParts, ...baseAttachAtomModel } = baseRegistry.models.get(templateAttachItem.model!)!;
    const { parts: _gunParts, ...baseGunAtomModel } = baseGunModel;
    const sounds = [...baseRegistry.sounds.values()];
    const slots = Array.from({ length: attachmentCount }, (_, i) => ({
      id: `fixture_bf_slot_${i}`,
      mount: 'muzzle' as const,
      position: [0, 0, 0.3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    }));
    const attachMetas = Array.from({ length: attachmentCount }, (_, i) => ({
      id: `fixture_bf_att_${i}`,
      kind: 'muzzle-device' as const,
      mount: 'muzzle' as const,
      mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
      properties: {},
    }));
    const attachments = slots.map((slot, i) => ({
      ...attachMetas[i]!,
      node: templateAttachment.node,
      mountedAt: slot.id,
    }));
    const fittedSupport = {
      source: 'fixture-bounded-fitted-support.json',
      data: {
        sounds,
        models: [
          {
            ...baseGunAtomModel,
            id: 'fixture_bf_gun_model',
            collision: baseAttachAtomModel.collision,
            gun: {
              ...baseGunModel.gun!,
              attachmentSlots: slots,
              attachments,
              compatibility: undefined,
              compatibilityPairs: undefined,
            },
          },
          ...attachMetas.map((meta, i) => ({
            ...baseAttachAtomModel,
            id: `fixture_bf_att_model_${i}`,
            gun: { attachment: meta },
          })),
        ],
        items: [
          {
            id: 'fixture_bf_gun',
            name: 'BF Gun',
            category: 'weapon' as const,
            weight: 1000,
            size: firearmDonor.size,
            firearm: firearmDonor.firearm,
            workInProgress: false,
            model: 'fixture_bf_gun_model',
          },
          ...attachMetas.map((_, i) => ({
            id: `fixture_bf_att_item_${i}`,
            name: `BF Att ${i}`,
            category: 'misc' as const,
            weight: 10,
            size: [1, 1] as [number, number],
            workInProgress: false,
            model: `fixture_bf_att_model_${i}`,
          })),
        ],
      },
    };
    const manySalvage = {
      source: 'fixture-bounded-fitted-salvage.json',
      data: {
        items: Array.from({ length: salvageItemCount }, (_, i) => ({
          id: `fixture_bf_salvage_${i}`,
          name: `BF Salvage ${i}`,
          category: 'misc' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: [{ item: 'fixture_bf_gun', count: 1 }],
        })),
      },
    };
    const innocent = {
      source: 'fixture-bounded-fitted-innocent.json',
      data: {
        items: [
          {
            id: 'fixture_bf_innocent',
            name: 'BF Innocent',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
        ],
      },
    };

    const originalSet = Map.prototype.set;
    let mapSets = 0;
    Map.prototype.set = function (key, value) {
      mapSets += 1;
      return originalSet.call(this, key, value);
    };
    let built: ReturnType<typeof buildRegistry>;
    try {
      built = buildRegistry([baseSupport, fittedSupport, manySalvage, innocent]);
    } finally {
      Map.prototype.set = originalSet;
    }

    expect(built.issues).toEqual([
      expect.objectContaining({
        source: 'fixture-bounded-fitted-salvage.json',
        message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
      }),
    ]);
    expect(built.registry.items.has('fixture_bf_innocent')).toBe(true);
    expect(built.registry.items.has('fixture_bf_salvage_0')).toBe(false);
    // Retaining a 501-entry map per salvage item during diagnosis would exceed 1.5M additional Map.set calls alone.
    expect(mapSets).toBeLessThan(900_000);
  });

  it('ranks exact shared fitted-model retention instead of approximate upper bounds across competing sources', () => {
    const attachmentCount = 500;
    const gunCount = 1250;
    const firearmDonor = [...baseRegistry.items.values()].find((item) => {
      const model = item.model ? baseRegistry.models.get(item.model) : undefined;
      return Boolean(item.firearm && model?.gun?.attachments?.length && model.gun.attachmentSlots?.length);
    })!;
    const baseGunModel = baseRegistry.models.get(firearmDonor.model!)!;
    const templateAttachment = baseGunModel.gun!.attachments![0]!;
    const templateAttachItem = [...baseRegistry.items.values()].find(
      (item) => item.model && baseRegistry.models.get(item.model)?.gun?.attachment?.id === templateAttachment.id,
    )!;
    const { parts: _attachParts, ...baseAttachAtomModel } = baseRegistry.models.get(templateAttachItem.model!)!;
    const { parts: _gunParts, ...baseGunAtomModel } = baseGunModel;
    const sounds = [...baseRegistry.sounds.values()];
    const slots = Array.from({ length: attachmentCount }, (_, i) => ({
      id: `fixture_f1_slot_${i}`,
      mount: 'muzzle' as const,
      position: [0, 0, 0.3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    }));
    const attachMetas = Array.from({ length: attachmentCount }, (_, i) => ({
      id: `fixture_f1_att_${i}`,
      kind: 'muzzle-device' as const,
      mount: 'muzzle' as const,
      mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
      properties: {},
    }));
    const attachments = slots.map((slot, i) => ({
      ...attachMetas[i]!,
      node: templateAttachment.node,
      mountedAt: slot.id,
    }));
    const support = {
      source: 'fixture-f1-support.json',
      data: {
        sounds,
        models: [
          {
            ...baseGunAtomModel,
            id: 'fixture_f1_gun_model',
            collision: baseAttachAtomModel.collision,
            gun: {
              ...baseGunModel.gun!,
              attachmentSlots: slots,
              attachments,
              compatibility: undefined,
              compatibilityPairs: undefined,
            },
          },
          ...attachMetas.map((meta, i) => ({
            ...baseAttachAtomModel,
            id: `fixture_f1_att_model_${i}`,
            gun: { attachment: meta },
          })),
        ],
        items: [
          {
            id: 'fixture_f1_mat',
            name: 'F1 Mat',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...attachMetas.map((_, i) => ({
            id: `fixture_f1_att_item_${i}`,
            name: `F1 Att ${i}`,
            category: 'misc' as const,
            weight: 10,
            size: [1, 1] as [number, number],
            workInProgress: false,
            model: `fixture_f1_att_model_${i}`,
          })),
          ...Array.from({ length: gunCount }, (_, i) => ({
            id: `fixture_f1_gun_${i}`,
            name: `F1 Gun ${i}`,
            category: 'weapon' as const,
            weight: 1000,
            size: firearmDonor.size,
            firearm: firearmDonor.firearm,
            workInProgress: false,
            model: 'fixture_f1_gun_model',
          })),
        ],
      },
    };
    const sourceA = {
      source: 'fixture-f1-a.json',
      data: {
        items: [
          {
            id: 'fixture_f1_salvage_a',
            name: 'F1 Salvage A',
            category: 'misc' as const,
            weight: 5,
            size: [1, 1] as [number, number],
            workInProgress: false,
            salvageTimeGameMinutes: 1,
            salvage: Array.from({ length: gunCount }, (_, i) => ({ item: `fixture_f1_gun_${i}`, count: 1 })),
          },
        ],
      },
    };
    const sourceB = {
      source: 'fixture-f1-b.json',
      data: {
        items: Array.from({ length: 900 }, (_, i) => ({
          id: `fixture_f1_salvage_b_${i}`,
          name: `F1 Salvage B ${i}`,
          category: 'misc' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: [
            { item: 'fixture_f1_gun_0', count: 1 },
            { item: 'fixture_f1_mat', count: 1 },
          ],
        })),
      },
    };

    expect(buildRegistry([baseSupport, support, sourceA]).issues).toEqual([]);
    expect(buildRegistry([baseSupport, support, sourceB]).issues.map((i) => i.source)).toEqual(['fixture-f1-b.json']);
    for (const ordered of [
      [baseSupport, support, sourceA, sourceB],
      [baseSupport, support, sourceB, sourceA],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-f1-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(built.registry.items.has('fixture_f1_salvage_a')).toBe(true);
      expect(built.registry.items.has('fixture_f1_salvage_b_0')).toBe(false);
    }
  });

  it('attributes solver-stage shared world recovery order-independently across competing sources', () => {
    const validMaterial = [...baseRegistry.furnitureMaterials.values()][0]!;
    const furnitureCount = 8;
    const support = {
      source: 'fixture-f2-support.json',
      data: {
        furnitureMaterials: [validMaterial],
        items: [
          {
            id: 'fixture_f2_raw',
            name: 'F2 Raw',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
        ],
        furniture: Array.from({ length: furnitureCount }, (_, i) => ({
          id: `fixture_f2_furn_${i}`,
          name: `F2 Furn ${i}`,
          size: [1, 1, 1] as [number, number, number],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: validMaterial.id,
          ruin: { debris: [{ item: 'fixture_f2_raw', count: 1 }] },
        })),
      },
    };
    const makeSource = (source: string, prefix: string, firstAltCount: number) => ({
      source,
      data: {
        recipes: Array.from({ length: furnitureCount }, (_, i) => ({
          id: `${prefix}_place_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { entity: `fixture_f2_furn_${i}`, count: 1 as const },
          placementReviewOrder: 'review-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [
            Array.from({ length: i === 0 ? firstAltCount : 1023 }, () => ({ item: 'fixture_f2_raw', count: 1 })),
          ],
        })),
      },
    });
    const sourceA = makeSource('fixture-f2-a.json', 'fixture_f2_a', 1023);
    const sourceB = makeSource('fixture-f2-b.json', 'fixture_f2_b', 1024);

    expect(buildRegistry([baseSupport, support, sourceA]).issues).toEqual([]);
    expect(buildRegistry([baseSupport, support, sourceB]).issues).toEqual([]);
    for (const ordered of [
      [baseSupport, support, sourceA, sourceB],
      [baseSupport, support, sourceB, sourceA],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-f2-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(built.registry.recipes.has('fixture_f2_a_place_0')).toBe(true);
      expect(built.registry.recipes.has('fixture_f2_b_place_0')).toBe(false);
    }
  });

  it('reuses decomposed model and consumable fitted summaries across distinct gun variants during diagnosis', () => {
    const attachmentCount = 500;
    const variantCount = 3000;
    const firearmDonor = [...baseRegistry.items.values()].find((item) => {
      const model = item.model ? baseRegistry.models.get(item.model) : undefined;
      return Boolean(item.firearm && model?.gun?.attachments?.length && model.gun.attachmentSlots?.length);
    })!;
    const baseGunModel = baseRegistry.models.get(firearmDonor.model!)!;
    const templateAttachment = baseGunModel.gun!.attachments![0]!;
    const templateAttachItem = [...baseRegistry.items.values()].find(
      (item) => item.model && baseRegistry.models.get(item.model)?.gun?.attachment?.id === templateAttachment.id,
    )!;
    const { parts: _attachParts, ...baseAttachAtomModel } = baseRegistry.models.get(templateAttachItem.model!)!;
    const { parts: _gunParts, ...baseGunAtomModel } = baseGunModel;
    const sounds = [...baseRegistry.sounds.values()];
    const slots = Array.from({ length: attachmentCount }, (_, i) => ({
      id: `fixture_f3_slot_${i}`,
      mount: 'muzzle' as const,
      position: [0, 0, 0.3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    }));
    const attachMetas = Array.from({ length: attachmentCount }, (_, i) => ({
      id: `fixture_f3_att_${i}`,
      kind: 'muzzle-device' as const,
      mount: 'muzzle' as const,
      mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
      properties: {},
    }));
    const attachments = slots.map((slot, i) => ({
      ...attachMetas[i]!,
      node: templateAttachment.node,
      mountedAt: slot.id,
    }));
    const support = {
      source: 'fixture-f3-support.json',
      data: {
        sounds,
        models: [
          {
            ...baseGunAtomModel,
            id: 'fixture_f3_gun_model',
            collision: baseAttachAtomModel.collision,
            gun: {
              ...baseGunModel.gun!,
              attachmentSlots: slots,
              attachments,
              compatibility: undefined,
              compatibilityPairs: undefined,
            },
          },
          // 131 distinct 500-attachment models queried first saturate the 65,536-entry LRU map cache before variants run.
          ...Array.from({ length: 131 }, (_, i) => ({
            ...baseGunAtomModel,
            id: `fixture_f3_sat_model_${String(i).padStart(3, '0')}`,
            collision: baseAttachAtomModel.collision,
            gun: {
              ...baseGunModel.gun!,
              attachmentSlots: slots,
              attachments,
              compatibility: undefined,
              compatibilityPairs: undefined,
            },
          })),
          ...attachMetas.map((meta, i) => ({
            ...baseAttachAtomModel,
            id: `fixture_f3_att_model_${i}`,
            gun: { attachment: meta },
          })),
        ],
        items: [
          {
            id: 'fixture_f3_batt',
            name: 'F3 Batt',
            category: 'material' as const,
            weight: 10,
            size: [1, 1] as [number, number],
            workInProgress: false,
            consumable: { capacity: 10 },
          },
          {
            id: 'fixture_f3_gun',
            name: 'F3 Gun',
            category: 'weapon' as const,
            weight: 1000,
            size: firearmDonor.size,
            firearm: firearmDonor.firearm,
            workInProgress: false,
            model: 'fixture_f3_gun_model',
          },
          ...Array.from({ length: 131 }, (_, i) => ({
            id: `fixture_f3_sat_gun_${String(i).padStart(3, '0')}`,
            name: `F3 Sat Gun ${i}`,
            category: 'weapon' as const,
            weight: 1000,
            size: firearmDonor.size,
            firearm: firearmDonor.firearm,
            workInProgress: false,
            model: `fixture_f3_sat_model_${String(i).padStart(3, '0')}`,
          })),
          ...attachMetas.map((_, i) => ({
            id: `fixture_f3_att_item_${i}`,
            name: `F3 Att ${i}`,
            category: 'misc' as const,
            weight: 10,
            size: [1, 1] as [number, number],
            workInProgress: false,
            model: `fixture_f3_att_model_${i}`,
          })),
          ...Array.from({ length: variantCount + 1000 }, (_, i) => ({
            id: `fixture_f3_var_${i}`,
            name: `FV${i}`,
            category: 'weapon' as const,
            weight: 1000,
            size: firearmDonor.size,
            firearm: firearmDonor.firearm,
            workInProgress: false,
            model: 'fixture_f3_gun_model',
            consumableSlot: {
              accepts: ['fixture_f3_batt'],
              comesWith: 'fixture_f3_batt',
              swapSimSeconds: 5,
              drainPerGameHour: 1,
            },
          })),
        ],
      },
    };
    const satSource = {
      source: 'fixture-f3-sat.json',
      data: {
        items: Array.from({ length: 131 }, (_, i) => ({
          id: `aaa_fixture_f3_sat_${String(i).padStart(3, '0')}`,
          name: `FS${i}`,
          category: 'misc' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: [{ item: `fixture_f3_sat_gun_${String(i).padStart(3, '0')}`, count: 1 }],
        })),
      },
    };
    const makeVariantSource = (count: number) => ({
      source: 'fixture-f3-variants.json',
      data: {
        items: Array.from({ length: count }, (_, i) => ({
          id: `zzz_fixture_f3_varsalv_${String(i).padStart(4, '0')}`,
          name: `VS${i}`,
          category: 'misc' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: [{ item: `fixture_f3_var_${i}`, count: 1 }],
        })),
      },
    });
    const ordinarySource = {
      source: 'fixture-f3-variants.json',
      data: {
        items: Array.from({ length: variantCount }, (_, i) => ({
          id: `zzz_fixture_f3_varsalv_${String(i).padStart(4, '0')}`,
          name: `VO${i}`,
          category: 'misc' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: [{ item: 'fixture_f3_batt', count: 1 }],
        })),
      },
    };

    const measure = (extraSources: readonly (typeof satSource)[]) => {
      const originalSet = Map.prototype.set;
      let attachmentBigIntSets = 0;
      Map.prototype.set = function (key, value) {
        if (typeof key === 'string' && key.startsWith('fixture_f3_att_item_') && typeof value === 'bigint') {
          attachmentBigIntSets += 1;
        }
        return originalSet.call(this, key, value);
      };
      try {
        const result = buildRegistry([baseSupport, support, satSource, ...extraSources]);
        return { result, attachmentBigIntSets };
      } finally {
        Map.prototype.set = originalSet;
      }
    };

    // Saturating prefix + ordinary battery salvages stay well under admission limits (0 issues), proving the
    // distinct fitted gun variants themselves cross the limit and are diagnosed. Comparing 1,000 vs 4,000 variants
    // hits the exact same admission prefix (~391 variants), isolating the 3,000 extra variants during diagnosis.
    const withOrdinary = measure([ordinarySource]);
    const withSmallVariants = measure([makeVariantSource(1000)]);
    const withLargeVariants = measure([makeVariantSource(variantCount + 1000)]);
    expect(withOrdinary.result.issues).toEqual([]);
    for (const run of [withSmallVariants, withLargeVariants]) {
      expect(run.result.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-f3-variants.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(run.result.registry.items.has('aaa_fixture_f3_sat_000')).toBe(true);
      expect(run.result.registry.items.has('zzz_fixture_f3_varsalv_0000')).toBe(false);
    }
    // Per-variant expansion during diagnosis would add 3,000 × 500 = 1.5M+ attachment bigint writes; decomposed caching adds ~0.
    expect(withLargeVariants.attachmentBigIntSets - withSmallVariants.attachmentBigIntSets).toBeLessThan(10_000);
  });

  it('compresses shared block chains and batches solo-unsatisfiable placers without quadratic rebuilds', () => {
    const donorBlockMaterial = [...baseRegistry.blockMaterials.values()][0]!;
    const donorSounds = [
      ...new Set([donorBlockMaterial.blowSounds.noDamage, donorBlockMaterial.blowSounds.damage]),
    ].map((id) => baseRegistry.sounds.get(id)!);
    const chainLength = 1024;
    const rubbleItems = 130;
    const placerCount = 16;
    const support = {
      source: 'fixture-f4-support.json',
      data: {
        sounds: donorSounds,
        items: [
          {
            id: 'fixture_f4_in',
            name: 'F4 In',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...Array.from({ length: rubbleItems }, (_, i) => ({
            id: `fixture_f4_rubble_${i}`,
            name: `F4 Rubble ${i}`,
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          })),
        ],
        blockMaterials: [
          {
            ...donorBlockMaterial,
            id: 'fixture_f4_mat',
            breakable: true,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: Array.from({ length: rubbleItems }, (_, i) => ({ item: `fixture_f4_rubble_${i}`, count: 1 })),
            fallsTo: { block: `fixture_f4_b_${chainLength - 1}` },
          },
        ],
        blocks: Array.from({ length: chainLength }, (_, i) => ({
          id: `fixture_f4_b_${i}`,
          name: `F4 B ${i}`,
          color: '#7a5534',
          solid: true,
          opaque: true,
          material: 'fixture_f4_mat',
          ...(i + 1 < chainLength ? { fallsTo: { block: `fixture_f4_b_${i + 1}` } } : {}),
        })),
      },
    };
    const placers = Array.from({ length: placerCount }, (_, i) => ({
      source: `fixture-f4-placer-${i}.json`,
      data: {
        items: [
          {
            id: `fixture_f4_unrelated_tool_${i}`,
            name: `F4T${i}`,
            category: 'tool' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
            tool: { qualities: { hammering: 1 } },
          },
        ],
        recipes: [
          {
            id: `fixture_f4_place_${i}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { block: 'fixture_f4_b_0', count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_f4_in', count: 1 }]],
          },
        ],
      },
    }));

    const originalClz32 = Math.clz32;
    let clz32Calls = 0;
    Math.clz32 = (value: number) => {
      clz32Calls += 1;
      return originalClz32(value);
    };
    let built: ReturnType<typeof buildRegistry>;
    try {
      built = buildRegistry([baseSupport, support, ...placers]);
    } finally {
      Math.clz32 = originalClz32;
    }

    expect(built.issues).toHaveLength(placerCount);
    expect(new Set(built.issues.map((issue) => issue.source))).toEqual(new Set(placers.map((p) => p.source)));
    for (const issue of built.issues) {
      expect(issue.message).toContain('material-cycle analysis exceeded its work limit');
    }
    // Distribution must actually run once per placer, while chain compression + batching keep it far below 138k calls.
    expect(clz32Calls).toBeGreaterThanOrEqual(placerCount);
    expect(clz32Calls).toBeLessThanOrEqual(placerCount * 4);
  });

  it('points block-limit diagnostics to an upstream recipe reaching the costly SCC instead of a terminal-only recipe', () => {
    const donorBlockMaterial = [...baseRegistry.blockMaterials.values()][0]!;
    const donorSounds = [
      ...new Set([donorBlockMaterial.blowSounds.noDamage, donorBlockMaterial.blowSounds.damage]),
    ].map((id) => baseRegistry.sounds.get(id)!);
    const rubbleItemCount = 2000;
    const upstreamBlockCount = 200;
    const support = {
      source: 'fixture-f5-support.json',
      data: {
        sounds: donorSounds,
        items: [
          {
            id: 'fixture_f5_in',
            name: 'F5 In',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...Array.from({ length: rubbleItemCount }, (_, i) => ({
            id: `fixture_f5_out_${i}`,
            name: `F5 Out ${i}`,
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          })),
        ],
        blockMaterials: [
          {
            ...donorBlockMaterial,
            id: 'fixture_f5_end_mat',
            breakable: false,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: [],
            fallsTo: { block: 'fixture_f5_end' },
          },
          {
            ...donorBlockMaterial,
            id: 'fixture_f5_heavy_mat',
            breakable: true,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: Array.from({ length: rubbleItemCount }, (_, i) => ({ item: `fixture_f5_out_${i}`, count: 1 })),
            fallsTo: { block: 'fixture_f5_end' },
          },
        ],
        blocks: [
          {
            id: 'fixture_f5_end',
            name: 'F5 End',
            color: '#666666',
            solid: true,
            opaque: true,
            material: 'fixture_f5_end_mat',
          },
          ...Array.from({ length: upstreamBlockCount }, (_, i) => ({
            id: `fixture_f5_up_${i}`,
            name: `F5 Up ${i}`,
            color: '#7a5534',
            solid: true,
            opaque: true,
            material: 'fixture_f5_heavy_mat',
          })),
        ],
      },
    };
    const mixedSource = {
      source: 'fixture-f5-mixed.json',
      data: {
        recipes: [
          {
            id: 'aaa_terminal',
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { block: 'fixture_f5_end', count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_f5_in', count: 1 }]],
          },
          ...Array.from({ length: upstreamBlockCount }, (_, i) => ({
            id: `fixture_f5_up_place_${i}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { block: `fixture_f5_up_${i}`, count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_f5_in', count: 1 }]],
          })),
        ],
      },
    };

    const built = buildRegistry([baseSupport, support, mixedSource]);
    expect(built.issues).toHaveLength(1);
    expect(built.issues[0]!.source).toBe('fixture-f5-mixed.json');
    expect(built.issues[0]!.path).not.toBe('recipes[0].result');
    expect(built.issues[0]!.path).toMatch(UPSTREAM_RECIPE_RESULT_PATH);
  });

  it('does not discard an innocent pruned placer when another source forms a gain cycle through shared furniture', () => {
    const validMaterial = [...baseRegistry.furnitureMaterials.values()][0]!;
    const support = {
      source: 'fixture-r19-f1-support.json',
      data: {
        furnitureMaterials: [validMaterial],
        items: [
          {
            id: 'fixture_r19_f1_raw',
            name: 'F1 Raw',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          {
            id: 'fixture_r19_f1_rare',
            name: 'F1 Rare',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
        ],
        furniture: [
          {
            id: 'fixture_r19_f1_furn',
            name: 'F1 Furn',
            size: [1, 1, 1] as [number, number, number],
            color: '#808080',
            massKg: 5,
            breach: fixtureBreach(),
            material: validMaterial.id,
            ruin: { debris: [{ item: 'fixture_r19_f1_raw', count: 2 }] },
          },
        ],
      },
    };
    const innocentA = {
      source: 'fixture-r19-f1-a.json',
      data: {
        recipes: [
          {
            id: 'aaa_r19_f1_place_rare',
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { entity: 'fixture_r19_f1_furn', count: 1 as const },
            placementReviewOrder: 'review-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r19_f1_rare', count: 1 }]],
          },
        ],
      },
    };
    const gainfulB = {
      source: 'fixture-r19-f1-b.json',
      data: {
        recipes: [
          {
            id: 'zzz_r19_f1_place_raw',
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { entity: 'fixture_r19_f1_furn', count: 1 as const },
            placementReviewOrder: 'review-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r19_f1_raw', count: 1 }]],
          },
        ],
      },
    };

    expect(buildRegistry([baseSupport, support, innocentA]).issues).toEqual([]);
    for (const ordered of [
      [baseSupport, support, innocentA, gainfulB],
      [baseSupport, support, gainfulB, innocentA],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-r19-f1-b.json',
          message: expect.stringContaining('craft-and-take-apart cycle returns more material than it consumes'),
        }),
      ]);
      expect(built.issues[0]!.message).not.toContain('aaa_r19_f1_place_rare');
      expect(built.registry.recipes.has('aaa_r19_f1_place_rare')).toBe(true);
      expect(built.registry.recipes.has('zzz_r19_f1_place_raw')).toBe(false);
    }

    // Putting both placement recipes in the same source must still blame the participating recipe, not the pruned one.
    const combined = {
      source: 'fixture-r19-f1-both.json',
      data: { recipes: [...innocentA.data.recipes, ...gainfulB.data.recipes] },
    };
    const builtCombined = buildRegistry([baseSupport, support, combined]);
    expect(builtCombined.issues).toEqual([
      expect.objectContaining({
        source: 'fixture-r19-f1-both.json',
        path: expect.stringMatching(RECIPE_1_PATH),
        message: expect.stringContaining('craft-and-take-apart cycle returns more material than it consumes'),
      }),
    ]);
    expect(builtCombined.issues[0]!.message).not.toContain('aaa_r19_f1_place_rare');
  });

  it('omits unrelated earlier block seeds from shared-block gain witnesses', () => {
    const donorBlockMaterial = [...baseRegistry.blockMaterials.values()][0]!;
    const donorSounds = [
      ...new Set([donorBlockMaterial.blowSounds.noDamage, donorBlockMaterial.blowSounds.damage]),
    ].map((id) => baseRegistry.sounds.get(id)!);
    const support = {
      source: 'fixture-r20-f6-block-support.json',
      data: {
        sounds: donorSounds,
        items: [
          {
            id: 'fixture_r20_f6_raw',
            name: 'F6 Raw',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          {
            id: 'fixture_r20_f6_rare',
            name: 'F6 Rare',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
        ],
        blockMaterials: [
          {
            ...donorBlockMaterial,
            id: 'fixture_r20_f6_safe_mat',
            breakable: true,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: [{ item: 'fixture_r20_f6_rare', count: 1 }],
            fallsTo: { block: 'aaa_r20_f6_safe_block' },
          },
          {
            ...donorBlockMaterial,
            id: 'fixture_r20_f6_gain_mat',
            breakable: true,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: [{ item: 'fixture_r20_f6_raw', count: 2 }],
            fallsTo: { block: 'zzz_r20_f6_gain_block' },
          },
        ],
        blocks: [
          {
            id: 'aaa_r20_f6_safe_block',
            name: 'F6 Safe Block',
            color: '#666666',
            solid: true,
            opaque: true,
            material: 'fixture_r20_f6_safe_mat',
          },
          {
            id: 'zzz_r20_f6_gain_block',
            name: 'F6 Gain Block',
            color: '#7a5534',
            solid: true,
            opaque: true,
            material: 'fixture_r20_f6_gain_mat',
          },
        ],
      },
    };
    const innocentSeed = {
      source: 'fixture-r20-f6-innocent.json',
      data: {
        recipes: [
          {
            id: 'aaa_r20_f6_place_safe',
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { block: 'aaa_r20_f6_safe_block', count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r20_f6_rare', count: 1 }]],
          },
          {
            id: 'aab_r20_f6_place_gain_rare',
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { block: 'zzz_r20_f6_gain_block', count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r20_f6_rare', count: 1 }]],
          },
        ],
      },
    };
    const gainfulPlacer = {
      source: 'fixture-r20-f6-gain.json',
      data: {
        recipes: [
          {
            id: 'zzz_r20_f6_place_gain_raw',
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { block: 'zzz_r20_f6_gain_block', count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r20_f6_raw', count: 1 }]],
          },
        ],
      },
    };

    const built = buildRegistry([baseSupport, support, innocentSeed, gainfulPlacer]);
    expect(built.issues).toEqual([
      expect.objectContaining({
        source: 'fixture-r20-f6-gain.json',
        path: expect.stringMatching(RECIPE_0_PATH),
        message: expect.stringContaining('craft-and-take-apart cycle returns more material than it consumes'),
      }),
    ]);
    expect(built.issues[0]!.message).not.toContain('aaa_r20_f6_place_safe');
    expect(built.issues[0]!.message).not.toContain('aab_r20_f6_place_gain_rare');
    expect(built.registry.recipes.has('aaa_r20_f6_place_safe')).toBe(true);
    expect(built.registry.recipes.has('aab_r20_f6_place_gain_rare')).toBe(true);
    expect(built.registry.recipes.has('zzz_r20_f6_place_gain_raw')).toBe(false);
  });

  it('resolves uncertain aggregate limits via component partitions instead of blaming an exact cheaper source', () => {
    const attachmentCount = 500;
    const modelCount = 16;
    const firearmDonor = [...baseRegistry.items.values()].find((item) => {
      const model = item.model ? baseRegistry.models.get(item.model) : undefined;
      return Boolean(item.firearm && model?.gun?.attachments?.length && model.gun.attachmentSlots?.length);
    })!;
    const baseGunModel = baseRegistry.models.get(firearmDonor.model!)!;
    const templateAttachment = baseGunModel.gun!.attachments![0]!;
    const templateAttachItem = [...baseRegistry.items.values()].find(
      (item) => item.model && baseRegistry.models.get(item.model)?.gun?.attachment?.id === templateAttachment.id,
    )!;
    const { parts: _attachParts, ...baseAttachAtomModel } = baseRegistry.models.get(templateAttachItem.model!)!;
    const { parts: _gunParts, ...baseGunAtomModel } = baseGunModel;
    const sounds = [...baseRegistry.sounds.values()];
    const slots = Array.from({ length: attachmentCount }, (_slot, i) => ({
      id: `fixture_r19_f2_slot_${i}`,
      mount: 'muzzle' as const,
      position: [0, 0, 0.3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    }));
    const attachMetas = Array.from({ length: attachmentCount }, (_att, i) => ({
      id: `fixture_r19_f2_att_${i}`,
      kind: 'muzzle-device' as const,
      mount: 'muzzle' as const,
      mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
      properties: {},
    }));
    const attachments = slots.map((slot, i) => ({
      ...attachMetas[i]!,
      node: templateAttachment.node,
      mountedAt: slot.id,
    }));
    const support = {
      source: 'fixture-r19-f2-support.json',
      data: {
        sounds,
        models: [
          ...Array.from({ length: modelCount }, (_model, m) => ({
            ...baseGunAtomModel,
            id: `fixture_r19_f2_model_${m}`,
            collision: baseAttachAtomModel.collision,
            gun: {
              ...baseGunModel.gun!,
              attachmentSlots: slots,
              attachments,
              compatibility: undefined,
              compatibilityPairs: undefined,
            },
          })),
          ...attachMetas.map((meta, i) => ({
            ...baseAttachAtomModel,
            id: `fixture_r19_f2_att_model_${i}`,
            gun: { attachment: meta },
          })),
        ],
        items: [
          {
            id: 'fixture_r19_f2_raw',
            name: 'F2 Raw',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...attachMetas.map((_meta, i) => ({
            id: `fixture_r19_f2_att_item_${i}`,
            name: `F2 Att ${i}`,
            category: 'misc' as const,
            weight: 10,
            size: [1, 1] as [number, number],
            workInProgress: false,
            model: `fixture_r19_f2_att_model_${i}`,
          })),
          ...Array.from({ length: modelCount }, (_gun, m) => ({
            id: `fixture_r19_f2_gun_${m}`,
            name: `F2 Gun ${m}`,
            category: 'weapon' as const,
            weight: 1000,
            size: firearmDonor.size,
            firearm: firearmDonor.firearm,
            workInProgress: false,
            model: `fixture_r19_f2_model_${m}`,
          })),
        ],
      },
    };
    const exactSourceA = {
      source: 'fixture-r19-f2-a.json',
      data: {
        recipes: Array.from({ length: 300 }, (_recipe, i) => ({
          id: `fixture_r19_f2_craft_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_r19_f2_gun_0', count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r19_f2_raw', count: 1 }]],
        })),
      },
    };
    // 192 distinct 12-of-16 model combinations: exact aggregate entries 249,096 <= 262,144 while work exceeds 1,048,576.
    const combos: number[][] = [];
    const pickExcluded = (start: number, excluded: number[]): void => {
      if (combos.length >= 192) {
        return;
      }
      if (excluded.length === 4) {
        combos.push(Array.from({ length: modelCount }, (_m, m) => m).filter((m) => !excluded.includes(m)));
        return;
      }
      for (let i = start; i < modelCount && combos.length < 192; i += 1) {
        excluded.push(i);
        pickExcluded(i + 1, excluded);
        excluded.pop();
      }
    };
    pickExcluded(0, []);
    const salvageSources = Array.from({ length: 8 }, (_source, s) => ({
      source: `fixture-r19-f2-salv-${s}.json`,
      data: {
        items: Array.from({ length: 24 }, (_item, j) => ({
          id: `fixture_r19_f2_s_${s}_${j}`,
          name: `F2 S ${s} ${j}`,
          category: 'misc' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: combos[s * 24 + j]!.map((m) => ({ item: `fixture_r19_f2_gun_${m}`, count: 1 })),
        })),
      },
    }));

    const built = buildRegistry([baseSupport, support, exactSourceA, ...salvageSources]);
    expect(built.issues.length).toBeGreaterThan(0);
    for (const issue of built.issues) {
      expect(issue.source).not.toBe('fixture-r19-f2-a.json');
      expect(issue.message).toContain('material-cycle analysis exceeded its work limit');
    }
    expect(built.registry.recipes.has('fixture_r19_f2_craft_0')).toBe(true);
  });

  it('balances a long multi-placer block chain without materializing quadratic provenance or blaming unrelated sources', () => {
    const donorBlockMaterial = [...baseRegistry.blockMaterials.values()][0]!;
    const donorSounds = [
      ...new Set([donorBlockMaterial.blowSounds.noDamage, donorBlockMaterial.blowSounds.damage]),
    ].map((id) => baseRegistry.sounds.get(id)!);
    const chainLength = 1450;
    const support = {
      source: 'fixture-r19-f4-support.json',
      data: {
        sounds: donorSounds,
        items: [
          {
            id: 'fixture_r19_f4_in',
            name: 'F4 In',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          {
            id: 'fixture_r19_f4_out',
            name: 'F4 Out',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
        ],
        blockMaterials: [
          {
            ...donorBlockMaterial,
            id: 'fixture_r19_f4_mat',
            breakable: false,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: [],
            fallsTo: { block: `fixture_r19_f4_b_${String(chainLength - 1).padStart(4, '0')}` },
          },
        ],
        blocks: Array.from({ length: chainLength }, (_, i) => ({
          id: `fixture_r19_f4_b_${String(i).padStart(4, '0')}`,
          name: `F4 B ${i}`,
          color: '#7a5534',
          solid: true,
          opaque: true,
          material: 'fixture_r19_f4_mat',
          ...(i + 1 < chainLength ? { fallsTo: { block: `fixture_r19_f4_b_${String(i + 1).padStart(4, '0')}` } } : {}),
        })),
      },
    };
    const placers = Array.from({ length: chainLength }, (_, i) => ({
      source: `fixture-r19-f4-p-${String(i).padStart(4, '0')}.json`,
      data: {
        recipes: [
          {
            id: `fixture_r19_f4_place_${String(i).padStart(4, '0')}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { block: `fixture_r19_f4_b_${String(i).padStart(4, '0')}`, count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r19_f4_in', count: 1 }]],
          },
        ],
      },
    }));
    const unrelated = {
      source: 'fixture-r19-f4-unrelated.json',
      data: {
        recipes: Array.from({ length: 100 }, (_, i) => ({
          id: `fixture_r19_f4_u_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_r19_f4_out', count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r19_f4_in', count: 1 }]],
        })),
      },
    };

    const built = buildRegistry([baseSupport, support, ...placers, unrelated]);
    expect(built.issues).toEqual([]);
    expect(built.registry.recipes.has('fixture_r19_f4_u_0')).toBe(true);
  });

  it('avoids copying shared housing blueprint fixed keys per entity when diagnosing oversized entity routes', () => {
    // 1,005 fixed items × 260 entities = 262,080 entries without debris (<= 262,144); adding 1 debris item per
    // entity crosses the limit at 262,340 entries, proving multi-chunk merging actually drives diagnosis.
    const fixedItemCount = 1005;
    const entityCount = 260;
    const makeSupport = (withDebris: boolean) => ({
      source: 'fixture-r19-f5-support.json',
      data: {
        items: [
          {
            id: 'fixture_r19_f5_raw',
            name: 'F5 Raw',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...Array.from({ length: fixedItemCount }, (_, i) => ({
            id: `fixture_r19_f5_fixed_${i}`,
            name: `F5 Fixed ${i}`,
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          })),
        ],
        partBlueprints: [
          {
            id: 'fixture_r19_f5_bp',
            slots: Array.from({ length: fixedItemCount }, (_, i) => ({
              id: `slot_${i}`,
              name: `Slot ${i}`,
              accepts: [`fixture_r19_f5_fixed_${i}`],
              initial: { item: `fixture_r19_f5_fixed_${i}`, condition: [0.8, 1] as [number, number] },
              service: { timeGameMinutes: 1 },
            })),
          },
        ],
        furniture: Array.from({ length: entityCount }, (_, i) => ({
          id: `fixture_r19_f5_furn_${i}`,
          name: `F5 Furn ${i}`,
          size: [1, 1, 1] as [number, number, number],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          takeApart: { parts: 'fixture_r19_f5_bp' },
          ...(withDebris ? { ruin: { debris: [{ item: 'fixture_r19_f5_raw', count: 1 }] } } : {}),
        })),
      },
    });
    const heavyPlacers = {
      source: 'fixture-r19-f5-placers.json',
      data: {
        recipes: Array.from({ length: entityCount }, (_, i) => ({
          id: `fixture_r19_f5_place_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { entity: `fixture_r19_f5_furn_${i}`, count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r19_f5_raw', count: 1 }]],
        })),
      },
    };

    expect(buildRegistry([baseSupport, makeSupport(false), heavyPlacers]).issues).toEqual([]);

    const originalAdd = Set.prototype.add;
    let fixedKeySetAdds = 0;
    Set.prototype.add = function (value) {
      if (typeof value === 'string' && value.startsWith('fixture_r19_f5_fixed_')) {
        fixedKeySetAdds += 1;
      }
      return originalAdd.call(this, value);
    };
    let built: ReturnType<typeof buildRegistry>;
    try {
      built = buildRegistry([baseSupport, makeSupport(true), heavyPlacers]);
    } finally {
      Set.prototype.add = originalAdd;
    }

    expect(built.issues).toEqual([
      expect.objectContaining({
        source: 'fixture-r19-f5-placers.json',
        message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
      }),
    ]);
    // Must observe fixed-key processing once, while staying far below 260 × 1,005 = 261,300+ per-entity copies.
    expect(fixedKeySetAdds).toBeGreaterThanOrEqual(fixedItemCount);
    expect(fixedKeySetAdds).toBeLessThan(20_000);
  });

  it('counts a single leaf default consumable once when canceling a self-referencing salvage item', () => {
    const support = {
      source: 'fixture-r19-f6-support.json',
      data: {
        items: [
          {
            id: 'fixture_r19_f6_filler_in',
            name: 'F6 Filler In',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...Array.from({ length: 1300 }, (_, i) => ({
            id: `fixture_r19_f6_pad_${i}`,
            name: `F6 Pad ${i}`,
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          })),
        ],
      },
    };
    // Filler uses 260,200 entries (< 262,144), so adding sourceA + sourceB crosses the entry limit.
    const filler = {
      source: 'fixture-r19-f6-filler.json',
      data: {
        items: Array.from({ length: 200 }, (_bulk, i) => ({
          id: `fixture_r19_f6_bulk_${i}`,
          name: `F6 Bulk ${i}`,
          category: 'misc' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: Array.from({ length: 1300 }, (_pad, j) => ({ item: `fixture_r19_f6_pad_${j}`, count: 1 })),
        })),
      },
    };
    // Each battery salvages into one device whose default comesWith is that same battery: exact 1 retained entry each
    // (1,000 total; double-counting the leaf consumable would charge 2,000 entries and wrongly beat sourceB's 1,500).
    const sourceA = {
      source: 'fixture-r19-f6-a.json',
      data: {
        items: Array.from({ length: 1000 }, (_, i) => [
          {
            id: `fixture_r19_f6_batt_${i}`,
            name: `F6 Batt ${i}`,
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
            consumable: { capacity: 10 },
            salvageTimeGameMinutes: 1,
            salvage: [{ item: `fixture_r19_f6_dev_${i}`, count: 1 }],
          },
          {
            id: `fixture_r19_f6_dev_${i}`,
            name: `F6 Dev ${i}`,
            category: 'misc' as const,
            weight: 2,
            size: [1, 1] as [number, number],
            workInProgress: false,
            consumableSlot: {
              accepts: [`fixture_r19_f6_batt_${i}`],
              comesWith: `fixture_r19_f6_batt_${i}`,
              swapSimSeconds: 5,
              drainPerGameHour: 1,
            },
          },
        ]).flat(),
      },
    };
    const sourceB = {
      source: 'fixture-r19-f6-b.json',
      data: {
        items: Array.from({ length: 750 }, (_, i) => ({
          id: `fixture_r19_f6_plain_${i}`,
          name: `F6 Plain ${i}`,
          category: 'misc' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: [{ item: 'fixture_r19_f6_filler_in', count: 1 }],
        })),
      },
    };

    // filler (260,200) is always largest when present; drop filler out of the race by testing sourceA vs sourceB
    // against a shared single-source threshold via 200 small independent filler sources (1,301 entries each).
    const smallFillers = filler.data.items.map((item, idx) => ({
      source: `fixture-r19-f6-fill-${idx}.json`,
      data: { items: [item] },
    }));
    for (const ordered of [
      [baseSupport, support, ...smallFillers, sourceA, sourceB],
      [baseSupport, support, ...smallFillers, sourceB, sourceA],
    ]) {
      const built = buildRegistry(ordered);
      // sourceB (1,500 entries) is evicted first for exceeding the work limit (sourceA is 1,000, not double-counted
      // 2,000); surviving sourceA then reaches exact conservation where batt -> dev (+comesWith batt) is a real gain.
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-r19-f6-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
        expect.objectContaining({
          source: 'fixture-r19-f6-a.json',
          message: expect.stringContaining('returns more material than it consumes'),
        }),
      ]);
      expect(built.registry.items.has('fixture_r19_f6_plain_0')).toBe(false);
    }
  });

  it('attributes shared parallel block roots to the expensive chain recipe instead of a cheap sibling root', () => {
    const donorBlockMaterial = [...baseRegistry.blockMaterials.values()][0]!;
    const donorSounds = [
      ...new Set([donorBlockMaterial.blowSounds.noDamage, donorBlockMaterial.blowSounds.damage]),
    ].map((id) => baseRegistry.sounds.get(id)!);
    const chainLength = 1024;
    const rubbleItems = 130;
    const support = {
      source: 'fixture-r19-f7-support.json',
      data: {
        sounds: donorSounds,
        items: [
          {
            id: 'fixture_r19_f7_in',
            name: 'F7 In',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...Array.from({ length: rubbleItems }, (_, i) => ({
            id: `fixture_r19_f7_rubble_${i}`,
            name: `F7 Rubble ${i}`,
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          })),
        ],
        blockMaterials: [
          {
            ...donorBlockMaterial,
            id: 'fixture_r19_f7_cheap_mat',
            breakable: true,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: [{ item: 'fixture_r19_f7_rubble_0', count: 1 }],
            fallsTo: { block: 'fixture_r19_f7_cheap' },
          },
          {
            ...donorBlockMaterial,
            id: 'fixture_r19_f7_chain_mat',
            breakable: true,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: Array.from({ length: rubbleItems }, (_, i) => ({ item: `fixture_r19_f7_rubble_${i}`, count: 1 })),
            fallsTo: { block: `fixture_r19_f7_b_${chainLength - 1}` },
          },
        ],
        blocks: [
          {
            id: 'fixture_r19_f7_cheap',
            name: 'F7 Cheap',
            color: '#666666',
            solid: true,
            opaque: true,
            material: 'fixture_r19_f7_cheap_mat',
          },
          ...Array.from({ length: chainLength }, (_, i) => ({
            id: `fixture_r19_f7_b_${i}`,
            name: `F7 B ${i}`,
            color: '#7a5534',
            solid: true,
            opaque: true,
            material: 'fixture_r19_f7_chain_mat',
            ...(i + 1 < chainLength ? { fallsTo: { block: `fixture_r19_f7_b_${i + 1}` } } : {}),
          })),
        ],
      },
    };
    const makeSource = (idx: number) => ({
      source: `fixture-r19-f7-src-${idx}.json`,
      data: {
        recipes: [
          {
            id: `aaa_r19_f7_cheap_${idx}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { block: 'fixture_r19_f7_cheap', count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r19_f7_in', count: 1 }]],
          },
          {
            id: `zzz_r19_f7_chain_${idx}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { block: 'fixture_r19_f7_b_0', count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r19_f7_in', count: 1 }]],
          },
        ],
      },
    });

    const built = buildRegistry([baseSupport, support, makeSource(0), makeSource(1)]);
    expect(built.issues).toHaveLength(2);
    for (const issue of built.issues) {
      expect(issue.message).toContain('material-cycle analysis exceeded its work limit');
      expect(issue.path).toBe('recipes[1].result');
    }
  });

  const buildSharedGunFixtureData = (prefix: string, modelCount: number, attachmentCount: number) => {
    const firearmDonor = [...baseRegistry.items.values()].find((item) => {
      const model = item.model ? baseRegistry.models.get(item.model) : undefined;
      return Boolean(item.firearm && model?.gun?.attachments?.length && model.gun.attachmentSlots?.length);
    })!;
    const baseGunModel = baseRegistry.models.get(firearmDonor.model!)!;
    const templateAttachment = baseGunModel.gun!.attachments![0]!;
    const templateAttachItem = [...baseRegistry.items.values()].find(
      (item) => item.model && baseRegistry.models.get(item.model)?.gun?.attachment?.id === templateAttachment.id,
    )!;
    const { parts: _attachParts, ...baseAttachAtomModel } = baseRegistry.models.get(templateAttachItem.model!)!;
    const { parts: _gunParts, ...baseGunAtomModel } = baseGunModel;
    const slots = Array.from({ length: attachmentCount }, (_slot, i) => ({
      id: `${prefix}_slot_${i}`,
      mount: 'muzzle' as const,
      position: [0, 0, 0.3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    }));
    const attachMetas = Array.from({ length: attachmentCount }, (_att, i) => ({
      id: `${prefix}_att_${i}`,
      kind: 'muzzle-device' as const,
      mount: 'muzzle' as const,
      mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
      properties: {},
    }));
    const attachments = slots.map((slot, i) => ({
      ...attachMetas[i]!,
      node: templateAttachment.node,
      mountedAt: slot.id,
    }));
    return {
      firearmDonor,
      baseGunModel,
      baseGunAtomModel,
      baseAttachAtomModel,
      sounds: [...baseRegistry.sounds.values()],
      slots,
      attachMetas,
      attachments,
      models: [
        ...Array.from({ length: modelCount }, (_m, m) => ({
          ...baseGunAtomModel,
          id: `${prefix}_model_${m}`,
          collision: baseAttachAtomModel.collision,
          gun: {
            ...baseGunModel.gun!,
            attachmentSlots: slots,
            attachments,
            compatibility: undefined,
            compatibilityPairs: undefined,
          },
        })),
        ...attachMetas.map((meta, i) => ({
          ...baseAttachAtomModel,
          id: `${prefix}_att_model_${i}`,
          gun: { attachment: meta },
        })),
      ],
      attachItems: attachMetas.map((_meta, i) => ({
        id: `${prefix}_att_item_${i}`,
        name: `A${i}`,
        category: 'misc' as const,
        weight: 10,
        size: [1, 1] as [number, number],
        workInProgress: false,
        model: `${prefix}_att_model_${i}`,
      })),
      gunItems: Array.from({ length: modelCount }, (_m, m) => ({
        id: `${prefix}_gun_${m}`,
        name: `G${m}`,
        category: 'weapon' as const,
        weight: 1000,
        size: firearmDonor.size,
        firearm: firearmDonor.firearm,
        workInProgress: false,
        model: `${prefix}_model_${m}`,
      })),
    };
  };

  it('resolves shared-blueprint multi-model entity triples via partition instead of blaming the cheaper source', () => {
    // 11 models sharing 500 attachments; 300 furniture (7 bp guns + 4 debris guns -> exact 154,200) vs 400 gun
    // recipes (exact 200,800). Shared partition evaluation proves A < B without exhausting refinement.
    const guns = buildSharedGunFixtureData('fixture_r20_f1', 11, 500);
    const support = {
      source: 'fixture-r20-f1-support.json',
      data: {
        sounds: guns.sounds,
        models: guns.models,
        items: [
          {
            id: 'fixture_r20_f1_raw',
            name: 'R20 F1 Raw',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...guns.attachItems,
          ...guns.gunItems,
        ],
        partBlueprints: [
          {
            id: 'fixture_r20_f1_bp',
            slots: Array.from({ length: 7 }, (_s, i) => ({
              id: `slot_${i}`,
              name: `Slot ${i}`,
              accepts: [`fixture_r20_f1_gun_${i}`],
              initial: { item: `fixture_r20_f1_gun_${i}`, condition: [0.8, 1] as [number, number] },
              service: { timeGameMinutes: 1 },
            })),
          },
        ],
        furniture: Array.from({ length: 300 }, (_f, i) => ({
          id: `fixture_r20_f1_furn_${i}`,
          name: `R20 F1 Furn ${i}`,
          size: [1, 1, 1] as [number, number, number],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          takeApart: { parts: 'fixture_r20_f1_bp' },
          ruin: {
            debris: [7, 8, 9, 10].map((m) => ({ item: `fixture_r20_f1_gun_${m}`, count: 1 })),
          },
        })),
      },
    };
    const sourceA = {
      source: 'fixture-r20-f1-a.json',
      data: {
        recipes: Array.from({ length: 300 }, (_r, i) => ({
          id: `fixture_r20_f1_place_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { entity: `fixture_r20_f1_furn_${i}`, count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r20_f1_raw', count: 1 }]],
        })),
      },
    };
    const sourceB = {
      source: 'fixture-r20-f1-b.json',
      data: {
        recipes: Array.from({ length: 400 }, (_r, i) => ({
          id: `fixture_r20_f1_craft_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_r20_f1_gun_0', count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r20_f1_raw', count: 1 }]],
        })),
      },
    };

    for (const ordered of [
      [baseSupport, support, sourceA, sourceB],
      [baseSupport, support, sourceB, sourceA],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-r20-f1-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(built.registry.recipes.has('fixture_r20_f1_place_0')).toBe(true);
      expect(built.registry.recipes.has('fixture_r20_f1_craft_0')).toBe(false);
    }
  });

  const buildBitmaskGunFixtureData = (
    prefix: string,
    spec: {
      readonly modelCount: number;
      readonly attachmentCount: number;
      readonly bitmaskStart: number;
      readonly bitmaskBits: number;
    },
  ) => {
    const shared = buildSharedGunFixtureData(prefix, 1, spec.attachmentCount);
    const models = [
      ...Array.from({ length: spec.modelCount }, (_m, m) => {
        const bit = m >= spec.bitmaskStart && m < spec.bitmaskStart + spec.bitmaskBits ? m - spec.bitmaskStart : -1;
        const pickedIndices =
          bit < 0
            ? Array.from({ length: spec.attachmentCount }, (_i, i) => i)
            : Array.from({ length: spec.attachmentCount }, (_i, i) => i).filter((j) => (j & (1 << bit)) !== 0);
        return {
          ...shared.baseGunAtomModel,
          id: `${prefix}_model_${m}`,
          collision: shared.baseAttachAtomModel.collision,
          gun: {
            ...shared.baseGunModel.gun!,
            attachmentSlots: pickedIndices.map((j) => shared.slots[j]!),
            attachments: pickedIndices.map((j) => shared.attachments[j]!),
            compatibility: undefined,
            compatibilityPairs: undefined,
          },
        };
      }),
      ...shared.attachMetas.map((meta, i) => ({
        ...shared.baseAttachAtomModel,
        id: `${prefix}_att_model_${i}`,
        gun: { attachment: meta },
      })),
    ];
    const gunItems = Array.from({ length: spec.modelCount }, (_m, m) => ({
      id: `${prefix}_gun_${m}`,
      name: `G${m}`,
      category: 'weapon' as const,
      weight: 1000,
      size: shared.firearmDonor.size,
      firearm: shared.firearmDonor.firearm,
      workInProgress: false,
      model: `${prefix}_model_${m}`,
    }));
    return { ...shared, models, gunItems };
  };

  const pickCombinations = (pool: readonly number[], choose: number, limit: number): number[][] => {
    const out: number[][] = [];
    const cur: number[] = [];
    const walk = (start: number): void => {
      if (out.length >= limit) {
        return;
      }
      if (cur.length === choose) {
        out.push([...cur]);
        return;
      }
      for (let i = start; i < pool.length && out.length < limit; i += 1) {
        cur.push(pool[i]!);
        walk(i + 1);
        cur.pop();
      }
    };
    walk(0);
    return out;
  };

  it('refines equal-cost uncertain multi-model salvage sources without quadratic rescanning', () => {
    // 7 bitmask models (0..6) produce 128 singleton partition classes; 11 full models (7..17) mount all 128.
    // Every 6-full + 1-bitmask combo costs 832 partition work (2,040 combos = 1,697,280 > 1,048,576), leaving ~780
    // genuinely unresolved chunks (~390 per source) entering selectRawLimitWinner with equal bounds.
    const guns = buildBitmaskGunFixtureData('fixture_r20_f2', {
      modelCount: 18,
      attachmentCount: 128,
      bitmaskStart: 0,
      bitmaskBits: 7,
    });
    const fullCombos = pickCombinations([7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17], 6, 462);
    const allCombos: number[][] = [];
    for (const full6 of fullCombos) {
      for (let b = 0; b < 7 && allCombos.length < 2040; b += 1) {
        allCombos.push([b, ...full6]);
      }
    }
    const support = {
      source: 'fixture-r20-f2-support.json',
      data: {
        sounds: guns.sounds,
        models: guns.models,
        items: [...guns.attachItems, ...guns.gunItems],
      },
    };
    const makeSalvageSource = (label: string, tag: string, parity: number) => ({
      source: `fixture-r20-f2-${label}.json`,
      data: {
        items: allCombos
          .filter((_c, idx) => idx % 2 === parity)
          .map((combo, idx) => ({
            id: `fixture_r20_f2_${label}_${String(idx).padStart(4, '0')}`,
            name: `${tag}${idx}`,
            category: 'misc' as const,
            weight: 5,
            size: [1, 1] as [number, number],
            workInProgress: false,
            salvageTimeGameMinutes: 1,
            salvage: combo.map((m) => ({ item: `fixture_r20_f2_gun_${m}`, count: 1 })),
          })),
      },
    });
    const srcA = makeSalvageSource('a', 'FA', 0);
    const srcB = makeSalvageSource('b', 'FB', 1);

    expect(buildRegistry([baseSupport, support, srcA]).issues).toEqual([]);
    expect(buildRegistry([baseSupport, support, srcB]).issues).toEqual([]);

    const runMeasured = (sources: Parameters<typeof buildRegistry>[0]) => {
      const originalSort = Array.prototype.sort;
      let refSortCalls = 0;
      let refInspections = 0;
      Array.prototype.sort = function (compareFn) {
        const sorted = originalSort.call(this, compareFn);
        if (this.length > 0 && typeof this[0] === 'object' && this[0] !== null && 'shareMultiplier' in this[0]) {
          refSortCalls += 1;
          for (const item of this) {
            const { kind } = item as { readonly kind: string };
            Object.defineProperty(item, 'kind', {
              configurable: true,
              enumerable: true,
              get() {
                refInspections += 1;
                return kind;
              },
            });
          }
        }
        return sorted;
      };
      try {
        return { built: buildRegistry(sources), refSortCalls, refInspections };
      } finally {
        Array.prototype.sort = originalSort;
      }
    };

    const first = runMeasured([baseSupport, support, srcA, srcB]);
    const second = runMeasured([baseSupport, support, srcB, srcA]);
    expect(first.built.issues).toHaveLength(1);
    expect(first.built.issues[0]!.message).toContain('material-cycle analysis exceeded its work limit');
    expect(second.built.issues.map((i) => [i.source, i.path])).toEqual(
      first.built.issues.map((i) => [i.source, i.path]),
    );
    // Both competing sources must enter iterative refinement (>= 2 sorted ref lists) and advance their cursors in
    // linear inspections (~2.3k vs 150k+ if refCursor reset to 0 on each lookup).
    for (const run of [first, second]) {
      expect(run.refSortCalls).toBeGreaterThanOrEqual(2);
      expect(run.refSortCalls).toBeLessThanOrEqual(6);
      expect(run.refInspections).toBeGreaterThan(700);
      expect(run.refInspections).toBeLessThan(10_000);
    }
  });

  it('keeps shared block uncertainty bounded across long chains with unresolved rubble chunks', () => {
    const donorBlockMaterial = [...baseRegistry.blockMaterials.values()][0]!;
    const donorSounds = [
      ...new Set([donorBlockMaterial.blowSounds.noDamage, donorBlockMaterial.blowSounds.damage]),
    ].map((id) => baseRegistry.sounds.get(id)!);
    // 8 bitmask models (0..7) create 256 singleton partition classes; 15 full models (8..22) mount all 256.
    // 1,050 distinct 4-full salvage combos consume 1,050 × 1,024 = 1,075,200 > 1,048,576 partition budget, leaving
    // every 5-full rubble chunk (cost 1,280) genuinely unresolved when creditPlacedBlocks runs.
    const guns = buildBitmaskGunFixtureData('fixture_r20_f3', {
      modelCount: 23,
      attachmentCount: 256,
      bitmaskStart: 0,
      bitmaskBits: 8,
    });
    const fullPool = Array.from({ length: 15 }, (_m, i) => 8 + i);
    const salvageCombos = pickCombinations(fullPool, 4, 1050);
    const rubbleCombos = pickCombinations(fullPool, 5, 33);
    const chainLength = 2048;
    const salvageSource = {
      source: 'fixture-r20-f3-salvage.json',
      data: {
        items: salvageCombos.map((combo, idx) => ({
          id: `fixture_r20_f3_combo_${idx}`,
          name: `C${idx}`,
          category: 'misc' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: combo.map((m) => ({ item: `fixture_r20_f3_gun_${m}`, count: 1 })),
        })),
      },
    };
    const placers = Array.from({ length: chainLength }, (_p, i) => ({
      source: `fixture-r20-f3-p-${String(i).padStart(4, '0')}.json`,
      data: {
        recipes: [
          {
            id: `fixture_r20_f3_place_${String(i).padStart(4, '0')}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { block: `fixture_r20_f3_b_${i}`, count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r20_f3_in', count: 1 }]],
          },
        ],
      },
    }));

    const runBlockUncertainty = (rubbleVariantCount: number) => {
      const support = {
        source: 'fixture-r20-f3-support.json',
        data: {
          sounds: [...new Set([...guns.sounds, ...donorSounds])],
          models: guns.models,
          items: [
            {
              id: 'fixture_r20_f3_in',
              name: 'R20 F3 In',
              category: 'material' as const,
              weight: 1,
              size: [1, 1] as [number, number],
              workInProgress: false,
            },
            {
              id: 'fixture_r20_f3_bitmask_seed',
              name: 'BM',
              category: 'misc' as const,
              weight: 5,
              size: [1, 1] as [number, number],
              workInProgress: false,
              salvageTimeGameMinutes: 1,
              salvage: Array.from({ length: 8 }, (_m, m) => ({ item: `fixture_r20_f3_gun_${m}`, count: 1 })),
            },
            ...guns.attachItems,
            ...guns.gunItems,
          ],
          blockMaterials: Array.from({ length: rubbleVariantCount }, (_v, v) => ({
            ...donorBlockMaterial,
            id: `fixture_r20_f3_mat_${v}`,
            breakable: true,
            crumblesUnderLoad: false,
            flammability: undefined,
            rubble: rubbleCombos[v]!.map((m) => ({ item: `fixture_r20_f3_gun_${m}`, count: 1 })),
            fallsTo: { block: `fixture_r20_f3_b_${chainLength - 1}` },
          })),
          blocks: Array.from({ length: chainLength }, (_b, i) => ({
            id: `fixture_r20_f3_b_${i}`,
            name: `R20 F3 B ${i}`,
            color: '#7a5534',
            solid: true,
            opaque: true,
            material: `fixture_r20_f3_mat_${i % rubbleVariantCount}`,
            ...(i + 1 < chainLength ? { fallsTo: { block: `fixture_r20_f3_b_${i + 1}` } } : {}),
          })),
        },
      };
      return measureRubbleUncertaintyBuild([baseSupport, support, salvageSource, ...placers]);
    };

    // Sub-case A: 1 shared unresolved 5-gun rubble chunk across 2,048 placers (repeated-chunk aggregation, not N^2).
    const single = runBlockUncertainty(1);
    expect(single.built.issues.some((issue) => issue.source === 'fixture-r20-f3-salvage.json')).toBe(true);
    expect(single.built.issues.some((issue) => issue.source === 'fixture-r20-f3-p-0000.json')).toBe(true);
    expect(single.rubbleConsumerMapCount).toBe(1);
    expect(single.rubbleConsumerWrites).toBeGreaterThanOrEqual(chainLength);
    expect(single.rubbleConsumerWrites).toBeLessThan(chainLength * 3);
    expect(single.dagChunkNodeSets).toBe(0);

    // Sub-case B: 33 distinct unresolved 5-gun rubble chunks × 2,048 placers = 67,584 > 65,536 (compact DAG).
    // Only block 0 (single-owner solo SCC) writes a direct consumer entry; the 2,047 shared SCCs stay compact.
    const compact = runBlockUncertainty(33);
    expect(compact.built.issues.some((issue) => issue.source === 'fixture-r20-f3-salvage.json')).toBe(true);
    expect(compact.built.issues.some((issue) => issue.source === 'fixture-r20-f3-p-0000.json')).toBe(true);
    expect(compact.dagChunkNodeSets).toBe(33);
    expect(compact.rubbleConsumerMapCount).toBeLessThanOrEqual(1);
    expect(compact.rubbleConsumerWrites).toBeLessThanOrEqual(1);
  });

  it('caches shared housing component keys and avoids rebuilding large component unions per entity', () => {
    // 1,200 distinct 1-attachment models in one shared housing blueprint across 260 entities with ruin debris.
    const modelCount = 1200;
    const entityCount = 260;
    const guns = buildSharedGunFixtureData('fixture_r20_f4', 1, 1);
    const templateNode = guns.baseGunModel.gun!.attachments![0]!.node;
    const oneAttSlots = Array.from({ length: modelCount }, (_s, i) => ({
      id: `fixture_r20_f4_oslot_${i}`,
      mount: 'muzzle' as const,
      position: [0, 0, 0.3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    }));
    const oneAttMetas = Array.from({ length: modelCount }, (_a, i) => ({
      id: `fixture_r20_f4_oatt_${i}`,
      kind: 'muzzle-device' as const,
      mount: 'muzzle' as const,
      mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
      properties: {},
    }));
    const support = {
      source: 'fixture-r20-f4-support.json',
      data: {
        sounds: guns.sounds,
        models: [
          ...oneAttMetas.map((meta, i) => ({
            ...guns.baseAttachAtomModel,
            id: `fixture_r20_f4_oatt_model_${i}`,
            gun: { attachment: meta },
          })),
          ...oneAttSlots.map((slot, i) => ({
            ...guns.baseGunAtomModel,
            id: `fixture_r20_f4_omodel_${i}`,
            collision: guns.baseAttachAtomModel.collision,
            gun: {
              ...guns.baseGunModel.gun!,
              attachmentSlots: [slot],
              attachments: [{ ...oneAttMetas[i]!, node: templateNode, mountedAt: slot.id }],
              compatibility: undefined,
              compatibilityPairs: undefined,
            },
          })),
        ],
        items: [
          {
            id: 'fixture_r20_f4_raw',
            name: 'R20 F4 Raw',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...oneAttMetas.map((_m, i) => ({
            id: `fixture_r20_f4_oatt_item_${i}`,
            name: `OA${i}`,
            category: 'misc' as const,
            weight: 10,
            size: [1, 1] as [number, number],
            workInProgress: false,
            model: `fixture_r20_f4_oatt_model_${i}`,
          })),
          ...oneAttSlots.map((_s, i) => ({
            id: `fixture_r20_f4_ogun_${i}`,
            name: `OG${i}`,
            category: 'weapon' as const,
            weight: 1000,
            size: guns.firearmDonor.size,
            firearm: guns.firearmDonor.firearm,
            workInProgress: false,
            model: `fixture_r20_f4_omodel_${i}`,
          })),
        ],
        partBlueprints: [
          {
            id: 'fixture_r20_f4_bp',
            slots: Array.from({ length: modelCount }, (_s, i) => ({
              id: `slot_${i}`,
              name: `Slot ${i}`,
              accepts: [`fixture_r20_f4_ogun_${i}`],
              initial: { item: `fixture_r20_f4_ogun_${i}`, condition: [0.8, 1] as [number, number] },
              service: { timeGameMinutes: 1 },
            })),
          },
        ],
        furniture: Array.from({ length: entityCount }, (_f, i) => ({
          id: `fixture_r20_f4_furn_${i}`,
          name: `R20 F4 Furn ${i}`,
          size: [1, 1, 1] as [number, number, number],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          takeApart: { parts: 'fixture_r20_f4_bp' },
          ruin: { debris: [{ item: 'fixture_r20_f4_ogun_0', count: 1 }] },
        })),
      },
    };
    const placers = {
      source: 'fixture-r20-f4-placers.json',
      data: {
        recipes: Array.from({ length: entityCount }, (_r, i) => ({
          id: `fixture_r20_f4_place_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { entity: `fixture_r20_f4_furn_${i}`, count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r20_f4_raw', count: 1 }]],
        })),
      },
    };

    const originalAdd = Set.prototype.add;
    let compKeySetAdds = 0;
    Set.prototype.add = function (value) {
      if (isFixtureModelCompRef(value, 'fixture_r20_f4_omodel_')) {
        compKeySetAdds += 1;
      }
      return originalAdd.call(this, value);
    };
    let built: ReturnType<typeof buildRegistry>;
    try {
      built = buildRegistry([baseSupport, support, placers]);
    } finally {
      Set.prototype.add = originalAdd;
    }

    expect(built.issues).toEqual([
      expect.objectContaining({
        source: 'fixture-r20-f4-placers.json',
        message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
      }),
    ]);
    // Must cache primaryCompKeys once per chunk (1,200 adds) instead of rebuilding 260 × 1,200 = 312,000+ times.
    expect(compKeySetAdds).toBeGreaterThanOrEqual(modelCount);
    expect(compKeySetAdds).toBeLessThan(20_000);

    // Part B: distinct 5-model combinations sharing 500 attachments placed on furniture with a 6th-gun ruin debris
    // route must resolve via the shared component partition without allocating a separate 500-key union Set per
    // entity during diagnosis, and the extra debris route must directly drive the eviction outcome.
    const comboGuns = buildSharedGunFixtureData('fixture_r20_f4b', 12, 500);
    const fiveCombos = pickCombinations(
      Array.from({ length: 12 }, (_m, m) => m),
      5,
      760,
    );
    const comboSupport = {
      source: 'fixture-r20-f4b-support.json',
      data: {
        sounds: comboGuns.sounds,
        models: comboGuns.models,
        items: [
          {
            id: 'fixture_r20_f4b_raw',
            name: 'R20 F4B Raw',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...comboGuns.attachItems,
          ...comboGuns.gunItems,
        ],
      },
    };
    const makeComboSource = (label: string, start: number, count: number, withDebris: boolean) => {
      const slice = fiveCombos.slice(start, start + count);
      return {
        source: `fixture-r20-f4b-${label}.json`,
        data: {
          partBlueprints: slice.map((combo, idx) => ({
            id: `fixture_r20_f4b_${label}_bp_${String(idx).padStart(3, '0')}`,
            slots: combo.map((m, s) => ({
              id: `slot_${s}`,
              name: `Slot ${s}`,
              accepts: [`fixture_r20_f4b_gun_${m}`],
              initial: { item: `fixture_r20_f4b_gun_${m}`, condition: [0.8, 1] as [number, number] },
              service: { timeGameMinutes: 1 },
            })),
          })),
          furniture: slice.map((combo, idx) => {
            const extraGun = Array.from({ length: 12 }, (_m, m) => m).find((m) => !combo.includes(m))!;
            return {
              id: `fixture_r20_f4b_${label}_furn_${String(idx).padStart(3, '0')}`,
              name: `R20 F4B ${label} Furn ${idx}`,
              size: [1, 1, 1] as [number, number, number],
              color: '#808080',
              massKg: 5,
              breach: fixtureBreach(),
              material: FIXTURE_MATERIAL,
              takeApart: { parts: `fixture_r20_f4b_${label}_bp_${String(idx).padStart(3, '0')}` },
              ...(withDebris ? { ruin: { debris: [{ item: `fixture_r20_f4b_gun_${extraGun}`, count: 1 }] } } : {}),
            };
          }),
          recipes: slice.map((_c, idx) => ({
            id: `fixture_r20_f4b_${label}_place_${String(idx).padStart(3, '0')}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { entity: `fixture_r20_f4b_${label}_furn_${String(idx).padStart(3, '0')}`, count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r20_f4b_raw', count: 1 }]],
          })),
        },
      };
    };
    const noDebrisA = makeComboSource('a', 0, 260, false);
    const noDebrisB = makeComboSource('b', 260, 270, false);
    const debrisA = makeComboSource('a', 0, 260, true);
    const debrisBSmall = makeComboSource('b', 260, 250, true);
    const debrisBLarge = makeComboSource('b', 260, 500, true);

    // Without ruin debris, B (270) outcosts A (260); adding 6th-gun debris to A flips eviction to A.
    const withoutDebris = buildRegistry([baseSupport, comboSupport, noDebrisA, noDebrisB]);
    expect(withoutDebris.issues).toEqual([expect.objectContaining({ source: 'fixture-r20-f4b-b.json' })]);
    const debrisFlip = buildRegistry([baseSupport, comboSupport, debrisA, noDebrisB]);
    expect(debrisFlip.issues).toEqual([expect.objectContaining({ source: 'fixture-r20-f4b-a.json' })]);

    const measureCombos = (sourceB: ReturnType<typeof makeComboSource>) => {
      let unionSetAttAdds = 0;
      Set.prototype.add = function (value) {
        if (typeof value === 'string' && value.startsWith('fixture_r20_f4b_att_item_')) {
          unionSetAttAdds += 1;
        }
        return originalAdd.call(this, value);
      };
      try {
        return { result: buildRegistry([baseSupport, comboSupport, debrisA, sourceB]), unionSetAttAdds };
      } finally {
        Set.prototype.add = originalAdd;
      }
    };
    const combosSmallB = measureCombos(debrisBSmall);
    const combosLargeB = measureCombos(debrisBLarge);
    expect(combosSmallB.result.issues).toEqual([
      expect.objectContaining({
        source: 'fixture-r20-f4b-a.json',
        message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
      }),
    ]);
    expect(combosLargeB.result.issues).toEqual([
      expect.objectContaining({
        source: 'fixture-r20-f4b-b.json',
        message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
      }),
    ]);
    expect(combosLargeB.result.registry.recipes.has('fixture_r20_f4b_a_place_000')).toBe(true);
    expect(combosLargeB.result.registry.recipes.has('fixture_r20_f4b_b_place_000')).toBe(false);
    // Per-entity 500-key union Set allocation during diagnosis would add 250 × 500 = 125,000+ Set.add calls; partition adds ~0.
    expect(combosLargeB.unionSetAttAdds - combosSmallB.unionSetAttAdds).toBeLessThan(10_000);
  });

  it('batches fitted source-membership queries across round-robin salvage routes without LRU thrashing', () => {
    const modelCount = 132;
    const guns = buildSharedGunFixtureData('fixture_r20_f5', modelCount, 500);
    const makeRoundRobinSource = (source: string, prefix: string, tag: string, count: number) => ({
      source,
      data: {
        items: Array.from({ length: count }, (_item, i) => [
          {
            id: `${prefix}_src_${String(i).padStart(4, '0')}`,
            name: `${tag}S${i}`,
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
            consumable: { capacity: 10 },
            salvageTimeGameMinutes: 1,
            salvage: [{ item: `fixture_r20_f5_gun_${i % modelCount}`, count: 1 }],
          },
          {
            id: `${prefix}_dev_${String(i).padStart(4, '0')}`,
            name: `${tag}D${i}`,
            category: 'misc' as const,
            weight: 2,
            size: [1, 1] as [number, number],
            workInProgress: false,
            consumableSlot: {
              accepts: [`${prefix}_src_${String(i).padStart(4, '0')}`],
              comesWith: `${prefix}_src_${String(i).padStart(4, '0')}`,
              swapSimSeconds: 5,
              drainPerGameHour: 1,
            },
          },
        ]).flat(),
      },
    });
    const support = {
      source: 'fixture-r20-f5-support.json',
      data: {
        sounds: guns.sounds,
        models: guns.models,
        items: [...guns.attachItems, ...guns.gunItems],
      },
    };
    // 400 routes fit cleanly below 262,144 entries; adding sourceB (1,000 vs 4,000 routes) crosses the limit at the
    // exact same admission prefix, isolating diagnosis expansion across the extra 3,000 round-robin routes.
    const baseRoutes = makeRoundRobinSource('fixture-r20-f5-a.json', 'fixture_r20_f5_a', 'A', 400);
    const smallOversized = makeRoundRobinSource('fixture-r20-f5-b.json', 'fixture_r20_f5_b', 'B', 1000);
    const largeOversized = makeRoundRobinSource('fixture-r20-f5-b.json', 'fixture_r20_f5_b', 'B', 4000);

    const measure = (extra: readonly (typeof baseRoutes)[]) => {
      const originalSet = Map.prototype.set;
      let attachmentBigIntSets = 0;
      Map.prototype.set = function (key, value) {
        if (typeof key === 'string' && key.startsWith('fixture_r20_f5_att_item_') && typeof value === 'bigint') {
          attachmentBigIntSets += 1;
        }
        return originalSet.call(this, key, value);
      };
      try {
        const result = buildRegistry([baseSupport, support, baseRoutes, ...extra]);
        return { result, attachmentBigIntSets };
      } finally {
        Map.prototype.set = originalSet;
      }
    };

    expect(measure([]).result.issues).toEqual([]);
    const withSmallB = measure([smallOversized]);
    const withLargeB = measure([largeOversized]);
    for (const run of [withSmallB, withLargeB]) {
      expect(run.result.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-r20-f5-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(run.result.registry.items.has('fixture_r20_f5_a_src_0000')).toBe(true);
      expect(run.result.registry.items.has('fixture_r20_f5_b_src_0000')).toBe(false);
    }
    // LRU thrashing over 3,000 extra round-robin routes would add 1.5M+ attachment bigint writes; grouping adds ~0.
    expect(withLargeB.attachmentBigIntSets - withSmallB.attachmentBigIntSets).toBeLessThan(10_000);
  });

  it('reuses primary partition coverage across distinct debris pairs and rejects the costlier source', () => {
    // 139 models sharing 250 attachments; models 100..107 use bitmasks (250 singleton classes).
    // Source A places 450 furniture (models 0..107 bp + distinct 2-gun debris from 108..138 -> 163,350 entries).
    // Source B has 570 gun-0 recipes (143,640 entries). Combined must reject A and keep B in both orders.
    const guns = buildBitmaskGunFixtureData('fixture_r21_f1', {
      modelCount: 139,
      attachmentCount: 250,
      bitmaskStart: 100,
      bitmaskBits: 8,
    });
    const debrisPairs = pickCombinations(
      Array.from({ length: 31 }, (_m, i) => 108 + i),
      2,
      450,
    );
    const support = {
      source: 'fixture-r21-f1-support.json',
      data: {
        sounds: guns.sounds,
        models: guns.models,
        items: [
          {
            id: 'fixture_r21_f1_raw',
            name: 'R21 F1 Raw',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...guns.attachItems,
          ...guns.gunItems,
        ],
        partBlueprints: [
          {
            id: 'fixture_r21_f1_bp',
            slots: Array.from({ length: 108 }, (_s, i) => ({
              id: `slot_${i}`,
              name: `Slot ${i}`,
              accepts: [`fixture_r21_f1_gun_${i}`],
              initial: { item: `fixture_r21_f1_gun_${i}`, condition: [0.8, 1] as [number, number] },
              service: { timeGameMinutes: 1 },
            })),
          },
        ],
        furniture: debrisPairs.map((pair, idx) => ({
          id: `fixture_r21_f1_furn_${idx}`,
          name: `R21 F1 Furn ${idx}`,
          size: [1, 1, 1] as [number, number, number],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          takeApart: { parts: 'fixture_r21_f1_bp' },
          ruin: { debris: pair.map((m) => ({ item: `fixture_r21_f1_gun_${m}`, count: 1 })) },
        })),
      },
    };
    const sourceA = {
      source: 'fixture-r21-f1-a.json',
      data: {
        recipes: debrisPairs.map((_p, idx) => ({
          id: `fixture_r21_f1_place_${idx}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { entity: `fixture_r21_f1_furn_${idx}`, count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r21_f1_raw', count: 1 }]],
        })),
      },
    };
    const sourceB = {
      source: 'fixture-r21-f1-b.json',
      data: {
        recipes: Array.from({ length: 570 }, (_r, idx) => ({
          id: `fixture_r21_f1_craft_${idx}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_r21_f1_gun_0', count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r21_f1_raw', count: 1 }]],
        })),
      },
    };

    expect(buildRegistry([baseSupport, support, sourceA]).issues).toEqual([]);
    expect(buildRegistry([baseSupport, support, sourceB]).issues).toEqual([]);
    for (const ordered of [
      [baseSupport, support, sourceA, sourceB],
      [baseSupport, support, sourceB, sourceA],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-r21-f1-a.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(built.registry.recipes.has('fixture_r21_f1_place_0')).toBe(false);
      expect(built.registry.recipes.has('fixture_r21_f1_craft_0')).toBe(true);
    }
  });

  it('selects the solo-exceeding source first when winner refinement exhausts its heap budget', () => {
    // 7 bitmask models (0..6) create 128 singleton partition classes; 593 full models (7..599) mount all 128.
    const guns = buildBitmaskGunFixtureData('fixture_r21_f2', {
      modelCount: 600,
      attachmentCount: 128,
      bitmaskStart: 0,
      bitmaskBits: 7,
    });
    const fullPool = Array.from({ length: 593 }, (_m, i) => 7 + i);
    const preheatCombos = pickCombinations(fullPool.slice(0, 70), 64, 130);
    const bystanderCount = 80;
    const makeBlueprint = (id: string, modelIndices: readonly number[]) => ({
      id,
      slots: modelIndices.map((m, i) => ({
        id: `slot_${i}`,
        name: `Slot ${i}`,
        accepts: [`fixture_r21_f2_gun_${m}`],
        initial: { item: `fixture_r21_f2_gun_${m}`, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      })),
    });
    const makeFurn = (id: string, bpId: string) => ({
      id,
      name: id,
      size: [1, 1, 1] as [number, number, number],
      color: '#808080',
      massKg: 5,
      breach: fixtureBreach(),
      material: FIXTURE_MATERIAL,
      takeApart: { parts: bpId },
    });
    const makePlaceRecipe = (id: string, entity: string) => ({
      id,
      category: 'materials',
      tags: [],
      searchTerms: [],
      result: { entity, count: 1 as const },
      placementReviewOrder: 'spot-first' as const,
      timeGameMinutes: 1,
      skills: { crafting: 0 },
      qualities: {},
      components: [[{ item: 'fixture_r21_f2_raw', count: 1 }]],
    });
    // 29 × 550-gun blueprints (sourceA only) + 1 × 429-gun blueprint shared with 80 bystanders exhaust refinement
    // budget down into the 80-entry stale window sitting strictly below sourceA's new upper (~407k) and above the
    // bystanders' live upper (~291k), so peekTopTwoLive finds top=sourceA and exhausts while searching for second.
    const sharedGunCounts = [...Array.from({ length: 29 }, () => 550), 429, ...Array.from({ length: 8 }, () => 375)];
    const sharedBlueprints = sharedGunCounts.map((len, j) =>
      makeBlueprint(`fixture_r21_f2_bp_sh_${j}`, fullPool.slice(j, j + len)),
    );
    const bystanderBlueprints = sharedBlueprints.slice(29, 35);
    const support = {
      source: 'fixture-r21-f2-support.json',
      data: {
        sounds: guns.sounds,
        models: guns.models,
        items: [
          {
            id: 'fixture_r21_f2_raw',
            name: 'R21 F2 Raw',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          {
            id: 'fixture_r21_f2_bm_seed',
            name: 'R21 F2 BM',
            category: 'misc' as const,
            weight: 5,
            size: [1, 1] as [number, number],
            workInProgress: false,
            salvageTimeGameMinutes: 1,
            salvage: Array.from({ length: 7 }, (_m, m) => ({ item: `fixture_r21_f2_gun_${m}`, count: 1 })),
          },
          ...guns.attachItems,
          ...guns.gunItems,
        ],
      },
    };
    // Split blueprint definitions across 4 valid-alone sources so no definition source exceeds 1,048,576 work.
    const bpDefSources = [0, 10, 20, 30].map((start, idx) => ({
      source: `fixture-r21-f2-bpdef-${idx}.json`,
      data: { partBlueprints: sharedBlueprints.slice(start, start + 10) },
    }));
    // Exhausts upfront partition work (128 × 8,192 = 1,048,576) across two valid-alone sources so every shared
    // blueprint enters selectRawLimitWinner unresolved.
    const makePreheat = (label: string, combos: readonly (readonly number[])[]) => ({
      source: `fixture-r21-f2-preheat-${label}.json`,
      data: {
        items: combos.map((combo, idx) => ({
          id: `fixture_r21_f2_pre_${label}_${idx}`,
          name: `P${label}${idx}`,
          category: 'misc' as const,
          weight: 5,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: combo.map((m) => ({ item: `fixture_r21_f2_gun_${m}`, count: 1 })),
        })),
      },
    });
    const preheatA = makePreheat('a', preheatCombos.slice(0, 65));
    const preheatB = makePreheat('b', preheatCombos.slice(65));
    // sourceA places all 38 blueprints (~25k exact << 262,144, valid alone) so after bp_sh_29 resolves, its new
    // upper (~407k) stays strictly above the 80 stale bystander entries (~297k) while sourceB (262.6k) solo-exceeds.
    const sourceA = {
      source: 'fixture-r21-f2-a.json',
      data: {
        furniture: sharedBlueprints.map((bp, j) => makeFurn(`fixture_r21_f2_furn_a_sh_${j}`, bp.id)),
        recipes: [
          ...Array.from({ length: 5 }, (_r, idx) => ({
            id: `fixture_r21_f2_a_craft_${idx}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { item: 'fixture_r21_f2_gun_7', count: 1 },
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r21_f2_raw', count: 1 }]],
          })),
          ...sharedBlueprints.map((_bp, j) =>
            makePlaceRecipe(`fixture_r21_f2_a_place_sh_${j}`, `fixture_r21_f2_furn_a_sh_${j}`),
          ),
        ],
      },
    };
    // Exact solo offender: 2,020 × 130 = 262,600 > 262,144.
    const sourceB = {
      source: 'fixture-r21-f2-b.json',
      data: {
        recipes: Array.from({ length: 2020 }, (_r, idx) => ({
          id: `fixture_r21_f2_b_craft_${idx}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_r21_f2_gun_7', count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r21_f2_raw', count: 1 }]],
        })),
      },
    };
    const bystanders = Array.from({ length: bystanderCount }, (_c, k) => ({
      source: `fixture-r21-f2-c-${String(k).padStart(3, '0')}.json`,
      data: {
        furniture: bystanderBlueprints.map((bp, j) => makeFurn(`fixture_r21_f2_furn_c_${k}_sh_${j}`, bp.id)),
        recipes: bystanderBlueprints.map((_bp, j) =>
          makePlaceRecipe(`fixture_r21_f2_c_${k}_sh_${j}`, `fixture_r21_f2_furn_c_${k}_sh_${j}`),
        ),
      },
    }));

    for (const ordered of [
      [baseSupport, support, ...bpDefSources, preheatA, preheatB, sourceA, sourceB, ...bystanders],
      [baseSupport, support, ...bpDefSources, preheatB, preheatA, sourceB, ...bystanders, sourceA],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues[0]).toEqual(
        expect.objectContaining({
          source: 'fixture-r21-f2-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      );
      expect(built.registry.recipes.has('fixture_r21_f2_b_craft_0')).toBe(false);
    }
  });

  it('collects and activates each shared housing primary once across distinct debris pairs', () => {
    const primaryCount = 1200;
    const extraModelCount = 53;
    const totalModels = primaryCount + extraModelCount;
    const guns = buildSharedGunFixtureData('fixture_r21_f3', 1, 1);
    const templateNode = guns.baseGunModel.gun!.attachments![0]!.node;
    const oneAttSlots = Array.from({ length: totalModels }, (_s, i) => ({
      id: `fixture_r21_f3_oslot_${i}`,
      mount: 'muzzle' as const,
      position: [0, 0, 0.3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    }));
    const oneAttMetas = Array.from({ length: totalModels }, (_a, i) => ({
      id: `fixture_r21_f3_oatt_${i}`,
      kind: 'muzzle-device' as const,
      mount: 'muzzle' as const,
      mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
      properties: {},
    }));
    const extraPairs = pickCombinations(
      Array.from({ length: extraModelCount }, (_m, i) => primaryCount + i),
      2,
      1300,
    );
    const baseModels = [
      ...oneAttMetas.map((meta, i) => ({
        ...guns.baseAttachAtomModel,
        id: `fixture_r21_f3_oatt_model_${i}`,
        gun: { attachment: meta },
      })),
      ...oneAttSlots.map((slot, i) => ({
        ...guns.baseGunAtomModel,
        id: `fixture_r21_f3_omodel_${i}`,
        collision: guns.baseAttachAtomModel.collision,
        gun: {
          ...guns.baseGunModel.gun!,
          attachmentSlots: [slot],
          attachments: [{ ...oneAttMetas[i]!, node: templateNode, mountedAt: slot.id }],
          compatibility: undefined,
          compatibilityPairs: undefined,
        },
      })),
    ];
    const baseItems = [
      {
        id: 'fixture_r21_f3_raw',
        name: 'R21 F3 Raw',
        category: 'material' as const,
        weight: 1,
        size: [1, 1] as [number, number],
        workInProgress: false,
      },
      ...oneAttMetas.map((_m, i) => ({
        id: `fixture_r21_f3_oatt_item_${i}`,
        name: `PA${i}`,
        category: 'misc' as const,
        weight: 10,
        size: [1, 1] as [number, number],
        workInProgress: false,
        model: `fixture_r21_f3_oatt_model_${i}`,
      })),
      ...oneAttSlots.map((_s, i) => ({
        id: `fixture_r21_f3_ogun_${i}`,
        name: `PG${i}`,
        category: 'weapon' as const,
        weight: 1000,
        size: guns.firearmDonor.size,
        firearm: guns.firearmDonor.firearm,
        workInProgress: false,
        model: `fixture_r21_f3_omodel_${i}`,
      })),
    ];
    const blueprint = {
      id: 'fixture_r21_f3_bp',
      slots: Array.from({ length: primaryCount }, (_s, i) => ({
        id: `slot_${i}`,
        name: `Slot ${i}`,
        accepts: [`fixture_r21_f3_ogun_${i}`],
        initial: { item: `fixture_r21_f3_ogun_${i}`, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      })),
    };

    const measureEntities = (entityCount: number) => {
      const slice = extraPairs.slice(0, entityCount);
      const support = {
        source: 'fixture-r21-f3-support.json',
        data: {
          sounds: guns.sounds,
          models: baseModels,
          items: baseItems,
          partBlueprints: [blueprint],
          furniture: slice.map((pair, idx) => ({
            id: `fixture_r21_f3_furn_${String(idx).padStart(4, '0')}`,
            name: `R21 F3 Furn ${idx}`,
            size: [1, 1, 1] as [number, number, number],
            color: '#808080',
            massKg: 5,
            breach: fixtureBreach(),
            material: FIXTURE_MATERIAL,
            takeApart: { parts: 'fixture_r21_f3_bp' },
            ruin: { debris: pair.map((m) => ({ item: `fixture_r21_f3_ogun_${m}`, count: 1 })) },
          })),
        },
      };
      const placers = {
        source: 'fixture-r21-f3-placers.json',
        data: {
          recipes: slice.map((_p, idx) => ({
            id: `fixture_r21_f3_place_${String(idx).padStart(4, '0')}`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { entity: `fixture_r21_f3_furn_${String(idx).padStart(4, '0')}`, count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: 'fixture_r21_f3_raw', count: 1 }]],
          })),
        },
      };
      const originalGet = Map.prototype.get;
      let primaryKeyGets = 0;
      Map.prototype.get = function (key) {
        if (isFixtureModelCompRef(key, 'fixture_r21_f3_omodel_')) {
          primaryKeyGets += 1;
        }
        return originalGet.call(this, key);
      };
      try {
        return { built: buildRegistry([baseSupport, support, placers]), primaryKeyGets };
      } finally {
        Map.prototype.get = originalGet;
      }
    };

    const run260 = measureEntities(260);
    const run1300 = measureEntities(1300);
    for (const run of [run260, run1300]) {
      expect(run.built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-r21-f3-placers.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
    }
    // Scanning all 1,200 primary components per distinct pair added 3.2M+ Map.get calls; batching adds < 50k.
    expect(run1300.primaryKeyGets - run260.primaryKeyGets).toBeLessThan(50_000);
  });

  it('avoids LRU thrashing across distinct round-robin model and leaf-consumable pairs', () => {
    const modelCount = 132;
    const batteryCount = 31;
    const variantCount = 4000;
    const guns = buildSharedGunFixtureData('fixture_r21_f4', modelCount, 500);
    const batteries = Array.from({ length: batteryCount }, (_b, b) => ({
      id: `fixture_r21_f4_bat_${b}`,
      name: `BT${b}`,
      category: 'material' as const,
      weight: 1,
      size: [1, 1] as [number, number],
      workInProgress: false,
      consumable: { capacity: 10 },
    }));
    const variants = Array.from({ length: variantCount }, (_v, i) => {
      const batId = `fixture_r21_f4_bat_${Math.floor(i / modelCount)}`;
      return {
        id: `fixture_r21_f4_var_${String(i).padStart(4, '0')}`,
        name: `V${i}`,
        category: 'weapon' as const,
        weight: 1000,
        size: guns.firearmDonor.size,
        firearm: guns.firearmDonor.firearm,
        workInProgress: false,
        model: `fixture_r21_f4_model_${i % modelCount}`,
        consumableSlot: {
          accepts: [batId],
          comesWith: batId,
          swapSimSeconds: 5,
          drainPerGameHour: 1,
        },
      };
    });
    const makeSalvageRoutes = (spec: {
      readonly source: string;
      readonly prefix: string;
      readonly tag: string;
      readonly count: number;
    }) => ({
      source: spec.source,
      data: {
        items: Array.from({ length: spec.count }, (_r, idx) => ({
          id: `${spec.prefix}_src_${String(idx).padStart(4, '0')}`,
          name: `${spec.tag}${idx}`,
          category: 'misc' as const,
          weight: 2,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: [{ item: `fixture_r21_f4_var_${String(idx).padStart(4, '0')}`, count: 1 }],
        })),
      },
    });
    const baseRoutes = makeSalvageRoutes({
      source: 'fixture-r21-f4-a.json',
      prefix: 'fixture_r21_f4_a',
      tag: 'RA',
      count: 400,
    });
    const smallB = makeSalvageRoutes({
      source: 'fixture-r21-f4-b.json',
      prefix: 'fixture_r21_f4_b',
      tag: 'RB',
      count: 1000,
    });
    const largeB = makeSalvageRoutes({
      source: 'fixture-r21-f4-b.json',
      prefix: 'fixture_r21_f4_b',
      tag: 'RB',
      count: 4000,
    });

    // Extra holder model that reaches every battery through a mounted attachment's comesWith chain so Case B tests
    // prewarmFittedItemSignatures when batteries are model-reachable targets.
    const holderTemplateNode = guns.baseGunModel.gun!.attachments![0]!.node;
    const holderSlots = batteries.map((_b, b) => ({
      id: `fixture_r21_f4_hslot_${b}`,
      mount: 'muzzle' as const,
      position: [0, 0, 0.3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    }));
    const holderMetas = batteries.map((_b, b) => ({
      id: `fixture_r21_f4_hatt_${b}`,
      kind: 'muzzle-device' as const,
      mount: 'muzzle' as const,
      mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
      properties: {},
    }));
    const holderModels = [
      ...holderMetas.map((meta, b) => ({
        ...guns.baseAttachAtomModel,
        id: `fixture_r21_f4_hatt_model_${b}`,
        gun: { attachment: meta },
      })),
      {
        ...guns.baseGunAtomModel,
        id: 'fixture_r21_f4_holder_model',
        collision: guns.baseAttachAtomModel.collision,
        gun: {
          ...guns.baseGunModel.gun!,
          attachmentSlots: holderSlots,
          attachments: holderSlots.map((slot, b) => ({
            ...holderMetas[b]!,
            node: holderTemplateNode,
            mountedAt: slot.id,
          })),
          compatibility: undefined,
          compatibilityPairs: undefined,
        },
      },
    ];
    const holderItems = holderMetas.map((_m, b) => ({
      id: `fixture_r21_f4_holder_att_${b}`,
      name: `HA${b}`,
      category: 'misc' as const,
      weight: 5,
      size: [1, 1] as [number, number],
      workInProgress: false,
      model: `fixture_r21_f4_hatt_model_${b}`,
      consumableSlot: {
        accepts: [`fixture_r21_f4_bat_${b}`],
        comesWith: `fixture_r21_f4_bat_${b}`,
        swapSimSeconds: 5,
        drainPerGameHour: 1,
      },
    }));

    const measureCase = (mountBatteriesOnOtherModel: boolean) => {
      const support = {
        source: 'fixture-r21-f4-support.json',
        data: {
          sounds: guns.sounds,
          models: mountBatteriesOnOtherModel ? [...guns.models, ...holderModels] : guns.models,
          items: [...guns.attachItems, ...batteries, ...(mountBatteriesOnOtherModel ? holderItems : []), ...variants],
        },
      };
      const runWith = (extra: readonly (typeof baseRoutes)[]) => {
        const originalSet = Map.prototype.set;
        let attachmentBigIntSets = 0;
        Map.prototype.set = function (key, value) {
          if (typeof key === 'string' && key.startsWith('fixture_r21_f4_att_item_') && typeof value === 'bigint') {
            attachmentBigIntSets += 1;
          }
          return originalSet.call(this, key, value);
        };
        try {
          return { built: buildRegistry([baseSupport, support, baseRoutes, ...extra]), attachmentBigIntSets };
        } finally {
          Map.prototype.set = originalSet;
        }
      };
      expect(runWith([]).built.issues).toEqual([]);
      const runSmall = runWith([smallB]);
      const runLarge = runWith([largeB]);
      for (const run of [runSmall, runLarge]) {
        expect(run.built.issues).toEqual([
          expect.objectContaining({
            source: 'fixture-r21-f4-b.json',
            message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
          }),
        ]);
        expect(run.built.registry.items.has('fixture_r21_f4_a_src_0000')).toBe(true);
        expect(run.built.registry.items.has('fixture_r21_f4_b_src_0000')).toBe(false);
      }
      expect(runLarge.attachmentBigIntSets - runSmall.attachmentBigIntSets).toBeLessThan(10_000);
    };

    measureCase(false);
    measureCase(true);
  });

  it('propagates participating block gain witnesses once in linear SCC order', () => {
    const donorBlockMaterial = [...baseRegistry.blockMaterials.values()][0]!;
    const donorSounds = [
      ...new Set([donorBlockMaterial.blowSounds.noDamage, donorBlockMaterial.blowSounds.damage]),
    ].map((id) => baseRegistry.sounds.get(id)!);

    const measureChain = (intermediateCount: number) => {
      const totalBlocks = intermediateCount + 1;
      const support = {
        source: 'fixture-r21-f5-support.json',
        data: {
          sounds: donorSounds,
          items: [
            {
              id: 'fixture_r21_f5_in',
              name: 'R21 F5 In',
              category: 'material' as const,
              weight: 1,
              size: [1, 1] as [number, number],
              workInProgress: false,
            },
          ],
          blockMaterials: [
            {
              ...donorBlockMaterial,
              id: 'fixture_r21_f5_step_mat',
              breakable: false,
              crumblesUnderLoad: false,
              flammability: undefined,
              rubble: [],
              fallsTo: { block: `fixture_r21_f5_b_${totalBlocks - 1}` },
            },
            {
              ...donorBlockMaterial,
              id: 'fixture_r21_f5_gain_mat',
              breakable: true,
              crumblesUnderLoad: false,
              flammability: undefined,
              rubble: [{ item: 'fixture_r21_f5_in', count: 2 }],
              fallsTo: { block: `fixture_r21_f5_b_${totalBlocks - 1}` },
            },
          ],
          blocks: Array.from({ length: totalBlocks }, (_b, i) => ({
            id: `fixture_r21_f5_b_${i}`,
            name: `R21 F5 B ${i}`,
            color: '#7a5534',
            solid: true,
            opaque: true,
            material: i + 1 < totalBlocks ? 'fixture_r21_f5_step_mat' : 'fixture_r21_f5_gain_mat',
            ...(i + 1 < totalBlocks ? { fallsTo: { block: `fixture_r21_f5_b_${i + 1}` } } : {}),
          })),
        },
      };
      const placer = {
        source: 'fixture-r21-f5-placer.json',
        data: {
          recipes: [
            {
              id: 'fixture_r21_f5_place',
              category: 'materials',
              tags: [],
              searchTerms: [],
              result: { block: 'fixture_r21_f5_b_0', count: 1 as const },
              placementReviewOrder: 'spot-first' as const,
              timeGameMinutes: 1,
              skills: { crafting: 0 },
              qualities: {},
              components: [[{ item: 'fixture_r21_f5_in', count: 1 }]],
            },
          ],
        },
      };
      const originalGet = Map.prototype.get;
      let blockTokenGets = 0;
      Map.prototype.get = function (key) {
        if (typeof key === 'string' && key.startsWith('@block:fixture_r21_f5_b_')) {
          blockTokenGets += 1;
        }
        return originalGet.call(this, key);
      };
      try {
        return { built: buildRegistry([baseSupport, support, placer]), blockTokenGets };
      } finally {
        Map.prototype.get = originalGet;
      }
    };

    const run256 = measureChain(256);
    const run512 = measureChain(512);
    for (const run of [run256, run512]) {
      expect(run.built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-r21-f5-placer.json',
          message: expect.stringContaining('craft-and-take-apart cycle returns more material than it consumes'),
        }),
      ]);
    }
    // Quadratic predecessor traversal gave 36,481 / 138,497 Map.get calls (3.8x); topological propagation stays ~2.0x.
    expect(run512.blockTokenGets).toBeLessThan(15_000);
    expect(run512.blockTokenGets).toBeLessThan(run256.blockTokenGets * 2.5);
  });

  it('keeps the shared heavy-component blueprint primary even when ordinary debris has more base keys', () => {
    const guns = buildBitmaskGunFixtureData('fixture_r22_f1', {
      modelCount: 139,
      attachmentCount: 250,
      bitmaskStart: 100,
      bitmaskBits: 8,
    });
    const debrisPairs = pickCombinations(
      Array.from({ length: 31 }, (_m, i) => 108 + i),
      2,
      450,
    );
    // 108 ordinary debris items + 2 debris guns = 110 base keys > blueprint's 108 base keys.
    const ordinaryDebrisItems = Array.from({ length: 108 }, (_d, i) => ({
      id: `fixture_r22_f1_ord_${i}`,
      name: `OD${i}`,
      category: 'material' as const,
      weight: 1,
      size: [1, 1] as [number, number],
      workInProgress: false,
    }));
    const support = {
      source: 'fixture-r22-f1-support.json',
      data: {
        sounds: guns.sounds,
        models: guns.models,
        items: [
          {
            id: 'fixture_r22_f1_raw',
            name: 'R22 F1 Raw',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...ordinaryDebrisItems,
          ...guns.attachItems,
          ...guns.gunItems,
        ],
        partBlueprints: [
          {
            id: 'fixture_r22_f1_bp',
            slots: Array.from({ length: 108 }, (_s, i) => ({
              id: `slot_${i}`,
              name: `Slot ${i}`,
              accepts: [`fixture_r22_f1_gun_${i}`],
              initial: { item: `fixture_r22_f1_gun_${i}`, condition: [0.8, 1] as [number, number] },
              service: { timeGameMinutes: 1 },
            })),
          },
        ],
        furniture: debrisPairs.map((pair, idx) => ({
          id: `fixture_r22_f1_furn_${idx}`,
          name: `R22 F1 Furn ${idx}`,
          size: [1, 1, 1] as [number, number, number],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          takeApart: { parts: 'fixture_r22_f1_bp' },
          ruin: {
            debris: [
              ...pair.map((m) => ({ item: `fixture_r22_f1_gun_${m}`, count: 1 })),
              ...ordinaryDebrisItems.map((item) => ({ item: item.id, count: 1 })),
            ],
          },
        })),
      },
    };
    // Exact entries: A = 211,950 (valid alone), B = 226,800 (valid alone, costlier).
    const sourceA = {
      source: 'fixture-r22-f1-a.json',
      data: {
        recipes: debrisPairs.map((_p, idx) => ({
          id: `fixture_r22_f1_place_${idx}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { entity: `fixture_r22_f1_furn_${idx}`, count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r22_f1_raw', count: 1 }]],
        })),
      },
    };
    const sourceB = {
      source: 'fixture-r22-f1-b.json',
      data: {
        recipes: Array.from({ length: 900 }, (_r, idx) => ({
          id: `fixture_r22_f1_craft_${idx}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_r22_f1_gun_0', count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r22_f1_raw', count: 1 }]],
        })),
      },
    };

    expect(buildRegistry([baseSupport, support, sourceA]).issues).toEqual([]);
    expect(buildRegistry([baseSupport, support, sourceB]).issues).toEqual([]);
    for (const ordered of [
      [baseSupport, support, sourceA, sourceB],
      [baseSupport, support, sourceB, sourceA],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-r22-f1-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(built.registry.recipes.has('fixture_r22_f1_place_0')).toBe(true);
      expect(built.registry.recipes.has('fixture_r22_f1_craft_0')).toBe(false);
    }
  });

  it('avoids LRU thrashing across consumable wrappers around distinct model variants', () => {
    const modelCount = 132;
    const variantCount = 1200;
    const guns = buildSharedGunFixtureData('fixture_r22_f2', modelCount, 500);
    const variants = Array.from({ length: variantCount }, (_v, i) => ({
      id: `fixture_r22_f2_var_${String(i).padStart(4, '0')}`,
      name: `V${i}`,
      category: 'weapon' as const,
      weight: 1000,
      size: guns.firearmDonor.size,
      firearm: guns.firearmDonor.firearm,
      workInProgress: false,
      model: `fixture_r22_f2_model_${i % modelCount}`,
      consumable: { capacity: 10 },
    }));
    const templateNode = guns.baseGunModel.gun!.attachments![0]!.node;
    const wrapperSlot = {
      id: 'fixture_r22_f2_wslot',
      mount: 'muzzle' as const,
      position: [0, 0, 0.3] as [number, number, number],
      direction: [0, 0, 1] as [number, number, number],
      up: [0, 1, 0] as [number, number, number],
    };
    const wrapperMeta = {
      id: 'fixture_r22_f2_watt',
      kind: 'muzzle-device' as const,
      mount: 'muzzle' as const,
      mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
      properties: {},
    };
    const directWrapperModels = [
      { ...guns.baseAttachAtomModel, id: 'fixture_r22_f2_watt_model', gun: { attachment: wrapperMeta } },
      {
        ...guns.baseGunAtomModel,
        id: 'fixture_r22_f2_wrap_model',
        collision: guns.baseAttachAtomModel.collision,
        gun: {
          ...guns.baseGunModel.gun!,
          attachmentSlots: [wrapperSlot],
          attachments: [{ ...wrapperMeta, node: templateNode, mountedAt: wrapperSlot.id }],
          compatibility: undefined,
          compatibilityPairs: undefined,
        },
      },
    ];
    const directWrapperAttItem = {
      id: 'fixture_r22_f2_watt_item',
      name: 'WA0',
      category: 'misc' as const,
      weight: 5,
      size: [1, 1] as [number, number],
      workInProgress: false,
      model: 'fixture_r22_f2_watt_model',
    };
    const makeSalvageRoutes = (spec: {
      readonly source: string;
      readonly prefix: string;
      readonly tag: string;
      readonly count: number;
    }) => ({
      source: spec.source,
      data: {
        items: Array.from({ length: spec.count }, (_r, idx) => ({
          id: `${spec.prefix}_src_${String(idx).padStart(4, '0')}`,
          name: `${spec.tag}${idx}`,
          category: 'misc' as const,
          weight: 2,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: [{ item: `fixture_r22_f2_wrap_${String(idx).padStart(4, '0')}`, count: 1 }],
        })),
      },
    });
    const baseRoutes = makeSalvageRoutes({
      source: 'fixture-r22-f2-a.json',
      prefix: 'fixture_r22_f2_a',
      tag: 'RA',
      count: 400,
    });
    const smallB = makeSalvageRoutes({
      source: 'fixture-r22-f2-b.json',
      prefix: 'fixture_r22_f2_b',
      tag: 'RB',
      count: 550,
    });
    const largeB = makeSalvageRoutes({
      source: 'fixture-r22-f2-b.json',
      prefix: 'fixture_r22_f2_b',
      tag: 'RB',
      count: 1200,
    });

    const makeWrapper = (i: number, directModelKind: 'none' | 'tiny' | 'equal') => {
      const varId = `fixture_r22_f2_var_${String(i).padStart(4, '0')}`;
      const modelId = directModelKind === 'tiny' ? 'fixture_r22_f2_wrap_model' : 'fixture_r22_f2_model_0';
      const wrapperBase =
        directModelKind === 'none'
          ? {
              category: 'misc' as const,
              weight: 2,
              size: [1, 1] as [number, number],
            }
          : {
              category: 'weapon' as const,
              weight: 1000,
              size: guns.firearmDonor.size,
              firearm: guns.firearmDonor.firearm,
              model: modelId,
            };
      return {
        id: `fixture_r22_f2_wrap_${String(i).padStart(4, '0')}`,
        name: `W${i}`,
        ...wrapperBase,
        workInProgress: false,
        consumableSlot: {
          accepts: [varId],
          comesWith: varId,
          swapSimSeconds: 5,
          drainPerGameHour: 1,
        },
      };
    };

    // Case 'none': ordinary wrapper around consumable gun variant (O(1) disjoint count reuse).
    // Case 'tiny': wrapper also mounts a 1-attachment direct model.
    // Case 'equal': wrapper mounts a 500-attachment direct model tying the round-robin indirect models in size.
    const measureCase = (directModelKind: 'none' | 'tiny' | 'equal') => {
      const wrappers = Array.from({ length: variantCount }, (_w, i) => makeWrapper(i, directModelKind));
      const support = {
        source: 'fixture-r22-f2-support.json',
        data: {
          sounds: guns.sounds,
          models: directModelKind === 'tiny' ? [...guns.models, ...directWrapperModels] : guns.models,
          items: [
            ...guns.attachItems,
            ...(directModelKind === 'tiny' ? [directWrapperAttItem] : []),
            ...variants,
            ...wrappers,
          ],
        },
      };
      const runWith = (extra: readonly (typeof baseRoutes)[]) => {
        const originalSet = Map.prototype.set;
        let attachmentBigIntSets = 0;
        Map.prototype.set = function (key, value) {
          if (typeof key === 'string' && key.startsWith('fixture_r22_f2_att_item_') && typeof value === 'bigint') {
            attachmentBigIntSets += 1;
          }
          return originalSet.call(this, key, value);
        };
        try {
          return { built: buildRegistry([baseSupport, support, baseRoutes, ...extra]), attachmentBigIntSets };
        } finally {
          Map.prototype.set = originalSet;
        }
      };
      expect(runWith([]).built.issues).toEqual([]);
      const runSmall = runWith([smallB]);
      const runLarge = runWith([largeB]);
      for (const run of [runSmall, runLarge]) {
        expect(run.built.issues).toEqual([
          expect.objectContaining({
            source: 'fixture-r22-f2-b.json',
            message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
          }),
        ]);
        expect(run.built.registry.items.has('fixture_r22_f2_a_src_0000')).toBe(true);
        expect(run.built.registry.items.has('fixture_r22_f2_b_src_0000')).toBe(false);
      }
      // Without decomposed wrapper batching / disjoint count reuse, 550 vs 1,200 routes added +325,000+ writes.
      expect(runLarge.attachmentBigIntSets - runSmall.attachmentBigIntSets).toBeLessThan(10_000);
    };

    measureCase('none');
    measureCase('tiny');
    measureCase('equal');
  });

  it('deduplicates shared rubble chunks when collecting solo-offender block dependencies', () => {
    const donorBlockMaterial = [...baseRegistry.blockMaterials.values()][0]!;
    const donorSounds = [
      ...new Set([donorBlockMaterial.blowSounds.noDamage, donorBlockMaterial.blowSounds.damage]),
    ].map((id) => baseRegistry.sounds.get(id)!);

    const measureSoloChain = (size: number) => {
      const rubbleItems = Array.from({ length: size }, (_r, i) => ({
        id: `fixture_r22_f3_rub_${i}`,
        name: `R${i}`,
        category: 'material' as const,
        weight: 1,
        size: [1, 1] as [number, number],
        workInProgress: false,
      }));
      const support = {
        source: 'fixture-r22-f3-support.json',
        data: {
          sounds: donorSounds,
          items: [
            {
              id: 'fixture_r22_f3_in',
              name: 'R22 F3 In',
              category: 'material' as const,
              weight: 1,
              size: [1, 1] as [number, number],
              workInProgress: false,
            },
            ...rubbleItems,
          ],
          blockMaterials: [
            {
              ...donorBlockMaterial,
              id: 'fixture_r22_f3_shared_mat',
              breakable: true,
              crumblesUnderLoad: false,
              flammability: undefined,
              rubble: rubbleItems.map((item) => ({ item: item.id, count: 1 })),
              fallsTo: { block: `fixture_r22_f3_b_${size - 1}` },
            },
          ],
          blocks: Array.from({ length: size }, (_b, i) => ({
            id: `fixture_r22_f3_b_${i}`,
            name: `B${i}`,
            color: '#7a5534',
            solid: true,
            opaque: true,
            material: 'fixture_r22_f3_shared_mat',
            ...(i + 1 < size ? { fallsTo: { block: `fixture_r22_f3_b_${i + 1}` } } : {}),
          })),
        },
      };
      const makePlacer = (label: string, blockIndex: number) => ({
        source: `fixture-r22-f3-placer-${label}.json`,
        data: {
          recipes: [
            {
              id: `fixture_r22_f3_place_${label}`,
              category: 'materials',
              tags: [],
              searchTerms: [],
              result: { block: `fixture_r22_f3_b_${blockIndex}`, count: 1 as const },
              placementReviewOrder: 'spot-first' as const,
              timeGameMinutes: 1,
              skills: { crafting: 0 },
              qualities: {},
              components: [[{ item: 'fixture_r22_f3_in', count: 1 }]],
            },
          ],
        },
      });
      const placerA = makePlacer('a', 0);
      const placerB = makePlacer('b', 1);

      const originalSetHas = Set.prototype.has;
      let rubbleItemSetHas = 0;
      Set.prototype.has = function (key) {
        if (typeof key === 'string' && key.startsWith('fixture_r22_f3_rub_')) {
          rubbleItemSetHas += 1;
        }
        return originalSetHas.call(this, key);
      };
      try {
        return { built: buildRegistry([baseSupport, support, placerA, placerB]), rubbleItemSetHas };
      } finally {
        Set.prototype.has = originalSetHas;
      }
    };

    const run512 = measureSoloChain(512);
    const run1024 = measureSoloChain(1024);
    for (const run of [run512, run1024]) {
      expect(run.built.issues.map((i) => i.source).sort()).toEqual([
        'fixture-r22-f3-placer-a.json',
        'fixture-r22-f3-placer-b.json',
      ]);
      for (const issue of run.built.issues) {
        expect(issue.message).toContain('material-cycle analysis exceeded its work limit');
      }
    }
    // Rescanning the shared rubble chunk per block gave 523,776 / 2,096,128 Set.has checks (4x); deduplicating stays O(N).
    expect(run1024.rubbleItemSetHas).toBeLessThan(30_000);
    expect(run1024.rubbleItemSetHas).toBeLessThan(run512.rubbleItemSetHas * 2.5);
  });

  it('preserves primary partition reuse across alternating shared blueprints during winner refinement', () => {
    const guns = buildBitmaskGunFixtureData('fixture_r23_f1', {
      modelCount: 313,
      attachmentCount: 500,
      bitmaskStart: 290,
      bitmaskBits: 9,
    });
    const debrisCombos = pickCombinations(
      Array.from({ length: 12 }, (_m, i) => 301 + i),
      4,
      260,
    );
    const makeAlternatingBp = (id: string, lastModel: number) => ({
      id,
      slots: Array.from({ length: 300 }, (_s, i) => {
        const m = i < 299 ? i : lastModel;
        return {
          id: `slot_${i}`,
          name: `Slot ${i}`,
          accepts: [`fixture_r23_f1_gun_${m}`],
          initial: { item: `fixture_r23_f1_gun_${m}`, condition: [0.8, 1] as [number, number] },
          service: { timeGameMinutes: 1 },
        };
      }),
    });
    const support = {
      source: 'fixture-r23-f1-support.json',
      data: {
        sounds: guns.sounds,
        models: guns.models,
        items: [
          {
            id: 'fixture_r23_f1_raw',
            name: 'R23 F1 Raw',
            category: 'material' as const,
            weight: 1,
            size: [1, 1] as [number, number],
            workInProgress: false,
          },
          ...guns.attachItems,
          ...guns.gunItems,
        ],
        partBlueprints: [makeAlternatingBp('fixture_r23_f1_bp_0', 299), makeAlternatingBp('fixture_r23_f1_bp_1', 300)],
        furniture: debrisCombos.map((combo, idx) => ({
          id: `fixture_r23_f1_furn_${idx}`,
          name: `R23 F1 Furn ${idx}`,
          size: [1, 1, 1] as [number, number, number],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          takeApart: { parts: `fixture_r23_f1_bp_${idx % 2}` },
          ruin: {
            debris: combo.map((m) => ({ item: `fixture_r23_f1_gun_${m}`, count: 1 })),
          },
        })),
      },
    };
    // Exact entries: A = 209,820 (valid alone), B = 228,410 (valid alone, costlier).
    const sourceA = {
      source: 'fixture-r23-f1-a.json',
      data: {
        recipes: debrisCombos.map((_c, idx) => ({
          id: `fixture_r23_f1_place_${idx}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { entity: `fixture_r23_f1_furn_${idx}`, count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r23_f1_raw', count: 1 }]],
        })),
      },
    };
    const sourceB = {
      source: 'fixture-r23-f1-b.json',
      data: {
        recipes: Array.from({ length: 455 }, (_r, idx) => ({
          id: `fixture_r23_f1_craft_${idx}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: 'fixture_r23_f1_gun_0', count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: 'fixture_r23_f1_raw', count: 1 }]],
        })),
      },
    };

    expect(buildRegistry([baseSupport, support, sourceA]).issues).toEqual([]);
    expect(buildRegistry([baseSupport, support, sourceB]).issues).toEqual([]);
    for (const ordered of [
      [baseSupport, support, sourceA, sourceB],
      [baseSupport, support, sourceB, sourceA],
    ]) {
      const built = buildRegistry(ordered);
      expect(built.issues).toEqual([
        expect.objectContaining({
          source: 'fixture-r23-f1-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      ]);
      expect(built.registry.recipes.has('fixture_r23_f1_place_0')).toBe(true);
      expect(built.registry.recipes.has('fixture_r23_f1_craft_0')).toBe(false);
    }
  });

  it('caches shared blueprint component deltas instead of copying them per entity when debris is primary', () => {
    const runCase = (
      size: number,
      overlapWithBlueprint: boolean,
      windowShardMode: 'none' | 'subset' | 'novel' = 'none',
    ) =>
      measureHeavyDebrisSharedBlueprint({
        baseSupportSource: baseSupport,
        debrisGuns: buildSharedGunFixtureData('fixture_r23_f2_deb', 4, Math.floor(size / 4) + 1),
        size,
        overlapWithBlueprint,
        windowShardMode,
      });
    const runDisjoint256 = runCase(256, false);
    const runDisjoint512 = runCase(512, false);
    const runOverlap256 = runCase(256, true);
    const runOverlap512 = runCase(512, true);
    const runWindowSubsetDisjoint256 = runCase(256, false, 'subset');
    const runWindowSubsetDisjoint512 = runCase(512, false, 'subset');
    const runWindowSubsetOverlap512 = runCase(512, true, 'subset');
    const runWindowNovel512 = runCase(512, false, 'novel');

    for (const run of [
      runDisjoint256,
      runDisjoint512,
      runOverlap256,
      runOverlap512,
      runWindowSubsetDisjoint256,
      runWindowSubsetDisjoint512,
      runWindowSubsetOverlap512,
      runWindowNovel512,
    ]) {
      expect(run.built.issues.length).toBeGreaterThanOrEqual(1);
      expect(run.built.issues[0]?.message).toContain('material-cycle analysis exceeded its work limit');
      expect(run.deltaCacheSets).toBeGreaterThanOrEqual(1);
      // Proves the component-ref spy observes per-model interning once per model while zero string-keyed copies occur.
      expect(run.modelCompInternSets).toBe(run.size);
      expect(run.bpCompMapSets).toBe(0);
    }
  });

  it('interns compact delta cache keys instead of retaining quadratic-length component signatures', () => {
    const runIdentical256 = measureSharedBlueprintDeltaCacheKeys({
      baseSupportSource: baseSupport,
      guns: buildSharedGunFixtureData('fixture_r24_f1_id', 1, 129),
      size: 256,
      distinctDebris: false,
    });
    const runIdentical512 = measureSharedBlueprintDeltaCacheKeys({
      baseSupportSource: baseSupport,
      guns: buildSharedGunFixtureData('fixture_r24_f1_id', 1, 129),
      size: 512,
      distinctDebris: false,
    });
    const runDistinct512 = measureSharedBlueprintDeltaCacheKeys({
      baseSupportSource: baseSupport,
      guns: buildSharedGunFixtureData('fixture_r24_f1_dist', 1, 129),
      size: 512,
      distinctDebris: true,
    });

    for (const run of [runIdentical256, runIdentical512, runDistinct512]) {
      expect(run.built.issues.length).toBeGreaterThanOrEqual(1);
      expect(run.built.issues[0]?.message).toContain('material-cycle analysis exceeded its work limit');
      expect(run.distinctDeltaCacheKeys).toBeGreaterThanOrEqual(1);
    }
    // Identical single-gun debris collapses to one compact integer-pair key rather than N × 14 KB full signatures.
    expect(runIdentical256.distinctDeltaCacheKeys).toBe(1);
    expect(runIdentical512.distinctDeltaCacheKeys).toBe(1);
    expect(runIdentical512.deltaCacheKeyChars).toBeLessThan(4000);
    // Even with N distinct single-gun debris chunks, compact keys stay O(N) chars instead of 7M+ chars.
    expect(runDistinct512.distinctDeltaCacheKeys).toBe(512);
    expect(runDistinct512.deltaCacheKeyChars).toBeLessThan(10_000);
    expect(runIdentical512.longSigMapKeyChars).toBeLessThan(200_000);
    expect(runIdentical512.longSigMapKeyChars).toBeLessThan(runIdentical256.longSigMapKeyChars * 2.5);
  });

  it('uses sparse partition stamps for one-off and sparse primaries without quadratic bitset allocation', () => {
    const runOneOff256 = measureSparsePrimaryBitsetAllocation({
      baseSupportSource: baseSupport,
      guns: buildSharedGunFixtureData('fixture_r24_f3_one', 1, 129),
      size: 256,
      copiesPerBlueprint: 1,
    });
    const runOneOff512 = measureSparsePrimaryBitsetAllocation({
      baseSupportSource: baseSupport,
      guns: buildSharedGunFixtureData('fixture_r24_f3_one', 1, 129),
      size: 512,
      copiesPerBlueprint: 1,
    });
    const runReusedSparse512 = measureSparsePrimaryBitsetAllocation({
      baseSupportSource: baseSupport,
      guns: buildSharedGunFixtureData('fixture_r24_f3_two', 1, 129),
      size: 512,
      copiesPerBlueprint: 2,
    });
    const runReusedDense = measureDenseAlternatingPrimaryBitsets({
      baseSupportSource: baseSupport,
      guns: buildBitmaskGunFixtureData('fixture_r24_f3_dense', {
        modelCount: 58,
        attachmentCount: 1000,
        bitmaskStart: 36,
        bitmaskBits: 10,
      }),
      combos: pickCombinations(
        Array.from({ length: 12 }, (_m, i) => 46 + i),
        6,
        360,
      ),
    });

    for (const run of [runOneOff256, runOneOff512, runReusedSparse512]) {
      expect(run.built.issues.length).toBeGreaterThanOrEqual(1);
      expect(run.built.issues[0]?.message).toContain('material-cycle analysis exceeded its work limit');
      // Confirms the component partition actually built and ran across all size classes.
      expect(run.maxPartitionStampLen).toBeGreaterThanOrEqual(run.size);
      // One-off and 2-class sparse primaries stay on sparse Int32Array stamps (0 Uint32Array bitsets).
      expect(run.uint32AllocCount).toBe(0);
      expect(run.uint32AllocWords).toBe(0);
    }
    // Genuinely reused dense primaries (alternating activations across two dense blueprints) still promote once each.
    expect(runReusedDense.built.issues.length).toBeGreaterThanOrEqual(1);
    expect(runReusedDense.built.issues[0]?.message).toContain('material-cycle analysis exceeded its work limit');
    expect(runReusedDense.uint32AllocCount).toBe(2);
  });

  it('interns component identities before building canonical blueprint signatures with long model ids', () => {
    const run256 = measureLongModelIdBlueprintSignatures({
      baseSupportSource: baseSupport,
      guns: buildSharedGunFixtureData('fixture_r25_f1_256', 1, 129),
      blueprintCount: 256,
      longModelIdLen: 2048,
    });
    const run512 = measureLongModelIdBlueprintSignatures({
      baseSupportSource: baseSupport,
      guns: buildSharedGunFixtureData('fixture_r25_f1_512', 1, 129),
      blueprintCount: 512,
      longModelIdLen: 4096,
    });

    for (const run of [run256, run512]) {
      expect(run.built.issues.length).toBeGreaterThanOrEqual(1);
      expect(run.built.issues[0]?.message).toContain('material-cycle analysis exceeded its work limit');
      // Confirms all distinct blueprint signatures were interned into compact integer-list keys.
      expect(run.internedSigCount).toBeGreaterThanOrEqual(run.blueprintCount);
      expect(run.internedSigChars).toBeLessThan(run.blueprintCount * 20);
      // Zero composite map keys ever embed the long model id.
      expect(run.longModelCompSigKeys).toBe(0);
    }
    // Without per-component interning, copying a 4096-char model id across 512 signatures wrote 4M+ chars (4x).
    expect(run512.longModelKeyChars).toBeLessThan(150_000);
    expect(run512.longModelKeyChars).toBeLessThan(run256.longModelKeyChars * 2.5);
  });

  it('avoids copying or rebuilding high-overlap blueprint differences under cyclic access', () => {
    const guns = buildSharedGunFixtureData('fixture_r25_f2_heavy', 1, 1000);
    const run10Cycles = measureCyclicHighOverlapBlueprints({
      baseSupportSource: baseSupport,
      heavyGuns: guns,
      blueprintCount: 70,
      poolSize: 1000,
      cycles: 10,
    });
    const run20Cycles = measureCyclicHighOverlapBlueprints({
      baseSupportSource: baseSupport,
      heavyGuns: guns,
      blueprintCount: 70,
      poolSize: 1000,
      cycles: 20,
    });

    for (const run of [run10Cycles, run20Cycles]) {
      expect(run.built.issues.length).toBeGreaterThanOrEqual(1);
      expect(run.built.issues[0]?.message).toContain('material-cycle analysis exceeded its work limit');
      expect(run.distinctDeltaCacheKeys).toBe(70);
      // Each pool model is interned once; zero-copy delta layers never allocate per-entity string-keyed component maps.
      expect(run.modelCompInternSets).toBe(1000);
      expect(run.bpCompMapSets).toBe(0);
      expect(run.heavyOverlapSetHas).toBeGreaterThanOrEqual(70);
    }
    // Cyclic access past the old 65-entry ref-weighted LRU stays cached without per-cycle overlap rescans.
    expect(run20Cycles.heavyOverlapSetHas).toBeLessThanOrEqual(run10Cycles.heavyOverlapSetHas + 70);
    expect(run20Cycles.heavyOverlapSetHas).toBeLessThan(500);
  });

  it('does not poison shared component-union caches when delta overlap budget exhausts before direct refinement', () => {
    const run = measureDirectUnionCacheAfterOverlapExhaustion({
      baseSupportSource: baseSupport,
      heavyGuns: buildSharedGunFixtureData('fixture_r26_f1_heavy', 1, 1000),
      pGuns: buildSharedGunFixtureData('fixture_r26_f1_p', 1, 500),
      qGuns: buildSharedGunFixtureData('fixture_r26_f1_q', 1, 550),
    });

    // Both source orderings must blame sourceA first (higher exact entry count once unpoisoned p_att items are
    // counted) instead of undercounting sourceA via a stale union cache entry and wrongly blaming sourceB first.
    for (const built of [run.ab, run.ba]) {
      expect(built.issues.length).toBeGreaterThanOrEqual(2);
      expect(built.issues[0]).toEqual(
        expect.objectContaining({
          source: 'fixture_r26_f1-a.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      );
      expect(built.issues[1]).toEqual(
        expect.objectContaining({
          source: 'fixture_r26_f1-b.json',
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      );
    }
  });

  it('excludes skipped primary classes when estimating shared partition work', () => {
    const result = measurePrimaryExcludedPartitionAttribution({
      baseSupportSource: baseSupport,
      heavyGuns: buildSharedGunFixtureData('fixture_r26_f2_p', 1, 1000),
    });

    // Exact placers cost (~4.01M entries) is cheaper than sourceB (4,100 recipes ~4.11M); excluding skipped primary
    // classes keeps all 3,984 extra groups inside partition budget so both orderings blame sourceB first, not placers.
    for (const built of [result.ab, result.ba]) {
      expect(built.issues.map((issue) => issue.source)).toEqual(['fixture_r26_f2-b.json', 'fixture_r26_f2-a.json']);
      for (const issue of built.issues) {
        expect(issue.message).toContain('material-cycle analysis exceeded its work limit');
      }
    }
  });

  it('excludes duplicate second-layer classes when estimating shared partition work', () => {
    const result = measureSecondLayerExcludedPartitionAttribution({
      baseSupportSource: baseSupport,
      heavyGuns: buildSharedGunFixtureData('fixture_r27_f1_p', 1, 1000),
    });

    // Exact placers cost (~2.01M entries) is cheaper than sourceB (2,100 recipes ~2.10M); excluding H's duplicated
    // second-layer classes keeps all 1,996 extra groups inside partition+winner budgets so both orderings blame sourceB.
    for (const built of [result.ab, result.ba]) {
      expect(built.issues.map((issue) => issue.source)).toEqual(['fixture_r27_f1-b.json', 'fixture_r27_f1-a.json']);
      for (const issue of built.issues) {
        expect(issue.message).toContain('material-cycle analysis exceeded its work limit');
      }
    }
  });

  it('defers non-representative primary base overlap charges when extra stamping adds no uncovered classes', () => {
    const result = measureConditionalPrimaryBasePartitionAttribution({
      baseSupportSource: baseSupport,
      heavyGuns: buildSharedGunFixtureData('fixture_r28_f1_p', 1, 1000),
    });

    // Exact placers cost (~2.71M entries) is cheaper than sourceB (2,800 recipes ~2.81M); deferring non-rep primary
    // base overlap checks until stamping finds uncovered classes keeps all 2,700 triples in partition budget.
    for (const built of [result.ab, result.ba]) {
      expect(built.issues.map((issue) => issue.source)).toEqual(['fixture_r28_f1-b.json', 'fixture_r28_f1-a.json']);
      for (const issue of built.issues) {
        expect(issue.message).toContain('material-cycle analysis exceeded its work limit');
      }
    }
  });

  it('does not charge unexecuted delta-base scans when a conditional primary overlap scan is skipped', () => {
    const result = measureConditionalPrimaryBasePartitionAttribution({
      baseSupportSource: baseSupport,
      heavyGuns: buildSharedGunFixtureData('fixture_r29_f1_p', 1, 1000),
      prefix: 'fixture_r29_f1',
      budgetDrainSmallGroupCount: 1040,
      debrisItemCount: 3599,
      competitorRecipeCount: 3850,
    });

    // After 1,040 uncovered 1-att shard groups, remaining partition budget cannot afford both the debris triple's
    // 1,000-key primary overlap scan and its 3,599-item debris delta scan; skipping without charging the unexecuted
    // delta scan preserves enough budget for the 2,700 P/H triples so both source orderings blame sourceB first.
    for (const built of [result.ab, result.ba]) {
      expect(built.issues.map((issue) => issue.source)).toEqual(['fixture_r29_f1-b.json', 'fixture_r29_f1-a.json']);
      for (const issue of built.issues) {
        expect(issue.message).toContain('material-cycle analysis exceeded its work limit');
      }
    }
  });

  it('orders fitted prewarming deterministically across reversed source orders', () => {
    const result = measureDeterministicPrewarmOrder({
      baseSupportSource: baseSupport,
      guns: buildSharedGunFixtureData('fixture_r26_f3', 67, 1000),
    });

    expect(result.ab.issues.length).toBeGreaterThanOrEqual(1);
    expect(result.ba.issues.length).toBeGreaterThanOrEqual(1);
    // Index [0] is admission's modelFitted map, [1] is diagnostic prewarming's fresh FittedItemIndex map.
    expect(result.modelFittedMapsAB.length).toBeGreaterThanOrEqual(2);
    expect(result.modelFittedMapsBA.length).toBeGreaterThanOrEqual(2);
    expect(result.modelFittedMapsAB[1]!.length).toBe(67);
    expect(result.modelFittedMapsBA[1]).toEqual(result.modelFittedMapsAB[1]);
  });

  it('avoids re-enumerating a shared heavy component across two extra delta layers during direct refinement', () => {
    const heavyGuns = buildSharedGunFixtureData('fixture_r26_f4_h', 1, 1000);
    const primaryGuns = buildSharedGunFixtureData('fixture_r26_f4_q', 3, 1000);
    const run2 = measureTwoLayerSharedComponentDirectRefinement({
      baseSupportSource: baseSupport,
      heavyGuns,
      primaryGuns,
      tripleCount: 2,
    });
    const run12 = measureTwoLayerSharedComponentDirectRefinement({
      baseSupportSource: baseSupport,
      heavyGuns,
      primaryGuns,
      tripleCount: 12,
    });

    for (const run of [run2, run12]) {
      expect(run.built.issues.length).toBeGreaterThanOrEqual(1);
      expect(run.built.issues[0]).toEqual(
        expect.objectContaining({
          source: `${run.prefix}-a.json`,
          message: expect.stringContaining('material-cycle analysis exceeded its work limit'),
        }),
      );
      expect(run.hMapKeysCalls).toBeGreaterThanOrEqual(run.tripleCount * 3);
    }
    // Per additional triple (10 delta): 1 chunk resolution ([H,A_i]) + 1 extra-comp visit + 1 union build = 30
    // (re-enumerating H in layer 2 during direct refinement would add 20 extra visits -> 50).
    expect(run12.hMapKeysCalls - run2.hMapKeysCalls).toBe(30);
  });
});

const COMPACT_PAIR_SIG_PATTERN = /^\d+,\d+$/;
const COMPACT_MULTI_SIG_PATTERN = /^\d+(?:,\d+)+$/;

function isFixtureModelCompRef(value: unknown, modelIdPrefix: string): boolean {
  if (typeof value !== 'object' || value === null || !('kind' in value) || value.kind !== 'model') {
    return false;
  }
  const { model } = value as { readonly model?: unknown };
  return (
    typeof model === 'object' &&
    model !== null &&
    'id' in model &&
    typeof (model as { readonly id?: unknown }).id === 'string' &&
    (model as { readonly id: string }).id.startsWith(modelIdPrefix)
  );
}

function measureLongModelIdBlueprintSignatures(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly guns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  };
  readonly blueprintCount: number;
  readonly longModelIdLen: number;
}) {
  const { baseSupportSource, guns, blueprintCount, longModelIdLen } = spec;
  const prefix = `fixture_r25_f1_n${blueprintCount}`;
  const longModelMarker = `${prefix}_long_m_`;
  const longModelId = `${longModelMarker}${'x'.repeat(longModelIdLen)}`;
  const uniqueGuns = buildOneAttGunArrays(prefix, blueprintCount, guns, { shortTag: 'U' });
  const templateNode = guns.baseGunModel.gun!.attachments![0]!.node;
  const commonSlot = {
    id: `${prefix}_cslot`,
    mount: 'muzzle' as const,
    position: [0, 0, 0.3] as [number, number, number],
    direction: [0, 0, 1] as [number, number, number],
    up: [0, 1, 0] as [number, number, number],
  };
  const commonMeta = {
    id: `${prefix}_catt`,
    kind: 'muzzle-device' as const,
    mount: 'muzzle' as const,
    mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
    properties: {},
  };
  const support = {
    source: `${prefix}-support.json`,
    data: {
      sounds: guns.sounds,
      models: [
        ...guns.models,
        ...uniqueGuns.models,
        {
          ...guns.baseAttachAtomModel,
          id: `${prefix}_catt_model`,
          gun: { attachment: commonMeta },
        },
        {
          ...guns.baseGunAtomModel,
          id: longModelId,
          collision: guns.baseAttachAtomModel.collision,
          gun: {
            ...guns.baseGunModel.gun!,
            attachmentSlots: [commonSlot],
            attachments: [{ ...commonMeta, node: templateNode, mountedAt: commonSlot.id }],
            compatibility: undefined,
            compatibilityPairs: undefined,
          },
        },
      ],
      items: [
        {
          id: `${prefix}_raw`,
          name: 'R25 F1 Raw',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...guns.attachItems,
        ...guns.gunItems,
        ...uniqueGuns.items,
        {
          id: `${prefix}_catt_item`,
          name: 'CA0',
          category: 'misc' as const,
          weight: 10,
          size: [1, 1] as [number, number],
          workInProgress: false,
          model: `${prefix}_catt_model`,
        },
        {
          id: `${prefix}_cgun`,
          name: 'CG0',
          category: 'weapon' as const,
          weight: 1000,
          size: guns.firearmDonor.size,
          firearm: guns.firearmDonor.firearm,
          workInProgress: false,
          model: longModelId,
        },
      ],
      partBlueprints: Array.from({ length: blueprintCount }, (_b, i) => ({
        id: `${prefix}_bp_${i}`,
        slots: [
          {
            id: 'slot_common',
            name: 'Common',
            accepts: [`${prefix}_cgun`],
            initial: { item: `${prefix}_cgun`, condition: [0.8, 1] as [number, number] },
            service: { timeGameMinutes: 1 },
          },
          {
            id: 'slot_unique',
            name: 'Unique',
            accepts: [`${prefix}_gun_${i}`],
            initial: { item: `${prefix}_gun_${i}`, condition: [0.8, 1] as [number, number] },
            service: { timeGameMinutes: 1 },
          },
        ],
      })),
      furniture: Array.from({ length: blueprintCount }, (_f, i) => ({
        id: `${prefix}_furn_${i}`,
        name: `R25 F1 Furn ${i}`,
        size: [1, 1, 1] as [number, number, number],
        color: '#808080',
        massKg: 5,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
        takeApart: { parts: `${prefix}_bp_${i}` },
        ruin: { debris: [{ item: `${prefix}_cgun`, count: 1 }] },
      })),
    },
  };
  const placers = {
    source: `${prefix}-placers.json`,
    data: {
      recipes: Array.from({ length: blueprintCount }, (_r, i) => ({
        id: `${prefix}_place_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { entity: `${prefix}_furn_${i}`, count: 1 as const },
        placementReviewOrder: 'spot-first' as const,
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };
  const heavyGunId = (guns.gunItems[0] as { readonly id: string }).id;
  const pushOver = {
    source: `${prefix}-push.json`,
    data: {
      recipes: Array.from({ length: 2200 }, (_r, i) => ({
        id: `${prefix}_push_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { item: heavyGunId, count: 1 },
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };

  const originalSet = Map.prototype.set;
  let longModelKeyChars = 0;
  let longModelCompSigKeys = 0;
  let internedSigCount = 0;
  let internedSigChars = 0;
  Map.prototype.set = function (key, value) {
    if (typeof key === 'string') {
      if (key.includes(longModelMarker)) {
        longModelKeyChars += key.length;
        if (key.includes(',') || key.includes('\0')) {
          longModelCompSigKeys += 1;
        }
      }
      if (typeof value === 'number' && COMPACT_PAIR_SIG_PATTERN.test(key)) {
        internedSigCount += 1;
        internedSigChars += key.length;
      }
    }
    return originalSet.call(this, key, value);
  };
  try {
    return {
      built: buildRegistry([baseSupportSource, support, placers, pushOver]),
      blueprintCount,
      longModelKeyChars,
      longModelCompSigKeys,
      internedSigCount,
      internedSigChars,
    };
  } finally {
    Map.prototype.set = originalSet;
  }
}

function measureCyclicHighOverlapBlueprints(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly heavyGuns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  };
  readonly blueprintCount: number;
  readonly poolSize: number;
  readonly cycles: number;
}) {
  const { baseSupportSource, heavyGuns, blueprintCount, poolSize, cycles } = spec;
  const prefix = `fixture_r25_f2_c${cycles}`;
  const poolGuns = buildOneAttGunArrays(prefix, poolSize, heavyGuns, { shortTag: 'P' });
  const heavyGunId = (heavyGuns.gunItems[0] as { readonly id: string }).id;
  // Each blueprint pairs the 1,000-att heavy gun (weight > half the blueprint) with poolSize - 1 pool guns,
  // omitting one distinct gun per blueprint so all blueprintCount blueprints are distinct.
  const partBlueprints = Array.from({ length: blueprintCount }, (_b, b) => {
    const slots = [
      {
        id: 'slot_heavy',
        name: 'Heavy',
        accepts: [heavyGunId],
        initial: { item: heavyGunId, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      },
    ];
    for (let p = 0; p < poolSize; p += 1) {
      if (p === b) {
        continue;
      }
      slots.push({
        id: `slot_${p}`,
        name: `Slot ${p}`,
        accepts: [`${prefix}_gun_${p}`],
        initial: { item: `${prefix}_gun_${p}`, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      });
    }
    return { id: `${prefix}_bp_${b}`, slots };
  });
  const entityCount = blueprintCount * cycles;
  const support = {
    source: `${prefix}-support.json`,
    data: {
      sounds: heavyGuns.sounds,
      models: [...heavyGuns.models, ...poolGuns.models],
      items: [
        {
          id: `${prefix}_raw`,
          name: 'R25 F2 Raw',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...heavyGuns.attachItems,
        ...heavyGuns.gunItems,
        ...poolGuns.items,
      ],
      partBlueprints,
      furniture: Array.from({ length: entityCount }, (_f, idx) => ({
        id: `${prefix}_furn_${idx}`,
        name: `R25 F2 Furn ${idx}`,
        size: [1, 1, 1] as [number, number, number],
        color: '#808080',
        massKg: 5,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
        takeApart: { parts: `${prefix}_bp_${idx % blueprintCount}` },
        ruin: { debris: [{ item: heavyGunId, count: 1 }] },
      })),
    },
  };
  const placers = {
    source: `${prefix}-placers.json`,
    data: {
      recipes: Array.from({ length: entityCount }, (_r, idx) => ({
        id: `${prefix}_place_${idx}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { entity: `${prefix}_furn_${idx}`, count: 1 as const },
        placementReviewOrder: 'spot-first' as const,
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };

  const originalMapSet = Map.prototype.set;
  const originalSetHas = Set.prototype.has;
  const distinctDeltaCacheKeys = new Set<string>();
  let modelCompInternSets = 0;
  let bpCompMapSets = 0;
  let heavyOverlapSetHas = 0;
  Map.prototype.set = function (key, value) {
    if (typeof key === 'string' && typeof value === 'object' && value !== null && 'extraCompSigKey' in value) {
      distinctDeltaCacheKeys.add(key);
    }
    if (isFixtureModelCompRef(value, `${prefix}_model_`)) {
      if (typeof key === 'string') {
        bpCompMapSets += 1;
      } else {
        modelCompInternSets += 1;
      }
    }
    return originalMapSet.call(this, key, value);
  };
  Set.prototype.has = function (value) {
    if (isFixtureModelCompRef(value, 'fixture_r25_f2_heavy_model_')) {
      heavyOverlapSetHas += 1;
    }
    return originalSetHas.call(this, value);
  };
  try {
    return {
      built: buildRegistry([baseSupportSource, support, placers]),
      distinctDeltaCacheKeys: distinctDeltaCacheKeys.size,
      modelCompInternSets,
      bpCompMapSets,
      heavyOverlapSetHas,
    };
  } finally {
    Map.prototype.set = originalMapSet;
    Set.prototype.has = originalSetHas;
  }
}

function buildWindowSpec(shardItemId: string, soundId: string) {
  return {
    inside: 'front' as const,
    hinge: 'low' as const,
    thicknessBlocks: 0.2,
    frameWidthBlocks: 0.1,
    sashWidthBlocks: 0.1,
    passageLeewayMetres: 0.1,
    openTurnRadians: 1.5,
    handlingSimSeconds: 1,
    initialPane: 'intact' as const,
    initialLatched: false,
    minimumForce: 1,
    breakForce: 5,
    forceTaken: 2,
    shards: { item: shardItemId, count: 1 },
    impactSound: soundId,
    shatterSound: soundId,
    glass: { color: '#aaccff', opacity: 0.4, thicknessBlocks: 0.05 },
    hardwareColor: '#555555',
    hardwareSizeBlocks: 0.05,
    remnantHeightBlocks: 0.1,
  };
}

function buildOneAttGunArrays(
  prefix: string,
  count: number,
  donor: {
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  },
  opts?: { readonly sharp?: boolean | undefined; readonly shortTag?: string | undefined },
) {
  const sharp = opts?.sharp ?? false;
  const tag = opts?.shortTag ?? 'B';
  const templateNode = donor.baseGunModel.gun!.attachments![0]!.node;
  const slots = Array.from({ length: count }, (_s, i) => ({
    id: `${prefix}_slot_${i}`,
    mount: 'muzzle' as const,
    position: [0, 0, 0.3] as [number, number, number],
    direction: [0, 0, 1] as [number, number, number],
    up: [0, 1, 0] as [number, number, number],
  }));
  const metas = Array.from({ length: count }, (_a, i) => ({
    id: `${prefix}_att_${i}`,
    kind: 'muzzle-device' as const,
    mount: 'muzzle' as const,
    mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
    properties: {},
  }));
  const models = [
    ...metas.map((meta, i) => ({
      ...donor.baseAttachAtomModel,
      id: `${prefix}_att_model_${i}`,
      gun: { attachment: meta },
    })),
    ...slots.map((slot, i) => ({
      ...donor.baseGunAtomModel,
      id: `${prefix}_model_${i}`,
      collision: donor.baseAttachAtomModel.collision,
      gun: {
        ...donor.baseGunModel.gun!,
        attachmentSlots: [slot],
        attachments: [{ ...metas[i]!, node: templateNode, mountedAt: slot.id }],
        compatibility: undefined,
        compatibilityPairs: undefined,
      },
    })),
  ];
  const items = [
    ...metas.map((_m, i) => ({
      id: `${prefix}_att_item_${i}`,
      name: `${tag}A${i}`,
      category: 'misc' as const,
      weight: 10,
      size: [1, 1] as [number, number],
      workInProgress: false,
      model: `${prefix}_att_model_${i}`,
    })),
    ...slots.map((_s, i) => ({
      id: `${prefix}_gun_${i}`,
      name: `${tag}G${i}`,
      category: 'weapon' as const,
      weight: 1000,
      size: donor.firearmDonor.size,
      firearm: donor.firearmDonor.firearm,
      workInProgress: false,
      ...(sharp ? { groundHazard: 'sharp' as const } : {}),
      model: `${prefix}_model_${i}`,
    })),
  ];
  return { models, items };
}

function measureSharedBlueprintDeltaCacheKeys(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly guns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  };
  readonly size: number;
  readonly distinctDebris: boolean;
}) {
  const { baseSupportSource, guns, size, distinctDebris } = spec;
  const prefix = `fixture_r24_f1_${distinctDebris ? 'd' : 's'}_${size}`;
  const bpGuns = buildOneAttGunArrays(prefix, size, guns);
  const support = {
    source: `${prefix}-support.json`,
    data: {
      sounds: guns.sounds,
      models: [...guns.models, ...bpGuns.models],
      items: [
        {
          id: `${prefix}_raw`,
          name: 'R24 F1 Raw',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...guns.attachItems,
        ...guns.gunItems,
        ...bpGuns.items,
      ],
      partBlueprints: [
        {
          id: `${prefix}_bp`,
          slots: Array.from({ length: size }, (_s, i) => ({
            id: `slot_${i}`,
            name: `Slot ${i}`,
            accepts: [`${prefix}_gun_${i}`],
            initial: { item: `${prefix}_gun_${i}`, condition: [0.8, 1] as [number, number] },
            service: { timeGameMinutes: 1 },
          })),
        },
      ],
      furniture: Array.from({ length: size }, (_f, i) => ({
        id: `${prefix}_furn_${i}`,
        name: `R24 F1 Furn ${i}`,
        size: [1, 1, 1] as [number, number, number],
        color: '#808080',
        massKg: 5,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
        takeApart: { parts: `${prefix}_bp` },
        ruin: { debris: [{ item: `${prefix}_gun_${distinctDebris ? i : 0}`, count: 1 }] },
      })),
    },
  };
  const placers = {
    source: `${prefix}-placers.json`,
    data: {
      recipes: Array.from({ length: size }, (_r, i) => ({
        id: `${prefix}_place_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { entity: `${prefix}_furn_${i}`, count: 1 as const },
        placementReviewOrder: 'spot-first' as const,
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };
  const heavyGunId = (guns.gunItems[0] as { readonly id: string }).id;
  const pushOver = {
    source: `${prefix}-push.json`,
    data: {
      recipes: Array.from({ length: 2200 }, (_r, i) => ({
        id: `${prefix}_push_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { item: heavyGunId, count: 1 },
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };

  const originalSet = Map.prototype.set;
  const distinctDeltaCacheKeys = new Set<string>();
  let deltaCacheKeyChars = 0;
  let longSigMapKeyChars = 0;
  Map.prototype.set = function (key, value) {
    if (typeof key === 'string') {
      if (typeof value === 'object' && value !== null && 'extraCompSigKey' in value) {
        distinctDeltaCacheKeys.add(key);
        deltaCacheKeyChars += key.length;
      }
      if (key.length > 500 && COMPACT_MULTI_SIG_PATTERN.test(key)) {
        longSigMapKeyChars += key.length;
      }
    }
    return originalSet.call(this, key, value);
  };
  try {
    return {
      built: buildRegistry([baseSupportSource, support, placers, pushOver]),
      distinctDeltaCacheKeys: distinctDeltaCacheKeys.size,
      deltaCacheKeyChars,
      longSigMapKeyChars,
    };
  } finally {
    Map.prototype.set = originalSet;
  }
}

function measureDenseAlternatingPrimaryBitsets(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly guns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
  };
  readonly combos: readonly (readonly number[])[];
}) {
  const { baseSupportSource, guns, combos } = spec;
  const prefix = 'fixture_r24_f3_dense';
  // Two dense blueprints sharing all but their final model, including the bitmask models so each covers many classes.
  const makeDenseBp = (id: string, lastModel: number) => ({
    id,
    slots: [
      ...Array.from({ length: 34 }, (_s, i) => ({
        id: `slot_${i}`,
        name: `Slot ${i}`,
        accepts: [`${prefix}_gun_${i}`],
        initial: { item: `${prefix}_gun_${i}`, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      })),
      ...Array.from({ length: 10 }, (_s, i) => ({
        id: `slot_b_${i}`,
        name: `Slot B${i}`,
        accepts: [`${prefix}_gun_${36 + i}`],
        initial: { item: `${prefix}_gun_${36 + i}`, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      })),
      {
        id: 'slot_last',
        name: 'Slot Last',
        accepts: [`${prefix}_gun_${lastModel}`],
        initial: { item: `${prefix}_gun_${lastModel}`, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      },
    ],
  });
  const furniture = combos.map((combo, idx) => ({
    id: `${prefix}_furn_${idx}`,
    name: `Dense Furn ${idx}`,
    size: [1, 1, 1] as [number, number, number],
    color: '#808080',
    massKg: 5,
    breach: fixtureBreach(),
    material: FIXTURE_MATERIAL,
    takeApart: { parts: `${prefix}_bp_${idx % 2}` },
    ruin: {
      debris: combo.map((m) => ({ item: `${prefix}_gun_${m}`, count: 1 })),
    },
  }));
  const support = {
    source: `${prefix}-support.json`,
    data: {
      sounds: guns.sounds,
      models: guns.models,
      items: [
        {
          id: `${prefix}_raw`,
          name: 'R24 F3 Dense Raw',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...guns.attachItems,
        ...guns.gunItems,
      ],
      partBlueprints: [makeDenseBp(`${prefix}_bp_0`, 34), makeDenseBp(`${prefix}_bp_1`, 35)],
      furniture,
    },
  };
  const makePlacerSource = (label: string, parity: number, extraCount: number) => ({
    source: `${prefix}-placers-${label}.json`,
    data: {
      recipes: [
        ...furniture
          .filter((_f, idx) => idx % 2 === parity)
          .map((f) => ({
            id: `${f.id}_place`,
            category: 'materials',
            tags: [],
            searchTerms: [],
            result: { entity: f.id, count: 1 as const },
            placementReviewOrder: 'spot-first' as const,
            timeGameMinutes: 1,
            skills: { crafting: 0 },
            qualities: {},
            components: [[{ item: `${prefix}_raw`, count: 1 }]],
          })),
        ...Array.from({ length: extraCount }, (_r, i) => ({
          id: `${prefix}_${label}_pad_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: `${prefix}_gun_0`, count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: `${prefix}_raw`, count: 1 }]],
        })),
      ],
    },
  });
  const sourceA = makePlacerSource('a', 0, 0);
  const sourceB = makePlacerSource('b', 1, 1);

  const OriginalUint32Array = globalThis.Uint32Array;
  let uint32AllocCount = 0;
  globalThis.Uint32Array = new Proxy(OriginalUint32Array, {
    construct(target, args, newTarget) {
      uint32AllocCount += 1;
      return Reflect.construct(target, args, newTarget) as Uint32Array;
    },
  });
  try {
    return {
      built: buildRegistry([baseSupportSource, support, sourceA, sourceB]),
      uint32AllocCount,
    };
  } finally {
    globalThis.Uint32Array = OriginalUint32Array;
  }
}

function measureSparsePrimaryBitsetAllocation(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly guns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  };
  readonly size: number;
  readonly copiesPerBlueprint: number;
}) {
  const { baseSupportSource, guns, size, copiesPerBlueprint } = spec;
  const prefix = `fixture_r24_f3_${copiesPerBlueprint}_${size}`;
  const bpGuns = buildOneAttGunArrays(prefix, size, guns);
  const furnCount = size * copiesPerBlueprint;
  const support = {
    source: `${prefix}-support.json`,
    data: {
      sounds: guns.sounds,
      models: [...guns.models, ...bpGuns.models],
      items: [
        {
          id: `${prefix}_raw`,
          name: 'R24 F3 Raw',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...guns.attachItems,
        ...guns.gunItems,
        ...bpGuns.items,
      ],
      partBlueprints: Array.from({ length: size }, (_b, i) => ({
        id: `${prefix}_bp_${i}`,
        slots: [
          {
            id: 'slot_a',
            name: 'Slot A',
            accepts: [`${prefix}_gun_${i}`],
            initial: { item: `${prefix}_gun_${i}`, condition: [0.8, 1] as [number, number] },
            service: { timeGameMinutes: 1 },
          },
          {
            id: 'slot_b',
            name: 'Slot B',
            accepts: [`${prefix}_gun_${(i + 1) % size}`],
            initial: { item: `${prefix}_gun_${(i + 1) % size}`, condition: [0.8, 1] as [number, number] },
            service: { timeGameMinutes: 1 },
          },
        ],
      })),
      furniture: Array.from({ length: furnCount }, (_f, idx) => {
        const bpIdx = idx % size;
        return {
          id: `${prefix}_furn_${idx}`,
          name: `R24 F3 Furn ${idx}`,
          size: [1, 1, 1] as [number, number, number],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          takeApart: { parts: `${prefix}_bp_${bpIdx}` },
          ruin: { debris: [{ item: `${prefix}_gun_${(bpIdx + 2) % size}`, count: 1 }] },
        };
      }),
    },
  };
  const placers = {
    source: `${prefix}-placers.json`,
    data: {
      recipes: Array.from({ length: furnCount }, (_r, idx) => ({
        id: `${prefix}_place_${idx}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { entity: `${prefix}_furn_${idx}`, count: 1 as const },
        placementReviewOrder: 'spot-first' as const,
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };
  const heavyGunId = (guns.gunItems[0] as { readonly id: string }).id;
  const pushOver = {
    source: `${prefix}-push.json`,
    data: {
      recipes: Array.from({ length: 2200 }, (_r, i) => ({
        id: `${prefix}_push_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { item: heavyGunId, count: 1 },
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };

  const OriginalUint32Array = globalThis.Uint32Array;
  const OriginalInt32Array = globalThis.Int32Array;
  let uint32AllocCount = 0;
  let uint32AllocWords = 0;
  let maxPartitionStampLen = 0;
  globalThis.Uint32Array = new Proxy(OriginalUint32Array, {
    construct(target, args, newTarget) {
      const instance = Reflect.construct(target, args, newTarget) as Uint32Array;
      uint32AllocCount += 1;
      uint32AllocWords += instance.length;
      return instance;
    },
  });
  globalThis.Int32Array = new Proxy(OriginalInt32Array, {
    construct(target, args, newTarget) {
      const instance = Reflect.construct(target, args, newTarget) as Int32Array;
      if (instance.length > maxPartitionStampLen) {
        maxPartitionStampLen = instance.length;
      }
      return instance;
    },
  });
  try {
    return {
      built: buildRegistry([baseSupportSource, support, placers, pushOver]),
      size,
      uint32AllocCount,
      uint32AllocWords,
      maxPartitionStampLen,
    };
  } finally {
    globalThis.Uint32Array = OriginalUint32Array;
    globalThis.Int32Array = OriginalInt32Array;
  }
}

function measureHeavyDebrisSharedBlueprint(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly debrisGuns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?:
        | {
            readonly attachments?: readonly { readonly node: unknown }[] | undefined;
          }
        | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  };
  readonly size: number;
  readonly overlapWithBlueprint: boolean;
  readonly windowShardMode?: 'none' | 'subset' | 'novel' | undefined;
}) {
  const { baseSupportSource, debrisGuns, size, overlapWithBlueprint, windowShardMode = 'none' } = spec;
  const soundId = (debrisGuns.sounds[0] as { readonly id: string }).id;
  const bpGuns = buildOneAttGunArrays('fixture_r23_f2_bp', size, debrisGuns, {
    sharp: windowShardMode === 'subset',
    shortTag: 'B',
  });
  const novelShards =
    windowShardMode === 'novel'
      ? buildOneAttGunArrays('fixture_r23_f2_shard', size, debrisGuns, { sharp: true, shortTag: 'S' })
      : undefined;
  const debrisRows = [
    ...Array.from({ length: 4 }, (_d, d) => ({ item: `fixture_r23_f2_deb_gun_${d}`, count: 1 })),
    ...(overlapWithBlueprint ? [{ item: 'fixture_r23_f2_bp_gun_0', count: 1 }] : []),
  ];
  const support = {
    source: 'fixture-r23-f2-support.json',
    data: {
      sounds: debrisGuns.sounds,
      models: [...debrisGuns.models, ...bpGuns.models, ...(novelShards?.models ?? [])],
      items: [
        {
          id: 'fixture_r23_f2_raw',
          name: 'R23 F2 Raw',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...debrisGuns.attachItems,
        ...debrisGuns.gunItems,
        ...bpGuns.items,
        ...(novelShards?.items ?? []),
      ],
      partBlueprints: [
        {
          id: 'fixture_r23_f2_bp',
          slots: Array.from({ length: size }, (_s, i) => ({
            id: `slot_${i}`,
            name: `Slot ${i}`,
            accepts: [`fixture_r23_f2_bp_gun_${i}`],
            initial: { item: `fixture_r23_f2_bp_gun_${i}`, condition: [0.8, 1] as [number, number] },
            service: { timeGameMinutes: 1 },
          })),
        },
      ],
      furniture: Array.from({ length: size }, (_f, i) => ({
        id: `fixture_r23_f2_furn_${i}`,
        name: `R23 F2 Furn ${i}`,
        size: (windowShardMode === 'none' ? [1, 1, 1] : [2, 2, 1]) as [number, number, number],
        color: '#808080',
        massKg: 5,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
        takeApart: { parts: 'fixture_r23_f2_bp' },
        ruin: { debris: debrisRows },
        ...(windowShardMode === 'none'
          ? {}
          : {
              window: buildWindowSpec(
                windowShardMode === 'subset' ? `fixture_r23_f2_bp_gun_${i}` : `fixture_r23_f2_shard_gun_${i}`,
                soundId,
              ),
            }),
      })),
    },
  };
  const placers = {
    source: 'fixture-r23-f2-placers.json',
    data: {
      recipes: Array.from({ length: size }, (_r, i) => ({
        id: `fixture_r23_f2_place_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { entity: `fixture_r23_f2_furn_${i}`, count: 1 as const },
        placementReviewOrder: 'spot-first' as const,
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: 'fixture_r23_f2_raw', count: 1 }]],
      })),
    },
  };
  // Ensure size=256 also exceeds the raw budget so diagnostic triple-delta collection always runs.
  const pushOver = {
    source: 'fixture-r23-f2-push.json',
    data: {
      recipes: Array.from({ length: 3000 }, (_r, i) => ({
        id: `fixture_r23_f2_push_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { item: 'fixture_r23_f2_deb_gun_0', count: 1 },
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: 'fixture_r23_f2_raw', count: 1 }]],
      })),
    },
  };

  const originalSet = Map.prototype.set;
  let modelCompInternSets = 0;
  let bpCompMapSets = 0;
  let deltaCacheSets = 0;
  Map.prototype.set = function (key, value) {
    if (typeof value === 'object' && value !== null) {
      if (isFixtureModelCompRef(value, 'fixture_r23_f2_bp_model_')) {
        if (typeof key === 'string') {
          bpCompMapSets += 1;
        } else {
          modelCompInternSets += 1;
        }
      }
      if (typeof key === 'string' && 'extraCompSigKey' in value) {
        deltaCacheSets += 1;
      }
    }
    return originalSet.call(this, key, value);
  };
  try {
    return {
      built: buildRegistry([baseSupportSource, support, placers, pushOver]),
      size,
      modelCompInternSets,
      bpCompMapSets,
      deltaCacheSets,
    };
  } finally {
    Map.prototype.set = originalSet;
  }
}

function buildModelPartitionSkipper(
  prefix: string,
  donor: {
    readonly models: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  },
  sourceCount: number,
  pairsPerSource: number,
) {
  const modelCount = sourceCount * pairsPerSource * 2;
  const templateNode = donor.baseGunModel.gun!.attachments![0]!.node;
  const heavyModel = donor.models[0] as {
    readonly gun: {
      readonly attachmentSlots: readonly unknown[];
      readonly attachments: readonly unknown[];
    };
  };
  const hubAttMeta = {
    id: `${prefix}_hub_att`,
    kind: 'muzzle-device' as const,
    mount: 'muzzle' as const,
    mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
    properties: {},
  };
  const hubSlot = {
    id: `${prefix}_hub_slot`,
    mount: 'muzzle' as const,
    position: [0, 0, 0.3] as [number, number, number],
    direction: [0, 0, 1] as [number, number, number],
    up: [0, 1, 0] as [number, number, number],
  };
  // One attachment model carrying 1,000 nested attachments lets 1,050 tiny 1-slot models exceed MAX_RAW_MATERIAL_WORK
  // in totalCompSize (1,050 × 1,001 > 1,048,576), forcing direct triple refinement without a component partition.
  const models: unknown[] = [
    {
      ...donor.baseAttachAtomModel,
      id: `${prefix}_hub_att_model`,
      gun: {
        attachment: hubAttMeta,
        attachmentSlots: heavyModel.gun.attachmentSlots,
        attachments: heavyModel.gun.attachments,
      },
    },
    ...Array.from({ length: modelCount }, (_m, h) => ({
      ...donor.baseGunAtomModel,
      id: `${prefix}_skip_model_${h}`,
      collision: donor.baseAttachAtomModel.collision,
      gun: {
        ...donor.baseGunModel.gun!,
        attachmentSlots: [hubSlot],
        attachments: [{ ...hubAttMeta, node: templateNode, mountedAt: hubSlot.id }],
        compatibility: undefined,
        compatibilityPairs: undefined,
      },
    })),
  ];
  const items: unknown[] = [
    {
      id: `${prefix}_hub_att_item`,
      name: 'HBA',
      category: 'misc' as const,
      weight: 10,
      size: [1, 1] as [number, number],
      workInProgress: false,
      model: `${prefix}_hub_att_model`,
    },
    ...Array.from({ length: modelCount }, (_m, h) => ({
      id: `${prefix}_skip_gun_${h}`,
      name: `HG${h}`,
      category: 'weapon' as const,
      weight: 500,
      size: donor.firearmDonor.size,
      firearm: donor.firearmDonor.firearm,
      workInProgress: false,
      model: `${prefix}_skip_model_${h}`,
    })),
  ];
  const sources = Array.from({ length: sourceCount }, (_s, s) => ({
    source: `${prefix}-skip-${s}.json`,
    data: {
      items: Array.from({ length: pairsPerSource }, (_p, p) => {
        const startModel = (s * pairsPerSource + p) * 2;
        return {
          id: `${prefix}_skip_${s}_${p}`,
          name: `SK${s}_${p}`,
          category: 'misc' as const,
          weight: 2,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: [
            { item: `${prefix}_skip_gun_${startModel}`, count: 1 },
            { item: `${prefix}_skip_gun_${startModel + 1}`, count: 1 },
          ],
        };
      }),
    },
  }));
  return { models, items, sources };
}

function retagItemNames(items: readonly unknown[], tag: string): unknown[] {
  return items.map((item, i) => ({ ...(item as Record<string, unknown>), name: `${tag}${i}` }));
}

function measureDirectUnionCacheAfterOverlapExhaustion(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly heavyGuns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  };
  readonly pGuns: {
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
  };
  readonly qGuns: {
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
  };
}) {
  const { baseSupportSource, heavyGuns, pGuns, qGuns } = spec;
  const prefix = 'fixture_r26_f1';
  const soundId = (heavyGuns.sounds[0] as { readonly id: string }).id;
  const heavyGunId = (heavyGuns.gunItems[0] as { readonly id: string }).id;
  const pGun = { ...(pGuns.gunItems[0] as { readonly id: string }), name: 'PG0', groundHazard: 'sharp' as const };
  const pGunId = pGun.id;
  const qGunId = (qGuns.gunItems[0] as { readonly id: string }).id;
  const pAttIds = (pGuns.attachItems as readonly { readonly id: string }[]).map((item) => item.id);

  // Small helper guns: X (paired with P in aaa_t1's primary) and D0, D1 (shared delta D).
  const smallGuns = buildOneAttGunArrays(`${prefix}_sm`, 3, heavyGuns, { shortTag: 'S' });
  const xGunId = `${prefix}_sm_gun_0`;
  const xAttId = `${prefix}_sm_att_item_0`;
  const d0GunId = `${prefix}_sm_gun_1`;
  const d1GunId = `${prefix}_sm_gun_2`;

  // 1 × 525 2-model salvage items total 1,050 distinct 1,001-fitted models > MAX_RAW_MATERIAL_WORK (skips partition).
  const skipper = buildModelPartitionSkipper(prefix, heavyGuns, 1, 525);

  // 33 distinct 1,024-slot blueprints × 32 1,024-row debris arrays spend 1,023 × 1,024 = 1,047,552 overlap checks;
  // 32 × 32 single-component tail pairs (nnn_*) then drain the remaining <= 1,024 checks all the way to 0 so even
  // single-component shard overlap checks exhaust during refinement.
  const exhaustPool = buildOneAttGunArrays(`${prefix}_ex`, 1090, heavyGuns, { shortTag: 'E' });
  const exhaustBps = Array.from({ length: 33 }, (_b, b) => ({
    id: `${prefix}_ebp_${b}`,
    slots: Array.from({ length: 1024 }, (_s, s) => {
      const gunIdx = s >= b ? s + 1 : s;
      return {
        id: `slot_${s}`,
        name: `Slot ${s}`,
        accepts: [`${prefix}_ex_gun_${gunIdx}`],
        initial: { item: `${prefix}_ex_gun_${gunIdx}`, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      };
    }),
  }));
  const tailBps = Array.from({ length: 32 }, (_b, b) => ({
    id: `${prefix}_tbp_${b}`,
    slots: [
      {
        id: 'slot_0',
        name: 'Slot 0',
        accepts: [`${prefix}_ex_gun_${b}`],
        initial: { item: `${prefix}_ex_gun_${b}`, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      },
    ],
  }));
  const debrisArrays = Array.from({ length: 32 }, (_d, d) =>
    Array.from({ length: 1024 }, (_s, s) => ({ item: `${prefix}_ex_gun_${34 + d + s}`, count: 1 })),
  );
  const exhaustFurniture: {
    readonly id: string;
    readonly name: string;
    readonly size: [number, number, number];
    readonly color: string;
    readonly massKg: number;
    readonly breach: ReturnType<typeof fixtureBreach>;
    readonly material: string;
    readonly takeApart: { readonly parts: string };
    readonly ruin: { readonly debris: { readonly item: string; readonly count: number }[] };
  }[] = [];
  for (let b = 0; b < 33; b += 1) {
    for (let d = 0; d < 32; d += 1) {
      const idx = b * 32 + d;
      exhaustFurniture.push({
        id: `mmm_${prefix}_ex_${String(idx).padStart(4, '0')}`,
        name: `EX${idx}`,
        size: [1, 1, 1] as [number, number, number],
        color: '#808080',
        massKg: 5,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
        takeApart: { parts: `${prefix}_ebp_${b}` },
        ruin: { debris: debrisArrays[d]! },
      });
    }
  }
  const tailFurniture: typeof exhaustFurniture = [];
  for (let b = 0; b < 32; b += 1) {
    for (let d = 0; d < 32; d += 1) {
      const idx = b * 32 + d;
      tailFurniture.push({
        id: `nnn_${prefix}_tail_${String(idx).padStart(4, '0')}`,
        name: `ET${idx}`,
        size: [1, 1, 1] as [number, number, number],
        color: '#808080',
        massKg: 5,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
        takeApart: { parts: `${prefix}_tbp_${b}` },
        ruin: { debris: [{ item: `${prefix}_ex_gun_${32 + d}`, count: 1 }] },
      });
    }
  }
  const exhaustSources = Array.from({ length: 2 }, (_s, s) => {
    const slice = [...exhaustFurniture.slice(s * 528, (s + 1) * 528), ...tailFurniture.slice(s * 512, (s + 1) * 512)];
    return {
      source: `${prefix}-ex-${s}.json`,
      data: {
        furniture: slice,
        recipes: slice.map((f) => ({
          id: `${f.id}_place`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { entity: f.id, count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: `${prefix}_raw`, count: 1 }]],
        })),
      },
    };
  });

  // aaa_t1 sorts before mmm_* (overlap budget intact -> resolves redundant P shard during summarization) and refines
  // first after budget exhaustion (recomputing layers [D, P]). zzz_t2_* share D with explicit P attachments in debris.
  const t2Count = 20;
  const support = {
    source: `${prefix}-support.json`,
    data: {
      sounds: heavyGuns.sounds,
      models: [
        ...heavyGuns.models,
        ...pGuns.models,
        ...qGuns.models,
        ...smallGuns.models,
        ...exhaustPool.models,
        ...skipper.models,
      ],
      items: [
        {
          id: `${prefix}_raw`,
          name: 'R26 F1 Raw',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...retagItemNames(heavyGuns.attachItems, 'ZA'),
        ...retagItemNames(heavyGuns.gunItems, 'ZG'),
        ...retagItemNames(pGuns.attachItems, 'PA'),
        pGun,
        ...retagItemNames(qGuns.attachItems, 'QA'),
        ...retagItemNames(qGuns.gunItems, 'QG'),
        ...smallGuns.items,
        ...exhaustPool.items,
        ...skipper.items,
      ],
      partBlueprints: [
        ...exhaustBps,
        ...tailBps,
        {
          id: `${prefix}_bp_t1`,
          slots: [
            {
              id: 'slot_p',
              name: 'P',
              accepts: [pGunId],
              initial: { item: pGunId, condition: [0.8, 1] as [number, number] },
              service: { timeGameMinutes: 1 },
            },
            {
              id: 'slot_x',
              name: 'X',
              accepts: [xGunId],
              initial: { item: xGunId, condition: [0.8, 1] as [number, number] },
              service: { timeGameMinutes: 1 },
            },
          ],
        },
        {
          id: `${prefix}_bp_q`,
          slots: [
            {
              id: 'slot_q',
              name: 'Q',
              accepts: [qGunId],
              initial: { item: qGunId, condition: [0.8, 1] as [number, number] },
              service: { timeGameMinutes: 1 },
            },
          ],
        },
      ],
      furniture: [
        // Two aaa_t1 copies give bp_t1 ([P, X], compSize 501) reuse savings 501 > shard P (500) > D (42), so bp_t1
        // wins primary while D and shard P are the two extra layers.
        ...Array.from({ length: 2 }, (_t, i) => ({
          id: `aaa_${prefix}_t1_${i}`,
          name: `T1_${i}`,
          size: [2, 2, 1] as [number, number, number],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          takeApart: { parts: `${prefix}_bp_t1` },
          window: buildWindowSpec(pGunId, soundId),
          ruin: {
            debris: [
              { item: d0GunId, count: 1 },
              { item: d1GunId, count: 1 },
              { item: xAttId, count: 1 },
            ],
          },
        })),
        ...Array.from({ length: t2Count }, (_t, i) => ({
          id: `zzz_${prefix}_t2_${String(i).padStart(2, '0')}`,
          name: `T2_${i}`,
          size: [1, 1, 1] as [number, number, number],
          color: '#808080',
          massKg: 5,
          breach: fixtureBreach(),
          material: FIXTURE_MATERIAL,
          takeApart: { parts: `${prefix}_bp_q` },
          ruin: {
            debris: [
              { item: d0GunId, count: 1 },
              { item: d1GunId, count: 1 },
              ...pAttIds.map((item) => ({ item, count: 1 })),
            ],
          },
        })),
      ],
    },
  };
  // sourceA lower (~2,998,008) < poisoned (~2,998,096) < sourceB (3,002,994) < exact (~3,008,096).
  const sourceA = {
    source: `${prefix}-a.json`,
    data: {
      recipes: [
        ...Array.from({ length: 2 }, (_t, i) => ({
          id: `${prefix}_place_t1_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { entity: `aaa_${prefix}_t1_${i}`, count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: `${prefix}_raw`, count: 1 }]],
        })),
        ...Array.from({ length: t2Count }, (_t, i) => ({
          id: `${prefix}_place_t2_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { entity: `zzz_${prefix}_t2_${String(i).padStart(2, '0')}`, count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: `${prefix}_raw`, count: 1 }]],
        })),
        ...Array.from({ length: 2980 }, (_r, i) => ({
          id: `${prefix}_a_pad_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: heavyGunId, count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: `${prefix}_raw`, count: 1 }]],
        })),
      ],
    },
  };
  const sourceB = {
    source: `${prefix}-b.json`,
    data: {
      recipes: Array.from({ length: 2997 }, (_r, i) => ({
        id: `${prefix}_b_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { item: heavyGunId, count: 1 },
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };

  return {
    ab: buildRegistry([baseSupportSource, support, ...skipper.sources, ...exhaustSources, sourceA, sourceB]),
    ba: buildRegistry([baseSupportSource, support, ...skipper.sources, ...exhaustSources, sourceB, sourceA]),
  };
}

function measurePrimaryExcludedPartitionAttribution(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly heavyGuns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  };
}) {
  const { baseSupportSource, heavyGuns } = spec;
  const prefix = 'fixture_r26_f2';
  const soundId = (heavyGuns.sounds[0] as { readonly id: string }).id;
  const pGun = { ...(heavyGuns.gunItems[0] as { readonly id: string }), groundHazard: 'sharp' as const };
  const pGunId = pGun.id;
  const templateNode = heavyGuns.baseGunModel.gun!.attachments![0]!.node;
  const pGunModel = heavyGuns.models[0] as {
    readonly gun: {
      readonly attachmentSlots: readonly { readonly id: string }[];
      readonly attachments: readonly {
        readonly id: string;
        readonly kind: string;
        readonly mount: string;
        readonly mountFrame: unknown;
        readonly properties: Record<string, unknown>;
      }[];
    };
  };
  // 1,000 single-att guns each sharing a distinct attachment from P -> 1,000 partition classes inside P.
  const smallModels = pGunModel.gun.attachments.map((att, i) => ({
    ...heavyGuns.baseGunAtomModel,
    id: `${prefix}_sm_model_${i}`,
    collision: heavyGuns.baseAttachAtomModel.collision,
    gun: {
      ...heavyGuns.baseGunModel.gun!,
      attachmentSlots: [pGunModel.gun.attachmentSlots[i]!],
      attachments: [{ ...att, node: templateNode, mountedAt: pGunModel.gun.attachmentSlots[i]!.id }],
      compatibility: undefined,
      compatibilityPairs: undefined,
    },
  }));
  const smallItems = smallModels.map((_m, i) => ({
    id: `${prefix}_sm_gun_${i}`,
    name: `SG${i}`,
    category: 'weapon' as const,
    weight: 500,
    size: heavyGuns.firearmDonor.size,
    firearm: heavyGuns.firearmDonor.firearm,
    workInProgress: false,
    model: `${prefix}_sm_model_${i}`,
  }));
  const bpCount = 4;
  const debrisCount = 996;
  const partBlueprints = Array.from({ length: bpCount }, (_b, k) => ({
    id: `${prefix}_bp_${k}`,
    slots: [
      {
        id: 'slot_p',
        name: 'P',
        accepts: [pGunId],
        initial: { item: pGunId, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      },
      {
        id: 'slot_g',
        name: 'G',
        accepts: [`${prefix}_sm_gun_${k}`],
        initial: { item: `${prefix}_sm_gun_${k}`, condition: [0.8, 1] as [number, number] },
        service: { timeGameMinutes: 1 },
      },
    ],
  }));
  const furniture: {
    readonly id: string;
    readonly name: string;
    readonly size: [number, number, number];
    readonly color: string;
    readonly massKg: number;
    readonly breach: ReturnType<typeof fixtureBreach>;
    readonly material: string;
    readonly takeApart: { readonly parts: string };
    readonly window: ReturnType<typeof buildWindowSpec>;
    readonly ruin: { readonly debris: { readonly item: string; readonly count: number }[] };
  }[] = [];
  for (let k = 0; k < bpCount; k += 1) {
    for (let j = 0; j < debrisCount; j += 1) {
      const idx = k * debrisCount + j;
      furniture.push({
        id: `${prefix}_furn_${idx}`,
        name: `PF${idx}`,
        size: [2, 2, 1] as [number, number, number],
        color: '#808080',
        massKg: 5,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
        takeApart: { parts: `${prefix}_bp_${k}` },
        window: buildWindowSpec(pGunId, soundId),
        ruin: { debris: [{ item: `${prefix}_sm_gun_${bpCount + j}`, count: 1 }] },
      });
    }
  }
  const support = {
    source: `${prefix}-support.json`,
    data: {
      sounds: heavyGuns.sounds,
      models: [...heavyGuns.models, ...smallModels],
      items: [
        {
          id: `${prefix}_raw`,
          name: 'R26 F2 Raw',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...heavyGuns.attachItems,
        pGun,
        ...smallItems,
      ],
      partBlueprints,
      furniture,
    },
  };
  const sourceA = {
    source: `${prefix}-a.json`,
    data: {
      recipes: furniture.map((f, idx) => ({
        id: `${prefix}_place_${idx}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { entity: f.id, count: 1 as const },
        placementReviewOrder: 'spot-first' as const,
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };
  const sourceB = {
    source: `${prefix}-b.json`,
    data: {
      recipes: Array.from({ length: 4100 }, (_r, i) => ({
        id: `${prefix}_b_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { item: pGunId, count: 1 },
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };
  return {
    ab: buildRegistry([baseSupportSource, support, sourceA, sourceB]),
    ba: buildRegistry([baseSupportSource, support, sourceB, sourceA]),
  };
}

function measureSecondLayerExcludedPartitionAttribution(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly heavyGuns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  };
}) {
  const { baseSupportSource, heavyGuns } = spec;
  const prefix = 'fixture_r27_f1';
  const soundId = (heavyGuns.sounds[0] as { readonly id: string }).id;
  const pGunId = (heavyGuns.gunItems[0] as { readonly id: string }).id;
  const templateNode = heavyGuns.baseGunModel.gun!.attachments![0]!.node;
  const pGunModel = heavyGuns.models[0] as {
    readonly gun: {
      readonly attachmentSlots: readonly { readonly id: string }[];
      readonly attachments: readonly {
        readonly id: string;
        readonly kind: string;
        readonly mount: string;
        readonly mountFrame: unknown;
        readonly properties: Record<string, unknown>;
      }[];
    };
  };
  // Distinct model H carrying the same 1,000 attachments as P so H is absent from primary P yet duplicated across
  // both extra layers ([H, A_i] and [H, B_j]).
  const hModelId = `${prefix}_h_model`;
  const hModel = { ...(heavyGuns.models[0] as Record<string, unknown>), id: hModelId };
  const hGunId = `${prefix}_h_gun`;
  const hGun = {
    ...(heavyGuns.gunItems[0] as Record<string, unknown>),
    id: hGunId,
    name: 'HG0',
    model: hModelId,
  };
  const shardCount = 998;
  const debrisCount = 2;
  const smallModels = pGunModel.gun.attachments.map((att, i) => ({
    ...heavyGuns.baseGunAtomModel,
    id: `${prefix}_sm_model_${i}`,
    collision: heavyGuns.baseAttachAtomModel.collision,
    gun: {
      ...heavyGuns.baseGunModel.gun!,
      attachmentSlots: [pGunModel.gun.attachmentSlots[i]!],
      attachments: [{ ...att, node: templateNode, mountedAt: pGunModel.gun.attachmentSlots[i]!.id }],
      compatibility: undefined,
      compatibilityPairs: undefined,
    },
  }));
  const smallItems = smallModels.map((_m, i) => ({
    id: `${prefix}_sm_gun_${i}`,
    name: `SM${i}`,
    category: 'weapon' as const,
    weight: 500,
    size: heavyGuns.firearmDonor.size,
    firearm: heavyGuns.firearmDonor.firearm,
    workInProgress: false,
    model: `${prefix}_sm_model_${i}`,
    ...(i < shardCount ? { consumable: { capacity: 10 } } : {}),
  }));
  const shardItems = Array.from({ length: shardCount }, (_s, i) => ({
    id: `${prefix}_shard_${i}`,
    name: `SH${i}`,
    category: 'weapon' as const,
    weight: 1000,
    size: heavyGuns.firearmDonor.size,
    firearm: heavyGuns.firearmDonor.firearm,
    workInProgress: false,
    groundHazard: 'sharp' as const,
    model: hModelId,
    consumableSlot: {
      accepts: [`${prefix}_sm_gun_${i}`],
      comesWith: `${prefix}_sm_gun_${i}`,
      swapSimSeconds: 5,
      drainPerGameHour: 1,
    },
  }));
  const furniture: {
    readonly id: string;
    readonly name: string;
    readonly size: [number, number, number];
    readonly color: string;
    readonly massKg: number;
    readonly breach: ReturnType<typeof fixtureBreach>;
    readonly material: string;
    readonly takeApart: { readonly parts: string };
    readonly window: ReturnType<typeof buildWindowSpec>;
    readonly ruin: { readonly debris: { readonly item: string; readonly count: number }[] };
  }[] = [];
  for (let i = 0; i < shardCount; i += 1) {
    for (let j = 0; j < debrisCount; j += 1) {
      const idx = i * debrisCount + j;
      furniture.push({
        id: `${prefix}_furn_${idx}`,
        name: `PF${idx}`,
        size: [2, 2, 1] as [number, number, number],
        color: '#808080',
        massKg: 5,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
        takeApart: { parts: `${prefix}_bp_p` },
        window: buildWindowSpec(`${prefix}_shard_${i}`, soundId),
        ruin: {
          debris: [
            { item: hGunId, count: 1 },
            { item: `${prefix}_sm_gun_${shardCount + j}`, count: 1 },
          ],
        },
      });
    }
  }
  const support = {
    source: `${prefix}-support.json`,
    data: {
      sounds: heavyGuns.sounds,
      models: [...heavyGuns.models, hModel, ...smallModels],
      items: [
        {
          id: `${prefix}_raw`,
          name: 'R27 F1 Raw',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...heavyGuns.attachItems,
        ...heavyGuns.gunItems,
        hGun,
        ...smallItems,
        ...shardItems,
      ],
      partBlueprints: [
        {
          id: `${prefix}_bp_p`,
          slots: [
            {
              id: 'slot_p',
              name: 'P',
              accepts: [pGunId],
              initial: { item: pGunId, condition: [0.8, 1] as [number, number] },
              service: { timeGameMinutes: 1 },
            },
          ],
        },
      ],
      furniture,
    },
  };
  const sourceA = {
    source: `${prefix}-a.json`,
    data: {
      recipes: furniture.map((f, idx) => ({
        id: `${prefix}_place_${idx}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { entity: f.id, count: 1 as const },
        placementReviewOrder: 'spot-first' as const,
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };
  const sourceB = {
    source: `${prefix}-b.json`,
    data: {
      recipes: Array.from({ length: 2100 }, (_r, i) => ({
        id: `${prefix}_b_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { item: pGunId, count: 1 },
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };
  return {
    ab: buildRegistry([baseSupportSource, support, sourceA, sourceB]),
    ba: buildRegistry([baseSupportSource, support, sourceB, sourceA]),
  };
}

function measureConditionalPrimaryBasePartitionAttribution(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly heavyGuns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  };
  readonly prefix?: string | undefined;
  readonly budgetDrainSmallGroupCount?: number | undefined;
  readonly debrisItemCount?: number | undefined;
  readonly competitorRecipeCount?: number | undefined;
}) {
  const {
    baseSupportSource,
    heavyGuns,
    prefix = 'fixture_r28_f1',
    budgetDrainSmallGroupCount = 0,
    debrisItemCount = 0,
    competitorRecipeCount = 2800,
  } = spec;
  const soundId = (heavyGuns.sounds[0] as { readonly id: string }).id;
  const pGunId = (heavyGuns.gunItems[0] as { readonly id: string }).id;
  const attIds = (heavyGuns.attachItems as readonly { readonly id: string }[]).map((item) => item.id);
  const templateNode = heavyGuns.baseGunModel.gun!.attachments![0]!.node;
  const pGunModel = heavyGuns.models[0] as {
    readonly gun: {
      readonly attachmentSlots: readonly { readonly id: string }[];
      readonly attachments: readonly {
        readonly id: string;
        readonly kind: string;
        readonly mount: string;
        readonly mountFrame: unknown;
        readonly properties: Record<string, unknown>;
      }[];
    };
  };
  // Distinct model H carrying the exact same 1,000 attachments as P so stamping H over active P adds 0 classes.
  const hModelId = `${prefix}_h_model`;
  const hModel = { ...(heavyGuns.models[0] as Record<string, unknown>), id: hModelId };
  const hGunId = `${prefix}_h_gun`;
  const hGun = {
    ...(heavyGuns.gunItems[0] as Record<string, unknown>),
    id: hGunId,
    name: 'HG0',
    groundHazard: 'sharp' as const,
    model: hModelId,
  };
  // 1,000 single-attachment models yielded by a salvage item split P/H's attachments into 1,000 separate classes.
  const smallModels = pGunModel.gun.attachments.map((att, i) => ({
    ...heavyGuns.baseGunAtomModel,
    id: `${prefix}_sm_model_${i}`,
    collision: heavyGuns.baseAttachAtomModel.collision,
    gun: {
      ...heavyGuns.baseGunModel.gun!,
      attachmentSlots: [pGunModel.gun.attachmentSlots[i]!],
      attachments: [{ ...att, node: templateNode, mountedAt: pGunModel.gun.attachmentSlots[i]!.id }],
      compatibility: undefined,
      compatibilityPairs: undefined,
    },
  }));
  const smallItems = smallModels.map((_m, i) => ({
    id: `${prefix}_sm_gun_${i}`,
    name: `SM${i}`,
    category: 'weapon' as const,
    weight: 500,
    size: heavyGuns.firearmDonor.size,
    firearm: heavyGuns.firearmDonor.firearm,
    workInProgress: false,
    model: `${prefix}_sm_model_${i}`,
  }));
  const splitterSalvage = {
    id: `${prefix}_splitter`,
    name: 'SP0',
    category: 'misc' as const,
    weight: 2,
    size: [1, 1] as [number, number],
    workInProgress: false,
    salvageTimeGameMinutes: 1,
    salvage: smallItems.map((item) => ({ item: item.id, count: 1 })),
  };
  // Optional distinct single-attachment shard models outside P (each drains 1,002 partition work on bp_heavy),
  // plus one extra placement with `debrisItemCount` ordinary debris items whose overlap+delta scan cannot both fit.
  const extraShardCount = budgetDrainSmallGroupCount + (debrisItemCount > 0 ? 1 : 0);
  const extraShardGuns =
    extraShardCount > 0
      ? buildOneAttGunArrays(`${prefix}_ex`, extraShardCount, heavyGuns, { sharp: true, shortTag: 'EX' })
      : { models: [], items: [] };
  const extraShardItems = extraShardGuns.items;
  const debrisItems = Array.from({ length: debrisItemCount }, (_d, i) => ({
    id: `${prefix}_deb_${i}`,
    name: `DB${i}`,
    category: 'material' as const,
    weight: 1,
    size: [1, 1] as [number, number],
    workInProgress: false,
  }));
  // bp_rep has P alone (placed once, sorts first -> repPrimary); bp_heavy has P + all 1,000 explicit attachment items
  // (same component signature as bp_rep, placed 2,699 times -> 2,699,000 skipped base checks if charged upfront).
  const partBlueprints = [
    {
      id: `${prefix}_bp_rep`,
      slots: [
        {
          id: 'slot_p',
          name: 'P',
          accepts: [pGunId],
          initial: { item: pGunId, condition: [0.8, 1] as [number, number] },
          service: { timeGameMinutes: 1 },
        },
      ],
    },
    {
      id: `${prefix}_bp_heavy`,
      slots: [
        {
          id: 'slot_p',
          name: 'P',
          accepts: [pGunId],
          initial: { item: pGunId, condition: [0.8, 1] as [number, number] },
          service: { timeGameMinutes: 1 },
        },
        ...attIds.map((attId, i) => ({
          id: `slot_att_${i}`,
          name: `A${i}`,
          accepts: [attId],
          initial: { item: attId, condition: [0.8, 1] as [number, number] },
          service: { timeGameMinutes: 1 },
        })),
      ],
    },
  ];
  const heavyCount = 2699;
  const furniture = [
    {
      id: `aaa_${prefix}_rep`,
      name: 'RP0',
      size: [2, 2, 1] as [number, number, number],
      color: '#808080',
      massKg: 5,
      breach: fixtureBreach(),
      material: FIXTURE_MATERIAL,
      takeApart: { parts: `${prefix}_bp_rep` },
      window: buildWindowSpec(hGunId, soundId),
    },
    ...Array.from({ length: heavyCount }, (_f, i) => ({
      id: `bbb_${prefix}_heavy_${String(i).padStart(4, '0')}`,
      name: `HV${i}`,
      size: [2, 2, 1] as [number, number, number],
      color: '#808080',
      massKg: 5,
      breach: fixtureBreach(),
      material: FIXTURE_MATERIAL,
      takeApart: { parts: `${prefix}_bp_heavy` },
      window: buildWindowSpec(hGunId, soundId),
    })),
    ...Array.from({ length: budgetDrainSmallGroupCount }, (_f, i) => ({
      id: `ccc_${prefix}_drain_${String(i).padStart(4, '0')}`,
      name: `DR${i}`,
      size: [2, 2, 1] as [number, number, number],
      color: '#808080',
      massKg: 5,
      breach: fixtureBreach(),
      material: FIXTURE_MATERIAL,
      takeApart: { parts: `${prefix}_bp_heavy` },
      window: buildWindowSpec(`${prefix}_ex_gun_${i}`, soundId),
    })),
    ...(debrisItemCount > 0
      ? [
          {
            id: `ddd_${prefix}_debris`,
            name: 'DBH0',
            size: [2, 2, 1] as [number, number, number],
            color: '#808080',
            massKg: 5,
            breach: fixtureBreach(),
            material: FIXTURE_MATERIAL,
            takeApart: { parts: `${prefix}_bp_heavy` },
            window: buildWindowSpec(`${prefix}_ex_gun_${budgetDrainSmallGroupCount}`, soundId),
            ruin: { debris: debrisItems.map((item) => ({ item: item.id, count: 1 })) },
          },
        ]
      : []),
  ];
  const support = {
    source: `${prefix}-support.json`,
    data: {
      sounds: heavyGuns.sounds,
      models: [...heavyGuns.models, hModel, ...smallModels, ...extraShardGuns.models],
      items: [
        {
          id: `${prefix}_raw`,
          name: `${prefix} Raw`,
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...heavyGuns.attachItems,
        ...heavyGuns.gunItems,
        hGun,
        ...smallItems,
        splitterSalvage,
        ...extraShardItems,
        ...debrisItems,
      ],
      partBlueprints,
      furniture,
    },
  };
  const sourceA = {
    source: `${prefix}-a.json`,
    data: {
      recipes: furniture.map((f, idx) => ({
        id: `${prefix}_place_${idx}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { entity: f.id, count: 1 as const },
        placementReviewOrder: 'spot-first' as const,
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };
  const sourceB = {
    source: `${prefix}-b.json`,
    data: {
      recipes: Array.from({ length: competitorRecipeCount }, (_r, i) => ({
        id: `${prefix}_b_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { item: pGunId, count: 1 },
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };
  return {
    ab: buildRegistry([baseSupportSource, support, sourceA, sourceB]),
    ba: buildRegistry([baseSupportSource, support, sourceB, sourceA]),
  };
}

function measureDeterministicPrewarmOrder(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly guns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  };
}) {
  const { baseSupportSource, guns } = spec;
  const prefix = 'fixture_r26_f3';
  const modelCount = 67;
  const templateNode = guns.baseGunModel.gun!.attachments![0]!.node;
  const batteries = Array.from({ length: modelCount }, (_b, i) => ({
    id: `${prefix}_bat_${String(i).padStart(2, '0')}`,
    name: `BT${i}`,
    category: 'material' as const,
    weight: 1,
    size: [1, 1] as [number, number],
    workInProgress: false,
    consumable: { capacity: 10 },
  }));
  const holderSlots = batteries.map((_b, i) => ({
    id: `${prefix}_hslot_${i}`,
    mount: 'muzzle' as const,
    position: [0, 0, 0.3] as [number, number, number],
    direction: [0, 0, 1] as [number, number, number],
    up: [0, 1, 0] as [number, number, number],
  }));
  const holderMetas = batteries.map((_b, i) => ({
    id: `${prefix}_hatt_${i}`,
    kind: 'muzzle-device' as const,
    mount: 'muzzle' as const,
    mountFrame: { normal: [0, 0, 1] as [number, number, number], up: [0, 1, 0] as [number, number, number] },
    properties: {},
  }));
  const holderModels = [
    ...holderMetas.map((meta, i) => ({
      ...guns.baseAttachAtomModel,
      id: `${prefix}_hatt_model_${i}`,
      gun: { attachment: meta },
    })),
    {
      ...guns.baseGunAtomModel,
      id: `${prefix}_holder_model`,
      collision: guns.baseAttachAtomModel.collision,
      gun: {
        ...guns.baseGunModel.gun!,
        attachmentSlots: holderSlots,
        attachments: holderSlots.map((slot, i) => ({
          ...holderMetas[i]!,
          node: templateNode,
          mountedAt: slot.id,
        })),
        compatibility: undefined,
        compatibilityPairs: undefined,
      },
    },
  ];
  const holderItems = holderMetas.map((_m, i) => ({
    id: `${prefix}_hatt_item_${i}`,
    name: `HA${i}`,
    category: 'misc' as const,
    weight: 5,
    size: [1, 1] as [number, number],
    workInProgress: false,
    model: `${prefix}_hatt_model_${i}`,
    consumableSlot: {
      accepts: [batteries[i]!.id],
      comesWith: batteries[i]!.id,
      swapSimSeconds: 5,
      drainPerGameHour: 1,
    },
  }));
  const variants = Array.from({ length: modelCount }, (_v, i) => ({
    id: `${prefix}_var_${String(i).padStart(2, '0')}`,
    name: `VR${i}`,
    category: 'weapon' as const,
    weight: 1000,
    size: guns.firearmDonor.size,
    firearm: guns.firearmDonor.firearm,
    workInProgress: false,
    model: `${prefix}_model_${i}`,
    consumableSlot: {
      accepts: [batteries[i]!.id],
      comesWith: batteries[i]!.id,
      swapSimSeconds: 5,
      drainPerGameHour: 1,
    },
  }));
  const support = {
    source: `${prefix}-support.json`,
    data: {
      sounds: guns.sounds,
      models: [...guns.models, ...holderModels],
      items: [
        {
          id: `${prefix}_raw`,
          name: 'R26 F3 Raw',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...guns.attachItems,
        ...batteries,
        ...holderItems,
        ...variants,
      ],
    },
  };
  const makeHalf = (label: string, start: number, end: number) => ({
    source: `${prefix}-${label}.json`,
    data: {
      items: Array.from({ length: end - start }, (_x, offset) => {
        const i = start + offset;
        return {
          id: `${prefix}_salv_${String(i).padStart(2, '0')}`,
          name: `SV${i}`,
          category: 'misc' as const,
          weight: 2,
          size: [1, 1] as [number, number],
          workInProgress: false,
          salvageTimeGameMinutes: 1,
          salvage: [{ item: `${prefix}_var_${String(i).padStart(2, '0')}`, count: 1 }],
        };
      }),
    },
  });
  const srcA = makeHalf('a', 0, 34);
  const srcB = makeHalf('b', 34, modelCount);
  const pushOver = {
    source: `${prefix}-push.json`,
    data: {
      recipes: Array.from({ length: 300 }, (_r, i) => ({
        id: `${prefix}_push_${i}`,
        category: 'materials',
        tags: [],
        searchTerms: [],
        result: { item: `${prefix}_var_00`, count: 1 },
        timeGameMinutes: 1,
        skills: { crafting: 0 },
        qualities: {},
        components: [[{ item: `${prefix}_raw`, count: 1 }]],
      })),
    },
  };

  const runOrdered = (sources: Parameters<typeof buildRegistry>[0]) => {
    const originalSet = Map.prototype.set;
    const ordersByMap = new Map<Map<unknown, unknown>, { readonly seen: Set<string>; readonly order: string[] }>();
    Map.prototype.set = function (key, value) {
      // Match only modelFitted maps (value is a 1,000-entry descendant map), excluding pairDistinctCount (size 1).
      if (
        typeof key === 'object' &&
        key !== null &&
        'id' in key &&
        typeof (key as { readonly id?: unknown }).id === 'string' &&
        (key as { readonly id: string }).id.startsWith(`${prefix}_model_`) &&
        value instanceof Map &&
        value.size >= 1000
      ) {
        let entry = ordersByMap.get(this);
        if (!entry) {
          entry = { seen: new Set(), order: [] };
          ordersByMap.set(this, entry);
        }
        const { id } = key as { readonly id: string };
        if (!entry.seen.has(id)) {
          entry.seen.add(id);
          entry.order.push(id);
        }
      }
      return originalSet.call(this, key, value);
    };
    try {
      const built = buildRegistry(sources);
      const modelFittedMaps = [...ordersByMap.values()]
        .filter(({ order }) => order.length >= 67)
        .map(({ order }) => order);
      return { built, modelFittedMaps };
    } finally {
      Map.prototype.set = originalSet;
    }
  };

  const ab = runOrdered([baseSupportSource, support, srcA, srcB, pushOver]);
  const ba = runOrdered([baseSupportSource, support, srcB, srcA, pushOver]);
  return { ab: ab.built, ba: ba.built, modelFittedMapsAB: ab.modelFittedMaps, modelFittedMapsBA: ba.modelFittedMaps };
}

function measureTwoLayerSharedComponentDirectRefinement(spec: {
  readonly baseSupportSource: Parameters<typeof buildRegistry>[0][number];
  readonly heavyGuns: {
    readonly sounds: readonly unknown[];
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
    readonly baseAttachAtomModel: { readonly collision?: unknown };
    readonly baseGunAtomModel: object;
    readonly baseGunModel: {
      readonly gun?: { readonly attachments?: readonly { readonly node: unknown }[] | undefined } | undefined;
    };
    readonly firearmDonor: { readonly size: readonly [number, number]; readonly firearm?: unknown };
  };
  readonly primaryGuns: {
    readonly models: readonly unknown[];
    readonly attachItems: readonly unknown[];
    readonly gunItems: readonly unknown[];
  };
  readonly tripleCount: number;
}) {
  const { baseSupportSource, heavyGuns, primaryGuns, tripleCount } = spec;
  const prefix = `fixture_r26_f4_k${tripleCount}`;
  const soundId = (heavyGuns.sounds[0] as { readonly id: string }).id;
  const hGunId = (heavyGuns.gunItems[0] as { readonly id: string }).id;
  const hModelId = (heavyGuns.gunItems[0] as { readonly model: string }).model;
  const hAtt0Id = (heavyGuns.attachItems[0] as { readonly id: string }).id;
  const qGunIds = (primaryGuns.gunItems as readonly { readonly id: string }[]).map((g) => g.id);

  // Each triple gets distinct A_i (debris) and B_i (shard) while sharing bp_q, so bp_q wins primary by reuse savings
  // and both extra layers ([H, A_i] and [H, B_i]) share H outside the primary.
  const smallGuns = buildOneAttGunArrays(`${prefix}_sm`, tripleCount * 2, heavyGuns, { shortTag: 'D' });
  const shardItems = Array.from({ length: tripleCount }, (_s, i) => ({
    id: `${prefix}_shard_${i}`,
    name: `SH${i}`,
    category: 'weapon' as const,
    weight: 1000,
    size: heavyGuns.firearmDonor.size,
    firearm: heavyGuns.firearmDonor.firearm,
    workInProgress: false,
    groundHazard: 'sharp' as const,
    model: hModelId,
    consumableSlot: {
      accepts: [`${prefix}_sm_gun_${i * 2 + 1}`],
      comesWith: `${prefix}_sm_gun_${i * 2 + 1}`,
      swapSimSeconds: 5,
      drainPerGameHour: 1,
    },
  }));

  const skipper = buildModelPartitionSkipper(prefix, heavyGuns, 5, 105);
  const support = {
    source: `${prefix}-support.json`,
    data: {
      sounds: heavyGuns.sounds,
      models: [...heavyGuns.models, ...primaryGuns.models, ...smallGuns.models, ...skipper.models],
      items: [
        {
          id: `${prefix}_raw`,
          name: 'R26 F4 Raw',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        {
          id: `${prefix}_token`,
          name: 'R26 F4 Token',
          category: 'material' as const,
          weight: 1,
          size: [1, 1] as [number, number],
          workInProgress: false,
        },
        ...retagItemNames(heavyGuns.attachItems, 'FA'),
        ...retagItemNames(heavyGuns.gunItems, 'FG'),
        ...retagItemNames(primaryGuns.attachItems, 'QA'),
        ...retagItemNames(primaryGuns.gunItems, 'QG'),
        ...smallGuns.items.map((item) => ({ ...item, consumable: { capacity: 10 } })),
        ...shardItems,
        ...skipper.items,
      ],
      partBlueprints: [
        {
          id: `${prefix}_bp_q`,
          slots: qGunIds.map((id, s) => ({
            id: `slot_${s}`,
            name: `Q${s}`,
            accepts: [id],
            initial: { item: id, condition: [0.8, 1] as [number, number] },
            service: { timeGameMinutes: 1 },
          })),
        },
      ],
      furniture: Array.from({ length: tripleCount }, (_f, idx) => ({
        id: `${prefix}_furn_${idx}`,
        name: `F4_${idx}`,
        size: [2, 2, 1] as [number, number, number],
        color: '#808080',
        massKg: 5,
        breach: fixtureBreach(),
        material: FIXTURE_MATERIAL,
        takeApart: { parts: `${prefix}_bp_q` },
        window: buildWindowSpec(`${prefix}_shard_${idx}`, soundId),
        ruin: {
          debris: [
            { item: hGunId, count: 1 },
            { item: `${prefix}_sm_gun_${idx * 2}`, count: 1 },
            { item: hAtt0Id, count: 1 },
          ],
        },
      })),
    },
  };
  const aPadCount = 260 - tripleCount * 2;
  const sourceA = {
    source: `${prefix}-a.json`,
    data: {
      recipes: [
        ...Array.from({ length: tripleCount }, (_f, idx) => ({
          id: `${prefix}_place_${idx}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { entity: `${prefix}_furn_${idx}`, count: 1 as const },
          placementReviewOrder: 'spot-first' as const,
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: `${prefix}_raw`, count: 1 }]],
        })),
        ...Array.from({ length: aPadCount }, (_r, i) => ({
          id: `${prefix}_a_pad_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: qGunIds[0]!, count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: `${prefix}_raw`, count: 1 }]],
        })),
      ],
    },
  };
  const sourceB = {
    source: `${prefix}-b.json`,
    data: {
      recipes: [
        ...Array.from({ length: 259 }, (_r, i) => ({
          id: `${prefix}_b_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: qGunIds[0]!, count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: `${prefix}_raw`, count: 1 }]],
        })),
        ...Array.from({ length: 250 }, (_r, i) => ({
          id: `${prefix}_b_tok_${i}`,
          category: 'materials',
          tags: [],
          searchTerms: [],
          result: { item: `${prefix}_token`, count: 1 },
          timeGameMinutes: 1,
          skills: { crafting: 0 },
          qualities: {},
          components: [[{ item: `${prefix}_raw`, count: 1 }]],
        })),
      ],
    },
  };

  const originalMapKeys = Map.prototype.keys;
  let hMapKeysCalls = 0;
  Map.prototype.keys = function () {
    // H's component map has exactly 1,000 attachments (excluding skipper models which add hub_att_item -> size 1,001).
    if (this.size === 1000 && this.has(hAtt0Id)) {
      hMapKeysCalls += 1;
    }
    return originalMapKeys.call(this);
  };
  try {
    return {
      prefix,
      tripleCount,
      built: buildRegistry([baseSupportSource, support, ...skipper.sources, sourceA, sourceB]),
      hMapKeysCalls,
    };
  } finally {
    Map.prototype.keys = originalMapKeys;
  }
}

function isFiveGunChunkKey(key: unknown): boolean {
  return (
    typeof key === 'object' &&
    key !== null &&
    'chunkId' in key &&
    'lowerEntries' in key &&
    'components' in key &&
    Array.isArray((key as { readonly components?: unknown }).components) &&
    (key as { readonly components: readonly unknown[] }).components.length === 5
  );
}

function isDagNodeList(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    typeof value[0] === 'object' &&
    value[0] !== null &&
    'nodeIdx' in value[0]
  );
}

function measureRubbleUncertaintyBuild(sources: Parameters<typeof buildRegistry>[0]) {
  const originalSet = Map.prototype.set;
  const rubbleConsumerMaps = new Set<Map<unknown, unknown>>();
  let rubbleConsumerWrites = 0;
  let dagChunkNodeSets = 0;
  Map.prototype.set = function (key, value) {
    if (isFiveGunChunkKey(key)) {
      if (value instanceof Map) {
        rubbleConsumerMaps.add(value);
      } else if (isDagNodeList(value)) {
        dagChunkNodeSets += 1;
      }
    }
    if (rubbleConsumerMaps.has(this)) {
      rubbleConsumerWrites += 1;
    }
    return originalSet.call(this, key, value);
  };
  try {
    return {
      built: buildRegistry(sources),
      rubbleConsumerMapCount: rubbleConsumerMaps.size,
      rubbleConsumerWrites,
      dagChunkNodeSets,
    };
  } finally {
    Map.prototype.set = originalSet;
  }
}
