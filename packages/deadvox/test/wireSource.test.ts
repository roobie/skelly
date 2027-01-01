// Steel and copper are different metals, so no chain of operations may turn one into the other, in either direction.
import type { Registry } from '@skelly/engine/content';
import { itemStock, stockKey } from '@skelly/engine/internal/core/reachability/contract.ts';
import { buildOperations, mintFactoryFittedChildren } from '@skelly/engine/internal/core/reachability/operations.ts';
import { expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';

const STEEL = ['scrap_steel', 'sheet_steel', 'sheet_steel_small'];
const WIRE = 'copper_wire';

/**
 * Every item a stock of `stock` alone can become through the engine's own operations, whatever they are: crafting,
 * taking apart, salvage, unpacking, building a thing and then breaking or dismantling it. Tools, qualities and
 * stations are ignored, so a route is never missed for want of one. A repair only mends its target and mints nothing.
 * Parts taken off a vehicle or housing are the items that were fitted, so they convert nothing.
 */
const madeFrom = (registry: Registry, stock: readonly string[]): ReadonlySet<string> => {
  const held = [
    ...stock.map((id) => stockKey(itemStock(id))),
    ...stock.flatMap((itemId) =>
      mintFactoryFittedChildren({ registry, itemId, instances: 1n }).map((mint) => stockKey(mint.stock)),
    ),
  ];
  const have = new Set(held);
  // An operation that consumes nothing acts on the world, not on the stock.
  const operations = buildOperations({ registry }).filter((operation) => operation.consumes.length > 0);
  let before = 0;
  while (have.size > before) {
    before = have.size;
    for (const { consumes, mints } of operations) {
      if (consumes.every(({ alternatives }) => alternatives.some((part) => have.has(stockKey(part.stock))))) {
        for (const mint of mints) {
          have.add(stockKey(mint.stock));
        }
      }
    }
  }
  return new Set([...registry.items.keys()].filter((id) => have.has(stockKey(itemStock(id)))));
};

it('no chain of operations turns steel into copper wire or copper wire into steel', () => {
  const registry = baseRegistry();
  expect(madeFrom(registry, STEEL)).not.toContain(WIRE);
  const fromWire = madeFrom(registry, [WIRE]);
  for (const steel of STEEL) {
    expect(fromWire).not.toContain(steel);
  }

  // The walk must be able to find a route: a conversion added to a copy of the content shows up.
  const converting = baseRegistry();
  converting.items.set(WIRE, { ...converting.items.get(WIRE)!, salvage: [{ item: 'scrap_steel', count: 1 }] });
  expect(madeFrom(converting, [WIRE])).toContain('scrap_steel');
});
