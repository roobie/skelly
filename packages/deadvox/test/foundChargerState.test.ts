import type { LootContext } from '@skelly/engine/internal/core/loot.ts';
import { templateStockIssues } from '@skelly/engine/internal/core/placementLoot.ts';
import type { TemplateDef } from '@skelly/engine/internal/core/schema.ts';
import { compileTemplate } from '@skelly/engine/internal/core/templates.ts';
import { chargerCells } from '@skelly/engine/inventory';
import { describe, expect, it } from 'vitest';
import { startupContent } from './baseRegistry.ts';

const { registry } = startupContent();
const charger = [...registry.furniture.values()].find((entry) => entry.charger)!;
const cell = chargerCells(charger)[0]!;
const lootContext: LootContext = { usage: ['Residential'], tier: 'Tier1' };

/** The stock issues of a one-cell template holding `entry`. */
const issuesOf = (entry: TemplateDef['palette'][string]): string[] =>
  templateStockIssues(
    registry,
    compileTemplate(registry, {
      id: 'fixture_found_state',
      lootContext,
      size: [1, 1, 1],
      palette: { F: entry },
      layers: [['F']],
    }),
  ).map(([path]) => path);

describe('found charger state authored on a palette piece', () => {
  const found = (override: Record<string, unknown> = {}) => ({
    furniture: charger.id,
    items: [{ item: cell, charge: 0.5, placement: 'container', charging: true, ...override }],
  });

  it('admits a cell that starts charging alone in its charger with charge left to add', () => {
    expect(issuesOf(found() as TemplateDef['palette'][string])).toEqual([]);
  });

  it.each([
    ['a cell in the cradle that is already full', { charge: 1 }],
    ['a cell with no charge stated', { charge: undefined }],
    ['two cells', { count: 2 }],
    ['a cell on the surface', { placement: 'surface' }],
  ])('refuses %s as a charging cell', (_name, override) => {
    expect(issuesOf(found(override) as TemplateDef['palette'][string]).length).toBeGreaterThan(0);
  });

  it('refuses a charging item in a piece that is no charger', () => {
    const other = [...registry.furniture.values()].find(
      (def) =>
        !def.charger &&
        def.size.every((side) => side === 1) &&
        def.container &&
        (def.container.accepts === undefined || def.container.accepts.includes(cell)),
    )!;
    const entry = { furniture: other.id, items: [{ item: cell, placement: 'container', charging: true, charge: 0.5 }] };
    expect(issuesOf(entry as TemplateDef['palette'][string]).length).toBeGreaterThan(0);
  });

  it('refuses stored energy on a piece that is no battery', () => {
    expect(issuesOf({ furniture: charger.id, stored: 0.5 } as TemplateDef['palette'][string]).length).toBeGreaterThan(
      0,
    );
  });
});
