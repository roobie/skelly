// The construction yard look pays out as a construction jackpot: the yard's own compound holds thousands of planks and
// some sheet as many stockpiles that each respect their container's count, rather than one magic container, and the
// loot its shelves actually roll offers every tool the ordinary builders' tool table does. Everything is
// read from the selected scenario's compound, so a stockyard dropped from the yard or a shelf cut from its templates
// fails here. The amounts and odds are authored content in the look pack; the plank floor is the owner's ruling.

import type { Registry } from '@skelly/engine/content';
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

const entryRollable = (entry: { readonly weight: number; readonly count?: readonly [number, number] | undefined }) =>
  entry.weight > 0 && (!entry.count || entry.count[1] > 0);

const rolledItems = (reg: Registry, tables: Iterable<string>): Set<string> => {
  const found = new Set<string>();
  const visited = new Set<string>();
  const walk = (id: string) => {
    if (visited.has(id)) {
      return;
    }
    visited.add(id);
    const table = reg.loot.get(id);
    if (!table || table.rolls[1] <= 0) {
      return;
    }
    for (const entry of table.entries.filter(entryRollable)) {
      if (entry.item !== undefined) {
        found.add(entry.item);
      } else if (entry.table !== undefined) {
        walk(entry.table);
      }
    }
  };
  for (const id of tables) {
    walk(id);
  }
  return found;
};

it('lets the yard shelves roll every tool of the ordinary builders table', () => {
  const shelfTables = yardPieces().flatMap(({ furniture, loot }) =>
    furniture === 'shelf' && loot !== undefined ? [loot] : [],
  );
  expect(shelfTables.length).toBeGreaterThan(0);
  const rolled = rolledItems(registry, shelfTables);
  const ordinary = [...rolledItems(registry, ['building_tools'])].filter(
    (item) => registry.items.get(item)!.tool !== undefined,
  );
  expect(ordinary.length).toBeGreaterThan(0);
  for (const tool of ordinary) {
    expect(rolled.has(tool), tool).toBe(true);
  }
});
