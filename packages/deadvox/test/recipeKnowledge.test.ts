import { bookReadingHooks } from '@skelly/engine/internal/core/bookReading.ts';
import { SKILL_LEVEL_LEGENDARY } from '@skelly/engine/internal/core/skillLevels.ts';
import { Inventory } from '@skelly/engine/inventory';
import { Character, practiceForNextLevel } from '@skelly/engine/sim';
import { expect, it } from 'vitest';
import { buildFixtureRegistry } from './economyFixtures.ts';

const SKILL = 'fixture_skill';

const fixture = (skill = 'crafting', level = 2, taughtRecipe = 'fixture_recipe', includeRecipe = true) =>
  buildFixtureRegistry([
    {
      source: 'recipe-knowledge-fixture.json',
      data: {
        skillProgression: [{ id: 'fixture_progression', capability: 'progression', practicePerLevel: 10 }],
        skills: [
          { id: 'fixture_skill', capability: 'crafting', name: 'Fixture skill', training: { craftingTierOffset: 1 } },
        ],
        items: [
          {
            id: 'fixture_result',
            name: 'Fixture result',
            category: 'material',
            weight: 1,
            size: [1, 1],
            disassembly: {
              timeGameMinutes: 1,
              skill: 'crafting',
              yields: [{ item: 'fixture_material_item', count: 1, fractions: [0.5, 1], rounding: 'floor' }],
            },
          },
          { id: 'fixture_material_item', name: 'Fixture material', category: 'material', weight: 1, size: [1, 1] },
          {
            id: 'fixture_book',
            name: 'Fixture book',
            category: 'book',
            weight: 1,
            size: [1, 1],
            ...(includeRecipe
              ? { book: { title: 'Fixture book', recipes: [taughtRecipe], readingGameMinutes: 1 } }
              : {}),
          },
        ],
        recipes: includeRecipe
          ? [
              {
                id: 'fixture_recipe',
                result: { item: 'fixture_result', count: 1 },
                timeGameMinutes: 1,
                skills: {},
                qualities: {},
                components: [[{ item: 'fixture_material_item', count: 1 }]],
                skillUnlock: { skill, level },
              },
            ]
          : [],
      },
    },
  ]);

const make = () => {
  const { registry, issues } = fixture();
  if (issues.length > 0) {
    throw new Error(JSON.stringify(issues));
  }
  return { registry, character: new Character(registry) };
};

it('refreshes cached knowledge at the practice unlock threshold and retains it through save round-trip', () => {
  const { registry, character } = make();
  expect(character.knownRecipes.has('fixture_recipe')).toBe(false);
  character.awardPractice('fixture_skill', practiceForNextLevel(registry, 0));
  expect(character.knownRecipes.has('fixture_recipe')).toBe(false);
  character.awardPractice('fixture_skill', practiceForNextLevel(registry, 1));
  expect(character.knownRecipes.has('fixture_recipe')).toBe(true);
  const saved = JSON.parse(JSON.stringify(character.snapshotState()));
  const restored = Character.restoreState(registry, saved);
  expect(restored.knownRecipes.has('fixture_recipe')).toBe(true);
});

it('learns the same recipe from a book below its skill threshold', () => {
  const { registry, character } = make();
  const inventory = new Inventory(registry);
  const book = inventory.create('fixture_book');
  expect(inventory.add(book, { kind: 'hand', side: 'right' })).toBe(true);
  const hooks = bookReadingHooks(inventory, character, () => undefined);
  expect(hooks.validate(book.uid)).toBeUndefined();
  hooks.finish(book.uid);
  expect(character.skills.fixture_skill).toBe(0);
  expect(character.knownRecipes.has('fixture_recipe')).toBe(true);
  const restored = Character.restoreState(registry, JSON.parse(JSON.stringify(character.snapshotState())));
  expect(restored.skills.fixture_skill).toBe(0);
  expect(restored.knownRecipes.has('fixture_recipe')).toBe(true);
});

it('derives an added recipe after restore without another level-up', () => {
  const saving = fixture('crafting', 2, 'fixture_recipe', false);
  const running = fixture();
  expect(saving.issues).toEqual([]);
  expect(running.issues).toEqual([]);
  expect(saving.registry.recipes.has('fixture_recipe')).toBe(false);
  const character = new Character(saving.registry);
  character.initializeProgression({ [SKILL]: 5 }, []);
  const restored = Character.restoreState(running.registry, JSON.parse(JSON.stringify(character.snapshotState())));
  expect(restored.skills.fixture_skill).toBe(5);
  expect(restored.knownRecipes.has('fixture_recipe')).toBe(true);
});

it('keeps below-level recipes unknown across restore', () => {
  const { registry, character } = make();
  character.initializeProgression({ [SKILL]: 1 }, []);
  expect(Character.restoreState(registry, character.snapshotState()).knownRecipes.has('fixture_recipe')).toBe(false);
});

it.each([false, true])(
  'retains only acquired knowledge when a restored unlock level rises: explicit=%s',
  (explicit) => {
    const { character } = make();
    character.initializeProgression({ [SKILL]: 2 }, explicit ? ['fixture_recipe'] : []);
    expect(character.knownRecipes.has('fixture_recipe')).toBe(true);
    const running = fixture('crafting', 3);
    expect(running.issues).toEqual([]);
    const restored = Character.restoreState(running.registry, JSON.parse(JSON.stringify(character.snapshotState())));
    expect(restored.skills.fixture_skill).toBe(character.skills.fixture_skill);
    expect(restored.knownRecipes.has('fixture_recipe')).toBe(explicit);
  },
);

it('saves only explicitly acquired recipes, including explicit learning while level-qualified', () => {
  const { character } = make();
  character.initializeProgression({ [SKILL]: 2 }, []);
  expect(character.knownRecipes.has('fixture_recipe')).toBe(true);
  expect(character.snapshotState()).toMatchObject({ learnedRecipes: [] });
  expect(character.snapshotState()).not.toHaveProperty('knownRecipes');
  character.learnRecipes(['fixture_recipe']);
  expect(character.snapshotState()).toMatchObject({ learnedRecipes: ['fixture_recipe'] });
});

it('learns level-zero unlocks on creation and crossed unlocks in a multi-level award', () => {
  const { registry, issues } = fixture('crafting', 0);
  expect(issues).toEqual([]);
  expect(new Character(registry).knownRecipes.has('fixture_recipe')).toBe(true);
  const runtime = make();
  runtime.character.awardPractice(
    'fixture_skill',
    practiceForNextLevel(runtime.registry, 0) +
      practiceForNextLevel(runtime.registry, 1) +
      practiceForNextLevel(runtime.registry, 2),
  );
  expect(runtime.character.knownRecipes.has('fixture_recipe')).toBe(true);
});

it('rejects unknown unlock roles, missing taught recipes, and out-of-range unlock levels', () => {
  expect(fixture('missing_role').issues.some((issue) => issue.path === 'recipes[0].skillUnlock.skill')).toBe(true);
  expect(fixture('crafting', 2, 'missing_recipe').issues.some((issue) => issue.message.includes('no recipe'))).toBe(
    true,
  );
  for (const level of [-1, 0.5, SKILL_LEVEL_LEGENDARY + 1]) {
    expect(fixture('crafting', level).issues.length).toBeGreaterThan(0);
  }
  expect(fixture('crafting', SKILL_LEVEL_LEGENDARY).issues).toEqual([]);
});
