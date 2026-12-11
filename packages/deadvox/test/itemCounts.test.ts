import { craftActionHooks } from '@skelly/engine/internal/core/craftWork.ts';
import { ItemFactory, restoreItem, snapshotItem } from '@skelly/engine/internal/core/items.ts';
import { simSeconds } from '@skelly/engine/internal/core/time.ts';
import { Inventory, planCraft } from '@skelly/engine/inventory';
import { bindReach, Character } from '@skelly/engine/sim';
import { expect, it } from 'vitest';
import { baseRegistryWith } from './baseRegistry.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { buildFixtureRegistry } from './economyFixtures.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';

const built = buildFixtureRegistry([
  {
    source: 'fixture-item-counts.json',
    data: {
      items: [
        { id: 'count_single', name: 'Single', category: 'tool', weight: 1, size: [1, 1] },
        {
          id: 'count_stack',
          name: 'Stack',
          category: 'material',
          weight: 1,
          size: [1, 1],
          stack: 3,
          stockpileStack: 7,
        },
        {
          id: 'count_store',
          name: 'Store',
          category: 'bag',
          weight: 1,
          size: [1, 1],
          container: { stockpile: true, maxCount: 20, pockets: [{ layout: 'pile', handlingSimSeconds: 0 }] },
        },
      ],
      recipes: [
        {
          id: 'count_recipe',
          category: 'fixture_category',
          result: { item: 'count_single', count: 5 },
          timeGameMinutes: 1,
          skills: {},
          qualities: {},
          components: [[{ item: 'count_stack', count: 5 }]],
        },
      ],
    },
  },
]);
if (built.issues.length > 0) {
  throw new Error(JSON.stringify(built.issues));
}
const { registry } = built;

it.each([
  ['count_single', false, 1],
  ['count_stack', false, 3],
  ['count_stack', true, 7],
] as const)('creation and restore enforce the %s limit with stockpile=%s', (type, stockpile, limit) => {
  const factory = new ItemFactory();
  const item = factory.create(registry, type, limit, { stockpile });
  expect(restoreItem(registry, snapshotItem(item), stockpile).count).toBe(limit);
  expect(() => factory.create(registry, type, limit + 1, { stockpile })).toThrow();
  expect(() => restoreItem(registry, { ...snapshotItem(item), count: limit + 1 }, stockpile)).toThrow();
});

it.each([0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY])('refuses non-positive or non-integer count %s', (count) => {
  const factory = new ItemFactory();
  const item = factory.create(registry, 'count_stack');
  expect(() => factory.create(registry, item.type, count)).toThrow();
  expect(() => restoreItem(registry, { ...snapshotItem(item), count })).toThrow();
  expect(() => factory.createMany(registry, item.type, count)).toThrow();
});

it.each(['count_single', 'count_stack'])('bulk creation conserves %s as distinct, bounded instances', (type) => {
  const factory = new ItemFactory();
  const quantity = 8;
  const items = factory.createMany(registry, type, quantity, { condition: 0.4 });
  expect(items.reduce((sum, item) => sum + item.count, 0)).toBe(quantity);
  expect(new Set(items.map(({ uid }) => uid)).size).toBe(items.length);
  expect(items.every(({ condition }) => condition === 0.4)).toBe(true);
  for (const item of items) {
    expect(() => restoreItem(registry, snapshotItem(item))).not.toThrow();
  }
});

/** The fixture items over base content, whose inventory rules a whole inventory needs to project and restore. */
const withBase = () =>
  baseRegistryWith([
    {
      source: 'fixture-count-craft.json',
      data: {
        items: [...registry.items.values()],
        recipes: [...registry.recipes.values()],
      },
    },
  ]);

it('splits stockpile inputs and bulk craft results without losing a refused finish', () => {
  const content = withBase();
  const character = new Character(content);
  character.learnRecipes(['count_recipe']);
  const inventory = new Inventory(content, undefined, undefined, character);
  const owner = inventory.create('count_store');
  expect(inventory.add(owner, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
  const stock = inventory.factory.create(content, 'count_stack', 7, { stockpile: true });
  expect(inventory.add(stock, { kind: 'pocket', owner, pocket: 0 })).toBe(true);
  const reach = bindReach({
    inventory,
    position: [0, 0, 0],
    chestHeightMetres: FIXTURE_CHEST_METRES,
    blockSize: 0.5,
    clock: BASE_CLOCK,
  });
  const hooks = craftActionHooks(inventory, character, reach, { feet: () => [0, 0, 0], calendar: () => 0 });
  const recipe = content.recipes.get('count_recipe')!;
  const result = planCraft(recipe, reach(), character);
  if (!('plan' in result)) {
    throw new Error(JSON.stringify(result));
  }
  const uid = hooks.begin(result.plan)!;
  expect(uid).toBeDefined();
  const work = inventory.itemByUid(uid)!;
  expect(
    inventory
      .project()
      .itemByUid(uid)
      ?.work?.components.reduce((sum, item) => sum + item.count, 0),
  ).toBe(5);
  expect(hooks.advance(uid, simSeconds(work.work!.duration))).toBe(true);
  inventory.landing = () => undefined;
  expect(() => hooks.finish(uid)).toThrow();
  expect(inventory.itemByUid(uid)).toBe(work);
  expect([...inventory.items()].some(({ item }) => item.type === 'count_single')).toBe(false);
  inventory.landing = (pos) => pos;
  expect(hooks.finish(uid)).toBeUndefined();
  const outputs = [...inventory.items()].filter(({ item }) => item.type === 'count_single');
  expect(outputs.reduce((sum, { item }) => sum + item.count, 0)).toBe(recipe.result.count);
  expect(inventory.hands.right?.type).toBe('count_single');
  expect(stock.count).toBe(2);
  expect(() => inventory.project()).not.toThrow();
});

it('projects larger material stacks only inside their stockpile owner', () => {
  const content = withBase();
  const inventory = new Inventory(content);
  const owner = inventory.create('count_store');
  expect(inventory.add(owner, { kind: 'pile', pos: [0, 0, 0] })).toBe(true);
  const stock = inventory.factory.create(content, 'count_stack', 7, { stockpile: true });
  expect(inventory.add(stock, { kind: 'pocket', owner, pocket: 0 })).toBe(true);
  expect(inventory.project().itemByUid(stock.uid)?.count).toBe(stock.count);
  const saved = structuredClone(inventory.snapshotState());
  const [stored] = saved.piles[0]!.items[0]!.item.pockets![0]!.splice(0);
  saved.hands.right = stored!.item;
  expect(() => Inventory.restoreState(content, saved)).toThrow('within its stack limit');
});
