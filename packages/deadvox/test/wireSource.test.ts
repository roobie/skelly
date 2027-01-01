// Steel and copper are different metals, so no chain of operations may turn one into the other, in either direction.
import type { Registry } from '@skelly/engine/content';
import { expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';

const STEEL = ['scrap_steel', 'sheet_steel', 'sheet_steel_small'];
const WIRE = 'copper_wire';

/**
 * Every item a stock of `stock` alone can become, through crafting, taking apart, salvage and taking apart a built
 * piece. Tools, qualities and stations are ignored, so a route is never missed for want of one.
 */
const madeFrom = (registry: Registry, stock: readonly string[]): ReadonlySet<string> => {
  const have = new Set(stock);
  const give = (outputs: readonly { readonly item: string }[] = []) => {
    for (const { item } of outputs) {
      have.add(item);
    }
  };
  let before = 0;
  while (have.size > before) {
    before = have.size;
    for (const recipe of registry.recipes.values()) {
      const funded = recipe.components.every((group) => group.some((part) => 'item' in part && have.has(part.item)));
      // A repair makes nothing: it needs the thing it mends.
      if (!funded || recipe.kind === 'repair') {
        continue;
      }
      if ('item' in recipe.result) {
        have.add(recipe.result.item);
      } else if ('entity' in recipe.result) {
        give(registry.furniture.get(recipe.result.entity)?.takeApart?.yield?.yields);
      }
    }
    for (const id of [...have]) {
      const item = registry.items.get(id);
      give(item?.disassembly?.yields);
      give(item?.salvage);
    }
  }
  return have;
};

it('no chain of operations turns steel into copper wire or copper wire into steel', () => {
  const registry = baseRegistry();
  // The walk must be able to find a route at all: cutting sheet gives scrap, and stripping gives wire.
  expect(madeFrom(registry, ['sheet_steel_small'])).toContain('scrap_steel');
  const stripped = registry.recipes.get('strip_wire')!.components.map((group) => group[0]!);
  expect(
    madeFrom(
      registry,
      stripped.flatMap((part) => ('item' in part ? [part.item] : [])),
    ),
  ).toContain(WIRE);

  expect(madeFrom(registry, STEEL)).not.toContain(WIRE);
  const fromWire = madeFrom(registry, [WIRE]);
  for (const steel of STEEL) {
    expect(fromWire).not.toContain(steel);
  }
});
