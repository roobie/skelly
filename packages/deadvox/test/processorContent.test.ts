// What content may author for a processor, what the validator can reach through one, and that no hand crafts one.

import type { Registry } from '@skelly/engine/content';
import type { WorkPlan } from '@skelly/engine/internal/core/crafting.ts';
import {
  addItemToBounds,
  addPlacedToBounds,
  createWorldBounds,
} from '@skelly/engine/internal/core/reachability/bounds.ts';
import { collectCraftedOutputs, computeClosure } from '@skelly/engine/internal/core/reachability/closure.ts';
import { diagnoseRecipes } from '@skelly/engine/internal/core/reachability/diagnostics.ts';
import { buildWorldClosureInput } from '@skelly/engine/internal/core/reachability/siteFold.ts';
import { gameMinutes } from '@skelly/engine/internal/core/time.ts';
import { Inventory } from '@skelly/engine/inventory';
import { craftCatalogue, initialCraftCatalogue } from '@skelly/presentation/internal/ui/craftCatalogue.ts';
import { recipeBrowser } from '@skelly/presentation/internal/ui/recipeBrowser.ts';
import { describe, expect, it } from 'vitest';
import {
  BOX,
  BURN,
  BURN_MINUTES,
  CHAR,
  handRecipe,
  KILN,
  kiln,
  LOG,
  PITH,
  plain,
  processorContent,
  processRecipe,
  SHORT,
  SPLIT,
  STARTER,
} from './fixtures/processorFixture.ts';

const DOWNSTREAM = 'process_fixture_downstream';
const REFUSED_WORK = /craft work/;

const { registry, issues } = processorContent();
if (issues.length > 0) {
  throw new Error(JSON.stringify(issues));
}

const twoPockets = {
  pockets: [
    { grid: [4, 4], handlingSimSeconds: 0.5 },
    { grid: [4, 4], handlingSimSeconds: 0.5 },
  ],
};
const oneCell = { pockets: [{ grid: [1, 1], handlingSimSeconds: 0.5 }] };
const stockpile = { pockets: [{ grid: [4, 4], handlingSimSeconds: 0.5 }], stockpile: true };
const perishable = {
  calories: 10,
  water: 0,
  consumeSimSeconds: 1,
  rotsAfterGameHours: 5,
  goingOffFraction: 0.5,
  poisonHealth: 1,
};

/** Each invalid authoring, by the report's section and path. */
const invalid: [string, Parameters<typeof processorContent>[0], string][] = [
  ['a second pocket', { furniture: [kiln(KILN, { container: twoPockets })] }, '.processor.pocket'],
  ['a stockpile chamber', { furniture: [kiln(KILN, { container: stockpile })] }, '.processor.pocket'],
  [
    'a chamber that is also a firebox',
    { furniture: [kiln(KILN, { heatSource: { level: 1, pocket: 0, fuels: ['wood'] } })] },
    '.processor',
  ],
  [
    // Two char at a stack of one need two cells.
    'an output that does not fit',
    { furniture: [kiln(KILN, { container: oneCell })], items: [plain(CHAR, { stack: undefined })] },
    '.result',
  ],
  [
    'a charge heavier than the chamber holds',
    { furniture: [kiln(KILN, { container: { ...kiln(KILN).container, maxMassGrams: 450 } })] },
    '.components',
  ],
  [
    'an alternative in the charge',
    {
      recipes: [
        processRecipe(BURN, {
          components: [
            [
              { item: LOG, count: 5 },
              { item: PITH, count: 5 },
            ],
          ],
        }),
      ],
    },
    '.components[0]',
  ],
  ['a charge that holds things', { items: [plain(LOG, { container: oneCell })] }, '.components[0][0].item'],
  [
    'a charge that can be lit',
    { items: [plain(LOG, { igniter: { capacity: 1, perIgnition: 1 } })] },
    '.components[0][0].item',
  ],
  ['a charge that perishes', { items: [plain(LOG, { food: perishable })] }, '.components[0][0].item'],
  ['an output that perishes', { items: [plain(CHAR, { food: perishable })] }, '.result.item'],
  // It keeps, and yet nothing could restore one made with no job inside it.
  ['an output that is not inert', { items: [plain(CHAR, { workInProgress: true })] }, '.result.item'],
  [
    'a result too large to even make',
    { recipes: [processRecipe(BURN, { result: { item: CHAR, count: Number.MAX_SAFE_INTEGER } })] },
    '.result',
  ],
  [
    'a charge too large to even make',
    { recipes: [processRecipe(BURN, { components: [[{ item: LOG, count: Number.MAX_SAFE_INTEGER }]] })] },
    '.components',
  ],
  ['heat from outside', { recipes: [processRecipe(BURN, { heat: { level: 1 } })] }, '.heat'],
  [
    'a tool quality',
    {
      recipes: [processRecipe(BURN, { qualities: { cutting: 1 } })],
      items: [plain('process_fixture_knife', { stack: undefined, tool: { qualities: { cutting: 1 } } })],
    },
    '.qualities',
  ],
  ['a piece that is no processor', { recipes: [processRecipe(BURN, { processor: BOX })] }, '.processor'],
  ['a processor on a hand recipe', { recipes: [handRecipe(SPLIT, { processor: KILN })] }, '.processor'],
  [
    'two recipes on one charge',
    { recipes: [processRecipe(SHORT, { components: [[{ item: LOG, count: 5 }]] })] },
    '.components',
  ],
];

describe('processor content', () => {
  it.each(invalid)('refuses %s', (_, content, path) => {
    expect(processorContent(content).issues.map((issue) => issue.path)).toContainEqual(expect.stringContaining(path));
  });
});

describe('a process recipe is not hand work', () => {
  it('is in no hand-crafting view', () => {
    const known = new Set([BURN, SPLIT]);
    const rows = recipeBrowser(registry, known, { text: '', category: undefined, tags: [], selected: BURN });
    expect(rows.rows.map((row) => row.id)).toEqual([SPLIT]);
    expect(rows.selected).toBeUndefined();
    const catalogue = craftCatalogue(
      registry,
      known,
      { ...initialCraftCatalogue(), allKnown: true },
      {
        makeable: () => true,
        hasTarget: () => true,
      },
    );
    expect(JSON.stringify(catalogue)).toContain(SPLIT);
    expect(JSON.stringify(catalogue)).not.toContain(BURN);
  });
});

/** What a world holding these comes to, with every fixture recipe known. */
const world = (
  base: Registry,
  {
    pieces = [KILN],
    items = [LOG, STARTER],
    charge = 9,
  }: { pieces?: string[]; items?: string[]; charge?: number } = {},
) => {
  const bounds = createWorldBounds();
  for (const furniture of pieces) {
    addPlacedToBounds(bounds, { furniture, count: 1, removable: false, nonEssential: true, origin: 't' });
  }
  for (const type of items) {
    addItemToBounds(bounds, {
      type,
      count: 50,
      minCondition: 1,
      maxCondition: 1,
      origin: 't',
      ...(type === STARTER ? { maxCharge: charge } : {}),
    });
  }
  const closureInput = buildWorldClosureInput({
    registry: base,
    bounds,
    startingKnownRecipes: new Set(base.recipes.keys()),
  });
  return { closureInput, closure: computeClosure(closureInput) };
};

const diagnosed = (base: Registry, id: string, has: Parameters<typeof world>[1]) =>
  diagnoseRecipes({
    registry: base,
    mode: 'all-alternatives',
    ...world(base, has),
    diagnosedRecipeIds: [id],
    allowBooks: false,
  }).map((issue) => issue.code);

describe('reaching a process', () => {
  it.each([
    { has: {}, admitted: true, codes: [] },
    { has: { pieces: [] }, admitted: false, codes: ['processor-unavailable'] },
    { has: { pieces: ['process_fixture_big_kiln'] }, admitted: false, codes: ['processor-unavailable'] },
    { has: { charge: 0 }, admitted: false, codes: ['ignition-unavailable'] },
    { has: { items: [LOG] }, admitted: false, codes: ['ignition-unavailable'] },
  ])('takes its own placed processor and a charged lighter: $has', ({ has, admitted, codes }) => {
    const { closure } = world(registry, has);
    expect(closure.admittedRecipes.has(BURN)).toBe(admitted);
    expect(closure.admittedRecipes.has(SPLIT)).toBe(true);
    expect(diagnosed(registry, BURN, has)).toEqual(codes);
  });

  it('teaches no skill, and feeds what only its output can', () => {
    const trained = processorContent({
      base: true,
      recipes: [
        processRecipe(BURN, { skills: { crafting: 0 } }),
        handRecipe(SPLIT, { skills: { crafting: 0 }, result: { item: LOG, count: 1 } }),
        handRecipe(DOWNSTREAM, { components: [[{ item: CHAR, count: 1 }]], result: { item: PITH, count: 1 } }),
      ],
    });
    expect(trained.issues).toEqual([]);
    const { closureInput, closure } = world(trained.registry);
    const awards = (id: string) => closureInput.operations.find((op) => op.recipeId === id)?.awards;
    expect(awards(SPLIT)).not.toEqual([]);
    expect(awards(BURN)).toEqual([]);
    expect(collectCraftedOutputs(trained.registry, closure).items).toContain(CHAR);
    expect(closure.admittedRecipes.has(DOWNSTREAM)).toBe(true);
    expect(world(trained.registry, { pieces: [] }).closure.admittedRecipes.has(DOWNSTREAM)).toBe(false);
  });
});

describe('a process recipe is never hand work', () => {
  const byHand = (recipe: string): WorkPlan => ({
    kind: 'craft',
    recipe,
    selectedAlternatives: {},
    liquids: [],
    components: [],
    tools: [],
    gather: 0,
    work: gameMinutes(BURN_MINUTES),
  });
  // A job is a base item and a saved game has the base player, so these cases need the base stack.
  const stacked = processorContent({ base: true }).registry;
  const holdingLogs = () => {
    const inventory = new Inventory(stacked);
    const logs = inventory.create(LOG, 5);
    inventory.add(logs, { kind: 'pile', pos: [0, 0, 0] });
    return { inventory, logs };
  };

  it('is not admitted as a job, though the same charge is as an ordinary recipe', () => {
    for (const [recipe, admitted] of [
      [BURN, false],
      [SPLIT, true],
    ] as const) {
      const { inventory, logs } = holdingLogs();
      const work = inventory.beginWork({ ...byHand(recipe), components: [{ item: logs, count: 5 }] } as WorkPlan);
      expect(work !== undefined).toBe(admitted);
    }
  });

  it('is refused in a saved job', () => {
    const { inventory, logs } = holdingLogs();
    inventory.beginWork({ ...byHand(SPLIT), components: [{ item: logs, count: 5 }] } as WorkPlan);
    const state = JSON.parse(JSON.stringify(inventory.snapshotState()));
    expect(() => Inventory.restoreState(stacked, state)).not.toThrow();
    const forged = JSON.parse(JSON.stringify(state).replaceAll(SPLIT, BURN));
    expect(() => Inventory.restoreState(stacked, forged)).toThrow(REFUSED_WORK);
  });
});
