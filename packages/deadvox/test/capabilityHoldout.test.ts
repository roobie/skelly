import type { FurnitureDef, ItemDef, RecipeDef, Registry } from '@skelly/engine/content';
import { claimed } from '@skelly/engine/internal/core/capabilities.ts';
import { housingContentIssues } from '@skelly/engine/internal/core/housing.ts';
import { placedTypeIssue } from '@skelly/engine/internal/core/loot.ts';
import { magazineSpec } from '@skelly/engine/internal/core/magazine.ts';
import type { GuaranteePolicy } from '@skelly/engine/internal/core/reachability/contract.ts';
import {
  checkHoldoutStructuralFloor,
  checkHoldoutZeroBook,
} from '@skelly/engine/internal/core/reachability/holdout.ts';
import { checkStartReachability } from '@skelly/engine/internal/core/reachability/index.ts';
import { RegistryReadMemo } from '@skelly/engine/internal/core/registryReads.ts';
import type { ComposedSiteDef } from '@skelly/engine/internal/core/schema/scenarios.ts';
import type { StartDef } from '@skelly/engine/internal/core/schema/starts.ts';
import { compileAssembly, placedPieces, type Turn } from '@skelly/engine/internal/core/templates.ts';
import { gameMinutes } from '@skelly/engine/internal/core/time.ts';
import { describe, expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';

const addItem = (reg: Registry, id: string, extra: Partial<ItemDef> = {}): void => {
  reg.items.set(id, {
    id,
    workInProgress: false,
    name: id,
    category: 'material',
    weight: 1,
    size: [1, 1],
    ...extra,
  });
};

const addFurniture = (reg: Registry, id: string, extra: Partial<FurnitureDef> = {}): void => {
  const sample = structuredClone(reg.furniture.values().next().value!);
  reg.furniture.set(id, {
    ...sample,
    id,
    name: id,
    size: [1, 1, 1],
    workstation: undefined,
    power: undefined,
    charger: undefined,
    takeApart: undefined,
    door: undefined,
    window: undefined,
    rest: undefined,
    climbable: undefined,
    ...extra,
  });
};

const addRecipe = (reg: Registry, id: string, extra: Partial<RecipeDef> = {}): void => {
  reg.recipes.set(id, {
    id,
    category: 'fixture',
    tags: [],
    searchTerms: [],
    result: { item: 'fx_out', count: 1 },
    timeGameMinutes: gameMinutes(1),
    skills: {},
    qualities: {},
    components: [],
    ...extra,
  });
};

const addTemplate = (
  reg: Registry,
  id: string,
  pieces: readonly {
    readonly furniture: string;
    readonly pos: [number, number, number];
    readonly fixed?: boolean;
    readonly items?: readonly { readonly item: string; readonly count: number; readonly condition?: number }[];
    readonly lootTable?: string;
  }[],
): void => {
  const maxX = Math.max(2, ...pieces.map((p) => p.pos[0] + 1));
  const maxY = Math.max(1, ...pieces.map((p) => p.pos[1] + 1));
  const maxZ = Math.max(2, ...pieces.map((p) => p.pos[2] + 1));
  const palette: Record<
    string,
    | string
    | {
        furniture: string;
        fixed?: true;
        items?: { item: string; count: number; condition?: number; placement: 'surface' }[];
        lootTable?: string;
      }
  > = { '.': 'air' };
  const grid: string[][][] = Array.from({ length: maxY }, () =>
    Array.from({ length: maxZ }, () => Array.from({ length: maxX }, () => '.')),
  );
  pieces.forEach((p, idx) => {
    const ch = String.fromCharCode(97 + idx);
    palette[ch] = {
      furniture: p.furniture,
      ...(p.fixed ? { fixed: true } : {}),
      ...(p.items
        ? {
            items: p.items.map((i) => ({
              item: i.item,
              count: i.count,
              ...(i.condition === undefined ? {} : { condition: i.condition }),
              placement: 'surface' as const,
            })),
          }
        : {}),
      ...(p.lootTable ? { lootTable: p.lootTable } : {}),
    };
    grid[p.pos[1]]![p.pos[2]]![p.pos[0]] = ch;
  });
  reg.templates.set(id, {
    id,
    lootContext: { tier: 'Tier1', usage: ['Residential'] },
    size: [maxX, maxY, maxZ],
    palette,
    layers: grid.map((layer) => layer.map((row) => row.join(''))),
  });
};

const makeComposedScenario = (reg: Registry, id: string, asks: ComposedSiteDef['asks']): ComposedSiteDef => {
  const sample = [...reg.scenarios.values()].find((s): s is ComposedSiteDef => s.kind === 'composedSite')!;
  return {
    ...structuredClone(sample),
    id,
    bounds: { x0: 0, x1: 32, z0: 0, z1: 32 },
    ground: 1,
    lootContext: { tier: 'Tier1', usage: ['Residential'] },
    woodlands: [],
    links: [],
    population: { authoredMarkers: false, roaming: [] },
    eventRules: [],
    start: { ask: asks[0]!.id, stand: 'door' },
    asks,
  };
};

const makeStart = (id: string, site: string, extra: Partial<StartDef> = {}): StartDef => ({
  id,
  site,
  recipes: [],
  skills: {},
  kit: [],
  wounds: [],
  abilities: [],
  pools: [],
  reentry: {
    id: `${id}_reentry`,
    kit: [],
    wounds: [],
    skills: {},
    recipes: [],
    abilities: [],
    pools: [],
    blockedSpawnRadiusMetres: 4,
    spawnAttemptsPerFrame: 8,
  },
  ...extra,
});

const FLOOR_POLICY: GuaranteePolicy = {
  floor: [
    { id: 'floor-saw', kind: 'usableItem', item: 'fx_saw', quality: 'fxSawing', level: 1 },
    { id: 'floor-hammer', kind: 'quality', quality: 'fxHammering', level: 1 },
    { id: 'floor-plank', kind: 'plankYield', yieldItem: 'fx_plank' },
    {
      id: 'floor-bench',
      kind: 'craftedWithRetained',
      stationId: 'fx_bench_ws',
      requiredStationQuality: 'fxClamping',
      retainedItem: 'fx_saw',
    },
  ],
  mandatoryMilestones: [],
  stages: [0],
};

const setupFloorBase = (reg: Registry): void => {
  reg.recipes.clear();
  addItem(reg, 'fx_saw', { tool: { qualities: { fxSawing: 1 } } });
  addItem(reg, 'fx_hammer', { tool: { qualities: { fxHammering: 1 } } });
  addItem(reg, 'fx_plank');
  addItem(reg, 'fx_scrap');
  addItem(reg, 'fx_out');

  addFurniture(reg, 'fx_shelf', {
    takeApart: {
      yield: {
        timeGameMinutes: gameMinutes(1),
        skill: 'crafting',
        qualities: { fxSawing: 1 },
        yields: [{ item: 'fx_plank', count: 4, fractions: [1], rounding: 'floor' }],
      },
    },
  });
  addFurniture(reg, 'fx_bench', {
    workstation: { id: 'fx_bench_ws', qualities: { fxClamping: 1 }, workFactorBonus: 0 },
  });
  addRecipe(reg, 'fx_build_bench', {
    result: { entity: 'fx_bench', count: 1 },
    qualities: { fxSawing: 1, fxHammering: 1 },
    components: [[{ item: 'fx_plank', count: 2 }]],
  });
};

describe('holdout structural floor invariants (Contract C)', () => {
  it('rejects protected shelter furniture as the only plank source and passes once non-essential furniture exists', () => {
    const build = (includeNonEssential: boolean) => {
      const reg = baseRegistry();
      setupFloorBase(reg);
      const sampleRest = [...reg.furniture.values()].find((f) => f.rest?.sleep !== undefined)?.rest;
      addFurniture(reg, 'fx_shelter_bed', {
        rest: sampleRest ?? { quality: 0.5, sleep: true },
        takeApart: {
          yield: {
            timeGameMinutes: gameMinutes(1),
            skill: 'crafting',
            qualities: { fxSawing: 1 },
            yields: [{ item: 'fx_plank', count: 4, fractions: [1], rounding: 'floor' }],
          },
        },
      });
      const pieces: Parameters<typeof addTemplate>[2][number][] = [
        {
          furniture: 'fx_shelter_bed',
          pos: [0, 0, 0],
          items: [
            { item: 'fx_saw', count: 1 },
            { item: 'fx_hammer', count: 1 },
          ],
        },
      ];
      if (includeNonEssential) {
        pieces.push({ furniture: 'fx_shelf', pos: [1, 0, 0] });
      }
      addTemplate(reg, 'fx_house', pieces);
      const scenario = makeComposedScenario(reg, 'fx_site', [
        { kind: 'place', id: 'main', template: 'fx_house', supplies: [] },
      ]);
      reg.scenarios.set(scenario.id, scenario);
      const start = makeStart('fx_start', scenario.id, { recipes: ['fx_build_bench'] });
      return checkHoldoutStructuralFloor(reg, scenario, start, { policy: FLOOR_POLICY });
    };

    const red = build(false);
    expect(red.issues.map((i) => i.code)).toContain('floor-plank');
    expect(red.issues.map((i) => i.code)).toContain('floor-bench');

    const green = build(true);
    expect(green.issues).toEqual([]);
  });

  it('rejects a non-essential piece pinned under an essential piece and passes when cleared', () => {
    const build = (stackedOnTop: boolean) => {
      const reg = baseRegistry();
      setupFloorBase(reg);
      const sampleRest = [...reg.furniture.values()].find((f) => f.rest?.sleep !== undefined)?.rest;
      addFurniture(reg, 'fx_shelter_bed', { rest: sampleRest ?? { quality: 0.5, sleep: true } });
      addTemplate(reg, 'fx_house', [
        {
          furniture: 'fx_shelf',
          pos: [0, 0, 0],
          items: [
            { item: 'fx_saw', count: 1 },
            { item: 'fx_hammer', count: 1 },
          ],
        },
        {
          furniture: 'fx_shelter_bed',
          pos: stackedOnTop ? [0, 1, 0] : [1, 0, 0],
        },
      ]);
      const scenario = makeComposedScenario(reg, 'fx_site', [
        { kind: 'place', id: 'main', template: 'fx_house', supplies: [] },
      ]);
      reg.scenarios.set(scenario.id, scenario);
      const start = makeStart('fx_start', scenario.id, { recipes: ['fx_build_bench'] });
      return checkHoldoutStructuralFloor(reg, scenario, start, { policy: FLOOR_POLICY });
    };

    expect(build(true).issues.map((i) => i.code)).toContain('floor-plank');
    expect(build(false).issues).toEqual([]);
  });

  it('intersects variants with condition bands intact rather than raw IDs, and ignores random loot tables', () => {
    const build = (variantBSawCondition: number, sawViaRandomLoot: boolean) => {
      const reg = baseRegistry();
      setupFloorBase(reg);
      reg.loot.set('fx_rand_saw', {
        id: 'fx_rand_saw',
        rolls: [1, 1],
        entries: [{ id: 'e1', weight: 1, item: 'fx_saw', count: [1, 1] }],
      });
      addTemplate(reg, 'fx_var_a', [
        {
          furniture: 'fx_shelf',
          pos: [0, 0, 0],
          items: [
            ...(sawViaRandomLoot ? [] : [{ item: 'fx_saw', count: 1, condition: 1 }]),
            { item: 'fx_hammer', count: 1 },
          ],
          ...(sawViaRandomLoot ? { lootTable: 'fx_rand_saw' } : {}),
        },
      ]);
      addTemplate(reg, 'fx_var_b', [
        {
          furniture: 'fx_shelf',
          pos: [0, 0, 0],
          items: [
            ...(sawViaRandomLoot ? [] : [{ item: 'fx_saw', count: 1, condition: variantBSawCondition }]),
            { item: 'fx_hammer', count: 1 },
          ],
          ...(sawViaRandomLoot ? { lootTable: 'fx_rand_saw' } : {}),
        },
      ]);
      reg.mapPools.set('fx_pool', {
        id: 'fx_pool',
        choices: [
          { weight: 1, ref: { kind: 'template', id: 'fx_var_a' } },
          { weight: 1, ref: { kind: 'template', id: 'fx_var_b' } },
        ],
      });
      const scenario = makeComposedScenario(reg, 'fx_site', [
        { kind: 'place', id: 'main', pool: 'fx_pool', supplies: [] },
      ]);
      reg.scenarios.set(scenario.id, scenario);
      const start = makeStart('fx_start', scenario.id, { recipes: ['fx_build_bench'] });
      return checkHoldoutStructuralFloor(reg, scenario, start, { policy: FLOOR_POLICY });
    };

    expect(build(0, false).issues.map((i) => i.code)).toContain('floor-saw');
    expect(build(1, true).issues.map((i) => i.code)).toContain('floor-saw');
    expect(build(1, false).issues).toEqual([]);
  });

  it('rejects one saw salvaged for bench scrap and passes with two saws', () => {
    const build = (sawCount: number) => {
      const reg = baseRegistry();
      setupFloorBase(reg);
      // Disassembling the saw is the only source of scrap; bench requires planks + scrap.
      addItem(reg, 'fx_saw', {
        tool: { qualities: { fxSawing: 1 } },
        disassembly: {
          timeGameMinutes: gameMinutes(1),
          skill: 'crafting',
          qualities: { fxHammering: 1 },
          yields: [{ item: 'fx_scrap', count: 1, fractions: [1], rounding: 'floor' }],
        },
      });
      addRecipe(reg, 'fx_build_bench', {
        result: { entity: 'fx_bench', count: 1 },
        qualities: { fxHammering: 1 },
        components: [[{ item: 'fx_plank', count: 2 }], [{ item: 'fx_scrap', count: 1 }]],
      });
      addTemplate(reg, 'fx_house', [
        {
          furniture: 'fx_shelf',
          pos: [0, 0, 0],
          items: [
            { item: 'fx_saw', count: sawCount },
            { item: 'fx_hammer', count: 1 },
          ],
        },
      ]);
      const scenario = makeComposedScenario(reg, 'fx_site', [
        { kind: 'place', id: 'main', template: 'fx_house', supplies: [] },
      ]);
      reg.scenarios.set(scenario.id, scenario);
      const start = makeStart('fx_start', scenario.id, { recipes: ['fx_build_bench'] });
      return checkHoldoutStructuralFloor(reg, scenario, start, { policy: FLOOR_POLICY });
    };

    expect(build(1).issues.map((i) => i.code)).toEqual(['floor-bench']);
    expect(build(2).issues).toEqual([]);
  });

  it('rejects one saw salvaged to craft a required bench tool and passes with two saws', () => {
    const build = (sawCount: number) => {
      const reg = baseRegistry();
      setupFloorBase(reg);
      // Every bench component is present, but the required fastening tool can only be crafted by consuming the saw.
      addItem(reg, 'fx_wrench', { tool: { qualities: { fxFastening: 1 } } });
      addRecipe(reg, 'fx_make_wrench', {
        result: { item: 'fx_wrench', count: 1 },
        qualities: { fxHammering: 1 },
        components: [[{ item: 'fx_saw', count: 1 }]],
      });
      addRecipe(reg, 'fx_build_bench', {
        result: { entity: 'fx_bench', count: 1 },
        qualities: { fxHammering: 1, fxFastening: 1 },
        components: [[{ item: 'fx_plank', count: 2 }]],
      });
      addTemplate(reg, 'fx_house', [
        {
          furniture: 'fx_shelf',
          pos: [0, 0, 0],
          items: [
            { item: 'fx_saw', count: sawCount },
            { item: 'fx_hammer', count: 1 },
          ],
        },
      ]);
      const scenario = makeComposedScenario(reg, 'fx_site', [
        { kind: 'place', id: 'main', template: 'fx_house', supplies: [] },
      ]);
      reg.scenarios.set(scenario.id, scenario);
      const start = makeStart('fx_start', scenario.id, { recipes: ['fx_make_wrench', 'fx_build_bench'] });
      return checkHoldoutStructuralFloor(reg, scenario, start, { policy: FLOOR_POLICY });
    };

    expect(build(1).issues.map((i) => i.code)).toEqual(['floor-bench']);
    expect(build(2).issues).toEqual([]);
  });

  it('ablates pre-existing workbenches and clamping sources before testing independent bench construction', () => {
    const build = (withPlankSource: boolean) => {
      const reg = baseRegistry();
      setupFloorBase(reg);
      addItem(reg, 'fx_hand_clamp', { tool: { qualities: { fxClamping: 1 } } });
      addRecipe(reg, 'fx_build_bench', {
        result: { entity: 'fx_bench', count: 1 },
        qualities: { fxSawing: 1, fxHammering: 1, fxClamping: 1 },
        components: [[{ item: 'fx_plank', count: 2 }]],
      });
      addTemplate(reg, 'fx_house', [
        {
          furniture: 'fx_bench',
          pos: [0, 0, 0],
          items: [
            { item: 'fx_saw', count: 1 },
            { item: 'fx_hammer', count: 1 },
            { item: 'fx_hand_clamp', count: 1 },
          ],
        },
        ...(withPlankSource ? [{ furniture: 'fx_shelf', pos: [1, 0, 0] as [number, number, number] }] : []),
      ]);
      const scenario = makeComposedScenario(reg, 'fx_site', [
        { kind: 'place', id: 'main', template: 'fx_house', supplies: [] },
      ]);
      reg.scenarios.set(scenario.id, scenario);
      const start = makeStart('fx_start', scenario.id, { recipes: ['fx_build_bench'] });
      return checkHoldoutStructuralFloor(reg, scenario, start, { policy: FLOOR_POLICY });
    };

    // Bench recipe requires clamping, so after ablating pre-existing benches and clamps it cannot self-bootstrap.
    expect(build(true).issues.map((i) => i.code)).toEqual(['floor-bench']);
  });
});

describe('holdout zero-book invariants (Contract C)', () => {
  const zeroBookPolicy: GuaranteePolicy = {
    floor: [],
    mandatoryMilestones: [
      { id: 'zb-rope', kind: 'craftedItem', item: 'fx_rope' },
      { id: 'zb-bench', kind: 'independentStation', stationId: 'fx_bench_ws', requiredStationQuality: 'fxClamping' },
      { id: 'zb-skill', kind: 'skillLevel', skill: 'crafting', level: 1 },
      { id: 'zb-power-parts', kind: 'powerParts' },
      { id: 'zb-machines', kind: 'poweredMachine' },
    ],
    stages: [0, 1],
  };

  it('isolates zero-book from start allSkills/recipes/books and detects deleted tag+unlock independently of tags', () => {
    const build = (opts: { readonly ropeHasUnlock: boolean; readonly ropeHasTag: boolean }) => {
      const reg = baseRegistry();
      reg.recipes.clear();
      addItem(reg, 'fx_fiber');
      addItem(reg, 'fx_rope');
      addItem(reg, 'fx_rope_book', {
        book: { title: 'Rope Book', recipes: ['fx_make_rope'], readingGameMinutes: gameMinutes(1) },
      });
      addFurniture(reg, 'fx_crate');
      addTemplate(reg, 'fx_camp', [
        {
          furniture: 'fx_crate',
          pos: [0, 0, 0],
          items: [
            { item: 'fx_fiber', count: 50 },
            { item: 'fx_rope_book', count: 1 },
          ],
        },
      ]);
      const scenario = makeComposedScenario(reg, 'fx_zb_site', [
        { kind: 'place', id: 'camp', template: 'fx_camp', supplies: [] },
      ]);
      reg.scenarios.set(scenario.id, scenario);

      addRecipe(reg, 'fx_stage0_practice', {
        result: { item: 'fx_fiber', count: 1 },
        components: [[{ item: 'fx_fiber', count: 1 }]],
        skills: { crafting: 0 },
        timeGameMinutes: gameMinutes(60),
        coreStage: 0,
        skillUnlock: { skill: 'crafting', level: 0 },
      });
      addRecipe(reg, 'fx_make_rope', {
        tags: opts.ropeHasTag ? ['cordage'] : [],
        result: { item: 'fx_rope', count: 1 },
        components: [[{ item: 'fx_fiber', count: 1 }]],
        skills: { crafting: 1 },
        coreStage: 1,
        ...(opts.ropeHasUnlock ? { skillUnlock: { skill: 'crafting', level: 1 } } : {}),
      });

      const start = makeStart('fx_zb_start', scenario.id, {
        recipes: ['fx_make_rope'],
        skills: { allSkills: 5 },
      });
      return checkHoldoutZeroBook(reg, start, {
        policy: {
          floor: [],
          mandatoryMilestones: [
            { id: 'zb-rope', kind: 'craftedItem', item: 'fx_rope' },
            { id: 'zb-skill', kind: 'skillLevel', skill: 'crafting', level: 1 },
          ],
          stages: [0, 1],
        },
      });
    };

    // Deleting tag AND unlock still fails even though start grants allSkills, starting recipe, and a book exists.
    const noUnlock = build({ ropeHasUnlock: false, ropeHasTag: false });
    expect(noUnlock.issues.map((i) => i.code)).toContain('zero-book-core-missing-unlock');
    expect(noUnlock.issues.map((i) => i.code)).toContain('zb-rope');

    // With explicit unlock (even with tags deleted), zero-book succeeds from skill 0 without books.
    const withUnlock = build({ ropeHasUnlock: true, ropeHasTag: false });
    expect(withUnlock.issues).toEqual([]);
  });

  it('matches powered machine milestones by furniture type rather than shared station ID, and checks power parts', () => {
    const build = (opts: { readonly craftMachineB: boolean; readonly craftPowerPart: boolean }) => {
      const reg = baseRegistry();
      reg.recipes.clear();
      addItem(reg, 'fx_stock');
      addItem(reg, 'fx_out');
      addItem(reg, 'fx_part');
      reg.powerDevices.set('fx_gen_dev', { id: 'fx_gen_dev', kind: 'inexhaustible', priority: 1, outputWatts: 2000 });
      reg.powerDevices.set('fx_mach_dev', { id: 'fx_mach_dev', kind: 'consumer', priority: 2, demandWatts: 300 });
      reg.partBlueprints.set('fx_gen_bp', {
        id: 'fx_gen_bp',
        slots: [
          {
            id: 'core',
            name: 'Core',
            accepts: ['fx_part'],
            service: { timeGameMinutes: gameMinutes(1), skills: {}, qualities: {} },
          },
        ],
        failure: { among: ['core'] },
      });

      addFurniture(reg, 'fx_gen', {
        takeApart: { parts: 'fx_gen_bp' },
        power: {
          device: 'fx_gen_dev',
          fuelLitres: 0,
          enabled: true,
          requires: [{ slot: 'core', parts: ['fx_part'], critical: true, minimum: 0.1 }],
        },
      });
      addFurniture(reg, 'fx_mach_a', {
        workstation: { id: 'fx_shared_ws', qualities: {}, workFactorBonus: 0 },
        power: { device: 'fx_mach_dev', fuelLitres: 0, enabled: true },
      });
      addFurniture(reg, 'fx_mach_b', {
        workstation: { id: 'fx_shared_ws', qualities: {}, workFactorBonus: 0 },
        power: { device: 'fx_mach_dev', fuelLitres: 0, enabled: true },
      });
      addFurniture(reg, 'fx_bench', {
        workstation: { id: 'fx_bench_ws', qualities: { fxClamping: 1 }, workFactorBonus: 0 },
      });
      addTemplate(reg, 'fx_plant', [
        { furniture: 'fx_gen', pos: [0, 0, 0], items: [{ item: 'fx_stock', count: 50 }] },
        { furniture: 'fx_mach_a', pos: [1, 0, 0] },
      ]);
      const scenario = makeComposedScenario(reg, 'fx_plant_site', [
        { kind: 'place', id: 'p', template: 'fx_plant', supplies: [] },
      ]);
      reg.scenarios.set(scenario.id, scenario);

      addRecipe(reg, 'fx_stage0', {
        result: { item: 'fx_out', count: 1 },
        components: [[{ item: 'fx_stock', count: 1 }]],
        skills: { crafting: 0 },
        timeGameMinutes: gameMinutes(60),
        coreStage: 0,
        skillUnlock: { skill: 'crafting', level: 0 },
      });
      addRecipe(reg, 'fx_stage1_mach_job', {
        result: { item: 'fx_out', count: 1 },
        workstation: 'fx_shared_ws',
        components: [[{ item: 'fx_stock', count: 1 }]],
        coreStage: 1,
        skillUnlock: { skill: 'crafting', level: 0 },
      });
      addRecipe(reg, 'fx_build_bench', {
        result: { entity: 'fx_bench', count: 1 },
        components: [[{ item: 'fx_stock', count: 1 }]],
        skillUnlock: { skill: 'crafting', level: 0 },
      });
      addRecipe(reg, 'fx_make_rope', {
        result: { item: 'fx_rope', count: 1 },
        components: [[{ item: 'fx_stock', count: 1 }]],
        skillUnlock: { skill: 'crafting', level: 0 },
      });
      addItem(reg, 'fx_rope');
      addRecipe(reg, 'fx_build_mach_a', {
        result: { entity: 'fx_mach_a', count: 1 },
        components: [[{ item: 'fx_stock', count: 1 }]],
        skillUnlock: { skill: 'crafting', level: 0 },
      });
      if (opts.craftMachineB) {
        addRecipe(reg, 'fx_build_mach_b', {
          result: { entity: 'fx_mach_b', count: 1 },
          components: [[{ item: 'fx_stock', count: 1 }]],
          skillUnlock: { skill: 'crafting', level: 0 },
        });
      }
      if (opts.craftPowerPart) {
        addRecipe(reg, 'fx_craft_part', {
          result: { item: 'fx_part', count: 1 },
          components: [[{ item: 'fx_stock', count: 1 }]],
          skillUnlock: { skill: 'crafting', level: 0 },
        });
      }

      const start = makeStart('fx_plant_start', scenario.id);
      return checkHoldoutZeroBook(reg, start, {
        policy: zeroBookPolicy,
        poweredMachineIds: ['fx_mach_a', 'fx_mach_b'],
      });
    };

    // Even though fx_mach_a shares workstation ID 'fx_shared_ws' and is craftable+powered, fx_mach_b still fails.
    const missingB = build({ craftMachineB: false, craftPowerPart: false });
    expect(missingB.issues.map((i) => i.code)).toContain('zero-book-witness-machine-craft');
    expect(missingB.issues.map((i) => i.code)).toContain('zb-power-parts');

    const ok = build({ craftMachineB: true, craftPowerPart: true });
    expect(ok.issues).toEqual([]);
  });

  it('invalidates extractGuaranteedSiteBounds when same-ID starts or scenarios change under a shared memo (Finding 7)', () => {
    const sharedMemo = new RegistryReadMemo();

    const runWith = (opts: { readonly kitSaw: boolean; readonly siteSaw: boolean }) => {
      const reg = baseRegistry();
      setupFloorBase(reg);
      const pieces: Parameters<typeof addTemplate>[2][number][] = [
        {
          furniture: 'fx_shelf',
          pos: [0, 0, 0],
          items: [...(opts.siteSaw ? [{ item: 'fx_saw', count: 1 }] : []), { item: 'fx_hammer', count: 1 }],
        },
      ];
      addTemplate(reg, 'fx_memo_home', pieces);
      const scenario = makeComposedScenario(reg, 'fx_same_scen', [
        { kind: 'place', id: 'home', template: 'fx_memo_home', at: [0, 0], supplies: [] },
      ]);
      reg.scenarios.set(scenario.id, scenario);
      const start = makeStart('fx_same_start', scenario.id, {
        recipes: ['fx_build_bench'],
        kit: opts.kitSaw ? [{ id: 'saw', item: 'fx_saw', destination: { kind: 'pile', pos: [0, 0, 0] } }] : [],
      });
      reg.starts.set(start.id, start);
      return checkHoldoutStructuralFloor(reg, scenario, start, { policy: FLOOR_POLICY, memo: sharedMemo });
    };

    // Start replacement with identical start ID: removing sole guaranteed saw from kit flips green -> red.
    expect(runWith({ kitSaw: true, siteSaw: false }).issues).toEqual([]);
    expect(runWith({ kitSaw: false, siteSaw: false }).issues.map((i) => i.code)).toContain('floor-saw');

    // Scenario replacement with identical scenario ID: adding saw in site turns green, removing it turns red.
    expect(runWith({ kitSaw: false, siteSaw: true }).issues).toEqual([]);
    expect(runWith({ kitSaw: false, siteSaw: false }).issues.map((i) => i.code)).toContain('floor-saw');
  });

  it('fails mandatory zero-book milestones when target item, block, light, skill, or required machine is absent (Finding 13)', () => {
    const makeBase = () => {
      const reg = baseRegistry();
      reg.recipes.clear();
      addItem(reg, 'fx_stock13');
      addItem(reg, 'fx_out13');
      addFurniture(reg, 'fx_shelf13');
      addTemplate(reg, 'fx_home13', [
        { furniture: 'fx_shelf13', pos: [0, 0, 0], items: [{ item: 'fx_stock13', count: 5 }] },
      ]);
      const scenario = makeComposedScenario(reg, 'fx_scen13', [
        { kind: 'place', id: 'home', template: 'fx_home13', at: [0, 0], supplies: [] },
      ]);
      reg.scenarios.set(scenario.id, scenario);
      const start = makeStart('fx_start13', scenario.id);
      reg.starts.set(start.id, start);
      return { reg, start };
    };

    // 1. Missing mandatory crafted item target fails instead of passing silently.
    const missingItem = makeBase();
    const itemRes = checkHoldoutZeroBook(missingItem.reg, missingItem.start, {
      policy: {
        floor: [],
        mandatoryMilestones: [{ id: 'ms-missing-item', kind: 'craftedItem', item: 'fx_nonexistent_item' }],
        stages: [],
      },
    });
    expect(itemRes.issues.map((i) => i.code)).toContain('ms-missing-item');

    // 2. Missing mandatory crafted block target fails.
    const missingBlock = makeBase();
    const blockRes = checkHoldoutZeroBook(missingBlock.reg, missingBlock.start, {
      policy: {
        floor: [],
        mandatoryMilestones: [{ id: 'ms-missing-block', kind: 'craftedBlock', block: 'fx_nonexistent_block' }],
        stages: [],
      },
    });
    expect(blockRes.issues.map((i) => i.code)).toContain('ms-missing-block');

    // 3. Missing light definitions in content fails mandatory light milestone.
    const noLights = makeBase();
    for (const [id, def] of noLights.reg.items) {
      if (def.light) {
        noLights.reg.items.set(id, { ...def, light: undefined });
      }
    }
    const lightRes = checkHoldoutZeroBook(noLights.reg, noLights.start, {
      policy: {
        floor: [],
        mandatoryMilestones: [{ id: 'ms-missing-light', kind: 'craftedWithCapability' }],
        stages: [],
      },
    });
    expect(lightRes.issues.map((i) => i.code)).toContain('ms-missing-light');

    // 4. Missing skill provider fails mandatory skill milestone.
    const noSkill = makeBase();
    const skillRes = checkHoldoutZeroBook(noSkill.reg, noSkill.start, {
      policy: {
        floor: [],
        mandatoryMilestones: [{ id: 'ms-missing-skill', kind: 'skillLevel', skill: 'fx_nonexistent_skill', level: 1 }],
        stages: [],
      },
    });
    expect(skillRes.issues.map((i) => i.code)).toContain('ms-missing-skill');

    // 5. Explicitly required powered machine missing from content fails.
    const noMach = makeBase();
    const machRes = checkHoldoutZeroBook(noMach.reg, noMach.start, {
      policy: {
        floor: [],
        mandatoryMilestones: [{ id: 'ms-machines', kind: 'poweredMachine' }],
        stages: [],
      },
      poweredMachineIds: ['fx_nonexistent_machine'],
    });
    expect(machRes.issues.map((i) => i.code)).toContain('zero-book-witness-machine-craft');
  });

  it('forbids harvesting essential housing parts in the structural floor while preserving Contract A extraction (R3 Finding 11)', () => {
    const reg = baseRegistry();
    setupFloorBase(reg);
    reg.powerDevices.set('fx_plant_dev11', {
      id: 'fx_plant_dev11',
      kind: 'inexhaustible',
      priority: 1,
      outputWatts: 500,
    });
    reg.partBlueprints.set('fx_plant_bp11', {
      id: 'fx_plant_bp11',
      slots: [
        {
          id: 'core',
          name: 'Core',
          accepts: ['fx_hammer'],
          initial: { item: 'fx_hammer', condition: [1, 1] },
          service: { qualities: {}, skills: {}, timeGameMinutes: gameMinutes(1) },
        },
      ],
    });
    addFurniture(reg, 'fx_ess_plant11', {
      takeApart: { parts: 'fx_plant_bp11' },
      power: {
        device: 'fx_plant_dev11',
        fuelLitres: 0,
        enabled: true,
        requires: [{ slot: 'core', parts: ['fx_hammer'] }],
      },
    });
    addRecipe(reg, 'fx_hammer_job11', {
      result: { item: 'fx_out', count: 1 },
      qualities: { fxHammering: 1 },
      components: [],
    });
    // Site has saw + shelf planks, plus fx_hammer ONLY inside the essential plant housing (no loose hammer).
    addTemplate(reg, 'fx_plant_home11', [
      { furniture: 'fx_shelf', pos: [0, 0, 0], items: [{ item: 'fx_saw', count: 1 }] },
      { furniture: 'fx_ess_plant11', pos: [1, 0, 0] },
    ]);
    const scenario = makeComposedScenario(reg, 'fx_plant_scen11', [
      { kind: 'place', id: 'home', template: 'fx_plant_home11', at: [0, 0], supplies: [] },
    ]);
    reg.scenarios.set(scenario.id, scenario);
    const start = makeStart('fx_plant_start11', scenario.id, { recipes: ['fx_build_bench', 'fx_hammer_job11'] });
    reg.starts.set(start.id, start);
    expect(housingContentIssues(reg)).toEqual([]);

    // Contract C (structural floor): must NOT harvest fx_hammer from the essential housing (even via ruin).
    const floorRes = checkHoldoutStructuralFloor(reg, scenario, start, { policy: FLOOR_POLICY });
    expect(floorRes.issues.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(floorRes.issues.map((i) => i.code)).toContain('floor-hammer');

    // Contract A (ordinary reachability): CAN still extract fx_hammer from the housing and run fx_hammer_job11.
    const reachRes = checkStartReachability(reg, start, {
      mode: 'any-alternative',
      recipeIds: new Set(['fx_hammer_job11']),
    });
    expect(reachRes.internalErrors).toEqual([]);
    expect(reachRes.issues).toEqual([]);
    expect(reachRes.executableRecipes.has('fx_hammer_job11')).toBe(true);
  });

  it('applies parent rotation to nested assembly slot origins when checking guaranteed-source support (R3 Finding 12)', () => {
    const runWithSubTurn = (subTurn: Turn) => {
      const reg = baseRegistry();
      setupFloorBase(reg);
      // Fixed non-removable cap furniture that makes any piece directly beneath it non-removable.
      addFurniture(reg, 'fx_fixed_cap12', { size: [1, 1, 1] });
      const sampleStyle = structuredClone(reg.mapStyles.values().next().value!);
      reg.mapStyles.set('fx_style12', { ...sampleStyle, id: 'fx_style12' });
      reg.mapPieces.set('fx_p_lower12', {
        id: 'fx_p_lower12',
        lootContext: { tier: 'Tier1', usage: ['Residential'] },
        size: [1, 1, 1],
        style: 'fx_style12',
        palette: {
          a: {
            furniture: 'fx_shelf',
            items: [
              { item: 'fx_saw', count: 1, placement: 'surface' },
              { item: 'fx_hammer', count: 1, placement: 'surface' },
            ],
          },
        },
        layers: [['a']],
        ownership: { layers: [['S']] },
        anchors: {},
        ports: [],
      });
      reg.mapPieces.set('fx_p_upper12', {
        id: 'fx_p_upper12',
        lootContext: { tier: 'Tier1', usage: ['Residential'] },
        size: [1, 1, 1],
        style: 'fx_style12',
        palette: {
          u: { furniture: 'fx_fixed_cap12', fixed: true },
        },
        layers: [['u']],
        ownership: { layers: [['S']] },
        anchors: {},
        ports: [],
      });
      reg.mapAssemblies.set('fx_inner12', {
        id: 'fx_inner12',
        lootContext: { tier: 'Tier1', usage: ['Residential'] },
        size: [3, 1, 1],
        slots: [
          {
            id: 'wood',
            at: [0, 0, 0],
            size: [1, 1, 1],
            turn: 0,
            choices: [{ ref: { kind: 'piece', id: 'fx_p_lower12' }, weight: 1 }],
          },
        ],
        joins: [],
        anchors: {},
        ports: [],
      });
      const outer = {
        id: 'fx_outer12',
        lootContext: { tier: 'Tier1' as const, usage: ['Residential' as const] },
        size: [3, 2, 1] as [number, number, number],
        slots: [
          {
            id: 'sub',
            at: [0, 0, 0] as [number, number, number],
            size: [3, 1, 1] as [number, number, number],
            turn: subTurn,
            choices: [{ ref: { kind: 'assembly' as const, id: 'fx_inner12' }, weight: 1 }],
          },
          {
            id: 'cap',
            at: [2, 1, 0] as [number, number, number],
            size: [1, 1, 1] as [number, number, number],
            turn: 0 as Turn,
            choices: [{ ref: { kind: 'piece' as const, id: 'fx_p_upper12' }, weight: 1 }],
          },
        ],
        joins: [],
        anchors: {},
        ports: [],
      };
      reg.mapAssemblies.set('fx_outer12', outer);

      // Runtime parity: verify where compileAssembly + placedPieces places the two furniture pieces.
      const compiled = compileAssembly(reg, outer, { seed: 1, siteId: 'fx_rot_scen12' });
      const worldPieces = placedPieces({ template: compiled, origin: [0, 0, 0], turn: 0 });
      const shelfPos = worldPieces.find((p) => p.furniture === 'fx_shelf')?.pos;
      const capPos = worldPieces.find((p) => p.furniture === 'fx_fixed_cap12')?.pos;

      const scenario = makeComposedScenario(reg, 'fx_rot_scen12', [
        { kind: 'place', id: 'home', template: 'fx_outer12', at: [0, 0], supplies: [] },
      ]);
      reg.scenarios.set(scenario.id, scenario);
      const start = makeStart('fx_rot_start12', scenario.id, { recipes: ['fx_build_bench'] });
      reg.starts.set(start.id, start);
      const floor = checkHoldoutStructuralFloor(reg, scenario, start, { policy: FLOOR_POLICY });
      return { shelfPos, capPos, issues: floor.issues.map((i) => i.code) };
    };

    // Rotated (turn 2): local [0,0,0] inside [3,1,1] rotates to [2,0,0], directly beneath fixed cap at [2,1,0].
    const rotated = runWithSubTurn(2);
    expect(rotated.shelfPos).toEqual([2, 0, 0]);
    expect(rotated.capPos).toEqual([2, 1, 0]);
    expect(rotated.issues).not.toContain('reachability-internal');
    expect(rotated.issues).toContain('floor-plank');

    // Non-rotated control (turn 0): shelf stays at [0,0,0], disjoint from cap at [2,1,0] -> removable, passes floor.
    const unrotated = runWithSubTurn(0);
    expect(unrotated.shelfPos).toEqual([0, 0, 0]);
    expect(unrotated.capPos).toEqual([2, 1, 0]);
    expect(unrotated.issues).toEqual([]);
  });

  it('bounds guaranteed fixed magazine cartridges by minimum drawLoad spread under Contract C (Advisory D)', () => {
    const runWithLoadSpread = (spread: readonly [number, number]) => {
      const reg = baseRegistry();
      setupFloorBase(reg);
      const sampleMag = [...reg.items.values()].find((i) => {
        const spec = magazineSpec(reg, i.id);
        return Boolean(spec && spec.capacity >= 4);
      })!;
      const magSpec = magazineSpec(reg, sampleMag.id)!;
      const sampleCart = [...reg.items.values()].find((i) => i.ammo?.calibre === magSpec.calibre)!;
      const magPolicy = claimed(reg.lootPolicy, 'magazines')!;
      reg.lootPolicy.set(magPolicy.id, { ...magPolicy, magazineLoad: [spread[0], spread[1]] });
      const minExpected = Math.round(spread[0] * magSpec.capacity);
      addItem(reg, 'fx_ammo_min_out');
      addItem(reg, 'fx_ammo_plus_out');
      addRecipe(reg, 'fx_need_min_ammo', {
        result: { item: 'fx_ammo_min_out', count: 1 },
        components: [[{ item: sampleCart.id, count: Math.max(1, minExpected) }]],
      });
      addRecipe(reg, 'fx_need_plus_one_ammo', {
        result: { item: 'fx_ammo_plus_out', count: 1 },
        components: [[{ item: sampleCart.id, count: minExpected + 1 }]],
      });
      const usages = ['Residential', 'Industrial', 'Police', 'Military', 'Hunting'] as const;
      const tier = (['Tier1', 'Tier2', 'Tier3', 'Tier4'] as const).find(
        (t) => placedTypeIssue(reg, sampleMag.id, { tier: t, usage: [...usages] }, {}) === undefined,
      )!;
      const lootContext = { tier, usage: [...usages] };
      expect(placedTypeIssue(reg, sampleMag.id, lootContext, {})).toBeUndefined();
      reg.templates.set('fx_mag_home', {
        id: 'fx_mag_home',
        lootContext,
        size: [2, 1, 2],
        palette: {
          '.': 'air',
          a: {
            furniture: 'fx_shelf',
            items: [{ item: sampleMag.id, count: 1, cartridge: sampleCart.id, placement: 'surface' }],
          },
        },
        layers: [['a.', '..']],
      });
      const scenario = {
        ...makeComposedScenario(reg, 'fx_mag_scen', [
          { kind: 'place', id: 'home', template: 'fx_mag_home', at: [0, 0], supplies: [] },
        ]),
        lootContext,
      };
      reg.scenarios.set(scenario.id, scenario);
      const start = makeStart('fx_mag_start', scenario.id, { recipes: ['fx_need_min_ammo', 'fx_need_plus_one_ammo'] });
      reg.starts.set(start.id, start);
      const policy: GuaranteePolicy = {
        floor: [{ id: 'floor-ammo', kind: 'usableItem', item: 'fx_ammo_min_out' }],
        mandatoryMilestones: [],
        stages: [],
      };
      const floor = checkHoldoutStructuralFloor(reg, scenario, start, { policy });
      const exactPlusOne = checkHoldoutStructuralFloor(reg, scenario, start, {
        policy: {
          floor: [{ id: 'floor-ammo-plus', kind: 'usableItem', item: 'fx_ammo_plus_out' }],
          mandatoryMilestones: [],
          stages: [],
        },
      });
      return { floor, exactPlusOne, minExpected };
    };

    // Spread starting at 0: a legal variant draws 0 cartridges, so Contract C must NOT guarantee any cartridges.
    const zeroFloor = runWithLoadSpread([0, 0.8]);
    expect(zeroFloor.minExpected).toBe(0);
    expect(zeroFloor.floor.issues.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(zeroFloor.floor.issues.map((i) => i.code)).toContain('floor-ammo');

    // Positive control: spread [0.5, 1.0] guarantees Math.round(0.5 * capacity) cartridges, and not one more.
    const halfFloor = runWithLoadSpread([0.5, 1.0]);
    expect(halfFloor.minExpected).toBeGreaterThanOrEqual(2);
    expect(halfFloor.floor.issues).toEqual([]);
    expect(halfFloor.exactPlusOne.issues.filter((i) => i.code === 'reachability-internal')).toEqual([]);
    expect(halfFloor.exactPlusOne.issues.map((i) => i.code)).toContain('floor-ammo-plus');
  });
});
