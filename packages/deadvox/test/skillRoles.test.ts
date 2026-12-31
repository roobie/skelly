import { buildRegistry, type Registry, requiredContentIssues } from '@skelly/engine/content';
import { craftActionHooks } from '@skelly/engine/internal/core/craftWork.ts';
import { planDisassembly } from '@skelly/engine/internal/core/disassembly.ts';
import type { ContentFile } from '@skelly/engine/internal/core/schema.ts';
import { SKILL_LEVEL_MAX, SKILL_LEVEL_MIN } from '@skelly/engine/internal/core/skillLevels.ts';
import { firearmSteadinessSkill } from '@skelly/engine/internal/core/skillTraining.ts';
import { CraftCommands, HandlingQueue, Inventory, planCraft, requirementStatus } from '@skelly/engine/inventory';
import { bindReach, Character, practiceForNextLevel, pryPlan } from '@skelly/engine/sim';
import { expect, it } from 'vitest';
import { baseSources } from '../src/product/content.ts';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';
import {
  fixtureCraftingSkill,
  fixtureMechanicsSkill,
  fixtureRoleItemsSource,
  fixtureSkillsSource,
} from './fixtures/roleContent.ts';
import { fixtureScenarioSources } from './fixtures/scenario.ts';
import { Simulation } from './simulationFixture.ts';
import { advance, createRuntime } from './snapshotTestSupport.ts';
import { sweepGroup } from './sweeps.ts';

const roleRecipe = {
  id: 'fixture_role_recipe',
  category: 'fixture_category',
  tags: [],
  searchTerms: [],
  result: { item: 'wax', count: 1 },
  timeGameMinutes: 1,
  skills: { crafting: 2 },
  skillUnlock: { skill: 'crafting', level: 2 },
  qualities: {},
  components: [[{ item: 'wax', count: 1 }]],
};

// biome-ignore-start lint/suspicious/noMisplacedAssertion: shared completion assertions run only inside the role tests.
const expectCompleteRecipe = (inventory: Inventory, character: Character) => {
  const sim = new Simulation({ seed: 1 });
  const queue = new HandlingQueue(inventory);
  const position: [number, number, number] = [0, 0, 0];
  const reach = bindReach({
    chestHeightMetres: FIXTURE_CHEST_METRES,
    inventory,
    position,
    blockSize: 0.5,
    clock: BASE_CLOCK,
  });
  sim.actions.craft = craftActionHooks(inventory, character, reach, {
    feet: () => position,
    calendar: () => sim.calendar,
  });
  const commands = new CraftCommands({ inventory, character, sim, queue, reach });
  expect(inventory.move(inventory.hands.right!, { kind: 'pile', pos: position }).ok).toBe(true);
  expect(commands.start(roleRecipe.id)).toBeUndefined();
  const work = inventory.hands.right!.work!;
  expect(work).toBeDefined();
  sim.scheduler.advance(Math.ceil(work.duration / sim.clock.ratio) + 1);
  expect(inventory.hands.right!.type).toBe(roleRecipe.result.item);
};
// biome-ignore-end lint/suspicious/noMisplacedAssertion: shared completion assertions.

// This alternative stack omits theme features with explicit skill-id dependencies. Recovery and
// door-forcing rows stay in: their role fields need no provider, which is the rule under test below.
const sourcesWithoutSkills = () =>
  baseSources.map(({ source, data }) => {
    const file = data as ContentFile;
    return {
      source,
      data: {
        ...file,
        skills: undefined,
        skillProgression: undefined,
        starts: file.starts?.map((start) => ({ ...start, skills: {} })),
        layouts: file.layouts?.map((layout) => ({
          ...layout,
          showroom: layout.showroom && {
            ...layout.showroom,
            slots: layout.showroom.slots.map((slot) => ({
              ...slot,
              items: slot.items?.map((item) => ({ ...item, craftedLiquids: undefined })),
            })),
          },
        })),
      },
    };
  });

// Builds the whole bundled stack and runs a session, so it runs only in the manual slow-test workflow.
sweepGroup('validates and runs an alternative stack with no skills or progression provider', () => {
  it('validates and runs an alternative stack with no skills or progression provider', () => {
    const { registry, issues } = buildRegistry(sourcesWithoutSkills());
    expect(issues).toEqual([]);
    expect(requiredContentIssues(registry)).toEqual([]);
    expect(registry.skills.size).toBe(0);
    const runtime = createRuntime(undefined, false, undefined, { registry });
    advance(runtime, 1);
    expect(runtime.session.character.snapshotState().skills).toEqual({});
  });
});

// The role cases below build on the fixture stack; they name their providers in fixture sources.
const fixtureRoleBase = () => [...fixtureScenarioSources(), fixtureRoleItemsSource()];

// The role cases run once for a role a mechanism names and once for one that only recipes name.
const RECIPE_ROLES = ['crafting', 'metalworking'] as const;

const roleRecipeFor = (role: string) => ({
  ...roleRecipe,
  skills: { [role]: roleRecipe.skills.crafting },
  skillUnlock: { ...roleRecipe.skillUnlock, skill: role },
});

it.each(RECIPE_ROLES)('a %s recipe without a provider adds neither a skill gate nor an unlock requirement', (role) => {
  const { registry, issues } = buildRegistry([
    ...fixtureRoleBase(),
    { source: 'fixture-role', data: { recipes: [roleRecipeFor(role)] } },
  ]);
  expect(issues).toEqual([]);
  const character = new Character(registry);
  const inventory = new Inventory(registry, undefined, undefined, character);
  expect(inventory.add(inventory.create('wax'), { kind: 'hand', side: 'right' })).toBe(true);
  const snapshot = bindReach({
    chestHeightMetres: FIXTURE_CHEST_METRES,
    inventory,
    position: [0, 0, 0],
    blockSize: 0.5,
    clock: BASE_CLOCK,
  })();
  const recipe = registry.recipes.get(roleRecipe.id)!;
  expect(character.knownRecipes.has(recipe.id)).toBe(true);
  expect(requirementStatus(recipe, snapshot, character).skills).toEqual([]);
  expect(planCraft(recipe, snapshot, character)).toHaveProperty('plan');
  // Completion with no provider must award no practice to any loaded skill, so the map is unchanged.
  const practiceBefore = structuredClone(character.snapshotState().practice);
  expectCompleteRecipe(inventory, character);
  expect(character.snapshotState().practice).toEqual(practiceBefore);
});

it.each(RECIPE_ROLES)('%s recipe gates and unlocks follow a renamed provider, not the role as an id', (role) => {
  const provider = { ...fixtureCraftingSkill, capability: role, id: 'fixture_provider' };
  const { registry, issues } = buildRegistry([
    ...fixtureRoleBase(),
    fixtureSkillsSource([provider]),
    { source: 'fixture-role', data: { recipes: [roleRecipeFor(role)] } },
  ]);
  expect(issues).toEqual([]);
  const character = new Character(registry);
  const inventory = new Inventory(registry, undefined, undefined, character);
  expect(inventory.add(inventory.create('wax'), { kind: 'hand', side: 'right' })).toBe(true);
  const snapshot = bindReach({
    chestHeightMetres: FIXTURE_CHEST_METRES,
    inventory,
    position: [0, 0, 0],
    blockSize: 0.5,
    clock: BASE_CLOCK,
  })();
  const recipe = registry.recipes.get(roleRecipe.id)!;
  expect(character.knownRecipes.has(recipe.id)).toBe(false);
  expect(requirementStatus(recipe, snapshot, character).skills).toEqual([
    { skill: provider.id, required: 2, available: 0 },
  ]);
  expect(planCraft(recipe, snapshot, character)).toHaveProperty('missing');
  for (let level = 0; level < roleRecipe.skillUnlock.level; level += 1) {
    character.awardPractice(provider.id, practiceForNextLevel(registry, level));
  }
  expect(character.knownRecipes.has(recipe.id)).toBe(true);
  expect(planCraft(recipe, snapshot, character)).toHaveProperty('plan');
  const practice = character.practice[provider.id]!;
  expectCompleteRecipe(inventory, character);
  expect(character.practice[provider.id]).toBeGreaterThan(practice);
  expect(character.skills).not.toHaveProperty(role);
});

it.each(['mechanics', 'metalworking'])('rejects unrelated providers of the %s role with the role named', (role) => {
  const provider = (id: string) => ({
    source: id,
    data: { skills: [{ id, name: id, capability: role, training: { craftingTierOffset: 1 } }] },
  });
  const { issues } = buildRegistry([provider('first'), provider('second')]);
  expect(
    issues.some(
      ({ message }) =>
        message.includes('competing claimants') &&
        message.includes(`"${role}"`) &&
        message.includes('first') &&
        message.includes('second'),
    ),
  ).toBe(true);
});

// The crafting role's case is in content.test.ts, against the shipped skill file.
it.each(['mechanics', 'metalworking'])('rejects a %s provider without a crafting tier offset', (role) => {
  const { issues } = buildRegistry([
    fixtureSkillsSource([{ ...fixtureCraftingSkill, capability: role, training: {} }]),
  ]);
  expect(issues.some(({ message }) => message.includes('missing a training activity'))).toBe(true);
});

it('admits firearms without a long-gun steadiness provider', () => {
  const { registry, issues } = buildRegistry([...fixtureRoleBase(), fixtureSkillsSource()]);
  expect(issues).toEqual([]);
  const longGun = [...registry.items.values()].find((item) => item.firearm && item.twoHanded);
  expect(longGun).toBeDefined();
  expect(firearmSteadinessSkill(registry, longGun)).toBeUndefined();
});

// The first door some carried-or-carriable tool can force, found by property so no shipped row is pinned.
const forcingCase = (registry: Registry) => {
  for (const furniture of registry.furniture.values()) {
    for (const [method, tuning] of Object.entries(furniture.door?.methods ?? {})) {
      const tool = [...registry.items.values()].find(
        (item) => !item.twoHanded && (item.tool?.qualities?.[tuning.quality] ?? 0) >= tuning.level,
      );
      if (tool && (tuning.skills?.mechanics?.expert ?? 1) < 1) {
        return { furniture, method, tuning, toolId: tool.id };
      }
    }
  }
  throw new Error('Fixture stack has no door a tool can force');
};

const practiceTo = (registry: Registry, character: Character, id: string, target: number): void => {
  while ((character.skills[id] ?? SKILL_LEVEL_MIN) < target) {
    character.awardPractice(id, practiceForNextLevel(registry, character.skills[id] ?? SKILL_LEVEL_MIN), target);
  }
};

it('recovery and door forcing follow their role provider, and a provider-less role adds no requirement', () => {
  // With no providers at all, both mechanisms still plan at their unskilled baseline.
  const bare = buildRegistry(fixtureRoleBase());
  expect(bare.issues).toEqual([]);
  const bareCase = forcingCase(bare.registry);
  const bareCharacter = new Character(bare.registry);
  const bareInventory = new Inventory(bare.registry, undefined, undefined, bareCharacter);
  const bareDoor = bareInventory.furnish({
    type: bareCase.furniture.id,
    pos: [0, 1, 1],
    size: bareCase.furniture.size,
    facing: 'n',
    lock: { id: 'fixture_lock', locked: true },
  })!;
  const bareTool = bareInventory.create(bareCase.toolId);
  expect(bareInventory.add(bareTool, { kind: 'hand', side: 'right' })).toBe(true);
  const barePry = pryPlan(bareInventory, bareDoor, { toolUid: bareTool.uid }, bareCharacter);
  if (!barePry.ok) {
    throw new Error(barePry.reason);
  }
  expect(barePry.time).toBe(bareCase.tuning.timeSimSeconds);
  const bareSource = bareInventory.create('fixture_take_apart');
  expect(bareInventory.add(bareSource, { kind: 'hand', side: 'left' })).toBe(true);
  const bareReach = bindReach({
    chestHeightMetres: FIXTURE_CHEST_METRES,
    inventory: bareInventory,
    position: [0, 0, 0],
    blockSize: 0.5,
    clock: BASE_CLOCK,
  });
  const barePlan = planDisassembly(bareSource, bareReach(), bareCharacter);
  expect(barePlan).toBeDefined();
  expect(barePlan!.skillLevel).toBe(SKILL_LEVEL_MIN);

  // With providers whose ids differ from the role spellings, levels and times follow the mapped skills.
  const provided = buildRegistry([...fixtureRoleBase(), fixtureSkillsSource()]);
  expect(provided.issues).toEqual([]);
  const providedCase = forcingCase(provided.registry);
  const character = new Character(provided.registry);
  const inventory = new Inventory(provided.registry, undefined, undefined, character);
  const door = inventory.furnish({
    type: providedCase.furniture.id,
    pos: [0, 1, 1],
    size: providedCase.furniture.size,
    facing: 'n',
    lock: { id: 'fixture_lock', locked: true },
  })!;
  const tool = inventory.create(providedCase.toolId);
  expect(inventory.add(tool, { kind: 'hand', side: 'left' })).toBe(true);
  practiceTo(provided.registry, character, fixtureMechanicsSkill.id, SKILL_LEVEL_MAX);
  const pry = pryPlan(inventory, door, { toolUid: tool.uid }, character);
  if (!pry.ok) {
    throw new Error(pry.reason);
  }
  expect(pry.time).toBeCloseTo(providedCase.tuning.timeSimSeconds * providedCase.tuning.skills!.mechanics!.expert, 12);
  expect(pry.time).toBeLessThan(barePry.time);
  const source = inventory.create('fixture_take_apart');
  expect(inventory.add(source, { kind: 'hand', side: 'right' })).toBe(true);
  const reach = bindReach({
    chestHeightMetres: FIXTURE_CHEST_METRES,
    inventory,
    position: [0, 0, 0],
    blockSize: 0.5,
    clock: BASE_CLOCK,
  });
  practiceTo(provided.registry, character, fixtureCraftingSkill.id, 3);
  const plan = planDisassembly(source, reach(), character);
  expect(plan).toBeDefined();
  expect(plan!.skillLevel).toBe(3);
  expect(character.skills).not.toHaveProperty('crafting');
});
