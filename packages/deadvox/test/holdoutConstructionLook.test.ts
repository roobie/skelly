// The construction yard look pays out as a construction jackpot: the yard's own compound holds thousands of planks and
// some sheet as many stockpiles that each respect their container's count, rather than one magic container, and the
// loot its shelves and crates actually roll offers every tool the ordinary builders' tool table does. Everything is
// read from the selected scenario's compound, so a stockyard dropped from the yard or a shelf cut from its templates
// fails here. The amounts and odds are authored content in the look pack; the plank floor is the owner's ruling.
import { compileTemplate } from '@skelly/engine/internal/core/templates.ts';
import { selectBundledMods } from '@skelly/engine/packs';
import { expect, it } from 'vitest';
import { productModIntake } from '../src/product/mods.ts';
import { withReusedBuilds } from './bundledContentReuse.ts';

const mod = 'skelly.deadvox.scenario.holdout.construction-look';
const selected = withReusedBuilds(() =>
  selectBundledMods(productModIntake, [], [], { startMod: { form: 'id', id: mod }, debug: true }),
);
const { registry } = selected.content;

const itemsOf = (tableId: string): Map<string, number> => {
  const found = new Map<string, number>();
  const walk = (id: string) => {
    for (const entry of registry.loot.get(id)!.entries) {
      if ('table' in entry && entry.table !== undefined) {
        walk(entry.table);
      } else if ('item' in entry && entry.item !== undefined) {
        found.set(entry.item, (found.get(entry.item) ?? 0) + entry.weight);
      }
    }
  };
  walk(tableId);
  return found;
};

/** The pieces of every template the start's yard compound places. */
const yardPieces = () => {
  const scenario = registry.scenarios.get(registry.starts.get('holdoutconstructionlook')!.site)!;
  if (scenario.kind !== 'composedSite') {
    throw new Error('The construction look stages a composed site');
  }
  const yard = scenario.asks.find((ask) => ask.kind === 'compound' && ask.id === 'construction_yard');
  if (yard?.kind !== 'compound') {
    throw new Error('The look has no construction yard compound');
  }
  return yard.children.flatMap(({ template }) => {
    const definition = template === undefined ? undefined : registry.templates.get(template);
    return definition ? compileTemplate(registry, definition).pieces : [];
  });
};

it('lays out thousands of planks and some sheet, each piece within its container', () => {
  expect(selected.issues).toEqual([]);
  const counts = new Map<string, number>();
  for (const piece of yardPieces()) {
    const held = (piece.items ?? []).reduce((sum, { count = 1 }) => sum + count, 0);
    if (held > 0) {
      expect(held, piece.furniture).toBeLessThanOrEqual(registry.furniture.get(piece.furniture)!.container!.maxCount!);
    }
    for (const { item, count = 1 } of piece.items ?? []) {
      counts.set(item, (counts.get(item) ?? 0) + count);
    }
  }
  expect(counts.get('wooden_plank') ?? 0).toBeGreaterThanOrEqual(2000);
  expect(counts.get('sheet_metal') ?? 0).toBeGreaterThan(0);
});

it('rolls every tool of the ordinary builders table from the yard shelves, so every tool quality is findable', () => {
  const rolled = new Map<string, number>();
  for (const { loot } of yardPieces()) {
    for (const [item, weight] of loot === undefined ? [] : itemsOf(loot)) {
      rolled.set(item, (rolled.get(item) ?? 0) + weight);
    }
  }
  const toolsOf = (table: Map<string, number>) =>
    [...table.keys()].filter((item) => registry.items.get(item)!.tool !== undefined);
  const ordinary = toolsOf(itemsOf('building_tools'));
  expect(ordinary.length).toBeGreaterThan(0);
  for (const tool of ordinary) {
    expect(rolled.get(tool) ?? 0, tool).toBeGreaterThan(0);
  }
  const qualities = (names: string[]) =>
    new Set(names.flatMap((tool) => Object.keys(registry.items.get(tool)!.tool?.qualities ?? {})));
  const findable = qualities(toolsOf(rolled));
  for (const quality of qualities(ordinary)) {
    expect(findable.has(quality), quality).toBe(true);
  }
});
