// The construction yard look pays out as a construction jackpot: its laydown holds thousands of planks and hundreds of
// sheets, as many stockpiles that each respect their container's count rather than one magic container, and its tool
// shelves offer every tool the ordinary builders' tool table does. The amounts and odds are authored content in the
// look pack; the floors here are the owner's ruling, so retuning above them does not break the test.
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
const stockOf = (templateId: string) => {
  const { pieces } = compileTemplate(registry, registry.templates.get(templateId)!);
  const counts = new Map<string, number>();
  const stacks: { furniture: string; item: string; count: number }[] = [];
  for (const piece of pieces) {
    for (const { item, count = 1 } of piece.items ?? []) {
      counts.set(item, (counts.get(item) ?? 0) + count);
      stacks.push({ furniture: piece.furniture, item, count });
    }
  }
  return { counts, stacks };
};

it('lays out thousands of planks and hundreds of sheets in many stacks, none past its container', () => {
  expect(selected.issues).toEqual([]);
  const laydown = stockOf('construction_laydown');
  expect(laydown.counts.get('wooden_plank')!).toBeGreaterThanOrEqual(2000);
  expect(laydown.counts.get('sheet_metal')!).toBeGreaterThanOrEqual(200);
  expect(laydown.stacks.filter(({ item }) => item === 'wooden_plank').length).toBeGreaterThanOrEqual(20);
  for (const { furniture, count } of laydown.stacks) {
    expect(count).toBeLessThanOrEqual(registry.furniture.get(furniture)!.container!.maxCount!);
  }
});

it('offers on its shelves every tool of the ordinary builders table, so every tool quality is findable', () => {
  const tools = (table: Map<string, number>) =>
    new Map([...table].filter(([item]) => registry.items.get(item)!.tool !== undefined));
  const ordinary = tools(itemsOf('building_tools'));
  const jackpot = tools(itemsOf('construction_laydown_tools'));
  expect(ordinary.size).toBeGreaterThan(0);
  for (const tool of ordinary.keys()) {
    expect(jackpot.get(tool) ?? 0, tool).toBeGreaterThan(0);
  }
  const qualities = (names: Iterable<string>) =>
    new Set([...names].flatMap((tool) => Object.keys(registry.items.get(tool)!.tool?.qualities ?? {})));
  const findable = qualities(jackpot.keys());
  for (const quality of qualities(ordinary.keys())) {
    expect(findable.has(quality), quality).toBe(true);
  }
});
