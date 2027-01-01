import process from 'node:process';
import type { RecipeDef, Registry } from '@skelly/engine/content';
import { admissionRefusal, type WorkPlan } from '@skelly/engine/internal/core/crafting.ts';
import { fitsFirebox, lightFire } from '@skelly/engine/internal/core/heat.ts';
import { vesselAccepts } from '@skelly/engine/internal/core/liquids.ts';
import { ContentFileSchema } from '@skelly/engine/internal/core/schema.ts';
import { SKILL_LEVEL_LEGENDARY } from '@skelly/engine/internal/core/skillLevels.ts';
import { gameMinutes, simSeconds } from '@skelly/engine/internal/core/time.ts';
import { Inventory, type Item, indexCraftReach, planCraft, requirementStatus } from '@skelly/engine/inventory';
import { bindReach, Character, practiceForNextLevel, type ReachSnapshot } from '@skelly/engine/sim';
import { recipeForDestination } from '@skelly/engine/world';
import { getDotPath, safeParse } from 'valibot';
import { describe, expect, it } from 'vitest';
import { baseRegistry, baseRegistryWith } from './baseRegistry.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { FIXTURE_MATERIAL, fixtureBreach, fixtureMaterials, fixtureSounds } from './economyFixtures.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';

const registry = baseRegistry();
// biome-ignore lint/style/noProcessEnv: timings print only under the bench script.
const benchmarking = process.env.SKELLY_BENCH === '1';

interface BenchmarkEntry {
  type: string;
  count: number;
  contents?: NonNullable<Item['liquidContents']>;
}

/** A vessel holding each liquid the recipes draw, with the most that one of them takes. */
const filledVessels = (source: Registry): BenchmarkEntry[] => {
  const draws = new Map<string, number>();
  for (const component of [...source.recipes.values()].flatMap(({ components }) => components.flat())) {
    if ('liquid' in component) {
      draws.set(component.liquid, Math.max(draws.get(component.liquid) ?? 0, component.volumeMicrolitres));
    }
  }
  return [...draws].map(([liquid, volumeMicrolitres]) => {
    const holder = [...source.items.values()].find(
      ({ vessel }) => vessel && vesselAccepts(vessel, liquid) && vessel.capacityMicrolitres >= volumeMicrolitres,
    )!;
    return { type: holder.id, count: 1, contents: { kind: 'filled', liquid, volumeMicrolitres } };
  });
};

const recipeInputs = (definition: RecipeDef, source: Registry): Map<string, number> => {
  const required = new Map<string, number>();
  for (const alternatives of definition.components) {
    for (const component of alternatives) {
      if (!('item' in component)) {
        continue;
      }
      required.set(component.item, (required.get(component.item) ?? 0) + component.count);
    }
  }
  for (const [quality, level] of Object.entries(definition.qualities)) {
    const providerItem = [...source.items.values()].find((item) => (item.tool?.qualities[quality] ?? 0) >= level);
    if (!providerItem) {
      throw new Error(`No benchmark item provides ${quality} quality for ${definition.id}`);
    }
    required.set(providerItem.id, (required.get(providerItem.id) ?? 0) + 1);
  }
  return required;
};

const benchmarkEntries = (source: Registry): BenchmarkEntry[] => {
  const maximum = new Map<string, number>();
  for (const definition of source.recipes.values()) {
    for (const [itemType, count] of recipeInputs(definition, source)) {
      maximum.set(itemType, Math.max(maximum.get(itemType) ?? 0, count));
    }
  }
  const entries: BenchmarkEntry[] = [];
  for (const [itemType, count] of maximum) {
    const stack = source.items.get(itemType)?.stack ?? 1;
    for (let remaining = count; remaining > 0; remaining -= stack) {
      entries.push({ type: itemType, count: Math.min(remaining, stack) });
    }
  }
  // Pad with more of the inputs to a large inventory; content with more inputs than that sizes the snapshot itself.
  const inputs = entries.length;
  for (let next = 0; entries.length < 199; next += 1) {
    entries.push({ ...entries[next % inputs]! });
  }
  return [...entries, ...filledVessels(source)];
};

const recipe = (components: RecipeDef['components'], qualities: RecipeDef['qualities'] = {}): RecipeDef => ({
  id: 'fixture',
  category: 'fixture_category',
  tags: [],
  searchTerms: [],
  result: { item: 'torch', count: 1 },
  timeGameMinutes: gameMinutes(20),
  skills: {},
  qualities,
  components,
});
const character = { skills: {}, knownRecipes: new Set(['fixture']) };
const workFactorBonus = 0.37;
const workstationContent = (bonus: number) => ({
  furnitureMaterials: fixtureMaterials(),
  sounds: fixtureSounds(),
  furniture: [
    {
      id: 'fixture_bench',
      name: 'Fixture bench',
      size: [1, 3, 1],
      color: '#ffffff',
      workstation: { id: 'fixture_station', qualities: { sawing: 1 }, workFactorBonus: bonus },
      breach: fixtureBreach(),
      material: FIXTURE_MATERIAL,
    },
  ],
});
let workstationRegistry: Registry | undefined;
// Built once: a content build costs about a second and every workstation case reads it unchanged.
const fixtureWorkstationRegistry = () => {
  if (workstationRegistry) {
    return workstationRegistry;
  }
  workstationRegistry = baseRegistryWith([
    { source: 'fixture-workstation.json', data: workstationContent(workFactorBonus) },
  ]);
  return workstationRegistry;
};

const stock = (
  specs: { type: string; count?: number; condition?: number; time?: number }[],
  definitions = registry,
) => {
  const inventory = new Inventory(definitions);
  const items = specs.map((spec, index) => {
    const item = inventory.create(spec.type, spec.count ?? 1);
    item.condition = spec.condition ?? 1;
    if (!inventory.add(item, { kind: 'pile', pos: [(index % 3) - 1, 0, Math.floor(index / 3) - 1] })) {
      throw new Error(`Cannot stage planner fixture item ${spec.type}`);
    }
    return item;
  });
  const live = bindReach({
    chestHeightMetres: FIXTURE_CHEST_METRES,
    inventory,
    position: [0, 0, 0],
    blockSize: 0.5,
    clock: BASE_CLOCK,
  })();
  const snapshot: ReachSnapshot = {
    ...live,
    entries: live.entries.map((entry) => ({
      ...entry,
      handlingTime: specs[items.indexOf(entry.item)]!.time ?? entry.handlingTime,
    })),
  };
  return { inventory, items, snapshot };
};

describe('pure craft planner', () => {
  it('requires its named workstation to be within two metres', () => {
    const definitions = fixtureWorkstationRegistry();
    const recipeWithStation = { ...recipe([[{ item: 'rag', count: 1 }]]), workstation: 'fixture_station' };
    const near = stock([{ type: 'rag' }], definitions);
    near.inventory.entities.add({ type: 'fixture_bench', pos: [3, 0, 0], size: [1, 3, 1], facing: 'n' });
    const nearReach = bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory: near.inventory,
      position: [0, 0, 0],
      blockSize: 0.5,
      clock: BASE_CLOCK,
    })();
    expect(planCraft(recipeWithStation, nearReach, character)).toMatchObject({ plan: { recipe: 'fixture' } });

    const far = stock([{ type: 'rag' }], definitions);
    far.inventory.entities.add({ type: 'fixture_bench', pos: [5, 0, 0], size: [1, 3, 1], facing: 'n' });
    const farReach = bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory: far.inventory,
      position: [0, 0, 0],
      blockSize: 0.5,
      clock: BASE_CLOCK,
    })();
    expect(planCraft(recipeWithStation, farReach, character)).toMatchObject({
      missing: { workstation: 'fixture_station' },
    });
  });

  it('uses an in-reach workstation quality instead of requiring a tool item', () => {
    const definitions = fixtureWorkstationRegistry();
    const recipeWithStation = {
      ...recipe([[{ item: 'rag', count: 1 }]], { sawing: 1 }),
      workstation: 'fixture_station',
    };
    const staged = stock([{ type: 'rag' }], definitions);
    staged.inventory.entities.add({ type: 'fixture_bench', pos: [3, 0, 0], size: [1, 3, 1], facing: 'n' });
    const reach = bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory: staged.inventory,
      position: [0, 0, 0],
      blockSize: 0.5,
      clock: BASE_CLOCK,
    })();
    const result = planCraft(recipeWithStation, reach, character);
    expect(result).toMatchObject({ plan: { tools: [] } });
  });

  it('subtracts the fixture workstation bonus from recipe work time', () => {
    const definitions = fixtureWorkstationRegistry();
    const recipeWithStation = { ...recipe([[{ item: 'rag', count: 1 }]]), workstation: 'fixture_station' };
    const staged = stock([{ type: 'rag' }], definitions);
    staged.inventory.entities.add({ type: 'fixture_bench', pos: [3, 0, 0], size: [1, 3, 1], facing: 'n' });
    const reach = bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory: staged.inventory,
      position: [0, 0, 0],
      blockSize: 0.5,
      clock: BASE_CLOCK,
    })();
    const result = planCraft(recipeWithStation, reach, character);
    expect('plan' in result && result.plan.work).toBe(recipeWithStation.timeGameMinutes * (1 - workFactorBonus));
  });

  it('refuses at content load a workstation bonus that removes all work time', () => {
    expect(safeParse(ContentFileSchema, workstationContent(workFactorBonus)).success).toBe(true);
    const whole = safeParse(ContentFileSchema, workstationContent(1));
    expect(whole.success).toBe(false);
    expect(whole.issues?.map((issue) => getDotPath(issue))).toContain('furniture.0.workstation.workFactorBonus');
  });

  it('refuses at begin a craft with no work time, as restore would', () => {
    const definitions = baseRegistryWith([
      {
        source: 'fixture-instant.json',
        data: {
          recipes: [
            {
              id: 'fixture_instant',
              category: 'fixture_category',
              tags: [],
              searchTerms: [],
              result: { item: 'fixture_result', count: 1 },
              timeGameMinutes: gameMinutes(1),
              skills: {},
              qualities: {},
              components: [],
            },
          ],
        },
      },
    ]);
    const plan = (work: number): WorkPlan => ({
      kind: 'craft',
      recipe: 'fixture_instant',
      selectedAlternatives: {},
      liquids: [],
      components: [],
      tools: [],
      gather: 0,
      work,
    });
    const refused = new Inventory(definitions);
    expect(refused.beginWork(plan(0))).toBeUndefined();
    expect(refused.hands.left ?? refused.hands.right).toBeUndefined();
    expect(new Inventory(definitions).beginWork(plan(gameMinutes(1)))?.work?.kind).toBe('craft');
  });

  it('names the first understocked component group instead of reporting allocation competition', () => {
    const { snapshot } = stock([{ type: 'rag' }, { type: 'wax' }]);
    const definition = recipe([
      [{ item: 'rag', count: 1 }],
      [
        { item: 'wax', count: 2 },
        { item: 'stick', count: 2 },
      ],
    ]);
    const result = planCraft(definition, snapshot, character);
    expect('missing' in result).toBe(true);
    if (!('missing' in result)) {
      throw new Error('understocked component group unexpectedly planned');
    }
    expect(result.missing.components).toEqual(requirementStatus(definition, snapshot, character).components);
  });
  it('bounds overlapping multi-quality provider work while retaining the cheapest disjoint components', () => {
    // Fixture tools: the pry bar alone provides two qualities, so the four-quality search overlaps.
    const Hammering = 'fixture_hammering';
    const Prying = 'fixture_prying';
    const Cutting = 'fixture_cutting';
    const Opening = 'fixture_opening';
    const { stack: _, ...toolTemplate } = [...registry.items.values()].find((item) => item.tool)!;
    const bagTemplate = [...registry.items.values()].find((item) => item.container && item.wearable)!;
    const fixtureTool = (id: string, qualities: Record<string, number>, stack?: number) => ({
      ...toolTemplate,
      id,
      ...(stack === undefined ? {} : { stack }),
      tool: { ...toolTemplate.tool!, qualities },
    });
    const tools = [
      fixtureTool('fixture_pry_bar', { [Hammering]: 1, [Prying]: 1 }, 4),
      fixtureTool('fixture_blade', { [Cutting]: 1 }),
      fixtureTool('fixture_opener', { [Opening]: 1 }),
    ];
    const types = tools.map(({ id }) => id);
    const span = Math.max(...tools.flatMap(({ size }) => size));
    const definition = {
      ...recipe(types.map((item) => [{ item, count: 1 }])),
      qualities: Object.assign({}, ...tools.map(({ tool }) => tool.qualities)) as RecipeDef['qualities'],
    };
    const stressRegistry = baseRegistryWith([
      {
        source: 'multi-quality.json',
        data: {
          recipes: [definition],
          items: [
            ...tools,
            {
              ...bagTemplate,
              id: 'fixture_bag',
              container: {
                wideReason: 'The crafting stress fixture needs one large pocket for disjoint placements.',
                pockets: [{ name: 'Fixture', grid: [200 * span, span], handlingSimSeconds: 0.5 }],
              },
            },
          ],
        },
      },
    ]);
    const inventory = new Inventory(stressRegistry);
    const bag = inventory.create('fixture_bag');
    expect(inventory.add(bag, { kind: 'worn' })).toBe(true);
    for (let i = 0; i < 199; i += 1) {
      const item = inventory.create(types[i % 3]!);
      item.condition = (i + 1) / 200;
      expect(
        inventory.add(item, {
          kind: 'pocket',
          owner: bag,
          pocket: 0,
          at: { x: i * span, y: 0, rotated: false },
        }),
      ).toBe(true);
    }
    const snapshot = bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory,
      position: [0, 0, 0],
      blockSize: 0.5,
      clock: BASE_CLOCK,
    })();
    const before = inventory.snapshotState();
    const counted = (qualities: RecipeDef['qualities'], classes = 1) => {
      let reads = 0;
      const countedReach = {
        ...snapshot,
        entries: snapshot.entries.map((entry) => {
          const seconds = entry.handlingTime + (Math.floor(Math.max(0, entry.item.uid - 2) / 3) % classes) * 0.1;
          return {
            ...entry,
            get handlingTime() {
              reads += 1;
              if (reads > 100_000) {
                throw new Error('Tool provider operation budget exceeded');
              }
              return seconds;
            },
          };
        }),
      };
      const result = planCraft({ ...definition, qualities }, countedReach, character);
      expect('plan' in result).toBe(true);
      if (!('plan' in result)) {
        throw new Error(result.missing.reason);
      }
      expect(result.plan.components.map(({ item }) => item.uid).sort((a, b) => a - b)).toEqual([2, 3, 4]);
      expect(
        result.plan.tools.every(({ item }) =>
          result.plan.components.every((component) => component.item.uid !== item.uid),
        ),
      ).toBe(true);
      return { ...result, reads };
    };
    // Independent control: even the old search completes this exact stock with one quality.
    const control = counted({ [Hammering]: 1 });
    const full = counted(definition.qualities);
    expect(full.plan.tools.map(({ quality }) => quality)).toEqual(Object.keys(definition.qualities).sort());
    expect(full.plan.tools.find(({ quality }) => quality === Hammering)!.item.uid).toBe(
      full.plan.tools.find(({ quality }) => quality === Prying)!.item.uid,
    );
    const fourClasses = counted(definition.qualities, 4);
    if (benchmarking) {
      process.stdout.write(
        `craft-tool-provider reads: one=${control.reads} four=${full.reads} four-class=${fourClasses.reads}\n`,
      );
    }
    expect(inventory.snapshotState()).toEqual(before);
    // Keeping only one representative per class would lose this feasible cheapest
    // allocation: reserving both cheap singleton tools avoids two retrievals.
    const varied = stock(
      [
        { type: 'fixture_pry_bar', time: 0.9 },
        { type: 'fixture_pry_bar', time: 0.9 },
        { type: 'fixture_pry_bar', count: 4, time: 1 },
      ],
      stressRegistry,
    );
    const cheapest = planCraft(
      recipe([[{ item: 'fixture_pry_bar', count: 2 }]], tools[0]!.tool.qualities),
      varied.snapshot,
      character,
    );
    expect(cheapest).toMatchObject({ plan: { components: [{ item: varied.items[2], count: 2 }] } });
  });

  it('finds the cheapest feasible alternative when two groups compete for the same rags', () => {
    const { inventory, snapshot, items } = stock([
      { type: 'rag', count: 2 },
      { type: 'wax', time: 0.1 },
      { type: 'stick', time: 2 },
    ]);
    const before = inventory.snapshotState();
    const definition = recipe([
      [
        { item: 'rag', count: 2 },
        { item: 'stick', count: 1 },
        { item: 'wax', count: 1 },
      ],
      [{ item: 'rag', count: 2 }],
    ]);
    const result = planCraft(definition, snapshot, character);
    expect('plan' in result && result.plan.components.map((component) => component.item)).toEqual([items[0], items[1]]);
    expect('plan' in result && result.plan.work).toBe(definition.timeGameMinutes);
    expect(inventory.snapshotState()).toEqual(before);
    // Editing returned plan records must not poison the derived per-reach result cache.
    if ('plan' in result) {
      result.plan.components[0]!.count = 99;
    }
    expect(planCraft(definition, snapshot, character)).toMatchObject({
      plan: { components: [{ count: 2 }, { count: 1 }] },
    });
  });

  it('honors a preferred alternative and refuses an impossible preference instead of falling back', () => {
    const { snapshot, items } = stock([{ type: 'rag', count: 2 }, { type: 'wax' }, { type: 'stick', time: 2 }]);
    const definition = recipe([
      [
        { item: 'rag', count: 2 },
        { item: 'wax', count: 1 },
        { item: 'stick', count: 1 },
      ],
      [{ item: 'rag', count: 2 }],
    ]);
    const preferred = planCraft(definition, snapshot, character, { prefer: { 0: { kind: 'item', item: 'stick' } } });
    expect('plan' in preferred && preferred.plan.components.map((component) => component.item)).toEqual([
      items[0],
      items[2],
    ]);
    const refused = planCraft(definition, snapshot, character, { prefer: { 0: { kind: 'item', item: 'rag' } } });
    expect('missing' in refused).toBe(true);
    if (!('missing' in refused)) {
      throw new Error('impossible preference unexpectedly fell back to another plan');
    }
    expect(refused.missing.components).toEqual(requirementStatus(definition, snapshot, character).components);
  });

  it('reserves a separate tool UID even when its type is also a component', () => {
    const definition = recipe([[{ item: 'hammer', count: 1 }]], { hammering: 1 });
    const single = stock([{ type: 'hammer' }]);
    expect('missing' in planCraft(definition, single.snapshot, character)).toBe(true);
    const spare = stock([
      { type: 'hammer', time: 0.1 },
      { type: 'hammer', time: 2 },
    ]);
    const result = planCraft(definition, spare.snapshot, character);
    expect(result).toMatchObject({
      plan: { components: [{ item: spare.items[0] }], tools: [{ item: spare.items[1], quality: 'hammering' }] },
    });
  });

  it('orders stacks by retrieval seconds, then size, condition, and UID', () => {
    const { snapshot, items } = stock([
      { type: 'rag', count: 3, condition: 0.1, time: 0.4 },
      { type: 'rag', count: 1, condition: 0.9, time: 0.5 },
      { type: 'rag', count: 2, condition: 0.1, time: 0.5 },
      { type: 'rag', count: 1, condition: 0.2, time: 0.5 },
      { type: 'rag', count: 1, condition: 0.2, time: 0.5 },
    ]);
    const result = planCraft(recipe([[{ item: 'rag', count: 6 }]]), snapshot, character);
    expect(
      'plan' in result && result.plan.components.map((component) => [component.item.uid, component.count]),
    ).toEqual([
      [items[0]!.uid, 3],
      [items[3]!.uid, 1],
      [items[4]!.uid, 1],
      [items[1]!.uid, 1],
    ]);
  });

  it('excludes a filled container from component stock', () => {
    const inventory = new Inventory(registry);
    const bag = inventory.create('school_backpack');
    expect(inventory.add(bag, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    expect(inventory.add(inventory.create('rag'), { kind: 'pocket', owner: bag, pocket: 0 })).toBe(true);
    const snapshot = bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory,
      position: [0, 0, 0],
      blockSize: 0.5,
      clock: BASE_CLOCK,
    })();
    expect(planCraft(recipe([[{ item: 'school_backpack', count: 1 }]]), snapshot, character)).toMatchObject({
      missing: { components: [{ alternatives: [{ item: 'school_backpack', needed: 1n, available: 0n }] }] },
    });
  });

  it('reports knowledge, skill gaps and the best usable quality level', () => {
    const { snapshot } = stock([{ type: 'hammer', condition: 0 }]);
    const definition = { ...recipe([[{ item: 'rag', count: 1 }]], { hammering: 1 }), skills: { mechanics: 2 } };
    expect(planCraft(definition, snapshot, { skills: { mechanics: 1 }, knownRecipes: new Set() })).toMatchObject({
      missing: {
        knowledge: true,
        skills: [{ skill: 'mechanics', required: 2, available: 1 }],
        qualities: [{ quality: 'hammering', required: 1, available: 0 }],
      },
    });
    const actor = { skills: { mechanics: 1 }, knownRecipes: new Set(['fixture']) };
    const result = planCraft(definition, snapshot, actor);
    expect('missing' in result).toBe(true);
    if ('missing' in result) {
      expect(result.refusal).toEqual(admissionRefusal(definition, snapshot, actor));
    }
  });

  it('shortens recipe work when a required skill level rises', () => {
    const { snapshot } = stock([{ type: 'rag' }]);
    const definition = { ...recipe([[{ item: 'rag', count: 1 }]]), skills: { crafting: 0 } };
    const novice = planCraft(definition, snapshot, { skills: { crafting: 0 }, knownRecipes: new Set(['fixture']) });
    const trained = planCraft(definition, snapshot, { skills: { crafting: 1 }, knownRecipes: new Set(['fixture']) });
    expect('plan' in novice && 'plan' in trained).toBe(true);
    if (!('plan' in novice && 'plan' in trained)) {
      throw new Error('Fixture craft was not plannable');
    }
    expect(trained.plan.work).toBeLessThan(novice.plan.work);
  });

  it('plans every base recipe under full stock from indexed reach snapshots', () => {
    const benchmarkRegistry = { ...registry, items: new Map(registry.items) };
    const entries = benchmarkEntries(registry);
    const baseBag = [...registry.items.values()].find((item) => item.container && item.wearable)!;
    const span = Math.max(...[...registry.items.values()].flatMap((def) => def.size));
    benchmarkRegistry.items.set('fixture_bag', {
      ...baseBag,
      id: 'fixture_bag',
      container: {
        pockets: [{ name: 'Benchmark', grid: [entries.length * span, span], handlingSimSeconds: simSeconds(0.5) }],
      },
    });
    const inventory = new Inventory(benchmarkRegistry);
    inventory.foodClock = () => 0;
    const bag = inventory.create('fixture_bag');
    expect(inventory.add(bag, { kind: 'worn' })).toBe(true);
    entries.forEach(({ type: itemType, count, contents }, entryIndex) => {
      const item = inventory.create(itemType, count);
      if (contents) {
        item.liquidContents = contents;
      }
      expect(
        inventory.add(item, {
          kind: 'pocket',
          owner: bag,
          pocket: 0,
          at: { x: entryIndex * span, y: 0, rotated: false },
        }),
      ).toBe(true);
    });
    const reachSnapshot = () =>
      bindReach({
        chestHeightMetres: FIXTURE_CHEST_METRES,
        inventory,
        position: [0, 0, 0],
        blockSize: 0.5,
        clock: BASE_CLOCK,
      })();
    const actor = new Character(benchmarkRegistry);
    actor.learnRecipes([...benchmarkRegistry.recipes.keys()]); // Isolate planning cost from reachable knowledge admission.
    const skillGates = new Map<string, number>();
    for (const definition of benchmarkRegistry.recipes.values()) {
      for (const [skill, required] of Object.entries(definition.skills)) {
        skillGates.set(skill, Math.max(skillGates.get(skill) ?? 0, required));
      }
    }
    for (const [skill, required] of skillGates) {
      while (actor.skills[skill]! < required) {
        actor.awardPractice(
          skill,
          practiceForNextLevel(benchmarkRegistry, actor.skills[skill]!),
          SKILL_LEVEL_LEGENDARY,
        );
      }
    } // Timings exercise successful plans, including skill-gated recipes.
    // The hottest fire there is, for the recipes that need one.
    const hottest = [...registry.furniture.values()].reduce((best, def) =>
      (def.heatSource?.level ?? 0) > (best.heatSource?.level ?? 0) ? def : best,
    );
    const fire = inventory.entities.add({ type: hottest.id, pos: [2, 0, 0], size: hottest.size, facing: 'n' })!;
    const fuel = [...registry.items.values()].find((def) => fitsFirebox(registry, hottest, def))!;
    const firebox = { kind: 'furniture', entity: fire, pocket: hottest.heatSource!.pocket } as const;
    expect(inventory.add(inventory.create(fuel.id), firebox) && lightFire(inventory, fire)).toBe(true);
    // Each workstation's recipes are planned with only that station placed, so any number of stations is in reach.
    const stations = [undefined, ...new Set([...registry.recipes.values()].flatMap((r) => r.workstation ?? []))];
    let items = 0;
    let indexMs = 0;
    const timings = stations.flatMap((station) => {
      const def = [...registry.furniture.values()].find((furniture) => furniture.workstation?.id === station);
      const placed =
        station === undefined
          ? undefined
          : inventory.entities.add({ type: def!.id, pos: [0, 0, -def!.size[2]], size: def!.size, facing: 'n' })!;
      const snapshot = reachSnapshot();
      expect(snapshot.entries).toHaveLength(entries.length + 1);
      const started = performance.now();
      const index = indexCraftReach(snapshot);
      indexMs += performance.now() - started;
      expect(indexCraftReach(snapshot)).toBe(index);
      items = snapshot.entries.length;
      const planned = [...registry.recipes.values()]
        .filter((definition) => definition.workstation === station)
        .map((definition) => {
          const began = performance.now();
          const result = planCraft(definition, snapshot, actor);
          const elapsedMs = performance.now() - began;
          expect('plan' in result ? '' : result.missing.reason, definition.id).toBe('');
          return { recipe: definition.id, elapsedMs };
        });
      if (placed) {
        inventory.entities.remove(placed);
      }
      return planned;
    });
    if (benchmarking) {
      process.stdout.write(`CRAFT_PLANNER_200 ${JSON.stringify({ items, indexMs, timings })}\n`);
    }
  });

  it('preserves exact bigint component totals above Number.MAX_SAFE_INTEGER in craft planning and escrow validation', () => {
    const maxSafe = Number.MAX_SAFE_INTEGER;
    const hugeRegistry = baseRegistryWith([
      {
        source: 'fixture-huge-craft.json',
        data: {
          items: [
            {
              id: 'fixture_huge_stock',
              workInProgress: false,
              name: 'Fixture huge stock',
              category: 'material',
              weight: 1,
              size: [1, 1],
              stack: maxSafe,
            },
            {
              id: 'fixture_huge_bundle',
              workInProgress: false,
              name: 'Fixture huge bundle',
              category: 'material',
              weight: 1,
              size: [1, 1],
              salvageTimeGameMinutes: 2,
              salvage: [
                { item: 'fixture_huge_stock', count: maxSafe },
                { item: 'fixture_huge_stock', count: 6 },
              ],
            },
          ],
          itemEconomy: [
            { id: 'fixture_huge_stock', usage: [], tiers: [], notLoot: true },
            { id: 'fixture_huge_bundle', usage: [], tiers: [], notLoot: true },
          ],
          recipes: [
            {
              id: 'fixture_make_huge_bundle',
              category: [...registry.recipeCategories.keys()][0]!,
              tags: [],
              searchTerms: [],
              result: { item: 'fixture_huge_bundle', count: 1 },
              timeGameMinutes: 5,
              skills: {},
              qualities: {},
              components: [
                [{ item: 'fixture_huge_stock', count: 1 }],
                [{ item: 'fixture_huge_stock', count: maxSafe }],
                [{ item: 'fixture_huge_stock', count: 4 }],
                [{ item: 'fixture_huge_stock', count: 1 }],
              ],
            },
          ],
        },
      },
    ]);
    const hugeRecipe = hugeRegistry.recipes.get('fixture_make_huge_bundle')!;
    const actor = { skills: {}, knownRecipes: new Set([hugeRecipe.id]) };
    const stageStacks = (secondCount: number) => {
      const inv = new Inventory(hugeRegistry);
      const first = inv.create('fixture_huge_stock', maxSafe);
      const second = inv.create('fixture_huge_stock', secondCount);
      expect(inv.add(first, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
      expect(inv.add(second, { kind: 'pile', pos: [1, 0, 0] })).toBe(true);
      const snapshot = bindReach({
        chestHeightMetres: FIXTURE_CHEST_METRES,
        inventory: inv,
        position: [0, 0, 0],
        blockSize: 0.5,
        clock: BASE_CLOCK,
      })();
      return { inv, result: planCraft(hugeRecipe, snapshot, actor) };
    };

    // In IEEE-754 number arithmetic, (((1 + M) + 4) + 1) rounds down to M + 5; exact planning must reject M + 5.
    const shortPlan = stageStacks(5).result;
    expect('missing' in shortPlan).toBe(true);

    const exact = stageStacks(6);
    expect('plan' in exact.result).toBe(true);
    if (!('plan' in exact.result)) {
      return;
    }
    expect(exact.result.plan.components.map(({ count }) => count).sort((a, b) => a - b)).toEqual([6, maxSafe]);

    // Start the accepted plan through its owner, snapshot it, and verify restoration rejects a 1-unit shortage.
    const wip = exact.inv.beginWork(exact.result.plan);
    expect(wip?.work?.kind).toBe('craft');
    const acceptedSnapshot = structuredClone(exact.inv.snapshotState());
    expect(() => Inventory.restoreState(hugeRegistry, acceptedSnapshot)).not.toThrow();

    const shortedSnapshot = structuredClone(acceptedSnapshot);
    const heldWip = shortedSnapshot.hands.right ?? shortedSnapshot.hands.left;
    expect(heldWip?.work?.kind).toBe('craft');
    const smallerStack = heldWip!.work!.components.find((component) => component.count === 6);
    expect(smallerStack).toBeDefined();
    smallerStack!.count = 5;
    expect(() => Inventory.restoreState(hugeRegistry, shortedSnapshot)).toThrow('Craft inputs do not match recipe');
  });

  it('preserves exact bigint totals when scaling facing-block runs in planning and escrow validation', () => {
    const maxSafe = Number.MAX_SAFE_INTEGER;
    const baseFacingRecipe = [...registry.recipes.values()].find((entry) => entry.facingBlocks !== undefined);
    expect(baseFacingRecipe).toBeDefined();
    const runRegistry = baseRegistryWith([
      {
        source: 'fixture-huge-run-craft.json',
        data: {
          items: [
            {
              id: 'fixture_run_stock',
              workInProgress: false,
              name: 'Fixture run stock',
              category: 'material',
              weight: 1,
              size: [1, 1],
              stack: maxSafe,
            },
          ],
          itemEconomy: [{ id: 'fixture_run_stock', usage: [], tiers: [], notLoot: true }],
          recipes: [
            {
              id: 'fixture_make_huge_run',
              category: [...registry.recipeCategories.keys()][0]!,
              tags: [],
              searchTerms: [],
              placementReviewOrder: baseFacingRecipe!.placementReviewOrder,
              result: baseFacingRecipe!.result,
              facingBlocks: baseFacingRecipe!.facingBlocks,
              timeGameMinutes: 5,
              skills: {},
              qualities: {},
              components: [[{ item: 'fixture_run_stock', count: maxSafe }]],
            },
          ],
        },
      },
    ]);
    const runRecipe = runRegistry.recipes.get('fixture_make_huge_run')!;
    const runDestination = {
      kind: 'run' as const,
      pos: [0, 0, 0] as [number, number, number],
      axis: 'x' as const,
      length: 3,
    };
    const scaledRecipe = recipeForDestination(runRecipe, runDestination);
    const actor = { skills: {}, knownRecipes: new Set([runRecipe.id]) };
    const stageRun = (thirdCount: number) => {
      const inv = new Inventory(runRegistry);
      expect(inv.add(inv.create('fixture_run_stock', maxSafe), { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
      expect(inv.add(inv.create('fixture_run_stock', maxSafe), { kind: 'pile', pos: [1, 0, 0] })).toBe(true);
      expect(inv.add(inv.create('fixture_run_stock', thirdCount), { kind: 'pile', pos: [-1, 0, 0] })).toBe(true);
      const snapshot = bindReach({
        chestHeightMetres: FIXTURE_CHEST_METRES,
        inventory: inv,
        position: [0, 0, 0],
        blockSize: 0.5,
        clock: BASE_CLOCK,
      })();
      return { inv, result: planCraft(scaledRecipe, snapshot, actor) };
    };

    // 3 * M is 27021597764222973, whereas float multiplication rounds down to 27021597764222972 (3 * M - 1).
    const shortage = stageRun(maxSafe - 1).result;
    expect('missing' in shortage).toBe(true);
    if ('missing' in shortage) {
      expect(shortage.missing.components[0]?.alternatives[0]).toMatchObject({
        kind: 'item',
        item: 'fixture_run_stock',
        needed: 27021597764222973n,
        available: 27021597764222972n,
      });
      expect(shortage.refusal.reason).toContain('27021597764222973');
      expect(shortage.refusal.reason).toContain('27021597764222972');
    }

    const exact = stageRun(maxSafe);
    expect('plan' in exact.result).toBe(true);
    if (!('plan' in exact.result)) {
      return;
    }
    const wip = exact.inv.beginWork({ ...exact.result.plan, destination: runDestination });
    expect(wip?.work?.kind).toBe('craft');
    const acceptedSnapshot = structuredClone(exact.inv.snapshotState());
    expect(() => Inventory.restoreState(runRegistry, acceptedSnapshot)).not.toThrow();

    const shortedSnapshot = structuredClone(acceptedSnapshot);
    const heldWip = shortedSnapshot.hands.right ?? shortedSnapshot.hands.left;
    expect(heldWip?.work?.kind).toBe('craft');
    heldWip!.work!.components[0]!.count = maxSafe - 1;
    expect(() => Inventory.restoreState(runRegistry, shortedSnapshot)).toThrow('Craft inputs do not match recipe');
  });

  it('rejects aggregate liquid draws exceeding Number.MAX_SAFE_INTEGER per unit before selecting alternatives', () => {
    const perCell = 2 ** 51 - 1;
    const baseFacingRecipe = [...registry.recipes.values()].find((entry) => entry.facingBlocks !== undefined);
    expect(baseFacingRecipe).toBeDefined();
    const liquidRunRegistry = baseRegistryWith([
      {
        source: 'fixture-huge-liquid-run.json',
        data: {
          liquids: [{ id: 'fixture_water', name: 'Fixture water', densityGramsPerMillilitre: 1 }],
          items: [
            {
              id: 'fixture_solid_alt',
              workInProgress: false,
              name: 'Fixture solid alt',
              category: 'material',
              weight: 1,
              size: [1, 1],
              stack: 16,
            },
            {
              id: 'fixture_huge_tank',
              workInProgress: false,
              name: 'Fixture huge tank',
              category: 'tool',
              weight: 1,
              size: [1, 1],
              vessel: {
                capacityMicrolitres: Number.MAX_SAFE_INTEGER,
                accepts: ['fixture_water'],
                initialContents: {
                  kind: 'filled',
                  liquid: 'fixture_water',
                  volumeMicrolitres: Number.MAX_SAFE_INTEGER,
                },
              },
            },
          ],
          itemEconomy: [
            { id: 'fixture_solid_alt', usage: [], tiers: [], notLoot: true },
            { id: 'fixture_huge_tank', usage: [], tiers: [], notLoot: true },
          ],
          recipes: [
            {
              id: 'fixture_liquid_run',
              category: [...registry.recipeCategories.keys()][0]!,
              tags: [],
              searchTerms: [],
              placementReviewOrder: baseFacingRecipe!.placementReviewOrder,
              result: baseFacingRecipe!.result,
              facingBlocks: baseFacingRecipe!.facingBlocks,
              timeGameMinutes: 5,
              skills: {},
              qualities: {},
              components: [
                [{ liquid: 'fixture_water', volumeMicrolitres: perCell }],
                [
                  { liquid: 'fixture_water', volumeMicrolitres: perCell },
                  { item: 'fixture_solid_alt', count: 1 },
                ],
              ],
            },
          ],
        },
      },
    ]);
    const runRecipe = liquidRunRegistry.recipes.get('fixture_liquid_run')!;
    const runDestination = {
      kind: 'run' as const,
      pos: [0, 0, 0] as [number, number, number],
      axis: 'x' as const,
      length: 3,
    };
    const scaledRecipe = recipeForDestination(runRecipe, runDestination);
    const inv = new Inventory(liquidRunRegistry);
    expect(inv.add(inv.create('fixture_huge_tank'), { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    expect(inv.add(inv.create('fixture_huge_tank'), { kind: 'pile', pos: [1, 0, 0] })).toBe(true);
    expect(inv.add(inv.create('fixture_solid_alt', 3), { kind: 'pile', pos: [-1, 0, 0] })).toBe(true);
    const snapshot = bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory: inv,
      position: [0, 0, 0],
      blockSize: 0.5,
      clock: BASE_CLOCK,
    })();
    const actor = { skills: {}, knownRecipes: new Set([runRecipe.id]) };

    const automatic = planCraft(scaledRecipe, snapshot, actor);
    expect('plan' in automatic).toBe(true);
    if (!('plan' in automatic)) {
      return;
    }
    expect(automatic.plan.selectedAlternatives[1]).toEqual({ kind: 'item', item: 'fixture_solid_alt' });
    const wip = inv.beginWork({ ...automatic.plan, destination: runDestination });
    expect(wip?.work?.kind).toBe('craft');

    const forcedLiquid = planCraft(scaledRecipe, snapshot, actor, {
      prefer: { 1: { kind: 'liquid', liquid: 'fixture_water' } },
    });
    expect('missing' in forcedLiquid).toBe(true);
  });

  it('plans and validates craft escrow iteratively for 12,000 single-option component groups', () => {
    const groupCount = 12_000;
    const deepRegistry = baseRegistryWith([
      {
        source: 'fixture-deep-craft-groups.json',
        data: {
          items: [
            {
              id: 'fixture_deep_group_part',
              workInProgress: false,
              name: 'Fixture deep group part',
              category: 'material',
              weight: 1,
              size: [1, 1],
              stack: groupCount,
            },
            {
              id: 'fixture_deep_group_result',
              workInProgress: false,
              name: 'Fixture deep group result',
              category: 'material',
              weight: 10,
              size: [1, 2],
            },
          ],
          itemEconomy: [
            { id: 'fixture_deep_group_part', usage: [], tiers: [], notLoot: true },
            { id: 'fixture_deep_group_result', usage: [], tiers: [], notLoot: true },
          ],
          recipes: [
            {
              id: 'fixture_make_deep_group_result',
              category: [...registry.recipeCategories.keys()][0]!,
              tags: [],
              searchTerms: [],
              result: { item: 'fixture_deep_group_result', count: 1 },
              timeGameMinutes: 5,
              skills: {},
              qualities: {},
              components: Array.from({ length: groupCount }, () => [{ item: 'fixture_deep_group_part', count: 1 }]),
            },
          ],
        },
      },
    ]);
    const deepRecipe = deepRegistry.recipes.get('fixture_make_deep_group_result')!;
    const inv = new Inventory(deepRegistry);
    expect(inv.add(inv.create('fixture_deep_group_part', groupCount), { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
    const snapshot = bindReach({
      chestHeightMetres: FIXTURE_CHEST_METRES,
      inventory: inv,
      position: [0, 0, 0],
      blockSize: 0.5,
      clock: BASE_CLOCK,
    })();
    const actor = { skills: {}, knownRecipes: new Set([deepRecipe.id]) };

    const planned = planCraft(deepRecipe, snapshot, actor);
    expect('plan' in planned).toBe(true);
    if (!('plan' in planned)) {
      return;
    }
    const wip = inv.beginWork(planned.plan);
    expect(wip?.work?.kind).toBe('craft');
    const saved = structuredClone(inv.snapshotState());
    expect(() => Inventory.restoreState(deepRegistry, saved)).not.toThrow();
  });
});
