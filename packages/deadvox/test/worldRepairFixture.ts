import type { Registry } from '@skelly/engine/content';
import { CraftCommands, HandlingQueue, Inventory } from '@skelly/engine/inventory';
import { bindReach, Character, Simulation } from '@skelly/engine/sim';
import { BASE_CLOCK } from './dayPhaseFixture.ts';
import { fixtureSources } from './economyFixtures.ts';
import { fixtureIds } from './fixtures/capabilityIds.ts';
import { FIXTURE_CHEST_METRES } from './fixtures/reacher.ts';

export const STOCK = 'world_repair_stock';
export const PIECE = 'world_repair_piece';
export const OTHER_PIECE = 'world_repair_other_piece';
export const RECIPE = 'world_repair_recipe';
export const DURABILITY = 100;
export const AMOUNT = 20;
export const worldRepairSources = () =>
  fixtureSources([
    {
      source: 'world-repair-fixture',
      data: {
        skills: [{ id: 'world_repair_skill', name: 'Fixture repair' }],
        items: [{ id: STOCK, name: 'Fixture stock', category: 'material', size: [1, 1], weight: 1, stack: 2 }],
        furniture: [PIECE, OTHER_PIECE].map((id) => ({
          id,
          name: 'Fixture piece',
          size: [1, 1, 1],
          massKg: 1,
          color: '#777777',
          breach: { minimumStrength: 1, durability: DURABILITY },
        })),
        recipes: [
          {
            id: RECIPE,
            kind: 'repair',
            result: { item: STOCK, count: 1 },
            repair: { entity: PIECE, skill: 'crafting', amount: AMOUNT, perSkill: 0 },
            timeGameMinutes: 1,
            skills: {},
            qualities: {},
            components: [[{ item: STOCK, count: 2 }]],
          },
        ],
      },
    },
  ]);

export const worldRepairFixture = (registry: Registry) => {
  const character = new Character(registry);
  character.initializeProgression({}, [RECIPE]);
  const inventory = new Inventory(registry, undefined, undefined, character);
  const sim = new Simulation({
    seed: 1,
    registry,
    clock: BASE_CLOCK,
    bodyTuning: registry.body.get(fixtureIds.player)!,
    compressionCaps: registry.compression.get(fixtureIds.player)!.caps,
  });
  const position: [number, number, number] = [0, 0, 0];
  const reach = bindReach({
    chestHeightMetres: FIXTURE_CHEST_METRES,
    inventory,
    position,
    blockSize: 0.5,
    clock: BASE_CLOCK,
  });
  const commands = new CraftCommands({ inventory, character, sim, queue: new HandlingQueue(inventory), reach });
  const target = inventory.entities.add({ type: PIECE, pos: [1, 1, 0], size: [1, 1, 1], facing: 'n' })!;
  if (inventory.entities.bash(target, { strength: DURABILITY / 2, kind: 'blunt' }) !== 'damaged') {
    throw new Error('Fixture piece was not damaged');
  }
  if (!inventory.add(inventory.create(STOCK, 2), { kind: 'pile', pos: [0, 0, 0] })) {
    throw new Error('Fixture stock did not fit');
  }
  return { registry, inventory, character, commands, target, position };
};
