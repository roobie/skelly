import type { LootContext } from '@skelly/engine/internal/core/loot.ts';
import { templateStockIssues } from '@skelly/engine/internal/core/placementLoot.ts';
import { powerInstrumentIssues } from '@skelly/engine/internal/core/powerInstruments.ts';
import type { TemplateDef } from '@skelly/engine/internal/core/schema.ts';
import { compileTemplate } from '@skelly/engine/internal/core/templates.ts';
import { chargerCells } from '@skelly/engine/inventory';
import { describe, expect, it } from 'vitest';
import { startupContent } from './baseRegistry.ts';

const { registry } = startupContent();
const charger = [...registry.furniture.values()].find((entry) => entry.charger)!;
const cell = chargerCells(charger)[0]!;
const lootContext: LootContext = { usage: ['Residential'], tier: 'Tier1' };

/** The stock issues, as path and message, of a one-cell template holding `entry`. */
const reportsOf = (entry: TemplateDef['palette'][string]) =>
  templateStockIssues(
    registry,
    compileTemplate(registry, {
      id: 'fixture_found_state',
      lootContext,
      size: [1, 1, 1],
      palette: { F: entry },
      layers: [['F']],
    }),
  );
const issuesOf = (entry: TemplateDef['palette'][string]): string[] => reportsOf(entry).map(([path]) => path);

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

  it('refuses a cell the charger does not take as a charging cell, naming the charger and the cell', () => {
    const stray = [...registry.items.values()].find((item) => item.id !== cell && item.consumable)!;
    const messages = reportsOf(found({ item: stray.id }) as TemplateDef['palette'][string]).map(
      ([, message]) => message,
    );
    expect(messages.some((message) => message.includes(charger.id) && message.includes(stray.id))).toBe(true);
  });

  it('refuses stored energy on a piece that is no battery, at the stored share', () => {
    const [report] = reportsOf({ furniture: charger.id, stored: 0.5 } as TemplateDef['palette'][string]);
    expect(report![0].endsWith('.stored')).toBe(true);
  });
});

describe('charger needle authoring', () => {
  const look = () =>
    charger.power!.instruments as Extract<NonNullable<typeof charger.power>['instruments'], { kind: 'charger' }>;
  const issuesFor = (dial: { emptyDegrees: number; fullDegrees: number }) =>
    powerInstrumentIssues(registry, {
      ...charger,
      power: { ...charger.power!, instruments: { ...look(), dial: { ...look().dial, ...dial } } },
    });

  it('accepts a needle that rises from empty to full within one turn', () => {
    expect(issuesFor({ emptyDegrees: 0, fullDegrees: 90 })).toEqual([]);
  });

  it.each([
    ['falls from empty to full', { emptyDegrees: 90, fullDegrees: 0 }],
    ['turns a full circle or more', { emptyDegrees: 0, fullDegrees: 360 }],
  ])('refuses a needle that %s', (_name, dial) => {
    expect(issuesFor(dial).map(({ path }) => path)).toEqual(['.power.instruments.dial']);
  });
});
