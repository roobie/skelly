import type { Registry } from '@skelly/engine/content';
import { addItemToBounds } from '@skelly/engine/internal/core/reachability/bounds.ts';
import { computeClosure } from '@skelly/engine/internal/core/reachability/closure.ts';
import { buildWorldClosureInput, foldSiteBounds } from '@skelly/engine/internal/core/reachability/siteFold.ts';
import { describe, expect, it } from 'vitest';
import { baseRegistryWith } from './baseRegistry.ts';
import { medium, withBlocks } from './liquidSourceBlockFixture.ts';

const STEP = 100;

const item = (id: string, over: object = {}) => ({
  id,
  name: id,
  category: 'tool',
  size: [1, 1],
  weight: 10,
  workInProgress: false,
  ...over,
});

const vessel = (id: string, accepts: string) =>
  item(id, {
    vessel: {
      capacityMicrolitres: 10 * STEP,
      accepts: [accepts],
      initialContents: { kind: 'empty' },
      pour: { incrementMicrolitres: STEP, microlitresPerSimSecond: STEP },
    },
  });

const recipe = (id: string, result: string, component: object) => ({
  id,
  category: 'fixture',
  tags: [],
  searchTerms: [],
  result: { item: result, count: 1 },
  timeGameMinutes: 1,
  skills: {},
  qualities: {},
  components: [[component]],
});

/** A draw of more than one step, so admission has to fund it by repeating. */
const brew = { liquid: 'fixture_brew', volumeMicrolitres: 3 * STEP };

const pool = () => {
  const built = withBlocks([medium('fixture_pool', { collectsLiquid: 'fixture_brew' })]);
  if (built.issues.length > 0) {
    throw new Error(`Invalid fixture block: ${JSON.stringify(built.issues)}`);
  }
  return built.registry.blocks.find((block) => block.id === 'fixture_pool')!;
};

/** A composed site of one building, which holds the pool when `wet`. */
const addSite = (registry: Registry, id: string, wet: boolean): void => {
  const cell = wet ? 'b' : '.';
  registry.templates.set(`${id}_template`, {
    id: `${id}_template`,
    lootContext: { tier: 'Tier1', usage: ['Industrial'] },
    size: [3, 1, 3],
    palette: { '.': 'air', ...(wet ? { b: 'fixture_pool' } : {}) },
    layers: [['...', `.${cell}.`, '...']],
  });
  const composed = [...registry.scenarios.values()].find((scenario) => scenario.kind === 'composedSite')!;
  registry.scenarios.set(id, {
    ...structuredClone(composed),
    id,
    asks: [
      {
        kind: 'compound',
        id: 'building',
        chance: 1,
        cellMetres: 4,
        size: [4, 4],
        children: [{ id: 'a', template: `${id}_template`, at: [0, 0], rotation: 0, part: 'building' }],
      },
    ],
    links: [],
    eventRules: [],
    waves: undefined,
  });
};

const fixture = (): Registry => {
  const registry = baseRegistryWith([
    {
      source: 'fixture-collect.json',
      data: {
        liquids: [
          { id: 'fixture_brew', name: 'Fixture brew', densityGramsPerMillilitre: 1 },
          { id: 'fixture_oil', name: 'Fixture oil', densityGramsPerMillilitre: 1 },
        ],
        items: [
          vessel('fixture_flask', 'fixture_brew'),
          vessel('fixture_oil_flask', 'fixture_oil'),
          item('fixture_clay'),
          item('fixture_dish'),
        ],
        recipes: [
          recipe('fixture_brewing', 'fixture_dish', brew),
          recipe('fixture_shaping', 'fixture_flask', { item: 'fixture_clay', count: 1 }),
          recipe('fixture_circle', 'fixture_flask', brew),
        ],
      },
    },
  ]);
  registry.blockIds.set('fixture_pool', registry.blocks.push(pool()) - 1);
  addSite(registry, 'fixture_wet', true);
  addSite(registry, 'fixture_dry', false);
  return registry;
};

const close = (
  items: readonly string[],
  { site = 'fixture_wet', recipes = ['fixture_brewing'], without = [] as string[] } = {},
) => {
  const registry = fixture();
  const withoutSources = new Set(without);
  const { bounds } = foldSiteBounds(registry, site, { withoutSources });
  for (const type of items) {
    addItemToBounds(bounds, { type, count: 1, mayBeEmpty: true, origin: 'test' });
  }
  const closure = computeClosure(
    buildWorldClosureInput({
      registry,
      bounds,
      withoutSources,
      recipeIds: new Set(recipes),
      startingKnownRecipes: new Set(recipes),
    }),
  );
  if (closure.getInternalError()) {
    throw new Error(`Closure failed: ${closure.getInternalError()!.reason}`);
  }
  return closure;
};

const brews = (...args: Parameters<typeof close>): boolean => close(...args).admittedRecipes.has('fixture_brewing');

describe('collecting liquid from the terrain, as the capability check sees it', () => {
  it('funds a draw of several steps where the site holds the liquid and a vessel takes it', () => {
    expect(brews(['fixture_flask'])).toBe(true);
  });

  it('funds nothing on a site without the block, though the block is in the registry', () => {
    expect(brews(['fixture_flask'], { site: 'fixture_dry' })).toBe(false);
  });

  it('funds nothing once the block is ablated as a source', () => {
    expect(brews(['fixture_flask'], { without: ['block:fixture_pool'] })).toBe(false);
  });

  it('funds nothing without a vessel that takes that liquid', () => {
    expect(brews([])).toBe(false);
    expect(brews(['fixture_oil_flask'])).toBe(false);
  });

  it('admits collecting once the vessel has been made', () => {
    expect(brews(['fixture_clay'], { recipes: ['fixture_brewing', 'fixture_shaping'] })).toBe(true);
  });

  it('does not let a vessel made of the liquid start its own collection', () => {
    expect(brews([], { recipes: ['fixture_brewing', 'fixture_circle'] })).toBe(false);
  });

  it('credits only the vessel that collects as a receiver', () => {
    const closure = close(['fixture_flask', 'fixture_oil_flask']);
    const receivers = [...closure.admittedOps.values()]
      .filter((op) => op.kind === 'liquidCollect')
      .flatMap((op) => closure.evidenceOf(op.id).providers);
    expect(receivers).toEqual([{ role: 'transferReceiver', type: 'fixture_flask' }]);
  });
});
