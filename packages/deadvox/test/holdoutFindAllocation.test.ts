import { composeLayout } from '@skelly/engine/internal/core/composeLayout.ts';
import { expect, it } from 'vitest';
import { baseRegistry } from './baseRegistry.ts';

// The ruling compares what the fill asks of its rows, not what a seed manages to place; why:
// `packages/deadvox/docs/holdout.md`, "A landscape of destinations".
it.each([11, 73])("asks more of Holdout's fill cells for small finds than for compounds (seed %s)", (seed) => {
  const registry = baseRegistry();
  const scenario = registry.scenarios.get('holdout');
  if (scenario?.kind !== 'composedSite') {
    throw new Error('Holdout is a composed site');
  }
  const [land] = composeLayout(seed, registry, scenario).composition.fills;
  const rest = land?.rows.find(({ fillRow }) => fillRow === 'rest');
  const compounds = land?.rows.filter(({ fillRow }) => fillRow !== 'rest') ?? [];
  expect(compounds.length, 'Holdout fills some compound row').toBeGreaterThan(0);
  const asked = compounds.reduce((sum, row) => sum + row.asked, 0);
  expect(rest?.asked, 'small finds asked against compounds asked').toBeGreaterThan(asked);
});
