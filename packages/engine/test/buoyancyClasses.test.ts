import { expect, it } from 'vitest';
import { buildRegistry } from '../src/core/content.ts';

it('reports two buoyancy classes claiming one category even when no item has it', () => {
  const claims = (second: string) =>
    buildRegistry([
      {
        source: 'fixture.json',
        data: {
          buoyancyClasses: [
            { id: 'fixture_sinks', liftPerGram: -0.5, categories: ['book'] },
            { id: 'fixture_floats', liftPerGram: 0.5, categories: [second] },
          ],
        },
      },
    ]).issues.filter(({ path }) => path.startsWith('buoyancyClasses'));
  expect(claims('note')).toEqual([]);
  expect(claims('book').map(({ path }) => path.endsWith('.categories'))).toEqual([true]);
});

it('reports an item left to a category class other than the one class all its salvage swims with', () => {
  const misfires = (named: object) =>
    buildRegistry([
      {
        source: 'fixture.json',
        data: {
          buoyancyClasses: [
            { id: 'fixture_sinks', liftPerGram: -0.5, categories: ['tool'] },
            { id: 'fixture_floats', liftPerGram: 0.5 },
          ],
          items: [
            {
              id: 'fixture_plank',
              workInProgress: false,
              name: 'Plank',
              size: [1, 1],
              category: 'material',
              buoyancy: 'fixture_floats',
              weight: 100,
            },
            {
              id: 'fixture_bar',
              workInProgress: false,
              name: 'Bar',
              size: [1, 1],
              category: 'tool',
              weight: 200,
              salvageTimeGameMinutes: 1,
              salvage: [{ item: 'fixture_plank', count: 2 }],
              ...named,
            },
          ],
        },
      },
    ]).issues.filter(({ path }) => path.endsWith('.buoyancy'));
  expect(misfires({})).toHaveLength(1);
  expect(misfires({ buoyancy: 'fixture_sinks' })).toEqual([]);
});
