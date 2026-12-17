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
