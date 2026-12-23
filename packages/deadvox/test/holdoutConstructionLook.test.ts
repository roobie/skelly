// The construction yard look pays out as a construction jackpot: the yard's own compound holds thousands of planks and
// some sheet as many stockpiles that each respect their container's count, rather than one magic container, and the
// loot its shelves actually roll offers every tool the ordinary builders' tool table does. Everything is
// read from the selected scenario's compound, so a stockyard dropped from the yard or a shelf cut from its templates
// fails here. The amounts and odds are authored content in the look pack; the plank floor is the owner's ruling.

import { addLoot } from '@skelly/engine/internal/core/reachability.ts';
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
  expect(counts.get('sheet_steel') ?? 0).toBeGreaterThan(0);
});

it('lets the yard shelves roll every tool of the ordinary builders table', () => {
  const shelfTables = yardPieces().flatMap(({ furniture, loot }) =>
    furniture === 'shelf' && loot !== undefined ? [loot] : [],
  );
  expect(shelfTables.length).toBeGreaterThan(0);
  const rolled = addLoot(registry, new Set(shelfTables));
  const ordinary = [...addLoot(registry, new Set(['building_tools']))].filter(
    (item) => registry.items.get(item)!.tool !== undefined,
  );
  expect(ordinary.length).toBeGreaterThan(0);
  for (const tool of ordinary) {
    expect(rolled.has(tool), tool).toBe(true);
  }
});
